/**
 * Voice control: what the two halves agree on.
 *
 * The split matters more than the types. Main runs the microphone and produces TEXT; the renderer
 * turns text into a typed command (intent.ts) and acts on it. Main is deliberately ignorant of
 * which room is on screen and what is selected, because those live in the renderer's store, and a
 * second copy of them in main would be a second source of truth about the board — prime directive
 * 2's exact failure mode.
 *
 * So a spoken command travels: wake word → whisper → `voice:heard` → `resolveIntent` → the same
 * command bus a keypress uses, attributed `voice`. Nothing new can be done by voice that could not
 * be done by hand, and deletion still stops at the dialog docs/07 requires.
 */

import { mayFollowUp, type TurnState } from './turn.js';
import { DEFAULT_VOICE_ASR, type VoiceAsrSettings } from './asr.js';
import { DEFAULT_PRE_ROLL_MS } from './voice-capture.js';

export interface VoiceSettings {
  /** OFF by default. Only William's own switch turns it on; see docs/07. */
  enabled: boolean;
  /** The single word the pre-wake grammar contains. Nothing else can be recognised before it. */
  word: string;
  /**
   * `whisper-stream.exe`, absolute, and its ggml model. Both live OUTSIDE this repo — the CUDA
   * build unpacks to about 700 MB and the repo is public — so they are paths, not vendored files.
   * Empty means "not installed", which the status reports rather than crashing on.
   */
  exe: string;
  model: string;
  /**
   * whisper-server.exe, absolute. It holds the model loaded for as long as voice is on, so a sentence
   * costs about a tenth of a second rather than the 1.9 s of starting whisper afresh — measured on
   * William-Desktop, 2026-09-12. It binds 127.0.0.1 and nothing else. `exe` and `model` above are the
   * older one-shot engine, kept for tools/voice-gate.mjs.
   */
  server: string;
  /** The model the server holds. large-v3-turbo: 118–153 ms a sentence once warm, and far more accurate. */
  serverModel: string;
  /** The loopback port the server listens on. */
  port: number;
  /**
   * The wake phrases. A closed grammar: before one of these is heard, nothing else can be recognised.
   * Plain lower-case words only, because they are written into a PowerShell script.
   */
  phrases: string[];
  /**
   * Part of the name of the microphone to open AFTER the wake phrase — "volt", say. Empty means the
   * Windows default. The wake phrase itself always listens to the Windows default: Windows' recogniser
   * can listen to nothing else.
   */
  captureLabel: string;
  /** SDL capture device index, or -1 for whatever Windows calls default. */
  capture: number;
  /** Wake-word confidence below which a hit is ignored, 0 to 1. */
  confidence: number;
  /**
   * After JARVIS has answered a wake-word sentence, open the microphone once more for the next
   * sentence without the wake phrase (docs/07 § Voice, the follow-up window). Silence closes it.
   * `false` removes the window entirely.
   */
  followUp: boolean;
  /** How long a follow-up window waits for speech before closing on silence. */
  followUpNoSpeechMs: number;
  /**
   * The pre-roll ring (2026-11-11, William's ask; docs/07 § Voice): while voice is on, the capture
   * window keeps the last this-many ms of 16 kHz audio in memory, and a wake capture starts with it,
   * so a sentence begun before the microphone opened is heard whole. At most 3,000; 0 turns the ring
   * off and the capture is the one before it (`clampPreRollMs`, packages/shared/voice-capture.ts).
   * File-only, like everything here but the switch.
   */
  preRollMs: number;
  /**
   * Which engine hears a sentence (packages/shared/asr.ts): `whisper` (the default) or VoiceStudio's
   * streaming recogniser on 127.0.0.1 with partials. Partial in the file is filled from
   * `DEFAULT_VOICE_ASR` by `voiceAsrSettings`. File-only.
   */
  asr?: Partial<VoiceAsrSettings>;
}

export const DEFAULT_VOICE: VoiceSettings = {
  enabled: false,
  word: 'jarvis',
  exe: '',
  model: '',
  capture: -1,
  confidence: 0.6,
  server: '',
  serverModel: '',
  port: 47831,
  phrases: ['hey jarvis', 'jarvis'],
  captureLabel: '',
  followUp: true,
  followUpNoSpeechMs: 5000,
  preRollMs: DEFAULT_PRE_ROLL_MS,
  asr: { ...DEFAULT_VOICE_ASR }
};

/* ────────────────────────── the follow-up window ────────────────────────── */

/** The room's echo of JARVIS's last word must not be the first thing the follow-up hears. */
export const FOLLOW_UP_PAUSE_MS = 350;
/** A line spoken this soon after a sentence was heard counts as answering it. */
export const FOLLOW_UP_HEARD_WINDOW_MS = 20_000;
export const FOLLOW_UP_NO_SPEECH_MIN_MS = 2000;
export const FOLLOW_UP_NO_SPEECH_MAX_MS = 8000;

/** The silence budget a follow-up window is allowed to ask for. */
export function clampFollowUpNoSpeech(ms: unknown): number {
  const n = Number(ms);
  if (!Number.isFinite(n)) return DEFAULT_VOICE.followUpNoSpeechMs;
  return Math.max(FOLLOW_UP_NO_SPEECH_MIN_MS, Math.min(FOLLOW_UP_NO_SPEECH_MAX_MS, Math.round(n)));
}

/**
 * May the microphone reopen without the wake phrase? Only when voice is on and idle (`waiting`:
 * not off, not unavailable, not starting, not already listening), the setting allows it, the turn
 * has ENDED (`mayFollowUp`, packages/shared/turn.ts: `done`, or `waiting` on a question, or `idle`;
 * never while thinking, speaking or acting, never after a failure, never with a sentence held), a
 * sentence was heard within the window, and the previous capture did not end in silence: silence
 * ends the exchange, and the next sentence needs the wake phrase again.
 *
 * Until 2026-09-27 the trigger was the END OF A SPOKEN LINE, which is how the follow-up opened after
 * the planner's read-back and before the plan had moved anything. Now it is the end of the turn.
 */
export function mayListenAgain(
  status: Pick<VoiceStatus, 'phase' | 'enabled'>,
  settings: Pick<VoiceSettings, 'followUp'>,
  sinceHeardMs: number,
  lastCaptureWasSilence: boolean,
  turn: Pick<TurnState, 'phase' | 'pending' | 'mic'>
): boolean {
  if (!settings.followUp) return false;
  if (!status.enabled || status.phase !== 'waiting') return false;
  if (!mayFollowUp(turn)) return false;
  if (!Number.isFinite(sinceHeardMs) || sinceHeardMs < 0 || sinceHeardMs > FOLLOW_UP_HEARD_WINDOW_MS) return false;
  return !lastCaptureWasSilence;
}

/** What the board shows before main has said anything. */
export const VOICE_OFF: VoiceStatus = { phase: 'off', enabled: false, muted: false, word: 'hey jarvis' };

/** A wake phrase: plain lower-case words separated by single spaces. Nothing that could escape a script. */
export const WAKE_PHRASE = /^[a-z]+( [a-z]+)*$/;

/**
 * - `off`          switched off. This is the hard mute: every process is stopped, not ignored.
 * - `unavailable`  switched on but it cannot run: no recogniser, no speech engine, no model.
 * - `starting`     the speech engine is loading its model and warming up. The first start after a
 *                  reboot takes longer, while CUDA compiles for this card.
 * - `waiting`      the closed wake grammar is listening, and nothing else is.
 * - `listening`    the wake phrase fired; the capture window has the microphone for one sentence.
 * - `thinking`     the sentence is being transcribed, on this machine.
 */
export type VoicePhase = 'off' | 'unavailable' | 'starting' | 'waiting' | 'listening' | 'thinking';

export interface VoiceStatus {
  phase: VoicePhase;
  enabled: boolean;
  /** The hard mute docs/07 asks for: stops the sidecar outright, not just the handling of it. */
  muted: boolean;
  word: string;
  /** Why it is `unavailable`, in words fit to put on screen. */
  error?: string;
  /** The microphone the last sentence was heard on. */
  device?: string;
  /** The speech model's file name. */
  model?: string;
}

/** One utterance, as heard. Never written to disk. */
export interface VoiceHeard {
  text: string;
  /** The wake word's confidence, which is what opened the microphone at all. */
  confidence: number;
  /** Wake to transcript, in milliseconds, for the record and for tuning. */
  ms: number;
  /** Why there is no text, when something went wrong rather than nobody speaking. */
  error?: string;
  /**
   * The turn this sentence starts (packages/shared/turn.ts). The board reports the turn's end with
   * it (`turn:report`); a report for any other turn is ignored. Absent from an older main.
   */
  turnId?: number;
  /**
   * 2026-11-30, the Workbench by voice (workbench-sentences.ts): whether the JARVIS window's globe was
   * INSIDE when this sentence started its turn. Main's own fact (`hologramWorkbenchHasHands()`),
   * stamped by main as the sentence is handed out, so the window that reads sentences does not have
   * to ask and cannot be a moment behind. Only then is a sentence read as one for the Workbench
   * (`IntentContext.workbench`). Absent from an older main: no sentence is.
   */
  workbench?: { inside: boolean };
}

/**
 * Is this install usable? Pure so the UI can say exactly what is missing without probing disk.
 * The caller supplies the results of its own existence checks.
 */
export function voiceReadiness(
  settings: VoiceSettings,
  present: { server: boolean; model: boolean; recogniser: boolean }
): { ok: true } | { ok: false; error: string } {
  if (!settings.server) return { ok: false, error: 'THE SPEECH ENGINE IS NOT INSTALLED — set voice.server in settings.json' };
  if (!present.server) return { ok: false, error: `WHISPER SERVER NOT FOUND AT ${settings.server}` };
  if (!settings.serverModel) return { ok: false, error: 'NO SPEECH MODEL — set voice.serverModel in settings.json' };
  if (!present.model) return { ok: false, error: `SPEECH MODEL NOT FOUND AT ${settings.serverModel}` };
  if (!present.recogniser) return { ok: false, error: 'WINDOWS HAS NO SPEECH RECOGNISER FOR THE WAKE PHRASE' };
  const phrases = settings.phrases ?? [];
  if (!phrases.length || phrases.some((phrase) => !WAKE_PHRASE.test(phrase))) {
    return { ok: false, error: 'THE WAKE PHRASES MUST BE PLAIN WORDS — for example "hey jarvis"' };
  }
  return { ok: true };
}

/**
 * One sentence from the capture window: its audio, or why there is none. On the streaming backend
 * (`stream` on the listen) the same channel also carries the sentence as it is heard: `chunk`s of
 * 16 kHz PCM16, numbered from 0 by `seq`, for the `voice:listen` numbered `listen`, and then the end,
 * `end: true` with the WAV as on the whisper backend, which whisper hears if the stream fails.
 */
export interface VoiceCapture {
  /** 16 kHz mono WAV of the sentence alone. Absent when nothing was said or the microphone failed. */
  wav?: Uint8Array;
  /** The microphone that was opened, by name. */
  device?: string;
  reason?: 'nothing' | 'error';
  error?: string;
  /** ~100 ms of the sentence as heard, 16 kHz PCM16 little-endian: for VoiceStudio, never kept. */
  chunk?: Uint8Array;
  seq?: number;
  /** The `voice:listen` this answers (`VoiceListen.id`). */
  listen?: number;
  /** The last message of a streamed sentence. */
  end?: boolean;
  /** How much pre-roll from the ring the sentence began with, ms; absent or 0 when none. */
  preRollMs?: number;
}

/**
 * Main to the capture window. Usually: the wake phrase fired, open the microphone for one sentence.
 * Two more kinds ride the same channel (no new channel, docs/07): `standby` (the pre-roll ring:
 * keep the tracks open and the last `preRollMs` in memory while voice is on) and `stop` (end
 * capture `id` now: the streaming server's final came first).
 */
export interface VoiceListen {
  captureLabel: string;
  /** A follow-up window (no wake phrase): silence closes it without a transcript. */
  followUp?: boolean;
  /** How long to wait for speech before closing on silence; the default endpointer's when absent. */
  noSpeechMs?: number;
  /**
   * The rest of a sentence whose words so far ended in a connective (docs/11 § One turn at a time):
   * `noSpeechMs` is the one-time extension (1.8 s) and `maxMs` what is left of the 20 s cap.
   */
  continuation?: boolean;
  maxMs?: number;
  /** Main's number for this capture; its chunks and its end carry it back as `listen`. */
  id?: number;
  /**
   * On a capture: how much of the ring it may start with (a continuation takes only what was heard
   * since its first half closed). With `standby`: how much the ring holds. Absent or 0: none.
   */
  preRollMs?: number;
  /** Stream the sentence as it is heard and end it after 600 ms of quiet (`END_SILENCE_MS_STREAMING`). */
  stream?: boolean;
  /** Hold the pre-roll ring: open the tracks and keep the last `preRollMs` of audio in memory. */
  standby?: boolean;
  /** End capture `id` now. */
  stop?: boolean;
}

/**
 * The capture window's tracks, as they are (docs/11 § One turn at a time): `open` when a sentence
 * capture starts, `speech` when the endpointer hears the sentence begin, `closed` the moment the
 * sentence capture ends. The LISTENING light is driven by this and nothing else. `standby` (the
 * pre-roll ring, 2026-11-11) means the tracks are open for the ring alone and no sentence is being
 * heard: the light shows it exactly as `closed` (`reportMic`, services/turn.ts). CAPTURE WINDOW ONLY
 * (`voice:mic`).
 */
export interface VoiceMicState {
  phase: 'open' | 'speech' | 'closed' | 'standby';
}

/** Main to the board: the wake phrase fired. */
export interface VoiceWake {
  confidence: number;
  phrase: string;
}

/** What the summoned dock is showing. Renderer-only state, typed here beside the events that drive it. */
export interface VoiceMoment {
  stage: 'listening' | 'thinking' | 'nothing' | 'did' | 'asking' | 'sending';
  text?: string;
  say?: string;
}

/**
 * The wake sidecar, as a PowerShell script: Windows' own recogniser with a grammar of the wake phrases
 * and NOTHING else.
 *
 * That is the whole of the "nothing transcribed before the wake word" guarantee, so it is worth being
 * precise about why it holds. A `Choices` grammar can only ever return one of its choices; there is no
 * dictation grammar loaded, so there is no path by which this process emits any other text. It prints
 * READY once, WAKE with a confidence each time a phrase is heard, and FATAL if it cannot run.
 *
 * The confidence is formatted with the invariant culture: on a German or French Windows it would
 * otherwise print "0,95".
 */
export function wakeScript(phrases: readonly string[]): string {
  const clean = phrases.map((phrase) => phrase.trim().toLowerCase());
  if (!clean.length || clean.some((phrase) => !WAKE_PHRASE.test(phrase))) {
    throw new Error('wake phrases must be plain lower-case words');
  }
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Speech',
    '$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine',
    '$choices = New-Object System.Speech.Recognition.Choices',
    ...clean.map((phrase) => `$choices.Add('${phrase}')`),
    '$builder = New-Object System.Speech.Recognition.GrammarBuilder',
    '$builder.Append($choices)',
    '$rec.LoadGrammar((New-Object System.Speech.Recognition.Grammar $builder))',
    "try { $rec.SetInputToDefaultAudioDevice() } catch { Write-Output ('FATAL no default microphone in Windows: ' + $_.Exception.Message); exit 1 }",
    `Write-Output 'READY listening for: ${clean.join(' / ')}'`,
    '$invariant = [System.Globalization.CultureInfo]::InvariantCulture',
    'while ($true) {',
    "  try { $result = $rec.Recognize([TimeSpan]::FromSeconds(30)) } catch { Write-Output ('FATAL ' + $_.Exception.Message); exit 1 }",
    "  if ($result -ne $null) { Write-Output ('WAKE ' + $result.Confidence.ToString('0.00', $invariant) + ' ' + $result.Text) }",
    '}'
  ].join('\r\n');
}

export type WakeLine =
  | { type: 'ready' }
  | { type: 'wake'; confidence: number; phrase: string }
  | { type: 'fatal'; message: string }
  | { type: 'other'; text: string };

/** One line from the sidecar. Anything that is not READY, WAKE or FATAL is only logged. */
export function parseWakeLine(line: string): WakeLine {
  const text = line.trim();
  if (text.startsWith('READY')) return { type: 'ready' };
  if (text.startsWith('FATAL')) return { type: 'fatal', message: text.slice(5).trim() || 'THE WAKE PHRASE FAILED' };
  const match = /^WAKE\s+([0-9]+[.,][0-9]+|[0-9]+)\s+(.+)$/.exec(text);
  if (match) {
    const confidence = Number(match[1]!.replace(',', '.'));
    if (Number.isFinite(confidence)) return { type: 'wake', confidence, phrase: match[2]!.trim().toLowerCase() };
  }
  return { type: 'other', text };
}

/**
 * The words from whisper-server's JSON, with its markers for non-speech removed.
 *
 * Whisper writes "[BLANK_AUDIO]", "(keyboard clicking)" and the like for sounds that are not words. A
 * sentence that is nothing but those, or nothing but punctuation, is no sentence.
 */
export function transcriptOf(raw: unknown): string {
  const text = raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string' ? (raw as { text: string }).text : '';
  const cleaned = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
  return /[a-z0-9]/i.test(cleaned) ? cleaned : '';
}
