/**
 * JARVIS Voice without the board (docs/11 § The window → Voice only; rules in docs/07 § JARVIS
 * Voice, the Voice-only row).
 *
 * William, 2026-11-11: "allow the JARVIS Voice program to run independently of SkynetOS's main
 * board being open." Until then the board's `closed` called `app.quit()`, so the hologram window,
 * voice, speech and the desktop helper lived exactly as long as the board did.
 *
 * Pure, so the lifecycle is tested without Electron (test/voice-only.test.ts):
 *   - the launch flag (`--voice-only`, `npm run voice`);
 *   - what a second launch asks of the running copy (open JARVIS, or the usual newest-wins hand-over);
 *   - whether the app quits when a window closes, given what is left open and whether voice runs;
 *   - what main does with a sentence when no board exists to act on it.
 * Main (src/main/index.ts, services/voice-only.ts, services/instance.ts) follows these answers.
 */

import type { Intent } from './intent.js';

/** On the executable's command line (`SkynetOS.exe --voice-only`), or `npm run voice` in dev. */
export const VOICE_ONLY_FLAG = '--voice-only';

/** The one line for everything that needs a board window to happen. Said, never silent. */
export const NO_BOARD = 'The board is not open.';

/** Was this copy started as JARVIS Voice alone? `--voice-only` anywhere on the line, any case. */
export function hasVoiceOnlyFlag(argv: readonly unknown[]): boolean {
  return Array.isArray(argv) && argv.some((a) => typeof a === 'string' && a.trim().toLowerCase() === VOICE_ONLY_FLAG);
}

/**
 * What a second launch asks of the copy that holds the single-instance lock (services/instance.ts).
 *
 *   openHologram  it was started with `--voice-only`: the running copy opens (or restores) the
 *                 JARVIS window and keeps running, and the new copy exits. Nothing is replaced,
 *                 so a board that is open stays open.
 *   handOver      anything else: the newest copy wins, as before (William: "detect an already open
 *                 version, closes it, and opens a refreshed version").
 *
 * The flag is read from the copy's argv and from the `additionalData` it passed with the lock
 * request, because Chromium may add switches to the argv a second instance reports.
 */
export type SecondLaunch = 'openHologram' | 'handOver';

export function secondLaunchAction(argv: readonly unknown[], additionalData?: unknown): SecondLaunch {
  const data = additionalData && typeof additionalData === 'object' ? (additionalData as Record<string, unknown>) : {};
  return data['voiceOnly'] === true || hasVoiceOnlyFlag(argv) ? 'openHologram' : 'handOver';
}

/** The two windows that keep SkynetOS running. Faces, chat, capture and vision windows do not. */
export type AppWindow = 'board' | 'hologram';

export interface CloseState {
  /** The window that is closing or has just closed; null when Electron reports none left. */
  closing: AppWindow | null;
  /** The board window exists (shown, hidden to the tray, or minimised). */
  boardOpen: boolean;
  /** The JARVIS Voice window exists (shown or minimised). */
  hologramOpen: boolean;
  /** Voice is switched on and able to run: the wake word is listening or starting. */
  voiceOn: boolean;
  /** The tray icon exists: the way back to a window, and to Quit, when none is open. */
  trayUp: boolean;
}

/**
 * Should SkynetOS quit now that `closing` has closed?
 *
 *   - Not while the other window is open: closing the board leaves JARVIS running, closing JARVIS
 *     leaves the board. (The closing window is never counted, whether or not the caller has
 *     already seen it go.)
 *   - With no window left, not while voice is on AND the tray is up: JARVIS keeps listening in the
 *     tray, which brings either window back and holds Quit. Without a tray nothing could, so it
 *     quits rather than leave a microphone running behind no window at all.
 *   - Otherwise yes: that was the last window.
 *
 * The other ways out are unchanged and not decided here: the tray's Quit (`app.quit()`), and the
 * hologram's shutdown, which switches voice off before it closes the window, so with no board open
 * this answers yes.
 */
export function shouldQuitOnClose(s: CloseState): boolean {
  const board = s.boardOpen && s.closing !== 'board';
  const hologram = s.hologramOpen && s.closing !== 'hologram';
  if (board || hologram) return false;
  return !(s.voiceOn && s.trayUp);
}

/** Why it stays, in words for the log; null when it quits. */
export function stayReason(s: CloseState): string | null {
  if (shouldQuitOnClose(s)) return null;
  if (s.boardOpen && s.closing !== 'board') return 'the board is open';
  if (s.hologramOpen && s.closing !== 'hologram') return 'the JARVIS window is open';
  return 'voice is on, in the tray';
}

/**
 * How main carries out a sentence when there is no board window to act on it
 * (services/voice-only.ts). The grammar is the board's own (`resolveIntent`, over the root board
 * read-only), so a sentence means the same thing with or without a board; only who acts differs.
 *
 *   plan        the planner first (`planAndRun`), then conversation when the words were not a
 *               command at all; both end their own turns in main, as they do for the board
 *   desktop · hologram · action · dictate · split
 *               the same main functions the board's channels reach, under the same rules
 *   stop        halt the desktop and stop speaking, then say the line
 *   voice       the microphone switch (`voice:setEnabled`'s function)
 *   say         nothing to do but say `line`: the board-shaped ones are NO_BOARD
 *
 * Nothing here can reach `command:apply` or `prompt:send`: every board command, board-by-voice op,
 * view action and the Face's `faceSend` is NO_BOARD, and a spoken deletion keeps its refusal.
 */
export type NoBoardRoute =
  | { via: 'plan'; understood: boolean; line: string }
  | { via: 'desktop' | 'hologram' | 'action' | 'dictate' | 'split' }
  | { via: 'stop'; line: string }
  | { via: 'voice'; on: boolean; line: string }
  | { via: 'say'; line: string };

export function routeWithoutBoard(intent: Intent): NoBoardRoute {
  switch (intent.kind) {
    case 'desktop':
    case 'hologram':
    case 'action':
    case 'dictate':
    case 'split':
      return { via: intent.kind };
    case 'confirm':
      // A deletion is refused in its own words whether or not the board is open.
      return { via: 'say', line: intent.say };
    case 'command':
    case 'board':
    case 'ambiguous':
      // Edits, wires, rooms, selections, read-backs, and "which one?" between nodes: all the board's.
      return { via: 'say', line: NO_BOARD };
    case 'console':
      // The console's agents by voice (docs/12 § JARVIS) are the board window's too: `console:voice`
      // is refused from anywhere else, and a "tell" puts words into an agent's session, which is
      // the kind of thing nothing here may reach. Not reached today: main's context without a board
      // carries no roster (`IntentContext.agents`), so no sentence resolves to this. 2026-11-30 merge.
      return { via: 'say', line: NO_BOARD };
    case 'view':
      switch (intent.action.type) {
        case 'stop': return { via: 'stop', line: intent.say };
        case 'voiceControl': return { via: 'voice', on: intent.action.on, line: intent.say };
        // Manual control drives the board; the Face is reached from the board (`prompt:*` unchanged).
        default: return { via: 'say', line: NO_BOARD };
      }
    case 'unknown':
      if (!intent.understood || intent.plannable) return { via: 'plan', understood: intent.understood, line: intent.say };
      return { via: 'say', line: intent.say };
  }
}
