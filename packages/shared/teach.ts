import type { ActionStep } from './actions.js';

/**
 * "JARVIS, I want to teach you X" (docs/11 § Teach by voice; docs/12 Part C): the voice bracket over
 * TRAIN ACTION. The rules here are pure: what is said at the start, how a recording is read back
 * aloud, the one question asked after it, and how a name is kept unique. The recorder itself is
 * services/action-recorder.ts, the bracket services/teach.ts, the phrases packages/shared/intent.ts.
 */

/** The question after the read-back. "yes" replays the action under the halt rules; "no" keeps it saved. */
export const REPLAY_QUESTION = 'Shall I do it back?';

/** At most this many steps are read aloud; the rest are counted. */
export const SPOKEN_STEPS = 4;

/** What is said when the lesson starts: the name, and how it ends. */
export function teachStartLine(name: string): string {
  return `Watching. Show me how to ${name}, then say "that's it".`;
}

/** The description written into the saved action: when, and the sentence that started it. */
export function teachDescription(sentence: string, at: Date): string {
  const day = at.toISOString().slice(0, 10);
  return `Taught by voice on ${day}: "${sentence.trim().slice(0, 200)}".`;
}

/** The steps a person would call an action: moves, wheel ticks and pauses do not count. */
export function countedSteps(steps: readonly ActionStep[]): ActionStep[] {
  return steps.filter((s) => s.kind === 'click' || s.kind === 'dblclick' || s.kind === 'rightclick' || s.kind === 'key' || s.kind === 'text');
}

/** One step in words fit to say: "click Save in OBS Studio", "press control S", "type hello". */
export function spokenStep(step: ActionStep): string | null {
  switch (step.kind) {
    case 'click':
    case 'dblclick':
    case 'rightclick': {
      const verb = step.kind === 'dblclick' ? 'double-click' : step.kind === 'rightclick' ? 'right-click' : 'click';
      const app = step.target.process.replace(/\.exe$/i, '').trim();
      const name = step.target.controlName.trim();
      const where = app ? ` in ${app}` : '';
      if (name) return `${verb} ${name.length > 32 ? name.slice(0, 31) + '…' : name}${where}`;
      const type = step.target.controlType.replace(/^ControlType\./, '').toLowerCase();
      return `${verb} ${type ? `a ${type}` : 'there'}${where}`;
    }
    case 'key': return `press ${step.keys.replace(/\+/g, ' ').replace(/\bctrl\b/gi, 'control').toLowerCase()}`;
    case 'text': return `type ${step.text.length > 32 ? step.text.slice(0, 31) + '…' : step.text}`;
    default: return null;
  }
}

/**
 * The read-back: "Saved as Morning Setup, five steps: click OBS Studio, press control S, type hello,
 * click Start Streaming, and one more." Then the question. Nothing recorded but movement is said so.
 */
export function teachSummary(name: string, steps: readonly ActionStep[]): string {
  const counted = countedSteps(steps);
  if (!counted.length) return 'I saw nothing but the mouse move, so there is nothing to keep.';
  const said = counted.slice(0, SPOKEN_STEPS).map(spokenStep).filter((s): s is string => s !== null);
  const rest = counted.length - said.length;
  const n = counted.length === 1 ? 'one step' : `${counted.length} steps`;
  const tail = rest > 0 ? `, and ${rest === 1 ? 'one more' : `${rest} more`}` : '';
  return `Saved as ${name}, ${n}: ${said.join(', ')}${tail}. ${REPLAY_QUESTION}`;
}

/** `name`, or `name 2`, `name 3` … when a saved action already has it (case does not count). Never deletes or replaces. */
export function uniqueActionName(name: string, taken: readonly string[]): string {
  const have = new Set(taken.map((t) => t.trim().toLowerCase()));
  if (!have.has(name.toLowerCase())) return name;
  for (let i = 2; i < 100; i++) {
    const candidate = `${name} ${i}`;
    if (!have.has(candidate.toLowerCase())) return candidate;
  }
  return `${name} ${Date.now()}`;
}
