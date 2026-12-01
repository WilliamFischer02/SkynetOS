import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandFrame } from '../packages/shared/hand-frame.js';
import { POSES, blendPose, mulberry32, type HandPose } from '../packages/shared/hand-synth.js';
import { METRIC_POSES, metricFrame, metricHand } from '../packages/shared/hand-synth-metric.js';
import { readHand, type HandPoseV2, type HandReading } from '../packages/shared/hand-vocab.js';
import type { WorkbenchAction } from '../packages/shared/workbench-control.js';
import { HandSampleBuilder, WB_HANDS, WorkbenchHands, palmsFacing, type WorkbenchHand, type WorkbenchHandSample } from '../packages/shared/workbench-hands.js';
import { WorkbenchSim } from '../packages/shared/workbench-sim.js';

/**
 * Hands in the Workbench (docs/14-WORKBENCH.md § Control, § Presence; packages/shared/workbench-hands.ts):
 * the pure mapping from a stream of hand samples to scene actions, in the vocabulary of 2026-11-30.
 *
 * Three kinds of stream, and what each can and cannot show:
 *
 *   - SYNTHETIC READINGS: samples written out as numbers, the classifier's answer included. They
 *     test the MAPPING: the vocabulary's table, and every way it must not fire.
 *   - THE SYNTHETIC HAND through the real classifier (hand-synth-metric.ts, hand-vocab.ts): that
 *     the two fit together. A model of a hand, not William's.
 *   - THE REAL RECORDINGS on this desk (userData/gesture/sessions: his hand in the OLD vocabulary,
 *     and five minutes of ordinary desk life). They are not in the repo and never will be (docs/13:
 *     nothing about his hands is), so those tests run where the files are and are skipped elsewhere.
 *     Held: DESK LIFE DOES NOTHING. Not a selection, not a drag, not a ring, not even a ray.
 *
 * No stream of William making the NEW gestures exists yet. Nothing here claims otherwise.
 */

const HZ = 60;
const DT = 1000 / HZ;
const TO_SCREEN: [number, number, number] = [0, 0, -1];

/** A reading as the classifier would give it for a hand plainly in that pose. */
function reading(pose: HandPoseV2, over: Partial<HandReading> = {}): HandReading {
  const base: Record<HandPoseV2, Omit<HandReading, 'pose'>> = {
    open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
    relaxed: { confidence: 0.6, aperture2: 0.4, apertureSource: '3d', together: 0.15, curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 }, pointing: null },
    point2: { confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] },
    pinch2: { confidence: 0.8, aperture2: 0.07, apertureSource: '3d', together: 0.1, curl: { index: 0.2, middle: 0.22, ring: 0.08, little: 0.08 }, pointing: null },
    fist: { confidence: 0.8, aperture2: 0.34, apertureSource: '3d', together: 0.09, curl: { index: 1, middle: 1, ring: 1, little: 1 }, pointing: null },
    other: { confidence: 0.5, aperture2: 0.25, apertureSource: '3d', together: 0.3, curl: { index: 0.3, middle: 0.3, ring: 0.3, little: 0.3 }, pointing: null }
  };
  const b = base[pose];
  return { pose, ...b, curl: { ...b.curl }, ...over };
}

function hand(pose: HandPoseV2 = 'open', over: Partial<WorkbenchHand> = {}, read: Partial<HandReading> = {}): WorkbenchHand {
  return { id: 1, side: 'right', palm: [0, 0, 0], normal: TO_SCREEN, conf: 0.95, reading: reading(pose, read), ...over };
}

let seq = 0;
function sample(t: number, hands: WorkbenchHand[], over: Partial<WorkbenchHandSample> = {}): WorkbenchHandSample {
  return { t, seq: seq++, frame: 'desk', presence: hands.length > 0, hands, pipelineMs: 2, ...over };
}

const tag = (a: WorkbenchAction): string => (a.kind === 'rotate' ? `rotate:${a.phase}` : a.kind === 'point' && a.on === false ? 'point:off' : a.kind);

/** Feed frames (each a function of the time since the feed began, ms) and collect what came out, in order. */
class Run {
  readonly hands: WorkbenchHands;
  readonly actions: WorkbenchAction[] = [];
  t = 1000;
  constructor(config: ConstructorParameters<typeof WorkbenchHands>[0] = {}) { this.hands = new WorkbenchHands(config); }
  feed(ms: number, at: (elapsed: number) => WorkbenchHand[], over: Partial<WorkbenchHandSample> = {}): this {
    const start = this.t;
    while (this.t - start < ms - 1e-6) {
      for (const a of this.hands.step(sample(this.t, at(this.t - start), over))) this.actions.push({ ...a });
      this.t += DT;
    }
    return this;
  }
  tags(): string[] { return this.actions.map(tag); }
  /** The tags with runs of the same one collapsed: the story of the stream. */
  story(): string[] { return this.tags().filter((x, i, all) => x !== all[i - 1]); }
  count(kind: string): number { return this.tags().filter((x) => x === kind).length; }
  last(kind: string): WorkbenchAction | undefined { return [...this.actions].reverse().find((a) => tag(a) === kind); }
  clear(): this { this.actions.length = 0; return this; }
  get feel() { return this.hands.feel; }
  /** An open hand offered until it has the ray, at `x, y` metres. */
  engaged(x = 0, y = 0): this { return this.feed(400, () => [hand('open', { palm: [x, y, 0] })]).clear(); }
}

const at = (pose: HandPoseV2, x = 0, y = 0, read: Partial<HandReading> = {}) => () => [hand(pose, { palm: [x, y, 0] }, read)];

/** The two fingers closing onto the thumb over `ms`, as the classifier would name each frame of it. */
const closing = (ms: number, x = 0, y = 0) => (elapsed: number): WorkbenchHand[] => {
  const k = Math.min(1, elapsed / ms);
  const aperture2 = 0.55 + (0.07 - 0.55) * k;
  const pose: HandPoseV2 = aperture2 >= 0.3 ? 'open' : aperture2 >= 0.15 ? 'other' : 'pinch2';
  return [hand(pose, { palm: [x, y, 0] }, { aperture2, together: 0.12 })];
};

describe('the clutch: a hand does nothing until it is offered', () => {
  it('an open hand, palm to the screen, has the ray after the dwell and not before', () => {
    const run = new Run().feed(WB_HANDS.engageDwellMs - DT, at('open'));
    expect(run.actions).toEqual([]);
    expect(run.feel.state).toBe('seen');
    run.feed(200, at('open'));
    expect(run.story()).toEqual(['point']);
    expect(run.feel.state).toBe('engaged');
    expect(run.hands.phase).toBe('pointing');
  });

  it('a slack hand, a hand turned away, a hand rushing past and a hand outside the box are seen and do nothing', () => {
    expect(new Run().feed(800, at('relaxed')).actions).toEqual([]);
    expect(new Run().feed(800, at('other')).actions).toEqual([]);
    // Palm down, as over a keyboard: open, and not offered.
    expect(new Run().feed(800, () => [hand('open', { normal: [0, -1, 0] })]).actions).toEqual([]);
    // Open and facing, passing through at 1.2 m/s.
    expect(new Run().feed(400, (ms) => [hand('open', { palm: [-0.24 + ms * 0.0012, 0, 0] })]).actions).toEqual([]);
    expect(new Run().feed(800, at('open', WB_HANDS.deskBox[0] + 0.05)).actions).toEqual([]);
    for (const run of [new Run().feed(800, at('relaxed')), new Run().feed(800, at('open', 0.4))]) expect(run.feel.state).toBe('seen');
  });

  it('a hand that ARRIVES as a pinch, as two fingers or as a fist starts nothing: none of them is an offer', () => {
    for (const pose of ['pinch2', 'point2', 'fist'] as const) {
      const run = new Run().feed(1500, (ms) => [hand(pose, { palm: [ms * 0.0001, 0, 0] })]);
      expect(run.actions, pose).toEqual([]);
      // Even let go of into an open hand at once: the open hand must still be offered for the dwell.
      run.feed(WB_HANDS.engageDwellMs - 2 * DT, at('open'));
      expect(run.actions, pose).toEqual([]);
    }
  });

  it('the classifier calling an offered hand relaxed for a frame does not start the dwell again', () => {
    const flicker = (ms: number): WorkbenchHand[] => [hand(Math.round(ms / DT) % 5 === 2 ? 'relaxed' : 'open')];
    expect(new Run().feed(400, flicker).count('point')).toBeGreaterThan(5);
    // Relaxed for longer than the gap is a withdrawal.
    const gone = new Run().feed(100, at('open')).feed(WB_HANDS.engageGapMs + 3 * DT, at('relaxed')).feed(WB_HANDS.engageDwellMs - 2 * DT, at('open'));
    expect(gone.actions).toEqual([]);
  });

  it('opens again: slack for the clutch time, turned away, or out of the box, and the ray goes; it must be offered again', () => {
    const slack = new Run().engaged().feed(WB_HANDS.clutchMs - 2 * DT, at('relaxed'));
    expect(slack.tags()).not.toContain('point:off');
    slack.feed(4 * DT, at('relaxed'));
    expect(slack.last('point:off')).toBeDefined();
    expect(slack.feel.state).toBe('seen');
    slack.clear().feed(WB_HANDS.engageDwellMs - 2 * DT, at('open'));
    expect(slack.actions).toEqual([]);
    slack.feed(100, at('open'));
    expect(slack.story()).toEqual(['point']);

    const away = new Run().engaged().feed(WB_HANDS.clutchMs + 100, () => [hand('open', { normal: [0, -1, 0] })]);
    expect(away.tags().filter((x) => x === 'point:off')).toHaveLength(1);
    const out = new Run().engaged().feed(50, at('open', WB_HANDS.deskBox[0] + WB_HANDS.boxExitMarginM + 0.02));
    expect(out.tags()).toEqual(['point:off']);
  });
});

describe('the ray', () => {
  it('appears where the hand is in its box, and moves by how far the hand moves', () => {
    const run = new Run().feed(400, at('open', 0.15, -0.1));
    const first = run.last('point') as { x: number; y: number };
    expect(first.x).toBeCloseTo(0.15 / WB_HANDS.deskBox[0], 6);
    expect(first.y).toBeCloseTo(-0.1 / WB_HANDS.deskBox[1], 6);
    // Held still for a second, then 5 cm to his right and 3 cm up, slowly.
    run.feed(500, at('open', 0.15, -0.1)).feed(1500, (ms) => [hand('open', { palm: [0.15 + Math.min(1, ms / 800) * 0.05, -0.1 + Math.min(1, ms / 800) * 0.03, 0] })]);
    const moved = run.last('point') as { x: number; y: number };
    expect(moved.x - first.x).toBeCloseTo(0.05 / WB_HANDS.reach[0], 2);
    expect(moved.y - first.y).toBeCloseTo(0.03 / WB_HANDS.reach[1], 2);
  });

  it('is steady on a noisy still hand: under a hundredth of the canvas with 3 mm of palm noise', () => {
    const rng = mulberry32(7);
    const noise = (): number => (rng() - 0.5) * 0.006;
    const run = new Run().engaged().feed(2000, () => [hand('open', { palm: [noise(), noise(), noise()] })]);
    const xs = run.actions.slice(30).map((a) => (a as { x: number }).x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.01);
  });

  it('leans with the wrist: the palm turned, the hand not moved, moves the aim that way and only a little', () => {
    const run = new Run().engaged();
    const before = run.feed(100, at('open')).last('point') as { x: number; y: number };
    const turned: [number, number, number] = [Math.sin((20 * Math.PI) / 180), 0, -Math.cos((20 * Math.PI) / 180)];
    const after = run.feed(1200, () => [hand('open', { normal: turned })]).last('point') as { x: number; y: number };
    // tan(20 degrees) of the 6 cm plane, over the reach.
    expect(after.x - before.x).toBeCloseTo((Math.tan((20 * Math.PI) / 180) * WB_HANDS.leanM) / WB_HANDS.reach[0], 2);
    expect(after.y - before.y).toBeCloseTo(0, 3);
  });

  it("the canvas's edge is a wall: pushing into it stores nothing, and coming back answers at once", () => {
    const run = new Run().engaged(0.2, 0);
    run.feed(1500, (ms) => [hand('open', { palm: [0.2 + Math.min(0.09, ms * 0.0001), 0, 0] })]);
    expect((run.last('point') as { x: number }).x).toBe(1);
    // 2 cm back from wherever the hand got to: a tenth of the canvas, at once.
    run.feed(1200, (ms) => [hand('open', { palm: [0.29 - Math.min(0.02, ms * 0.00005), 0, 0] })]);
    expect((run.last('point') as { x: number }).x).toBeCloseTo(1 - 0.02 / WB_HANDS.reach[0], 2);
  });

  it("reads the camera's frame as his own: his right is its -x, and up is its -y", () => {
    const cam = (x: number, y: number): WorkbenchHand => hand('open', { palm: [x, y, 0.55] });
    const run = new Run().feed(600, () => [cam(0, 0.1)], { frame: 'camera' });
    const first = run.last('point') as { x: number; y: number };
    // 10 cm below the lens's axis is below the middle of the view.
    expect(first.y).toBeLessThan(0);
    run.feed(1500, (ms) => [cam(-Math.min(0.04, ms * 0.00008), 0.1 - Math.min(0.03, ms * 0.00006))], { frame: 'camera' });
    const moved = run.last('point') as { x: number; y: number };
    expect(moved.x - first.x).toBeCloseTo(0.04 / WB_HANDS.reach[0], 2);
    expect(moved.y - first.y).toBeCloseTo(0.03 / WB_HANDS.reach[1], 2);
    // And a hand outside the camera's own box (too near the lens) is not offered.
    expect(new Run().feed(600, () => [hand('open', { palm: [0, 0, 0.2] })], { frame: 'camera' }).actions).toEqual([]);
  });
});

describe('two fingers to the thumb: the tap', () => {
  it('contact then release selects, once, on release', () => {
    const run = new Run().engaged().feed(120, closing(120));
    expect(run.tags()).not.toContain('select');
    expect(run.hands.phase).toBe('pinched');
    run.feed(80, at('pinch2'));
    expect(run.tags()).not.toContain('select');
    run.feed(200, at('open'));
    expect(run.count('select')).toBe(1);
    expect(run.hands.phase).toBe('pointing');
    // The select is preceded, in the same breath, by where it lands.
    const i = run.tags().indexOf('select');
    expect(run.tags()[i - 1]).toBe('point');
  });

  it('lands where the ray was when the fingers STARTED closing, though the hand drifts while it taps', () => {
    const run = new Run().engaged().feed(600, at('open'));
    const aimed = run.last('point') as { x: number; y: number };
    // The hand sinks 12 mm and slides 8 mm while the fingers close and touch.
    const drift = (ms: number): [number, number, number] => [Math.min(1, ms / 250) * 0.008, -Math.min(1, ms / 250) * 0.012, 0];
    run.clear().feed(120, (ms) => [hand(closing(120)(ms)[0]!.reading.pose, { palm: drift(ms) }, { aperture2: closing(120)(ms)[0]!.reading.aperture2 })]);
    run.feed(100, (ms) => [hand('pinch2', { palm: drift(120 + ms) })]).feed(60, (ms) => [hand('open', { palm: drift(220 + ms) })]);
    const i = run.tags().indexOf('select');
    expect(i).toBeGreaterThan(0);
    const landed = run.actions[i - 1] as { x: number; y: number };
    expect(Math.hypot(landed.x - aimed.x, landed.y - aimed.y)).toBeLessThan(0.012);
    // Had it landed where the hand was at release, it would be a tenth of the canvas lower.
    expect(0.012 / WB_HANDS.reach[1]).toBeGreaterThan(0.09);
    // And the ray carries on from where it landed: the drift is not paid back as a jump.
    run.feed(200, (ms) => [hand('open', { palm: drift(300 + ms) })]);
    const after = run.last('point') as { x: number; y: number };
    // (What is left is the palm filter finishing its catch-up of the last few millimetres: a third of the drift, never the whole.)
    expect(Math.hypot(after.x - landed.x, after.y - landed.y)).toBeLessThan(0.035);
  });

  it('is not a tap when held too long, carried, flickered, or when the hand went on closing into a fist', () => {
    const long = new Run().engaged().feed(120, closing(120)).feed(WB_HANDS.tapMaxMs + 100, at('pinch2')).feed(300, at('open'));
    expect(long.count('select')).toBe(0);
    const carried = new Run().engaged().feed(120, closing(120)).feed(300, (ms) => [hand('pinch2', { palm: [ms * 0.0002, 0, 0] })]).feed(300, (ms) => [hand('open', { palm: [0.06, 0, 0] })]);
    expect(carried.count('select')).toBe(0);
    // One frame of "pinch2" out of nowhere: shorter than a contact can be.
    const flicker = new Run().engaged().feed(DT, at('pinch2')).feed(300, at('open'));
    expect(flicker.count('select')).toBe(0);
    const intoFist = new Run().engaged().feed(120, closing(120)).feed(60, at('pinch2')).feed(100, at('other', 0, 0, { curl: { index: 0.8, middle: 0.8, ring: 0.8, little: 0.8 } })).feed(600, at('fist'));
    expect(intoFist.count('select')).toBe(0);
    // ...and it IS a fist, made from an open hand a moment ago and held: after its dwell, the ring.
    expect(intoFist.count('context')).toBe(1);
    // The classifier dropping the pose for a frame while the fingers are still on the thumb is not a release: one tap, not two.
    const edge = new Run().engaged().feed(120, closing(120)).feed(50, at('pinch2')).feed(DT, at('other', 0, 0, { aperture2: 0.12 })).feed(50, at('pinch2')).feed(300, at('open'));
    expect(edge.count('select')).toBe(1);
  });

  it('is not a tap from a hand that was not open a moment ago, or that is on its way somewhere', () => {
    // Slack for 600 ms (the clutch held open so only this rule is tested), then "pinch2".
    const stale = new Run({ clutchMs: 5000 }).engaged().feed(600, at('other')).feed(100, at('pinch2')).feed(300, at('open'));
    expect(stale.count('select')).toBe(0);
    // Moving at 0.6 m/s as the fingers touch: a hand leaving, not a tap.
    const leaving = new Run().engaged().feed(400, (ms) => [hand(ms < 250 ? 'open' : 'pinch2', { palm: [ms * 0.0006, 0, 0] })]).feed(200, at('open', 0.24));
    expect(leaving.count('select')).toBe(0);
    // Palm turned right away from the screen when the fingers meet (picking something up).
    const turned = new Run().engaged().feed(120, closing(120)).clear();
    const picking = new Run().engaged().feed(60, () => [hand('open', { normal: [0, -1, 0] })]).feed(100, () => [hand('pinch2', { normal: [0, -1, 0] })]).feed(200, at('open'));
    expect(picking.count('select')).toBe(0);
    expect(turned.hands.phase).toBe('pinched');
  });

  it('the fingers closing is felt before they touch: `closing` rises from 0 toward 1', () => {
    const run = new Run().engaged().feed(600, at('open'));
    expect(run.feel.closing).toBeLessThan(0.05);
    run.feed(60, closing(120));
    const half = run.feel.closing;
    expect(half).toBeGreaterThan(0.3);
    expect(half).toBeLessThan(0.8);
    expect(run.hands.phase).toBe('pointing');
    run.feed(60, (ms) => closing(120)(60 + ms));
    expect(run.feel.closing).toBeGreaterThan(0.9);
  });
});

describe('two fingers pointing: hold and drag', () => {
  const dragTo = (x0: number, perMs: number) => (ms: number): WorkbenchHand[] => [hand('point2', { palm: [x0 + ms * perMs, 0, 0] })];

  it('takes hold after the hold time, grabs once the hand has travelled past the slop, drags, and releases on letting go', () => {
    const run = new Run().engaged().feed(WB_HANDS.grabHoldMs - 2 * DT, at('point2'));
    expect(run.hands.phase).toBe('hold');
    expect(run.tags()).not.toContain('rotate:grab');
    expect(run.feel.hold).toBeGreaterThan(0.5);
    expect(run.feel.hold).toBeLessThan(1);
    run.feed(500, dragTo(0, 0.0002));
    expect(run.count('rotate:grab')).toBe(1);
    expect(run.count('rotate:drag')).toBeGreaterThan(10);
    expect(run.feel).toMatchObject({ dragging: true, hold: 1 });
    expect(run.feel.dragX).toBeGreaterThan(0.2);
    run.feed(200, at('open', 0.1));
    expect(run.count('rotate:release')).toBe(1);
    expect(run.story().filter((x) => x.startsWith('rotate'))).toEqual(['rotate:grab', 'rotate:drag', 'rotate:release']);
    expect(run.hands.phase).toBe('pointing');
  });

  it('the globe is grabbed where the ray is, not a slop away: the first drag is a small step from the grab', () => {
    const run = new Run().engaged().feed(200, at('open'));
    const aim = run.last('point') as { x: number; y: number };
    run.feed(600, dragTo(0, 0.0002));
    const grab = run.actions.find((a) => tag(a) === 'rotate:grab') as { x: number; y: number };
    const drag = run.actions.find((a) => tag(a) === 'rotate:drag') as { x: number; y: number };
    expect(grab.x).toBeCloseTo(aim.x, 3);
    expect(grab.y).toBeCloseTo(aim.y, 3);
    expect(Math.abs(drag.x - grab.x)).toBeLessThan(0.03);
  });

  it('cannot start by accident: too brief, or held still, or not from an open hand, grabs nothing', () => {
    const brief = new Run().engaged().feed(WB_HANDS.grabHoldMs - 3 * DT, dragTo(0, 0.0004)).feed(300, at('open', 0.03));
    expect(brief.tags().some((x) => x.startsWith('rotate'))).toBe(false);
    const still = new Run().engaged().feed(1500, at('point2'));
    expect(still.tags().some((x) => x.startsWith('rotate'))).toBe(false);
    expect(still.feel.hold).toBe(1);
    const stale = new Run({ clutchMs: 5000 }).engaged().feed(600, at('other')).feed(800, dragTo(0, 0.0002));
    expect(stale.tags().some((x) => x.startsWith('rotate'))).toBe(false);
    // A hand sweeping out of the box with two fingers out: too fast to have meant it.
    const leaving = new Run().engaged().feed(300, (ms) => [hand(ms < 150 ? 'open' : 'point2', { palm: [ms * 0.0008, 0, 0] })]);
    expect(leaving.tags().some((x) => x.startsWith('rotate'))).toBe(false);
  });

  it('thrown, the globe coasts; set down, it stays (through the simulation)', () => {
    const play = (stopFirst: boolean): number => {
      const sim = new WorkbenchSim();
      sim.setAspect(16 / 9);
      sim.apply({ kind: 'enter', t: 0 });
      sim.scrubTo(2000);
      const run = new Run().engaged().feed(200, at('point2')).feed(300, dragTo(0, 0.0004));
      if (stopFirst) run.feed(300, at('point2', 0.12));
      run.feed(100, (ms) => [hand('open', { palm: [0.12 + (stopFirst ? 0 : ms * 0.0004), 0, 0] })]);
      for (const a of run.actions) sim.apply(a);
      // One frame on: a spin too slow to see is no spin.
      sim.advance(1000 / 60);
      return sim.spin;
    };
    expect(play(false)).toBeGreaterThan(0.2);
    expect(play(true)).toBe(0);
  });

  it('survives the pose flickering for a frame or two, and a dropped frame; a lost hand lets go without a throw', () => {
    const flicker = new Run().engaged().feed(200, at('point2')).feed(400, (ms) => [hand(Math.round(ms / DT) % 9 === 4 ? 'other' : 'point2', { palm: [ms * 0.0003, 0, 0] })]);
    expect(flicker.count('rotate:grab')).toBe(1);
    expect(flicker.count('rotate:release')).toBe(0);
    // The model drops frames while depth still sees the hand: coast.
    flicker.feed(WB_HANDS.lostMs - 2 * DT, () => [], { presence: true });
    expect(flicker.tags()).not.toContain('rotate:cancel');
    flicker.feed(4 * DT, () => [], { presence: true });
    expect(flicker.story().slice(-2)).toEqual(['rotate:cancel', 'point:off']);
    expect(flicker.count('rotate:release')).toBe(0);
    // Depth sees nothing either: it has left, and is let go of much sooner.
    const gone = new Run().engaged().feed(200, at('point2')).feed(300, dragTo(0, 0.0003)).clear().feed(WB_HANDS.goneMs + 2 * DT, () => []);
    expect(gone.story()).toEqual(['rotate:cancel', 'point:off']);
  });
});

describe('the fist, held: options', () => {
  it('held still for the dwell opens the ring once; it fires again only after the hand has been open', () => {
    const run = new Run().engaged().feed(100, at('other', 0, 0, { curl: { index: 0.6, middle: 0.6, ring: 0.6, little: 0.6 } })).feed(WB_HANDS.fistDwellMs - 3 * DT, at('fist'));
    expect(run.count('context')).toBe(0);
    expect(run.feel.dwell).toBeGreaterThan(0.8);
    expect(run.feel.dwell).toBeLessThan(1);
    run.feed(100, at('fist'));
    expect(run.count('context')).toBe(1);
    expect(run.feel.dwell).toBe(1);
    run.feed(2000, at('fist'));
    expect(run.count('context')).toBe(1);
    // Opened and closed again: once more.
    run.feed(300, at('open')).feed(100, at('other')).feed(WB_HANDS.fistDwellMs + 100, at('fist'));
    expect(run.count('context')).toBe(2);
  });

  it('a fist in passing, a fist carried about, and a fist that did not begin from an open hand open nothing', () => {
    const passing = new Run().engaged().feed(WB_HANDS.fistDwellMs - 100, at('fist')).feed(300, at('open'));
    expect(passing.count('context')).toBe(0);
    expect(passing.feel.dwell).toBe(0);
    const carried = new Run().engaged().feed(100, at('fist')).feed(1500, (ms) => [hand('fist', { palm: [Math.sin(ms / 150) * 0.08, 0, 0] })]);
    expect(carried.count('context')).toBe(0);
    const stale = new Run({ clutchMs: 5000 }).engaged().feed(900, at('other')).feed(1000, at('fist'));
    expect(stale.count('context')).toBe(0);
  });

  it('the ring is for what the ray was on when the hand began to close, and the ray does not wander meanwhile', () => {
    const run = new Run().engaged().feed(400, at('open'));
    const aimed = run.last('point') as { x: number; y: number };
    run.clear().feed(900, (ms) => [hand(ms < 80 ? 'other' : 'fist', { palm: [0, -Math.min(0.01, ms * 0.00005), 0] })]);
    const points = run.actions.filter((a) => tag(a) === 'point') as { x: number; y: number }[];
    for (const p of points) expect(Math.hypot(p.x - aimed.x, p.y - aimed.y)).toBeLessThan(0.01);
    expect(run.count('context')).toBe(1);
  });
});

describe('two hands: the size of the sphere', () => {
  const facing = (gap: number, pose: HandPoseV2 = 'open'): WorkbenchHand[] => [
    hand(pose, { id: 1, palm: [gap / 2, 0, 0], normal: [-1, 0, 0] }),
    hand(pose, { id: 2, side: 'left', palm: [-gap / 2, 0, 0], normal: [1, 0, 0] })
  ];

  it('palms facing and held still take the sphere; apart expands, together contracts, tremor does nothing', () => {
    expect(palmsFacing(facing(0.3)[0]!, facing(0.3)[1]!, 50)).toBe(true);
    const run = new Run().feed(WB_HANDS.zoomStillMs + 60, () => facing(0.3));
    expect(run.hands.phase).toBe('zooming');
    expect(run.actions).toEqual([]);
    run.feed(300, (ms) => facing(0.3 + Math.sin(ms / 30) * 0.01));
    expect(run.count('expand')).toBe(0);
    run.feed(400, (ms) => facing(0.3 + ms * 0.0003));
    const grown = run.actions.filter((a) => a.kind === 'expand').reduce((f, a) => f * (a as { factor: number }).factor, 1);
    expect(grown).toBeCloseTo((0.3 + 0.12 - WB_HANDS.zoomDeadbandM) / 0.3, 1);
    expect(run.feel.zoom).toBeGreaterThan(1.2);
    run.clear().feed(600, (ms) => facing(Math.max(0.15, 0.42 - ms * 0.0006)));
    const shrunk = run.actions.filter((a) => a.kind === 'expand').reduce((f, a) => f * (a as { factor: number }).factor, 1);
    expect(shrunk).toBeLessThan(0.6);
  });

  it('two hands side by side, offered to the screen, are not a zoom; and it ends when a hand goes, to be offered again', () => {
    const side = (): WorkbenchHand[] => [hand('open', { id: 1, palm: [0.15, 0, 0] }), hand('open', { id: 2, side: 'left', palm: [-0.15, 0, 0] })];
    const beside = new Run().feed(800, side);
    expect(beside.count('expand')).toBe(0);
    expect(beside.hands.phase).toBe('pointing');
    const run = new Run().feed(400, () => facing(0.3)).feed(200, (ms) => facing(0.3 + ms * 0.0004));
    expect(run.count('expand')).toBeGreaterThan(0);
    run.clear().feed(100, () => [hand('open', { id: 1, palm: [0.19, 0, 0], normal: [-1, 0, 0] })]);
    expect(run.hands.phase).toBe('seen');
    expect(run.actions).toEqual([]);
  });

  it('a ray in one hand is put down when the second takes the sphere with it', () => {
    const run = new Run().engaged(0.15, 0).feed(600, () => facing(0.3));
    expect(run.story()).toEqual(['point', 'point:off']);
    expect(run.hands.phase).toBe('zooming');
  });
});

describe('what the hand feels like: the measured quantities, for the animation engine', () => {
  it('nobody, a hand seen, a hand engaged', () => {
    const run = new Run();
    run.feed(100, () => []);
    expect(run.feel).toMatchObject({ state: 'none', phase: 'idle', trust: 0 });
    run.feed(100, at('relaxed', 0.15, 0.1));
    expect(run.feel).toMatchObject({ state: 'seen', phase: 'seen', pose: 'relaxed', side: 'right' });
    // Shown where it is in its box.
    expect(run.feel.x).toBeCloseTo(0.5, 6);
    expect(run.feel.y).toBeCloseTo(0.5, 6);
    run.feed(400, at('open', 0.15, 0.1));
    expect(run.feel).toMatchObject({ state: 'engaged', phase: 'pointing', pose: 'open' });
    expect(run.feel.trust).toBeGreaterThan(0.99);
    expect(run.feel.unsure).toBe(false);
  });

  it('the ray has a velocity while the hand moves and none when it stops', () => {
    const run = new Run().engaged().feed(500, (ms) => [hand('open', { palm: [ms * 0.0002, 0, 0] })]);
    // 0.2 m/s over a reach of 0.2 m: one canvas half-width a second.
    expect(run.feel.vx).toBeGreaterThan(0.7);
    expect(run.feel.vx).toBeLessThan(1.2);
    expect(run.feel.speed).toBeCloseTo(0.2, 1);
    run.feed(700, at('open', 0.1));
    expect(Math.abs(run.feel.vx)).toBeLessThan(0.03);
  });

  it('a hand the daemon halves its score for is read, obeyed, and said to be unsure', () => {
    const run = new Run().feed(600, () => [hand('open', { conf: 0.49 })]);
    expect(run.feel.state).toBe('engaged');
    expect(run.feel.unsure).toBe(true);
    expect(run.feel.trust).toBeCloseTo(0.49 / WB_HANDS.sureConf, 2);
    // Sure again, and it says so.
    run.feed(600, at('open'));
    expect(run.feel.unsure).toBe(false);
    // Below the floor it is not read at all.
    const barely = new Run().feed(600, () => [hand('open', { conf: 0.2 })]);
    expect(barely.actions).toEqual([]);
    expect(barely.feel.state).toBe('none');
  });

  it('each finger is as long as it is extended', () => {
    const run = new Run().engaged().feed(100, at('point2'));
    expect(Array.from(run.feel.fingers).map((v) => Math.round(v * 100) / 100)).toEqual([0.97, 0.97, 0.05, 0.05, 1]);
    run.feed(100, at('open')).feed(200, at('pinch2', 0, 0, { aperture2: 0.07 }));
    expect(run.feel.fingers[4]).toBeLessThan(0.2);
  });
});

describe('streams', () => {
  it('a gap is a loss, an older sample is ignored, and a different hand is a different hand', () => {
    const run = new Run().engaged().feed(100, at('open'));
    run.t += WB_HANDS.maxGapMs + 50;
    run.clear().feed(DT, at('open'));
    expect(run.story()).toEqual(['point:off']);
    expect(run.feel.state).toBe('seen');
    run.clear();
    expect(run.hands.step(sample(run.t - 500, [hand('open')]))).toEqual([]);
    // Another id, 30 cm away: the first hand's ray goes, and the new one must be offered.
    const two = new Run().engaged(-0.15, 0).feed(DT, () => [hand('open', { id: 9, palm: [0.15, 0, 0] })]);
    expect(two.story()).toEqual(['point:off']);
    // The SAME place under a new id (the tracker lost and found it): the same hand, and the ray stays.
    const same = new Run().engaged().feed(100, () => [hand('open', { id: 9, palm: [0.01, 0, 0] })]);
    expect(same.tags()).not.toContain('point:off');
    expect(same.count('point')).toBeGreaterThan(3);
  });

  it('reset lets go of everything it held', () => {
    const run = new Run().engaged().feed(200, at('point2')).feed(300, (ms) => [hand('point2', { palm: [ms * 0.0003, 0, 0] })]);
    expect(run.hands.phase).toBe('dragging');
    expect(run.hands.reset(run.t).map(tag)).toEqual(['rotate:cancel', 'point:off']);
    expect(run.hands.phase).toBe('idle');
    expect(run.feel.state).toBe('none');
  });
});

describe("main's half: a HandFrame becomes a sample", () => {
  it('reads each hand with the shared classifier, names the pointer hand first, and carries the palm, its normal, the confidence and the side', () => {
    const builder = new HandSampleBuilder();
    const left = metricHand(POSES.fist, { at: [-0.15, 0, 0], id: 4, chirality: 'left' });
    const right = metricHand(POSES.open, { at: [0.12, 0.02, 0], id: 7, conf: 0.91 });
    const s = builder.build(metricFrame({ seq: 12, tMs: 500, hands: [left, right] }), 9000);
    expect(s).toMatchObject({ seq: 12, frame: 'desk', presence: true, pipelineMs: 2 });
    expect(s.hands.map((h) => [h.id, h.side, h.reading.pose])).toEqual([[7, 'right', 'open'], [4, 'left', 'fist']]);
    expect(s.hands[0]!.palm).toEqual(right.palm);
    expect(s.hands[0]!.normal).toEqual(right.palm_normal);
    expect(s.hands[0]!.conf).toBe(0.91);
    expect(s.hands[0]!.reading).toEqual(readHand(right));
    // The hand that has the pointer keeps it, though the other is now the right one by the model's word.
    const swapped = builder.build(metricFrame({ seq: 13, tMs: 516.7, hands: [{ ...left, side: 'right' }, { ...right, side: 'unknown' }] }), 9016.7);
    expect(swapped.hands[0]!.id).toBe(7);
    // No more than two hands go on.
    const three = builder.build(metricFrame({ seq: 14, tMs: 533.3, hands: [left, right, metricHand(POSES.open, { id: 11, at: [0, 0.1, 0] })] }), 9033.3);
    expect(three.hands).toHaveLength(2);
  });

  it("stamps main's clock, spaced as the camera captured: a late main puts no jitter into a velocity", () => {
    const builder = new HandSampleBuilder();
    const frame = (i: number): HandFrame => metricFrame({ seq: i, tMs: 100 + i * DT, hands: [] });
    const first = builder.build(frame(0), 5000);
    // Main is 0, 9 and 3 ms late for the next three.
    const ts = [builder.build(frame(1), 5000 + DT), builder.build(frame(2), 5000 + 2 * DT + 9), builder.build(frame(3), 5000 + 3 * DT + 3)].map((s) => s.t - first.t);
    expect(ts[0]).toBeCloseTo(DT, 6);
    expect(ts[1]).toBeCloseTo(2 * DT, 6);
    expect(ts[2]).toBeCloseTo(3 * DT, 6);
    // The daemon restarted: its clock counts from zero again. The sample clock goes on, forward.
    const after = builder.build(metricFrame({ seq: 0, tMs: 3, hands: [] }), 6000);
    expect(after.t).toBeCloseTo(6000, 6);
    expect(builder.build(metricFrame({ seq: 1, tMs: 3 + DT, hands: [] }), 6000 + DT + 4).t - after.t).toBeCloseTo(DT, 6);
  });
});

describe('the synthetic hand, through the real classifier', () => {
  const rng = mulberry32(3);
  class Hand {
    readonly builder = new HandSampleBuilder();
    readonly hands = new WorkbenchHands();
    readonly actions: WorkbenchAction[] = [];
    t = 0;
    n = 0;
    play(ms: number, pose: (k: number) => HandPose, where: (elapsed: number) => [number, number, number] = () => [0, 0, 0]): this {
      const count = Math.max(1, Math.round(ms / DT));
      for (let i = 0; i < count; i++) {
        const h = metricHand(pose(count === 1 ? 1 : i / (count - 1)), { at: where(i * DT), noiseM: 0.0008, rng });
        for (const a of this.hands.step(this.builder.build(metricFrame({ seq: this.n++, tMs: this.t, hands: [h] }), 7000 + this.t))) this.actions.push({ ...a });
        this.t += DT;
      }
      return this;
    }
    count(kind: string): number { return this.actions.map(tag).filter((x) => x === kind).length; }
  }
  const OPEN = POSES.open;

  it('the poses it is given are the poses the classifier names (if this fails, the two files have parted)', () => {
    expect(readHand(metricHand(OPEN)).pose).toBe('open');
    expect(readHand(metricHand(METRIC_POSES.pinch2)).pose).toBe('pinch2');
    expect(readHand(metricHand(METRIC_POSES.point2)).pose).toBe('point2');
    expect(readHand(metricHand(POSES.fistThumbBeside)).pose).toBe('fist');
  });

  it('open, tap, open: one selection', () => {
    const h = new Hand().play(500, () => OPEN).play(130, (k) => blendPose(OPEN, METRIC_POSES.pinch2, k)).play(90, () => METRIC_POSES.pinch2).play(130, (k) => blendPose(METRIC_POSES.pinch2, OPEN, k)).play(300, () => OPEN);
    expect(h.count('select')).toBe(1);
    expect(h.actions.some((a) => a.kind === 'rotate' || a.kind === 'context' || a.kind === 'expand')).toBe(false);
  });

  it('open, two fingers, carried 10 cm, open: one grab, a drag, one release', () => {
    const h = new Hand().play(500, () => OPEN).play(150, (k) => blendPose(OPEN, METRIC_POSES.point2, k)).play(200, () => METRIC_POSES.point2)
      .play(500, () => METRIC_POSES.point2, (ms) => [ms * 0.0002, 0, 0]).play(150, (k) => blendPose(METRIC_POSES.point2, OPEN, k), () => [0.1, 0, 0]).play(200, () => OPEN, () => [0.1, 0, 0]);
    expect(h.count('rotate:grab')).toBe(1);
    expect(h.count('rotate:drag')).toBeGreaterThan(15);
    expect(h.count('rotate:release')).toBe(1);
    expect(h.count('select')).toBe(0);
  });

  it('open, a fist held, open: the ring, once; and the fist on its way through is no tap', () => {
    const h = new Hand().play(500, () => OPEN).play(200, (k) => blendPose(OPEN, POSES.fistThumbBeside, k)).play(700, () => POSES.fistThumbBeside).play(200, (k) => blendPose(POSES.fistThumbBeside, OPEN, k)).play(300, () => OPEN);
    expect(h.count('context')).toBe(1);
    expect(h.count('select')).toBe(0);
    expect(h.actions.some((a) => a.kind === 'rotate')).toBe(false);
  });

  it('a minute of an open hand wandering about with tremor selects nothing, grabs nothing and opens nothing', () => {
    const h = new Hand().play(60_000, () => POSES.openRelaxed, (ms) => [Math.sin(ms / 900) * 0.12, Math.cos(ms / 1300) * 0.07, Math.sin(ms / 2100) * 0.05]);
    expect(h.count('point')).toBeGreaterThan(3000);
    expect(h.actions.some((a) => a.kind !== 'point')).toBe(false);
  });
});

/* ────────────────────────── the real recordings ────────────────────────── */

const SESSIONS = join(process.env['APPDATA'] ?? '', 'SkynetOS', 'gesture', 'sessions');
const DESK_LIFE = join(SESSIONS, '20261130-145205-mediapipe.jsonl');
const OLD_VOCABULARY = join(SESSIONS, '20261130-145004-mediapipe.jsonl');

interface Replay { frames: number; withHand: number; seconds: number; actions: Record<string, number>; engagements: number; engagedFrames: number; unsureFrames: number; maxGapMs: number }

/** A recording (HandFrame JSON lines) through the builder and the mapping, exactly as main and the window would. */
function replay(file: string): Replay {
  const builder = new HandSampleBuilder();
  const hands = new WorkbenchHands();
  const out: Replay = { frames: 0, withHand: 0, seconds: 0, actions: {}, engagements: 0, engagedFrames: 0, unsureFrames: 0, maxGapMs: 0 };
  let t0 = Number.NaN;
  let last = 'idle';
  let lastT = Number.NaN;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line) as HandFrame;
    if (frame.type !== 'frame') continue;
    const capture = frame.t_capture_ns / 1e6;
    if (Number.isNaN(t0)) t0 = capture;
    if (!Number.isNaN(lastT)) out.maxGapMs = Math.max(out.maxGapMs, capture - lastT);
    lastT = capture;
    // Main's clock: the capture time, a few milliseconds late, as it would be.
    for (const a of hands.step(builder.build(frame, 50_000 + (capture - t0) + 4))) out.actions[tag(a)] = (out.actions[tag(a)] ?? 0) + 1;
    out.frames++;
    out.seconds = (capture - t0) / 1000;
    if (frame.hands.length) out.withHand++;
    const feel = hands.feel;
    if (feel.state === 'engaged') out.engagedFrames++;
    if (frame.hands.length && feel.unsure) out.unsureFrames++;
    if (feel.phase === 'pointing' && last === 'seen') out.engagements++;
    last = feel.phase;
  }
  return out;
}

describe.skipIf(!existsSync(DESK_LIFE))("William's desk, recorded: five minutes of ordinary desk life", () => {
  it('does NOTHING: no selection, no drag, no ring, no resize, not even a ray', () => {
    const r = replay(DESK_LIFE);
    // It is the recording it says it is: about five minutes, with hands in view for some of it.
    expect(r.seconds).toBeGreaterThan(280);
    expect(r.frames).toBeGreaterThan(17_000);
    expect(r.withHand).toBeGreaterThan(1000);
    expect(r.actions).toEqual({});
    expect(r.engagements).toBe(0);
    expect(r.engagedFrames).toBe(0);
  });

  it('still does nothing with the clutch far looser than it is set: the margin is real', () => {
    const builder = new HandSampleBuilder();
    const loose = new WorkbenchHands({ engageDeg: 70, engageDwellMs: 100, engageGapMs: 100 });
    const kinds = new Set<string>();
    let t0 = Number.NaN;
    for (const line of readFileSync(DESK_LIFE, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const frame = JSON.parse(line) as HandFrame;
      if (frame.type !== 'frame') continue;
      if (Number.isNaN(t0)) t0 = frame.t_capture_ns / 1e6;
      for (const a of loose.step(builder.build(frame, 50_000 + frame.t_capture_ns / 1e6 - t0))) if (a.kind !== 'point') kinds.add(tag(a));
    }
    expect([...kinds]).toEqual([]);
  });
});

describe.skipIf(!existsSync(OLD_VOCABULARY))("William's hand, recorded in the OLD vocabulary: what the new mapping makes of it", () => {
  it('his offered open hand takes the ray, his two hands resize, and his index pinches, peace signs and passing fists select and open nothing', () => {
    const r = replay(OLD_VOCABULARY);
    expect(r.seconds).toBeGreaterThan(80);
    // The clutch closes on his real hand: the ray is his for a good part of the minute and a half.
    expect(r.engagements).toBeGreaterThanOrEqual(10);
    expect(r.engagedFrames).toBeGreaterThan(2000);
    expect(r.actions['point'] ?? 0).toBeGreaterThan(1500);
    expect(r.actions['expand'] ?? 0).toBeGreaterThan(100);
    // The old gestures are not the new ones. An index-only pinch is not two fingers to the thumb.
    expect(r.actions['select'] ?? 0).toBe(0);
    expect(r.actions['context'] ?? 0).toBe(0);
    expect(r.actions['rotate:grab'] ?? 0).toBe(0);
    // And the daemon was unsure of his hand's depth for most of it: said, not hidden.
    expect(r.unsureFrames / r.withHand).toBeGreaterThan(0.5);
    // The camera really delivers sixty a second: nothing here was a gap.
    expect(r.maxGapMs).toBeLessThan(WB_HANDS.maxGapMs);
  });
});

describe('house rules', () => {
  it('reads no clock and starts no timer: every decision is made from the timestamps it is given', () => {
    const dir = join(__dirname, '../packages/shared');
    const files = readdirSync(dir).filter((f) => /^workbench-.*\.ts$/.test(f));
    expect(files).toContain('workbench-hands.ts');
    expect(files).toContain('workbench-motion.ts');
    for (const file of files) {
      const s = readFileSync(join(dir, file), 'utf8');
      expect(s, file).not.toMatch(/Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame/);
    }
  });

  it('the same stream gives the same actions at 30, 60 and 90 samples a second', () => {
    const story = (hz: number): string[] => {
      const hands = new WorkbenchHands();
      const tags: string[] = [];
      const pose = (ms: number): HandPoseV2 => (ms < 500 ? 'open' : ms < 600 ? 'other' : ms < 700 ? 'pinch2' : ms < 1200 ? 'open' : ms < 2200 ? 'point2' : 'open');
      for (let ms = 0; ms < 2600; ms += 1000 / hz) {
        const x = ms > 1400 && ms < 2200 ? (ms - 1400) * 0.0002 : ms >= 2200 ? 0.16 : 0;
        for (const a of hands.step(sample(1000 + ms, [hand(pose(ms), { palm: [x, 0, 0] }, pose(ms) === 'other' ? { aperture2: 0.22 } : {})]))) tags.push(tag(a));
      }
      return tags.filter((x, i, all) => x !== all[i - 1]);
    };
    const at60 = story(60);
    expect(at60).toEqual(['point', 'select', 'point', 'rotate:grab', 'rotate:drag', 'rotate:release', 'point']);
    expect(story(30)).toEqual(at60);
    expect(story(90)).toEqual(at60);
  });
});
