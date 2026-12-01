/**
 * "Since you left": what changed while William was not inside the Workbench.
 *
 * He answered (docs/14-WORKBENCH-IDEAS § William's answers, 2026-11-30) that the first ten seconds
 * of a visit answer one question: WHAT CHANGED. So this report leads every entry. Main builds it
 * (src/main/services/workbench-since.ts) from things that really happened: sessions' own
 * transcripts, and changes seen on disk. The window draws it and nothing else.
 *
 * THIS FILE IS THE CONTRACT between the two: types and constants only. Change the shape here, in
 * main's builder and in the window's reader in one commit.
 *
 * What it never carries: file CONTENT, a line of a transcript, a prompt, or anything about a path
 * outside the trusted roots. Names, who, when and how many. A credential by what it is
 * (`isCredentialPath`, globe-atlas.ts: a key, an env file, a credential store) is never read, and
 * since 2026-11-30 is not NAMED either: it is left off the list and counted in `note`.
 */

export const SINCE_VERSION = 1;

/** With no earlier visit on record, the report covers this long. */
export const SINCE_FIRST_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Longer away than this and it is cut here, and says so (`truncated`). */
export const SINCE_MAX_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export const SINCE_MAX_FILES = 256;
export const SINCE_MAX_SESSIONS = 32;

/**
 * Who changed a file. WHO made a change on disk cannot be known from outside, so each word claims
 * only what was seen (restated 2026-11-30, after a review found `you` given to changes he did not make).
 *
 * 'agent'    a write or edit found in a session's transcript: a file tool's call, answered.
 *
 * 'you'      CHANGED ON DISK, NO AGENT ACTIVE. Said only when ALL of this holds: the change was seen
 *            on disk; it is not in a generated folder; SkynetOS did not write it, and it is known
 *            what SkynetOS wrote then (services/own-writes.ts); NO agent session ANYWHERE on this
 *            machine showed any activity (a line of a transcript, a tool or a shell command running,
 *            one sent to the background included) from ten minutes before the change to one minute
 *            after it; and every transcript that could hold such activity was read to its end. The
 *            words on screen must not claim more than that sentence. It is still not proof it was
 *            his hand: a program no transcript knows of writes files too, and so does a process an
 *            agent started and left running without telling Claude Code it was a background task
 *            (it can write long after its session's last line, and nothing outside it can see
 *            whose it is; found by review, 2026-11-30, and not fixable from here).
 *
 * 'command'  CHANGED ON DISK WHILE AN AGENT WAS ACTIVE; WHOSE HAND IS NOT KNOWN. The name is from
 *            its first meaning (2026-11-30: "while an agent's shell command ran in a folder that
 *            holds it") and the meaning is now wider: some agent session, anywhere, showed activity
 *            in those eleven minutes. A formatter, a script, a merge, a write through a tool no
 *            transcript rule reads, an `echo >>` into another repo, or his own hand while an agent
 *            worked elsewhere: it is neither 'agent' nor 'you', and the words say only that.
 *
 * HOW A CHANGE IS DATED, AND HOW FAR BACK IS READ (review 4, 2026-11-30). A change is dated by the
 * LATER of a file's modified time and its change time: a command can set the first back (`utimes`)
 * and not the second, and a file dated by the first alone read as changed "before anyone was at
 * work". So a rename or an attribute change counts as a change; that errs toward 'command'. And
 * "every transcript that could hold such activity" takes in OLDER ones, back to the machine's last
 * start: a background command sent before he left can still be running. While any of those is
 * unread, nothing is 'you'.
 *
 * AND WHEN NEITHER CAN BE SAID (a transcript was not read in time or would not open, the change is
 * too new for its minute to have passed, a background command may still have been running, it is
 * not known what SkynetOS wrote then, or a file went and when it went is not known): NO claim. The
 * file is left off the list and counted in `note`, which then says the report is PARTIAL.
 */
export type SinceWho = 'agent' | 'you' | 'command';

export interface SinceFile {
  /**
   * Normalised exactly as `WorldEntry.path`, so the window can find its slot. Since review 4 it is
   * the file's REAL place (where the file system says it is), never the spelling it was touched by:
   * a short name or a junction named a secret, and one file was several places.
   */
  path: string;
  who: SinceWho[];
  /**
   * Ids of the sessions that wrote it, newest write first; then, for 'command', sessions that were
   * active around the change and are not already named (those working in a folder that holds the
   * file first; a few, not all of them: it says an agent was active, not which hand it was). Empty
   * when only 'you'.
   */
  sessions: string[];
  /** Writes and edits counted in the window. At least 1. */
  edits: number;
  /** ms since epoch: the newest change. */
  lastAt: number;
  /** It did not exist when he left. */
  created?: boolean;
  /** It existed when he left and does not resolve now: drawn broken, never hidden. */
  missing?: boolean;
}

export type SinceSessionState = 'running' | 'waiting' | 'finished' | 'failed' | 'unknown';

export interface SinceSession {
  id: string;
  /** The agent's name as the console or the board shows it. Never invented: absent means unnamed. */
  label?: string;
  /** Board node id, when the session belongs to one. */
  node?: string;
  /** Its working folder, as its real place; present only when the disk confirms it, under a trusted root, and not a credential store. */
  cwd?: string;
  state: SinceSessionState;
  /** Turns it completed in the window, and distinct files it wrote. */
  turns: number;
  files: number;
  /** ms since epoch: the newest thing it did. */
  lastAt: number;
}

export interface SinceReport {
  v: typeof SINCE_VERSION;
  /** When he left (ms since epoch), and when this was built. */
  from: number;
  to: number;
  /** No earlier visit was on record: `from` is `to - SINCE_FIRST_WINDOW_MS`. */
  first: boolean;
  /** Newest first, at most `SINCE_MAX_FILES`. */
  files: SinceFile[];
  /** Waiting first, then newest first, at most `SINCE_MAX_SESSIONS`. */
  sessions: SinceSession[];
  /** Counted before any cap, so "312 files" is true when 256 are listed. */
  totals: { files: number; edits: number; sessions: number; waiting: number; yours: number; created: number; missing: number };
  /** A cap or the maximum window cut something. */
  truncated: boolean;
  /** One line, in words, when a source could not be read: the report is then partial, and says so. */
  note?: string;
}
