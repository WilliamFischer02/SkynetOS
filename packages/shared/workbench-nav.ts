/**
 * Getting around the Workbench with the hand down (docs/14-WORKBENCH-IDEAS § 1): BRING, THE THREAD
 * and STATIONS.
 *
 * Inside the globe most of the sphere is always out of sight (42 degrees either side of centre). So:
 *
 *   BRING      say a place and the globe turns until it is in the middle of the wall in front of him.
 *              A planned turn: where it ends is known before it starts (so the destination can be
 *              drawn while it is in flight), it goes the shortest way round, it is eased, and it can
 *              be interrupted. It NEVER fights a hand or a mouse that is holding the globe: the
 *              moment the globe is held the turn is over, and says so (`NavTurn`).
 *   THE THREAD the ordered trail of where he has been this visit, bounded, with BACK.
 *   STATIONS   eight views he saves and returns to by number. Plain data here (`StationFile`); main
 *              keeps the file.
 *
 * And the one thing all three need: a spoken NAME resolved to a real place (`navIndex`, `matchPlace`).
 * Only against what the map really holds: its paths, and the countries and provinces it draws. One
 * exact match is the answer. Several are an honest question ("Two places are called docs: SKYNETOS
 * or PHANTOMOS?"). Nothing exact is a miss, and what is merely close is offered as close and is
 * never taken: a guess is not presented as a match.
 *
 * Everything here changes the VIEW and nothing else (workbench-deeds.ts: `bring`, `back`, `station`,
 * `thread`). Nothing opens, reads or names anything the map did not already carry.
 *
 * Pure and timerless. Time arrives as the milliseconds a caller hands in. `NavTurn.stepR` is the only
 * part the frame loop runs, and it allocates nothing; the index and the reducer run on events.
 */
import { WB_CAMERA, clampRadius } from './workbench-camera.js';
import type { WorkbenchDeed } from './workbench-deeds.js';
import { placeName, placeOf, slotGraph, type SlotGraph, type WorldSnapshot } from './workbench-slots.js';
import { normalisePath } from './usage.js';

const DEG = Math.PI / 180;

export const NAV = Object.freeze({
  /** A turn of a quarter of the way round or more takes this long: the 600 ms ease the focus turn has. */
  turnMs: 600,
  /** A shorter one takes proportionally less, and never less than this. */
  turnMinMs: 200,
  shortDeg: 90,
  /** A turn is never faster than this, radians a second (the arcball's own cap, workbench-sim.ts `maxSpin`). */
  maxRate: 8,
  /** Nearer than this to where it is going, it is there. */
  arriveDeg: 0.02,
  /** Already this near the middle of the wall: "it is in front of you", and nothing turns. */
  facingDeg: 1,
  /** The destination's mark is at its brightest for this long after arriving (two steps of a twelfth of a second), then stays for `settleMs`. */
  flashMs: 167,
  settleMs: 900,
  /** The thread holds this many places to go back to; the oldest falls off the end. */
  threadMax: 16,
  stations: 8,
  /** A question lists at most this many; more is a count and a request to say more of the path. */
  listMax: 5
});

/* ────────────────────────── the places a name can mean ────────────────────────── */

export type NavPlaceKind = 'file' | 'folder' | 'country' | 'province';

export interface NavPlace {
  kind: NavPlaceKind;
  /** Normalised: a `WorldEntry.path`, or the root of a country or a province the map draws. */
  path: string;
  /** Its name: the last segment of its path, as the map has it. */
  name: string;
  /** The country it is in, as the map engraves it (`placeName`): what tells two of a name apart. */
  where: string;
  /** Its own slot, or -1: a country or a province with no tile of its own is the middle of its files. */
  slot: number;
  /** Where it is: a unit vector in the map's own frame (y up, longitude 0 toward +z), never mirrored. */
  x: number;
  y: number;
  z: number;
  /** Known not to resolve any more: it can still be brought (it is drawn, broken); it cannot be opened. */
  missing: boolean;
  /** Board nodes bound to it (`WorldEntry.nodes`). */
  nodes: readonly string[];
  /** Its name run together, with and without its last extension: what a spoken name is compared with. */
  squash: string;
  stem: string;
  /** Its name's words, split at separators. */
  words: readonly string[];
}

export interface NavIndex {
  /** The map's revision this was built from: the same number is the same index. */
  rev: number;
  places: readonly NavPlace[];
  byPath: ReadonlyMap<string, NavPlace>;
}

const squashOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const lastSegment = (path: string): string => path.split('/').pop() || path;

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function makePlace(kind: NavPlaceKind, path: string, where: string, slot: number, x: number, y: number, z: number, missing: boolean, nodes: readonly string[]): NavPlace {
  const name = lastSegment(path);
  return { kind, path, name, where, slot, x, y, z, missing, nodes, squash: squashOf(name), stem: squashOf(stemOf(name)), words: wordsOf(name) };
}

/**
 * Every place a name can mean, from the map as main sent it: each entry, and each country and
 * province the map draws that has no tile of its own (it is then the middle of its files, which is
 * where its name is engraved). Built when the map changes, never per frame.
 */
export function navIndex(snapshot: WorldSnapshot, graph: SlotGraph = slotGraph(snapshot.n)): NavIndex {
  const known = { roots: snapshot.roots, containers: snapshot.containers };
  const places: NavPlace[] = [];
  const byPath = new Map<string, NavPlace>();
  /** Per country or province root: the sum of its files' directions, the first of them, and the country it is in. */
  const regions = new Map<string, { kind: 'country' | 'province'; where: string; sx: number; sy: number; sz: number; first: number }>();
  const add = (root: string, kind: 'country' | 'province', where: string, slot: number): void => {
    let r = regions.get(root);
    if (!r) { r = { kind, where, sx: 0, sy: 0, sz: 0, first: slot }; regions.set(root, r); }
    r.sx += graph.xyz[slot * 3]!; r.sy += graph.xyz[slot * 3 + 1]!; r.sz += graph.xyz[slot * 3 + 2]!;
  };
  for (const e of snapshot.entries) {
    if (e.slot < 0 || e.slot >= graph.n) continue;
    const path = normalisePath(e.path);
    const at = placeOf(path, known);
    const where = placeName(at.country);
    const place = makePlace(e.dir ? 'folder' : 'file', path, where, e.slot, graph.xyz[e.slot * 3]!, graph.xyz[e.slot * 3 + 1]!, graph.xyz[e.slot * 3 + 2]!, e.missing === true, e.nodes ?? []);
    places.push(place);
    byPath.set(path, place);
    add(at.country, 'country', where, e.slot);
    if (at.province !== at.country) add(at.province, 'province', where, e.slot);
  }
  for (const [root, r] of regions) {
    const own = byPath.get(root);
    // It has a tile of its own: that tile is the place, and it is known for what it is.
    if (own) { own.kind = r.kind; continue; }
    let x = r.sx, y = r.sy, z = r.sz;
    const l = Math.sqrt(x * x + y * y + z * z);
    // Files spread so evenly that they have no middle: the first of them stands for it.
    if (l < 1e-6) { x = graph.xyz[r.first * 3]!; y = graph.xyz[r.first * 3 + 1]!; z = graph.xyz[r.first * 3 + 2]!; } else { x /= l; y /= l; z /= l; }
    const place = makePlace(r.kind, root, r.where, -1, x, y, z, false, []);
    places.push(place);
    byPath.set(root, place);
  }
  return { rev: snapshot.rev, places, byPath };
}

/**
 * The place a path is: its own entry; or, for a folder the map holds files under but not the folder
 * itself, the middle of those files. Null when the map has nothing there: said, never drawn somewhere
 * made up.
 */
export function placeAt(index: NavIndex, path: string): NavPlace | null {
  const p = normalisePath(path);
  const own = index.byPath.get(p);
  if (own) return own;
  let x = 0, y = 0, z = 0, n = 0, where = '';
  const under = `${p}/`;
  for (const place of index.places) {
    if (place.slot < 0 || !place.path.startsWith(under)) continue;
    x += place.x; y += place.y; z += place.z; n++;
    where = place.where;
  }
  if (!n) return null;
  const l = Math.sqrt(x * x + y * y + z * z);
  if (l < 1e-6) return null;
  return makePlace('folder', p, where, -1, x / l, y / l, z / l, false, []);
}

/* ────────────────────────── a spoken name ────────────────────────── */

/** Words people put round a name that are not the name. Tried without them, and with them (a folder may be called `project`). */
const NAME_NOISE = new Set(['the', 'a', 'an', 'my', 'our', 'file', 'folder', 'directory', 'place', 'repo', 'repository', 'project', 'called', 'named', 'please', 'one']);
const ARTICLES = new Set(['the', 'a', 'an', 'my', 'our', 'please']);

export type PlaceMatch =
  /** Exactly one place answers to the name. */
  | { kind: 'one'; place: NavPlace }
  /** Several do. `places` is at most `NAV.listMax` of them; `total` is all of them. */
  | { kind: 'many'; places: NavPlace[]; total: number }
  /** Nothing answers to it; these are close. Offered as close, never taken. */
  | { kind: 'near'; places: NavPlace[]; total: number }
  | { kind: 'none' };

/** A spoken name as words: lower case, "dot" dropped ("gesture o s dot t s"). */
export function spokenWords(spoken: string): string[] {
  return wordsOf(spoken).filter((w) => w !== 'dot');
}

function exactIn(places: readonly NavPlace[], said: readonly string[]): NavPlace[] {
  const full = said.filter((w) => !ARTICLES.has(w)).join('');
  const lean = said.filter((w) => !NAME_NOISE.has(w)).join('');
  const keys = lean && lean !== full ? [full, lean] : [full];
  if (!keys[0]) return [];
  // The whole name before the name without its extension: "docs" is the folder, "docs dot md" the file.
  for (const pick of [(p: NavPlace) => p.squash, (p: NavPlace) => p.stem]) {
    for (const key of keys) {
      const hit = places.filter((p) => pick(p) === key);
      if (hit.length) return hit;
    }
  }
  // More of the path, said in order: "main index" is the index under main.
  for (const key of keys) {
    const hit = places.filter((p) => {
      const segments = p.path.split('/');
      for (let k = 2; k <= 4 && k <= segments.length; k++) {
        const tail = segments.slice(segments.length - k);
        const joined = squashOf(tail.join(''));
        const stemmed = squashOf(tail.slice(0, -1).join('') + stemOf(tail[tail.length - 1]!));
        if (joined === key || stemmed === key) return true;
      }
      return false;
    });
    if (hit.length) return hit;
  }
  return [];
}

/** Is `place` inside something called `said`: a folder above it, by its whole name. */
function isUnder(place: NavPlace, said: readonly string[]): boolean {
  const key = said.filter((w) => !NAME_NOISE.has(w)).join('') || said.join('');
  if (!key) return false;
  const segments = place.path.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    const s = squashOf(segments[i]!);
    if (s === key || squashOf(stemOf(segments[i]!)) === key) return true;
  }
  return false;
}

/** The shallowest first, then by name: an order that does not change from one asking to the next. */
const byPath = (a: NavPlace, b: NavPlace): number => a.path.length - b.path.length || (a.path < b.path ? -1 : 1);

/**
 * The place a spoken name means. Word for word against real names, run together so that "gesture o s"
 * is `gesture-os.ts` and "truth quest retro" is `truthquestretro`. "docs in phantom o s" narrows a
 * name to what lies under another. Looser fits come back as `near` and are for showing, not acting.
 */
export function matchPlace(index: NavIndex, spoken: string): PlaceMatch {
  const said = spokenWords(spoken);
  if (!said.length) return { kind: 'none' };
  let exact = exactIn(index.places, said);
  if (!exact.length) {
    // "X in Y", "X under Y", "X of Y": the name, then what it is inside.
    for (let i = said.length - 2; i >= 1 && !exact.length; i--) {
      if (said[i] !== 'in' && said[i] !== 'under' && said[i] !== 'inside' && said[i] !== 'of' && said[i] !== 'from') continue;
      const inside = said.slice(i + 1);
      exact = exactIn(index.places, said.slice(0, i)).filter((p) => isUnder(p, inside));
    }
  }
  if (exact.length === 1) return { kind: 'one', place: exact[0]! };
  if (exact.length > 1) {
    const sorted = [...exact].sort(byPath);
    return { kind: 'many', places: sorted.slice(0, NAV.listMax), total: exact.length };
  }
  // Close, and only that: every word said is a word of the name, or begins one; or the words run together begin it.
  const lean = said.filter((w) => !NAME_NOISE.has(w));
  const asked = lean.length ? lean : said;
  const key = asked.join('');
  const near = index.places.filter((p) => {
    if (key.length >= 4 && (p.squash.startsWith(key) || p.stem.startsWith(key))) return true;
    return asked.every((w) => p.words.some((own) => own === w || (w.length >= 3 && own.startsWith(w))));
  });
  if (!near.length) return { kind: 'none' };
  // The nearest first: the fewest letters that were not said.
  const sorted = [...near].sort((a, b) => (a.stem.length - b.stem.length) || byPath(a, b));
  return { kind: 'near', places: sorted.slice(0, NAV.listMax), total: near.length };
}

const parentName = (place: NavPlace): string => lastSegment(place.path.split('/').slice(0, -1).join('/'));

/**
 * What tells these places apart, one label each, in order: the country when the countries differ
 * ("SKYNETOS or PHANTOMOS"), else the folder each is in, else as much of the path as it takes.
 */
export function tellApart(places: readonly NavPlace[]): string[] {
  const distinct = (labels: string[]): boolean => new Set(labels).size === labels.length;
  const byCountry = places.map((p) => p.where);
  if (distinct(byCountry)) return byCountry;
  const byParent = places.map((p) => parentName(p));
  if (distinct(byParent)) return byParent;
  const both = places.map((p) => `${parentName(p)} in ${p.where}`);
  if (distinct(both)) return both;
  return places.map((p) => p.path);
}

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
export const countWord = (n: number): string => COUNT_WORDS[n] ?? String(n);

const orList = (labels: readonly string[]): string => (labels.length <= 2 ? labels.join(' or ') : `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`);

/** The honest question for several places of one name: "Two places are called docs: SKYNETOS or PHANTOMOS?" */
export function whichPlace(spoken: string, match: Extract<PlaceMatch, { kind: 'many' }>): string {
  const name = spoken.trim();
  if (match.total > match.places.length) return `${countWord(match.total)} places are called ${name}. Say more of the path.`;
  return `${countWord(match.total)} places are called ${name}: ${orList(tellApart(match.places))}?`;
}

/** The honest miss, with what is close offered as close. */
export function missedPlace(spoken: string, match: Extract<PlaceMatch, { kind: 'near' | 'none' }>): string {
  const name = spoken.trim();
  if (match.kind === 'none') return `Nothing on the map is called ${name}.`;
  const labels = tellApart(match.places);
  const shown = match.places.map((p, i) => (labels[i] === p.where ? `${p.name} in ${p.where}` : `${p.name} in ${labels[i]}`));
  const more = match.total > match.places.length ? `, and ${match.total - match.places.length} more` : '';
  return `Nothing on the map is called ${name}. Closest: ${shown.join(', ')}${more}. Say the whole name.`;
}

/* ────────────────────────── a view, and the turn to one ────────────────────────── */

/** A view of the inside: enough to come back to it exactly. Plain data. */
export interface NavView {
  /** The globe's whole orientation, body to world (x, y, z, w): its own turn and the arcball's together. */
  q: [number, number, number, number];
  /** The sphere's radius. */
  radius: number;
  /** What was in the middle of the wall: a unit vector in the map's own frame. Where the thread runs through. */
  dir: [number, number, number];
  /** The place this view was made for. Null is a view he steered to himself: nothing is named that was not asked for. */
  path: string | null;
}

/** The middle of the view, world space: the far wall's middle from inside, the near face from outside. */
const frontZ = (inside: boolean): number => (inside ? -1 : 1);

function rotate(q: ArrayLike<number>, x: number, y: number, z: number): [number, number, number] {
  const qx = q[0]!, qy = q[1]!, qz = q[2]!, qw = q[3]!;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
}

function mul(a: ArrayLike<number>, b: ArrayLike<number>): [number, number, number, number] {
  const ax = a[0]!, ay = a[1]!, az = a[2]!, aw = a[3]!, bx = b[0]!, by = b[1]!, bz = b[2]!, bw = b[3]!;
  const x = aw * bx + ax * bw + ay * bz - az * by, y = aw * by - ax * bz + ay * bw + az * bx, z = aw * bz + ax * by - ay * bx + az * bw, w = aw * bw - ax * bx - ay * by - az * bz;
  const l = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
  return [x / l, y / l, z / l, w / l];
}

/**
 * The view as it stands: `q` at `qo` is the globe's whole orientation this frame, `mirror` the
 * camera's (-1 inside, where longitude is flipped), `radius` the sphere's. `path` is what the view is
 * of, when it is of something.
 */
export function viewOf(q: ArrayLike<number>, qo: number, mirror: number, inside: boolean, radius: number, path: string | null = null): NavView {
  const own: [number, number, number, number] = [q[qo]!, q[qo + 1]!, q[qo + 2]!, q[qo + 3]!];
  // The body-frame direction that is drawn at the middle, and then the map's: the inside's flip undone.
  const d = rotate([-own[0], -own[1], -own[2], own[3]], 0, 0, frontZ(inside));
  return { q: own, radius, dir: [d[0] * (mirror < 0 ? -1 : 1), d[1], d[2]], path };
}

/** The angle between where two views look, degrees. */
export function viewsApartDeg(a: NavView, b: NavView): number {
  const d = a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2];
  return Math.acos(Math.max(-1, Math.min(1, d))) / DEG;
}

/**
 * The view that has `place` in the middle of the wall, reached from `from` by the shortest arc: the
 * globe is turned about the one axis that carries the place straight there, and not rolled.
 */
export function bringView(from: NavView, place: Pick<NavPlace, 'x' | 'y' | 'z' | 'path'>, mirror: number, inside: boolean): NavView {
  // Where the place is drawn now, world space.
  const w = rotate(from.q, place.x * (mirror < 0 ? -1 : 1), place.y, place.z);
  const fz = frontZ(inside);
  const d = w[2] * fz;
  let turn: [number, number, number, number];
  if (d < -0.999999) {
    // Straight behind him: every way round is as short. About the vertical, as a person turns round.
    turn = [0, 1, 0, 0];
  } else {
    // w x front, and 1 + w . front: the shortest rotation of w onto the front.
    const x = w[1] * fz, y = -w[0] * fz, s = 1 + d;
    const l = Math.sqrt(x * x + y * y + s * s) || 1;
    turn = [x / l, y / l, 0, s / l];
  }
  return { q: mul(turn, from.q), radius: from.radius, dir: [place.x, place.y, place.z], path: place.path };
}

export type TurnEnd = 'none' | 'arrived' | 'held' | 'cancelled';

// NavTurn's numbers, as offsets into one Float64Array: nothing the frame loop touches is a boxed fraction.
const T_DT = 0, T_T = 1, T_DURATION = 2, T_ANGLE0 = 3, T_SINCE = 4, T_PROGRESS = 5, T_LEFT = 6;

/**
 * A turn of the globe to a view, in flight. The frame loop's part of BRING, BACK and a station.
 *
 * `begin` plans it: the whole orientation it ends at, and how long it takes. Each frame `stepR` says
 * how far to turn NOW (`dq`: a rotation in world space, to be applied on top of the arcball's own, as
 * a drag's is), measured against where the globe really is this frame, so a focus of JARVIS's that
 * turns the globe under it does not send it wide. It goes the shortest way that is left, eased in
 * and out, and ends exactly on its target.
 *
 * IT NEVER FIGHTS A HAND. With the globe held (`held`: a grab by a hand or a mouse) the turn is over
 * at once, `ended` says `held`, and nothing more is turned. It does not resume when he lets go: he
 * took the globe, so where it is now is where he wants it.
 */
export class NavTurn {
  /** The whole orientation it ends at (x, y, z, w). */
  readonly to = new Float64Array([0, 0, 0, 1]);
  /** This frame's turn, world space, for the arcball: `arcball = dq * arcball`. The identity when there is none. */
  readonly dq = new Float64Array([0, 0, 0, 1]);
  /** Where it is going, in the map's frame: what the layer marks while it is in flight, and after. */
  readonly dir = new Float64Array(3);
  /** Registers: [0] is the time passed, ms, for `stepR`. */
  readonly reg = new Float64Array(8);
  active = false;
  ended: TurnEnd = 'none';
  private cut = false;

  /** 0 at the start .. 1 there. */
  get progress(): number { return this.reg[T_PROGRESS]!; }
  /** Degrees still to turn, as of the last step. */
  get leftDeg(): number { return this.reg[T_LEFT]!; }
  /** ms since it ended, for the arrival's flash. */
  get sinceEnd(): number { return this.reg[T_SINCE]!; }
  /** The destination's mark is on the wall: in flight, or lately arrived. */
  get marked(): boolean { return this.active || (this.ended === 'arrived' && this.reg[T_SINCE]! < NAV.flashMs + NAV.settleMs); }

  /**
   * Plan the turn to `view` from where the globe is (`q` at `qo`, its whole orientation now).
   * `reduced` (prefers-reduced-motion): a cut, made by the first step.
   */
  begin(view: NavView, q: ArrayLike<number>, qo: number, reduced = false): void {
    this.to[0] = view.q[0]; this.to[1] = view.q[1]; this.to[2] = view.q[2]; this.to[3] = view.q[3];
    this.dir[0] = view.dir[0]; this.dir[1] = view.dir[1]; this.dir[2] = view.dir[2];
    // The angle from where the globe is to the target, the short way. Written out, and kept in the registers: a
    // fraction returned by a call is boxed, and so is one that shares a variable with a whole number.
    const r = this.reg;
    r[T_LEFT] = Math.abs(this.to[0]! * q[qo]! + this.to[1]! * q[qo + 1]! + this.to[2]! * q[qo + 2]! + this.to[3]! * q[qo + 3]!);
    if (r[T_LEFT]! > 1) r[T_LEFT] = 1;
    r[T_ANGLE0] = 2 * Math.acos(r[T_LEFT]!);
    // A quarter of the way round or more takes `turnMs`; less takes its share of that, and never under the minimum.
    r[T_DURATION] = NAV.turnMs * (r[T_ANGLE0]! / (NAV.shortDeg * DEG));
    if (r[T_DURATION]! > NAV.turnMs) r[T_DURATION] = NAV.turnMs;
    if (r[T_DURATION]! < NAV.turnMinMs) r[T_DURATION] = NAV.turnMinMs;
    if (reduced) r[T_DURATION] = 0;
    r[T_LEFT] = r[T_ANGLE0]! / DEG;
    r[T_T] = 0;
    r[T_SINCE] = 0;
    r[T_PROGRESS] = 0;
    this.cut = reduced;
    this.active = true;
    this.ended = 'none';
    this.dq[0] = 0; this.dq[1] = 0; this.dq[2] = 0; this.dq[3] = 1;
  }

  /** Stop it where it is: he asked for something else, or turned the globe himself with a key. */
  cancel(): void {
    if (!this.active) return;
    this.active = false;
    this.ended = 'cancelled';
    this.reg[T_SINCE] = 0;
  }

  /** `stepR` with the time passed as an argument: for tests and events, not for the frame loop. */
  step(dtMs: number, q: ArrayLike<number>, qo: number, held: boolean): boolean {
    this.reg[T_DT] = dtMs;
    return this.stepR(q, qo, held);
  }

  /**
   * One frame: `reg[0]` ms have passed on the simulation's clock, `q` at `qo` is the globe's whole
   * orientation now, `held` is whether a hand or a mouse has hold of it. Fills `dq`; true when there
   * is a turn to apply. Allocates nothing.
   */
  stepR(q: ArrayLike<number>, qo: number, held: boolean): boolean {
    const r = this.reg, dq = this.dq;
    dq[0] = 0; dq[1] = 0; dq[2] = 0; dq[3] = 1;
    const dt = r[T_DT]! > 0 ? r[T_DT]! : 0;
    if (!this.active) {
      if (this.ended !== 'none') r[T_SINCE] = r[T_SINCE]! + dt;
      return false;
    }
    if (held) {
      this.active = false;
      this.ended = 'held';
      r[T_SINCE] = 0;
      return false;
    }
    r[T_T] = r[T_T]! + dt;
    // What is left: to * conj(q), the short way round.
    const tx = this.to[0]!, ty = this.to[1]!, tz = this.to[2]!, tw = this.to[3]!;
    const cx = -q[qo]!, cy = -q[qo + 1]!, cz = -q[qo + 2]!, cw = q[qo + 3]!;
    let x = tw * cx + tx * cw + ty * cz - tz * cy;
    let y = tw * cy - tx * cz + ty * cw + tz * cx;
    let z = tw * cz + tx * cy - ty * cx + tz * cw;
    let w = tw * cw - tx * cx - ty * cy - tz * cz;
    if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
    const axis = Math.sqrt(x * x + y * y + z * z);
    const angle = 2 * Math.atan2(axis, w);
    const duration = r[T_DURATION]!;
    const u = duration > 0 ? (r[T_T]! >= duration ? 1 : r[T_T]! / duration) : 1;
    // Ease in and out: the share of the way it should have gone by now.
    const share = u * u * (3 - 2 * u);
    const want = r[T_ANGLE0]! * (1 - share);
    let turn = angle - want;
    // Something else has already carried it this far (a focus, a coast): wait for the plan to catch up; never turn back.
    if (turn < 0) turn = 0;
    // Never faster than the arcball itself may go, except a cut, which is one step by definition.
    const cap = NAV.maxRate * (dt / 1000);
    if (!this.cut && turn > cap) turn = cap;
    const after = angle - turn;
    r[T_LEFT] = after / DEG;
    r[T_PROGRESS] = r[T_ANGLE0]! > 1e-9 ? Math.max(r[T_PROGRESS]!, Math.min(1, 1 - after / r[T_ANGLE0]!)) : 1;
    if (after <= NAV.arriveDeg * DEG && u >= 1) {
      // There: the whole of what is left, exactly, so rest is exact.
      dq[0] = x; dq[1] = y; dq[2] = z; dq[3] = w;
      this.active = false;
      this.ended = 'arrived';
      r[T_SINCE] = 0;
      r[T_LEFT] = 0;
      r[T_PROGRESS] = 1;
      return axis > 1e-12;
    }
    if (turn <= 0 || axis < 1e-12) return false;
    const s = Math.sin(turn / 2) / axis;
    dq[0] = x * s; dq[1] = y * s; dq[2] = z * s; dq[3] = Math.cos(turn / 2);
    return true;
  }
}

/* ────────────────────────── stations: eight remembered views ────────────────────────── */

export const STATIONS_VERSION = 1;

export interface NavStation extends NavView {
  /** ms since epoch: when he saved it. */
  savedAt: number;
}

/** What main keeps in userData: eight places for a station, each one or null. */
export interface StationFile {
  v: typeof STATIONS_VERSION;
  stations: (NavStation | null)[];
}

export const emptyStations = (): StationFile => ({ v: STATIONS_VERSION, stations: new Array<NavStation | null>(NAV.stations).fill(null) });

export type StationsRead = { ok: true; file: StationFile; notes: string[] } | { ok: false; reason: string };

const finiteList = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null);

/**
 * A stations file as it came off the disk, CHECKED. A file of the wrong shape is refused whole, in
 * words. A single station that cannot be read is left empty and named in `notes`: seven good views
 * are not lost to one bad one, and the bad one is said, not hidden.
 */
export function readStations(raw: unknown): StationsRead {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'THE STATIONS FILE IS NOT A STATIONS FILE' };
  const o = raw as Record<string, unknown>;
  if (o['v'] !== STATIONS_VERSION) return { ok: false, reason: `THE STATIONS FILE IS VERSION ${typeof o['v'] === 'number' ? o['v'] : 'UNKNOWN'} — THIS BUILD READS ${STATIONS_VERSION}` };
  if (!Array.isArray(o['stations'])) return { ok: false, reason: 'THE STATIONS FILE HAS NO STATIONS' };
  const list = o['stations'] as unknown[];
  const file = emptyStations();
  const notes: string[] = [];
  for (let i = 0; i < NAV.stations; i++) {
    const s = list[i];
    if (s === null || s === undefined) continue;
    const e = s as Record<string, unknown>;
    const q = typeof s === 'object' ? finiteList(e['q'], 4) : null;
    const dir = typeof s === 'object' ? finiteList(e['dir'], 3) : null;
    const ql = q ? Math.sqrt(q[0]! * q[0]! + q[1]! * q[1]! + q[2]! * q[2]! + q[3]! * q[3]!) : 0;
    const dl = dir ? Math.sqrt(dir[0]! * dir[0]! + dir[1]! * dir[1]! + dir[2]! * dir[2]!) : 0;
    const path = e && (e['path'] === null || (typeof e['path'] === 'string' && e['path'].length > 0 && e['path'].length <= 32_767));
    if (!q || !dir || ql < 1e-6 || dl < 1e-6 || typeof e['radius'] !== 'number' || !Number.isFinite(e['radius']) || !path) {
      notes.push(`STATION ${i + 1} COULD NOT BE READ — IT IS EMPTY NOW`);
      continue;
    }
    file.stations[i] = {
      q: [q[0]! / ql, q[1]! / ql, q[2]! / ql, q[3]! / ql], radius: clampRadius(e['radius']), dir: [dir[0]! / dl, dir[1]! / dl, dir[2]! / dl],
      path: e['path'] as string | null, savedAt: typeof e['savedAt'] === 'number' && Number.isFinite(e['savedAt']) ? e['savedAt'] : 0
    };
  }
  if (list.length > NAV.stations) notes.push(`THE STATIONS FILE HOLDS ${list.length} — ONLY THE FIRST ${NAV.stations} ARE STATIONS`);
  return { ok: true, file, notes };
}

/** A station made for a place that is not on the map any more: listed broken, never dropped. Its view still stands. */
export function stationBroken(station: NavStation | null, index: NavIndex): boolean {
  return !!station && station.path !== null && placeAt(index, station.path) === null;
}

const STATION_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
export const stationWord = (n: number): string => STATION_WORDS[n] ?? String(n);

/* ────────────────────────── the thread, the stations and the turn: one reducer ────────────────────────── */

export interface NavState {
  /** Where he has been this visit, oldest first: the views BACK goes to, the newest first. At most `NAV.threadMax`. */
  thread: readonly NavView[];
  /** Where a deed last took him, while he is still there. Null: he has steered since, or has not gone anywhere. */
  here: NavView | null;
  /** Where a turn in flight is going. */
  going: NavView | null;
  /** The thread is drawn. */
  threadOn: boolean;
  stations: readonly (NavStation | null)[];
}

export const initialNav = (): NavState => ({ thread: [], here: null, going: null, threadOn: true, stations: emptyStations().stations });

export type NavEvent =
  /** He has gone inside: a visit begins, and the thread starts again from nothing. */
  | { type: 'enter' }
  /** Turn so `place` faces him. `from` is the view as it stands (`viewOf`). */
  | { type: 'bring'; from: NavView; place: NavPlace; mirror: number; inside: boolean }
  /** Go to station `n`, or save the view as it stands there. `at`: ms since epoch, for a save. */
  | { type: 'station'; n: number; save?: boolean; from: NavView; at: number }
  | { type: 'back' }
  | { type: 'thread'; on: boolean }
  /** The turn in flight is over (`NavTurn.ended`). */
  | { type: 'ended'; how: TurnEnd }
  /** He turned the globe himself: he is no longer where the last deed put him. */
  | { type: 'steered' }
  /** The stations as main read them off the disk. */
  | { type: 'stations'; file: StationFile };

export interface NavStep {
  state: NavState;
  /** Begin a turn to this view (`NavTurn.begin`), and set the sphere to its radius. */
  turn?: NavView;
  /** What happened, in words he can read. */
  say?: string;
  /** Why nothing happened, in words. */
  refused?: string;
  /** The stations changed: main writes this. */
  save?: StationFile;
}

const sameView = (a: NavView, b: NavView): boolean => viewsApartDeg(a, b) < NAV.facingDeg && Math.abs(a.radius - b.radius) < 0.01;

/**
 * `from` joins the thread as the newest place to go back to, unless it is the one already there. When
 * he is still where a deed put him (`here`), the stop is OF that place, so BACK can say where it goes.
 */
function leave(state: NavState, from: NavView): NavView[] {
  const thread = state.thread;
  const last = thread[thread.length - 1];
  const stop: NavView = state.here && sameView(state.here, from) ? { ...from, path: from.path ?? state.here.path } : from;
  const next = last && sameView(last, stop) ? [...thread] : [...thread, stop];
  while (next.length > NAV.threadMax) next.shift();
  return next;
}

/**
 * The whole of the thread, the stations and where a turn is going, as a reducer over plain data. An
 * event in, the next state out, with what to turn to and what to say. It runs on events (a sentence,
 * a key, a turn ending), never in the frame loop.
 */
export function navReduce(state: NavState, ev: NavEvent): NavStep {
  switch (ev.type) {
    case 'enter':
      return { state: { ...state, thread: [], here: null, going: null } };
    case 'bring': {
      const to = bringView(ev.from, ev.place, ev.mirror, ev.inside);
      if (viewsApartDeg(ev.from, to) < NAV.facingDeg) {
        // Already facing him: nothing turns and the thread does not grow, but he is now AT it.
        return { state: { ...state, here: { ...ev.from, path: ev.place.path }, going: null }, say: `${ev.place.name} is in front of you.` };
      }
      return { state: { ...state, thread: leave(state, ev.from), here: null, going: to }, turn: to, say: `Bringing ${ev.place.name}.` };
    }
    case 'station': {
      const n = Math.floor(ev.n);
      if (!(n >= 1 && n <= NAV.stations)) return { state, refused: `THERE ARE ${NAV.stations} STATIONS — ONE TO ${stationWord(NAV.stations).toUpperCase()}` };
      if (ev.save) {
        const had = state.stations[n - 1] !== null && state.stations[n - 1] !== undefined;
        const stations = state.stations.slice();
        // The view as it stands, and what it was of when a deed brought him to it.
        stations[n - 1] = { ...ev.from, path: state.here && sameView(state.here, ev.from) ? state.here.path : ev.from.path, savedAt: ev.at };
        while (stations.length < NAV.stations) stations.push(null);
        return { state: { ...state, stations }, say: `Station ${stationWord(n)} ${had ? 'replaced' : 'saved'}.`, save: { v: STATIONS_VERSION, stations } };
      }
      const station = state.stations[n - 1];
      if (!station) return { state, refused: `STATION ${n} IS EMPTY — SAY "SAVE STATION ${stationWord(n).toUpperCase()}" TO KEEP THIS VIEW THERE` };
      const to: NavView = { q: station.q, radius: station.radius, dir: station.dir, path: station.path };
      if (sameView(ev.from, to)) return { state: { ...state, here: to, going: null }, say: `This is station ${stationWord(n)}.` };
      return { state: { ...state, thread: leave(state, ev.from), here: null, going: to }, turn: to, say: `Station ${stationWord(n)}.` };
    }
    case 'back': {
      const to = state.thread[state.thread.length - 1];
      if (!to) return { state, refused: 'THE THREAD ENDS HERE — THIS IS WHERE THE VISIT BEGAN' };
      return { state: { ...state, thread: state.thread.slice(0, -1), here: null, going: to }, turn: to, say: to.path ? `Back to ${lastSegment(to.path)}.` : 'Back.' };
    }
    case 'thread':
      return state.threadOn === ev.on ? { state, say: `The thread is ${ev.on ? 'on' : 'off'} already.` } : { state: { ...state, threadOn: ev.on }, say: `Thread ${ev.on ? 'on' : 'off'}.` };
    case 'ended': {
      if (!state.going) return { state };
      if (ev.how === 'arrived') return { state: { ...state, here: state.going, going: null } };
      // A hand took the globe, or he asked for something else: he is wherever that left him.
      return { state: { ...state, here: null, going: null }, ...(ev.how === 'held' ? { say: 'YOUR HAND HAS THE GLOBE — THE TURN STOPPED' } : {}) };
    }
    case 'steered':
      return state.here ? { state: { ...state, here: null } } : { state };
    case 'stations': {
      const stations = ev.file.stations.slice(0, NAV.stations);
      while (stations.length < NAV.stations) stations.push(null);
      return { state: { ...state, stations } };
    }
  }
}

export interface NavDeedContext {
  /** The view as it stands (`viewOf`). */
  view: NavView;
  index: NavIndex;
  /** The camera's: -1 inside. */
  mirror: number;
  /** The eye is inside the sphere. Getting around is the inside's: outside, it is refused in words. */
  inside: boolean;
  /** ms since epoch, for a station's `savedAt`. */
  at: number;
}

/**
 * A deed that is navigation's (`bring`, `back`, `station`, `thread`) carried out on the state. Null
 * for every other deed: those are someone else's to perform.
 */
export function navDeed(state: NavState, deed: WorkbenchDeed, ctx: NavDeedContext): NavStep | null {
  if (deed.deed !== 'bring' && deed.deed !== 'back' && deed.deed !== 'station' && deed.deed !== 'thread') return null;
  if (deed.deed === 'thread') return navReduce(state, { type: 'thread', on: deed.on });
  if (!ctx.inside) return { state, refused: 'GO INSIDE THE GLOBE FIRST — THERE IS NO WALL TO TURN OUT HERE' };
  if (deed.deed === 'back') return navReduce(state, { type: 'back' });
  if (deed.deed === 'station') return navReduce(state, { type: 'station', n: deed.n, ...(deed.save ? { save: true } : {}), from: ctx.view, at: ctx.at });
  const place = placeAt(ctx.index, deed.path);
  // The map has nothing there (it gave up its slot, or the path was never on it): said, never turned to a guess.
  if (!place) return { state, refused: `${lastSegment(normalisePath(deed.path)).toUpperCase()} IS NOT ON THE MAP` };
  return navReduce(state, { type: 'bring', from: ctx.view, place, mirror: ctx.mirror, inside: ctx.inside });
}

/**
 * The thread as points for the layer: each place he has been, oldest first, then where he is or is
 * going. Three floats a point, in the map's frame, into `out`; returns how many points.
 */
export function threadPoints(state: NavState, out: Float32Array): number {
  let n = 0;
  const put = (v: NavView): void => {
    if ((n + 1) * 3 > out.length) return;
    out[n * 3] = v.dir[0]; out[n * 3 + 1] = v.dir[1]; out[n * 3 + 2] = v.dir[2];
    n++;
  };
  for (const v of state.thread) put(v);
  const head = state.going ?? state.here;
  if (head) put(head);
  return n;
}

/** The radius a view asks for, within the sphere's limits: what the caller sets the sphere to with a turn. */
export const viewRadius = (view: NavView): number => (Number.isFinite(view.radius) ? clampRadius(view.radius) : WB_CAMERA.radiusDefault);
