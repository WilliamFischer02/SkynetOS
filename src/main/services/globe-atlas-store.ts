import { app } from 'electron';
import { copyFileSync, existsSync, mkdirSync, promises as fsp, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coordFor, moonOf, parentOf, type GlobeCoord } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import {
  SlotTable, WORLD_SLOTS, isSlotFile, slotGraph, snapshotOf, type LegacyPin, type PlaceRoots, type SlotFile, type WorldSnapshot
} from '@shared/workbench-slots.js';
import { getSettings } from './settings.js';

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
 *     the path's slot, so a pin, the turn to it and the Workbench's tile are one place.
 *   - The old atlas (a hashed latitude and longitude per path) is brought over ONCE, the first time
 *     this runs against it: each pin to the free slot nearest where it was. The old file is kept
 *     beside the new one as globe-atlas.v1.json; nothing is deleted.
 *   - Files that live on a moon (`moonOf`: dependencies, build output, downloads, media) are not on
 *     the terrain and take no slot. They keep the coordinate the old grid gave them, on their moon.
 *   - `worldSnapshot()` is the whole map for the JARVIS window's world layer. It is sent to that
 *     window alone, as the `workbench:world` event, by services/workbench-world.ts (which decides
 *     when: on entering the Workbench, when a slot changes hands, when the disk's answer changed).
 *
 * An atlas file that cannot be read is left alone: the table lives in memory for the run and
 * nothing is written over it.
 */

interface MoonPin extends GlobeCoord { firstSeen: number }

interface AtlasFile extends SlotFile {
  /** Moon files' coordinates on their moons, kept so a later change to `coordFor` can never move them. */
  moons?: Record<string, MoonPin>;
  /** Repo roots found so far: each is a country. */
  roots?: string[];
}

/** The most moon pins kept. (The terrain is capped by the globe itself: one slot, one file.) */
export const ATLAS_CAP = 20_000;
const WRITE_DELAY_MS = 2_000;
/** A path's place on disk is asked about again no sooner than this. */
const FLAG_TTL_MS = 60_000;

const file = (): string => join(app.getPath('userData'), 'globe-atlas.json');
const legacyCopy = (): string => join(app.getPath('userData'), 'globe-atlas.v1.json');

interface State {
  table: SlotTable;
  moons: Record<string, MoonPin>;
  roots: Set<string>;
}

let state: State | null = null;
let unreadable = false;
let dirty = false;
let timer: NodeJS.Timeout | null = null;
/** Folder to the repo root above it (or null): asked of the disk once a folder. */
const repoOf = new Map<string, string | null>();
/** What the disk last said of a path, and when it was asked. */
const flags = new Map<string, { dir?: boolean; missing?: boolean; at: number }>();
let flagsRev = 0;

/** The dev roots whose children are countries (`C:/dev`), and the repos found so far. */
function known(roots: ReadonlySet<string>): PlaceRoots {
  const dev = getSettings().devRoots.map(normalisePath);
  return { roots: [...roots], containers: dev.filter((d) => !roots.has(d)) };
}

function load(): State {
  if (state) return state;
  const roots = new Set<string>();
  let table = new SlotTable(slotGraph(WORLD_SLOTS), known(roots));
  let moons: Record<string, MoonPin> = {};
  try {
    const parsed: unknown = existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : null;
    if (isSlotFile(parsed)) {
      const stored = parsed as AtlasFile;
      for (const r of Array.isArray(stored.roots) ? stored.roots : []) if (typeof r === 'string' && r) roots.add(normalisePath(r));
      table = new SlotTable(slotGraph(WORLD_SLOTS), known(roots));
      const again = table.load(stored);
      if (again) { console.log(`[globe-atlas] ${again} entries had no slot of their own and were placed again`); dirty = true; }
      if (stored.moons && typeof stored.moons === 'object' && !Array.isArray(stored.moons)) moons = stored.moons;
    } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // The old atlas: path to latitude and longitude. Once.
      const terrain: Record<string, LegacyPin> = {};
      for (const [path, pin] of Object.entries(parsed as Record<string, MoonPin>)) {
        if (!pin || typeof pin !== 'object' || !Number.isFinite(pin.lat) || !Number.isFinite(pin.lon)) continue;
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
  state = { table, moons, roots };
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
    writeFileSync(file(), JSON.stringify(out) + '\n', 'utf8');
  } catch (err) {
    console.error(`[globe-atlas] could not write ${file()}: ${(err as Error).message}`);
  }
}

function scheduleWrite(): void {
  dirty = true;
  if (timer) return;
  timer = setTimeout(flush, WRITE_DELAY_MS);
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
 */
function noteRepo(s: State, key: string): void {
  // A network share can take seconds to say no: its files are placed by where they sit, unasked.
  if (key.startsWith('//')) return;
  const chain: string[] = [];
  let found: string | null = null;
  for (let dir = parentOf(key), depth = 0; dir && depth < 16; dir = parentOf(dir), depth++) {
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

/** The pin for a path: its slot's coordinate, the one it has or a new one that is its own from now on. */
export function pinFor(path: string, now = Date.now()): GlobeCoord {
  const key = normalisePath(path);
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
  if (!s.table.get(key)) noteRepo(s, key);
  const before = s.table.get(key)?.lastUsed;
  const { record, evicted } = s.table.claim(key, now);
  if (evicted) { flags.delete(evicted.path); console.log(`[globe-atlas] the globe is full: ${evicted.path} (last used ${new Date(evicted.lastUsed).toISOString()}, ${evicted.useCount} times) gave its slot to ${key}`); }
  if (record.lastUsed !== before) scheduleWrite();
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

/* ────────────────────────── the map, for the window ────────────────────────── */

/** Changes whenever the map or what is known of its paths changes: a caller that has sent this number has sent the map. */
export function worldRev(): number {
  return load().table.rev * 1_000_003 + flagsRev;
}

/**
 * The whole map: every slot's file, with what the disk last said of it (a folder; gone). THE SEAM
 * for the JARVIS window's world layer (`renderer.world.setSnapshot`): the payload of the
 * `workbench:world` event (services/workbench-world.ts sends it; nothing can ask for it).
 */
export function worldSnapshot(now = Date.now()): WorldSnapshot {
  const s = load();
  return snapshotOf(s.table, known(s.roots), now, (path) => flags.get(path));
}

/**
 * Ask the disk which of the map's paths still resolve, and which are folders: the `count` whose
 * answer is oldest, none asked again within a minute. Never blocks: every stat is awaited. A path
 * that does not resolve is marked `missing` and stays on the map, drawn broken; it is never removed
 * here. Returns how many answers changed.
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
    let next: { dir?: boolean; missing?: boolean; at: number };
    try {
      const st = await fsp.stat(path);
      next = st.isDirectory() ? { dir: true, at: now } : { at: now };
    } catch {
      next = { missing: true, at: now };
    }
    const was = flags.get(path);
    if (!was || was.dir !== next.dir || was.missing !== next.missing) changed++;
    flags.set(path, next);
  }));
  if (changed) flagsRev++;
  return changed;
}
