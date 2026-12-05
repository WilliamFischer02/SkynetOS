import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CheckLine } from '../packages/shared/hand-frame.js';
import type { IndicatorReason, IndicatorState, OsIndicator } from '../packages/shared/gesture-os.js';
import { GESTURE_OS_OFF, GESTURE_OS_TEARDOWN_FAULTS, type GestureOsFault, type GestureOsPhase, type GestureOsReply, type GestureOsStatus } from '../packages/shared/gesture-os-status.js';
import {
  APERTURE_FULL,
  CHECK_ORDER,
  CHECK_WORDS,
  ARM_RESULT_SAY,
  FAULT_WORDS,
  GESTURE_SAY,
  GESTURE_TONES,
  GESTURE_VOICE_REQUESTS,
  PAUSE_NOT_OFF,
  PHASE_WORDS,
  REASON_WORDS,
  STATE_WORDS,
  SHOW_HAND_REASON,
  STOP_ALSO_SAY,
  SWITCH_TAKES_A_HAND,
  SWITCH_WORDS,
  WAIT_CANCELLED,
  VOICE_WORDS,
  apertureRow,
  armResultOf,
  carryOutGestureByHand,
  carryOutGestureVoice,
  checkRows,
  checkSentence,
  checkSummary,
  dwellOf,
  faultLine,
  faultSentence,
  figure,
  gestureButtons,
  gestureFaults,
  gestureFigures,
  gestureProblems,
  gestureShown,
  gestureView,
  handHoldOf,
  handWaitLine,
  handWaitOutcome,
  indicatorWords,
  isShowHand,
  pauseIfArmed,
  pinchRows,
  pushTrace,
  ringEighths,
  ringOf,
  stopKeyOf,
  stopKeyWords,
  voiceOutcome,
  voicePlan,
  type GestureHandApi,
  type GestureVoiceApi
} from '../packages/shared/gesture-os-words.js';

/**
 * Gesture control in words (packages/shared/gesture-os-words.ts): what the GESTURE panel and the
 * indicator show, and what JARVIS says, for every state. No window is opened and no hand is seen:
 * this is the half of the screen that can be proved without one.
 *
 * The unions are read out of the CONTRACT FILES as text, as well as through the types, so a state,
 * a reason, a phase or a check line added upstream fails here at run time, with no typecheck needed.
 */

const ROOT = process.cwd();
const source = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

/** The string literals of `export type NAME = 'a' | 'b' | ...;`, comments and all. */
function unionOf(file: string, name: string): string[] {
  // Line comments go first: one of them holds a semicolon and an apostrophe, and is not part of the type.
  const code = source(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const match = new RegExp(`export type ${name} =([^;]+);`).exec(code);
  if (!match) throw new Error(`${name} not found in ${file}`);
  return [...match[1]!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!);
}

const PHASES = unionOf('packages/shared/gesture-os-status.ts', 'GestureOsPhase') as GestureOsPhase[];
const STATES = unionOf('packages/shared/gesture-os.ts', 'IndicatorState') as IndicatorState[];
const REASONS = unionOf('packages/shared/gesture-os.ts', 'IndicatorReason') as IndicatorReason[];
const CHECK_IDS = ((): CheckLine['id'][] => {
  const match = /export interface CheckLine \{[\s\S]*?\bid:([^;]+);/.exec(source('packages/shared/hand-frame.ts'));
  if (!match) throw new Error('CheckLine.id not found');
  return [...match[1]!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!) as CheckLine['id'][];
})();

const status = (over: Partial<GestureOsStatus> = {}): GestureOsStatus => ({ ...GESTURE_OS_OFF, ...over });
/** Switched on and healthy: the injector reporting, the stop key registered, the thresholds in force. */
const on = (phase: GestureOsPhase, indicator: OsIndicator | null = null, over: Partial<GestureOsStatus> = {}): GestureOsStatus =>
  status({ enabled: true, phase, indicator, injector: { held: { left: false, right: false, ctrl: false }, blocked: false }, stopKey: 'Control+Alt+Backspace', pinch: { on: 0.15, off: 0.25 }, ...over });
const FAULTS = unionOf('packages/shared/gesture-os-status.ts', 'GestureOsFault') as GestureOsFault[];

const pass = (id: CheckLine['id'], value = 'measured 1.0'): CheckLine => ({ n: CHECK_ORDER.indexOf(id) + 1, id, state: 'pass', value });
const ALL_PASS: CheckLine[] = CHECK_ORDER.map((id) => pass(id));
const FIXTURE = (JSON.parse(source('gesture-daemon/tests/fixtures/check.json')) as { lines: CheckLine[] }).lines;

describe('the contract was read', () => {
  it('finds every union it is about to walk', () => {
    expect(PHASES).toEqual(['off', 'starting', 'checking', 'paused', 'armed', 'stopped', 'fault']);
    // Floors, not counts: the contract grows (a twenty-first reason arrived the day this was written,
    // and failed the two tests below until it had words, which is what they are for).
    expect(STATES.length).toBeGreaterThanOrEqual(8);
    expect(REASONS.length).toBeGreaterThanOrEqual(21);
    expect(REASONS).toContain('keyboard');
    expect(REASONS).toContain('confirmation-open');
    expect(CHECK_IDS.length).toBe(10);
  });
});

describe('every state has words', () => {
  const wellFormed = (words: { label: string; short?: string; detail: string; tone: string }, what: string): void => {
    // Eleven letters fit the 320 px window at 22 px. A longer word brings a short form that does.
    expect(words.label, what).toMatch(/^[A-Z][A-Z ]{1,19}$/);
    expect(words.short ?? words.label, `${what}: ${words.label}`).toMatch(/^[A-Z][A-Z ]{1,10}$/);
    expect(words.detail.length, what).toBeGreaterThan(10);
    // It must fit the indicator's two rows in the smallest window: 40 letters a row at 320 px.
    expect(words.detail.length, `${what}: ${words.detail}`).toBeLessThanOrEqual(80);
    // Plain words, one line: no code, no line break, no full stop to trail off the box.
    expect(words.detail, what).not.toMatch(/[\n{}<>_]|\.$/);
    expect(GESTURE_TONES, what).toContain(words.tone);
  };

  it('every phase main can report', () => {
    expect(Object.keys(PHASE_WORDS).sort()).toEqual([...PHASES].sort());
    for (const phase of PHASES) wellFormed(PHASE_WORDS[phase], phase);
  });

  it('every state the machine can be in', () => {
    expect(Object.keys(STATE_WORDS).sort()).toEqual([...STATES].sort());
    for (const state of STATES) wellFormed(STATE_WORDS[state], state);
  });

  it('every reason the machine can give', () => {
    expect(Object.keys(REASON_WORDS).sort()).toEqual([...REASONS].sort());
    for (const reason of REASONS) {
      expect(REASON_WORDS[reason].detail.length, reason).toBeGreaterThan(10);
      expect(REASON_WORDS[reason].detail.length, `${reason}: ${REASON_WORDS[reason].detail}`).toBeLessThanOrEqual(80);
      expect(REASON_WORDS[reason].detail, reason).not.toMatch(/[\n{}<>_]|\.$/);
    }
  });

  it('every pair of state and reason, including ones the machine never makes', () => {
    let pairs = 0;
    for (const state of STATES) {
      for (const reason of [null, ...REASONS]) {
        const words = indicatorWords(state, reason);
        wellFormed(words, `${state}/${reason}`);
        expect(['driving', 'ready', 'none'], `${state}/${reason}`).toContain(words.drive);
        expect(words.lamp.length, `${state}/${reason}`).toBeGreaterThan(0);
        pairs++;
      }
    }
    expect(pairs).toBe(STATES.length * (REASONS.length + 1));
    expect(pairs).toBeGreaterThanOrEqual(8 * 22);
  });

  it('reads as the standard does', () => {
    expect(indicatorWords('present', 'keyboard')).toMatchObject({ label: 'HANDS SEEN', detail: 'over the keyboard, typing never clicks' });
    expect(indicatorWords('blocked', 'elevated-window')).toMatchObject({ label: 'BLOCKED', detail: 'this window runs as administrator; Windows ignores gestures here' });
    expect(indicatorWords('stopped', 'emergency-stop')).toMatchObject({ label: 'STOPPED', detail: 'move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot' });
    // The silence is the contract's own figure, not a number typed twice.
    expect(indicatorWords('paused', 'daemon-silent').detail).toContain('200 ms');
  });

  it('a reason can never say "cannot" of a hand that HAS the pointer', () => {
    for (const state of ['engaged', 'down', 'dragging'] as IndicatorState[]) {
      for (const reason of [null, ...REASONS]) expect(indicatorWords(state, reason).drive, `${state}/${reason}`).toBe('driving');
    }
    // Over a window that can show an agent's prompt the pointer still moves: amber stays, and the word says no press lands.
    expect(indicatorWords('engaged', 'agent-surface')).toMatchObject({ label: 'NOT HERE', drive: 'driving', lamp: 'bar', detail: "this window can show an agent's permission prompt; hands do not press here" });
    expect(gestureView(on('armed', { state: 'engaged', reason: 'agent-surface' }))).toMatchObject({ label: 'NOT HERE', short: 'NOT HERE', drive: 'driving' });
  });

  it('a reason no build of this file has heard of still gets its state\'s words, never a blank', () => {
    const words = indicatorWords('present', 'a-reason-from-the-future' as IndicatorReason);
    expect(words).toMatchObject({ label: 'HANDS SEEN', detail: STATE_WORDS.present.detail });
    expect(indicatorWords('a-state-from-the-future' as IndicatorState, null).label).toBe('PAUSED');
  });
});

describe('the indicator: can a hand in the air move the mouse right now?', () => {
  const DRIVING: IndicatorState[] = ['engaged', 'down', 'dragging'];

  it('says no while the switch is off, and is not on screen', () => {
    expect(gestureShown(GESTURE_OS_OFF)).toBe(false);
    expect(gestureShown(null)).toBe(false);
    expect(gestureView(GESTURE_OS_OFF)).toMatchObject({ label: 'OFF', drive: 'none', tone: 'quiet', lamp: 'empty' });
  });

  it('is on screen for every phase but off, once the switch is on', () => {
    for (const phase of PHASES) expect(gestureShown(status({ enabled: true, phase })), phase).toBe(true);
    // Something is running with the switch reading off: that is shown, not hidden.
    for (const phase of PHASES.filter((p) => p !== 'off')) expect(gestureShown(status({ enabled: false, phase })), phase).toBe(true);
  });

  it('is amber only when armed, and names what the hand is doing', () => {
    // The machine's "asleep" is never shown as that word: across a desk it would read as "safe".
    expect(gestureView(on('armed', { state: 'asleep', reason: null }))).toMatchObject({ label: 'ARMED', drive: 'ready', tone: 'warn', lamp: 'ring', detail: 'nobody at the desk; a hand offered to the camera takes the pointer' });
    expect(gestureView(on('armed', { state: 'present', reason: 'keyboard' }))).toMatchObject({ label: 'HANDS SEEN', drive: 'ready', detail: 'over the keyboard, typing never clicks' });
    expect(gestureView(on('armed', { state: 'engaged', reason: null }))).toMatchObject({ label: 'ENGAGED', drive: 'driving', lamp: 'core' });
    expect(gestureView(on('armed', { state: 'engaged', reason: 'closing' })).detail).toMatch(/pointer is frozen/);
    expect(gestureView(on('armed', { state: 'down', reason: null }))).toMatchObject({ label: 'PRESSED', drive: 'driving', tone: 'hot', lamp: 'press' });
    expect(gestureView(on('armed', { state: 'dragging', reason: null }))).toMatchObject({ label: 'DRAGGING', drive: 'driving', tone: 'hot' });
    // Armed and nothing judged yet: it CAN move, so it says so.
    expect(gestureView(on('armed', null))).toMatchObject({ label: 'ARMED', drive: 'ready', tone: 'warn' });
  });

  it('says it cannot when armed but nothing would land', () => {
    expect(gestureView(on('armed', { state: 'blocked', reason: 'elevated-window' }))).toMatchObject({ label: 'BLOCKED', drive: 'none', tone: 'bright', lamp: 'bar' });
    expect(gestureView(on('armed', { state: 'present', reason: 'no-injector' }))).toMatchObject({ label: 'HANDS SEEN', drive: 'none', tone: 'fault' });
    // S6, a gesture never approves: with a confirmation box open nothing moves anywhere, so it is not amber.
    expect(gestureView(on('armed', { state: 'present', reason: 'confirmation-open' }))).toMatchObject({ label: 'HANDS SEEN', drive: 'none', tone: 'bright', lamp: 'bar' });
    expect(gestureView(on('armed', { state: 'present', reason: 'confirmation-open' })).detail).toMatch(/a gesture never answers one/);
    // The machine paused or stopped itself before main's phase caught up: the machine's word stands.
    expect(gestureView(on('armed', { state: 'paused', reason: 'daemon-silent' }))).toMatchObject({ label: 'PAUSED', drive: 'none' });
    expect(gestureView(on('armed', { state: 'stopped', reason: 'emergency-stop' }))).toMatchObject({ label: 'STOPPED', drive: 'none', tone: 'fault' });
  });

  it('"gesture mode" was said: it reads OPEN CLOSE OPEN (the motion, never "hold still"), is not amber, and the ring fills only by measured progress', () => {
    const waiting = on('paused', { state: 'paused', reason: 'show-hand' });
    expect(SHOW_HAND_REASON).toBe('show-hand');
    expect(REASONS).toContain(SHOW_HAND_REASON);
    expect(isShowHand(waiting.indicator)).toBe(true);
    expect(isShowHand({ state: 'paused', reason: 'user' } as OsIndicator)).toBe(false);
    expect(gestureView(waiting)).toMatchObject({
      key: 'paused/paused/show-hand', label: 'OPEN CLOSE OPEN', short: 'OPEN TWICE', drive: 'none', tone: 'bright', lamp: 'palm',
      detail: 'open your hand, close it, open it again; then your hands have the pointer'
    });
    // 2026-11-30: a still palm no longer arms. Every string of this state is the motion, and none says to hold a hand up or still.
    const shown = gestureView(waiting);
    for (const words of [shown.label, shown.short, shown.detail, shown.sentence, SWITCH_WORDS.showHand, GESTURE_SAY.showHand]) {
      expect(words, words).not.toMatch(/\bstill\b|\bhold\b|\bheld\b|show me|hand up/i);
    }
    for (const words of [shown.label, shown.detail, shown.sentence, SWITCH_WORDS.showHand, GESTURE_SAY.showHand]) {
      expect(words, words).toMatch(/open\b.*\bclose\b.*\bopen/i);
    }
    // Whatever state the machine files the wait under, with the phase paused it is the wait.
    expect(gestureView(on('paused', { state: 'present', reason: 'show-hand' }))).toMatchObject({ label: 'OPEN CLOSE OPEN', drive: 'none' });
    // Something missing comes first: no hand can be seen without a camera.
    expect(gestureView(on('paused', { state: 'paused', reason: 'show-hand' }, { fault: 'camera-missing' })).label).toBe('PAUSED');
    // The motion's progress: read from the status when main carries it, by either name, and nothing otherwise.
    expect(handHoldOf(null)).toBeNull();
    expect(handHoldOf({ aperture: null, apertureRate: null, separation: null })).toBeNull();
    expect(handHoldOf({ aperture: null, apertureRate: null, separation: null, showHand: 0.5 } as never)).toBe(0.5);
    expect(handHoldOf({ aperture: null, apertureRate: null, separation: null, hold: 2 } as never)).toBe(1);
    expect(ringOf(waiting)).toBeNull();
    expect(ringOf({ ...waiting, progress: { aperture: null, apertureRate: null, separation: null, showHand: 0.75 } as never })).toBe(0.75);
    // Outside the wait the ring is the right-click dwell and nothing else.
    const armed = on('armed', { state: 'present', reason: 'settling' }, { progress: { aperture: 0.3, apertureRate: 0, separation: null, dwell: 0.25, showHand: 0.9 } as never });
    expect(ringOf(armed)).toBe(0.25);
  });

  it('says why it is paused, and that a stop needs a hand', () => {
    expect(gestureView(on('paused', { state: 'paused', reason: 'startup' })).detail).toBe('it always starts paused; say gesture mode or press ARM');
    expect(gestureView(on('paused', { state: 'paused', reason: 'user' })).detail).toMatch(/^you paused it/);
    expect(gestureView(on('paused', null))).toMatchObject({ label: 'PAUSED', drive: 'none', lamp: 'pause' });
    expect(gestureView(on('stopped', { state: 'stopped', reason: 'emergency-stop' }))).toMatchObject({
      label: 'STOPPED', drive: 'none', tone: 'fault', lamp: 'cross', detail: 'move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot'
    });
    expect(gestureView(on('starting'))).toMatchObject({ label: 'STARTING', drive: 'none' });
    expect(gestureView(on('checking'))).toMatchObject({ label: 'CHECKING', drive: 'none' });
  });

  it('a fault carries main\'s sentence, else the failed line, else what is plainly missing', () => {
    // No code from main (an older main): its sentence stands in.
    expect(gestureView(on('fault', null, { say: 'Run: npm run gesture:install' }))).toMatchObject({ key: 'fault/unnamed', label: 'FAULT', drive: 'none', tone: 'fault', detail: 'Run: npm run gesture:install' });
    const failed: CheckLine[] = [{ n: 2, id: 'camera-link', state: 'fail', value: 'no Orbbec camera opened', say: 'Camera not found' }];
    expect(faultSentence(on('fault', null, { check: failed }))).toBe('Camera link: Camera not found');
    expect(faultSentence(on('fault', null, { daemon: null }))).toMatch(/^The gesture daemon is not running\. .*npm run gesture:install/);
  });

  it('NEVER shows safe while a hand has the pointer, whatever the phase beside it claims', () => {
    for (const phase of PHASES) {
      for (const enabled of [true, false]) {
        for (const state of DRIVING) {
          const s = status({ enabled, phase, indicator: { state, reason: null } });
          expect(gestureShown(s), `${phase}/${enabled}/${state}`).toBe(true);
          expect(gestureView(s).drive, `${phase}/${enabled}/${state}`).toBe('driving');
        }
      }
    }
  });

  it('never shows amber for a phase that is not armed, unless a hand really has the pointer', () => {
    for (const phase of PHASES) {
      for (const state of STATES) {
        for (const reason of [null, ...REASONS]) {
          const view = gestureView(on(phase, { state, reason }));
          if (view.drive !== 'none') expect(phase === 'armed' || DRIVING.includes(state), `${phase}/${state}/${reason}`).toBe(true);
          // And every one of them has something to read.
          expect(view.label.length, view.key).toBeGreaterThan(1);
          expect(view.detail.length, view.key).toBeGreaterThan(5);
          expect(view.sentence).toContain(view.label);
        }
      }
      expect(gestureView(on(phase, null)).label.length).toBeGreaterThan(1);
    }
  });

  it('shows what the injector says is held, and says when it is not saying', () => {
    const held = gestureView(on('armed', { state: 'dragging', reason: null }, { injector: { held: { left: true, right: false, ctrl: true }, blocked: false } })).held;
    expect(held.map((c) => [c.label, c.held])).toEqual([['L', true], ['R', false], ['CTRL', true]]);
    const silent = gestureView(on('armed', { state: 'present', reason: 'no-injector' }, { injector: null })).held;
    expect(silent.map((c) => c.held)).toEqual([null, null, null]);
    expect(silent[0]!.title).toMatch(/not reporting/);
  });

  it('survives a status that is not what the contract says', () => {
    const odd = { ...GESTURE_OS_OFF, enabled: true, phase: 'a-phase-from-the-future' } as unknown as GestureOsStatus;
    expect(gestureView(odd)).toMatchObject({ label: 'FAULT', drive: 'none' });
  });
});

describe('the stop key only latches: nothing but RE-ARM clears it', () => {
  const stopped = on('stopped', { state: 'stopped', reason: 'emergency-stop' });
  /** Every word this file has for the stopped state, and for the key itself. */
  const words = (): string[] => {
    const view = gestureView(stopped);
    const buttons = gestureButtons(stopped);
    const figures = gestureFigures(stopped);
    return [
      PHASE_WORDS.stopped.label, PHASE_WORDS.stopped.detail, STATE_WORDS.stopped.detail, REASON_WORDS['emergency-stop'].detail,
      view.label, view.detail, view.sentence,
      buttons.arm.why, buttons.pause.why, buttons.check.why, buttons.rearm.why,
      ...figures.map((f) => `${f.label} ${f.value} ${f.title}`),
      ...Object.values(SWITCH_WORDS),
      ...GESTURE_VOICE_REQUESTS.flatMap((r) => [VOICE_WORDS[r].stopped.say, VOICE_WORDS[r].stopped.failed ?? '']),
      GESTURE_SAY.noRearm, voicePlan('arm', stopped).say, voicePlan('pause', stopped).say
    ];
  };
  // Any wording that sends a person to a key to clear, lift, re-arm or undo the stop.
  const FALSE = [
    /press(?:ing)? (?:it|the (?:stop )?key|[A-Z][A-Z +]+) again(?!\s+(?:does|clears) nothing)(?! does)/i,
    /\bkey again\b(?! does)/i,
    /\b(?:use|try|press|hit|tap) the (?:stop )?key\b(?! only| does| cannot)/i,
    /\bkey (?:clears|re-?arms|lifts|resets|undoes|will clear|will re-?arm)\b/i,
    /\bagain to (?:clear|re-?arm|lift|reset|resume)\b/i,
    /\bkey or (?:the )?(?:button|RE-ARM)\b/i,
    /\b(?:button|RE-ARM) or (?:the )?(?:stop )?key\b/i
  ];

  it('no word for the stopped state suggests the key clears it', () => {
    const all = words().filter(Boolean);
    expect(all.length).toBeGreaterThan(20);
    for (const line of all) for (const pattern of FALSE) expect(line, `${pattern}`).not.toMatch(pattern);
  });

  it('the detector does catch the sentences that were false', () => {
    for (const was of [
      'press the key again or click RE-ARM; a voice or a gesture cannot',
      'The emergency stop. It lets go of everything and latches. Press it again, or click RE-ARM, to clear it.',
      'The emergency stop is latched: press the key again, or click RE-ARM',
      'Press CTRL + ALT + BACKSPACE again, or click RE-ARM.',
      "I can't re-arm that. Use the key or the button."
    ]) expect(FALSE.some((pattern) => pattern.test(was)), was).toBe(true);
  });

  it('says what does clear it, and that the key does not', () => {
    expect(gestureView(stopped).detail).toBe('move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot');
    expect(gestureButtons(stopped).rearm.why).toMatch(/The stop key cannot, a sentence cannot, and a gesture cannot/);
    // Main takes a re-arm only within a second of a hand's own movement of the real mouse: the control says so.
    expect(gestureButtons(stopped).rearm.why).toMatch(/Move the mouse first/);
    expect(SWITCH_WORDS.rearmHandsOnly).toMatch(/^Move the mouse, then press RE-ARM/);
    expect(SWITCH_WORDS.rearmNeedsMouse).toBe('Re-arming takes your hand on the real mouse. Move the mouse, then press RE-ARM.');
    expect(gestureButtons(stopped).arm.why).toBe('The emergency stop is latched. Only RE-ARM clears it; the stop key does not');
    expect(gestureFigures(stopped).find((f) => f.id === 'stop-key')!.title).toMatch(/LATCHES\. Pressing it again does nothing: only RE-ARM/);
    expect(SWITCH_WORDS.rearmHandsOnly).toMatch(/Nothing else clears the stop: not the stop key/);
    expect(GESTURE_SAY.noRearm).toBe("I can't re-arm that. Use the RE-ARM button.");
  });
});

describe('the ring and the trace move only by a measured number', () => {
  it('the ring fills in whole eighths, and not at all without a dwell', () => {
    expect(dwellOf(null)).toBeNull();
    // The machine leaves `dwell` ABSENT when the hand is not dwelling: nothing to draw, so nothing is drawn.
    expect(dwellOf({ aperture: 0.2, apertureRate: -1, separation: null })).toBeNull();
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: 0 })).toBeNull();
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: 0.01 })).toBe(0.01);
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: 1 })).toBe(1);
    // Past the end, or not a number at all: never more than full, never a guess.
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: 3 })).toBe(1);
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: Number.NaN })).toBeNull();
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: -0.5 })).toBeNull();
    expect(dwellOf({ aperture: 0.2, apertureRate: 0, separation: null, dwell: '0.5' as unknown as number })).toBeNull();
    expect(ringEighths(null)).toBe(0);
    expect(ringEighths(0)).toBe(0);
    expect(ringEighths(0.12)).toBe(0);
    expect(ringEighths(0.125)).toBe(1);
    expect(ringEighths(0.5)).toBe(4);
    expect(ringEighths(0.99)).toBe(7);
    expect(ringEighths(1)).toBe(8);
    expect(ringEighths(7)).toBe(8);
    expect(ringEighths(Number.NaN)).toBe(0);
    expect(dwellOf({ aperture: null, apertureRate: null, separation: null, dwell: 0.5 })).toBe(0.5);
    expect(ringEighths(dwellOf({ aperture: null, apertureRate: null, separation: null, dwell: 0.5 }))).toBe(4);
    // The field is in the contract, by this name: were it renamed, the ring would go dark here first.
    expect(source('packages/shared/gesture-os.ts')).toMatch(/export interface OsProgress \{[^}]*\bdwell\?: number;/);
  });

  it('the trace puts an open hand at the top, fingers together at the bottom, and a gap where nothing was measured', () => {
    expect(apertureRow(0, 17)).toBe(0);
    expect(apertureRow(APERTURE_FULL, 17)).toBe(16);
    expect(apertureRow(2, 17)).toBe(16);
    expect(apertureRow(-1, 17)).toBe(0);
    expect(apertureRow(null, 17)).toBeNull();
    expect(apertureRow(Number.NaN, 17)).toBeNull();
    expect(apertureRow(0.15, 18)).toBe(6);
    expect(apertureRow(0.25, 18)).toBe(10);
    expect(pushTrace([1, 2, 3], 4, 3)).toEqual([2, 3, 4]);
    expect(pushTrace([], null, 3)).toEqual([null]);
  });

  it('the two threshold lines are the thresholds in force, and are not drawn from anything else', () => {
    // The machine's defaults, as main would report them: contact on row 5 of 17, release on row 9.
    expect(pinchRows({ on: 0.15, off: 0.25 }, 17)).toEqual({ on: 5, off: 9 });
    // A reading exactly at a threshold lands on that threshold's row.
    expect(apertureRow(0.15, 17)).toBe(5);
    expect(apertureRow(0.25, 17)).toBe(9);
    // A calibration moves them, and the lines with them.
    expect(pinchRows({ on: 0.1, off: 0.3 }, 17)).toEqual({ on: 3, off: 11 });
    // No thresholds, no lines: never a default.
    expect(pinchRows(null, 17)).toBeNull();
    expect(pinchRows(undefined, 17)).toBeNull();
    // Out of order, not numbers, off the scale, or too close to tell apart: a line in the wrong place is worse than none.
    for (const bad of [{ on: 0.25, off: 0.15 }, { on: 0.2, off: 0.2 }, { on: 0, off: 0.25 }, { on: -1, off: 0.2 }, { on: Number.NaN, off: 0.25 }, { on: 0.15, off: Infinity }, { on: 0.15, off: 0.9 }, { on: 0.15, off: 0.155 }, { on: '0.15', off: '0.25' }]) {
      expect(pinchRows(bad as { on: number; off: number }, 17), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('the systems check: ten lines, each a measurement', () => {
  it('has words for every line in the contract, in the brief\'s order', () => {
    expect([...CHECK_ORDER]).toEqual(CHECK_IDS);
    expect(Object.keys(CHECK_WORDS).sort()).toEqual([...CHECK_IDS].sort());
    for (const id of CHECK_IDS) {
      expect(CHECK_WORDS[id].title).toMatch(/^[A-Z ?]{4,15}$/);
      expect(CHECK_WORDS[id].what.length).toBeGreaterThan(10);
      expect(CHECK_WORDS[id].fix.length).toBeGreaterThan(10);
    }
  });

  it('is always ten rows, whatever arrives', () => {
    for (const phase of PHASES) {
      for (const lines of [null, [], ALL_PASS, FIXTURE, FIXTURE.slice(0, 3), [null, 7, { id: 'nonsense' }] as unknown as CheckLine[]]) {
        const rows = checkRows(lines, phase);
        expect(rows.map((r) => r.id)).toEqual([...CHECK_ORDER]);
        expect(rows.map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        for (const row of rows) expect(row.value.length, `${phase}/${row.id}`).toBeGreaterThan(0);
      }
    }
  });

  it('NEVER shows a tick without a figure', () => {
    const blank: CheckLine[] = CHECK_ORDER.map((id, i) => ({ n: i + 1, id, state: 'pass', value: i % 2 ? '' : '   ' }));
    const rows = checkRows(blank, 'paused');
    for (const row of rows) {
      expect(row.mark, row.id).not.toBe('tick');
      expect(row.state, row.id).toBe('unproven');
      expect(row.tone, row.id).not.toBe('ok');
    }
    expect(checkSummary(rows)).toMatchObject({ pass: 0, unproven: 10, allTen: false });
    expect(checkSentence(blank)).not.toBe('All ten pass.');
    // And the general law, over every input this file builds: a tick always has its figure beside it.
    for (const lines of [ALL_PASS, FIXTURE, blank, [...ALL_PASS.slice(0, 5), { n: 6, id: 'model', state: 'pass' } as unknown as CheckLine]]) {
      for (const row of checkRows(lines, 'paused')) if (row.mark === 'tick') expect(row.value.trim().length).toBeGreaterThan(0);
    }
  });

  it('reads the daemon\'s own fixture: the figure as reported, and the instruction on the failing line', () => {
    const rows = checkRows(FIXTURE, 'paused');
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId['sidecar']).toMatchObject({ state: 'pass', mark: 'tick', tone: 'ok', value: 'gesture-daemon 0.1.0, HandFrame v1, Python 3.12.16' });
    expect(byId['camera-streams']).toMatchObject({ state: 'fail', mark: 'cross', tone: 'fault', value: '55.1 fps depth of 60, 59.9 fps colour of 60, over 1.00 s' });
    expect(byId['camera-streams']!.instruction).toMatch(/^Depth is short/);
    expect(byId['depth-quality']).toMatchObject({ state: 'skip', mark: 'dash', tone: 'quiet' });
    // Lines SkynetOS answers (9 and 10) are not in the daemon's fixture: they wait, they are not invented.
    expect(byId['input-path']).toMatchObject({ state: 'pending', mark: 'dots', value: 'not measured' });
  });

  it('gives a failing line an instruction in words even when it brought none', () => {
    const rows = checkRows([{ n: 2, id: 'camera-link', state: 'fail', value: 'no Orbbec camera opened' }, { n: 1, id: 'sidecar', state: 'fail', value: '' }], 'fault');
    expect(rows[1]).toMatchObject({ state: 'fail', value: 'no Orbbec camera opened' });
    expect(rows[1]!.instruction).toMatch(/^Camera not found/);
    expect(rows[0]!.instruction).toMatch(/run: npm run gesture:install$/);
    expect(rows[0]!.value).toBe('failed, no figure given');
  });

  it('treats an answer nobody can read as a failure, the first of a repeated line as the line, and ignores its claimed number', () => {
    const rows = checkRows([
      { n: 99, id: 'model', state: 'maybe' as CheckLine['state'], value: 'who knows' },
      { n: 1, id: 'model', state: 'pass', value: 'second answer' }
    ], 'paused');
    expect(rows[5]).toMatchObject({ n: 6, id: 'model', state: 'fail', value: 'who knows' });
  });

  it('says what a row that has not been measured is waiting on', () => {
    expect(checkRows(null, 'checking')[0]!.value).toBe('measuring');
    expect(checkRows(null, 'starting')[0]!.value).toBe('waiting for the daemon');
    expect(checkRows(null, 'off')[0]!.value).toBe('not run: the switch is off');
    expect(checkSummary(checkRows(null, 'paused')).line).toBe('NO CHECK HAS RUN');
    expect(checkSummary(checkRows(FIXTURE.slice(0, 2), 'checking')).line).toBe('2 OF 10 PASS · 8 NOT MEASURED');
  });

  it('JARVIS says "All ten pass." for ten passes with figures, and for nothing else', () => {
    expect(checkSentence(ALL_PASS)).toBe('All ten pass.');
    expect(checkSentence(ALL_PASS.slice(0, 9))).toBe('Nine pass. One did not report: calibration.');
    expect(checkSentence(null)).toMatch(/came back empty/);
    expect(checkSentence([])).toMatch(/came back empty/);
    const watchless = ALL_PASS.map((line): CheckLine => (line.id === 'watch-link' || line.id === 'watch-clock' ? { ...line, state: 'skip', value: 'no watch is streaming' } : line));
    expect(checkSentence(watchless)).toBe('Eight pass. Two skipped: watch link and watch clock.');
  });

  it('JARVIS reads the failing line', () => {
    const one = ALL_PASS.map((line): CheckLine => (line.id === 'camera-link' ? { ...line, state: 'fail', value: 'no Orbbec camera opened', say: 'Camera not found' } : line));
    expect(checkSentence(one)).toBe('One line fails. Line 2, camera link: Camera not found.');
    const two = one.map((line): CheckLine => (line.id === 'model' ? { ...line, state: 'fail', value: 'weights missing' } : line));
    expect(checkSentence(two)).toBe('Two lines fail. The first is line 2, camera link: Camera not found.');
    expect(checkSentence(FIXTURE)).toMatch(/^One line fails\. Line 3, camera streams: Depth is short/);
  });
});

describe('the live figures: as measured, or said to be missing', () => {
  const daemon: NonNullable<GestureOsStatus['daemon']> = {
    source: 'orbbec',
    device: { name: 'Orbbec Gemini 335', serial: 'CP0000', firmware: '1.4.60', usb: 'usb3' },
    model: { name: 'mediapipe-hand-landmarker', runtime: 'gpu', warm_ms: 41.7 },
    fps: 59.84,
    dropped: 0,
    pipelineMsP95: 2.61
  };
  const value = (s: GestureOsStatus, id: string): string => gestureFigures(s).find((f) => f.id === id)!.value;
  const tone = (s: GestureOsStatus, id: string): string => gestureFigures(s).find((f) => f.id === id)!.tone;

  it('prints every figure the status carries', () => {
    const s = on('armed', null, { daemon, decideMs: { p50: 0.4, p95: 1.2 }, watch: { rateHz: 99.9, delayMs: 15.8, battery: 72 } });
    expect(gestureFigures(s).map((f) => f.id)).toEqual(['camera', 'frames', 'model', 'decide', 'watch', 'input', 'stop-key']);
    expect(value(s, 'camera')).toBe('Orbbec Gemini 335 · USB 3 · FW 1.4.60');
    expect(value(s, 'frames')).toBe('59.8 FPS · 0 DROPPED · 2.6 MS P95');
    expect(value(s, 'model')).toBe('mediapipe-hand-landmarker ON THE GPU · WARM 41.7 MS');
    expect(value(s, 'decide')).toBe('0.4 / 1.2 MS P50 / P95 IN MAIN');
    expect(value(s, 'watch')).toBe('99.9 HZ · 16 MS BEHIND · BATTERY 72%');
    expect(value(s, 'input')).toBe('READY');
  });

  it('says CAMERA ONLY with no watch, CPU when it is the CPU, and names a budget that is blown', () => {
    const s = on('armed', null, { daemon: { ...daemon, model: { ...daemon.model!, runtime: 'cpu' } }, decideMs: { p50: 2, p95: 6.5 }, watch: null });
    expect(value(s, 'watch')).toBe('CAMERA ONLY');
    expect(value(s, 'model')).toContain('ON THE CPU');
    expect(value(s, 'decide')).toBe('2.0 / 6.5 MS P50 / P95 IN MAIN · OVER 4 MS');
    expect(tone(s, 'decide')).toBe('warn');
    expect(value(on('armed', null, { daemon, watch: { rateHz: 100, delayMs: 5, battery: null } }), 'watch')).toContain('BATTERY NOT REPORTED');
  });

  it('never lets a source that is not the camera look like one', () => {
    const s = on('armed', null, { daemon: { ...daemon, source: 'synthetic', device: null } });
    expect(value(s, 'camera')).toBe('NONE: SYNTHETIC SOURCE, NOT YOUR HANDS');
    expect(gestureProblems(s).map((p) => p.id)).toContain('not-a-camera');
  });

  it('shows what is missing as missing', () => {
    expect(value(on('fault', null, { daemon: null }), 'camera')).toBe('THE DAEMON IS NOT RUNNING');
    expect(value(GESTURE_OS_OFF, 'camera')).toBe('NOT OPEN');
    expect(value(on('paused', null, { daemon: { ...daemon, device: null } }), 'camera')).toBe('NOT FOUND');
    expect(tone(on('paused', null, { daemon: { ...daemon, device: { ...daemon.device!, usb: 'usb2' } } }), 'camera')).toBe('fault');
    expect(value(on('paused', null, { injector: null }), 'input')).toBe('THE INJECTOR IS NOT ANSWERING');
    expect(value(on('paused', null), 'decide')).toBe('NOT MEASURED YET');
  });

  it('prints "?" for a number that is not one, never a guess', () => {
    expect(figure(Number.NaN)).toBe('?');
    expect(figure(Infinity)).toBe('?');
    expect(figure('60' as unknown)).toBe('?');
    expect(figure(59.84)).toBe('59.8');
    const s = on('armed', null, { daemon: { ...daemon, fps: Number.NaN, dropped: undefined as unknown as number } });
    expect(value(s, 'frames')).toBe('? FPS · ? DROPPED · 2.6 MS P95');
  });

  it('names the stop key in words, as registered', () => {
    expect(stopKeyWords('CommandOrControl+Alt+Escape')).toBe('CTRL + ALT + ESC');
    expect(stopKeyWords('Control+Alt+Backspace')).toBe('CTRL + ALT + BACKSPACE');
    expect(stopKeyWords('Ctrl+Shift+F12')).toBe('CTRL + SHIFT + F12');
    expect(stopKeyWords('Pause')).toBe('PAUSE');
    expect(stopKeyWords('')).toBeNull();
    expect(stopKeyWords(undefined)).toBeNull();
    expect(stopKeyWords(null)).toBeNull();
    expect(stopKeyWords(42)).toBeNull();
    expect(stopKeyOf(on('paused'))).toBe('CTRL + ALT + BACKSPACE');
    expect(value(on('paused'), 'stop-key')).toBe('CTRL + ALT + BACKSPACE · WORKS IN ANY WINDOW');
    expect(tone(on('paused'), 'stop-key')).toBe('bright');
    expect(value(on('paused', null, { stopKey: 'Control+Alt+Escape' }), 'stop-key')).toBe('CTRL + ALT + ESC · WORKS IN ANY WINDOW');
  });

  it('a stop key Windows refused reads as a FAULT, in every phase the switch is on, and never as "not reported"', () => {
    for (const phase of PHASES.filter((p) => p !== 'off')) {
      const refused = on(phase, null, { stopKey: null });
      expect(stopKeyOf(refused), phase).toBeNull();
      expect(value(refused, 'stop-key'), phase).toBe('NONE: WINDOWS REFUSED IT · NOTHING ARMS');
      expect(tone(refused, 'stop-key'), phase).toBe('fault');
      expect(value(refused, 'stop-key'), phase).not.toMatch(/NOT REPORTED/);
      // A fault whether or not main gave it the code.
      expect(gestureFaults(refused), phase).toContain('no-stop-key');
      expect(gestureProblems(refused).map((x) => x.id), phase).toContain('no-stop-key');
    }
    // No default is ever printed in its place.
    for (const f of gestureFigures(on('paused', null, { stopKey: null }))) expect(f.value).not.toMatch(/BACKSPACE|CTRL/);
  });

  it('with the switch off no stop key is registered, and that is not a fault', () => {
    expect(GESTURE_OS_OFF.stopKey).toBeNull();
    expect(gestureFaults(GESTURE_OS_OFF)).toEqual([]);
    expect(value(GESTURE_OS_OFF, 'stop-key')).toBe('REGISTERED WHEN SWITCHED ON');
    expect(tone(GESTURE_OS_OFF, 'stop-key')).toBe('quiet');
    expect(gestureFaults(status({ enabled: false, phase: 'paused', stopKey: null }))).toEqual([]);
  });

  it('a fault main met by taking everything down: the stop key and injector it let go are not two more faults (2026-12-05)', () => {
    // Two faults are met with everything else still up; every other one, main meets by tearing down.
    const torn = GESTURE_OS_TEARDOWN_FAULTS as readonly string[];
    expect(torn.every((f) => (FAULTS as string[]).includes(f))).toBe(true);
    expect(FAULTS.filter((f) => !torn.includes(f)).sort()).toEqual(['camera-missing', 'daemon-lost']);
    // What main published on William's machine when the daemon never said ready: the key unregistered
    // and the injector closed by the teardown. Read as refused and silent, they were two false faults.
    for (const fault of FAULTS.filter((f) => torn.includes(f) && f !== 'no-stop-key')) {
      const s = on('fault', null, { fault, daemon: null, injector: null, stopKey: null });
      expect(gestureFaults(s), fault).toEqual([fault]);
      expect(gestureProblems(s).map((x) => x.id), fault).toEqual([fault]);
      expect(value(s, 'stop-key'), fault).toBe('LET GO WITH THE FAULT');
      expect(tone(s, 'stop-key'), fault).toBe('quiet');
      expect(value(s, 'input'), fault).toBe('NOT RUNNING');
      expect(tone(s, 'input'), fault).toBe('quiet');
      expect(gestureView(s).detail, fault).toBe(FAULT_WORDS[fault].brief);
    }
    // The stop key's own fault still reads as refused.
    const refused = on('fault', null, { fault: 'no-stop-key', daemon: null, injector: null, stopKey: null });
    expect(gestureFaults(refused)).toEqual(['no-stop-key']);
    expect(value(refused, 'stop-key')).toBe('NONE: WINDOWS REFUSED IT · NOTHING ARMS');
    expect(tone(refused, 'stop-key')).toBe('fault');
    // In a fault met with everything up, a missing key IS refused and a missing report IS a silence.
    for (const fault of FAULTS.filter((f) => !torn.includes(f))) {
      const s = on('fault', null, { fault, injector: null, stopKey: null });
      expect(gestureFaults(s), fault).toEqual([fault, 'no-stop-key']);
      expect(value(s, 'stop-key'), fault).toBe('NONE: WINDOWS REFUSED IT · NOTHING ARMS');
      expect(value(s, 'input'), fault).toBe('THE INJECTOR IS NOT ANSWERING');
    }
  });
});

describe('every fault main can name has its own state', () => {
  it('reads the fault codes out of the contract, and has words for every one', () => {
    expect(FAULTS.length).toBeGreaterThanOrEqual(7);
    expect(Object.keys(FAULT_WORDS).sort()).toEqual([...FAULTS].sort());
    for (const fault of FAULTS) {
      const words = FAULT_WORDS[fault];
      expect(words.title, fault).toMatch(/^[A-Z][A-Z ]{3,21}$/);
      // What is missing: a sentence without its stop. The one thing to do: an instruction, exact enough to carry out.
      expect(words.missing, fault).toMatch(/^[A-Z].{20,90}[^.]$/);
      expect(words.fix, fault).toMatch(/^[A-Z].{10,100}[^.]$/);
      expect(words.fix, fault).toMatch(/^(Run|Plug|Switch|Start|Another program)/);
      // Both, in the indicator's two rows of the smallest window.
      expect(words.brief.length, `${fault}: ${words.brief}`).toBeLessThanOrEqual(80);
      expect(words.brief.length, fault).toBeGreaterThan(30);
      expect(words.brief, fault).not.toMatch(/[\n{}<>]|\.$/);
      expect(faultLine(fault)).toBe(`${words.missing}. ${words.fix}.`);
    }
    // No two faults read the same, large or small.
    expect(new Set(FAULTS.map((f) => FAULT_WORDS[f].title)).size).toBe(FAULTS.length);
    expect(new Set(FAULTS.map((f) => FAULT_WORDS[f].brief)).size).toBe(FAULTS.length);
  });

  it('says the one thing to do, as it is to be done', () => {
    expect(FAULT_WORDS['not-installed'].fix).toBe('Run: npm run gesture:install');
    expect(FAULT_WORDS['camera-missing'].fix).toBe('Plug the camera into a rear USB 3 port');
    expect(FAULT_WORDS['no-stop-key'].fix).toBe('Another program has the chord: choose another stop key in settings (gesture.os.stopKey)');
    expect(FAULT_WORDS['not-starting'].fix).toBe('Run: npm run gesture:install -- --check');
    // Every command it names exists in package.json.
    const scripts = (JSON.parse(source('package.json')) as { scripts: Record<string, string> }).scripts;
    for (const fault of FAULTS) {
      for (const match of FAULT_WORDS[fault].fix.matchAll(/npm run ([a-z:]+)/g)) expect(scripts[match[1]!], `${fault}: npm run ${match[1]}`).toBeDefined();
    }
  });

  it('shows each fault in the indicator, in the panel\'s list and in what JARVIS says', () => {
    for (const fault of FAULTS) {
      const s = on('fault', null, { fault });
      expect(gestureFaults(s)).toEqual([fault]);
      expect(gestureView(s)).toMatchObject({ key: `fault/${fault}`, label: 'FAULT', drive: 'none', tone: 'fault', lamp: 'bang', detail: FAULT_WORDS[fault].brief });
      const named = gestureProblems(s).filter((x) => x.named);
      expect(named).toEqual([{ id: fault, title: FAULT_WORDS[fault].title, detail: `${FAULT_WORDS[fault].missing}.`, fix: FAULT_WORDS[fault].fix, tone: 'fault', named: true }]);
      expect(faultSentence(s)).toBe(faultLine(fault));
      expect(voicePlan('arm', s)).toMatchObject({ call: null, say: `It cannot arm. ${faultLine(fault)}` });
      // Main's own sentence, when it has one, is what he says; the indicator keeps the line that fits.
      const said = on('fault', null, { fault, say: 'The particulars, from main.' });
      expect(faultSentence(said)).toBe('The particulars, from main.');
      expect(gestureView(said).detail).toBe(FAULT_WORDS[fault].brief);
    }
  });

  it('a fault main named is not guessed at as well', () => {
    const ids = (s: GestureOsStatus): string[] => gestureProblems(s).map((x) => x.id);
    // Not installed: no daemon, no injector report. One state, one thing to do.
    expect(ids(on('fault', null, { fault: 'not-installed', daemon: null, injector: null }))).toEqual(['not-installed']);
    expect(ids(on('fault', null, { fault: 'injector-failed', injector: null }))).toEqual(['injector-failed']);
    const daemon = { source: 'orbbec' as const, device: null, model: null, fps: 0, dropped: 0, pipelineMsP95: 0 };
    expect(ids(on('paused', null, { fault: 'camera-missing', daemon }))).toEqual(['camera-missing']);
    // Elevated is true whatever else is, and comes first; a refused stop key is a second fault, not a replacement.
    expect(ids(on('fault', null, { fault: 'daemon-lost', daemon: null, elevated: true, stopKey: null }))).toEqual(['elevated', 'daemon-lost', 'no-stop-key']);
    // A code nobody has heard of is not a fault this file can draw: it falls back to what the status shows.
    expect(gestureFaults(on('fault', null, { fault: 'a-fault-from-the-future' as GestureOsFault }))).toEqual([]);
    expect(ids(on('fault', null, { fault: 'a-fault-from-the-future' as GestureOsFault, daemon: null }))).toEqual(['daemon-down']);
  });

  it('paused with something missing says what is missing, not "press ARM"', () => {
    const view = gestureView(on('paused', { state: 'paused', reason: 'startup' }, { fault: 'camera-missing' }));
    expect(view).toMatchObject({ key: 'paused/camera-missing', label: 'PAUSED', tone: 'fault', lamp: 'bang', drive: 'none', detail: 'the camera is not on the USB bus; plug it into a rear USB 3 port' });
    expect(gestureView(on('paused', { state: 'paused', reason: 'startup' }, { stopKey: null }))).toMatchObject({ label: 'PAUSED', tone: 'fault', detail: FAULT_WORDS['no-stop-key'].brief });
    // A latched stop is still a stop.
    expect(gestureView(on('paused', { state: 'stopped', reason: 'emergency-stop' }, { fault: 'camera-missing' })).label).toBe('STOPPED');
    // And a hand that has the pointer is still shown as having it.
    expect(gestureView(on('paused', { state: 'dragging', reason: null }, { fault: 'camera-missing' })).drive).toBe('driving');
  });

  it('nothing arms without a stop key: the button is dead, and JARVIS does not ask main', async () => {
    const refused = on('paused', { state: 'paused', reason: 'startup' }, { stopKey: null });
    expect(gestureButtons(refused).arm).toEqual({ enabled: false, why: 'It cannot arm without a stop key. Another program has the chord: choose another stop key in settings (gesture.os.stopKey).' });
    expect(gestureButtons(on('paused')).arm.enabled).toBe(true);
    const calls: string[] = [];
    const reply = (name: string) => (): GestureOsReply => { calls.push(name); return { ok: true, status: refused, say: null }; };
    const api: GestureVoiceApi = { status: () => refused, resume: reply('resume'), pause: reply('pause'), check: reply('check') };
    const result = await carryOutGestureVoice('arm', api);
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ called: null, ok: false, say: `It cannot arm. ${faultLine('no-stop-key')}` });
    // Pausing and checking are still allowed: both are safe without one.
    expect((await carryOutGestureVoice('pause', api)).called).toBe('pause');
    expect((await carryOutGestureVoice('check', api)).called).toBe('check');
  });
});

describe('what is wrong, as designed states', () => {
  const ids = (s: GestureOsStatus): string[] => gestureProblems(s).map((p) => p.id);
  const device = { name: 'Orbbec Gemini 335', serial: 'x', firmware: '1.4.60', usb: 'usb3' as const };
  const daemon = { source: 'orbbec' as const, device, model: null, fps: 60, dropped: 0, pipelineMsP95: 2 };

  it('finds nothing wrong with the switch off, or while it is still starting', () => {
    expect(ids(GESTURE_OS_OFF)).toEqual([]);
    expect(ids(on('starting', null, { injector: null }))).toEqual([]);
  });

  it('names the daemon, the camera and the injector when each is missing', () => {
    expect(ids(on('fault', null, { daemon: null }))).toEqual(['daemon-down']);
    expect(gestureProblems(on('fault', null, { daemon: null }))[0]).toMatchObject({ named: false, tone: 'fault' });
    expect(gestureProblems(on('fault', null, { daemon: null }))[0]!.fix).toContain('npm run gesture:install');
    expect(gestureProblems(on('paused', null, { daemon: { ...daemon, device: null } }))[0]!.fix).toBe('Plug the camera into a rear USB 3 port');
    expect(ids(on('paused', null, { daemon: { ...daemon, device: null } }))).toEqual(['camera-missing']);
    expect(ids(on('paused', null, { daemon: { ...daemon, device: { ...device, usb: 'usb2' } } }))).toEqual(['camera-usb2']);
    expect(ids(on('paused', null, { daemon, injector: null }))).toEqual(['injector-down']);
    expect(ids(on('armed', null, { daemon }))).toEqual([]);
  });

  it('puts the elevated warning first whenever main reports it', () => {
    expect(ids(status({ elevated: true }))).toEqual(['elevated']);
    expect(ids(on('fault', null, { daemon: null, elevated: true }))[0]).toBe('elevated');
    expect(gestureProblems(status({ elevated: true }))[0]).toMatchObject({ title: 'SKYNETOS IS RUNNING AS ADMINISTRATOR', tone: 'fault' });
  });
});

describe('the controls: what each may do now', () => {
  it('ARM is live from PAUSED only, and every other phase says why not', () => {
    for (const phase of PHASES) {
      const b = gestureButtons(on(phase));
      expect(b.arm.enabled, phase).toBe(phase === 'paused');
      expect(b.arm.why.length, phase).toBeGreaterThan(5);
      expect(b.pause.why.length, phase).toBeGreaterThan(5);
      expect(b.check.why.length, phase).toBeGreaterThan(5);
    }
    expect(gestureButtons(on('stopped')).arm.why).toMatch(/RE-ARM/);
  });

  it('RE-ARM exists only while the emergency stop is latched', () => {
    for (const phase of PHASES) expect(gestureButtons(on(phase)).rearm.shown, phase).toBe(phase === 'stopped');
    expect(gestureButtons(on('stopped')).rearm.why).toMatch(/a sentence cannot, and a gesture cannot/);
  });

  it('with the switch off nothing but the switch is live', () => {
    for (const phase of PHASES) {
      const b = gestureButtons(status({ enabled: false, phase }));
      expect([b.arm.enabled, b.pause.enabled, b.check.enabled], phase).toEqual([false, false, false]);
    }
  });
});

describe('what JARVIS says', () => {
  /** A bridge that records what was asked of it. Nothing but the four names exists on it. */
  function fake(before: GestureOsStatus, answer: Partial<GestureOsReply> = {}): { api: GestureVoiceApi; calls: string[] } {
    const calls: string[] = [];
    const reply = (name: string) => (): GestureOsReply => {
      calls.push(name);
      return { ok: true, status: before, say: null, ...answer };
    };
    // `resume` is the request AS A SENTENCE MAKES IT: main answers that the wait has begun, and arms nothing.
    const asked = (): GestureOsReply => {
      calls.push('resume');
      // Refused: main's sentence, and no code.
      if (answer.ok === false) return { ok: false, status: before, say: null, ...answer };
      const waiting: GestureOsStatus = { ...before, indicator: { state: 'paused', reason: 'show-hand' } };
      return { ok: true, status: waiting, say: 'Open your hand, close it, open it again.', code: 'show-hand', ...answer } as GestureOsReply;
    };
    return { calls, api: { status: () => before, resume: asked, pause: reply('pause'), check: reply('check') } };
  }

  it('has a sentence for every request in every phase', () => {
    expect(Object.keys(VOICE_WORDS).sort()).toEqual([...GESTURE_VOICE_REQUESTS].sort());
    for (const request of GESTURE_VOICE_REQUESTS) {
      expect(Object.keys(VOICE_WORDS[request]).sort(), request).toEqual([...PHASES].sort());
      for (const phase of PHASES) {
        const step = VOICE_WORDS[request][phase];
        // Either he has the whole answer, or main is asked and he knows what to say if it refuses.
        if (step.call === null) expect(step.say.length, `${request}/${phase}`).toBeGreaterThan(10);
        else expect((step.failed ?? step.say).length, `${request}/${phase}`).toBeGreaterThan(5);
        // What he says before main is asked is the table's line; a fault adds what the fault is.
        const said = voicePlan(request, on(phase)).say;
        if (request === 'arm' && phase === 'fault') expect(said.startsWith(`${step.say} `) && said.length > step.say.length + 10).toBe(true);
        else expect(said).toBe(step.say);
      }
    }
  });

  it('with the switch off he says so and asks main for NOTHING, whatever the phase claims', async () => {
    for (const request of GESTURE_VOICE_REQUESTS) {
      for (const phase of PHASES) {
        const { api, calls } = fake(status({ enabled: false, phase }));
        const result = await carryOutGestureVoice(request, api);
        expect(calls, `${request}/${phase}`).toEqual([]);
        expect(result.called).toBeNull();
        expect(result.say).toMatch(/switched off|already off/);
      }
    }
    expect((await carryOutGestureVoice('arm', fake(GESTURE_OS_OFF).api)).say).toBe('Gesture control is switched off. The switch is in the GESTURE panel.');
    expect((await carryOutGestureVoice('arm', fake(GESTURE_OS_OFF).api)).ok).toBe(false);
  });

  it('a sentence that tries to switch it on gets the same refusal, and whose job it is', async () => {
    const { api, calls } = fake(GESTURE_OS_OFF);
    const result = await carryOutGestureVoice('arm', api, { switchWords: true });
    expect(calls).toEqual([]);
    expect(result.say).toBe(`${GESTURE_SAY.switchOff} ${SWITCH_TAKES_A_HAND}`);
  });

  it('CANNOT flip the switch or re-arm: whoever carries a sentence out is never handed either', async () => {
    // Anything touched on the bridge beyond the four names fails the test, in every phase.
    for (const request of GESTURE_VOICE_REQUESTS) {
      for (const phase of PHASES) {
        for (const enabled of [true, false]) {
          const touched: string[] = [];
          const { api } = fake(status({ enabled, phase }));
          const guarded = new Proxy(api, { get: (target, key) => { touched.push(String(key)); return (target as unknown as Record<string, unknown>)[String(key)]; } });
          await carryOutGestureVoice(request, guarded, { switchWords: true });
          for (const key of touched) expect(['status', 'resume', 'pause', 'check'], `${request}/${phase} touched ${key}`).toContain(key);
        }
      }
    }
    // And the vocabulary itself has three words.
    expect([...GESTURE_VOICE_REQUESTS]).toEqual(['arm', 'pause', 'check']);
  });

  it('"gesture mode" ASKS, from PAUSED and only from PAUSED: he says the motion to make, and nothing is armed', async () => {
    for (const phase of PHASES) {
      const { api, calls } = fake(on(phase));
      const result = await carryOutGestureVoice('arm', api);
      expect(calls, phase).toEqual(phase === 'paused' ? ['resume'] : []);
      if (phase === 'paused') {
        expect(result).toMatchObject({ say: 'Open your hand, close it, open it again.', ok: true, called: 'resume', arm: 'show-hand' });
        // Asked is not armed: the status he hands back is still paused.
        expect(result.status?.phase).toBe('paused');
        expect(result.say).not.toMatch(/have the pointer/);
      }
    }
    expect((await carryOutGestureVoice('arm', fake(on('armed')).api))).toMatchObject({ say: 'Gesture mode is already on.', ok: true });
    expect((await carryOutGestureVoice('arm', fake(on('starting')).api)).say).toMatch(/still starting/);
    expect((await carryOutGestureVoice('arm', fake(on('fault', null, { say: 'Camera not found' })).api)).say).toBe('It cannot arm. Camera not found.');
  });

  it('the emergency stop is never re-armed by voice', async () => {
    const { api, calls } = fake(on('stopped', { state: 'stopped', reason: 'emergency-stop' }));
    const result = await carryOutGestureVoice('arm', api);
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ say: "I can't re-arm that. Use the RE-ARM button.", ok: false, called: null });
  });

  it('reads what became of the request from main\'s code, or from the status, and claims nothing else', async () => {
    const paused = on('paused', { state: 'paused', reason: 'startup' });
    const waiting: GestureOsStatus = { ...paused, indicator: { state: 'paused', reason: 'show-hand' } };
    const reply = (over: Record<string, unknown>): GestureOsReply => ({ ok: true, status: paused, say: null, ...over }) as GestureOsReply;
    // The code, as main spells it and however it might.
    expect(armResultOf(reply({ code: 'show-hand' }))).toBe('show-hand');
    expect(armResultOf(reply({ code: 'showHand' }))).toBe('show-hand');
    expect(armResultOf(reply({ code: 'armed', status: on('armed') }))).toBe('armed');
    expect(armResultOf(reply({ ok: false, code: 'timeout' }))).toBe('timeout');
    expect(armResultOf(reply({ ok: false, code: 'no-hand' }))).toBe('timeout');
    // No code: the status says it.
    expect(armResultOf(reply({ status: waiting }))).toBe('show-hand');
    expect(armResultOf(reply({ status: on('armed') }))).toBe('armed');
    // Neither says: null, and he does not say a hand has anything.
    expect(armResultOf(reply({}))).toBeNull();
    expect(armResultOf(reply({ ok: false, status: on('armed') }))).toBeNull();
    expect(armResultOf(null)).toBeNull();
    expect(armResultOf(reply({ ok: false, code: 'asked-too-often' }))).toBe('capped');
    expect(ARM_RESULT_SAY).toEqual({
      'show-hand': 'Open your hand, close it, open it again.',
      armed: 'Gesture mode. Your hands have the pointer.',
      timeout: "I didn't see your hand.",
      capped: "I've asked three times this minute. Use the ARM button."
    });

    const said = async (over: Record<string, unknown>): Promise<{ say: string; ok: boolean; arm: string | null }> => {
      const api: GestureVoiceApi = { status: () => paused, resume: () => reply(over), pause: () => reply({}), check: () => reply({}) };
      return carryOutGestureVoice('arm', api);
    };
    expect(await said({ code: 'show-hand', status: waiting })).toMatchObject({ say: 'Open your hand, close it, open it again.', ok: true, arm: 'show-hand' });
    expect(await said({ ok: false, code: 'timeout' })).toMatchObject({ say: "I didn't see your hand.", ok: false, arm: 'timeout' });
    expect(await said({ code: 'armed', status: on('armed') })).toMatchObject({ say: 'Gesture mode. Your hands have the pointer.', ok: true, arm: 'armed' });
    // Taken, with no code and nothing in the status: he says he asked, and not that anything armed.
    const vague = await said({});
    expect(vague.arm).toBeNull();
    expect(vague.say).not.toMatch(/have the pointer|Show me|Open your hand/);
  });

  it('the fourth ask in a minute is refused: he says to use the ARM button, and claims no wait and no arm', async () => {
    const paused = on('paused', { state: 'paused', reason: 'startup' });
    // Word for word what main answers (services/gesture-os.ts, `resume`): refused, with its code and its own sentence.
    const mains = 'I have been asked to arm by voice three times in a minute. I will not arm by voice for the next minute: press ARM yourself.';
    const capped = (over: Record<string, unknown>): GestureVoiceApi => ({
      status: () => paused,
      resume: () => ({ ok: false, status: { ...paused, say: mains }, say: mains, ...over }) as GestureOsReply,
      pause: () => ({ ok: true, status: paused, say: null }),
      check: () => ({ ok: true, status: paused, say: null })
    });
    const result = await carryOutGestureVoice('arm', capped({ code: 'asked-too-often' }));
    expect(result).toMatchObject({ say: "I've asked three times this minute. Use the ARM button.", ok: false, called: 'resume', arm: 'capped' });
    expect(GESTURE_SAY.askedTooOften).toBe(result.say);
    expect(result.say).toMatch(/three times/);
    expect(result.say).toMatch(/ARM button/);
    expect(result.say).not.toMatch(/have the pointer|Open your hand/);
    // Nothing was armed and no wait is open: the status he hands back is still plainly paused.
    expect(result.status?.phase).toBe('paused');
    expect(isShowHand(result.status?.indicator)).toBe(false);
    // The code is main's to spell. Without one there is no state to read the cap from, so main's own sentence is said, never a guess.
    expect(await carryOutGestureVoice('arm', capped({}))).toMatchObject({ say: mains, ok: false, arm: null });
    // And it is never mistaken for the wait having begun, whichever way `ok` points.
    expect(armResultOf({ ok: true, status: paused, say: mains, code: 'asked-too-often' } as GestureOsReply)).toBe('capped');
    expect((await carryOutGestureVoice('arm', capped({ ok: true, code: 'asked-too-often' }))).ok).toBe(false);
  });

  it("the words here are main's own: the same sentence for the wait, the same codes, the same timeout line", () => {
    const main = source('src/main/services/gesture-os.ts');
    // What main says when the wait begins is what he says, word for word.
    expect(main).toContain(`export const SAY_SHOW_HAND = '${GESTURE_SAY.showHand}';`);
    expect(GESTURE_SAY.showHand).toBe('Open your hand, close it, open it again.');
    // The timeout line is unchanged, here and there.
    expect(main).toContain(`export const SAY_NO_HAND = "${GESTURE_SAY.noHand}";`);
    expect(GESTURE_SAY.noHand).toBe("I didn't see your hand.");
    // The two codes this side maps are the two main sends, as it spells them.
    expect(main).toContain("code: 'show-hand'");
    expect(main).toContain("code: 'asked-too-often'");
    // Three asks a minute is main's number; the sentence that names it must not outlive a change to it.
    expect(main).toMatch(/export const SHOW_HAND_MAX_ASKS = 3;/);
    expect(main).toMatch(/export const SHOW_HAND_ASK_WINDOW_MS = 60_000;/);
  });

  it('a hand on the palette arms at once, and a sentence can never be given that road', async () => {
    const paused = on('paused');
    const calls: string[] = [];
    const hand: GestureHandApi = {
      status: () => paused,
      resume: () => { calls.push('resume by hand'); return { ok: true, status: on('armed'), say: null }; },
      pause: () => ({ ok: true, status: paused, say: null }),
      check: () => ({ ok: true, status: paused, say: null })
    };
    expect(await carryOutGestureByHand('arm', hand)).toMatchObject({ say: 'Gesture mode. Your hands have the pointer.', ok: true, called: 'resume', arm: 'armed' });
    expect(calls).toEqual(['resume by hand']);
    // Main may still turn a click into the wait (its own desktop helper clicked a moment ago): then that is what he says.
    const wait: GestureHandApi = { ...hand, resume: () => ({ ok: true, status: { ...paused, indicator: { state: 'paused', reason: 'show-hand' } }, say: 'Open your hand, close it, open it again.', code: 'show-hand' }) as GestureOsReply };
    expect(await carryOutGestureByHand('arm', wait)).toMatchObject({ say: 'Open your hand, close it, open it again.', arm: 'show-hand' });
    // By hand, the switch being off is still off, and a stop is still a stop.
    expect((await carryOutGestureByHand('arm', { ...hand, status: () => GESTURE_OS_OFF })).say).toMatch(/switched off/);
    expect((await carryOutGestureByHand('arm', { ...hand, status: () => on('stopped') })).say).toBe(GESTURE_SAY.noRearm);
  });

  it('how the wait ended is judged from the status and the clock, never from a sentence', () => {
    const waiting = on('paused', { state: 'paused', reason: 'show-hand' });
    const paused = on('paused', { state: 'paused', reason: 'startup' });
    expect(handWaitOutcome(waiting, 3000)).toBeNull();
    expect(handWaitOutcome(on('armed', { state: 'present', reason: 'settling' }), 2400)).toBe('armed');
    // Ten seconds and still paused: nobody showed a hand.
    expect(handWaitOutcome(paused, 10_050)).toBe('timeout');
    expect(handWaitOutcome({ ...paused, say: null }, 9_400)).toBe('timeout');
    // Ended early, and not armed: a pause, the stop key, a fault. Nothing is said about a hand.
    expect(handWaitOutcome(paused, 3000)).toBe('cancelled');
    expect(handWaitOutcome(on('stopped', { state: 'stopped', reason: 'emergency-stop' }), 10_050)).toBe('cancelled');
    expect(handWaitOutcome(on('fault', null, { fault: 'daemon-lost' }), 10_050)).toBe('cancelled');
    expect(handWaitOutcome(GESTURE_OS_OFF, 10_050)).toBe('cancelled');
  });

  it('a timeout is main\'s pushed sentence: that is what is said when the wait ends unarmed', () => {
    const waiting = on('paused', { state: 'paused', reason: 'show-hand' });
    const paused = on('paused', { state: 'paused', reason: 'startup' });
    expect(handWaitLine(waiting, 4000)).toBeNull();
    expect(handWaitLine({ ...paused, say: "I didn't see your hand." }, 10_020)).toBe("I didn't see your hand.");
    // The hand was shown: armed, whatever sentence is lying about.
    expect(handWaitLine({ ...on('armed', { state: 'present', reason: 'settling' }), say: 'old news' }, 1500)).toBe('Gesture mode. Your hands have the pointer.');
    // Shown, and it could not arm: main says why, and that is what he says.
    expect(handWaitLine({ ...paused, say: 'Input path: the injector is not loaded.' }, 1500)).toBe('Input path: the injector is not loaded.');
    // No sentence from main: the clock tells a timeout from a wait cut short, and a cut-short wait is silent.
    expect(handWaitLine(paused, 10_020)).toBe("I didn't see your hand.");
    expect(handWaitLine(paused, 2000)).toBe('');
  });

  it('"pause gestures" while he is waiting for a hand ends the wait, and he says so', async () => {
    const waiting = on('paused', { state: 'paused', reason: 'show-hand' });
    const { api, calls } = fake(waiting);
    expect(await carryOutGestureVoice('pause', api)).toMatchObject({ say: WAIT_CANCELLED, ok: true, called: 'pause' });
    expect(calls).toEqual(['pause']);
    expect(WAIT_CANCELLED).toMatch(/stopped waiting for your hand/);
  });

  it('says main\'s own sentence when main refuses, and never claims it armed', async () => {
    const { api } = fake(on('paused'), { ok: false, say: 'The gesture daemon is not answering.' });
    expect(await carryOutGestureVoice('arm', api)).toMatchObject({ say: 'The gesture daemon is not answering.', ok: false });
    const silent = fake(on('paused'), { ok: false, say: null });
    expect((await carryOutGestureVoice('arm', silent.api)).say).toMatch(/^It did not arm/);
  });

  it('"hands off" pauses, and a pause that fails says to use the stop key', async () => {
    expect(await carryOutGestureVoice('pause', fake(on('armed')).api)).toMatchObject({ say: 'Gestures paused.', ok: true, called: 'pause' });
    expect((await carryOutGestureVoice('pause', fake(on('paused')).api)).say).toBe('Already paused.');
    expect((await carryOutGestureVoice('pause', fake(on('stopped')).api))).toMatchObject({ say: 'It is stopped already. Nothing is being driven.', called: null });
    expect((await carryOutGestureVoice('pause', fake(on('armed'), { ok: false, say: null }).api)).say).toBe('I could not pause it. Press the stop key.');
    const broken: GestureVoiceApi = { status: () => on('armed'), resume: () => { throw new Error('x'); }, check: () => { throw new Error('x'); }, pause: () => { throw new Error('the bridge is gone'); } };
    expect((await carryOutGestureVoice('pause', broken)).say).toBe('I could not pause it: the bridge is gone. Press the stop key.');
  });

  it('"turn off gestures" is a pause, and he says the switch did not move', async () => {
    const result = await carryOutGestureVoice('pause', fake(on('armed')).api, { switchWords: true });
    expect(result.say).toBe(`Gestures paused. ${PAUSE_NOT_OFF}`);
    expect(PAUSE_NOT_OFF).toMatch(/camera stays on/);
    // With the switch really off there is nothing to explain.
    expect((await carryOutGestureVoice('pause', fake(GESTURE_OS_OFF).api, { switchWords: true })).say).toBe('Gesture control is already off.');
  });

  it('"gesture check" runs the check and reads the result', async () => {
    const good = fake(on('paused'), { status: on('paused', null, { check: ALL_PASS }) });
    expect(await carryOutGestureVoice('check', good.api)).toMatchObject({ say: 'All ten pass.', called: 'check', ok: true });
    const bad = fake(on('armed'), { status: on('armed', null, { check: FIXTURE }) });
    expect((await carryOutGestureVoice('check', bad.api)).say).toMatch(/^One line fails\. Line 3, camera streams:/);
    expect((await carryOutGestureVoice('check', fake(on('checking')).api))).toMatchObject({ say: 'The check is already running.', called: null });
    expect((await carryOutGestureVoice('check', fake(on('paused'), { ok: false, say: null }).api)).say).toBe('The check did not run.');
    expect(voiceOutcome('check', on('paused'), { ok: true, status: on('paused'), say: null })).toMatch(/came back empty/);
  });

  it('a bridge that does not answer is a sentence, never a throw', async () => {
    const dead: GestureVoiceApi = { status: () => { throw new Error('no handler'); }, resume: () => { throw new Error('x'); }, pause: () => { throw new Error('x'); }, check: () => { throw new Error('x'); } };
    expect(await carryOutGestureVoice('arm', dead)).toMatchObject({ say: 'Gesture control did not answer: no handler', ok: false });
  });
});

describe('every sentence that means stop also pauses armed hands', () => {
  const api = (before: GestureOsStatus, ok = true): { api: Pick<GestureVoiceApi, 'status' | 'pause'>; calls: string[] } => {
    const calls: string[] = [];
    return { calls, api: { status: () => before, pause: () => { calls.push('pause'); return { ok, status: before, say: null }; } } };
  };
  const on2 = (phase: GestureOsPhase, indicator: OsIndicator | null = null): GestureOsStatus => status({ enabled: true, phase, indicator });

  it('asks nothing when nothing is armed, and says nothing', async () => {
    for (const phase of PHASES.filter((p) => p !== 'armed')) {
      const a = api(on2(phase));
      expect(await pauseIfArmed(a.api), phase).toBe('idle');
      expect(a.calls).toEqual([]);
    }
    expect(STOP_ALSO_SAY.idle).toBe('');
  });

  it('pauses when armed, or when a hand has the pointer whatever the phase says', async () => {
    const armed = api(on2('armed'));
    expect(await pauseIfArmed(armed.api)).toBe('paused');
    expect(armed.calls).toEqual(['pause']);
    const contradictory = api(on2('paused', { state: 'dragging', reason: null }));
    expect(await pauseIfArmed(contradictory.api)).toBe('paused');
    expect(STOP_ALSO_SAY.paused).toBe('Gestures paused.');
  });

  it('says so, with the stop key, when the pause does not happen', async () => {
    expect(await pauseIfArmed(api(on2('armed'), false).api)).toBe('failed');
    expect(await pauseIfArmed({ status: () => on2('armed'), pause: () => { throw new Error('gone'); } })).toBe('failed');
    expect(STOP_ALSO_SAY.failed).toMatch(/Press the stop key/);
    expect(await pauseIfArmed({ status: () => { throw new Error('gone'); }, pause: () => { throw new Error('gone'); } })).toBe('idle');
  });
});
