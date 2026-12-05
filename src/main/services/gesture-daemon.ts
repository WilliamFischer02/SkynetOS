import { spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DaemonCalibration,
  DaemonCheck,
  DaemonHello,
  DaemonRequest,
  DaemonStatus,
  HandFrame
} from '@shared/hand-frame.js';
import { checkRefusal, inspectDaemonMessage } from '@shared/hand-frame-parse.js';

/**
 * The main-side owner of the gesture daemon (docs/13-GESTURE.md § Contract A).
 *
 * The daemon (gesture-daemon/, Python) owns the depth camera and the watch's socket. This file
 * starts it, gives it a token, connects to its loopback WebSocket, believes nothing it says until
 * the sanitiser (`inspectDaemonMessage`, hand-frame-parse.ts) has checked it, and stops it. It
 * decides nothing about hands: every frame is handed on, with the moment it arrived, to whoever
 * asked (services/gesture-os.ts), and the hands the sanitiser dropped on the way are counted.
 *
 * WHAT IT WILL NOT DO
 *
 *   install anything      a missing environment is REPORTED in words ("Run: npm run gesture:install")
 *                         and never made from here, exactly as the speech server's is (docs/07).
 *   put the token on a    it is 16 random bytes, made here at each launch, handed over in the
 *   command line or disk  environment (SKYNET_GESTURE_TOKEN) and nowhere else. The socket's URL
 *                         carries it, so the URL is never logged either.
 *   send input            the requests are the closed set in hand-frame.ts (`DaemonRequest`): ping,
 *                         check, mode, haptic, watch, calibration. `send` takes that type and nothing else.
 *   outlive SkynetOS      the daemon exits when its stdin closes (measured: 39 ms). It is a direct
 *                         child with a stdin pipe, so it goes when main goes, however main goes.
 *
 * THE WEBSOCKET CLIENT is the runtime's own: Node's global `WebSocket` (undici), which Electron 44's
 * main process has (measured 2026-11-29, Electron 44.3.0, Node 24.20.0: `typeof WebSocket` is
 * 'function' in main). The daemon refuses any upgrade that carries an `Origin` header, and that
 * client sends none (same measurement: the upgrade's headers were host, connection, upgrade,
 * sec-websocket-key, sec-websocket-version, sec-websocket-extensions, accept, accept-language,
 * sec-fetch-mode, user-agent, pragma, cache-control, accept-encoding). No npm dependency.
 *
 * WHEN IT DIES. A launch that never becomes ready is not retried: it failed for a reason (no
 * camera driver, a port in use), the reason is in its last stderr lines, and those lines are the
 * sentence. A daemon that WAS ready and then went is started again, at most MAX_RESTARTS times in
 * RESTART_WINDOW_MS, and every listener hears `down` before anything else happens, because the
 * first thing its death means is "let go of the mouse" (S1).
 *
 * Imports nothing from Electron: main passes the paths, and the tests and the measurement script
 * run this same file under plain Node.
 */

/* ────────────────────────── the sentences ────────────────────────── */

export const SAY_NOT_INSTALLED = 'The gesture environment is not installed. Run: npm run gesture:install';
export const SAY_NOT_SHIPPED =
  'This build of SkynetOS does not include the gesture daemon yet, so gesture control cannot start here. Run SkynetOS from the repo to use it.';
export const sayDaemonFolderMissing = (dir: string): string => `The gesture daemon's folder is missing: ${dir}`;
export const SAY_NO_HOME = 'SkynetOS could not work out where the gesture environment lives. Set gesture.daemon.home in settings.json.';

/**
 * Which of the daemon's three ways of not being there a sentence is (`GestureOsFault`,
 * gesture-os-status.ts): the environment is not installed; the daemon's own folder is not beside
 * the program; or it was launched and did not become (or stay) ready.
 */
export function daemonFailureCode(say: string): 'not-installed' | 'not-shipped' | 'not-starting' {
  if (say === SAY_NOT_INSTALLED || say === SAY_NO_HOME) return 'not-installed';
  if (say === SAY_NOT_SHIPPED || say.startsWith(sayDaemonFolderMissing(''))) return 'not-shipped';
  return 'not-starting';
}

/* ────────────────────────── the two things it talks to ────────────────────────── */

/** How the daemon is started. Pure, so a test reads exactly what the app would run. */
export interface DaemonRecipe {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

/** The daemon process as this file needs it; a fake in tests. */
export interface DaemonProcess {
  /** Close its stdin: the daemon's order to exit. */
  closeStdin(): void;
  kill(): void;
  onStdoutLine(cb: (line: string) => void): void;
  onStderrLine(cb: (line: string) => void): void;
  /** `detail` is why it could not be started, when that is why. */
  onExit(cb: (code: number | null, detail: string) => void): void;
}

/** The socket as this file needs it; a fake in tests. */
export interface DaemonSocket {
  send(text: string): void;
  close(): void;
  onMessage(cb: (data: unknown) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
  onError(cb: (message: string) => void): void;
}

function lines(stream: NodeJS.ReadableStream, each: (line: string) => void): void {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      each(buffer.slice(0, nl).replace(/\r$/, ''));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
    }
    // A line with no end is not a line; and a megabyte of it is not kept waiting for one.
    if (buffer.length > 65_536) buffer = '';
  });
}

/** The real process: a direct child with three pipes. Exported so a test can run it on a stand-in. */
export function spawnDaemon(recipe: DaemonRecipe): DaemonProcess {
  const proc = spawn(recipe.command, recipe.args, {
    cwd: recipe.cwd,
    env: recipe.env as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  let exitCb: (code: number | null, detail: string) => void = () => {};
  let outCb: (line: string) => void = () => {};
  let errCb: (line: string) => void = () => {};
  let exited = false;
  const exit = (code: number | null, detail: string): void => {
    if (exited) return;
    exited = true;
    exitCb(code, detail);
  };
  lines(proc.stdout, (line) => outCb(line));
  lines(proc.stderr, (line) => errCb(line));
  // Writing to a daemon that has just gone raises EPIPE here; the exit event is what matters.
  proc.stdin.on('error', () => {});
  proc.on('error', (err) => exit(null, err.message));
  proc.on('exit', (code, signal) => exit(code, signal ? `signal ${signal}` : ''));
  return {
    closeStdin: () => { if (!proc.stdin.destroyed) proc.stdin.end(); },
    kill: () => { proc.stdin.destroy(); proc.kill(); },
    onStdoutLine: (cb) => { outCb = cb; },
    onStderrLine: (cb) => { errCb = cb; },
    onExit: (cb) => { exitCb = cb; }
  };
}

/** The part of the WHATWG WebSocket this file uses. Node's global one has it; so does a browser's. */
interface PlatformSocket {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown; code?: number; reason?: string; message?: string }) => void): void;
}

/** True when this runtime has a WebSocket client of its own. Electron 44's main does (see the header). */
export function hasNativeWebSocket(): boolean {
  return typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function';
}

function openNativeSocket(url: string): DaemonSocket {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => PlatformSocket }).WebSocket;
  if (typeof Ctor !== 'function') throw new Error('this runtime has no WebSocket client');
  const ws = new Ctor(url);
  return {
    send: (text) => ws.send(text),
    close: () => { try { ws.close(); } catch { /* already closed */ } },
    onMessage: (cb) => ws.addEventListener('message', (event) => cb(event.data)),
    onClose: (cb) => ws.addEventListener('close', (event) => cb(typeof event.code === 'number' ? event.code : 0, typeof event.reason === 'string' ? event.reason : '')),
    onError: (cb) => ws.addEventListener('error', (event) => cb(typeof event.message === 'string' ? event.message : ''))
  };
}

/* ────────────────────────── the owner ────────────────────────── */

export type DaemonPhase = 'stopped' | 'starting' | 'connecting' | 'ready' | 'restarting' | 'failed';

export interface DaemonCounters {
  /** Every message the socket delivered. */
  messages: number;
  /** Of those, `frame` messages that passed the sanitiser. */
  frames: number;
  /** Messages the sanitiser refused (or that were not text). */
  parseFailures: number;
  /** Frames whose `seq` did not follow the one before: dropped on the way, or a daemon that restarted. */
  seqGaps: number;
  /**
   * Hands that were in a frame the sanitiser KEPT and are not in the frame that was handed on:
   * malformed, or two under one id (`inspectDaemonMessage`, hand-frame-parse.ts). Since this daemon
   * was launched. The daemon's own count of hands it left out before sending is
   * `status.hands_omitted_total`; the two are different hands and are shown side by side.
   */
  handsDropped: number;
}

export interface DaemonState {
  phase: DaemonPhase;
  /** The daemon as it last described itself; null whenever it is not ready. */
  hello: DaemonHello | null;
  /** The last one-second status; null before the first, and whenever it is not ready. */
  status: DaemonStatus | null;
  port: number | null;
  /** Null when the daemon is not listening for a watch: camera only (S11). */
  watchPort: number | null;
  /** The daemon's own version, from its ready line. */
  version: string | null;
  /** How many times it has been started again after dying. */
  restarts: number;
  /** One sentence when it is `failed`: why, with the last of its stderr. */
  say: string | null;
  /**
   * Why the answer to the last systems check was refused by the sanitiser (`checkRefusal`); null
   * when it was not, or when no check has been answered. A refused answer ends the wait at once.
   */
  checkRefused: string | null;
  /** The last lines it wrote to stderr, newest last. */
  stderrTail: string[];
  counters: DaemonCounters;
}

export type DaemonEvent =
  /** It said hello. `restarted` when this is not the first time since `start()`. */
  | { kind: 'ready'; hello: DaemonHello; restarted: boolean }
  /** It WAS ready and is gone. Heard before anything else is done about it. */
  | { kind: 'down'; why: string; restarting: boolean }
  /** It is not coming back by itself: the sentence says why. */
  | { kind: 'failed'; say: string }
  | { kind: 'status'; status: DaemonStatus }
  /** A LATER hello, on a connection that already had one: the device or the model changed. */
  | { kind: 'hello'; hello: DaemonHello };

export type DaemonStartResult = { ok: true; hello: DaemonHello } | { ok: false; say: string };

export interface GestureDaemon {
  /** Start it and wait until it has said hello, or until it is known that it will not. Never throws. */
  start(): Promise<DaemonStartResult>;
  /** Close the socket and its stdin, wait for it to go, kill it if it will not. */
  stop(): Promise<void>;
  state(): DaemonState;
  /**
   * Ask for systems-check lines 1 to 8. Null when it is not ready, does not answer in time, or
   * answers with something the sanitiser refuses (then at once, and `state().checkRefused` says why).
   */
  check(timeoutMs?: number): Promise<DaemonCheck | null>;
  /**
   * A tick on the wrist. False when it could not be sent. Ignored by the daemon without a watch.
   * `strength` is 1..255 (`gesture.watch.hapticStrength`); null or absent sends none, and the
   * pattern's own default is used. It is left OUT of the message then, never sent as null.
   */
  haptic(pattern: 'tick' | 'double' | 'long', strength?: number | null): boolean;
  /** 'idle' stops the landmark model; frames keep coming (30 a second), without hands. */
  mode(mode: 'active' | 'idle'): boolean;
  /** How the watch is worn (`gesture.watch.wrist`, `.buttons`). Said on connect and on a change. */
  watch(wrist: 'left' | 'right', buttons: 'body' | 'hand'): boolean;
  /** The calibration, or null to go back to the camera frame. */
  pushCalibration(calibration: DaemonCalibration | null): boolean;
  /** Every frame that passed the sanitiser, with `perfNow()` at the moment its message arrived. */
  onFrame(cb: (frame: HandFrame, receivedAt: number) => void): () => void;
  onEvent(cb: (event: DaemonEvent) => void): () => void;
}

export interface GestureDaemonOptions {
  /** The gesture home: `<home>/venv` is the environment (packages/shared/gesture-os-settings.ts). */
  home: string;
  /** The folder that holds the `gesture_daemon` package: the working directory it is run from. */
  daemonDir: string;
  /** An installed build, where `gesture-daemon/` is not shipped yet: the sentence says so. */
  packaged?: boolean;
  port?: number;
  /** 0 to not listen for a watch at all. */
  watchPort?: number;
  source?: 'orbbec' | 'synthetic';
  /** Omitted: the daemon's own `auto`. */
  perception?: 'auto' | 'mediapipe' | 'litert' | null;
  /** The pairing key from userData/gesture-watch.json, 32 hex digits; null is camera only. */
  watchKey?: string | null;
  /** The environment the daemon inherits. Default `process.env`. */
  env?: Record<string, string | undefined>;
  readyTimeoutMs?: number;
  helloTimeoutMs?: number;
  stopGraceMs?: number;

  spawnProcess?: (recipe: DaemonRecipe) => DaemonProcess;
  openSocket?: (url: string) => DaemonSocket;
  exists?: (path: string) => boolean;
  /** 32 lowercase hex characters. */
  makeToken?: () => string;
  now?: () => number;
  perfNow?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: (line: string) => void;
}

/** How long a launch may take to print its ready line. Loading a landmark model is inside this. */
export const DAEMON_READY_TIMEOUT_MS = 20_000;
/** How long the socket may take to deliver `hello` once it is opened. */
export const DAEMON_HELLO_TIMEOUT_MS = 5_000;
/** How long the daemon is given to leave after its stdin closes (measured: 39 ms) before it is killed. */
export const DAEMON_STOP_GRACE_MS = 1_500;
/** The systems check measures stream rates for a full second; this is that, and room. */
export const DAEMON_CHECK_TIMEOUT_MS = 8_000;
/** More deaths than this inside the window, and it is left stopped. */
export const DAEMON_MAX_RESTARTS = 3;
export const DAEMON_RESTART_WINDOW_MS = 60_000;
/** Waits before each restart. A daemon that died of something momentary gets a moment. */
export const DAEMON_RESTART_DELAYS_MS: readonly number[] = [250, 1000, 2000];
/** This many of its last stderr lines are kept for the sentence. */
export const DAEMON_STDERR_LINES = 12;

const TOKEN = /^[0-9a-f]{32}$/;
const PROOF = /^[0-9a-f]{64}$/;

/**
 * What the daemon's hello must carry as `proof` (hand-frame.ts; gesture_daemon/frames.py
 * `peer_proof`): lower-case hex of HMAC-SHA256 keyed with the token's 32 hex characters AS THEY
 * STAND (ASCII, not decoded), over the nonce's 32 hex characters as they stand.
 */
export function peerProof(token: string, nonce: string): string {
  return createHmac('sha256', token).update(nonce).digest('hex');
}

/**
 * Is this hello's proof the right one? Read from the raw message (the sanitiser builds a hello from
 * the fields it knows and need not carry this one), and compared in constant time.
 *
 * WHAT IT IS NOT: authentication of the peer. The token and the nonce travel together in the URL of
 * the upgrade, so whoever answers on the port is handed both and can compute this. It says nothing
 * about WHO answered (an earlier version of this comment claimed it did; corrected after review,
 * 2026-11-30). It is a consistency check: it catches a hello that was not made for THIS connection's
 * token and nonce, which is a misrouted connection, a daemon from another launch, or a build that
 * does not speak this handshake.
 *
 * What protects the port is where main connects, not this: `launch` connects only to the port its
 * own child process printed on its ready line, and a daemon that cannot bind that port exits before
 * it prints one (docs/07 § Gesture control of the desktop, S8).
 */
export function helloProves(raw: unknown, token: string, nonce: string): boolean {
  try {
    const value = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
    if (typeof value !== 'object' || value === null) return false;
    const proof = (value as Record<string, unknown>)['proof'];
    if (typeof proof !== 'string' || !PROOF.test(proof)) return false;
    const want = Buffer.from(peerProof(token, nonce), 'utf8');
    const got = Buffer.from(proof, 'utf8');
    return want.length === got.length && timingSafeEqual(want, got);
  } catch {
    return false;
  }
}

/** Where the environment's interpreter is, under a gesture home. */
export function daemonPython(home: string, platform: string = process.platform): string {
  return platform === 'win32' ? join(home, 'venv', 'Scripts', 'python.exe') : join(home, 'venv', 'bin', 'python');
}

/**
 * Why the daemon cannot even be launched, or null when it can. Checked before anything is spawned,
 * so the answer is a sentence and never a crash or an ENOENT.
 */
export function daemonPrecheck(
  options: { home: string; daemonDir: string; packaged?: boolean },
  exists: (path: string) => boolean = existsSync
): string | null {
  if (!exists(join(options.daemonDir, 'gesture_daemon', '__main__.py'))) {
    return options.packaged ? SAY_NOT_SHIPPED : sayDaemonFolderMissing(options.daemonDir);
  }
  if (!options.home) return SAY_NO_HOME;
  if (!exists(daemonPython(options.home))) return SAY_NOT_INSTALLED;
  return null;
}

/** The exact command, working directory and environment. The token is in the environment only. */
export function daemonRecipe(options: GestureDaemonOptions, token: string): DaemonRecipe {
  const args = ['-m', 'gesture_daemon', 'run', '--port', String(options.port ?? 7421), '--watch-port', String(options.watchPort ?? 7422), '--source', options.source ?? 'orbbec'];
  if (options.perception) args.push('--perception', options.perception);
  const env: Record<string, string | undefined> = { ...(options.env ?? process.env) };
  env['SKYNET_GESTURE_TOKEN'] = token;
  // The home main resolved is the home the daemon uses: one answer to "where are the weights".
  env['SKYNET_GESTURE_HOME'] = options.home;
  env['PYTHONUNBUFFERED'] = '1';
  // A key left in the parent's environment is not the pairing: only the one main read counts.
  delete env['SKYNET_GESTURE_WATCH_KEY'];
  if (options.watchKey && TOKEN.test(options.watchKey)) env['SKYNET_GESTURE_WATCH_KEY'] = options.watchKey;
  return { command: daemonPython(options.home), args, cwd: options.daemonDir, env };
}

/** The one line the daemon prints on stdout: `{"ready":true,"port":7421,"watch_port":7422}`. */
export function parseReadyLine(line: string): { port: number; watchPort: number | null; version: string | null } | null {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const port = o['port'];
  const watch = o['watch_port'];
  if (o['ready'] !== true || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!(watch === null || watch === undefined || (typeof watch === 'number' && Number.isInteger(watch) && watch >= 0 && watch <= 65535))) return null;
  return {
    port,
    watchPort: typeof watch === 'number' && watch > 0 ? watch : null,
    version: typeof o['daemon'] === 'string' ? o['daemon'].slice(0, 40) : null
  };
}

const freshCounters = (): DaemonCounters => ({ messages: 0, frames: 0, parseFailures: 0, seqGaps: 0, handsDropped: 0 });

export function createGestureDaemon(options: GestureDaemonOptions): GestureDaemon {
  const spawnProcess = options.spawnProcess ?? spawnDaemon;
  const openSocket = options.openSocket ?? openNativeSocket;
  const exists = options.exists ?? existsSync;
  const makeToken = options.makeToken ?? ((): string => randomBytes(16).toString('hex'));
  const now = options.now ?? Date.now;
  const perfNow = options.perfNow ?? ((): number => performance.now());
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown): void => clearTimeout(handle as NodeJS.Timeout));
  const log = options.log ?? ((line: string): void => console.warn(`[gesture-daemon] ${line}`));
  const readyTimeoutMs = options.readyTimeoutMs ?? DAEMON_READY_TIMEOUT_MS;
  const helloTimeoutMs = options.helloTimeoutMs ?? DAEMON_HELLO_TIMEOUT_MS;
  const stopGraceMs = options.stopGraceMs ?? DAEMON_STOP_GRACE_MS;

  let phase: DaemonPhase = 'stopped';
  /** Counts launches and losses. Anything a process or a socket says under an old number is ignored. */
  let generation = 0;
  let wanted = false;
  /** This `start()` has seen a hello at least once: from then on a death is a restart, not a failure. */
  let everReady = false;
  let proc: DaemonProcess | null = null;
  let socket: DaemonSocket | null = null;
  let hello: DaemonHello | null = null;
  let status: DaemonStatus | null = null;
  let port: number | null = null;
  let watchPort: number | null = null;
  let version: string | null = null;
  let restarts = 0;
  let say: string | null = null;
  let checkRefused: string | null = null;
  let stderrTail: string[] = [];
  let counters = freshCounters();
  let lastSeq: number | null = null;
  let deaths: number[] = [];
  let attemptTimers: unknown[] = [];
  let restartTimer: unknown = null;
  let startWaiters: ((result: DaemonStartResult) => void)[] = [];
  let pendingCheck: { promise: Promise<DaemonCheck | null>; resolve: (check: DaemonCheck | null) => void; timer: unknown } | null = null;
  /** Processes that have been told to go: what to do when each one has. */
  const leaving = new Map<DaemonProcess, () => void>();
  const frameListeners = new Set<(frame: HandFrame, receivedAt: number) => void>();
  const eventListeners = new Set<(event: DaemonEvent) => void>();

  const emit = (event: DaemonEvent): void => {
    for (const cb of eventListeners) {
      try { cb(event); } catch (err) { log(`an event listener threw: ${(err as Error).message}`); }
    }
  };

  const answerStart = (result: DaemonStartResult): void => {
    const waiters = startWaiters;
    startWaiters = [];
    for (const resolve of waiters) resolve(result);
  };

  const answerCheck = (check: DaemonCheck | null): void => {
    if (!pendingCheck) return;
    const pending = pendingCheck;
    pendingCheck = null;
    clearTimer(pending.timer);
    pending.resolve(check);
  };

  const clearAttemptTimers = (): void => {
    for (const timer of attemptTimers) clearTimer(timer);
    attemptTimers = [];
  };

  /** Tell a process to go: stdin closed, and killed if it has not gone after the grace. */
  const retire = (p: DaemonProcess, done?: () => void): void => {
    const timer = setTimer(() => {
      if (!leaving.has(p)) return;
      leaving.delete(p);
      log('the daemon did not exit when its stdin closed; killing it');
      p.kill();
      done?.();
    }, stopGraceMs);
    leaving.set(p, () => {
      clearTimer(timer);
      done?.();
    });
    p.closeStdin();
  };

  const tail = (): string => {
    const last = stderrTail.filter((line) => line.trim()).slice(-3).map((line) => line.trim().slice(0, 200));
    return last.length ? ` Its last words: ${last.join(' | ')}` : '';
  };

  /**
   * The current daemon is gone or useless: `why` finishes the sentence "The gesture daemon ...".
   * Listeners hear `down` FIRST when it had been ready, before the process is even told to leave.
   */
  const lost = (mine: number, why: string): void => {
    if (mine !== generation) return;
    generation += 1;
    const wasReady = phase === 'ready';
    // Every loss after the first hello counts, a restart that never became ready included:
    // otherwise a daemon that can no longer start would be started again for ever.
    if (everReady) {
      deaths = deaths.filter((at) => now() - at < DAEMON_RESTART_WINDOW_MS);
      deaths.push(now());
    }
    const restarting = wanted && everReady && deaths.length <= DAEMON_MAX_RESTARTS;
    if (wasReady) emit({ kind: 'down', why, restarting });

    clearAttemptTimers();
    const oldSocket = socket;
    const oldProc = proc;
    socket = null;
    proc = null;
    hello = null;
    status = null;
    lastSeq = null;
    answerCheck(null);
    try { oldSocket?.close(); } catch { /* it is going anyway */ }
    if (oldProc) retire(oldProc);
    if (!wanted) {
      phase = 'stopped';
      return;
    }
    if (!everReady) {
      phase = 'failed';
      say = `The gesture daemon did not start: ${why}.${tail()}`;
      log(say);
      emit({ kind: 'failed', say });
      answerStart({ ok: false, say });
      return;
    }
    if (!restarting) {
      phase = 'failed';
      say = `The gesture daemon stopped ${deaths.length} times in ${Math.round(DAEMON_RESTART_WINDOW_MS / 1000)} seconds and was left stopped: ${why}.${tail()}`;
      log(say);
      emit({ kind: 'failed', say });
      return;
    }
    phase = 'restarting';
    restarts += 1;
    const delay = DAEMON_RESTART_DELAYS_MS[Math.min(deaths.length, DAEMON_RESTART_DELAYS_MS.length) - 1] ?? 250;
    log(`the daemon is gone (${why}); starting it again in ${delay} ms`);
    restartTimer = setTimer(() => {
      restartTimer = null;
      if (wanted && phase === 'restarting') launch();
    }, delay);
  };

  const onMessage = (mine: number, data: unknown, state: { gotHello: boolean; helloTimer: unknown; token: string; nonce: string }): void => {
    if (mine !== generation) return;
    const receivedAt = perfNow();
    counters.messages += 1;
    // The sanitiser's own account comes with the message: what it believed, and how many hands it could not.
    const inspected = typeof data === 'string' ? inspectDaemonMessage(data) : null;
    const message = inspected ? inspected.message : null;
    if (!message) {
      counters.parseFailures += 1;
      // A refused answer to a check is still an answer: the wait ends now, and says why, rather
      // than running out and calling a daemon that spoke a silent one (2026-12-04).
      const refused = pendingCheck ? checkRefusal(data) : null;
      if (refused) {
        checkRefused = refused;
        log(`the sanitiser refused the answer to the systems check: ${refused}`);
        answerCheck(null);
      }
      return;
    }
    if (!state.gotHello) {
      if (message.type !== 'hello') {
        lost(mine, 'its first message was not a hello');
        return;
      }
      // The hello must have been made for THIS connection's token and nonce. A consistency check, not
      // proof of who answered: both travel in the URL, so whoever answers can compute it (`helloProves`).
      if (!helloProves(data, state.token, state.nonce)) {
        lost(mine, "its hello did not answer this connection's nonce (no valid proof in it): a misrouted connection, or a daemon from another launch");
        return;
      }
      state.gotHello = true;
      clearTimer(state.helloTimer);
      hello = message;
      phase = 'ready';
      say = null;
      const restarted = everReady;
      everReady = true;
      emit({ kind: 'ready', hello: message, restarted });
      answerStart({ ok: true, hello: message });
      return;
    }
    switch (message.type) {
      case 'frame':
        counters.frames += 1;
        // A hand dropped from a frame that was kept: the frame still goes on, and the loss is counted.
        counters.handsDropped += inspected ? inspected.droppedHands : 0;
        if (lastSeq !== null && message.seq !== lastSeq + 1) counters.seqGaps += 1;
        lastSeq = message.seq;
        for (const cb of frameListeners) {
          try { cb(message, receivedAt); } catch (err) { log(`a frame listener threw: ${(err as Error).message}`); }
        }
        break;
      case 'status':
        status = message;
        emit({ kind: 'status', status: message });
        break;
      case 'check':
        answerCheck(message);
        break;
      case 'hello':
        // Said again when what it describes changed: a camera that came onto the bus, or left it.
        hello = message;
        emit({ kind: 'hello', hello: message });
        break;
      case 'pong':
        break;
    }
  };

  const connect = (mine: number, token: string, toPort: number): void => {
    phase = 'connecting';
    let ws: DaemonSocket;
    // Fresh for every connection: the daemon answers it in `hello.proof` (a consistency check; see `helloProves`).
    const nonce = makeToken();
    try {
      // The token is in this URL: it is never logged.
      ws = openSocket(`ws://127.0.0.1:${toPort}/v1?token=${token}&nonce=${nonce}`);
    } catch (err) {
      lost(mine, `its socket could not be opened (${(err as Error).message})`);
      return;
    }
    socket = ws;
    let socketError = '';
    const state = { gotHello: false, helloTimer: null as unknown, token, nonce };
    state.helloTimer = setTimer(() => {
      if (!state.gotHello) lost(mine, `it did not say hello within ${Math.round(helloTimeoutMs / 1000)} seconds of opening its socket`);
    }, helloTimeoutMs);
    attemptTimers.push(state.helloTimer);
    ws.onMessage((data) => onMessage(mine, data, state));
    ws.onError((message) => { socketError = message; });
    ws.onClose((code, reason) => {
      const detail = [code ? `code ${code}` : '', reason, socketError].filter(Boolean).join(', ');
      lost(mine, state.gotHello ? `its socket closed${detail ? ` (${detail})` : ''}` : `its socket refused the connection${detail ? ` (${detail})` : ''}`);
    });
  };

  const launch = (): void => {
    generation += 1;
    const mine = generation;
    clearAttemptTimers();
    stderrTail = [];
    counters = freshCounters();
    lastSeq = null;
    phase = 'starting';
    say = null;

    const problem = daemonPrecheck(options, exists);
    if (problem) {
      generation += 1;
      phase = 'failed';
      say = problem;
      emit({ kind: 'failed', say: problem });
      answerStart({ ok: false, say: problem });
      return;
    }
    if (!hasNativeWebSocket() && !options.openSocket) {
      lost(mine, 'this runtime has no WebSocket client');
      return;
    }

    const token = makeToken();
    let p: DaemonProcess;
    try {
      p = spawnProcess(daemonRecipe(options, token));
    } catch (err) {
      lost(mine, `it could not be launched (${(err as Error).message})`);
      return;
    }
    proc = p;
    let gotReady = false;
    const readyTimer = setTimer(() => {
      if (!gotReady) lost(mine, `it printed no ready line within ${Math.round(readyTimeoutMs / 1000)} seconds`);
    }, readyTimeoutMs);
    attemptTimers.push(readyTimer);
    p.onStderrLine((line) => {
      if (mine !== generation) return;
      stderrTail.push(line);
      if (stderrTail.length > DAEMON_STDERR_LINES) stderrTail = stderrTail.slice(-DAEMON_STDERR_LINES);
    });
    p.onStdoutLine((line) => {
      if (mine !== generation || !line.trim()) return;
      // Exactly one line is expected. A second is not an order and not a fault: it is noted.
      if (gotReady) {
        log(`unexpected stdout after the ready line: ${line.slice(0, 120)}`);
        return;
      }
      const ready = parseReadyLine(line);
      if (!ready) {
        lost(mine, 'its first line was not the ready line');
        return;
      }
      gotReady = true;
      clearTimer(readyTimer);
      port = ready.port;
      watchPort = ready.watchPort;
      version = ready.version;
      connect(mine, token, ready.port);
    });
    p.onExit((code, detail) => {
      const gone = leaving.get(p);
      if (gone) {
        leaving.delete(p);
        gone();
      }
      if (proc === p) proc = null;
      lost(mine, `it exited${code === null ? '' : ` with code ${code}`}${detail ? ` (${detail})` : ''}${gotReady ? '' : ' before it was ready'}`);
    });
  };

  const send = (request: DaemonRequest): boolean => {
    if (phase !== 'ready' || !socket) return false;
    try {
      socket.send(JSON.stringify(request));
      return true;
    } catch (err) {
      log(`could not send ${request.type}: ${(err as Error).message}`);
      return false;
    }
  };

  return {
    start() {
      if (phase === 'ready' && hello) return Promise.resolve({ ok: true, hello });
      const waiting = new Promise<DaemonStartResult>((resolve) => { startWaiters.push(resolve); });
      if (phase === 'starting' || phase === 'connecting' || phase === 'restarting') return waiting;
      wanted = true;
      everReady = false;
      restarts = 0;
      deaths = [];
      launch();
      return waiting;
    },

    stop() {
      wanted = false;
      generation += 1;
      clearAttemptTimers();
      if (restartTimer !== null) {
        clearTimer(restartTimer);
        restartTimer = null;
      }
      answerCheck(null);
      answerStart({ ok: false, say: 'Gesture control was switched off while the daemon was starting.' });
      const oldSocket = socket;
      const oldProc = proc;
      socket = null;
      proc = null;
      hello = null;
      status = null;
      lastSeq = null;
      phase = 'stopped';
      say = null;
      try { oldSocket?.close(); } catch { /* it is going anyway */ }
      if (!oldProc) return Promise.resolve();
      return new Promise<void>((resolve) => retire(oldProc, resolve));
    },

    state: () => ({
      phase,
      hello,
      status,
      port,
      watchPort,
      version,
      restarts,
      say,
      checkRefused,
      stderrTail: [...stderrTail],
      counters: { ...counters }
    }),

    check(timeoutMs = DAEMON_CHECK_TIMEOUT_MS) {
      if (pendingCheck) return pendingCheck.promise;
      // A new question: a refusal of the last answer says nothing about this one.
      checkRefused = null;
      if (!send({ type: 'check' })) return Promise.resolve(null);
      let resolve: (check: DaemonCheck | null) => void = () => {};
      const promise = new Promise<DaemonCheck | null>((r) => { resolve = r; });
      const timer = setTimer(() => answerCheck(null), timeoutMs);
      pendingCheck = { promise, resolve, timer };
      return promise;
    },

    haptic: (pattern, strength) =>
      send(
        typeof strength === 'number' && Number.isFinite(strength)
          ? { type: 'haptic', pattern, strength: Math.min(255, Math.max(1, Math.round(strength))) }
          : { type: 'haptic', pattern }
      ),
    mode: (mode) => send({ type: 'mode', mode }),
    watch: (wrist, buttons) => send({ type: 'watch', wrist, buttons }),
    pushCalibration: (calibration) => send({ type: 'calibration', calibration }),

    onFrame(cb) {
      frameListeners.add(cb);
      return () => frameListeners.delete(cb);
    },
    onEvent(cb) {
      eventListeners.add(cb);
      return () => eventListeners.delete(cb);
    }
  };
}

/* ────────────────────────── the watch's key ────────────────────────── */

/**
 * The pairing key out of `userData/gesture-watch.json` (watch/README.md: `{"version":1,"key":"<32
 * hex digits>", ...}`), or null: no file, no key, or not 32 hex digits. Null is camera only, which
 * is a valid mode and never an error (S11).
 */
export function watchKeyFrom(text: string | null): string | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== 'object' || value === null) return null;
    const key = (value as Record<string, unknown>)['key'];
    return typeof key === 'string' && TOKEN.test(key.toLowerCase()) ? key.toLowerCase() : null;
  } catch {
    return null;
  }
}
