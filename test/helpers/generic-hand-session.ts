/**
 * The generic hand session, as HandFrame messages: real-shaped test data with nobody's hand in it.
 *
 * WHAT THE FILE IS. `gesture-daemon/tests/data/generic-hand-session.json` is TRACKED. It holds three
 * short excerpts of one recorded session (an open hand held still; two deliberate index-to-thumb
 * pinches; a second in which the landmark model reported a false second "hand" a sixth the size of
 * a hand), RETARGETED onto the synthetic test hand by `gesture-daemon/tools/retarget_excerpt.py`.
 * Kept from the session: each bone's direction in every frame (the pose), the timing, where the
 * wrist was, each bone's stretch (the lift's error, a ratio), which joints had measured depth, and
 * the confidences that were sent. Replaced: every bone length and the hand's size, by the synthetic
 * hand's. Not in it at all: any image landmark, any depth reading, the camera's intrinsics, a device
 * serial, a wall-clock time. `gesture-daemon/tests/test_real_hand.py` checks that it is what it says.
 *
 * WHAT THIS DOES. Turns each stored frame back into the message the daemon would have sent, as TEXT
 * (so it goes through the real sanitiser), adding the two things the wire's shape needs and the file
 * does not hold:
 *
 *   image        the rebuilt joints seen through a MADE-UP pinhole camera (`NOMINAL_CAMERA`, the
 *                same figures tests/test_real_hand.py uses; not the real camera's);
 *   palm_normal  out of the palm, from the wrist and the index and little-finger bases, by the
 *                hand's side.
 *
 * Nothing here reads test/fixtures/gesture/ (the owner's own recordings, ignored by git): tests on
 * those skip where they are absent, and the tests on THIS file run everywhere.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const GENERIC_SESSION_PATH = join(process.cwd(), 'gesture-daemon', 'tests', 'data', 'generic-hand-session.json');

/** A made-up camera: focal lengths and centre in pixels of a 640 x 480 picture. tests/test_real_hand.py NOMINAL. */
export const NOMINAL_CAMERA = { fx: 460, fy: 460, cx: 320, cy: 240, width: 640, height: 480 } as const;

/** One hand as the file stores it (its `units` block says the same). */
export interface StoredHand {
  id: number;
  side: 'left' | 'right' | 'unknown';
  /** Hand confidence x 10000, as the daemon sent it then. */
  conf: number;
  /** 63 integers: 21 joints x [x, y, z] in 0.1 mm, camera frame. */
  j: number[];
  /** joint_conf x 100. */
  c: number[];
  /** depth_valid as 21 characters, 1 = measured. */
  v: string;
  /** [x, y, z] in 0.1 mm. */
  palm: number[];
  /** size_m in 0.1 mm. */
  size: number;
}

export interface StoredFrame { t_ms: number; presence: boolean; hands: StoredHand[] }

export interface GenericSessionFile {
  what: string;
  holds: string;
  generic_hand_bones_mm: number[];
  units: Record<string, string>;
  segments: { name: string; from_s: number; to_s: number; is: string; frames: number; hand_frames: number }[];
  frames: Record<string, StoredFrame[]>;
}

export type GenericSegment = 'open-still' | 'pinches' | 'ghost';

let cached: GenericSessionFile | null = null;

/** The file itself, parsed once. */
export function genericSessionFile(): GenericSessionFile {
  cached ??= JSON.parse(readFileSync(GENERIC_SESSION_PATH, 'utf8')) as GenericSessionFile;
  return cached;
}

type V3 = [number, number, number];
const round5 = (value: number): number => Math.round(value * 1e5) / 1e5;

function wireHand(h: StoredHand): Record<string, unknown> {
  const joints: V3[] = [];
  for (let k = 0; k < 21; k++) joints.push([h.j[k * 3]! / 1e4, h.j[k * 3 + 1]! / 1e4, h.j[k * 3 + 2]! / 1e4]);
  const { fx, fy, cx, cy, width, height } = NOMINAL_CAMERA;
  const image = joints.map((p): [number, number] => [round5((fx * p[0] / p[2] + cx) / width), round5((fy * p[1] / p[2] + cy) / height)]);
  // For a right hand, (index base - wrist) x (little-finger base - wrist) points out of the palm.
  const a: V3 = [joints[5]![0] - joints[0]![0], joints[5]![1] - joints[0]![1], joints[5]![2] - joints[0]![2]];
  const b: V3 = [joints[17]![0] - joints[0]![0], joints[17]![1] - joints[0]![1], joints[17]![2] - joints[0]![2]];
  let n: V3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const length = Math.hypot(n[0], n[1], n[2]);
  // A palm with no area (a false detection can be a line) faces the lens, as an engaged hand does.
  n = length > 1e-12 ? [n[0] / length, n[1] / length, n[2] / length] : [0, 0, -1];
  if (h.side === 'left') n = [-n[0], -n[1], -n[2]];
  return {
    id: h.id, side: h.side, watch: false, conf: h.conf / 1e4, joints,
    joint_conf: h.c.map((c) => c / 100), depth_valid: [...h.v].map((ch) => ch === '1'),
    image, palm: h.palm.map((v) => v / 1e4), palm_normal: n.map(round5), size_m: h.size / 1e4
  };
}

/**
 * One excerpt as the lines the daemon would have sent, one JSON text per frame, in order. `seq`
 * counts from 1 within the excerpt; the times are the session's own (milliseconds from its start).
 */
export function genericLines(segment: GenericSegment): string[] {
  const frames = genericSessionFile().frames[segment];
  if (!frames) throw new Error(`${GENERIC_SESSION_PATH} has no excerpt called ${segment}`);
  return frames.map((frame, i) => {
    const t = Math.round(frame.t_ms) * 1_000_000;
    return JSON.stringify({
      type: 'frame', v: 1, seq: i + 1, device: 'generic-hand', t_capture_ns: t, t_emit_ns: t, fps: 60, frame: 'camera',
      presence: frame.presence, hands: frame.hands.map(wireHand), watch: null
    });
  });
}
