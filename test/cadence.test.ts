import { describe, expect, it } from 'vitest';
import {
  LEAD_KEEP_MS,
  PAUSE_MS,
  SIDECAR_GAP_MS,
  TAIL_KEEP_MS,
  cadencePlan,
  densityFactor,
  isPhraseStyle,
  phrasePadMs,
  phraseSpeed,
  shapeWav,
  splitSentences,
  styleOfText
} from '../packages/shared/cadence.js';
import { pronounce } from '../packages/shared/pronounce.js';
import { decodeWav } from '../packages/shared/aiff.js';
import { normaliseProfile } from '../packages/shared/speech.js';

/** Every phrase is a slice of the line, in order, and nothing is lost between them. */
function covers(text: string, plan: ReturnType<typeof cadencePlan>): void {
  let at = 0;
  for (const p of plan) {
    expect(p.start).toBeGreaterThanOrEqual(at);
    expect(text.slice(at, p.start).trim()).toBe('');
    expect(text.slice(p.start, p.start + p.text.length)).toBe(p.text);
    at = p.start + p.text.length;
  }
  expect(text.slice(at).trim()).toBe('');
}

describe('sentences', () => {
  it('splits at sentence ends, not at decimals, abbreviations or file names', () => {
    expect(splitSentences('Very well, sir. The board is green.')).toEqual(['Very well, sir.', 'The board is green.']);
    expect(splitSentences('It took 4.2 s, e.g. longer than speech.ts said. Fine then.')).toEqual(['It took 4.2 s, e.g. longer than speech.ts said.', 'Fine then.']);
    expect(splitSentences('Is it on two? It is.')).toEqual(['Is it on two?', 'It is.']);
    expect(splitSentences('Mr. Stark is out.')).toEqual(['Mr. Stark is out.']);
  });

  it('knows a question and an exclamation by their last mark', () => {
    expect(styleOfText('Shall I open it?')).toBe('question');
    expect(styleOfText('Shall I open it?"')).toBe('question');
    expect(styleOfText('Open it!')).toBe('exclaim');
    expect(styleOfText('Open it.')).toBe('statement');
    expect(styleOfText('Open it')).toBe('statement');
    expect(isPhraseStyle('question')).toBe(true);
    expect(isPhraseStyle('shout')).toBe(false);
  });
});

describe('the cadence plan', () => {
  it('leaves a short line as one phrase with no pause after it', () => {
    const plan = cadencePlan('Very well, sir.');
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ text: 'Very well, sir.', start: 0, style: 'statement', pauseMs: 0 });
  });

  it('speaks a question as a question', () => {
    const plan = cadencePlan('Shall I open Firefox on the second monitor?');
    expect(plan).toHaveLength(1);
    expect(plan[0]!.style).toBe('question');
  });

  it('gives each sentence its own phrase, a real pause between, and none after the last', () => {
    const text = 'The board shows twelve nodes in the root room. Two Claude Code sessions are running. Shall I open one of them?';
    const plan = cadencePlan(text);
    covers(text, plan);
    expect(plan.map((p) => p.end)).toEqual(['sentence', 'sentence', 'question']);
    expect(plan.map((p) => p.style)).toEqual(['statement', 'statement', 'question']);
    for (const p of plan.slice(0, -1)) {
      expect(p.pauseMs).toBeGreaterThanOrEqual(PAUSE_MS.sentence * 0.85);
      expect(p.pauseMs).toBeLessThanOrEqual(PAUSE_MS.sentence * 1.15);
    }
    expect(plan.at(-1)!.pauseMs).toBe(0);
  });

  it('splits a long sentence at a clause, but never leaves a scrap', () => {
    const text = 'The build finished in four seconds, and every test passed on the first run.';
    const plan = cadencePlan(text);
    covers(text, plan);
    expect(plan.map((p) => p.text)).toEqual(['The build finished in four seconds,', 'and every test passed on the first run.']);
    expect(plan[0]!.end).toBe('comma');
    expect(plan[0]!.pauseMs).toBeLessThan(PAUSE_MS.sentence);
    // A clause runs on a little quicker; the sentence's last phrase settles.
    expect(plan[0]!.speed).toBeGreaterThan(plan[1]!.speed);
    // "…, sir." is not a phrase of its own.
    expect(cadencePlan('The build finished in four seconds and every test passed, sir.')).toHaveLength(1);
  });

  it('splits at a dash, a semicolon and a colon', () => {
    expect(cadencePlan('The server is warm and the profile is loaded — the first line will be fast.').map((p) => p.end)).toEqual(['dash', 'sentence']);
    expect(cadencePlan('The server is warm and the profile is loaded; the first line will be fast.').map((p) => p.end)).toEqual(['semicolon', 'sentence']);
    expect(cadencePlan('There is one thing left to decide here: which monitor gets the browser.').map((p) => p.end)).toEqual(['colon', 'sentence']);
  });

  it('keeps a list together, and a number with its comma', () => {
    const list = cadencePlan('Firefox, Notepad, Word, and Excel are open on the second monitor now.');
    expect(list).toHaveLength(1);
    expect(list[0]!.list).toBe(true);
    expect(cadencePlan('The release was planned for December 5, 2026 at the very earliest, assuming the tests pass.').map((p) => p.text))
      .toEqual(['The release was planned for December 5, 2026 at the very earliest,', 'assuming the tests pass.']);
  });

  it('folds a sentence too short to synthesise well into its neighbour', () => {
    const plan = cadencePlan('No. The build failed on the same target as last week.');
    expect(plan).toHaveLength(1);
    const tail = cadencePlan('The build failed on the same target as last week. Again.');
    expect(tail).toHaveLength(1);
    expect(tail[0]!.text).toBe('The build failed on the same target as last week. Again.');
  });

  it('splits only at sentences when asked to', () => {
    const plan = cadencePlan('The build finished in four seconds, and every test passed on the first run. Shall I push it?', { granularity: 'sentence' });
    expect(plan.map((p) => p.end)).toEqual(['sentence', 'question']);
  });

  it('varies a little, the same way every time for the same words', () => {
    const text = 'The queue is empty and the scheduler is asleep. The journal is written and the lights are yours. Nothing else is running tonight. The board is green.';
    const a = cadencePlan(text);
    expect(cadencePlan(text)).toEqual(a);
    const gaps = a.slice(0, -1).map((p) => p.pauseMs);
    expect(new Set(gaps).size).toBeGreaterThan(1);
    const speeds = a.map((p) => p.speed);
    expect(new Set(speeds).size).toBeGreaterThan(1);
    for (const s of speeds) {
      expect(s).toBeGreaterThanOrEqual(0.88);
      expect(s).toBeLessThanOrEqual(1.12);
      expect(Math.round(s * 100) / 100).toBe(s);
    }
    for (const g of gaps) expect(g % 10).toBe(0);
  });

  it('pauses longer for a question than for a comma', () => {
    expect(PAUSE_MS.question).toBeGreaterThan(PAUSE_MS.sentence);
    expect(PAUSE_MS.sentence).toBeGreaterThan(PAUSE_MS.comma);
    expect(PAUSE_MS.dash).toBeGreaterThan(PAUSE_MS.comma);
  });

  it('is empty for nothing', () => {
    expect(cadencePlan('')).toEqual([]);
    expect(cadencePlan('   ')).toEqual([]);
  });
});

describe('William, 2026-12-05: a name is never rushed', () => {
  it('keeps "AE-Phantom_Suite" inside its sentence and does not speed it up', () => {
    const text = 'PHANTOM DIRECTOR is working on AE-Phantom_Suite, sir.';
    const plan = cadencePlan(text);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.text).toBe(text);
    expect(plan[0]!.speed).toBeLessThanOrEqual(1);
    const spoken = pronounce(text).text;
    expect(spoken).toBe('Phantom Director is working on After Effects Phantom Suite, sir.');
    expect(phraseSpeed(plan[0]!, spoken)).toBeLessThanOrEqual(plan[0]!.speed);
  });

  it('never makes a phrase of a name alone, as a sentence or as a clause', () => {
    expect(cadencePlan('Phantom Suite. The director has three open requests waiting for you.')).toHaveLength(1);
    expect(cadencePlan('The director has three open requests waiting for you. Phantom Suite.')).toHaveLength(1);
    expect(cadencePlan('On the After Effects Phantom Suite, the director has three open requests waiting.')).toHaveLength(1);
  });

  it('gives a clause with a name in it its sentence’s pace, not the quicker pace of a clause', () => {
    const plan = cadencePlan('The director is working on the After Effects Phantom Suite, and the researcher is reading the digest.');
    expect(plan).toHaveLength(2);
    expect(plan[0]!.name).toBe(true);
    expect(plan[0]!.speed).toBeLessThanOrEqual(1);
  });

  it('slows a phrase dense with spelled letters, and never speeds one', () => {
    expect(densityFactor('F five T T S on the R T X')).toBeLessThan(1);
    expect(densityFactor('F five T T S on the R T X')).toBeGreaterThanOrEqual(0.85);
    expect(densityFactor('The board is green and nothing is on fire.')).toBe(1);
    expect(densityFactor('')).toBe(1);
    const p = cadencePlan('Restart the F5-TTS server on the RTX now.')[0]!;
    expect(phraseSpeed(p, pronounce(p.text).text)).toBeLessThan(p.speed);
  });
});

/* ── the silence between phrases ── */

function wav(parts: { ms: number; amp: number }[], rate = 24_000, bits = 16): Uint8Array {
  const samples: number[] = [];
  for (const part of parts) {
    const n = Math.round((rate * part.ms) / 1000);
    for (let i = 0; i < n; i++) samples.push(part.amp * Math.sin((2 * Math.PI * 220 * i) / rate));
  }
  const bytesPer = bits / 8;
  const out = new Uint8Array(44 + samples.length * bytesPer);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string): void => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  ascii(0, 'RIFF'); v.setUint32(4, 36 + samples.length * bytesPer, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * bytesPer, true); v.setUint16(32, bytesPer, true); v.setUint16(34, bits, true);
  ascii(36, 'data'); v.setUint32(40, samples.length * bytesPer, true);
  samples.forEach((s, i) => {
    if (bits === 16) v.setInt16(44 + i * 2, Math.round(s * 32767), true);
    else out[44 + i] = Math.round(s * 127 + 128);
  });
  return out;
}

describe('shaping a phrase’s audio', () => {
  it('trims the silence the model left and adds the pause asked for', () => {
    const input = wav([{ ms: 200, amp: 0 }, { ms: 500, amp: 0.3 }, { ms: 300, amp: 0 }]);
    const out = shapeWav(input, { padMs: 100 });
    const audio = decodeWav(out);
    const ms = (audio.samples.length / audio.sampleRate) * 1000;
    // 40 kept before, 500 of voice, 80 kept after, 100 of pause; a 10 ms window either way.
    expect(ms).toBeGreaterThan(LEAD_KEEP_MS + 500 + TAIL_KEEP_MS + 100 - 25);
    expect(ms).toBeLessThan(LEAD_KEEP_MS + 500 + TAIL_KEEP_MS + 100 + 25);
    // A canonical 44-byte header whose sizes agree with the file: the sidecar times the line from them.
    const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(v.getUint32(40, true)).toBe(out.byteLength - 44);
    expect(v.getUint32(4, true)).toBe(out.byteLength - 8);
    // The last 100 ms are digital silence.
    const tail = audio.samples.subarray(audio.samples.length - 2400);
    expect(Math.max(...Array.from(tail, Math.abs))).toBe(0);
  });

  it('keeps a quiet ending above the floor', () => {
    const input = wav([{ ms: 400, amp: 0.3 }, { ms: 150, amp: 0.01 }, { ms: 300, amp: 0 }]);
    const audio = decodeWav(shapeWav(input, { padMs: 0 }));
    const ms = (audio.samples.length / audio.sampleRate) * 1000;
    expect(ms).toBeGreaterThan(400 + 150 + TAIL_KEEP_MS - 25);
  });

  it('hands back anything it cannot read, unchanged', () => {
    const eight = wav([{ ms: 100, amp: 0.3 }], 16_000, 8);
    expect(shapeWav(eight, { padMs: 100 })).toBe(eight);
    const junk = new Uint8Array([1, 2, 3, 4]);
    expect(shapeWav(junk, { padMs: 100 })).toBe(junk);
  });

  it('pads silence in, silence out', () => {
    const silent = wav([{ ms: 300, amp: 0 }]);
    const audio = decodeWav(shapeWav(silent, { padMs: 50 }));
    expect(audio.samples.length).toBe(Math.round(24_000 * 0.35));
  });

  it('counts the sidecar’s own gap and the kept edges against the pause', () => {
    expect(phrasePadMs(0)).toBe(0);
    expect(phrasePadMs(PAUSE_MS.comma)).toBe(Math.max(0, PAUSE_MS.comma - SIDECAR_GAP_MS - LEAD_KEEP_MS - TAIL_KEEP_MS));
    expect(phrasePadMs(500)).toBe(500 - SIDECAR_GAP_MS - LEAD_KEEP_MS - TAIL_KEEP_MS);
  });
});

describe('profile lines carry a style, and nothing else is lost', () => {
  it('keeps a valid style on a line, drops an invalid one, and keeps the fine-tune', () => {
    const raw = {
      name: 'jarvis',
      lines: [
        { id: 'l01', text: 'x', file: 'line-l01.wav', ms: 4000, recordedAt: '2026-01-01', style: 'question' },
        { id: 'l02', text: 'y', file: 'line-l02.wav', ms: 4000, recordedAt: '2026-01-01', style: 'shout' },
        { id: 'import-01', text: 'Shall we?', file: 'line-import-01.wav', ms: 3000, recordedAt: null, source: 'imported', style: 'question' }
      ],
      trained: null,
      server: 'http://127.0.0.1:47832',
      finetune: { ckpt: 'C:/x/model_1500_pruned.pt', vocab: 'C:/x/vocab.txt', use_ema: false, applied: '2026-09-26' }
    };
    const p = normaliseProfile(raw, 'jarvis', 'http://127.0.0.1:47832');
    expect(p.lines.find((l) => l.id === 'l01')!.style).toBe('question');
    expect(p.lines.find((l) => l.id === 'l02')!.style).toBeUndefined();
    expect(p.lines.find((l) => l.id === 'import-01')!.style).toBe('question');
    expect(p.finetune).toEqual(raw.finetune);
    expect(normaliseProfile({ ...raw, finetune: 'nope' }, 'jarvis', '').finetune).toBeUndefined();
  });
});
