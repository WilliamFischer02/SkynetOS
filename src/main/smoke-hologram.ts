import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { LEVEL_BANDS, type AudioLevels } from '@shared/speech-levels.js';
import type { SpeechState } from '@shared/speech.js';
import type { TurnState } from '@shared/turn.js';
import type { VoiceStatus } from '@shared/voice.js';
import { openHologramForSmoke } from './services/hologram-window.js';

/**
 * The JARVIS window, photographed in every turn state (docs/11 § The window).
 *
 * Part of `npm run smoke:shots` (index.ts, SKYNET_SMOKE_SHOTS_ONLY). The window is opened the
 * write-nothing way (`openHologramForSmoke`), then fed the same events main fans out to it from
 * services/turn.ts, services/voice.ts and services/speech.ts, as if a turn were happening: READY,
 * LISTENING with a partial, HEARD, THINKING, SPEAKING with speech levels, ACTING at step 2 of 5,
 * WAITING FOR YOU, DONE, FAILED with a dropped command. One capture per state, at the saved size
 * and once more at a DESK-like 640x1080, so the orb, the strip, the caption and the control bar
 * can be looked at without anyone having to say each sentence out loud.
 *
 * Why fabricated events and not a real turn: a real one needs a microphone, a wake word, whisper
 * and Claude, none of which a capture should start. The events are the window's whole input, so
 * what it draws for them is exactly what it would draw for the real thing. Nothing here reaches
 * the board, the turn engine or settings. SKYNET_SMOKE_HOLOGRAM=0 skips it.
 */

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const now = Date.now();
const SENTENCE = 'So what is on my calendar for tomorrow afternoon?';
const base = (phase: TurnState['phase'], extra: Partial<TurnState> = {}): TurnState =>
  ({ turnId: 7, phase, since: now - 1200, progressAt: now - 300, mic: 'closed', acked: false, origin: 'voice', ...extra });

/** A plausible spectrum for a voice: energy in the low-mid bands, little above 5 kHz. */
function levels(rms: number): AudioLevels {
  const shape = [0.35, 0.8, 1, 0.85, 0.6, 0.4, 0.2, 0.1];
  return { t: Date.now(), bands: Array.from({ length: LEVEL_BANDS }, (_, i) => Math.min(1, rms * (shape[i] ?? 0.1) * (0.85 + Math.random() * 0.3))), rms };
}

interface Shot {
  name: string;
  turn: TurnState;
  speech?: SpeechState;
  /** Microphone levels are streamed while the shot settles. */
  mic?: number;
  /** Speech levels are streamed while the shot settles. */
  voice?: number;
}

const SHOTS: Shot[] = [
  { name: 'ready', turn: base('idle', { turnId: 0, since: 0, progressAt: 0, origin: undefined }) },
  { name: 'listening', turn: base('listening', { mic: 'speech', micKind: 'wake', partial: 'So what is on my calendar' }), mic: 0.55 },
  { name: 'heard', turn: base('heard', { transcript: SENTENCE }) },
  { name: 'thinking', turn: base('thinking', { transcript: SENTENCE, detail: 'ASKING CLAUDE' }) },
  {
    name: 'speaking',
    turn: base('speaking', { transcript: SENTENCE, saying: 'Two things tomorrow afternoon, sir: the dentist at two, and the stream at six.', resume: 'thinking' }),
    speech: { speaking: true, text: 'Two things tomorrow afternoon, sir: the dentist at two, and the stream at six.', progress: 0.4, level: 0.7, via: 'server' },
    voice: 0.65
  },
  { name: 'acting', turn: base('acting', { transcript: 'Open my stream manager in Firefox.', detail: 'DESKTOP', step: { index: 1, of: 5, label: 'FOCUS FIREFOX' } }) },
  { name: 'waiting', turn: base('waiting', { transcript: 'Open the stream thing.', question: 'STREAM MANAGER, STREAM DECK, OR STREAMER.BOT?' }) },
  { name: 'done', turn: base('done', { transcript: 'Open my stream manager in Firefox.', summary: 'STREAM MANAGER IS UP IN FIREFOX' }) },
  { name: 'failed', turn: base('failed', { transcript: 'Open the thing.', error: 'NOTHING MATCHED "THE THING"', dropped: 'and mute the mic' }) }
];

const VOICE_ON: VoiceStatus = { phase: 'waiting', enabled: true, muted: false, word: 'jarvis', device: 'Shure MV7', model: 'ggml-base.en.bin' };
const SPEECH_QUIET: SpeechState = { speaking: false };

export async function captureHologramStates(outDir: string): Promise<void> {
  const { win, close } = openHologramForSmoke();
  try {
    if (win.webContents.isLoading()) {
      await new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()));
    }
    win.webContents.on('console-message', (event) => {
      if (String(event.level) !== 'info') console.log(`[hologram:${String(event.level)}] ${event.message}`);
    });
    win.showInactive();
    await wait(2200); // GL init, fonts, the first frames of the orb
    const send = (channel: string, payload: unknown): void => { if (!win.isDestroyed()) win.webContents.send(channel, payload); };
    send('voice:state', VOICE_ON);

    const run = async (tag: string): Promise<void> => {
      for (const shot of SHOTS) {
        send('speech:state', shot.speech ?? SPEECH_QUIET);
        send('turn:state', shot.turn);
        // Levels stream at the capture window's rate (~20 Hz) so the orb has something to move to.
        const until = Date.now() + 700;
        while (Date.now() < until) {
          if (shot.mic !== undefined) send('voice:levels', levels(shot.mic));
          if (shot.voice !== undefined) send('speech:levels', levels(shot.voice));
          await wait(50);
        }
        const image = await win.webContents.capturePage();
        const name = `holo-${tag}-${shot.name}.png`;
        writeFileSync(join(outDir, name), image.toPNG());
        console.log(`[smoke] ${name}  ${image.getSize().width}x${image.getSize().height}`);
      }
    };

    const b = win.getBounds();
    await run(`${b.width}`);
    // DESK-like: tall and narrow, as it sits beside a terminal. The savers are off, so nothing is written.
    win.setBounds({ x: b.x, y: Math.max(0, b.y + b.height - 1080), width: 640, height: 1080 }, false);
    await wait(900);
    await run('640x1080');
    win.setBounds(b, false);
    send('turn:state', SHOTS[0]!.turn);
  } catch (err) {
    console.log(`[smoke] hologram capture FAILED: ${(err as Error).message}`);
  } finally {
    close();
  }
}
