/**
 * Is a session AT REST: may words be typed into it and Enter pressed?
 *
 * ONE RULE, `atRest`, and everything that types a line into a session asks it. There used to be
 * three (review 3, 2026-11-30): this one for a spoken "tell" and the Workbench's brief; a looser
 * `takesTask` for a group post and a task from the console, which refused only a session whose hooks
 * said NEEDS YOU; and a third written out inline wherever the console queued a message. The loose
 * one is how a group post answered a permission prompt: one subagent's tool returning had put the
 * session back to WORKING while another's prompt was still on the screen.
 *
 * WHY (docs/07 § The console; docs/13 S6: nothing but William, deliberately, ever answers an agent's
 * prompt). The console types a line and presses Enter a moment later (agent-pty.ts `sendToAgent`).
 * Into a session that sits at a permission prompt, that Enter accepts the highlighted answer.
 *
 * THE WITNESSES, and what each may do.
 *   phase    the console's own phase for the session, from its hooks and the screen.
 *   orb      the Workbench's agents report on the same session, from its hook endpoint.
 *   screen   what the session's terminal is SHOWING, read by main out of the pseudo-console it holds
 *            (packages/shared/agent-screen.ts): whether it asks, whether a turn is running, and what
 *            its PROMPT BOX holds.
 *   background  how many things the last `Stop` hook said were still running behind the turn.
 * A hook can be forged by any process of William's, so everything that comes from hooks may REFUSE
 * and is never what PERMITS. Review 4 (2026-11-30) found that this sentence was not yet true: a
 * caller that passed only the two hook witnesses (`atRest(phase, orb)`) and then called `sendToAgent`
 * was refused there only for the reasons that stop every line, so one forged `Stop` over a turn in
 * flight ("done") had the Workbench's brief typed into that turn. It is true now because the typing
 * function asks THIS rule, whole, with the screen, for every line from outside the terminal
 * (`sendToAgent` is "from outside" unless its one named caller says otherwise). A caller that cannot
 * see the screen may still ask with the first two, to refuse early and in its own words; that
 * answer permits nothing.
 *
 * DEFAULT DENY (review 4). With the screen in hand a session is at rest only if the screen was read,
 * shows no question, shows no turn running, AND its prompt box was positively SEEN and is EMPTY.
 * "Nothing looks wrong" is not enough: a dialog nobody recognises has no prompt box under it.
 *
 *   waiting     it has asked something, by ANY witness: the phase is `needs-input`, the orb says
 *               `waiting`, or the screen shows a question.
 *   unknown     nothing could say what it is doing, or its screen could not be read. A fact that
 *               was not read is not treated as fine.
 *   starting    its first screen is still drawing: the prompt box has not been seen.
 *   ended       its process has gone.
 *   no-box      the screen was read, shows no question, and the prompt box is not on it.
 *   draft       the prompt box already holds something: his half-typed line, shell mode (`!`),
 *               memory mode (`#`), or words typed earlier and not sent. Enter would send THAT too;
 *               in shell mode it would run the box as a command. SkynetOS never clears a box itself.
 *   failed      its last turn ended in an error: he looks at it first.
 *   mid-turn    it is working (or looks stuck), or its screen offers to interrupt.
 *   background  its turn ended, and its hooks say a subagent or a background task is still running:
 *               one of them can ask something at any moment.
 *
 * Only `idle` and `done` are at rest. WHAT A CALLER DOES WITH "NO" is its own: a sentence is refused
 * and said (a "tell" that goes in minutes later, with nobody watching, is not the sentence he
 * said); a group post, a task, an agent's message and an answer to a request are HELD by the
 * console and typed when the session is next at rest (src/main/services/agent-queue.ts); and his
 * own line from the console's prompt box goes in mid-turn as a key at the terminal does, but never
 * into `waiting`, `unknown`, `starting`, `ended`, `no-box` or `draft` (`refusesEveryLine`).
 *
 * Pure: the caller reads the witnesses and hands them in.
 */
import type { AgentPhase } from './agent-state.js';
import type { ScreenBox, ScreenState } from './agent-screen.js';
import type { AgentState } from './workbench-agents.js';

export type NotAtRest = 'waiting' | 'unknown' | 'starting' | 'ended' | 'failed' | 'mid-turn' | 'background' | 'draft' | 'no-box';

export type RestVerdict = { rest: true } | { rest: false; why: NotAtRest };

/** What main read off the session's terminal: `readAgentScreen`'s answer, as much of it as the rule needs. */
export interface ScreenWitness {
  state: ScreenState;
  busy: boolean;
  /** The prompt box as it was read. Anything but `empty` is a no: a witness that does not say is one that did not see it. */
  box: ScreenBox;
}

/**
 * `phase`: the console's phase for an embedded session NOW (`agentStatus(id)?.phase`), null when it
 * could not be read. `orb`: the Workbench's agents report on the same session, null when there is
 * none. `screen`: what its terminal shows NOW; left out ONLY by a caller that cannot see it, whose
 * answer then permits nothing (the header). `background`: what the last `Stop` said is still running.
 */
export function atRest(phase: AgentPhase | null, orb: AgentState | null, screen?: ScreenWitness | null, background = 0): RestVerdict {
  if (phase === 'needs-input' || orb === 'waiting' || screen?.state === 'asking') return { rest: false, why: 'waiting' };
  if (phase === null) return { rest: false, why: 'unknown' };
  if (phase === 'ended') return { rest: false, why: 'ended' };
  if (phase === 'starting') return { rest: false, why: 'starting' };
  if (screen !== undefined) {
    // Handed a screen that could not be read (or told there is none): it cannot be told, which is no.
    if (screen === null || screen.state !== 'clear') return { rest: false, why: 'unknown' };
    // The box has to have been SEEN, and to be EMPTY. A witness with no word on the box did not see it.
    if (screen.box === 'draft' || screen.box === 'own') return { rest: false, why: 'draft' };
    if (screen.box !== 'empty') return { rest: false, why: 'no-box' };
  }
  if (phase === 'error') return { rest: false, why: 'failed' };
  if (phase !== 'idle' && phase !== 'done') return { rest: false, why: 'mid-turn' };
  if (screen?.busy) return { rest: false, why: 'mid-turn' };
  if (background > 0) return { rest: false, why: 'background' };
  return { rest: true };
}

/**
 * Of the reasons a session is not at rest, the ones that stop EVERY typed line, his own from the
 * console's prompt box included: it would land on a question, on something already in the box, or
 * nobody can say where it would land. The others (`mid-turn`, `failed`, `background`) stop only
 * what is sent from outside its terminal.
 */
export function refusesEveryLine(why: NotAtRest): boolean {
  return why === 'waiting' || why === 'unknown' || why === 'starting' || why === 'ended' || why === 'draft' || why === 'no-box';
}

/** What a task handed to a RUNNING session answers with (session-manager.ts): typed now, or kept for it. */
export const SENT_NOTE = 'SENT TO THE RUNNING SESSION';
export const HELD_NOTE = 'HELD FOR THE RUNNING SESSION — IT IS MID-TURN, AND GETS THIS WHEN IT IS NEXT AT REST';

/** The note for a task that was HELD, saying what it is held for. Every one begins as `HELD_NOTE` does. */
export function heldNote(why: NotAtRest): string {
  switch (why) {
    case 'mid-turn': return HELD_NOTE;
    case 'starting': return 'HELD FOR THE RUNNING SESSION — IT IS STILL STARTING, AND GETS THIS WHEN IT IS AT REST';
    case 'background': return 'HELD FOR THE RUNNING SESSION — IT STILL HAS A SUBAGENT OR A BACKGROUND TASK RUNNING, AND GETS THIS WHEN THAT IS OVER AND IT IS AT REST';
    case 'draft': return 'HELD FOR THE RUNNING SESSION — ITS PROMPT BOX IS NOT EMPTY, AND IT GETS THIS WHEN THE BOX IS EMPTY AND IT IS AT REST';
    default: return 'HELD FOR THE RUNNING SESSION — IT GETS THIS WHEN IT IS NEXT AT REST';
  }
}

export function isHeldNote(note: unknown): boolean {
  return typeof note === 'string' && note.startsWith('HELD FOR THE RUNNING SESSION');
}

/**
 * What a task or a group post is HELD for; for any other reason it is refused in words. `draft`
 * since review 4: a line from outside that finds something in the prompt box waits for the box.
 */
export const TASK_HOLD: readonly NotAtRest[] = ['mid-turn', 'starting', 'background', 'draft'];

/**
 * Why a line was not typed, for the console and the group thread. Every one says WHICH condition
 * failed and that nothing was typed; the caller adds what it did instead, if anything.
 */
export function restRefusal(why: NotAtRest): string {
  switch (why) {
    case 'waiting': return 'IT IS WAITING FOR AN ANSWER — ANSWER IN ITS TERMINAL FIRST. NOTHING WAS SENT';
    case 'unknown': return 'I CANNOT TELL WHAT IT IS DOING — ITS SCREEN COULD NOT BE READ. LOOK AT ITS TERMINAL. NOTHING WAS SENT';
    case 'starting': return 'STILL STARTING — TRY AGAIN IN A MOMENT. NOTHING WAS SENT';
    case 'ended': return 'THAT SESSION IS NOT RUNNING. NOTHING WAS SENT';
    case 'failed': return 'ITS LAST TURN FAILED — LOOK AT ITS TERMINAL FIRST. NOTHING WAS SENT';
    case 'mid-turn': return 'IT IS IN THE MIDDLE OF A TURN. NOTHING WAS SENT';
    case 'background': return 'ITS HOOKS SAY A SUBAGENT OR A BACKGROUND TASK IS STILL RUNNING, AND ONE CAN ASK SOMETHING AT ANY MOMENT. NOTHING WAS SENT';
    case 'draft': return 'ITS PROMPT BOX IS NOT EMPTY: SEND OR CLEAR WHAT IS THERE, IN ITS TERMINAL. NOTHING WAS SENT';
    case 'no-box': return 'ITS PROMPT BOX WAS NOT SEEN ON ITS SCREEN, SO I CANNOT TELL WHERE WORDS WOULD LAND: LOOK AT ITS TERMINAL. NOTHING WAS SENT';
  }
}

/** A wait only a hook raised, the screen showing no question: the refusal says exactly that (agent-state.ts `HOOK_ONLY_WAIT`). */
export const HOOK_ONLY_REFUSAL = 'A HOOK SAYS IT IS ASKING; ITS SCREEN SHOWS NO QUESTION: LOOK AT ITS TERMINAL, AND PRESS ENTER THERE IF NOTHING IS ASKED. NOTHING WAS SENT';

/**
 * Why a spoken "tell <agent> ..." was not typed, as a sentence he can read and JARVIS can say.
 * `name` is the agent as it is spoken ("Stalker").
 */
export function tellRefusal(name: string, why: NotAtRest): string {
  switch (why) {
    case 'waiting': return `${name} is waiting for an answer: go to its terminal. I have not sent it.`;
    case 'unknown': return `I cannot tell what ${name} is doing, so I have not sent it. Go to its terminal.`;
    case 'starting': return `${name} is still starting. Say it again in a moment.`;
    case 'ended': return `${name} has just closed. I have not sent it.`;
    case 'failed': return `${name}'s last turn failed: look at its terminal first. I have not sent it.`;
    case 'mid-turn': return `${name} is in the middle of a turn. Say it again when it is done: I have not sent it.`;
    case 'background': return `${name} still has something running in the background. Say it again when that is done: I have not sent it.`;
    case 'draft': return `${name} has something in its prompt box already: send or clear it in its terminal. I have not sent it.`;
    case 'no-box': return `I cannot see where words would land in ${name}'s terminal, so I have not sent it. Go to its terminal.`;
  }
}
