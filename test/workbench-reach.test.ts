import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { HandFrame } from '../packages/shared/hand-frame.js';
import type { HandPoseV2, HandReading } from '../packages/shared/hand-vocab.js';
import type { WorkbenchAction } from '../packages/shared/workbench-control.js';
import { HandSampleBuilder, WB_HANDS, WorkbenchHands, type WorkbenchHand, type WorkbenchHandSample, type WorkbenchHandsConfig } from '../packages/shared/workbench-hands.js';
import { createMotionInput, senseHand } from '../packages/shared/workbench-motion.js';
import { DEFAULT_REACH, REACH_LIMITS, REACH_VERSION, reachHands, reachMap, reachPoint, reachTravel, readReach, type ReachProfile } from '../packages/shared/workbench-reach.js';
import { genericLines, type GenericSegment } from './helpers/generic-hand-session.js';

/**
 * A reach that fits how he sits (packages/shared/workbench-reach.ts; docs/14-WORKBENCH-IDEAS § 26).
 *
 * Held here: the ARC's own arithmetic (a forearm about a resting elbow: more travel side to side
 * than up and down, less up than down); that the mapping it gives carries the hand's own patch onto
 * the whole view; that NOTHING DEPENDS ON HOW HIGH THE HAND IS HELD (the same forearm, at the lap or
 * at the chest, draws the same ray: to the last digit); that a profile from a file is taken whole or
 * refused whole; and that it does what it says on real motion.
 *
 * REAL MOTION, two kinds:
 *
 *   - `test/helpers/generic-hand-session.ts`: TRACKED, three excerpts of a recorded session retargeted
 *     onto a made-up hand. These run everywhere.
 *   - The owner's own recordings: `test/fixtures/gesture/` (ignored by git) and, where it was made,
 *     the five minutes of desk life in userData. Read here, never copied, and no figure from them is
 *     written in this file. Those tests SKIP, and say so, on any machine that does not have them.
 */

const HZ = 60;
const DT = 1000 / HZ;
const RAD = Math.PI / 180;
const REACH = reachHands(DEFAULT_REACH);
const MAP = reachMap(DEFAULT_REACH);

const tag = (a: WorkbenchAction): string => (a.kind === 'rotate' ? `rotate:${a.phase}` : a.kind === 'point' && a.on === false ? 'point:off' : a.kind);

const OPEN: HandReading = { pose: 'open', confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null };
const POINT2: HandReading = { pose: 'point2', confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] };

/**
 * A hand on a forearm: the elbow at `elbow` in the CAMERA's frame (x the lens's right, y DOWN, z out
 * of the lens), the forearm swung `yaw` degrees to his right and tipped `pitch` degrees above level,
 * the palm facing the screen and turning with the forearm. Before any calibration this is the frame
 * the daemon speaks.
 */
function onForearm(profile: ReachProfile, elbow: readonly [number, number, number], yaw: number, pitch: number, reading: HandReading = OPEN): WorkbenchHand {
  const p = reachPoint(profile, yaw, pitch);
  // His right is the camera's -x, his up its -y, and toward the screen is toward the lens: its -z.
  const palm: [number, number, number] = [elbow[0] - p[0], elbow[1] - p[1], elbow[2] + p[2]];
  const n: [number, number, number] = [-Math.sin(yaw * RAD) * 0.6, 0, -Math.cos(yaw * RAD * 0.6)];
  const l = Math.hypot(...n);
  return { id: 1, side: 'right', palm, normal: [n[0] / l, 0, n[2] / l], conf: 0.95, reading: { ...reading, curl: { ...reading.curl } } };
}

class Run {
  readonly hands: WorkbenchHands;
  readonly actions: WorkbenchAction[] = [];
  readonly rays: [number, number][] = [];
  t = 1000;
  seq = 0;
  constructor(config: Partial<WorkbenchHandsConfig> = REACH, readonly frame: 'camera' | 'desk' = 'camera') { this.hands = new WorkbenchHands(config); }
  feed(ms: number, at: (elapsed: number) => WorkbenchHand[]): this {
    const start = this.t;
    while (this.t - start < ms - 1e-6) {
      const hands = at(this.t - start);
      const sample: WorkbenchHandSample = { t: this.t, seq: this.seq++, frame: this.frame, presence: hands.length > 0, hands, pipelineMs: 2 };
      for (const a of this.hands.step(sample)) { this.actions.push({ ...a }); if (a.kind === 'point' && a.on !== false) this.rays.push([a.x, a.y]); }
      this.t += DT;
    }
    return this;
  }
  get ray(): [number, number] { return this.rays[this.rays.length - 1]!; }
  tags(): string[] { return this.actions.map(tag); }
}

/** The elbow of a hand held low and close: below the lens's axis, half a metre and a forearm out. */
const LAP: [number, number, number] = [0, 0.34, 0.82];
/** The same forearm, the elbow a third of a metre higher: a hand at chest height. */
const CHEST: [number, number, number] = [0, 0.02, 0.82];
const REST = DEFAULT_REACH.restDeg;

describe('the arc: a forearm about a resting elbow', () => {
  it('the palm stays a forearm from the elbow, whichever way the forearm points', () => {
    for (const yaw of [-40, -10, 0, 25, 60]) for (const pitch of [0, 20, 35, 60]) expect(Math.hypot(...reachPoint(DEFAULT_REACH, yaw, pitch))).toBeCloseTo(DEFAULT_REACH.forearmM, 12);
    // Swung to his right it goes to his right; tipped up it goes up; and it is always in front of the elbow.
    expect(reachPoint(DEFAULT_REACH, 20, REST)[0]).toBeGreaterThan(0);
    expect(reachPoint(DEFAULT_REACH, 0, REST + 10)[1]).toBeGreaterThan(reachPoint(DEFAULT_REACH, 0, REST)[1]);
    expect(reachPoint(DEFAULT_REACH, 30, REST)[2]).toBeLessThan(0);
  });

  it('the travel to the patch\'s edges is the arc\'s own: read off two points of it', () => {
    const t = reachTravel(DEFAULT_REACH);
    const rest = reachPoint(DEFAULT_REACH, 0, REST);
    expect(t.side).toBeCloseTo(reachPoint(DEFAULT_REACH, DEFAULT_REACH.swing.side, REST)[0] - rest[0], 12);
    expect(t.up).toBeCloseTo(reachPoint(DEFAULT_REACH, 0, REST + DEFAULT_REACH.swing.up)[1] - rest[1], 12);
    expect(t.down).toBeCloseTo(rest[1] - reachPoint(DEFAULT_REACH, 0, REST - DEFAULT_REACH.swing.down)[1], 12);
  });

  it('MORE TRAVEL SIDE TO SIDE THAN UP AND DOWN, less up than down, and all of it small', () => {
    const t = reachTravel(DEFAULT_REACH);
    expect(t.side).toBeGreaterThan(t.up + t.down - 0.03);
    expect(t.side).toBeGreaterThan(t.down);
    expect(t.up).toBeLessThan(t.down * 0.7);
    // A comfortable patch, not an arm's sweep. RESTATED 2026-11-30: the first figures (under 14 cm either side, under 10 cm
    // down) were from a description; replayed on recorded seated motion they left the ray against an edge of the view a
    // tenth of the time, and the patch was made larger (workbench-reach.ts). Still a forearm's swing about a resting elbow:
    // under 17 cm either side, 12 cm down, 8 cm up. The two rules of its shape, above, are held as they were.
    expect(t.side).toBeLessThan(0.17);
    expect(t.down).toBeLessThan(0.12);
    expect(t.up).toBeLessThan(0.08);
    expect(t.up).toBeGreaterThan(0.03);
    // Smaller than the phase-1 mapping asked of him (20 cm and 12 cm), each way.
    expect(MAP.reach[0]).toBeLessThan(WB_HANDS.reach[0]);
    expect(MAP.reach[1]).toBeLessThan(WB_HANDS.reach[1]);
    // About the picture's own shape, so a centimetre moves the ray as far across as up (16:9 is 1.78).
    expect(MAP.reach[0] / MAP.reach[1]).toBeGreaterThan(1.5);
    expect(MAP.reach[0] / MAP.reach[1]).toBeLessThan(2);
  });

  it('TIRING WHEN RAISED: the rest is above the middle of the view, so the short way up reaches the top', () => {
    expect(MAP.homeAt[0]).toBe(0);
    expect(MAP.homeAt[1]).toBeGreaterThan(0.15);
    expect(MAP.homeAt[1]).toBeLessThan(0.45);
    const t = reachTravel(DEFAULT_REACH);
    // From the rest place to the top is exactly the travel up; to the bottom, exactly the travel down.
    expect((1 - MAP.homeAt[1]) * MAP.reach[1]).toBeCloseTo(t.up, 12);
    expect((1 + MAP.homeAt[1]) * MAP.reach[1]).toBeCloseTo(t.down, 12);
  });

  it('a forearm that rests level is not asked to dip below level, and a longer one has a longer reach', () => {
    const flat = reachTravel({ ...DEFAULT_REACH, restDeg: 5 });
    expect(flat.down).toBeCloseTo(DEFAULT_REACH.forearmM * Math.sin(5 * RAD), 12);
    expect(reachTravel({ ...DEFAULT_REACH, forearmM: 0.4 }).side).toBeGreaterThan(reachTravel(DEFAULT_REACH).side);
    // Turning: the same patch, and a globe that goes twice as far for it.
    const quick = reachMap({ ...DEFAULT_REACH, turn: 2 });
    expect(quick.turnReach[0]).toBeCloseTo(quick.reach[0] / 2, 12);
    expect(quick.turnReach[1]).toBeCloseTo(quick.reach[1] / 2, 12);
  });
});

describe('the mapping it gives: the hand\'s own patch, onto the whole view', () => {
  it('the phase-1 mapping is still the default: a reach is asked for, never assumed', () => {
    expect(WB_HANDS.start).toBe('box');
    expect(WB_HANDS.view).toBeNull();
    expect(REACH).toMatchObject({ start: 'home', home: null });
    expect(REACH.view).toMatchObject({ near: DEFAULT_REACH.seen.near, far: DEFAULT_REACH.seen.far });
  });

  it('the first offer of a sitting IS the rest place: the ray begins there, wherever the hand is', () => {
    const run = new Run().feed(500, () => [onForearm(DEFAULT_REACH, LAP, 0, REST)]);
    expect(run.rays[0]![0]).toBeCloseTo(MAP.homeAt[0], 9);
    expect(run.rays[0]![1]).toBeCloseTo(MAP.homeAt[1], 9);
  });

  it('swung to the patch\'s edge the ray is at the canvas\'s edge: each side, the top, the bottom', () => {
    const sweep = (yaw: number, pitch: number): [number, number] => {
      const run = new Run().feed(400, () => [onForearm(DEFAULT_REACH, LAP, 0, REST)]);
      // A second there, then a second held: the filter has caught up, the lean has settled.
      run.feed(1000, (ms) => [onForearm(DEFAULT_REACH, LAP, yaw * Math.min(1, ms / 800), REST + pitch * Math.min(1, ms / 800))]).feed(1200, () => [onForearm(DEFAULT_REACH, LAP, yaw, REST + pitch)]);
      return run.ray;
    };
    const s = DEFAULT_REACH.swing;
    // The palm turns with the forearm, and the ray leans with the palm: so the edge is reached a little BEFORE the patch's.
    expect(sweep(s.side, 0)[0]).toBe(1);
    expect(sweep(-s.side, 0)[0]).toBe(-1);
    expect(sweep(s.side * 0.5, 0)[0]).toBeGreaterThan(0.45);
    expect(sweep(s.side * 0.5, 0)[0]).toBeLessThan(0.75);
    expect(sweep(0, s.up)[1]).toBeGreaterThan(0.97);
    expect(sweep(0, -s.down)[1]).toBeLessThan(-0.97);
    // Halfway down is halfway to the bottom, from where it rests.
    const half = sweep(0, -s.down / 2)[1];
    expect(half).toBeGreaterThan(-0.45);
    expect(half).toBeLessThan(-0.2);
  });

  it('NOTHING ASSUMES A HAND AT CHEST HEIGHT: the same forearm at the lap and at the chest draws the same ray, action for action', () => {
    const story = (elbow: [number, number, number], config: Partial<WorkbenchHandsConfig>): Run => new Run(config)
      .feed(400, () => [onForearm(DEFAULT_REACH, elbow, 0, REST)])
      .feed(900, (ms) => [onForearm(DEFAULT_REACH, elbow, 18 * Math.sin(ms / 300), REST + 6 * Math.sin(ms / 210))])
      .feed(300, (ms) => [onForearm(DEFAULT_REACH, elbow, 18 * Math.sin(3), REST + 6 * Math.sin(900 / 210) - ms * 0.02, POINT2)])
      .feed(500, (ms) => [onForearm(DEFAULT_REACH, elbow, 18 * Math.sin(3) - ms * 0.03, REST - 4, POINT2)])
      .feed(300, () => [onForearm(DEFAULT_REACH, elbow, 18 * Math.sin(3) - 15, REST - 4)]);
    const low = story(LAP, REACH);
    const high = story(CHEST, REACH);
    expect(low.tags()).toContain('rotate:grab');
    expect(low.tags()).toEqual(high.tags());
    expect(low.rays.length).toBeGreaterThan(60);
    for (let i = 0; i < low.rays.length; i++) {
      expect(low.rays[i]![0]).toBeCloseTo(high.rays[i]![0], 9);
      expect(low.rays[i]![1]).toBeCloseTo(high.rays[i]![1], 9);
    }
    // The phase-1 mapping did assume it: the same two hands begin a third of the canvas apart, the low one low.
    const lowBox = story(LAP, {});
    const highBox = story(CHEST, {});
    expect(highBox.rays[0]![1] - lowBox.rays[0]![1]).toBeGreaterThan(0.6);
    expect(lowBox.rays[0]![1]).toBeLessThan(-0.3);
  });

  it('a hand low and close is INSIDE the region it works in: offered, it has the ray; and one beyond what the camera sees well does not', () => {
    // Twenty-odd centimetres under the lens's axis, half a metre out.
    const low = new Run().feed(600, () => [{ ...onForearm(DEFAULT_REACH, LAP, 0, REST), palm: [0.02, 0.24, 0.52] }]);
    expect(low.hands.phase).toBe('pointing');
    // The box round the axis let a hand that low go as soon as it moved down.
    const boxed = new Run({}).feed(600, () => [{ ...onForearm(DEFAULT_REACH, LAP, 0, REST), palm: [0.02, 0.29, 0.52] }]);
    expect(boxed.hands.phase).toBe('seen');
    const cone = new Run().feed(600, () => [{ ...onForearm(DEFAULT_REACH, LAP, 0, REST), palm: [0.02, 0.25, 0.52] }]);
    expect(cone.hands.phase).toBe('pointing');
    for (const [palm, why] of [[[0, 0.1, DEFAULT_REACH.seen.far + 0.06], 'too-far'], [[0, 0.02, DEFAULT_REACH.seen.near - 0.06], 'too-near'], [[0.5, 0.1, 0.5], 'outside'], [[0, 0.36, 0.5], 'outside']] as const) {
      const out = new Run().feed(600, () => [{ ...onForearm(DEFAULT_REACH, LAP, 0, REST), palm: [palm[0], palm[1], palm[2]] }]);
      expect(out.actions, why).toEqual([]);
      expect(out.hands.feel.why, why).toBe(why);
    }
  });

  it('let go and offered again in the patch, the ray is where the hand is in it; offered beyond it, the patch comes along and no further', () => {
    const run = new Run().feed(500, () => [onForearm(DEFAULT_REACH, LAP, 0, REST)]);
    const home = onForearm(DEFAULT_REACH, LAP, 0, REST).palm;
    const at = (dx: number, dy: number, reading: HandReading = OPEN): WorkbenchHand => ({ id: 1, side: 'right', palm: [home[0] - dx, home[1] - dy, home[2]], normal: [0, 0, -1], conf: 0.95, reading });
    const slack: HandReading = { ...OPEN, pose: 'relaxed', curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 } };
    // Slack (the clutch opens), carried 5 cm to his right and 2 cm down, offered again.
    run.feed(400, () => [at(0, 0, slack)]).feed(300, (ms) => [at(Math.min(0.05, ms * 0.0003), -Math.min(0.02, ms * 0.0001), slack)]);
    expect(run.tags()).toContain('point:off');
    run.rays.length = 0;
    run.feed(900, () => [at(0.05, -0.02)]);
    expect(run.rays[0]![0]).toBeCloseTo(MAP.homeAt[0] + 0.05 / MAP.reach[0], 2);
    expect(run.rays[0]![1]).toBeCloseTo(MAP.homeAt[1] - 0.02 / MAP.reach[1], 2);
    // Now far outside the patch: 30 cm to his right. The ray begins at the edge it is allowed, not beyond.
    run.feed(400, () => [at(0.05, -0.02, slack)]).feed(900, (ms) => [at(0.05 + Math.min(0.25, ms * 0.0004), -0.02, slack)]);
    run.rays.length = 0;
    run.feed(600, () => [at(0.3, -0.02)]);
    expect(run.rays[0]![0]).toBeCloseTo(0.85, 6);
    // And 3 cm back toward the middle answers at once, by 3 cm: nothing was stored past the edge.
    run.feed(1500, (ms) => [at(0.3 - Math.min(0.03, ms * 0.00005), -0.02)]);
    expect(run.ray[0]).toBeCloseTo(0.85 - 0.03 / MAP.reach[0], 2);
  });

  it('a new sitting: nobody has pointed for two minutes, and the next offer is the rest place again', () => {
    const run = new Run().feed(500, () => [onForearm(DEFAULT_REACH, LAP, 0, REST)]).feed(200, () => []);
    const moved = (): WorkbenchHand[] => [onForearm(DEFAULT_REACH, [LAP[0] + 0.06, LAP[1] - 0.03, LAP[2]], 0, REST)];
    // Ten seconds later, sitting a little differently: still the same sitting, the ray begins off the rest place.
    for (let i = 0; i < 40; i++) { run.t += 250; run.feed(DT, () => []); }
    run.rays.length = 0;
    run.feed(500, moved);
    expect(Math.abs(run.rays[0]![0] - MAP.homeAt[0])).toBeGreaterThan(0.3);
    // Two minutes of nobody: a new sitting.
    run.feed(200, () => []);
    for (let i = 0; i < Math.ceil(WB_HANDS.homeForgetMs / 200) + 5; i++) { run.t += 200; run.feed(DT, () => []); }
    run.rays.length = 0;
    run.feed(500, moved);
    expect(run.rays[0]![0]).toBeCloseTo(MAP.homeAt[0], 9);
    expect(run.rays[0]![1]).toBeCloseTo(MAP.homeAt[1], 9);
  });

  it('a surveyed rest place is used from the first offer, in the desk frame it was measured in', () => {
    const surveyed: ReachProfile = { ...DEFAULT_REACH, source: 'survey', at: 1_800_000_000_000, home: [0.04, -0.08, 0.02] };
    const map = reachMap(surveyed);
    const desk = (x: number, y: number): WorkbenchHand => ({ id: 1, side: 'right', palm: [x, y, 0.02], normal: [0, 0, -1], conf: 0.95, reading: OPEN });
    const at = new Run(reachHands(surveyed), 'desk').feed(500, () => [desk(0.04, -0.08)]);
    expect(at.rays[0]![0]).toBeCloseTo(map.homeAt[0], 9);
    expect(at.rays[0]![1]).toBeCloseTo(map.homeAt[1], 9);
    const beside = new Run(reachHands(surveyed), 'desk').feed(500, () => [desk(0.09, -0.11)]);
    expect(beside.rays[0]![0]).toBeCloseTo(map.homeAt[0] + 0.05 / map.reach[0], 6);
    expect(beside.rays[0]![1]).toBeCloseTo(map.homeAt[1] - 0.03 / map.reach[1], 6);
    // In the camera's frame a desk-frame place means nothing: it is learnt, as without a survey.
    const cam = new Run(reachHands(surveyed)).feed(500, () => [onForearm(DEFAULT_REACH, LAP, 0, REST)]);
    expect(cam.rays[0]![1]).toBeCloseTo(map.homeAt[1], 9);
  });

  it('turning uses the turn\'s own travel: a globe that goes twice as far for the same hand', () => {
    const drag = (turn: number): number => {
      const config = reachHands({ ...DEFAULT_REACH, turn });
      const run = new Run(config).feed(500, () => [onForearm(DEFAULT_REACH, LAP, 0, REST)]).feed(200, () => [onForearm(DEFAULT_REACH, LAP, 0, REST, POINT2)]);
      run.feed(700, (ms) => [onForearm(DEFAULT_REACH, LAP, Math.min(10, ms * 0.02), REST, POINT2)]).feed(600, () => [onForearm(DEFAULT_REACH, LAP, 10, REST, POINT2)]);
      const grab = run.actions.find((a) => tag(a) === 'rotate:grab') as { x: number };
      const last = [...run.actions].reverse().find((a) => tag(a) === 'rotate:drag') as { x: number };
      return last.x - grab.x;
    };
    // Ten degrees of forearm is 4.7 cm of palm: a third of the way across, less what was spent taking hold.
    expect(drag(1)).toBeGreaterThan(0.2);
    expect(drag(2) / drag(1)).toBeCloseTo(2, 1);
  });
});

describe('the cost of a sample', () => {
  it('the reach, the measurements for the frame and the wander add nothing to what a sample leaves for the collector', () => {
    /** Bytes a sample over 20,000 samples, the median of seven batches: the samples are made first, and only their times change. */
    const bytes = (config: Partial<WorkbenchHandsConfig>, frame: 'camera' | 'desk', sense: boolean): number => {
      const hands = new WorkbenchHands(config);
      const input = createMotionInput();
      const samples: WorkbenchHandSample[] = Array.from({ length: 600 }, (_, i) => {
        const h = onForearm(DEFAULT_REACH, LAP, 20 * Math.sin(i / 40), REST + 8 * Math.sin(i / 27), i % 200 > 150 ? POINT2 : OPEN);
        return { t: 0, seq: i, frame, presence: true, hands: [frame === 'desk' ? { ...h, palm: [h.palm[0] * -1, 0.1 - h.palm[1], 0] } : h], pipelineMs: 2 };
      });
      let t = 1000, n = 0;
      // With `sense`: the one call the controller gains, the hand's measurements handed to the animation engine.
      const step = (): void => { const s = samples[n++ % samples.length]!; t += DT; s.t = t; hands.step(s); if (sense) senseHand(input, hands.feel); };
      for (let i = 0; i < 20_000; i++) step();
      const moves: number[] = [];
      for (let batch = 0; batch < 7; batch++) {
        const before = getHeapStatistics().used_heap_size;
        for (let i = 0; i < 20_000; i++) step();
        moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
      }
      return moves.sort((a, b) => a - b)[3]! / 20_000;
    };
    // The mapping has always left an action and the filter's result behind for each sample: that is the floor.
    const was = bytes({}, 'desk', false);
    const now = bytes(REACH, 'camera', true);
    expect(now).toBeLessThan(was + 16);
  });
});

describe('a profile from a file: whole, or refused whole in words', () => {
  it('the default is a valid profile, and survives being written and read', () => {
    const read = readReach(JSON.parse(JSON.stringify(DEFAULT_REACH)));
    expect(read.ok).toBe(true);
    expect(read.profile).toEqual(DEFAULT_REACH);
    expect(DEFAULT_REACH).toMatchObject({ v: REACH_VERSION, source: 'default', side: 'right', home: null });
    const survey = { ...DEFAULT_REACH, source: 'survey', at: 1_800_000_000_000, forearmM: 0.31, swing: { side: 24, up: 10, down: 16 }, home: [0.03, -0.1, 0.04], bitsPerS: 3.2 };
    const got = readReach(JSON.parse(JSON.stringify(survey)));
    expect(got.ok).toBe(true);
    expect(got.profile).toEqual(survey);
  });

  it('anything out of range is refused in words, and then the default stands', () => {
    const base = JSON.parse(JSON.stringify(DEFAULT_REACH)) as Record<string, unknown>;
    const bad: [string, unknown][] = [
      ['nothing', null], ['a list', []], ['a string', 'reach'],
      ['another version', { ...base, v: 2 }], ['no source', { ...base, source: 'guess' }], ['no arm', { ...base, side: 'both' }],
      ['a forearm of a metre', { ...base, forearmM: 1 }], ['a forearm that is not a number', { ...base, forearmM: '0.33' }], ['a forearm that is NaN', { ...base, forearmM: Number.NaN }],
      ['resting straight up', { ...base, restDeg: 90 }], ['no patch', { ...base, swing: null }], ['a patch of nothing', { ...base, swing: { side: 0, up: 12, down: 18 } }],
      ['a patch of a half turn', { ...base, swing: { side: 28, up: 90, down: 18 } }], ['a wander of a metre', { ...base, jitterMm: 1000 }],
      ['seen at no distance', { ...base, seen: { ...DEFAULT_REACH.seen, near: 0.5, far: 0.55 } }], ['seen through a keyhole', { ...base, seen: { ...DEFAULT_REACH.seen, upDeg: 2 } }], ['seen as a list', { ...base, seen: [0.3, 0.75] }],
      ['a rest place in the next room', { ...base, home: [3, 0, 0] }], ['a rest place of two numbers', { ...base, home: [0, 0] }],
      ['a turn of ten', { ...base, turn: 10 }], ['a survey at no time', { ...base, at: -1 }], ['a throughput of a hundred', { ...base, bitsPerS: 100 }]
    ];
    for (const [what, raw] of bad) {
      const read = readReach(raw);
      expect(read.ok, what).toBe(false);
      if (!read.ok) { expect(read.reason, what).toBe(read.reason.toUpperCase()); expect(read.reason.length, what).toBeGreaterThan(10); }
      expect(read.profile, what).toBe(DEFAULT_REACH);
    }
    // Every limit is one a forearm could be at.
    expect(REACH_LIMITS.forearmM[0]).toBeLessThan(DEFAULT_REACH.forearmM);
    expect(REACH_LIMITS.forearmM[1]).toBeGreaterThan(DEFAULT_REACH.forearmM);
  });

  it('a patch too small to point with is refused, though each number is in range', () => {
    const read = readReach({ ...JSON.parse(JSON.stringify(DEFAULT_REACH)), forearmM: 0.2, restDeg: 75, swing: { side: 8, up: 4, down: 4 } });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toMatch(/TOO SMALL/);
  });

  it('what a profile is read from can never be changed by reading it, and the default cannot be changed at all', () => {
    expect(Object.isFrozen(DEFAULT_REACH)).toBe(true);
    expect(Object.isFrozen(DEFAULT_REACH.swing)).toBe(true);
    const raw = JSON.parse(JSON.stringify(DEFAULT_REACH)) as { swing: { side: number } };
    const read = readReach(raw);
    raw.swing.side = 59;
    expect(read.profile.swing.side).toBe(DEFAULT_REACH.swing.side);
  });
});

/* ────────────────────────── real motion ────────────────────────── */

interface Played { frames: number; withHand: number; engaged: number; actions: Record<string, number>; first: [number, number] | null; spread: [number, number]; why: Record<string, number>; edgeMost: number; engagements: number }

/** HandFrame lines through the builder and the mapping, exactly as main and the window would. */
function play(lines: string[], config: Partial<WorkbenchHandsConfig>): Played {
  const builder = new HandSampleBuilder();
  const hands = new WorkbenchHands(config);
  const out: Played = { frames: 0, withHand: 0, engaged: 0, actions: {}, first: null, spread: [0, 0], why: {}, edgeMost: 0, engagements: 0 };
  let t0 = Number.NaN;
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  let last = 'idle';
  for (const line of lines) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line) as HandFrame;
    if (frame.type !== 'frame') continue;
    const capture = frame.t_capture_ns / 1e6;
    if (Number.isNaN(t0)) t0 = capture;
    for (const a of hands.step(builder.build(frame, 50_000 + (capture - t0) + 4))) out.actions[tag(a)] = (out.actions[tag(a)] ?? 0) + 1;
    const feel = hands.feel;
    out.frames++;
    if (frame.hands.length) out.withHand++;
    out.why[feel.why] = (out.why[feel.why] ?? 0) + 1;
    if (feel.state === 'engaged' && feel.phase !== 'zooming') {
      out.engaged++;
      out.first ??= [feel.x, feel.y];
      lo = [Math.min(lo[0]!, feel.x), Math.min(lo[1]!, feel.y)]; hi = [Math.max(hi[0]!, feel.x), Math.max(hi[1]!, feel.y)];
      out.edgeMost = Math.max(out.edgeMost, feel.edge);
    }
    if (feel.phase === 'pointing' && last === 'seen') out.engagements++;
    last = feel.phase;
  }
  if (out.engaged) out.spread = [hi[0]! - lo[0]!, hi[1]! - lo[1]!];
  return out;
}

describe('real motion, tracked: the generic hand session (a recorded session retargeted onto a made-up hand)', () => {
  const generic = (segment: GenericSegment, config: Partial<WorkbenchHandsConfig> = REACH): Played => play(genericLines(segment), config);

  it('an open hand held still, low in the camera\'s view: it has the ray, and the ray is in the upper middle of the view, not at the bottom', () => {
    const r = generic('open-still');
    expect(r.frames).toBe(137);
    expect(r.engaged).toBeGreaterThan(120);
    expect(r.first![0]).toBeCloseTo(MAP.homeAt[0], 6);
    expect(r.first![1]).toBeCloseTo(MAP.homeAt[1], 6);
    // Only the ray: a still open hand selects, grabs and opens nothing.
    expect(Object.keys(r.actions)).toEqual(['point']);
    // It is well inside the region it works in the whole time: no warning.
    expect(r.edgeMost).toBe(0);
    expect(r.why).toEqual({ none: 137 });
    // The SAME hand under the phase-1 mapping: it is under the lens's axis, so its ray began in the bottom half.
    const boxed = generic('open-still', {});
    expect(boxed.first![1]).toBeLessThan(-0.4);
  });

  it('held still, its ray stays within a small part of the view: the smaller patch has not made it skittish', () => {
    const r = generic('open-still');
    // Two and a half seconds of a real hand "held still" drifts most of a centimetre: under a tenth of the view either way.
    expect(r.spread[0]).toBeLessThan(0.1);
    expect(r.spread[1]).toBeLessThan(0.14);
  });

  it('two index-to-thumb pinches (the OLD vocabulary): the ray, and nothing else, with the reach as without', () => {
    for (const config of [REACH, {}]) {
      const r = generic('pinches', config);
      expect(r.engaged).toBeGreaterThan(120);
      expect(Object.keys(r.actions).sort()).toEqual(['point', 'point:off']);
      expect(r.actions['select'] ?? 0).toBe(0);
    }
    // The hand that sinks while it pinches stays in the patch: the ray never reaches the bottom.
    expect(generic('pinches').edgeMost).toBeLessThan(0.5);
  });

  it('a hand with a false second detection sitting on it: nothing engages', () => {
    const r = generic('ghost');
    expect(r.engaged).toBe(0);
    expect(r.actions).toEqual({});
  });
});

/** The owner's own recordings: ignored by git, present only on the machine they were made on. */
const FIXTURES = join(process.cwd(), 'test', 'fixtures', 'gesture');
const EXCERPTS = ['recording-a-ten-pinches.jsonl.gz', 'recording-a-peace-and-fist.jsonl.gz'];
const haveFixtures = EXCERPTS.every((name) => existsSync(join(FIXTURES, name)));
const DESK_LIFE = join(process.env['APPDATA'] ?? '', 'SkynetOS', 'gesture', 'sessions', '20261130-145205-mediapipe.jsonl');
const haveDeskLife = existsSync(DESK_LIFE);
const SKIPPED_FIXTURES = 'SKIPPED: test/fixtures/gesture/ is not on this machine (the owner\'s own hand: ignored by git, never committed); the generic hand session covers it';
const SKIPPED_DESK = 'SKIPPED: the desk-life recording is not on this machine (it lives in userData, never in the repo)';
if (!haveFixtures) console.info(`[workbench-reach] ${SKIPPED_FIXTURES}.`);
if (!haveDeskLife) console.info(`[workbench-reach] ${SKIPPED_DESK}.`);
/** A skipped `describe` still runs its body to collect its tests: it must not open a file that is not there. */
const excerpt = (name: string): string[] => (haveFixtures ? gunzipSync(readFileSync(join(FIXTURES, name))).toString('utf8').split('\n') : []);

describe.skipIf(!haveFixtures)(`real motion, his own: the two local excerpts${haveFixtures ? '' : ` [${SKIPPED_FIXTURES}]`}`, () => {
  it('his offered hand has the ray under the default reach, and it begins at the rest place, not at the bottom of the view', () => {
    for (const name of EXCERPTS) {
      const r = play(excerpt(name), REACH);
      expect(r.withHand, name).toBeGreaterThan(400);
      expect(r.engaged, name).toBeGreaterThan(150);
      expect(r.first![0], name).toBeCloseTo(MAP.homeAt[0], 6);
      expect(r.first![1], name).toBeCloseTo(MAP.homeAt[1], 6);
      // Under the phase-1 mapping the same hand began in the bottom half: it is held under the lens's axis.
      expect(play(excerpt(name), {}).first![1], name).toBeLessThan(-0.3);
    }
  });

  it('where his hand is, is never why it is not followed: it is inside the reach\'s region for every frame of both', () => {
    for (const name of EXCERPTS) {
      const r = play(excerpt(name), REACH);
      expect((r.why['outside'] ?? 0) + (r.why['too-far'] ?? 0) + (r.why['too-near'] ?? 0), name).toBe(0);
    }
  });

  it('the old gestures select, grab and open nothing through the reach either', () => {
    for (const name of EXCERPTS) {
      const r = play(excerpt(name), REACH);
      expect(Object.keys(r.actions).filter((k) => k !== 'point' && k !== 'point:off'), name).toEqual([]);
    }
  });
});

describe.skipIf(!haveDeskLife)(`real motion, his own: five minutes of ordinary desk life${haveDeskLife ? '' : ` [${SKIPPED_DESK}]`}`, () => {
  it('STILL DOES NOTHING through the reach: no ray, no selection, no drag, no ring, though the region is the camera\'s whole cone', () => {
    const r = play(haveDeskLife ? readFileSync(DESK_LIFE, 'utf8').split('\n') : [], REACH);
    expect(r.frames).toBeGreaterThan(17_000);
    expect(r.withHand).toBeGreaterThan(1000);
    expect(r.actions).toEqual({});
    expect(r.engagements).toBe(0);
    expect(r.engaged).toBe(0);
  });

  it('and with the clutch far looser than it is set: the margin is the clutch\'s, not the box\'s', () => {
    const r = play(haveDeskLife ? readFileSync(DESK_LIFE, 'utf8').split('\n') : [], { ...REACH, engageDeg: 70, engageDwellMs: 100, engageGapMs: 100 });
    expect(Object.keys(r.actions).filter((k) => k !== 'point' && k !== 'point:off')).toEqual([]);
  });
});

describe('house rules', () => {
  it('the reach reads no clock, starts no timer, and holds nothing of anybody\'s own hand', () => {
    const source = readFileSync(join(__dirname, '../packages/shared/workbench-reach.ts'), 'utf8');
    expect(source).not.toMatch(/Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame/);
    // The default is a made-up adult: round figures, said to be a start. A measured profile lives in userData.
    expect(DEFAULT_REACH.source).toBe('default');
    expect(DEFAULT_REACH.at).toBeUndefined();
    expect(source).not.toMatch(/fixtures\/gesture|APPDATA|sessions/);
  });
});
