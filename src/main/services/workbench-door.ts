import type { HologramControl } from '@shared/hologram-control.js';
import { stripPreamble } from '@shared/intent.js';
import { AGENTS_VERSION, type AgentsReport } from '@shared/workbench-agents.js';
import type { DeedResult } from '@shared/workbench-deeds.js';
import { briefAddress, isAnswerOnly, parseWorkbenchSentence, type WorkbenchSaid } from '@shared/workbench-sentences.js';
import { workbenchAgents } from './workbench-agents.js';

/**
 * The door a deed comes through: `hologram:deed` in main (packages/shared/workbench-deeds.ts is the
 * closed list; services/workbench-deeds.ts carries one out). Four things are decided HERE, before
 * anything reaches `perform`, because they cannot be decided from what a window says:
 *
 *   1. THE GLOBE IS INSIDE. A deed is asked from inside the Workbench. With the globe outside
 *      (`hologramWorkbenchHasHands()` false: no layout, and no word from the page that it is inside)
 *      every deed is refused in words.
 *
 *   2. A BRIEF IS WHAT MAIN ITSELF READS OUT OF WHAT IT HEARD. `brief` types his words into an
 *      agent's terminal. The window says who asked, to whom and what; none of that is evidence. So
 *      main keeps its own record of what the voice pipeline HEARD (`noteHeardSentence`, called by
 *      services/turn.ts for a sentence of origin `voice` and for nothing else: a typed line, a
 *      learned phrase, a held line that was typed never get there), and READS IT ITSELF with the
 *      shared grammar (packages/shared/workbench-sentences.ts, which is pure). A brief goes through
 *      only when ALL hold, for a sentence heard within the last `BRIEF_HEARD_MS` (15 s):
 *
 *        - the sentence IS a brief: "tell <agent> <his words> send", by the grammar's own reading;
 *        - it NAMES its agent, and main finds exactly one session of that name AMONG THE SESSIONS IT
 *          STARTED ITSELF THAT RUN NOW (`running`: the session list and the board's own names,
 *          services/workbench-agents.ts). "Tell it ... send" names nobody: who "it" is would be the
 *          window's say-so, so it is refused in words (SAY ITS NAME);
 *        - the session the window pointed at IS that session and no other (`sessionRow`): a
 *          cross-check that can only REFUSE. Pointing at another, at none, or at an id more than one
 *          running session answers to, each is said;
 *        - the brief's text EQUALS the text main read after the name, exactly;
 *        - and those words are not nothing but an answer to a prompt ("yes", "allow").
 *
 *      What is then performed is MAIN'S reading (its session row, its text), not the window's. That
 *      sentence is SPENT: one sentence, one brief, so nothing can replay it, and it is spent whether
 *      or not the brief then goes in (a session that was waiting refuses it: he says it again when
 *      it is at rest).
 *
 *      Until 2026-11-30 the test was only that the brief's words stood somewhere in a heard sentence.
 *      A review showed what that let a faulty window do: heard "tell Stalker don't delete the release
 *      branch ... send", and `delete the release branch` was sent to another agent; a sentence that
 *      was no brief at all vouched for `yes`. Words are not intent, and they are not a target.
 *
 *      AND A HOOK IS NOT A TARGET EITHER (review 4, 2026-11-30). The name was then looked up in the
 *      agents REPORT, whose orbs went by the conversation id a hook's body had last named, and "who
 *      he named" and "who the window sent" were both turned into a row through that one id. One
 *      forged hook on ALPHA's own address naming BRAVO's conversation, and "tell Bravo ... send" was
 *      typed into ALPHA with an honest window. Now WHO A BRIEF GOES TO never passes through anything
 *      a hook said: the name he spoke leads to a row by what main launched and what the board calls
 *      it, and the id the window sent is only asked whether it agrees.
 *
 *   3. `by: 'key'` HAS NO WAY IN YET. A typed brief would need a typed path main can vouch for, as
 *      it vouches for a heard sentence. There is none, so it is refused in words, not guessed at.
 *      A hand or a click never sends one (`deedAllowed`, checked in `perform`).
 *
 *   4. WHAT WAS SAID TO THE WORKBENCH IS MAIN'S TO HAND OVER (`vouchWorkbenchControl`). A sentence for
 *      the Workbench rides `hologram:control` to the JARVIS window as `said`. No window's `said` is
 *      ever passed on: a control that carries one is either refused, or (from the one window that
 *      reads sentences, for the sentence main handed out for the turn now running, once) has it
 *      REPLACED by main's own reading of that sentence, with who asked taken from where main got it.
 *
 * Everything else about a deed (is it one, may `by` ask, is the path real and trusted, is the
 * session at rest) is `perform`'s, unchanged.
 *
 * No Electron import, and the only thing it can reach is `perform`: the tests run it with fakes.
 * (`initDeedDoor` asks the agents service who runs when the caller hands in no `running` of its
 * own: a question, and nothing that service can be made to do.)
 */

/** A brief's words must have been heard no longer ago than this. */
export const BRIEF_HEARD_MS = 15_000;
/** Heard sentences kept, at most: the newest. A sentence older than `BRIEF_HEARD_MS` is of no use and is dropped. */
const HEARD_KEEP = 8;
/** A sentence main handed out vouches for a Workbench `said` for this long: as long as a turn may run before its watchdog ends it. */
export const SAID_FRESH_MS = 60_000;

const no = (error: string): DeedResult => ({ ok: false, error });

export interface HeardSentence { text: string; at: number }

export interface HeardLedger {
  /** The voice pipeline heard this sentence at `at` (ms since epoch). */
  note(text: string, at: number): void;
  /** The sentences heard within `BRIEF_HEARD_MS` of `now` and not yet spent, NEWEST FIRST. */
  recent(now: number): readonly HeardSentence[];
  /** This sentence has vouched for a brief: it never does again. */
  spend(sentence: HeardSentence): void;
  /** How many sentences are held that could still vouch for a brief at `now`. */
  fresh(now: number): number;
}

export function createHeardLedger(): HeardLedger {
  let heard: HeardSentence[] = [];
  const prune = (now: number): void => {
    heard = heard.filter((h) => now - h.at <= BRIEF_HEARD_MS && h.at <= now + 1000).slice(-HEARD_KEEP);
  };
  return {
    note(text, at) {
      if (typeof text !== 'string' || !text.trim() || typeof at !== 'number' || !Number.isFinite(at)) return;
      heard.push({ text, at });
      if (heard.length > HEARD_KEEP) heard = heard.slice(-HEARD_KEEP);
    },
    recent(now) { prune(now); return [...heard].reverse(); },
    spend(sentence) { heard = heard.filter((h) => h !== sentence); },
    fresh(now) { prune(now); return heard.length; }
  };
}

/** Why a heard sentence does not vouch for the brief a window sent. The first of these that some sentence met is the one said. */
type Why = 'another-agent' | 'pointed-at-many' | 'pointed-at-none' | 'other-words' | 'unnamed' | 'two-of-a-name' | 'not-known' | 'no-such-name';

const REFUSALS: Record<Why, string> = {
  'another-agent': 'I HEARD THAT FOR ANOTHER AGENT — A BRIEF GOES TO THE AGENT YOU NAMED, AND TO NO OTHER. NOTHING SENT',
  'pointed-at-many': 'MORE THAN ONE RUNNING SESSION ANSWERS TO THE ONE THIS WINDOW POINTED AT — I DO NOT CHOOSE BETWEEN THEM. TYPE IT IN THE AGENT\'S OWN TERMINAL. NOTHING SENT',
  'pointed-at-none': 'THIS WINDOW POINTED AT A SESSION I AM NOT RUNNING — A BRIEF GOES TO THE AGENT YOU NAMED ONLY WHEN THE WINDOW AND I MEAN THE SAME ONE. SAY IT AGAIN. NOTHING SENT',
  'other-words': 'THOSE ARE NOT THE WORDS I HEARD AFTER ITS NAME — A BRIEF IS YOUR OWN SENTENCE, WHOLE, AS YOU SAID IT. SAY IT AGAIN. NOTHING SENT',
  'unnamed': 'SAY ITS NAME — "TELL <NAME>", YOUR WORDS, THEN "SEND". WHICH AGENT "IT" IS WOULD BE THIS WINDOW\'S WORD, AND A BRIEF IS NOT SENT ON THAT. NOTHING SENT',
  'two-of-a-name': 'TWO SESSIONS HAVE THAT NAME — I CANNOT TELL WHICH YOU MEANT. NOTHING SENT',
  'not-known': 'I COULD NOT READ WHICH SESSIONS ARE RUNNING JUST NOW, SO I CANNOT TELL WHO THAT IS FOR. SAY IT AGAIN. NOTHING SENT',
  'no-such-name': 'I HEARD A BRIEF FOR A NAME NO SESSION HAS NOW. NOTHING SENT'
};
const WHY_ORDER: readonly Why[] = ['another-agent', 'pointed-at-many', 'pointed-at-none', 'other-words', 'unnamed', 'two-of-a-name', 'not-known', 'no-such-name'];

/** A session SkynetOS started that runs now, and the name the board gives its agent (`WorkbenchAgents.running()`). */
export interface RunningName {
  /** SkynetOS's own session row id. */
  session: string;
  /** Absent: it has no name, and no spoken name can mean it. */
  name?: string;
}

/** More than one running session answers to an id (`WorkbenchAgents.rowOf`). */
export interface ManyRows { many: number }

export interface DeedDoorDeps {
  /** Is the JARVIS window's globe inside (`hologramWorkbenchHasHands()`)? May throw: not knowing is "no". */
  inside(): boolean;
  /** services/workbench-deeds.ts `perform`. */
  perform(deed: unknown, by: unknown): Promise<DeedResult>;
  heard: HeardLedger;
  /**
   * WHO RUNS NOW, AND WHAT EACH IS CALLED, as main itself holds it (`WorkbenchAgents.running()`: the
   * session list and the board's names; no hook and no transcript has a say in it). The NAME he
   * spoke is resolved against this and nothing else, and the row it gives is where a brief goes.
   * Null, or absent: the sessions are not known, and no brief goes through.
   */
  running?(): readonly RunningName[] | null;
  /**
   * THE CROSS-CHECK, and only that: the session ROW the id a window sent names (an orb's id, a row
   * id, or a conversation id), as `WorkbenchAgents.rowOf(id)` answers. A row; `{ many }` when more
   * than one running session answers to it; null for none. It can refuse a brief and can never
   * choose where one goes. Absent: no brief goes through.
   */
  sessionRow?(id: string): string | ManyRows | null;
  /** ms since epoch: the clock the heard sentences were noted on. */
  now(): number;
  log(line: string): void;
}

export type DeedDoor = (deed: unknown, by: unknown) => Promise<DeedResult>;

export function createDeedDoor(deps: DeedDoorDeps): DeedDoor {
  /**
   * Main's own list of who runs, in the shape the shared grammar reads names from: one entry a
   * session, ITS ROW ID as the id, the board's name as the label. Null when it is not known.
   */
  const names = (now: number): AgentsReport | null => {
    let running: readonly RunningName[] | null = null;
    try { running = deps.running ? deps.running() : null; } catch { running = null; }
    if (!running) return null;
    const orbs: AgentsReport['orbs'] = [];
    for (const r of running) {
      if (!r || typeof r.session !== 'string' || !r.session || typeof r.name !== 'string' || !r.name) continue;
      orbs.push({ id: r.session, label: r.name, hallmark: 0, state: 'unknown', source: 'transcript' });
    }
    return { v: AGENTS_VERSION, at: now, orbs, hooks: 'off' };
  };

  /** The brief main itself reads out of what it heard, if a fresh sentence vouches for what the window sent. */
  const vouched = (session: string, text: string): { ok: true; session: string; text: string } | { ok: false; error: string } => {
    const now = deps.now();
    const roster = names(now);
    /** What the window pointed at, asked once: a row, more than one, or none. It only ever refuses. */
    let pointed: string | ManyRows | null | undefined;
    const pointedAt = (): string | ManyRows | null => {
      if (pointed === undefined) {
        try { pointed = deps.sessionRow ? deps.sessionRow(session) : null; } catch { pointed = null; }
      }
      return pointed;
    };
    const met = new Set<Why>();
    let briefs = 0;
    for (const sentence of deps.heard.recent(now)) {
      const parsed = parseWorkbenchSentence(stripPreamble(sentence.text), sentence.text);
      // Not a brief at all: whatever words it holds, it vouches for nothing.
      if (!parsed || parsed.ask.ask !== 'brief') continue;
      briefs++;
      const address = briefAddress(parsed.ask.said, roster);
      if (address.to === 'this') { met.add('unnamed'); continue; }
      // Nobody of that name runs; or who runs is not known at all, and that is what is said.
      if (address.to === 'nobody') { met.add(roster ? 'no-such-name' : 'not-known'); continue; }
      if (address.orbs.length !== 1) { met.add('two-of-a-name'); continue; }
      if (address.text !== text) { met.add('other-words'); continue; }
      // WHO HE NAMED: the row main itself holds for the one running session of that name. Nothing a hook or a window said is in it.
      const named = address.orbs[0]!.id;
      const asked = pointedAt();
      if (asked !== null && typeof asked === 'object') { met.add('pointed-at-many'); continue; }
      if (asked === null || asked === '') { met.add('pointed-at-none'); continue; }
      if (asked !== named) { met.add('another-agent'); continue; }
      // Words that are nothing but an answer to a prompt: a sentence never answers one, whatever the session's state.
      if (isAnswerOnly(address.text)) return { ok: false, error: 'THAT READS AS AN ANSWER TO A PROMPT — A SENTENCE NEVER ANSWERS ONE. ANSWER IT AT ITS TERMINAL. NOTHING SENT' };
      deps.heard.spend(sentence);
      // MAIN'S reading goes on: the row it holds, the words it read.
      return { ok: true, session: named, text: address.text };
    }
    const why = WHY_ORDER.find((w) => met.has(w));
    if (why) return { ok: false, error: REFUSALS[why] };
    return { ok: false, error: briefs
      ? 'I HEARD NO BRIEF THAT IS THIS ONE IN THE LAST 15 SECONDS. NOTHING SENT'
      : 'I DID NOT HEAR A BRIEF IN THE LAST 15 SECONDS — "TELL <NAME>", YOUR WORDS, THEN "SEND", ONCE. NOTHING SENT' };
  };

  return async (deed, by) => {
    let inside = false;
    try { inside = deps.inside() === true; } catch { inside = false; }
    if (!inside) return no('THE GLOBE IS NOT INSIDE — A DEED IS ASKED FROM INSIDE THE WORKBENCH. NOTHING DONE');

    const name = deed && typeof deed === 'object' && !Array.isArray(deed) ? (deed as Record<string, unknown>)['deed'] : undefined;
    if (name === 'brief') {
      if (by === 'key') return no('A TYPED BRIEF HAS NO WAY IN FROM HERE YET — SAY IT, OR TYPE IT IN THE AGENT\'S OWN TERMINAL. NOTHING SENT');
      if (by === 'voice') {
        const text = (deed as Record<string, unknown>)['text'];
        const session = (deed as Record<string, unknown>)['session'];
        if (typeof text !== 'string' || !text.trim()) return no('A BRIEF WITH NO WORDS — NOTHING SENT');
        if (typeof session !== 'string' || !session) return no('A BRIEF FOR NOBODY — NOTHING SENT');
        const mine = vouched(session, text);
        if (!mine.ok) {
          deps.log('a brief was refused: it is not what main itself reads out of a sentence heard in the last 15 seconds');
          return no(mine.error);
        }
        // What is carried out is main's own reading of the sentence, not the object the window sent.
        deed = { deed: 'brief', session: mine.session, text: mine.text };
      }
      // A hand, a click, or nobody: `perform` refuses it in its own words, and no sentence is spent on it.
    }
    try {
      return await deps.perform(deed, by);
    } catch (err) {
      deps.log(`a deed could not be carried out: ${(err as Error)?.message ?? String(err)}`);
      return no('THAT COULD NOT BE DONE — NOTHING WAS CHANGED');
    }
  };
}

/* ────────────────────────── what was said to the Workbench: main's to hand over ────────────────────────── */

/** The sentence main handed out as the start of a turn: the only thing a Workbench `said` is ever made from. */
export interface SentenceOut {
  text: string;
  /** Where main got it: its own voice pipeline, or a line he typed (`voice:typed`). */
  origin: 'voice' | 'typed';
  /** Main's own word on where the globe was as the sentence started its turn (`hologramWorkbenchHasHands()`). */
  inside: boolean;
  turnId?: number;
}

/** Who is asking for a control to be performed: the one window that reads sentences; main itself; anybody else with the bridge. */
export type ControlFrom = 'board' | 'main' | 'other';

export type VouchedControl = { ok: true; control: HologramControl } | { ok: false; error: string };

export interface SaidLedger {
  /** Main handed this sentence out as the start of a turn, at `at`. It replaces the one before. */
  note(sentence: SentenceOut, at: number): void;
  /**
   * A control on its way to the JARVIS window. One that is not a Workbench sentence passes as it is.
   * One that carries a `said`: see `vouchWorkbenchControl`.
   */
  vouch(control: unknown, from: ControlFrom, now: number): VouchedControl;
}

const NOT_FROM_A_WINDOW = 'WHAT WAS SAID TO THE WORKBENCH IS HANDED OVER BY MAIN, FROM WHAT IT HEARD ITSELF — NEVER ON A WINDOW\'S WORD. NOTHING DONE';

export function createSaidLedger(): SaidLedger {
  let out: (SentenceOut & { at: number; used: boolean }) | null = null;
  return {
    note(sentence, at) {
      if (!sentence || typeof sentence.text !== 'string' || !sentence.text.trim() || typeof at !== 'number' || !Number.isFinite(at)) { out = null; return; }
      out = { text: sentence.text, origin: sentence.origin === 'voice' ? 'voice' : 'typed', inside: sentence.inside === true, at, used: false, ...(typeof sentence.turnId === 'number' ? { turnId: sentence.turnId } : {}) };
    },
    vouch(control, from, now) {
      if (!control || typeof control !== 'object' || Array.isArray(control)) return { ok: false, error: 'THAT IS NOT A CONTROL — NOTHING DONE' };
      const c = control as Record<string, unknown>;
      if (c['op'] !== 'workbench') return { ok: true, control: control as HologramControl };
      // Going inside, or coming out: only what the op itself says, rebuilt. Nothing else a window put on it rides along.
      if (!Object.prototype.hasOwnProperty.call(c, 'said') || c['said'] === undefined) return { ok: true, control: { op: 'workbench', on: c['on'] === true } };
      // A `said`. The window's own is DROPPED here, whoever sent it; what may go on is main's reading of main's sentence.
      if (from === 'other') return { ok: false, error: NOT_FROM_A_WINDOW };
      const mine = out;
      if (!mine || mine.used || !mine.inside || now < mine.at || now - mine.at > SAID_FRESH_MS) return { ok: false, error: NOT_FROM_A_WINDOW };
      const parsed = parseWorkbenchSentence(stripPreamble(mine.text), mine.text);
      if (!parsed) return { ok: false, error: NOT_FROM_A_WINDOW };
      // One sentence, one asking: it is spent now, whatever becomes of what was asked.
      mine.used = true;
      const said: WorkbenchSaid = { ask: parsed.ask, by: mine.origin === 'voice' ? 'voice' : 'key' };
      return { ok: true, control: { op: 'workbench', on: true, said } };
    }
  };
}

/* What turn.ts, index.ts, ipc.ts and voice-only.ts call. One of each ledger and one door for the app. */

const ledger = createHeardLedger();
const saidLedger = createSaidLedger();
let door: DeedDoor | null = null;

/**
 * THE ONE PLACE A HEARD SENTENCE IS RECORDED. services/turn.ts calls this from `sentence()` for a
 * sentence whose origin is `voice` (the capture window's own transcript, through services/voice.ts),
 * and for no other. Nothing a window, an agent or a phone can call ends here.
 */
export function noteHeardSentence(text: string, at: number = Date.now()): void {
  ledger.note(text, at);
}

/**
 * THE ONE PLACE A SENTENCE HANDED OUT IS RECORDED: index.ts, as the turn engine hands a sentence to
 * the windows (`setTurnHandlers` `onSentence`), with where main got it and where the globe was.
 */
export function noteSentenceOut(sentence: SentenceOut, at: number = Date.now()): void {
  saidLedger.note(sentence, at);
}

/**
 * A `hologram:control` on its way to the JARVIS window (ipc.ts, for every window's call; voice-only.ts
 * for main's own). No window's `said` survives this: it is refused, or replaced by main's own reading
 * of the sentence main handed out for this turn, once.
 */
export function vouchWorkbenchControl(control: unknown, from: ControlFrom, now: number = Date.now()): VouchedControl {
  return saidLedger.vouch(control, from, now);
}

/** What `initDeedDoor` is handed. */
export type DeedDoorWiring = Omit<DeedDoorDeps, 'heard' | 'now'> & {
  now?: () => number;
  /**
   * NOT READ (review 4, 2026-11-30). It was the agents report, and a spoken name was looked up in
   * it; the report's ids are what a hook can move. Accepted so a caller that still passes it
   * compiles; the name is resolved against `running` and nothing else.
   */
  roster?: unknown;
};

/**
 * index.ts, once the deeds exist. `heard` and `now` are this module's own. `running` and
 * `sessionRow`, when the caller hands in none, are asked of the agents service itself
 * (services/workbench-agents.ts `running()`, `rowOf()`): before that service exists, nothing is
 * known and no brief goes through.
 */
export function initDeedDoor(deps: DeedDoorWiring): DeedDoor {
  const { roster: _unread, now, ...rest } = deps;
  void _unread;
  door = createDeedDoor({
    ...rest,
    running: rest.running ?? (() => workbenchAgents()?.running() ?? null),
    sessionRow: rest.sessionRow ?? ((id) => workbenchAgents()?.rowOf(id) ?? null),
    heard: ledger,
    now: now ?? (() => Date.now())
  });
  return door;
}

/** `hologram:deed`. Before the door exists, nothing is done, and it is said. */
export function workbenchDeed(deed: unknown, by: unknown): Promise<DeedResult> {
  return door ? door(deed, by) : Promise.resolve(no('THE WORKBENCH IS NOT READY — NOTHING DONE'));
}
