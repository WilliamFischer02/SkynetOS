/**
 * The main-side owner of the gesture daemon, over REAL loopback (docs/13-GESTURE.md § Contract A).
 *
 * The daemon here is a stand-in: a small WebSocket server in this process that speaks the real
 * protocol (hello, frame, status, check) from the same fixture files the Python tests read, and
 * enforces what the real daemon enforces before the upgrade: no `Origin`, the right token, one
 * client, the `/v1` path. The CLIENT is the real one: the runtime's own WebSocket, the one
 * Electron's main process uses. So what this proves is that main's client gets through those
 * refusals, believes only what `parseDaemonMessage` passes, and sends only the closed request set.
 *
 * The process is a fake that prints the ready line, except in the last block, where a real child
 * process is started, written to and stopped, to hold "close stdin, then kill after a grace".
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HandFrame } from '../packages/shared/hand-frame.js';
import { MAX_CHECK_TEXT, parseDaemonMessage, parseHello } from '../packages/shared/hand-frame-parse.js';
import {
  DAEMON_MAX_RESTARTS,
  SAY_NOT_INSTALLED,
  SAY_NOT_SHIPPED,
  SAY_NO_HOME,
  createGestureDaemon,
  daemonPrecheck,
  daemonPython,
  daemonRecipe,
  hasNativeWebSocket,
  helloProves,
  peerProof,
  parseReadyLine,
  sayDaemonFolderMissing,
  spawnDaemon,
  watchKeyFrom,
  type DaemonEvent,
  type DaemonProcess,
  type DaemonRecipe,
  type GestureDaemon,
  type GestureDaemonOptions
} from '../src/main/services/gesture-daemon.js';

const fixture = (name: string): string => readFileSync(resolve(__dirname, '../gesture-daemon/tests/fixtures', name), 'utf8');
const HELLO = fixture('hello.json');
const FRAME_TWO = fixture('frame-two-hands.json');
const FRAME_EMPTY = fixture('frame-empty-presence.json');
const STATUS = fixture('status.json');
const CHECK = fixture('check.json');

// ── a WebSocket server in forty lines: enough of RFC 6455 for text frames ────────────────────────

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeText(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  if (payload.length < 65536) {
    const head = Buffer.alloc(4);
    head[0] = 0x81; head[1] = 126; head.writeUInt16BE(payload.length, 2);
    return Buffer.concat([head, payload]);
  }
  const head = Buffer.alloc(10);
  head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([head, payload]);
}

/** Client frames are masked. Returns the text messages completed so far and what is left over. */
function decodeFrames(buffer: Buffer): { texts: string[]; rest: Buffer; closed: boolean } {
  const texts: string[] = [];
  let at = 0;
  let closed = false;
  for (;;) {
    if (buffer.length - at < 2) break;
    const opcode = buffer[at]! & 0x0f;
    const masked = (buffer[at + 1]! & 0x80) !== 0;
    let length = buffer[at + 1]! & 0x7f;
    let head = 2;
    if (length === 126) { if (buffer.length - at < 4) break; length = buffer.readUInt16BE(at + 2); head = 4; }
    else if (length === 127) { if (buffer.length - at < 10) break; length = Number(buffer.readBigUInt64BE(at + 2)); head = 10; }
    const maskAt = at + head;
    const dataAt = maskAt + (masked ? 4 : 0);
    if (buffer.length < dataAt + length) break;
    const data = Buffer.from(buffer.subarray(dataAt, dataAt + length));
    if (masked) for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ buffer[maskAt + (i % 4)]!;
    if (opcode === 0x1) texts.push(data.toString('utf8'));
    else if (opcode === 0x8) closed = true;
    at = dataAt + length;
  }
  return { texts, rest: buffer.subarray(at), closed };
}

/** The stand-in daemon's socket side. It refuses exactly what the real one refuses. */
class StandInDaemon {
  port = 0;
  /** The token it will accept. Set from the environment main gave the "process". */
  token = '';
  /** Every upgrade attempt: what it was answered with, and what it carried. */
  readonly attempts: { status: number; origin: string | undefined; url: string }[] = [];
  /** Every request main sent, parsed. */
  readonly requests: unknown[] = [];
  /** What it puts in `hello.proof`: the real answer to the nonce, none at all, or a wrong one. */
  proof: 'right' | 'none' | 'wrong' = 'right';
  /** The nonces main sent, one per connection. */
  readonly nonces: (string | null)[] = [];
  private server: Server | null = null;
  private client: Socket | null = null;
  onRequest: (request: Record<string, unknown>) => void = () => {};

  listen(): Promise<void> {
    return new Promise((ready) => {
      const server = createServer((_request, response) => { response.writeHead(404); response.end(); });
      server.on('upgrade', (request: IncomingMessage, socket: Socket) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        const refuse = (status: number): void => {
          this.attempts.push({ status, origin: request.headers.origin, url: url.pathname });
          socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        };
        // The order is the contract's: Origin before the token, so a page learns nothing about a token.
        if (request.headers.origin !== undefined) return refuse(403);
        if (url.pathname !== '/v1') return refuse(404);
        if (!this.token || url.searchParams.get('token') !== this.token) return refuse(401);
        if (this.client) return refuse(409);
        this.attempts.push({ status: 101, origin: request.headers.origin, url: url.pathname });
        const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}${GUID}`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        this.client = socket;
        let pending: Buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          const decoded = decodeFrames(Buffer.concat([pending, chunk]));
          pending = decoded.rest;
          for (const text of decoded.texts) {
            const request = JSON.parse(text) as Record<string, unknown>;
            this.requests.push(request);
            this.onRequest(request);
          }
          if (decoded.closed) socket.end();
        });
        socket.on('close', () => { if (this.client === socket) this.client = null; });
        socket.on('error', () => {});
        const nonce = url.searchParams.get('nonce');
        this.nonces.push(nonce);
        const hello = JSON.parse(HELLO) as Record<string, unknown>;
        delete hello['proof'];
        if (this.proof === 'right' && nonce) hello['proof'] = peerProof(this.token, nonce);
        if (this.proof === 'wrong') hello['proof'] = peerProof('0'.repeat(32), nonce ?? '');
        this.say(JSON.stringify(hello));
      });
      server.listen(0, '127.0.0.1', () => {
        this.port = (server.address() as { port: number }).port;
        this.server = server;
        ready();
      });
    });
  }
  say(text: string): void { this.client?.write(encodeText(text)); }
  /** Drop the client without a word, as a daemon that died would. */
  drop(): void { this.client?.destroy(); this.client = null; }
  connected(): boolean { return this.client !== null; }
  close(): Promise<void> {
    this.drop();
    return new Promise((done) => { if (this.server) this.server.close(() => done()); else done(); });
  }
}

/** The stand-in daemon's process side: it prints what the test tells it to, and exits when told. */
class FakeProcess implements DaemonProcess {
  stdinClosed = false;
  killed = false;
  exited = false;
  /** When false it ignores its stdin closing, like a daemon that has hung. */
  obedient = true;
  private out: (line: string) => void = () => {};
  private err: (line: string) => void = () => {};
  private exit: (code: number | null, detail: string) => void = () => {};
  constructor(readonly recipe: DaemonRecipe) {}
  closeStdin(): void { this.stdinClosed = true; if (this.obedient) setImmediate(() => this.die(0)); }
  kill(): void { this.killed = true; setImmediate(() => this.die(null)); }
  onStdoutLine(cb: (line: string) => void): void { this.out = cb; }
  onStderrLine(cb: (line: string) => void): void { this.err = cb; }
  onExit(cb: (code: number | null, detail: string) => void): void { this.exit = cb; }
  print(line: string): void { this.out(line); }
  complain(line: string): void { this.err(line); }
  die(code: number | null, detail = ''): void { if (this.exited) return; this.exited = true; this.exit(code, detail); }
}

interface Rig {
  daemon: GestureDaemon;
  server: StandInDaemon;
  processes: FakeProcess[];
  events: DaemonEvent[];
  frames: { frame: HandFrame; receivedAt: number }[];
  logs: string[];
  current(): FakeProcess;
  /** The "process" binds its socket with the token it was given and prints its ready line. */
  ready(): void;
}

const open: { stop(): Promise<void> }[] = [];
afterEach(async () => { for (const thing of open.splice(0)) await thing.stop(); });

async function rig(over: Partial<GestureDaemonOptions> = {}, autoReady = true): Promise<Rig> {
  const server = new StandInDaemon();
  await server.listen();
  const processes: FakeProcess[] = [];
  const events: DaemonEvent[] = [];
  const frames: { frame: HandFrame; receivedAt: number }[] = [];
  const logs: string[] = [];
  const self = {} as Rig;
  const daemon = createGestureDaemon({
    home: 'X:/gesture-home',
    daemonDir: 'X:/repo/gesture-daemon',
    exists: () => true,
    env: { PATH: 'C:/Windows', SKYNET_GESTURE_WATCH_KEY: 'left-over-from-the-parent' },
    spawnProcess: (recipe) => {
      const p = new FakeProcess(recipe);
      processes.push(p);
      if (autoReady) setImmediate(() => self.ready());
      return p;
    },
    log: (line) => logs.push(line),
    ...over
  });
  daemon.onEvent((event) => events.push(event));
  daemon.onFrame((frame, receivedAt) => frames.push({ frame, receivedAt }));
  Object.assign(self, {
    daemon, server, processes, events, frames, logs,
    current: () => { const p = processes[processes.length - 1]; if (!p) throw new Error('nothing was spawned'); return p; },
    ready: () => {
      const p = self.current();
      server.token = p.recipe.env['SKYNET_GESTURE_TOKEN'] ?? '';
      p.print(JSON.stringify({ ready: true, port: server.port, watch_port: null, daemon: '0.1.0' }));
    }
  });
  open.push({ stop: async () => { await daemon.stop(); await server.close(); } });
  return self;
}

const until = async (condition: () => boolean, ms = 3000): Promise<void> => {
  const began = Date.now();
  while (!condition()) {
    if (Date.now() - began > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

// ── before anything is spawned ───────────────────────────────────────────────────────────────────

describe('what is missing is said in words, and nothing is installed or spawned', () => {
  const options = { home: 'Z:/SkynetOS/gesture', daemonDir: 'C:/dev/SkynetOS/gesture-daemon' };

  it('names each missing thing', () => {
    expect(daemonPrecheck(options, () => true)).toBeNull();
    expect(daemonPrecheck(options, (path) => path.includes('__main__'))).toBe(SAY_NOT_INSTALLED);
    expect(SAY_NOT_INSTALLED).toBe('The gesture environment is not installed. Run: npm run gesture:install');
    expect(daemonPrecheck(options, () => false)).toBe(sayDaemonFolderMissing('C:/dev/SkynetOS/gesture-daemon'));
    expect(daemonPrecheck({ ...options, packaged: true }, () => false)).toBe(SAY_NOT_SHIPPED);
    expect(daemonPrecheck({ ...options, home: '' }, (path) => path.includes('__main__'))).toBe(SAY_NO_HOME);
  });

  it('a start with no environment answers with the sentence and spawns nothing', async () => {
    let spawned = 0;
    const daemon = createGestureDaemon({ ...options, exists: (path) => path.includes('__main__'), spawnProcess: () => { spawned++; throw new Error('no'); }, log: () => {} });
    const events: DaemonEvent[] = [];
    daemon.onEvent((event) => events.push(event));
    expect(await daemon.start()).toEqual({ ok: false, say: SAY_NOT_INSTALLED });
    expect(daemon.state()).toMatchObject({ phase: 'failed', say: SAY_NOT_INSTALLED });
    expect(events).toEqual([{ kind: 'failed', say: SAY_NOT_INSTALLED }]);
    expect(spawned).toBe(0);
  });

  it('a packaged build without the daemon says so instead of crashing', async () => {
    const daemon = createGestureDaemon({ ...options, packaged: true, exists: () => false, spawnProcess: () => { throw new Error('no'); }, log: () => {} });
    expect(await daemon.start()).toEqual({ ok: false, say: SAY_NOT_SHIPPED });
  });

  it('finds the interpreter inside the home\'s venv', () => {
    expect(daemonPython('Z:/SkynetOS/gesture', 'win32').replace(/\\/g, '/')).toBe('Z:/SkynetOS/gesture/venv/Scripts/python.exe');
    expect(daemonPython('/opt/gesture', 'linux').replace(/\\/g, '/')).toBe('/opt/gesture/venv/bin/python');
  });
});

describe('how it is launched', () => {
  const base: GestureDaemonOptions = { home: 'Z:/SkynetOS/gesture', daemonDir: 'C:/dev/SkynetOS/gesture-daemon', env: { PATH: 'x', SKYNET_GESTURE_WATCH_KEY: 'stale' } };
  const token = '0123456789abcdef0123456789abcdef';

  it('runs the real command line from the daemon\'s own folder', () => {
    const recipe = daemonRecipe(base, token);
    expect(recipe.args).toEqual(['-m', 'gesture_daemon', 'run', '--port', '7421', '--watch-port', '7422', '--source', 'orbbec']);
    expect(recipe.cwd).toBe('C:/dev/SkynetOS/gesture-daemon');
    expect(recipe.command.replace(/\\/g, '/')).toBe('Z:/SkynetOS/gesture/venv/Scripts/python.exe');
    expect(daemonRecipe({ ...base, port: 7500, watchPort: 0, source: 'synthetic', perception: 'litert' }, token).args)
      .toEqual(['-m', 'gesture_daemon', 'run', '--port', '7500', '--watch-port', '0', '--source', 'synthetic', '--perception', 'litert']);
  });

  it('hands the token over in the environment and nowhere else', () => {
    const recipe = daemonRecipe(base, token);
    expect(recipe.env['SKYNET_GESTURE_TOKEN']).toBe(token);
    expect(recipe.args.join(' ')).not.toContain(token);
    expect(recipe.command).not.toContain(token);
    expect(recipe.cwd).not.toContain(token);
    expect(recipe.env['SKYNET_GESTURE_HOME']).toBe('Z:/SkynetOS/gesture');
    expect(recipe.env['PATH']).toBe('x');
  });

  it('passes the watch key only when main read a real one; a key left in the parent\'s environment is dropped', () => {
    expect('SKYNET_GESTURE_WATCH_KEY' in daemonRecipe(base, token).env).toBe(false);
    expect('SKYNET_GESTURE_WATCH_KEY' in daemonRecipe({ ...base, watchKey: 'not-a-key' }, token).env).toBe(false);
    const key = 'ffeeddccbbaa99887766554433221100';
    expect(daemonRecipe({ ...base, watchKey: key }, token).env['SKYNET_GESTURE_WATCH_KEY']).toBe(key);
    expect(daemonRecipe({ ...base, watchKey: key }, token).args.join(' ')).not.toContain(key);
  });

  it('reads the pairing key out of gesture-watch.json, or nothing', () => {
    expect(watchKeyFrom('{"version":1,"key":"FFEEDDCCBBAA99887766554433221100","port":7422}')).toBe('ffeeddccbbaa99887766554433221100');
    for (const bad of [null, '', 'not json', '{}', '{"key":"short"}', '{"key":42}', '[]']) expect(watchKeyFrom(bad)).toBeNull();
  });

  it('makes a new token of 16 random bytes at every launch', async () => {
    const r = await rig();
    await r.daemon.start();
    const first = r.current().recipe.env['SKYNET_GESTURE_TOKEN'];
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    await r.daemon.stop();
    await r.daemon.start();
    const second = r.current().recipe.env['SKYNET_GESTURE_TOKEN'];
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
    // And it is never in a log line.
    expect(r.logs.join('\n')).not.toContain(first);
  });

  it('accepts exactly the ready line', () => {
    expect(parseReadyLine('{"ready": true, "port": 7421, "watch_port": 7422, "daemon": "0.1.0"}')).toEqual({ port: 7421, watchPort: 7422, version: '0.1.0' });
    expect(parseReadyLine('{"ready":true,"port":7421,"watch_port":null}')).toEqual({ port: 7421, watchPort: null, version: null });
    for (const bad of ['', 'ready', '{"ready":false,"port":7421}', '{"ready":true}', '{"ready":true,"port":"7421"}', '{"ready":true,"port":0}', '{"ready":true,"port":7421,"watch_port":"x"}', '[true]']) {
      expect(parseReadyLine(bad)).toBeNull();
    }
  });
});

// ── the socket, for real ─────────────────────────────────────────────────────────────────────────

describe('the socket, over real loopback with the runtime\'s own WebSocket', () => {
  it('this runtime has one', () => {
    expect(hasNativeWebSocket()).toBe(true);
  });

  it('connects with the token and no Origin, keeps the hello, and is ready', async () => {
    const r = await rig();
    const started = await r.daemon.start();
    expect(started.ok).toBe(true);
    expect(r.server.attempts).toEqual([{ status: 101, origin: undefined, url: '/v1' }]);
    const state = r.daemon.state();
    expect(state).toMatchObject({ phase: 'ready', port: r.server.port, watchPort: null, version: '0.1.0', restarts: 0, say: null });
    expect(state.hello).toMatchObject({ type: 'hello', v: 1 });
    expect(r.events[0]).toMatchObject({ kind: 'ready', restarted: false });
  });

  it('hands on every frame that passes the sanitiser, with the moment it arrived, and counts the rest', async () => {
    const r = await rig();
    await r.daemon.start();
    const before = performance.now();
    r.server.say(FRAME_TWO);
    r.server.say(FRAME_EMPTY);
    r.server.say('{"type":"frame","v":1,"seq":"not a number"}');
    r.server.say('not json at all');
    r.server.say(JSON.stringify({ type: 'move', x: 10, y: 10 }));
    r.server.say(STATUS);
    await until(() => r.daemon.state().counters.messages >= 7);
    expect(r.frames).toHaveLength(2);
    expect(r.frames[0]!.frame.hands).toHaveLength(2);
    expect(r.frames[1]!.frame).toMatchObject({ presence: true, hands: [] });
    expect(r.frames[0]!.receivedAt).toBeGreaterThanOrEqual(before);
    expect(r.frames[0]!.receivedAt).toBeLessThanOrEqual(performance.now());
    expect(r.daemon.state().counters).toMatchObject({ messages: 7, frames: 2, parseFailures: 3 });
    expect(r.daemon.state().status).toMatchObject({ type: 'status' });
    expect(r.events.some((event) => event.kind === 'status')).toBe(true);
  });

  it('counts the hands the sanitiser dropped from frames it kept, and keeps the daemon\'s own count of hands it left out', async () => {
    const r = await rig();
    await r.daemon.start();
    expect(r.daemon.state().counters.handsDropped).toBe(0);
    const two = JSON.parse(FRAME_TWO) as { seq: number; hands: Record<string, unknown>[] };
    // One hand with a size no hand has; then both hands under one id (neither can be said to be the one that was pointing).
    r.server.say(JSON.stringify({ ...two, seq: 1, hands: [two.hands[0], { ...two.hands[1], size_m: 5 }] }));
    r.server.say(JSON.stringify({ ...two, seq: 2, hands: [two.hands[0], { ...two.hands[1], id: two.hands[0]!['id'] }] }));
    r.server.say(JSON.stringify({ ...two, seq: 3 }));
    // A frame that is refused whole counts as a parse failure, and none of its hands as dropped.
    r.server.say(JSON.stringify({ ...two, seq: 'four' }));
    await until(() => r.daemon.state().counters.messages >= 5);
    // The frames went on, with the hands that could be believed.
    expect(r.frames.map((entry) => entry.frame.hands.length)).toEqual([1, 0, 2]);
    expect(r.daemon.state().counters).toMatchObject({ frames: 3, handsDropped: 3, parseFailures: 1 });
    // The daemon's status may carry its own count: kept as sent. Without it, the field is absent.
    const status = JSON.parse(STATUS) as Record<string, unknown>;
    delete status['hands_omitted_total'];
    r.server.say(JSON.stringify(status));
    await until(() => r.daemon.state().status !== null);
    expect('hands_omitted_total' in r.daemon.state().status!).toBe(false);
    r.server.say(JSON.stringify({ ...status, hands_omitted_total: 12 }));
    await until(() => r.daemon.state().status?.hands_omitted_total === 12);
    expect(r.events.filter((event) => event.kind === 'status')).toHaveLength(2);
    // A new launch starts the count again: it is "since this daemon started", like the daemon's own.
    await r.daemon.stop();
    await r.daemon.start();
    expect(r.daemon.state().counters.handsDropped).toBe(0);
  });

  it('counts a gap in `seq`', async () => {
    const r = await rig();
    await r.daemon.start();
    const frame = JSON.parse(FRAME_EMPTY) as { seq: number };
    for (const seq of [10, 11, 13, 14]) r.server.say(JSON.stringify({ ...frame, seq }));
    await until(() => r.frames.length === 4);
    expect(r.daemon.state().counters.seqGaps).toBe(1);
  });

  it('asks for the systems check and gets lines 1 to 8', async () => {
    const r = await rig();
    await r.daemon.start();
    r.server.onRequest = (request) => { if (request['type'] === 'check') r.server.say(CHECK); };
    const check = await r.daemon.check();
    expect(check?.type).toBe('check');
    expect(check!.lines.length).toBeGreaterThan(0);
    expect(r.server.requests).toEqual([{ type: 'check' }]);
  });

  it('a check the daemon never answers is null after the wait, not a hang', async () => {
    const r = await rig();
    await r.daemon.start();
    expect(await r.daemon.check(60)).toBeNull();
    expect(r.daemon.state().checkRefused).toBeNull();
  });

  it('an answer the sanitiser refuses is said at once, with why, not waited out as a silence (2026-12-04)', async () => {
    const r = await rig();
    await r.daemon.start();
    const refused = JSON.parse(CHECK) as { lines: Record<string, unknown>[] };
    refused.lines[2]!.value = 'x'.repeat(MAX_CHECK_TEXT + 1);
    r.server.onRequest = (request) => { if (request['type'] === 'check') r.server.say(JSON.stringify(refused)); };
    const began = Date.now();
    expect(await r.daemon.check(10_000)).toBeNull();
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(r.daemon.state().checkRefused).toBe('line 3 (camera-streams): its value is 2049 characters, over the 2048 allowed');
    expect(r.daemon.state().counters.parseFailures).toBe(1);
    expect(r.logs.some((line) => line.includes('refused the answer to the systems check') && line.includes('line 3 (camera-streams)'))).toBe(true);
    // The next answer that reads is believed, and the refusal is not carried over to it.
    r.server.onRequest = (request) => { if (request['type'] === 'check') r.server.say(CHECK); };
    expect((await r.daemon.check())?.type).toBe('check');
    expect(r.daemon.state().checkRefused).toBeNull();
  });

  it('sends only the closed set: haptic, mode, watch, calibration, exactly as the contract spells them', async () => {
    const r = await rig();
    await r.daemon.start();
    const calibration = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number],
      translation: [0, 0.1, 0.5] as [number, number, number],
      box: [0.3, 0.2, 0.25] as [number, number, number],
      desk_y: -0.2,
      keyboard: null,
      hand_size_m: { left: null, right: 0.19 },
      watch_wrist: 'right' as const
    };
    expect(r.daemon.haptic('tick')).toBe(true);
    expect(r.daemon.haptic('double', null)).toBe(true);
    expect(r.daemon.haptic('double', 220)).toBe(true);
    expect(r.daemon.haptic('long', 9999)).toBe(true);
    expect(r.daemon.haptic('tick', Number.NaN)).toBe(true);
    expect(r.daemon.mode('idle')).toBe(true);
    expect(r.daemon.watch('right', 'body')).toBe(true);
    expect(r.daemon.pushCalibration(calibration)).toBe(true);
    expect(r.daemon.pushCalibration(null)).toBe(true);
    await until(() => r.server.requests.length === 9);
    expect(r.server.requests).toEqual([
      { type: 'haptic', pattern: 'tick' },
      { type: 'haptic', pattern: 'double' },
      { type: 'haptic', pattern: 'double', strength: 220 },
      { type: 'haptic', pattern: 'long', strength: 255 },
      { type: 'haptic', pattern: 'tick' },
      { type: 'mode', mode: 'idle' },
      { type: 'watch', wrist: 'right', buttons: 'body' },
      { type: 'calibration', calibration },
      { type: 'calibration', calibration: null }
    ]);
    // With no strength the message carries no such key at all (never `strength: null`): a daemon
    // that predates the field refuses a haptic with a key it does not know.
    expect(Object.keys(r.server.requests[0] as object)).toEqual(['type', 'pattern']);
    expect(Object.keys(r.server.requests[1] as object)).toEqual(['type', 'pattern']);
  });

  it('requests go nowhere, and say so, when it is not ready', async () => {
    const r = await rig();
    expect(r.daemon.haptic('tick')).toBe(false);
    expect(r.daemon.mode('active')).toBe(false);
    expect(r.daemon.watch('left', 'hand')).toBe(false);
    expect(r.daemon.pushCalibration(null)).toBe(false);
    expect(await r.daemon.check()).toBeNull();
  });

  it('a wrong token is refused by the daemon, and the start fails in words with its last stderr', async () => {
    const r = await rig({}, false);
    const starting = r.daemon.start();
    r.current().complain('[gesture-daemon] bound 127.0.0.1');
    r.current().complain('[gesture-daemon] refused a client: bad token');
    r.server.token = 'ffffffffffffffffffffffffffffffff';
    r.current().print(JSON.stringify({ ready: true, port: r.server.port, watch_port: null }));
    const started = await starting;
    expect(started.ok).toBe(false);
    // Node's client asks once more when an upgrade is refused (measured: two attempts, the same key);
    // every one of them is refused, and none carries an Origin.
    expect(r.server.attempts.length).toBeGreaterThanOrEqual(1);
    expect(r.server.attempts.every((attempt) => attempt.status === 401 && attempt.origin === undefined)).toBe(true);
    const say = started.ok ? '' : started.say;
    expect(say).toMatch(/^The gesture daemon did not start: its socket refused the connection/);
    expect(say).toContain('refused a client: bad token');
    expect(r.daemon.state().phase).toBe('failed');
    // The process was told to leave.
    expect(r.current().stdinClosed).toBe(true);
  });

  it('a second client is refused while main is connected (409), so nothing else can listen in', async () => {
    const r = await rig();
    await r.daemon.start();
    const token = r.current().recipe.env['SKYNET_GESTURE_TOKEN'];
    const second = new WebSocket(`ws://127.0.0.1:${r.server.port}/v1?token=${token}`);
    await new Promise<void>((done) => { second.addEventListener('error', () => done()); second.addEventListener('close', () => done()); });
    expect(r.server.attempts[0]!.status).toBe(101);
    expect(r.server.attempts.length).toBeGreaterThanOrEqual(2);
    expect(r.server.attempts.slice(1).every((attempt) => attempt.status === 409)).toBe(true);
    expect(r.daemon.state().phase).toBe('ready');
  });
});

// A CONSISTENCY check, not authentication: the token and the nonce travel in the same URL, so
// whoever answers can compute the proof. What these hold is that a hello which was not made for
// this connection is refused. What protects the port is that main connects only to the port its
// own child printed on its ready line (§ how it is launched; docs/07 § Gesture control, S8).
describe('the hello must answer this connection\'s nonce', () => {
  it('sends a fresh 32-hex nonce with every connection, and accepts the hello that answers it', async () => {
    const r = await rig();
    expect((await r.daemon.start()).ok).toBe(true);
    await r.daemon.stop();
    await until(() => !r.server.connected());
    expect((await r.daemon.start()).ok).toBe(true);
    expect(r.server.nonces).toHaveLength(2);
    for (const nonce of r.server.nonces) expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(r.server.nonces[0]).not.toBe(r.server.nonces[1]);
    expect(r.logs.join('\n')).not.toContain(r.server.nonces[0]!);
  });

  it('the proof is HMAC-SHA256 keyed with the token as it stands, over the nonce as it stands, in lower-case hex', () => {
    // RFC 4231 is not this; this is the daemon's own definition (gesture_daemon/frames.py `peer_proof`), by value.
    const token = '00112233445566778899aabbccddeeff';
    const nonce = 'ffeeddccbbaa99887766554433221100';
    const proof = peerProof(token, nonce);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(helloProves({ type: 'hello', proof }, token, nonce)).toBe(true);
    expect(helloProves(JSON.stringify({ type: 'hello', proof }), token, nonce)).toBe(true);
    expect(helloProves({ type: 'hello', proof }, token, nonce.replace('f', 'e'))).toBe(false);
    expect(helloProves({ type: 'hello', proof }, token.replace('0', '1'), nonce)).toBe(false);
    for (const bad of [undefined, null, 42, '', proof.toUpperCase(), proof.slice(1), `${proof}0`, { toString: () => proof }]) {
      expect(helloProves({ type: 'hello', proof: bad }, token, nonce)).toBe(false);
    }
    expect(helloProves('not json', token, nonce)).toBe(false);
    expect(helloProves(null, token, nonce)).toBe(false);
  });

  it('reproduces the vector the tests of the daemon read (gesture-daemon/tests/fixtures/hello.proof.json)', () => {
    const vector = JSON.parse(fixture('hello.proof.json')) as { token: string; nonce: string; proof: string };
    expect(vector.token).toMatch(/^[0-9a-f]{32}$/);
    expect(vector.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(peerProof(vector.token, vector.nonce)).toBe(vector.proof);
    expect(vector.proof).toBe('f5b2ee21cae10f33b21aea70c3e66054b4f29856d11592674fb577ed3ea2d0d2');
    // The key is the 32 characters as they stand, NOT the 16 bytes they spell: that would be another answer.
    expect(peerProof(Buffer.from(vector.token, 'hex').toString('latin1'), vector.nonce)).not.toBe(vector.proof);
    expect(helloProves({ ...(JSON.parse(HELLO) as object), proof: vector.proof }, vector.token, vector.nonce)).toBe(true);
  });

  it('the sanitiser keeps a proof only when it is exactly 64 lower-case hex characters, and never throws', () => {
    const base = JSON.parse(HELLO) as Record<string, unknown>;
    const good = 'f5b2ee21cae10f33b21aea70c3e66054b4f29856d11592674fb577ed3ea2d0d2';
    expect(parseHello({ ...base, proof: good })?.proof).toBe(good);
    expect(parseDaemonMessage(JSON.stringify({ ...base, proof: good }))).toMatchObject({ type: 'hello', proof: good });
    const withoutProof = { ...base };
    delete withoutProof['proof'];
    const plain = parseHello(withoutProof);
    expect(plain).not.toBeNull();
    expect(plain && 'proof' in plain).toBe(false);
    const hostile: unknown[] = [
      good.toUpperCase(), good.slice(1), `${good}0`, ` ${good}`, `${good}\n`, good.replace('f', 'g'), '', 'x'.repeat(64), 'a'.repeat(1_000_000),
      0, 1e999, null, true, [], [good], { toString: () => good }, { length: 64 }
    ];
    for (const proof of hostile) {
      const parsed = parseHello({ ...base, proof });
      // Still a hello (main's own check is what refuses it), and the bad proof is gone, not passed on.
      expect(parsed).not.toBeNull();
      expect(parsed && 'proof' in parsed).toBe(false);
    }
    // A getter that throws is a refused message, not an exception.
    const trap = { ...base };
    Object.defineProperty(trap, 'proof', { get: () => { throw new Error('boom'); }, enumerable: true });
    expect(() => parseHello(trap)).not.toThrow();
    // A proof inherited from a polluted prototype is not the daemon's.
    const inherited = Object.create({ proof: good }) as Record<string, unknown>;
    Object.assign(inherited, withoutProof);
    const fromProto = parseHello(inherited);
    expect(fromProto && 'proof' in fromProto).toBe(false);
  });

  it('a hello with no proof is refused, in words that claim no more than was checked', async () => {
    const r = await rig();
    r.server.proof = 'none';
    const started = await r.daemon.start();
    expect(started.ok).toBe(false);
    expect(started.ok ? '' : started.say).toMatch(/its hello did not answer this connection's nonce \(no valid proof in it\)/);
    expect(started.ok ? '' : started.say).not.toMatch(/prove|who answered/);
    expect(r.daemon.state().phase).toBe('failed');
    expect(r.frames).toHaveLength(0);
    expect(r.current().stdinClosed).toBe(true);
  });

  it('a hello with the wrong proof is refused the same way, and nothing it says afterwards is listened to', async () => {
    const r = await rig();
    r.server.proof = 'wrong';
    const started = await r.daemon.start();
    expect(started.ok).toBe(false);
    r.server.say(FRAME_TWO);
    await new Promise((done) => setTimeout(done, 100));
    expect(r.frames).toHaveLength(0);
    expect(r.daemon.haptic('tick')).toBe(false);
  });
});

// ── starting badly, dying, stopping ──────────────────────────────────────────────────────────────

describe('a daemon that does not start is not retried, and says why', () => {
  it('exits before it is ready: the sentence carries the code and its last words', async () => {
    const r = await rig({}, false);
    const starting = r.daemon.start();
    r.current().complain('[gesture-daemon] could not bind 127.0.0.1:7421');
    r.current().die(3);
    const started = await starting;
    expect(started).toEqual({
      ok: false,
      say: 'The gesture daemon did not start: it exited with code 3 before it was ready. Its last words: [gesture-daemon] could not bind 127.0.0.1:7421'
    });
    expect(r.processes).toHaveLength(1);
    expect(r.events).toEqual([{ kind: 'failed', say: started.ok ? '' : started.say }]);
  });

  it('prints no ready line in time: stopped, with the reason', async () => {
    const r = await rig({ readyTimeoutMs: 40 }, false);
    const started = await r.daemon.start();
    expect(started.ok).toBe(false);
    expect(started.ok ? '' : started.say).toMatch(/printed no ready line within/);
    expect(r.current().stdinClosed).toBe(true);
    expect(r.processes).toHaveLength(1);
  });

  it('prints something that is not the ready line: refused', async () => {
    const r = await rig({}, false);
    const starting = r.daemon.start();
    r.current().print('Traceback (most recent call last):');
    const started = await starting;
    expect(started.ok ? '' : started.say).toMatch(/its first line was not the ready line/);
  });

  it('opens its socket and never says hello: refused after the wait', async () => {
    const r = await rig({ helloTimeoutMs: 40 }, false);
    const silent = createServer();
    const sockets: Socket[] = [];
    silent.on('upgrade', (request, socket: Socket) => {
      sockets.push(socket);
      socket.on('error', () => {});
      const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}${GUID}`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    });
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', () => done()));
    const starting = r.daemon.start();
    r.current().print(JSON.stringify({ ready: true, port: (silent.address() as { port: number }).port, watch_port: null }));
    const started = await starting;
    expect(started.ok ? '' : started.say).toMatch(/did not say hello within/);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done) => silent.close(() => done()));
  });
});

describe('a daemon that was ready and dies', () => {
  it('says `down` first, is started again with a new token, and says `ready` again', async () => {
    const r = await rig();
    await r.daemon.start();
    const firstToken = r.current().recipe.env['SKYNET_GESTURE_TOKEN'];
    r.events.length = 0;
    r.server.drop();
    r.current().die(1);
    await until(() => r.events.some((event) => event.kind === 'ready'));
    expect(r.events[0]).toMatchObject({ kind: 'down', restarting: true });
    expect(r.events[r.events.length - 1]).toMatchObject({ kind: 'ready', restarted: true });
    expect(r.processes).toHaveLength(2);
    expect(r.current().recipe.env['SKYNET_GESTURE_TOKEN']).not.toBe(firstToken);
    expect(r.daemon.state()).toMatchObject({ phase: 'ready', restarts: 1 });
  });

  it('is left stopped after too many deaths in a minute, with a sentence', async () => {
    const r = await rig();
    await r.daemon.start();
    for (let death = 1; death <= DAEMON_MAX_RESTARTS; death++) {
      r.server.drop();
      r.current().die(1);
      await until(() => r.processes.length === death + 1 && r.daemon.state().phase === 'ready', 8000);
    }
    r.current().complain('[gesture-daemon] the camera went away');
    r.server.drop();
    r.current().die(1);
    await until(() => r.daemon.state().phase === 'failed');
    expect(r.processes).toHaveLength(DAEMON_MAX_RESTARTS + 1);
    const failed = r.events[r.events.length - 1]!;
    expect(failed.kind).toBe('failed');
    expect(failed.kind === 'failed' ? failed.say : '').toMatch(/stopped 4 times in 60 seconds and was left stopped/);
    expect(failed.kind === 'failed' ? failed.say : '').toContain('the camera went away');
    expect(r.events.filter((event) => event.kind === 'down').map((event) => (event.kind === 'down' ? event.restarting : null))).toEqual([true, true, true, false]);
  }, 20_000);

  it('a restart that can no longer start counts too, so it is not started for ever', async () => {
    const r = await rig({}, false);
    const starting = r.daemon.start();
    r.ready();
    await starting;
    r.server.drop();
    r.current().die(1);
    // Every later launch exits at once.
    for (let attempt = 2; attempt <= DAEMON_MAX_RESTARTS + 1; attempt++) {
      await until(() => r.processes.length === attempt, 8000);
      r.current().die(2);
    }
    await until(() => r.daemon.state().phase === 'failed', 8000);
    expect(r.processes).toHaveLength(DAEMON_MAX_RESTARTS + 1);
  }, 20_000);
});

describe('stopping', () => {
  it('closes the socket and its stdin, and it leaves by itself', async () => {
    const r = await rig();
    await r.daemon.start();
    const p = r.current();
    await r.daemon.stop();
    expect(p.stdinClosed).toBe(true);
    expect(p.killed).toBe(false);
    expect(p.exited).toBe(true);
    expect(r.daemon.state()).toMatchObject({ phase: 'stopped', hello: null, status: null });
    await until(() => !r.server.connected());
    // Stopped on purpose: no `down`, no restart.
    expect(r.events.some((event) => event.kind === 'down')).toBe(false);
    await new Promise((done) => setTimeout(done, 300));
    expect(r.processes).toHaveLength(1);
  });

  it('kills a daemon that does not leave within the grace', async () => {
    const r = await rig({ stopGraceMs: 40 });
    await r.daemon.start();
    const p = r.current();
    p.obedient = false;
    await r.daemon.stop();
    expect(p.stdinClosed).toBe(true);
    expect(p.killed).toBe(true);
  });

  it('a stop while it is starting ends the start', async () => {
    const r = await rig({}, false);
    const starting = r.daemon.start();
    await r.daemon.stop();
    expect((await starting).ok).toBe(false);
    expect(r.current().stdinClosed).toBe(true);
    expect(r.daemon.state().phase).toBe('stopped');
  });
});

// ── a real child process ─────────────────────────────────────────────────────────────────────────

describe('the real process wrapper, on a stand-in child', () => {
  const child = (script: string): DaemonProcess =>
    spawnDaemon({ command: process.execPath, args: ['-e', script], cwd: process.cwd(), env: { ...process.env, SKYNET_GESTURE_TOKEN: 'feedfacefeedfacefeedfacefeedface' } });

  it('reads whole lines from stdout and stderr, hands the token over in the environment, and the child exits when its stdin closes', async () => {
    const p = child(`
      process.stderr.write('[stand-in] starting\\n');
      process.stdout.write(JSON.stringify({ ready: true, port: 7421, watch_port: null, token_seen: process.env.SKYNET_GESTURE_TOKEN }) + '\\n');
      process.stdin.resume();
      process.stdin.on('end', () => process.exit(0));
    `);
    const out: string[] = [];
    const err: string[] = [];
    let exit: number | null | undefined;
    p.onStdoutLine((line) => out.push(line));
    p.onStderrLine((line) => err.push(line));
    p.onExit((code) => { exit = code; });
    await until(() => out.length === 1 && err.length === 1, 8000);
    expect(JSON.parse(out[0]!)).toMatchObject({ ready: true, port: 7421, token_seen: 'feedfacefeedfacefeedfacefeedface' });
    expect(parseReadyLine(out[0]!)).toMatchObject({ port: 7421, watchPort: null });
    expect(err).toEqual(['[stand-in] starting']);
    expect(exit).toBeUndefined();
    p.closeStdin();
    await until(() => exit !== undefined, 8000);
    expect(exit).toBe(0);
  }, 20_000);

  it('kill ends a child that ignores its stdin', async () => {
    const p = child(`process.stdin.resume(); setInterval(() => {}, 1000);`);
    let exited = false;
    p.onExit(() => { exited = true; });
    await new Promise((done) => setTimeout(done, 300));
    p.closeStdin();
    await new Promise((done) => setTimeout(done, 200));
    expect(exited).toBe(false);
    p.kill();
    await until(() => exited, 8000);
  }, 20_000);

  it('a command that does not exist is an exit with a reason, never a throw', async () => {
    const p = spawnDaemon({ command: 'X:/nowhere/venv/Scripts/python.exe', args: [], cwd: process.cwd(), env: {} });
    let detail: string | undefined;
    p.onExit((_code, why) => { detail = why; });
    await until(() => detail !== undefined, 8000);
    expect(detail).toMatch(/ENOENT/);
  });
});
