"""
The bounds SkynetOS holds a frame to, mirrored here so the daemon never sends a hand it would not take.

THE SOURCE IS packages/shared/hand-frame-parse.ts (`inspectHandFrame`, `checkedHand`). That file is
what SkynetOS believes; this one only repeats its numbers on the daemon's side of the socket, and
tests/test_wire_bounds.py reads the TypeScript and fails when a constant differs. Change a bound
there first, then here. This mirror follows the sanitiser as it stood on 2026-11-30, after its own
change that day:

  - a FRAME is refused (null) only for what is wrong with the frame itself: its version, a field
    of its own missing or of the wrong type, `hands` not a list or longer than MAX_HANDS;
  - a HAND that does not check out is DROPPED, whole, and its frame is kept. Two hands under one
    id are both dropped;
  - an image point outside IMAGE_MIN..IMAGE_MAX and an `fps` outside 0..FPS_MAX are clamped and
    counted, a malformed watch block becomes `watch: null`, and a confidence within a hundredth
    of 0..1 is clamped. Nothing else is: a length and a hand size are accepted as sent or not at all.

Why the daemon needs them at all. Until that change one bad hand voided its whole frame, and to
the control machine a run of refused frames is a daemon gone silent, which lets go of every button
(S1). On 2026-11-30 a real recording lost 111 frames that way, every one to a `size_m` under
0.05 m: a false second detection 31 pixels long, sitting on the real hand, that measured 38 mm from
wrist to fingertip, and whose frames took the real hand down with them. The sanitiser now drops
only that hand. The daemon still must not send it: a hand SkynetOS throws away without a word is a
hand the daemon knew it could not describe, and the place to say so, and to count it, is here. So
a hand that cannot be said inside these bounds is left out of `hands` (the frame still goes, and
the omission is counted): "something is here, and I cannot describe it".

Three questions, three functions, for the analysis tools and the tests:

    frame_refusals(frame)   why the sanitiser would refuse the FRAME itself        ([] = it is kept)
    frame_drops(frame)      which HANDS it would drop from a kept frame, and why   ([] = none)
    frame_losses(frame)     both: anything in the frame SkynetOS would not take as sent

and one for the pipeline, on arrays, for every hand of every frame: `hand_fits`. They are
deliberately a plain re-statement of the TypeScript, not a clever one.

Numbers only. Nothing here reads or writes a file.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np

# ── the mirrored constants (names as in hand-frame-parse.ts) ─────────────────────────────────────

#: `JOINT_COUNT`: the exact length of every per-joint array.
JOINT_COUNT = 21
#: `MAX_METRES`: no length in a message may exceed this, either sign.
MAX_METRES = 10.0
#: `MIN_HAND_SIZE_M`, `MAX_HAND_SIZE_M`: `size_m` must fall inside, inclusive.
MIN_HAND_SIZE_M = 0.05
MAX_HAND_SIZE_M = 0.4
#: `MAX_HANDS`: more hands than this voids the frame.
MAX_HANDS = 4
#: `NORMAL_TOLERANCE`: `palm_normal` is accepted when its length is within this of 1.
NORMAL_TOLERANCE = 0.1
#: `IMAGE_MIN`, `IMAGE_MAX`: image landmarks, normalised, are clamped into this range (and counted).
IMAGE_MIN = -1.0
IMAGE_MAX = 2.0
#: `share`: a confidence is accepted in [-0.01, 1.01] and clamped into 0..1.
SHARE_MIN = -0.01
SHARE_MAX = 1.01
#: `unitVec3`: each component of `palm_normal` must be within this before its length is looked at.
NORMAL_COMPONENT_MAX = 2.0
#: `MAX_STRING`: no string field is longer, except a check line's words (below).
MAX_STRING = 512
#: `MAX_CHECK_TEXT`: a check line's `value` and `say` may be this long, in UTF-16 code units (what
#: JavaScript's `length` counts). On 2026-12-04 the real camera's line 3 came to about 525
#: characters; held to MAX_STRING, the whole answer was refused and main called the daemon silent.
MAX_CHECK_TEXT = 2048
#: `MAX_CHECK_LINES`: more lines than this voids a check.
MAX_CHECK_LINES = 16
#: `Number.MAX_SAFE_INTEGER`: counts and nanosecond stamps are safe integers.
MAX_SAFE_INTEGER = 2 ** 53 - 1
#: `fps` is any finite number, clamped into [0, FPS_MAX].
FPS_MAX = 1000.0

SPACES = ("camera", "desk")
SIDES = ("left", "right", "unknown")

# ── what the DAEMON holds itself to: strictly inside the above ───────────────────────────────────

#: `size_m` as the daemon emits it is held inside this range, metres. Wrist to middle fingertip
#: along the bones is 0.16 to 0.21 on adult hands (the sanitiser's own note); the one hand this was
#: tuned on has read 0.178 (an earlier clean run) and 0.189 to 0.197 open (2026-11-30, where the
#: middle fingertip's depth was the model's and ran long). 0.14 to 0.24 admits a child's hand and
#: a very large one, and is far inside the sanitiser's 0.05 to 0.4. Nothing outside it is ever
#: sent (perception/pipeline.py `HandSize`).
SIZE_MIN_M = 0.14
SIZE_MAX_M = 0.24
#: A hand whose joints or palm are farther than this from the lens is not at this desk, metres.
#: The camera's depth is trusted to 4 m (lift.py DEPTH_MAX_MM); the sanitiser's limit is 10.
REACH_MAX_M = 6.0


def utf16_len(text: str) -> int:
    """A string's length as JavaScript counts it: a character outside the BMP is two code units."""
    return len(text) + sum(1 for ch in text if ord(ch) > 0xFFFF)


def clamp_check_text(text: str, limit: int = MAX_CHECK_TEXT) -> str:
    """`text` as sent when it fits in `limit` UTF-16 code units; otherwise cut to fit, ending in an ellipsis."""
    if utf16_len(text) <= limit:
        return text
    out: list[str] = []
    used = 0
    for ch in text:
        width = 2 if ord(ch) > 0xFFFF else 1
        if used + width > limit - 1:                  # one unit is kept for the ellipsis
            break
        out.append(ch)
        used += width
    return "".join(out) + "…"


def hand_fits(conf: Any, joints: Any, joint_conf: Any, image: Any, palm: Any, palm_normal: Any, size_m: Any) -> str | None:
    """
    One hand as the daemon is about to send it (arrays, in the frame the message names): None when
    SkynetOS would take it exactly as sent, else the first reason it would not, in `hand_refusals`'
    words.

    The sanitiser's bounds, on arrays, because this runs on every hand of every frame; and stricter
    in two places, on purpose. `size_m` is held to the DAEMON's own range (SIZE_MIN_M..SIZE_MAX_M),
    which is inside the sanitiser's: a size the daemon would never choose is a bug upstream. And an
    image point outside IMAGE_MIN..IMAGE_MAX, which the sanitiser would clamp and count, is a reason
    not to send the hand: a landmark more than a picture's width outside the picture is not a
    landmark the model saw.
    """
    try:
        j = np.asarray(joints, dtype=np.float64)
        jc = np.asarray(joint_conf, dtype=np.float64)
        im = np.asarray(image, dtype=np.float64)
        p = np.asarray(palm, dtype=np.float64)
        n = np.asarray(palm_normal, dtype=np.float64)
        c = float(conf)
        s = float(size_m)
    except (TypeError, ValueError):
        return "hand:not-numbers"
    if j.shape != (JOINT_COUNT, 3) or not np.isfinite(j).all():
        return "joints"
    if float(np.abs(j).max()) > MAX_METRES:
        return "joints:range"
    if jc.shape != (JOINT_COUNT,) or not np.isfinite(jc).all() or float(jc.min()) < SHARE_MIN or float(jc.max()) > SHARE_MAX:
        return "joint_conf:range"
    if im.shape != (JOINT_COUNT, 2) or not np.isfinite(im).all():
        return "image"
    if float(im.min()) < IMAGE_MIN or float(im.max()) > IMAGE_MAX:
        return "image:range"
    if p.shape != (3,) or not np.isfinite(p).all() or float(np.abs(p).max()) > MAX_METRES:
        return "palm"
    if n.shape != (3,) or not np.isfinite(n).all() or float(np.abs(n).max()) > NORMAL_COMPONENT_MAX:
        return "palm_normal"
    if abs(float(np.linalg.norm(n)) - 1.0) > NORMAL_TOLERANCE:
        return "palm_normal:length"
    if not math.isfinite(c) or not SHARE_MIN <= c <= SHARE_MAX:
        return "conf:range"
    if not math.isfinite(s):
        return "size_m"
    if s < SIZE_MIN_M:
        return "size_m<min"
    if s > SIZE_MAX_M:
        return "size_m>max"
    return None


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _finite(v: Any, lo: float, hi: float) -> bool:
    return _num(v) and lo <= v <= hi


def _count(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= MAX_SAFE_INTEGER


def _vec(v: Any, n: int, lo: float, hi: float) -> bool:
    return isinstance(v, list) and len(v) == n and all(_finite(x, lo, hi) for x in v)


def hand_refusals(hand: Any) -> list[str]:
    """
    Every field of one decoded hand for which the sanitiser (`checkedHand`) would DROP the hand, by
    name. Empty: it is kept.

    Names are the wire's: 'size_m', 'joints', 'palm_normal' and so on. A field that fails for being
    out of range (rather than the wrong shape) is suffixed with which bound: 'size_m>max',
    'size_m<min', 'palm_normal:length', 'joints:range', 'conf:range'. An image point out of range
    is NOT here: the sanitiser clamps it (`hand_clamps` counts those).
    """
    if not isinstance(hand, dict):
        return ["hand:not-an-object"]
    bad: list[str] = []
    if not _count(hand.get("id")):
        bad.append("id")
    if hand.get("side") not in SIDES:
        bad.append("side")
    if not isinstance(hand.get("watch"), bool):
        bad.append("watch")
    if not _finite(hand.get("conf"), SHARE_MIN, SHARE_MAX):
        bad.append("conf:range" if _num(hand.get("conf")) else "conf")

    joints = hand.get("joints")
    if not (isinstance(joints, list) and len(joints) == JOINT_COUNT and all(isinstance(j, list) and len(j) == 3 for j in joints)):
        bad.append("joints")
    elif not all(_num(x) for j in joints for x in j):
        bad.append("joints:not-finite")
    elif not all(-MAX_METRES <= x <= MAX_METRES for j in joints for x in j):
        bad.append("joints:range")

    jc = hand.get("joint_conf")
    if not (isinstance(jc, list) and len(jc) == JOINT_COUNT):
        bad.append("joint_conf")
    elif not all(_finite(x, SHARE_MIN, SHARE_MAX) for x in jc):
        bad.append("joint_conf:range")

    dv = hand.get("depth_valid")
    if not (isinstance(dv, list) and len(dv) == JOINT_COUNT and all(isinstance(b, bool) for b in dv)):
        bad.append("depth_valid")

    image = hand.get("image")
    if not (isinstance(image, list) and len(image) == JOINT_COUNT and all(isinstance(p, list) and len(p) == 2 for p in image)):
        bad.append("image")
    elif not all(_num(x) for p in image for x in p):
        bad.append("image:not-finite")

    if not _vec(hand.get("palm"), 3, -MAX_METRES, MAX_METRES):
        bad.append("palm")

    normal = hand.get("palm_normal")
    if not _vec(normal, 3, -NORMAL_COMPONENT_MAX, NORMAL_COMPONENT_MAX):
        bad.append("palm_normal")
    elif abs(math.sqrt(sum(c * c for c in normal)) - 1.0) > NORMAL_TOLERANCE:
        bad.append("palm_normal:length")

    size = hand.get("size_m")
    if not _num(size):
        bad.append("size_m")
    elif size < MIN_HAND_SIZE_M:
        bad.append("size_m<min")
    elif size > MAX_HAND_SIZE_M:
        bad.append("size_m>max")
    return bad


def hand_clamps(hand: Any) -> int:
    """How many of a kept hand's image coordinates the sanitiser would clamp into IMAGE_MIN..IMAGE_MAX (it counts them)."""
    image = hand.get("image") if isinstance(hand, dict) else None
    if not isinstance(image, list):
        return 0
    return sum(1 for p in image if isinstance(p, list) for x in p if _num(x) and not IMAGE_MIN <= x <= IMAGE_MAX)


def frame_refusals(frame: Any) -> list[str]:
    """
    Why the sanitiser (`inspectHandFrame`) would refuse the FRAME itself: its own fields, by name.
    Empty: the frame is kept, whatever becomes of its hands (`frame_drops`). A malformed watch
    block is not here: the frame is kept with `watch: null`.
    """
    if not isinstance(frame, dict):
        return ["frame:not-an-object"]
    bad: list[str] = []
    if frame.get("type") != "frame":
        bad.append("type")
    if frame.get("v") != 1 or isinstance(frame.get("v"), bool):
        bad.append("v")
    for key in ("seq", "t_capture_ns", "t_emit_ns"):
        if not _count(frame.get(key)):
            bad.append(key)
    device = frame.get("device")
    if not (isinstance(device, str) and len(device) <= MAX_STRING):
        bad.append("device")
    if not _num(frame.get("fps")):
        bad.append("fps")
    if frame.get("frame") not in SPACES:
        bad.append("frame")
    if not isinstance(frame.get("presence"), bool):
        bad.append("presence")
    hands = frame.get("hands")
    if not isinstance(hands, list):
        bad.append("hands")
    elif len(hands) > MAX_HANDS:
        bad.append("hands:too-many")
    return bad


def frame_drops(frame: Any) -> list[str]:
    """
    The hands the sanitiser would drop from this frame, each as 'hands[i].<why>': a hand that does
    not check out, and BOTH of two hands that share an id. Empty: every hand in it is kept.
    """
    hands = frame.get("hands") if isinstance(frame, dict) else None
    if not isinstance(hands, list):
        return []
    out: list[str] = []
    ids: dict = {}
    for i, hand in enumerate(hands):
        why = hand_refusals(hand)
        out += [f"hands[{i}].{w}" for w in why]
        if not why:
            ids.setdefault(hand["id"], []).append(i)
    for members in ids.values():
        if len(members) > 1:
            out += [f"hands[{i}].id:duplicate" for i in members]
    return out


def frame_losses(frame: Any) -> list[str]:
    """Anything in this frame SkynetOS would not take as sent: a reason to refuse it, or a hand it would drop."""
    return frame_refusals(frame) + frame_drops(frame)


def watch_dropped(frame: Any) -> bool:
    """True when the frame carries a watch block the sanitiser would replace with `watch: null`."""
    watch = frame.get("watch") if isinstance(frame, dict) else None
    if watch is None:
        return False
    if not isinstance(watch, dict):
        return True
    return not (
        _count(watch.get("t_ns")) and _vec(watch.get("gyro"), 3, -200.0, 200.0) and _vec(watch.get("quat"), 4, -1.01, 1.01)
        and _finite(watch.get("energy"), SHARE_MIN, SHARE_MAX)
        and (watch.get("pinch_p") is None or _finite(watch.get("pinch_p"), SHARE_MIN, SHARE_MAX))
        and _finite(watch.get("delay_ms"), -10_000.0, 10_000.0) and _finite(watch.get("rate_hz"), 0.0, 10_000.0)
        and (watch.get("battery") is None or _finite(watch.get("battery"), 0.0, 100.0))
    )
