/**
 * ONE LAND (docs/14-WORKBENCH.md § Islands and inks, 2026-12-05, second cut): the world map's land,
 * the same on both sides of the sphere, cut into islands, with bridges between them.
 *
 * William, 2026-12-05, having seen it: the islands he likes are the ones inside (the world map's
 * countries: folders as land); he wants them on the OUTSIDE of the globe too, the same islands seen
 * from within when inside, and outside as well "islands and bridges". So there is one land model,
 * and it is the world map's (workbench-borders.ts `buildWorldMap`): every file a cell of the 4,096
 * slot lattice, every cell its file's country and province. This file decides what of it is ONE
 * ISLAND, and draws it; the renderer draws the same buffers outside (the JARVIS view) and inside
 * (the Workbench), through the globe's own surface program, so inside is the same land inverted.
 *
 * ISLANDS. A LANDMASS is a set of claimed cells joined edge to edge within one country (two
 * countries that touch are two landmasses, with a strait between). A landmass that breaks a cap is
 * CUT, never drawn oversized:
 *   - at most `maxCells` cells (no mega island);
 *   - no cell farther than `maxRadiusDeg` from its middle;
 *   - its widths across sixteen directions differ by at most `maxAspect` times (no oblong island).
 * The cut: k seeds, the first the cell farthest from the middle, each next the cell farthest from
 * every seed so far; every cell to its nearest seed; three rounds of moving each seed to the cell
 * nearest its group's middle; then every group kept whole (a cell cut off from its seed joins the
 * group it touches); k from ceil(cells / maxCells) up until every part fits. A part of one cell
 * always fits, so it always ends. Deterministic: every tie goes to the lower slot.
 *
 * WATER BETWEEN. Islands are disjoint sets of cells, and an island's drawn land is its cells with
 * every corner on its edge pulled towards its own cells by `inset`: so a drawn island lies inside
 * its own cells, two islands NEVER OVERLAP, and where two islands' cells touch there is a strait of
 * water between their coasts. Unclaimed cells are OCEAN, never drawn. A corner is pulled the same
 * for every cell of its island, so an island's ground has no cracks.
 *
 * THE BOARD. Each island: its ground (its cells, tinted by its country, as inside), its COAST, a
 * KEEP-OUT line inside the coast (`keepOut`; not round an islet of under four cells, too small for
 * two lines at the window's size), its provinces' borders, and a TRACE between two of its
 * files a strong relation joins (an import, a link). A circuit-board island, on the world's cells.
 *
 * BRIDGES, at most one between two islands, the strongest reason first:
 *   far    a strong relation (>= `strong`: an import, a link) between files on different islands;
 *   split  two islands cut from one landmass by the caps;
 *   loose  two islands of one country on different landmasses, joined as a shortest tree, none
 *          longer than `looseDeg`; or a weak relation between files on different islands.
 * Each is routed on the sphere, sampled every half degree, every sample at least `bridgeGapDeg`
 * clear of every island it does not join (by the cells' reach); the great circle first, then a
 * waypoint to either side, further each time, never more than 1.35 times the straight way. It is
 * drawn from where it leaves its island to where it reaches the other. A bridge with no clear way is
 * counted, not drawn. At most `maxBridges`, `bridgesPerIsland` an island, none longer than
 * `maxBridgeDeg`.
 *
 * BOUNDED WORK. n slots, L claimed, R relations, B bridges: landmasses O(L); the cut
 * O(L x k x rounds) a landmass, k at most a few times L / maxCells; corners and lines O(L);
 * relations O(R); bridges O(B x tries x samples), each sample a walk to its slot from the last.
 * `Land.work` counts it.
 *
 * Pure. No WebGL, no clock, no file system.
 */

import type { WorldMap } from './workbench-borders.js';
import { LIGHT } from './workbench-icons.js';
import type { BridgeReason, Relation } from './workbench-islands.js';
import { keyPath } from './workbench-islands.js';
import { nearestSlot, type SlotGraph } from './workbench-slots.js';

const DEG = Math.PI / 180;
type V3 = [number, number, number];

export interface LandOptions {
  maxCells: number;
  maxRadiusDeg: number;
  maxAspect: number;
  /** How far an island's edge corner is pulled towards its own cells, 0..1: the strait between two islands. */
  inset: number;
  /** The keep-out line's pull, more than `inset`. */
  keepOut: number;
  strong: number;
  bridgeGapDeg: number;
  looseDeg: number;
  maxBridgeDeg: number;
  maxBridges: number;
  bridgesPerIsland: number;
}

export const LAND_DEFAULTS: Readonly<LandOptions> = Object.freeze({
  maxCells: 40,
  maxRadiusDeg: 14,
  maxAspect: 2.4,
  inset: 0.3,
  keepOut: 0.62,
  strong: 0.55,
  bridgeGapDeg: 0.7,
  looseDeg: 35,
  // A bridge across a third of the globe is a line, not a bridge: past this it is counted, not drawn.
  maxBridgeDeg: 40,
  maxBridges: 48,
  bridgesPerIsland: 4
});

/** The lines' light: the world's own coast, provinces and ground; the board's keep-out, traces and bridges. */
export const LAND_LIGHT = Object.freeze({
  coast: LIGHT.coast, province: LIGHT.province, keepOut: 0.24, trace: 0.44, bridge: 0.4, bridgeLoose: 0.28, tie: 0.26
});

export interface LandIsland {
  /** Its cells (slots), ascending. */
  cells: number[];
  country: number;
  /** The landmass it was cut from. */
  piece: number;
  centre: V3;
  radiusDeg: number;
  aspect: number;
}

export interface LandBridge {
  /** Islands. */
  a: number;
  b: number;
  /** Slots: where it is from and to. */
  from: number;
  to: number;
  reason: BridgeReason;
  /** The drawn way: unit vectors, three each, off the land of both ends. */
  route: number[];
}

export interface Land {
  /** By slot: its island, or -1 (ocean). */
  islandAt: Int32Array;
  islands: LandIsland[];
  /** GL_TRIANGLES, x y z light. */
  ground: Float32Array;
  groundVerts: number;
  /** GL_LINES, x y z light: coasts, keep-outs, provinces, traces, bridges. */
  lines: Float32Array;
  lineVerts: number;
  bridges: LandBridge[];
  counts: { coast: number; province: number; traces: number };
  dropped: { bridges: number; unrouted: number };
  work: number;
}

const RAIL = 0.3 * DEG;
/** An island has a keep-out line from this many cells. */
const KEEP_OUT_CELLS = 4;
const SAMPLE = 0.5 * DEG;
const TIE_EVERY = 4;
const DETOUR = 1.35;

class Lines {
  data = new Float32Array(4096);
  n = 0;
  seg(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, w: number): void {
    if (this.n + 8 > this.data.length) { const next = new Float32Array(this.data.length * 2); next.set(this.data); this.data = next; }
    const d = this.data;
    d[this.n++] = a[ao]!; d[this.n++] = a[ao + 1]!; d[this.n++] = a[ao + 2]!; d[this.n++] = w;
    d[this.n++] = b[bo]!; d[this.n++] = b[bo + 1]!; d[this.n++] = b[bo + 2]!; d[this.n++] = w;
  }
}

const unit = (x: number, y: number, z: number): V3 => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
const angleOf = (a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number =>
  Math.acos(Math.max(-1, Math.min(1, a[ao]! * b[bo]! + a[ao + 1]! * b[bo + 1]! + a[ao + 2]! * b[bo + 2]!)));

/** Read the world map's land as islands, their board, and the bridges between them. */
export function buildLand(g: SlotGraph, map: WorldMap, relations: readonly Relation[] = [], options: Partial<LandOptions> = {}): Land {
  const o: LandOptions = { ...LAND_DEFAULTS, ...options };
  const n = g.n, P = g.xyz;
  const half = g.pitch * 0.5;
  let work = 0;

  /* ── landmasses: claimed cells, edge to edge, one country ── */
  const pieceAt = new Int32Array(n).fill(-1);
  const pieces: number[][] = [];
  for (let i = 0; i < n; i++) {
    const c = map.country[i]!;
    if (c < 0 || pieceAt[i]! >= 0) continue;
    const cells: number[] = [];
    const stack = [i];
    pieceAt[i] = pieces.length;
    while (stack.length) {
      const s = stack.pop()!;
      cells.push(s);
      for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
        const j = g.nbr[k]!;
        work++;
        if (map.country[j] === c && pieceAt[j]! < 0) { pieceAt[j] = pieces.length; stack.push(j); }
      }
    }
    pieces.push(cells.sort((a, b) => a - b));
  }

  /* ── the caps: a landmass that breaks one is cut ── */
  const describe = (cells: readonly number[], piece: number): LandIsland => {
    let x = 0, y = 0, z = 0;
    for (const c of cells) { x += P[c * 3]!; y += P[c * 3 + 1]!; z += P[c * 3 + 2]!; }
    const centre = unit(x, y, z);
    let far = 0;
    for (const c of cells) far = Math.max(far, angleOf(centre, 0, P, c * 3));
    // Its widths on the plane at its middle, across sixteen directions, each grown by a cell.
    const up: V3 = Math.abs(centre[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
    const e = unit(up[1] * centre[2] - up[2] * centre[1], up[2] * centre[0] - up[0] * centre[2], up[0] * centre[1] - up[1] * centre[0]);
    const nn: V3 = [centre[1] * e[2] - centre[2] * e[1], centre[2] * e[0] - centre[0] * e[2], centre[0] * e[1] - centre[1] * e[0]];
    let lo = Infinity, hi = 0;
    for (let d = 0; d < 16; d++) {
      const ca = Math.cos((d * Math.PI) / 16), sa = Math.sin((d * Math.PI) / 16);
      let a = Infinity, b = -Infinity;
      for (const c of cells) {
        const w = P[c * 3]! * centre[0] + P[c * 3 + 1]! * centre[1] + P[c * 3 + 2]! * centre[2];
        const u = (P[c * 3]! * e[0] + P[c * 3 + 1]! * e[1] + P[c * 3 + 2]! * e[2]) / w;
        const v = (P[c * 3]! * nn[0] + P[c * 3 + 1]! * nn[1] + P[c * 3 + 2]! * nn[2]) / w;
        const t = u * ca + v * sa;
        a = Math.min(a, t); b = Math.max(b, t);
        work++;
      }
      const width = b - a + 2 * half;
      lo = Math.min(lo, width); hi = Math.max(hi, width);
    }
    return { cells: [...cells], country: map.country[cells[0]!]!, piece, centre, radiusDeg: (far + half) / DEG, aspect: hi / lo };
  };
  const fits = (s: LandIsland): boolean => s.cells.length <= o.maxCells && s.radiusDeg <= o.maxRadiusDeg && s.aspect <= o.maxAspect;

  const partition = (cells: readonly number[], k: number): number[][] => {
    const m = cells.length;
    const mid = describe(cells, -1).centre;
    const seeds: number[] = [];
    let first = 0, best = -1;
    for (let i = 0; i < m; i++) { const a = angleOf(mid, 0, P, cells[i]! * 3); if (a > best + 1e-12) { best = a; first = i; } }
    seeds.push(cells[first]!);
    const nearSeed = new Float64Array(m).fill(Infinity);
    while (seeds.length < k) {
      const s = seeds[seeds.length - 1]!;
      let pick = -1, far = -1;
      for (let i = 0; i < m; i++) {
        nearSeed[i] = Math.min(nearSeed[i]!, angleOf(P, s * 3, P, cells[i]! * 3));
        work++;
        if (nearSeed[i]! > far + 1e-12) { far = nearSeed[i]!; pick = i; }
      }
      seeds.push(cells[pick]!);
    }
    const label = new Int32Array(m);
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < m; i++) {
        let bl = 0, ba = Infinity;
        for (let s = 0; s < k; s++) { const a = angleOf(P, seeds[s]! * 3, P, cells[i]! * 3); work++; if (a < ba - 1e-12) { ba = a; bl = s; } }
        label[i] = bl;
      }
      if (round === 3) break;
      for (let s = 0; s < k; s++) {
        let x = 0, y = 0, z = 0;
        for (let i = 0; i < m; i++) if (label[i] === s) { x += P[cells[i]! * 3]!; y += P[cells[i]! * 3 + 1]!; z += P[cells[i]! * 3 + 2]!; }
        const c = unit(x, y, z);
        let bi = -1, ba = Infinity;
        for (let i = 0; i < m; i++) if (label[i] === s) { const a = angleOf(c, 0, P, cells[i]! * 3); if (a < ba - 1e-12) { ba = a; bi = i; } }
        if (bi >= 0) seeds[s] = cells[bi]!;
      }
    }
    // Every group whole: what is cut off from its seed joins a group it touches.
    const index = new Map<number, number>();
    cells.forEach((c, i) => index.set(c, i));
    const kept = new Int32Array(m).fill(-1);
    for (let s = 0; s < k; s++) {
      const start = index.get(seeds[s]!)!;
      if (label[start] !== s || kept[start]! >= 0) continue;
      const stack = [start];
      kept[start] = s;
      while (stack.length) {
        const i = stack.pop()!, c = cells[i]!;
        for (let q = g.nbrStart[c]!; q < g.nbrStart[c + 1]!; q++) {
          const j = index.get(g.nbr[q]!);
          if (j !== undefined && kept[j]! < 0 && label[j] === s) { kept[j] = s; stack.push(j); }
        }
      }
    }
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i < m; i++) {
        if (kept[i]! >= 0) continue;
        const c = cells[i]!;
        let to = -1;
        for (let q = g.nbrStart[c]!; q < g.nbrStart[c + 1]!; q++) {
          const j = index.get(g.nbr[q]!);
          if (j !== undefined && kept[j]! >= 0 && (to < 0 || kept[j]! < to)) to = kept[j]!;
        }
        if (to >= 0) { kept[i] = to; changed = true; }
      }
    }
    const groups: number[][] = [];
    for (let s = 0; s < k; s++) { const part = cells.filter((_, i) => kept[i] === s); if (part.length) groups.push(part); }
    return groups;
  };

  const islands: LandIsland[] = [];
  const islandAt = new Int32Array(n).fill(-1);
  pieces.forEach((cells, p) => {
    let parts: number[][] | null = fits(describe(cells, p)) ? [cells] : null;
    const k0 = Math.max(2, Math.ceil(cells.length / o.maxCells));
    for (let k = k0; !parts && k <= Math.min(cells.length, k0 * 4 + 8); k++) {
      const tried = partition(cells, k);
      if (tried.every((part) => fits(describe(part, p)))) parts = tried;
    }
    if (!parts) parts = cells.map((c) => [c]);
    for (const part of parts) {
      const k = islands.length;
      islands.push(describe(part, p));
      for (const c of part) islandAt[c] = k;
    }
  });

  /* ── the drawn corners: an island's edge pulled in, the same for all its cells ── */
  const V = g.voronoi.length / 3;
  const aroundStart = new Uint32Array(V + 1);
  for (let k = 0; k < g.corner.length; k++) { const v = g.corner[k]! + 1; aroundStart[v] = aroundStart[v]! + 1; }
  for (let v = 0; v < V; v++) aroundStart[v + 1] = aroundStart[v + 1]! + aroundStart[v]!;
  const around = new Uint16Array(g.corner.length);
  const fill = aroundStart.slice(0, V);
  for (let i = 0; i < n; i++) {
    for (let k = g.nbrStart[i]!; k < g.nbrStart[i + 1]!; k++) { const v = g.corner[k]!; around[fill[v]!] = i; fill[v] = fill[v]! + 1; }
  }
  const drawn = new Float32Array(g.corner.length * 3);
  const keep = new Float32Array(g.corner.length * 3);
  const edge = new Uint8Array(g.corner.length);
  const vv = g.voronoi;
  for (let i = 0; i < n; i++) {
    const I = islandAt[i]!;
    if (I < 0) continue;
    for (let k = g.nbrStart[i]!; k < g.nbrStart[i + 1]!; k++) {
      const v = g.corner[k]!;
      let mx = 0, my = 0, mz = 0, own = 0, foreign = false;
      for (let a = aroundStart[v]!; a < aroundStart[v + 1]!; a++) {
        const c = around[a]!;
        work++;
        if (islandAt[c] === I) { mx += P[c * 3]!; my += P[c * 3 + 1]!; mz += P[c * 3 + 2]!; own++; } else foreign = true;
      }
      const vx = vv[v * 3]!, vy = vv[v * 3 + 1]!, vz = vv[v * 3 + 2]!;
      // A corner all of whose cells are this island's stays where it is, unless a fourth cell as near
      // (four on one circle: the lattice has them) is another's: then it is an edge corner too.
      if (!foreign) {
        const s = nearestSlot(g, vx, vy, vz, i);
        work++;
        if (islandAt[s] === I) { drawn[k * 3] = vx; drawn[k * 3 + 1] = vy; drawn[k * 3 + 2] = vz; continue; }
      }
      edge[k] = 1;
      mx /= own; my /= own; mz /= own;
      // Pulled in by `inset`, and further (by the same rule for every cell of the island) until the
      // point is nearer this island's cells than any other's. Where four cells sit on one circle and
      // this island's two of them face each other, the mean of the corner's own cells is the corner
      // itself; then the mean is taken over every cell of the island as near the corner as those.
      let t = o.inset;
      let d = unit(vx + t * (mx - vx), vy + t * (my - vy), vz + t * (mz - vz));
      for (let wide = 0; wide < 2; wide++) {
        while (t < 0.9 && islandAt[nearestSlot(g, d[0], d[1], d[2], i)] !== I) {
          work++;
          t = Math.min(0.9, t + 0.15);
          d = unit(vx + t * (mx - vx), vy + t * (my - vy), vz + t * (mz - vz));
        }
        if (wide === 1 || islandAt[nearestSlot(g, d[0], d[1], d[2], i)] === I) break;
        const reach = Math.cos(angleOf(vv, v * 3, P, i * 3) * 1.04);
        mx = 0; my = 0; mz = 0; own = 0;
        for (let a = aroundStart[v]!; a < aroundStart[v + 1]!; a++) {
          const c = around[a]!;
          for (let q = g.nbrStart[c]!; q <= g.nbrStart[c + 1]!; q++) {
            // Each cell of the corner, and each of its neighbours (the cell itself once, at q = end).
            const e = q < g.nbrStart[c + 1]! ? g.nbr[q]! : c;
            work++;
            if (islandAt[e] !== I || P[e * 3]! * vx + P[e * 3 + 1]! * vy + P[e * 3 + 2]! * vz < reach) continue;
            mx += P[e * 3]!; my += P[e * 3 + 1]!; mz += P[e * 3 + 2]!; own++;
          }
        }
        mx /= own; my /= own; mz /= own;
        t = o.inset;
        d = unit(vx + t * (mx - vx), vy + t * (my - vy), vz + t * (mz - vz));
      }
      const tk = Math.max(o.keepOut, Math.min(0.92, t + 0.25));
      const q = unit(vx + tk * (mx - vx), vy + tk * (my - vy), vz + tk * (mz - vz));
      drawn[k * 3] = d[0]; drawn[k * 3 + 1] = d[1]; drawn[k * 3 + 2] = d[2];
      keep[k * 3] = q[0]; keep[k * 3 + 1] = q[1]; keep[k * 3 + 2] = q[2];
    }
  }

  /* ── ground ── */
  let groundN = 0;
  for (let i = 0; i < n; i++) if (islandAt[i]! >= 0) groundN += (g.nbrStart[i + 1]! - g.nbrStart[i]!) * 12;
  const ground = new Float32Array(Math.max(4, groundN));
  let at = 0;
  for (let i = 0; i < n; i++) {
    const I = islandAt[i]!;
    if (I < 0) continue;
    const w = LIGHT.tints[map.countries[islands[I]!.country]!.tint] ?? LIGHT.tints[0]!;
    const start = g.nbrStart[i]!, end = g.nbrStart[i + 1]!;
    for (let k = start; k < end; k++) {
      const k1 = k + 1 < end ? k + 1 : start;
      ground[at++] = P[i * 3]!; ground[at++] = P[i * 3 + 1]!; ground[at++] = P[i * 3 + 2]!; ground[at++] = w;
      ground[at++] = drawn[k * 3]!; ground[at++] = drawn[k * 3 + 1]!; ground[at++] = drawn[k * 3 + 2]!; ground[at++] = w;
      ground[at++] = drawn[k1 * 3]!; ground[at++] = drawn[k1 * 3 + 1]!; ground[at++] = drawn[k1 * 3 + 2]!; ground[at++] = w;
    }
  }

  /* ── coasts, keep-outs, provinces ── */
  const lines = new Lines();
  const counts = { coast: 0, province: 0, traces: 0 };
  for (let i = 0; i < n; i++) {
    const I = islandAt[i]!;
    if (I < 0) continue;
    const start = g.nbrStart[i]!, end = g.nbrStart[i + 1]!;
    for (let k = start; k < end; k++) {
      const j = g.nbr[k]!;
      const kp = k === start ? end - 1 : k - 1;
      if (islandAt[j] !== I) {
        lines.seg(drawn, kp * 3, drawn, k * 3, LAND_LIGHT.coast);
        // An islet of a cell or three is too small at the window's size for a second line round it.
        if (edge[kp] && edge[k] && islands[I]!.cells.length >= KEEP_OUT_CELLS) lines.seg(keep, kp * 3, keep, k * 3, LAND_LIGHT.keepOut);
        counts.coast++;
      } else if (j > i && map.province[j] !== map.province[i]) {
        lines.seg(drawn, kp * 3, drawn, k * 3, LAND_LIGHT.province);
        counts.province++;
      }
    }
  }

  /* ── relations, by slot ── */
  const slotOf = new Map<string, number>();
  for (const e of map.entries) slotOf.set(keyPath(e.path), e.slot);
  const pairs: { a: number; b: number; w: number; from: number; to: number }[] = [];
  const byPair = new Map<string, { a: number; b: number; w: number; from: number; to: number }>();
  for (const r of relations) {
    work++;
    const sa = slotOf.get(keyPath(r.a)), sb = slotOf.get(keyPath(r.b));
    if (sa === undefined || sb === undefined || sa === sb) continue;
    const A = islandAt[sa]!, B = islandAt[sb]!;
    if (A < 0 || B < 0) continue;
    if (A === B) {
      // A TRACE: two files of one island a strong relation joins, along the great circle between them.
      if (r.weight >= o.strong) { pieceLine(lines, P, sa, sb, LAND_LIGHT.trace); counts.traces++; }
      continue;
    }
    const key = A < B ? `${A}:${B}` : `${B}:${A}`;
    const have = byPair.get(key);
    const w = have ? 1 - (1 - have.w) * (1 - r.weight) : r.weight;
    const next = { a: A, b: B, w, from: sa, to: sb };
    if (!have || r.weight > have.w) byPair.set(key, next); else have.w = w;
  }
  for (const v of byPair.values()) pairs.push(v);

  /* ── bridges: candidates, strongest reason first ── */
  interface Want { a: number; b: number; from: number; to: number; reason: BridgeReason; len: number; rank: number }
  const wants: Want[] = [];
  const nearestCells = (A: number, B: number): [number, number] => {
    let fa = -1, fb = -1, best = Infinity;
    for (const x of islands[A]!.cells) for (const y of islands[B]!.cells) {
      work++;
      const d = angleOf(P, x * 3, P, y * 3);
      if (d < best - 1e-12) { best = d; fa = x; fb = y; }
    }
    return [fa, fb];
  };
  for (const p of pairs) {
    const len = angleOf(P, p.from * 3, P, p.to * 3);
    wants.push({ a: p.a, b: p.b, from: p.from, to: p.to, reason: p.w >= o.strong ? 'far' : 'loose', len, rank: p.w >= o.strong ? 0 : 2 });
  }
  // Split: islands cut from one landmass that touch.
  const touching = new Set<string>();
  for (let i = 0; i < n; i++) {
    const I = islandAt[i]!;
    if (I < 0) continue;
    for (let k = g.nbrStart[i]!; k < g.nbrStart[i + 1]!; k++) {
      const J = islandAt[g.nbr[k]!]!;
      if (J <= I || islands[J]!.piece !== islands[I]!.piece) continue;
      const key = `${I}:${J}`;
      if (touching.has(key)) continue;
      touching.add(key);
      const [fa, fb] = nearestCells(I, J);
      wants.push({ a: I, b: J, from: fa, to: fb, reason: 'split', len: angleOf(P, fa * 3, P, fb * 3), rank: 1 });
    }
  }
  // Loose: one country's islands on different landmasses, a shortest tree, no edge longer than `looseDeg`.
  const byCountry = new Map<number, number[]>();
  islands.forEach((s, k) => { const list = byCountry.get(s.country) ?? []; list.push(k); byCountry.set(s.country, list); });
  for (const list of byCountry.values()) {
    if (list.length < 2) continue;
    const inTree = new Set<number>([list[0]!]);
    while (inTree.size < list.length) {
      let ba = -1, bb = -1, bd = Infinity;
      for (const x of inTree) for (const y of list) {
        if (inTree.has(y)) continue;
        const d = angleOf(islands[x]!.centre, 0, islands[y]!.centre, 0);
        work++;
        if (d < bd - 1e-12) { bd = d; ba = x; bb = y; }
      }
      inTree.add(bb);
      if (bd > o.looseDeg * DEG || islands[ba]!.piece === islands[bb]!.piece) continue;
      const [fa, fb] = nearestCells(ba, bb);
      wants.push({ a: Math.min(ba, bb), b: Math.max(ba, bb), from: ba < bb ? fa : fb, to: ba < bb ? fb : fa, reason: 'loose', len: angleOf(P, fa * 3, P, fb * 3), rank: 2 });
    }
  }
  wants.sort((x, y) => x.rank - y.rank || x.len - y.len || x.a - y.a || x.b - y.b);

  /* ── bridges: routed clear of every island they do not join ── */
  const bridges: LandBridge[] = [];
  const dropped = { bridges: 0, unrouted: 0 };
  const used = new Set<string>();
  const per = new Int32Array(islands.length);
  const reach = 0.62 * g.pitch + o.bridgeGapDeg * DEG;
  const clear = (p: V3, A: number, B: number, hint: number): number => {
    const s = nearestSlot(g, p[0], p[1], p[2], hint);
    work++;
    const S = islandAt[s]!;
    if (S >= 0 && S !== A && S !== B) return -1;
    for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
      const q = g.nbr[k]!;
      const Q = islandAt[q]!;
      work++;
      if (Q >= 0 && Q !== A && Q !== B && angleOf(p, 0, P, q * 3) < reach) return -1;
    }
    return s;
  };
  for (const w of wants) {
    const key = `${w.a}:${w.b}`;
    if (used.has(key)) continue;
    if (w.len > o.maxBridgeDeg * DEG || bridges.length >= o.maxBridges || per[w.a]! >= o.bridgesPerIsland || per[w.b]! >= o.bridgesPerIsland) { dropped.bridges++; continue; }
    used.add(key);
    const route = routeBridge(g, P, w.from, w.to, w.a, w.b, islandAt, clear);
    if (!route) { dropped.unrouted++; continue; }
    per[w.a] = per[w.a]! + 1; per[w.b] = per[w.b]! + 1;
    bridges.push({ a: w.a, b: w.b, from: w.from, to: w.to, reason: w.reason, route });
    bridgeLines(lines, route, w.reason === 'loose' ? LAND_LIGHT.bridgeLoose : LAND_LIGHT.bridge);
  }

  return {
    islandAt, islands, ground, groundVerts: at / 4, lines: lines.data.slice(0, lines.n), lineVerts: lines.n / 4,
    bridges, counts, dropped, work
  };
}

/** A great-circle line between two slots, in pieces of at most a degree and a half. */
function pieceLine(out: Lines, P: Float32Array | Float64Array, a: number, b: number, w: number): void {
  const total = angleOf(P, a * 3, P, b * 3);
  const steps = Math.max(1, Math.ceil(total / (1.5 * DEG)));
  let prev: V3 = [P[a * 3]!, P[a * 3 + 1]!, P[a * 3 + 2]!];
  for (let s = 1; s <= steps; s++) {
    const p = slerp(P, a, b, total, s / steps);
    out.seg(prev, 0, p, 0, w);
    prev = p;
  }
}

function slerp(P: ArrayLike<number>, a: number, b: number, total: number, t: number): V3 {
  if (total < 1e-9) return [P[a * 3]!, P[a * 3 + 1]!, P[a * 3 + 2]!];
  const s = Math.sin(total), wa = Math.sin((1 - t) * total) / s, wb = Math.sin(t * total) / s;
  return unit(P[a * 3]! * wa + P[b * 3]! * wb, P[a * 3 + 1]! * wa + P[b * 3 + 1]! * wb, P[a * 3 + 2]! * wa + P[b * 3 + 2]! * wb);
}

/** Points every half degree along the polyline `via` (unit vectors). */
function sampleVia(via: readonly V3[]): V3[] {
  const out: V3[] = [via[0]!];
  for (let k = 0; k + 1 < via.length; k++) {
    const flat = [...via[k]!, ...via[k + 1]!];
    const total = angleOf(flat, 0, flat, 3);
    const steps = Math.max(1, Math.ceil(total / SAMPLE));
    for (let s = 1; s <= steps; s++) out.push(slerp(flat, 0, 1, total, s / steps));
  }
  return out;
}

/**
 * The way between slot `a` (island A) and slot `b` (island B), or null: the great circle, then a
 * waypoint off its middle to either side, further each time, never more than `DETOUR` times the
 * straight way. Every sample clear of every other island (`clear`); drawn from where it leaves A's
 * land to where it reaches B's.
 */
function routeBridge(
  g: SlotGraph, P: Float32Array | Float64Array, a: number, b: number, A: number, B: number, islandAt: Int32Array,
  clear: (p: V3, A: number, B: number, hint: number) => number
): number[] | null {
  const pa: V3 = [P[a * 3]!, P[a * 3 + 1]!, P[a * 3 + 2]!], pb: V3 = [P[b * 3]!, P[b * 3 + 1]!, P[b * 3 + 2]!];
  const L = angleOf(pa, 0, pb, 0);
  const mid = unit(pa[0] + pb[0], pa[1] + pb[1], pa[2] + pb[2]);
  const side = unit(pa[1] * pb[2] - pa[2] * pb[1], pa[2] * pb[0] - pa[0] * pb[2], pa[0] * pb[1] - pa[1] * pb[0]);
  const tries: V3[][] = [[pa, pb]];
  const step = Math.max(1 * DEG, L / 8);
  for (const k of [1, -1, 2, -2, 3, -3, 4, -4]) {
    const t = Math.tan(k * step);
    tries.push([pa, unit(mid[0] + side[0] * t, mid[1] + side[1] * t, mid[2] + side[2] * t), pb]);
  }
  for (const via of tries) {
    let len = 0;
    for (let k = 0; k + 1 < via.length; k++) len += angleOf(via[k]!, 0, via[k + 1]!, 0);
    if (len > L * DETOUR + 1.5 * DEG) continue;
    const pts = sampleVia(via);
    const slots: number[] = [];
    let hint = a, ok = true;
    for (const p of pts) {
      const s = clear(p, A, B, hint);
      if (s < 0) { ok = false; break; }
      slots.push(s);
      hint = s;
    }
    if (!ok) continue;
    // Off the land of both ends: from the last sample on A's land to the first on B's.
    let i0 = 0, i1 = pts.length - 1;
    while (i0 + 1 < pts.length && islandAt[slots[i0 + 1]!] === A) i0++;
    while (i1 - 1 > i0 && islandAt[slots[i1 - 1]!] === B) i1--;
    const out: number[] = [];
    for (let k = i0; k <= i1; k++) out.push(...pts[k]!);
    return out.length >= 6 ? out : [...pa, ...pb];
  }
  return null;
}

/** A bridge: two rails either side of its way and a tie across every few samples. */
function bridgeLines(out: Lines, route: readonly number[], w: number): void {
  const m = route.length / 3;
  const off = (k: number, s: number): V3 => {
    const p: V3 = [route[k * 3]!, route[k * 3 + 1]!, route[k * 3 + 2]!];
    // Along the way at k, the same sense at both ends, so the rails never cross.
    const q1 = Math.min(k + 1, m - 1), q0 = Math.max(k - 1, 0);
    const d: V3 = [route[q1 * 3]! - route[q0 * 3]!, route[q1 * 3 + 1]! - route[q0 * 3 + 1]!, route[q1 * 3 + 2]! - route[q0 * 3 + 2]!];
    const n = unit(p[1] * d[2] - p[2] * d[1], p[2] * d[0] - p[0] * d[2], p[0] * d[1] - p[1] * d[0]);
    const t = Math.tan(RAIL) * s;
    return unit(p[0] + n[0] * t, p[1] + n[1] * t, p[2] + n[2] * t);
  };
  for (let k = 0; k + 1 < m; k++) {
    for (const s of [1, -1]) out.seg(off(k, s), 0, off(k + 1, s), 0, w);
    if (k % TIE_EVERY === 0) out.seg(off(k, 1), 0, off(k, -1), 0, LAND_LIGHT.tie);
  }
}
