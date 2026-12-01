/**
 * `gesture.os`, `gesture.daemon` and `gesture.watch` in settings.json, read the careful way.
 *
 * settings.json is a file a person edits by hand. `GestureSettings` (gesture-os-status.ts) says what
 * may be in it; this says what main BELIEVES, which is less: every field checked, every missing or
 * malformed one replaced by its default, and the one switch true only for a literal `true` (S5).
 *
 * Pure. Used by src/main/services/gesture-os.ts and gesture-daemon.ts, and by their tests.
 */

import { GESTURE_DAEMON_PORT, GESTURE_WATCH_PORT } from './hand-frame.js';
import { DEFAULT_WATCH_BUTTONS, DEFAULT_WATCH_WRIST } from './gesture-os-status.js';

/**
 * The emergency stop's default accelerator (S3), in Electron's notation.
 *
 * Why this chord. Ctrl is the ONLY key the machine can hold (os-command.ts: zoom is Ctrl + wheel),
 * so it is the only modifier that can be stuck down when the stop is needed. Windows matches a
 * hotkey on its exact modifiers: a stop key WITHOUT Ctrl would not fire while an injected Ctrl is
 * stuck, which is exactly when it is wanted. So the chord contains Ctrl. Alt is added because
 * Ctrl+Backspace deletes a word in every text box. Backspace because it is large, found without
 * looking, and nothing claims the chord: this repo registers only Ctrl+Alt+D (dictation); Windows
 * reserves Ctrl+Alt+Del, Ctrl+Shift+Esc, Ctrl+Alt+Tab and the arrows on Intel graphics; Remote
 * Desktop takes Ctrl+Alt+End, Home, Break, Ins and the +/- keys; Claude's own quick entry is
 * Ctrl+Alt+Space; Ctrl+Alt+Enter is a terminal's full screen; and Ctrl+Alt+<letter> is AltGr+<letter>
 * on half the world's keyboards, where it types a character.
 */
export const DEFAULT_STOP_KEY = 'Control+Alt+Backspace';

export type DaemonPerception = 'auto' | 'mediapipe' | 'litert';

export interface GestureOsConfig {
  /** `gesture.os.enabled`: true only when the file holds a literal `true`. */
  enabled: boolean;
  stopKey: string;
  zoomStart: 'palms' | 'pinch';
  scrollGrab: boolean;
  daemon: {
    /** `gesture.daemon.home`, or null when the file does not say. */
    home: string | null;
    port: number;
    watchPort: number;
    /** Null: say nothing and let the daemon choose (its `auto`). */
    perception: DaemonPerception | null;
    source: 'orbbec' | 'synthetic';
  };
  watch: {
    wrist: 'left' | 'right';
    buttons: 'body' | 'hand';
    /** 1..255, or null when the file does not say. */
    hapticStrength: number | null;
  };
}

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : {});
const oneOf = <T extends string>(value: unknown, set: readonly T[], fallback: T): T =>
  typeof value === 'string' && (set as readonly string[]).includes(value) ? (value as T) : fallback;

/** A port a person may pick: whole, unprivileged, real. Anything else is the default. */
function port(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : fallback;
}

/** An accelerator is words joined by `+`: letters, digits, nothing a shell or a path would notice. */
const ACCELERATOR = /^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,4}$/;

/** The `gesture` block of settings.json (or anything else) to the configuration main acts on. */
export function gestureOsConfig(rawGesture: unknown): GestureOsConfig {
  const gesture = record(rawGesture);
  const os = record(gesture['os']);
  const daemon = record(gesture['daemon']);
  const watch = record(gesture['watch']);
  const stopKey = typeof os['stopKey'] === 'string' && ACCELERATOR.test(os['stopKey'].trim()) ? os['stopKey'].trim() : DEFAULT_STOP_KEY;
  const home = typeof daemon['home'] === 'string' && daemon['home'].trim() ? daemon['home'].trim() : null;
  const strength = watch['hapticStrength'];
  const perception = daemon['perception'];
  return {
    enabled: os['enabled'] === true,
    stopKey,
    zoomStart: oneOf(os['zoomStart'], ['palms', 'pinch'] as const, 'palms'),
    scrollGrab: os['scrollGrab'] === true,
    daemon: {
      home,
      port: port(daemon['port'], GESTURE_DAEMON_PORT),
      watchPort: port(daemon['watchPort'], GESTURE_WATCH_PORT),
      perception: perception === 'auto' || perception === 'mediapipe' || perception === 'litert' ? perception : null,
      source: oneOf(daemon['source'], ['orbbec', 'synthetic'] as const, 'orbbec')
    },
    watch: {
      wrist: oneOf(watch['wrist'], ['left', 'right'] as const, DEFAULT_WATCH_WRIST),
      buttons: oneOf(watch['buttons'], ['body', 'hand'] as const, DEFAULT_WATCH_BUTTONS),
      hapticStrength: typeof strength === 'number' && Number.isFinite(strength) ? Math.min(255, Math.max(1, Math.round(strength))) : null
    }
  };
}

/**
 * Why this accelerator cannot be the emergency stop, or null when it can.
 *
 * The one rule: it must contain Ctrl, for the reason beside DEFAULT_STOP_KEY. A stop key that a
 * stuck Ctrl disables is not a stop key, so the machine is not armed with one (gesture-os.ts).
 */
export function stopKeyProblem(accelerator: string): string | null {
  const parts = accelerator.split('+').map((part) => part.trim().toLowerCase());
  if (parts.length < 2 || parts.some((part) => !part)) {
    return `The emergency stop key "${accelerator}" is not a key chord. Set gesture.os.stopKey to something like ${DEFAULT_STOP_KEY}.`;
  }
  const hasCtrl = parts.some((part) => part === 'control' || part === 'ctrl' || part === 'commandorcontrol' || part === 'cmdorctrl');
  if (!hasCtrl) {
    return `The emergency stop key "${accelerator}" has no Ctrl in it. Ctrl is the one key gestures can hold, and a stuck Ctrl would stop that chord from firing. Use ${DEFAULT_STOP_KEY}, or another chord with Ctrl.`;
  }
  return null;
}

/**
 * Where the Python environment and the model weights live (docs/13 § Where data lives):
 * `gesture.daemon.home`, else the environment's `SKYNET_GESTURE_HOME`, else
 * `%LOCALAPPDATA%/SkynetOS/gesture`. Empty when none of the three can be known.
 */
export function resolveGestureHome(configured: string | null, env: Record<string, string | undefined>): string {
  if (configured) return configured;
  const fromEnv = env['SKYNET_GESTURE_HOME'];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const local = env['LOCALAPPDATA'];
  if (local && local.trim()) return `${local.trim().replace(/[\\/]+$/, '')}/SkynetOS/gesture`;
  return '';
}
