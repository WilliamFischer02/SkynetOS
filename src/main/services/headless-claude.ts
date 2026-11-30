import { spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import {
  HEADLESS_ENV,
  WARM_CLEAR,
  WARM_CLEAR_TIMEOUT_MS,
  WARM_IDLE_MS,
  WARM_MAX_STRIKES,
  clearWorked,
  headlessClaudeArgs,
  parseWarmLine,
  unknownOption,
  warmShouldRecycle,
  warmUserLine,
  type WarmEvent,
  type WarmUsage
} from '@shared/converse.js';
import { which } from './which.js';
import { skynetRoot } from './target-resolver.js';

/**
 * Headless `claude` that can only answer text: no tool, no MCP server, no thinking
 * (packages/shared/converse.ts `headlessClaudeArgs`; docs/07 § JARVIS Voice). Conversation and the
 * planner both call this; it was two copies until 2026-09-27.
 *
 * Since 2026-11-11 each role (`tag`: 'planner', 'converse') keeps ONE process alive, `WarmClaude`:
 * `claude -p --input-format stream-json --output-format stream-json --verbose` with exactly the
 * one-shot call's arguments otherwise, one user message per call, the answer read from that turn's
 * `result` event, then `/clear` so the next call starts from the system prompt alone. The CLI
 * starting (~1.6 s of every call, docs/11 § Where the time goes) is paid once per process, and a
 * process can be started before the first sentence (`prewarmClaude`). The process is killed after
 * 10 minutes without a call, replaced after 20 turns or 15 minutes, and stopped at quit
 * (`stopWarmClaude`); if its stdin pipe closes because SkynetOS died, it ends on its own.
 *
 * Whenever the warm process cannot answer (it is not there, it died, this CLI rejects its
 * arguments, a call is already in flight on it), the call is made the old way, one `claude -p`
 * with the prompt on stdin (`oneShotClaude`), in the time that is left. Those children are tracked
 * too, and killed at quit with the warm ones (`killOneShotClaude`).
 *
 * A CLI that does not know `--safe-mode` or `--tools` exits at once with "unknown option": the call
 * is made again with the 2026-09-24 argument list, and that list is used for the rest of the run
 * (one-shot only: no warm process for a CLI that old).
 */

export type HeadlessReason = 'missing' | 'timeout' | 'error' | null;

let legacy = false;

/** Every one-shot child still running: killed at quit, as the warm processes are (docs/06 item 26). */
const oneShots = new Set<ChildProcess>();

/** How many one-shot calls are in flight. */
export function oneShotClaudeCount(): number {
  return oneShots.size;
}

/** Kill every one-shot child still running (quit). Each call resolves `error`. Returns how many went. */
export function killOneShotClaude(): number {
  let n = 0;
  for (const child of oneShots) {
    try { child.kill(); n++; } catch { /* going anyway */ }
  }
  return n;
}

/**
 * One `claude -p` with the prompt on stdin, answered by its whole stdout: the call made whenever the
 * warm process cannot take it. Exported for its test, which runs node in claude's place.
 */
export function oneShotClaude(exe: string, prompt: string, args: string[], timeoutMs: number, tag: string): Promise<{ text: string | null; reason: HeadlessReason; stderr: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const finish = (result: { text: string | null; reason: HeadlessReason }): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...result, stderr: err });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, args, { cwd: skynetRoot(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...HEADLESS_ENV } });
    } catch (spawnErr) {
      console.warn(`[${tag}] could not start claude:`, (spawnErr as Error).message);
      finish({ text: null, reason: 'error' });
      return;
    }
    oneShots.add(child);
    hookQuit();
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* going anyway */ }
      finish({ text: null, reason: 'timeout' });
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
    child.stdin?.on('error', () => { /* the process went first; 'close' reports it */ });
    child.on('error', (spawnErr) => { console.warn(`[${tag}] claude failed:`, spawnErr.message); finish({ text: null, reason: 'error' }); });
    child.on('close', (code) => {
      oneShots.delete(child);
      // Killed by us (a timeout, or quit): the exit is the expected one, not news.
      if (code !== 0 && !child.killed) console.warn(`[${tag}] claude exited ${code}: ${err.trim().slice(0, 300)}`);
      finish({ text: code === 0 ? out : null, reason: code === 0 ? null : 'error' });
    });
    child.stdin?.end(prompt, 'utf8');
  });
}

/* ────────────────────────── the warm process ────────────────────────── */

type ResultEvent = Extract<WarmEvent, { kind: 'result' }>;
type Exchange = { kind: 'result'; ev: ResultEvent; sawReset: boolean } | { kind: 'exit' } | { kind: 'timeout' };

interface Proc {
  child: ChildProcess;
  /** The arguments it was started with: a call with other arguments (a new model) replaces it. */
  key: string;
  spawnedAt: number;
  /** Answered turns. */
  turns: number;
  /** stdout not yet split into lines. */
  buf: string;
  /** The tail of stderr, for `unknownOption`. */
  err: string;
  /** Who reads the next events: the call in flight, or the `/clear` after it. */
  listener: ((ev: WarmEvent) => void) | null;
  onExit: (() => void) | null;
  exited: boolean;
  /** Killed on purpose (idle, recycle, timeout, stop): its ending says nothing about the CLI. */
  killed: boolean;
  /** Settles true once the session is empty and the process can take the next message. */
  ready: Promise<boolean>;
}

export type WarmAnswer =
  | { kind: 'answer'; text: string | null; reason: HeadlessReason; ms: number; turn: number; cold: boolean; usage?: WarmUsage }
  /** The warm process could not take this call: make it one-shot, in the time that is left. */
  | { kind: 'fallback'; why: string };

export interface WarmDeps {
  spawn(exe: string, args: string[]): ChildProcess;
  now(): number;
}

const realDeps: WarmDeps = {
  spawn: (exe, args) => spawn(exe, args, { cwd: skynetRoot(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...HEADLESS_ENV } }),
  now: () => Date.now()
};

/** A deadline on a promise: its value, or 'timeout'. */
function within<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), Math.max(1, ms));
    void p.then((v) => { clearTimeout(timer); resolve(v); });
  });
}

/**
 * One role's warm `claude -p` process. One call at a time on it; a second call while one is in
 * flight is answered `fallback` (the caller runs it one-shot), never queued behind the first.
 */
export class WarmClaude {
  private proc: Proc | null = null;
  private busy = false;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private strikes = 0;
  /** Why the warm process is off for the rest of the run, or null. */
  private disabled: string | null = null;
  /** This CLI empties a session on `/clear`. False: a new process after every turn instead. */
  private clears = true;
  /** `stop` arrived during a call: the process goes when the call ends. */
  private retire = false;
  private readonly deps: WarmDeps;

  constructor(readonly tag: string, deps: Partial<WarmDeps> = {}) {
    this.deps = { ...realDeps, ...deps };
  }

  /** For tests and the console: is a process up, how many turns has it answered, is warm off. */
  status(): { alive: boolean; turns: number; busy: boolean; disabled: string | null; clears: boolean } {
    const p = this.proc;
    return { alive: Boolean(p && !p.exited), turns: p?.turns ?? 0, busy: this.busy, disabled: this.disabled, clears: this.clears };
  }

  /** Resolves once the current process (if any) is ready for a message; for tests and the probe. */
  async whenReady(): Promise<boolean> {
    const p = this.proc;
    return p && !p.exited ? p.ready : false;
  }

  /** Start the process now (and empty its session, which also finishes the CLI's start) so the next call pays nothing. */
  warm(exe: string, args: string[]): void {
    if (this.disabled || this.busy) return;
    this.retire = false;
    const key = args.join('\u0000');
    const p = this.proc;
    if (p && !p.exited && p.key === key) { this.armIdle(); return; }
    if (p) this.kill(p);
    this.proc = this.start(exe, args, key, true);
    this.armIdle();
  }

  /** Ask one question on the warm process. */
  async ask(exe: string, args: string[], prompt: string, timeoutMs: number): Promise<WarmAnswer> {
    if (this.disabled) return { kind: 'fallback', why: this.disabled };
    if (this.busy) return { kind: 'fallback', why: 'a call is already in flight on it' };
    // A message that starts with "/" would run as a Claude Code command, not reach the model.
    if (/^\s*\//.test(prompt)) return { kind: 'fallback', why: 'the prompt starts with "/"' };
    this.busy = true;
    this.retire = false;
    this.stopIdle();
    const started = this.deps.now();
    const left = (): number => timeoutMs - (this.deps.now() - started);
    const key = args.join('\u0000');
    try {
      let p = this.proc;
      if (p && (p.exited || p.key !== key)) { this.kill(p); p = null; }
      let cold = !p;
      if (!p) p = this.proc = this.start(exe, args, key, false);
      if (!p) return { kind: 'fallback', why: 'it could not be started' };
      // The `/clear` after the last turn (or the first one, on a pre-warmed process) must finish
      // before the next message, or the message would land in the old session.
      const ready = await within(p.ready, left());
      if (ready === 'timeout') {
        this.kill(p);
        return { kind: 'answer', text: null, reason: 'timeout', ms: this.deps.now() - started, turn: 0, cold };
      }
      if (!ready) {
        // The clear failed and that process is gone: a fresh one for this call.
        cold = true;
        p = this.proc = this.start(exe, args, key, false);
        if (!p) return { kind: 'fallback', why: 'it could not be restarted' };
      }
      const r = await this.exchange(p, prompt, left());
      if (r.kind === 'timeout') {
        this.kill(p);
        return { kind: 'answer', text: null, reason: 'timeout', ms: this.deps.now() - started, turn: p.turns + 1, cold };
      }
      if (r.kind === 'exit') {
        // Stopped on purpose mid-call (quit): no answer, and nothing to retry.
        if (p.killed) return { kind: 'answer', text: null, reason: 'error', ms: this.deps.now() - started, turn: p.turns + 1, cold };
        if (unknownOption(p.err)) this.disable('this claude rejects the warm arguments');
        else if (++this.strikes >= WARM_MAX_STRIKES) this.disable(`it died ${this.strikes} times in a row`);
        return { kind: 'fallback', why: `it ended before answering${p.err.trim() ? `: ${p.err.trim().slice(0, 200)}` : ''}` };
      }
      this.strikes = 0;
      p.turns++;
      this.afterTurn(p, exe, args, key);
      return { kind: 'answer', text: r.ev.text, reason: r.ev.ok ? null : 'error', ms: this.deps.now() - started, turn: p.turns, cold, usage: r.ev.usage };
    } finally {
      this.busy = false;
      if (this.retire) this.stop(true);
      else this.armIdle();
    }
  }

  /** Kill the process. During a call, unless `now`, it goes when the call ends. */
  stop(now = false): void {
    if (this.busy && !now) { this.retire = true; return; }
    this.retire = false;
    this.stopIdle();
    if (this.proc) this.kill(this.proc);
    this.proc = null;
  }

  private start(exe: string, args: string[], key: string, prime: boolean): Proc | null {
    let child: ChildProcess;
    try {
      child = this.deps.spawn(exe, args);
    } catch (err) {
      console.warn(`[${this.tag}] could not start a warm claude:`, (err as Error).message);
      return null;
    }
    const p: Proc = { child, key, spawnedAt: this.deps.now(), turns: 0, buf: '', err: '', listener: null, onExit: null, exited: false, killed: false, ready: Promise.resolve(true) };
    // Decoded as a stream, so a character split across two chunks is not mangled.
    if (typeof child.stdout?.setEncoding === 'function') child.stdout.setEncoding('utf8');
    child.stdout?.on('data', (chunk: Buffer | string) => {
      p.buf += chunk.toString();
      let at: number;
      while ((at = p.buf.indexOf('\n')) >= 0) {
        const line = p.buf.slice(0, at);
        p.buf = p.buf.slice(at + 1);
        const ev = parseWarmLine(line);
        if (ev && p.listener) p.listener(ev);
      }
    });
    child.stderr?.on('data', (chunk: Buffer | string) => { p.err = (p.err + chunk.toString()).slice(-4096); });
    // Writing to a process that has just gone raises EPIPE on stdin; 'close' reports the end.
    child.stdin?.on('error', () => { /* handled by 'close' */ });
    const gone = (): void => {
      if (p.exited) return;
      p.exited = true;
      if (this.proc === p) this.proc = null;
      // A process that ends on its own at once with "unknown option" (a CLI without stream-json): warm is off.
      if (!p.killed && unknownOption(p.err)) this.disable('this claude rejects the warm arguments');
      const onExit = p.onExit;
      p.onExit = null;
      onExit?.();
    };
    child.on('error', (err) => { console.warn(`[${this.tag}] warm claude failed:`, err.message); gone(); });
    child.on('close', (code) => {
      if (!p.killed && code !== 0) console.warn(`[${this.tag}] warm claude exited ${code}: ${p.err.trim().slice(0, 300)}`);
      gone();
    });
    if (prime && this.clears) p.ready = this.clear(p);
    return p;
  }

  /** Write one message and wait for its turn's `result`, the process ending, or the deadline. */
  private exchange(p: Proc, text: string, timeoutMs: number): Promise<Exchange> {
    return new Promise((resolve) => {
      let sawReset = false;
      let settled = false;
      const done = (r: Exchange): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (p.listener === listener) p.listener = null;
        if (p.onExit === onExit) p.onExit = null;
        resolve(r);
      };
      const timer = setTimeout(() => done({ kind: 'timeout' }), Math.max(1, timeoutMs));
      const listener = (ev: WarmEvent): void => {
        if (ev.kind === 'reset') sawReset = true;
        else if (ev.kind === 'result') done({ kind: 'result', ev, sawReset });
      };
      const onExit = (): void => done({ kind: 'exit' });
      p.listener = listener;
      p.onExit = onExit;
      if (p.exited || !p.child.stdin || p.child.stdin.destroyed) { done({ kind: 'exit' }); return; }
      try {
        p.child.stdin.write(warmUserLine(text), 'utf8');
      } catch {
        done({ kind: 'exit' });
      }
    });
  }

  /** Empty the session (`/clear`, run by the CLI itself, no model call). False: the process was killed. */
  private async clear(p: Proc): Promise<boolean> {
    const r = await this.exchange(p, WARM_CLEAR, WARM_CLEAR_TIMEOUT_MS);
    if (r.kind === 'result' && clearWorked(r.sawReset, r.ev)) return true;
    if (r.kind === 'result') {
      this.clears = false;
      console.warn(`[${this.tag}] this claude does not clear a warm session; a new process after every turn from now on`);
    } else if (r.kind === 'timeout') {
      console.warn(`[${this.tag}] the warm claude did not clear its session in ${WARM_CLEAR_TIMEOUT_MS} ms`);
    }
    this.kill(p);
    return false;
  }

  /** After an answer: empty the session, or replace the process in the background. */
  private afterTurn(p: Proc, exe: string, args: string[], key: string): void {
    if (p.exited || this.retire) return;
    if (!this.clears || warmShouldRecycle(p, this.deps.now())) {
      this.kill(p);
      this.proc = this.start(exe, args, key, true);
      return;
    }
    p.ready = this.clear(p);
  }

  private kill(p: Proc): void {
    p.killed = true;
    if (this.proc === p) this.proc = null;
    if (p.exited) return;
    try { p.child.stdin?.end(); } catch { /* going anyway */ }
    try { p.child.kill(); } catch { /* going anyway */ }
  }

  private disable(why: string): void {
    if (this.disabled) return;
    this.disabled = why;
    console.warn(`[${this.tag}] no warm claude for the rest of this run (${why}); every call is one-shot`);
  }

  private armIdle(): void {
    this.stopIdle();
    if (!this.proc) return;
    this.idle = setTimeout(() => { this.idle = null; if (!this.busy) this.stop(true); }, WARM_IDLE_MS);
  }

  private stopIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}

/* ────────────────────────── one per role ────────────────────────── */

export interface HeadlessCall {
  model: string;
  system: string;
  mcpConfig: string;
  timeoutMs: number;
  /** The role: the log tag and which warm process answers ('planner', 'converse'). */
  tag: string;
  /** False: one `claude -p` for this call, as before 2026-11-11. Default: the role's warm process. */
  warm?: boolean;
}

const roles = new Map<string, WarmClaude>();
let quitHooked = false;

/** Once per run, at the first process of either kind: at quit every headless claude goes with the app. */
function hookQuit(): void {
  if (quitHooked) return;
  quitHooked = true;
  // Their stdin closing would end them anyway; this does not leave it to chance (docs/06 item 26).
  const stopAll = (): void => { stopWarmClaude(true); killOneShotClaude(); };
  try { app?.once('will-quit', stopAll); } catch { /* not under Electron */ }
  process.once('exit', stopAll);
}

function warmFor(tag: string): WarmClaude {
  let w = roles.get(tag);
  if (!w) {
    w = new WarmClaude(tag);
    roles.set(tag, w);
  }
  hookQuit();
  return w;
}

function argsFor(opts: Pick<HeadlessCall, 'model' | 'system' | 'mcpConfig'>, stream: boolean): string[] {
  return headlessClaudeArgs({ model: opts.model, mcpConfig: opts.mcpConfig, system: opts.system, legacy, stream });
}

function claudeExe(): string | null {
  return which('claude.exe') ?? which('claude');
}

/**
 * Start the role's warm process now, if it is not up, so the next call does not pay for the CLI
 * starting. Costs no model call: the process starts, runs `/clear`, and waits.
 */
export function prewarmClaude(opts: Pick<HeadlessCall, 'model' | 'system' | 'mcpConfig' | 'tag' | 'warm'>): void {
  if (opts.warm === false || legacy) return;
  const exe = claudeExe();
  if (!exe) return;
  warmFor(opts.tag).warm(exe, argsFor(opts, true));
}

/** Kill every warm process (voice off, quit). During a call, unless `now`, it goes when the call ends. */
export function stopWarmClaude(now = false): void {
  for (const w of roles.values()) w.stop(now);
}

const prewarmers = new Set<() => void>();

/**
 * How the roles are warmed, registered by the module that knows their options (services/converse.ts
 * registers both roles), so voice.ts and hologram-window.ts can warm them from here without
 * importing converse.ts (which imports speech.ts, which imports voice.ts).
 */
export function onPrewarmClaude(fn: () => void): () => void {
  prewarmers.add(fn);
  return () => prewarmers.delete(fn);
}

/** Voice ON, the hologram opening: start every warm process that could be asked and is not up. No model call. */
export function prewarmAllClaude(): void {
  for (const fn of prewarmers) {
    try { fn(); } catch (err) { console.warn('[headless] could not pre-warm claude:', (err as Error).message); }
  }
}

/** For the console and the docs: each role's warm process. */
export function warmClaudeStatus(): Record<string, ReturnType<WarmClaude['status']>> {
  return Object.fromEntries([...roles].map(([tag, w]) => [tag, w.status()]));
}

export async function askClaude(prompt: string, opts: HeadlessCall): Promise<{ text: string | null; reason: HeadlessReason }> {
  const exe = claudeExe();
  if (!exe) return { text: null, reason: 'missing' };
  const started = Date.now();
  if (opts.warm !== false && !legacy) {
    const warm = await warmFor(opts.tag).ask(exe, argsFor(opts, true), prompt, opts.timeoutMs);
    if (warm.kind === 'answer') {
      console.log(`[${opts.tag}] warm claude ${warm.reason ?? 'answered'} in ${warm.ms} ms (turn ${warm.turn} on ${warm.cold ? 'a new' : 'the warm'} process)`);
      return { text: warm.text, reason: warm.reason };
    }
    console.warn(`[${opts.tag}] warm claude not used (${warm.why}); one-shot claude -p`);
  }
  const left = Math.max(1000, opts.timeoutMs - (Date.now() - started));
  const first = await oneShotClaude(exe, prompt, argsFor(opts, false), left, opts.tag);
  if (first.reason === 'error' && !legacy && unknownOption(first.stderr)) {
    legacy = true;
    stopWarmClaude(true);
    console.warn(`[${opts.tag}] this claude does not know the lean arguments; using the legacy list from now on`);
    const rest = Math.max(1000, opts.timeoutMs - (Date.now() - started));
    const second = await oneShotClaude(exe, prompt, argsFor(opts, false), rest, opts.tag);
    return { text: second.text, reason: second.reason };
  }
  return { text: first.text, reason: first.reason };
}
