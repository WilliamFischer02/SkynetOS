import { describe, expect, it } from 'vitest';
import type { BoardNode } from '../packages/shared/types.js';
import { VOICE_DELETION_REFUSAL, type BoardHit } from '../packages/shared/board-voice.js';
import { resolveIntent, type Intent, type IntentContext } from '../packages/shared/intent.js';
import { AGENT_METHODS, CHANNELS, HOLOGRAM_ALLOWED, REMOTE_METHODS } from '../packages/shared/ipc.js';
import {
  NO_BOARD,
  VOICE_ONLY_FLAG,
  hasVoiceOnlyFlag,
  routeWithoutBoard,
  secondLaunchAction,
  shouldQuitOnClose,
  stayReason,
  type AppWindow,
  type CloseState
} from '../packages/shared/voice-only.js';

/*
 * JARVIS Voice without the board (docs/11 § The window → Voice only; docs/07 § JARVIS Voice, the
 * Voice-only row). William, 2026-11-11: "allow the JARVIS Voice program to run independently of
 * SkynetOS's main board being open." The pure half: the flag, the second launch, whether a closing
 * window quits the app, and what main does with a sentence when there is no board to act on it.
 */

describe('the --voice-only flag', () => {
  it('is read from an installed copy and from npm run voice', () => {
    expect(VOICE_ONLY_FLAG).toBe('--voice-only');
    expect(hasVoiceOnlyFlag(['C:/Users/w/AppData/Local/Programs/SkynetOS/SkynetOS.exe', '--voice-only'])).toBe(true);
    // electron-vite dev -- --voice-only spawns `electron . --voice-only`.
    expect(hasVoiceOnlyFlag(['C:/dev/SkynetOS/node_modules/electron/dist/electron.exe', '.', '--voice-only'])).toBe(true);
    expect(hasVoiceOnlyFlag(['SkynetOS.exe', '--allow-file-access-from-files', '--VOICE-ONLY'])).toBe(true);
  });

  it('is not anything near it', () => {
    expect(hasVoiceOnlyFlag(['SkynetOS.exe'])).toBe(false);
    expect(hasVoiceOnlyFlag([])).toBe(false);
    for (const near of ['--voice', '--voice-onlyx', 'voice-only', '--voice-only=false', '-voice-only']) {
      expect(hasVoiceOnlyFlag(['SkynetOS.exe', near])).toBe(false);
    }
    expect(hasVoiceOnlyFlag([null, 7, { flag: '--voice-only' }])).toBe(false);
    expect(hasVoiceOnlyFlag('--voice-only' as unknown as string[])).toBe(false);
  });
});

describe('a second launch', () => {
  it('opens JARVIS in the running copy when it was started --voice-only', () => {
    expect(secondLaunchAction(['SkynetOS.exe', '--voice-only'])).toBe('openHologram');
    // Chromium may add switches to the argv; the lock request's additionalData carries it too.
    expect(secondLaunchAction(['SkynetOS.exe'], { voiceOnly: true })).toBe('openHologram');
  });

  it('otherwise hands over, newest wins, as before', () => {
    expect(secondLaunchAction(['SkynetOS.exe'])).toBe('handOver');
    expect(secondLaunchAction(['SkynetOS.exe'], { voiceOnly: false })).toBe('handOver');
    expect(secondLaunchAction(['SkynetOS.exe'], { voiceOnly: 'yes' })).toBe('handOver');
    expect(secondLaunchAction(['SkynetOS.exe'], null)).toBe('handOver');
    expect(secondLaunchAction([], undefined)).toBe('handOver');
  });
});

describe('should the app quit when this window closes?', () => {
  const base: CloseState = { closing: 'board', boardOpen: false, hologramOpen: false, voiceOn: false, trayUp: true };
  const quits = (over: Partial<CloseState>): boolean => shouldQuitOnClose({ ...base, ...over });

  it('closing the board leaves JARVIS running while its window is open', () => {
    expect(quits({ closing: 'board', hologramOpen: true })).toBe(false);
    expect(quits({ closing: 'board', hologramOpen: true, voiceOn: false, trayUp: false })).toBe(false);
  });

  it('closing the board leaves voice listening in the tray, with no window', () => {
    expect(quits({ closing: 'board', voiceOn: true, trayUp: true })).toBe(false);
  });

  it('closing the board quits as it always did when nothing else runs', () => {
    expect(quits({ closing: 'board', boardOpen: true, hologramOpen: false, voiceOn: false })).toBe(true);
    expect(quits({ closing: 'board' })).toBe(true);
  });

  it('never keeps a microphone running behind no window and no tray', () => {
    expect(quits({ closing: 'board', voiceOn: true, trayUp: false })).toBe(true);
    expect(quits({ closing: 'hologram', voiceOn: true, trayUp: false })).toBe(true);
    expect(quits({ closing: null, voiceOn: true, trayUp: false })).toBe(true);
  });

  it("closing JARVIS leaves the board, and the board's absence plus voice leaves the tray", () => {
    expect(quits({ closing: 'hologram', boardOpen: true })).toBe(false);
    expect(quits({ closing: 'hologram', boardOpen: false, voiceOn: true, trayUp: true })).toBe(false);
    expect(quits({ closing: 'hologram', boardOpen: false, voiceOn: false })).toBe(true);
  });

  it("the hologram's shutdown with no board quits: voice goes off before its window closes", () => {
    expect(quits({ closing: 'hologram', boardOpen: false, hologramOpen: true, voiceOn: false, trayUp: true })).toBe(true);
    // With the board open, SkynetOS is untouched, as docs/07 says.
    expect(quits({ closing: 'hologram', boardOpen: true, hologramOpen: true, voiceOn: false })).toBe(false);
  });

  it('never counts the closing window, whether or not the caller has seen it go', () => {
    for (const closing of ['board', 'hologram'] as AppWindow[]) {
      const other = closing === 'board' ? 'hologramOpen' : 'boardOpen';
      const self = closing === 'board' ? 'boardOpen' : 'hologramOpen';
      expect(quits({ closing, [self]: true, [other]: false })).toBe(quits({ closing, [self]: false, [other]: false }));
    }
  });

  it('when every window has gone (window-all-closed), voice in the tray is all that keeps it', () => {
    expect(quits({ closing: null })).toBe(true);
    expect(quits({ closing: null, voiceOn: true })).toBe(false);
  });

  it('over every combination: never quits while the other window is open', () => {
    const bools = [false, true];
    for (const closing of ['board', 'hologram', null] as (AppWindow | null)[]) {
      for (const boardOpen of bools) for (const hologramOpen of bools) for (const voiceOn of bools) for (const trayUp of bools) {
        const state: CloseState = { closing, boardOpen, hologramOpen, voiceOn, trayUp };
        const otherOpen = (boardOpen && closing !== 'board') || (hologramOpen && closing !== 'hologram');
        const quit = shouldQuitOnClose(state);
        if (otherOpen) expect(quit).toBe(false);
        else expect(quit).toBe(!(voiceOn && trayUp));
        // The log line says why it stays, and only when it stays.
        expect(stayReason(state) === null).toBe(quit);
      }
    }
  });

  it('says why it stays up', () => {
    expect(stayReason({ ...base, closing: 'hologram', boardOpen: true })).toBe('the board is open');
    expect(stayReason({ ...base, closing: 'board', hologramOpen: true })).toBe('the JARVIS window is open');
    expect(stayReason({ ...base, closing: 'board', voiceOn: true })).toBe('voice is on, in the tray');
  });
});

/* ────────────────────────── a sentence with no board ────────────────────────── */

const ROOT: BoardNode[] = [
  { id: 'r_story', kind: 'drive.room', name: 'Story', pos: { x: 2, y: 2 }, boardFile: 'storyos/room.board.json' },
  { id: 'a_prime', kind: 'agent.code', name: 'JARVIS-PRIME', designator: 'U3', pos: { x: 10, y: 4 } },
  { id: 'f_notes', kind: 'file.document', name: 'TIMESERVED NOTES', pos: { x: 1, y: 1 } }
] as BoardNode[];
const HITS: BoardHit[] = ROOT.map((node) => ({ boardId: 'root', path: [], room: 'SKYNETOS MAINBOARD', node }));

/** What services/voice-only.ts hands the grammar: the root board read-only, nothing selected. */
function noBoard(over: Partial<IntentContext> = {}): IntentContext {
  return {
    boardId: 'root', nodes: ROOT, edges: [], selectedId: null, actor: 'voice',
    apps: [{ name: 'notepad', path: 'C:/Windows/notepad.exe', source: 'settings' }], monitors: 2,
    boards: HITS, inRoom: false, pendingEdit: false, ...over
  };
}
const route = (said: string) => routeWithoutBoard(resolveIntent(said, noBoard()));

describe('a sentence with no board to act on it', () => {
  it('says "The board is not open." for everything the board does', () => {
    expect(NO_BOARD).toBe('The board is not open.');
    for (const said of ['zoom in', 'select jarvis prime', 'open timeserved notes', 'go to the story room', 'rename jarvis prime to prime', 'connect jarvis prime to timeserved notes', 'undo', 'give me manual control']) {
      expect({ said, route: route(said) }).toEqual({ said, route: { via: 'say', line: NO_BOARD } });
    }
  });

  it('does not reach the Face from here: `prompt:*` is the board\'s, unchanged', () => {
    expect(route('ask the face what is on my calendar')).toEqual({ via: 'say', line: NO_BOARD });
  });

  it('keeps the deletion refusal in its own words', () => {
    expect(route('delete timeserved notes')).toEqual({ via: 'say', line: VOICE_DELETION_REFUSAL });
  });

  it('runs what lives in main: the desktop, JARVIS\'s own controls, stop, the microphone', () => {
    expect(route('open notepad on two')).toEqual({ via: 'desktop' });
    expect(route('take dictation')).toEqual({ via: 'hologram' });
    expect(route('stop')).toMatchObject({ via: 'stop' });
    expect(route('stop listening')).toMatchObject({ via: 'voice', on: false });
  });

  it('offers a question to the planner, then conversation, as the board does', () => {
    expect(route('what is the capital of peru')).toMatchObject({ via: 'plan', understood: false });
  });

  it('maps every kind of intent, and nothing board-shaped goes anywhere but a spoken line', () => {
    const request = { command: { type: 'node.update', id: 'a_prime', patch: { name: 'X' } }, actor: 'voice', label: 'rename' } as unknown;
    const cases: [Intent, unknown][] = [
      [{ kind: 'command', request, say: 'Renamed.' } as Intent, { via: 'say', line: NO_BOARD }],
      [{ kind: 'confirm', request, say: 'Delete it by hand.', because: 'destructive' } as Intent, { via: 'say', line: 'Delete it by hand.' }],
      [{ kind: 'board', op: { type: 'answer', yes: true }, say: 'Done.' } as Intent, { via: 'say', line: NO_BOARD }],
      [{ kind: 'ambiguous', say: 'Which one?', candidates: [] }, { via: 'say', line: NO_BOARD }],
      [{ kind: 'view', action: { type: 'faceSend', text: 'hi' }, say: 'Sent.' }, { via: 'say', line: NO_BOARD }],
      [{ kind: 'view', action: { type: 'gestureControl', on: true }, say: 'Manual control.' }, { via: 'say', line: NO_BOARD }],
      [{ kind: 'view', action: { type: 'matrix', open: true }, say: 'The matrix.' }, { via: 'say', line: NO_BOARD }],
      [{ kind: 'view', action: { type: 'stop' }, say: 'Stopping.' }, { via: 'stop', line: 'Stopping.' }],
      [{ kind: 'view', action: { type: 'voiceControl', on: false }, say: 'Microphone off.' }, { via: 'voice', on: false, line: 'Microphone off.' }],
      [{ kind: 'action', name: 'morning setup', say: 'Running it.' }, { via: 'action' }],
      [{ kind: 'unknown', say: 'I do not see anything here called "x".', heard: 'open x', understood: true, plannable: true }, { via: 'plan', understood: true, line: 'I do not see anything here called "x".' }],
      [{ kind: 'unknown', say: 'Rename it to what, sir?', heard: 'rename it', understood: true }, { via: 'say', line: 'Rename it to what, sir?' }]
    ];
    for (const [intent, expected] of cases) expect(routeWithoutBoard(intent)).toEqual(expected);
  });
});

describe('Voice only adds no channel and widens no grant', () => {
  it('has no channel of its own', () => {
    const named = (CHANNELS as readonly string[]).filter((c) => /voice-?only|voiceonly|^app:voice/i.test(c));
    expect(named).toEqual([]);
  });

  it('leaves the JARVIS window on HOLOGRAM_ALLOWED: still no board, file, session or Face channel', () => {
    for (const c of ['command:apply', 'node:open', 'terminal:open', 'session:start', 'prompt:send', 'desktop:run', 'turn:report', 'board:context']) {
      expect(HOLOGRAM_ALLOWED as readonly string[]).not.toContain(c);
    }
  });

  it('keeps voice:typed, which no longer needs a board, user-only', () => {
    expect(AGENT_METHODS as readonly string[]).not.toContain('voice:typed');
    expect(REMOTE_METHODS as readonly string[]).not.toContain('voice:typed');
  });
});
