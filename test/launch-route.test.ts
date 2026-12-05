import { describe, expect, it } from 'vitest';
import {
  NOTE_ALREADY_RUNNING,
  NOTE_IN_ITS_OWN_WINDOW,
  NOTE_NOT_DELIVERED,
  agentsToReopen,
  launchModeFor,
  launchRoute,
  type LaunchAsk
} from '../packages/shared/launch-route.js';

/**
 * Where a session goes and whether a second may start (2026-12-05). William saw the secretary open
 * twice in windows of its own, and JARVIS-PRIME and CC-SKYNET open outside the console: every
 * scheduled run, summons and PROMPT → NODE build asked for a FRESH session in the node's own mode,
 * which was "popout", beside whatever was already running.
 */
const ask = (over: Partial<LaunchAsk> = {}): LaunchAsk => ({
  nodeLaunch: 'popout', embedded: false, embeddedAvailable: true, hasPrompt: false, deliver: false, running: 'none', ...over
});

describe('a new session opens in the console', () => {
  it('a node that says popout opens in the console when the console can run here', () => {
    expect(launchModeFor('popout', false, true)).toBe('embedded');
    expect(launchModeFor(undefined, false, true)).toBe('embedded');
    expect(launchRoute(ask())).toEqual({ do: 'launch', mode: 'embedded' });
  });

  it('falls back to its own window only when the console cannot run on this machine', () => {
    expect(launchModeFor('popout', false, false)).toBe('popout');
    expect(launchModeFor(undefined, false, false)).toBe('popout');
  });

  it('an elevated launch keeps its own window: the console is unelevated, and so are its terminals', () => {
    expect(launchModeFor('popout-elevated', false, true)).toBe('popout-elevated');
    expect(launchModeFor('headless', false, true)).toBe('headless');
    expect(launchModeFor('embedded', false, false)).toBe('embedded');   // said, and refused in words if it cannot run
  });

  it('the console\'s own START is the console whatever the node says', () => {
    expect(launchModeFor('popout-elevated', true, true)).toBe('embedded');
  });
});

describe('one agent, one session', () => {
  it('a task for an agent already running in the console is handed to it, fresh or not', () => {
    expect(launchRoute(ask({ hasPrompt: true, deliver: true, running: 'console' }))).toEqual({ do: 'deliver' });
  });

  it('a caller that may not hand a task over starts nothing and says the task was not delivered', () => {
    expect(launchRoute(ask({ hasPrompt: true, deliver: false, running: 'console' }))).toEqual({ do: 'already', note: NOTE_NOT_DELIVERED });
  });

  it('an agent running in a window of its own is never given a second session beside it', () => {
    expect(launchRoute(ask({ hasPrompt: true, deliver: true, running: 'window' }))).toEqual({ do: 'already', note: NOTE_IN_ITS_OWN_WINDOW });
    expect(launchRoute(ask({ running: 'window' }))).toEqual({ do: 'already', note: NOTE_ALREADY_RUNNING });
  });

  it('a start with no task, for a running agent, is the running agent', () => {
    expect(launchRoute(ask({ running: 'console' }))).toEqual({ do: 'already', note: NOTE_ALREADY_RUNNING });
  });

  it('every answer while something runs is one of the three, and none of them launches', () => {
    for (const running of ['console', 'window'] as const) {
      for (const hasPrompt of [false, true]) {
        for (const deliver of [false, true]) {
          for (const nodeLaunch of ['popout', 'popout-elevated', 'embedded', 'headless', undefined] as const) {
            expect(launchRoute(ask({ running, hasPrompt, deliver, nodeLaunch })).do).not.toBe('launch');
          }
        }
      }
    }
  });
});

describe('reopening the console\'s agents after a restart', () => {
  it('takes what the last run wrote at its close, then the database\'s open rows, each once', () => {
    const file = { open: [{ boardId: 'root', nodeId: 'u3_jarvis_hands' }, { boardId: 'scheduleos', nodeId: 'u_cc_secretary' }] };
    const db = [{ boardId: 'root', nodeId: 'u3_jarvis_hands' }, { boardId: 'root', nodeId: 'u8_phantom' }];
    expect(agentsToReopen(file, db)).toEqual([
      { boardId: 'root', nodeId: 'u3_jarvis_hands' },
      { boardId: 'scheduleos', nodeId: 'u_cc_secretary' },
      { boardId: 'root', nodeId: 'u8_phantom' }
    ]);
  });

  it('reads a missing or malformed file as nothing, and drops entries that are not two short names', () => {
    expect(agentsToReopen(null, [])).toEqual([]);
    expect(agentsToReopen('nonsense', [{ boardId: 'root', nodeId: 'a' }])).toEqual([{ boardId: 'root', nodeId: 'a' }]);
    expect(agentsToReopen({ open: [{ boardId: 'root' }, { boardId: 1, nodeId: 'x' }, null, 'x', { boardId: 'r', nodeId: 'n'.repeat(201) }] }, [])).toEqual([]);
  });

  it('reopens at most a bounded number, so a corrupt file cannot start a hundred sessions', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ boardId: 'root', nodeId: `n${i}` }));
    expect(agentsToReopen({ open: many }, [], 24)).toHaveLength(24);
  });
});
