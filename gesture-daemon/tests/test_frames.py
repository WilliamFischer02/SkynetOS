"""frames.py mirrors packages/shared/hand-frame.ts: the fixtures, and the TypeScript file itself, say so."""
from __future__ import annotations

import json
import math
import re
from dataclasses import fields

import numpy as np
import pytest

from conftest import FIXTURES, HAND_FRAME_TS, load_fixture
from gesture_daemon import DEFAULT_PORT, DEFAULT_WATCH_PORT, HAND_FRAME_VERSION
from gesture_daemon import frames as F

FIXTURE_NAMES = ("hello", "frame-two-hands", "frame-empty-presence", "status", "check")


@pytest.mark.parametrize("name", FIXTURE_NAMES)
def test_fixture_parses_and_encodes_back_to_itself(name):
    obj = load_fixture(name)
    msg = F.parse_message(obj)
    again = json.loads(F.encode(msg))
    assert again == obj, f"{name}: encode(parse(x)) is not x"
    # Same keys in the same order as the fixture: the encoder writes the contract's order.
    assert list(again.keys()) == list(obj.keys())


REQUEST_FIXTURES = ("request-haptic", "request-watch")


def test_fixture_set_is_exactly_the_eight_both_sides_read():
    # five messages, two requests, and the token and nonce behind hello.json's proof
    assert sorted(p.stem for p in FIXTURES.glob("*.json")) == sorted(FIXTURE_NAMES + REQUEST_FIXTURES + ("hello.proof",))


def test_the_two_request_fixtures_are_requests_the_daemon_accepts():
    haptic = F.parse_request((FIXTURES / "request-haptic.json").read_text(encoding="utf-8"))
    assert haptic == F.Request("haptic", pattern="double", strength=220)
    watch = F.parse_request((FIXTURES / "request-watch.json").read_text(encoding="utf-8"))
    assert watch == F.Request("watch", wrist="right", buttons="body")
    for name in REQUEST_FIXTURES:                                    # and they are not daemon messages
        with pytest.raises(F.WireError):
            F.parse_message(load_fixture(name))


def test_two_hand_fixture_has_21_long_arrays_and_plausible_metres():
    frame = F.parse_message(load_fixture("frame-two-hands"))
    assert isinstance(frame, F.HandFrame) and len(frame.hands) == 2
    for hand in frame.hands:
        assert len(hand.joints) == len(hand.joint_conf) == len(hand.depth_valid) == len(hand.image) == 21
        z = [j[2] for j in hand.joints]
        assert 0.2 < min(z) and max(z) < 1.0                      # a hand at a desk, in metres
        assert 0.15 < hand.size_m < 0.23
        assert abs(math.sqrt(sum(c * c for c in hand.palm_normal)) - 1.0) < 1e-3
        assert all(0.0 <= u <= 1.0 and 0.0 <= v <= 1.0 for u, v in hand.image)
    assert frame.watch is not None and frame.watch.pinch_p is None
    assert abs(math.sqrt(sum(c * c for c in frame.watch.quat)) - 1.0) < 1e-3
    assert frame.t_emit_ns >= frame.t_capture_ns


def test_empty_presence_fixture_is_a_coast_frame():
    frame = F.parse_message(load_fixture("frame-empty-presence"))
    assert frame.presence is True and frame.hands == [] and frame.watch is None and frame.frame == "desk"


def test_check_fixture_numbers_lines_1_to_8_and_never_ticks_without_a_value():
    check = F.parse_message(load_fixture("check"))
    assert [ln.n for ln in check.lines] == list(range(1, 9))
    assert all(ln.value for ln in check.lines)
    assert all(ln.say for ln in check.lines if ln.state == "fail")
    assert all(ln.state != "fail" for ln in check.lines if ln.id.startswith("watch"))


# --------------------------------------------------------------------------- the TypeScript file itself


def _ts_interface_fields(source: str, name: str) -> list[str]:
    m = re.search(r"export interface " + name + r" \{(.*?)\n\}", source, re.S)
    assert m, f"interface {name} not found in hand-frame.ts"
    body = re.sub(r"/\*\*.*?\*/", "", m.group(1), flags=re.S)
    return re.findall(r"^\s{2}(\w+)\??:", body, re.M)


@pytest.mark.parametrize("ts_name, py_names", [
    ("FrameHand", [f.name for f in fields(F.FrameHand)]),
    ("FrameWatch", [f.name for f in fields(F.FrameWatch)]),
    ("HandFrame", list(F.HandFrame.WIRE_ORDER)),
    ("DeviceInfo", [f.name for f in fields(F.DeviceInfo)]),
    ("DaemonHello", list(F.DaemonHello.WIRE_ORDER)),
    ("DaemonStatus", list(F.DaemonStatus.WIRE_ORDER)),
    ("CheckLine", [f.name for f in fields(F.CheckLine)]),
    ("DaemonCheck", list(F.DaemonCheck.WIRE_ORDER)),
    ("DaemonPong", list(F.DaemonPong.WIRE_ORDER)),
    ("DaemonCalibration", [f.name for f in fields(F.DaemonCalibration)]),
])
def test_field_names_and_order_match_hand_frame_ts(ts_name, py_names):
    if not HAND_FRAME_TS.is_file():
        pytest.skip("packages/shared/hand-frame.ts is not in this checkout")
    ts = _ts_interface_fields(HAND_FRAME_TS.read_text(encoding="utf-8"), ts_name)
    assert py_names == ts, f"{ts_name}: frames.py has {py_names}, hand-frame.ts has {ts}"


def test_constants_and_request_set_match_hand_frame_ts():
    if not HAND_FRAME_TS.is_file():
        pytest.skip("packages/shared/hand-frame.ts is not in this checkout")
    src = HAND_FRAME_TS.read_text(encoding="utf-8")
    assert int(re.search(r"HAND_FRAME_VERSION = (\d+)", src).group(1)) == HAND_FRAME_VERSION
    assert int(re.search(r"GESTURE_DAEMON_PORT = (\d+)", src).group(1)) == DEFAULT_PORT
    assert int(re.search(r"GESTURE_WATCH_PORT = (\d+)", src).group(1)) == DEFAULT_WATCH_PORT
    request = src[src.index("export type DaemonRequest"):src.index("export interface DaemonCalibration")]
    assert sorted(re.findall(r"\{ type: '(\w+)'", request)) == sorted(F.REQUEST_TYPES)
    status_watch = re.search(r"watch: \{ (rate_hz.*?) \} \| null;", src).group(1)
    assert re.findall(r"(\w+):", status_watch) == [f.name for f in fields(F.StatusWatch)]
    model = re.search(r"model: \{ (name.*?) \} \| null;", src).group(1)
    assert re.findall(r"(\w+):", model) == [f.name for f in fields(F.ModelInfo)]


# --------------------------------------------------------------------------- the encoder's rules


def _hand(**over) -> F.FrameHand:
    base = dict(id=1, side="right", watch=False, conf=0.9, joints=np.zeros((21, 3)), joint_conf=np.ones(21),
                depth_valid=np.ones(21, dtype=bool), image=np.zeros((21, 2)), palm=np.zeros(3),
                palm_normal=np.array([0.0, 0.0, -1.0]), size_m=0.19)
    base.update(over)
    return F.FrameHand(**base)


def test_encode_takes_numpy_and_emits_plain_json_with_integer_stamps():
    frame = F.HandFrame(seq=7, device="synthetic", t_capture_ns=np.int64(123456789), t_emit_ns=123999999, fps=59.94,
                        frame="camera", presence=True, hands=[_hand()], watch=None)
    obj = json.loads(F.encode(frame))
    assert obj["type"] == "frame" and obj["v"] == 1
    assert isinstance(obj["t_capture_ns"], int) and isinstance(obj["seq"], int)
    assert obj["hands"][0]["depth_valid"] == [True] * 21
    F.parse_message(obj)                                           # and it is a valid message


def test_encode_refuses_nan_and_infinity():
    bad = np.zeros((21, 3))
    bad[4, 1] = np.nan
    frame = F.HandFrame(seq=1, device="x", t_capture_ns=1, t_emit_ns=2, fps=60.0, frame="camera", presence=True,
                        hands=[_hand(joints=bad)])
    with pytest.raises(ValueError):
        F.encode(frame)
    with pytest.raises(ValueError):
        F.encode(F.HandFrame(seq=1, device="x", t_capture_ns=1, t_emit_ns=2, fps=float("inf"), frame="camera", presence=False))


@pytest.mark.parametrize("mutate", [
    lambda o: o["hands"][0]["joints"].pop(),                       # 20 joints
    lambda o: o["hands"][0].__setitem__("side", "both"),
    lambda o: o.__setitem__("frame", "screen"),
    lambda o: o.__setitem__("v", 2),
    lambda o: o.__setitem__("seq", 1.5),
    lambda o: o.__setitem__("extra", 1),
    lambda o: o.pop("presence"),
    lambda o: o["hands"][0]["depth_valid"].__setitem__(0, 1),      # a number is not a boolean
])
def test_parse_is_strict(mutate):
    obj = load_fixture("frame-two-hands")
    mutate(obj)
    with pytest.raises(F.WireError):
        F.parse_message(obj)


# --------------------------------------------------------------------------- requests: a closed set


IDENTITY = {"rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "translation": [0, 0, 0], "box": [0.2, 0.15, 0.15], "desk_y": -0.2,
            "keyboard": None, "hand_size_m": {"left": None, "right": 0.19}}


def test_the_five_requests_parse():
    assert F.parse_request('{"type":"ping","id":7,"t_client_ms":12.5}') == F.Request("ping", id=7, t_client_ms=12.5)
    assert F.parse_request('{"type":"check"}').type == "check"
    assert F.parse_request('{"type":"mode","mode":"idle"}').mode == "idle"
    assert F.parse_request('{"type":"haptic","pattern":"double"}') == F.Request("haptic", pattern="double", strength=None)
    assert F.parse_request('{"type":"haptic","pattern":"tick","strength":1}').strength == 1
    assert F.parse_request('{"type":"haptic","pattern":"long","strength":255}').strength == 255
    assert F.parse_request('{"type":"watch","wrist":"left","buttons":"hand"}') == F.Request("watch", wrist="left", buttons="hand")
    assert F.parse_request('{"type":"calibration","calibration":null}').calibration is None
    cal = F.parse_request(json.dumps({"type": "calibration", "calibration": IDENTITY})).calibration
    assert cal.box == [0.2, 0.15, 0.15] and cal.keyboard is None


@pytest.mark.parametrize("text", [
    '{"type":"move","x":1,"y":2}', '{"type":"click"}', '{"type":"key","key":"a"}', '{"type":"mode","mode":"turbo"}',
    '{"type":"haptic","pattern":"buzz"}', '{"type":"ping"}', '{"type":"ping","id":"1","t_client_ms":0}',
    '{"type":"haptic","pattern":"tick","strength":0}', '{"type":"haptic","pattern":"tick","strength":256}',
    '{"type":"haptic","pattern":"tick","strength":120.5}', '{"type":"haptic","pattern":"tick","strength":"loud"}',
    '{"type":"haptic","pattern":"tick","strength":true}', '{"type":"haptic","pattern":"tick","volume":9}',
    '{"type":"watch","wrist":"right"}', '{"type":"watch","wrist":"both","buttons":"body"}',
    '{"type":"watch","wrist":"right","buttons":"elbow"}', '{"type":"watch","wrist":"right","buttons":"body","x":1}',
    '{"type":"check","now":true}', "not json", "[]", "42", '{"no":"type"}', b'{"type":"check"}',
])
def test_anything_else_is_not_a_request(text):
    assert F.parse_request(text) is None


def test_no_request_is_input():
    assert not {"move", "click", "button", "key", "wheel", "text", "input"} & set(F.REQUEST_TYPES)


def test_a_calibration_that_is_not_a_rotation_is_refused():
    skew = dict(IDENTITY, rotation=[1, 0.2, 0, 0, 1, 0, 0, 0, 1])
    assert F.parse_request(json.dumps({"type": "calibration", "calibration": skew})) is None
    mirror = dict(IDENTITY, rotation=[-1, 0, 0, 0, 1, 0, 0, 0, 1])
    assert F.parse_request(json.dumps({"type": "calibration", "calibration": mirror})) is None


def test_the_three_optional_calibration_fields_are_optional_and_checked():
    plain = F.DaemonCalibration.from_wire(IDENTITY)
    assert plain.bone_lengths_m is None and plain.depth_baseline is None and plain.watch_wrist is None
    assert plain.to_wire() == IDENTITY                              # absent stays absent: nothing is invented
    bones = [0.03 + 0.001 * i for i in range(20)]
    full = dict(IDENTITY, bone_lengths_m={"left": None, "right": bones}, depth_baseline=0.93, watch_wrist="left")
    cal = F.parse_request(json.dumps({"type": "calibration", "calibration": full})).calibration
    assert cal.bone_lengths_m == {"left": None, "right": bones} and cal.depth_baseline == 0.93 and cal.watch_wrist == "left"
    assert cal.to_wire() == full                                    # and it goes on to perception whole
    # null is the same as absent for the two that may be null
    nulls = F.DaemonCalibration.from_wire(dict(IDENTITY, depth_baseline=None, watch_wrist=None))
    assert nulls.depth_baseline is None and nulls.watch_wrist is None and nulls.to_wire() == IDENTITY


@pytest.mark.parametrize("bad", [
    {"bone_lengths_m": {"left": None, "right": [0.03] * 19}},       # 19 bones
    {"bone_lengths_m": {"left": None, "right": [0.03] * 19 + [0.0]}},
    {"bone_lengths_m": {"left": None, "right": [0.03] * 19 + [2.0]}},   # two metres is not a bone
    {"bone_lengths_m": {"right": [0.03] * 20}},                     # no left
    {"bone_lengths_m": [0.03] * 20},
    {"depth_baseline": 1.4}, {"depth_baseline": 0}, {"depth_baseline": "high"},
    {"watch_wrist": "both"}, {"watch_wrist": 1},
    {"watch_ankle": "left"},                                        # still a closed shape
])
def test_a_malformed_optional_field_refuses_the_whole_calibration(bad):
    assert F.parse_request(json.dumps({"type": "calibration", "calibration": dict(IDENTITY, **bad)})) is None


def test_bone_count_is_the_one_perception_uses():
    from gesture_daemon.perception.lift import BONES

    assert F.N_BONES == len(BONES) == 20


def test_calibration_gravity_is_desk_down_in_the_camera_frame():
    # Camera pitched down 30 degrees about its x axis: desk = R * camera with R = Rx(-30 deg) flipped to y-up.
    a = math.radians(30)
    r = np.array([[1, 0, 0], [0, -math.cos(a), -math.sin(a)], [0, math.sin(a), -math.cos(a)]])
    cal = F.DaemonCalibration.from_wire(dict(IDENTITY, rotation=r.reshape(-1).tolist()))
    g = cal.gravity_camera()
    assert np.allclose(g, [0, math.cos(a), math.sin(a)], atol=1e-9)
    assert np.allclose(r @ g, [0, -1, 0], atol=1e-9)               # gravity is straight down the desk's y
