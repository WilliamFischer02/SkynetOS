/**
 * The synthetic hand, in METRES in the desk frame: HandFrames generated from anatomy, not recorded.
 *
 * hand-synth.ts already has the hand: a kinematic skeleton with adult proportions whose joints bend
 * by angles. What it renders is what a WEBCAM landmarker returns: image landmarks normalised to the
 * picture, and world landmarks centred on the hand with no idea where the hand is. The Gemini's
 * daemon speaks a different language (hand-frame.ts): 21 joints in metres at a real place in a real
 * frame, a palm centre, a palm normal, a hand size. hand-synth.ts cannot express "the palm is 12 cm
 * right of the box centre and turned to face the other hand", and that sentence is most of what the
 * OS control machine (gesture-os.ts) reasons about.
 *
 * So this file reuses the skeleton and its poses unchanged, and adds only what metres need:
 *
 *   - PLACEMENT. The hand is put where its palm centre should be, in the desk frame or the camera
 *     frame, and turned by yaw, pitch and roll about that centre. It is placed by the PALM (wrist and
 *     four knuckles), for the reason hand-synth.ts gives: that is the part that stays put when the
 *     fingers move, so a pinch generated here moves the pointer by exactly as much as the anatomy
 *     says and not by an artefact of where the hand was pinned.
 *   - THE POSES the 2026-09-12 vocabulary did not have: the two-finger tap that is the left button
 *     since 2026-11-30 (`pinch2`, and `pinch`, which always names the left button's pose in the
 *     DEFAULT vocabulary), the index-to-thumb pinch it replaced (`pinchIndex`), the thumb-to-middle
 *     pinch of the scroll grab, and the two-finger point. The pinches were found by searching the
 *     skeleton's own joint angles for fingertips 12 mm apart, which is about where two landmark
 *     centres sit when two finger pads touch.
 *   - A PICTURE that is a real projection (since 2026-11-30, when the machine began to read it):
 *     a pinhole with the Gemini's measured focal ratios, 4:3, so a distance measured in `image`
 *     agrees with the same distance measured in `joints`.
 *   - THE DAEMON'S DERIVED FIELDS, computed the way frames.py documents them: `palm` from landmarks
 *     0, 5, 9, 13 and 17, `palm_normal` out of the palm, `size_m` wrist to middle fingertip of the
 *     flat hand (a measurement of the hand, so it does not change as the fingers curl).
 *
 * What it is not, exactly as hand-synth.ts says of itself: it does not model the landmark model's
 * mistakes. Depth holes are a switch (`depthValid: false`: every joint as if on model depth), the
 * hand cut by the edge of the picture is another (`pictureOff`), and it adds gaussian noise in
 * metres when asked and nothing cleverer. A test that passes on it has tested the MACHINE, not the desk.
 *
 * Deterministic: noise comes from the seeded generator the caller passes.
 */

import { HAND_FRAME_VERSION, type FrameHand, type FrameSpace, type HandFrame, type HandSide, type Vec3Tuple } from './hand-frame.js';
import { POSES, gaussian, skeleton, type HandPose } from './hand-synth.js';

/**
 * The two-finger tap (William, 2026-11-30): index and middle together, bent at the knuckle to meet the
 * thumb in front of the palm. The thumb tip sits 12 mm from the midpoint of the two fingertips and 15 mm
 * from each; the two fingertips are 19 mm apart. Ring and little finger as in `openRelaxed`.
 */
const PINCH2: HandPose = {
  thumb: { abduction: 0.15, opposition: 0.41, mcp: 32, ip: 25 },
  index: { mcp: 69, pip: 40, abd: 0 },
  middle: { mcp: 70, pip: 44, abd: -3 },
  ring: POSES.openRelaxed.ring,
  pinky: POSES.openRelaxed.pinky
};

/**
 * The poses the pinch vocabularies add. The fingers a pinch does not use are left as in `openRelaxed`,
 * because that is how a pinch is made: the fingers that meet the thumb move and the rest stay where they were.
 */
export const METRIC_POSES = {
  /** THE LEFT BUTTON'S POSE IN THE DEFAULT VOCABULARY. Since 2026-11-30 that is the two-finger tap. */
  pinch: PINCH2,
  /** The two-finger tap, by its own name. */
  pinch2: PINCH2,
  /** The same tap made the way a pen is held: ring and little finger already folded into the palm. Still a tap. */
  pinch2Curled: { ...PINCH2, ring: POSES.fist.ring, pinky: POSES.fist.pinky },
  /** Index to thumb alone: the left button of the 2026-11-20 vocabulary ('v1'). Thumb and index tips 12.1 mm apart. */
  pinchIndex: {
    thumb: { abduction: 0.3, opposition: 0.2, mcp: 27, ip: 18 },
    index: { mcp: 32, pip: 48, abd: 2 },
    middle: POSES.openRelaxed.middle,
    ring: POSES.openRelaxed.ring,
    pinky: POSES.openRelaxed.pinky
  },
  /** The two-finger point: index and middle together and straight, ring and little curled, thumb over them. */
  point2: POSES.twoTogether,
  /** Thumb to MIDDLE finger, index left relaxed: the scroll grab. Thumb and middle tips 12 mm apart, index 73 mm clear. */
  pinchMiddle: {
    thumb: { abduction: 0.2, opposition: 0.4, mcp: 35, ip: 20 },
    index: POSES.openRelaxed.index,
    middle: { mcp: 60, pip: 45, abd: 0 },
    ring: POSES.openRelaxed.ring,
    pinky: POSES.openRelaxed.pinky
  }
} satisfies Record<string, HandPose>;

const FLAT: HandPose = {
  thumb: { abduction: 0.85, opposition: 0.15, mcp: 0, ip: 0 },
  index: { mcp: 0, pip: 0, dip: 0 },
  middle: { mcp: 0, pip: 0, dip: 0 },
  ring: { mcp: 0, pip: 0, dip: 0 },
  pinky: { mcp: 0, pip: 0, dip: 0 }
};

const distance = (a: Vec3Tuple, b: Vec3Tuple): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Wrist to middle fingertip of the skeleton held flat: 0.186 m. What the daemon would measure in calibration. */
export const SYNTH_HAND_SIZE_M: number = (() => {
  const flat = skeleton(FLAT);
  return distance(flat[0]!, flat[12]!);
})();

/**
 * The synthetic camera: focal length over image width and over image height (measured from recording A,
 * 2026-11-30: 0.71 and 0.95, a 4:3 picture), and how far behind the desk frame's origin the lens sits.
 */
export const SYNTH_CAMERA = { fx: 0.714, fy: 0.952, deskM: 0.6 } as const;

/** The landmarks whose mean is the palm centre (frames.py PALM_ANCHORS). */
const PALM_ANCHORS = [0, 5, 9, 13, 17] as const;

const rad = (degrees: number): number => (degrees * Math.PI) / 180;
const rotateY = (p: Vec3Tuple, a: number): Vec3Tuple => [p[0] * Math.cos(a) + p[2] * Math.sin(a), p[1], -p[0] * Math.sin(a) + p[2] * Math.cos(a)];
const rotateX = (p: Vec3Tuple, a: number): Vec3Tuple => [p[0], p[1] * Math.cos(a) - p[2] * Math.sin(a), p[1] * Math.sin(a) + p[2] * Math.cos(a)];
const rotateZ = (p: Vec3Tuple, a: number): Vec3Tuple => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a), p[2]];

export interface MetricHandOptions {
  /** Where the PALM CENTRE is, metres, in `space`. Default: the origin (the middle of the interaction box). */
  at?: Vec3Tuple;
  /** 'desk' (default): +x William's right, +y up, +z toward William. 'camera': +x right, +y down, +z out of the lens. */
  space?: FrameSpace;
  chirality?: 'right' | 'left';
  /**
   * Degrees, applied about the palm centre in the order yaw, pitch, roll.
   * All zero is the engaged posture: palm toward the screen (desk) or the lens (camera), fingers up.
   * Yaw turns the palm about the vertical: in the desk frame +90 faces it toward −x (William's left).
   */
  yaw?: number;
  pitch?: number;
  roll?: number;
  id?: number;
  /** Defaults to the chirality: a perfect model. */
  side?: HandSide;
  watch?: boolean;
  conf?: number;
  /** Confidence of the thumb, index and middle fingertips (landmarks 4, 8 and 12), when it should differ from the rest. */
  tipConf?: number;
  /** Was each joint's depth MEASURED? Default true. False is every joint on the model's own depth, as fingertips usually are at the desk. */
  depthValid?: boolean;
  /**
   * The hand is cut by the edge of the picture: its `image` points lie outside the frame, so nothing may be
   * decided from the picture (hand-vocab.ts `handPicture`). The joints in metres are unchanged.
   */
  pictureOff?: boolean;
  /** Standard deviation of gaussian noise on every joint coordinate, metres. Needs `rng`. */
  noiseM?: number;
  rng?: () => number;
}

/**
 * One hand as the daemon would describe it.
 *
 * Local skeleton frame (hand-synth.ts): +X toward the thumb of a right hand, +Y along the fingers,
 * +Z out of the palm. Engaged posture in each space, as a proper rotation (determinant +1):
 *
 *   desk    (x, y, z) -> (-x,  y, -z)   fingers up (+y), palm toward the screen (-z); a right hand's
 *                                       thumb then points to William's LEFT, as his own does.
 *   camera  (x, y, z) -> ( x, -y, -z)   fingers up (-y, image up), palm toward the lens (-z); the
 *                                       same convention hand-synth.ts renders with.
 */
export function metricHand(pose: HandPose, options: MetricHandOptions = {}): FrameHand {
  const space = options.space ?? 'desk';
  const chirality = options.chirality ?? 'right';
  const at = options.at ?? [0, 0, 0];
  const noise = options.rng && options.noiseM && options.noiseM > 0 ? options.noiseM : 0;
  const rng = options.rng;

  const toSpace = (p: Vec3Tuple): Vec3Tuple => (space === 'desk' ? [-p[0], p[1], -p[2]] : [p[0], -p[1], -p[2]]);
  const turn = (p: Vec3Tuple): Vec3Tuple => rotateZ(rotateX(rotateY(p, rad(options.yaw ?? 0)), rad(options.pitch ?? 0)), rad(options.roll ?? 0));

  const local = skeleton(pose).map((p): Vec3Tuple => (chirality === 'left' ? [-p[0], p[1], p[2]] : [p[0], p[1], p[2]]));
  const oriented = local.map((p) => turn(toSpace(p)));
  const centre: Vec3Tuple = [0, 0, 0];
  for (const id of PALM_ANCHORS) {
    const p = oriented[id]!;
    centre[0] += p[0] / PALM_ANCHORS.length;
    centre[1] += p[1] / PALM_ANCHORS.length;
    centre[2] += p[2] / PALM_ANCHORS.length;
  }
  const jitter = (): number => (noise && rng ? gaussian(rng) * noise : 0);
  const joints = oriented.map((p): Vec3Tuple => [p[0] - centre[0] + at[0] + jitter(), p[1] - centre[1] + at[1] + jitter(), p[2] - centre[2] + at[2] + jitter()]);

  // The daemon's palm: the centre of the five anchors AS MEASURED, so palm noise is the mean of five joints' noise.
  const palm: Vec3Tuple = [0, 0, 0];
  for (const id of PALM_ANCHORS) {
    const p = joints[id]!;
    palm[0] += p[0] / PALM_ANCHORS.length;
    palm[1] += p[1] / PALM_ANCHORS.length;
    palm[2] += p[2] / PALM_ANCHORS.length;
  }
  const palm_normal = turn(toSpace([0, 0, 1]));

  // The picture: a pinhole with the Gemini's own focal ratios (SYNTH_CAMERA), x right and y down as seen on a
  // screen. In the camera frame the lens is the origin; in the desk frame it is taken to sit SYNTH_CAMERA.deskM
  // behind the box centre, looking at William. Clamped only to what the sanitiser accepts, so a hand placed
  // outside the field of view is outside the picture, as it would be.
  const image = joints.map((p): [number, number] => {
    const right = space === 'desk' ? p[0] : -p[0];
    const down = space === 'desk' ? -p[1] : p[1];
    const depth = Math.max(0.05, space === 'desk' ? p[2] + SYNTH_CAMERA.deskM : p[2]);
    const u = 0.5 + (SYNTH_CAMERA.fx * right) / depth + (options.pictureOff ? 1 : 0);
    const v = 0.5 + (SYNTH_CAMERA.fy * down) / depth;
    return [Math.min(2, Math.max(-1, u)), Math.min(2, Math.max(-1, v))];
  });

  const conf = options.conf ?? 0.95;
  const joint_conf = joints.map((_, id) => ((id === 4 || id === 8 || id === 12) && options.tipConf !== undefined ? options.tipConf : conf));

  return {
    id: options.id ?? 1,
    side: options.side ?? chirality,
    watch: options.watch ?? false,
    conf,
    joints,
    joint_conf,
    depth_valid: joints.map(() => options.depthValid ?? true),
    image,
    palm,
    palm_normal,
    size_m: SYNTH_HAND_SIZE_M
  };
}

export interface MetricFrameOptions {
  seq: number;
  /** Capture time, milliseconds on the daemon's clock. Stored as integer nanoseconds, as the contract requires. */
  tMs: number;
  hands?: FrameHand[];
  /** Depth says a hand-sized blob is in the volume. Defaults to "there are hands". */
  presence?: boolean;
  space?: FrameSpace;
  fps?: number;
}

/** A whole `type: 'frame'` message, as `parseHandFrame` would return it. */
export function metricFrame(options: MetricFrameOptions): HandFrame {
  const hands = options.hands ?? [];
  const t_capture_ns = Math.round(options.tMs * 1e6);
  return {
    type: 'frame',
    v: HAND_FRAME_VERSION,
    seq: options.seq,
    device: 'synthetic',
    t_capture_ns,
    // Two milliseconds from capture to socket: inside the daemon's allocation in docs/13.
    t_emit_ns: t_capture_ns + 2_000_000,
    fps: options.fps ?? 60,
    frame: options.space ?? 'desk',
    presence: options.presence ?? hands.length > 0,
    hands,
    watch: null
  };
}
