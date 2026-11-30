/**
 * End of speech to final transcript, on both backends, measured on this machine with SYNTHESISED
 * speech only (Windows' synthesiser, as `npm run voice:probe` makes it; never a recording of anyone).
 * Runs only on request, because it starts a second whisper-server on a spare port and talks to
 * VoiceStudio on 127.0.0.1:3900:
 *
 *   SKYNET_ASR_PROBE=1 npx vitest run test/asr-stream-live.test.ts
 *
 * whisper: the capture core with the 1,100 ms end silence decides the end, then the WAV is posted to
 * whisper-server as services/voice.ts posts it. VoiceStudio: the capture core with the 600 ms end
 * silence streams 100 ms chunks IN REAL TIME through the real client (services/asr-stream.ts), and
 * the time is taken when the text is in hand: the server's own final, or `finish()` after the local
 * end. Both are measured from the same end of speech: the last voiced frame by the default endpointer.
 * The pre-roll case opens a capture 700 ms into a sentence, with and without the ring.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asrStreamUrl, ASR_CHUNK_SAMPLES, DEFAULT_VOICE_ASR, voiceAsrSettings } from '@shared/asr.js';
import { DEFAULT_ENDPOINT, END_SILENCE_MS_STREAMING, afterWakePhrase, createEndpointer, createSentenceCapture, pcm16, rms } from '@shared/voice-capture.js';
import { DEFAULT_VOICE, transcriptOf } from '@shared/voice.js';
import { gaussian, mulberry32 } from '@shared/hand-synth.js';
import { firstHeard, openAsrStream, warmAsrStream } from '../src/main/services/asr-stream.js';

const RUN = process.env['SKYNET_ASR_PROBE'] === '1';
const LOCAL = process.env['LOCALAPPDATA'] ?? '';
const SERVER = join(LOCAL, 'SkynetOS', 'voice', 'cuda', 'Release', 'whisper-server.exe');
const MODEL = join(LOCAL, 'SkynetOS', 'voice', 'models', 'ggml-large-v3-turbo-q5_0.bin');
const PORT = DEFAULT_VOICE.port + 69;
const OUT = join(tmpdir(), 'skynetos-asr-probe');
const MODEL_ID = process.env['SKYNET_ASR_MODEL'] ?? DEFAULT_VOICE_ASR.model;

const CASES = [
  ['zoom.wav', 'Zoom in on the board.'],
  ['manual.wav', 'Give me manual control.'],
  ['stop.wav', 'Stop listening.'],
  ['question.wav', 'What did I work on yesterday?'],
  ['firefox.wav', 'Open Firefox on monitor two.'],
  ['calendar.wav', 'Jarvis, so what is on my calendar for tomorrow afternoon?']
] as const;

const quote = (text: string): string => `'${text.replace(/'/g, "''")}'`;

function synthesise(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo 16000, ([System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen), ([System.Speech.AudioFormat.AudioChannel]::Mono)',
    ...CASES.flatMap(([file, say]) => [`$s.SetOutputToWaveFile(${quote(join(OUT, file))}, $f)`, `$s.Speak(${quote(say)})`]),
    '$s.SetOutputToNull()'
  ].join('\r\n');
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true });
    child.stdout.resume();
    child.stderr.resume();
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`speech synthesiser exited ${code}`))));
  });
}

/** The WAV at 16 kHz, with 500 ms of room before it and 2.5 s after. */
function speech(file: string): Float32Array {
  const bytes = readFileSync(join(OUT, file));
  const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
  const rng = mulberry32(11);
  const room = (n: number): number[] => Array.from({ length: n }, () => gaussian(rng) * 0.002);
  return Float32Array.from([...room(8000), ...Array.from(pcm, (v) => v / 32768), ...room(40000)]);
}

/** The last voiced frame, by the default endpointer: the end of speech every backend is timed from. */
function speechEndMs(samples: Float32Array): number {
  const endpointer = createEndpointer(DEFAULT_ENDPOINT);
  for (let i = 0; i + 320 <= samples.length; i += 320) if (endpointer.push(rms(samples.subarray(i, i + 320))) === 'done') break;
  const span = endpointer.span();
  if (!span) throw new Error('no sentence found in the synthesised WAV');
  return span.end * DEFAULT_ENDPOINT.frameMs - DEFAULT_ENDPOINT.postRollMs;
}

async function transcribe(wav: Uint8Array): Promise<{ text: string; ms: number }> {
  const form = new FormData();
  form.append('file', new Blob([wav.slice().buffer], { type: 'audio/wav' }), 'sentence.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const started = performance.now();
  const res = await fetch(`http://127.0.0.1:${PORT}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`whisper-server answered ${res.status}`);
  const text = transcriptOf(await res.json());
  return { text, ms: Math.round(performance.now() - started) };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

describe.skipIf(!RUN)('end of speech to final transcript, measured (SKYNET_ASR_PROBE=1)', () => {
  let server: ChildProcess | null = null;
  const rows: string[] = [];

  beforeAll(async () => {
    await synthesise();
    if (!existsSync(SERVER) || !existsSync(MODEL)) return;
    server = spawn(SERVER, ['-m', MODEL, '--host', '127.0.0.1', '--port', String(PORT), '-t', '4', '-nt', '-l', 'en'], { cwd: dirname(SERVER), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout?.resume();
    server.stderr?.resume();
    const until = Date.now() + 120_000;
    while (Date.now() < until) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1000) })).ok) break; } catch { /* not yet */ }
      await sleep(250);
    }
    const warm = createSentenceCapture({ rate: 16000, config: DEFAULT_ENDPOINT });
    warm.push(speech(CASES[0][0]));
    for (let i = 0; i < 2; i++) await transcribe(warm.wav()!);
  }, 180_000);

  afterAll(() => {
    server?.kill();
    console.log(['', ...rows, ''].join('\n'));
  });

  it('whisper: 1,100 ms of quiet, then the WAV', async () => {
    expect(server).not.toBeNull();
    for (const [file, said] of CASES) {
      const samples = speech(file);
      const end = speechEndMs(samples);
      const capture = createSentenceCapture({ rate: 16000, config: DEFAULT_ENDPOINT });
      let at = 0;
      for (; at < samples.length; at += 320) if (capture.push(samples.subarray(at, at + 320)) === 'done') break;
      const doneMs = ((at + 320) / 16000) * 1000;
      const { text, ms } = await transcribe(capture.wav()!);
      rows.push(`whisper      ${file.padEnd(13)} end→final ${String(Math.round(doneMs - end + ms)).padStart(5)} ms  (quiet ${Math.round(doneMs - end)} + whisper ${ms})  said "${said}"  heard "${text}"`);
      expect(text.length).toBeGreaterThan(0);
    }
  }, 120_000);

  it('voicestudio: 600 ms of quiet or the server\'s own final, streamed in real time', async () => {
    const settings = voiceAsrSettings({ backend: 'voicestudio', model: MODEL_ID });
    const target = asrStreamUrl(settings);
    if (!target.ok) throw new Error(target.error);
    const warm = await warmAsrStream(target.url);
    rows.push(`voicestudio  model ${MODEL_ID}: ${warm.ok ? `ready in ${warm.ms} ms` : `NOT READY — ${warm.error}`}`);
    if (!warm.ok) return;
    const config = { ...DEFAULT_ENDPOINT, endSilenceMs: END_SILENCE_MS_STREAMING };
    for (const [file, said] of CASES) {
      const samples = speech(file);
      const end = speechEndMs(samples);
      let serverFinalAt = 0;
      const partials: number[] = [];
      const started = performance.now();
      const wall = (): number => performance.now() - started;
      const stream = openAsrStream(target.url, { onPartial: () => partials.push(wall()), onFinal: () => { if (!serverFinalAt) serverFinalAt = wall(); } });
      const capture = createSentenceCapture({ rate: 16000, config, stream: true });
      let state = capture.state();
      for (let at = 0; at < samples.length && !serverFinalAt; at += ASR_CHUNK_SAMPLES) {
        await sleep((at / 16000) * 1000 - wall());
        state = capture.push(samples.subarray(at, at + ASR_CHUNK_SAMPLES));
        for (let piece = capture.takeStream(ASR_CHUNK_SAMPLES); piece; piece = capture.takeStream(ASR_CHUNK_SAMPLES)) stream.send(pcm16(piece));
        if (state === 'done') break;
      }
      const localEndAt = state === 'done' ? wall() : 0;
      if (!localEndAt) capture.stop();
      const rest = capture.takeStream(0);
      if (rest) stream.send(pcm16(rest));
      const firstPartial = partials.length ? `${Math.round(partials[0]! - 500)} ms into the audio` : 'none';
      if (serverFinalAt && (!localEndAt || serverFinalAt <= localEndAt)) {
        // The server ended the sentence itself: its text is in hand, nothing is raced.
        const text = afterWakePhrase(stream.text(), DEFAULT_VOICE.phrases);
        stream.close();
        rows.push(`voicestudio  ${file.padEnd(13)} end→text  ${String(Math.round(serverFinalAt - end)).padStart(5)} ms  (the server ended it; first partial ${firstPartial})  said "${said}"  heard "${text}"`);
        await sleep(300);
        continue;
      }
      // The endpointer's 600 ms ended it: VoiceStudio and whisper on the same WAV, as services/voice.ts asks them.
      let serverAt = 0;
      let whisperAt = 0;
      const server = stream.finish().then((r) => { serverAt = wall(); if (!r.ok) throw new Error(r.reason); return r.text; });
      const local = transcribe(capture.wav()!).then((r) => { whisperAt = wall(); return r.text; });
      const first = await firstHeard([server, local]);
      const raceAt = wall();
      await Promise.allSettled([server, local]);
      stream.close();
      const text = afterWakePhrase(first.text, DEFAULT_VOICE.phrases);
      rows.push(`voicestudio  ${file.padEnd(13)} end→text  ${String(Math.round(raceAt - end)).padStart(5)} ms  (${first.index === 0 ? 'VoiceStudio' : 'whisper'} first; local end ${Math.round(localEndAt - end)}, whisper ${Math.round(whisperAt - end)}, VoiceStudio ${serverAt ? Math.round(serverAt - end) : '—'}; first partial ${firstPartial})  said "${said}"  heard "${text}"`);
      expect(text.length).toBeGreaterThan(0);
      await sleep(300);
    }
  }, 180_000);

  it('the pre-roll: a capture that opened 700 ms into the sentence, without and with the ring', async () => {
    expect(server).not.toBeNull();
    const samples = speech('calendar.wav');
    const openAt = 8000 + Math.round(0.7 * 16000) + 16000; // "Jarvis," is ~1 s; 700 ms into the rest
    const live = samples.subarray(openAt);
    const late = createSentenceCapture({ rate: 16000, config: DEFAULT_ENDPOINT });
    const ringed = createSentenceCapture({ rate: 16000, config: DEFAULT_ENDPOINT, history: samples.subarray(Math.max(0, openAt - 48000), openAt) });
    for (const capture of [late, ringed]) {
      for (let at = 0; at < live.length; at += 320) {
        const state = capture.push(live.subarray(at, at + 320));
        if (state === 'done' || state === 'nothing') break;
      }
    }
    const a = late.wav() ? (await transcribe(late.wav()!)).text : '(nothing)';
    const b = ringed.wav() ? afterWakePhrase((await transcribe(ringed.wav()!)).text, DEFAULT_VOICE.phrases) : '(nothing)';
    rows.push(`pre-roll     opened 700 ms late, no ring: "${a}"`);
    rows.push(`pre-roll     opened 700 ms late, 3 s ring (wake phrase cut): "${b}"  [${ringed.preRollMs} ms of pre-roll]`);
    expect(b.toLowerCase()).toContain('what is on my calendar');
  }, 60_000);
});
