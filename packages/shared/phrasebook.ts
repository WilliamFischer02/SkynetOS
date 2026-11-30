/**
 * The phrasebook, and the ask that feeds it (docs/11 § Desktop control → The ask, and the
 * phrasebook; docs/12 Part C, "Ask when unsure, then remember" and "Alternative phrasing").
 *
 * William, 2026-11-11: "open my stream manager in firefox" went to the board. Two things follow.
 * When JARVIS is not sure what a sentence means, he asks one short question with at most three
 * options and waits for the answer; and once answered, he remembers: the next time the same words
 * (or words close to them) arrive, the learned meaning is applied without asking and without the
 * model.
 *
 * Tiers, in order (docs/12 Part C): 1. the grammar (intent.ts, and the catalogue rule in
 * desktop.ts); 2. this phrasebook: an exact normalised match, then string similarity (token
 * Jaccard with near-miss tokens, and Damerau-Levenshtein over the whole sentence). There is no
 * embedding model and no dependency: that third tier is a separate decision.
 *
 * PURE: the folding, the similarity, the entry list and its line format, the choice and its
 * answer. The file and the speech are src/main/services/phrasebook.ts. A line holds only the
 * normalised sentence, what it meant (a kind and an id) and the ISO date: no audio, no time of day.
 */

import type { DesktopStep } from './desktop.js';

/** The most pairs the file keeps; the oldest go first. */
export const PHRASEBOOK_CAP = 2000;
/** A learned sentence this similar (0..1) to the one heard is applied without asking. */
export const PHRASE_ACT = 0.85;
/** This similar but under PHRASE_ACT: JARVIS asks "Did you mean …?" instead. */
export const PHRASE_ASK = 0.72;
/** A learned PLAN is reused for a different sentence only this close, and never when it types text. */
export const PHRASE_PLAN_ACT = 0.92;
/** How long a question waits for its answer (as long as a board read-back waits for "go"). */
export const PENDING_CHOICE_MS = 45_000;
/** At most this many options in one question. */
export const MAX_CHOICES = 3;

/**
 * What a learned sentence means:
 *   url   a catalogued bookmark or named site, by its address;
 *   node  a node on the board, as `<boardId>/<nodeId>`;
 *   plan  a planner plan that ran, by its action-memory key (services/action-memory.ts).
 *   action  a TRAIN ACTION recording, by its id (services/action-recorder.ts; taught by voice, 2026-11-12).
 */
export type PhraseKind = 'url' | 'node' | 'plan' | 'action';

/** One line of `userData/phrasebook.jsonl`: the sentence, what it meant, and the day. Nothing else. */
export interface PhraseEntry {
  /** The normalised sentence (`normalisePhrase`). */
  s: string;
  k: PhraseKind;
  id: string;
  /** ISO date, YYYY-MM-DD. */
  d: string;
}

/* ────────────────────────── folding ────────────────────────── */

/** Small capitals, which NFKC leaves alone ("ᴘᴀꜱᴛ ᴡᴏʀᴋ" is a folder on this PC). */
const SMALL_CAPS: Record<string, string> = {
  'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ɢ': 'g', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm',
  'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ꞯ': 'q', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z'
};
const SMALL_CAP_RE = new RegExp(`[${Object.keys(SMALL_CAPS).join('')}]`, 'g');

/** Styled letters as plain ones, case kept: NFKC, then small capitals as lower case. */
export function plainLetters(text: string): string {
  return String(text ?? '').normalize('NFKC').replace(SMALL_CAP_RE, (c) => SMALL_CAPS[c] ?? c);
}

/**
 * Case, punctuation and typography insensitive: NFKC (fullwidth "ＷＯＲＫ" and mathematical
 * "𝑻𝑨𝑿𝑬𝑺" become plain letters), small capitals, "&" as "and", apostrophes dropped ("don't" is
 * "dont"), everything that is not a letter or a digit a space. Lower case, single spaces.
 */
export function foldText(text: string): string {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(SMALL_CAP_RE, (c) => SMALL_CAPS[c] ?? c)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Said in front of a request and never part of it (intent.ts's preamble, and a few more). */
const LEADING = [
  'hey jarvis', 'ok jarvis', 'okay jarvis', 'jarvis', 'could you please', 'could you', 'can you please', 'can you',
  'would you please', 'would you', 'will you', 'i want you to', 'i need you to', 'id like you to', 'i d like you to',
  'go ahead and', 'please', 'kindly', 'just', 'um', 'uh', 'er', 'erm', 'so', 'now', 'oh'
];
/** Said after it. */
const TRAILING = ['please', 'thanks', 'thank you', 'for me', 'now', 'real quick', 'quickly', 'jarvis'];
/** Said anywhere and never content: articles, "my", and the noises whisper writes down. */
const FILLER = new Set(['the', 'a', 'an', 'my', 'please', 'um', 'uh', 'erm', 'er']);

/**
 * The phrasebook's key for a sentence: folded, the wake word and courtesy gone from both ends,
 * articles, "my" and "um" gone from anywhere. "Jarvis, could you open my Stream Manager?" and
 * "open the stream manager" are the same key. Nothing is stemmed or reordered.
 */
export function normalisePhrase(sentence: string): string {
  let t = foldText(sentence);
  let changed = true;
  while (changed && t) {
    changed = false;
    for (const f of LEADING) {
      if (t === f) { t = ''; changed = true; break; }
      if (t.startsWith(`${f} `)) { t = t.slice(f.length + 1).trim(); changed = true; }
    }
    for (const f of TRAILING) {
      if (t === f) { t = ''; changed = true; break; }
      if (t.endsWith(` ${f}`)) { t = t.slice(0, -(f.length + 1)).trim(); changed = true; }
    }
  }
  return t.split(' ').filter((w) => w && !FILLER.has(w)).join(' ');
}

/* ────────────────────────── similarity ────────────────────────── */

/** Longest string compared character by character; the rest is ignored (a spoken sentence is short). */
const MAX_COMPARE = 160;

/**
 * Damerau-Levenshtein distance (the optimal-string-alignment form: insert, delete, substitute,
 * swap two neighbours). Whisper's mistakes are mostly these: "manger" for "manager".
 */
export function editDistance(a: string, b: string): number {
  const s = a.slice(0, MAX_COMPARE);
  const t = b.slice(0, MAX_COMPARE);
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev2: number[] = new Array<number>(t.length + 1).fill(0);
  let prev: number[] = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    const row: number[] = new Array<number>(t.length + 1).fill(0);
    row[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      row[j] = v;
    }
    prev2 = prev;
    prev = row;
  }
  return prev[t.length]!;
}

/** 1 for the same string, 0 for nothing in common: one minus the edits over the longer length. */
export function charSimilarity(a: string, b: string): number {
  const len = Math.max(Math.min(a.length, MAX_COMPARE), Math.min(b.length, MAX_COMPARE));
  if (!len) return a === b ? 1 : 0;
  return Math.max(0, 1 - editDistance(a, b) / len);
}

/** Two words are the same word when equal, or (both four letters or more) at most a slip apart. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return charSimilarity(a, b) >= 0.8;
}

/**
 * Token Jaccard, where a near-miss word counts as the word: shared words over all distinct words,
 * each word matched at most once. "stream manger" and "stream manager" are 1.
 */
export function tokenJaccard(a: readonly string[], b: readonly string[]): number {
  const left = [...new Set(a.filter(Boolean))];
  const right = [...new Set(b.filter(Boolean))];
  if (!left.length && !right.length) return 1;
  if (!left.length || !right.length) return 0;
  const used = new Set<number>();
  let shared = 0;
  for (const w of left) {
    let hit = right.findIndex((r, i) => !used.has(i) && r === w);
    if (hit < 0) hit = right.findIndex((r, i) => !used.has(i) && sameWord(w, r));
    if (hit >= 0) { used.add(hit); shared++; }
  }
  return shared / (left.length + right.length - shared);
}

/** How alike two normalised sentences are, 0..1: half the characters, half the words. */
export function phraseSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  return 0.5 * charSimilarity(a, b) + 0.5 * tokenJaccard(a.split(' '), b.split(' '));
}

/* ────────────────────────── the list ────────────────────────── */

export interface PhraseMatch {
  entry: PhraseEntry;
  /** 1 for an exact key; otherwise `phraseSimilarity`. */
  score: number;
  exact: boolean;
}

/**
 * The learned meaning of a sentence: the exact key first (the newest pair wins), then the most
 * similar learned sentence. Similarity needs two words or more on both sides (a bare "yes" never
 * fuzzily means anything), at least PHRASE_ASK, and a winner: two different meanings within 0.02
 * of each other are nobody's. Null when nothing qualifies.
 */
export function matchPhrase(sentence: string, entries: readonly PhraseEntry[]): PhraseMatch | null {
  const key = normalisePhrase(sentence);
  if (!key) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.s === key) return { entry: e, score: 1, exact: true };
  }
  if (key.split(' ').length < 2) return null;
  let best: PhraseMatch | null = null;
  let rival = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.s.split(' ').length < 2) continue;
    const score = phraseSimilarity(key, e.s);
    if (!best || score > best.score) {
      if (best && (best.entry.k !== e.k || best.entry.id !== e.id)) rival = Math.max(rival, best.score);
      best = { entry: e, score, exact: false };
    } else if (best.entry.k !== e.k || best.entry.id !== e.id) {
      rival = Math.max(rival, score);
    }
  }
  if (!best || best.score < PHRASE_ASK) return null;
  if (rival && best.score - rival < 0.02) return null;
  return best;
}

/** YYYY-MM-DD of a moment: the only time a pair carries. */
export function isoDate(at: Date): string {
  return at.toISOString().slice(0, 10);
}

const KINDS: readonly PhraseKind[] = ['url', 'node', 'plan', 'action'];

/** A pair as written: the sentence normalised, the id clipped, and the day. Null for nothing to learn. */
export function phraseEntry(sentence: string, kind: PhraseKind, id: string, at: Date): PhraseEntry | null {
  const s = normalisePhrase(sentence).slice(0, 300);
  const cleanId = String(id ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
  if (!s || !cleanId || !KINDS.includes(kind)) return null;
  return { s, k: kind, id: cleanId, d: isoDate(at) };
}

/** The list with one pair learned: an older pair for the same sentence goes, then the oldest past the cap. */
export function learnIn(entries: readonly PhraseEntry[], entry: PhraseEntry, cap = PHRASEBOOK_CAP): PhraseEntry[] {
  const next = entries.filter((e) => e.s !== entry.s);
  next.push(entry);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** The list without its last pair, and that pair ("forget that"). */
export function forgetLastIn(entries: readonly PhraseEntry[]): { entries: PhraseEntry[]; forgotten: PhraseEntry | null } {
  if (!entries.length) return { entries: [], forgotten: null };
  return { entries: entries.slice(0, -1), forgotten: entries[entries.length - 1]! };
}

/** One JSON line. Only the four fields, whatever the object carried. */
export function serialisePhrase(e: PhraseEntry): string {
  return JSON.stringify({ s: e.s, k: e.k, id: e.id, d: e.d });
}

/** The file's text to pairs: a bad line is skipped, a repeated sentence keeps its last pair, the cap holds. */
export function parsePhrasebook(text: string, cap = PHRASEBOOK_CAP): PhraseEntry[] {
  let out: PhraseEntry[] = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      const s = typeof o['s'] === 'string' ? o['s'] : '';
      const k = o['k'] as PhraseKind;
      const id = typeof o['id'] === 'string' ? o['id'] : '';
      const d = typeof o['d'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o['d']) ? o['d'] : '';
      if (!s || !id || !d || !KINDS.includes(k)) continue;
      out = learnIn(out, { s: normalisePhrase(s) || s, k, id, d }, Number.MAX_SAFE_INTEGER);
    } catch {
      // a torn last line, or something else's: skipped
    }
  }
  return out.length > cap ? out.slice(out.length - cap) : out;
}

/* ────────────────────────── "forget that" ────────────────────────── */

/** "forget that", "unlearn that", "forget what you just learned", "don't remember that". */
export function isForgetThat(sentence: string): boolean {
  const t = foldText(sentence).replace(/^(?:(?:hey |ok |okay )?jarvis )?(?:please )?/, '').replace(/ please$/, '');
  return /^(?:forget|unlearn|scratch|drop) (?:that|it|this|the last one|that one|that phrase|what you (?:just )?(?:learned|learnt))$|^(?:dont|do not) remember that$/.test(t);
}

/* ────────────────────────── the ask ────────────────────────── */

/** One option in a question: a bookmark or a site, a node, or a remembered plan. */
export interface Choice {
  kind: PhraseKind;
  /** The address, `<boardId>/<nodeId>`, or the action-memory key. */
  id: string;
  /** As spoken in the question: "the Stream Manager bookmark", "the Streamerbot node". */
  label: string;
  /** 0..100: how well the sentence named it. */
  score: number;
  /** Words an answer may use to pick it: its name, its folder or room, and its kind ("bookmark", "node"). */
  words: string[];
  /** A named site (YouTube, Gmail): wins a tie with a bookmark, as the rule grammar always has. */
  site?: boolean;
  /** For a url: the step that opens it. For a node: its name, to say it and to open it by. */
  step?: Extract<DesktopStep, { kind: 'url' }>;
  name?: string;
}

/** Choices whose scores are within this of the best are a tie, and are asked about. */
export const CHOICE_TIE = 6;
/** A best choice at or above this is acted on without asking (unless it ties). */
export const CHOICE_ACT = 80;
/** Below this a choice is not offered at all. */
export const CHOICE_ASK = 55;

/**
 * A node scoring this or more (intent.ts `scoreNode`) holds every word that was said, or every word
 * of its name was said: it names the same thing a bookmark does, and is a rival, not a fragment.
 */
export const NODE_RIVAL = 70;

/**
 * A page against the room's best node, for a sentence that named no browser: the node when it fits
 * clearly better (or the page is a loose match), the page when the node shares only part of a word
 * ("STREAMERBOT" for "stream manager"), and the question when both name the same words ("CALENDAR"
 * the bookmark and "CALENDAR PANE" the node, for "open calendar").
 */
export function pageOrNode(page: number, node: number): 'page' | 'node' | 'ask' {
  if (node <= 0) return 'page';
  if (node >= page + CHOICE_TIE || page < CHOICE_ACT) return 'node';
  if (node >= NODE_RIVAL || node > page - CHOICE_TIE) return 'ask';
  return 'page';
}

export type Decision = { act: Choice } | { ask: Choice[] } | null;

/**
 * Act, ask, or neither. The best choice is acted on when it is at least CHOICE_ACT and nothing is
 * within CHOICE_TIE of it (a named site beats bookmarks at the same score, as "open youtube" always
 * has). A tie asks among at most MAX_CHOICES; a lone choice under CHOICE_ACT asks "Did you mean …?".
 * Nothing at CHOICE_ASK or above: null.
 */
export function decide(choices: readonly Choice[]): Decision {
  const ranked = choices.filter((c) => c.score >= CHOICE_ASK).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best) return null;
  const rivals = ranked.filter((c) => c.score >= best.score - CHOICE_TIE);
  if (rivals.length > 1) {
    const sites = rivals.filter((c) => c.site);
    if (sites.length === 1 && sites[0]!.score >= CHOICE_ACT && sites[0]!.score >= best.score) return { act: sites[0]! };
    return { ask: rivals.slice(0, MAX_CHOICES) };
  }
  if (best.score >= CHOICE_ACT) return { act: best };
  return { ask: [best] };
}

/** The question, in one short line: "Did you mean A?" or "Which one: A, or B?" or "Which one: A, B, or C?". */
export function askLine(choices: readonly Choice[]): string {
  const labels = choices.slice(0, MAX_CHOICES).map((c) => c.label);
  if (labels.length <= 1) return `Did you mean ${labels[0] ?? 'that'}?`;
  if (labels.length === 2) return `Which one: ${labels[0]}, or ${labels[1]}?`;
  return `Which one: ${labels.slice(0, -1).join(', ')}, or ${labels[labels.length - 1]}?`;
}

const YES = /^(?:yes|yeah|yep|yup|yes please|correct|right|thats right|thats it|that one|do it|go|go ahead|sure|ok|okay|affirmative|indeed|please do|it is|exactly)$/;
const NO = /^(?:no|nope|nah|neither|none|neither of them|none of them|cancel|never mind|nevermind|forget it|nothing|no thanks|no thank you|stop|wrong)$/;
const ORDINALS: Record<string, number> = {
  first: 0, one: 0, '1': 0, former: 0, top: 0,
  second: 1, two: 1, '2': 1, to: 1, too: 1, latter: 1,
  third: 2, three: 2, '3': 2
};
/** Words in an answer that name nothing: "the one in", "I meant", "that". */
const ANSWER_FILLER = new Set(['the', 'one', 'a', 'an', 'i', 'mean', 'meant', 'want', 'wanted', 'it', 'its', 'is', 'that', 'this', 'please', 'jarvis', 'in', 'on', 'from', 'my', 'number', 'option', 'open', 'go', 'with', 'for', 'of', 'and']);

export type ChoiceAnswer = { pick: number } | { cancel: true } | { again: true } | null;

/**
 * What an answer to `askLine(choices)` picks. "yes" picks the only option ("Did you mean …?"),
 * "no" / "neither" / "cancel" cancels, "the first" / "two" / "the latter" pick by position, and
 * otherwise the words: "the bookmark", "the node", "stream manager", "the one in work". An answer
 * that fits two options equally, or "yes" to a choice of several, is `again` (ask once more). Not
 * an answer at all (another request entirely): null.
 */
export function answerChoice(answer: string, choices: readonly Choice[]): ChoiceAnswer {
  const t = foldText(answer).replace(/^(?:(?:hey |ok |okay )?jarvis )?(?:um |uh |oh |well )*/, '').replace(/ (?:please|thanks|thank you)$/, '').trim();
  if (!t || !choices.length) return null;
  if (NO.test(t)) return { cancel: true };
  if (YES.test(t)) return choices.length === 1 ? { pick: 0 } : { again: true };
  const ordinal = /^(?:the )?(?:number |option )?(first|second|third|one|two|three|1|2|3|to|too|former|latter|top)(?: one)?$/.exec(t);
  if (ordinal) {
    const index = ORDINALS[ordinal[1]!]!;
    if (ordinal[1] === 'latter') return { pick: choices.length - 1 };
    return index < choices.length ? { pick: index } : { again: true };
  }
  if (/^(?:the )?last(?: one)?$/.test(t)) return { pick: choices.length - 1 };
  const said = t.split(' ').filter((w) => w && !ANSWER_FILLER.has(w));
  if (!said.length) return null;
  const scores = choices.map((c) => {
    const own = c.words.flatMap((w) => foldText(w).split(' ')).filter(Boolean);
    return said.filter((w) => own.some((o) => sameWord(w, o))).length;
  });
  const top = Math.max(...scores);
  if (top <= 0) return null;
  const winners = scores.filter((s) => s === top).length;
  if (winners > 1) return { again: true };
  // Most of what he said has to be about the option, so a new request that shares one word is not taken for an answer.
  if (top * 2 < said.length) return null;
  return { pick: scores.indexOf(top) };
}

/** A question waiting for its answer, held in main for the very next turn. */
export interface PendingChoice {
  /** The turn that asked: only turn `turnId + 1` may answer. */
  turnId: number;
  /** The sentence that was asked about, to learn the answer under. */
  sentence: string;
  choices: Choice[];
  /** When it was asked (ms). */
  at: number;
}

/** True while a question may still be answered by a sentence in turn `turnId`, at `now`. */
export function choiceOpen(pending: PendingChoice | null, turnId: number, now: number): pending is PendingChoice {
  return !!pending && turnId === pending.turnId + 1 && now - pending.at <= PENDING_CHOICE_MS;
}
