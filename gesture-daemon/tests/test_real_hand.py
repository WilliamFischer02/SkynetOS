"""
What a real hand did, as numbers: the regression the first real recordings bought (2026-11-30).

Replayed through SkynetOS's control machine, a 90 s session of deliberate gestures produced NO
click from ten deliberate pinches. Each test below is one reason why, first shown to be true of the
session as it was sent, then shown to be gone when the SAME joints are judged by the daemon as it
is now. Three excerpts of that session are used: an open hand held still, two deliberate pinches,
and a second in which the landmark model reported a second "hand" a sixth the size of a hand,
sitting on the real one.

THE DATA, AND WHOSE HAND IS IN IT. The repository is public and nothing about the owner's hands is
committed (docs/13 § Where data lives). So the same tests run on two files:

  generic  tests/data/generic-hand-session.json, TRACKED. The excerpts RETARGETED onto a generic
           hand by tools/retarget_excerpt.py: every bone's direction, the timing, each bone's
           stretch (lifted length over its own reference, a ratio: the lift's error) and the
           confidences sent are the session's; every bone LENGTH and the hand's size are the
           synthetic test hand's. No image, no depth reading, no intrinsics. The first tests here
           check that it is what it says. These tests run everywhere.
  real     tests/fixtures/real/real-hand-20261130.json, IGNORED BY GIT, present only on the machine
           the recording was made on. The same excerpts as recorded. Tests on it SKIP when it is
           absent, which is everywhere else.

What these tests cannot do is re-run the lift: a HandFrame recording holds what the lift answered,
not the depth it looked at. So the joints and the measured-or-not flags stand as recorded, and
everything decided ABOUT them is done again (`HandLifter.rejudge`): the bone reference, the bone
check, `joint_conf`, the hand's confidence, its size, and the refusal of what is not a hand.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

from conftest import REPO, ROOT
from gesture_daemon import wire_bounds
from gesture_daemon.perception import lift
from gesture_daemon.perception.pipeline import SIZE_SETTLING_FACTOR, HandLifter
from gesture_daemon.perception.planes import palm_plane_normal

for extra in (ROOT / "tools", ROOT / "tests" / "perception"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))
import analyze_recording as A  # noqa: E402
import perception_synth as synth  # noqa: E402
import retarget_excerpt as RT  # noqa: E402

TESTS = Path(__file__).resolve().parent
GENERIC = TESTS / "data" / "generic-hand-session.json"
REAL = TESTS / "fixtures" / "real" / "real-hand-20261130.json"
DATASETS = {"generic": GENERIC, "real": REAL}
#: The control machine's floors (packages/shared/gesture-os.ts DEFAULT_OS_CONFIG): a hand under `minHandConf`
#: is not acted on unless its picture is clear, and an aperture taken from unmeasured depth is not believed with
#: a fingertip under `minTipConf`. And its pinch-on threshold (`pinchOn`): thumb tip to index tip over hand size.
MIN_HAND_CONF, MIN_TIP_CONF, PINCH_ON = 0.5, 0.3, 0.15
THUMB_TIP, INDEX_TIP = 4, 8
#: A made-up camera for the image landmarks, which neither file holds: enough to give every hand the 21
#: in-picture points the wire's shape needs. Not the real camera's figures.
NOMINAL = (460.0, 460.0, 320.0, 240.0, 640.0, 480.0)


def _hand(h: dict) -> dict:
    """One recorded hand in the wire's shape, as it was sent."""
    joints = np.asarray(h["j"], dtype=np.float64).reshape(21, 3) / 1e4
    fx, fy, cx, cy, width, height = NOMINAL
    image = np.stack([(fx * joints[:, 0] / joints[:, 2] + cx) / width, (fy * joints[:, 1] / joints[:, 2] + cy) / height], axis=1)
    return {
        "id": h["id"], "side": h["side"], "watch": False, "conf": h["conf"] / 1e4, "joints": joints.tolist(),
        "joint_conf": [c / 100 for c in h["c"]], "depth_valid": [ch == "1" for ch in h["v"]],
        "image": np.round(image, 5).tolist(), "palm": [v / 1e4 for v in h["palm"]],
        "palm_normal": np.round(palm_plane_normal(joints, h["side"]).astype(np.float64), 5).tolist(), "size_m": h["size"] / 1e4,
    }


def _load(path: Path) -> dict[str, list[dict]]:
    """segment name -> the frames of that excerpt as wire-shaped dicts, in order."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    out, seq = {}, 0
    for name, frames in raw["frames"].items():
        out[name] = []
        for fr in frames:
            seq += 1
            t = int(fr["t_ms"]) * 1_000_000
            out[name].append({"type": "frame", "v": 1, "seq": seq, "device": "fixture", "t_capture_ns": t, "t_emit_ns": t,
                              "fps": 60.0, "frame": "camera", "presence": fr["presence"], "watch": None,
                              "hands": [_hand(h) for h in fr["hands"]]})
    return out


@pytest.fixture(scope="module", params=["generic", "real"])
def recorded(request) -> dict[str, list[dict]]:
    path = DATASETS[request.param]
    if request.param == "real" and not path.is_file():
        pytest.skip(f"{path.relative_to(ROOT)} is not on this machine (it is a real hand, ignored by git, and exists only where "
                    f"it was recorded). The same tests run on the retargeted excerpt.")
    return _load(path)


@pytest.fixture(scope="module")
def judged(recorded) -> tuple[dict[str, list[dict]], dict]:
    """The same three excerpts, in session order, as the daemon would send them now. Plus what it learned and left out."""
    notes: dict = {}
    order = [(name, frame) for name in ("open-still", "pinches", "ghost") for frame in recorded[name]]
    again = list(A.recheck((frame for _, frame in order), notes))
    out: dict[str, list[dict]] = {"open-still": [], "pinches": [], "ghost": []}
    for (name, _), frame in zip(order, again):
        out[name].append(frame)
    return out, notes


def _hands(frames: list[dict]) -> list[dict]:
    return [h for f in frames for h in f["hands"]]


def _own_size(h: dict) -> float:
    return lift.hand_size(np.asarray(h["joints"]))


def _together(h: dict) -> bool:
    """Thumb tip and index tip really together: under the pinch-on threshold of the frame's own size."""
    j = np.asarray(h["joints"])
    return float(np.linalg.norm(j[THUMB_TIP] - j[INDEX_TIP])) / _own_size(h) < PINCH_ON


def _tips(h: dict) -> float:
    return min(h["joint_conf"][THUMB_TIP], h["joint_conf"][INDEX_TIP])


# --------------------------------------------------------------------------- what is in the repository, and what is not


def _measured_bone_medians(raw: dict, segment: str = "open-still") -> np.ndarray:
    """Per bone, the median length (mm) over frames in which both its ends were measured. NaN where that never happened."""
    parent = np.array([b[0] for b in lift.BONES])
    child = np.array([b[1] for b in lift.BONES])
    lengths, both = [], []
    for fr in raw["frames"][segment]:
        for h in fr["hands"]:
            j = np.asarray(h["j"], dtype=np.float64).reshape(21, 3) / 10.0
            v = np.array([ch == "1" for ch in h["v"]])
            lengths.append(np.linalg.norm(j[child] - j[parent], axis=1))
            both.append(v[parent] & v[child])
    lengths, both = np.asarray(lengths), np.asarray(both)
    return np.array([np.median(lengths[both[:, b], b]) if both[:, b].sum() >= 20 else np.nan for b in range(20)])


def test_the_tracked_data_holds_numbers_only_and_nothing_that_shows_a_room():
    raw = json.loads(GENERIC.read_text(encoding="utf-8"))
    assert set(raw) == {"what", "holds", "generic_hand_bones_mm", "units", "segments", "frames"}
    assert "RETARGETED" in raw["what"] and "NO real hand geometry" in raw["holds"]
    assert "no image" in raw["holds"] and "no camera intrinsics" in raw["holds"] and "no depth reading" in raw["holds"]
    hands = 0
    for frames in raw["frames"].values():
        for fr in frames:
            assert set(fr) == {"t_ms", "presence", "hands"}
            for h in fr["hands"]:
                hands += 1
                # Exactly these fields. No image point, no depth window, no intrinsics, nothing image-shaped.
                assert set(h) == {"id", "side", "conf", "j", "c", "v", "palm", "size"}
                assert len(h["j"]) == 63 and len(h["c"]) == 21 and len(h["v"]) == 21 and len(h["palm"]) == 3
                assert all(isinstance(v, int) for v in h["j"] + h["c"] + h["palm"] + [h["conf"], h["size"], h["id"]])
    assert hands == 429 and GENERIC.stat().st_size < 300_000
    text = GENERIC.read_text(encoding="utf-8")
    for word in ('"image"', '"win"', '"fx"', '"depth_mm"', '"serial"', "Orbbec"):
        assert word not in text


def test_the_hand_in_the_tracked_data_is_the_generic_one_not_a_persons():
    """The retarget is checked, not trusted: the bones in the file are the synthetic test hand's, to within the lift's own noise."""
    generic = synth.hand().bones * 1e3
    assert np.allclose(RT.GENERIC_BONES_MM, generic, atol=0.01), "the generic hand IS tests/perception/perception_synth.py's"
    raw = json.loads(GENERIC.read_text(encoding="utf-8"))
    assert raw["generic_hand_bones_mm"] == list(RT.GENERIC_BONES_MM)
    ratio = _measured_bone_medians(raw) / generic
    known = np.isfinite(ratio)
    assert known.sum() >= 15
    assert np.abs(ratio[known] - 1).mean() < 0.03 and np.abs(ratio[known] - 1).max() < 0.08, (
        "every bone the camera measured in the open hand is the generic hand's length; what is left is the lift's stretch")
    # And `retarget` does what it says: directions kept, lengths the generic hand's times the stretch.
    rng = np.random.default_rng(0)
    someone = synth.hand(position=(0.05, -0.02, 0.55), yaw=20, pitch=-15, scale=1.13).joints
    reference = lift.bone_lengths(someone) * rng.uniform(0.9, 1.1, 20)            # "their" reference: any numbers will do
    rebuilt = RT.retarget(someone, reference)
    parent, child = np.array([b[0] for b in lift.BONES]), np.array([b[1] for b in lift.BONES])
    was, now = someone[child] - someone[parent], rebuilt[child] - rebuilt[parent]
    assert np.allclose(rebuilt[0], someone[0])
    assert np.allclose(was / np.linalg.norm(was, axis=1, keepdims=True), now / np.linalg.norm(now, axis=1, keepdims=True), atol=1e-9)
    assert np.allclose(np.linalg.norm(now, axis=1), np.asarray(RT.GENERIC_BONES_MM) * 1e-3 * lift.bone_lengths(someone) / reference, atol=1e-9)


def test_a_real_excerpt_can_only_be_written_where_git_does_not_look():
    assert REAL.parent == ROOT / "tests" / "fixtures" / "real" == RT.RAW_HOME
    assert RT.raw_path_allowed(REAL) and RT.raw_path_allowed(Path(REPO).parent / "elsewhere" / "x.json")
    for tracked in (GENERIC, ROOT / "tests" / "fixtures" / "x.json", ROOT / "tests" / "fixtures" / "real" / "deeper" / "x.json",
                    REPO / "x.json", ROOT / "tools" / "x.json"):
        assert not RT.raw_path_allowed(tracked), tracked
    ignore = REPO / ".gitignore"
    if ignore.is_file():
        assert "gesture-daemon/tests/fixtures/real/" in ignore.read_text(encoding="utf-8").splitlines()
    # Every session excerpt under tests/, outside that one folder, says of itself that it was retargeted.
    for path in TESTS.rglob("*.json"):
        if REAL.parent in path.parents:
            continue
        head = path.read_text(encoding="utf-8")[:4000]
        if '"segments"' in head and '"frames"' in path.read_text(encoding="utf-8"):
            assert "RETARGETED" in head, f"{path.relative_to(ROOT)} holds session excerpts and does not say it was made generic"


def test_the_real_excerpt_differs_from_the_generic_one_in_the_hand_and_not_in_what_it_did():
    if not REAL.is_file():
        pytest.skip("the real excerpt is not on this machine (ignored by git): nothing to compare the retargeted one with")
    real, generic = json.loads(REAL.read_text(encoding="utf-8")), json.loads(GENERIC.read_text(encoding="utf-8"))
    assert "REAL HAND" in real["what"]
    theirs = _measured_bone_medians(real) / (synth.hand().bones * 1e3)
    assert np.nanmax(np.abs(theirs - 1)) > 0.10, "a real hand is not the generic one: that is what the retarget removed"
    for name in ("open-still", "pinches", "ghost"):
        assert len(real["frames"][name]) == len(generic["frames"][name])
        for a, b in zip(real["frames"][name], generic["frames"][name]):
            assert a["t_ms"] == b["t_ms"] and len(a["hands"]) == len(b["hands"])
            for ha, hb in zip(a["hands"], b["hands"]):
                assert (ha["c"], ha["v"], ha["conf"], ha["id"], ha["side"]) == (hb["c"], hb["v"], hb["conf"], hb["id"], hb["side"])
                assert ha["j"][:3] == hb["j"][:3], "the wrist is where it was"


# --------------------------------------------------------------------------- 1. the hand's confidence


def test_as_recorded_the_pinching_hand_was_under_the_floor_and_now_it_carries_the_models_score(recorded, judged):
    then = _hands(recorded["pinches"])
    assert len(then) == 196
    # The symptom: every one of these frames was sent with the hand under 0.5, so the machine ignored the hand.
    assert all(h["conf"] < MIN_HAND_CONF for h in then)
    # ...and every one was the model's score halved: doubled, they are 0.94 to 1.00.
    assert min(h["conf"] * 2 for h in then) > 0.9

    now = _hands(judged[0]["pinches"])
    assert len(now) == len(then)
    assert all(h["conf"] >= MIN_HAND_CONF for h in now)
    for was, n in zip(then, now):
        assert n["conf"] == pytest.approx(min(1.0, was["conf"] * 2), abs=1e-4), "the model's own score, untouched by lifting"


def test_hand_confidence_is_at_or_over_the_floor_in_every_frame_the_model_saw_the_hand(judged):
    for name, frames in judged[0].items():
        confs = [h["conf"] for h in _hands(frames)]
        assert confs and min(confs) >= MIN_HAND_CONF, name


# --------------------------------------------------------------------------- 2. the fingertips during a pinch


def test_as_recorded_a_real_pinch_was_not_believed_and_now_it_is(recorded, judged):
    then = [h for h in _hands(recorded["pinches"]) if _together(h)]
    assert len(then) >= 60, "the excerpt really holds two pinches"
    assert sum(_tips(h) >= MIN_TIP_CONF for h in then) == 0, "the symptom: not one frame of either pinch had believable tips"
    assert {round(_tips(h), 2) for h in then} == {0.2}, "each was CONF_BONE_FAIL, from a reference learned in the first 90 frames"

    now = [h for h in _hands(judged[0]["pinches"]) if _together(h)]
    assert len(now) == len(then)
    believed = sum(_tips(h) >= MIN_TIP_CONF for h in now)
    assert believed / len(now) >= 0.97, f"{believed} of {len(now)} pinch frames have both tips at or over {MIN_TIP_CONF}"
    # And what they say is true: the tips' depth was not measured in a pinch, so they say "model depth", not "measured".
    assert all(_tips(h) <= lift.CONF_MODEL_DEPTH + 1e-6 for h in now if not (h["depth_valid"][THUMB_TIP] and h["depth_valid"][INDEX_TIP]))


def test_a_failed_bone_no_longer_marks_the_whole_frame(recorded, judged):
    then = _hands(recorded["pinches"])
    assert all(max(h["joint_conf"]) <= 0.5 for h in then), "as recorded: every joint of every frame capped at 0.5"
    now = _hands(judged[0]["pinches"])
    measured_and_trusted = sum(sum(1 for c, v in zip(h["joint_conf"], h["depth_valid"]) if v and c == lift.CONF_MEASURED) for h in now)
    measured = sum(sum(h["depth_valid"]) for h in now)
    assert measured_and_trusted / measured > 0.9, "a joint whose depth was measured says so, unless its own bone failed"
    lowered = sum(sum(1 for c in h["joint_conf"] if c <= lift.CONF_BONE_FAIL + 1e-6) for h in now)
    assert lowered / (21 * len(now)) < 0.08, "and a failed bone lowers a few joints, not 21"


# --------------------------------------------------------------------------- 3. the hand's size


def test_as_recorded_size_was_frozen_then_garbage_and_now_it_is_a_ruler(recorded, judged):
    # Frozen: one value for the whole of both pinches, because no frame passed the check to update it.
    assert len({h["size_m"] for h in _hands(recorded["pinches"])}) == 1
    # Garbage: the false detection's own 38 to 39 mm was sent as a hand's size.
    assert min(h["size_m"] for h in _hands(recorded["ghost"])) < 0.05

    sizes = {name: [h["size_m"] for h in _hands(frames)] for name, frames in judged[0].items()}
    for name, values in sizes.items():
        assert min(values) >= wire_bounds.SIZE_MIN_M and max(values) <= wire_bounds.SIZE_MAX_M, name
    # Once the open hand has been seen it is one ruler for the session: within 3 mm, whatever the hand does.
    later = sizes["pinches"] + sizes["ghost"]
    assert max(later) - min(later) < 0.003 and 0.185 < float(np.median(later)) < 0.205
    # While this hand's own frames swing by pose: that is what must NOT reach `size_m`.
    own = [_own_size(h) for h in _hands(judged[0]["pinches"])]
    assert max(own) - min(own) > 0.04
    learned = judged[1]["learned"]["right"]
    assert learned["size_settled"] and learned["reference_frames"] >= 90


def test_while_the_size_is_settling_confidence_says_so_and_stops_saying_so(judged):
    first = judged[0]["open-still"]
    early = _hands(first[:10])
    assert all(max(h["joint_conf"]) == pytest.approx(lift.CONF_MEASURED * SIZE_SETTLING_FACTOR, abs=1e-4) for h in early)
    assert all(wire_bounds.SIZE_MIN_M <= h["size_m"] <= wire_bounds.SIZE_MAX_M for h in early), "provisional, and still a hand's size"
    assert all(min(h["joint_conf"]) >= MIN_TIP_CONF for h in early), "settling is said mildly: it does not switch the hand off"
    late = _hands(first[-10:])
    assert all(max(h["joint_conf"]) == pytest.approx(lift.CONF_MEASURED, abs=1e-4) for h in late)


# --------------------------------------------------------------------------- 4. nothing SkynetOS would refuse


def test_as_recorded_skynetos_could_not_take_these_frames_as_sent_and_now_it_takes_every_one(recorded, judged):
    # The mirror of packages/shared/hand-frame-parse.ts (wire_bounds.py; tests/test_wire_bounds.py holds the two together).
    lossy = [f for f in recorded["ghost"] if wire_bounds.frame_losses(f)]
    assert len(lossy) >= 30, "the symptom: most of these two-hand frames held a hand the sanitiser will not take"
    assert {why.split(".", 1)[1] for f in lossy for why in wire_bounds.frame_losses(f)} == {"size_m<min"}
    # On the day, one such hand voided its frame: each of these was refused WHOLE, the real hand included,
    # and the control machine read the run of them as a silent daemon. (The sanitiser now drops only the hand.)
    assert all(len(f["hands"]) == 2 and len(wire_bounds.frame_drops(f)) == 1 for f in lossy)

    for name, frames in judged[0].items():
        for f in frames:
            assert wire_bounds.frame_losses(f) == [], f"{name} seq {f['seq']}: nothing refused, nothing dropped"


def test_what_is_not_a_hand_is_left_out_and_counted_and_the_real_hand_stays(recorded, judged):
    then, now = recorded["ghost"], judged[0]["ghost"]
    assert len(now) == len(then), "every frame still goes"
    false_hands = sum(1 for h in _hands(then) if _own_size(h) < 0.07)
    assert false_hands >= 40
    assert judged[1]["left_out"] == {"perception:not-hand-sized": false_hands}, "counted, with the reason"
    assert len(_hands(now)) == len(_hands(then)) - false_hands
    for f in now:
        assert len(f["hands"]) >= 1, "the real hand is in every one of these frames"
        assert all(0.13 < _own_size(h) < 0.30 and h["conf"] >= MIN_HAND_CONF for h in f["hands"])


# --------------------------------------------------------------------------- 5. the bone reference


def test_the_reference_is_learned_from_the_open_hand_bone_by_bone(judged):
    learned = judged[1]["learned"]["right"]
    bones = np.asarray([np.nan if v is None else v for v in learned["bones_mm"]], dtype=np.float64)
    assert learned["bones_armed"] == int(np.isfinite(bones).sum()) >= 15
    # The three fingertips whose depth the lift never measured in this session have no reference, and are not judged
    # against a guess. (That the lift never measures them on an open hand is its own finding: see the README.)
    for bone in ((7, 8), (11, 12), (15, 16)):
        assert not np.isfinite(bones[lift.BONES.index(bone)])
    # What it did learn is a hand: knuckle bones 65 to 100 mm from the wrist, finger bones 15 to 45 mm.
    for b, (parent, _child) in enumerate(lift.BONES):
        if np.isfinite(bones[b]):
            assert (65 < bones[b] < 100) if parent == 0 and b != 0 else (15 < bones[b] < 50), (b, bones[b])


def test_measured_bones_of_a_real_hand_stay_inside_the_tolerance_whatever_the_pose(recorded, judged):
    """The number BONE_TOLERANCE rests on: a bone whose two ends are both measured, against the learned reference."""
    learned = judged[1]["learned"]["right"]
    ref = np.asarray([np.nan if v is None else v for v in learned["bones_mm"]], dtype=np.float64) / 1e3
    parent = np.array([b[0] for b in lift.BONES])
    child = np.array([b[1] for b in lift.BONES])
    ratios = []
    for h in _hands(recorded["open-still"]) + _hands(recorded["pinches"]):
        j, v = np.asarray(h["joints"]), np.asarray(h["depth_valid"])
        both = v[parent] & v[child] & np.isfinite(ref)
        ratios.extend((np.linalg.norm(j[child] - j[parent], axis=1)[both] / ref[both]).tolist())
    ratios = np.asarray(ratios)
    assert ratios.size > 2500
    over = float((ratios > 1 + lift.BONE_TOLERANCE).mean())
    print(f"\nMEASURED on the session: {ratios.size} bones with both ends measured, ratio to the learned reference "
          f"p1 {np.percentile(ratios, 1):.2f} p50 {np.median(ratios):.2f} p99 {np.percentile(ratios, 99):.2f}; "
          f"over {1 + lift.BONE_TOLERANCE:.2f} in {over * 100:.2f} %")
    assert over < 0.01 and np.percentile(ratios, 99) < 1 + lift.BONE_TOLERANCE


# --------------------------------------------------------------------------- the analysis tool, on the same data


def test_the_analysis_tool_finds_each_symptom_in_the_recording_and_none_after(recorded, judged):
    before = A.Report("as recorded")
    for name in ("open-still", "pinches", "ghost"):
        for f in recorded[name]:
            before.add(f)
    fb = before.figures()
    assert fb["refused_frames"] >= 30 and set(fb["refusal_fields"]) == {"size_m<min"}
    assert fb["hand_conf"]["under_floor_pct"] > 50
    # The pinch figures are read off the pinching excerpt alone: the false detection in the third has "tips together" too.
    pinching = A.Report("the two pinches, as recorded")
    for f in recorded["pinches"]:
        pinching.add(f)
    fp = pinching.figures()["pinch"]
    assert fp["together_frames"] >= 60 and fp["together_tips_believed_pct"] == 0 and fp["together_hand_believed_pct"] == 0
    capped = fb["conf_constants_pct"]["0.5 (the frame-wide cap, until 2026-11-30)"] + fb["conf_constants_pct"]["CONF_BONE_FAIL"]
    assert capped > 50, "over half of every joint confidence sent in these excerpts was the frame-wide cap or a failed bone"
    assert fb["size"]["outside_sanitiser_pct"] > 5
    text = before.text()
    for line in ("-- sanitiser", "-- hand.conf", "-- joint_conf and depth_valid per joint", "-- size_m", "-- the 20 bones", "-- pinch"):
        assert line in text

    after = A.Report("rechecked")
    for name in ("open-still", "pinches", "ghost"):
        for f in judged[0][name]:
            after.add(f)
    fa = after.figures()
    assert fa["refused_frames"] == 0 and fa["hand_conf"]["under_floor_pct"] == 0
    assert fa["pinch"]["together_tips_believed_pct"] >= 97 and fa["pinch"]["together_hand_believed_pct"] == 100
    assert fa["size"]["outside_sanitiser_pct"] == 0 and fa["size"]["outside_human_pct"] == 0
    assert fa["conf_constants_pct"]["0.5 (the frame-wide cap, until 2026-11-30)"] == 0
    assert "left out" in A.notes_text(judged[1])


def test_rejudging_is_refused_for_joints_that_are_not_in_the_camera_frame(recorded):
    desk = dict(recorded["open-still"][0], frame="desk")
    with pytest.raises(SystemExit):
        list(A.recheck([desk]))


def test_one_lifter_judges_a_hand_the_same_live_and_from_what_was_sent(recorded):
    """`rejudge` is the same code path as a live lift after the lift itself: same confidence for the same joints."""
    lifter = HandLifter()
    h = recorded["open-still"][0]["hands"][0]
    obs, lifted = lifter.rejudge(h["joints"], h["depth_valid"], h["palm"], h["image"], h["side"], 0.97)
    assert obs is not None and obs.conf == pytest.approx(0.97)
    expected = lift.joint_confidence(np.asarray(h["depth_valid"]), anchor_ok=True, has_model_depth=True)
    assert np.allclose(obs.joint_conf, expected * SIZE_SETTLING_FACTOR)
    assert not lifted.bones_checked and lifted.bones_ok, "nothing is judged before a reference exists"
