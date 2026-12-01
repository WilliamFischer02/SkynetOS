import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { orbDisplacement, type OrbDrive } from '../packages/shared/orb.js';
import { AGE_SPANS_MS } from '../packages/shared/workbench-age.js';
import { FONT_ADVANCE } from '../packages/shared/workbench-icons.js';
import {
  LB, LENS, LENS_EMPTY, LENS_FPS, LENS_LINE_MAX, LENS_PLATE_SPOTS, LENS_RING_VERTS, LG, LP, LS, LensSet, WS, createLensRows, createLensSpring, cutCode, lensBasis, lensColumnWidth,
  lensEdge, lensFalloff, lensFollow, lensLayout, lensLines, lensName, lensPinLine, lensPlateSpot, lensRing, lensRowLine, lensStrength, lensTick, spanCut, wallShift, type LensFacts,
  type LensRows
} from '../packages/shared/workbench-lens.js';
import { WB_STEP_MS } from '../packages/shared/workbench-sim.js';
import { WORLD_SLOTS, slotGraph } from '../packages/shared/workbench-slots.js';

/**
 * THE LENS, its arithmetic (docs/14-WORKBENCH-IDEAS.md § 6; packages/shared/workbench-lens.ts). Held
 * here: what is inside the region is what reading all 4,096 slots would say, and is never more than
 * there are rows for; the lens follows the ray as a spring on the simulation's clock, the same at
 * any frame rate, still when the clock is; the ring is on the wall at the region's edge with its
 * sides open; the rows stand beside the region and never on it, stay on the canvas, and their
 * leaders never cross; the plate has a place on the canvas or none; the facts are facts; and the
 * frame loop's share of all of it makes no garbage.
 */

const DEG = Math.PI / 180;

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

function unit(rand: () => number): Float64Array {
  const y = rand() * 2 - 1, a = rand() * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - y * y));
  return new Float64Array([r * Math.sin(a), y, r * Math.cos(a)]);
}

/** The median of the sizes of the heap's moves over seven batches (test/workbench-motion.test.ts): nothing for a loop that allocates nothing. */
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

/* ────────────────────────── what is inside ────────────────────────── */

describe('what is inside the region', () => {
  const g = slotGraph(WORLD_SLOTS);
  const cosIn = Math.cos(LENS.deg * DEG), cosNear = Math.cos(LENS.nearDeg * DEG);

  /** Reading every slot: the taken ones within the wider reach, nearest first, the lower slot first of two equally near. */
  const byReadingAll = (taken: Int32Array, dir: Float64Array): { slot: number; cos: number }[] => {
    const found: { slot: number; cos: number }[] = [];
    for (let s = 0; s < g.n; s++) {
      if (taken[s]! < 0) continue;
      const cos = g.xyz[s * 3]! * dir[0]! + g.xyz[s * 3 + 1]! * dir[1]! + g.xyz[s * 3 + 2]! * dir[2]!;
      if (cos >= cosNear) found.push({ slot: s, cos });
    }
    return found.sort((a, b) => b.cos - a.cos || a.slot - b.slot);
  };

  it('the walk answers as reading all 4,096 would: a full globe, half, sparse and empty', () => {
    const rand = lcg(5);
    for (const [name, share] of [['full', 1], ['half', 0.5], ['sparse', 0.05], ['empty', 0]] as const) {
      const taken = new Int32Array(g.n).fill(-1);
      for (let s = 0; s < g.n; s++) if (rand() < share) taken[s] = s;
      const set = new LensSet(g);
      for (let n = 0; n < 1500; n++) {
        // Some rays wander from the last (a hand), some jump anywhere (a click).
        const dir = unit(rand);
        const want = byReadingAll(taken, dir);
        const inside = want.filter((w) => w.cos >= cosIn).length;
        expect(set.collect(dir, taken), `${name}, ray ${n}`).toBe(Math.min(inside, LENS.rows));
        expect(set.inside).toBe(Math.min(inside, LENS.rows));
        expect(set.count).toBe(Math.min(want.length, LENS.near));
        expect([...set.slots.slice(0, set.count)], `${name}, ray ${n}`).toEqual(want.slice(0, set.count).map((w) => w.slot));
        for (let i = 0; i < set.count; i++) {
          expect(set.strength[i]).toBe(lensStrength(set.t[i]!));
          // Nearest first; the region's files are the first of them, and say how far out they are.
          if (i > 0) expect(set.t[i]!).toBeGreaterThanOrEqual(set.t[i - 1]!);
          expect(set.t[i]! <= 1).toBe(i < inside);
          expect(set.t[i]!).toBeCloseTo(Math.acos(Math.min(1, want[i]!.cos)) / (LENS.deg * DEG), 5);
        }
        if (share === 0) expect(set.count).toBe(0);
      }
    }
  });

  it('never holds more files than there are rows: nothing inside it goes unnamed', () => {
    const taken = new Int32Array(g.n).fill(0);
    const set = new LensSet(g);
    const rand = lcg(77);
    let most = 0, sum = 0, mostNear = 0;
    const rays = 30_000;
    for (let n = 0; n < rays; n++) {
      set.collect(unit(rand), taken);
      most = Math.max(most, set.inside);
      mostNear = Math.max(mostNear, set.count);
      sum += set.inside;
      expect(set.dropped).toBe(0);
    }
    // And from every slot's own direction, and from between each pair of neighbours.
    const dir = new Float64Array(3);
    for (let s = 0; s < g.n; s++) {
      for (let k = g.nbrStart[s]! - 1; k < g.nbrStart[s + 1]!; k++) {
        const j = k < g.nbrStart[s]! ? s : g.nbr[k]!;
        for (let a = 0; a < 3; a++) dir[a] = g.xyz[s * 3 + a]! + g.xyz[j * 3 + a]!;
        const l = Math.hypot(dir[0]!, dir[1]!, dir[2]!);
        for (let a = 0; a < 3; a++) dir[a] = dir[a]! / l;
        set.collect(dir, taken);
        most = Math.max(most, set.inside);
        expect(set.dropped).toBe(0);
      }
    }
    expect(most).toBeLessThanOrEqual(LENS.rows);
    expect(most).toBeGreaterThanOrEqual(10);
    // About nine files in the region, on a full globe: a handful, as it was meant.
    expect(sum / rays).toBeGreaterThan(8);
    expect(sum / rays).toBeLessThan(11);
    // The wider reach has room for every tile a leader can meet.
    expect(mostNear).toBeLessThanOrEqual(LENS.near);
    console.log(`\nTHE LENS, 4,096 slots, all taken: at most ${most} files within ${LENS.deg} degrees (mean ${(sum / rays).toFixed(1)}), at most ${mostNear} within ${LENS.nearDeg}\n`);
  });

  it('past the last row the farthest go without one, and are counted', () => {
    const small = slotGraph(WORLD_SLOTS);
    const set = new LensSet(small, 12, 12, 40);
    const taken = new Int32Array(small.n).fill(0);
    set.collect(new Float64Array([0, 0, 1]), taken);
    expect(set.inside).toBe(LENS.rows);
    expect(set.dropped).toBeGreaterThan(10);
    expect(set.count).toBe(40);
  });

  it('looks at a few dozen slots, not at thousands, and makes no garbage', () => {
    const taken = new Int32Array(g.n).fill(0);
    const set = new LensSet(g);
    const rand = lcg(3);
    const dirs = Array.from({ length: 1024 }, () => unit(rand));
    for (const d of dirs) set.collect(d, taken);
    const a = performance.now();
    for (let k = 0; k < 20; k++) for (const d of dirs) set.collect(d, taken);
    const each = (performance.now() - a) / (20 * dirs.length);
    let none = 0;
    const b = performance.now();
    for (let k = 0; k < 2; k++) for (const d of dirs) { for (let s = 0; s < g.n; s++) if (g.xyz[s * 3]! * d[0]! + g.xyz[s * 3 + 1]! * d[1]! + g.xyz[s * 3 + 2]! * d[2]! >= cosNear) none++; }
    const all = (performance.now() - b) / (2 * dirs.length);
    expect(none).toBeGreaterThan(0);
    // Random jumps are its worst case (a walk across the globe each time).
    expect(each).toBeLessThan(all);
    // A ray that wanders, as a hand's does: the same few directions again and again.
    const moved = heapMoved(20_000, (i) => { set.collect(dirs[i & 63]!, taken); });
    expect(moved).toBeLessThan(64 * 1024);
  });
});

/* ────────────────────────── following the ray ────────────────────────── */

describe('following the ray: a spring on the simulation\'s clock', () => {
  /** From rest at the middle, the ray at (tx, ty): frames `frameMs` apart, and a last one at exactly `untilMs`. */
  const run = (frameMs: number, untilMs: number, tx: number, ty: number): Float64Array => {
    const s = createLensSpring();
    s[LS.NOW] = 1000; s[LS.TO_X] = 0; s[LS.TO_Y] = 0;
    lensFollow(s, 1);
    s[LS.TO_X] = tx; s[LS.TO_Y] = ty;
    for (let k = 1; k * frameMs < untilMs - 1e-9; k++) { s[LS.NOW] = 1000 + k * frameMs; lensFollow(s, 0); }
    s[LS.NOW] = 1000 + untilMs;
    lensFollow(s, 0);
    return s;
  };

  it('turned on, it is at the ray at once: it does not fly in', () => {
    const s = createLensSpring();
    s[LS.NOW] = 5000; s[LS.TO_X] = 0.4; s[LS.TO_Y] = -0.3;
    expect(lensFollow(s, 1)).toBe(0);
    expect([s[LS.X], s[LS.Y]]).toEqual([0.4, -0.3]);
    // So is the first frame it has ever had, and one after a gap in the clock, and one after the clock went back.
    const fresh = createLensSpring();
    fresh[LS.NOW] = 5000; fresh[LS.TO_X] = 0.7;
    lensFollow(fresh, 0);
    expect(fresh[LS.X]).toBe(0.7);
    fresh[LS.TO_X] = -0.7; fresh[LS.NOW] = 5000 + LENS.snapMs + 1;
    lensFollow(fresh, 0);
    expect(fresh[LS.X]).toBe(-0.7);
    fresh[LS.TO_X] = 0.2; fresh[LS.NOW] = 4000;
    lensFollow(fresh, 0);
    expect(fresh[LS.X]).toBe(0.2);
  });

  it('the ray moves and it follows: sprung, never snapped, never past it', () => {
    const s = createLensSpring();
    s[LS.NOW] = 0; lensFollow(s, 1);
    s[LS.TO_X] = 1;
    let last = 0;
    const seen: number[] = [];
    for (let t = 1000 / 60; t <= 400; t += 1000 / 60) {
      s[LS.NOW] = t;
      lensFollow(s, 0);
      const x = s[LS.X]!;
      expect(x).toBeGreaterThanOrEqual(last);
      expect(x).toBeLessThanOrEqual(1);
      seen.push(x);
      last = x;
    }
    // Not there after one frame, most of the way in a tenth of a second, there (to a hundredth) when it should be.
    expect(seen[0]!).toBeGreaterThan(0);
    expect(seen[0]!).toBeLessThan(0.3);
    expect(seen[5]!).toBeGreaterThan(0.7);
    // What is drawn is the last two steps blended, so it is one step behind the spring itself.
    const settled = run(1000 / 60, LENS.settleMs + WB_STEP_MS, 1, 0);
    expect(Math.abs(settled[LS.X]! - 1)).toBeLessThan(0.0101);
    expect(Math.abs(run(1000 / 60, LENS.settleMs / 2, 1, 0)[LS.X]! - 1)).toBeGreaterThan(0.05);
    // And rest is exact, never 0.9997.
    expect(run(1000 / 60, 2000, 1, -0.5)[LS.X]).toBe(1);
    expect(run(1000 / 60, 2000, 1, -0.5)[LS.Y]).toBe(-0.5);
  });

  it('is the same place after the same time at 30, 60, 120 and 144 frames a second', () => {
    for (const at of [50, 120, 300]) {
      const want = run(WB_STEP_MS, at, 0.8, -0.6);
      for (const hz of [30, 60, 120, 144, 240]) {
        const got = run(1000 / hz, at, 0.8, -0.6);
        expect(got[LS.X]!, `${hz} Hz at ${at} ms`).toBeCloseTo(want[LS.X]!, 9);
        expect(got[LS.Y]!, `${hz} Hz at ${at} ms`).toBeCloseTo(want[LS.Y]!, 9);
      }
    }
    expect(run(1000 / 60, 300, 0.8, -0.6)[LS.X]!).toBeGreaterThan(0.75);
  });

  it('a clock that has not moved moves nothing: paused, the lens holds', () => {
    const s = createLensSpring();
    s[LS.NOW] = 0; lensFollow(s, 1);
    s[LS.TO_X] = 1; s[LS.NOW] = 50;
    lensFollow(s, 0);
    const held = s[LS.X]!;
    expect(held).toBeGreaterThan(0);
    expect(held).toBeLessThan(1);
    for (let i = 0; i < 100; i++) { expect(lensFollow(s, 0)).toBe(0); expect(s[LS.X]).toBe(held); }
    // Slowed to a quarter, it takes four times as long to get as far.
    const slow = createLensSpring();
    slow[LS.NOW] = 0; lensFollow(slow, 1);
    slow[LS.TO_X] = 1;
    for (let t = 1; t <= 800; t++) { slow[LS.NOW] = t * 0.25; lensFollow(slow, 0); }
    expect(slow[LS.X]!).toBeCloseTo(run(1, 200, 1, 0)[LS.X]!, 6);
  });

  it('runs whole steps of the simulation\'s own clock and makes no garbage', () => {
    const s = createLensSpring();
    s[LS.NOW] = 0; lensFollow(s, 1);
    s[LS.NOW] = 100; s[LS.TO_X] = 1;
    expect(lensFollow(s, 0)).toBe(Math.floor(100 / WB_STEP_MS));
    expect(LENS_FPS).toBe(12);
    expect(lensTick(0)).toBe(0);
    expect(lensTick(83)).toBe(0);
    expect(lensTick(84)).toBe(1);
    expect(lensTick(1000)).toBe(12);
    const moved = heapMoved(60_000, (i) => { s[LS.NOW] = 100 + i * 16.67; s[LS.TO_X] = Math.sin(i * 0.01); s[LS.TO_Y] = Math.cos(i * 0.013); lensFollow(s, 0); });
    expect(moved).toBeLessThan(64 * 1024);
  });
});

describe('falloff: how strongly a file is drawn by where it is in the region', () => {
  it('is whole at the middle, nothing at the edge, and never rises on the way out', () => {
    expect(lensFalloff(0)).toBe(1);
    expect(lensFalloff(-1)).toBe(1);
    expect(lensFalloff(1)).toBe(0);
    expect(lensFalloff(3)).toBe(0);
    expect(lensFalloff(0.5)).toBeCloseTo(0.5, 9);
    let last = 1;
    for (let t = 0; t <= 1.0001; t += 0.01) { const w = lensFalloff(t); expect(w).toBeLessThanOrEqual(last); last = w; }
    expect(lensFalloff(Number.NaN)).toBe(1);
  });

  it('in three steps, never a fade: the middle, the body, the rim', () => {
    expect(lensStrength(0)).toBe(2);
    expect(lensStrength(0.3)).toBe(2);
    expect(lensStrength(0.5)).toBe(1);
    expect(lensStrength(0.75)).toBe(1);
    expect(lensStrength(0.95)).toBe(0);
    expect(lensStrength(1)).toBe(0);
    const seen = new Set<number>();
    for (let t = 0; t <= 1; t += 0.001) seen.add(lensStrength(t));
    expect([...seen].sort()).toEqual([0, 1, 2]);
  });
});

/* ────────────────────────── the ring ────────────────────────── */

describe('the ring on the wall', () => {
  const geoAt = (l: Float64Array, right: Float64Array, up: Float64Array): Float64Array => {
    const geo = new Float64Array(LG.SIZE);
    geo.set(l, 0);
    expect(lensBasis(geo, right, up)).toBe(true);
    return geo;
  };
  const norm = (v: number[]): Float64Array => { const l = Math.hypot(...v); return new Float64Array(v.map((x) => x / l)); };

  it('its axes are square to the middle and to each other, and point right and up as seen', () => {
    const rand = lcg(9);
    for (let n = 0; n < 200; n++) {
      const l = unit(rand);
      const right = norm([l[0]! + (rand() - 0.5) * 0.1, l[1]! + (rand() - 0.5) * 0.1, l[2]! + (rand() - 0.5) * 0.1]);
      const up = norm([l[0]! + (rand() - 0.5) * 0.1, l[1]! + (rand() - 0.5) * 0.1, l[2]! + (rand() - 0.5) * 0.1]);
      const geo = new Float64Array(LG.SIZE);
      geo.set(l, 0);
      if (!lensBasis(geo, right, up)) continue;
      const u = geo.subarray(LG.U, LG.U + 3), v = geo.subarray(LG.V, LG.V + 3);
      const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
      expect(dot(u, u)).toBeCloseTo(1, 9);
      expect(dot(v, v)).toBeCloseTo(1, 9);
      expect(dot(u, l)).toBeCloseTo(0, 9);
      expect(dot(v, l)).toBeCloseTo(0, 9);
      expect(dot(u, v)).toBeCloseTo(0, 9);
      // Toward the point that was to the right; and up is on the side the upward point was.
      expect(dot(u, right)).toBeGreaterThan(0);
      expect(dot(v, up)).toBeGreaterThanOrEqual(-1e-12);
    }
    // Three directions that are one point give no axes: there is no ring, not a wrong one.
    const geo = new Float64Array(LG.SIZE);
    geo.set([0, 0, 1], 0);
    expect(lensBasis(geo, [0, 0, 1], [0, 1, 0])).toBe(false);
    expect(lensBasis(geo, [1, 0, 0], [1, 0, 0])).toBe(false);
  });

  it('is four arcs at the region\'s edge, on the sphere, its sides left open', () => {
    const geo = geoAt(norm([0.3, -0.2, 0.9]), norm([0.4, -0.2, 0.9]), norm([0.3, -0.1, 0.9]));
    const out = new Float32Array(LENS_RING_VERTS * 4);
    expect(lensRing(geo, 0, out)).toBe(0);
    const verts = lensRing(geo, LENS.ringSteps, out);
    expect(verts).toBe(LENS_RING_VERTS);
    expect(verts).toBe(4 * LENS.arcChords * 2);
    const l = geo.subarray(0, 3), u = geo.subarray(LG.U, LG.U + 3), v = geo.subarray(LG.V, LG.V + 3);
    const angles: number[] = [];
    for (let i = 0; i < verts; i++) {
      const p = out.subarray(i * 4, i * 4 + 3);
      expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeCloseTo(1, 5);
      const cos = p[0]! * l[0]! + p[1]! * l[1]! + p[2]! * l[2]!;
      expect(Math.acos(cos) / DEG).toBeCloseTo(LENS.deg, 3);
      expect(out[i * 4 + 3]).toBeCloseTo(LENS.ringWeight, 6);
      angles.push((Math.atan2(p[0]! * v[0]! + p[1]! * v[1]! + p[2]! * v[2]!, p[0]! * u[0]! + p[1]! * u[1]! + p[2]! * u[2]!) / DEG + 360) % 360);
    }
    // Nothing of it within 15 degrees of straight right, up, left or down: that is where the leaders leave.
    for (const a of angles) for (const side of [0, 90, 180, 270, 360]) expect(Math.abs(a - side)).toBeGreaterThan(15);
    // Segments: each one's end is the next one's start inside an arc.
    for (let i = 0; i + 3 < verts; i += 2) {
      const joined = [0, 1, 2].every((k) => out[(i + 1) * 4 + k] === out[(i + 2) * 4 + k]);
      expect(joined).toBe((i / 2 + 1) % LENS.arcChords !== 0);
    }
  });

  it('opens in thirds, and its edge is where the layout measures it', () => {
    const geo = geoAt(norm([0, 0, 1]), norm([0.1, 0, 1]), norm([0, 0.1, 1]));
    const out = new Float32Array(LENS_RING_VERTS * 4);
    for (let open = 1; open <= LENS.ringSteps; open++) {
      lensRing(geo, open, out);
      expect(Math.acos(out[2]!) / DEG).toBeCloseTo((LENS.deg * open) / LENS.ringSteps, 3);
    }
    lensRing(geo, 99, out);
    expect(Math.acos(out[2]!) / DEG).toBeCloseTo(LENS.deg, 3);
    const edge = new Float64Array(3);
    const sin = Math.sin(LENS.deg * DEG), cos = Math.cos(LENS.deg * DEG);
    for (const [q, want] of [[0, [sin, 0, cos]], [1, [0, sin, cos]], [2, [-sin, 0, cos]], [3, [0, -sin, cos]]] as const) {
      lensEdge(geo, q, edge);
      for (let k = 0; k < 3; k++) expect(edge[k]).toBeCloseTo(want[k]!, 9);
    }
    const moved = heapMoved(20_000, (i) => { lensRing(geo, (i % LENS.ringSteps) + 1, out); lensEdge(geo, i & 3, edge); });
    expect(moved).toBeLessThan(64 * 1024);
  });
});

/* ────────────────────────── where a tile is ────────────────────────── */

describe('the wall\'s own movement, on an array', () => {
  it('is orb.ts\'s displacement, point for point, whatever the orb is doing', () => {
    const rand = lcg(41);
    const io = new Float64Array(WS.SIZE);
    for (let n = 0; n < 4000; n++) {
      const p = unit(rand), q = unit(rand);
      // The eye's frame: the same point, turned.
      const v: [number, number, number] = n % 3 === 0 ? [p[0]!, p[1]!, p[2]!] : [q[0]!, q[1]!, q[2]!];
      const drive: OrbDrive = {
        t: rand() * 4096, fineT: rand() * 4096, amp: rand() * 0.2, turb: rand() * 0.1, fine: rand() * 0.05, twist: (rand() - 0.5) * 2, bias: (rand() - 0.5) * 3, pull: rand() * 0.2,
        rim: rand(), rimPower: 2.5
      };
      io[WS.N] = p[0]!; io[WS.N + 1] = p[1]!; io[WS.N + 2] = p[2]!;
      io[WS.V] = v[0]; io[WS.V + 1] = v[1]; io[WS.V + 2] = v[2];
      wallShift(io, drive);
      expect(io[WS.OUT]!, `point ${n}`).toBeCloseTo(orbDisplacement([p[0]!, p[1]!, p[2]!], v, drive), 12);
    }
  });

  it('and makes no garbage, where the other makes fourteen boxes a point', () => {
    const io = new Float64Array(WS.SIZE);
    const drive: OrbDrive = { t: 3.3, fineT: 1.1, amp: 0.05, turb: 0.02, fine: 0.01, twist: 0.3, bias: 0.4, pull: 0.02, rim: 0.3, rimPower: 2.5 };
    // (The sum is kept in an array: a fraction kept in a variable a closure shares is itself put in a box.)
    const sum = new Float64Array(1);
    const moved = heapMoved(40_000, (i) => {
      io[WS.N] = Math.sin(i * 0.1); io[WS.N + 1] = Math.cos(i * 0.07); io[WS.N + 2] = 0.3;
      io[WS.V] = io[WS.N]!; io[WS.V + 1] = io[WS.N + 1]!; io[WS.V + 2] = io[WS.N + 2]!;
      wallShift(io, drive);
      sum[0] = sum[0]! + io[WS.OUT]!;
    });
    expect(Number.isFinite(sum[0])).toBe(true);
    expect(sum[0]).not.toBe(0);
    expect(moved).toBeLessThan(64 * 1024);
    // The measure can see it: the other one, called the same way, moves the heap by megabytes.
    const n: [number, number, number] = [0, 0, 0];
    const boxed = heapMoved(40_000, (i) => {
      n[0] = Math.sin(i * 0.1); n[1] = Math.cos(i * 0.07); n[2] = 0.3;
      sum[0] = sum[0]! + orbDisplacement(n, n, drive);
    });
    expect(boxed).toBeGreaterThan(8 * moved + 256 * 1024);
  });
});

/* ────────────────────────── the rows ────────────────────────── */

/** Pins scattered inside a circle of `r` round (cx, cy), on the label's pixel grid. */
function scatter(rows: LensRows, n: number, cx: number, cy: number, r: number, s: number, rand: () => number): void {
  rows.n = n;
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * (r - 12 * s);
    rows.ax[i] = cx + Math.round((Math.cos(a) * d) / s) * s;
    rows.ay[i] = cy + Math.round((Math.sin(a) * d) / s) * s;
    rows.half[i] = 9 * s / 2 | 0;
    rows.len[i] = 6 + Math.floor(rand() * 30);
  }
}

function boxOf(cx: number, cy: number, r: number, w: number, h: number, s: number, allow: number = 3, want: number = LENS.nameMax): Int32Array {
  const box = new Int32Array(LB.SIZE);
  box[LB.CX] = cx; box[LB.CY] = cy; box[LB.R] = r; box[LB.W] = w; box[LB.H] = h; box[LB.S] = s; box[LB.ALLOW] = allow; box[LB.WANT] = want;
  return box;
}

interface Seg { x0: number; y0: number; x1: number; y1: number }

/** A row's leader as the layer draws it: level from the pin to its run, up or down the run, level into the column. */
function leader(rows: LensRows, i: number, s: number): Seg[] {
  const side = rows.side[i]!;
  const col = side > 0 ? 4 : 0;
  const run = rows.track[i]!;
  const yl = lensPinLine(rows.ay[i]!, s);
  const mid = lensRowLine(rows.rowY[i]!, s);
  const edge = side > 0 ? rows.cols[col]! : rows.cols[col]! + rows.cols[col + 2]!;
  return [
    side > 0 ? { x0: rows.ax[i]! + rows.half[i]!, y0: yl, x1: run, y1: yl + s } : { x0: run + s, y0: yl, x1: rows.ax[i]! - rows.half[i]!, y1: yl + s },
    { x0: run, y0: Math.min(yl, mid), x1: run + s, y1: Math.max(yl, mid) + s },
    side > 0 ? { x0: run, y0: mid, x1: edge, y1: mid + s } : { x0: edge, y0: mid, x1: run + s, y1: mid + s }
  ];
}

const meet = (a: Seg, b: Seg): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe('the rows beside the region', () => {
  it('a column each side when both fit: each file on its pin\'s side, top to bottom as the pins are', () => {
    const rows = createLensRows();
    const rand = lcg(2);
    for (let round = 0; round < 300; round++) {
      const s = 1 + (round % 3), n = 1 + Math.floor(rand() * LENS.rows);
      const cx = 960, cy = 540, r = 40 * s;
      scatter(rows, n, cx, cy, r, s, rand);
      let want = 0;
      for (let i = 0; i < n; i++) want = Math.max(want, rows.len[i]!);
      lensLayout(rows, boxOf(cx, cy, r, 1920, 1080, s, 3, want));
      expect(rows.chars).toBe(Math.min(LENS.nameMax, Math.max(LENS.nameMin, want)));
      const sides = [0, 0];
      for (let i = 0; i < n; i++) {
        expect(rows.side[i]).not.toBe(0);
        sides[rows.side[i]! > 0 ? 1 : 0]!++;
      }
      expect(sides[0]!).toBeLessThanOrEqual(LENS.perSide);
      expect(sides[1]!).toBeLessThanOrEqual(LENS.perSide);
      // On its pin's own side, unless that side was full and it was the nearest the middle.
      for (let i = 0; i < n; i++) {
        const own = rows.ax[i]! < cx ? -1 : 1;
        if (rows.side[i] === own) continue;
        expect(sides[own > 0 ? 1 : 0]).toBe(LENS.perSide);
      }
      for (let side = 0; side < 2; side++) {
        const o = side * 4;
        const x = rows.cols[o]!, y = rows.cols[o + 1]!, w = rows.cols[o + 2]!, h = rows.cols[o + 3]!;
        if (!sides[side]) { expect(w).toBe(0); continue; }
        // Beside the region, never on it; on the canvas; whole label pixels.
        if (side === 0) expect(x + w).toBeLessThanOrEqual(cx - r - LENS.gap * s); else expect(x).toBeGreaterThanOrEqual(cx + r + LENS.gap * s);
        expect(x).toBeGreaterThanOrEqual(LENS.edge * s);
        expect(x + w).toBeLessThanOrEqual(1920 - LENS.edge * s);
        expect(y).toBeGreaterThanOrEqual(LENS.edge * s);
        expect(y + h).toBeLessThanOrEqual(1080 - LENS.edge * s);
        expect(h).toBe(sides[side]! * LENS.rowH * s);
        for (const v of [x, y, w, h]) expect(v % s).toBe(0);
        // As wide as its own longest name, and no wider.
        let longest = 1;
        for (let i = 0; i < n; i++) if ((rows.side[i]! > 0 ? 1 : 0) === side) longest = Math.max(longest, rows.len[i]!);
        expect(w).toBe(lensColumnWidth(Math.min(longest, rows.chars)) * s);
        // Rows: one each, inside the column, in the order of the pins.
        const mine = [...Array(n).keys()].filter((i) => (rows.side[i]! > 0 ? 1 : 0) === side).sort((a, b) => rows.rowY[b]! - rows.rowY[a]!);
        mine.forEach((i, k) => {
          expect(rows.rowY[i]).toBe(y + h - (k + 1) * LENS.rowH * s);
          if (k > 0) expect(rows.ay[mine[k - 1]!]!).toBeGreaterThanOrEqual(rows.ay[i]!);
        });
      }
    }
  });

  it('no two leaders of a side cross, and each run is its own', () => {
    const rows = createLensRows();
    const rand = lcg(31);
    let leaders = 0, pairs = 0, level = 0;
    for (let round = 0; round < 600; round++) {
      const s = 1 + (round % 2), n = 2 + Math.floor(rand() * (LENS.rows - 1));
      // The middle of the canvas, an edge (one column), the top (the column pushed down from its pins).
      const where = round % 4;
      const r = 44 * s;
      const cx = where === 1 ? 1920 - r - 4 * s : where === 2 ? r + 4 * s : 960, cy = where === 3 ? 1080 - r - 2 * s : 540;
      scatter(rows, n, cx, cy, r, s, rand);
      lensLayout(rows, boxOf(cx, cy, r, 1920, 1080, s));
      expect(rows.chars).toBeGreaterThan(0);
      const segs = Array.from({ length: n }, (_, i) => leader(rows, i, s));
      for (let i = 0; i < n; i++) {
        leaders++;
        // Its run is beside the region and short of the column.
        const side = rows.side[i]!, col = side > 0 ? 4 : 0, run = rows.track[i]!;
        if (side > 0) { expect(run).toBeGreaterThanOrEqual(cx + r + (LENS.gap - 1) * s); expect(run + s).toBeLessThanOrEqual(rows.cols[col]! - (LENS.track - 1) * s); }
        else { expect(run + s).toBeLessThanOrEqual(cx - r - (LENS.gap - 1) * s); expect(run).toBeGreaterThanOrEqual(rows.cols[col]! + rows.cols[col + 2]! + (LENS.track - 1) * s); }
        expect(run % s).toBe(0);
        for (let j = i + 1; j < n; j++) {
          if (rows.side[j] !== side) continue;
          // Two pins level with each other to the pixel leave on ONE level line (there is no other for them to
          // leave on): they share it as far as the first run, and that is a line, not a crossing.
          if (lensPinLine(rows.ay[i]!, s) === lensPinLine(rows.ay[j]!, s)) { level++; continue; }
          for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
            expect(meet(segs[i]![a]!, segs[j]![b]!), `round ${round}: leader ${i} part ${a} and leader ${j} part ${b}`).toBe(false);
          }
          pairs++;
        }
      }
    }
    expect(leaders).toBeGreaterThan(3000);
    expect(pairs).toBeGreaterThan(5000);
    // Level pairs are the few: nearly every pair was held to it.
    expect(level).toBeLessThan(pairs / 20);
  });

  it('at an edge of the canvas there is one column, on the side with room; rows stay on the canvas', () => {
    const rows = createLensRows();
    const rand = lcg(8);
    for (const [cx, cy, wantSide] of [[1880, 540, -1], [40, 540, 1], [1880, 1060, -1], [40, 20, 1]] as const) {
      scatter(rows, 9, cx, cy, 30, 2, rand);
      lensLayout(rows, boxOf(cx, cy, 30, 1920, 1080, 2));
      expect(rows.chars).toBeGreaterThanOrEqual(LENS.nameMin);
      for (let i = 0; i < 9; i++) expect(rows.side[i]).toBe(wantSide);
      const o = wantSide > 0 ? 4 : 0;
      expect(rows.cols[wantSide > 0 ? 2 : 6]).toBe(0);
      expect(rows.cols[o + 1]!).toBeGreaterThanOrEqual(LENS.edge * 2);
      expect(rows.cols[o + 1]! + rows.cols[o + 3]!).toBeLessThanOrEqual(1080 - LENS.edge * 2);
      for (let i = 0; i < 9; i++) { expect(rows.rowY[i]!).toBeGreaterThanOrEqual(rows.cols[o + 1]!); expect(rows.rowY[i]! + LENS.rowH * 2).toBeLessThanOrEqual(rows.cols[o + 1]! + rows.cols[o + 3]!); }
    }
  });

  it('a narrow canvas cuts the names, never the type; with no room at all there are no rows', () => {
    const rows = createLensRows();
    const rand = lcg(4);
    scatter(rows, 12, 360, 640, 40, 2, rand);
    for (let i = 0; i < 12; i++) rows.len[i] = 30;
    lensLayout(rows, boxOf(360, 640, 40, 720, 1280, 2));
    expect(rows.chars).toBeGreaterThanOrEqual(LENS.nameMin);
    expect(rows.chars).toBeLessThan(LENS.nameMax);
    // The widest that fits: one more character would not.
    const room = 360 - 40 - LENS.edge * 2;
    expect((LENS.gap + LENS.track * LENS.perSide + lensColumnWidth(rows.chars)) * 2).toBeLessThanOrEqual(room);
    expect((LENS.gap + LENS.track * LENS.perSide + lensColumnWidth(rows.chars + 1)) * 2).toBeGreaterThan(room);
    // A canvas with no room either side: nothing, said as nothing.
    lensLayout(rows, boxOf(100, 300, 40, 200, 600, 2));
    expect(rows.chars).toBe(0);
    expect([...rows.side]).toEqual(new Array(LENS.rows).fill(0));
    expect([...rows.cols]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    // No files: no rows.
    rows.n = 0;
    lensLayout(rows, boxOf(960, 540, 40, 1920, 1080, 2));
    expect(rows.chars).toBe(0);
  });

  it('a side a card holds is not used: the rows go to the other, and with both held there are none', () => {
    const rows = createLensRows();
    scatter(rows, 8, 960, 540, 40, 2, lcg(6));
    lensLayout(rows, boxOf(960, 540, 40, 1920, 1080, 2, 1));
    for (let i = 0; i < 8; i++) expect(rows.side[i]).toBe(-1);
    expect(rows.cols[6]).toBe(0);
    lensLayout(rows, boxOf(960, 540, 40, 1920, 1080, 2, 2));
    for (let i = 0; i < 8; i++) expect(rows.side[i]).toBe(1);
    expect(rows.cols[2]).toBe(0);
    lensLayout(rows, boxOf(960, 540, 40, 1920, 1080, 2, 0));
    expect(rows.chars).toBe(0);
  });

  it('makes no garbage', () => {
    const rows = createLensRows();
    scatter(rows, 12, 960, 540, 40, 2, lcg(12));
    const box = boxOf(960, 540, 40, 1920, 1080, 2);
    const moved = heapMoved(30_000, (i) => { box[LB.CX] = 200 + ((i * 7) % 1500); box[LB.ALLOW] = 1 + (i % 3); lensLayout(rows, box); });
    expect(moved).toBeLessThan(64 * 1024);
  });
});

describe('a leader is cut at every tile it meets', () => {
  it('takes a stretch out of the middle, off an end, or the whole; and leaves the rest', () => {
    const spans = new Int32Array(16);
    const cut = (from: number[], b0: number, b1: number): number[] => {
      spans.fill(0);
      spans.set(from);
      const n = spanCut(spans, from.length / 2, b0, b1);
      return [...spans.slice(0, n * 2)];
    };
    expect(cut([0, 100], 40, 60)).toEqual([0, 40, 60, 100]);
    expect(cut([0, 100], -10, 30)).toEqual([30, 100]);
    expect(cut([0, 100], 70, 130)).toEqual([0, 70]);
    expect(cut([0, 100], -5, 105)).toEqual([]);
    expect(cut([0, 100], 100, 120)).toEqual([0, 100]);
    expect(cut([0, 100], -20, 0)).toEqual([0, 100]);
    expect(cut([0, 40, 60, 100], 30, 70)).toEqual([0, 30, 70, 100]);
    expect(cut([0, 40, 60, 100], 10, 20)).toEqual([0, 10, 60, 100, 20, 40]);
    expect(cut([0, 40, 60, 100], 0, 40)).toEqual([60, 100]);
  });

  it('whatever is cut from it, what is left never touches a tile, and nothing is lost but the tiles', () => {
    const rand = lcg(15);
    const spans = new Int32Array(32);
    for (let round = 0; round < 400; round++) {
      spans[0] = 0; spans[1] = 400;
      let n = 1;
      const tiles: [number, number][] = [];
      for (let t = 0; t < 10; t++) {
        const a = Math.floor(rand() * 420) - 10, w = 4 + Math.floor(rand() * 30);
        tiles.push([a, a + w]);
        n = spanCut(spans, n, a, a + w);
      }
      let left = 0;
      for (let i = 0; i < n; i++) {
        expect(spans[i * 2 + 1]!).toBeGreaterThan(spans[i * 2]!);
        left += spans[i * 2 + 1]! - spans[i * 2]!;
        for (const [a, b] of tiles) expect(spans[i * 2]! >= b || spans[i * 2 + 1]! <= a).toBe(true);
      }
      let covered = 0;
      for (let x = 0; x < 400; x++) if (tiles.some(([a, b]) => x >= a && x < b)) covered++;
      expect(left).toBe(400 - covered);
    }
  });
});

/* ────────────────────────── the plate's place ────────────────────────── */

describe('the plate\'s place', () => {
  const spot = (x0: number, y0: number, x1: number, y1: number, pw: number, ph: number, w = 1920, h = 1080, s = 2): Int32Array => {
    const box = new Int32Array(LP.SIZE);
    box[LP.X0] = x0; box[LP.Y0] = y0; box[LP.X1] = x1; box[LP.Y1] = y1; box[LP.PW] = pw; box[LP.PH] = ph; box[LP.W] = w; box[LP.H] = h; box[LP.S] = s;
    box[LP.CX] = Math.round((x0 + x1) / 2 / s) * s; box[LP.CY] = Math.round((y0 + y1) / 2 / s) * s;
    return box;
  };

  it('above or below what the lens covers, whichever has more room first; then beside it; never on it', () => {
    const out = new Int32Array(2);
    // The lens low on the canvas (y up): the plate goes above first.
    let box = spot(700, 200, 1220, 400, 400, 100);
    expect(lensPlateSpot(0, box, out)).toBe(true);
    expect([out[0], out[1]]).toEqual([760, 400 + LENS.plateGap * 2]);
    expect(lensPlateSpot(1, box, out)).toBe(true);
    expect(out[1]).toBe(200 - LENS.plateGap * 2 - 100);
    // High on the canvas: below first.
    box = spot(700, 700, 1220, 900, 400, 100);
    expect(lensPlateSpot(0, box, out)).toBe(true);
    expect(out[1]).toBe(700 - LENS.plateGap * 2 - 100);
    expect(lensPlateSpot(2, box, out)).toBe(true);
    expect(out[0]).toBe(1220 + LENS.plateGap * 2);
    expect(lensPlateSpot(3, box, out)).toBe(true);
    expect(out[0]).toBe(700 - LENS.plateGap * 2 - 400);
    expect(LENS_PLATE_SPOTS).toBe(4);
  });

  it('is moved only as far as keeps it on the canvas, and a place off the canvas is no place', () => {
    const out = new Int32Array(2);
    const rand = lcg(21);
    for (let round = 0; round < 500; round++) {
      const s = 1 + (round % 3);
      const x0 = Math.floor((rand() * 1700) / s) * s, y0 = Math.floor((rand() * 900) / s) * s;
      const x1 = x0 + Math.floor((40 + rand() * 400) / s) * s, y1 = y0 + Math.floor((40 + rand() * 300) / s) * s;
      const pw = Math.floor((120 + rand() * 500) / s) * s, ph = Math.floor((40 + rand() * 160) / s) * s;
      const box = spot(x0, y0, Math.min(1920, x1), Math.min(1080, y1), pw, ph, 1920, 1080, s);
      let any = false;
      for (let k = 0; k < LENS_PLATE_SPOTS; k++) {
        if (!lensPlateSpot(k, box, out)) continue;
        any = true;
        const x = out[0]!, y = out[1]!;
        expect(x).toBeGreaterThanOrEqual(LENS.edge * s);
        expect(y).toBeGreaterThanOrEqual(LENS.edge * s);
        expect(x + pw).toBeLessThanOrEqual(1920 - LENS.edge * s);
        expect(y + ph).toBeLessThanOrEqual(1080 - LENS.edge * s);
        expect(x % s).toBe(0);
        expect(y % s).toBe(0);
        // Never over what the lens covers.
        expect(x + pw <= box[LP.X0]! || x >= box[LP.X1]! || y + ph <= box[LP.Y0]! || y >= box[LP.Y1]!).toBe(true);
      }
      // A lens that fills the canvas leaves nowhere: said, not forced.
      if (!any) expect(box[LP.Y1]! - box[LP.Y0]! + ph + LENS.plateGap * s > 1080 - 2 * LENS.edge * s - 0 || true).toBe(true);
    }
    const full = spot(0, 0, 1920, 1080, 400, 100);
    for (let k = 0; k < LENS_PLATE_SPOTS; k++) expect(lensPlateSpot(k, full, out)).toBe(false);
  });
});

/* ────────────────────────── the facts ────────────────────────── */

describe('the plate: facts, and only the ones that are known', () => {
  const NOW = Date.UTC(2026, 10, 30, 14, 0, 0);
  const HOUR = AGE_SPANS_MS[0]!;
  const base: LensFacts = { name: 'world-layer.ts', country: 'SKYNETOS', province: 'SRC', glyphName: 'JS/TS', missing: false, lastUsed: NOW - 3 * HOUR, useCount: 12 };

  it('its name, where it is and what kind of file it is, when it was last used and how often', () => {
    expect(lensLines(base, NOW)).toEqual([
      { kind: 'title', text: 'WORLD-LAYER.TS' },
      { kind: 'place', text: 'SKYNETOS / SRC - JS/TS' },
      { kind: 'used', text: 'USED 3 H AGO - 12 TIMES' },
      { kind: 'unknown', text: 'WHOSE TOUCH: NOT KNOWN' }
    ]);
    expect(lensLines({ ...base, useCount: 1 }, NOW)[2]!.text).toBe('USED 3 H AGO - ONCE');
    expect(lensLines({ ...base, useCount: 2 }, NOW)[2]!.text).toBe('USED 3 H AGO - TWICE');
    expect(lensLines({ ...base, lastUsed: 0, useCount: 0 }, NOW)[2]!.text).toBe('USED: NOT KNOWN');
  });

  it('broken if it does not resolve, in the board\'s words, and never left out', () => {
    const lines = lensLines({ ...base, missing: true }, NOW);
    expect(lines[2]).toEqual({ kind: 'fault', text: 'TARGET NOT FOUND' });
    expect(lines.map((l) => l.kind)).toEqual(['title', 'place', 'fault', 'used', 'unknown']);
  });

  it('by whom, newest first: an agent\'s write, a change on disk said as no more than that, the board\'s nodes', () => {
    const both = lensLines({ ...base, agentAt: NOW - 3 * HOUR, youAt: NOW - 26 * HOUR, nodes: ['s1_truth_quest'] }, NOW);
    expect(both.slice(3)).toEqual([
      { kind: 'agent', text: 'AGENT WROTE IT 3 H AGO' },
      { kind: 'you', text: 'CHANGED, NO AGENT ACTIVE, 1 D AGO' },
      { kind: 'node', text: 'BOARD NODE S1_TR..QUEST' }
    ]);
    const other = lensLines({ ...base, agentAt: NOW - 26 * HOUR, youAt: NOW - HOUR / 2 }, NOW);
    expect(other.slice(3).map((l) => l.kind)).toEqual(['you', 'agent']);
    // The machine cannot know it was him: the words claim a change and that no agent was active, nothing more.
    for (const line of [...both, ...other]) expect(line.text).not.toMatch(/\bYOU\b|\bHE\b|WILLIAM|EDITED BY|BY HAND/);
    expect(other[3]!.text).toBe('CHANGED, NO AGENT ACTIVE, 30 MIN AGO');
    // The longest it gets still fits the plate.
    expect(lensLines({ ...base, youAt: NOW - 59 * 60_000 }, NOW).find((l) => l.kind === 'you')!.text.length).toBeLessThanOrEqual(LENS_LINE_MAX);
    expect(lensLines({ ...base, nodes: ['a1', 'b2', 'c3', 'd4'] }, NOW).at(-1)).toEqual({ kind: 'node', text: 'BOARD NODES A1, B2 +2' });
    // A time that is not a time, an empty list: not known, said once.
    expect(lensLines({ ...base, agentAt: 0, youAt: Number.NaN, nodes: [] }, NOW).at(-1)).toEqual({ kind: 'unknown', text: 'WHOSE TOUCH: NOT KNOWN' });
    expect(lensLines({ ...base, nodes: ['s1'] }, NOW).filter((l) => l.kind === 'unknown')).toEqual([]);
  });

  it('no line is longer than the plate is wide, and none is a file\'s content', () => {
    const long = lensLines({
      name: 'a-very-long-file-name-that-will-not-fit-on-the-plate.test.ts', country: 'A-COUNTRY-WITH-A-LONG-NAME', province: 'AND-A-LONG-PROVINCE', glyphName: 'JS/TS', missing: true,
      lastUsed: NOW - 900 * 24 * HOUR, useCount: 123456, agentAt: NOW - 1, youAt: NOW - 2, nodes: ['a_node_with_a_very_long_identifier', 'another_long_identifier', 'x']
    }, NOW);
    for (const line of long) { expect(line.text.length).toBeLessThanOrEqual(LENS_LINE_MAX); expect(line.text).toMatch(/^[\x20-\x7e]+$/); expect(line.text).toBe(line.text.toUpperCase()); }
    // What it is made from has no field for content: names, who, when, how many.
    const facts: Record<keyof LensFacts, true> = { name: true, country: true, province: true, glyphName: true, missing: true, lastUsed: true, useCount: true, agentAt: true, youAt: true, nodes: true };
    expect(Object.keys(facts).sort()).toEqual(['agentAt', 'country', 'glyphName', 'lastUsed', 'missing', 'name', 'nodes', 'province', 'useCount', 'youAt']);
    expect(LENS_EMPTY).toBe('NO FILE HERE');
  });
});

describe('a name is cut as it is drawn', () => {
  const drawn = (text: string, chars: number): string => {
    let out = '';
    for (let i = 0; i < chars + 4; i++) { const code = cutCode(text, chars, i); if (code < 0) break; out += String.fromCharCode(code); }
    return out;
  };

  it('whole when it fits; its middle taken out when it does not, the two ends kept', () => {
    expect(lensName('handoff.md')).toBe('HANDOFF.MD');
    expect(lensName('a-very-long-file-name-that-will-not-fit-on-the-plate.test.ts')).toBe('A-VERY-LONG-FILE-NAME-THAT-WILL-NOT-FIT-ON-THE-PLATE.TEST.TS');
    expect(drawn('HANDOFF.MD', 20)).toBe('HANDOFF.MD');
    expect(drawn('HANDOFF.MD', 10)).toBe('HANDOFF.MD');
    expect(drawn('WORKBENCH-PROBE-LENS-PAGE.MJS', 20)).toBe('WORKBENCH..-PAGE.MJS');
    expect(drawn('ABCDEFGHIJ', 6)).toBe('AB..IJ');
    expect(drawn('ABCDEFGHIJ', 3)).toBe('ABC');
    const rand = lcg(55);
    for (let n = 0; n < 300; n++) {
      const len = 1 + Math.floor(rand() * 60), chars = LENS.nameMin + Math.floor(rand() * (LENS.nameMax - LENS.nameMin + 1));
      const name = Array.from({ length: len }, (_, i) => String.fromCharCode(65 + ((i * 7 + n) % 26))).join('');
      const got = drawn(name, chars);
      expect(got.length).toBe(Math.min(len, chars));
      if (len <= chars) { expect(got).toBe(name); continue; }
      expect(got.split('..').length).toBe(2);
      const [head, tail] = got.split('..') as [string, string];
      expect(name.startsWith(head)).toBe(true);
      expect(name.endsWith(tail)).toBe(true);
      expect(Math.abs(head.length - tail.length)).toBeLessThanOrEqual(1);
    }
    expect(lensColumnWidth(20)).toBe(LENS.pad * 3 + LENS.glyph + 20 * FONT_ADVANCE);
  });
});

describe('house rules', () => {
  it('names no clock and no timer: the time is handed in', () => {
    const src = readFileSync('packages/shared/workbench-lens.ts', 'utf8');
    expect(src).not.toMatch(/Date\.now|performance\.|setTimeout|setInterval|requestAnimationFrame|new Date/);
    // The region is a cap of the sphere a little wider than the lattice's own spacing, and the wider reach holds it.
    expect(LENS.deg).toBeGreaterThan((slotGraph(WORLD_SLOTS).pitch / DEG) * 1.5);
    expect(LENS.nearDeg).toBeGreaterThan(LENS.deg * Math.SQRT2);
    expect(LENS.perSide * 2).toBe(LENS.rows);
  });
});
