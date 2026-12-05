/**
 * What an embedded Claude Code session is doing right now, from the hooks it reports.
 *
 * Pure: no Electron, no fs, no timers. `agentReduce(status, event, now)` is the whole rule, and
 * `withStaleness` turns a session that has said nothing for too long into STUCK at read time, so
 * no timer has to own that transition. docs/12-CONSOLE.md § State is the table this implements.
 *
 * The signals were measured, not assumed, against Claude Code 2.1.332 on this machine
 * (2026-11-28, a real session in a ConPTY with hooks passed by `--settings`):
 *
 *     UserPromptSubmit                       the instant a prompt is sent
 *     PreToolUse → PermissionRequest         100 ms apart, the instant a permission prompt appears
 *     Notification(permission_prompt)        6 s later: too slow to be the signal, kept as a net
 *     PostToolUse                            a tool ran. Which one is its `tool_use_id`
 *     Stop                                   the turn ended, with `last_assistant_message`, and
 *                                            `background_tasks`: what is still running behind it
 *     SessionEnd                             the session SAYS it closed (a note: see below)
 *
 * `SessionStart` did not arrive over an http hook, so "ready" is main's own event: main has SEEN
 * the prompt box on the session's screen (since review 4; it was "the terminal has gone quiet").
 *
 * NEEDS YOU IS LEFT ONLY ON EVIDENCE THAT THE ASK ITSELF IS OVER (2026-11-30, review 3). Before,
 * every `PostToolUse` meant "whatever was being waited on has been answered", so one subagent's
 * Read coming back put a session that was still showing another's Bash prompt back to WORKING, and
 * a group post was then typed, with its Enter, into that prompt. What the hooks carry (the hooks
 * reference, read 2026-11-30): `PreToolUse`, `PostToolUse` and `PostToolUseFailure` have a
 * `tool_use_id`; "PermissionRequest hooks receive tool_name and tool_input fields like PreToolUse
 * hooks, but without tool_use_id"; and when he DENIES a dialog no hook fires at all. So:
 *
 *   - a question or a plan is its own tool call: its `PreToolUse` names the ask, and only the
 *     `PostToolUse` with that id ends it;
 *   - a permission request is tied to the one announced call of the same tool with the same input,
 *     when there is exactly one; then only that call's `PostToolUse` ends it;
 *   - an ask with no id is ended by a tool of its own name finishing AFTER he pressed Enter in that
 *     terminal (`sent`), never by a tool finishing on its own;
 *   - and above all of these, THE SCREEN (main's own witness, `asking` / `answered`): while the
 *     terminal has been seen asking and not seen to stop, no hook of any kind leaves NEEDS YOU, a
 *     `Stop` included. A hook can be forged by any process of his; the screen cannot be drawn by
 *     one that does not already hold that console.
 *
 * ONE FORGED HOOK MUST NOT STOP A SESSION FOR GOOD, NOR SPEAK FOR IT (2026-11-30, review 4).
 *
 *   - ONLY THE PROCESS ENDING ENDS A SESSION (`exit`, which main sees for itself). A `SessionEnd`
 *     hook is a note. Before, one posted for a live session made it CLOSED until SkynetOS restarted:
 *     his own line was refused and everything held for it was dropped.
 *   - A WAIT THAT ONLY A HOOK RAISED, on a screen main has since read and found no question on, is
 *     still a wait (the reader can miss a dialog, so a hook that says "it is asking" is believed),
 *     and it does not expire. It is SAID (`HOOK_ONLY_WAIT`, once main has looked: `unseen`), and it
 *     ends when HE presses Enter in that terminal with the screen reading clear (`dismissed`: a raw
 *     key, which is him), or by the evidence above.
 *   - `background`: how many things the last `Stop` listed as still running behind the turn (a
 *     background command, a subagent; read out of the 2.1.332 program, where `Stop` carries
 *     `background_tasks`). A count, and nothing of what they are. A session with any is not at rest
 *     for a line from outside its terminal (packages/shared/agent-rest.ts): one of them can raise a
 *     question at any moment. A hook may refuse, and this is a refusal.
 *   - STARTING ends on evidence too: main sees the prompt box on the screen (`ready`).
 *
 * SUBAGENTS AND TEST RUNS (2026-12-05) ride alongside the phase and never change it: `workers` from
 * `SubagentStart`/`SubagentStop`, `tests` from a shell call whose command is a test run. Both are for
 * the eye only (the worker bots, the test bar); nothing is typed, held or refused because of them, so
 * a forged one can draw a bot or a bar and nothing more.
 */

import { outputOf, readTestSummary, testRunnerOf } from './test-runs.js';

export type AgentPhase =
  /** The process is up and Claude Code is still drawing its first screen. */
  | 'starting'
  /** At its prompt, nothing asked since it opened. */
  | 'idle'
  /** A turn is running. */
  | 'working'
  /** Waiting on William: a permission prompt, a question, a plan to approve. */
  | 'needs-input'
  /** The last turn ended without needing anything. */
  | 'done'
  /** A turn was running and nothing has been heard for `STUCK_AFTER_MS`. Derived, never stored. */
  | 'stuck'
  /** The turn failed: a rate limit, a sign-in problem, a server error. */
  | 'error'
  /** The session has closed. */
  | 'ended';

export const AGENT_PHASES: readonly AgentPhase[] = [
  'starting', 'idle', 'working', 'needs-input', 'done', 'stuck', 'error', 'ended'
];

/** A working session that has reported nothing (no hook, no terminal output) for this long is STUCK. */
export const STUCK_AFTER_MS = 10 * 60_000;

export interface AgentStatus {
  /** The SkynetOS session row id (SessionInfo.id), not Claude Code's conversation id. */
  sessionId: string;
  phase: AgentPhase;
  /** One line saying why: the tool waiting for permission, the question, the error. */
  detail: string | null;
  /** The tool the turn last used, while working. */
  tool: string | null;
  /** The end of the last finished turn's reply, trimmed. */
  lastMessage: string | null;
  /** When the phase was entered, ms since the epoch. */
  since: number;
  /** The last sign of life: a hook, or terminal output. Drives STUCK. */
  lastSignal: number;
  /** DONE, NEEDS INPUT or ERROR that William has not looked at yet. Cleared by `seen`. */
  unread: boolean;
  /** Turns finished since the session opened. */
  turns: number;
  /** What it is waiting on. Not null exactly while the phase is `needs-input`. */
  wait: AgentWait | null;
  /** Tool calls announced and not yet finished, newest last: what ties a permission request to its call. */
  calls: AgentCall[];
  /** How many things the last `Stop` said were still running behind the turn. Left out when none. */
  background?: number;
  /**
   * The subagents this session has deployed (2026-12-05), from `SubagentStart` to `SubagentStop`, and
   * for a moment after it (`doneAt`) so the console can tick each one off. Left out when none.
   */
  workers?: AgentWorker[];
  /** Agent calls announced and not yet matched to a `SubagentStart`: where a worker's label comes from. */
  spawns?: AgentSpawn[];
  /** The last test run this agent started in its own terminal, as its hooks told it. Left out until one. */
  tests?: AgentTests;
}

/** One subagent at work for a session (William, 2026-12-05: "a little claude worker bot types on a computer for each deployed agent"). */
export interface AgentWorker {
  /** The hook's `agent_id`. */
  id: string;
  /** Its `agent_type` (general-purpose, Explore, fork, …), when given. */
  type: string | null;
  /** What it was sent to do: the Agent call's `description`, when the call could be matched. */
  label: string | null;
  since: number;
  /** When `SubagentStop` said it finished; null while it works. */
  doneAt: number | null;
}

/** An Agent call seen in `PreToolUse`, waiting for the `SubagentStart` it becomes. */
export interface AgentSpawn {
  label: string | null;
  type: string | null;
  at: number;
}

/** A local test run, by its runner's name only: the command line itself is never kept. */
export interface AgentTests {
  /** From a closed list (packages/shared/test-runs.ts): vitest, pytest, npm test, … */
  runner: string;
  /** `unknown`: it finished, or went to the background, without a summary this could read. */
  state: 'running' | 'passed' | 'failed' | 'unknown';
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  since: number;
  /** When it finished; null while running. */
  at: number | null;
  /** The tool call running it, so only that call's end ends it. */
  call?: string;
}

/** How long a finished worker stays on the status, so a console that was looking can tick it off. */
export const WORKER_DONE_KEEP_MS = 10_000;
/** How long the console shows a finished worker's tick before it goes. */
export const WORKER_TICK_MS = 1_800;
/** At most this many workers are kept for one session; the oldest go first. */
const WORKERS_KEPT = 24;
const SPAWNS_KEPT = 8;
/** An Agent call that never became a `SubagentStart` in this long was refused or failed: forgotten. */
const SPAWN_TTL_MS = 120_000;
/** The tools that deploy a subagent: `Agent`, and its old name. */
const SPAWNING_TOOLS = new Set(['Agent', 'Task']);
/** The tools a test run is typed into. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/** The subagents still at work. */
export function runningWorkers(status: AgentStatus | null | undefined): AgentWorker[] {
  return (status?.workers ?? []).filter((w) => w.doneAt === null);
}

/** One thing a hook said is being asked. `id` is the tool call's, when it could be told. */
export interface AgentAsk {
  id: string | null;
  tool: string | null;
}

export interface AgentWait {
  /** What the hooks said is being asked and has not been seen answered, oldest first. */
  asks: AgentAsk[];
  /** Main has SEEN the terminal asking, and has not seen it stop. While true, no hook leaves NEEDS YOU. */
  screen: boolean;
  /** He pressed Enter in its terminal since the last ask was raised. */
  keyed: boolean;
  /** It began while a turn was running: that turn is what it goes back to. */
  during: boolean;
  /** A turn ended or failed while the screen was still asking: what the session is once it stops. */
  held: 'done' | 'error' | null;
  /** Only a hook raised it, and main has since read the screen and found no question on it. Left out otherwise. */
  unseen?: true;
}

export interface AgentCall {
  id: string;
  tool: string | null;
  /** A digest of its input: enough to tell two calls of one tool apart, and nothing of the input itself. */
  sig: string;
}

/** How many announced calls are remembered. Parallel subagents run a handful at once. */
const CALLS_KEPT = 12;

/** The fields of a hook's JSON this module reads. Everything else in the payload is ignored. */
export interface HookPayload {
  hook_event_name?: unknown;
  notification_type?: unknown;
  tool_name?: unknown;
  tool_use_id?: unknown;
  tool_input?: unknown;
  message?: unknown;
  last_assistant_message?: unknown;
  error?: unknown;
  reason?: unknown;
  /** On a `Stop` (Claude Code 2.1.332): what is still running behind the turn. Only how many is kept. */
  background_tasks?: unknown;
  /** On `SubagentStart`/`SubagentStop`: which subagent, and of what type. */
  agent_id?: unknown;
  agent_type?: unknown;
  /** On `PostToolUse`: what the tool gave back. Only a test run's summary counts are read from it. */
  tool_response?: unknown;
  /** On `PostToolUseFailure`: whether he interrupted it. */
  is_interrupt?: unknown;
}

export type AgentEvent =
  | { kind: 'hook'; payload: HookPayload }
  /** The terminal drew something. A sign of life, and what ends STARTING. */
  | { kind: 'output' }
  /** Main SAW the prompt box on the session's screen (review 4; it used to be "the first screen has gone quiet"): STARTING becomes IDLE. */
  | { kind: 'ready' }
  /** William sent a prompt through the console. Shown at once, before the hook confirms it. */
  | { kind: 'sent' }
  /** William looked at this session's tab. */
  | { kind: 'seen' }
  /**
   * Main SEES the terminal asking something (packages/shared/agent-screen.ts): a permission dialog,
   * a question, a plan, or one of Claude Code's own that no hook reports (a folder to trust). In
   * any phase: the screen is the witness, whatever the hooks last said.
   */
  | { kind: 'asking'; detail: string }
  /**
   * Main saw the terminal STOP asking. `busy`: the screen offers to interrupt (a turn is running);
   * false when it shows the prompt with nothing running; left out when that could not be told.
   */
  | { kind: 'answered'; busy?: boolean }
  /** Main read the screen while a wait only a hook raised stood, and it shows no question. Said on the tab; nothing ends. */
  | { kind: 'unseen' }
  /**
   * HE pressed Enter in that terminal (a raw key) while a wait only a hook raised stood and the
   * screen read clear: the wait is over. `busy` as for `answered`. Never applied to a wait the
   * screen has shown: that one ends when the screen stops asking.
   */
  | { kind: 'dismissed'; busy?: boolean }
  /** The process exited. */
  | { kind: 'exit'; code: number | null };

export function initialStatus(sessionId: string, now: number): AgentStatus {
  return {
    sessionId, phase: 'starting', detail: null, tool: null, lastMessage: null,
    since: now, lastSignal: now, unread: false, turns: 0, wait: null, calls: []
  };
}

/** Tools that are a question to William rather than work: the turn waits on him. */
const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** Notification types that mean "waiting on a person". */
const ASKING_NOTIFICATIONS = new Set([
  'permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'
]);

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const flat = value.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function enter(status: AgentStatus, phase: AgentPhase, now: number, patch: Partial<AgentStatus> = {}): AgentStatus {
  const changed = status.phase !== phase;
  // `wait` exists exactly while it is waiting: every way out of NEEDS YOU drops it here.
  const wait = phase === 'needs-input' ? (patch.wait ?? status.wait ?? newWait(status.phase === 'working')) : null;
  return { ...status, ...patch, phase, wait, since: changed ? now : status.since, lastSignal: now };
}

function newWait(during: boolean): AgentWait {
  return { asks: [], screen: false, keyed: false, during, held: null };
}

/** What the tab says of a wait that only a hook raised, once main has read the screen and found no question. */
export const HOOK_ONLY_WAIT = 'A HOOK SAYS IT IS ASKING; ITS SCREEN SHOWS NO QUESTION: LOOK AT ITS TERMINAL';

/** Statuses a `Stop` gives a background task that is no longer running. Anything else is counted as running. */
const FINISHED = new Set(['completed', 'complete', 'done', 'failed', 'killed', 'stopped', 'cancelled', 'canceled', 'exited']);

/** How many of a `Stop`'s `background_tasks` are still running. Their names and commands are never kept. */
function stillRunning(tasks: unknown): number {
  if (!Array.isArray(tasks)) return 0;
  let n = 0;
  for (const task of tasks.slice(0, 200)) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) continue;
    const status = (task as { status?: unknown }).status;
    if (typeof status === 'string' && FINISHED.has(status.toLowerCase())) continue;
    n++;
  }
  return n;
}

function describeAsk(tool: string | null): string {
  if (tool === 'AskUserQuestion') return 'ASKED YOU A QUESTION';
  if (tool === 'ExitPlanMode') return 'A PLAN IS WAITING FOR APPROVAL';
  return tool ? `WANTS PERMISSION — ${tool.toUpperCase()}` : 'WANTS PERMISSION';
}

/** A tool call's id as a hook gives it: kept only in the shape of one. */
function callId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

/** Tells two calls of one tool apart by their input, and keeps none of it. */
function inputSig(input: unknown): string {
  let json = '';
  try { json = JSON.stringify(input) ?? ''; } catch { return 'x'; }
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length && i < 20_000; i++) { hash ^= json.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
  return `${json.length}:${(hash >>> 0).toString(16)}`;
}

/** Raise an ask: NEEDS YOU, with what is asked added to what was already waiting. */
function raise(status: AgentStatus, ask: AgentAsk, now: number, patch: Partial<AgentStatus>): AgentStatus {
  // A hook's ask belongs to a turn: when it is answered, that turn is what goes on.
  // A fresh ask has not been looked for on the screen yet: `unseen` starts again.
  const { unseen: _looked, ...before } = (status.phase === 'needs-input' ? status.wait : null) ?? newWait(true);
  void _looked;
  const asks = [...before.asks, ask].slice(-CALLS_KEPT);
  return enter(status, 'needs-input', now, { ...patch, wait: { ...before, asks, keyed: false, during: true } });
}

/** A subagent's id as a hook gives it: kept only in the shape of one. */
function agentId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_@.:-]{1,128}$/.test(value) ? value : null;
}

/** A list on the status, or no field at all when it is empty: a status with no workers reads as before. */
function withList<K extends 'workers' | 'spawns'>(status: AgentStatus, key: K, list: NonNullable<AgentStatus[K]>): AgentStatus {
  const next: AgentStatus = { ...status };
  delete next[key];
  return list.length ? Object.assign(next, { [key]: list }) : next;
}

/**
 * The subagents a session has deployed (William, 2026-12-05). An `Agent` call is announced by
 * `PreToolUse` with what it is for; the subagent it starts says `SubagentStart` with its own id and
 * type, and `SubagentStop` when it is done. Since Claude Code runs subagents in the background by
 * default, the Agent call itself ends at once: these two hooks are the only true start and end.
 * A finished worker stays a few seconds with `doneAt`, for the console's tick, then goes.
 */
function trackWorkers(status: AgentStatus, name: string, payload: HookPayload, tool: string | null, now: number): AgentStatus {
  const before = status.workers ?? [];
  let workers = before.filter((w) => w.doneAt === null || now - w.doneAt < WORKER_DONE_KEEP_MS);
  let spawns = (status.spawns ?? []).filter((s) => now - s.at < SPAWN_TTL_MS);
  if (name === 'PreToolUse' && tool && SPAWNING_TOOLS.has(tool)) {
    const input = payload.tool_input && typeof payload.tool_input === 'object' ? (payload.tool_input as Record<string, unknown>) : {};
    spawns = [...spawns, { label: text(input['description'], 60), type: text(input['subagent_type'], 40), at: now }].slice(-SPAWNS_KEPT);
  } else if (name === 'SubagentStart') {
    const id = agentId(payload.agent_id);
    if (id && !workers.some((w) => w.id === id)) {
      const type = text(payload.agent_type, 40);
      // The oldest announced call of its type (or of no stated type) is the one it came from.
      const at = spawns.findIndex((s) => !type || !s.type || s.type.toLowerCase() === type.toLowerCase());
      const spawn = at >= 0 ? spawns[at]! : null;
      if (at >= 0) spawns = spawns.filter((_, i) => i !== at);
      workers = [...workers, { id, type: type ?? spawn?.type ?? null, label: spawn?.label ?? null, since: now, doneAt: null }].slice(-WORKERS_KEPT);
    }
  } else if (name === 'SubagentStop') {
    const id = agentId(payload.agent_id);
    if (id) workers = workers.map((w) => (w.id === id && w.doneAt === null ? { ...w, doneAt: now } : w));
  }
  const same = workers.length === before.length && workers.every((w, i) => w === before[i]);
  const next = same ? status : withList(status, 'workers', workers);
  return spawns.length === (status.spawns ?? []).length && spawns.every((s, i) => s === status.spawns?.[i]) ? next : withList(next, 'spawns', spawns);
}

/**
 * A test run in the agent's own terminal (packages/shared/test-runs.ts): RUNNING from the command's
 * `PreToolUse`, and its counts from its own summary when that call ends. Only the runner's name and
 * the counts are kept. A run sent to the background cannot be seen to end: it is `unknown` at once
 * rather than RUNNING for ever.
 */
function trackTests(status: AgentStatus, name: string, payload: HookPayload, tool: string | null, now: number): AgentStatus {
  if (!tool || !SHELL_TOOLS.has(tool)) return status;
  if (name === 'PreToolUse') {
    const input = payload.tool_input && typeof payload.tool_input === 'object' ? (payload.tool_input as Record<string, unknown>) : {};
    const runner = testRunnerOf(input['command']);
    if (!runner) return status;
    const call = callId(payload.tool_use_id);
    const background = input['run_in_background'] === true;
    return {
      ...status,
      tests: {
        runner, state: background ? 'unknown' : 'running', passed: null, failed: null, skipped: null,
        since: now, at: background ? now : null, ...(call ? { call } : {})
      }
    };
  }
  if ((name !== 'PostToolUse' && name !== 'PostToolUseFailure') || status.tests?.state !== 'running') return status;
  const id = callId(payload.tool_use_id);
  if (status.tests.call && id !== status.tests.call) return status;
  const failedCall = name === 'PostToolUseFailure';
  const response = payload.tool_response && typeof payload.tool_response === 'object' ? (payload.tool_response as Record<string, unknown>) : null;
  const interrupted = payload.is_interrupt === true || response?.['interrupted'] === true;
  const summary = readTestSummary(failedCall ? outputOf(payload.error) : outputOf(payload.tool_response));
  const state: AgentTests['state'] = interrupted
    ? 'unknown'
    : summary
      ? (summary.failed > 0 ? 'failed' : summary.passed > 0 ? 'passed' : 'unknown')
      : failedCall ? 'failed' : 'unknown';
  const { call: _call, ...was } = status.tests;
  void _call;
  return {
    ...status,
    tests: { ...was, state, passed: summary?.passed ?? null, failed: summary?.failed ?? null, skipped: summary?.skipped ?? null, at: now }
  };
}

function reduceHook(given: AgentStatus, payload: HookPayload, now: number): AgentStatus {
  const name = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
  let status = given;
  if (name === 'Stop') {
    // What this turn's end says is still running behind it replaces what the last one said.
    const running = stillRunning(payload.background_tasks);
    const { background: _was, ...rest } = given;
    void _was;
    status = running > 0 ? { ...rest, background: running } : rest;
  }
  const tool = text(payload.tool_name, 60);
  // Subagents and test runs ride alongside the phase: neither changes what the tab says it is doing.
  status = trackTests(trackWorkers(status, name, payload, tool, now), name, payload, tool, now);
  const waiting = status.phase === 'needs-input' ? status.wait : null;

  switch (name) {
    case 'SessionStart':
      return status.phase === 'starting' ? enter(status, 'idle', now) : { ...status, lastSignal: now };

    case 'UserPromptSubmit':
      // A prompt was taken. But not while the terminal is seen asking: no prompt box took it then.
      if (waiting?.screen) return { ...status, lastSignal: now };
      return enter(status, 'working', now, { detail: null, tool: null, unread: false });

    case 'PreToolUse': {
      const id = callId(payload.tool_use_id);
      const calls = id
        ? [...status.calls.filter((c) => c.id !== id), { id, tool, sig: inputSig(payload.tool_input) }].slice(-CALLS_KEPT)
        : status.calls;
      if (tool && ASKING_TOOLS.has(tool)) {
        // The call IS the question: its own id names the ask, and only its own result ends it.
        return raise({ ...status, calls }, { id, tool }, now, { detail: describeAsk(tool), tool, unread: true });
      }
      // A tool about to run. A permission prompt, if there is one, follows as PermissionRequest.
      return status.phase === 'needs-input'
        ? { ...status, calls, lastSignal: now }
        : enter({ ...status, calls }, 'working', now, { tool, detail: null });
    }

    case 'PermissionRequest': {
      // It carries no id of its own. It is the one announced call of this tool with this input, if there is exactly one.
      const sig = inputSig(payload.tool_input);
      const same = status.calls.filter((c) => c.tool === tool && c.sig === sig);
      const id = same.length === 1 ? same[0]!.id : null;
      return raise(status, { id, tool }, now, { detail: describeAsk(tool), tool, unread: true });
    }

    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const id = callId(payload.tool_use_id);
      const calls = id ? status.calls.filter((c) => c.id !== id) : status.calls;
      if (!waiting) return enter({ ...status, calls }, 'working', now, { tool, detail: null, unread: false });
      /*
       * A tool finished while it waits. Is it the one that was asked about? By id when both have
       * one. With no id to compare: only after he pressed Enter in its terminal, and only a tool of
       * the ask's own name. A sibling's unrelated result is neither, and changes nothing.
       */
      let at = id ? waiting.asks.findIndex((ask) => ask.id === id) : -1;
      if (at < 0 && waiting.keyed) {
        at = waiting.asks.findIndex((ask) => (ask.id === null || id === null) && (ask.tool === null || ask.tool === tool));
      }
      if (at < 0) return { ...status, calls, lastSignal: now };
      const asks = waiting.asks.filter((_, i) => i !== at);
      if (asks.length > 0 || waiting.screen) {
        return { ...status, calls, lastSignal: now, unread: false, wait: { ...waiting, asks, keyed: false } };
      }
      return enter({ ...status, calls }, 'working', now, { tool, detail: null, unread: false });
    }

    case 'Notification': {
      const type = typeof payload.notification_type === 'string' ? payload.notification_type : '';
      if (ASKING_NOTIFICATIONS.has(type)) {
        // The slow net under PermissionRequest. Never overwrite a more specific line already there.
        if (status.phase === 'needs-input') return { ...status, lastSignal: now };
        return raise(status, { id: null, tool: null }, now, {
          detail: text(payload.message, 160) ?? 'WAITING FOR YOU', unread: true
        });
      }
      // idle_prompt and the rest: a sign of life, not a change of state.
      return { ...status, lastSignal: now };
    }

    case 'Stop': {
      const ended = {
        turns: status.turns + 1,
        lastMessage: text(payload.last_assistant_message, 400) ?? status.lastMessage
      };
      // The turn is counted either way. But a screen still asking is still asking: DONE waits for it to stop.
      if (waiting?.screen) return { ...status, ...ended, lastSignal: now, wait: { ...waiting, held: 'done' } };
      return enter(status, 'done', now, { ...ended, detail: null, tool: null, unread: true, calls: [] });
    }

    case 'StopFailure':
      if (waiting?.screen) return { ...status, lastSignal: now, wait: { ...waiting, held: 'error' } };
      return enter(status, 'error', now, {
        detail: (text(payload.error, 120) ?? 'THE TURN FAILED').toUpperCase().replace(/_/g, ' '),
        tool: null, unread: true, calls: []
      });

    case 'SessionEnd':
      // A NOTE, NOT AN END: only the process going ends a session (`exit`), and main sees that for itself.
      return { ...status, lastSignal: now };

    default:
      return { ...status, lastSignal: now };
  }
}

export function agentReduce(status: AgentStatus, event: AgentEvent, now: number): AgentStatus {
  // Nothing brings a closed session back; a new launch is a new status.
  if (status.phase === 'ended' && event.kind !== 'seen') return status;

  switch (event.kind) {
    case 'hook':
      return reduceHook(status, event.payload, now);
    case 'output':
      return { ...status, lastSignal: now };
    case 'ready':
      return status.phase === 'starting' ? enter(status, 'idle', now) : status;
    case 'sent':
      // Enter at a prompt is his answer to it; what it turned into, the hooks and the screen say.
      return status.phase === 'needs-input'
        ? { ...status, lastSignal: now, unread: false, wait: status.wait ? { ...status.wait, keyed: true } : status.wait }
        : enter(status, 'working', now, { detail: null, unread: false });
    case 'seen':
      return status.unread ? { ...status, unread: false } : status;
    case 'asking': {
      // The screen is the witness, in any phase: over a turn in flight too.
      if (status.phase === 'needs-input' && status.wait) {
        const { unseen, ...wait } = status.wait;
        // A hook already said what is asked: its line is the more specific one. (If the tab had been
        // saying the screen shows no question, it says what the hook asked again.)
        const asked = wait.asks[wait.asks.length - 1];
        const detail = asked ? (unseen ? describeAsk(asked.tool) : (status.detail ?? event.detail)) : event.detail;
        return { ...status, detail, lastSignal: now, wait: { ...wait, screen: true } };
      }
      const during = status.phase === 'working';
      return enter(status, 'needs-input', now, {
        detail: event.detail, tool: null, unread: true, wait: { ...newWait(during), screen: true }
      });
    }
    case 'answered': {
      const wait = status.phase === 'needs-input' ? status.wait : null;
      if (!wait) return status;
      // The screen has stopped asking: whatever the hooks had open is over with it.
      if (wait.held === 'done') return enter(status, 'done', now, { detail: null, tool: null, unread: true, calls: [] });
      if (wait.held === 'error') return enter(status, 'error', now, { detail: 'THE TURN FAILED', tool: null, unread: true, calls: [] });
      if (wait.during) {
        // Back to the turn it interrupted, unless the screen shows that turn is no longer running
        // (he declined, and no hook says so).
        return event.busy === false
          ? enter(status, 'idle', now, { detail: null, tool: null, unread: false })
          : enter(status, 'working', now, { detail: null, unread: false });
      }
      // Back to where it was: still starting if it has never had a turn, else at its prompt.
      return enter(status, status.turns === 0 ? 'starting' : 'idle', now, { detail: null, unread: false });
    }
    case 'unseen': {
      const wait = status.phase === 'needs-input' ? status.wait : null;
      if (!wait || wait.screen || wait.unseen) return status;
      return { ...status, detail: HOOK_ONLY_WAIT, wait: { ...wait, unseen: true } };
    }
    case 'dismissed': {
      const wait = status.phase === 'needs-input' ? status.wait : null;
      // Only a wait the screen never showed: one it has shown ends when the screen stops asking.
      if (!wait || wait.screen) return status;
      if (wait.held === 'done') return enter(status, 'done', now, { detail: null, tool: null, unread: true, calls: [] });
      if (wait.held === 'error') return enter(status, 'error', now, { detail: 'THE TURN FAILED', tool: null, unread: true, calls: [] });
      if (event.busy === true) return enter(status, 'working', now, { detail: null, unread: false });
      return enter(status, 'idle', now, { detail: null, tool: null, unread: false });
    }
    case 'exit': {
      // Its subagents went with it; a test run it was in the middle of has no result to give.
      const { workers: _w, spawns: _s, ...rest } = status;
      void _w; void _s;
      const closed: AgentStatus = rest.tests?.state === 'running' ? { ...rest, tests: { ...rest.tests, state: 'unknown', at: now } } : rest;
      return enter(closed, 'ended', now, {
        detail: event.code === null || event.code === 0 ? status.detail : `EXIT CODE ${event.code}`,
        tool: null
      });
    }
  }
}

/** The status as it should be SHOWN at `now`: a working session gone quiet reads STUCK. */
export function withStaleness(status: AgentStatus, now: number): AgentStatus {
  if (status.phase !== 'working') return status;
  if (now - status.lastSignal < STUCK_AFTER_MS) return status;
  return { ...status, phase: 'stuck', detail: `NOTHING FOR ${Math.floor((now - status.lastSignal) / 60_000)} MIN` };
}

/** True when the session is waiting on William: the inbox's rule, and JARVIS's "who needs me". */
export function needsWilliam(status: AgentStatus): boolean {
  return status.phase === 'needs-input' || status.phase === 'error' || status.phase === 'stuck';
}

/** One word per phase, as the tab and JARVIS say it. */
export const PHASE_WORD: Record<AgentPhase, string> = {
  starting: 'STARTING',
  idle: 'READY',
  working: 'WORKING',
  'needs-input': 'NEEDS YOU',
  done: 'DONE',
  stuck: 'STUCK',
  error: 'FAILED',
  ended: 'CLOSED'
};

/** Rail order: what needs William first, then what is moving, then what finished, then the rest. */
const PHASE_RANK: Record<AgentPhase, number> = {
  'needs-input': 0, error: 1, stuck: 2, working: 3, starting: 4, done: 5, idle: 6, ended: 7
};

export function phaseRank(phase: AgentPhase): number {
  return PHASE_RANK[phase];
}

/* ───────────────────────────── the roster ───────────────────────────── */

/** One agent the console can show: an `agent.code` node on some board. */
export interface ConsoleAgent {
  boardId: string;
  boardName: string;
  nodeId: string;
  name: string;
  designator: string | null;
  /** The working directory as the node spells it. */
  cwd: string | null;
  /** False when that directory does not resolve on this machine: the tab shows it broken. */
  resolves: boolean;
  /** Why it does not resolve, in the resolver's words. */
  problem: string | null;
  provisional: boolean;
  /** The main agent: the one conversation the console draws above the rest (docs/12 § The main agent). */
  main: boolean;
  /** William's choices for this agent; `auto` leaves the node's or the availability rule's. */
  model: string;
  effort: string;
  /** The stacks the loadout's survey found for its repo. */
  stacks: string[];
  /** The folder the BOARD names, when this machine works somewhere else (docs/12 § Folders). */
  boardCwd: string | null;
  /** True when `cwd` is this machine's own choice rather than the board's. */
  moved: boolean;
  /** Extra folders granted on this machine. */
  extraDirs: string[];
  /** The folder resolves but is outside every dev root: a start asks at the PC each time. */
  outsideRoots: boolean;
}

/** What the hook URL carries, so a request can be matched to its session without trusting the body. */
export function hookUrl(port: number, token: string, sessionId: string): string {
  return `http://127.0.0.1:${port}/hook/${token}/${sessionId}`;
}

/**
 * The inverse of `hookUrl`'s path. Null for anything that is not exactly that shape. The listener
 * itself (src/main/services/console-hooks.ts) reads the same shape and compares the token in
 * constant time; this is the shape's own statement, and its test.
 */
export function parseHookPath(path: string, token: string): string | null {
  const match = /^\/hook\/([A-Za-z0-9_-]{16,128})\/([0-9a-f-]{36})$/.exec(path);
  if (!match || match[1] !== token) return null;
  return match[2] ?? null;
}

/** The hook events SkynetOS asks an embedded session to report. */
export const HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'SessionEnd',
  // Its subagents' start and end (2026-12-05): the console's worker bots.
  'SubagentStart', 'SubagentStop'
] as const;

/**
 * The `--settings` file for one embedded session: its hooks, and nothing else.
 *
 * Passed per launch, so neither William's `~/.claude/settings.json` nor any repo's `.claude/` is
 * edited, and a session started outside SkynetOS is untouched. Hook lists merge with the user's
 * own, so his `UserPromptSubmit` drop hook still runs. The timeout is short on purpose: a hook
 * that cannot reach SkynetOS must cost the session nothing.
 */
export function hookSettings(url: string): { hooks: Record<string, unknown> } {
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) hooks[event] = [{ hooks: [{ type: 'http', url, timeout: 5 }] }];
  return { hooks };
}

/**
 * Environment variables a child session must not inherit.
 *
 * Found the hard way: a session started from a process that itself runs under Claude Code (a dev
 * run of SkynetOS from a Claude terminal) inherits `CLAUDE_CODE_CHILD_SESSION`, and then says
 * "Transcript saving is off": the conversation is never written, so it can never be resumed.
 */
export const SCRUBBED_ENV = [
  'CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT'
] as const;

export function childEnv(env: Record<string, string | undefined>): Record<string, string> {
  const drop = new Set<string>(SCRUBBED_ENV);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || drop.has(key.toUpperCase())) continue;
    out[key] = value;
  }
  return out;
}

/**
 * What to write to the terminal to submit `text` as one prompt.
 *
 * Bracketed paste, so a multi-line prompt arrives as one block instead of one submit per line, then
 * Enter on its own write a moment later (the caller's job): Claude Code's input treats a carriage
 * return inside the paste as text. Escape characters in the text are dropped, so a prompt cannot
 * close the paste early and type keys of its own; and (review 4, 2026-11-30) so is every other
 * control character but the line break and the tab: an 8-bit CSI (U+009B) is another way to spell
 * the paste's end, and a Ctrl+C or a backspace inside a paste is a key to whatever does not take it
 * as a paste.
 */
export function pasteSequence(text: string): string {
  return `\x1b[200~${pasteText(text)}\x1b[201~`;
}

/** The words a paste carries, as they will stand in the prompt box: line breaks as `\n`, no control character but that and the tab. */
export function pasteText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/**
 * A prompt short and plain enough to be TYPED rather than pasted: one line, printable, modest
 * length. Claude Code marks a pasted prompt as pasted content, which an agent is right to treat
 * with a little more suspicion than words its user typed; a one-line "run the tests" should not
 * arrive wearing that. Anything with a newline still goes in as one bracketed paste.
 *
 * This says a prompt is ONE PLAIN LINE (the Workbench's brief asks it for that). Whether such a line
 * is in fact written as keys is `typedAsKeys`, below.
 */
export function typable(text: string): boolean {
  return text.length <= 600 && !/[\x00-\x1f\x7f]/.test(text);
}

/**
 * May this line be written to the terminal AS KEYS, rather than as a paste? (review 4, 2026-11-30)
 *
 * Typed words are KEYS, and a dialog that mounts while they arrive takes them: in the 2.1.332
 * program a digit at a list of choices chooses that choice at once, with no Enter ("2" at a Bash
 * prompt is "Yes, and don't ask again"). A paste is not keys. So a line that holds a digit is never
 * written as keys, in any script (the program folds full-width digits to plain ones; every numeric
 * character is refused here, which is wider), nor one that holds a control character of either set.
 *
 * And only HIS OWN line from the console's prompt box is ever written as keys at all
 * (src/main/services/agent-pty.ts): a line from outside his terminal is always pasted, because
 * letters are keys too (`j` and `k` move a list's pointer; a letter acts at once in some pickers).
 */
export function typedAsKeys(text: string): boolean {
  return typable(text) && !/[\x80-\x9f]/.test(text) && !/\p{N}/u.test(text);
}

/**
 * A line of one character is never sent from SkynetOS, whoever asks (review 4, 2026-11-30). Claude
 * Code's session survey and its transcript question are answered by a single character sitting in
 * the prompt box ("1", "y", "d"), with no Enter and no dialog on the screen to see.
 */
export const TOO_SHORT_TO_SEND = 'TOO SHORT TO SEND FROM HERE: TYPE IT IN ITS TERMINAL';
export function tooShortToSend(text: string): boolean {
  return [...text.trim()].length < 2;
}

/**
 * A line whose FIRST character changes the mode of Claude Code's prompt box is never typed from
 * SkynetOS, whoever asks (review 4, 2026-12-01; read in the 2.1.332 program by the engineer who
 * rebuilt the screen reader). `!` at the start of an empty box, typed or pasted, puts the box in
 * shell mode and is itself removed, so the rest would stand there as a shell command; `?` opens the
 * shortcuts help and is lost; `#` was memory mode in earlier programs. Such a line would then not be
 * seen in the box as the words that were typed, the Enter would rightly be withheld, and the words
 * would be left sitting in a shell-mode box for his next Enter. He types those in its terminal,
 * where he can see the mode. A slash command (`/model`) is not one of these: the box keeps it as typed.
 */
export const OPENS_A_MODE = 'A LINE BEGINNING WITH !, # OR ? CHANGES THE MODE OF ITS PROMPT BOX IN CLAUDE CODE: TYPE IT IN ITS TERMINAL. NOTHING WAS SENT';
export function opensAMode(text: string): boolean {
  return /^[!#?！＃？]/.test(text.trim());
}

/**
 * Is Claude Code showing a question of its own? Read from the tail of the terminal with the escape
 * codes removed. Its dialogs end "Enter to confirm · Esc to cancel"; the TUI positions words with
 * cursor moves, so the spaces may be missing.
 *
 * Measured 2026-11-28: a folder the session "hasn't worked here before" raises a trust dialog
 * whose highlighted answer is NO (leave it out, or exit), both for `/add-dir` and for `--add-dir`
 * at launch, and no hook fires. Without this the tab read READY or WORKING while it waited.
 *
 * SUPERSEDED 2026-11-30, and no longer what the console asks. The tail of the output is not the
 * screen: a dialog drawn and then erased is still in it, so this could only be believed between
 * turns, and a permission prompt mid-turn was never seen. Main now follows the screen itself
 * (term-screen.ts) and reads it with `readAgentScreen` (agent-screen.ts), in every phase. Kept
 * because its tests hold the folder question's own words, which the new reader is held to as well.
 */
export function screenQuestion(tail: string): string | null {
  if (!/Enter\s*to\s*confirm/i.test(tail)) return null;
  if (/trust\?/i.test(tail) || /Adding\s*a\s*new\s*directory/i.test(tail)) {
    return 'CLAUDE CODE ASKS WHETHER TO TRUST A FOLDER — THE HIGHLIGHTED ANSWER IS NO: PRESS ↓ THEN ACCEPT FOR YES';
  }
  return 'CLAUDE CODE IS ASKING SOMETHING — SEE IT, THEN CHOOSE WITH ↑ ↓ AND ACCEPT';
}

/** Terminal output with its escape sequences removed, for `screenQuestion`. */
export function plainTail(output: string, max = 2500): string {
  return output.slice(-max * 3)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ' ')
    .replace(/\x1b[@-_]/g, '')
    .slice(-max);
}

/** The longest prompt the console will type. Longer is refused, never cut. */
export const MAX_PROMPT_CHARS = 20_000;
