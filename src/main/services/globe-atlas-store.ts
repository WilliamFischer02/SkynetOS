import { app } from 'electron';
import { copyFileSync, existsSync, mkdirSync, promises as fsp, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coordFor, isCredentialPath, moonOf, parentOf, placeUnder, seenRoots, setCredentialStores, tidyPath, type GlobeCoord } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import {
  SlotTable, WORLD_NODES_MAX, WORLD_SLOTS, isSlotFile, isWorldNodeId, isWorldStamp, slotGraph, snapshotOf,
  type LegacyPin, type PlaceRoots, type SlotFile, type SlotRecord, type WorldFacts, type WorldSnapshot
} from '@shared/workbench-slots.js';
import { getSettings, trustedRoots } from './settings.js';

/**
 * Where every path the hologram has shown lives on the globe, remembered.
 *
 * Since 2026-11-30 (docs/14-WORKBENCH.md § The world) the globe is 4,096 equal-area SLOTS and a file
 * has a slot of its own (packages/shared/workbench-slots.ts has every rule: beside its folder, a
 * repo a country, the least recently used gives way when the globe is full). This file is the disk
 * under that table: userData/globe-atlas.json, beside visits.json, because which files have been
 * touched on this machine is a fact about this machine.
 *
 *   - `pinFor(path)` is what the activity feed has always called. It answers with the coordinate of
 *     the path's slot, so a pin, the turn to it and the Workbench's tile are one place. Since
 *     2026-11-30 it answers NULL for a path that is not a place (`setAtlasGate`; services/path-admit.ts):
 *     outside the trusted roots, a secret, or something the disk does not know. Until then a word
 *     lifted from an agent's shell command took a slot like a file (a review found a `sed` expression
 *     holding an API key on the map). With no gate set it answers null for everything: a map nobody
 *     is guarding takes no agent's word for a path. And once, `confirmAtlasOnce` asks the disk about
 *     everything an older run put there, and lets go what was never a place.
 *   - The old atlas (a hashed latitude and longitude per path) is brought over ONCE, the first time
 *     this runs against it: each pin to the free slot nearest where it was. The old file is kept
 *     beside the new one as globe-atlas.v1.json; nothing is deleted.
 *   - Files that live on a moon (`moonOf`: dependencies, build output, downloads, media) are not on
 *     the terrain and take no slot. They keep the coordinate the old grid gave them, on their moon.
 *   - `worldSnapshot()` is the whole map for the JARVIS window's world layer. It is sent to that
 *     window alone, as the `workbench:world` event, by services/workbench-world.ts (which decides
 *     when: on entering the Workbench, when a slot changes hands, when the disk's answer changed).
 *
 * WHOSE MAP (William, 2026-11-30: all of it). The map holds three kinds of thing, and says which:
 *
 *   - AGENTS' TOUCHES, as before; and of those, `markAgentWrite` stamps the writes and edits
 *     (`WorldEntry.agentAt`). A read is a use and moves `lastUsed`; it is not a write and is not stamped.
 *   - HIS OWN EDITS: `markOwnChange` (`youAt`), called by services/workbench-sources.ts for a change
 *     seen on disk that no agent write explains. That module decides; this one only remembers.
 *   - THE BOARD'S NODES: `setBoardNodes` puts every path a node is bound to on the map with the
 *     nodes' ids, and keeps it there. Read from the boards each run, never stored: the board JSON is
 *     the authority for what is bound to what (CLAUDE.md, data before pixels). BUT ONLY AS A PLACE
 *     (2026-11-30, after a second review: agents can write board nodes, and a node bound to
 *     `~/.ssh/id_ed25519`, to a `.env`, or to a folder outside every trusted root was put on the map
 *     untested, where an agent's touch of the same path was refused): a node's path is placed only
 *     when it lies under a trusted root and is not a secret, judged where it really is when the disk
 *     was asked. One under a trusted root that is MISSING is still placed, as missing: a broken
 *     target is shown broken. What is not placed is counted and handed back, to be said in words.
 *
 * A SECRET IS NEVER NAMED ON THE MAP, whatever put it there: at load, a slot held by a path that is a
 * secret by a name this version knows is let go (the name test grows; an older run's map must not
 * keep what the newer test refuses). And ONE FILE IS ONE PLACE: where the gate can say what place a
 * path is (`gate.place`: its real path), that is the name its slot takes.
 *
 * The two stamps are kept in the same file (`who`), written by the same write. A file written before
 * they existed loads exactly as it did.
 *
 * An atlas file that cannot be read is left alone: the table lives in memory for the run and
 * nothing is written over it.
 */

interface MoonPin extends GlobeCoord { firstSeen: number }

interface AtlasFile extends SlotFile {
  /**
   * How far everything an older run put on the map has been asked about (`confirmAtlasOnce`): 1, by how
   * each path is SPELLED (the first pass, review 3); 2, by where each path REALLY is (the second, review 4).
   */
  gated?: 1 | 2;
  /** Moon files' coordinates on their moons, kept so a later change to `coordFor` can never move them. */
  moons?: Record<string, MoonPin>;
  /** Repo roots found so far: each is a country. */
  roots?: string[];
  /**
   * WHOSE MAP (2026-11-30): per path that has a slot, `[agentAt, youAt]` in ms since epoch, 0 for
   * "not known". Absent from a file written before then: every entry then has neither stamp, and
   * the slots, the moons and the roots are read exactly as they always were.
   */
  who?: Record<string, [number, number]>;
}

/** The two stamps of one path. Absent is "not known". */
interface Who { agentAt?: number; youAt?: number }

/** A path the board is bound to, as services/workbench-sources.ts read it from the board files. */
export interface BoundPath {
  path: string;
  /** Ids of the nodes bound to it. */
  nodes: readonly string[];
  /** The binding is to a folder (a repo, a folder, an agent's working directory), not to a file. */
  dir: boolean;
  /** What the disk said when it was asked just now: what is there, or null for "it does not resolve". Leave out when it was not asked. */
  disk?: { dir: boolean } | null;
  /**
   * WHERE IT REALLY IS, when the disk was asked and it is somewhere other than it is spelled (a short
   * name, a junction, a link): the place under a trusted root as he names it, or, when it leads out of
   * them all, the real path as the disk has it (and then it is not placed). Leave out when it is where
   * it is spelled, or the disk was not asked.
   */
  real?: string;
  /**
   * It is there, and WHERE IT REALLY IS COULD NOT BE READ (an App Execution Alias answers so): it is
   * not confirmed as a place, and is left off and counted with those outside the trusted roots (the one
   * known case really does lead outside them).
   */
  unread?: boolean;
}

/** What `setBoardNodes` did not place, and why: how many paths, and the ids of the nodes bound to them (ids, never paths: a secret's path is said nowhere). */
export interface BoardNodesSkipped {
  outside: number;
  secret: number;
  nodes: { outside: string[]; secret: string[] };
}

/** The most moon pins kept. (The terrain is capped by the globe itself: one slot, one file.) */
export const ATLAS_CAP = 20_000;
const WRITE_DELAY_MS = 2_000;
/** A stamp alone is written less eagerly than a slot: a file saved every second must not rewrite the atlas every two. */
const STAMP_WRITE_DELAY_MS = 15_000;
/** A path's place on disk is asked about again no sooner than this. */
const FLAG_TTL_MS = 60_000;
/** The window is told of new stamps no more often than this (`worldRev`). */
export const MARKS_PUBLISH_MS = 5_000;
/** A stamp that only moved, by less than this, is not news for the window: who changed the file is already on its map. */
const MARK_COARSE_MS = 60_000;
/** Agent writes to paths with no slot yet, remembered so the stamp is there when the path is placed. */
const WAITING_CAP = 512;

const file = (): string => join(app.getPath('userData'), 'globe-atlas.json');
const legacyCopy = (): string => join(app.getPath('userData'), 'globe-atlas.v1.json');
/** The map as it was before `confirmAtlasOnce` let anything go: kept beside it, never deleted. One for each pass. */
const ungatedCopy = (pass: 1 | 2 = 1): string => join(app.getPath('userData'), pass === 1 ? 'globe-atlas.before-gate.json' : 'globe-atlas.before-gate-2.json');

/**
 * WHERE THIS PROGRAM KEEPS ITS OWN DATA is a credential store, whole (packages/shared/globe-atlas.ts has
 * the why). `%APPDATA%/SkynetOS` is known by its pattern; a copy that keeps its data anywhere else is
 * known only to main, so the folder main is REALLY using is said here, as a fact, by the one module
 * of the map that knows it. Said when the map is given its guard and when it is first read: before
 * either, nothing can be placed on it.
 */
function sayDataHome(): void {
  try { setCredentialStores([app.getPath('userData')]); } catch { /* no data folder to name (a test without one): the pattern still holds */ }
}

/** The map's guard: a yes or a no, and (when it can say) the PLACE a path is, which is the name its slot takes (`admitPath`, services/path-admit.ts). */
export type AtlasGate = ((path: string) => boolean) & { place?: (path: string) => string | null };

/** IS THIS A PLACE? Asked of every path an agent's touch would put on the map (services/path-admit.ts). Null: nobody is guarding it. */
let gate: AtlasGate | null = null;
/** Paths `pinFor` refused, this run. A number: what was refused is kept nowhere. */
let refused = 0;
/** How far the file on disk says everything on it has been asked about: 0 never, 1 by spelling, 2 by where each path really is. */
let gatedLevel: 0 | 1 | 2 = 0;
/** Board nodes left off the map at the last `setBoardNodes` (outside the trusted roots, or secrets). A number: said to the window as that, and nothing else of them. */
let nodesLeftOut = 0;

/** index.ts, once: the app's own test of what may be shown as a place (`admitPath`). */
export function setAtlasGate(admit: AtlasGate | null): void {
  gate = admit;
  sayDataHome();
}

/** Under a trusted root (`trustedRoots()`)? With no roots to be had, nothing is: it fails closed. */
function underTrusted(key: string): boolean {
  let roots: readonly string[] = [];
  try { roots = trustedRoots(); } catch { roots = []; }
  return roots.some((root) => { const r = normalisePath(root); return r.length > 0 && (key === r || key.startsWith(`${r}/`)); });
}

/** How many paths `pinFor` has refused this run. */
export function atlasRefused(): number {
  return refused;
}

interface State {
  table: SlotTable;
  moons: Record<string, MoonPin>;
  roots: Set<string>;
  who: Map<string, Who>;
}

let state: State | null = null;
let unreadable = false;
let dirty = false;
let timer: NodeJS.Timeout | null = null;
let timerDue = 0;
/** Folder to the repo root above it (or null): asked of the disk once a folder. */
const repoOf = new Map<string, string | null>();
/** What the disk last said of a path, and when it was asked. */
const flags = new Map<string, { dir?: boolean; missing?: boolean; at: number }>();
let flagsRev = 0;
/** The board's nodes, by the path each is bound to. This run's. */
let bound = new Map<string, { nodes: string[]; dir: boolean }>();
const waitingAgent = new Map<string, number>();
/** Stamps the window has not been told of yet, and when it was last told. */
let marksPending = false;
let marksPublishedAt = 0;
/** By stamp (its kind and path): the value the window was last told of. This run's. */
const toldOf = new Map<string, number>();

/** The dev roots whose children are countries (`C:/dev`), and the repos found so far. */
function known(roots: ReadonlySet<string>): PlaceRoots {
  const dev = getSettings().devRoots.map(normalisePath);
  return { roots: [...roots], containers: dev.filter((d) => !roots.has(d)) };
}

function load(): State {
  if (state) return state;
  // Before anything on the map is read or dropped: where the program's own data is, is a credential store.
  sayDataHome();
  const roots = new Set<string>();
  let table = new SlotTable(slotGraph(WORLD_SLOTS), known(roots));
  let moons: Record<string, MoonPin> = {};
  const who = new Map<string, Who>();
  try {
    const parsed: unknown = existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : null;
    if (isSlotFile(parsed)) {
      const stored = parsed as AtlasFile;
      gatedLevel = stored.gated === 2 ? 2 : stored.gated === 1 ? 1 : 0;
      for (const r of Array.isArray(stored.roots) ? stored.roots : []) if (typeof r === 'string' && r) roots.add(normalisePath(r));
      table = new SlotTable(slotGraph(WORLD_SLOTS), known(roots));
      const again = table.load(stored);
      if (again) { console.log(`[globe-atlas] ${again} entries had no slot of their own and were placed again`); dirty = true; }
      if (stored.moons && typeof stored.moons === 'object' && !Array.isArray(stored.moons)) moons = stored.moons;
      // A SECRET IS NEVER NAMED ON THE MAP. What an older run placed before the name test knew it for one is let go
      // here, at every load, so a wider test takes effect on the map that is already on disk. (A number is logged; never a path.)
      let secrets = 0;
      for (const record of [...table.records()]) if (isCredentialPath(record.path) && table.release(record.path)) secrets++;
      for (const path of Object.keys(moons)) if (isCredentialPath(path)) { delete moons[path]; secrets++; }
      if (secrets) { console.log(`[globe-atlas] ${secrets} entries on the map were secrets by what they are and were let go`); dirty = true; }
      // Whose touch. A stamp for a path with no slot, or one that is not a time, is passed over.
      if (stored.who && typeof stored.who === 'object' && !Array.isArray(stored.who)) {
        for (const [path, pair] of Object.entries(stored.who as Record<string, unknown>)) {
          if (!Array.isArray(pair) || !table.get(path)) continue;
          const w: Who = {};
          if (isWorldStamp(pair[0])) w.agentAt = pair[0];
          if (isWorldStamp(pair[1])) w.youAt = pair[1];
          if (w.agentAt !== undefined || w.youAt !== undefined) who.set(normalisePath(path), w);
        }
      }
    } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // The old atlas: path to latitude and longitude. Once.
      const terrain: Record<string, LegacyPin> = {};
      for (const [path, pin] of Object.entries(parsed as Record<string, MoonPin>)) {
        if (!pin || typeof pin !== 'object' || !Number.isFinite(pin.lat) || !Number.isFinite(pin.lon)) continue;
        // A secret is not brought over: it is never named on the map.
        if (isCredentialPath(path)) continue;
        if (moonOf(path)) moons[normalisePath(path)] = { lat: pin.lat, lon: pin.lon, firstSeen: Number(pin.firstSeen) || 0 };
        else terrain[path] = pin;
      }
      if (!existsSync(legacyCopy())) copyFileSync(file(), legacyCopy());
      const report = table.migrate(terrain);
      console.log(`[globe-atlas] the old atlas was brought over: ${report.placed} pins each to a slot of its own (${report.meanMoveDeg.toFixed(1)}° on average, ${report.maxMoveDeg.toFixed(1)}° at most)${report.dropped ? `, the ${report.dropped} oldest left out: the globe has ${WORLD_SLOTS} slots` : ''}; ${Object.keys(moons).length} moon pins kept as they were; the old file is ${legacyCopy()}`);
      dirty = true;
    }
  } catch (err) {
    console.error(`[globe-atlas] ${file()} could not be read (${(err as Error).message}) — the map is kept in memory only until it is fixed`);
    unreadable = true;
  }
  state = { table, moons, roots, who };
  if (dirty) scheduleWrite();
  return state;
}

function flush(): void {
  timer = null;
  if (!dirty || unreadable || !state) return;
  dirty = false;
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    const out: AtlasFile = { ...state.table.toFile(), moons: state.moons, roots: [...state.roots].sort() };
    if (gatedLevel) out.gated = gatedLevel;
    // Only when there is one to keep, so a map nobody has stamped is the file it always was.
    if (state.who.size) {
      const who: Record<string, [number, number]> = {};
      for (const [path, w] of state.who) if (state.table.get(path)) who[path] = [w.agentAt ?? 0, w.youAt ?? 0];
      out.who = who;
    }
    writeFileSync(file(), JSON.stringify(out) + '\n', 'utf8');
  } catch (err) {
    console.error(`[globe-atlas] could not write ${file()}: ${(err as Error).message}`);
  }
}

/** One write is pending at a time: the soonest anyone asked for. */
function scheduleWrite(delay = WRITE_DELAY_MS): void {
  dirty = true;
  const due = Date.now() + delay;
  if (timer) {
    if (due >= timerDue) return;
    clearTimeout(timer);
  }
  timerDue = due;
  timer = setTimeout(flush, delay);
}

/** Only above the cap, and only the oldest. */
function evictMoons(moons: Record<string, MoonPin>): void {
  const keys = Object.keys(moons);
  if (keys.length <= ATLAS_CAP) return;
  keys.sort((a, b) => (moons[a]?.firstSeen ?? 0) - (moons[b]?.firstSeen ?? 0));
  for (const key of keys.slice(0, keys.length - ATLAS_CAP)) delete moons[key];
}

/**
 * The repo a path is in, if any: the nearest folder above it that holds a `.git`. The disk is asked
 * once per folder. A repo found for the first time becomes a country of its own from then on.
 * `self` is for a path known to be a folder (a board's repo node): it may be the repo's root itself.
 */
function noteRepo(s: State, key: string, self = false): void {
  // A network share can take seconds to say no: its files are placed by where they sit, unasked.
  if (key.startsWith('//')) return;
  const chain: string[] = [];
  let found: string | null = null;
  for (let dir = self ? key : parentOf(key), depth = 0; dir && depth < 16; dir = parentOf(dir), depth++) {
    const cached = repoOf.get(dir);
    if (cached !== undefined) { found = cached; break; }
    chain.push(dir);
    let isRepo = false;
    try { isRepo = existsSync(join(dir, '.git')); } catch { /* unreadable: not a repo we can see */ }
    if (isRepo) { found = dir; break; }
  }
  for (const dir of chain) repoOf.set(dir, found && (dir === found || dir.startsWith(`${found}/`)) ? found : null);
  if (found && !s.roots.has(found)) {
    s.roots.add(found);
    s.table.setRoots(known(s.roots));
    scheduleWrite();
  }
}

const round = (deg: number): number => Math.round(deg * 10_000) / 10_000;

/** One of the two stamps, moved forward. True when it moved. */
function stamp(s: State, key: string, kind: keyof Who, at: number): boolean {
  const w = s.who.get(key) ?? {};
  const was = w[kind];
  if (was !== undefined && at <= was) return false;
  w[kind] = at;
  s.who.set(key, w);
  // News for the window when the mark is new, or has moved a minute past the one it was last told of:
  // not at every save of one file.
  const mark = `${kind} ${key}`;
  const told = toldOf.get(mark);
  if (told === undefined || at - told >= MARK_COARSE_MS) { toldOf.set(mark, at); marksPending = true; }
  scheduleWrite(STAMP_WRITE_DELAY_MS);
  return true;
}

/**
 * The slot for a path that belongs on the terrain: the one it has (used again), or a new one. Every
 * way onto the map comes through here, so what a new arrival costs is in one place: the least
 * recently used file gives way when the globe is full, and what was known of it goes with it. A path
 * a BOARD NODE is bound to is never left off: if it was the one to give way it takes a slot again
 * at once, and the next least used goes instead.
 */
function place(s: State, key: string, now: number, folder = false): SlotRecord {
  if (!s.table.get(key)) noteRepo(s, key, folder);
  const before = s.table.get(key)?.lastUsed;
  const { record, created, evicted } = s.table.claim(key, now);
  if (evicted) {
    flags.delete(evicted.path);
    s.who.delete(evicted.path);
    toldOf.delete(`agentAt ${evicted.path}`);
    toldOf.delete(`youAt ${evicted.path}`);
    console.log(`[globe-atlas] the globe is full: ${evicted.path} (last used ${new Date(evicted.lastUsed).toISOString()}, ${evicted.useCount} times) gave its slot to ${key}`);
    const node = bound.get(evicted.path);
    if (node) place(s, evicted.path, now, node.dir);
  }
  if (created) {
    // An agent wrote it before it had a slot: the stamp was waiting for one.
    const at = waitingAgent.get(key);
    if (at !== undefined) { waitingAgent.delete(key); stamp(s, key, 'agentAt', at); }
  }
  if (record.lastUsed !== before) scheduleWrite();
  return record;
}

/**
 * The pin for a path: its slot's coordinate, the one it has or a new one that is its own from now on.
 * NULL when the path is not a place (see the header): it takes no slot, no moon pin, and is counted.
 */
export function pinFor(path: string, now = Date.now()): GlobeCoord | null {
  let key = normalisePath(path);
  let ok = false;
  // A secret is refused here whatever the gate says: this test needs no wiring, and is asked twice on purpose.
  try {
    ok = Boolean(key) && !isCredentialPath(key) && gate !== null && gate(key) === true;
    // ONE FILE IS ONE PLACE: where the gate can say what place this path IS (its real path), that is the slot's name,
    // so a short name, a `.` segment and a junction to a file do not each take a slot of their own.
    if (ok && gate && typeof gate.place === 'function') {
      const place = gate.place(key);
      if (typeof place === 'string' && place && place !== key) {
        if (isCredentialPath(place)) ok = false; else key = place;
      }
    }
  } catch { ok = false; }
  if (!ok) { refused++; return null; }
  const s = load();
  // A moon's files are not on the terrain: the coordinate the old grid gives them, on their moon.
  if (moonOf(key)) {
    const have = s.moons[key];
    if (have) return { lat: have.lat, lon: have.lon };
    const coord = coordFor(key);
    s.moons[key] = { ...coord, firstSeen: now };
    evictMoons(s.moons);
    scheduleWrite();
    return coord;
  }
  const record = place(s, key, now);
  const g = s.table.graph;
  return { lat: round(g.lat[record.slot]!), lon: round(g.lon[record.slot]!) };
}

export function atlasSize(): number {
  const s = load();
  return s.table.size + Object.keys(s.moons).length;
}

/** will-quit: write what is pending. */
export function flushAtlas(): void {
  if (timer) clearTimeout(timer);
  flush();
}

/* ────────────────────────── whose map: agents, him, the board ────────────────────────── */

/** Does this path have a slot? */
export function onMap(path: string): boolean {
  return load().table.get(path) !== undefined;
}

/** Every path that has a slot. */
export function mapPaths(): string[] {
  const out: string[] = [];
  for (const r of load().table.records()) out.push(r.path);
  return out;
}

/** The repo roots found so far: each is a country. */
export function repoRoots(): string[] {
  return [...load().roots];
}

/**
 * An agent's session WROTE or EDITED this path at `at` (its transcript says so). Stamps `agentAt` on
 * a path that has a slot, and counts as a use of it. A path with no slot yet takes none here (an
 * agent's touch reaches the map as it always has, through `pinFor`): the stamp is kept for it, the
 * newest 512, and put on when it is placed. False when nothing was stamped.
 */
export function markAgentWrite(path: string, at: number): boolean {
  if (!isWorldStamp(at)) return false;
  const key = normalisePath(path);
  if (!key || moonOf(key)) return false;
  const s = load();
  const when = Math.round(at);
  if (!s.table.get(key)) {
    const newest = Math.max(when, waitingAgent.get(key) ?? 0);
    // Taken out and put back, so the map's own order is oldest first.
    waitingAgent.delete(key);
    waitingAgent.set(key, newest);
    while (waitingAgent.size > WAITING_CAP) {
      const oldest = waitingAgent.keys().next().value;
      if (oldest === undefined) break;
      waitingAgent.delete(oldest);
    }
    return false;
  }
  if (s.table.touch(key, when)) scheduleWrite(STAMP_WRITE_DELAY_MS);
  return stamp(s, key, 'agentAt', when);
}

/**
 * A change seen on disk at `at` that no agent write explains (services/workbench-sources.ts decides
 * that; this only remembers it): stamps `youAt`, and counts as a use. With `claim`, a path the map
 * has never seen takes a slot like any other real file; without it, such a path is left alone.
 * A moon's file (build output, downloads, media) has no slot to carry a stamp and is refused.
 * True when the path is on the map and carries the stamp.
 */
export function markOwnChange(path: string, at: number, claim = false): boolean {
  if (!isWorldStamp(at)) return false;
  const key = normalisePath(path);
  if (!key || moonOf(key)) return false;
  // A secret he saved is not given a slot for having been saved: it is never named on the map by this road.
  if (claim && isCredentialPath(key)) return false;
  const s = load();
  const when = Math.round(at);
  if (s.table.get(key)) { if (s.table.touch(key, when)) scheduleWrite(STAMP_WRITE_DELAY_MS); }
  else if (claim) place(s, key, when);
  else return false;
  stamp(s, key, 'youAt', when);
  return true;
}

/**
 * THE BOARD'S NODES: every path a node is bound to, with the nodes' ids. The whole list each time;
 * it replaces what was set before, so the map follows the board (a node that is gone or rebound no
 * longer names its old path; the path keeps its slot, like any file the map has seen).
 *
 * Each path takes a slot if it has none, and is kept on the map from then on (`place`). One that
 * does not resolve is on the map all the same, marked missing: never hidden. A path on a MOON (a
 * built exe under `build/`, a download) has no slot on the terrain and cannot be put there: those
 * are returned, to be said in words.
 *
 * ONLY A PLACE IS PLACED (2026-11-30; see the header). A path that is a secret by what it is, or that
 * lies outside every trusted root, takes no slot, whatever node is bound to it; where the caller asked
 * the disk and says where the path REALLY is (`BoundPath.real`), that is what is judged, and that is the
 * name its slot takes. A slot an older run gave such a path is let go. What was not placed is counted
 * and returned (`skipped`), with the nodes' ids and never a path.
 */
export function setBoardNodes(list: readonly BoundPath[], now = Date.now()): { placed: number; moons: string[]; skipped: BoardNodesSkipped } {
  const s = load();
  const next = new Map<string, { nodes: string[]; dir: boolean }>();
  const disk = new Map<string, { dir: boolean } | null>();
  const moons: string[] = [];
  const skipped: BoardNodesSkipped = { outside: 0, secret: 0, nodes: { outside: [], secret: [] } };
  /** Paths that are not places, and second names of places: neither keeps a slot an older run gave it. */
  const letGo = new Set<string>();
  const refuse = (why: 'outside' | 'secret', spelled: string, ids: readonly string[]): void => {
    skipped[why]++;
    for (const id of ids) if (!skipped.nodes[why].includes(id)) skipped.nodes[why].push(id);
    letGo.add(spelled);
  };
  for (const b of list) {
    const spelled = typeof b?.path === 'string' ? normalisePath(b.path) : '';
    const ids = Array.isArray(b?.nodes) ? b.nodes.filter(isWorldNodeId) : [];
    if (!spelled || !ids.length) continue;
    // Where it really is, when the caller asked the disk and it is there: THAT is what is judged, and what is placed.
    const real = b.disk && typeof b.real === 'string' && b.real ? normalisePath(b.real) : '';
    const key = real || spelled;
    if (isCredentialPath(spelled) || isCredentialPath(key)) { refuse('secret', spelled, ids); continue; }
    // There, and where it really is could not be read: not confirmed as a place. Counted with those outside the roots.
    if (!underTrusted(key) || b.unread === true) { refuse('outside', spelled, ids); continue; }
    if (key !== spelled) letGo.add(spelled);
    if (moonOf(key)) { moons.push(key); continue; }
    const have = next.get(key);
    // Two nodes on one path: both ids, in a fixed order. A path that any node binds as a folder is one.
    const nodes = [...new Set([...(have?.nodes ?? []), ...ids])].sort().slice(0, WORLD_NODES_MAX);
    next.set(key, { nodes, dir: b.dir === true || have?.dir === true });
    if (b.disk !== undefined) disk.set(key, b.disk);
  }
  let changed = next.size !== bound.size;
  for (const [key, b] of next) {
    const was = bound.get(key);
    if (!was || was.dir !== b.dir || was.nodes.join(' ') !== b.nodes.join(' ')) changed = true;
  }
  bound = next;
  // What an older run placed for a node before any of this was asked: a path that is not a place keeps no slot.
  for (const path of letGo) {
    if (next.has(path)) continue;
    if (s.table.release(path)) { flags.delete(path); s.who.delete(path); toldOf.delete(`agentAt ${path}`); toldOf.delete(`youAt ${path}`); changed = true; scheduleWrite(); }
    if (s.moons[path]) { delete s.moons[path]; scheduleWrite(); }
    waitingAgent.delete(path);
  }
  let placed = 0;
  for (const [key, b] of next) {
    if (!s.table.get(key)) { place(s, key, now, b.dir); placed++; }
    const said = disk.get(key);
    if (said !== undefined) noteDisk(key, said, now);
  }
  skipped.nodes.outside.sort();
  skipped.nodes.secret.sort();
  // WHAT IS LEFT OFF IS SAID (CLAUDE.md, prime directive 1: what cannot be shown is said, never hidden): how many NODES
  // are not on the map rides the map itself, as a number. The window is told when that number changes.
  const leftOut = new Set([...skipped.nodes.outside, ...skipped.nodes.secret]).size;
  if (leftOut !== nodesLeftOut) { nodesLeftOut = leftOut; changed = true; }
  if (changed) flagsRev++;
  return { placed, moons, skipped };
}

/**
 * What the disk said of one path that has a slot, when someone else asked it (a board binding just
 * read; a file seen to be gone): what is there, or null for "it does not resolve". The same answer
 * `refreshWorldFlags` keeps, a minute sooner.
 */
export function noteDisk(path: string, disk: { dir: boolean } | null, now = Date.now()): void {
  const key = normalisePath(path);
  if (!load().table.get(key)) return;
  const next: { dir?: boolean; missing?: boolean; at: number } = disk ? (disk.dir ? { dir: true, at: now } : { at: now }) : { missing: true, at: now };
  const was = flags.get(key);
  flags.set(key, next);
  if (!was || was.dir !== next.dir || was.missing !== next.missing) flagsRev++;
}

/* ────────────────────────── once: what an older run put on the map ────────────────────────── */

/** Characters no file's name can hold on this system: a path with one was never a path. (The drive's own colon is not looked at.) */
const NEVER_A_NAME = /[<>"|?*\u0000-\u001f]|:/;

export interface AtlasConfirmDeps {
  /** Under a trusted root (`trustedRoots()`), as the path is spelled. */
  trusted(path: string): boolean;
  /** Is something at this path now? Resolves true, false, or undefined when the disk could not say (a share that did not answer). */
  exists(path: string): Promise<boolean | undefined>;
  /**
   * WHERE IS IT REALLY (every link, junction and short name followed)? Resolves the real path; null
   * when nothing is there; undefined when the disk could not say. ABSENT: the real disk is asked
   * (`fs.promises.realpath`, the native one; a share is not asked). It never falls back to the spelling.
   */
  real?(path: string): Promise<string | null | undefined>;
}

/** Where a path really is, asked of the real disk. Null: not there. Undefined: the disk could not say, or it is a share (which is not asked). */
async function realOnDisk(path: string): Promise<string | null | undefined> {
  if (path.startsWith('//')) return undefined;
  try { return await fsp.realpath(/^[a-z]:$/i.test(path) ? `${path}/` : path); } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : undefined;
  }
}

/**
 * ONCE PER MAP, TWICE IN ITS LIFE (the file then says `gated: 2`).
 *
 * THE FIRST PASS (review 3; `gated: 1`): everything on the map was put there before the map asked
 * whether it was a place. So each path is asked about, and let go when it is outside the trusted
 * roots, a secret, spelled as no file can be, or NOT ON THE DISK and bound to no board node. That
 * last lets go a file that really was deleted, too: it cannot be told from a word of a command that
 * never was a file, and a missing tile that might be a secret string is not kept on a guess.
 *
 * THE SECOND PASS (review 4, 2026-12-01; `gated: 2`): that pass, and the guard after it, judged how a
 * path was SPELLED. A short name (`ssh~1/id_ed2~1`) and a junction are second spellings the test could
 * not read. So every entry is asked WHERE IT REALLY IS, under the rule the guard applies now
 * (services/path-admit.ts): its real path must lie under a trusted root (as he named it, or as the
 * disk has it) and be no secret, or it is let go; and ONE FILE IS ONE PLACE, so a second name of a
 * file is REWRITTEN to its real place (its slot's neighbourhood, its dates and its stamps go with it),
 * or let go when that place is on the map already. On a map the first pass has been over, a path
 * that is NOT ON THE DISK now is kept: it was confirmed when it got there, and a place that has since
 * gone missing is drawn broken, not dropped.
 *
 * A map that was never asked about goes through both judgments in the one pass. A path the disk
 * could not answer for is kept. A board node's path is not touched: `setBoardNodes` judges those
 * every time the boards are read.
 *
 * THE MAP AS IT WAS IS KEPT BESIDE IT (`globe-atlas.before-gate.json` for a map never asked about,
 * `globe-atlas.before-gate-2.json` for the second pass), WITHOUT ITS SECRETS: an entry let go because
 * it is, or really leads to, a secret is copied nowhere, and when nothing else was let go or rewritten
 * no copy is made at all. Nothing else is deleted.
 *
 * Null when it had been done already, the map could not be read, the copy could not be written
 * (then nothing is let go), or THE TRUSTED ROOTS COULD NOT BE HAD: with no roots every real path would
 * read as outside them, and a settings hiccup must not empty the map. It is then tried again next run.
 */
export async function confirmAtlasOnce(deps: AtlasConfirmDeps): Promise<{ kept: number; dropped: number; moved: number } | null> {
  const s = load();
  if (gatedLevel >= 2 || unreadable) return null;
  const firstTime = gatedLevel === 0;
  const realOf = deps.real ?? realOnDisk;

  // The trusted roots, as he named them and as the disk has them (a root that is itself a junction).
  let named: string[] = [];
  try { named = [...trustedRoots()]; } catch { named = []; }
  const rootReal = new Map<string, string | null>();
  for (const root of named) {
    const spelled = tidyPath(normalisePath(root));
    if (!spelled) continue;
    let where: string | null | undefined;
    try { where = await realOf(spelled); } catch { where = undefined; }
    rootReal.set(spelled, typeof where === 'string' && where ? where : null);
  }
  const roots = seenRoots(named, (root) => rootReal.get(root) ?? null);
  if (!roots.spelled.length) {
    console.warn('[globe-atlas] the trusted roots could not be had: the map was not asked about, and nothing was let go');
    return null;
  }

  const paths = [...[...s.table.records()].map((r) => r.path), ...Object.keys(s.moons)];
  /** Let go, and why: a secret is neither logged by name nor copied aside. */
  const go = new Map<string, 'not a place' | 'secret'>();
  /** A second name of a file, and the place that file really is. */
  const alias = new Map<string, string>();
  const ask: string[] = [];
  for (const path of paths) {
    if (bound.has(path)) continue;
    let fine = false;
    try { fine = deps.trusted(path) && !NEVER_A_NAME.test(path.replace(/^[a-z]:/, '')); } catch { fine = false; }
    if (isCredentialPath(path)) go.set(path, 'secret');
    else if (!fine) go.set(path, 'not a place');
    else ask.push(path);
  }
  // A few at a time: this is the whole map, after the first paint, and nothing waits on it.
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= ask.length) return;
      const path = ask[i]!;
      let there: boolean | undefined;
      try { there = await deps.exists(path); } catch { there = undefined; }
      // Not there. A map never asked about lets it go (it may be a word of a command); one already asked about keeps it, drawn broken.
      if (there === false) { if (firstTime) go.set(path, 'not a place'); continue; }
      if (there !== true) continue;
      let raw: string | null | undefined;
      try { raw = await realOf(path); } catch { raw = undefined; }
      // The disk could not say where it is (or it went a moment ago): what is not known is kept.
      if (typeof raw !== 'string' || !raw) continue;
      const real = tidyPath(normalisePath(raw));
      if (!real) continue;
      const place = placeUnder(real, roots);
      if (!place) go.set(path, 'not a place');
      else if (isCredentialPath(real) || isCredentialPath(place)) go.set(path, 'secret');
      else if (place !== path) alias.set(path, place);
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, ask.length) }, worker));

  // A second name of a file whose real place is on the map already goes; the first one found of a file that is not, becomes it.
  const moves = new Map<string, string>();
  const taken = new Set<string>();
  for (const [path, place] of alias) {
    const held = s.table.get(place) !== undefined || s.moons[place] !== undefined || taken.has(place) || bound.has(place);
    if (held) go.set(path, 'not a place');
    else { moves.set(path, place); taken.add(place); }
  }

  const secrets = [...go.values()].filter((why) => why === 'secret').length;
  const copied = go.size - secrets + moves.size > 0;
  if (copied) {
    // The map as it was, from what is in hand, without the secrets: written beside it BEFORE anything is let go.
    const copy = ungatedCopy(firstTime ? 1 : 2);
    try {
      if (!existsSync(copy)) {
        const hidden = new Set([...go].filter(([, why]) => why === 'secret').map(([path]) => path));
        const table = s.table.toFile();
        const was: AtlasFile = {
          ...table, slots: table.slots.filter((row) => !hidden.has(row[0])),
          moons: Object.fromEntries(Object.entries(s.moons).filter(([path]) => !hidden.has(path))), roots: [...s.roots].sort()
        };
        if (gatedLevel) was.gated = gatedLevel;
        const who: Record<string, [number, number]> = {};
        for (const [path, w] of s.who) if (s.table.get(path) && !hidden.has(path)) who[path] = [w.agentAt ?? 0, w.youAt ?? 0];
        if (Object.keys(who).length) was.who = who;
        mkdirSync(app.getPath('userData'), { recursive: true });
        writeFileSync(copy, JSON.stringify(was) + '\n', 'utf8');
      }
    } catch (err) {
      console.error(`[globe-atlas] the map could not be copied aside (${(err as Error).message}): nothing was let go`);
      return null;
    }
  }

  const forget = (path: string): void => { flags.delete(path); s.who.delete(path); toldOf.delete(`agentAt ${path}`); toldOf.delete(`youAt ${path}`); waitingAgent.delete(path); };
  for (const path of go.keys()) {
    s.table.release(path);
    delete s.moons[path];
    forget(path);
  }
  for (const [path, place] of moves) {
    const was = s.table.release(path);
    const moon = s.moons[path];
    delete s.moons[path];
    const stamps = s.who.get(path);
    forget(path);
    const firstSeen = was?.firstSeen ?? moon?.firstSeen ?? Date.now();
    if (moonOf(place)) s.moons[place] = { ...coordFor(place), firstSeen };
    else {
      noteRepo(s, place);
      const { record } = s.table.claim(place, was?.lastUsed ?? firstSeen);
      // It is the same file: when it was first seen and how often it was used go with it.
      if (was) { record.firstSeen = was.firstSeen; record.useCount = was.useCount; }
      if (stamps) s.who.set(place, stamps);
    }
  }
  if (go.size || moves.size) {
    flagsRev++;
    const notPlaces = go.size - secrets;
    console.log(`[globe-atlas] ${paths.length} entries were asked where they really are, once: ${notPlaces} were not places (outside the trusted roots, not on the disk, or a second name of a file already on the map) and were let go; ${secrets} ${secrets === 1 ? 'was a secret' : 'were secrets'} and ${secrets === 1 ? 'was' : 'were'} let go; ${moves.size} second ${moves.size === 1 ? 'name was' : 'names were'} rewritten to ${moves.size === 1 ? 'its real place' : 'their real places'}${copied ? `; the map as it was, without any secret, is ${ungatedCopy(firstTime ? 1 : 2)}` : ''}`);
  }
  gatedLevel = 2;
  scheduleWrite();
  return { kept: paths.length - go.size, dropped: go.size, moved: moves.size };
}

/* ────────────────────────── the map, for the window ────────────────────────── */

/**
 * Changes whenever the map or what is known of its paths changes: a caller that has sent this number
 * has sent the map. A slot changing hands, the disk's answer and the board's nodes change it at
 * once. A STAMP changes it at most once every five seconds (`MARKS_PUBLISH_MS`), and only when it is
 * new or has moved by a minute: an agent writing, or a file he saves every second, would otherwise
 * send four thousand entries to the window at every look.
 */
export function worldRev(now = Date.now()): number {
  const s = load();
  if (marksPending && Math.abs(now - marksPublishedAt) >= MARKS_PUBLISH_MS) {
    marksPending = false;
    marksPublishedAt = now;
    flagsRev++;
  }
  return s.table.rev * 1_000_003 + flagsRev;
}

/** Everything known of one path beyond its slot. */
function factsOf(s: State, path: string): WorldFacts | undefined {
  const f = flags.get(path);
  const w = s.who.get(path);
  const b = bound.get(path);
  if (!f && !w && !b) return undefined;
  return {
    // The disk's word on what it is; where the disk has none (not asked yet, or not there), the board's: a repo node is a place.
    dir: f?.dir === true || (b?.dir === true && (!f || f.missing === true)),
    missing: f?.missing,
    agentAt: w?.agentAt,
    youAt: w?.youAt,
    nodes: b?.nodes
  };
}

/**
 * The whole map: every slot's file, with what the disk last said of it (a folder; gone), whose touch
 * it carries and which board nodes are bound to it. THE SEAM for the JARVIS window's world layer
 * (`renderer.world.setSnapshot`): the payload of the `workbench:world` event
 * (services/workbench-world.ts sends it; nothing can ask for it).
 */
export function worldSnapshot(now = Date.now()): WorldSnapshot {
  const s = load();
  // With it rides how many board nodes are NOT on it (a count; `setBoardNodes` says why each is not).
  return snapshotOf(s.table, known(s.roots), now, (path) => factsOf(s, path), { nodesLeftOut });
}

/**
 * Ask the disk which of the map's paths still resolve, and which are folders: the `count` whose
 * answer is oldest, none asked again within a minute. Never blocks: every stat is awaited. A path
 * that does not resolve is marked `missing` and stays on the map, drawn broken; it is never removed
 * here. Only "it is not there" is missing: a path that is there and will not be read (Windows
 * answers EACCES for an App Execution Alias) is not, and a disk that could not answer at all (a
 * share that timed out) leaves what was known as it was. Returns how many answers changed.
 */
export async function refreshWorldFlags(count = 256, now = Date.now()): Promise<number> {
  const s = load();
  const due: { path: string; at: number }[] = [];
  for (const r of s.table.records()) {
    const at = flags.get(r.path)?.at ?? 0;
    if (now - at >= FLAG_TTL_MS) due.push({ path: r.path, at });
  }
  due.sort((a, b) => a.at - b.at);
  let changed = 0;
  await Promise.all(due.slice(0, Math.max(0, count)).map(async ({ path }) => {
    const was = flags.get(path);
    let next: { dir?: boolean; missing?: boolean; at: number };
    try {
      const st = await fsp.stat(path);
      next = st.isDirectory() ? { dir: true, at: now } : { at: now };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') next = { missing: true, at: now };
      else if (code === 'EACCES' || code === 'EPERM') next = was?.dir ? { dir: true, at: now } : { at: now };
      else next = was ? { ...was, at: now } : { at: now };
    }
    if (!was || was.dir !== next.dir || was.missing !== next.missing) changed++;
    flags.set(path, next);
  }));
  if (changed) flagsRev++;
  return changed;
}
