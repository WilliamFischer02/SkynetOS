/**
 * THE LATCH (docs/14-WORKBENCH-IDEAS § 23): whatever the ray is on when the wake word is heard is
 * kept as "this" until the sentence has been dealt with. The hand can drop as soon as he has said
 * "Jarvis": the ray may wander, the subject does not.
 *
 * "Open it", "bring this", "go to its terminal", "what is this" then mean the latched thing
 * (workbench-sentences.ts reads `latchSubject`). With nothing under the ray at the wake word, "this"
 * is what is SELECTED (the keyboard's "this"); with neither, there is no subject and the sentence is
 * answered "I do not know which you mean". A latch never does anything by itself: a wake word set
 * off by the television latches a pin and nothing more.
 *
 * A state machine with the clock handed in (`t`, milliseconds on any one clock):
 *
 *   idle       nothing is latched
 *   listening  the wake word was heard: the subject is held while he speaks
 *   answering  his sentence arrived: the subject is held until it has been dealt with
 *   released   it is over; the mark fades, a brightness step a step, and then it is idle
 *
 * WHAT IT NEEDS FROM THE VOICE PIPELINE. Every event below already exists and already reaches the
 * JARVIS window (docs/11 § The shape of it, § One turn at a time); none is new:
 *
 *   wake    `voice:wake` (the wake phrase fired), or `turn:state` whose `mic` went from 'closed' to
 *           'open' for any other door the microphone has (`micKind` 'press', 'hotkey', 'followUp').
 *           The caller reads what the ray is on and what is selected AT THAT INSTANT and hands both in.
 *   speech  `turn:state` with `mic === 'speech'`: he is speaking. It restarts the listening clock, so a
 *           long sentence is not cut off by the timeout.
 *   heard   `voice:heard`: the sentence, transcribed (`text`), or '' when nobody spoke or it failed.
 *   done    `turn:state` with `phase` 'done', 'failed' or 'idle': the sentence has been dealt with.
 *   cancel  he said cancel ("stop", "cancel", "never mind": the grammar's `stop`, which the window
 *           already performs as Esc does), or pressed Esc.
 *   tick    once a frame, with the time: the timeouts and the fade.
 *
 * A second wake while LISTENING does not move the subject (his hand has dropped; where the ray
 * wandered to is not what he meant). A wake while ANSWERING or RELEASED is a new exchange and
 * latches anew.
 *
 * Pure and timerless. `latchStep` changes the state in place and allocates nothing: `tick` is in the
 * frame loop.
 */

export const LATCH = Object.freeze({
  /** No sentence this long after the wake word (or after he was last heard speaking): let go. docs/14-IDEAS: 8 s. */
  listenMs: 8000,
  /** A sentence that was heard and never reported dealt with: let go anyway. */
  answerMs: 30_000,
  /** However it goes, a latch is never older than this. */
  maxMs: 60_000,
  /** The mark's brightness steps (P6 down to nothing), and how long each lasts once released: a twelfth of a second. */
  fadeSteps: 5,
  fadeStepMs: 1000 / 12
});

/** The thing that is "this". Names and ids that already exist: nothing here is read from a disk. */
export interface LatchSubject {
  /** A place on the wall (a file, a folder, a card in orbit is its file), or an agent's orb. */
  kind: 'place' | 'agent';
  /** Normalised path, for a place; for an agent, the path it last touched, when that is known. */
  path?: string;
  /** Session id, for an agent's orb. */
  session?: string;
  /** Its name, as the readout shows it: written at the head of the caption before the sentence arrives. */
  name: string;
  /** Board nodes bound to it (`WorldEntry.nodes`). */
  nodes?: readonly string[];
}

export type LatchPhase = 'idle' | 'listening' | 'answering' | 'released';
export type LatchEnd = 'none' | 'done' | 'silence' | 'timeout' | 'cancel';
/** Where the subject came from: under the ray (it wears the brackets), or the selection (it already wears its rings). */
export type LatchFrom = 'ray' | 'selection' | 'none';

export interface LatchState {
  phase: LatchPhase;
  /** The subject, while listening and answering; kept through `released` only so the fading mark has a place. */
  subject: LatchSubject | null;
  from: LatchFrom;
  /** When the wake word was heard. */
  wokeAt: number;
  /** When the current phase's clock started: the wake, the last speech, the sentence, the release. */
  since: number;
  /** Why it was let go. */
  end: LatchEnd;
}

export const createLatch = (): LatchState => ({ phase: 'idle', subject: null, from: 'none', wokeAt: 0, since: 0, end: 'none' });

export type LatchEvent =
  | { type: 'wake'; t: number; under: LatchSubject | null; selected: LatchSubject | null }
  | { type: 'speech'; t: number }
  | { type: 'heard'; t: number; text: string }
  | { type: 'done'; t: number }
  | { type: 'cancel'; t: number }
  | { type: 'tick'; t: number };

function release(state: LatchState, t: number, end: LatchEnd): boolean {
  state.phase = 'released';
  state.since = t;
  state.end = end;
  return true;
}

/**
 * One event. Changes `state` in place; true when the phase or the subject changed (so a caller can
 * repaint the caption on a change and do nothing otherwise).
 */
export function latchStep(state: LatchState, ev: LatchEvent): boolean {
  const t = ev.t;
  switch (ev.type) {
    case 'wake': {
      // While he is still speaking to it, a second wake word does not move "this".
      if (state.phase === 'listening') return false;
      const subject = ev.under ?? ev.selected;
      state.phase = 'listening';
      state.subject = subject;
      state.from = ev.under ? 'ray' : ev.selected ? 'selection' : 'none';
      state.wokeAt = t;
      state.since = t;
      state.end = 'none';
      return true;
    }
    case 'speech':
      if (state.phase !== 'listening') return false;
      state.since = t;
      return false;
    case 'heard':
      if (state.phase !== 'listening') return false;
      // Nobody spoke, or it could not be transcribed: there is no sentence for "this" to be the subject of.
      if (!ev.text.trim()) return release(state, t, 'silence');
      state.phase = 'answering';
      state.since = t;
      return true;
    case 'done':
      if (state.phase !== 'answering') return false;
      return release(state, t, 'done');
    case 'cancel':
      if (state.phase !== 'listening' && state.phase !== 'answering') return false;
      return release(state, t, 'cancel');
    case 'tick': {
      if (state.phase === 'idle') return false;
      if (state.phase === 'released') {
        if (t - state.since < LATCH.fadeSteps * LATCH.fadeStepMs) return false;
        state.phase = 'idle';
        state.subject = null;
        state.from = 'none';
        return true;
      }
      const limit = state.phase === 'listening' ? LATCH.listenMs : LATCH.answerMs;
      if (t - state.since >= limit || t - state.wokeAt >= LATCH.maxMs) return release(state, t, 'timeout');
      return false;
    }
  }
}

/** What "this" is right now: the subject while he speaks and until his sentence is dealt with. Null at every other time. */
export function latchSubject(state: LatchState): LatchSubject | null {
  return state.phase === 'listening' || state.phase === 'answering' ? state.subject : null;
}

/** The latch holds a subject that came from under the ray: the brackets are drawn (held, or fading). */
export function latchMarked(state: LatchState): boolean {
  return state.phase !== 'idle' && state.from === 'ray' && state.subject !== null;
}

/**
 * The mark's brightness, 0..1 in whole steps: 1 while the subject is held; once released it loses a
 * step every twelfth of a second; 0 when there is no mark. Under reduced motion the stepping is
 * already a cut from step to step, so it is the same.
 */
export function latchLevel(state: LatchState, t: number): number {
  if (!latchMarked(state)) return 0;
  if (state.phase !== 'released') return 1;
  const gone = Math.floor((t - state.since) / LATCH.fadeStepMs) + 1;
  return gone >= LATCH.fadeSteps ? 0 : 1 - gone / LATCH.fadeSteps;
}

/**
 * The head of the caption while a subject is held: `[gesture-os.ts]`, written before the sentence
 * arrives so that a latch on the wrong thing is seen before anything happens. '' when there is none.
 */
export function latchCaption(state: LatchState): string {
  const subject = latchSubject(state);
  return subject ? `[${subject.name}]` : '';
}
