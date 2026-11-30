/**
 * The voice window: opens the microphone for one sentence, and closes it the moment the sentence ends.
 *
 * It does nothing until main says the wake phrase fired (`voice:listen`). Then it opens the chosen
 * microphone, feeds 20 ms of loudness at a time to the endpointer (packages/shared/voice-capture.ts),
 * and as soon as that decides the sentence is over — or that nobody spoke — it stops every track
 * BEFORE doing anything else. Only then is the sentence cut out, resampled to 16 kHz, encoded as WAV
 * and handed to main over IPC. Nothing is written anywhere and this page has no network.
 *
 * ScriptProcessorNode rather than an AudioWorklet: a worklet is a module the page must fetch, and this
 * page is served from a file with a CSP that gives it nothing to fetch from. The processor is
 * deprecated but supported, and a sentence is short.
 *
 * While the microphone is open, an AnalyserNode on the same stream reduces it to eight band levels
 * and a loudness thirty times a second (`voice:levels`, packages/shared/speech-levels.ts) so the
 * hologram's globe can move to William's own voice. Numbers only; no audio leaves this page by that
 * path, and the analyser stops with the tracks.
 *
 * And it says what its TRACKS are doing (`voice:mic`, 2026-09-27): `open` once they are live,
 * `speech` when the endpointer hears the sentence begin, `closed` the instant they are stopped. The
 * LISTENING light in the hologram is driven by that alone (services/turn.ts), so it cannot go out
 * while a track is open, nor stay on after the last one stops.
 *
 * ── The pre-roll ring (2026-11-11; docs/07 § Voice) ─────────────────────────────────────────
 *
 * With `voice.preRollMs` above 0 (3,000 by default) main asks for the ring as soon as this page
 * loads (`voice:listen` with `standby`). The tracks then stay open for as long as voice is on, and
 * the last 3 s, resampled to 16 kHz, are kept in memory (`createRing`) and nowhere else: nothing is
 * posted, written or measured from them. Its state is `standby`, which the light shows as closed.
 * A sentence capture then starts at once on those tracks (no getUserMedia, no AudioContext to wait
 * for, which is the few hundred ms that cut turns 4 and 5 down to "so"), and a wake capture starts
 * with the ring's last seconds as history, so what was said while the wake phrase was being
 * recognised is heard too. The window's destruction (voice off) ends the process and its memory;
 * a page that unloads first stops the tracks and zeroes the ring itself. With `preRollMs: 0` none of
 * this exists and a capture opens and closes its own tracks exactly as before.
 *
 * ── Streaming (2026-11-11, `voice.asr.backend: 'voicestudio'`) ──────────────────────────────
 *
 * A listen with `stream` also posts the sentence as it is heard: 16 kHz PCM16 chunks of ~100 ms
 * on `voice:captured` from the moment the sentence certainly begins, and then the end (`end: true`,
 * with the WAV, which whisper hears if the stream fails). The sentence ends after 600 ms of quiet
 * on this backend, or when main says the server's final came first (`stop`).
 */

import {
  CONNECTIVE_EXTENSION_MS,
  DEFAULT_ENDPOINT,
  END_SILENCE_MS_STREAMING,
  PRE_ROLL_MAX_MS,
  SENTENCE_MAX_MS,
  TARGET_RATE,
  createResampler,
  createRing,
  createSentenceCapture,
  pcm16,
  type EndpointConfig,
  type Ring,
  type SentenceCapture
} from '@shared/voice-capture.js';
import { ASR_CHUNK_SAMPLES } from '@shared/asr.js';
import type { VoiceCapture, VoiceListen, VoiceMicState } from '@shared/voice.js';
import { BAND_EDGES_HZ, LEVEL_BANDS, LEVEL_HOP_MS } from '@shared/speech-levels.js';

let busy = false;

/** What kind of capture: it decides how much of the ring a capture starts with. */
type Take = 'wake' | 'followUp' | 'continuation' | 'record';

/** The sentence capture in progress, so main can end it early (`stop`: the server's final came first). */
let active: { id: number | undefined; stop: () => void } | null = null;

/** Tell main what the tracks are doing. A lost message is not a reason to fail the capture. */
function micState(phase: VoiceMicState['phase']): void {
  const post = (window.skynet as unknown as Record<string, ((state: VoiceMicState) => Promise<unknown>) | undefined>)['voice:mic'];
  if (typeof post === 'function') void post({ phase }).catch(() => undefined);
}

window.skynet.on('voice:listen', (request) => {
  if (request.standby) {
    void standBy(request.captureLabel, request.preRollMs);
    return;
  }
  if (request.stop) {
    if (active && active.id === request.id) active.stop();
    return;
  }
  // On the streaming backend the server endpoints too, so the local quiet that ends a sentence is
  // 600 ms instead of 1,100 (END_SILENCE_MS_STREAMING).
  const streamEnd = request.stream ? { endSilenceMs: END_SILENCE_MS_STREAMING } : {};
  // A follow-up window (docs/07 § Voice) asks for its own silence budget; everything else about
  // the capture is the same: the same endpointer, the same 20 s of sentence, the tracks stopped.
  if (request.continuation) {
    // The rest of a sentence that stopped on a connective: 1.8 s to go on, and what is left of 20 s.
    const noSpeechMs = Math.max(1000, Math.min(3000, Number(request.noSpeechMs) || CONNECTIVE_EXTENSION_MS));
    const maxMs = Math.max(3000, Math.min(SENTENCE_MAX_MS, Number(request.maxMs) || SENTENCE_MAX_MS));
    void listen(request, { ...DEFAULT_ENDPOINT, noSpeechMs, maxMs, ...streamEnd }, 'continuation');
    return;
  }
  const noSpeechMs = request.noSpeechMs === undefined ? DEFAULT_ENDPOINT.noSpeechMs : Math.max(2000, Math.min(8000, Number(request.noSpeechMs) || DEFAULT_ENDPOINT.noSpeechMs));
  const config = noSpeechMs === DEFAULT_ENDPOINT.noSpeechMs ? DEFAULT_ENDPOINT : { ...DEFAULT_ENDPOINT, noSpeechMs };
  void listen(request, request.stream ? { ...config, ...streamEnd } : config, request.followUp ? 'followUp' : 'wake');
});

/*
 * A profile line (docs/11 § Voice profiles): the same microphone, the same endpointer, one line,
 * with more room to read it (up to 15 s) and more patience before giving up (6 s of silence). The
 * capture label is whatever the last `voice:listen` used; main asks for a line only while voice is
 * on, so one has always arrived first. Never pre-rolled and never streamed.
 */
let lastLabel = '';
window.skynet.on('voice:record', (request) => {
  const maxMs = Math.max(2000, Math.min(15_000, Number(request.maxMs) || 12_000));
  void listen({ captureLabel: lastLabel }, { ...DEFAULT_ENDPOINT, maxMs, noSpeechMs: 6000 }, 'record');
});

/** A microphone whose name contains `label`, if Windows has told this page the names yet. */
async function pickDevice(label: string): Promise<string | null> {
  if (!label) return null;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const wanted = label.toLowerCase();
  return devices.find((device) => device.kind === 'audioinput' && device.label.toLowerCase().includes(wanted))?.deviceId ?? null;
}

async function openTracks(label: string): Promise<MediaStream> {
  const deviceId = await pickDevice(label);
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      // A desk microphone next to speakers benefits from these; whisper does not mind them.
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    },
    video: false
  });
}

/**
 * Levels from an AnalyserNode: the same eight log-spaced bands the speech side uses, each the mean
 * magnitude of its bins, against a slowly forgetting peak so a quiet room still moves the globe a
 * little and a shout does not pin it. Posts until `stop` is called. Only ever while a sentence is
 * being heard: never for the ring.
 */
function startLevels(context: AudioContext, source: MediaStreamAudioSourceNode): () => void {
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.2;
  source.connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);
  const time = new Uint8Array(analyser.fftSize);
  const binHz = context.sampleRate / analyser.fftSize;
  let peak = 0.05;
  const timer = window.setInterval(() => {
    analyser.getByteFrequencyData(data);
    analyser.getByteTimeDomainData(time);
    const sums = new Array<number>(LEVEL_BANDS).fill(0);
    const counts = new Array<number>(LEVEL_BANDS).fill(0);
    for (let k = 1; k < data.length; k++) {
      const hz = k * binHz;
      if (hz < BAND_EDGES_HZ[0]!) continue;
      let b = LEVEL_BANDS - 1;
      for (let e = 0; e < BAND_EDGES_HZ.length - 1; e++) if (hz < BAND_EDGES_HZ[e + 1]!) { b = e; break; }
      sums[b] = sums[b]! + data[k]! / 255;
      counts[b] = counts[b]! + 1;
    }
    let sq = 0;
    for (let i = 0; i < time.length; i++) { const v = (time[i]! - 128) / 128; sq += v * v; }
    const loud = Math.sqrt(sq / time.length);
    peak = Math.max(loud, peak * 0.995, 0.02);
    const bands = sums.map((s, b) => (counts[b]! > 0 ? Math.min(1, s / counts[b]!) : 0));
    void window.skynet['voice:levels']({ t: Date.now(), bands, rms: Math.min(1, loud / peak) }).catch(() => undefined);
  }, LEVEL_HOP_MS);
  return () => {
    window.clearInterval(timer);
    try { source.disconnect(analyser); } catch { /* already gone */ }
    try { analyser.disconnect(); } catch { /* already gone */ }
  };
}

/* ────────────────────────── the pre-roll ring ────────────────────────── */

interface Standing {
  label: string;
  preRollMs: number;
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  ring: Ring;
  device: string;
  /** `ring.total()` when the last sentence capture closed: a continuation starts from there. */
  closedAt: number;
  /** The sentence capture being fed, while one is open. */
  consumer: ((fresh: Float32Array) => void) | null;
  /** Called if the tracks die under an open capture. */
  lost: (() => void) | null;
}

let standing: Standing | null = null;
/** What main asked for: the ring is wanted while this is set (voice on, `preRollMs` above 0). */
let wanted: { label: string; preRollMs: number } | null = null;
let starting: Promise<void> | null = null;

/** The tracks stopped and the ring zeroed. */
function dropRing(): void {
  const s = standing;
  standing = null;
  if (!s) return;
  s.consumer = null;
  s.processor.onaudioprocess = null;
  try { s.source.disconnect(); } catch { /* already gone */ }
  try { s.processor.disconnect(); } catch { /* already gone */ }
  s.stream.getTracks().forEach((track) => track.stop());
  void s.context.close().catch(() => undefined);
  s.ring.clear();
}

// Voice off destroys this window, which ends the process and its memory with it; a page that gets to
// unload first stops the tracks and zeroes the ring itself.
window.addEventListener('pagehide', () => { wanted = null; dropRing(); });
window.addEventListener('beforeunload', () => { wanted = null; dropRing(); });

async function openRing(label: string, preRollMs: number): Promise<void> {
  const stream = await openTracks(label);
  if (!wanted || wanted.label !== label) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  const context = new AudioContext();
  await context.resume();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(2048, 1, 1);
  const resampler = createResampler(context.sampleRate);
  const s: Standing = {
    label,
    preRollMs,
    stream,
    context,
    source,
    processor,
    ring: createRing(Math.round((TARGET_RATE * preRollMs) / 1000)),
    device: stream.getAudioTracks()[0]?.label ?? '',
    closedAt: 0,
    consumer: null,
    lost: null
  };
  processor.onaudioprocess = (event) => {
    const fresh = resampler.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    if (!fresh.length) return;
    s.ring.push(fresh);
    s.consumer?.(fresh);
  };
  source.connect(processor);
  // The processor only runs while connected to an output; it writes nothing, so it is silent.
  processor.connect(context.destination);
  for (const track of stream.getTracks()) {
    track.addEventListener('ended', () => {
      if (standing !== s) return;
      const lost = s.lost;
      dropRing();
      lost?.();
    });
  }
  standing = s;
  micState('standby');
}

/** Main asked for the ring (or, with 0, for none). */
async function standBy(label: string, preRollMs: unknown): Promise<void> {
  const ms = Math.max(0, Math.min(PRE_ROLL_MAX_MS, Math.round(Number(preRollMs) || 0)));
  // The ring's microphone is the one a RECORD or a dictation before the first wake uses too; without
  // this they opened the default device and reset the ring (review, 2026-11-12).
  if (label) lastLabel = label;
  wanted = ms > 0 ? { label, preRollMs: ms } : null;
  if (!wanted) {
    dropRing();
    return;
  }
  if (busy) return; // the capture in progress keeps its tracks; the next one opens the ring
  await ringFor(label);
}

/** The ring on `label`'s microphone, opened if it is wanted and is not; null when it cannot be had. */
async function ringFor(label: string): Promise<Standing | null> {
  if (!wanted) return null;
  if (starting) await starting.catch(() => undefined);
  if (standing && standing.label === label && standing.preRollMs === wanted.preRollMs) return standing;
  dropRing();
  const preRollMs = wanted.preRollMs;
  wanted = { label, preRollMs };
  starting = openRing(label, preRollMs).catch((err: unknown) => {
    console.warn('[voice] the pre-roll ring would not open; this capture opens its own tracks', err);
  }).finally(() => { starting = null; });
  await starting;
  return standing;
}

/* ────────────────────────── one sentence ────────────────────────── */

/** Chunks of the sentence for the streaming server, ~100 ms each, then whatever is left. */
function chunkPoster(request: VoiceListen, sentence: SentenceCapture): (last: boolean) => void {
  let seq = 0;
  return (last) => {
    if (!request.stream) return;
    for (;;) {
      const piece = sentence.takeStream(last ? 0 : ASR_CHUNK_SAMPLES);
      if (!piece) return;
      void window.skynet['voice:captured']({ chunk: pcm16(piece), seq: seq++, listen: request.id }).catch(() => undefined);
      if (!last) return;
    }
  };
}

/** The end of a capture, as main expects it: on the whisper backend exactly what it always was. */
function ending(request: VoiceListen, capture: VoiceCapture, preRollMs = 0): VoiceCapture {
  return {
    ...capture,
    ...(preRollMs > 0 ? { preRollMs } : {}),
    ...(request.stream ? { end: true, listen: request.id } : {})
  };
}

async function deliver(capture: VoiceCapture): Promise<void> {
  busy = false;
  await window.skynet['voice:captured'](capture);
}

async function listen(request: VoiceListen, config: EndpointConfig, take: Take): Promise<void> {
  if (busy) return;
  busy = true;
  lastLabel = request.captureLabel;
  const ring = wanted ? await ringFor(request.captureLabel).catch(() => null) : null;
  if (ring) await fromRing(request, config, take, ring);
  else await fresh(request, config);
}

/** A capture on the ring's tracks: they are already open, and the ring's last seconds come first. */
async function fromRing(request: VoiceListen, config: EndpointConfig, take: Take, s: Standing): Promise<void> {
  const askedMs = Math.max(0, Math.min(s.preRollMs, Number(request.preRollMs) || 0));
  const asked = Math.round((TARGET_RATE * askedMs) / 1000);
  // A wake takes the ring's last seconds; a continuation only what was heard since its first half
  // closed, so no word is heard twice; a follow-up window and a profile line take none.
  const sinceClose = take === 'continuation' ? s.ring.since(s.closedAt) : null;
  const history =
    take === 'wake' ? s.ring.latest(asked)
    : sinceClose ? sinceClose.subarray(Math.max(0, sinceClose.length - asked))
    : undefined;
  const sentence = createSentenceCapture({ rate: TARGET_RATE, config, ...(history?.length ? { history } : {}), stream: request.stream === true });
  const post = chunkPoster(request, sentence);
  let stopLevels: (() => void) | null = startLevels(s.context, s.source);
  micState('open');
  let saidSpeech = false;
  const said = (): void => {
    if (!saidSpeech && sentence.begun()) { saidSpeech = true; micState('speech'); }
  };
  said();
  post(false);
  let lost = false;

  const outcome = await new Promise<'done' | 'nothing'>((resolve) => {
    const backstop = window.setTimeout(() => end('nothing'), config.noSpeechMs + config.maxMs + config.endSilenceMs + 1500);
    function end(state: 'done' | 'nothing'): void {
      window.clearTimeout(backstop);
      s.consumer = null;
      s.lost = null;
      active = null;
      resolve(state);
    }
    const now = sentence.state();
    if (now === 'done' || now === 'nothing') { end(now); return; }
    active = { id: request.id, stop: () => end(sentence.stop() === 'done' ? 'done' : 'nothing') };
    s.lost = () => { lost = true; end('nothing'); };
    s.consumer = (fresh) => {
      const state = sentence.push(fresh);
      said();
      post(false);
      if (state === 'done' || state === 'nothing') end(state);
    };
  });

  // The sentence is over: nothing more of the tracks reaches it. They stay open for the ring alone.
  if (stopLevels) { stopLevels(); stopLevels = null; }
  s.closedAt = s.ring.total();
  micState('closed');
  if (standing === s) micState('standby');
  post(true);
  if (lost) {
    await deliver(ending(request, { reason: 'error', error: 'THE MICROPHONE STOPPED' }));
    return;
  }
  const wav = outcome === 'done' ? sentence.wav() : null;
  await deliver(ending(request, wav ? { wav, device: s.device } : { reason: 'nothing', device: s.device }, sentence.preRollMs));
}

/** A capture that opens its own tracks and closes them: the capture as it was before the ring. */
async function fresh(request: VoiceListen, config: EndpointConfig): Promise<void> {
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let stopLevels: (() => void) | null = null;

  let opened = false;
  const close = async (): Promise<void> => {
    // The microphone first. Everything after this line works on audio already in memory.
    if (stopLevels) { stopLevels(); stopLevels = null; }
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    if (opened) { opened = false; micState('closed'); }
    if (context && context.state !== 'closed') await context.close().catch(() => undefined);
    context = null;
  };

  try {
    stream = await openTracks(request.captureLabel);
    const device = stream.getAudioTracks()[0]?.label ?? '';
    context = new AudioContext();
    await context.resume();
    const rate = context.sampleRate;
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(2048, 1, 1);
    const sentence = createSentenceCapture({ rate, config, stream: request.stream === true });
    const post = chunkPoster(request, sentence);
    stopLevels = startLevels(context, source);
    // The tracks are live and the audio is flowing: the light may come on now, and not before.
    opened = true;
    micState('open');
    let saidSpeech = false;

    const outcome = await new Promise<'done' | 'nothing'>((resolve) => {
      const backstop = window.setTimeout(() => end('nothing'), config.noSpeechMs + config.maxMs + config.endSilenceMs + 1500);
      function end(state: 'done' | 'nothing'): void {
        window.clearTimeout(backstop);
        active = null;
        resolve(state);
      }
      active = { id: request.id, stop: () => end(sentence.stop() === 'done' ? 'done' : 'nothing') };
      processor.onaudioprocess = (event) => {
        const state = sentence.push(new Float32Array(event.inputBuffer.getChannelData(0)));
        if (!saidSpeech && sentence.begun()) { saidSpeech = true; micState('speech'); }
        post(false);
        if (state === 'done' || state === 'nothing') end(state);
      };
      source.connect(processor);
      // The processor only runs while connected to an output; it writes nothing, so it is silent.
      processor.connect(context!.destination);
    });

    processor.onaudioprocess = null;
    source.disconnect();
    processor.disconnect();
    await close();
    post(true);

    const wav = outcome === 'done' ? sentence.wav() : null;
    await deliver(ending(request, wav ? { wav, device } : { reason: 'nothing', device }));
  } catch (err) {
    active = null;
    await close();
    await deliver(ending(request, { reason: 'error', error: err instanceof Error ? err.message : String(err) }));
  }
}
