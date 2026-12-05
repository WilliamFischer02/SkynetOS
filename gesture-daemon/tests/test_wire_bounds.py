"""
Nothing the daemon emits is outside what SkynetOS's sanitiser takes as sent (docs/13-GESTURE.md § Contract A).

THE BOUNDS BELOW ARE packages/shared/hand-frame-parse.ts's (`inspectHandFrame`, `checkedHand`).
`gesture_daemon/wire_bounds.py` mirrors them on this side of the socket; the first tests here read
the TypeScript file and fail when a constant differs, so a bound changed there is caught here. The
rest hold the daemon to them: a hand it cannot say inside those bounds is left out of `hands`, the
frame still goes, and the omission is counted.

Why it matters. Until 2026-11-30 the sanitiser refused a frame WHOLE for one bad number in one
hand, and a run of refused frames reads to the control machine as a silent daemon: a real session
lost 111 frames that way (tests/test_real_hand.py has them). The sanitiser was changed that day to
drop only the hand. The daemon still must not send it: a hand dropped over there is dropped without
a word, and a hand left out here is counted, with its reason.
"""
from __future__ import annotations

import copy
import re

import numpy as np
import pytest

from conftest import REPO, load_fixture
from gesture_daemon import check as C
from gesture_daemon import frames as F
from gesture_daemon import wire_bounds as W
from gesture_daemon.oracle import OraclePerception
from gesture_daemon.sources.synthetic import SyntheticSource
from gesture_daemon.types import HandObs
from test_core_pipeline import run

HAND_FRAME_PARSE_TS = REPO / "packages" / "shared" / "hand-frame-parse.ts"


def _ts() -> str:
    if not HAND_FRAME_PARSE_TS.is_file():
        pytest.skip("packages/shared/hand-frame-parse.ts is not in this checkout")
    return HAND_FRAME_PARSE_TS.read_text(encoding="utf-8")


# --------------------------------------------------------------------------- the mirror is the sanitiser's


@pytest.mark.parametrize("name, mirrored", [
    ("JOINT_COUNT", W.JOINT_COUNT), ("MAX_METRES", W.MAX_METRES), ("MIN_HAND_SIZE_M", W.MIN_HAND_SIZE_M),
    ("MAX_HAND_SIZE_M", W.MAX_HAND_SIZE_M), ("MAX_HANDS", W.MAX_HANDS), ("NORMAL_TOLERANCE", W.NORMAL_TOLERANCE),
    ("IMAGE_MIN", W.IMAGE_MIN), ("IMAGE_MAX", W.IMAGE_MAX), ("MAX_STRING", W.MAX_STRING),
    ("MAX_CHECK_TEXT", W.MAX_CHECK_TEXT), ("MAX_CHECK_LINES", W.MAX_CHECK_LINES),
])
def test_each_mirrored_constant_is_the_one_in_hand_frame_parse_ts(name, mirrored):
    m = re.search(r"^(?:export )?const " + name + r" = (-?[\d._]+);", _ts(), re.M)
    assert m, f"{name} is no longer a constant in hand-frame-parse.ts: wire_bounds.py mirrors something that moved"
    assert float(m.group(1).replace("_", "")) == float(mirrored), (
        f"hand-frame-parse.ts has {name} = {m.group(1)}, wire_bounds.py has {mirrored}: change wire_bounds.py to match")


@pytest.mark.parametrize("what, pattern, mirrored", [
    ("a confidence is accepted in", r"const share = .*?finite\(value, (-?[\d.]+), (-?[\d.]+)\)", (W.SHARE_MIN, W.SHARE_MAX)),
    ("a palm_normal component is within", r"function unitVec3.*?finite\(element, (-?[\d.]+), (-?[\d.]+)\)",
     (-W.NORMAL_COMPONENT_MAX, W.NORMAL_COMPONENT_MAX)),
    ("fps is clamped into", r"Math\.min\((\d+), Math\.max\((\d+), rawFps\)\)", (W.FPS_MAX, 0.0)),
    ("size_m is checked against", r"finite\(own\(o, 'size_m'\), (\w+), (\w+)\)", ("MIN_HAND_SIZE_M", "MAX_HAND_SIZE_M")),
    ("metres are checked against", r"const metres = .*?finite\(value, (-?\w+), (\w+)\)", ("-MAX_METRES", "MAX_METRES")),
    ("an image point is clamped into", r"Math\.min\((IMAGE_MAX), Math\.max\((IMAGE_MIN), n\)\)", ("IMAGE_MAX", "IMAGE_MIN")),
])
def test_the_bounds_written_inline_there_are_the_ones_mirrored_here(what, pattern, mirrored):
    m = re.search(pattern, _ts(), re.S)
    if not m:
        pytest.skip(f"hand-frame-parse.ts no longer writes '{what}' this way: re-point this test at how it does now")
    found = tuple(g if isinstance(want, str) else float(g) for g, want in zip(m.groups(), mirrored))
    assert found == mirrored, f"{what}: hand-frame-parse.ts {m.groups()}, wire_bounds.py {mirrored}"


def test_the_daemons_own_ranges_are_strictly_inside_the_sanitisers():
    assert W.MIN_HAND_SIZE_M < W.SIZE_MIN_M < W.SIZE_MAX_M < W.MAX_HAND_SIZE_M
    assert 0 < W.REACH_MAX_M < W.MAX_METRES


# --------------------------------------------------------------------------- the mirror says what the sanitiser would


def _broken(mutate) -> dict:
    frame = copy.deepcopy(load_fixture("frame-two-hands"))
    mutate(frame)
    return frame


def test_the_fixtures_both_sides_read_are_taken_as_sent():
    for name in ("frame-two-hands", "frame-empty-presence"):
        assert W.frame_losses(load_fixture(name)) == []


def test_a_bad_hand_is_dropped_and_its_frame_is_kept_and_each_way_of_being_bad_is_named():
    def dropped(mutate) -> list[str]:
        frame = _broken(mutate)
        assert W.frame_refusals(frame) == [], "the frame itself stands: it says the daemon is alive, and carries presence"
        return W.frame_drops(frame)

    assert dropped(lambda f: f["hands"][0].__setitem__("size_m", 0.039)) == ["hands[0].size_m<min"]      # 2026-11-30, recording A
    assert dropped(lambda f: f["hands"][1].__setitem__("size_m", 0.552)) == ["hands[1].size_m>max"]      # 2026-11-30, recording B
    assert dropped(lambda f: f["hands"][0].__setitem__("size_m", 0.05)) == [] and dropped(lambda f: f["hands"][0].__setitem__("size_m", 0.4)) == []
    assert dropped(lambda f: f["hands"][0]["joints"][4].__setitem__(2, 10.01)) == ["hands[0].joints:range"]
    assert dropped(lambda f: f["hands"][0]["joints"][4].__setitem__(2, float("nan"))) == ["hands[0].joints:not-finite"]
    assert dropped(lambda f: f["hands"][0]["joints"].pop()) == ["hands[0].joints"]
    assert dropped(lambda f: f["hands"][0].__setitem__("palm_normal", [0.0, 0.0, -0.85])) == ["hands[0].palm_normal:length"]
    assert dropped(lambda f: f["hands"][0].__setitem__("palm_normal", [0.0, 0.0, -1.09])) == []
    assert dropped(lambda f: f["hands"][0].__setitem__("conf", 1.02)) == ["hands[0].conf:range"]
    assert dropped(lambda f: f["hands"][0].__setitem__("conf", 1.005)) == [], "a model may say 1.0000001: clamped there, not dropped"
    assert dropped(lambda f: f["hands"][0]["joint_conf"].__setitem__(8, -0.5)) == ["hands[0].joint_conf:range"]
    assert dropped(lambda f: f["hands"][0]["depth_valid"].__setitem__(0, 1)) == ["hands[0].depth_valid"]
    assert dropped(lambda f: f["hands"][0]["image"][0].__setitem__(0, float("inf"))) == ["hands[0].image:not-finite"]
    # Two hands under one id: neither can be said to be the one that was pointing, so both go.
    assert dropped(lambda f: f["hands"][1].__setitem__("id", f["hands"][0]["id"])) == ["hands[0].id:duplicate", "hands[1].id:duplicate"]


def test_what_the_sanitiser_clamps_is_not_a_loss_and_what_voids_a_frame_is_the_frame_itself():
    far = _broken(lambda f: f["hands"][0]["image"][0].__setitem__(0, 2.6))
    assert W.frame_losses(far) == [] and W.hand_clamps(far["hands"][0]) == 1, "an image point out of range is clamped, and counted"
    assert W.frame_losses(_broken(lambda f: f.__setitem__("fps", 1001))) == [], "fps is clamped, never a refusal"
    watch = _broken(lambda f: f["watch"].__setitem__("gyro", [0, 0, 999]))
    assert W.frame_losses(watch) == [] and W.watch_dropped(watch), "a bad watch block is 'no watch': the watch never blocks a frame"
    assert not W.watch_dropped(load_fixture("frame-two-hands")) and not W.watch_dropped(load_fixture("frame-empty-presence"))

    assert W.frame_refusals(_broken(lambda f: f.__setitem__("fps", float("nan")))) == ["fps"]
    assert W.frame_refusals(_broken(lambda f: f.__setitem__("frame", "screen"))) == ["frame"]
    assert W.frame_refusals(_broken(lambda f: f.__setitem__("seq", 1.5))) == ["seq"]
    assert W.frame_refusals(_broken(lambda f: f.__setitem__("v", 2))) == ["v"]
    assert W.frame_refusals(_broken(lambda f: f.pop("presence"))) == ["presence"]
    assert W.frame_refusals(_broken(lambda f: f["hands"].extend(dict(f["hands"][0], id=10 + i) for i in range(3)))) == ["hands:too-many"]
    assert W.frame_refusals(_broken(lambda f: f.__setitem__("hands", None))) == ["hands"]
    assert W.frame_refusals(None) == ["frame:not-an-object"]


def _arrays(hand: dict) -> tuple:
    return (hand["conf"], np.array(hand["joints"]), np.array(hand["joint_conf"]), np.array(hand["image"]), np.array(hand["palm"]),
            np.array(hand["palm_normal"]), hand["size_m"])


@pytest.mark.parametrize("field, value, why, sanitiser_drops", [
    (None, None, None, False),
    ("size_m", 0.039, "size_m<min", True), ("size_m", 0.552, "size_m>max", True), ("size_m", float("nan"), "size_m", True),
    ("conf", 1.2, "conf:range", True), ("conf", float("inf"), "conf:range", True),
    ("palm", [0.0, 0.0, 12.0], "palm", True), ("palm_normal", [0.0, 0.0, -0.5], "palm_normal:length", True),
    ("palm_normal", [0.0, 0.0, 0.0], "palm_normal:length", True),
    ("joints", np.full((21, 3), 11.0), "joints:range", True), ("joints", np.zeros((20, 3)), "joints", True),
    ("joint_conf", np.full(21, 1.5), "joint_conf:range", True),
    # Where the daemon is STRICTER than the sanitiser, on purpose (wire_bounds.hand_fits says why):
    ("size_m", 0.139, "size_m<min", False), ("size_m", 0.296, "size_m>max", False), ("image", np.full((21, 2), 2.5), "image:range", False),
])
def test_the_array_check_the_pipeline_runs_refuses_everything_the_sanitiser_would_drop(field, value, why, sanitiser_drops):
    hand = copy.deepcopy(load_fixture("frame-two-hands")["hands"][0])
    if field is not None:
        hand[field] = value.tolist() if isinstance(value, np.ndarray) else value
    assert W.hand_fits(*_arrays(hand)) == why
    assert bool(W.hand_refusals(hand)) == sanitiser_drops
    if sanitiser_drops:
        assert why is not None, "nothing the sanitiser would drop gets past the daemon"


# --------------------------------------------------------------------------- the daemon keeps to them


class OddHands(OraclePerception):
    """The synthetic oracle's hands, and beside each a copy that is wrong in one way a real lift has been wrong."""

    WAYS = ("tiny", "huge", "far", "flat-normal", "off-picture")

    def process(self, capture):
        result = super().process(capture)
        odd = []
        for i, h in enumerate(result.hands):
            way = self.WAYS[(capture.seq + i) % len(self.WAYS)]
            bad = HandObs(side=h.side, conf=h.conf, joints=h.joints + np.float32(0.3), joint_conf=h.joint_conf.copy(),
                          depth_valid=h.depth_valid.copy(), image=h.image.copy(), palm=h.palm + np.float32(0.3),
                          palm_normal=h.palm_normal.copy(), size_m=h.size_m)
            if way == "tiny":
                bad.size_m = 0.039
            elif way == "huge":
                bad.size_m = 0.552
            elif way == "far":
                bad.joints = bad.joints + np.float32(40.0)
            elif way == "flat-normal":
                bad.palm_normal = np.zeros(3, dtype=np.float32)
            elif way == "off-picture":
                bad.image = bad.image + np.float32(5.0)
            odd.append(bad)
        result.hands = result.hands + odd
        return result


def test_a_hand_the_sanitiser_would_not_take_is_left_out_the_frame_still_goes_and_it_is_counted(capsys):
    src = SyntheticSource(fps=60.0)
    p, sink = run(src, OddHands(src))
    try:
        frames = sink.wait_for(60)
        p.status()                                                   # the status second ends: its figures are taken
    finally:
        p.stop()
    with_hands = [f for f in frames if f["hands"]]
    assert len(with_hands) >= 30, "the good hands still go out"
    for f in frames:
        assert W.frame_losses(f) == [], f"seq {f['seq']}: SkynetOS would have refused it or dropped a hand from it"
        assert all(W.hand_clamps(h) == 0 for h in f["hands"])
        F.parse_message(f)
    seqs = [f["seq"] for f in frames]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs), "no frame was withheld because of a bad hand in it"
    good_hands = sum(len(f["hands"]) for f in frames)
    assert p.hands_omitted_total >= good_hands > 0, "every odd copy was left out, one for each good hand"
    assert set(p.omitted_why) <= {"size_m<min", "size_m>max", "joints:range", "palm_normal:length", "image:range"}
    assert len(p.omitted_why) >= 4 and sum(p.omitted_why.values()) == p.hands_omitted_total == p.bad_hands
    assert p.omitted_last_second > 0, "and the status second knows how many"
    said = capsys.readouterr().err
    assert "left out of frames" in said and "size_m<min" in said, "said on stderr with the status second"


def test_an_ordinary_run_emits_nothing_outside_the_bounds_and_omits_nothing():
    src = SyntheticSource(fps=60.0)
    p, sink = run(src)
    try:
        frames = sink.wait_for(90)
        p.status()
    finally:
        p.stop()
    assert sum(len(f["hands"]) for f in frames) >= 60
    assert all(W.frame_losses(f) == [] for f in frames)
    assert p.hands_omitted_total == 0 and p.omitted_last_second == 0 and p.omitted_why == {}


def test_perceptions_own_omissions_reach_the_same_count():
    class Counting(OraclePerception):
        omitted = 0
        omitted_why: dict = {}

        def process(self, capture):
            result = super().process(capture)
            if result.hands:
                result.hands = result.hands[1:]                      # as HandLifter does: not in `hands`, and counted
                type(self).omitted += 1
                type(self).omitted_why = {"not-hand-sized": type(self).omitted}
            return result

    src = SyntheticSource(fps=60.0)
    p, sink = run(src, Counting(src))
    try:
        sink.wait_for(40)
    finally:
        p.stop()
    assert p.hands_omitted_total == Counting.omitted > 0
    assert p.omitted_why == {"perception:not-hand-sized": Counting.omitted} and p.bad_hands == 0


def test_a_check_line_goes_whole_up_to_the_sanitisers_bound_and_is_cut_to_it_past_that():
    """
    2026-12-04, William's first check on the real camera: line 3 came to about 525 characters, the
    sanitiser took 512 for every string, refused the whole answer for it, and main said the daemon
    "did not answer the systems check in time" while it streamed at 60 fps. The bound for a check
    line is now MAX_CHECK_TEXT on both sides, and the daemon never sends past it.
    """
    from gesture_daemon.pipeline import RateSample
    from gesture_daemon.sources.base import StreamInfo
    from gesture_daemon.sources.orbbec import firmware_note

    streams = [StreamInfo("color", 640, 480, 60, "RGB"), StreamInfo("depth", 848, 480, 60, "Y16", "hardware-aligned to colour"),
               StreamInfo("ir", 848, 480, 60, "Y8", "left, not aligned")]
    described = (", ".join(s.describe() for s in streams)
                 + "; camera clock agrees with arrival: 16.67 ms steps, jitter 0.21 ms, drift +12 ppm over 15.0 s; "
                 + firmware_note("1.4.60") + "; dot-free infrared (laser interleave) is offered by this device; not enabled; "
                 + "colour exposure fixed at 156 (auto chose 312, one frame allows 166); depth exposure left on auto")
    real = C.line_camera_streams(True, 60.0, RateSample(1.0, 59.9, 59.9, 59.9, 59.9, 100), True, described)
    assert W.MAX_STRING < len(real.value) < W.MAX_CHECK_TEXT
    assert real.to_wire()["value"] == real.value, "a line inside the bound goes as it was written"

    over = F.CheckLine(3, "camera-streams", "fail", "x" * (W.MAX_CHECK_TEXT + 40), "y" * (W.MAX_CHECK_TEXT + 1))
    wire = over.to_wire()
    assert W.utf16_len(wire["value"]) == W.MAX_CHECK_TEXT and wire["value"].endswith("…")
    assert W.utf16_len(wire["say"]) == W.MAX_CHECK_TEXT and wire["say"].endswith("…")
    F.CheckLine.from_wire(wire)
    with pytest.raises(F.WireError):
        F.CheckLine.from_wire(dict(wire, value="x" * (W.MAX_CHECK_TEXT + 1)))

    # SkynetOS counts UTF-16 code units (JavaScript's `length`): a character outside the BMP is two.
    wide = "\U0001F4F7" * W.MAX_CHECK_TEXT
    cut = F.CheckLine(2, "camera-link", "fail", wide).to_wire()["value"]
    assert W.utf16_len(cut) <= W.MAX_CHECK_TEXT and cut.endswith("…") and "\ud83d" not in cut
    assert W.utf16_len("\U0001F4F7") == 2 and W.clamp_check_text("ok") == "ok"


def test_the_systems_check_says_how_many_hands_were_left_out_and_nothing_when_none_were():
    model = F.ModelInfo(name="mediapipe-hand-landmarker", runtime="cpu", warm_ms=9.0)
    quiet = C.line_model("orbbec", model, None, [9.0], label="mediapipe", timed_ms=9.0)
    assert "left out" not in quiet.value
    one = C.line_model("orbbec", model, None, [9.0], label="mediapipe", timed_ms=9.0, omitted=1)
    many = C.line_model("orbbec", model, None, [9.0], label="mediapipe", timed_ms=9.0, omitted=118)
    assert one.state == many.state == "pass", "a hand left out is the daemon working, not a failed check"
    assert "1 hand left out of frames since start" in one.value and "118 hands left out of frames since start" in many.value
    F.CheckLine.from_wire(many.to_wire())                            # and it is still a line the wire accepts
