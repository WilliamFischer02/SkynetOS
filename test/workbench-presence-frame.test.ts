import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../packages/shared/hand-synth.js';
import type { HandPoseV2, HandReading } from '../packages/shared/hand-vocab.js';
import type { HoloItem } from '../packages/shared/holo-scene.js';
import { cameraPose, createPose, projectPoint, type CameraPose } from '../packages/shared/workbench-camera.js';
import { createPick, pickAt, type WorkbenchAction } from '../packages/shared/workbench-control.js';
import { HANDS_WHY, REACH_SIDES, WB_HANDS, WHY_WORDS, WorkbenchHands, type HandsWhy, type WorkbenchHand, type WorkbenchHandSample, type WorkbenchHandsConfig } from '../packages/shared/workbench-hands.js';
import { M, WB_FEEL, WorkbenchMotion, senseHand } from '../packages/shared/workbench-motion.js';
import { Orb } from '../packages/shared/orb.js';
import { DEFAULT_REACH, reachHands } from '../packages/shared/workbench-reach.js';
import { distortSurface } from '../src/renderer/hologram/globe.js';
import { FRAME, FRAME_FAR, FRAME_WORD_STROKES_MAX, PF, PRESENCE, PresenceLayer, RETICLE_PULL, createPresenceFrame, type PresenceFrame, type SurfaceDrive } from '../src/renderer/hologram/presence-layer.js';
import { MARK, MARK_VERTICES, MarkWriter } from '../src/renderer/hologram/workbench-marks.js';
import { WorkbenchController } from '../src/renderer/hologram/workbench.js';

/**
 * THE FRAME (docs/14-WORKBENCH-IDEAS § 21): he must always know whether his hand is seen, offered,
 * and inside the region where it works.
 *
 * Three layers, each held here: what the HAND MEASURES (workbench-hands.ts: where it is in its
 * region, how near it is to leaving it, why it is not followed); what the ENGINE makes of it
 * (workbench-motion.ts: springs); and what is DRAWN (presence-layer.ts: marks at the edge of the
 * view). The one that matters most: THE WARNING COMES BEFORE THE HAND LEAVES, not after.
 */

const HZ = 60;
const DT = 1000 / HZ;
const FRAME_MS = 1000 / 60;

const READ: Record<HandPoseV2, Omit<HandReading, 'pose'>> = {
  open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
  relaxed: { confidence: 0.6, aperture2: 0.4, apertureSource: '3d', together: 0.15, curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 }, pointing: null },
  point2: { confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] },
  pinch2: { confidence: 0.8, aperture2: 0.07, apertureSource: '3d', together: 0.1, curl: { index: 0.2, middle: 0.22, ring: 0.08, little: 0.08 }, pointing: null },
  fist: { confidence: 0.8, aperture2: 0.34, apertureSource: '3d', together: 0.09, curl: { index: 1, middle: 1, ring: 1, little: 1 }, pointing: null },
  other: { confidence: 0.5, aperture2: 0.25, apertureSource: '3d', together: 0.3, curl: { index: 0.3, middle: 0.3, ring: 0.3, little: 0.3 }, pointing: null }
};
const hand = (pose: HandPoseV2, palm: [number, number, number] = [0, 0, 0], over: Partial<WorkbenchHand> = {}): WorkbenchHand =>
  ({ id: 1, side: 'right', palm, normal: [0, 0, -1], conf: 0.95, reading: { pose, ...READ[pose], curl: { ...READ[pose].curl } }, ...over });
const tag = (a: WorkbenchAction): string => (a.kind === 'rotate' ? `rotate:${a.phase}` : a.kind === 'point' && a.on === false ? 'point:off' : a.kind);

class Run {
  readonly hands: WorkbenchHands;
  readonly log: { t: number; tags: string[]; edge: number; side: number; why: HandsWhy; state: string; offer: number }[] = [];
  t = 1000;
  seq = 0;
  constructor(config: Partial<WorkbenchHandsConfig> = {}, readonly frame: 'desk' | 'camera' = 'desk') { this.hands = new WorkbenchHands(config); }
  feed(ms: number, at: (elapsed: number) => WorkbenchHand[], presence?: boolean): this {
    const start = this.t;
    while (this.t - start < ms - 1e-6) {
      const hands = at(this.t - start);
      const sample: WorkbenchHandSample = { t: this.t, seq: this.seq++, frame: this.frame, presence: presence ?? hands.length > 0, hands, pipelineMs: 2 };
      const tags = this.hands.step(sample).map(tag);
      const f = this.hands.feel;
      this.log.push({ t: this.t, tags, edge: f.edge, side: f.edgeSide, why: f.why, state: f.state, offer: f.offer });
      this.t += DT;
    }
    return this;
  }
  get feel() { return this.hands.feel; }
  engaged(): this { return this.feed(400, () => [hand('open')]); }
}

/* ────────────────────────── what the hand measures ────────────────────────── */

describe('where the hand is in the region it works in', () => {
  it('each axis runs -1..1 between that region\'s walls: his right, up, and away from the lens', () => {
    const run = new Run().feed(300, () => [hand('open', [0.15, -0.1, 0.05])]);
    expect(run.feel.reachX).toBeCloseTo(0.15 / WB_HANDS.deskBox[0], 6);
    expect(run.feel.reachY).toBeCloseTo(-0.1 / WB_HANDS.deskBox[1], 6);
    expect(run.feel.reachZ).toBeCloseTo(0.05 / WB_HANDS.deskBox[2], 2);
    // Well inside: no warning, and no wall named.
    expect(run.feel.edge).toBe(0);
    expect(run.feel.edgeSide).toBe(REACH_SIDES.none);
    // Nobody there: nothing is said of where.
    run.feed(400, () => []);
    expect([run.feel.reachX, run.feel.reachY, run.feel.reachZ, run.feel.edge, run.feel.edgeSide]).toEqual([0, 0, 0, 0, 0]);
  });

  it('in the camera\'s own cone it is measured against the cone: on the lens\'s axis is the middle, and low is low', () => {
    const cone = reachHands(DEFAULT_REACH).view!;
    const at = (x: number, y: number, z: number): WorkbenchHands['feel'] => new Run(reachHands(DEFAULT_REACH), 'camera').feed(200, () => [hand('open', [x, y, z])]).feel;
    const mid = (cone.near + cone.far) / 2;
    expect(at(0, 0, mid).reachX).toBeCloseTo(0, 9);
    expect(at(0, 0, mid).reachY).toBeCloseTo(0, 9);
    expect(at(0, 0, mid).reachZ).toBeCloseTo(0, 6);
    // The camera's y runs DOWN: a hand below its axis is low. At the cone's lower edge it is at -1.
    expect(at(0, mid * cone.down, mid).reachY).toBeCloseTo(-1, 6);
    expect(at(0, -mid * cone.up, mid).reachY).toBeCloseTo(1, 6);
    // The camera faces him: its +x is his left.
    expect(at(mid * cone.side * 0.5, 0, mid).reachX).toBeCloseTo(-0.5, 6);
    expect(at(0, 0, cone.far).reachZ).toBeCloseTo(1, 2);
    expect(at(0, 0, cone.near).reachZ).toBeCloseTo(-1, 2);
  });

  it('every wall is named: left, right, low, high, near, far', () => {
    const b = WB_HANDS.deskBox;
    const at = (x: number, y: number, z: number): number => new Run().feed(300, () => [hand('open', [x, y, z])]).feel.edgeSide;
    expect(at(-b[0] * 0.95, 0, 0)).toBe(REACH_SIDES.left);
    expect(at(b[0] * 0.95, 0, 0)).toBe(REACH_SIDES.right);
    expect(at(0, -b[1] * 0.95, 0)).toBe(REACH_SIDES.low);
    expect(at(0, b[1] * 0.95, 0)).toBe(REACH_SIDES.high);
    expect(at(0, 0, -b[2] * 0.95)).toBe(REACH_SIDES.near);
    expect(at(0, 0, b[2] * 0.95)).toBe(REACH_SIDES.far);
  });
});

describe('IT WARNS BEFORE HE LEAVES, NOT AFTER', () => {
  /** An engaged hand carried to his right at `speed` m/s until it is let go of: when the warning passed a half, when it was full, and when the ray went. */
  function carried(speed: number, config: Partial<WorkbenchHandsConfig> = {}): { half: number; full: number; gone: number; halfAt: number } {
    const run = new Run(config).engaged();
    const from = run.t;
    // Far enough to be let go of, however slowly it goes: the wall is at 30 cm and the hand is given up 3 cm past it.
    run.feed(0.45 / speed * 1000 + 500, (ms) => [hand('open', [Math.min(0.45, (ms / 1000) * speed), 0, 0])]);
    const after = run.log.filter((l) => l.t >= from);
    const half = after.find((l) => l.edge >= 0.5 && l.side === REACH_SIDES.right);
    const full = after.find((l) => l.edge >= 1);
    const gone = after.find((l) => l.tags.includes('point:off'));
    expect(half && full && gone).toBeTruthy();
    return { half: half!.t - from, full: full!.t - from, gone: gone!.t - from, halfAt: ((half!.t - from) / 1000) * speed };
  }

  it('a hand drifting out at 10 cm a second is warned more than half a second before the ray goes', () => {
    const r = carried(0.1);
    expect(r.half).toBeLessThan(r.full);
    expect(r.full).toBeLessThan(r.gone);
    expect(r.gone - r.half).toBeGreaterThan(500);
    // Full BEFORE it is let go of: the wall is 3 cm inside where the hand is given up.
    expect(r.gone - r.full).toBeGreaterThan(150);
  });

  it('a hand SWEEPING out at 60 cm a second is still warned first, and the warning begins further from the wall than for a slow hand', () => {
    const slow = carried(0.1);
    const fast = carried(0.6);
    expect(fast.gone - fast.half).toBeGreaterThan(100);
    // The same warning, 5 cm and more earlier in space: its own speed is counted.
    expect(slow.halfAt - fast.halfAt).toBeGreaterThan(0.05);
    // And it is never late at any speed in between.
    for (const speed of [0.05, 0.2, 0.3, 0.45, 0.8]) { const r = carried(speed); expect(r.half, `${speed} m/s`).toBeLessThan(r.gone); expect(r.gone - r.half, `${speed} m/s`).toBeGreaterThan(60); }
  });

  it('a hand resting near a wall is warned of it for as long as it rests there, and one that turns back is not', () => {
    const b = WB_HANDS.deskBox[0];
    const run = new Run().engaged().feed(1500, (ms) => [hand('open', [Math.min(b * 0.9, ms * 0.0003), 0, 0])]).feed(1000, () => [hand('open', [b * 0.9, 0, 0])]);
    expect(run.feel.edge).toBeCloseTo((0.9 - WB_HANDS.warnFrom) / (1 - WB_HANDS.warnFrom), 2);
    expect(run.feel.edgeSide).toBe(REACH_SIDES.right);
    // Still his: a warning is not a refusal.
    expect(run.feel.state).toBe('engaged');
    run.feed(1500, (ms) => [hand('open', [b * 0.9 - Math.min(b * 0.5, ms * 0.0003), 0, 0])]);
    expect(run.feel.edge).toBe(0);
    expect(run.log.some((l) => l.tags.includes('point:off'))).toBe(false);
  });

  it('through the reach, in the camera\'s cone, the same: a low hand sinking toward the bottom of the picture is warned before it is let go of', () => {
    const cone = reachHands(DEFAULT_REACH).view!;
    const z = 0.52;
    const run = new Run(reachHands(DEFAULT_REACH), 'camera').feed(400, () => [hand('open', [0, z * cone.down * 0.5, z])]);
    const from = run.t;
    run.feed(4000, (ms) => [hand('open', [0, z * cone.down * 0.5 + ms * 0.00008, z])]);
    const half = run.log.find((l) => l.t >= from && l.edge >= 0.5)!;
    const gone = run.log.find((l) => l.t >= from && l.tags.includes('point:off'))!;
    expect(half.side).toBe(REACH_SIDES.low);
    expect(gone.t - half.t).toBeGreaterThan(400);
    expect(run.feel.why).toBe('outside');
  });
});

describe('why a hand is not followed, in a word', () => {
  const reason = (hands: () => WorkbenchHand[], config: Partial<WorkbenchHandsConfig> = {}): HandsWhy => new Run(config).feed(700, hands).feel.why;

  it('one of a closed set, each with its own word of letters and spaces', () => {
    expect([...HANDS_WHY]).toEqual(['none', 'not-offered', 'turned-away', 'too-far', 'too-near', 'outside', 'too-fast', 'lost']);
    const words = HANDS_WHY.filter((w) => w !== 'none').map((w) => WHY_WORDS[w]);
    expect(new Set(words).size).toBe(7);
    for (const w of words) { expect(w).toMatch(/^[A-Z]+( [A-Z]+)*$/); expect(w.length).toBeLessThanOrEqual(12); }
    expect(WHY_WORDS.none).toBe('');
    expect(WHY_WORDS).toMatchObject({ 'not-offered': 'NOT OFFERED', 'turned-away': 'TURNED AWAY', 'too-far': 'TOO FAR', lost: 'LOST' });
  });

  it('NOT OFFERED: seen, and not an open hand', () => {
    for (const pose of ['relaxed', 'other', 'fist', 'pinch2', 'point2'] as const) expect(reason(() => [hand(pose)]), pose).toBe('not-offered');
    // ...whichever way it faces: a slack hand palm down on the desk is not "turned away", it is not offered.
    expect(reason(() => [hand('relaxed', [0, 0, 0], { normal: [0, -1, 0] })])).toBe('not-offered');
  });

  it('TURNED AWAY: open, and the palm not toward the screen', () => {
    expect(reason(() => [hand('open', [0, 0, 0], { normal: [0, -1, 0] })])).toBe('turned-away');
    expect(reason(() => [hand('open', [0, 0, 0], { normal: [0, 0, 1] })])).toBe('turned-away');
  });

  it('TOO FAR, TOO NEAR, OUT OF REACH: where it is comes first, whatever shape it is in', () => {
    const b = WB_HANDS.deskBox;
    expect(reason(() => [hand('open', [0, 0, b[2] + 0.05])])).toBe('too-far');
    expect(reason(() => [hand('open', [0, 0, -b[2] - 0.05])])).toBe('too-near');
    expect(reason(() => [hand('open', [b[0] + 0.05, 0, 0])])).toBe('outside');
    expect(reason(() => [hand('open', [0, -b[1] - 0.05, 0])])).toBe('outside');
    expect(reason(() => [hand('fist', [0, 0, b[2] + 0.05])])).toBe('too-far');
  });

  it('TOO FAST: offered, and still rushing past', () => {
    const run = new Run().feed(350, (ms) => [hand('open', [-0.2 + ms * 0.0011, 0, 0])]);
    expect(run.feel.why).toBe('too-fast');
    expect(run.feel.state).toBe('seen');
  });

  it('NOTHING to say while it is being offered (the dwell is running) and when it has the ray; and the offer is a number that fills', () => {
    const run = new Run().feed(WB_HANDS.engageDwellMs / 2, () => [hand('open')]);
    expect(run.feel.why).toBe('none');
    expect(run.feel.state).toBe('seen');
    expect(run.feel.offer).toBeGreaterThan(0.3);
    expect(run.feel.offer).toBeLessThan(0.7);
    run.feed(300, () => [hand('open')]);
    expect(run.feel).toMatchObject({ state: 'engaged', why: 'none', whyCode: 0, offer: 1 });
    // The offers it passed through only ever rose.
    const offers = run.log.map((l) => l.offer);
    for (let i = 1; i < offers.length; i++) expect(offers[i]!).toBeGreaterThanOrEqual(offers[i - 1]!);
    // Not offered at all: nothing fills.
    expect(new Run().feed(400, () => [hand('relaxed')]).feel.offer).toBe(0);
  });

  it('LOST: a hand that HAD the ray and is no longer seen at all; said for a second and a half, then nothing', () => {
    const run = new Run().engaged().feed(60, () => [hand('open')]);
    const from = run.t;
    run.feed(3000, () => [], false);
    const said = run.log.filter((l) => l.t >= from && l.why === 'lost');
    expect(said.length).toBeGreaterThan(60);
    // It begins when the hand is given up (80 ms with nothing in the depth image), and lasts `lostSayMs`.
    expect(said[0]!.t - from).toBeLessThan(WB_HANDS.goneMs + 3 * DT);
    expect(said[said.length - 1]!.t - said[0]!.t).toBeGreaterThan(WB_HANDS.lostSayMs - 3 * DT);
    expect(said[said.length - 1]!.t - said[0]!.t).toBeLessThan(WB_HANDS.lostSayMs + DT);
    expect(run.feel).toMatchObject({ why: 'none', state: 'none' });
    expect(run.feel.whyCode).toBe(0);
    expect(HANDS_WHY.indexOf('lost')).toBe(7);
  });

  it('NOT lost: a hand that was only seen and went; one he let go slack and withdrew; and one that comes back', () => {
    const seen = new Run().feed(400, () => [hand('relaxed')]).feed(600, () => [], false);
    expect(seen.log.some((l) => l.why === 'lost')).toBe(false);
    const withdrew = new Run().engaged().feed(WB_HANDS.clutchMs + 100, () => [hand('relaxed')]).feed(600, () => [], false);
    expect(withdrew.log.some((l) => l.why === 'lost')).toBe(false);
    // Lost, and found again a third of a second later: the word goes the moment a hand is seen.
    const back = new Run().engaged().feed(400, () => [], false);
    expect(back.feel.why).toBe('lost');
    back.feed(DT, () => [hand('open')]);
    expect(back.feel.why).toBe('none');
    back.feed(400, () => [], false);
    expect(back.log.slice(-10).every((l) => l.why !== 'lost')).toBe(true);
  });

  it('a dropped frame is not a loss: while depth still sees the hand it is his, and nothing is said', () => {
    const run = new Run().engaged().feed(WB_HANDS.lostMs - 3 * DT, () => [], true);
    expect(run.feel).toMatchObject({ state: 'engaged', why: 'none' });
  });
});

describe('the ray\'s own wander, measured on the hand', () => {
  it('starts at what the reach expects, is measured only on a still hand, and stays within a few times of where it began', () => {
    expect(new WorkbenchHands().feel.jitter).toBe(WB_HANDS.jitterStart);
    expect(new WorkbenchHands(reachHands(DEFAULT_REACH)).feel.jitter).toBeGreaterThan(WB_HANDS.jitterStart);
    // Perfectly still for ten seconds: it falls, and not below a half of where it began.
    const quiet = new Run().engaged().feed(10_000, () => [hand('open')]);
    expect(quiet.feel.jitter).toBeCloseTo(WB_HANDS.jitterStart / 2, 6);
    // A hand with a tremor of a millimetre and a half: it is believed to wander more than a steady one.
    const rng = mulberry32(4);
    const shaky = new Run().engaged().feed(10_000, (ms) => [hand('open', [Math.sin(ms / 180) * 0.0016 + (rng() - 0.5) * 0.002, Math.cos(ms / 230) * 0.0012, 0])]);
    expect(shaky.feel.jitter).toBeGreaterThan(quiet.feel.jitter * 1.5);
    // A hand that MOVES is not measured: sweeping about for ten seconds leaves it exactly where it was.
    const moving = new Run().engaged().feed(600, (ms) => [hand('open', [Math.sin(ms / 400) * 0.1, Math.cos(ms / 500) * 0.06 - 0.06, 0])]);
    const was = moving.feel.jitter;
    moving.feed(10_000, (ms) => [hand('open', [Math.sin((600 + ms) / 400) * 0.1, Math.cos((600 + ms) / 500) * 0.06 - 0.06, 0])]);
    expect(moving.feel.jitter).toBe(was);
    // And however bad, it cannot run away: three times where it began, at most.
    const wild = new Run().engaged().feed(10_000, (ms) => [hand('open', [Math.sin(ms / 900) * 0.008, 0, 0])]);
    expect(wild.feel.jitter).toBeLessThanOrEqual(WB_HANDS.jitterStart * 3 + 1e-12);
  });
});

/* ────────────────────────── what the engine makes of it ────────────────────────── */

describe('the engine: every part of the frame is a spring pulled by a measurement', () => {
  /** An engine with a hand engaged in the middle of its region. */
  function engine(): WorkbenchMotion {
    const m = new WorkbenchMotion();
    Object.assign(m.input, { active: true, hand: true, reachOn: true, reachX: 0, reachY: 0, reachZ: 0, edge: 0, edgeSide: 0, offer: 1, why: 0 });
    m.scrubTo(600);
    return m;
  }

  it('`senseHand` hands over the hand\'s own measurements, and nothing of the frame is drawn from a hand nobody measured', () => {
    const run = new Run().feed(300, () => [hand('open', [0.27, 0.05, 0])]);
    const m = new WorkbenchMotion();
    expect(m.input.reachOn).toBe(false);
    senseHand(m.input, run.feel);
    expect(m.input).toMatchObject({ reachOn: true, edgeSide: REACH_SIDES.right, why: 0, offer: 1 });
    expect(m.input.reachX).toBeCloseTo(0.9, 6);
    expect(m.input.edge).toBeGreaterThan(0.5);
    expect(m.input.jitter).toBeCloseTo(run.feel.jitter, 12);
    // Nobody there: the place is not being measured.
    senseHand(m.input, new Run().feed(100, () => []).feel);
    expect(m.input.reachOn).toBe(false);
  });

  it('the warning answers within two frames and is nearly there in a tenth of a second: it is a warning', () => {
    const frames = (share: number): number => {
      const m = engine();
      Object.assign(m.input, { edge: 1, edgeSide: REACH_SIDES.right });
      for (let f = 1; f < 60; f++) { m.advance(FRAME_MS); if (m.shown[M.EDGE]! >= share) return f; }
      return 99;
    };
    expect(frames(0.1)).toBeLessThanOrEqual(2);
    expect(frames(0.9) * FRAME_MS).toBeLessThanOrEqual(100);
    // It never overshoots: a warning that flashes past full and back says something that is not so.
    const m = engine();
    Object.assign(m.input, { edge: 1, edgeSide: REACH_SIDES.right });
    let most = 0;
    for (let f = 0; f < 120; f++) { m.advance(FRAME_MS); most = Math.max(most, m.shown[M.EDGE]!); }
    expect(most).toBe(1);
    expect(m.shown[M.EDGE_SIDE]).toBe(REACH_SIDES.right);
  });

  it('the marks follow the hand through its region, the corners the offer, and with the hand gone everything is exactly nothing', () => {
    const m = engine();
    Object.assign(m.input, { reachX: 0.6, reachY: -0.4, reachZ: 0.8 });
    m.scrubTo(m.time + 500);
    expect(m.shown[M.RX]!).toBeCloseTo(0.6, 6);
    expect(m.shown[M.RY]!).toBeCloseTo(-0.4, 6);
    expect(m.shown[M.RZ]!).toBeCloseTo(0.8, 6);
    expect(m.shown[M.OFFER]).toBe(1);
    expect(m.shown[M.REACH]).toBe(1);
    // A hand that is only seen, halfway through its offer.
    Object.assign(m.input, { hand: false, seen: true, offer: 0.5 });
    m.scrubTo(m.time + 500);
    expect(m.shown[M.OFFER]!).toBeCloseTo(0.5, 4);
    Object.assign(m.input, { active: false, hand: false, seen: false, reachOn: false, edge: 0, offer: 0, why: 0 });
    m.scrubTo(m.time + 3000);
    for (const k of [M.OFFER, M.EDGE, M.REACH, M.WORD, M.WHY, M.NOTCH, M.DETX, M.DETY]) expect(m.shown[k], `offset ${k}`).toBe(0);
    expect(m.atRest).toBe(true);
  });

  it('the word is the one for the reason while it is so, stays the same word while it fades, and its age starts again with a new reason', () => {
    const m = new WorkbenchMotion();
    Object.assign(m.input, { active: true, seen: true, reachOn: true, why: HANDS_WHY.indexOf('turned-away') });
    m.scrubTo(500);
    expect(m.shown[M.WORD]).toBe(1);
    expect(m.shown[M.WHY]).toBe(2);
    expect(m.shown[M.WHY_AGE]!).toBeGreaterThan(450);
    m.input.why = HANDS_WHY.indexOf('too-far');
    m.advance(FRAME_MS);
    expect(m.shown[M.WHY]).toBe(3);
    expect(m.shown[M.WHY_AGE]!).toBeLessThan(20);
    // Followed now: the word fades, and it is still TOO FAR that fades, not a blank.
    m.input.why = 0;
    m.advance(FRAME_MS * 2);
    expect(m.shown[M.WORD]!).toBeGreaterThan(0);
    expect(m.shown[M.WORD]!).toBeLessThan(1);
    expect(m.shown[M.WHY]).toBe(3);
    m.scrubTo(m.time + 600);
    expect(m.shown[M.WORD]).toBe(0);
    expect(m.shown[M.WHY]).toBe(0);
  });
});

/* ────────────────────────── what is drawn ────────────────────────── */

interface Drawn { pts: { x: number; y: number; w: number }[]; segments: number; hash: number }

/** Inside the globe on a 16:9 display, turned a little. */
function stage(): { pose: CameraPose; f: PresenceFrame; kx: number; ky: number } {
  const pose = cameraPose(1, 1, 16 / 9, createPose());
  const f = createPresenceFrame(pose);
  f.n[PF.SHOW] = 1;
  f.side = 'right';
  f.state = 'engaged';
  return { pose, f, kx: 9 / 16, ky: 1 };
}

/** Every mark written for this engine state, back on the canvas (NDC), with its weight. */
function draw(m: WorkbenchMotion, f: PresenceFrame): Drawn {
  const layer = new PresenceLayer();
  const marks = new MarkWriter();
  layer.write(marks, m, f);
  const out = new Float64Array(3);
  const pts: Drawn['pts'] = [];
  let hash = 7;
  const s = f.pose.sphere;
  for (let i = 0; i < marks.n; i += 4) {
    // A mark is a body-frame direction, flipped inside as the map is; the orientation here is the identity.
    projectPoint(f.pose, marks.data[i]! * f.pose.mirror * s, marks.data[i + 1]! * s, marks.data[i + 2]! * s, out);
    pts.push({ x: out[0]!, y: out[1]!, w: marks.data[i + 3]! });
    for (let k = 0; k < 4; k++) hash = (Math.imul(hash, 31) + Math.round(marks.data[i + k]! * 1000)) | 0;
  }
  return { pts, segments: layer.segments, hash };
}

/** The light the globe's shader lets a mark at this canvas point have, inside: 0.45 + 0.55 smoothstep(0.2, 0.95, how squarely ahead it is). */
function headLight(pose: CameraPose, x: number, y: number): number {
  const ahead = 1 / Math.sqrt(1 + (x / pose.fx) ** 2 + (y / pose.fy) ** 2);
  const t = Math.min(1, Math.max(0, (ahead - 0.2) / 0.75));
  return 0.45 + 0.55 * t * t * (3 - 2 * t);
}

/** The marks within `band` half short sides of the canvas's edge: the frame's own territory. */
const atEdge = (d: Drawn, kx: number, ky: number, band = 0.2): Drawn['pts'] => d.pts.filter((p) => Math.abs(p.x) > 1 - band * kx || Math.abs(p.y) > 1 - band * ky);
const near = (pts: Drawn['pts'], x: number, y: number, tol = 0.004): boolean => pts.some((p) => Math.abs(p.x - x) < tol && Math.abs(p.y - y) < tol);

/** An engine settled with these inputs. */
function settled(over: Partial<WorkbenchMotion['input']>, ms = 900): WorkbenchMotion {
  const m = new WorkbenchMotion();
  Object.assign(m.input, { active: true, x: 0, y: 0, vx: 0, vy: 0, trust: 1, ...over });
  m.scrubTo(ms);
  return m;
}

describe('drawn: a quiet frame at the edge of the view', () => {
  const { f, kx, ky } = stage();
  const L = -1 + FRAME.inset * kx, R = 1 - FRAME.inset * kx, B = -1 + FRAME.inset * ky, T = 1 - FRAME.inset * ky;

  it('NO HAND: the frame is dark. The mouse\'s ray puts nothing at the edge of the view', () => {
    const mouse = draw(settled({ hand: false }), f);
    expect(mouse.pts.length).toBeGreaterThan(20);
    expect(atEdge(mouse, kx, ky)).toEqual([]);
  });

  it('A HAND SEEN: four corners, short and dim; OFFERED they reach out; HIS they are whole and brighter', () => {
    const corner = (d: Drawn): { arm: number; w: number } => {
      // The bottom left corner's arm along the bottom edge: how far right of the corner the marks on that edge go.
      const on = d.pts.filter((p) => Math.abs(p.y - B) < 0.004 && p.x < -0.5);
      return { arm: (Math.max(...on.map((p) => p.x)) - L) / kx, w: Math.max(...on.map((p) => p.w)) };
    };
    const seen = draw(settled({ hand: false, seen: true, seenX: 0, seenY: 0, reachOn: true, offer: 0 }), f);
    for (const [x, y] of [[L, B], [R, B], [L, T], [R, T]] as const) expect(near(seen.pts, x, y), `${x},${y}`).toBe(true);
    const half = draw(settled({ hand: false, seen: true, reachOn: true, offer: 0.5 }), f);
    const his = draw(settled({ hand: true, reachOn: true, offer: 1 }), f);
    expect(corner(seen).arm).toBeCloseTo(FRAME.arm * FRAME.armSeen, 2);
    expect(corner(half).arm).toBeCloseTo(FRAME.arm * (FRAME.armSeen + (1 - FRAME.armSeen) * 0.5), 2);
    expect(corner(his).arm).toBeCloseTo(FRAME.arm, 2);
    expect(corner(his).w).toBeGreaterThan(corner(seen).w * 1.3);
    // Quiet: at rest, his, the light that reaches the canvas there (the shader dims the edge of the view) is under the reticle's.
    const lit = corner(his).w * headLight(f.pose, L, B);
    expect(lit).toBeGreaterThan(0.6);
    expect(lit).toBeLessThan(MARK.reticleWeight);
    // Seen and not his: plainly dimmer, and plainly there.
    expect(corner(seen).w * headLight(f.pose, L, B)).toBeGreaterThan(0.4);
    // A tap or a grab held: brighter still.
    const held = draw(settled({ hand: true, reachOn: true, offer: 1, hold: 1, dragging: true }), f);
    expect(corner(held).w).toBeGreaterThan(corner(his).w * 1.3);
    // Tracking unsure: the frame dims with the hand's own strokes.
    const unsure = draw(settled({ hand: true, reachOn: true, offer: 1, trust: 0.3 }), f);
    expect(corner(unsure).w).toBeLessThan(corner(his).w * 0.8);
  });

  it('WHERE THE HAND IS: a mark on the bottom edge goes side to side with it, one on its own side goes up and down, and the frame is smaller the farther it is', () => {
    const spanX = (R - L) / 2 - FRAME.arm * 1.2 * kx, spanY = (T - B) / 2 - FRAME.arm * 1.2 * ky;
    for (const [rx, ry] of [[0, 0], [-1, 0.5], [0.7, -1], [1, 1]] as const) {
      const d = draw(settled({ hand: true, reachOn: true, offer: 1, reachX: rx, reachY: ry }), f);
      expect(near(d.pts, rx * spanX, B), `x ${rx}`).toBe(true);
      expect(near(d.pts, rx * spanX, B + FRAME.tick * ky), `x ${rx}`).toBe(true);
      // A right hand: its mark is on the right edge.
      expect(near(d.pts, R, ry * spanY), `y ${ry}`).toBe(true);
      expect(near(d.pts, L, ry * spanY), `y ${ry}`).toBe(false);
    }
    // A left hand's is on the left.
    const left = draw(settled({ hand: true, reachOn: true, offer: 1, reachY: 0.5 }), { ...f, side: 'left' });
    expect(near(left.pts, L, 0.5 * spanY)).toBe(true);
    // Far from the lens: the frame is further in. Near: further out.
    const far = draw(settled({ hand: true, reachOn: true, offer: 1, reachZ: 1 }), f);
    const close = draw(settled({ hand: true, reachOn: true, offer: 1, reachZ: -1 }), f);
    expect(near(far.pts, -1 + FRAME.inset * (1 + FRAME.depth) * kx, -1 + FRAME.inset * (1 + FRAME.depth) * ky)).toBe(true);
    expect(near(close.pts, -1 + FRAME.inset * (1 - FRAME.depth) * kx, -1 + FRAME.inset * (1 - FRAME.depth) * ky)).toBe(true);
    // A hand nobody has measured (the controller not yet telling the engine): the corners, and NO made-up place.
    const unmeasured = draw(settled({ hand: true, reachOn: false }), f);
    expect(near(unmeasured.pts, L, B)).toBe(true);
    expect(near(unmeasured.pts, 0, B + FRAME.tick * ky)).toBe(false);
  });

  it('ABOUT TO LEAVE: the edge on THAT side lights, brighter the nearer the wall, and bows in', () => {
    const lit = (side: number, edge: number): Drawn['pts'] => {
      const base = draw(settled({ hand: true, reachOn: true, offer: 1, reachX: 0, reachY: 0 }), f);
      const d = draw(settled({ hand: true, reachOn: true, offer: 1, reachX: 0, reachY: 0, edge, edgeSide: side }), f);
      // The edge's line is the last thing the frame adds here: eight more segments.
      expect(d.segments - base.segments).toBe(8);
      return d.pts.slice(-16);
    };
    const right = lit(REACH_SIDES.right, 1);
    for (const p of right) { expect(p.x).toBeGreaterThan(R - FRAME.bow * kx - 0.002); expect(p.x).toBeLessThan(R + 0.002); expect(Math.abs(p.y)).toBeLessThan(1); }
    // Bowed in at the middle, by the bow.
    expect(Math.min(...right.map((p) => p.x))).toBeCloseTo(R - FRAME.bow * kx, 3);
    // Bright: at the wall it outshines the reticle.
    expect(right[0]!.w).toBeGreaterThan(1);
    const left = lit(REACH_SIDES.left, 1);
    for (const p of left) expect(p.x).toBeLessThan(L + FRAME.bow * kx + 0.002);
    const low = lit(REACH_SIDES.low, 1);
    for (const p of low) { expect(p.y).toBeLessThan(B + FRAME.bow * ky + 0.002); expect(p.y).toBeGreaterThan(B - 0.002); }
    const high = lit(REACH_SIDES.high, 1);
    for (const p of high) expect(p.y).toBeGreaterThan(T - FRAME.bow * ky - 0.002);
    // Half the way to the wall from where the warning begins: there, and far dimmer.
    const faint = lit(REACH_SIDES.right, 0.5);
    expect(faint[0]!.w).toBeLessThan(right[0]!.w * 0.4);
    expect(faint[0]!.w).toBeGreaterThan(0.1);
    // The near and far walls have no edge of the picture: all four corners brighten and reach instead.
    const base = draw(settled({ hand: true, reachOn: true, offer: 1 }), f);
    const far = draw(settled({ hand: true, reachOn: true, offer: 1, reachZ: 1, edge: 1, edgeSide: REACH_SIDES.far }), f);
    expect(far.segments).toBe(base.segments);
    expect(Math.max(...atEdge(far, kx, ky).map((p) => p.w))).toBeGreaterThan(Math.max(...atEdge(base, kx, ky).map((p) => p.w)) * 1.8);
  });

  it('WHY, IN A WORD: each of the seven reasons is lettered differently, above the bottom edge, in the middle', () => {
    const quiet = draw(settled({ hand: false, seen: true, seenX: 0, seenY: 0, reachOn: true, why: 0 }), f);
    const hashes = new Set<number>([quiet.hash]);
    for (let why = 1; why < HANDS_WHY.length; why++) {
      const d = draw(settled({ hand: false, seen: true, seenX: 0, seenY: 0, reachOn: true, why }), f);
      hashes.add(d.hash);
      const strokes = d.segments - quiet.segments;
      expect(strokes, HANDS_WHY[why]).toBeGreaterThan(5);
      expect(strokes, HANDS_WHY[why]).toBeLessThanOrEqual(FRAME_WORD_STROKES_MAX);
      // The word's own marks: the last ones written. In a band above the bottom edge, about the middle.
      const word = d.pts.slice(-strokes * 2);
      for (const p of word) {
        expect(p.y, HANDS_WHY[why]).toBeGreaterThan(B + FRAME.wordY * ky - 0.003);
        expect(p.y, HANDS_WHY[why]).toBeLessThan(B + (FRAME.wordY + FRAME.letter) * ky + 0.003);
        expect(Math.abs(p.x), HANDS_WHY[why]).toBeLessThan(0.35 * kx);
      }
      // Centred: as far left of the middle as right of it.
      expect(Math.min(...word.map((p) => p.x)) + Math.max(...word.map((p) => p.x)), HANDS_WHY[why]).toBeCloseTo(0, 2);
      // Readable: brighter than the corners beside it.
      expect(word[0]!.w).toBeGreaterThan(0.7);
    }
    expect(hashes.size).toBe(HANDS_WHY.length);
    // The longest word is TURNED AWAY or OUT OF REACH: forty strokes, near enough.
    expect(FRAME_WORD_STROKES_MAX).toBeLessThanOrEqual(44);
  });

  it('LOST: no hand is there, so the frame blinks twice and goes dark, and the word stays while it is so; steady when motion is reduced', () => {
    const lost = HANDS_WHY.indexOf('lost');
    const at = (ms: number, reduced = false): { corners: boolean; word: boolean } => {
      const m = new WorkbenchMotion();
      m.setReducedMotion(reduced);
      Object.assign(m.input, { active: true, hand: true, reachOn: true, offer: 1 });
      m.scrubTo(600);
      Object.assign(m.input, { hand: false, reachOn: false, why: lost });
      m.scrubTo(600 + ms);
      const d = draw(m, { ...f, state: 'no-hand', reducedMotion: reduced });
      return { corners: near(d.pts, L, B) && near(d.pts, R, T), word: d.pts.some((p) => p.w > 0.7 && p.y > B + FRAME.wordY * ky - 0.003 && p.y < B + (FRAME.wordY + FRAME.letter) * ky + 0.003 && Math.abs(p.x) < 0.2 * kx) };
    };
    expect(at(120)).toEqual({ corners: true, word: true });
    expect(at(270)).toEqual({ corners: false, word: true });
    expect(at(450)).toEqual({ corners: true, word: true });
    expect(at(700)).toEqual({ corners: false, word: true });
    expect(at(1400)).toEqual({ corners: false, word: true });
    // Reduced motion: lit for as long, without the gap.
    expect(at(270, true).corners).toBe(true);
    expect(at(700, true).corners).toBe(false);
  });

  it('TURNING: a pair of marks at the middle of each edge, and the pair a grid line has just passed flashes', () => {
    const turning = (over: Partial<WorkbenchMotion['input']> = {}): WorkbenchMotion => settled({ hand: true, reachOn: true, offer: 1, hold: 1, dragging: true, viewOn: true, viewLat: 12, viewLon: 2, ...over });
    const m = turning();
    const quiet = draw(m, f);
    for (const n of [-1, 1]) {
      expect(near(quiet.pts, n * FRAME.pair * kx, T)).toBe(true);
      expect(near(quiet.pts, n * FRAME.pair * kx, B)).toBe(true);
      expect(near(quiet.pts, L, n * FRAME.pair * ky)).toBe(true);
      expect(near(quiet.pts, R, n * FRAME.pair * ky)).toBe(true);
    }
    const weightAt = (d: Drawn, x: number, y: number): number => Math.max(...d.pts.filter((p) => Math.abs(p.x - x) < 0.004 && Math.abs(p.y - y) < 0.004).map((p) => p.w));
    const before = weightAt(quiet, FRAME.pair * kx, T);
    // A meridian passes: the marks at the top and the bottom flash; the ones at the sides do not.
    m.input.viewLon = 16.5;
    m.advance(FRAME_MS);
    m.input.viewLon = 16.6;
    const flash = draw(m, f);
    expect(weightAt(flash, FRAME.pair * kx, T)).toBeGreaterThan(before * 2.5);
    expect(weightAt(flash, FRAME.pair * kx, B)).toBeGreaterThan(before * 2.5);
    expect(weightAt(flash, L, FRAME.pair * ky)).toBeCloseTo(weightAt(quiet, L, FRAME.pair * ky), 2);
    // Not turning: no marks at the middle of the top edge at all.
    const pointing = draw(settled({ hand: true, reachOn: true, offer: 1 }), f);
    expect(near(pointing.pts, FRAME.pair * kx, T)).toBe(false);
    // The mouse turning the globe: none either.
    expect(near(draw(settled({ hand: false, dragging: true, hold: 1 }), f).pts, FRAME.pair * kx, T)).toBe(false);
  });

  it('THE WRIST: two strokes by the hand\'s own bottom corner while a watch can tick, broken when detents are off, absent with no watch', () => {
    const none = draw(settled({ hand: true, reachOn: true, offer: 1, wrist: 0 }), f);
    const ticking = draw(settled({ hand: true, reachOn: true, offer: 1, wrist: 1 }), f);
    const off = draw(settled({ hand: true, reachOn: true, offer: 1, wrist: 2 }), f);
    expect(ticking.segments - none.segments).toBe(2);
    // Broken: each stroke is two pieces with a gap between.
    expect(off.segments - none.segments).toBe(4);
    const strokes = ticking.pts.slice(-4);
    for (const p of strokes) { expect(p.x).toBeGreaterThan(R - 0.08 * kx); expect(p.x).toBeLessThan(R); expect(p.y).toBeLessThan(B + 0.06 * ky); expect(p.y).toBeGreaterThan(B); }
    // A left hand's are by the left corner.
    const left = draw(settled({ hand: true, reachOn: true, offer: 1, wrist: 1 }), { ...f, side: 'left' });
    for (const p of left.pts.slice(-4)) expect(p.x).toBeLessThan(L + 0.08 * kx);
  });
});

describe('THE FRAME IS FIXED TO THE VIEW: the surface breathes and bulges with his voice, and the frame does not move', () => {
  /** Body to world, column by column, for a unit quaternion (x, y, z, w): what the globe's shader is handed as `uRot`. */
  const rotOf = (q: readonly number[]): number[] => {
    const [x, y, z, w] = q as [number, number, number, number];
    return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  };
  /** JARVIS speaking at his loudest: the orb's field, the eight bands pushing each latitude out, the loudness lifting the poles. */
  const LOUD: SurfaceDrive = { bands: [0.62, 0.58, 0.5, 0.41, 0.33, 0.22, 0.12, 0.07], rms: 0.6 };
  const orb = new Orb('speaking');
  for (let i = 0; i < 90; i++) orb.step({ state: 'speaking', intensity: 0.9, speed: 2, wave: 0.4, bass: 0.9, turbulence: 0.8, flicker: 0.7, twistOut: 0.8, rimIn: 0 }, 16);

  /**
   * The frame's own marks (the ones put far along the eye's rays) for an engaged hand near the right wall
   * with the wrist's mark up, as the globe's shader would draw them: flipped, pushed by the orb, stretched
   * by the bands and the loudness (globe.ts `distortSurface`: the CPU's copy of that shader), turned,
   * scaled and projected. `told`: the layer was handed the bands and the loudness. `surface`: what the
   * surface is doing.
   */
  function frameOnCanvas(quat: readonly number[], told: boolean, surface: SurfaceDrive | null): { x: number; y: number }[] {
    const pose = cameraPose(1, 1.2, 16 / 9, createPose());
    const f = createPresenceFrame(pose);
    f.n[PF.SHOW] = 1; f.side = 'right'; f.state = 'engaged';
    f.quat.set(quat);
    const m = settled({ hand: true, reachOn: true, offer: 1, reachX: 0.9, reachY: -0.4, edge: 0.8, edgeSide: REACH_SIDES.right, why: 0, wrist: 1, dragging: true, hold: 1 });
    const layer = new PresenceLayer();
    layer.setSurface(told ? surface : null);
    const marks = new MarkWriter();
    layer.write(marks, m, f);
    const rot = rotOf(quat);
    const out = new Float64Array(3);
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < marks.n; i += 4) {
      const a: [number, number, number] = [marks.data[i]! * pose.mirror, marks.data[i + 1]!, marks.data[i + 2]!];
      // Only the frame's: everything else in the layer is on the wall, a radius from the centre.
      if (Math.hypot(...a) < FRAME_FAR / 4) continue;
      const p = surface ? distortSurface(a, surface.bands as number[], surface.rms, { drive: orb.drive, rot: rot as never }) : a;
      const wx = (rot[0]! * p[0] + rot[3]! * p[1] + rot[6]! * p[2]) * pose.sphere, wy = (rot[1]! * p[0] + rot[4]! * p[1] + rot[7]! * p[2]) * pose.sphere, wz = (rot[2]! * p[0] + rot[5]! * p[1] + rot[8]! * p[2]) * pose.sphere;
      expect(projectPoint(pose, wx, wy, wz, out)).toBe(true);
      pts.push({ x: out[0]!, y: out[1]! });
    }
    return pts;
  }
  /** The furthest any mark is from where it was drawn, in pixels of a 1920 by 1080 display. */
  const worst = (a: { x: number; y: number }[], b: { x: number; y: number }[]): number => { expect(a.length).toBe(b.length); return Math.max(...a.map((p, i) => Math.max(Math.abs(p.x - b[i]!.x) * 960, Math.abs(p.y - b[i]!.y) * 540))); };

  it('told what the surface is stretched by, every mark of the frame is within a pixel of where it was drawn, at his loudest and however the globe is turned', () => {
    for (const q of [[0, 0, 0, 1], [0.3, 0.1, -0.2, 0.927], [0, 0.7071, 0, 0.7071], [-0.5, 0.5, 0.5, 0.5], [0.6, 0, 0, 0.8]]) {
      const l = Math.hypot(...q);
      const quat = q.map((v) => v / l);
      const calm = frameOnCanvas(quat, false, null);
      expect(calm.length).toBeGreaterThan(60);
      // The frame's marks are where the frame is: on the canvas, at its edge.
      expect(calm.every((p) => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1)).toBe(true);
      expect(worst(calm, frameOnCanvas(quat, true, LOUD)), JSON.stringify(q)).toBeLessThan(1);
    }
  });

  it('NOT told, it is exact in silence and sways with a loud voice: tens of pixels, which is why the layer is told', () => {
    const quat = [0.3, 0.1, -0.2, 0.927].map((v, _, q) => v / Math.hypot(...q));
    const calm = frameOnCanvas(quat, false, null);
    const silent: SurfaceDrive = { bands: [0, 0, 0, 0, 0, 0, 0, 0], rms: 0 };
    // Silence: the orb still breathes (a push out from the centre), and from this far along the eye's ray that moves nothing.
    expect(worst(calm, frameOnCanvas(quat, false, silent))).toBeLessThan(1);
    const swayed = worst(calm, frameOnCanvas(quat, false, LOUD));
    expect(swayed).toBeGreaterThan(15);
    expect(swayed).toBeLessThan(120);
  });

  it('a mark laid on the WALL at the edge of the view is carried right off the picture by the same voice: the frame cannot live there', () => {
    const pose = cameraPose(1, 1.2, 16 / 9, createPose());
    const layer = new PresenceLayer();
    const out = new Float64Array(3), at = new Float64Array(3);
    const edge = 1 - FRAME.inset * (9 / 16);
    layer.dropAt(pose, [0, 0, 0, 1], edge, 0, at);
    const a: [number, number, number] = [at[0]! * pose.mirror, at[1]!, at[2]!];
    const p = distortSurface(a, LOUD.bands as number[], LOUD.rms, { drive: orb.drive, rot: [1, 0, 0, 0, 1, 0, 0, 0, 1] as never });
    projectPoint(pose, p[0] * pose.sphere, p[1] * pose.sphere, p[2] * pose.sphere, out);
    // The frame sits 46 px in from the edge of a 1080 display. This mark has gone further out than that.
    expect((out[0]! - edge) * 960).toBeGreaterThan(46);
  });
});

describe('drawn: the snap. A hand\'s reticle sits on the pin it has taken; the mouse\'s is under the pointer', () => {
  const { f, kx, ky } = stage();
  /** The reticle's own ring: the marks within a radius and a half of where it should be. */
  const ringAt = (d: Drawn, x: number, y: number): number => d.pts.filter((p) => Math.hypot((p.x - x) / kx, (p.y - y) / ky) < PRESENCE.reticle * 1.15 && Math.hypot((p.x - x) / kx, (p.y - y) / ky) > PRESENCE.reticle * 0.85).length;
  const pinned: PresenceFrame = { ...f, hover: true, n: Float64Array.from(f.n) };
  pinned.n[PF.HOVER_X] = 0.05; pinned.n[PF.HOVER_Y] = 0.03; pinned.n[PF.HOVER_LAT] = 0; pinned.n[PF.HOVER_LON] = 0;

  it('a hand at rest with a pin in reach: the ring is ON the pin, and a dotted tether runs back to where the ray truly lands', () => {
    const d = draw(settled({ hand: true, pinOn: true }), pinned);
    expect(ringAt(d, 0.05, 0.03)).toBeGreaterThanOrEqual(30);
    expect(ringAt(d, 0, 0)).toBeLessThan(10);
    // Where the ray truly lands: a small cross, there.
    for (const [x, y] of [[-FRAME.cross * kx, 0], [FRAME.cross * kx, 0], [0, -FRAME.cross * ky], [0, FRAME.cross * ky]] as const) expect(near(d.pts, x, y, 0.001)).toBe(true);
    // The tether: three dashes on the line from the cross to the pin's ring, with gaps between.
    const on = d.pts.filter((p) => { const t = p.x / 0.05; return t > 0.08 && t < 0.75 && Math.abs(p.y - 0.03 * t) < 0.002; });
    expect(on.length).toBeGreaterThanOrEqual(6);
    // The mouse has neither.
    const mouse = draw(settled({ hand: false, pinOn: true }), pinned);
    expect(near(mouse.pts, FRAME.cross * kx, 0, 0.001)).toBe(false);
  });

  it('a pin right under the ray needs no tether: nothing is drawn that says the two are apart', () => {
    const close: PresenceFrame = { ...pinned, n: Float64Array.from(pinned.n) };
    close.n[PF.HOVER_X] = 0.004; close.n[PF.HOVER_Y] = 0.003;
    const withPin = draw(settled({ hand: true, pinOn: true }), close);
    const without = draw(settled({ hand: true, pinOn: false }), { ...close, hover: false });
    // The pin's own ring swells under the ray; the reticle's share is the same count either way.
    expect(withPin.segments - without.segments).toBe(24);
  });

  /*
   * RESTATED 2026-11-30, when the wave was joined. As first written this held "the mouse's ring is under
   * the pointer, exactly": the snap's builder had taken the reticle's old soft pull away from the mouse
   * as a side effect. The coordinator's decision is that SNAP IS A HAND'S ONLY and THE MOUSE BEHAVES
   * EXACTLY AS IT DID BEFORE THE WAVE: its reticle leans three quarters of the way to the pin under it
   * (commit dcf7996: `cx += (hover - cx) * 0.75 * pull`), on its own spring, and has no cross and no
   * tether. So this holds that, and the tether half is as strict as it was.
   */
  it('THE MOUSE, as it was before the snap: the ring leans three quarters of the way to the pin, and there is no cross and no tether', () => {
    const d = draw(settled({ hand: false, pinOn: true }), pinned);
    expect(ringAt(d, 0.05 * RETICLE_PULL.mouse, 0.03 * RETICLE_PULL.mouse)).toBeGreaterThanOrEqual(30);
    expect(RETICLE_PULL).toEqual({ hand: 1, mouse: 0.75 });
    // It is neither where the ray lands nor on the pin: neither of the snap's two places.
    expect(ringAt(d, 0, 0)).toBeLessThan(10);
    expect(ringAt(d, 0.05, 0.03)).toBeLessThan(10);
    // No cross where the ray truly lands, and nothing on the line a tether would run along.
    for (const [x, y] of [[-FRAME.cross * kx, 0], [FRAME.cross * kx, 0], [0, -FRAME.cross * ky], [0, FRAME.cross * ky]] as const) expect(near(d.pts, x, y, 0.001)).toBe(false);
    const hand = draw(settled({ hand: true, pinOn: true }), pinned);
    // The hand's picture has the tether's four dashes and its own strokes; the mouse's has neither.
    expect(hand.segments).toBeGreaterThan(d.segments + 4);
    // And with no pin under it, the mouse's ring is under the pointer exactly.
    expect(ringAt(draw(settled({ hand: false, pinOn: false }), { ...pinned, hover: false }), 0, 0)).toBeGreaterThanOrEqual(30);
  });

  it('a hand SWEEPING past a pin: the pull is gone, and the ring is where the hand is', () => {
    const d = draw(settled({ hand: true, pinOn: true, vx: WB_FEEL.pullGoneSpeed * 1.2 }), pinned);
    // (It leans along the sweep, so it is a little ahead of the sample; it is nowhere near the pin's centre.)
    expect(ringAt(d, 0.05, 0.03)).toBeLessThan(10);
  });
});

describe('measured as it draws: the place of the map under the middle of the view', () => {
  it('is the pick\'s own answer for the middle of the canvas, whichever way the globe is turned; and there is none outside', () => {
    const pose = cameraPose(1, 1.3, 16 / 9, createPose());
    const layer = new PresenceLayer();
    const marks = new MarkWriter();
    const pick = createPick();
    for (const q of [[0, 0, 0, 1], [0.3, 0.1, -0.2, 0.927], [0, 0.7071, 0, 0.7071], [-0.5, 0.5, 0.5, 0.5]]) {
      const l = Math.hypot(...q);
      const quat = q.map((v) => v / l);
      const f = createPresenceFrame(pose);
      f.n[PF.SHOW] = 1;
      f.quat.set(quat);
      const m = settled({ hand: true });
      marks.reset();
      layer.write(marks, m, f);
      pickAt(pose, quat, 0, [], 0, 0, pick);
      expect(m.input.viewOn).toBe(true);
      expect(m.input.viewLat).toBeCloseTo(pick.lat, 9);
      expect(Math.cos((m.input.viewLon - pick.lon) * Math.PI / 180)).toBeCloseTo(1, 12);
    }
    // Not inside: nothing is under the middle of a view that is not the Workbench's, and no detent can be counted.
    const out = createPresenceFrame(pose);
    out.n[PF.SHOW] = 0;
    const m = settled({ hand: true, viewOn: true });
    marks.reset();
    layer.write(marks, m, out);
    expect(m.input.viewOn).toBe(false);
  });
});

describe('the budget: everything the frame can draw at once', () => {
  /** The frame at its busiest: a hand turning the globe at the edge of its region, a word up, the wrist's mark, a pin in reach. */
  function busy(): { m: WorkbenchMotion; f: PresenceFrame } {
    const { f } = stage();
    f.hover = true; f.hit = true;
    f.n[PF.HOVER_X] = 0.06; f.n[PF.HOVER_Y] = 0.02;
    const m = new WorkbenchMotion();
    Object.assign(m.input, { active: true, hand: true, cellOn: true, pinOn: true, dragging: true, hold: 1, dwell: 0.6, trust: 0.6, reachOn: true, reachX: 0.9, reachY: -0.3, reachZ: 0.4, edge: 0.8, edgeSide: REACH_SIDES.right, offer: 1, why: HANDS_WHY.indexOf('turned-away'), wrist: 2, viewOn: true });
    return { m, f };
  }

  it('fits the marks with room, and adds under a hundred segments to a frame', () => {
    const { m, f } = busy();
    m.scrubTo(600);
    const layer = new PresenceLayer();
    const marks = new MarkWriter();
    layer.write(marks, m, f);
    const all = layer.segments;
    Object.assign(m.input, { reachOn: false, why: 0, wrist: 0, edge: 0 });
    m.scrubTo(m.time + 800);
    marks.reset();
    layer.write(marks, m, f);
    expect(all - layer.segments).toBeGreaterThan(40);
    expect(all - layer.segments).toBeLessThan(100);
    expect(all * 2).toBeLessThan(MARK_VERTICES / 4);
  });

  it('ALLOCATES NOTHING: the frame at its busiest, a detent every few frames, 20,000 frames a batch', () => {
    const { m, f } = busy();
    const layer = new PresenceLayer();
    const marks = new MarkWriter();
    const body = (i: number): void => {
      m.input.x = Math.sin(i / 50) * 0.5;
      m.input.vx = Math.cos(i / 50) * 0.3;
      m.input.reachX = Math.sin(i / 90);
      m.input.edge = (i % 200) / 200;
      m.input.edgeSide = 1 + ((i >> 8) % 6);
      m.input.why = (i >> 9) % 8;
      m.input.wrist = (i >> 10) % 3;
      f.quat[1] = Math.sin(i / 400); f.quat[3] = Math.cos(i / 400);
      m.measured();
      m.advance(FRAME_MS);
      marks.reset();
      layer.write(marks, m, f);
      if (i % 7 === 0) m.takeDetents();
    };
    for (let i = 0; i < 20_000; i++) body(i);
    const moves: number[] = [];
    for (let batch = 0; batch < 7; batch++) {
      const before = getHeapStatistics().used_heap_size;
      for (let i = 0; i < 20_000; i++) body(i);
      moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
    }
    const moved = moves.sort((a, b) => a - b)[3]!;
    expect(layer.segments).toBeGreaterThan(150);
    // One boxed number a frame would be 320 KB a batch.
    expect(moved).toBeLessThan(64 * 1024);
  });

  it('costs tens of microseconds: far inside the half millisecond a layer is given', () => {
    const { m, f } = busy();
    const layer = new PresenceLayer();
    const marks = new MarkWriter();
    const frame = (i: number): void => { m.input.x = Math.sin(i / 50) * 0.5; m.measured(); m.advance(FRAME_MS); marks.reset(); layer.write(marks, m, f); };
    for (let i = 0; i < 4000; i++) frame(i);
    const times: number[] = [];
    for (let k = 0; k < 40; k++) {
      const a = performance.now();
      for (let i = 0; i < 500; i++) frame(i);
      times.push((performance.now() - a) / 500);
    }
    times.sort((x, y) => x - y);
    console.log(`\nPRESENCE LAYER with the frame at its busiest (engine step and blend, ${layer.segments} segments written): ${(times[20]! * 1000).toFixed(1)} us p50, ${(times[37]! * 1000).toFixed(1)} us p95 a frame, against 500\n`);
    expect(times[37]!).toBeLessThan(0.5);
  });
});

/*
 * RESTATED 2026-11-30, when the wave was joined. This held the window "as it is wired TODAY (the
 * controller does not yet tell the engine the hand's place)", and its one line about that was
 * `reachOn` false. The controller now makes the call (`senseHand`, in `feed`), so the same scene holds
 * the wired fact instead: the engine IS told where the hand is in its region. Everything else it held
 * is held as it was.
 */
describe('in the window as it is wired: the controller tells the engine the hand\'s place', () => {
  it('a hand seen gets its corners, one engaged its whole frame, and the frame knows where the hand is in its region', () => {
    const Q = [0, 0, 0, 1];
    const ITEMS: HoloItem[] = [];
    const wb = new WorkbenchController();
    wb.setCanvas(1920, 1080);
    wb.setHandsSource('live');
    let now = 10_000, seq = 0;
    const frame = (hands: WorkbenchHand[]): void => {
      now += FRAME_MS;
      wb.hand({ t: now, seq: seq++, frame: 'desk', presence: hands.length > 0, hands, pipelineMs: 2 }, now);
      wb.step(FRAME_MS, 16 / 9, now);
      wb.resolve(Q, ITEMS);
    };
    wb.step(FRAME_MS, 16 / 9, now);
    wb.enter(0);
    for (let i = 0; i < 200; i++) frame([]);
    const none = wb.presence.segments;
    for (let i = 0; i < 60; i++) frame([hand('relaxed')]);
    const seen = wb.presence.segments;
    for (let i = 0; i < 60; i++) frame([hand('open')]);
    expect(wb.readout().hands.state).toBe('engaged');
    expect(wb.motion.shown[M.OFFER]).toBe(1);
    expect(wb.motion.input.reachOn).toBe(true);
    expect(wb.motion.shown[M.REACH]).toBe(1);
    // The corners are sixteen segments; a seen hand also has its own strokes and ring.
    expect(seen).toBeGreaterThan(none + 16);
    // And the layer has told the engine what is under the middle of the view.
    expect(wb.motion.input.viewOn).toBe(true);
  });
});
