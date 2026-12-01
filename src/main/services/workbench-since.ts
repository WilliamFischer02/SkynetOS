import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { isCredentialPath } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import {
  SINCE_BOOT_SLACK_MS, SINCE_QUIET_AFTER_MS, SINCE_QUIET_BEFORE_MS, buildSince, changedAt, emptySince, sinceWindow, underRoots,
  type DiskFact, type SinceHint, type SinceWindow, type TranscriptSpan
} from '@shared/workbench-since-build.js';
import type { SinceReport } from '@shared/workbench-since.js';
import { claudeProjectsDir } from './conversations.js';
import { nodeTranscriptFs, readTranscripts, type TranscriptCache, type TranscriptFs, type TranscriptSweep } from './transcript-reader.js';

/**
 * "Since you left" (docs/14-WORKBENCH-IDEAS § 18; William, 2026-11-30: the first ten seconds of a
 * visit answer WHAT CHANGED). Main's side: the thing that knows.
 *
 *   left(at)    he left the Workbench. Written at once to userData/workbench-since.json (a small
 *               file, written beside itself and renamed over, so a crash leaves the old one whole).
 *               Then the disk is asked which of the map's files are there, and that is added to the
 *               record as fingerprints (not paths): it is the only honest way to say later that a
 *               file "was here when he left". A file that cannot be read back means "no earlier
 *               visit", and the report's note says so.
 *   report()    what changed between then and now, as the contract's `SinceReport`
 *               (packages/shared/workbench-since.ts). Sessions' transcripts say what agents wrote
 *               (transcript-reader.ts); one stat a file says what changed on disk; the fold
 *               (packages/shared/workbench-since-build.ts) holds every rule about what that means.
 *
 * WHAT IT TOUCHES. It reads transcripts' structure and never keeps their text; it stats files and
 * never opens one; it asks the disk about nothing outside the trusted roots; and the one file it
 * writes is its own record. It starts nothing, stops nothing and answers nothing.
 *
 * WHAT IT ASKS THE DISK (restated 2026-11-30, after a second review), for each path: is it there,
 * when it last changed by BOTH of its times (the modified time, which its last writer can set to
 * anything, and the file system's own change time, which it cannot: the fold dates a change by the
 * later of the two), and WHERE IT REALLY IS (a short name, a junction and a link each lead somewhere
 * the spelling does not say; the fold judges and lists the real place). Each session's working folder
 * is asked about too: it is carried in the report only as a place the disk confirms.
 *
 * HOW FAR BACK IT READS (the same review). A command sent to the background BEFORE he left, by a
 * session that has said nothing since, is in a transcript last written before the window, and may be
 * running still. So the older transcripts are read too, after the window's own and through the same
 * budget: back to this machine's last start when that is known (`deps.bootedAt`: nothing that was
 * running before it is running now), else all of them. Until every one of those has been read to its
 * end, no change is called his, and the note says OLDER TRANSCRIPTS UNREAD. On a machine with a long
 * history the first reports of a run may therefore be partial; what was read is not read again.
 *
 * COST. Off the critical path: every read and stat is awaited, transcripts are read a megabyte at a
 * time, and the whole of it has a time budget. What was not reached in time is said in the note,
 * never guessed. A transcript that has not changed since the last report is not read again.
 *
 * ONE AT A TIME (2026-11-30, after a review: a page that toggled in and out 200 times started 3,216
 * stats at once). Requests COALESCE: one report is built at a time, and whoever asks while it is
 * being built is given that one, or the one built next when he has left in between; one leaving is
 * recorded at a time, and of several that arrive together the LATEST is the record. And every stat
 * this service makes, for a report or a leaving, goes through one gate: at most `STAT_WIDTH` on the
 * local disks at once and `NETWORK_WIDTH` on shares, whoever asked.
 *
 * WHOSE A CHANGE IS, this service does not decide: it gathers what the fold needs to decide it
 * honestly (workbench-since-build.ts): how much of agents' sessions could be seen (`sight`), what
 * this program itself wrote (`deps.own`), and what main witnessed of agents this run (`deps.witnessed`).
 * Without `deps.own`, no change is called his.
 *
 * No Electron import and no clock of its own: everything outside is a dependency (`deps`).
 */

/* ────────────────────────── what it is given ────────────────────────── */

export interface SinceStat {
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
  /**
   * The file system's own CHANGE time (Node's `ctimeMs`; on Windows, NTFS's ChangeTime). Absent, or
   * 0, where the disk keeps none: then the modified time is all there is to date a change by.
   */
  ctimeMs?: number;
  isDirectory(): boolean;
}

export interface SinceFs extends TranscriptFs {
  stat(path: string): Promise<SinceStat>;
  /**
   * Where a path that is there REALLY is: every link, junction and short name followed (the native
   * `realpath`). Absent only for a disk that has none of those (a test's): there a path is where it is spelled.
   */
  realpath?(path: string): Promise<string>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(dir: string): Promise<void>;
}

export const nodeSinceFs: SinceFs = {
  ...nodeTranscriptFs,
  stat: (path) => fsp.stat(path),
  // `fs.promises.realpath` is the native one: it follows 8.3 short names and junctions as the file system itself does.
  realpath: (path) => fsp.realpath(path),
  readFile: (path) => fsp.readFile(path, 'utf8'),
  writeFile: (path, text) => fsp.writeFile(path, text, 'utf8'),
  rename: (from, to) => fsp.rename(from, to),
  mkdir: async (dir) => { await fsp.mkdir(dir, { recursive: true }); }
};

/** What this program itself wrote (services/own-writes.ts), as far as a report needs it. */
export interface SinceOwn {
  /** Main wrote this path at about `at` (ms since epoch), or it lies in one of the program's own stores. */
  wrote(path: string, at: number): boolean;
  /** Main wrote, moved or removed this path at some time from `from` to `to`: asked of a file that is gone. */
  touched(path: string, from: number, to: number): boolean;
  /** ms since epoch: from when the two answers above are known. Before it, a change may be the program's own. */
  knownFrom(): number;
}

export interface WorkbenchSinceDeps {
  /** ms since epoch. */
  now(): number;
  /** The app's userData folder: where the record of the last visit is kept. */
  userData: string;
  /** Every path the map holds now (`worldSnapshot().entries`). Only `path` is read. */
  known(): Iterable<{ path: string }>;
  /** The trusted roots (`trustedRoots()`), asked at every report. */
  trustedRoots(): readonly string[];
  /**
   * What main knows of a session that its transcript cannot say: its name as the console or the
   * board shows it, its board node, and its state when something better than a transcript knows it
   * (a hook: 'waiting'; an exit code: 'finished' or 'failed'). Absent, or undefined for a session
   * nobody knows: then it is unnamed and its state is read from its transcript.
   */
  session?(id: string): SinceHint | undefined;
  /**
   * Folders that are scratch (the system's temporary folder), if main calls any so: what agents write
   * there is left out of the list and counted in the note, and the disk is not asked about it.
   * Absent: nothing is left out. (Measured here, 2026-11-30: 200 of the 397 files agents wrote in a
   * day were under the temporary folder.)
   */
  scratchRoots?(): readonly string[];
  /**
   * SkynetOS's own writes. A change the program made is never called his, nor an agent's. ABSENT: it
   * is not known what the program wrote, and then NO change is called his (it fails closed).
   */
  own?: SinceOwn;
  /**
   * Stretches in which main itself witnessed an agent at work this run, by any route a transcript
   * read would miss or be late for (a hook, the live feed): services/workbench-sources.ts. A change
   * near one is never called his.
   */
  witnessed?(): readonly TranscriptSpan[];
  /**
   * ms since epoch: when THIS MACHINE was last started (`Date.now() - os.uptime() * 1000`;
   * `initWorkbenchSince` gives the real one). Nothing that was running before it is running now, so
   * transcripts last written before it are not read for what they may have left running, and a
   * background command sent before it ended there. ABSENT, or not a time in the past: not known; then
   * every transcript found is read, and such a command may be running still.
   */
  bootedAt?(): number;
  /** Where Claude Code keeps its transcripts. Default: `claudeProjectsDir()`. */
  projectsDir?: string;
  fs?: SinceFs;
  /** The whole of a report may take this long. Default `SINCE_BUDGET_MS`. */
  budgetMs?: number;
  /**
   * One report, to the JARVIS window and to nothing else (`follow` calls it on the way in). False
   * when it could not be sent (no window, the page still loading). Without it `follow` sends nothing.
   */
  send?(report: SinceReport): boolean;
  log?(line: string): void;
}

export interface SinceTimings {
  /** The whole report, ms. */
  ms: number;
  /** Finding transcripts, reading them, and asking the disk, ms. The disk is asked WHILE transcripts are read, so these overlap. */
  listMs: number;
  readMs: number;
  diskMs: number;
  /** The longest the thread was held between two awaits while reading, ms. */
  heldMs: number;
  transcripts: Pick<TranscriptSweep, 'found' | 'listed' | 'read' | 'reused' | 'failed' | 'late' | 'older' | 'olderUnread'> & { bytes: number; lines: number; parsed: number; malformed: number; refused: number };
  disk: { asked: number; answered: number };
}

export interface WorkbenchSince {
  /** He left the Workbench at `at` (ms since epoch; now when omitted). Never rejects. */
  left(at?: number): Promise<{ ok: boolean; error?: string }>;
  /** What changed since he left, built now. Never rejects: a report that could not be built is empty and says why. */
  report(): Promise<SinceReport>;
  /** When he last left, as the record has it; null when there is none that can be read. */
  lastLeft(): Promise<number | null>;
  /** What the last report cost. Null before the first. */
  timings(): SinceTimings | null;
  /**
   * The window's Workbench layout went on or off (`hologram:setWorkbench` answered; the window
   * closed). ON: a report is built and handed to `deps.send`, every time it is asked (a page that
   * reloaded has lost the one it had). OFF, after on: his leaving is recorded, once; an "off" that
   * follows no "on" records nothing, so the time he left is never moved by a window that was not
   * the Workbench. Resolves when that is done: to the report on the way in, to null on the way out.
   */
  follow(on: boolean): Promise<SinceReport | null>;
  /** Is he inside, as far as `follow` was told? */
  inside(): boolean;
  /** How many reports have been built since this was made: a burst of requests must cost one, not one each. */
  builds(): number;
}

/** The whole of a report: transcripts and disk together. */
export const SINCE_BUDGET_MS = 2_500;
/** After the transcripts are read, the files they name that the map does not hold are asked about: this much more, at most. */
export const SINCE_GRACE_MS = 400;
/** Asking the disk what is there when he leaves may take this long; what was not reached is not on record. */
export const SINCE_LEAVE_BUDGET_MS = 5_000;
/** The record of the last visit, in userData. */
export const SINCE_FILE = 'workbench-since.json';
/**
 * How far a file's own time may read AHEAD of this service's clock and still be "before now": the
 * kernel stamps a file with its precise clock, and `Date.now()` is a timer's, a tick behind it.
 * Measured on this machine (2026-11-30): ahead in 95 of 100 writes, by up to 1.7 ms; the coarsest
 * Windows timer tick is 15.6 ms.
 */
export const SINCE_CLOCK_LAG_MS = 50;

/** The most stats this service has open at once on the local disks, whoever asked: a report, a leaving, or both. */
export const STAT_WIDTH = 16;
/** A network share can take seconds to say no (globe-atlas-store.ts): its paths are asked last, two at a time, at a gate of their own. */
export const NETWORK_WIDTH = 2;
const PRINT = 11;

/* ────────────────────────── the record of the last visit ────────────────────────── */

interface LeaveRecord {
  v: 1;
  /** ms since epoch: when he left. */
  at: number;
  /**
   * What the disk said of the map's files just after: fingerprints of the paths that resolved, and of
   * those that did not, eleven characters each, end to end. A path in neither was not asked about.
   */
  seen?: { at: number; here: string; gone: string };
}

type LeaveRead = { kind: 'none' } | { kind: 'damaged' } | { kind: 'ok'; record: LeaveRecord };

/** A path's fingerprint in the record: 64 bits of its SHA-256. The record holds no path. */
function print(path: string): string {
  return createHash('sha256').update(path).digest('base64url').slice(0, PRINT);
}

const PRINTS = /^[A-Za-z0-9_-]*$/;

function parseLeave(text: string): LeaveRecord | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o['v'] !== 1 || typeof o['at'] !== 'number' || !Number.isFinite(o['at']) || o['at'] <= 0) return null;
  const record: LeaveRecord = { v: 1, at: o['at'] };
  const seen = o['seen'] as Record<string, unknown> | undefined;
  if (seen && typeof seen === 'object' && typeof seen['at'] === 'number' && Number.isFinite(seen['at'])
    && typeof seen['here'] === 'string' && typeof seen['gone'] === 'string'
    && seen['here'].length % PRINT === 0 && seen['gone'].length % PRINT === 0 && PRINTS.test(seen['here']) && PRINTS.test(seen['gone'])) {
    record.seen = { at: seen['at'], here: seen['here'], gone: seen['gone'] };
  }
  return record;
}

function printsOf(joined: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + PRINT <= joined.length; i += PRINT) out.add(joined.slice(i, i + PRINT));
  return out;
}

const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? '');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What the disk said of one path that is there: its stat, and (when it was asked) where it really is. */
interface Seen { st: SinceStat; real?: string }

/* ────────────────────────── the service ────────────────────────── */

export function createWorkbenchSince(deps: WorkbenchSinceDeps): WorkbenchSince {
  const fs = deps.fs ?? nodeSinceFs;
  const log = (line: string): void => { try { deps.log?.(line); } catch { /* a logger that throws is not this module's failure */ } };
  const file = join(deps.userData, SINCE_FILE);
  const cache: TranscriptCache = new Map();
  let last: SinceTimings | null = null;
  let building: Promise<SinceReport> | null = null;
  /** He left after the build in flight began: it covers a window that is no longer the one he is owed. */
  let stale = false;
  let leaving = 0;
  /** One write at a time: two would share the file written beside the record. */
  let writing: Promise<unknown> = Promise.resolve();

  /** THE GATE every stat goes through: so many at once, and no more, however many asked. */
  const gate = (width: number): (<T>(task: () => Promise<T>) => Promise<T>) => {
    let open = 0;
    const waiting: (() => void)[] = [];
    return async <T>(task: () => Promise<T>): Promise<T> => {
      if (open >= width) await new Promise<void>((resolve) => { waiting.push(resolve); });
      else open++;
      try { return await task(); } finally {
        const next = waiting.shift();
        // The slot is handed on, not given back: the count never passes the width.
        if (next) next(); else open--;
      }
    };
  };
  const localGate = gate(STAT_WIDTH);
  const networkGate = gate(NETWORK_WIDTH);

  const readLeave = async (): Promise<LeaveRead> => {
    let text: string;
    try { text = await fs.readFile(file); } catch (err) {
      return codeOf(err) === 'ENOENT' ? { kind: 'none' } : { kind: 'damaged' };
    }
    const record = parseLeave(text);
    return record ? { kind: 'ok', record } : { kind: 'damaged' };
  };

  const writeLeave = (record: LeaveRecord): Promise<void> => {
    const next = writing.then(async () => {
      await fs.mkdir(deps.userData);
      const beside = `${file}.tmp`;
      await fs.writeFile(beside, `${JSON.stringify(record)}\n`);
      await fs.rename(beside, file);
    });
    writing = next.catch(() => undefined);
    return next;
  };

  const roots = (): string[] => {
    try { return [...deps.trustedRoots()].map(normalisePath).filter(Boolean); } catch (err) {
      log(`the trusted roots could not be read: ${(err as Error).message}`);
      return [];
    }
  };

  const scratchRoots = (): string[] => {
    try { return [...(deps.scratchRoots?.() ?? [])].map(normalisePath).filter(Boolean); } catch { return []; }
  };

  /** The map's paths under a trusted root: the only ones the disk is ever asked about. */
  const knownPaths = (trusted: readonly string[], scratch: readonly string[]): string[] => {
    const out = new Set<string>();
    try {
      for (const entry of deps.known()) {
        if (!entry || typeof entry.path !== 'string') continue;
        const path = normalisePath(entry.path);
        if (path && underRoots(path, trusted) && !underRoots(path, scratch)) out.add(path);
      }
    } catch (err) {
      log(`the map's paths could not be read: ${(err as Error).message}`);
    }
    return [...out];
  };

  /**
   * One stat each, a few at a time, until the deadline. The answer for a path is its stat, null when
   * it does not resolve, and NOTHING when it could not be asked in time or the disk refused: not
   * knowing is kept apart from knowing it is gone.
   */
  const ask = async (paths: readonly string[], deadline: number, where = false): Promise<Map<string, Seen | null>> => {
    const out = new Map<string, Seen | null>();
    if (!paths.length) return out;
    let open = true;
    const run = async (list: readonly string[], width: number, through: <T>(task: () => Promise<T>) => Promise<T>): Promise<void> => {
      let next = 0;
      const worker = async (): Promise<void> => {
        while (open) {
          const i = next++;
          if (i >= list.length || deps.now() > deadline) return;
          const path = list[i]!;
          try {
            // Through the gate: this asker's own width is the most it will queue, the gate's is the most that run.
            // One turn at the gate for a path: what is there, and (for a report) where it really is.
            const seen = await through(async (): Promise<Seen> => {
              if (!open || deps.now() > deadline) throw new Error('too late');
              const st = await fs.stat(path);
              if (!where || !fs.realpath) return { st };
              return { st, real: await fs.realpath(path) };
            });
            if (open) out.set(path, seen);
          } catch (err) {
            const code = codeOf(err);
            if (open && (code === 'ENOENT' || code === 'ENOTDIR')) out.set(path, null);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(width, list.length) }, worker));
    };
    const local = paths.filter((p) => !p.startsWith('//'));
    const network = paths.filter((p) => p.startsWith('//'));
    const all = run(local, STAT_WIDTH, localGate).then(() => run(network, NETWORK_WIDTH, networkGate));
    // A stat that hangs (a share that is gone) must not hold the report: past the deadline it is let go.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const wait = Math.max(0, deadline - deps.now());
    await Promise.race([all, new Promise<void>((resolve) => { timer = setTimeout(resolve, wait + 50); })]);
    if (timer) clearTimeout(timer);
    open = false;
    return out;
  };

  const factOf = (path: string, seen: Seen | null, here: Set<string> | null, gone: Set<string> | null, window: SinceWindow): DiskFact => {
    const st = seen?.st ?? null;
    // TWO CLOCKS. A file's times are the kernel's; `now` is a timer's, which reads up to a tick behind it. So a file
    // changed a moment BEFORE this report began can carry a time a moment AFTER it, and the fold would leave it out as
    // "after the window". A time that little ahead is the moment the report began.
    const onOurClock = (ms: number): number => Math.round(ms > window.to && ms - window.to <= SINCE_CLOCK_LAG_MS ? window.to : ms);
    const fact: DiskFact = st
      ? { path, exists: true, mtime: onOurClock(st.mtimeMs), born: Math.round(st.birthtimeMs) }
      : { path, exists: false };
    // BOTH times: the modified time is what its last writer said; the change time is the file system's own (see the fold, `changedAt`).
    if (st && typeof st.ctimeMs === 'number' && Number.isFinite(st.ctimeMs) && st.ctimeMs > 0) fact.ctime = onOurClock(st.ctimeMs);
    if (st?.isDirectory()) fact.dir = true;
    // Where it really is, when that is somewhere other than it is spelled.
    if (seen && typeof seen.real === 'string' && seen.real) {
      const real = normalisePath(seen.real);
      if (real && real !== path) fact.real = real;
    }
    if (here && gone) {
      const p = print(path);
      if (here.has(p)) fact.was = 'here';
      else if (gone.has(p)) fact.was = 'gone';
    }
    // This program's own write is nobody else's: said here, where the path and its time are both in hand.
    try {
      if (deps.own && (st ? deps.own.wrote(path, changedAt(fact) ?? fact.mtime!) : deps.own.touched(path, window.from, window.to))) fact.ours = true;
    } catch (err) {
      log(`what this program wrote could not be asked: ${(err as Error)?.message ?? String(err)}`);
    }
    return fact;
  };

  const build = async (): Promise<SinceReport> => {
    const began = deps.now();
    // What it cost is measured on the machine's own clock, whatever clock the window is cut by.
    const started = performance.now();
    let diskMs = 0;
    const timed = async (paths: readonly string[], until: number): Promise<Map<string, Seen | null>> => {
      const from = performance.now();
      // For a report each path is asked where it really is, too.
      const answers = await ask(paths, until, true);
      diskMs += performance.now() - from;
      return answers;
    };
    const deadline = began + Math.max(50, deps.budgetMs ?? SINCE_BUDGET_MS);
    const notes: string[] = [];

    const leave = await readLeave();
    let leftAt: number | null = null;
    let seen: LeaveRecord['seen'];
    if (leave.kind === 'damaged') notes.push('RECORD OF THE LAST VISIT UNREADABLE: SHOWING 24 HOURS');
    else if (leave.kind === 'ok') {
      if (leave.record.at > began) notes.push('LAST VISIT DATED AFTER NOW: SHOWING 24 HOURS');
      else { leftAt = leave.record.at; seen = leave.record.seen; }
    }
    const window: SinceWindow = sinceWindow(leftAt, began);
    const here = seen ? printsOf(seen.here) : null;
    const gone = seen ? printsOf(seen.gone) : null;
    if (!window.first && !seen) notes.push('NO RECORD OF WHAT WAS HERE: MISSING FILES NOT MARKED');

    const trusted = roots();
    const scratch = scratchRoots();
    const known = knownPaths(trusted, scratch);
    // WHEN THIS MACHINE WAS LAST STARTED, if that is known: a time, in the past. Nothing running before it is running now.
    let bootedAt: number | undefined;
    try {
      const at = deps.bootedAt?.();
      if (typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= began) bootedAt = at;
    } catch { bootedAt = undefined; }
    // A session that last wrote a line a few minutes BEFORE he left was still at work for what changed just after:
    // transcripts are read from that much earlier. The fold cuts what it lists on the window itself.
    // AND THE OLDER ONES, for what they may have left running: back to the machine's last start, or all of them.
    const [sweep, onMap] = await Promise.all([
      readTranscripts({
        root: deps.projectsDir ?? claudeProjectsDir(), from: window.from - SINCE_QUIET_BEFORE_MS - SINCE_QUIET_AFTER_MS, to: window.to,
        olderFrom: bootedAt !== undefined ? bootedAt - SINCE_BOOT_SLACK_MS : 0, deadline, clock: deps.now, fs, cache
      }),
      timed(known, deadline)
    ]);

    // The files agents wrote that the map does not hold: the disk is asked about those too, so a
    // write that was never answered, a file that went and one changed again by hand can be told.
    // And each session's working folder, which is carried only as a place the disk confirms. Never one
    // outside the trusted roots, and never a credential store: the disk is not asked about either.
    const more = new Set<string>();
    for (const t of sweep.facts) {
      for (const w of t.writes) {
        const path = normalisePath(w.path);
        if (path && !onMap.has(path) && underRoots(path, trusted) && !underRoots(path, scratch)) more.add(path);
      }
      const cwd = t.cwd ? normalisePath(t.cwd) : '';
      if (cwd && !onMap.has(cwd) && underRoots(cwd, trusted) && !isCredentialPath(cwd)) more.add(cwd);
    }
    const offMap = await timed([...more], Math.max(deadline, deps.now() + SINCE_GRACE_MS));

    const disk: DiskFact[] = [];
    for (const [path, st] of onMap) disk.push(factOf(path, st, here, gone, window));
    for (const [path, st] of offMap) disk.push(factOf(path, st, here, gone, window));
    const asked = new Set([...known, ...more]).size;
    const answered = disk.length;

    if (sweep.root === 'absent') notes.push('NO CLAUDE CODE TRANSCRIPTS HERE');
    else if (sweep.root === 'unreadable') notes.push('TRANSCRIPTS UNREADABLE');
    if (sweep.unreadable) notes.push(`${plural(sweep.unreadable, 'TRANSCRIPT FOLDER', 'TRANSCRIPT FOLDERS')} UNREADABLE`);
    if (sweep.failed) notes.push(`${plural(sweep.failed, 'TRANSCRIPT', 'TRANSCRIPTS')} UNREADABLE`);
    if (sweep.late) notes.push(`${plural(sweep.late, 'TRANSCRIPT', 'TRANSCRIPTS')} NOT READ IN TIME`);
    // Older than the window, and not read to their end (not reached in time, or would not open): one may hold a command still running.
    if (sweep.olderUnread) notes.push(`${plural(sweep.olderUnread, 'OLDER TRANSCRIPT', 'OLDER TRANSCRIPTS')} NOT READ`);
    const lines = sweep.stats.malformed + sweep.stats.oversized + sweep.stats.untimed;
    if (lines) notes.push(`${plural(lines, 'TRANSCRIPT LINE', 'TRANSCRIPT LINES')} UNREADABLE`);
    if (answered < asked) notes.push(`${plural(asked - answered, 'FILE', 'FILES')} NOT LOOKED AT IN TIME`);

    // HOW MUCH OF AGENTS' SESSIONS WAS SEEN. Every folder listed, and which transcripts were not read to their end
    // (the window's own, and the older ones that could hold a command still running): where that is not everything,
    // the fold calls no change his. No transcripts folder at all is whole: nothing ran here.
    const sight = { whole: sweep.root !== 'unreadable' && sweep.unreadable === 0, unread: sweep.unread, older: sweep.olderUnread };
    let ownKnownFrom: number | undefined;
    try { ownKnownFrom = deps.own?.knownFrom(); } catch { ownKnownFrom = undefined; }
    let witnessed: readonly TranscriptSpan[] = [];
    try { witnessed = deps.witnessed?.() ?? []; } catch { witnessed = []; }
    const report = buildSince({
      window, transcripts: sweep.facts, disk, roots: trusted, scratch, hint: deps.session, notes, sight, witnessed,
      ...(typeof ownKnownFrom === 'number' && Number.isFinite(ownKnownFrom) ? { ownKnownFrom } : {}),
      ...(bootedAt !== undefined ? { bootedAt } : {})
    });
    last = {
      ms: Math.round(performance.now() - started),
      listMs: Math.round(sweep.listMs),
      readMs: Math.round(sweep.readMs),
      diskMs: Math.round(diskMs),
      heldMs: Math.round(sweep.stats.heldMs * 10) / 10,
      transcripts: {
        found: sweep.found, listed: sweep.listed, read: sweep.read, reused: sweep.reused, failed: sweep.failed, late: sweep.late,
        older: sweep.older, olderUnread: sweep.olderUnread,
        bytes: sweep.stats.bytes, lines: sweep.stats.lines, parsed: sweep.stats.parsed, malformed: sweep.stats.malformed, refused: sweep.stats.refused
      },
      disk: { asked, answered }
    };
    return report;
  };

  /** How many reports have been built, for a test that a burst costs one. */
  let builds = 0;
  const report = (): Promise<SinceReport> => {
    if (building) return building;
    builds++;
    const run = build().catch((err: unknown) => {
      log(`the report could not be built: ${(err as Error)?.message ?? String(err)}`);
      // Whatever broke, this must not: even the clock is asked with care.
      let at: number;
      try { at = deps.now(); } catch { at = Date.now(); }
      return emptySince(sinceWindow(null, Number.isFinite(at) ? at : Date.now()), 'WHAT CHANGED COULD NOT BE READ');
    }).finally(() => { if (building === run) building = null; });
    building = run;
    return run;
  };

  /**
   * ONE LEAVING AT A TIME, AND THE LATEST IS THE RECORD. A leaving that arrives while another is being
   * recorded waits its turn; of several that wait, only the newest is written (the ones between were
   * never the last time he left). Each caller is answered with what became of the leaving that covered his.
   */
  let wanted: { when: number; answers: ((result: { ok: boolean; error?: string }) => void)[] } | null = null;
  let recording = false;

  const record = async (when: number): Promise<{ ok: boolean; error?: string }> => {
    const turn = ++leaving;
    try {
      // The time first, alone: if the app goes down a moment later, when he left is already on disk.
      await writeLeave({ v: 1, at: when });
    } catch (err) {
      const error = (err as Error)?.message ?? String(err);
      log(`the record of this visit could not be written: ${error}`);
      return { ok: false, error };
    }
    // A newer leaving is already waiting: it asks the disk itself, and this one's answer would be thrown away.
    if (wanted) return { ok: true };
    try {
      const paths = knownPaths(roots(), scratchRoots());
      const answers = await ask(paths, deps.now() + SINCE_LEAVE_BUDGET_MS);
      // He came back and left again while the disk was being asked: the newer leaving writes its own.
      if (turn !== leaving || wanted) return { ok: true };
      let here = '', gone = '';
      for (const path of paths) {
        const st = answers.get(path);
        if (st === undefined) continue;
        if (st) here += print(path); else gone += print(path);
      }
      await writeLeave({ v: 1, at: when, seen: { at: deps.now(), here, gone } });
    } catch (err) {
      // When he left is on record; what was here is not. The next report says so.
      log(`what was here when he left could not be recorded: ${(err as Error)?.message ?? String(err)}`);
    }
    return { ok: true };
  };

  const drain = async (): Promise<void> => {
    if (recording) return;
    recording = true;
    try {
      while (wanted) {
        const { when, answers } = wanted;
        wanted = null;
        let result: { ok: boolean; error?: string };
        try { result = await record(when); } catch (err) { result = { ok: false, error: (err as Error)?.message ?? String(err) }; }
        for (const answer of answers) answer(result);
      }
    } finally {
      recording = false;
    }
  };

  const left = (at?: number): Promise<{ ok: boolean; error?: string }> => {
    let when: number;
    try {
      const now = deps.now();
      when = typeof at === 'number' && Number.isFinite(at) && at > 0 ? Math.min(at, now) : now;
      if (!Number.isFinite(when) || when <= 0) throw new Error('the clock gave no time');
    } catch (err) {
      const error = (err as Error)?.message ?? String(err);
      log(`the record of this visit could not be written: ${error}`);
      return Promise.resolve({ ok: false, error });
    }
    // A report being built now was begun before this leaving: whoever comes in next is owed a newer one.
    stale = true;
    return new Promise((resolve) => {
      // The newest leaving replaces one that has not been written yet, and answers for it too.
      wanted = { when, answers: [...(wanted?.answers ?? []), resolve] };
      void drain();
    });
  };

  const lastLeft = async (): Promise<number | null> => {
    const leave = await readLeave();
    return leave.kind === 'ok' ? leave.record.at : null;
  };

  let inside = false;
  /**
   * THE REPORT FOR SOMEONE COMING IN, with requests coalesced: the one being built, when nothing has
   * changed since it began; else ONE more, begun when that one ends and shared by everyone who asked
   * meanwhile. So a burst of requests costs the build in flight and at most one after it.
   */
  let next: Promise<SinceReport> | null = null;
  const fresh = (): Promise<SinceReport> => {
    if (!building) { stale = false; return report(); }
    if (!stale) return building;
    if (!next) {
      const flight = building;
      // THE LATEST REQUEST WINS WHEN THE BUILD IN FLIGHT ENDS: one more is built only if he is inside then. If he has
      // gone again, nobody is there to be told, and the one that was in flight is all a burst of requests costs.
      const after = flight.then((stood) => { next = null; if (!inside) return stood; stale = false; return report(); });
      next = after;
    }
    return next;
  };
  /** The report last handed to the window: one build is sent once, however many asked for it. */
  let sent: SinceReport | null = null;
  /** The build the latest request to come in is waiting on: only its report goes to the window. */
  let newest: Promise<SinceReport> | null = null;

  const follow = async (on: boolean): Promise<SinceReport | null> => {
    if (!on) {
      if (!inside) return null;
      inside = false;
      await left();
      return null;
    }
    inside = true;
    // A page that asks again after a report was built is given a new one (it may have reloaded and lost it):
    // `fresh` only shares a build that is still in flight.
    const mine = fresh();
    newest = mine;
    const built = await mine;
    // He may have gone again while it was being built: what changed is for someone who is there. And a report that
    // was overtaken (he left and came back while it was built: a newer one is on its way) is not the one to show.
    if (!inside || mine !== newest || built === sent) return built;
    sent = built;
    try {
      if (deps.send && !deps.send(built)) log('the report could not be sent: the window was not ready');
    } catch (err) {
      log(`the report could not be sent: ${(err as Error)?.message ?? String(err)}`);
    }
    return built;
  };

  return { left, report, lastLeft, timings: () => last, follow, inside: () => inside, builds: () => builds };
}

/* What index.ts and ipc.ts call. One for the app, made by index.ts once the windows exist. */

let since: WorkbenchSince | null = null;

export function initWorkbenchSince(deps: WorkbenchSinceDeps): WorkbenchSince {
  // The app's own knows when this machine was last started, by the operating system's own count of how long it has
  // been up. (Windows' "fast startup" does not reset that count, so it can only read EARLIER than the truth: more is read, never less.)
  since = createWorkbenchSince({ bootedAt: () => Date.now() - uptime() * 1000, ...deps });
  return since;
}

/** The one made by `initWorkbenchSince`, or null before it. */
export function workbenchSince(): WorkbenchSince | null {
  return since;
}

/** `hologram:setWorkbench` answered, or the JARVIS window closed: the report follows the layout, as the map does. */
export function workbenchSinceFollow(on: boolean): void {
  void since?.follow(on === true);
}
