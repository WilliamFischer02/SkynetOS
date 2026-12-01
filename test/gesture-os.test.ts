/**
 * The OS control machine, driven by a synthetic hand in metres performing William's vocabulary.
 *
 * docs/13-GESTURE.md § The vocabulary, 2026-11-30: an open hand moves the cursor while it is in the
 * box with its palm to the screen; index and middle together tapping the thumb is the left button,
 * down on contact and up on release; holding it and moving is a drag once the palm has left the
 * slop; a fist held still is one right click; index and middle together and pointing presses
 * nothing; two hands apart or together is a zoom. The vocabulary it replaced (2026-11-20: index to
 * thumb, and a peace sign) is behind `vocabulary: 'v1'`, and has its own section at the end and
 * its half of the right click's.
 *
 * NOT YET SEEN ON A REAL HAND: the tap, the held fist and the two-finger point. These tests prove
 * the MACHINE on the synthetic hand; the classifier's thresholds wait on a recording of the new gestures.
 *
 * Every test is one of those sentences, performed at sixty frames a second by the kinematic hand of
 * hand-synth.ts placed in the desk frame by hand-synth-metric.ts, with its joints actually bending:
 * a click here is a hand CLOSING and OPENING over a tenth of a second, not a fixture that jumps.
 * What comes out is fed to a model of the injector, which holds buttons exactly as told and reports
 * back what it holds, so each assertion is about what Windows would have received.
 *
 * Time is the argument. Nothing sleeps; a ten-second hold is six hundred calls.
 *
 * The safety rules (docs/13 S1 to S10) have their own file, test/gesture-os-safety.test.ts.
 */

import { describe, expect, it } from 'vitest';
import type { DaemonCalibration, FrameHand, FrameSpace, Vec3Tuple } from '@shared/hand-frame.js';
import { POSES, blendPose, mulberry32, type HandPose } from '@shared/hand-synth.js';
import { METRIC_POSES, SYNTH_HAND_SIZE_M, metricFrame, metricHand, type MetricHandOptions } from '@shared/hand-synth-metric.js';
import { handFeatures, readHand } from '@shared/hand-vocab.js';
import {
  DEFAULT_OS_CONFIG,
  V1_OS_CONFIG,
  apertureOf,
  createOsControl,
  overKeyboard,
  palmsFacing,
  posePosterior,
  type IndicatorState,
  type OsControl,
  type OsControlConfig,
  type OsEvent,
  type OsFacts,
  type OsStepOutput
} from '@shared/gesture-os.js';
import { WHEEL_NOTCH, type DisplayRect, type HeldState, type InjectReport, type OsCommand, type VirtualDesktop } from '@shared/os-command.js';
import { createPointer, onDesktop, type Point } from '@shared/os-pointer.js';
import { argmax } from '@shared/pose-model.js';

// ── the rig: the machine, a clock, and a model of the injector ───────────────────────────────────

/** Sixty frames a second, as the Gemini delivers. */
const FRAME = 1000 / 60;
/** `Date.now()` on the day this was written: nothing in the machine may assume time starts near zero. */
const T0 = 1_795_000_000_000;

/**
 * William's desk as measured on 2026-11-29: the 1920 x 1080 primary at the origin, a second 1920 x 1080 to
 * its left and 82 px lower, and the 720 x 1280 portrait panel left of that. The virtual desktop starts at
 * x = -2640 and has holes above the two left displays and below the two landscape ones.
 */
const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const LEFT: DisplayRect = { x: -1920, y: 82, width: 1920, height: 1080, primary: false };
const PORTRAIT: DisplayRect = { x: -2640, y: 153, width: 720, height: 1280, primary: false };
const DESK: VirtualDesktop = { x: -2640, y: 0, width: 4560, height: 1433, displays: [PORTRAIT, LEFT, PRIMARY] };

const OPEN = POSES.openRelaxed;
/** The left button's pose in the default vocabulary: the two-finger tap. */
const PINCH = METRIC_POSES.pinch;
/** The left button's pose in the vocabulary of 2026-11-20: index to thumb alone. */
const PINCH_INDEX = METRIC_POSES.pinchIndex;
const POINT2 = METRIC_POSES.point2;
const PEACE = POSES.peace;
const FIST = POSES.fist;
/** Thumb tip to the midpoint of the index and middle tips, over hand size: the tap's aperture. */
const aperture2Of = (h: FrameHand): number => handFeatures(h)!.aperture2;
const closing = (t: number): HandPose => blendPose(OPEN, PINCH, t);
const opening = (t: number): HandPose => blendPose(PINCH, OPEN, t);

const hand = (pose: HandPose, at: Vec3Tuple = [0, 0, 0], options: MetricHandOptions = {}): FrameHand => metricHand(pose, { at, ...options });

interface StepExtra {
  presence?: boolean;
  resume?: boolean;
  rearm?: boolean;
  space?: FrameSpace;
}

class Rig {
  readonly control: OsControl;
  at = T0;
  seq = 0;
  /** The injector: holds what it is told to hold, and says so in its next report. */
  injector: { held: HeldState; cursor: Point; physicalAt: number | null; blocked: boolean; desktop: VirtualDesktop } = {
    held: { left: false, right: false, ctrl: false },
    cursor: { x: 960, y: 540 },
    physicalAt: null,
    blocked: false,
    desktop: DESK
  };
  facts: OsFacts = { enabled: true, paused: false, emergencyStop: false, confirmRects: [], calibration: null };
  readonly sent: { at: number; command: OsCommand }[] = [];
  readonly events: { at: number; event: OsEvent }[] = [];
  /** Every change of what is held, as the injector saw it: 'L+' 'L-' 'R+' 'R-' 'C+' 'C-'. */
  readonly edges: string[] = [];
  /** A down while down, or an up while up: what "strictly alternating" forbids. */
  readonly faults: string[] = [];
  out!: OsStepOutput;

  constructor(config: Partial<OsControlConfig> = {}) {
    this.control = createOsControl({ ...DEFAULT_OS_CONFIG, ...config });
  }

  report(): InjectReport {
    const { held, cursor, physicalAt, blocked, desktop } = this.injector;
    return { held: { ...held }, cursor: { ...cursor }, physicalAt, blocked, desktop, sent: this.sent.length, failed: 0 };
  }

  private inject(command: OsCommand): void {
    const { held } = this.injector;
    const set = (key: keyof HeldState, letter: string, down: boolean): void => {
      if (held[key] === down) this.faults.push(`${letter}${down ? '+' : '-'} while already ${down ? 'down' : 'up'} at ${this.at - T0}`);
      else this.edges.push(`${letter}${down ? '+' : '-'}`);
      held[key] = down;
    };
    if (command.op === 'move') this.injector.cursor = { x: command.x, y: command.y };
    else if (command.op === 'button') set(command.button, command.button === 'left' ? 'L' : 'R', command.down);
    else if (command.op === 'ctrl') set('ctrl', 'C', command.down);
    else if (command.op === 'release') {
      if (held.left) this.edges.push('L-');
      if (held.right) this.edges.push('R-');
      if (held.ctrl) this.edges.push('C-');
      this.injector.held = { left: false, right: false, ctrl: false };
    }
  }

  /** One call of the machine, one frame later. `hands` null is a timer tick on which no frame arrived. */
  step(hands: FrameHand[] | null, extra: StepExtra = {}): OsStepOutput {
    this.at += FRAME;
    const frame = hands === null ? null : metricFrame({ seq: this.seq++, tMs: this.at - T0, hands, presence: extra.presence, space: extra.space });
    this.out = this.control.step({ atMs: this.at, frame, report: this.report(), facts: this.facts, resume: extra.resume, rearm: extra.rearm });
    for (const command of this.out.commands) {
      this.sent.push({ at: this.at, command });
      this.inject(command);
    }
    for (const event of this.out.events) this.events.push({ at: this.at, event });
    return this.out;
  }

  /** `ms` of frames; `hands(t)` is given 0 → 1 across them. */
  play(ms: number, hands: (t: number) => FrameHand[] | null, extra: StepExtra = {}): OsStepOutput[] {
    const outs: OsStepOutput[] = [];
    const count = Math.max(1, Math.round(ms / FRAME));
    for (let i = 0; i < count; i++) outs.push(this.step(hands(count === 1 ? 1 : i / (count - 1)), extra));
    return outs;
  }

  /** "Gesture mode", then an open hand held where it is until the clutch has closed and the filters are settled. */
  engage(at: Vec3Tuple = [0, 0, 0], options: MetricHandOptions = {}): void {
    this.step([hand(OPEN, at, options)], { resume: true });
    this.play(400, () => [hand(OPEN, at, options)]);
    expect(this.out.phase).toBe('engaged');
  }

  /** Close, hold, open: a pinch, a tenth of a second each way. */
  pinch(at: Vec3Tuple = [0, 0, 0], holdMs = 100, options: MetricHandOptions = {}): void {
    this.play(100, (t) => [hand(closing(t), at, options)]);
    this.play(holdMs, () => [hand(PINCH, at, options)]);
    this.play(100, (t) => [hand(opening(t), at, options)]);
  }

  count(match: (command: OsCommand) => boolean): number {
    return this.sent.filter((entry) => match(entry.command)).length;
  }

  of<T extends OsEvent['type']>(type: T): Extract<OsEvent, { type: T }>[] {
    return this.events.map((entry) => entry.event).filter((event): event is Extract<OsEvent, { type: T }> => event.type === type);
  }

  /** Commands sent from this point on. */
  mark(): () => OsCommand[] {
    const from = this.sent.length;
    return () => this.sent.slice(from).map((entry) => entry.command);
  }
}

const isMove = (c: OsCommand): c is Extract<OsCommand, { op: 'move' }> => c.op === 'move';
const isWheel = (c: OsCommand): c is Extract<OsCommand, { op: 'wheel' }> => c.op === 'wheel';
const leftDown = (c: OsCommand): boolean => c.op === 'button' && c.button === 'left' && c.down;
const leftUp = (c: OsCommand): boolean => c.op === 'button' && c.button === 'left' && !c.down;
const rightDown = (c: OsCommand): boolean => c.op === 'button' && c.button === 'right' && c.down;
const anyButton = (c: OsCommand): boolean => c.op === 'button';
/** Everything but proof of life. */
const acts = (commands: OsCommand[]): OsCommand[] => commands.filter((c) => c.op !== 'heartbeat');

// ── the synthetic hand is a hand the layers below recognise ──────────────────────────────────────

describe('the synthetic metric hand', () => {
  it('is recognised by the pose model, on the metric joints, as what it is', () => {
    for (const [name, pose, expected] of [['open', POSES.open, 'open'], ['relaxed', OPEN, 'open'], ['peace', PEACE, 'peace'], ['fist', FIST, 'fist']] as const) {
      const top = argmax(posePosterior(hand(pose))!);
      expect({ name, pose: top.pose }).toEqual({ name, pose: expected });
      expect(top.p).toBeGreaterThan(0.9);
    }
  });

  it('reads the same wherever it is and however it is turned, in the desk frame and the camera frame', () => {
    const reference = posePosterior(hand(PEACE))!;
    const views: MetricHandOptions[] = [
      { at: [0.2, -0.1, 0.15] },
      { yaw: 90 },
      { yaw: -60, pitch: 30, roll: 45 },
      { chirality: 'left', yaw: -90 },
      { space: 'camera', at: [0.1, 0.05, 0.6] },
      { space: 'camera', at: [-0.2, 0, 0.5], yaw: 40, roll: -20 }
    ];
    for (const view of views) {
      const posterior = posePosterior(metricHand(PEACE, view))!;
      expect(posterior.peace).toBeCloseTo(reference.peace, 6);
    }
  });

  it('taps: the two-finger aperture is under the contact threshold, and the classifier names it', () => {
    const open = aperture2Of(hand(OPEN));
    const pinched = aperture2Of(hand(PINCH));
    expect(open).toBeCloseTo(0.422, 2);
    expect(pinched).toBeCloseTo(0.065, 2);
    expect(pinched).toBeLessThan(DEFAULT_OS_CONFIG.pinchOn);
    expect(open).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOff);
    // 12 mm from the thumb tip to the midpoint of the two fingertip landmarks: pads touching.
    expect(pinched * SYNTH_HAND_SIZE_M).toBeCloseTo(0.012, 3);
    expect(readHand(hand(PINCH)).pose).toBe('pinch2');
    expect(readHand(hand(OPEN)).pose).toBe('open');
    expect(readHand(hand(FIST)).pose).toBe('fist');
    expect(readHand(hand(POINT2)).pose).toBe('point2');
    // The old vocabulary's two signs are nothing in the new one.
    expect(readHand(hand(PINCH_INDEX)).pose).toBe('other');
    expect(readHand(hand(PEACE)).pose).toBe('other');
  });

  it('pinches index to thumb (v1): the aperture is under the contact threshold, and the pose model does not mistake it for a sign', () => {
    const open = apertureOf(hand(OPEN));
    const pinched = apertureOf(hand(PINCH_INDEX));
    expect(open).toBeCloseTo(0.361, 2);
    expect(pinched).toBeCloseTo(0.065, 2);
    expect(pinched).toBeLessThan(DEFAULT_OS_CONFIG.pinchOn);
    expect(open).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOff);
    // 12 mm between the two fingertip landmarks: pads touching.
    expect(pinched * SYNTH_HAND_SIZE_M).toBeCloseTo(0.012, 3);
    // The pose model has no "pinch" class and is not asked for one: the button is the aperture. What matters
    // is that a pinch is not read as a peace sign or a fist. It reads as an open hand, which is what the
    // other three fingers are.
    const posterior = posePosterior(hand(PINCH_INDEX))!;
    expect(argmax(posterior).pose).toBe('open');
    expect(posterior.peace).toBeLessThan(0.01);
    expect(posterior.fist).toBeLessThan(0.01);
    // And in the new vocabulary an index-only pinch is not a tap: the middle finger is somewhere else.
    expect(aperture2Of(hand(PINCH_INDEX))).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOn);
  });

  it('the scroll grab is a different pinch: thumb to MIDDLE closes, thumb to index stays open', () => {
    const grab = hand(METRIC_POSES.pinchMiddle);
    expect(apertureOf(grab, 'middle')).toBeLessThan(DEFAULT_OS_CONFIG.pinchOn);
    expect(apertureOf(grab, 'index')).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOff);
  });

  it('has a palm centre where it was put, a unit normal toward the screen, and a hand size in metres', () => {
    const h = hand(OPEN, [0.12, -0.05, 0.03]);
    expect(h.palm[0]).toBeCloseTo(0.12, 9);
    expect(h.palm[1]).toBeCloseTo(-0.05, 9);
    expect(h.palm[2]).toBeCloseTo(0.03, 9);
    expect(h.palm_normal[2]).toBeCloseTo(-1, 9);
    expect(Math.hypot(...h.palm_normal)).toBeCloseTo(1, 9);
    expect(h.size_m).toBeCloseTo(0.186, 3);
    // Fingers up: the middle fingertip is above the wrist. A right hand's thumb is on William's left.
    expect(h.joints[12]![1]).toBeGreaterThan(h.joints[0]![1] + 0.12);
    expect(h.joints[4]![0]).toBeLessThan(h.joints[17]![0]);
    expect(palmsFacing(hand(OPEN, [0.1, 0, 0], { yaw: 90 }), hand(OPEN, [-0.1, 0, 0], { chirality: 'left', yaw: -90 }), 50)).toBe(true);
    expect(palmsFacing(hand(OPEN, [0.1, 0, 0]), hand(OPEN, [-0.1, 0, 0], { chirality: 'left' }), 50)).toBe(false);
  });

  it('closing into a pinch moves the palm centre by nothing: it is placed by the palm', () => {
    for (const t of [0, 0.3, 0.6, 1]) {
      const h = hand(closing(t), [0.05, 0.02, 0]);
      expect(Math.hypot(h.palm[0] - 0.05, h.palm[1] - 0.02, h.palm[2])).toBeLessThan(1e-12);
    }
  });
});

// ── the clutch ───────────────────────────────────────────────────────────────────────────────────

describe('the clutch: engaged means in the box, palm to the screen, not on the keyboard', () => {
  it('an open hand in the box with its palm to the screen engages after a moment, and engaging moves nothing', () => {
    const rig = new Rig();
    rig.step([hand(OPEN)], { resume: true });
    const outs = rig.play(400, () => [hand(OPEN)]);
    const firstEngaged = outs.findIndex((out) => out.phase === 'engaged');
    // The dwell: about 100 ms of "settling" first.
    expect(firstEngaged).toBeGreaterThanOrEqual(4);
    expect(firstEngaged).toBeLessThanOrEqual(8);
    expect(outs[0]!.indicator).toEqual({ state: 'present', reason: 'settling' });
    expect(rig.out.indicator).toEqual({ state: 'engaged', reason: null });
    expect(rig.count(isMove)).toBe(0);
    expect(rig.out.cursor).toEqual({ x: 960, y: 540 });
  });

  it('the cursor follows the palm: right is right and up is up', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(400, (t) => [hand(OPEN, [0.05 * t, 0, 0])]);
    expect(rig.injector.cursor.x).toBeGreaterThan(960 + 150);
    expect(rig.injector.cursor.y).toBe(540);
    const x = rig.injector.cursor.x;
    rig.play(400, (t) => [hand(OPEN, [0.05, 0.04 * t, 0])]);
    expect(rig.injector.cursor.y).toBeLessThan(540 - 100);
    expect(Math.abs(rig.injector.cursor.x - x)).toBeLessThan(25);
    for (const { command } of rig.sent.filter((entry) => isMove(entry.command))) {
      const move = command as Extract<OsCommand, { op: 'move' }>;
      expect(Number.isInteger(move.x) && Number.isInteger(move.y)).toBe(true);
      expect(onDesktop(move, DESK)).toBe(true);
    }
  });

  it('nothing moves when not engaged: outside the box', () => {
    const rig = new Rig();
    rig.step([hand(OPEN, [0.45, 0, 0])], { resume: true });
    const since = rig.mark();
    rig.play(500, (t) => [hand(OPEN, [0.45 + 0.1 * t, 0.05 * t, 0])]);
    rig.pinch([0.55, 0.05, 0]);
    expect(since()).toEqual([]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'outside-box' });
    expect(rig.out.cursor).toBeNull();
  });

  it('nothing moves when not engaged: the palm turned away from the screen', () => {
    for (const turned of [{ yaw: 180 }, { yaw: 90 }, { pitch: 90 }, { pitch: -90 }] as MetricHandOptions[]) {
      const rig = new Rig();
      rig.step([hand(OPEN, [0, 0, 0], turned)], { resume: true });
      const since = rig.mark();
      rig.play(500, (t) => [hand(OPEN, [0.1 * t, 0.05 * t, 0], turned)]);
      rig.pinch([0.1, 0.05, 0], 100, turned);
      expect(since()).toEqual([]);
      expect(rig.out.indicator).toEqual({ state: 'present', reason: 'palm-away' });
    }
  });

  it('nothing moves when not engaged: a hand flying through the box does not get the cursor', () => {
    const rig = new Rig();
    rig.step([hand(OPEN, [-0.5, 0, 0])], { resume: true });
    const since = rig.mark();
    // Across the whole 60 cm box in 80 ms, and out the other side.
    rig.play(130, (t) => [hand(OPEN, [-0.5 + 1.0 * t, 0, 0])]);
    rig.play(200, () => [hand(OPEN, [0.5, 0, 0])]);
    expect(since()).toEqual([]);
  });

  it('nothing moves when not engaged: a pinch made outside the box presses nothing, and neither does carrying it in', () => {
    const rig = new Rig();
    rig.step([hand(OPEN, [0.5, 0, 0])], { resume: true });
    rig.play(200, () => [hand(OPEN, [0.5, 0, 0])]);
    rig.play(100, (t) => [hand(closing(t), [0.5, 0, 0])]);
    // Pinched already, it comes into the box and engages...
    rig.play(300, (t) => [hand(PINCH, [0.5 - 0.5 * t, 0, 0])]);
    rig.play(400, () => [hand(PINCH, [0, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
    // ...and has still pressed nothing: a press needs an open hand that THEN pinches, while engaged.
    expect(rig.count(anyButton)).toBe(0);
    // Once it has opened, the next pinch is a click like any other.
    rig.play(100, (t) => [hand(opening(t))]);
    rig.play(200, () => [hand(OPEN)]);
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('turning the hand is lifting the mouse: it is carried 25 cm, turned back, and the cursor has not moved', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(400, (t) => [hand(OPEN, [0.05 * t, 0.02 * t, 0])]);
    rig.play(400, () => [hand(OPEN, [0.05, 0.02, 0])]);
    const where = { ...rig.injector.cursor };
    // The palm turns to face sideways, in place.
    rig.play(150, (t) => [hand(OPEN, [0.05, 0.02, 0], { yaw: 90 * t })]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'palm-away' });
    const since = rig.mark();
    rig.play(400, (t) => [hand(OPEN, [0.05 - 0.25 * t, 0.02 - 0.1 * t, 0], { yaw: 90 })]);
    rig.play(150, (t) => [hand(OPEN, [-0.2, -0.08, 0], { yaw: 90 - 90 * t })]);
    rig.play(400, () => [hand(OPEN, [-0.2, -0.08, 0])]);
    expect(rig.out.phase).toBe('engaged');
    expect(since()).toEqual([]);
    expect(rig.injector.cursor).toEqual(where);
    // And from there it carries on, relative to where the hand now is.
    rig.play(300, (t) => [hand(OPEN, [-0.2 + 0.03 * t, -0.08, 0])]);
    expect(rig.injector.cursor.x).toBeGreaterThan(where.x + 60);
  });

  it('leaving the box is lifting the mouse: nothing the hand does outside moves the cursor, and coming back does not jump', () => {
    const rig = new Rig();
    rig.engage();
    // Down and out through the bottom of the box. While it is still inside, the cursor follows it down.
    const outs = rig.play(250, (t) => [hand(OPEN, [0, -0.4 * t, 0])]);
    expect(outs.at(-1)!.phase).toBe('present');
    const where = { ...rig.injector.cursor };
    const since = rig.mark();
    rig.play(300, (t) => [hand(OPEN, [-0.25 * t, -0.4, 0])]);
    rig.play(250, (t) => [hand(OPEN, [-0.25, -0.4 + 0.4 * t, 0])]);
    rig.play(400, () => [hand(OPEN, [-0.25, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
    // Re-entering, the hand rises 23 cm inside the box before the clutch closes. None of that is replayed.
    const moved = since().filter(isMove);
    for (const move of moved) expect(Math.hypot(move.x - where.x, move.y - where.y)).toBeLessThan(40);
    expect(since().filter(anyButton)).toEqual([]);
  });

  it('the wall of the box has a margin: a hand resting on it does not flap in and out', () => {
    const rig = new Rig();
    rig.engage([0.29, 0, 0]);
    const rng = mulberry32(5);
    // 2 cm of wander either side of the 0.30 wall: inside the 3 cm exit margin.
    const outs = rig.play(1000, () => [hand(OPEN, [0.3 + (rng() * 2 - 1) * 0.02, 0, 0])]);
    expect(outs.every((out) => out.phase === 'engaged')).toBe(true);
    rig.play(200, (t) => [hand(OPEN, [0.3 + 0.06 * t, 0, 0])]);
    expect(rig.out.phase).toBe('present');
  });

  it('before any calibration, in the camera frame, the documented default box applies and the cursor goes the way the hand goes', () => {
    const rig = new Rig();
    const camera = (at: Vec3Tuple): FrameHand[] => [hand(OPEN, at, { space: 'camera' })];
    rig.step(camera([0, 0, 0.6]), { resume: true, space: 'camera' });
    rig.play(400, () => camera([0, 0, 0.6]), { space: 'camera' });
    expect(rig.out.phase).toBe('engaged');
    // The camera faces him: his hand moving to HIS right is the camera's -x. Camera y is down.
    rig.play(400, (t) => camera([-0.05 * t, 0.03 * t, 0.6]), { space: 'camera' });
    expect(rig.injector.cursor.x).toBeGreaterThan(960 + 100);
    expect(rig.injector.cursor.y).toBeGreaterThan(540 + 50);
    // A metre and a half from the lens is not in the default box.
    rig.play(300, () => camera([0, 0, 1.5]), { space: 'camera' });
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'outside-box' });
  });

  it('a calibration changes the box: a hand outside the calibrated one is not engaged', () => {
    const small: DaemonCalibration = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0], box: [0.1, 0.1, 0.1], desk_y: -0.3, keyboard: null, hand_size_m: { left: null, right: null }
    };
    const rig = new Rig();
    rig.facts.calibration = small;
    rig.step([hand(OPEN, [0.2, 0, 0])], { resume: true });
    rig.play(400, () => [hand(OPEN, [0.2, 0, 0])]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'outside-box' });
    rig.facts.calibration = null;
    rig.play(400, () => [hand(OPEN, [0.2, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
  });

  it('a calibration arriving (camera frame becomes desk frame) does not throw the cursor or press anything', () => {
    const rig = new Rig();
    rig.step([hand(OPEN, [0.1, 0.05, 0.6], { space: 'camera' })], { resume: true, space: 'camera' });
    rig.play(400, () => [hand(OPEN, [0.1, 0.05, 0.6], { space: 'camera' })], { space: 'camera' });
    const where = { ...rig.injector.cursor };
    rig.play(400, () => [hand(OPEN, [-0.1, 0.02, 0])]);
    expect(rig.out.phase).toBe('engaged');
    expect(rig.injector.cursor).toEqual(where);
    expect(rig.count(anyButton)).toBe(0);
  });

  it('the keyboard gate reads the LOWEST joint over the rectangle, with a rise needed to leave it', () => {
    const calibration: DaemonCalibration = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0], box: [0.3, 0.2, 0.25], desk_y: -0.2,
      keyboard: { x0: -0.22, x1: 0.22, z0: -0.05, z1: 0.12 }, hand_size_m: { left: null, right: null }
    };
    const low = hand(OPEN, [0, -0.1, 0]);
    const high = hand(OPEN, [0, 0, 0]);
    expect(overKeyboard(low, 'desk', calibration, DEFAULT_OS_CONFIG, false)).toBe(true);
    expect(overKeyboard(high, 'desk', calibration, DEFAULT_OS_CONFIG, false)).toBe(false);
    // Beside the keyboard, at the same height: not gated.
    expect(overKeyboard(hand(OPEN, [0.28, -0.1, 0]), 'desk', calibration, DEFAULT_OS_CONFIG, false)).toBe(false);
    // 7 cm clear of the desk: free to enter, but not yet enough to LEAVE.
    const lowest = Math.min(...low.joints.map((joint) => joint[1]));
    const lift = -0.2 + 0.07 - lowest;
    const hovering = hand(OPEN, [0, -0.1 + lift, 0]);
    expect(overKeyboard(hovering, 'desk', calibration, DEFAULT_OS_CONFIG, false)).toBe(false);
    expect(overKeyboard(hovering, 'desk', calibration, DEFAULT_OS_CONFIG, true)).toBe(true);
    // No calibration, no keyboard found, or the camera frame: there is no gate, and docs/13 says so.
    expect(overKeyboard(low, 'desk', null, DEFAULT_OS_CONFIG, false)).toBe(false);
    expect(overKeyboard(low, 'desk', { ...calibration, keyboard: null }, DEFAULT_OS_CONFIG, false)).toBe(false);
    expect(overKeyboard(low, 'camera', calibration, DEFAULT_OS_CONFIG, false)).toBe(false);
  });
});

// ── the left button ──────────────────────────────────────────────────────────────────────────────

describe('the left button: index and middle to the thumb, a real button', () => {
  it('a clean click: one down on contact, one up on release, in that order, and nothing else', () => {
    const rig = new Rig();
    rig.engage();
    const since = rig.mark();
    const states: IndicatorState[] = [];
    const note = (outs: OsStepOutput[]): void => {
      for (const out of outs) if (states.at(-1) !== out.indicator.state) states.push(out.indicator.state);
    };
    note(rig.play(100, (t) => [hand(closing(t))]));
    note(rig.play(100, () => [hand(PINCH)]));
    expect(rig.injector.held.left).toBe(true);
    note(rig.play(100, (t) => [hand(opening(t))]));
    note(rig.play(300, () => [hand(OPEN)]));

    expect(acts(since())).toEqual([{ op: 'button', button: 'left', down: true }, { op: 'button', button: 'left', down: false }]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.faults).toEqual([]);
    expect(rig.events.map((entry) => entry.event.type)).toEqual(['press', 'click']);
    expect(rig.of('press')[0]).toEqual({ type: 'press', x: 960, y: 540, count: 1 });
    expect(rig.of('click')[0]).toEqual({ type: 'click', x: 960, y: 540 });
    expect(states).toEqual(['engaged', 'down', 'engaged']);
    expect(rig.injector.held).toEqual({ left: false, right: false, ctrl: false });
  });

  it('two thresholds: contact below one, release above a higher one, and an aperture hovering between them changes nothing', () => {
    const { pinchOn, pinchOff } = DEFAULT_OS_CONFIG;
    expect(pinchOff).toBeGreaterThan(pinchOn);
    // Find the blends that sit between the thresholds from each side.
    const apertureAt = (t: number): number => aperture2Of(hand(closing(t)));
    const between = [0.45, 0.5, 0.55].filter((t) => apertureAt(t) > pinchOn && apertureAt(t) < pinchOff);
    expect(between.length).toBeGreaterThan(0);
    const mid = between[0]!;

    // Open, then held in the gap: never contact.
    const never = new Rig();
    never.engage();
    never.play(150, (t) => [hand(closing(mid * t))]);
    never.play(600, () => [hand(closing(mid))]);
    expect(never.count(anyButton)).toBe(0);

    // Pinched, then eased back into the same gap: still down, for as long as it stays there.
    const still = new Rig();
    still.engage();
    still.play(100, (t) => [hand(closing(t))]);
    still.play(100, () => [hand(PINCH)]);
    still.play(100, (t) => [hand(closing(1 - (1 - mid) * t))]);
    still.play(600, () => [hand(closing(mid))]);
    expect(still.edges).toEqual(['L+']);
    expect(still.out.phase).toBe('down');
  });

  it('a click lands at the pre-closing position (the rewind), not where the hand drifted while closing', () => {
    for (const closeMs of [80, 100, 150, 200, 300]) {
      const rig = new Rig();
      rig.engage();
      rig.play(400, (t) => [hand(OPEN, [0.04 * t, 0.02 * t, 0])]);
      rig.play(500, () => [hand(OPEN, [0.04, 0.02, 0])]);
      const aim = { ...rig.injector.cursor };

      // What the cursor WOULD do if it simply followed the palm through the pinch: the same palm path through a bare pointer.
      const ghost = createPointer();
      let ghostAt = 0;
      for (let i = 0; i < 30; i++) ghost.observe([0.04, 0.02, 0], 'desk', (ghostAt += FRAME));
      ghost.clutchIn(aim, DESK, ghostAt);
      const frames = Math.round(closeMs / FRAME);
      let drifted: Point = aim;
      for (let i = 0; i < frames; i++) {
        const t = i / (frames - 1);
        ghost.observe([0.04 + 0.025 * t, 0.02 - 0.01 * t, 0], 'desk', (ghostAt += FRAME));
        drifted = ghost.follow(DESK, ghostAt)!;
      }
      expect(Math.hypot(drifted.x - aim.x, drifted.y - aim.y)).toBeGreaterThan(100);

      // The real thing: the hand drifts 25 mm right and 10 mm down as the fingers close.
      const since = rig.mark();
      rig.play(closeMs, (t) => [hand(closing(t), [0.04 + 0.025 * t, 0.02 - 0.01 * t, 0])]);
      rig.play(150, () => [hand(PINCH, [0.065, 0.01, 0])]);
      const press = rig.of('press')[0]!;
      expect({ closeMs, x: press.x, y: press.y }).toEqual({ closeMs, x: aim.x, y: aim.y });

      // And it WAS a rewind: the cursor had left the aim before contact, and the batch that pressed moved it back first.
      const commands = acts(since());
      const downAt = commands.findIndex(leftDown);
      const before = commands.slice(0, downAt).filter(isMove);
      expect(before.some((move) => Math.hypot(move.x - aim.x, move.y - aim.y) >= 2)).toBe(true);
      expect(commands[downAt - 1]).toEqual({ op: 'move', x: aim.x, y: aim.y });
      // The drift did not turn the click into a drag either.
      expect(rig.of('dragStart')).toHaveLength(0);
      expect(rig.injector.cursor).toEqual(aim);
    }
  });

  it('CLOSING freezes the cursor: once the aperture is falling fast, a drifting hand moves nothing', () => {
    const rig = new Rig();
    rig.engage();
    const outs = rig.play(100, (t) => [hand(closing(t), [0.03 * t, 0, 0])]);
    const from = outs.findIndex((out) => out.phase === 'closing');
    expect(from).toBeGreaterThanOrEqual(0);
    expect(outs[from]!.indicator).toEqual({ state: 'engaged', reason: 'closing' });
    expect(outs[from]!.progress.apertureRate!).toBeLessThan(-DEFAULT_OS_CONFIG.closingRate);
    for (const out of outs.slice(from)) {
      if (out.phase === 'closing') expect(out.commands).toEqual([]);
    }
  });

  it('a closing that never reaches contact gives the cursor back, and presses nothing', () => {
    const rig = new Rig();
    rig.engage();
    // Half way to a pinch (aperture 0.17, above contact), and open again.
    rig.play(80, (t) => [hand(closing(0.5 * t))]);
    rig.play(80, (t) => [hand(closing(0.5 - 0.5 * t))]);
    rig.play(300, () => [hand(OPEN)]);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.out.phase).toBe('engaged');
    rig.play(300, (t) => [hand(OPEN, [0.04 * t, 0, 0])]);
    expect(rig.injector.cursor.x).toBeGreaterThan(960 + 80);
  });

  it('no timer decides click against drag: a pinch held three seconds without moving is still one down and one up', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(100, (t) => [hand(closing(t))]);
    const held = rig.play(3000, () => [hand(PINCH)]);
    expect(held.every((out) => out.phase === 'down')).toBe(true);
    expect(rig.count(isMove)).toBe(0);
    rig.play(100, (t) => [hand(opening(t))]);
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.events.map((entry) => entry.event.type)).toEqual(['press', 'click']);
  });

  it('a FIST is not a tap: closing the whole hand carries the fingertips past the thumb, and the left button is pressed in neither direction', () => {
    // Measured on the synthetic hand: on the way into a fist the hand passes through the very shape of a tap
    // (thumb to the two fingertips 0.13, the two fingers together and not yet folded). The fist is a COMMAND
    // now, so it is made deliberately and often, at any speed, and it must never be a left click on the way
    // in or on the way out.
    const through = [0.4, 0.45, 0.5, 0.55].map((t) => hand(blendPose(OPEN, FIST, t)));
    expect(Math.min(...through.map(aperture2Of))).toBeLessThan(DEFAULT_OS_CONFIG.pinchOn);
    expect(through.some((h) => readHand(h).pose === 'pinch2')).toBe(true);
    const fist = (rig: Rig, ms: number, holdMs: number): void => {
      rig.engage();
      rig.play(ms, (t) => [hand(blendPose(OPEN, FIST, t))]);
      if (holdMs > 0) rig.play(holdMs, () => [hand(FIST)]);
      rig.play(ms, (t) => [hand(blendPose(FIST, OPEN, t))]);
      rig.play(400, () => [hand(OPEN)]);
    };
    let refused = 0;
    let wouldHaveClicked = 0;
    // Made in 80 ms or in 1.2 s, and held for nothing or for nearly half a second, then opened at the same speed.
    for (const ms of [80, 100, 150, 250, 400, 600, 800, 1200]) {
      for (const holdMs of [0, 60, 400]) {
        const rig = new Rig();
        fist(rig, ms, holdMs);
        expect({ ms, holdMs, left: rig.count(leftDown) + rig.count(leftUp) }).toEqual({ ms, holdMs, left: 0 });
        expect(rig.of('misfireSuppressed').every((event) => event.gesture === 'left' && event.reason === 'whole-hand')).toBe(true);
        refused += rig.of('misfireSuppressed').length;
        // What a fist MAY do is right-click, once, when it was held for the dwell. Never more.
        expect(rig.count(rightDown)).toBeLessThanOrEqual(1);
        // The hand is open again, and an honest tap is a click as before.
        const before = rig.edges.length;
        rig.pinch();
        rig.play(200, () => [hand(OPEN)]);
        expect({ ms, holdMs, edges: rig.edges.slice(before) }).toEqual({ ms, holdMs, edges: ['L+', 'L-'] });
        expect(rig.faults).toEqual([]);

        // The same fist with the wait taken away (a contact presses at once, whatever the other fingers are
        // doing): this is what it prevents.
        const ungated = new Rig({ gripOnsetRate: Number.POSITIVE_INFINITY });
        fist(ungated, ms, holdMs);
        wouldHaveClicked += ungated.count(leftDown);
      }
    }
    // The wait was really exercised (some of those fists did reach contact), and really needed.
    expect(refused).toBeGreaterThan(0);
    expect(wouldHaveClicked).toBeGreaterThan(0);
    // NOT covered, and measured: a fist made as slowly as 2 s curls its ring and little finger at under
    // `gripOnsetRate` (0.6 a second), is not made to wait, and presses when it passes the tap's shape. A rate
    // cannot tell that from a tap made while the other fingers drift.
  });

  it('only an open hand moves the cursor: a fist carried across the box takes nothing with it', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(150, (t) => [hand(blendPose(OPEN, FIST, t))]);
    rig.play(300, () => [hand(FIST)]);
    const where = { ...rig.injector.cursor };
    rig.play(500, (t) => [hand(FIST, [0.15 * t, 0.05 * t, 0])]);
    expect(rig.injector.cursor).toEqual(where);
    rig.play(150, (t) => [hand(blendPose(FIST, OPEN, t), [0.15, 0.05, 0])]);
    rig.play(300, () => [hand(OPEN, [0.15, 0.05, 0])]);
    rig.play(300, (t) => [hand(OPEN, [0.15 + 0.03 * t, 0.05, 0])]);
    expect(rig.injector.cursor.x).toBeGreaterThan(where.x + 60);
    expect(rig.count(anyButton)).toBe(0);
  });

  it('a drag past the slop: the cursor stays put inside the slop, then follows the palm, and the button comes up where it stopped', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(100, (t) => [hand(closing(t))]);
    rig.play(150, () => [hand(PINCH)]);
    expect(rig.out.phase).toBe('down');

    // 6 mm of palm travel: inside the 10 mm slop. The cursor does not move at all.
    rig.play(200, (t) => [hand(PINCH, [0.006 * t, 0, 0])]);
    rig.play(300, () => [hand(PINCH, [0.006, 0, 0])]);
    expect(rig.out.phase).toBe('down');
    expect(rig.count(isMove)).toBe(0);
    expect(rig.of('dragStart')).toHaveLength(0);

    // 8 cm more: past the slop. Now it is a drag and the cursor follows.
    rig.play(400, (t) => [hand(PINCH, [0.006 + 0.08 * t, 0.03 * t, 0])]);
    expect(rig.out.phase).toBe('dragging');
    expect(rig.out.indicator).toEqual({ state: 'dragging', reason: null });
    expect(rig.of('dragStart')).toEqual([{ type: 'dragStart', x: 960, y: 540 }]);
    rig.play(300, () => [hand(PINCH, [0.086, 0.03, 0])]);
    const end = { ...rig.injector.cursor };
    expect(end.x).toBeGreaterThan(960 + 300);
    expect(end.y).toBeLessThan(540 - 100);
    expect(rig.injector.held.left).toBe(true);

    // The first move of the drag is a step, not a lurch across the slop.
    const firstMove = rig.sent.map((entry) => entry.command).find(isMove)!;
    expect(Math.hypot(firstMove.x - 960, firstMove.y - 540)).toBeLessThan(40);

    rig.play(100, (t) => [hand(opening(t), [0.086, 0.03, 0])]);
    rig.play(200, () => [hand(OPEN, [0.086, 0.03, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    const dragEnd = rig.of('dragEnd')[0]!;
    expect(dragEnd.aborted).toBe(false);
    expect(Math.hypot(dragEnd.x - end.x, dragEnd.y - end.y)).toBeLessThanOrEqual(3);
    expect(rig.of('click')).toHaveLength(0);
    // Every move of the drag happened with the button down.
    const downAt = rig.sent.findIndex((entry) => leftDown(entry.command));
    const upAt = rig.sent.findIndex((entry) => leftUp(entry.command));
    const dragMoves = rig.sent.slice(downAt, upAt).filter((entry) => isMove(entry.command));
    expect(dragMoves.length).toBeGreaterThan(10);
  });

  it('the slop is measured from contact: a hand that was moving as it pinched, and then stops, has not started a drag', () => {
    const rig = new Rig();
    rig.engage();
    // 25 mm of drift during an 80 ms pinch is 0.3 m/s: the pointer filter is still catching up long after contact.
    rig.play(80, (t) => [hand(closing(t), [0.025 * t, 0, 0])]);
    rig.play(1000, () => [hand(PINCH, [0.025, 0, 0])]);
    expect(rig.out.phase).toBe('down');
    expect(rig.of('dragStart')).toHaveLength(0);
  });

  it('double-click snap: a second pinch inside the double-click time lands exactly on the first, wherever the hand drifted', () => {
    const rig = new Rig();
    rig.engage();
    rig.pinch([0, 0, 0], 80);
    const first = rig.of('press')[0]!;
    // Between the two pinches the hand wanders 6 mm: a dozen pixels of cursor, three times the 4 px Windows allows.
    rig.play(100, (t) => [hand(OPEN, [0.006 * t, 0.003 * t, 0])]);
    const wandered = { ...rig.injector.cursor };
    expect(Math.hypot(wandered.x - first.x, wandered.y - first.y)).toBeGreaterThan(8);
    rig.pinch([0.006, 0.003, 0], 80);
    rig.play(200, () => [hand(OPEN, [0.006, 0.003, 0])]);

    const presses = rig.of('press');
    expect(presses).toHaveLength(2);
    expect(presses[1]).toEqual({ type: 'press', x: first.x, y: first.y, count: 2 });
    expect(rig.events.map((entry) => entry.event.type)).toEqual(['press', 'click', 'press', 'doubleClick']);
    expect(rig.edges).toEqual(['L+', 'L-', 'L+', 'L-']);
    // Windows saw both downs on the same pixel, inside its double-click time.
    const downs = rig.sent.filter((entry) => leftDown(entry.command));
    expect(downs[1]!.at - downs[0]!.at).toBeLessThan(DEFAULT_OS_CONFIG.doubleClickMs);
    const secondDownIndex = rig.sent.indexOf(downs[1]!);
    expect(rig.sent[secondDownIndex - 1]!.command).toEqual({ op: 'move', x: first.x, y: first.y });
  });

  it('no snap when the second pinch comes too late, or too far away', () => {
    const late = new Rig();
    late.engage();
    late.pinch([0, 0, 0], 80);
    late.play(600, (t) => [hand(OPEN, [0.004 * Math.min(1, t * 3), 0, 0])]);
    late.pinch([0.004, 0, 0], 80);
    expect(late.of('press').map((press) => press.count)).toEqual([1, 1]);
    expect(late.of('press')[1]!.x).not.toBe(late.of('press')[0]!.x);
    expect(late.of('doubleClick')).toHaveLength(0);

    const far = new Rig();
    far.engage();
    far.pinch([0, 0, 0], 60);
    far.play(120, (t) => [hand(OPEN, [0.03 * t, 0, 0])]);
    far.pinch([0.03, 0, 0], 60);
    const presses = far.of('press');
    expect(presses.map((press) => press.count)).toEqual([1, 1]);
    expect(Math.abs(presses[1]!.x - presses[0]!.x)).toBeGreaterThan(DEFAULT_OS_CONFIG.doubleClickSnapPx);
  });

  it('a third quick pinch starts again: it is a first click, not a triple', () => {
    const rig = new Rig();
    rig.engage();
    rig.pinch([0, 0, 0], 60);
    rig.play(80, () => [hand(OPEN)]);
    rig.pinch([0, 0, 0], 60);
    rig.play(80, () => [hand(OPEN)]);
    rig.pinch([0, 0, 0], 60);
    expect(rig.of('press').map((press) => press.count)).toEqual([1, 2, 1]);
    expect(rig.faults).toEqual([]);
  });

  it('reports the live progress values: aperture, its rate (negative while closing), and nothing it does not have', () => {
    const rig = new Rig();
    rig.step([], { resume: true });
    expect(rig.out.progress).toEqual({ aperture: null, apertureRate: null, separation: null });
    rig.engage();
    expect(rig.out.progress.aperture!).toBeCloseTo(0.422, 2);
    expect(Math.abs(rig.out.progress.apertureRate!)).toBeLessThan(0.05);
    expect(rig.out.progress.separation).toBeNull();
    const outs = rig.play(100, (t) => [hand(closing(t))]);
    expect(Math.min(...outs.map((out) => out.progress.apertureRate!))).toBeLessThan(-2);
    const opens = rig.play(100, (t) => [hand(opening(t))]);
    expect(Math.max(...opens.map((out) => out.progress.apertureRate!))).toBeGreaterThan(2);
  });
});

// ── the right click ──────────────────────────────────────────────────────────────────────────────

/**
 * The right click is the same machine in both vocabularies with a different sign: a FIST since
 * 2026-11-30, a PEACE SIGN before it (behind `vocabulary: 'v1'`). Every case below runs for both,
 * so none of the peace sign's cases was lost when the fist took its place.
 */
const RIGHT_SIGNS = [
  { name: 'a fist (v2)', config: {} as Partial<OsControlConfig>, SIGN: FIST, OTHER: PEACE, v2: true },
  { name: 'a peace sign (v1)', config: V1_OS_CONFIG as Partial<OsControlConfig>, SIGN: PEACE, OTHER: FIST, v2: false }
] as const;

for (const { name, config, SIGN, OTHER, v2 } of RIGHT_SIGNS) {
  describe(`the right click: ${name}, reached from open, held still`, () => {
    const dwell = { ...DEFAULT_OS_CONFIG, ...config }.rightDwellMs;
    const toSign = (t: number): HandPose => blendPose(OPEN, SIGN, t);
    const fromSign = (t: number): HandPose => blendPose(SIGN, OPEN, t);

    it('fires once after its dwell, and not before', () => {
      const rig = new Rig(config);
      rig.engage();
      rig.play(150, (t) => [hand(toSign(t))]);
      const formedAt = rig.at;
      rig.play(1500, () => [hand(SIGN)]);
      const downs = rig.sent.filter((entry) => rightDown(entry.command));
      expect(downs).toHaveLength(1);
      // Not before the dwell, counted from when the sign was fully formed; and not long after it.
      expect(downs[0]!.at - formedAt).toBeGreaterThan(dwell - 100);
      expect(downs[0]!.at - formedAt).toBeLessThan(dwell + 150);
      // Down and up in one batch: the right button is never held from one step to the next.
      const index = rig.sent.indexOf(downs[0]!);
      expect(rig.sent[index + 1]).toEqual({ at: downs[0]!.at, command: { op: 'button', button: 'right', down: false } });
      expect(rig.edges).toEqual(['R+', 'R-']);
      expect(rig.of('rightClick')).toEqual([{ type: 'rightClick', x: 960, y: 540 }]);
      expect(rig.injector.held.right).toBe(false);
      expect(rig.count(leftDown)).toBe(0);
    });

    it('fires ONCE however long the sign is held, and re-arms only after the hand returns to open', () => {
      const rig = new Rig(config);
      rig.engage();
      rig.play(150, (t) => [hand(toSign(t))]);
      rig.play(5000, () => [hand(SIGN)]);
      expect(rig.of('rightClick')).toHaveLength(1);
      // Half way back toward open and into the sign again: the hand never returned to open, so nothing.
      rig.play(120, (t) => [hand(fromSign(0.4 * t))]);
      rig.play(120, (t) => [hand(fromSign(0.4 - 0.4 * t))]);
      rig.play(1200, () => [hand(SIGN)]);
      expect(rig.of('rightClick')).toHaveLength(1);
      // Open, and the sign again: a second right click.
      rig.play(150, (t) => [hand(fromSign(t))]);
      rig.play(300, () => [hand(OPEN)]);
      rig.play(150, (t) => [hand(toSign(t))]);
      rig.play(900, () => [hand(SIGN)]);
      expect(rig.of('rightClick')).toHaveLength(2);
      expect(rig.edges).toEqual(['R+', 'R-', 'R+', 'R-']);
    });

    it('does not fire while passing through: the sign appears for a moment on the way to something else', () => {
      const rig = new Rig(config);
      rig.engage();
      rig.play(100, (t) => [hand(toSign(t))]);
      rig.play(120, () => [hand(SIGN)]);
      rig.play(100, (t) => [hand(blendPose(SIGN, OTHER, t))]);
      rig.play(900, () => [hand(OTHER)]);
      expect(rig.count(rightDown)).toBe(0);
      expect(rig.of('rightClick')).toHaveLength(0);
      expect(rig.count(leftDown)).toBe(0);
    });

    it('a sign that was not reached from open is nothing: held as long as you like, it never fires', () => {
      // The hand comes in as something else, and makes the sign from there.
      const rig = new Rig(config);
      rig.step([hand(OTHER)], { resume: true });
      rig.play(800, () => [hand(OTHER)]);
      rig.play(150, (t) => [hand(blendPose(OTHER, SIGN, t))]);
      rig.play(2500, () => [hand(SIGN)]);
      expect(rig.count(rightDown)).toBe(0);
      // v1 was born armed and says why it refused. v2 is armed only by an open hand, which this one never
      // showed, so there was nothing to refuse.
      expect(rig.of('misfireSuppressed')).toEqual(v2 ? [] : [{ type: 'misfireSuppressed', gesture: 'right', reason: 'peace-in-passing' }]);
    });

    it('needs the palm nearly still: a sign carried across the box does not fire until it stops', () => {
      const rig = new Rig(config);
      rig.engage();
      rig.play(150, (t) => [hand(toSign(t))]);
      // 0.25 m/s for 800 ms.
      rig.play(800, (t) => [hand(SIGN, [0.2 * t, 0, 0])]);
      expect(rig.count(rightDown)).toBe(0);
      rig.play(900, () => [hand(SIGN, [0.2, 0, 0])]);
      expect(rig.count(rightDown)).toBe(1);
    });

    it('lands where the cursor was when the hand was last open, not where forming the sign pushed it', () => {
      const rig = new Rig(config);
      rig.engage();
      const aim = { ...rig.injector.cursor };
      // Forming the sign carries the palm 12 mm.
      rig.play(150, (t) => [hand(toSign(t), [0.012 * t, 0, 0])]);
      rig.play(900, () => [hand(SIGN, [0.012, 0, 0])]);
      const click = rig.of('rightClick')[0]!;
      expect(Math.hypot(click.x - aim.x, click.y - aim.y)).toBeLessThanOrEqual(6);
    });

    it('the sign does not press the left button, and a pinch does not right-click', () => {
      const rig = new Rig(config);
      rig.engage();
      rig.play(150, (t) => [hand(toSign(t))]);
      rig.play(900, () => [hand(SIGN)]);
      rig.play(150, (t) => [hand(fromSign(t))]);
      rig.play(300, () => [hand(OPEN)]);
      const press = v2 ? PINCH : PINCH_INDEX;
      rig.play(100, (t) => [hand(blendPose(OPEN, press, t))]);
      rig.play(100, () => [hand(press)]);
      rig.play(100, (t) => [hand(blendPose(press, OPEN, t))]);
      rig.play(300, () => [hand(OPEN)]);
      expect(rig.edges).toEqual(['R+', 'R-', 'L+', 'L-']);
    });

    it('the dwell is reported as it fills, and is gone on the step the click fires', () => {
      const rig = new Rig(config);
      rig.engage();
      rig.play(150, (t) => [hand(toSign(t))]);
      const outs = rig.play(1200, () => [hand(SIGN)]);
      const dwells = outs.map((out) => out.progress.dwell);
      const fired = outs.findIndex((out) => out.events.some((event) => event.type === 'rightClick'));
      expect(fired).toBeGreaterThan(0);
      const filling = dwells.slice(0, fired).filter((value): value is number => value !== undefined);
      expect(filling.length).toBeGreaterThan(5);
      for (let i = 1; i < filling.length; i++) expect(filling[i]!).toBeGreaterThanOrEqual(filling[i - 1]!);
      expect(filling.at(-1)!).toBeGreaterThan(0.8);
      expect(dwells.slice(fired).every((value) => value === undefined)).toBe(true);
    });
  });
}

describe('the fist (v2): what only the new right click has to get right', () => {
  it('a fist made long after the hand was last open is refused once, and says why', () => {
    // Open, then a resting half-closed hand for a second and a half, then a fist: not made from an open hand.
    const rig = new Rig();
    rig.engage();
    rig.play(150, (t) => [hand(blendPose(OPEN, POSES.claw, t))]);
    rig.play(1500, () => [hand(POSES.claw)]);
    rig.play(150, (t) => [hand(blendPose(POSES.claw, FIST, t))]);
    rig.play(2500, () => [hand(FIST)]);
    expect(rig.count(rightDown)).toBe(0);
    expect(rig.of('misfireSuppressed')).toEqual([{ type: 'misfireSuppressed', gesture: 'right', reason: 'fist-in-passing' }]);
    expect(rig.count(leftDown)).toBe(0);
  });

  it('a fist reached within a moment of letting go of a tap does NOT right-click, however long it is held', () => {
    // The hand lets go of the tap by closing: the fingers leave the thumb and fold on into a fist.
    const straight = new Rig();
    straight.engage();
    straight.play(100, (t) => [hand(closing(t))]);
    straight.play(150, () => [hand(PINCH)]);
    straight.play(200, (t) => [hand(blendPose(PINCH, FIST, t))]);
    straight.play(3000, () => [hand(FIST)]);
    expect(straight.edges).toEqual(['L+', 'L-']);
    expect(straight.count(rightDown)).toBe(0);
    expect(straight.injector.held).toEqual({ left: false, right: false, ctrl: false });

    // The same, with the hand flicking open for a moment between the two: an open hand seen that soon after
    // the release re-arms nothing.
    const flick = new Rig();
    flick.engage();
    flick.play(100, (t) => [hand(closing(t))]);
    flick.play(150, () => [hand(PINCH)]);
    flick.play(80, (t) => [hand(opening(t))]);
    flick.play(60, () => [hand(OPEN)]);
    flick.play(150, (t) => [hand(blendPose(OPEN, FIST, t))]);
    flick.play(3000, () => [hand(FIST)]);
    expect(flick.edges).toEqual(['L+', 'L-']);
    expect(flick.count(rightDown)).toBe(0);

    // And with the hand really opened first, for longer than `rightAfterLeftMs`, the fist is a right click.
    const opened = new Rig();
    opened.engage();
    opened.play(100, (t) => [hand(closing(t))]);
    opened.play(150, () => [hand(PINCH)]);
    opened.play(100, (t) => [hand(opening(t))]);
    opened.play(DEFAULT_OS_CONFIG.rightAfterLeftMs + 200, () => [hand(OPEN)]);
    opened.play(150, (t) => [hand(blendPose(OPEN, FIST, t))]);
    opened.play(1000, () => [hand(FIST)]);
    expect(opened.edges).toEqual(['L+', 'L-', 'R+', 'R-']);
  });

  it('a tap is not the start of a fist: held for seconds with the other fingers folded, it is a left button and never a right click', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(120, (t) => [hand(blendPose(OPEN, METRIC_POSES.pinch2Curled, t))]);
    const held = rig.play(3000, () => [hand(METRIC_POSES.pinch2Curled)]);
    expect(readHand(hand(METRIC_POSES.pinch2Curled)).pose).toBe('pinch2');
    expect(held.at(-1)!.phase).toBe('down');
    expect(rig.count(rightDown)).toBe(0);
    rig.play(120, (t) => [hand(blendPose(METRIC_POSES.pinch2Curled, OPEN, t))]);
    rig.play(300, () => [hand(OPEN)]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.events.map((entry) => entry.event.type)).toEqual(['press', 'click']);
  });

  it('while the left button is held, clenching the hand into a fist does not right-click; opening lets go', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(100, (t) => [hand(closing(t))]);
    rig.play(200, (t) => [hand(PINCH, [0.05 * t, 0, 0])]);
    expect(rig.out.phase).toBe('dragging');
    // The fingers slide on into a fist around whatever is being dragged.
    rig.play(200, (t) => [hand(blendPose(PINCH, FIST, t), [0.05, 0, 0])]);
    rig.play(2000, () => [hand(FIST, [0.05, 0, 0])]);
    expect(rig.count(rightDown)).toBe(0);
    rig.play(150, (t) => [hand(blendPose(FIST, OPEN, t), [0.05, 0, 0])]);
    rig.play(300, () => [hand(OPEN, [0.05, 0, 0])]);
    expect(rig.injector.held).toEqual({ left: false, right: false, ctrl: false });
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.faults).toEqual([]);
  });
});

describe('the tap (v2): a contact made while the other fingers move waits to be judged', () => {
  /** A tap in which the ring and little finger fold as the two fingers close: the whole hand is moving. */
  const TAP = METRIC_POSES.pinch2Curled;

  it('settling as a tap, it is a press: late by the wait, at the pixel the tap began on, and it holds like any other', () => {
    const rig = new Rig();
    rig.engage();
    const aim = { ...rig.injector.cursor };
    const outs = rig.play(120, (t) => [hand(blendPose(OPEN, TAP, t), [0.01 * t, 0, 0])]);
    outs.push(...rig.play(400, () => [hand(TAP, [0.01, 0, 0])]));
    const waited = outs.filter((out) => out.phase === 'closing' && out.indicator.reason === 'closing').length;
    expect(waited).toBeGreaterThan(0);
    expect(rig.of('press')).toEqual([{ type: 'press', x: aim.x, y: aim.y, count: 1 }]);
    expect(rig.out.phase).toBe('down');
    expect(rig.injector.held.left).toBe(true);
    // The wait is bounded: the press came inside `pinchPendingMs` and a few frames of the fingers stopping.
    const pressAt = rig.events.find((entry) => entry.event.type === 'press')!.at;
    const contactAt = rig.at - (outs.length - outs.findIndex((out) => out.phase === 'closing' && out.commands.length === 0)) * FRAME;
    expect(pressAt - contactAt).toBeLessThan(DEFAULT_OS_CONFIG.pinchPendingMs + 4 * FRAME);
    rig.play(120, (t) => [hand(blendPose(TAP, OPEN, t), [0.01, 0, 0])]);
    rig.play(200, () => [hand(OPEN, [0.01, 0, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('over before it could be judged, it is still a click: down and up in ONE batch, and nothing is held between steps', () => {
    const rig = new Rig();
    rig.engage();
    const aim = { ...rig.injector.cursor };
    // Closed in 60 ms and open again in 60, the other fingers moving the whole time.
    const outs = rig.play(60, (t) => [hand(blendPose(OPEN, TAP, t))]);
    outs.push(...rig.play(60, (t) => [hand(blendPose(TAP, OPEN, t))]));
    outs.push(...rig.play(300, () => [hand(OPEN)]));
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.faults).toEqual([]);
    const batch = outs.find((out) => out.commands.some(leftDown))!;
    expect(acts(batch.commands).filter(anyButton)).toEqual([{ op: 'button', button: 'left', down: true }, { op: 'button', button: 'left', down: false }]);
    expect(outs.every((out) => out.held.left === false)).toBe(true);
    expect(rig.events.map((entry) => entry.event)).toEqual([{ type: 'press', x: aim.x, y: aim.y, count: 1 }, { type: 'click', x: aim.x, y: aim.y }]);
  });

  it('going on into a fist, it presses nothing, says why, and the fist is then the right click it was meant to be', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(200, (t) => [hand(blendPose(OPEN, FIST, t))]);
    rig.play(1200, () => [hand(FIST)]);
    expect(rig.count(leftDown)).toBe(0);
    expect(rig.of('misfireSuppressed')).toEqual([{ type: 'misfireSuppressed', gesture: 'left', reason: 'whole-hand' }]);
    expect(rig.edges).toEqual(['R+', 'R-']);
  });

  it('a wait that is cut short (the hand leaves the box) presses nothing', () => {
    const rig = new Rig();
    rig.engage();
    const outs = rig.play(120, (t) => [hand(blendPose(OPEN, TAP, t))]);
    expect(outs.some((out) => out.phase === 'closing')).toBe(true);
    // Before the fingers have settled the hand is gone.
    const early = new Rig();
    early.engage();
    const frames = Math.round(120 / FRAME);
    let waiting = false;
    for (let i = 0; i < frames && !waiting; i++) {
      const out = early.step([hand(blendPose(OPEN, TAP, i / (frames - 1)))]);
      waiting = out.phase === 'closing' && (out.progress.aperture ?? 1) < DEFAULT_OS_CONFIG.pinchOn;
    }
    expect(waiting).toBe(true);
    early.play(600, () => [hand(TAP, [0.6, 0, 0])]);
    early.play(300, () => [hand(OPEN, [0.6, 0, 0])]);
    expect(early.count(anyButton)).toBe(0);
    expect(early.injector.held).toEqual({ left: false, right: false, ctrl: false });
  });
});

describe('the two-finger point (v2): a pointing posture, and nothing more on the desktop', () => {
  it('presses nothing however long it is held, keeps the cursor following the hand, and is reported as the pose', () => {
    const rig = new Rig();
    rig.engage();
    expect(rig.out.pose).toBe('open');
    rig.play(150, (t) => [hand(blendPose(OPEN, POINT2, t))]);
    rig.play(300, () => [hand(POINT2)]);
    expect(rig.out.pose).toBe('point2');
    expect(rig.out.phase).toBe('engaged');
    const x = rig.injector.cursor.x;
    rig.play(2000, (t) => [hand(POINT2, [0.06 * t, 0, 0])]);
    expect(rig.injector.cursor.x).toBeGreaterThan(x + 100);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.events).toEqual([]);
    // And back to an open hand, an ordinary tap still clicks.
    rig.play(150, (t) => [hand(blendPose(POINT2, OPEN, t), [0.06, 0, 0])]);
    rig.play(300, () => [hand(OPEN, [0.06, 0, 0])]);
    rig.pinch([0.06, 0, 0]);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('the old vocabulary presses nothing in the new one: an index-only pinch, and a peace sign held for seconds', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(100, (t) => [hand(blendPose(OPEN, PINCH_INDEX, t))]);
    rig.play(600, () => [hand(PINCH_INDEX)]);
    rig.play(100, (t) => [hand(blendPose(PINCH_INDEX, OPEN, t))]);
    rig.play(300, () => [hand(OPEN)]);
    rig.play(150, (t) => [hand(blendPose(OPEN, PEACE, t))]);
    rig.play(3000, () => [hand(PEACE)]);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.out.pose).toBe('other');
  });

  it('no button goes down in an engagement until an OPEN hand has been seen in it', () => {
    // A hand that comes into the box half closed, as hands at a desk do, and then closes onto the thumb.
    const rig = new Rig();
    rig.step([hand(POSES.claw)], { resume: true });
    rig.play(600, () => [hand(POSES.claw)]);
    expect(rig.out.phase).toBe('engaged');
    rig.play(120, (t) => [hand(blendPose(POSES.claw, PINCH, t))]);
    rig.play(600, () => [hand(PINCH)]);
    rig.play(120, (t) => [hand(blendPose(PINCH, POSES.claw, t))]);
    rig.play(300, () => [hand(POSES.claw)]);
    expect(rig.count(anyButton)).toBe(0);
    // Once it has opened, the same tap is a click.
    rig.play(150, (t) => [hand(blendPose(POSES.claw, OPEN, t))]);
    rig.play(300, () => [hand(OPEN)]);
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-']);
  });
});

// ── which hand points ────────────────────────────────────────────────────────────────────────────

describe('which hand points', () => {
  const pair = (rightAt: Vec3Tuple, leftAt: Vec3Tuple, options: { rightWatch?: boolean; leftWatch?: boolean; rightConf?: number; leftConf?: number; swap?: boolean } = {}): FrameHand[] => {
    const right = hand(OPEN, rightAt, { id: 7, chirality: 'right', watch: options.rightWatch, conf: options.rightConf });
    const left = hand(OPEN, leftAt, { id: 9, chirality: 'left', watch: options.leftWatch, conf: options.leftConf });
    return options.swap ? [left, right] : [right, left];
  };

  it('the hand flagged `watch`, when there is one, even though the other is the preferred side', () => {
    const rig = new Rig();
    rig.step(pair([0.12, 0, 0], [-0.12, 0, 0], { leftWatch: true }), { resume: true });
    rig.play(400, () => pair([0.12, 0, 0], [-0.12, 0, 0], { leftWatch: true }));
    expect(rig.out.pointerHand).toBe(9);
    // Only the watch hand moves the cursor.
    rig.play(300, (t) => pair([0.12 + 0.05 * t, 0, 0], [-0.12, 0, 0], { leftWatch: true }));
    expect(rig.injector.cursor).toEqual({ x: 960, y: 540 });
    rig.play(300, (t) => pair([0.17, 0, 0], [-0.12 + 0.05 * t, 0, 0], { leftWatch: true }));
    expect(rig.injector.cursor.x).toBeGreaterThan(960 + 100);
  });

  it('with no watch: the preferred side to start, and then it does NOT flip-flop, whatever order and confidence the frames arrive in', () => {
    const rig = new Rig();
    const rng = mulberry32(42);
    rig.step(pair([0.12, 0, 0], [-0.12, 0, 0]), { resume: true });
    const seen = new Set<number | null>();
    for (let i = 0; i < 600; i++) {
      // Both hands equally able to point. The list order and which is "surer" change every frame.
      const out = rig.step(pair([0.12, 0, 0], [-0.12, 0, 0], { swap: rng() < 0.5, rightConf: 0.6 + 0.39 * rng(), leftConf: 0.6 + 0.39 * rng() }));
      seen.add(out.pointerHand);
    }
    expect([...seen]).toEqual([7]);
    // And it is the right hand alone that moves the cursor.
    rig.play(300, (t) => pair([0.12, 0, 0], [-0.12 + 0.06 * t, 0.03 * t, 0], { swap: true }));
    expect(rig.injector.cursor).toEqual({ x: 960, y: 540 });
  });

  it('a watch flag that flickers onto the other hand for a few frames moves nothing; one that stays there hands over', () => {
    const rig = new Rig();
    rig.step(pair([0.12, 0, 0], [-0.12, 0, 0], { rightWatch: true }), { resume: true });
    rig.play(400, () => pair([0.12, 0, 0], [-0.12, 0, 0], { rightWatch: true }));
    expect(rig.out.pointerHand).toBe(7);
    // 100 ms on the wrong wrist.
    const flicker = rig.play(100, () => pair([0.12, 0, 0], [-0.12, 0, 0], { leftWatch: true }));
    expect(flicker.every((out) => out.pointerHand === 7)).toBe(true);
    rig.play(200, () => pair([0.12, 0, 0], [-0.12, 0, 0], { rightWatch: true }));
    expect(rig.out.pointerHand).toBe(7);
    expect(rig.out.phase).toBe('engaged');
    // It really is on the other wrist now.
    rig.play(500, () => pair([0.12, 0, 0], [-0.12, 0, 0], { leftWatch: true }));
    expect(rig.out.pointerHand).toBe(9);
  });

  it('with no watch, the other hand takes over only once the pointing hand has stopped offering itself for a while', () => {
    const rig = new Rig();
    rig.step(pair([0.12, 0, 0], [-0.12, 0, 0]), { resume: true });
    rig.play(400, () => pair([0.12, 0, 0], [-0.12, 0, 0]));
    expect(rig.out.pointerHand).toBe(7);
    // The right hand drops below the box. For the first 200 ms it still has the pointer (and is simply not engaged).
    const early = rig.play(200, () => pair([0.12, -0.35, 0], [-0.12, 0, 0]));
    expect(early.every((out) => out.pointerHand === 7)).toBe(true);
    expect(rig.out.phase).toBe('present');
    rig.play(400, () => pair([0.12, -0.35, 0], [-0.12, 0, 0]));
    expect(rig.out.pointerHand).toBe(9);
    expect(rig.out.phase).toBe('engaged');
    expect(rig.count(anyButton)).toBe(0);
  });

  it('a handover in the middle of a drag lets go first: the new hand does not inherit a held button', () => {
    const rig = new Rig();
    const frames = (rightPose: HandPose, rightAt: Vec3Tuple, leftWatch: boolean): FrameHand[] => [
      hand(rightPose, rightAt, { id: 7, watch: !leftWatch }),
      hand(OPEN, [-0.12, 0, 0], { id: 9, chirality: 'left', watch: leftWatch })
    ];
    rig.step(frames(OPEN, [0.12, 0, 0], false), { resume: true });
    rig.play(400, () => frames(OPEN, [0.12, 0, 0], false));
    rig.play(100, (t) => frames(closing(t), [0.12, 0, 0], false));
    rig.play(300, (t) => frames(PINCH, [0.12 + 0.05 * t, 0, 0], false));
    expect(rig.out.phase).toBe('dragging');
    const outs = rig.play(500, () => frames(PINCH, [0.17, 0, 0], true));
    const handover = outs.find((out) => out.pointerHand === 9)!;
    expect(handover.commands[0]).toEqual({ op: 'button', button: 'left', down: false });
    expect(rig.injector.held.left).toBe(false);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('a hand lost and found under a new id, where the old one was, is the same hand: a drag survives it', () => {
    const rig = new Rig();
    rig.engage([0, 0, 0], { id: 3 });
    rig.play(100, (t) => [hand(closing(t), [0, 0, 0], { id: 3 })]);
    rig.play(300, (t) => [hand(PINCH, [0.05 * t, 0, 0], { id: 3 })]);
    expect(rig.out.phase).toBe('dragging');
    // Two dropped frames, and the tracker hands back the hand as id 4.
    rig.play(33, () => [], { presence: true });
    rig.play(300, (t) => [hand(PINCH, [0.05 + 0.03 * t, 0, 0], { id: 4 })]);
    expect(rig.out.pointerHand).toBe(4);
    expect(rig.out.phase).toBe('dragging');
    expect(rig.edges).toEqual(['L+']);
    rig.play(100, (t) => [hand(opening(t), [0.08, 0, 0], { id: 4 })]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.faults).toEqual([]);
  });

  it('a hand too uncertain to act on is treated as not there', () => {
    // Below the floor against garbage, nothing helps it: not even a perfect picture.
    const rig = new Rig();
    const floor = DEFAULT_OS_CONFIG.minHandConf2d - 0.05;
    rig.step([hand(OPEN, [0, 0, 0], { conf: floor })], { resume: true });
    rig.play(400, () => [hand(OPEN, [0, 0, 0], { conf: floor })]);
    expect(rig.out.pointerHand).toBeNull();
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'no-hand' });
    // Between the two floors, with no clear picture to vouch for it (the hand is cut by the edge of the frame).
    const cut = new Rig();
    cut.step([hand(OPEN, [0, 0, 0], { conf: 0.3, pictureOff: true })], { resume: true });
    cut.play(400, () => [hand(OPEN, [0, 0, 0], { conf: 0.3, pictureOff: true })]);
    expect(cut.out.pointerHand).toBeNull();
    expect(cut.out.indicator).toEqual({ state: 'present', reason: 'no-hand' });
  });

  it('a hand whose 3D lift failed but whose picture is clear IS acted on: half-confidence is a statement about depth', () => {
    // What recording A looked like: the model as sure as ever (0.98), the lift failing, so conf arrived as 0.49.
    const rig = new Rig();
    rig.step([hand(OPEN, [0, 0, 0], { conf: 0.49 })], { resume: true });
    rig.play(400, () => [hand(OPEN, [0, 0, 0], { conf: 0.49 })]);
    expect(rig.out.pointerHand).toBe(1);
    expect(rig.out.phase).toBe('engaged');
  });
});

// ── zoom ─────────────────────────────────────────────────────────────────────────────────────────

describe("zoom, 'palms': two open hands facing each other, held still, then moved", () => {
  /** Two open hands `gap` metres apart, palms turned to face each other. The right hand has id 1. */
  const facing = (gap: number, cx = 0): FrameHand[] => [
    hand(OPEN, [cx + gap / 2, 0, 0], { id: 1, yaw: 90 }),
    hand(OPEN, [cx - gap / 2, 0, 0], { id: 2, chirality: 'left', yaw: -90 })
  ];
  const start = (rig: Rig, gap = 0.2): void => {
    rig.step(facing(gap), { resume: true });
    rig.play(400, () => facing(gap));
    expect(rig.out.phase).toBe('zooming');
  };

  it('starts only after the hands have been still for 150 ms, and says so', () => {
    const rig = new Rig();
    rig.step(facing(0.2), { resume: true });
    const outs = rig.play(400, () => facing(0.2));
    const from = outs.findIndex((out) => out.phase === 'zooming');
    expect(from * FRAME).toBeGreaterThanOrEqual(DEFAULT_OS_CONFIG.zoomStillMs - FRAME);
    expect(from * FRAME).toBeLessThan(DEFAULT_OS_CONFIG.zoomStillMs + 120);
    expect(rig.of('zoomStart')).toHaveLength(1);
    expect(rig.out.indicator).toEqual({ state: 'engaged', reason: 'zoom' });
    expect(rig.out.progress.separation!).toBeCloseTo(0.2, 3);
    // Starting a zoom touches nothing: no key, no wheel.
    expect(rig.sent.filter((entry) => entry.command.op !== 'release')).toEqual([]);
  });

  it('the dead band: 3 cm of change does nothing at all, not even Ctrl', () => {
    const rig = new Rig();
    start(rig);
    const since = rig.mark();
    rig.play(400, (t) => facing(0.2 + 0.028 * t));
    rig.play(400, (t) => facing(0.228 - 0.056 * t));
    rig.play(400, () => facing(0.172));
    expect(since()).toEqual([]);
    expect(rig.injector.held.ctrl).toBe(false);
    expect(rig.out.phase).toBe('zooming');
  });

  it('past the dead band: Ctrl goes down once, then wheel notches, with the remainder carried', () => {
    const rig = new Rig();
    start(rig);
    // 3 cm of dead band + 10 cm: two and a half notches at 4 cm each. Two are sent; the half is kept.
    rig.play(600, (t) => facing(0.2 + 0.13 * t));
    rig.play(300, () => facing(0.33));
    const wheels = rig.sent.map((entry) => entry.command).filter(isWheel);
    expect(wheels).toEqual([{ op: 'wheel', dy: WHEEL_NOTCH, dx: 0 }, { op: 'wheel', dy: WHEEL_NOTCH, dx: 0 }]);
    expect(rig.edges).toEqual(['C+']);
    // Ctrl went down immediately before the first notch, in the same batch.
    const firstWheel = rig.sent.findIndex((entry) => isWheel(entry.command));
    expect(rig.sent[firstWheel - 1]!.command).toEqual({ op: 'ctrl', down: true });
    expect(rig.sent[firstWheel - 1]!.at).toBe(rig.sent[firstWheel]!.at);
    // The carried half: 2 cm more completes the third notch. Without the remainder it would take 4.
    rig.play(200, (t) => facing(0.33 + 0.022 * t));
    rig.play(200, () => facing(0.352));
    expect(rig.sent.map((entry) => entry.command).filter(isWheel)).toHaveLength(3);
    expect(rig.of('zoomStep').map((step) => step.direction)).toEqual(['in', 'in', 'in']);
    expect(rig.faults).toEqual([]);
  });

  it('hands together is zoom out: the same notches, the other way', () => {
    const rig = new Rig();
    start(rig, 0.4);
    rig.play(600, (t) => facing(0.4 - 0.12 * t));
    rig.play(300, () => facing(0.28));
    const wheels = rig.sent.map((entry) => entry.command).filter(isWheel);
    expect(wheels.map((wheel) => wheel.dy)).toEqual([-WHEEL_NOTCH, -WHEEL_NOTCH]);
    expect(rig.of('zoomStep').map((step) => step.direction)).toEqual(['out', 'out']);
  });

  it('the cursor does not move during a zoom: it zooms where the cursor already is', () => {
    const rig = new Rig();
    start(rig);
    rig.play(600, (t) => facing(0.2 + 0.2 * t, 0.05 * t));
    expect(rig.count(isMove)).toBe(0);
    expect(rig.count(anyButton)).toBe(0);
  });

  it('zoom ends with Ctrl released, FIRST, when either hand disengages', () => {
    const leaving: [string, (gap: number) => FrameHand[]][] = [
      // The left hand turns its palm back to the screen.
      ['turns away', (gap) => [hand(OPEN, [gap / 2, 0, 0], { id: 1, yaw: 90 }), hand(OPEN, [-gap / 2, 0, 0], { id: 2, chirality: 'left' })]],
      // The left hand drops out of the bottom of the box.
      ['leaves the box', (gap) => [hand(OPEN, [gap / 2, 0, 0], { id: 1, yaw: 90 }), hand(OPEN, [-gap / 2, -0.4, 0], { id: 2, chirality: 'left', yaw: -90 })]],
      // The right (pointer) hand drops out.
      ['pointer hand leaves the box', (gap) => [hand(OPEN, [gap / 2, -0.4, 0], { id: 1, yaw: 90 }), hand(OPEN, [-gap / 2, 0, 0], { id: 2, chirality: 'left', yaw: -90 })]]
    ];
    for (const [name, after] of leaving) {
      const rig = new Rig();
      start(rig);
      rig.play(500, (t) => facing(0.2 + 0.15 * t));
      expect({ name, ctrl: rig.injector.held.ctrl }).toEqual({ name, ctrl: true });
      const outs = rig.play(200, () => after(0.35));
      const ended = outs.find((out) => out.phase !== 'zooming')!;
      expect({ name, first: ended.commands[0] }).toEqual({ name, first: { op: 'ctrl', down: false } });
      expect(ended.events).toContainEqual({ type: 'zoomEnd' });
      expect(rig.injector.held.ctrl).toBe(false);
      expect(rig.edges).toEqual(['C+', 'C-']);
      // And it does not start again by itself, or scroll, once ended.
      const wheels = rig.count(isWheel);
      rig.play(300, () => after(0.45));
      expect(rig.count(isWheel)).toBe(wheels);
    }
  });

  it('a hand that vanishes mid-zoom: a dropped frame is coasted through, a lost hand releases Ctrl', () => {
    const rig = new Rig();
    start(rig);
    rig.play(500, (t) => facing(0.2 + 0.15 * t));
    expect(rig.injector.held.ctrl).toBe(true);
    // 100 ms with only the pointer hand reported, and depth still seeing something: coast.
    const coast = rig.play(100, () => [facing(0.35)[0]!], { presence: true });
    expect(coast.every((out) => out.phase === 'zooming' && out.commands.length === 1 && out.commands[0]!.op === 'heartbeat')).toBe(true);
    rig.play(100, () => facing(0.35));
    expect(rig.injector.held.ctrl).toBe(true);
    // Gone for longer than lostMs.
    const outs = rig.play(400, () => [facing(0.35)[0]!], { presence: true });
    const ended = outs.find((out) => out.phase !== 'zooming')!;
    expect(ended.commands[0]).toEqual({ op: 'release', reason: 'tracking-lost' });
    expect(rig.injector.held.ctrl).toBe(false);
  });

  it('two hands simply held up to the screen side by side do not zoom: that is pointing, with a spare hand', () => {
    const rig = new Rig();
    const sideBySide = (gap: number): FrameHand[] => [hand(OPEN, [gap / 2, 0, 0], { id: 1 }), hand(OPEN, [-gap / 2, 0, 0], { id: 2, chirality: 'left' })];
    rig.step(sideBySide(0.2), { resume: true });
    rig.play(500, () => sideBySide(0.2));
    rig.play(600, (t) => sideBySide(0.2 + 0.2 * t));
    expect(rig.of('zoomStart')).toHaveLength(0);
    expect(rig.count(isWheel)).toBe(0);
    expect(rig.count((c) => c.op === 'ctrl')).toBe(0);
  });

  it('facing hands that are still moving, or not open, do not start one', () => {
    const moving = new Rig();
    moving.step(facing(0.2), { resume: true });
    // Never still: 0.25 m/s of separation from the first frame.
    moving.play(800, (t) => facing(0.15 + 0.2 * t));
    expect(moving.of('zoomStart')).toHaveLength(0);

    const fists = new Rig();
    const closed = (): FrameHand[] => [hand(FIST, [0.1, 0, 0], { id: 1, yaw: 90 }), hand(FIST, [-0.1, 0, 0], { id: 2, chirality: 'left', yaw: -90 })];
    fists.step(closed(), { resume: true });
    fists.play(800, closed);
    expect(fists.of('zoomStart')).toHaveLength(0);
  });
});

describe("zoom, 'pinch': both hands pinched, grab and stretch", () => {
  const both = (gap: number, right: HandPose, left: HandPose): FrameHand[] => [
    hand(right, [gap / 2, 0, 0], { id: 1 }),
    hand(left, [-gap / 2, 0, 0], { id: 2, chirality: 'left' })
  ];

  it('the other hand pinches first, then the pointer hand: a zoom, and no left button at any point', () => {
    const rig = new Rig({ zoomStart: 'pinch' });
    rig.step(both(0.2, OPEN, OPEN), { resume: true });
    rig.play(400, () => both(0.2, OPEN, OPEN));
    rig.play(100, (t) => both(0.2, OPEN, closing(t)));
    rig.play(100, (t) => both(0.2, closing(t), PINCH));
    rig.play(200, () => both(0.2, PINCH, PINCH));
    expect(rig.out.phase).toBe('zooming');
    rig.play(600, (t) => both(0.2 + 0.2 * t, PINCH, PINCH));
    const wheels = rig.sent.map((entry) => entry.command).filter(isWheel);
    expect(wheels.length).toBeGreaterThanOrEqual(3);
    expect(wheels.every((wheel) => wheel.dy === WHEEL_NOTCH)).toBe(true);
    // The other hand opens: the zoom ends, Ctrl first.
    const outs = rig.play(300, (t) => both(0.4, PINCH, opening(Math.min(1, t * 3))));
    const ended = outs.find((out) => out.phase !== 'zooming')!;
    expect(ended.commands[0]).toEqual({ op: 'ctrl', down: false });
    // The pointer hand is STILL pinched. That is not a click.
    rig.play(500, () => both(0.4, PINCH, OPEN));
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.edges).toEqual(['C+', 'C-']);
  });

  it('both closing together: the pointer hand reaching contact a frame early is still half of a zoom, not a click', () => {
    const rig = new Rig({ zoomStart: 'pinch' });
    rig.step(both(0.2, OPEN, OPEN), { resume: true });
    rig.play(400, () => both(0.2, OPEN, OPEN));
    // The left hand runs 30 ms behind the right.
    rig.play(140, (t) => both(0.2, closing(Math.min(1, t * 1.4)), closing(Math.max(0, t * 1.4 - 0.4))));
    rig.play(200, () => both(0.2, PINCH, PINCH));
    expect(rig.out.phase).toBe('zooming');
    expect(rig.count(anyButton)).toBe(0);
  });

  it('the pointer hand pinching alone, with the other hand open, is an ordinary click', () => {
    const rig = new Rig({ zoomStart: 'pinch' });
    rig.step(both(0.2, OPEN, OPEN), { resume: true });
    rig.play(400, () => both(0.2, OPEN, OPEN));
    rig.play(100, (t) => both(0.2, closing(t), OPEN));
    rig.play(100, () => both(0.2, PINCH, OPEN));
    rig.play(100, (t) => both(0.2, opening(t), OPEN));
    rig.play(200, () => both(0.2, OPEN, OPEN));
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.of('zoomStart')).toHaveLength(0);
  });

  it("under 'palms' (the default) two pinched hands do not zoom, and under 'pinch' two facing palms do not", () => {
    const palms = new Rig();
    palms.step(both(0.2, OPEN, OPEN), { resume: true });
    palms.play(400, () => both(0.2, OPEN, OPEN));
    palms.play(100, (t) => both(0.2, OPEN, closing(t)));
    palms.play(100, (t) => both(0.2, closing(t), PINCH));
    palms.play(400, (t) => both(0.2 + 0.2 * t, PINCH, PINCH));
    expect(palms.of('zoomStart')).toHaveLength(0);
    expect(palms.count(isWheel)).toBe(0);

    const pinch = new Rig({ zoomStart: 'pinch' });
    const facing = (gap: number): FrameHand[] => [hand(OPEN, [gap / 2, 0, 0], { id: 1, yaw: 90 }), hand(OPEN, [-gap / 2, 0, 0], { id: 2, chirality: 'left', yaw: -90 })];
    pinch.step(facing(0.2), { resume: true });
    pinch.play(500, () => facing(0.2));
    pinch.play(500, (t) => facing(0.2 + 0.2 * t));
    expect(pinch.of('zoomStart')).toHaveLength(0);
  });
});

// ── the scroll grab ──────────────────────────────────────────────────────────────────────────────

describe('the scroll grab: thumb to middle finger, behind a flag that is off', () => {
  const GRAB = METRIC_POSES.pinchMiddle;
  const grabbing = (t: number): HandPose => blendPose(OPEN, GRAB, t);

  it('is OFF by default: the grab does nothing, and is not mistaken for a click', () => {
    expect(DEFAULT_OS_CONFIG.scrollGrab).toBe(false);
    const rig = new Rig();
    rig.engage();
    rig.play(100, (t) => [hand(grabbing(t))]);
    rig.play(500, (t) => [hand(GRAB, [0, 0.1 * t, 0])]);
    rig.play(100, (t) => [hand(grabbing(1 - t), [0, 0.1, 0])]);
    expect(rig.count(isWheel)).toBe(0);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.of('scrollStart')).toHaveLength(0);
  });

  it('when on: holding it and moving turns the wheel, both axes, as if the content were grabbed', () => {
    const rig = new Rig({ scrollGrab: true });
    rig.engage();
    rig.play(100, (t) => [hand(grabbing(t))]);
    rig.play(100, () => [hand(GRAB)]);
    expect(rig.out.phase).toBe('scrolling');
    expect(rig.out.indicator).toEqual({ state: 'engaged', reason: 'scroll' });
    // The hand rises 10.5 cm and moves 5 cm right. Content follows the hand: up and right.
    rig.play(600, (t) => [hand(GRAB, [0.05 * t, 0.105 * t, 0])]);
    rig.play(400, () => [hand(GRAB, [0.05, 0.105, 0])]);
    const wheels = rig.sent.map((entry) => entry.command).filter(isWheel);
    const dy = wheels.reduce((sum, wheel) => sum + wheel.dy, 0);
    const dx = wheels.reduce((sum, wheel) => sum + wheel.dx, 0);
    // Content up is the wheel turned DOWN (negative); content right is the horizontal wheel turned LEFT (negative).
    // 10.5 cm at 2 cm a notch is five and a quarter notches; 5 cm is two and a half. The whole ones are sent.
    expect(dy).toBe(-5 * WHEEL_NOTCH);
    expect(dx).toBe(-2 * WHEEL_NOTCH);
    // Whole notches only, each time: the remainder is carried, not rounded away.
    for (const wheel of wheels) {
      expect(Number.isInteger(wheel.dy / WHEEL_NOTCH)).toBe(true);
      expect(Number.isInteger(wheel.dx / WHEEL_NOTCH)).toBe(true);
      expect(Object.is(wheel.dy, -0) || Object.is(wheel.dx, -0)).toBe(false);
    }
    // The cursor stays where it was, and no button or key is involved.
    expect(rig.count(isMove)).toBe(0);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.count((c) => c.op === 'ctrl')).toBe(0);
    // Letting go ends it, and the wheel stops.
    rig.play(100, (t) => [hand(grabbing(1 - t), [0.05, 0.105, 0])]);
    rig.play(300, (t) => [hand(OPEN, [0.05, 0.105 - 0.05 * t, 0])]);
    expect(rig.out.phase).toBe('engaged');
    expect(rig.of('scrollEnd')).toHaveLength(1);
    expect(rig.sent.map((entry) => entry.command).filter(isWheel)).toHaveLength(wheels.length);
  });

  it('when on, an index pinch is still a click', () => {
    const rig = new Rig({ scrollGrab: true });
    rig.engage();
    rig.pinch();
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.count(isWheel)).toBe(0);
  });
});

// ── the indicator ────────────────────────────────────────────────────────────────────────────────

describe('the indicator says what state it is in, and why', () => {
  it('walks asleep, present, engaged, down, dragging and back, through one session', () => {
    const rig = new Rig();
    const seen: string[] = [];
    const note = (outs: OsStepOutput[]): void => {
      for (const out of outs) {
        const label = `${out.indicator.state}${out.indicator.reason ? `:${out.indicator.reason}` : ''}`;
        if (seen.at(-1) !== label) seen.push(label);
      }
    };
    note([rig.step([], { presence: false })]);
    note([rig.step([], { presence: false, resume: true })]);
    note(rig.play(200, () => [], { presence: false }));
    note(rig.play(200, () => [hand(OPEN, [0.5, 0, 0])]));
    note(rig.play(300, (t) => [hand(OPEN, [0.5 - 0.5 * t, 0, 0])]));
    note(rig.play(300, () => [hand(OPEN)]));
    note(rig.play(100, (t) => [hand(closing(t))]));
    note(rig.play(200, () => [hand(PINCH)]));
    note(rig.play(400, (t) => [hand(PINCH, [0.08 * t, 0, 0])]));
    note(rig.play(100, (t) => [hand(opening(t), [0.08, 0, 0])]));
    note(rig.play(200, () => [hand(OPEN, [0.08, 0, 0])]));
    note(rig.play(600, () => [], { presence: false }));
    note(rig.play(3200, () => [], { presence: false }));
    expect(seen).toEqual([
      'paused:startup',
      'asleep',
      'present:outside-box',
      'present:settling',
      'engaged',
      'engaged:closing',
      'down',
      'dragging',
      'engaged',
      'present:no-hand',
      'asleep'
    ]);
  });

  it('reports what it believes is held, the cursor it last commanded, and the hand that has the pointer', () => {
    const rig = new Rig();
    rig.engage([0, 0, 0], { id: 5 });
    expect(rig.out.held).toEqual({ left: false, right: false, ctrl: false });
    expect(rig.out.pointerHand).toBe(5);
    rig.play(100, (t) => [hand(closing(t), [0, 0, 0], { id: 5 })]);
    rig.play(50, () => [hand(PINCH, [0, 0, 0], { id: 5 })]);
    expect(rig.out.held).toEqual({ left: true, right: false, ctrl: false });
    expect(rig.out.cursor).toEqual(rig.injector.cursor);
  });
});

// ── the vocabulary of 2026-11-20, behind its flag ────────────────────────────────────────────────

describe("vocabulary 'v1' (2026-11-20), kept behind the config flag: index to thumb is the left button", () => {
  const closingIndex = (t: number): HandPose => blendPose(OPEN, PINCH_INDEX, t);
  const openingIndex = (t: number): HandPose => blendPose(PINCH_INDEX, OPEN, t);
  const pinchIndex = (rig: Rig, at: Vec3Tuple = [0, 0, 0], holdMs = 100): void => {
    rig.play(100, (t) => [hand(closingIndex(t), at)]);
    rig.play(holdMs, () => [hand(PINCH_INDEX, at)]);
    rig.play(100, (t) => [hand(openingIndex(t), at)]);
  };

  it('a clean click: one down on contact, one up on release, in that order, and nothing else', () => {
    const rig = new Rig(V1_OS_CONFIG);
    rig.engage();
    const since = rig.mark();
    pinchIndex(rig);
    rig.play(300, () => [hand(OPEN)]);
    expect(acts(since())).toEqual([{ op: 'button', button: 'left', down: true }, { op: 'button', button: 'left', down: false }]);
    expect(rig.events.map((entry) => entry.event.type)).toEqual(['press', 'click']);
    expect(rig.faults).toEqual([]);
  });

  it('a drag: held and moved past the slop, the cursor follows, and the button comes up on release', () => {
    const rig = new Rig(V1_OS_CONFIG);
    rig.engage();
    rig.play(100, (t) => [hand(closingIndex(t))]);
    rig.play(400, (t) => [hand(PINCH_INDEX, [0.06 * t, 0, 0])]);
    expect(rig.out.phase).toBe('dragging');
    expect(rig.injector.cursor.x).toBeGreaterThan(960 + 100);
    rig.play(100, (t) => [hand(openingIndex(t), [0.06, 0, 0])]);
    rig.play(200, () => [hand(OPEN, [0.06, 0, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.events.map((entry) => entry.event.type)).toEqual(['press', 'dragStart', 'dragEnd']);
  });

  it('a fist held still is not a right click here: that is the new vocabulary, and this is the old one', () => {
    const rig = new Rig(V1_OS_CONFIG);
    rig.engage();
    rig.play(150, (t) => [hand(blendPose(OPEN, FIST, t))]);
    rig.play(2000, () => [hand(FIST)]);
    rig.play(150, (t) => [hand(blendPose(FIST, OPEN, t))]);
    rig.play(300, () => [hand(OPEN)]);
    expect(rig.count(rightDown)).toBe(0);
  });

  it('a FIST is not a click: closing the whole hand carries the index tip past the thumb, and nothing is pressed either way', () => {
    // Measured on the synthetic hand: on the way into a fist the thumb-to-index aperture dips to 0.11, well
    // under the contact threshold, and comes back out to 0.36. The button is index to thumb, "not the whole
    // hand closing" (docs/13), so the dip must not count: in a pinch the ring and little finger stay put.
    const through = [0.3, 0.4, 0.5].map((t) => apertureOf(hand(blendPose(OPEN, FIST, t))));
    expect(Math.min(...through)).toBeLessThan(DEFAULT_OS_CONFIG.pinchOn);
    expect(apertureOf(hand(FIST))).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOff);
    const fist = (rig: Rig, ms: number, holdMs: number): void => {
      rig.engage();
      rig.play(ms, (t) => [hand(blendPose(OPEN, FIST, t))]);
      if (holdMs > 0) rig.play(holdMs, () => [hand(FIST)]);
      rig.play(ms, (t) => [hand(blendPose(FIST, OPEN, t))]);
      rig.play(400, () => [hand(OPEN)]);
    };
    let refused = 0;
    let wouldHaveClicked = 0;
    // Made in 80 ms or in 800, and held for nothing or for nearly half a second, then opened at the same speed.
    for (const ms of [80, 100, 150, 250, 400, 600, 800]) {
      for (const holdMs of [0, 60, 400]) {
        const rig = new Rig(V1_OS_CONFIG);
        fist(rig, ms, holdMs);
        expect({ ms, holdMs, buttons: rig.count(anyButton) }).toEqual({ ms, holdMs, buttons: 0 });
        expect(rig.of('misfireSuppressed').every((event) => event.reason === 'whole-hand')).toBe(true);
        refused += rig.of('misfireSuppressed').length;
        // The hand is open again, and an honest pinch is a click as before.
        pinchIndex(rig);
        rig.play(200, () => [hand(OPEN)]);
        expect({ ms, holdMs, edges: rig.edges }).toEqual({ ms, holdMs, edges: ['L+', 'L-'] });

        // The same fist with the gate taken away: this is what it prevents.
        const ungated = new Rig({ ...V1_OS_CONFIG, gripRate: Number.POSITIVE_INFINITY });
        fist(ungated, ms, holdMs);
        wouldHaveClicked += ungated.count(leftDown);
      }
    }
    // The gate was really exercised (some of those fists did reach contact), and really needed.
    expect(refused).toBeGreaterThan(0);
    expect(wouldHaveClicked).toBeGreaterThan(0);
    // NOT covered, and measured: a fist made as slowly as 1.2 s curls its fingers at under 1.5 a second and
    // still reads as a pinch on the way in. A rate cannot tell that from a pinch made with curled fingers.
  });

  it('reports the index aperture as its progress, and the pose the shared classifier reads', () => {
    const rig = new Rig(V1_OS_CONFIG);
    rig.engage();
    expect(rig.out.progress.aperture!).toBeCloseTo(0.361, 2);
    expect(rig.out.pose).toBe('open');
  });
});
