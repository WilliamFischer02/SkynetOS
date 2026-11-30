/**
 * One spoken sentence, from the moment the microphone opens to a WAV file whisper can read.
 *
 * This is the part of voice control that runs AFTER the wake phrase, inside the small hidden voice
 * window (src/renderer/voice.ts). It has three jobs, and each is pure so it can be tested on
 * synthetic audio rather than on anybody's room:
 *
 *  1. ENDPOINTING — deciding when the sentence started and when it finished, from the loudness of
 *     each 20 ms frame. The microphone is closed the moment the sentence ends, so this decides how
 *     long anything is heard at all.
 *  2. RESAMPLING — Chromium captures at 48 kHz; whisper wants 16 kHz.
 *  3. ENCODING — 16-bit mono PCM in a WAV container, which whisper-server reads without ffmpeg.
 *
 * ── Why endpointing is done here and not by whisper ──────────────────────────────────────────
 *
 * Because what is not recorded cannot be transcribed, stored or sent. The standing rule for voice is
 * "nothing captured before the wake word" (docs/07-SECURITY.md, Voice); the corollary this file keeps
 * is that nothing is kept after the sentence either. The window opens the microphone when the wake
 * phrase fires, this decides the sentence is over, and the stream is stopped — so a room that keeps
 * talking after "Hey JARVIS, zoom in" is not being listened to.
 *
 * ── How the decision is made ─────────────────────────────────────────────────────────────────
 *
 * The first 200 ms after the microphone opens set the room's NOISE FLOOR. Not its mean: people often
 * start talking straight after the wake phrase, and a mean taken over the first syllable would call
 * speech "quiet". The 20th percentile of those frames is the floor, capped so that even a sentence
 * spoken from the first instant cannot lift it into speech levels. Speech starts when frames stay
 * above three times that floor for 120 ms — long enough that a keyboard click is not a sentence —
 * and ends after 1,100 ms below 60% of the threshold (700 ms, 35 frames, until 2026-09-27: William,
 * "commands keep getting cut off … wait until the command has been fully said"). The gap between the
 * two is hysteresis, so the quiet between two words does not end the sentence.
 *
 * A sentence may run 20 s (8 s until 2026-09-27; a profile line keeps its own 15 s). And a sentence
 * whose words so far end in a connective ("open firefox and", "move it to") is not over: the
 * capture is continued once (`endsInConnective`, services/voice.ts) and the two halves joined.
 *
 * All time is counted in frames rather than read from a clock, so every test is exact and a slow
 * machine cannot change what was decided.
 *
 * ── The pre-roll (2026-11-11) ────────────────────────────────────────────────────────────────
 *
 * William: "scrub back when the capture started late". Turns 4 and 5 that evening transcribed only
 * "so": the window opened its microphone a few hundred ms after the wake phrase fired, by which time
 * he was mid-sentence, and the first 200 ms (the floor) were his voice. So while voice is ON the
 * window keeps its tracks open and holds the last 3 s of 16 kHz audio in a ring (`createRing`), in
 * memory only, and a wake capture starts with that ring as HISTORY (`createSentenceCapture`): the
 * floor is taken from the history's oldest 200 ms, a sentence already under way when the wake fired
 * is heard from its start, and speech heard ONLY in the history (the wake phrase followed by a
 * pause, a word before it) is dropped rather than called the sentence. The wake phrase and anything
 * whisper hears before it are cut from the transcript (`afterWakePhrase`): nothing before the wake
 * phrase is acted on. `voice.preRollMs: 0` turns all of this off, and the capture is the one that
 * ran before it (docs/07 § Voice).
 */

/** whisper.cpp's input rate. */
export const TARGET_RATE = 16000;

export interface EndpointConfig {
  /** Loudness is measured over frames of this length, ms. */
  frameMs: number;
  /** The first this-many ms after opening set the noise floor. */
  calibrateMs: number;
  /** Speech is a frame this many times louder than the floor. */
  startRatio: number;
  /** …and never quieter than this, RMS of full scale, however quiet the room. About −48 dBFS. */
  minLevel: number;
  /** The highest the noise floor may be set, however loud the first 200 ms were. About −34 dBFS. */
  maxFloor: number;
  /** Speech must hold this long to count, ms. A click or a knock is shorter. */
  minSpeechMs: number;
  /** This much quiet after speech ends the sentence, ms. */
  endSilenceMs: number;
  /** Below this fraction of the start threshold counts as quiet. The gap is the hysteresis. */
  endRatio: number;
  /** Nobody spoke within this long of the microphone opening: give up, ms. */
  noSpeechMs: number;
  /** A sentence longer than this is cut off, ms. */
  maxMs: number;
  /** Kept before the detected start, so the first consonant is not clipped, ms. */
  preRollMs: number;
  /** Kept after the detected end, so the last one is not either, ms. */
  postRollMs: number;
}

/** The longest sentence a wake or follow-up capture hears (docs/11 § One turn at a time). Was 8 s. */
export const SENTENCE_MAX_MS = 20_000;
/** Quiet after speech that ends the sentence. Was 700 ms (35 frames of 20 ms); now 55 frames. */
export const END_SILENCE_MS = 1100;
/**
 * The same on the streaming backend (`voice.asr.backend: 'voicestudio'`, packages/shared/asr.ts):
 * the server endpoints on its own 0.6 s of trailing silence and sends partials meanwhile, so the
 * local endpointer need not out-wait it. Whichever ends the sentence first ends it.
 */
export const END_SILENCE_MS_STREAMING = 600;

export const DEFAULT_ENDPOINT: EndpointConfig = {
  frameMs: 20,
  calibrateMs: 200,
  startRatio: 3,
  minLevel: 0.004,
  maxFloor: 0.02,
  minSpeechMs: 120,
  endSilenceMs: END_SILENCE_MS,
  endRatio: 0.6,
  noSpeechMs: 4000,
  maxMs: SENTENCE_MAX_MS,
  preRollMs: 250,
  postRollMs: 150
};

/* ────────────────────────── a sentence cut mid-clause ────────────────────────── */

/**
 * The one-time extension: when the words so far end in one of these, the sentence is not over.
 * whisper-server (whisper.cpp's `server`) answers a whole file at `/inference` and has no streaming
 * partials, so the words so far are the closed capture's own transcript, and the extension is a
 * CONTINUATION: the microphone reopens once, within CONTINUATION_REOPEN_MS of closing, for up to
 * CONNECTIVE_EXTENSION_MS of silence before giving up, and the two transcripts are joined.
 */
export const CONNECTIVES = ['and', 'then', 'to', 'the', 'with', 'in', 'on', 'of', 'a', 'an', 'for', 'into', 'my', 'that'] as const;
export const CONNECTIVE_EXTENSION_MS = 1800;
export const CONTINUATION_REOPEN_MS = 400;

const CONNECTIVE_SET: ReadonlySet<string> = new Set(CONNECTIVES);

/** Lower-case words, with whisper's punctuation ("and." "then,") ignored. */
function plainWords(text: string): string {
  return (typeof text === 'string' ? text : '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Whole commands that happen to end on one of those words: a particle after its verb ("zoom in",
 * "turn it on", "hold on") or "that" as the object ("undo that", "cancel that"). These are not
 * continued, so "Jarvis, zoom in" is not kept waiting 1.8 s.
 */
const COMPLETE_ENDING = new RegExp(
  '(?:^| )(?:(?:zoom|log|sign|check|plug|come|go|hold|carry|move|turn|switch|put|try|keep|tune|dial|opt|jump|hang|log|clock|lock)(?: (?:it|that|this|them|me|everything|something|one))? (?:in|on)' +
  '|(?:do|undo|redo|stop|cancel|repeat|close|open|move|say|try|play|save|copy|paste|send|fix|check|see|read|type|forget|ignore|keep|change|like|want|need|hear|scrap|drop|delete|remove) that)$'
);

/** Does the sentence so far stop on a connective, so that more is coming? */
export function endsInConnective(text: string): boolean {
  const plain = plainWords(text);
  const last = plain.slice(plain.lastIndexOf(' ') + 1);
  return CONNECTIVE_SET.has(last) && !COMPLETE_ENDING.test(plain);
}

/**
 * The first half and its continuation as one sentence: whisper's full stop after the connective
 * is dropped, and the second half's capital is lowered when it is only a sentence start (a capital
 * then a small letter; "VS Code" and "I" keep theirs). Grammar downstream is case-blind.
 */
export function joinContinuation(first: string, rest: string): string {
  const a = (typeof first === 'string' ? first : '').replace(/\s+/g, ' ').trim().replace(/[.,;:!?…]+$/, '');
  let b = (typeof rest === 'string' ? rest : '').replace(/\s+/g, ' ').trim();
  if (!b) return a;
  if (!a) return b;
  if (/^[A-Z][a-z]/.test(b)) b = b[0]!.toLowerCase() + b.slice(1);
  return `${a} ${b}`;
}

/**
 * How long main waits for the capture window before it gives up on a capture: the silence it may
 * wait for speech, the longest sentence, the end silence, the connective extension, and 3 s spare.
 * A wake capture: 4 + 20 + 1.1 + 1.8 + 3 = 29.9 s (was 15 s: 4 + 8 + 3).
 */
export function listenTimeoutMs(noSpeechMs: number = DEFAULT_ENDPOINT.noSpeechMs): number {
  const wait = Number.isFinite(noSpeechMs) && noSpeechMs > 0 ? noSpeechMs : DEFAULT_ENDPOINT.noSpeechMs;
  return wait + SENTENCE_MAX_MS + END_SILENCE_MS + CONNECTIVE_EXTENSION_MS + 3000;
}

export type EndpointState = 'calibrating' | 'waiting' | 'speaking' | 'done' | 'nothing';

export interface Endpointer {
  /** One frame's RMS level. Returns the state after it. Frames after `done` or `nothing` are ignored. */
  push(level: number): EndpointState;
  state(): EndpointState;
  /** Frames to keep, [start, end), once the sentence is done. */
  span(): { start: number; end: number } | null;
  /** The noise floor that was measured, for the record. */
  floor(): number;
  /**
   * End it now, at the frame last pushed: the streaming server's own final came first. A sentence
   * under way is `done` there; anything else (nothing yet, or speech heard only in the pre-roll) is
   * `nothing`.
   */
  stop(): EndpointState;
  /** The sentence's first frame (pre-roll included) once it is certainly one; -1 before then. */
  sentenceStart(): number;
}

export interface EndpointerOptions {
  /**
   * Frames pushed from the pre-roll ring before the live capture began. They set the floor and may
   * hold the start of the sentence, but they cannot end one: speech heard only there (the wake
   * phrase and a pause, a word before it) is dropped when its end silence comes, and the wait for
   * speech and the length cap are counted from the first live frame. 0 is the endpointer as it was.
   */
  historyFrames?: number;
}

export function createEndpointer(config: EndpointConfig = DEFAULT_ENDPOINT, options: EndpointerOptions = {}): Endpointer {
  const frames = (ms: number): number => Math.max(1, Math.round(ms / config.frameMs));
  const calibrateFrames = frames(config.calibrateMs);
  const minSpeechFrames = frames(config.minSpeechMs);
  const endSilenceFrames = frames(config.endSilenceMs);
  const noSpeechFrames = frames(config.noSpeechMs);
  const maxFrames = frames(config.maxMs);
  const preRoll = Math.round(config.preRollMs / config.frameMs);
  const postRoll = Math.round(config.postRollMs / config.frameMs);
  const history = Math.max(0, Math.floor(Number(options.historyFrames) || 0));

  const calibration: number[] = [];
  let state: EndpointState = 'calibrating';
  let index = -1;
  let noise = 0;
  let threshold = config.minLevel;
  let loudRun = 0;
  let quietRun = 0;
  let start = -1;
  let end = -1;
  /** The last frame of the sentence that was not quiet. Below `history`, it was all pre-roll. */
  let voiced = -1;

  const setFloor = (): void => {
    const sorted = [...calibration].sort((a, b) => a - b);
    const low = sorted[Math.floor((sorted.length - 1) * 0.2)] ?? 0;
    noise = Math.min(config.maxFloor, low);
    threshold = Math.max(config.minLevel, noise * config.startRatio);
  };

  return {
    push(level) {
      if (state === 'done' || state === 'nothing') return state;
      index++;
      const value = Number.isFinite(level) && level > 0 ? level : 0;

      if (state === 'calibrating') {
        calibration.push(value);
        if (calibration.length < calibrateFrames) return state;
        setFloor();
        state = 'waiting';
        // The calibration frames may already hold the start of a sentence: count them.
        let run = 0;
        for (const frame of calibration) run = frame >= threshold ? run + 1 : 0;
        loudRun = run;
        if (loudRun >= minSpeechFrames) {
          state = 'speaking';
          start = Math.max(0, index - loudRun + 1 - preRoll);
          voiced = index;
        }
        return state;
      }

      if (state === 'waiting') {
        loudRun = value >= threshold ? loudRun + 1 : 0;
        if (loudRun >= minSpeechFrames) {
          state = 'speaking';
          start = Math.max(0, index - loudRun + 1 - preRoll);
          quietRun = 0;
          voiced = index;
        } else if (index + 1 - history >= noSpeechFrames) {
          state = 'nothing';
        }
        return state;
      }

      // speaking
      const quiet = value < threshold * config.endRatio;
      quietRun = quiet ? quietRun + 1 : 0;
      if (!quiet) voiced = index;
      if (quietRun >= endSilenceFrames) {
        if (voiced < history) {
          // Everything it heard was before the microphone was asked for: the wake phrase and a
          // pause, or the room. Not the sentence; wait for the one that follows.
          state = 'waiting';
          start = -1;
          loudRun = 0;
          quietRun = 0;
          if (index + 1 - history >= noSpeechFrames) state = 'nothing';
        } else {
          state = 'done';
          end = index - quietRun + 1 + postRoll;
        }
      } else if (index >= history && index - start + 1 >= maxFrames) {
        state = 'done';
        end = index + 1;
      }
      return state;
    },
    state: () => state,
    span: () => (state === 'done' ? { start, end: Math.max(start + 1, end) } : null),
    floor: () => noise,
    stop() {
      if (state === 'done' || state === 'nothing') return state;
      if (state === 'speaking' && voiced >= history) {
        state = 'done';
        end = index + 1;
      } else {
        state = 'nothing';
      }
      return state;
    },
    sentenceStart: () => ((state === 'speaking' || state === 'done') && start >= 0 && voiced >= history ? start : -1)
  };
}

/** Root-mean-square level of one frame, as a fraction of full scale. */
export function rms(frame: Float32Array): number {
  if (!frame.length) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
  return Math.sqrt(sum / frame.length);
}

/**
 * To 16 kHz by averaging each output sample's share of the input.
 *
 * A boxcar is a crude low-pass, and crude is enough: whisper was trained on audio far rougher than a
 * USB interface produces, and the alternative is a filter design this file does not need.
 */
export function downsample(input: Float32Array, fromRate: number, toRate = TARGET_RATE): Float32Array {
  if (fromRate === toRate) return input.slice();
  const ratio = fromRate / toRate;
  const length = Math.floor(input.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.min(input.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let k = from; k < to; k++) sum += input[k]!;
    out[i] = sum / (to - from);
  }
  return out;
}

/** 16-bit mono PCM WAV. Samples outside [-1, 1] are clipped rather than wrapped. */
export function encodeWav(samples: Float32Array, rate = TARGET_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const clipped = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, Math.round(clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff), true);
  }
  return bytes;
}

/** 16-bit little-endian PCM, quantised exactly as `encodeWav` quantises: what the streaming server is sent. */
export function pcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clipped = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, Math.round(clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff), true);
  }
  return bytes;
}

/* ────────────────────────── the pre-roll ring ────────────────────────── */

/** The longest pre-roll the ring may hold (docs/07 § Voice: at most 3 s). */
export const PRE_ROLL_MAX_MS = 3000;
/** `voice.preRollMs` when the file says nothing. 0 turns the ring off. */
export const DEFAULT_PRE_ROLL_MS = 3000;
/**
 * JARVIS's own voice must not be the start of a sentence: the ring is used only from this long after
 * his last line ended, for the same room echo the follow-up window waits out (FOLLOW_UP_PAUSE_MS in
 * packages/shared/voice.ts; a test holds the two equal).
 */
export const PRE_ROLL_AFTER_SPEECH_MS = 350;

/** `voice.preRollMs` as a number the capture can trust: 0..3000 ms, the default when absent. */
export function clampPreRollMs(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_PRE_ROLL_MS;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_PRE_ROLL_MS;
  return Math.max(0, Math.min(PRE_ROLL_MAX_MS, Math.round(n)));
}

export type PreRollKind = 'wake' | 'followUp' | 'continuation';

/**
 * How much of the ring a capture may start with, and in words why it is less than the setting.
 *
 *  - a wake: the setting, less whatever overlaps JARVIS's last line and its echo;
 *  - a continuation (the rest of a sentence that stopped on a connective): the setting as a cap; the
 *    window takes only what it heard since the first half closed, so nothing is heard twice;
 *  - a follow-up window: none. It opens 350 ms after JARVIS stops, on purpose, and is the one
 *    capture whose start is never late.
 */
export function preRollFor(kind: PreRollKind, settingMs: number, speechQuietMs: number): { ms: number; why: string } {
  const setting = clampPreRollMs(settingMs);
  if (setting === 0) return { ms: 0, why: 'voice.preRollMs is 0' };
  if (kind === 'followUp') return { ms: 0, why: 'a follow-up window takes no pre-roll' };
  if (kind === 'continuation') return { ms: setting, why: '' };
  const quiet = Number.isNaN(speechQuietMs) ? Number.POSITIVE_INFINITY : Math.max(0, speechQuietMs);
  const room = quiet - PRE_ROLL_AFTER_SPEECH_MS;
  if (room <= 0) return { ms: 0, why: quiet === 0 ? 'JARVIS was speaking' : `JARVIS stopped speaking ${Math.round(quiet)} ms before` };
  return room >= setting ? { ms: setting, why: '' } : { ms: Math.round(room), why: `JARVIS stopped speaking ${Math.round(quiet)} ms before` };
}

/**
 * The last few seconds of audio, overwritten as they age. Lives only in the capture window's memory
 * while voice is on; `clear` zeroes it. Nothing reads it but the next capture.
 */
export interface Ring {
  push(samples: Float32Array): void;
  /** The newest `count` samples (fewer when it holds fewer), oldest first. A copy. */
  latest(count: number): Float32Array;
  /** What was pushed since `mark` (an earlier `total()`), at most what it still holds. */
  since(mark: number): Float32Array;
  /** Samples ever pushed, as a mark for `since`. */
  total(): number;
  /** Samples it holds now. */
  size(): number;
  /** Every sample zeroed and forgotten. */
  clear(): void;
}

export function createRing(capacity: number): Ring {
  const cap = Math.max(1, Math.floor(capacity));
  const buf = new Float32Array(cap);
  let write = 0;
  let filled = 0;
  let pushed = 0;
  const latest = (count: number): Float32Array => {
    const n = Math.max(0, Math.min(filled, Math.floor(count)));
    const out = new Float32Array(n);
    const from = (write - n + cap) % cap;
    const first = Math.min(n, cap - from);
    out.set(buf.subarray(from, from + first), 0);
    if (first < n) out.set(buf.subarray(0, n - first), first);
    return out;
  };
  return {
    push(samples) {
      pushed += samples.length;
      if (samples.length >= cap) {
        buf.set(samples.subarray(samples.length - cap));
        write = 0;
        filled = cap;
        return;
      }
      const first = Math.min(samples.length, cap - write);
      buf.set(samples.subarray(0, first), write);
      if (first < samples.length) buf.set(samples.subarray(first), 0);
      write = (write + samples.length) % cap;
      filled = Math.min(cap, filled + samples.length);
    },
    latest,
    since: (mark) => latest(pushed - mark),
    total: () => pushed,
    size: () => filled,
    clear() {
      buf.fill(0);
      write = 0;
      filled = 0;
    }
  };
}

/**
 * `downsample`, a piece at a time: the ring and the streaming server both want 16 kHz as it arrives,
 * not at the end. Each output sample averages the same input span `downsample` would, so the
 * concatenated output of a 48 kHz stream equals `downsample` of the whole.
 */
export interface Resampler {
  push(input: Float32Array): Float32Array;
}

export function createResampler(fromRate: number, toRate = TARGET_RATE): Resampler {
  if (fromRate === toRate) return { push: (input) => input.slice() };
  const ratio = fromRate / toRate;
  let carry = new Float32Array(0);
  let base = 0;
  let n = 0;
  return {
    push(input) {
      const buffer = new Float32Array(carry.length + input.length);
      buffer.set(carry);
      buffer.set(input, carry.length);
      const total = base + buffer.length;
      const out: number[] = [];
      for (;;) {
        const from = Math.floor(n * ratio);
        const to = Math.max(from + 1, Math.floor((n + 1) * ratio));
        if (to > total) break;
        let sum = 0;
        for (let k = from; k < to; k++) sum += buffer[k - base]!;
        out.push(sum / (to - from));
        n++;
      }
      const keep = Math.min(buffer.length, Math.max(0, Math.floor(n * ratio) - base));
      carry = buffer.slice(keep);
      base += keep;
      return Float32Array.from(out);
    }
  };
}

/* ────────────────────────── one sentence, from frames to a WAV ────────────────────────── */

export interface SentenceCaptureOptions {
  /** The rate of the audio pushed: the AudioContext's own, or 16 kHz from the ring's resampler. */
  rate: number;
  config: EndpointConfig;
  /** Pre-roll from the ring, at `rate`, oldest first. Trimmed at its oldest end to whole frames. */
  history?: Float32Array;
  /** Hand 16 kHz audio to the streaming server as the sentence is heard (`takeStream`). */
  stream?: boolean;
}

/**
 * The capture window's loop, pure: frames into the endpointer, the audio kept, the sentence cut out
 * and encoded once it is over. With no history it computes exactly what src/renderer/voice.ts did
 * before 2026-11-11 (`test/voice-capture.test.ts` holds that), so `voice.preRollMs: 0` on the
 * whisper backend is the old capture.
 */
export interface SentenceCapture {
  /** Live audio. Returns the state after it; audio after `done` or `nothing` is ignored. */
  push(fresh: Float32Array): EndpointState;
  state(): EndpointState;
  /** End it now (the streaming server's final came first). */
  stop(): EndpointState;
  /** The sentence has certainly begun: the light's `speech`. */
  begun(): boolean;
  /**
   * 16 kHz audio of the sentence not yet handed over: from its start (pre-roll included) through
   * every frame heard since, the quiet after it too, so the server can endpoint on its own. Null
   * until at least `minSamples` are waiting (0: whatever is left).
   */
  takeStream(minSamples: number): Float32Array | null;
  /** The sentence as a 16 kHz WAV once `done`; null otherwise. */
  wav(): Uint8Array | null;
  /** How much pre-roll it started with, ms. */
  readonly preRollMs: number;
}

export function createSentenceCapture(options: SentenceCaptureOptions): SentenceCapture {
  const { rate, config } = options;
  const frameSize = Math.max(1, Math.round((rate * config.frameMs) / 1000));
  const raw = options.history ?? new Float32Array(0);
  const history = raw.subarray(raw.length % frameSize);
  const endpointer = createEndpointer(config, { historyFrames: history.length / frameSize });
  const chunks: Float32Array[] = [];
  let pending = new Float32Array(0);
  let consumed = 0;
  let finished = false;

  let resampler: Resampler | null = null;
  let streamedTo = -1;
  const out: Float32Array[] = [];
  let outLength = 0;

  /** Samples [from, to) of everything kept, across the chunks. */
  const range = (from: number, to: number): Float32Array => {
    const result = new Float32Array(Math.max(0, to - from));
    let offset = 0;
    for (const chunk of chunks) {
      const lo = Math.max(from, offset);
      const hi = Math.min(to, offset + chunk.length);
      if (hi > lo) result.set(chunk.subarray(lo - offset, hi - offset), lo - from);
      offset += chunk.length;
      if (offset >= to) break;
    }
    return result;
  };

  const feed = (): void => {
    if (!options.stream) return;
    if (streamedTo < 0) {
      const first = endpointer.sentenceStart();
      if (first < 0) return;
      streamedTo = first * frameSize;
      resampler = createResampler(rate);
    }
    if (consumed <= streamedTo || !resampler) return;
    const piece = resampler.push(range(streamedTo, consumed));
    streamedTo = consumed;
    if (piece.length) {
      out.push(piece);
      outLength += piece.length;
    }
  };

  const push = (fresh: Float32Array): EndpointState => {
    if (finished) return endpointer.state();
    chunks.push(fresh);
    const buffer = joinSamples([pending, fresh]);
    let offset = 0;
    while (buffer.length - offset >= frameSize) {
      const state = endpointer.push(rms(buffer.subarray(offset, offset + frameSize)));
      offset += frameSize;
      consumed += frameSize;
      if (state === 'done' || state === 'nothing') {
        finished = true;
        feed();
        return state;
      }
    }
    pending = buffer.slice(offset);
    feed();
    return endpointer.state();
  };

  if (history.length) push(history);

  return {
    push,
    state: () => endpointer.state(),
    stop() {
      const state = endpointer.stop();
      finished = true;
      feed();
      return state;
    },
    begun: () => endpointer.sentenceStart() >= 0,
    takeStream(minSamples) {
      if (!outLength || outLength < minSamples) return null;
      const all = joinSamples(out);
      out.length = 0;
      outLength = 0;
      return all;
    },
    wav() {
      const span = endpointer.span();
      if (!span) return null;
      const all = joinSamples(chunks);
      const sentence = all.subarray(span.start * frameSize, Math.min(all.length, span.end * frameSize));
      return encodeWav(downsample(sentence, rate));
    },
    preRollMs: Math.round((history.length / rate) * 1000)
  };
}

/** One array from several, in order. */
export function joinSamples(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/* ────────────────────────── what a pre-rolled sentence says ────────────────────────── */

const tokenWord = (token: string): string => token.toLowerCase().replace(/[^a-z0-9']+/g, '');

/**
 * The words after the wake phrase. A pre-rolled sentence holds what was said before the capture
 * began, the wake phrase included; whatever came before the FIRST wake phrase is cut, never shown,
 * never acted on (docs/07 § Voice: nothing before the wake phrase). With no wake phrase in it (the
 * phrase fell before the ring, or whisper heard it as another word) the text is returned whole.
 * Whisper's capital is put back on the first word left.
 */
export function afterWakePhrase(text: string, phrases: readonly string[]): string {
  const source = typeof text === 'string' ? text : '';
  const tokens = [...source.matchAll(/\S+/g)].map((m) => ({ word: tokenWord(m[0]), end: (m.index ?? 0) + m[0].length }));
  const wanted = phrases
    .map((phrase) => phrase.trim().toLowerCase().split(/\s+/).map(tokenWord).filter(Boolean))
    .filter((words) => words.length)
    .sort((a, b) => b.length - a.length);
  for (let i = 0; i < tokens.length; i++) {
    for (const words of wanted) {
      if (words.every((word, k) => tokens[i + k]?.word === word)) {
        const rest = source.slice(tokens[i + words.length - 1]!.end).replace(/^[\s,.;:!?…-]+/, '').trim();
        return rest ? rest[0]!.toUpperCase() + rest.slice(1) : '';
      }
    }
  }
  return source;
}

/** One-word sentences that are whole commands, not a fragment of one. */
const WHOLE_ONE_WORD = new Set([
  'stop', 'cancel', 'undo', 'redo', 'yes', 'no', 'yeah', 'nope', 'go', 'okay', 'ok', 'thanks', 'help', 'quiet', 'hush', 'shush',
  'halt', 'pause', 'play', 'resume', 'continue', 'mute', 'unmute', 'next', 'back', 'done', 'hello', 'hi', 'enough', 'wait',
  'abort', 'freeze', 'silence', 'sure', 'again', 'repeat', 'louder', 'quieter'
]);

/**
 * Does the transcript look like a sentence heard from its middle? `one-word`: a single word that is
 * not a whole command ("so", turn 4 on 2026-11-11). `mid-word`: whisper starts a sentence with a
 * capital, so a lower-case first letter or a leading ellipsis means the first word was cut. Only
 * ever logged, with the reason no pre-roll was there to prevent it.
 */
export function cutOffSign(text: string): 'one-word' | 'mid-word' | null {
  const t = (typeof text === 'string' ? text : '').trim();
  if (!t) return null;
  if (/^(?:\.\.\.|…|-)/.test(t) || /^[a-z]/.test(t)) return 'mid-word';
  const words = plainWords(t).split(' ').filter(Boolean);
  if (words.length === 1 && !WHOLE_ONE_WORD.has(words[0]!)) return 'one-word';
  return null;
}

/**
 * The WAV without its first `ms` (review, 2026-11-12): what whisper hears again when a pre-rolled
 * transcript holds no wake phrase, so nothing from before the wake is shown or acted on (docs/07).
 * A 44-byte canonical header is assumed, as `encodeWav` writes; the sample rate and block align
 * are read from it. Anything that is not such a WAV, or a cut past its end, comes back as it was.
 */
export function trimWavStart(wav: Uint8Array, ms: number): Uint8Array {
  if (wav.byteLength < 44 || ms <= 0) return wav;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!) !== 'RIFF' || String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!) !== 'WAVE') return wav;
  const sampleRate = view.getUint32(24, true);
  const blockAlign = view.getUint16(32, true) || 2;
  const dataBytes = wav.byteLength - 44;
  const cut = Math.min(dataBytes, Math.floor((sampleRate * ms) / 1000) * blockAlign);
  if (cut <= 0 || cut >= dataBytes) return wav;
  const out = new Uint8Array(44 + dataBytes - cut);
  out.set(wav.subarray(0, 44), 0);
  out.set(wav.subarray(44 + cut), 44);
  const outView = new DataView(out.buffer);
  outView.setUint32(4, out.byteLength - 8, true);
  outView.setUint32(40, dataBytes - cut, true);
  return out;
}
