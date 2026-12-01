/**
 * The Workbench by voice: a sentence, with the latch, the map and the agents report, to ONE
 * `WorkbenchDeed` or to nothing (workbench-deeds.ts is the contract; docs/14-WORKBENCH-IDEAS § 1, § 23).
 *
 * Two halves, because the two things a sentence needs live in two windows:
 *
 *   SYNTAX   `parseWorkbenchSentence`: what was asked, with no knowledge of the map. It runs where
 *            every sentence is read (packages/shared/intent.ts, only while he is INSIDE the globe) and
 *            its result rides the existing `hologram:control` to the JARVIS window as a `WorkbenchSaid`.
 *   BINDING  `answerAsk`: what that means HERE, with what "this" is (workbench-latch.ts), the map's
 *            real places (workbench-nav.ts) and main's report of the sessions (workbench-agents.ts).
 *            It runs in the JARVIS window, which is where those three are.
 *
 * `sentenceToDeed` is both in one call, for anything that has it all at hand.
 *
 * WHAT A SENTENCE CAN ASK FOR is the deed list and nothing else: views (bring, back, a station, the
 * thread, the lens, since I left, one session's files), reaches (a terminal, the editor, Explorer,
 * the board's node, starting a service) and ONE thing that speaks: a brief, "tell <agent> ... send".
 *
 * WHAT NO SENTENCE CAN ASK FOR: stopping, killing, closing, deleting, discarding, approving, denying
 * or answering. There is no ask for any of them, so there is nothing to bind; the grammar does not
 * read them, and they fall through to whatever they meant before (the console, the board, a refusal).
 *
 * A BRIEF has teeth (workbench-deeds.ts `DEED_RULES.brief`), and this file keeps all three of them:
 *   - by a voice or a key only, never a hand (`deedAllowed`);
 *   - refused when that session is WAITING, or when its state has not been read: words typed into a
 *     waiting session can land in its permission prompt, and a sentence never answers one;
 *   - the words are his, exactly as heard, between the agent's name and the spoken "send". Nothing is
 *     composed, added or tidied. Words that are nothing but an answer ("yes", "allow", "2") are
 *     refused whatever the session's state, which the report can be seconds late about.
 * And two things about what IS one (review 4, F11; `notABrief`, `briefAddress`):
 *   - the spoken "send" is the send word only when it is not negated, and only when he did not take
 *     the sentence back on the way: "... do not send" and "... no wait ... send" are not briefs. They
 *     are read as `{ ask: 'nothing' }`, which binds to no deed and is answered in words;
 *   - the agent is the one he named, and never the likelier of two: where his words fit two agents'
 *     names, one whole name wins and the other is said aloud as not told, or nobody is told.
 *
 * Whole-utterance patterns over the normalised sentence (`stripPreamble`: lower case, punctuation
 * gone), like the rest of the grammar. Pure: no clock, no IPC, no model.
 */
import type { AgentOrb, AgentsReport } from './workbench-agents.js';
import { deedAllowed, type DeedBy, type WorkbenchDeed } from './workbench-deeds.js';
import type { LatchSubject } from './workbench-latch.js';
import { NAV, countWord, matchPlace, missedPlace, placeAt, stationWord, whichPlace, type NavIndex, type NavPlace } from './workbench-nav.js';
import { normalisePath } from './usage.js';

/* ────────────────────────── what was asked ────────────────────────── */

/** "it", "this", "that": the latched thing, else the selection. Or a name, to be found on the map. */
export type AskTarget = { the: 'this' } | { the: 'name'; words: string };

export type WorkbenchAsk =
  | { ask: 'bring'; target: AskTarget }
  | { ask: 'back' }
  | { ask: 'station'; n: number; save?: true }
  | { ask: 'thread'; on: boolean }
  | { ask: 'lens'; on: boolean }
  | { ask: 'since'; on: boolean }
  | { ask: 'terminal'; target: AskTarget }
  | { ask: 'editor'; target: AskTarget }
  | { ask: 'reveal'; target: AskTarget }
  | { ask: 'node'; target: AskTarget }
  | { ask: 'start'; target: AskTarget }
  /** One session's files only; `target` null is everyone's. */
  | { ask: 'only'; target: AskTarget | null }
  /**
   * "tell <agent> <his words> send". `said` is everything between "tell" and the final "send", AS
   * HEARD (his capitals, his punctuation), one entry a word: who, then what. Which words are the name
   * is the binding's to say, because only it knows the sessions.
   */
  | { ask: 'brief'; said: string[] }
  /**
   * A sentence that began as a brief and is NOT one (review 4, F11): its final "send" was negated
   * ("... do not send": `not-send`), or it took itself back on the way ("... no wait ...":
   * `taken-back`). It asks for nothing and binds to no deed, ever: it is answered with a refusal in
   * words. `words`: the words that made it so, as he said them. `said`: the words after "tell", used
   * only to name who was NOT told. It is its own member, not a flag on `brief`, so that everything
   * that asks "is this a brief?" (main's door among them) answers no without knowing it exists.
   */
  | { ask: 'nothing'; why: 'not-send' | 'taken-back'; words: string; said: string[] }
  /** "what is this": answered in words. Never a deed. */
  | { ask: 'what'; target: AskTarget };

export interface ParsedSentence {
  ask: WorkbenchAsk;
  /**
   * The sentence is the Workbench's OWN while he is inside, whatever the older grammar would make of
   * it: it says "it" or "this" (inside the globe, "it" is what he latched there, not what is selected
   * on the board), or it is "back", or it is a brief ending in a spoken "send" (and, with it, the
   * sentence that ended on "send" and is no brief: negated, or taken back. It was the Workbench's as
   * a brief, and stays the Workbench's so that it is refused here, not sent by an older rule). Every
   * other sentence is the Workbench's only when nothing else already answers to it (intent.ts
   * `workbenchIntent`).
   */
  own: boolean;
}

/** What rides `hologram:control` from the window that read the sentence to the one that has the globe. */
export interface WorkbenchSaid {
  ask: WorkbenchAsk;
  /**
   * Who asked: a voice, or the keyboard (a typed sentence). MAIN'S OWN FACT since 2026-11-30: where main got
   * the sentence (its voice pipeline, or `voice:typed`), set by main as it hands the `said` on. A window's
   * word for it is dropped with the rest of that window's `said`.
   */
  by: Extract<DeedBy, 'voice' | 'key'>;
}

const THIS = '(?:it|this|that|this one|that one|this file|that file|this folder|that folder|this place|that place|this thing|that thing)';
const EDITOR = '(?:the |my |an |a )?(?:editor|code editor|text editor|vs code|vscode|visual studio code)';
const EXPLORER = '(?:the |windows |file )?(?:explorer|file explorer|windows explorer)';
const TERMINAL = '(?:terminal|console tab|session|tab)';

/** Whisper's spellings of a number said alone, read as numbers ONLY in a station's slot. Nine, ten and zero are here so they can be refused in words. */
const STATION_NUMBER: Readonly<Record<string, number>> = {
  one: 1, won: 1, '1': 1, two: 2, to: 2, too: 2, '2': 2, three: 3, '3': 3, four: 4, for: 4, '4': 4, five: 5, '5': 5, six: 6, '6': 6,
  seven: 7, '7': 7, eight: 8, ate: 8, '8': 8, nine: 9, '9': 9, ten: 10, '10': 10, zero: 0, '0': 0
};

/** Words that are never the name of a place: the way in and out keep them ("bring me out", "go to it" is `this`). */
const NOT_A_NAME = /^(?:me|us|you|him|her|them|there|here|in|inside|in there|out|outside|back|back out|back outside|home|up|down|left|right|on|off|one|everything|everyone|anything|something|nothing|sleep|work)$/;

const re = (source: string): RegExp => new RegExp(`^${source}$`);

const BACK = /^(?:back|go back|take me back|back one|go back one|back a step|go back a step|previous|previous place|the last place|where i was|back to where i was|take me back to where i was)$/;
const STATION_SAVE = /^(?:save|set|store|keep|remember|mark|make)(?: this| this view| it| here| that)?(?: as| to| at| in| on)? station(?: number)? ([a-z0-9]+)$/;
const STATION_GO = /^(?:(?:go|take me|jump|return|bring me|back)(?: back)? to |show(?: me)? )?station(?: number)? ([a-z0-9]+)$/;

/** "<thing> on", "turn the <thing> off", "show the <thing>": a view that is on or off. */
function onOff(text: string, thing: string): boolean | null {
  const a = re(`(?:the )?${thing} (on|off)`).exec(text) ?? re(`(?:turn|switch) (on|off) (?:the )?${thing}`).exec(text);
  if (a) return a[1] === 'on';
  const b = re(`(?:turn|switch) (?:the )?${thing} (on|off)`).exec(text);
  if (b) return b[1] === 'on';
  const c = re(`(show|hide|open|close)(?: me)? (?:the )?${thing}`).exec(text);
  if (c) return c[1] === 'show' || c[1] === 'open';
  return null;
}

const SINCE_ON = /^(?:since i left|since i left on|what changed|what s changed|whats changed|what has changed|what(?: s| has)? changed since i left|what did i miss|show(?: me)? what(?: s| has)? changed(?: since i left)?|show(?: me)? the changes|changes since i left)$/;
const SINCE_OFF = /^(?:since i left off|hide (?:the changes|what changed|since i left)|clear the changes|changes off)$/;

const EVERYONE = /^(?:show|display)(?: me)? (?:everyone|everybody|everything|all|all of them|all of it|them all|all agents|all the agents|all sessions|all the sessions|every agent|every session|all files|all the files)$/;
const ONLY = /^(?:(?:show|display)(?: me)? only|only(?: show(?: me)?)?) (.+)$/;

const BRIEF = /^(?:tell|ask|brief|message|prompt) (.+) send$/;

/*
 * ── "do not send" is not "send" (review 4, F11; 2026-11-30) ──────────────────────────────────────
 *
 * The spoken "send" is what makes a sentence a brief, and until this it was any final "send":
 * "tell Stalker delete the release branch. No wait, do not send." was a brief, "delete the release
 * branch. No wait, do not", and so was "... draft the email to legal but don't send".
 *
 *   NOT SENT    the final "send" is NEGATED: "do not send", "don't send", "not send", "never send",
 *               "won't send", "don't want to send". Then there is no send word, the sentence is not
 *               a brief, and he is told so in the words he ended on.
 *   TAKEN BACK  somewhere after "tell" he took it back: "no wait", "never mind", "cancel that",
 *               "scratch that", "actually no" and their like. Then it is not a brief either, whatever
 *               followed: he is asked to say it again, whole. Better a brief refused than one sent
 *               that he had withdrawn.
 *
 * Both are the Workbench's OWN sentence while he is inside (`own`), as the brief they were read as
 * always was: they are answered here and do not fall through to the console's "tell ... to ...",
 * which has no send word and would send them. Neither reads a "send" or a "don't" that is in the
 * middle of his words: "tell Stalker to send the report to legal, send" and "tell Stalker don't touch
 * main, send" are briefs. And neither takes a sentence that never ended on "send" ("... without
 * sending", "... don't send it"): that was never a brief, and is whatever it was before.
 *
 * All of it over the normalised sentence (lower case, punctuation gone: "don't" is "don t").
 */
const BRIEF_START = /^(?:tell|ask|brief|message|prompt) (.+)$/;
/**
 * Words that negate the "send" after them, with the helping verb when he said one (so the refusal can
 * say his own words back). "No" is not one: "the answer is no, send" is a brief.
 */
const NOT = '(?:(?:(?:do|does|did|will|would|should|could|can|must|need|shall|am|are|is|have|has|had|better|rather|dare) )?not|never|cannot|(?:do|does|did|wo|would|should|could|ca|must|need|sha)n t|(?:do|does|did|wo|would|should|could|ca|must|need)nt)';
/** The few words that come between a negation and its "send": "do not EVER send", "don't WANT TO send", "not GOING TO send". */
const NOT_FILL = '(?:to|you|ever|actually|just|yet|even|really|please|now|want|wanna|going|gonna|need|have|mean|dare|wish)';
const NOT_SEND = new RegExp(`(?:^| )(${NOT}(?: ${NOT_FILL}){0,3} send)$`);
/** Said after "tell": he is taking back what he just said. A word that only begins like one ("no waiting", "cancel the job") is not here. */
const TAKEN_BACK = new RegExp(`(?:^| )(${[
  'no wait', 'wait no', 'no no', 'oh wait', 'actually no', 'actually wait', 'never mind', 'nevermind',
  'cancel that', 'scratch that', 'scrap that', 'strike that', 'forget that', 'forget it', 'forget i said', 'forget what i said',
  'disregard that', 'belay that', 'take that back', 'take it back', 'on second thought', 'on second thoughts', 'changed my mind'
].join('|')})(?: |$)`);

/** Everything but letters, digits and an apostrophe, straight or curly (code point 0x2019, as whisper sometimes writes it). */
const NOT_A_WORD = new RegExp(`[^a-z0-9'${String.fromCharCode(0x2019)}]+`, 'g');

/** The last words of the sentence as he said them, for the same words as `tail` (normalised): "don t send" is "don't send". */
function asSaid(heard: string, tail: string): string {
  const words = heard.trim().split(/\s+/);
  for (let from = words.length - 1; from >= 0 && words.length - from <= 12; from--) {
    const stretch = words.slice(from).join(' ');
    if (stretch.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === tail) {
      return stretch.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').replace(NOT_A_WORD, ' ');
    }
  }
  return tail;
}

/** A sentence that began as a brief and is not one, or null. `rest`: the normalised words after "tell". */
function notABrief(text: string, heard: string, rest: string): WorkbenchAsk | null {
  const negated = NOT_SEND.exec(text);
  if (negated) return { ask: 'nothing', why: 'not-send', words: asSaid(heard, negated[1]!), said: rest.split(' ') };
  if (!text.endsWith(' send')) return null;
  const back = TAKEN_BACK.exec(rest.slice(0, -' send'.length));
  return back ? { ask: 'nothing', why: 'taken-back', words: back[1]!, said: rest.split(' ') } : null;
}

const what = re(`(?:what is|what s|whats|which is) ${THIS}`);
const whatKind = /^(?:what|which) (?:file|folder|place|thing) is (?:this|that|it)$/;

const named = (words: string): AskTarget => ({ the: 'name', words: words.trim() });
const it: AskTarget = { the: 'this' };
const own = (ask: WorkbenchAsk): ParsedSentence => ({ ask, own: true });
/** The Workbench's only when nothing older answers to it. */
const soft = (ask: WorkbenchAsk): ParsedSentence => ({ ask, own: false });

/** His words between "tell" and the final "send", as heard: split on spaces, nothing else changed. */
function briefWords(heard: string, rest: string): string[] {
  const verb = /\b(?:tell|ask|brief|message|prompt)\b[\s,:]*/i.exec(heard);
  if (verb) {
    // The spoken "send" and what only joins it to his words (a comma, a dash) go. A full stop or a question mark before it is his.
    const raw = heard.slice(verb.index + verb[0].length).replace(/[\s,;:\-\u2013\u2014]*\bsend\b[\s.!?"']*$/i, '').trim();
    // The same words as the normalised sentence has: then this is the stretch, with his capitals and punctuation.
    if (raw && raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === rest) return raw.split(/\s+/);
  }
  return rest.split(' ');
}

/**
 * Read a sentence as something asked of the Workbench, or null when it is not one.
 *
 * `text` is the sentence after `stripPreamble` (lower case, punctuation gone); `heard` is as whisper
 * wrote it, used only for the words of a brief, so "run the Gradle build" keeps its capitals.
 */
export function parseWorkbenchSentence(text: string, heard: string = text): ParsedSentence | null {
  if (!text) return null;

  // ── the thread and its way back, stations ───────────────────────────────────────────────
  if (BACK.test(text)) return own({ ask: 'back' });
  const save = STATION_SAVE.exec(text);
  if (save && save[1]! in STATION_NUMBER) return soft({ ask: 'station', n: STATION_NUMBER[save[1]!]!, save: true });
  const station = STATION_GO.exec(text);
  if (station && station[1]! in STATION_NUMBER) return soft({ ask: 'station', n: STATION_NUMBER[station[1]!]! });

  // ── views that are on or off ─────────────────────────────────────────────────────────────
  const thread = onOff(text, 'thread');
  if (thread !== null) return soft({ ask: 'thread', on: thread });
  const lens = onOff(text, 'lens');
  if (lens !== null) return soft({ ask: 'lens', on: lens });
  if (SINCE_OFF.test(text)) return soft({ ask: 'since', on: false });
  if (SINCE_ON.test(text)) return soft({ ask: 'since', on: true });

  // ── whose files ──────────────────────────────────────────────────────────────────────────
  if (EVERYONE.test(text)) return soft({ ask: 'only', target: null });
  const only = ONLY.exec(text);
  if (only) {
    const who = only[1]!.replace(/(?: s)? (?:files|work|changes|edits|stuff|things)$/, '').trim();
    if (/^(?:it|its|this|that|this one|that one|this agent|that agent|this session|that session|theirs|his|hers)$/.test(who)) return own({ ask: 'only', target: it });
    if (who && !NOT_A_NAME.test(who)) return soft({ ask: 'only', target: named(who) });
  }

  // ── a brief: his words to an agent, ending in a spoken "send" ───────────────────────────
  const told = BRIEF_START.exec(text);
  // "The face" is the Face's, by name (intent.ts): never an agent on the globe.
  if (told && !/^(?:the )?face\b/.test(told[1]!)) {
    // "... do not send", "... no wait ... send": it began as a brief and is not one. Answered in words, never sent.
    const not = notABrief(text, heard, told[1]!);
    if (not) return own(not);
    const brief = BRIEF.exec(text);
    if (brief) return own({ ask: 'brief', said: briefWords(heard, brief[1]!) });
  }

  // ── what is this ─────────────────────────────────────────────────────────────────────────
  if (what.test(text) || whatKind.test(text)) return own({ ask: 'what', target: it });

  // ── a terminal ───────────────────────────────────────────────────────────────────────────
  if (re(`(?:go to|open|show(?: me)?|bring up|switch to|take me to|focus|focus on) (?:its|his|her|their) ${TERMINAL}`).test(text)) return own({ ask: 'terminal', target: it });
  if (re(`(?:go to|switch to|take me to) (?:the |that |this )?${TERMINAL}`).test(text)) return soft({ ask: 'terminal', target: it });
  const terminal = re(`(?:go to|open|show(?: me)?|bring up|switch to|take me to) (?:the )?(.+?)(?: s)? ${TERMINAL}`).exec(text);
  if (terminal && !NOT_A_NAME.test(terminal[1]!)) return soft({ ask: 'terminal', target: named(terminal[1]!) });

  // ── the board's node ─────────────────────────────────────────────────────────────────────
  if (re(`(?:open|show(?: me)?|go to|take me to) (?:its|that|this) (?:board )?node`).test(text) || re(`(?:show|open|find)(?: me)? ${THIS} on the board`).test(text)) return own({ ask: 'node', target: it });
  if (/^(?:open|show(?: me)?|go to|take me to) the (?:board )?node$/.test(text)) return soft({ ask: 'node', target: it });

  // ── Explorer ─────────────────────────────────────────────────────────────────────────────
  if (re(`(?:reveal|locate) ${THIS}(?: in ${EXPLORER})?`).test(text) || re(`(?:show|open)(?: me)? ${THIS} in (?:${EXPLORER}|its folder|the folder)`).test(text)
    || /^(?:open|show(?: me)?) (?:its|that) (?:folder|containing folder|location)$/.test(text)) return own({ ask: 'reveal', target: it });
  if (re(`(?:reveal|show)(?: it)? in ${EXPLORER}`).test(text)) return soft({ ask: 'reveal', target: it });
  const reveal = re(`reveal (.+?)(?: in ${EXPLORER})?`).exec(text);
  if (reveal && !NOT_A_NAME.test(reveal[1]!)) return soft({ ask: 'reveal', target: named(reveal[1]!) });

  // ── the editor ───────────────────────────────────────────────────────────────────────────
  if (re(`(?:open|edit)(?: up)? ${THIS}(?: up)?(?: in ${EDITOR})?`).test(text)) return own({ ask: 'editor', target: it });
  if (re(`(?:open|edit) in ${EDITOR}`).test(text)) return soft({ ask: 'editor', target: it });
  const editor = re(`(?:open|edit) (.+) in ${EDITOR}`).exec(text);
  if (editor && !NOT_A_NAME.test(editor[1]!)) return soft({ ask: 'editor', target: named(editor[1]!) });

  // ── starting a service. Starting, and only starting: there is no ask that stops one. ─────
  if (re(`(?:start|launch|run|boot|spin up) ${THIS}(?: up)?`).test(text) || /^(?:start|launch|run) (?:its|this|that) service$/.test(text)) return own({ ask: 'start', target: it });
  if (/^(?:start|launch|run) the service$/.test(text)) return soft({ ask: 'start', target: it });
  const start = /^start (?:up )?(?:the )?(.+?)(?: service)?$/.exec(text);
  if (start && !NOT_A_NAME.test(start[1]!)) return soft({ ask: 'start', target: named(start[1]!) });

  // ── bring: turn the globe so it faces him ────────────────────────────────────────────────
  if (re(`(?:bring|centre|center|face)(?: me)? ${THIS}(?: (?:here|closer|round|around|to me|to the front|to the middle|forward))?`).test(text)
    || re(`(?:go|take me|turn|get me) to ${THIS}`).test(text)) return own({ ask: 'bring', target: it });
  // "Bring up X" is the older grammar's "open X"; it stays that.
  const bring = /^bring (?!up\b)(?:me |us )?(?:(?:round |around |back )?to )?(.+?)(?: (?:here|closer|round|around|to me|to the front|forward))?$/.exec(text)
    ?? /^(?:go|take me|get me|turn|fly|jump|head|navigate|spin|rotate)(?: over| round| around| back)? to (.+)$/.exec(text)
    ?? /^(?:show me|show|find me|find|locate|where is|where s|wheres|where are|face) (.+)$/.exec(text);
  if (bring) {
    const place = bring[1]!.replace(/^(?:the |my |our )/, '').trim();
    if (place && !NOT_A_NAME.test(place)) return soft({ ask: 'bring', target: named(bring[1]!) });
  }
  return null;
}

/* ────────────────────────── what it means here ────────────────────────── */

/** A board node by its name, for "start <service>" said with a name. Names and ids only. */
export interface NodeName {
  id: string;
  name: string;
  designator?: string | null;
  /** It is a service: something `start-service` can start. Absent: not known. */
  service?: boolean;
}

/** Everything a sentence is bound against. All of it already in the JARVIS window. */
export interface VoiceWorld {
  /** Who asked (`WorkbenchSaid.by`). */
  by: DeedBy;
  /** What "this" is while he speaks: `latchSubject(latch)`. Null when nothing is latched. */
  latch: LatchSubject | null;
  /** What is selected in the globe: "this" when nothing was latched, and the keyboard's "this" always. */
  selected: LatchSubject | null;
  /** The map's real places (`navIndex(snapshot)`). */
  index: NavIndex;
  /** Main's report of the sessions. Null: not read, and said so. */
  agents: AgentsReport | null;
  /** The board's nodes by name. Absent: this window has not been given them, and a node can be reached only by pointing. */
  nodes?: readonly NodeName[];
}

export type WorkbenchAnswer =
  /** One deed, and the line said while it is carried out. */
  | { kind: 'deed'; deed: WorkbenchDeed; say: string }
  /** Answered in words; nothing is done. */
  | { kind: 'say'; say: string }
  /** Cannot be done, and why. */
  | { kind: 'refuse'; say: string }
  /** Several things answer to it: an honest question, and what they are. Nothing is done. */
  | { kind: 'which'; say: string; paths: string[] };

const refuse = (say: string): WorkbenchAnswer => ({ kind: 'refuse', say });
const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
const tokens = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const last = (path: string): string => path.split('/').pop() || path;
const orList = (labels: readonly string[]): string => (labels.length <= 2 ? labels.join(' or ') : `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`);
const andList = (labels: readonly string[]): string => (labels.length <= 2 ? labels.join(' and ') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`);

const NO_SUBJECT = 'I do not know which you mean: nothing is latched and nothing is selected.';

/** What an agent is called when it is spoken of: its label, else honestly unnamed. Never an invented name. */
const orbName = (orb: AgentOrb): string => orb.label ?? 'an unnamed session';

const AGENT_NOISE = new Set(['the', 'a', 'an', 'my', 'our', 'agent', 'agents', 'session', 'terminal', 'tab', 'claude', 'code']);

/** A label's words as they are said: "CC-STALKER" is "stalker" (the prefix every chip wears is not said). */
const labelKey = (label: string): string => tokens(label.replace(/([a-z0-9])([A-Z])/g, '$1 $2')).filter((w) => w !== 'cc').join('');

/** The sessions a spoken name means: by label, whole and exact. Two sessions of one name both come back. */
function orbsNamed(agents: AgentsReport, spoken: string): AgentOrb[] {
  const key = tokens(spoken).filter((w) => !AGENT_NOISE.has(w)).join('');
  return orbsKeyed(agents, key);
}

type Found<T> = { ok: true; value: T } | { ok: false; answer: WorkbenchAnswer };
const found = <T>(value: T): Found<T> => ({ ok: true, value });
const lost = <T>(answer: WorkbenchAnswer): Found<T> => ({ ok: false, answer });

const subjectOf = (world: VoiceWorld): LatchSubject | null => world.latch ?? world.selected;

/** The one session a target means. */
function sessionOf(target: AskTarget, world: VoiceWorld): Found<AgentOrb> {
  const agents = world.agents;
  if (!agents) return lost(refuse('The sessions have not been read yet, so I cannot tell which one you mean.'));
  if (target.the === 'name') {
    const hits = orbsNamed(agents, target.words);
    if (hits.length === 1) return found(hits[0]!);
    if (hits.length > 1) return lost({ kind: 'which', say: `${countWord(hits.length)} sessions are called ${target.words}. Point at one and say it again.`, paths: hits.map((o) => o.at ?? '').filter(Boolean) });
    const known = agents.orbs.map((o) => o.label).filter((l): l is string => !!l);
    return lost(refuse(known.length ? `No session is called ${target.words}. I see ${orList([...new Set(known)].slice(0, NAV.listMax))}.` : `No session is called ${target.words}.`));
  }
  const subject = subjectOf(world);
  if (!subject) return lost(refuse(NO_SUBJECT));
  if (subject.session) {
    const orb = agents.orbs.find((o) => o.id === subject.session);
    return orb ? found(orb) : lost(refuse(`${subject.name} is not in the sessions I can see.`));
  }
  // A place: the session that is on it. One is the answer; two is a question; none is said.
  const at = subject.path ? normalisePath(subject.path) : '';
  const on = at ? agents.orbs.filter((o) => o.at !== undefined && normalisePath(o.at) === at) : [];
  if (on.length === 1) return found(on[0]!);
  if (on.length > 1) return lost({ kind: 'which', say: `${countWord(on.length)} sessions are on ${subject.name}: ${orList(on.map(orbName))}?`, paths: [at] });
  return lost(refuse(`No session is on ${subject.name} that I can see.`));
}

/** The one place a target means, as a real path. */
function placeOfTarget(target: AskTarget, world: VoiceWorld): Found<{ path: string; name: string; place: NavPlace | null; via?: string }> {
  if (target.the === 'this') {
    const subject = subjectOf(world);
    if (!subject) return lost(refuse(NO_SUBJECT));
    let path = subject.path;
    if (!path && subject.session && world.agents) path = world.agents.orbs.find((o) => o.id === subject.session)?.at;
    if (!path) return lost(refuse(`${subject.name} has not touched a file I can see.`));
    const p = normalisePath(path);
    // An agent's orb: the place is where it last worked, and is said to be that.
    return subject.kind === 'place' ? found({ path: p, name: subject.name, place: placeAt(world.index, p) }) : found({ path: p, name: last(p), place: placeAt(world.index, p), via: subject.name });
  }
  const wantsAgent = /\b(?:agent|session)\b/.test(target.words);
  const match = wantsAgent ? ({ kind: 'none' } as const) : matchPlace(world.index, target.words);
  const orbs = world.agents ? orbsNamed(world.agents, target.words) : [];
  if (match.kind === 'one') {
    // A place and a session of one name: asked, not chosen between.
    if (orbs.length) return lost({ kind: 'which', say: `A place and a session are both called ${target.words}. Say "the ${target.words} folder", or "the ${target.words} agent".`, paths: [match.place.path] });
    return found({ path: match.place.path, name: match.place.name, place: match.place });
  }
  if (match.kind === 'many') return lost({ kind: 'which', say: whichPlace(target.words, match), paths: match.places.map((p) => p.path) });
  // Not a place: a session by that name is where that session last worked.
  if (orbs.length === 1) {
    const orb = orbs[0]!;
    if (!orb.at) return lost(refuse(`${orbName(orb)} has not touched a file I can see.`));
    const p = normalisePath(orb.at);
    return found({ path: p, name: last(p), place: placeAt(world.index, p), via: orbName(orb) });
  }
  if (orbs.length > 1) return lost({ kind: 'which', say: `${countWord(orbs.length)} sessions are called ${target.words}. Point at one and say it again.`, paths: orbs.map((o) => o.at ?? '').filter(Boolean) });
  return lost(match.kind === 'near' ? { kind: 'which', say: missedPlace(target.words, match), paths: match.places.map((p) => p.path) } : refuse(missedPlace(target.words, { kind: 'none' })));
}

/** The board node a target means. */
function nodeOf(target: AskTarget, world: VoiceWorld, service: boolean): Found<{ id: string; name: string }> {
  const label = (id: string): string => world.nodes?.find((n) => n.id === id)?.name ?? id;
  if (target.the === 'name') {
    if (!world.nodes) return lost(refuse('I do not have the board\'s names in here. Point at it and say "start it".'));
    const key = squash(target.words.replace(/^(?:the |my |our )/, ''));
    const hits = world.nodes.filter((n) => squash(n.name) === key || (!!n.designator && squash(n.designator) === key));
    if (!hits.length) return lost(refuse(`No node on the board is called ${target.words}.`));
    if (hits.length > 1) return lost({ kind: 'which', say: `${countWord(hits.length)} nodes are called ${target.words}. Point at one and say it again.`, paths: [] });
    if (service && hits[0]!.service === false) return lost(refuse(`${hits[0]!.name} is not a service, so there is nothing to start.`));
    return found({ id: hits[0]!.id, name: hits[0]!.name });
  }
  const at = placeOfTarget(target, world);
  if (!at.ok) return lost(at.answer);
  const subject = subjectOf(world);
  const ids = [...new Set([...(at.value.place?.nodes ?? []), ...(subject?.nodes ?? [])])];
  const usable = service && world.nodes ? ids.filter((id) => world.nodes!.find((n) => n.id === id)?.service !== false) : ids;
  if (!ids.length) return lost(refuse(`No board node is bound to ${at.value.name}.`));
  if (!usable.length) return lost(refuse(`${label(ids[0]!)} is not a service, so there is nothing to start.`));
  if (usable.length > 1) return lost({ kind: 'which', say: `${countWord(usable.length)} nodes are bound to ${at.value.name}: ${orList(usable.map(label))}?`, paths: [at.value.path] });
  return found({ id: usable[0]!, name: label(usable[0]!) });
}

/** Words that are nothing but an answer to a prompt. A sentence never answers one (docs/13 S6), whatever the report says of the session. */
const ANSWER_ONLY = /^(?:y|n|yes|no|yeah|yep|nope|ok|okay|sure|fine|approve|approved|allow|allowed|deny|denied|accept|reject|always|never|always allow|yes always|go|go ahead|proceed|continue|do it|confirm|cancel|\d)$/;

/** The sessions whose label, as it is said, is exactly `key` (letters and digits run together). */
const orbsKeyed = (agents: AgentsReport, key: string): AgentOrb[] =>
  (key ? agents.orbs.filter((o) => o.label !== undefined && (labelKey(o.label) === key || squash(o.label) === key)) : []);

/** Is this nothing but an answer to a prompt ("yes", "allow", "2")? A sentence never answers one, and neither does a brief. */
export function isAnswerOnly(text: string): boolean {
  return ANSWER_ONLY.test(text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
}

/**
 * WHO A BRIEF IS ADDRESSED TO, AND HIS WORDS, from the sentence and the sessions' NAMES alone: no
 * latch, no selection, nothing a window holds. The name is a run of leading words that is a
 * session's label ("the" before it and "agent" or "session" after it are not part of either).
 * Everything after the name is his, word for word: nothing in it is taken for noise.
 *
 * A NAME IS NEVER RESOLVED SILENTLY BETWEEN TWO AGENTS (review 4, F11). Until then the LONGEST run
 * that was some session's label won, and nothing said so: with CC-SKYNET and SKYNET OS both running,
 * "tell Skynet OS updates are due, send" went to SKYNET OS, and with CC-SKYNET-OS it would have gone
 * there as silently. Now every leading run that is some session's name is found, each is weighed by
 * how exactly he said it (`nameFits`), and:
 *
 *   - one agent fits: it is that agent, as it always was;
 *   - several fit, and ONE is fitted more exactly than the rest (its whole label, as written; or he
 *     marked where the name ends by saying "agent" or "session" after it): that one wins, and the
 *     others are handed back in `over`, so that whoever speaks can say who was NOT told;
 *   - several fit and none more exactly than another: it is nobody's. `unclear` is set, both agents
 *     come back in `orbs`, `text` is empty, and the sentence is refused with both names said.
 *
 *   named    one or more sessions carry that name. More than one in `orbs` is NEVER a brief to send:
 *            two sessions of one name (as before), or, with `unclear`, two agents of different names;
 *   this     the sentence names nobody: "tell IT ...". Who "it" is, only the window can say;
 *   nobody   no session is called that.
 *
 * It is exported for MAIN (services/workbench-door.ts): main reads the sentence it heard with this
 * same function and its own report of the sessions, and lets a brief through only when the window's
 * brief is the one main itself reads out of the sentence. The window's reading is never the authority.
 */
export type BriefAddress =
  | {
    to: 'named';
    orbs: AgentOrb[];
    spoken: string;
    text: string;
    /** His words fit these agents too, less exactly than the one in `orbs`: they were NOT told, and it is said. */
    over?: AgentOrb[];
    /** His words fit the agents in `orbs` (two or more, of different names) and none more exactly: nobody is told. */
    unclear?: true;
  }
  | { to: 'this'; text: string }
  | { to: 'nobody' };

/** One agent a leading run of his words names: how many words, and how exactly (higher is more exact). */
interface NameFit { orb: AgentOrb; n: number; score: number }

/**
 * Every session that some leading run of `norm` (from `lead`, at most five words) names, each once,
 * by its most exact fit:
 *
 *   3  its WHOLE label as written ("skynet os" for SKYNET OS, "c c stalker" for CC-STALKER), and he
 *      marked the end of the name: "agent" or "session" is the next word;
 *   2  its whole label as written;
 *   1  its label as it is said, without the CC every chip wears ("stalker" for CC-STALKER), with the
 *      end of the name marked;
 *   0  its label as it is said.
 */
function nameFits(norm: readonly string[], lead: number, agents: AgentsReport): NameFit[] {
  const best = new Map<AgentOrb, NameFit>();
  for (let n = 1; n <= Math.min(5, norm.length - lead); n++) {
    const key = norm.slice(lead, lead + n).join('');
    if (!key) continue;
    const marked = /^(?:agent|session)$/.test(norm[lead + n] ?? '');
    for (const orb of agents.orbs) {
      if (orb.label === undefined) continue;
      const whole = squash(orb.label) === key;
      if (!whole && labelKey(orb.label) !== key) continue;
      const score = (whole ? 2 : 0) + (marked ? 1 : 0);
      const had = best.get(orb);
      if (!had || score > had.score || (score === had.score && n > had.n)) best.set(orb, { orb, n, score });
    }
  }
  return [...best.values()];
}

export function briefAddress(said: readonly string[], agents: AgentsReport | null): BriefAddress {
  const norm = said.map((w) => w.toLowerCase().replace(/[^a-z0-9]+/g, ''));
  const rest = (from: number): string => {
    // "tell skynet TO run the tests": the "to" joins the order to the name; it is not one of his words to the agent.
    const begin = norm[from] === 'to' ? from + 1 : from;
    return said.slice(begin).join(' ').replace(/[\s,;:]+$/, '').trim();
  };
  const tail = (at: number): number => (/^(?:agent|session)$/.test(norm[at] ?? '') ? at + 1 : at);
  // "it", "this one", "that agent", "them": the latched thing's session, which the sentence itself does not name.
  if (/^(?:it|this|that|them|him|her)$/.test(norm[0] ?? '')) return { to: 'this', text: rest(norm[1] === 'one' ? 2 : tail(1)) };
  if (!agents) return { to: 'nobody' };
  const lead = /^(?:the|my|our)$/.test(norm[0] ?? '') ? 1 : 0;
  const fits = nameFits(norm, lead, agents);
  if (!fits.length) return { to: 'nobody' };
  const top = Math.max(...fits.map((f) => f.score));
  const first = fits.filter((f) => f.score === top);
  const spoken = (f: NameFit): string => said.slice(lead, lead + f.n).join(' ');
  // One NAME at the top (one agent, or two sessions that carry the same label): his words begin after it.
  if (new Set(first.map((f) => f.orb.label)).size === 1) {
    const won = first[0]!;
    const over = fits.filter((f) => f.score < top).map((f) => f.orb);
    return { to: 'named', orbs: first.map((f) => f.orb), spoken: spoken(won), text: rest(tail(lead + won.n)), ...(over.length ? { over } : {}) };
  }
  // Two agents, of different names, fitted equally: main cannot tell which he meant, and neither can a window. No words go on.
  const longest = first.reduce((a, b) => (b.n > a.n ? b : a));
  return { to: 'named', orbs: first.map((f) => f.orb), spoken: spoken(longest), text: '', unclear: true };
}

/**
 * Who a brief is for, and his words, HERE: `briefAddress`, with "it" bound to the latched thing's
 * session, two sessions of one name asked about, two agents his words fit equally refused with both
 * names said, and an unknown name said. `over`: agents his words also fitted, less exactly, who are
 * NOT told (said aloud with the brief, so that no name is settled between two agents in silence).
 */
function briefFor(said: readonly string[], world: VoiceWorld): Found<{ orb: AgentOrb; text: string; over: AgentOrb[] }> {
  const address = briefAddress(said, world.agents);
  if (address.to === 'this') {
    const who = sessionOf({ the: 'this' }, world);
    if (!who.ok) return lost(who.answer);
    return found({ orb: who.value, text: address.text, over: [] });
  }
  if (!world.agents) return lost(refuse('The sessions have not been read yet, so I cannot tell who that is for.'));
  if (address.to === 'named') {
    if (address.unclear) {
      const names = [...new Set(address.orbs.map(orbName))];
      return lost(refuse(`${countWord(names.length)} agents fit that: ${andList(names)}. I will not choose between them, so nobody was told. Say "tell the", the name, "agent", then your words, then "send".`));
    }
    if (address.orbs.length > 1) return lost({ kind: 'which', say: `${countWord(address.orbs.length)} sessions are called ${address.spoken}. Point at one and say "tell it", then your words, then "send".`, paths: [] });
    return found({ orb: address.orbs[0]!, text: address.text, over: address.over ?? [] });
  }
  const known = [...new Set(world.agents.orbs.map((o) => o.label).filter((l): l is string => !!l))].slice(0, NAV.listMax);
  return lost(refuse(known.length ? `I do not see a session by that name. I see ${orList(known)}.` : 'I do not see a session by that name.'));
}

/**
 * What an ask means here: one deed, an answer in words, a refusal in words, or an honest question.
 * Every deed that comes back is on the list, and is one `world.by` may ask for.
 */
export function answerAsk(ask: WorkbenchAsk, world: VoiceWorld): WorkbenchAnswer {
  const answer = bind(ask, world);
  if (answer.kind === 'deed' && !deedAllowed(answer.deed.deed, world.by)) return refuse('That is not something a hand can ask for. Say it, or type it.');
  return answer;
}

function bind(ask: WorkbenchAsk, world: VoiceWorld): WorkbenchAnswer {
  switch (ask.ask) {
    case 'back':
      return { kind: 'deed', deed: { deed: 'back' }, say: 'Back.' };
    case 'station': {
      if (!(Number.isInteger(ask.n) && ask.n >= 1 && ask.n <= NAV.stations)) return refuse(`There are ${stationWord(NAV.stations)} stations, one to ${stationWord(NAV.stations)}.`);
      return ask.save
        ? { kind: 'deed', deed: { deed: 'station', n: ask.n, save: true }, say: `Saving station ${stationWord(ask.n)}.` }
        : { kind: 'deed', deed: { deed: 'station', n: ask.n }, say: `Station ${stationWord(ask.n)}.` };
    }
    case 'thread':
      return { kind: 'deed', deed: { deed: 'thread', on: ask.on }, say: `Thread ${ask.on ? 'on' : 'off'}.` };
    case 'lens':
      return { kind: 'deed', deed: { deed: 'lens', on: ask.on }, say: `Lens ${ask.on ? 'on' : 'off'}.` };
    case 'since':
      return { kind: 'deed', deed: { deed: 'since', on: ask.on }, say: ask.on ? 'Since you left.' : 'Changes hidden.' };
    case 'bring': {
      const at = placeOfTarget(ask.target, world);
      if (!at.ok) return at.answer;
      // Bring turns the wall: what is not on the wall cannot be turned to, and is said.
      if (!at.value.place) return refuse(`${at.value.name} is not on the map.`);
      return { kind: 'deed', deed: { deed: 'bring', path: at.value.path }, say: at.value.via ? `Bringing ${at.value.name}, where ${at.value.via} last worked.` : `Bringing ${at.value.name}.` };
    }
    case 'editor':
    case 'reveal': {
      const at = placeOfTarget(ask.target, world);
      if (!at.ok) return at.answer;
      if (at.value.place?.missing) return refuse(`${at.value.name} does not resolve any more. I will not open what is not there.`);
      return ask.ask === 'editor'
        ? { kind: 'deed', deed: { deed: 'open-in-editor', path: at.value.path }, say: `Opening ${at.value.name} in the editor.` }
        : { kind: 'deed', deed: { deed: 'reveal', path: at.value.path }, say: `Showing ${at.value.name} in Explorer.` };
    }
    case 'terminal': {
      const who = sessionOf(ask.target, world);
      if (!who.ok) return who.answer;
      const orb = who.value;
      if (orb.state === 'ended') return refuse(`${orbName(orb)} has ended. There is no terminal to go to.`);
      if (!orb.console) return refuse(`${orbName(orb)} has no tab in the console. It was started somewhere I cannot bring forward.`);
      return { kind: 'deed', deed: { deed: 'go-to-terminal', session: orb.id }, say: `${orbName(orb)}'s terminal.` };
    }
    case 'node': {
      const node = nodeOf(ask.target, world, false);
      return node.ok ? { kind: 'deed', deed: { deed: 'open-node', node: node.value.id }, say: `${node.value.name}, on the board.` } : node.answer;
    }
    case 'start': {
      const node = nodeOf(ask.target, world, true);
      return node.ok ? { kind: 'deed', deed: { deed: 'start-service', node: node.value.id }, say: `Starting ${node.value.name}.` } : node.answer;
    }
    case 'only': {
      if (ask.target === null) return { kind: 'deed', deed: { deed: 'filter-session', id: null }, say: 'Everyone.' };
      const who = sessionOf(ask.target, world);
      return who.ok ? { kind: 'deed', deed: { deed: 'filter-session', id: who.value.id }, say: `Only ${orbName(who.value)}.` } : who.answer;
    }
    case 'brief': {
      if (!deedAllowed('brief', world.by)) return refuse('A brief is spoken or typed. A hand never sends one.');
      const to = briefFor(ask.said, world);
      if (!to.ok) return to.answer;
      const { orb, text, over } = to.value;
      const who = orbName(orb);
      if (orb.state === 'waiting') {
        const why = orb.wait?.kind === 'permission' ? (orb.wait.tool ? `a permission for ${orb.wait.tool}` : 'a permission') : orb.wait?.kind === 'question' ? 'a question it asked you' : 'you';
        return refuse(`${who} is waiting on ${why}. I will not type into a session that is waiting: a sentence never answers a prompt. Answer it at its terminal.`);
      }
      if (orb.state === 'ended') return refuse(`${who} has ended. There is nobody to tell.`);
      if (orb.state === 'unknown') return refuse(`I cannot tell whether ${who} is waiting on you, so I will not type into it.`);
      if (!text) return refuse(`Tell ${who} what, sir?`);
      if (isAnswerOnly(text)) return refuse('That reads as an answer to a prompt. A sentence never answers one: answer it at its terminal.');
      // His words fitted another agent's name too, less exactly: who was NOT told is said with who was.
      const passed = [...new Set(over.map(orbName))];
      return { kind: 'deed', deed: { deed: 'brief', session: orb.id, text }, say: passed.length ? `Telling ${who}, not ${orList(passed)}.` : `Telling ${who}.` };
    }
    case 'nothing': {
      // It began as a brief and is not one: nothing is typed, by anybody, whatever the session is doing.
      const to = briefFor(ask.said, world);
      // A name no session has was never anybody's brief: that is what is said, not "you said not to send".
      if (!to.ok && world.agents && briefAddress(ask.said, world.agents).to === 'nobody') return to.answer;
      const whom = to.ok ? ` to ${orbName(to.value.orb)}` : '';
      return refuse(ask.why === 'not-send'
        ? `That ended on "${ask.words}", so nothing was sent${whom}. When you mean it, say it again and end on "send".`
        : `I heard "${ask.words}" in that, which reads as taking it back, so nothing was sent${whom}. Say it again, whole, the way you want it sent.`);
    }
    case 'what': {
      const subject = subjectOf(world);
      if (!subject) return refuse(NO_SUBJECT);
      if (subject.kind === 'agent') {
        const orb = world.agents?.orbs.find((o) => o.id === subject.session);
        return { kind: 'say', say: orb ? `${orbName(orb)}: ${orb.state}${orb.at ? `, last on ${last(normalisePath(orb.at))}` : ''}.` : `${subject.name}.` };
      }
      const at = placeOfTarget(ask.target, world);
      if (!at.ok) return at.answer;
      const place = at.value.place;
      const on = world.agents ? world.agents.orbs.filter((o) => o.at !== undefined && normalisePath(o.at) === at.value.path).map(orbName) : [];
      const parts = [place ? `${at.value.name}, in ${place.where}` : `${at.value.name}, which is not on the map`, at.value.path];
      if (place?.missing) parts.push('It does not resolve any more');
      if (on.length) parts.push(`${orList(on)} last worked here`);
      return { kind: 'say', say: `${parts.join('. ')}.` };
    }
  }
}

/**
 * A sentence to a deed, in one call: `text` after `stripPreamble`, `heard` as whisper wrote it. Null
 * when the sentence is not the Workbench's at all (then it is whatever it was before).
 */
export function sentenceToDeed(text: string, heard: string, world: VoiceWorld): WorkbenchAnswer | null {
  const parsed = parseWorkbenchSentence(text, heard);
  return parsed ? answerAsk(parsed.ask, world) : null;
}
