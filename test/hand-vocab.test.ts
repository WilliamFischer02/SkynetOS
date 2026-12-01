/**
 * The one classifier (packages/shared/hand-vocab.ts), on the synthetic hand and on William's own.
 *
 * Two halves, and they prove different things.
 *
 * THE SYNTHETIC HAND (hand-synth-metric.ts) performs the vocabulary of 2026-11-30 exactly: an open
 * hand, the two-finger tap, the fist, the two-finger point. On it the classifier's LOGIC is held:
 * each pose is named from any view, the near-misses are not (a peace sign's V, one pointing finger,
 * an index-only pinch, a thumbs-up), a held pose survives noise at its threshold, and each distance
 * is read from the source the header of hand-vocab.ts says it is.
 *
 * RECORDING A is ninety seconds of William's real hand making the OLD vocabulary (2026-11-30,
 * `%APPDATA%/SkynetOS/gesture/sessions/20261130-145004-mediapipe.jsonl`). It is HIS HAND, and the
 * repository is public: nothing about his hands is committed (docs/13 § Where data lives). So this
 * half runs on two sets of data, and only the first is in the repository:
 *
 *   THE GENERIC HAND SESSION, which runs everywhere.
 *     gesture-daemon/tests/data/generic-hand-session.json, TRACKED: three short excerpts of that
 *     session RETARGETED onto the synthetic test hand by gesture-daemon/tools/retarget_excerpt.py.
 *     The motion and the timing are the session's; every bone length and the size are the synthetic
 *     hand's; it holds no image landmark, no depth reading and no intrinsics
 *     (test/helpers/generic-hand-session.ts says what is rebuilt for the wire's shape, and how).
 *     An open hand held still, two deliberate index pinches, and the false second "hand" whose
 *     impossible size used to void its frames.
 *
 *   HIS OWN RECORDING, which runs only on the machine it was made on.
 *     test/fixtures/gesture/, IGNORED BY GIT: two gzipped excerpts, the daemon's lines exactly as
 *     sent. Every test that reads them is SKIPPED, and its name says so, where the folder is absent.
 *
 *     recording-a-ten-pinches     20.7 s to 40.4 s: ten deliberate index-to-thumb pinches. The daemon's
 *                                 lift was failing its bone check, so the hand arrives at conf 0.49 and
 *                                 its fingertips at 0.20. The machine of that morning pressed NOTHING.
 *     recording-a-peace-and-fist  49.6 s to 60.6 s: two peace signs, a fist in passing, and the
 *                                 hand with an impossible size whose frames the old sanitiser voided
 *                                 (83 of the recording's 111 are in this excerpt).
 *
 * On both the PLUMBING is held: the sanitiser keeps every frame, the picture decides where the 3D
 * sample is doubtful, deliberate pinches are believed closures, and the old vocabulary's machine
 * presses where it pressed none. What neither can hold is the new vocabulary: nobody has recorded a
 * two-finger tap or a held fist yet. That is recording C, and until it exists every threshold for
 * those two is a start value.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { FrameHand, HandFrame } from '@shared/hand-frame.js';
import { inspectDaemonMessage } from '@shared/hand-frame-parse.js';
import { POSES, blendPose, mulberry32, type HandPose } from '@shared/hand-synth.js';
import { METRIC_POSES, metricHand, type MetricHandOptions } from '@shared/hand-synth-metric.js';
import {
  DEFAULT_HAND_VOCAB,
  HAND_POSES_V2,
  classifyFeatures,
  handFeatures,
  handPicture,
  readHand,
  type HandPoseV2,
  type HandReading
} from '@shared/hand-vocab.js';
import { DEFAULT_OS_CONFIG, V1_OS_CONFIG, createOsControl, type OsControlConfig, type OsFacts } from '@shared/gesture-os.js';
import type { HeldState, InjectReport, OsCommand, VirtualDesktop } from '@shared/os-command.js';
import { GENERIC_SESSION_PATH, NOMINAL_CAMERA, genericLines, genericSessionFile, type GenericSegment } from './helpers/generic-hand-session.js';

const OPEN = POSES.openRelaxed;
const TAP = METRIC_POSES.pinch2;
const FIST = POSES.fist;
const POINT2 = METRIC_POSES.point2;

/** The views a hand offered to the screen is seen from: straight on, turned, tilted, rolled, moved, either frame. */
const VIEWS: MetricHandOptions[] = [
  {},
  { at: [0.15, -0.08, 0.1] },
  { yaw: 30 },
  { yaw: -30 },
  { pitch: 25 },
  { pitch: -25 },
  { roll: 30 },
  { yaw: 20, pitch: -15, roll: -25 },
  { chirality: 'left' },
  { chirality: 'left', yaw: -25, roll: 20 },
  { space: 'camera', at: [0.05, 0.1, 0.55] },
  { space: 'camera', at: [-0.1, 0.05, 0.7], yaw: 25, pitch: 15 }
];

describe('the vocabulary, on the synthetic hand', () => {
  const NAMED: [string, HandPose, HandPoseV2][] = [
    ['an open hand, stretched', POSES.open, 'open'],
    ['an open hand as it is really held', OPEN, 'open'],
    ['the two-finger tap', TAP, 'pinch2'],
    ['the tap with the other two fingers folded, as a pen is held', METRIC_POSES.pinch2Curled, 'pinch2'],
    ['a fist, thumb across', FIST, 'fist'],
    ['a fist, thumb beside the index', POSES.fistThumbBeside, 'fist'],
    ['the two-finger point', POINT2, 'point2']
  ];

  it('names each pose from every view, with its joints measured in 3D and on the picture alone', () => {
    for (const [name, pose, expected] of NAMED) {
      for (const view of VIEWS) {
        for (const depthValid of [true, false]) {
          const reading = readHand(metricHand(pose, { ...view, depthValid }));
          expect({ name, view, depthValid, pose: reading.pose }).toEqual({ name, view, depthValid, pose: expected });
          expect(reading.confidence).toBeGreaterThan(0);
          expect(reading.confidence).toBeLessThanOrEqual(1);
          // Measured depth is always the source when there is any. Without it the picture is, for the pose
          // where the source matters (the tap); elsewhere the joints may overrule a picture they contradict.
          if (depthValid) expect(reading.apertureSource).toBe('3d');
          else if (expected === 'pinch2') expect(reading.apertureSource).toBe('2d');
        }
      }
    }
  });

  it('does not name the near-misses: a V, one finger, an index-only pinch, a thumbs-up, a claw', () => {
    const NOT: [string, HandPose, HandPoseV2[]][] = [
      ["a peace sign: two fingers extended but APART, which is not the two-finger point", POSES.peace, ['point2', 'pinch2', 'fist', 'open']],
      ['one pointing finger: the middle is folded', POSES.point, ['point2', 'pinch2', 'fist', 'open']],
      ['an index-only pinch (the old left button): the middle finger is somewhere else', METRIC_POSES.pinchIndex, ['pinch2', 'fist', 'point2']],
      ['a thumb-to-middle pinch (the scroll grab)', METRIC_POSES.pinchMiddle, ['pinch2', 'fist', 'point2']],
      ['a thumbs-up: a fist in its fingers, and the thumb nowhere near them', POSES.thumbsUp, ['fist', 'pinch2', 'point2', 'open']],
      ['a half-closed claw: on the way somewhere, and nothing yet', POSES.claw, ['fist', 'pinch2', 'point2', 'open']]
    ];
    for (const [name, pose, never] of NOT) {
      for (const view of VIEWS) {
        for (const depthValid of [true, false]) {
          const got = readHand(metricHand(pose, { ...view, depthValid })).pose;
          expect({ name, view, depthValid, wrong: never.includes(got) ? got : null }).toEqual({ name, view, depthValid, wrong: null });
        }
      }
    }
  });

  it('measures what it says it measures: aperture2, together and curl, as numbers', () => {
    const open = readHand(metricHand(OPEN));
    const tap = readHand(metricHand(TAP));
    const fist = readHand(metricHand(FIST));
    // Thumb tip to the midpoint of the two fingertips: 12 mm on a 186 mm hand when the pads touch.
    expect(tap.aperture2).toBeCloseTo(0.065, 2);
    expect(open.aperture2).toBeCloseTo(0.422, 2);
    // Two fingertips side by side are a finger's width apart; a peace sign's are three times that.
    expect(tap.together).toBeCloseTo(0.102, 2);
    expect(readHand(metricHand(POINT2)).together).toBeLessThan(DEFAULT_HAND_VOCAB.togetherOn);
    expect(readHand(metricHand(POSES.peace)).together).toBeGreaterThan(DEFAULT_HAND_VOCAB.togetherOff);
    // Curl: 0 straight, 1 folded into the palm. A tap's two fingers are bent, not folded.
    for (const finger of ['index', 'middle', 'ring', 'little'] as const) {
      expect(open.curl[finger]).toBeLessThan(0.15);
      expect(fist.curl[finger]).toBeGreaterThan(0.95);
    }
    expect(Math.max(tap.curl.index, tap.curl.middle)).toBeLessThan(0.3);
    expect(Math.max(tap.curl.index, tap.curl.middle)).toBeLessThan(DEFAULT_HAND_VOCAB.pinchMaxCurl);
    const point = readHand(metricHand(POINT2));
    expect(Math.max(point.curl.index, point.curl.middle)).toBeLessThan(0.05);
    expect(Math.min(point.curl.ring, point.curl.little)).toBeGreaterThan(0.9);
  });

  it('has exactly the surface the Workbench imports', () => {
    expect([...HAND_POSES_V2].sort()).toEqual(['fist', 'open', 'other', 'pinch2', 'point2', 'relaxed']);
    const reading: HandReading = readHand(metricHand(POINT2));
    expect(Object.keys(reading).sort()).toEqual(['aperture2', 'apertureSource', 'confidence', 'curl', 'pointing', 'pose', 'together']);
    expect(Object.keys(reading.curl).sort()).toEqual(['index', 'little', 'middle', 'ring']);
  });

  it('pointing is the unit direction of the two fingers in the frame it was given, only for the two-finger point', () => {
    const up = readHand(metricHand(POINT2)).pointing!;
    expect(Math.hypot(...up)).toBeCloseTo(1, 9);
    // Fingers up in the desk frame.
    expect(up[1]).toBeGreaterThan(0.97);
    // Pitched forward 70 degrees: the fingers now point at the screen (desk -z).
    const forward = readHand(metricHand(POINT2, { pitch: 70 }));
    expect(forward.pose).toBe('point2');
    expect(Math.abs(forward.pointing![2])).toBeGreaterThan(0.85);
    expect(Math.hypot(...forward.pointing!)).toBeCloseTo(1, 9);
    // In the camera frame up is -y.
    expect(readHand(metricHand(POINT2, { space: 'camera', at: [0, 0, 0.6] })).pointing![1]).toBeLessThan(-0.97);
    for (const pose of [OPEN, TAP, FIST, POSES.peace]) expect(readHand(metricHand(pose)).pointing).toBeNull();
  });

  it('two fingers aimed straight at the lens are still extended: curl does not depend on the view', () => {
    for (const pitch of [0, 30, 60, 80]) {
      for (const depthValid of [true, false]) {
        const reading = readHand(metricHand(POINT2, { pitch, depthValid }));
        expect({ pitch, depthValid, index: reading.curl.index < 0.1, ring: reading.curl.ring > 0.9 }).toEqual({ pitch, depthValid, index: true, ring: true });
      }
    }
  });

  it('hysteresis: a held pose is left on looser thresholds than it is entered on', () => {
    // Half way between contact and release, coming from each side.
    const between = [0.45, 0.5, 0.55].map((t) => metricHand(blendPose(OPEN, TAP, t))).find((hand) => {
      const a = handFeatures(hand)!.aperture2;
      return a > DEFAULT_HAND_VOCAB.pinchOn + 0.01 && a < DEFAULT_HAND_VOCAB.pinchOff - 0.01;
    })!;
    expect(between).toBeDefined();
    expect(readHand(between).pose).not.toBe('pinch2');
    expect(readHand(between, readHand(metricHand(OPEN))).pose).not.toBe('pinch2');
    expect(readHand(between, readHand(metricHand(TAP))).pose).toBe('pinch2');
    // The same for a fist that has loosened a little, and for an open hand that has curled a little.
    const loose = metricHand(blendPose(FIST, OPEN, 0.3));
    expect(readHand(loose).pose).not.toBe('fist');
    expect(readHand(loose, readHand(metricHand(FIST))).pose).toBe('fist');
    // And a pose that is not being held gets no help: `previous` only ever makes the SAME pose easier to keep.
    expect(readHand(loose, readHand(metricHand(TAP))).pose).not.toBe('fist');
  });

  it('a held pose does not chatter under noise at its threshold', () => {
    // 2 mm of noise on every joint coordinate, a little worse than William's fingertips measured (1.5 to 3 mm in all).
    const rng = mulberry32(7);
    for (const [pose, expected] of [[TAP, 'pinch2'], [FIST, 'fist'], [POINT2, 'point2'], [POSES.open, 'open']] as const) {
      let reading: HandReading | null = null;
      let held = 0;
      for (let i = 0; i < 600; i++) {
        reading = readHand(metricHand(pose, { noiseM: 0.002, rng }), reading);
        if (reading.pose === expected) held += 1;
      }
      expect({ expected, held: held >= 590 }).toEqual({ expected, held: true });
    }
  });

  it('the classifier ALONE cannot tell a fist on its way from a tap: the hand passes through the shape, which is why the machine waits', () => {
    // Stated as a test so that nobody "fixes" the machine's wait (gesture-os.ts, decision 3) by trusting the pose.
    let reading: HandReading | null = null;
    const seen: HandPoseV2[] = [];
    for (let i = 0; i <= 40; i++) {
      reading = readHand(metricHand(blendPose(OPEN, FIST, i / 40)), reading);
      if (seen.at(-1) !== reading.pose) seen.push(reading.pose);
    }
    expect(seen[0]).toBe('open');
    expect(seen.at(-1)).toBe('fist');
    expect(seen).toContain('pinch2');
    // But a fist once made is never a tap, and a tap once made is never a fist, however long they are held.
    expect(readHand(metricHand(FIST), reading).pose).toBe('fist');
    expect(readHand(metricHand(TAP), readHand(metricHand(TAP))).pose).toBe('pinch2');
  });
});

describe('which source decides: the 3D joints or the 2D picture', () => {
  it('measured depth is the truth; without it the clear picture decides; with neither, the joints as given', () => {
    const measured = handFeatures(metricHand(TAP))!;
    expect(measured.apertureTier).toBe('measured');
    const picture = handFeatures(metricHand(TAP, { depthValid: false }))!;
    expect(picture.apertureTier).toBe('picture');
    expect(picture.picture.clear).toBe(true);
    const neither = handFeatures(metricHand(TAP, { depthValid: false, pictureOff: true }))!;
    expect(neither.apertureTier).toBe('model');
    expect(neither.picture.clear).toBe(false);
    // The reading says '2d' only for the picture.
    expect(readHand(metricHand(TAP)).apertureSource).toBe('3d');
    expect(readHand(metricHand(TAP, { depthValid: false })).apertureSource).toBe('2d');
    expect(readHand(metricHand(TAP, { depthValid: false, pictureOff: true })).apertureSource).toBe('3d');
    // A joint with measured depth but a confidence the daemon has knocked down is not "measured".
    expect(handFeatures(metricHand(TAP, { tipConf: 0.2 }))!.apertureTier).toBe('picture');
  });

  it('the picture and the joints agree about a tap seen face-on, to a few hundredths, from every view', () => {
    for (const view of VIEWS) {
      for (const pose of [TAP, METRIC_POSES.pinch2Curled]) {
        const features = handFeatures(metricHand(pose, { ...view, depthValid: false }))!;
        expect(features.picture.clear).toBe(true);
        expect({ view, gap: Math.abs(features.aperture2d - features.aperture3d) < 0.04 }).toEqual({ view, gap: true });
        expect(features.aperture2d).toBeLessThan(DEFAULT_HAND_VOCAB.pinchOn);
      }
    }
  });

  it('the picture is CLEAR only when every point is in the frame, the hand is big enough and the palm is face-on', () => {
    expect(handPicture(metricHand(OPEN))).toMatchObject({ clear: true, inFrame: true });
    expect(handPicture(metricHand(OPEN)).faceOn).toBeGreaterThan(0.9);
    // Cut by the edge of the frame.
    expect(handPicture(metricHand(OPEN, { pictureOff: true }))).toMatchObject({ clear: false, inFrame: false });
    // Turned 70 degrees from the lens: the palm covers a third of what it would square-on.
    const turned = handPicture(metricHand(OPEN, { yaw: 70 }));
    expect(turned.faceOn).toBeLessThan(DEFAULT_HAND_VOCAB.faceOnMin);
    expect(turned.clear).toBe(false);
    // Face-on falls as the cosine of the turn, near enough.
    for (const yaw of [0, 20, 40, 60]) {
      expect(Math.abs(handPicture(metricHand(OPEN, { yaw })).faceOn - Math.cos((yaw * Math.PI) / 180))).toBeLessThan(0.12);
    }
    // Three metres away in the camera frame: a hand a twentieth of the picture's height.
    const far = handPicture(metricHand(OPEN, { space: 'camera', at: [0, 0, 3] }));
    expect(far.size).toBeLessThan(DEFAULT_HAND_VOCAB.minPictureSize);
    expect(far.clear).toBe(false);
    // The ruler does not shrink when the fingers curl: it is the palm.
    const sizes = [OPEN, TAP, FIST, POINT2].map((pose) => handPicture(metricHand(pose)).size);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(0.02);
  });

  it('a pinch seen edge-on is NOT decided by the picture: turned away, it falls back to the joints as given', () => {
    const edge = handFeatures(metricHand(TAP, { yaw: 75, depthValid: false }))!;
    expect(edge.picture.clear).toBe(false);
    expect(edge.apertureTier).toBe('model');
    // An OPEN hand turned edge-on has its thumb and fingertips nearly in line in the picture. Trusted, the
    // picture would shorten that distance; it is not trusted, and the reading is the 3D one.
    const open = handFeatures(metricHand(POSES.open, { yaw: 80, depthValid: false }))!;
    expect(open.aperture2d).toBeLessThan(open.aperture3d);
    expect(open.aperture2).toBe(open.aperture3d);
  });

  it('curl comes from the joints in space even when no depth is measured: the picture hides a folded finger', () => {
    // A peace sign face-on: the ring finger is folded onto the palm, its first bone pointing at the lens.
    const reading = readHand(metricHand(POSES.peace, { depthValid: false }));
    expect(reading.curl.ring).toBeGreaterThan(0.9);
    expect(reading.curl.little).toBeGreaterThan(0.9);
    expect(reading.curl.index).toBeLessThan(0.1);
  });
});

describe('it never throws, and a hand it cannot measure is nothing', () => {
  it('reads garbage as `other` with confidence 0', () => {
    const good = metricHand(OPEN);
    const bad: [string, (hand: FrameHand) => void][] = [
      ['a NaN joint', (hand) => { hand.joints[8] = [Number.NaN, 0, 0]; }],
      ['an infinite joint', (hand) => { hand.joints[4] = [0, Number.POSITIVE_INFINITY, 0]; }],
      ['twenty joints', (hand) => { hand.joints.pop(); }],
      ['a hand size of zero', (hand) => { hand.size_m = 0; }],
      ['a negative hand size', (hand) => { hand.size_m = -0.2; }],
      ['a hand size that is not a number', (hand) => { hand.size_m = Number.NaN; }],
      ['joints that are not an array', (hand) => { (hand as unknown as { joints: unknown }).joints = null; }]
    ];
    for (const [name, spoil] of bad) {
      const hand = JSON.parse(JSON.stringify(good)) as FrameHand;
      spoil(hand);
      let reading: HandReading | null = null;
      expect(() => { reading = readHand(hand); }).not.toThrow();
      expect({ name, pose: reading!.pose, confidence: reading!.confidence, pointing: reading!.pointing }).toEqual({ name, pose: 'other', confidence: 0, pointing: null });
    }
    for (const junk of [null, undefined, 42, 'hand', {}, []]) {
      expect(() => readHand(junk as unknown as FrameHand)).not.toThrow();
      expect(readHand(junk as unknown as FrameHand).pose).toBe('other');
      expect(handPicture(junk as unknown as FrameHand).clear).toBe(false);
    }
  });

  it('a hand with no usable picture is still read from its joints', () => {
    const hand = metricHand(TAP);
    (hand as unknown as { image: unknown }).image = [[Number.NaN, 0]];
    expect(readHand(hand).pose).toBe('pinch2');
    const unmeasured = metricHand(TAP, { depthValid: false });
    (unmeasured as unknown as { image: unknown }).image = [];
    expect(handFeatures(unmeasured)!.apertureTier).toBe('model');
  });

  it('ten thousand random hands: every reading is one of the six poses, with numbers where numbers belong', () => {
    const rng = mulberry32(20261130);
    const poses = [...Object.values(POSES), ...Object.values(METRIC_POSES)];
    const pick = (): HandPose => poses[Math.floor(rng() * poses.length)]!;
    let previous: HandReading | null = null;
    const seen = new Set<HandPoseV2>();
    for (let i = 0; i < 10_000; i++) {
      const hand = metricHand(blendPose(pick(), pick(), rng()), {
        yaw: (rng() * 2 - 1) * 180, pitch: (rng() * 2 - 1) * 90, roll: (rng() * 2 - 1) * 180,
        at: [(rng() * 2 - 1) * 0.6, (rng() * 2 - 1) * 0.4, (rng() * 2 - 1) * 0.4],
        depthValid: rng() < 0.5, pictureOff: rng() < 0.1, tipConf: rng() < 0.3 ? rng() : undefined, noiseM: rng() < 0.5 ? 0.004 : 0, rng
      });
      const reading = readHand(hand, rng() < 0.7 ? previous : null);
      expect(HAND_POSES_V2).toContain(reading.pose);
      expect(reading.confidence >= 0 && reading.confidence <= 1).toBe(true);
      expect(Number.isFinite(reading.aperture2) && Number.isFinite(reading.together)).toBe(true);
      for (const curl of Object.values(reading.curl)) expect(curl >= 0 && curl <= 1).toBe(true);
      expect(reading.pointing === null || reading.pose === 'point2').toBe(true);
      if (reading.pointing) expect(Math.hypot(...reading.pointing)).toBeCloseTo(1, 6);
      seen.add(reading.pose);
      previous = reading;
    }
    expect([...seen].sort()).toEqual([...HAND_POSES_V2].sort());
  });

  it('classifyFeatures refuses features with no aperture', () => {
    const features = handFeatures(metricHand(OPEN))!;
    expect(classifyFeatures({ ...features, aperture2: Number.NaN }, null)).toEqual({ pose: 'other', confidence: 0 });
  });
});

// ── William's own hand ───────────────────────────────────────────────────────────────────────────

/** William's own recording: test/fixtures/gesture/, ignored by git. Present only on the machine it was made on. */
const FIXTURES = join(process.cwd(), 'test', 'fixtures', 'gesture');
const TEN_PINCHES = 'recording-a-ten-pinches.jsonl.gz';
const PEACE_AND_FIST = 'recording-a-peace-and-fist.jsonl.gz';
const onThisMachine = (name: string): boolean => existsSync(join(FIXTURES, name));
/**
 * The daemon's lines of one excerpt, as text, exactly as they were sent; NOTHING when the excerpt is
 * not on this machine. (A skipped `describe` still has its body run, to collect its tests: it must
 * not open a file that is not there.)
 */
const linesOf = (name: string): string[] =>
  onThisMachine(name) ? gunzipSync(readFileSync(join(FIXTURES, name))).toString('utf8').split('\n').filter((line) => line.trim()) : [];
/** What a skipped test on his recording is called, so the run says why it did not run. */
const SKIPPED_HERE = "SKIPPED: test/fixtures/gesture/ is not on this machine (William's own hand: ignored by git, never committed); the generic hand session covers it";
const real = (name: string, title: string): string => (onThisMachine(name) ? title : `${title} [${SKIPPED_HERE}]`);
// Said once in the run's output as well, whatever the reporter does with the names of skipped tests.
if (!onThisMachine(TEN_PINCHES) || !onThisMachine(PEACE_AND_FIST)) console.info(`[hand-vocab] ${SKIPPED_HERE}.`);

/** This desk (docs/13), for the pointer's clamp. */
const DESK: VirtualDesktop = {
  x: -2640, y: 0, width: 4560, height: 1433,
  displays: [{ x: -1920, y: 82, width: 1920, height: 1080, primary: false }, { x: -2640, y: 153, width: 720, height: 1280, primary: false }, { x: 0, y: 0, width: 1920, height: 1080, primary: true }]
};

interface Replayed {
  frames: number;
  refused: number;
  droppedHands: number;
  leftDowns: number;
  leftUps: number;
  rightDowns: number;
  releases: string[];
  moves: number;
  engaged: number;
  silent: number;
  events: string[];
  held: HeldState;
  /** A down while down or an up while up, in the command stream. */
  faults: number;
}

/** One excerpt through the sanitiser and the machine, as main would run it, with a pretend injector. */
function replay(lines: string[], config: OsControlConfig, sanitise: (text: string) => { frame: HandFrame | null; droppedHands: number } = modern): Replayed {
  const machine = createOsControl(config);
  const facts: OsFacts = { enabled: true, paused: false, emergencyStop: false, confirmRects: [], calibration: null };
  const held: HeldState = { left: false, right: false, ctrl: false };
  let cursor = { x: 960, y: 540 };
  const result: Replayed = { frames: 0, refused: 0, droppedHands: 0, leftDowns: 0, leftUps: 0, rightDowns: 0, releases: [], moves: 0, engaged: 0, silent: 0, events: [], held, faults: 0 };
  let t0: number | null = null;
  let at = 1_000_000;
  let started = false;
  for (const text of lines) {
    const { frame, droppedHands } = sanitise(text);
    result.droppedHands += droppedHands;
    if (frame) {
      t0 ??= frame.t_emit_ns;
      at = 1_000_000 + (frame.t_emit_ns - t0) / 1e6;
      result.frames += 1;
    } else {
      at += 1000 / 60;
      result.refused += 1;
    }
    const report: InjectReport = { held: { ...held }, cursor: { ...cursor }, physicalAt: null, blocked: false, console: false, desktop: DESK, sent: 0, failed: 0 };
    const out = machine.step({ atMs: at, frame, report, facts, ...(frame ? {} : { alive: true }), ...(started ? {} : { resume: true }) });
    if (out.indicator.state !== 'paused') started = true;
    for (const command of out.commands as OsCommand[]) {
      if (command.op === 'move') { cursor = { x: command.x, y: command.y }; result.moves += 1; }
      else if (command.op === 'button') {
        if (held[command.button] === command.down) result.faults += 1;
        held[command.button] = command.down;
        if (command.button === 'left') { if (command.down) result.leftDowns += 1; else result.leftUps += 1; }
        else if (command.down) result.rightDowns += 1;
      } else if (command.op === 'ctrl') held.ctrl = command.down;
      else if (command.op === 'release') { result.releases.push(command.reason); held.left = false; held.right = false; held.ctrl = false; }
    }
    if (out.phase !== 'present' && out.phase !== 'asleep') result.engaged += 1;
    if (out.indicator.reason === 'daemon-silent') result.silent += 1;
    for (const event of out.events) result.events.push(event.type === 'misfireSuppressed' ? `refused ${event.gesture}: ${event.reason}` : event.type);
  }
  return result;
}

/** The sanitiser as it is. */
function modern(text: string): { frame: HandFrame | null; droppedHands: number } {
  const inspected = inspectDaemonMessage(text);
  return { frame: inspected.message && inspected.message.type === 'frame' ? inspected.message : null, droppedHands: inspected.droppedHands };
}

/** The sanitiser as it was until 2026-11-30: one dropped hand voided the whole frame. */
function asItWas(text: string): { frame: HandFrame | null; droppedHands: number } {
  const now = modern(text);
  return now.droppedHands > 0 ? { frame: null, droppedHands: 0 } : now;
}

/**
 * The machine as it trusted the daemon until 2026-11-30: no picture, so a hand under `minHandConf` is not
 * there and a fingertip under `minTipConf` is not believed. (And silence was a latched pause; that half
 * cannot be switched back on, and is measured in the next test instead.)
 */
const blind = (config: OsControlConfig): OsControlConfig => ({
  ...config,
  minHandConf2d: config.minHandConf,
  vocab: { ...config.vocab, minPictureSize: Number.POSITIVE_INFINITY }
});

// ── the generic hand session: a real session on a hand that is nobody's. Runs everywhere. ───────

/** One excerpt of the generic session: its lines as the daemon would have sent them, and the frames the sanitiser makes of them. */
const generic = (segment: GenericSegment): { lines: string[]; frames: HandFrame[] } => {
  const lines = genericLines(segment);
  return { lines, frames: lines.map((line) => modern(line).frame).filter((frame): frame is HandFrame => frame !== null) };
};
const rightOf = (frame: HandFrame): FrameHand | null => frame.hands.find((hand) => hand.side === 'right') ?? null;
/**
 * The picture this file's hands have is a RE-PROJECTION of the retargeted joints (the file holds no
 * image landmark), and those joints carry the lift's depth errors of that morning, so the palm looks
 * more tilted in it than it did in the real picture: its face-on share sits either side of the 0.5
 * floor through the pinches, where the real picture stayed above it. Where a test needs the hand SEEN
 * through a pinch, as it was, the floor is lowered to what this picture needs, and only there.
 */
const reprojected = (config: OsControlConfig): OsControlConfig => ({ ...config, vocab: { ...config.vocab, faceOnMin: 0.4 } });

describe('the generic hand session is what it says: a session that happened, on a hand that is nobody\'s', () => {
  const file = genericSessionFile();
  const text = readFileSync(GENERIC_SESSION_PATH, 'utf8');

  it('says what it holds and what it does not, and holds exactly that', () => {
    expect(file.what).toContain('RETARGETED onto a generic hand by gesture-daemon/tools/retarget_excerpt.py');
    expect(file.holds).toContain('NO real hand geometry, no image, no depth reading, no camera intrinsics, no image-plane landmark, no device serial, no wall-clock time');
    expect(file.segments.map((segment) => [segment.name, segment.frames, segment.hand_frames])).toEqual([['open-still', 137, 137], ['pinches', 196, 196], ['ghost', 48, 96]]);
    expect(Object.keys(file).sort()).toEqual(['frames', 'generic_hand_bones_mm', 'holds', 'segments', 'units', 'what']);
    expect(file.generic_hand_bones_mm).toHaveLength(20);
    // Every frame is a time, a presence and hands; every hand is these eight numbers-only fields and no other.
    for (const frames of Object.values(file.frames)) {
      for (const frame of frames) {
        expect(Object.keys(frame).sort()).toEqual(['hands', 'presence', 't_ms']);
        for (const hand of frame.hands) {
          expect(Object.keys(hand).sort()).toEqual(['c', 'conf', 'id', 'j', 'palm', 'side', 'size', 'v']);
          expect(hand.j).toHaveLength(63);
          expect(hand.j.every(Number.isInteger)).toBe(true);
        }
      }
    }
    // No picture, no camera, no device, no date: not as a field anywhere in it.
    for (const never of ['"image"', '"joints"', '"palm_normal"', '"fx"', '"fy"', '"intrinsics"', '"serial"', '"device"', '"t_capture_ns"', '"t_wall_ms"']) expect(text, never).not.toContain(never);
    // Times count from the start of the session, not from a clock on the wall.
    expect(Math.max(...Object.values(file.frames).flat().map((frame) => frame.t_ms))).toBeLessThan(120_000);
  });

  it('is tracked, and his own recordings are not: the two folders that hold a real hand are ignored by git', () => {
    const ignore = readFileSync(join(process.cwd(), '.gitignore'), 'utf8').split(/\r?\n/);
    expect(ignore).toContain('test/fixtures/gesture/');
    expect(ignore).toContain('gesture-daemon/tests/fixtures/real/');
    expect(ignore.some((line) => /tests\/data|generic-hand-session/.test(line))).toBe(false);
    expect(GENERIC_SESSION_PATH.replace(/\\/g, '/')).toMatch(/gesture-daemon\/tests\/data\/generic-hand-session\.json$/);
    // This suite never opens his recording unless it is there: `linesOf` answers nothing for a file that is absent.
    expect(linesOf('no-such-recording.jsonl.gz')).toEqual([]);
  });

  it('every stored frame becomes a message the real sanitiser takes whole, with a made-up camera\'s picture', () => {
    expect(NOMINAL_CAMERA).toEqual({ fx: 460, fy: 460, cx: 320, cy: 240, width: 640, height: 480 });
    for (const segment of ['open-still', 'pinches'] as const) {
      const { lines, frames } = generic(segment);
      expect(frames).toHaveLength(lines.length);
      for (const line of lines) expect(inspectDaemonMessage(line)).toMatchObject({ droppedHands: 0, clamped: 0, watchDropped: false });
      for (const frame of frames) {
        expect(frame).toMatchObject({ frame: 'camera', presence: true, watch: null });
        expect(frame.hands).toHaveLength(1);
        const hand = frame.hands[0]!;
        expect(handPicture(hand).inFrame).toBe(true);
        // In front of the lens, at an arm's length, palm toward it.
        expect(hand.palm[2]).toBeGreaterThan(0.3);
        expect(hand.palm[2]).toBeLessThan(0.9);
        expect(hand.palm_normal[2]).toBeLessThan(-0.5);
      }
    }
  });
});

describe('the generic hand session, an open hand held still', () => {
  const { lines, frames } = generic('open-still');

  it('is read as an OPEN hand in every frame, from the picture: the thumb and index tips are never both measured', () => {
    expect(frames).toHaveLength(137);
    let previous: HandReading | null = null;
    for (const frame of frames) {
      const hand = rightOf(frame)!;
      expect(hand.conf).toBeGreaterThan(0.9);
      expect(hand.depth_valid[4] && hand.depth_valid[8]).toBe(false);
      const features = handFeatures(hand)!;
      expect(features.picture.clear).toBe(true);
      expect(features.apertureIndexTier).toBe('picture');
      expect(features.apertureIndex).toBeGreaterThan(DEFAULT_OS_CONFIG.pinchOff);
      previous = readHand(hand, previous);
      expect(previous.pose).toBe('open');
    }
  });

  it('either vocabulary\'s machine takes it for the pointer within a tenth of a second, follows it, and presses nothing', () => {
    for (const config of [DEFAULT_OS_CONFIG, V1_OS_CONFIG]) {
      const now = replay(lines, config);
      expect(now.frames).toBe(137);
      expect(now.refused + now.droppedHands + now.silent + now.faults).toBe(0);
      expect(now.engaged).toBeGreaterThan(125);
      expect(now.moves).toBeGreaterThan(40);
      expect(now.leftDowns + now.leftUps + now.rightDowns).toBe(0);
      expect(now.events).toEqual([]);
      expect(now.releases).toEqual(['paused']);
      expect(now.held).toEqual({ left: false, right: false, ctrl: false });
    }
  });
});

describe('the generic hand session, two deliberate index pinches', () => {
  const { lines, frames } = generic('pinches');
  const hands = frames.map(rightOf).filter((hand): hand is FrameHand => hand !== null);

  it('is what the daemon sent that morning: the confidences broken, no fingertip depth measured', () => {
    expect(hands).toHaveLength(196);
    // Under the machine's 0.5 floor, every one; the fingertips under its 0.3, all but one; and none of them measured.
    expect(hands.filter((hand) => hand.conf < DEFAULT_OS_CONFIG.minHandConf)).toHaveLength(196);
    expect(hands.filter((hand) => Math.min(hand.joint_conf[4]!, hand.joint_conf[8]!) < DEFAULT_OS_CONFIG.minTipConf).length).toBeGreaterThan(190);
    expect(hands.filter((hand) => hand.depth_valid[4] && hand.depth_valid[8])).toHaveLength(0);
    // The re-projected picture is clear in under half of them (see `reprojected`); lowered to its own floor, in all but a few.
    const clear = hands.filter((hand) => handPicture(hand).clear).length;
    expect(clear / hands.length).toBeGreaterThan(0.35);
    expect(clear / hands.length).toBeLessThan(0.6);
    expect(hands.filter((hand) => handPicture(hand, reprojected(DEFAULT_OS_CONFIG).vocab).clear).length / hands.length).toBeGreaterThan(0.95);
  });

  for (const [what, vocab] of [['as the classifier is', DEFAULT_HAND_VOCAB], ['with the picture judged by its own floor', reprojected(DEFAULT_OS_CONFIG).vocab]] as const) {
    it(`TWO pinches are two believed closures (${what})`, () => {
      const { pinchOn, pinchOff } = DEFAULT_OS_CONFIG;
      let pinched = false;
      let closures = 0;
      let believed = 0;
      for (const hand of hands) {
        const features = handFeatures(hand, vocab)!;
        const vouched = features.apertureIndexTier !== 'model' || Math.min(hand.joint_conf[4]!, hand.joint_conf[8]!) >= DEFAULT_OS_CONFIG.minTipConf;
        if (!vouched) continue;
        believed += 1;
        // No fingertip depth was measured: nothing believed here rests on a measured depth.
        expect(features.apertureIndexTier).not.toBe('measured');
        if (!pinched && features.apertureIndex < pinchOn) { pinched = true; closures += 1; }
        else if (pinched && features.apertureIndex > pinchOff) pinched = false;
      }
      expect(closures).toBe(2);
      expect(believed).toBeGreaterThan(80);
    });
  }

  it('none of it is the NEW vocabulary: an index pinch is never a two-finger tap, never a fist, never a point', () => {
    let previous: HandReading | null = null;
    const seen = new Map<HandPoseV2, number>();
    for (const hand of hands) {
      previous = readHand(hand, previous);
      seen.set(previous.pose, (seen.get(previous.pose) ?? 0) + 1);
      // While index and thumb are together, the middle finger is far from both.
      const features = handFeatures(hand)!;
      if (features.apertureIndex < 0.1) expect(features.together).toBeGreaterThan(DEFAULT_HAND_VOCAB.togetherOff);
    }
    for (const never of ['pinch2', 'fist', 'point2'] as const) expect({ never, frames: seen.get(never) ?? 0 }).toEqual({ never, frames: 0 });
    expect((seen.get('open') ?? 0) / hands.length).toBeGreaterThan(0.5);
  });

  it('the machine of that morning saw no hand at all in it; the machine as it is sees the hand wherever its picture is clear', () => {
    const was = replay(lines, blind(V1_OS_CONFIG));
    expect(was.engaged).toBe(0);
    expect(was.moves).toBe(0);
    expect(was.leftDowns).toBe(0);
    const now = replay(lines, V1_OS_CONFIG);
    expect(now.engaged).toBeGreaterThan(80);
    expect(now.moves).toBeGreaterThan(40);
    expect(now.faults + now.silent + now.refused).toBe(0);
    expect(now.releases).toEqual(['paused']);
    expect(now.held).toEqual({ left: false, right: false, ctrl: false });
  });

  it("the OLD vocabulary's machine presses TWICE (it pressed nothing), and lets go twice", () => {
    const was = replay(lines, blind(reprojected(V1_OS_CONFIG)));
    expect(was.leftDowns).toBe(0);
    const now = replay(lines, reprojected(V1_OS_CONFIG));
    expect(now.leftDowns).toBe(2);
    expect(now.leftUps).toBe(2);
    expect(now.events.filter((event) => event === 'press')).toHaveLength(2);
    expect(now.faults).toBe(0);
    expect(now.rightDowns).toBe(0);
    expect(now.silent).toBe(0);
    expect(now.held).toEqual({ left: false, right: false, ctrl: false });
    // The only release is the one every new machine opens with: both buttons came up by the fingers opening.
    expect(now.releases).toEqual(['paused']);
    expect(now.engaged / now.frames).toBeGreaterThan(0.9);
  });

  it("the NEW vocabulary's machine follows the hand and presses nothing: those pinches are not its gesture", () => {
    for (const config of [DEFAULT_OS_CONFIG, reprojected(DEFAULT_OS_CONFIG)]) {
      const now = replay(lines, config);
      expect(now.leftDowns + now.leftUps + now.rightDowns).toBe(0);
      expect(now.events).toEqual([]);
      expect(now.moves).toBeGreaterThan(40);
      expect(now.releases).toEqual(['paused']);
      expect(now.held).toEqual({ left: false, right: false, ctrl: false });
    }
    expect(replay(lines, reprojected(DEFAULT_OS_CONFIG)).engaged / lines.length).toBeGreaterThan(0.9);
  });
});

describe('the generic hand session, the false second hand a sixth the size of a hand', () => {
  const lines = genericLines('ghost');

  it('the sanitiser drops the impossible hand and keeps every frame, with its presence and the real hand', () => {
    const inspected = lines.map((line) => inspectDaemonMessage(line));
    expect(inspected).toHaveLength(48);
    expect(inspected.every((one) => one.message !== null && one.message.type === 'frame')).toBe(true);
    // Every frame was SENT with two hands. The false one starts at a fifth of a hand and grows: for
    // thirty-seven frames it is under the size no hand has, and those are the ones dropped, and no others.
    const sent = lines.map((line) => (JSON.parse(line) as { hands: { id: number; size_m: number }[] }).hands);
    expect(sent.every((hands) => hands.length === 2)).toBe(true);
    expect(sent.flat().filter((hand) => hand.size_m < 0.05)).toHaveLength(37);
    expect(inspected.reduce((sum, one) => sum + one.droppedHands, 0)).toBe(37);
    inspected.forEach((one, i) => {
      const frame = one.message as HandFrame;
      expect(frame.presence).toBe(true);
      // The real hand (id 4) is in every frame, whatever became of the other.
      expect(frame.hands.filter((hand) => hand.id === 4 && hand.side === 'right' && hand.size_m > 0.15)).toHaveLength(1);
      expect(one.droppedHands).toBe(sent[i]!.filter((hand) => hand.size_m < 0.05).length);
      expect(frame.hands).toHaveLength(2 - one.droppedHands);
    });
  });

  it('with the old sanitiser that hand cost 37 frames here, over half a second of "silence"; now it costs none', () => {
    const was = replay(lines, DEFAULT_OS_CONFIG, asItWas);
    expect(was.refused).toBe(37);
    expect(was.silent).toBe(0);
    const now = replay(lines, DEFAULT_OS_CONFIG);
    expect(now.refused).toBe(0);
    expect(now.droppedHands).toBe(37);
    expect(now.silent).toBe(0);
    expect(now.engaged).toBeGreaterThan(was.engaged);
  });

  it('neither vocabulary presses anything through it, and nothing is left held', () => {
    for (const config of [DEFAULT_OS_CONFIG, V1_OS_CONFIG, reprojected(DEFAULT_OS_CONFIG), reprojected(V1_OS_CONFIG)]) {
      const now = replay(lines, config);
      expect(now.leftDowns + now.leftUps + now.rightDowns).toBe(0);
      expect(now.faults).toBe(0);
      expect(now.releases).toEqual(['paused']);
      expect(now.held).toEqual({ left: false, right: false, ctrl: false });
    }
  });
});

// ── William's own hand: only on the machine the recording was made on ────────────────────────────

describe.skipIf(!onThisMachine(TEN_PINCHES))(real(TEN_PINCHES, "recording A, ten deliberate index pinches on William's own hand (2026-11-30)"), () => {
  const lines = linesOf(TEN_PINCHES);
  const frames = lines.map((line) => modern(line).frame!);
  /** His pointing hand: the right one, when it is in the frame. */
  const right = (frame: HandFrame): FrameHand | null => frame.hands.find((hand) => hand.side === 'right') ?? null;

  it('is what the daemon sent that morning: every line a frame, the confidences broken, the picture fine', () => {
    expect(lines).toHaveLength(1133);
    expect(frames.every((frame) => frame !== null && frame.frame === 'camera')).toBe(true);
    const hands = frames.map(right).filter((hand): hand is FrameHand => hand !== null);
    expect(hands.length).toBeGreaterThan(1000);
    // Under the machine's 0.5 floor, all but a handful; and the fingertips under its 0.3, nearly always.
    expect(hands.filter((hand) => hand.conf < DEFAULT_OS_CONFIG.minHandConf).length / hands.length).toBeGreaterThan(0.99);
    const tips = hands.filter((hand) => Math.min(hand.joint_conf[4]!, hand.joint_conf[8]!) < DEFAULT_OS_CONFIG.minTipConf).length;
    expect(tips / hands.length).toBeGreaterThan(0.8);
    // The fingertips' depth was measured in a minority of frames: unmeasured depth is the ordinary case.
    const measured = hands.filter((hand) => hand.depth_valid[4] && hand.depth_valid[8]).length;
    expect(measured / hands.length).toBeLessThan(0.1);
    // And the picture: clear in most of them.
    const clear = hands.filter((hand) => handPicture(hand).clear).length;
    expect(clear / hands.length).toBeGreaterThan(0.9);
  });

  it('TEN pinches are ten believed closures, read from the picture', () => {
    const { pinchOn, pinchOff } = DEFAULT_OS_CONFIG;
    let pinched = false;
    let closures = 0;
    let believed = 0;
    let read = 0;
    const closed: number[] = [];
    const opened: number[] = [];
    for (const frame of frames) {
      const hand = right(frame);
      const features = hand ? handFeatures(hand) : null;
      if (!features || !hand) continue;
      read += 1;
      const vouched = features.apertureIndexTier !== 'model' || Math.min(hand.joint_conf[4]!, hand.joint_conf[8]!) >= DEFAULT_OS_CONFIG.minTipConf;
      if (vouched) believed += 1;
      else continue;
      if (!pinched && features.apertureIndex < pinchOn) { pinched = true; closures += 1; }
      else if (pinched && features.apertureIndex > pinchOff) pinched = false;
      (pinched ? closed : opened).push(features.apertureIndex);
    }
    expect(closures).toBe(10);
    expect(believed / read).toBeGreaterThan(0.9);
    // The separation, measured: touching against apart, with nothing in between for long.
    closed.sort((a, b) => a - b);
    opened.sort((a, b) => a - b);
    expect(closed[Math.floor(closed.length * 0.95)]!).toBeLessThan(0.12);
    expect(opened[Math.floor(opened.length * 0.05)]!).toBeGreaterThan(0.35);
  });

  it('none of it is the NEW vocabulary: an index pinch is never a two-finger tap, and never a fist', () => {
    let previous: HandReading | null = null;
    const seen = new Map<HandPoseV2, number>();
    for (const frame of frames) {
      const hand = right(frame);
      if (!hand) { previous = null; continue; }
      previous = readHand(hand, previous);
      seen.set(previous.pose, (seen.get(previous.pose) ?? 0) + 1);
      // While index and thumb are together, the middle finger is far from both.
      const features = handFeatures(hand)!;
      if (features.apertureIndex < 0.1) expect(features.together).toBeGreaterThan(DEFAULT_HAND_VOCAB.togetherOff);
    }
    expect(seen.get('pinch2') ?? 0).toBe(0);
    expect(seen.get('fist') ?? 0).toBe(0);
    expect(seen.get('point2') ?? 0).toBe(0);
    // Mostly an open hand, as it was.
    expect((seen.get('open') ?? 0) / frames.length).toBeGreaterThan(0.5);
  });

  it("the OLD vocabulary's machine now presses TEN times (it pressed none), and lets go ten times", () => {
    const was = replay(lines, blind(V1_OS_CONFIG));
    expect(was.leftDowns).toBe(0);
    expect(was.moves).toBe(0);
    expect(was.engaged / was.frames).toBeLessThan(0.02);

    const now = replay(lines, V1_OS_CONFIG);
    expect(now.leftDowns).toBe(10);
    expect(now.leftUps).toBe(10);
    expect(now.faults).toBe(0);
    expect(now.held).toEqual({ left: false, right: false, ctrl: false });
    expect(now.rightDowns).toBe(0);
    expect(now.silent).toBe(0);
    // The only release is the one every new machine opens with.
    expect(now.releases).toEqual(['paused']);
    expect(now.engaged / now.frames).toBeGreaterThan(0.7);
    expect(now.events.filter((event) => event === 'press')).toHaveLength(10);
  });

  it("the NEW vocabulary's machine follows the hand and presses nothing: those pinches are not its gesture", () => {
    const now = replay(lines, DEFAULT_OS_CONFIG);
    expect(now.leftDowns + now.leftUps + now.rightDowns).toBe(0);
    expect(now.events).toEqual([]);
    expect(now.engaged / now.frames).toBeGreaterThan(0.7);
    expect(now.moves).toBeGreaterThan(300);
    expect(now.releases).toEqual(['paused']);
    expect(now.held).toEqual({ left: false, right: false, ctrl: false });
  });
});

describe.skipIf(!onThisMachine(PEACE_AND_FIST))(real(PEACE_AND_FIST, 'recording A, two peace signs, a fist in passing, and the hand whose impossible size voided its frames'), () => {
  const lines = linesOf(PEACE_AND_FIST);

  it('the sanitiser drops the impossible hand and keeps every frame, with its presence', () => {
    const inspected = lines.map((line) => inspectDaemonMessage(line));
    expect(inspected.every((one) => one.message !== null && one.message.type === 'frame')).toBe(true);
    const dropped = inspected.reduce((sum, one) => sum + one.droppedHands, 0);
    // 83 of the recording's 111 fall inside this excerpt.
    expect(dropped).toBe(83);
    // Every one of those frames still carries the other hand, and says a hand is there.
    for (const one of inspected.filter((entry) => entry.droppedHands > 0)) {
      const frame = one.message as HandFrame;
      expect(frame.presence).toBe(true);
      expect(frame.hands).toHaveLength(1);
      expect(frame.hands[0]!.side).toBe('right');
    }
  });

  it('with the old sanitiser that hand cost 83 frames here, well over a second of "silence"; now it costs nothing', () => {
    const was = replay(lines, DEFAULT_OS_CONFIG, asItWas);
    expect(was.refused).toBe(83);
    // Even so the machine no longer reads refused frames as silence (they arrived), so it lets go of nothing
    // for "silence" and needs no one to resume it.
    expect(was.silent).toBe(0);
    const now = replay(lines, DEFAULT_OS_CONFIG);
    expect(now.refused).toBe(0);
    expect(now.droppedHands).toBe(83);
    expect(now.silent).toBe(0);
    expect(now.engaged).toBeGreaterThan(was.engaged);
  });

  it('a peace sign is not the two-finger tap and not a fist; its folded fingers read as folded, from the joints', () => {
    const t0 = (modern(lines[0]!).frame as HandFrame).t_emit_ns;
    let previous: HandReading | null = null;
    const poses = new Map<HandPoseV2, number>();
    const ring: number[] = [];
    for (const line of lines) {
      const frame = modern(line).frame!;
      const t = 49.61 + (frame.t_emit_ns - t0) / 1e9;
      const hand = frame.hands.find((one) => one.side === 'right');
      if (!hand) { previous = null; continue; }
      previous = readHand(hand, previous);
      // The first peace sign, fully formed: 50.6 s to 53.2 s of the recording.
      if (t >= 50.6 && t <= 53.2) {
        poses.set(previous.pose, (poses.get(previous.pose) ?? 0) + 1);
        ring.push(previous.curl.ring);
        expect(previous.together).toBeGreaterThan(DEFAULT_HAND_VOCAB.togetherOn);
      }
    }
    for (const never of ['pinch2', 'fist', 'point2', 'open'] as const) expect({ never, frames: poses.get(never) ?? 0 }).toEqual({ never, frames: 0 });
    ring.sort((a, b) => a - b);
    expect(ring[Math.floor(ring.length * 0.05)]!).toBeGreaterThan(0.4);
  });

  it('the fist in passing is read as a fist, for about a third of a second, and is not a tap on the way in or out', () => {
    const t0 = (modern(lines[0]!).frame as HandFrame).t_emit_ns;
    let previous: HandReading | null = null;
    let fist = 0;
    let tap = 0;
    for (const line of lines) {
      const frame = modern(line).frame!;
      const t = 49.61 + (frame.t_emit_ns - t0) / 1e9;
      const hand = frame.hands.find((one) => one.side === 'right');
      if (!hand) { previous = null; continue; }
      previous = readHand(hand, previous);
      if (t >= 58.8 && t <= 59.9) {
        if (previous.pose === 'fist') fist += 1;
        if (previous.pose === 'pinch2') tap += 1;
      }
    }
    expect(fist).toBeGreaterThanOrEqual(15);
    expect(fist).toBeLessThanOrEqual(30);
    expect(tap).toBeLessThanOrEqual(3);
  });

  it("the new vocabulary's machine presses nothing through all of it: a fist held 355 ms is under the dwell, and peace signs are nothing", () => {
    const now = replay(lines, DEFAULT_OS_CONFIG);
    expect(now.leftDowns + now.leftUps + now.rightDowns).toBe(0);
    expect(now.faults).toBe(0);
    expect(now.held).toEqual({ left: false, right: false, ctrl: false });
  });
});
