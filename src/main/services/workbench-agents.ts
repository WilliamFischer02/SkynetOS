import { isCredentialPath } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import type { AgentState, AgentsReport } from '@shared/workbench-agents.js';
import {
  ENDED_KEEP_MS, agentsReportKey, believedClaims, buildAgents, hookReduce,
  type AgentsBuilt, type HookFact, type HookSession, type LaunchedFact, type SeenFact, type TouchFact
} from '@shared/workbench-agents-build.js';

/**
 * Which agent is where, and which one is waiting: main's side (docs/14-WORKBENCH-IDEAS § 9, § 10;
 * the contract: packages/shared/workbench-agents.ts; the rule: workbench-agents-build.ts).
 *
 * This module only GATHERS. Three things are already known about sessions, and it joins them:
 *
 *   - sessions SkynetOS itself started (services/session-manager.ts `listSessions()`), with the name
 *     the console's roster gives their node (`consoleRoster()`). The ones in a terminal the console
 *     holds report by hook (services/claude-hooks.ts) and are on time: `source: 'hook'`;
 *   - every session the activity feed has read a transcript line from (services/activity-feed.ts,
 *     `currentScene().sessions`): a session started outside SkynetOS is known this way alone, seconds
 *     late, and is marked `source: 'transcript'`. So is a session in its own window (a popout);
 *   - the paths a session touched, as the feed reads them from its transcript (`touched`).
 *
 * It answers nothing and reaches nowhere: no session is written to, stopped or started from here.
 * What it holds of a hook is a `HookSession` (ids, a state, a folder, a tool's name, times) and
 * nothing of any payload.
 *
 * WHO IS WHO IS MAIN'S OWN KNOWLEDGE, NEVER A HOOK'S (review 4, 2026-11-30). A hook's body names a
 * conversation and a folder, and the body is whatever was posted: one forged hook on one agent's
 * address naming another agent's conversation made two agents one orb, and a spoken brief for the
 * one was typed into the other. So:
 *   - a hook naming an id that is ANOTHER running session's (its row id, the conversation main
 *     launched it on, or the one its own hooks hold) is DROPPED as it arrives, counted, and said
 *     once in the log (`hook` answers false);
 *   - the conversation a hook names is believed only where that claim stands NOW
 *     (`believedClaims`, workbench-agents-build.ts): main's own word always wins;
 *   - `running()` is who runs and what the board calls each, from the session list and the roster
 *     alone: it is what a spoken name is resolved against (services/workbench-door.ts);
 *   - an id that more than one running session answers to is said to be so (`rowOf`), and is never
 *     chosen between;
 *   - a folder, from a hook or from a transcript, is where an orb sits only when it is not a
 *     credential store AND the admit gate says it is a place. With no gate, nothing is a place.
 *
 * WHEN A REPORT IS SENT. On change only, and at most one every `AGENTS_EMIT_MS` (four a second): a
 * hook, a touch or a poke is folded in at once when the last report SENT is older than that, else
 * when it is, so a wait shows the moment it is heard and a storm of hooks is four reports a second.
 * Looking is cheap and is held to one every `AGENTS_BUILD_MS`. Once a second it looks again by
 * itself, because time alone changes the answer (a transcript gone quiet, an ended session's ten
 * minutes). Nothing is built while nobody listens.
 *
 * No Electron import: everything outside is a dependency, so the tests run it with fakes.
 */

/** A session SkynetOS started: the fields of `SessionInfo` (packages/shared/ipc.ts) that are read. */
export interface LaunchedSession {
  id: string;
  boardId: string;
  nodeId: string;
  nodeName: string;
  mode: string;
  cwd: string;
  claudeSessionId: string | null;
  startedAt: string;
  state: 'starting' | 'running' | 'exited' | 'error';
}

/** A row of the console's roster: the fields of `ConsoleAgent` that are read. */
export interface RosterName { boardId: string; nodeId: string; name: string }

/** A session of the activity feed's: `HoloSession`, and its folder when the feed can give it. */
export interface FeedSession { id: string; lastSeen: number; cwd?: string }

export interface WorkbenchAgentsDeps {
  /** ms since epoch. */
  now(): number;
  /** Sessions SkynetOS started (`listSessions()`). */
  launched(): readonly LaunchedSession[];
  /** Every session the feed has seen lately (`currentScene().sessions`). */
  feed(): readonly FeedSession[];
  /** The console's roster (`consoleRoster()`). Read when a session is first seen, never per report. */
  roster(): readonly RosterName[];
  /** The trusted roots, normalised (`trustedRoots()`). A folder outside them is not shown. */
  trustedRoots(): readonly string[];
  /**
   * IS THIS A PLACE (services/path-admit.ts `admitPath`): under a trusted root, not a secret, and on
   * the disk or already on the map? A path an agent touched, and a folder a hook or a transcript
   * named, becomes where its orb sits only when this says so. ABSENT: no touch and no such folder
   * is ever shown (an orb then sits on the folder main itself launched its session in, or nowhere),
   * because a path nobody tested is not shown.
   */
  admit?(path: string): boolean;
  /** Is the hook endpoint listening (`ClaudeHooks.where() !== null`). */
  hooksListening(): boolean;
  /** A session has been gone its ten minutes: the endpoint may stop hearing it (`ClaudeHooks.forget`). */
  forget(session: string): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  log(line: string): void;
}

/** A launched session, as an id was found to name it. */
export interface Located { session: string; boardId: string; nodeId: string; console: boolean }

/** More than one session that runs answers to an id. It is said, and never chosen between. */
export interface ManySessions { many: number }

/** A session SkynetOS started that runs now, and the name the board gives its agent. Nothing a hook or a transcript said is in it. */
export interface RunningAgent {
  /** SkynetOS's own session row id. */
  session: string;
  boardId: string;
  nodeId: string;
  /** The agent's name as the board and the console show it. Absent: it has none, and cannot be spoken to by name. */
  name?: string;
  /** It runs in a terminal the console holds. */
  console: boolean;
}

export interface WorkbenchAgents {
  /**
   * A hook was heard (`ClaudeHooks.onEvent`). FALSE when it was dropped: it named, as its own
   * conversation, an id that is another running session's. Whoever passes on anything else a hook
   * said (index.ts) asks this first.
   */
  hook(fact: HookFact): boolean;
  /** The feed read tool calls from a transcript: which session touched which path, and when. */
  touched(accesses: readonly { session: string; path: string; at: number }[]): void;
  /** Something a dependency reads has changed: a session started or stopped, the feed's scene moved. */
  poke(): void;
  /** The report as it stands now, for a window that has just gone inside. Sends nothing. */
  current(): AgentsReport;
  /** Every report that differs from the last one sent, at most one every `AGENTS_EMIT_MS`. */
  onReport(listener: (report: AgentsReport) => void): () => void;
  /**
   * Which launched session an id names, for GO TO TERMINAL: an orb's id, a session row id, or a
   * conversation id (after a /clear an orb's id is a conversation the session list has never heard
   * of; `session` here is the row id it does know). Null for one SkynetOS did not start, AND when
   * more than one session that runs answers to it: this never picks. `rowOf` tells the two apart.
   */
  locate(id: string): Located | null;
  /**
   * The same question, with all three answers: the session's row id; `{ many }` when more than one
   * session that runs answers to the id (review 4: it used to be whichever was launched first);
   * null when none does. Whoever is about to act on an id refuses on `many`, in words.
   */
  rowOf(id: string): string | ManySessions | null;
  /**
   * WHO RUNS NOW, AND WHAT EACH IS CALLED: every session SkynetOS started that has not ended, with
   * the name the board gives its agent, read from the session list and the console's roster and
   * from nothing else. A spoken name is resolved against THIS (services/workbench-door.ts), so no
   * hook has a say in which session a brief goes to. Null when the session list could not be read.
   */
  running(): RunningAgent[] | null;
  /**
   * What the report says of a session NOW, by any of the same ids: the second witness that it is
   * waiting, for a deed that must not speak into a wait (workbench-deeds.ts `orbState`). Null when
   * it is not on the report. For an id more than one running session answers to: `waiting` if any
   * of them waits (a witness may refuse), else null (it cannot say which).
   */
  orbState(id: string): AgentState | null;
  /** How many touches and folders were refused as not a place, this run: a count, and nothing of what they were. */
  notPlaces(): number;
  /** How many hooks were dropped for naming another running session's id as their own, this run. */
  dropped(): number;
  stop(): void;
}

/** No two reports closer than this: four a second. */
export const AGENTS_EMIT_MS = 250;
/** No two looks closer than this, whether or not anything had changed. */
export const AGENTS_BUILD_MS = 50;
/** And with nothing arriving, it looks again this often: time alone changes the answer. */
export const AGENTS_LOOK_MS = 1000;
/** The newest touch is kept for this many sessions. */
const TOUCH_SESSIONS = 256;

interface Known {
  fact: LaunchedFact;
  boardId: string;
  nodeId: string;
}

const NOTE_NO_HOOKS = 'THE HOOK ENDPOINT IS NOT LISTENING — AGENTS ARE READ FROM THEIR TRANSCRIPTS, SECONDS LATE';
const NOTE_NO_SESSIONS = 'THE SESSION LIST COULD NOT BE READ — ONLY TRANSCRIPTS ARE SHOWN';
const NOTE_NO_FEED = 'THE TRANSCRIPT FEED COULD NOT BE READ — ONLY SESSIONS SKYNETOS STARTED ARE SHOWN';

export function createWorkbenchAgents(deps: WorkbenchAgentsDeps): WorkbenchAgents {
  const known = new Map<string, Known>();
  const hookSessions = new Map<string, HookSession>();
  const touches = new Map<string, TouchFact>();
  const listeners = new Set<(report: AgentsReport) => void>();
  let heard = false;
  let sentKey: string | null = null;
  let builtAt = -Infinity;
  let sentAt = -Infinity;
  let emitTimer: unknown = null;
  let lookTimer: unknown = null;
  let stopped = false;

  const under = (path: string, roots: readonly string[]): boolean => roots.some((root) => Boolean(root) && (path === root || path.startsWith(`${root}/`)));

  /** The folder main itself launched a session in: under a trusted root, and not a credential store. */
  const trustedFolder = (raw: unknown, roots: readonly string[]): string | undefined => {
    if (typeof raw !== 'string' || !raw) return undefined;
    const path = normalisePath(raw);
    return under(path, roots) && !isCredentialPath(path) ? path : undefined;
  };

  /** Touches and folders that were not places (outside the trusted roots, a secret, not on the disk): a number, and nothing of what they were. */
  let notPlaces = 0;
  /** Hooks dropped for naming another running session's id: a number, and nothing of what they named. */
  let droppedHooks = 0;
  let saidDropped = false;

  /**
   * A FOLDER SOMEBODY ELSE NAMED (a hook's `cwd`, a transcript's): where an orb may sit only when it
   * is under a trusted root, is not a credential store, AND the admit gate says it is a place
   * (review 4: `<home>/.ssh`, `<home>/.aws/credentials` and a folder that was never on the disk had
   * each become `AgentOrb.at` from one hook). The secret test comes first, so a secret is never even
   * asked about. With no gate, nothing is a place.
   */
  const namedFolder = (raw: unknown, roots: readonly string[]): string | undefined => {
    const path = trustedFolder(raw, roots);
    if (path === undefined) return undefined;
    let place = false;
    try { place = deps.admit?.(path) === true; } catch { place = false; }
    return place ? path : undefined;
  };

  /**
   * The sessions SkynetOS started, as the list has them NOW, folded into `known`. False when the
   * list could not be read (what was known is kept, and whoever asked is told).
   */
  const sync = (now: number, roots: readonly string[]): boolean => {
    let list: readonly LaunchedSession[] | null = null;
    try { list = deps.launched(); } catch (err) { deps.log(`the session list could not be read: ${(err as Error).message}`); }
    if (list) {
      let names: readonly RosterName[] | null = null;
      const present = new Set<string>();
      for (const s of list) {
        if (!s || typeof s.id !== 'string' || !s.id) continue;
        let k = known.get(s.id);
        // Only a session seen running is followed. A launch that failed never ran: it was nowhere.
        // And one first met already gone is left alone, or a session the list holds on to longer
        // than its ten minutes here would be met again as new and marked for ten more.
        if (!k && s.state !== 'starting' && s.state !== 'running') continue;
        present.add(s.id);
        if (!k) {
          if (names === null) {
            try { names = deps.roster(); } catch (err) { deps.log(`the roster could not be read: ${(err as Error).message}`); names = []; }
          }
          const started = Date.parse(s.startedAt);
          const fact: LaunchedFact = { session: s.id, console: s.mode === 'embedded', startedAt: Number.isFinite(started) ? started : now };
          if (s.claudeSessionId) fact.claude = s.claudeSessionId;
          if (s.nodeId) fact.node = s.nodeId;
          // The name the board gives the node. A session re-adopted after a restart is listed under
          // its node's ID in place of a name: that is not a name, and is not shown as one.
          const named = names.find((r) => r.boardId === s.boardId && r.nodeId === s.nodeId)?.name ?? (s.nodeName && s.nodeName !== s.nodeId ? s.nodeName : undefined);
          if (named) fact.label = named;
          const cwd = trustedFolder(s.cwd, roots);
          if (cwd) fact.cwd = cwd;
          k = { fact, boardId: s.boardId, nodeId: s.nodeId };
          known.set(s.id, k);
        }
        if (!k.fact.claude && s.claudeSessionId) k.fact.claude = s.claudeSessionId;
        // The list does not say WHEN it went: the moment it was first seen gone is the best there is.
        if ((s.state === 'exited' || s.state === 'error') && k.fact.endedAt === undefined) k.fact.endedAt = now;
      }
      for (const [id, k] of known) {
        if (!present.has(id) && k.fact.endedAt === undefined) k.fact.endedAt = now;
        if (k.fact.endedAt !== undefined && now - k.fact.endedAt > ENDED_KEEP_MS) {
          known.delete(id);
          hookSessions.delete(id);
          try { deps.forget(id); } catch { /* the endpoint has gone: nothing to forget */ }
        }
      }
    }
    // A hook session nothing lists, ended its ten minutes ago: let it go too.
    for (const [id, h] of hookSessions) {
      if (!known.has(id) && h.state === 'ended' && now - h.since > ENDED_KEEP_MS) {
        hookSessions.delete(id);
        try { deps.forget(id); } catch { /* as above */ }
      }
    }
    return list !== null;
  };

  const trusted = (): readonly string[] => {
    try { return deps.trustedRoots(); } catch { return []; }
  };

  /** What is known now, read from every dependency. Returns the note, when something could not be read. */
  const gather = (now: number): { launched: LaunchedFact[]; seen: SeenFact[]; note: string | undefined } => {
    const roots = trusted();
    let note: string | undefined = sync(now, roots) ? undefined : NOTE_NO_SESSIONS;

    const seen: SeenFact[] = [];
    try {
      for (const f of deps.feed()) {
        if (!f || typeof f.id !== 'string' || !f.id || typeof f.lastSeen !== 'number' || !Number.isFinite(f.lastSeen)) continue;
        const fact: SeenFact = { id: f.id, lastSeen: f.lastSeen };
        // A transcript's folder is what a file said: a place only when the gate says so.
        const cwd = namedFolder(f.cwd, roots);
        if (cwd) fact.cwd = cwd;
        seen.push(fact);
      }
    } catch (err) {
      deps.log(`the transcript feed could not be read: ${(err as Error).message}`);
      note = note ?? NOTE_NO_FEED;
    }

    let listening = false;
    try { listening = deps.hooksListening(); } catch { listening = false; }
    if (!listening) note = note ?? NOTE_NO_HOOKS;
    return { launched: [...known.values()].map((k) => k.fact), seen, note };
  };

  const built = (now: number): AgentsBuilt => {
    const { launched, seen, note } = gather(now);
    return buildAgents({
      now,
      launched,
      hooks: [...hookSessions.values()],
      seen,
      touches: [...touches.values()],
      heard,
      ...(note ? { note } : {})
    });
  };

  const build = (now: number): AgentsReport => built(now).report;

  const flush = (): void => {
    emitTimer = null;
    if (stopped || listeners.size === 0) return;
    const now = deps.now();
    builtAt = now;
    let report: AgentsReport;
    try { report = build(now); } catch (err) { deps.log(`the agents report could not be built: ${(err as Error).message}`); return; }
    const key = agentsReportKey(report);
    if (key === sentKey) return;
    sentKey = key;
    sentAt = now;
    for (const listener of listeners) {
      try { listener(report); } catch (err) { deps.log(`an agents listener failed: ${(err as Error).message}`); }
    }
  };

  /** Something changed, or may have: fold it in now if the last look is old enough, else when it is. */
  const mark = (): void => {
    if (stopped || listeners.size === 0 || emitTimer !== null) return;
    const wait = Math.max(sentAt + AGENTS_EMIT_MS, builtAt + AGENTS_BUILD_MS) - deps.now();
    if (wait <= 0) flush();
    else emitTimer = deps.setTimer(flush, wait);
  };

  const look = (): void => {
    lookTimer = null;
    if (stopped || listeners.size === 0) return;
    mark();
    lookTimer = deps.setTimer(look, AGENTS_LOOK_MS);
  };

  /** The conversation each session's hooks name, where that claim stands NOW (workbench-agents-build.ts). */
  const claims = (): Map<string, string> => believedClaims([...known.values()].map((k) => k.fact), [...hookSessions.values()]);

  /**
   * The launched session an id names: by its row id, by the conversation main launched it on, or by
   * the one its hooks name where that claim stands. THREE ANSWERS (review 4): the one session; `many`,
   * with every session that RUNS and answers to it, when there is more than one (it used to be
   * whichever was launched first, and that is how a brief reached the wrong agent); or null.
   * Of a launch that ended and one that runs on the same conversation, the one that runs. With none
   * running, the newest that ended: its ring is still shown, and whoever acts on it is told it has gone.
   */
  const find = (id: string): Known | { many: Known[] } | null => {
    if (typeof id !== 'string' || !id) return null;
    const believed = claims();
    const run: Known[] = [];
    let gone: Known | null = null;
    for (const k of known.values()) {
      if (k.fact.session !== id && k.fact.claude !== id && believed.get(k.fact.session) !== id) continue;
      if (k.fact.endedAt === undefined) run.push(k);
      else if (!gone || k.fact.startedAt > gone.fact.startedAt) gone = k;
    }
    if (run.length > 1) return { many: run };
    return run[0] ?? gone;
  };

  /**
   * IS THIS ID ANOTHER RUNNING SESSION'S: its row id, the conversation main launched it on, or the
   * one its own hooks hold. `session` is the one asking, and its own ids are its own.
   */
  const anothers = (session: string, id: string): boolean => {
    // Its own by main's word (its row, the conversation main launched it on): never another's, whoever else holds it.
    if (session === id || known.get(session)?.fact.claude === id) return false;
    for (const k of known.values()) {
      if (k.fact.session === session || k.fact.endedAt !== undefined) continue;
      if (k.fact.session === id || k.fact.claude === id) return true;
    }
    for (const h of hookSessions.values()) {
      if (h.session === session || h.claude !== id) continue;
      const k = known.get(h.session);
      if (k ? k.fact.endedAt === undefined : h.state !== 'ended') return true;
    }
    return false;
  };

  return {
    hook(fact) {
      if (stopped || !fact || typeof fact.session !== 'string' || !fact.session) return false;
      const had = hookSessions.get(fact.session);
      let taken = fact;
      /*
       * WHICH CONVERSATION IT SAYS IT IS (review 4). The id is in the body, and the body is whatever
       * was posted to this session's address. Claude Code does change it within one launch (a /clear,
       * a /resume, a compaction), so a NEW id is taken: unless it is another running session's. Then
       * the whole hook is dropped: counted, said once, and nothing of it kept. What main launched is
       * read afresh first when the id is new to this session, so a session started a moment ago is known.
       */
      if (fact.claude) {
        if (fact.claude !== had?.claude) sync(deps.now(), trusted());
        if (anothers(fact.session, fact.claude)) {
          droppedHooks++;
          if (!saidDropped) {
            saidDropped = true;
            deps.log('a hook named, as its own, a conversation that is another running session\'s: it was dropped; further ones are only counted');
          }
          return false;
        }
      }
      // The folder it names is a place, or it is not kept: asked only when it is not the one already held.
      if (fact.cwd !== undefined && fact.cwd !== had?.cwd) {
        if (namedFolder(fact.cwd, trusted()) === undefined) {
          notPlaces++;
          taken = { ...fact };
          delete taken.cwd;
        }
      }
      heard = true;
      hookSessions.set(fact.session, hookReduce(had, taken));
      mark();
      return true;
    },
    touched(accesses) {
      if (stopped) return;
      let any = false;
      let roots: readonly string[] | null = null;
      for (const a of accesses) {
        if (!a || typeof a.session !== 'string' || !a.session || typeof a.path !== 'string' || !a.path) continue;
        if (typeof a.at !== 'number' || !Number.isFinite(a.at)) continue;
        const had = touches.get(a.session);
        if (had && had.at > a.at) continue;
        /*
         * WHERE AN ORB SITS IS A PLACE, OR NOTHING (2026-11-30, after a review: a path outside every
         * trusted root, and a quoted `sed` expression read as a path, had each become `AgentOrb.at`).
         * Under a trusted root and not a secret, asked HERE whatever the feed asked before; and one the
         * disk confirms (`deps.admit`). A touch that is not a place is counted and dropped: the orb
         * stays where it last really was.
         */
        const path = normalisePath(a.path);
        if (roots === null) { try { roots = deps.trustedRoots().map(normalisePath); } catch { roots = []; } }
        let place = false;
        try { place = under(path, roots) && !isCredentialPath(path) && deps.admit?.(path) === true; } catch { place = false; }
        if (!place) { notPlaces++; continue; }
        // Newest last, so the session that has been quiet longest is the one that gives way.
        touches.delete(a.session);
        touches.set(a.session, { session: a.session, path, at: a.at });
        any = true;
      }
      while (touches.size > TOUCH_SESSIONS) {
        const oldest = touches.keys().next().value;
        if (oldest === undefined) break;
        touches.delete(oldest);
      }
      if (any) mark();
    },
    poke: mark,
    current: () => build(deps.now()),
    onReport(listener) {
      listeners.add(listener);
      if (!stopped && lookTimer === null) {
        // The first to listen is told how things stand at once. A later one asks with `current()`.
        mark();
        lookTimer = deps.setTimer(look, AGENTS_LOOK_MS);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        if (lookTimer !== null) { deps.clearTimer(lookTimer); lookTimer = null; }
        if (emitTimer !== null) { deps.clearTimer(emitTimer); emitTimer = null; }
        // Whoever listens next is told everything, at once: nothing is assumed to have been seen.
        sentKey = null;
        sentAt = -Infinity;
        builtAt = -Infinity;
      };
    },
    locate(id) {
      sync(deps.now(), trusted());
      const found = find(id);
      if (!found || 'many' in found) return null;
      return { session: found.fact.session, boardId: found.boardId, nodeId: found.nodeId, console: found.fact.console };
    },
    rowOf(id) {
      sync(deps.now(), trusted());
      const found = find(id);
      if (!found) return null;
      return 'many' in found ? { many: found.many.length } : found.fact.session;
    },
    running() {
      if (!sync(deps.now(), trusted())) return null;
      const out: RunningAgent[] = [];
      for (const k of known.values()) {
        if (k.fact.endedAt !== undefined) continue;
        out.push({ session: k.fact.session, boardId: k.boardId, nodeId: k.nodeId, console: k.fact.console, ...(k.fact.label ? { name: k.fact.label } : {}) });
      }
      return out;
    },
    orbState(id) {
      if (typeof id !== 'string' || !id) return null;
      let now: AgentsBuilt;
      try { now = built(deps.now()); } catch { return null; }
      const found = find(id);
      // Not one SkynetOS started: a session read from its transcript goes by its own id.
      if (!found) return now.report.orbs.find((o) => o.id === id)?.state ?? null;
      if ('many' in found) return found.many.some((k) => now.orbOf.get(k.fact.session)?.state === 'waiting') ? 'waiting' : null;
      return now.orbOf.get(found.fact.session)?.state ?? null;
    },
    notPlaces: () => notPlaces,
    dropped: () => droppedHooks,
    stop() {
      stopped = true;
      if (lookTimer !== null) { deps.clearTimer(lookTimer); lookTimer = null; }
      if (emitTimer !== null) { deps.clearTimer(emitTimer); emitTimer = null; }
      listeners.clear();
    }
  };
}

/* What index.ts, ipc.ts and the activity feed call. One for the app, made by index.ts. */

let agents: WorkbenchAgents | null = null;
let deliver: ((report: AgentsReport) => void) | null = null;
let stopListening: (() => void) | null = null;

/**
 * `deliver` is handed every report while the globe is inside: index.ts sends it to the JARVIS window
 * alone (`workbench:agents`) and shows it to the wrist (services/workbench-ticks.ts).
 */
export function initWorkbenchAgents(deps: WorkbenchAgentsDeps, onReport: (report: AgentsReport) => void): WorkbenchAgents {
  stopListening?.();
  stopListening = null;
  agents = createWorkbenchAgents(deps);
  deliver = onReport;
  return agents;
}

/** The one made by `initWorkbenchAgents`, or null before it: for a deed's and a "tell"'s second witness, and the since report's names. */
export function workbenchAgents(): WorkbenchAgents | null {
  return agents;
}

/**
 * THE ACTIVITY FEED'S ENTRY (services/activity-feed.ts `consume`, with every access it reads from a
 * transcript): which session touched which path, so an orb sits where its agent last worked.
 */
export function noteAgentTouches(accesses: readonly { session: string; path: string; at: number }[]): void {
  agents?.touched(accesses);
}

/**
 * The globe went inside or came out (`hologram:setWorkbench` answered; the window closed; the page
 * went). Inside: reports are built and delivered, the first at once; asked again while inside (a page
 * that reloaded has lost what it had), the report as it stands is delivered again. Outside: nothing
 * is built and nothing is sent.
 */
export function workbenchAgentsFollow(on: boolean): void {
  const service = agents;
  const send = deliver;
  if (!service || !send) return;
  if (!on) {
    stopListening?.();
    stopListening = null;
    return;
  }
  if (stopListening) {
    try { send(service.current()); } catch { /* a window that has gone takes nothing */ }
    return;
  }
  stopListening = service.onReport(send);
}

