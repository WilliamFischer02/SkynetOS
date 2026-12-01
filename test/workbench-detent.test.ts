import { getHeapStatistics } from 'node:v8';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../packages/shared/hand-synth.js';
import type { HoloItem } from '../packages/shared/holo-scene.js';
import { cameraPose, createPose } from '../packages/shared/workbench-camera.js';
import { WB_CONTROL, createPick, pickAt, pickRay, type PickIndex, type Pickable } from '../packages/shared/workbench-control.js';
import { DETENT_MERIDIAN, DETENT_PARALLEL, SnapIndex, TurnDetents, WB_DETENT, WB_SNAP, type SnapSource } from '../packages/shared/workbench-detent.js';
import type { WorkbenchHand, WorkbenchHands } from '../packages/shared/workbench-hands.js';
import { M, WB_FEEL, WorkbenchMotion, senseHand } from '../packages/shared/workbench-motion.js';
import { WorkbenchController } from '../src/renderer/hologram/workbench.js';

/**
 * Snap and detent (packages/shared/workbench-detent.ts; docs/14-WORKBENCH-IDEAS § 20).
 *
 * SNAP. Held: A TREMOR DOES NOT FLIP IT (the ray resting between two pins, and on the rim of one);
 * a deliberate move does, at once; what it names is always within reach of the ray and always a pin
 * the bare pick named first; the band is this hand's own measured wander; and for the mouse, for the
 * keys, at speed and while the globe turns it is the bare pick, answer for answer.
 *
 * DETENT. Held: a grid line passing the middle of the view counts once; a globe held trembling on a
 * line does not purr; a fast spin gives one a step, never a burst; and in the engine a detent is
 * felt in the picture and counted for the wrist, for a hand's turn only.
 */

const RAD = Math.PI / 180;
const dirOf = (lat: number, lon: number, out = new Float64Array(3)): Float64Array => {
  const la = lat * RAD, lo = lon * RAD;
  out[0] = Math.cos(la) * Math.sin(lo); out[1] = Math.sin(la); out[2] = Math.cos(la) * Math.cos(lo);
  return out;
};
const arc = (a: Float64Array, b: Float64Array): number => Math.acos(Math.min(1, Math.max(-1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))) / RAD;
const pin = (id: string, lat: number, lon: number, moon?: string): Pickable => ({ id, lat, lon, ...(moon ? { moon } : {}) });

/** The bare pick, written out again here: the nearest within reach, the later of two equally near. */
function bare(items: readonly Pickable[], dir: Float64Array): number {
  let best = Math.cos(WB_CONTROL.pickDeg * RAD), at = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i]!.moon) continue;
    const d = dirOf(items[i]!.lat, items[i]!.lon);
    const dot = d[0]! * dir[0]! + d[1]! * dir[1]! + d[2]! * dir[2]!;
    if (dot >= best) { best = dot; at = i; }
  }
  return at;
}

const still = (over: Partial<SnapSource> = {}): SnapSource => ({ hand: true, dragging: false, vx: 0, vy: 0, jitter: 0.0045, ...over });
/** Two pins three degrees apart on the equator, and a third far off. */
const PAIR: Pickable[] = [pin('a', 0, 0), pin('b', 0, 3), pin('far', 40, 90)];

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

describe('snap: a tremor does not flip it', () => {
  it('THE RAY RESTING BETWEEN TWO PINS: the bare pick flips with the tremor; the snap keeps the pin it took', () => {
    const rng = mulberry32(11);
    const snap = new SnapIndex(still()).over(PAIR, null);
    const d = new Float64Array(3);
    let flipsBare = 0, flipsSnap = 0, lastBare = -2, lastSnap = -2;
    // Ten seconds at 120 looks a second: the midpoint, and a tremor of a third of a degree either way.
    for (let i = 0; i < 1200; i++) {
      const wobble = (rng() - 0.5) * 0.7 + Math.sin(i / 9) * 0.2;
      dirOf((rng() - 0.5) * 0.4, 1.5 + wobble, d);
      const b = bare(PAIR, d), s = snap.nearest(d);
      if (lastBare !== -2 && b !== lastBare) flipsBare++;
      if (lastSnap !== -2 && s !== lastSnap) flipsSnap++;
      lastBare = b; lastSnap = s;
    }
    expect(flipsBare).toBeGreaterThan(100);
    expect(flipsSnap).toBe(0);
  });

  it('THE RAY RESTING ON THE RIM OF ONE PIN\'S REACH: the bare pick flickers on and off; the snap holds it', () => {
    const rng = mulberry32(5);
    const lone = [pin('a', 0, 0)];
    const snap = new SnapIndex(still()).over(lone, null);
    const d = new Float64Array(3);
    snap.nearest(dirOf(0, 3.5, d));
    let offBare = 0, offSnap = 0;
    for (let i = 0; i < 1200; i++) {
      dirOf(0, WB_CONTROL.pickDeg + (rng() - 0.5) * 0.7, d);
      if (bare(lone, d) < 0) offBare++;
      if (snap.nearest(d) < 0) offSnap++;
    }
    expect(offBare).toBeGreaterThan(300);
    expect(offSnap).toBe(0);
    // Past its reach by more than the band, it is let go; and it is not taken again until the ray is back within reach.
    expect(snap.nearest(dirOf(0, WB_CONTROL.pickDeg + WB_SNAP.bandMaxDeg + 0.05, d))).toBe(-1);
    expect(snap.nearest(dirOf(0, WB_CONTROL.pickDeg + 0.3, d))).toBe(-1);
    expect(snap.nearest(dirOf(0, WB_CONTROL.pickDeg - 0.1, d))).toBe(0);
  });

  it('a DELIBERATE move is answered: the other pin is taken when it is nearer by the band, and given back the same way (a loop, not a line)', () => {
    const snap = new SnapIndex(still()).over(PAIR, null);
    const d = new Float64Array(3);
    snap.nearest(dirOf(0, 0, d));
    let toB = Number.NaN, toA = Number.NaN;
    for (let lon = 0; lon <= 3; lon += 0.01) if (snap.nearest(dirOf(0, lon, d)) === 1) { toB = lon; break; }
    const band = snap.band;
    for (let lon = 3; lon >= 0; lon -= 0.01) if (snap.nearest(dirOf(0, lon, d)) === 0) { toA = lon; break; }
    // b is nearer by more than the band when the ray is half a band past the midpoint; and a, half a band before it.
    expect(band).toBeGreaterThan(0.5);
    expect(toB).toBeCloseTo(1.5 + band / 2, 1);
    expect(toA).toBeCloseTo(1.5 - band / 2, 1);
    expect(toB - toA).toBeGreaterThan(0.9);
  });

  it('AT SPEED it is the bare pick, answer for answer: a sweep is never held back', () => {
    const snap = new SnapIndex(still({ vx: WB_SNAP.goneSpeed, vy: 0 })).over(PAIR, null);
    const d = new Float64Array(3);
    for (let lon = -6; lon <= 9; lon += 0.05) expect(snap.nearest(dirOf(0, lon, d)), `lon ${lon}`).toBe(bare(PAIR, d));
    // And the band fades evenly up to that speed.
    const half = new SnapIndex(still({ vx: WB_SNAP.goneSpeed / 2 })).over(PAIR, null);
    half.nearest(dirOf(0, 0, d));
    half.nearest(dirOf(0, 2, d));
    const slow = new SnapIndex(still()).over(PAIR, null);
    slow.nearest(dirOf(0, 0, d));
    slow.nearest(dirOf(0, 2, d));
    expect(half.band).toBeCloseTo(slow.band / 2, 6);
  });
});

describe('snap: what it can never do', () => {
  it('names no pin the ray is not within reach of, and no pin the bare pick did not name first: a wandering ray over a crowded wall', () => {
    const rng = mulberry32(23);
    // Two hundred pins in a patch thirty degrees across: three degrees apart and less.
    const crowd: Pickable[] = Array.from({ length: 200 }, (_, i) => pin(`p${i}`, (rng() - 0.5) * 30, (rng() - 0.5) * 30));
    const source = still();
    const snap = new SnapIndex(source).over(crowd, null);
    const d = new Float64Array(3), p = new Float64Array(3);
    const named = new Set<number>();
    let lat = 0, lon = 0, differed = 0, kept = 0;
    for (let i = 0; i < 20_000; i++) {
      // A walk with pauses: it moves, rests with a tremor, moves on.
      const resting = i % 400 > 150;
      lat += (rng() - 0.5) * (resting ? 0.25 : 1.2); lon += (rng() - 0.5) * (resting ? 0.25 : 1.2);
      lat = Math.max(-18, Math.min(18, lat)); lon = Math.max(-18, Math.min(18, lon));
      source.vx = resting ? 0 : 0.2;
      dirOf(lat, lon, d);
      const b = bare(crowd, d);
      if (b >= 0) named.add(b);
      const s = snap.nearest(d);
      if (s !== b) differed++;
      if (s >= 0) {
        kept++;
        expect(named.has(s)).toBe(true);
        expect(arc(d, dirOf(crowd[s]!.lat, crowd[s]!.lon, p))).toBeLessThanOrEqual(WB_CONTROL.pickDeg + WB_SNAP.bandMaxDeg + 1e-9);
      }
    }
    // It did something (it kept a pin the bare pick had moved off), and it was mostly naming pins.
    expect(differed).toBeGreaterThan(200);
    expect(kept).toBeGreaterThan(10_000);
  });

  it('SWITCHES OFF ENTIRELY FOR THE MOUSE AND THE KEYS: with no hand on the ray it is the bare pick, and remembers nothing', () => {
    const rng = mulberry32(3);
    const crowd: Pickable[] = Array.from({ length: 60 }, (_, i) => pin(`p${i}`, (rng() - 0.5) * 20, (rng() - 0.5) * 20, i % 11 === 0 ? 'media' : undefined));
    const source = still({ hand: false });
    const snap = new SnapIndex(source).over(crowd, null);
    const d = new Float64Array(3);
    for (let i = 0; i < 5000; i++) {
      dirOf((rng() - 0.5) * 24, (rng() - 0.5) * 24, d);
      expect(snap.nearest(d)).toBe(bare(crowd, d));
      expect(snap.held).toBe(-1);
      expect(snap.band).toBe(0);
    }
    // A hand took a pin; then the mouse has the ray: what the hand took is not kept for it.
    source.hand = true;
    snap.nearest(dirOf(crowd[1]!.lat, crowd[1]!.lon, d));
    expect(snap.held).toBe(1);
    source.hand = false;
    expect(snap.nearest(dirOf(60, 60, d))).toBe(-1);
    expect(snap.held).toBe(-1);
  });

  it('through the real `pickRay`, with a camera inside the globe: the mouse\'s pick is the same with the snap in front of it, ray for ray', () => {
    const pose = cameraPose(1, 1, 16 / 9, createPose());
    const Q = [0.1, -0.2, 0.05, 0.97].map((v, _, q) => v / Math.hypot(...q));
    const rng = mulberry32(9);
    const items: Pickable[] = Array.from({ length: 300 }, (_, i) => pin(`p${i}`, (rng() - 0.5) * 170, (rng() - 0.5) * 360));
    const snap = new SnapIndex(still({ hand: false }));
    const a = createPick(), b = createPick();
    const ray = new Float64Array(2);
    let hits = 0;
    for (let i = 0; i < 4000; i++) {
      ray[0] = rng() * 2 - 1; ray[1] = rng() * 2 - 1;
      pickRay(pose, Q, 0, items, ray, a, 15, null);
      pickRay(pose, Q, 0, items, ray, b, 15, snap.over(items, null));
      expect(b.index).toBe(a.index);
      expect(b.lat).toBe(a.lat);
      if (a.index >= 0) hits++;
    }
    expect(hits).toBeGreaterThan(200);
  });

  it('stands in front of another index and only ever asks it: for the mouse, its answer untouched', () => {
    const asked: number[] = [];
    const inner: PickIndex = { nearest: (dir) => { asked.push(dir[0]!); return 2; } };
    const source = still({ hand: false });
    const snap = new SnapIndex(source).over(PAIR, inner);
    expect(snap.nearest(dirOf(0, 0))).toBe(2);
    expect(asked).toHaveLength(1);
    // With a hand it still asks the index first, every time.
    source.hand = true;
    snap.nearest(dirOf(0, 0));
    snap.nearest(dirOf(0, 0.2));
    expect(asked).toHaveLength(3);
  });

  it('while the globe is being turned nothing is kept: pins pass under a ray that is held still', () => {
    const snap = new SnapIndex(still({ dragging: true })).over(PAIR, null);
    const d = new Float64Array(3);
    for (let lon = -5; lon <= 8; lon += 0.05) expect(snap.nearest(dirOf(0, lon, d))).toBe(bare(PAIR, d));
  });

  it('when the map changes under it, what was taken is forgotten rather than mistaken for another file', () => {
    const snap = new SnapIndex(still()).over(PAIR, null);
    const d = new Float64Array(3);
    snap.nearest(dirOf(0, 0, d));
    expect(snap.held).toBe(0);
    // Another map: index 0 is now a different file, far away. The ray is between where a and b were.
    const other = [pin('z', -50, -120), pin('b', 0, 3)];
    expect(snap.over(other, null).nearest(dirOf(0, 1.4, d))).toBe(1);
    // A shorter map than the index it held.
    snap.over(PAIR, null).nearest(dirOf(40, 90, d));
    expect(snap.held).toBe(2);
    expect(snap.over([pin('a', 0, 0)], null).nearest(dirOf(40, 90, d))).toBe(-1);
  });
});

describe('snap: the band is the hand\'s own measured steadiness', () => {
  it('five of its wanders at rest, never under half a degree nor over two', () => {
    const d = new Float64Array(3);
    const bandFor = (jitter: number): number => {
      const snap = new SnapIndex(still({ jitter })).over(PAIR, null);
      snap.nearest(dirOf(0, 0, d));
      snap.nearest(dirOf(0, 1.6, d));
      return snap.band;
    };
    expect(bandFor(0)).toBe(WB_SNAP.bandMinDeg);
    expect(bandFor(0.001)).toBe(WB_SNAP.bandMinDeg);
    expect(bandFor(0.003)).toBeCloseTo(WB_SNAP.bandJitters * 0.003 * WB_SNAP.degPerNdc, 9);
    expect(bandFor(0.05)).toBe(WB_SNAP.bandMaxDeg);
    // A steadier hand gets a narrower band, a shakier one a wider.
    expect(bandFor(0.002)).toBeLessThan(bandFor(0.004));
    // One NDC unit of the shorter side is about eighty degrees of the wall, from behind its centre.
    expect(WB_SNAP.degPerNdc).toBeGreaterThan(75);
    expect(WB_SNAP.degPerNdc).toBeLessThan(90);
    // The widest band is half a pin's own reach: what is kept is never further from the ray than a pin and a half.
    expect(WB_SNAP.bandMaxDeg).toBeLessThanOrEqual(WB_CONTROL.pickDeg / 2);
  });

  it('allocates nothing: a hundred thousand looks through sixty pins, batch after batch', () => {
    const rng = mulberry32(2);
    const crowd: Pickable[] = Array.from({ length: 60 }, (_, i) => pin(`p${i}`, (rng() - 0.5) * 20, (rng() - 0.5) * 20));
    const source = still();
    const snap = new SnapIndex(source);
    const d = new Float64Array(3);
    const moved = heapMoved(100_000, (i) => {
      d[0] = Math.sin(i / 700) * 0.15; d[1] = Math.cos(i / 900) * 0.15; d[2] = Math.sqrt(1 - d[0] * d[0] - d[1] * d[1]);
      source.vx = (i % 500) / 1000;
      snap.over(crowd, null).nearest(d);
    });
    expect(moved).toBeLessThan(64 * 1024);
  });
});

describe('snap, in the window: the real controller with the snap handed to it in place of its index', () => {
  const Q = [0, 0, 0, 1];
  const FRAME = 1000 / 60;
  const handsOf = (wb: WorkbenchController): WorkbenchHands => (wb as unknown as { hands: WorkbenchHands }).hands;
  const open = (x: number, y: number): WorkbenchHand[] => [{
    id: 1, side: 'right', palm: [x, y, 0], normal: [0, 0, -1], conf: 0.95,
    reading: { pose: 'open', confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.05, little: 0.05 }, pointing: null }
  }];

  /** Inside the globe with two files three degrees apart either side of the middle of the view; the ray's flips over ten seconds of a trembling hand. */
  function flips(withSnap: boolean, byHand: boolean): { flips: number; hovered: number } {
    const wb = new WorkbenchController();
    wb.setCanvas(1920, 1080);
    wb.setHandsSource('live');
    let now = 10_000;
    let seq = 0;
    wb.step(FRAME, 16 / 9, now);
    wb.enter(0);
    for (let i = 0; i < 200; i++) { now += FRAME; wb.step(FRAME, 16 / 9, now); wb.resolve(Q, []); }
    // What is under the middle of the view: the two files go either side of it.
    const at = pickAt(wb.pose, Q, 0, [], 0, 0, createPick());
    expect(at.hit).toBe(true);
    const items = [
      { id: 'c:/x/left.ts', path: 'C:/x/left.ts', name: 'left.ts', kind: 'code', lat: at.lat, lon: at.lon - 1.5, priority: 1, lastSeen: 0 },
      { id: 'c:/x/right.ts', path: 'C:/x/right.ts', name: 'right.ts', kind: 'code', lat: at.lat, lon: at.lon + 1.5, priority: 1, lastSeen: 0 }
    ] as HoloItem[];
    const snap = new SnapIndex(wb.motion.input);
    const rng = mulberry32(41);
    let n = 0, last: string | null | undefined, hovered = 0;
    for (let i = 0; i < 600; i++) {
      now += FRAME;
      if (byHand) {
        // A hand at rest in the middle of its box: a tremor of a millimetre either way, and the camera's own noise on top.
        const sway = Math.sin(i / 14) * 0.0008 + Math.sin(i / 5.3) * 0.0003;
        wb.hand({ t: now, seq: seq++, frame: 'desk', presence: true, hands: open(sway + (rng() - 0.5) * 0.002, (rng() - 0.5) * 0.002), pipelineMs: 2 }, now);
        // The one line the controller's `feed` gains: the hand's own measurements, to the engine.
        senseHand(wb.motion.input, handsOf(wb).feel);
      } else {
        wb.act({ kind: 'point', x: Math.sin(i / 14) * 0.006, y: 0, t: now });
      }
      wb.step(FRAME, 16 / 9, now);
      wb.resolve(Q, items, withSnap ? snap.over(items, null) : null);
      if (i < 60) continue;
      const id = wb.readout().hover?.id ?? null;
      if (id) hovered++;
      if (last !== undefined && id !== last) n++;
      last = id;
    }
    return { flips: n, hovered };
  }

  it('A TREMBLING HAND BETWEEN TWO FILES: without the snap what it is on flips; with it, never', () => {
    const without = flips(false, true);
    const withIt = flips(true, true);
    expect(without.hovered).toBeGreaterThan(500);
    expect(without.flips).toBeGreaterThan(6);
    expect(withIt.hovered).toBeGreaterThan(500);
    expect(withIt.flips).toBe(0);
  });

  it('THE MOUSE swaying across the same line: exactly as many changes with the snap in front as without', () => {
    const without = flips(false, false);
    const withIt = flips(true, false);
    expect(without.flips).toBeGreaterThan(6);
    expect(withIt).toEqual(without);
  });
});

/* ────────────────────────── detents ────────────────────────── */

describe('detents: a grid line passing the middle of the view', () => {
  const look = (t: TurnDetents, lat: number, lon: number): number => { t.at[0] = lat; t.at[1] = lon; return t.step(); };

  it('the first look only takes the place; then each meridian counts once, as the middle of the view goes a degree past it', () => {
    const t = new TurnDetents();
    expect(look(t, 10, 2)).toBe(0);
    const at: number[] = [];
    for (let lon = 2; lon <= 62; lon += 0.25) if (look(t, 10, lon) === DETENT_MERIDIAN) at.push(lon);
    expect(at).toEqual([15, 30, 45, 60].map((line) => line + WB_DETENT.hystDeg + 0.25));
  });

  it('a globe held TREMBLING on a line does not purr: once across, and then silence', () => {
    const rng = mulberry32(8);
    const t = new TurnDetents();
    look(t, 10, 13);
    let n = 0;
    // A hand holding the globe trembles half a degree: two seconds of it, right on the line.
    for (let i = 0; i < 240; i++) if (look(t, 10 + (rng() - 0.5) * 0.9, 15.5 + (rng() - 0.5) * 0.9) !== 0) n++;
    expect(n).toBe(0);
    // Carried properly across, it counts; and trembling on the far side of the line, it does not count again.
    expect(look(t, 10, 16.3)).toBe(DETENT_MERIDIAN);
    for (let i = 0; i < 240; i++) if (look(t, 10, 15.2 + (rng() - 0.5) * 0.9) !== 0) n++;
    expect(n).toBe(0);
    // Back across, by the same margin the other way: once.
    expect(look(t, 10, 15 - WB_DETENT.hystDeg - 0.1)).toBe(DETENT_MERIDIAN);
  });

  it('a parallel is a detent too, and both at once is both', () => {
    const t = new TurnDetents();
    look(t, 10, 10);
    expect(look(t, 16.2, 10)).toBe(DETENT_PARALLEL);
    expect(look(t, 31.5, 31.5)).toBe(DETENT_MERIDIAN | DETENT_PARALLEL);
    expect(look(t, 31.5, 31.5)).toBe(0);
  });

  it('A FAST SPIN is one a look, never a burst: forty degrees a step is still one', () => {
    const t = new TurnDetents();
    look(t, 0, 0);
    let n = 0;
    for (let i = 1; i <= 30; i++) { const c = look(t, 0, ((i * 40 + 180) % 360) - 180); expect(c === 0 || c === DETENT_MERIDIAN).toBe(true); if (c) n++; }
    expect(n).toBeGreaterThan(20);
    expect(n).toBeLessThanOrEqual(30);
  });

  it('round the back of the map the count goes on: the seam at 180 is one line like any other', () => {
    const t = new TurnDetents();
    look(t, 0, 170);
    const at: number[] = [];
    for (let k = 0; k <= 80; k++) { const lon = 170 + k * 0.25; if (look(t, 0, lon > 180 ? lon - 360 : lon) !== 0) at.push(lon); }
    expect(at).toEqual([180 + WB_DETENT.hystDeg + 0.25]);
  });

  it('near a pole meridians are followed and not counted; a parallel still is', () => {
    const t = new TurnDetents();
    look(t, 80, 0);
    let n = 0;
    for (let lon = 0; lon < 170; lon += 3) n += look(t, 80, lon) & DETENT_MERIDIAN;
    expect(n).toBe(0);
    // Back down past 75: the next meridian counts, from where the middle of the view now is.
    expect(look(t, 73.5, 168) & DETENT_PARALLEL).toBe(DETENT_PARALLEL);
    expect(look(t, 73.5, 172)).toBe(0);
    expect(look(t, 73.5, 181.2 - 360)).toBe(DETENT_MERIDIAN);
  });

  it('reset: the next look counts nothing; and a place that is not a place counts nothing', () => {
    const t = new TurnDetents();
    look(t, 0, 0);
    t.reset();
    expect(look(t, 40, 100)).toBe(0);
    expect(look(t, Number.NaN, 100)).toBe(0);
    expect(look(t, 40, Number.POSITIVE_INFINITY)).toBe(0);
    expect(look(t, 40, 100.5)).toBe(0);
  });
});

describe('detents, in the engine: felt in the picture, counted for the wrist', () => {
  const FRAME = 1000 / 60;
  /** A hand turning the globe: the middle of the view moves `degPerFrame` of longitude a frame. */
  function turning(m: WorkbenchMotion, frames: number, degPerFrame: number, from = 2): number {
    let total = 0;
    for (let i = 0; i < frames; i++) {
      Object.assign(m.input, { active: true, hand: true, dragging: true, hold: 1, viewOn: true, viewLat: 12, viewLon: from + i * degPerFrame });
      m.advance(FRAME);
      total += m.takeDetents();
    }
    return total;
  }

  it('a hand turns the globe across four grid lines: four detents, each a flash that dies away to exactly nothing', () => {
    const m = new WorkbenchMotion();
    // The first look only takes the place.
    const n = turning(m, 121, 0.5);
    expect(n).toBe(4);
    expect(m.takeDetents()).toBe(0);
    // The flash: full in the step a line passes, a third of it 140 ms on, gone within a second.
    const fresh = new WorkbenchMotion();
    turning(fresh, 31, 0.5);
    expect(fresh.shown[M.DETX]!).toBeGreaterThan(0.5);
    expect(fresh.shown[M.DETY]).toBe(0);
    Object.assign(fresh.input, { viewLon: 17.5 });
    fresh.scrubTo(fresh.time + WB_FEEL.detentTauMs);
    expect(fresh.shown[M.DETX]!).toBeGreaterThan(0.15);
    expect(fresh.shown[M.DETX]!).toBeLessThan(0.45);
    fresh.scrubTo(fresh.time + 1000);
    expect(fresh.shown[M.DETX]).toBe(0);
    // The marks they flash on are there while he turns, and go when he lets go.
    expect(fresh.shown[M.NOTCH]).toBe(1);
    Object.assign(fresh.input, { dragging: false, hold: 0 });
    fresh.scrubTo(fresh.time + 600);
    expect(fresh.shown[M.NOTCH]).toBe(0);
  });

  it('the grip twitches at a detent and comes back to exactly held; with motion reduced it does not twitch, and the detent still counts', () => {
    const m = new WorkbenchMotion();
    Object.assign(m.input, { active: true, hand: true, dragging: true, hold: 1, viewOn: true, viewLat: 12, viewLon: 2 });
    m.scrubTo(600);
    expect(m.shown[M.GRIP]).toBe(1);
    m.input.viewLon = 16.5;
    let most = 1;
    for (let i = 0; i < 90; i++) { m.advance(FRAME); most = Math.max(most, m.shown[M.GRIP]!); }
    expect(most).toBeGreaterThan(1.03);
    expect(m.shown[M.GRIP]).toBe(1);
    expect(m.takeDetents()).toBe(1);
    const calm = new WorkbenchMotion();
    calm.setReducedMotion(true);
    Object.assign(calm.input, { active: true, hand: true, dragging: true, hold: 1, viewOn: true, viewLat: 12, viewLon: 2 });
    calm.scrubTo(600);
    calm.input.viewLon = 16.5;
    let calmMost = 1;
    for (let i = 0; i < 90; i++) { calm.advance(FRAME); calmMost = Math.max(calmMost, calm.shown[M.GRIP]!); }
    expect(calmMost).toBe(1);
    expect(calm.takeDetents()).toBe(1);
  });

  it('ONLY A HAND\'S TURN: the mouse dragging the globe, a globe turning by itself, and a hand that only points make none', () => {
    const cases: Record<string, Partial<WorkbenchMotion['input']>> = {
      mouse: { hand: false, dragging: true }, coasting: { hand: true, dragging: false }, 'no view': { hand: true, dragging: true, viewOn: false }
    };
    for (const [what, over] of Object.entries(cases)) {
      const m = new WorkbenchMotion();
      let n = 0;
      for (let i = 0; i < 200; i++) {
        Object.assign(m.input, { active: true, hand: true, dragging: true, hold: 1, viewOn: true, viewLat: 12, viewLon: 2 + i * 0.5, ...over });
        m.advance(FRAME);
        n += m.takeDetents();
      }
      expect(n, what).toBe(0);
      expect(m.shown[M.DETX], what).toBe(0);
    }
  });

  it('letting go and taking hold again somewhere else counts nothing for the gap between', () => {
    const m = new WorkbenchMotion();
    expect(turning(m, 20, 0.5)).toBe(0);
    Object.assign(m.input, { dragging: false, hold: 0, viewLon: 95 });
    m.scrubTo(m.time + 300);
    expect(m.takeDetents()).toBe(0);
    // Held again sixty degrees on: the first look takes the place.
    expect(turning(m, 10, 0.1, 95)).toBe(0);
  });

  it('the count is the same at 30, 60 and 144 frames a second, and a saved state carries where it was', () => {
    const count = (fps: number): number => {
      const m = new WorkbenchMotion();
      let n = 0;
      const dt = 1000 / fps;
      for (let t = 0; t < 4000; t += dt) {
        Object.assign(m.input, { active: true, hand: true, dragging: true, hold: 1, viewOn: true, viewLat: 12, viewLon: 2 + m.time * 0.02 });
        m.advance(dt);
        n += m.takeDetents();
      }
      return n;
    };
    expect(count(60)).toBe(5);
    expect(count(30)).toBe(5);
    expect(count(144)).toBe(5);
    // Saved just short of a line, and gone back to: the line counts again, once.
    const m = new WorkbenchMotion();
    turning(m, 20, 0.5);
    const saved = m.save();
    expect(turning(m, 12, 0.5, 12)).toBe(1);
    m.load(saved);
    expect(turning(m, 12, 0.5, 12)).toBe(1);
  });

  // RETITLED 2026-11-30, when the wave was joined (the assertions are the ones it had, and two more). `M.PULL`, the snap's own
  // pull that carries a reticle ALL the way onto the pin it has taken, is a hand's and is 0 for the mouse: held as it was. What
  // the title used to add ("the mouse's reticle is not drawn toward it at all") is no longer so, by the coordinator's decision:
  // the mouse keeps the soft lean it had before the wave, on a spring of its own (`M.MPULL`), which a hand does not have.
  it('THE SNAP\'S PULL IS A HAND\'S: with a pin under the mouse\'s ray `M.PULL` is 0; the mouse\'s own lean is `M.MPULL`, as before the wave', () => {
    const mouse = new WorkbenchMotion();
    Object.assign(mouse.input, { active: true, hand: false, pinOn: true });
    mouse.scrubTo(1500);
    expect(mouse.shown[M.PULL]).toBe(0);
    // The pin's own ring still swells under the mouse: that marks the pin, and moves nothing.
    expect(mouse.shown[M.HOVER]).toBe(1);
    const hand = new WorkbenchMotion();
    Object.assign(hand.input, { active: true, hand: true, pinOn: true });
    hand.scrubTo(1500);
    expect(hand.shown[M.PULL]).toBe(1);
    expect(mouse.shown[M.MPULL]).toBe(1);
    expect(hand.shown[M.MPULL]).toBe(0);
  });
});

describe('house rules', () => {
  it('reads no clock and starts no timer', () => {
    expect(readFileSync(join(__dirname, '../packages/shared/workbench-detent.ts'), 'utf8')).not.toMatch(/Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame/);
  });
});
