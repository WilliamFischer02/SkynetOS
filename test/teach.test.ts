import { describe, expect, it } from 'vitest';
import type { ActionStep, UiTarget } from '../packages/shared/actions.js';
import { REPLAY_QUESTION, SPOKEN_STEPS, countedSteps, spokenStep, teachDescription, teachStartLine, teachSummary, uniqueActionName } from '../packages/shared/teach.js';
import { parsePhrasebook, phraseEntry, serialisePhrase } from '../packages/shared/phrasebook.js';

/** Teach by voice (docs/11 § Teach by voice): the bracket's pure rules. */

const target = (over: Partial<UiTarget> = {}): UiTarget => ({
  process: 'obs64.exe', windowTitle: 'OBS Studio', controlName: 'Start Streaming', controlType: 'ControlType.Button', className: '',
  rect: [0, 0, 10, 10], relX: 0.5, relY: 0.5, monitor: 1, ...over
});

const steps: ActionStep[] = [
  { t: 0, kind: 'move', x: 1, y: 1 },
  { t: 10, kind: 'click', x: 1, y: 1, target: target() },
  { t: 20, kind: 'wheel', x: 1, y: 1, delta: -1 },
  { t: 30, kind: 'key', keys: 'Ctrl+S' },
  { t: 40, kind: 'text', text: 'hello from jarvis' },
  { t: 50, kind: 'paused', reason: 'a sign-in window' },
  { t: 60, kind: 'dblclick', x: 2, y: 2, target: target({ controlName: '', controlType: 'ControlType.ListItem', process: 'explorer.exe' }) },
  { t: 70, kind: 'rightclick', x: 2, y: 2, target: target({ controlName: 'Scene', process: '' }) }
];

describe('what is said', () => {
  it('starts with the name and how the lesson ends', () => {
    expect(teachStartLine('set up the stream')).toBe('Watching. Show me how to set up the stream, then say "that\'s it".');
  });

  it('describes the saved action by day and sentence, clipped', () => {
    expect(teachDescription('teach you to set up the stream', new Date('2026-11-12T03:00:00Z'))).toBe('Taught by voice on 2026-11-12: "teach you to set up the stream".');
    expect(teachDescription('x'.repeat(300), new Date('2026-11-12T03:00:00Z')).length).toBeLessThan(240);
  });

  it('counts only the steps a person would call an action', () => {
    expect(countedSteps(steps).map((s) => s.kind)).toEqual(['click', 'key', 'text', 'dblclick', 'rightclick']);
  });

  it('puts one step into words', () => {
    expect(spokenStep(steps[1]!)).toBe('click Start Streaming in obs64');
    expect(spokenStep(steps[3]!)).toBe('press control s');
    expect(spokenStep(steps[4]!)).toBe('type hello from jarvis');
    expect(spokenStep(steps[6]!)).toBe('double-click a listitem in explorer');
    expect(spokenStep(steps[7]!)).toBe('right-click Scene');
    expect(spokenStep(steps[0]!)).toBeNull();
    expect(spokenStep({ t: 0, kind: 'text', text: 'a'.repeat(50) })).toBe(`type ${'a'.repeat(31)}…`);
  });

  it('reads back at most SPOKEN_STEPS, counts the rest, and ends with the question', () => {
    const line = teachSummary('Stream setup', steps);
    expect(line).toBe('Saved as Stream setup, 5 steps: click Start Streaming in obs64, press control s, type hello from jarvis, double-click a listitem in explorer, and one more. Shall I do it back?');
    expect(SPOKEN_STEPS).toBe(4);
    expect(teachSummary('One', [steps[1]!])).toBe('Saved as One, one step: click Start Streaming in obs64. Shall I do it back?');
    expect(teachSummary('Many', [...steps, ...steps])).toContain(', and 6 more. ' + REPLAY_QUESTION);
  });

  it('says so when nothing but the mouse moved', () => {
    expect(teachSummary('Nothing', [steps[0]!, steps[2]!])).toBe('I saw nothing but the mouse move, so there is nothing to keep.');
  });
});

describe('the name', () => {
  it('is kept unique by a number, never by replacing', () => {
    expect(uniqueActionName('Morning setup', [])).toBe('Morning setup');
    expect(uniqueActionName('Morning setup', ['morning SETUP'])).toBe('Morning setup 2');
    expect(uniqueActionName('Morning setup', ['Morning setup', 'Morning setup 2'])).toBe('Morning setup 3');
  });
});

describe('the phrasebook kind', () => {
  it('learns an action pair and reads it back', () => {
    // normalisePhrase drops articles, so "the" is not in what is written.
    const e = phraseEntry('teach you to set up the stream', 'action', 'rec-20261112-abc', new Date('2026-11-12T03:00:00Z'));
    expect(e).toEqual({ s: 'teach you to set up stream', k: 'action', id: 'rec-20261112-abc', d: '2026-11-12' });
    expect(parsePhrasebook(serialisePhrase(e!) + '\n')).toEqual([e]);
  });
});
