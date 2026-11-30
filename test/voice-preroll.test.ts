/**
 * The pre-roll ring and the capture core (2026-11-11, William: "scrub back when the capture started
 * late"), on synthetic audio. Turns 4 and 5 that evening heard only "so": the microphone opened
 * after he had begun, and the floor was measured on his voice. These hold that a sentence under way
 * when the capture began is heard from its start, that what was heard only before it (the wake
 * phrase and a pause) is not called the sentence, and that with no pre-roll the capture computes
 * byte for byte what the capture window computed before.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENDPOINT,
  DEFAULT_PRE_ROLL_MS,
  END_SILENCE_MS_STREAMING,
  PRE_ROLL_AFTER_SPEECH_MS,
  PRE_ROLL_MAX_MS,
  TARGET_RATE,
  afterWakePhrase,
  clampPreRollMs,
  createEndpointer,
  createResampler,
  createRing,
  createSentenceCapture,
  cutOffSign,
  downsample,
  encodeWav,
  pcm16,
  preRollFor,
  rms,
  type EndpointConfig
} from '@shared/voice-capture.js';
import { DEFAULT_VOICE, FOLLOW_UP_PAUSE_MS } from '@shared/voice.js';
import { gaussian, mulberry32 } from '@shared/hand-synth.js';

const ROOM = 0.002;
const VOICE = 0.08;

/** Audio at `rate`: a voiced tone at `level` for speech, noise at ROOM for the room. */
function audio(rate: number, script: [number, number][], seed = 3): Float32Array {
  const rng = mulberry32(seed);
  const parts: number[] = [];
  let t = 0;
  for (const [level, ms] of script) {
    const n = Math.round((rate * ms) / 1000);
    for (let i = 0; i < n; i++, t++) {
      const voiced = level > ROOM * 2 ? level * Math.SQRT2 * Math.sin((2 * Math.PI * 190 * t) / rate) : 0;
      parts.push(voiced + gaussian(rng) * ROOM);
    }
  }
  return Float32Array.from(parts);
}

/** Split into the ScriptProcessor's 2048-sample buffers. */
function buffers(samples: Float32Array, size = 2048): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < samples.length; i += size) out.push(samples.slice(i, Math.min(samples.length, i + size)));
  return out;
}

/**
 * The capture loop exactly as src/renderer/voice.ts ran it until 2026-11-11, copied here so the new
 * core can be held to it.
 */
function legacyCapture(rate: number, config: EndpointConfig, input: Float32Array[]): { outcome: string; wav: Uint8Array | null } {
  const join = (parts: Float32Array[]): Float32Array => {
    const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  };
  const frameSize = Math.max(1, Math.round((rate * config.frameMs) / 1000));
  const endpointer = createEndpointer(config);
  const chunks: Float32Array[] = [];
  let pending = new Float32Array(0);
  let outcome = 'nothing';
  outer: for (const fresh of input) {
    chunks.push(fresh);
    const buffer = join([pending, fresh]);
    let offset = 0;
    while (buffer.length - offset >= frameSize) {
      const state = endpointer.push(rms(buffer.subarray(offset, offset + frameSize)));
      offset += frameSize;
      if (state === 'done' || state === 'nothing') { outcome = state; break outer; }
    }
    pending = buffer.slice(offset);
  }
  const span = endpointer.span();
  if (outcome !== 'done' || !span) return { outcome, wav: null };
  const all = join(chunks);
  const sentence = all.subarray(span.start * frameSize, Math.min(all.length, span.end * frameSize));
  return { outcome, wav: encodeWav(downsample(sentence, rate)) };
}

function runCore(rate: number, config: EndpointConfig, input: Float32Array[], history?: Float32Array) {
  const capture = createSentenceCapture({ rate, config, ...(history ? { history } : {}) });
  let state = capture.state();
  for (const fresh of input) {
    state = capture.push(fresh);
    if (state === 'done' || state === 'nothing') break;
  }
  return { capture, state, wav: capture.wav() };
}

describe('voice.preRollMs: 0 is the capture as it was', () => {
  for (const rate of [48000, 44100, 16000]) {
    it(`computes the same outcome and the same WAV, byte for byte, at ${rate} Hz`, () => {
      const scripts: [number, number][][] = [
        [[ROOM, 400], [VOICE, 1200], [ROOM, 1500]],
        [[VOICE, 1500], [ROOM, 1500]],
        [[ROOM, 300], [VOICE, 500], [ROOM, 400], [VOICE, 600], [ROOM, 1500]],
        [[ROOM, 5000]]
      ];
      for (const script of scripts) {
        const input = buffers(audio(rate, script));
        const old = legacyCapture(rate, DEFAULT_ENDPOINT, input);
        const now = runCore(rate, DEFAULT_ENDPOINT, input);
        expect(now.state).toBe(old.outcome);
        expect(now.wav).toEqual(old.wav);
        expect(now.capture.preRollMs).toBe(0);
      }
    });
  }

  it('is off at 0, and the setting defaults to 3 s and never exceeds it', () => {
    expect(DEFAULT_PRE_ROLL_MS).toBe(3000);
    expect(DEFAULT_VOICE.preRollMs).toBe(3000);
    expect(clampPreRollMs(0)).toBe(0);
    expect(clampPreRollMs(-50)).toBe(0);
    expect(clampPreRollMs(undefined)).toBe(3000);
    expect(clampPreRollMs('nonsense')).toBe(3000);
    expect(clampPreRollMs(60_000)).toBe(PRE_ROLL_MAX_MS);
    expect(PRE_ROLL_MAX_MS).toBe(3000);
    expect(preRollFor('wake', 0, Number.POSITIVE_INFINITY)).toEqual({ ms: 0, why: 'voice.preRollMs is 0' });
  });
});

describe('a sentence already under way when the capture began (turns 4 and 5, 2026-11-11)', () => {
  const rate = TARGET_RATE;

  it('is heard from its start with the ring, and only from the middle without it', () => {
    // 1 s of room, then a 2 s sentence; the capture opens 600 ms into it.
    const whole = audio(rate, [[ROOM, 1000], [VOICE, 2000], [ROOM, 1500]]);
    const openAt = Math.round(rate * 1.6);
    const history = whole.subarray(Math.max(0, openAt - rate * 3), openAt);
    const live = buffers(whole.subarray(openAt), 320 * 5);

    const late = runCore(rate, DEFAULT_ENDPOINT, live);
    const ringed = runCore(rate, DEFAULT_ENDPOINT, live, history);
    expect(late.state).toBe('done');
    expect(ringed.state).toBe('done');
    const seconds = (wav: Uint8Array | null): number => ((wav?.length ?? 44) - 44) / 2 / rate;
    // Without the ring it hears 1.4 s of the sentence; with it the whole 2 s, and a little either side.
    expect(seconds(late.wav)).toBeLessThan(1.7);
    expect(seconds(ringed.wav)).toBeGreaterThan(2.2);
    expect(ringed.capture.preRollMs).toBe(1600);
  });

  it('takes the noise floor from the ring\'s oldest 200 ms, not from the sentence', () => {
    const history = audio(rate, [[ROOM, 1000], [VOICE, 600]]);
    const live = audio(rate, [[VOICE, 1000], [ROOM, 1500]], 9);
    const frames = (x: Float32Array): number[] => {
      const out: number[] = [];
      for (let i = 0; i + 320 <= x.length; i += 320) out.push(rms(x.subarray(i, i + 320)));
      return out;
    };
    const withRing = createEndpointer(DEFAULT_ENDPOINT, { historyFrames: frames(history).length });
    for (const level of [...frames(history), ...frames(live)]) withRing.push(level);
    const without = createEndpointer(DEFAULT_ENDPOINT);
    for (const level of frames(live)) without.push(level);
    expect(withRing.floor()).toBeLessThan(ROOM * 2);
    // The old way measured the floor on his voice and capped it.
    expect(without.floor()).toBe(DEFAULT_ENDPOINT.maxFloor);
  });

  it('does not call the wake phrase and a pause the sentence: it waits for the one that follows', () => {
    // "Jarvis" (500 ms) and 700 ms of pause in the ring; the command 600 ms after the capture opens.
    const history = audio(rate, [[ROOM, 1300], [VOICE, 500], [ROOM, 700]]);
    const live = buffers(audio(rate, [[ROOM, 600], [VOICE, 1500], [ROOM, 1500]], 5), 320 * 5);
    const { state, wav, capture } = runCore(rate, DEFAULT_ENDPOINT, live, history);
    expect(state).toBe('done');
    const seconds = ((wav?.length ?? 44) - 44) / 2 / rate;
    // The command alone (1.5 s + 250 ms before + 150 ms after), not "Jarvis … command".
    expect(seconds).toBeGreaterThan(1.6);
    expect(seconds).toBeLessThan(2.1);
    expect(capture.preRollMs).toBe(2500);
  });

  it('keeps the wake phrase when he did not pause: one sentence, cut later by `afterWakePhrase`', () => {
    const history = audio(rate, [[ROOM, 1500], [VOICE, 500], [ROOM, 300]]);
    const live = buffers(audio(rate, [[ROOM, 200], [VOICE, 1500], [ROOM, 1500]], 6), 320 * 5);
    const { state, wav } = runCore(rate, DEFAULT_ENDPOINT, live, history);
    expect(state).toBe('done');
    expect(((wav?.length ?? 44) - 44) / 2 / rate).toBeGreaterThan(2.4);
  });

  it('counts the wait for speech from the first live frame, not from the ring', () => {
    const history = audio(rate, [[ROOM, 3000]]);
    const endpointer = createEndpointer(DEFAULT_ENDPOINT, { historyFrames: 150 });
    let state = endpointer.state();
    for (let i = 0; i < 150; i++) state = endpointer.push(ROOM);
    expect(state).toBe('waiting');
    for (let i = 0; i < 190; i++) state = endpointer.push(ROOM);
    expect(state).toBe('waiting');
    for (let i = 0; i < 20; i++) state = endpointer.push(ROOM);
    expect(state).toBe('nothing');
    expect(history.length).toBe(48000);
  });

  it('never ends a sentence on speech heard only in the ring', () => {
    const endpointer = createEndpointer(DEFAULT_ENDPOINT, { historyFrames: 100 });
    for (let i = 0; i < 20; i++) endpointer.push(ROOM);
    for (let i = 0; i < 25; i++) endpointer.push(VOICE);
    expect(endpointer.state()).toBe('speaking');
    expect(endpointer.sentenceStart()).toBe(-1);
    for (let i = 0; i < 55; i++) endpointer.push(ROOM);
    // The ring's speech ended inside the ring: dropped, still waiting.
    expect(endpointer.state()).toBe('waiting');
    expect(endpointer.stop()).toBe('nothing');
  });
});

describe('ending a sentence early (the streaming server\'s final came first)', () => {
  it('ends a sentence under way where it is, and anything else as nothing', () => {
    const speaking = createEndpointer();
    for (let i = 0; i < 15; i++) speaking.push(ROOM);
    for (let i = 0; i < 30; i++) speaking.push(VOICE);
    expect(speaking.sentenceStart()).toBeGreaterThanOrEqual(0);
    expect(speaking.stop()).toBe('done');
    expect(speaking.span()).toEqual({ start: speaking.sentenceStart(), end: 45 });
    const waiting = createEndpointer();
    for (let i = 0; i < 20; i++) waiting.push(ROOM);
    expect(waiting.stop()).toBe('nothing');
    expect(createEndpointer().stop()).toBe('nothing');
  });

  it('ends after 600 ms of quiet on the streaming backend', () => {
    expect(END_SILENCE_MS_STREAMING).toBe(600);
    const config = { ...DEFAULT_ENDPOINT, endSilenceMs: END_SILENCE_MS_STREAMING };
    const input = buffers(audio(16000, [[ROOM, 300], [VOICE, 1000], [ROOM, 700]]), 320);
    expect(runCore(16000, config, input).state).toBe('done');
    expect(runCore(16000, DEFAULT_ENDPOINT, input).state).not.toBe('done');
  });
});

describe('the ring', () => {
  it('keeps the newest samples, oldest first, across the wrap', () => {
    const ring = createRing(5);
    ring.push(Float32Array.from([1, 2, 3]));
    expect([...ring.latest(10)]).toEqual([1, 2, 3]);
    ring.push(Float32Array.from([4, 5, 6, 7]));
    expect(ring.size()).toBe(5);
    expect([...ring.latest(5)]).toEqual([3, 4, 5, 6, 7]);
    expect([...ring.latest(2)]).toEqual([6, 7]);
    ring.push(Float32Array.from([8, 9, 10, 11, 12, 13]));
    expect([...ring.latest(5)]).toEqual([9, 10, 11, 12, 13]);
  });

  it('gives what was heard since a mark, at most what it still holds', () => {
    const ring = createRing(6);
    ring.push(Float32Array.from([1, 2, 3]));
    const mark = ring.total();
    ring.push(Float32Array.from([4, 5]));
    expect([...ring.since(mark)]).toEqual([4, 5]);
    ring.push(Float32Array.from([6, 7, 8, 9, 10]));
    expect([...ring.since(mark)]).toEqual([5, 6, 7, 8, 9, 10]);
  });

  it('is zeroed and emptied by clear', () => {
    const ring = createRing(4);
    ring.push(Float32Array.from([1, 2, 3, 4]));
    ring.clear();
    expect(ring.size()).toBe(0);
    expect(ring.latest(4).length).toBe(0);
    ring.push(Float32Array.from([9]));
    expect([...ring.latest(4)]).toEqual([9]);
  });

  it('holds 3 s of 16 kHz at most: 192 kB of memory, nothing else', () => {
    const ring = createRing((TARGET_RATE * PRE_ROLL_MAX_MS) / 1000);
    ring.push(new Float32Array(TARGET_RATE * 10));
    expect(ring.size()).toBe(48000);
  });
});

describe('16 kHz as it arrives', () => {
  it('resamples 48 kHz a piece at a time to exactly what `downsample` makes of the whole', () => {
    const input = audio(48000, [[VOICE, 700], [ROOM, 300]]);
    const resampler = createResampler(48000);
    const parts: Float32Array[] = [];
    for (const piece of buffers(input, 2048)) parts.push(resampler.push(piece));
    const streamed = Float32Array.from(parts.flatMap((p) => [...p]));
    expect(streamed).toEqual(downsample(input, 48000));
  });

  it('resamples 44.1 kHz to the same length and level', () => {
    const input = new Float32Array(44100).fill(0.25);
    const resampler = createResampler(44100);
    let length = 0;
    for (const piece of buffers(input, 2048)) {
      const out = resampler.push(piece);
      length += out.length;
      for (const v of out) expect(v).toBeCloseTo(0.25, 6);
    }
    expect(Math.abs(length - downsample(input, 44100).length)).toBeLessThanOrEqual(1);
  });

  it('quantises PCM16 exactly as the WAV does', () => {
    const samples = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2, 0.123]);
    expect(pcm16(samples)).toEqual(encodeWav(samples).slice(44));
  });

  it('streams the sentence from its start, the quiet after it too, and nothing before it begins', () => {
    const rate = 48000;
    const config = { ...DEFAULT_ENDPOINT, endSilenceMs: END_SILENCE_MS_STREAMING };
    const capture = createSentenceCapture({ rate, config, stream: true });
    const pieces: Float32Array[] = [];
    let state = capture.state();
    for (const fresh of buffers(audio(rate, [[ROOM, 500], [VOICE, 1000], [ROOM, 1000]]))) {
      state = capture.push(fresh);
      if (!capture.begun()) expect(capture.takeStream(0)).toBeNull();
      const piece = capture.takeStream(1600);
      if (piece) pieces.push(piece);
      if (state === 'done') break;
    }
    const rest = capture.takeStream(0);
    if (rest) pieces.push(rest);
    expect(state).toBe('done');
    const ms = (pieces.reduce((n, p) => n + p.length, 0) / 16000) * 1000;
    // From 250 ms before the speech through the 600 ms of quiet that ended it: about 1.85 s.
    expect(ms).toBeGreaterThan(1700);
    expect(ms).toBeLessThan(2000);
    for (const piece of pieces.slice(0, -1)) expect(piece.length).toBeGreaterThanOrEqual(1600);
  });
});

describe('how much of the ring a capture takes', () => {
  it('never reaches back into JARVIS\'s own line or its echo', () => {
    expect(PRE_ROLL_AFTER_SPEECH_MS).toBe(FOLLOW_UP_PAUSE_MS);
    expect(preRollFor('wake', 3000, Number.POSITIVE_INFINITY)).toEqual({ ms: 3000, why: '' });
    expect(preRollFor('wake', 3000, 10_000)).toEqual({ ms: 3000, why: '' });
    expect(preRollFor('wake', 3000, 0)).toEqual({ ms: 0, why: 'JARVIS was speaking' });
    expect(preRollFor('wake', 3000, 300).ms).toBe(0);
    expect(preRollFor('wake', 3000, 1350)).toEqual({ ms: 1000, why: 'JARVIS stopped speaking 1350 ms before' });
  });

  it('gives a follow-up window none and a continuation the setting as its cap', () => {
    expect(preRollFor('followUp', 3000, Number.POSITIVE_INFINITY)).toEqual({ ms: 0, why: 'a follow-up window takes no pre-roll' });
    expect(preRollFor('continuation', 3000, 0)).toEqual({ ms: 3000, why: '' });
    expect(preRollFor('continuation', 0, 0).ms).toBe(0);
  });
});

describe('what a pre-rolled sentence says', () => {
  const phrases = DEFAULT_VOICE.phrases;

  it('is cut at the wake phrase: nothing before it is acted on', () => {
    expect(afterWakePhrase('Jarvis, open Firefox.', phrases)).toBe('Open Firefox.');
    expect(afterWakePhrase('Hey Jarvis, what is on the board?', phrases)).toBe('What is on the board?');
    expect(afterWakePhrase('Thanks. Jarvis, open Firefox on two.', phrases)).toBe('Open Firefox on two.');
    expect(afterWakePhrase('So, hey Jarvis. Zoom in.', phrases)).toBe('Zoom in.');
    expect(afterWakePhrase('Jarvis, tell Jarvis to wait.', phrases)).toBe('Tell Jarvis to wait.');
  });

  it('is nothing when the wake phrase was all he said, and whole when no wake phrase was heard', () => {
    expect(afterWakePhrase('Jarvis.', phrases)).toBe('');
    expect(afterWakePhrase('Hey, Jarvis!', ['hey jarvis', 'jarvis'])).toBe('');
    expect(afterWakePhrase('Open Firefox.', phrases)).toBe('Open Firefox.');
    expect(afterWakePhrase('Open the Jarvisian window.', phrases)).toBe('Open the Jarvisian window.');
  });
});

describe('the cut-off check (logged when no pre-roll was there)', () => {
  it('knows "so" for a fragment and "stop" for a command', () => {
    expect(cutOffSign('So.')).toBe('one-word');
    expect(cutOffSign('so')).toBe('mid-word');
    expect(cutOffSign('Stop.')).toBeNull();
    expect(cutOffSign('Cancel')).toBeNull();
    expect(cutOffSign('Open Firefox.')).toBeNull();
    expect(cutOffSign('')).toBeNull();
  });

  it('knows a transcript that starts mid-word', () => {
    expect(cutOffSign('irefox on monitor two.')).toBe('mid-word');
    expect(cutOffSign('...on monitor two.')).toBe('mid-word');
    expect(cutOffSign('Firefox on monitor two.')).toBeNull();
  });
});
