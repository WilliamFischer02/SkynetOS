/**
 * HandFrame v1: what the gesture daemon says about your hands, sixty times a second.
 *
 * The daemon (gesture-daemon/, Python) owns the Orbbec Gemini 335 and the watch's UDP socket and
 * stamps both on one clock. It publishes on ws://127.0.0.1:<port>/v1?token=<hex>, and everything it
 * publishes is one of the messages below. SkynetOS decides what the hands mean; the daemon never
 * does, and nothing it can be sent moves the mouse (docs/13-GESTURE.md § Contract A).
 *
 * THIS FILE IS THE CONTRACT. gesture-daemon/gesture_daemon/frames.py mirrors it field for field,
 * and test/hand-frame.test.ts holds the two together through the fixtures both sides read
 * (gesture-daemon/tests/fixtures/). Change the shape here, there and in docs/13 in one commit.
 *
 * Types only. The sanitiser that turns an untrusted socket message into one of these lives in
 * hand-frame-parse.ts, because a number that arrives over a socket is not a number until checked.
 *
 * Units and frames:
 *
 *   - Lengths are METRES. Angles are radians. Angular velocity is rad/s.
 *   - `t_*_ns` are integer nanoseconds on the daemon's monotonic clock, counted from the moment the
 *     daemon started, so they stay well inside 2^53 for any run a person will ever leave going.
 *   - frame 'camera' is the Gemini's colour optical frame: +x right, +y DOWN, +z out of the lens.
 *   - frame 'desk' is the calibrated frame every gesture rule is written in: origin at the centre of
 *     the interaction box, +x to William's right, +y UP (against gravity, from the Gemini's IMU),
 *     +z toward William (away from the screen). Re-angling the camera does not change behaviour.
 *     Until a calibration has been pushed, the daemon can only speak 'camera'.
 *   - `image` is the same 21 points in the colour image, normalised 0..1 with y down, in MediaPipe's
 *     landmark order (packages/shared/gesture.ts). It exists so the pose model and the skeleton
 *     view have what they were built on. It is numbers; no picture ever crosses this socket.
 */

export const HAND_FRAME_VERSION = 1;

/** The default loopback port for the daemon's WebSocket. The watch's UDP port is `+1`. */
export const GESTURE_DAEMON_PORT = 7421;
export const GESTURE_WATCH_PORT = 7422;

/** Sidecar silence longer than this releases every button and pauses (docs/13 § Safety, S1). */
export const DAEMON_SILENCE_MS = 200;

export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

export type FrameSpace = 'camera' | 'desk';
export type HandSide = 'left' | 'right' | 'unknown';
export type DaemonSource = 'orbbec' | 'synthetic' | 'replay';

/** One hand in one frame. Arrays are exactly 21 long, in MediaPipe's landmark order. */
export interface FrameHand {
  /** Stable while the hand stays tracked; a hand that is lost and found gets a new id. */
  id: number;
  /** Which hand it is. Decided by the watch when one is worn (`watch`), else by the model. */
  side: HandSide;
  /** True when this hand's angular speed matches the watch's gyro: the pointer hand. */
  watch: boolean;
  /**
   * Detection confidence of the whole hand, 0..1: the landmark model's own score. Nothing in the
   * lift lowers it, except that a hand with no depth anchor at all, or one that contradicts a
   * calibrated size, is sent at 0.25. (Until 2026-11-30 it was halved whenever the bone check
   * failed, which on a real hand was 97 % of frames: docs/13 § What his real hand showed.)
   */
  conf: number;
  /** 21 joints in metres, in the frame the message names. */
  joints: Vec3Tuple[];
  /** Per-joint confidence, 0..1. Low after a bone-length check fails. */
  joint_conf: number[];
  /** True where the joint's depth was MEASURED; false where it fell back to model depth, scaled. */
  depth_valid: boolean[];
  /** 21 points in the colour image, normalised 0..1, y down. */
  image: [number, number][];
  /** Palm centre in metres: the pointer. Median depth at landmarks 0, 5, 9, 13, 17. */
  palm: Vec3Tuple;
  /** Unit normal out of the palm, same frame. */
  palm_normal: Vec3Tuple;
  /** Hand size in metres (wrist to middle fingertip, measured), the scale for every threshold. */
  size_m: number;
}

/** The watch, as of this frame. Null when no watch is streaming: camera-only is a valid mode. */
export interface FrameWatch {
  /** The newest sample's time, already corrected by `delay_ms`, on the daemon's clock. */
  t_ns: number;
  /** Angular velocity, rad/s, watch frame. */
  gyro: Vec3Tuple;
  /** Game rotation vector as x, y, z, w. */
  quat: QuatTuple;
  /** Motion energy 0..1: still against moving. Steers the pointer filter. */
  energy: number;
  /** Pinch probability. NULL until our own model has passed its bar (docs/13 § Watch). */
  pinch_p: number | null;
  /** Estimated link delay, and how many samples a second are really arriving. */
  delay_ms: number;
  rate_hz: number;
  /** Battery percent, or null when the watch has not said. */
  battery: number | null;
}

/** `type: 'frame'`: one per camera frame, even when no hand is in it. */
export interface HandFrame {
  type: 'frame';
  v: typeof HAND_FRAME_VERSION;
  /** Increments by one per frame. A gap is a dropped frame, and is counted. */
  seq: number;
  device: string;
  t_capture_ns: number;
  t_emit_ns: number;
  /** Measured over the last second, not the nominal figure. */
  fps: number;
  frame: FrameSpace;
  /**
   * A hand-sized blob is inside the interaction volume, from depth alone. True with `hands` empty
   * means the model dropped a frame and the engine should COAST, not release a drag.
   */
  presence: boolean;
  hands: FrameHand[];
  watch: FrameWatch | null;
}

export interface DeviceInfo {
  name: string;
  serial: string;
  firmware: string;
  /** 'usb3' is the only passing answer: a Gemini on a USB 2 port cannot carry depth at 60 fps. */
  usb: 'usb3' | 'usb2' | 'unknown';
}

/** `type: 'hello'`: the first message on every connection. */
export interface DaemonHello {
  type: 'hello';
  v: typeof HAND_FRAME_VERSION;
  daemon: string;
  source: DaemonSource;
  /** Null when the camera is not there. The daemon still runs, so the screen can say why. */
  device: DeviceInfo | null;
  /** The landmark model and where it is running. 'cpu' is reported, never hidden. */
  model: { name: string; runtime: 'gpu' | 'cpu'; warm_ms: number } | null;
  t_mono_ns: number;
  t_wall_ms: number;
  /**
   * Proof that what answered is the daemon main started, not a stranger on the port: lower-case hex
   * of HMAC-SHA256(token, nonce), where `nonce` is the `nonce=` main put in the connect URL. Main
   * refuses a hello without a valid one. Optional in the type only so an older fixture still parses.
   */
  proof?: string;
}

/** `type: 'status'`: once a second. Every figure is measured over that second. */
export interface DaemonStatus {
  type: 'status';
  t_mono_ns: number;
  fps_color: number;
  fps_depth: number;
  /** Frames the camera delivered that the pipeline did not finish, this second and in total. */
  dropped: number;
  dropped_total: number;
  /**
   * Hands the model reported that the daemon left out of `hands` because they could not be
   * described sanely (an implausible size, out of reach, a number outside the sanitiser's bounds),
   * in total since it started. The frame still went. Absent from an older daemon.
   */
  hands_omitted_total?: number;
  infer_ms_p50: number;
  infer_ms_p95: number;
  /** Capture stamp to socket write, the daemon's share of motion-to-intent. */
  pipeline_ms_p50: number;
  pipeline_ms_p95: number;
  /** Share of valid depth pixels inside the interaction box, 0..1. Null before calibration. */
  depth_valid_share: number | null;
  /** Gravity from the Gemini's IMU, camera frame, unit length. Null when the IMU is silent. */
  gravity: Vec3Tuple | null;
  watch: { rate_hz: number; delay_ms: number; delay_jitter_ms: number; battery: number | null; lost: number } | null;
}

/** One line of the systems check (docs/13 § Systems check). A tick is never shown without `value`. */
export interface CheckLine {
  /** 1..10, the brief's numbering. The daemon answers 1 to 8; SkynetOS answers 9 and 10. */
  n: number;
  id: 'sidecar' | 'camera-link' | 'camera-streams' | 'depth-quality' | 'camera-moved' | 'model'
    | 'watch-link' | 'watch-clock' | 'input-path' | 'calibration';
  /** 'skip' is not a failure: the watch never blocks boot. */
  state: 'pass' | 'fail' | 'skip';
  /** What was measured, in words a person can read: "59.8 fps depth, 60.0 colour". */
  value: string;
  /** What to do about it, when `state` is 'fail'. */
  say?: string;
}

/** `type: 'check'`: the daemon's answer to a `check` request. */
export interface DaemonCheck {
  type: 'check';
  lines: CheckLine[];
  took_ms: number;
}

export interface DaemonPong {
  type: 'pong';
  id: number;
  t_client_ms: number;
  t_mono_ns: number;
}

export type DaemonMessage = HandFrame | DaemonHello | DaemonStatus | DaemonCheck | DaemonPong;

/**
 * Everything SkynetOS may send the daemon. A CLOSED set, and none of it is input: the daemon has no
 * message that moves a cursor or presses a button, so a page that guesses the token still cannot
 * click anything. Unknown types are counted and ignored.
 */
export type DaemonRequest =
  | { type: 'ping'; id: number; t_client_ms: number }
  | { type: 'check' }
  /** 'idle' drops the camera to a low frame rate: nobody is at the desk. */
  | { type: 'mode'; mode: 'active' | 'idle' }
  /**
   * A tick on the wrist. Ignored without a watch. `strength` is 1..255 (`gesture.watch.hapticStrength`);
   * absent means the pattern's own default. The first build's "double" was too gentle to feel.
   */
  | { type: 'haptic'; pattern: 'tick' | 'double' | 'long'; strength?: number }
  /**
   * How the watch is worn, said once on connect and whenever the setting changes, so the daemon
   * knows it without waiting for a calibration. William, 2026-11-29: right wrist, buttons toward
   * the body. It names the side of the hand the gyro correlation picks and fixes the sign of the
   * watch's axes against the forearm; it does not choose the hand.
   */
  | { type: 'watch'; wrist: 'left' | 'right'; buttons: 'body' | 'hand' }
  /** The calibration SkynetOS holds in userData, pushed on connect and after the wizard. */
  | { type: 'calibration'; calibration: DaemonCalibration | null };

/** The part of the calibration the daemon needs to speak the desk frame. Numbers only. */
export interface DaemonCalibration {
  /** Row-major 3x3 rotation and a translation in metres: desk = R * camera + t. */
  rotation: [number, number, number, number, number, number, number, number, number];
  translation: Vec3Tuple;
  /** Interaction box half-extents in the desk frame, metres. */
  box: Vec3Tuple;
  /** Desk plane height in the desk frame (y of the desk surface), and the keyboard rectangle on it. */
  desk_y: number;
  keyboard: { x0: number; x1: number; z0: number; z1: number } | null;
  /** Measured hand sizes in metres, by side. Scales the model's relative finger depth. */
  hand_size_m: { left: number | null; right: number | null };
  /**
   * The 20 bone lengths in metres measured at calibration, by side, in the order of `BONES` in
   * gesture_daemon/perception/lift.py. The bone-length check judges every frame against these.
   * Null until measured: the daemon then keeps a running median per bone, taken only from frames
   * of an open, near-frontal hand whose joints were measured, and trusts it after 90 such frames.
   */
  bone_lengths_m?: { left: number[] | null; right: number[] | null };
  /**
   * The share of valid depth in the interaction box when this calibration was made: the baseline
   * systems-check line 4 compares against. Without one the daemon holds a fixed 70 % floor.
   */
  depth_baseline?: number | null;
  /**
   * Which wrist wears the watch, when William has said. The gyro correlation still decides which
   * tracked HAND that is; this only lets the daemon name its `side` when the model's label is unsure.
   */
  watch_wrist?: 'left' | 'right' | null;
}
