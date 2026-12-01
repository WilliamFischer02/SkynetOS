/**
 * THE LENS (docs/14-WORKBENCH-IDEAS.md § 6, ranked first, approved 2026-11-30): a region round where
 * the ray meets the wall in which every pin can be READ. This file is its arithmetic; the drawing is
 * src/renderer/hologram/lens-layer.ts, inside the world layer.
 *
 * WHAT IT IS.
 *   the region   every slot within `LENS.deg` of where the ray lands: a cap of the sphere, so it is a
 *                place on the wall, the same size in files wherever it is and however large the
 *                sphere. At 4,096 slots it never holds more than twelve (tested, over the whole
 *                lattice), which is why there are twelve rows: nothing inside it goes unnamed.
 *   the rows     each file in the region, named beside the region: its glyph at twice the wall's
 *                size, its name in whole-pixel type, tied to its pin by a line with right-angle
 *                bends that passes BEHIND every pin it meets (it is cut at each tile).
 *   the plate    for the one file under the ray, the facts that are known: its name and place, what
 *                kind of file it is, when it was last used, by whom, how often, and that it is
 *                broken if it does not resolve. Never its content.
 *
 * WHY THE WALL IS NOT MAGNIFIED. A lens that enlarges the wall itself must either cover the pins round
 * the one it enlarges, or push them aside. Covering hides what is under it. Pushing aside (a
 * fisheye) squeezes the pins at the rim into points, so they are LESS readable than without it,
 * moves every tile off its own cell, border and selection ring (those are drawn by the globe, not by
 * this layer), and makes the thing aimed at slide away as the ray comes near, three times as far as
 * a hand's own tremor. So the wall stays exactly where it is, nothing on it is covered, and the
 * magnified glyph and the name are drawn BESIDE the region, tied to their pin. "Falloff" is then
 * what it should be: how strongly a file is drawn by how far it is from the middle (`lensFalloff`).
 *
 * IT FOLLOWS THE RAY as a critically damped spring on the Workbench's one clock (workbench-sim.ts):
 * `lensFollow` runs whole steps of that clock and blends the last two, so pausing, slowing and
 * scrubbing the simulation hold the lens with everything else, and reduced motion makes it a cut.
 *
 * Pure. No clock is read here and nothing is drawn. Everything the frame loop calls takes arrays and
 * whole numbers and writes into arrays made once: a fraction handed to a function is put in a box.
 */
import { cornerGradient } from './holo-reaction.js';
import { ORB_EYE_Z, ORB_FIELD, type OrbDrive } from './orb.js';
import { agoWords } from './workbench-age.js';
import { FONT_ADVANCE, LABEL_MAX, fitLabel, tileLabel } from './workbench-icons.js';
import { WB_STEP_MS } from './workbench-sim.js';
import type { SlotGraph } from './workbench-slots.js';

export const LENS = Object.freeze({
  /** The region: every slot within this many degrees of arc of where the ray lands. */
  deg: 5.5,
  /** Rows of names. The region never holds more files than this at 4,096 slots. */
  rows: 12,
  /**
   * NEAR the region: every slot within this many degrees is found too, and as many kept. They get no
   * row; they are the tiles a leader passes on its way out, and it is cut at each of them.
   */
  nearDeg: 9,
  near: 40,
  /** With a column on each side, the most rows either holds. */
  perSide: 6,
  /** The spring is within 1 % of where the ray is after this long. */
  settleMs: 180,
  /** A gap in the clock longer than this (the first frame, a scrub, a clock put back) is a cut, not a flight. */
  snapMs: 250,
  /** Twelfths of a second the ring takes to open, a third of its size each. It closes in one. */
  ringSteps: 3,
  /** Twelfths of a second a name is a half-dither of itself before it is whole (docs/14-IDEAS § 3). */
  nameSteps: 1,
  /** A row, in the label's own pixels (each `s` device pixels): its height, its glyph's side, the space between its parts. */
  rowH: 16,
  glyph: 14,
  pad: 3,
  /** The longest and the shortest a name may be cut to, characters. */
  nameMax: 26,
  nameMin: 8,
  /** From the region's edge to the first leader's upright run, and from one run to the next, label pixels. */
  gap: 5,
  track: 3,
  /** Kept clear at the canvas's edge, and between the lens and its plate, label pixels. */
  edge: 2,
  plateGap: 4,
  /** The ring on the wall: its light, the four arcs it is made of, and the chords in each. */
  ringWeight: 0.62,
  arcDeg: 58,
  arcChords: 6
});

/** Stepped things change twelve times a second (docs/02; docs/14-IDEAS rule 5). */
export const LENS_FPS = 12;
/** The step a time on the clock falls in. */
export const lensTick = (ms: number): number => Math.floor((Math.max(0, ms) * LENS_FPS) / 1000);

const DEG = Math.PI / 180;

/* ────────────────────────── following the ray ────────────────────────── */

/** Where each number of the spring's state is. */
export const LS = Object.freeze({
  /** In: the clock's reading, ms, and where the ray is (NDC). Written by the caller before `lensFollow`. */
  NOW: 0, TO_X: 1, TO_Y: 2,
  /** Out: where the lens is drawn this frame (NDC): the last two steps blended by the remainder. */
  X: 3, Y: 4,
  /** The state: the last step, its velocity, the step before it, the clock it has run to, the remainder, alive. */
  CX: 5, CY: 6, VX: 7, VY: 8, PX: 9, PY: 10, T: 11, ACC: 12, LIVE: 13,
  SIZE: 14
});

export function createLensSpring(): Float64Array { return new Float64Array(LS.SIZE); }

/** Critically damped: within 1 % of the target when omega * t = 6.64 (workbench-sim.ts). */
const OMEGA = 6.64 / (LENS.settleMs / 1000);
const STEP_S = WB_STEP_MS / 1000;
const DECAY = Math.exp(-OMEGA * STEP_S);
/** A spring this close to the ray, and this slow, IS at the ray: rest is exact. */
const REST_X = 1e-6;
const REST_V = 1e-5;

/**
 * Move the lens toward the ray, on the clock in `s[LS.NOW]`. `cut` (1) puts it there at once: the
 * lens has just been turned on, or motion is reduced. Runs the whole steps of `WB_STEP_MS` that have
 * passed since the last call and blends the last two, so a frame at any rate moves it as far.
 * A clock that has not moved moves nothing. Returns the steps run.
 */
export function lensFollow(s: Float64Array, cut: number): number {
  const now = s[LS.NOW]!, tx = s[LS.TO_X]!, ty = s[LS.TO_Y]!;
  const dt = now - s[LS.T]!;
  s[LS.T] = now;
  if (cut === 1 || s[LS.LIVE] !== 1 || !(dt >= 0) || dt > LENS.snapMs) {
    s[LS.CX] = tx; s[LS.CY] = ty; s[LS.PX] = tx; s[LS.PY] = ty; s[LS.X] = tx; s[LS.Y] = ty;
    s[LS.VX] = 0; s[LS.VY] = 0; s[LS.ACC] = 0; s[LS.LIVE] = 1;
    return 0;
  }
  let acc = s[LS.ACC]! + dt;
  let ran = 0;
  while (acc >= WB_STEP_MS) {
    acc -= WB_STEP_MS;
    ran++;
    for (let a = 0; a < 2; a++) {
      const to = a === 0 ? tx : ty;
      const x = s[LS.CX + a]!, v = s[LS.VX + a]!;
      s[LS.PX + a] = x;
      const d = x - to;
      if (d === 0 && v === 0) continue;
      const c = v + OMEGA * d;
      let nx = to + (d + c * STEP_S) * DECAY;
      let nv = (v - c * OMEGA * STEP_S) * DECAY;
      if (Math.abs(nx - to) < REST_X && Math.abs(nv) < REST_V) { nx = to; nv = 0; }
      s[LS.CX + a] = nx;
      s[LS.VX + a] = nv;
    }
  }
  s[LS.ACC] = acc;
  const share = acc / WB_STEP_MS;
  s[LS.X] = s[LS.PX]! + (s[LS.CX]! - s[LS.PX]!) * share;
  s[LS.Y] = s[LS.PY]! + (s[LS.CY]! - s[LS.PY]!) * share;
  return ran;
}

/* ────────────────────────── falloff ────────────────────────── */

/**
 * How strongly a file is drawn by where it is in the region: `t` is its distance from the middle as a
 * share of the region's reach. 1 at the middle, 0 at the edge and beyond, level at both ends.
 */
export function lensFalloff(t: number): number {
  if (!(t > 0)) return 1;
  if (t >= 1) return 0;
  return 1 - t * t * (3 - 2 * t);
}

/** The three strengths a row is drawn in: 2 the middle of the region, 1 its body, 0 its rim. Steps, never a fade. */
export function lensStrength(t: number): number {
  const w = lensFalloff(t);
  return w >= 0.7 ? 2 : w >= 0.1 ? 1 : 0;
}

/* ────────────────────────── what is inside ────────────────────────── */

/**
 * The files inside the region round a direction, nearest first, WITHOUT reading every slot: a walk
 * down the lattice's graph from where the lens last was to the slot nearest the direction, then
 * outward from it through the slots that are inside (on a Delaunay graph every slot inside a cap is
 * joined to the cap's nearest slot through slots inside it). A few dozen dot products whatever the
 * globe holds; test/workbench-lens.test.ts holds the answer equal to reading all 4,096.
 */
export class LensSet {
  /** The files found, nearest first: their slots. The first `inside` are in the region; the rest are only near it. */
  readonly slots: Int32Array;
  /** By the same order: how far each is from the middle, as a share of the REGION's reach (over 1: near it, not in it). */
  readonly t: Float32Array;
  /** By the same order: `lensStrength` of that, 2 the middle, 1 the body, 0 the rim. A whole number, so the frame loop hands no fraction about. */
  readonly strength: Uint8Array;
  /** How many were found, in the region and near it. */
  count = 0;
  /** How many of them are inside the region and have a row: never more than `LENS.rows`. */
  inside = 0;
  /** Files inside the region that had no row left: the farthest. None, at 4,096 slots. */
  dropped = 0;
  /** The slot nearest the direction, taken or not. */
  nearest = -1;
  /** The region's reach, radians, and the wider one files are looked for in. */
  readonly reach: number;
  readonly wide: number;
  private readonly cosReach: number;
  private readonly cosAt: Float64Array;
  private readonly mark: Uint32Array;
  private readonly queue: Int32Array;
  private stamp = 0;

  constructor(readonly graph: SlotGraph, deg: number = LENS.deg, nearDeg: number = LENS.nearDeg, keep: number = LENS.near) {
    this.reach = deg * DEG;
    this.wide = Math.max(deg, nearDeg) * DEG;
    this.cosReach = Math.cos(this.wide);
    const size = Math.max(keep, LENS.rows);
    this.slots = new Int32Array(size);
    this.t = new Float32Array(size);
    this.strength = new Uint8Array(size);
    this.cosAt = new Float64Array(size);
    this.mark = new Uint32Array(graph.n);
    this.queue = new Int32Array(Math.min(graph.n, 512));
  }

  /**
   * Fill `slots` for the unit direction `dir` (the body's frame): the slots `taken[slot] >= 0` within
   * the wider reach, nearest first, and say how many of them are in the region. Returns that number.
   */
  collect(dir: ArrayLike<number>, taken: ArrayLike<number>): number {
    const g = this.graph;
    const p = g.xyz;
    const x = dir[0]!, y = dir[1]!, z = dir[2]!;
    let at = this.nearest >= 0 && this.nearest < g.n ? this.nearest : Math.max(0, Math.min(g.n - 1, Math.round(((1 - y) * g.n - 1) / 2)));
    let near = p[at * 3]! * x + p[at * 3 + 1]! * y + p[at * 3 + 2]! * z;
    for (;;) {
      let to = at;
      for (let k = g.nbrStart[at]!; k < g.nbrStart[at + 1]!; k++) {
        const j = g.nbr[k]!;
        const d = p[j * 3]! * x + p[j * 3 + 1]! * y + p[j * 3 + 2]! * z;
        if (d > near) { near = d; to = j; }
      }
      if (to === at) break;
      at = to;
    }
    this.nearest = at;
    this.count = 0;
    this.inside = 0;
    this.dropped = 0;
    if (++this.stamp === 0xffffffff) { this.mark.fill(0); this.stamp = 1; }
    const stamp = this.stamp;
    const cos = this.cosReach;
    const queue = this.queue;
    let head = 0, tail = 0;
    this.mark[at] = stamp;
    if (near >= cos) {
      queue[tail++] = at;
      if (taken[at]! >= 0) this.put(at, near);
    }
    while (head < tail) {
      const s = queue[head++]!;
      for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
        const j = g.nbr[k]!;
        if (this.mark[j] === stamp) continue;
        this.mark[j] = stamp;
        const d = p[j * 3]! * x + p[j * 3 + 1]! * y + p[j * 3 + 2]! * z;
        if (d < cos) continue;
        if (tail < queue.length) queue[tail++] = j;
        if (taken[j]! >= 0) this.put(j, d);
      }
    }
    let inside = 0;
    for (let i = 0; i < this.count; i++) {
      const c = this.cosAt[i]!;
      const t = Math.acos(c > 1 ? 1 : c) / this.reach;
      this.t[i] = t;
      // `lensStrength`, written out: this is the frame loop.
      const w = t >= 1 ? 0 : 1 - t * t * (3 - 2 * t);
      this.strength[i] = w >= 0.7 ? 2 : w >= 0.1 ? 1 : 0;
      if (t <= 1) inside++;
    }
    // Nearest first, so the region's files are the first of them; past the last row, the farthest go without one.
    this.dropped = inside > LENS.rows ? inside - LENS.rows : 0;
    this.inside = inside - this.dropped;
    return this.inside;
  }

  /** Slot `slot`, at cosine `cos` from the middle, into its place: nearest first, and of two equally near the lower slot. */
  private put(slot: number, cos: number): void {
    const slots = this.slots, at = this.cosAt;
    let n = this.count;
    if (n === slots.length) {
      // No room left: it takes a place only from a file that is farther.
      if (!(cos > at[n - 1]! || (cos === at[n - 1]! && slot < slots[n - 1]!))) return;
      n--;
    }
    let i = n;
    while (i > 0 && (at[i - 1]! < cos || (at[i - 1]! === cos && slots[i - 1]! > slot))) { at[i] = at[i - 1]!; slots[i] = slots[i - 1]!; i--; }
    at[i] = cos;
    slots[i] = slot;
    this.count = n + 1;
  }
}

/* ────────────────────────── the ring on the wall ────────────────────────── */

/** Where each number of the ring's geometry is: the middle of the region and two directions across it, unit, in the body's frame. */
export const LG = Object.freeze({ L: 0, U: 3, V: 6, SIZE: 9 });

/**
 * The region's own axes from three directions on the wall: `geo[LG.L]` where the lens is (already
 * written), `right` and `up` a little to its right and above it AS SEEN. `geo[LG.U]` and `geo[LG.V]`
 * become unit, square to the middle and to each other, pointing right and up on the picture, so the
 * ring's gaps stay at its sides whichever way the globe is turned. False when the three are one point.
 */
export function lensBasis(geo: Float64Array, right: ArrayLike<number>, up: ArrayLike<number>): boolean {
  const lx = geo[0]!, ly = geo[1]!, lz = geo[2]!;
  let k = right[0]! * lx + right[1]! * ly + right[2]! * lz;
  let ux = right[0]! - k * lx, uy = right[1]! - k * ly, uz = right[2]! - k * lz;
  let l = Math.sqrt(ux * ux + uy * uy + uz * uz);
  if (!(l > 1e-9)) return false;
  ux /= l; uy /= l; uz /= l;
  k = up[0]! * lx + up[1]! * ly + up[2]! * lz;
  const m = up[0]! * ux + up[1]! * uy + up[2]! * uz;
  let vx = up[0]! - k * lx - m * ux, vy = up[1]! - k * ly - m * uy, vz = up[2]! - k * lz - m * uz;
  l = Math.sqrt(vx * vx + vy * vy + vz * vz);
  if (!(l > 1e-9)) return false;
  vx /= l; vy /= l; vz /= l;
  geo[LG.U] = ux; geo[LG.U + 1] = uy; geo[LG.U + 2] = uz;
  geo[LG.V] = vx; geo[LG.V + 1] = vy; geo[LG.V + 2] = vz;
  return true;
}

/** Vertices a ring is: four arcs of `arcChords` chords, two ends each. Four floats a vertex (x, y, z, weight). */
export const LENS_RING_VERTS = 4 * LENS.arcChords * 2;

/** The arcs' points round the ring, as cosines and sines: four arcs, each centred on a diagonal, so the sides stay open for the leaders. */
const ARC_COS = new Float64Array(4 * (LENS.arcChords + 1));
const ARC_SIN = new Float64Array(4 * (LENS.arcChords + 1));
for (let a = 0; a < 4; a++) {
  for (let i = 0; i <= LENS.arcChords; i++) {
    const phi = (45 + a * 90 - LENS.arcDeg / 2 + (LENS.arcDeg * i) / LENS.arcChords) * DEG;
    ARC_COS[a * (LENS.arcChords + 1) + i] = Math.cos(phi);
    ARC_SIN[a * (LENS.arcChords + 1) + i] = Math.sin(phi);
  }
}
/** The ring's reach by how far it has opened, 0..`ringSteps` thirds: its sine and cosine. */
const OPEN_SIN = new Float64Array(LENS.ringSteps + 1);
const OPEN_COS = new Float64Array(LENS.ringSteps + 1);
for (let k = 0; k <= LENS.ringSteps; k++) { OPEN_SIN[k] = Math.sin((LENS.deg * DEG * k) / LENS.ringSteps); OPEN_COS[k] = Math.cos((LENS.deg * DEG * k) / LENS.ringSteps); }

/**
 * The ring as line segments ON the sphere (the body's frame, unit, a weight a vertex) into `out`:
 * four arcs at the region's edge, `open` thirds of the way out (0: nothing). Returns the vertices
 * written. It is drawn under the tiles, so it never covers a pin.
 */
export function lensRing(geo: Float64Array, open: number, out: Float32Array): number {
  if (open <= 0) return 0;
  const k = open > LENS.ringSteps ? LENS.ringSteps : open;
  const sa = OPEN_SIN[k]!, ca = OPEN_COS[k]!;
  const lx = geo[0]!, ly = geo[1]!, lz = geo[2]!;
  const ux = geo[LG.U]!, uy = geo[LG.U + 1]!, uz = geo[LG.U + 2]!;
  const vx = geo[LG.V]!, vy = geo[LG.V + 1]!, vz = geo[LG.V + 2]!;
  let at = 0;
  const per = LENS.arcChords + 1;
  for (let a = 0; a < 4; a++) {
    for (let i = 0; i < LENS.arcChords; i++) {
      for (let e = 0; e < 2; e++) {
        const c = ARC_COS[a * per + i + e]!, s = ARC_SIN[a * per + i + e]!;
        out[at++] = ca * lx + sa * (c * ux + s * vx);
        out[at++] = ca * ly + sa * (c * uy + s * vy);
        out[at++] = ca * lz + sa * (c * uz + s * vz);
        out[at++] = LENS.ringWeight;
      }
    }
  }
  return at / 4;
}

/** The point of the region's edge toward `quarter` (0 right, 1 up, 2 left, 3 down, as seen) into `out`: for measuring the ring on the picture. */
export function lensEdge(geo: Float64Array, quarter: number, out: Float64Array): void {
  const sa = OPEN_SIN[LENS.ringSteps]!, ca = OPEN_COS[LENS.ringSteps]!;
  const c = quarter === 0 ? 1 : quarter === 2 ? -1 : 0;
  const s = quarter === 1 ? 1 : quarter === 3 ? -1 : 0;
  for (let i = 0; i < 3; i++) out[i] = ca * geo[i]! + sa * (c * geo[LG.U + i]! + s * geo[LG.V + i]!);
}

/* ────────────────────────── where a tile is: the wall's own movement ────────────────────────── */

/** Where each number of `wallShift`'s array is. */
export const WS = Object.freeze({
  /** In: the point of the unit sphere, in the body's frame as it is DRAWN (its x already flipped inside the globe). */
  N: 0,
  /** In: the same point turned by the globe's orientation (the frame the eye is in). */
  V: 3,
  /** Out: how far the orb moves it along its own radius, as a share of the radius. */
  OUT: 6,
  /** Scratch: a point for the noise, and the noise there. */
  P: 7, NOISE: 10,
  SIZE: 11
});

/** The twelve cube-edge gradients of simplex noise (holo-reaction.ts `GRAD3`). */
const GRAD = new Float64Array([1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1]);
const F3 = 1 / 3;
const G3 = 1 / 6;

/** holo-reaction.ts `simplex3` at `io[WS.P..]`, into `io[WS.NOISE]`: the same arithmetic, on an array. */
function noiseInto(io: Float64Array): void {
  const x = io[WS.P]!, y = io[WS.P + 1]!, z = io[WS.P + 2]!;
  const s = (x + y + z) * F3;
  const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
  const t = (i + j + k) * G3;
  const x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
  let i1 = 0, j1 = 0, k1 = 0, i2 = 0, j2 = 0, k2 = 0;
  if (x0 >= y0) {
    if (y0 >= z0) { i1 = 1; i2 = 1; j2 = 1; }
    else if (x0 >= z0) { i1 = 1; i2 = 1; k2 = 1; }
    else { k1 = 1; i2 = 1; k2 = 1; }
  } else if (y0 < z0) { k1 = 1; j2 = 1; k2 = 1; }
  else if (x0 < z0) { j1 = 1; j2 = 1; k2 = 1; }
  else { j1 = 1; i2 = 1; j2 = 1; }
  let sum = 0;
  for (let c = 0; c < 4; c++) {
    const di = c === 0 ? 0 : c === 1 ? i1 : c === 2 ? i2 : 1, dj = c === 0 ? 0 : c === 1 ? j1 : c === 2 ? j2 : 1, dk = c === 0 ? 0 : c === 1 ? k1 : c === 2 ? k2 : 1;
    const cx = x0 - di + c * G3, cy = y0 - dj + c * G3, cz = z0 - dk + c * G3;
    const fall = 0.6 - cx * cx - cy * cy - cz * cz;
    if (fall <= 0) continue;
    const g = cornerGradient(i + di, j + dj, k + dk) * 3;
    const f2 = fall * fall;
    sum += f2 * f2 * (GRAD[g]! * cx + GRAD[g + 1]! * cy + GRAD[g + 2]! * cz);
  }
  const v = 32 * sum;
  io[WS.NOISE] = v > 1 ? 1 : v < -1 ? -1 : v;
}

/**
 * How far the orb moves a point of the wall along its radius this frame: orb.ts `orbDisplacement`,
 * the same arithmetic (test/workbench-lens.test.ts holds the two equal), written on an array. That
 * one takes and returns fractions, and a fraction handed to a function is put in a box on the heap:
 * fourteen of them a point. The lens asks where forty tiles are every frame, so it asks here.
 */
export function wallShift(io: Float64Array, d: Readonly<OrbDrive>): void {
  const n0 = io[WS.N]!, n1 = io[WS.N + 1]!, n2 = io[WS.N + 2]!;
  // JARVIS's twist: the field turned about the pole, by more the further from the equator.
  const a = d.twist * n1;
  const c = Math.cos(a), s = Math.sin(a);
  const qx = c * n0 + s * n2, qy = n1, qz = -s * n0 + c * n2;
  const lo = ORB_FIELD.lowFreq, mid = ORB_FIELD.midFreq, fine = ORB_FIELD.fineFreq;
  io[WS.P] = qx * lo; io[WS.P + 1] = qy * lo; io[WS.P + 2] = qz * lo + d.t;
  noiseInto(io);
  let field = d.amp * io[WS.NOISE]!;
  io[WS.P] = qx * mid + 17.1; io[WS.P + 1] = qy * mid; io[WS.P + 2] = qz * mid - 1.3 * d.t;
  noiseInto(io);
  field += d.turb * io[WS.NOISE]!;
  // Every bump out (JARVIS) or in (the microphone).
  const b = Math.max(-1, Math.min(1, d.bias));
  field += (Math.abs(field) * Math.sign(b) - field) * Math.abs(b);
  io[WS.P] = n0 * fine; io[WS.P + 1] = n1 * fine + d.fineT; io[WS.P + 2] = n2 * fine;
  noiseInto(io);
  field += d.fine * io[WS.NOISE]!;
  // The silhouette drawn in at the limb (orb.ts `orbLimb`).
  const v0 = io[WS.V]!, v1 = io[WS.V + 1]!, v2 = io[WS.V + 2]!;
  const ex = -v0, ey = -v1, ez = ORB_EYE_Z - v2;
  const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
  const nl = Math.sqrt(v0 * v0 + v1 * v1 + v2 * v2) || 1;
  const facing = 1 - Math.abs((v0 * ex + v1 * ey + v2 * ez) / (el * nl));
  const limb = facing > 0 ? (facing < 1 ? facing : 1) : 0;
  io[WS.OUT] = field - d.pull * limb * limb;
}

/* ────────────────────────── the rows beside it ────────────────────────── */

export interface LensRows {
  /** How many files there are rows for. They are in the set's order, nearest first. */
  n: number;
  /** In: where each file's tile is on the canvas (device pixels, y up), half its side, and how many characters its name has. */
  ax: Int32Array;
  ay: Int32Array;
  half: Int32Array;
  len: Int32Array;
  /** Out: -1 a row in the left column, 1 in the right, 0 none (there was no room for a column). */
  side: Int8Array;
  /** Out: the bottom of its row. */
  rowY: Int32Array;
  /** Out: the x of its leader's upright run (the run is `s` wide, from there to the right). */
  track: Int32Array;
  /** Out: the two columns, left then right: x, y (bottom), w, h. A column that is not there has w 0. Each is as wide as its own longest name. */
  cols: Int32Array;
  /** Out: the characters a name has room for (a longer one is cut to it). 0: no column fits. */
  chars: number;
  /** Scratch: the rows of one side, top to bottom. */
  order: Int32Array;
}

export function createLensRows(): LensRows {
  const n = LENS.rows;
  return { n: 0, ax: new Int32Array(n), ay: new Int32Array(n), half: new Int32Array(n), len: new Int32Array(n), side: new Int8Array(n), rowY: new Int32Array(n), track: new Int32Array(n), cols: new Int32Array(8), chars: 0, order: new Int32Array(n) };
}

/** Where each number of `lensLayout`'s box is. Device pixels, y up, every one a whole multiple of `S`. */
export const LB = Object.freeze({
  /** The lens's middle, and how far it reaches from it on the canvas (the ring, and every tile inside it). */
  CX: 0, CY: 1, R: 2,
  /** The canvas, and the label's pixel. */
  W: 3, H: 4, S: 5,
  /** Which columns may be used: 1 the left, 2 the right, 3 both. A side a card holds is not allowed. */
  ALLOW: 6,
  /** The characters the longest name has. */
  WANT: 7,
  SIZE: 8
});

/**
 * A leader's two level lines, each `s` thick: where it leaves its pin (the pin's middle, on the
 * label's pixel grid) and where it meets its row (the row's middle). The layout deals the runs by
 * these, and the layer draws by these: the same two numbers.
 */
export const lensPinLine = (ay: number, s: number): number => Math.floor(ay / s) * s;
export const lensRowLine = (rowY: number, s: number): number => rowY + (LENS.rowH / 2 - 1) * s;

/** A column's width for names of `chars` characters, label pixels: a margin, the glyph, the name, a margin. */
export const lensColumnWidth = (chars: number): number => LENS.pad + LENS.glyph + LENS.pad + chars * FONT_ADVANCE + LENS.pad;
/** From the region's reach to a column that holds `rows` rows: room for one upright run a row. */
const zone = (rows: number): number => LENS.gap + LENS.track * rows;

/**
 * Lay the rows out beside the region.
 *
 *   - A column each side when both fit: a file's row is on the side its pin is on, and when one side
 *     has more than `perSide` the ones nearest the middle cross over.
 *   - Otherwise one column, on the side with more room. Names are cut shorter (never below `nameMin`,
 *     and the type is never shrunk) only when no plan fits them whole.
 *   - Rows run top to bottom in the order of their pins, the column centred on the lens and moved
 *     only as far as it must to stay on the canvas.
 *   - Each leader leaves its pin level, turns once onto an upright run of its own, and meets its row.
 *     The runs are dealt so that no two leaders of a side cross: of those that climb, the highest
 *     takes the run nearest the pins; of those that fall, the lowest. (Two pins level with each
 *     other to the pixel leave on one line: there is no other for them to leave on.)
 *
 * No room for any column: every `side` is 0 and `chars` is 0, and the caller draws no rows.
 */
export function lensLayout(rows: LensRows, box: Int32Array): void {
  const n = rows.n;
  const s = box[LB.S]! > 0 ? box[LB.S]! : 1;
  const cx = box[LB.CX]!, cy = box[LB.CY]!, r = box[LB.R]!, w = box[LB.W]!, h = box[LB.H]!;
  const allow = box[LB.ALLOW]!;
  rows.chars = 0;
  rows.cols.fill(0);
  rows.side.fill(0);
  if (n <= 0) return;
  const edge = LENS.edge * s;
  const roomL = cx - r - edge, roomR = w - edge - (cx + r);
  const tall = h - 2 * edge;
  // How many rows each side would hold with a column each: its own pins, the overflow crossed over.
  let left = 0;
  for (let i = 0; i < n; i++) if (rows.ax[i]! < cx) left++;
  let right = n - left;
  if (left > LENS.perSide) { right += left - LENS.perSide; left = LENS.perSide; }
  if (right > LENS.perSide) { left += right - LENS.perSide; right = LENS.perSide; }
  const want = Math.max(LENS.nameMin, Math.min(LENS.nameMax, box[LB.WANT]!));
  const rowH = LENS.rowH * s;
  const okL = (allow & 1) !== 0, okR = (allow & 2) !== 0;
  // 3: a column each side. 1, 2: one column, left or right. The names whole before the names cut.
  let plan = 0, chars = 0;
  for (let c = want; c >= LENS.nameMin && plan === 0; c--) {
    const cw = lensColumnWidth(c) * s;
    const bothL = left === 0 || (okL && zone(left) * s + cw <= roomL && left * rowH <= tall);
    const bothR = right === 0 || (okR && zone(right) * s + cw <= roomR && right * rowH <= tall);
    const allL = okL && zone(n) * s + cw <= roomL && n * rowH <= tall;
    const allR = okR && zone(n) * s + cw <= roomR && n * rowH <= tall;
    if (bothL && bothR) plan = 3;
    else if (roomR >= roomL) plan = allR ? 2 : allL ? 1 : 0;
    else plan = allL ? 1 : allR ? 2 : 0;
    if (plan !== 0) chars = c;
  }
  if (plan === 0) return;
  rows.chars = chars;
  // Which side each row is on.
  if (plan === 3) {
    for (let i = 0; i < n; i++) rows.side[i] = rows.ax[i]! < cx ? -1 : 1;
    for (let from = -1; from <= 1; from += 2) {
      let have = 0;
      for (let i = 0; i < n; i++) if (rows.side[i] === from) have++;
      while (have > LENS.perSide) {
        // The one nearest the middle crosses over.
        let pick = -1;
        for (let i = 0; i < n; i++) if (rows.side[i] === from && (pick < 0 || Math.abs(rows.ax[i]! - cx) < Math.abs(rows.ax[pick]! - cx))) pick = i;
        rows.side[pick] = -from;
        have--;
      }
    }
  } else {
    for (let i = 0; i < n; i++) rows.side[i] = plan === 1 ? -1 : 1;
  }
  for (let side = -1; side <= 1; side += 2) {
    const order = rows.order;
    let m = 0, longest = 1;
    for (let i = 0; i < n; i++) {
      if (rows.side[i] !== side) continue;
      if (rows.len[i]! > longest) longest = rows.len[i]!;
      // Top to bottom, as the pins are; of two level, left to right.
      let k = m++;
      while (k > 0 && (rows.ay[order[k - 1]!]! < rows.ay[i]! || (rows.ay[order[k - 1]!]! === rows.ay[i]! && rows.ax[order[k - 1]!]! > rows.ax[i]!))) { order[k] = order[k - 1]!; k--; }
      order[k] = i;
    }
    if (m === 0) continue;
    // As wide as its own longest name, and no wider: what it stands on is covered.
    const colW = lensColumnWidth(longest < chars ? longest : chars) * s;
    const tallCol = m * rowH;
    // Whole steps of the label's pixel, from the canvas's corner.
    let top = cy + Math.floor(tallCol / (2 * s)) * s;
    if (top > h - edge) top = Math.floor((h - edge) / s) * s;
    if (top - tallCol < edge) top = edge + tallCol;
    const x = side > 0 ? cx + r + zone(m) * s : cx - r - zone(m) * s - colW;
    const o = side > 0 ? 4 : 0;
    rows.cols[o] = x; rows.cols[o + 1] = top - tallCol; rows.cols[o + 2] = colW; rows.cols[o + 3] = tallCol;
    // The runs: climbers from the top take them from the pins outward, fallers from the bottom the same.
    let up = 0;
    for (let k = 0; k < m; k++) {
      const i = order[k]!;
      rows.rowY[i] = top - (k + 1) * rowH;
      // Climbing or falling AS IT IS DRAWN: its row's line against its pin's.
      if (lensRowLine(rows.rowY[i]!, s) >= lensPinLine(rows.ay[i]!, s)) rows.track[i] = up++;
      else rows.track[i] = -1;
    }
    let down = 0;
    for (let k = m - 1; k >= 0; k--) {
      const i = order[k]!;
      if (rows.track[i] === -1) rows.track[i] = down++;
    }
    for (let k = 0; k < m; k++) {
      const i = order[k]!;
      const out = (LENS.gap + LENS.track * rows.track[i]!) * s;
      rows.track[i] = side > 0 ? cx + r + out - s : cx - r - out;
    }
  }
}

/**
 * Take the stretch [b0, b1) out of each of the `n` stretches in `spans` (pairs: from, to), in place;
 * returns how many there are afterwards. A leader is cut with this at every tile it meets, so it
 * passes behind them. `spans` is never grown past its length: a piece with no room is dropped.
 */
export function spanCut(spans: Int32Array, n: number, b0: number, b1: number): number {
  let m = n;
  for (let i = 0; i < n; i++) {
    const a0 = spans[i * 2]!, a1 = spans[i * 2 + 1]!;
    if (b1 <= a0 || b0 >= a1) continue;
    if (b0 > a0 && b1 < a1) {
      // Cut in two: the first piece stays, the second goes to the end.
      spans[i * 2 + 1] = b0;
      if ((m + 1) * 2 <= spans.length) { spans[m * 2] = b1; spans[m * 2 + 1] = a1; m++; }
    } else if (b0 > a0) spans[i * 2 + 1] = b0;
    else if (b1 < a1) spans[i * 2] = b1;
    else spans[i * 2 + 1] = a0;
  }
  // Close up over the ones that are gone.
  let keep = 0;
  for (let i = 0; i < m; i++) {
    if (spans[i * 2 + 1]! <= spans[i * 2]!) continue;
    spans[keep * 2] = spans[i * 2]!; spans[keep * 2 + 1] = spans[i * 2 + 1]!;
    keep++;
  }
  return keep;
}

/* ────────────────────────── the plate's place ────────────────────────── */

/** Where each number of `lensPlateSpot`'s box is. Device pixels, y up. */
export const LP = Object.freeze({
  /** What the lens already covers, ring and columns together: its corners. */
  X0: 0, Y0: 1, X1: 2, Y1: 3,
  /** The plate. */
  PW: 4, PH: 5,
  /** The canvas, the label's pixel, and the lens's middle. */
  W: 6, H: 7, S: 8, CX: 9, CY: 10,
  SIZE: 11
});

/** How many places `lensPlateSpot` knows. */
export const LENS_PLATE_SPOTS = 4;

/**
 * The `k`-th best place for the plate (0 the best), its bottom-left corner into `out`: above or below
 * what the lens covers, whichever side of the canvas has more room first, centred on the lens and
 * moved only as far as keeps it on the canvas; then to the right of it, then to the left. Never over
 * the region or the rows. False when that place is off the canvas: the caller tries the next, and
 * with none draws no plate (the readout in the corner still has the name).
 */
export function lensPlateSpot(k: number, box: Int32Array, out: Int32Array): boolean {
  const s = box[LP.S]! > 0 ? box[LP.S]! : 1;
  const w = box[LP.W]!, h = box[LP.H]!, pw = box[LP.PW]!, ph = box[LP.PH]!;
  const edge = LENS.edge * s, gap = LENS.plateGap * s;
  const below = box[LP.CY]! * 2 >= h;
  const where = k === 0 ? (below ? 1 : 0) : k === 1 ? (below ? 0 : 1) : k;
  let x = 0, y = 0;
  if (where <= 1) {
    x = Math.round((box[LP.CX]! - pw / 2) / s) * s;
    y = where === 0 ? box[LP.Y1]! + gap : box[LP.Y0]! - gap - ph;
    if (x + pw > w - edge) x = Math.floor((w - edge - pw) / s) * s;
    if (x < edge) x = edge;
  } else {
    x = where === 2 ? box[LP.X1]! + gap : box[LP.X0]! - gap - pw;
    y = Math.round((box[LP.CY]! - ph / 2) / s) * s;
    if (y + ph > h - edge) y = Math.floor((h - edge - ph) / s) * s;
    if (y < edge) y = edge;
  }
  out[0] = x;
  out[1] = y;
  return x >= edge && y >= edge && x + pw <= w - edge && y + ph <= h - edge;
}

/* ────────────────────────── the facts ────────────────────────── */

/** What is known of the file under the ray: workbench-borders.ts `slotFacts` gives all of it. */
export interface LensFacts {
  name: string;
  country: string;
  province: string | null;
  glyphName: string;
  missing: boolean;
  /** ms since epoch, and how many times. */
  lastUsed: number;
  useCount: number;
  /** WHOSE TOUCH (workbench-slots.ts `WorldEntry`): each absent when not known. */
  agentAt?: number | undefined;
  youAt?: number | undefined;
  nodes?: readonly string[] | undefined;
}

export type LensLineKind = 'title' | 'place' | 'fault' | 'used' | 'agent' | 'you' | 'node' | 'unknown';
export interface LensLine { kind: LensLineKind; text: string }

/** No line of the plate is longer than this. */
export const LENS_LINE_MAX = 38;

const times = (n: number): string => (n === 1 ? 'ONCE' : n === 2 ? 'TWICE' : `${n} TIMES`);
const clean = (text: string, max: number): string => fitLabel(text, max);

/**
 * The plate's lines, top to bottom, with the clock at `now`. Facts only, and only the ones that are
 * known:
 *
 *   its name; where it is and what kind of file it is; `TARGET NOT FOUND` if it does not resolve;
 *   when it was last used, and how often; then WHO, newest first: an agent's write
 *   (`AGENT WROTE IT`), a change seen on disk while no agent session was active (`CHANGED, NO AGENT
 *   ACTIVE`, and no more: the machine cannot know it was him), and the board nodes bound to it.
 *
 * A map that carries none of the three says so (`NOT KNOWN`): not read is never drawn as fine.
 * Made when the file under the ray changes or the slow clock ticks, never per frame.
 */
export function lensLines(f: LensFacts, now: number): LensLine[] {
  const label = tileLabel(f.name, f.country, f.province, f.glyphName, f.missing);
  const lines: LensLine[] = [{ kind: 'title', text: label.title }, { kind: 'place', text: clean(label.place, LENS_LINE_MAX) }];
  if (label.fault) lines.push({ kind: 'fault', text: label.fault });
  const count = Number.isFinite(f.useCount) && f.useCount >= 1 ? ` - ${times(Math.floor(f.useCount))}` : '';
  lines.push({ kind: 'used', text: clean(f.lastUsed > 0 ? `USED ${agoWords(f.lastUsed, now)}${count}` : `USED: NOT KNOWN${count}`, LENS_LINE_MAX) });
  const agent = typeof f.agentAt === 'number' && f.agentAt > 0 ? f.agentAt : 0;
  const you = typeof f.youAt === 'number' && f.youAt > 0 ? f.youAt : 0;
  const who: LensLine[] = [];
  if (agent) who.push({ kind: 'agent', text: `AGENT WROTE IT ${agoWords(agent, now)}` });
  // The plate is 38 characters wide: "ON DISK" is left out here (it is a file's plate), "ACTIVE" is not (it is the claim).
  if (you) who.push({ kind: 'you', text: `CHANGED, NO AGENT ACTIVE, ${agoWords(you, now)}` });
  if (agent && you && you > agent) who.reverse();
  lines.push(...who);
  const nodes = (f.nodes ?? []).filter((id) => typeof id === 'string' && id.length > 0);
  if (nodes.length) {
    const shown = nodes.slice(0, 2).map((id) => clean(id, 12)).join(', ');
    lines.push({ kind: 'node', text: clean(`BOARD NODE${nodes.length > 1 ? 'S' : ''} ${shown}${nodes.length > 2 ? ` +${nodes.length - 2}` : ''}`, LENS_LINE_MAX) });
  }
  if (!agent && !you && !nodes.length) lines.push({ kind: 'unknown', text: 'WHOSE TOUCH: NOT KNOWN' });
  return lines;
}

/** The words for a place with no file within the region: the lens's own failure path. */
export const LENS_EMPTY = 'NO FILE HERE';

/**
 * The `i`-th character code of `text` cut to `chars` characters by taking out its middle (as
 * workbench-icons.ts `fitLabel` does, with `..` where the middle was), or -1 past its end. A name is
 * cut this way AS IT IS DRAWN, so a narrow canvas makes no new string.
 */
export function cutCode(text: string, chars: number, i: number): number {
  const len = text.length;
  if (len <= chars) return i < len ? text.charCodeAt(i) : -1;
  if (i >= chars) return -1;
  if (chars <= 4) return text.charCodeAt(i);
  const keep = chars - 2;
  const tail = Math.floor(keep / 2);
  const head = keep - tail;
  if (i < head) return text.charCodeAt(i);
  if (i < head + 2) return 46;
  return text.charCodeAt(len - (chars - i));
}

/** The name a row shows for a file: upper case and printable, WHOLE (it is cut as it is drawn, `cutCode`). Made once a file, kept. */
export const lensName = (name: string): string => fitLabel(name, Math.max(LABEL_MAX, name.length));
