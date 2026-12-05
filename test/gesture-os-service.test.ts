/**
 * Gesture control of the desktop, as one system in main (docs/13-GESTURE.md § Safety).
 *
 * The daemon, the machine and the injector are each tested alone. This file holds the rules that
 * need all three, in the service that joins them (src/main/services/gesture-os.ts): every start
 * ends paused (S2); every way out puts a `release` in front of the injector before it does anything
 * else (S1); the emergency stop latches and only a re-arm clears it, to paused (S3); the switch is
 * written by one function (S5); a confirmation window's rectangle reaches the machine and a press
 * on it is swallowed (S6).
 *
 * The machine is the REAL one (packages/shared/gesture-os.ts), stepped on the synthetic metric hand.
 * The daemon and the injector's owner are fakes that speak the real interfaces, and time is a fake
 * clock: nothing sleeps, nothing is spawned, and no input is injected anywhere.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: undefined, BrowserWindow: undefined, globalShortcut: undefined, screen: undefined }));
vi.mock('../src/main/services/confirm-window.js', () => ({ confirmBounds: () => [], nativeQuestionOpen: () => false, onNativeQuestion: () => () => {} }));
vi.mock('../src/main/services/home.js', () => ({ programRoot: () => 'X:/repo' }));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ gesture: {} }), setGestureOsEnabled: () => ({ ok: true }) }));

import type { CheckLine, DaemonCalibration, DaemonCheck, DaemonHello, DaemonStatus, FrameHand, FrameWatch, HandFrame } from '@shared/hand-frame.js';
import { POSES, blendPose, mulberry32, type HandPose } from '@shared/hand-synth.js';
import { METRIC_POSES, metricFrame, metricHand, type MetricHandOptions } from '@shared/hand-synth-metric.js';
import { createOsControl, type OsStepInput, type OsStepOutput, type PixelRect } from '@shared/gesture-os.js';
import { GESTURE_TICK_MS, INJECT_REPORT_STALE_MS, type GestureOsStatus } from '@shared/gesture-os-status.js';
import type { StoredDeskCalibration } from '@shared/gesture-os-check.js';
import { DEFAULT_STOP_KEY, gestureOsConfig } from '@shared/gesture-os-settings.js';
import { STOP_ALSO_SAY, carryOutGestureVoice, pauseIfArmed, type GestureVoiceApi } from '@shared/gesture-os-words.js';
import { DEFAULT_OS_CONFIG } from '@shared/gesture-os.js';
import { DEFAULT_SHOW_HAND, createShowHand } from '@shared/gesture-os-show-hand.js';
import type { DisplayRect, HeldState, InjectReport, OsCommand, ReleaseReason, VirtualDesktop } from '@shared/os-command.js';
import {
  SAY_NOT_INSTALLED,
  SAY_NOT_SHIPPED,
  createGestureDaemon,
  peerProof,
  type DaemonEvent,
  type DaemonProcess,
  type DaemonSocket,
  type DaemonStartResult,
  type DaemonState,
  type GestureDaemon
} from '../src/main/services/gesture-daemon.js';
import { REPORT_SILENCE_MS, createGestureInjector, type GestureInjector, type GestureInjectorOptions, type InjectorChild, type InjectorStatus } from '../src/main/services/gesture-inject.js';
import { WIRE_VERSION } from '../src/inject/wire.js';
import {
  HAND_EVENT_MS,
  OWED_AFTER_MS,
  PUBLISH_MIN_MS,
  SAY_ASKED_TOO_OFTEN,
  SAY_AUTOMATION,
  SAY_NO_HAND,
  SAY_REARM_HAND,
  SAY_REARM_NO_INJECTOR,
  SAY_SHOW_HAND,
  SHOW_HAND_ASK_WINDOW_MS,
  SHOW_HAND_WAIT_MS,
  SAY_CAMERA_MISSING,
  SAY_DAEMON_BACK,
  SAY_DAEMON_RESTARTING,
  SAY_DISPLAYS,
  SAY_ELEVATED,
  SAY_INDICATOR_GONE,
  SAY_NO_INDICATOR,
  SAY_OFF,
  SAY_STOPPED,
  HAND_CLICK_MS,
  SAY_AFTER_HAND_CLICK,
  SAY_CAMERA_GONE,
  SAY_CHECK_PAUSED,
  SAY_DAEMON_STOPPED,
  SAY_EMERGENCY_STOPPED,
  SAY_GESTURE_PRESS,
  SAY_IN_WORKBENCH,
  SAY_ARM_INSIDE,
  SAY_ARM_WORKBENCH,
  SAY_OUT_OF_WORKBENCH,
  WORKBENCH_ASK_LIVES_MS,
  WORKBENCH_OPEN_MS,
  WORKBENCH_OUT_MS,
  sayOutRefused,
  SAY_TURN_STOP_PAUSED,
  SAY_VOICE_PAUSED,
  agentSurfaceBounds,
  createGestureOs,
  elevatedFromGroups,
  sayOwed,
  sayStopKeyTaken,
  sayTestSource,
  withHandsLeftOut,
  type GestureOsDeps,
  type GestureOsService
} from '../src/main/services/gesture-os.js';

// ── the desk, the clock ──────────────────────────────────────────────────────────────────────────

const FRAME = 1000 / 60;
const T0 = 1_795_000_000_000;

const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const LEFT: DisplayRect = { x: -1920, y: 82, width: 1920, height: 1080, primary: false };
const PORTRAIT: DisplayRect = { x: -2640, y: 153, width: 720, height: 1280, primary: false };
const DESK: VirtualDesktop = { x: -2640, y: 0, width: 4560, height: 1433, displays: [PORTRAIT, LEFT, PRIMARY] };

const OPEN = POSES.openRelaxed;
const PINCH = METRIC_POSES.pinch;
const hand = (pose: HandPose): FrameHand => metricHand(pose, { at: [0, 0, 0] });
/** A watch that is streaming, as a frame carries it: a hundred samples a second arriving. */
const WATCH_ON: FrameWatch = { t_ns: 1_000_000, gyro: [0, 0, 0], quat: [0, 0, 0, 1], energy: 0.1, pinch_p: null, delay_ms: 12, rate_hz: 100, battery: 80 };

class Clock {
  /** The WALL clock, what `Date.now()` says. A time correction may step it: `stepWall`. */
  now = T0;
  /** `performance.now()`: it only ever goes forward, and timers run on it. */
  mono = 1000;
  /** What one step "costs": a frame's message is handed over as having arrived this long ago. */
  cost = 0.25;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private tickers: { every: number; next: number; fn: () => void; id: number }[] = [];
  private nextId = 1;
  setTimer = (fn: () => void, ms: number): unknown => { const id = this.nextId++; this.timers.push({ at: this.mono + ms, fn, id }); return id; };
  clearTimer = (handle: unknown): void => { this.timers = this.timers.filter((t) => t.id !== handle); };
  setTicker = (fn: () => void, ms: number): unknown => { const id = this.nextId++; this.tickers.push({ every: ms, next: this.mono + ms, fn, id }); return id; };
  clearTicker = (handle: unknown): void => { this.tickers = this.tickers.filter((t) => t.id !== handle); };
  tickerCount = (): number => this.tickers.length;
  private to(mono: number): void {
    const by = mono - this.mono;
    if (by <= 0) return;
    this.mono = mono;
    this.now += by;
  }
  /** Move time on, running whatever falls due, in order. Both clocks move together. */
  advance(ms: number): void {
    const end = this.mono + ms;
    for (;;) {
      const timer = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      const ticker = this.tickers.filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!timer && !ticker) break;
      if (timer && (!ticker || timer.at <= ticker.next)) {
        this.timers = this.timers.filter((t) => t !== timer);
        this.to(timer.at);
        timer.fn();
      } else if (ticker) {
        this.to(ticker.next);
        ticker.next += ticker.every;
        ticker.fn();
      }
    }
    this.to(end);
  }
  /** A time correction: the wall clock jumps, and nothing else does. */
  stepWall(ms: number): void { this.now += ms; }
}

// ── the fakes: the real interfaces, nothing behind them ──────────────────────────────────────────

const HELLO: DaemonHello = {
  type: 'hello', v: 1, daemon: '0.1.0', source: 'orbbec',
  device: { name: 'Orbbec Gemini 335', serial: 'CP1234', firmware: '1.4.60', usb: 'usb3' },
  model: { name: 'mediapipe-hands', runtime: 'gpu', warm_ms: 12 },
  t_mono_ns: 1, t_wall_ms: T0
};

const DAEMON_LINES: CheckLine[] = [
  { n: 1, id: 'sidecar', state: 'pass', value: 'daemon 0.1.0' },
  { n: 2, id: 'camera-link', state: 'pass', value: 'Gemini 335, USB 3.2, firmware 1.4.60' },
  { n: 3, id: 'camera-streams', state: 'pass', value: '59.9 fps depth, 60.0 colour' },
  { n: 4, id: 'depth-quality', state: 'pass', value: '91 % valid' },
  { n: 5, id: 'camera-moved', state: 'skip', value: 'no stored gravity' },
  { n: 6, id: 'model', state: 'pass', value: 'mediapipe-hands, gpu, 12 ms' },
  { n: 7, id: 'watch-link', state: 'skip', value: 'no watch' },
  { n: 8, id: 'watch-clock', state: 'skip', value: 'no watch' }
];

class FakeDaemon implements GestureDaemon {
  startResult: DaemonStartResult = { ok: true, hello: HELLO };
  phase: DaemonState['phase'] = 'stopped';
  hello: DaemonHello | null = null;
  checkAnswer: DaemonCheck | null = { type: 'check', lines: DAEMON_LINES, took_ms: 1100 };
  /** `DaemonState.checkRefused`: why the last answer to a check was refused by the sanitiser. */
  checkRefused: string | null = null;
  haptics: string[] = [];
  /** Every haptic as it was asked for: the pattern and the strength handed over with it. */
  hapticCalls: { pattern: string; strength: number | null | undefined }[] = [];
  modes: ('active' | 'idle')[] = [];
  watches: { wrist: string; buttons: string }[] = [];
  /** When false, `mode` answers that it could not be sent. */
  takesMode = true;
  calibrations: (DaemonCalibration | null)[] = [];
  /** Every message the socket delivered, refused ones included: what the real owner counts (`DaemonCounters.messages`). */
  messages = 0;
  /** Hands the sanitiser dropped from frames it kept (`DaemonCounters.handsDropped`), and the daemon's last status. */
  handsDropped = 0;
  lastStatus: DaemonStatus | null = null;
  /** When false, `haptic` answers that it could not be sent. */
  takesHaptic = true;
  private frames = new Set<(frame: HandFrame, receivedAt: number) => void>();
  private events = new Set<(event: DaemonEvent) => void>();
  constructor(private readonly log: string[]) {}
  start(): Promise<DaemonStartResult> {
    this.log.push('daemon.start');
    if (this.startResult.ok) { this.phase = 'ready'; this.hello = this.startResult.hello; } else this.phase = 'failed';
    return Promise.resolve(this.startResult);
  }
  stop(): Promise<void> { this.log.push('daemon.stop'); this.phase = 'stopped'; this.hello = null; return Promise.resolve(); }
  state(): DaemonState {
    return { phase: this.phase, hello: this.hello, status: this.lastStatus, port: 7421, watchPort: null, version: '0.1.0', restarts: 0, say: null, checkRefused: this.checkRefused, stderrTail: [], counters: { messages: this.messages, frames: 0, parseFailures: 0, seqGaps: 0, handsDropped: this.handsDropped } };
  }
  check(): Promise<DaemonCheck | null> { this.log.push('daemon.check'); return Promise.resolve(this.checkAnswer); }
  haptic(pattern: 'tick' | 'double' | 'long', strength?: number | null): boolean { if (!this.takesHaptic) return false; this.haptics.push(pattern); this.hapticCalls.push({ pattern, strength }); return true; }
  mode(mode: 'active' | 'idle'): boolean { if (!this.takesMode) return false; this.modes.push(mode); return true; }
  watch(wrist: 'left' | 'right', buttons: 'body' | 'hand'): boolean { this.watches.push({ wrist, buttons }); return true; }
  pushCalibration(calibration: DaemonCalibration | null): boolean { this.calibrations.push(calibration); return true; }
  onFrame(cb: (frame: HandFrame, receivedAt: number) => void): () => void { this.frames.add(cb); return () => this.frames.delete(cb); }
  onEvent(cb: (event: DaemonEvent) => void): () => void { this.events.add(cb); return () => this.events.delete(cb); }
  deliver(frame: HandFrame, receivedAt: number): void { for (const cb of this.frames) cb(frame, receivedAt); }
  emit(event: DaemonEvent): void { for (const cb of this.events) cb(event); }
  listeners(): number { return this.frames.size + this.events.size; }
}

/** The injector's owner, and a model of the helper behind it: it holds what it is told to hold. */
class FakeInjector implements GestureInjector {
  phase: InjectorStatus['phase'] = 'ready';
  restarts = 0;
  elevated = false;
  error: string | undefined;
  held: HeldState = { left: false, right: false, ctrl: false };
  cursor = { x: 960, y: 540 };
  /** Batches that were written. */
  batches: OsCommand[][] = [];
  /** Batches handed over while it was not ready: `send` answered 0 and wrote nothing. */
  refused: OsCommand[][] = [];
  disposed = false;
  /** When set, `dispose` waits for the test to call it. */
  holdDispose: (() => void) | null = null;
  /** Buttons whose release cannot land (an elevated window is in front): they stay held, whatever is sent. */
  stuck: Partial<HeldState> = {};
  /** What the owner says might be down (a recovery not yet confirmed). Default: what is held. */
  doubt: HeldState | null = null;
  /** Button presses the hook has seen a HAND make. */
  clicksByHand = 0;
  /** The wall-clock time of the last mouse event a hand made, as the hook stamps it. */
  physicalAt: number | null = null;
  /** The foreground window is a console or a terminal. */
  console = false;
  /** Ups the helper could not know landed (an elevated window was in front): the owner's `owed`. */
  owedNow: HeldState = { left: false, right: false, ctrl: false };
  /** The owner's own "DO NOT ARM": a recovery is in flight. */
  recoveryOwed = false;
  private seq = 0;
  private reports = new Set<(report: InjectReport, seq: number, detail: never) => void>();
  private statuses = new Set<(status: InjectorStatus) => void>();
  constructor(private readonly log: string[]) {}
  send(commands: readonly OsCommand[]): number {
    this.log.push(`injector.send ${commands.map((c) => (c.op === 'release' ? `release:${c.reason}` : c.op === 'button' ? `button:${c.button}:${c.down ? 'down' : 'up'}` : c.op)).join(',')}`);
    if (this.phase !== 'ready') { this.refused.push([...commands]); return 0; }
    this.batches.push([...commands]);
    for (const c of commands) {
      if (c.op === 'move') this.cursor = { x: c.x, y: c.y };
      else if (c.op === 'button') this.held = { ...this.held, [c.button]: c.down };
      else if (c.op === 'ctrl') this.held = { ...this.held, ctrl: c.down };
      else if (c.op === 'release' || c.op === 'recover') this.held = { left: this.stuck.left === true, right: this.stuck.right === true, ctrl: this.stuck.ctrl === true };
    }
    return ++this.seq;
  }
  onReport(cb: (report: InjectReport, seq: number, detail: never) => void): () => void { this.reports.add(cb); return () => this.reports.delete(cb); }
  onStatus(cb: (status: InjectorStatus) => void): () => void { this.statuses.add(cb); return () => this.statuses.delete(cb); }
  status(): InjectorStatus {
    return {
      phase: this.phase,
      mightHold: this.doubt ? { ...this.doubt } : { ...this.held },
      owed: { ...this.owedNow },
      recoveryOwed: this.recoveryOwed,
      restarts: this.restarts,
      ...(this.phase === 'starting' && this.restarts === 0 ? {} : { info: { wire: WIRE_VERSION, pid: 4242, dpiBefore: 0, dpiAfter: 2, elevated: this.elevated, dry: false, inputSize: 40, hook: true } }),
      ...(this.error ? { error: this.error } : {})
    };
  }
  releaseAll(): Promise<boolean> { return Promise.resolve(true); }
  dispose(): Promise<void> {
    this.log.push('injector.dispose');
    this.disposed = true;
    this.phase = 'disposed';
    this.held = { left: false, right: false, ctrl: false };
    if (!this.holdDispose) return Promise.resolve();
    return new Promise<void>((resolve) => { this.holdDispose = resolve; });
  }
  /** The helper reports, as it does after every batch and ten times a second. */
  report(over: Partial<InjectReport> = {}): void {
    if (this.phase !== 'ready') return;
    const report: InjectReport = { held: { ...this.held }, cursor: { ...this.cursor }, physicalAt: this.physicalAt, blocked: false, console: this.console, desktop: DESK, sent: this.batches.length, failed: 0, ...over };
    for (const cb of this.reports) cb(report, this.seq, { clicksByHand: this.clicksByHand } as never);
  }
  /** A hand clicks the real mouse: a real down and up, which leaves the button up whatever was owed. */
  handClick(): void { this.clicksByHand += 1; this.stuck = {}; this.held = { ...this.held, left: false, right: false }; }
  /** A hand moves the real mouse, now: the hook stamps it, and the next report carries it. */
  handMoves(at: number): void { this.physicalAt = at; this.report(); }
  announce(): void { const s = this.status(); for (const cb of this.statuses) cb(s); }
  /** The helper dies; the owner starts another, whose first word is `recover`. */
  die(): void { this.phase = 'starting'; this.restarts += 1; this.held = { left: false, right: false, ctrl: false }; this.announce(); }
  comeBack(): void { this.phase = 'ready'; this.announce(); this.report(); }
  listeners(): number { return this.reports.size + this.statuses.size; }
}

// ── the rig ──────────────────────────────────────────────────────────────────────────────────────

interface RigOptions {
  gesture?: unknown;
  stopKeyRegisters?: boolean;
  elevated?: boolean;
  allowTestSources?: boolean;
  calibration?: StoredDeskCalibration | null;
  displays?: DisplayRect[] | null;
  idleAfterMs?: number;
  daemon?: (log: string[]) => GestureDaemon;
  /** Use this injector owner instead of the fake one (the REAL owner over a fake helper). */
  injector?: (clock: Clock) => GestureInjector;
  /** What the rig's 60 ms report tick does when `injector` is given. */
  idle?: () => void;
  /** What each daemon made answers `start()` with, in the order they are made. Default: ready. */
  starts?: DaemonStartResult[];
  /** The JARVIS window's side of "ARM opens the Workbench" is wired (index.ts `openWorkbench`). */
  workbench?: boolean;
}

class Rig {
  readonly clock = new Clock();
  readonly log: string[] = [];
  readonly published: GestureOsStatus[] = [];
  readonly inputs: OsStepInput[] = [];
  /** What the real machine answered each step with, index for index with `inputs`. */
  readonly outputs: OsStepOutput[] = [];
  readonly writes: boolean[] = [];
  readonly stopKeys: { registered: string[]; unregistered: string[] } = { registered: [], unregistered: [] };
  readonly daemons: FakeDaemon[] = [];
  readonly injectors: FakeInjector[] = [];
  confirmRects: () => PixelRect[] = () => [];
  /** A native confirmation box is on screen. */
  nativeQuestion: () => boolean = () => false;
  /** SkynetOS windows that can show an agent's prompt (chat, face), in the injector's pixels. */
  agentRects: () => PixelRect[] = () => [];
  /** A plan, a replay or dictation is running or has only just ended. */
  automation = false;
  /** The owner's might-hold file: what an earlier injector may have left down. */
  pending: HeldState | null = null;
  /** The JARVIS window: can it be put on screen, and how often it was asked to be. */
  indicatorCanShow = true;
  indicatorShown = 0;
  gesture: unknown;
  /** The hotkey, as Windows would call it. */
  pressStopKey: (() => void) | null = null;
  /** Reports arrive every 60 ms while this is true, as the real helper sends them. */
  reporting = true;
  /** What depth says of the frames `frame` builds, when it should differ from "there are hands". */
  presence: boolean | undefined = undefined;
  /** The watch block of the frames `frame` builds. Null is no watch streaming: camera only (S11). */
  watch: FrameWatch | null = null;
  /** The machine's next step throws this, once. */
  throwNext: Error | null = null;
  /** With `workbench: true`: what the JARVIS window answers when ARM asks for the globe, and how often it was asked. */
  workbenchOpens = true;
  workbenchAsks = 0;
  readonly svc: GestureOsService;
  private seq = 0;

  constructor(readonly options: RigOptions = {}) {
    this.gesture = options.gesture ?? { os: { enabled: false } };
    const deps: GestureOsDeps = {
      config: () => gestureOsConfig(this.gesture),
      writeEnabled: (on) => { this.writes.push(on); this.gesture = { ...(this.gesture as object), os: { ...((this.gesture as { os?: object }).os ?? {}), enabled: on } }; return { ok: true }; },
      createDaemon: () => {
        if (options.daemon) return options.daemon(this.log);
        const d = new FakeDaemon(this.log);
        const start = options.starts?.[this.daemons.length];
        if (start) d.startResult = start;
        this.daemons.push(d);
        return d;
      },
      createInjector: () => {
        if (options.injector) return options.injector(this.clock);
        const i = new FakeInjector(this.log);
        this.injectors.push(i);
        return i;
      },
      createMachine: (config) => {
        const real = createOsControl(config);
        return {
          step: (input) => {
            const fail = this.throwNext;
            if (fail) { this.throwNext = null; throw fail; }
            this.inputs.push(input); const out = real.step(input); this.outputs.push(out); return out;
          }
        };
      },
      confirmRects: () => this.confirmRects(),
      nativeQuestion: () => this.nativeQuestion(),
      agentRects: () => this.agentRects(),
      automationRecent: () => this.automation,
      pendingRecovery: () => this.pending,
      showIndicator: () => { this.indicatorShown += 1; return this.indicatorCanShow; },
      calibration: () => options.calibration ?? null,
      displays: () => (options.displays === undefined ? DESK.displays : options.displays),
      elevated: () => Promise.resolve(options.elevated === true),
      registerStopKey: (accelerator, onPress) => {
        if (options.stopKeyRegisters === false) return false;
        this.stopKeys.registered.push(accelerator);
        this.pressStopKey = onPress;
        return true;
      },
      unregisterStopKey: (accelerator) => { this.stopKeys.unregistered.push(accelerator); this.pressStopKey = null; },
      publish: (status) => { this.published.push(status); },
      now: () => this.clock.now,
      perfNow: () => this.clock.mono,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
      setTicker: this.clock.setTicker,
      clearTicker: this.clock.clearTicker,
      log: (line) => { this.log.push(`log ${line}`); },
      expectedWire: WIRE_VERSION,
      ...(options.allowTestSources ? { allowTestSources: true } : {}),
      ...(options.idleAfterMs !== undefined ? { idleAfterMs: options.idleAfterMs } : {}),
      ...(options.workbench ? { openWorkbench: () => { this.workbenchAsks += 1; return this.workbenchOpens; } } : {})
    };
    this.svc = createGestureOs(deps);
    // The helper's own idle reports.
    this.clock.setTicker(() => { if (!this.reporting) return; if (options.idle) options.idle(); else this.injector?.report(); }, 60);
  }

  get daemon(): FakeDaemon { const d = this.daemons[this.daemons.length - 1]; if (!d) throw new Error('no daemon was made'); return d; }
  get injector(): FakeInjector | undefined { return this.injectors[this.injectors.length - 1]; }
  get inj(): FakeInjector { const i = this.injector; if (!i) throw new Error('no injector was made'); return i; }

  /** Switch it on and let the bring-up finish: daemon up, injector reporting, check run. */
  async on(): Promise<void> {
    const reply = this.svc.setEnabled(true);
    await settle();
    this.injector?.report();
    await settle();
    await reply;
  }

  async armed(): Promise<void> {
    await this.on();
    const reply = this.svc.resume();
    expect(reply.say).toBeNull();
    expect(reply.ok).toBe(true);
  }

  /** One camera frame, one sixtieth of a second later. `hands` null: time passes and no frame arrives. */
  frame(hands: FrameHand[] | null): void {
    this.clock.advance(FRAME);
    if (hands === null) return;
    const frame: HandFrame = { ...metricFrame({ seq: this.seq++, tMs: this.clock.mono, hands, ...(this.presence === undefined ? {} : { presence: this.presence }) }), watch: this.watch };
    this.daemon.deliver(frame, this.clock.mono - this.clock.cost);
  }

  play(ms: number, hands: (t: number) => FrameHand[] | null): void {
    const count = Math.max(1, Math.round(ms / FRAME));
    for (let i = 0; i < count; i++) this.frame(hands(count === 1 ? 1 : i / (count - 1)));
  }

  /** Open, close, open again, by a hand whose joints are never the same numbers twice. */
  showHandMotion(id = 0): void {
    const rng = mulberry32(11);
    const live = (pose: HandPose): FrameHand[] => [metricHand(pose, { noiseM: 0.0005, rng, id })];
    this.play(400, () => live(OPEN));
    this.play(200, (t) => live(blendPose(OPEN, POSES.fist, t)));
    this.play(400, () => live(POSES.fist));
    this.play(200, (t) => live(blendPose(POSES.fist, OPEN, t)));
    this.play(400, () => live(OPEN));
  }

  /** An open hand offered to the screen until the cursor follows it. */
  engage(): void { this.play(400, () => [hand(OPEN)]); }

  /** Close index to thumb and hold: the left button goes down and stays down. */
  pinchAndHold(): void {
    this.engage();
    this.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    this.play(120, () => [hand(PINCH)]);
  }

  /** Everything the injector was handed since `from` in the log, in order. */
  sendsSince(from: number): string[] { return this.log.slice(from).filter((line) => line.startsWith('injector.send')); }
  commands(): OsCommand[] { return this.inj.batches.flat(); }
  downs(): number { return this.commands().filter((c) => c.op === 'button' && c.button === 'left' && c.down).length; }
  last(): GestureOsStatus { const s = this.published[this.published.length - 1]; if (!s) throw new Error('nothing was published'); return s; }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

const releaseOf = (line: string | undefined): ReleaseReason | null => {
  const match = /^injector\.send release:([a-z-]+)/.exec(line ?? '');
  return match ? (match[1] as ReleaseReason) : null;
};

// ── S2: every start ends paused ──────────────────────────────────────────────────────────────────

describe('gesture control starts paused, every time (S2)', () => {
  it('is off, with no daemon, no injector and no tick, until it is switched on (S5)', () => {
    const rig = new Rig();
    expect(rig.svc.status()).toMatchObject({ enabled: false, phase: 'off', indicator: null, daemon: null, injector: null, check: null });
    expect(rig.daemons).toHaveLength(0);
    expect(rig.injectors).toHaveLength(0);
    expect(rig.svc.active()).toBe(false);
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: SAY_OFF });
  });

  it('switching on starts the daemon AND the injector, runs the ten-line check, and stops at paused', async () => {
    const rig = new Rig();
    const pending = rig.svc.setEnabled(true);
    // Before anything has answered: starting, and both processes were asked for at once.
    expect(rig.svc.status().phase).toBe('starting');
    expect(rig.injectors).toHaveLength(1);
    expect(rig.log).toContain('daemon.start');
    await settle();
    rig.inj.report();
    await settle();
    const reply = await pending;

    expect(reply.ok).toBe(true);
    expect(reply.status).toMatchObject({ enabled: true, phase: 'paused' });
    expect(reply.status.indicator).toEqual({ state: 'paused', reason: 'startup' });
    expect(rig.writes).toEqual([true]);
    // Ten lines, in order; the daemon's eight, then main's two.
    expect(reply.status.check?.map((line) => line.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(reply.status.check?.[8]).toMatchObject({ id: 'input-path', state: 'pass' });
    expect(reply.status.check?.[9]).toMatchObject({ id: 'calibration', state: 'skip' });
    // The machine's first word to the injector was "let go" (written before the helper was up, so
    // refused or written, depending on which was first: here it was ready, so it was written).
    expect(releaseOf(rig.sendsSince(0)[0])).toBe('paused');
    // Nothing in the bring-up resumed it.
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
    expect(rig.published.map((s) => s.phase)).toEqual(expect.arrayContaining(['starting', 'checking', 'paused']));
  });

  it('a launch with the switch already on in the file ends paused, and writes nothing (S2, S5)', async () => {
    const rig = new Rig({ gesture: { os: { enabled: true } } });
    const pending = rig.svc.restore();
    await settle();
    rig.inj.report();
    await settle();
    await pending;
    expect(rig.svc.status()).toMatchObject({ enabled: true, phase: 'paused' });
    expect(rig.writes).toEqual([]);
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
  });

  it('a launch with the switch off starts nothing', async () => {
    const rig = new Rig();
    await rig.svc.restore();
    expect(rig.daemons).toHaveLength(0);
    expect(rig.injectors).toHaveLength(0);
    expect(rig.svc.status().phase).toBe('off');
  });

  it('paused, a hand that pinches moves nothing and presses nothing', async () => {
    const rig = new Rig();
    await rig.on();
    rig.pinchAndHold();
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.commands().every((c) => c.op === 'release')).toBe(true);
    expect(rig.inj.held).toEqual({ left: false, right: false, ctrl: false });
  });

  it('switched off and on again, it is paused again, on a new machine', async () => {
    const rig = new Rig();
    await rig.armed();
    expect(rig.svc.status().phase).toBe('armed');
    await rig.svc.setEnabled(false);
    await rig.on();
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.injectors).toHaveLength(2);
  });
});

// ── resume ───────────────────────────────────────────────────────────────────────────────────────

describe('resume arms, and only when nothing is halting', () => {
  it('arms with one `resume` step, and then the hand moves the cursor and clicks', async () => {
    const rig = new Rig();
    rig.watch = WATCH_ON;
    await rig.armed();
    expect(rig.svc.status().phase).toBe('armed');
    expect(rig.inputs.filter((input) => input.resume)).toHaveLength(1);

    rig.engage();
    rig.play(300, (t) => [metricHand(OPEN, { at: [0.05 * t, 0, 0] })]);
    expect(rig.commands().some((c) => c.op === 'move')).toBe(true);
    // A click: close, hold, open.
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(100, () => [hand(PINCH)]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(100, () => [hand(OPEN)]);
    const buttons = rig.commands().filter((c) => c.op === 'button');
    expect(buttons).toEqual([{ op: 'button', button: 'left', down: true }, { op: 'button', button: 'left', down: false }]);
    // The click asked the daemon for a tick on the wrist (a watch is streaming).
    expect(rig.daemon.haptics).toEqual(['tick']);
    // `resume` was one step, not a fact.
    expect(rig.inputs.filter((input) => input.resume)).toHaveLength(1);
  });

  it('every step hands its commands over as ONE batch, in the machine\'s order', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    // The press arrives as: the rewind move, then the button, in one batch; never split.
    const press = rig.inj.batches.find((batch) => batch.some((c) => c.op === 'button' && c.down));
    expect(press).toBeDefined();
    expect(press!.findIndex((c) => c.op === 'button')).toBeGreaterThanOrEqual(0);
    expect(rig.inj.held.left).toBe(true);
    // While it is held every step carries a heartbeat, the ticks included.
    const after = rig.inj.batches.length;
    rig.clock.advance(100);
    expect(rig.inj.batches.slice(after).every((batch) => batch.some((c) => c.op === 'heartbeat'))).toBe(true);
    expect(rig.inj.batches.length).toBeGreaterThan(after);
  });

  it('is refused in words while starting, and while the check runs', async () => {
    const rig = new Rig();
    const pending = rig.svc.setEnabled(true);
    expect(rig.svc.resume().ok).toBe(false);
    await settle();
    rig.inj.report();
    await settle();
    await pending;
    expect(rig.svc.status().phase).toBe('paused');
  });

  it('with no working stop key nothing is started at all: fault `no-stop-key` (S3)', async () => {
    const taken = new Rig({ stopKeyRegisters: false });
    const reply = await taken.svc.setEnabled(true);
    expect(reply).toMatchObject({ ok: false, say: sayStopKeyTaken(DEFAULT_STOP_KEY), status: { phase: 'fault', fault: 'no-stop-key', stopKey: null, enabled: true } });
    // No daemon, no camera, no injector: nothing was started for hands that may not move.
    expect(taken.daemons).toHaveLength(0);
    expect(taken.injectors).toHaveLength(0);
    expect(taken.svc.active()).toBe(false);
    expect(taken.svc.resume()).toMatchObject({ ok: false, say: sayStopKeyTaken(DEFAULT_STOP_KEY) });
    expect(taken.svc.status().phase).toBe('fault');

    const noCtrl = new Rig({ gesture: { os: { stopKey: 'Alt+Shift+F9' } } });
    const refused = await noCtrl.svc.setEnabled(true);
    expect(refused.status).toMatchObject({ phase: 'fault', fault: 'no-stop-key', stopKey: null });
    expect(refused.say).toMatch(/no Ctrl/);
    expect(noCtrl.stopKeys.registered).toEqual([]);
    expect(noCtrl.daemons).toHaveLength(0);
  });

  it('says which chord Windows really took', async () => {
    const rig = new Rig({ gesture: { os: { stopKey: 'Ctrl+Shift+F12' } } });
    await rig.on();
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', stopKey: 'Ctrl+Shift+F12', fault: null });
    await rig.svc.setEnabled(false);
    expect(rig.svc.status()).toMatchObject({ phase: 'off', stopKey: null, fault: null, pinch: null });
  });

  it('is refused on a synthetic source: a scripted hand never reaches the real mouse', async () => {
    const rig = new Rig({ starts: [{ ok: true, hello: { ...HELLO, source: 'synthetic' } }] });
    await rig.on();
    expect(rig.svc.status().daemon?.source).toBe('synthetic');
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: sayTestSource('synthetic') });
    expect(rig.svc.status().phase).toBe('paused');
  });

  it('is refused when the injector and SkynetOS disagree about the displays (line 9)', async () => {
    const rig = new Rig({ displays: [PRIMARY] });
    await rig.on();
    expect(rig.svc.status().check?.[8]).toMatchObject({ n: 9, state: 'fail' });
    const reply = rig.svc.resume();
    expect(reply.ok).toBe(false);
    expect(reply.say).toMatch(/^Input path: /);
    expect(rig.svc.status().phase).toBe('paused');
  });

  it('is refused when the injector has gone quiet since the check', async () => {
    const rig = new Rig();
    await rig.on();
    rig.reporting = false;
    rig.clock.advance(INJECT_REPORT_STALE_MS + 50);
    const reply = rig.svc.resume();
    expect(reply.ok).toBe(false);
    expect(reply.say).toMatch(/has not reported/);
  });
});

// ── S1: every way out lets go first ──────────────────────────────────────────────────────────────

describe('a button is never left down: every way out releases before anything else (S1)', () => {
  async function holding(): Promise<{ rig: Rig; from: number }> {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    expect(rig.inj.held.left).toBe(true);
    return { rig, from: rig.log.length };
  }

  it('the switch going off', async () => {
    const { rig, from } = await holding();
    const injector = rig.inj;
    const reply = await rig.svc.setEnabled(false);
    const after = rig.log.slice(from);
    expect(releaseOf(after[0])).toBe('disabled');
    expect(after.indexOf('injector.dispose')).toBeGreaterThan(0);
    expect(after.indexOf('daemon.stop')).toBeGreaterThan(0);
    expect(injector.batches[injector.batches.length - 1]).toEqual([{ op: 'release', reason: 'disabled' }]);
    expect(reply).toMatchObject({ ok: true, status: { enabled: false, phase: 'off', daemon: null, injector: null } });
    expect(rig.writes).toEqual([true, false]);
    // Off means gone: no tick, no listener, no stop key.
    expect(rig.clock.tickerCount()).toBe(1); // the rig's own report ticker
    expect(rig.daemon.listeners()).toBe(0);
    expect(injector.listeners()).toBe(0);
    expect(rig.stopKeys.unregistered).toEqual([DEFAULT_STOP_KEY]);
    expect(rig.svc.active()).toBe(false);
  });

  it('pause', async () => {
    const { rig, from } = await holding();
    expect(rig.svc.pause().ok).toBe(true);
    expect(releaseOf(rig.log[from])).toBe('paused');
    expect(rig.inj.held.left).toBe(false);
    expect(rig.svc.status().phase).toBe('paused');
    // Paused already, a second pause still writes a release: it is always allowed and always lets go.
    const again = rig.log.length;
    rig.svc.pause();
    expect(releaseOf(rig.log[again])).toBe('paused');
  });

  it('the emergency stop', async () => {
    const { rig, from } = await holding();
    rig.pressStopKey!();
    expect(releaseOf(rig.log[from])).toBe('emergency-stop');
    expect(rig.inj.held.left).toBe(false);
    expect(rig.svc.status()).toMatchObject({ phase: 'stopped', say: SAY_STOPPED });
    expect(rig.svc.status().indicator).toEqual({ state: 'stopped', reason: 'emergency-stop' });
  });

  it('a display change', async () => {
    const { rig, from } = await holding();
    rig.svc.displayChanged();
    expect(releaseOf(rig.log[from])).toBe('display-changed');
    expect(rig.inj.held.left).toBe(false);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_DISPLAYS });
  });

  it('the daemon dying', async () => {
    const { rig, from } = await holding();
    rig.daemon.emit({ kind: 'down', why: 'it exited with code 1', restarting: true });
    expect(releaseOf(rig.log[from])).toBe('daemon-silent');
    expect(rig.inj.held.left).toBe(false);
    // The PROCESS went: that is a pause, held by the service, and not the machine's reading of a gap in
    // frames (which lets go and waits: the next describe). It is paused in the very step the death is heard.
    expect(rig.inputs[rig.inputs.length - 1]!.facts.paused).toBe(true);
    rig.clock.advance(200 + GESTURE_TICK_MS);
    expect(rig.svc.status().indicator?.state).toBe('paused');
    // While it is being started again that is a fault with its own code, and nothing arms.
    expect(rig.svc.status()).toMatchObject({ phase: 'fault', fault: 'daemon-lost', say: SAY_DAEMON_RESTARTING });
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: SAY_DAEMON_RESTARTING });
    // Back again, the fault is gone and it is PAUSED, with the sentence that says so. It does not read
    // `armed`: a camera program that was started again does not get the mouse until a person arms it.
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', fault: null, say: SAY_DAEMON_BACK });
    rig.play(300, () => [hand(PINCH)]);
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.downs()).toBe(1);
    expect(rig.inj.held.left).toBe(false);
  });

  it('the daemon dying for good is a fault, said in its own words, with everything stopped', async () => {
    const { rig, from } = await holding();
    const injector = rig.inj;
    rig.daemon.emit({ kind: 'down', why: 'it exited with code 1', restarting: false });
    rig.daemon.emit({ kind: 'failed', say: 'The gesture daemon stopped 4 times in 60 seconds and was left stopped: it exited with code 1.' });
    await settle();
    expect(releaseOf(rig.log[from])).toBe('daemon-silent');
    expect(rig.svc.status()).toMatchObject({ phase: 'fault', fault: 'not-starting', enabled: true });
    expect(rig.svc.status().say).toMatch(/left stopped/);
    expect(injector.disposed).toBe(true);
  });

  it('the injector dying', async () => {
    const { rig, from } = await holding();
    rig.inj.die();
    // The first thing the owner is handed is a release (it writes nothing: the helper is not up,
    // and the owner's own first word to the new one is `recover`).
    expect(releaseOf(rig.log[from])).toBe('deadman');
    expect(rig.inj.refused[0]).toEqual([{ op: 'release', reason: 'deadman' }]);
    // The machine is shown no report from that moment, so it believes nothing held.
    expect(rig.inputs[rig.inputs.length - 1]!.report).toBeNull();
    expect(rig.svc.status().injector).toBeNull();
  });

  it('the injector dying with nothing believed held: the release is still the first word', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    expect(rig.inj.held.left).toBe(false);
    const from = rig.log.length;
    rig.inj.die();
    // The machine has nothing to let go of, so it says nothing. The service says it anyway: main's
    // belief is exactly what cannot be trusted when the process that held the buttons has gone.
    expect(releaseOf(rig.log[from])).toBe('deadman');
    expect(rig.svc.status().phase).toBe('armed');
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'no-injector' });
  });

  it('the app quitting: release, then the injector\'s dispose is awaited', async () => {
    const { rig, from } = await holding();
    const injector = rig.inj;
    injector.holdDispose = () => {};
    let done = false;
    const quitting = rig.svc.shutdown().then(() => { done = true; });
    await settle();
    const after = rig.log.slice(from);
    expect(releaseOf(after[0])).toBe('quit');
    expect(after.indexOf('injector.dispose')).toBeGreaterThan(0);
    // The helper has not gone yet, so the shutdown has not finished.
    expect(done).toBe(false);
    injector.holdDispose();
    await quitting;
    expect(done).toBe(true);
    expect(rig.svc.active()).toBe(false);
    // The switch in the file is untouched: the next launch starts it again, paused.
    expect(rig.writes).toEqual([true]);
  });

  it('a start that fails lets go and disposes the injector it had started', async () => {
    const rig = new Rig({ starts: [{ ok: false, say: SAY_NOT_INSTALLED }] });
    const reply = await rig.svc.setEnabled(true);
    expect(reply.ok).toBe(false);
    const sends = rig.log.filter((line) => line.startsWith('injector.send') || line === 'injector.dispose');
    expect(sends[sends.length - 1]).toBe('injector.dispose');
    expect(releaseOf(sends[sends.length - 2])).toBe('disabled');
  });
});

// ── a gap in frames is not a camera program that was started again ──────────────────────────────

/** The daemon's process as the REAL owner (services/gesture-daemon.ts) sees it: in memory, nothing spawned. */
class DaemonProc implements DaemonProcess {
  stdinClosed = false;
  killed = false;
  private out: (line: string) => void = () => {};
  private exitCb: (code: number | null, detail: string) => void = () => {};
  closeStdin(): void { this.stdinClosed = true; }
  kill(): void { this.killed = true; }
  onStdoutLine(cb: (line: string) => void): void { this.out = cb; }
  onStderrLine(): void { /* it says nothing on stderr */ }
  onExit(cb: (code: number | null, detail: string) => void): void { this.exitCb = cb; }
  ready(): void { this.out(JSON.stringify({ ready: true, port: 7421, watch_port: 7422, daemon: '0.1.0' })); }
  exit(code: number | null): void { this.exitCb(code, ''); }
}

/** Its socket: what main is told arrives as TEXT, so every message goes through the real sanitiser. */
class DaemonSock implements DaemonSocket {
  sent: string[] = [];
  closed = false;
  private message: (data: unknown) => void = () => {};
  private closeCb: (code: number, reason: string) => void = () => {};
  constructor(readonly url: string) {}
  send(text: string): void {
    this.sent.push(text);
    // The systems check is answered, a moment later, as the daemon answers it.
    if ((JSON.parse(text) as { type?: string }).type === 'check') queueMicrotask(() => this.say({ type: 'check', lines: DAEMON_LINES, took_ms: 1100 }));
  }
  close(): void { this.closed = true; }
  onMessage(cb: (data: unknown) => void): void { this.message = cb; }
  onClose(cb: (code: number, reason: string) => void): void { this.closeCb = cb; }
  onError(): void { /* no error is raised here */ }
  say(message: unknown): void { this.message(JSON.stringify(message)); }
  /** The hello made for THIS connection's token and nonce, as the owner requires. */
  hello(): void {
    const url = new URL(this.url);
    this.say({ ...HELLO, proof: peerProof(url.searchParams.get('token') ?? '', url.searchParams.get('nonce') ?? '') });
  }
  /** The connection is lost; the process may still be there. */
  drop(): void { this.closeCb(1006, ''); }
}

interface ProcessRig {
  rig: Rig;
  procs: DaemonProc[];
  socks: DaemonSock[];
  owners: GestureDaemon[];
  /** Switched on and through its check: the first process printed its ready line and its socket said hello. */
  up(): Promise<void>;
  /** One sixtieth of a second, and (unless `hands` is null) one frame on the newest socket. */
  frame(hands: FrameHand[] | null, over?: Record<string, unknown>): void;
  play(ms: number, hands: (t: number) => FrameHand[] | null): void;
  /** Open hand, then the pinch, held: the left button is down. */
  hold(): void;
}

/** The whole service over the REAL daemon owner, whose process and socket are the two fakes above. */
function processRig(): ProcessRig {
  const procs: DaemonProc[] = [];
  const socks: DaemonSock[] = [];
  const owners: GestureDaemon[] = [];
  let seq = 0;
  const rig: Rig = new Rig({
    daemon: () => {
      const owner = createGestureDaemon({
        home: 'X:/gesture-home',
        daemonDir: 'X:/repo/gesture-daemon',
        exists: () => true,
        spawnProcess: () => { const p = new DaemonProc(); procs.push(p); return p; },
        openSocket: (url) => { const s = new DaemonSock(url); socks.push(s); return s; },
        now: () => rig.clock.now,
        perfNow: () => rig.clock.mono,
        setTimer: (fn, ms) => rig.clock.setTimer(fn, ms),
        clearTimer: (handle) => rig.clock.clearTimer(handle),
        log: () => {}
      });
      owners.push(owner);
      return owner;
    }
  });
  const frame = (hands: FrameHand[] | null, over: Record<string, unknown> = {}): void => {
    rig.clock.advance(FRAME);
    if (hands === null) return;
    socks[socks.length - 1]!.say({ ...metricFrame({ seq: seq++, tMs: rig.clock.mono, hands }), ...over });
  };
  const play = (ms: number, hands: (t: number) => FrameHand[] | null): void => {
    const count = Math.max(1, Math.round(ms / FRAME));
    for (let i = 0; i < count; i++) frame(hands(count === 1 ? 1 : i / (count - 1)));
  };
  return {
    rig, procs, socks, owners, frame, play,
    async up() {
      const reply = rig.svc.setEnabled(true);
      await settle();
      procs[0]!.ready();
      socks[0]!.hello();
      await settle();
      rig.inj.report();
      await settle();
      await reply;
    },
    hold() {
      play(400, () => [hand(OPEN)]);
      play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
      play(120, () => [hand(PINCH)]);
    }
  };
}

const isInput = (c: OsCommand): boolean => c.op === 'button' || c.op === 'move' || c.op === 'wheel' || c.op === 'ctrl';

describe('a gap in frames and a camera program that was started again are two different events', () => {
  it('A BRIEF GAP IN FRAMES (the process never went): let go at once, shown as silence, and back by the ordinary route with nobody asked', async () => {
    const r = processRig();
    await r.up();
    expect(r.rig.svc.resume()).toMatchObject({ ok: true, say: null });
    r.hold();
    expect(r.rig.inj.held.left).toBe(true);
    const from = r.rig.log.length;
    const steps = r.rig.inputs.length;

    // Nothing arrives. The process is alive and its owner hears nothing about it.
    r.rig.clock.advance(200 + GESTURE_TICK_MS);
    expect(r.rig.inj.held.left).toBe(false);
    expect(r.rig.sendsSince(from).map(releaseOf).find((reason) => reason !== null)).toBe('daemon-silent');
    r.rig.clock.advance(100);
    expect(r.procs).toHaveLength(1);
    expect(r.owners[0]!.state()).toMatchObject({ phase: 'ready', restarts: 0 });
    // Shown as silence, and NOT a pause: the phase is still `armed`, and nothing is said.
    expect(r.rig.svc.status()).toMatchObject({ phase: 'armed', fault: null, say: null });
    expect(r.rig.svc.status().indicator).toEqual({ state: 'present', reason: 'daemon-silent' });

    // The frames come back with the hand still pinched: a pinch made before the gap presses nothing.
    r.play(300, () => [hand(PINCH)]);
    expect(r.rig.downs()).toBe(1);
    expect(r.rig.inj.held.left).toBe(false);
    // It opens, is offered to the screen again, and pinches: pressed. That is the ordinary route.
    r.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    r.play(400, () => [hand(OPEN)]);
    r.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    r.play(120, () => [hand(PINCH)]);
    expect(r.rig.downs()).toBe(2);
    expect(r.rig.inj.held.left).toBe(true);
    // Nobody resumed anything, and the service never held it paused.
    expect(r.rig.inputs.filter((input) => input.resume)).toHaveLength(1);
    expect(r.rig.inputs.slice(steps).every((input) => input.facts.paused === false)).toBe(true);
    expect(r.rig.svc.status()).toMatchObject({ phase: 'armed', say: null });
  });

  it('THE DAEMON PROCESS EXITS AND IS STARTED AGAIN: let go at once, and PAUSED when it is back, with the sentence, until a person arms it', async () => {
    const r = processRig();
    await r.up();
    expect(r.rig.svc.resume().ok).toBe(true);
    r.hold();
    expect(r.rig.inj.held.left).toBe(true);
    const from = r.rig.log.length;

    // The camera program dies.
    r.procs[0]!.exit(1);
    expect(releaseOf(r.rig.log[from])).toBe('daemon-silent');
    expect(r.rig.inj.held.left).toBe(false);
    expect(r.rig.svc.status()).toMatchObject({ phase: 'fault', fault: 'daemon-lost', say: SAY_DAEMON_RESTARTING });
    // Its owner starts another (a quarter of a second later), which prints its ready line and says hello.
    r.rig.clock.advance(300);
    expect(r.procs).toHaveLength(2);
    expect(r.owners[0]!.state()).toMatchObject({ phase: 'starting', restarts: 1 });
    r.procs[1]!.ready();
    r.socks[1]!.hello();
    expect(r.owners[0]!.state().phase).toBe('ready');

    // It is back, and the service does NOT read `armed`: paused, and it says why.
    expect(SAY_DAEMON_BACK).toBe('The gesture daemon is back. Gestures are paused: resume when you are ready.');
    expect(r.rig.svc.status()).toMatchObject({ phase: 'paused', fault: null, say: SAY_DAEMON_BACK });
    expect(r.rig.svc.status().indicator?.state).toBe('paused');
    expect(r.rig.last()).toMatchObject({ phase: 'paused', say: SAY_DAEMON_BACK });

    // The hand is still there and does everything that would click and move: nothing is written but releases.
    const mark = r.rig.inj.batches.length;
    r.play(300, () => [hand(PINCH)]);
    r.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    r.play(600, (t) => [metricHand(OPEN, { at: [0.06 * t, 0, 0] })]);
    r.play(120, (t) => [metricHand(blendPose(OPEN, PINCH, t), { at: [0.06, 0, 0] })]);
    r.play(300, () => [metricHand(PINCH, { at: [0.06, 0, 0] })]);
    r.play(120, (t) => [metricHand(blendPose(PINCH, OPEN, t), { at: [0.06, 0, 0] })]);
    // Three more seconds of an open hand offered to the screen: no timer and no hand brings it back.
    r.play(3000, () => [hand(OPEN)]);
    expect(r.rig.inj.batches.slice(mark).flat().filter(isInput)).toEqual([]);
    expect(r.rig.downs()).toBe(1);
    expect(r.rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_DAEMON_BACK });
    expect(r.rig.inputs.filter((input) => input.resume)).toHaveLength(1);
    expect(r.rig.inputs[r.rig.inputs.length - 1]!.facts.paused).toBe(true);

    // A person arms it again: armed, the sentence is gone, and now the same hand presses.
    expect(r.rig.svc.resume()).toMatchObject({ ok: true, say: null });
    expect(r.rig.svc.status()).toMatchObject({ phase: 'armed', say: null });
    r.hold();
    expect(r.rig.downs()).toBe(2);
    expect(r.rig.inj.held.left).toBe(true);
  });

  it('its socket closing is the same event: the process is ended, another is started, and it comes back paused', async () => {
    const r = processRig();
    await r.up();
    expect(r.rig.svc.resume().ok).toBe(true);
    r.hold();
    const from = r.rig.log.length;
    r.socks[0]!.drop();
    expect(releaseOf(r.rig.log[from])).toBe('daemon-silent');
    expect(r.rig.inj.held.left).toBe(false);
    // The old process was told to go (its stdin closed) before another was started.
    expect(r.procs[0]!.stdinClosed).toBe(true);
    r.rig.clock.advance(300);
    expect(r.procs).toHaveLength(2);
    r.procs[1]!.ready();
    r.socks[1]!.hello();
    expect(r.rig.svc.status()).toMatchObject({ phase: 'paused', fault: null, say: SAY_DAEMON_BACK });
    r.hold();
    expect(r.rig.downs()).toBe(1);
  });

  it('a wait for a shown hand does not carry over to the restarted daemon: the motion made to it arms nothing', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.svc.resume('sentence')).toMatchObject({ ok: true, code: 'show-hand' });
    rig.daemon.emit({ kind: 'down', why: 'it exited with code 1', restarting: true });
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    expect(rig.svc.status().indicator).not.toEqual({ state: 'paused', reason: 'show-hand' });
    rig.showHandMotion();
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_DAEMON_BACK });
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
    // Asked again, of THIS daemon, and shown: armed.
    expect(rig.svc.resume('sentence')).toMatchObject({ ok: true, code: 'show-hand' });
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('armed');
  });

  it('a restart heard without its `down` (the event was missed) still ends paused', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    expect(rig.svc.status().phase).toBe('armed');
    const from = rig.log.length;
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_DAEMON_BACK });
    // The step that paused it let go: a release is the first thing the injector heard.
    expect(releaseOf(rig.log[from])).not.toBeNull();
    // The FIRST hello of a start is not a restart: that start ends paused by S2, and says nothing of the kind.
    const fresh = new Rig();
    await fresh.on();
    expect(fresh.svc.status()).toMatchObject({ phase: 'paused', say: null });
  });
});

// ── hands left out are shown, in the systems check's line for the model ─────────────────────────

describe('hands the daemon left out and hands the sanitiser dropped are shown in the check line for the model', () => {
  const MODEL = DAEMON_LINES[5]!;
  const STATUS_NOW: DaemonStatus = {
    type: 'status', t_mono_ns: 5_000_000_000, fps_color: 60, fps_depth: 60, dropped: 0, dropped_total: 0, infer_ms_p50: 6, infer_ms_p95: 9,
    pipeline_ms_p50: 9, pipeline_ms_p95: 14, depth_valid_share: 0.9, gravity: null, watch: null
  };

  it('`withHandsLeftOut` adds to line 6 and to nothing else, and nothing at all while both counts are zero', () => {
    expect(MODEL).toMatchObject({ n: 6, id: 'model' });
    expect(withHandsLeftOut(null, 3, 2)).toBeNull();
    // Zero, and a daemon that does not say: the very array that was given, untouched.
    expect(withHandsLeftOut(DAEMON_LINES, 0, 0)).toBe(DAEMON_LINES);
    expect(withHandsLeftOut(DAEMON_LINES, null, 0)).toBe(DAEMON_LINES);
    const both = withHandsLeftOut(DAEMON_LINES, 5, 2)!;
    expect(both[5]).toEqual({ ...MODEL, value: `${MODEL.value}; hands left out since the daemon started: 5 by the daemon, 2 dropped by the sanitiser` });
    expect(both.filter((_, i) => i !== 5)).toEqual(DAEMON_LINES.filter((_, i) => i !== 5));
    // The input is not written to.
    expect(DAEMON_LINES[5]!.value).toBe('mediapipe-hands, gpu, 12 ms');
    // A daemon that does not put its count on the wire is said to be one, never shown as zero.
    expect(withHandsLeftOut(DAEMON_LINES, null, 1)![5]!.value).toBe(`${MODEL.value}; hands left out since the daemon started: the daemon does not say, 1 dropped by the sanitiser`);
    expect(withHandsLeftOut(DAEMON_LINES, 4, 0)![5]!.value).toBe(`${MODEL.value}; hands left out since the daemon started: 4 by the daemon, 0 dropped by the sanitiser`);
  });

  it('the status the windows receive carries both, as they stand NOW, without a new check', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.svc.status().check?.[5]).toEqual(MODEL);
    rig.daemon.handsDropped = 2;
    expect(rig.svc.status().check?.[5]?.value).toBe(`${MODEL.value}; hands left out since the daemon started: the daemon does not say, 2 dropped by the sanitiser`);
    rig.daemon.lastStatus = { ...STATUS_NOW, hands_omitted_total: 5 };
    expect(rig.svc.status().check?.[5]?.value).toBe(`${MODEL.value}; hands left out since the daemon started: 5 by the daemon, 2 dropped by the sanitiser`);
    // And it is in what is PUSHED, not only in what is asked for.
    rig.clock.advance(1100);
    expect(rig.last().check?.[5]?.value).toMatch(/5 by the daemon, 2 dropped by the sanitiser$/);
    // Line 6 is still a pass, and nothing the service judges by changed: it arms as before.
    expect(rig.svc.status().check?.[5]?.state).toBe('pass');
    expect(rig.svc.status().say).toBeNull();
    expect(rig.svc.resume()).toMatchObject({ ok: true, say: null });
  });

  it('an answer main refused is said as that, with why, never as a daemon that did not answer (2026-12-04)', async () => {
    const rig = new Rig();
    await rig.on();
    rig.daemon.checkAnswer = null;
    rig.daemon.checkRefused = 'line 3 (camera-streams): its value is 2049 characters, over the 2048 allowed';
    await rig.svc.check();
    const said = 'The daemon answered the systems check, and SkynetOS could not read the answer: line 3 (camera-streams): its value is 2049 characters, over the 2048 allowed.';
    expect(rig.svc.status().check?.slice(0, 6).every((line) => line.state === 'fail' && line.say === said)).toBe(true);
    expect(rig.svc.status().say).toBe(`Sidecar: ${said}`);
    // Without a refusal, a ready daemon that gave nothing is still the silence it was.
    rig.daemon.checkRefused = null;
    await rig.svc.check();
    expect(rig.svc.status().say).toBe('Sidecar: The daemon did not answer the systems check in time.');
  });

  it('a failing model line is said in the daemon\'s own words: the count is not folded into the sentence', async () => {
    const rig = new Rig();
    const failing: CheckLine[] = DAEMON_LINES.map((line) => (line.n === 6 ? { n: 6, id: 'model', state: 'fail', value: 'no model loaded' } : line));
    await rig.on();
    rig.daemon.checkAnswer = { type: 'check', lines: failing, took_ms: 900 };
    await rig.svc.check();
    rig.daemon.handsDropped = 9;
    expect(rig.svc.status().say).toBe('Model: no model loaded');
    expect(rig.svc.status().check?.[5]?.value).toBe('no model loaded; hands left out since the daemon started: the daemon does not say, 9 dropped by the sanitiser');
  });

  it('END TO END, with the real owner and the real sanitiser: a frame with one hand it cannot believe, and a status with the daemon\'s own count', async () => {
    const r = processRig();
    await r.up();
    const good = hand(OPEN);
    const impossible = { ...metricHand(OPEN, { id: 2, at: [0.2, 0, 0] }), size_m: 5 };
    r.frame([good]);
    expect(r.owners[0]!.state().counters.handsDropped).toBe(0);
    expect(r.rig.svc.status().check?.[5]).toEqual(MODEL);
    // Three frames in which the second hand has a size no hand has: each frame is kept, each bad hand is dropped and counted.
    for (let i = 0; i < 3; i++) r.frame([good, impossible]);
    expect(r.owners[0]!.state().counters).toMatchObject({ handsDropped: 3, parseFailures: 0 });
    expect(r.rig.inputs.filter((input) => input.frame !== null).slice(-3).every((input) => input.frame!.hands.length === 1 && input.frame!.hands[0]!.id === good.id)).toBe(true);
    expect(r.rig.svc.status().check?.[5]?.value).toBe(`${MODEL.value}; hands left out since the daemon started: the daemon does not say, 3 dropped by the sanitiser`);
    // The daemon's one-second status, with the field it may now carry: kept by the sanitiser, shown beside ours.
    r.socks[0]!.say({ ...STATUS_NOW, hands_omitted_total: 7, something_else: 'dropped by the sanitiser as unknown' });
    expect(r.owners[0]!.state().status).toEqual({ ...STATUS_NOW, hands_omitted_total: 7 });
    expect(r.rig.svc.status().check?.[5]?.value).toBe(`${MODEL.value}; hands left out since the daemon started: 7 by the daemon, 3 dropped by the sanitiser`);
    // An older daemon's status has no such field: its count is then not known, and is not shown as 0.
    r.socks[0]!.say(STATUS_NOW);
    expect(r.owners[0]!.state().status).toEqual(STATUS_NOW);
    expect(r.rig.svc.status().check?.[5]?.value).toMatch(/the daemon does not say, 3 dropped by the sanitiser$/);
  });
});

// ── S3: the emergency stop ───────────────────────────────────────────────────────────────────────

describe('the emergency stop latches, and only a re-arm clears it, to paused (S3)', () => {
  it('registers the stop key at switch-on and lets go of it at switch-off', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.stopKeys.registered).toEqual([DEFAULT_STOP_KEY]);
    await rig.svc.setEnabled(false);
    expect(rig.stopKeys.unregistered).toEqual([DEFAULT_STOP_KEY]);
  });

  it('stopped: resume is refused, frames do nothing; re-armed: paused, then resume works', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    expect(rig.svc.status().phase).toBe('stopped');
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: SAY_STOPPED });
    rig.pinchAndHold();
    expect(rig.downs()).toBe(0);
    expect(rig.svc.status().phase).toBe('stopped');

    rig.inj.handMoves(rig.clock.now);
    const rearmed = rig.svc.rearm();
    expect(rearmed.ok).toBe(true);
    expect(rearmed.status.phase).toBe('paused');
    expect(rearmed.status.indicator).toEqual({ state: 'paused', reason: 'rearmed' });
    expect(rig.inputs.filter((input) => input.rearm)).toHaveLength(1);
    // Re-armed is not armed: the hand still does nothing.
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.commands().some((c) => c.op === 'move')).toBe(false);
    expect(rig.svc.resume().ok).toBe(true);
    expect(rig.svc.status().phase).toBe('armed');
  });

  it('the latch outlives the machine: off and on again is still stopped', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    await rig.svc.setEnabled(false);
    await rig.on();
    expect(rig.svc.status().phase).toBe('stopped');
    expect(rig.svc.resume().ok).toBe(false);
    rig.inj.handMoves(rig.clock.now);
    expect(rig.svc.rearm().status.phase).toBe('paused');
  });

  it('a re-arm with nothing latched changes nothing', async () => {
    const rig = new Rig();
    await rig.armed();
    expect(rig.svc.rearm()).toMatchObject({ ok: true, status: { phase: 'armed' } });
    expect(rig.inputs.some((input) => input.rearm)).toBe(false);
  });
});

// ── what the machine is owed ─────────────────────────────────────────────────────────────────────

describe('what the service owes the machine', () => {
  it('ticks every 50 ms with no frame at all, so silence is noticed', async () => {
    const rig = new Rig();
    await rig.on();
    const before = rig.inputs.length;
    rig.clock.advance(1000);
    const ticks = rig.inputs.slice(before);
    expect(ticks).toHaveLength(1000 / GESTURE_TICK_MS);
    expect(ticks.every((input) => input.frame === null)).toBe(true);
    expect(ticks.every((input) => input.atMs > T0)).toBe(true);
  });

  it('armed, 200 ms without a frame is read as silence (daemon-silent): shown, and not a pause', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    expect(rig.svc.status().phase).toBe('armed');
    rig.clock.advance(200 + GESTURE_TICK_MS);
    // Since 2026-11-30 silence lets go and waits; it no longer latches a pause that needs a person.
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
    expect(rig.svc.status().phase).toBe('armed');
    expect(rig.inj.held).toEqual({ left: false, right: false, ctrl: false });
  });

  it('liveness is "a message arrived": messages the sanitiser refused reach the machine as `alive`, and are not silence', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    // A second in which the daemon talks on every tick and not one message is a usable frame.
    const from = rig.inputs.length;
    for (let ms = 0; ms < 1000; ms += GESTURE_TICK_MS) {
      rig.daemon.messages += 3;
      rig.clock.advance(GESTURE_TICK_MS);
    }
    const ticks = rig.inputs.slice(from);
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.every((input) => input.frame === null && input.alive === true)).toBe(true);
    expect(rig.published.some((s) => s.indicator?.reason === 'daemon-silent')).toBe(false);
    expect(rig.svc.status().phase).toBe('armed');
    // It stops talking: the very next ticks carry no `alive`, and 200 ms later that is silence.
    const quiet = rig.inputs.length;
    rig.clock.advance(200 + GESTURE_TICK_MS);
    expect(rig.inputs.slice(quiet).some((input) => input.alive === true)).toBe(false);
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
    // A frame is a frame: it is never also marked `alive`.
    rig.engage();
    expect(rig.inputs.filter((input) => input.frame !== null).every((input) => input.alive === undefined)).toBe(true);
  });

  it('hands the machine `report: null` when the injector\'s last report is older than 300 ms', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.frame([hand(OPEN)]);
    expect(rig.inputs[rig.inputs.length - 1]!.report).not.toBeNull();
    rig.reporting = false;
    rig.play(INJECT_REPORT_STALE_MS - 80, () => [hand(OPEN)]);
    expect(rig.inputs[rig.inputs.length - 1]!.report).not.toBeNull();
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.inputs[rig.inputs.length - 1]!.report).toBeNull();
    expect(rig.svc.status().injector).toBeNull();
    // One new report and it is believed again.
    rig.inj.report();
    rig.frame([hand(OPEN)]);
    expect(rig.inputs[rig.inputs.length - 1]!.report).not.toBeNull();
  });

  it('an injector that comes up mid-pinch presses nothing for the pinch already made', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    expect(rig.downs()).toBe(1);

    // The helper dies while the button is down; the hand stays pinched throughout.
    rig.inj.die();
    rig.play(400, () => [hand(PINCH)]);
    // Nothing was written to a helper that was not there, and nothing was believed pressed.
    expect(rig.inj.refused.flat().some((c) => c.op === 'button' && c.down)).toBe(false);
    expect(rig.inputs.slice(-5).every((input) => input.report === null)).toBe(true);

    // The new helper says hello and reports, mid-pinch.
    rig.inj.comeBack();
    rig.play(600, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(1);
    expect(rig.inj.held.left).toBe(false);

    // Open, and pinch again: that one is a press.
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(400, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(2);
  });

  it('measures decide latency: socket message in to batch handed over, p50 and p95 of the last second', async () => {
    const rig = new Rig();
    await rig.armed();
    expect(rig.svc.status().decideMs).toBeNull();
    for (let cost = 1; cost <= 10; cost++) {
      rig.clock.cost = cost;
      rig.frame([hand(OPEN)]);
    }
    expect(rig.svc.status().decideMs).toEqual({ p50: 5, p95: 10 });
    // A second later with no frames, there is nothing to report.
    rig.reporting = true;
    rig.clock.advance(1100);
    expect(rig.svc.status().decideMs).toBeNull();
  });

  it('pushes the calibration to the daemon with the wrist from settings, and line 10 passes', async () => {
    const calibration: DaemonCalibration = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0], box: [0.3, 0.2, 0.25], desk_y: -0.2,
      keyboard: null, hand_size_m: { left: null, right: 0.19 }
    };
    const rig = new Rig({ calibration: { calibration, serial: 'CP1234', madeAt: null }, gesture: { watch: { wrist: 'left' } } });
    await rig.on();
    expect(rig.daemon.calibrations).toEqual([{ ...calibration, watch_wrist: 'left' }]);
    expect(rig.svc.status().check?.[9]).toMatchObject({ n: 10, state: 'pass' });
    // And the machine is given it as a fact.
    rig.clock.advance(GESTURE_TICK_MS);
    expect(rig.inputs[rig.inputs.length - 1]!.facts.calibration).toEqual(calibration);

    const other = new Rig({ calibration: { calibration, serial: 'OTHER', madeAt: null } });
    await other.on();
    expect(other.svc.status().check?.[9]).toMatchObject({ n: 10, state: 'fail' });
    // The default wrist is William's answer: the right.
    expect(other.daemon.calibrations[0]?.watch_wrist).toBe('right');
  });
});

// ── S4: the real mouse wins ──────────────────────────────────────────────────────────────────────

describe('the real mouse wins (S4)', () => {
  it('a hand on the real mouse, as the injector reports it, yields the pointer and lets go', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    expect(rig.inj.held.left).toBe(true);
    // The injector's hook saw a mouse event that was not injected, just now.
    rig.reporting = false;
    rig.inj.report({ physicalAt: rig.clock.now });
    rig.frame([hand(PINCH)]);
    // Moved onto the service's own clock: an event that had just happened is "now", one frame ago.
    expect(rig.inputs[rig.inputs.length - 1]!.report?.physicalAt).toBeCloseTo(rig.inputs[rig.inputs.length - 1]!.atMs - FRAME, 6);
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
    expect(rig.inj.held.left).toBe(false);
    // For the next second the hand moves nothing.
    const moves = rig.commands().filter((c) => c.op === 'move').length;
    rig.reporting = true;
    rig.play(500, (t) => [metricHand(OPEN, { at: [0.05 * t, 0, 0] })]);
    expect(rig.commands().filter((c) => c.op === 'move').length).toBe(moves);
  });
});

// ── S6: a gesture never approves ─────────────────────────────────────────────────────────────────

describe('a confirmation window is never pressed (S6)', () => {
  it('the window\'s rectangle reaches the machine on every step, and a pinch over it is swallowed', async () => {
    const rig = new Rig();
    await rig.armed();
    // The cursor is at 960,540 on the primary: the confirmation opens right under it.
    const rect: PixelRect = { x: 760, y: 440, width: 400, height: 200 };
    rig.confirmRects = () => [rect];
    rig.pinchAndHold();
    expect(rig.inputs[rig.inputs.length - 1]!.facts.confirmRects).toEqual([rect]);
    expect(rig.downs()).toBe(0);
    expect(rig.inj.held.left).toBe(false);

    // The window closes; open, pinch: now it is a press.
    rig.confirmRects = () => [];
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(300, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(1);
  });

  it('fails closed: if the windows cannot be read, no press is allowed anywhere', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.confirmRects = () => { throw new Error('the window list is gone'); };
    rig.pinchAndHold();
    expect(rig.downs()).toBe(0);
    expect(rig.log.filter((line) => line.startsWith('log the confirmation windows could not be read'))).toHaveLength(1);
  });
});

// ── S6, the native box: nothing is pressed anywhere while one is open ────────────────────────────

describe('a native confirmation box: nothing is pressed anywhere while it is open (S6)', () => {
  it('opening mid-pinch lets go at once and blocks; the indicator says why', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    expect(rig.inj.held.left).toBe(true);
    const from = rig.log.length;

    // Windows draws a yes/no somewhere nobody here can read. The module that raised it says so.
    rig.nativeQuestion = () => true;
    rig.svc.questionChanged();
    expect(releaseOf(rig.log[from])).toBe('blocked-window');
    expect(rig.inj.held.left).toBe(false);
    expect(rig.inputs[rig.inputs.length - 1]!.facts.nativeQuestion).toBe(true);
    expect(rig.svc.status()).toMatchObject({ phase: 'armed', indicator: { state: 'present', reason: 'confirmation-open' } });

    // While it is open: the hand opens, pinches, drags, makes a peace sign. Nothing at all is sent.
    const before = rig.commands().length;
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(300, (t) => [metricHand(OPEN, { at: [0.06 * t, 0, 0] })]);
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(300, () => [hand(PINCH)]);
    rig.play(600, () => [hand(POSES.peace)]);
    const during = rig.commands().slice(before);
    expect(during.filter((c) => c.op === 'button' || c.op === 'ctrl' || c.op === 'move' || c.op === 'wheel')).toEqual([]);
    expect(rig.downs()).toBe(1);
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'confirmation-open' });
  });

  it('without the notification it is still let go at the very next step: the fact is read every step', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    rig.nativeQuestion = () => true;
    rig.frame([hand(PINCH)]);
    expect(rig.inj.held.left).toBe(false);
    expect(rig.commands()[rig.commands().length - 1]).toEqual({ op: 'release', reason: 'blocked-window' });
  });

  it('closing it does not re-press: the pinch held through it is not a click', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    rig.nativeQuestion = () => true;
    rig.svc.questionChanged();
    rig.play(500, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(1);

    // He answered it with the real mouse; it is gone. The hand is still pinched.
    rig.nativeQuestion = () => false;
    rig.svc.questionChanged();
    rig.play(800, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(1);
    expect(rig.inj.held.left).toBe(false);

    // Open, then pinch: now it is a press again, with no resume needed (it was a veto, not a pause).
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(400, () => [hand(OPEN)]);
    expect(rig.svc.status().indicator?.state).toBe('engaged');
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(2);
    expect(rig.inputs.filter((input) => input.resume)).toHaveLength(1);
  });

  it('one that opens while the hand is only pointing stops the pointer too, and a pinch then is swallowed', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    const from = rig.log.length;
    rig.nativeQuestion = () => true;
    rig.svc.questionChanged();
    // Nothing was held, and the release is said anyway.
    expect(releaseOf(rig.log[from])).toBe('blocked-window');
    rig.pinchAndHold();
    expect(rig.downs()).toBe(0);
    expect(rig.commands().some((c) => c.op === 'move')).toBe(false);
  });

  it('fails closed: if whether one is open cannot be read, it is treated as open', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.nativeQuestion = () => { throw new Error('the module is gone'); };
    rig.pinchAndHold();
    expect(rig.downs()).toBe(0);
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'confirmation-open' });
    expect(rig.log.filter((line) => line.startsWith('log whether a native confirmation is open could not be read'))).toHaveLength(1);
  });

  it('paused, a native box changes nothing and sends nothing but what pause already sent', async () => {
    const rig = new Rig();
    await rig.on();
    rig.nativeQuestion = () => true;
    rig.svc.questionChanged();
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.commands().every((c) => c.op === 'release')).toBe(true);
  });

  it('the themed window still behaves as before: only its own rectangle is refused', async () => {
    const rig = new Rig();
    await rig.armed();
    // A themed confirmation far from the cursor (on the left display): the hand still clicks here.
    rig.confirmRects = () => [{ x: -1500, y: 400, width: 400, height: 200 }];
    rig.pinchAndHold();
    expect(rig.downs()).toBe(1);
    expect(rig.inputs[rig.inputs.length - 1]!.facts.nativeQuestion).toBe(false);
    expect(rig.svc.status().indicator?.reason).not.toBe('confirmation-open');
  });
});

describe('the machine and the native-question fact (packages/shared/gesture-os.ts)', () => {
  const T = 1_795_000_000_000;
  const report = (held: HeldState): InjectReport => ({ held, cursor: { x: 960, y: 540 }, physicalAt: null, blocked: false, desktop: DESK, sent: 0, failed: 0 });

  function drive(question: (i: number) => boolean | undefined): { commands: OsCommand[]; reasons: (string | null)[]; misfires: string[] } {
    const machine = createOsControl();
    const held: HeldState = { left: false, right: false, ctrl: false };
    const commands: OsCommand[] = [];
    const reasons: (string | null)[] = [];
    const misfires: string[] = [];
    // 400 ms open, 120 ms closing, then pinched: 90 frames in all.
    for (let i = 0; i < 90; i++) {
      const at = T + i * FRAME;
      const ms = i * FRAME;
      const pose = ms < 400 ? OPEN : ms < 520 ? blendPose(OPEN, PINCH, (ms - 400) / 120) : PINCH;
      const native = question(i);
      const out = machine.step({
        atMs: at,
        frame: metricFrame({ seq: i, tMs: ms, hands: [hand(pose)] }),
        report: report({ ...held }),
        facts: { enabled: true, paused: false, emergencyStop: false, confirmRects: [], calibration: null, ...(native === undefined ? {} : { nativeQuestion: native }) },
        ...(i === 0 ? { resume: true } : {})
      });
      for (const c of out.commands) {
        commands.push(c);
        if (c.op === 'button' && c.button === 'left') held.left = c.down;
        if (c.op === 'release') held.left = false;
      }
      for (const e of out.events) if (e.type === 'misfireSuppressed') misfires.push(e.reason);
      reasons.push(out.indicator.reason);
    }
    return { commands, reasons, misfires };
  }

  it('absent or false, the fact changes nothing: the same commands as before it existed', () => {
    const absent = drive(() => undefined);
    const off = drive(() => false);
    expect(off.commands).toEqual(absent.commands);
    expect(absent.commands.filter((c) => c.op === 'button' && c.down)).toHaveLength(1);
    expect(absent.reasons).not.toContain('confirmation-open');
  });

  it('true from the start: the hand never engages and never presses', () => {
    const open = drive(() => true);
    expect(open.commands.filter((c) => c.op !== 'release')).toEqual([]);
    expect(open.reasons[open.reasons.length - 1]).toBe('confirmation-open');
  });

  it('true once the button is down: the very next step is a release, in front of everything', () => {
    // The press lands near frame 31 (520 ms); the box opens at frame 40.
    const run = drive((i) => i >= 40);
    const down = run.commands.findIndex((c) => c.op === 'button' && c.down);
    expect(down).toBeGreaterThanOrEqual(0);
    const after = run.commands.slice(down + 1).filter((c) => c.op !== 'heartbeat');
    expect(after[0]).toEqual({ op: 'release', reason: 'blocked-window' });
    expect(after.slice(1)).toEqual([]);
    expect(run.reasons[40]).toBe('confirmation-open');
  });
});

// ── idle: the model stops when nobody is there ───────────────────────────────────────────────────

describe('the daemon is idled when nobody is at the desk, and woken the moment somebody is', () => {
  /** Thirty frames a second with nobody in them, as the daemon sends in idle (and when the desk is empty). */
  const empty = (rig: Rig, ms: number, presence = false): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += 1000 / 30) {
      rig.clock.advance(1000 / 30);
      rig.daemon.deliver(metricFrame({ seq: 100_000 + Math.round(rig.clock.mono), tMs: rig.clock.mono, hands: [], presence }), rig.clock.mono);
    }
  };

  it('sends `idle` only after ten full seconds of nobody, and `active` on the first frame with presence', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    expect(rig.daemon.modes).toEqual([]);

    empty(rig, 9_800);
    expect(rig.daemon.modes).toEqual([]);
    empty(rig, 400);
    expect(rig.daemon.modes).toEqual(['idle']);
    // It stays idle without saying so again.
    empty(rig, 5_000);
    expect(rig.daemon.modes).toEqual(['idle']);

    // Depth alone says somebody is there (an idle frame has no hands): active, at once.
    empty(rig, 34, true);
    expect(rig.daemon.modes).toEqual(['idle', 'active']);
  });

  it('idle frames keep the machine awake: thirty a second is not silence, and it stays armed', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    empty(rig, 30_000);
    expect(rig.daemon.modes).toEqual(['idle']);
    expect(rig.svc.status().phase).toBe('armed');
    expect(rig.svc.status().indicator?.state).toBe('asleep');
    expect(rig.published.some((s) => s.indicator?.reason === 'daemon-silent')).toBe(false);
    // And a hand that comes back drives again, with no resume.
    rig.engage();
    expect(rig.daemon.modes).toEqual(['idle', 'active']);
    rig.play(300, (t) => [metricHand(OPEN, { at: [0.05 * t, 0, 0] })]);
    expect(rig.commands().some((c) => c.op === 'move')).toBe(true);
  });

  it('hysteresis: presence that flickers costs at most one idle in ten seconds', async () => {
    const rig = new Rig();
    await rig.armed();
    empty(rig, 10_200);
    expect(rig.daemon.modes).toEqual(['idle']);
    // One frame of presence every two seconds for twenty seconds.
    for (let i = 0; i < 10; i++) {
      empty(rig, 34, true);
      empty(rig, 2_000);
    }
    expect(rig.daemon.modes).toEqual(['idle', 'active']);
    empty(rig, 10_200);
    expect(rig.daemon.modes).toEqual(['idle', 'active', 'idle']);
  });

  it('paused as well: an empty desk idles the model whether or not gestures are armed', async () => {
    const rig = new Rig({ idleAfterMs: 2_000 });
    await rig.on();
    empty(rig, 2_200);
    expect(rig.daemon.modes).toEqual(['idle']);
    // A resume wants the model: active first, then armed.
    expect(rig.svc.resume().ok).toBe(true);
    expect(rig.daemon.modes).toEqual(['idle', 'active']);
  });

  it('a check runs with the model running, and a request that went nowhere is asked again', async () => {
    const rig = new Rig({ idleAfterMs: 2_000 });
    await rig.on();
    empty(rig, 2_200);
    expect(rig.daemon.modes).toEqual(['idle']);
    await rig.svc.check();
    expect(rig.daemon.modes).toEqual(['idle', 'active']);

    rig.daemon.takesMode = false;
    empty(rig, 2_200);
    expect(rig.daemon.modes).toEqual(['idle', 'active']);
    rig.daemon.takesMode = true;
    empty(rig, 100);
    expect(rig.daemon.modes).toEqual(['idle', 'active', 'idle']);
  });

  it('a daemon that restarted is active again, and is told nothing it already is', async () => {
    const rig = new Rig({ idleAfterMs: 2_000 });
    await rig.on();
    empty(rig, 2_200);
    expect(rig.daemon.modes).toEqual(['idle']);
    rig.daemon.emit({ kind: 'down', why: 'it exited', restarting: true });
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    empty(rig, 1_000, true);
    expect(rig.daemon.modes).toEqual(['idle']);
    empty(rig, 2_200);
    expect(rig.daemon.modes).toEqual(['idle', 'idle']);
  });
});

// ── the watch: how it is worn, and how hard it ticks ─────────────────────────────────────────────

describe('the watch setting reaches the daemon', () => {
  it('says how the watch is worn on connect, with William\'s answers as the defaults', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.daemon.watches).toEqual([{ wrist: 'right', buttons: 'body' }]);
  });

  it('says it again when the setting changes, and only then', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { wrist: 'left', buttons: 'hand' } } });
    await rig.on();
    expect(rig.daemon.watches).toEqual([{ wrist: 'left', buttons: 'hand' }]);
    const status = { type: 'status' } as never;
    for (let i = 0; i < 5; i++) rig.daemon.emit({ kind: 'status', status });
    expect(rig.daemon.watches).toHaveLength(1);

    rig.gesture = { os: { enabled: true }, watch: { wrist: 'right', buttons: 'hand' } };
    rig.daemon.emit({ kind: 'status', status });
    expect(rig.daemon.watches).toEqual([{ wrist: 'left', buttons: 'hand' }, { wrist: 'right', buttons: 'hand' }]);
    rig.daemon.emit({ kind: 'status', status });
    expect(rig.daemon.watches).toHaveLength(2);
  });

  it('says it again to a daemon that restarted, before the calibration', async () => {
    const calibration: DaemonCalibration = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0], box: [0.3, 0.2, 0.25], desk_y: -0.2,
      keyboard: null, hand_size_m: { left: null, right: 0.19 }
    };
    const rig = new Rig({ calibration: { calibration, serial: null, madeAt: null } });
    await rig.on();
    rig.daemon.emit({ kind: 'down', why: 'it exited', restarting: true });
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    expect(rig.daemon.watches).toEqual([{ wrist: 'right', buttons: 'body' }, { wrist: 'right', buttons: 'body' }]);
    expect(rig.daemon.calibrations).toHaveLength(2);
  });

  function click(rig: Rig): void {
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(100, () => [hand(PINCH)]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(100, () => [hand(OPEN)]);
  }

  it('passes `gesture.watch.hapticStrength` with every tick', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 220 } } });
    rig.watch = WATCH_ON;
    await rig.armed();
    click(rig);
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: 220 }]);
    // Edited while it runs: the next tick carries the new figure.
    rig.gesture = { os: { enabled: true }, watch: { hapticStrength: 90 } };
    click(rig);
    expect(rig.daemon.hapticCalls[1]).toEqual({ pattern: 'tick', strength: 90 });
  });

  it('with no strength set, none is handed over: the pattern keeps its own', async () => {
    const rig = new Rig();
    rig.watch = WATCH_ON;
    await rig.armed();
    click(rig);
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: null }]);
  });
});

// ── the watch ticks: on the desktop too, in the vocabulary of 2026-11-30 ────────────────────────

describe('the watch ticks where a mouse would have clicked, and only when a watch is streaming', () => {
  /** The real machine's own events since step `from`, by name, in order: what the service was handed. */
  const eventsOf = (rig: Rig, from: number): string[] => rig.outputs.slice(from).flatMap((out) => out.events.map((event) => event.type));

  it('the default vocabulary is the new one: the left button is the two-finger tap, the right click is the fist', () => {
    expect(DEFAULT_OS_CONFIG.vocabulary).toBe('v2');
    expect(PINCH).toBe(METRIC_POSES.pinch2);
  });

  it('THE TWO-FINGER TAP: one tick, at the click, carrying the strength', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 200 } } });
    rig.watch = WATCH_ON;
    await rig.armed();
    const from = rig.inputs.length;
    rig.engage();
    // Index and middle to the thumb and away again: a tap.
    rig.play(120, (t) => [hand(blendPose(OPEN, METRIC_POSES.pinch2, t))]);
    rig.play(60, () => [hand(METRIC_POSES.pinch2)]);
    rig.play(120, (t) => [hand(blendPose(METRIC_POSES.pinch2, OPEN, t))]);
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.commands().filter((c) => c.op === 'button')).toEqual([{ op: 'button', button: 'left', down: true }, { op: 'button', button: 'left', down: false }]);
    expect(eventsOf(rig, from).filter((name) => name === 'click' || name === 'press')).toEqual(['press', 'click']);
    // The press itself is silent; the click is the tick.
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: 200 }]);
  });

  it('the same tap made as a pen is held (ring and little finger already folded) ticks too', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 200 } } });
    rig.watch = WATCH_ON;
    await rig.armed();
    const CURLED_OPEN: HandPose = { ...OPEN, ring: POSES.fist.ring, pinky: POSES.fist.pinky };
    rig.play(400, () => [hand(OPEN)]);
    rig.play(200, (t) => [hand(blendPose(OPEN, CURLED_OPEN, t))]);
    rig.play(300, () => [hand(CURLED_OPEN)]);
    rig.play(120, (t) => [hand(blendPose(CURLED_OPEN, METRIC_POSES.pinch2Curled, t))]);
    rig.play(80, () => [hand(METRIC_POSES.pinch2Curled)]);
    rig.play(120, (t) => [hand(blendPose(METRIC_POSES.pinch2Curled, CURLED_OPEN, t))]);
    rig.play(300, () => [hand(CURLED_OPEN)]);
    expect(rig.downs()).toBe(1);
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: 200 }]);
  });

  it('A DRAG: one tick as it starts, none as it ends', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 200 } } });
    rig.watch = WATCH_ON;
    await rig.armed();
    const from = rig.inputs.length;
    rig.pinchAndHold();
    expect(rig.daemon.hapticCalls).toEqual([]);
    // The pinched hand travels: the button stays down and the cursor follows.
    rig.play(400, (t) => [metricHand(PINCH, { at: [0.08 * t, 0, 0] })]);
    expect(rig.inj.held.left).toBe(true);
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: 200 }]);
    rig.play(120, (t) => [metricHand(blendPose(PINCH, OPEN, t), { at: [0.08, 0, 0] })]);
    rig.play(200, () => [metricHand(OPEN, { at: [0.08, 0, 0] })]);
    expect(rig.inj.held.left).toBe(false);
    const names = eventsOf(rig, from).filter((name) => name === 'dragStart' || name === 'dragEnd' || name === 'click');
    expect(names).toEqual(['dragStart', 'dragEnd']);
    expect(rig.daemon.hapticCalls).toHaveLength(1);
  });

  it('THE FIST: one tick at the right click, carrying the strength', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 140 } } });
    rig.watch = WATCH_ON;
    await rig.armed();
    const from = rig.inputs.length;
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, POSES.fist, t))]);
    rig.play(900, () => [hand(POSES.fist)]);
    expect(rig.commands().filter((c) => c.op === 'button')).toEqual([{ op: 'button', button: 'right', down: true }, { op: 'button', button: 'right', down: false }]);
    expect(eventsOf(rig, from).filter((name) => name === 'rightClick' || name === 'click')).toEqual(['rightClick']);
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: 140 }]);
    // Held on, the fist is one right click and one tick.
    rig.play(600, () => [hand(POSES.fist)]);
    expect(rig.daemon.hapticCalls).toHaveLength(1);
  });

  it('NO WATCH STREAMING, NOTHING IS SENT: the same tap, drag and fist ask the daemon for nothing', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 200 } } });
    expect(rig.watch).toBeNull();
    await rig.armed();
    const from = rig.inputs.length;
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(60, () => [hand(PINCH)]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(600, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, POSES.fist, t))]);
    rig.play(900, () => [hand(POSES.fist)]);
    // They happened: the buttons went down and up, and the machine said so.
    expect(eventsOf(rig, from).filter((name) => name === 'click' || name === 'rightClick')).toEqual(['click', 'rightClick']);
    expect(rig.commands().filter((c) => c.op === 'button')).toHaveLength(4);
    // And the daemon was asked for no tick at all: `haptic` was never called.
    expect(rig.daemon.hapticCalls).toEqual([]);
  });

  it('a watch block that reports no samples arriving is not a stream; and one that stops streaming stops the ticks at once', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 200 } } });
    rig.watch = { ...WATCH_ON, rate_hz: 0 };
    await rig.armed();
    const tap = (): void => {
      rig.play(400, () => [hand(OPEN)]);
      rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
      rig.play(60, () => [hand(PINCH)]);
      rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
      rig.play(200, () => [hand(OPEN)]);
    };
    tap();
    expect(rig.downs()).toBe(1);
    expect(rig.daemon.hapticCalls).toEqual([]);
    // It starts streaming: the next tap ticks.
    rig.watch = WATCH_ON;
    tap();
    expect(rig.daemon.hapticCalls).toEqual([{ pattern: 'tick', strength: 200 }]);
    // It goes (taken off, out of range): the frames say `watch: null`, and the tap after that is silent.
    rig.watch = null;
    tap();
    expect(rig.downs()).toBe(3);
    expect(rig.daemon.hapticCalls).toHaveLength(1);
  });

  it('a tick that could not be sent changes nothing: the click was a click', async () => {
    const rig = new Rig();
    rig.watch = WATCH_ON;
    await rig.armed();
    rig.daemon.takesHaptic = false;
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(60, () => [hand(PINCH)]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.commands().filter((c) => c.op === 'button')).toHaveLength(2);
    expect(rig.svc.status().phase).toBe('armed');
  });

  it('paused, or with the hands in the Workbench, the desktop machine clicks nothing and so ticks nothing', async () => {
    const rig = new Rig({ gesture: { os: { enabled: false }, watch: { hapticStrength: 200 } } });
    rig.watch = WATCH_ON;
    await rig.on();
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.svc.setRoute('workbench');
    rig.play(400, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    expect(rig.daemon.hapticCalls).toEqual([]);
  });
});

// ── the status contract: fault codes, the thresholds, the dwell ──────────────────────────────────

describe('the status says which fault, which thresholds, and how far through the dwell', () => {
  it('a daemon that was launched and did not become ready is `not-starting`', async () => {
    const rig = new Rig({ starts: [{ ok: false, say: 'The gesture daemon did not start: it exited with code 3 before it was ready.' }] });
    const reply = await rig.svc.setEnabled(true);
    expect(reply.status).toMatchObject({ phase: 'fault', fault: 'not-starting' });
  });

  it('the camera not on the bus is `camera-missing`: everything stays up, nothing arms, and it clears by itself', async () => {
    const rig = new Rig({ starts: [{ ok: true, hello: { ...HELLO, device: null } }] });
    await rig.on();
    expect(rig.svc.status()).toMatchObject({ phase: 'fault', fault: 'camera-missing', say: SAY_CAMERA_MISSING });
    expect(rig.svc.active()).toBe(true);
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: SAY_CAMERA_MISSING });
    // The daemon found it and says hello again: paused, as every start is.
    rig.daemon.emit({ kind: 'hello', hello: HELLO });
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', fault: null });
    expect(rig.last().phase).toBe('paused');
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('a camera that leaves the bus while armed lets go and pauses, and its return does not resume', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    expect(rig.inj.held.left).toBe(true);
    const from = rig.log.length;
    rig.daemon.emit({ kind: 'hello', hello: { ...HELLO, device: null } });
    expect(releaseOf(rig.log[from])).toBe('paused');
    expect(rig.inj.held.left).toBe(false);
    expect(rig.svc.status()).toMatchObject({ phase: 'fault', fault: 'camera-missing' });
    rig.daemon.emit({ kind: 'hello', hello: HELLO });
    expect(rig.svc.status().phase).toBe('paused');
  });

  it('carries the pinch thresholds in force, from the machine\'s own config', async () => {
    const rig = new Rig();
    expect(rig.svc.status().pinch).toBeNull();
    await rig.on();
    expect(rig.svc.status().pinch).toEqual({ on: DEFAULT_OS_CONFIG.pinchOn, off: DEFAULT_OS_CONFIG.pinchOff });
  });

  it('the dwell rises from 0 toward 1 while a fist is held still, and is gone when the click fires', async () => {
    // The right click is a held FIST since 2026-11-30 (it was a peace sign); the dwell it fills is the same ring.
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    expect(rig.svc.status().progress).not.toHaveProperty('dwell');
    const seen: number[] = [];
    let fired = -1;
    const before = rig.commands().length;
    // Open to a fist over 120 ms, then held still for 600.
    rig.play(120, (t) => [hand(blendPose(OPEN, POSES.fist, t))]);
    for (let i = 0; i < 36; i++) {
      rig.frame([hand(POSES.fist)]);
      const dwell = rig.inputs.length ? rig.svc.status().progress?.dwell : undefined;
      if (rig.commands().slice(before).some((c) => c.op === 'button' && c.button === 'right') && fired === -1) fired = i;
      if (fired === -1 && dwell !== undefined) seen.push(dwell);
      if (fired === i) expect(dwell).toBeUndefined();
    }
    expect(fired).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(5);
    // It only ever rises, it starts near nothing and ends near whole, and it never leaves 0..1.
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(seen[0]!).toBeLessThan(0.25);
    expect(seen[seen.length - 1]!).toBeGreaterThan(0.8);
    expect(seen.every((value) => value > 0 || value === 0) && seen.every((value) => value <= 1)).toBe(true);
    // One right click, down and up in one batch; and after it the ring stays empty until the hand opens.
    expect(rig.commands().filter((c) => c.op === 'button' && c.button === 'right')).toEqual([
      { op: 'button', button: 'right', down: true }, { op: 'button', button: 'right', down: false }
    ]);
    rig.play(300, () => [hand(POSES.fist)]);
    expect(rig.svc.status().progress).not.toHaveProperty('dwell');
  });
});

// ── the indicator must be on screen whenever hands can move the mouse ────────────────────────────

describe('the indicator is on screen whenever hands can move the mouse', () => {
  it('switching on, from anywhere, puts the JARVIS window on screen', async () => {
    const rig = new Rig();
    expect(rig.indicatorShown).toBe(0);
    await rig.on();
    expect(rig.indicatorShown).toBe(1);
    // The launch with the switch on in the file does the same.
    const launched = new Rig({ gesture: { os: { enabled: true } } });
    const pending = launched.svc.restore();
    await settle();
    launched.inj.report();
    await settle();
    await pending;
    expect(launched.indicatorShown).toBe(1);
  });

  it('closed or minimised while ARMED: let go first, pause, and say why', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    expect(rig.inj.held.left).toBe(true);
    const from = rig.log.length;
    rig.svc.indicatorHidden();
    expect(releaseOf(rig.log[from])).toBe('paused');
    expect(rig.inj.held.left).toBe(false);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_INDICATOR_GONE });
    expect(rig.last()).toMatchObject({ phase: 'paused', say: SAY_INDICATOR_GONE });
    // The hand does nothing now.
    rig.play(300, (t) => [metricHand(OPEN, { at: [0.05 * t, 0, 0] })]);
    expect(rig.inj.held.left).toBe(false);
  });

  it('closed while paused: nothing to release, nothing said, the window may be put away', async () => {
    const rig = new Rig();
    await rig.on();
    const from = rig.log.length;
    rig.svc.indicatorHidden();
    expect(rig.sendsSince(from)).toEqual([]);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: null });
  });

  it('resume puts it back on screen first, and does not arm if it cannot', async () => {
    const rig = new Rig();
    await rig.on();
    rig.indicatorCanShow = false;
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: SAY_NO_INDICATOR, status: { phase: 'paused' } });
    rig.indicatorCanShow = true;
    const shown = rig.indicatorShown;
    expect(rig.svc.resume().ok).toBe(true);
    expect(rig.indicatorShown).toBe(shown + 1);
  });
});

// ── a sentence: arm, pause, check, and stop (services/voice-only.ts, index.ts) ───────────────────

describe('what a sentence may ask of gesture control, carried out in main', () => {
  const api = (rig: Rig): GestureVoiceApi => ({ status: () => rig.svc.status(), resume: () => rig.svc.resume(), pause: () => rig.svc.pause(), check: () => rig.svc.check() });

  it('"gesture mode": the spoken reply is what really happened', async () => {
    const off = new Rig();
    const refused = await carryOutGestureVoice('arm', api(off));
    expect(refused).toMatchObject({ ok: false, called: null });
    expect(refused.say).toMatch(/switched off/);
    expect(off.svc.status().phase).toBe('off');
    // A sentence did not flip the switch.
    expect(off.writes).toEqual([]);

    const rig = new Rig();
    await rig.on();
    const armed = await carryOutGestureVoice('arm', api(rig));
    expect(armed).toMatchObject({ ok: true, called: 'resume' });
    expect(rig.svc.status().phase).toBe('armed');

    // Refused by main, and he says main's reason.
    const blocked = new Rig({ displays: [PRIMARY] });
    await blocked.on();
    const no = await carryOutGestureVoice('arm', api(blocked));
    expect(no.ok).toBe(false);
    expect(no.say).toMatch(/Input path/);
    expect(blocked.svc.status().phase).toBe('paused');
  });

  it('"pause gestures" and "check gestures"', async () => {
    const rig = new Rig();
    await rig.armed();
    const paused = await carryOutGestureVoice('pause', api(rig));
    expect(paused).toMatchObject({ ok: true, called: 'pause' });
    expect(rig.svc.status().phase).toBe('paused');
    const checked = await carryOutGestureVoice('check', api(rig));
    expect(checked).toMatchObject({ ok: true, called: 'check' });
    expect(checked.say.length).toBeGreaterThan(0);
  });

  it('"stop": armed hands are paused and that is said; not armed, nothing is asked or said', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    const from = rig.log.length;
    const also = await pauseIfArmed(api(rig));
    expect(also).toBe('paused');
    expect(STOP_ALSO_SAY[also]).toBe('Gestures paused.');
    expect(releaseOf(rig.log[from])).toBe('paused');
    expect(rig.inj.held.left).toBe(false);
    const again = rig.log.length;
    expect(await pauseIfArmed(api(rig))).toBe('idle');
    expect(rig.sendsSince(again)).toEqual([]);
  });

  it('a stopped machine is not re-armed by a sentence: there is no way to ask', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    const tried = await carryOutGestureVoice('arm', api(rig));
    expect(tried.ok).toBe(false);
    expect(rig.svc.status().phase).toBe('stopped');
    expect(Object.keys(api(rig)).sort()).toEqual(['check', 'pause', 'resume', 'status']);
  });

  it('main hands a sentence exactly those four, and voice-only and the turn engine use them', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const service = readFileSync(resolve(__dirname, '../src/main/services/gesture-os.ts'), 'utf8');
    const exported = service.slice(service.indexOf('export const gestureVoiceApi = {'), service.indexOf('};', service.indexOf('export const gestureVoiceApi = {')));
    expect(exported.match(/^\s{2}(\w+):/gm)?.map((line) => line.trim().replace(':', ''))).toEqual(['status', 'resume', 'pause', 'check']);
    expect(exported).not.toMatch(/setEnabled|rearm/);

    const voiceOnly = readFileSync(resolve(__dirname, '../src/main/services/voice-only.ts'), 'utf8');
    // The three requests are carried out in main, and "stop" and "manual control off" pause armed hands.
    expect(voiceOnly).toContain("if (intent.control.op === 'gesture') {");
    expect(voiceOnly).toContain('carryOutGestureVoice(intent.control.request, gestureVoiceApi,');
    expect(voiceOnly.match(/alsoPauseGestures\(route\.line\)/g)).toHaveLength(2);
    expect(voiceOnly).not.toMatch(/setGestureOsEnabled|rearmGestureOs|gestureOs:/);

    const index = readFileSync(resolve(__dirname, '../src/main/index.ts'), 'utf8');
    // The turn engine's stop may be handed the sentence api or its twin that says `turn-stop` (2026-12-05).
    expect(index).toMatch(/void pauseIfArmed\((gestureVoiceApi|gestureTurnStopApi)\)/);
    const turnStop = service.slice(service.indexOf('export const gestureTurnStopApi = {'), service.indexOf('};', service.indexOf('export const gestureTurnStopApi = {')));
    expect(turnStop).toContain('...gestureVoiceApi');
    expect(turnStop).not.toMatch(/setEnabled|rearm/);
    expect(index).toContain('onHologramClosed(() => gestureOsIndicatorHidden());');
    expect(index).toContain('onHologramMinimized(() => gestureOsIndicatorHidden());');
  });
});

// ── the clock: every timeout on one that never goes back ─────────────────────────────────────────

describe('a wall clock that is stepped changes no timeout (the service runs on a monotonic clock)', () => {
  const NONE: HeldState = { left: false, right: false, ctrl: false };

  /** How long, on the clock that cannot be stepped, until `done()`; frames of `hands` keep coming meanwhile. */
  function until(rig: Rig, done: () => boolean, hands: FrameHand[] | null, limitMs = 3000): number {
    const began = rig.clock.mono;
    while (!done() && rig.clock.mono - began < limitMs) rig.frame(hands);
    return rig.clock.mono - began;
  }

  for (const step of [-900, 10_000]) {
    const what = step < 0 ? 'back 900 ms' : 'forward 10 s';

    it(`stepped ${what} mid-hold: the hold goes on, and nothing is released or paused by the step`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.pinchAndHold();
      expect(rig.inj.held.left).toBe(true);
      const before = rig.inputs[rig.inputs.length - 1]!.atMs;
      rig.clock.stepWall(step);
      rig.play(600, () => [hand(PINCH)]);
      expect(rig.inj.held.left).toBe(true);
      expect(rig.svc.status()).toMatchObject({ phase: 'armed', indicator: { state: 'down' } });
      // The machine's time went on by exactly what passed, not by the step.
      expect(rig.inputs[rig.inputs.length - 1]!.atMs - before).toBeCloseTo(36 * FRAME, 3);
      expect(rig.inputs.every((input, i) => i === 0 || input.atMs >= rig.inputs[i - 1]!.atMs)).toBe(true);
    });

    it(`stepped ${what}, then the model drops the hand (depth still sees it): let go after lostMs, 300 ms, on time`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.pinchAndHold();
      rig.clock.stepWall(step);
      rig.presence = true;
      const took = until(rig, () => !rig.inj.held.left, []);
      expect(took).toBeGreaterThanOrEqual(DEFAULT_OS_CONFIG.lostMs - FRAME);
      expect(took).toBeLessThanOrEqual(DEFAULT_OS_CONFIG.lostMs + 3 * FRAME);
      expect(rig.inj.held).toEqual(NONE);
    });

    it(`stepped ${what}, then the hand leaves (depth sees nothing): let go after goneMs, 50 ms, on time`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.pinchAndHold();
      rig.clock.stepWall(step);
      rig.presence = false;
      const took = until(rig, () => !rig.inj.held.left, []);
      expect(took).toBeLessThanOrEqual(DEFAULT_OS_CONFIG.goneMs + 3 * FRAME);
    });

    it(`stepped ${what}, then the frames stop: released after 200 ms of silence, on time (and shown as silence, not a pause)`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.pinchAndHold();
      rig.clock.stepWall(step);
      const began = rig.clock.mono;
      let took = -1;
      for (let ms = 0; ms < 3000 && took < 0; ms += 10) {
        rig.clock.advance(10);
        if (!rig.inj.held.left) took = rig.clock.mono - began;
      }
      expect(took).toBeGreaterThanOrEqual(200 - GESTURE_TICK_MS);
      expect(took).toBeLessThanOrEqual(200 + GESTURE_TICK_MS);
      expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
    });

    it(`stepped ${what}, then the injector goes quiet: its last report is disbelieved after 300 ms, on time`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.engage();
      rig.clock.stepWall(step);
      rig.reporting = false;
      rig.inj.report();
      const took = until(rig, () => rig.inputs[rig.inputs.length - 1]!.report === null, [hand(OPEN)]);
      expect(took).toBeGreaterThan(INJECT_REPORT_STALE_MS - 2 * FRAME);
      expect(took).toBeLessThanOrEqual(INJECT_REPORT_STALE_MS + 2 * FRAME);
    });

    it(`stepped ${what}, then a hand takes the real mouse: it yields, for one second, on time`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.engage();
      rig.clock.stepWall(step);
      rig.reporting = false;
      // The helper stamps it on the wall clock as that clock now reads.
      rig.inj.report({ physicalAt: rig.clock.now });
      rig.frame([hand(OPEN)]);
      expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
      rig.reporting = true;
      // The helper goes on repeating that same stamp. The yield ends a second after the event.
      const stamp = rig.clock.now - FRAME;
      rig.reporting = false;
      const took = until(rig, () => { rig.inj.report({ physicalAt: stamp }); return rig.svc.status().indicator?.reason !== 'physical-mouse'; }, [hand(OPEN)]);
      expect(took).toBeGreaterThan(DEFAULT_OS_CONFIG.yieldMs - 4 * FRAME);
      expect(took).toBeLessThanOrEqual(DEFAULT_OS_CONFIG.yieldMs + 4 * FRAME);
    });

    it(`an OLD mouse stamp repeated after the clock is stepped ${what} is not a new hand on the mouse`, async () => {
      const rig = new Rig();
      await rig.armed();
      rig.engage();
      rig.reporting = false;
      const stamp = rig.clock.now;
      rig.inj.report({ physicalAt: stamp });
      // Two seconds on: the yield is long over and the hand is pointing again.
      for (let i = 0; i < 120; i++) { rig.inj.report({ physicalAt: stamp }); rig.frame([hand(OPEN)]); }
      expect(rig.svc.status().indicator?.state).toBe('engaged');
      rig.clock.stepWall(step);
      for (let i = 0; i < 30; i++) { rig.inj.report({ physicalAt: stamp }); rig.frame([hand(OPEN)]); }
      expect(rig.svc.status().indicator).toEqual({ state: 'engaged', reason: null });
      // And every stamp the machine was shown was the same one.
      const shown = new Set(rig.inputs.slice(-30).map((input) => input.report?.physicalAt));
      expect(shown.size).toBe(1);
    });
  }

  it('a later mouse event is always later on the machine\'s clock, whatever the wall clock did between', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    rig.reporting = false;
    const seen: number[] = [];
    for (const step of [0, -900, -900, 10_000, -5_000]) {
      rig.clock.stepWall(step);
      rig.inj.report({ physicalAt: rig.clock.now - 3 });
      rig.frame([hand(OPEN)]);
      seen.push(rig.inputs[rig.inputs.length - 1]!.report!.physicalAt!);
      rig.play(100, () => [hand(OPEN)]);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(new Set(seen).size).toBe(seen.length);

    // The hard one: the clock is stepped FORWARD between the helper stamping an event and main
    // receiving it, so the event looks ten seconds old. It is still later than the one before, and
    // it still yields the pointer.
    rig.reporting = true;
    rig.play(1200, () => [hand(OPEN)]);
    rig.reporting = false;
    expect(rig.svc.status().indicator?.state).toBe('engaged');
    const stamped = rig.clock.now;
    rig.clock.stepWall(10_000);
    rig.inj.report({ physicalAt: stamped });
    rig.frame([hand(OPEN)]);
    const moved = rig.inputs[rig.inputs.length - 1]!.report!.physicalAt!;
    expect(moved).toBeGreaterThan(seen[seen.length - 1]!);
    expect(rig.svc.status().indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
  });
});

// ── owed: Windows may hold something gestures did not ask for ────────────────────────────────────

describe('nothing arms while the injector holds, or may hold, what gestures did not ask for', () => {
  const LEFT: HeldState = { left: true, right: false, ctrl: false };
  const releases = (rig: Rig, from: number): number => rig.log.slice(from).filter((line) => line.startsWith('injector.send release:deadman')).length;

  /** Paused, and the helper reports the left button down: an up that could not land. */
  async function owing(): Promise<Rig> {
    const rig = new Rig();
    await rig.on();
    rig.inj.stuck = { left: true };
    rig.inj.held = { ...LEFT };
    rig.clock.advance(OWED_AFTER_MS + 200);
    return rig;
  }

  it('left reported held while the machine believes nothing is: said, the release sent again, and no arming', async () => {
    const rig = new Rig();
    await rig.on();
    const from = rig.log.length;
    rig.inj.stuck = { left: true };
    rig.inj.held = { ...LEFT };
    rig.clock.advance(OWED_AFTER_MS + 700);
    // The release is said again and again (it cannot land: the button stays reported).
    expect(releases(rig, from)).toBeGreaterThanOrEqual(3);
    expect(rig.inj.held.left).toBe(true);
    const status = rig.svc.status();
    expect(status.say).toBe(sayOwed(LEFT));
    expect(status.say).toMatch(/the left button held down/);
    expect(status.say).toMatch(/click the real mouse once/);
    expect(status).toMatchObject({ phase: 'paused', injector: { held: LEFT } });
    expect(rig.last().say).toBe(sayOwed(LEFT));

    const before = rig.log.length;
    const reply = rig.svc.resume();
    expect(reply).toMatchObject({ ok: false, say: sayOwed(LEFT), status: { phase: 'paused' } });
    expect(releases(rig, before)).toBe(1);
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
  });

  it('a check does not clear it', async () => {
    const rig = await owing();
    await rig.svc.check();
    rig.clock.advance(200);
    expect(rig.svc.status().say).toBe(sayOwed(LEFT));
    expect(rig.svc.resume().ok).toBe(false);
  });

  it('off and on again does not clear it: a new helper that holds nothing proves nothing', async () => {
    const rig = await owing();
    await rig.svc.setEnabled(false);
    await rig.on();
    expect(rig.injectors).toHaveLength(2);
    expect(rig.inj.held).toEqual({ left: false, right: false, ctrl: false });
    rig.clock.advance(1000);
    expect(rig.svc.status().say).toBe(sayOwed(LEFT));
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: sayOwed(LEFT) });
    // He clicks the real mouse once: a real down and up. That is evidence, and it arms.
    rig.inj.handClick();
    rig.clock.advance(200);
    expect(rig.svc.status().say).toBeNull();
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('it clears when the same helper reports the release landed', async () => {
    const rig = await owing();
    // The elevated window went away: the next release lands.
    rig.inj.stuck = {};
    rig.clock.advance(600);
    expect(rig.inj.held.left).toBe(false);
    expect(rig.svc.status().say).toBeNull();
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('a recovery still in doubt is the same: no arming until the owner says it is settled', async () => {
    const rig = new Rig();
    await rig.on();
    rig.inj.doubt = { ...LEFT };
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: sayOwed(LEFT) });
    rig.clock.advance(OWED_AFTER_MS + 200);
    expect(rig.svc.status().say).toBe(sayOwed(LEFT));
    rig.inj.doubt = null;
    rig.clock.advance(200);
    expect(rig.svc.status().say).toBeNull();
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('the word of the owner is enough: an up it could not confirm, or a recovery in flight', async () => {
    const owedUp = new Rig();
    await owedUp.on();
    owedUp.inj.owedNow = { ...LEFT };
    expect(owedUp.svc.resume()).toMatchObject({ ok: false, say: sayOwed(LEFT) });
    owedUp.inj.owedNow = { left: false, right: false, ctrl: false };
    expect(owedUp.svc.resume().ok).toBe(true);

    const recovering = new Rig();
    await recovering.on();
    recovering.inj.recoveryOwed = true;
    const reply = recovering.svc.resume();
    expect(reply.ok).toBe(false);
    expect(reply.say).toMatch(/a button held down/);
    recovering.clock.advance(OWED_AFTER_MS + 200);
    expect(recovering.svc.status().say).toMatch(/a button held down/);
    await recovering.svc.check();
    expect(recovering.svc.resume().ok).toBe(false);
    recovering.inj.recoveryOwed = false;
    recovering.clock.advance(200);
    expect(recovering.svc.resume().ok).toBe(true);
  });

  it('a recovery pending on disk from an EARLIER owner: no arming, through a check and off-and-on, until it is proven', async () => {
    const rig = new Rig();
    // SkynetOS was killed while a button was down: the might-hold file is still there at the next start.
    rig.pending = { ...LEFT };
    await rig.on();
    const reply = rig.svc.resume();
    expect(reply).toMatchObject({ ok: false, say: sayOwed(LEFT), status: { phase: 'paused' } });
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
    rig.clock.advance(OWED_AFTER_MS + 400);
    expect(rig.svc.status().say).toBe(sayOwed(LEFT));
    await rig.svc.check();
    expect(rig.svc.resume().ok).toBe(false);
    await rig.svc.setEnabled(false);
    await rig.on();
    rig.clock.advance(600);
    expect(rig.svc.resume('sentence').ok).toBe(false);
    expect(rig.svc.status().indicator?.reason).not.toBe('show-hand');
    // The owner's recover was confirmed by a report: it removes the file. Now it arms.
    rig.pending = null;
    rig.clock.advance(600);
    expect(rig.svc.status().say).toBeNull();
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('a might-hold file that cannot be read forbids arming too', async () => {
    const rig = new Rig();
    await rig.on();
    Object.defineProperty(rig, 'pending', { get: () => { throw new Error('access denied'); }, configurable: true });
    rig.clock.advance(400);
    expect(rig.svc.resume().ok).toBe(false);
  });

  it('a release that is merely on its way is not called owed', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    rig.svc.pause();
    // One late report still shows the button, then it is up.
    rig.reporting = false;
    rig.inj.report({ held: { ...LEFT } });
    rig.clock.advance(120);
    rig.inj.report({ held: { ...LEFT } });
    rig.clock.advance(120);
    rig.reporting = true;
    rig.clock.advance(400);
    expect(rig.published.some((status) => status.say === sayOwed(LEFT))).toBe(false);
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('found while ARMED: hands stop driving at once (release first), and it is said', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    expect(rig.svc.status().phase).toBe('armed');
    // The helper reports the left button down. Nobody pinched.
    rig.inj.stuck = { left: true };
    rig.inj.held = { ...LEFT };
    const from = rig.log.length;
    rig.play(OWED_AFTER_MS + 300, (t) => [metricHand(OPEN, { at: [0.04 * t, 0, 0] })]);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: sayOwed(LEFT) });
    expect(rig.log.slice(from).some((line) => line.startsWith('injector.send release:'))).toBe(true);
    // Paused, the pointer is not moved about with a button down.
    const moves = rig.commands().filter((c) => c.op === 'move').length;
    rig.play(400, (t) => [metricHand(OPEN, { at: [0.04 + 0.04 * t, 0, 0] })]);
    expect(rig.commands().filter((c) => c.op === 'move').length).toBe(moves);
    expect(rig.svc.resume().ok).toBe(false);
  });

  it('while armed, a held button the machine asked for is not owed', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pinchAndHold();
    rig.play(1000, () => [hand(PINCH)]);
    expect(rig.inj.held.left).toBe(true);
    expect(rig.svc.status().say).toBeNull();
    expect(rig.published.some((status) => typeof status.say === 'string' && /did not ask for/.test(status.say))).toBe(false);
  });

  it('names what is held', () => {
    expect(sayOwed({ left: true, right: false, ctrl: true })).toMatch(/the left button and Ctrl held down/);
    expect(sayOwed({ left: true, right: true, ctrl: true })).toMatch(/the left button, the right button and Ctrl held down/);
  });
});

// ── the switch and the re-arm take a hand, not the desktop helper ────────────────────────────────

describe('the switch and RE-ARM are not pressed by automation', () => {
  it('while a plan, a replay or dictation is running or has just ended, the switch does not go on', async () => {
    const rig = new Rig();
    rig.automation = true;
    const reply = await rig.svc.setEnabled(true);
    expect(reply).toMatchObject({ ok: false, say: SAY_AUTOMATION, status: { phase: 'off', enabled: false } });
    expect(rig.writes).toEqual([]);
    expect(rig.daemons).toHaveLength(0);
    // Switching OFF is never refused.
    rig.automation = false;
    await rig.on();
    rig.automation = true;
    expect((await rig.svc.setEnabled(false)).status.phase).toBe('off');
  });

  it('a re-arm is refused then too, and the latch stays', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    rig.inj.handMoves(rig.clock.now);
    rig.automation = true;
    expect(rig.svc.rearm()).toMatchObject({ ok: false, say: SAY_AUTOMATION, status: { phase: 'stopped' } });
    rig.automation = false;
    expect(rig.svc.rearm().status.phase).toBe('paused');
  });

  it('a re-arm needs a hand on the real mouse within the last second: a click the helper made leaves none', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    // No mouse event that was not injected has ever been seen.
    expect(rig.svc.rearm()).toMatchObject({ ok: false, say: SAY_REARM_HAND, status: { phase: 'stopped' } });
    // One that is too old does not count either.
    rig.inj.handMoves(rig.clock.now);
    rig.inj.physicalAt = rig.clock.now;
    rig.clock.advance(HAND_EVENT_MS + 200);
    expect(rig.svc.rearm().ok).toBe(false);
    expect(rig.svc.status().phase).toBe('stopped');
    // His hand moves to the button and presses it.
    rig.inj.handMoves(rig.clock.now);
    rig.clock.advance(300);
    expect(rig.svc.rearm()).toMatchObject({ ok: true, status: { phase: 'paused' } });
  });

  it('fails closed: with no fresh report from the injector there is no evidence, and no re-arm', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    rig.inj.handMoves(rig.clock.now);
    // The injector goes quiet: its last report, hand event and all, is no longer evidence of anything.
    rig.reporting = false;
    rig.clock.advance(INJECT_REPORT_STALE_MS + 100);
    expect(rig.svc.rearm()).toMatchObject({ ok: false, say: SAY_REARM_NO_INJECTOR, status: { phase: 'stopped' } });
    // Switched off, the latch is still there, and a re-arm with no injector at all is refused too.
    await rig.svc.setEnabled(false);
    expect(rig.svc.rearm()).toMatchObject({ ok: false, say: SAY_REARM_NO_INJECTOR });
    rig.reporting = true;
    await rig.on();
    expect(rig.svc.status().phase).toBe('stopped');
    rig.inj.handMoves(rig.clock.now);
    expect(rig.svc.rearm().status.phase).toBe('paused');
  });

  it('every kind of missing evidence is a refusal, each with what to do; only a fresh hand event re-arms', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    const stillStopped = (say: string): void => {
      // The reply carries the refusal; the standing sentence of a stopped machine is its own.
      expect(rig.svc.rearm()).toMatchObject({ ok: false, say, status: { phase: 'stopped' } });
      expect(rig.svc.status().indicator).toEqual({ state: 'stopped', reason: 'emergency-stop' });
      expect(rig.inputs.some((input) => input.rearm)).toBe(false);
    };
    // 1. The injector is not up. A hand moved the mouse a moment ago, and then the helper died: what
    //    it saw went with it, and its replacement has not said hello.
    rig.inj.handMoves(rig.clock.now);
    rig.inj.die();
    stillStopped(SAY_REARM_NO_INJECTOR);
    // 2. Up, and not reporting: ready again, and not one report from this one yet.
    rig.reporting = false;
    rig.inj.phase = 'ready';
    rig.inj.announce();
    stillStopped(SAY_REARM_NO_INJECTOR);
    // 3. A fresh report with no hand event in it: this helper's hook has seen none. The event the
    //    last helper saw, a moment ago on the same clock, is not this report's evidence.
    rig.inj.physicalAt = null;
    rig.inj.report();
    stillStopped(SAY_REARM_HAND);
    // 4. A stale report, although it carried a hand event when it came.
    rig.inj.handMoves(rig.clock.now);
    rig.clock.advance(INJECT_REPORT_STALE_MS + 100);
    stillStopped(SAY_REARM_NO_INJECTOR);
    // 5. Fresh reports again, and the hand event in them is more than a second old.
    rig.reporting = true;
    rig.clock.advance(HAND_EVENT_MS);
    stillStopped(SAY_REARM_HAND);
    // 6. His hand moves the mouse and presses RE-ARM: un-stopped, and paused.
    rig.inj.handMoves(rig.clock.now);
    rig.clock.advance(200);
    expect(rig.svc.rearm()).toMatchObject({ ok: true, say: null, status: { phase: 'paused' } });
    expect(rig.inputs.filter((input) => input.rearm)).toHaveLength(1);
    // The refusals are not left standing once it has re-armed.
    expect([SAY_REARM_NO_INJECTOR, SAY_REARM_HAND, SAY_STOPPED]).not.toContain(rig.svc.status().say);
    // Every sentence a stopped machine says tells him what to do.
    for (const say of [SAY_REARM_NO_INJECTOR, SAY_REARM_HAND]) expect(say).toMatch(/[Mm]ove the mouse, then press RE-ARM\.$/);
    expect(SAY_STOPPED).toMatch(/Move the real mouse and press RE-ARM/);
  });

  it('a click on ARM while the helper has been clicking does not arm at once: it asks for a hand', async () => {
    const rig = new Rig();
    await rig.on();
    rig.automation = true;
    const reply = rig.svc.resume('hand');
    expect(reply.say).toBe(SAY_SHOW_HAND);
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
  });
});

// ── a sentence does not arm: "Show me your hand." ────────────────────────────────────────────────

describe('open, close, open again (packages/shared/gesture-os-show-hand.ts)', () => {
  /** A living hand: the same pose is never the same numbers twice (half a millimetre of noise). */
  const living = (rng: () => number, pose: HandPose, options: MetricHandOptions = {}): FrameHand => metricHand(pose, { noiseM: 0.0005, rng, ...options });

  interface Scene { ms: number; hands: (t: number, i: number, rng: () => number) => FrameHand[] }
  /** Scenes one after another at sixty frames a second through one watcher. */
  function watch(scenes: Scene[], space: 'desk' | 'camera' = 'desk', every: number = FRAME): { shown: boolean; at: number; whys: Set<string>; stage: number } {
    const detector = createShowHand();
    const rng = mulberry32(7);
    const whys = new Set<string>();
    let i = 0;
    let stage = 1;
    for (const scene of scenes) {
      const count = Math.round(scene.ms / every);
      for (let k = 0; k < count; k++, i++) {
        const at = 5000 + i * every;
        const answer = detector.feed(metricFrame({ seq: i, tMs: at, hands: scene.hands(k / Math.max(1, count - 1), i, rng), space }), at);
        whys.add(answer.why);
        stage = answer.stage;
        if (answer.shown) return { shown: true, at: i * every, whys, stage };
      }
    }
    return { shown: false, at: -1, whys, stage };
  }
  const still = (pose: HandPose, ms: number, options: MetricHandOptions = {}): Scene => ({ ms, hands: (_t, _i, rng) => [living(rng, pose, options)] });
  const move = (from: HandPose, to: HandPose, ms: number, options: MetricHandOptions = {}): Scene => ({ ms, hands: (t, _i, rng) => [living(rng, blendPose(from, to, t), options)] });
  const FIST = POSES.fist;
  const motion = (options: MetricHandOptions = {}): Scene[] => [
    still(OPEN, 400, options), move(OPEN, FIST, 200, options), still(FIST, 400, options), move(FIST, OPEN, 200, options), still(OPEN, 400, options)
  ];

  it('an open hand, closed, opened again: shown, at the second opening and not before', () => {
    const seen = watch(motion());
    expect(seen.shown).toBe(true);
    expect(seen.at).toBeGreaterThan(1200);
    expect([...seen.whys]).toEqual(expect.arrayContaining(['open', 'closed', 'reopened']));
    // Up to the fist and no further is not it.
    expect(watch(motion().slice(0, 3)).shown).toBe(false);
    expect(watch(motion().slice(0, 3)).stage).toBe(3);
    // The same before any calibration, in the camera's own frame.
    expect(watch(motion({ at: [0, 0, 0.6], space: 'camera' }), 'camera').shown).toBe(true);
  });

  it('a resting open hand never arms, however long it is held', () => {
    const seen = watch([still(OPEN, 9000)]);
    expect(seen.shown).toBe(false);
    // Its open was counted once, for three seconds (stage 2: the fist is waited for), and then it was
    // spent: an open hand that goes on being held does not begin the motion again by itself.
    expect(watch([still(OPEN, 2000)]).stage).toBe(2);
    expect(seen.whys.has('too-slow')).toBe(true);
    expect(seen.stage).toBe(1);
    // So after those three seconds one clench is not the motion; a second one, from a fresh open, is.
    const once: Scene[] = [move(OPEN, FIST, 200), still(FIST, 400), move(FIST, OPEN, 200), still(OPEN, 400)];
    expect(watch([still(OPEN, 5000), ...once]).shown).toBe(false);
    expect(watch([still(OPEN, 5000), ...once]).stage).toBe(2);
    expect(watch([still(OPEN, 5000), ...once, ...once]).shown).toBe(true);
    // Inside the three seconds, a resting hand that clenches once has made the motion: that is what it is.
    expect(watch([still(OPEN, 2000), ...once]).shown).toBe(true);
    // Nor a fist held, nor a peace sign, nor a pinch.
    for (const pose of [FIST, POSES.peace, METRIC_POSES.pinch]) expect(watch([still(pose, 4000)]).shown).toBe(false);
  });

  it('constant frames never arm: a stream whose joints do not change at all is not a living hand', () => {
    const frozen = hand(OPEN);
    const seen = watch([{ ms: 9000, hands: () => [frozen] }]);
    expect(seen.shown).toBe(false);
    expect(seen.whys.has('static')).toBe(true);
    expect(seen.whys.has('open')).toBe(false);
    expect(seen.stage).toBe(1);
  });

  it('a photograph does not arm: three still pictures shown one after another are three frozen streams', () => {
    // An open palm, then a picture of a fist, then the palm again, each bit-identical frame after frame.
    const open = hand(OPEN);
    const fist = hand(FIST);
    const seen = watch([{ ms: 1000, hands: () => [open] }, { ms: 1000, hands: () => [fist] }, { ms: 1000, hands: () => [open] }]);
    expect(seen.shown).toBe(false);
    expect(seen.whys.has('closed')).toBe(false);
    // At ANY frame rate. A slow stream gives each picture its 150 ms inside the three frames it takes
    // to be called static; a shape is held only by a frame that differs from the one before it.
    for (const every of [1000 / 30, 80, 100, 150, 190]) {
      for (const frames of [2, 3, 4, 8]) {
        const still3 = watch([{ ms: frames * every, hands: () => [open] }, { ms: frames * every, hands: () => [fist] }, { ms: frames * every, hands: () => [open] }], 'desk', every);
        expect(still3.shown, `${frames} frames of each picture, ${Math.round(every)} ms apart`).toBe(false);
        expect(still3.whys.has('closed'), `${frames} frames of each picture, ${Math.round(every)} ms apart`).toBe(false);
      }
      const frozen = watch([{ ms: 9000, hands: () => [open] }], 'desk', every);
      expect(frozen.whys.has('open'), `one picture, ${Math.round(every)} ms apart`).toBe(false);
    }
    // A living hand seen at thirty frames a second (the daemon's idle rate) still arms.
    expect(watch(motion(), 'desk', 1000 / 30).shown).toBe(true);
  });

  it('the close and the re-open must be by the SAME hand', () => {
    const other = watch([still(OPEN, 400, { id: 1 }), move(OPEN, FIST, 200, { id: 1 }), still(FIST, 400, { id: 2 }), move(FIST, OPEN, 200, { id: 2 }), still(OPEN, 400, { id: 2 })]);
    expect(other.shown).toBe(false);
    expect(other.whys.has('another-hand')).toBe(true);
    const swapped = watch([...motion({ id: 1 }).slice(0, 4), still(OPEN, 400, { id: 3 })]);
    expect(swapped.shown).toBe(false);
  });

  it('each step within three seconds of the last: a hand that closes much later starts again', () => {
    const slow = watch([still(OPEN, 400), still(OPEN, 3200), move(OPEN, FIST, 200), still(FIST, 400), move(FIST, OPEN, 200), still(OPEN, 400)]);
    expect(slow.shown).toBe(false);
    expect(slow.whys.has('too-slow')).toBe(true);
    const slowOpen = watch([still(OPEN, 400), move(OPEN, FIST, 200), still(FIST, 3400), move(FIST, OPEN, 200), still(OPEN, 400)]);
    expect(slowOpen.shown).toBe(false);
  });

  it('two hands, a hand at the edge, a palm turned away, a hand carried across: none arm', () => {
    const two: Scene[] = motion().map((scene) => ({ ms: scene.ms, hands: (t, i, rng) => [...scene.hands(t, i, rng), living(rng, OPEN, { at: [0.15, 0, 0], id: 9, chirality: 'left' })] }));
    expect(watch(two).shown).toBe(false);
    const [hx] = DEFAULT_OS_CONFIG.defaultBox;
    expect(watch(motion({ at: [hx * 0.95, 0, 0] })).whys).toEqual(new Set(['outside']));
    expect(watch(motion({ yaw: 90 })).whys).toEqual(new Set(['palm-away']));
    // The whole motion made while the hand travels across the box at half a metre a second.
    const carried: Scene[] = motion().map((scene, n) => ({ ms: scene.ms, hands: (t, i, rng) => scene.hands(t, i, rng).map(() => living(rng, n === 2 ? FIST : OPEN, { at: [-0.2 + 0.0083 * (i % 48), 0, 0] })) }));
    expect(watch(carried).shown).toBe(false);
  });

  it('states its thresholds', () => {
    expect(DEFAULT_SHOW_HAND).toEqual({ stageMs: 150, stepMs: 3000, poseMin: 0.6, maxSpeed: 0.4, innerShare: 0.8, maxGapMs: 200, staticFrames: 3 });
  });
});

describe('a sentence does not arm by itself: the service waits for a hand', () => {
  it('"gesture mode": nothing arms; the reply is "Show me your hand." with its code, and the indicator says so', async () => {
    const rig = new Rig();
    await rig.on();
    const reply = rig.svc.resume('sentence') as ReturnType<GestureOsService['resume']> & { code?: string };
    expect(reply.say).toBe(SAY_SHOW_HAND);
    expect(reply.code).toBe('show-hand');
    expect(reply.status).toMatchObject({ phase: 'paused', indicator: { state: 'paused', reason: 'show-hand' } });
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
    // Nothing is driven while it waits, whatever the hand does short of holding still.
    rig.play(600, (t) => [metricHand(OPEN, { at: [-0.2 + 0.4 * t, 0, 0] })]);
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.commands().every((c) => c.op === 'release')).toBe(true);
  });

  it('a hand that opens, closes and opens again arms it, and then drives', async () => {
    const rig = new Rig();
    await rig.on();
    rig.svc.resume('sentence');
    // A palm merely held up, for as long as you like within the wait, arms nothing.
    rig.play(2500, () => [hand(OPEN)]);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', indicator: { reason: 'show-hand' } });
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('armed');
    expect(rig.inputs.filter((input) => input.resume)).toHaveLength(1);
    expect(rig.svc.status().indicator?.reason).not.toBe('show-hand');
    rig.engage();
    rig.play(300, (t) => [metricHand(OPEN, { at: [0.05 * t, 0, 0] })]);
    expect(rig.commands().some((c) => c.op === 'move')).toBe(true);
  });

  it('asking is rationed: three waits in a minute, then voice arming is refused for a minute, and he says so', async () => {
    const rig = new Rig();
    await rig.on();
    for (let n = 0; n < 3; n++) {
      const asked = rig.svc.resume('sentence') as { say: string | null; code?: string };
      expect(asked.say).toBe(SAY_SHOW_HAND);
      expect(asked.code).toBe('show-hand');
      rig.clock.advance(SHOW_HAND_WAIT_MS + 200);
    }
    const refused = rig.svc.resume('sentence') as { ok: boolean; say: string | null; code?: string };
    expect(refused).toMatchObject({ ok: false, say: SAY_ASKED_TOO_OFTEN, code: 'asked-too-often' });
    expect(rig.svc.status().indicator?.reason).not.toBe('show-hand');
    // No wait is open: the motion made now arms nothing.
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('paused');
    // Asking again does not extend the refusal, and it lasts a minute from when it began.
    rig.clock.advance(30_000);
    expect(rig.svc.resume('sentence').say).toBe(SAY_ASKED_TOO_OFTEN);
    rig.clock.advance(SHOW_HAND_ASK_WINDOW_MS - 30_000 + 500);
    expect(rig.svc.resume('sentence').say).toBe(SAY_SHOW_HAND);
    // A press on ARM by a hand was never affected.
    const other = new Rig();
    await other.on();
    for (let n = 0; n < 4; n++) other.svc.resume('sentence');
    expect(other.svc.resume('hand')).toMatchObject({ ok: true, status: { phase: 'armed' } });
  });

  it('a fist, a wave or nothing for ten seconds: not armed, and "I didn\'t see your hand."', async () => {
    const rig = new Rig();
    await rig.on();
    rig.svc.resume('sentence');
    rig.play(4000, () => [hand(POSES.fist)]);
    rig.play(4000, (_t) => [metricHand(OPEN, { at: [0.06 * Math.sin(rig.clock.mono / 80), 0, 0] })]);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', indicator: { reason: 'show-hand' } });
    rig.clock.advance(SHOW_HAND_WAIT_MS - 8000 + 200);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_NO_HAND });
    expect(rig.svc.status().indicator?.reason).not.toBe('show-hand');
    // The wait is over: the motion made NOW arms nothing.
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('paused');
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
  });

  it('a pause, the stop key or the switch going off ends the wait', async () => {
    const rig = new Rig();
    await rig.on();
    rig.svc.resume('sentence');
    rig.svc.pause();
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('paused');
    rig.svc.resume('sentence');
    rig.pressStopKey!();
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('stopped');
  });

  it('everything that refuses a press on ARM refuses a sentence too, before any wait begins', async () => {
    const rig = new Rig({ displays: [PRIMARY] });
    await rig.on();
    const reply = rig.svc.resume('sentence');
    expect(reply.ok).toBe(false);
    expect(reply.say).toMatch(/^Input path: /);
    expect(rig.svc.status().indicator?.reason).not.toBe('show-hand');
  });

  it('a press on ARM by a hand arms at once, with no wait', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.svc.resume('hand')).toMatchObject({ ok: true, status: { phase: 'armed' } });
  });

  it('the channel treats anything but the literal "hand" as a sentence, and main hands a sentence only that', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const service = readFileSync(resolve(__dirname, '../src/main/services/gesture-os.ts'), 'utf8');
    expect(service).toContain("return theService().resume(by === 'hand' ? 'hand' : 'sentence');");
    // 2026-12-05: two more literals, each its own: the globe taken out by a person's press, or by words.
    expect(service).toContain("if (by === OUT_BY_HAND) return theService().workbenchOut('hand');");
    expect(service).toContain("if (by === OUT_BY_SENTENCE) return theService().workbenchOut('sentence');");
    // And a pause: words say so (the status then names a sentence); anything else is his press. Both pause alike.
    expect(service).toContain("return theService().pause(by === PAUSE_BY_SENTENCE ? 'voice' : 'press');");
    expect(service).toContain("resume: (): GestureOsReply => theService().resume('sentence'),");
    const ipc = readFileSync(resolve(__dirname, '../src/main/ipc.ts'), 'utf8');
    expect(ipc).toContain("'gestureOs:resume': (by) => resumeGestureOs(by),");
    // `voice:typed` is acted on as if spoken: the board and the JARVIS window only.
    expect(ipc).toMatch(/channel === 'voice:typed' && event\.sender !== boardWindow\(\)\?\.webContents && !isHologramSender\(event\.sender\)/);
  });
});

// ── S6: windows that can show an agent's prompt, and a console in front ──────────────────────────

describe('a gesture presses nothing where an agent\'s prompt can be (S6)', () => {
  it('a chat or face window: the hand may point over it, a pinch there is swallowed, and the indicator says why', async () => {
    const rig = new Rig();
    await rig.armed();
    // The cursor is at 960,540: a chat window of ours sits right under it.
    const rect: PixelRect = { x: 700, y: 400, width: 500, height: 300 };
    rig.agentRects = () => [rect];
    rig.engage();
    expect(rig.inputs[rig.inputs.length - 1]!.facts.agentRects).toEqual([rect]);
    expect(rig.svc.status().indicator).toEqual({ state: 'engaged', reason: 'agent-surface' });
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(200, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(0);
    // A peace sign held there is no right click either.
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(300, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, POSES.peace, t))]);
    rig.play(600, () => [hand(POSES.peace)]);
    expect(rig.commands().filter((c) => c.op === 'button')).toEqual([]);

    // The window is gone: open, pinch, and it is a click.
    rig.agentRects = () => [];
    rig.play(120, (t) => [hand(blendPose(POSES.peace, OPEN, t))]);
    rig.play(400, () => [hand(OPEN)]);
    expect(rig.svc.status().indicator).toEqual({ state: 'engaged', reason: null });
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(1);
  });

  it('fails closed: if those windows cannot be read, nothing is pressed anywhere', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.agentRects = () => { throw new Error('the window list is gone'); };
    rig.pinchAndHold();
    expect(rig.downs()).toBe(0);
  });

  /*
   * The console (docs/12; merged 2026-11-30). Every embedded agent's terminal is drawn in that one
   * window, with its permission prompts and the strip whose ACCEPT answers them, and at launch it
   * is the window in front with the board built hidden behind it. The windows here are what
   * Electron's `BrowserWindow` answers, and the reader is the one index.ts hands the service.
   */
  describe('the console window', () => {
    type Bounds = { x: number; y: number; width: number; height: number };
    const win = (bounds: Bounds, over: Partial<Record<'isDestroyed' | 'isVisible' | 'isMinimized', () => boolean>> = {}) =>
      ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getBounds: () => bounds, ...over });
    const CONSOLE: Bounds = { x: 200, y: 90, width: 1500, height: 900 };
    const theConsole = win(CONSOLE);
    const hiddenBoard = win({ x: 0, y: 0, width: 1920, height: 1080 }, { isVisible: () => false });
    const jarvis = win({ x: 1440, y: 0, width: 480, height: 1080 });

    it('is a surface a hand cannot press: at launch, in front, with the board hidden behind it', () => {
      expect(agentSurfaceBounds([jarvis, theConsole, hiddenBoard], hiddenBoard, jarvis)).toEqual([CONSOLE]);
      // Before JARVIS has opened, and with no board at all: still the console, and nothing else.
      expect(agentSurfaceBounds([theConsole, hiddenBoard], hiddenBoard, undefined)).toEqual([CONSOLE]);
      expect(agentSurfaceBounds([theConsole], undefined, undefined)).toEqual([CONSOLE]);
      // The board shown beside it is let through, as JARVIS is: those two and no third.
      const board = win({ x: 0, y: 0, width: 1920, height: 1080 });
      expect(agentSurfaceBounds([jarvis, theConsole, board], board, jarvis)).toEqual([CONSOLE]);
      // A chat window and a face window are surfaces with it.
      const chat = win({ x: 10, y: 10, width: 400, height: 600 });
      expect(agentSurfaceBounds([chat, jarvis, theConsole, board], board, jarvis)).toEqual([chat.getBounds(), CONSOLE]);
      // Minimised, hidden or gone, it is under nobody's cursor.
      expect(agentSurfaceBounds([win(CONSOLE, { isMinimized: () => true })], undefined, jarvis)).toEqual([]);
      expect(agentSurfaceBounds([win(CONSOLE, { isVisible: () => false })], undefined, jarvis)).toEqual([]);
      expect(agentSurfaceBounds([win(CONSOLE, { isDestroyed: () => true })], undefined, jarvis)).toEqual([]);
    });

    it('a pinch over an agent\'s terminal presses nothing, left or right, and the indicator says why', async () => {
      const rig = new Rig();
      await rig.armed();
      // The cursor is at 960,540: inside the console, where a permission prompt would be.
      rig.agentRects = () => agentSurfaceBounds([jarvis, theConsole, hiddenBoard], hiddenBoard, jarvis);
      rig.engage();
      expect(rig.inputs[rig.inputs.length - 1]!.facts.agentRects).toEqual([CONSOLE]);
      expect(rig.svc.status().indicator).toEqual({ state: 'engaged', reason: 'agent-surface' });
      rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
      rig.play(400, () => [hand(PINCH)]);
      expect(rig.downs()).toBe(0);
      rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
      rig.play(300, () => [hand(OPEN)]);
      rig.play(120, (t) => [hand(blendPose(OPEN, POSES.fist, t))]);
      rig.play(900, () => [hand(POSES.fist)]);
      expect(rig.commands().filter((c) => c.op === 'button')).toEqual([]);
    });

    it('is what main really hands the machine: every window of this process but the board and JARVIS', () => {
      const index = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8');
      expect(index).toContain('agentSurfaces: () => agentSurfaceBounds(BrowserWindow.getAllWindows(), boardWindow(), hologramWindow()),');
      // One reader, and the console is not among the windows it lets through.
      expect(index.split('agentSurfaces:').length - 1).toBe(1);
      const reader = readFileSync(join(__dirname, '../src/main/services/gesture-os.ts'), 'utf8');
      const body = /export function agentSurfaceBounds\([\s\S]*?\n}\n/.exec(reader)![0];
      expect(body).toContain('win !== board && win !== hologram');
      expect(body).not.toMatch(/console/i);
      // It is a BrowserWindow of this process, so that list has it, and it may not call a gesture channel.
      expect(readFileSync(join(__dirname, '../src/main/services/console-window.ts'), 'utf8')).toMatch(/const win = new BrowserWindow\(\{/);
      const ipc = readFileSync(join(__dirname, '../src/main/ipc.ts'), 'utf8');
      expect(ipc).toMatch(/if \(isGestureOsMethod\(channel\) && event\.sender !== boardWindow\(\)\?\.webContents && !isHologramSender\(event\.sender\)\) \{/);
    });
  });

  it('a console or a terminal in front: no right click (it would paste), and a left click is unaffected', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.inj.console = true;
    rig.engage();
    // The right click is a held fist since 2026-11-30 (it was a peace sign).
    rig.play(120, (t) => [hand(blendPose(OPEN, POSES.fist, t))]);
    rig.play(900, () => [hand(POSES.fist)]);
    expect(rig.commands().filter((c) => c.op === 'button' && c.button === 'right')).toEqual([]);
    expect(rig.inputs[rig.inputs.length - 1]!.report?.console).toBe(true);
    // A left click there still goes through.
    rig.play(120, (t) => [hand(blendPose(POSES.fist, OPEN, t))]);
    rig.play(400, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, () => [hand(PINCH)]);
    expect(rig.downs()).toBe(1);

    // Not a console: the same fist is one right click.
    const plain = new Rig();
    await plain.armed();
    plain.engage();
    plain.play(120, (t) => [hand(blendPose(OPEN, POSES.fist, t))]);
    plain.play(900, () => [hand(POSES.fist)]);
    expect(plain.commands().filter((c) => c.op === 'button' && c.button === 'right')).toHaveLength(2);
  });
});

// ── faults, in words ─────────────────────────────────────────────────────────────────────────────

describe('what is missing is said, never installed and never a crash', () => {
  const realDaemon = (exists: (path: string) => boolean, packaged = false) => (): GestureDaemon =>
    createGestureDaemon({
      home: 'X:/gesture-home',
      daemonDir: 'X:/repo/gesture-daemon',
      packaged,
      exists,
      spawnProcess: () => { throw new Error('nothing may be spawned here'); },
      log: () => {}
    });

  it('the environment is not installed', async () => {
    const rig = new Rig({ daemon: realDaemon((path) => path.includes('__main__')) });
    const reply = await rig.svc.setEnabled(true);
    expect(reply).toMatchObject({ ok: false, say: SAY_NOT_INSTALLED, status: { phase: 'fault', fault: 'not-installed', enabled: true, say: SAY_NOT_INSTALLED } });
    expect(SAY_NOT_INSTALLED).toBe('The gesture environment is not installed. Run: npm run gesture:install');
    expect(rig.inj.disposed).toBe(true);
    expect(rig.svc.resume()).toMatchObject({ ok: false, say: SAY_NOT_INSTALLED });
  });

  it('the daemon is not in this build', async () => {
    const rig = new Rig({ daemon: realDaemon(() => false, true) });
    const reply = await rig.svc.setEnabled(true);
    expect(reply).toMatchObject({ ok: false, say: SAY_NOT_SHIPPED, status: { phase: 'fault', fault: 'not-shipped' } });
  });

  it('the daemon\'s folder is missing in a dev tree', async () => {
    const rig = new Rig({ daemon: realDaemon(() => false) });
    const reply = await rig.svc.setEnabled(true);
    expect(reply.say).toBe("The gesture daemon's folder is missing: X:/repo/gesture-daemon");
  });

  it('the check is the way back from a fault: it starts everything again, and ends paused', async () => {
    const rig = new Rig({ starts: [{ ok: false, say: SAY_NOT_INSTALLED }] });
    await rig.svc.setEnabled(true);
    expect(rig.svc.status().phase).toBe('fault');
    const again = rig.svc.check();
    await settle();
    rig.inj.report();
    await settle();
    const reply = await again;
    expect(reply).toMatchObject({ ok: true, status: { phase: 'paused' } });
    expect(rig.injectors).toHaveLength(2);
  });

  it('an injector that never says hello fails line 9 with a sentence, after a bounded wait', async () => {
    const rig = new Rig();
    const pending = rig.svc.setEnabled(true);
    rig.inj.phase = 'starting';
    await settle();
    rig.clock.advance(5000);
    await settle();
    const reply = await pending;
    expect(reply.status.phase).toBe('paused');
    expect(reply.status.check?.[8]).toMatchObject({ n: 9, state: 'fail' });
    expect(reply.status.check?.[8]?.say).toMatch(/did not say hello within 5\.0 seconds/);
    expect(rig.svc.resume().ok).toBe(false);
  });

  it('a check while armed pauses first and stays paused', async () => {
    const rig = new Rig();
    await rig.armed();
    const from = rig.log.length;
    const reply = await rig.svc.check();
    expect(releaseOf(rig.log[from])).toBe('paused');
    expect(reply).toMatchObject({ ok: true, status: { phase: 'paused' } });
  });
});

// ── the REAL injector owner, over a fake helper process ──────────────────────────────────────────

/**
 * The helper as the real owner sees it: lines in on stdin, lines out on stdout (src/inject/wire.ts).
 * It holds what it is told to hold, answers every batch with a report, and reads nothing until it
 * has "started", as a real PowerShell that is still compiling does.
 */
class HelperModel implements InjectorChild {
  written = '';
  started = false;
  ended = false;
  /** Only the launcher (cmd.exe) was ended. */
  killed = false;
  /** The helper itself was ended, as the tree under its launcher: the only way the owner ends one that is hung. */
  treeKilled = false;
  held = { left: false, right: false, ctrl: false };
  cursor = { x: 960, y: 540 };
  private pending: string[] = [];
  private lineCb: (line: string) => void = () => {};
  private exitCb: (code: number | null, detail: string) => void = () => {};
  private last = 0;
  write(text: string): void {
    this.written += text;
    for (const line of text.split('\n').filter(Boolean)) this.pending.push(line);
    if (this.started) this.drain();
  }
  end(): void { this.ended = true; this.exitCb(0, ''); }
  kill(): void { this.killed = true; this.exitCb(null, ''); }
  killTree(): void { this.treeKilled = true; this.started = false; this.exitCb(null, ''); }
  /** Alive and hung: it reads nothing and says nothing from here on, and does not notice its stdin. */
  hang(): void { this.started = false; }
  onLine(cb: (line: string) => void): void { this.lineCb = cb; }
  onExit(cb: (code: number | null, detail: string) => void): void { this.exitCb = cb; }
  lines(): string[] { return this.written.split('\n').filter(Boolean); }
  /** It has compiled: hello, the desktop, a first report, then whatever was waiting in the pipe. */
  hello(): void {
    this.started = true;
    this.lineCb(`H ${WIRE_VERSION} 4242 0 2 0 0 40 1`);
    this.lineCb('D -2640 0 4560 1433 3 -1920 82 1920 1080 0 -2640 153 720 1280 0 0 0 1920 1080 1');
    this.report('s');
    this.drain();
  }
  idle(): void { if (this.started) this.report('i'); }
  die(code = 1): void { this.started = false; this.exitCb(code, 'killed by the test'); }
  private report(why: string): void {
    const h = `${this.held.left ? 1 : 0}${this.held.right ? 1 : 0}${this.held.ctrl ? 1 : 0}`;
    // R seq HELD OWED x y physicalAt blocked CONSOLE sent failed bad movesInjected movesByHand clicksByHand wheelsByHand owedSent why
    // CONSOLE is two digits on this wire: a terminal under the cursor, a terminal in front (src/inject/wire.ts).
    this.lineCb(`R ${this.last} ${h} 000 ${this.cursor.x} ${this.cursor.y} - 0 00 0 0 0 0 0 0 0 0 ${why}`);
  }
  private drain(): void {
    const lines = this.pending;
    this.pending = [];
    for (const line of lines) {
      const [seq, op, a, b] = line.split(' ');
      if (op === 'm') this.cursor = { x: Number(a), y: Number(b) };
      else if (op === 'b') this.held = { ...this.held, [a === 'l' ? 'left' : 'right']: b === '1' };
      else if (op === 'c') this.held = { ...this.held, ctrl: a === '1' };
      else if (op === 'r' || op === 'v') this.held = { left: false, right: false, ctrl: false };
      else if (op === '.') { this.last = Number(seq); this.report('b'); }
    }
  }
}

describe('with the REAL injector owner (services/gesture-inject.ts) over a fake helper', () => {
  function ownerRig(): { rig: Rig; helpers: HelperModel[] } {
    const helpers: HelperModel[] = [];
    let stored: HeldState | null = null;
    const rig = new Rig({
      injector: (clock) =>
        createGestureInjector({
          scriptDir: 'X:/userData/gesture',
          writeScript: (dir) => `${dir}/inject.ps1`,
          spawnChild: () => { const helper = new HelperModel(); helpers.push(helper); return helper; },
          // The might-hold set between owners: kept in memory here, never on a disk.
          store: { read: () => stored, write: (held) => { stored = held; } },
          // (The owner takes no `killPid`: a helper that stops answering is ended through its own
          // `killTree`, which here is the model's and ends nothing real.)
          now: () => clock.now,
          setTimer: clock.setTimer,
          clearTimer: clock.clearTimer,
          log: () => {}
        }),
      idle: () => helpers[helpers.length - 1]?.idle()
    });
    return { rig, helpers };
  }

  it('starts the helper with the daemon, writes it nothing before its hello, and line 9 waits for it', async () => {
    const { rig, helpers } = ownerRig();
    const pending = rig.svc.setEnabled(true);
    await settle();
    // Spawned at switch-on, not at the first frame; still compiling, so nothing has been written:
    // the machine's first `release` came back 0 and was not queued.
    expect(helpers).toHaveLength(1);
    expect(helpers[0]!.written).toBe('');
    expect(rig.svc.status().phase).toBe('starting');
    rig.clock.advance(1300);
    expect(helpers[0]!.written).toBe('');
    helpers[0]!.hello();
    await settle();
    const reply = await pending;
    expect(reply.status.phase).toBe('paused');
    expect(reply.status.check?.[8]).toMatchObject({ n: 9, state: 'pass' });
    expect(reply.status.check?.[8]?.value).toContain(`injector wire ${WIRE_VERSION}, pid 4242; cursor at 960,540; 3 displays, 4560x1433`);
    expect(reply.status.injector).toEqual({ held: { left: false, right: false, ctrl: false }, blocked: false });
  });

  it('a click reaches the helper as lines, in order, and its dispose is what switch-off waits for', async () => {
    const { rig, helpers } = ownerRig();
    const pending = rig.svc.setEnabled(true);
    await settle();
    helpers[0]!.hello();
    await settle();
    await pending;
    expect(rig.svc.resume().ok).toBe(true);
    rig.pinchAndHold();
    const helper = helpers[0]!;
    expect(helper.held.left).toBe(true);
    const down = helper.lines().findIndex((line) => / b l 1$/.test(line));
    expect(down).toBeGreaterThanOrEqual(0);
    // One step, one batch: the press and everything that step sent with it carry one number, and
    // the batch is closed by its own `.` line before the next begins.
    const seq = helper.lines()[down]!.split(' ')[0];
    const close = helper.lines().indexOf(`${seq} .`);
    expect(close).toBeGreaterThan(down);
    expect(helper.lines().slice(down, close).every((line) => line.startsWith(`${seq} `))).toBe(true);
    expect(helper.lines().filter((line) => line.endsWith(' .')).map((line) => Number(line.split(' ')[0]))).toEqual(
      [...helper.lines().filter((line) => line.endsWith(' .')).map((line) => Number(line.split(' ')[0]))].sort((a, b) => a - b)
    );

    await rig.svc.setEnabled(false);
    // Let go first (a release line), then its stdin was closed.
    const release = helper.lines().findIndex((line) => / r disabled$/.test(line));
    expect(release).toBeGreaterThan(down);
    expect(helper.held.left).toBe(false);
    expect(helper.ended).toBe(true);
  });

  it('a helper that dies mid-hold: the next one is told `recover` first, and the held pinch presses nothing on it', async () => {
    const { rig, helpers } = ownerRig();
    const pending = rig.svc.setEnabled(true);
    await settle();
    helpers[0]!.hello();
    await settle();
    await pending;
    expect(rig.svc.resume().ok).toBe(true);
    rig.pinchAndHold();
    expect(helpers[0]!.held.left).toBe(true);

    helpers[0]!.die();
    // The owner spawned another at once, and the first line in its pipe is `recover` naming left.
    expect(helpers).toHaveLength(2);
    expect(helpers[1]!.lines()[0]).toMatch(/^\d+ v 100$/);
    // The service's own release was handed to an owner that was not ready: answered 0, not written.
    expect(helpers[1]!.lines().some((line) => / r /.test(line))).toBe(false);
    expect(rig.svc.status().injector).toBeNull();

    // The hand stays pinched while the new helper compiles, and after it says hello.
    rig.play(400, () => [hand(PINCH)]);
    helpers[1]!.hello();
    rig.play(600, () => [hand(PINCH)]);
    expect(helpers[1]!.lines().some((line) => / b l 1$/.test(line))).toBe(false);
    expect(helpers[1]!.held.left).toBe(false);
    expect(rig.svc.status().phase).toBe('armed');

    // Open, then pinch: that is a press, on the new helper.
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    rig.play(400, () => [hand(OPEN)]);
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(120, () => [hand(PINCH)]);
    expect(helpers[1]!.lines().filter((line) => / b l 1$/.test(line))).toHaveLength(1);
    expect(helpers[1]!.held.left).toBe(true);
  });

  it('a helper that stops answering mid-hold is ended as the TREE under its launcher (the owner has no other way), and the next one is told `recover`', async () => {
    const { rig, helpers } = ownerRig();
    const pending = rig.svc.setEnabled(true);
    await settle();
    helpers[0]!.hello();
    await settle();
    await pending;
    expect(rig.svc.resume().ok).toBe(true);
    rig.pinchAndHold();
    const hung = helpers[0]!;
    expect(hung.held.left).toBe(true);

    // Alive, and silent: no report for a second. The hand stays pinched throughout.
    hung.hang();
    rig.play(REPORT_SILENCE_MS + 100, () => [hand(PINCH)]);
    // The owner reads whatever is waiting in the pipe before it calls a helper silent (two turns of the loop).
    await settle();
    expect(hung.treeKilled).toBe(true);
    // Not the launcher alone, which would leave a helper that has stopped listening holding the button.
    expect(hung.killed).toBe(false);
    expect(hung.ended).toBe(false);
    expect(helpers).toHaveLength(2);
    expect(helpers[1]!.lines()[0]).toMatch(/^\d+ v 100$/);
    // And the pinch still held presses nothing on the new helper.
    helpers[1]!.hello();
    rig.play(600, () => [hand(PINCH)]);
    expect(helpers[1]!.lines().some((line) => / b l 1$/.test(line))).toBe(false);
    expect(helpers[1]!.held.left).toBe(false);
  });

  it('the owner\'s options and the child are as strict as the owner is: no `killPid` to pass, and `killTree` is not optional', () => {
    // @ts-expect-error `killPid` is not an option any more: nothing is ever ended by a process id the helper reported.
    const stale: GestureInjectorOptions = { scriptDir: 'X:/userData/gesture', killPid: () => {} };
    expect(stale.scriptDir).toBe('X:/userData/gesture');
    // @ts-expect-error a child with no `killTree` is not a child the owner will take: there is no fallback to ending the launcher alone.
    const legless: InjectorChild = { write: () => {}, end: () => {}, kill: () => {}, onLine: () => {}, onExit: () => {} };
    expect(typeof legless.kill).toBe('function');
    const source = readFileSync(join(__dirname, '..', 'src', 'main', 'services', 'gesture-inject.ts'), 'utf8');
    expect(source).not.toContain('killPid');
    expect(source).toMatch(/^ {2}killTree\(\): void;$/m);
    expect(source).not.toMatch(/killTree\?/);
    // The hung helper is ended one way.
    expect(source).toMatch(/try \{\s+quiet\.killTree\(\);\s+\} catch/);
    expect(source).not.toMatch(/else quiet\.kill\(\)/);
  });

  it('a helper that will not start is a fault said in the owner\'s words', async () => {
    const { rig, helpers } = ownerRig();
    const pending = rig.svc.setEnabled(true);
    await settle();
    // Three helpers in a row die without a hello: the owner leaves it dead.
    for (let i = 0; i < 3; i++) helpers[helpers.length - 1]!.die();
    await settle();
    const reply = await pending;
    expect(reply.ok).toBe(false);
    expect(reply.status.phase).toBe('fault');
    expect(reply.status.fault).toBe('injector-failed');
    expect(reply.status.say).toMatch(/THE INJECTOR WOULD NOT START, 3 TIMES/);
    expect(rig.log).toContain('daemon.stop');
  });
});

// ── S7 and elevation ─────────────────────────────────────────────────────────────────────────────

describe('elevation is said, not hidden', () => {
  it('reads a token\'s integrity label', () => {
    expect(elevatedFromGroups('"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""')).toBe(true);
    expect(elevatedFromGroups('"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""')).toBe(false);
    expect(elevatedFromGroups('"Mandatory Label\\System Mandatory Level","Label","S-1-16-16384",""')).toBe(true);
  });

  it('SkynetOS elevated: it still runs, `elevated` is true and the sentence explains it', async () => {
    const rig = new Rig({ elevated: true });
    await rig.on();
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', elevated: true, say: SAY_ELEVATED });
    expect(rig.svc.resume().ok).toBe(true);
  });

  it('the injector saying IT is elevated sets it too', async () => {
    const rig = new Rig();
    const pending = rig.svc.setEnabled(true);
    rig.inj.elevated = true;
    rig.inj.announce();
    await settle();
    rig.inj.report();
    await settle();
    await pending;
    expect(rig.svc.status().elevated).toBe(true);
  });

  it('an elevated foreground window shows as blocked', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    rig.reporting = false;
    rig.inj.report({ blocked: true });
    rig.frame([hand(OPEN)]);
    expect(rig.svc.status().indicator).toEqual({ state: 'blocked', reason: 'elevated-window' });
    expect(rig.svc.status().injector).toMatchObject({ blocked: true });
  });
});

// ── the status push ──────────────────────────────────────────────────────────────────────────────

describe('gestureOs:state', () => {
  it('goes out at no more than ten a second while nothing changes, and at once when the phase does', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.engage();
    const from = rig.published.length;
    const began = rig.clock.now;
    rig.play(1000, () => [hand(OPEN)]);
    const steady = rig.published.slice(from);
    expect(steady.length).toBeGreaterThanOrEqual(8);
    expect(steady.length).toBeLessThanOrEqual(Math.ceil((rig.clock.now - began) / PUBLISH_MIN_MS) + 1);
    expect(steady[steady.length - 1]).toMatchObject({ phase: 'armed', daemon: { source: 'orbbec', fps: 60 } });
    expect(steady[steady.length - 1]!.progress?.aperture).toBeGreaterThan(0.2);

    const before = rig.published.length;
    rig.svc.pause();
    expect(rig.published.length).toBeGreaterThan(before);
    expect(rig.last().phase).toBe('paused');
  });
});

// ── why it paused (2026-12-05) ───────────────────────────────────────────────────────────────────

/*
 * His first real session: "it also turned itself off two times, or at least I wasn't aware of how I
 * turned the program off." Every way out of ARMED that is not his own press on PAUSE now leaves its
 * reason in the status (`pausedBy`), pushed at once, kept until he arms again, and cleared by that.
 */
describe('every way out of ARMED that he did not ask for says why, until he arms again (pausedBy)', () => {
  /** It left ARMED for `code`: in the status, in the last push, stamped with the wall clock, and logged. */
  function says(rig: Rig, code: string, say?: string): void {
    const why = rig.svc.status().pausedBy;
    expect(why).toMatchObject({ code });
    if (say !== undefined) expect(why!.say).toBe(say);
    expect(why!.at).toBeGreaterThanOrEqual(T0);
    expect(why!.at).toBeLessThanOrEqual(rig.clock.now);
    expect(rig.last().pausedBy).toEqual(why);
    expect(rig.log.some((line) => line.startsWith(`log paused (${code})`))).toBe(true);
  }

  /** A press on ARM clears it: armed, and nothing to explain. */
  function armClears(rig: Rig): void {
    // A moment for him to reach for it, and for the helper to report what the last batch let go of.
    rig.clock.advance(100);
    const reply = rig.svc.resume('hand');
    expect(reply).toMatchObject({ ok: true, status: { phase: 'armed', pausedBy: null } });
    expect(rig.last().pausedBy).toBeNull();
  }

  /** A whole click a hand made: in, closed, open again. The left button went down and came up. */
  function handClicks(rig: Rig): void {
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, PINCH, t))]);
    rig.play(60, () => [hand(PINCH)]);
    rig.play(120, (t) => [hand(blendPose(PINCH, OPEN, t))]);
    expect(rig.commands().some((c) => c.op === 'button' && c.button === 'left' && !c.down)).toBe(true);
  }

  it('nothing to say at a start, while armed, or after his own press on PAUSE', async () => {
    const rig = new Rig();
    await rig.on();
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', pausedBy: null });
    expect(rig.svc.resume('hand').status.pausedBy).toBeNull();
    rig.play(300, () => [hand(OPEN)]);
    rig.svc.pause();
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', pausedBy: null });
    expect(rig.log).toContain('log left ARMED: PAUSE was pressed');
  });

  it('the JARVIS window minimised or closed', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.svc.indicatorHidden();
    expect(rig.svc.status().phase).toBe('paused');
    says(rig, 'indicator-hidden', SAY_INDICATOR_GONE);
    expect(rig.svc.status().pausedBy!.afterHandClick).toBe(false);
    armClears(rig);
  });

  it('a display added, removed or changed', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.svc.displayChanged();
    says(rig, 'displays-changed', SAY_DISPLAYS);
    armClears(rig);
  });

  it('the daemon stopping: a fault while it is started again, then paused, and still saying why', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.daemon.emit({ kind: 'down', why: 'it exited with code 1', restarting: true });
    expect(rig.svc.status().phase).toBe('fault');
    says(rig, 'daemon-lost', SAY_DAEMON_RESTARTING);
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_DAEMON_BACK, pausedBy: { code: 'daemon-lost' } });
    armClears(rig);
  });

  it('the daemon stopping for a moment, said in its own words when it is not being started again', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.daemon.emit({ kind: 'down', why: 'it exited', restarting: false });
    says(rig, 'daemon-lost', SAY_DAEMON_STOPPED);
  });

  it('a daemon that was started again, whose going nobody heard', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.daemon.emit({ kind: 'ready', hello: HELLO, restarted: true });
    expect(rig.svc.status().phase).toBe('paused');
    says(rig, 'daemon-restarted', SAY_DAEMON_BACK);
    armClears(rig);
  });

  it('the camera leaving the USB bus', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.daemon.emit({ kind: 'hello', hello: { ...HELLO, device: null } });
    says(rig, 'camera-gone', SAY_CAMERA_GONE);
    rig.daemon.emit({ kind: 'hello', hello: HELLO });
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', pausedBy: { code: 'camera-gone' } });
    armClears(rig);
  });

  it('a button the injector reports held that gestures did not press', async () => {
    const rig = new Rig();
    await rig.armed();
    const LEFT: HeldState = { left: true, right: false, ctrl: false };
    rig.inj.stuck = { left: true };
    rig.inj.held = { ...LEFT };
    rig.clock.advance(OWED_AFTER_MS + 200);
    expect(rig.svc.status().phase).toBe('paused');
    says(rig, 'held-unasked', sayOwed(LEFT));
    // Refused while it is owed, and the reason stands.
    expect(rig.svc.resume('hand').ok).toBe(false);
    expect(rig.svc.status().pausedBy).toMatchObject({ code: 'held-unasked' });
    rig.inj.handClick();
    rig.clock.advance(200);
    armClears(rig);
  });

  it('the gesture machine throwing', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.throwNext = new Error('a bad frame');
    rig.frame([hand(OPEN)]);
    expect(rig.svc.status().phase).toBe('paused');
    says(rig, 'machine-error');
    expect(rig.svc.status().pausedBy!.say).toMatch(/a bad frame/);
    armClears(rig);
  });

  it('the hands going into the Workbench; coming out it stays paused and still says why', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.svc.setRoute('workbench');
    // Armed going in: a person's press that takes the globe out goes on on the desktop, and it says so.
    says(rig, 'workbench', SAY_ARM_INSIDE);
    rig.svc.setRoute('desktop');
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', pausedBy: { code: 'workbench' } });
    armClears(rig);
  });

  it('a systems check', async () => {
    const rig = new Rig();
    await rig.armed();
    await rig.svc.check();
    expect(rig.svc.status().phase).toBe('paused');
    says(rig, 'check', SAY_CHECK_PAUSED);
    armClears(rig);
  });

  it('a sentence, and a stop for JARVIS, each say which', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.svc.pause('voice');
    says(rig, 'voice', SAY_VOICE_PAUSED);
    armClears(rig);
    rig.svc.pause('turn-stop');
    says(rig, 'turn-stop', SAY_TURN_STOP_PAUSED);
    armClears(rig);
  });

  it('the emergency stop: STOPPED says so; after RE-ARM, paused, it still says why', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.pressStopKey!();
    expect(rig.svc.status().phase).toBe('stopped');
    says(rig, 'emergency-stop', SAY_EMERGENCY_STOPPED);
    rig.inj.handMoves(rig.clock.now);
    expect(rig.svc.rearm().status).toMatchObject({ phase: 'paused', pausedBy: { code: 'emergency-stop' } });
    armClears(rig);
  });

  it('PAUSE pressed a moment after a click a HAND made, with the real mouse untouched: a hand pressed it', async () => {
    const rig = new Rig();
    await rig.armed();
    handClicks(rig);
    rig.svc.pause();
    says(rig, 'gesture-press', SAY_GESTURE_PRESS);
    expect(rig.svc.status().pausedBy!.afterHandClick).toBe(true);
    armClears(rig);
  });

  it('PAUSE pressed after the real mouse moved, or long after the hand\'s click, is his own press', async () => {
    const moved = new Rig();
    await moved.armed();
    handClicks(moved);
    moved.inj.handMoves(moved.clock.now);
    moved.svc.pause();
    expect(moved.svc.status()).toMatchObject({ phase: 'paused', pausedBy: null });

    const later = new Rig();
    await later.armed();
    handClicks(later);
    later.play(HAND_CLICK_MS + 200, () => [hand(OPEN)]);
    later.svc.pause();
    expect(later.svc.status()).toMatchObject({ phase: 'paused', pausedBy: null });
  });

  it('a pause of any kind just after a hand\'s click says that click most likely did it', async () => {
    const rig = new Rig();
    await rig.armed();
    handClicks(rig);
    rig.svc.indicatorHidden();
    says(rig, 'indicator-hidden');
    expect(rig.svc.status().pausedBy).toMatchObject({ afterHandClick: true, say: `${SAY_INDICATOR_GONE} ${SAY_AFTER_HAND_CLICK}` });
  });

  it('already paused, a later event does not overwrite why it left ARMED', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.svc.indicatorHidden();
    rig.svc.displayChanged();
    await rig.svc.check();
    rig.svc.pause('voice');
    rig.svc.pause();
    expect(rig.svc.status().pausedBy).toMatchObject({ code: 'indicator-hidden' });
    // A refused arm leaves it standing too: it is still the answer.
    rig.indicatorCanShow = false;
    expect(rig.svc.resume('hand').ok).toBe(false);
    expect(rig.svc.status().pausedBy).toMatchObject({ code: 'indicator-hidden' });
  });

  it('switched off, and on again: nothing to explain (S2: every start is paused, and says so itself)', async () => {
    const rig = new Rig();
    await rig.armed();
    rig.svc.displayChanged();
    expect(rig.svc.status().pausedBy).not.toBeNull();
    await rig.svc.setEnabled(false);
    expect(rig.svc.status().pausedBy).toBeNull();
    await rig.on();
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', pausedBy: null });
  });
});

// ── ARM opens the Workbench; coming out by his own press goes on on the desktop (2026-12-05) ─────

/*
 * William, 2026-12-05: "Yes to pause cursor control in workbench, agreed to open Jarvis inside the
 * workbench ... I think ARM should open the workbench, and if the user leaves the workbench gesture
 * control continues for the out of workbench experience as the cursor control / desktop control etc".
 *
 * The JARVIS window's side is two calls: ARM asks it to go inside (`openWorkbench`, index.ts), and the
 * window, its globe back out, says whose press took it out (`workbenchOut`). Between them the route is
 * changed by the Workbench's own road (services/workbench-hands.ts `setRoute`), as before.
 */
describe('ARM opens the Workbench, and a person\'s press that takes the globe out arms the desktop', () => {
  /** On, paused, the window's side wired; ARM pressed; the window went inside. */
  async function inside(): Promise<Rig> {
    const rig = new Rig({ workbench: true });
    await rig.on();
    const reply = rig.svc.resume('hand');
    expect(reply).toMatchObject({ ok: true, code: 'workbench', say: SAY_ARM_WORKBENCH, status: { phase: 'paused' } });
    expect(rig.workbenchAsks).toBe(1);
    rig.svc.setRoute('workbench');
    return rig;
  }
  /** The window has put the globe back (the route), and says whose press it was. */
  function out(rig: Rig, by: 'hand' | 'sentence') {
    rig.svc.setRoute('desktop');
    rig.clock.advance(400);
    return rig.svc.workbenchOut(by);
  }

  it('ARM (a press): the JARVIS window is asked to go inside, every check made first; the desktop stays paused and clicks nothing', async () => {
    const rig = await inside();
    expect(rig.indicatorShown).toBeGreaterThanOrEqual(1);
    // Nothing was resumed on the desktop: the machine never saw `resume`.
    expect(rig.inputs.some((input) => input.resume)).toBe(false);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_ARM_INSIDE });
    expect(rig.svc.route()).toBe('workbench');
    rig.pinchAndHold();
    expect(rig.downs()).toBe(0);

    // Refused by a check: the window is not asked, and the reason is said.
    const blocked = new Rig({ workbench: true, displays: [PRIMARY] });
    await blocked.on();
    const no = blocked.svc.resume('hand');
    expect(no.ok).toBe(false);
    expect(no.say).toMatch(/Input path/);
    expect(blocked.workbenchAsks).toBe(0);
  });

  it('out by OUT, Esc or F11 (a person\'s press): armed on the desktop, nothing left to explain', async () => {
    const rig = await inside();
    const reply = out(rig, 'hand');
    expect(reply).toMatchObject({ ok: true, status: { phase: 'armed', pausedBy: null } });
    expect(rig.svc.route()).toBe('desktop');
    rig.pinchAndHold();
    expect(rig.downs()).toBe(1);
  });

  it('out by a person\'s press, and a check refuses: paused, and it says which', async () => {
    const rig = await inside();
    rig.indicatorCanShow = false;
    const reply = out(rig, 'hand');
    expect(reply.ok).toBe(false);
    expect(reply.status).toMatchObject({ phase: 'paused', pausedBy: { code: 'workbench-out', say: sayOutRefused(SAY_NO_INDICATOR) } });
    expect(rig.last().pausedBy).toMatchObject({ code: 'workbench-out' });
    // ARM itself still works afterwards, and clears it.
    rig.indicatorCanShow = true;
    rig.svc.setRoute('desktop');
    expect(rig.svc.resume('hand')).toMatchObject({ ok: true, code: 'workbench' });
  });

  it('out by words ("step out"): the show-hand wait, and the hand that is shown arms the DESKTOP', async () => {
    const rig = await inside();
    const reply = out(rig, 'sentence');
    expect(reply).toMatchObject({ ok: true, code: 'show-hand', say: SAY_SHOW_HAND });
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', indicator: { state: 'paused', reason: 'show-hand' } });
    rig.showHandMotion();
    expect(rig.svc.status().phase).toBe('armed');
    expect(rig.svc.route()).toBe('desktop');
    // Not back into the globe: the Workbench was asked for once, by the ARM.
    expect(rig.workbenchAsks).toBe(1);
  });

  it('a press the desktop helper may have made is words too', async () => {
    const rig = await inside();
    rig.automation = true;
    expect(out(rig, 'hand')).toMatchObject({ code: 'show-hand' });
    expect(rig.svc.status().phase).toBe('paused');
  });

  it('the JARVIS window hidden or closed while inside: paused, nothing goes on, and it says why', async () => {
    for (const order of ['hidden-first', 'route-first'] as const) {
      const rig = await inside();
      if (order === 'hidden-first') { rig.svc.indicatorHidden(); rig.svc.setRoute('desktop'); } else { rig.svc.setRoute('desktop'); rig.svc.indicatorHidden(); }
      const reply = rig.svc.workbenchOut('hand');
      expect(reply, order).toMatchObject({ ok: true, say: null, status: { phase: 'paused' } });
      expect(rig.svc.status().pausedBy, order).toMatchObject({ code: 'indicator-hidden' });
      expect(rig.inputs.some((input) => input.resume), order).toBe(false);
    }
  });

  it('a display change, the emergency stop, PAUSE or a check while inside: nothing goes on', async () => {
    const cases: [string, (rig: Rig) => void | Promise<unknown>, string | null][] = [
      ['display', (rig) => rig.svc.displayChanged(), 'displays-changed'],
      ['stop key', (rig) => rig.pressStopKey!(), 'emergency-stop'],
      ['PAUSE', (rig) => { rig.svc.pause(); }, null],
      ['check', (rig) => rig.svc.check(), 'check']
    ];
    for (const [name, act, code] of cases) {
      const rig = await inside();
      await act(rig);
      const reply = out(rig, 'hand');
      expect(reply.status.phase, name).not.toBe('armed');
      expect(rig.inputs.some((input) => input.resume), name).toBe(false);
      if (code) expect(rig.svc.status().pausedBy, name).toMatchObject({ code });
      else expect(rig.svc.status().pausedBy, name).toBeNull();
    }
  });

  it('inside without ARM (F11 while paused): out by his press leaves it paused, and says nothing', async () => {
    const rig = new Rig({ workbench: true });
    await rig.on();
    rig.svc.setRoute('workbench');
    expect(rig.svc.status().say).toBe(SAY_IN_WORKBENCH);
    expect(out(rig, 'hand')).toMatchObject({ ok: true, say: null, status: { phase: 'paused', pausedBy: null } });
  });

  it('inside while ARMED (F11 with hands armed): out by his press goes on armed', async () => {
    const rig = new Rig({ workbench: true });
    // Armed on the desktop the old way (the window could not be asked), then F11.
    rig.workbenchOpens = false;
    await rig.armed();
    rig.svc.setRoute('workbench');
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_ARM_INSIDE });
    expect(out(rig, 'hand').status.phase).toBe('armed');
  });

  it('ARM pressed while already inside: the hands go on onto the desktop when he comes out', async () => {
    const rig = new Rig({ workbench: true });
    await rig.on();
    rig.svc.setRoute('workbench');
    expect(rig.svc.resume('hand')).toMatchObject({ ok: true, say: SAY_ARM_INSIDE, status: { phase: 'paused' } });
    expect(rig.workbenchAsks).toBe(0);
    // A SENTENCE inside is still refused: the show-hand motion would be read by the globe too. It says the way that arms.
    expect(rig.svc.resume('sentence')).toMatchObject({ ok: false, say: SAY_ARM_INSIDE });
    expect(out(rig, 'hand').status.phase).toBe('armed');
  });

  it('coming out says why it is paused until the window says whose press it was; too late, nothing goes on', async () => {
    const rig = await inside();
    rig.svc.setRoute('desktop');
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', pausedBy: { code: 'workbench', say: SAY_OUT_OF_WORKBENCH } });
    rig.clock.advance(WORKBENCH_OUT_MS + 100);
    expect(rig.svc.workbenchOut('hand')).toMatchObject({ ok: true, say: null, status: { phase: 'paused' } });
    // Said once: a second word from the window changes nothing either.
    expect(rig.svc.workbenchOut('hand').status.phase).toBe('paused');
  });

  it('ARM by words: the show-hand wait first, then into the Workbench', async () => {
    const rig = new Rig({ workbench: true });
    await rig.on();
    expect(rig.svc.resume('sentence')).toMatchObject({ code: 'show-hand' });
    rig.showHandMotion();
    expect(rig.workbenchAsks).toBe(1);
    expect(rig.svc.status()).toMatchObject({ phase: 'paused', say: SAY_ARM_WORKBENCH });
  });

  it('a Workbench that does not open: the next ARM after WORKBENCH_OPEN_MS arms the desktop, as ARM always did', async () => {
    const rig = new Rig({ workbench: true });
    await rig.on();
    expect(rig.svc.resume('hand')).toMatchObject({ code: 'workbench' });
    rig.clock.advance(1000);
    // Pressed again soon: asked again (the window may still be loading).
    expect(rig.svc.resume('hand')).toMatchObject({ code: 'workbench' });
    rig.clock.advance(WORKBENCH_OPEN_MS);
    expect(rig.svc.resume('hand')).toMatchObject({ ok: true, status: { phase: 'armed' } });
    expect(rig.workbenchAsks).toBe(2);

    // An ask long gone is forgotten: ARM, much later, asks for the globe again.
    const later = new Rig({ workbench: true });
    await later.on();
    later.svc.resume('hand');
    later.clock.advance(WORKBENCH_ASK_LIVES_MS + 100);
    expect(later.svc.resume('hand')).toMatchObject({ code: 'workbench', status: { phase: 'paused' } });
    expect(later.workbenchAsks).toBe(2);
  });

  it('an ask that never went in is forgotten: F11 long afterwards carries nothing, a slow window in time still does', async () => {
    const late = new Rig({ workbench: true });
    await late.on();
    expect(late.svc.resume('hand')).toMatchObject({ code: 'workbench' });
    late.clock.advance(WORKBENCH_ASK_LIVES_MS + 100);
    late.svc.setRoute('workbench');
    expect(late.svc.status().say).toBe(SAY_IN_WORKBENCH);
    expect(out(late, 'hand').status.phase).toBe('paused');

    const slow = new Rig({ workbench: true });
    await slow.on();
    slow.svc.resume('hand');
    slow.clock.advance(WORKBENCH_OPEN_MS + 2000);
    slow.svc.setRoute('workbench');
    expect(out(slow, 'hand').status.phase).toBe('armed');
  });

  it('a window side that cannot be asked, or is not wired: ARM arms the desktop, as before', async () => {
    const refusing = new Rig({ workbench: true });
    refusing.workbenchOpens = false;
    await refusing.on();
    expect(refusing.svc.resume('hand')).toMatchObject({ ok: true, status: { phase: 'armed' } });
    const unwired = new Rig();
    await unwired.on();
    expect(unwired.svc.resume('hand')).toMatchObject({ ok: true, status: { phase: 'armed' } });
    expect(unwired.svc.workbenchOut('hand')).toMatchObject({ ok: true, say: null });
  });
});
