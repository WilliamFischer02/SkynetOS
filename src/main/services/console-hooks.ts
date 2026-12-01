import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { hookUrl, type HookPayload } from '@shared/agent-state.js';
import { bodyClock, keepSockets, type SocketKeeper } from './hook-sockets.js';

/**
 * The console's hook listener: where an embedded session reports what it is doing (docs/12 § State).
 *
 * It was a few lines inside services/agent-pty.ts. It is its own file since review 3 (2026-11-30) so
 * that it can be run on loopback in a test with no Electron, and because it shared the weakness
 * found in the Workbench's endpoint: nothing bounded its connections or how long one could be held,
 * a connection could carry any number of requests, and a body was kept as it arrived, four megabytes
 * a request.
 *
 * WHAT IT IS. `127.0.0.1` only, a port the OS picks, this run's token in the path (compared in
 * constant time), POST only. A hook only REPORTS: the answer is `{}` and nothing else, so nothing
 * said here can allow a tool, block one, or put words in a session's context. Anything that is not a
 * hook for this run is a 404.
 *
 * WHAT A CONNECTION MAY COST (services/hook-sockets.ts). One request a connection, every reply ended
 * and sent with `Connection: close`, the connection destroyed when the other end closes or a second
 * later. Headers within 5 s, at most `CONSOLE_HOOK_MAX_CONNECTIONS` at once with one that is already
 * there closed for a newcomer (never the newcomer), and no more than half of them mid-request.
 *
 * AND WHAT A BODY MAY COST (review 4, 2026-11-30). Anyone holding the hook URL (it is in every
 * launched session's settings file) could send whole headers and no body down 128 sockets; each
 * held its place for the ten seconds a request was given, and the real hook, the newcomer, was the
 * one closed to make room: 10 real hooks sent, 0 answered. Now a body that was let in has
 * `CONSOLE_HOOK_BODY_IDLE_MS` between its pieces and `CONSOLE_HOOK_BODY_MS` in all (`bodyClock`);
 * one that does not come is closed and not heard. A body over `CONSOLE_HOOK_BODY_CAP` is NOT READ
 * (by its own account, at once; or from where it crosses the cap): the hook is then only a sign of
 * life. A request that is not a hook of this run is a 404 at once, and not a byte of its body is
 * read. Every reply is written to the socket by one function (`answer`) so that the connection's
 * end is this file's to decide: Node's own response would read whatever body is still coming.
 *
 * WHAT IT IS NOT: a witness. The token is one for the run and sits in every launched session's
 * settings file, which any process of William's can read. A forged hook can therefore say anything
 * about any session. What it can no longer do is unlock typing: `sendToAgent` reads the terminal's
 * own screen (docs/07 § The console).
 *
 * No Electron import.
 */

/** The most of a hook's body that is held, bytes. A payload carries tool input, which can be a whole file. */
export const CONSOLE_HOOK_BODY_CAP = 4_000_000;
export const CONSOLE_HOOK_MAX_CONNECTIONS = 128;
/** The server's own net under the two clocks below. */
const REQUEST_MS = 10_000;
const HEADERS_MS = 5_000;
const LINGER_MS = 1_000;
const TOKEN_BYTES = 24;
/**
 * How long a hook that was let in may go with not one piece of its body arriving, ms; and how long
 * its body is given in all. It comes from this machine, written by the call that wrote its headers.
 * A quarter of a second with nothing is a client that is not sending one. Two seconds in all: the
 * most that is kept is `CONSOLE_HOOK_BODY_CAP` (4 MB), which crosses loopback in a few hundredths of
 * a second (measured, test/review4-hooks.test.ts), and Claude Code itself stops waiting for this
 * listener after five (`hookSettings`). Time main was too busy to read is not counted (`bodyClock`).
 */
export const CONSOLE_HOOK_BODY_IDLE_MS = 250;
export const CONSOLE_HOOK_BODY_MS = 2_000;

const HOOK_PATH = /^\/hook\/([A-Za-z0-9_-]{16,128})\/([0-9a-f-]{36})$/;
const REPLY = '{}';
/** The two replies, every byte of each. A hook only reports: neither says anything a session could act on. */
const REPLY_200 = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${REPLY.length}\r\nConnection: close\r\n\r\n${REPLY}`, 'latin1');
const REPLY_404 = Buffer.from('HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: 0\r\nConnection: close\r\n\r\n', 'latin1');

export interface ConsoleHooksDeps {
  /** `n` random bytes (`crypto.randomBytes`): this run's token. */
  random(n: number): Buffer;
  /** A hook, read: which session, and its payload. */
  onHook(sessionId: string, payload: HookPayload & Record<string, unknown>): void;
  /** A hook that could not be read (too large, not JSON): still a sign that the session is alive. */
  onSign(sessionId: string): void;
  log(line: string): void;
  /** Left out everywhere but a test. */
  requestMs?: number;
  lingerMs?: number;
  maxConnections?: number;
  bodyIdleMs?: number;
  bodyMs?: number;
}

export interface ConsoleHooksStats {
  /** Hooks read and handed on. */
  heard: number;
  /** Hooks heard as a sign of life only. */
  unread: number;
  /** Requests that were not a hook of this run: answered 404. */
  refused: number;
  /** Let in, and the body did not come in time: closed, not heard. */
  late: number;
  /** A second request on a connection that had had its one: closed, not answered. */
  repeated: number;
  open: number;
  evicted: number;
}

export interface ConsoleHooks {
  /** Listen on 127.0.0.1, on a port the OS picks. Resolves to the port. Asking twice is one server. */
  start(): Promise<number>;
  stop(): void;
  /** The address one session's hooks are sent to. Null until it listens. */
  urlFor(sessionId: string): string | null;
  stats(): ConsoleHooksStats;
}

export function createConsoleHooks(deps: ConsoleHooksDeps): ConsoleHooks {
  let server: Server | null = null;
  let starting: Promise<number> | null = null;
  let sockets: SocketKeeper | null = null;
  let port = 0;
  const token = deps.random(TOKEN_BYTES).toString('base64url');
  const tokenBytes = Buffer.from(token, 'latin1');
  const counts = { heard: 0, unread: 0, refused: 0, late: 0, repeated: 0 };
  const answered = new WeakSet<Duplex>();
  let bodyLimits = { idleMs: CONSOLE_HOOK_BODY_IDLE_MS, wholeMs: CONSOLE_HOOK_BODY_MS };

  const sameToken = (candidate: string): boolean => {
    const given = Buffer.from(candidate, 'latin1');
    if (given.length !== tokenBytes.length) { timingSafeEqual(tokenBytes, tokenBytes); return false; }
    return timingSafeEqual(given, tokenBytes);
  };

  /**
   * THE ONLY WRITE TO A SOCKET IN THIS FILE: one of the two replies, once, with the end of the stream
   * after it, and the connection is over.
   *   'read'  its request was read whole: destroyed when the other end closes, or a second later;
   *   'now'   it was not a hook of this run: nothing more is read, destroyed as the reply leaves;
   *   'soon'  a hook whose body is not being read (over the cap): nothing more is read, and it is
   *           left a second to take its reply while it is still sending.
   */
  const answer = (socket: Duplex, status: 200 | 404, then: 'read' | 'now' | 'soon'): void => {
    if (answered.has(socket)) return;
    answered.add(socket);
    if (socket.destroyed || !socket.writable) { socket.destroy(); return; }
    socket.end(status === 200 ? REPLY_200 : REPLY_404);
    if (!sockets) { socket.destroy(); return; }
    if (then === 'read') sockets.retire(socket); else sockets.close(socket, then);
  };

  /** A hook that could not be read (too large to keep, or not JSON): still a sign that the session is alive. */
  const sign = (sessionId: string): void => {
    counts.unread++;
    try { deps.onSign(sessionId); } catch (err) { deps.log(`a hook could not be taken in: ${(err as Error).message}`); }
  };

  const handle = (req: IncomingMessage): void => {
    const socket = req.socket;
    if (sockets && !sockets.first(socket)) { counts.repeated++; socket.destroy(); return; }
    const match = req.method === 'POST' ? HOOK_PATH.exec(req.url ?? '') : null;
    const sessionId = match && sameToken(match[1]!) ? match[2]! : null;
    // Not a hook of this run: a 404 at once. No listener is put on its body, and nothing waits for it.
    if (!sessionId) { counts.refused++; answer(socket, 404, 'now'); return; }
    // It SAYS it is over the cap: not a byte of it is read, and it is a sign of life now.
    if (Number(req.headers['content-length']) > CONSOLE_HOOK_BODY_CAP) { answer(socket, 200, 'soon'); sign(sessionId); return; }

    let size = 0;
    let parts: Buffer[] = [];
    let settled = false;
    const clock = bodyClock(bodyLimits, () => {
      // Let in, and its body did not come: closed, and not heard. Nothing is owed to it.
      if (settled) return;
      settled = true;
      parts = [];
      counts.late++;
      socket.destroy();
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
      if (size <= CONSOLE_HOOK_BODY_CAP) { parts.push(chunk); return; }
      // It had no length, or lied about it, and has crossed the cap: it stops being read here.
      settle();
      parts = [];
      req.pause();
      answer(socket, 200, 'soon');
      sign(sessionId);
    });
    // Cut short (the connection went, or the server's own timeout ended it): nothing was learned.
    req.on('error', () => { settle(); });
    socket.once('close', () => { settle(); });
    req.once('end', () => {
      if (!settle()) return;
      answer(socket, 200, 'read');
      const body = Buffer.concat(parts, size).toString('utf8');
      parts = [];
      let payload: unknown = null;
      try { payload = JSON.parse(body); } catch { payload = null; }
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) { sign(sessionId); return; }
      try {
        counts.heard++;
        deps.onHook(sessionId, payload as HookPayload & Record<string, unknown>);
      } catch (err) {
        deps.log(`a hook could not be taken in: ${(err as Error).message}`);
      }
    });
  };

  const start = (): Promise<number> => {
    if (server && port) return Promise.resolve(port);
    if (starting) return starting;
    starting = new Promise<number>((resolve, reject) => {
      const requestMs = Math.max(50, deps.requestMs ?? REQUEST_MS);
      const wholeMs = Math.max(20, Math.min(deps.bodyMs ?? CONSOLE_HOOK_BODY_MS, requestMs));
      bodyLimits = { idleMs: Math.max(10, Math.min(deps.bodyIdleMs ?? CONSOLE_HOOK_BODY_IDLE_MS, wholeMs)), wholeMs };
      const s = createServer({
        maxHeaderSize: 8 * 1024,
        requestTimeout: requestMs,
        headersTimeout: Math.min(HEADERS_MS, requestMs),
        keepAliveTimeout: 1_000,
        connectionsCheckingInterval: Math.min(1_000, Math.ceil(requestMs / 2))
      });
      s.on('request', handle);
      const keeper = keepSockets(s, {
        max: Math.max(1, deps.maxConnections ?? CONSOLE_HOOK_MAX_CONNECTIONS),
        idleMs: requestMs + 1_000,
        lingerMs: Math.max(20, deps.lingerMs ?? LINGER_MS)
      });
      // Not HTTP, too large a header, or too slow: closed. Nothing is owed to it.
      s.on('clientError', (_err, socket) => { socket.destroy(); });
      s.on('upgrade', (_req, socket) => { socket.destroy(); });
      s.on('connect', (_req, socket) => { socket.destroy(); });
      s.on('error', (err) => {
        if (server !== s) starting = null;
        deps.log(`the hook listener faulted: ${err.message}`);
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
        port = address.port;
        server = s;
        sockets = keeper;
        starting = null;
        deps.log(`hook server on 127.0.0.1:${port}`);
        resolve(port);
      });
    });
    return starting;
  };

  return {
    start,
    stop() {
      const s = server;
      const keeper = sockets;
      server = null;
      sockets = null;
      port = 0;
      if (!s) return;
      s.close();
      keeper?.closeAll();
      s.closeAllConnections();
    },
    urlFor: (sessionId) => (server && port ? hookUrl(port, token, sessionId) : null),
    stats: () => ({ ...counts, open: sockets?.open() ?? 0, evicted: sockets?.evicted() ?? 0 })
  };
}
