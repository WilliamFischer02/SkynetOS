/**
 * The streaming recogniser (2026-11-11, `voice.asr.backend: 'voicestudio'`): the settings, the
 * loopback rule, VoiceStudio's messages, and the client against a socket that plays VoiceStudio's
 * part. The real server is measured by test/asr-stream-live.test.ts, which runs only on request.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ASR_CHUNK_SAMPLES,
  ASR_END_PAD_MS,
  ASR_FINAL_WAIT_MS,
  ASR_STREAM_PATH,
  DEFAULT_VOICE_ASR,
  asrStreamUrl,
  joinFinals,
  parseAsrEvent,
  stablePartial,
  voiceAsrSettings
} from '@shared/asr.js';
import { DEFAULT_VOICE } from '@shared/voice.js';
import { firstHeard, openAsrStream, warmAsrStream, type SocketLike } from '../src/main/services/asr-stream.js';

class FakeSocket implements SocketLike {
  binaryType = 'blob';
  sent: (string | Uint8Array)[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: ArrayBufferView | ArrayBuffer | string): void {
    this.sent.push(typeof data === 'string' ? data : new Uint8Array(ArrayBuffer.isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data));
  }
  close(): void { this.closed = true; }
  open(): void { this.onopen?.({}); }
  say(message: object): void { this.onmessage?.({ data: JSON.stringify(message) }); }
}

function fake(): { connect: (url: string) => FakeSocket; socket: () => FakeSocket } {
  let last: FakeSocket | null = null;
  return { connect: (url) => (last = new FakeSocket(url)), socket: () => last! };
}

const URL_OK = 'ws://127.0.0.1:3900/v1/audio/transcriptions/stream?sr=16000&pcm=1&model=sherpa-parakeet-tdt-v3';

afterEach(() => { vi.useRealTimers(); });

describe('the setting', () => {
  it('is whisper unless the file says voicestudio, and fills what the file leaves out', () => {
    expect(DEFAULT_VOICE.asr).toEqual(DEFAULT_VOICE_ASR);
    expect(DEFAULT_VOICE_ASR.backend).toBe('whisper');
    expect(voiceAsrSettings(undefined)).toEqual(DEFAULT_VOICE_ASR);
    expect(voiceAsrSettings({ backend: 'voicestudio' })).toEqual({ ...DEFAULT_VOICE_ASR, backend: 'voicestudio' });
    expect(voiceAsrSettings({ backend: 'deepgram', url: '  ', model: 7 })).toEqual(DEFAULT_VOICE_ASR);
  });
});

describe('audio never leaves the machine: 127.0.0.1 or nothing', () => {
  it('builds the stream address on loopback, from ws:// or http://', () => {
    expect(asrStreamUrl(DEFAULT_VOICE_ASR)).toEqual({ ok: true, url: URL_OK });
    expect(asrStreamUrl({ url: 'http://127.0.0.1:3900', model: 'sherpa-zipformer-en-20m' })).toEqual({ ok: true, url: `ws://127.0.0.1:3900${ASR_STREAM_PATH}?sr=16000&pcm=1&model=sherpa-zipformer-en-20m` });
    expect(asrStreamUrl({ url: 'ws://127.0.0.1:3900/some/other/path?x=1', model: 'm' })).toEqual({ ok: true, url: `ws://127.0.0.1:3900${ASR_STREAM_PATH}?sr=16000&pcm=1&model=m` });
  });

  it('refuses every other host, a credential, another scheme and a model id that is not a name', () => {
    for (const url of ['ws://localhost:3900', 'ws://192.168.1.20:3900', 'ws://voicestudio.example.com', 'ws://[::1]:3900', 'ws://100.64.0.2:3900', 'wss://127.0.0.1:3900', 'file:///C:/x', 'nonsense']) {
      expect(asrStreamUrl({ url, model: 'm' }).ok).toBe(false);
    }
    expect(asrStreamUrl({ url: 'ws://user:pw@127.0.0.1:3900', model: 'm' }).ok).toBe(false);
    expect(asrStreamUrl({ url: 'ws://127.0.0.1:3900', model: 'a&host=evil' }).ok).toBe(false);
    expect(asrStreamUrl({ url: 'ws://127.0.0.1:3900', model: '' }).ok).toBe(false);
  });
});

describe('VoiceStudio\'s messages (backend/api/routers/capture_ws.py)', () => {
  it('reads partials, utterance finals, the summary, status and errors', () => {
    expect(parseAsrEvent('{"type":"session.started","sample_rate":16000}')).toEqual({ type: 'started' });
    expect(parseAsrEvent('{"type":"status","stage":"ready"}')).toEqual({ type: 'status', stage: 'ready' });
    expect(parseAsrEvent('{"type":"partial","text":" Open  fire. "}')).toEqual({ type: 'partial', text: 'Open fire.' });
    expect(parseAsrEvent('{"type":"final","text":"Open Firefox.","final_kind":"utterance"}')).toEqual({ type: 'final', text: 'Open Firefox.', summary: false });
    expect(parseAsrEvent('{"type":"final","text":"Open Firefox.","final_kind":"summary"}')).toEqual({ type: 'final', text: 'Open Firefox.', summary: true });
    expect(parseAsrEvent('{"type":"error","kind":"asr_model_missing","message":"No speech-to-text model is installed."}')).toEqual({ type: 'error', code: 'asr_model_missing', message: 'No speech-to-text model is installed.' });
    expect(parseAsrEvent('not json')).toEqual({ type: 'other' });
    expect(parseAsrEvent(new Uint8Array(4))).toEqual({ type: 'other' });
  });

  it('joins a sentence\'s finals into one line', () => {
    expect(joinFinals(['Open Firefox.', ' Go to YouTube. ', ''])).toBe('Open Firefox. Go to YouTube.');
  });

  it('never shows the words stepping backwards', () => {
    expect(stablePartial('', 'Open fire.')).toBe('Open fire.');
    expect(stablePartial('Open fire.', 'Open Firefox on Monitor')).toBe('Open Firefox on Monitor');
    expect(stablePartial('open firefox on', 'Open Firefox')).toBe('open firefox on');
    expect(stablePartial('open firefox on', 'Open Firefox in')).toBe('Open Firefox in');
    expect(stablePartial('open firefox', '')).toBe('open firefox');
  });
});

describe('the stream client', () => {
  it('holds chunks until the socket opens, then sends them in order as binary', () => {
    const f = fake();
    const stream = openAsrStream(URL_OK, {}, f.connect);
    expect(f.socket().url).toBe(URL_OK);
    expect(f.socket().binaryType).toBe('arraybuffer');
    stream.send(Uint8Array.from([1, 2]));
    stream.send(Uint8Array.from([3, 4]));
    expect(f.socket().sent).toHaveLength(0);
    f.socket().open();
    stream.send(Uint8Array.from([5, 6]));
    expect(f.socket().sent).toEqual([Uint8Array.from([1, 2]), Uint8Array.from([3, 4]), Uint8Array.from([5, 6])]);
  });

  it('passes partials on, and takes the utterance finals as the text without ever ending the input', async () => {
    const f = fake();
    const partials: string[] = [];
    const finals: string[] = [];
    const stream = openAsrStream(URL_OK, { onPartial: (t) => partials.push(t), onFinal: (t) => finals.push(t) }, f.connect);
    f.socket().open();
    f.socket().say({ type: 'status', stage: 'ready' });
    f.socket().say({ type: 'partial', text: 'Open fire.' });
    f.socket().say({ type: 'final', text: 'Open Firefox.', final_kind: 'utterance' });
    expect(partials).toEqual(['Open fire.']);
    expect(finals).toEqual(['Open Firefox.']);
    expect(await stream.finish()).toEqual({ ok: true, text: 'Open Firefox.', waitedMs: 0 });
    // The summary (and VoiceStudio's refinement before it) is never asked for.
    expect(f.socket().sent.filter((m) => typeof m === 'string')).toEqual([]);
    stream.close();
    expect(f.socket().closed).toBe(true);
  });

  it('pads 600 ms of digital silence at the end and waits for the server\'s own final', async () => {
    const f = fake();
    const stream = openAsrStream(URL_OK, {}, f.connect);
    f.socket().open();
    const pending = stream.finish();
    const pad = f.socket().sent.at(-1) as Uint8Array;
    expect(ASR_END_PAD_MS).toBe(600);
    expect(pad.byteLength).toBe(19_200);
    expect(pad.every((b) => b === 0)).toBe(true);
    f.socket().say({ type: 'final', text: 'Zoom in on the board.', final_kind: 'utterance' });
    const result = await pending;
    expect(result.ok && result.text).toBe('Zoom in on the board.');
  });

  it('gives up after the wait, so whisper can hear the sentence', async () => {
    vi.useFakeTimers();
    const f = fake();
    const failures: string[] = [];
    const stream = openAsrStream(URL_OK, { onFail: (r) => failures.push(r) }, f.connect);
    f.socket().open();
    const pending = stream.finish(ASR_FINAL_WAIT_MS);
    vi.advanceTimersByTime(ASR_FINAL_WAIT_MS + 1);
    expect(await pending).toEqual({ ok: false, reason: `no final within ${ASR_FINAL_WAIT_MS} ms` });
    expect(ASR_FINAL_WAIT_MS).toBe(1200);
    expect(failures).toEqual([]);
  });

  it('fails on the server\'s refusal, a dropped connection, or a close before any final', async () => {
    const refused = fake();
    const reasons: string[] = [];
    const a = openAsrStream(URL_OK, { onFail: (r) => reasons.push(r) }, refused.connect);
    refused.socket().open();
    refused.socket().say({ type: 'error', kind: 'asr_model_missing', message: 'No speech-to-text model is installed.' });
    expect(await a.finish()).toEqual({ ok: false, reason: 'asr_model_missing: No speech-to-text model is installed.' });
    expect(refused.socket().closed).toBe(true);
    // Chunks after a failure go nowhere.
    a.send(Uint8Array.from([1]));
    expect(refused.socket().sent).toHaveLength(0);

    const down = fake();
    const b = openAsrStream(URL_OK, {}, down.connect);
    down.socket().onerror?.({});
    expect((await b.finish()).ok).toBe(false);

    const closed = fake();
    const c = openAsrStream(URL_OK, {}, closed.connect);
    closed.socket().open();
    closed.socket().onclose?.({ code: 1011 });
    const result = await c.finish();
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('1011');

    const thrown = openAsrStream(URL_OK, {}, () => { throw new Error('ECONNREFUSED'); });
    expect(await thrown.finish()).toEqual({ ok: false, reason: 'could not connect — ECONNREFUSED' });
    expect(reasons).toHaveLength(1);
  });

  it('keeps a final that came before the server closed', async () => {
    const f = fake();
    const stream = openAsrStream(URL_OK, {}, f.connect);
    f.socket().open();
    f.socket().say({ type: 'final', text: 'Stop listening.', final_kind: 'utterance' });
    f.socket().onclose?.({ code: 1000 });
    expect(await stream.finish()).toEqual({ ok: true, text: 'Stop listening.', waitedMs: 0 });
  });

  it('sends 100 ms chunks: 1,600 samples, 3,200 bytes', () => {
    expect(ASR_CHUNK_SAMPLES).toBe(1600);
  });
});

describe('warming the model', () => {
  it('connects, waits for ready, and closes without sending any audio', async () => {
    const f = fake();
    const pending = warmAsrStream(URL_OK, 5000, f.connect);
    f.socket().open();
    f.socket().say({ type: 'status', stage: 'loading' });
    f.socket().say({ type: 'status', stage: 'ready' });
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(f.socket().sent).toEqual([]);
    expect(f.socket().closed).toBe(true);
  });

  it('says why when it cannot', async () => {
    const f = fake();
    const pending = warmAsrStream(URL_OK, 5000, f.connect);
    f.socket().say({ type: 'error', kind: 'asr_model_missing', message: 'Download it first.' });
    expect(await pending).toMatchObject({ ok: false, error: 'asr_model_missing: Download it first.' });
  });
});

describe('the first recogniser to write words down answers', () => {
  const later = <T>(ms: number, value: T, fail = false): Promise<T> =>
    new Promise((resolve, reject) => setTimeout(() => (fail ? reject(new Error(String(value))) : resolve(value)), ms));

  it('takes the first words, whichever recogniser they come from', async () => {
    expect(await firstHeard([later(30, 'From VoiceStudio.'), later(5, 'From whisper.')])).toEqual({ text: 'From whisper.', index: 1 });
    expect(await firstHeard([later(5, 'From VoiceStudio.'), later(30, 'From whisper.')])).toEqual({ text: 'From VoiceStudio.', index: 0 });
  });

  it('waits past an empty answer or a failure for the other one', async () => {
    expect(await firstHeard([later(20, 'Open Firefox.'), later(1, '')])).toEqual({ text: 'Open Firefox.', index: 0 });
    expect(await firstHeard([later(1, 'no final within 1200 ms', true), later(20, 'Open Firefox.')])).toEqual({ text: 'Open Firefox.', index: 1 });
  });

  it('is nothing when both heard nothing, and fails only when both failed', async () => {
    expect(await firstHeard([later(1, 'refused', true), later(2, '')])).toEqual({ text: '', index: -1 });
    await expect(firstHeard([later(1, 'refused', true), later(2, 'whisper-server is down', true)])).rejects.toThrow('refused');
    expect(await firstHeard([])).toEqual({ text: '', index: -1 });
  });

  it('closes a stream with a finish still pending, and the finish settles at once', async () => {
    const f = fake();
    const stream = openAsrStream(URL_OK, {}, f.connect);
    f.socket().open();
    const pending = stream.finish(60_000);
    stream.close();
    expect(await pending).toEqual({ ok: false, reason: 'the stream closed with nothing' });
  });
});
