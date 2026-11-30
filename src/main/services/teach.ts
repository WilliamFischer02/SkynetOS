import type { HologramControl } from '@shared/hologram-control.js';
import { safeActionName } from '@shared/actions.js';
import { REPLAY_QUESTION, teachDescription, teachStartLine, teachSummary, uniqueActionName } from '@shared/teach.js';
import { listSavedActions, recordStatus, saveAction, startRecording, stopRecording } from './action-recorder.js';
import { askToReplay, learnAction } from './phrasebook.js';
import { currentTurnId } from './turn.js';
import { markTurn } from './turn-timing.js';

/**
 * Teach by voice (docs/11 § Teach by voice; rules docs/07 § JARVIS Voice "a recording"): the bracket
 * over TRAIN ACTION that William asked for on 2026-11-11 ("JARVIS, I want to teach you X").
 *
 *   "teach you to set up the stream"  → the recorder's light goes on under that name; JARVIS says
 *                                        how the lesson ends.
 *   (he does it)                       → the same helper, the same pause over sign-in windows, the
 *                                        same file under userData/desktop/recordings/.
 *   "that's it" / "I'm done"           → the light goes off; the recording is SAVED at once under
 *                                        the name (a taken name gets " 2": nothing is replaced,
 *                                        nothing deleted); the steps are read back; "Shall I do it
 *                                        back?" is asked, and the answer is the next turn's
 *                                        (services/phrasebook.ts holds the question exactly as it
 *                                        holds "which bookmark?"); "yes" replays it under the halt
 *                                        rules, "no" keeps it saved and does nothing.
 *
 * The name and the sentence that started the lesson become phrasebook pairs pointing at the action,
 * so "do the stream setup" and "set up the stream" both find it. The window's own TRAIN ACTION
 * button is untouched: a `train-action` control without a name still goes to the window.
 *
 * Nothing here opens a microphone, uploads anything, or deletes anything.
 */

interface Lesson { name: string; sentence: string; startedAt: number }
let lesson: Lesson | null = null;

export function lessonOn(): boolean { return lesson !== null; }

/**
 * A `train-action` control, if it is the lesson's: `{ ok, said }` for the caller to speak, or null
 * when it is the window's button (no name, no lesson on).
 */
export async function teachControl(control: HologramControl, sentence = ''): Promise<{ ok: boolean; said: string; error?: string } | null> {
  if (control.op !== 'train-action') return null;
  if (control.on) {
    const name = safeActionName(control.name ?? '');
    if (!name) return null;
    return start(name, sentence);
  }
  if (!lesson) {
    // "that's it" with no lesson on and nothing recording: say so, rather than hand the window a
    // stop it would refuse with ALREADY STOPPED.
    if (!recordStatus().recording) return { ok: true, said: 'I am not recording anything.' };
    return null;
  }
  return stop();
}

async function start(name: string, sentence: string): Promise<{ ok: boolean; said: string; error?: string }> {
  if (lesson) return { ok: false, said: '', error: `I AM STILL LEARNING "${lesson.name.toUpperCase()}" — SAY "THAT'S IT" FIRST` };
  if (recordStatus().recording) return { ok: false, said: '', error: 'TRAIN ACTION IS ALREADY RECORDING — STOP IT FIRST' };
  const started = await startRecording();
  if (!started.ok) return { ok: false, said: '', error: started.error ?? 'THE RECORDER WOULD NOT START' };
  lesson = { name, sentence, startedAt: Date.now() };
  markTurn('intent', { path: 'teach' });
  console.log(`[teach] lesson started: "${name}"`);
  return { ok: true, said: teachStartLine(name) };
}

async function stop(): Promise<{ ok: boolean; said: string; error?: string }> {
  const current = lesson!;
  lesson = null;
  const stopped = await stopRecording();
  if (!stopped.ok || !stopped.recording) return { ok: false, said: '', error: stopped.error ?? 'NOTHING WAS RECORDED' };
  const recording = stopped.recording;
  const name = uniqueActionName(current.name, listSavedActions().map((a) => a.name));
  const saved = saveAction({ name, description: teachDescription(current.sentence || `teach you to ${current.name}`, new Date()), recording });
  if (!saved.ok || !saved.action) {
    // Nothing but mouse movement, or a write that failed: said plainly, nothing is kept.
    const why = saved.error ?? 'COULD NOT SAVE THE ACTION';
    console.log(`[teach] lesson "${current.name}" not saved: ${why}`);
    return { ok: true, said: /NOTHING WAS RECORDED BUT/.test(why) ? teachSummary(name, recording.steps) : `I could not keep that: ${why.toLowerCase()}.` };
  }
  const action = saved.action;
  // The name he gave and the sentence that started the lesson both find this action from now on.
  learnAction(current.name, action.id);
  if (current.sentence) learnAction(current.sentence, action.id);
  const said = teachSummary(name, recording.steps);
  console.log(`[teach] lesson saved: "${name}" (${action.summary.length} lines)`);
  // The question is the end of this turn's line; the very next turn may answer it ("yes" replays).
  askToReplay(currentTurnId(), current.sentence || current.name, { id: action.id, name }, REPLAY_QUESTION);
  return { ok: true, said };
}
