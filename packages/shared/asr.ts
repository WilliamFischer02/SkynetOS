/**
 * Which engine turns a sentence into text (docs/11 § Speech → hearing; docs/07 § Voice).
 *
 * `whisper`, the default, is whisper-server on 127.0.0.1 holding large-v3-turbo: the capture window
 * hands main one WAV once the endpointer has heard 1,100 ms of quiet, and whisper answers it whole.
 * No partials, so nothing to show while he speaks, and the 1.1 s wait is most of the delay.
 *
 * `voicestudio` (2026-11-11, William: "snappier turns") streams the sentence as it is heard to
 * VoiceStudio's own speech platform on 127.0.0.1:3900: 16 kHz PCM16 in ~100 ms frames over its
 * WebSocket (`/v1/audio/transcriptions/stream?sr=16000&pcm=1&model=<id>`), partial text back as he
 * speaks, and a `final` when its recogniser decides the utterance is over. The local endpointer
 * ends the sentence after 600 ms of quiet on this backend instead of 1,100, and whichever of the
 * two ends it first ends it. If VoiceStudio is down, refuses the model, or says nothing in time,
 * whisper transcribes the same WAV and the log says so: a sentence is never lost to the backend.
 *
 * The protocol, read from VoiceStudio's backend/api/routers/capture_ws.py: binary frames of raw
 * int16 mono PCM (no type prefix; that is only its `aec=1` mode); `{"type":"input_audio.end"}` ends
 * the input; the server sends `session.started`, `status` (loading, ready), `partial`, `final`
 * (`final_kind` `utterance` mid-session, `summary` at the end) and `error`. Main never asks for the
 * summary: VoiceStudio runs its own refinement before sending it, measured at 4,054 ms on this PC,
 * so the utterance finals are the text.
 */

export type AsrBackend = 'whisper' | 'voicestudio';

export interface VoiceAsrSettings {
  backend: AsrBackend;
  /** VoiceStudio, 127.0.0.1 only (`ws://` or `http://`; the path is always the stream's). */
  url: string;
  /**
   * A VoiceStudio dictation model id. `sherpa-parakeet-tdt-v3` is the one installed on this PC
   * (offline-kind: re-decoded every 0.8 s for partials); `sherpa-zipformer-en-20m` is the true
   * streaming recogniser, 44 MB, downloaded from VoiceStudio's Model Catalogue.
   */
  model: string;
}

export const DEFAULT_VOICE_ASR: VoiceAsrSettings = { backend: 'whisper', url: 'ws://127.0.0.1:3900', model: 'sherpa-parakeet-tdt-v3' };

/** VoiceStudio's versioned stream route. `/ws/transcribe` is the same handler without `session.started`. */
export const ASR_STREAM_PATH = '/v1/audio/transcriptions/stream';
export const ASR_SAMPLE_RATE = 16000;
/** About 100 ms of audio a frame: the capture window posts a chunk once this much is waiting. */
export const ASR_CHUNK_SAMPLES = 1600;
/**
 * After the capture window has ended the sentence, how long main waits for VoiceStudio's final
 * before whisper transcribes the WAV instead. Measured on parakeet: 150–435 ms after a 600 ms local
 * end; its offline handler commits on a 0.8 s cadence, so 1.2 s covers one tick and the decode.
 */
export const ASR_FINAL_WAIT_MS = 1200;
/**
 * Digital silence sent after the sentence: VoiceStudio commits an utterance once the trailing 0.6 s
 * of its buffer is below its own level floor, which a noisy room would never reach.
 */
export const ASR_END_PAD_MS = 600;

const MODEL_ID = /^[A-Za-z0-9._-]{1,80}$/;

/** `voice.asr` from settings.json, every field present and checked. Anything unknown is the default. */
export function voiceAsrSettings(raw: unknown): VoiceAsrSettings {
  const v = raw && typeof raw === 'object' ? (raw as Partial<Record<keyof VoiceAsrSettings, unknown>>) : {};
  const backend: AsrBackend = v.backend === 'voicestudio' ? 'voicestudio' : 'whisper';
  const url = typeof v.url === 'string' && v.url.trim() ? v.url.trim() : DEFAULT_VOICE_ASR.url;
  const model = typeof v.model === 'string' && v.model.trim() ? v.model.trim() : DEFAULT_VOICE_ASR.model;
  return { backend, url, model };
}

/**
 * The stream's address, or why there is none. Loopback only, and 127.0.0.1 exactly: audio never
 * leaves the machine (docs/07 § Voice), so any other host, a credential in the URL, or a model id
 * that is not a plain name is refused rather than connected to.
 */
export function asrStreamUrl(settings: Pick<VoiceAsrSettings, 'url' | 'model'>): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(settings.url);
  } catch {
    return { ok: false, error: `voice.asr.url is not an address: ${String(settings.url).slice(0, 80)}` };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'http:') return { ok: false, error: 'voice.asr.url must be ws:// or http:// on 127.0.0.1' };
  if (parsed.hostname !== '127.0.0.1') return { ok: false, error: `voice.asr.url must be 127.0.0.1, not ${parsed.hostname}: audio never leaves this machine` };
  if (parsed.username || parsed.password) return { ok: false, error: 'voice.asr.url may not carry a user or password' };
  if (!MODEL_ID.test(settings.model)) return { ok: false, error: `voice.asr.model is not a model id: ${String(settings.model).slice(0, 80)}` };
  const port = parsed.port ? `:${parsed.port}` : '';
  return { ok: true, url: `ws://127.0.0.1${port}${ASR_STREAM_PATH}?sr=${ASR_SAMPLE_RATE}&pcm=1&model=${encodeURIComponent(settings.model)}` };
}

export type AsrEvent =
  | { type: 'started' }
  | { type: 'status'; stage: string }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string; summary: boolean }
  | { type: 'error'; code: string; message: string }
  | { type: 'other' };

const textOf = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/** One message from the stream. Anything that is not JSON, or not one of its events, is `other`. */
export function parseAsrEvent(data: unknown): AsrEvent {
  if (typeof data !== 'string') return { type: 'other' };
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return { type: 'other' };
  }
  if (!message || typeof message !== 'object') return { type: 'other' };
  const m = message as Record<string, unknown>;
  switch (m['type']) {
    case 'session.started': return { type: 'started' };
    case 'status': return { type: 'status', stage: textOf(m['stage']) };
    case 'partial': return { type: 'partial', text: textOf(m['text']) };
    case 'final': return { type: 'final', text: textOf(m['text']), summary: m['final_kind'] !== 'utterance' };
    case 'error': return { type: 'error', code: textOf(m['kind']) || textOf(m['code']) || 'error', message: (textOf(m['message']) || textOf(m['detail']) || 'no reason given').slice(0, 200) };
    default: return { type: 'other' };
  }
}

/** The utterance finals of one sentence, as one line. */
export function joinFinals(finals: readonly string[]): string {
  return finals.map((text) => text.trim()).filter(Boolean).join(' ');
}

const plain = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);

/**
 * The partial worth showing. A partial is the recogniser's current guess at the whole utterance, and
 * now and then it retracts its last word before it has more audio; a guess that is only a shorter
 * prefix of what is already shown is not shown, so the words on screen never step backwards. Any
 * other change (a word heard better, more words) replaces it.
 */
export function stablePartial(shown: string, next: string): string {
  const now = textOf(next);
  if (!now) return textOf(shown);
  const before = plain(shown);
  const after = plain(now);
  if (after.length < before.length && after.every((word, i) => word === before[i])) return textOf(shown);
  return now;
}
