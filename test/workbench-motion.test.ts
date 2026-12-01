import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { M, MOTION_CELLS, MOTION_RIPPLES, PRESENCE_STATES, PRESENCE_WORDS, WB_FEEL, WorkbenchMotion, presenceState } from '../packages/shared/workbench-motion.js';
import { WB_STEP_MS } from '../packages/shared/workbench-sim.js';
import type { HoloItem } from '../packages/shared/holo-scene.js';
import { cameraPose, createPose, latLonInto, sphereHit, worldToLatLon } from '../packages/shared/workbench-camera.js';
import type { WorkbenchHand } from '../packages/shared/workbench-hands.js';
import { PF, PresenceLayer, createPresenceFrame } from '../src/renderer/hologram/presence-layer.js';
import { MarkWriter } from '../src/renderer/hologram/workbench-marks.js';
import { WorkbenchController } from '../src/renderer/hologram/workbench.js';

/**
 * The behavioural animation engine (docs/14-WORKBENCH.md § Presence; packages/shared/workbench-motion.ts).
 *
 * Springs and fields on the simulation's fixed step. Held here: that every behaviour answers the
 * measured quantity it is driven by, and how FAST (the response table, measured on the engine with
 * a display drawing sixty frames a second); that what should overshoot does and what must not does
 * not; that rest is exact; that it can be paused, scrubbed, saved and gone back to; that the same
 * time reaches the same state at any frame rate; and that a frame of it allocates nothing.
 *
 * No test waits for real time: the engine is advanced by the milliseconds a test says have passed.
 */

const FRAME = 1000 / 60;

/**
 * How much the heap moved over each of seven batches of `frames` calls, after warming up: the
 * MEDIAN of the sizes of those moves, bytes. A loop that allocates nothing moves it by nothing,
 * batch after batch. A loop that allocates moves it in every batch, up as garbage piles up and far
 * down when a collection lands; the smallest of a few such moves can be anything (a collection in
 * one batch makes it negative), which is why the median is what is held, not the minimum.
 */
function heapMoved(frames: number, body: (i: number) => void): number {
  for (let i = 0; i < frames; i++) body(i);
  const moves: number[] = [];
  for (let batch = 0; batch < 7; batch++) {
    const before = getHeapStatistics().used_heap_size;
    for (let i = 0; i < frames; i++) body(i);
    moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
  }
  return moves.sort((a, b) => a - b)[3]!;
}

/** An engine with a hand that has the ray, at rest at the middle of the view. */
function withHand(): WorkbenchMotion {
  const m = new WorkbenchMotion();
  Object.assign(m.input, { active: true, hand: true, x: 0, y: 0, vx: 0, vy: 0, trust: 1, closing: 0 });
  m.scrubTo(600);
  return m;
}

/** Frames of a 60 Hz display until `read()` has covered `share` of the way from where it was to `to`. */
function framesTo(m: WorkbenchMotion, read: () => number, to: number, share: number, limit = 240): number {
  const from = read();
  for (let f = 1; f <= limit; f++) {
    m.advance(FRAME);
    if (Math.abs(read() - from) >= Math.abs(to - from) * share) return f;
  }
  return Number.POSITIVE_INFINITY;
}

describe('the response table: milliseconds from a change in the hand to a change on the screen, at 60 frames a second', () => {
  /** [10 %, 50 %, 90 %] in ms, counted in whole display frames from the frame the measurement arrived in. */
  function response(set: (m: WorkbenchMotion) => void, read: (m: WorkbenchMotion) => number, to: number, prepare: (m: WorkbenchMotion) => void = () => undefined): [number, number, number] {
    const out: number[] = [];
    for (const share of [0.1, 0.5, 0.9]) {
      const m = withHand();
      prepare(m);
      set(m);
      out.push(Math.round(framesTo(m, () => read(m), to, share) * FRAME));
    }
    return out as [number, number, number];
  }

  const table: Record<string, [number, number, number]> = {};

  it('measures every behaviour, and each is inside its bound', () => {
    // The reticle's head: the ray jumps a tenth of the canvas.
    table['reticle follows'] = response((m) => { m.input.x = 0.1; }, (m) => m.shown[M.HX]!, 0.1);
    // Its tail (the lean): the same jump, read at the tail.
    table['reticle leans and settles'] = response((m) => { m.input.x = 0.1; }, (m) => m.shown[M.TX]!, 0.1);
    // The radius: the fingers close halfway.
    table['reticle tightens (tap anticipated)'] = response((m) => { m.input.closing = 0.5; }, (m) => m.shown[M.R]!, 1 - WB_FEEL.tighten * 0.5);
    // The cell under the ray.
    table['cell swells'] = response((m) => { Object.assign(m.input, { cellOn: true, cellLat: 15, cellLon: 30 }); }, (m) => m.shown[M.CELLS + 2]!, 1);
    // The pull toward a pin, the hand at rest.
    table['pull toward a pin'] = response((m) => { m.input.pinOn = true; }, (m) => m.shown[M.PULL]!, 1);
    // The ripple: the ring is 5 degrees out (it starts at 2.5), read as age.
    table['tap ripple (ring 5 degrees out)'] = response((m) => { m.tap(0, 0, 1, 1); }, (m) => Math.max(0, m.shown[M.RIPPLES + 3]!), (2.5 / WB_FEEL.rippleDegPerS) * 1000 / 0.9);
    // The grip: two fingers have taken hold.
    table['grip takes hold'] = response((m) => { m.input.hold = 1; }, (m) => m.shown[M.GRIP]!, 1);
    // The tension: the drag reaches one canvas half-width a second.
    table['tension along the drag'] = response((m) => { m.input.vx = 1; }, (m) => m.shown[M.TENX]!, WB_FEEL.tensionS, (m) => { m.input.dragging = true; m.input.hold = 1; m.advance(400); });
    // The hand's strokes: a finger curls.
    table['finger stroke'] = response((m) => { m.input.fingers[0] = 0; }, (m) => m.shown[M.F]!, 0);
    // The trust: the tracking's confidence halves.
    table['dims when unsure'] = response((m) => { m.input.trust = 0.5; }, (m) => m.shown[M.TRUST]!, 0.5);
    // The fist's ring IS the dwell: it is at the dwell's value the frame the dwell is measured.
    table['fist ring'] = response((m) => { m.input.dwell = 0.6; }, (m) => m.shown[M.DWELL]!, 0.6);

    const lines = Object.entries(table).map(([name, [a, b, c]]) => `  ${name.padEnd(36)} ${String(a).padStart(4)} ms to 10 %   ${String(b).padStart(4)} ms to 50 %   ${String(c).padStart(4)} ms to 90 %`);
    console.log(`\nRESPONSE, engine only (add the sensor: 15 ms camera + 17 ms daemon, and the palm filter):\n${lines.join('\n')}\n`);

    // Everything begins to answer within two display frames of the measurement.
    for (const [name, [onset]] of Object.entries(table)) expect(onset, name).toBeLessThanOrEqual(2 * FRAME + 1);
    // The ray itself is the tightest: it has moved in the first frame (half the way, less a hair) and is there in the second.
    expect(table['reticle follows']![0]).toBeLessThanOrEqual(17);
    expect(table['reticle follows']![2]).toBeLessThanOrEqual(34);
    // The anticipation of a tap must arrive before the tap does (a tap closes in 80 to 150 ms).
    expect(table['reticle tightens (tap anticipated)']![1]).toBeLessThanOrEqual(34);
    expect(table['fist ring']![2]).toBeLessThanOrEqual(17);
    // Nothing takes longer than a fifth of a second to be nearly there.
    for (const [name, [, , late]] of Object.entries(table)) expect(late, name).toBeLessThanOrEqual(200);
  });

  it('the breath stops in the SAME step a hand engages: not eased out', () => {
    const m = new WorkbenchMotion();
    Object.assign(m.input, { active: true, hand: false, waiting: true });
    m.scrubTo(3000);
    expect(m.shown[M.BREATH_AMP]!).toBeGreaterThan(0.95);
    expect(Math.abs(m.breath)).toBeGreaterThan(0);
    m.input.hand = true;
    m.step();
    m.blend(1);
    expect(m.shown[M.BREATH_AMP]).toBe(0);
    expect(m.breath).toBe(0);
  });
});

describe('the reticle: head, tail, radius', () => {
  it('carries the measured velocity forward for the age of the sample, and no further than 25 ms', () => {
    const m = withHand();
    // The ray is moving at one half-width a second; the newest sample is 10 ms old.
    Object.assign(m.input, { x: 0.2, vx: 1 });
    m.measured(10);
    m.step();
    // The head is pulled toward where the hand is NOW, ahead of the sample; and the lead grows with the sample's age.
    m.scrubTo(m.time + 200);
    // No new sample for 200 ms: the lead stopped growing at 25 ms.
    expect(m.shown[M.HX]!).toBeCloseTo(0.2 + 1 * 0.025, 3);
    // The mouse's ray is not predicted: it is where the pointer is.
    const mouse = withHand();
    Object.assign(mouse.input, { hand: false, x: 0.2, vx: 1 });
    mouse.measured(10);
    mouse.scrubTo(mouse.time + 200);
    expect(mouse.shown[M.HX]!).toBeCloseTo(0.2, 4);
  });

  it('a steadily moving hand: the head keeps up, and the tail trails by the speed times 2 zeta over omega', () => {
    const m = withHand();
    let x = 0;
    for (let i = 0; i < 120; i++) {
      x += 0.5 * (FRAME / 1000);
      Object.assign(m.input, { x, vx: 0.5 });
      m.measured();
      m.advance(FRAME);
    }
    // The head: within a hundredth of the canvas of the newest sample (the spring's lag, less the prediction).
    expect(Math.abs(m.shown[M.HX]! - x)).toBeLessThan(0.01);
    const lag = m.shown[M.HX]! - m.shown[M.TX]!;
    expect(lag).toBeCloseTo((0.5 * 2 * WB_FEEL.tailZeta) / WB_FEEL.tailOmega, 2);
    // That lag IS the lean and the stretch: 33 ms of the hand's velocity.
    expect(((2 * WB_FEEL.tailZeta) / WB_FEEL.tailOmega) * 1000).toBeCloseTo(33, 0);
  });

  it('when the hand stops the tail runs on past the head a little, comes back, and stops EXACTLY on it', () => {
    const m = withHand();
    let x = 0;
    for (let i = 0; i < 60; i++) { x += 0.8 * (FRAME / 1000); Object.assign(m.input, { x, vx: 0.8 }); m.measured(); m.advance(FRAME); }
    Object.assign(m.input, { vx: 0 });
    m.measured();
    let past = 0;
    for (let i = 0; i < 120; i++) { m.advance(FRAME); past = Math.max(past, m.shown[M.TX]! - m.shown[M.HX]!); }
    expect(past).toBeGreaterThan(0.0005);
    expect(past).toBeLessThan(0.01);
    expect(m.shown[M.TX]).toBe(m.shown[M.HX]);
    expect(m.shown[M.HX]).toBe(x);
    expect(m.shown[M.TVX]).toBe(0);
  });

  it('a ray that appears is there: it does not fly in from where the last one was', () => {
    const m = withHand();
    m.input.x = -0.8;
    m.scrubTo(m.time + 300);
    m.input.active = false;
    m.scrubTo(m.time + 500);
    expect(m.shown[M.ALIVE]).toBe(0);
    Object.assign(m.input, { active: true, x: 0.6, y: 0.4 });
    m.advance(FRAME);
    expect(m.shown[M.HX]!).toBeCloseTo(0.6, 9);
    expect(m.shown[M.TY]!).toBeCloseTo(0.4, 9);
  });

  it('tightens as the fingers close and never below what `closing` asks; a tap springs it open', () => {
    const m = withHand();
    let last = 1;
    for (let k = 0; k <= 10; k++) {
      m.input.closing = k / 10;
      m.scrubTo(m.time + 300);
      const r = m.shown[M.R]!;
      expect(r).toBeLessThanOrEqual(last);
      expect(r).toBeCloseTo(1 - WB_FEEL.tighten * (k / 10), 3);
      last = r;
    }
    // The tap lands, the fingers open: the radius is thrown outward and passes 1 on its way to rest.
    m.input.closing = 0;
    m.tap(0, 0, 1, 1);
    let peak = 0;
    for (let i = 0; i < 60; i++) { m.advance(FRAME); peak = Math.max(peak, m.shown[M.R]!); }
    expect(peak).toBeGreaterThan(1.03);
    expect(m.shown[M.R]).toBe(1);
  });
});

describe('the fields: cells, the pull, ripples', () => {
  it('the cell under the ray swells past full and settles; the one it left relaxes to nothing and is given back', () => {
    const m = withHand();
    Object.assign(m.input, { cellOn: true, cellLat: 15, cellLon: 30 });
    let peak = 0;
    for (let i = 0; i < 60; i++) { m.advance(FRAME); peak = Math.max(peak, m.shown[M.CELLS + 2]!); }
    expect(peak).toBeGreaterThan(1.05);
    expect(peak).toBeLessThan(1.3);
    expect(m.shown[M.CELLS + 2]).toBe(1);
    // The ray crosses into the next cell: two cells are alive for a moment, then one.
    m.input.cellLon = 45;
    m.advance(FRAME * 3);
    const alive = (): number => { let n = 0; for (let i = 0; i < MOTION_CELLS; i++) if (m.shown[M.CELLS + i * M.CELL_STRIDE + 4]! > 0.5) n++; return n; };
    expect(alive()).toBe(2);
    expect(m.shown[M.CELLS + 2]!).toBeLessThan(1);
    m.scrubTo(m.time + 900);
    expect(alive()).toBe(1);
  });

  it('a ray sweeping across many cells never holds more than its six, and never a number that is not one', () => {
    const m = withHand();
    m.input.cellOn = true;
    for (let i = 0; i < 400; i++) {
      m.input.cellLat = ((i * 7) % 12) * 15 - 90;
      m.input.cellLon = ((i * 5) % 24) * 15 - 180;
      m.advance(FRAME / 2);
      for (let k = 0; k < M.SIZE; k++) expect(Number.isFinite(m.shown[k]!)).toBe(true);
    }
    m.input.active = false;
    m.scrubTo(m.time + 2000);
    expect(m.atRest).toBe(true);
  });

  it('the pull is full on a still hand and gone on a deliberate move: it never fights one', () => {
    const m = withHand();
    m.input.pinOn = true;
    m.scrubTo(m.time + 700);
    expect(m.shown[M.PULL]).toBe(1);
    m.input.vx = WB_FEEL.pullGoneSpeed / 2;
    m.scrubTo(m.time + 400);
    expect(m.shown[M.PULL]!).toBeCloseTo(0.5, 2);
    m.input.vx = WB_FEEL.pullGoneSpeed * 1.5;
    m.scrubTo(m.time + 700);
    expect(m.shown[M.PULL]).toBe(0);
  });

  it('a tap starts a ripple at its point that runs for its life and ends; a fourth takes the oldest', () => {
    const m = withHand();
    const age = (i: number): number => m.shown[M.RIPPLES + i * M.RIPPLE_STRIDE + 3]!;
    expect([0, 1, 2].map(age)).toEqual([-1, -1, -1]);
    m.tap(0, 3, 4, 0.8);
    m.blend(1);
    expect(age(0)).toBe(0);
    // The point, unit length; the strength as given.
    expect(Array.from(m.shown.subarray(M.RIPPLES, M.RIPPLES + 3))).toEqual([0, 0.6, 0.8]);
    expect(m.shown[M.RIPPLES + 4]).toBe(0.8);
    m.scrubTo(m.time + 300);
    expect(age(0)).toBeCloseTo(300, 6);
    m.tap(1, 0, 0, 1);
    m.scrubTo(m.time + 100);
    m.tap(0, 1, 0, 1);
    m.scrubTo(m.time + 100);
    expect([0, 1, 2].map((i) => Math.round(age(i)))).toEqual([500, 200, 100]);
    m.tap(0, 0, -1, 1);
    m.blend(1);
    expect(age(0)).toBe(0);
    expect(MOTION_RIPPLES).toBe(3);
    m.scrubTo(m.time + WB_FEEL.rippleMs + 20);
    expect([0, 1, 2].map(age)).toEqual([-1, -1, -1]);
  });
});

describe('the grab: grip, tension, and the release', () => {
  it('the grip follows the hold, and let go it springs open PAST rest and comes back to exactly rest', () => {
    const m = withHand();
    m.input.hold = 0.5;
    m.scrubTo(m.time + 400);
    expect(m.shown[M.GRIP]!).toBeCloseTo(0.5, 3);
    Object.assign(m.input, { hold: 1, dragging: true });
    m.scrubTo(m.time + 400);
    expect(m.shown[M.GRIP]).toBe(1);
    Object.assign(m.input, { hold: 0, dragging: false });
    let least = 1;
    for (let i = 0; i < 120; i++) { m.advance(FRAME); least = Math.min(least, m.shown[M.GRIP]!); }
    expect(least).toBeLessThan(-0.15);
    expect(m.shown[M.GRIP]).toBe(0);
  });

  it('the tension is as long as the drag is fast, along it, and capped; it is nothing when the drag is still', () => {
    const m = withHand();
    Object.assign(m.input, { hold: 1, dragging: true, vx: 0.6, vy: -0.8 });
    m.scrubTo(m.time + 400);
    expect(m.shown[M.TENX]!).toBeCloseTo(0.6 * WB_FEEL.tensionS, 3);
    expect(m.shown[M.TENY]!).toBeCloseTo(-0.8 * WB_FEEL.tensionS, 3);
    Object.assign(m.input, { vx: 30, vy: 40 });
    m.scrubTo(m.time + 400);
    expect(Math.hypot(m.shown[M.TENX]!, m.shown[M.TENY]!)).toBeCloseTo(WB_FEEL.tensionMax, 3);
    Object.assign(m.input, { vx: 0, vy: 0 });
    m.scrubTo(m.time + 600);
    expect(m.shown[M.TENX]).toBe(0);
    // No drag, no tension, whatever the ray's speed.
    Object.assign(m.input, { dragging: false, hold: 0, vx: 2 });
    m.scrubTo(m.time + 300);
    expect(m.shown[M.TENX]).toBe(0);
  });

  it('released while moving, the kick goes the way the hand was going, swings back past zero, and dies away', () => {
    const m = withHand();
    m.released(1.5, 0);
    m.blend(1);
    expect(m.shown[M.KX]!).toBeCloseTo(1.5 * WB_FEEL.kickS, 6);
    let least = 1, crossings = 0, last = 1;
    for (let i = 0; i < 240; i++) {
      m.advance(FRAME);
      const k = m.shown[M.KX]!;
      least = Math.min(least, k);
      if (Math.sign(k) !== Math.sign(last) && k !== 0) crossings++;
      if (k !== 0) last = k;
    }
    expect(least).toBeLessThan(-0.01);
    expect(crossings).toBeGreaterThanOrEqual(2);
    expect(m.shown[M.KX]).toBe(0);
    // A hand flung absurdly fast kicks no further than the cap.
    m.released(100, 0);
    m.blend(1);
    expect(m.shown[M.KX]!).toBeCloseTo(WB_FEEL.kickMax, 6);
  });
});

describe('the hand, the dwell, the breath', () => {
  it('the strokes follow each finger, the trust follows the tracking, and both rest when no hand is shown', () => {
    const m = withHand();
    m.input.fingers.set([1, 1, 0.05, 0.05, 0.3]);
    m.input.trust = 0.4;
    m.scrubTo(m.time + 500);
    expect(Array.from(m.shown.subarray(M.F, M.F + 5)).map((v) => Math.round(v * 100) / 100)).toEqual([1, 1, 0.05, 0.05, 0.3]);
    expect(m.shown[M.TRUST]!).toBeCloseTo(0.4, 4);
    expect(m.shown[M.HAND]).toBe(1);
    m.input.hand = false;
    m.scrubTo(m.time + 500);
    expect(m.shown[M.HAND]).toBe(0);
    expect(m.shown[M.TRUST]).toBe(1);
    // A hand that is only seen is shown where it is, and never together with the engaged mark.
    Object.assign(m.input, { seen: true, seenX: 0.4, seenY: -0.2 });
    m.scrubTo(m.time + 500);
    expect(m.shown[M.SEEN]).toBe(1);
    expect(m.shown[M.SX]!).toBeCloseTo(0.4, 6);
    m.input.hand = true;
    m.scrubTo(m.time + 500);
    expect(m.shown[M.SEEN]).toBe(0);
  });

  it('the ring is the dwell while it fills, unwinds when the fist is let go, and flashes when it fires', () => {
    const m = withHand();
    for (const d of [0.1, 0.35, 0.8, 1]) {
      m.input.dwell = d;
      m.advance(FRAME);
      expect(m.shown[M.DWELL]).toBe(d);
    }
    m.fired();
    m.blend(1);
    expect(m.shown[M.FLASH]).toBe(1);
    m.scrubTo(m.time + WB_FEEL.flashTauMs);
    expect(m.shown[M.FLASH]!).toBeCloseTo(Math.exp(-1), 1);
    m.input.dwell = 0;
    m.advance(FRAME * 2);
    expect(m.shown[M.DWELL]!).toBeLessThan(1);
    expect(m.shown[M.DWELL]!).toBeGreaterThan(0);
    m.scrubTo(m.time + 1500);
    expect(m.shown[M.DWELL]).toBe(0);
    expect(m.shown[M.FLASH]).toBe(0);
  });

  it('breathes only while waiting for a hand: one breath every 4.2 s, eased in, and never with a hand engaged', () => {
    const m = new WorkbenchMotion();
    Object.assign(m.input, { active: true, hand: false, waiting: false });
    m.scrubTo(2000);
    expect(m.breath).toBe(0);
    m.input.waiting = true;
    m.scrubTo(2000 + WB_FEEL.breathMs / 4);
    // A quarter of a period in: near the top of the breath, the amplitude most of the way in.
    expect(m.breath).toBeGreaterThan(0.8);
    let top = 0, bottom = 0;
    for (let i = 0; i < 600; i++) { m.advance(FRAME); top = Math.max(top, m.breath); bottom = Math.min(bottom, m.breath); }
    expect(top).toBeGreaterThan(0.98);
    expect(bottom).toBeLessThan(-0.98);
    Object.assign(m.input, { hand: true });
    for (let i = 0; i < 300; i++) { m.advance(FRAME); expect(m.breath).toBe(0); }
  });
});

describe('engine rules', () => {
  /** A busy second and a half: a hand arrives, moves, closes, taps, grabs, drags, lets go, makes a fist. */
  function busy(m: WorkbenchMotion, ms: number): void {
    const i = m.input;
    i.active = true;
    i.hand = ms > 100;
    i.x = Math.sin(ms / 300) * 0.5;
    i.y = Math.cos(ms / 410) * 0.3;
    i.vx = Math.cos(ms / 300) * (0.5 / 0.3);
    i.vy = -Math.sin(ms / 410) * (0.3 / 0.41);
    m.measured();
    i.closing = ms > 300 && ms < 450 ? (ms - 300) / 150 : 0;
    i.hold = ms > 600 && ms < 1100 ? Math.min(1, (ms - 600) / 120) : 0;
    i.dragging = ms > 760 && ms < 1100;
    i.dwell = ms > 1200 ? Math.min(1, (ms - 1200) / 450) : 0;
    i.trust = ms > 900 ? 0.5 : 1;
    i.cellOn = true;
    i.cellLat = Math.floor(i.y * 6) * 15;
    i.cellLon = Math.floor(i.x * 6) * 15;
    i.pinOn = ms % 400 < 200;
    i.fingers[0] = 1 - i.closing;
  }

  it('the same time reaches the same state at 30, 60 and 144 frames a second', () => {
    const at = (fps: number): Float64Array => {
      const m = new WorkbenchMotion();
      const dt = 1000 / fps;
      // Inputs change only on whole 100 ms marks, so each rate hands the engine the same inputs for the same steps.
      let fed = -1;
      const feed = (): void => { const mark = Math.floor(m.time / 100 + 1e-9); if (mark !== fed) { fed = mark; busy(m, mark * 100); if (mark === 5) m.tap(0, 0, 1, 0.9); if (mark === 11) m.released(1, 0.5); } };
      feed();
      while (m.time < 1500 - 1e-6) { m.advance(Math.min(dt, WB_STEP_MS)); feed(); }
      m.blend(0);
      return Float64Array.from(m.shown);
    };
    const a = at(60);
    for (const fps of [30, 144]) {
      const b = at(fps);
      for (let k = 0; k < M.SIZE; k++) expect(Math.abs(a[k]! - b[k]!), `offset ${k} at ${fps}`).toBeLessThan(1e-6);
    }
  });

  it('pauses, scrubs forward to an exact time, and goes back to a saved state', () => {
    const m = withHand();
    m.input.x = 0.3;
    m.pause();
    const before = Float64Array.from(m.shown);
    expect(m.advance(500)).toBe(0);
    expect(Array.from(m.shown)).toEqual(Array.from(before));
    m.resume();
    const saved = m.save();
    m.scrubTo(m.time + 100);
    const at100 = m.shown[M.HX]!;
    expect(at100).toBeGreaterThan(0.29);
    m.scrubTo(m.time + 400);
    m.load(saved);
    expect(Array.from(m.shown)).toEqual(Array.from(before));
    m.scrubTo(m.time + 100);
    expect(m.shown[M.HX]).toBe(at100);
    expect(() => m.scrubTo(m.time - 50)).toThrow(/SCRUBS FORWARD/);
    // Whole steps only: time is a multiple of the step.
    expect(m.time / WB_STEP_MS).toBeCloseTo(Math.round(m.time / WB_STEP_MS), 6);
    // Quarter speed: a quarter of the steps.
    const slow = withHand();
    slow.rate = 0.25;
    const t0 = slow.time;
    for (let i = 0; i < 48; i++) slow.advance(FRAME);
    expect(Math.abs(slow.time - t0 - 200)).toBeLessThanOrEqual(WB_STEP_MS);
  });

  it('run() is the simulation driving it: so many steps, and the blend the simulation says', () => {
    const a = withHand();
    const b = withHand();
    a.input.x = 0.2; b.input.x = 0.2;
    a.advance(WB_STEP_MS * 2.5);
    b.run(2, 0.5);
    for (let k = 0; k < M.SIZE; k++) expect(b.shown[k]!).toBeCloseTo(a.shown[k]!, 9);
    expect(b.steps).toBe(a.steps);
  });

  it('rest is exact: with the hand gone everything returns to precisely nothing', () => {
    const m = new WorkbenchMotion();
    expect(m.atRest).toBe(true);
    for (let ms = 0; ms < 1500; ms += FRAME) { busy(m, ms); m.advance(FRAME); }
    m.tap(0, 0, 1, 1);
    m.released(2, 1);
    m.fired();
    expect(m.atRest).toBe(false);
    Object.assign(m.input, { active: false, hand: false, seen: false, waiting: false, cellOn: false, pinOn: false, hold: 0, dragging: false, dwell: 0, closing: 0 });
    m.scrubTo(m.time + 4000);
    expect(m.atRest).toBe(true);
    for (const k of [M.ALIVE, M.HAND, M.SEEN, M.GRIP, M.TENX, M.TENY, M.KX, M.KY, M.DWELL, M.FLASH, M.PULL, M.HOVER, M.BREATH_AMP]) expect(m.shown[k], `offset ${k}`).toBe(0);
    expect(m.shown[M.R]).toBe(1);
    m.reset();
    expect(m.time).toBe(0);
    expect(m.steps).toBe(0);
  });

  it('reduced motion: nothing overshoots, nothing breathes, nothing kicks; state is still shown', () => {
    const m = withHand();
    m.setReducedMotion(true);
    Object.assign(m.input, { x: 0.5, vx: 2, waiting: true, hand: false, cellOn: true, cellLat: 0, cellLon: 0 });
    m.measured(20);
    let past = 0, cell = 0;
    for (let i = 0; i < 120; i++) {
      m.advance(FRAME);
      past = Math.max(past, m.shown[M.TX]! - 0.5, m.shown[M.HX]! - 0.5);
      cell = Math.max(cell, m.shown[M.CELLS + 2]!);
      expect(m.breath).toBe(0);
    }
    expect(past).toBeLessThanOrEqual(1e-9);
    expect(cell).toBeLessThanOrEqual(1);
    expect(m.shown[M.CELLS + 2]).toBe(1);
    m.released(2, 0);
    expect(m.shown[M.KX]).toBe(0);
    // The fist's ring and the grip are state, not decoration: they are still there.
    Object.assign(m.input, { hand: true, dwell: 0.5, hold: 1 });
    m.scrubTo(m.time + 700);
    expect(m.shown[M.DWELL]).toBe(0.5);
    expect(m.shown[M.GRIP]).toBe(1);
  });

  it('allocates nothing in the frame loop: not one boxed number in 60,000 frames, batch after batch', () => {
    const m = new WorkbenchMotion();
    const inp = m.input;
    const moved = heapMoved(60_000, (i) => {
      // Every input, changing every frame, written here in the loop: a fraction handed to a helper would
      // itself be a boxed number, and this measure is fine enough to see the test's own.
      inp.active = true; inp.hand = i % 1000 > 100;
      inp.x = Math.sin(i / 50) * 0.5; inp.y = Math.cos(i / 70) * 0.3; inp.vx = Math.cos(i / 50); inp.vy = -Math.sin(i / 70) * 0.5;
      inp.closing = (i % 60) / 60; inp.hold = (i % 120) / 120; inp.dragging = i % 200 > 100; inp.dwell = (i % 90) / 90; inp.trust = i % 300 > 150 ? 0.5 : 1;
      inp.cellOn = true; inp.cellLat = ((i >> 6) % 6) * 15; inp.cellLon = ((i >> 7) % 12) * 15; inp.pinOn = i % 400 < 200;
      inp.seen = i % 1000 <= 100; inp.seenX = 0.2; inp.waiting = i % 2000 > 1500; inp.fingers[0] = 1 - inp.closing;
      m.measured();
      if (i % 90 === 0) m.tap(0, 0, 1, 1);
      if (i % 130 === 0) m.released(1, 1);
      m.advance(FRAME);
    });
    // One 16-byte number a frame would be a megabyte a batch.
    expect(moved).toBeLessThan(64 * 1024);
  });

  it('the measure can see an allocation: one boxed number a frame fails it', () => {
    const box: (number | null)[] = [null];
    const pick = (i: number): number | null => (i % 97 === 0 ? null : i * 0.37);
    const moved = heapMoved(60_000, (i) => { box[0] = pick(i); });
    expect(moved).toBeGreaterThan(256 * 1024);
  });

  it('a frame of it costs microseconds: far inside the simulation line of the budget (0.5 ms)', () => {
    const m = new WorkbenchMotion();
    for (let i = 0; i < 5000; i++) { busy(m, (i * FRAME) % 1500); m.advance(FRAME); }
    const times: number[] = [];
    for (let k = 0; k < 40; k++) {
      const a = performance.now();
      for (let i = 0; i < 1000; i++) { busy(m, (i * FRAME) % 1500); m.advance(FRAME); }
      times.push((performance.now() - a) / 1000);
    }
    times.sort((x, y) => x - y);
    const p50 = times[20]!, p95 = times[37]!;
    console.log(`\nMOTION ENGINE, one frame (two steps and the blend, every behaviour busy): ${(p50 * 1000).toFixed(2)} us p50, ${(p95 * 1000).toFixed(2)} us p95\n`);
    expect(p95).toBeLessThan(0.05);
  });
});

describe("in the window: the engine on the simulation's clock, and its drawing", () => {
  const Q = [0, 0, 0, 1];
  const ITEMS: HoloItem[] = Array.from({ length: 24 }, (_, i) => ({
    id: `c:/dev/p/f${i}.ts`, path: `C:/dev/p/f${i}.ts`, name: `f${i}.ts`, kind: 'code', lat: Math.sin(i * 1.7) * 62, lon: ((i * 47.3) % 360) - 180, priority: 1, lastSeen: 0
  })) as HoloItem[];
  const open = (x: number, y: number, conf = 0.95): WorkbenchHand[] => [{
    id: 1, side: 'right', palm: [x, y, 0], normal: [0, 0, -1], conf,
    reading: { pose: 'open', confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.05, little: 0.05 }, pointing: null }
  }];

  /** Inside the globe, a camera said to be live, and a clock of its own handed to every call. */
  function inside(): { wb: WorkbenchController; frame: (hands?: WorkbenchHand[] | null) => void; now: () => number } {
    const wb = new WorkbenchController();
    wb.setCanvas(1920, 1080);
    wb.setHandsSource('live');
    let now = 10_000;
    let seq = 0;
    const frame = (hands: WorkbenchHand[] | null = null): void => {
      now += FRAME;
      if (hands) wb.hand({ t: now, seq: seq++, frame: 'desk', presence: hands.length > 0, hands, pipelineMs: 2 }, now);
      wb.step(FRAME, 16 / 9, now);
      wb.resolve(Q, ITEMS);
    };
    wb.step(FRAME, 16 / 9, now);
    expect(wb.enter(0)).toEqual({ ok: true });
    for (let i = 0; i < 200; i++) frame();
    return { wb, frame, now: () => now };
  }

  it('is stepped by the simulation: exactly as many steps, and it stops when the simulation is paused', () => {
    const { wb, frame } = inside();
    expect(wb.motion.steps).toBeGreaterThan(300);
    const lag = wb.sim.steps - wb.motion.steps;
    for (let i = 0; i < 90; i++) frame(open(0.05, 0));
    // In step with the simulation from the moment it went in: the difference never changes.
    expect(wb.sim.steps - wb.motion.steps).toBe(lag);
    wb.sim.pause();
    const steps = wb.motion.steps;
    const shown = Float64Array.from(wb.motion.shown);
    for (let i = 0; i < 30; i++) frame(open(0.12, 0.05));
    expect(wb.motion.steps).toBe(steps);
    expect(Array.from(wb.motion.shown)).toEqual(Array.from(shown));
    wb.sim.resume();
    for (let i = 0; i < 30; i++) frame(open(0.12, 0.05));
    expect(wb.motion.steps).toBeGreaterThan(steps);
    // Scrubbed directly (a test, the probe): the engine catches up by the steps it missed, no more.
    const before = wb.sim.steps - wb.motion.steps;
    wb.sim.scrubTo(wb.sim.time + 200);
    frame(open(0.12, 0.05));
    expect(wb.sim.steps - wb.motion.steps).toBe(before);
  });

  it('each state of the hands is the one the page reads, and each draws something different', () => {
    const marksOf = (source: 'off' | 'starting' | 'fault' | 'live', feed: 'none' | 'empty' | 'relaxed' | 'open' | 'unsure'): { state: string; marks: number } => {
      // What was drawn, as one number: every mark's place and weight, to a thousandth.
      const drawn = (wb: WorkbenchController): number => { let h = 7; for (let i = 0; i < wb.marks.n; i++) h = (Math.imul(h, 31) + Math.round(wb.marks.data[i]! * 1000)) | 0; return h; };
      const wb = new WorkbenchController();
      wb.setCanvas(1920, 1080);
      wb.setHandsSource(source);
      let now = 5000;
      let seq = 0;
      wb.step(FRAME, 16 / 9, now);
      wb.enter(0);
      for (let i = 0; i < 320; i++) {
        now += FRAME;
        if (feed !== 'none') {
          const hands = feed === 'empty' ? [] : feed === 'relaxed' ? [{ ...open(0.1, 0.05)[0]!, reading: { ...open(0, 0)[0]!.reading, pose: 'relaxed' as const } }] : open(0.1, 0.05, feed === 'unsure' ? 0.49 : 0.95);
          wb.hand({ t: now, seq: seq++, frame: 'desk', presence: hands.length > 0, hands, pipelineMs: 2 }, now);
        }
        wb.step(FRAME, 16 / 9, now);
        wb.resolve(Q, ITEMS);
      }
      return { state: wb.readout().hands.state, marks: drawn(wb) };
    };
    const seen = [
      marksOf('off', 'none'), marksOf('starting', 'none'), marksOf('fault', 'none'), marksOf('live', 'none'),
      marksOf('live', 'empty'), marksOf('live', 'relaxed'), marksOf('live', 'open'), marksOf('live', 'unsure')
    ];
    expect(seen.map((s) => s.state)).toEqual(['switch-off', 'starting', 'camera-off', 'no-feed', 'no-hand', 'seen', 'engaged', 'unsure']);
    // Eight states, eight different drawings.
    expect(new Set(seen.map((s) => s.marks)).size).toBe(8);
  });

  it('a hand whose samples stop is let go of within 300 ms, and the globe says NO HAND DATA, not NO HAND', () => {
    const { wb, frame } = inside();
    for (let i = 0; i < 40; i++) frame(open(0.05, 0));
    expect(wb.readout().hands).toMatchObject({ state: 'engaged', phase: 'pointing' });
    expect(wb.sim.pointing).toBe(true);
    for (let i = 0; i < 40; i++) frame();
    expect(wb.sim.pointing).toBe(false);
    expect(wb.readout().hands).toMatchObject({ state: 'no-feed', phase: 'idle' });
  });

  it('the engine AND its drawing allocate nothing: every behaviour on, 293 strokes a frame, 20,000 frames a batch', () => {
    const m = new WorkbenchMotion();
    const layer = new PresenceLayer();
    const marks = new MarkWriter();
    const pose = cameraPose(1, 1, 16 / 9, createPose());
    const f = createPresenceFrame(pose);
    f.n[PF.SHOW] = 1; f.n[PF.HOVER_LAT] = 10; f.n[PF.HOVER_LON] = 20;
    f.hit = true; f.hover = true; f.state = 'engaged'; f.side = 'right';
    Object.assign(m.input, { active: true, hand: true, cellOn: true, pinOn: true, dragging: true, hold: 1, dwell: 0.6, trust: 0.6 });
    const moved = heapMoved(20_000, (i) => {
      m.input.x = Math.sin(i / 50) * 0.5;
      m.input.vx = Math.cos(i / 50);
      m.input.cellLat = ((i >> 6) % 6) * 15;
      f.n[PF.LAT] = m.input.cellLat + 5; f.n[PF.LON] = 3;
      m.measured();
      if (i % 40 === 0) m.tap(0, 0, 1, 1);
      m.advance(FRAME);
      marks.reset();
      layer.write(marks, m, f);
    });
    expect(layer.segments).toBeGreaterThan(200);
    // One boxed number a STROKE would be 90 MB a batch; one a frame, 320 KB.
    expect(moved).toBeLessThan(64 * 1024);
  });

  it("a mark's place on the wall is the camera's own `sphereHit`, undone by the globe's turn: point for point", () => {
    const layer = new PresenceLayer();
    const out = new Float64Array(3);
    const world = new Float64Array(3);
    const ll = new Float64Array(2);
    const want = new Float64Array(3);
    // Outside, on the way in, and inside at three sizes; turned every which way; across and past the canvas.
    for (const [enter, radius, aspect] of [[0, 1, 1], [0.3, 1, 16 / 9], [0.7, 1.4, 16 / 9], [1, 1, 16 / 9], [1, 0.72, 9 / 16], [1, 2.5, 1.5]] as const) {
      const pose = cameraPose(enter, radius, aspect, createPose());
      for (const q of [[0, 0, 0, 1], [0.3, 0.1, -0.2, 0.927], [0, 0.7071, 0, 0.7071], [-0.5, 0.5, 0.5, 0.5]] as const) {
        const l = Math.hypot(...q);
        const quat = q.map((v) => v / l);
        for (const [nx, ny] of [[0, 0], [0.4, -0.3], [-0.9, 0.85], [1, 1], [0.999, -0.999], [1.6, 0.2]] as const) {
          layer.dropAt(pose, quat, nx, ny, out);
          sphereHit(pose, nx, ny, world);
          worldToLatLon(quat, 0, pose.mirror, world[0]!, world[1]!, world[2]!, ll);
          latLonInto(ll[0]!, ll[1]!, want);
          for (let k = 0; k < 3; k++) expect(out[k]!).toBeCloseTo(want[k]!, 9);
        }
      }
    }
  });

  it('a frame of it, drawing and all, costs tens of microseconds', () => {
    const { wb, frame, now } = inside();
    for (let i = 0; i < 60; i++) frame(open(0.05 + i * 0.001, 0.02));
    const at = now();
    for (let i = 0; i < 3000; i++) { wb.step(FRAME, 16 / 9, at); wb.resolve(Q, ITEMS); }
    const times: number[] = [];
    for (let k = 0; k < 40; k++) {
      const a = performance.now();
      for (let i = 0; i < 500; i++) { wb.step(FRAME, 16 / 9, at); wb.resolve(Q, ITEMS); }
      times.push((performance.now() - a) / 500);
    }
    times.sort((x, y) => x - y);
    console.log(`\nCONTROLLER, one frame with a hand engaged (simulation, engine, pick over 24 pins, ${wb.presence.segments} presence segments written): ${(times[20]! * 1000).toFixed(1)} us p50, ${(times[37]! * 1000).toFixed(1)} us p95\n`);
    // The simulation's line of the budget is 0.5 ms; the marks are written in the light pass, whose line is 4 ms.
    expect(times[37]!).toBeLessThan(0.5);
    expect(new PresenceLayer().segments).toBe(0);
  });
});

describe('the honest states', () => {
  it('is always exactly one of eight, decided from what is arriving first and what main says second', () => {
    const fresh = { feedAgeMs: 20 };
    expect(presenceState({ source: 'off', feedAgeMs: null, hands: 'none', unsure: false })).toBe('switch-off');
    expect(presenceState({ source: 'unknown', feedAgeMs: null, hands: 'none', unsure: false })).toBe('switch-off');
    expect(presenceState({ source: 'starting', feedAgeMs: null, hands: 'none', unsure: false })).toBe('starting');
    expect(presenceState({ source: 'fault', feedAgeMs: null, hands: 'none', unsure: false })).toBe('camera-off');
    // Main says live, and nothing has arrived for longer than a frame could explain.
    expect(presenceState({ source: 'live', feedAgeMs: 900, hands: 'engaged', unsure: false })).toBe('no-feed');
    expect(presenceState({ source: 'live', ...fresh, hands: 'none', unsure: false })).toBe('no-hand');
    expect(presenceState({ source: 'live', ...fresh, hands: 'seen', unsure: false })).toBe('seen');
    expect(presenceState({ source: 'live', ...fresh, hands: 'engaged', unsure: false })).toBe('engaged');
    expect(presenceState({ source: 'live', ...fresh, hands: 'engaged', unsure: true })).toBe('unsure');
    expect(presenceState({ source: 'live', ...fresh, hands: 'seen', unsure: true })).toBe('unsure');
    // Frames that ARE arriving are believed over a status that has not caught up.
    expect(presenceState({ source: 'off', ...fresh, hands: 'engaged', unsure: false })).toBe('engaged');
    // A switch that went off: the feed goes stale, and it says so within half a second.
    expect(presenceState({ source: 'off', feedAgeMs: 600, hands: 'engaged', unsure: false })).toBe('switch-off');
  });

  it('each has one line of words, all different, each saying what is so', () => {
    const words = PRESENCE_STATES.map((s) => PRESENCE_WORDS[s]);
    expect(new Set(words).size).toBe(PRESENCE_STATES.length);
    for (const w of words) { expect(w).toBe(w.toUpperCase()); expect(w.length).toBeLessThan(80); }
    expect(PRESENCE_WORDS['switch-off']).toMatch(/SWITCH IS OFF/);
    expect(PRESENCE_WORDS['camera-off']).toMatch(/NO CAMERA/);
    expect(PRESENCE_WORDS['no-hand']).toMatch(/NO HAND/);
    expect(PRESENCE_WORDS.seen).toMatch(/NOT ENGAGED/);
    expect(PRESENCE_WORDS.unsure).toMatch(/UNSURE/);
  });
});
