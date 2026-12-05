/**
 * Gesture control of the desktop, in words: what the GESTURE panel and its indicator show, and what
 * JARVIS says, for every state the machine can be in (docs/13-GESTURE.md § Voice, § Systems check;
 * the screen is docs/11 § Gesture control).
 *
 * PURE. No window, no IPC, no clock. Everything the person reads or hears about gesture control is
 * decided here from a `GestureOsStatus`, so it is tested without a screen (test/gesture-os-words.test.ts)
 * and the renderer only draws what this file returns.
 *
 * Three rules this file exists to keep:
 *
 *   1. EVERY STATE HAS WORDS. The tables below are `Record`s over the contract's own unions
 *      (`GestureOsPhase`, `IndicatorState`, `IndicatorReason`, `CheckLine['id']`), so a state added
 *      upstream fails the typecheck here until it has a label, a line and a tone; the test reads the
 *      unions out of the contract files as well, so it fails at run time too.
 *   2. IT NEVER SAYS MORE THAN WAS MEASURED. A check line is a pass only with a figure beside it; a
 *      pass that arrives with no figure is shown as unproven, never as a tick. A number that is not a
 *      number prints as "?". A source that is not the camera says so.
 *   3. WHEN THE STATUS DISAGREES WITH ITSELF, THE WARNING WINS. If any part of it says a hand has the
 *      pointer, the indicator says so, whatever the phase claims: showing "safe" while the mouse can
 *      move is the one mistake this screen must not make.
 *
 * Tones are this window's existing palette roles (hologram.css, the token layer). No new colour:
 *
 *   quiet   the mid blue     nothing is happening: off, asleep, not measured, skipped
 *   ink     the ink blue     at rest by choice: paused, starting, checking
 *   bright  the bright blue  wants a look, nothing is broken: blocked
 *   hot     white-hot        a button is held (the role is "a press")
 *   warn    the warn LED     THE POINTER CAN BE MOVED BY A HAND IN THE AIR (as DESK live is amber)
 *   ok      the ok LED       a measured pass
 *   fault   the fault LED    it cannot work until a person does something: stopped, a fault, a failed line
 */

import { DAEMON_SILENCE_MS, type CheckLine } from './hand-frame.js';
import type { IndicatorReason, IndicatorState, OsProgress } from './gesture-os.js';
import { GESTURE_OS_TEARDOWN_FAULTS, type GestureOsFault, type GestureOsPhase, type GestureOsReply, type GestureOsStatus, type GesturePauseCode } from './gesture-os-status.js';
import type { HeldState } from './os-command.js';

export type GestureTone = 'quiet' | 'ink' | 'bright' | 'hot' | 'warn' | 'ok' | 'fault';

export const GESTURE_TONES: readonly GestureTone[] = ['quiet', 'ink', 'bright', 'hot', 'warn', 'ok', 'fault'];

/**
 * Can a hand in the air move the mouse right now? The one question the indicator answers at a glance.
 *
 *   driving  a hand HAS the pointer: it is following, or a button is held.
 *   ready    armed: a hand offered to the camera takes the pointer.
 *   none     it cannot: off, paused, stopped, blocked, starting, checking, a fault.
 */
export type GestureDrive = 'driving' | 'ready' | 'none';

/** The lamp's shape. Each meaning has its own, so the answer does not rest on colour alone. */
export type GestureLamp = 'empty' | 'ring' | 'core' | 'press' | 'pause' | 'cross' | 'bar' | 'dots' | 'bang' | 'palm';

interface Words {
  /** The word shown large. Upper case. At most 11 letters, or it brings a `short` of at most 11 for a 320 px window. */
  label: string;
  /** The same in at most 11 letters, when `label` is longer: what a window narrower than 480 px shows. */
  short?: string;
  /** One line, in plain words, saying why and what to do. At most 80 letters: two rows of 40 in a 320 px window. */
  detail: string;
  tone: GestureTone;
  lamp: GestureLamp;
}

// ── the phases ───────────────────────────────────────────────────────────────────────────────────

export const PHASE_WORDS: Record<GestureOsPhase, Words> = {
  off: { label: 'OFF', detail: 'no camera is open and nothing is running', tone: 'quiet', lamp: 'empty' },
  starting: { label: 'STARTING', detail: 'starting the gesture daemon and the injector', tone: 'ink', lamp: 'dots' },
  checking: { label: 'CHECKING', detail: 'measuring the ten lines of the systems check', tone: 'ink', lamp: 'dots' },
  paused: { label: 'PAUSED', detail: 'nothing is driven; say gesture mode or press ARM', tone: 'ink', lamp: 'pause' },
  armed: { label: 'ARMED', detail: 'a hand offered to the camera takes the pointer', tone: 'warn', lamp: 'ring' },
  stopped: { label: 'STOPPED', detail: 'move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot', tone: 'fault', lamp: 'cross' },
  fault: { label: 'FAULT', detail: 'something it needs is missing; the GESTURE panel says what', tone: 'fault', lamp: 'bang' }
};

// ── the machine's own states, and why ────────────────────────────────────────────────────────────

/**
 * A state with no reason given. `drive` is what that state means for the mouse while ARMED.
 *
 * The machine's ASLEEP is shown as ARMED, on purpose. It is reached only while armed (a halted
 * machine reports paused or stopped), and "asleep" read from across the desk says "safe", which is
 * the opposite of the truth: a hand offered to the camera takes the pointer. The line under it says
 * nobody is there.
 */
export const STATE_WORDS: Record<IndicatorState, Words & { drive: GestureDrive }> = {
  asleep: { label: 'ARMED', detail: 'nobody at the desk; a hand offered to the camera takes the pointer', tone: 'warn', lamp: 'ring', drive: 'ready' },
  present: { label: 'HANDS SEEN', detail: 'a hand is seen and is not driving', tone: 'warn', lamp: 'ring', drive: 'ready' },
  engaged: { label: 'ENGAGED', detail: 'the pointer follows your palm', tone: 'warn', lamp: 'core', drive: 'driving' },
  down: { label: 'PRESSED', detail: 'the left button is held; open your fingers to let go', tone: 'hot', lamp: 'press', drive: 'driving' },
  dragging: { label: 'DRAGGING', detail: 'the left button is held and the pointer follows; open your fingers to drop', tone: 'hot', lamp: 'press', drive: 'driving' },
  blocked: { label: 'BLOCKED', detail: 'this window runs as administrator; Windows ignores gestures here', tone: 'bright', lamp: 'bar', drive: 'none' },
  paused: { label: 'PAUSED', detail: PHASE_WORDS.paused.detail, tone: 'ink', lamp: 'pause', drive: 'none' },
  stopped: { label: 'STOPPED', detail: PHASE_WORDS.stopped.detail, tone: 'fault', lamp: 'cross', drive: 'none' }
};

export interface ReasonWords {
  detail: string;
  /** Said large INSTEAD of the state's word, where that word would mislead ("OPEN CLOSE OPEN", "NOT HERE"). */
  label?: string;
  short?: string;
  /** Lowers what the state says about the mouse. It can never lower a state in which a hand HAS the pointer. */
  drive?: GestureDrive;
  tone?: GestureTone;
  lamp?: GestureLamp;
}

/**
 * The hand wait (2026-11-29): a sentence asked to arm, and main is waiting for one hand to make a
 * motion (2026-11-30: open, close, open again; a still palm no longer arms). Phase stays PAUSED.
 */
export const SHOW_HAND_REASON = 'show-hand';

/**
 * Why, for every reason the machine can give. `drive` and `tone` are set only where the reason
 * changes the answer its state gives: a hand that is seen cannot drive anything through an
 * injector that is not there.
 *
 * Exhaustive over `IndicatorReason` (a reason added to the contract fails the typecheck here until
 * it has words), AND open to names the contract does not hold yet: `show-hand` and `agent-surface`
 * were announced before they were typed, and have their words waiting for them.
 */
export const REASON_WORDS: Record<IndicatorReason, ReasonWords> & Record<string, ReasonWords> = {
  // paused
  startup: { detail: 'it always starts paused; say gesture mode or press ARM' },
  user: { detail: 'you paused it; say gesture mode or press ARM' },
  disabled: { detail: 'the switch is off' },
  'daemon-silent': { detail: `the gesture daemon went quiet for ${DAEMON_SILENCE_MS} ms, so everything was let go` },
  rearmed: { detail: 'the stop is cleared and it is still paused; say gesture mode or press ARM' },
  clock: { detail: 'the clock jumped, so everything was let go; arm it again' },
  // stopped
  'emergency-stop': { detail: 'move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot' },
  // blocked
  'elevated-window': { detail: 'this window runs as administrator; Windows ignores gestures here' },
  // present: why the hand that is seen is not driving
  'no-injector': { detail: 'the injector is not answering, so nothing can be moved', drive: 'none', tone: 'fault', lamp: 'bang' },
  'physical-mouse': { detail: 'your hand is on the real mouse; it has the pointer for a moment' },
  'display-changed': { detail: 'the displays changed, so everything was let go' },
  keyboard: { detail: 'over the keyboard, typing never clicks' },
  'outside-box': { detail: 'outside the box; bring your hand in front of the camera' },
  'palm-away': { detail: 'palm turned away; face it to the screen to take the pointer' },
  settling: { detail: 'hold still for a moment to take the pointer' },
  coasting: { detail: 'lost sight of the hand for a moment; holding on' },
  'no-hand': { detail: 'something is there, and no hand is tracked yet' },
  // S6, a gesture never approves: while a native confirmation box is open nothing is pressed or moved anywhere.
  'confirmation-open': { detail: 'a confirmation box is open; a gesture never answers one, so nothing moves', drive: 'none', tone: 'bright', lamp: 'bar' },
  // The hand wait: "gesture mode" was SAID, and saying it arms nothing. One hand has to make the
  // motion, and every word here is that motion: a hand held up and still arms nothing any more.
  [SHOW_HAND_REASON]: { label: 'OPEN CLOSE OPEN', short: 'OPEN TWICE', detail: 'open your hand, close it, open it again; then your hands have the pointer', drive: 'none', tone: 'bright', lamp: 'palm' },
  // docs/07 § Agent authority, S6: a window that can show an agent's permission prompt is never pressed by a hand.
  'agent-surface': { label: 'NOT HERE', detail: "this window can show an agent's permission prompt; hands do not press here", tone: 'bright', lamp: 'bar' },
  // engaged: what it is in the middle of
  closing: { detail: 'fingers closing; the pointer is frozen so the click lands where you aimed' },
  zoom: { detail: 'zooming with both hands; Ctrl is held' },
  scroll: { detail: 'scrolling; move your hand to turn the wheel' }
};

/** The words for one state and reason. Total: any pair answers, including one the machine never makes. */
export function indicatorWords(state: IndicatorState, reason: IndicatorReason | null): Words & { drive: GestureDrive } {
  const base = STATE_WORDS[state] ?? STATE_WORDS.paused;
  const why = reason === null || !Object.prototype.hasOwnProperty.call(REASON_WORDS, reason) ? undefined : REASON_WORDS[reason];
  if (!why) return { ...base };
  // A reason may say a hand that is merely SEEN cannot drive. It may never say that of a hand that
  // has the pointer: if the state is engaged, pressed or dragging, the mouse is moving, and it says so.
  const drive = base.drive === 'driving' ? 'driving' : why.drive ?? base.drive;
  return {
    label: why.label ?? base.label,
    ...(why.label ? (why.short ? { short: why.short } : {}) : base.short ? { short: base.short } : {}),
    detail: why.detail,
    tone: why.tone ?? base.tone,
    lamp: why.lamp ?? base.lamp,
    drive
  };
}

// ── the indicator ────────────────────────────────────────────────────────────────────────────────

/** A button or key as the indicator shows it. `null` is "the injector is not reporting". */
export interface HeldChip {
  id: 'left' | 'right' | 'ctrl';
  label: string;
  held: boolean | null;
  title: string;
}

export interface GestureView {
  /** `phase/state/reason`, for class names and tests. */
  key: string;
  label: string;
  /** The label for a window narrower than 480 px: `label` itself unless that is longer than 11 letters. */
  short: string;
  detail: string;
  tone: GestureTone;
  lamp: GestureLamp;
  drive: GestureDrive;
  /** What the injector says is held: the truth from Windows' side, not the machine's belief. */
  held: HeldChip[];
  /**
   * "PAUSED: DISPLAYS CHANGED · 13:24:05": why it left ARMED and when, while it is paused for a reason
   * he did not give (`pausedLine`). The first of the detail's two rows; `detail` is then what to do.
   */
  paused: string | null;
  /** The whole thing as one sentence, for a screen reader and a tooltip. */
  sentence: string;
}

const DRIVE_SENTENCE: Record<GestureDrive, string> = {
  driving: 'A hand has the pointer.',
  ready: 'Armed: a hand can take the pointer.',
  none: 'Hands cannot move the pointer.'
};

function heldChips(held: HeldState | null | undefined): HeldChip[] {
  const one = (id: HeldChip['id'], label: string, name: string): HeldChip => {
    const value = held ? held[id] === true : null;
    return {
      id,
      label,
      held: value,
      title: value === null ? `${name}: the injector is not reporting` : value ? `${name} is held down` : `${name} is up`
    };
  };
  return [one('left', 'L', 'The left button'), one('right', 'R', 'The right button'), one('ctrl', 'CTRL', 'Ctrl')];
}

const isDriving = (state: IndicatorState): boolean => state === 'engaged' || state === 'down' || state === 'dragging';

/** Is main waiting for a hand to be shown? Compared as text: the reason was announced before it was typed. */
export function isShowHand(indicator: { reason: string | null } | null | undefined): boolean {
  return indicator?.reason === SHOW_HAND_REASON;
}

/**
 * Can a pinch press something right now? While this is true a hand in the air makes real left
 * clicks, so the controls that delete, kill, send or launch without asking first ask in the
 * confirmation window (the board: src/renderer/ui/armedConfirm.ts) or go inert (the JARVIS window).
 * Armed, or a hand that has the pointer whatever the phase says. A status nobody has is not armed.
 */
export function pinchCanPress(status: GestureOsStatus | null | undefined): boolean {
  if (!status) return false;
  return status.phase === 'armed' || (status.indicator ? isDriving(status.indicator.state) : false);
}

/** Why the confirmation window is asking, added under what it asks. */
export const ARMED_CONFIRM_WHY = 'Hands are armed, and a pinch is a real click. So this takes a yes from the keyboard or the real mouse: the one answer a hand in the air cannot give.';

/** What a JARVIS-window control says instead of acting, while hands are armed. It cannot ask in the confirmation window. */
export const ARMED_INERT = 'HANDS ARE ARMED — A PINCH IS A CLICK. PAUSE GESTURES, THEN DO THAT';

/** Is there anything of gesture control to show? The indicator is on screen exactly while this is true. */
export function gestureShown(status: GestureOsStatus | null | undefined): boolean {
  if (!status) return false;
  return status.enabled === true || status.phase !== 'off' || (status.indicator ? isDriving(status.indicator.state) : false);
}

// ── what is missing: one designed state per fault code ───────────────────────────────────────────

export interface FaultWords {
  /** Said large in the panel. Upper case. */
  title: string;
  /** What is missing, as a sentence without its full stop. */
  missing: string;
  /** THE ONE THING TO DO about it. One action, in the imperative, exact enough to carry out. */
  fix: string;
  /** Both, for the indicator's two rows: at most 80 letters. */
  brief: string;
}

/**
 * Every fault main can name (`GestureOsFault`, gesture-os-status.ts): what is missing, and the one
 * thing to do about it. A `Record` over the contract's union, so a code added there has no screen
 * until it has words here, and the typecheck says so.
 *
 * `no-stop-key` does not name the chord, because the status cannot: `stopKey` is null exactly when
 * the chord was refused. Main's own sentence names it, and the panel prints that beside these words.
 */
export const FAULT_WORDS: Record<GestureOsFault, FaultWords> = {
  'not-installed': {
    title: 'NOT INSTALLED',
    missing: 'The gesture daemon has never been installed on this PC',
    fix: 'Run: npm run gesture:install',
    brief: 'the gesture daemon is not installed; run: npm run gesture:install'
  },
  'not-shipped': {
    title: 'NOT IN THIS BUILD',
    missing: 'This installed copy of SkynetOS was packaged without the gesture daemon',
    fix: 'Start SkynetOS from the repo instead: npm run dev',
    brief: 'this installed copy has no gesture daemon; start it from the repo: npm run dev'
  },
  'not-starting': {
    title: 'DAEMON NOT STARTING',
    missing: 'The gesture daemon was launched and never said it was ready',
    fix: 'Run: npm run gesture:install -- --check',
    brief: 'the gesture daemon will not start; run: npm run gesture:install -- --check'
  },
  'daemon-lost': {
    title: 'DAEMON LOST',
    missing: 'The gesture daemon was running and has stopped answering',
    fix: 'Switch gesture control off and on',
    brief: 'the gesture daemon stopped answering; switch gesture control off and on'
  },
  'camera-missing': {
    title: 'CAMERA NOT FOUND',
    missing: 'The gesture daemon is running and the Gemini 335 is not on the USB bus',
    fix: 'Plug the camera into a rear USB 3 port',
    brief: 'the camera is not on the USB bus; plug it into a rear USB 3 port'
  },
  'injector-failed': {
    title: 'INJECTOR FAILED',
    missing: 'The injector did not start, so nothing can be moved or clicked',
    fix: 'Switch gesture control off and on',
    brief: 'the injector did not start; switch gesture control off and on'
  },
  'no-stop-key': {
    title: 'NO STOP KEY',
    missing: 'Windows refused the emergency-stop key, and nothing arms without one',
    fix: 'Another program has the chord: choose another stop key in settings (gesture.os.stopKey)',
    brief: 'Windows refused the stop key; set another, gesture.os.stopKey in settings.json'
  }
};

const isFault = (code: unknown): code is GestureOsFault => typeof code === 'string' && Object.prototype.hasOwnProperty.call(FAULT_WORDS, code);

/** Is gesture control switched on and past the switch itself? Only then can something be missing. */
const switchedOn = (status: GestureOsStatus): boolean => status.enabled === true && status.phase !== 'off';

/**
 * Is this a fault main met by taking everything down (GESTURE_OS_TEARDOWN_FAULTS)? Then the stop key
 * was let go and the injector closed by main itself: their absence is not news.
 */
const takenDown = (status: GestureOsStatus): boolean =>
  status.phase === 'fault' && (GESTURE_OS_TEARDOWN_FAULTS as readonly unknown[]).includes(status.fault);

/**
 * The faults in force, the one main named first. A stop key that is not registered is one of them
 * while the switch is on, whether or not main gave it the code: main registers the key before
 * anything that could move, so null there means refused, and nothing may arm (docs/13 S3). Except in
 * a fault main met by taking everything down: there main let the key go itself, and the fault it
 * named is the one thing wrong (2026-12-05).
 */
export function gestureFaults(status: GestureOsStatus): GestureOsFault[] {
  const out: GestureOsFault[] = [];
  if (isFault(status.fault)) out.push(status.fault);
  if (switchedOn(status) && !takenDown(status) && !stopKeyOf(status) && !out.includes('no-stop-key')) out.push('no-stop-key');
  return out;
}

/** A fault as two sentences: what is missing, then the one thing to do. */
export function faultLine(fault: GestureOsFault): string {
  const words = FAULT_WORDS[fault];
  return `${sentenceEnd(words.missing)} ${sentenceEnd(words.fix)}`;
}

/**
 * The sentence for a fault, for JARVIS and for a tooltip: main's own when it has one (it knows the
 * particulars: which chord, which port), else the fault code's words, else the first failed check
 * line, else what the status itself shows to be missing.
 */
export function faultSentence(status: GestureOsStatus): string {
  const said = typeof status.say === 'string' ? status.say.trim() : '';
  if (said) return said;
  const fault = gestureFaults(status)[0];
  if (fault) return faultLine(fault);
  const failed = checkRows(status.check, status.phase).find((row) => row.state === 'fail');
  if (failed) return `${sentenceCase(failed.title)}: ${failed.instruction ?? failed.value}`;
  const problem = gestureProblems(status).find((p) => p.tone === 'fault');
  if (problem) return `${sentenceCase(problem.title)}. ${problem.detail}${problem.fix ? ` ${sentenceEnd(problem.fix)}` : ''}`;
  return sentenceCase(PHASE_WORDS.fault.detail);
}

/**
 * The same, for the indicator's two rows. The fault code's own line comes FIRST here: it is written
 * to fit 80 letters with the thing to do in it, and main's sentence may be three times that.
 */
function faultBrief(status: GestureOsStatus): string {
  const fault = gestureFaults(status)[0];
  return fault ? FAULT_WORDS[fault].brief : faultSentence(status);
}

/** An upper-case label as the start of a sentence: "THE GESTURE DAEMON IS NOT RUNNING" reads "The gesture daemon is not running". */
function sentenceCase(label: string): string {
  const lower = label.toLowerCase().replace(/\busb\b/g, 'USB').replace(/\bskynetos\b/g, 'SkynetOS').replace(/\bgesture panel\b/g, 'GESTURE panel');
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** What the indicator shows for a status. Never throws, whatever main sends. */
export function gestureView(status: GestureOsStatus): GestureView {
  const indicator = status.indicator ?? null;
  const phase: GestureOsPhase = status.phase in PHASE_WORDS ? status.phase : 'fault';
  const held = heldChips(status.injector ? status.injector.held : null);
  const make = (key: string, words: Words, drive: GestureDrive): GestureView => ({
    key,
    label: words.label,
    short: words.short ?? words.label,
    detail: words.detail,
    tone: words.tone,
    lamp: words.lamp,
    drive,
    held,
    paused: null,
    sentence: `${words.label}: ${words.detail}. ${DRIVE_SENTENCE[drive]}`
  });
  const fromMachine = (): GestureView => {
    const words = indicatorWords(indicator!.state, indicator!.reason);
    return make(`${phase}/${indicator!.state}/${indicator!.reason ?? 'none'}`, words, words.drive);
  };

  // Rule 3: a hand that has the pointer is shown, whatever the phase beside it says.
  if (indicator && isDriving(indicator.state)) return fromMachine();

  switch (phase) {
    case 'off':
      return make('off', PHASE_WORDS.off, 'none');
    case 'stopped':
      return make('stopped', { ...PHASE_WORDS.stopped, detail: REASON_WORDS['emergency-stop'].detail }, 'none');
    case 'fault':
      return make(`fault/${gestureFaults(status)[0] ?? 'unnamed'}`, { ...PHASE_WORDS.fault, detail: faultBrief(status) }, 'none');
    case 'starting':
    case 'checking':
      return make(phase, PHASE_WORDS[phase], 'none');
    case 'paused': {
      // Paused WITH something missing is not "say gesture mode or press ARM": it says what is missing.
      const fault = gestureFaults(status)[0];
      if (fault && !(indicator && indicator.state === 'stopped')) {
        return make(`paused/${fault}`, { label: PHASE_WORDS.paused.label, detail: FAULT_WORDS[fault].brief, tone: 'fault', lamp: 'bang' }, 'none');
      }
      // The hand wait is paused too, whatever state the machine files it under: it has its own words.
      if (indicator && (isShowHand(indicator) || indicator.state === 'stopped')) return fromMachine();
      const plain = indicator && indicator.state === 'paused' ? fromMachine() : make('paused', PHASE_WORDS.paused, 'none');
      // Paused for a reason he did not give (2026-12-05): the machine's own reason is then always
      // "you paused it", which is not true. The first row says why and when; the second what to do.
      const why = pausedLine(status);
      if (!why) return plain;
      return {
        ...plain,
        detail: PAUSED_DO,
        paused: why.text,
        sentence: `${plain.label}: ${sentenceEnd(why.say)} ${PAUSED_DO.charAt(0).toUpperCase()}${PAUSED_DO.slice(1)}. ${DRIVE_SENTENCE.none}`
      };
    }
    case 'armed':
      // Armed and no judgement yet: it CAN move, so it is amber, and it says what it is waiting for.
      if (!indicator) return make('armed', { ...PHASE_WORDS.armed, detail: 'armed; waiting for the first frame from the camera' }, 'ready');
      return fromMachine();
  }
}

// ── why it paused (2026-12-05) ───────────────────────────────────────────────────────────────────

/**
 * Why it left ARMED, in at most 20 letters, for "PAUSED: <why> · <time>". A `Record` over the contract's
 * union (`GesturePauseCode`, gesture-os-status.ts): a way out added there has no words until it has them
 * here, and the typecheck says so. Main's whole sentence rides with it (`pausedBy.say`).
 */
export const PAUSE_WHY: Record<GesturePauseCode, string> = {
  'indicator-hidden': 'JARVIS WINDOW HIDDEN',
  'displays-changed': 'DISPLAYS CHANGED',
  'daemon-lost': 'DAEMON STOPPED',
  'daemon-restarted': 'DAEMON RESTARTED',
  'camera-gone': 'CAMERA LEFT USB',
  'held-unasked': 'A BUTTON STAYED DOWN',
  'machine-error': 'MACHINE ERROR',
  clock: 'CLOCK RAN BACKWARDS',
  workbench: 'WORKBENCH',
  check: 'SYSTEMS CHECK',
  voice: 'A SENTENCE',
  'turn-stop': 'A STOP FOR JARVIS',
  'gesture-press': 'A HAND PRESSED PAUSE',
  'emergency-stop': 'THE STOP KEY',
  'workbench-out': 'OUT OF THE WORKBENCH'
};

/** What to do about a pause he did not ask for: the second row, under why. */
export const PAUSED_DO = 'say gesture mode or press ARM';

/** A wall-clock stamp as the local time of day, HH:MM:SS. Not a number, "?". */
export function clockTime(at: unknown): string {
  if (typeof at !== 'number' || !Number.isFinite(at)) return '?';
  const when = new Date(at);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(when.getHours())}:${two(when.getMinutes())}:${two(when.getSeconds())}`;
}

export interface PausedLine {
  code: GesturePauseCode;
  /** "PAUSED: DISPLAYS CHANGED · 13:24:05", and " · AFTER A HAND CLICK" when that click most likely did it. */
  text: string;
  /** Main's sentence for it. */
  say: string;
  afterHandClick: boolean;
}

const isPauseCode = (code: unknown): code is GesturePauseCode => typeof code === 'string' && Object.prototype.hasOwnProperty.call(PAUSE_WHY, code);

/**
 * Why it is not armed, when main says it left ARMED for a reason he did not give (`status.pausedBy`):
 * while paused, stopped or in a fault, and never while armed or off. Never throws, whatever main sends.
 */
export function pausedLine(status: GestureOsStatus | null | undefined): PausedLine | null {
  const by = status?.pausedBy;
  if (!status || !by || typeof by !== 'object' || !isPauseCode(by.code)) return null;
  if (status.phase !== 'paused' && status.phase !== 'stopped' && status.phase !== 'fault') return null;
  const hand = by.afterHandClick === true;
  const head = status.phase === 'stopped' ? 'STOPPED' : 'PAUSED';
  const after = hand && by.code !== 'gesture-press' ? ' · AFTER A HAND CLICK' : '';
  return {
    code: by.code,
    text: `${head}: ${PAUSE_WHY[by.code]} · ${clockTime(by.at)}${after}`,
    say: typeof by.say === 'string' && by.say.trim() ? by.say.trim() : PAUSE_WHY[by.code],
    afterHandClick: hand
  };
}

// ── the right-click ring and the aperture trace: numbers that move ───────────────────────────────

/** The top of the aperture trace: a relaxed open hand reads about 0.36 (gesture-os.ts, `apertureOf`). */
export const APERTURE_FULL = 0.45;

/** Which row of a trace `rows` tall an aperture lands on: 0 is fingers together, `rows - 1` is wide open. Null is a gap. */
export function apertureRow(aperture: number | null | undefined, rows: number): number | null {
  if (typeof aperture !== 'number' || !Number.isFinite(aperture) || !(rows > 0)) return null;
  const share = Math.max(0, Math.min(1, aperture / APERTURE_FULL));
  return Math.min(rows - 1, Math.floor(share * rows));
}

/** One more sample on the end of the trace, the oldest dropped. Returns a new array. */
export function pushTrace(trace: readonly (number | null)[], sample: number | null, max: number): (number | null)[] {
  const next = [...trace, sample];
  return next.length > max ? next.slice(next.length - max) : next;
}

/**
 * The two pinch thresholds as rows of the trace: contact (`on`) below, release (`off`) above, the
 * gap between them what a held drag survives on. From the thresholds IN FORCE, which the status
 * carries (`pinch`); a calibration moves them and these lines with them. Null, and no line is
 * drawn, unless both are real numbers in order: a line in the wrong place is worse than none.
 */
export function pinchRows(pinch: { on: number; off: number } | null | undefined, rows: number): { on: number; off: number } | null {
  if (!pinch || typeof pinch.on !== 'number' || typeof pinch.off !== 'number') return null;
  if (!Number.isFinite(pinch.on) || !Number.isFinite(pinch.off) || !(pinch.on > 0) || !(pinch.off > pinch.on) || !(pinch.off <= APERTURE_FULL)) return null;
  const on = apertureRow(pinch.on, rows);
  const off = apertureRow(pinch.off, rows);
  return on === null || off === null || off <= on ? null : { on, off };
}

/**
 * The right-click dwell (`OsProgress.dwell`, gesture-os.ts): how far through its hold the peace sign
 * is, above 0 and up to 1, as a share of `rightDwellMs`. The machine leaves it ABSENT when the hand
 * is not dwelling, and takes it away again on the step the click fires. Absent is null here, and
 * the ring then does not fill: it is read in this one place, so the ring cannot be driven by
 * anything but that measured number. A value that crossed the bridge as something else is absent too.
 */
export function dwellOf(progress: OsProgress | null | undefined): number | null {
  const value = progress?.dwell;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(1, value) : null;
}

/**
 * How far through the hand wait's motion (open, close, open again) the hand is, 0 to 1, when main's
 * status carries it. The field is main's to name and had not landed when this was written, so it is
 * read by the two names it is likeliest to have, and absent is null: the ring then stays empty and
 * the words do the work.
 */
export function handHoldOf(progress: OsProgress | null | undefined): number | null {
  const raw = progress as { showHand?: unknown; hold?: unknown } | null | undefined;
  for (const value of [raw?.showHand, raw?.hold]) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.min(1, value);
  }
  return null;
}

/**
 * What the lamp's ring is filling with: during the hand wait, the motion's progress (or the dwell,
 * should main report it through that); otherwise the right-click dwell. One measured number, or null.
 */
export function ringOf(status: GestureOsStatus): number | null {
  if (isShowHand(status.indicator)) return handHoldOf(status.progress) ?? dwellOf(status.progress);
  return dwellOf(status.progress);
}

/** The ring fills in eighths, in whole steps, like the caption's bar: never a sweep between two of them. */
export function ringEighths(dwell: number | null): number {
  if (dwell === null || !Number.isFinite(dwell)) return 0;
  return Math.max(0, Math.min(8, Math.floor(dwell * 8 + 1e-9)));
}

// ── the systems check ────────────────────────────────────────────────────────────────────────────

export type CheckId = CheckLine['id'];

/** The ten lines in the brief's order (docs/13 § Systems check). The row number is the position here. */
export const CHECK_ORDER: readonly CheckId[] = [
  'sidecar', 'camera-link', 'camera-streams', 'depth-quality', 'camera-moved', 'model', 'watch-link', 'watch-clock', 'input-path', 'calibration'
];

/** What each line is, what it proves, and what to do when it fails and brought no instruction of its own. */
export const CHECK_WORDS: Record<CheckId, { title: string; what: string; fix: string }> = {
  sidecar: { title: 'SIDECAR', what: 'the gesture daemon answered the version handshake', fix: 'The gesture daemon is not answering. If it was never installed, run: npm run gesture:install' },
  'camera-link': { title: 'CAMERA LINK', what: 'the Gemini 335 is on a USB 3 port and its firmware was read', fix: 'Camera not found. Check the cable and use a USB 3 port' },
  'camera-streams': { title: 'CAMERA STREAMS', what: 'depth and colour run at the rate asked for', fix: 'The camera is not delivering frames at the rate asked for. Try another USB 3 port' },
  'depth-quality': { title: 'DEPTH QUALITY', what: 'enough of the interaction box has a measured depth', fix: 'Depth has holes here. Clear the desk in front of the camera, or move a bright light' },
  'camera-moved': { title: 'CAMERA MOVED?', what: 'gravity reads as it did when the camera was calibrated', fix: 'Camera has moved. Recalibrate placement' },
  model: { title: 'MODEL', what: 'the landmark model is loaded, and where it runs', fix: 'Landmark model did not load. Run: npm run gesture:install' },
  'watch-link': { title: 'WATCH LINK', what: 'the watch is streaming; never needed', fix: 'Watch not streaming. Camera-only mode' },
  'watch-clock': { title: 'WATCH CLOCK', what: 'the delay to the watch is known and steady; never needed', fix: 'No sync yet. Rotate your wrist' },
  'input-path': { title: 'INPUT PATH', what: 'the injector is loaded and the displays are as stored', fix: 'The injector did not start. Switch gesture control off and on' },
  calibration: { title: 'CALIBRATION', what: 'a calibration for this camera and these hands is on file', fix: 'No calibration on file. The defaults are in use until the wizard has run' }
};

/**
 * `unproven` is a pass that arrived with no figure. docs/13: "no tick without a figure". It is shown
 * as a question, counted as not passed, and never drawn as a tick.
 */
export type CheckRowState = 'pass' | 'fail' | 'skip' | 'pending' | 'unproven';
export type CheckMark = 'tick' | 'cross' | 'dash' | 'dots' | 'query';

export interface CheckRow {
  n: number;
  id: CheckId;
  title: string;
  what: string;
  state: CheckRowState;
  mark: CheckMark;
  tone: GestureTone;
  /** The measured figure, exactly as reported. For a pending row, what it is waiting on. Never empty. */
  value: string;
  /** What to do, in words. Set for a failed row always, and for any row that brought one. */
  instruction: string | null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** All ten rows, always, in order: measured ones as reported, the rest waiting. */
export function checkRows(lines: readonly CheckLine[] | null | undefined, phase: GestureOsPhase): CheckRow[] {
  const byId = new Map<string, CheckLine>();
  for (const line of Array.isArray(lines) ? lines : []) {
    if (line && typeof line === 'object' && typeof line.id === 'string' && !byId.has(line.id)) byId.set(line.id, line);
  }
  return CHECK_ORDER.map((id, index) => {
    const words = CHECK_WORDS[id];
    const base = { n: index + 1, id, title: words.title, what: words.what };
    const line = byId.get(id);
    if (!line) {
      const waiting = phase === 'checking' ? 'measuring' : phase === 'starting' ? 'waiting for the daemon' : phase === 'off' ? 'not run: the switch is off' : 'not measured';
      return { ...base, state: 'pending', mark: 'dots', tone: 'quiet', value: waiting, instruction: null };
    }
    const value = text(line.value);
    const say = text(line.say);
    if (line.state === 'pass') {
      if (!value) return { ...base, state: 'unproven', mark: 'query', tone: 'warn', value: 'a pass was reported with no figure', instruction: 'Not counted: a pass needs the number that proves it. Run the check again' };
      return { ...base, state: 'pass', mark: 'tick', tone: 'ok', value, instruction: say || null };
    }
    if (line.state === 'skip') {
      return { ...base, state: 'skip', mark: 'dash', tone: 'quiet', value: value || 'skipped, no reason given', instruction: say || null };
    }
    // 'fail', and anything that is not one of the three words: an answer nobody can read is not a pass.
    return { ...base, state: 'fail', mark: 'cross', tone: 'fault', value: value || 'failed, no figure given', instruction: say || words.fix };
  });
}

export interface CheckSummary {
  pass: number;
  fail: number;
  skip: number;
  pending: number;
  unproven: number;
  /** Ten passes, each with its figure. The only case that is "All ten pass." */
  allTen: boolean;
  firstFail: CheckRow | null;
  /** `8 OF 10 PASS · 2 SKIPPED`, for the panel's header. */
  line: string;
}

export function checkSummary(rows: readonly CheckRow[]): CheckSummary {
  const count = (state: CheckRowState): number => rows.filter((row) => row.state === state).length;
  const pass = count('pass');
  const fail = count('fail');
  const skip = count('skip');
  const pending = count('pending');
  const unproven = count('unproven');
  const parts = [`${pass} OF ${rows.length} PASS`];
  if (fail) parts.push(`${fail} FAILED`);
  if (skip) parts.push(`${skip} SKIPPED`);
  if (unproven) parts.push(`${unproven} UNPROVEN`);
  if (pending) parts.push(`${pending} NOT MEASURED`);
  return {
    pass, fail, skip, pending, unproven,
    allTen: rows.length === CHECK_ORDER.length && pass === rows.length,
    firstFail: rows.find((row) => row.state === 'fail') ?? null,
    line: pending === rows.length ? 'NO CHECK HAS RUN' : parts.join(' · ')
  };
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const numberWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);
const sentenceEnd = (line: string): string => (/[.!?]$/.test(line) ? line : `${line}.`);
const listOf = (names: string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** What JARVIS says after a systems check: "All ten pass.", or the failing line read out. */
export function checkSentence(lines: readonly CheckLine[] | null | undefined): string {
  if (!Array.isArray(lines) || !lines.length) return 'The check came back empty. Nothing was measured.';
  const rows = checkRows(lines, 'paused');
  const summary = checkSummary(rows);
  if (summary.allTen) return 'All ten pass.';
  const names = (state: CheckRowState): string[] => rows.filter((row) => row.state === state).map((row) => row.title.toLowerCase().replace(/\?$/, ''));
  if (summary.firstFail) {
    const row = summary.firstFail;
    const read = `line ${row.n}, ${row.title.toLowerCase().replace(/\?$/, '')}: ${sentenceEnd(row.instruction ?? row.value)}`;
    return summary.fail === 1 ? `One line fails. ${read.charAt(0).toUpperCase()}${read.slice(1)}` : `${numberWord(summary.fail)} lines fail. The first is ${read}`;
  }
  const parts = [`${numberWord(summary.pass)} pass.`];
  if (summary.skip) parts.push(`${numberWord(summary.skip)} skipped: ${listOf(names('skip'))}.`);
  if (summary.unproven) parts.push(`${numberWord(summary.unproven)} reported a pass with no figure, which I do not count: ${listOf(names('unproven'))}.`);
  if (summary.pending) parts.push(`${numberWord(summary.pending)} did not report: ${listOf(names('pending'))}.`);
  return parts.join(' ');
}

// ── live figures ─────────────────────────────────────────────────────────────────────────────────

/** A number as the panel prints it. Anything that is not a finite number is "?", never a guess. */
export function figure(value: unknown, digits = 1): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '?';
}

/** docs/13: past this, main's share of motion-to-intent has outgrown main (ms, 95th percentile). */
export const DECIDE_BUDGET_MS = 4;

export interface GestureFigure {
  id: 'camera' | 'frames' | 'model' | 'decide' | 'watch' | 'input' | 'stop-key';
  label: string;
  value: string;
  tone: GestureTone;
  title: string;
}

/**
 * An Electron accelerator in words: "CommandOrControl+Alt+Escape" reads "CTRL + ALT + ESC". Null when
 * there is nothing to read, and the panel then says so: a stop key nobody can name is a finding.
 */
export function stopKeyWords(accelerator: unknown): string | null {
  const raw = text(accelerator);
  if (!raw) return null;
  const names: Record<string, string> = {
    commandorcontrol: 'CTRL', cmdorctrl: 'CTRL', control: 'CTRL', ctrl: 'CTRL', command: 'WIN', cmd: 'WIN', super: 'WIN', meta: 'WIN',
    alt: 'ALT', option: 'ALT', altgr: 'ALT GR', shift: 'SHIFT', escape: 'ESC', esc: 'ESC', return: 'ENTER', enter: 'ENTER',
    space: 'SPACE', backspace: 'BACKSPACE', delete: 'DELETE', insert: 'INSERT', tab: 'TAB', plus: 'PLUS', pause: 'PAUSE',
    scrolllock: 'SCROLL LOCK', printscreen: 'PRINT SCREEN', capslock: 'CAPS LOCK', numlock: 'NUM LOCK',
    up: 'UP', down: 'DOWN', left: 'LEFT', right: 'RIGHT', home: 'HOME', end: 'END', pageup: 'PAGE UP', pagedown: 'PAGE DOWN'
  };
  const keys = raw.split('+').map((part) => part.trim()).filter(Boolean).map((part) => names[part.toLowerCase()] ?? part.toUpperCase());
  return keys.length ? keys.join(' + ') : null;
}

/**
 * The emergency-stop key AS REGISTERED with Windows, in words, or null. Null with the switch off is
 * simply off: main registers the key when the switch goes on, before anything that could move. Null
 * with the switch on is a refusal, and a fault: nothing arms without a stop key (`gestureFaults`).
 * A default is never printed in its place: this screen names only the chord that will really work.
 */
export function stopKeyOf(status: GestureOsStatus | null | undefined): string | null {
  return stopKeyWords(status?.stopKey);
}

/** The live figures, every one as measured, in the order the panel prints them. */
export function gestureFigures(status: GestureOsStatus): GestureFigure[] {
  const out: GestureFigure[] = [];
  const running = status.enabled && status.phase !== 'off' && status.phase !== 'starting';
  const daemon = status.daemon;

  if (!daemon) {
    out.push({ id: 'camera', label: 'CAMERA', value: running ? 'THE DAEMON IS NOT RUNNING' : 'NOT OPEN', tone: running ? 'fault' : 'quiet', title: 'The gesture daemon owns the camera. It runs only while the switch is on.' });
    out.push({ id: 'frames', label: 'FRAMES', value: 'NONE', tone: 'quiet', title: 'Frames a second, measured by the daemon over the last second.' });
    out.push({ id: 'model', label: 'MODEL', value: 'NOT LOADED', tone: 'quiet', title: 'The landmark model and where it runs.' });
  } else {
    const device = daemon.device;
    if (daemon.source !== 'orbbec') {
      out.push({ id: 'camera', label: 'CAMERA', value: `NONE: ${String(daemon.source).toUpperCase()} SOURCE, NOT YOUR HANDS`, tone: 'warn', title: 'The daemon is not reading the camera. What it reports are made-up or recorded hands.' });
    } else if (!device) {
      out.push({ id: 'camera', label: 'CAMERA', value: 'NOT FOUND', tone: 'fault', title: 'No Gemini 335 on the bus. The daemon looks again every 2 seconds.' });
    } else {
      const usb = device.usb === 'usb3' ? 'USB 3' : device.usb === 'usb2' ? 'USB 2, TOO SLOW' : 'USB ?';
      out.push({ id: 'camera', label: 'CAMERA', value: `${text(device.name) || 'UNNAMED'} · ${usb} · FW ${text(device.firmware) || '?'}`, tone: device.usb === 'usb3' ? 'ink' : 'fault', title: `Serial ${text(device.serial) || 'not read'}. A Gemini on a USB 2 port cannot carry depth at 60 frames a second.` });
    }
    out.push({
      id: 'frames', label: 'FRAMES',
      value: `${figure(daemon.fps)} FPS · ${figure(daemon.dropped, 0)} DROPPED · ${figure(daemon.pipelineMsP95)} MS P95`,
      tone: 'ink', title: 'Measured by the daemon over the last second: frames a second, frames not finished, and capture to socket at the 95th percentile.'
    });
    const model = daemon.model;
    out.push(model
      ? { id: 'model', label: 'MODEL', value: `${text(model.name) || 'UNNAMED'} ON THE ${model.runtime === 'gpu' ? 'GPU' : 'CPU'} · WARM ${figure(model.warm_ms)} MS`, tone: model.runtime === 'gpu' ? 'ink' : 'bright', title: 'The landmark model, where it runs, and one timed inference after loading.' }
      : { id: 'model', label: 'MODEL', value: 'NOT LOADED', tone: 'fault', title: 'The daemon is running with no landmark model: it can see that something is there and not that it is a hand.' });
  }

  const decide = status.decideMs;
  out.push(decide
    ? {
        id: 'decide', label: 'DECIDE',
        value: `${figure(decide.p50)} / ${figure(decide.p95)} MS P50 / P95 IN MAIN${Number.isFinite(decide.p95) && decide.p95 > DECIDE_BUDGET_MS ? ` · OVER ${DECIDE_BUDGET_MS} MS` : ''}`,
        tone: Number.isFinite(decide.p95) && decide.p95 <= DECIDE_BUDGET_MS ? 'ink' : 'warn',
        title: `Socket message in to commands handed to the injector, inside main. Its budget is ${DECIDE_BUDGET_MS} ms at the 95th percentile.`
      }
    : { id: 'decide', label: 'DECIDE', value: 'NOT MEASURED YET', tone: 'quiet', title: 'Main has not timed a frame yet.' });

  const watch = status.watch;
  out.push(watch
    ? {
        id: 'watch', label: 'WATCH',
        value: `${figure(watch.rateHz)} HZ · ${figure(watch.delayMs, 0)} MS BEHIND · ${watch.battery === null || watch.battery === undefined ? 'BATTERY NOT REPORTED' : `BATTERY ${figure(watch.battery, 0)}%`}`,
        tone: 'ink', title: 'Samples a second really arriving from the watch, and the link delay estimate.'
      }
    : { id: 'watch', label: 'WATCH', value: 'CAMERA ONLY', tone: 'quiet', title: 'No watch is streaming. Camera only is a valid mode: the watch never blocks anything.' });

  // In a fault main met by taking everything down, the injector was closed by main: not a silence.
  const injectorExpected = running && !takenDown(status);
  const injector = status.injector;
  out.push(injector
    ? { id: 'input', label: 'INPUT', value: injector.blocked ? 'READY · THIS WINDOW IGNORES IT' : 'READY', tone: injector.blocked ? 'bright' : 'ink', title: 'The injector: the one process that may press a mouse button.' }
    : { id: 'input', label: 'INPUT', value: injectorExpected ? 'THE INJECTOR IS NOT ANSWERING' : 'NOT RUNNING', tone: injectorExpected ? 'fault' : 'quiet', title: 'The injector runs only while the switch is on. With no report from it, nothing is driven.' });

  const key = stopKeyOf(status);
  out.push(key
    ? { id: 'stop-key', label: 'STOP KEY', value: `${key} · WORKS IN ANY WINDOW`, tone: 'bright', title: 'The emergency stop. It lets go of everything and LATCHES. Pressing it again does nothing: only RE-ARM, in this panel, clears it.' }
    : switchedOn(status) && takenDown(status) && status.fault !== 'no-stop-key'
      ? { id: 'stop-key', label: 'STOP KEY', value: 'LET GO WITH THE FAULT', tone: 'quiet', title: 'Main let go of the stop key when it took everything down for this fault: nothing is running that could move. It is registered again, before anything else, at the next switch-on.' }
      : switchedOn(status)
        ? { id: 'stop-key', label: 'STOP KEY', value: 'NONE: WINDOWS REFUSED IT · NOTHING ARMS', tone: 'fault', title: faultLine('no-stop-key') }
        : { id: 'stop-key', label: 'STOP KEY', value: 'REGISTERED WHEN SWITCHED ON', tone: 'quiet', title: 'The emergency stop is registered with Windows when gesture control is switched on, before anything that could move. It is gesture.os.stopKey in settings.json.' });
  return out;
}

// ── what is wrong, as designed states ────────────────────────────────────────────────────────────

export interface GestureProblem {
  /** A fault code from the contract, or something the status shows that no code covers. */
  id: GestureOsFault | 'elevated' | 'daemon-down' | 'not-a-camera' | 'camera-usb2' | 'injector-down';
  title: string;
  /** What is missing or wrong. */
  detail: string;
  /** The one thing to do about it, when there is one thing. */
  fix: string | null;
  tone: GestureTone;
  /** A fault main named: drawn as its own state, large, above everything else in the panel. */
  named: boolean;
}

/**
 * What is wrong, in the order the panel draws it: SkynetOS running elevated first (it is true
 * whatever else is), then the faults main named, each with the one thing to do, then what the
 * status itself shows and no code covers.
 *
 * Read from the code and from the status's structure, never from a sentence. When main HAS named a
 * fault, the daemon, the camera and the injector are not guessed at as well: the code says which
 * one it is, and two guesses beside it would be two more things to do.
 */
export function gestureProblems(status: GestureOsStatus): GestureProblem[] {
  const out: GestureProblem[] = [];
  const up = switchedOn(status) && status.phase !== 'starting';
  if (status.elevated) {
    out.push({ id: 'elevated', title: 'SKYNETOS IS RUNNING AS ADMINISTRATOR', detail: 'It must not be: from here a blocked window cannot be told from a working one.', fix: 'Close SkynetOS and start it the ordinary way', tone: 'fault', named: false });
  }
  const faults = gestureFaults(status);
  for (const fault of faults) {
    const words = FAULT_WORDS[fault];
    out.push({ id: fault, title: words.title, detail: sentenceEnd(words.missing), fix: words.fix, tone: 'fault', named: true });
  }
  // `no-stop-key` says nothing about the daemon, the camera or the injector: only a fault about THEM stops the looking.
  const named = faults.some((fault) => fault !== 'no-stop-key');
  if (!named && up && !status.daemon) {
    out.push({ id: 'daemon-down', title: 'THE GESTURE DAEMON IS NOT RUNNING', detail: 'Main has not said why.', fix: 'If it was never installed, run: npm run gesture:install. If it was, switch gesture control off and on', tone: 'fault', named: false });
  }
  if (status.daemon) {
    if (status.daemon.source !== 'orbbec') {
      out.push({ id: 'not-a-camera', title: 'NO CAMERA IN USE', detail: `The daemon is on its ${status.daemon.source} source. What moves the pointer now is not your hands.`, fix: null, tone: 'warn', named: false });
    } else if (!status.daemon.device) {
      if (!named) out.push({ id: 'camera-missing', title: FAULT_WORDS['camera-missing'].title, detail: sentenceEnd(FAULT_WORDS['camera-missing'].missing), fix: FAULT_WORDS['camera-missing'].fix, tone: 'fault', named: false });
    } else if (status.daemon.device.usb === 'usb2') {
      out.push({ id: 'camera-usb2', title: 'CAMERA IS ON A USB 2 PORT', detail: 'Depth cannot reach 60 frames a second there.', fix: 'Plug the camera into a rear USB 3 port', tone: 'fault', named: false });
    }
  }
  if (!named && up && !status.injector) {
    out.push({ id: 'injector-down', title: 'THE INJECTOR IS NOT ANSWERING', detail: 'Nothing can be moved or clicked.', fix: 'Switch gesture control off and on', tone: 'fault', named: false });
  }
  return out;
}

// ── the panel's controls: what each may do now, and why not ──────────────────────────────────────

export interface GestureButtons {
  /** ARM: from PAUSED only. */
  arm: { enabled: boolean; why: string };
  /** PAUSE: whenever something could be driving. */
  pause: { enabled: boolean; why: string };
  /** RE-ARM: shown only while the emergency stop is latched. A hand on the control, nothing else. */
  rearm: { shown: boolean; why: string };
  check: { enabled: boolean; why: string };
}

export function gestureButtons(status: GestureOsStatus): GestureButtons {
  const phase = status.phase;
  const off = !status.enabled || phase === 'off';
  const armWhy: Record<GestureOsPhase, string> = {
    off: 'Switch gesture control on first',
    starting: 'Still starting',
    checking: 'The systems check is still running',
    paused: 'Give your hands the pointer. Also: "Jarvis, gesture mode"',
    armed: 'Already armed',
    stopped: 'The emergency stop is latched. Only RE-ARM clears it; the stop key does not',
    fault: 'It cannot arm until the fault is fixed'
  };
  // docs/13 S3: nothing arms without a working stop key. Main refuses too; the button says why first.
  const noStopKey = !off && gestureFaults(status).includes('no-stop-key');
  return {
    arm: {
      enabled: !off && phase === 'paused' && !noStopKey,
      why: off ? armWhy.off : noStopKey && phase === 'paused' ? `It cannot arm without a stop key. ${sentenceEnd(FAULT_WORDS['no-stop-key'].fix)}` : armWhy[phase]
    },
    pause: {
      enabled: !off && (phase === 'armed' || phase === 'starting' || phase === 'checking'),
      why: off ? 'Nothing is running' : phase === 'armed' ? 'Let go of everything and stop driving. Also: "Jarvis, hands off"' : phase === 'paused' ? 'Already paused' : phase === 'stopped' ? 'Stopped: nothing is being driven' : phase === 'fault' ? 'Nothing is being driven' : 'It starts paused; this keeps it so'
    },
    rearm: { shown: phase === 'stopped', why: 'Clear the emergency stop. It stays PAUSED. Move the mouse first: main takes this only within a second of your own hand moving the real mouse. Then a click here, or Enter with this focused. The stop key cannot, a sentence cannot, and a gesture cannot.' },
    check: {
      enabled: !off && phase !== 'starting' && phase !== 'checking',
      why: off ? 'The check runs when gesture control is switched on' : phase === 'starting' ? 'Still starting' : phase === 'checking' ? 'Already running' : 'Measure all ten lines again. Drives nothing. Also: "Jarvis, gesture check"'
    }
  };
}

/** What the switch says under itself. Switching on never arms: it lands on PAUSED. */
export const SWITCH_WORDS = {
  off: 'OFF. No camera is open, nothing is running, and no sentence can switch this on.',
  on: 'ON. Switching on runs the systems check and stops at PAUSED. It never arms itself.',
  toOn: 'Switch gesture control on: start the gesture daemon and the injector, run the systems check, stop at PAUSED',
  toOff: 'Switch gesture control off: let go of everything, close the camera, stop the daemon and the injector',
  handsOnly: 'This switch takes a click or a key press on it. Nothing else can move it.',
  /** In the panel while main waits for a hand: what was heard, what it is waiting for, and the other way to arm. */
  showHand: 'A sentence asked to arm, and a sentence arms nothing. Open your hand, close it, open it again, palm to the screen, and it arms. A click on ARM arms at once.',
  rearmHandsOnly: 'Move the mouse, then press RE-ARM: it takes a click on it, or Enter with it focused, within a second of your own hand moving the real mouse. Nothing else clears the stop: not the stop key, not a voice, not a gesture.',
  /** Main refused a re-arm and gave no sentence of its own: the one reason it has for that. */
  rearmNeedsMouse: 'Re-arming takes your hand on the real mouse. Move the mouse, then press RE-ARM.'
} as const;

// ── what JARVIS says ─────────────────────────────────────────────────────────────────────────────

/**
 * The three things a sentence may ask of gesture control. There is no fourth: no sentence switches
 * `gesture.os.enabled`, and no sentence re-arms after an emergency stop (docs/13 § Safety, S3 and S5).
 * The type is the guarantee: nothing downstream of the grammar can be handed a request it has no word for.
 *
 * And since the security review of 2026-11-29, `arm` asked by a SENTENCE does not arm. "Gesture
 * mode" from a loudspeaker or a video armed a paused system; so a sentence now only ASKS, and main
 * waits ten seconds for one hand to open, close and open again, palm to the screen (2026-11-30: a
 * motion, because a still palm can be a photograph or a hand at rest; gesture-os-show-hand.ts). The
 * hand arms it, not the voice. And asking is rationed: at most three asks a minute, after which a
 * sentence is refused for a minute. A click on ARM, which is a person's hand already, still arms at once.
 */
export type GestureVoiceRequest = 'arm' | 'pause' | 'check';

export const GESTURE_VOICE_REQUESTS: readonly GestureVoiceRequest[] = ['arm', 'pause', 'check'];

/** What he says, word for word. */
export const GESTURE_SAY = {
  /**
   * docs/13 S3: the emergency stop is never re-armed by voice. It names the BUTTON and nothing else:
   * the stop key only latches, so "use the key" would send the person to a key that does nothing.
   */
  noRearm: "I can't re-arm that. Use the RE-ARM button.",
  /** A sentence that tries to move the switch, either way, or to have it pressed for him. */
  noSwitch: 'The gesture switch is yours to press.',
  switchOff: 'Gesture control is switched off. The switch is in the GESTURE panel.',
  /** The running copy has no gesture bridge (an older build still open). */
  notInBuild: 'Gesture control is not in the copy of SkynetOS that is running. Restart it.',
  /**
   * A sentence asked to arm, and the wait for a hand has begun. Nothing is armed yet. Word for word
   * what main says for `code: 'show-hand'` (SAY_SHOW_HAND, services/gesture-os.ts): the motion itself.
   */
  showHand: 'Open your hand, close it, open it again.',
  /** The wait ended and no hand made the motion. Nothing armed. */
  noHand: "I didn't see your hand.",
  /**
   * The cap (main's `code: 'asked-too-often'`): a sentence has asked three times in a minute, and
   * main opens no fourth wait until a minute has passed. Nothing armed; the button still arms.
   */
  askedTooOften: "I've asked three times this minute. Use the ARM button.",
  /** The hand was shown: it armed. */
  armed: 'Gesture mode. Your hands have the pointer.'
} as const;

/**
 * How a window tells main WHO is asking to arm (`gestureOs:resume`, packages/shared/ipc.ts). Only
 * the literal `'hand'` arms at once: a person's own click on ARM, or their key press in the palette.
 * Anything else, nothing at all included, is a sentence, and opens the hand wait. So the mistake a
 * window can make by leaving it out is the safe one.
 */
export const ARM_BY_HAND = 'hand';

/**
 * LEAVING THE WORKBENCH (2026-12-05), said on the same request (`gestureOs:resume`) after the JARVIS
 * window has put its globe back. `OUT_BY_HAND`: a person's own press took it out (OUT clicked, Esc,
 * F11, each one the browser vouches for), and the desktop is armed if the hands went in armed or by ARM.
 * `OUT_BY_SENTENCE`: words did (or a click made by script), and the show-hand wait opens instead. Any
 * other value is a sentence asking to arm, as before: the safe mistake again.
 */
export const OUT_BY_HAND = 'workbench-out';
export const OUT_BY_SENTENCE = 'workbench-out-sentence';

/**
 * `gestureOs:pause` asked by a SENTENCE ("hands off", "pause gestures", "Jarvis, stop"), 2026-12-05:
 * it pauses exactly as a press does, and the status then says a sentence did it (`pausedBy` `voice`).
 * Nothing at all is his own press, as before.
 */
export const PAUSE_BY_SENTENCE = 'sentence';

/** How long main waits for a hand after a sentence (docs/13 § Voice; SHOW_HAND_WAIT_MS in main). For telling a timeout from a cancel. */
export const HAND_WAIT_MS = 10_000;

type VoiceCall = 'resume' | 'pause' | 'check';

interface VoiceStep {
  /** What to ask main for, or null when the sentence is the whole answer. */
  call: VoiceCall | null;
  /** Said when nothing is asked of main, and when main did it. */
  say: string;
  /** Said when main was asked and answered no without a sentence of its own. */
  failed?: string;
  /** Nothing is asked of main because it is already as asked: not a refusal. */
  already?: true;
}

/**
 * Every request in every phase: what is asked of main, and what he says. A `Record` of `Record`s, so
 * a phase added to the contract has no sentence until one is written here, and the typecheck says so.
 * `arm` from PAUSED calls the api's `resume`, which for a sentence is main's hand wait and not the
 * ARM button's arm (`GestureVoiceApi`): what he says then is the motion to make ("Open your hand,
 * close it, open it again."), because asking for it is all a sentence has done.
 */
export const VOICE_WORDS: Record<GestureVoiceRequest, Record<GestureOsPhase, VoiceStep>> = {
  arm: {
    off: { call: null, say: GESTURE_SAY.switchOff },
    starting: { call: null, say: 'Gesture control is still starting. It stops at paused; ask me again then.' },
    checking: { call: null, say: 'The systems check is still running. Ask me again when it has finished.' },
    paused: { call: 'resume', say: GESTURE_SAY.showHand, failed: 'It did not arm, and I was not told why. The GESTURE panel has the state.' },
    armed: { call: null, say: 'Gesture mode is already on.', already: true },
    stopped: { call: null, say: GESTURE_SAY.noRearm },
    fault: { call: null, say: 'It cannot arm.' }
  },
  pause: {
    off: { call: null, say: 'Gesture control is already off.', already: true },
    starting: { call: 'pause', say: 'It had not armed. It stays paused.', failed: 'It had not armed.' },
    checking: { call: 'pause', say: 'It had not armed. It stays paused.', failed: 'It had not armed.' },
    paused: { call: 'pause', say: 'Already paused.', failed: 'It was already paused.' },
    armed: { call: 'pause', say: 'Gestures paused.', failed: 'I could not pause it. Press the stop key.' },
    stopped: { call: null, say: 'It is stopped already. Nothing is being driven.', already: true },
    fault: { call: 'pause', say: 'Nothing was being driven.', failed: 'Nothing was being driven.' }
  },
  check: {
    off: { call: null, say: 'Gesture control is switched off, so nothing was checked. The check runs when you switch it on.' },
    starting: { call: null, say: 'Still starting. The check runs next, by itself.' },
    checking: { call: null, say: 'The check is already running.' },
    paused: { call: 'check', say: '', failed: 'The check did not run.' },
    armed: { call: 'check', say: '', failed: 'The check did not run.' },
    stopped: { call: 'check', say: '', failed: 'The check did not run.' },
    fault: { call: 'check', say: '', failed: 'The check did not run.' }
  }
};

/**
 * Said after a pause that was asked for in the switch's words ("turn off gestures"). The switch did
 * not move and the camera is still open: he says so, because "off" is what the person heard himself ask for.
 */
export const PAUSE_NOT_OFF = 'That is a pause, not the switch: the camera stays on until you switch it off in the GESTURE panel.';

/** Said when a sentence asks for the switch itself to go on. */
export const SWITCH_TAKES_A_HAND = 'I do not switch it on: that takes your hand.';

/** Said when "pause" arrives while he is waiting for a hand: the wait is over, and nothing armed. */
export const WAIT_CANCELLED = 'I have stopped waiting for your hand. It stays paused.';

export interface GestureVoiceOptions {
  /** The sentence used the switch's words. It still only pauses or asks to arm; the answer says the switch did not move. */
  switchWords?: boolean;
}

/**
 * What became of a sentence's request to arm.
 *
 *   show-hand  the wait has begun: nothing is armed, and he says "Open your hand, close it, open it again."
 *   armed      one hand opened, closed and opened again, and it armed
 *   timeout    ten seconds passed with no such motion: nothing armed, "I didn't see your hand."
 *   capped     the fourth ask in a minute: main opened no wait, and he says to use the ARM button
 */
export type ArmResult = 'show-hand' | 'armed' | 'timeout' | 'capped';

export const ARM_RESULT_SAY: Record<ArmResult, string> = {
  'show-hand': GESTURE_SAY.showHand,
  armed: GESTURE_SAY.armed,
  timeout: GESTURE_SAY.noHand,
  capped: GESTURE_SAY.askedTooOften
};

/** The spellings of main's result code this window reads, lower-cased with anything that is not a letter made a hyphen. */
const ARM_CODES: Record<string, ArmResult> = {
  'show-hand': 'show-hand', showhand: 'show-hand', 'show-me-your-hand': 'show-hand', waiting: 'show-hand', wait: 'show-hand',
  armed: 'armed',
  timeout: 'timeout', 'timed-out': 'timeout', 'no-hand': 'timeout', nohand: 'timeout',
  // Main's own spelling is `asked-too-often` (services/gesture-os.ts, `resume`); the rest are the ones it might have had.
  'asked-too-often': 'capped', askedtoooften: 'capped', 'too-often': 'capped', 'too-many': 'capped', capped: 'capped', 'rate-limited': 'capped'
};

/**
 * What main's answer to the voice request means. Read defensively, because the code is main's to
 * name: `code` (or `result`) on the reply when it is there, and otherwise what the status itself
 * shows (armed; the `show-hand` reason). Null when neither says: he then claims nothing. The cap
 * has a code and no state of its own, so without the code it is main's own sentence that is said
 * (`voiceOutcome` falls through to `reply.say`), never a guess.
 */
export function armResultOf(reply: GestureOsReply | null | undefined): ArmResult | null {
  const raw = reply as { code?: unknown; result?: unknown } | null | undefined;
  for (const value of [raw?.code, raw?.result]) {
    if (typeof value !== 'string') continue;
    const hit = ARM_CODES[value.toLowerCase().replace(/[^a-z]+/g, '-')] ?? ARM_CODES[value.toLowerCase().replace(/[^a-z]+/g, '')];
    if (hit) return hit;
  }
  const status = reply?.status;
  if (!status || reply?.ok !== true) return null;
  if (status.phase === 'armed') return 'armed';
  return status.indicator && isShowHand(status.indicator) ? 'show-hand' : null;
}

interface VoicePlanOptions extends GestureVoiceOptions {
  /** A person's own click or key press (the command palette): arm at once, as the ARM button does. NEVER set for a sentence. */
  byHand?: boolean;
}

/** What a request does given the status as it is: the call to make, or the sentence that is the whole answer. */
export function voicePlan(request: GestureVoiceRequest, status: GestureOsStatus, options: VoicePlanOptions = {}): { call: VoiceCall | null; say: string; already: boolean } {
  // The switch is the first question, whatever the phase beside it claims.
  const phase: GestureOsPhase = !status.enabled ? 'off' : status.phase in PHASE_WORDS ? status.phase : 'fault';
  const step = VOICE_WORDS[request][phase];
  if (request === 'arm' && phase === 'fault') return { call: null, say: `${step.say} ${sentenceEnd(faultSentence(status))}`, already: false };
  // Paused, and no stop key: main is not asked to arm. Nothing arms without one (docs/13 S3).
  if (request === 'arm' && phase === 'paused' && gestureFaults(status).includes('no-stop-key')) {
    return { call: null, say: `${VOICE_WORDS.arm.fault.say} ${faultLine('no-stop-key')}`, already: false };
  }
  // "Turn on gesture control", with the switch off: he does not, and says whose job it is.
  if (request === 'arm' && phase === 'off' && options.switchWords) return { call: null, say: `${step.say} ${SWITCH_TAKES_A_HAND}`, already: false };
  if (request === 'arm' && step.call === 'resume') {
    // A hand on the palette is a hand: at once. A sentence only asks, and main waits for a hand.
    if (options.byHand) return { call: 'resume', say: GESTURE_SAY.armed, already: false };
  }
  return { call: step.call, say: step.say, already: step.already === true };
}

/** What he says once main has answered. `byHand`: it was the palette's arm, the button's own, not a sentence's request. */
export function voiceOutcome(request: GestureVoiceRequest, before: GestureOsStatus, reply: GestureOsReply, options: GestureVoiceOptions & { byHand?: boolean } = {}): string {
  const phase: GestureOsPhase = !before.enabled ? 'off' : before.phase in PHASE_WORDS ? before.phase : 'fault';
  const step = VOICE_WORDS[request][phase];
  const said = text(reply?.say);
  if (request === 'arm') {
    // The code decides, whichever way `ok` points, and whoever asked: main turns even a click into
    // the hand wait when its own desktop helper may have made that click, and says so with the code.
    const result = armResultOf(reply);
    if (result) return ARM_RESULT_SAY[result];
    if (!reply || reply.ok !== true) return said || step.failed || step.say;
    // Main took the request and neither its code nor its status says what it is doing: claim nothing.
    return said || 'I have asked. The GESTURE panel shows what it is waiting for.';
  }
  if (!reply || reply.ok !== true) return said || step.failed || step.say;
  if (request === 'check') return checkSentence(reply.status?.check ?? null);
  // A pause while he was waiting for a hand ends the wait: that is what happened, so that is what he says.
  if (request === 'pause' && before.indicator && isShowHand(before.indicator)) return WAIT_CANCELLED;
  // Main did it and had something to add (a warning): his own line, then main's.
  const line = said ? `${step.say} ${sentenceEnd(said)}` : step.say;
  return request === 'pause' && options.switchWords ? `${line} ${PAUSE_NOT_OFF}` : line;
}

/**
 * The few things a SENTENCE may reach. No `setEnabled` and no `rearm`: whoever carries a spoken
 * request out is handed this and nothing wider, so it has no way to flip the switch or clear a stop.
 *
 * `resume` here is THE REQUEST TO ARM AS A SENTENCE MAKES IT: main's hand wait, which arms nothing
 * until an open hand is shown. It is not the ARM button's arm, and the two must never be confused:
 *   - in main it is the service's request for a sentence (services/gesture-os.ts, `gestureVoiceApi`);
 *   - in a window it is `gestureOs:resume` called with NOTHING, never with `ARM_BY_HAND`
 *     (test/gesture-panel.test.ts holds the windows to this).
 */
export interface GestureVoiceApi {
  status: () => GestureOsStatus | Promise<GestureOsStatus>;
  resume: () => GestureOsReply | Promise<GestureOsReply>;
  pause: () => GestureOsReply | Promise<GestureOsReply>;
  check: () => GestureOsReply | Promise<GestureOsReply>;
}

/**
 * What a person's own click or key press may reach from the board (the command palette's entries):
 * the same three requests, with `resume` the button's own (`gestureOs:resume` with `ARM_BY_HAND`),
 * at once. Never built for a sentence.
 */
export interface GestureHandApi {
  status: () => GestureOsStatus | Promise<GestureOsStatus>;
  resume: () => GestureOsReply | Promise<GestureOsReply>;
  pause: () => GestureOsReply | Promise<GestureOsReply>;
  check: () => GestureOsReply | Promise<GestureOsReply>;
}

export interface GestureVoiceResult {
  say: string;
  /** What was asked of main, if anything. */
  called: VoiceCall | null;
  /** True when main did it or took it, or it was already as asked ("already on"). False for every refusal, for a timeout and for the cap. */
  ok: boolean;
  /** For a request to arm: what became of it. `show-hand` is NOT armed, and neither is `capped`. */
  arm: ArmResult | null;
  /** The status after, when main answered with one. */
  status: GestureOsStatus | null;
}

async function carryOut(
  request: GestureVoiceRequest,
  status: () => GestureOsStatus | Promise<GestureOsStatus>,
  calls: Partial<Record<VoiceCall, (() => GestureOsReply | Promise<GestureOsReply>) | null>>,
  options: VoicePlanOptions
): Promise<GestureVoiceResult> {
  let before: GestureOsStatus;
  try {
    before = await status();
  } catch (err) {
    return { say: `Gesture control did not answer: ${(err as Error)?.message ?? String(err)}`, called: null, ok: false, arm: null, status: null };
  }
  const plan = voicePlan(request, before, options);
  const make = plan.call ? calls[plan.call] : null;
  if (!plan.call || !make) return { say: plan.say, called: null, ok: plan.call ? false : plan.already, arm: null, status: before };
  try {
    const reply = await make();
    const arm = request === 'arm' ? armResultOf(reply) : null;
    return {
      say: voiceOutcome(request, before, reply, options),
      called: plan.call,
      ok: arm === 'timeout' || arm === 'capped' ? false : reply?.ok === true || arm !== null,
      arm,
      status: reply?.status ?? null
    };
  } catch (err) {
    const why = (err as Error)?.message ?? String(err);
    return { say: request === 'pause' ? `I could not pause it: ${why}. Press the stop key.` : `That did not work: ${why}`, called: plan.call, ok: false, arm: null, status: null };
  }
}

/**
 * Carry one SPOKEN request out: read the status, decide, ask main, and say what happened. The same
 * function for the board window, the JARVIS window and main, so the three cannot answer differently.
 * A request to arm asks for the hand wait and nothing else. Never throws: a bridge that fails is a sentence.
 */
export function carryOutGestureVoice(request: GestureVoiceRequest, api: GestureVoiceApi, options: GestureVoiceOptions = {}): Promise<GestureVoiceResult> {
  return carryOut(request, api.status, { resume: api.resume, pause: api.pause, check: api.check }, { switchWords: options.switchWords === true });
}

/**
 * The same three requests from a person's own click or key press (the command palette). ARM is the
 * button's: at once, with no wait, because the hand is already there. Not for a sentence, ever.
 */
export function carryOutGestureByHand(request: GestureVoiceRequest, api: GestureHandApi): Promise<GestureVoiceResult> {
  return carryOut(request, api.status, { resume: api.resume, pause: api.pause, check: api.check }, { byHand: true });
}

/**
 * How a hand wait ended, judged from the status and the clock and never from a sentence: it armed;
 * or the ten seconds ran out and it is still paused (`timeout`, "I didn't see your hand."); or it
 * ended early some other way (a pause, the stop key, a fault), which is `cancelled`, and nothing is
 * said about a hand. Null while main is still waiting.
 */
export type HandWaitEnd = 'armed' | 'timeout' | 'cancelled';

export function handWaitOutcome(status: GestureOsStatus, waitedMs: number, waitMs = HAND_WAIT_MS): HandWaitEnd | null {
  if (status.phase === 'armed' || (status.indicator ? isDriving(status.indicator.state) : false)) return 'armed';
  if (isShowHand(status.indicator)) return null;
  // Main's own clock ends the wait; this one only has to tell "it ran out" from "something cut it short".
  return status.enabled && status.phase === 'paused' && waitedMs >= waitMs - 750 ? 'timeout' : 'cancelled';
}

export const HAND_WAIT_SAY: Record<HandWaitEnd, string> = {
  armed: GESTURE_SAY.armed,
  timeout: GESTURE_SAY.noHand,
  cancelled: ''
};

/**
 * What to say when a hand wait ends, or null while main is still waiting. A timeout has no reply
 * to carry a code: it arrives only as the sentence in the status main pushes ("I didn't see your
 * hand."), so when the wait ends UNARMED that sentence is what is said, as main wrote it. With no
 * sentence there, the clock decides (`handWaitOutcome`); a wait cut short with nothing said stays silent.
 */
export function handWaitLine(status: GestureOsStatus, waitedMs: number, waitMs = HAND_WAIT_MS): string | null {
  const outcome = handWaitOutcome(status, waitedMs, waitMs);
  if (outcome === null) return null;
  if (outcome === 'armed') return HAND_WAIT_SAY.armed;
  return text(status.say) || HAND_WAIT_SAY[outcome];
}

/**
 * "Hands off", "manual control off" and "Jarvis, stop" all mean stop: whatever else they do, they
 * pause gesture control when it is armed. Asks nothing of main when it is not armed, so it costs one
 * status read and says nothing.
 *
 *   idle    it was not armed: nothing asked, nothing to say
 *   paused  it was armed and main paused it
 *   failed  it was armed and the pause did not happen: THAT is said, with the stop key
 */
export type StopAlso = 'idle' | 'paused' | 'failed';

export const STOP_ALSO_SAY: Record<StopAlso, string> = {
  idle: '',
  paused: 'Gestures paused.',
  failed: 'I could not pause the gestures. Press the stop key.'
};

export async function pauseIfArmed(api: Pick<GestureVoiceApi, 'status' | 'pause'>): Promise<StopAlso> {
  let status: GestureOsStatus;
  try {
    status = await api.status();
  } catch {
    // No answer at all: nothing is known to be armed, and there is nobody to ask to pause.
    return 'idle';
  }
  const driving = status.indicator ? isDriving(status.indicator.state) : false;
  if (!(status.phase === 'armed' || driving)) return 'idle';
  try {
    const reply = await api.pause();
    return reply?.ok === true ? 'paused' : 'failed';
  } catch {
    return 'failed';
  }
}
