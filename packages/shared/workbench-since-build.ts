/**
 * "Since you left": the fold. From what sessions' own transcripts say they wrote, what the disk says
 * of the files on the map, and the window he was away, to the ONE report the JARVIS window draws
 * (the contract: workbench-since.ts). Main gathers the facts (src/main/services/transcript-reader.ts
 * and workbench-since.ts); every rule about what they MEAN is here, pure, so the tests can hold it.
 *
 * What a fact is, and is not:
 *
 *   a write        a Write, Edit, MultiEdit or NotebookEdit call a session's transcript shows, with
 *                  the time the tool ANSWERED (`doneAt`). A call that answered with an error wrote
 *                  nothing and never gets here. A call that has not been answered yet counts only
 *                  when the disk shows the file changed after it was made.
 *   a command      the span a shell command ran for: two times, never the command.
 *   a disk fact    one path on the map: does it resolve, when it last changed, where it really is,
 *                  and what the record taken when he left says of it (`was`).
 *
 * WHEN A FILE CHANGED is the LATER of its modified time and its change time (`changedAt`; restated
 * 2026-11-30 after a second review). The modified time alone is whatever its last writer says it is:
 * `touch -d`, `(Get-Item f).LastWriteTime = ...` and `utimes` set it to anything, so one shell command
 * that edited a file and set its time three hours back was listed as `you`, dated into the quiet
 * middle of his absence. The CHANGE time is the file system's own: on NTFS a write, a rename, an
 * attribute change and `utimes` itself all move it to now, a read does not, and none of those calls
 * can set it (proven on this disk by test/review4-claims.test.ts). So a change is dated no earlier
 * than the disk last saw the file touched. It errs toward `command`, and toward listing: a rename or
 * an attribute change is a change on disk too. Where a disk keeps no change time, the modified time
 * is all there is. NOT COVERED: a program that sets the change time itself (the native
 * `SetFileInformationByHandle` call takes one; no shell command does) can still backdate both.
 *
 * WHO (restated 2026-11-30, after a review: `you` had been given to a change by a background shell
 * command, by a tool no rule here reads, by a session whose transcript was not read in time, and by
 * this program itself). Who made a change on disk cannot be known from outside. So the claim is made
 * as small as what was seen (the contract, workbench-since.ts, has the words):
 *
 *   'agent'    a write found in a transcript.
 *   'you'      a change the disk shows, with ALL of this: not in a generated folder; not SkynetOS's
 *              own write (`DiskFact.ours`), at a time from which it is known what SkynetOS wrote
 *              (`ownKnownFrom`); NO session anywhere active from `SINCE_QUIET_BEFORE_MS` before it
 *              to `SINCE_QUIET_AFTER_MS` after it; that minute after it has passed; no command sent
 *              to the background could still have been running; and every transcript that could
 *              hold activity in that stretch, OR A COMMAND STILL RUNNING FROM BEFORE IT, was read
 *              to its end (`sight`: the window's own transcripts, and the older ones too).
 *   'command'  a change the disk shows while SOME session, anywhere, was active in that stretch.
 *              Listed with a few of those sessions, and under nobody's name.
 *   no claim   everything else: left off the list, counted, and the note says PARTIAL and why.
 *
 * ACTIVE is any line of a session's transcript (its own or a subagent's), the span of a shell command
 * or of a write, and the stretch a background command is known to have run (`TranscriptFacts.active`,
 * and whatever else the facts date). MAYBE (`TranscriptFacts.maybe`) is where a transcript cannot say:
 * a command sent to the background whose end is not on record, a tool of an outside server that
 * never answered. Ten minutes is Claude Code's own longest shell timeout: a command that changes a
 * file does so within ten minutes of the line that called it.
 *
 * A BACKGROUND COMMAND'S LIFE IS NEVER BOUNDED BY A GUESS. It ends at Claude Code's own notice of its
 * end, at the session stopping it by its id, or (2026-11-30) AT THE MACHINE'S LAST START when that is
 * known (`bootedAt`): no process outlives the machine it ran on, which is a fact and not an estimate.
 * Otherwise it may be running now, however long ago it was sent. That is why transcripts older than
 * the window are read too (main reads back to the machine's last start, or everything when that is not
 * known): a watcher started five hours ago by a session that has said nothing since was found by a
 * review to have its changes listed as `you`, because its transcript was last written before he left.
 *
 * WHAT IS STILL NOT SEEN, and is said in the contract's own words: a process an agent started and left
 * running WITHOUT telling Claude Code it was a background task (`start /b`, `Start-Process`, `nohup`).
 * Its transcript shows an ordinary command that answered; what it writes afterwards cannot be told
 * from outside it, and reads `you` when nobody else was at work.
 *
 * Kept out whatever else is true: generated folders (what globe-atlas.ts `moonOf` calls build output,
 * and `.git`), and a folder's own modified time, which says only that something inside it came or went.
 *
 * A PLACE IS A PATH THE DISK CONFIRMS. A path is listed only when it lies under a trusted root, is
 * not a credential (`isCredentialPath`), and the disk was asked about it and it is there now, or is
 * gone and the record taken when he left has it. Anything else an agent's tool call named is counted
 * in the note and never shown. And it is judged, and LISTED, by where it really is (`DiskFact.real`):
 * a write through a short name or a junction is a write to the file it leads to, which must itself be
 * under a trusted root and no credential; two spellings of one file are one row. A session row's
 * working folder is a place by the same test, or it is not carried.
 *
 * CREATED and MISSING are claims about the moment he left, so they need evidence from that moment.
 * `missing`: the record taken when he left has the path as present, and it does not resolve now.
 * `created`: Claude Code's own answer to the first write in the window said it created the file, and
 * neither that record nor the file's birth time says it was there before; or the record has the path
 * as absent and it resolves now. Without the record neither is claimed: absent means not known.
 *
 * Nothing here reads a disk or names a clock. No string in the report is content: a path, a session
 * id, a label and a node id handed in by main, and a note made of counts and fixed words.
 */
import { isCredentialPath, moonOf } from './globe-atlas.js';
import { normalisePath } from './usage.js';
import {
  SINCE_FIRST_WINDOW_MS, SINCE_MAX_FILES, SINCE_MAX_SESSIONS, SINCE_MAX_WINDOW_MS, SINCE_VERSION,
  type SinceFile, type SinceReport, type SinceSession, type SinceSessionState, type SinceWho
} from './workbench-since.js';

/** Two clocks write these times (a transcript line, a file's modified time): this much apart is the same moment. */
export const SINCE_SLACK_MS = 2_000;
/** A session whose model was last heard from within this long, with its turn open, is running. Longer, and it is not known. */
export const SINCE_RUNNING_MS = 120_000;
/**
 * A command that had not answered when its transcript was read is taken to have run for at most this
 * long: Claude Code's own longest shell timeout. Past that it is not running: it is dead, or it is a
 * prompt nobody has answered, and it changes nothing on disk either way.
 */
export const SINCE_COMMAND_OPEN_MS = 10 * 60_000;
/**
 * QUIET. A change is called his only when no session anywhere showed activity from this long before
 * it (as long as one shell command may run: what a command changes, it changes within ten minutes of
 * the line that called it) to this long after it (two clocks, and a line that is written late).
 */
export const SINCE_QUIET_BEFORE_MS = 10 * 60_000;
export const SINCE_QUIET_AFTER_MS = 60_000;
/**
 * The machine's last start is read off two clocks (now, and how long it has been up): a command sent
 * to the background this close before it is not taken to have ended with it.
 */
export const SINCE_BOOT_SLACK_MS = 2 * 60_000;
/** A 'command' row names at most this many of the sessions that were active: it says one was, not which hand it was. */
export const SINCE_ACTIVE_SESSIONS_MAX = 8;
/** The longest note. The window shows one line and keeps 160 characters of it (workbench-since-view.ts). */
export const SINCE_NOTE_MAX = 160;
/** A label is a name, not a text: one line, at most this long. */
export const SINCE_LABEL_MAX = 64;
/** The longest path or id a report carries (Windows' own long-path limit, as workbench-slots.ts). */
const PATH_MAX = 32_767;

/* ────────────────────────── the facts ────────────────────────── */

/** One write or edit a session made. No content, no diff: where, and when. */
export interface TranscriptWrite {
  /** Normalised absolute path (`normalisePath`). */
  path: string;
  /** ms since epoch: when the session made the call. */
  at: number;
  /** When the tool answered without an error. Absent: not answered when the transcript was read. */
  doneAt?: number;
  /** Claude Code's own answer said this write created the file. */
  created?: boolean;
}

/** A shell command ran from `from` to `to`. `to` absent: not answered when the transcript was read (see `SINCE_COMMAND_OPEN_MS`). */
export interface TranscriptSpan { from: number; to?: number }

/**
 * Where a transcript stood at its last line: nothing read; the model owes the next line; a tool was
 * called and has not answered (it may be working, it may be waiting for a yes: not knowable from
 * here); the turn ended; it ended in an error.
 */
export type TranscriptTail = 'none' | 'model' | 'tool' | 'closed' | 'failed';

/** Everything taken from one transcript file. A session with subagents has several: one each. */
export interface TranscriptFacts {
  /** The session the work belongs to: a subagent's is its parent's. */
  session: string;
  subagent: boolean;
  /** Normalised working folder, as the transcript's own lines give it. */
  cwd?: string;
  writes: TranscriptWrite[];
  commands: TranscriptSpan[];
  /** ms since epoch of each turn it completed. */
  turnEnds: number[];
  /** The newest thing it did (a line of its own, a tool's answer). 0 when nothing. */
  lastAt: number;
  tail: TranscriptTail;
  tailAt: number;
  /** Not read to its end (the time budget ran out): where it stands is then not known. */
  partial?: boolean;
  /**
   * Every stretch in which this transcript SHOWS its session at work: the time of each of its lines,
   * and from a tool's call to its answer; stretches no more than eleven minutes apart may be given as
   * one (nothing asked of them can tell the difference). `to` absent: a moment. Absent altogether:
   * only what the other fields date is known.
   */
  active?: TranscriptSpan[];
  /**
   * Stretches in which it MAY have been at work and its transcript cannot say: a shell command sent
   * to the background whose end is not on record (it runs on unseen for as long as its session
   * lives), a tool of an outside server that had not answered after ten minutes. `to` absent: to now.
   * A change in one is never called his.
   */
  maybe?: TranscriptSpan[];
}

/** What the disk says of one path, and what was recorded of it when he left. */
export interface DiskFact {
  /** Normalised absolute path. */
  path: string;
  exists: boolean;
  dir?: boolean;
  /** ms since epoch: last modified, and created. The modified time is whatever its last writer SAID: never read alone (`changedAt`). */
  mtime?: number;
  born?: number;
  /**
   * ms since epoch: the file system's own CHANGE time (a write, a rename, an attribute change and
   * `utimes` itself all move it to now; nothing a shell can run sets it). Absent where the disk keeps
   * none: then the modified time is all there is.
   */
  ctime?: number;
  /**
   * Where the path REALLY is, normalised, when the disk was asked and it is somewhere other than it is
   * spelled (a short name, a junction, a link). Absent: it is where it is spelled.
   */
  real?: string;
  /** The record taken when he left: it resolved then ('here'), or it did not ('gone'). Absent: not on record. */
  was?: 'here' | 'gone';
  /**
   * SkynetOS itself wrote this path at about its modified time (or, for one that is gone, moved or
   * removed it in the window), or it lies in one of the program's own stores (services/own-writes.ts).
   * Never his, never an agent's: left off the list and counted.
   */
  ours?: boolean;
}

/**
 * How much of agents' sessions could be SEEN when the facts were gathered. A change is called his
 * only where sight was whole; where it was not, nothing is claimed.
 */
export interface SinceSight {
  /** Every folder that holds transcripts could be listed. False: sessions may exist that nobody saw, at any time. */
  whole: boolean;
  /**
   * For each transcript that was NOT read to its end (the time ran out, it would not open): when it
   * was last written, ms since epoch. What its session did up to then is not known.
   */
  unread: readonly number[];
  /**
   * How many transcripts last written BEFORE the window could not be read to their end. Any one of
   * them may hold a command sent to the background that is running still, so while there is one, no
   * change at all is called his. Absent: none.
   */
  older?: number;
}

/** What main knows of a session that its transcript cannot say. Every field is optional and none is invented. */
export interface SinceHint {
  label?: string;
  node?: string;
  /** Only when something better than a transcript knows it (a hook, a process that exited). */
  state?: SinceSessionState;
}

export interface SinceWindow {
  from: number;
  to: number;
  /** No earlier visit on record. */
  first: boolean;
  /** He was away longer than `SINCE_MAX_WINDOW_MS`: the window was cut there. */
  cut: boolean;
}

export interface SinceBuildInput {
  window: SinceWindow;
  transcripts: readonly TranscriptFacts[];
  disk: readonly DiskFact[];
  /** The trusted roots, normalised. A path under none of them is dropped, and counted in the note. */
  roots: readonly string[];
  /**
   * Folders main calls scratch (the system's temporary folder), when it calls any so. What agents
   * write there is working paper, and on this machine it is half of everything they write: left out
   * of the list, and counted in the note. None by default: nothing is left out unasked.
   */
  scratch?: readonly string[];
  hint?: (session: string) => SinceHint | undefined;
  /** What main could not read, already in words: they lead the note. */
  notes?: readonly string[];
  /** How much of agents' sessions could be seen. ABSENT: not known, and then no change is called his. */
  sight?: SinceSight;
  /**
   * ms since epoch: from when it is KNOWN what SkynetOS itself wrote (the record in
   * services/own-writes.ts reaches back this far). A change before it may be the program's own, so it
   * is not called his. ABSENT: not known at all, and then no change is called his.
   */
  ownKnownFrom?: number;
  /**
   * Stretches in which main itself WITNESSED an agent at work, by a route a transcript read would miss
   * or be late for (a hook, the live feed). No session is named for them: a change near one is
   * 'command' with whoever else was seen, and never his.
   */
  witnessed?: readonly TranscriptSpan[];
  /**
   * ms since epoch: when THIS MACHINE was last started, when main knows it. Nothing that was running
   * before it is running now, so a command sent to the background before it (by more than
   * `SINCE_BOOT_SLACK_MS`) ended there at the latest. ABSENT, not a time, or after the window's end:
   * not known, and then such a command may be running still.
   */
  bootedAt?: number;
}

/* ────────────────────────── the window ────────────────────────── */

/**
 * The window a report covers. `leftAt` is when he last left (ms since epoch), or null when there is
 * no record that can be read. A time after `now` is no record at all.
 */
export function sinceWindow(leftAt: number | null, now: number): SinceWindow {
  if (leftAt === null || !Number.isFinite(leftAt) || leftAt <= 0 || leftAt > now) {
    return { from: now - SINCE_FIRST_WINDOW_MS, to: now, first: true, cut: false };
  }
  if (now - leftAt > SINCE_MAX_WINDOW_MS) return { from: now - SINCE_MAX_WINDOW_MS, to: now, first: false, cut: true };
  return { from: leftAt, to: now, first: false, cut: false };
}

/* ────────────────────────── the guards ────────────────────────── */

/** Under one of the roots (or a root itself). Both sides normalised: the test `underTrustedRoot` makes in main. */
export function underRoots(path: string, roots: readonly string[]): boolean {
  for (const root of roots) if (root && (path === root || path.startsWith(`${root}/`))) return true;
  return false;
}

/**
 * A generated folder: what globe-atlas.ts already calls build output (`moonOf` answers 'build' for a
 * `node_modules`, `dist`, `out`, `build`, `release`, a cache …), and a repository's own `.git`. A
 * change there is a tool's, whoever started it, so it is never laid at his door.
 */
export function isGenerated(path: string): boolean {
  const p = normalisePath(path);
  return moonOf(p) === 'build' || /(^|\/)\.git(\/|$)/.test(p);
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const STATES: readonly SinceSessionState[] = ['running', 'waiting', 'finished', 'failed', 'unknown'];

/**
 * WHEN THE DISK SAYS A PATH LAST CHANGED: the later of its modified time and its change time (see the
 * header). Undefined when the disk gave no modified time at all.
 */
export function changedAt(fact: Pick<DiskFact, 'mtime' | 'ctime'>): number | undefined {
  if (!finite(fact.mtime)) return undefined;
  return finite(fact.ctime) && fact.ctime > fact.mtime ? fact.ctime : fact.mtime;
}

/** Where a path that is there really is: its `real`, or itself. */
function placeOf(path: string, fact: DiskFact): string {
  if (!fact.exists || typeof fact.real !== 'string' || !fact.real) return path;
  return normalisePath(fact.real) || path;
}

/** A name as it may be shown: one line, trimmed, capped. Empty is no name. */
function nameOf(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const line = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, max) : undefined;
}

/* ────────────────────────── who was at work, and when ────────────────────────── */

interface Stretches { starts: number[]; ends: number[] }

/** Sorted, and joined where they touch or overlap: "is any of them in this stretch" is then one search. */
function joined(raw: [number, number][]): Stretches {
  raw.sort((x, y) => x[0] - y[0]);
  const out: Stretches = { starts: [], ends: [] };
  for (const [from, to] of raw) {
    const last = out.ends.length - 1;
    if (last >= 0 && from <= out.ends[last]!) { if (to > out.ends[last]!) out.ends[last] = to; } else { out.starts.push(from); out.ends.push(to); }
  }
  return out;
}

/** Does any stretch touch [lo, hi]? */
function touches(s: Stretches, lo: number, hi: number): boolean {
  // The last stretch that starts at or before `hi`.
  let a = 0, z = s.starts.length - 1, found = -1;
  while (a <= z) {
    const mid = (a + z) >> 1;
    if (s.starts[mid]! <= hi) { found = mid; a = mid + 1; } else z = mid - 1;
  }
  return found >= 0 && s.ends[found]! >= lo;
}

interface ActivityBook { session: string; cwds: string[]; at: Stretches }

/**
 * Everything the facts DATE, by session (its own transcript's and its subagents'): each line and tool
 * span the reader saw (`active`), each shell command, each write from its call to its answer, each
 * turn's end, and the last thing heard. And, apart, every stretch where a transcript cannot say (`maybe`).
 */
function activityOf(transcripts: readonly TranscriptFacts[], to: number, bootedAt: number | null): { books: ActivityBook[]; maybe: Stretches } {
  const raw = new Map<string, { cwds: string[]; spans: [number, number][] }>();
  const unsure: [number, number][] = [];
  for (const t of transcripts) {
    if (!t || typeof t.session !== 'string' || !t.session) continue;
    let book = raw.get(t.session);
    if (!book) { book = { cwds: [], spans: [] }; raw.set(t.session, book); }
    if (t.cwd && !book.cwds.includes(t.cwd)) book.cwds.push(t.cwd);
    const spans = book.spans;
    const add = (from: unknown, end: unknown): void => {
      if (!finite(from) || from <= 0) return;
      spans.push([from, finite(end) && end >= from ? end : from]);
    };
    for (const s of t.active ?? []) if (s) add(s.from, s.to);
    // A command nobody answered ran for at most Claude Code's own longest timeout, and never past now.
    for (const s of t.commands ?? []) if (s && finite(s.from)) { const end = finite(s.to) ? s.to : Math.min(to, s.from + SINCE_COMMAND_OPEN_MS); if (end >= s.from) add(s.from, end); }
    for (const w of t.writes ?? []) if (w) add(w.at, w.doneAt);
    for (const at of t.turnEnds ?? []) add(at, at);
    add(t.lastAt, t.lastAt);
    add(t.tailAt, t.tailAt);
    for (const s of t.maybe ?? []) {
      if (!s || !finite(s.from)) continue;
      // With no end on record it may be running now. Unless the machine itself was started after it was sent: then it ended there, at the latest.
      const open = bootedAt !== null && s.from < bootedAt - SINCE_BOOT_SLACK_MS ? bootedAt : Infinity;
      unsure.push([s.from, finite(s.to) && s.to >= s.from ? s.to : open]);
    }
  }
  const books: ActivityBook[] = [];
  for (const [session, book] of raw) if (book.spans.length) books.push({ session, cwds: book.cwds, at: joined(book.spans) });
  books.sort((x, y) => (x.session < y.session ? -1 : x.session > y.session ? 1 : 0));
  return { books, maybe: joined(unsure) };
}

/** Why a change cannot be called anybody's, in the note's own words. The order they are said in. */
const WHY_NOT = ['TRANSCRIPTS UNREAD', 'OLDER TRANSCRIPTS UNREAD', 'A BACKGROUND COMMAND', 'TOO NEW', 'BEFORE THIS RUN', 'GONE'] as const;
type WhyNot = (typeof WHY_NOT)[number];

type Standing = { kind: 'active'; sessions: string[] } | { kind: 'quiet' } | { kind: 'unknown'; why: WhyNot };

/* ────────────────────────── the fold ────────────────────────── */

interface FileAcc {
  /** The PLACE: where the file really is. */
  path: string;
  /** What the disk said of it (of the first spelling of it that was asked about). */
  disk: DiskFact;
  edits: number;
  /** The newest agent write. */
  lastAt: number;
  /** Session to its newest write of this file. */
  sessions: Map<string, number>;
  /** The earliest write in the window, and whether Claude Code said it created the file. */
  firstAt: number;
  firstCreated: boolean;
}

interface SessionAcc {
  id: string;
  main: TranscriptFacts | null;
  subs: TranscriptFacts[];
  files: Set<string>;
  lastAt: number;
}

/**
 * Where a session stands. A hint from main wins: it comes from something that knows (a hook, an
 * exit code). Otherwise only what its transcript can honestly say:
 *
 *   failed     its own transcript ends in an error from the service;
 *   running    the model owes the next line (a prompt or a tool's answer is in), heard from within
 *              `SINCE_RUNNING_MS`; or a subagent of it is in that state and spoke after it did;
 *   finished   its last turn ended. Not a claim that the process has exited;
 *   unknown    everything else. In particular a tool that was called and has not answered: it may
 *              be running for an hour, or it may be a permission prompt nobody has seen. 'waiting'
 *              is never guessed from a transcript.
 */
function stateOf(acc: SessionAcc, to: number, hinted: SinceSessionState | undefined): SinceSessionState {
  if (hinted) return hinted;
  const main = acc.main && !acc.main.partial ? acc.main : null;
  if (main && main.tail === 'failed') return 'failed';
  const fresh = (t: TranscriptFacts): boolean => t.tail === 'model' && t.tailAt <= to && to - t.tailAt <= SINCE_RUNNING_MS;
  if (main && fresh(main)) return 'running';
  for (const sub of acc.subs) if (!sub.partial && fresh(sub) && sub.tailAt > (acc.main?.tailAt ?? 0)) return 'running';
  if (main && main.tail === 'closed') return 'finished';
  return 'unknown';
}

/** The report for a window, from the facts. See the header for every rule. */
export function buildSince(input: SinceBuildInput): SinceReport {
  const { from, to } = input.window;
  const roots = input.roots.map(normalisePath).filter(Boolean);
  const trusted = (path: string): boolean => path.length <= PATH_MAX && underRoots(path, roots);
  const scratchRoots = (input.scratch ?? []).map(normalisePath).filter(Boolean);
  const scratch = new Set<string>();
  /** Paths that are credentials by what they are: counted, never named. */
  const secret = new Set<string>();

  const disk = new Map<string, DiskFact>();
  for (const d of input.disk) {
    if (!d || typeof d.path !== 'string') continue;
    const path = normalisePath(d.path);
    if (!path || !trusted(path)) continue;
    disk.set(path, d);
  }

  /* ── who was at work, and how much of it could be seen ── */
  // When the machine was last started, if main knows: a time, in the past, and not after this report.
  const bootedAt = finite(input.bootedAt) && input.bootedAt > 0 && input.bootedAt <= to ? input.bootedAt : null;
  const { books, maybe } = activityOf(input.transcripts, to, bootedAt);
  const sight = input.sight;
  let blindUntil = sight ? -Infinity : Infinity;
  if (sight) for (const at of sight.unread) if (finite(at) && at > blindUntil) blindUntil = at;
  /** Older transcripts nobody read: any one may hold a command that is running still. */
  const olderUnread = sight && finite(sight.older) && sight.older > 0 ? sight.older : 0;
  const ownKnownFrom = finite(input.ownKnownFrom) ? input.ownKnownFrom : Infinity;
  const witnessedRaw: [number, number][] = [];
  for (const s of input.witnessed ?? []) if (s && finite(s.from) && s.from > 0) witnessedRaw.push([s.from, finite(s.to) && s.to >= s.from ? s.to : s.from]);
  const witnessed = joined(witnessedRaw);
  /**
   * Where a change stands that the disk dates somewhere in [t0, t1] (one moment for a file that is
   * there; the whole of his absence for one that went, because when it went is not known).
   */
  const standing = (path: string, t0: number, t1: number): Standing => {
    const lo = t0 - SINCE_QUIET_BEFORE_MS, hi = t1 + SINCE_QUIET_AFTER_MS;
    const near: string[] = [], far: string[] = [];
    for (const book of books) {
      if (!touches(book.at, lo, hi)) continue;
      (book.cwds.some((cwd) => path === cwd || path.startsWith(`${cwd}/`)) ? near : far).push(book.session);
    }
    // Some session was at work: that much is seen, whatever else was not.
    if (near.length + far.length || touches(witnessed, lo, hi)) return { kind: 'active', sessions: [...near, ...far].slice(0, SINCE_ACTIVE_SESSIONS_MAX) };
    // Nobody was SEEN at work. That is only "nobody was" where everything could be seen.
    if (!sight || sight.whole !== true || blindUntil >= lo) return { kind: 'unknown', why: 'TRANSCRIPTS UNREAD' };
    // An older transcript nobody read may hold a command sent to the background long ago and running still.
    if (olderUnread > 0) return { kind: 'unknown', why: 'OLDER TRANSCRIPTS UNREAD' };
    if (touches(maybe, lo, hi)) return { kind: 'unknown', why: 'A BACKGROUND COMMAND' };
    if (t1 > t0) return { kind: 'unknown', why: 'GONE' };
    // Its minute has not passed: a line that explains it may not be written yet.
    if (hi > to) return { kind: 'unknown', why: 'TOO NEW' };
    if (!(ownKnownFrom <= t0)) return { kind: 'unknown', why: 'BEFORE THIS RUN' };
    return { kind: 'quiet' };
  };
  const unsaid = new Map<WhyNot, number>();
  let ownWrites = 0;
  /** A change the disk dates, when it is not after the window; undefined when it is (a clock that jumped, or a change made after this report was begun). */
  const inWindow = (changed: number | undefined): number | undefined => (changed === undefined || changed > to ? undefined : changed);

  /* ── what agents wrote ── */
  const files = new Map<string, FileAcc>();
  const sessions = new Map<string, SessionAcc>();
  const outside = new Set<string>();
  const unconfirmed = new Set<string>();
  for (const t of input.transcripts) {
    if (!t || typeof t.session !== 'string' || !t.session || t.session.length > PATH_MAX) continue;
    let acc = sessions.get(t.session);
    if (!acc) { acc = { id: t.session, main: null, subs: [], files: new Set(), lastAt: 0 }; sessions.set(t.session, acc); }
    if (t.subagent) acc.subs.push(t);
    else if (!acc.main || t.lastAt > acc.main.lastAt) acc.main = t;
    if (finite(t.lastAt) && t.lastAt > acc.lastAt) acc.lastAt = Math.min(t.lastAt, to);

    for (const w of t.writes) {
      if (!w || typeof w.path !== 'string' || !finite(w.at)) continue;
      const path = normalisePath(w.path);
      if (!path) continue;
      let when: number;
      if (finite(w.doneAt)) when = w.doneAt;
      else {
        // Not answered: the call alone changed nothing. Only the disk can say that it landed.
        const asked = disk.get(path);
        const landed = asked && asked.exists ? inWindow(changedAt(asked)) : undefined;
        if (landed === undefined || landed < w.at - SINCE_SLACK_MS) continue;
        when = landed;
      }
      if (when < from || when > to) continue;
      if (!trusted(path)) { outside.add(path); continue; }
      if (underRoots(path, scratchRoots)) { scratch.add(path); continue; }
      if (isCredentialPath(path)) { secret.add(path); continue; }
      // A PLACE IS A PATH THE DISK CONFIRMS: there now, or gone and on the record taken when he left.
      const d = disk.get(path);
      if (!d || (!d.exists && d.was !== 'here')) { unconfirmed.add(path); continue; }
      // AND IT IS JUDGED WHERE IT REALLY IS: a write through a short name or a junction is a write to what that leads to.
      const place = placeOf(path, d);
      if (place !== path) {
        if (!trusted(place)) { outside.add(place); continue; }
        if (underRoots(place, scratchRoots)) { scratch.add(place); continue; }
        if (isCredentialPath(place)) { secret.add(place); continue; }
      }
      let file = files.get(place);
      if (!file) { file = { path: place, disk: d, edits: 0, lastAt: 0, sessions: new Map(), firstAt: Infinity, firstCreated: false }; files.set(place, file); }
      file.edits++;
      if (when > file.lastAt) file.lastAt = when;
      if (when > (file.sessions.get(t.session) ?? 0)) file.sessions.set(t.session, when);
      if (when < file.firstAt) { file.firstAt = when; file.firstCreated = w.created === true; }
      acc.files.add(place);
      // A write is a thing it did, whatever else its transcript shows.
      if (when > acc.lastAt) acc.lastAt = when;
    }
  }

  /* ── what the disk shows that no write explains ── */
  const out: SinceFile[] = [];
  for (const file of files.values()) {
    const d = file.disk;
    const who: SinceWho[] = ['agent'];
    let edits = file.edits;
    let lastAt = file.lastAt;
    const sessions = [...file.sessions].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
    const changed = d.exists && !d.dir ? inWindow(changedAt(d)) : undefined;
    if (changed !== undefined && changed > file.lastAt + SINCE_SLACK_MS) {
      // It changed again after the newest agent write: that is the newest change, whoever made it.
      lastAt = changed;
      if (!isGenerated(file.path) && d.ours !== true) {
        const s = standing(file.path, changed, changed);
        // While a session was at work: it is said as that, and under nobody's name.
        if (s.kind === 'active') { who.push('command'); edits++; for (const id of s.sessions) if (!sessions.includes(id)) sessions.push(id); }
        // With everyone seen to be quiet, and nothing of this program's: changed on disk, no agent active.
        else if (s.kind === 'quiet') { who.push('you'); edits++; }
        // Otherwise nothing more is claimed of it than that an agent wrote it, and when it last changed.
      }
    }
    const row: SinceFile = {
      path: file.path,
      who,
      sessions,
      edits,
      lastAt
    };
    const bornBefore = Boolean(d.exists && finite(d.born) && d.born < from - SINCE_SLACK_MS);
    if (file.firstCreated && d.was !== 'here' && !bornBefore) row.created = true;
    if (!d.exists && d.was === 'here') row.missing = true;
    out.push(row);
  }
  /** Places the disk's own changes have been judged for: two spellings of one file are judged once. */
  const judged = new Set<string>();
  for (const [path, d] of disk) {
    // Where it really is: a place of its own name, under a trusted root, or nothing is said of it.
    const place = placeOf(path, d);
    if (files.has(place) || judged.has(place) || isGenerated(place) || underRoots(place, scratchRoots)) continue;
    if (place !== path && (!trusted(place) || isGenerated(path) || underRoots(path, scratchRoots))) continue;
    let s: Standing;
    let row: SinceFile;
    if (!d.exists) {
      // It was here when he left and is not now. When it went is not known: it is seen gone at `to`.
      if (d.was !== 'here') continue;
      if (isCredentialPath(path)) { secret.add(path); continue; }
      if (d.ours === true) { ownWrites++; continue; }
      s = standing(path, from, to);
      row = { path, who: [], sessions: [], edits: 1, lastAt: to, missing: true };
    } else {
      const changed = inWindow(changedAt(d));
      if (d.dir || changed === undefined || changed <= from) continue;
      if (isCredentialPath(path) || isCredentialPath(place)) { secret.add(place); continue; }
      if (d.ours === true) { ownWrites++; continue; }
      s = standing(place, changed, changed);
      row = { path: place, who: [], sessions: [], edits: 1, lastAt: changed };
      if (d.was === 'gone') row.created = true;
    }
    judged.add(place);
    // Nothing can be said of whose it was: it is not listed under a word that would say something, and it is counted.
    if (s.kind === 'unknown') { unsaid.set(s.why, (unsaid.get(s.why) ?? 0) + 1); continue; }
    if (s.kind === 'active') { row.who = ['command']; row.sessions = s.sessions; } else row.who = ['you'];
    out.push(row);
  }
  out.sort((a, b) => b.lastAt - a.lastAt || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  /* ── who was at work ── */
  const rows: SinceSession[] = [];
  for (const acc of sessions.values()) {
    if (acc.lastAt < from) continue;
    let hint: SinceHint | undefined;
    try { hint = input.hint?.(acc.id); } catch { hint = undefined; }
    const hinted = hint && STATES.includes(hint.state as SinceSessionState) ? hint.state : undefined;
    const row: SinceSession = {
      id: acc.id,
      state: stateOf(acc, to, hinted),
      turns: acc.main ? acc.main.turnEnds.filter((at) => finite(at) && at >= from && at <= to).length : 0,
      files: acc.files.size,
      lastAt: acc.lastAt
    };
    const label = nameOf(hint?.label, SINCE_LABEL_MAX);
    if (label) row.label = label;
    const node = nameOf(hint?.node, SINCE_LABEL_MAX * 2);
    if (node) row.node = node;
    // Its working folder is A PLACE like any other, or it is not carried: under a trusted root, not a credential, and
    // the disk's yes (main asks about each session's folder), judged where it really is. Until 2026-11-30 a root test
    // was all it had: a session started in `~/.ssh`, or in a folder that never was, named it on the wall.
    const cwd = acc.main?.cwd ?? acc.subs.find((s) => s.cwd)?.cwd;
    if (cwd) {
      const folder = normalisePath(cwd);
      const d = disk.get(folder);
      if (d && d.exists && !isCredentialPath(folder)) {
        const place = placeOf(folder, d);
        if (trusted(place) && !isCredentialPath(place)) row.cwd = place;
      }
    }
    rows.push(row);
  }
  rows.sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || b.lastAt - a.lastAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  /* ── counted before any cap ── */
  let edits = 0, yours = 0, created = 0, missing = 0, waiting = 0;
  for (const f of out) {
    edits += f.edits;
    if (f.who.includes('you')) yours++;
    if (f.created) created++;
    if (f.missing) missing++;
  }
  for (const s of rows) if (s.state === 'waiting') waiting++;

  const notes = (input.notes ?? []).filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim());
  // What could not be put under any word leads what the fold itself adds: the report is then PARTIAL, and says so.
  let unsaidAll = 0;
  for (const n of unsaid.values()) unsaidAll += n;
  if (unsaidAll) notes.push(`PARTIAL: ${unsaidAll} ${unsaidAll === 1 ? 'CHANGE' : 'CHANGES'} ON DISK LEFT OUT, WHOSE NOT KNOWN: ${WHY_NOT.filter((w) => unsaid.has(w)).join(', ')}`);
  if (outside.size) notes.push(`${outside.size} AGENT ${outside.size === 1 ? 'FILE' : 'FILES'} OUTSIDE TRUSTED ROOTS LEFT OUT`);
  if (scratch.size) notes.push(`${scratch.size} SCRATCH ${scratch.size === 1 ? 'FILE' : 'FILES'} LEFT OUT`);
  if (unconfirmed.size) notes.push(`${unconfirmed.size} AGENT ${unconfirmed.size === 1 ? 'FILE' : 'FILES'} NOT ON DISK NOW LEFT OUT`);
  if (secret.size) notes.push(`${secret.size} ${secret.size === 1 ? 'SECRET' : 'SECRETS'} LEFT OUT`);
  if (ownWrites) notes.push(`${ownWrites} ${ownWrites === 1 ? 'WRITE' : 'WRITES'} OF SKYNETOS'S OWN LEFT OUT`);

  const report: SinceReport = {
    v: SINCE_VERSION,
    from,
    to,
    first: input.window.first,
    files: out.slice(0, SINCE_MAX_FILES),
    sessions: rows.slice(0, SINCE_MAX_SESSIONS),
    totals: { files: out.length, edits, sessions: rows.length, waiting, yours, created, missing },
    truncated: input.window.cut || out.length > SINCE_MAX_FILES || rows.length > SINCE_MAX_SESSIONS
  };
  if (notes.length) report.note = sinceNote(notes);
  return report;
}

/**
 * The note: every clause on one line, in the order given. When they do not all fit in
 * `SINCE_NOTE_MAX` the later ones are dropped WHOLE and the line says there was more, so the window
 * never cuts a sentence in half and never shows half a number.
 */
export function sinceNote(clauses: readonly string[]): string {
  const MORE = '; AND MORE';
  let line = '';
  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i]!.replace(/\s+/g, ' ').trim();
    if (!clause) continue;
    const next = line ? `${line}; ${clause}` : clause;
    const last = i === clauses.length - 1;
    if (next.length + (last ? 0 : MORE.length) > SINCE_NOTE_MAX) {
      // Even the first is too long to stand whole: what fits of it, and that there was more.
      return line ? `${line}${MORE}` : `${clause.slice(0, SINCE_NOTE_MAX - MORE.length)}${MORE}`;
    }
    line = next;
  }
  return line;
}

/** A report that says only that it could not be built: empty, and the reason in its note. */
export function emptySince(window: SinceWindow, note: string): SinceReport {
  return {
    v: SINCE_VERSION,
    from: window.from,
    to: window.to,
    first: window.first,
    files: [],
    sessions: [],
    totals: { files: 0, edits: 0, sessions: 0, waiting: 0, yours: 0, created: 0, missing: 0 },
    truncated: window.cut,
    note
  };
}
