/**
 * The Workbench's map (docs/14-WORKBENCH.md § The world): who owns each slot, and the lines that
 * follow from it.
 *
 * A slot belongs to the file in it, and through the file's path to a COUNTRY (a repo, a top-level
 * folder, a drive) and inside that to a PROVINCE (the country's own first-level folder). Every slot
 * has a cell (workbench-slots.ts: its Voronoi polygon), and a BORDER is a cell edge whose two sides
 * belong to different places:
 *
 *   coast      a country against ground nobody has claimed: the outline of the country;
 *   country    two countries that touch: the strongest stroke;
 *   province   two provinces of one country: a fainter one.
 *
 * Each edge is one straight segment between two Voronoi corners. They are two degrees of arc apart
 * at 4,096 slots, so the chord leaves the sphere by less than a five-thousandth of its radius: a
 * great-circle segment to within a tenth of a pixel. All of it goes into buffers that are rebuilt
 * only when ownership changes, never per frame.
 *
 * A country also has a SIGNATURE, so a place can be told from its neighbour at a glance: one of
 * four ground tints and one of twelve frame motifs (workbench-icons.ts), from a hash of its root so
 * it is the same every run, moved on only where two countries that touch would otherwise match.
 *
 * Pure. No WebGL, no clock.
 */
import { GLYPH_NAME, glyphOf, hash32, type HoloGlyph } from './globe-atlas.js';
import { FRAME_MOTIFS, LIGHT } from './workbench-icons.js';
import { placeName, placeOf, type PlaceRoots, type SlotGraph, type WorldEntry } from './workbench-slots.js';

export interface Country {
  /** Its root folder, normalised: `c:/dev/skynetos`. */
  root: string;
  /** As engraved: `SKYNETOS`. */
  name: string;
  /** How many slots it holds. */
  size: number;
  /** 0..3: which of the four ground tints. */
  tint: number;
  /** Which frame motif its files wear. */
  motif: number;
  /** The countries it touches, by index. */
  touches: number[];
  /** Its middle: a unit vector. */
  centre: [number, number, number];
}

export interface Province {
  path: string;
  /** As engraved, or null for the country's own root (files directly in it). */
  name: string | null;
  country: number;
  size: number;
}

export interface WorldMap {
  n: number;
  entries: readonly WorldEntry[];
  /** By slot: the entry there (an index into `entries`), or -1. */
  entryAt: Int32Array;
  /** By slot: its country and province (indices), or -1 for ground nobody has claimed. */
  country: Int16Array;
  province: Int32Array;
  /** By entry: the glyph it is drawn with. */
  glyph: HoloGlyph[];
  countries: Country[];
  provinces: Province[];
}

/**
 * Where a path belongs and what it is drawn with, remembered between builds. A map is read again
 * whenever a slot changes hands, and all but one of its 4,096 paths are the paths it had: working
 * each one's country, province and glyph out again from its string was most of the 15 ms a rebuild
 * took, on a frame (measured 2026-11-30). The answers depend on the roots, so a change of roots
 * forgets them all; nothing else can change them.
 */
interface Remembered { place: ReturnType<typeof placeOf>; glyph: HoloGlyph; dir: boolean; repo: boolean }
const remembered = new Map<string, Remembered>();
let rememberedFor = '';

/** Read the map out of a table of entries: who owns each slot, each country's signature. */
export function buildWorldMap(g: SlotGraph, entries: readonly WorldEntry[], known: PlaceRoots = {}): WorldMap {
  const knownKey = `${(known.roots ?? []).join('|')}#${(known.containers ?? []).join('|')}`;
  if (knownKey !== rememberedFor || remembered.size > 4 * g.n) { remembered.clear(); rememberedFor = knownKey; }
  const entryAt = new Int32Array(g.n).fill(-1);
  const country = new Int16Array(g.n).fill(-1);
  const province = new Int32Array(g.n).fill(-1);
  const countries: Country[] = [];
  const provinces: Province[] = [];
  const countryIds = new Map<string, number>();
  const provinceIds = new Map<string, number>();
  const glyph: HoloGlyph[] = [];
  const roots = new Set((known.roots ?? []).map((r) => r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()));
  entries.forEach((e, index) => {
    if (!Number.isInteger(e.slot) || e.slot < 0 || e.slot >= g.n || entryAt[e.slot]! >= 0) { glyph.push('other'); return; }
    let memo = remembered.get(e.path);
    if (!memo) { memo = { place: placeOf(e.path, known), glyph: 'other', dir: false, repo: false }; memo.dir = !(e.dir === true || e.path === memo.place.country); remembered.set(e.path, memo); }
    const place = memo.place;
    let c = countryIds.get(place.country);
    if (c === undefined) {
      c = countries.length;
      countryIds.set(place.country, c);
      countries.push({ root: place.country, name: placeName(place.country), size: 0, tint: 0, motif: 0, touches: [], centre: [0, 0, 0] });
    }
    let p = provinceIds.get(place.province);
    if (p === undefined) {
      p = provinces.length;
      provinceIds.set(place.province, p);
      provinces.push({ path: place.province, name: place.province === place.country ? null : placeName(place.province), country: c, size: 0 });
    }
    entryAt[e.slot] = index;
    country[e.slot] = c;
    province[e.slot] = p;
    const land = countries[c]!;
    land.size++;
    land.centre[0] += g.xyz[e.slot * 3]!; land.centre[1] += g.xyz[e.slot * 3 + 1]!; land.centre[2] += g.xyz[e.slot * 3 + 2]!;
    provinces[p]!.size++;
    // A known root is a repo; the folder a country is named for is a folder whatever else is known of it.
    const directory = e.dir === true || e.path === place.country, repo = roots.has(e.path);
    if (memo.dir !== directory || memo.repo !== repo) { memo.glyph = glyphOf(e.path, { directory, repo }); memo.dir = directory; memo.repo = repo; }
    glyph.push(memo.glyph);
  });
  for (const land of countries) {
    const l = Math.sqrt(land.centre[0] * land.centre[0] + land.centre[1] * land.centre[1] + land.centre[2] * land.centre[2]) || 1;
    land.centre = [land.centre[0] / l, land.centre[1] / l, land.centre[2] / l];
  }
  // Who touches whom.
  const touching = countries.map(() => new Set<number>());
  for (let i = 0; i < g.n; i++) {
    const a = country[i]!;
    if (a < 0) continue;
    for (let k = g.nbrStart[i]!; k < g.nbrStart[i + 1]!; k++) {
      const b = country[g.nbr[k]!]!;
      if (b >= 0 && b !== a) touching[a]!.add(b);
    }
  }
  countries.forEach((land, i) => { land.touches = [...touching[i]!].sort((x, y) => x - y); });
  sign(countries);
  return { n: g.n, entries, entryAt, country, province, glyph, countries, provinces };
}

/**
 * Give every country its tint and its motif: from a hash of its root, then, in the order of the
 * roots' names (so the answer does not depend on which file arrived first), moved on to the next one
 * free wherever a country it touches already wears the same.
 */
function sign(countries: Country[]): void {
  const order = countries.map((_, i) => i).sort((a, b) => (countries[a]!.root < countries[b]!.root ? -1 : countries[a]!.root > countries[b]!.root ? 1 : 0));
  const done = new Set<number>();
  const pick = (want: number, count: number, taken: Set<number>): number => {
    for (let k = 0; k < count; k++) { const v = (want + k) % count; if (!taken.has(v)) return v; }
    return want;
  };
  for (const i of order) {
    const land = countries[i]!;
    const tints = new Set<number>();
    const motifs = new Set<number>();
    for (const j of land.touches) if (done.has(j)) { tints.add(countries[j]!.tint); motifs.add(countries[j]!.motif); }
    land.tint = pick(hash32(`${land.root}#tint`) % LIGHT.tints.length, LIGHT.tints.length, tints);
    land.motif = pick(hash32(`${land.root}#motif`) % FRAME_MOTIFS.length, FRAME_MOTIFS.length, motifs);
    done.add(i);
  }
}

/* ────────────────────────── borders ────────────────────────── */

export type BorderKind = 'coast' | 'country' | 'province';

/** What the edge between two slots is, or null when both sides are the same place (or both unclaimed). */
export function borderKind(map: WorldMap, a: number, b: number): BorderKind | null {
  const ca = map.country[a]!, cb = map.country[b]!;
  if (ca < 0 && cb < 0) return null;
  if (ca !== cb) return ca < 0 || cb < 0 ? 'coast' : 'country';
  return map.province[a] !== map.province[b] ? 'province' : null;
}

export interface BorderBuffer {
  /** GL_LINES: x, y, z and a weight per vertex, on the unit sphere, in the globe's own frame. */
  data: Float32Array;
  /** Vertices written: the strong strokes (coast, country) first, then the provinces. */
  vertices: number;
  strong: number;
  /** Edges of each kind. */
  coast: number;
  country: number;
  province: number;
}

/** The corner before and the corner at the neighbour `k` of slot `i`: the two ends of the edge they share. */
function edgeCorners(g: SlotGraph, i: number, k: number): [number, number] {
  const start = g.nbrStart[i]!, end = g.nbrStart[i + 1]!;
  return [g.corner[k === start ? end - 1 : k - 1]!, g.corner[k]!];
}

function pushSegment(g: SlotGraph, data: Float32Array, at: number, c0: number, c1: number, weight: number): number {
  const v = g.voronoi;
  data[at++] = v[c0 * 3]!; data[at++] = v[c0 * 3 + 1]!; data[at++] = v[c0 * 3 + 2]!; data[at++] = weight;
  data[at++] = v[c1 * 3]!; data[at++] = v[c1 * 3 + 1]!; data[at++] = v[c1 * 3 + 2]!; data[at++] = weight;
  return at;
}

/**
 * Every border of the map as line segments, into `into` when given and large enough (it is sized
 * for the worst case once: every edge of the graph a border), so a change of ownership refills one
 * buffer and allocates nothing.
 */
export function buildBorders(g: SlotGraph, map: WorldMap, into?: Float32Array): BorderBuffer {
  const edges = g.nbr.length / 2;
  const data = into && into.length >= edges * 8 ? into : new Float32Array(edges * 8);
  let at = 0;
  const count = { coast: 0, country: 0, province: 0 };
  for (const pass of ['strong', 'province'] as const) {
    for (let i = 0; i < g.n; i++) {
      for (let k = g.nbrStart[i]!; k < g.nbrStart[i + 1]!; k++) {
        const j = g.nbr[k]!;
        // Each edge once.
        if (j < i) continue;
        const kind = borderKind(map, i, j);
        if (!kind || (kind === 'province') !== (pass === 'province')) continue;
        const [c0, c1] = edgeCorners(g, i, k);
        at = pushSegment(g, data, at, c0, c1, LIGHT[kind]);
        count[kind]++;
      }
    }
  }
  return { data, vertices: at / 4, strong: (count.coast + count.country) * 2, ...count };
}

/** The outline of one slot's cell as line segments into `out` from float `at`; returns the float after the last written. */
export function cellOutline(g: SlotGraph, slot: number, out: Float32Array, at: number, weight: number): number {
  const start = g.nbrStart[slot]!, end = g.nbrStart[slot + 1]!;
  for (let k = start; k < end; k++) {
    if (at + 8 > out.length) break;
    at = pushSegment(g, out, at, g.corner[k === start ? end - 1 : k - 1]!, g.corner[k]!, weight);
  }
  return at;
}

/** The outline of one country (its coast and its borders with others) into `out` from `at`. */
export function countryOutline(g: SlotGraph, map: WorldMap, country: number, out: Float32Array, at: number, weight: number): number {
  if (country < 0) return at;
  for (let i = 0; i < g.n; i++) {
    if (map.country[i] !== country) continue;
    for (let k = g.nbrStart[i]!; k < g.nbrStart[i + 1]!; k++) {
      if (map.country[g.nbr[k]!] === country) continue;
      if (at + 8 > out.length) return at;
      const [c0, c1] = edgeCorners(g, i, k);
      at = pushSegment(g, out, at, c0, c1, weight);
    }
  }
  return at;
}

/* ────────────────────────── ground ────────────────────────── */

export interface GroundBuffer {
  /** GL_TRIANGLES: x, y, z and a weight per vertex. Every claimed cell as a fan from its slot. */
  data: Float32Array;
  vertices: number;
}

/**
 * The ground of every claimed slot, tinted by its country: each cell a fan of triangles from the
 * slot to its corners. Unclaimed ground is not drawn: it is the dark between countries.
 */
export function buildGround(g: SlotGraph, map: WorldMap, into?: Float32Array): GroundBuffer {
  const data = into && into.length >= g.nbr.length * 12 ? into : new Float32Array(g.nbr.length * 12);
  const p = g.xyz, v = g.voronoi;
  let at = 0;
  for (let i = 0; i < g.n; i++) {
    const c = map.country[i]!;
    if (c < 0) continue;
    const weight = LIGHT.tints[map.countries[c]!.tint] ?? LIGHT.tints[0]!;
    const start = g.nbrStart[i]!, end = g.nbrStart[i + 1]!;
    for (let k = start; k < end; k++) {
      const c0 = g.corner[k]!, c1 = g.corner[k + 1 < end ? k + 1 : start]!;
      data[at++] = p[i * 3]!; data[at++] = p[i * 3 + 1]!; data[at++] = p[i * 3 + 2]!; data[at++] = weight;
      data[at++] = v[c0 * 3]!; data[at++] = v[c0 * 3 + 1]!; data[at++] = v[c0 * 3 + 2]!; data[at++] = weight;
      data[at++] = v[c1 * 3]!; data[at++] = v[c1 * 3 + 1]!; data[at++] = v[c1 * 3 + 2]!; data[at++] = weight;
    }
  }
  return { data, vertices: at / 4 };
}

/* ────────────────────────── what a slot says about itself ────────────────────────── */

export interface SlotFacts {
  path: string;
  /** The file's own name, as the path spells it. */
  name: string;
  glyph: HoloGlyph;
  glyphName: string;
  country: string;
  province: string | null;
  missing: boolean;
  /** When it was last used (ms since epoch) and how many times: the map's own two numbers. */
  lastUsed: number;
  useCount: number;
  /** WHOSE TOUCH (workbench-slots.ts `WorldEntry`): each left out when the map does not say. */
  agentAt?: number;
  youAt?: number;
  nodes?: readonly string[];
}

/** What is known of the file in a slot, for its label and for the lens's plate; null for an empty slot. Names, who, when, how many: never content. */
export function slotFacts(map: WorldMap, slot: number): SlotFacts | null {
  const index = slot >= 0 && slot < map.n ? map.entryAt[slot]! : -1;
  if (index < 0) return null;
  const e = map.entries[index]!;
  const glyph = map.glyph[index] ?? 'other';
  const facts: SlotFacts = {
    path: e.path,
    name: e.path.split('/').pop() || e.path,
    glyph,
    glyphName: GLYPH_NAME[glyph],
    country: map.countries[map.country[slot]!]!.name,
    province: map.provinces[map.province[slot]!]!.name,
    missing: e.missing === true,
    lastUsed: e.lastUsed,
    useCount: e.useCount
  };
  if (typeof e.agentAt === 'number') facts.agentAt = e.agentAt;
  if (typeof e.youAt === 'number') facts.youAt = e.youAt;
  if (Array.isArray(e.nodes) && e.nodes.length) facts.nodes = e.nodes;
  return facts;
}
