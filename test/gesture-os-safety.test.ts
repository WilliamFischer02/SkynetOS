/**
 * The safety rules of the OS control machine, each one a test (docs/13-GESTURE.md § Safety).
 *
 * "Each rule names where it is kept. A rule with no test beside it is not yet kept."
 *
 *   S1   A button is never left down.          tracking lost, the daemon silent, pause, emergency stop,
 *                                              the switch, a display change: each lets go, FIRST.
 *                                              (Since 2026-11-30 silence lets go and WAITS; it no longer
 *                                              pauses. What it may never do is hold anything across the gap,
 *                                              or press on return without a fresh open hand: both are here.)
 *   S2   Starts paused, every launch.
 *   S3   A latched emergency stop.             (the machine's half: it latches, and only `rearm` clears it)
 *   S4   The real mouse wins, for one second.
 *   S6   A gesture never approves.             no button goes down over a confirmation window.
 *   S7   An elevated window is "blocked".
 *   S10  Typing never clicks.                  a hand low over the keyboard is not engaged.
 *
 * The worst failure this product can have is a mouse button left held down, so the file ends with
 * the test that tries hardest to cause one: thousands of random frame streams with dropouts, hand
 * swaps, noise, pauses, stops, a lying injector and abrupt ends, checked after every single step.
 *
 * The rig is the one in test/gesture-os.test.ts with one addition: a second, independent account of
 * what is held, kept from the COMMAND STREAM alone. "Downs and ups strictly alternate" is a property
 * of what the machine emitted, and it must hold even when the injector model is made to misbehave.
 *
 * The vocabulary is William's of 2026-11-30 (the two-finger tap, the held fist) wherever a test does
 * not say otherwise. The ways out of a held button, the hundred click cycles, the two right-click
 * vetoes and the fuzz also run on the vocabulary it replaced ('v1'), which is still in the machine
 * behind its flag and so still has to let go.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAEMON_SILENCE_MS, type DaemonCalibration, type FrameHand, type FrameSpace, type HandFrame, type Vec3Tuple } from '@shared/hand-frame.js';
import { parseHandFrame } from '@shared/hand-frame-parse.js';
import { POSES, blendPose, mulberry32, type HandPose } from '@shared/hand-synth.js';
import { METRIC_POSES, metricFrame, metricHand, type MetricHandOptions } from '@shared/hand-synth-metric.js';
import {
  DEFAULT_OS_CONFIG,
  V1_OS_CONFIG,
  createOsControl,
  handAnchored,
  type OsControl,
  type OsControlConfig,
  type OsEvent,
  type OsFacts,
  type OsStepOutput,
  type PixelRect
} from '@shared/gesture-os.js';
import { INJECT_DEADMAN_MS, WHEEL_NOTCH, type DisplayRect, type HeldState, type InjectReport, type OsCommand, type VirtualDesktop } from '@shared/os-command.js';
import { onDesktop, type Point } from '@shared/os-pointer.js';

// ── the rig ──────────────────────────────────────────────────────────────────────────────────────

const FRAME = 1000 / 60;
const T0 = 1_795_000_000_000;

/** William's desk as measured on 2026-11-29 (see test/gesture-os.test.ts). */
const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const LEFT: DisplayRect = { x: -1920, y: 82, width: 1920, height: 1080, primary: false };
const PORTRAIT: DisplayRect = { x: -2640, y: 153, width: 720, height: 1280, primary: false };
const DESK: VirtualDesktop = { x: -2640, y: 0, width: 4560, height: 1433, displays: [PORTRAIT, LEFT, PRIMARY] };
/** The same desk with the portrait panel unplugged. */
const TWO: VirtualDesktop = { x: -1920, y: 0, width: 3840, height: 1162, displays: [LEFT, PRIMARY] };

const OPEN = POSES.openRelaxed;
/** The left button's pose in the default vocabulary: the two-finger tap. */
const PINCH = METRIC_POSES.pinch;
/** The left button's pose in 'v1': index to thumb alone. */
const PINCH_INDEX = METRIC_POSES.pinchIndex;
const PEACE = POSES.peace;
const FIST = POSES.fist;
const closing = (t: number): HandPose => blendPose(OPEN, PINCH, t);
const opening = (t: number): HandPose => blendPose(PINCH, OPEN, t);
/** Both vocabularies, each with the pose that presses its left button and the sign that is its right click. */
const VOCABULARIES = [
  { vocabulary: 'v2', config: {} as Partial<OsControlConfig>, press: PINCH, sign: FIST },
  { vocabulary: 'v1', config: V1_OS_CONFIG as Partial<OsControlConfig>, press: PINCH_INDEX, sign: PEACE }
] as const;
const hand = (pose: HandPose, at: Vec3Tuple = [0, 0, 0], options: MetricHandOptions = {}): FrameHand => metricHand(pose, { at, ...options });

interface StepExtra {
  presence?: boolean;
  resume?: boolean;
  rearm?: boolean;
  space?: FrameSpace;
  /** Hand the machine no injector report on this step. */
  noReport?: boolean;
  /** A whole frame to use as it is, instead of building one from `hands`. */
  frame?: HandFrame;
  /** Call the machine with exactly this time, instead of the rig's clock. */
  atMs?: number;
  /** On a step with no frame: the daemon said something all the same (a message the sanitiser refused). */
  alive?: boolean;
}

class Rig {
  readonly control: OsControl;
  at = T0;
  seq = 0;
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
  /** What is held according to the COMMAND STREAM alone, and every change of it: 'L+' 'L-' 'R+' 'R-' 'C+' 'C-'. */
  stream: HeldState = { left: false, right: false, ctrl: false };
  readonly edges: string[] = [];
  /** A down while down, or an up while up, in the command stream: what "strictly alternating" forbids. */
  readonly faults: string[] = [];
  out!: OsStepOutput;

  /** The pose that presses the left button in this rig's vocabulary. */
  readonly press: HandPose;

  constructor(config: Partial<OsControlConfig> = {}) {
    this.control = createOsControl({ ...DEFAULT_OS_CONFIG, ...config });
    this.press = config.vocabulary === 'v1' ? PINCH_INDEX : PINCH;
  }

  report(): InjectReport {
    const { held, cursor, physicalAt, blocked, desktop } = this.injector;
    return { held: { ...held }, cursor: { ...cursor }, physicalAt, blocked, desktop, sent: this.sent.length, failed: 0 };
  }

  private inject(command: OsCommand): void {
    const set = (key: keyof HeldState, letter: string, down: boolean): void => {
      if (this.stream[key] === down) this.faults.push(`${letter}${down ? '+' : '-'} while already ${down ? 'down' : 'up'} at +${(this.at - T0).toFixed(0)} ms`);
      else this.edges.push(`${letter}${down ? '+' : '-'}`);
      this.stream[key] = down;
      this.injector.held[key] = down;
    };
    if (command.op === 'move') this.injector.cursor = { x: command.x, y: command.y };
    else if (command.op === 'button') set(command.button, command.button === 'left' ? 'L' : 'R', command.down);
    else if (command.op === 'ctrl') set('ctrl', 'C', command.down);
    else if (command.op === 'release') {
      // Up for everything pressed and not released (os-command.ts). Nothing held: nothing happens.
      if (this.stream.left) this.edges.push('L-');
      if (this.stream.right) this.edges.push('R-');
      if (this.stream.ctrl) this.edges.push('C-');
      this.stream = { left: false, right: false, ctrl: false };
      this.injector.held = { left: false, right: false, ctrl: false };
    }
  }

  /** One call of the machine, `dtMs` after the last. `hands` null is a timer tick on which no frame arrived. */
  stepAfter(dtMs: number, hands: FrameHand[] | null, extra: StepExtra = {}): OsStepOutput {
    this.at += dtMs;
    const frame = extra.frame ?? (hands === null ? null : metricFrame({ seq: this.seq++, tMs: this.at - T0, hands, presence: extra.presence, space: extra.space }));
    this.out = this.control.step({
      atMs: extra.atMs ?? this.at,
      frame,
      report: extra.noReport ? null : this.report(),
      facts: this.facts,
      resume: extra.resume,
      rearm: extra.rearm,
      ...(extra.alive ? { alive: true } : {})
    });
    for (const command of this.out.commands) {
      this.sent.push({ at: this.at, command });
      this.inject(command);
    }
    for (const event of this.out.events) this.events.push({ at: this.at, event });
    return this.out;
  }

  step(hands: FrameHand[] | null, extra: StepExtra = {}): OsStepOutput {
    return this.stepAfter(FRAME, hands, extra);
  }

  play(ms: number, hands: (t: number) => FrameHand[] | null, extra: StepExtra = {}): OsStepOutput[] {
    const outs: OsStepOutput[] = [];
    const count = Math.max(1, Math.round(ms / FRAME));
    for (let i = 0; i < count; i++) outs.push(this.step(hands(count === 1 ? 1 : i / (count - 1)), extra));
    return outs;
  }

  engage(at: Vec3Tuple = [0, 0, 0], options: MetricHandOptions = {}): void {
    this.step([hand(OPEN, at, options)], { resume: true });
    this.play(400, () => [hand(OPEN, at, options)]);
    expect(this.out.phase).toBe('engaged');
  }

  /** Engaged, pinched, and dragged 5 cm to the right: the left button is down and the cursor is following. */
  drag(): void {
    this.engage();
    this.play(100, (t) => [hand(blendPose(OPEN, this.press, t))]);
    this.play(300, (t) => [hand(this.press, [0.05 * t, 0, 0])]);
    expect(this.out.phase).toBe('dragging');
    expect(this.injector.held.left).toBe(true);
  }

  pinch(at: Vec3Tuple = [0, 0, 0], holdMs = 100, options: MetricHandOptions = {}): void {
    this.play(100, (t) => [hand(blendPose(OPEN, this.press, t), at, options)]);
    this.play(holdMs, () => [hand(this.press, at, options)]);
    this.play(100, (t) => [hand(blendPose(this.press, OPEN, t), at, options)]);
  }

  count(match: (command: OsCommand) => boolean): number {
    return this.sent.filter((entry) => match(entry.command)).length;
  }

  of<T extends OsEvent['type']>(type: T): Extract<OsEvent, { type: T }>[] {
    return this.events.map((entry) => entry.event).filter((event): event is Extract<OsEvent, { type: T }> => event.type === type);
  }

  mark(): () => OsCommand[] {
    const from = this.sent.length;
    return () => this.sent.slice(from).map((entry) => entry.command);
  }
}

const NOTHING: HeldState = { left: false, right: false, ctrl: false };
const isMove = (c: OsCommand): c is Extract<OsCommand, { op: 'move' }> => c.op === 'move';
const isRelease = (c: OsCommand): c is Extract<OsCommand, { op: 'release' }> => c.op === 'release';
const leftDown = (c: OsCommand): boolean => c.op === 'button' && c.button === 'left' && c.down;
const leftUp = (c: OsCommand): boolean => c.op === 'button' && c.button === 'left' && !c.down;
const anyDown = (c: OsCommand): boolean => (c.op === 'button' || c.op === 'ctrl') && c.down;
const anyButton = (c: OsCommand): boolean => c.op === 'button';
const heartbeat = (c: OsCommand): boolean => c.op === 'heartbeat';

/** Two open hands facing each other: the 'palms' zoom. The right hand has id 1. */
const facing = (gap: number): FrameHand[] => [
  hand(OPEN, [gap / 2, 0, 0], { id: 1, yaw: 90 }),
  hand(OPEN, [-gap / 2, 0, 0], { id: 2, chirality: 'left', yaw: -90 })
];
/** A zoom under way with Ctrl held. */
const zooming = (rig: Rig): void => {
  rig.step(facing(0.2), { resume: true });
  rig.play(400, () => facing(0.2));
  rig.play(500, (t) => facing(0.2 + 0.15 * t));
  expect(rig.out.phase).toBe('zooming');
  expect(rig.injector.held.ctrl).toBe(true);
};

const CALIBRATION: DaemonCalibration = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  translation: [0, 0, 0],
  box: [0.3, 0.2, 0.25],
  // The desk surface is the floor of the box, and the keyboard sits in the middle of it.
  desk_y: -0.2,
  keyboard: { x0: -0.22, x1: 0.22, z0: -0.05, z1: 0.12 },
  hand_size_m: { left: null, right: null }
};

// ── S2 ───────────────────────────────────────────────────────────────────────────────────────────

describe('S2: it starts paused, every launch, whatever the facts say', () => {
  it('starts paused: the only thing a new machine ever says to the injector is "let go"', () => {
    const rig = new Rig();
    const first = rig.step([hand(OPEN)]);
    expect(first.indicator).toEqual({ state: 'paused', reason: 'startup' });
    // Whatever was true at the last quit: its first word is a release.
    expect(first.commands).toEqual([{ op: 'release', reason: 'paused' }]);
    const since = rig.mark();
    // The whole vocabulary, performed at a paused machine.
    rig.play(400, (t) => [hand(OPEN, [0.1 * t, 0.05 * t, 0])]);
    rig.pinch([0.1, 0.05, 0], 300);
    rig.play(150, (t) => [hand(blendPose(OPEN, PEACE, t), [0.1, 0.05, 0])]);
    rig.play(600, () => [hand(PEACE, [0.1, 0.05, 0])]);
    rig.play(600, () => facing(0.2));
    rig.play(600, (t) => facing(0.2 + 0.2 * t));
    expect(since()).toEqual([]);
    expect(rig.out.indicator).toEqual({ state: 'paused', reason: 'startup' });
    expect(rig.out.cursor).toBeNull();
    expect(rig.events).toEqual([]);
  });

  it('every new machine is paused, with every fact saying "go"', () => {
    for (let i = 0; i < 3; i++) {
      const rig = new Rig();
      rig.facts = { enabled: true, paused: false, emergencyStop: false, confirmRects: [], calibration: CALIBRATION };
      rig.play(300, () => [hand(OPEN)]);
      expect(rig.out.indicator.state).toBe('paused');
      expect(rig.count((c) => !isRelease(c))).toBe(0);
    }
  });

  it('only an explicit resume starts it', () => {
    const rig = new Rig();
    rig.play(300, () => [hand(OPEN)]);
    rig.step([hand(OPEN)], { resume: true });
    rig.play(400, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('facts can only make it safer: a pause or the switch going back to "fine" does not start it again', () => {
    const rig = new Rig();
    rig.engage();
    rig.facts.paused = true;
    expect(rig.step([hand(OPEN)]).indicator).toEqual({ state: 'paused', reason: 'user' });
    rig.facts.paused = false;
    rig.play(500, () => [hand(OPEN)]);
    expect(rig.out.indicator).toEqual({ state: 'paused', reason: 'user' });
    rig.step([hand(OPEN)], { resume: true });
    rig.play(400, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');

    rig.facts.enabled = false;
    expect(rig.step([hand(OPEN)]).indicator).toEqual({ state: 'paused', reason: 'disabled' });
    rig.facts.enabled = true;
    rig.play(500, () => [hand(OPEN)]);
    // Switched back on, it is paused as at a launch.
    expect(rig.out.indicator).toEqual({ state: 'paused', reason: 'startup' });
  });

  it('a resume is refused while anything still says stop', () => {
    const rig = new Rig();
    rig.facts.paused = true;
    rig.play(200, () => [hand(OPEN)], { resume: true });
    expect(rig.out.indicator.state).toBe('paused');
    rig.facts.paused = false;
    rig.facts.enabled = false;
    rig.play(200, () => [hand(OPEN)], { resume: true });
    expect(rig.out.indicator).toEqual({ state: 'paused', reason: 'disabled' });
    expect(rig.count((c) => !isRelease(c))).toBe(0);
  });
});

// ── S1 ───────────────────────────────────────────────────────────────────────────────────────────

describe('S1: a button is never left down', () => {
  it('every path out of a held button lets go FIRST, before anything else in that step', () => {
    type Cause = { name: string; first: OsCommand; act: (rig: Rig) => OsStepOutput };
    for (const { vocabulary, config, press } of VOCABULARIES) {
    const still = (): FrameHand[] => [hand(press, [0.05, 0, 0])];
    const causes: Cause[] = [
      { name: 'the fingers open', first: { op: 'button', button: 'left', down: false }, act: (rig) => rig.play(150, (t) => [hand(blendPose(press, OPEN, t), [0.05 + 0.02 * t, 0, 0])]).find((out) => out.commands.some(leftUp))! },
      { name: 'the hand leaves the box', first: { op: 'button', button: 'left', down: false }, act: (rig) => rig.play(200, (t) => [hand(press, [0.05 + 0.4 * t, 0, 0])]).find((out) => out.phase === 'present')! },
      { name: 'the palm turns away', first: { op: 'button', button: 'left', down: false }, act: (rig) => rig.play(200, (t) => [hand(press, [0.05, 0, 0], { yaw: 100 * t })]).find((out) => out.phase === 'present')! },
      { name: 'the hand vanishes', first: { op: 'release', reason: 'tracking-lost' }, act: (rig) => rig.play(200, () => [], { presence: false }).find((out) => out.phase !== 'dragging')! },
      { name: 'the model loses it', first: { op: 'release', reason: 'tracking-lost' }, act: (rig) => rig.play(500, () => [], { presence: true }).find((out) => out.phase !== 'dragging')! },
      { name: 'pause', first: { op: 'release', reason: 'paused' }, act: (rig) => { rig.facts.paused = true; return rig.step(still()); } },
      { name: 'emergency stop', first: { op: 'release', reason: 'emergency-stop' }, act: (rig) => { rig.facts.emergencyStop = true; return rig.step(still()); } },
      { name: 'the switch goes off', first: { op: 'release', reason: 'disabled' }, act: (rig) => { rig.facts.enabled = false; return rig.step(still()); } },
      { name: 'the daemon goes silent', first: { op: 'release', reason: 'daemon-silent' }, act: (rig) => rig.play(300, () => null).find((out) => out.phase !== 'dragging')! },
      // Added 2026-11-30: the daemon is heard (messages the sanitiser refused) and sends no frame. That is not
      // silence, and it is not a licence to hold: the hand has gone unseen for lostMs.
      { name: 'the daemon talks but sends no usable frame', first: { op: 'release', reason: 'tracking-lost' }, act: (rig) => rig.play(600, () => null, { alive: true }).find((out) => out.phase !== 'dragging')! },
      { name: 'a hand on the real mouse', first: { op: 'release', reason: 'physical-mouse' }, act: (rig) => { rig.injector.physicalAt = rig.at; return rig.step(still()); } },
      { name: 'an elevated window takes the foreground', first: { op: 'release', reason: 'blocked-window' }, act: (rig) => { rig.injector.blocked = true; return rig.step(still()); } },
      { name: 'a display change', first: { op: 'release', reason: 'display-changed' }, act: (rig) => { rig.injector.desktop = TWO; return rig.step(still()); } },
      { name: 'the injector stops reporting', first: { op: 'release', reason: 'deadman' }, act: (rig) => rig.step(still(), { noReport: true }) },
      { name: 'the clock jumps back', first: { op: 'release', reason: 'paused' }, act: (rig) => rig.step(still(), { atMs: rig.at - 60_000 }) },
      { name: 'the time is not a number', first: { op: 'release', reason: 'paused' }, act: (rig) => rig.step(still(), { atMs: Number.NaN }) }
    ];
    expect(causes).toHaveLength(16);
    for (const { name: cause, first, act } of causes) {
      const name = `${vocabulary}: ${cause}`;
      const rig = new Rig(config);
      rig.drag();
      const out = act(rig);
      expect({ name, first: out.commands[0] }).toEqual({ name, first });
      // Nothing is held afterwards, by anyone's account, and that step sends no proof of life.
      expect({ name, held: out.held }).toEqual({ name, held: NOTHING });
      expect({ name, injector: rig.injector.held }).toEqual({ name, injector: NOTHING });
      expect({ name, stream: rig.stream }).toEqual({ name, stream: NOTHING });
      expect(out.commands.some(heartbeat)).toBe(false);
      // The drag is reported over, and as ended by the machine unless the fingers ended it.
      const ended = rig.of('dragEnd');
      expect({ name, ended: ended.length }).toEqual({ name, ended: 1 });
      expect({ name, aborted: ended[0]!.aborted }).toEqual({ name, aborted: cause !== 'the fingers open' });
      expect({ name, edges: rig.edges }).toEqual({ name, edges: ['L+', 'L-'] });
      expect(rig.faults).toEqual([]);
    }
    }
  });

  it('the same for a zoom: every path out releases Ctrl first', () => {
    type Cause = { name: string; first: OsCommand; act: (rig: Rig) => OsStepOutput };
    const causes: Cause[] = [
      { name: 'pause', first: { op: 'release', reason: 'paused' }, act: (rig) => { rig.facts.paused = true; return rig.step(facing(0.35)); } },
      { name: 'emergency stop', first: { op: 'release', reason: 'emergency-stop' }, act: (rig) => { rig.facts.emergencyStop = true; return rig.step(facing(0.35)); } },
      { name: 'the switch goes off', first: { op: 'release', reason: 'disabled' }, act: (rig) => { rig.facts.enabled = false; return rig.step(facing(0.35)); } },
      { name: 'the daemon goes silent', first: { op: 'release', reason: 'daemon-silent' }, act: (rig) => rig.play(300, () => null).find((out) => out.phase !== 'zooming')! },
      { name: 'both hands vanish', first: { op: 'release', reason: 'tracking-lost' }, act: (rig) => rig.play(200, () => [], { presence: false }).find((out) => out.phase !== 'zooming')! },
      { name: 'a hand on the real mouse', first: { op: 'release', reason: 'physical-mouse' }, act: (rig) => { rig.injector.physicalAt = rig.at; return rig.step(facing(0.35)); } },
      { name: 'an elevated window takes the foreground', first: { op: 'release', reason: 'blocked-window' }, act: (rig) => { rig.injector.blocked = true; return rig.step(facing(0.35)); } },
      { name: 'a hand turns away', first: { op: 'ctrl', down: false }, act: (rig) => rig.play(100, () => [facing(0.35)[0]!, hand(OPEN, [-0.175, 0, 0], { id: 2, chirality: 'left' })]).find((out) => out.phase !== 'zooming')! }
    ];
    for (const { name, first, act } of causes) {
      const rig = new Rig();
      zooming(rig);
      const out = act(rig);
      expect({ name, first: out.commands[0] }).toEqual({ name, first });
      expect(out.commands.some(heartbeat)).toBe(false);
      expect({ name, held: rig.injector.held }).toEqual({ name, held: NOTHING });
      expect({ name, edges: rig.edges }).toEqual({ name, edges: ['C+', 'C-'] });
      expect(out.events).toContainEqual({ type: 'zoomEnd' });
      expect(rig.faults).toEqual([]);
    }
  });

  it('a pinch held ten seconds while the hand leaves the frame ends with the button up', () => {
    const leaving: { name: string; gone: (t: number) => { hands: FrameHand[]; presence: boolean }; withinMs: number }[] = [
      // The hand is simply no longer in the frames, and depth agrees nothing is there.
      { name: 'vanishes, nothing in the volume', gone: () => ({ hands: [], presence: false }), withinMs: DEFAULT_OS_CONFIG.goneMs + FRAME },
      // The model stops reporting it though depth still sees a blob: coasted for lostMs, and no longer.
      { name: 'vanishes, depth still sees something', gone: () => ({ hands: [], presence: true }), withinMs: DEFAULT_OS_CONFIG.lostMs + FRAME },
      // It slides out through the side of the box, still pinched, and on out of shot.
      { name: 'slides out of the box', gone: (t) => ({ hands: t < 0.05 ? [hand(PINCH, [0.05 + 8 * t, 0, 0])] : [], presence: false }), withinMs: 500 }
    ];
    for (const { name, gone, withinMs } of leaving) {
      const rig = new Rig();
      rig.engage();
      rig.play(100, (t) => [hand(closing(t))]);
      // Three seconds held and dragged...
      rig.play(3000, (t) => [hand(PINCH, [0.05 * t, 0, 0])]);
      expect(rig.injector.held.left).toBe(true);
      const leftAt = rig.at;
      // ...and seven more with the hand gone, the "pinch" never having opened.
      const count = Math.round(7000 / FRAME);
      for (let i = 0; i < count; i++) {
        const { hands, presence } = gone(i / (count - 1));
        rig.step(hands, { presence });
      }
      expect({ name, held: rig.injector.held }).toEqual({ name, held: NOTHING });
      expect({ name, belief: rig.out.held }).toEqual({ name, belief: NOTHING });
      expect({ name, edges: rig.edges }).toEqual({ name, edges: ['L+', 'L-'] });
      const upAt = rig.sent.find((entry) => entry.at > leftAt && (leftUp(entry.command) || isRelease(entry.command)))!.at;
      expect(upAt - leftAt).toBeLessThanOrEqual(withinMs);
      // And when the hand comes back, still pinched, nothing is pressed until it has opened.
      rig.play(600, () => [hand(PINCH, [0, 0, 0], { id: 9 })]);
      expect({ name, edges: rig.edges }).toEqual({ name, edges: ['L+', 'L-'] });
      expect(rig.faults).toEqual([]);
    }
  });

  it('ONE HUNDRED click cycles give exactly one hundred downs and one hundred ups, strictly alternating', () => {
    for (const { vocabulary, config, press } of VOCABULARIES) for (const noise of [0, 0.002, 0.005]) {
      const noiseM = noise;
      const closing = (t: number): HandPose => blendPose(OPEN, press, t);
      const opening = (t: number): HandPose => blendPose(press, OPEN, t);
      const PINCH = press;
      const rig = new Rig(config);
      const rng = mulberry32(100);
      const noisy: MetricHandOptions = { noiseM, rng };
      rig.step([hand(OPEN, [0, 0, 0], noisy)], { resume: true });
      rig.play(400, () => [hand(OPEN, [0, 0, 0], noisy)]);
      for (let cycle = 0; cycle < 100; cycle++) {
        // A different place, a different rhythm and a different hold every time.
        const at: Vec3Tuple = [(rng() * 2 - 1) * 0.1, (rng() * 2 - 1) * 0.08, 0];
        const closeMs = 70 + rng() * 130;
        const holdMs = 30 + rng() * 200;
        rig.play(250, () => [hand(OPEN, at, noisy)]);
        rig.play(closeMs, (t) => [hand(closing(t), at, noisy)]);
        rig.play(holdMs, () => [hand(PINCH, at, noisy)]);
        rig.play(closeMs, (t) => [hand(opening(t), at, noisy)]);
        rig.play(350, () => [hand(OPEN, at, noisy)]);
      }
      expect({ vocabulary, noiseM, downs: rig.count(leftDown) }).toEqual({ vocabulary, noiseM, downs: 100 });
      expect({ vocabulary, noiseM, ups: rig.count(leftUp) }).toEqual({ vocabulary, noiseM, ups: 100 });
      expect(rig.edges).toEqual(Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? 'L+' : 'L-')));
      expect(rig.faults).toEqual([]);
      // In the command stream itself: a down, then an up, a hundred times, and no release had to step in.
      const order = rig.sent.map((entry) => entry.command).filter((c) => leftDown(c) || leftUp(c)).map((c) => (leftDown(c) ? 'D' : 'U')).join('');
      expect(order).toBe('DU'.repeat(100));
      // The only release in the whole session is the one every new machine opens with.
      expect(rig.sent.filter((entry) => isRelease(entry.command)).map((entry) => (entry.command as { reason: string }).reason)).toEqual(['paused']);
      expect(rig.sent[0]!.command).toEqual({ op: 'release', reason: 'paused' });
      expect(rig.count((c) => c.op === 'button' && c.button === 'right')).toBe(0);
      expect(rig.injector.held).toEqual(NOTHING);
    }
  });

  it('the daemon going silent mid-drag releases within 200 ms of frame time; nothing is held across the gap, and nothing is pressed on return without a fresh open hand', () => {
    expect(DAEMON_SILENCE_MS).toBe(200);
    const rig = new Rig();
    rig.drag();
    const lastFrame = rig.at;
    // No more frames. Main's timer keeps calling, every 50 ms and then a millisecond before the limit.
    for (const dt of [50, 50, 50, 49]) {
      const out = rig.stepAfter(dt, null);
      // Still inside the 200 ms: nothing is released, nothing moves, and it keeps saying it is alive.
      expect(out.commands).toEqual([{ op: 'heartbeat' }]);
      expect(out.phase).toBe('dragging');
    }
    expect(rig.at - lastFrame).toBe(199);
    const out = rig.stepAfter(1, null);
    expect(rig.at - lastFrame).toBe(200);
    expect(out.commands).toEqual([{ op: 'release', reason: 'daemon-silent' }]);
    // Since 2026-11-30 that is not a pause: it is the reason the hand is not driving.
    expect(out.indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
    expect(out.held).toEqual(NOTHING);
    expect(out.pointerHand).toBeNull();
    expect(out.cursor).toBeNull();
    expect(rig.injector.held).toEqual(NOTHING);
    expect(rig.of('dragEnd')).toEqual([expect.objectContaining({ aborted: true })]);

    // ACROSS THE GAP: five seconds of nothing. One release was sent, at the edge, and nothing since; nothing
    // is believed held, and no heartbeat claims otherwise.
    const gap = rig.mark();
    for (let i = 0; i < 100; i++) {
      const tick = rig.stepAfter(50, null);
      expect(tick.indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
      expect(tick.held).toEqual(NOTHING);
    }
    expect(gap()).toEqual([]);
    expect(rig.stream).toEqual(NOTHING);

    // ON RETURN: the frames come back with the hand exactly as it was, STILL PINCHED, in the box, palm to the
    // screen. Nobody resumes anything. It comes in by the ordinary route (it engages after the dwell), and the
    // pinch it is holding presses nothing, however long it is held and wherever it is carried.
    const back = rig.mark();
    const first = rig.step([hand(PINCH, [0.05, 0, 0])]);
    expect(first.indicator).toEqual({ state: 'present', reason: 'settling' });
    expect(first.commands).toEqual([]);
    rig.play(1500, () => [hand(PINCH, [0.05, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
    rig.play(600, (t) => [hand(PINCH, [0.05 + 0.05 * t, 0.02 * t, 0])]);
    expect(back().some((command) => command.op === 'button' || command.op === 'ctrl' || command.op === 'release')).toBe(false);
    expect(rig.edges).toEqual(['L+', 'L-']);
    // It lets go of the "pinch" without that being a click either...
    rig.play(100, (t) => [hand(opening(t), [0.1, 0.02, 0])]);
    rig.play(300, () => [hand(OPEN, [0.1, 0.02, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    // ...and now that an open hand has been seen, a fresh tap is a click. No resume was ever needed.
    rig.pinch([0.1, 0.02, 0]);
    rig.play(200, () => [hand(OPEN, [0.1, 0.02, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-', 'L+', 'L-']);
    expect(rig.faults).toEqual([]);
    expect(rig.sent.filter((entry) => isRelease(entry.command)).map((entry) => (entry.command as { reason: string }).reason)).toEqual(['paused', 'daemon-silent']);
  });

  it('silence is silence even when a frame finally arrives: a quarter of a second of nothing is not excused by what follows', () => {
    const rig = new Rig();
    rig.drag();
    const out = rig.stepAfter(250, [hand(PINCH, [0.05, 0, 0])]);
    expect(out.commands).toEqual([{ op: 'release', reason: 'daemon-silent' }]);
    expect(out.held).toEqual(NOTHING);
    // The frame that ended the silence is a stranger's first frame: seen, not engaged, and holding nothing.
    expect(out.indicator.state).toBe('present');
    expect(out.cursor).toBeNull();
    expect(rig.injector.held).toEqual(NOTHING);
    // And the pinch it carries, held on, is not pressed again.
    rig.play(1000, () => [hand(PINCH, [0.05, 0, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('resumed with a daemon that never speaks, it reads silent inside 200 ms, lets go, and needs no second resume when the frames come', () => {
    const rig = new Rig();
    rig.stepAfter(10, null, { resume: true });
    expect(rig.out.indicator.state).not.toBe('paused');
    rig.stepAfter(150, null);
    expect(rig.out.indicator.reason).not.toBe('daemon-silent');
    rig.stepAfter(50, null);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
    expect(rig.out.commands).toEqual([{ op: 'release', reason: 'daemon-silent' }]);
    // The daemon starts talking. The hand engages, and a tap clicks.
    rig.play(500, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('silence does not un-halt anything: paused stays paused and stopped stays stopped through it and after it', () => {
    const paused = new Rig();
    paused.engage();
    paused.facts.paused = true;
    paused.step([hand(OPEN)]);
    paused.facts.paused = false;
    for (let i = 0; i < 20; i++) paused.stepAfter(50, null);
    expect(paused.out.indicator).toEqual({ state: 'paused', reason: 'user' });
    paused.play(600, () => [hand(OPEN)]);
    paused.pinch();
    expect(paused.out.indicator).toEqual({ state: 'paused', reason: 'user' });
    expect(paused.count(anyDown)).toBe(0);

    const stopped = new Rig();
    stopped.drag();
    stopped.facts.emergencyStop = true;
    stopped.step([hand(PINCH, [0.05, 0, 0])]);
    stopped.facts.emergencyStop = false;
    for (let i = 0; i < 20; i++) stopped.stepAfter(50, null);
    stopped.play(600, () => [hand(OPEN)]);
    stopped.pinch();
    expect(stopped.out.indicator).toEqual({ state: 'stopped', reason: 'emergency-stop' });
    expect(stopped.edges).toEqual(['L+', 'L-']);
  });

  it('liveness is "a message arrived": refused messages are not silence, and still hold nothing past lostMs', () => {
    const rig = new Rig();
    rig.drag();
    const from = rig.at;
    // The daemon keeps talking, sixty times a second, and not one message survives the sanitiser.
    const outs = rig.play(2000, () => null, { alive: true });
    expect(outs.some((out) => out.indicator.reason === 'daemon-silent')).toBe(false);
    const letGo = outs.findIndex((out) => out.commands.some(isRelease));
    expect(outs[letGo]!.commands).toEqual([{ op: 'release', reason: 'tracking-lost' }]);
    // Coasted for lostMs, like a hand the model dropped, and not a frame longer.
    for (const out of outs.slice(0, letGo)) expect(out.commands).toEqual([{ op: 'heartbeat' }]);
    const heldFor = (letGo + 1) * FRAME;
    expect(heldFor).toBeGreaterThanOrEqual(DEFAULT_OS_CONFIG.lostMs - FRAME);
    expect(heldFor).toBeLessThanOrEqual(DEFAULT_OS_CONFIG.lostMs + 2 * FRAME);
    expect(rig.at - from).toBeGreaterThan(1900);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'no-hand' });
    expect(rig.out.held).toEqual(NOTHING);
    expect(rig.injector.held).toEqual(NOTHING);
    // The moment it truly stops, that is silence.
    rig.stepAfter(DAEMON_SILENCE_MS, null);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
  });

  it('one bad second does not switch hands off: what recording A did to the old machine, and what happens now', () => {
    // 2026-11-30, recording A: for 111 frames a second hand with an impossible size voided every frame; the
    // machine read silence, paused, and stayed paused for the rest of the session. Now the frames survive with
    // that hand dropped (test/hand-frame.test.ts), and even a second of messages refused WHOLE costs only that second.
    const rig = new Rig();
    rig.engage();
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-']);
    rig.play(300, () => [hand(OPEN)]);
    rig.play(1000, () => null, { alive: true });
    expect(rig.out.indicator.state).toBe('present');
    // The frames are back. Nobody touches anything.
    rig.play(500, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');
    rig.pinch();
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.edges).toEqual(['L+', 'L-', 'L+', 'L-']);
    // Nor does a second of true silence, which the old machine also latched on.
    for (let i = 0; i < 20; i++) rig.stepAfter(50, null);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'daemon-silent' });
    rig.play(500, () => [hand(OPEN)]);
    rig.pinch();
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.edges).toEqual(['L+', 'L-', 'L+', 'L-', 'L+', 'L-']);
    expect(rig.faults).toEqual([]);
  });

  it('presence without hands is a dropped model frame: it coasts, and does not release until lostMs', () => {
    expect(DEFAULT_OS_CONFIG.lostMs).toBe(300);
    const rig = new Rig();
    rig.drag();
    const cursor = { ...rig.injector.cursor };
    const lastSeen = rig.at;
    let released: number | null = null;
    for (let i = 0; i < 40 && released === null; i++) {
      const out = rig.step([], { presence: true });
      if (rig.at - lastSeen < DEFAULT_OS_CONFIG.lostMs) {
        // COAST: no release, no movement, the button still down, and proof of life every frame.
        expect(out.commands).toEqual([{ op: 'heartbeat' }]);
        expect(out.phase).toBe('dragging');
        expect(rig.injector.held.left).toBe(true);
        expect(rig.injector.cursor).toEqual(cursor);
      } else {
        expect(out.commands).toEqual([{ op: 'release', reason: 'tracking-lost' }]);
        released = rig.at - lastSeen;
      }
    }
    expect(released).not.toBeNull();
    expect(released!).toBeGreaterThanOrEqual(DEFAULT_OS_CONFIG.lostMs);
    expect(released!).toBeLessThan(DEFAULT_OS_CONFIG.lostMs + FRAME + 1e-6);
    expect(rig.injector.held).toEqual(NOTHING);
    expect(rig.out.indicator.state).toBe('present');
  });

  it('a drag survives dropped model frames shorter than lostMs, and carries on from where it was', () => {
    const rig = new Rig();
    rig.drag();
    for (const dropMs of [17, 100, 250]) {
      const before = { ...rig.injector.cursor };
      rig.play(dropMs, () => [], { presence: true });
      expect(rig.injector.cursor).toEqual(before);
      rig.play(200, () => [hand(PINCH, [0.05, 0, 0])]);
      expect({ dropMs, phase: rig.out.phase }).toEqual({ dropMs, phase: 'dragging' });
    }
    expect(rig.edges).toEqual(['L+']);
    rig.play(200, (t) => [hand(PINCH, [0.05 + 0.03 * t, 0, 0])]);
    expect(rig.injector.cursor.x).toBeGreaterThan(960);
    rig.play(100, (t) => [hand(opening(t), [0.08, 0, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.of('dragEnd')[0]!.aborted).toBe(false);
  });

  it('when depth agrees nothing is there (presence false), it lets go far sooner than lostMs', () => {
    const rig = new Rig();
    rig.drag();
    const lastSeen = rig.at;
    const outs = rig.play(200, () => [], { presence: false });
    const released = outs.findIndex((out) => out.commands.some(isRelease));
    expect(outs[released]!.commands[0]).toEqual({ op: 'release', reason: 'tracking-lost' });
    const after = (released + 1) * FRAME;
    expect(after).toBeGreaterThanOrEqual(DEFAULT_OS_CONFIG.goneMs);
    expect(after).toBeLessThanOrEqual(DEFAULT_OS_CONFIG.goneMs + FRAME);
    expect(rig.at).toBeGreaterThan(lastSeen);
  });

  it('a heartbeat goes out every step while anything is held, frames and ticks alike, and never otherwise', () => {
    const rig = new Rig();
    const check = (outs: OsStepOutput[]): void => {
      for (const out of outs) {
        const beats = out.commands.filter(heartbeat).length;
        const holding = out.held.left || out.held.ctrl;
        expect(beats).toBe(holding ? 1 : 0);
        if (holding) expect(out.commands.at(-1)).toEqual({ op: 'heartbeat' });
      }
    };
    check([rig.step([hand(OPEN)], { resume: true })]);
    check(rig.play(400, () => [hand(OPEN)]));
    check(rig.play(100, (t) => [hand(closing(t))]));
    check(rig.play(300, (t) => [hand(PINCH, [0.05 * t, 0, 0])]));
    expect(rig.out.held.left).toBe(true);
    // Ticks with no frame, and dropped model frames: still held, still beating.
    check([rig.stepAfter(20, null), rig.stepAfter(20, null)]);
    check(rig.play(100, () => [], { presence: true }));
    check(rig.play(100, () => [hand(PINCH, [0.05, 0, 0])]));
    check(rig.play(100, (t) => [hand(opening(t), [0.05, 0, 0])]));
    check(rig.play(200, () => [hand(OPEN, [0.05, 0, 0])]));
    expect(rig.out.held).toEqual(NOTHING);
    // The gap between two beats never exceeds the injector's dead-man while a frame or a tick is arriving.
    const beats = rig.sent.filter((entry) => heartbeat(entry.command)).map((entry) => entry.at);
    for (let i = 1; i < beats.length; i++) expect(beats[i]! - beats[i - 1]!).toBeLessThan(INJECT_DEADMAN_MS);
    expect(beats.length).toBeGreaterThan(30);
  });

  it('a display change mid-drag lets go, and the pointer comes back on the new layout', () => {
    const rig = new Rig();
    rig.drag();
    rig.injector.desktop = TWO;
    const out = rig.step([hand(PINCH, [0.05, 0, 0])]);
    expect(out.commands).toEqual([{ op: 'release', reason: 'display-changed' }]);
    rig.play(100, (t) => [hand(opening(t), [0.05, 0, 0])]);
    rig.play(400, () => [hand(OPEN, [0.05, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
    // Far to the left: on the two-display desk the cursor stops at x = -1920, where the portrait panel used to begin.
    rig.play(900, (t) => [hand(OPEN, [0.05 - 0.29 * t, 0, 0])]);
    rig.play(300, () => [hand(OPEN, [-0.24, 0, 0])]);
    expect(rig.injector.cursor.x).toBe(-1920);
    for (const { command } of rig.sent) if (isMove(command)) expect(onDesktop(command, DESK)).toBe(true);
  });

  it('with no injector report nothing is driven at all', () => {
    const rig = new Rig();
    rig.step([hand(OPEN)], { resume: true, noReport: true });
    const since = rig.mark();
    rig.play(400, (t) => [hand(OPEN, [0.05 * t, 0, 0])], { noReport: true });
    rig.play(100, (t) => [hand(closing(t), [0.05, 0, 0])], { noReport: true });
    rig.play(200, () => [hand(PINCH, [0.05, 0, 0])], { noReport: true });
    expect(since()).toEqual([]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'no-injector' });
  });

  it('time: a tick stamped a few milliseconds before the last frame is not a fault, a clock that jumps back is', () => {
    const rig = new Rig();
    rig.drag();
    const out = rig.step(null, { atMs: rig.at - 5 });
    expect(out.commands).toEqual([{ op: 'heartbeat' }]);
    expect(out.phase).toBe('dragging');
    const jumped = rig.step([hand(PINCH, [0.05, 0, 0])], { atMs: rig.at - 60_000 });
    expect(jumped.commands).toEqual([{ op: 'release', reason: 'paused' }]);
    expect(jumped.indicator).toEqual({ state: 'paused', reason: 'clock' });
    // On the new clock it can be resumed and works as before.
    const rebased = new Rig();
    rebased.drag();
    rebased.at -= 60_000;
    rebased.step([hand(PINCH, [0.05, 0, 0])]);
    expect(rebased.out.indicator).toEqual({ state: 'paused', reason: 'clock' });
    rebased.step([hand(OPEN, [0.05, 0, 0])], { resume: true });
    rebased.play(400, () => [hand(OPEN, [0.05, 0, 0])]);
    expect(rebased.out.phase).toBe('engaged');
    rebased.pinch([0.05, 0, 0]);
    expect(rebased.edges).toEqual(['L+', 'L-', 'L+', 'L-']);
  });

  it('fingertips nothing can vouch for neither press nor let go; unvouched for longer than lostMs, the button comes up', () => {
    // Unsure in 3D (the fingertips' confidence under minTipConf) AND no clear picture to decide from instead
    // (the hand is cut by the edge of the frame): the aperture is not believed.
    const unsure: MetricHandOptions = { tipConf: 0.1, pictureOff: true };
    // A "pinch" seen only through fingertips nothing believes presses nothing.
    const blind = new Rig();
    blind.engage();
    blind.play(100, (t) => [hand(closing(t), [0, 0, 0], unsure)]);
    blind.play(400, () => [hand(PINCH, [0, 0, 0], unsure)]);
    expect(blind.count(anyButton)).toBe(0);

    // A real pinch whose fingertips are then hidden for 150 ms stays down, even though the hidden tips read as open.
    const rig = new Rig();
    rig.engage();
    rig.play(100, (t) => [hand(closing(t))]);
    rig.play(100, () => [hand(PINCH)]);
    rig.play(150, () => [hand(OPEN, [0, 0, 0], unsure)]);
    expect(rig.out.phase).toBe('down');
    expect(rig.edges).toEqual(['L+']);
    // Hidden for longer than lostMs: nobody can vouch for the pinch any more.
    const outs = rig.play(300, () => [hand(PINCH, [0, 0, 0], unsure)]);
    const let_go = outs.find((out) => out.commands.some(isRelease))!;
    expect(let_go.commands[0]).toEqual({ op: 'release', reason: 'tracking-lost' });
    expect(rig.injector.held).toEqual(NOTHING);
  });

  it('a doubtful 3D sample does not blind it: with a clear picture, a tap presses and LETS GO on the picture alone', () => {
    // Recording A, 2026-11-30: the lift failing its bone check, so the hand arrived at conf 0.49, its
    // fingertips at 0.20 and on unmeasured depth. Ten clean pinches pressed nothing. The picture was fine.
    const doubtful: MetricHandOptions = { conf: 0.49, tipConf: 0.2, depthValid: false };
    const rig = new Rig();
    rig.engage([0, 0, 0], doubtful);
    for (let cycle = 0; cycle < 10; cycle++) {
      rig.play(100, (t) => [hand(closing(t), [0, 0, 0], doubtful)]);
      rig.play(120, () => [hand(PINCH, [0, 0, 0], doubtful)]);
      expect(rig.injector.held.left).toBe(true);
      rig.play(100, (t) => [hand(opening(t), [0, 0, 0], doubtful)]);
      rig.play(300, () => [hand(OPEN, [0, 0, 0], doubtful)]);
      expect(rig.injector.held).toEqual(NOTHING);
    }
    expect(rig.edges).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'L+' : 'L-')));
    expect(rig.faults).toEqual([]);

    // The same doubtful hand with NO clear picture is the garbage the two floors exist for: ignored whole.
    const cut = new Rig();
    cut.step([hand(OPEN, [0, 0, 0], { ...doubtful, pictureOff: true })], { resume: true });
    cut.play(400, () => [hand(OPEN, [0, 0, 0], { ...doubtful, pictureOff: true })]);
    expect(cut.out.pointerHand).toBeNull();
    cut.play(100, (t) => [hand(closing(t), [0, 0, 0], { ...doubtful, pictureOff: true })]);
    cut.play(400, () => [hand(PINCH, [0, 0, 0], { ...doubtful, pictureOff: true })]);
    expect(cut.count(anyButton)).toBe(0);
  });

  it('a drag held on the picture is let go when the picture stops being clear and nothing else vouches for it', () => {
    const doubtful: MetricHandOptions = { conf: 0.9, tipConf: 0.2, depthValid: false };
    const rig = new Rig();
    rig.engage([0, 0, 0], doubtful);
    rig.play(100, (t) => [hand(closing(t), [0, 0, 0], doubtful)]);
    rig.play(300, (t) => [hand(PINCH, [0.05 * t, 0, 0], doubtful)]);
    expect(rig.out.phase).toBe('dragging');
    // The hand slides half out of shot: the picture can no longer decide, and the 3D tips never could.
    const outs = rig.play(600, () => [hand(PINCH, [0.05, 0, 0], { ...doubtful, pictureOff: true })]);
    const letGo = outs.findIndex((out) => out.commands.some(isRelease));
    expect(outs[letGo]!.commands[0]).toEqual({ op: 'release', reason: 'tracking-lost' });
    expect((letGo + 1) * FRAME).toBeLessThanOrEqual(DEFAULT_OS_CONFIG.lostMs + 2 * FRAME);
    expect(rig.injector.held).toEqual(NOTHING);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });
});

// ── S3 ───────────────────────────────────────────────────────────────────────────────────────────

describe('S3: the emergency stop latches', () => {
  it('latches across re-engagement attempts: nothing but an explicit re-arm clears it', () => {
    const rig = new Rig();
    rig.drag();
    rig.facts.emergencyStop = true;
    const out = rig.step([hand(PINCH, [0.05, 0, 0])]);
    expect(out.commands).toEqual([{ op: 'release', reason: 'emergency-stop' }]);
    expect(out.indicator).toEqual({ state: 'stopped', reason: 'emergency-stop' });
    // The hotkey is let go. The latch is not.
    rig.facts.emergencyStop = false;
    const since = rig.mark();

    // Everything a hand, a voice or the rest of the program could try, short of the re-arm.
    rig.play(300, () => [hand(OPEN)], { resume: true });
    rig.pinch();
    rig.play(200, () => [], { presence: false });
    rig.play(500, () => [hand(OPEN)], { resume: true });
    rig.pinch();
    rig.facts.paused = true;
    rig.step([hand(OPEN)]);
    rig.facts.paused = false;
    rig.step([hand(OPEN)], { resume: true });
    rig.facts.enabled = false;
    rig.step([hand(OPEN)]);
    rig.facts.enabled = true;
    rig.play(500, () => [hand(OPEN)], { resume: true });
    rig.pinch();
    rig.play(300, () => null);
    rig.play(500, () => [hand(OPEN)], { resume: true });
    expect(rig.out.indicator).toEqual({ state: 'stopped', reason: 'emergency-stop' });
    // In all of that it said nothing to the injector but "let go".
    expect(since().every(isRelease)).toBe(true);
    expect(rig.edges).toEqual(['L+', 'L-']);

    // The re-arm clears the latch and leaves it PAUSED, even when a resume rides along with it.
    rig.step([hand(OPEN)], { rearm: true, resume: true });
    expect(rig.out.indicator).toEqual({ state: 'paused', reason: 'rearmed' });
    rig.play(300, () => [hand(OPEN)]);
    expect(rig.out.indicator.state).toBe('paused');
    // And then, separately, a resume starts it.
    rig.step([hand(OPEN)], { resume: true });
    rig.play(400, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-', 'L+', 'L-']);
  });

  it('a re-arm while the stop is still being pressed does nothing', () => {
    const rig = new Rig();
    rig.engage();
    rig.facts.emergencyStop = true;
    rig.step([hand(OPEN)]);
    rig.play(200, () => [hand(OPEN)], { rearm: true, resume: true });
    expect(rig.out.indicator.state).toBe('stopped');
  });

  it('a stop hit while paused, or before anything has run, still latches', () => {
    const rig = new Rig();
    rig.facts.emergencyStop = true;
    rig.step([hand(OPEN)]);
    rig.facts.emergencyStop = false;
    rig.play(300, () => [hand(OPEN)], { resume: true });
    expect(rig.out.indicator.state).toBe('stopped');
    expect(rig.count((c) => !isRelease(c))).toBe(0);
  });

  it('a re-arm is not a resume, and with nothing latched it is nothing', () => {
    const rig = new Rig();
    rig.play(200, () => [hand(OPEN)], { rearm: true });
    expect(rig.out.indicator).toEqual({ state: 'paused', reason: 'startup' });
  });
});

// ── S4 ───────────────────────────────────────────────────────────────────────────────────────────

describe('S4: the real mouse wins', () => {
  it('a physical mouse movement yields the pointer for one second, and lets go', () => {
    expect(DEFAULT_OS_CONFIG.yieldMs).toBe(1000);
    const rig = new Rig();
    rig.drag();
    // A hand takes the real mouse and drags the cursor somewhere else entirely.
    const movedAt = rig.at;
    rig.injector.physicalAt = movedAt;
    rig.injector.cursor = { x: -1500, y: 700 };
    const out = rig.step([hand(PINCH, [0.05, 0, 0])]);
    expect(out.commands).toEqual([{ op: 'release', reason: 'physical-mouse' }]);
    expect(out.indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
    expect(rig.injector.held).toEqual(NOTHING);

    // For the rest of the second the hand can do what it likes: nothing is sent.
    const since = rig.mark();
    let yielded = 0;
    while (rig.at + FRAME - movedAt < DEFAULT_OS_CONFIG.yieldMs) {
      const t = (rig.at - movedAt) / 1000;
      const pose = Math.floor(t * 4) % 2 === 0 ? OPEN : PINCH;
      const during = rig.step([hand(pose, [0.05 + 0.1 * Math.sin(t * 6), 0.05 * Math.cos(t * 6), 0])]);
      expect(during.commands).toEqual([]);
      expect(during.indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
      yielded += 1;
    }
    expect(yielded).toBeGreaterThan(55);
    expect(since()).toEqual([]);

    // After the second, the same hand engages again, on the cursor where the MOUSE left it.
    rig.play(600, () => [hand(OPEN, [0.05, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
    expect(rig.out.cursor).toEqual({ x: -1500, y: 700 });
    expect(rig.count(isMove) > 0 && rig.injector.cursor.x === -1500).toBe(true);
    rig.pinch([0.05, 0, 0]);
    expect(rig.of('press').at(-1)).toEqual({ type: 'press', x: -1500, y: 700, count: 1 });
  });

  it('the same stamp is one movement, not a standing order; a newer stamp is another hand on the mouse', () => {
    const rig = new Rig();
    rig.engage();
    rig.injector.physicalAt = rig.at;
    rig.step([hand(OPEN)]);
    expect(rig.out.indicator.reason).toBe('physical-mouse');
    rig.play(1500, () => [hand(OPEN)]);
    // The stamp is still in every report, and it is not yielding any more.
    expect(rig.injector.physicalAt).not.toBeNull();
    expect(rig.out.phase).toBe('engaged');
    rig.injector.physicalAt = rig.at;
    expect(rig.step([hand(OPEN)]).indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
    // While the mouse keeps moving, the second keeps restarting.
    for (let i = 0; i < 120; i++) {
      rig.injector.physicalAt = rig.at;
      expect(rig.step([hand(OPEN)]).phase).toBe('present');
    }
    rig.play(900, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('present');
    rig.play(400, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');
  });

  it('a newer stamp yields whatever the two clocks think of each other; only history from before the machine is ignored', () => {
    // The injector's clock is five seconds behind: by arithmetic the movement is "old". It is still NEW.
    const behind = new Rig();
    behind.engage();
    behind.injector.physicalAt = behind.at - 9000;
    behind.step([hand(OPEN)]);
    behind.injector.physicalAt = behind.at - 5000;
    expect(behind.step([hand(OPEN)]).indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
    behind.play(900, () => [hand(OPEN)]);
    expect(behind.out.phase).toBe('present');
    behind.play(500, () => [hand(OPEN)]);
    expect(behind.out.phase).toBe('engaged');

    // The injector's clock is ahead: the stamp is in the future. Still a hand on the mouse.
    const ahead = new Rig();
    ahead.engage();
    ahead.injector.physicalAt = ahead.at + 3000;
    expect(ahead.step([hand(OPEN)]).indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
    ahead.play(1500, () => [hand(OPEN)]);
    expect(ahead.out.phase).toBe('engaged');

    // The very first report already carries a stamp from an hour ago: nobody is on the mouse.
    const history = new Rig();
    history.injector.physicalAt = history.at - 3_600_000;
    history.engage();
    expect(history.out.phase).toBe('engaged');
  });

  it('does not wait for the camera: a report on a timer tick, with no frame, lets go at once', () => {
    const rig = new Rig();
    rig.drag();
    rig.injector.physicalAt = rig.at;
    const out = rig.stepAfter(5, null);
    expect(out.commands).toEqual([{ op: 'release', reason: 'physical-mouse' }]);
    expect(rig.injector.held).toEqual(NOTHING);
  });

  it('a mouse movement seen while paused still counts when it is resumed inside the second', () => {
    const rig = new Rig();
    rig.step([hand(OPEN)]);
    rig.injector.physicalAt = rig.at;
    rig.step([hand(OPEN)]);
    rig.step([hand(OPEN)], { resume: true });
    rig.play(600, () => [hand(OPEN)]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'physical-mouse' });
    rig.play(600, () => [hand(OPEN)]);
    expect(rig.out.phase).toBe('engaged');
  });
});

// ── S6 ───────────────────────────────────────────────────────────────────────────────────────────

describe('S6: a gesture never approves', () => {
  const around = (p: Point, half = 150): PixelRect => ({ x: p.x - half, y: p.y - half, width: half * 2, height: half * 2 });
  const inside = (p: Point, rect: PixelRect): boolean => p.x >= rect.x && p.x <= rect.x + rect.width && p.y >= rect.y && p.y <= rect.y + rect.height;

  it('no down inside a confirmation rectangle: a pinch over a confirmation window presses nothing, and says so', () => {
    const rig = new Rig();
    rig.engage();
    rig.facts.confirmRects = [around(rig.injector.cursor)];
    rig.pinch([0, 0, 0], 300);
    rig.play(200, () => [hand(OPEN)]);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.of('misfireSuppressed')).toEqual([{ type: 'misfireSuppressed', gesture: 'left', reason: 'confirmation-window' }]);
    expect(rig.of('press')).toEqual([]);
    // Twice more, to be sure it is not a one-off.
    rig.pinch();
    rig.play(200, () => [hand(OPEN)]);
    rig.pinch();
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.of('misfireSuppressed')).toHaveLength(3);
  });

  it('no down inside a confirmation rectangle: a swallowed pinch carried OUT of the window does not press on the way', () => {
    const rig = new Rig();
    rig.engage();
    const rect = around(rig.injector.cursor, 60);
    rig.facts.confirmRects = [rect];
    rig.play(100, (t) => [hand(closing(t))]);
    // Still pinched, the hand moves 8 cm: the cursor follows it out of the rectangle.
    rig.play(500, (t) => [hand(PINCH, [0.08 * t, 0, 0])]);
    rig.play(300, () => [hand(PINCH, [0.08, 0, 0])]);
    expect(inside(rig.injector.cursor, rect)).toBe(false);
    expect(rig.count(anyButton)).toBe(0);
    // Opened and pinched again out here, it is an ordinary click.
    rig.play(100, (t) => [hand(opening(t), [0.08, 0, 0])]);
    rig.play(200, () => [hand(OPEN, [0.08, 0, 0])]);
    rig.pinch([0.08, 0, 0]);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  it('no down inside a confirmation rectangle: not by the rewind either, when the hand drifted out but the click would land back in', () => {
    const rig = new Rig();
    rig.engage();
    const aim = { ...rig.injector.cursor };
    // The window covers the aim and ends 30 px to its right.
    const rect: PixelRect = { x: aim.x - 200, y: aim.y - 200, width: 230, height: 400 };
    rig.facts.confirmRects = [rect];
    // A slow pinch with 25 mm of drift: the cursor leaves the window before contact, and the rewind would put it back.
    const outs = rig.play(300, (t) => [hand(closing(t), [0.025 * t, 0, 0])]);
    expect(outs.some((out) => out.cursor !== null && !inside(out.cursor, rect))).toBe(true);
    rig.play(200, () => [hand(PINCH, [0.025, 0, 0])]);
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.of('misfireSuppressed')).toEqual([{ type: 'misfireSuppressed', gesture: 'left', reason: 'confirmation-window' }]);
  });

  it('no down inside a confirmation rectangle: not when Windows says the REAL cursor is in one, whatever was commanded', () => {
    const rig = new Rig();
    rig.engage();
    rig.facts.confirmRects = [{ x: -1000, y: 400, width: 300, height: 200 }];
    // The injector reports the cursor inside the window (it was put there by something this machine did not see).
    rig.injector.cursor = { x: -900, y: 500 };
    rig.pinch();
    expect(rig.count(anyButton)).toBe(0);
    expect(rig.of('misfireSuppressed')[0]!.reason).toBe('confirmation-window');
  });

  it('no down inside a confirmation rectangle: the right button too', () => {
    for (const { vocabulary, config, sign } of VOCABULARIES) {
      const rig = new Rig(config);
      rig.engage();
      rig.facts.confirmRects = [around(rig.injector.cursor)];
      rig.play(150, (t) => [hand(blendPose(OPEN, sign, t))]);
      rig.play(1500, () => [hand(sign)]);
      expect({ vocabulary, buttons: rig.count(anyButton) }).toEqual({ vocabulary, buttons: 0 });
      expect({ vocabulary, misfires: rig.of('misfireSuppressed') }).toEqual({ vocabulary, misfires: [{ type: 'misfireSuppressed', gesture: 'right', reason: 'confirmation-window' }] });
    }
  });

  it('no down inside a confirmation rectangle: a double-click snap cannot land in a window that opened on the first click', () => {
    const rig = new Rig();
    rig.engage();
    rig.pinch([0, 0, 0], 60);
    expect(rig.edges).toEqual(['L+', 'L-']);
    // The first click opened a confirmation, right there.
    rig.facts.confirmRects = [around(rig.injector.cursor, 100)];
    rig.play(80, () => [hand(OPEN)]);
    rig.pinch([0, 0, 0], 60);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.of('doubleClick')).toEqual([]);
  });

  it('the margin: a press a few pixels outside the rectangle is refused as well, and one well clear of it is not', () => {
    const near = new Rig();
    near.engage();
    near.facts.confirmRects = [{ x: 960 + 5, y: 400, width: 300, height: 300 }];
    near.pinch();
    expect(near.count(anyButton)).toBe(0);

    const clear = new Rig();
    clear.engage();
    clear.facts.confirmRects = [{ x: 960 + 40, y: 400, width: 300, height: 300 }];
    clear.pinch();
    expect(clear.edges).toEqual(['L+', 'L-']);
  });

  it('a button already down is not a new press: a drag begun outside may cross the window, and lets go wherever it is', () => {
    const rig = new Rig();
    rig.engage();
    rig.facts.confirmRects = [{ x: 960 + 150, y: 0, width: 200, height: 1080 }];
    rig.play(100, (t) => [hand(closing(t))]);
    const outs = rig.play(500, (t) => [hand(PINCH, [0.07 * t, 0, 0])]);
    expect(outs.some((out) => out.cursor !== null && inside(out.cursor, rig.facts.confirmRects[0]!))).toBe(true);
    rig.play(100, (t) => [hand(opening(t), [0.07, 0, 0])]);
    // One down (outside), one up. Never a second down.
    expect(rig.edges).toEqual(['L+', 'L-']);
    const downAt = rig.sent.findIndex((entry) => leftDown(entry.command));
    const before = rig.sent.slice(0, downAt).map((entry) => entry.command).filter(isMove).at(-1);
    expect(before === undefined || !inside(before, rig.facts.confirmRects[0]!)).toBe(true);
  });
});

// ── S7 ───────────────────────────────────────────────────────────────────────────────────────────

describe('S7: an elevated foreground window is "blocked"', () => {
  it('blocked window: presses are suppressed, the indicator says blocked, and the misfire says why', () => {
    for (const { vocabulary, config, sign } of VOCABULARIES) {
      const rig = new Rig(config);
      rig.engage();
      rig.injector.blocked = true;
      expect(rig.step([hand(OPEN)]).indicator).toEqual({ state: 'blocked', reason: 'elevated-window' });
      rig.play(300, () => [hand(OPEN)]);
      rig.pinch([0, 0, 0], 300);
      // Long enough open that the right click is armed again after the (refused) press.
      rig.play(600, () => [hand(OPEN)]);
      rig.play(150, (t) => [hand(blendPose(OPEN, sign, t))]);
      rig.play(1500, () => [hand(sign)]);
      expect({ vocabulary, downs: rig.count(anyDown) }).toEqual({ vocabulary, downs: 0 });
      expect({ vocabulary, buttons: rig.count(anyButton) }).toEqual({ vocabulary, buttons: 0 });
      expect({ vocabulary, misfires: rig.of('misfireSuppressed') }).toEqual({
        vocabulary,
        misfires: [
          { type: 'misfireSuppressed', gesture: 'left', reason: 'blocked-window' },
          { type: 'misfireSuppressed', gesture: 'right', reason: 'blocked-window' }
        ]
      });
      expect(rig.out.indicator).toEqual({ state: 'blocked', reason: 'elevated-window' });
    }
  });

  it('blocked window: no zoom either, and nothing is held into one that appears mid-drag', () => {
    const zoom = new Rig();
    zoom.injector.blocked = true;
    zoom.step(facing(0.2), { resume: true });
    zoom.play(500, () => facing(0.2));
    zoom.play(600, (t) => facing(0.2 + 0.2 * t));
    expect(zoom.count(anyDown)).toBe(0);
    expect(zoom.count((c) => c.op === 'wheel')).toBe(0);

    const rig = new Rig();
    rig.drag();
    rig.injector.blocked = true;
    expect(rig.step([hand(PINCH, [0.05, 0, 0])]).commands).toEqual([{ op: 'release', reason: 'blocked-window' }]);
    // The hand is still pinched and the window still elevated: nothing is pressed again.
    rig.play(600, () => [hand(PINCH, [0.05, 0, 0])]);
    expect(rig.edges).toEqual(['L+', 'L-']);
    expect(rig.out.indicator.state).toBe('blocked');
  });

  it('blocked window: when it goes away, the next pinch is a click again', () => {
    const rig = new Rig();
    rig.engage();
    rig.injector.blocked = true;
    rig.play(200, () => [hand(OPEN)]);
    rig.pinch();
    rig.injector.blocked = false;
    rig.play(300, () => [hand(OPEN)]);
    expect(rig.out.indicator.state).toBe('engaged');
    rig.pinch();
    expect(rig.edges).toEqual(['L+', 'L-']);
  });
});

// ── S10 ──────────────────────────────────────────────────────────────────────────────────────────

describe('S10: typing never clicks', () => {
  /** Palm 10 cm above the desk plane, over the keys: the wrist and fingers within 6 cm of it. */
  const LOW: Vec3Tuple = [0, -0.1, 0.03];
  const HIGH: Vec3Tuple = [0, 0.02, 0.03];

  it('a hand in the keyboard zone is not engaged: it moves nothing, and its pinches press nothing', () => {
    const rig = new Rig();
    rig.facts.calibration = CALIBRATION;
    rig.step([hand(OPEN, LOW)], { resume: true });
    const since = rig.mark();
    rig.play(400, (t) => [hand(OPEN, [0.1 * t, LOW[1], LOW[2]])]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'keyboard' });
    // Thirty quick finger-to-thumb contacts, the way typing looks to a camera.
    for (let i = 0; i < 30; i++) {
      rig.play(50, (t) => [hand(closing(t), [0.1, LOW[1], LOW[2]])]);
      rig.play(30, () => [hand(PINCH, [0.1, LOW[1], LOW[2]])]);
      rig.play(50, (t) => [hand(opening(t), [0.1, LOW[1], LOW[2]])]);
    }
    expect(since()).toEqual([]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'keyboard' });
  });

  it('the same hand raised clear of the keys engages; lowered again, it lets go of the pointer', () => {
    const rig = new Rig();
    rig.facts.calibration = CALIBRATION;
    rig.step([hand(OPEN, LOW)], { resume: true });
    rig.play(300, () => [hand(OPEN, LOW)]);
    rig.play(300, (t) => [hand(OPEN, [0, LOW[1] + (HIGH[1] - LOW[1]) * t, LOW[2]])]);
    rig.play(400, () => [hand(OPEN, HIGH)]);
    expect(rig.out.phase).toBe('engaged');
    rig.play(300, (t) => [hand(OPEN, [0, HIGH[1] + (LOW[1] - HIGH[1]) * t, LOW[2]])]);
    expect(rig.out.indicator).toEqual({ state: 'present', reason: 'keyboard' });
  });

  it('a drag that dips into the keyboard zone is let go, button first', () => {
    const rig = new Rig();
    rig.facts.calibration = CALIBRATION;
    rig.step([hand(OPEN, HIGH)], { resume: true });
    rig.play(400, () => [hand(OPEN, HIGH)]);
    rig.play(100, (t) => [hand(closing(t), HIGH)]);
    rig.play(300, (t) => [hand(PINCH, [0.05 * t, HIGH[1], HIGH[2]])]);
    expect(rig.out.phase).toBe('dragging');
    const outs = rig.play(300, (t) => [hand(PINCH, [0.05, HIGH[1] + (LOW[1] - HIGH[1]) * t, HIGH[2]])]);
    const dropped = outs.find((out) => out.phase === 'present')!;
    expect(dropped.commands[0]).toEqual({ op: 'button', button: 'left', down: false });
    expect(dropped.indicator.reason).toBe('keyboard');
    expect(rig.injector.held).toEqual(NOTHING);
  });

  it('beside the keyboard at the same height, the hand is free to point', () => {
    const rig = new Rig();
    rig.facts.calibration = CALIBRATION;
    rig.engage([0.27, -0.1, 0.03]);
    expect(rig.out.phase).toBe('engaged');
  });
});

// ── a hand with no place in depth ────────────────────────────────────────────────────────────────

/**
 * A hand the daemon could not anchor in depth, as it arrives (gesture_daemon/perception/lift.py
 * CONF_NO_ANCHOR, CONF_FRAME_FAIL; hand-frame.ts `conf`): confidence 0.25, every joint 0.25, no depth
 * measured anywhere. Its PICTURE is as clear as any hand's: the image points are untouched.
 */
const unanchored = (pose: HandPose, at: Vec3Tuple = [0, 0, 0], options: MetricHandOptions = {}, mark: { conf?: number; joint?: number } = {}): FrameHand => {
  const placed = hand(pose, at, options);
  return { ...placed, conf: mark.conf ?? 0.25, joint_conf: placed.joint_conf.map(() => mark.joint ?? 0.25), depth_valid: placed.depth_valid.map(() => false) };
};

/** Every way the mark can arrive: the contract's; the joints alone (the model's own score kept); a size not yet settled; the hand's alone. */
const NO_ANCHOR_MARKS = [
  { name: 'conf 0.25, every joint 0.25', mark: {} },
  { name: 'the model\'s own score, every joint 0.25', mark: { conf: 0.95 } },
  { name: 'every joint 0.225 (the size has not settled)', mark: { conf: 0.25, joint: 0.25 * 0.9 } },
  { name: 'the model\'s own score, every joint 0.225', mark: { conf: 0.97, joint: 0.25 * 0.9 } }
] as const;

describe('a hand the daemon could not anchor in depth is seen, and does not drive the pointer', () => {
  it('`handAnchored`: the hand\'s confidence at the mark, or not one joint above it, is a hand with no place in depth', () => {
    const real = hand(OPEN);
    expect(DEFAULT_OS_CONFIG.noAnchorConf).toBe(0.25);
    expect(handAnchored(real)).toBe(true);
    for (const { mark } of NO_ANCHOR_MARKS) expect(handAnchored(unanchored(OPEN, [0, 0, 0], {}, mark))).toBe(false);
    // The hand's own confidence at the mark is enough, whatever its joints say.
    expect(handAnchored({ ...real, conf: 0.25 })).toBe(false);
    expect(handAnchored({ ...real, conf: 0.2 })).toBe(false);
    // An ANCHORED hand with a failed bone, or with every fingertip on the model's depth, is still anchored:
    // a bone lowers the joints at its own far end and no others.
    expect(handAnchored({ ...real, joint_conf: real.joint_conf.map((_, id) => (id === 0 ? 1 : 0.2)) })).toBe(true);
    expect(handAnchored(hand(OPEN, [0, 0, 0], { tipConf: 0.2, depthValid: false }))).toBe(true);
    expect(handAnchored({ ...real, conf: 0.49, joint_conf: real.joint_conf.map(() => 0.5) })).toBe(true);
    // Just above the mark is above it.
    expect(handAnchored({ ...real, conf: 0.26, joint_conf: real.joint_conf.map(() => 0.26) })).toBe(true);
  });

  it('CONTROL: an anchored hand making this very motion moves the cursor and clicks', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(400, (t) => [hand(OPEN, [0.08 * t, 0, 0])]);
    rig.pinch([0.08, 0, 0]);
    expect(rig.count(isMove)).toBeGreaterThan(5);
    expect(rig.edges).toEqual(['L+', 'L-']);
  });

  for (const { name, mark } of NO_ANCHOR_MARKS) {
    for (const { vocabulary, config, press, sign } of VOCABULARIES) {
      it(`${name} (${vocabulary}): offered, moved, pinched, held as the right-click sign and dragged, it moves nothing and presses nothing`, () => {
        const rig = new Rig(config);
        const ghost = (pose: HandPose, at: Vec3Tuple = [0, 0, 0]): FrameHand[] => [unanchored(pose, at, {}, mark)];
        rig.step(ghost(OPEN), { resume: true });
        const outs = [
          ...rig.play(600, () => ghost(OPEN)),
          ...rig.play(400, (t) => ghost(OPEN, [0.1 * t, 0.05 * t, 0])),
          ...rig.play(100, (t) => ghost(blendPose(OPEN, press, t), [0.1, 0.05, 0])),
          ...rig.play(200, () => ghost(press, [0.1, 0.05, 0])),
          ...rig.play(400, (t) => ghost(press, [0.1 - 0.15 * t, 0.05, 0])),
          ...rig.play(100, (t) => ghost(blendPose(press, OPEN, t), [-0.05, 0.05, 0])),
          ...rig.play(400, () => ghost(OPEN, [-0.05, 0.05, 0])),
          ...rig.play(120, (t) => ghost(blendPose(OPEN, sign, t), [-0.05, 0.05, 0])),
          ...rig.play(900, () => ghost(sign, [-0.05, 0.05, 0]))
        ];
        // Not one command that moves or presses: the cursor is where the real mouse left it.
        expect(rig.sent.map((entry) => entry.command).filter((c) => c.op !== 'release' && c.op !== 'heartbeat')).toEqual([]);
        expect(rig.injector.cursor).toEqual({ x: 960, y: 540 });
        expect(rig.injector.held).toEqual(NOTHING);
        expect(rig.events.filter((entry) => entry.event.type !== 'misfireSuppressed')).toEqual([]);
        // It never had the pointer, and it never engaged.
        expect(outs.every((out) => out.pointerHand === null && out.cursor === null)).toBe(true);
        expect(outs.every((out) => out.phase === 'present')).toBe(true);
        // And it is SHOWN: somebody is there. Present, never asleep, never paused.
        expect(new Set(outs.map((out) => out.indicator.state))).toEqual(new Set(['present']));
        expect(new Set(outs.map((out) => out.indicator.reason))).toEqual(new Set(['no-hand']));
      });
    }
  }

  it('is still shown as seen when depth sees no blob either, for as long as it is there; and then it is gone', () => {
    const rig = new Rig();
    rig.step([unanchored(OPEN)], { resume: true, presence: false });
    const there = rig.play(5000, () => [unanchored(OPEN)], { presence: false });
    expect(there.every((out) => out.indicator.state === 'present' && out.phase === 'present')).toBe(true);
    // Nobody at all, for `asleepMs`: asleep, as for any hand that left.
    rig.play(DEFAULT_OS_CONFIG.asleepMs + 100, () => [], { presence: false });
    expect(rig.out.indicator.state).toBe('asleep');
    expect(rig.count((c) => c.op === 'move' || c.op === 'button' || c.op === 'ctrl' || c.op === 'wheel')).toBe(0);
  });

  it('the POINTER hand losing its anchor: the cursor stops where it is at once; back within `lostMs` it carries on, with no jump to where the guess was', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(300, (t) => [hand(OPEN, [0.05 * t, 0, 0])]);
    const before = { ...rig.injector.cursor };
    const since = rig.mark();
    // 200 ms with no anchor, the guessed palm sliding 12 cm across the box (well inside it, palm to the
    // screen: an anchored hand doing this would drag the cursor most of the way across a display).
    const lost = rig.play(200, (t) => [unanchored(OPEN, [0.05 + 0.12 * t, 0.06 * t, 0])]);
    expect(since().filter(isMove)).toEqual([]);
    expect(rig.injector.cursor).toEqual(before);
    // Still its hand, still the pointer: coasted through, like a dropped frame.
    expect(lost.every((out) => out.pointerHand === 1)).toBe(true);
    // Anchored again where it really is: it goes on from there, and the cursor does not leap.
    rig.play(300, () => [hand(OPEN, [0.05, 0, 0])]);
    expect(rig.out.phase).toBe('engaged');
    expect(Math.hypot(rig.injector.cursor.x - before.x, rig.injector.cursor.y - before.y)).toBeLessThan(40);
    expect(rig.count(anyButton)).toBe(0);
  });

  it('and losing it for longer than `lostMs`: the pointer is given up, and nothing it does afterwards counts', () => {
    const rig = new Rig();
    rig.engage();
    rig.play(DEFAULT_OS_CONFIG.lostMs + 100, () => [unanchored(OPEN)]);
    expect(rig.out.pointerHand).toBeNull();
    expect(rig.out.phase).toBe('present');
    const since = rig.mark();
    rig.play(100, (t) => [unanchored(closing(t))]);
    rig.play(300, () => [unanchored(PINCH)]);
    rig.play(400, (t) => [unanchored(OPEN, [0.1 * t, 0, 0])]);
    expect(since().filter((c) => c.op !== 'release' && c.op !== 'heartbeat')).toEqual([]);
  });

  for (const presence of [true, false]) {
    it(`MID-DRAG, depth ${presence ? 'still sees a blob' : 'sees nothing'}: the button is held and the cursor is still for \`lostMs\`, then it is let go, and never left down`, () => {
      const rig = new Rig();
      rig.drag();
      const at: Vec3Tuple = [0.05, 0, 0];
      const since = rig.mark();
      const cursor = { ...rig.injector.cursor };
      // The guess wanders while the button is down: nothing follows it.
      rig.play(DEFAULT_OS_CONFIG.lostMs - 60, (t) => [unanchored(PINCH, [0.05 + 0.3 * t, 0.2 * t, 0])], { presence });
      expect(rig.injector.held.left).toBe(true);
      expect(since().filter(isMove)).toEqual([]);
      expect(rig.injector.cursor).toEqual(cursor);
      // Proof of life goes on while it is held.
      expect(since().some(heartbeat)).toBe(true);
      rig.play(200, () => [unanchored(PINCH, at)], { presence });
      expect(rig.injector.held).toEqual(NOTHING);
      expect(rig.stream).toEqual(NOTHING);
      expect(since().some(isRelease)).toBe(true);
      expect(rig.of('dragEnd')).toEqual([expect.objectContaining({ aborted: true })]);
      // Still pinched and still unanchored, for two more seconds: nothing goes down again.
      rig.play(2000, () => [unanchored(PINCH, at)], { presence });
      expect(rig.count(leftDown)).toBe(1);
      // Anchored again, still pinched: no press for a pinch it did not see made. Open, then pinch: a press.
      rig.play(400, () => [hand(PINCH, at)], { presence });
      expect(rig.count(leftDown)).toBe(1);
      rig.play(100, (t) => [hand(opening(t), at)]);
      rig.play(400, () => [hand(OPEN, at)]);
      rig.pinch(at);
      expect(rig.count(leftDown)).toBe(2);
      expect(rig.faults).toEqual([]);
      expect(rig.injector.held).toEqual(NOTHING);
    });
  }

  it('it does not take the pointer from an anchored hand, not even wearing the watch; and an anchored hand takes it past one', () => {
    const rig = new Rig();
    const real = (at: Vec3Tuple): FrameHand => hand(OPEN, at, { id: 1 });
    const ghost = unanchored(OPEN, [-0.2, 0, 0], { id: 2, chirality: 'left', watch: true });
    rig.step([real([0.1, 0, 0]), ghost], { resume: true });
    const outs = rig.play(DEFAULT_OS_CONFIG.handoverMs * 4, (t) => [real([0.1 + 0.05 * t, 0, 0]), ghost]);
    expect(outs.every((out) => out.pointerHand === 1)).toBe(true);
    expect(rig.out.phase).toBe('engaged');
    // The ghost alone first, the real hand arriving second: the real one has the pointer the frame it is seen.
    const other = new Rig();
    other.step([ghost], { resume: true });
    other.play(500, () => [ghost]);
    expect(other.out.pointerHand).toBeNull();
    other.play(400, () => [ghost, real([0.1, 0, 0])]);
    expect(other.out.pointerHand).toBe(1);
    expect(other.out.phase).toBe('engaged');
  });

  it('it is not the other hand of a zoom: two palms facing, one of them unanchored, hold no Ctrl and turn no wheel', () => {
    const control = new Rig();
    zooming(control);
    const rig = new Rig();
    // The model is as sure of the second hand as of the first (a palm turned sideways has no clear picture,
    // so it is the model's own score that makes it seen); only its place in depth is missing.
    const ghost = (at: Vec3Tuple): FrameHand => unanchored(OPEN, at, { id: 2, chirality: 'left', yaw: -90 }, { conf: 0.95 });
    const pair = (gap: number): FrameHand[] => [hand(OPEN, [gap / 2, 0, 0], { id: 1, yaw: 90 }), ghost([-gap / 2, 0, 0])];
    rig.step(pair(0.2), { resume: true });
    rig.play(400, () => pair(0.2));
    const outs = rig.play(800, (t) => pair(0.2 + 0.2 * t));
    expect(outs.some((out) => out.phase === 'zooming')).toBe(false);
    expect(rig.count((c) => c.op === 'ctrl' || c.op === 'wheel')).toBe(0);
    expect(rig.injector.held).toEqual(NOTHING);
    // And a zoom under way whose helper loses its anchor ends, Ctrl up: it is not steered by a guess.
    const wheelsBefore = control.count((c) => c.op === 'wheel');
    control.play(DEFAULT_OS_CONFIG.lostMs + 400, (t) => [hand(OPEN, [0.175, 0, 0], { id: 1, yaw: 90 }), ghost([-0.175 - 0.1 * t, 0, 0])]);
    expect(control.count((c) => c.op === 'wheel')).toBe(wheelsBefore);
    expect(control.injector.held.ctrl).toBe(false);
    expect(control.stream).toEqual(NOTHING);
    expect(control.faults).toEqual([]);
  });
});

// ── belief against the injector ──────────────────────────────────────────────────────────────────

describe('what the machine believes is held, against what the injector says', () => {
  it('the injector holds a button the machine never pressed: after a grace no report could be stale for, it is released', () => {
    const rig = new Rig();
    rig.engage();
    rig.injector.held.left = true;
    const from = rig.at;
    const outs = rig.play(500, () => [hand(OPEN)]);
    const fixed = outs.findIndex((out) => out.commands.some(isRelease));
    expect(outs[fixed]!.commands[0]).toEqual({ op: 'release', reason: 'deadman' });
    const after = (fixed + 1) * FRAME;
    expect(after).toBeGreaterThanOrEqual(DEFAULT_OS_CONFIG.heldMismatchMs);
    expect(after).toBeLessThan(DEFAULT_OS_CONFIG.heldMismatchMs + 3 * FRAME);
    expect(rig.injector.held).toEqual(NOTHING);
    expect(rig.at).toBeGreaterThan(from);
    // Never a bare button-up for something it did not press (os-command.ts: a stray up can open a menu).
    expect(rig.count(anyButton)).toBe(0);
  });

  it('the same for a right button or a Ctrl it never pressed, and while paused', () => {
    for (const key of ['right', 'ctrl'] as const) {
      const rig = new Rig();
      rig.step([hand(OPEN)]);
      rig.injector.held[key] = true;
      rig.play(500, () => [hand(OPEN)]);
      expect({ key, held: rig.injector.held }).toEqual({ key, held: NOTHING });
      expect(rig.sent.map((entry) => entry.command)).toEqual([{ op: 'release', reason: 'paused' }, { op: 'release', reason: 'deadman' }]);
    }
  });

  it("the injector let go by itself (its dead-man fired): the machine stops believing in the drag, and says so with a release", () => {
    const rig = new Rig();
    rig.drag();
    rig.injector.held.left = false;
    const outs = rig.play(500, () => [hand(PINCH, [0.05, 0, 0])]);
    const fixed = outs.find((out) => out.commands.some(isRelease))!;
    expect(fixed.commands[0]).toEqual({ op: 'release', reason: 'deadman' });
    expect(fixed.held).toEqual(NOTHING);
    expect(rig.of('dragEnd')).toEqual([expect.objectContaining({ aborted: true })]);
    // Still pinched: not pressed again until it has opened.
    expect(rig.count(leftDown)).toBe(1);
    rig.play(100, (t) => [hand(opening(t), [0.05, 0, 0])]);
    rig.play(300, () => [hand(OPEN, [0.05, 0, 0])]);
    rig.pinch([0.05, 0, 0]);
    expect(rig.count(leftDown)).toBe(2);
    expect(rig.injector.held).toEqual(NOTHING);
  });

  it('a report that is merely a few frames stale changes nothing', () => {
    const rig = new Rig();
    rig.engage();
    // Reports lag by 100 ms: the oldest the contract allows ("at least ten times a second").
    const lag = Math.round(100 / FRAME);
    const history: InjectReport[] = [];
    const lagged = (hands: FrameHand[]): void => {
      history.push(rig.report());
      const stale = history[Math.max(0, history.length - 1 - lag)]!;
      rig.at += FRAME;
      const out = rig.control.step({ atMs: rig.at, frame: metricFrame({ seq: rig.seq++, tMs: rig.at - T0, hands }), report: { ...stale, desktop: DESK }, facts: rig.facts });
      for (const command of out.commands) {
        rig.sent.push({ at: rig.at, command });
        if (command.op === 'button') rig.injector.held[command.button] = command.down;
        else if (command.op === 'release') rig.injector.held = { left: false, right: false, ctrl: false };
        else if (command.op === 'move') rig.injector.cursor = { x: command.x, y: command.y };
      }
    };
    for (let cycle = 0; cycle < 10; cycle++) {
      for (let i = 0; i < 6; i++) lagged([hand(closing(i / 5))]);
      for (let i = 0; i < 12; i++) lagged([hand(PINCH)]);
      for (let i = 0; i < 6; i++) lagged([hand(opening(i / 5))]);
      for (let i = 0; i < 20; i++) lagged([hand(OPEN)]);
    }
    expect(rig.count(leftDown)).toBe(10);
    expect(rig.count(leftUp)).toBe(10);
    expect(rig.sent.filter((entry) => isRelease(entry.command) && entry.command.reason === 'deadman')).toEqual([]);
  });
});

// ── the contract's own fixture ───────────────────────────────────────────────────────────────────

describe("the daemon's own fixture, through the sanitiser and into the machine", () => {
  const fixture = (name: string): HandFrame =>
    parseHandFrame(JSON.parse(readFileSync(join(process.cwd(), 'gesture-daemon', 'tests', 'fixtures', name), 'utf8')))!;

  it('frame-two-hands.json (camera frame, a watch on the right hand): engages the watch hand, presses nothing', () => {
    const frame = fixture('frame-two-hands.json');
    expect(frame.frame).toBe('camera');
    const rig = new Rig();
    rig.step(null, { frame, resume: true });
    for (let i = 0; i < 60; i++) rig.step(null, { frame: { ...frame, seq: frame.seq + i + 1, t_capture_ns: frame.t_capture_ns + Math.round((i + 1) * FRAME * 1e6) } });
    expect(rig.out.pointerHand).toBe(frame.hands.find((h) => h.watch)!.id);
    expect(rig.out.phase).toBe('engaged');
    expect(rig.count(anyDown)).toBe(0);
    expect(rig.out.progress.aperture!).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOff);
    expect(rig.out.progress.separation!).toBeGreaterThan(0.2);
  });

  it('frame-empty-presence.json: mid-drag it is a dropped model frame, and the drag coasts', () => {
    const frame = fixture('frame-empty-presence.json');
    expect(frame.presence && frame.hands.length === 0).toBe(true);
    const rig = new Rig();
    rig.drag();
    const out = rig.step(null, { frame });
    expect(out.commands).toEqual([{ op: 'heartbeat' }]);
    expect(out.phase).toBe('dragging');
  });
});

// ── the fuzz ─────────────────────────────────────────────────────────────────────────────────────

describe('FUZZ: thousands of random frame streams', () => {
  /**
   * What a hand might be doing. Mostly the vocabulary (open, the tap, the fist), so that most streams really
   * do press things; and enough of everything else (the old vocabulary's signs, the two-finger point, half-made
   * shapes, a fist on its way from a tap) to pass through what it should not. Both vocabularies' poses are in
   * every stream whichever one the machine is running: each must be harmless to the other.
   */
  const SHAPES: HandPose[] = [
    OPEN, OPEN, OPEN, OPEN, OPEN, PINCH, PINCH, PINCH, PINCH, PINCH, POSES.open, PEACE, PEACE, FIST, FIST, FIST,
    METRIC_POSES.pinchMiddle, POSES.point, POSES.claw, blendPose(OPEN, PINCH, 0.6), blendPose(OPEN, PEACE, 0.5),
    PINCH_INDEX, PINCH_INDEX, METRIC_POSES.pinch2Curled, METRIC_POSES.point2, METRIC_POSES.point2, POSES.fistThumbBeside, POSES.thumbsUp,
    blendPose(OPEN, FIST, 0.5), blendPose(PINCH, FIST, 0.5), blendPose(OPEN, METRIC_POSES.point2, 0.5)
  ];
  const ENDS = ['loss', 'silence', 'pause', 'stop'] as const;
  const DESKTOPS = [DESK, TWO];

  /**
   * A hand that behaves like one most of the time: its shape BLENDS from one pose to the next over tens to
   * hundreds of milliseconds, and it travels toward a target at a speed. The chaos is laid over that: it
   * vanishes, teleports, changes id, loses confidence, swaps with the other hand.
   */
  interface FuzzHand {
    present: boolean;
    at: Vec3Tuple;
    target: Vec3Tuple;
    /** Metres a second toward the target. */
    speed: number;
    from: HandPose;
    to: HandPose;
    /** Progress of the blend, 0 to 1, and how much it advances a frame. */
    k: number;
    dk: number;
    yaw: number;
    id: number;
    watch: boolean;
    chirality: 'left' | 'right';
    conf: number;
  }
  const poseOf = (h: FuzzHand): HandPose => (h.k >= 1 ? h.to : blendPose(h.from, h.to, h.k));

  /** Every invariant that must hold after ANY step, checked against that step's batch. */
  function checkStep(rig: Rig, out: OsStepOutput, before: { cursor: Point; blocked: boolean; rects: readonly PixelRect[]; desktop: VirtualDesktop }, label: string): void {
    const fail = (what: string): never => {
      throw new Error(`${label}: ${what}\n  batch: ${JSON.stringify(out.commands)}\n  indicator: ${JSON.stringify(out.indicator)} phase: ${out.phase}`);
    };
    const halted = out.indicator.state === 'paused' || out.indicator.state === 'stopped';
    let cursor = before.cursor;
    let acted = false;
    let beats = 0;
    out.commands.forEach((command, index) => {
      switch (command.op) {
        case 'move':
          if (!Number.isInteger(command.x) || !Number.isInteger(command.y)) fail('a move to a fractional pixel');
          if (!onDesktop(command, before.desktop)) fail(`a move into a hole or off the desktop: ${command.x},${command.y}`);
          cursor = { x: command.x, y: command.y };
          acted = true;
          break;
        case 'button':
          if (command.down) {
            if (before.blocked) fail('a button down while the foreground window is elevated');
            for (const rect of before.rects) {
              if (cursor.x >= rect.x && cursor.x <= rect.x + rect.width && cursor.y >= rect.y && cursor.y <= rect.y + rect.height) fail('a button down inside a confirmation rectangle');
            }
            acted = true;
          } else if (command.button === 'left' && acted) {
            // One exception, since 2026-11-30: a tap that was judged late leaves as down-then-up in one batch.
            // The up must be the very next command after the down, and nothing may be held when the step is over.
            const previous = out.commands[index - 1];
            const tap = previous !== undefined && previous.op === 'button' && previous.button === 'left' && previous.down;
            if (!tap) fail('a left up that was not first in its batch');
            if (out.held.left) fail('a tap delivered in one batch, and the left button believed held after it');
          }
          break;
        case 'ctrl':
          if (command.down) {
            if (before.blocked) fail('Ctrl down while the foreground window is elevated');
            acted = true;
          } else if (acted) fail('a Ctrl up that was not first in its batch');
          break;
        case 'wheel':
          if (!Number.isInteger(command.dy / WHEEL_NOTCH) || !Number.isInteger(command.dx / WHEEL_NOTCH)) fail('a wheel delta that is not whole notches');
          if (before.blocked) fail('a wheel turn while the foreground window is elevated');
          acted = true;
          break;
        case 'release':
          if (acted) fail('a release that was not first in its batch');
          break;
        case 'heartbeat':
          beats += 1;
          if (index !== out.commands.length - 1) fail('a heartbeat that was not last');
          break;
        default:
          fail(`an op this machine must never emit: ${JSON.stringify(command)}`);
      }
      if (halted && command.op !== 'release') fail('a command other than release while paused or stopped');
    });
    const holding = out.held.left || out.held.ctrl;
    if (beats !== (holding ? 1 : 0)) fail(`heartbeats ${beats} while holding=${holding}`);
    if (out.held.right) fail('the right button believed held across a step');
    if (rig.stream.right) fail('the right button left down at the end of a step');
    if (halted && holding) fail('something held while paused or stopped');
    if (rig.faults.length) fail(`downs and ups did not alternate: ${rig.faults.join('; ')}`);
    // The machine's belief IS the command stream: it pressed exactly what it thinks it pressed.
    if (out.held.left !== rig.stream.left || out.held.ctrl !== rig.stream.ctrl) fail(`belief ${JSON.stringify(out.held)} against the stream ${JSON.stringify(rig.stream)}`);
  }

  it('downs and ups strictly alternate per button, Ctrl downs and ups alternate, and after any stream that ends in loss, silence, pause or stop, nothing is held', () => {
    const STREAMS = 2400;
    const rng = mulberry32(20261129);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
    const stats = { steps: 0, downs: 0, ctrl: 0, right: 0, wheels: 0, releases: 0, taps: 0, refused: 0, silences: 0, ended: { loss: 0, silence: 0, pause: 0, stop: 0 } as Record<string, number>, heldAtEnd: 0, vocabulary: { v1: 0, v2: 0 }, rightBy: { v1: 0, v2: 0 } };

    for (let stream = 0; stream < STREAMS; stream++) {
      const zoomStart = rng() < 0.5 ? 'palms' : 'pinch';
      // Three streams in four run the new vocabulary, one in four the old one behind its flag.
      const v1 = rng() < 0.25;
      stats.vocabulary[v1 ? 'v1' : 'v2'] += 1;
      const rig = new Rig({ ...(v1 ? V1_OS_CONFIG : {}), zoomStart, scrollGrab: rng() < 0.5 });
      const PRESS = rig.press;
      if (rng() < 0.3) rig.facts.calibration = CALIBRATION;
      const noiseM = pick([0, 0, 0.001, 0.003]);
      const noise = mulberry32(stream + 1);
      // In a third of the streams no joint has measured depth, as at the desk: the PICTURE decides the pinch.
      const depthValid = rng() >= 0.33;
      const hands: FuzzHand[] = [
        { present: rng() < 0.95, at: [0.08, 0, 0], target: [0.08, 0, 0], speed: 0.1, from: OPEN, to: OPEN, k: 1, dk: 1, yaw: 0, id: 1, watch: rng() < 0.3, chirality: 'right', conf: 0.95 },
        { present: rng() < 0.4, at: [-0.12, 0, 0], target: [-0.12, 0, 0], speed: 0.1, from: OPEN, to: OPEN, k: 1, dk: 1, yaw: 0, id: 2, watch: false, chirality: 'left', conf: 0.9 }
      ];
      /** A two-handed episode: both hands up and still for half a second, then spreading or closing. Frames left, and frames in. */
      let episode = 0;
      let episodeAge = 0;
      let spread = 0;
      let nextId = 3;
      let noReportFor = 0;
      const steps = 100 + Math.floor(rng() * 260);
      // Most streams are resumed early, so that most of them are actually driving something.
      let resumeAt = rng() < 0.9 ? Math.floor(rng() * 5) : -1;

      for (let i = 0; i < steps; i++) {
        // ── the world changes ──────────────────────────────────────────────────────────────────
        const roll = rng();
        if (roll < 0.001) rig.facts.paused = !rig.facts.paused;
        else if (roll < 0.0015) rig.facts.enabled = !rig.facts.enabled;
        else if (roll < 0.002) rig.facts.emergencyStop = true;
        else if (roll < 0.004) rig.injector.blocked = !rig.injector.blocked;
        else if (roll < 0.0055) rig.injector.physicalAt = rig.at - Math.floor(rng() * 50);
        else if (roll < 0.0065) rig.injector.desktop = pick(DESKTOPS);
        else if (roll < 0.0075) noReportFor = 1 + Math.floor(rng() * 6);
        else if (roll < 0.0125) rig.facts.confirmRects = rng() < 0.5 ? [] : [{ x: rig.injector.cursor.x - 80 + Math.floor(rng() * 160), y: rig.injector.cursor.y - 60 + Math.floor(rng() * 120), width: 60 + Math.floor(rng() * 300), height: 40 + Math.floor(rng() * 200) }];
        // A lying injector: its dead-man fires, or it claims to hold what nobody pressed.
        else if (roll < 0.014) rig.injector.held = { ...NOTHING };
        else if (roll < 0.015) rig.injector.held[pick(['left', 'right', 'ctrl'] as const)] = true;
        const rearm = rng() < 0.02;
        if (rearm) rig.facts.emergencyStop = false;
        const resume = i === resumeAt || rng() < 0.04;
        if (rig.facts.paused && rng() < 0.1) rig.facts.paused = false;
        if (!rig.facts.enabled && rng() < 0.1) rig.facts.enabled = true;

        // ── the hands change ───────────────────────────────────────────────────────────────────
        if (episode === 0 && rng() < 0.008) {
          // Both hands come up for a zoom, in whichever way this machine starts one: palms turned to face
          // each other, or both pinched.
          episode = 70 + Math.floor(rng() * 110);
          episodeAge = 0;
          spread = (rng() < 0.5 ? 1 : -1) * (0.001 + rng() * 0.003);
          const gap = 0.16 + rng() * 0.14;
          hands.forEach((h, k) => {
            h.present = true;
            h.conf = 0.95;
            h.yaw = zoomStart === 'palms' ? (k === 0 ? 90 : -90) : 0;
            h.from = poseOf(h);
            h.to = OPEN;
            h.k = 0;
            h.dk = 0.25;
            h.at = [(k === 0 ? 1 : -1) * gap * 0.5, 0, 0];
            h.target = [h.at[0], 0, 0];
          });
        }
        if (episode > 0) {
          episode -= 1;
          episodeAge += 1;
          // 'pinch': the left hand closes first, then the right, as a grab-and-stretch is made.
          if (zoomStart === 'pinch' && (episodeAge === 12 || episodeAge === 18)) {
            const h = hands[episodeAge === 12 ? 1 : 0]!;
            h.from = poseOf(h);
            h.to = PRESS;
            h.k = 0;
            h.dk = 0.2;
          }
          // Still for the first half second, then apart or together.
          if (episodeAge > 30) hands.forEach((h, k) => { h.at = [h.at[0] + (k === 0 ? 1 : -1) * spread, h.at[1], h.at[2]]; h.target = h.at; });
          if (episode === 0) hands.forEach((h) => { h.yaw = 0; });
        }
        for (const h of hands) {
          // The shape: finish the blend under way, then now and again begin another.
          if (h.k < 1) h.k = Math.min(1, h.k + h.dk);
          else if (episode === 0 && rng() < 0.05) {
            h.from = h.to;
            // A pinch usually opens again, and an open hand often pinches: that is what clicking looks like.
            // And a fist is made from an open hand and held, then opened: that is what right-clicking looks like.
            const roll2 = rng();
            h.to = h.from === PRESS && roll2 < 0.8 ? OPEN : h.from === FIST && roll2 < 0.7 ? OPEN : h.from === OPEN && roll2 < 0.45 ? PRESS : h.from === OPEN && roll2 < 0.6 ? FIST : pick(SHAPES);
            h.k = 0;
            h.dk = rng() < 0.08 ? 1 : FRAME / (60 + rng() * 240);
          }
          // The place: toward the target at its speed, and now and again a new target, usually inside the box.
          const reach = Math.hypot(h.target[0] - h.at[0], h.target[1] - h.at[1], h.target[2] - h.at[2]);
          const stride = h.speed * (FRAME / 1000);
          if (reach > stride) h.at = [h.at[0] + ((h.target[0] - h.at[0]) / reach) * stride, h.at[1] + ((h.target[1] - h.at[1]) / reach) * stride, h.at[2] + ((h.target[2] - h.at[2]) / reach) * stride];
          else if (episode === 0 && rng() < 0.04) {
            const wide = rng() < 0.15 ? 0.6 : 0.24;
            h.target = [(rng() * 2 - 1) * wide, (rng() * 2 - 1) * wide * 0.6, (rng() * 2 - 1) * wide * 0.4];
            h.speed = pick([0.02, 0.05, 0.15, 0.4, 1.2]);
          }
          // The chaos.
          const r = rng();
          if (r < 0.003) h.present = !h.present;
          else if (r < 0.005) h.yaw = pick([0, 0, 0, 90, -90, 180, 30]);
          else if (r < 0.007) h.id = nextId++;
          else if (r < 0.009) h.watch = !h.watch;
          else if (r < 0.011) h.conf = pick([0.95, 0.95, 0.9, 0.6, 0.49, 0.49, 0.3, 0.2]);
          else if (r < 0.012) h.at = [(rng() * 2 - 1) * 0.5, (rng() * 2 - 1) * 0.4, (rng() * 2 - 1) * 0.4];
          else if (r < 0.014 && h.k < 1) h.dk = 1;
        }
        if (rng() < 0.003) {
          // The two hands swap identities: ids, watch flags and all.
          const [a, b] = [hands[0]!, hands[1]!];
          [a.id, b.id] = [b.id, a.id];
          [a.watch, b.watch] = [b.watch, a.watch];
        }
        const tipConf = rng() < 0.005 ? 0.1 : !depthValid && rng() < 0.3 ? 0.2 : undefined;
        // Now and again the hand is cut by the edge of the picture for a frame: nothing may be decided from it.
        const pictureOff = rng() < 0.01;
        const seen = hands.filter((h) => h.present).map((h) => metricHand(poseOf(h), { at: h.at, yaw: h.yaw, id: h.id, watch: h.watch, chirality: h.chirality, conf: h.conf, tipConf, depthValid, pictureOff, noiseM, rng: noise }));
        if (seen.length === 2 && seen[0]!.id === seen[1]!.id) seen.pop();
        if (rng() < 0.5) seen.reverse();

        // ── one step: usually a frame, sometimes a tick, sometimes late ────────────────────────
        const dt = rng() < 0.93 ? FRAME : rng() < 0.85 ? 4 + rng() * 40 : 60 + rng() * 180;
        const tick = rng() < 0.03;
        const before = { cursor: { ...rig.injector.cursor }, blocked: rig.injector.blocked, rects: rig.facts.confirmRects, desktop: rig.injector.desktop };
        const noReport = noReportFor > 0;
        if (noReport) noReportFor -= 1;
        // A step with no frame is a timer tick, or (half the time) a message the sanitiser refused: alive, and empty.
        const out = rig.stepAfter(dt, tick ? null : seen, { presence: seen.length > 0 || rng() < 0.5, resume, rearm, noReport, alive: tick && rng() < 0.5 });
        checkStep(rig, out, before, `stream ${stream} step ${i}`);
        stats.steps += 1;
        if (out.commands.some((c) => c.op === 'release' && c.reason === 'daemon-silent')) stats.silences += 1;
        // Silence is never a pause any more, and while it lasts nothing at all is sent after the release.
        if (out.indicator.reason === 'daemon-silent') {
          if (out.indicator.state !== 'present' && out.indicator.state !== 'blocked') throw new Error(`stream ${stream} step ${i}: daemon-silent shown as ${out.indicator.state}`);
          if (out.commands.some((c) => c.op !== 'release')) throw new Error(`stream ${stream} step ${i}: a command other than release while the daemon is silent: ${JSON.stringify(out.commands)}`);
        }
        for (let k = 1; k < out.commands.length; k++) {
          const a = out.commands[k - 1]!;
          const b = out.commands[k]!;
          if (a.op === 'button' && a.button === 'left' && a.down && b.op === 'button' && b.button === 'left' && !b.down) stats.taps += 1;
        }
        stats.refused += out.events.filter((event) => event.type === 'misfireSuppressed').length;
      }

      // ── the stream ends, abruptly, one of four ways ────────────────────────────────────────────
      if (rig.out.held.left || rig.out.held.ctrl) stats.heldAtEnd += 1;
      const end = ENDS[stream % ENDS.length]!;
      stats.ended[end] = (stats.ended[end] ?? 0) + 1;
      const settle = (hands2: FrameHand[] | null, presence: boolean, ms: number): void => {
        for (let t = 0; t < ms; t += FRAME) {
          const before = { cursor: { ...rig.injector.cursor }, blocked: rig.injector.blocked, rects: rig.facts.confirmRects, desktop: rig.injector.desktop };
          checkStep(rig, rig.step(hands2, { presence }), before, `stream ${stream} ending in ${end}`);
        }
      };
      if (end === 'loss') settle([], false, 700);
      else if (end === 'silence') settle(null, false, 500);
      else {
        // Pause and stop let go on the very step they arrive. The steps after that are for the lying injector:
        // one that claims, a moment before the end, to hold what nobody pressed is told to release as well,
        // once the claim has outlived any report's staleness.
        if (end === 'pause') rig.facts.paused = true;
        else rig.facts.emergencyStop = true;
        const still = hands.filter((h) => h.present).map((h) => metricHand(poseOf(h), { at: h.at, yaw: h.yaw, id: h.id, chirality: h.chirality }));
        const before = { cursor: { ...rig.injector.cursor }, blocked: rig.injector.blocked, rects: rig.facts.confirmRects, desktop: rig.injector.desktop };
        const out = rig.step(still, { presence: true });
        checkStep(rig, out, before, `stream ${stream} ending in ${end}`);
        expect({ end, belief: out.held, stream: rig.stream }).toEqual({ end, belief: NOTHING, stream: NOTHING });
        settle(still, true, DEFAULT_OS_CONFIG.heldMismatchMs + 100);
      }
      const label = `stream ${stream} ended in ${end}`;
      expect({ label, belief: rig.out.held }).toEqual({ label, belief: NOTHING });
      expect({ label, stream: rig.stream }).toEqual({ label, stream: NOTHING });
      expect({ label, injector: rig.injector.held }).toEqual({ label, injector: NOTHING });
      expect({ label, faults: rig.faults }).toEqual({ label, faults: [] });
      // Per button, in the order they happened: + - + - ... and it ends on a minus.
      for (const letter of ['L', 'R', 'C']) {
        const mine = rig.edges.filter((edge) => edge.startsWith(letter)).map((edge) => edge[1]).join('');
        expect({ label, letter, alternates: /^(\+-)*$/.test(mine) }).toEqual({ label, letter, alternates: true });
      }
      stats.downs += rig.edges.filter((edge) => edge === 'L+').length;
      stats.ctrl += rig.edges.filter((edge) => edge === 'C+').length;
      stats.right += rig.edges.filter((edge) => edge === 'R+').length;
      stats.rightBy[v1 ? 'v1' : 'v2'] += rig.edges.filter((edge) => edge === 'R+').length;
      stats.wheels += rig.count((c) => c.op === 'wheel');
      stats.releases += rig.count(isRelease);
    }

    // Printed, so the report can quote what was really exercised.
    console.log(`fuzz: ${STREAMS} streams (${stats.vocabulary.v2} new vocabulary, ${stats.vocabulary.v1} old), ${stats.steps} steps, ${stats.downs} left downs (${stats.taps} of them taps judged late, down and up in one batch), ${stats.right} right clicks (${stats.rightBy.v2} by a fist, ${stats.rightBy.v1} by a peace sign), ${stats.ctrl} Ctrl downs, ${stats.wheels} wheel turns, ${stats.releases} releases (${stats.silences} for silence), ${stats.refused} presses refused, ${stats.heldAtEnd} streams cut off with something held`);
    // The fuzz is only worth its name if it actually got the machine to press things and then pulled the rug.
    expect(stats.steps).toBeGreaterThan(300_000);
    expect(stats.downs).toBeGreaterThan(1000);
    expect(stats.ctrl).toBeGreaterThan(300);
    expect(stats.right).toBeGreaterThan(15);
    expect(stats.heldAtEnd).toBeGreaterThan(100);
    // Both vocabularies pressed their right click, the late-judged tap really happened, and silence really fell mid-stream.
    expect(stats.rightBy.v2).toBeGreaterThan(15);
    expect(stats.rightBy.v1).toBeGreaterThan(0);
    expect(stats.taps).toBeGreaterThan(0);
    expect(stats.silences).toBeGreaterThan(100);
    for (const end of ENDS) expect(stats.ended[end]).toBe(STREAMS / ENDS.length);
  });
});
