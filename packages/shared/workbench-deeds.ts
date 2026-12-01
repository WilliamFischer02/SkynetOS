/**
 * Deeds: everything a selection in the Workbench can be asked to DO. A closed list.
 *
 * William (2026-11-30): hand plus voice has the full range: focus a terminal, open an editor, start
 * a service, a spoken "send". And what does not move: docs/07's gate. So the list below holds what
 * views, reaches and speaks, and NOTHING that destroys, discards or grants authority. Stopping a
 * session, deleting, discarding, approving: those stay where they are, in the console and the
 * board, behind their own confirmations. A deed that is not on this list does not exist: the ring
 * (workbench-ring.ts), a sentence (workbench-nav.ts) and a key all produce one of these, and main
 * performs one of these or refuses in words.
 *
 * THIS FILE IS THE CONTRACT: types, the rule table and nothing else.
 */

export type WorkbenchDeed =
  /* view: changes only what this window shows. */
  | { deed: 'lens'; on: boolean }
  /** Turn the globe so this place faces him. */
  | { deed: 'bring'; path: string }
  /** Go to, or save, one of eight remembered views. */
  | { deed: 'station'; n: number; save?: boolean }
  /** The thread: the line back through where he has been. */
  | { deed: 'thread'; on: boolean }
  | { deed: 'back' }
  /** Show one session's files only; null shows all. */
  | { deed: 'filter-session'; id: string | null }
  | { deed: 'since'; on: boolean }
  /* reach: opens or brings forward something real. Destroys nothing. */
  /** Bring that agent's tab in the console to the front. */
  | { deed: 'go-to-terminal'; session: string }
  | { deed: 'open-in-editor'; path: string }
  /** Show it in Explorer. */
  | { deed: 'reveal'; path: string }
  /** The board, centred on that node. */
  | { deed: 'open-node'; node: string }
  | { deed: 'start-service'; node: string }
  /* speak: hand an agent words. A voice or a keyboard only; never a hand. */
  | { deed: 'brief'; session: string; text: string };

export type DeedName = WorkbenchDeed['deed'];
export type DeedClass = 'view' | 'reach' | 'speak';
export type DeedBy = 'hand' | 'mouse' | 'key' | 'voice';

export interface DeedRule {
  class: DeedClass;
  /** Who may ask for it. A hand is never in the list of a deed that hands words to an agent. */
  by: readonly DeedBy[];
  /** One line: why this is not destruction, discard or a grant. */
  why: string;
}

const ANY: readonly DeedBy[] = ['hand', 'mouse', 'key', 'voice'];

/**
 * The rule for every deed. Total by construction: a deed added to the union and not here is a
 * type error.
 *
 * `brief` is the one with teeth. It types words into an agent's terminal, so:
 *   - never by a hand (a stray tap must not be able to send anything to an agent);
 *   - REFUSED when that session is waiting (`AgentOrb.state === 'waiting'`): words typed into a
 *     waiting session can land in its permission prompt, and a sentence never answers one (S6);
 *   - the words are his, as he said or typed them: nothing composes a brief for him.
 */
export const DEED_RULES: { readonly [K in DeedName]: DeedRule } = {
  'lens': { class: 'view', by: ANY, why: 'draws more about what is under the ray' },
  'bring': { class: 'view', by: ANY, why: 'turns the globe' },
  'station': { class: 'view', by: ANY, why: 'a remembered view of this window' },
  'thread': { class: 'view', by: ANY, why: 'draws where he has been' },
  'back': { class: 'view', by: ANY, why: 'the view before this one' },
  'filter-session': { class: 'view', by: ANY, why: 'hides files from sight; nothing is touched' },
  'since': { class: 'view', by: ANY, why: 'shows or hides what changed' },
  'go-to-terminal': { class: 'reach', by: ANY, why: 'brings a window forward; types nothing into it' },
  'open-in-editor': { class: 'reach', by: ANY, why: 'opens a file he could open himself' },
  'reveal': { class: 'reach', by: ANY, why: 'opens a folder in Explorer' },
  'open-node': { class: 'reach', by: ANY, why: 'shows the board' },
  'start-service': { class: 'reach', by: ANY, why: 'starting is not destroying; stopping is not a deed' },
  'brief': { class: 'speak', by: ['voice', 'key'], why: 'his own words to an agent; never from a hand, never into a wait' }
};

/** What main says back. A refusal is words he can read, never a silent no. */
export type DeedResult = { ok: true; said?: string } | { ok: false; error: string };

/** May `by` ask for this deed at all? The first check, before anything is looked up. */
export function deedAllowed(deed: DeedName, by: DeedBy): boolean {
  return DEED_RULES[deed].by.includes(by);
}
