import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HologramStatus } from '@shared/hologram.js';
import { WORKBENCH_OFF } from '@shared/workbench-layout.js';
import { readStations, type StationFile } from '@shared/workbench-nav.js';

/**
 * The Workbench's eight stations, kept (docs/14-WORKBENCH-IDEAS § 1; packages/shared/workbench-nav.ts
 * `StationFile`): the views he saves and returns to by number. The window owns them while it runs;
 * main keeps the file, `userData/workbench-stations.json`, and nothing else reads or writes it.
 *
 * THEY RIDE THE LAYOUT'S OWN REQUEST. No channel was added for them:
 *
 *   load   every answer to `hologram:setWorkbench` carries `workbench.stations` (the file as it was
 *          read, CHECKED by `readStations`), and `workbench.stationsNote` when something about it
 *          could not be read. The window asks that channel when he goes inside, so it has them then.
 *   save   `hologram:setWorkbench({ stations })`. Saved before anything else in the request; a
 *          request that carries only `stations` lays nothing out and moves nothing.
 *
 * A save is CHECKED by the same `readStations`: a file of the wrong shape, or one with a station
 * that cannot be read, is refused whole and in words, and the file on disk is left as it was. It is
 * written beside itself and renamed over, so a crash leaves the old one whole. A file on disk that
 * cannot be read is never written over blind: it is copied to `workbench-stations.bad.json` first.
 *
 * What it holds: eight views (an orientation, a radius, a direction) and, for each, the path of the
 * place it was saved on, as the map named it. No content. It grants nothing and opens nothing.
 */

export const STATIONS_FILE = 'workbench-stations.json';
const BAD_COPY = 'workbench-stations.bad.json';

export interface StationsLoad {
  /** The stations as read. Absent when there is no file yet, or it could not be read. */
  file?: StationFile;
  /** One line, in words, when the file or a station in it could not be read. */
  note?: string;
}

export interface StationsStore {
  load(): StationsLoad;
  save(raw: unknown): { ok: true; file: StationFile } | { ok: false; error: string };
}

export function createStationsStore(deps: { dir(): string; log(line: string): void }): StationsStore {
  let cached: StationsLoad | null = null;
  let damaged = false;
  const path = (): string => join(deps.dir(), STATIONS_FILE);

  const load = (): StationsLoad => {
    if (cached) return cached;
    const file = path();
    if (!existsSync(file)) { cached = {}; return cached; }
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (err) {
      damaged = true;
      deps.log(`${file} could not be read (${(err as Error).message}): no station is loaded, and it is kept as it is`);
      cached = { note: 'THE STATIONS FILE COULD NOT BE READ — NO STATION IS LOADED' };
      return cached;
    }
    const read = readStations(raw);
    if (!read.ok) {
      damaged = true;
      deps.log(`${file}: ${read.reason}`);
      cached = { note: read.reason };
      return cached;
    }
    cached = read.notes.length ? { file: read.file, note: read.notes.join('; ').slice(0, 160) } : { file: read.file };
    return cached;
  };

  const save = (raw: unknown): { ok: true; file: StationFile } | { ok: false; error: string } => {
    const read = readStations(raw);
    if (!read.ok) return { ok: false, error: `STATIONS NOT SAVED — ${read.reason}` };
    // A station that cannot be read would be saved as empty: that is a station lost without a word.
    if (read.notes.length) return { ok: false, error: `STATIONS NOT SAVED — ${read.notes[0]!}` };
    try {
      load();
      const dir = deps.dir();
      mkdirSync(dir, { recursive: true });
      const file = path();
      if (damaged && existsSync(file)) {
        // What is there could not be read: kept beside it, once, before anything is written over it.
        if (!existsSync(join(dir, BAD_COPY))) copyFileSync(file, join(dir, BAD_COPY));
        damaged = false;
      }
      const beside = `${file}.tmp`;
      writeFileSync(beside, `${JSON.stringify(read.file)}\n`, 'utf8');
      renameSync(beside, file);
      cached = { file: read.file };
      return { ok: true, file: read.file };
    } catch (err) {
      deps.log(`the stations could not be written: ${(err as Error).message}`);
      return { ok: false, error: `STATIONS NOT SAVED — ${(err as Error).message.split('\n')[0]}` };
    }
  };

  return { load, save };
}

/* What index.ts and ipc.ts call. One store for the app. */

let store: StationsStore | null = null;

export function initWorkbenchStations(deps: { dir(): string; log(line: string): void }): StationsStore {
  store = createStationsStore(deps);
  return store;
}

/** What a `hologram:setWorkbench` request said about stations, once it has been acted on. */
export interface StationsKept {
  /** The request carried `stations` and nothing the layout reads: it lays nothing out. */
  alone: boolean;
  /** Why they were not saved, in words. */
  error?: string;
}

const LAYOUT_KEYS = ['on', 'display', 'sound', 'soundLevel', 'inside'];

/**
 * `hologram:setWorkbench` in ipc.ts, FIRST: when the request carries `stations`, save them.
 * `alone` says the request has nothing else in it the layout reads, so the caller does not hand it
 * to the layout (which refuses a request with nothing it knows).
 */
export function keepStations(req: unknown): StationsKept {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return { alone: false };
  const o = req as Record<string, unknown>;
  if (o['stations'] === undefined) return { alone: false };
  const alone = !LAYOUT_KEYS.some((key) => o[key] !== undefined);
  if (!store) return { alone, error: 'STATIONS NOT SAVED — THE WORKBENCH IS NOT READY' };
  const saved = store.save(o['stations']);
  return saved.ok ? { alone } : { alone, error: saved.error };
}

/** The answer to `hologram:setWorkbench`, with the stations as they are kept NOW, and why not when a save was refused. */
export function withStations(status: HologramStatus, kept?: StationsKept): HologramStatus {
  const loaded: StationsLoad = store ? store.load() : {};
  const note = kept?.error ?? loaded.note;
  if (!loaded.file && !note) return status;
  return {
    ...status,
    workbench: {
      ...(status.workbench ?? WORKBENCH_OFF),
      ...(loaded.file ? { stations: loaded.file } : {}),
      ...(note ? { stationsNote: note } : {})
    }
  };
}
