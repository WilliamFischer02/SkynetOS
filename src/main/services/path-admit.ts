import { realpathSync, statSync } from 'node:fs';
import { isCredentialPath, isSecretPath, placeUnder, seenRoots, tidyPath, underSeenRoots, type SeenRoots } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';

/**
 * IS THIS A PLACE? The one test a path passes before it is SHOWN anywhere as somewhere an agent is,
 * or was: an orb's `at` (services/workbench-agents.ts), a pin and a slot on the map
 * (services/globe-atlas-store.ts `pinFor`), the hologram's centre and orbit (services/activity-feed.ts).
 *
 * Written 2026-11-30 after a review: a path under `d:/private/...` (outside every trusted root) and
 * a quoted `sed` expression holding an API key, read as a path under the session's folder, had each
 * become an orb's `at` and a pin. What an agent's command line CONTAINED is not a place, and neither
 * is a real path the window has no business naming. So a path is admitted only when ALL hold:
 *
 *   - it is a full local path, of sane length, with no `..`, no control character, and no stream
 *     (`file::$DATA`, `file:name`), and it is not a device spelling (`\\?\`, `\\.\`);
 *   - it lies under a trusted root (`trustedRoots()`: the dev roots, the profile, the data home);
 *   - it is not a secret by what it is (`isCredentialPath`: a key, an env file, a credential store);
 *   - THE FILE SYSTEM CONFIRMS IT: something is there now (one stat), or it is already on the map
 *     (it was confirmed when it got its slot, and a place that has since gone missing is still a
 *     place, drawn broken);
 *   - and WHERE IT REALLY IS passes the same two tests (below).
 *
 * WHERE A PATH REALLY IS (restated the same day, after a second review). The first version judged a
 * path's SPELLING and asked the disk only whether something answered to it. Windows answers to more
 * than one spelling: `ssh~1/id_ed2~1` opens `.ssh/id_ed25519` (8.3 short names are on by default on
 * a system drive), and a junction inside a trusted root can lead anywhere. Each walked a secret, or a
 * folder outside every root, past the test. So after the stat the REAL path is taken
 * (`fs.realpathSync.native`: every link, junction and short name followed) and a path is admitted
 * only if THAT lies under a trusted root and is not a secret. The trusted roots are resolved the same
 * way, so a root that is itself a junction or a mapped folder still works.
 *
 * ONE FILE IS ONE PLACE. What a path BECOMES is `place(path)`: its real path, normalised exactly as
 * `WorldEntry.path`. `proj/./readme.md`, `proj//readme.md`, `PROJ~1/README.MD` and a junction that
 * leads to it are all the one place `proj/readme.md`. Under a root that is itself a junction, the
 * place keeps the root's own name (the name the rest of the program knows the root by).
 *
 * Anything else is refused, COUNTED (`stats()`), and never shown. The count is a number; the path
 * that was refused is kept nowhere.
 *
 * COST, AND "NOT YET". Asking the disk is synchronous here (the callers are), so it is bounded: an
 * answer is remembered (a yes for a minute, a no for five seconds, so a file being created turns up
 * soon), a path on a network share is never asked (a share can take seconds to say no: it is a place
 * only if it is already on the map), and at most `ADMIT_STATS_PER_SECOND` paths are asked about in
 * any second. A path that cannot be afforded is answered false, and that false is NOT YET, never NO
 * (2026-11-30, the same second review: a hundred junk paths a second in one forged transcript line
 * kept every real path out for as long as they kept coming, and un-admitted places already admitted):
 *
 *   - it WAITS in a small queue and is asked when the second turns, a round at a time, one path from
 *     each source, so nobody has to remember to ask again (`pending`, `drain`);
 *   - each SOURCE (a session's transcript: `within`) has its own share of a second,
 *     `ADMIT_SOURCE_PER_SECOND`, so one cannot spend what the others need;
 *   - a place ALREADY admitted is not un-admitted because its re-check could not be afforded: the
 *     disk's last yes stands for up to `ADMIT_STALE_MS`, and the re-check waits its turn;
 *   - everything has a bound (`ADMIT_QUEUE_MAX`, `ADMIT_QUEUE_PER_SOURCE`), and what is let go
 *     unasked is counted (`stats().dropped`).
 *
 * IT IS NO ORACLE. Outside the trusted roots nothing is asked of the disk and the answer does not
 * depend on what is there; a secret by its spelling is refused before the disk is asked.
 *
 * It is applied where shell text becomes a path (packages/shared/activity-events.ts `bashAccess`,
 * through the feed) AND again by each consumer: a caller that forgot the first is still held by the second.
 *
 * No Electron import: the disk and the roots are dependencies, so the tests run it with fakes.
 */

/** The most paths asked of the disk in any one second, across every caller. */
export const ADMIT_STATS_PER_SECOND = 64;
/**
 * Of those, the most that one named source (one transcript) may spend: half. A real session that reads thirty new
 * files in one message is asked about all of them at once; a forged line of two hundred leaves the other half of the
 * second to everyone else. (And when several flood at once, what waits is asked a round at a time, one from each: `drain`.)
 * Whoever asks with no name (main itself) has what is left.
 */
export const ADMIT_SOURCE_PER_SECOND = 32;
/** How long an answer is believed. */
export const ADMIT_YES_MS = 60_000;
export const ADMIT_NO_MS = 5_000;
/** How long the disk's last YES stands while its re-check cannot be afforded. Past it the answer is NOT YET, not a yes on memory. */
export const ADMIT_STALE_MS = 10 * 60_000;
/** Paths waiting to be asked: at most this many, and this many from any one source. */
export const ADMIT_QUEUE_MAX = 256;
export const ADMIT_QUEUE_PER_SOURCE = 16;
/** The trusted roots are resolved to where they really are once, and again when they change or this long has passed. */
const ROOTS_MS = 60_000;
const PLACES_CAP = 4_096;
const ABSENT_CAP = 2_048;
const PATH_MAX = 32_767;
const SOURCE_MAX = 512;

export interface PathAdmitDeps {
  /** ms since epoch. */
  now(): number;
  /** The trusted roots (`trustedRoots()`), asked each time. */
  trustedRoots(): readonly string[];
  /** Is something at this path NOW? One stat. A throw is "no". */
  exists(path: string): boolean;
  /**
   * WHERE IS IT REALLY, now: the path with every link, junction and short name followed
   * (`fs.realpathSync.native`). Null (or a throw) when that cannot be read: such a path is not
   * confirmed. ABSENT: THE REAL DISK IS ASKED. It never defaults to "a path is where it is spelled":
   * an admitter built on a real disk with only `exists` would then be the spelling test this replaced.
   * A test whose disk is made up says so in the open, by handing in `(path) => path`.
   */
  real?(path: string): string | null;
  /** Does this path already have a slot on the map? Absent: nothing is on it. */
  onMap?(path: string): boolean;
}

export interface AdmitStats {
  /** Paths asked about, and those admitted. */
  asked: number;
  admitted: number;
  /** Refused: not a full local path; outside the trusted roots; a secret (as spelled, or where it really is); not on the disk. */
  malformed: number;
  outside: number;
  secret: number;
  absent: number;
  /** Refused: under a trusted root as spelled, and really somewhere outside all of them (a junction, a link). */
  escaped: number;
  /** Answered NOT YET (the second's budget was out), or never to be asked (a share). */
  unasked: number;
  /** Paths the disk was really asked about. */
  stats: number;
  /** Waiting to be asked, now. */
  queued: number;
  /** Let go of the queue without having been asked: it was full. */
  dropped: number;
  /** Answered from the disk's last yes because the re-check could not be afforded. */
  stale: number;
}

export interface PathAdmitter {
  /** Is this path a place that may be shown? See the header. Never throws. `source`: whose path it is (see `within`). */
  admit(path: unknown, source?: string): boolean;
  /** The PLACE this path is (its real path, normalised as `WorldEntry.path`), or null when it is not one, or not yet. */
  place(path: unknown, source?: string): string | null;
  /** Is this path waiting to be asked (its last answer was NOT YET)? */
  pending(path: unknown): boolean;
  /** Ask what is waiting, as far as this second's budget goes. Returns how many were asked. Call it on a tick: nothing else is needed. */
  drain(): number;
  /** Run `run` with every path asked inside it counted against `source` (one transcript): each source has its own share of a second. */
  within<T>(source: string, run: () => T): T;
  stats(): AdmitStats;
}

type Why = 'absent' | 'escaped' | 'secret';

const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

function cap<V>(map: Map<string, V>, most: number): void {
  while (map.size > most) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

export function createPathAdmit(deps: PathAdmitDeps): PathAdmitter {
  /** What the disk last said: the places (never pushed out by a flood of paths that are not there), and the rest. */
  const places = new Map<string, { place: string; at: number }>();
  const absent = new Map<string, { why: Why; at: number }>();
  const count: Omit<AdmitStats, 'queued'> = { asked: 0, admitted: 0, malformed: 0, outside: 0, secret: 0, absent: 0, escaped: 0, unasked: 0, stats: 0, dropped: 0, stale: 0 };
  /** The second now being counted, what it has spent, and what each named source has spent of it. */
  let second = 0;
  let spent = 0;
  const spentBy = new Map<string, number>();
  /** NOT YET: paths waiting to be asked, by source, oldest first; and each waiting path's source. */
  const queues = new Map<string, string[]>();
  const queuedAs = new Map<string, string>();
  /** The source every ask inside `within` is counted against. */
  let ambient = '';
  /** The trusted roots as he named them, and where those that are links really are: resolved once, and again when they change or a minute has passed. */
  let roots: { key: string; at: number; seen: SeenRoots } | null = null;

  const clock = (): number => { try { const now = deps.now(); return Number.isFinite(now) ? now : Date.now(); } catch { return Date.now(); } };
  /** Where a path really is. With none handed in, the real disk's answer: never "where it is spelled". */
  const realOf = deps.real ?? realOnDisk;

  const rootsNow = (now: number): SeenRoots => {
    let list: string[] = [];
    try { list = [...deps.trustedRoots()]; } catch { list = []; }
    const key = list.join('\n');
    if (roots && roots.key === key && now >= roots.at && now - roots.at <= ROOTS_MS) return roots.seen;
    // A share is never asked from here. A root with no real path (not there yet) is only what it is spelled.
    const seen = seenRoots(list, (root) => (root.startsWith('//') ? null : realOf(root)));
    roots = { key, at: now, seen };
    return seen;
  };

  /** THE DISK, asked about one path: is it there, and where is it really? */
  const ask = (path: string, r: SeenRoots): { place: string } | { place: null; why: Why } => {
    count.stats++;
    let there = false;
    try { there = deps.exists(path) === true; } catch { there = false; }
    if (!there) return { place: null, why: 'absent' };
    let raw: string | null = null;
    try { raw = realOf(path); } catch { raw = null; }
    const real = typeof raw === 'string' && raw ? tidyPath(normalisePath(raw)) : null;
    // There, and where it really is could not be read: it is not confirmed.
    if (!real) return { place: null, why: 'absent' };
    const place = placeUnder(real, r);
    if (!place) return { place: null, why: 'escaped' };
    if (isCredentialPath(real) || isCredentialPath(place)) return { place: null, why: 'secret' };
    return { place };
  };

  const canAfford = (source: string): boolean => spent < ADMIT_STATS_PER_SECOND && (source === '' || (spentBy.get(source) ?? 0) < ADMIT_SOURCE_PER_SECOND);

  /** One path asked and its answer remembered, against this second and its source. */
  const spend = (path: string, source: string, r: SeenRoots, now: number): string | null => {
    spent++;
    if (source) spentBy.set(source, (spentBy.get(source) ?? 0) + 1);
    const got = ask(path, r);
    places.delete(path);
    absent.delete(path);
    if (got.place !== null) { places.set(path, { place: got.place, at: now }); cap(places, PLACES_CAP); }
    else { absent.set(path, { why: got.why, at: now }); cap(absent, ABSENT_CAP); }
    return got.place;
  };

  const drop = (source: string): void => {
    const list = queues.get(source);
    const gone = list?.shift();
    if (gone !== undefined) { queuedAs.delete(gone); count.dropped++; }
    if (list && !list.length) queues.delete(source);
  };
  const enqueue = (path: string, source: string): void => {
    if (queuedAs.has(path)) return;
    let list = queues.get(source);
    if (!list) { list = []; queues.set(source, list); }
    list.push(path);
    queuedAs.set(path, source);
    // Its own oldest goes first; then, with the whole queue full, the oldest of whoever has most waiting: never a newcomer's one path.
    if (list.length > ADMIT_QUEUE_PER_SOURCE) drop(source);
    while (queuedAs.size > ADMIT_QUEUE_MAX) {
      let most = '', n = -1;
      for (const [s, l] of queues) if (l.length > n) { n = l.length; most = s; }
      drop(most);
    }
  };
  const unqueue = (path: string): void => {
    const source = queuedAs.get(path);
    if (source === undefined) return;
    queuedAs.delete(path);
    const list = queues.get(source);
    if (!list) return;
    const i = list.indexOf(path);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) queues.delete(source);
  };

  /** What is waiting, asked a ROUND at a time: one path from each source, those with least waiting first. So a real path among a flood is in the first round. */
  const drainNow = (now: number): number => {
    if (!queuedAs.size) return 0;
    const r = rootsNow(now);
    let asked = 0;
    for (;;) {
      const round = [...queues.entries()].filter(([source]) => canAfford(source)).sort((a, b) => a[1].length - b[1].length);
      let any = false;
      for (const [source, list] of round) {
        if (!canAfford(source)) continue;
        const path = list.shift();
        if (!list.length) queues.delete(source);
        if (path === undefined) continue;
        queuedAs.delete(path);
        // The roots may have changed while it waited: what is no longer under one is simply let go.
        if (!underSeenRoots(path, r)) continue;
        spend(path, source, r, now);
        asked++;
        any = true;
      }
      if (!any) return asked;
    }
  };

  /** A new second: its budget is whole again, and what was waiting is asked FIRST, before whoever is asking now. */
  const roll = (now: number): void => {
    const tick = Math.floor(now / 1000);
    if (tick === second) return;
    second = tick;
    spent = 0;
    spentBy.clear();
    drainNow(now);
  };

  /** A path as this admitter keys it, or null when it can never be a place. No disk, no count. */
  const keyOf = (raw: unknown): string | null => {
    // eslint-disable-next-line no-control-regex
    if (typeof raw !== 'string' || !raw || raw.length > PATH_MAX || /[\u0000-\u001f]/.test(raw)) return null;
    return tidyPath(normalisePath(raw));
  };

  const judge = (raw: unknown, named: string | undefined): string | null => {
    count.asked++;
    // A full path on a local drive, or on a share. Nothing relative, nothing that climbs, no stream, no device spelling.
    const path = keyOf(raw);
    if (!path) { count.malformed++; return null; }
    const source = (typeof named === 'string' ? named : ambient).slice(0, SOURCE_MAX);
    const now = clock();
    const r = rootsNow(now);
    // OUTSIDE THE ROOTS NOTHING IS ASKED: under a root as he named it, or under where one of them really is.
    if (!underSeenRoots(path, r)) { count.outside++; return null; }
    if (isCredentialPath(path)) { count.secret++; return null; }
    roll(now);

    const yes = places.get(path);
    if (yes && now >= yes.at && now - yes.at <= ADMIT_YES_MS) { count.admitted++; return yes.place; }
    const no = absent.get(path);
    if (no && now >= no.at && now - no.at <= ADMIT_NO_MS) { count[no.why]++; return null; }
    // Already a place on the map: it was confirmed when it got there, and one that has gone missing is drawn broken, not dropped.
    let onMap = false;
    try { onMap = deps.onMap ? deps.onMap(path) === true : false; } catch { onMap = false; }
    if (onMap) { count.admitted++; return path; }
    // A share is never asked from here: it can hold the thread for seconds.
    if (path.startsWith('//')) { count.unasked++; return null; }

    if (canAfford(source)) {
      unqueue(path);
      const place = spend(path, source, r, now);
      if (place !== null) count.admitted++; else count[absent.get(path)?.why ?? 'absent']++;
      return place;
    }
    // NOT YET. It waits its turn; and a place the disk said yes to not long ago is still that place meanwhile.
    enqueue(path, source);
    if (yes && now >= yes.at && now - yes.at <= ADMIT_STALE_MS) { count.stale++; count.admitted++; return yes.place; }
    count.unasked++;
    return null;
  };

  const safely = <T>(run: () => T, otherwise: T): T => { try { return run(); } catch { return otherwise; } };

  return {
    admit: (path, source) => safely(() => judge(path, source) !== null, false),
    place: (path, source) => safely(() => judge(path, source), null),
    pending: (path) => safely(() => { const key = keyOf(path); return key !== null && queuedAs.has(key); }, false),
    drain: () => safely(() => { const before = count.stats; const now = clock(); roll(now); drainNow(now); return count.stats - before; }, 0),
    within: (source, run) => {
      const was = ambient;
      ambient = typeof source === 'string' ? source : '';
      try { return run(); } finally { ambient = was; }
    },
    stats: () => ({ ...count, queued: queuedAs.size })
  };
}

/* ────────────────────────── the real disk ────────────────────────── */

/** The disk, asked once: is anything there? A bare `c:` is the drive's current folder to Windows, not its root. */
function onDisk(path: string): boolean {
  try { statSync(/^[a-z]:$/i.test(path) ? `${path}/` : path); return true; } catch (err) {
    // There, and not to be read (Windows answers EACCES for an App Execution Alias): it is there. (Where it really is
    // cannot be read either, so it is not admitted: see `ask`.)
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EACCES' || code === 'EPERM';
  }
}

/** Where a path really is: every link, junction and 8.3 short name followed, as the file system itself answers. Null when it cannot say. */
function realOnDisk(path: string): string | null {
  try { return realpathSync.native(/^[a-z]:$/i.test(path) ? `${path}/` : path); } catch { return null; }
}

/**
 * WHERE A FILE'S CONTENTS MAY BE READ FROM, for drawing (services/activity-feed.ts): its REAL path, as
 * the disk spells it, when that lies under a trusted root and is not a file whose contents are never
 * drawn (`isSecretPath`: a secret, or anything in `.git` or `node_modules`). Null otherwise, and then
 * nothing is read. Asked at the moment of each read, never remembered: what a path leads to can change.
 *
 * The feed used to make these tests on the path as it was SPELLED. A fake GitHub CLI `hosts.yml`
 * spelled by its folder's short name (`github~1/hosts.yml`) passed all three, and its text would have
 * been read and drawn (found by review, 2026-11-30).
 */
export function readPlace(path: unknown, opts: { trustedRoots(): readonly string[]; real?(path: string): string | null }): string | null {
  // eslint-disable-next-line no-control-regex
  if (typeof path !== 'string' || !path || path.length > PATH_MAX || /[\u0000-\u001f]/.test(path)) return null;
  const spelled = tidyPath(normalisePath(path));
  // A secret by its spelling is refused before the disk is asked anything.
  if (!spelled || isSecretPath(spelled)) return null;
  const real = opts.real ?? realOnDisk;
  const resolve = (p: string): string | null => { try { const raw = real(p); return typeof raw === 'string' && raw ? raw : null; } catch { return null; } };
  let roots: string[] = [];
  try { roots = opts.trustedRoots().map((root) => tidyPath(normalisePath(root))).filter((root): root is string => root !== null); } catch { roots = []; }
  // Outside the roots, as he named them and as the disk has them, nothing is asked.
  const realRoots = (): string[] => roots.map((root) => { const raw = resolve(root); return raw ? tidyPath(normalisePath(raw)) : null; }).filter((root): root is string => root !== null);
  let resolved: string[] | null = null;
  const trusted = (p: string): boolean => roots.some((root) => under(p, root)) || (resolved ??= realRoots()).some((root) => under(p, root));
  if (!trusted(spelled)) return null;
  const raw = resolve(spelled);
  const where = raw ? tidyPath(normalisePath(raw)) : null;
  if (!raw || !where || !trusted(where) || isSecretPath(where)) return null;
  return raw;
}

/* ────────────────────────── the one for the app ────────────────────────── */

let shared: PathAdmitter | null = null;

/**
 * index.ts, once: the app's own admitter, with the real roots, the real disk and the map.
 * Until it is made, `admitPath` refuses everything: nothing is shown on a test nobody ran.
 * With no disk handed in it is the real one, real paths and all (and where a path really is, is the
 * real disk's answer whenever that is not handed in: see `PathAdmitDeps.real`).
 */
export function initPathAdmit(deps: Omit<PathAdmitDeps, 'now' | 'exists' | 'real'> & Partial<Pick<PathAdmitDeps, 'now' | 'exists' | 'real'>>): PathAdmitter {
  shared = createPathAdmit({
    now: deps.now ?? (() => Date.now()), exists: deps.exists ?? onDisk, trustedRoots: deps.trustedRoots,
    ...(deps.real ? { real: deps.real } : {}), ...(deps.onMap ? { onMap: deps.onMap } : {})
  });
  return shared;
}

/** The app's test, as it is handed to whoever guards a map with it: a yes or a no, and (for one who asks) the place itself. */
export interface PathGate {
  (path: unknown): boolean;
  /** The PLACE the path is: its real path, normalised as `WorldEntry.path`. Null when it is not one. */
  place(path: unknown): string | null;
}

/** THE PLACE THIS PATH IS: its real path, normalised as the map holds paths. Null when it is not a place, or before `initPathAdmit`. */
export function placePath(path: unknown): string | null {
  return shared ? shared.place(path) : null;
}

/** IS THIS A PLACE? The app's one answer. False before `initPathAdmit`. (`admitPath.place` is `placePath`.) */
export const admitPath: PathGate = Object.assign((path: unknown): boolean => (shared ? shared.admit(path) : false), { place: placePath });

/** Is this path waiting to be asked (it was answered NOT YET)? */
export function admitPending(path: unknown): boolean {
  return shared ? shared.pending(path) : false;
}

/** Ask what is waiting, as far as this second's budget goes: called on the feed's tick. */
export function drainAdmit(): number {
  return shared ? shared.drain() : 0;
}

/** Run `run` with every path asked inside it counted against `source` (one transcript's share of the second). */
export function admitFrom<T>(source: string, run: () => T): T {
  return shared ? shared.within(source, run) : run();
}

/** What it has refused, in numbers. Null before `initPathAdmit`. */
export function admitStats(): AdmitStats | null {
  return shared ? shared.stats() : null;
}

/** For tests: forget the app's admitter. */
export function resetPathAdmit(): void {
  shared = null;
}
