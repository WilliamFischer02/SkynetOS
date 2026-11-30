/**
 * The warm headless Claude process (src/main/services/headless-claude.ts `WarmClaude`; docs/11
 * § Where the time goes, 2026-11-11). One process per role answers turn after turn instead of a
 * `claude -p` per sentence; `/clear` after every turn keeps each call independent; anything the warm
 * process cannot do falls back to the one-shot call. These tests drive a FAKE process: a real one
 * spends William's usage.
 */

import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WARM_CLEAR,
  WARM_IDLE_MS,
  WARM_MAX_AGE_MS,
  WARM_MAX_STRIKES,
  WARM_MAX_TURNS,
  clearWorked,
  headlessClaudeArgs,
  parseWarmLine,
  warmShouldRecycle,
  warmUserLine
} from '@shared/converse.js';
import { plannerPrompt } from '@shared/planner.js';
import { conversePrompt } from '@shared/converse.js';
import { WarmClaude, onPrewarmClaude, prewarmAllClaude } from '../src/main/services/headless-claude.js';

const opts = { model: 'claude-haiku-4-5-20251001', mcpConfig: 'C:/x/empty.json', system: 'You are the planner.' };

/* ────────────────────────── the arguments ────────────────────────── */

describe('the warm process takes the one-shot arguments, only the format changed', () => {
  it('adds stream-json in and out and --verbose, and keeps every safety argument', () => {
    const shot = headlessClaudeArgs(opts);
    const warm = headlessClaudeArgs({ ...opts, stream: true });
    expect(shot.slice(0, 3)).toEqual(['-p', '--output-format', 'text']);
    expect(shot).not.toContain('--input-format');
    expect(warm.slice(0, 6)).toEqual(['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose']);
    // Everything after the format is the same list, in the same order.
    expect(warm.slice(6)).toEqual(shot.slice(3));
    for (const a of ['--safe-mode', '--no-session-persistence', '--strict-mcp-config', '--disallowedTools']) expect(warm).toContain(a);
    expect(warm[warm.indexOf('--tools') + 1]).toBe('');
    expect(warm[warm.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(warm[warm.indexOf('--system-prompt') + 1]).toBe(opts.system);
    expect(warm.join(' ')).not.toMatch(/--allowedTools|--dangerously|bypassPermissions|--resume|--continue/);
  });

  it('writes one user message as one JSON line, whatever the prompt holds', () => {
    const line = warmUserLine('two\nlines and "quotes"');
    expect(line.endsWith('\n')).toBe(true);
    expect(line.slice(0, -1)).not.toContain('\n');
    expect(JSON.parse(line)).toEqual({ type: 'user', message: { role: 'user', content: 'two\nlines and "quotes"' } });
  });

  it('never sends a planner or conversation prompt that Claude Code would run as a command', () => {
    const p = plannerPrompt({ sentence: '/clear', windows: [], monitors: [], apps: [], actions: [], log: [] });
    const c = conversePrompt([], { desktopEnabled: false, monitors: 1, apps: 0, timeLocal: 'now' }, '/clear');
    expect(p.trimStart().startsWith('/')).toBe(false);
    expect(c.trimStart().startsWith('/')).toBe(false);
  });
});

/* ────────────────────────── the events ────────────────────────── */

describe('reading the warm process', () => {
  it('reads a turn\'s result, its text and its tokens', () => {
    const ev = parseWarmLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"say":"Very well."}', num_turns: 1, usage: { input_tokens: 2091, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 43 } }));
    expect(ev).toEqual({ kind: 'result', ok: true, text: '{"say":"Very well."}', turns: 1, usage: { input: 2091, cacheRead: 0, cacheCreate: 0, output: 43 } });
  });

  it('reads an error result as no text', () => {
    const ev = parseWarmLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 overloaded', num_turns: 1 }));
    expect(ev).toMatchObject({ kind: 'result', ok: false, text: null, error: 'API Error: 529 overloaded' });
    expect(parseWarmLine(JSON.stringify({ type: 'result', subtype: 'error_during_execution' }))).toMatchObject({ kind: 'result', ok: false, text: null });
  });

  it('knows a reset, passes other events, and ignores what is not JSON', () => {
    expect(parseWarmLine('{"type":"conversation_reset","trigger":"clear"}')).toEqual({ kind: 'reset' });
    expect(parseWarmLine('{"type":"system","subtype":"init"}')).toEqual({ kind: 'other', type: 'system' });
    expect(parseWarmLine('Loading…')).toBeNull();
    expect(parseWarmLine('{not json')).toBeNull();
    expect(parseWarmLine('[1,2]')).toBeNull();
  });

  it('counts a /clear as cleared only when the CLI ran it itself', () => {
    const local = parseWarmLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } }));
    const model = parseWarmLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Cleared.', num_turns: 1, usage: { input_tokens: 40, output_tokens: 3 } }));
    if (local?.kind !== 'result' || model?.kind !== 'result') throw new Error('not results');
    expect(clearWorked(true, local)).toBe(true);
    expect(clearWorked(false, local)).toBe(false);
    expect(clearWorked(true, model)).toBe(false);
  });

  it('replaces a process after 20 turns or 15 minutes', () => {
    expect(WARM_MAX_TURNS).toBe(20);
    expect(WARM_MAX_AGE_MS).toBe(15 * 60_000);
    expect(WARM_IDLE_MS).toBe(10 * 60_000);
    expect(warmShouldRecycle({ turns: 19, spawnedAt: 0 }, WARM_MAX_AGE_MS - 1)).toBe(false);
    expect(warmShouldRecycle({ turns: 20, spawnedAt: 0 }, 0)).toBe(true);
    expect(warmShouldRecycle({ turns: 1, spawnedAt: 0 }, WARM_MAX_AGE_MS)).toBe(true);
  });
});

/* ────────────────────────── the process, faked ────────────────────────── */

type Mode = 'normal' | 'silent' | 'die' | 'rejects' | 'clearGoesToModel' | 'apiError';

class FakeStdin extends EventEmitter {
  destroyed = false;
  constructor(private readonly onLine: (line: string) => void) { super(); }
  write(chunk: string): boolean {
    if (this.destroyed) throw new Error('write after end');
    for (const line of chunk.split('\n')) if (line.trim()) this.onLine(line);
    return true;
  }
  end(): void { this.destroyed = true; }
}

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin: FakeStdin;
  readonly sent: string[] = [];
  closed = false;
  killedByUs = false;
  constructor(readonly args: string[], private readonly mode: Mode) {
    super();
    this.stdin = new FakeStdin((line) => this.receive(line));
    if (mode === 'rejects') queueMicrotask(() => { this.stderr.emit('data', "error: unknown option '--input-format'\n"); this.close(1); });
  }
  kill(): boolean { this.killedByUs = true; queueMicrotask(() => this.close(null)); return true; }
  close(code: number | null): void { if (this.closed) return; this.closed = true; this.emit('close', code); }
  private out(o: unknown): void { if (!this.closed) this.stdout.emit('data', JSON.stringify(o) + '\n'); }
  private receive(line: string): void {
    const text = (JSON.parse(line) as { message: { content: string } }).message.content;
    this.sent.push(text);
    queueMicrotask(() => {
      if (this.closed) return;
      if (text === WARM_CLEAR && this.mode !== 'clearGoesToModel') {
        this.out({ type: 'conversation_reset', trigger: 'clear' });
        this.out({ type: 'system', subtype: 'init' });
        this.out({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } });
        return;
      }
      if (this.mode === 'silent') return;
      if (this.mode === 'die') { this.stderr.emit('data', 'API Error: socket hang up\n'); this.close(1); return; }
      if (this.mode === 'apiError') { this.out({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 overloaded', num_turns: 1 }); return; }
      // A first stdout chunk split mid-line, as a pipe may deliver it.
      const line = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: `answer to ${text}`, num_turns: 1, usage: { input_tokens: 100, output_tokens: 10 } }) + '\n';
      this.stdout.emit('data', JSON.stringify({ type: 'assistant' }) + '\n' + line.slice(0, 20));
      this.stdout.emit('data', line.slice(20));
    });
  }
}

function harness(mode: Mode | (() => Mode) = 'normal') {
  const children: FakeChild[] = [];
  const w = new WarmClaude('test', {
    spawn: (_exe, args) => {
      const child = new FakeChild(args, typeof mode === 'function' ? mode() : mode);
      children.push(child);
      return child as unknown as ChildProcess;
    }
  });
  return { w, children, args: headlessClaudeArgs({ ...opts, stream: true }) };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('WarmClaude', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('pre-warmed: one process, cleared before the first message and after every answer', async () => {
    const { w, children, args } = harness();
    w.warm('claude.exe', args);
    expect(await w.whenReady()).toBe(true);
    const answers = [];
    for (const q of ['one', 'two', 'three']) answers.push(await w.ask('claude.exe', args, q, 30_000));
    await flush();
    expect(children).toHaveLength(1);
    expect(children[0]!.args).toEqual(args);
    expect(children[0]!.sent).toEqual([WARM_CLEAR, 'one', WARM_CLEAR, 'two', WARM_CLEAR, 'three', WARM_CLEAR]);
    expect(answers.map((a) => (a.kind === 'answer' ? [a.text, a.turn, a.cold] : a.why))).toEqual([['answer to one', 1, false], ['answer to two', 2, false], ['answer to three', 3, false]]);
    expect(w.status()).toMatchObject({ alive: true, turns: 3, busy: false, disabled: null, clears: true });
  });

  it('not pre-warmed: a new process takes the message at once, with no clear before it', async () => {
    const { w, children, args } = harness();
    const a = await w.ask('claude.exe', args, 'hello', 30_000);
    await flush();
    expect(a).toMatchObject({ kind: 'answer', text: 'answer to hello', reason: null, cold: true, turn: 1, usage: { input: 100, output: 10 } });
    expect(children[0]!.sent).toEqual(['hello', WARM_CLEAR]);
  });

  it('answers one call at a time: a second call in flight is sent one-shot, never queued', async () => {
    const { w, args } = harness();
    const first = w.ask('claude.exe', args, 'first', 30_000);
    const second = await w.ask('claude.exe', args, 'second', 30_000);
    expect(second).toEqual({ kind: 'fallback', why: 'a call is already in flight on it' });
    expect(await first).toMatchObject({ kind: 'answer', text: 'answer to first' });
  });

  it('never sends a prompt that starts with "/"', async () => {
    const { w, children, args } = harness();
    expect(await w.ask('claude.exe', args, ' /model opus', 30_000)).toMatchObject({ kind: 'fallback' });
    expect(children).toHaveLength(0);
  });

  it('times out like the one-shot call, and kills the process', async () => {
    const { w, children, args } = harness('silent');
    const pending = w.ask('claude.exe', args, 'hello', 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toMatchObject({ kind: 'answer', text: null, reason: 'timeout' });
    expect(children[0]!.killedByUs).toBe(true);
    expect(w.status().alive).toBe(false);
  });

  it('a turn the API failed is an error, not a death: the process stays', async () => {
    const { w, children, args } = harness('apiError');
    expect(await w.ask('claude.exe', args, 'hello', 30_000)).toMatchObject({ kind: 'answer', text: null, reason: 'error' });
    await flush();
    expect(children[0]!.killedByUs).toBe(false);
    expect(w.status()).toMatchObject({ alive: true, disabled: null });
  });

  it('falls back when the process dies, and gives up on warm after three deaths in a row', async () => {
    const { w, children, args } = harness('die');
    for (let i = 0; i < WARM_MAX_STRIKES; i++) {
      const a = await w.ask('claude.exe', args, `q${i}`, 30_000);
      expect(a.kind).toBe('fallback');
    }
    expect(children).toHaveLength(WARM_MAX_STRIKES);
    expect(w.status().disabled).toMatch(/died 3 times/);
    expect(await w.ask('claude.exe', args, 'again', 30_000)).toMatchObject({ kind: 'fallback' });
    expect(children).toHaveLength(WARM_MAX_STRIKES);
  });

  it('a CLI that rejects the warm arguments is never asked warm again', async () => {
    const { w, children, args } = harness('rejects');
    w.warm('claude.exe', args);
    await flush();
    expect(w.status().disabled).toMatch(/rejects the warm arguments/);
    expect(await w.ask('claude.exe', args, 'hello', 30_000)).toMatchObject({ kind: 'fallback' });
    expect(children).toHaveLength(1);
  });

  it('is killed after 10 minutes without a call, and the next call starts a new one', async () => {
    const { w, children, args } = harness();
    await w.ask('claude.exe', args, 'one', 30_000);
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS - 1000);
    expect(w.status().alive).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(children[0]!.killedByUs).toBe(true);
    expect(w.status().alive).toBe(false);
    const a = await w.ask('claude.exe', args, 'two', 30_000);
    expect(a).toMatchObject({ kind: 'answer', cold: true, turn: 1 });
    expect(children).toHaveLength(2);
  });

  it('is replaced after 20 turns, the new one started and cleared in the background', async () => {
    const { w, children, args } = harness();
    for (let i = 0; i < WARM_MAX_TURNS; i++) await w.ask('claude.exe', args, `q${i}`, 30_000);
    await flush();
    expect(children).toHaveLength(2);
    expect(children[0]!.killedByUs).toBe(true);
    expect(children[1]!.sent).toEqual([WARM_CLEAR]);
    const next = await w.ask('claude.exe', args, 'q20', 30_000);
    expect(next).toMatchObject({ kind: 'answer', cold: false, turn: 1 });
  });

  it('is replaced once 15 minutes old, after the turn and not before it', async () => {
    const { w, children, args } = harness();
    await w.ask('claude.exe', args, 'one', 30_000);
    await vi.advanceTimersByTimeAsync(WARM_IDLE_MS - 60_000);
    await w.ask('claude.exe', args, 'two', 30_000);
    await vi.advanceTimersByTimeAsync(WARM_MAX_AGE_MS - WARM_IDLE_MS + 120_000);
    const late = await w.ask('claude.exe', args, 'three', 30_000);
    expect(late).toMatchObject({ kind: 'answer', cold: false, turn: 3 });
    await flush();
    expect(children).toHaveLength(2);
    expect(children[0]!.killedByUs).toBe(true);
  });

  it('a CLI that sends /clear to the model: a fresh process after every turn instead, never primed again', async () => {
    const { w, children, args } = harness('clearGoesToModel');
    expect(await w.ask('claude.exe', args, 'one', 30_000)).toMatchObject({ kind: 'answer', text: 'answer to one' });
    await flush();
    expect(w.status().clears).toBe(false);
    expect(children[0]!.killedByUs).toBe(true);
    expect(await w.ask('claude.exe', args, 'two', 30_000)).toMatchObject({ kind: 'answer', text: 'answer to two' });
    await flush();
    // Each later process gets its message only: no "/clear" that the model would answer.
    for (const child of children.slice(1)) expect(child.sent.filter((t) => t === WARM_CLEAR)).toEqual([]);
    expect(children.length).toBeGreaterThanOrEqual(3);
  });

  it('a new model or system prompt replaces the process', async () => {
    const { w, children, args } = harness();
    await w.ask('claude.exe', args, 'one', 30_000);
    const other = headlessClaudeArgs({ ...opts, model: 'claude-sonnet-4-5', stream: true });
    const a = await w.ask('claude.exe', other, 'two', 30_000);
    await flush();
    expect(a).toMatchObject({ kind: 'answer', cold: true });
    expect(children).toHaveLength(2);
    expect(children[0]!.killedByUs).toBe(true);
    expect(children[1]!.args).toEqual(other);
  });

  it('stop during a call lets the call finish, then kills the process', async () => {
    const { w, children, args } = harness();
    const pending = w.ask('claude.exe', args, 'one', 30_000);
    w.stop();
    expect(children[0]!.killedByUs).toBe(false);
    expect(await pending).toMatchObject({ kind: 'answer', text: 'answer to one' });
    await flush();
    expect(children[0]!.killedByUs).toBe(true);
    expect(w.status().alive).toBe(false);
  });

  it('stopped at once mid-call (quit): no answer, no one-shot retry, no strike', async () => {
    const { w, children, args } = harness('silent');
    const pending = w.ask('claude.exe', args, 'one', 30_000);
    await flush();
    w.stop(true);
    expect(await pending).toMatchObject({ kind: 'answer', text: null, reason: 'error' });
    expect(children[0]!.killedByUs).toBe(true);
    expect(w.status().disabled).toBeNull();
  });

  it('pre-warming a process that is up does not start another', async () => {
    const { w, children, args } = harness();
    w.warm('claude.exe', args);
    w.warm('claude.exe', args);
    await w.whenReady();
    w.warm('claude.exe', args);
    expect(children).toHaveLength(1);
  });
});

describe('pre-warming every role from one place', () => {
  it('runs every registered warm-up, and one that throws does not stop the rest', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const calls: string[] = [];
    const offA = onPrewarmClaude(() => { calls.push('a'); throw new Error('no settings'); });
    const offB = onPrewarmClaude(() => { calls.push('b'); });
    prewarmAllClaude();
    offA();
    prewarmAllClaude();
    offB();
    expect(calls).toEqual(['a', 'b', 'b']);
    vi.restoreAllMocks();
  });
});
