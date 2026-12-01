/**
 * "Open your hand, close it, open it again": what a SENTENCE has to be followed by before gestures arm.
 *
 * "Gesture mode" can be said by a loudspeaker, a video or a page as well as by William, and words
 * are bound to nobody. So a sentence arms nothing by itself (docs/13 § Voice, 2026-11-29): it opens
 * a short wait, and gestures arm only if ONE hand then makes a deliberate MOTION in front of the
 * camera. A loudspeaker has no hand; a photograph of a palm does not close; a hand resting open on
 * the desk does not close and open on cue.
 *
 * The motion, by the same tracked hand, inside the interaction box, palm to the screen:
 *
 *   1. OPEN     open and unpinched, for `stageMs`
 *   2. CLOSED   a fist, for `stageMs`, beginning within `stepMs` of the open
 *   3. OPEN     open again, for `stageMs`, beginning within `stepMs` of the fist
 *
 * "Open" and "fist" are the anatomical pose model's own answers (`handShape`, gesture-os.ts), each
 * believed only above `poseMin`; the shapes a hand passes through on the way between them are
 * neither and are waited through. And the frames must actually VARY, at whatever rate they come:
 *
 *   - a stream whose joints do not change at all from frame to frame (`staticFrames` in a row) is a
 *     picture or a replayed frame, and starts the whole motion again;
 *   - a shape is HELD only by a frame that differs from the one before it. A frame that is
 *     bit-identical to the last completes no stage, so a slow stream cannot give a still picture
 *     its `stageMs` inside the few frames it takes to be called static.
 *
 * Anything that breaks it starts it again from 1: no hand, a second hand, another hand id, the palm
 * turned away, the hand outside the inner part of the box, the palm travelling faster than
 * `maxSpeed`, a gap in the frames, a step that took too long.
 *
 * A step that took too long has one more consequence: the hand that dawdled is SPENT. Its open is
 * not counted as a new "open" while it goes on being held; it must first make a fist (or leave and
 * come back), and then open, close and open. Without that, an open hand resting in view would
 * begin the motion afresh every three seconds, the first limit would mean nothing, and one clench
 * at any moment of the wait would arm.
 *
 * It decides one thing and injects nothing: the service arms (or does not) on its answer.
 *
 * Pure: no clock of its own. The caller says when each frame arrived, on the one monotonic clock
 * the service runs on.
 */

import type { DaemonCalibration, FrameHand, HandFrame, Vec3Tuple } from './hand-frame.js';
import { DEFAULT_OS_CONFIG, apertureOf, handShape, type OsControlConfig } from './gesture-os.js';
import { argmax } from './pose-model.js';

export interface ShowHandConfig {
  /** How long each of the three shapes must be held to count, ms. */
  stageMs: number;
  /** The fist must begin within this of the open, and the second open within this of the fist, ms. */
  stepMs: number;
  /** The pose model's probability a shape must reach to be believed. */
  poseMin: number;
  /** The palm may not travel faster than this while the motion is made, m/s: it is made in place. */
  maxSpeed: number;
  /** The share of the box's half-extents the palm must be inside, 0..1. The rest is "at the edge". */
  innerShare: number;
  /** A gap between frames longer than this is a break, ms. */
  maxGapMs: number;
  /** This many frames in a row with every joint exactly where it was: not a living hand. */
  staticFrames: number;
}

export const DEFAULT_SHOW_HAND: ShowHandConfig = {
  // *start*. Nine frames at sixty a second: longer than a shape passed through, shorter than a pause.
  stageMs: 150,
  // *start*, the reviewer's figure: each step within about three seconds of the last.
  stepMs: 3000,
  // The machine's own threshold for entering a pose (`poseEnter`).
  poseMin: 0.6,
  // *start*. Closing a fist moves the palm centre a centimetre or two; carrying the hand across the box is 0.5 m/s.
  maxSpeed: 0.4,
  // *start*. The outer fifth of the box is its edge.
  innerShare: 0.8,
  // Twelve frames at sixty a second.
  maxGapMs: 200,
  // *start*. A real hand never repeats itself to the last bit; three identical frames in a row is a still picture.
  staticFrames: 3
};

/** Which of the three shapes is being waited for: 1 open, 2 closed, 3 open again. */
export type ShowHandStage = 1 | 2 | 3;

/** What this frame did. The first three are progress; the rest start the motion again. */
export type ShowHandWhy =
  | 'open' | 'closed' | 'reopened' | 'between' | 'shown'
  | 'no-hand' | 'two-hands' | 'unsure' | 'palm-away' | 'outside' | 'moving' | 'gap' | 'another-hand' | 'static' | 'too-slow';

export interface ShowHandAnswer {
  /** True on the frame the motion was completed. */
  shown: boolean;
  /** The shape being waited for now. */
  stage: ShowHandStage;
  why: ShowHandWhy;
}

export interface ShowHand {
  /** One frame, and when it arrived (ms, a clock that does not go back). */
  feed(frame: HandFrame, atMs: number, calibration?: DaemonCalibration | null): ShowHandAnswer;
  reset(): void;
}

const cosDeg = (degrees: number): number => Math.cos((degrees * Math.PI) / 180);

function boxOf(frame: HandFrame, calibration: DaemonCalibration | null, os: OsControlConfig): { centre: Vec3Tuple; half: Vec3Tuple } {
  if (frame.frame === 'camera') return { centre: os.cameraBoxCentre, half: os.cameraBox };
  const box = calibration?.box;
  if (box && box.length === 3 && box.every((v) => Number.isFinite(v) && v > 0)) return { centre: [0, 0, 0], half: box };
  return { centre: [0, 0, 0], half: os.defaultBox };
}

/** Where this one hand is, taken alone: null when it is placed as asked, else why it is not. Its SHAPE is not judged here. */
export function placed(hand: FrameHand, frame: HandFrame, calibration: DaemonCalibration | null, config: ShowHandConfig, os: OsControlConfig): ShowHandWhy | null {
  if (hand.conf < os.minHandConf) return 'unsure';
  // Palm toward the screen (desk frame) or the lens (camera frame): out of the palm is -z in both.
  if (-hand.palm_normal[2] < cosDeg(os.palmExitDeg)) return 'palm-away';
  const box = boxOf(frame, calibration, os);
  for (let k = 0; k < 3; k++) {
    if (Math.abs(hand.palm[k]! - box.centre[k]!) > box.half[k]! * config.innerShare) return 'outside';
  }
  return null;
}

/** The shape, as far as it is believed: open (and not pinched), a fist, or neither. */
export function shapeOf(hand: FrameHand, config: ShowHandConfig, os: OsControlConfig): 'open' | 'fist' | null {
  const shape = handShape(hand);
  if (!shape) return null;
  const best = argmax(shape.posterior);
  if (best.p < config.poseMin) return null;
  if (best.pose === 'fist') return 'fist';
  if (best.pose !== 'open') return null;
  // Open means the fingers apart as well: an index-to-thumb pinch leaves three fingers open, and it is the button.
  const aperture = apertureOf(hand);
  return Number.isFinite(aperture) && aperture >= os.pinchOff ? 'open' : null;
}

const sameJoints = (a: readonly Vec3Tuple[], b: readonly Vec3Tuple[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1] || a[i]![2] !== b[i]![2]) return false;
  }
  return true;
};

export function createShowHand(config: ShowHandConfig = DEFAULT_SHOW_HAND, os: OsControlConfig = DEFAULT_OS_CONFIG): ShowHand {
  let stage: ShowHandStage = 1;
  let id: number | null = null;
  let last: { at: number; palm: Vec3Tuple; joints: Vec3Tuple[] } | null = null;
  /** Since when the shape this stage wants has been seen without a break. */
  let shapeSince: number | null = null;
  /** When the stage before this one was completed: the step's clock. */
  let stepFrom: number | null = null;
  let identical = 0;
  /** A step took too long: nothing this hand shows is counted again until it has made a fist (or left). */
  let spent = false;

  const again = (why: ShowHandWhy): ShowHandAnswer => {
    stage = 1;
    id = null;
    last = null;
    shapeSince = null;
    stepFrom = null;
    identical = 0;
    spent = false;
    return { shown: false, stage: 1, why };
  };

  return {
    feed(frame, atMs, calibration = null) {
      if (!Number.isFinite(atMs)) return again('gap');
      if (frame.hands.length === 0) return again('no-hand');
      if (frame.hands.length !== 1) return again('two-hands');
      const hand = frame.hands[0]!;
      const fault = placed(hand, frame, calibration, config, os);
      if (fault) return again(fault);
      if (id !== null && hand.id !== id) return again('another-hand');
      if (last) {
        if (atMs - last.at > config.maxGapMs || atMs < last.at) return again('gap');
        // A living hand never repeats itself exactly. A picture does, frame after frame.
        identical = sameJoints(hand.joints, last.joints) ? identical + 1 : 0;
        if (identical >= config.staticFrames) return again('static');
        const dt = (atMs - last.at) / 1000;
        if (dt > 0) {
          const moved = Math.hypot(hand.palm[0] - last.palm[0], hand.palm[1] - last.palm[1], hand.palm[2] - last.palm[2]);
          if (moved / dt >= config.maxSpeed) return again('moving');
        }
      }
      id = hand.id;
      last = { at: atMs, palm: hand.palm, joints: hand.joints };
      if (stepFrom !== null && atMs - stepFrom > config.stepMs) {
        // From 1 again, by the same hand (its id and its last frame are kept, so every other rule
        // goes on being asked of it), and not with the open it has been holding all this while.
        stage = 1;
        shapeSince = null;
        stepFrom = null;
        spent = true;
        return { shown: false, stage: 1, why: 'too-slow' };
      }

      const shape = shapeOf(hand, config, os);
      if (spent) {
        // Only a believed fist ends it (or the hand leaving: `again`). A shape that is merely unsure
        // for a frame does not, or a hand at rest would be un-spent by its own flicker.
        if (shape !== 'fist') return { shown: false, stage, why: 'between' };
        spent = false;
      }
      const wanted = stage === 2 ? 'fist' : 'open';
      if (shape !== wanted) {
        // The other shape, or one on the way between them: waited through, and it holds nothing.
        shapeSince = null;
        return { shown: false, stage, why: 'between' };
      }
      shapeSince ??= atMs;
      // Long enough, AND on a frame that is not a copy of the one before it: a copy holds nothing.
      if (atMs - shapeSince < config.stageMs || identical > 0) return { shown: false, stage, why: 'between' };
      // This stage's shape has been held long enough.
      shapeSince = null;
      stepFrom = atMs;
      if (stage === 1) {
        stage = 2;
        return { shown: false, stage, why: 'open' };
      }
      if (stage === 2) {
        stage = 3;
        return { shown: false, stage, why: 'closed' };
      }
      again('shown');
      return { shown: true, stage: 3, why: 'reopened' };
    },
    reset() {
      again('no-hand');
    }
  };
}
