"""
Lifting 21 image landmarks to metric 3D with an aligned depth image (docs/13-GESTURE.md; the
brief's "Fusion and pointer math" part 2).

The rule, in the brief's order:

  1. The landmark model gives 21 image points and its own RELATIVE depth per point.
  2. PALM ANCHOR. Aligned depth is sampled in a 5 x 5 window at the wrist and the four finger bases
     (landmarks 0, 5, 9, 13, 17). The valid samples are pooled, those more than 30 mm from the
     hand's own median are rejected, and the median of the rest is the palm depth. One robust palm
     depth beats 21 noisy ones, and it is the pointer's depth.
  3. FINGERS (every joint, the anchors included, for its own position). Measured depth is used where
     it is valid and within +/-12 cm of the palm. Otherwise the model's relative depth is used,
     scaled by the hand's measured size and hung on the palm anchor. Fingertips are thin and land on
     holes or on the background, so the fallback is expected to be the common case out there.
     Two guards the brief does not spell out keep a wrong surface from passing as a joint: a
     measurement more than 30 mm from where the anchored model puts the joint is refused (a finger
     folded over a knuckle, the desk behind a fingertip), and so is one that takes its own bone
     outside the bone tolerance.
  4. BONE-LENGTH CHECK. A bone that is more than 20 % LONGER than its reference length marks the
     joints at its far end low-confidence. Only those joints: see "What a confidence means" below.
  5. Deprojection with the colour intrinsics. The result is in the CAMERA frame; the daemon core
     rotates it into the desk frame.

Depth is used for scale and distance. It is not asked to resolve fingers.

WHAT A CONFIDENCE MEANS (rewritten 2026-11-30, after the first recordings of a real hand)

`joint_conf` says how far ONE joint's 3D position can be trusted, by where its depth came from:

    1.00  CONF_MEASURED     the camera measured it
    0.60  CONF_MODEL_DEPTH  the landmark model's relative depth, hung on a measured palm
    0.40  CONF_FLAT_DEPTH   the model gave no depth: the joint sits at the palm's depth
    0.25  CONF_NO_ANCHOR    no palm depth at all: the whole hand's distance is a guess from its size
    0.25  CONF_FRAME_FAIL   a palm depth that the calibrated hand size contradicts
    0.20  CONF_BONE_FAIL    the far end of a bone that failed the check

The last three are under 0.3, the floor below which SkynetOS does not believe an aperture taken
from unmeasured depth (gesture-os.ts `minTipConf`; it then reads the pinch from the picture when
the picture is clear, and otherwise not at all). The daemon never vouches for a guessed distance
or a broken bone. Nothing here touches the HAND's confidence. That is the landmark model's own
score and the caller passes it through untouched.

Only two things lower every joint at once, and both mean the lift as a whole has nothing to
stand on: no palm anchor, and an anchor that a calibrated hand size contradicts. A failed bone
lowers the joints at its own far end and no others. Until 2026-11-30 one failed bone capped
all 21 joints at 0.5 and halved the hand's confidence; with a reference learned from the first
90 frames that failed 81 % of a real session, and the control machine saw no usable hand in it.

THE BONE CHECK, as it is now (`judge_bones`):

  - ONE-SIDED. Only a bone that is too LONG fails. A lifted bone is short whenever the finger
    points toward or away from the lens and its depth extent is not resolved; that is what real
    hands look like, not an error the check can tell from one. A hand whose every bone is short
    is not hand-sized, and is refused as a whole by the caller instead.
  - A bone whose two ends both have MEASURED depth is judged on its 3D length. Measured on a
    real hand (42,308 such bones, any pose): 1st to 99th percentile 0.81 to 1.18 of the
    reference, over 1.20 in 0.1 to 0.5 %. So the brief's 20 % stands, for these.
  - A bone with an end on MODEL depth is judged only on what no depth could repair: the
    closest its far joint's ray comes to its near joint. The model's relative depth stretched
    such bones by a median 10 to 42 % and up to 2x in the same recording; that is the model's
    depth error, already said by 0.6, and failing on it would fail most frames.
  - The reference may be unknown for some bones (NaN): those are not judged.

Nothing here assumes a resolution: every pixel quantity comes from the Intrinsics passed in, and the
5 x 5 window is in pixels of whatever image the depth is aligned to.

Pure functions, numpy only, no state. The geometry thresholds are the brief's *start* values and
have still not been tuned on the Gemini 335: `tools/relift.py` re-runs this file on a numbers-only
recording of its own inputs so that they can be.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from ..types import N_JOINTS, PALM_ANCHORS, Intrinsics

# ── thresholds: the brief's start values ────────────────────────────────────────────────────────

#: Side of the square depth window sampled at each landmark, pixels (brief: 5 x 5).
DEPTH_WINDOW_PX = 5
#: Palm samples farther than this from the hand's own median are rejected, millimetres (brief: 30).
PALM_REJECT_MM = 30.0
#: A finger's measured depth is believed only within this of the palm, metres (brief: +/-12 cm, start).
FINGER_GATE_M = 0.12
#: A bone may be this fraction LONGER than its reference before the check trips (brief: 20 %, start).
#: Kept after measurement: see the module docstring. A measured depth is also refused when it takes
#: its own bone this far from the reference, in either direction (step 3).
BONE_TOLERANCE = 0.20
#: The wrist joins five bones. When this many of them fail, it is the wrist that is misplaced, and
#: the wrist alone is marked; fewer, and each failed bone's knuckle is.
WRIST_MAJORITY = 3

# ── thresholds the brief leaves open: ours, recorded in the report's Decisions ────────────────────

#: False: the palm depth is the brief's pooled median, depth alone. It has the least jitter, and it
#: is what hand-frame.ts promises; fingers folded over two knuckles (a peace sign) pull it about a
#: centimetre toward the lens. True reads it through the model's shape instead: that bias goes, and
#: the model's own depth noise comes into the pointer. Both were measured (tests/perception); the
#: literal value is always reported as `palm_depth_literal_m`.
PALM_SHAPE_AWARE = False
#: A joint's measured depth must be within this of where the anchored model puts that joint,
#: millimetres. Farther away it is something else: a finger folded over the knuckle (nearer) or the
#: desk behind a fingertip (farther). The brief's 30 mm, applied to the hand's shape, not its median.
MODEL_AGREE_MM = 30.0
#: Fewest valid pooled samples (of 125) for a palm anchor to exist at all.
MIN_PALM_SAMPLES = 12
#: Fewest surviving samples (of 25) for one joint's window to count as a measurement.
MIN_WINDOW_SAMPLES = 5
#: Depth readings outside this range are treated as no reading, millimetres. 0 is the sensor's own "none".
DEPTH_MIN_MM = 80.0
DEPTH_MAX_MM = 4000.0
#: Hand size assumed when nothing has measured one (wrist to middle fingertip along the bones), metres.
DEFAULT_HAND_SIZE_M = 0.185
#: Apparent size against depth: a hand whose pinhole size disagrees with its calibrated size by more
#: than this fraction has a wrong anchor or is not the calibrated hand. Marks the frame low-confidence.
SCALE_TOLERANCE = 0.30

#: A frame a bone reference may be learned from (`reference_pose_ok`): this many of 21 joints with
#: measured depth, palm and fingers within this of facing the lens, fingers at least this straight.
REF_MIN_MEASURED = 15
REF_MAX_TILT_DEG = 35.0
REF_MIN_STRAIGHT = 0.93
REF_MIN_STRAIGHT_THUMB = 0.85

#: Per-joint confidence by how the joint's depth was obtained. See "What a confidence means" above.
CONF_MEASURED = 1.0
CONF_MODEL_DEPTH = 0.6
CONF_FLAT_DEPTH = 0.4       # the model gave no relative depth: the joint sits at the palm's depth
CONF_NO_ANCHOR = 0.25       # no palm depth at all: distance guessed from apparent size. EVERY joint.
CONF_FRAME_FAIL = 0.25      # a palm depth the calibrated hand size contradicts. EVERY joint.
CONF_BONE_FAIL = 0.2        # the joints at the far end of a bone that failed the check, and only those

#: Why a joint's depth was, or was not, measured (`LiftResult.why`). For tuning, never on the wire.
WHY_MEASURED = 0            # the window's median was taken
WHY_NO_DEPTH = 1            # there was no depth image, or no palm anchor to gate against
WHY_NO_SAMPLES = 2          # under MIN_WINDOW_SAMPLES readings within FINGER_GATE_M of the palm: holes, or another surface
WHY_MODEL_DISAGREES = 3     # the reading is more than MODEL_AGREE_MM from where the anchored model puts the joint
WHY_BREAKS_BONE = 4         # the reading takes its own bone outside BONE_TOLERANCE
WHY_NAMES = ('measured', 'no depth or no anchor', 'too few samples near the palm', 'disagrees with the model',
             'breaks its own bone')

# ── the skeleton ────────────────────────────────────────────────────────────────────────────────

#: The 20 bones as (parent, child), ordered so a parent is always resolved before its child.
BONES: tuple[tuple[int, int], ...] = (
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (0, 9), (9, 10), (10, 11), (11, 12),
    (0, 13), (13, 14), (14, 15), (15, 16),
    (0, 17), (17, 18), (18, 19), (19, 20),
)
_BONE_PARENT = np.array([b[0] for b in BONES], dtype=np.intp)
_BONE_CHILD = np.array([b[1] for b in BONES], dtype=np.intp)

#: Hand size is the length of this chain: wrist, then the middle finger to its tip (hand-frame.ts `size_m`).
SIZE_CHAIN = (0, 9, 10, 11, 12)
_SIZE_BONES = np.array([BONES.index((a, b)) for a, b in zip(SIZE_CHAIN[:-1], SIZE_CHAIN[1:])], dtype=np.intp)

_ANCHORS = np.array(PALM_ANCHORS, dtype=np.intp)

#: For each joint, the joints at or beyond it on its own finger (itself included). The wrist owns all.
_DESCENDANTS: tuple[tuple[int, ...], ...] = tuple(
    tuple(range(N_JOINTS)) if j == 0 else tuple(range(j, ((j - 1) // 4) * 4 + 5)) for j in range(N_JOINTS)
)


#: The four phalanx chains (knuckle to tip) and the thumb's, as joint indices.
_FINGER_CHAINS = ((5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (17, 18, 19, 20))
_THUMB_CHAIN = (1, 2, 3, 4)


def reference_pose_ok(joints: np.ndarray, palm_normal: np.ndarray, depth_valid: np.ndarray, *,
                      min_measured: int | None = None) -> bool:
    """
    Is this a frame a bone reference may be learned from: an OPEN hand, NEAR FRONTAL, with its depth
    MEASURED? `joints` are (21, 3) metres in the CAMERA frame (+z out of the lens).

      measured   at least REF_MIN_MEASURED of the 21 joints have measured depth;
      frontal    the palm faces the lens within REF_MAX_TILT_DEG, and no finger points more than
                 that far toward or away from it (so no bone is foreshortened in the image, which is
                 where a lifted bone is least trustworthy);
      open       each finger is straight: knuckle-to-tip is at least REF_MIN_STRAIGHT of the sum of
                 its three bones (a curled finger hides joints behind each other).

    A fist, a pinch, a hand seen edge-on or one pointing at the lens all fail, and so does a hand
    whose depth is mostly holes. Those are exactly the frames whose bones came out wrong on
    2026-11-30 and were learned as the reference.
    """
    j = np.asarray(joints, dtype=np.float64)
    need = REF_MIN_MEASURED if min_measured is None else min_measured
    if j.shape != (N_JOINTS, 3) or not np.isfinite(j).all() or int(np.asarray(depth_valid).sum()) < need:
        return False
    n = np.asarray(palm_normal, dtype=np.float64)
    max_along = float(np.sin(np.radians(REF_MAX_TILT_DEG)))
    if n.shape != (3,) or not np.isfinite(n).all() or abs(float(n[2])) < float(np.cos(np.radians(REF_MAX_TILT_DEG))):
        return False
    for chain, straight in ((*((c, REF_MIN_STRAIGHT) for c in _FINGER_CHAINS), (_THUMB_CHAIN, REF_MIN_STRAIGHT_THUMB))):
        pts = j[list(chain)]
        along = float(np.linalg.norm(pts[-1] - pts[0]))
        total = float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())
        if total <= 1e-6 or along / total < straight:
            return False
        if chain is not _THUMB_CHAIN and abs(float(pts[-1, 2] - pts[0, 2])) > max_along * along:
            return False
    return True


@dataclass
class LiftResult:
    """One hand, lifted. `joints` and `palm` are metres in the camera frame."""

    joints: np.ndarray           # (21, 3) float32
    joint_conf: np.ndarray       # (21,) float32: see "What a confidence means" in the module docstring
    depth_valid: np.ndarray      # (21,) bool: True where the joint's depth was MEASURED
    palm: np.ndarray             # (3,) float32: anchor centroid in the image, at the palm depth
    palm_depth_m: float          # the robust palm depth; NaN-free, guessed when `anchor_ok` is False
    palm_depth_literal_m: float  # the brief's pooled median of the anchor windows, before the shape is used
    palm_samples: int            # depth samples that survived into the palm median
    anchor_ok: bool              # False: no palm depth was measured, the distance is a guess from size
    size_m: float                # wrist to middle fingertip along the lifted bones
    scale_m_per_px: float        # metres one image pixel spans at the palm (model units to metres)
    bones_m: np.ndarray          # (20,) float32, lengths of the lifted bones, in BONES order
    bones_checked: bool          # a reference existed for at least one bone, so the check was armed
    bones_ok: bool               # True when no bone failed the check; True when not armed
    bone_ratio: np.ndarray | None  # (20,) lifted / reference, NaN where a bone has no reference; None when not armed
    scale_ok: bool               # apparent size agrees with the calibrated size (True when not comparable)
    bones_bad: np.ndarray        # (20,) bool: the bones that failed the check, in BONES order
    why: np.ndarray              # (21,) int8: WHY_* for each joint's depth
    window_z_m: np.ndarray       # (21,) float32: the window's own median near the palm, NaN where it had none
    model_z_m: np.ndarray        # (21,) float32: where the anchored model puts each joint's depth
    has_model_depth: bool        # the landmark model supplied a relative depth
    windows_mm: np.ndarray | None  # (21, 25) uint16: the depth readings this lift sampled, 0 = none. None without depth.


def result_from_joints(joints: np.ndarray, depth_valid: np.ndarray, palm: np.ndarray, *, anchor_ok: bool = True,
                       has_model_depth: bool = True, ref_bones_m: np.ndarray | None = None) -> LiftResult:
    """
    A LiftResult for a hand that was lifted EARLIER and is known only by what was sent: its joints
    (camera frame), which of them were measured, and its palm. Nothing is re-measured: the joints
    stand as they are. What is made afresh is everything this file decides ABOUT them: the bone
    check against `ref_bones_m`, and `joint_conf`.

    This is how a HandFrame recording, which holds the lift's output and none of its input, can
    still be put through a changed bone check or a changed confidence rule (tools/analyze_recording.py
    --recheck). A changed depth gate cannot be tried this way; that takes a lift-input recording.
    """
    j = np.asarray(joints, dtype=np.float64).reshape(N_JOINTS, 3)
    measured = np.asarray(depth_valid, dtype=bool).reshape(N_JOINTS)
    centre = np.asarray(palm, dtype=np.float64).reshape(3)
    reference = None
    if ref_bones_m is not None:
        reference = np.asarray(ref_bones_m, dtype=np.float64).reshape(len(BONES))
        if not (np.isfinite(reference) & (reference > 0)).any():
            reference = None
    lengths = np.linalg.norm(j[_BONE_CHILD] - j[_BONE_PARENT], axis=1)
    bad, ratio = judge_bones(j, measured, reference)
    bones_ok = not bool(bad.any())
    conf = joint_confidence(measured, anchor_ok=anchor_ok, has_model_depth=has_model_depth,
                            blamed=blamed_joints(bad) if not bones_ok else None)
    return LiftResult(
        joints=j.astype(np.float32), joint_conf=conf, depth_valid=measured.copy(), palm=centre.astype(np.float32),
        palm_depth_m=float(centre[2]), palm_depth_literal_m=float(centre[2]), palm_samples=0, anchor_ok=bool(anchor_ok),
        size_m=float(lengths[_SIZE_BONES].sum()), scale_m_per_px=float('nan'), bones_m=lengths.astype(np.float32),
        bones_checked=reference is not None, bones_ok=bones_ok, bone_ratio=ratio if reference is not None else None,
        scale_ok=True, bones_bad=bad, why=np.where(measured, WHY_MEASURED, WHY_NO_DEPTH).astype(np.int8),
        window_z_m=np.full(N_JOINTS, np.nan, dtype=np.float32), model_z_m=np.full(N_JOINTS, np.nan, dtype=np.float32),
        has_model_depth=bool(has_model_depth), windows_mm=None,
    )


def bone_lengths(joints: np.ndarray) -> np.ndarray:
    """Lengths of the 20 bones of a (21, 3) skeleton, in BONES order, same units as the input."""
    j = np.asarray(joints, dtype=np.float64)
    return np.linalg.norm(j[_BONE_CHILD] - j[_BONE_PARENT], axis=1)


def hand_size(joints: np.ndarray) -> float:
    """Wrist to middle fingertip along the bones: the scale every gesture threshold is written in."""
    return float(bone_lengths(joints)[_SIZE_BONES].sum())


def check_bones(joints: np.ndarray, reference_m: np.ndarray, tolerance: float | None = None
                ) -> tuple[bool, np.ndarray, np.ndarray]:
    """
    The bone-length check on a skeleton whose every joint is taken as measured. Returns
    (ok, ratio, bad): `ratio` is lifted / reference per bone, `bad` is True where a bone is more
    than `tolerance` LONGER than its reference. See `judge_bones` for the rule and why it is one-sided.
    """
    bad, ratio = judge_bones(joints, np.ones(N_JOINTS, dtype=bool), reference_m, tolerance)
    return (not bool(bad.any())), ratio, bad


def judge_bones(joints: np.ndarray, depth_valid: np.ndarray, reference_m: np.ndarray | None,
                tolerance: float | None = None) -> tuple[np.ndarray, np.ndarray]:
    """
    The bone-length check. Returns (bad, ratio), both (20,) in BONES order: `bad` is True where a
    bone failed, `ratio` is lifted / reference, NaN where the reference does not know that bone.

    `joints` are (21, 3) metres in the CAMERA frame (the lens at the origin), `depth_valid` says
    which were measured, `reference_m` holds the 20 reference lengths, with NaN (or a non-positive
    number) for a bone nobody has measured yet. `tolerance` defaults to BONE_TOLERANCE. The rule,
    and the measurements it rests on, are in the module docstring: one-sided, 3D length where both
    ends are measured, and otherwise only the closest approach of the far joint's ray to the near
    joint, which no depth can shorten.
    """
    tol = BONE_TOLERANCE if tolerance is None else float(tolerance)
    j = np.asarray(joints, dtype=np.float64).reshape(N_JOINTS, 3)
    ratio = np.full(len(BONES), np.nan, dtype=np.float32)
    bad = np.zeros(len(BONES), dtype=bool)
    if reference_m is None:
        return bad, ratio
    ref = np.asarray(reference_m, dtype=np.float64).reshape(len(BONES))
    armed = np.isfinite(ref) & (ref > 0)
    if not armed.any():
        return bad, ratio
    parent, child = j[_BONE_PARENT], j[_BONE_CHILD]
    lengths = np.linalg.norm(child - parent, axis=1)
    safe = np.where(armed, ref, 1.0)
    ratio = np.where(armed, lengths / safe, np.nan).astype(np.float32)
    valid = np.asarray(depth_valid, dtype=bool).reshape(N_JOINTS)
    both = valid[_BONE_PARENT] & valid[_BONE_CHILD]
    # The nearest the far joint could be to the near one, wherever along its ray it really is.
    unit = child / np.maximum(np.linalg.norm(child, axis=1, keepdims=True), 1e-9)
    along = (parent * unit).sum(axis=1, keepdims=True)
    reach = np.linalg.norm(parent - along * unit, axis=1)
    limit = safe * (1.0 + tol)
    bad = armed & ((both & (lengths > limit)) | (reach > limit))
    return bad, ratio


def blamed_joints(bad_bones: np.ndarray) -> np.ndarray:
    """
    The joints a set of failed bones lowers: (21,) bool.

    A failed bone inside a finger marks its far joint and the joints beyond it on that finger:
    a fingertip that slid onto the desk usually took the joint before it along, and a bone
    measured from a misplaced joint vouches for nothing. A failed bone from the wrist to a knuckle
    marks that knuckle only, unless WRIST_MAJORITY of the wrist's five bones failed: then the
    wrist is what moved, and it alone is marked. Nothing else in the hand is touched.
    """
    bad = np.asarray(bad_bones, dtype=bool).reshape(len(BONES))
    out = np.zeros(N_JOINTS, dtype=bool)
    from_wrist = [b for b in np.flatnonzero(bad) if _BONE_PARENT[b] == 0]
    if len(from_wrist) >= WRIST_MAJORITY:
        out[0] = True
    else:
        for b in from_wrist:
            out[_BONE_CHILD[b]] = True
    for b in np.flatnonzero(bad):
        if _BONE_PARENT[b] != 0:
            out[list(_DESCENDANTS[_BONE_CHILD[b]])] = True
    return out


def joint_confidence(depth_valid: np.ndarray, *, anchor_ok: bool, has_model_depth: bool,
                     blamed: np.ndarray | None = None, scale_ok: bool = True) -> np.ndarray:
    """
    `joint_conf` for one hand, (21,) float32: each joint by where its depth came from, then the
    joints a failed bone blames, then the two frame-wide cases. The table is in the module docstring.
    """
    measured = np.asarray(depth_valid, dtype=bool).reshape(N_JOINTS)
    if not anchor_ok:
        conf = np.full(N_JOINTS, CONF_NO_ANCHOR, dtype=np.float32)
    else:
        fallback = CONF_MODEL_DEPTH if has_model_depth else CONF_FLAT_DEPTH
        conf = np.where(measured, CONF_MEASURED, fallback).astype(np.float32)
    if blamed is not None:
        hit = np.asarray(blamed, dtype=bool).reshape(N_JOINTS)
        conf[hit] = np.minimum(conf[hit], CONF_BONE_FAIL)
    if not scale_ok:
        conf = np.minimum(conf, CONF_FRAME_FAIL)
    return conf.astype(np.float32)


def sample_windows(depth_mm: np.ndarray, image_px: np.ndarray, window: int = DEPTH_WINDOW_PX
                   ) -> tuple[np.ndarray, np.ndarray]:
    """
    The depth window at each landmark. Returns (values, valid): (N, window*window) float32 in
    millimetres, and which of them are real readings inside the image and inside the sensor's range.
    A sample that falls outside the image is 0, the sensor's own "no reading", so `valid` can be
    had back from `values` alone (`windows_valid`): that is what lets a lift be re-run from its
    recorded windows with no depth image (`lift_hand(windows_mm=...)`).
    """
    h, w = depth_mm.shape[:2]
    half = window // 2
    offs = np.arange(-half, half + 1, dtype=np.intp)
    px = np.asarray(image_px, dtype=np.float64)
    finite = np.isfinite(px).all(axis=1)
    centre = np.rint(np.where(finite[:, None], px, -1e6)).astype(np.intp)
    cols = centre[:, 0:1] + offs[None, :]                      # (N, k)
    rows = centre[:, 1:2] + offs[None, :]                      # (N, k)
    in_cols = (cols >= 0) & (cols < w)
    in_rows = (rows >= 0) & (rows < h)
    cc = np.clip(cols, 0, w - 1)
    rr = np.clip(rows, 0, h - 1)
    values = depth_mm[rr[:, :, None], cc[:, None, :]].astype(np.float32)        # (N, k, k)
    values = np.where(in_rows[:, :, None] & in_cols[:, None, :], values, np.float32(0.0))
    n = px.shape[0]
    values = values.reshape(n, -1)
    return values, windows_valid(values)


def windows_valid(values: np.ndarray) -> np.ndarray:
    """Which window samples are real readings: inside the sensor's range. 0 is "none", in or out of the image."""
    return (values >= DEPTH_MIN_MM) & (values <= DEPTH_MAX_MM)


def _row_median(values: np.ndarray, mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Median of each row over the masked entries. Returns (median, count); median is NaN at count 0."""
    count = mask.sum(axis=1)
    ordered = np.sort(np.where(mask, values, np.inf), axis=1)
    rows = np.arange(values.shape[0])
    lo = ordered[rows, np.maximum(count - 1, 0) // 2]
    hi = ordered[rows, np.minimum(count // 2, values.shape[1] - 1)]
    with np.errstate(invalid='ignore'):
        med = np.where(count > 0, (lo + hi) * 0.5, np.nan)
    return med, count


def _median(values: np.ndarray) -> float:
    return float(np.median(values))


def lift_hand(
    image_px: np.ndarray,
    rel_depth_px: np.ndarray | None,
    depth_mm: np.ndarray | None,
    intrinsics: Intrinsics,
    *,
    hand_size_m: float | None = None,
    ref_bones_m: np.ndarray | None = None,
    windows_mm: np.ndarray | None = None,
) -> LiftResult:
    """
    Lift one hand.

    image_px      (21, 2) landmark positions in PIXELS of the colour image (x right, y down).
    rel_depth_px  (21,) the model's depth relative to the wrist, in pixel-equivalents (a value d is
                  the length d pixels span at the hand's distance), positive away from the lens.
                  None when the model has no depth: fallback joints then sit at the palm's depth.
    depth_mm      aligned depth, uint16 millimetres, 0 = no reading. None: nothing is measured.
    hand_size_m   the calibrated hand size for this hand, when a calibration holds one.
    ref_bones_m   (20,) reference bone lengths in BONES order: calibrated, or a running estimate.
                  Arms the bone-length check. NaN for a bone nobody has measured: it is not judged.
    windows_mm    (21, 25) the depth windows an earlier lift sampled (`LiftResult.windows_mm`), in
                  place of `depth_mm`: the lift is re-run from them exactly, with no depth image.
    """
    px = np.asarray(image_px, dtype=np.float64).reshape(N_JOINTS, 2)
    has_model_depth = rel_depth_px is not None
    rel = np.zeros(N_JOINTS) if rel_depth_px is None else np.asarray(rel_depth_px, dtype=np.float64).reshape(N_JOINTS)
    focal = 0.5 * (intrinsics.fx + intrinsics.fy)

    # The hand in the model's own units: image pixels in x and y, pixel-equivalents in depth.
    model = np.concatenate([px, rel[:, None]], axis=1)
    model_bones = np.linalg.norm(model[_BONE_CHILD] - model[_BONE_PARENT], axis=1)
    model_size = float(model_bones[_SIZE_BONES].sum())
    known_size = hand_size_m if (hand_size_m is not None and hand_size_m > 0) else None

    # ── 2. the palm anchor ───────────────────────────────────────────────────────────────────────
    values = valid = None
    palm_mm = float('nan')
    palm_keep = None
    palm_samples = 0
    if windows_mm is not None:
        values = np.asarray(windows_mm, dtype=np.float32)
        if values.shape != (N_JOINTS, DEPTH_WINDOW_PX * DEPTH_WINDOW_PX):
            raise ValueError(f'windows_mm: shape {values.shape} is not ({N_JOINTS}, {DEPTH_WINDOW_PX * DEPTH_WINDOW_PX})')
        valid = windows_valid(values)
    elif depth_mm is not None:
        values, valid = sample_windows(depth_mm, px)
    if values is not None:
        pooled_valid = valid[_ANCHORS]
        if int(pooled_valid.sum()) >= MIN_PALM_SAMPLES:
            pooled = values[_ANCHORS]
            first = _median(pooled[pooled_valid])
            palm_keep = pooled_valid & (np.abs(pooled - first) <= PALM_REJECT_MM)
            palm_samples = int(palm_keep.sum())
            if palm_samples >= MIN_PALM_SAMPLES:
                palm_mm = _median(pooled[palm_keep])
    anchor_ok = bool(np.isfinite(palm_mm))

    if anchor_ok:
        palm_z = palm_mm * 1e-3
    else:
        # No palm depth. The distance at which a hand of this size would look this big.
        palm_z = focal * (known_size or DEFAULT_HAND_SIZE_M) / max(model_size, 1e-6)

    # ── the scale that turns the model's units into metres ──────────────────────────────────────
    pinhole_scale = palm_z / focal                       # metres per pixel at the palm
    scale_ok = True
    if known_size is not None and model_size > 1e-6:
        scale = known_size / model_size                  # the brief: scaled by the measured hand size
        if anchor_ok:
            scale_ok = abs(scale / pinhole_scale - 1.0) <= SCALE_TOLERANCE
    else:
        scale = pinhole_scale

    # ── the model's depth for every joint, hung on the anchor ────────────────────────────────────
    # Each palm sample says where the anchor sits once the model's own shape is taken out:
    # offset = measured - scale * (the model's depth at that joint). A tilted palm then does not
    # bias the fingers, and a finger folded over a knuckle shows up as an outlier and is voted out.
    palm_literal_z = palm_z
    if anchor_ok and palm_keep is not None:
        offsets = values[_ANCHORS] * 1e-3 - scale * rel[_ANCHORS][:, None]
        base_keep = palm_keep
        if has_model_depth:
            centre = _median(offsets[pooled_valid])
            shaped = pooled_valid & (np.abs(offsets - centre) <= PALM_REJECT_MM * 1e-3)
            if int(shaped.sum()) >= MIN_PALM_SAMPLES:
                base_keep = shaped
        base = _median(offsets[base_keep])
        if has_model_depth and PALM_SHAPE_AWARE:
            # "The median depth at landmarks 0, 5, 9, 13, 17", read through the hand's shape.
            palm_z = base + scale * _median(rel[_ANCHORS])
            palm_mm = palm_z * 1e3
    else:
        base = palm_z - scale * _median(rel[_ANCHORS])
    z_model = base + scale * rel

    # ── 3. measured depth where it is valid and near the palm ────────────────────────────────────
    z = z_model.copy()
    measured = np.zeros(N_JOINTS, dtype=bool)
    why = np.full(N_JOINTS, WHY_NO_DEPTH, dtype=np.int8)
    window_z = np.full(N_JOINTS, np.nan, dtype=np.float64)
    if anchor_ok and values is not None:
        gate = valid & (np.abs(values - palm_mm) <= FINGER_GATE_M * 1e3)
        first_med, _ = _row_median(values, gate)
        # A window that straddles an edge holds two surfaces: keep the one the median sits on.
        keep = gate & (np.abs(values - np.nan_to_num(first_med, nan=0.0)[:, None]) <= PALM_REJECT_MM)
        med, count = _row_median(values, keep)
        measured = count >= MIN_WINDOW_SAMPLES
        window_z = np.where(measured, med * 1e-3, np.nan)
        why[:] = np.where(measured, WHY_MEASURED, WHY_NO_SAMPLES)
        if has_model_depth:
            with np.errstate(invalid='ignore'):
                agrees = np.abs(med * 1e-3 - z_model) <= MODEL_AGREE_MM * 1e-3
            why[measured & ~agrees] = WHY_MODEL_DISAGREES
            measured &= agrees
        z = np.where(measured, med * 1e-3, z_model)

    # A measurement that breaks its own bone is the background, not the finger. Walk outward from the
    # wrist; where the measured depth takes a bone outside the tolerance, use the model's depth.
    # The yardstick is the reference where it knows the bone, else the model's own bone.
    reference = None
    if ref_bones_m is not None:
        reference = np.asarray(ref_bones_m, dtype=np.float64).reshape(len(BONES))
        if not (np.isfinite(reference) & (reference > 0)).any():
            reference = None
    plaus_ref = model_bones * scale
    if reference is not None:
        plaus_ref = np.where(np.isfinite(reference) & (reference > 0), reference, plaus_ref)
    fx, fy, cx, cy = intrinsics.fx, intrinsics.fy, intrinsics.cx, intrinsics.cy
    ray = np.stack([(px[:, 0] - cx) / fx, (px[:, 1] - cy) / fy, np.ones(N_JOINTS)], axis=1)
    if measured.any():
        for b, (parent, child) in enumerate(BONES):
            if not measured[child]:
                continue
            length = float(np.linalg.norm(ray[child] * z[child] - ray[parent] * z[parent]))
            if abs(length / max(plaus_ref[b], 1e-9) - 1.0) > BONE_TOLERANCE:
                measured[child] = False
                why[child] = WHY_BREAKS_BONE
                z[child] = z_model[child]

    # ── 5. deprojection with the colour intrinsics ──────────────────────────────────────────────
    joints = ray * z[:, None]
    palm_uv = px[_ANCHORS].mean(axis=0)
    palm = np.array([(palm_uv[0] - cx) * palm_z / fx, (palm_uv[1] - cy) * palm_z / fy, palm_z])

    # ── 4. the bone-length check, and what each joint's position is worth ───────────────────────
    lengths = np.linalg.norm(joints[_BONE_CHILD] - joints[_BONE_PARENT], axis=1)
    bones_checked = reference is not None
    bad, ratio = judge_bones(joints, measured, reference)
    bones_ok = not bool(bad.any())
    conf = joint_confidence(measured, anchor_ok=anchor_ok, has_model_depth=has_model_depth,
                            blamed=blamed_joints(bad) if not bones_ok else None, scale_ok=bool(scale_ok))

    return LiftResult(
        joints=joints.astype(np.float32),
        joint_conf=conf.astype(np.float32),
        depth_valid=measured.copy(),
        palm=palm.astype(np.float32),
        palm_depth_m=float(palm_z),
        palm_depth_literal_m=float(palm_literal_z),
        palm_samples=palm_samples,
        anchor_ok=anchor_ok,
        size_m=float(lengths[_SIZE_BONES].sum()),
        scale_m_per_px=float(scale),
        bones_m=lengths.astype(np.float32),
        bones_checked=bones_checked,
        bones_ok=bones_ok,
        bone_ratio=ratio if bones_checked else None,
        scale_ok=bool(scale_ok),
        bones_bad=bad,
        why=why,
        window_z_m=window_z.astype(np.float32),
        model_z_m=z_model.astype(np.float32),
        has_model_depth=has_model_depth,
        windows_mm=None if values is None else np.rint(values).astype(np.uint16),
    )
