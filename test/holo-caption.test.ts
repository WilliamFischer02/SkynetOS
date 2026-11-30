import { describe, expect, it } from 'vitest';
import {
  CAPTION_LINE_SHARE,
  CAPTION_LONG_LINE,
  CAPTION_MAX_STEP,
  CAPTION_MEASURE,
  CAPTION_RISE,
  DEFAULT_MS_PER_SYLLABLE,
  SNAP_MS,
  captionSpans,
  captionTypeFor,
  captionWords,
  estimateOnsets,
  pauseAfter,
  revealAt,
  spansFromMarks,
  spokenCaptionShows,
  syllables,
  timedSpans,
  wordAt,
  wordOnsetsFromLevels
} from '../packages/shared/holo-caption.js';
import { LEVEL_BANDS, LEVEL_HOP_MS, type AudioLevels } from '../packages/shared/speech-levels.js';
import type { SpeechWord } from '../packages/shared/speech.js';

const LINE = 'Done, sir. Firefox is on the left monitor.';

/**
 * A normalised levels timeline (as `normaliseTimeline` leaves it) for words spoken at known times:
 * the onset frame at 0.45, the body at 0.8, and, when the next word follows without a pause, a dip
 * to 0.25 between them. Everything else is silence. Frames every LEVEL_HOP_MS, as `analyseTimeline`.
 */
function spoken(words: { at: number; to: number; joined?: boolean }[], durationMs: number): AudioLevels[] {
  const level = (t: number): number => {
    for (let k = 0; k < words.length; k++) {
      const w = words[k]!;
      if (t === w.at) return 0.45;
      if (t > w.at && t < w.to) return 0.8;
      const next = words[k + 1];
      if (next?.joined && t >= w.to && t < next.at) return 0.25;
    }
    return 0;
  };
  const out: AudioLevels[] = [];
  for (let i = 0; i * LEVEL_HOP_MS < durationMs; i++) {
    const t = Math.round(i * LEVEL_HOP_MS);
    const rms = level(t);
    out.push({ t, bands: new Array<number>(LEVEL_BANDS).fill(rms), rms });
  }
  return out;
}

/** The line above, said with a pause at the comma and a longer one at the full stop. Frame-aligned. */
const F = (frame: number): number => frame * LEVEL_HOP_MS;
const SAID = [
  { at: F(7), to: F(15) }, // Done,   then 198 ms of silence
  { at: F(21), to: F(28) }, // sir.   then 330 ms of silence
  { at: F(38), to: F(53) }, // Firefox
  { at: F(54), to: F(58), joined: true }, // is
  { at: F(59), to: F(63), joined: true }, // on
  { at: F(64), to: F(68), joined: true }, // the
  { at: F(69), to: F(75), joined: true }, // left
  { at: F(76), to: F(94), joined: true } // monitor.
];
const TIMELINE = spoken(SAID, 3400);

describe('captionWords', () => {
  it('splits on whitespace and keeps where each word sits in the line', () => {
    const words = captionWords(LINE);
    expect(words.map((w) => w.text)).toEqual(['Done,', 'sir.', 'Firefox', 'is', 'on', 'the', 'left', 'monitor.']);
    for (const w of words) expect(LINE.slice(w.position, w.position + w.length)).toBe(w.text);
    expect(captionWords('  two   spaces ').map((w) => [w.text, w.position])).toEqual([['two', 2], ['spaces', 8]]);
    expect(captionWords('')).toEqual([]);
  });

  it('weighs a word by its syllables and the pause its punctuation asks for', () => {
    const words = captionWords(LINE);
    expect(words.map((w) => w.pause)).toEqual([1, 2, 0, 0, 0, 0, 0, 2]);
    expect(words.every((w) => w.syllables >= 1)).toBe(true);
  });
});

describe('syllables and pauses', () => {
  it('counts vowel groups, less a silent e, -es and -ed', () => {
    expect(syllables('monitor')).toBe(3);
    expect(syllables('the')).toBe(1);
    expect(syllables('Done,')).toBe(1);
    expect(syllables('started')).toBe(2);
    expect(syllables('opened')).toBe(2);
    expect(syllables('moment')).toBe(2);
    expect(syllables('don’t')).toBe(1);
  });

  it('counts digits, and nothing for bare punctuation', () => {
    expect(syllables('1500')).toBe(6);
    expect(syllables('2')).toBeGreaterThanOrEqual(1);
    expect(syllables('—')).toBe(0);
    expect(syllables('...')).toBe(0);
  });

  it('reads the pause from trailing punctuation, through closing quotes', () => {
    expect(pauseAfter('sir.')).toBe(2);
    expect(pauseAfter('ready?”')).toBe(2);
    expect(pauseAfter('Done,')).toBe(1);
    expect(pauseAfter('then—')).toBe(1.5);
    expect(pauseAfter('—')).toBe(1.5);
    expect(pauseAfter('e.g.,')).toBe(1);
    expect(pauseAfter('word')).toBe(0);
  });
});

describe('wordAt', () => {
  it('finds the word a character offset falls in, or the next one', () => {
    const words = captionWords(LINE);
    expect(wordAt(words, 0)).toBe(0);
    expect(wordAt(words, 3)).toBe(0);
    expect(wordAt(words, 5)).toBe(1); // the space after "Done,"
    expect(wordAt(words, LINE.indexOf('Firefox'))).toBe(2);
    expect(wordAt(words, LINE.length + 5)).toBe(-1);
  });
});

describe('timedSpans', () => {
  it('reveals at a speaking rate, pauses between words', () => {
    const words = captionWords('Done, sir.');
    const spans = timedSpans(words, 200);
    expect(spans[0]).toEqual({ start: 0, end: 200 });
    // "Done," is one syllable and a comma's pause: "sir." starts 400 ms in.
    expect(spans[1]).toEqual({ start: 400, end: 600 });
  });

  it('falls back to the default rate on nonsense', () => {
    const spans = timedSpans(captionWords('one two'), Number.NaN);
    expect(spans[1]!.start).toBe(DEFAULT_MS_PER_SYLLABLE);
  });
});

describe('revealAt', () => {
  const spans = [{ start: 100, end: 300 }, { start: 400, end: 500 }, { start: Infinity, end: Infinity }];

  it('shows nothing before the first word', () => {
    expect(revealAt(spans, 50)).toEqual({ revealed: 0, current: -1, progress: 0 });
    expect(revealAt([], 1000)).toEqual({ revealed: 0, current: -1, progress: 0 });
  });

  it('says which word is being said and how far through it', () => {
    expect(revealAt(spans, 200)).toEqual({ revealed: 1, current: 0, progress: 0.5 });
    expect(revealAt(spans, 350)).toEqual({ revealed: 1, current: 0, progress: 1 });
    expect(revealAt(spans, 400)).toEqual({ revealed: 2, current: 1, progress: 0 });
  });

  it('never shows a word that has no time yet', () => {
    expect(revealAt(spans, 1e9).revealed).toBe(2);
    expect(revealAt(spans, Infinity).revealed).toBe(2);
    expect(revealAt(spans, Number.NaN).revealed).toBe(0);
  });

  it('counts a zero-length word as said', () => {
    expect(revealAt([{ start: 0, end: 0 }], 0)).toEqual({ revealed: 1, current: 0, progress: 1 });
  });
});

describe('spansFromMarks: the sidecar, live', () => {
  const words = captionWords(LINE);
  const mark = (i: number, at: number): SpeechWord => ({ at, position: words[i]!.position, length: words[i]!.length });

  it('times each reported word and leaves the rest unknown', () => {
    const spans = spansFromMarks(words, [mark(0, 40), mark(1, 520)], { complete: false });
    expect(spans[0]!.start).toBe(40);
    expect(spans[1]!.start).toBe(520);
    for (let i = 2; i < words.length; i++) expect(spans[i]!.start).toBe(Infinity);
    // The current word's end follows the line's own rate, so its bar fills in time.
    expect(Number.isFinite(spans[1]!.end)).toBe(true);
    expect(spans[1]!.end).toBeGreaterThan(520);
    expect(revealAt(spans, 600)).toMatchObject({ revealed: 2, current: 1 });
  });

  it('places an unreported word between its neighbours, and one before the first', () => {
    const spans = spansFromMarks(words, [mark(1, 500), mark(3, 1500)], { complete: false });
    expect(spans[0]!.start).toBeGreaterThanOrEqual(0);
    expect(spans[0]!.start).toBeLessThan(500);
    expect(spans[2]!.start).toBeGreaterThan(500);
    expect(spans[2]!.start).toBeLessThan(1500);
  });

  it('maps a boundary that lands on a space to the next word, and ignores one that goes backwards', () => {
    const spans = spansFromMarks(words, [
      { at: 10, position: 0, length: 5 },
      { at: 400, position: 5, length: 1 }, // the space: "sir."
      { at: 450, position: 0, length: 5 } // "Done," again: ignored
    ], { complete: false });
    expect(spans[0]!.start).toBe(10);
    expect(spans[1]!.start).toBe(400);
    expect(spans[2]!.start).toBe(Infinity);
  });

  it('never lets a start go backwards in time', () => {
    const spans = spansFromMarks(words, [mark(0, 300), mark(1, 100)], { complete: false });
    expect(spans[1]!.start).toBeGreaterThanOrEqual(spans[0]!.start);
  });

  it('with no boundary yet shows nothing, unless the line is complete', () => {
    expect(spansFromMarks(words, [], { complete: false }).every((s) => s.start === Infinity)).toBe(true);
    expect(spansFromMarks(words, undefined, { complete: true })).toEqual(timedSpans(words));
  });
});

describe('spansFromMarks: a complete line', () => {
  it('follows the line at its own rate after the last onset', () => {
    const words = captionWords('one two three four');
    const marks: SpeechWord[] = [{ at: 0, position: 0, length: 3 }, { at: 300, position: 4, length: 3 }];
    const spans = spansFromMarks(words, marks, { complete: true });
    expect(spans.map((s) => s.start)).toEqual([0, 300, 600, 900]);
  });
});

describe('estimateOnsets: the server backends, from the levels', () => {
  const words = captionWords(LINE);

  it('finds every onset of a line said with pauses, to the frame', () => {
    const onsets = estimateOnsets(words, TIMELINE, 3400);
    expect(onsets).toEqual(SAID.map((w) => w.at));
  });

  it('skips the silence before the first word', () => {
    const onsets = estimateOnsets(words, TIMELINE, 3400);
    expect(onsets[0]).toBe(F(7));
  });

  it('keeps the syllable estimate, in order, where there is no rise to land on', () => {
    // A timeline with no rises at all inside the phrase: one flat block of speech.
    const flat = spoken([{ at: F(3), to: F(60) }], 2100);
    const line = captionWords('one two three four five six');
    const onsets = estimateOnsets(line, flat, 2100);
    expect(onsets[0]).toBe(F(3));
    for (let i = 1; i < onsets.length; i++) expect(onsets[i]!).toBeGreaterThan(onsets[i - 1]!);
    expect(onsets[onsets.length - 1]!).toBeLessThan(F(60));
  });

  it('shares a silent clip out by syllables over its length', () => {
    const silent = spoken([], 1000);
    const onsets = estimateOnsets(captionWords('one two'), silent, 1000);
    expect(onsets[0]).toBe(0);
    expect(onsets[1]).toBeGreaterThan(0);
    expect(onsets[1]).toBeLessThanOrEqual(1000);
    expect(estimateOnsets([], TIMELINE)).toEqual([]);
  });

  it('keeps onsets in order and inside the clip on a noisy timeline', () => {
    // A deterministic jumble of loud and quiet frames.
    let seed = 7;
    const rand = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const noisy: AudioLevels[] = [];
    for (let i = 0; i < 120; i++) {
      const rms = rand() < 0.3 ? 0 : rand();
      noisy.push({ t: Math.round(i * LEVEL_HOP_MS), bands: new Array<number>(LEVEL_BANDS).fill(rms), rms });
    }
    const line = captionWords('Right — that is done, sir. The second monitor, as before.');
    const onsets = estimateOnsets(line, noisy);
    expect(onsets).toHaveLength(line.length);
    for (let i = 1; i < onsets.length; i++) expect(onsets[i]!).toBeGreaterThanOrEqual(onsets[i - 1]!);
    for (const o of onsets) {
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o).toBeLessThanOrEqual(120 * LEVEL_HOP_MS);
    }
  });

  it('gives bare punctuation a time between its neighbours', () => {
    const line = captionWords('Right — done.');
    const said = spoken([{ at: F(3), to: F(12) }, { at: F(20), to: F(30) }], 1200);
    const onsets = estimateOnsets(line, said, 1200);
    expect(onsets[1]!).toBeGreaterThanOrEqual(onsets[0]!);
    expect(onsets[2]!).toBeGreaterThanOrEqual(onsets[1]!);
    expect(onsets[2]).toBe(F(20));
  });

  it('snaps to a rise within ±SNAP_MS, and to none further away', () => {
    expect(SNAP_MS).toBe(120);
    const line = captionWords('one two');
    // One voiced stretch, 99..1320 ms: "two" is estimated half way, at 709.5 ms.
    const near = spoken([{ at: F(3), to: F(24) }, { at: F(25), to: F(40), joined: true }], 1400);
    const far = spoken([{ at: F(3), to: F(26) }, { at: F(26), to: F(40), joined: true }], 1400);
    // A rise at 825 ms (115.5 ms away) is taken; one at 858 ms (148.5 ms away) is not.
    expect(estimateOnsets(line, near, 1400)[1]).toBe(F(25));
    expect(estimateOnsets(line, far, 1400)[1]).toBeCloseTo(709.5, 6);
  });
});

describe('wordOnsetsFromLevels: what main sends', () => {
  it('is every word with its onset and its place in the line, in whole ms', () => {
    const marks = wordOnsetsFromLevels(LINE, TIMELINE);
    const words = captionWords(LINE);
    expect(marks.map((m) => m.position)).toEqual(words.map((w) => w.position));
    expect(marks.map((m) => m.length)).toEqual(words.map((w) => w.length));
    expect(marks.map((m) => m.at)).toEqual(SAID.map((w) => w.at));
    for (const m of marks) expect(Number.isInteger(m.at)).toBe(true);
  });

  it('round-trips into the window: each word shows at its onset', () => {
    const words = captionWords(LINE);
    const spans = captionSpans(words, { via: 'server', words: wordOnsetsFromLevels(LINE, TIMELINE) });
    expect(revealAt(spans, F(21) - 1).revealed).toBe(1);
    expect(revealAt(spans, F(21)).revealed).toBe(2);
    expect(revealAt(spans, F(76)).revealed).toBe(8);
  });
});

describe('captionSpans: which timing the window uses', () => {
  const words = captionWords('one two three');

  it('takes a server line whole', () => {
    const marks: SpeechWord[] = [{ at: 0, position: 0, length: 3 }, { at: 250, position: 4, length: 3 }, { at: 500, position: 8, length: 5 }];
    expect(captionSpans(words, { via: 'server', words: marks }).map((s) => s.start)).toEqual([0, 250, 500]);
  });

  it('waits for Windows voice to say each word', () => {
    expect(captionSpans(words, { via: 'sapi', words: [] }).every((s) => s.start === Infinity)).toBe(true);
    const one = captionSpans(words, { via: 'sapi', words: [{ at: 30, position: 0, length: 3 }] });
    expect(one[0]!.start).toBe(30);
    expect(one[1]!.start).toBe(Infinity);
  });

  it('times the reveal when nothing reports words: an older main, an unanalysed WAV, an overdue first word', () => {
    expect(captionSpans(words, { via: 'sapi' })).toEqual(timedSpans(words));
    expect(captionSpans(words, { via: 'server' })).toEqual(timedSpans(words));
    expect(captionSpans(words, {})).toEqual(timedSpans(words));
    expect(captionSpans(words, { via: 'sapi', words: [] }, { overdue: true })).toEqual(timedSpans(words));
  });
});

describe('spokenCaptionShows', () => {
  const turn = (phase: 'idle' | 'speaking' | 'done' | 'acting' | 'failed' | 'listening' | 'waiting', mic: 'closed' | 'open' = 'closed') => ({ phase, mic });

  it('takes the caption while the line is the caption', () => {
    expect(spokenCaptionShows({ turn: turn('speaking'), speaking: true, via: 'server', streamMode: false })).toBe(true);
    expect(spokenCaptionShows({ turn: null, speaking: true, via: 'sapi', streamMode: false })).toBe(true);
    expect(spokenCaptionShows({ turn: turn('idle'), speaking: true, via: 'sapi', streamMode: false })).toBe(true);
  });

  it('leaves the caption alone where it says something else', () => {
    expect(spokenCaptionShows({ turn: turn('failed'), speaking: true, via: 'sapi', streamMode: false })).toBe(false);
    expect(spokenCaptionShows({ turn: turn('listening', 'open'), speaking: true, via: 'sapi', streamMode: false })).toBe(false);
    expect(spokenCaptionShows({ turn: turn('idle', 'open'), speaking: true, via: 'sapi', streamMode: false })).toBe(false);
    expect(spokenCaptionShows({ turn: turn('acting'), speaking: false, via: 'sapi', streamMode: false })).toBe(false);
    expect(spokenCaptionShows({ turn: turn('waiting'), speaking: false, via: 'sapi', streamMode: false })).toBe(false);
  });

  it('lingers after the line only when the turn has nothing else to say', () => {
    expect(spokenCaptionShows({ turn: turn('done'), speaking: false, via: 'server', streamMode: false })).toBe(true);
    expect(spokenCaptionShows({ turn: turn('idle'), speaking: false, via: 'server', streamMode: false })).toBe(true);
  });

  it('never prints in stream mode, and never for a recording played back', () => {
    expect(spokenCaptionShows({ turn: turn('speaking'), speaking: true, via: 'server', streamMode: true })).toBe(false);
    expect(spokenCaptionShows({ turn: null, speaking: true, via: 'recording', streamMode: false })).toBe(false);
  });
});

/*
 * The caption's size (the chrome, 2026-11-11): readable across a room, and still the globe in view.
 * `captionTypeFor` takes the caption box's width (the stage: the window less 10 px of padding and a
 * 1 px border each side, x the chrome scale) and the window's height.
 */
describe('captionTypeFor: the caption reads across a room and leaves the globe', () => {
  const box = (w: number, scale: number): number => w - 2 * 11 * scale;

  it('steps with the window: 11 px at 320, 22 at 400 and 480, 33 at 640, 44 in a 720 x 1280 portrait, 55 at 1920 x 1080, 66 at 1600', () => {
    expect(captionTypeFor(box(320, 1), 320).size).toBe(11);
    expect(captionTypeFor(box(400, 1), 400).size).toBe(22);
    expect(captionTypeFor(box(480, 1), 480).size).toBe(22);
    expect(captionTypeFor(box(640, 2), 640).size).toBe(33);
    expect(captionTypeFor(box(720, 2), 1280).size).toBe(44);
    expect(captionTypeFor(box(1920, 2), 1080).size).toBe(55);
    expect(captionTypeFor(box(1600, 3), 1600).size).toBe(66);
  });

  it('is always Departure Mono on one of its exact sizes, in whole pixels', () => {
    for (const w of [320, 360, 400, 480, 560, 640, 720, 960, 1080, 1280, 1600, 1920]) {
      for (const h of [320, 480, 720, 1080, 1280, 1600]) {
        const t = captionTypeFor(w, h);
        const k = t.size / 11;
        expect(Number.isInteger(k), `${w}x${h}`).toBe(true);
        expect(k).toBeGreaterThanOrEqual(1);
        expect(k).toBeLessThanOrEqual(CAPTION_MAX_STEP);
        expect(t.line).toBe(13 * k);
        for (const v of [t.size, t.line, t.unit, t.track, t.measure]) expect(Number.isInteger(v), `${w}x${h}`).toBe(true);
        expect(t.unit).toBeGreaterThanOrEqual(1);
        expect(t.chars).toBeLessThanOrEqual(CAPTION_MEASURE);
        // The measure is whole characters at the face's 7/11 advance plus the tracking, and fits the box.
        expect(t.measure).toBe(t.chars * (7 * k + t.track));
        if (k > 1) expect(t.measure).toBeLessThanOrEqual(w);
      }
    }
  });

  it('above 11 px, a long spoken line rises no more than its share of the window, and one line is a small share', () => {
    for (const [w, h] of [[400, 400], [480, 480], [640, 640], [720, 1280], [960, 960], [1920, 1080], [1600, 1600], [1280, 720]] as const) {
      const t = captionTypeFor(w, h);
      if (t.size === 11) continue;
      expect(t.line, `${w}x${h}`).toBeLessThanOrEqual(h * CAPTION_LINE_SHARE);
      expect(Math.ceil(CAPTION_LONG_LINE / t.chars) * t.line, `${w}x${h}`).toBeLessThanOrEqual(h * CAPTION_RISE);
    }
  });

  it('never grows when the window shrinks', () => {
    let last = Infinity;
    for (let side = 1600; side >= 320; side -= 40) {
      const t = captionTypeFor(side - 22, side);
      expect(t.size, String(side)).toBeLessThanOrEqual(last);
      last = t.size;
    }
  });

  it('holds a wide window to 40 characters a line', () => {
    const t = captionTypeFor(box(1920, 2), 1080);
    expect(t.chars).toBe(CAPTION_MEASURE);
    expect(t.measure).toBeLessThan(box(1920, 2));
  });

  it('treats a nonsense size as the smallest caption', () => {
    expect(captionTypeFor(Number.NaN, 900).size).toBe(11);
    expect(captionTypeFor(900, Number.NaN).size).toBe(11);
    expect(captionTypeFor(0, 0).size).toBe(11);
  });
});
