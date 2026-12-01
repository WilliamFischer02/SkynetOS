/**
 * The agents report, built: from what a session's hooks said and what is already known about
 * sessions, to the `AgentsReport` the window draws (the contract: workbench-agents.ts;
 * docs/14-WORKBENCH-IDEAS § 9 Session orbs and hallmarks, § 10 The waiting mark).
 *
 * Pure and timerless: time arrives as `now`, facts arrive as arguments, nothing here reads a disk,
 * a socket or a clock. Main owns those (src/main/services/claude-hooks.ts hears the hooks;
 * src/main/services/workbench-agents.ts gathers the facts and calls this).
 *
 * THE RULE THAT DOES NOT MOVE: this report SHOWS a wait and NEVER answers one. Nothing below, and
 * nothing in a `HookFact`, can approve, deny or type into an agent's prompt: a fact is a session id,
 * an event's name from a closed list, a folder under a trusted root, a tool's NAME, and a time.
 *
 * AND A HOOK NEVER SAYS WHO IS WHO (review 4, 2026-11-30). Which session a hook is from is the
 * address it was posted to. What its BODY says of which conversation that is, is a claim
 * (`believedClaims`): no hook can give one running session the id of another, so two agents that
 * run are always two orbs, each under its own name.
 *
 * WHICH HOOKS, AND WHY (Claude Code's hooks reference, read 2026-11-30 against 2.1.332):
 *
 *   No decision is read from these at all       Notification, StopFailure, SessionEnd
 *   A decision COULD be returned, and never is  UserPromptSubmit, PreToolUse, PermissionRequest,
 *                                               PostToolUse, PostToolUseFailure, Stop
 *
 * The second row is asked for only where the first cannot say it on time:
 *   PermissionRequest   the instant a permission prompt appears. Its Notification comes about six
 *                       seconds later (measured, packages/shared/agent-state.ts); that one is kept
 *                       as the net under it.
 *   PreToolUse          ONLY for the two tools that are themselves a question to William
 *                       (`AskUserQuestion`, `ExitPlanMode`), by the hook's own matcher. This endpoint
 *                       is never asked about a tool that does something.
 *   PostToolUse(Failure) the tool ran, so whatever was waited on has been answered: the wait clears
 *                       "the moment a result arrives" (§ 10).
 *   UserPromptSubmit, Stop   a turn's two edges: working, and at rest.
 * `SessionStart` is not here: Claude Code does not send it to an http hook.
 */
import { hash32 } from './globe-atlas.js';
import { normalisePath } from './usage.js';
import {
  AGENTS_MAX, AGENTS_VERSION, HALLMARKS,
  type AgentOrb, type AgentState, type AgentWait, type AgentsReport
} from './workbench-agents.js';

/* ────────────────────────── what is asked of a session, and what is kept ────────────────────────── */

/** The hook events a session SkynetOS launches reports to the Workbench. A closed list. */
export const WB_HOOK_EVENTS = [
  'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure',
  'Notification', 'Stop', 'StopFailure', 'SessionEnd'
] as const;
export type WbHookEvent = (typeof WB_HOOK_EVENTS)[number];

/** Tools that are a question to William rather than work. `PreToolUse` is asked for these alone. */
export const WB_ASKING_TOOLS = ['AskUserQuestion', 'ExitPlanMode'] as const;

/** The notification types that say something about a wait. The rest are never sent here. */
export const WB_NOTICE_TYPES = [
  'permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog',
  'elicitation_complete', 'elicitation_response', 'agent_needs_input'
] as const;
export type WbNotice = (typeof WB_NOTICE_TYPES)[number];

/**
 * The hook's own `matcher` for the events that have one, so Claude Code does not send what is not
 * wanted. Each is a list of exact names (letters, digits, `_` and `|` only: never read as a regular
 * expression). `SessionEnd` leaves out `clear` and `resume`: after those the same process goes on
 * with another conversation, and it has not ended.
 */
export const WB_HOOK_MATCHERS: Readonly<Partial<Record<WbHookEvent, string>>> = {
  PreToolUse: WB_ASKING_TOOLS.join('|'),
  Notification: WB_NOTICE_TYPES.join('|'),
  SessionEnd: 'logout|prompt_input_exit|other'
};

/** An event's name as it is KEPT: a notification carries its type, from the closed list above. */
export type HookEventName = WbHookEvent | `Notification:${WbNotice}`;

/**
 * ALL that is kept of one hook: a session id, an event name, a folder, a tool's name, a time.
 * Never tool input, never a prompt, never a message, never a path outside the trusted roots.
 */
export interface HookFact {
  /** SkynetOS's own session row id, from the address the hook was posted to (never from its body). */
  session: string;
  event: HookEventName;
  /** ms since epoch: main's clock when it arrived. */
  at: number;
  /**
   * Claude Code's conversation id (`session_id`), when the body could be read. FROM THE BODY, so it
   * is a claim and not a fact: whether it stands is `believedClaims`' to say (review 4).
   */
  claude?: string;
  /**
   * The working folder, normalised, and only when it lies under a trusted root and is not a
   * credential store. Also from the body: whoever shows it asks the disk first (the admit gate).
   */
  cwd?: string;
  /** The tool's NAME ("Bash", "Edit"). */
  tool?: string;
}

/** The keys a `HookFact` may have. A test holds the endpoint to exactly these. */
export const HOOK_FACT_KEYS: readonly (keyof HookFact)[] = ['session', 'event', 'at', 'claude', 'cwd', 'tool'];

/* ────────────────────────── one session, as its hooks told it ────────────────────────── */

export interface HookSession {
  /** SkynetOS's session row id. */
  session: string;
  /**
   * Claude Code's conversation id, the newest one a hook named. A CLAIM, and no more: the body of a
   * hook is whatever was posted to this session's address. Whether it stands is `believedClaims`'.
   */
  claude?: string;
  cwd?: string;
  state: AgentState;
  /** ms since epoch: when `state` was entered. */
  since: number;
  /** ms since epoch: the newest hook. */
  heard: number;
  /** Present exactly when `state` is 'waiting'. */
  wait?: AgentWait;
}

const ASKING = new Set<string>(WB_ASKING_TOOLS);

function enter(s: HookSession, state: AgentState, at: number): HookSession {
  const next: HookSession = { ...s, state, since: s.state === state ? s.since : at };
  delete next.wait;
  return next;
}

/**
 * A wait begins. The SAME wait told again (the same kind, and the same tool as far as either telling
 * names one) keeps the time of its first telling and gains the tool's name if it lacked it; anything
 * else is a new wait, from now.
 */
function waiting(s: HookSession, kind: AgentWait['kind'], tool: string | undefined, at: number): HookSession {
  const had = s.state === 'waiting' ? s.wait : undefined;
  const again = had !== undefined && had.kind === kind && (tool === undefined || had.tool === undefined || had.tool === tool);
  const wait: AgentWait = { since: again ? had.since : at, kind };
  const name = tool ?? (again ? had.tool : undefined);
  if (name !== undefined) wait.tool = name;
  return { ...s, state: 'waiting', since: s.state === 'waiting' ? s.since : at, wait };
}

function kindFor(tool: string | undefined): AgentWait['kind'] {
  return tool === 'AskUserQuestion' ? 'question' : 'permission';
}

/**
 * One hook, folded into what is known of its session. The console's own rule
 * (`agentReduce`, agent-state.ts) in the Workbench's four states, so a tab and an orb agree:
 *
 *   UserPromptSubmit                      working
 *   PreToolUse of an asking tool          waiting (a question; a plan is a permission)
 *   PermissionRequest                     waiting, with the tool's name
 *   Notification: permission_prompt       waiting, if it was not already (the net, six seconds late)
 *   Notification: an elicitation opened,  waiting for input, if it was not already waiting
 *     or an agent needs input
 *   Notification: an elicitation closed   working, if that was what it waited for
 *   PostToolUse, PostToolUseFailure       working: the tool ran, the wait is over
 *   Stop, StopFailure                     idle
 *   SessionEnd                            ended
 *
 * Known limit, the console's too: tools run in parallel, and the result of ANOTHER tool clears a
 * wait that is still on screen. The permission notification raises it again about six seconds on.
 * An event after `ended` is evidence of life and is believed.
 */
export function hookReduce(prev: HookSession | undefined, fact: HookFact): HookSession {
  const base: HookSession = prev ?? { session: fact.session, state: 'unknown', since: fact.at, heard: fact.at };
  const s: HookSession = { ...base, heard: Math.max(base.heard, fact.at) };
  if (fact.claude) s.claude = fact.claude;
  if (fact.cwd) s.cwd = fact.cwd;
  const at = fact.at;
  switch (fact.event) {
    case 'UserPromptSubmit':
      return enter(s, 'working', at);
    case 'PreToolUse':
      if (fact.tool && ASKING.has(fact.tool)) return waiting(s, kindFor(fact.tool), fact.tool, at);
      // Anything else here is a tool about to run: a sign of work, never the end of a wait.
      return s.state === 'waiting' ? s : enter(s, 'working', at);
    case 'PermissionRequest':
      return waiting(s, kindFor(fact.tool), fact.tool, at);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return enter(s, 'working', at);
    case 'Notification:permission_prompt':
      return s.state === 'waiting' ? s : waiting(s, 'permission', undefined, at);
    case 'Notification:elicitation_dialog':
    case 'Notification:elicitation_url_dialog':
    case 'Notification:agent_needs_input':
      return s.state === 'waiting' ? s : waiting(s, 'input', undefined, at);
    case 'Notification:elicitation_complete':
    case 'Notification:elicitation_response':
      return s.state === 'waiting' && s.wait?.kind === 'input' ? enter(s, 'working', at) : s;
    case 'Notification':
      // Its type could not be read: a sign of life and nothing more.
      return s;
    case 'Stop':
    case 'StopFailure':
      return enter(s, 'idle', at);
    case 'SessionEnd':
      return enter(s, 'ended', at);
  }
}

/* ────────────────────────── the hallmark ────────────────────────── */

/**
 * The hallmark for a key: one of `HALLMARKS`, the same for the same key on every run and machine.
 *
 * The TOP bits of the path hash (FNV-1a), not its remainder: the low four bits of FNV-1a depend only
 * on the low four bits of each character, so `% 16` cannot tell `u1` from `uq` or `a` from `1`.
 * Over the nineteen `agent.code` nodes on the boards (2026-11-30) this gives 12 of the 16 signs, no
 * sign to more than three agents; chance gives 11.3 and 3.4 (test/workbench-agents.test.ts measures
 * it from the board files themselves).
 */
export function hallmarkOfKey(key: string): number {
  return Math.min(HALLMARKS - 1, Math.floor((hash32(key) / 0x1_0000_0000) * HALLMARKS));
}

/** From the node id when there is one, else the label, else the session id (the contract's order). */
export function hallmarkOf(who: { node?: string | undefined; label?: string | undefined; id: string }): number {
  return hallmarkOfKey(who.node || who.label || who.id);
}

/* ────────────────────────── the facts, and the report ────────────────────────── */

/** A session SkynetOS itself started (services/session-manager.ts), as little of it as is needed. */
export interface LaunchedFact {
  /** SkynetOS's session row id. */
  session: string;
  /** Claude Code's conversation id, as the launch recorded it. */
  claude?: string;
  /** Board node id. */
  node?: string;
  /** The agent's name as the board and the console show it. */
  label?: string;
  /** Its working folder, normalised, and only when under a trusted root. */
  cwd?: string;
  /** It runs in a terminal the console holds: it has a tab. */
  console: boolean;
  /** ms since epoch. */
  startedAt: number;
  /** ms since epoch when its process was seen to be gone. Absent while it runs. */
  endedAt?: number;
}

/** A session the activity feed has read a transcript line from (holo-sessions.ts `recentSessions`). */
export interface SeenFact {
  /** Claude Code's conversation id. */
  id: string;
  /** ms since epoch of its newest transcript line. */
  lastSeen: number;
  /** Its working folder, normalised, and only when under a trusted root. */
  cwd?: string;
}

/** A path a session touched, as the feed read it from a transcript (activity-events.ts). */
export interface TouchFact {
  /** Claude Code's conversation id. */
  session: string;
  /** Normalised as `WorldEntry.path`. */
  path: string;
  /** ms since epoch. */
  at: number;
}

export interface AgentsInput {
  now: number;
  launched: readonly LaunchedFact[];
  hooks: readonly HookSession[];
  seen: readonly SeenFact[];
  touches: readonly TouchFact[];
  /** Has any hook been heard this run. */
  heard: boolean;
  /** One line, when a source could not be read. */
  note?: string;
}

/**
 * Without hooks, "wrote a line lately" is all that is known (§ 9 Risk): a session whose transcript
 * moved within this long is working; after it, it is `unknown` (the window says QUIET, never IDLE or
 * DONE), because an ended session and a thinking one look the same from here.
 */
export const TRANSCRIPT_WORKING_MS = 60_000;

/** An ended session keeps its place this long: "leaves a ring for ten minutes" (§ 9). */
export const ENDED_KEEP_MS = 10 * 60_000;

const RANK: Readonly<Record<AgentState, number>> = { waiting: 0, working: 1, idle: 2, ended: 2, unknown: 2 };

interface Ranked {
  orb: AgentOrb;
  /** The newest touch, or failing that the newest thing heard of it: what "newest" sorts by. */
  recency: number;
  /** What breaks a tie between two of one id and one recency, so the order facts arrive in never does: the row id, or the conversation's. */
  key: string;
}

/* ────────────────────────── whose a conversation is ────────────────────────── */

/**
 * WHICH CONVERSATION A SESSION IS ON, AS FAR AS ITS HOOKS MAY SAY (review 4, 2026-11-30).
 *
 * A hook's body names a conversation (`session_id`), and the body is whatever was posted to that
 * session's address: the address is in the session's own settings file, where any process of
 * William's can read it and the session itself can. Until this, the newest id a hook named WAS the
 * session's conversation, whoever's it was. One forged hook on ALPHA's address naming BRAVO's
 * conversation gave both one id: one orb was dropped, and "the session of that id" was whichever
 * launch came first, so a spoken brief for the one was typed into the other.
 *
 * So what a hook names is a CLAIM, and it stands only where nothing main knows for itself, and no
 * other session that runs, says otherwise:
 *
 *   MAIN'S OWN WORD WINS. The ids main itself gave a session that runs (its row id, and the
 *   conversation it launched it on: `--session-id` or `--resume`, services/launch-args.ts) are
 *   that session's. Another session's hook naming one of them is believed by nobody, whenever it
 *   was heard: before that launch, or after.
 *   A CLAIM TWO RUNNING SESSIONS BOTH MAKE is believed for neither. Main cannot tell which is true,
 *   and says nothing rather than pick. (services/workbench-agents.ts drops the second such hook as
 *   it arrives, so this is the net under that.)
 *   A SESSION THAT HAS ENDED holds no id against one that runs.
 *
 * A claim that stands is how an orb follows its session through a /clear, a /resume or a
 * compaction, when Claude Code itself moves to a conversation the session list has never heard of.
 *
 * Returns the conversation each session's hooks claim, for the sessions whose claim stands. Pure:
 * the same answer whatever order the facts come in.
 */
export function believedClaims(launched: readonly LaunchedFact[], hooks: readonly HookSession[]): Map<string, string> {
  const listed = new Map<string, LaunchedFact>();
  for (const l of launched) { if (!listed.has(l.session)) listed.set(l.session, l); }
  const told = new Map<string, HookSession>();
  for (const h of hooks) told.set(h.session, h);
  const runs = (h: HookSession): boolean => {
    const l = listed.get(h.session);
    return l ? l.endedAt === undefined : h.state !== 'ended';
  };
  const add = (into: Map<string, Set<string>>, id: string, session: string): void => {
    const had = into.get(id);
    if (had) had.add(session); else into.set(id, new Set([session]));
  };
  /** Main's own word: an id, and the running sessions it gave that id to. */
  const mine = new Map<string, Set<string>>();
  for (const l of listed.values()) {
    if (l.endedAt !== undefined) continue;
    add(mine, l.session, l.session);
    if (l.claude) add(mine, l.claude, l.session);
  }
  /** What the hooks of sessions that run claim. */
  const claimed = new Map<string, Set<string>>();
  for (const h of told.values()) { if (h.claude && runs(h)) add(claimed, h.claude, h.session); }
  const another = (holders: Set<string> | undefined, session: string): boolean => {
    if (!holders) return false;
    for (const holder of holders) { if (holder !== session) return true; }
    return false;
  };
  const believed = new Map<string, string>();
  for (const h of told.values()) {
    const id = h.claude;
    if (!id) continue;
    const owners = mine.get(id);
    if (another(owners, h.session)) continue;
    // Its own by main's word: no other session's claim can take it away.
    if (!owners?.has(h.session) && another(claimed.get(id), h.session)) continue;
    believed.set(h.session, id);
  }
  return believed;
}

/** The report, and which orb stands for each session main knows by its own row id. */
export interface AgentsBuilt {
  report: AgentsReport;
  /**
   * SkynetOS's session row id to the orb that stands for it, BEFORE the cap. A launch that ended and
   * was started again on the same conversation is shown as the one that runs: both rows give that orb.
   */
  orbOf: ReadonlyMap<string, AgentOrb>;
}

/**
 * The report. Each launched session is one orb, joined to its hooks (by row id) and to the feed (by
 * conversation id); each remaining session the feed has seen is one orb read from its transcript.
 *
 *   id       the conversation it is on: what its hooks claim when that claim stands
 *            (`believedClaims`), else the one main launched it on, else its row id. TWO SESSIONS
 *            THAT RUN ARE NEVER ONE ORB (review 4): no hook can give one the id of another.
 *   state    launched and gone: ended (the session list says so, not a hook: a conversation can
 *            close while its terminal lives on, and that is at rest). Else what its hooks say. Else,
 *            from the transcript alone: working while it writes, unknown after
 *            `TRANSCRIPT_WORKING_MS`. Never a guess at a wait.
 *   at       the newest path it touched; with none on record, its folder, and then no `atSince`.
 *   heardAt  the newest thing heard from it by any route (its newest hook, its newest transcript
 *            line); absent when nothing was. It lets the window say how long it has been quiet.
 *   order    waiting, then working, then the rest; newest first inside each; the id breaks a tie.
 *   hooks    'off' until a hook has been heard; 'on' when every session that has not ended reports
 *            by hook; 'partial' otherwise. Counted before the cap.
 */
export function buildAgentsReport(input: AgentsInput): AgentsReport {
  return buildAgents(input).report;
}

export function buildAgents(input: AgentsInput): AgentsBuilt {
  const { now } = input;
  const hooks = new Map<string, HookSession>();
  for (const h of input.hooks) hooks.set(h.session, h);
  const believed = believedClaims(input.launched, input.hooks);
  /** How many sessions that run main itself launched on a conversation. More than one, and it names neither. */
  const launchedOn = new Map<string, number>();
  {
    const counted = new Set<string>();
    for (const l of input.launched) {
      if (counted.has(l.session)) continue;
      counted.add(l.session);
      if (l.claude && l.endedAt === undefined) launchedOn.set(l.claude, (launchedOn.get(l.claude) ?? 0) + 1);
    }
  }
  const seen = new Map<string, SeenFact>();
  for (const s of input.seen) {
    const had = seen.get(s.id);
    if (s.id && (!had || s.lastSeen > had.lastSeen)) seen.set(s.id, s);
  }
  const touched = new Map<string, TouchFact>();
  for (const t of input.touches) {
    const had = touched.get(t.session);
    if (t.session && t.path && (!had || t.at >= had.at)) touched.set(t.session, t);
  }
  const taken = new Set<string>();
  const out: Ranked[] = [];

  const place = (orb: AgentOrb, ids: readonly string[], cwd: string | undefined): number => {
    let touch: TouchFact | undefined;
    for (const id of ids) {
      const t = touched.get(id);
      if (t && (!touch || t.at > touch.at)) touch = t;
    }
    if (touch) { orb.at = normalisePath(touch.path); orb.atSince = touch.at; return touch.at; }
    if (cwd) orb.at = normalisePath(cwd);
    return 0;
  };

  const launchedIds = new Set<string>();
  /** Each session main knows by a row id, and the orb made for it. */
  const made: [string, Ranked][] = [];
  /** The ids of the orbs that run. No two of them are ever the same. */
  const running = new Set<string>();
  const one = (l: LaunchedFact | undefined, h: HookSession | undefined): void => {
    const session = l?.session ?? h!.session;
    // The conversation its hooks claim, ONLY where that claim stands; and the one main launched it on.
    const claim = believed.get(session);
    const ids = [...new Set([claim, l?.claude].filter((x): x is string => Boolean(x)))];
    let lastSeen = 0;
    for (const id of ids) {
      taken.add(id);
      lastSeen = Math.max(lastSeen, seen.get(id)?.lastSeen ?? 0);
    }
    // A transcript is never shown under a row id of main's own.
    taken.add(session);
    // For a session that is listed, its PROCESS says when it has ended: the list is the authority.
    const endedAt = l ? l.endedAt : h?.state === 'ended' ? h.since : undefined;
    if (endedAt !== undefined && now - endedAt > ENDED_KEEP_MS) return;
    let state: AgentState;
    if (endedAt !== undefined) state = 'ended';
    // Its conversation closed and its terminal is still there (a /clear, or the moment before it exits): at rest.
    else if (h?.state === 'ended') state = 'idle';
    else if (h && h.state !== 'unknown') state = h.state;
    else state = lastSeen > 0 && now - lastSeen <= TRANSCRIPT_WORKING_MS ? 'working' : 'unknown';
    let id = claim ?? l?.claude ?? session;
    if (state !== 'ended') {
      // One conversation, launched twice and both running, or an id already an orb's that runs: this
      // one goes by the id that is only its own. (Neither can be made to happen by a hook.)
      if ((!claim && l?.claude && (launchedOn.get(l.claude) ?? 0) > 1) || running.has(id)) id = session;
      running.add(id);
    }
    taken.add(id);
    const orb: AgentOrb = { id, hallmark: 0, state, source: h ? 'hook' : 'transcript' };
    if (l?.label) orb.label = l.label;
    if (l?.node) orb.node = l.node;
    orb.hallmark = hallmarkOf(orb);
    if (state === 'waiting' && h?.wait) orb.wait = { ...h.wait };
    if (l?.console) orb.console = true;
    // The last thing heard from it by any route: a hook, or a line in its transcript. Absent: nothing was.
    const heardAt = Math.max(h?.heard ?? 0, lastSeen);
    if (heardAt > 0) orb.heardAt = heardAt;
    const touchAt = place(orb, ids, h?.cwd ?? l?.cwd);
    const ranked: Ranked = { orb, recency: touchAt || Math.max(h?.heard ?? 0, lastSeen, l?.startedAt ?? 0), key: session };
    out.push(ranked);
    made.push([session, ranked]);
  };

  for (const l of input.launched) {
    if (launchedIds.has(l.session)) continue;
    launchedIds.add(l.session);
    one(l, hooks.get(l.session));
  }
  // A hook from a session nothing lists yet: it is real (only sessions SkynetOS launched are heard).
  for (const h of hooks.values()) if (!launchedIds.has(h.session)) one(undefined, h);

  for (const s of seen.values()) {
    if (taken.has(s.id)) continue;
    const state: AgentState = now - s.lastSeen <= TRANSCRIPT_WORKING_MS ? 'working' : 'unknown';
    const orb: AgentOrb = { id: s.id, hallmark: hallmarkOf({ id: s.id }), state, source: 'transcript' };
    if (s.lastSeen > 0) orb.heardAt = s.lastSeen;
    const touchAt = place(orb, [s.id], s.cwd);
    out.push({ orb, recency: touchAt || s.lastSeen, key: s.id });
  }

  /*
   * One orb an id. A chip stopped and started again resumes the SAME conversation, so for ten
   * minutes the launch that ended and the one that runs share an id: the one that has not ended is
   * the agent, and of two alike the newer. Only an ENDED orb is ever folded away here: no two that
   * run have one id (above), so two agents that run are always two orbs.
   */
  const byId = new Map<string, Ranked>();
  for (const r of out) {
    const had = byId.get(r.orb.id);
    const better = !had
      || (had.orb.state === 'ended' && r.orb.state !== 'ended')
      || ((had.orb.state === 'ended') === (r.orb.state === 'ended') && (r.recency > had.recency || (r.recency === had.recency && r.key < had.key)));
    if (better) byId.set(r.orb.id, r);
  }
  const ranked = [...byId.values()];
  ranked.sort((a, b) => RANK[a.orb.state] - RANK[b.orb.state] || b.recency - a.recency || (a.orb.id < b.orb.id ? -1 : a.orb.id > b.orb.id ? 1 : 0));

  let live = 0;
  let byHook = 0;
  for (const { orb } of ranked) {
    if (orb.state === 'ended') continue;
    live++;
    if (orb.source === 'hook') byHook++;
  }
  const report: AgentsReport = {
    v: AGENTS_VERSION,
    at: now,
    orbs: ranked.slice(0, AGENTS_MAX).map((r) => r.orb),
    hooks: !input.heard ? 'off' : live === byHook ? 'on' : 'partial'
  };
  if (input.note) report.note = input.note;
  const orbOf = new Map<string, AgentOrb>();
  for (const [session, r] of made) {
    const stands = byId.get(r.orb.id);
    if (stands) orbOf.set(session, stands.orb);
  }
  return { report, orbOf };
}

/**
 * `heardAt` moves with every hook and every line of a transcript. Sent each time, it would be a report
 * for a hook that changed nothing anyone can see. So for the question "does this report say anything
 * new" it is read to this coarseness: what the window says from it ("QUIET 3 MIN") is then never more
 * than this far behind the truth, and a session heard from steadily costs one report this often.
 */
export const HEARD_COARSE_MS = 15_000;

/** The report with its clock taken out (and `heardAt` at `HEARD_COARSE_MS`): two reports with the same key say the same thing. */
export function agentsReportKey(report: AgentsReport): string {
  return JSON.stringify({
    ...report,
    at: 0,
    orbs: report.orbs.map((o) => (o.heardAt === undefined ? o : { ...o, heardAt: Math.floor(o.heardAt / HEARD_COARSE_MS) }))
  });
}

/**
 * A tool's NAME and nothing that could be anything else: letters, digits, `_` and `-`, as `Bash`,
 * `Edit` and `mcp__server__tool` are. No space, slash, dot, colon or quote: a command line, a path
 * or a sentence does not fit, so none can be kept as "the tool" (services/claude-hooks.ts).
 */
export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;
