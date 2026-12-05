/**
 * Cadence: how a reply is broken into phrases, how fast each is said, and how long JARVIS pauses
 * between them (docs/11-JARVIS-VOICE.md § Speech). Pure, apart from the WAV it reshapes.
 *
 * William, 2026-12-05: "the voice is clearly accurate to the samples provided but it just lacks a
 * human cadence". F5-TTS gives every call one even pace and trims every silence, so a reply came
 * out as two flat runs (the first sentence, then the rest) with whatever gap the model left.
 *
 * Now a reply is a plan of phrases, one F5 call each: a sentence, or a long sentence cut at a
 * clause (a comma, a semicolon, a colon, a dash). Each phrase carries
 *   - a speed: a clause runs on a touch quicker, a sentence's last phrase settles, a question and a
 *     list slow a little, and a phrase with a NAME in it is never quicker than its sentence;
 *   - a pause after it, by what ended it (a comma is short, a sentence longer, a question longest),
 *     written into the audio as real silence after the model's own edges are trimmed (`shapeWav`);
 *   - a style (statement, question, exclaim), so the server can take a reference clip of the same
 *     kind from his profile;
 *   - a little variation in speed and pause, the same every time for the same words (no RNG).
 *
 * The rules that keep a name in its place (William, 2026-12-05: "Phantom Suite" read "really quickly
 * and out of cadence with the rest of his surrounding sentence"): a phrase is never a name alone,
 * as a sentence or as a clause; it joins its neighbour. And `phraseSpeed` slows a phrase whose
 * spoken text is dense with spelled letters, because F5 budgets time by characters, not syllables.
 */

import { fnv1a } from './ack.js';

export const PHRASE_STYLES = ['statement', 'question', 'exclaim'] as const;
export type PhraseStyle = (typeof PHRASE_STYLES)[number];

export function isPhraseStyle(v: unknown): v is PhraseStyle {
  return typeof v === 'string' && (PHRASE_STYLES as readonly string[]).includes(v);
}

/** What ended a phrase. The first four end a sentence; the rest end a clause inside one. */
export type PhraseEnd = 'sentence' | 'question' | 'exclaim' | 'ellipsis' | 'colon' | 'semicolon' | 'dash' | 'comma';

/** The silence after a phrase, by what ended it, before the per-text variation of ±12%. */
export const PAUSE_MS: Readonly<Record<PhraseEnd, number>> = Object.freeze({
  sentence: 420,
  question: 480,
  exclaim: 420,
  ellipsis: 520,
  colon: 330,
  semicolon: 300,
  dash: 280,
  comma: 190
});

/** A sentence shorter than this is folded into its neighbour: F5 rushes a short line. */
export const MIN_SENTENCE_CHARS = 12;
/** A clause cut leaves at least this much on either side. */
export const MIN_CLAUSE_CHARS = 24;
export const MIN_CLAUSE_WORDS = 4;
export const SPEED_MIN = 0.88;
export const SPEED_MAX = 1.12;
/** The sidecar's own gap between two WAVs: PLAYED at the WAV's length + 40 ms, then the next starts. */
export const SIDECAR_GAP_MS = 60;
/** The model's own lead-in and tail kept when a phrase is trimmed. */
export const LEAD_KEEP_MS = 40;
export const TAIL_KEEP_MS = 80;

const PAUSE_JITTER = 0.12;
const SPEED_JITTER = 0.02;

export interface Phrase {
  /** A slice of the reply as written. */
  text: string;
  /** Where the slice starts in the reply. */
  start: number;
  end: PhraseEnd;
  /** The sentence's style: every phrase of a sentence takes the same reference clip. */
  style: PhraseStyle;
  /** Silence after this phrase; 0 after the last. */
  pauseMs: number;
  /** F5's speed for this phrase, before `phraseSpeed` corrects it for the spoken text. */
  speed: number;
  /** A list ("Firefox, Notepad, Word, and Excel"): never cut at its commas, said a little slower. */
  list: boolean;
  /** A name is in it ("AE-Phantom_Suite", "Claude Code"): never quicker than its sentence. */
  name: boolean;
}

export interface CadenceOptions {
  /** 'clause' (the voice server) or 'sentence' (Windows' voice, which has its own phrasing). */
  granularity?: 'clause' | 'sentence';
}

/* ────────────────────────── words ────────────────────────── */

const CONNECTORS = new Set(['the', 'a', 'an', 'of', 'and', 'on', 'in', 'at', 'for', 'to', 'sir', 'by', 'with']);

const bare = (w: string): string => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const wordsOf = (s: string): string[] => s.split(/\s+/).map(bare).filter(Boolean);

/** A word that reads as a name: capitalised, or an identifier. */
function nameLike(w: string): boolean {
  return /^\p{Lu}/u.test(w) || w.includes('_') || /\p{N}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w);
}

/** An identifier: "AE-Phantom_Suite", "SkynetOS", "U3", "PHANTOM", "F5-TTS". */
function identifierLike(w: string): boolean {
  return w.includes('_') || /\p{L}.*\p{N}|\p{N}.*\p{L}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w) || /^\p{Lu}{2,}$/u.test(w) || /-\p{Lu}/u.test(w);
}

/** Nothing but a name, with at most a few connecting words: "Phantom Suite.", "On the After Effects Phantom Suite,". */
export function nameOnly(piece: string): boolean {
  const own = wordsOf(piece).filter((w) => !CONNECTORS.has(w.toLowerCase()));
  return own.length >= 1 && own.length <= 5 && own.every(nameLike);
}

/** A name is in it: an identifier, or two capitalised words running (not counting the first word or "I"). */
export function hasName(piece: string): boolean {
  const words = wordsOf(piece);
  if (words.some(identifierLike)) return true;
  let run = 0;
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    run = w !== 'I' && !CONNECTORS.has(w.toLowerCase()) && nameLike(w) ? run + 1 : 0;
    if (run >= 2) return true;
  }
  return false;
}

/* ────────────────────────── sentences ────────────────────────── */

/** Words after which a full stop is not a sentence end. "No." only before a number. */
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'vs', 'e.g', 'i.e', 'approx', 'fig', 'cf', 'u.s', 'u.k', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']);

interface Span {
  start: number;
  end: number;
}

function sentenceSpans(text: string): Span[] {
  const spans: Span[] = [];
  const skipSpace = (i: number): number => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    return i;
  };
  let start = skipSpace(0);
  const re = /[.?!…]+["'”’)\]]*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const after = m.index + m[0].length;
    const rest = text.slice(after);
    const atEnd = !rest.trim();
    if (!atEnd && !/^\s+["'“‘(]?[\p{Lu}\p{N}]/u.test(rest)) continue;
    if (m[0] === '.' || m[0].startsWith('.') && !m[0].startsWith('..')) {
      const before = /([\p{L}.]+)$/u.exec(text.slice(start, m.index))?.[1]?.toLowerCase() ?? '';
      if (ABBREVIATIONS.has(before)) continue;
      if (before === 'no' && /^\s+\d/.test(rest)) continue;
    }
    if (after > start) spans.push({ start, end: after });
    start = skipSpace(after);
    if (atEnd) break;
  }
  if (start < text.length && text.slice(start).trim()) spans.push({ start, end: text.trimEnd().length });
  return spans;
}

/** The reply's sentences, as written. A decimal, a file name or "Mr." does not end one. */
export function splitSentences(text: string): string[] {
  return sentenceSpans(text).map((s) => text.slice(s.start, s.end));
}

/** A question or an exclamation, by the last mark before any closing quote. */
export function styleOfText(text: string): PhraseStyle {
  const t = text.replace(/["'”’)\]\s]+$/u, '');
  const marks = /[.?!…]+$/.exec(t)?.[0] ?? '';
  if (marks.includes('?')) return 'question';
  if (marks.includes('!')) return 'exclaim';
  return 'statement';
}

function sentenceEnd(text: string): PhraseEnd {
  const t = text.replace(/["'”’)\]\s]+$/u, '');
  const marks = /[.?!…]+$/.exec(t)?.[0] ?? '';
  if (marks.includes('?')) return 'question';
  if (marks.includes('!')) return 'exclaim';
  if (marks.includes('…') || marks.includes('...')) return 'ellipsis';
  return 'sentence';
}

/* ────────────────────────── clauses ────────────────────────── */

interface Cut {
  /** The phrase before the cut ends here (its mark included). */
  at: number;
  end: PhraseEnd;
}

/** A sentence's commas are a list's when two or more of the pieces between them are short. */
function isList(text: string): boolean {
  const pieces = text.split(/,\s/);
  if (pieces.length < 3) return false;
  return pieces.slice(0, -1).filter((p) => wordsOf(p).length <= 3).length >= 2;
}

function clauseCuts(text: string): Cut[] {
  const cuts: Cut[] = [];
  const list = isList(text);
  const re = /[,;:](?=\s)|\s[—–-]{1,2}(?=\s)|(?<=\p{L})—(?=\p{L})|(?:…|\.\.\.)(?=\s+\p{Ll})/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const mark = m[0].trim();
    const at = m.index + m[0].length;
    let end: PhraseEnd;
    if (mark === ',') {
      if (list) continue;
      // A number's comma: "December 5, 2026".
      if (/\d$/.test(text.slice(0, m.index)) && /^\s+\d/.test(text.slice(at))) continue;
      end = 'comma';
    } else if (mark === ';') end = 'semicolon';
    else if (mark === ':') end = 'colon';
    else if (mark === '…' || mark === '...') end = 'ellipsis';
    else end = 'dash';
    cuts.push({ at, end });
  }
  return cuts;
}

const longEnough = (s: string): boolean => s.trim().length >= MIN_CLAUSE_CHARS && wordsOf(s).length >= MIN_CLAUSE_WORDS;

/** Where a sentence (or a group of short ones) is cut: only where both sides can stand alone. */
function splitUnit(text: string): { text: string; offset: number; end: PhraseEnd | null }[] {
  const pieces: { text: string; offset: number; end: PhraseEnd | null }[] = [];
  let from = 0;
  for (const cut of clauseCuts(text)) {
    const left = text.slice(from, cut.at);
    const rest = text.slice(cut.at);
    if (!longEnough(left) || !longEnough(rest) || nameOnly(left) || nameOnly(rest)) continue;
    pieces.push({ text: left, offset: from, end: cut.end });
    from = cut.at;
  }
  pieces.push({ text: text.slice(from), offset: from, end: null });
  // Each piece trimmed, its offset moved past the space it lost.
  return pieces.map((p) => {
    const lead = p.text.length - p.text.trimStart().length;
    return { text: p.text.trim(), offset: p.offset + lead, end: p.end };
  });
}

/* ────────────────────────── the plan ────────────────────────── */

/** A deterministic number in [-1, 1] for these words. */
function jitter(...parts: (string | number)[]): number {
  return (parseInt(fnv1a(parts.join('\u0001')), 16) / 0xffffffff) * 2 - 1;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * The reply as phrases, in order, each a slice of it. Empty for an empty reply. Short sentences and
 * names alone join a neighbour; long sentences are cut at a clause (granularity 'clause' only).
 */
export function cadencePlan(text: string, opts: CadenceOptions = {}): Phrase[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const sentences = sentenceSpans(text);
  // Group sentences: a short one, or a name alone, joins the next; one left at the end joins the last.
  const groups: Span[] = [];
  let open: Span | null = null;
  for (const s of sentences) {
    const piece = text.slice(s.start, s.end);
    const weak = piece.trim().length < MIN_SENTENCE_CHARS || nameOnly(piece);
    const g: Span = open ? { start: open.start, end: s.end } : { ...s };
    if (weak) open = g;
    else {
      groups.push(g);
      open = null;
    }
  }
  if (open) {
    const last = groups.pop();
    groups.push(last ? { start: last.start, end: open.end } : open);
  }

  const plan: Phrase[] = [];
  for (const g of groups) {
    const unit = text.slice(g.start, g.end);
    const style = styleOfText(unit);
    const final = sentenceEnd(unit);
    const list = isList(unit);
    const pieces = opts.granularity === 'sentence' ? [{ text: unit, offset: 0, end: null }] : splitUnit(unit);
    pieces.forEach((p, k) => {
      const last = k === pieces.length - 1;
      const index = plan.length;
      const name = hasName(p.text);
      let base = pieces.length > 1 ? (last ? 0.98 : 1.03) : 1;
      if (style === 'question') base -= 0.02;
      if (list) base -= 0.03;
      if (wordsOf(p.text).length <= 3) base -= 0.03;
      const j = jitter(p.text, index, 'speed');
      // A name is never said quicker than its sentence: its variation only ever slows it.
      const speed = name ? Math.min(base, 1) - SPEED_JITTER * Math.abs(j) : base + SPEED_JITTER * j;
      plan.push({
        text: p.text,
        start: g.start + p.offset,
        end: p.end ?? final,
        style,
        pauseMs: 0,
        speed: clamp(round2(speed), SPEED_MIN, SPEED_MAX),
        list,
        name
      });
    });
  }
  plan.forEach((p, i) => {
    if (i === plan.length - 1) return;
    const j = jitter(p.text, i, 'pause');
    p.pauseMs = Math.round((PAUSE_MS[p.end] * (1 + PAUSE_JITTER * j)) / 10) * 10;
  });
  return plan;
}

/* ────────────────────────── the spoken text ────────────────────────── */

const LETTER_SYLLABLES: Record<string, number> = { W: 3 };

function syllables(word: string): number {
  const w = word.replace(/['’]s$/u, '').replace(/[^\p{L}\p{N}]/gu, '');
  if (!w) return 0;
  // A letter said by name ("T", "X") or a digit: longer than one plain syllable.
  if (/^\p{Lu}$/u.test(w)) return LETTER_SYLLABLES[w] ?? 1.5;
  if (/^\p{N}+$/u.test(w)) return 1.5 * w.length;
  const lower = w.toLowerCase();
  let n = (lower.match(/[aeiouy]+/g) ?? []).length;
  if (n > 1 && /[^aeiouy]e$/.test(lower) && !/[^aeiouy]le$/.test(lower)) n--;
  return Math.max(1, n);
}

/** F5 is given this many characters per spoken syllable in ordinary English. */
const CHARS_PER_SYLLABLE = 3.4;
const DENSITY_MIN = 0.85;

/**
 * How much slower to ask for than the plan's speed, for this spoken text. F5 budgets a phrase's
 * duration by its length in characters; "T T S" is five characters but three long syllables, so a
 * phrase full of spelled letters was given too little time and came out rushed. 1 for ordinary
 * text, down to 0.85; never above 1.
 */
export function densityFactor(spoken: string): number {
  const chars = spoken.trim().length;
  if (!chars) return 1;
  const syl = spoken.split(/\s+/).reduce((n, w) => n + syllables(w), 0);
  if (!syl) return 1;
  return round2(clamp(chars / syl / CHARS_PER_SYLLABLE, DENSITY_MIN, 1));
}

/** The speed sent to the server for a phrase: its planned speed, corrected for its spoken text. */
export function phraseSpeed(phrase: Pick<Phrase, 'speed'>, spoken: string): number {
  return clamp(round2(phrase.speed * densityFactor(spoken)), 0.8, SPEED_MAX);
}

/** The spoken text as F5 is to be given it: a phrase cut at a dash ends on a comma instead. */
export function closePhrase(spoken: string): string {
  return spoken.replace(/\s*(?:[—–]|-{1,2})\s*$/u, ',');
}

/* ────────────────────────── the silence between phrases ────────────────────────── */

/** The silence to write after a phrase, once the sidecar's gap and the kept edges are counted. */
export function phrasePadMs(pauseMs: number): number {
  if (!(pauseMs > 0)) return 0;
  return Math.max(0, Math.round(pauseMs - SIDECAR_GAP_MS - LEAD_KEEP_MS - TAIL_KEEP_MS));
}

const tag = (b: Uint8Array, at: number): string => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

/**
 * A phrase's WAV with the model's own silence trimmed to LEAD_KEEP_MS before the voice and
 * TAIL_KEEP_MS after it, and `padMs` of digital silence appended: the pause before the next phrase,
 * played as part of this one. 16-bit PCM only (what the server writes); anything else comes back
 * unchanged, the same object.
 */
export function shapeWav(bytes: Uint8Array, opts: { padMs: number }): Uint8Array {
  try {
    if (bytes.length < 44 || tag(bytes, 0) !== 'RIFF' || tag(bytes, 8) !== 'WAVE') return bytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let format = 0;
    let channels = 0;
    let rate = 0;
    let bits = 0;
    let data: { offset: number; length: number } | null = null;
    let at = 12;
    while (at + 8 <= bytes.length) {
      const id = tag(bytes, at);
      const size = view.getUint32(at + 4, true);
      const body = at + 8;
      if (id === 'fmt ' && size >= 16) {
        format = view.getUint16(body, true);
        channels = view.getUint16(body + 2, true);
        rate = view.getUint32(body + 4, true);
        bits = view.getUint16(body + 14, true);
        if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
      } else if (id === 'data') {
        data = { offset: body, length: Math.min(size, bytes.length - body) };
        break;
      }
      at = body + size + (size & 1);
    }
    if (format !== 1 || bits !== 16 || !channels || !rate || !data) return bytes;
    const frameBytes = channels * 2;
    const frames = Math.floor(data.length / frameBytes);
    const sample = (f: number, c: number): number => view.getInt16(data!.offset + f * frameBytes + c * 2, true) / 32768;

    const win = Math.max(1, Math.round(rate / 100));
    const windows = Math.ceil(frames / win);
    const rms = new Float64Array(windows);
    let peak = 0;
    for (let w = 0; w < windows; w++) {
      let sum = 0;
      let n = 0;
      for (let f = w * win; f < Math.min(frames, (w + 1) * win); f++) {
        for (let c = 0; c < channels; c++) {
          const s = sample(f, c);
          sum += s * s;
          n++;
          const a = Math.abs(s);
          if (a > peak) peak = a;
        }
      }
      rms[w] = n ? Math.sqrt(sum / n) : 0;
    }
    const floor = Math.max(0.0015, peak * 0.01);
    let first = -1;
    let last = -1;
    for (let w = 0; w < windows; w++) {
      if (rms[w]! > floor) {
        if (first < 0) first = w;
        last = w;
      }
    }
    let from = 0;
    let to = frames;
    if (first >= 0) {
      from = Math.max(0, first * win - Math.round((rate * LEAD_KEEP_MS) / 1000));
      to = Math.min(frames, (last + 1) * win + Math.round((rate * TAIL_KEEP_MS) / 1000));
    }
    const pad = Math.max(0, Math.round((rate * Math.max(0, opts.padMs || 0)) / 1000));
    const outFrames = to - from + pad;
    const dataBytes = outFrames * frameBytes;
    const out = new Uint8Array(44 + dataBytes);
    const ov = new DataView(out.buffer);
    const put = (o: number, s: string): void => {
      for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i);
    };
    put(0, 'RIFF');
    ov.setUint32(4, 36 + dataBytes, true);
    put(8, 'WAVE');
    put(12, 'fmt ');
    ov.setUint32(16, 16, true);
    ov.setUint16(20, 1, true);
    ov.setUint16(22, channels, true);
    ov.setUint32(24, rate, true);
    ov.setUint32(28, rate * frameBytes, true);
    ov.setUint16(32, frameBytes, true);
    ov.setUint16(34, 16, true);
    put(36, 'data');
    ov.setUint32(40, dataBytes, true);
    out.set(bytes.subarray(data.offset + from * frameBytes, data.offset + to * frameBytes), 44);
    return out;
  } catch {
    return bytes;
  }
}
