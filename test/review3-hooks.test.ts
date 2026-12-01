/**
 * Review 3 (2026-11-30), finding F3, and the launch settings of F2.
 *
 * F3 as reported: the Workbench's hook endpoint "answers on the raw socket and never ends the
 * ServerResponse. One local socket, no token, pipelining: 1,006,000 requests in 4 s, heap +1.68 GB
 * after GC. 128 tokenless half-open sockets: nothing frees them; every real hook gets ECONNRESET."
 *
 * Held here against REAL loopback sockets: both hook listeners (services/claude-hooks.ts and the
 * console's own, services/console-hooks.ts) are boring. One request a connection, every connection
 * closed after its reply whatever the other end does, a bounded number of them with the oldest idle
 * one evicted, memory flat under a flood, and a real hook still gets through. Each case first shows
 * the weakness on a listener built the old way (CONTROL), so the case can be seen to fail.
 *
 * And the `--settings` files, which hold a hook token: removed when their session ends, and all of
 * a dead SkynetOS's at startup (services/launch-settings.ts).
 *
 * Sessions, tokens and paths are made up; nothing outside this process is spoken to, and every file
 * is in a temp folder.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { hookSettings, type HookPayload } from '@shared/agent-state.js';
import type { HookFact } from '@shared/workbench-agents-build.js';
import { HOOK_MAX_CONNECTIONS, HOOK_REPLY, composeHookSettings, createClaudeHooks, type ClaudeHooks } from '../src/main/services/claude-hooks.js';
import { CONSOLE_HOOK_BODY_CAP, createConsoleHooks, type ConsoleHooks } from '../src/main/services/console-hooks.js';
import { hookSettingsPath, processAlive, purgeHookSettings, removeHookSettings, writeHookSettings } from '../src/main/services/launch-settings.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

let gc: (() => void) | null = null;
try { setFlagsFromString('--expose-gc'); gc = runInNewContext('gc') as () => void; } catch { gc = null; }
const heapMb = (): number => { gc?.(); gc?.(); return process.memoryUsage().heapUsed / 1_048_576; };

const closers: (() => void | Promise<void>)[] = [];
const held: Socket[] = [];
afterEach(async () => {
  for (const socket of held.splice(0)) socket.destroy();
  while (closers.length) await closers.pop()!();
});

/**
 * One request on a socket that is NOT closed by this side: what a client that never lets go looks
 * like. `gone`: the listener has ended or reset its side. Whether the listener still HOLDS the
 * connection cannot be seen from here; that is asked of the listener (`stats().open`, `connections`).
 */
function hold(port: number, bytes: string): Promise<{ socket: Socket; reply: () => string; gone: () => boolean }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    held.push(socket);
    let reply = '';
    let gone = false;
    socket.on('data', (chunk: Buffer) => { reply += chunk.toString('latin1'); });
    socket.on('end', () => { gone = true; });
    socket.on('close', () => { gone = true; });
    socket.on('error', () => { gone = true; });
    socket.once('error', reject);
    socket.once('connect', () => { if (bytes) socket.write(bytes); resolve({ socket, reply: () => reply, gone: () => gone }); });
  });
}

/** One request, read to the end. Rejects when the connection is refused or reset with nothing said. */
function ask(port: number, bytes: string, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: '127.0.0.1' });
    let reply = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`NO REPLY IN ${timeoutMs} MS`)); }, timeoutMs);
    socket.on('data', (chunk: Buffer) => { reply += chunk.toString('latin1'); });
    socket.on('error', (err) => { clearTimeout(timer); if (reply) resolve(reply); else reject(err); });
    socket.on('close', () => { clearTimeout(timer); if (reply) resolve(reply); else reject(new Error('CLOSED WITH NOTHING SAID')); });
    socket.on('connect', () => { socket.write(bytes); });
  });
}

const post = (port: number, path: string, body: string): string =>
  `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;

/**
 * Requests with no token down ONE socket, as fast as it takes them, for `ms`: the reviewer's flood.
 * When the listener closes the socket, another is opened and the flood goes on. `keep`: the last
 * socket is left open when the time is up (it is closed after the test), so what the listener holds
 * for it can be measured. `max`: stop once this many have been written.
 */
async function pipeline(port: number, ms: number, keep = false, max = Number.POSITIVE_INFINITY): Promise<number> {
  const one = `POST /x HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 2\r\n\r\n{}`;
  const batch = Buffer.from(one.repeat(500));
  const until = Date.now() + ms;
  let sent = 0;
  while (Date.now() < until) {
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    held.push(socket);
    let dead = false;
    socket.on('error', () => { dead = true; });
    socket.on('close', () => { dead = true; });
    socket.on('data', () => undefined);
    await new Promise<void>((r) => { socket.once('connect', () => r()); socket.once('error', () => r()); });
    while (!dead && Date.now() < until && sent < max) {
      const ok = socket.write(batch);
      sent += 500;
      if (ok) { await sleep(0); continue; }
      // Wait for it to be taken, as a real client does; give up on this socket if it never is.
      await new Promise<void>((r) => {
        const done = (): void => { clearTimeout(timer); socket.off('drain', done); socket.off('close', done); r(); };
        const timer = setTimeout(done, 300);
        socket.once('drain', done);
        socket.once('close', done);
      });
    }
    if (!keep) socket.destroy();
    if (sent >= max) break;
  }
  return sent;
}

/**
 * CONTROL: a listener built the way the endpoint was before the fix. It writes its reply to the raw
 * socket, never ends the response, never closes the connection, and lets `maxConnections` turn the
 * newest connection away.
 */
async function oldWay(): Promise<{ port: number; requests: () => number; connections: () => Promise<number> }> {
  let requests = 0;
  const reply = Buffer.from(HOOK_REPLY, 'latin1');
  const server: Server = createServer({ keepAliveTimeout: 1000, requestTimeout: 5000, headersTimeout: 3000 });
  server.maxConnections = HOOK_MAX_CONNECTIONS;
  server.on('request', (req) => {
    requests++;
    req.on('data', () => undefined);
    req.once('end', () => { if (req.socket.writable) req.socket.end(reply); });
  });
  server.on('clientError', (_err, socket) => { if (socket.writable) socket.end(reply); });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  closers.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const connections = (): Promise<number> => new Promise((resolve) => { server.getConnections((_err, count) => resolve(count)); });
  return { port: (server.address() as AddressInfo).port, requests: () => requests, connections };
}

async function endpoint(over: { lingerMs?: number; requestMs?: number } = {}): Promise<{ hooks: ClaudeHooks; port: number; facts: HookFact[]; path: (session: string, event: string) => string }> {
  const hooks = createClaudeHooks({ now: () => Date.now(), random: (n) => randomBytes(n), trustedRoots: () => ['c:/dev'], log: () => undefined, ...over });
  const port = await hooks.start();
  closers.push(() => hooks.stop());
  const facts: HookFact[] = [];
  hooks.onEvent((fact) => { facts.push(fact); });
  const urls = new Map<string, string>();
  for (const id of [A, B]) urls.set(id, hooks.hooksFor(id)!.hooks['Stop']![0]!.hooks[0]!.url);
  return { hooks, port, facts, path: (session, event) => new URL(urls.get(session)!).pathname.replace(/\/Stop$/, `/${event}`) };
}

/* ───────────────────────────── the Workbench's endpoint ───────────────────────────── */

describe('F3: 128 tokenless half-open sockets', () => {
  it('CONTROL, the old way: nothing frees them, and a real hook is turned away', async () => {
    const old = await oldWay();
    const sockets = await Promise.all(Array.from({ length: HOOK_MAX_CONNECTIONS }, () => hold(old.port, post(old.port, '/nope', '{}'))));
    await sleep(1500);
    // Answered, and still HELD: the other end never closed, and nothing here does.
    expect(sockets.every((s) => s.reply() === HOOK_REPLY)).toBe(true);
    expect(await old.connections()).toBe(HOOK_MAX_CONNECTIONS);
    await expect(ask(old.port, post(old.port, '/hook', '{}'), 1500)).rejects.toThrow();
  });

  it('NOW: each is closed within a second of its reply, and a real hook is heard at once, before and after', async () => {
    const e = await endpoint();
    const sockets = await Promise.all(Array.from({ length: HOOK_MAX_CONNECTIONS }, () => hold(e.port, post(e.port, '/nope', '{}'))));
    // At once, with all 128 still open on their side: the real hook is heard.
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    expect(await ask(e.port, post(e.port, e.path(B, 'PermissionRequest'), body))).toBe(HOOK_REPLY);
    expect(e.facts.map((f) => [f.session, f.event, f.tool])).toEqual([[B, 'PermissionRequest', 'Bash']]);
    await sleep(1400);
    // Every one of them got the constant, and the endpoint holds none of them, though not one closed its own side.
    expect(sockets.every((s) => s.reply() === HOOK_REPLY)).toBe(true);
    expect(sockets.filter((s) => !s.gone())).toHaveLength(0);
    expect(sockets.filter((s) => s.socket.destroyed)).toHaveLength(0);
    expect(e.hooks.stats().open).toBe(0);
    expect(await ask(e.port, post(e.port, e.path(A, 'Stop'), '{}'))).toBe(HOOK_REPLY);
    expect(e.facts).toHaveLength(2);
  });

  it('sockets that say NOTHING: more than there are places, and the newcomer is the one that is kept', async () => {
    const e = await endpoint();
    const silent = await Promise.all(Array.from({ length: HOOK_MAX_CONNECTIONS + 40 }, () => hold(e.port, '')));
    await sleep(100);
    expect(e.hooks.stats().open).toBeLessThanOrEqual(HOOK_MAX_CONNECTIONS);
    expect(e.hooks.stats().evicted).toBeGreaterThanOrEqual(40);
    // The oldest were closed to make room; a real hook, the newest of all, is heard.
    expect(silent.slice(0, 40).filter((s) => s.gone()).length).toBe(40);
    expect(await ask(e.port, post(e.port, e.path(A, 'Stop'), '{}'))).toBe(HOOK_REPLY);
    expect(e.facts.map((f) => f.event)).toEqual(['Stop']);
    expect(e.hooks.stats().open).toBeLessThanOrEqual(HOOK_MAX_CONNECTIONS);
  });

  it('a hook in the middle of arriving is not the one closed to make room', async () => {
    const e = await endpoint();
    const body = JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Edit' });
    const head = post(e.port, e.path(A, 'PermissionRequest'), body);
    const slow = await hold(e.port, head.slice(0, head.length - 10));
    await sleep(50);
    await Promise.all(Array.from({ length: HOOK_MAX_CONNECTIONS + 20 }, () => hold(e.port, '')));
    await sleep(50);
    expect(slow.gone()).toBe(false);
    slow.socket.write(head.slice(head.length - 10));
    await sleep(150);
    expect(slow.reply()).toBe(HOOK_REPLY);
    expect(e.facts.map((f) => [f.event, f.tool])).toEqual([['PermissionRequest', 'Edit']]);
  });

  it('a connection that never finishes its request is answered and closed in time, and one that says nothing is closed', async () => {
    const e = await endpoint({ requestMs: 200, lingerMs: 100 });
    const half = await hold(e.port, `POST ${e.path(A, 'Stop')} HTTP/1.1\r\nHost: 127.0.0.1:${e.port}\r\nContent-Length: 500\r\n\r\n{"half":`);
    const mute = await hold(e.port, '');
    await sleep(1700);
    expect(half.reply()).toBe(HOOK_REPLY);
    expect(half.gone()).toBe(true);
    expect(mute.gone()).toBe(true);
    expect(e.hooks.stats().open).toBe(0);
    expect(e.facts).toEqual([]);
  });
});

describe('F3: one socket, no token, pipelining', () => {
  it('CONTROL, the old way: every request down one socket is taken, and each is kept', async () => {
    const old = await oldWay();
    expect(gc, 'the collector could not be reached, so memory was not measured').not.toBeNull();
    const before = heapMb();
    /*
     * 20,000 and no more, on purpose. The reviewer sent a million in four seconds and measured
     * 1.68 GB. Measured while writing this test: 210,500 down one socket, and when that socket then
     * closed, Node took 91 SECONDS to let go of what had been kept, with the event loop stopped for
     * all of it. In SkynetOS that event loop is main's.
     */
    const sent = await pipeline(old.port, 5000, true, 20_000);
    await sleep(300);
    // ONE connection, and every request written down it was taken.
    expect(await old.connections()).toBe(1);
    expect(sent).toBe(20_000);
    expect(old.requests()).toBe(20_000);
    // And each is held for as long as that socket lives.
    if (gc) expect(heapMb() - before).toBeGreaterThan(10);
  }, 20_000);

  it('NOW: a connection carries one request; the second closes it unanswered; memory stays flat; a real hook still gets through', async () => {
    const e = await endpoint();
    expect(gc, 'the collector could not be reached, so memory was not measured').not.toBeNull();
    const before = heapMb();
    const flood = pipeline(e.port, 2500);
    // While the flood runs, real hooks are heard.
    await sleep(600);
    expect(await ask(e.port, post(e.port, e.path(A, 'PermissionRequest'), JSON.stringify({ tool_name: 'Bash' })))).toBe(HOOK_REPLY);
    await sleep(600);
    expect(await ask(e.port, post(e.port, e.path(B, 'Stop'), '{}'))).toBe(HOOK_REPLY);
    const sent = await flood;
    await sleep(1300);
    const stats = e.hooks.stats();
    expect(sent).toBeGreaterThan(1000);
    // One request was taken per connection, never the thousands written down each.
    expect(stats.repeated).toBeGreaterThan(0);
    expect(stats.requests).toBeLessThan(sent / 100);
    expect(stats.open).toBe(0);
    expect(e.facts.map((f) => [f.session, f.event])).toEqual([[A, 'PermissionRequest'], [B, 'Stop']]);
    if (gc) expect(heapMb() - before).toBeLessThan(15);
  }, 20_000);

  it('two requests in one write: the connection is closed, and neither is heard as a hook', async () => {
    const e = await endpoint();
    const one = post(e.port, e.path(A, 'Stop'), '{}');
    const reply = await ask(e.port, one + one).catch((err: Error) => `ERR ${err.message}`);
    await sleep(100);
    // A hook client sends one request and reads one reply. Two at once is not one, and gets no second answer.
    expect(reply === HOOK_REPLY || reply.startsWith('ERR ')).toBe(true);
    expect(e.hooks.stats().repeated).toBe(1);
    expect(e.hooks.stats().open).toBe(0);
    expect(e.facts.length).toBeLessThanOrEqual(1);
    // The session it named is not cut off by it.
    expect(await ask(e.port, one)).toBe(HOOK_REPLY);
  });
});

describe('what the token is NOT (F2), said so that nothing is built on it', () => {
  it('KNOWN: the token is one for the run and is in every launched session\'s settings, so one session\'s file speaks for another', async () => {
    const e = await endpoint();
    const settingsOfA = composeHookSettings(hookSettings('http://127.0.0.1:1/hook/x/y'), e.hooks.hooksFor(A)!) as { hooks: Record<string, { hooks: { url: string }[] }[]> };
    const mine = settingsOfA.hooks['Stop']!.at(-1)!.hooks[0]!.url;
    // "Session A", knowing only what is in ITS OWN settings file, posts a Stop for B.
    const forged = new URL(mine.replace(A, B)).pathname;
    expect(await ask(e.port, post(e.port, forged, JSON.stringify({ hook_event_name: 'Stop' })))).toBe(HOOK_REPLY);
    expect(e.facts.map((f) => [f.session, f.event])).toEqual([[B, 'Stop']]);
    // This is not prevented, and cannot be between processes of one Windows user. What IS held:
    // nothing a hook says lets a line be typed (test/review3-typing.test.ts, "a forged Stop").
  });
});

/* ───────────────────────────── the console's own listener ───────────────────────────── */

async function consoleHooks(over: { requestMs?: number; lingerMs?: number; maxConnections?: number } = {}): Promise<{ hooks: ConsoleHooks; port: number; heard: [string, HookPayload][]; signs: string[]; path: (session: string) => string }> {
  const heard: [string, HookPayload][] = [];
  const signs: string[] = [];
  const hooks = createConsoleHooks({
    random: (n) => randomBytes(n),
    onHook: (sessionId, payload) => { heard.push([sessionId, payload]); },
    onSign: (sessionId) => { signs.push(sessionId); },
    log: () => undefined,
    ...over
  });
  const port = await hooks.start();
  closers.push(() => hooks.stop());
  return { hooks, port, heard, signs, path: (session) => new URL(hooks.urlFor(session)!).pathname };
}

describe('the console\'s hook listener (services/console-hooks.ts): the same discipline', () => {
  it('hears a hook at the address it gives, answers `{}`, and closes the connection', async () => {
    const c = await consoleHooks();
    expect(new URL(c.hooks.urlFor(A)!).hostname).toBe('127.0.0.1');
    const client = await hold(c.port, post(c.port, c.path(A), JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'toolu_1' })));
    await sleep(1300);
    expect(client.reply()).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(client.reply().endsWith('\r\n\r\n{}')).toBe(true);
    expect(client.reply()).toMatch(/\r\nContent-Length: 2\r\n/);
    expect(client.reply()).toMatch(/\r\nConnection: close\r\n/);
    // The client never closed its side. The listener did, and holds nothing.
    expect(client.gone()).toBe(true);
    expect(client.socket.destroyed).toBe(false);
    expect(c.hooks.stats().open).toBe(0);
    expect(c.heard).toEqual([[A, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'toolu_1' }]]);
  });

  it('anything that is not a hook of this run is a 404 or a closed door, and is never heard', async () => {
    const c = await consoleHooks();
    const good = c.path(A);
    const token = good.split('/')[2]!;
    const last = token.slice(-1) === 'A' ? 'B' : 'A';
    for (const path of [good.replace(token, `${token.slice(0, -1)}${last}`), good.replace(token, 'x'.repeat(32)), `${good}/extra`, '/hook', '/', good.replace(A, 'not-a-session')]) {
      expect(await ask(c.port, post(c.port, path, '{}')), path).toMatch(/^HTTP\/1\.1 404 /);
    }
    expect(await ask(c.port, `GET ${good} HTTP/1.1\r\nHost: 127.0.0.1:${c.port}\r\n\r\n`)).toMatch(/^HTTP\/1\.1 404 /);
    await expect(ask(c.port, 'this is not http\r\n\r\n')).rejects.toThrow();
    expect(c.heard).toEqual([]);
    expect(c.hooks.stats().refused).toBe(7);
    expect(await ask(c.port, post(c.port, good, '{"hook_event_name":"Stop"}'))).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(c.heard).toHaveLength(1);
  });

  it('one request a connection: a second down the same socket closes it, and is not heard', async () => {
    const c = await consoleHooks();
    const one = post(c.port, c.path(A), '{"hook_event_name":"Stop"}');
    await ask(c.port, one + one).catch(() => '');
    await sleep(100);
    expect(c.hooks.stats().repeated).toBe(1);
    expect(c.heard.length).toBeLessThanOrEqual(1);
    const sent = await pipeline(c.port, 800);
    await sleep(1300);
    expect(sent).toBeGreaterThan(500);
    expect(c.hooks.stats().open).toBe(0);
    expect(await ask(c.port, one)).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
  }, 15_000);

  it('bounded: silent and half-open sockets past the bound, and a real hook is still heard', async () => {
    const c = await consoleHooks({ maxConnections: 16 });
    const silent = await Promise.all(Array.from({ length: 30 }, () => hold(c.port, '')));
    const half = await Promise.all(Array.from({ length: 30 }, () => hold(c.port, post(c.port, '/nope', '{}'))));
    await sleep(100);
    expect(c.hooks.stats().open).toBeLessThanOrEqual(16);
    expect(c.hooks.stats().evicted).toBeGreaterThanOrEqual(14);
    expect(await ask(c.port, post(c.port, c.path(B), '{"hook_event_name":"PermissionRequest","tool_name":"Write"}'))).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(c.heard.map(([session, payload]) => [session, payload.tool_name])).toEqual([[B, 'Write']]);
    await sleep(1300);
    expect(half.filter((s) => !s.gone())).toHaveLength(0);
    expect(silent.filter((s) => !s.gone()).length).toBeLessThanOrEqual(16);
    expect(c.hooks.stats().open).toBeLessThanOrEqual(16);
  });

  it('a slow request is closed in time; a body over the cap is not kept, and is still a sign of life', async () => {
    const c = await consoleHooks({ requestMs: 200, lingerMs: 100 });
    const slow = await hold(c.port, `POST ${c.path(A)} HTTP/1.1\r\nHost: 127.0.0.1:${c.port}\r\nContent-Length: 500\r\n\r\n{"half":`);
    const mute = await hold(c.port, '');
    await sleep(1700);
    expect(slow.gone()).toBe(true);
    expect(mute.gone()).toBe(true);
    expect(c.hooks.stats().open).toBe(0);
    expect(c.heard).toEqual([]);
    const big = JSON.stringify({ hook_event_name: 'PostToolUse', tool_response: 'y'.repeat(CONSOLE_HOOK_BODY_CAP + 10) });
    expect(await ask(c.port, post(c.port, c.path(A), big), 8000)).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(await ask(c.port, post(c.port, c.path(A), 'not json'))).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(c.heard).toEqual([]);
    expect(c.signs).toEqual([A, A]);
  }, 15_000);

  it('KNOWN: its token too is one for the run; a hook for another session, built from one session\'s address, is heard', async () => {
    const c = await consoleHooks();
    const forged = c.path(A).replace(A, B);
    expect(await ask(c.port, post(c.port, forged, '{"hook_event_name":"Stop"}'))).toMatch(/^HTTP\/1\.1 200 OK\r\n/);
    expect(c.heard.map(([session]) => session)).toEqual([B]);
  });
});

/* ───────────────────────────── the settings files ───────────────────────────── */

describe('the --settings file of a launch: it holds a token, and it does not outlive its session', () => {
  it('is written under a name that says which process wrote it, and removed by name when its session ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-review3-launch-'));
    closers.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = writeHookSettings(join(dir, 'launch'), 'root.u_made_up', 4321, hookSettings('http://127.0.0.1:1/hook/t/s'));
    expect(file).toBe(hookSettingsPath(join(dir, 'launch'), 'root.u_made_up', 4321));
    expect(file.replace(/\\/g, '/')).toMatch(/\/launch\/root\.u_made_up\.4321\.hooks\.json$/);
    expect(existsSync(file)).toBe(true);
    expect(removeHookSettings(file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    // Only its own kind of file: it will not remove anything else it is handed.
    const other = join(dir, 'launch', 'root.u_made_up.prompt.md');
    writeFileSync(other, 'briefing');
    expect(removeHookSettings(other)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it('AT STARTUP: every one whose writer has gone is removed; one whose writer is running is left; nothing else is touched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-review3-purge-'));
    closers.push(() => rmSync(dir, { recursive: true, force: true }));
    const settings = hookSettings('http://127.0.0.1:1/hook/t/s');
    const dead = writeHookSettings(dir, 'root.a', 111, settings);
    const alive = writeHookSettings(dir, 'root.b', 222, settings);
    const mine = writeHookSettings(dir, 'root.c', 333, settings);
    // The name before this fix, with no writer in it: whoever wrote it is a copy that is gone.
    writeFileSync(join(dir, 'root.d.hooks.json'), '{}');
    writeFileSync(join(dir, 'root.e.prompt.md'), 'a briefing');
    writeFileSync(join(dir, 'root.e.pid'), '4');
    const result = purgeHookSettings(dir, (pid) => pid === 222, 333);
    expect(result.removed.sort()).toEqual(['root.a.111.hooks.json', 'root.c.333.hooks.json', 'root.d.hooks.json']);
    expect(result.kept).toEqual(['root.b.222.hooks.json']);
    expect(result.failed).toEqual([]);
    expect([existsSync(dead), existsSync(alive), existsSync(mine)]).toEqual([false, true, false]);
    expect(readdirSync(dir).sort()).toEqual(['root.b.222.hooks.json', 'root.e.pid', 'root.e.prompt.md']);
    // A folder that is not there, and a liveness check that throws: nothing is removed by mistake, nothing throws.
    expect(purgeHookSettings(join(dir, 'nope'), () => true, 1)).toEqual({ removed: [], kept: [], failed: [] });
    expect(purgeHookSettings(dir, () => { throw new Error('no'); }, 1).removed).toEqual(['root.b.222.hooks.json']);
  });

  it('`processAlive` says this process is running and a made-up one is not', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 30 + 12345)).toBe(false);
  });
});
