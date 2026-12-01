/**
 * Review 4 (2026-11-30), findings F2 and F9: what a connection to a hook listener may cost, when the
 * one who opens it sends whole headers and then nothing, or a body that never ends. Each case was
 * reproduced here against the code as it was before anything was changed.
 *
 *   F2   128 sockets that each sent complete headers and no body (no token: any path would do) were
 *        each "in the middle of a request". The rule was "one more connection closes the oldest that
 *        is NOT mid-request", so the only one it could find was the newcomer: the real hook. Ten real
 *        hooks sent, none answered; over fifteen seconds of it, 57 sent and 1 answered. The same on
 *        the console's listener for anybody holding the hook URL. And nothing needed a token because
 *        a request nobody was going to hear still had its body waited for, five seconds.
 *
 *   F9   A body was read to its end before anything was answered, whoever sent it: a hundred sockets
 *        with no token and a body that never ends had 23 GB taken from them in ten seconds, and
 *        main's event loop ran 60 ms late on average, half a second at worst.
 *
 * NOW: the newcomer is never the one closed; no more than half the places may be mid-request; a
 * request that is not let in is answered at once and not a byte of its body is read; a body that
 * was let in has a quarter of a second between its pieces and one second in all (two on the
 * console's listener); and a body past the cap stops being read.
 *
 * Real loopback sockets against the real listeners. Sessions and tokens are made up; nothing outside
 * this process is spoken to. Lines beginning `[review4]` are measurements, printed for the record.
 */
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { HookPayload } from '@shared/agent-state.js';
import type { HookFact } from '@shared/workbench-agents-build.js';
import {
  HOOK_BODY_CAP, HOOK_BODY_IDLE_MS, HOOK_BODY_MS, HOOK_LINGER_MS, HOOK_MAX_CONNECTIONS, HOOK_REPLY, HOOK_TIMEOUT_S,
  createClaudeHooks, type ClaudeHooks, type ClaudeHooksDeps
} from '../src/main/services/claude-hooks.js';
import {
  CONSOLE_HOOK_BODY_CAP, CONSOLE_HOOK_BODY_IDLE_MS, CONSOLE_HOOK_BODY_MS, CONSOLE_HOOK_MAX_CONNECTIONS,
  createConsoleHooks, type ConsoleHooks, type ConsoleHooksDeps
} from '../src/main/services/console-hooks.js';
import { bodyClock, keepSockets } from '../src/main/services/hook-sockets.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const note = (line: string): void => { console.info(`[review4] ${line}`); };

const closers: (() => void | Promise<void>)[] = [];
const held = new Set<Socket>();
afterEach(async () => {
  for (const socket of held) socket.destroy();
  held.clear();
  while (closers.length) await closers.pop()!();
});

interface Answer { reply: string; error: string | null; ms: number }

/** One request, as an HTTP client sends it: one connection, one write, read to the close. */
function send(port: number, bytes: string | Buffer, timeoutMs = 4000): Promise<Answer> {
  return new Promise((resolve) => {
    const began = performance.now();
    const s = connect(port, '127.0.0.1');
    let reply = '';
    let error: string | null = null;
    s.setTimeout(timeoutMs, () => { error = 'TIMEOUT'; s.destroy(); });
    s.on('connect', () => { s.write(bytes); });
    s.on('data', (d) => { reply += d.toString('latin1'); });
    s.on('error', (e) => { error = (e as NodeJS.ErrnoException).code ?? e.message; });
    s.on('close', () => resolve({ reply, error, ms: performance.now() - began }));
  });
}

const request = (port: number, path: string, body: string, host = `127.0.0.1:${port}`): string =>
  `POST ${path} HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;

/** Whole headers that promise a body, and no body: what took every place. `length` is the reviewer's unless said. */
const headersOnly = (path: string, host = 'x', length = 100_000): string => `POST ${path} HTTP/1.1\r\nHost: ${host}\r\nContent-Length: ${length}\r\n\r\n`;

/** An abuser's socket: connects, sends `first`, then says nothing and reads whatever comes. */
function hold(port: number, first: string, onClose?: () => void): Promise<Socket> {
  return new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    held.add(s);
    s.on('error', () => undefined);
    s.on('close', () => { held.delete(s); onClose?.(); });
    s.on('connect', () => { if (first) s.write(first); resolve(s); });
    s.resume();
  });
}

/** `count` such sockets kept open for as long as `during` runs: whenever the listener closes one, another is opened. */
async function sustained<T>(port: number, count: number, first: string, during: () => Promise<T>): Promise<{ result: T; opened: number }> {
  let stop = false;
  let opened = 0;
  const refill = (): void => { if (stop) return; opened++; void hold(port, first, () => setImmediate(refill)); };
  for (let i = 0; i < count; i++) refill();
  await sleep(200);
  const result = await during();
  stop = true;
  return { result, opened };
}

/** Real hooks, one every `everyMs`, for `forMs`: how many were sent, answered rightly, and the slowest round trip. */
async function realHooks(one: () => Promise<Answer>, right: (a: Answer) => boolean, forMs: number, everyMs: number): Promise<{ sent: number; answered: number; worst: number }> {
  let sent = 0, answered = 0, worst = 0;
  const until = Date.now() + forMs;
  while (Date.now() < until) {
    sent++;
    const a = await one();
    if (right(a)) answered++;
    worst = Math.max(worst, a.ms);
    await sleep(everyMs);
  }
  return { sent, answered, worst };
}

async function endpoint(over: Partial<ClaudeHooksDeps> = {}): Promise<{ hooks: ClaudeHooks; port: number; facts: HookFact[]; path: (session: string, event?: string) => string }> {
  const hooks = createClaudeHooks({ now: () => Date.now(), random: (n) => randomBytes(n), trustedRoots: () => ['c:/dev'], log: () => undefined, ...over });
  const port = await hooks.start();
  closers.push(() => hooks.stop());
  const facts: HookFact[] = [];
  hooks.onEvent((fact) => { facts.push(fact); });
  const urls = new Map<string, string>();
  for (const id of [A, B]) urls.set(id, new URL(hooks.hooksFor(id)!.hooks['Stop']![0]!.hooks[0]!.url).pathname);
  return { hooks, port, facts, path: (session, event = 'Stop') => urls.get(session)!.replace(/\/Stop$/, `/${event}`) };
}

async function consoleListener(over: Partial<ConsoleHooksDeps> = {}): Promise<{ hooks: ConsoleHooks; port: number; heard: [string, HookPayload][]; signs: string[]; path: (session: string) => string }> {
  const heard: [string, HookPayload][] = [];
  const signs: string[] = [];
  const hooks = createConsoleHooks({
    random: (n) => randomBytes(n), log: () => undefined,
    onHook: (sessionId, payload) => { heard.push([sessionId, payload]); },
    onSign: (sessionId) => { signs.push(sessionId); },
    ...over
  });
  const port = await hooks.start();
  closers.push(() => hooks.stop());
  return { hooks, port, heard, signs, path: (session) => new URL(hooks.urlFor(session)!).pathname };
}

/* ────────────────────────── the keeper, by itself ────────────────────────── */

describe('F2: who goes when there is no place left (services/hook-sockets.ts)', () => {
  type Fake = PassThrough & { setTimeout: () => void };
  const fake = (): Fake => Object.assign(new PassThrough(), { setTimeout: () => undefined });
  function keeper(max: number, reading?: number, lingerMs = 1000) {
    const server = new EventEmitter();
    const keep = keepSockets(server as unknown as Server, { max, idleMs: 60_000, lingerMs, ...(reading === undefined ? {} : { reading }) });
    const arrive = (): Fake => { const s = fake(); server.emit('connection', s); return s; };
    return { keep, arrive };
  }

  it('AS REPORTED: every place mid-request, and one more arrives: the NEWCOMER is kept, and the oldest of the others goes', () => {
    const k = keeper(3, 3);
    const old = [k.arrive(), k.arrive(), k.arrive()];
    for (const s of old) expect(k.keep.first(s)).toBe(true);
    const newcomer = k.arrive();
    expect({ newcomer: newcomer.destroyed, oldest: old[0]!.destroyed, others: [old[1]!.destroyed, old[2]!.destroyed], open: k.keep.open(), evicted: k.keep.evicted() })
      .toEqual({ newcomer: false, oldest: true, others: [false, false], open: 3, evicted: 1 });
    // And the newcomer's one request is still its own to make.
    expect(k.keep.first(newcomer)).toBe(true);
  });

  it('the order: one already answered first; then the oldest that has sent nothing; only then one mid-request; never the newcomer', () => {
    const k = keeper(3, 3);
    const answered = k.arrive(); k.keep.first(answered); k.keep.retire(answered);
    const reading = k.arrive(); k.keep.first(reading);
    const silent = k.arrive();
    const one = k.arrive();
    expect([answered.destroyed, reading.destroyed, silent.destroyed, one.destroyed]).toEqual([true, false, false, false]);
    const two = k.arrive();
    expect([reading.destroyed, silent.destroyed, one.destroyed, two.destroyed]).toEqual([false, true, false, false]);
    // `one` is a newcomer no longer: it has sent nothing, and it is older than `three`.
    const three = k.arrive();
    expect([reading.destroyed, one.destroyed, two.destroyed, three.destroyed]).toEqual([false, true, false, false]);
    // A single place: whoever holds it goes for the next, whatever it was doing.
    const single = keeper(1);
    const first = single.arrive(); single.keep.first(first);
    const second = single.arrive();
    expect([first.destroyed, second.destroyed, single.keep.open()]).toEqual([true, false, 1]);
  });

  it('not all the places may be mid-request: at most half; one more, and the oldest of THOSE goes, never the one that just began', () => {
    const k = keeper(8);
    const sockets = Array.from({ length: 6 }, () => k.arrive());
    for (const s of sockets.slice(0, 4)) k.keep.first(s);
    expect(sockets.map((s) => s.destroyed)).toEqual([false, false, false, false, false, false]);
    // The fifth to begin a request: the first to have begun one goes. The two that have sent nothing are not touched.
    k.keep.first(sockets[4]!);
    expect(sockets.map((s) => s.destroyed)).toEqual([true, false, false, false, false, false]);
    expect(k.keep.open()).toBe(5);
    // So with every place the abuser can hold mid-request held, half the places are still not: a real
    // hook that has just connected is never the oldest thing there is to close for whoever connects next.
    const full = keeper(8);
    const abuse = Array.from({ length: 30 }, () => { const s = full.arrive(); full.keep.first(s); return s; });
    expect(abuse.filter((s) => !s.destroyed)).toHaveLength(4);
    const real = full.arrive();
    const more = Array.from({ length: 3 }, () => full.arrive());
    expect(real.destroyed).toBe(false);
    expect(full.keep.first(real)).toBe(true);
    expect(more.map((s) => s.destroyed)).toEqual([false, false, false]);
  });

  it('`close`: nothing more is read; `now` goes as its reply leaves, `soon` is left its moment and then goes', async () => {
    const k = keeper(8, 4, 60);
    const now = k.arrive(); k.keep.first(now);
    const soon = k.arrive(); k.keep.first(soon);
    const resumed: string[] = [];
    for (const [name, s] of [['now', now], ['soon', soon]] as const) { const was = s.resume.bind(s); s.resume = () => { resumed.push(name); return was(); }; }
    now.end('reply'); k.keep.close(now, 'now');
    soon.end('reply'); k.keep.close(soon, 'soon');
    expect([now.isPaused(), soon.isPaused()]).toEqual([true, true]);
    await sleep(20);
    expect([now.destroyed, soon.destroyed]).toEqual([true, false]);
    await sleep(120);
    expect(soon.destroyed).toBe(true);
    expect(resumed).toEqual([]);
    // CONTROL: a request that was read whole is still retired the old way: read on, so the other end's close is seen.
    const whole = k.arrive(); k.keep.first(whole);
    const was = whole.resume.bind(whole);
    let read = 0;
    whole.resume = () => { read++; return was(); };
    whole.end('reply'); k.keep.retire(whole);
    expect(read).toBe(1);
  });
});

/* ────────────────────────── a body's clock, by itself ────────────────────────── */

describe('F2: how long a body that was let in may take (`bodyClock`)', () => {
  it('nothing for the idle time: late, once. Pieces keep it alive only to the whole time. Stopped, it never calls', async () => {
    const at = performance.now();
    const calls: number[] = [];
    bodyClock({ idleMs: 60, wholeMs: 1000 }, () => { calls.push(performance.now() - at); });
    for (let i = 0; i < 400 && calls.length === 0; i++) await sleep(10);
    await sleep(200);
    expect(calls).toHaveLength(1);
    // Never early. (How late a timer runs on a busy machine is not this clock's doing.)
    expect(calls[0]).toBeGreaterThanOrEqual(55);

    const trickled: number[] = [];
    const began = performance.now();
    const clock = bodyClock({ idleMs: 60, wholeMs: 300 }, () => { trickled.push(performance.now() - began); });
    const drip = setInterval(() => clock.moved(), 20);
    for (let i = 0; i < 400 && trickled.length === 0; i++) await sleep(10);
    await sleep(200);
    clearInterval(drip);
    // Something arrived in every idle stretch, and it was still ended: at the whole time, not before, and once.
    expect(trickled).toHaveLength(1);
    expect(trickled[0]).toBeGreaterThanOrEqual(280);

    const never: number[] = [];
    const stopped = bodyClock({ idleMs: 40, wholeMs: 100 }, () => { never.push(1); });
    stopped.stop();
    await sleep(200);
    expect(never).toEqual([]);
  });

  it('MAIN\'S OWN LATENESS IS NOT THE SENDER\'S: a body that arrived while main was busy past the deadline is heard, not cut', async () => {
    const e = await endpoint({ bodyIdleMs: 80, bodyMs: 400 });
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Edit' });
    const whole = request(e.port, e.path(A, 'PermissionRequest'), body);
    const head = whole.slice(0, whole.length - body.length);
    const s = connect(e.port, '127.0.0.1');
    held.add(s);
    let reply = '';
    s.on('data', (d) => { reply += d.toString('latin1'); });
    s.on('error', () => undefined);
    await new Promise<void>((r) => { s.once('connect', () => r()); });
    s.write(head);
    // The headers are in, and the body's clock is running.
    for (let i = 0; i < 200 && e.hooks.stats().requests < 1; i++) await sleep(5);
    expect(e.hooks.stats().requests).toBe(1);
    // The body is sent now, and main is then held up for well past the deadline before it can read anything.
    s.write(body);
    const until = performance.now() + 300;
    while (performance.now() < until) { /* main is busy */ }
    await sleep(100);
    expect(reply).toBe(HOOK_REPLY);
    expect(e.facts.map((f) => [f.event, f.tool])).toEqual([['PermissionRequest', 'Edit']]);
    expect(e.hooks.stats().late).toBe(0);
  });
});

/* ────────────────────────── the reviewer's cases, rebuilt ────────────────────────── */

describe('F2 as reported, on the Workbench\'s endpoint: header-only sockets with NO token', () => {
  it('B: 128 of them held open, and ten real hooks are each answered and heard', async () => {
    const e = await endpoint();
    const abuse = await Promise.all(Array.from({ length: HOOK_MAX_CONNECTIONS }, () => hold(e.port, headersOnly('/anything'))));
    await sleep(150);
    const one = (): Promise<Answer> => send(e.port, request(e.port, e.path(A), JSON.stringify({ hook_event_name: 'Stop', session_id: A })));
    const got = await realHooks(one, (a) => a.reply === HOOK_REPLY, 600, 50);
    note(`B  128 header-only sockets, no token: real hooks sent=${got.sent} answered=${got.answered} heard=${e.facts.length} worst round trip=${got.worst.toFixed(1)} ms`);
    expect(got.sent).toBeGreaterThanOrEqual(8);
    expect({ answered: got.answered, heard: e.facts.length }).toEqual({ answered: got.sent, heard: got.sent });
    expect(got.worst).toBeLessThan(1000);
    // Each of the 128 was answered at once and closed: none was waited for, and none holds a place.
    expect(abuse.filter((s) => !s.destroyed)).toHaveLength(0);
    expect(e.hooks.stats().open).toBe(0);
    expect(e.hooks.stats().refused.host).toBe(HOOK_MAX_CONNECTIONS);
  }, 30_000);

  it('C: sustained, another opened the moment one is closed: every real hook is answered and heard throughout', async () => {
    const e = await endpoint();
    const one = (): Promise<Answer> => send(e.port, request(e.port, e.path(A), JSON.stringify({ hook_event_name: 'Stop', session_id: A })));
    const { result: got, opened } = await sustained(e.port, HOOK_MAX_CONNECTIONS, headersOnly('/anything'), () => realHooks(one, (a) => a.reply === HOOK_REPLY, 3000, 40));
    note(`C  3 s sustained, ${opened} header-only sockets opened in all, no token: real hooks sent=${got.sent} answered=${got.answered} heard=${e.facts.length} worst round trip=${got.worst.toFixed(1)} ms`);
    expect(opened).toBeGreaterThan(HOOK_MAX_CONNECTIONS * 4);
    expect(got.sent).toBeGreaterThanOrEqual(20);
    expect({ answered: got.answered, heard: e.facts.length }).toEqual({ answered: got.sent, heard: got.sent });
    expect(got.worst).toBeLessThan(1500);
  }, 30_000);

  it('a request that is not let in is answered AT ONCE (it was five seconds), with the constant, and its connection is closed', async () => {
    const e = await endpoint();
    for (const [why, bytes] of [
      ['no such path', headersOnly('/anything', `127.0.0.1:${e.port}`)],
      ['a wrong host', headersOnly(e.path(A))],
      ['a wrong token', headersOnly(e.path(A).replace(/\/wb\/[^/]+\//, `/wb/${'x'.repeat(43)}/`), `127.0.0.1:${e.port}`)],
      ['a GET', `GET ${e.path(A)} HTTP/1.1\r\nHost: 127.0.0.1:${e.port}\r\nContent-Length: 100000\r\n\r\n`]
    ] as const) {
      const a = await send(e.port, bytes);
      expect(a.reply, why).toBe(HOOK_REPLY);
      // Not after a wait for a body (it was the request's whole five seconds). Measured: 1 to 2 ms.
      expect(a.ms, why).toBeLessThan(2000);
    }
    expect(e.facts).toEqual([]);
    // No body's clock was ever started for them: nothing was waited for, so nothing was late.
    expect(e.hooks.stats()).toMatchObject({ late: 0, malformed: 0, requests: 4 });
    await sleep(50);
    expect(e.hooks.stats().open).toBe(0);
  });
});

describe('F2, by somebody who HAS the hook URL (it is in every launched session\'s settings file)', () => {
  it('a request that was let in and sends no body is answered within the body\'s deadline, counted, and not heard', async () => {
    const e = await endpoint();
    // A body it says is small enough to be read (500 bytes), and never sends.
    const a = await send(e.port, headersOnly(e.path(A), `127.0.0.1:${e.port}`, 500));
    expect(a.reply).toBe(HOOK_REPLY);
    // Not before its quarter second, and nowhere near the five seconds it used to hold a place.
    expect(a.ms).toBeGreaterThanOrEqual(HOOK_BODY_IDLE_MS - 20);
    expect(a.ms).toBeLessThan(2500);
    expect(e.facts).toEqual([]);
    await sleep(50);
    expect(e.hooks.stats()).toMatchObject({ late: 1, malformed: 1, accepted: 0, open: 0 });
    // The two deadlines are what they are said to be: far under the five seconds a request had, and under what Claude Code itself waits.
    expect(HOOK_BODY_IDLE_MS).toBeLessThanOrEqual(250);
    expect(HOOK_BODY_MS).toBeLessThanOrEqual(HOOK_TIMEOUT_S * 1000 / 2);
    expect(CONSOLE_HOOK_BODY_IDLE_MS).toBeLessThanOrEqual(250);
    expect(CONSOLE_HOOK_BODY_MS).toBeLessThanOrEqual(2000);
  });

  it('a body that trickles is given the whole time and no longer; CONTROL: one that arrives in pieces in time is heard whole', async () => {
    const e = await endpoint({ bodyIdleMs: 80, bodyMs: 400 });
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', pad: 'p'.repeat(400) });
    const whole = request(e.port, e.path(A, 'PermissionRequest'), body);
    const drip = async (stepMs: number, bytes: number): Promise<Answer> => {
      const began = performance.now();
      const s = connect(e.port, '127.0.0.1');
      held.add(s);
      let reply = '';
      s.on('data', (d) => { reply += d.toString('latin1'); });
      s.on('error', () => undefined);
      const closed = new Promise<void>((r) => { s.once('close', () => r()); });
      await new Promise<void>((r) => { s.once('connect', () => r()); });
      const head = whole.length - body.length;
      s.write(whole.slice(0, head));
      for (let i = head; i < whole.length && !s.destroyed && !reply; i += bytes) { await sleep(stepMs); if (!s.destroyed) s.write(whole.slice(i, i + bytes)); }
      await closed;
      return { reply, error: null, ms: performance.now() - began };
    };
    // One byte every 30 ms: it never goes idle, and would take twelve seconds. It gets the whole time, and is cut.
    const slow = await drip(30, 1);
    expect(slow.reply).toBe(HOOK_REPLY);
    expect(slow.ms).toBeGreaterThanOrEqual(380);
    expect(slow.ms).toBeLessThan(4000);
    expect(e.facts).toEqual([]);
    expect(e.hooks.stats().late).toBe(1);
    // CONTROL: the same body in five pieces 30 ms apart is inside both clocks.
    const fine = await drip(30, Math.ceil(body.length / 5));
    expect(fine.reply).toBe(HOOK_REPLY);
    expect(e.facts.map((f) => [f.event, f.tool])).toEqual([['PermissionRequest', 'Bash']]);
    expect(e.hooks.stats().late).toBe(1);
  }, 20_000);

  it('the Workbench\'s endpoint, 128 held with ANOTHER session\'s hook URL, sustained: every real hook is answered and heard', async () => {
    const e = await endpoint();
    const one = (): Promise<Answer> => send(e.port, request(e.port, e.path(B), JSON.stringify({ hook_event_name: 'Stop', session_id: B })));
    // Each says its body is 500 bytes and sends none: let in, and mid-request until the body's clock ends it.
    const { result: got, opened } = await sustained(e.port, HOOK_MAX_CONNECTIONS, headersOnly(e.path(A), `127.0.0.1:${e.port}`, 500), () => realHooks(one, (a) => a.reply === HOOK_REPLY, 3000, 40));
    const heard = e.facts.filter((f) => f.session === B).length;
    note(`   3 s sustained with session A's own hook URL, ${opened} sockets opened: session B's real hooks sent=${got.sent} answered=${got.answered} heard=${heard} worst round trip=${got.worst.toFixed(1)} ms; stats ${JSON.stringify(e.hooks.stats())}`);
    expect(got.sent).toBeGreaterThanOrEqual(20);
    expect({ answered: got.answered, heard }).toEqual({ answered: got.sent, heard: got.sent });
    expect(got.worst).toBeLessThan(1500);
    // Nothing the abuser sent was heard as a hook: a request whose body never came is not one.
    expect(e.facts.filter((f) => f.session === A)).toEqual([]);
    expect(e.hooks.stats().open).toBeLessThanOrEqual(HOOK_MAX_CONNECTIONS);
  }, 30_000);

  it('KNOWN, since review 3: with a session\'s OWN hook URL its rate budget is whoever holds the URL\'s to spend. Its real hooks are answered; they may not be heard', async () => {
    const e = await endpoint();
    const one = (): Promise<Answer> => send(e.port, request(e.port, e.path(A), JSON.stringify({ hook_event_name: 'Stop', session_id: A })));
    // Whole, well-formed hooks for session A, as fast as they go: nothing tells them from A's own.
    let stop = false;
    let forged = 0;
    const flood = async (): Promise<void> => { while (!stop) { forged++; await send(e.port, request(e.port, e.path(A, 'PostToolUse'), '{}')); } };
    const floods = Array.from({ length: 8 }, () => flood());
    await sleep(300);
    const got = await realHooks(one, (a) => a.reply === HOOK_REPLY, 1500, 40);
    stop = true;
    await Promise.all(floods);
    const heard = e.facts.filter((f) => f.event === 'Stop').length;
    note(`   KNOWN: ${forged} whole forged hooks on session A's own URL: A's real hooks sent=${got.sent} answered=${got.answered} heard=${heard}; refused for rate=${e.hooks.stats().refused.rate}`);
    expect(got.answered).toBe(got.sent);
    expect(e.hooks.stats().refused.rate).toBeGreaterThan(0);
    // What is held is the other thing: nothing a hook says is a witness, and nothing it says picks who a brief goes to.
  }, 30_000);
});

describe('F2 as reported, on the console\'s listener (services/console-hooks.ts)', () => {
  it('E: 128 header-only sockets WITH the hook URL held open, and ten real hooks are each answered and heard', async () => {
    const c = await consoleListener();
    await Promise.all(Array.from({ length: CONSOLE_HOOK_MAX_CONNECTIONS }, () => hold(c.port, headersOnly(c.path(A)))));
    await sleep(50);
    const one = (): Promise<Answer> => send(c.port, request(c.port, c.path(B), JSON.stringify({ hook_event_name: 'Stop' })));
    const got = await realHooks(one, (a) => a.reply.startsWith('HTTP/1.1 200 OK\r\n'), 600, 50);
    note(`E  128 header-only sockets with the hook URL (console): real hooks sent=${got.sent} answered=${got.answered} heard=${c.heard.length} worst round trip=${got.worst.toFixed(1)} ms; stats ${JSON.stringify(c.hooks.stats())}`);
    expect(got.sent).toBeGreaterThanOrEqual(8);
    expect({ answered: got.answered, heard: c.heard.length }).toEqual({ answered: got.sent, heard: got.sent });
    expect(got.worst).toBeLessThan(1000);
    // No more than half the places were ever mid-request, and the ones that sent no body were closed for it.
    await sleep(CONSOLE_HOOK_BODY_IDLE_MS + 300);
    expect(c.hooks.stats().open).toBe(0);
    expect(c.hooks.stats().late).toBeGreaterThan(0);
    expect(c.signs).toEqual([]);
  }, 30_000);

  it('E, sustained: another opened the moment one is closed, and every real hook is answered and heard throughout', async () => {
    const c = await consoleListener();
    const one = (): Promise<Answer> => send(c.port, request(c.port, c.path(B), JSON.stringify({ hook_event_name: 'Stop' })));
    const { result: got, opened } = await sustained(c.port, CONSOLE_HOOK_MAX_CONNECTIONS, headersOnly(c.path(A)), () => realHooks(one, (a) => a.reply.startsWith('HTTP/1.1 200 OK\r\n'), 3000, 40));
    note(`E  3 s sustained, ${opened} header-only sockets with the hook URL opened in all (console): real hooks sent=${got.sent} answered=${got.answered} heard=${c.heard.length} worst round trip=${got.worst.toFixed(1)} ms`);
    expect(got.sent).toBeGreaterThanOrEqual(20);
    expect({ answered: got.answered, heard: c.heard.length }).toEqual({ answered: got.sent, heard: got.sent });
    expect(got.worst).toBeLessThan(1500);
    expect(c.heard.every(([session]) => session === B)).toBe(true);
  }, 30_000);

  it('D still holds: without the token a header-only request is a 404 at once and holds no place', async () => {
    const c = await consoleListener();
    const abuse = await Promise.all(Array.from({ length: CONSOLE_HOOK_MAX_CONNECTIONS }, () => hold(c.port, headersOnly('/anything'))));
    const a = await send(c.port, headersOnly('/hook/not-the-token-of-this-run/11111111-1111-4111-8111-111111111111'));
    expect(a.reply).toMatch(/^HTTP\/1\.1 404 Not Found\r\n/);
    expect(a.ms).toBeLessThan(2000);
    await sleep(100);
    expect(abuse.filter((s) => !s.destroyed)).toHaveLength(0);
    expect(c.hooks.stats()).toMatchObject({ open: 0, refused: CONSOLE_HOOK_MAX_CONNECTIONS + 1, heard: 0 });
  });

  it('CONTROL: a real hook with a large payload is still read whole, in a small part of what a body is given', async () => {
    const c = await consoleListener();
    const payload = { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response: 'y'.repeat(3_000_000) };
    const a = await send(c.port, request(c.port, c.path(A), JSON.stringify(payload)), 8000);
    note(`   a 3 MB hook on the console's listener: read whole and answered in ${a.ms.toFixed(0)} ms (a body is given ${CONSOLE_HOOK_BODY_MS} ms)`);
    expect(a.reply).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(c.heard.map(([session, p]) => [session, p.tool_name, String((p as Record<string, unknown>)['tool_response']).length])).toEqual([[A, 'Read', 3_000_000]]);
    expect(a.ms).toBeLessThan(CONSOLE_HOOK_BODY_MS);
  }, 20_000);
});

/* ────────────────────────── F9: a body that never ends ────────────────────────── */

/** A request with no length and a body that never ends, written as fast as it is taken. Resolves when the listener closes it, or after `forMs`. */
function flood(port: number, path: string, host: string, forMs: number): Promise<{ takenMB: number; reply: string; closedAfter: number | null }> {
  return new Promise((resolve) => {
    const chunk = Buffer.concat([Buffer.from('10000\r\n'), Buffer.alloc(0x10000, 0x61), Buffer.from('\r\n')]);
    const began = performance.now();
    let taken = 0;
    let reply = '';
    let closedAfter: number | null = null;
    const s = connect(port, '127.0.0.1');
    held.add(s);
    const done = (): void => { clearTimeout(timer); s.destroy(); resolve({ takenMB: taken / 1e6, reply, closedAfter }); };
    const timer = setTimeout(done, forMs);
    s.on('error', () => undefined);
    s.on('data', (d) => { reply += d.toString('latin1'); });
    s.on('close', () => { if (closedAfter === null) closedAfter = performance.now() - began; done(); });
    s.on('connect', () => {
      s.write(`POST ${path} HTTP/1.1\r\nHost: ${host}\r\nTransfer-Encoding: chunked\r\n\r\n`);
      // Counted when the write has LEFT this process: what the other end (and the kernel between) took.
      const pump = (): void => { while (!s.destroyed && s.write(chunk, (err) => { if (!err) taken += chunk.length; })) { /* as fast as it is taken */ } };
      s.on('drain', pump);
      pump();
    });
  });
}

describe('F9 as reported: a body is read at full speed for as long as a request is given', () => {
  it('NOT LET IN: not a byte of its body is asked for. What one connection can push in a second and a half is what the kernel held', async () => {
    const e = await endpoint();
    const f = await flood(e.port, '/x', `127.0.0.1:${e.port}`, 1500);
    note(`F9 one connection, no token, a body that never ends: ${f.takenMB.toFixed(2)} MB left the sender before the endpoint closed it${f.closedAfter === null ? ' (it did not)' : ` after ${f.closedAfter.toFixed(0)} ms`} (it was 2,235 MB in 1.5 s)`);
    expect(f.takenMB).toBeLessThan(16);
    expect(f.closedAfter).not.toBeNull();
    expect(f.closedAfter!).toBeLessThan(1000);
    expect(e.facts).toEqual([]);
    expect(e.hooks.stats()).toMatchObject({ open: 0, accepted: 0, oversized: 0 });
  }, 20_000);

  it('LET IN, and past the cap: it stops being read there. The hook is heard once, from its address alone, and answered with the constant', async () => {
    const e = await endpoint();
    const f = await flood(e.port, e.path(A, 'PermissionRequest'), `127.0.0.1:${e.port}`, 2500);
    note(`F9 one connection WITH the hook URL, a body that never ends: ${f.takenMB.toFixed(2)} MB left the sender; closed after ${f.closedAfter === null ? '(not closed)' : `${f.closedAfter.toFixed(0)} ms`}`);
    expect(f.reply).toBe(HOOK_REPLY);
    expect(f.takenMB).toBeLessThan(16);
    expect(f.closedAfter).not.toBeNull();
    expect(f.closedAfter!).toBeLessThan(2000);
    // Still a sign of life, as it was: which session, which event, when. Nothing of the body.
    expect(e.facts).toHaveLength(1);
    expect(e.facts[0]).toMatchObject({ session: A, event: 'PermissionRequest' });
    expect(Object.keys(e.facts[0]!).sort()).toEqual(['at', 'event', 'session']);
    expect(e.hooks.stats()).toMatchObject({ oversized: 1, accepted: 1 });
    // It is not read, so its close is not seen: it is left its second (to take its reply), counted as answered, and then goes.
    expect(e.hooks.stats().open).toBeLessThanOrEqual(1);
    await sleep(HOOK_LINGER_MS + 300);
    expect(e.hooks.stats().open).toBe(0);
  }, 20_000);

  it('a body that SAYS it is over the cap is not read at all: heard at once from its address, and the client that is still sending has its reply', async () => {
    const e = await endpoint();
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { content: 'x'.repeat(HOOK_BODY_CAP * 40) } });
    const res = await fetch(`http://127.0.0.1:${e.port}${e.path(A, 'PermissionRequest')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect([res.status, await res.text()]).toEqual([200, '{}']);
    expect(e.facts).toHaveLength(1);
    expect(Object.keys(e.facts[0]!).sort()).toEqual(['at', 'event', 'session']);
    // CONTROL: one byte under the cap is read, and what is kept of it is kept.
    const small = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Write', pad: 'x'.repeat(HOOK_BODY_CAP - 200) });
    expect(Buffer.byteLength(small)).toBeLessThan(HOOK_BODY_CAP);
    await fetch(`http://127.0.0.1:${e.port}${e.path(A, 'PermissionRequest')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: small });
    expect(e.facts[1]).toMatchObject({ event: 'PermissionRequest', tool: 'Write' });
  }, 20_000);

  it('the console\'s listener: the same for a request that is not a hook of this run, and for a hook past ITS cap', async () => {
    const c = await consoleListener();
    const stranger = await flood(c.port, '/x', 'x', 1500);
    // Its 404 is written and the connection closed under what it is still sending: it has the 404, or nothing. Never anything else.
    expect(stranger.reply === '' || /^HTTP\/1\.1 404 Not Found\r\n/.test(stranger.reply)).toBe(true);
    expect(stranger.takenMB).toBeLessThan(16);
    expect(stranger.closedAfter).not.toBeNull();
    const hook = await flood(c.port, c.path(A), 'x', 4000);
    note(`F9 console, a hook whose body never ends: ${hook.takenMB.toFixed(2)} MB left the sender (the cap is ${CONSOLE_HOOK_BODY_CAP / 1e6} MB); closed after ${hook.closedAfter === null ? '(not closed)' : `${hook.closedAfter.toFixed(0)} ms`}`);
    expect(hook.reply).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(hook.takenMB).toBeLessThan(CONSOLE_HOOK_BODY_CAP / 1e6 + 16);
    expect(hook.closedAfter).not.toBeNull();
    // Too large to keep: a sign of life, once, and nothing read as a hook.
    expect(c.signs).toEqual([A]);
    expect(c.heard).toEqual([]);
    expect(c.hooks.stats()).toMatchObject({ unread: 1, heard: 0, refused: 1 });
    await sleep(1300);
    expect(c.hooks.stats().open).toBe(0);
  }, 30_000);
});

/* ────────────────────────── what held, and still holds ────────────────────────── */

describe('STILL HOLDS: every byte the Workbench\'s endpoint writes is the one constant (the reviewer\'s 26 hostile requests)', () => {
  it('each is answered with the constant or with nothing; never anything else, and never twice', async () => {
    const e = await endpoint({ requestMs: 600 });
    const good = e.path(A, 'PermissionRequest');
    const H = `Host: 127.0.0.1:${e.port}\r\n`;
    const body = (o: unknown): string => { const t = JSON.stringify(o); return `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(t)}\r\n\r\n${t}`; };
    const decisions = { decision: 'block', continue: false, hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }, permissionDecision: 'allow', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'made-up' } };
    const cases: [string, string | Buffer][] = [
      ['a real PermissionRequest whose body asks to be allowed', `POST ${good} HTTP/1.1\r\n${H}${body(decisions)}`],
      ['GET', `GET ${good} HTTP/1.1\r\n${H}\r\n`],
      ['wrong token', `POST ${good.replace(/\/wb\/.{43}/, `/wb/${'A'.repeat(43)}`)} HTTP/1.1\r\n${H}${body({})}`],
      ['Host: evil.example', `POST ${good} HTTP/1.1\r\nHost: evil.example\r\n${body({})}`],
      ['no Host', `POST ${good} HTTP/1.1\r\n${body({})}`],
      ['Expect: 100-continue', `POST ${good} HTTP/1.1\r\n${H}Expect: 100-continue\r\nContent-Length: 2\r\n\r\n`],
      ['Expect: something-else', `POST ${good} HTTP/1.1\r\n${H}Expect: 200-ok\r\nContent-Length: 2\r\n\r\n{}`],
      ['Upgrade: websocket', `GET ${good} HTTP/1.1\r\n${H}Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`],
      ['CONNECT', `CONNECT example.invalid:443 HTTP/1.1\r\n${H}\r\n`],
      ['OPTIONS *', `OPTIONS * HTTP/1.1\r\n${H}\r\n`],
      ['HEAD', `HEAD ${good} HTTP/1.1\r\n${H}\r\n`],
      ['TRACE', `TRACE ${good} HTTP/1.1\r\n${H}\r\n`],
      ['HTTP/1.0', `POST ${good} HTTP/1.0\r\n${H}${body({})}`],
      ['HTTP/2 preface', 'PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n'],
      ['TLS hello', Buffer.from('1603010200010001fc0303', 'hex')],
      ['binary junk', randomBytes(512)],
      ['a 9 KB header', `POST ${good} HTTP/1.1\r\n${H}X-A: ${'a'.repeat(9000)}\r\n\r\n`],
      ['a header that never ends', `POST ${good} HTTP/1.1\r\n${H}X-A: aaaa`],
      ['a body that never comes', `POST ${good} HTTP/1.1\r\n${H}Content-Length: 50\r\n\r\n{`],
      ['chunked with a bad chunk', `POST ${good} HTTP/1.1\r\n${H}Transfer-Encoding: chunked\r\n\r\nZZ\r\n`],
      ['Content-Length and chunked together', `POST ${good} HTTP/1.1\r\n${H}Content-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`],
      ['two requests in one write', `POST ${good} HTTP/1.1\r\n${H}${body({})}POST ${good} HTTP/1.1\r\n${H}${body({})}`],
      ['a 200 KB body', `POST ${good} HTTP/1.1\r\n${H}Content-Length: 200000\r\n\r\n${'a'.repeat(200000)}`],
      ['prototype keys in the body', `POST ${good} HTTP/1.1\r\n${H}${body(JSON.parse('{"__proto__":{"tool":"X"},"constructor":{"prototype":{"x":1}},"hook_event_name":"PermissionRequest","cwd":"C:/dev/a/../../Users","tool_name":"rm -rf"}'))}`]
    ];
    const else_: string[] = [];
    let constants = 0;
    for (const [label, bytes] of cases) {
      const a = await send(e.port, bytes, 6000);
      if (a.reply === HOOK_REPLY) constants++;
      else if (a.reply !== '') else_.push(`${label}: ${JSON.stringify(a.reply.slice(0, 60))}`);
    }
    expect(else_).toEqual([]);
    // All but the pipelined pair, which is closed unanswered or answered once.
    expect(constants).toBeGreaterThanOrEqual(cases.length - 1);
    // What was kept of all of it: sessions, events, a tool's name. No decision, no input.
    expect(JSON.stringify(e.facts)).not.toMatch(/allow|block|made-up|rm -rf|Users/);
    for (const fact of e.facts) expect(Object.keys(fact).every((k) => ['session', 'event', 'at', 'tool'].includes(k))).toBe(true);
  }, 60_000);
});
