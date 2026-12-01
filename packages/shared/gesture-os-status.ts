/**
 * Gesture control of the desktop, as the rest of SkynetOS sees it: one status, six requests.
 *
 * The daemon speaks HandFrames (hand-frame.ts), the machine decides (gesture-os.ts), the injector
 * presses (os-command.ts). This file is the fourth contract: what main tells a window about all of
 * that, and the few things a window may ask of main. The service is src/main/services/gesture-os.ts;
 * the screen is the GESTURE panel in the JARVIS window (docs/13-GESTURE.md, docs/11).
 *
 * THIS FILE IS THE CONTRACT between main and the windows. Types and constants only.
 *
 * Every channel here is USER-ONLY: in neither AGENT_METHODS nor REMOTE_METHODS. An agent cannot
 * switch hands on, and a phone cannot (docs/13 § Safety, S5). `gestureOs:rearm` is narrower still:
 * it is sent only from a real key press or a real click on the control, never from a sentence and
 * never from a gesture (S3), which is why the intent grammar has no word for it.
 */

import type { CheckLine, DaemonHello, DaemonSource, DeviceInfo } from './hand-frame.js';
import type { OsIndicator, OsProgress } from './gesture-os.js';
import type { HeldState } from './os-command.js';

/** The channels, spelled once. `gestureOs:state` is pushed by main; the rest are invoked. */
export const GESTURE_OS_CHANNELS = {
  status: 'gestureOs:status',
  state: 'gestureOs:state',
  setEnabled: 'gestureOs:setEnabled',
  resume: 'gestureOs:resume',
  pause: 'gestureOs:pause',
  rearm: 'gestureOs:rearm',
  check: 'gestureOs:check'
} as const;

/**
 * Where the whole system is, coarsely. The machine's own indicator is finer and lives beside it.
 *
 *   off       the switch is off: no daemon, no injector, no camera open.
 *   starting  the switch went on; the daemon and the injector are being started.
 *   checking  the systems check is running.
 *   paused    everything is up and the machine is paused. EVERY start ends here (S2).
 *   armed     the machine is running: hands can move the pointer.
 *   stopped   the emergency stop is latched (S3). Only `rearm` leaves it, and it leaves to `paused`.
 *   fault     something that must be there is not: the reason is in `say`.
 */
export type GestureOsPhase = 'off' | 'starting' | 'checking' | 'paused' | 'armed' | 'stopped' | 'fault';

/**
 * What is missing, when something is. Each has its own designed state in the panel.
 *
 *   not-installed    the Python environment is not there: "Run: npm run gesture:install".
 *   not-shipped      a packaged build without `gesture-daemon/` beside it. Builds made since
 *                    2026-12-01 carry it (electron-builder.yml, docs/09); an older one does not.
 *   not-starting     the daemon was launched and did not say ready, or keeps dying.
 *   daemon-lost      it was running and stopped answering.
 *   camera-missing   the daemon is up and the Gemini is not on the bus.
 *   injector-failed  the input helper did not start, so nothing can be driven.
 *   no-stop-key      the emergency-stop chord could not be registered.
 */
export type GestureOsFault =
  | 'not-installed' | 'not-shipped' | 'not-starting' | 'daemon-lost' | 'camera-missing' | 'injector-failed' | 'no-stop-key';

export interface GestureOsStatus {
  /** `gesture.os.enabled`, the one switch (S5). */
  enabled: boolean;
  phase: GestureOsPhase;
  /** What the hands are doing right now, from the machine. Null while off or starting. */
  indicator: OsIndicator | null;
  /** Aperture, its rate, hand separation: what the live trace draws. Null while off. */
  progress: OsProgress | null;
  /** The daemon as it last described itself. Null when it is not running. */
  daemon: {
    source: DaemonSource;
    /** Null when the camera is not on the bus: shown broken, never hidden. */
    device: DeviceInfo | null;
    model: DaemonHello['model'];
    /** Measured over the last second. */
    fps: number;
    dropped: number;
    /** Capture stamp to socket write inside the daemon, ms. */
    pipelineMsP95: number;
  } | null;
  /** The injector as it last reported. Null when it is not running or its report is stale. */
  injector: { held: HeldState; blocked: boolean } | null;
  /** The watch, when one is streaming. Null is "camera only", a valid mode (S11). */
  watch: { rateHz: number; delayMs: number; battery: number | null } | null;
  /** The last systems check, all ten lines, or null before one has run. */
  check: CheckLine[] | null;
  /** Socket message in, commands handed to the injector: main's share of motion-to-intent, ms. */
  decideMs: { p50: number; p95: number } | null;
  /** SkynetOS itself is running elevated, which it must not be: S7 cannot be judged from there. */
  elevated: boolean;
  /**
   * The emergency-stop accelerator AS REGISTERED with Windows, in Electron's notation, or null
   * when the registration was refused (another program has the chord): `say` then says so, and
   * nothing arms without a working stop key.
   */
  stopKey: string | null;
  /** Why the phase is 'fault', as a code the panel designs a state for. `say` is the sentence. */
  fault: GestureOsFault | null;
  /** The pinch thresholds in force, as aperture over hand size: the two lines on the live trace. */
  pinch: { on: number; off: number } | null;
  /** One sentence for the person, when there is something to say: a fault, a refusal, what to do. */
  say: string | null;
}

export const GESTURE_OS_OFF: GestureOsStatus = {
  enabled: false,
  phase: 'off',
  indicator: null,
  progress: null,
  daemon: null,
  injector: null,
  watch: null,
  check: null,
  decideMs: null,
  elevated: false,
  stopKey: null,
  fault: null,
  pinch: null,
  say: null
};

/** What every request answers with: whether it was done, and the sentence to say when it was not. */
export interface GestureOsReply {
  ok: boolean;
  status: GestureOsStatus;
  say: string | null;
  /**
   * Set on the answers a window has to treat specially. `show-hand`: a sentence asked to arm and
   * the ten-second wait is open ("Open your hand, close it, open it again."); nothing is armed yet.
   * `asked-too-often`: three such waits in a minute; voice arming is refused for the next minute.
   * A wait that ends with no hand has no reply to carry a code: it arrives in the pushed `say`.
   */
  code?: GestureOsReplyCode;
}

export type GestureOsReplyCode = 'show-hand' | 'asked-too-often';

/** Settings under `gesture` in settings.json. Everything has a default; `os.enabled` defaults OFF. */
export interface GestureSettings {
  os?: {
    /** The one switch. Written only by `gestureOs:setEnabled`, the tray, or the file. */
    enabled?: boolean;
    /** The emergency-stop accelerator, in Electron's notation. */
    stopKey?: string;
    /** How a two-hand zoom begins. William chooses at the desk; both are built. */
    zoomStart?: 'palms' | 'pinch';
    /** Thumb to middle finger scrolls. Off until he asks for it. */
    scrollGrab?: boolean;
  };
  daemon?: {
    /** Where the Python environment and weights live. Default %LOCALAPPDATA%/SkynetOS/gesture. */
    home?: string;
    port?: number;
    watchPort?: number;
    /** Which landmark model. `mediapipe` until `litert` has been judged on real frames. */
    perception?: 'auto' | 'mediapipe' | 'litert';
    source?: 'orbbec' | 'synthetic';
  };
  watch?: {
    /**
     * Which wrist wears the watch: that hand is the pointer hand. William, 2026-11-29: the RIGHT.
     * The gyro correlation still decides which tracked hand it is; this names its side.
     */
    wrist?: 'left' | 'right';
    /**
     * Which way the watch's buttons face on the arm: toward the body (the elbow) or toward the
     * hand. It fixes the sign of the watch's axes against the forearm. His: toward the body.
     */
    buttons?: 'body' | 'hand';
    /** How hard the short haptics are, 1..255. The first build's "double" was not clearly felt. */
    hapticStrength?: number;
  };
}

/** William's answers, as the defaults until settings.json says otherwise. */
export const DEFAULT_WATCH_WRIST = 'right' as const;
export const DEFAULT_WATCH_BUTTONS = 'body' as const;

/**
 * The injector's report goes stale. Main hands the machine `report: null` when the last one is
 * older than this, and the machine then drives nothing: a dead injector must not look like a
 * quiet one.
 */
export const INJECT_REPORT_STALE_MS = 300;

/** Main steps the machine at least this often when no frame arrives, so silence is noticed. */
export const GESTURE_TICK_MS = 50;
