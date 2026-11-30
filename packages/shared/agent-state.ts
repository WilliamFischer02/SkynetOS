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
 *     PostToolUse                            the tool ran (so a permission prompt was answered)
 *     Stop                                   the turn ended, with `last_assistant_message`
 *     SessionEnd                             the session closed
 *
 * `SessionStart` did not arrive over an http hook, so "ready" is main's own event: the terminal
 * has drawn and nothing has been asked yet.
 */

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
}

/** The fields of a hook's JSON this module reads. Everything else in the payload is ignored. */
export interface HookPayload {
  hook_event_name?: unknown;
  notification_type?: unknown;
  tool_name?: unknown;
  message?: unknown;
  last_assistant_message?: unknown;
  error?: unknown;
  reason?: unknown;
}

export type AgentEvent =
  | { kind: 'hook'; payload: HookPayload }
  /** The terminal drew something. A sign of life, and what ends STARTING. */
  | { kind: 'output' }
  /** Main's "the first screen has settled": STARTING becomes IDLE if nothing was asked. */
  | { kind: 'ready' }
  /** William sent a prompt through the console. Shown at once, before the hook confirms it. */
  | { kind: 'sent' }
  /** William looked at this session's tab. */
  | { kind: 'seen' }
  /**
   * Claude Code itself is asking something on screen that no hook reports: whether to trust a
   * folder it has not worked in, at startup or when one is added. Main sees it in the terminal.
   */
  | { kind: 'asking'; detail: string }
  /** That question was answered (a key was pressed at it). */
  | { kind: 'answered' }
  /** The process exited. */
  | { kind: 'exit'; code: number | null };

export function initialStatus(sessionId: string, now: number): AgentStatus {
  return {
    sessionId, phase: 'starting', detail: null, tool: null, lastMessage: null,
    since: now, lastSignal: now, unread: false, turns: 0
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
  return { ...status, ...patch, phase, since: changed ? now : status.since, lastSignal: now };
}

function describeAsk(tool: string | null): string {
  if (tool === 'AskUserQuestion') return 'ASKED YOU A QUESTION';
  if (tool === 'ExitPlanMode') return 'A PLAN IS WAITING FOR APPROVAL';
  return tool ? `WANTS PERMISSION — ${tool.toUpperCase()}` : 'WANTS PERMISSION';
}

function reduceHook(status: AgentStatus, payload: HookPayload, now: number): AgentStatus {
  const name = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
  const tool = text(payload.tool_name, 60);

  switch (name) {
    case 'SessionStart':
      return status.phase === 'starting' ? enter(status, 'idle', now) : { ...status, lastSignal: now };

    case 'UserPromptSubmit':
      return enter(status, 'working', now, { detail: null, tool: null, unread: false });

    case 'PreToolUse':
      if (tool && ASKING_TOOLS.has(tool)) {
        return enter(status, 'needs-input', now, { detail: describeAsk(tool), tool, unread: true });
      }
      // A tool about to run. A permission prompt, if there is one, follows as PermissionRequest.
      return status.phase === 'needs-input'
        ? { ...status, lastSignal: now }
        : enter(status, 'working', now, { tool, detail: null });

    case 'PermissionRequest':
      return enter(status, 'needs-input', now, { detail: describeAsk(tool), tool, unread: true });

    case 'PostToolUse':
    case 'PostToolUseFailure':
      // The tool ran or failed: whatever was being waited on has been answered.
      return enter(status, 'working', now, { tool, detail: null, unread: false });

    case 'Notification': {
      const type = typeof payload.notification_type === 'string' ? payload.notification_type : '';
      if (ASKING_NOTIFICATIONS.has(type)) {
        // The slow net under PermissionRequest. Never overwrite a more specific line already there.
        if (status.phase === 'needs-input') return { ...status, lastSignal: now };
        return enter(status, 'needs-input', now, {
          detail: text(payload.message, 160) ?? 'WAITING FOR YOU', unread: true
        });
      }
      // idle_prompt and the rest: a sign of life, not a change of state.
      return { ...status, lastSignal: now };
    }

    case 'Stop':
      return enter(status, 'done', now, {
        detail: null, tool: null, unread: true, turns: status.turns + 1,
        lastMessage: text(payload.last_assistant_message, 400) ?? status.lastMessage
      });

    case 'StopFailure':
      return enter(status, 'error', now, {
        detail: (text(payload.error, 120) ?? 'THE TURN FAILED').toUpperCase().replace(/_/g, ' '),
        tool: null, unread: true
      });

    case 'SessionEnd':
      return enter(status, 'ended', now, { detail: text(payload.reason, 60), tool: null });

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
      // Answering a prompt is also "sent": the hooks say what it turned into.
      return status.phase === 'needs-input'
        ? { ...status, lastSignal: now, unread: false }
        : enter(status, 'working', now, { detail: null, unread: false });
    case 'seen':
      return status.unread ? { ...status, unread: false } : status;
    case 'asking':
      // Never over a turn in flight: this is for a session sitting at a question before or between turns.
      if (status.phase === 'working') return { ...status, lastSignal: now };
      return enter(status, 'needs-input', now, { detail: event.detail, tool: null, unread: true });
    case 'answered':
      // Back to where it was: still starting if it has never had a turn, else at its prompt.
      return status.phase === 'needs-input'
        ? enter(status, status.turns === 0 ? 'starting' : 'idle', now, { detail: null, unread: false })
        : status;
    case 'exit':
      return enter(status, 'ended', now, {
        detail: event.code === null || event.code === 0 ? status.detail : `EXIT CODE ${event.code}`,
        tool: null
      });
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

/** The inverse of `hookUrl`'s path. Null for anything that is not exactly that shape. */
export function parseHookPath(path: string, token: string): string | null {
  const match = /^\/hook\/([A-Za-z0-9_-]{16,128})\/([0-9a-f-]{36})$/.exec(path);
  if (!match || match[1] !== token) return null;
  return match[2] ?? null;
}

/** The hook events SkynetOS asks an embedded session to report. */
export const HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'SessionEnd'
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
 * close the paste early and type keys of its own.
 */
export function pasteSequence(text: string): string {
  const clean = text.replace(/\r\n?/g, '\n').replace(/\x1b/g, '');
  return `\x1b[200~${clean}\x1b[201~`;
}

/**
 * A prompt short and plain enough to be TYPED rather than pasted: one line, printable, modest
 * length. Claude Code marks a pasted prompt as pasted content, which an agent is right to treat
 * with a little more suspicion than words its user typed; a one-line "run the tests" should not
 * arrive wearing that. Anything with a newline still goes in as one bracketed paste.
 */
export function typable(text: string): boolean {
  return text.length <= 600 && !/[\x00-\x1f\x7f]/.test(text);
}

/**
 * Is Claude Code showing a question of its own? Read from the tail of the terminal with the escape
 * codes removed. Its dialogs end "Enter to confirm · Esc to cancel"; the TUI positions words with
 * cursor moves, so the spaces may be missing.
 *
 * Measured 2026-11-28: a folder the session "hasn't worked here before" raises a trust dialog
 * whose highlighted answer is NO (leave it out, or exit), both for `/add-dir` and for `--add-dir`
 * at launch, and no hook fires. Without this the tab read READY or WORKING while it waited.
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
