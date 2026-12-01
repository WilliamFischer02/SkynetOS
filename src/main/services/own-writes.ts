import { normalisePath } from '@shared/usage.js';

/**
 * SkynetOS's own writes, so that nobody else is given the credit (or the blame) for them.
 *
 * The Workbench's map stamps a file `youAt` when a change is SEEN ON DISK that no agent explains
 * (services/workbench-sources.ts). A watcher cannot say who wrote a file, and this program writes
 * files too: a board file at every edit, its snapshots, mail, a journal note, the calendar, its own
 * settings and stores. Without this, every one of those was "changed on disk, no agent", which the
 * window words as his own edit. So:
 *
 *   WHAT MAIN WRITES, IT SAYS. Every write main makes into a place the map can watch is noted here
 *   at the moment it is made (`noteOwnWrite`), with who it was made FOR:
 *
 *     'program'   SkynetOS itself, or William through SkynetOS's own controls (a board edit from
 *                 the board window goes through the command bus and is written by main). Neither
 *                 stamp: the map does not call it his hand on the file, and it is no agent's.
 *     'agent'     an agent's board edit through the MCP door (`command:apply` as `agent`). Never
 *                 his; the map is told an agent wrote that path (`onAgentWrite`).
 *
 *   AND THE PROGRAM'S OWN STORES ARE ITS OWN (`setOwnStores`): userData, the engines' data folder,
 *   the board's snapshot folder. Whatever changes under them is not asked about at all.
 *
 * BOTH ASKERS ASK IT (2026-11-30): the live map (services/workbench-sources.ts), before a change is
 * even queued; and the "since you left" report (services/workbench-since.ts), which had not, so a board
 * edit and the calendar feed were listed as his. And it says FROM WHEN it knows (`ownWritesKnownFrom`):
 * the table is this run's and holds the newest 2,048 paths, so a change older than that may have been
 * the program's own, and neither asker calls it his.
 *
 * `isOwnWrite(path, at)` is what the sources ask before a change is even queued: true when main
 * wrote that path shortly before `at` (a watcher is milliseconds late; a poll of a share is seconds
 * late and names the file's own modified time), or when the path lies under one of the stores.
 * A file he edits by hand within `OWN_WRITE_AFTER_MS` of main's own write of it is therefore left
 * without a name: absent is "not known", which is the truth of it.
 *
 * No Electron import, no disk: a small table in memory, this run's.
 */

export type OwnWriter = 'program' | 'agent';

/** A change seen up to this long after main wrote the path is main's. */
export const OWN_WRITE_AFTER_MS = 90_000;
/** And up to this long before (two clocks: a file's modified time against main's). */
export const OWN_WRITE_BEFORE_MS = 5_000;
const KEEP = 2_048;

const writes = new Map<string, { at: number; by: OwnWriter }>();
let stores: string[] = [];
/** When this table began: nothing is known of what the program wrote before it. This run's. */
let began = Date.now();
/** The newest write that had to be let go to keep the table small: what was written up to then is no longer all known. */
let lostUntil = 0;
const agentListeners = new Set<(path: string, at: number) => void>();

const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/**
 * Main is writing (or has just written, moved or removed) this path. `by`: who it was for.
 * A folder main fills or removes whole (a snapshot) may be noted as the folder: everything under it
 * is then main's for the same while.
 */
export function noteOwnWrite(path: string, by: OwnWriter = 'program', at: number = Date.now()): void {
  if (typeof path !== 'string' || !path) return;
  const key = normalisePath(path);
  if (!key) return;
  // Taken out and put back, so the table's own order is the order they were last written in.
  writes.delete(key);
  writes.set(key, { at, by });
  while (writes.size > KEEP) {
    const oldest = writes.keys().next().value;
    if (oldest === undefined) break;
    const gone = writes.get(oldest);
    if (gone && gone.at > lostUntil) lostUntil = gone.at;
    writes.delete(oldest);
  }
  if (by === 'agent') {
    for (const listener of agentListeners) {
      try { listener(key, at); } catch { /* a listener that throws is not this write's failure */ }
    }
  }
}

/** The folders that are the program's own stores, whole. Replaces what was set before. */
export function setOwnStores(roots: readonly string[]): void {
  stores = roots.filter((r) => typeof r === 'string' && r.length > 0).map(normalisePath).filter(Boolean);
}

/** Who main wrote this path for, when a change to it at `at` is main's own; else null. */
export function ownWriteOf(path: string, at: number = Date.now()): OwnWriter | null {
  const key = normalisePath(path);
  if (!key) return null;
  let found: { at: number; by: OwnWriter } | undefined = writes.get(key);
  if (!found) {
    // A folder main wrote whole: the newest that holds it.
    for (const [root, w] of writes) if (under(key, root) && (!found || w.at > found.at)) found = w;
  }
  if (found && at - found.at <= OWN_WRITE_AFTER_MS && found.at - at <= OWN_WRITE_BEFORE_MS) return found.by;
  return null;
}

/** Is a change to this path, seen at `at`, SkynetOS's own: written by main, or inside one of its stores? */
export function isOwnWrite(path: string, at: number = Date.now()): boolean {
  const key = normalisePath(path);
  if (!key) return false;
  if (stores.some((root) => under(key, root))) return true;
  return ownWriteOf(key, at) !== null;
}

/**
 * Did main write, move or remove this path at SOME time from `from` to `to`, or does it lie in one of
 * the stores? Asked of a file that is gone: when it went is not known, so there is no moment to ask about.
 */
export function ownWriteWithin(path: string, from: number, to: number): boolean {
  const key = normalisePath(path);
  if (!key) return false;
  if (stores.some((root) => under(key, root))) return true;
  const inWindow = (at: number): boolean => at >= from - OWN_WRITE_BEFORE_MS && at <= to + OWN_WRITE_BEFORE_MS;
  const exact = writes.get(key);
  if (exact && inWindow(exact.at)) return true;
  for (const [root, w] of writes) if (under(key, root) && inWindow(w.at)) return true;
  return false;
}

/**
 * From when it is KNOWN what this program wrote: a change at or after this moment that `isOwnWrite`
 * does not claim was not main's. Before it, it may have been (the table is this run's, and holds the
 * newest `KEEP` paths), so nobody else is given the credit: "since you left" calls no change before
 * it his (packages/shared/workbench-since-build.ts `ownKnownFrom`), and neither does the live map
 * (services/workbench-sources.ts).
 */
export function ownWritesKnownFrom(): number {
  return Math.max(began, lostUntil) + OWN_WRITE_AFTER_MS;
}

/** Told of every write main made for an AGENT: the map stamps it as an agent's (services/workbench-sources.ts). */
export function onAgentWrite(listener: (path: string, at: number) => void): () => void {
  agentListeners.add(listener);
  return () => { agentListeners.delete(listener); };
}

/** For tests: forget everything. `beganAt`: when the table is to say it began. */
export function resetOwnWrites(beganAt: number = Date.now()): void {
  writes.clear();
  stores = [];
  agentListeners.clear();
  began = beganAt;
  lostUntil = 0;
}
