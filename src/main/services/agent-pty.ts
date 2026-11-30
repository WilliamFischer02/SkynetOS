import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { app } from 'electron';
import {
  agentReduce,
  childEnv,
  hookSettings,
  hookUrl,
  initialStatus,
  MAX_PROMPT_CHARS,
  parseHookPath,
  pasteSequence,
  plainTail,
  screenQuestion,
  typable,
  withStaleness,
  type AgentEvent,
  type AgentStatus,
  type HookPayload
} from '@shared/agent-state.js';
import { appendFeed, feedFromHook, type FeedEntry } from '@shared/console.js';
import { which } from './which.js';

/**
 * Embedded sessions: Claude Code in a terminal SkynetOS owns (docs/12-CONSOLE.md).
 *
 * A popout session runs in a Windows Terminal window SkynetOS can only look at from outside: it
 * knows the shell is alive and nothing more, and the only way in is to bring the window forward
 * and simulate keys. An embedded session is the same interactive `claude`, in a real pseudo-console
 * (ConPTY, through node-pty), held by this process. So:
 *
 *   - what it prints is ours to show, in any window and on any paired device;
 *   - what it is sent is a write to its input, with no window focus and no simulated keyboard;
 *   - what it is DOING comes from Claude Code's own hooks, passed for this launch by `--settings`
 *     and POSTed to a server on 127.0.0.1 that only this process knows the address of.
 *
 * Nothing here decides whether a session may start: that is session-manager.ts, which calls
 * `startAgentPty` in place of `openTerminal` for the `embedded` launch mode.
 */

/** node-pty's surface, as much of it as is used. Loaded lazily: it is a native module. */
interface Pty {
  pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}
interface PtyModule {
  spawn(file: string, args: string[], options: Record<string, unknown>): Pty;
}

let ptyModule: PtyModule | null | undefined;
let ptyLoadError: string | null = null;

function loadPty(): PtyModule | null {
  if (ptyModule !== undefined) return ptyModule;
  try {
    // A native module, optional in package.json: required at run time so a machine without it
    // still starts, and says so on the tab instead of at boot.
    const require = createRequire(import.meta.url);
    ptyModule = require('node-pty') as PtyModule;
  } catch (err) {
    ptyModule = null;
    ptyLoadError = (err as Error).message.split('\n')[0] ?? 'node-pty did not load';
    console.warn(`[console] node-pty unavailable: ${ptyLoadError}`);
  }
  return ptyModule;
}

/** How much of a session's output is kept to redraw a tab that opens late. */
const BUFFER_BYTES = 400_000;
/** Output is pushed in batches: a busy terminal writes thousands of small chunks a second. */
const FLUSH_MS = 16;
/** STARTING becomes READY once the first screen has been quiet this long. */
const READY_QUIET_MS = 2500;

interface Live {
  pty: Pty;
  status: AgentStatus;
  buffer: string;
  pending: string;
  flush: NodeJS.Timeout | null;
  ready: NodeJS.Timeout | null;
  cols: number;
  rows: number;
  onExit: (code: number | null) => void;
  /** The conversation as the hooks told it (packages/shared/console.ts § the conversation feed). */
  feed: FeedEntry[];
  feedSeq: number;
  /** Claude Code is showing a question of its own (a folder to trust). Cleared by a key at it. */
  asking: boolean;
  askCheck: NodeJS.Timeout | null;
}

const live = new Map<string, Live>();
/** Statuses of sessions that have closed, kept until the session manager forgets the session. */
const closed = new Map<string, AgentStatus>();

/** Feeds of sessions that have closed, kept as long as their status is. */
const closedFeeds = new Map<string, FeedEntry[]>();

type FeedListener = (item: { sessionId: string; entry: FeedEntry }) => void;
type TurnEndListener = (turn: { sessionId: string; text: string }) => void;
const feedListeners = new Set<FeedListener>();
const turnEndListeners = new Set<TurnEndListener>();

export function onAgentFeed(listener: FeedListener): () => void {
  feedListeners.add(listener);
  return () => feedListeners.delete(listener);
}

/** A turn finished, with the whole of its last message. Group chats and queued messages wait on this. */
export function onAgentTurnEnd(listener: TurnEndListener): () => void {
  turnEndListeners.add(listener);
  return () => turnEndListeners.delete(listener);
}

export function agentFeed(sessionId: string): FeedEntry[] {
  return live.get(sessionId)?.feed ?? closedFeeds.get(sessionId) ?? [];
}

function pushFeed(sessionId: string, partial: Omit<FeedEntry, 'id' | 'at'>): void {
  const entry = live.get(sessionId);
  if (!entry) return;
  const item: FeedEntry = { ...partial, id: ++entry.feedSeq, at: Date.now() };
  entry.feed = appendFeed(entry.feed, item);
  for (const listener of feedListeners) listener({ sessionId, entry: item });
}

/** A line SkynetOS itself adds to a session's conversation: a file attached, a message delivered. */
export function addFeedNote(sessionId: string, text: string): void {
  pushFeed(sessionId, { role: 'note', text });
}

function onHook(sessionId: string, payload: HookPayload & Record<string, unknown>): void {
  apply(sessionId, { kind: 'hook', payload });
  const item = feedFromHook(payload);
  if (item) pushFeed(sessionId, item);
  if (payload.hook_event_name === 'Stop') {
    const text = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '';
    for (const listener of turnEndListeners) {
      try { listener({ sessionId, text }); } catch (err) { console.warn('[console] a turn-end listener failed:', (err as Error).message); }
    }
  }
}

type StatusListener = (statuses: AgentStatus[]) => void;
type DataListener = (chunk: { sessionId: string; data: string }) => void;
const statusListeners = new Set<StatusListener>();
const dataListeners = new Set<DataListener>();

export function onAgentStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

export function onAgentData(listener: DataListener): () => void {
  dataListeners.add(listener);
  return () => dataListeners.delete(listener);
}

/** Every embedded session's status as it should be shown now (STUCK is derived here). */
export function agentStatuses(): AgentStatus[] {
  const now = Date.now();
  return [
    ...[...live.values()].map((l) => withStaleness(l.status, now)),
    ...closed.values()
  ];
}

export function agentStatus(sessionId: string): AgentStatus | null {
  const entry = live.get(sessionId);
  if (entry) return withStaleness(entry.status, Date.now());
  return closed.get(sessionId) ?? null;
}

let lastPushed = '';
function pushStatus(): void {
  const statuses = agentStatuses();
  // `lastSignal` moves with every byte of output; a push per byte would be the firehose again.
  const key = JSON.stringify(statuses.map((s) => ({ ...s, lastSignal: 0 })));
  if (key === lastPushed) return;
  lastPushed = key;
  for (const listener of statusListeners) listener(statuses);
}

function apply(sessionId: string, event: AgentEvent): void {
  const entry = live.get(sessionId);
  if (!entry) {
    // `seen` is the one event a closed session still takes: its DONE must be clearable.
    const old = closed.get(sessionId);
    if (old && event.kind === 'seen') { closed.set(sessionId, agentReduce(old, event, Date.now())); pushStatus(); }
    return;
  }
  entry.status = agentReduce(entry.status, event, Date.now());
  pushStatus();
}

/* ───────────────────────────── the hook server ───────────────────────────── */

let server: Server | null = null;
let hookPort = 0;
const hookToken = randomBytes(24).toString('base64url');

/**
 * Listen for hooks on 127.0.0.1, on a port the OS picks.
 *
 * The address is a secret of this run: the path carries a random token, and a request without it
 * is answered 404 and changes nothing. A hook only ever REPORTS; the answer is always `{}`, so
 * nothing this server says can allow a tool, block one, or put words in a session's context.
 */
export function startHookServer(): Promise<number> {
  if (server && hookPort) return Promise.resolve(hookPort);
  return new Promise((resolve, reject) => {
    const s = createServer((req, res) => {
      const sessionId = req.method === 'POST' ? parseHookPath(req.url ?? '', hookToken) : null;
      if (!sessionId) { res.writeHead(404).end(); return; }
      let body = '';
      let tooBig = false;
      req.on('data', (chunk: Buffer) => {
        if (tooBig) return;
        body += chunk.toString('utf8');
        // A hook payload carries tool input, which can be a whole file. Only a few fields are read.
        if (body.length > 4_000_000) { tooBig = true; body = ''; }
      });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
        if (tooBig) { apply(sessionId, { kind: 'output' }); return; }
        try {
          onHook(sessionId, JSON.parse(body) as HookPayload & Record<string, unknown>);
        } catch {
          // An unreadable hook is still a sign of life.
          apply(sessionId, { kind: 'output' });
        }
      });
    });
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const address = s.address();
      hookPort = typeof address === 'object' && address ? address.port : 0;
      server = s;
      console.log(`[console] hook server on 127.0.0.1:${hookPort}`);
      resolve(hookPort);
    });
  });
}

export function stopAgentPtys(): void {
  for (const [id, entry] of live) {
    try { entry.pty.kill(); } catch { /* already gone */ }
    live.delete(id);
  }
  server?.close();
  server = null;
  hookPort = 0;
}

/* ───────────────────────────── a session ───────────────────────────── */

export interface AgentPtyRequest {
  /** The SkynetOS session row id. */
  sessionId: string;
  /** Names this launch's staged files, as terminal.ts does. */
  key: string;
  cwd: string;
  /** `claudeArgs().args`: flags and their values, never free text. */
  args: readonly string[];
  /** The staged briefing, if there is one. Named to the session, never put on the command line. */
  promptFile?: string;
  /** Called once, when the process has gone. */
  onExit: (code: number | null) => void;
  /** More flags, already resolved: the loadout's files, the comms server's config (services/loadout.ts). */
  extraArgs?: readonly string[];
  /** Added to the session's environment: who it is, for the comms tools. Never a secret. */
  env?: Record<string, string>;
}

export type AgentPtyResult = { ok: true; pid: number } | { ok: false; error: string };

export function embeddedAvailable(): { ok: boolean; reason: string | null } {
  if (!loadPty()) return { ok: false, reason: `NODE-PTY DID NOT LOAD — ${ptyLoadError ?? 'unknown'}` };
  if (!which('claude.exe')) return { ok: false, reason: 'CLAUDE.EXE IS NOT ON PATH — INSTALL CLAUDE CODE' };
  return { ok: true, reason: null };
}

export async function startAgentPty(request: AgentPtyRequest): Promise<AgentPtyResult> {
  const pty = loadPty();
  if (!pty) return { ok: false, error: `EMBEDDED TERMINAL UNAVAILABLE — ${ptyLoadError ?? 'node-pty did not load'}` };
  // ConPTY starts a real executable. `claude.cmd` (the npm shim) is a batch file and would need a
  // shell in between, which is the quoting problem launch-script.ts exists to avoid.
  const claude = which('claude.exe');
  if (!claude) return { ok: false, error: 'CLAUDE.EXE IS NOT ON PATH — INSTALL CLAUDE CODE (THE NATIVE INSTALLER)' };

  let port: number;
  try {
    port = await startHookServer();
  } catch (err) {
    return { ok: false, error: `HOOK SERVER DID NOT START — ${(err as Error).message}` };
  }

  const dir = join(app.getPath('userData'), 'launch');
  mkdirSync(dir, { recursive: true });
  const settingsFile = join(dir, `${request.key}.hooks.json`);
  writeFileSync(settingsFile, JSON.stringify(hookSettings(hookUrl(port, hookToken, request.sessionId)), null, 2), 'utf8');

  const args = [...request.args, ...(request.extraArgs ?? []), '--settings', settingsFile];
  /*
   * The briefing is a FILE the session is told to read, as it is for a popout. One short, fixed
   * sentence goes on the command line; the briefing's own text (quotes, newlines, paths) never does.
   */
  if (request.promptFile) {
    args.push(`Read the file ${request.promptFile.replace(/\\/g, '/')} now and follow it. It is your briefing from SkynetOS.`);
  }

  const cols = 120;
  const rows = 34;
  let child: Pty;
  try {
    child = pty.spawn(claude, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: request.cwd,
      env: { ...childEnv(process.env), CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1', ...(request.env ?? {}) }
    });
  } catch (err) {
    return { ok: false, error: `THE TERMINAL DID NOT START — ${(err as Error).message}` };
  }

  const entry: Live = {
    pty: child,
    status: initialStatus(request.sessionId, Date.now()),
    buffer: '',
    pending: '',
    flush: null,
    ready: null,
    cols,
    rows,
    onExit: request.onExit,
    feed: [],
    feedSeq: 0,
    asking: false,
    askCheck: null
  };
  closedFeeds.delete(request.sessionId);
  live.set(request.sessionId, entry);
  closed.delete(request.sessionId);

  child.onData((data) => {
    entry.buffer += data;
    if (entry.buffer.length > BUFFER_BYTES) entry.buffer = entry.buffer.slice(-BUFFER_BYTES);
    entry.pending += data;
    entry.status = agentReduce(entry.status, { kind: 'output' }, Date.now());
    if (!entry.flush) {
      entry.flush = setTimeout(() => {
        entry.flush = null;
        const chunk = entry.pending;
        entry.pending = '';
        for (const listener of dataListeners) listener({ sessionId: request.sessionId, data: chunk });
      }, FLUSH_MS);
    }
    // The first screen keeps drawing for a second or two. READY is that drawing gone quiet.
    if (entry.status.phase === 'starting') {
      if (entry.ready) clearTimeout(entry.ready);
      entry.ready = setTimeout(() => {
        // Quiet, but is it at its prompt or at a question of Claude Code's own? Look before saying READY.
        if (!lookForQuestion(request.sessionId, entry)) apply(request.sessionId, { kind: 'ready' });
      }, READY_QUIET_MS);
    } else if (!entry.asking && (entry.status.phase === 'idle' || entry.status.phase === 'done')) {
      // Between turns a question can appear too (a folder added by hand). Checked once the output settles.
      if (entry.askCheck) clearTimeout(entry.askCheck);
      entry.askCheck = setTimeout(() => { entry.askCheck = null; lookForQuestion(request.sessionId, entry); }, 900);
    }
  });

  child.onExit((event) => {
    if (entry.askCheck) clearTimeout(entry.askCheck);
    /*
     * node-pty gives no exit code at all (undefined, not null) for a process that was killed
     * rather than one that returned. That undefined reached the sessions table as a bound
     * parameter and SQLite refused it, as an uncaught exception in main: William's "Provided
     * value cannot be bound to SQLite parameter 2", 2026-11-28, on pressing STOP.
     */
    const exitCode = typeof event?.exitCode === 'number' && Number.isFinite(event.exitCode) ? event.exitCode : null;
    if (entry.ready) clearTimeout(entry.ready);
    if (entry.flush) { clearTimeout(entry.flush); entry.flush = null; }
    if (entry.pending) {
      const chunk = entry.pending;
      entry.pending = '';
      for (const listener of dataListeners) listener({ sessionId: request.sessionId, data: chunk });
    }
    if (live.get(request.sessionId) === entry) {
      const ended = agentReduce(entry.status, { kind: 'exit', code: exitCode }, Date.now());
      live.delete(request.sessionId);
      closed.set(request.sessionId, ended);
      endedBuffers.set(request.sessionId, entry.buffer);
      closedFeeds.set(request.sessionId, entry.feed);
      pushStatus();
    }
    // Bookkeeping about a process that has already gone must never take main down with it.
    try { entry.onExit(exitCode); } catch (err) { console.error('[console] exit handler failed:', (err as Error).message); }
  });

  pushStatus();
  return { ok: true, pid: child.pid };
}

/**
 * Is this session sitting at one of Claude Code's own questions? If so, say NEEDS YOU with what it
 * is. Read from the screen because nothing else reports it; the pattern and its limits are in
 * `screenQuestion`. Never while a turn is in flight.
 */
function lookForQuestion(sessionId: string, entry: Live): boolean {
  if (live.get(sessionId) !== entry || entry.status.phase === 'working') return false;
  const question = screenQuestion(plainTail(entry.buffer));
  if (!question) return false;
  entry.asking = true;
  apply(sessionId, { kind: 'asking', detail: question });
  return true;
}

/** What a closed session last showed, so its tab still reads after the process has gone. */
const endedBuffers = new Map<string, string>();

/** Drop everything remembered about a session the session manager has forgotten. */
export function forgetAgent(sessionId: string): void {
  closed.delete(sessionId);
  endedBuffers.delete(sessionId);
  closedFeeds.delete(sessionId);
  pushStatus();
}

/** The session's recent output and its size, for a tab that opens after the output was sent. */
export function agentBuffer(sessionId: string): { data: string; cols: number; rows: number } | null {
  const entry = live.get(sessionId);
  if (entry) return { data: entry.buffer, cols: entry.cols, rows: entry.rows };
  const old = endedBuffers.get(sessionId);
  return old === undefined ? null : { data: old, cols: 120, rows: 34 };
}

/** Raw keys from the terminal view: exactly what the keyboard produced. */
export function writeAgent(sessionId: string, data: string): { ok: boolean; error?: string } {
  const entry = live.get(sessionId);
  if (!entry) return { ok: false, error: 'THAT SESSION IS NOT RUNNING' };
  if (typeof data !== 'string' || data.length > 100_000) return { ok: false, error: 'TOO MUCH INPUT AT ONCE' };
  entry.pty.write(data);
  if (entry.asking && (data.includes('\r') || data.includes('\x1b') && data.length === 1)) {
    // Enter or Esc at Claude Code's own question: it is answered. What comes next is read off the
    // screen again once it settles (another question, or its prompt).
    entry.asking = false;
    entry.buffer += '\n';
    apply(sessionId, { kind: 'answered' });
    const cut = entry.buffer.length;
    if (entry.ready) clearTimeout(entry.ready);
    entry.ready = setTimeout(() => {
      // Only what was drawn AFTER the answer counts: the old dialog's words are still in the buffer.
      const question = screenQuestion(plainTail(entry.buffer.slice(cut)));
      if (question) { entry.asking = true; apply(sessionId, { kind: 'asking', detail: question }); }
      else apply(sessionId, { kind: 'ready' });
    }, READY_QUIET_MS);
    return { ok: true };
  }
  // Enter is what answers a prompt or submits a line; the hooks say what it became.
  if (data.includes('\r')) apply(sessionId, { kind: 'sent' });
  return { ok: true };
}

/** A whole prompt: pasted as one block, then submitted. */
export function sendToAgent(sessionId: string, text: string): { ok: boolean; error?: string } {
  const entry = live.get(sessionId);
  if (!entry) return { ok: false, error: 'THAT SESSION IS NOT RUNNING' };
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) return { ok: false, error: 'NOTHING TO SEND' };
  if (trimmed.length > MAX_PROMPT_CHARS) return { ok: false, error: `TOO LONG — ${trimmed.length} CHARACTERS, THE LIMIT IS ${MAX_PROMPT_CHARS}` };
  if (entry.status.phase === 'starting') return { ok: false, error: 'STILL STARTING — TRY AGAIN IN A MOMENT' };
  entry.pty.write(typable(trimmed) ? trimmed : pasteSequence(trimmed));
  // Enter as its own write, after the paste has been taken: inside the paste it would be text.
  setTimeout(() => { if (live.get(sessionId) === entry) entry.pty.write('\r'); }, 350);
  /*
   * A built-in slash command (/model, /effort, /mcp, /compact) is not a turn: no hook follows it,
   * so claiming WORKING here left the tab WORKING for ever. A skill invoked by slash does start a
   * turn, and then `UserPromptSubmit` says so itself.
   */
  if (!trimmed.startsWith('/')) apply(sessionId, { kind: 'sent' });
  return { ok: true };
}

export function resizeAgent(sessionId: string, cols: number, rows: number): { ok: boolean } {
  const entry = live.get(sessionId);
  if (!entry) return { ok: false };
  const c = Math.max(40, Math.min(400, Math.floor(cols)));
  const r = Math.max(10, Math.min(200, Math.floor(rows)));
  if (!Number.isFinite(c) || !Number.isFinite(r)) return { ok: false };
  if (c === entry.cols && r === entry.rows) return { ok: true };
  entry.cols = c;
  entry.rows = r;
  try { entry.pty.resize(c, r); } catch { return { ok: false }; }
  return { ok: true };
}

export function markAgentSeen(sessionId: string): void {
  apply(sessionId, { kind: 'seen' });
}

export function killAgent(sessionId: string): boolean {
  const entry = live.get(sessionId);
  if (!entry) return false;
  try { entry.pty.kill(); } catch { /* already gone */ }
  return true;
}

export function isEmbeddedLive(sessionId: string): boolean {
  return live.has(sessionId);
}

/** STUCK is derived from the clock, so somebody has to look at the clock. Once a minute is enough. */
let staleTimer: NodeJS.Timeout | null = null;
export function startStaleWatch(): void {
  if (staleTimer) return;
  staleTimer = setInterval(pushStatus, 60_000);
  staleTimer.unref?.();
}
