"""
Perception: one Capture in, the hands in it out, in metres (docs/13-GESTURE.md).

    depth --segment--> presence, blobs --crop--> landmark model --lift--> HandObs (camera frame)

The order matters. Depth is looked at FIRST: it says whether anything hand-sized is in the
interaction volume (`presence`, which needs no model), and it draws the rectangle the model is
allowed to see. When the volume is empty the model is not run at all, so it is never shown the room
or a face, and an empty desk costs a fraction of a millisecond. Then the model finds 21 image points
per hand inside the crop, and lift.py turns them into metres with the same frame's depth.

`presence` true with `hands` empty therefore means one of two things: depth saw a hand and the model
did not (a dropped model frame), or the model reported something that could not be described as a
hand and it was left out (`HandLifter.omitted`). Either way the engine coasts.

WHAT IS SAID ABOUT A HAND, AND BY WHOM (rewritten 2026-11-30 against two recordings of a real hand)

  - `HandObs.conf` is the landmark model's own score for the hand. NOTHING here lowers it. It used
    to be halved whenever the lift was "not good"; in a 90 s session of deliberate gestures that
    put 81 % of hand-frames under the control machine's 0.5 floor, every one of them a frame whose
    model score was 0.95 to 1.00.
  - `joint_conf` is lift.py's, per joint (see "What a confidence means" there). The one thing
    added here is SIZE_SETTLING_FACTOR while the hand's size has not settled.
  - `size_m` is a ruler, kept by `HandSize`: a slow median, held inside a human range, never one
    frame's own arithmetic. It used to be the median of the last 60 frames that passed the bone
    check: when the check began to fail it stopped moving (one value for 1,328 frames), and a
    31-pixel false detection that had no reference to fail against set it to 39 mm.
  - The bone reference is `BoneReference`: a running median, per bone, of frames in which the hand
    is open, facing the lens and measured. It used to be the first 90 frames, whatever they held.
  - A detection that cannot be described as a hand is OMITTED, not sent with numbers that are not
    a hand's: see `HandLifter.undescribable`. On 2026-11-30 one such "hand" in a frame had SkynetOS
    refuse 111 whole frames, the real hand beside it included (its sanitiser has since been changed
    to drop only the hand; the daemon still does not send what it knows is not one).

Everything a pixel means comes from `capture.intrinsics`; no resolution is assumed anywhere.

Timing: `infer_ms` is the landmark model alone. `lift_ms` is everything else perception does
(segmentation, the crop, lifting, the palm plane). `Perception.timings` has the split.

No image is written or sent by anything in this package. A Capture is read and let go. The one
thing that can be put on disk from here is the lift's own INPUT as numbers (`Perception.recorder`,
off unless asked for): 21 image points and the 5 x 5 depth readings under each. See liftrec.py.
"""
from __future__ import annotations

import os
import time
from collections import Counter, deque

import numpy as np

from ..types import N_JOINTS, Capture, HandObs, Intrinsics, PerceptionResult
from ..wire_bounds import REACH_MAX_M, SIZE_MAX_M, SIZE_MIN_M
from . import lift as lift_mod
from .landmarks import HandDetection, LandmarkModel, create_model
from .planes import palm_plane_normal
from .segment import CropTracker, Segmenter, Volume, crop_for

# ── the hand's size ──────────────────────────────────────────────────────────────────────────────

#: `size_m` is the median of this many recent REFERENCE-POSE frames, per side: 5 s of open hand at
#: 60 fps. A ruler should not shake, and should not be one frame's arithmetic.
SIZE_WINDOW_FRAMES = 300
#: ...and it has SETTLED once this many such frames have been seen: half a second of open hand.
SIZE_SETTLE_FRAMES = 30
#: Before that the figure is PROVISIONAL: the assumed adult hand (lift.DEFAULT_HAND_SIZE_M), pulled
#: toward the median of the frames seen so far with a weight of n / (n + this). Out of the reference
#: pose a frame's own size is weak evidence, and it runs long: measured 2026-11-30 on one hand whose
#: open reading is 194 mm, the median of such frames was 185 to 246 mm depending on what the hand
#: was doing. So they are believed about as much as the assumption is, never more than two to one.
SIZE_PRIOR_FRAMES = 300
#: A frame's own size (wrist to middle fingertip along the lifted bones) is admitted as a sample of
#: the hand's size only inside the range the daemon will ever emit (wire_bounds SIZE_MIN_M..SIZE_MAX_M).
#: Outside it the frame is a foreshortened or stretched lift, not a measurement of the hand.
#:
#: A detection whose own size is outside THIS range is not a hand at the depth it was found at,
#: and is omitted. Measured 2026-11-30: a real hand read 132 to 267 mm in any pose (194 open);
#: a false detection 31 px long on the real hand read 33 to 39 mm; things 2.5 m away read 376 to 552.
RAW_SIZE_MIN_M = 0.5 * SIZE_MIN_M         # 0.07
RAW_SIZE_MAX_M = 1.5 * SIZE_MAX_M         # 0.36
#: While a hand's size has not settled, every joint's confidence is multiplied by this: the one
#: place "the ruler is still provisional" can be said, since `size_m` itself is a bare number.
#: A factor and not a cap, so that measured (0.9), model depth (0.54) and the classes under the
#: control machine's 0.3 keep their order and stay on their own side of it. It is mild on purpose:
#: the joints' positions are as good as lift.py says, a provisional ruler is still inside a human
#: range, and a pinch (aperture 0.05 closed, 0.55 open) does not turn on ten per cent of scale.
SIZE_SETTLING_FACTOR = 0.9

# ── the bone reference ───────────────────────────────────────────────────────────────────────────

#: With no calibrated bone lengths the reference is LEARNED, and keeps being learned: per bone, the
#: median of the most recent REF_WINDOW_SAMPLES samples. A bone gives a sample only in a frame that
#: passes `lift.reference_pose_ok` (open hand, near frontal, most depth measured) and only when
#: BOTH of its ends had measured depth. 10 s of open hand at 60 fps.
LEARN_BONES_WITHOUT_CALIBRATION = True
REF_WINDOW_SAMPLES = 600
#: A bone is judged once it has this many samples: 1.5 s of open hand. Until then it is not checked.
REF_MIN_SAMPLES = 90
#: The medians are recomputed after this many new samples, not on every frame.
REF_REFRESH_SAMPLES = 15

_SIDES = ('left', 'right')
_N_BONES = len(lift_mod.BONES)


class HandSize:
    """
    One hand's size, as a ruler: a slow median that is always inside SIZE_MIN_M..SIZE_MAX_M.

    Three sources, best first:
      calibrated   a calibration measured it. Settled from the first frame.
      reference    the median of the last SIZE_WINDOW_FRAMES frames in which the hand was open,
                   facing the lens and measured. Settled once SIZE_SETTLE_FRAMES of them exist. It
                   goes on moving with every such frame, and holds between them: a fist is not a
                   new measurement of how long the hand is.
      provisional  before that: the assumed adult hand, pulled toward the median of whatever
                   anchored frames have had a hand-sized size (either hand's: `HandLifter.size_for`
                   pools them; `provisional_size` says how far). `settled` is False and the caller
                   says so in `joint_conf`.
    """

    def __init__(self, calibrated: float | None = None) -> None:
        self.calibrated: float | None = None
        self._reference: deque[float] = deque(maxlen=SIZE_WINDOW_FRAMES)
        #: Every anchored, hand-sized frame's own size, whatever the pose: the provisional estimate's samples.
        self.any_pose: deque[float] = deque(maxlen=SIZE_WINDOW_FRAMES)
        self._value: float | None = None
        self.set_calibrated(calibrated)

    def set_calibrated(self, size_m: float | None) -> None:
        """A calibration's measurement of this hand, or None to go back to what the frames say."""
        ok = isinstance(size_m, (int, float)) and np.isfinite(size_m) and size_m > 0
        self.calibrated = float(size_m) if ok else None

    def add(self, raw_size_m: float, *, reference_pose: bool) -> None:
        """One anchored frame's own size. Ignored unless it is finite and inside the emitted range."""
        if not np.isfinite(raw_size_m) or not SIZE_MIN_M <= raw_size_m <= SIZE_MAX_M:
            return
        self.any_pose.append(float(raw_size_m))
        if reference_pose:
            self._reference.append(float(raw_size_m))
        self._value = None

    @property
    def settled(self) -> bool:
        return self.calibrated is not None or len(self._reference) >= SIZE_SETTLE_FRAMES

    def value(self) -> float:
        if self.calibrated is not None:
            return float(min(SIZE_MAX_M, max(SIZE_MIN_M, self.calibrated)))
        if self._value is None:
            if len(self._reference) >= SIZE_SETTLE_FRAMES:
                self._value = float(np.median(self._reference))
            else:
                self._value = provisional_size(self.any_pose)
        return float(min(SIZE_MAX_M, max(SIZE_MIN_M, self._value)))


def provisional_size(samples) -> float:
    """
    A hand's size before an open hand has been seen: lift.DEFAULT_HAND_SIZE_M with no samples, and
    with n of them that assumption pulled toward their median by n / (n + SIZE_PRIOR_FRAMES).
    """
    n = len(samples)
    if n == 0:
        return float(lift_mod.DEFAULT_HAND_SIZE_M)
    weight = n / (n + SIZE_PRIOR_FRAMES)
    return float(lift_mod.DEFAULT_HAND_SIZE_M + weight * (float(np.median(samples)) - lift_mod.DEFAULT_HAND_SIZE_M))


class BoneReference:
    """
    The 20 reference bone lengths of one hand, learned and kept learning.

    Each bone has its own ring of samples and is armed on its own: a fingertip whose depth is never
    measured never gets a reference, and is never judged against a guess. `lengths()` is (20,)
    metres with NaN for a bone that is not armed yet, or None when none is.
    """

    def __init__(self, window: int | None = None, min_samples: int | None = None) -> None:
        self.window = int(REF_WINDOW_SAMPLES if window is None else window)
        self.min_samples = int(REF_MIN_SAMPLES if min_samples is None else min_samples)
        self._ring = np.full((self.window, _N_BONES), np.nan, dtype=np.float64)
        self._count = np.zeros(_N_BONES, dtype=np.int64)
        self._lengths = np.full(_N_BONES, np.nan, dtype=np.float64)
        self._stale = 0
        self.frames = 0

    def add(self, bones_m: np.ndarray, depth_valid: np.ndarray) -> None:
        """One reference-pose frame: each bone whose two ends were both measured gives a sample."""
        valid = np.asarray(depth_valid, dtype=bool).reshape(N_JOINTS)
        both = valid[lift_mod._BONE_PARENT] & valid[lift_mod._BONE_CHILD]
        lengths = np.asarray(bones_m, dtype=np.float64).reshape(_N_BONES)
        both &= np.isfinite(lengths) & (lengths > 0)
        if not both.any():
            return
        idx = np.flatnonzero(both)
        self._ring[self._count[idx] % self.window, idx] = lengths[idx]
        arming = bool(((self._count[idx] + 1) == self.min_samples).any())
        self._count[idx] += 1
        self.frames += 1
        self._stale += 1
        if arming or self._stale >= REF_REFRESH_SAMPLES:
            self._refresh()

    def _refresh(self) -> None:
        self._stale = 0
        for b in np.flatnonzero(self._count >= self.min_samples):
            self._lengths[b] = float(np.median(self._ring[:min(int(self._count[b]), self.window), b]))

    @property
    def armed(self) -> int:
        return int(np.isfinite(self._lengths).sum())

    def lengths(self) -> np.ndarray | None:
        return self._lengths.copy() if np.isfinite(self._lengths).any() else None


class HandLifter:
    """
    Everything between a landmark model's answer and a HandObs: the lift, the two things learned
    about a hand over time (its bone lengths, its size), and the refusal of what is not a hand.

    It holds no model and reads no camera, so the same object lifts a live detection (`lift`, with
    the frame's depth image) and a recorded one (`lift`, with the recorded 5 x 5 windows):
    `tools/relift.py` re-runs a session through it offline.
    """

    def __init__(self, calibration: dict | None = None) -> None:
        #: Detections left out because they could not be described as a hand, since the start, and why.
        self.omitted = 0
        self.omitted_why: Counter = Counter()
        # What is learned about a hand is kept across a calibration push: it is about the hand, not the desk.
        self._learned: dict[str, BoneReference] = {}
        self._sizes: dict[str, HandSize] = {}
        self.set_calibration(calibration)

    def set_calibration(self, calibration: dict | None) -> None:
        """Take a DaemonCalibration (packages/shared/hand-frame.ts), or None to forget one."""
        sizes = (calibration or {}).get('hand_size_m') or {}
        self._hand_size = {s: _positive(sizes.get(s)) for s in _SIDES}
        bones = (calibration or {}).get('bone_lengths_m') or {}
        self._ref_bones = {s: _bones(bones.get(s)) for s in _SIDES}
        for side, state in self._sizes.items():
            state.set_calibrated(self._calibrated_size(side))

    # ── what a calibration measured ────────────────────────────────────────────────────────────
    def _calibrated_size(self, side: str) -> float | None:
        if side in _SIDES and self._hand_size[side]:
            return self._hand_size[side]
        known = [v for v in self._hand_size.values() if v]
        return float(np.mean(known)) if known else None      # hands are near enough mirror images

    def _calibrated_bones(self, side: str) -> np.ndarray | None:
        if side in _SIDES and self._ref_bones[side] is not None:
            return self._ref_bones[side]
        for other in _SIDES:
            if self._ref_bones[other] is not None:
                return self._ref_bones[other]
        return None

    # ── what has been learned ──────────────────────────────────────────────────────────────────
    def bones_for(self, side: str) -> np.ndarray | None:
        """The reference for this hand: calibrated when a calibration has it, else the running estimate."""
        calibrated = self._calibrated_bones(side)
        if calibrated is not None:
            return calibrated
        own = self._learned.get(side)
        lengths = own.lengths() if own is not None else None
        if lengths is not None and np.isfinite(lengths).all():
            return lengths
        # The other hand is this one's mirror image: its bones stand in where this hand has none yet.
        for other, ref in self._learned.items():
            if other == side:
                continue
            theirs = ref.lengths()
            if theirs is not None:
                lengths = theirs if lengths is None else np.where(np.isfinite(lengths), lengths, theirs)
        return lengths

    def learned(self) -> dict:
        """What has been learned about each hand so far, as plain numbers: for the tools and the tests."""
        out = {}
        for side in _SIDES:
            ref = self._learned.get(side)
            lengths = ref.lengths() if ref is not None else None
            size, settled = self.size_for(side)
            out[side] = {
                'bones_armed': 0 if ref is None else ref.armed, 'reference_frames': 0 if ref is None else ref.frames,
                'bones_mm': None if lengths is None else [round(float(v) * 1e3, 1) if np.isfinite(v) else None for v in lengths],
                'size_mm': round(size * 1e3, 1), 'size_settled': settled,
            }
        return out

    def size_for(self, side: str) -> tuple[float, bool]:
        """
        (size_m, settled) for this hand. A hand whose own size has not settled takes the other
        hand's when that has (they are mirror images); when neither has, the provisional figure
        (`provisional_size`) is made from every hand-sized frame of either hand, which is steadier
        than one hand's few.
        """
        own = self._sizes.setdefault(side, HandSize(self._calibrated_size(side)))
        if own.settled:
            return own.value(), True
        for other, state in self._sizes.items():
            if other != side and state.settled:
                return state.value(), True
        pooled = [v for state in self._sizes.values() for v in state.any_pose]
        return float(min(SIZE_MAX_M, max(SIZE_MIN_M, provisional_size(pooled)))), False

    # ── one hand ───────────────────────────────────────────────────────────────────────────────
    @staticmethod
    def undescribable(lifted: lift_mod.LiftResult) -> str | None:
        """
        Why this lift is not a hand that can be described, or None when it is one.

          not-finite      a NaN or an infinity in the joints or the palm
          out-of-reach    the palm is behind the lens, or farther than REACH_MAX_M from it
          not-hand-sized  the palm's depth was measured, and at that depth the thing is under
                          RAW_SIZE_MIN_M or over RAW_SIZE_MAX_M from wrist to middle fingertip
        """
        if not (np.isfinite(lifted.joints).all() and np.isfinite(lifted.palm).all() and np.isfinite(lifted.size_m)):
            return 'not-finite'
        if not 0.0 < lifted.palm_depth_m <= REACH_MAX_M or float(np.abs(lifted.joints).max()) > REACH_MAX_M:
            return 'out-of-reach'
        if lifted.anchor_ok and not RAW_SIZE_MIN_M <= lifted.size_m <= RAW_SIZE_MAX_M:
            return 'not-hand-sized'
        return None

    def lift(self, image: np.ndarray, rel_depth: np.ndarray | None, side: str, score: float,
             depth: np.ndarray | None, intrinsics: Intrinsics, width: int, height: int, *,
             windows_mm: np.ndarray | None = None) -> tuple[HandObs | None, lift_mod.LiftResult]:
        """
        One detection to one HandObs, or None when it is not describable as a hand (counted).

        `image` is (21, 2) normalised over the frame and `rel_depth` (21,) in image widths, as a
        landmark model gives them. `depth` is the frame's aligned depth, or `windows_mm` the
        windows an earlier lift of this detection sampled. The LiftResult comes back either way.
        """
        px = np.asarray(image, dtype=np.float64) * (width, height)
        rel_px = None if rel_depth is None else np.asarray(rel_depth, dtype=np.float64) * width
        lifted = lift_mod.lift_hand(px, rel_px, depth, intrinsics, hand_size_m=self._calibrated_size(side),
                                    ref_bones_m=self.bones_for(side), windows_mm=windows_mm)
        return self._finish(lifted, image, side, score), lifted

    def rejudge(self, joints: np.ndarray, depth_valid: np.ndarray, palm: np.ndarray, image: np.ndarray, side: str,
                score: float, *, anchor_ok: bool = True, has_model_depth: bool = True
                ) -> tuple[HandObs | None, lift_mod.LiftResult]:
        """
        A hand that was lifted earlier, known only by what was sent (camera-frame joints, which
        were measured, the palm), put through everything here that FOLLOWS the lift: the bone
        check against the running reference, the confidences, the size, the refusal. The joints
        are not re-measured. See `lift.result_from_joints`.
        """
        lifted = lift_mod.result_from_joints(joints, depth_valid, palm, anchor_ok=anchor_ok,
                                             has_model_depth=has_model_depth, ref_bones_m=self.bones_for(side))
        return self._finish(lifted, image, side, score), lifted

    def _finish(self, lifted: lift_mod.LiftResult, image: np.ndarray, side: str, score: float) -> HandObs | None:
        """What is learned from one lift and said about it. None: it is not a hand that can be described (counted)."""
        why = self.undescribable(lifted)
        if why is not None:
            self.omitted += 1
            self.omitted_why[why] += 1
            return None

        normal = palm_plane_normal(lifted.joints, side)
        usable = lifted.anchor_ok and lifted.scale_ok
        reference_pose = usable and lift_mod.reference_pose_ok(lifted.joints, normal, lifted.depth_valid)
        if usable:
            self._sizes.setdefault(side, HandSize(self._calibrated_size(side))).add(lifted.size_m, reference_pose=reference_pose)
        if (reference_pose and LEARN_BONES_WITHOUT_CALIBRATION and self._calibrated_bones(side) is None
                and SIZE_MIN_M <= lifted.size_m <= SIZE_MAX_M):
            self._learned.setdefault(side, BoneReference()).add(lifted.bones_m, lifted.depth_valid)

        size, settled = self.size_for(side)
        joint_conf = lifted.joint_conf if settled else lifted.joint_conf * np.float32(SIZE_SETTLING_FACTOR)
        return HandObs(
            side=side,
            conf=float(score),                  # the model's own score. Nothing here lowers it.
            joints=lifted.joints,
            joint_conf=joint_conf.astype(np.float32),
            depth_valid=lifted.depth_valid,
            image=np.asarray(image, dtype=np.float32),
            palm=lifted.palm,
            palm_normal=normal,
            size_m=size,
        )


class Perception:
    """The landmark model and the depth maths, tied together. One instance per daemon, one thread."""

    def __init__(self, model: str = 'mediapipe', calibration: dict | None = None, *,
                 model_path: str | os.PathLike | None = None) -> None:
        """
        model        'mediapipe' (the baseline, CPU), 'litert' (the same network on the GPU, see
                     litert_hands.py), or an object with warm() and detect() (the synthetic source, tests).
        calibration  a DaemonCalibration (packages/shared/hand-frame.ts) or None; see set_calibration.
        model_path   the model's weights. Default: %LOCALAPPDATA%/SkynetOS/vision/hand_landmarker.task.
                     A missing file is said plainly when the model is first loaded (`warm`).
        """
        self.model_name = model if isinstance(model, str) else getattr(model, 'name', type(model).__name__)
        self._model: LandmarkModel = create_model(model, model_path)
        self._crop = CropTracker()
        self.lifter = HandLifter()
        #: A liftrec.LiftRecorder, or None. Off unless `run --record-lift` put one here.
        self.recorder = None
        #: Per-stage milliseconds of the last `process`, and counters since the start.
        self.timings: dict[str, float] = {'segment_ms': 0.0, 'infer_ms': 0.0, 'lift_ms': 0.0, 'total_ms': 0.0}
        self.frames = 0
        self.model_skipped = 0          # frames the model was not run because the volume was empty
        self.depth_rejected = 0         # frames whose depth image did not match the colour image's size
        self.record_errors = 0          # frames the lift-input recorder could not write (it never stops a frame)
        self.segmentation = None        # the last Segmentation, for the systems check
        self.set_calibration(calibration)

    # ── calibration ────────────────────────────────────────────────────────────────────────────
    def set_calibration(self, calibration: dict | None) -> None:
        """Take a DaemonCalibration (packages/shared/hand-frame.ts), or None to forget one."""
        self.calibration = calibration
        self._segmenter = Segmenter(Volume.from_calibration(calibration))
        self._crop.reset()
        self.lifter.set_calibration(calibration)

    # What a calibration measured lives in the lifter now; these two names are kept for whoever looked at them here.
    @property
    def _ref_bones(self) -> dict:
        return self.lifter._ref_bones

    def _bones_for(self, side: str) -> np.ndarray | None:
        return self.lifter.bones_for(side)

    @property
    def omitted(self) -> int:
        """Detections left out of `hands` because they could not be described as a hand, since the start."""
        return self.lifter.omitted

    @property
    def omitted_why(self) -> dict:
        return dict(self.lifter.omitted_why)

    # ── the model ──────────────────────────────────────────────────────────────────────────────
    def warm(self) -> dict:
        """Load the landmark model and time one warm inference: {'name', 'runtime', 'warm_ms'}."""
        return self._model.warm()

    def presence_only(self, capture: Capture) -> bool:
        """
        Whether anything hand-sized is in the volume, from depth alone. The landmark model is not
        run and not even loaded: this is all a frame costs while the daemon is idle.
        """
        depth = capture.depth_mm
        if depth is None or depth.shape[:2] != capture.color.shape[:2]:
            return False
        self.segmentation = self._segmenter(depth, capture.intrinsics)
        return bool(self.segmentation.presence)

    def time_once(self) -> float:
        """Milliseconds for one run of the landmark model on a fixed synthetic input (see the model's own)."""
        timer = getattr(self._model, 'time_once', None)
        if callable(timer):
            return float(timer())
        return float(self._model.warm()['warm_ms'])

    @property
    def gpu_note(self) -> str:
        """Why the model is not on the GPU, in the model's own words. Empty when it is, or never asked."""
        return str(getattr(self._model, 'gpu_note', '') or '')

    @property
    def dxc_folder(self) -> str:
        """Where the GPU path's shader compiler was loaded from. Empty when it was not."""
        return str(getattr(self._model, 'dxc_folder', '') or '')

    @property
    def passes(self) -> int:
        """Network runs in the last frame, for a model that counts them (the top-down one does)."""
        return int(getattr(self._model, 'passes', 0) or 0)

    def close(self) -> None:
        recorder, self.recorder = self.recorder, None
        if recorder is not None:
            try:
                recorder.close()
            except Exception:
                pass
        self._model.close()

    # ── one frame ──────────────────────────────────────────────────────────────────────────────
    def process(self, capture: Capture) -> PerceptionResult:
        t0 = time.perf_counter()
        color = capture.color
        height, width = color.shape[:2]
        depth = capture.depth_mm
        if depth is not None and depth.shape[:2] != (height, width):
            # Depth that is not the colour image's size is not aligned to it. Do not pretend it is.
            self.depth_rejected += 1
            depth = None

        seg = None
        roi = None
        if depth is not None:
            seg = self._segmenter(depth, capture.intrinsics)
            roi = self._crop.update(crop_for(seg.blobs), width, height)
        self.segmentation = seg
        t1 = time.perf_counter()

        if seg is not None and not seg.presence:
            detections: list[HandDetection] = []
            self.model_skipped += 1
        elif seg is not None and getattr(self._model, 'wants_boxes', False):
            # A top-down model: depth is its detector, and each blob is looked at by itself.
            detections = self._model.detect(color, capture.t_capture_ns, roi, boxes=[b.box for b in seg.blobs])
        else:
            detections = self._model.detect(color, capture.t_capture_ns, roi)
        t2 = time.perf_counter()

        lifted = [self.lifter.lift(d.image, d.rel_depth, d.side, d.score, depth, capture.intrinsics, width, height)
                  for d in detections]
        hands = [obs for obs, _ in lifted if obs is not None]
        if self.recorder is not None:
            self._record(capture, seg, detections, lifted, width, height)
        t3 = time.perf_counter()

        # Depth alone decides presence. With no depth at all there is only the model to ask.
        presence = seg.presence if seg is not None else bool(hands)
        self.frames += 1
        self.timings = {
            'segment_ms': (t1 - t0) * 1e3,
            'infer_ms': (t2 - t1) * 1e3,
            'lift_ms': (t3 - t2) * 1e3,
            'total_ms': (t3 - t0) * 1e3,
        }
        return PerceptionResult(hands=hands, presence=presence, infer_ms=(t2 - t1) * 1e3,
                                lift_ms=((t1 - t0) + (t3 - t2)) * 1e3)

    def _record(self, capture: Capture, seg, detections: list[HandDetection], lifted: list, width: int, height: int) -> None:
        """
        Hand the lift's INPUTS to the recorder: numbers the lift was given and the 5 x 5 readings it
        took, per hand. The recorder is never given the Capture, its colour, its depth or its
        infrared; it could not take them if it were (liftrec.py refuses any array not of its one shape).
        A recorder that fails is counted and never stops a frame.
        """
        try:
            from ..liftrec import LiftSample, segmentation_stats  # noqa: WPS433
            samples = [LiftSample.from_lift(d.image, d.rel_depth, d.side, d.score, result, kept=obs is not None)
                       for d, (obs, result) in zip(detections, lifted)]
            self.recorder.frame(capture.seq, capture.t_capture_ns, capture.intrinsics, width, height,
                                segmentation_stats(seg), samples)
        except Exception:
            self.record_errors += 1


def _positive(value) -> float | None:
    return float(value) if isinstance(value, (int, float)) and np.isfinite(value) and value > 0 else None


def _bones(value) -> np.ndarray | None:
    if value is None:
        return None
    try:
        arr = np.asarray(value, dtype=np.float64).reshape(len(lift_mod.BONES))
    except (TypeError, ValueError):
        return None
    return arr if np.isfinite(arr).all() and (arr > 0).all() else None
