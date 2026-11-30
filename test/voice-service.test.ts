/**
 * The pure half of voice control: the wake grammar script, the lines it prints, what whisper returns,
 * whether the install can run, and how the grammar tells a command from a question.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOICE,
  FOLLOW_UP_HEARD_WINDOW_MS,
  FOLLOW_UP_NO_SPEECH_MAX_MS,
  FOLLOW_UP_NO_SPEECH_MIN_MS,
  FOLLOW_UP_PAUSE_MS,
  clampFollowUpNoSpeech,
  mayListenAgain,
  parseWakeLine,
  transcriptOf,
  voiceReadiness,
  wakeScript,
  type VoiceListen
} from '@shared/voice.js';
import { resolveIntent, type IntentContext } from '@shared/intent.js';
import { turnView } from '@shared/turn.js';
import { dispatch, reportMic, resetTurn, speechQuietMs, turnState } from '../src/main/services/turn.js';

describe('the wake grammar', () => {
  it('holds exactly the phrases it is given, and nothing else', () => {
    const script = wakeScript(['hey jarvis', 'jarvis']);
    expect(script).toContain("$choices.Add('hey jarvis')");
    expect(script).toContain("$choices.Add('jarvis')");
    expect(script.match(/\$choices\.Add\(/g)).toHaveLength(2);
    // No dictation grammar, which is what would let it transcribe anything at all.
    expect(script).not.toMatch(/DictationGrammar/);
  });

  it('prints its confidence the same way in every locale', () => {
    // A German or French Windows prints 0,95 unless told otherwise.
    expect(wakeScript(['jarvis'])).toContain('InvariantCulture');
  });

  it('refuses a phrase that is not plain words', () => {
    expect(() => wakeScript(["jarvis'); Remove-Item C:\\ -Recurse #"])).toThrow();
    expect(() => wakeScript([])).toThrow();
  });
});

describe('the lines the sidecar prints', () => {
  it('reads readiness, a wake with its confidence, and a fatal error', () => {
    expect(parseWakeLine('READY listening for: hey jarvis / jarvis')).toEqual({ type: 'ready' });
    expect(parseWakeLine('WAKE 0.95 hey jarvis')).toEqual({ type: 'wake', confidence: 0.95, phrase: 'hey jarvis' });
    expect(parseWakeLine('FATAL no default input device')).toEqual({ type: 'fatal', message: 'no default input device' });
  });

  it('copes with a comma for a decimal point', () => {
    expect(parseWakeLine('WAKE 0,81 jarvis')).toEqual({ type: 'wake', confidence: 0.81, phrase: 'jarvis' });
  });

  it('treats anything else as not a wake', () => {
    expect(parseWakeLine('WARNING: something').type).toBe('other');
    expect(parseWakeLine('WAKE nonsense').type).toBe('other');
  });
});

describe('what whisper returns', () => {
  it('keeps the words and drops its markers for non-speech', () => {
    expect(transcriptOf({ text: ' Give me manual control.\n' })).toBe('Give me manual control.');
    expect(transcriptOf({ text: ' [BLANK_AUDIO]\n' })).toBe('');
    expect(transcriptOf({ text: ' (keyboard clicking) Zoom in.' })).toBe('Zoom in.');
    expect(transcriptOf({ text: ' ... ' })).toBe('');
    expect(transcriptOf(null)).toBe('');
  });
});

describe('whether the install can run', () => {
  const settings = { ...DEFAULT_VOICE, server: 'C:/whisper-server.exe', serverModel: 'C:/model.bin' };

  it('says what is missing, in order', () => {
    expect(voiceReadiness({ ...settings, server: '' }, { server: false, model: true, recogniser: true })).toMatchObject({ ok: false });
    expect(voiceReadiness(settings, { server: false, model: true, recogniser: true })).toMatchObject({ ok: false, error: expect.stringContaining('SERVER') });
    expect(voiceReadiness(settings, { server: true, model: false, recogniser: true })).toMatchObject({ ok: false, error: expect.stringContaining('MODEL') });
    expect(voiceReadiness(settings, { server: true, model: true, recogniser: true })).toEqual({ ok: true });
  });

  it('refuses wake phrases the grammar could not hold', () => {
    expect(voiceReadiness({ ...settings, phrases: ['hey, jarvis!'] }, { server: true, model: true, recogniser: true })).toMatchObject({ ok: false });
  });
});

describe('a command, or a question for the Face', () => {
  const context: IntentContext = { boardId: 'root', nodes: [], edges: [], selectedId: null, actor: 'voice' };

  it('marks a sentence that is not a command at all as not understood — that one goes to the Face', () => {
    const intent = resolveIntent('what did I work on yesterday', context);
    expect(intent.kind).toBe('unknown');
    expect(intent.kind === 'unknown' && intent.understood).toBe(false);
  });

  it('marks a command that could not be carried out as understood — that one is not sent anywhere', () => {
    const intent = resolveIntent('select the stalker', context);
    expect(intent.kind).toBe('unknown');
    expect(intent.kind === 'unknown' && intent.understood).toBe(true);
  });

  it('lets voice close its own microphone', () => {
    for (const phrase of ['stop listening', 'hey jarvis, mute', 'voice off']) {
      expect(resolveIntent(phrase, context)).toMatchObject({ kind: 'view', action: { type: 'voiceControl', on: false } });
    }
  });
});

describe('the MATRIX and the board, by voice', () => {
  const context: IntentContext = { boardId: 'root', nodes: [], edges: [], selectedId: null, actor: 'voice' };

  it('opens and leaves the MATRIX', () => {
    expect(resolveIntent('open the matrix', context)).toMatchObject({ kind: 'view', action: { type: 'matrix', open: true } });
    expect(resolveIntent('hey jarvis, close the matrix', context)).toMatchObject({ kind: 'view', action: { type: 'matrix', open: false } });
  });

  it('zooms in on the board, written the way the speech engine actually heard it', () => {
    expect(resolveIntent('Zoom in on the board.', context)).toMatchObject({ kind: 'view', action: { type: 'zoom', to: 'in' } });
  });
});

describe('the follow-up window (docs/07 § Voice)', () => {
  const waiting = { phase: 'waiting', enabled: true } as const;
  const on = { followUp: true };
  /** The turn has ENDED (2026-09-27): every rule below is tested with the turn out of the way. */
  const ended = { phase: 'done', mic: 'closed' } as const;

  it('opens only right after JARVIS has answered a sentence heard within 20 s', () => {
    expect(mayListenAgain(waiting, on, 1200, false, ended)).toBe(true);
    expect(mayListenAgain(waiting, on, FOLLOW_UP_HEARD_WINDOW_MS, false, ended)).toBe(true);
    expect(mayListenAgain(waiting, on, FOLLOW_UP_HEARD_WINDOW_MS + 1, false, ended)).toBe(false);
    expect(mayListenAgain(waiting, on, Number.POSITIVE_INFINITY, false, ended)).toBe(false);
    expect(mayListenAgain(waiting, on, -1, false, ended)).toBe(false);
  });

  it('never opens while voice is off, unavailable, starting or already listening', () => {
    for (const phase of ['off', 'unavailable', 'starting', 'listening', 'thinking'] as const) {
      expect(mayListenAgain({ phase, enabled: phase !== 'off' }, on, 500, false, ended)).toBe(false);
    }
    expect(mayListenAgain({ phase: 'waiting', enabled: false }, on, 500, false, ended)).toBe(false);
  });

  it('does not chain from silence: after a follow-up heard nothing, the wake phrase is needed again', () => {
    expect(mayListenAgain(waiting, on, 500, true, ended)).toBe(false);
  });

  it('is removed entirely by voice.followUp: false', () => {
    expect(mayListenAgain(waiting, { followUp: false }, 500, false, ended)).toBe(false);
    expect(DEFAULT_VOICE.followUp).toBe(true);
  });

  it('keeps its silence budget within bounds and waits for the room to go quiet first', () => {
    expect(clampFollowUpNoSpeech(DEFAULT_VOICE.followUpNoSpeechMs)).toBe(5000);
    expect(clampFollowUpNoSpeech(100)).toBe(FOLLOW_UP_NO_SPEECH_MIN_MS);
    expect(clampFollowUpNoSpeech(60_000)).toBe(FOLLOW_UP_NO_SPEECH_MAX_MS);
    expect(clampFollowUpNoSpeech('nonsense')).toBe(DEFAULT_VOICE.followUpNoSpeechMs);
    const request: VoiceListen = { captureLabel: '', followUp: true, noSpeechMs: clampFollowUpNoSpeech(5000) };
    expect(request.noSpeechMs).toBeGreaterThanOrEqual(FOLLOW_UP_NO_SPEECH_MIN_MS);
    expect(request.noSpeechMs).toBeLessThanOrEqual(FOLLOW_UP_NO_SPEECH_MAX_MS);
    expect(FOLLOW_UP_PAUSE_MS).toBeGreaterThan(0);
  });

  it('waits for the TURN to end, not for a line to stop being spoken (2026-09-27)', () => {
    // The first live session: the planner's read-back finished, the follow-up opened, and only
    // then did the plan start moving things. Now nothing opens while the turn is still going.
    for (const phase of ['listening', 'heard', 'thinking', 'speaking', 'acting'] as const) {
      expect(mayListenAgain(waiting, on, 500, false, { phase, mic: 'closed' })).toBe(false);
    }
    // A failed turn never opens it.
    expect(mayListenAgain(waiting, on, 500, false, { phase: 'failed', mic: 'closed' })).toBe(false);
    // Done, a question asked (waiting) and idle may, under every other rule as before.
    for (const phase of ['done', 'waiting', 'idle'] as const) {
      expect(mayListenAgain(waiting, on, 500, false, { phase, mic: 'closed' })).toBe(true);
      expect(mayListenAgain(waiting, on, FOLLOW_UP_HEARD_WINDOW_MS + 1, false, { phase, mic: 'closed' })).toBe(false);
      expect(mayListenAgain(waiting, on, 500, true, { phase, mic: 'closed' })).toBe(false);
      expect(mayListenAgain(waiting, { followUp: false }, 500, false, { phase, mic: 'closed' })).toBe(false);
    }
    // Never with a sentence held (it is the next turn), never over an open microphone.
    expect(mayListenAgain(waiting, on, 500, false, { phase: 'done', mic: 'closed', pending: 'open notepad' })).toBe(false);
    expect(mayListenAgain(waiting, on, 500, false, { phase: 'done', mic: 'open' })).toBe(false);
  });

  it('leaves the wake grammar and its lines exactly as they were', () => {
    expect(parseWakeLine('WAKE 0.95 hey jarvis')).toEqual({ type: 'wake', confidence: 0.95, phrase: 'hey jarvis' });
    expect(wakeScript(['jarvis'])).not.toMatch(/follow/i);
  });
});

describe('the pre-roll ring and the light (2026-11-11)', () => {
  it('shows the ring\'s `standby` exactly as a closed microphone', () => {
    resetTurn();
    expect(turnState().mic).toBe('closed');
    // The ring opening while nothing is being heard changes nothing on screen.
    const before = turnState();
    expect(reportMic('standby')).toBe(true);
    expect(turnState()).toBe(before);
    // A sentence capture lights it; `standby` after it puts it out just as `closed` would.
    expect(reportMic('open', { kind: 'wake' })).toBe(true);
    expect(turnState()).toMatchObject({ phase: 'listening', mic: 'open', micKind: 'wake' });
    expect(reportMic('speech')).toBe(true);
    expect(turnState().mic).toBe('speech');
    expect(reportMic('standby')).toBe(true);
    expect(turnState()).toMatchObject({ phase: 'heard', mic: 'closed', detail: 'TRANSCRIBING' });
    expect(turnView(turnState()).mic).toBe(false);
    expect(reportMic('bogus')).toBe(false);
    resetTurn();
  });

  it('knows how long JARVIS has been quiet, so the ring never starts on his own line', () => {
    resetTurn();
    dispatch({ type: 'speakStart', text: 'Done.' }, 1000);
    expect(speechQuietMs(1500)).toBe(0);
    dispatch({ type: 'speakEnd' }, 2000);
    expect(speechQuietMs(2600)).toBe(600);
    const listen: VoiceListen = { captureLabel: '', id: 3, preRollMs: 250, stream: true };
    expect(listen.preRollMs).toBe(250);
    resetTurn();
  });

  it('is on by default at 3 s, and the whisper backend stays the default', () => {
    expect(DEFAULT_VOICE.preRollMs).toBe(3000);
    expect(DEFAULT_VOICE.asr?.backend).toBe('whisper');
  });
});
