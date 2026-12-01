import type { FrameSpace, HandFrame, HandSide } from './hand-frame.js';
import { readHand, type HandPoseV2, type HandReading } from './hand-vocab.js';
import { oneEuro2D, type OneEuro2D, type OneEuroConfig } from './one-euro.js';
import { POINTER_FILTER } from './os-pointer.js';
import type { WorkbenchAction } from './workbench-control.js';

/**
 * Hands in the Workbench (docs/14-WORKBENCH.md § Control, the gesture column): the pure mapping from
 * a stream of hand samples to the same scene actions the mouse and the keyboard make, in the
 * vocabulary William gave on 2026-11-30. It replaces phase 1's (index pinch, peace sign), which was
 * written for the old gestures and never met a real hand.
 *
 *   OPEN HAND, palm to the screen     the ray: `point`, every sample. It highlights; it drags nothing.
 *   TWO FINGERS POINTING (`point2`)   hold and drag: held briefly the grid is taken hold of, and once
 *                                     the hand has travelled past the slop the globe is grabbed and
 *                                     turns with the hand (`rotate`); letting go of the pose releases
 *                                     it, and it coasts if it was moving (workbench-sim.ts).
 *   TWO FINGERS TO THE THUMB          `pinch2`, contact then release: `select` what was under the ray
 *                                     when the fingers STARTED closing (the hand drifts while tapping).
 *   FIST, held still                  `context`, once. It re-arms after the hand has been open again.
 *   TWO HANDS, apart or together      `expand`, by the ratio of the distance between the palms.
 *
 * THE CLUTCH. A hand does nothing until it has been OFFERED: open, palm toward the screen, inside the
 * box, for `engageDwellMs`. Only then is there a ray, and only from a ray can a tap, a drag or a fist
 * begin. A hand that goes slack (`relaxed`, or a shape that is nothing) for `clutchMs`, turns away,
 * leaves the box or is lost, is let go of, and must be offered again. That one rule is what keeps
 * ordinary desk life out: measured on five minutes of William at his desk (2026-11-30, 17,813
 * frames), his hands read `pinch2` in 494 frames and `fist` in 56, and were open with the palm to the
 * screen for 50 ms at the longest. Nothing in those five minutes engages (test/workbench-hands.test.ts).
 *
 * THE RAY is built from the palm AND the hand's direction, in metres. It starts at the palm and runs
 * along the palm's normal to a plane `leanM` in front of the hand; where it crosses that plane is the
 * aim. Moving the hand moves it; turning the wrist leans it. The palm goes through the repo's One
 * Euro filter in metres (os-pointer.ts `POINTER_FILTER`), the lean through a slower low-pass (a
 * normal from five landmarks is ten times noisier than their mean position: measured 0.02 against
 * 0.9 mm on his still hand), and the aim is RELATIVE: the ray appears where the hand is in its box and
 * moves by how far the aim moved, so nothing needs a calibration and both of the daemon's frames
 * (`desk`, and `camera` before any calibration, mirrored so right is right) are read the same way.
 *
 * WHAT MAIN SENDS is `WorkbenchHandSample`, one per camera frame, built by `HandSampleBuilder` from
 * the daemon's `HandFrame` and the ONE classifier (hand-vocab.ts `readHand`); see
 * src/main/services/workbench-hands.ts. What the window does with each is `WorkbenchHands.step`.
 *
 * `feel` is the other half of what comes out: the measured quantities of the hand this sample
 * (where the ray is and how fast, how far the fingers have closed, how sure the tracking is, how far
 * through the fist's dwell), which the behavioural animation engine (workbench-motion.ts) turns
 * into what he sees. One object, refilled; nothing here allocates per sample but the filter's two
 * small results.
 *
 * House style, as gesture-os.ts: pure, owning no clock, every decision made from the timestamps it
 * is given. Every number marked *start* is an opening value. NOT YET SEEN ON A REAL HAND: `point2`
 * and `pinch2` as William makes them. The recordings that exist are of the old vocabulary and of
 * desk life; the classifier's own header says the same of its thresholds.
 */

export type HandVec = readonly [number, number, number];

export interface WorkbenchHand {
  /** Stable while the hand stays tracked (`FrameHand.id`). */
  id: number;
  side: HandSide;
  /** Palm centre, metres, in the sample's frame. */
  palm: HandVec;
  /** Unit normal out of the palm, same frame. A palm offered to the screen (or the lens) points along -z. */
  normal: HandVec;
  /** `FrameHand.conf`: the detector's score, HALVED by the daemon when the lift into metres failed its checks. */
  conf: number;
  /** The shared classifier's answer for this hand (hand-vocab.ts). */
  reading: HandReading;
}

export interface WorkbenchHandSample {
  /** Milliseconds on ONE monotonic clock: main's, spaced as the camera captured the frames. */
  t: number;
  /** The daemon's frame number: a gap is a dropped frame. */
  seq: number;
  /** `camera` until a calibration exists: +x the lens's right, +y DOWN, +z out of the lens. Both are read. */
  frame: FrameSpace;
  /** Depth says a hand is there though the model gave none: coast, do not let go. */
  presence: boolean;
  /** The pointer hand first. At most two. */
  hands: readonly WorkbenchHand[];
  /** Capture to socket inside the daemon, ms, for this frame. */
  pipelineMs: number;
}

/* ────────────────────────── main's half: a HandFrame becomes a sample ────────────────────────── */

/** A reading is remembered this long after its hand was last seen, for the classifier's hysteresis. */
const READING_MEMORY_MS = 300;
/** The sample clock is re-based when main's clock and the camera's drift this far apart (a daemon that restarted counts from zero again). */
const REBASE_MS = 250;

/**
 * Turns the daemon's frames into samples: reads each hand with the shared classifier (keeping its
 * last reading for hysteresis), names the pointer hand first, and stamps a time that is main's
 * clock but spaced as the camera captured, so a busy main does not put jitter into a velocity.
 */
export class HandSampleBuilder {
  private offset = Number.NaN;
  private lastT = Number.NEGATIVE_INFINITY;
  private pointer = -1;
  private readonly memory = new Map<number, { reading: HandReading; t: number }>();

  reset(): void {
    this.offset = Number.NaN;
    this.pointer = -1;
    this.memory.clear();
  }

  /** `atMs`: main's monotonic clock when the frame arrived. */
  build(frame: HandFrame, atMs: number): WorkbenchHandSample {
    const capture = frame.t_capture_ns / 1e6;
    if (!Number.isFinite(this.offset) || Math.abs(atMs - (capture + this.offset)) > REBASE_MS) this.offset = atMs - capture;
    const t = Math.max(capture + this.offset, this.lastT + 0.001);
    this.lastT = t;

    const hands: WorkbenchHand[] = [];
    for (const hand of frame.hands) {
      const before = this.memory.get(hand.id);
      const reading = readHand(hand, before ? before.reading : null);
      this.memory.set(hand.id, { reading, t });
      hands.push({ id: hand.id, side: hand.side, palm: [hand.palm[0], hand.palm[1], hand.palm[2]], normal: [hand.palm_normal[0], hand.palm_normal[1], hand.palm_normal[2]], conf: hand.conf, reading });
    }
    for (const [id, kept] of this.memory) if (t - kept.t > READING_MEMORY_MS) this.memory.delete(id);

    // The pointer hand: whoever had it, else the one the watch is on, else William's right, else the surer.
    let first = hands.findIndex((h) => h.id === this.pointer);
    if (first < 0) first = frame.hands.findIndex((h) => h.watch);
    if (first < 0) first = hands.findIndex((h) => h.side === 'right');
    if (first < 0 && hands.length > 1) first = hands[1]!.conf > hands[0]!.conf ? 1 : 0;
    if (first > 0) { const h = hands[first]!; hands.splice(first, 1); hands.unshift(h); }
    if (hands.length > 0) this.pointer = hands[0]!.id;
    if (hands.length > 2) hands.length = 2;

    return { t, seq: frame.seq, frame: frame.frame, presence: frame.presence, hands, pipelineMs: Math.max(0, (frame.t_emit_ns - frame.t_capture_ns) / 1e6) };
  }
}

/* ────────────────────────── the mapping's numbers ────────────────────────── */

export interface WorkbenchHandsConfig {
  /** *start*. This much travel of the aim, metres, crosses from the middle of the canvas to its edge: x then y. */
  reach: readonly [number, number];
  /** *start*. The ray's plane: this far in front of the palm, metres. A wrist turned 20 degrees leans the aim 0.36 of this (22 mm, a ninth of the way to the canvas's edge). */
  leanM: number;
  /** The lean is never more than the tangent of this many degrees. */
  leanMaxDeg: number;
  /** Low-pass on the lean, ms. */
  leanTauMs: number;
  /** The palm's filter, in metres (os-pointer.ts). */
  filter: OneEuroConfig;
  /** *start*. The box a palm must be inside: centre and half extents, metres, for each of the daemon's frames (gesture-os.ts has the same two). */
  deskBox: readonly [number, number, number];
  cameraBoxCentre: readonly [number, number, number];
  cameraBox: readonly [number, number, number];
  boxExitMarginM: number;
  /** *start*. An OPEN hand within this of facing the screen takes the ray; an open hand past the second, for `clutchMs`, loses it. */
  engageDeg: number;
  awayDeg: number;
  /** *start*. Offered this long, and no faster than this (m/s), before the ray appears. */
  engageDwellMs: number;
  engageMaxSpeed: number;
  /** The classifier may call an offered hand `relaxed` for a frame or two (his open hand is a little curled): the offer survives this long of it. */
  engageGapMs: number;
  /** A hand the daemon is less sure of than this is not read at all. Below `sureConf` it is read, and shown as unsure. */
  minConf: number;
  sureConf: number;
  /** *start*. Slack (`relaxed`, `other`) or turned away this long, and the hand is let go of. */
  clutchMs: number;
  /** No hand, but depth presence: hold everything this long. No presence either: this long. */
  lostMs: number;
  goneMs: number;
  /** Samples further apart than this are two streams, not one. */
  maxGapMs: number;
  /** A hand that vanishes and returns under a new id this close to where it was is the same hand, metres. */
  adoptRadiusM: number;
  /** *start*. The tap: contact no shorter and no longer than this, and the palm inside this while it lasts. */
  tapMinMs: number;
  tapMaxMs: number;
  tapSlopM: number;
  /** The contact has ended when the aperture is back above this (the classifier itself lets go of `pinch2` at 0.26). */
  tapReleaseAperture: number;
  /**
   * *start*. A tap, a hold and a fist each begin from a hand that was plainly OPEN no longer ago than
   * this, and no faster than `gestureMaxSpeed` (m/s). A hand on its way out of the box passes through
   * every shape there is; it was not open a moment ago, and it is not still.
   */
  fromOpenMs: number;
  fistFromOpenMs: number;
  gestureMaxSpeed: number;
  /** The aim is remembered this far back; a tap, a grab and a fist land where it was when the hand began to change shape, less this lead. */
  rewindMs: number;
  rewindLeadMs: number;
  /** The aperture falling, or the fingers curling, faster than this (per second) is a hand changing shape. */
  closingOnsetRate: number;
  curlOnsetRate: number;
  /** *start*. `point2` held this long takes hold; then the palm must travel this far before the globe is grabbed. */
  grabHoldMs: number;
  grabSlopM: number;
  /** A drag survives the pose flickering for this long; longer is letting go. */
  releaseGraceMs: number;
  /** *start*. The fist, held this long with the palm slower than this (m/s). */
  fistDwellMs: number;
  fistStillSpeed: number;
  /** How two hands start resizing: `palms` (open, facing each other, held still) or `pinch` (both `pinch2`). */
  zoomStart: 'palms' | 'pinch';
  zoomStillMs: number;
  zoomStillSpeed: number;
  zoomFacingDeg: number;
  zoomFacingExitDeg: number;
  /** *start*. The palms move this far apart or together before the sphere answers. */
  zoomDeadbandM: number;
}

export const WB_HANDS: WorkbenchHandsConfig = Object.freeze({
  reach: [0.2, 0.12] as const,
  leanM: 0.06,
  leanMaxDeg: 35,
  leanTauMs: 160,
  filter: POINTER_FILTER,
  deskBox: [0.3, 0.2, 0.25] as const,
  cameraBoxCentre: [0, 0, 0.6] as const,
  cameraBox: [0.35, 0.25, 0.3] as const,
  boxExitMarginM: 0.03,
  engageDeg: 60,
  awayDeg: 80,
  engageDwellMs: 150,
  engageMaxSpeed: 0.6,
  engageGapMs: 50,
  minConf: 0.3,
  sureConf: 0.63,
  clutchMs: 250,
  lostMs: 300,
  goneMs: 80,
  maxGapMs: 250,
  adoptRadiusM: 0.08,
  tapMinMs: 30,
  tapMaxMs: 700,
  tapSlopM: 0.025,
  tapReleaseAperture: 0.2,
  fromOpenMs: 400,
  fistFromOpenMs: 600,
  gestureMaxSpeed: 0.35,
  rewindMs: 300,
  rewindLeadMs: 40,
  closingOnsetRate: 0.6,
  curlOnsetRate: 0.9,
  grabHoldMs: 120,
  grabSlopM: 0.012,
  releaseGraceMs: 50,
  fistDwellMs: 450,
  fistStillSpeed: 0.25,
  zoomStart: 'palms',
  zoomStillMs: 150,
  zoomStillSpeed: 0.1,
  zoomFacingDeg: 50,
  zoomFacingExitDeg: 70,
  zoomDeadbandM: 0.03
});

/**
 * Where the mapping is.
 *
 *   idle      nobody
 *   seen      a hand, not offered: it does nothing
 *   pointing  the ray follows the open hand
 *   pinched   two fingers on the thumb: a tap in progress
 *   spent     a pinch held too long or carried too far: nothing until the hand opens
 *   hold      `point2`, not yet grabbed: taking hold
 *   dragging  the globe is in the hand
 *   fist      the fist is held: the dwell is running, or has fired
 *   zooming   two hands have the sphere
 */
export type HandsPhase = 'idle' | 'seen' | 'pointing' | 'pinched' | 'spent' | 'hold' | 'dragging' | 'fist' | 'zooming';

/** The hand this sample, as measured: what the animation engine draws from. One object, refilled by `step`. */
export interface HandsFeel {
  t: number;
  phase: HandsPhase;
  /** `none`: nobody. `seen`: a hand that is not engaged. `engaged`: the hand has the ray (or the sphere). */
  state: 'none' | 'seen' | 'engaged';
  side: HandSide;
  /** Engaged: the ray, NDC. Seen: where the hand is in its box, NDC, so it can be shown where it is. */
  x: number;
  y: number;
  /** The ray's speed, NDC a second (smoothed), and the palm's, metres a second. */
  vx: number;
  vy: number;
  speed: number;
  /** How far the two fingers have closed toward the thumb: 0 the hand's own open aperture, 1 contact. */
  closing: number;
  /** 0..1: how sure the tracking is. Below 1 from `sureConf` down; the daemon halves its score when the lift into metres fails. */
  trust: number;
  /** True when the tracking has been unsure for a moment: shown, and said. */
  unsure: boolean;
  pose: HandPoseV2;
  /** Extension of the index, middle, ring and little finger, 1 straight .. 0 curled, and of the thumb's gap (aperture over the open one). */
  fingers: Float64Array;
  /** The fist's dwell, 0..1; 1 from the moment it fired until the fist is let go. */
  dwell: number;
  /** `point2` taking hold, 0..1; 1 while the globe is in the hand. */
  hold: number;
  dragging: boolean;
  /** While dragging: how far the hand has carried the globe since it was grabbed, NDC. */
  dragX: number;
  dragY: number;
  /** While two hands have the sphere: the factor since they took it. 0 otherwise. */
  zoom: number;
  /** Set in the one step a tap lands: how sharp it was, 0.4 (slow) .. 1 (quick). 0 otherwise. */
  tap: number;
  /**
   * THE SECOND HAND in view (2026-11-30): the other of two hands on the sphere, or simply a second hand
   * held up. It commands nothing on its own; it is measured so it can be DRAWN where it is, in the same
   * strokes as the first and dimmer: where it is in its box (NDC), which hand, how sure, and its
   * fingers (the thumb's gap against a nominal open hand: its own open aperture is never learnt).
   */
  other: boolean;
  otherX: number;
  otherY: number;
  otherSide: HandSide;
  otherTrust: number;
  otherFingers: Float64Array;
}

const cosDeg = (d: number): number => Math.cos((d * Math.PI) / 180);
const tanDeg = (d: number): number => Math.tan((d * Math.PI) / 180);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
/** Not `Math.hypot`: V8's makes an array of its arguments on every call, and this runs for every camera frame. */
const len3 = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);
const dist = (a: HandVec, b: HandVec): number => len3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** The share of a first-order low-pass a step of `dt` ms covers. */
const ema = (dt: number, tauMs: number): number => (dt <= 0 ? 0 : 1 - Math.exp(-dt / tauMs));

/** Both palms turned toward each other, each within `degrees` of the line between them (gesture-os.ts `palmsFacing`). */
export function palmsFacing(a: { palm: HandVec; normal: HandVec }, b: { palm: HandVec; normal: HandVec }, degrees: number): boolean {
  const between = dist(a.palm, b.palm);
  if (!(between > 1e-6)) return false;
  const ux = (b.palm[0] - a.palm[0]) / between, uy = (b.palm[1] - a.palm[1]) / between, uz = (b.palm[2] - a.palm[2]) / between;
  const limit = cosDeg(degrees);
  return a.normal[0] * ux + a.normal[1] * uy + a.normal[2] * uz >= limit && -(b.normal[0] * ux + b.normal[1] * uy + b.normal[2] * uz) >= limit;
}

/** How many aims are remembered for the rewind: 300 ms at 60 a second, and room. */
const RING = 32;

/** One tracked hand's memory, for the helper's speed. */
interface Track { id: number; x: number; y: number; z: number; t: number; speed: number }

export class WorkbenchHands {
  private readonly config: WorkbenchHandsConfig;
  private readonly out: WorkbenchAction[] = [];
  private readonly euro: OneEuro2D;
  /** What the hand is doing this sample, for the animation engine. Refilled by every `step`; read it at once. */
  readonly feel: HandsFeel = {
    t: 0, phase: 'idle', state: 'none', side: 'unknown', x: 0, y: 0, vx: 0, vy: 0, speed: 0, closing: 0, trust: 0, unsure: false, pose: 'other',
    fingers: new Float64Array(5), dwell: 0, hold: 0, dragging: false, dragX: 0, dragY: 0, zoom: 0, tap: 0,
    other: false, otherX: 0, otherY: 0, otherSide: 'unknown', otherTrust: 0, otherFingers: new Float64Array([1, 1, 1, 1, 1])
  };

  private mode: HandsPhase = 'idle';
  private lastT = Number.NEGATIVE_INFINITY;
  /** The pointer hand: its id, when it was last seen, where its palm was, and since when it has been offered. */
  private hand = -1;
  private seenAt = Number.NEGATIVE_INFINITY;
  private lastPalm: [number, number, number] = [0, 0, 0];
  private offeredSince = -1;
  private offerGapAt = -1;
  /** Since when the hand has been slack or turned away, or -1. */
  private slackSince = -1;
  /** The hand must be seen open again before a fist counts, and before anything after a spent pinch or a zoom. */
  private fistArmed = false;

  // ── the aim: the palm filtered in metres, the lean, and the relative mapping onto the canvas ──
  private palmX = 0;
  private palmY = 0;
  private palmZ = 0;
  private havePalm = false;
  private speed = 0;
  private leanX = 0;
  private leanY = 0;
  private leanHome = false;
  private leanX0 = 0;
  private leanY0 = 0;
  /** The aim, metres, that maps to the NDC `startX, startY`. */
  private anchorX = 0;
  private anchorY = 0;
  private startX = 0;
  private startY = 0;
  private aimX = 0;
  private aimY = 0;
  private velX = 0;
  private velY = 0;
  /** The aim is held where it was (a tap, a fist, a hand mid-change): the hand may drift under it. */
  private frozen = false;
  /** ...and it has been taken back to where it was when the hand began to change shape. */
  private rewound = false;
  /** This step's length, ms. */
  private dt = 0;
  /** Where the hand is in its box, NDC: where a hand that is only seen is shown. */
  private sawX = 0;
  private sawY = 0;
  private readonly ring = new Float64Array(RING * 3);
  private ringAt = 0;
  private ringN = 0;

  // ── the shape: how it is changing ──
  private aperture = Number.NaN;
  private apertureOpen = Number.NaN;
  private apertureRate = 0;
  private curl = Number.NaN;
  private curlRate = 0;
  /** The last moment the hand was plainly open and not changing shape. */
  private stableAt = Number.NEGATIVE_INFINITY;
  private unsureSince = -1;
  private trust = 0;

  // ── a tap ──
  private contactAt = 0;
  private contactX = 0;
  private contactY = 0;
  private contactZ = 0;
  // ── a hold and a drag ──
  private holdAt = 0;
  private holdX = 0;
  private holdY = 0;
  private holdZ = 0;
  private grabX = 0;
  private grabY = 0;
  private grabPalmX = 0;
  private grabPalmY = 0;
  private dragLastX = 0;
  private dragLastY = 0;
  private lostPoseAt = -1;
  // ── a fist ──
  private fistAt = 0;
  private fistFired = false;
  // ── two hands ──
  private helper = -1;
  private zoomBase = 0;
  private zoomSent = 1;
  private stillSince = -1;
  private readonly helperTrack: Track = { id: -1, x: 0, y: 0, z: 0, t: 0, speed: 0 };

  constructor(config: Partial<WorkbenchHandsConfig> = {}) {
    this.config = { ...WB_HANDS, ...config };
    this.euro = oneEuro2D(this.config.filter);
  }

  get phase(): HandsPhase { return this.mode; }

  /** Forget everything, letting go of whatever is held. The actions that does are returned. */
  reset(t: number): readonly WorkbenchAction[] {
    this.out.length = 0;
    this.drop(t);
    this.lastT = Number.NEGATIVE_INFINITY;
    this.feel.other = false;
    this.fill(t, null);
    return this.out;
  }

  /**
   * One sample in, the actions it means out, and `feel` refilled. The returned array is reused by
   * the next call: read it at once. A sample older than the last is ignored.
   */
  step(sample: WorkbenchHandSample): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    const t = sample.t;
    if (!Number.isFinite(t) || t <= this.lastT) return out;
    const c = this.config;
    if (Number.isFinite(this.lastT) && t - this.lastT > c.maxGapMs) this.drop(t);
    const dt = Number.isFinite(this.lastT) ? t - this.lastT : 0;
    this.lastT = t;
    this.dt = dt;
    this.feel.tap = 0;

    let first = sample.hands[0];
    // A hand the daemon barely believes is not read.
    if (first && !(first.conf >= c.minConf)) first = undefined;
    if (first && this.hand !== -1 && first.id !== this.hand) {
      // A new id where the old hand was is the same hand, found again. Anywhere else it is another hand.
      if (dist(first.palm, this.lastPalm) <= c.adoptRadiusM && t - this.seenAt <= c.lostMs) this.hand = first.id;
      else this.drop(t);
    }
    if (!first) {
      // Nobody: coast while depth still sees a hand, then let go.
      if (this.hand !== -1 && t - this.seenAt >= (sample.presence ? c.lostMs : c.goneMs)) this.drop(t);
      this.feel.other = false;
      this.fill(t, null);
      return out;
    }
    const fresh = this.hand === -1;
    this.hand = first.id;
    this.seenAt = t;
    this.lastPalm[0] = first.palm[0]; this.lastPalm[1] = first.palm[1]; this.lastPalm[2] = first.palm[2];
    if (fresh) this.dt = 0;
    this.measure(first, sample.frame, t, this.dt);
    this.sawX = this.boxNdc(first, sample.frame, 0);
    this.sawY = this.boxNdc(first, sample.frame, 1);
    if (fresh && this.mode === 'idle') this.mode = 'seen';

    const second = sample.hands[1] && sample.hands[1].conf >= c.minConf ? sample.hands[1] : undefined;
    const helperSpeed = second ? this.trackHelper(second, t) : 0;
    if (!second) this.helperTrack.id = -1;
    this.fillOther(second, sample.frame);

    // ── two hands: resizing the sphere ──────────────────────────────────────────────────────────
    if (this.mode === 'zooming') {
      const over = !second || second.id !== this.helper || !this.inBox(first, sample.frame, true) || !this.inBox(second, sample.frame, true) ||
        (c.zoomStart === 'pinch' ? first.reading.pose !== 'pinch2' || second.reading.pose !== 'pinch2' : !palmsFacing(first, second, c.zoomFacingExitDeg));
      if (over) {
        // It ends; the hand must be offered again before it points.
        this.mode = 'seen';
        this.offeredSince = -1;
        this.helper = -1;
        this.fill(t, first);
        return out;
      }
      const change = dist(first.palm, second!.palm) - this.zoomBase;
      const beyond = Math.sign(change) * Math.max(0, Math.abs(change) - c.zoomDeadbandM);
      const total = Math.max(0.05, (this.zoomBase + beyond) / this.zoomBase);
      if (Math.abs(total / this.zoomSent - 1) > 1e-4) {
        out.push({ kind: 'expand', factor: total / this.zoomSent, t });
        this.zoomSent = total;
      }
      this.fill(t, first);
      return out;
    }
    if (second && this.zoomReady(first, second, sample.frame, helperSpeed, t)) {
      // Whatever one hand was doing stops: a turn is let go of without a throw, the ray goes.
      this.putDown(t);
      this.mode = 'zooming';
      this.helper = second.id;
      this.zoomBase = Math.max(1e-3, dist(first.palm, second.palm));
      this.zoomSent = 1;
      this.stillSince = -1;
      this.fill(t, first);
      return out;
    }

    // ── one hand ───────────────────────────────────────────────────────────────────────────────
    const pose = first.reading.pose;
    const toward = this.toward(first);
    const inside = this.inBox(first, sample.frame, this.engaged());

    if (!this.engaged()) {
      // The clutch: open, palm to the screen, in the box, not rushing past, for the dwell.
      const placed = inside && toward >= cosDeg(c.engageDeg) && this.speed <= c.engageMaxSpeed;
      const offered = placed && pose === 'open';
      if (!offered) {
        // `relaxed` for a frame or two, the hand otherwise as offered, is the classifier's edge and not a withdrawal.
        if (placed && pose === 'relaxed' && this.offeredSince >= 0) {
          if (this.offerGapAt < 0) this.offerGapAt = t;
          if (t - this.offerGapAt > c.engageGapMs) this.offeredSince = -1;
        } else {
          this.offeredSince = -1;
        }
        this.mode = 'seen'; this.fill(t, first); return out;
      }
      this.offerGapAt = -1;
      if (this.offeredSince < 0) this.offeredSince = t;
      if (t - this.offeredSince < c.engageDwellMs) { this.mode = 'seen'; this.fill(t, first); return out; }
      this.engage(first, sample.frame);
    }

    if (!inside) { this.letGo(t); this.fill(t, first); return out; }

    // Slack, or turned away, for long enough: lifting the mouse.
    const slack = pose === 'relaxed' || pose === 'other' || (pose === 'open' && toward < cosDeg(c.awayDeg));
    if (slack && this.mode !== 'dragging') {
      if (this.slackSince < 0) this.slackSince = t;
      if (t - this.slackSince >= c.clutchMs) { this.letGo(t); this.fill(t, first); return out; }
    } else if (!slack) {
      this.slackSince = -1;
    }
    if (pose === 'open') this.fistArmed = true;

    switch (this.mode) {
      case 'pointing': {
        // A tap, a hold and a fist begin from a hand that was open a moment ago and is not on its way somewhere.
        const calm = this.speed <= c.gestureMaxSpeed;
        const fromOpen = t - this.stableAt;
        if (pose === 'pinch2' && calm && fromOpen <= c.fromOpenMs && toward >= cosDeg(c.awayDeg)) {
          this.freeze(true);
          this.mode = 'pinched';
          this.lostPoseAt = -1;
          this.contactAt = t;
          this.contactX = this.palmX; this.contactY = this.palmY; this.contactZ = this.palmZ;
        } else if (pose === 'point2' && calm && fromOpen <= c.fromOpenMs) {
          this.freeze(true);
          this.mode = 'hold';
          this.lostPoseAt = -1;
          this.holdAt = t;
          this.holdX = this.palmX; this.holdY = this.palmY; this.holdZ = this.palmZ;
        } else if (pose === 'fist' && this.fistArmed && calm && fromOpen <= c.fistFromOpenMs) {
          this.freeze(true);
          this.mode = 'fist';
          this.fistAt = t;
          this.fistFired = false;
        } else if (pose === 'open') {
          this.follow();
        } else {
          // Some shape on the way to another, or one that did not begin from an open hand: the ray holds still.
          this.freeze(false);
          if (pose === 'pinch2' || pose === 'point2' || pose === 'fist') this.mode = 'spent';
        }
        // The ray is shown where a tap would land from the moment the fingers touch.
        out.push({ kind: 'point', x: this.aimX, y: this.aimY, t });
        break;
      }

      case 'pinched': {
        const held = t - this.contactAt;
        if (pose === 'pinch2') {
          this.lostPoseAt = -1;
          // Held too long, or carried: not a tap. Nothing more until the hand has opened.
          if (held > c.tapMaxMs || len3(this.palmX - this.contactX, this.palmY - this.contactY, this.palmZ - this.contactZ) > c.tapSlopM) this.mode = 'spent';
          break;
        }
        const r = first.reading;
        // The classifier let go of the pose and the fingers are still on the thumb: its edge, not a release. Wait a moment.
        if (pose !== 'fist' && pose !== 'point2' && !(r.aperture2 >= c.tapReleaseAperture)) {
          if (this.lostPoseAt < 0) this.lostPoseAt = t;
          if (t - this.lostPoseAt >= c.releaseGraceMs) this.mode = 'spent';
          break;
        }
        // The fingers came off the thumb. A tap if they OPENED (not if the whole hand went on closing into a fist, or became two fingers pointing).
        const opened = pose !== 'fist' && pose !== 'point2' && Math.max(r.curl.index, r.curl.middle) < 0.62 && Math.min(r.curl.ring, r.curl.little) < 0.7;
        if (opened && held >= c.tapMinMs && held <= c.tapMaxMs) {
          out.push({ kind: 'point', x: this.aimX, y: this.aimY, t }, { kind: 'select', t });
          this.feel.tap = clamp(1.15 - held / c.tapMaxMs, 0.4, 1);
          this.mode = 'pointing';
          // One contact is one tap: the next begins from a hand that has been steadily open again.
          this.stableAt = Number.NEGATIVE_INFINITY;
        } else {
          this.mode = pose === 'fist' || pose === 'point2' ? 'spent' : 'pointing';
        }
        break;
      }

      case 'spent':
        if (pose === 'open') this.mode = 'pointing';
        break;

      case 'hold': {
        if (pose !== 'point2') {
          // A frame or two of another name is the classifier's edge; longer is the pose given up.
          if (this.lostPoseAt < 0) this.lostPoseAt = t;
          if (t - this.lostPoseAt >= c.releaseGraceMs) this.mode = 'pointing';
          break;
        }
        this.lostPoseAt = -1;
        const held = t - this.holdAt;
        const travel = len3(this.palmX - this.holdX, this.palmY - this.holdY, this.palmZ - this.holdZ);
        if (held >= c.grabHoldMs && travel > c.grabSlopM) {
          // Past the slop: take hold HERE, so the globe does not jump by the slop.
          this.mode = 'dragging';
          this.grabX = this.aimX; this.grabY = this.aimY;
          this.grabPalmX = this.palmX; this.grabPalmY = this.palmY;
          this.dragLastX = this.grabX; this.dragLastY = this.grabY;
          this.velX = 0; this.velY = 0;
          this.lostPoseAt = -1;
          out.push({ kind: 'rotate', phase: 'grab', x: this.grabX, y: this.grabY, t });
        }
        break;
      }

      case 'dragging': {
        // While turning the globe the hand may run past the canvas's edge: the turn goes on.
        const x = clamp(this.grabX + (this.palmX - this.grabPalmX) / c.reach[0], -2, 2);
        const y = clamp(this.grabY + (this.palmY - this.grabPalmY) / c.reach[1], -2, 2);
        if (this.dt > 0) {
          const a = ema(this.dt, 50);
          this.velX += a * (((x - this.dragLastX) * 1000) / this.dt - this.velX);
          this.velY += a * (((y - this.dragLastY) * 1000) / this.dt - this.velY);
        }
        this.dragLastX = x; this.dragLastY = y;
        if (pose !== 'point2') {
          if (this.lostPoseAt < 0) this.lostPoseAt = t;
          if (t - this.lostPoseAt >= c.releaseGraceMs) {
            out.push({ kind: 'rotate', phase: 'release', x, y, t });
            // The ray is where the hand let go; a closed hand must open before it does anything else.
            this.aimX = clamp(x, -1, 1); this.aimY = clamp(y, -1, 1);
            this.mode = pose === 'open' || pose === 'relaxed' || pose === 'other' ? 'pointing' : 'spent';
            this.slackSince = -1;
            this.stableAt = Number.NEGATIVE_INFINITY;
            break;
          }
        } else {
          this.lostPoseAt = -1;
        }
        out.push({ kind: 'rotate', phase: 'drag', x, y, t });
        break;
      }

      case 'fist': {
        if (pose !== 'fist') { this.mode = pose === 'pinch2' || pose === 'point2' ? 'spent' : 'pointing'; break; }
        if (this.fistFired) break;
        // The dwell starts again if the fist is carried about: a fist in passing is not a question.
        if (this.speed >= c.fistStillSpeed) { this.fistAt = t; break; }
        if (t - this.fistAt >= c.fistDwellMs) {
          this.fistFired = true;
          this.fistArmed = false;
          out.push({ kind: 'point', x: this.aimX, y: this.aimY, t }, { kind: 'context', t });
        }
        break;
      }

      default:
        break;
    }

    this.fill(t, first);
    return out;
  }

  /* ────────────────────────── measuring the hand ────────────────────────── */

  private engaged(): boolean {
    return this.mode !== 'idle' && this.mode !== 'seen' && this.mode !== 'zooming';
  }

  /** How squarely the palm is offered: the cosine of its angle to the screen. In both frames that is the normal's -z. */
  private toward(h: WorkbenchHand): number {
    const l = len3(h.normal[0], h.normal[1], h.normal[2]);
    return l > 0.5 ? -h.normal[2] / l : -1;
  }

  private inBox(h: WorkbenchHand, frame: FrameSpace, engaged: boolean): boolean {
    const c = this.config;
    const m = engaged ? c.boxExitMarginM : 0;
    if (frame === 'camera') {
      return Math.abs(h.palm[0] - c.cameraBoxCentre[0]) <= c.cameraBox[0] + m && Math.abs(h.palm[1] - c.cameraBoxCentre[1]) <= c.cameraBox[1] + m && Math.abs(h.palm[2] - c.cameraBoxCentre[2]) <= c.cameraBox[2] + m;
    }
    return Math.abs(h.palm[0]) <= c.deskBox[0] + m && Math.abs(h.palm[1]) <= c.deskBox[1] + m && Math.abs(h.palm[2]) <= c.deskBox[2] + m;
  }

  /** Where the hand is in its box, NDC: only to show a hand that is seen where it is, and to start the ray there. */
  private boxNdc(h: WorkbenchHand, frame: FrameSpace, axis: 0 | 1): number {
    const c = this.config;
    // The camera faces him: his right is its -x, and its y runs down.
    const v = frame === 'camera' ? -(h.palm[axis] - c.cameraBoxCentre[axis]) / c.cameraBox[axis] : h.palm[axis] / c.deskBox[axis];
    return clamp(v, -0.85, 0.85);
  }

  /** The palm, filtered, in the viewer's own frame (x to his right, y up); its speed; the lean; the shape's rates. */
  private measure(h: WorkbenchHand, frame: FrameSpace, t: number, dt: number): void {
    const c = this.config;
    const sx = frame === 'camera' ? -1 : 1;
    const sy = frame === 'camera' ? -1 : 1;
    const px = this.palmX, py = this.palmY, pz = this.palmZ;
    const f = this.euro.filter(h.palm[0] * sx, h.palm[1] * sy, t);
    this.palmX = f.x; this.palmY = f.y;
    this.palmZ = this.havePalm && dt > 0 ? pz + ema(dt, 60) * (h.palm[2] - pz) : h.palm[2];
    if (this.havePalm && dt > 0) {
      const now = (len3(this.palmX - px, this.palmY - py, this.palmZ - pz) * 1000) / dt;
      this.speed += ema(dt, 50) * (now - this.speed);
    } else {
      this.speed = 0;
    }
    this.havePalm = true;

    const r = h.reading;
    // The lean: where the palm's normal crosses a plane `leanM` in front of it. Read only from an open
    // hand offered to the screen; in any other shape the normal means something else, and the lean holds.
    const toward = this.toward(h);
    if (r.pose === 'open' && toward >= cosDeg(c.awayDeg)) {
      const limit = tanDeg(c.leanMaxDeg);
      const forward = Math.max(0.2, toward);
      const lx = clamp((h.normal[0] * sx) / forward, -limit, limit) * c.leanM;
      const ly = clamp((h.normal[1] * sy) / forward, -limit, limit) * c.leanM;
      if (!this.leanHome) { this.leanX = lx; this.leanY = ly; this.leanHome = true; }
      else { const a = ema(dt, c.leanTauMs); this.leanX += a * (lx - this.leanX); this.leanY += a * (ly - this.leanY); }
    }

    // The shape: aperture and curl, and how fast each is changing.
    const curl = (r.curl.index + r.curl.middle + r.curl.ring + r.curl.little) / 4;
    if (Number.isFinite(r.aperture2)) {
      if (Number.isFinite(this.aperture) && dt > 0) this.apertureRate += ema(dt, 40) * (((r.aperture2 - this.aperture) * 1000) / dt - this.apertureRate);
      else this.apertureRate = 0;
      this.aperture = r.aperture2;
    }
    if (Number.isFinite(this.curl) && dt > 0) this.curlRate += ema(dt, 40) * (((curl - this.curl) * 1000) / dt - this.curlRate);
    else this.curlRate = 0;
    this.curl = curl;
    const steady = r.pose === 'open' && this.apertureRate > -c.closingOnsetRate && this.curlRate < c.curlOnsetRate;
    if (steady) {
      this.stableAt = t;
      // The hand's own open aperture: what "not closed at all" is, for this hand, now.
      this.apertureOpen = Number.isFinite(this.apertureOpen) ? this.apertureOpen + ema(dt, 300) * (this.aperture - this.apertureOpen) : this.aperture;
    }

    const sure = clamp(h.conf / c.sureConf, 0, 1);
    this.trust = dt > 0 ? this.trust + ema(dt, 120) * (sure - this.trust) : sure;
    if (h.conf < c.sureConf) { if (this.unsureSince < 0) this.unsureSince = t; } else this.unsureSince = -1;
  }

  private trackHelper(h: WorkbenchHand, t: number): number {
    const tr = this.helperTrack;
    if (tr.id !== h.id) {
      tr.id = h.id; tr.speed = 0;
    } else {
      const dt = t - tr.t;
      if (dt > 0) tr.speed = (len3(h.palm[0] - tr.x, h.palm[1] - tr.y, h.palm[2] - tr.z) * 1000) / dt;
    }
    tr.x = h.palm[0]; tr.y = h.palm[1]; tr.z = h.palm[2]; tr.t = t;
    return tr.speed;
  }

  /* ────────────────────────── the aim ────────────────────────── */

  /** The hand was offered: the ray starts where the hand is in its box, and moves from there by how far the aim moves. */
  private engage(h: WorkbenchHand, frame: FrameSpace): void {
    this.mode = 'pointing';
    this.slackSince = -1;
    this.fistArmed = true;
    this.leanX0 = this.leanX; this.leanY0 = this.leanY;
    this.startX = this.boxNdc(h, frame, 0);
    this.startY = this.boxNdc(h, frame, 1);
    this.anchorX = this.palmX; this.anchorY = this.palmY;
    this.aimX = this.startX; this.aimY = this.startY;
    this.velX = 0; this.velY = 0;
    this.frozen = false;
    this.rewound = false;
    this.ringN = 0;
    this.remember();
  }

  /** The ray follows the hand. After it was held still (a tap, a fist), it picks up from where it is, not from where the hand drifted to. */
  private follow(): void {
    const c = this.config;
    const ax = this.palmX + (this.leanX - this.leanX0);
    const ay = this.palmY + (this.leanY - this.leanY0);
    if (this.frozen) {
      this.frozen = false;
      this.rewound = false;
      this.startX = this.aimX; this.startY = this.aimY;
      this.anchorX = ax; this.anchorY = ay;
    }
    let x = this.startX + (ax - this.anchorX) / c.reach[0];
    let y = this.startY + (ay - this.anchorY) / c.reach[1];
    // The canvas's edge is a wall: pushing into it stores nothing, so coming back answers at once.
    if (x > 1 || x < -1) { x = clamp(x, -1, 1); this.startX = x; this.anchorX = ax; }
    if (y > 1 || y < -1) { y = clamp(y, -1, 1); this.startY = y; this.anchorY = ay; }
    const dt = this.dt;
    if (dt > 0) {
      const a = ema(dt, 50);
      this.velX += a * (((x - this.aimX) * 1000) / dt - this.velX);
      this.velY += a * (((y - this.aimY) * 1000) / dt - this.velY);
    }
    this.aimX = x; this.aimY = y;
    this.remember();
  }

  private remember(): void {
    const o = this.ringAt * 3;
    this.ring[o] = this.lastT; this.ring[o + 1] = this.aimX; this.ring[o + 2] = this.aimY;
    this.ringAt = (this.ringAt + 1) % RING;
    if (this.ringN < RING) this.ringN++;
  }

  /**
   * Hold the aim still. With `rewind`, where it was when the hand BEGAN to change shape: the last
   * moment it was plainly open and steady, less a lead for the smoothing, and never further back than
   * the memory. Without, where it is: a shape on the way to another moves nothing yet.
   */
  private freeze(rewind: boolean): void {
    if (!this.frozen) { this.frozen = true; this.velX = 0; this.velY = 0; }
    if (!rewind || this.rewound) return;
    this.rewound = true;
    const c = this.config;
    const want = Math.max(this.lastT - c.rewindMs, this.stableAt - c.rewindLeadMs);
    let best = -1;
    let bestT = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < this.ringN; i++) {
      const at = this.ring[i * 3]!;
      if (at <= want && at > bestT) { bestT = at; best = i; }
    }
    if (best < 0) {
      // Nothing that old: the oldest there is.
      bestT = Number.POSITIVE_INFINITY;
      for (let i = 0; i < this.ringN; i++) { const at = this.ring[i * 3]!; if (at < bestT) { bestT = at; best = i; } }
    }
    if (best >= 0) { this.aimX = this.ring[best * 3 + 1]!; this.aimY = this.ring[best * 3 + 2]!; }
  }

  /* ────────────────────────── two hands ────────────────────────── */

  private zoomReady(a: WorkbenchHand, b: WorkbenchHand, frame: FrameSpace, speedB: number, t: number): boolean {
    const c = this.config;
    if (!this.inBox(a, frame, false) || !this.inBox(b, frame, false)) { this.stillSince = -1; return false; }
    if (c.zoomStart === 'pinch') return a.reading.pose === 'pinch2' && b.reading.pose === 'pinch2';
    const ready = a.reading.pose === 'open' && b.reading.pose === 'open' && palmsFacing(a, b, c.zoomFacingDeg) && this.speed < c.zoomStillSpeed && speedB < c.zoomStillSpeed;
    if (!ready) { this.stillSince = -1; return false; }
    if (this.stillSince < 0) this.stillSince = t;
    return t - this.stillSince >= c.zoomStillMs;
  }

  /* ────────────────────────── letting go ────────────────────────── */

  /** What is in the hand is put down: a turn without a throw, and the ray goes. */
  private putDown(t: number): void {
    if (this.mode === 'dragging') this.out.push({ kind: 'rotate', phase: 'cancel', t });
    if (this.engaged()) this.out.push({ kind: 'point', on: false, t });
  }

  /** The clutch opens: the hand is still seen, and must be offered again. */
  private letGo(t: number): void {
    this.putDown(t);
    this.mode = 'seen';
    this.offeredSince = -1;
    this.slackSince = -1;
    this.frozen = false;
    this.rewound = false;
  }

  /** The hand is gone: let go of the globe without a throw, take the ray away, forget the hand. */
  private drop(t: number): void {
    if (this.mode === 'dragging') this.out.push({ kind: 'rotate', phase: 'cancel', t });
    if (this.engaged()) this.out.push({ kind: 'point', on: false, t });
    this.mode = 'idle';
    this.hand = -1;
    this.helper = -1;
    this.offeredSince = -1;
    this.slackSince = -1;
    this.stillSince = -1;
    this.unsureSince = -1;
    this.fistArmed = false;
    this.frozen = false;
    this.rewound = false;
    this.havePalm = false;
    this.leanHome = false;
    this.speed = 0;
    this.trust = 0;
    this.aperture = Number.NaN;
    this.apertureOpen = Number.NaN;
    this.curl = Number.NaN;
    this.apertureRate = 0;
    this.curlRate = 0;
    this.stableAt = Number.NEGATIVE_INFINITY;
    this.ringN = 0;
    this.helperTrack.id = -1;
    this.euro.reset();
  }

  /* ────────────────────────── what it feels like ────────────────────────── */

  /** The second hand, as measured this sample: where it is, which it is, how sure, its fingers. Nothing is decided from it here. */
  private fillOther(h: WorkbenchHand | undefined, frame: FrameSpace): void {
    const f = this.feel;
    if (!h) { f.other = false; return; }
    const r = h.reading;
    f.other = true;
    f.otherSide = h.side;
    f.otherX = this.boxNdc(h, frame, 0);
    f.otherY = this.boxNdc(h, frame, 1);
    f.otherTrust = clamp(h.conf / this.config.sureConf, 0, 1);
    f.otherFingers[0] = 1 - clamp(r.curl.index, 0, 1);
    f.otherFingers[1] = 1 - clamp(r.curl.middle, 0, 1);
    f.otherFingers[2] = 1 - clamp(r.curl.ring, 0, 1);
    f.otherFingers[3] = 1 - clamp(r.curl.little, 0, 1);
    f.otherFingers[4] = Number.isFinite(r.aperture2) ? clamp(r.aperture2 / 0.5, 0, 1) : 1;
  }

  private fill(t: number, h: WorkbenchHand | null): void {
    const f = this.feel;
    const c = this.config;
    f.t = t;
    f.phase = this.mode;
    f.state = this.mode === 'idle' ? 'none' : this.mode === 'seen' ? 'seen' : 'engaged';
    if (!h) {
      // Coasting through a dropped frame: everything holds. Gone: everything is put down.
      if (this.mode === 'idle') { f.vx = 0; f.vy = 0; f.speed = 0; f.closing = 0; f.trust = 0; f.unsure = false; f.dwell = 0; f.hold = 0; f.dragging = false; f.zoom = 0; f.pose = 'other'; }
      return;
    }
    const r = h.reading;
    f.side = h.side;
    f.pose = r.pose;
    f.speed = this.speed;
    f.trust = this.trust;
    f.unsure = this.unsureSince >= 0 && t - this.unsureSince >= 150;
    const open = Number.isFinite(this.apertureOpen) ? Math.max(this.apertureOpen, 0.3) : 0.5;
    f.closing = Number.isFinite(r.aperture2) && this.mode !== 'seen' ? clamp((open - r.aperture2) / Math.max(0.05, open - 0.15), 0, 1) : 0;
    f.fingers[0] = 1 - clamp(r.curl.index, 0, 1);
    f.fingers[1] = 1 - clamp(r.curl.middle, 0, 1);
    f.fingers[2] = 1 - clamp(r.curl.ring, 0, 1);
    f.fingers[3] = 1 - clamp(r.curl.little, 0, 1);
    f.fingers[4] = Number.isFinite(r.aperture2) ? clamp(r.aperture2 / open, 0, 1) : 1;
    f.dwell = this.mode === 'fist' ? (this.fistFired ? 1 : clamp((t - this.fistAt) / c.fistDwellMs, 0, 1)) : 0;
    f.hold = this.mode === 'dragging' ? 1 : this.mode === 'hold' ? clamp((t - this.holdAt) / c.grabHoldMs, 0, 1) : 0;
    f.dragging = this.mode === 'dragging';
    f.zoom = this.mode === 'zooming' ? this.zoomSent : 0;
    if (this.mode === 'seen' || this.mode === 'zooming') {
      // Shown where it is in its box, so he sees that he is seen.
      f.x = this.sawX; f.y = this.sawY; f.vx = 0; f.vy = 0;
      f.dragX = 0; f.dragY = 0;
      return;
    }
    if (this.mode === 'dragging') {
      const x = clamp(this.grabX + (this.palmX - this.grabPalmX) / c.reach[0], -2, 2);
      const y = clamp(this.grabY + (this.palmY - this.grabPalmY) / c.reach[1], -2, 2);
      f.dragX = x - this.grabX; f.dragY = y - this.grabY;
      f.x = clamp(x, -1, 1); f.y = clamp(y, -1, 1);
      f.vx = this.velX; f.vy = this.velY;
      return;
    }
    f.dragX = 0; f.dragY = 0;
    f.x = this.aimX; f.y = this.aimY;
    f.vx = this.frozen ? 0 : this.velX;
    f.vy = this.frozen ? 0 : this.velY;
  }
}
