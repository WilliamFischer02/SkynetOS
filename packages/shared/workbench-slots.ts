/**
 * The Workbench's slots (docs/14-WORKBENCH.md § The world): one place on the globe for every file.
 *
 * Until 2026-11-30 a path was hashed into one of 2,592 latitude and longitude cells (globe-atlas.ts
 * `coordFor`): siblings shared a cell, two files could sit on top of each other, and the cells
 * shrank toward the poles. Here the sphere is cut into N equal-area SLOTS, and a slot holds one file.
 *
 *   the lattice     N points on a Fibonacci spiral: even spacing everywhere, no crowding at the poles;
 *   the graph       their spherical Delaunay triangulation, which is the convex hull of the points
 *                   (every point of a sphere is a corner of its hull). Built once per N and kept.
 *                   Each triangle's outward normal is a corner of the Voronoi diagram, so the same
 *                   build gives every slot its CELL: the polygon of the map that is nearer to it than
 *                   to any other slot. Borders are drawn along those cells' edges (workbench-borders.ts);
 *   the table       `path -> slot`, kept for good. A new file takes a free slot BESIDE its own
 *                   folder's, so a folder is one patch of the map and a repo is a country. A country
 *                   grows like a sunflower: each of its provinces (its first-level folders) has a
 *                   bearing from the capital and takes the free slots that lie that way, so none is
 *                   walled in by its siblings. A new country is seeded near the middle of its
 *                   CONTINENT (a hash of the folder its neighbours share), with room round it;
 *   when it is full the least recently used file gives up its slot (fewest uses breaks a tie), and
 *                   the new one takes exactly that slot. Nothing else moves, ever.
 *
 * Pure and timerless: time arrives as `now`. Nothing here reads a disk or names a clock.
 */
import { hash32, parentOf } from './globe-atlas.js';
import { normalisePath } from './usage.js';

/** How many slots the globe has. A start (wave-2 brief): about 3.4 degrees between neighbours. */
export const WORLD_SLOTS = 4096;

const DEG = Math.PI / 180;
/** The golden angle: each point of the spiral is this much further round than the one before. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/* ────────────────────────── the lattice and its graph ────────────────────────── */

export interface SlotGraph {
  n: number;
  /** Unit vectors, three a slot: y up, longitude 0 toward +z (gl.ts `latLonToXyz`). */
  xyz: Float32Array;
  /** The same in degrees. */
  lat: Float32Array;
  lon: Float32Array;
  /** Neighbours of slot i: `nbr[nbrStart[i] .. nbrStart[i + 1])`, anticlockwise seen from outside, starting at the lowest. */
  nbrStart: Uint32Array;
  nbr: Uint16Array;
  /**
   * Beside each neighbour, a corner of slot i's cell: `corner[k]` is the Voronoi corner between the
   * neighbour at `k` and the next one round. So the cell's outline is its corners in order, and the
   * edge shared with the neighbour at `k` runs from the corner before `k` to the corner at `k`.
   */
  corner: Uint16Array;
  /** Voronoi corners: unit vectors, three each. One per Delaunay triangle, 2n - 4 of them. */
  voronoi: Float32Array;
  /** The Delaunay triangles, three slots each, anticlockwise seen from outside. */
  tris: Uint16Array;
  /** The angle between neighbouring slots on a perfect hexagonal packing of n: what "one slot across" means. */
  pitch: number;
}

/** N points on the unit sphere, equal area each, on a Fibonacci spiral from the north pole to the south. */
export function fibonacciLattice(n: number): Float64Array {
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * i + 1) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * GOLDEN_ANGLE;
    out[i * 3] = r * Math.sin(a);
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = r * Math.cos(a);
  }
  return out;
}

/**
 * The convex hull of points in convex position (every one a corner), as triangles wound
 * anticlockwise seen from outside. Incremental: each point removes the faces that can see it and
 * joins the rim they leave to itself. The faces that see a point are found by flooding out from one
 * of them, so they are always one patch and the rim is always one loop.
 */
export function convexHull(p: Float64Array, n: number): Uint32Array {
  if (n < 4) throw new Error(`A HULL NEEDS FOUR POINTS — ${n} GIVEN`);
  const cap = Math.max(16, n * 4);
  const fa = new Int32Array(cap), fb = new Int32Array(cap), fc = new Int32Array(cap);
  const nx = new Float64Array(cap), ny = new Float64Array(cap), nz = new Float64Array(cap), nd = new Float64Array(cap);
  /** Directed edge a -> b (a * n + b) to the face that has it in its winding. */
  const edge = new Map<number, number>();
  let faces = 0;

  const plane = (f: number): void => {
    const a = fa[f]! * 3, b = fb[f]! * 3, c = fc[f]! * 3;
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    nx[f] = x; ny[f] = y; nz[f] = z;
    nd[f] = x * p[a]! + y * p[a + 1]! + z * p[a + 2]!;
  };
  const add = (a: number, b: number, c: number): number => {
    const f = faces++;
    fa[f] = a; fb[f] = b; fc[f] = c;
    plane(f);
    edge.set(a * n + b, f); edge.set(b * n + c, f); edge.set(c * n + a, f);
    return f;
  };
  const above = (f: number, i: number): number => nx[f]! * p[i * 3]! + ny[f]! * p[i * 3 + 1]! + nz[f]! * p[i * 3 + 2]! - nd[f]!;

  // Four well-spread points to start from: the first, the one furthest from it, the one furthest
  // from that line, the one furthest from that plane.
  const far = (score: (i: number) => number): number => {
    let best = -1, bestS = -Infinity;
    for (let i = 0; i < n; i++) { const s = score(i); if (s > bestS) { bestS = s; best = i; } }
    return best;
  };
  const i0 = 0;
  const i1 = far((i) => (p[i * 3]! - p[0]!) ** 2 + (p[i * 3 + 1]! - p[1]!) ** 2 + (p[i * 3 + 2]! - p[2]!) ** 2);
  const lx = p[i1 * 3]! - p[0]!, ly = p[i1 * 3 + 1]! - p[1]!, lz = p[i1 * 3 + 2]! - p[2]!;
  const i2 = far((i) => {
    const x = p[i * 3]! - p[0]!, y = p[i * 3 + 1]! - p[1]!, z = p[i * 3 + 2]! - p[2]!;
    return (ly * z - lz * y) ** 2 + (lz * x - lx * z) ** 2 + (lx * y - ly * x) ** 2;
  });
  const mx = p[i2 * 3]! - p[0]!, my = p[i2 * 3 + 1]! - p[1]!, mz = p[i2 * 3 + 2]! - p[2]!;
  const px = ly * mz - lz * my, py = lz * mx - lx * mz, pz = lx * my - ly * mx;
  const side = (i: number): number => px * (p[i * 3]! - p[0]!) + py * (p[i * 3 + 1]! - p[1]!) + pz * (p[i * 3 + 2]! - p[2]!);
  const i3 = far((i) => Math.abs(side(i)));
  if (Math.abs(side(i3)) < 1e-9) throw new Error('THE POINTS LIE IN ONE PLANE — NO HULL');
  // Wind the base so the fourth point is behind it.
  if (side(i3) > 0) { add(i0, i2, i1); add(i0, i1, i3); add(i1, i2, i3); add(i2, i0, i3); }
  else { add(i0, i1, i2); add(i0, i3, i1); add(i1, i3, i2); add(i2, i3, i0); }

  const seenBy = new Int32Array(cap).fill(-1);
  const stack = new Int32Array(cap);
  const visible: number[] = [];
  const rim: number[] = [];
  const EPS = 1e-12;
  for (let i = 0; i < n; i++) {
    if (i === i0 || i === i1 || i === i2 || i === i3) continue;
    // One face that sees the point. The newest faces are the likeliest, so look from the end.
    let seed = -1;
    for (let f = faces - 1; f >= 0; f--) if (above(f, i) > EPS) { seed = f; break; }
    if (seed < 0) throw new Error(`POINT ${i} IS NOT A CORNER OF THE HULL`);
    visible.length = 0;
    rim.length = 0;
    let top = 0;
    stack[top++] = seed;
    seenBy[seed] = i;
    while (top > 0) {
      const f = stack[--top]!;
      visible.push(f);
      const a = fa[f]!, b = fb[f]!, c = fc[f]!;
      for (let k = 0; k < 3; k++) {
        const u = k === 0 ? a : k === 1 ? b : c;
        const v = k === 0 ? b : k === 1 ? c : a;
        const twin = edge.get(v * n + u)!;
        if (seenBy[twin] === i) continue;
        if (above(twin, i) > EPS) { seenBy[twin] = i; stack[top++] = twin; }
        else rim.push(u, v);
      }
    }
    // Remove what sees it, highest index first, so the face moved into each hole is never one of them.
    visible.sort((x, y) => y - x);
    for (const f of visible) {
      edge.delete(fa[f]! * n + fb[f]!); edge.delete(fb[f]! * n + fc[f]!); edge.delete(fc[f]! * n + fa[f]!);
      const last = --faces;
      if (f !== last) {
        fa[f] = fa[last]!; fb[f] = fb[last]!; fc[f] = fc[last]!;
        nx[f] = nx[last]!; ny[f] = ny[last]!; nz[f] = nz[last]!; nd[f] = nd[last]!;
        seenBy[f] = seenBy[last]!;
        edge.set(fa[f]! * n + fb[f]!, f); edge.set(fb[f]! * n + fc[f]!, f); edge.set(fc[f]! * n + fa[f]!, f);
      }
      seenBy[last] = -1;
    }
    for (let k = 0; k < rim.length; k += 2) add(rim[k]!, rim[k + 1]!, i);
  }
  const out = new Uint32Array(faces * 3);
  for (let f = 0; f < faces; f++) { out[f * 3] = fa[f]!; out[f * 3 + 1] = fb[f]!; out[f * 3 + 2] = fc[f]!; }
  return out;
}

/** The lattice of `n` slots with its neighbour graph and Voronoi cells. About 20 ms for 4,096; use `slotGraph` to keep it. */
export function buildSlotGraph(n: number): SlotGraph {
  if (!Number.isInteger(n) || n < 12 || n > 65535) throw new Error(`A GLOBE HAS 12 TO 65,535 SLOTS — ${n} ASKED`);
  const p = fibonacciLattice(n);
  const hull = convexHull(p, n);
  const faces = hull.length / 3;
  const xyz = new Float32Array(p);
  const lat = new Float32Array(n), lon = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lat[i] = Math.asin(Math.max(-1, Math.min(1, p[i * 3 + 1]!))) / DEG;
    lon[i] = Math.atan2(p[i * 3]!, p[i * 3 + 2]!) / DEG;
  }
  // A triangle's outward normal is the centre of the circle through its three slots: a Voronoi corner.
  const voronoi = new Float32Array(faces * 3);
  const tris = new Uint16Array(faces * 3);
  /** For the directed edge a -> b: the third slot of its triangle, and the triangle. */
  const next = new Map<number, number>();
  const first = new Int32Array(n).fill(-1);
  const degree = new Uint8Array(n);
  for (let f = 0; f < faces; f++) {
    const a = hull[f * 3]!, b = hull[f * 3 + 1]!, c = hull[f * 3 + 2]!;
    tris[f * 3] = a; tris[f * 3 + 1] = b; tris[f * 3 + 2] = c;
    const ux = p[b * 3]! - p[a * 3]!, uy = p[b * 3 + 1]! - p[a * 3 + 1]!, uz = p[b * 3 + 2]! - p[a * 3 + 2]!;
    const vx = p[c * 3]! - p[a * 3]!, vy = p[c * 3 + 1]! - p[a * 3 + 1]!, vz = p[c * 3 + 2]! - p[a * 3 + 2]!;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    voronoi[f * 3] = x / l; voronoi[f * 3 + 1] = y / l; voronoi[f * 3 + 2] = z / l;
    // Round a, anticlockwise from outside, b is followed by c; and so on round the triangle.
    next.set(a * n + b, c + f * n); next.set(b * n + c, a + f * n); next.set(c * n + a, b + f * n);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      degree[u] = degree[u]! + 1;
      if (first[u]! < 0 || v < first[u]!) first[u] = v;
    }
  }
  const nbrStart = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) nbrStart[i + 1] = nbrStart[i]! + degree[i]!;
  const nbr = new Uint16Array(nbrStart[n]!);
  const corner = new Uint16Array(nbrStart[n]!);
  for (let i = 0; i < n; i++) {
    let j = first[i]!;
    if (j < 0) throw new Error(`SLOT ${i} HAS NO NEIGHBOURS`);
    for (let k = 0, at = nbrStart[i]!; k < degree[i]!; k++, at++) {
      const packed = next.get(i * n + j);
      if (packed === undefined) throw new Error(`THE HULL IS OPEN AT SLOT ${i}`);
      nbr[at] = j;
      corner[at] = Math.floor(packed / n);
      j = packed % n;
    }
    if (j !== first[i]) throw new Error(`THE CELL OF SLOT ${i} DOES NOT CLOSE`);
  }
  // Hexagonal packing: a cell of area A has neighbours sqrt(2 A / sqrt 3) apart.
  const pitch = Math.sqrt((2 * ((4 * Math.PI) / n)) / Math.sqrt(3));
  return { n, xyz, lat, lon, nbrStart, nbr, corner, voronoi, tris, pitch };
}

const graphs = new Map<number, SlotGraph>();

/** The graph for `n` slots: built the first time it is asked for, the same object ever after. */
export function slotGraph(n: number = WORLD_SLOTS): SlotGraph {
  let g = graphs.get(n);
  if (!g) { g = buildSlotGraph(n); graphs.set(n, g); }
  return g;
}

/**
 * The slot nearest a direction (x, y, z need not be unit), by walking the graph downhill from
 * `hint`: on a Delaunay graph a slot that is not the nearest always has a neighbour that is nearer.
 * With no hint it starts from the slot the spiral puts at that latitude.
 */
export function nearestSlot(g: SlotGraph, x: number, y: number, z: number, hint = -1): number {
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  x /= l; y /= l; z /= l;
  let at = hint >= 0 && hint < g.n ? hint : Math.max(0, Math.min(g.n - 1, Math.round(((1 - y) * g.n - 1) / 2)));
  const p = g.xyz;
  let best = p[at * 3]! * x + p[at * 3 + 1]! * y + p[at * 3 + 2]! * z;
  for (;;) {
    let to = at;
    for (let k = g.nbrStart[at]!; k < g.nbrStart[at + 1]!; k++) {
      const j = g.nbr[k]!;
      const d = p[j * 3]! * x + p[j * 3 + 1]! * y + p[j * 3 + 2]! * z;
      if (d > best) { best = d; to = j; }
    }
    if (to === at) return at;
    at = to;
  }
}

/**
 * The TAKEN slot nearest a direction, within a reach, WITHOUT reading every slot: what the ray is on,
 * for a globe of 4,096 files (workbench-control.ts `PickIndex`; the world layer answers with this).
 *
 * It walks the graph downhill from where the last walk ended to the slot nearest the direction (the
 * ray moves a little between frames, so that is usually no walk at all), then looks at that slot and
 * the two rings of neighbours round it. The lattice's spacing is `pitch` (3.4 degrees for 4,096) and
 * the ray's reach is 4, so every slot within reach of the ray is within two rings of the slot it
 * lands in: about forty dot products, whatever the globe holds. The same answer as reading them all
 * (test/workbench-meet.test.ts holds the two equal over thousands of rays, full globe and sparse).
 *
 * Its arguments are arrays and whole numbers only: this runs for every ray, and a fraction handed to
 * a function that is not inlined is put in a box on the heap.
 */
export class SlotIndex {
  private from = -1;
  constructor(readonly graph: SlotGraph, private readonly cosReach: number) {}

  /** The slot `taken[slot] >= 0` nearest the unit direction `dir`, no farther than the reach; -1 for none. */
  nearest(dir: ArrayLike<number>, taken: ArrayLike<number>): number {
    const g = this.graph;
    const x = dir[0]!, y = dir[1]!, z = dir[2]!;
    const p = g.xyz;
    let at = this.from >= 0 && this.from < g.n ? this.from : Math.max(0, Math.min(g.n - 1, Math.round(((1 - y) * g.n - 1) / 2)));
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
    this.from = at;
    let best = this.cosReach;
    let found = -1;
    if (taken[at]! >= 0 && near >= best) { best = near; found = at; }
    for (let k = g.nbrStart[at]!; k < g.nbrStart[at + 1]!; k++) {
      const j = g.nbr[k]!;
      if (taken[j]! >= 0) {
        const d = p[j * 3]! * x + p[j * 3 + 1]! * y + p[j * 3 + 2]! * z;
        // Of two equally near, the later slot: as reading them in order would have it.
        if (d > best || (d === best && j > found)) { best = d; found = j; }
      }
      for (let m = g.nbrStart[j]!; m < g.nbrStart[j + 1]!; m++) {
        const i = g.nbr[m]!;
        if (taken[i]! < 0) continue;
        const d = p[i * 3]! * x + p[i * 3 + 1]! * y + p[i * 3 + 2]! * z;
        if (d > best || (d === best && i > found)) { best = d; found = i; }
      }
    }
    return found;
  }
}

/** The slot nearest a latitude and longitude in degrees. */
export function slotAt(g: SlotGraph, lat: number, lon: number, hint = -1): number {
  const la = lat * DEG, lo = lon * DEG;
  return nearestSlot(g, Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo), hint);
}

/* ────────────────────────── where a path belongs: its country and its province ────────────────────────── */

export interface PlaceRoots {
  /** Folders that are each one country: a repo's root, a drive's project root. Normalised. */
  roots?: readonly string[];
  /** Folders whose CHILDREN are each a country: `C:/dev`. Normalised. */
  containers?: readonly string[];
}

export interface Place {
  /** The continent: the folder the country is in (`c:/dev`), which its neighbours share. */
  continent: string;
  /** The country: a repo, a top-level folder, or a drive (`c:`). */
  country: string;
  /** The province: the country's own first-level folder this path is under, or the country itself for what lies in its root. */
  province: string;
  /** The folder the path is in. */
  dir: string;
}

const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/** The first `count` segments of a normalised path. */
function head(segments: readonly string[], count: number): string {
  return segments.slice(0, Math.max(1, count)).join('/');
}

/**
 * The country a path belongs to. In order: the deepest known root it is under (a repo is a country);
 * a child of a container (`C:/dev/TheStalker` under `C:/dev`); under a user profile, the profile's
 * own first-level folder (`C:/Users/wills/Documents`); otherwise the drive's first-level folder
 * (`Z:/01_PROJECTS`). What lies directly in a drive's root belongs to the drive (`c:`). A country is
 * always a folder: for a file directly inside one of these it is that folder, never the file.
 */
export function countryOf(path: string, known: PlaceRoots = {}): string {
  const p = normalisePath(path);
  let best = '';
  for (const raw of known.roots ?? []) {
    const root = normalisePath(raw);
    if (root.length > best.length && under(p, root)) best = root;
  }
  const segments = p.split('/');
  for (const raw of known.containers ?? []) {
    const box = normalisePath(raw);
    if (!under(p, box) || p === box) continue;
    const depth = box.split('/').length + 1;
    // A file directly in the container is the container's own.
    const child = segments.length > depth ? head(segments, depth) : box;
    if (child.length > best.length) best = child;
  }
  if (best) return best;
  // Never the path itself unless it is a bare drive: a country is a folder that holds things.
  const dirs = Math.max(1, segments.length - 1);
  // A network share: `//server/share` is its drive, the folder under it the country.
  if (p.startsWith('//')) return head(segments, Math.max(4, Math.min(5, dirs)));
  if (segments[1] === 'users' && segments.length > 3) return head(segments, Math.min(4, dirs));
  return head(segments, Math.min(2, dirs));
}

/** Country, province and folder of a path. A root itself is the capital of its own country. */
export function placeOf(path: string, known: PlaceRoots = {}): Place {
  const p = normalisePath(path);
  const country = countryOf(p, known);
  const dir = p === country ? country : parentOf(p) || country;
  const depth = country.split('/').length;
  const segments = p.split('/');
  // The first-level folder under the country, when the path is inside one (not merely in the root).
  const province = segments.length > depth + 1 && under(p, country) ? head(segments, depth + 1) : country;
  return { continent: parentOf(country) || '#drives', country, province, dir: under(dir, country) ? dir : country };
}

/** A place's name as it is engraved on the map: the last folder of its path, upper case; a drive is `C:`. */
export function placeName(root: string): string {
  const p = normalisePath(root);
  return (p.split('/').pop() || p).toUpperCase();
}

/* ────────────────────────── the table ────────────────────────── */

export interface SlotRecord {
  /** Normalised path: the key. */
  path: string;
  slot: number;
  /** ms since epoch. */
  firstSeen: number;
  lastUsed: number;
  useCount: number;
}

export interface ClaimResult {
  record: SlotRecord;
  /** True when the path had no slot before this call. */
  created: boolean;
  /** The file that gave up this slot, when the globe was full. */
  evicted: SlotRecord | null;
}

/** One row of the stored table: path, slot, firstSeen, lastUsed, useCount. */
export type SlotRow = [string, number, number, number, number];

export interface SlotFile {
  v: 2;
  n: number;
  slots: SlotRow[];
}

/** A pin of the old atlas (`globe-atlas.json` before 2026-11-30). */
export interface LegacyPin { lat: number; lon: number; firstSeen?: number }

export interface MigrationReport {
  /** Entries that were given a slot. */
  placed: number;
  /** Entries left out because the old atlas held more than the globe has slots: the oldest. */
  dropped: number;
  /** The furthest any pin moved, degrees of arc. */
  maxMoveDeg: number;
  meanMoveDeg: number;
}

/** A new country wants this many free slots between it and the next one, when the map has them. */
const SEED_ROOM = 5;
/**
 * What a free slot is worth to a file looking for one beside its own (see `SlotTable.beside`): a
 * neighbour in its own folder, a neighbour in its own province, lying in the direction its province
 * grows, and (against) each slot further from the capital.
 */
const BESIDE = Object.freeze({ folder: 4, province: 1, bearing: 3, distance: 0.12, open: 0.25 });

export class SlotTable {
  readonly graph: SlotGraph;
  /** By slot: who is there. */
  readonly owner: (SlotRecord | null)[];
  private readonly byPath = new Map<string, SlotRecord>();
  /** Every folder, to the slots of the files directly in it. */
  private readonly folders = new Map<string, Set<number>>();
  /** Every province, to the slots under it. */
  private readonly provinces = new Map<string, Set<number>>();
  /** By slot: the country, as an index into `lands`; -1 when free. */
  private readonly countryAt: Int32Array;
  private readonly countryIds = new Map<string, number>();
  /** By country: its slots; where it began (its capital), and when. */
  private readonly lands: Set<number>[] = [];
  private readonly capitals: number[] = [];
  private readonly founded: number[] = [];
  private known: PlaceRoots;
  private used = 0;
  /** Bumped by every change of who owns what: a reader that has seen `rev` has seen the map. */
  rev = 0;
  // Scratch for the searches: nothing below allocates per claim.
  private readonly mark: Int32Array;
  private readonly markFolder: Int32Array;
  private readonly markSeen: Int32Array;
  private readonly queue: Uint16Array;
  private readonly depth: Uint16Array;
  private readonly room: Uint16Array;
  private stamp = 0;

  constructor(graph: SlotGraph = slotGraph(), known: PlaceRoots = {}) {
    this.graph = graph;
    this.known = known;
    this.owner = new Array<SlotRecord | null>(graph.n).fill(null);
    this.countryAt = new Int32Array(graph.n).fill(-1);
    this.mark = new Int32Array(graph.n);
    this.markFolder = new Int32Array(graph.n);
    this.markSeen = new Int32Array(graph.n);
    this.queue = new Uint16Array(graph.n);
    this.depth = new Uint16Array(graph.n);
    this.room = new Uint16Array(graph.n);
  }

  get size(): number { return this.used; }
  get full(): boolean { return this.used >= this.graph.n; }
  get(path: string): SlotRecord | undefined { return this.byPath.get(normalisePath(path)); }
  records(): IterableIterator<SlotRecord> { return this.byPath.values(); }

  /**
   * The roots countries are read from (a repo found later, a new dev root). Slots never move; only
   * which country each is counted in, which is what new files are placed beside.
   */
  setRoots(known: PlaceRoots): void {
    this.known = known;
    this.folders.clear();
    this.provinces.clear();
    this.countryIds.clear();
    this.lands.length = 0;
    this.capitals.length = 0;
    this.founded.length = 0;
    this.countryAt.fill(-1);
    for (const r of this.byPath.values()) this.index(r);
    this.rev++;
  }

  private index(r: SlotRecord): void {
    const place = placeOf(r.path, this.known);
    let id = this.countryIds.get(place.country);
    if (id === undefined) {
      id = this.lands.length;
      this.countryIds.set(place.country, id);
      this.lands.push(new Set());
      this.capitals.push(r.slot);
      this.founded.push(Infinity);
    }
    // The capital is where the country's earliest file is.
    if (r.firstSeen < this.founded[id]! || (r.firstSeen === this.founded[id] && r.slot < this.capitals[id]!)) { this.founded[id] = r.firstSeen; this.capitals[id] = r.slot; }
    this.countryAt[r.slot] = id;
    this.lands[id]!.add(r.slot);
    for (const [map, key] of [[this.folders, place.dir], [this.provinces, place.province]] as const) {
      let set = map.get(key);
      if (!set) { set = new Set(); map.set(key, set); }
      set.add(r.slot);
    }
  }

  private unindex(r: SlotRecord): void {
    const place = placeOf(r.path, this.known);
    const id = this.countryAt[r.slot]!;
    this.countryAt[r.slot] = -1;
    if (id >= 0) {
      this.lands[id]!.delete(r.slot);
      // Emptied: whoever comes back founds it again, wherever that is.
      if (!this.lands[id]!.size) this.founded[id] = Infinity;
    }
    for (const [map, key] of [[this.folders, place.dir], [this.provinces, place.province]] as const) {
      const set = map.get(key);
      if (!set) continue;
      set.delete(r.slot);
      if (!set.size) map.delete(key);
    }
  }

  private put(r: SlotRecord): void {
    this.owner[r.slot] = r;
    this.byPath.set(r.path, r);
    this.index(r);
    this.used++;
    this.rev++;
  }

  private drop(r: SlotRecord): void {
    this.unindex(r);
    this.owner[r.slot] = null;
    this.byPath.delete(r.path);
    this.used--;
    this.rev++;
  }

  /** A use of a path that already has its slot. False when it has none. */
  touch(path: string, now: number): boolean {
    const r = this.byPath.get(normalisePath(path));
    if (!r) return false;
    // One access is one use, however many times it is reported.
    if (now > r.lastUsed) { r.lastUsed = now; r.useCount++; }
    return true;
  }

  /**
   * The slot for a path: the one it has, or a new one beside its folder. When the globe is full the
   * least recently used file gives up its slot and this one takes it.
   */
  claim(path: string, now: number): ClaimResult {
    const key = normalisePath(path);
    const have = this.byPath.get(key);
    if (have) { this.touch(key, now); return { record: have, created: false, evicted: null }; }
    let slot = this.findSlot(placeOf(key, this.known));
    let evicted: SlotRecord | null = null;
    if (slot < 0) {
      evicted = this.leastUsed();
      if (!evicted) throw new Error('THE GLOBE HAS NO SLOTS');
      this.drop(evicted);
      slot = evicted.slot;
    }
    const record: SlotRecord = { path: key, slot, firstSeen: now, lastUsed: now, useCount: 1 };
    this.put(record);
    return { record, created: true, evicted };
  }

  /** Give a path's slot back. For a file that is known to be gone for good; nothing calls it on its own. */
  release(path: string): SlotRecord | null {
    const r = this.byPath.get(normalisePath(path));
    if (!r) return null;
    this.drop(r);
    return r;
  }

  /** Who goes when the globe is full: the least recently used; of those, the least used; of those, the first seen. */
  leastUsed(): SlotRecord | null {
    let worst: SlotRecord | null = null;
    for (const r of this.byPath.values()) {
      if (!worst
        || r.lastUsed < worst.lastUsed
        || (r.lastUsed === worst.lastUsed && (r.useCount < worst.useCount
          || (r.useCount === worst.useCount && (r.firstSeen < worst.firstSeen
            || (r.firstSeen === worst.firstSeen && r.path < worst.path)))))) worst = r;
    }
    return worst;
  }

  /* ── finding a free slot ── */

  /**
   * A free slot beside a country's own, for a file of `place`. A country grows like a sunflower: each
   * province has a bearing from the capital (a hash of its path), and takes the free slots that lie
   * that way, so provinces are wedges that all reach the open edge and none is walled in by its
   * siblings. Among the free slots touching the province, the best touches the most slots of the
   * file's own folder, then of its province, lies nearest the bearing, and is nearest the capital.
   * A province with no free slot touching it (or none yet on the map) starts again on the country's
   * edge, as near its bearing as there is. -1 when the country has no free slot beside it at all.
   */
  private beside(place: Place, id: number): number {
    const g = this.graph;
    const p = g.xyz;
    const land = this.lands[id]!;
    const province = this.provinces.get(place.province);
    const folder = this.folders.get(place.dir);
    const inProvince = ++this.stamp;
    if (province) for (const s of province) this.mark[s] = inProvince;
    const inFolder = ++this.stamp;
    if (folder) for (const s of folder) this.markFolder[s] = inFolder;
    // The capital, a frame on the sphere there, and this province's bearing in it.
    const c = this.capitals[id]!;
    const cx = p[c * 3]!, cy = p[c * 3 + 1]!, cz = p[c * 3 + 2]!;
    const up = Math.abs(cy) < 0.9;
    let ex = up ? cz : 0, ey = up ? 0 : -cz, ez = up ? -cx : cy;
    const el = Math.hypot(ex, ey, ez) || 1;
    ex /= el; ey /= el; ez /= el;
    const fx = cy * ez - cz * ey, fy = cz * ex - cx * ez, fz = cx * ey - cy * ex;
    const angle = (hash32(`${place.province}#bearing`) / 0x100000000) * Math.PI * 2;
    const bx = Math.cos(angle) * ex + Math.sin(angle) * fx, by = Math.cos(angle) * ey + Math.sin(angle) * fy, bz = Math.cos(angle) * ez + Math.sin(angle) * fz;
    for (const base of [province, land]) {
      if (!base || !base.size) continue;
      const seen = ++this.stamp;
      let best = -1, bestScore = -Infinity;
      for (const s of base) {
        for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
          const j = g.nbr[k]!;
          if (this.owner[j] !== null || this.markSeen[j] === seen) continue;
          this.markSeen[j] = seen;
          let inF = 0, inP = 0, open = 0;
          for (let m = g.nbrStart[j]!; m < g.nbrStart[j + 1]!; m++) {
            const q = g.nbr[m]!;
            if (this.owner[q] === null) { open++; continue; }
            if (this.markFolder[q] === inFolder) inF++;
            if (this.mark[q] === inProvince) inP++;
          }
          const jx = p[j * 3]!, jy = p[j * 3 + 1]!, jz = p[j * 3 + 2]!;
          const along = jx * cx + jy * cy + jz * cz;
          const tx = jx - along * cx, ty = jy - along * cy, tz = jz - along * cz;
          const tl = Math.hypot(tx, ty, tz);
          const bearing = tl > 1e-6 ? (tx * bx + ty * by + tz * bz) / tl : 0;
          const away = Math.acos(Math.max(-1, Math.min(1, along))) / g.pitch;
          const score = inF * BESIDE.folder + inP * BESIDE.province + bearing * BESIDE.bearing - away * BESIDE.distance + open * BESIDE.open;
          if (score > bestScore || (score === bestScore && j < best)) { bestScore = score; best = j; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  /** The free slot the fewest steps from any slot of `from`, or -1. */
  private beyond(from: Iterable<number>): number {
    const g = this.graph;
    const stamp = ++this.stamp;
    let head = 0, tail = 0;
    for (const s of from) { this.mark[s] = stamp; this.queue[tail++] = s; }
    while (head < tail) {
      const s = this.queue[head++]!;
      for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
        const j = g.nbr[k]!;
        if (this.mark[j] === stamp) continue;
        if (this.owner[j] === null) return j;
        this.mark[j] = stamp;
        this.queue[tail++] = j;
      }
    }
    return -1;
  }

  /** How many steps each slot is from the nearest taken one, into `room` (0 on a taken slot). */
  private clearance(): void {
    const g = this.graph;
    const stamp = ++this.stamp;
    let head = 0, tail = 0;
    for (let s = 0; s < g.n; s++) if (this.owner[s]) { this.mark[s] = stamp; this.room[s] = 0; this.queue[tail++] = s; }
    while (head < tail) {
      const s = this.queue[head++]!;
      for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
        const j = g.nbr[k]!;
        if (this.mark[j] === stamp) continue;
        this.mark[j] = stamp;
        this.room[j] = this.room[s]! + 1;
        this.queue[tail++] = j;
      }
    }
  }

  /** How many steps each slot is from `from`, into `depth`. */
  private rings(from: number): void {
    const g = this.graph;
    const stamp = ++this.stamp;
    let head = 0, tail = 0;
    this.mark[from] = stamp; this.depth[from] = 0; this.queue[tail++] = from;
    while (head < tail) {
      const s = this.queue[head++]!;
      for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
        const j = g.nbr[k]!;
        if (this.mark[j] === stamp) continue;
        this.mark[j] = stamp;
        this.depth[j] = this.depth[s]! + 1;
        this.queue[tail++] = j;
      }
    }
  }

  /** Where a continent is centred: a hash of the folder its countries share. The same on every machine. */
  continentSlot(continent: string): number {
    return hash32(`${continent}#continent`) % this.graph.n;
  }

  /** Where a country began: its capital. -1 for a country that is not on the map. */
  capitalOf(country: string): number {
    const id = this.countryIds.get(normalisePath(country));
    return id === undefined || !this.lands[id]!.size ? -1 : this.capitals[id]!;
  }

  /** A free slot for a path at `place`, or -1 when there is none anywhere. */
  private findSlot(place: Place): number {
    if (this.full) return -1;
    const id = this.countryIds.get(place.country);
    if (id !== undefined && this.lands[id]!.size) {
      const slot = this.beside(place, id);
      // The country is hemmed in on every side: the nearest free slot beyond its neighbours.
      return slot >= 0 ? slot : this.beyond(this.lands[id]!);
    }
    // A new country: as near the middle of its continent as it can be with room round it to grow.
    const centre = this.continentSlot(place.continent);
    if (this.used === 0) return centre;
    this.clearance();
    this.rings(centre);
    let seed = -1, score = -Infinity;
    for (let s = 0; s < this.graph.n; s++) {
      if (this.owner[s]) continue;
      const v = Math.min(this.room[s]!, SEED_ROOM) * 2 - this.depth[s]!;
      if (v > score) { score = v; seed = s; }
    }
    return seed;
  }

  /** The free slot nearest `slot` (itself, when it is free), or -1. */
  nearestFree(slot: number): number {
    if (this.owner[slot] === null) return slot;
    if (this.full) return -1;
    const g = this.graph;
    const stamp = ++this.stamp;
    const p = g.xyz;
    const x = p[slot * 3]!, y = p[slot * 3 + 1]!, z = p[slot * 3 + 2]!;
    let head = 0, tail = 0;
    this.mark[slot] = stamp; this.depth[slot] = 0; this.queue[tail++] = slot;
    let best = -1, bestDot = -2, stopAt = 0xffff;
    while (head < tail) {
      const s = this.queue[head++]!;
      const d = this.depth[s]!;
      // Rings are not circles: look one ring past the first free slot, and take the truly nearest.
      if (d > stopAt) break;
      for (let k = g.nbrStart[s]!; k < g.nbrStart[s + 1]!; k++) {
        const j = g.nbr[k]!;
        if (this.mark[j] === stamp) continue;
        this.mark[j] = stamp;
        this.depth[j] = d + 1;
        this.queue[tail++] = j;
        if (this.owner[j] !== null) continue;
        if (stopAt === 0xffff) stopAt = d + 1;
        const dot = p[j * 3]! * x + p[j * 3 + 1]! * y + p[j * 3 + 2]! * z;
        if (dot > bestDot) { bestDot = dot; best = j; }
      }
    }
    return best;
  }

  /* ── the old atlas, once ── */

  /**
   * Bring the old atlas's pins in: each goes to the free slot nearest its old latitude and
   * longitude, oldest first (as it happened). When there are more pins than slots the oldest are
   * left out. Paths that already have a slot keep it.
   */
  migrate(pins: Readonly<Record<string, LegacyPin>>): MigrationReport {
    const g = this.graph;
    const rows = Object.entries(pins)
      .filter(([path, pin]) => path && pin && Number.isFinite(pin.lat) && Number.isFinite(pin.lon))
      .map(([path, pin]) => ({ path: normalisePath(path), lat: pin.lat, lon: pin.lon, firstSeen: Number.isFinite(pin.firstSeen) ? Number(pin.firstSeen) : 0 }))
      .filter((row) => !this.byPath.has(row.path))
      .sort((a, b) => a.firstSeen - b.firstSeen || (a.path < b.path ? -1 : 1));
    const room = Math.max(0, g.n - this.used);
    const kept = rows.slice(Math.max(0, rows.length - room));
    let maxMove = 0, sumMove = 0;
    for (const row of kept) {
      const slot = this.nearestFree(slotAt(g, row.lat, row.lon));
      if (slot < 0) break;
      this.put({ path: row.path, slot, firstSeen: row.firstSeen, lastUsed: row.firstSeen, useCount: 1 });
      const la = row.lat * DEG, lo = row.lon * DEG;
      const dot = Math.cos(la) * Math.sin(lo) * g.xyz[slot * 3]! + Math.sin(la) * g.xyz[slot * 3 + 1]! + Math.cos(la) * Math.cos(lo) * g.xyz[slot * 3 + 2]!;
      const move = Math.acos(Math.max(-1, Math.min(1, dot))) / DEG;
      maxMove = Math.max(maxMove, move);
      sumMove += move;
    }
    return { placed: kept.length, dropped: rows.length - kept.length, maxMoveDeg: maxMove, meanMoveDeg: kept.length ? sumMove / kept.length : 0 };
  }

  /* ── the file ── */

  toFile(): SlotFile {
    const slots: SlotRow[] = [];
    for (const r of this.byPath.values()) slots.push([r.path, r.slot, r.firstSeen, r.lastUsed, r.useCount]);
    slots.sort((a, b) => a[1] - b[1]);
    return { v: 2, n: this.graph.n, slots };
  }

  /**
   * Read a stored table. A row whose slot is out of range, or already taken by an earlier row, is
   * placed again as a new file would be (it keeps its dates); a malformed row is skipped; a table
   * stored for a globe of another size is brought over by position. Returns how many rows were
   * placed again.
   */
  load(file: SlotFile): number {
    const again: SlotRow[] = [];
    const old = file.n !== this.graph.n && Number.isInteger(file.n) && file.n >= 12 && file.n <= 65535 ? fibonacciLattice(file.n) : null;
    for (const row of file.slots) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) continue;
      const path = normalisePath(row[0]);
      if (this.byPath.has(path)) continue;
      let slot = Number(row[1]);
      // Stored for a globe of another size: the free slot nearest where it was.
      if (old) slot = Number.isInteger(slot) && slot >= 0 && slot < file.n ? this.nearestFree(nearestSlot(this.graph, old[slot * 3]!, old[slot * 3 + 1]!, old[slot * 3 + 2]!)) : -1;
      if (!Number.isInteger(slot) || slot < 0 || slot >= this.graph.n || this.owner[slot]) { again.push(row); continue; }
      this.put({ path, slot, firstSeen: Number(row[2]) || 0, lastUsed: Number(row[3]) || 0, useCount: Math.max(1, Number(row[4]) || 1) });
    }
    let moved = 0;
    for (const row of again) {
      if (this.full) break;
      const path = normalisePath(row[0]);
      if (this.byPath.has(path)) continue;
      const slot = this.findSlot(placeOf(path, this.known));
      if (slot < 0) break;
      this.put({ path, slot, firstSeen: Number(row[2]) || 0, lastUsed: Number(row[3]) || 0, useCount: Math.max(1, Number(row[4]) || 1) });
      moved++;
    }
    return moved;
  }
}

/** True for a stored file in this module's format. */
export function isSlotFile(value: unknown): value is SlotFile {
  if (!value || typeof value !== 'object') return false;
  const f = value as Partial<SlotFile>;
  return f.v === 2 && Number.isInteger(f.n) && Array.isArray(f.slots);
}

/* ────────────────────────── what the window is sent ────────────────────────── */

export interface WorldEntry {
  slot: number;
  /** Normalised path. */
  path: string;
  /** ms since epoch. */
  lastUsed: number;
  useCount: number;
  /** Known to be a folder. */
  dir?: boolean;
  /** Known not to resolve any more: drawn broken, never hidden. */
  missing?: boolean;
  /**
   * WHOSE MAP (William, 2026-11-30: all of it). Three optional facts, each absent when not known:
   *   `agentAt`  ms since epoch of the newest write or edit by an agent's session;
   *   `youAt`    ms since epoch of the newest change seen on disk WHILE NO AGENT WAS ACTIVE: not in
   *              a generated folder, not this program's own write, and no agent session anywhere
   *              showing any activity from ten minutes before it to one minute after, with every
   *              session in sight for all of that (services/workbench-sources.ts has the whole
   *              rule; restated 2026-11-30). Who made a change on disk cannot be known from
   *              outside: words on screen must not claim more than "changed on disk, no agent
   *              active". THE MAP HAS NO THIRD STAMP: a change seen while an agent WAS active
   *              (whose hand it was is not known) gets no `youAt` and no other mark here; the
   *              "since you left" report has a word for it (`SinceWho` 'command'), the map does not;
   *   `nodes`    ids of the board nodes bound to this path (a repo, folder or file node).
   * A file can have all three. `lastUsed` stays what it was: the newest of any use.
   */
  agentAt?: number;
  youAt?: number;
  nodes?: string[];
}

/** The whole map, for the window: who is in which slot, and the roots countries are read from. */
export interface WorldSnapshot {
  n: number;
  /** The table's `rev` when this was taken: the same number is the same map. */
  rev: number;
  /** ms since epoch. */
  at: number;
  roots: string[];
  containers: string[];
  entries: WorldEntry[];
  /**
   * WHAT IS LEFT OFF IS SAID (2026-12-01): how many BOARD NODES are not on this map because the path
   * each is bound to is not a place (outside the trusted folders, or a secret). A COUNT and nothing
   * else: no node's id and no path rides here, a secret's least of all. A whole number from 1 to
   * `WORLD_NODES_LEFT_OUT_MAX`; absent is "none", and is how a main that does not say is read.
   */
  nodesLeftOut?: number;
}

/** The most `WorldSnapshot.nodesLeftOut` can say: as many as the globe has slots. */
export const WORLD_NODES_LEFT_OUT_MAX = 4096;

/** What a map from main was, when it could be read; or why it could not, in words. */
export type WorldSnapshotRead = { ok: true; snapshot: WorldSnapshot } | { ok: false; reason: string };

/** The longest path a map may carry: Windows' own long-path limit. */
const PATH_MAX = 32_767;

/*
 * WHOSE MAP: the bounds on the three facts (`agentAt`, `youAt`, `nodes`). One definition for both
 * ends: `snapshotOf` leaves out anything outside them, so main never sends a map `readWorldSnapshot`
 * would refuse, and the reader refuses a map that carries one all the same.
 */

/** A stamp is a time this program could have seen: from the year 2000 to the year 2100, in ms since epoch. */
export const WORLD_STAMP_MIN = Date.UTC(2000, 0, 1);
export const WORLD_STAMP_MAX = Date.UTC(2100, 0, 1);
/** The most board nodes one path carries, and the longest id. (An id is the board schema's: `^[a-z0-9_]+$`.) */
export const WORLD_NODES_MAX = 16;
export const WORLD_NODE_ID_MAX = 64;
const NODE_ID = /^[a-z0-9_]+$/;

export function isWorldStamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= WORLD_STAMP_MIN && value <= WORLD_STAMP_MAX;
}

export function isWorldNodeId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= WORLD_NODE_ID_MAX && NODE_ID.test(value);
}

/** What is known of one path beyond its slot: what `snapshotOf` is told, and copies onto the entry. */
export interface WorldFacts {
  dir?: boolean;
  missing?: boolean;
  agentAt?: number;
  youAt?: number;
  nodes?: readonly string[];
}

/**
 * A map as it arrived over IPC (`workbench:world`), CHECKED before any of it is drawn. It is taken
 * whole or not at all: a snapshot with one entry that cannot be read is refused, in words that say
 * which and why, and the window goes on showing what it had. What comes back is a copy holding only
 * the fields this module knows, so nothing main (or anything pretending to be main) added rides in.
 *
 * `slots` is the globe this window draws (`WORLD_SLOTS`): a map cut for another number of slots is
 * refused rather than rebuilt for, because the two sides would then disagree about where a file is.
 */
export function readWorldSnapshot(raw: unknown, slots: number = WORLD_SLOTS): WorldSnapshotRead {
  const no = (reason: string): WorldSnapshotRead => ({ ok: false, reason });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('IT IS NOT A MAP');
  const o = raw as Record<string, unknown>;
  if (o['n'] !== slots) return no(`IT IS CUT FOR ${typeof o['n'] === 'number' ? o['n'] : 'AN UNKNOWN NUMBER OF'} SLOTS — THIS GLOBE HAS ${slots}`);
  if (typeof o['rev'] !== 'number' || !Number.isFinite(o['rev'])) return no('IT HAS NO REVISION');
  if (typeof o['at'] !== 'number' || !Number.isFinite(o['at'])) return no('IT HAS NO TIME');
  const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length <= PATH_MAX) ? (v as string[]).slice() : null);
  const roots = strings(o['roots']);
  const containers = strings(o['containers']);
  if (!roots || !containers) return no('ITS ROOTS ARE NOT A LIST OF PATHS');
  if (!Array.isArray(o['entries'])) return no('IT HAS NO ENTRIES');
  const list = o['entries'] as unknown[];
  if (list.length > slots) return no(`IT HAS ${list.length} ENTRIES FOR ${slots} SLOTS`);
  const taken = new Uint8Array(slots);
  const entries: WorldEntry[] = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object') return no(`ENTRY ${i} IS NOT AN ENTRY`);
    const slot = e['slot'];
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= slots) return no(`ENTRY ${i} NAMES NO SLOT OF THIS GLOBE`);
    if (taken[slot]) return no(`SLOT ${slot} HAS TWO FILES`);
    taken[slot] = 1;
    const path = e['path'];
    if (typeof path !== 'string' || !path || path.length > PATH_MAX) return no(`ENTRY ${i} (SLOT ${slot}) HAS NO PATH`);
    const lastUsed = e['lastUsed'], useCount = e['useCount'];
    if (typeof lastUsed !== 'number' || !Number.isFinite(lastUsed)) return no(`ENTRY ${i} (SLOT ${slot}) HAS NO TIME`);
    const entry: WorldEntry = { slot, path, lastUsed, useCount: typeof useCount === 'number' && Number.isFinite(useCount) && useCount >= 0 ? useCount : 1 };
    if (e['dir'] === true) entry.dir = true;
    if (e['missing'] === true) entry.missing = true;
    // WHOSE MAP. Absent is "not known" and is the only way to say it: a stamp that is there and is
    // not a time (a word, null, NaN, the year 1970 or 2300) refuses the map, as any bad entry does.
    for (const key of ['agentAt', 'youAt'] as const) {
      const stamp = e[key];
      if (stamp === undefined) continue;
      if (!isWorldStamp(stamp)) return no(`ENTRY ${i} (SLOT ${slot}) HAS A STAMP THAT IS NOT A TIME (${key})`);
      entry[key] = stamp;
    }
    const nodes = e['nodes'];
    if (nodes !== undefined) {
      if (!Array.isArray(nodes) || nodes.length > WORLD_NODES_MAX) return no(`ENTRY ${i} (SLOT ${slot}) HAS NODES THAT ARE NOT A SHORT LIST`);
      if (!nodes.every(isWorldNodeId)) return no(`ENTRY ${i} (SLOT ${slot}) NAMES A NODE THAT IS NOT A BOARD NODE'S ID`);
      if (nodes.length) entry.nodes = (nodes as string[]).slice();
    }
    entries.push(entry);
  }
  const snapshot: WorldSnapshot = { n: slots, rev: o['rev'], at: o['at'], roots, containers, entries };
  // How many board nodes main left off the map. Absent is "none". Present, it is a whole number in range or the map is
  // refused, as for any other bad field: a count that is drawn is not taken on trust.
  if ('nodesLeftOut' in o && o['nodesLeftOut'] !== undefined) {
    const left = o['nodesLeftOut'];
    if (typeof left !== 'number' || !Number.isInteger(left) || left < 0 || left > WORLD_NODES_LEFT_OUT_MAX) return no(`ITS COUNT OF BOARD NODES LEFT OUT IS NOT A WHOLE NUMBER FROM 0 TO ${WORLD_NODES_LEFT_OUT_MAX}`);
    snapshot.nodesLeftOut = left;
  }
  return { ok: true, snapshot };
}

/**
 * The table as the window is sent it. `facts` says what else is known of a path (the store's: what
 * the disk said, whose touch, which board nodes). A stamp outside the bounds above, an id that is
 * not one, and ids past the sixteenth are LEFT OUT here, never sent to be refused.
 * `more.nodesLeftOut`: how many board nodes are not on the map. None, or not a whole number above
 * zero, and the field is left out; more than `WORLD_NODES_LEFT_OUT_MAX` is said as that many.
 */
export function snapshotOf(table: SlotTable, known: PlaceRoots, at: number, facts?: (path: string) => WorldFacts | undefined, more?: { nodesLeftOut?: number }): WorldSnapshot {
  const entries: WorldEntry[] = [];
  for (const r of table.records()) {
    const e: WorldEntry = { slot: r.slot, path: r.path, lastUsed: r.lastUsed, useCount: r.useCount };
    const f = facts?.(r.path);
    if (f?.dir) e.dir = true;
    if (f?.missing) e.missing = true;
    if (f && isWorldStamp(f.agentAt)) e.agentAt = f.agentAt;
    if (f && isWorldStamp(f.youAt)) e.youAt = f.youAt;
    if (f?.nodes?.length) {
      const ids = f.nodes.filter(isWorldNodeId).slice(0, WORLD_NODES_MAX);
      if (ids.length) e.nodes = ids;
    }
    entries.push(e);
  }
  entries.sort((a, b) => a.slot - b.slot);
  const snapshot: WorldSnapshot = { n: table.graph.n, rev: table.rev, at, roots: [...(known.roots ?? [])].map(normalisePath), containers: [...(known.containers ?? [])].map(normalisePath), entries };
  const left = more?.nodesLeftOut;
  if (typeof left === 'number' && Number.isInteger(left) && left > 0) snapshot.nodesLeftOut = Math.min(left, WORLD_NODES_LEFT_OUT_MAX);
  return snapshot;
}
