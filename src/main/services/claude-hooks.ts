import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { isCredentialPath } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import { bodyClock, keepSockets, type SocketKeeper } from './hook-sockets.js';
import {
  TOOL_NAME, WB_HOOK_EVENTS, WB_HOOK_MATCHERS, WB_NOTICE_TYPES,
  type HookEventName, type HookFact, type WbHookEvent, type WbNotice
} from '@shared/workbench-agents-build.js';

/**
 * The Workbench's hook endpoint: where a session SkynetOS launched says what it is doing, on time
 * (docs/14-WORKBENCH-IDEAS § 9, § 10; the contract: packages/shared/workbench-agents.ts).
 *
 * THE RULE THAT DOES NOT MOVE (docs/07, docs/13 S6): IT SHOWS A WAIT AND NEVER ANSWERS ONE.
 * A Claude Code hook can allow a tool, deny it, block a prompt or keep a turn going, and it does so
 * through the body of its reply. So this server has ONE reply, `HOOK_REPLY`, a constant: the same
 * bytes for every request, whatever was asked, valid or not. It is written straight to the socket by
 * one function (`answer`), and nothing else in this file writes to a socket. The body is `{}`: an
 * object with no field, so there is no decision in it to read. And no hook SkynetOS writes sets
 * `onFailure`, so a request that fails or times out decides nothing either: the session goes on
 * through its own permission flow, as if this endpoint were not there.
 *
 * WHO MAY SPEAK TO IT.
 *   - It listens on 127.0.0.1 only, on a port the OS picks.
 *   - Every request carries this run's token (32 random bytes) in its path, compared in constant
 *     time. The `Host` header must be this address: a page in a browser that has been pointed at
 *     127.0.0.1 by a hostile DNS answer still sends its own host name.
 *   - Only a session this endpoint wrote hooks for (`hooksFor`) is heard.
 *   - Only the events on the closed list (`WB_HOOK_EVENTS`).
 *   - No more than `HOOK_RATE` allows, per session and in all.
 *
 * AND WHAT A CONNECTION MAY COST (review 3, 2026-11-30; services/hook-sockets.ts). The reply is
 * written to the socket and the socket is then OVER: one request a connection, the reply says
 * `Connection: close`, and the connection is destroyed when the other end closes or a second later
 * if it does not. Before, the reply was written and the connection left to the other end: one local
 * socket could send a million requests down it and each was held (1.7 GB in four seconds), and 128
 * sockets left half open took every place there was, so a real hook was turned away. Now a second
 * request on a connection closes it unanswered; a connection that says nothing is closed; and at
 * the bound one that is already there goes, never the newcomer. The token is one for the run and is
 * in every launched session's settings: any process of his can read it and forge an event, which is
 * why nothing heard here is a witness that it is safe to type (docs/07 § The console), and why what
 * a hook's body says of WHICH conversation it is, is a claim that main checks against what it
 * launched itself (services/workbench-agents.ts).
 *
 * AND WHAT A BODY MAY COST (review 4, 2026-11-30). Until then every request's body was read to its
 * end before anything was answered, whoever sent it: a request that was never going to be heard
 * (no token, any path) held its place for the five seconds a request was given, so 128 sockets that
 * sent whole headers and no body turned every real hook away; and a body that never ended was taken
 * at full speed for those five seconds (23 GB in ten, from a hundred sockets with no token). Now:
 *   - a request that is NOT LET IN (`admit`) is answered with the constant AT ONCE and its
 *     connection is over. This file puts no reader on its body and waits for none of it (Node's
 *     own parser may hold the buffer that came with the headers, and one more; nothing after);
 *   - a body that SAYS it is over the cap is not read either: the hook is heard from its address
 *     alone, at once. One that turns out to be over the cap stops being read where it crosses it;
 *   - a body that was let in has `HOOK_BODY_IDLE_MS` between its pieces and `HOOK_BODY_MS` in all
 *     (`bodyClock`, services/hook-sockets.ts). One that does not come is answered and not heard.
 *
 * WHAT IS KEPT OF A HOOK (`keepFromPayload`, the one place a payload is read): the session's id,
 * the event's name, its working folder when that is under a trusted root and is not a credential
 * store, the tool's NAME, and the time it arrived. Never tool input, never a prompt, never a
 * message, never a transcript's path. The body is read only up to `HOOK_BODY_CAP` (64 KB); a larger
 * one is counted and left unread, and the hook is still heard, from its address alone: which
 * session, which event, when. That is on purpose: a permission prompt for a large Write has a large
 * body, and it is still a wait.
 *
 * HOW A SESSION COMES TO SEND THEM. Only at launch, only for a session SkynetOS itself starts in a
 * terminal it owns: `withWorkbenchHooks` adds this endpoint's hooks to the settings the console
 * already passes for that one launch with `--settings <file>` (services/agent-pty.ts). No settings
 * file of William's or of any repository is read or written. Verified 2026-11-30: `--settings
 * <file-or-json>` is in `claude --help` of 2.1.332; http hooks, their matchers, their reply and
 * `onFailure` are as Claude Code's hooks reference describes them; the console has launched every
 * agent this way since 2026-11-28. A session in its own window (a popout) outlives SkynetOS, and
 * hooks pointed at a port that has gone would fail in its terminal for ever: it gets none, and is
 * read from its transcript.
 *
 * No Electron import: everything outside is a dependency, so the tests run the real server on
 * loopback with a fake clock.
 */

/** The most of a hook's body that is ever held, bytes. */
export const HOOK_BODY_CAP = 64 * 1024;

/** Seconds Claude Code waits for this endpoint before going on without it. */
export const HOOK_TIMEOUT_S = 2;

/** How fast hooks may arrive: a burst, then so many a second. Beyond it they are counted and dropped. */
export const HOOK_RATE = Object.freeze({
  session: Object.freeze({ burst: 60, perSecond: 30 }),
  all: Object.freeze({ burst: 300, perSecond: 150 })
});

/** The reply's body: an object with no field. No decision of any kind can be read from it. */
export const HOOK_REPLY_BODY = '{}';

/** THE reply, every byte of it. Every request gets exactly this, valid or not. */
export const HOOK_REPLY =
  `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${HOOK_REPLY_BODY.length}\r\nConnection: close\r\n\r\n${HOOK_REPLY_BODY}`;

const REPLY_BYTES = Buffer.from(HOOK_REPLY, 'latin1');

/** The server's own net under everything below: a request must arrive whole within this long, or it is answered and dropped. */
const REQUEST_MS = 5_000;
const HEADERS_MS = 3_000;
/**
 * How long a request that was let in may go with not one piece of its body arriving, ms; and how
 * long its body is given in all. A hook's body is at most `HOOK_BODY_CAP` (more is not read), from
 * this machine, written by the call that wrote its headers: crossing loopback takes it under a
 * millisecond. A quarter of a second with nothing is a client that is not sending one. One second in
 * all is half of what Claude Code itself waits for this endpoint (`HOOK_TIMEOUT_S`): later than
 * that, the hook has all but given up on its answer. Time main itself was too busy to read is not
 * counted against the sender (`bodyClock`).
 */
export const HOOK_BODY_IDLE_MS = 250;
export const HOOK_BODY_MS = 1_000;
/** Connections open at once. One more closes one that is already there, never the newcomer (services/hook-sockets.ts). */
export const HOOK_MAX_CONNECTIONS = 128;
/** How long a connection is given to close after its reply, ms. */
export const HOOK_LINGER_MS = 1_000;
/** Sessions hooks have been written for, at most. The oldest is forgotten first. */
const MAX_SESSIONS = 256;
const TOKEN_BYTES = 32;
const TOKEN_CHARS = 43;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOOK_PATH = /^\/wb\/([A-Za-z0-9_-]{43})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([A-Za-z]{1,32})$/;
const EVENTS: ReadonlySet<string> = new Set<string>(WB_HOOK_EVENTS);
const NOTICES: ReadonlySet<string> = new Set<string>(WB_NOTICE_TYPES);
const CWD_MAX = 1024;

/* ────────────────────────── what is kept of a payload ────────────────────────── */

/**
 * A folder as a hook named it, kept only when it is a whole path under a trusted root AND is not a
 * credential store by its name or by where it lies (review 4: the user profile is a trusted root, so
 * `<home>/.ssh` was kept, and a secret is never named). Whether anything is THERE is not asked here:
 * the one who shows it asks the disk (services/workbench-agents.ts, with the admit gate).
 */
function trustedFolder(cwd: string, roots: readonly string[]): string | null {
  if (!cwd || cwd.length > CWD_MAX || /[\0-\x1f]/.test(cwd)) return null;
  if (!/^(?:[A-Za-z]:[\\/]|[\\/])/.test(cwd)) return null;
  const path = normalisePath(cwd);
  // A real working folder is already resolved; one with `..` in it is trying to be somewhere else.
  if (path.split('/').some((part) => part === '..' || part === '.')) return null;
  if (!roots.some((root) => Boolean(root) && (path === root || path.startsWith(`${root}/`)))) return null;
  return isCredentialPath(path) ? null : path;
}

/**
 * ALL that is taken from a hook's payload, and the only function that reads one.
 *
 * Four fields are looked at, each by name, each kept only in a shape that cannot be anything else:
 *   `hook_event_name`    compared with the event the address names; a payload that disagrees is
 *                        refused whole (null);
 *   `session_id`         kept when it is a UUID;
 *   `tool_name`          kept when it is a name (letters, digits, `_`, `-`): a command line, a path
 *                        or a sentence does not fit and is dropped;
 *   `cwd`                kept when it is a path under a trusted root and not a credential store;
 *   `notification_type`  for a Notification, when it is on the closed list, it becomes part of the
 *                        event's name.
 * `tool_input`, `tool_response`, `prompt`, `message`, `last_assistant_message`, `transcript_path`
 * and every other key are never read.
 */
export function keepFromPayload(
  event: WbHookEvent,
  payload: Readonly<Record<string, unknown>>,
  roots: readonly string[]
): Pick<HookFact, 'event' | 'claude' | 'cwd' | 'tool'> | null {
  const named = payload['hook_event_name'];
  if (typeof named === 'string' && named !== event) return null;
  const kept: Pick<HookFact, 'event' | 'claude' | 'cwd' | 'tool'> = { event };
  const id = payload['session_id'];
  if (typeof id === 'string' && SESSION_ID.test(id)) kept.claude = id;
  const tool = payload['tool_name'];
  if (typeof tool === 'string' && TOOL_NAME.test(tool)) kept.tool = tool;
  const cwd = payload['cwd'];
  if (typeof cwd === 'string') {
    const folder = trustedFolder(cwd, roots);
    if (folder) kept.cwd = folder;
  }
  if (event === 'Notification') {
    const type = payload['notification_type'];
    if (typeof type === 'string' && NOTICES.has(type)) kept.event = `Notification:${type as WbNotice}` as HookEventName;
  }
  return kept;
}

/* ────────────────────────── the hooks one launch is given ────────────────────────── */

export interface WbHookHandler { type: 'http'; url: string; timeout: number }
export interface WbHookGroup { matcher?: string; hooks: WbHookHandler[] }
export interface WbHookSettings { hooks: Record<string, WbHookGroup[]> }

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/**
 * The settings for one launch with the Workbench's hooks added AFTER whatever is already there:
 * every entry the console wrote is kept, in its place, untouched. Null when they cannot be put
 * together (the settings are not an object, or their hooks are not lists): the caller then
 * launches with what it had.
 */
export function composeHookSettings(base: unknown, extra: WbHookSettings): Record<string, unknown> | null {
  if (!isPlain(base)) return null;
  const had = base['hooks'];
  if (had !== undefined && !isPlain(had)) return null;
  const hooks: Record<string, unknown> = { ...(had ?? {}) };
  for (const [event, groups] of Object.entries(extra.hooks)) {
    const before = hooks[event];
    if (before !== undefined && !Array.isArray(before)) return null;
    hooks[event] = [...((before as unknown[] | undefined) ?? []), ...groups];
  }
  const composed = { ...base, hooks };
  // What is launched is the FILE: settings that cannot be written and read back are not settings.
  try {
    if (!isPlain(JSON.parse(JSON.stringify(composed)))) return null;
  } catch {
    return null;
  }
  return composed;
}

/* ────────────────────────── the endpoint ────────────────────────── */

export interface ClaudeHooksDeps {
  /** ms since epoch. */
  now(): number;
  /** `n` random bytes (`crypto.randomBytes`): this run's token. */
  random(n: number): Buffer;
  /** The trusted roots, normalised (`settings.trustedRoots()`). May throw: then no folder is kept. */
  trustedRoots(): readonly string[];
  log(line: string): void;
  /** How long a request may take to arrive whole, ms. Left out everywhere but a test: `REQUEST_MS`. */
  requestMs?: number;
  /** How long a connection is given to close after its reply, ms. Left out everywhere but a test: `HOOK_LINGER_MS`. */
  lingerMs?: number;
  /** A body's two clocks, ms. Left out everywhere but a test: `HOOK_BODY_IDLE_MS`, `HOOK_BODY_MS`. */
  bodyIdleMs?: number;
  bodyMs?: number;
}

/** Why a request was not heard. Counted, never answered differently. */
export type HookRefusal = 'method' | 'host' | 'remote' | 'path' | 'token' | 'session' | 'event' | 'rate' | 'mismatch';

export interface ClaudeHooksStats {
  /** Requests that reached the handler, heard or not. */
  requests: number;
  /** Hooks heard and handed on. */
  accepted: number;
  /** Heard from the address alone: the body was over the cap and was not read. */
  oversized: number;
  /** Heard from the address alone: the body was not JSON. */
  unreadable: number;
  /** Anything that was not a readable HTTP request, or did not arrive in time. */
  malformed: number;
  /** Of those: let in, and its body did not come in time (`bodyClock`). Answered, not heard. */
  late: number;
  /** A second request on a connection that had had its one: closed, not answered. */
  repeated: number;
  /** Connections open now. Never more than `HOOK_MAX_CONNECTIONS`. */
  open: number;
  /** Connections closed to make room for a newer one. */
  evicted: number;
  refused: Record<HookRefusal, number>;
}

export interface ClaudeHooks {
  /** Listen on 127.0.0.1, on a port the OS picks. Resolves to the port. Asking twice is one server. */
  start(): Promise<number>;
  stop(): Promise<void>;
  /** Where it listens, or null. */
  where(): { address: string; port: number } | null;
  /**
   * The hooks for one session SkynetOS is about to launch, and from then on that session is heard.
   * Null when the endpoint is not listening or the id is not a session row id.
   */
  hooksFor(sessionId: string): WbHookSettings | null;
  /** Stop hearing a session: it is gone. */
  forget(sessionId: string): void;
  /** Every hook that is heard, as the little that is kept of it. */
  onEvent(listener: (fact: HookFact) => void): () => void;
  stats(): ClaudeHooksStats;
}

interface Bucket { tokens: number; at: number }

function take(bucket: Bucket, now: number, rule: { burst: number; perSecond: number }): boolean {
  const elapsed = Math.max(0, now - bucket.at);
  bucket.tokens = Math.min(rule.burst, bucket.tokens + (elapsed / 1000) * rule.perSecond);
  bucket.at = Math.max(bucket.at, now);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

export function createClaudeHooks(deps: ClaudeHooksDeps): ClaudeHooks {
  let server: Server | null = null;
  let starting: Promise<number> | null = null;
  let port = 0;
  let token: Buffer = Buffer.alloc(0);
  const issued = new Map<string, Bucket>();
  const all: Bucket = { tokens: HOOK_RATE.all.burst, at: 0 };
  const listeners = new Set<(fact: HookFact) => void>();
  const answered = new WeakSet<Duplex>();
  const said = new Set<string>();
  let sockets: SocketKeeper | null = null;
  const counts: Omit<ClaudeHooksStats, 'open' | 'evicted'> = {
    requests: 0, accepted: 0, oversized: 0, unreadable: 0, malformed: 0, late: 0, repeated: 0,
    refused: { method: 0, host: 0, remote: 0, path: 0, token: 0, session: 0, event: 0, rate: 0, mismatch: 0 }
  };
  let bodyLimits = { idleMs: HOOK_BODY_IDLE_MS, wholeMs: HOOK_BODY_MS };

  /**
   * THE ONLY WRITE TO A SOCKET IN THIS FILE: the constant, once, with the end of the stream after
   * it. The connection is then over, and no connection outlives its one reply:
   *   'read'  its request was read whole: it is destroyed when the other end closes, or
   *           `HOOK_LINGER_MS` later if it does not (`retire`);
   *   'now'   it was not let in, or was not a request: nothing more is read from it, and it is
   *           destroyed as soon as the reply has left;
   *   'soon'  it was let in and its body is not being read (over the cap): nothing more is read,
   *           and it is left `HOOK_LINGER_MS` to take its reply while it is still sending.
   */
  const answer = (socket: Duplex, then: 'read' | 'now' | 'soon' = 'read'): void => {
    if (answered.has(socket)) return;
    answered.add(socket);
    if (socket.destroyed || !socket.writable) { socket.destroy(); return; }
    socket.end(REPLY_BYTES);
    if (!sockets) { socket.destroy(); return; }
    if (then === 'read') sockets.retire(socket); else sockets.close(socket, then);
  };

  /** Not a request that can be read: answered like any other, and counted once. */
  const answerMalformed = (socket: Duplex): void => {
    if (answered.has(socket)) return;
    counts.malformed++;
    answer(socket, 'now');
  };

  const refuse = (why: HookRefusal): null => {
    counts.refused[why]++;
    // Said once a reason, so a session whose hooks all fail is seen in the log and does not fill it.
    if (!said.has(why)) { said.add(why); deps.log(`a hook was not heard (${why}); further ones of this kind are only counted`); }
    return null;
  };

  /** Constant time in the candidate: the same work is done whether one byte matches or all of them. */
  const sameToken = (candidate: string): boolean => {
    const given = Buffer.from(candidate, 'latin1');
    if (given.length !== token.length || token.length === 0) {
      timingSafeEqual(token, token);
      return false;
    }
    return timingSafeEqual(given, token);
  };

  const roots = (): readonly string[] => {
    try { return deps.trustedRoots(); } catch { return []; }
  };

  /** May this request be heard at all? Decided from its first line and headers, before any body. */
  const admit = (req: IncomingMessage): { session: string; event: WbHookEvent } | null => {
    if (req.method !== 'POST') return refuse('method');
    if (req.headers.host !== `127.0.0.1:${port}`) return refuse('host');
    const remote = req.socket.remoteAddress;
    if (remote !== '127.0.0.1' && remote !== '::ffff:127.0.0.1') return refuse('remote');
    const match = HOOK_PATH.exec(req.url ?? '');
    if (!match) return refuse('path');
    if (!sameToken(match[1]!)) return refuse('token');
    const session = match[2]!;
    const bucket = issued.get(session);
    if (!bucket) return refuse('session');
    const event = match[3]!;
    if (!EVENTS.has(event)) return refuse('event');
    const now = deps.now();
    if (!take(bucket, now, HOOK_RATE.session) || !take(all, now, HOOK_RATE.all)) return refuse('rate');
    return { session, event: event as WbHookEvent };
  };

  const hear = (admitted: { session: string; event: WbHookEvent }, body: Buffer | null): void => {
    const fact: HookFact = { session: admitted.session, event: admitted.event, at: deps.now() };
    if (body && body.length > 0) {
      let payload: unknown = null;
      try { payload = JSON.parse(body.toString('utf8')); } catch { counts.unreadable++; }
      if (isPlain(payload)) {
        const kept = keepFromPayload(admitted.event, payload, roots());
        if (!kept) { refuse('mismatch'); return; }
        fact.event = kept.event;
        if (kept.claude !== undefined) fact.claude = kept.claude;
        if (kept.cwd !== undefined) fact.cwd = kept.cwd;
        if (kept.tool !== undefined) fact.tool = kept.tool;
      }
      // `payload` goes out of scope here: nothing else of it is held anywhere.
    }
    counts.accepted++;
    for (const listener of listeners) {
      try { listener(fact); } catch (err) { deps.log(`a hook listener failed: ${(err as Error).message}`); }
    }
  };

  const handle = (req: IncomingMessage): void => {
    const socket = req.socket;
    // One request a connection. A second one down the same socket is not a hook client: nothing is
    // read, nothing is kept, nothing is answered, and the connection is closed.
    if (sockets && !sockets.first(socket)) {
      counts.repeated++;
      socket.destroy();
      return;
    }
    counts.requests++;
    const admitted = admit(req);
    // NOT LET IN: the constant at once, and the connection is over. No listener is put on its body,
    // so this file never takes a byte of it, and nothing waits for it to end.
    if (!admitted) { answer(socket, 'now'); return; }

    /** Over the cap: heard from its address alone, now. What was held is let go and no more is read. */
    const tooLarge = (): void => {
      counts.oversized++;
      answer(socket, 'soon');
      hear(admitted, null);
    };
    // It SAYS it is over the cap: not a byte of it is read.
    if (Number(req.headers['content-length']) > HOOK_BODY_CAP) { tooLarge(); return; }

    let size = 0;
    let parts: Buffer[] = [];
    let settled = false;
    const clock = bodyClock(bodyLimits, () => {
      // Let in, and its body did not come: answered like any other, counted, and not heard.
      if (settled) return;
      settled = true;
      parts = [];
      req.pause();
      if (!answered.has(socket)) counts.late++;
      answerMalformed(socket);
    });
    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      clock.stop();
      return true;
    };
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      clock.moved();
      size += chunk.length;
      if (size <= HOOK_BODY_CAP) { parts.push(chunk); return; }
      // It had no length, or lied about it, and has crossed the cap: it stops being read here.
      settle();
      parts = [];
      req.pause();
      tooLarge();
    });
    // Cut short (the connection went, or the server's own timeout ended it): nothing was learned and nothing is owed.
    req.on('error', () => { settle(); });
    socket.once('close', () => { settle(); });
    req.once('end', () => {
      if (!settle()) return;
      answer(socket);
      hear(admitted, Buffer.concat(parts, size));
    });
  };

  const start = (): Promise<number> => {
    if (server && port) return Promise.resolve(port);
    if (starting) return starting;
    starting = new Promise<number>((resolve, reject) => {
      const fresh = deps.random(TOKEN_BYTES).toString('base64url');
      if (fresh.length !== TOKEN_CHARS) { starting = null; reject(new Error('NO TOKEN COULD BE MADE')); return; }
      const requestMs = Math.max(50, deps.requestMs ?? REQUEST_MS);
      const wholeMs = Math.max(20, Math.min(deps.bodyMs ?? HOOK_BODY_MS, requestMs));
      bodyLimits = { idleMs: Math.max(10, Math.min(deps.bodyIdleMs ?? HOOK_BODY_IDLE_MS, wholeMs)), wholeMs };
      const s = createServer({
        maxHeaderSize: 8 * 1024,
        requestTimeout: requestMs,
        headersTimeout: Math.min(HEADERS_MS, requestMs),
        keepAliveTimeout: 1_000,
        connectionsCheckingInterval: Math.min(1_000, Math.ceil(requestMs / 2)),
        // Node would answer a request with no Host header itself, with a 400. Every reply is ours.
        requireHostHeader: false
      });
      // Bounded here, not by `maxConnections`: that turns the NEWEST connection away, which is the real hook.
      const keeper = keepSockets(s, {
        max: HOOK_MAX_CONNECTIONS,
        idleMs: requestMs + 1_000,
        lingerMs: Math.max(20, deps.lingerMs ?? HOOK_LINGER_MS)
      });
      sockets = keeper;
      s.on('request', handle);
      // The same for a request that asks leave to send its body: no "100 Continue" is written.
      s.on('checkContinue', handle);
      s.on('checkExpectation', handle);
      s.on('upgrade', (_req, socket) => { answerMalformed(socket); });
      s.on('connect', (_req, socket) => { answerMalformed(socket); });
      // Not HTTP, a header too large, or too slow: Node would write a 400, a 431 or a 408.
      s.on('clientError', (_err, socket) => { answerMalformed(socket); });
      // Before it listens this is why it did not; after, a fault of the listener that must not take main down.
      s.on('error', (err) => {
        if (server !== s) starting = null;
        deps.log(`the hook endpoint faulted: ${err.message}`);
        reject(err);
      });
      s.listen(0, '127.0.0.1', () => {
        const address = s.address() as AddressInfo | null;
        if (!address || typeof address !== 'object' || address.address !== '127.0.0.1' || !address.port) {
          starting = null;
          s.close();
          reject(new Error('IT DID NOT BIND TO 127.0.0.1'));
          return;
        }
        token = Buffer.from(fresh, 'latin1');
        port = address.port;
        server = s;
        starting = null;
        all.tokens = HOOK_RATE.all.burst;
        all.at = deps.now();
        deps.log(`hook endpoint on 127.0.0.1:${port}`);
        resolve(port);
      });
    });
    return starting;
  };

  const stop = (): Promise<void> => {
    const s = server;
    const keeper = sockets;
    server = null;
    sockets = null;
    port = 0;
    token = Buffer.alloc(0);
    issued.clear();
    if (!s) return Promise.resolve();
    return new Promise<void>((resolve) => {
      s.close(() => resolve());
      keeper?.closeAll();
      s.closeAllConnections();
    });
  };

  return {
    start,
    stop,
    where: () => (server && port ? { address: '127.0.0.1', port } : null),
    hooksFor(sessionId) {
      if (!server || !port || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
      if (!issued.has(sessionId)) {
        while (issued.size >= MAX_SESSIONS) {
          const oldest = issued.keys().next().value;
          if (oldest === undefined) break;
          issued.delete(oldest);
        }
        issued.set(sessionId, { tokens: HOOK_RATE.session.burst, at: deps.now() });
      }
      const secret = token.toString('latin1');
      const hooks: Record<string, WbHookGroup[]> = {};
      for (const event of WB_HOOK_EVENTS) {
        // Type, address, timeout: no `onFailure`, so a hook that fails decides nothing.
        const handler: WbHookHandler = { type: 'http', url: `http://127.0.0.1:${port}/wb/${secret}/${sessionId}/${event}`, timeout: HOOK_TIMEOUT_S };
        const matcher = WB_HOOK_MATCHERS[event];
        hooks[event] = [matcher ? { matcher, hooks: [handler] } : { hooks: [handler] }];
      }
      return { hooks };
    },
    forget(sessionId) { issued.delete(sessionId); },
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    stats: () => ({ ...counts, open: sockets?.open() ?? 0, evicted: sockets?.evicted() ?? 0, refused: { ...counts.refused } })
  };
}

/* ────────────────────────── the launch side: one function ────────────────────────── */

let active: ClaudeHooks | null = null;

/** The endpoint of this run. Made once, at startup (index.ts); `start()` is the caller's to await. */
export function initClaudeHooks(deps: ClaudeHooksDeps): ClaudeHooks {
  active = createClaudeHooks(deps);
  return active;
}

/**
 * THE ONE FUNCTION THE LAUNCH PATH CALLS (services/agent-pty.ts, where the console writes the
 * `--settings` file for one embedded launch): the same settings with the Workbench's hooks added.
 *
 * It cannot fail a launch and cannot change one it has nothing to add to: with no endpoint
 * listening, an id it does not know the shape of, settings it cannot compose, or any error at all,
 * it returns THE VERY OBJECT IT WAS GIVEN, and the session starts exactly as it did before this
 * function existed.
 */
export function withWorkbenchHooks<T>(settings: T, sessionId: string): T {
  const endpoint = active;
  if (!endpoint) return settings;
  try {
    const extra = endpoint.hooksFor(sessionId);
    if (!extra) return settings;
    const composed = composeHookSettings(settings, extra);
    if (!composed) { endpoint.forget(sessionId); return settings; }
    return composed as unknown as T;
  } catch {
    try { endpoint.forget(sessionId); } catch { /* nothing to forget */ }
    return settings;
  }
}
