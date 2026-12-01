import { existsSync, promises as fsp, watch as fsWatch } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isCredentialPath, moonOf, parentOf, placeUnder, seenRoots, tidyPath, underSeenRoots, type SeenRoots } from '@shared/globe-atlas.js';
import { primaryTargetField } from '@shared/node-fields.js';
import type { BoardNode, NodeKind } from '@shared/types.js';
import { normalisePath } from '@shared/usage.js';
import { isWorldNodeId } from '@shared/workbench-slots.js';
import type { BoardNodesSkipped, BoundPath } from './globe-atlas-store.js';

/**
 * WHOSE MAP: the other two sources (William, 2026-11-30: "all of it": agents' touches, his own
 * edits, and the board's nodes). The store (services/globe-atlas-store.ts) remembers; this module
 * decides what it is told.
 *
 * HIS OWN EDITS. A change SEEN ON DISK while NO AGENT WAS ACTIVE becomes `WorldEntry.youAt`. Who made
 * a change on disk cannot be known from outside, so the claim is as small as what was seen, and the
 * words on screen may say no more than "changed on disk, no agent active" (restated 2026-11-30, after
 * a review: `echo >> C:/dev/B/x` and `git -C` from a session working in A had stamped `youAt` on B's
 * file, because an agent was only looked for in the folder it worked in). A change is stamped only
 * when ALL of these hold; otherwise it is left without a name (absent is "not known"), never guessed:
 *
 *   - it is under a trusted root, and not in a generated folder: `.git`, and whatever
 *     globe-atlas.ts `moonOf` takes off the terrain (build output; and the other moons, which have
 *     no slot to carry a stamp). One classifier, the atlas's own: there is no second list here;
 *   - this program did not write it (`ours`), and the change is no older than what is known of
 *     this program's own writes (`ownKnownFrom`);
 *   - no agent WROTE that path within five seconds either side (`NEAR_MS`); and no write that an
 *     agent announced is still waiting to land (a write waits for his yes: announced at 14:02,
 *     allowed at 14:20, it is the agent's change at 14:20, for up to thirty minutes);
 *   - NO AGENT SESSION ANYWHERE showed any activity from ten minutes before the change
 *     (`AGENT_ACTIVE_MS`: as long as one command may run) to one minute after it (`AGENT_AFTER_MS`):
 *     no tool call of any kind in any folder (the activity feed), no line written to ANY transcript
 *     under ~/.claude/projects, a subagent's included (watched by NAME only; nothing of one is opened
 *     here), no hook heard (`agentHeard`);
 *   - no session that sent a command to the BACKGROUND is still not known to have ended: what it
 *     started runs on after the tool has answered, unseen, for as long as that session lives.
 *     KNOWN TO HAVE ENDED means MAIN ITSELF SAW ITS PROCESS END (`processEnded`: a session SkynetOS
 *     started, none of whose processes is running now). Never a hook's word: until 2026-11-30 a
 *     `SessionEnd` hook let a session go, and anything of his that can read a session's hook address
 *     can post one, so a forged SessionEnd made later changes read "no agent active". A hook may
 *     REFUSE a claim (`agentHeard`: an agent was at work) and never permit one. A session started
 *     outside SkynetOS has no process main can see end: what it sent to the background stands in the
 *     way until this program is restarted. That is the cost, and it errs toward saying nothing;
 *   - sessions COULD be seen for all of that stretch: the transcripts have been watched since ten
 *     minutes before the change (so nothing in the first ten minutes of a run is stamped), and
 *     while they cannot be watched at all (`agentsSeen`) nothing whatever is called his.
 *
 * So it waits a minute after a change before deciding (and five seconds after it was seen, so an
 * editor's temporary file is gone before it is asked about). The live map has only two stamps: a
 * change while an agent was active simply gets NO `youAt` (the "since you left" report has a third
 * word for it; the map does not).
 *
 * WHERE CHANGES COME FROM. (1) The board's own watcher (services/watchers.ts, the `files:changed`
 * events), as it is. (2) One native recursive watch per PLACE the map already has: the board's repo
 * and folder nodes and the repos the store has found, on local fixed disks only, at most twelve,
 * never a drive or the profile itself. (3) CLAUDE.md: a watcher on a network or OneDrive path is
 * unreliable, so those are POLLED every five seconds, by modified time: the files already on the map
 * that lie there, and every file a board node is bound to wherever it lies. On such a disk a file
 * the map has never seen is therefore not discovered. That is the limit, and it is said here.
 *
 * THE FLOOD LIMIT. A file he edits that the map has never seen claims a slot like any other real
 * file, but a hand saves a few files and a `git checkout` or a formatter changes hundreds. So:
 * never-seen files are placed at most SIX at once (`CLAIM_BURST`), then one more every five seconds
 * (twelve a minute); and when more than six never-seen files are waiting at one look, NONE of them
 * is placed, nor any for the next ten seconds: that is not a hand. What is dropped gets no slot and
 * no stamp, is not queued, is counted (`stats().dropped`) and said once per look in the log. (Since
 * 2026-11-30 a change waits a minute to be decided, so "waiting at one look" takes in every never-seen
 * file that changed within the same minute, and the allowance has always come back between two
 * groups a minute apart: it is the more-than-six rule that does the limiting now.) If the
 * file changes again later it is considered again. A file ALREADY on the map is never dropped: its
 * stamp costs no slot.
 *
 * THE BOARD'S NODES. Every node whose target is a path (packages/shared/node-fields.ts
 * `primaryTargetField`: a repo, a folder, an agent's working directory as a PLACE; a document or a
 * program as a FILE) puts that path on the map with its id. Read from the board files themselves,
 * every room, at start and whenever one changes (seen by the watches above, and by their modified
 * time every five seconds). A path that does not resolve is on the map as missing. A board that
 * cannot be read keeps the nodes it had, and says so.
 * BUT ONLY AS A PLACE (2026-11-30, after a second review: agents can write board nodes, and a node
 * bound to a key, to a `.env`, or to a folder outside every trusted root went on the map untested).
 * A node's path is put on the map only when it lies under a trusted root and is not a secret, judged
 * where it really is when it is there. OUTSIDE THE ROOTS THE DISK IS NOT ASKED, and neither is it asked
 * about a secret by its name. What is left off is counted and said once in the log, by the NODES' ids:
 * no path is in that line, a secret's least of all. So a node for a program in `Program Files`, or a
 * folder on another drive that is no trusted root, is on the board and not on the Workbench's map.
 *
 * WHEN A CHANGE HAPPENED, AND WHERE (the same review). A polled file's change is dated by the LATER
 * of its modified time and its change time (`changedOf`): the modified time alone is whatever its last
 * writer set it to, and a change that put it back where it was would not be seen at all. And every
 * path the disk is asked about is taken as the place it REALLY is (`placeFor`: a short name and a
 * junction are followed), so one file is one place on the map, and a change that really lies outside
 * the trusted roots, or in a credential store, is not stamped under an innocent name.
 *
 * No Electron import, and nothing here is reached except through `deps`, so the tests run it with
 * fakes. `startWorkbenchSources()` at the foot wires the real ones.
 */

/** "A few seconds either side": how near an agent's write must be to a change to explain it, and how long a change waits to be decided. */
export const NEAR_MS = 5_000;
/** A write an agent announced and that has not been seen to land explains the next change to its path for this long. */
export const AGENT_PENDING_MS = 30 * 60_000;
/** After ANY sign of an agent at work, anywhere, no change is called his for this long: as long as one command may run. */
export const AGENT_ACTIVE_MS = 10 * 60_000;
/** And a change is not decided until this long after it: a sign of an agent that arrives after the disk's word is still heard. */
export const AGENT_AFTER_MS = 60_000;
/** Stretches of agents' activity kept for the "since you left" report (`activity()`), at most; joined when this near. */
const ACTIVITY_CAP = 4_096;
const ACTIVITY_JOIN_MS = 60_000;
const BACKGROUND_CAP = 1_024;
/** Never-seen files placed at once, and how long until one more may be. */
export const CLAIM_BURST = 6;
export const CLAIM_EVERY_MS = 5_000;
/** After more never-seen files than that were waiting at once, none is placed for this long. */
export const BULK_QUIET_MS = 10_000;
/** The one ticker, and what happens every so many of its looks. */
export const SOURCES_LOOK_MS = 1_000;
export const POLL_EVERY = 5;
export const PLAN_EVERY = 30;
/** The most places watched natively at once. */
export const MAX_WATCH_ROOTS = 12;
/** A polled file's modified time is taken as when it changed only if it is this recent; otherwise, when it was seen. */
const POLL_TRUST_MS = 60_000;
const POLL_BATCH = 256;
const DECIDE_BATCH = 512;
const PENDING_CAP = 8_192;
const WRITES_PER_PATH = 4;
const WRITE_PATHS_CAP = 4_096;
const RUNS_CAP = 128;
const PROJECTS_CAP = 256;
const BOARD_SETTLE_MS = 500;
const BOARD_RETRY_MS = 5_000;
const BOARD_RETRIES = 3;

/** One thing an agent's session did, as the activity feed reads it from a transcript (`ActivityAccess` fits). */
export interface AgentAccess {
  path: string;
  /** `HoloAction`: 'edit' and 'write' are writes; 'run' is a command, in `path` when it is a folder. */
  action: string;
  /** ms since epoch. */
  at: number;
  directory?: boolean;
  /** The session it was (Claude Code's conversation id), when the feed knows it. */
  session?: string;
  /** A shell command sent to the background: it runs on after its tool has answered. */
  background?: boolean;
}

/** A node of a board file, as far as this module reads one: its id, its kind, and the field that kind points with. */
export type SourceNode = Record<string, unknown>;

/** One board file as it is on disk now; or why it could not be read, in words. */
export type SourceBoard =
  | { id: string; file?: string; nodes: readonly SourceNode[] }
  | { id: string; file?: string; error: string };

/**
 * What the disk says is at a path: what is there; null, it does not resolve; undefined, the disk could not answer.
 * `ctimeMs`: the file system's own change time, where it keeps one. `real`: where the path REALLY is (every link,
 * junction and short name followed); null when the disk was asked that and could not say (then it is not confirmed
 * as a place); absent when this disk does not say at all (a test's), and then a path is where it is spelled.
 */
export type DiskAnswer = { dir: boolean; mtimeMs: number; ctimeMs?: number; real?: string | null } | null | undefined;

/** When the disk says a file last CHANGED: the later of its modified time and its change time (packages/shared/workbench-since-build.ts `changedAt` has the why). */
export function changedOf(answer: { mtimeMs: number; ctimeMs?: number }): number {
  return typeof answer.ctimeMs === 'number' && Number.isFinite(answer.ctimeMs) && answer.ctimeMs > answer.mtimeMs ? answer.ctimeMs : answer.mtimeMs;
}

/** How long the trusted roots' own real paths are believed. */
const ROOTS_SEEN_MS = 60_000;

/** The store, as far as this module uses it (services/globe-atlas-store.ts). */
export interface SourcesMap {
  has(path: string): boolean;
  paths(): readonly string[];
  roots(): readonly string[];
  agentWrite(path: string, at: number): void;
  ownChange(path: string, at: number, claim: boolean): boolean;
  disk(path: string, disk: { dir: boolean } | null): void;
  /** `skipped`: what the map would not place (outside the trusted roots, or a secret), with the nodes' ids. Absent from a map that does not say. */
  setNodes(list: readonly BoundPath[]): { placed: number; moons: string[]; skipped?: BoardNodesSkipped };
}

export interface WorkbenchSourcesDeps {
  now(): number;
  /** The roots inside which a change may be called his (`trustedRoots()`), and the dev roots among them. */
  trustedRoots(): readonly string[];
  devRoots(): readonly string[];
  /** Not on a local fixed disk (a share, OneDrive): polled, never trusted to a native watcher (watchers.ts `usePolling`). */
  polled(path: string): boolean;
  /**
   * This program's own writes: a file main wrote about when the change happened (`at`, ms since epoch:
   * a board file at every edit, mail, the calendar), and everything in its own stores (userData, the
   * board's snapshot folder). Never his; an agent's only when main wrote it FOR an agent, and then the
   * agent feed is told (services/own-writes.ts). A change it claims is not queued at all.
   */
  ours?(path: string, at: number): boolean;
  /**
   * ms since epoch: from when it is KNOWN what this program wrote (services/own-writes.ts
   * `ownWritesKnownFrom`). A change before it may be the program's own, and is not called his. Absent: always known.
   */
  ownKnownFrom?(): number;
  /**
   * Can agents' sessions be seen at all (their transcripts watched)? While they cannot, NO change is
   * called his: a session nobody can see may have made it. Absent: they can.
   */
  agentsSeen?(): boolean;
  /**
   * HAS MAIN ITSELF SEEN THIS CONVERSATION'S PROCESS END (by Claude Code's conversation id): a session
   * SkynetOS started, with no process of it running now (services/session-manager.ts: an exit code, a
   * pid that is gone). The ONLY thing that lets go of what a session sent to the background. Absent,
   * or a throw: nothing is ever known to have ended (it fails closed). Never answered from a hook.
   */
  processEnded?(session: string): boolean;
  /** One native recursive watch on a folder. Null when it could not be opened. Absent: nothing is watched natively. */
  watch?(root: string, changed: (path: string) => void, failed: (why: string) => void): { close(): void } | null;
  /** What is at a path now. */
  stat(path: string): Promise<DiskAnswer>;
  /** Every board file as it is on disk now. Rejects when even the list could not be read. */
  boards(): Promise<readonly SourceBoard[]>;
  /** The folder the board files are in. */
  boardDir(): string;
  /** A board's value as a path (`expandPath`: %SKYNET%, %USERPROFILE%, a leading ~). */
  expand(raw: string): string;
  map: SourcesMap;
  setTicker(fn: () => void, ms: number): unknown;
  clearTicker(handle: unknown): void;
  log(line: string): void;
}

export interface SourcesStats {
  /** Places watched natively now, and those that are not, each with why. */
  watching: string[];
  unwatched: { root: string; why: string }[];
  /** Files looked at by their modified time every five seconds. */
  polled: number;
  /** Changes seen and not yet decided. */
  pending: number;
  /** Decided: his; an agent's; could be either, so neither. */
  yours: number;
  agent: number;
  unsure: number;
  /** Sessions that sent a command to the background and are not known to have ended: while there is one, nothing is called his. */
  background: number;
  /** Never-seen files given a slot, and those left out by the flood limit. */
  placed: number;
  dropped: number;
  /** Paths the board binds, and bindings that are not a path the map can hold. */
  nodes: number;
  unbound: number;
  /** Board node paths left off the map because they are not places: outside the trusted roots, or a secret. */
  skipped: number;
  /** Changes seen at a path that really lies outside the trusted roots or in a credential store (a junction, a short name): never stamped. */
  notPlaces: number;
}

export interface WorkbenchSources {
  start(): void;
  stop(): void;
  /** What agents' sessions did, every access (the activity feed's `consume`): writes are stamped, commands remembered. */
  agentAccesses(accesses: readonly AgentAccess[]): void;
  /** A Claude Code session of this project folder (its name under ~/.claude/projects) wrote its transcript. */
  transcriptWritten(project: string, at?: number): void;
  /** Any other sign of an agent at work, heard at `at` (a hook from a session SkynetOS launched). */
  agentHeard(at?: number): void;
  /**
   * Someone SAYS a session has ended (its row changed; a SessionEnd hook). Nobody's word is taken: main is asked whether
   * it saw that session's process end (`processEnded`), and only then does what it sent to the background go with it.
   * So a hook can make main look sooner and can never make a session count as gone. (Main looks every second anyway.)
   */
  sessionEnded(session: string): void;
  /** Every stretch in which an agent was witnessed at work since this started: for the "since you left" report. */
  activity(): { from: number; to: number }[];
  /** A change seen on disk, by any watcher. `at` is when it happened, if that is known better than "now". */
  diskChange(path: string, at?: number): void;
  /** A board file changed, or may have: read them again. */
  boardsChanged(): void;
  stats(): SourcesStats;
  /** Resolves when what is in flight (a decision, a look at the boards, a poll) has finished. For tests and for quitting. */
  idle(): Promise<void>;
}

/** Generated, or not on the terrain at all: `.git`, and whatever globe-atlas.ts puts on a moon. */
export function leftOut(path: string): boolean {
  const p = normalisePath(path);
  return /(^|\/)\.git(\/|$)/.test(p) || moonOf(p) !== undefined;
}

/** The name Claude Code gives a project folder under ~/.claude/projects: every character that is not a letter or a digit is a dash. */
export function projectSlug(dir: string): string {
  return normalisePath(dir).replace(/[^a-z0-9]/g, '-');
}

/** A board value as a path the map can hold: absolute, no `..`, no variable left unexpanded. Normalised, or null. */
function boundPath(expanded: string): string | null {
  const p = normalisePath(expanded.trim());
  if (!p || /%[a-z_][a-z0-9_]*%/.test(p)) return null;
  if (!/^[a-z]:(\/|$)/.test(p) && !p.startsWith('//')) return null;
  if (p.split('/').includes('..')) return null;
  return p;
}

interface Binding { path: string; nodes: string[]; dir: boolean }
interface AgentWrite { at: number; landed: number }

/** Every path the nodes of one board are bound to, and how many bindings are not a path at all. */
export function bindingsOf(nodes: readonly SourceNode[], expand: (raw: string) => string): { list: Binding[]; unbound: number } {
  const byPath = new Map<string, Binding>();
  let unbound = 0;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const id = node['id'];
    const kind = node['kind'];
    if (!isWorldNodeId(id) || typeof kind !== 'string') continue;
    // The one definition of what a node points at. A URL, a glob and a board file are not paths.
    const field = primaryTargetField(kind as NodeKind, node as unknown as BoardNode);
    if (!field || (field.control !== 'path-dir' && field.control !== 'path-file')) continue;
    const raw = node[field.key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let path: string | null = null;
    try { path = boundPath(expand(raw)); } catch { path = null; }
    if (!path) { unbound++; continue; }
    const have = byPath.get(path);
    if (have) { if (!have.nodes.includes(id)) have.nodes.push(id); have.dir = have.dir || field.control === 'path-dir'; }
    else byPath.set(path, { path, nodes: [id], dir: field.control === 'path-dir' });
  }
  return { list: [...byPath.values()], unbound };
}

export function createWorkbenchSources(deps: WorkbenchSourcesDeps): WorkbenchSources {
  let ticker: unknown = null;
  let looks = 0;
  const inFlight = new Set<Promise<void>>();

  /** Changes seen and not yet decided: when each was first seen, and when it last changed. Oldest seen first. */
  const pending = new Map<string, { seen: number; at: number }>();
  let deciding = false;

  /** What agents did: writes by path (the newest few), commands by folder, and sessions by project folder. */
  const writes = new Map<string, AgentWrite[]>();
  const runs: { dir: string; at: number }[] = [];
  const active = new Map<string, number>();
  /** WHEN ANY AGENT WAS AT WORK, ANYWHERE: every sign of one, as stretches, oldest first. */
  const acts: { from: number; to: number }[] = [];
  /** Sessions that sent a command to the background, and when: until one is known to have ended, nothing is called his. */
  const background = new Map<string, number>();
  /** Since when agents' sessions have been SEEN without a break (the transcripts watched). Null: they are not, now. */
  let sightSince: number | null = null;

  let tokens = CLAIM_BURST;
  let tokensAt = deps.now();
  let bulkUntil = 0;

  /** The boards: each one's bindings as last read, and their files. */
  const boardBindings = new Map<string, { list: Binding[]; unbound: number }>();
  const boardFiles = new Set<string>();
  let bindings: Binding[] = [];
  /** Which of them the disk said are there, as folders. */
  const places = new Set<string>();
  let boardsDue: number | null = null;
  let readingBoards = false;
  let boardsAgain = false;
  let boardRetries = 0;
  const said = new Set<string>();

  const watching = new Map<string, { close(): void }>();
  const unwatched = new Map<string, string>();

  const mtimes = new Map<string, number>();
  let pollList: string[] = [];
  let pollAt = 0;
  let pollStale = true;
  let polling = false;

  const count = { yours: 0, agent: 0, unsure: 0, placed: 0, dropped: 0, unbound: 0, skipped: 0, notPlaces: 0 };

  /** The trusted roots as he named them, and where those that are links really are: asked of the disk at most once a minute. */
  let rootsSeen: { key: string; at: number; roots: SeenRoots } | null = null;
  async function rootsNow(): Promise<SeenRoots> {
    let list: string[] = [];
    try { list = [...deps.trustedRoots()]; } catch { list = []; }
    const key = list.join('\n');
    const now = deps.now();
    if (rootsSeen && rootsSeen.key === key && now >= rootsSeen.at && now - rootsSeen.at <= ROOTS_SEEN_MS) return rootsSeen.roots;
    const real = new Map<string, string | null>();
    await Promise.all(list.map(async (root) => {
      const spelled = tidyPath(normalisePath(root));
      // A share is not asked where it really is: it can take seconds to say.
      if (!spelled || spelled.startsWith('//')) return;
      const answer = await deps.stat(spelled).catch(() => undefined);
      real.set(spelled, answer && typeof answer.real === 'string' && answer.real ? answer.real : null);
    }));
    const roots = seenRoots(list, (root) => real.get(root) ?? null);
    rootsSeen = { key, at: now, roots };
    return roots;
  }
  /**
   * THE PLACE a path that is there really is: itself, where the disk does not say otherwise; where it
   * really is, under a trusted root; NULL when it really lies outside them all, in a credential store,
   * or the disk could not say where it is.
   */
  const placeFor = (key: string, answer: { real?: string | null }, roots: SeenRoots): string | null => {
    if (answer.real === undefined) return key;
    const real = typeof answer.real === 'string' && answer.real ? tidyPath(normalisePath(answer.real)) : null;
    if (!real) return null;
    const place = placeUnder(real, roots);
    if (!place || isCredentialPath(real) || isCredentialPath(place)) return null;
    return place;
  };

  const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);
  const trusted = (key: string): boolean => {
    for (const root of deps.trustedRoots()) if (under(key, normalisePath(root))) return true;
    return false;
  };
  /** Said once, until something else is said under the same heading. */
  const sayOnce = (heading: string, line: string | null): void => {
    const key = `${heading}\u0000${line ?? ''}`;
    if (said.has(key)) return;
    for (const k of said) if (k.startsWith(`${heading}\u0000`)) said.delete(k);
    said.add(key);
    if (line) deps.log(line);
  };
  const track = (work: Promise<void>): void => {
    const p = work.catch((err: unknown) => { deps.log(`a look could not be finished: ${(err as Error).message}`); }).finally(() => { inFlight.delete(p); });
    inFlight.add(p);
  };

  /* ── what agents did ── */

  /** A sign of an agent at work, at `at`: kept as stretches, joined when near, so "was any agent at work around then" is a short walk. */
  function noteActivity(at: number): void {
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return;
    for (let i = acts.length - 1; i >= 0; i--) {
      const s = acts[i]!;
      if (at > s.to + ACTIVITY_JOIN_MS) break;
      if (at >= s.from - ACTIVITY_JOIN_MS) { if (at < s.from) s.from = at; if (at > s.to) s.to = at; return; }
    }
    // Signs arrive nearly in order: put where it belongs, from the end.
    let i = acts.length;
    while (i > 0 && acts[i - 1]!.from > at) i--;
    acts.splice(i, 0, { from: at, to: at });
    if (acts.length > ACTIVITY_CAP) acts.shift();
  }

  /** Was any agent seen at work, anywhere, from `AGENT_ACTIVE_MS` before `t` to `AGENT_AFTER_MS` after it? */
  function activeAround(t: number): boolean {
    const lo = t - AGENT_ACTIVE_MS, hi = t + AGENT_AFTER_MS;
    for (let i = acts.length - 1; i >= 0; i--) {
      const s = acts[i]!;
      if (s.to < lo) return false;
      if (s.from <= hi) return true;
    }
    return false;
  }

  function agentHeard(at: number = deps.now()): void {
    noteActivity(Math.min(at, deps.now()));
  }

  /** Did MAIN see this session's process end? Its own answer, never a hook's. With nobody to ask, or a question that throws: no. */
  function seenToEnd(session: string): boolean {
    try { return deps.processEnded ? deps.processEnded(session) === true : false; } catch { return false; }
  }

  /**
   * THE ONE PLACE A SESSION IS LET GO OF. Whoever calls (a session row changed; a SessionEnd hook; the look, every
   * second), the session is let go only when main itself saw its process end. A forged SessionEnd changes nothing.
   */
  function sessionEnded(session: string): void {
    if (typeof session !== 'string' || !session || !background.has(session)) return;
    if (!seenToEnd(session)) return;
    background.delete(session);
  }

  function agentAccesses(accesses: readonly AgentAccess[]): void {
    for (const a of accesses) {
      if (!a || typeof a.path !== 'string' || typeof a.at !== 'number' || !Number.isFinite(a.at)) continue;
      // ANY tool call, of any kind, on any path, in any folder: an agent is at work.
      noteActivity(a.at);
      if (a.background === true) {
        // Sent to the background: it runs on unseen. A session nobody can name is held under a name of its own, and never let go.
        const who = typeof a.session === 'string' && a.session ? a.session : `unnamed ${background.size}`;
        background.delete(who);
        background.set(who, a.at);
        if (background.size > BACKGROUND_CAP) { const oldest = background.keys().next().value; if (oldest !== undefined) background.delete(oldest); }
        sayOnce('background', 'an agent sent a command to the background: no change is called his until that session is known to have ended');
      }
      const key = normalisePath(a.path);
      if (!key) continue;
      if (a.action === 'edit' || a.action === 'write') {
        const list = writes.get(key) ?? [];
        list.push({ at: a.at, landed: 0 });
        if (list.length > WRITES_PER_PATH) list.shift();
        // Taken out and put back, so the map's own order is the order they were last written in.
        writes.delete(key);
        writes.set(key, list);
        if (writes.size > WRITE_PATHS_CAP) { const oldest = writes.keys().next().value; if (oldest !== undefined) writes.delete(oldest); }
        deps.map.agentWrite(key, a.at);
      } else if (a.action === 'run') {
        // A command, in the folder it ran in; a program run by its own path, in the folder it is in.
        const dir = a.directory ? key : parentOf(key);
        if (!dir) continue;
        runs.push({ dir, at: a.at });
        if (runs.length > RUNS_CAP) runs.shift();
      }
    }
  }

  function transcriptWritten(project: string, at: number = deps.now()): void {
    if (typeof project !== 'string' || !project) return;
    // A line in ANY session's transcript, whatever folder it works in: an agent is at work.
    noteActivity(at);
    const slug = project.toLowerCase();
    active.delete(slug);
    active.set(slug, at);
    if (active.size > PROJECTS_CAP) { const oldest = active.keys().next().value; if (oldest !== undefined) active.delete(oldest); }
  }

  /**
   * Why a change at `t` is not his: an agent wrote that path ('agent'); or an agent was at work
   * somewhere, or may have been ('unsure'). Null: nobody was seen at work, with everything in sight.
   */
  function explained(key: string, t: number): 'agent' | 'unsure' | null {
    const list = writes.get(key);
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const w = list[i]!;
        if (Math.abs(t - w.at) <= NEAR_MS) { if (!w.landed) w.landed = t; return 'agent'; }
        if (w.landed && Math.abs(t - w.landed) <= NEAR_MS) return 'agent';
        // Announced, and not seen to land yet: it was waiting to be allowed, and this is it.
        if (!w.landed && t > w.at && t - w.at <= AGENT_PENDING_MS) { w.landed = t; return 'agent'; }
      }
    }
    // ANYWHERE: a command in another repo writes here too (`echo >> C:/dev/B/x`, `git -C`), and so does a tool no rule reads.
    if (activeAround(t)) return 'unsure';
    // A command sent to the background by a session not known to have ended may be what changed it.
    if (background.size) return 'unsure';
    return null;
  }

  function prune(now: number): void {
    for (const [key, list] of writes) {
      if (now - list[list.length - 1]!.at > AGENT_PENDING_MS + NEAR_MS) writes.delete(key);
    }
    while (runs.length && now - runs[0]!.at > AGENT_ACTIVE_MS + NEAR_MS) runs.shift();
    for (const [slug, at] of active) if (now - at > AGENT_ACTIVE_MS + NEAR_MS) active.delete(slug);
  }

  /** Can agents' sessions be seen now, and since when without a break? Asked at every look, so a watch that drops is noticed within a second. */
  function sight(now: number): boolean {
    let sighted = true;
    try { sighted = deps.agentsSeen ? deps.agentsSeen() === true : true; } catch { sighted = false; }
    if (!sighted) sightSince = null;
    else if (sightSince === null) sightSince = now;
    return sighted;
  }

  /* ── changes seen on disk ── */

  function isBoardFile(key: string): boolean {
    const dir = normalisePath(deps.boardDir());
    return key.endsWith('.board.json') && under(key, dir);
  }

  function diskChange(path: string, at?: number): void {
    if (typeof path !== 'string') return;
    const key = normalisePath(path);
    // Most of a build's or a checkout's noise ends on this line. And a secret by what it is (a key, an env file, a
    // credential store) is never given a stamp or a slot for having been saved: it is not named on the map by this road.
    if (!key || leftOut(key) || isCredentialPath(key)) return;
    const now = deps.now();
    const when = typeof at === 'number' && Number.isFinite(at) ? Math.min(at, now) : now;
    // A board file is read again whoever changed it, this program included: the map's nodes follow the board.
    if (isBoardFile(key) && trusted(key)) boardsChanged();
    if (deps.ours?.(key, when)) return;
    if (!trusted(key)) return;
    const have = pending.get(key);
    if (have) { if (when > have.at) have.at = when; return; }
    if (pending.size >= PENDING_CAP) { count.dropped++; return; }
    pending.set(key, { seen: now, at: when });
  }

  /** One never-seen file may be placed now: the allowance holds six, and one comes back every five seconds. */
  function takeToken(now: number): boolean {
    tokens = Math.min(CLAIM_BURST, tokens + Math.max(0, now - tokensAt) / CLAIM_EVERY_MS);
    tokensAt = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  }

  async function decide(): Promise<void> {
    const now = deps.now();
    // Asked at every look, deciding or not: since when sessions have been in sight is itself a fact a claim rests on.
    const sighted = sight(now);
    if (deciding) return;
    const due: { key: string; at: number }[] = [];
    for (const [key, p] of pending) {
      if (due.length >= DECIDE_BATCH) break;
      // Seen five seconds ago (an editor's temporary file is gone by then), and changed a minute ago: a sign of
      // an agent that arrives after the disk's word has been heard. One that keeps changing waits until it rests.
      if (now - p.seen < NEAR_MS || now - p.at < AGENT_AFTER_MS) continue;
      due.push({ key, at: p.at });
    }
    if (!due.length) return;
    for (const d of due) pending.delete(d.key);
    deciding = true;
    try {
      const roots = await rootsNow();
      const answers = await Promise.all(due.map((d) => deps.stat(d.key).catch(() => undefined)));
      // With no sight of agents' sessions, nothing can be told from his: it is all left without a name.
      sayOnce('sight', sighted ? null : 'agents\' sessions cannot be seen (their transcripts are not watched): no change is called his until they can');
      let ownKnownFrom = -Infinity;
      try { ownKnownFrom = deps.ownKnownFrom ? deps.ownKnownFrom() : -Infinity; } catch { ownKnownFrom = Infinity; }
      const fresh: { key: string; at: number }[] = [];
      for (let i = 0; i < due.length; i++) {
        const { key: seenAs, at } = due[i]!;
        const answer = answers[i];
        // WHERE IT REALLY IS. A watcher reports a name; the disk says what that name leads to. One file is one place;
        // and a change that really lies outside the trusted roots, or in a credential store, is not a place at all.
        const key = answer ? placeFor(seenAs, answer, roots) : seenAs;
        if (key === null || (key !== seenAs && leftOut(key))) { count.notPlaces++; continue; }
        // An agent's write explains it under either name: the one the watcher gave, or the place it really is.
        let why = explained(seenAs, at);
        if (why !== 'agent' && key !== seenAs && explained(key, at) === 'agent') why = 'agent';
        if (why === 'agent') { count.agent++; continue; }
        // In sight for the whole of the ten minutes before it, or it is not known that nobody was at work.
        const seenThroughout = sighted && sightSince !== null && sightSince <= at - AGENT_ACTIVE_MS;
        if (why === 'unsure' || !seenThroughout || !(ownKnownFrom <= at)) { count.unsure++; continue; }
        // The disk could not say; or it is a folder, whose own time moves when its children do.
        if (answer === undefined || (answer && answer.dir)) continue;
        const known = deps.map.has(key);
        if (answer === null) {
          // Gone. A file the map has is now missing, and that is a change of his; one it never had was a temporary file.
          if (!known) continue;
          deps.map.disk(key, null);
          if (deps.map.ownChange(key, at, false)) count.yours++;
          continue;
        }
        if (known) { if (deps.map.ownChange(key, at, false)) count.yours++; continue; }
        fresh.push({ key, at });
      }
      if (!fresh.length) return;
      // THE FLOOD LIMIT. How many never-seen files are waiting besides these: a checkout is still arriving.
      let waiting = 0;
      for (const key of pending.keys()) if (!deps.map.has(key)) waiting++;
      const after = deps.now();
      if (fresh.length + waiting > CLAIM_BURST) bulkUntil = after + BULK_QUIET_MS;
      let left = 0;
      if (after < bulkUntil) left = fresh.length;
      else for (const f of fresh) { if (takeToken(after) && deps.map.ownChange(f.key, f.at, true)) { count.placed++; count.yours++; } else left++; }
      if (left) {
        count.dropped += left;
        deps.log(after < bulkUntil
          ? `${left} file(s) the map has never seen changed at once and were left out: more than ${CLAIM_BURST} at a time is a checkout or a formatter, not a hand`
          : `${left} file(s) the map has never seen were left out: ${CLAIM_BURST} are placed at once, then one every ${CLAIM_EVERY_MS / 1000} seconds`);
      }
    } finally {
      deciding = false;
    }
  }

  /* ── the board's nodes ── */

  function boardsChanged(): void {
    const due = deps.now() + BOARD_SETTLE_MS;
    if (boardsDue === null || due < boardsDue) boardsDue = due;
    boardRetries = 0;
  }

  async function readBoards(): Promise<void> {
    if (readingBoards) { boardsAgain = true; return; }
    readingBoards = true;
    try {
      let boards: readonly SourceBoard[];
      try { boards = await deps.boards(); } catch (err) {
        deps.log(`the boards could not be read (${(err as Error).message}): the map keeps the nodes it had`);
        retryBoards();
        return;
      }
      const ids = new Set<string>();
      const broken: string[] = [];
      boardFiles.clear();
      for (const board of boards) {
        if (!board || typeof board.id !== 'string') continue;
        ids.add(board.id);
        if (typeof board.file === 'string' && board.file) boardFiles.add(normalisePath(board.file));
        if ('error' in board) { broken.push(`${board.id} (${board.error})`); continue; }
        boardBindings.set(board.id, bindingsOf(Array.isArray(board.nodes) ? board.nodes : [], deps.expand));
      }
      // A room that is gone takes its nodes with it; one that could not be read keeps the ones it had.
      for (const id of [...boardBindings.keys()]) if (!ids.has(id)) boardBindings.delete(id);
      sayOnce('broken', broken.length ? `could not read ${broken.join('; ')}: the map keeps the nodes it had for ${broken.length === 1 ? 'it' : 'them'}` : null);
      if (broken.length) retryBoards(); else boardRetries = 0;

      const byPath = new Map<string, Binding>();
      let unbound = 0;
      for (const one of boardBindings.values()) {
        unbound += one.unbound;
        for (const b of one.list) {
          const have = byPath.get(b.path);
          if (have) { for (const id of b.nodes) if (!have.nodes.includes(id)) have.nodes.push(id); have.dir = have.dir || b.dir; }
          else byPath.set(b.path, { path: b.path, nodes: [...b.nodes], dir: b.dir });
        }
      }
      const list = [...byPath.values()];
      // ONLY A PLACE GOES ON THE MAP. Outside the trusted roots the disk is not asked, and neither is it asked about a
      // secret by its name: such a binding is handed to the map as it is spelled, and the map refuses and counts it.
      const roots = await rootsNow();
      const askable = (b: Binding): boolean => { const tidy = tidyPath(b.path); return tidy !== null && underSeenRoots(tidy, roots) && !isCredentialPath(b.path); };
      const answers = await Promise.all(list.map((b) => (askable(b) ? deps.stat(b.path).catch(() => undefined) : Promise.resolve(undefined))));
      places.clear();
      /** The bindings that ARE places, by the place each really is: what this module watches and polls. */
      const kept = new Map<string, Binding>();
      const bound: BoundPath[] = [];
      let unread = 0;
      list.forEach((b, i) => {
        const entry: BoundPath = { path: b.path, nodes: b.nodes, dir: b.dir };
        // Not asked about: the map refuses it by how it is spelled, and counts it.
        if (!askable(b)) { bound.push(entry); return; }
        const answer = answers[i];
        if (answer !== undefined) entry.disk = answer ? { dir: answer.dir } : null;
        // Where it really is, when it is there: the place it is put at; or, leading out of the roots or to a secret, no place.
        const place = answer ? placeFor(b.path, answer, roots) : b.path;
        if (place === null) {
          const real = answer && typeof answer.real === 'string' && answer.real ? normalisePath(answer.real) : '';
          // There, and where it really is could not be read: it is not confirmed as a place. The map is told so, leaves
          // it off, and counts it (with those outside the trusted folders), so the window can say how many are off.
          if (!real) { unread++; entry.unread = true; bound.push(entry); return; }
          // The map is told where it really leads, and refuses it for that.
          entry.real = real;
          bound.push(entry);
          return;
        }
        if (place !== b.path) entry.real = place;
        bound.push(entry);
        const have = kept.get(place);
        if (have) { for (const id of b.nodes) if (!have.nodes.includes(id)) have.nodes.push(id); have.dir = have.dir || b.dir; }
        else kept.set(place, { path: place, nodes: [...b.nodes], dir: b.dir });
        if (answer && answer.dir && b.dir) places.add(place);
      });
      bindings = [...kept.values()];
      count.unbound = unbound;
      const result = deps.map.setNodes(bound);
      const skipped = result.skipped;
      count.skipped = skipped ? skipped.outside + skipped.secret : 0;
      sayOnce('unread', unread ? `${unread} of them are there, but where they really are could not be read (counted with those outside the trusted folders)` : null);
      // By the NODES' ids, which are the board's own names for them. No path is in the line: a secret's is said nowhere.
      const named = (nodes: readonly string[]): string => `nodes ${nodes.slice(0, 4).join(', ')}${nodes.length > 4 ? ', …' : ''}`;
      const off = skipped ? skipped.outside + skipped.secret : 0;
      sayOnce('skipped', skipped && off ? `${off} board node path(s) are not places and are left off the map: ${[
        skipped.outside ? `${skipped.outside} outside the trusted folders (${named(skipped.nodes.outside)})` : '',
        skipped.secret ? `${skipped.secret} ${skipped.secret === 1 ? 'secret' : 'secrets'} (${named(skipped.nodes.secret)})` : ''
      ].filter(Boolean).join(', ')}` : null);
      sayOnce('moons', result.moons.length ? `${result.moons.length} board node path(s) are on a moon (build output, downloads, media) and have no slot on the map: ${result.moons.slice(0, 4).join(', ')}${result.moons.length > 4 ? ', …' : ''}` : null);
      sayOnce('unbound', unbound ? `${unbound} board node(s) point at something that is not a path the map can hold (not absolute, or a variable that is not set)` : null);
      plan();
      pollStale = true;
    } finally {
      readingBoards = false;
      if (boardsAgain) { boardsAgain = false; boardsDue = deps.now(); }
    }
  }

  function retryBoards(): void {
    if (boardRetries >= BOARD_RETRIES) return;
    boardRetries++;
    const due = deps.now() + BOARD_RETRY_MS;
    if (boardsDue === null || due < boardsDue) boardsDue = due;
  }

  /* ── what is watched ── */

  /** The places to watch natively: the board's folders that are there, the repos the store has found, and the boards' own folder. */
  function plan(): void {
    if (!deps.watch) return;
    const trustedRoots = deps.trustedRoots().map(normalisePath);
    const dev = new Set(deps.devRoots().map(normalisePath));
    const wanted = new Set<string>([...places, ...deps.map.roots().map(normalisePath), normalisePath(deps.boardDir())]);
    const refused = new Map<string, string>();
    const ok: string[] = [];
    for (const root of wanted) {
      if (!root || leftOut(root)) continue;
      // Never a drive, never the profile itself: only a dev root, or a folder strictly inside a trusted root.
      if (!dev.has(root) && !trustedRoots.some((t) => root.startsWith(`${t}/`))) { refused.set(root, 'only a dev root, or a folder inside a trusted root, is watched'); continue; }
      if (deps.polled(root)) { refused.set(root, 'it is not on a local fixed disk: its files on the map are polled every five seconds'); continue; }
      ok.push(root);
    }
    // The shallowest first, and nothing that lies inside one already taken.
    ok.sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const keep: string[] = [];
    for (const root of ok) {
      if (keep.some((k) => under(root, k))) continue;
      if (keep.length >= MAX_WATCH_ROOTS) { refused.set(root, `at most ${MAX_WATCH_ROOTS} places are watched`); continue; }
      keep.push(root);
    }
    for (const [root, handle] of [...watching]) {
      if (keep.includes(root)) continue;
      handle.close();
      watching.delete(root);
    }
    unwatched.clear();
    for (const [root, why] of refused) unwatched.set(root, why);
    for (const root of keep) {
      if (watching.has(root)) continue;
      const onFail = (why: string): void => {
        // The folder went, or Windows took the watch away: it is tried again at the next plan.
        watching.get(root)?.close();
        watching.delete(root);
        unwatched.set(root, why);
        sayOnce(`watch ${root}`, `${root} is no longer watched: ${why}`);
      };
      let handle: { close(): void } | null = null;
      try { handle = deps.watch(root, (path) => diskChange(path), onFail); } catch { handle = null; }
      if (handle) { watching.set(root, handle); sayOnce(`watch ${root}`, null); }
      else unwatched.set(root, 'it could not be opened');
    }
    sayOnce('watching', `watching ${watching.size} place(s) for changes on disk${unwatched.size ? `; ${unwatched.size} not watched` : ''}`);
  }

  /** What is looked at by its modified time: the board files, the files nodes are bound to, and the map's files that are not on a local fixed disk. */
  function pollTargets(): string[] {
    const out = new Set<string>(boardFiles);
    for (const b of bindings) if (!b.dir && !leftOut(b.path)) out.add(b.path);
    for (const path of deps.map.paths()) if (deps.polled(path) && !leftOut(path) && trusted(path)) out.add(path);
    for (const key of [...mtimes.keys()]) if (!out.has(key)) mtimes.delete(key);
    return [...out];
  }

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      // The list is made again when the boards were read or the plan was (every thirty seconds), at the start of a pass.
      if (pollAt >= pollList.length) {
        if (pollStale) { pollList = pollTargets(); pollStale = false; }
        pollAt = 0;
      }
      const slice = pollList.slice(pollAt, pollAt + POLL_BATCH);
      pollAt += slice.length;
      if (!slice.length) return;
      const answers = await Promise.all(slice.map((p) => deps.stat(p).catch(() => undefined)));
      const now = deps.now();
      for (let i = 0; i < slice.length; i++) {
        const path = slice[i]!;
        const answer = answers[i];
        if (answer === undefined) continue;
        // WHEN IT CHANGED is the later of its two times: a change that put the modified time back where it was is still seen.
        const stamp = answer ? changedOf(answer) : -1;
        const was = mtimes.get(path);
        mtimes.set(path, stamp);
        // The first look only learns what is there: nothing that happened before this run is called a change.
        if (was === undefined || was === stamp) continue;
        if (boardFiles.has(path)) boardsChanged();
        if (answer && answer.dir) continue;
        const at = answer && stamp <= now && now - stamp <= POLL_TRUST_MS ? stamp : now;
        diskChange(path, at);
      }
    } finally {
      polling = false;
    }
  }

  /* ── the clock ── */

  function look(): void {
    looks++;
    const now = deps.now();
    if (boardsDue !== null && now >= boardsDue) { boardsDue = null; track(readBoards()); }
    // Which of the sessions that sent something to the background has main since seen end? Asked here, of main, every look.
    for (const session of [...background.keys()]) sessionEnded(session);
    track(decide());
    if (looks % POLL_EVERY === 0) track(poll());
    if (looks % PLAN_EVERY === 0) { plan(); prune(now); pollStale = true; }
  }

  return {
    start: () => {
      if (ticker !== null) return;
      ticker = deps.setTicker(look, SOURCES_LOOK_MS);
      track(readBoards());
    },
    stop: () => {
      if (ticker !== null) deps.clearTicker(ticker);
      ticker = null;
      for (const handle of watching.values()) handle.close();
      watching.clear();
      pending.clear();
    },
    agentAccesses,
    transcriptWritten,
    agentHeard,
    sessionEnded,
    activity: () => acts.map((a) => ({ from: a.from, to: a.to })),
    diskChange,
    boardsChanged,
    stats: () => ({
      watching: [...watching.keys()],
      unwatched: [...unwatched].map(([root, why]) => ({ root, why })),
      polled: pollList.length,
      pending: pending.size,
      yours: count.yours,
      agent: count.agent,
      unsure: count.unsure,
      background: background.size,
      placed: count.placed,
      dropped: count.dropped,
      nodes: bindings.length,
      unbound: count.unbound,
      skipped: count.skipped,
      notPlaces: count.notPlaces
    }),
    idle: async () => { while (inFlight.size) await Promise.all([...inFlight]); }
  };
}

/* ────────────────────────── the real ones ────────────────────────── */

/**
 * One native recursive watch on a folder of a local fixed disk: on Windows a single directory handle
 * for the whole tree, with no scan of it. It reports NAMES: nothing under the folder is opened or read.
 */
export function nativeWatch(root: string, changed: (path: string) => void, failed: (why: string) => void): { close(): void } | null {
  try {
    const watcher = fsWatch(root, { recursive: true, persistent: false }, (_event, filename) => {
      if (typeof filename === 'string' && filename) changed(`${root}/${filename}`);
    });
    watcher.on('error', (err: unknown) => {
      try { watcher.close(); } catch { /* already closed */ }
      failed((err as Error).message);
    });
    return { close: () => { try { watcher.close(); } catch { /* already closed */ } } };
  } catch {
    return null;
  }
}

/** What is at a path. Only "it is not there" is null: a path that will not be read is there, and a disk that failed says nothing. */
export async function diskStat(path: string): Promise<DiskAnswer> {
  // A bare `c:` is the drive's CURRENT folder to Windows, not its root.
  const target = /^[a-z]:$/i.test(path) ? `${path}/` : path;
  try {
    const st = await fsp.stat(target);
    // WHERE IT REALLY IS: `fs.promises.realpath` is the native one, so an 8.3 short name and a junction are followed as
    // the file system itself follows them. Could not be read: null, and then it is not confirmed as a place.
    let real: string | null = null;
    try { real = await fsp.realpath(target); } catch { real = null; }
    return { dir: st.isDirectory(), mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, real };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    // There, and not to be read (an App Execution Alias): where it really is cannot be read either.
    if (code === 'EACCES' || code === 'EPERM') return { dir: false, mtimeMs: 0, real: null };
    return undefined;
  }
}

let running: WorkbenchSources | null = null;
let stopRunning: (() => void) | null = null;
/** Agent accesses that arrived before the service started (the feed may start first): the newest few, handed over at start. */
const early: AgentAccess[] = [];
const EARLY_CAP = 512;

/**
 * THE AGENT FEED'S ENTRY. services/activity-feed.ts `consume` calls this with EVERY access it reads
 * from a transcript, before the scheduler picks which one reaches the centre and before any test of
 * where a path may be SHOWN: the scheduler drops most of a burst, and a write it dropped is still an
 * agent's write; a path that is never shown is still a sign of an agent at work.
 */
export function noteAgentAccesses(accesses: readonly AgentAccess[]): void {
  if (running) { running.agentAccesses(accesses); return; }
  // Only what will be used: a burst of reads must not push a write out of the few that are kept. (Every
  // access is a sign of work, but before this has started nothing is called his for ten minutes anyway.)
  for (const a of accesses) if (a && (a.action === 'edit' || a.action === 'write' || a.action === 'run')) early.push(a);
  if (early.length > EARLY_CAP) early.splice(0, early.length - EARLY_CAP);
}

/** A hook was heard from a session SkynetOS launched (index.ts, `ClaudeHooks.onEvent`): an agent is at work. */
export function noteAgentHeard(at: number = Date.now()): void {
  running?.agentHeard(at);
}

/**
 * IT DOES NOTHING, ON PURPOSE (2026-12-01). It used to mean "this session has ended: let go of what it sent to the
 * background", and it was called with a `SessionEnd` HOOK as well as with a session row that had exited. A hook is not
 * evidence (any process of his can post one), and a session that counted as gone no longer stood in the way of "no
 * agent active". So nothing is taken from a caller here any more, hook or not: the service asks MAIN, by itself, every
 * second, whether it saw each such session's process end (`processEnded`, services/session-manager.ts), and lets go
 * only on that. The name is kept so the two calls in index.ts still compile; both can be removed.
 */
export function noteAgentSessionEnded(session: string): void {
  void session;
}

/** Every stretch in which an agent was witnessed at work this run, for the "since you left" report. None before this has started. */
export function witnessedAgentActivity(): { from: number; to: number }[] {
  return running ? running.activity() : [];
}

/**
 * Start it for the app (index.ts, after the first paint; never in a smoke run). Everything it needs
 * is imported here and not at the top, so the rules above stay free of Electron.
 */
export async function startWorkbenchSources(): Promise<WorkbenchSources | null> {
  if (running) return running;
  try {
    return await startReal();
  } catch (err) {
    // Without it the map is what it was before: agents' touches, as the feed shows them. Nothing is called his.
    console.warn(`[workbench-sources] could not start (${(err as Error).message}): the map holds agents' touches only`);
    return null;
  }
}

async function startReal(): Promise<WorkbenchSources> {
  const [store, settings, watchers, boardStore, resolver, own, sessions] = await Promise.all([
    import('./globe-atlas-store.js'), import('./settings.js'), import('./watchers.js'), import('./board-store.js'), import('./target-resolver.js'),
    import('./own-writes.js'), import('./session-manager.js')
  ]);
  if (running) return running;
  const snapshots = normalisePath(join(boardStore.boardRoot(), '.snapshots'));
  /*
   * Which sessions are at work, by the NAMES of the transcripts being written: subagents' too, which
   * the feed does not read. Opened below, and again whenever it is asked for and is not there. With
   * no transcripts folder at all, no Claude Code session has run on this machine, and there is
   * nothing to see.
   */
  const projects = normalisePath(join(homedir(), '.claude', 'projects'));
  let transcripts: { close(): void } | null = null;
  let heard: ((project: string) => void) | null = null;
  const openTranscripts = (): boolean => {
    if (transcripts) return true;
    transcripts = nativeWatch(projects, (path) => {
      const key = normalisePath(path);
      if (!key.endsWith('.jsonl') || !key.startsWith(`${projects}/`)) return;
      const project = key.slice(projects.length + 1).split('/')[0];
      if (project) heard?.(project);
    }, () => { transcripts = null; });
    return transcripts !== null;
  };
  const sources = createWorkbenchSources({
    now: () => Date.now(),
    trustedRoots: () => settings.trustedRoots(),
    devRoots: () => settings.getSettings().devRoots,
    polled: (path) => watchers.usePolling(path),
    // Written by this program at every board edit (services/board-store.ts `snapshot`); and whatever else
    // main says it wrote, or keeps in its own stores (services/own-writes.ts): a board file, mail, the calendar.
    ours: (path, at) => path === snapshots || path.startsWith(`${snapshots}/`) || own.isOwnWrite(path, at),
    ownKnownFrom: () => own.ownWritesKnownFrom(),
    agentsSeen: () => openTranscripts() || !existsSync(projects),
    // WHAT MAIN ITSELF SAW (services/session-manager.ts): it holds a session for that conversation, and every one it holds
    // for it has ended (an exit code, a pid that is gone, a launch that failed). A conversation resumed in a new process is
    // not ended; one main never started is never known to be. No hook is asked.
    processEnded: (session) => {
      const rows = sessions.listSessions().filter((row) => row.claudeSessionId === session);
      return rows.length > 0 && rows.every((row) => row.state === 'exited' || row.state === 'error');
    },
    watch: nativeWatch,
    stat: diskStat,
    boards: async () => {
      const out: SourceBoard[] = [];
      for (const id of boardStore.listBoards()) {
        const file = boardStore.resolveBoardFile(id);
        if (!file) continue;
        const where = normalisePath(file);
        try {
          const parsed = JSON.parse(await fsp.readFile(file, 'utf8')) as { nodes?: unknown } | null;
          if (!parsed || !Array.isArray(parsed.nodes)) out.push({ id, file: where, error: 'IT HAS NO NODES' });
          else out.push({ id, file: where, nodes: parsed.nodes as SourceNode[] });
        } catch (err) {
          out.push({ id, file: where, error: (err as Error).message });
        }
      }
      return out;
    },
    boardDir: () => boardStore.boardRoot(),
    expand: (raw) => resolver.expandPath(raw),
    map: {
      has: (path) => store.onMap(path),
      paths: () => store.mapPaths(),
      roots: () => store.repoRoots(),
      agentWrite: (path, at) => { store.markAgentWrite(path, at); },
      ownChange: (path, at, claim) => store.markOwnChange(path, at, claim),
      disk: (path, disk) => store.noteDisk(path, disk),
      setNodes: (list) => store.setBoardNodes(list)
    },
    setTicker: (fn, ms) => setInterval(fn, ms),
    clearTicker: (handle) => clearInterval(handle as NodeJS.Timeout),
    log: (line) => console.log(`[workbench-sources] ${line}`)
  });
  running = sources;
  heard = (project) => sources.transcriptWritten(project);
  openTranscripts();
  sources.agentAccesses(early.splice(0));
  sources.start();
  // The board's own watcher, as it is: its events are changes seen on disk like any other.
  const offFiles = watchers.onFileChanged((event) => sources.diskChange(event.path));
  // A board edit main made FOR an agent (the MCP door) is an agent's change to that file: stamped as one, never as his.
  const offAgent = own.onAgentWrite((path, at) => sources.agentAccesses([{ path, action: 'write', at }]));
  stopRunning = () => { offFiles(); offAgent(); transcripts?.close(); transcripts = null; heard = null; sources.stop(); };
  return sources;
}

/** will-quit. */
export function stopWorkbenchSources(): void {
  stopRunning?.();
  stopRunning = null;
  running = null;
}
