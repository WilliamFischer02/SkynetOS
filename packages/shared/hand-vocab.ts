/**
 * The hand vocabulary, version 2 (William, 2026-11-30), and the ONE classifier that reads it.
 *
 * Both consumers import this file and nothing else for "what shape is this hand in": the desktop
 * control machine (gesture-os.ts) and the Workbench (workbench-*.ts). A pose that one of them saw
 * and the other did not would be two vocabularies, so there is one function, `readHand`.
 *
 *   open     the hand held open: four fingers extended, thumb away from them.              The pointer.
 *   point2   index and middle TOGETHER and extended, ring and little curled.               Workbench: hold and drag.
 *   pinch2   index and middle together, their tips at the thumb tip, in front of the palm. The left button.
 *   fist     all four fingertips tucked at the palm, thumb across or beside them.          The right click (held).
 *   relaxed  a hand at rest: half curled, nothing touching, asking for nothing.
 *   other    everything else: a peace sign's V, one pointing finger, an index-only pinch, a thumbs-up,
 *            a hand on its way from one shape to another.
 *
 * ── What is measured, and why these features ─────────────────────────────────────────────────────
 *
 * Everything is a DISTANCE over the hand's own size, never an unsigned joint angle (hand-geometry.ts
 * records why: angles over short bones are biased under noise, and the bias is worst for the open hand).
 *
 *   curl       1 - extension, rescaled. Extension is fingertip-to-knuckle distance over the finger's
 *              own bone chain: 1 for a straight finger whichever way it points (so two fingers aimed
 *              at the lens are still "extended"), about 0.4 folded into a fist. No palm frame needed.
 *   aperture2  thumb tip to the midpoint of the index and middle tips, over hand size. The pinch.
 *   together   index tip to middle tip, over hand size. Small for two fingers side by side; large for
 *              a peace sign's V and for an index-only pinch (the middle finger is somewhere else).
 *   thumbTuck  the thumb tip's distance to the nearest joint of the index, middle or ring finger. Small
 *              when the thumb lies across or beside a fist; large for a thumbs-up.
 *
 * ── Which source decides: the 3D joints or the 2D picture (measured 2026-11-30) ──────────────────
 *
 * The daemon lifts each landmark into metres with a depth sample. `depth_valid` says the sample was
 * MEASURED; otherwise the joint sits at the landmark model's own guess of depth, and has slid along
 * its camera ray by however wrong that guess is. On William's desk the fingertips had measured depth
 * in only 15 to 27 % of hand-frames (thin, at depth edges), so this is the ordinary case, not the
 * exception. The picture has no such error: the 2D landmarks are the most precise thing there is.
 *
 *   THE PINCH (aperture2, together, and the single-finger apertures) is decided, in this order:
 *     1. 'measured'  in 3D, when EVERY joint the distance touches has `depth_valid` and
 *                    `joint_conf >= jointConf3d`. The truth, from any angle.
 *     2. 'picture'   in 2D over the hand's size in the picture, when the picture is CLEAR (below)
 *                    and the joints as given do not CONTRADICT it (put the two points more than
 *                    `depthContradiction` farther apart than the picture shows). A pinch is made in
 *                    front of the palm and a palm offered to the screen is seen face-on, so there it
 *                    is a 2D fact. In recording A the two agreed to 0.01 at the median through ten
 *                    pinches, and the picture was the steadier (0.02 to 0.07 pinched, where the 3D
 *                    reading on model depth wandered to 0.18).
 *     3. 'model'     in 3D on unmeasured depth, when neither holds. The caller decides whether to
 *                    believe it (the machine asks `joint_conf >= minTipConf`, as it always did).
 *   A 2D distance can only be SHORTER than the true one, so the picture is trusted to say "apart"
 *   from any angle and "touching" only face-on: that is what CLEAR adds. And face-on is not enough:
 *   two fingers aimed at the lens with the thumb folded behind them are, in the picture, a tap. The
 *   contradiction test is what refuses that, and it rests on the landmark model's own depth, which
 *   is only as good as the model. NOT YET MEASURED on William's hand: that posture.
 *
 *   THE PICTURE IS CLEAR when all 21 points are in the frame (a hand cut by the edge has invented
 *   points), the hand is at least `minPictureSize` of the picture's height, and the palm is FACE-ON:
 *   its area in the picture is at least `faceOnMin` of the area this palm has in space, at the
 *   scale of its least foreshortened span (the cosine of its tilt; 0.5 is a palm turned 60 degrees
 *   away). The RULER a 2D distance is divided by is the longest of four rigid palm spans, each
 *   scaled by its measured share of hand size, so curling the fingers does not shrink it and a
 *   tilted palm still has one span square to the lens. (Those shares are William's, measured; on
 *   a hand of other proportions the ruler is off by the difference, a few percent.)
 *
 *   CURL is read from the 3D joints whenever the hand has them, measured or not. The model's depth is
 *   good enough to tell a folded finger from a straight one, and the picture alone is not: a finger
 *   folded onto a face-on palm hides its first bone behind the knuckle and its other two lie in a
 *   line, so the picture calls it straight (recording A, 52 s: a peace sign's ring finger read curl
 *   0.06 in the picture and 0.77 in space).
 *
 * `apertureSource` says which one decided the pinch on this reading: '2d' for the picture, '3d' for
 * measured or model depth. `handFeatures` says which of the three.
 *
 * Hysteresis: a pose that is HELD (pinch2, fist, point2, open) is left on looser thresholds than it
 * is entered on. That is what `previous` is for; pass the last reading of the SAME hand, or nothing.
 *
 * Pure. Never throws; a hand it cannot measure reads as `other` with confidence 0.
 *
 * NOT YET SEEN ON A REAL HAND: pinch2, point2 and the held fist. The thresholds marked *start* were
 * set from anatomy and from recordings of the OLD vocabulary (open hands, index pinches, peace
 * signs, fists in passing: the numbers beside each). They are to be re-fitted from a recording of
 * the new gestures; `tools/gesture-replay.ts` prints the distributions.
 */

import type { FrameHand, Vec3Tuple } from './hand-frame.js';

export type HandPoseV2 = 'open' | 'point2' | 'pinch2' | 'fist' | 'relaxed' | 'other';

export const HAND_POSES_V2: readonly HandPoseV2[] = ['open', 'point2', 'pinch2', 'fist', 'relaxed', 'other'];

export interface HandReading {
  pose: HandPoseV2;
  /** 0..1: how far inside the pose's own thresholds this hand is. 0 for a hand that could not be measured. */
  confidence: number;
  /** Thumb tip to the midpoint of the index and middle tips, over hand size, from the best available source. */
  aperture2: number;
  apertureSource: '3d' | '2d';
  /** How close the index and middle fingertips are to each other, over hand size. */
  together: number;
  /** 0 straight .. 1 fully curled. */
  curl: { index: number; middle: number; ring: number; little: number };
  /** Unit direction of the two fingers when the pose is point2, in the frame's space. Null otherwise. */
  pointing: [number, number, number] | null;
}

// ── landmarks ────────────────────────────────────────────────────────────────────────────────────

const THUMB_TIP = 4;
const INDEX_TIP = 8;
const MIDDLE_TIP = 12;
/** Knuckle, two joints and tip of each long finger, in MediaPipe's order. */
const FINGERS = {
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  little: [17, 18, 19, 20]
} as const;
type FingerName = keyof typeof FINGERS;
const FINGER_NAMES: readonly FingerName[] = ['index', 'middle', 'ring', 'little'];
/** The palm's outline: wrist and the four knuckles. */
const PALM_OUTLINE = [0, 5, 9, 13, 17] as const;

// ── thresholds ───────────────────────────────────────────────────────────────────────────────────

export interface HandVocabConfig {
  /** Width over height of the colour image the `image` landmarks are normalised in. The Gemini 335 streams 4:3 (measured). */
  imageAspect: number;
  /** A joint is MEASURED in 3D when its depth was measured and its confidence is at least this. */
  jointConf3d: number;
  /** The picture is clear only when the hand is at least this tall in it (hand sizes per image height). */
  minPictureSize: number;
  /** ...every landmark is inside the frame by this margin (negative: may overhang this far)... */
  frameMargin: number;
  /** ...and the palm's area in the picture is at least this share of a square-on palm's. */
  faceOnMin: number;
  /**
   * A distance read in the picture is not believed when the joints as given put the two points this much
   * FARTHER apart than the picture shows (over hand size): one is then in front of the other.
   */
  depthContradiction: number;
  /** Extension (tip-to-knuckle over bone chain) of a fully curled finger: curl is scaled so this reads 1. */
  fistExtension: number;

  /** pinch2: aperture2 below `pinchOn` is contact; a held pinch ends above `pinchOff`. */
  pinchOn: number;
  pinchOff: number;
  /** pinch2 and point2: index and middle count as together below the first; a held pose is left above the second. */
  togetherOn: number;
  togetherOff: number;
  /** pinch2: the two fingers are bent toward the thumb, not folded into the palm. Their curl stays under this. */
  pinchMaxCurl: number;

  /** fist: index, middle and ring curled at least this much to enter, and this much to stay... */
  fistCurlOn: number;
  fistCurlOff: number;
  /** ...and the little finger at least this much LESS than that: it is short, and reads less curled than it is. */
  fistLittleSlack: number;
  /** fist: the thumb tip within this of an index, middle or ring joint (over hand size). Farther is a thumbs-up. */
  fistThumbTuck: number;

  /** A finger is EXTENDED below the first curl (to enter a pose), and still extended below the second (to stay). */
  extendedOn: number;
  extendedOff: number;
  /** point2: ring and little curled, on average, at least this much to enter and this much to stay... */
  point2CurlOn: number;
  point2CurlOff: number;
  /** ...and neither of them extended: each at least this curled. */
  point2MinCurl: number;
  /** open: the thumb is away from the two fingers by at least this (aperture2), so a closing pinch is not "open". */
  openAperture: number;
  /** relaxed: no finger curled past this, and the hand's mean curl under `relaxedMeanCurl`. */
  relaxedMaxCurl: number;
  relaxedMeanCurl: number;
}

/**
 * *start* values throughout: anatomy, checked against recordings of the old vocabulary (the header
 * says what has not been seen). With a 0.19 m hand, 0.01 is about 2 mm.
 */
export const DEFAULT_HAND_VOCAB: HandVocabConfig = {
  // Measured from recording A: fy/fx of the colour stream is 1.33.
  imageAspect: 4 / 3,
  // The daemon writes 1.0 for a measured joint and 0.6 or less for anything else.
  jointConf3d: 0.5,
  // A 0.19 m hand at 1.6 m. The interaction box ends at 0.9 m, where the same hand is 0.2 of the height.
  minPictureSize: 0.12,
  frameMargin: -0.02,
  // Half the square-on area: a palm turned 60 degrees from the lens. Measured square-on in A: 0.053 to 0.060.
  faceOnMin: 0.5,
  // Measured 2026-11-30. In recording A, through 833 frames of real pinches on unmeasured depth, the joints put
  // thumb and index farther apart than the picture did by 0.01 at the median, 0.08 at the 95th percentile and
  // 0.11 at the 99th. In recording B (desk life), where the picture showed a "pinch", they disagreed by 0.10 at
  // the MEDIAN and 0.43 at the 95th: half of those were one finger in front of another. 0.12 keeps the first
  // and refuses most of the second.
  depthContradiction: 0.12,
  // A fist folds the tip back to about 3.5 cm from its knuckle on a 9 cm chain. Measured in A: 0.29 to 0.47.
  fistExtension: 0.4,

  // Fingertip LANDMARKS sit inside the fingers: pads touching is 1 to 2 cm between them. On and off are
  // 2.9 and 4.9 cm on a 0.19 m hand. Measured in A for the OLD pinch (one finger): 0.02 to 0.08 touching
  // against 0.51 to 0.88 open; the two-finger tap has not been measured.
  pinchOn: 0.15,
  pinchOff: 0.26,
  // *start*, and the one most in need of recording C. Measured in A: an OPEN hand's index and middle tips sit
  // 0.15 to 0.25 apart, a peace sign's 0.29 to 0.36, an index pinch's 0.45 to 0.7. Two fingers pressed side by
  // side are a finger's width apart, about 0.10.
  togetherOn: 0.16,
  togetherOff: 0.21,
  // Bent to meet the thumb is a curl of 0.1 to 0.5 (measured for the index in A); folded into a fist is 0.85 up.
  pinchMaxCurl: 0.68,

  // Measured in A, fists in passing (14 frames, no more): 0.89 to 1.0 on all four. A held fist has not been recorded.
  fistCurlOn: 0.72,
  fistCurlOff: 0.55,
  // Measured in A on the peace sign's two folded fingers: ring 0.57 to 0.87, little 0.19 to 0.72 for the same fold.
  fistLittleSlack: 0.17,
  fistThumbTuck: 0.3,

  // Measured in A over 4,946 open-hand frames: the most curled finger read 0.13 at the median, 0.31 at the
  // 90th percentile and 0.42 at the 98th. So "extended" is entered under 0.35 and kept under 0.45.
  extendedOn: 0.35,
  extendedOff: 0.45,
  // Measured in A on the peace sign (the same two fingers folded): their mean 0.45 to 0.8.
  point2CurlOn: 0.45,
  point2CurlOff: 0.35,
  point2MinCurl: 0.2,
  // "Not pinching", and no more than that: the release threshold. Measured in A, an open hand reads 0.33 at the
  // 2nd percentile and 0.52 at the median, but that is face-on; the picture can only shorten a distance, and a
  // relaxed open hand tilted 25 degrees read 0.27. What makes a hand OPEN is its four fingers, which are read in space.
  openAperture: 0.26,
  relaxedMaxCurl: 0.72,
  relaxedMeanCurl: 0.55
};

// ── arithmetic ───────────────────────────────────────────────────────────────────────────────────

type P3 = readonly [number, number, number];
type P2 = readonly [number, number];

const d3 = (a: P3, b: P3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const d2 = (a: P2, b: P2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const clamp01 = (v: number): number => (v >= 1 ? 1 : v > 0 ? v : 0);

/**
 * Each rigid palm span as a share of hand size (wrist to middle fingertip along the bones), so a span
 * seen in the picture can be turned back into "hand sizes". Medians over the frames of recording A
 * whose two ends both had measured depth (about a thousand each): wrist to index knuckle 0.468, to
 * middle knuckle 0.451, to little knuckle 0.383, across the knuckles 0.312.
 */
export const PALM_SPANS: readonly { a: number; b: number; perSize: number }[] = [
  { a: 0, b: 5, perSize: 0.47 },
  { a: 0, b: 9, perSize: 0.45 },
  { a: 0, b: 17, perSize: 0.385 },
  { a: 5, b: 17, perSize: 0.31 }
];

/** How much of a hand size the unmeasured joints may add to a thumb-to-finger distance read from the picture. */
const TUCK_DEPTH_ALLOWANCE = 0.1;

/** The palm outline's area over hand size squared when it is square to the lens. Recording A: 0.053 to 0.060. */
export const PALM_AREA_SQUARE_ON = 0.058;

// ── the picture ──────────────────────────────────────────────────────────────────────────────────

export interface HandPicture {
  /** Every condition in the header holds: in the frame, big enough, face-on. Then a 2D distance may decide. */
  clear: boolean;
  /** The hand's size in the picture, in image heights, from the rigid palm. 0 when it cannot be measured. */
  size: number;
  /** The palm's area in the picture as a share of a square-on palm's, 0..1: about the cosine of its tilt. */
  faceOn: number;
  /** Every landmark is inside the frame. */
  inFrame: boolean;
}

const NO_PICTURE: HandPicture = { clear: false, size: 0, faceOn: 0, inFrame: false };

const finite3 = (p: Vec3Tuple | undefined): p is Vec3Tuple =>
  Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);

/** The 21 picture points squared up (x in image heights), or null when any is missing or not a number. */
function squared(hand: FrameHand, aspect: number): P2[] | null {
  const image = hand?.image;
  if (!Array.isArray(image) || image.length < 21) return null;
  const out: P2[] = [];
  for (let k = 0; k < 21; k++) {
    const p = image[k];
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
    out.push([p[0] * aspect, p[1]]);
  }
  return out;
}

function pictureFrom(hand: FrameHand, points: P2[] | null, config: HandVocabConfig): HandPicture {
  if (!points) return NO_PICTURE;
  let size = 0;
  for (const span of PALM_SPANS) size = Math.max(size, d2(points[span.a]!, points[span.b]!) / span.perSize);
  if (!(size > 1e-6)) return NO_PICTURE;
  // The shoelace area of wrist and knuckles.
  let twice = 0;
  for (let i = 0; i < PALM_OUTLINE.length; i++) {
    const a = points[PALM_OUTLINE[i]!]!;
    const b = points[PALM_OUTLINE[(i + 1) % PALM_OUTLINE.length]!]!;
    twice += a[0] * b[1] - b[0] * a[1];
  }
  const area2 = Math.abs(twice) / 2;
  // Face-on is the palm's area in the picture over the area THIS palm has in space, at the scale of its least
  // foreshortened span: the cosine of its tilt, whichever way it tilts and whatever its proportions. (Measured
  // against average proportions instead, a narrow palm pitched 45 degrees toward the lens read 0.97.) The
  // palm's joints are the ones the daemon anchors its depth on; when they are unusable, average proportions do.
  let faceOn = clamp01(area2 / (PALM_AREA_SQUARE_ON * size * size));
  const joints = hand.joints;
  if (Array.isArray(joints) && PALM_OUTLINE.every((k) => finite3(joints[k]))) {
    let scale = 0;
    for (const span of PALM_SPANS) {
      const metres = d3(joints[span.a]!, joints[span.b]!);
      if (metres > 1e-6) scale = Math.max(scale, d2(points[span.a]!, points[span.b]!) / metres);
    }
    let area3 = 0;
    const wrist = joints[PALM_OUTLINE[0]]!;
    for (let i = 1; i + 1 < PALM_OUTLINE.length; i++) {
      const u = joints[PALM_OUTLINE[i]!]!;
      const v = joints[PALM_OUTLINE[i + 1]!]!;
      const ax = u[0] - wrist[0], ay = u[1] - wrist[1], az = u[2] - wrist[2];
      const bx = v[0] - wrist[0], by = v[1] - wrist[1], bz = v[2] - wrist[2];
      area3 += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
    }
    if (scale > 0 && area3 > 1e-9) faceOn = clamp01(area2 / (scale * scale * area3));
  }
  const lo = config.frameMargin;
  const hi = 1 - config.frameMargin;
  let inFrame = true;
  for (let k = 0; k < 21; k++) {
    const p = hand.image[k]!;
    if (p[0] < lo || p[0] > hi || p[1] < lo || p[1] > hi) inFrame = false;
  }
  return { clear: inFrame && size >= config.minPictureSize && faceOn >= config.faceOnMin, size, faceOn, inFrame };
}

/** What the 2D picture of this hand is good for. Never throws. */
export function handPicture(hand: FrameHand, config: HandVocabConfig = DEFAULT_HAND_VOCAB): HandPicture {
  try {
    return pictureFrom(hand, squared(hand, config.imageAspect), config);
  } catch {
    return NO_PICTURE;
  }
}

// ── measurement ──────────────────────────────────────────────────────────────────────────────────

/** How a distance was obtained: see the header. */
export type DistanceTier = 'measured' | 'picture' | 'model';

/** Every number the classifier decides with, for one hand. tools/gesture-replay.ts prints their distributions. */
export interface HandFeatures {
  picture: HandPicture;
  /** Thumb tip to the midpoint of the index and middle tips, over hand size: the chosen value and how it was obtained. */
  aperture2: number;
  apertureTier: DistanceTier;
  /** The same distance from each source, whichever was chosen. NaN when that source does not exist. */
  aperture3d: number;
  aperture2d: number;
  /** Index tip to middle tip, over hand size. */
  together: number;
  togetherTier: DistanceTier;
  /** Thumb tip to ONE fingertip, over hand size: the old vocabulary's pinch, and the scroll grab's. */
  apertureIndex: number;
  apertureIndexTier: DistanceTier;
  apertureMiddle: number;
  apertureMiddleTier: DistanceTier;
  /** 0 straight .. 1 fully curled, per finger. */
  curl: { index: number; middle: number; ring: number; little: number };
  /** The thumb tip's distance to the nearest index, middle or ring joint, over hand size. */
  thumbTuck: number;
}

/** Measure one hand. Null when it has no usable geometry at all. */
export function handFeatures(hand: FrameHand, config: HandVocabConfig = DEFAULT_HAND_VOCAB): HandFeatures | null {
  const joints = hand?.joints;
  if (!Array.isArray(joints) || joints.length < 21) return null;
  for (let k = 0; k < 21; k++) if (!finite3(joints[k])) return null;
  const size3 = hand.size_m;
  if (!Number.isFinite(size3) || !(size3 > 0)) return null;
  const points2 = squared(hand, config.imageAspect);
  const picture = pictureFrom(hand, points2, config);
  const size2 = picture.size;

  const J = (k: number): P3 => joints[k]!;
  const measured = (k: number): boolean => hand.depth_valid?.[k] === true && (hand.joint_conf?.[k] ?? 0) >= config.jointConf3d;

  /** One distance between two points, each the mean of some joints, by the tiers in the header. */
  const span = (a: readonly number[], b: readonly number[]): { value: number; tier: DistanceTier; in3d: number; in2d: number } => {
    const mean3 = (ks: readonly number[]): P3 => {
      const m: [number, number, number] = [0, 0, 0];
      for (const k of ks) for (let i = 0; i < 3; i++) m[i]! += J(k)[i]! / ks.length;
      return m;
    };
    const in3d = d3(mean3(a), mean3(b)) / size3;
    let in2d = Number.NaN;
    if (points2 && size2 > 0) {
      const mean2 = (ks: readonly number[]): P2 => {
        const m: [number, number] = [0, 0];
        for (const k of ks) for (let i = 0; i < 2; i++) m[i]! += points2[k]![i]! / ks.length;
        return m;
      };
      in2d = d2(mean2(a), mean2(b)) / size2;
    }
    if ([...a, ...b].every(measured)) return { value: in3d, tier: 'measured', in3d, in2d };
    // The picture decides, unless the joints as given say the two are much FARTHER apart than the picture
    // shows: then one is in front of the other, the picture's "near" is a projection, and nobody is vouching.
    if (picture.clear && Number.isFinite(in2d) && in3d - in2d <= config.depthContradiction) return { value: in2d, tier: 'picture', in3d, in2d };
    return { value: in3d, tier: 'model', in3d, in2d };
  };

  const pinch = span([THUMB_TIP], [INDEX_TIP, MIDDLE_TIP]);
  const pair = span([INDEX_TIP], [MIDDLE_TIP]);
  const one = span([THUMB_TIP], [INDEX_TIP]);
  const other = span([THUMB_TIP], [MIDDLE_TIP]);

  // ── curl, per finger, in space (see the header for why not in the picture) ─────────────────────
  const curl = { index: 0, middle: 0, ring: 0, little: 0 };
  for (const name of FINGER_NAMES) {
    const [mcp, pip, dip, tip] = FINGERS[name];
    const chain = d3(J(mcp), J(pip)) + d3(J(pip), J(dip)) + d3(J(dip), J(tip));
    const extension = chain > 1e-9 ? d3(J(mcp), J(tip)) / chain : 1;
    curl[name] = clamp01((1 - extension) / (1 - config.fistExtension));
  }

  // ── the thumb against the fingers ──────────────────────────────────────────────────────────────
  // "Tucked" is a claim that two things are NEAR, and the picture can only ever make things look nearer: a
  // thumbs-up turned 30 degrees has its thumb tip over its knuckles in the picture. So when the picture is the
  // source, the joints as given may add to it, by at most a twentieth of a hand: enough to keep a thumbs-up
  // out, not enough for a doubtful depth sample to open a real fist.
  let thumbTuck = Number.POSITIVE_INFINITY;
  for (let k = 5; k <= 16; k++) {
    const near = span([THUMB_TIP], [k]);
    const d = near.tier === 'picture' ? Math.max(near.in2d, Math.min(near.in3d, near.in2d + TUCK_DEPTH_ALLOWANCE)) : near.value;
    if (d < thumbTuck) thumbTuck = d;
  }

  return {
    picture,
    aperture2: pinch.value, apertureTier: pinch.tier, aperture3d: pinch.in3d, aperture2d: pinch.in2d,
    together: pair.value, togetherTier: pair.tier,
    apertureIndex: one.value, apertureIndexTier: one.tier,
    apertureMiddle: other.value, apertureMiddleTier: other.tier,
    curl, thumbTuck
  };
}

// ── the classifier ───────────────────────────────────────────────────────────────────────────────

const unreadable = (): HandReading => ({
  pose: 'other',
  confidence: 0,
  aperture2: Number.NaN,
  apertureSource: '3d',
  together: Number.NaN,
  curl: { index: 0, middle: 0, ring: 0, little: 0 },
  pointing: null
});

/** How far `value` is inside a `< limit` test, as a share of `scale`, 0..1. */
const under = (value: number, limit: number, scale: number): number => clamp01((limit - value) / scale);
const over = (value: number, limit: number, scale: number): number => clamp01((value - limit) / scale);

/**
 * Name the pose from features already measured. `was` is the pose this hand was last read in.
 * The order of the tests is the order of precedence: a fist is decided before a pinch, because a
 * fist's fingertips also end up near the thumb.
 */
export function classifyFeatures(
  features: HandFeatures,
  was: HandPoseV2 | null,
  config: HandVocabConfig = DEFAULT_HAND_VOCAB
): { pose: HandPoseV2; confidence: number } {
  const { aperture2, together, curl, thumbTuck, apertureIndex, apertureMiddle } = features;
  if (!Number.isFinite(aperture2) || !Number.isFinite(together)) return { pose: 'other', confidence: 0 };
  const maxCurl = Math.max(curl.index, curl.middle, curl.ring, curl.little);
  const meanCurl = (curl.index + curl.middle + curl.ring + curl.little) / 4;
  const twoCurl = Math.max(curl.index, curl.middle);

  // ── fist: every fingertip folded to the palm, the thumb across or beside them ──────────────────
  const fistCurl = was === 'fist' ? config.fistCurlOff : config.fistCurlOn;
  const fistTuck = config.fistThumbTuck * (was === 'fist' ? 1.25 : 1);
  // The least folded of the four, with the little finger given its slack.
  const folded = Math.min(curl.index, curl.middle, curl.ring, curl.little + config.fistLittleSlack);
  if (folded >= fistCurl && thumbTuck <= fistTuck) {
    return { pose: 'fist', confidence: Math.min(over(folded, fistCurl, 0.25), under(thumbTuck, fistTuck, 0.15)) };
  }

  // ── pinch2: index and middle together, at the thumb tip, bent and not folded ───────────────────
  const pinchAt = was === 'pinch2' ? config.pinchOff : config.pinchOn;
  const togetherAt = was === 'pinch2' || was === 'point2' ? config.togetherOff : config.togetherOn;
  const pinchCurl = config.pinchMaxCurl + (was === 'pinch2' ? 0.1 : 0);
  if (aperture2 < pinchAt && together < togetherAt && twoCurl < pinchCurl) {
    return {
      pose: 'pinch2',
      confidence: Math.min(under(aperture2, pinchAt, 0.1), under(together, togetherAt, 0.1), under(twoCurl, pinchCurl, 0.25))
    };
  }

  // ── point2: index and middle together and extended, ring and little curled ─────────────────────
  const extended = was === 'point2' ? config.extendedOff : config.extendedOn;
  const curled = was === 'point2' ? config.point2CurlOff : config.point2CurlOn;
  const restCurl = (curl.ring + curl.little) / 2;
  // ...and the thumb NOT at the two fingertips: a tap made with the other fingers folded passes through here.
  const thumbClear = aperture2 >= (was === 'point2' ? config.pinchOn : config.pinchOff);
  if (twoCurl < extended && together < togetherAt && thumbClear && restCurl >= curled && Math.min(curl.ring, curl.little) >= config.point2MinCurl) {
    return {
      pose: 'point2',
      confidence: Math.min(under(twoCurl, extended, 0.2), under(together, togetherAt, 0.1), over(restCurl, curled, 0.25))
    };
  }

  // ── open: four fingers extended, the thumb away from them ──────────────────────────────────────
  const openCurl = was === 'open' ? config.extendedOff : config.extendedOn;
  const openAperture = config.openAperture * (was === 'open' ? 0.85 : 1);
  if (maxCurl < openCurl && aperture2 >= openAperture) {
    return { pose: 'open', confidence: Math.min(under(maxCurl, openCurl, 0.2), over(aperture2, openAperture, 0.15)) };
  }

  // ── relaxed: half curled, nothing touching (the thumb clear of each finger, so an index-only pinch is not it) ──
  const clear = Math.min(aperture2, Number.isFinite(apertureIndex) ? apertureIndex : aperture2, Number.isFinite(apertureMiddle) ? apertureMiddle : aperture2);
  if (maxCurl < config.relaxedMaxCurl && meanCurl < config.relaxedMeanCurl && clear >= config.pinchOff) {
    return { pose: 'relaxed', confidence: Math.min(under(maxCurl, config.relaxedMaxCurl, 0.3), over(clear, config.pinchOff, 0.15)) };
  }

  return { pose: 'other', confidence: 0.5 };
}

/**
 * Read one hand. `previous` is the last reading of the SAME hand (hysteresis for a held pose), or
 * nothing.
 */
export function readHand(hand: FrameHand, previous?: HandReading | null, config: HandVocabConfig = DEFAULT_HAND_VOCAB): HandReading {
  let features: HandFeatures | null = null;
  try {
    features = handFeatures(hand, config);
  } catch {
    features = null;
  }
  if (!features) return unreadable();
  return readingFrom(hand, features, previous?.pose ?? null, config);
}

/** The reading for features already measured: what `readHand` returns, without measuring twice. */
export function readingFrom(hand: FrameHand, features: HandFeatures, was: HandPoseV2 | null, config: HandVocabConfig = DEFAULT_HAND_VOCAB): HandReading {
  const { pose, confidence } = classifyFeatures(features, was, config);
  return {
    pose,
    confidence,
    aperture2: features.aperture2,
    apertureSource: features.apertureTier === 'picture' ? '2d' : '3d',
    together: features.together,
    curl: { ...features.curl },
    pointing: pose === 'point2' ? pointingOf(hand) : null
  };
}

/** Knuckle-to-tip direction of the index and middle fingers, summed and made unit length, in the frame's space. */
function pointingOf(hand: FrameHand): [number, number, number] | null {
  const j = hand.joints;
  const v: [number, number, number] = [0, 0, 0];
  for (const [mcp, , , tip] of [FINGERS.index, FINGERS.middle]) {
    for (let k = 0; k < 3; k++) v[k]! += j[tip]![k]! - j[mcp]![k]!;
  }
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-9 ? [v[0] / length, v[1] / length, v[2] / length] : null;
}
