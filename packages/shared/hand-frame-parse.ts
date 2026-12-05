/**
 * The sanitiser: an untrusted socket message in, a `DaemonMessage` or nothing out.
 *
 * hand-frame.ts says what the gesture daemon promises to send. This file is what SkynetOS believes,
 * which is less: only a message that has been checked field by field. The socket is loopback and
 * token-checked (docs/13-GESTURE.md § Contract A, S8), and it is still a socket. What arrives on it
 * steers a machine that presses the real mouse button, so nothing is taken on trust:
 *
 *   - A NUMBER IS NOT A NUMBER UNTIL CHECKED. `NaN` compares false with everything, so a NaN
 *     aperture is never "above the release threshold" and a pinch made of NaN never ends. `Infinity`
 *     metres becomes a cursor at the far corner of the desktop. JSON cannot carry either, but
 *     `1e999` parses to Infinity and a caller may hand this function an object that never was JSON.
 *     Every number is `Number.isFinite`; every count and nanosecond stamp is a safe integer; every
 *     length is inside the room (MAX_METRES).
 *   - ARRAYS ARE EXACTLY 21 LONG. Twenty joints would make `joints[20]` undefined in code that
 *     indexes by landmark number; a million would be a denial of service.
 *   - ENUMS COME FROM THE CLOSED SETS in hand-frame.ts. `frame: "screen"` is not a third frame.
 *   - THE VERSION MUST MATCH. A v2 frame is not "probably fine".
 *   - UNKNOWN FIELDS ARE DROPPED. The result is built field by field from the checked values, so
 *     nothing the contract does not name survives, and nothing aliases the input.
 *   - A MALFORMED HAND IS DROPPED, WHOLE, AND ITS FRAME IS KEPT (changed 2026-11-30). A hand is
 *     believed entire or not at all: one bad number in it and the hand is gone. But the frame it
 *     came in is still a frame: it says the daemon is alive, it carries `presence`, and its other
 *     hand may be the one holding a drag. Until that day one bad hand voided its frame, and the
 *     first real recording showed the price: a second hand with an impossible size, for 111 frames,
 *     read as a silent daemon and switched gestures off. Two hands under one id are BOTH dropped:
 *     the id is how a hand is followed, and neither can be said to be the one that was pointing.
 *   - A MALFORMED FRAME IS `null`: a wrong version, a field of the frame itself missing or of the
 *     wrong type, `hands` not an array or longer than MAX_HANDS. There is nothing to keep.
 *   - WHAT WAS DROPPED IS COUNTED. `inspectHandFrame` and `inspectDaemonMessage` return the same
 *     result as the `parse` functions together with how many hands were dropped and how many
 *     values were clamped, so a stream that is losing hands can be seen to be.
 *   - IT NEVER THROWS, whatever it is handed: a string that is not JSON, a getter that throws, a
 *     megabyte of brackets.
 *
 * What is normalised rather than rejected, because rejecting it would punish honest arithmetic and
 * not an attacker, and because the normalised value can do no harm:
 *   - confidences and shares are clamped into 0..1 when within a hundredth of it (a model may say
 *     1.0000001); one that is plainly not a confidence (1.5, -0.5) still drops its hand;
 *   - `palm_normal` is rescaled to unit length when it is within NORMAL_TOLERANCE of it;
 *   - an `image` point beyond the range a hand half out of shot can reach is clamped to that range
 *     (counted): it is still outside the picture, so nothing will be decided from the picture;
 *   - `fps`, which is shown and never acted on, is clamped into 0..1000 (counted);
 *   - a malformed `watch` block becomes `watch: null`, camera only (counted): the watch never
 *     blocks anything (S11), and nothing here acts on it;
 *   - and `-0` stays `-0`.
 * Everything else is accepted as sent or refused: a length is never clamped (a joint moved to the
 * edge of the room is a lie about where the hand is), and neither is a hand size (it is the divisor
 * under every threshold).
 *
 * Pure. Types come from hand-frame.ts and are not redefined here.
 */

import {
  HAND_FRAME_VERSION,
  type CheckLine,
  type DaemonCheck,
  type DaemonHello,
  type DaemonMessage,
  type DaemonPong,
  type DaemonSource,
  type DaemonStatus,
  type DeviceInfo,
  type FrameHand,
  type FrameSpace,
  type FrameWatch,
  type HandFrame,
  type HandSide,
  type QuatTuple,
  type Vec3Tuple
} from './hand-frame.js';

/** MediaPipe's landmark count: the exact length of every per-joint array. */
export const JOINT_COUNT = 21;

/**
 * No length in a message may exceed this, in metres. The Gemini's rated depth range ends near
 * six; ten is "not in this room". It exists so that a finite but absurd number (1e300) cannot reach
 * arithmetic that would overflow it into Infinity.
 */
export const MAX_METRES = 10;

/**
 * Hand size (wrist to middle fingertip) must fall in this range, metres. It is the divisor under
 * every threshold in the machine, so zero, negative or microscopic is not survivable. Adult hands
 * measure 0.16 to 0.21; the range is wide enough for a child's and a giant's.
 */
export const MIN_HAND_SIZE_M = 0.05;
export const MAX_HAND_SIZE_M = 0.4;

/** More hands than this in one frame is not a desk, it is an attack or a bug. */
export const MAX_HANDS = 4;

/** `palm_normal` is accepted when its length is within this of 1, and rescaled to exactly 1. */
export const NORMAL_TOLERANCE = 0.1;

/** Image landmarks are normalised 0..1; a hand half out of shot runs a little past either edge. */
const IMAGE_MIN = -1;
const IMAGE_MAX = 2;

/**
 * No string field is longer than MAX_STRING (a check line's words: MAX_CHECK_TEXT, below), and no text frame longer than MAX_TEXT_CHARS. A full
 * two-hand frame is about 4,000 characters; a quarter of a million is a flood, refused unparsed.
 */
const MAX_STRING = 512;
export const MAX_TEXT_CHARS = 262_144;

/** `hello.proof`: HMAC-SHA256 as 64 lower-case hex characters, and nothing else. */
const PROOF_SHAPE = /^[0-9a-f]{64}$/;

/** The systems check has ten lines (docs/13 § Systems check); the daemon answers eight. */
const MAX_CHECK_LINES = 16;

/**
 * A check line's `value` and `say` may be this long, in UTF-16 code units; every other string field
 * is held to MAX_STRING. A check line is a sentence of measurements, asked for by main and answered
 * once, so a flood is not its risk: on 2026-12-04 the real camera's line 3 came to about 525
 * characters, and at 512 the whole answer was refused and read as a daemon that never answered.
 * The daemon cuts a line to this before it sends it (gesture_daemon/wire_bounds.py mirrors it).
 */
export const MAX_CHECK_TEXT = 2048;

const SPACES: readonly FrameSpace[] = ['camera', 'desk'];
const SIDES: readonly HandSide[] = ['left', 'right', 'unknown'];
const SOURCES: readonly DaemonSource[] = ['orbbec', 'synthetic', 'replay'];
const USB: readonly DeviceInfo['usb'][] = ['usb3', 'usb2', 'unknown'];
const RUNTIMES: readonly ('gpu' | 'cpu')[] = ['gpu', 'cpu'];
const CHECK_IDS: readonly CheckLine['id'][] = [
  'sidecar', 'camera-link', 'camera-streams', 'depth-quality', 'camera-moved', 'model',
  'watch-link', 'watch-clock', 'input-path', 'calibration'
];
const CHECK_STATES: readonly CheckLine['state'][] = ['pass', 'fail', 'skip'];

// ── the primitives: each returns the checked value, or undefined for "refuse" ────────────────────

type Rec = Record<string, unknown>;

/** A plain object or nothing. Arrays, null, functions and boxed primitives are not records. */
const record = (value: unknown): Rec | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Rec) : undefined;

/**
 * An OWN property, or undefined. A field inherited from a polluted `Object.prototype` is not a field
 * the daemon sent.
 */
const own = (object: Rec, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;

const finite = (value: unknown, min = -Number.MAX_VALUE, max = Number.MAX_VALUE): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;

/** A non-negative safe integer: a count, an id, a nanosecond stamp. */
const count = (value: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : undefined;

/** A share or a confidence: finite, clamped into 0..1 (see the header for why clamped, not refused). */
const share = (value: unknown): number | undefined => {
  const n = finite(value, -0.01, 1.01);
  return n === undefined ? undefined : Math.min(1, Math.max(0, n));
};

const metres = (value: unknown): number | undefined => finite(value, -MAX_METRES, MAX_METRES);

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= MAX_STRING ? value : undefined;

const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

const oneOf = <T extends string>(value: unknown, set: readonly T[]): T | undefined =>
  typeof value === 'string' && (set as readonly string[]).includes(value) ? (value as T) : undefined;

/** An array of exactly `length`, every element passing `each`. A fresh array: nothing aliases the input. */
function exactly<T>(value: unknown, length: number, each: (element: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value) || value.length !== length) return undefined;
  const out: T[] = [];
  for (let i = 0; i < length; i++) {
    const checked = each(value[i]);
    if (checked === undefined) return undefined;
    out.push(checked);
  }
  return out;
}

const vec3 = (value: unknown, each: (element: unknown) => number | undefined = metres): Vec3Tuple | undefined =>
  exactly(value, 3, each) as Vec3Tuple | undefined;

/** A unit vector, rescaled to exactly unit length when it arrives within NORMAL_TOLERANCE of it. */
function unitVec3(value: unknown): Vec3Tuple | undefined {
  const v = vec3(value, (element) => finite(element, -2, 2));
  if (!v) return undefined;
  const length = Math.hypot(v[0], v[1], v[2]);
  if (Math.abs(length - 1) > NORMAL_TOLERANCE) return undefined;
  return [v[0] / length, v[1] / length, v[2] / length];
}

// ── the narrower parsers ─────────────────────────────────────────────────────────────────────────

/** How many values of the hand being parsed were clamped. Reset by `inspectHand`; parsing is synchronous. */
let clampedNow = 0;

/** An image coordinate: any finite number, pulled into the range a hand half out of shot can reach. */
const imageCoordinate = (value: unknown): number | undefined => {
  const n = finite(value);
  if (n === undefined) return undefined;
  if (n < IMAGE_MIN || n > IMAGE_MAX) {
    clampedNow += 1;
    return Math.min(IMAGE_MAX, Math.max(IMAGE_MIN, n));
  }
  return n;
};

/** One hand, or null. Every per-joint array is exactly 21 long. */
export function parseFrameHand(raw: unknown): FrameHand | null {
  return inspectHand(raw).hand;
}

/** One hand or null, and how many of its values were clamped rather than refused. */
function inspectHand(raw: unknown): { hand: FrameHand | null; clamped: number } {
  clampedNow = 0;
  const hand = checkedHand(raw);
  return { hand, clamped: hand ? clampedNow : 0 };
}

function checkedHand(raw: unknown): FrameHand | null {
  try {
    const o = record(raw);
    if (!o) return null;
    const id = count(own(o, 'id'));
    const side = oneOf(own(o, 'side'), SIDES);
    const watch = bool(own(o, 'watch'));
    const conf = share(own(o, 'conf'));
    const joints = exactly(own(o, 'joints'), JOINT_COUNT, (joint) => vec3(joint));
    const joint_conf = exactly(own(o, 'joint_conf'), JOINT_COUNT, share);
    const depth_valid = exactly(own(o, 'depth_valid'), JOINT_COUNT, bool);
    const image = exactly(own(o, 'image'), JOINT_COUNT, (point) =>
      exactly(point, 2, imageCoordinate) as [number, number] | undefined
    );
    const palm = vec3(own(o, 'palm'));
    const palm_normal = unitVec3(own(o, 'palm_normal'));
    const size_m = finite(own(o, 'size_m'), MIN_HAND_SIZE_M, MAX_HAND_SIZE_M);
    if (
      id === undefined || side === undefined || watch === undefined || conf === undefined || !joints ||
      !joint_conf || !depth_valid || !image || !palm || !palm_normal || size_m === undefined
    ) {
      return null;
    }
    return { id, side, watch, conf, joints, joint_conf, depth_valid, image, palm, palm_normal, size_m };
  } catch {
    return null;
  }
}

/** The watch block of a frame. `null` in the message is a valid answer (camera only), so absence is `undefined`. */
function parseFrameWatch(raw: unknown): FrameWatch | null | undefined {
  if (raw === null) return null;
  const o = record(raw);
  if (!o) return undefined;
  const t_ns = count(own(o, 't_ns'));
  // A wrist cannot turn faster than a few tens of rad/s; 200 is "the sensor is lying".
  const gyro = vec3(own(o, 'gyro'), (element) => finite(element, -200, 200));
  const quat = exactly(own(o, 'quat'), 4, (element) => finite(element, -1.01, 1.01)) as QuatTuple | undefined;
  const energy = share(own(o, 'energy'));
  const rawPinch = own(o, 'pinch_p');
  const pinch_p = rawPinch === null ? null : share(rawPinch);
  const delay_ms = finite(own(o, 'delay_ms'), -10_000, 10_000);
  const rate_hz = finite(own(o, 'rate_hz'), 0, 10_000);
  const rawBattery = own(o, 'battery');
  const battery = rawBattery === null ? null : finite(rawBattery, 0, 100);
  if (
    t_ns === undefined || !gyro || !quat || energy === undefined || pinch_p === undefined ||
    delay_ms === undefined || rate_hz === undefined || battery === undefined
  ) {
    return undefined;
  }
  return { t_ns, gyro, quat, energy, pinch_p, delay_ms, rate_hz, battery };
}

/** What the sanitiser did to one frame: the frame it believed, and what it could not. */
export interface FrameInspection {
  /** The frame as the machine may use it, or null when the frame itself is malformed. */
  frame: HandFrame | null;
  /** Hands that were in the message and are not in `frame`: malformed, or sharing an id. */
  droppedHands: number;
  /** Values that were out of range where that is harmless, and were clamped instead of refused. */
  clamped: number;
  /** The watch block was malformed and the frame carries `watch: null` instead. */
  watchDropped: boolean;
}

const NO_FRAME: FrameInspection = { frame: null, droppedHands: 0, clamped: 0, watchDropped: false };

/** `type: 'frame'`. The one message the machine acts on, so the one checked hardest. */
export function parseHandFrame(raw: unknown): HandFrame | null {
  return inspectHandFrame(raw).frame;
}

/**
 * `parseHandFrame`, with the account: how many hands were dropped, how many values clamped.
 * A frame with no usable hand is still a frame, with `presence` kept. Never throws.
 */
export function inspectHandFrame(raw: unknown): FrameInspection {
  try {
    const o = record(raw);
    if (!o || own(o, 'type') !== 'frame' || own(o, 'v') !== HAND_FRAME_VERSION) return NO_FRAME;
    let clamped = 0;
    const seq = count(own(o, 'seq'));
    const device = text(own(o, 'device'));
    const t_capture_ns = count(own(o, 't_capture_ns'));
    const t_emit_ns = count(own(o, 't_emit_ns'));
    // Shown, never acted on: any finite rate is kept, inside the range a camera can have.
    const rawFps = finite(own(o, 'fps'));
    const fps = rawFps === undefined ? undefined : Math.min(1000, Math.max(0, rawFps));
    if (fps !== undefined && fps !== rawFps) clamped += 1;
    const frame = oneOf(own(o, 'frame'), SPACES);
    const presence = bool(own(o, 'presence'));
    const rawHands = own(o, 'hands');
    if (
      seq === undefined || device === undefined || t_capture_ns === undefined || t_emit_ns === undefined ||
      fps === undefined || frame === undefined || presence === undefined ||
      !Array.isArray(rawHands) || rawHands.length > MAX_HANDS
    ) {
      return NO_FRAME;
    }
    // The watch never blocks anything (S11): a block that does not check out is "no watch", and is counted.
    const parsedWatch = parseFrameWatch(own(o, 'watch'));
    const watchDropped = parsedWatch === undefined;
    const watch = parsedWatch === undefined ? null : parsedWatch;

    // A bad hand is dropped; the frame, its presence and its other hands stand.
    const checked: FrameHand[] = [];
    const seen = new Map<number, number>();
    let droppedHands = 0;
    for (let i = 0; i < rawHands.length; i++) {
      const inspected = inspectHand(rawHands[i]);
      if (!inspected.hand) {
        droppedHands += 1;
        continue;
      }
      clamped += inspected.clamped;
      seen.set(inspected.hand.id, (seen.get(inspected.hand.id) ?? 0) + 1);
      checked.push(inspected.hand);
    }
    // Two hands under one id cannot both be "the hand that was pointing": the id is how a hand is followed.
    // Neither is believed.
    const hands = checked.filter((hand) => seen.get(hand.id) === 1);
    droppedHands += checked.length - hands.length;
    return {
      frame: { type: 'frame', v: HAND_FRAME_VERSION, seq, device, t_capture_ns, t_emit_ns, fps, frame, presence, hands, watch },
      droppedHands,
      clamped,
      watchDropped
    };
  } catch {
    return NO_FRAME;
  }
}

function parseDevice(raw: unknown): DeviceInfo | null | undefined {
  if (raw === null) return null;
  const o = record(raw);
  if (!o) return undefined;
  const name = text(own(o, 'name'));
  const serial = text(own(o, 'serial'));
  const firmware = text(own(o, 'firmware'));
  const usb = oneOf(own(o, 'usb'), USB);
  if (name === undefined || serial === undefined || firmware === undefined || usb === undefined) return undefined;
  return { name, serial, firmware, usb };
}

function parseModel(raw: unknown): DaemonHello['model'] | undefined {
  if (raw === null) return null;
  const o = record(raw);
  if (!o) return undefined;
  const name = text(own(o, 'name'));
  const runtime = oneOf(own(o, 'runtime'), RUNTIMES);
  const warm_ms = finite(own(o, 'warm_ms'), 0, 3_600_000);
  if (name === undefined || runtime === undefined || warm_ms === undefined) return undefined;
  return { name, runtime, warm_ms };
}

/** `type: 'hello'`: the first message on every connection. */
export function parseHello(raw: unknown): DaemonHello | null {
  try {
    const o = record(raw);
    if (!o || own(o, 'type') !== 'hello' || own(o, 'v') !== HAND_FRAME_VERSION) return null;
    const daemon = text(own(o, 'daemon'));
    const source = oneOf(own(o, 'source'), SOURCES);
    const device = parseDevice(own(o, 'device'));
    const model = parseModel(own(o, 'model'));
    const t_mono_ns = count(own(o, 't_mono_ns'));
    const t_wall_ms = finite(own(o, 't_wall_ms'), 0, Number.MAX_SAFE_INTEGER);
    if (
      daemon === undefined || source === undefined || device === undefined || model === undefined ||
      t_mono_ns === undefined || t_wall_ms === undefined
    ) {
      return null;
    }
    // `proof` (the answer to main's nonce) is kept only when it is exactly what a proof looks like:
    // 64 lower-case hex characters. Anything else is dropped, not refused: a hello without a usable
    // proof is still a hello, and it is main's check (gesture-daemon.ts `helloProves`) that refuses it.
    const rawProof = own(o, 'proof');
    const proof = typeof rawProof === 'string' && PROOF_SHAPE.test(rawProof) ? rawProof : undefined;
    const hello: DaemonHello = { type: 'hello', v: HAND_FRAME_VERSION, daemon, source, device, model, t_mono_ns, t_wall_ms };
    return proof === undefined ? hello : { ...hello, proof };
  } catch {
    return null;
  }
}

function parseStatusWatch(raw: unknown): DaemonStatus['watch'] | undefined {
  if (raw === null) return null;
  const o = record(raw);
  if (!o) return undefined;
  const rate_hz = finite(own(o, 'rate_hz'), 0, 10_000);
  const delay_ms = finite(own(o, 'delay_ms'), -10_000, 10_000);
  const delay_jitter_ms = finite(own(o, 'delay_jitter_ms'), 0, 10_000);
  const rawBattery = own(o, 'battery');
  const battery = rawBattery === null ? null : finite(rawBattery, 0, 100);
  const lost = count(own(o, 'lost'));
  if (rate_hz === undefined || delay_ms === undefined || delay_jitter_ms === undefined || battery === undefined || lost === undefined) {
    return undefined;
  }
  return { rate_hz, delay_ms, delay_jitter_ms, battery, lost };
}

/** `type: 'status'`: once a second. Shown, never acted on, and still checked. */
export function parseStatus(raw: unknown): DaemonStatus | null {
  try {
    const o = record(raw);
    if (!o || own(o, 'type') !== 'status') return null;
    const ms = (key: string): number | undefined => finite(own(o, key), 0, 3_600_000);
    const t_mono_ns = count(own(o, 't_mono_ns'));
    const fps_color = finite(own(o, 'fps_color'), 0, 1000);
    const fps_depth = finite(own(o, 'fps_depth'), 0, 1000);
    const dropped = count(own(o, 'dropped'));
    const dropped_total = count(own(o, 'dropped_total'));
    const infer_ms_p50 = ms('infer_ms_p50');
    const infer_ms_p95 = ms('infer_ms_p95');
    const pipeline_ms_p50 = ms('pipeline_ms_p50');
    const pipeline_ms_p95 = ms('pipeline_ms_p95');
    const rawShare = own(o, 'depth_valid_share');
    const depth_valid_share = rawShare === null ? null : share(rawShare);
    const rawGravity = own(o, 'gravity');
    const gravity = rawGravity === null ? null : unitVec3(rawGravity);
    const watch = parseStatusWatch(own(o, 'watch'));
    if (
      t_mono_ns === undefined || fps_color === undefined || fps_depth === undefined || dropped === undefined ||
      dropped_total === undefined || infer_ms_p50 === undefined || infer_ms_p95 === undefined ||
      pipeline_ms_p50 === undefined || pipeline_ms_p95 === undefined || depth_valid_share === undefined ||
      gravity === undefined || watch === undefined
    ) {
      return null;
    }
    const status: DaemonStatus = {
      type: 'status', t_mono_ns, fps_color, fps_depth, dropped, dropped_total, infer_ms_p50, infer_ms_p95,
      pipeline_ms_p50, pipeline_ms_p95, depth_valid_share, gravity, watch
    };
    // `hands_omitted_total` is optional (an older daemon does not send it). Kept only when it is a
    // count; anything else is left out, not refused: it is shown and never acted on, and a status
    // that is otherwise sound still carries the watch and the rates. Never present as `undefined`.
    const hands_omitted_total = count(own(o, 'hands_omitted_total'));
    return hands_omitted_total === undefined ? status : { ...status, hands_omitted_total };
  } catch {
    return null;
  }
}

const checkText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= MAX_CHECK_TEXT ? value : undefined;

function parseCheckLine(raw: unknown): CheckLine | undefined {
  const o = record(raw);
  if (!o) return undefined;
  const n = count(own(o, 'n'), 10);
  const id = oneOf(own(o, 'id'), CHECK_IDS);
  const state = oneOf(own(o, 'state'), CHECK_STATES);
  const value = checkText(own(o, 'value'));
  const rawSay = own(o, 'say');
  const say = rawSay === undefined ? null : checkText(rawSay);
  if (n === undefined || n < 1 || id === undefined || state === undefined || value === undefined || say === undefined) return undefined;
  return say === null ? { n, id, state, value } : { n, id, state, value, say };
}

/** `type: 'check'`: the daemon's lines of the systems check. */
export function parseCheck(raw: unknown): DaemonCheck | null {
  try {
    const o = record(raw);
    if (!o || own(o, 'type') !== 'check') return null;
    const rawLines = own(o, 'lines');
    const took_ms = finite(own(o, 'took_ms'), 0, 3_600_000);
    if (!Array.isArray(rawLines) || rawLines.length > MAX_CHECK_LINES || took_ms === undefined) return null;
    const lines: CheckLine[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      const line = parseCheckLine(rawLines[i]);
      if (!line) return null;
      lines.push(line);
    }
    return { type: 'check', lines, took_ms };
  } catch {
    return null;
  }
}

/**
 * Why `parseCheck` refused this answer, in words, so main can say so at once instead of waiting
 * out its timer and calling the daemon silent. Null when it is not a check at all (including text
 * that is not JSON, or longer than MAX_TEXT_CHARS), and when it is a check that parses. Names only
 * what main knows: a line's position, and its name when the name is one of the ten. Never throws.
 */
export function checkRefusal(raw: unknown): string | null {
  try {
    let value = raw;
    if (typeof value === 'string') {
      if (value.length > MAX_TEXT_CHARS) return null;
      value = JSON.parse(value) as unknown;
    }
    const o = record(value);
    if (!o || own(o, 'type') !== 'check' || parseCheck(o)) return null;
    const rawLines = own(o, 'lines');
    if (!Array.isArray(rawLines)) return 'it has no list of lines';
    if (rawLines.length > MAX_CHECK_LINES) return `it has ${rawLines.length} lines, more than the ${MAX_CHECK_LINES} allowed`;
    for (let i = 0; i < rawLines.length; i++) {
      const line = record(rawLines[i]);
      const id = line ? oneOf(own(line, 'id'), CHECK_IDS) : undefined;
      const where = id ? `line ${i + 1} (${id})` : `line ${i + 1}`;
      for (const key of ['value', 'say'] as const) {
        const words = line ? own(line, key) : undefined;
        if (typeof words === 'string' && words.length > MAX_CHECK_TEXT) {
          return `${where}: its ${key} is ${words.length} characters, over the ${MAX_CHECK_TEXT} allowed`;
        }
      }
      if (!parseCheckLine(rawLines[i])) return `${where} is not a check line SkynetOS reads (its number, name, state or words)`;
    }
    return 'its took_ms is not a number of milliseconds';
  } catch {
    return null;
  }
}

/** `type: 'pong'`. */
export function parsePong(raw: unknown): DaemonPong | null {
  try {
    const o = record(raw);
    if (!o || own(o, 'type') !== 'pong') return null;
    const id = count(own(o, 'id'));
    const t_client_ms = finite(own(o, 't_client_ms'), 0, Number.MAX_SAFE_INTEGER);
    const t_mono_ns = count(own(o, 't_mono_ns'));
    if (id === undefined || t_client_ms === undefined || t_mono_ns === undefined) return null;
    return { type: 'pong', id, t_client_ms, t_mono_ns };
  } catch {
    return null;
  }
}

/**
 * Anything the socket delivered, to a `DaemonMessage` or null.
 *
 * Accepts the text frame itself (parsed here, so a caller cannot forget the try/catch) or a value
 * that has already been through `JSON.parse`. Never throws.
 */
export function parseDaemonMessage(raw: unknown): DaemonMessage | null {
  return inspectDaemonMessage(raw).message;
}

/** What the sanitiser did to one message. For anything but a frame the three counts are zero and false. */
export interface MessageInspection {
  message: DaemonMessage | null;
  droppedHands: number;
  clamped: number;
  watchDropped: boolean;
}

const NO_MESSAGE: MessageInspection = { message: null, droppedHands: 0, clamped: 0, watchDropped: false };
const whole = (message: DaemonMessage | null): MessageInspection => (message ? { ...NO_MESSAGE, message } : NO_MESSAGE);

/**
 * `parseDaemonMessage`, with the account of what was dropped and clamped on the way. A refused
 * message is `message: null`; it is still a message that ARRIVED, and whoever counts liveness
 * should count it (gesture-os.ts: liveness is "a message arrived"). Never throws.
 */
export function inspectDaemonMessage(raw: unknown): MessageInspection {
  try {
    let value = raw;
    if (typeof value === 'string') {
      if (value.length > MAX_TEXT_CHARS) return NO_MESSAGE;
      value = JSON.parse(value) as unknown;
    }
    const o = record(value);
    if (!o) return NO_MESSAGE;
    switch (own(o, 'type')) {
      case 'frame': {
        const inspected = inspectHandFrame(o);
        return { message: inspected.frame, droppedHands: inspected.droppedHands, clamped: inspected.clamped, watchDropped: inspected.watchDropped };
      }
      case 'hello':
        return whole(parseHello(o));
      case 'status':
        return whole(parseStatus(o));
      case 'check':
        return whole(parseCheck(o));
      case 'pong':
        return whole(parsePong(o));
      default:
        return NO_MESSAGE;
    }
  } catch {
    return NO_MESSAGE;
  }
}
