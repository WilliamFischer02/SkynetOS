/**
 * Agents in the Workbench: which session is where, what it is doing, and whether it is WAITING.
 *
 * Two proposals William approved (docs/14-WORKBENCH-IDEAS § 9 Session orbs and hallmarks, § 10 The
 * waiting mark). Main builds this report (src/main/services/workbench-agents.ts) from sessions'
 * transcripts and, for sessions SkynetOS itself launched, from Claude Code's hooks, which arrive on
 * time. The window draws it.
 *
 * THIS FILE IS THE CONTRACT: types and constants only.
 *
 * THE RULE THAT DOES NOT MOVE (docs/07, docs/13 S6): the waiting mark SHOWS a wait and NEVER
 * answers it. Nothing in this report, and nothing the window can do with it, approves, denies or
 * types into an agent's prompt. The hook endpoint replies with one constant, empty of any decision.
 */

export const AGENTS_VERSION = 1;

/** How many hallmarks there are: a small sign that is the same for the same agent on every run. */
export const HALLMARKS = 16;

export const AGENTS_MAX = 32;

export type AgentState =
  /** A turn is running. */
  | 'working'
  /** Its turn ended; it is at rest. */
  | 'idle'
  /** It has asked something and cannot go on until it is answered. See `AgentWait`. */
  | 'waiting'
  /** The session is over. Kept for a while so the place it last worked stays marked. */
  | 'ended'
  | 'unknown';

/** What it is waiting for, as far as can be told. Never the text of the question. */
export interface AgentWait {
  /** ms since epoch. */
  since: number;
  /** 'permission': a tool needs a yes. 'question': it asked him something. 'input': it is his turn. */
  kind: 'permission' | 'question' | 'input' | 'unknown';
  /** The tool's NAME when the wait is a permission ("Bash", "Edit"). Never its arguments. */
  tool?: string;
}

export interface AgentOrb {
  /** Session id. */
  id: string;
  /** The agent's name as the console or the board shows it. Never invented. */
  label?: string;
  /** Board node id, when it belongs to one. */
  node?: string;
  /** 0..HALLMARKS-1, from the node id when there is one, else the label, else the session id. */
  hallmark: number;
  state: AgentState;
  /**
   * The path it last touched (normalised as `WorldEntry.path`): where its orb sits. A PLACE, or absent
   * (2026-11-30): under a trusted root, not a secret, and one the disk confirms or the map already
   * holds (main's services/path-admit.ts). A word lifted from a shell command, a path outside the
   * trusted roots and a credential store never get here; the orb then stays on its session's folder.
   */
  at?: string;
  /** ms since epoch of that touch. */
  atSince?: number;
  /** Present exactly when `state` is 'waiting'. */
  wait?: AgentWait;
  /**
   * ms since epoch of the last thing heard from it by any route (a hook, a line in its transcript).
   * Lets the window say "QUIET 3 MIN" truthfully. Absent when nothing has been heard.
   */
  heardAt?: number;
  /** How this is known: a hook is on time; a transcript read is seconds late, and the mark says so. */
  source: 'hook' | 'transcript';
  /** It has a tab in the console, so GO TO TERMINAL can bring it forward (workbench-deeds.ts). */
  console?: boolean;
}

export interface AgentsReport {
  v: typeof AGENTS_VERSION;
  /** ms since epoch. */
  at: number;
  /** Waiting first, then working, then by newest touch. At most `AGENTS_MAX`. */
  orbs: AgentOrb[];
  /**
   * 'on': every live session reports by hook. 'partial': some were started outside SkynetOS and
   * are read from their transcripts. 'off': no hook has been heard.
   */
  hooks: 'on' | 'partial' | 'off';
  /** One line, in words, when something could not be read. */
  note?: string;
}
