import type { LaunchMode } from './types.js';

/**
 * Where a session for an agent goes, and whether a second one may start (2026-12-05).
 *
 * William, 2026-12-05: "I want them and all other claude windows to either autostart WITHIN the
 * SkynetOS console ... so that I don't have agent terminal windows launching independently that I
 * have to hunt down and close then reopen in the console - and ensuring multiples of the windows
 * don't accidentally open either - I noticed the secretary bot seemed to autolaunch twice".
 *
 * Two rules, for every caller of `startSession` (the board, the console, the scheduler, a summons,
 * PROMPT → NODE, mail, an agent's `session:start`):
 *
 *  1. A launch that would have opened a Windows Terminal window opens in the console instead,
 *     whenever the console's terminal can run on this machine. An elevated launch still asks
 *     Windows for a window of its own: the console runs unelevated (docs/07), and its terminals
 *     have exactly its rights. Headless is still headless.
 *  2. One agent has one session. A run that arrives while its agent is already running starts
 *     nothing new. Its task is handed to that session when the caller allows a hand-over and the
 *     session is the console's (it is typed only at rest, by agent-rest.ts); otherwise it is said
 *     plainly that the task was not delivered. `fresh` chooses which conversation a NEW session
 *     opens; it never licenses a second one. Before this, a scheduled run, a summons and a
 *     PROMPT → NODE build each opened a second session beside a running one.
 *
 * Pure: session-manager.ts asks it, and test/launch-route.test.ts pins it.
 */

/** What is running for the agent when the launch is asked for. */
export type RunningAs = 'none' | 'console' | 'window';

export interface LaunchAsk {
  /** The node's own `launch`. */
  nodeLaunch: LaunchMode | undefined;
  /** The caller asked for the console whatever the node says (the console's own START does). */
  embedded: boolean;
  /** The console's terminal can run here (node-pty loaded: agent-pty.ts `embeddedAvailable`). */
  embeddedAvailable: boolean;
  /** The launch carries a task. */
  hasPrompt: boolean;
  /** The caller allows its task to be handed to a session that is already running. */
  deliver: boolean;
  running: RunningAs;
}

export type LaunchRoute =
  /** Nothing is running: start one, in this mode. */
  | { do: 'launch'; mode: LaunchMode }
  /** Hand the task to the console session that is running (typed only at rest; held until then). */
  | { do: 'deliver' }
  /** Something is running and nothing new starts; the note says what became of the task. */
  | { do: 'already'; note: string };

export const NOTE_ALREADY_RUNNING = 'A SESSION IS ALREADY RUNNING FOR THIS CHIP';
export const NOTE_NOT_DELIVERED =
  'A SESSION IS ALREADY RUNNING FOR THIS CHIP — THE TASK WAS NOT DELIVERED, AND NO SECOND SESSION WAS STARTED. WAIT FOR IT, OR STOP IT FIRST.';
export const NOTE_IN_ITS_OWN_WINDOW =
  'IT IS RUNNING IN ITS OWN WINDOW, OUTSIDE THE CONSOLE — THE TASK WAS NOT DELIVERED, AND NO SECOND SESSION WAS STARTED.';

/** Rule 1: the mode a new session opens in. */
export function launchModeFor(nodeLaunch: LaunchMode | undefined, embedded: boolean, embeddedAvailable: boolean): LaunchMode {
  if (embedded) return 'embedded';
  if (nodeLaunch === 'popout-elevated' || nodeLaunch === 'headless' || nodeLaunch === 'embedded') return nodeLaunch;
  // 'popout', or nothing said: the console when it can run here, the old window when it cannot.
  return embeddedAvailable ? 'embedded' : 'popout';
}

/** Rules 1 and 2 together. */
export function launchRoute(ask: LaunchAsk): LaunchRoute {
  if (ask.running === 'none') return { do: 'launch', mode: launchModeFor(ask.nodeLaunch, ask.embedded, ask.embeddedAvailable) };
  if (ask.hasPrompt && ask.deliver && ask.running === 'console') return { do: 'deliver' };
  if (!ask.hasPrompt) return { do: 'already', note: NOTE_ALREADY_RUNNING };
  return { do: 'already', note: ask.running === 'window' ? NOTE_IN_ITS_OWN_WINDOW : NOTE_NOT_DELIVERED };
}

/* ───────────────────────── reopening after a restart ───────────────────────── */

/** An agent whose console session was open when SkynetOS last closed. */
export interface OpenAgent {
  boardId: string;
  nodeId: string;
}

/**
 * The agents to reopen at start, newest first, each once: what the last run wrote at its close
 * (`open-at-close.json`), and the console sessions the database still had open (a run that closed
 * before it could write the file, or one that crashed). William, 2026-12-05: they "should reattach
 * themselves to skynetOS console on restart of the program". Each is RESUMED, not restarted from
 * nothing: its conversation was saved as it went, and a turn that was in flight at the close is lost.
 */
export function agentsToReopen(fromFile: unknown, fromDatabase: readonly OpenAgent[], max = 24): OpenAgent[] {
  const out: OpenAgent[] = [];
  const seen = new Set<string>();
  const add = (boardId: unknown, nodeId: unknown): void => {
    if (typeof boardId !== 'string' || typeof nodeId !== 'string' || !boardId || !nodeId) return;
    if (boardId.length > 200 || nodeId.length > 200) return;
    const key = `${boardId}\u0000${nodeId}`;
    if (seen.has(key) || out.length >= max) return;
    seen.add(key);
    out.push({ boardId, nodeId });
  };
  const listed = typeof fromFile === 'object' && fromFile !== null && Array.isArray((fromFile as { open?: unknown }).open)
    ? (fromFile as { open: unknown[] }).open
    : [];
  for (const entry of listed) {
    if (typeof entry === 'object' && entry !== null) add((entry as OpenAgent).boardId, (entry as OpenAgent).nodeId);
  }
  for (const row of fromDatabase) add(row.boardId, row.nodeId);
  return out;
}
