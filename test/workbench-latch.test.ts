import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { EVENTS } from '../packages/shared/ipc.js';
import { LATCH, createLatch, latchCaption, latchLevel, latchMarked, latchStep, latchSubject, type LatchEvent, type LatchState, type LatchSubject } from '../packages/shared/workbench-latch.js';

/**
 * The latch (docs/14-WORKBENCH-IDEAS § 23): whatever the ray is on when the wake word is heard is
 * "this" until the sentence has been dealt with, even as the hand drops and the ray wanders. A state
 * machine with the clock handed in: no test here waits for real time.
 */

const FILE: LatchSubject = { kind: 'place', path: 'c:/dev/skynetos/packages/shared/gesture-os.ts', name: 'gesture-os.ts' };
const OTHER: LatchSubject = { kind: 'place', path: 'c:/dev/skynetos/handoff.md', name: 'handoff.md' };
const AGENT: LatchSubject = { kind: 'agent', session: 'session-a', path: 'c:/dev/skynetos/handoff.md', name: 'CC-SKYNET' };

const wake = (t: number, under: LatchSubject | null, selected: LatchSubject | null = null): LatchEvent => ({ type: 'wake', t, under, selected });
/** A latch that has had these events, in order. */
function after(...events: LatchEvent[]): LatchState {
  const state = createLatch();
  for (const ev of events) latchStep(state, ev);
  return state;
}

describe('the wake word takes hold of what the ray is on', () => {
  it('at rest there is no subject, no mark and no caption', () => {
    const state = createLatch();
    expect(state.phase).toBe('idle');
    expect(latchSubject(state)).toBeNull();
    expect(latchMarked(state)).toBe(false);
    expect(latchLevel(state, 0)).toBe(0);
    expect(latchCaption(state)).toBe('');
  });

  it('latches it at once: the subject, the brackets at full brightness, and its name at the head of the caption before the sentence arrives', () => {
    const state = createLatch();
    expect(latchStep(state, wake(1000, FILE))).toBe(true);
    expect(state.phase).toBe('listening');
    expect(latchSubject(state)).toBe(FILE);
    expect(state.from).toBe('ray');
    expect(latchMarked(state)).toBe(true);
    expect(latchLevel(state, 1000)).toBe(1);
    expect(latchCaption(state)).toBe('[gesture-os.ts]');
  });

  it('an agent\'s orb is latched like a file: it is the session that is "this"', () => {
    const state = after(wake(0, AGENT));
    expect(latchSubject(state)).toMatchObject({ kind: 'agent', session: 'session-a' });
    expect(latchCaption(state)).toBe('[CC-SKYNET]');
  });

  it('with nothing under the ray, "this" is what is selected, and it wears no brackets (it already wears its rings)', () => {
    const state = after(wake(0, null, OTHER));
    expect(latchSubject(state)).toBe(OTHER);
    expect(state.from).toBe('selection');
    expect(latchMarked(state)).toBe(false);
    expect(latchLevel(state, 10)).toBe(0);
    expect(latchCaption(state)).toBe('[handoff.md]');
  });

  it('the ray outranks the selection', () => {
    expect(latchSubject(after(wake(0, FILE, OTHER)))).toBe(FILE);
  });

  it('with neither, there is no subject: the sentence will be answered "I do not know which you mean"', () => {
    const state = after(wake(0, null, null));
    expect(state.phase).toBe('listening');
    expect(latchSubject(state)).toBeNull();
    expect(latchMarked(state)).toBe(false);
    expect(latchCaption(state)).toBe('');
  });
});

describe('it stays the subject while he speaks, though the hand drops and the ray wanders', () => {
  it('nothing the ray does afterwards moves it: there is no event for the ray at all', () => {
    const state = after(wake(0, FILE));
    // Three seconds of frames with the hand down.
    for (let t = 16; t < 3000; t += 16) expect(latchStep(state, { type: 'tick', t })).toBe(false);
    expect(latchSubject(state)).toBe(FILE);
    // The union of events has no "ray moved": the only way to change the subject is a wake.
    const kinds: LatchEvent['type'][] = ['wake', 'speech', 'heard', 'done', 'cancel', 'tick'];
    expect(kinds.length).toBe(6);
  });

  it('a second wake word while he is still speaking does not move "this" (the same wake reported twice, or the television)', () => {
    const state = after(wake(0, FILE));
    expect(latchStep(state, wake(40, OTHER))).toBe(false);
    expect(latchStep(state, wake(900, null, OTHER))).toBe(false);
    expect(latchSubject(state)).toBe(FILE);
    expect(state.wokeAt).toBe(0);
  });

  it('holds through the sentence arriving, until it has been dealt with', () => {
    const state = after(wake(0, FILE), { type: 'speech', t: 600 });
    expect(latchStep(state, { type: 'heard', t: 2400, text: 'Jarvis, open it.' })).toBe(true);
    expect(state.phase).toBe('answering');
    // This is when the sentence is bound: "it" is still the file.
    expect(latchSubject(state)).toBe(FILE);
    expect(latchLevel(state, 2500)).toBe(1);
    expect(latchStep(state, { type: 'done', t: 3100 })).toBe(true);
    expect(state.phase).toBe('released');
    expect(state.end).toBe('done');
    // Dealt with: it is "this" no longer.
    expect(latchSubject(state)).toBeNull();
    expect(latchCaption(state)).toBe('');
  });
});

describe('it lets go', () => {
  it('after eight seconds with no sentence', () => {
    const state = after(wake(1000, FILE));
    expect(latchStep(state, { type: 'tick', t: 1000 + LATCH.listenMs - 1 })).toBe(false);
    expect(latchSubject(state)).toBe(FILE);
    expect(latchStep(state, { type: 'tick', t: 1000 + LATCH.listenMs })).toBe(true);
    expect(state.end).toBe('timeout');
    expect(latchSubject(state)).toBeNull();
    expect(LATCH.listenMs).toBe(8000);
  });

  it('but not while he is still speaking: speech restarts the clock, so a long sentence is not cut off', () => {
    const state = after(wake(0, FILE), { type: 'speech', t: 6000 });
    latchStep(state, { type: 'tick', t: 9000 });
    expect(latchSubject(state)).toBe(FILE);
    latchStep(state, { type: 'speech', t: 12_000 });
    latchStep(state, { type: 'tick', t: 19_000 });
    expect(latchSubject(state)).toBe(FILE);
    latchStep(state, { type: 'tick', t: 20_000 });
    expect(state.end).toBe('timeout');
  });

  it('and never later than a minute, whatever keeps arriving', () => {
    const state = after(wake(0, FILE));
    for (let t = 1000; t < LATCH.maxMs; t += 1000) { latchStep(state, { type: 'speech', t }); latchStep(state, { type: 'tick', t }); }
    expect(latchSubject(state)).toBe(FILE);
    latchStep(state, { type: 'tick', t: LATCH.maxMs });
    expect(state.phase).toBe('released');
  });

  it('when nobody spoke: an empty sentence is no sentence', () => {
    for (const text of ['', '   ']) {
      const state = after(wake(0, FILE), { type: 'heard', t: 2000, text });
      expect(state.phase).toBe('released');
      expect(state.end).toBe('silence');
      expect(latchSubject(state)).toBeNull();
    }
  });

  it('when he says cancel, while speaking or while it is being dealt with', () => {
    const speaking = after(wake(0, FILE), { type: 'cancel', t: 700 });
    expect(speaking.end).toBe('cancel');
    expect(latchSubject(speaking)).toBeNull();
    const dealing = after(wake(0, FILE), { type: 'heard', t: 900, text: 'open it' }, { type: 'cancel', t: 1000 });
    expect(dealing.end).toBe('cancel');
    // With nothing latched, cancel is nothing.
    expect(latchStep(createLatch(), { type: 'cancel', t: 5 })).toBe(false);
  });

  it('when a sentence was heard and never reported dealt with', () => {
    const state = after(wake(0, FILE), { type: 'heard', t: 1000, text: 'open it' });
    latchStep(state, { type: 'tick', t: 1000 + LATCH.answerMs - 1 });
    expect(latchSubject(state)).toBe(FILE);
    latchStep(state, { type: 'tick', t: 1000 + LATCH.answerMs });
    expect(state.end).toBe('timeout');
  });
});

describe('the mark fades a brightness step a step, and then it is gone', () => {
  it('five steps of a twelfth of a second, each a whole level', () => {
    const state = after(wake(0, FILE), { type: 'heard', t: 1000, text: 'what is this' }, { type: 'done', t: 2000 });
    expect(latchMarked(state)).toBe(true);
    const levels: number[] = [];
    for (let k = 0; k < LATCH.fadeSteps + 1; k++) levels.push(+latchLevel(state, 2000 + k * LATCH.fadeStepMs + 1).toFixed(3));
    expect(levels).toEqual([0.8, 0.6, 0.4, 0.2, 0, 0]);
    // Whole steps: nothing in between two of them.
    expect(latchLevel(state, 2000 + 10)).toBe(latchLevel(state, 2000 + LATCH.fadeStepMs - 1));
    // Then it is idle, and holds nothing.
    expect(latchStep(state, { type: 'tick', t: 2000 + LATCH.fadeSteps * LATCH.fadeStepMs - 1 })).toBe(false);
    expect(latchStep(state, { type: 'tick', t: 2000 + LATCH.fadeSteps * LATCH.fadeStepMs + 0.01 })).toBe(true);
    expect(state).toMatchObject({ phase: 'idle', subject: null, from: 'none' });
  });

  it('a new wake word while the last is fading, or still being dealt with, is a new exchange', () => {
    const fading = after(wake(0, FILE), { type: 'cancel', t: 500 });
    expect(latchStep(fading, wake(520, OTHER))).toBe(true);
    expect(latchSubject(fading)).toBe(OTHER);
    expect(latchLevel(fading, 530)).toBe(1);
    const dealing = after(wake(0, FILE), { type: 'heard', t: 900, text: 'bring this' });
    expect(latchStep(dealing, wake(1500, OTHER))).toBe(true);
    expect(latchSubject(dealing)).toBe(OTHER);
    expect(dealing.phase).toBe('listening');
  });
});

describe('events that are not for this moment change nothing', () => {
  it('a sentence, a done or speech with nothing latched; a done before the sentence', () => {
    const idle = createLatch();
    for (const ev of [{ type: 'heard', t: 1, text: 'open it' }, { type: 'done', t: 2 }, { type: 'speech', t: 3 }, { type: 'tick', t: 4 }] as LatchEvent[]) {
      expect(latchStep(idle, ev), ev.type).toBe(false);
      expect(idle).toEqual(createLatch());
    }
    const listening = after(wake(0, FILE));
    expect(latchStep(listening, { type: 'done', t: 100 })).toBe(false);
    expect(latchSubject(listening)).toBe(FILE);
  });

  it('a typed sentence has no wake: nothing is latched, and "this" is the selection, which the binding reads for itself', () => {
    const state = after({ type: 'heard', t: 10, text: 'open it' });
    expect(latchSubject(state)).toBeNull();
  });
});

describe('what it needs from the voice pipeline already exists', () => {
  it('every event it is fed is one main already sends the JARVIS window', () => {
    // wake: voice:wake. heard: voice:heard. speech, done, and the microphone's other doors: turn:state.
    for (const event of ['voice:wake', 'voice:heard', 'turn:state']) expect(EVENTS as readonly string[]).toContain(event);
  });
});

describe('house rules', () => {
  it('the frame loop\'s tick allocates nothing', () => {
    const state = after(wake(0, FILE));
    const ev = { type: 'tick' as const, t: 0 };
    let t = 0;
    const body = (): void => { ev.t = (t += 1) % 7000; latchStep(state, ev); latchLevel(state, ev.t); };
    for (let i = 0; i < 60_000; i++) body();
    const moves: number[] = [];
    for (let batch = 0; batch < 7; batch++) {
      const before = getHeapStatistics().used_heap_size;
      for (let i = 0; i < 60_000; i++) body();
      moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
    }
    expect(moves.sort((a, b) => a - b)[3]!).toBeLessThan(64 * 1024);
    expect(latchSubject(state)).toBe(FILE);
  });
});
