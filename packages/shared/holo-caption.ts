/**
 * The hologram's caption, word by word (William, 2026-11-11: "make the text JARVIS is saying
 * appear word by word as the words are said"). docs/11 § The window, "The caption, word by word".
 *
 * Pure. Three sources of timing, one shape out (a start and an end per word, ms from the line's
 * start):
 *
 *   - Windows' voice: the sidecar's own WORD boundaries, which main forwards inside `speech:state`
 *     (`SpeechState.words`) as they happen. Real, but live: a word has no time until it is said.
 *   - The server backends (the profile, VoiceStudio): nothing reports words, but main holds the
 *     WAV's levels timeline before the line plays. `wordOnsetsFromLevels` estimates every onset at
 *     once: the voiced span is cut at the silences that line up with the line's punctuation, each
 *     piece is shared out by syllables, and each onset is snapped to the nearest rise in loudness
 *     within ±120 ms. Main sends the result in the same field, all at once.
 *   - Neither (an older main, a WAV that could not be analysed): `timedSpans`, a reveal at a
 *     speaking rate, so the caption still moves.
 *
 * `revealAt` answers, for a playback time, how many words are showing, which one is being said,
 * and how far through it the voice is. Nothing here touches the DOM or the clock.
 */
import type { SpeechVia, SpeechWord } from './speech.js';
import { LEVEL_HOP_MS, type AudioLevels } from './speech-levels.js';
import type { TurnState } from './turn.js';

/* ────────────────────────── words ────────────────────────── */

export interface CaptionWord {
  /** The word as written, punctuation and all; the caption shows exactly this (in capitals, by CSS). */
  text: string;
  /** Character offset into the line and length: what the sidecar's WORD boundaries index. */
  position: number;
  length: number;
  /** Estimated syllables: at least 1 for anything with a letter or a digit, 0 for bare punctuation. */
  syllables: number;
  /** The pause after it, in syllables: 1 for a comma, 1.5 for a dash, 2 for a full stop. */
  pause: number;
}

/** A word's time in the line, ms from its start. `start` is Infinity while it is not yet known. */
export interface WordSpan {
  start: number;
  end: number;
}

/** What the caption shows at one moment. */
export interface Reveal {
  /** How many words are showing, from the first. */
  revealed: number;
  /** The word being said (the last one showing), or -1 before the first. */
  current: number;
  /** 0..1 through the current word. */
  progress: number;
}

/** The fallback speaking rate: about five syllables a second, a little ahead of both voices. */
export const DEFAULT_MS_PER_SYLLABLE = 200;
/** How far an estimated onset may move to land on a rise in loudness. */
export const SNAP_MS = 120;

/** Normalised rms (`normaliseTimeline`) at or above which a frame is speech. */
const VOICED = 0.1;
/** A rise in normalised rms over two frames that counts as an onset. */
const RISE = 0.06;
/** A silence inside the line at least this long can be a punctuation pause. */
const GAP_MS = 130;
/** Two onsets are never closer than this after snapping. */
const MIN_STEP_MS = 50;
/** A learned rate outside this is a misreport, not a voice. */
const RATE_MIN = 80;
const RATE_MAX = 600;

const TRAIL = `["'”’)\\]]*$`;
const FULL_STOP = new RegExp(`[.!?]${TRAIL}`);
const CLAUSE = new RegExp(`[,;:]${TRAIL}`);
const DASH = new RegExp(`(?:—|–|--|…)${TRAIL}`);

/** The pause a word's trailing punctuation asks for, in syllables. */
export function pauseAfter(token: string): number {
  if (FULL_STOP.test(token)) return 2;
  if (DASH.test(token)) return 1.5;
  if (CLAUSE.test(token)) return 1;
  return 0;
}

/** Syllables in a run of letters: vowel groups, less a silent final e or -es/-ed. Crude and steady. */
function letterSyllables(run: string): number {
  if (!run) return 0;
  if (run.length <= 3) return 1;
  const trimmed = run.replace(/(?:[^laeiouy]es|[^laeiouytd]ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 0);
}

/**
 * Estimated syllables in a token. Letters by vowel groups; a run of digits as about one and a half
 * per digit ("1500" is "fifteen hundred"); bare punctuation is 0. Deterministic.
 */
export function syllables(token: string): number {
  let n = 0;
  for (const run of token.toLowerCase().match(/[a-zÀ-ɏ'’]+|\d+/g) ?? []) {
    if (/^\d/.test(run)) n += Math.max(1, Math.round(run.length * 1.5));
    else n += letterSyllables(run.replace(/['’]/g, '').normalize('NFD').replace(/[̀-ͯ]/g, ''));
  }
  return n;
}

/** The line's words, split on whitespace, each with where it sits in the line. */
export function captionWords(line: string): CaptionWord[] {
  const out: CaptionWord[] = [];
  for (const m of line.matchAll(/\S+/g)) {
    const text = m[0];
    out.push({ text, position: m.index ?? 0, length: text.length, syllables: syllables(text), pause: pauseAfter(text) });
  }
  return out;
}

/** The word a character offset falls in, or the first word after it; -1 past the end. */
export function wordAt(words: readonly CaptionWord[], position: number): number {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (position < w.position + w.length) return i;
  }
  return -1;
}

/* ────────────────────────── spans ────────────────────────── */

/** Each word's speaking time, at a rate, from `startMs`; pauses fall between words. */
export function timedSpans(words: readonly CaptionWord[], msPerSyllable = DEFAULT_MS_PER_SYLLABLE, startMs = 0): WordSpan[] {
  const rate = Number.isFinite(msPerSyllable) && msPerSyllable > 0 ? msPerSyllable : DEFAULT_MS_PER_SYLLABLE;
  let t = Number.isFinite(startMs) ? startMs : 0;
  return words.map((w) => {
    const start = t;
    const end = start + w.syllables * rate;
    t = end + w.pause * rate;
    return { start, end };
  });
}

/** Syllables plus pauses from word `from` up to (not including) word `to`. */
function weightBetween(words: readonly CaptionWord[], from: number, to: number): number {
  let w = 0;
  for (let k = from; k < to; k++) w += words[k]!.syllables + words[k]!.pause;
  return w;
}

/**
 * Spans from word onsets: the sidecar's boundaries (live, `complete: false`) or the server
 * backends' estimate (every word at once, `complete: true`). A word with no onset of its own is
 * placed between its neighbours by weight; a word after the last onset has no time yet while the
 * line is live, and follows at the line's own rate when it is complete. Starts never go backwards.
 */
export function spansFromMarks(
  words: readonly CaptionWord[],
  marks: readonly SpeechWord[] | undefined,
  opts: { complete: boolean; msPerSyllable?: number }
): WordSpan[] {
  const n = words.length;
  const fallbackRate = opts.msPerSyllable && opts.msPerSyllable > 0 ? opts.msPerSyllable : DEFAULT_MS_PER_SYLLABLE;
  const at = new Array<number>(n).fill(NaN);
  let last = -1;
  for (const m of [...(marks ?? [])].filter((x) => Number.isFinite(x.at) && Number.isFinite(x.position)).sort((a, b) => a.at - b.at)) {
    const i = wordAt(words, m.position);
    if (i < 0 || i <= last) continue;
    at[i] = Math.max(0, m.at, last >= 0 ? at[last]! : 0);
    last = i;
  }
  const marked: number[] = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(at[i]!)) marked.push(i);
  if (!marked.length) {
    return opts.complete ? timedSpans(words, fallbackRate, 0) : words.map(() => ({ start: Infinity, end: Infinity }));
  }

  // The line's own rate, from its first and last onsets, when there are two.
  const first = marked[0]!;
  const lastMarked = marked[marked.length - 1]!;
  const span = at[lastMarked]! - at[first]!;
  const between = weightBetween(words, first, lastMarked);
  const learned = marked.length >= 2 && between > 0 && span > 0 ? span / between : NaN;
  const rate = Number.isFinite(learned) ? Math.min(RATE_MAX, Math.max(RATE_MIN, learned)) : fallbackRate;

  // Before the first onset: back from it at the rate, never before the line began.
  for (let k = first - 1; k >= 0; k--) at[k] = Math.max(0, at[k + 1]! - (words[k]!.syllables + words[k]!.pause) * rate);
  // Between two onsets: shared out by weight.
  for (let m = 0; m + 1 < marked.length; m++) {
    const a = marked[m]!;
    const b = marked[m + 1]!;
    if (b - a < 2) continue;
    const total = weightBetween(words, a, b);
    let cum = 0;
    for (let k = a + 1; k < b; k++) {
      cum += words[k - 1]!.syllables + words[k - 1]!.pause;
      at[k] = total > 0 ? at[a]! + ((at[b]! - at[a]!) * cum) / total : at[a]!;
    }
  }
  // After the last: unknown while live, at the rate when complete.
  for (let k = lastMarked + 1; k < n; k++) {
    at[k] = opts.complete ? at[k - 1]! + (words[k - 1]!.syllables + words[k - 1]!.pause) * rate : Infinity;
  }

  return words.map((w, i) => {
    const start = at[i]!;
    if (!Number.isFinite(start)) return { start: Infinity, end: Infinity };
    const said = start + w.syllables * rate;
    const next = i + 1 < n ? at[i + 1]! : Infinity;
    return { start, end: Math.max(start, Number.isFinite(next) ? Math.min(said, next) : said) };
  });
}

/** For a playback time (ms from the line's start): how many words show, which is current, how far through. */
export function revealAt(spans: readonly WordSpan[], t: number): Reveal {
  if (Number.isNaN(t)) return { revealed: 0, current: -1, progress: 0 };
  // A word with no time yet (Infinity) stays hidden even at the end of time.
  const time = Math.min(t, Number.MAX_VALUE);
  // Starts never go backwards, so the first start after `t` is a binary search away.
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.start <= time) lo = mid + 1;
    else hi = mid;
  }
  const current = lo - 1;
  if (current < 0) return { revealed: 0, current: -1, progress: 0 };
  const s = spans[current]!;
  const length = s.end - s.start;
  const progress = length > 0 && Number.isFinite(length) ? Math.min(1, Math.max(0, (time - s.start) / length)) : 1;
  return { revealed: lo, current, progress };
}

/* ────────────────────────── onsets from a levels timeline ────────────────────────── */

/** Onsets for `words[from..to)` shared out by weight between two times; the last word's pause is not counted. */
function distribute(words: readonly CaptionWord[], from: number, to: number, start: number, end: number, out: number[]): void {
  if (to <= from) return;
  let total = 0;
  for (let k = from; k < to; k++) total += words[k]!.syllables + (k < to - 1 ? words[k]!.pause : 0);
  let cum = 0;
  for (let k = from; k < to; k++) {
    out[k] = total > 0 ? start + ((end - start) * cum) / total : start + ((end - start) * (k - from)) / Math.max(1, to - from);
    cum += words[k]!.syllables + words[k]!.pause;
  }
}

interface Gap {
  from: number;
  to: number;
}

/**
 * Times where the loudness rises: the foot of each local peak in the two-frame rise, plus every
 * return from silence. Sorted, ms from the line's start.
 */
function risesIn(rms: readonly number[], timeline: readonly AudioLevels[], firstVoiced: number, lastVoiced: number, gaps: readonly Gap[]): number[] {
  const rise = (i: number): number => (i < 1 ? 0 : rms[i]! - Math.min(rms[i - 1]!, i >= 2 ? rms[i - 2]! : rms[i - 1]!));
  const out = new Set<number>([timeline[firstVoiced]!.t, ...gaps.map((g) => g.to)]);
  for (let i = Math.max(1, firstVoiced); i <= lastVoiced; i++) {
    const r = rise(i);
    const next = i + 1 < rms.length ? rise(i + 1) : -Infinity;
    // A local peak of the rise: not smaller than the frame before, larger than the frame after.
    if (r < RISE || r < rise(i - 1) || r <= next) continue;
    // Walk back to the foot of the rise (at most three frames), and take the first frame up from it.
    let j = i;
    while (j > firstVoiced && rms[j - 1]! < rms[j]! && i - j < 3) j--;
    out.add(timeline[Math.min(i, j + 1)]!.t);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Which punctuation breaks sit in which silences: each long silence, in time order, takes the
 * break whose estimated time is nearest its middle, if that is within a quarter of the line (at
 * least 400 ms) and after the break the last silence took. A break left over is not anchored.
 */
function anchorBreaks(estimate: readonly number[], words: readonly CaptionWord[], breaks: readonly number[], gaps: readonly Gap[], span: number): Map<number, Gap> {
  const anchored = new Map<number, Gap>();
  const tolerance = Math.max(400, span / 4);
  let after = -1;
  for (const gap of gaps) {
    const mid = (gap.from + gap.to) / 2;
    let best = -1;
    let bestD = Infinity;
    for (const b of breaks) {
      if (b <= after) continue;
      // The break's estimated time: the middle of the pause after its word.
      const next = estimate[b + 1] ?? estimate[b]!;
      const w = words[b]!;
      const share = w.syllables + w.pause > 0 ? (w.syllables + w.pause / 2) / (w.syllables + w.pause) : 1;
      const t = estimate[b]! + (next - estimate[b]!) * share;
      const d = Math.abs(t - mid);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best >= 0 && bestD <= tolerance) {
      anchored.set(best, gap);
      after = best;
    }
  }
  return anchored;
}

/**
 * Estimated onsets (ms from the line's start) for each word, from a normalised levels timeline
 * (`normaliseTimeline`) and the WAV's length. The voiced span is found first (leading and trailing
 * silence are not words); silences of 130 ms or more are matched to the line's punctuation; each
 * stretch between them is shared out by syllables; every onset is then snapped to the nearest rise
 * in loudness within ±`SNAP_MS`, never closer than 50 ms to the one before. A silent or empty
 * timeline shares the whole length out by syllables, unsnapped.
 */
export function estimateOnsets(words: readonly CaptionWord[], timeline: readonly AudioLevels[], durationMs?: number): number[] {
  const n = words.length;
  if (!n) return [];
  const duration = durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : timeline.length * LEVEL_HOP_MS;
  const out = new Array<number>(n).fill(0);
  const rms = timeline.map((f) => (Number.isFinite(f.rms) ? f.rms : 0));
  const firstVoiced = rms.findIndex((v) => v >= VOICED);
  if (firstVoiced < 0 || duration <= 0) {
    distribute(words, 0, n, 0, Math.max(0, duration), out);
    return out;
  }
  let lastVoiced = rms.length - 1;
  while (lastVoiced > firstVoiced && rms[lastVoiced]! < VOICED) lastVoiced--;
  const start = timeline[firstVoiced]!.t;
  const end = Math.max(start, Math.min(duration, timeline[lastVoiced]!.t + LEVEL_HOP_MS));

  // Silences inside the voiced span.
  const gaps: Gap[] = [];
  for (let i = firstVoiced; i <= lastVoiced; i++) {
    if (rms[i]! >= VOICED) continue;
    const j = i;
    while (i <= lastVoiced && rms[i]! < VOICED) i++;
    const from = timeline[j]!.t;
    const to = timeline[i]?.t ?? end;
    if (to - from >= GAP_MS) gaps.push({ from, to });
  }

  // One estimate over the whole voiced span, then the stretches between anchored pauses.
  const global = new Array<number>(n).fill(0);
  distribute(words, 0, n, start, end, global);
  const breaks: number[] = [];
  for (let i = 0; i + 1 < n; i++) if (words[i]!.pause > 0) breaks.push(i);
  const anchored = breaks.length && gaps.length ? anchorBreaks(global, words, breaks, gaps, end - start) : new Map<number, Gap>();
  let from = 0;
  let at = start;
  for (const b of [...anchored.keys()].sort((x, y) => x - y)) {
    const gap = anchored.get(b)!;
    distribute(words, from, b + 1, at, gap.from, out);
    from = b + 1;
    at = gap.to;
  }
  distribute(words, from, n, at, end, out);

  // Snap to the nearest rise, in order, keeping them apart.
  const rises = risesIn(rms, timeline, firstVoiced, lastVoiced, gaps);
  // `prev` is the last spoken word's onset (the 50 ms spacing is between words that make a sound);
  // `floor` is the last onset of any kind, so bare punctuation never puts a word out of order.
  let prev = -Infinity;
  let floor = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.max(out[i]!, floor);
    if (words[i]!.syllables === 0) {
      out[i] = Math.min(e, Math.max(end, 0));
      floor = out[i]!;
      continue;
    }
    const lo = Math.max(prev + MIN_STEP_MS, floor, e - SNAP_MS);
    let best = NaN;
    let bestD = Infinity;
    for (const r of rises) {
      if (r < lo) continue;
      if (r > e + SNAP_MS) break;
      const d = Math.abs(r - e);
      if (d < bestD) { bestD = d; best = r; }
    }
    const v = Number.isFinite(best) ? best : Math.max(e, prev + MIN_STEP_MS);
    out[i] = Math.max(floor, Math.min(Math.max(v, 0), Math.max(end, 0)));
    prev = out[i]!;
    floor = out[i]!;
  }
  return out;
}

/**
 * What main sends for a server-backend line (`SpeechState.words`): every word's estimated onset,
 * with its place in the line, from the WAV's levels timeline. Whole milliseconds.
 */
export function wordOnsetsFromLevels(text: string, timeline: readonly AudioLevels[], durationMs?: number): SpeechWord[] {
  const words = captionWords(text);
  const onsets = estimateOnsets(words, timeline, durationMs);
  return words.map((w, i) => ({ at: Math.round(onsets[i] ?? 0), position: w.position, length: w.length }));
}

/* ────────────────────────── the caption's own rules ────────────────────────── */

/**
 * The spans for a line as the window knows it: the server backends' onsets are the whole line at
 * once; Windows' voice reports each word as it is said; with no onsets at all (an older main, a
 * WAV that could not be analysed, or a Windows line whose first word is overdue) a timed reveal.
 */
export function captionSpans(
  words: readonly CaptionWord[],
  speech: { via?: SpeechVia; words?: readonly SpeechWord[] | undefined },
  opts: { overdue?: boolean } = {}
): WordSpan[] {
  const marks = speech.words ?? [];
  const live = speech.via === 'sapi';
  if (marks.length) return spansFromMarks(words, marks, { complete: !live });
  if (!live || speech.words === undefined || opts.overdue) return timedSpans(words);
  return spansFromMarks(words, [], { complete: false });
}

/**
 * Whether the word-by-word caption takes the caption's place: only where the caption would print
 * the line being said (`captionForTurn`: the SPEAKING phase, or no turn at all), never in stream
 * mode (the caption says SPEAKING and nothing he hears is printed), never for a profile recording
 * played back. After the line it stays a moment, fully shown, only if the turn has nothing else to
 * say (DONE, or back to idle).
 */
export function spokenCaptionShows(input: { turn: Pick<TurnState, 'phase' | 'mic'> | null; speaking: boolean; via?: SpeechVia; streamMode: boolean }): boolean {
  if (input.streamMode || input.via === 'recording') return false;
  const turn = input.turn;
  if (!turn) return true;
  if (input.speaking) return turn.phase === 'speaking' || (turn.phase === 'idle' && turn.mic === 'closed');
  return turn.phase === 'speaking' || turn.phase === 'done' || (turn.phase === 'idle' && turn.mic === 'closed');
}

/* ────────────────────────── the caption's size (the chrome, 2026-11-11) ────────────────────────── */

/**
 * The caption's type for the window it is in (docs/11 § The window, "The chrome"): Departure Mono at
 * a whole multiple of 11 px, the only sizes at which the face is pixel-exact (docs/02), as large as
 * reads well across a room while a long spoken line still leaves the globe in view.
 *
 * The caption's box is one line tall and never changes height (no layout shift: the globe's square
 * is never re-measured because a line was said); a line that needs more rows rises over the foot of
 * the stage. So the size is the largest step `k` (11k px) for which
 *
 *   - a long line (`CAPTION_LONG_LINE` characters, about two spoken sentences) at that size rises no
 *     more than `CAPTION_RISE` of the window's height, and
 *   - one line is no more than `CAPTION_LINE_SHARE` of the window's height,
 *
 * at most `CAPTION_MAX_STEP`, and never below 11 px. Departure Mono advances 7/11 of its size and is
 * 13/11 of it tall at the chrome's line height; the tracking is a whole pixel count, so every glyph
 * stays on whole pixels. The measure is at most `CAPTION_MEASURE` characters (a wide window reads
 * as lines, not one ribbon).
 *
 * What it gives, in the window's CSS px (device px: the window cancels the OS scale), with the page's
 * 10-pixel padding: 320 → 11 px; 400 and 480 → 22 px; 640 → 33 px; 720×1280 portrait → 44 px;
 * 1920×1080 → 55 px; 1600 → 66 px (test/holo-caption.test.ts).
 */
export interface CaptionType {
  /** Font size, CSS px: 11 × step. */
  size: number;
  /** Line height, CSS px: 13 × step. */
  line: number;
  /** The caption's own pixel (its ring, its entrance offsets, the word's bar): whole px, at least 1. */
  unit: number;
  /** Letter-spacing, whole px. */
  track: number;
  /** Characters on one line at the measure. */
  chars: number;
  /** The widest the caption runs, CSS px. */
  measure: number;
}

/** 66 px: the largest caption step. */
export const CAPTION_MAX_STEP = 6;
/** The longest line, in characters, before the caption wraps however wide the window is. */
export const CAPTION_MEASURE = 40;
/** A long spoken line, in characters: a conversational reply is trimmed to one or two sentences. */
export const CAPTION_LONG_LINE = 120;
/** How much of the window's height such a line may rise over the stage. */
export const CAPTION_RISE = 0.35;
/** One caption line's largest share of the window's height. */
export const CAPTION_LINE_SHARE = 1 / 14;

function captionStep(k: number, chars: number): CaptionType {
  const track = Math.floor(k / 2);
  return { size: 11 * k, line: 13 * k, unit: Math.max(1, Math.floor(k / 2)), track, chars, measure: chars * (7 * k + track) };
}

/**
 * The caption's type for a caption box `width` CSS px wide in a window `height` CSS px tall. Pure;
 * the page measures the stage's width (the content width) and passes the window's height.
 */
export function captionTypeFor(width: number, height: number): CaptionType {
  const w = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  const h = Number.isFinite(height) ? Math.max(0, Math.floor(height)) : 0;
  const charsAt = (k: number): number => Math.max(1, Math.min(CAPTION_MEASURE, Math.floor(w / (7 * k + Math.floor(k / 2)))));
  let best = 1;
  for (let k = 2; k <= CAPTION_MAX_STEP; k++) {
    const chars = charsAt(k);
    const line = 13 * k;
    // Both bounds only tighten as the step grows, so the first step that fails ends the search.
    if (line > h * CAPTION_LINE_SHARE) break;
    if (Math.ceil(CAPTION_LONG_LINE / chars) * line > h * CAPTION_RISE) break;
    best = k;
  }
  return captionStep(best, charsAt(best));
}
