import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { app, globalShortcut, screen } from 'electron';
import type { CheckLine, DaemonHello, FrameWatch, HandFrame } from '@shared/hand-frame.js';
import { DEFAULT_OS_CONFIG, createOsControl, type OsControl, type OsControlConfig, type OsFacts, type OsStepOutput, type PixelRect } from '@shared/gesture-os.js';
import {
  GESTURE_OS_OFF,
  GESTURE_TICK_MS,
  INJECT_REPORT_STALE_MS,
  type GestureOsFault,
  type GestureOsPhase,
  type GestureOsReply,
  type GestureOsStatus,
  type GestureOsTeardownFault,
  type GesturePauseCode,
  type GesturePausedBy
} from '@shared/gesture-os-status.js';
import { armingBlocker, calibrationLine, firstFailure, inputPathLine, mergeCheck, type StoredDeskCalibration } from '@shared/gesture-os-check.js';
import { createLatencyWindow } from '@shared/gesture-os-measure.js';
import { createShowHand, type ShowHand } from '@shared/gesture-os-show-hand.js';
import { OUT_BY_HAND, OUT_BY_SENTENCE, PAUSE_BY_SENTENCE } from '@shared/gesture-os-words.js';
import { gestureOsConfig, resolveGestureHome, stopKeyProblem, type GestureOsConfig } from '@shared/gesture-os-settings.js';
import type { DisplayRect, HeldState, InjectReport, OsCommand, ReleaseReason } from '@shared/os-command.js';
import { WIRE_VERSION } from '../../inject/wire.js';
import { confirmBounds, nativeQuestionOpen, onNativeQuestion } from './confirm-window.js';
import { createGestureDaemon, daemonFailureCode, watchKeyFrom, type DaemonEvent, type GestureDaemon } from './gesture-daemon.js';
import { createGestureInjector, pendingRecovery, type GestureInjector, type InjectorStatus } from './gesture-inject.js';
import { programRoot } from './home.js';
import { getSettings, setGestureOsEnabled as writeGestureOsEnabled } from './settings.js';

/**
 * Gesture control of the desktop: the service (docs/13-GESTURE.md; docs/07 § Gesture control of
 * the desktop).
 *
 * The parts are each someone else's and each tested alone: the daemon speaks HandFrames
 * (services/gesture-daemon.ts), the machine decides (packages/shared/gesture-os.ts), the injector
 * presses (services/gesture-inject.ts). This file is where they become one system, in main, and
 * where every safety rule that needs all three is kept. It owns the machine, the injector's owner
 * and the tick timer, and it adds exactly nothing to what can be injected: the only commands it
 * ever writes itself are `release`.
 *
 * WHAT IT OWES THE MACHINE (its author's list, gesture-os.ts § What the caller owes it)
 *
 *   - `step` with every parsed frame, AND every GESTURE_TICK_MS with `frame: null`, so a silent
 *     daemon is noticed by something that is still being called.
 *   - `atMs` from `Date.now()`, the clock the injector stamps `physicalAt` on.
 *   - each step's commands handed to the injector as ONE batch, in order.
 *   - `report: null` when the injector's last report is older than INJECT_REPORT_STALE_MS, and
 *     whenever the injector is not ready: without a report the machine drives nothing, so it can
 *     never believe a button down that `send` (which writes nothing until the helper has said
 *     hello, and returns 0) never pressed.
 *   - `resume` and `rearm` as ONE-STEP inputs. They are never stored as facts.
 *
 * THE RULES KEPT HERE (docs/13 § Safety)
 *
 *   S1  Every way out lets go FIRST: the switch going off, pause, the emergency stop, a display
 *       change, the daemon dying, the injector dying, the app quitting. In each the first thing
 *       this file does is put a `release` in front of the injector, before a process is stopped
 *       or a state is changed. (The injector's own dead-man and its release on stdin closing are
 *       what cover main dying; nothing here has to run for those.)
 *   S2  Every start ends paused. A new machine is made at every switch-on, and a machine is born
 *       paused; nothing in the bring-up ever passes `resume`.
 *   S3  The emergency stop is a global hotkey, latched HERE as well as in the machine, so it
 *       survives the switch being cycled. Only `rearm` clears it, and that leaves it paused. With
 *       no working stop key the machine is not armed at all.
 *   S5  One switch, `gesture.os.enabled`. This file writes it only from `setEnabled`, which only
 *       the user-only channel and the tray reach. Off: no daemon, no injector, no camera.
 *   S6  The confirmation windows' rectangles are read from the real windows at every step and
 *       handed to the machine. If they cannot be read, every press is refused.
 *
 * The core (`createGestureOs`) takes everything it touches as a dependency, so the tests run it
 * against a fake daemon, a fake injector owner and a fake clock. The bottom of the file is the
 * Electron wiring, and the only part that knows about windows, the screen and the hotkey.
 */

/* ────────────────────────── the sentences ────────────────────────── */

export const SAY_OFF = 'Gesture control is switched off. Switch it on first.';
export const SAY_STARTING = 'Gesture control is still starting. It will be ready, and paused, in a moment.';
export const SAY_STOPPED = 'The emergency stop is on. Move the real mouse and press RE-ARM yourself; it will stay paused until you resume.';
export const SAY_ELEVATED =
  'SkynetOS is running as administrator, which it must not be: gestures could then drive elevated windows, and "blocked" would never be reported. Close it and start it without elevation.';
export const SAY_DISPLAYS = 'The displays changed, so gestures are paused. Resume when the screens have settled.';
export const SAY_DAEMON_RESTARTING = 'The gesture daemon stopped and is being started again. Gestures are paused.';
export const SAY_DAEMON_BACK = 'The gesture daemon is back. Gestures are paused: resume when you are ready.';
export const SAY_DAEMON_DOWN = 'The gesture daemon is not running.';
export const SAY_INJECTOR_RESTARTING = 'The injector stopped and is being started again. Nothing is held.';
export const SAY_NO_CHECK = 'The systems check has not finished.';
export const SAY_NOT_ARMED = 'Gestures did not arm.';
export const SAY_CAMERA_MISSING =
  'The depth camera is not on the USB bus. Plug the Gemini 335 into a USB 3 port; it is looked for again every two seconds.';
export const SAY_INDICATOR_GONE =
  'Gestures are paused: the JARVIS window, which shows what your hands are doing, left the screen. Open it and resume.';
const HELD_NAMES: readonly (readonly [keyof HeldState, string])[] = [['left', 'the left button'], ['right', 'the right button'], ['ctrl', 'Ctrl']];
/** What to say when Windows may still hold something gestures did not ask for. */
export const sayOwed = (what: HeldState): string => {
  const names = HELD_NAMES.filter(([key]) => what[key]).map(([, name]) => name);
  const held = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? 'a button';
  return `The injector reports ${held} held down, and gestures did not ask for that. A release has been sent again, and gestures will not arm while it stays. If it stays, click the real mouse once.`;
};
/** What a sentence that asks to arm is answered with: the wait has begun. The window side has its own words for `show-hand`. */
export const SAY_SHOW_HAND = 'Open your hand, close it, open it again.';
export const SAY_ASKED_TOO_OFTEN =
  'I have been asked to arm by voice three times in a minute. I will not arm by voice for the next minute: press ARM yourself.';
export const SAY_REARM_NO_INJECTOR =
  'Re-arming needs the injector running, so that it can see your hand on the real mouse. Switch gesture control on, move the mouse, then press RE-ARM.';
export const SAY_NO_HAND = "I didn't see your hand.";
export const SAY_AUTOMATION =
  'JARVIS is moving the mouse or typing, or has only just stopped. Gesture control is not switched on or re-armed then: wait a moment and press it yourself.';
export const SAY_REARM_HAND = 'Re-arming takes your hand on the real mouse. Move the mouse, then press RE-ARM.';
export const SAY_NO_INDICATOR =
  'Gestures do not arm unless the JARVIS window is on screen: it is the only place that shows what your hands are doing.';
// WORKBENCH (docs/14 § Presence): said while the Workbench has the hands, and the answer to every ask to arm meanwhile.
export const SAY_IN_WORKBENCH =
  'Your hands are in the Workbench. The desktop is paused while you are inside the globe, and it stays paused when you come out.';
/*
 * ARM OPENS THE WORKBENCH, AND COMING OUT GOES ON ON THE DESKTOP (2026-12-05). William: "I think ARM
 * should open the workbench, and if the user leaves the workbench gesture control continues for the out
 * of workbench experience as the cursor control / desktop control etc".
 */
export const SAY_ARM_WORKBENCH =
  'Into the Workbench: your hands drive the globe, and the desktop stays paused while you are inside. Come out with OUT, Esc or F11 and they drive the desktop. If the globe does not open, press ARM again after a few seconds to arm the desktop.';
export const SAY_ARM_INSIDE = 'Your hands are in the Workbench. Come out with OUT, Esc or F11 and they drive the desktop.';
export const SAY_OUT_OF_WORKBENCH =
  'You came out of the Workbench, and the desktop is paused: gestures go on there only when you come out with OUT, Esc or F11 yourself. Press ARM to start again.';
export const sayOutRefused = (why: string): string => `You came out of the Workbench, and the desktop did not arm: ${why}`;
/** After a person's press takes the globe out, this long for the JARVIS window to say so (`workbenchOut`). */
export const WORKBENCH_OUT_MS = 5000;
/** ARM asked for the Workbench and the globe has not gone in this long after: the next ARM arms the desktop, as before. */
export const WORKBENCH_OPEN_MS = 4000;
/**
 * How long ARM's ask makes the globe's going in "by ARM" (a JARVIS window opened cold, loaded and laid out
 * is slower than WORKBENCH_OPEN_MS). Going in later than this, by F11 or "go inside", carries nothing.
 */
export const WORKBENCH_ASK_LIVES_MS = 15000;
export const sayStopKeyTaken = (accelerator: string): string =>
  `The emergency stop key ${accelerator} could not be registered: another program holds it, or it is not a chord Windows will take. Gestures are not armed without a stop key. Set gesture.os.stopKey in settings.json to another chord with Ctrl in it.`;
export const sayTestSource = (source: string): string =>
  `The daemon is running on its ${source} source. That is for tests, and it never drives the real mouse.`;

/*
 * WHY IT PAUSED (2026-12-05). William's first real session: "it turned itself off two times, or at least
 * I wasn't aware of how I turned the program off". Every way out of ARMED that is not his own press on
 * PAUSE now says which it was, at the time, in `status.pausedBy`, and keeps saying it until he arms again
 * (gesture-os-status.ts `GesturePauseCode`). These are the sentences for the ways that had none.
 */
export const SAY_DAEMON_STOPPED = 'The gesture daemon stopped. Gestures are paused.';
export const SAY_CAMERA_GONE = 'The depth camera left the USB bus, so gestures were paused. They stay paused when it comes back: press ARM.';
export const SAY_CHECK_PAUSED = 'A systems check ran, and a check pauses gestures first. Press ARM to go on.';
export const SAY_VOICE_PAUSED =
  'A sentence paused gestures ("pause gestures", "hands off", "stop"), or a stop for JARVIS did (Esc, STOP, or a voice turn that timed out). Press ARM to go on.';
export const SAY_TURN_STOP_PAUSED =
  'A stop for JARVIS paused gestures too: Esc, STOP, "Jarvis, stop", or a voice turn that timed out after a minute. Press ARM to go on.';
export const SAY_GESTURE_PRESS =
  'PAUSE was pressed a moment after a click your hand made, with the real mouse untouched: your hand most likely pressed it. Press ARM to go on.';
export const SAY_CLOCK_PAUSED = 'The clock ran backwards, so the gesture machine let go of everything and paused. Press ARM to go on.';
export const SAY_EMERGENCY_STOPPED = 'The emergency stop key was pressed, which lets go of everything and latches.';
/** Added to a pause that came a moment after a click a hand made: that click most likely did it. */
export const SAY_AFTER_HAND_CLICK = 'It came a moment after a click your hand made, with the real mouse untouched, so that click most likely did it.';
/**
 * A pause this soon after a left-button up that a HAND made, with no real-mouse event since, is put down
 * to that click: a minimise, a close, a taskbar button, PAUSE itself. A click reaches its window on the
 * button-up, and the window's answer reaches main within a few milliseconds; a second is generous.
 */
export const HAND_CLICK_MS = 1000;

/**
 * HANDS LEFT OUT, where the windows can see them. Two counts, of different hands: the ones the
 * daemon itself left out of `hands` before sending (`status.hands_omitted_total`; null when this
 * daemon does not say it on the wire) and the ones SkynetOS's sanitiser then dropped from frames it
 * kept (`DaemonCounters.handsDropped`). `GestureOsStatus` has no field for either, so they are
 * shown in the systems check's line for the model (line 6), as it is handed to the windows: the
 * line as it was answered, and after it the two counts as they stand NOW. Nothing is added while
 * both are zero, and the lines the service itself judges by (`firstFailure`, `armingBlocker`) are
 * never the decorated ones. Returns the very array it was given when there is nothing to add.
 */
export function withHandsLeftOut(lines: CheckLine[] | null, daemonOmitted: number | null, sanitiserDropped: number): CheckLine[] | null {
  if (!lines || ((daemonOmitted ?? 0) <= 0 && sanitiserDropped <= 0)) return lines;
  const said = `hands left out since the daemon started: ${daemonOmitted === null ? 'the daemon does not say' : `${daemonOmitted} by the daemon`}, ${sanitiserDropped} dropped by the sanitiser`;
  return lines.map((line) => (line.n === 6 && line.id === 'model' ? { ...line, value: line.value ? `${line.value}; ${said}` : said } : line));
}

/* ────────────────────────── the core ────────────────────────── */

export interface GestureOsDeps {
  /** `gesture` in settings.json, read now and checked (packages/shared/gesture-os-settings.ts). */
  config(): GestureOsConfig;
  /** Write `gesture.os.enabled`, and only that. */
  writeEnabled(on: boolean): { ok: boolean; error?: string };
  createDaemon(config: GestureOsConfig): GestureDaemon;
  createInjector(): GestureInjector;
  createMachine?(config: OsControlConfig): OsControl;
  /** Where SkynetOS confirmation windows are now, in virtual-desktop pixels (S6). May throw. */
  confirmRects(): PixelRect[];
  /**
   * Is a NATIVE confirmation box open (S6)? Its rectangle cannot be read, so while this is true the
   * machine presses nothing anywhere. May throw: not knowing is treated as open.
   */
  nativeQuestion(): boolean;
  /**
   * Where the SkynetOS windows are that can show an agent's prompt or an embedded claude.ai page
   * (the console, chat and face windows; every window of ours but the board and JARVIS), in
   * virtual-desktop pixels (S6). May throw: not knowing is treated as everywhere.
   */
  agentRects(): PixelRect[];
  /**
   * A plan, a taught action's replay or dictation is running, or ended within the last two
   * seconds. Then a click on the switch or on RE-ARM may be the desktop helper's and not a hand's:
   * gesture control is not switched on, re-armed or armed by a click while it is true.
   */
  automationRecent(): boolean;
  /**
   * What an earlier injector may have left down: the owner's `might-hold.json` beside its script
   * (`pendingRecovery`, services/gesture-inject.ts), written before a press and removed only by a
   * report that proves the button up. Not null: a recovery is pending, and nothing arms.
   */
  pendingRecovery(): HeldState | null;
  /** The desk calibration, when one has been made. */
  calibration(): StoredDeskCalibration | null;
  /** The displays as Electron reads them, in physical pixels; null when they cannot be read. */
  displays(): DisplayRect[] | null;
  /** Is SkynetOS itself running elevated? Asked at each switch-on. */
  elevated(): Promise<boolean>;
  /** Register the emergency stop. False when the chord is taken. */
  registerStopKey(accelerator: string, onPress: () => void): boolean;
  unregisterStopKey(accelerator: string): void;
  /** The status, out to the board and the JARVIS window. */
  publish(status: GestureOsStatus): void;
  /**
   * Put the indicator's only home, the JARVIS window, on screen: open it if it is closed, restore
   * it if it is minimised. True when it is on screen afterwards. Hands never move the mouse with
   * the indicator off screen (docs/13).
   */
  showIndicator(): boolean;
  now(): number;
  perfNow(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** A repeating timer: the tick. */
  setTicker(fn: () => void, ms: number): unknown;
  clearTicker(handle: unknown): void;
  log(line: string): void;
  /** The wire version this build speaks, for line 9. */
  expectedWire: number;
  /** How long line 9 waits for the injector's hello. Start-up is 0.4 s warm, 1.3 s cold. */
  injectorWaitMs?: number;
  /** Nobody present for this long and the daemon is told `mode: idle`. Default IDLE_AFTER_MS. */
  idleAfterMs?: number;
  /**
   * WORKBENCH (docs/14 § Presence): the frame tap. Every parsed frame, after the machine has been
   * stepped with it, with this service's clock. It reads; it cannot press. A tap that throws is logged.
   */
  onFrame?(frame: HandFrame, atMs: number): void;
  /**
   * ARM OPENS THE WORKBENCH (2026-12-05, William). Ask the JARVIS window, already on screen, to take
   * its globe inside. True: asked (the route changes to `workbench` when the window has gone in, by the
   * Workbench's own road, services/workbench-hands.ts). False: it could not be asked. Absent, or null:
   * nobody wired it, and ARM arms the desktop as it always did.
   */
  openWorkbench?(): boolean | null;
  /**
   * Tests and the measurement script only: let a synthetic or replayed source arm. The app never
   * sets it, so a scripted hand can never reach the real mouse.
   */
  allowTestSources?: boolean;
}

export interface GestureOsService {
  status(): GestureOsStatus;
  setEnabled(on: boolean): Promise<GestureOsReply>;
  /**
   * Arm. `hand`: a person pressed ARM (or chose it in the palette): armed at once, unless the
   * desktop helper has been clicking. `sentence`: words asked for it, and words are bound to
   * nobody, so nothing arms yet: a ten-second wait opens (`show-hand`) and gestures arm only when
   * one hand opens, closes and opens again in front of the screen (gesture-os-show-hand.ts).
   *
   * What a sentence is answered with, for the window side:
   *   asked     `ok: true,  code: 'show-hand',       say: SAY_SHOW_HAND`, and `status.indicator` is
   *             `{ state: 'paused', reason: 'show-hand' }` for as long as the wait is open
   *   capped    `ok: false, code: 'asked-too-often', say: SAY_ASKED_TOO_OFTEN`: the fourth ask in
   *             SHOW_HAND_ASK_WINDOW_MS, and every ask for that long after it
   *   timed out no reply (nobody is waiting for one): a pushed status with `say: SAY_NO_HAND`,
   *             phase `paused`, and the `show-hand` reason gone
   *   shown     a pushed status with phase `armed`
   * `code` is not in `GestureOsReply` (packages/shared/gesture-os-status.ts) yet; it rides on the reply.
   */
  resume(by?: 'hand' | 'sentence'): GestureOsReply;
  /**
   * LEAVING THE WORKBENCH CONTINUES ON THE DESKTOP (2026-12-05). The JARVIS window has put its globe
   * back, and says who took it out. `hand`: a person's own press (OUT clicked, Esc, F11, each one the
   * browser vouches for): the desktop is armed now by the same road as a press on ARM (`armNow`, every
   * check made again), or it stays paused and says why. `sentence`: words took it out, and words arm
   * nothing: the show-hand wait opens, and the hand that is shown arms the desktop. Either only when the
   * hands had gone in armed, or by ARM, and the globe came out a moment ago (WORKBENCH_OUT_MS), with
   * nothing in between that pauses: a hidden window, a display change, a stop, a fault, PAUSE.
   */
  workbenchOut(by: 'hand' | 'sentence'): GestureOsReply;
  /**
   * Pause. `press` (the default): PAUSE was pressed, his own ask, so `pausedBy` is cleared; unless the
   * press came a moment after a click a HAND made with the real mouse untouched, which is
   * `gesture-press`. `voice`: a sentence or a stop for JARVIS. `turn-stop`: the turn engine's stop (Esc,
   * STOP, its watchdog). Either of those two, from ARMED, is recorded in `pausedBy`.
   */
  pause(by?: 'press' | 'voice' | 'turn-stop'): GestureOsReply;
  rearm(): GestureOsReply;
  check(): Promise<GestureOsReply>;
  /** At launch: bring it up when the file says on. It ends paused whatever the file says (S2). */
  restore(): Promise<void>;
  /** What the global hotkey calls (S3). */
  emergencyStop(): void;
  /** A `screen` event: a display was added, removed or changed. */
  displayChanged(): void;
  /** The JARVIS window was closed or minimised: the indicator is off screen. Armed, that is a pause. */
  indicatorHidden(): void;
  /** A native confirmation box opened or closed: the machine is stepped at once, not at the next tick. */
  questionChanged(): void;
  /** The app is quitting: let go, then wait for the injector to be gone. */
  shutdown(): Promise<void>;
  /** True while there is a daemon or an injector to shut down. */
  active(): boolean;
  /**
   * WORKBENCH (docs/14 § Presence): who has the hands. `workbench`: whatever the desktop machine
   * holds is let go of FIRST, it is paused, and it is kept paused (nothing arms it) for as long as
   * the route stands, so a tap inside the globe is never also a click. `desktop`: the route is given
   * back and the machine is left PAUSED. The route alone never arms it: a person's press that took the
   * globe out does, through `workbenchOut` (2026-12-05).
   */
  setRoute(route: 'desktop' | 'workbench'): void;
  route(): 'desktop' | 'workbench';
  /**
   * WORKBENCH (docs/14; docs/13 Contract A): the daemon's own `haptic` request, for a caller that has
   * already decided one is due. The daemon is this service's; this is the one door to that request
   * besides the machine's own tick. False with no daemon. It is not input and presses nothing.
   */
  haptic(pattern: 'tick' | 'double' | 'long', strength: number | null): boolean;
}

/** No more than ten pushes a second, except on a change of phase or indicator. */
export const PUBLISH_MIN_MS = 100;
/** With nothing happening at all, one push a second still goes out while it is on. */
export const PUBLISH_IDLE_MS = 1000;
export const INJECTOR_WAIT_MS = 5000;
/** A sentence asked to arm: this long to show one hand (gesture-os-show-hand.ts), then "I didn't see your hand." */
export const SHOW_HAND_WAIT_MS = 10_000;
/** A sentence may open the wait for a hand this many times in the window; then voice arming is refused for the window. */
export const SHOW_HAND_MAX_ASKS = 3;
export const SHOW_HAND_ASK_WINDOW_MS = 60_000;
/** A re-arm needs a hand's own mouse event, as the injector's hook saw it, no longer ago than this. */
export const HAND_EVENT_MS = 1000;
/** A `physicalAt` older than this when it arrives is history; it is not laid back further than this. */
export const PHYSICAL_AGE_MAX_MS = 60_000;
/**
 * Something held that nobody asked for must STAY that long before it is called owed: a release on
 * its way looks the same for a report or two. Longer than the machine's own `heldMismatchMs` (250),
 * so its belief check has had its turn first.
 */
export const OWED_AFTER_MS = 300;
/**
 * Nobody at the desk for this long (no hand, and no hand-sized blob in the depth image) and the
 * daemon is told `mode: idle`, which stops the landmark model; the first frame that shows presence
 * again sends `active`. *Start*: ten seconds. The asymmetry is the hysteresis: back at once, away
 * only after ten full seconds of nothing, so a hand dipping out of view and back costs at most one
 * round trip in ten seconds and a model that is needed is never waited for longer than a frame.
 * Idle frames still arrive thirty a second, so the machine's 200 ms silence rule does not trip.
 */
export const IDLE_AFTER_MS = 10_000;
/** A frame's word on the watch (streaming, or not) is believed for this long: then nobody knows, and no tick is asked for. */
export const WATCH_FRESH_MS = 1000;

/** If the confirmation windows cannot be read, every pixel is treated as one: no press anywhere. */
const EVERYWHERE: PixelRect = { x: -10_000_000, y: -10_000_000, width: 20_000_000, height: 20_000_000 };

type ServicePhase = 'off' | 'starting' | 'checking' | 'up' | 'fault';

const startsWithRelease = (batch: readonly OsCommand[] | null): boolean => !!batch && batch[0]?.op === 'release';

export function createGestureOs(deps: GestureOsDeps): GestureOsService {
  let enabled = false;
  let svc: ServicePhase = 'off';
  /** Bumped at every bring-up and tear-down. Whatever was awaiting under an old number stops. */
  let run = 0;
  let config: GestureOsConfig | null = null;
  let daemon: GestureDaemon | null = null;
  /** The daemon's message count at the last step: how `step` knows something arrived that was not a frame. */
  let daemonMessages = 0;
  let injector: GestureInjector | null = null;
  let machine: OsControl | null = null;
  let ticker: unknown = null;
  let unsubscribe: (() => void)[] = [];

  // ── the facts. `stopLatched` outlives the machine: only `rearm` clears it (S3). ──────────────
  let userPaused = false;
  let stopLatched = false;
  let pendingResume = false;
  let pendingRearm = false;
  let stored: StoredDeskCalibration | null = null;
  let stopKey: { accelerator: string; registered: boolean; problem: string | null } | null = null;

  // ── the injector, as last heard ───────────────────────────────────────────────────────────────
  let injectorReady = false;
  let injectorRestarts = 0;
  let injectorError: string | null = null;
  let injectorElevated = false;
  let lastReport: InjectReport | null = null;
  let lastReportAt = 0;
  let injectorWaiters: (() => void)[] = [];
  let injectorWaitedMs = 0;
  /**
   * OWED: Windows may still hold something that gestures did not ask for (a release that could not
   * land because an elevated window was in front, a helper that died holding). Set when a report
   * shows a button held while the machine believes none is, or when the owner says one might be.
   * Nothing arms while it stands. It outlives a check and the switch being cycled: it is cleared
   * only by evidence, never by starting again. The evidence: the SAME owner that showed it now
   * shows nothing held and nothing in doubt; or a later owner that had a recovery in doubt has seen
   * it confirmed; or a hand has clicked the real mouse since (a real click leaves the button up).
   */
  let owed: { what: HeldState; from: GestureInjector | null; clicks: number | null; clicksFrom: GestureInjector | null; sawDoubt: boolean } | null = null;
  let straySince: number | null = null;

  // ── what is shown ─────────────────────────────────────────────────────────────────────────────
  let lastOut: OsStepOutput | null = null;
  let lastFrame: { fps: number; watch: FrameWatch | null; at: number } | null = null;
  let checkLines: CheckLine[] | null = null;
  let fault: string | null = null;
  /** Which designed state the fault is (gesture-os-status.ts). Set wherever `svc` becomes 'fault'. */
  let faultCode: GestureOsFault | null = null;
  /** A standing sentence: a refusal, a display change, a daemon that is restarting. */
  let note: string | null = null;
  let elevatedMain = false;
  const latency = createLatencyWindow(1000);
  let lastPublishAt = Number.NEGATIVE_INFINITY;
  let lastKey = '';
  let dirty = false;
  let confirmFault = false;
  let questionFault = false;
  let agentFault = false;
  /** A sentence asked to arm: until when a hand may be shown, and what is watching for it. */
  /** `to`: what the hand that is shown arms. The desktop when a sentence took the globe out; else ARM's own road (`armByHand`). */
  let showHand: { until: number; watch: ShowHand; to?: 'desktop' } | null = null;
  let armAfterStep = false;
  /** When each wait for a hand was opened, and until when voice arming is refused for having asked too often. */
  let askedAt: number[] = [];
  let askLockedUntil = Number.NEGATIVE_INFINITY;
  let shutdownPromise: Promise<void> | null = null;
  /** WORKBENCH: who has the hands. While it is `workbench` the machine's `paused` fact is true and nothing arms. */
  let route: 'desktop' | 'workbench' = 'desktop';
  let tapFault = false;
  /** Why it last left ARMED when that was not his press on PAUSE. Cleared only by arming, or by the switch. */
  let pausedBy: GesturePausedBy | null = null;
  /** The last of those written to the log: each is logged once, at the push that first carries it. */
  let loggedPause: GesturePausedBy | null = null;
  /** When the machine last let a left button come UP (a click, a drop, a tap judged late), on `clock()`. */
  let lastHandUpAt: number | null = null;
  /**
   * WORKBENCH, 2026-12-05. `carry`: the hands went into the globe armed, or by ARM, so a person's press
   * that takes the globe out goes on on the desktop. `outFrom`: when the globe came out with that set;
   * `workbenchOut` may arm until WORKBENCH_OUT_MS after it. `workbenchAskedAt`: when ARM last asked for
   * the globe and it has not gone in since. Every pause that is not the Workbench's own drops all three.
   */
  let carry = false;
  let outFrom: number | null = null;
  let workbenchAskedAt: number | null = null;

  // ── what the daemon has been told ─────────────────────────────────────────────────────────────
  /** The daemon is connected and has said hello; and that hello (a later one replaces it). */
  let daemonUp = false;
  let daemonHello: DaemonHello | null = null;
  /** The mode it was last sent and took. A daemon that has just connected is `active`. */
  let daemonMode: 'active' | 'idle' = 'active';
  /** The last moment a frame showed anybody: a hand, or depth's own `presence`. */
  let lastPresenceAt = 0;
  /** How the watch is worn, as last sent: `wrist|buttons`. Null: not sent to this daemon yet. */
  let watchSent: string | null = null;

  // ── ONE clock, and it never goes back ─────────────────────────────────────────────────────────
  /*
   * Every timeout here and in the machine (a lost hand, a silent daemon, a stale report, the yield,
   * the dwell, the idle wait) is counted on THIS clock: the wall clock read once, when the service
   * is made, carried forward by `performance.now()`. The wall clock itself may be stepped by a time
   * correction; on it, a step back of under a second pinned the machine's time until the clock
   * caught up while heartbeats kept the helper's dead-man quiet (measured on the pure machine: a
   * lost hand let go after 1,200 ms instead of 300, a silent daemon after 1,100 instead of 200).
   * The machine's own guard against a clock that jumps stays as it is; it simply never sees one.
   */
  const wallAtStart = deps.now();
  const perfAtStart = deps.perfNow();
  const clock = (): number => wallAtStart + (deps.perfNow() - perfAtStart);

  /*
   * The one thing that arrives stamped on the WALL clock is `InjectReport.physicalAt` (the helper's
   * `Date.now()` of the last mouse event a hand made). It is moved onto `clock()` when it arrives:
   * its age is taken on the wall clock, at that moment (both ends of that subtraction are wall
   * times a few milliseconds apart), and the age is laid back from `clock()`. Each distinct stamp is
   * moved ONCE and remembered: the helper repeats the same stamp in every report until the next
   * event, and re-deriving it after the wall clock stepped would make an old event look new and
   * yield the pointer for nothing. A different stamp is always later than the one before it.
   */
  let wallStamp: number | null = null;
  let movedStamp: number | null = null;
  const onOurClock = (report: InjectReport): InjectReport => {
    if (report.physicalAt === null || !Number.isFinite(report.physicalAt)) return report.physicalAt === null ? report : { ...report, physicalAt: null };
    if (report.physicalAt !== wallStamp) {
      wallStamp = report.physicalAt;
      const age = Math.min(PHYSICAL_AGE_MAX_MS, Math.max(0, deps.now() - report.physicalAt));
      const moved = clock() - age;
      movedStamp = movedStamp === null ? moved : Math.max(moved, movedStamp + 1);
    }
    return { ...report, physicalAt: movedStamp };
  };

  // ── reading the world ─────────────────────────────────────────────────────────────────────────

  const confirmRects = (): readonly PixelRect[] => {
    try {
      const rects = deps.confirmRects();
      confirmFault = false;
      return rects;
    } catch (err) {
      // S6 fails closed: not knowing where the confirmations are is treated as "everywhere".
      if (!confirmFault) deps.log(`the confirmation windows could not be read; no press is allowed until they can: ${(err as Error).message}`);
      confirmFault = true;
      return [EVERYWHERE];
    }
  };

  const nativeQuestion = (): boolean => {
    try {
      const open = deps.nativeQuestion() === true;
      questionFault = false;
      return open;
    } catch (err) {
      // S6 fails closed here too: a question that might be open is treated as open.
      if (!questionFault) deps.log(`whether a native confirmation is open could not be read; nothing is pressed until it can: ${(err as Error).message}`);
      questionFault = true;
      return true;
    }
  };

  const agentRects = (): readonly PixelRect[] => {
    try {
      const rects = deps.agentRects();
      agentFault = false;
      return rects;
    } catch (err) {
      // S6 fails closed: not knowing where an agent's prompt might be is treated as "everywhere".
      if (!agentFault) deps.log(`the windows that can show an agent's prompt could not be read; no press is allowed until they can: ${(err as Error).message}`);
      agentFault = true;
      return [EVERYWHERE];
    }
  };

  const automationRecent = (): boolean => {
    // Not knowing whether the helper has been clicking is treated as "it has".
    try { return deps.automationRecent() === true; } catch { return true; }
  };

  const facts = (): OsFacts => ({
    enabled,
    // WORKBENCH: while the Workbench has the hands the machine is paused, whoever asks otherwise.
    paused: userPaused || route === 'workbench',
    emergencyStop: stopLatched,
    confirmRects: confirmRects(),
    agentRects: agentRects(),
    nativeQuestion: nativeQuestion(),
    calibration: stored?.calibration ?? null
  });

  /** `gesture.watch`, read now: the file may have been edited since the switch went on. */
  const watchConfig = (): GestureOsConfig['watch'] | null => {
    try { return deps.config().watch; } catch { return config?.watch ?? null; }
  };

  /**
   * Is a watch streaming NOW? The newest frame says: its `watch` block is null without one
   * (hand-frame.ts), and a block that reports no samples arriving is not a stream either. A frame
   * older than WATCH_FRESH_MS says nothing about now.
   */
  const watchStreaming = (at: number): boolean =>
    lastFrame !== null && at - lastFrame.at <= WATCH_FRESH_MS && lastFrame.watch !== null && lastFrame.watch.rate_hz > 0;

  /** Tell the daemon how the watch is worn: on connect, and again only when the setting has changed. */
  const sendWatch = (force: boolean): void => {
    const watch = watchConfig();
    if (!daemon || !watch) return;
    const key = `${watch.wrist}|${watch.buttons}`;
    if (!force && key === watchSent) return;
    if (daemon.watch(watch.wrist, watch.buttons)) watchSent = key;
  };

  const setDaemonMode = (mode: 'active' | 'idle'): void => {
    if (mode === daemonMode || !daemon) return;
    // Recorded only when it was really sent: a request that went nowhere is asked again.
    if (daemon.mode(mode)) daemonMode = mode;
  };

  /** Idle when nobody has been there for a while; active the moment anybody is. */
  const followPresence = (frame: HandFrame, at: number): void => {
    if (frame.presence || frame.hands.length > 0) {
      lastPresenceAt = at;
      setDaemonMode('active');
    } else if (at - lastPresenceAt >= (deps.idleAfterMs ?? IDLE_AFTER_MS)) {
      setDaemonMode('idle');
    }
  };

  /** The injector's report, or null: stale, or the injector is not ready (so nothing is driven). */
  const freshReport = (at: number): InjectReport | null =>
    injectorReady && lastReport && at - lastReportAt <= INJECT_REPORT_STALE_MS ? lastReport : null;

  /**
   * A fault that is not the end of the run: everything is still up, one thing it needs is not
   * there, and it is looked for again without anybody asking. The daemon restarting after it
   * died; the camera not on the bus. Shown as `fault` with its code; nothing arms while it lasts.
   */
  const softFault = (): { code: GestureOsFault; say: string } | null => {
    if (svc !== 'up') return null;
    // Read from what the daemon's events last said, not from a `state()` call: this runs every step.
    if (!daemonUp) return { code: 'daemon-lost', say: SAY_DAEMON_RESTARTING };
    if (daemonHello && daemonHello.source === 'orbbec' && daemonHello.device === null) {
      const line = checkLines?.find((candidate) => candidate.n === 2 && candidate.state === 'fail');
      return { code: 'camera-missing', say: line?.say ?? SAY_CAMERA_MISSING };
    }
    return null;
  };

  const phaseNow = (): GestureOsPhase => {
    if (svc !== 'up') return svc;
    if (softFault()) return 'fault';
    if (stopLatched) return 'stopped';
    const indicator = lastOut?.indicator;
    if (!indicator || indicator.state === 'paused') return 'paused';
    if (indicator.state === 'stopped') return 'stopped';
    return 'armed';
  };

  const sayNow = (): string | null => {
    if (svc === 'fault') return fault;
    if (svc === 'off') return note;
    const soft = softFault();
    if (soft) return soft.say;
    if (owed) return sayOwed(owed.what);
    if (stopLatched) return SAY_STOPPED;
    if (note) return note;
    if (elevatedMain || injectorElevated) return SAY_ELEVATED;
    if (stopKey?.problem) return stopKey.problem;
    if (stopKey && !stopKey.registered) return sayStopKeyTaken(stopKey.accelerator);
    return checkLines ? firstFailure(checkLines) : null;
  };

  const status = (): GestureOsStatus => {
    if (svc === 'off') {
      // Off is off: the file is the switch's own memory, so it is read rather than remembered.
      let fileSaysOn = enabled;
      try { fileSaysOn = deps.config().enabled; } catch { /* the last known answer stands */ }
      return { ...GESTURE_OS_OFF, enabled: fileSaysOn, elevated: elevatedMain, say: note };
    }
    const at = clock();
    const state = daemon?.state() ?? null;
    const hello = state?.hello ?? null;
    const daemonStatus = state?.status ?? null;
    const report = freshReport(at);
    const frame = lastFrame && at - lastFrame.at <= 1000 ? lastFrame : null;
    const watch = daemonStatus?.watch
      ? { rateHz: daemonStatus.watch.rate_hz, delayMs: daemonStatus.watch.delay_ms, battery: daemonStatus.watch.battery }
      : frame?.watch
        ? { rateHz: frame.watch.rate_hz, delayMs: frame.watch.delay_ms, battery: frame.watch.battery }
        : null;
    return {
      enabled,
      phase: phaseNow(),
      indicator: svc === 'starting' ? null : showHand && phaseNow() === 'paused' ? { state: 'paused', reason: 'show-hand' } : lastOut?.indicator ?? null,
      progress: lastOut?.progress ?? null,
      daemon: hello
        ? {
            source: hello.source,
            device: hello.device,
            model: hello.model,
            fps: frame ? frame.fps : daemonStatus?.fps_color ?? 0,
            dropped: daemonStatus?.dropped_total ?? 0,
            pipelineMsP95: daemonStatus?.pipeline_ms_p95 ?? 0
          }
        : null,
      injector: report ? { held: report.held, blocked: report.blocked } : null,
      watch,
      // Line 6 carries the hands left out, as they stand now (`withHandsLeftOut`): the status has no field for them.
      check: withHandsLeftOut(checkLines, daemonStatus ? daemonStatus.hands_omitted_total ?? null : null, state?.counters.handsDropped ?? 0),
      decideMs: latency.summary(at),
      elevated: elevatedMain || injectorElevated,
      // As REGISTERED: null when Windows refused the chord, and then nothing arms.
      stopKey: stopKey?.registered ? stopKey.accelerator : null,
      fault: svc === 'fault' ? faultCode : softFault()?.code ?? null,
      pinch: { on: machineConfig().pinchOn, off: machineConfig().pinchOff },
      say: sayNow(),
      pausedBy: pausedBy ? { ...pausedBy } : null
    };
  };

  const keyNow = (): string => {
    const indicator = svc === 'off' ? null : lastOut?.indicator ?? null;
    return `${phaseNow()}|${indicator?.state ?? ''}|${indicator?.reason ?? ''}|${showHand ? 'show-hand' : ''}|${pausedBy ? `${pausedBy.code}@${pausedBy.at}` : ''}`;
  };

  // ── why it paused ─────────────────────────────────────────────────────────────────────────────

  /**
   * Did a HAND's click land a moment ago? The machine let a left button come up within HAND_CLICK_MS,
   * and the injector's hook has seen no real-mouse event since (`physicalAt` is on this clock).
   */
  const afterHandClick = (): boolean => {
    if (lastHandUpAt === null || clock() - lastHandUpAt > HAND_CLICK_MS) return false;
    const physical = lastReport?.physicalAt ?? null;
    return !(typeof physical === 'number' && physical >= lastHandUpAt);
  };

  /** Write down why, whatever the phase: for a caller that has already established it was armed. */
  const notePause = (code: GesturePauseCode, say: string): void => {
    const hand = code === 'gesture-press' || afterHandClick();
    const said = hand && code !== 'gesture-press' ? `${say} ${SAY_AFTER_HAND_CLICK}` : say;
    // Logged at the push that carries it (`publishNow`), so the release is the first thing done (S1).
    pausedBy = { code, say: said, at: deps.now(), afterHandClick: hand };
  };

  /**
   * Gestures are about to leave ARMED, and not by his press on PAUSE: say why, and keep saying it until
   * he arms again. Called BEFORE anything changes, because it asks whether it is armed NOW. Not armed,
   * nothing is written: the reason it last left ARMED still stands, and that is the one he needs.
   */
  const pauseFor = (code: GesturePauseCode, say: string): void => {
    // Armed or not (inside the globe it is paused): anything that pauses but the Workbench itself means
    // coming out of the globe goes on nowhere. Hands that were to go on are as good as armed: say why not.
    const carried = carrying();
    if (code !== 'workbench') dropCarry();
    if (phaseNow() === 'armed' || (carried && code !== 'workbench')) notePause(code, say);
  };

  /** Would a person's press that takes the globe out arm the desktop? */
  const carrying = (): boolean => carry || outFrom !== null;

  /** WORKBENCH, 2026-12-05: nothing is carried out of the globe onto the desktop any more. */
  const dropCarry = (): void => {
    carry = false;
    outFrom = null;
    workbenchAskedAt = null;
  };

  const publishNow = (): void => {
    lastPublishAt = clock();
    lastKey = keyNow();
    dirty = false;
    if (pausedBy && pausedBy !== loggedPause) {
      loggedPause = pausedBy;
      deps.log(`paused (${pausedBy.code})${pausedBy.afterHandClick ? ', a moment after a click a hand made' : ''}: ${pausedBy.say}`);
    }
    try { deps.publish(status()); } catch (err) { deps.log(`a status listener threw: ${(err as Error).message}`); }
  };

  /** At once on a change of phase or indicator; otherwise no more than ten a second. */
  const publishSoon = (): void => {
    if (keyNow() !== lastKey) return publishNow();
    const since = clock() - lastPublishAt;
    if ((dirty && since >= PUBLISH_MIN_MS) || since >= PUBLISH_IDLE_MS) publishNow();
  };

  // ── the injector's side ───────────────────────────────────────────────────────────────────────

  /** One `release`, written by this file itself. The only command it ever originates. */
  const sendRelease = (reason: ReleaseReason): number => {
    if (!injector) return 0;
    try { return injector.send([{ op: 'release', reason }]); } catch (err) {
      deps.log(`could not write a release: ${(err as Error).message}`);
      return 0;
    }
  };

  /**
   * One step of the machine. Returns the batch it handed over (possibly empty), or null when
   * there is no machine. `receivedAt` is `perfNow()` when the frame's message arrived, for decideMs.
   */
  const step = (frame: HandFrame | null, receivedAt?: number): OsCommand[] | null => {
    if (!machine) return null;
    const at = clock();
    const resume = pendingResume;
    const rearm = pendingRearm;
    pendingResume = false;
    pendingRearm = false;
    // Liveness is "a message arrived", not "a valid frame arrived" (the machine, 2026-11-30). The daemon
    // counts every message its socket delivers, refused ones included; a step with no frame during which
    // that count moved is told so, and then the machine does not read silence. Nothing else changes.
    const messages = daemon ? daemon.state().counters.messages : daemonMessages;
    const alive = frame === null && messages !== daemonMessages;
    daemonMessages = messages;
    // Read before the step: the machine's own latch (the clock) is the one way out of ARMED this file does not take itself.
    const armedBefore = phaseNow() === 'armed';
    let out: OsStepOutput;
    try {
      out = machine.step({ atMs: at, frame, report: freshReport(at), facts: facts(), ...(alive ? { alive: true } : {}), ...(resume ? { resume: true } : {}), ...(rearm ? { rearm: true } : {}) });
    } catch (err) {
      // A machine that threw decided nothing. Let go, and start a new one, which is born paused.
      sendRelease('deadman');
      deps.log(`the machine threw: ${(err as Error).message}`);
      machine = (deps.createMachine ?? createOsControl)(machineConfig());
      userPaused = true;
      note = `The gesture machine hit an error and was restarted, paused: ${(err as Error).message}`;
      // `lastOut` is still the step before: armed then, this is why it is not now.
      pauseFor('machine-error', note);
      lastOut = null;
      publishNow();
      return [];
    }
    // A left button the machine let come up: a click a hand made (or a drop). What it lands on is the
    // hand's doing, and a pause that follows at once is put down to it (`afterHandClick`).
    if (out.commands.some((c) => c.op === 'button' && c.button === 'left' && !c.down) || (lastOut?.held.left === true && !out.held.left)) lastHandUpAt = at;
    if (armedBefore && out.indicator.state === 'paused' && out.indicator.reason === 'clock') notePause('clock', SAY_CLOCK_PAUSED);
    if (out.commands.length) {
      // ONE ordered batch. A 0 is "not sent" (the helper is not ready): the machine is then shown
      // no report until a new one arrives, so it lets go of whatever it believed it had pressed.
      const sent = injector ? injector.send(out.commands) : 0;
      if (sent === 0) lastReport = null;
    }
    if (frame) {
      lastFrame = { fps: frame.fps, watch: frame.watch, at };
      if (receivedAt !== undefined) latency.add(at, deps.perfNow() - receivedAt);
      // After the batch is away and the time is taken: whether the model should be running at all.
      followPresence(frame, at);
      // WORKBENCH: the frame tap, after the machine has had the frame. It only reads.
      if (deps.onFrame) {
        try { deps.onFrame(frame, at); tapFault = false; } catch (err) {
          if (!tapFault) deps.log(`the frame tap threw: ${(err as Error).message}`);
          tapFault = true;
        }
      }
      // A sentence asked to arm and a hand is being looked for: this frame is shown to the watcher.
      if (showHand && showHand.watch.feed(frame, at, stored?.calibration ?? null).shown) armAfterStep = true;
      dirty = true;
    }
    lastOut = out;
    for (const event of out.events) {
      // A tick on the wrist where a mouse would have clicked, as hard as `gesture.watch.hapticStrength`
      // says (absent: the pattern's own): a click (in the vocabulary of 2026-11-30 the two-finger tap,
      // and a held pinch let go), the start of a drag, a right click (the fist). On the desktop as in
      // the Workbench. NOTHING is sent when no watch is streaming: camera only is a valid mode (S11),
      // and a tick nobody can feel is not asked for.
      if ((event.type === 'click' || event.type === 'dragStart' || event.type === 'rightClick') && watchStreaming(at)) {
        daemon?.haptic('tick', watchConfig()?.hapticStrength ?? null);
      }
    }
    if (out.events.length) dirty = true;
    if (showHand && at >= showHand.until && !armAfterStep) {
      // Ten seconds and no hand held up: the sentence is forgotten, and that is said.
      showHand = null;
      note = SAY_NO_HAND;
      publishNow();
    }
    if (armAfterStep) {
      // The hand was shown. Armed by the same road as a press on ARM, with every check made again now:
      // into the Workbench (2026-12-05), or the desktop when a sentence took the globe out.
      armAfterStep = false;
      const to = showHand?.to;
      showHand = null;
      const armed = to === 'desktop' ? armNow() : armByHand();
      if (!armed.ok) note = armed.say;
      publishNow();
    }
    publishSoon();
    return out.commands;
  };

  const machineConfig = (): OsControlConfig => ({
    ...DEFAULT_OS_CONFIG,
    zoomStart: config?.zoomStart ?? DEFAULT_OS_CONFIG.zoomStart,
    scrollGrab: config?.scrollGrab ?? DEFAULT_OS_CONFIG.scrollGrab
  });

  /**
   * LET GO, through the machine when it has a fact for the reason (so what it believes and what
   * the injector holds agree), and directly when it does not or when the machine had nothing new to
   * say. Either way a `release` is the first thing the injector hears.
   */
  const letGo = (reason: ReleaseReason): void => {
    const batch = step(null);
    if (!startsWithRelease(batch)) sendRelease(reason);
  };

  const wakeInjectorWaiters = (): void => {
    const waiters = injectorWaiters;
    injectorWaiters = [];
    for (const wake of waiters) wake();
  };

  const onInjectorStatus = (s: InjectorStatus): void => {
    const died = s.restarts > injectorRestarts || (injectorReady && s.phase !== 'ready');
    injectorReady = s.phase === 'ready';
    injectorRestarts = s.restarts;
    injectorError = s.error ?? null;
    if (s.info) injectorElevated = s.info.elevated;
    if (died) {
      // The helper is gone. Its owner's first word to the next one is `recover`; ours is a release,
      // and the machine is shown no report, so it lets go of what it believed and drives nothing.
      sendRelease('deadman');
      lastReport = null;
      step(null);
      if (s.phase !== 'failed' && phaseNow() === 'armed') note = SAY_INJECTOR_RESTARTING;
    }
    if (s.phase === 'failed' && (svc === 'up' || svc === 'checking')) {
      void enterFault(s.error ?? 'The injector failed and was left stopped.', 'deadman', 'injector-failed');
      return;
    }
    wakeInjectorWaiters();
    dirty = true;
    publishSoon();
  };

  const anyHeld = (held: HeldState): boolean => held.left || held.right || held.ctrl;

  /**
   * What the owner itself says is in doubt: a button that might be down (`mightHold`), an up that
   * could not be known to land because an elevated window was in front (`owed`), and a recovery
   * that is still in flight (`recoveryOwed`: its own "DO NOT ARM").
   */
  /** The might-hold file, read at most four times a second: it is asked about with every report. */
  let pendingRead: { at: number; held: HeldState | null } | null = null;
  const pendingOnDisk = (): HeldState | null => {
    const at = clock();
    if (pendingRead && at - pendingRead.at < 250) return pendingRead.held;
    let held: HeldState | null = null;
    // Not being able to read it is not "nothing is pending": it is not known, and that forbids arming.
    try { held = deps.pendingRecovery(); } catch { held = { left: false, right: false, ctrl: false }; }
    pendingRead = { at, held };
    return held;
  };

  const ownerDoubt = (): { held: HeldState; recovery: boolean } => {
    const none: HeldState = { left: false, right: false, ctrl: false };
    try {
      const s = injector?.status();
      if (!s) {
        const onDisk = pendingOnDisk();
        return { held: onDisk ?? none, recovery: onDisk !== null };
      }
      const owedNow = s.owed ?? none;
      const onDisk = pendingOnDisk();
      return {
        held: {
          left: s.mightHold.left || owedNow.left || onDisk?.left === true,
          right: s.mightHold.right || owedNow.right || onDisk?.right === true,
          ctrl: s.mightHold.ctrl || owedNow.ctrl || onDisk?.ctrl === true
        },
        recovery: s.recoveryOwed === true || onDisk !== null
      };
    } catch {
      return { held: none, recovery: false };
    }
  };

  /**
   * What the injector holds, or may hold, that the machine does not believe it asked for; or null.
   * A recovery in flight with nothing named yet is still something: all three false, and not null.
   */
  const strayNow = (): HeldState | null => {
    const believed = lastOut?.held ?? { left: false, right: false, ctrl: false };
    const reported = lastReport?.held ?? { left: false, right: false, ctrl: false };
    const doubt = ownerDoubt();
    const stray: HeldState = {
      left: (reported.left || doubt.held.left) && !believed.left,
      right: (reported.right || doubt.held.right) && !believed.right,
      ctrl: (reported.ctrl || doubt.held.ctrl) && !believed.ctrl
    };
    return anyHeld(stray) || doubt.recovery ? stray : null;
  };

  /** Looked at with every report: is something owed, and has it been paid? */
  const judgeOwed = (clicksByHand: number | null): void => {
    const stray = strayNow();
    if (stray) {
      straySince ??= clock();
      // A press or a release that is still on its way looks the same for a report or two, and the
      // machine's own belief check lets go of one that lasts 250 ms: only one that STAYS is owed.
      if (clock() - straySince < OWED_AFTER_MS) return;
      const was = owed;
      const sameOwner = was !== null && was.clicksFrom === injector;
      owed = { what: stray, from: injector, clicks: sameOwner ? was.clicks : clicksByHand, clicksFrom: injector, sawDoubt: was?.sawDoubt ?? false };
      if (!was) {
        // Found while hands were driving: they stop driving. A pointer is not moved about with a
        // button down that nobody pressed. (Paused already, the machine itself says `release` again
        // every 250 ms for as long as the report disagrees with it.)
        const armedNow = phaseNow() === 'armed';
        pauseFor('held-unasked', sayOwed(stray));
        if (armedNow) {
          userPaused = true;
          pendingResume = false;
          letGo('paused');
        }
        publishNow();
      }
      return;
    }
    straySince = null;
    if (!owed) return;
    const said = ownerDoubt();
    const doubt = anyHeld(said.held) || said.recovery;
    if (owed.from !== injector && doubt) owed.sawDoubt = true;
    // A hand's clicks are counted per helper: a later owner's count starts again, so it is its own baseline.
    if (owed.clicksFrom !== injector) {
      owed.clicksFrom = injector;
      owed.clicks = clicksByHand;
    } else if (owed.clicks === null) {
      owed.clicks = clicksByHand;
    }
    const clean = injectorReady && lastReport !== null && !anyHeld(lastReport.held) && !doubt;
    const sameOwnerClean = owed.from === injector && clean;
    const recoveredElsewhere = owed.from !== injector && owed.sawDoubt && clean;
    const handClicked = owed.clicks !== null && clicksByHand !== null && clicksByHand > owed.clicks;
    if (sameOwnerClean || recoveredElsewhere || handClicked) {
      owed = null;
      publishNow();
    }
  };

  const onInjectorReport = (report: InjectReport, _seq?: number, detail?: { clicksByHand?: number } | null): void => {
    lastReport = onOurClock(report);
    lastReportAt = clock();
    if (note === SAY_INJECTOR_RESTARTING) note = null;
    judgeOwed(typeof detail?.clicksByHand === 'number' ? detail.clicksByHand : null);
    wakeInjectorWaiters();
  };

  /** Until the injector has said hello AND reported, or failed, or the wait ran out. */
  const waitForInjector = (mine: number): Promise<void> => {
    const began = clock();
    const limit = deps.injectorWaitMs ?? INJECTOR_WAIT_MS;
    return new Promise<void>((resolve) => {
      let timer: unknown = null;
      const done = (): void => {
        if (timer !== null) deps.clearTimer(timer);
        injectorWaitedMs = clock() - began;
        resolve();
      };
      const look = (): void => {
        if (mine !== run || !injector) return done();
        const s = injector.status();
        if (s.phase === 'failed' || s.phase === 'disposed') return done();
        if (s.phase === 'ready' && freshReport(clock())) return done();
        injectorWaiters.push(look);
      };
      timer = deps.setTimer(() => {
        timer = null;
        injectorWaiters = injectorWaiters.filter((waiter) => waiter !== look);
        done();
      }, limit);
      look();
    });
  };

  // ── the daemon's side ─────────────────────────────────────────────────────────────────────────

  const pushCalibration = (): void => {
    if (!daemon || !stored || !config) return;
    // Which wrist wears the watch is William's answer, not the calibration's (gesture.watch.wrist).
    daemon.pushCalibration({ ...stored.calibration, watch_wrist: (watchConfig() ?? config.watch).wrist });
  };

  /** A daemon has just connected (the first time, or again): it knows nothing, and it is `active`. */
  const greetDaemon = (): void => {
    daemonMode = 'active';
    lastPresenceAt = clock();
    watchSent = null;
    sendWatch(true);
    pushCalibration();
  };

  /** Somebody is about to need the model (a resume, a check): have it running, and not idled at once. */
  const wakeDaemon = (): void => {
    lastPresenceAt = clock();
    setDaemonMode('active');
  };

  const onDaemonEvent = (event: DaemonEvent): void => {
    switch (event.kind) {
      case 'down':
        // Asked before `daemonUp` changes: a daemon that is down is a fault, not ARMED.
        pauseFor('daemon-lost', event.restarting ? SAY_DAEMON_RESTARTING : SAY_DAEMON_STOPPED);
        daemonUp = false;
        // The daemon PROCESS is gone (it exited, its socket closed, it is being started again). Let go
        // NOW, and PAUSE: this is not a gap in frames. A gap is the machine's to read (silence lets go
        // and the hand comes back by the ordinary route, with nobody asked); a camera program that
        // died and came back is a different program looking at the desk, and it does not get the
        // mouse until a person arms it again. The machine no longer latches on silence (2026-11-30),
        // so the pause is held HERE, as the user's own: only `armNow` lifts it.
        sendRelease('daemon-silent');
        userPaused = true;
        pendingResume = false;
        // A wait for a shown hand does not carry over to another daemon either: it is asked for again.
        showHand = null;
        armAfterStep = false;
        if (event.restarting) note = SAY_DAEMON_RESTARTING;
        step(null);
        publishNow();
        break;
      case 'ready':
        // Armed still, only when its going was never heard: then this is where it stops.
        if (event.restarted) pauseFor('daemon-restarted', SAY_DAEMON_BACK);
        daemonUp = true;
        daemonHello = event.hello;
        if (event.restarted) {
          // Whatever was heard of its going (or was not): a daemon that says it was started again
          // finds the machine paused, and the sentence says so until somebody arms it.
          userPaused = true;
          pendingResume = false;
          showHand = null;
          armAfterStep = false;
          greetDaemon();
          note = SAY_DAEMON_BACK;
          // Let go, whatever was (or was not) heard before: a release is said here too.
          letGo('daemon-silent');
        }
        publishNow();
        break;
      case 'failed':
        daemonUp = false;
        // During the bring-up `start()` answers with the same sentence and the bring-up handles it.
        // It was ready and has died more often than it may be started again: it keeps dying.
        if (svc === 'up' || svc === 'checking') void enterFault(event.say, 'daemon-silent', 'not-starting');
        break;
      case 'hello':
        // Asked before the hello is taken: a camera that is not on the bus is a fault, not ARMED.
        if (event.hello.source === 'orbbec' && event.hello.device === null) pauseFor('camera-gone', SAY_CAMERA_GONE);
        daemonHello = event.hello;
        // The camera left the bus, or came back. Gone while armed: let go and pause; it is not
        // resumed by the camera returning, only by a person.
        if (event.hello.source === 'orbbec' && event.hello.device === null && lastOut && lastOut.indicator.state !== 'paused' && lastOut.indicator.state !== 'stopped') {
          userPaused = true;
          pendingResume = false;
          letGo('paused');
        }
        publishNow();
        break;
      case 'status':
        // Once a second: has `gesture.watch` been edited? Said again only when it has.
        sendWatch(false);
        dirty = true;
        break;
    }
  };

  // ── the systems check ─────────────────────────────────────────────────────────────────────────

  const inputPathNow = (): CheckLine => {
    const s = injector?.status() ?? null;
    const report = freshReport(clock());
    let displays: DisplayRect[] | null = null;
    try { displays = deps.displays(); } catch { displays = null; }
    return inputPathLine({
      phase: s ? s.phase : 'absent',
      info: s?.info ?? null,
      error: s?.error ?? injectorError,
      report: report ? { cursor: report.cursor, desktop: report.desktop } : null,
      displays,
      waitedMs: injectorWaitedMs,
      expectedWire: deps.expectedWire
    });
  };

  const runCheck = async (mine: number): Promise<void> => {
    try { stored = deps.calibration(); } catch (err) {
      deps.log(`the calibration could not be read: ${(err as Error).message}`);
      stored = null;
    }
    const d = daemon;
    // The check times the model (line 6): it is run with the model running.
    wakeDaemon();
    const answer = d ? await d.check() : null;
    if (mine !== run) return;
    const state = d?.state() ?? null;
    checkLines = mergeCheck(
      answer?.lines ?? null,
      inputPathNow(),
      calibrationLine(stored, state?.hello?.device ?? null),
      state?.phase !== 'ready'
        ? SAY_DAEMON_DOWN
        : state.checkRefused
          ? `The daemon answered the systems check, and SkynetOS could not read the answer: ${state.checkRefused}.`
          : 'The daemon did not answer the systems check in time.'
    );
  };

  // ── up and down ───────────────────────────────────────────────────────────────────────────────

  /**
   * Stop everything, releasing first. `viaMachine`: the reason is one the machine has a fact for,
   * so it is asked first. The processes are not touched until a `release` has been written.
   */
  const tearDown = async (reason: ReleaseReason, viaMachine: boolean): Promise<void> => {
    run += 1;
    dropCarry();
    if (viaMachine) letGo(reason);
    else sendRelease(reason);
    if (ticker !== null) deps.clearTicker(ticker);
    ticker = null;
    for (const off of unsubscribe) off();
    unsubscribe = [];
    machine = null;
    showHand = null;
    armAfterStep = false;
    lastOut = null;
    lastFrame = null;
    lastReport = null;
    injectorReady = false;
    wallStamp = null;
    // `movedStamp` is kept: a later helper's first stamp must still be newer than the last one seen.
    // `owed` is kept too, on purpose: starting again proves nothing about what Windows holds.
    daemonUp = false;
    daemonHello = null;
    pendingResume = false;
    pendingRearm = false;
    latency.clear();
    if (stopKey?.registered) {
      try { deps.unregisterStopKey(stopKey.accelerator); } catch { /* already gone */ }
    }
    stopKey = null;
    wakeInjectorWaiters();
    const oldInjector = injector;
    const oldDaemon = daemon;
    injector = null;
    daemon = null;
    // The injector's dispose closes its stdin: the helper lets go of anything it still holds and
    // leaves. Both are awaited, so "off" means gone, not "asked to go".
    await Promise.all([
      oldInjector ? oldInjector.dispose().catch((err: unknown) => deps.log(`the injector's dispose failed: ${(err as Error).message}`)) : undefined,
      oldDaemon ? oldDaemon.stop().catch((err: unknown) => deps.log(`the daemon's stop failed: ${(err as Error).message}`)) : undefined
    ]);
  };

  // Only a fault the panel knows main meets by tearing down (GESTURE_OS_TEARDOWN_FAULTS): it reads the
  // null stop key and injector this leaves as "let go", not as two more faults.
  const enterFault = async (why: string, reason: ReleaseReason, code: GestureOsTeardownFault): Promise<void> => {
    await tearDown(reason, false);
    svc = 'fault';
    fault = why;
    faultCode = code;
    // A check made of a system that has since been taken down is not a check of anything.
    checkLines = null;
    publishNow();
  };

  const tick = (): void => {
    step(null);
    publishSoon();
  };

  const bringUp = async (): Promise<void> => {
    run += 1;
    const mine = run;
    config = deps.config();
    svc = 'starting';
    fault = null;
    faultCode = null;
    note = null;
    checkLines = null;
    lastOut = null;
    lastFrame = null;
    lastReport = null;
    injectorReady = false;
    injectorRestarts = 0;
    injectorError = null;
    injectorElevated = false;
    injectorWaitedMs = 0;
    // S2: whatever was true before, this start is not paused "by the user" and not resumed by anyone.
    userPaused = false;
    pendingResume = false;
    pendingRearm = false;
    // Nor by anything else: a start is paused because every start is (S2), and the indicator says so.
    pausedBy = null;
    lastHandUpAt = null;
    dropCarry();
    latency.clear();

    // A new machine at every switch-on. It is born paused (S2); nothing below passes `resume`.
    machine = (deps.createMachine ?? createOsControl)(machineConfig());

    // S3: the emergency stop, before anything that could move.
    const problem = stopKeyProblem(config.stopKey);
    let registered = false;
    if (!problem) {
      try { registered = deps.registerStopKey(config.stopKey, emergencyStop); } catch (err) {
        deps.log(`the stop key could not be registered: ${(err as Error).message}`);
      }
    }
    stopKey = { accelerator: config.stopKey, registered, problem };
    if (problem || !registered) {
      // A HARD rule: with no working stop key nothing is started at all, so nothing can arm. No
      // daemon, no camera, no injector: there is no point opening a camera for hands that may not move.
      await enterFault(problem ?? sayStopKeyTaken(config.stopKey), 'disabled', 'no-stop-key');
      return;
    }
    // The indicator's only home is the JARVIS window: wherever the switch was pressed (the tray, the
    // board, the panel), it is put on screen now.
    try { deps.showIndicator(); } catch (err) { deps.log(`the JARVIS window could not be opened: ${(err as Error).message}`); }
    publishNow();

    void deps.elevated().then(
      (is) => {
        elevatedMain = is;
        if (mine === run) publishNow();
      },
      (err: unknown) => deps.log(`could not tell whether SkynetOS is elevated: ${(err as Error).message}`)
    );

    // The injector starts WITH the daemon, not at the first frame: it takes 0.4 to 1.3 s to say hello.
    try {
      injector = deps.createInjector();
    } catch (err) {
      injector = null;
      injectorError = `The injector could not be started: ${(err as Error).message}`;
    }
    if (injector) {
      unsubscribe.push(injector.onReport(onInjectorReport), injector.onStatus(onInjectorStatus));
      const first = injector.status();
      injectorReady = first.phase === 'ready';
      injectorRestarts = first.restarts;
      injectorError = first.error ?? null;
      if (first.info) injectorElevated = first.info.elevated;
    }
    daemon = deps.createDaemon(config);
    unsubscribe.push(daemon.onFrame((frame, receivedAt) => { step(frame, receivedAt); }), daemon.onEvent(onDaemonEvent));

    // The machine is stepped from now on, paused. Its first word is a release.
    ticker = deps.setTicker(tick, GESTURE_TICK_MS);
    step(null);

    const started = await daemon.start();
    if (mine !== run) return;
    if (!started.ok) {
      await enterFault(started.say, 'disabled', daemonFailureCode(started.say));
      return;
    }
    daemonUp = true;
    daemonHello = started.hello;
    try { stored = deps.calibration(); } catch { stored = null; }
    // On connect: how the watch is worn, then the calibration. The daemon starts `active`.
    greetDaemon();

    await waitForInjector(mine);
    if (mine !== run) return;
    const injectorStatus = injector?.status() ?? null;
    if (!injectorStatus || injectorStatus.phase === 'failed') {
      await enterFault(injectorStatus?.error ?? injectorError ?? 'The injector could not be started.', 'disabled', 'injector-failed');
      return;
    }

    svc = 'checking';
    publishNow();
    await runCheck(mine);
    if (mine !== run) return;

    // EVERY start ends here: up, and paused (S2).
    svc = 'up';
    publishNow();
  };

  function emergencyStop(): void {
    // Shown as STOPPED while it latches; written down so that after RE-ARM, still paused, it says why.
    pauseFor('emergency-stop', SAY_EMERGENCY_STOPPED);
    // Latched here as well as in the machine: it outlives the machine, and only `rearm` clears it.
    stopLatched = true;
    pendingResume = false;
    showHand = null;
    letGo('emergency-stop');
    publishNow();
  }

  const reply = (ok: boolean, say: string | null): GestureOsReply => ({ ok, status: status(), say });

  const refuse = (say: string): GestureOsReply => {
    note = say;
    publishNow();
    return reply(false, say);
  };

  /** Every reason not to arm, as the reply that says it; or null when nothing stands in the way. */
  const armRefusal = (): GestureOsReply | null => {
      if (svc === 'off') return refuse(SAY_OFF);
      if (svc === 'starting' || svc === 'checking') return refuse(SAY_STARTING);
      if (svc === 'fault') return refuse(fault ?? SAY_NOT_ARMED);
      // WORKBENCH: nothing arms the desktop while the Workbench has the hands: not ARM, not a sentence, not a shown hand.
      // (2026-12-05: when his own way out will go on on the desktop, the refusal says that instead of "stays paused".)
      if (route === 'workbench') return refuse(carry ? SAY_ARM_INSIDE : SAY_IN_WORKBENCH);
      if (stopLatched) return refuse(SAY_STOPPED);
      // Belt and braces: the bring-up already refuses to start without one (fault `no-stop-key`).
      if (!stopKey || stopKey.problem) return refuse(stopKey?.problem ?? SAY_NOT_ARMED);
      if (!stopKey.registered) return refuse(sayStopKeyTaken(stopKey.accelerator));
      const soft = softFault();
      if (soft) return refuse(soft.say);
      // Nothing arms while Windows may hold something gestures did not ask for. The release is said
      // again here too, and the sentence says what a person can do about it.
      const stray = strayNow();
      if (stray || owed) {
        sendRelease('deadman');
        pendingRead = null;
        const say = sayOwed(stray ?? owed!.what);
        publishNow();
        return reply(false, say);
      }
      const state = daemon?.state() ?? null;
      if (!state || state.phase !== 'ready' || !state.hello) return refuse(state?.phase === 'restarting' ? SAY_DAEMON_RESTARTING : SAY_DAEMON_DOWN);
      if (state.hello.source !== 'orbbec' && !deps.allowTestSources) return refuse(sayTestSource(state.hello.source));
      if (!checkLines) return refuse(SAY_NO_CHECK);
      // Line 9 is read again NOW: the injector, the cursor and the displays as they are this moment.
      const inputPath = inputPathNow();
      checkLines = checkLines.map((line) => (line.n === 9 ? inputPath : line));
      const blocker = armingBlocker(checkLines);
      if (blocker) return refuse(blocker);

      // Hands never move the mouse with the indicator off screen: the JARVIS window is opened or
      // restored first, and if it cannot be, nothing arms.
      let shown = false;
      try { shown = deps.showIndicator() === true; } catch (err) { deps.log(`the JARVIS window could not be opened: ${(err as Error).message}`); }
      if (!shown) return refuse(SAY_NO_INDICATOR);

      return null;
  };

  /** Arm, now: every check made again, then the one `resume` step. */
  const armNow = (): GestureOsReply => {
    const refused = armRefusal();
    if (refused) return refused;
    // The model may have been idled while nobody was there: it is wanted now.
    wakeDaemon();
    userPaused = false;
    pendingResume = true;
    note = null;
    step(null);
    const indicator = lastOut?.indicator;
    if (!indicator || indicator.state === 'paused' || indicator.state === 'stopped') return refuse(SAY_NOT_ARMED);
    // Armed again: why it last stopped is history now. (Refused, it stands: it is still the answer.)
    pausedBy = null;
    dropCarry();
    deps.log('armed');
    publishNow();
    return reply(true, null);
  };

  /**
   * ARM, A PERSON'S (2026-12-05, William: "ARM should open the workbench"). Every check `armNow` makes,
   * then the JARVIS window is asked to take its globe inside. The desktop stays paused: the route becomes
   * `workbench` when the window has gone in, and a person's press that takes it out arms the desktop
   * (`workbenchOut`). The desktop is armed directly, as ARM always did, when nobody wired the window's
   * side, when it could not be asked, or when the globe was asked for and did not open in WORKBENCH_OPEN_MS.
   */
  const armByHand = (): GestureOsReply => {
    // An ask long gone (WORKBENCH_ASK_LIVES_MS) is forgotten, and this ARM asks afresh.
    if (workbenchAskedAt !== null && clock() - workbenchAskedAt >= WORKBENCH_ASK_LIVES_MS) workbenchAskedAt = null;
    const stale = workbenchAskedAt !== null && clock() - workbenchAskedAt >= WORKBENCH_OPEN_MS;
    if (!deps.openWorkbench || stale) {
      if (stale) deps.log('ARM: the Workbench was asked for and did not open; the desktop is armed instead');
      workbenchAskedAt = null;
      return armNow();
    }
    const refused = armRefusal();
    if (refused) return refused;
    let asked: boolean | null = null;
    try { asked = deps.openWorkbench(); } catch (err) { deps.log(`the Workbench could not be asked for: ${(err as Error).message}`); asked = false; }
    if (asked !== true) return armNow();
    workbenchAskedAt ??= clock();
    // His ARM: whatever paused the desktop before is history; the desktop is paused now for the Workbench, and says so.
    pausedBy = null;
    note = SAY_ARM_WORKBENCH;
    deps.log('ARM: into the Workbench');
    publishNow();
    return { ...reply(true, SAY_ARM_WORKBENCH), code: 'workbench' };
  };

  /**
   * Words asked to arm (or a click automation may have made): nothing arms yet. One hand must open, close
   * and open again in front of the screen, within ten seconds (packages/shared/gesture-os-show-hand.ts).
   * And asking is rationed: a loudspeaker on a loop must not hold the wait open until a hand happens by.
   * `to`: `desktop` when a sentence took the globe out; else the hand shown goes ARM's road (`armByHand`).
   */
  const askShowHand = (to?: 'desktop'): GestureOsReply => {
    const refused = armRefusal();
    if (refused) return refused;
    const asked = clock();
    askedAt = askedAt.filter((at) => asked - at < SHOW_HAND_ASK_WINDOW_MS);
    if (asked < askLockedUntil || askedAt.length >= SHOW_HAND_MAX_ASKS) {
      if (asked >= askLockedUntil) askLockedUntil = asked + SHOW_HAND_ASK_WINDOW_MS;
      showHand = null;
      note = SAY_ASKED_TOO_OFTEN;
      publishNow();
      return { ...reply(false, SAY_ASKED_TOO_OFTEN), code: 'asked-too-often' } as GestureOsReply;
    }
    askedAt.push(asked);
    wakeDaemon();
    showHand = { until: clock() + SHOW_HAND_WAIT_MS, watch: createShowHand(), ...(to ? { to } : {}) };
    note = null;
    publishNow();
    // Taken, not done: `code` is what the window side goes by; `say` is the motion that is asked for.
    return { ...reply(true, SAY_SHOW_HAND), code: 'show-hand' } as GestureOsReply;
  };

  return {
    status,

    async setEnabled(on) {
      if (on) {
        if (svc === 'starting' || svc === 'checking' || svc === 'up') return reply(true, null);
        // A click the desktop helper made is not a hand's: no switching on while a plan, a replay or
        // dictation is running, or within two seconds of one.
        if (automationRecent()) return refuse(SAY_AUTOMATION);
        const written = deps.writeEnabled(true);
        if (!written.ok) return refuse(written.error ?? 'The gesture setting could not be saved.');
        enabled = true;
        await bringUp();
        // `svc` is read through a call: a switch-off during the bring-up changes it under the await.
        const ended = phaseNow();
        return reply(ended === 'paused' || ended === 'stopped', sayNow());
      }
      const written = deps.writeEnabled(false);
      // Off is the safe direction: it happens even when the file could not be written.
      enabled = false;
      await tearDown('disabled', true);
      svc = 'off';
      fault = null;
      faultCode = null;
      checkLines = null;
      // Switched off by him: there is nothing paused to explain.
      pausedBy = null;
      note = written.ok ? null : written.error ?? 'The gesture setting could not be saved; it is off for now.';
      publishNow();
      return reply(written.ok, note);
    },

    resume(by = 'hand') {
      // A press on ARM, and the desktop helper has not been clicking: into the Workbench, or armed now
      // (every check is in `armNow`, and `armByHand` makes them all before it asks for the globe).
      if (by === 'hand' && !automationRecent()) {
        showHand = null;
        // Already inside: ARM says the hands go on on the desktop when he comes out himself.
        if (route === 'workbench' && svc === 'up' && !stopLatched) {
          carry = true;
          note = SAY_ARM_INSIDE;
          publishNow();
          return reply(true, SAY_ARM_INSIDE);
        }
        return armByHand();
      }
      return askShowHand();
    },

    workbenchOut(by) {
      const from = outFrom;
      outFrom = null;
      // Nothing went in armed or by ARM, or it came out too long ago, or something paused it since:
      // nothing goes on, and there is nothing to say (he may simply have looked inside and come out).
      if (from === null || route !== 'desktop' || svc !== 'up' || clock() - from > WORKBENCH_OUT_MS) return reply(true, null);
      if (by === 'hand' && !automationRecent()) {
        const armed = armNow();
        if (armed.ok) return armed;
        // Paused, and why: the check that refused, in its own words.
        pausedBy = { code: 'workbench-out', say: sayOutRefused(armed.say ?? SAY_NOT_ARMED), at: deps.now(), afterHandClick: false };
        publishNow();
        return { ...armed, status: status() };
      }
      // Words took it out, and words arm nothing: the hand that is shown arms the desktop.
      return askShowHand('desktop');
    },

    pause(by = 'press') {
      // Why, while it is still armed. His own press on PAUSE needs no reason shown, unless a hand made
      // that press: then it was not his ask, and it says so. Already paused, the reason it last left
      // ARMED stands: pressing PAUSE again does not unsay it.
      let pressed = false;
      // Paused, by anybody, inside the globe or out: coming out of it goes on nowhere. Hands that were
      // to go on onto the desktop are as good as armed here.
      const carried = carrying();
      dropCarry();
      if (phaseNow() === 'armed' || carried) {
        if (by === 'voice') notePause('voice', SAY_VOICE_PAUSED);
        else if (by === 'turn-stop') notePause('turn-stop', SAY_TURN_STOP_PAUSED);
        else if (afterHandClick()) notePause('gesture-press', SAY_GESTURE_PRESS);
        else {
          pausedBy = null;
          pressed = true;
        }
      }
      showHand = null;
      userPaused = true;
      pendingResume = false;
      note = null;
      letGo('paused');
      // After the release, which is the first thing done (S1).
      if (pressed) deps.log('left ARMED: PAUSE was pressed');
      publishNow();
      return reply(true, null);
    },

    rearm() {
      if (stopLatched) {
        // The latch is cleared by a hand and by nothing else (S3). Not while the desktop helper is
        // clicking or has just stopped; and only if the injector's hook has seen a mouse event that
        // was NOT injected within the last second: a hand moving to the button and pressing it
        // leaves one, and a click the helper made carries Windows' injected flag.
        if (automationRecent()) return refuse(SAY_AUTOMATION);
        // FAILS CLOSED, and ALWAYS asked. The evidence is read from the injector's own report, the
        // one that is fresh NOW: no injector, one that is not ready, one that has not reported or has
        // gone quiet, is no evidence, and no evidence is no re-arm. The latch then simply stays until
        // the injector is up and has seen a hand. (`physicalAt` is on this clock: `onOurClock`.)
        const now = clock();
        const report = freshReport(now);
        if (!report) return refuse(SAY_REARM_NO_INJECTOR);
        const handAt = report.physicalAt;
        if (typeof handAt !== 'number' || !(now - handAt <= HAND_EVENT_MS)) return refuse(SAY_REARM_HAND);
        stopLatched = false;
        pendingRearm = true;
        pendingResume = false;
        // A refusal said on the way here ("move the mouse, then press RE-ARM") is over.
        note = null;
        // The machine un-stops and stays paused. No machine (off, fault): the latch alone is cleared.
        step(null);
        pendingRearm = false;
      }
      publishNow();
      return reply(true, null);
    },

    async check() {
      if (svc === 'off') return refuse(SAY_OFF);
      if (svc === 'starting' || svc === 'checking') return refuse(SAY_STARTING);
      if (svc === 'fault') {
        // The check is the way back from a fault: everything is started again, and ends paused.
        await bringUp();
        return reply(phaseNow() === 'paused' || phaseNow() === 'stopped', sayNow());
      }
      // A check drives nothing, so nothing is driven while it runs: pause first, and stay paused.
      pauseFor('check', SAY_CHECK_PAUSED);
      userPaused = true;
      pendingResume = false;
      note = null;
      letGo('paused');
      const mine = run;
      svc = 'checking';
      publishNow();
      await runCheck(mine);
      if (mine !== run) return reply(false, sayNow());
      svc = 'up';
      publishNow();
      return reply(true, checkLines ? firstFailure(checkLines) : null);
    },

    async restore() {
      let on = false;
      try { on = deps.config().enabled; } catch (err) { deps.log(`the gesture settings could not be read: ${(err as Error).message}`); }
      if (!on || svc !== 'off') return;
      enabled = true;
      await bringUp();
    },

    emergencyStop,

    questionChanged() {
      // A native confirmation opened or closed. The fact is read at every step anyway; this makes
      // the step happen now, so what is held is let go in this turn of the loop and not at the
      // next frame. If it opened and the machine had nothing new to say, the release is said anyway.
      if (!machine) return;
      const batch = step(null);
      if (nativeQuestion() && !startsWithRelease(batch)) sendRelease('blocked-window');
      publishNow();
    },

    indicatorHidden() {
      // Closed or minimised while hands could move the mouse: let go first, pause, and say why.
      // Not armed, nothing is driven and nothing needs saying: the window may be put away. (Inside the
      // globe it is paused; then this is the Workbench closing, and nothing goes on onto the desktop,
      // which is said when hands were to.)
      const armed = phaseNow() === 'armed';
      const before = pausedBy;
      pauseFor('indicator-hidden', SAY_INDICATOR_GONE);
      if (!armed) {
        if (pausedBy !== before) publishNow();
        return;
      }
      userPaused = true;
      pendingResume = false;
      letGo('paused');
      note = SAY_INDICATOR_GONE;
      publishNow();
    },

    displayChanged() {
      const wasArmed = phaseNow() === 'armed';
      pauseFor('displays-changed', SAY_DISPLAYS);
      if (!injector && !machine) return;
      // The pixel a button went down on may not exist any more: let go first, then pause.
      sendRelease('display-changed');
      userPaused = true;
      pendingResume = false;
      step(null);
      if (wasArmed) note = SAY_DISPLAYS;
      publishNow();
    },

    shutdown() {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async (): Promise<void> => {
        // The switch in the file is not touched: the next launch starts it again, paused (S2).
        await tearDown('quit', false);
        svc = 'off';
      })();
      return shutdownPromise;
    },

    active: () => injector !== null || daemon !== null,

    // WORKBENCH (docs/14 § Presence). The only two lines of policy: let go and pause on the way in; stay paused on the
    // way out. 2026-12-05: hands that went in armed, or by ARM, go on onto the desktop when a PERSON's press takes the
    // globe out; that arrives as `workbenchOut`, after this, and arms through `armNow`. The route alone arms nothing.
    setRoute(next) {
      if (next === route) return;
      if (next === 'workbench') {
        // Armed going in, or asked for by ARM: coming out by his own press goes on on the desktop.
        // An ARM's ask counts for WORKBENCH_ASK_LIVES_MS: F11 long after an ask that never went in carries nothing.
        if (phaseNow() === 'armed' || (workbenchAskedAt !== null && clock() - workbenchAskedAt < WORKBENCH_ASK_LIVES_MS)) carry = true;
        workbenchAskedAt = null;
        outFrom = null;
        // Paused FIRST, so the step inside `letGo` is one in which the machine lets go; then the route.
        pauseFor('workbench', carry ? SAY_ARM_INSIDE : SAY_IN_WORKBENCH);
        showHand = null;
        userPaused = true;
        pendingResume = false;
        letGo('paused');
        route = 'workbench';
        note = carry ? SAY_ARM_INSIDE : SAY_IN_WORKBENCH;
      } else {
        // Back to the desktop: PAUSED, never armed by the route. A person's press that took the globe out
        // (`workbenchOut`), or ARM, asked afterwards, arms it.
        route = 'desktop';
        userPaused = true;
        pendingResume = false;
        if (note === SAY_IN_WORKBENCH || note === SAY_ARM_INSIDE || note === SAY_ARM_WORKBENCH) note = null;
        if (carry) {
          // Paused, and why, until the JARVIS window says whose press it was (WORKBENCH_OUT_MS).
          outFrom = clock();
          carry = false;
          pausedBy = { code: 'workbench', say: SAY_OUT_OF_WORKBENCH, at: deps.now(), afterHandClick: false };
        }
        step(null);
      }
      publishNow();
    },
    route: () => route,
    haptic: (pattern, strength) => daemon?.haptic(pattern, strength) ?? false
  };
}

/* ────────────────────────── the Electron wiring ────────────────────────── */

/**
 * index.ts hands in where `gestureOs:state` goes (the board window and the JARVIS window), and how
 * to put the JARVIS window, the indicator's only home, on screen: it owns that window's wiring.
 */
export interface GestureOsHandlers {
  onState(status: GestureOsStatus): void;
  /** Open the JARVIS window if it is closed, restore it if minimised; true when it is on screen. */
  showIndicator?(): boolean;
  /**
   * The bounds, in screen DIPs, of every visible SkynetOS window that is neither the board nor the
   * JARVIS window: the ones that can show an agent's prompt or an embedded page (the console, chat,
   * face). index.ts answers with `agentSurfaceBounds`, below.
   */
  agentSurfaces?(): { x: number; y: number; width: number; height: number }[];
  /** A plan, a replay or dictation is running, or ended within the last `withinMs`. */
  automationRecent?(withinMs: number): boolean;
  /**
   * 2026-12-05, ARM opens the Workbench: ask the JARVIS window (on screen already) to take its globe
   * inside, the road "go inside" takes (`hologram:control`, op `workbench`, on). True when asked. Not
   * handed in: ARM arms the desktop as it always did.
   */
  openWorkbench?(): boolean;
}
let handlers: GestureOsHandlers | null = null;
export function setGestureOsHandlers(next: GestureOsHandlers): void { handlers = next; }

/** As much of a window as S6 asks about. Electron's `BrowserWindow` is one; a test hands in a plain object. */
export interface SurfaceWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  getBounds(): { x: number; y: number; width: number; height: number };
}

/**
 * S6, "a gesture never presses where an agent's prompt can be": of all of this process's windows,
 * the bounds of every one that is on screen and is neither the board nor the JARVIS window.
 *
 * Named by EXCLUSION, so a window nobody thought of is covered until someone decides otherwise. The
 * console window (docs/12, services/console-window.ts) is the one that matters most: every embedded
 * agent's terminal is drawn in it, with its permission prompts and the answer strip that accepts
 * them, and at launch it is the window in front with the board hidden behind it. It is not named
 * here and must never be added to the two that are let through. A hidden or minimised window is
 * not under anybody's cursor and is left out; the board hidden behind the console is left out twice.
 */
export function agentSurfaceBounds(
  all: readonly SurfaceWindow[],
  board: SurfaceWindow | undefined,
  hologram: SurfaceWindow | undefined
): { x: number; y: number; width: number; height: number }[] {
  return all
    .filter((win) => !win.isDestroyed() && win !== board && win !== hologram && win.isVisible() && !win.isMinimized())
    .map((win) => win.getBounds());
}

/**
 * The desk calibration's source. There is none yet: the Gemini calibration wizard is docs/13
 * phase 4, and `userData/gesture-calibration.json` today holds the 2026-09-12 webcam profile, a
 * different shape. Whoever builds the wizard's store hands its reader in here; until then line 10
 * says "none yet" and the machine runs on its documented defaults.
 */
let calibrationSource: (() => StoredDeskCalibration | null) | null = null;
export function setGestureOsCalibrationSource(source: (() => StoredDeskCalibration | null) | null): void { calibrationSource = source; }

interface Rect { x: number; y: number; width: number; height: number }

/**
 * Electron's DIPs to physical pixels, the injector's unit (it is per-monitor DPI aware). The same
 * conversion services/desktop.ts makes for the desktop helper, proven on this desk since
 * 2026-09-27; written out here so this file does not load the whole desktop service for one call.
 * Systems-check line 9 compares its result for every display with what the injector itself reads,
 * and nothing is armed until the two agree.
 */
function dipToPhysical(rect: Rect): Rect {
  const convert = (screen as unknown as { dipToScreenRect?: (window: null, rect: Rect) => Rect }).dipToScreenRect;
  if (typeof convert === 'function') return convert.call(screen, null, rect);
  const factor = screen.getPrimaryDisplay().scaleFactor || 1;
  return { x: Math.round(rect.x * factor), y: Math.round(rect.y * factor), width: Math.round(rect.width * factor), height: Math.round(rect.height * factor) };
}

/**
 * Where SkynetOS's THEMED confirmation windows are, in the injector's pixels (S6). The windows are
 * asked, every time, by the module that owns them (`confirmBounds`, confirm-window.ts: from the
 * moment one is made, before it is shown). A NATIVE confirmation has no rectangle anyone can read:
 * that is `nativeQuestionOpen`, the other fact, and while it is true nothing is pressed anywhere.
 */
function confirmRectsNow(): PixelRect[] {
  return confirmBounds().map((bounds) => {
    const physical = dipToPhysical(bounds);
    return { x: physical.x, y: physical.y, width: physical.width, height: physical.height };
  });
}

function displaysNow(): DisplayRect[] | null {
  try {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((display) => {
      const physical = dipToPhysical(display.bounds);
      return { x: physical.x, y: physical.y, width: physical.width, height: physical.height, primary: display.id === primary };
    });
  } catch {
    return null;
  }
}

/**
 * Is this process elevated? Its own token is asked, through `whoami /groups`: an elevated token
 * carries the High (S-1-16-12288) or System (S-1-16-16384) mandatory label. No native module. The
 * injector's hello says the same about itself, and either one sets `elevated`.
 */
export function elevatedFromGroups(whoamiGroups: string): boolean {
  return /S-1-16-(12288|16384)\b/.test(whoamiGroups);
}

function elevatedNow(): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise<boolean>((resolve, reject) => {
    execFile('whoami.exe', ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(elevatedFromGroups(String(stdout)));
    });
  });
}

function readWatchKey(): string | null {
  try {
    return watchKeyFrom(readFileSync(join(app.getPath('userData'), 'gesture-watch.json'), 'utf8'));
  } catch {
    return null;
  }
}

function electronDeps(): GestureOsDeps {
  return {
    config: () => gestureOsConfig(getSettings().gesture),
    writeEnabled: (on) => writeGestureOsEnabled(on),
    createDaemon: (config) =>
      createGestureDaemon({
        home: resolveGestureHome(config.daemon.home, process.env),
        daemonDir: join(programRoot(), 'gesture-daemon'),
        packaged: app.isPackaged,
        port: config.daemon.port,
        watchPort: config.daemon.watchPort,
        source: config.daemon.source,
        perception: config.daemon.perception,
        watchKey: readWatchKey()
      }),
    createInjector: () => createGestureInjector({ scriptDir: join(app.getPath('userData'), 'gesture') }),
    confirmRects: confirmRectsNow,
    nativeQuestion: nativeQuestionOpen,
    agentRects: () => {
      // No reader handed in is not "no such windows": it is "not known", and that fails closed.
      if (!handlers?.agentSurfaces) throw new Error('no reader was handed in');
      return handlers.agentSurfaces().map((bounds) => {
        const physical = dipToPhysical(bounds);
        return { x: physical.x, y: physical.y, width: physical.width, height: physical.height };
      });
    },
    pendingRecovery: () => pendingRecovery(join(app.getPath('userData'), 'gesture')),
    automationRecent: () => {
      if (!handlers?.automationRecent) throw new Error('no reader was handed in');
      return handlers.automationRecent(2000);
    },
    calibration: () => (calibrationSource ? calibrationSource() : null),
    displays: displaysNow,
    elevated: elevatedNow,
    registerStopKey: (accelerator, onPress) => globalShortcut.register(accelerator, onPress),
    unregisterStopKey: (accelerator) => globalShortcut.unregister(accelerator),
    publish: (status) => handlers?.onState(status),
    // WORKBENCH: whoever index.ts handed in (services/workbench-hands.ts), or nobody.
    onFrame: (frame, atMs) => { if (frameTap) frameTap(frame, atMs); },
    showIndicator: () => handlers?.showIndicator?.() === true,
    // Null until index.ts hands one in: ARM then arms the desktop, as before.
    openWorkbench: () => (handlers?.openWorkbench ? handlers.openWorkbench() === true : null),
    now: Date.now,
    perfNow: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
    setTicker: (fn, ms) => setInterval(fn, ms),
    clearTicker: (handle) => clearInterval(handle as NodeJS.Timeout),
    log: (line) => {
      console.warn(`[gesture-os] ${line}`);
      appendGestureLog(line);
    },
    expectedWire: WIRE_VERSION
  };
}

/** The most the gesture log grows to before it is moved to `.1` (the one before is dropped): two files, half a megabyte. */
export const GESTURE_LOG_MAX_BYTES = 256 * 1024;

/**
 * `userData/gesture/gesture-os.log`: one line per thing worth knowing afterwards, stamped with the local
 * time. 2026-12-05: gestures left ARMED twice in his first real session and nothing anywhere said why,
 * because main's console goes nowhere when SkynetOS is started from a shortcut (tools/boot.mjs). Every
 * arm, every pause and why, every error the service meets, now leaves a line. Never throws: a log that
 * cannot be written is not a reason to stop anything.
 */
function appendGestureLog(line: string): void {
  try {
    const dir = join(app.getPath('userData'), 'gesture');
    const file = join(dir, 'gesture-os.log');
    mkdirSync(dir, { recursive: true });
    try {
      if (statSync(file).size > GESTURE_LOG_MAX_BYTES) renameSync(file, `${file}.1`);
    } catch { /* not there yet */ }
    const at = new Date();
    const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
    const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.${pad(at.getMilliseconds(), 3)}`;
    appendFileSync(file, `${stamp} ${line.replace(/[\r\n]+/g, ' ')}\n`, 'utf8');
  } catch { /* the console line above stands */ }
}

let service: GestureOsService | null = null;
function theService(): GestureOsService {
  if (service) return service;
  const made = createGestureOs(electronDeps());
  service = made;
  // A native confirmation opening lets go at once, in the same turn, not at the next frame (S6).
  onNativeQuestion(() => made.questionChanged());
  return made;
}

/* What src/main/ipc.ts, the tray and index.ts call. Every one is user-only (docs/13 § Safety, S5). */

export function gestureOsStatus(): GestureOsStatus { return theService().status(); }
export function setGestureOsEnabled(on: boolean): Promise<GestureOsReply> { return theService().setEnabled(on === true); }
/**
 * `gestureOs:resume`. Only the literal `'hand'` (the ARM button, the palette entry) arms at once;
 * anything else, nothing at all included, is treated as a sentence and opens the show-hand wait.
 */
export function resumeGestureOs(by?: unknown): GestureOsReply {
  // 2026-12-05: the JARVIS window says its globe was taken out, and by whom (OUT_BY_HAND, OUT_BY_SENTENCE).
  if (by === OUT_BY_HAND) return theService().workbenchOut('hand');
  if (by === OUT_BY_SENTENCE) return theService().workbenchOut('sentence');
  return theService().resume(by === 'hand' ? 'hand' : 'sentence');
}
/** `by`: `PAUSE_BY_SENTENCE` when words paused it (the status says so); anything else is his own press, as before. */
export function pauseGestureOs(by?: unknown): GestureOsReply { return theService().pause(by === PAUSE_BY_SENTENCE ? 'voice' : 'press'); }
export function rearmGestureOs(): GestureOsReply { return theService().rearm(); }
export function checkGestureOs(): Promise<GestureOsReply> { return theService().check(); }

/** At launch, after the first paint: on if the file says on, and paused whatever it says (S2). */
export function restoreGestureOs(): Promise<void> { return theService().restore(); }

/** `screen` events: any change to the displays lets go and pauses. Call once, after app ready. */
export function watchGestureOsDisplays(): void {
  const changed = (): void => { if (service) service.displayChanged(); };
  screen.on('display-added', changed);
  screen.on('display-removed', changed);
  screen.on('display-metrics-changed', changed);
}

/** The JARVIS window was closed or minimised (index.ts): armed, that is a pause, released first. */
export function gestureOsIndicatorHidden(): void { if (service) service.indicatorHidden(); }

/**
 * The three things a SENTENCE may ask of gesture control, and the status: exactly
 * `GestureVoiceApi` (packages/shared/gesture-os-words.ts). No `setEnabled` and no `rearm` are in
 * it, so whoever is handed this (services/voice-only.ts, the `turn:stop` handler) cannot flip the
 * switch or clear an emergency stop, whatever was said (S3, S5).
 */
export const gestureVoiceApi = {
  status: (): GestureOsStatus => theService().status(),
  // A sentence: never armed at once. "Show me your hand."
  resume: (): GestureOsReply => theService().resume('sentence'),
  // A sentence, or a stop for JARVIS handed this: shown afterwards as why it left ARMED (`pausedBy`).
  pause: (): GestureOsReply => theService().pause('voice'),
  check: (): Promise<GestureOsReply> => theService().check()
};

/**
 * The same, for the turn engine's stop (index.ts `halt`: Esc, STOP, "Jarvis, stop" mid-turn, and a
 * voice turn's one-minute watchdog). Its pause is shown as `turn-stop`, not as a sentence: a watchdog
 * that fires while he is gesturing is the one pause of these he cannot have asked for.
 */
export const gestureTurnStopApi = {
  ...gestureVoiceApi,
  pause: (): GestureOsReply => theService().pause('turn-stop')
};

/*
 * WORKBENCH (docs/14 § Presence; services/workbench-hands.ts). Two hooks and no more: a tap that is
 * shown every parsed frame, and the route. Neither is reachable from a channel: index.ts hands the
 * tap in, and the route follows the JARVIS window's own Workbench layout.
 */
let frameTap: ((frame: HandFrame, atMs: number) => void) | null = null;
export function setGestureOsFrameTap(tap: ((frame: HandFrame, atMs: number) => void) | null): void { frameTap = tap; }
export function setGestureOsRoute(route: 'desktop' | 'workbench'): void { theService().setRoute(route === 'workbench' ? 'workbench' : 'desktop'); }
export function gestureOsRoute(): 'desktop' | 'workbench' { return service ? service.route() : 'desktop'; }
/** WORKBENCH: one haptic to the watch, through the daemon this service holds. False before the service exists or with no daemon. */
export function gestureOsHaptic(pattern: 'tick' | 'double' | 'long', strength: number | null): boolean { return service ? service.haptic(pattern, strength) : false; }

/** True while a daemon or an injector exists: the quit must wait for them (index.ts, before-quit). */
export function gestureOsActive(): boolean { return service !== null && service.active(); }

/** App quit: release first, then the injector's dispose is AWAITED, then the daemon's stop. */
export function shutdownGestureOs(): Promise<void> { return service ? service.shutdown() : Promise.resolve(); }
