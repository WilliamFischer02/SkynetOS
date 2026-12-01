"""
Presence BEFORE a calibration: a room is not a hand.

Measured on the Gemini 335 on 2026-11-29 with nobody's hand in view and the middle of the frame
3.3 m away: `presence` was true in every one of 6,000 frames. The uncalibrated test was "something
between 0.2 and 1.0 m whose nearest part has a hand's area", and a room is full of such things.
The control machine coasts 300 ms on a loss while presence is true and lets go in 50 ms when it
is false, and the landmark model runs whenever presence is true; so an always-true presence cost a
quarter of a second on every loss and a search on every frame.

The default now: between 0.25 and 1.00 m from the lens, AND hand-shaped in metres (perception/
segment.py: silhouette at most 0.045 m^2, box at most 0.50 m long and at least 0.02 m thin, and
running off the picture's edge along at most 0.14 m).

Every scene here is a synthetic depth image, built in memory from millimetres. No picture is used.
"""
from __future__ import annotations

import numpy as np
import pytest

from gesture_daemon.oracle import depth_presence
from gesture_daemon.perception import segment as S
from gesture_daemon.perception.pipeline import Perception
from gesture_daemon.types import Capture, Intrinsics

W, H = 640, 480
#: The Gemini 335's own colour intrinsics at 640 x 480, as the camera reported them.
K = Intrinsics(fx=461.95, fy=462.00, cx=325.49, cy=238.85, width=W, height=H)
WALL_MM = 3300


def px(metres: float, depth_m: float) -> int:
    """How many pixels `metres` covers at `depth_m`."""
    return int(round(metres * K.fx / depth_m))


def room() -> np.ndarray:
    """A far wall, and nothing else: 3.3 m everywhere."""
    return np.full((H, W), WALL_MM, dtype=np.uint16)


def add_desk_edge(depth: np.ndarray) -> np.ndarray:
    """A desk running the width of the picture along its bottom edge: 0.5 m at the bottom row, receding to 1.4 m."""
    rows = np.arange(360, H)
    ramp = np.linspace(1400, 500, rows.size).astype(np.uint16)
    depth[360:, :] = ramp[:, None]
    return depth


def add_torso(depth: np.ndarray, at_m: float = 0.70) -> np.ndarray:
    """A torso 0.45 m wide and 0.55 m tall, 0.7 m away, coming down from the top of the picture."""
    w, h = px(0.45, at_m), px(0.55, at_m)
    x0 = (W - w) // 2
    depth[0:h, x0:x0 + w] = int(at_m * 1000)
    return depth


def add_shoulder(depth: np.ndarray, at_m: float = 0.70) -> np.ndarray:
    """Somebody half in the picture: a strip 0.10 m wide and 0.40 m tall down the left edge."""
    depth[40:40 + px(0.40, at_m), 0:px(0.10, at_m)] = int(at_m * 1000)
    return depth


def add_hand(depth: np.ndarray, at_m: float = 0.60, x0: int = 300, y0: int = 110) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    """An open hand's silhouette, 0.09 m wide and 0.19 m tall, clear of everything else."""
    w, h = px(0.09, at_m), px(0.19, at_m)
    depth[y0:y0 + h, x0:x0 + w] = int(at_m * 1000)
    return depth, (x0, y0, x0 + w, y0 + h)


def add_reaching_arm(depth: np.ndarray, at_m: float = 0.60) -> np.ndarray:
    """A hand with its forearm behind it, receding from 0.62 m at the wrist to 0.90 m where it leaves the picture."""
    depth, (x0, y0, x1, y1) = add_hand(depth, at_m, 300, 60)
    wrist_w = px(0.07, at_m)
    cx = (x0 + x1) // 2
    rows = np.arange(y1, H)
    ramp = np.linspace(620, 900, rows.size).astype(np.uint16)
    depth[y1:, cx - wrist_w // 2: cx + wrist_w // 2] = ramp[:, None]
    return depth


def seg(depth: np.ndarray) -> S.Segmentation:
    return S.segment(depth, K)


# --------------------------------------------------------------------------- what the default is


def test_the_default_is_a_near_volume_and_a_hand_shape_in_metres():
    v = S.Volume()
    assert (v.z_near_m, v.z_far_m) == (0.25, 1.00) and not v.calibrated
    assert S.DEFAULT_AREA_MAX_M2 == 0.045 and S.HAND_EXTENT_MAX_M == 0.50 and S.HAND_EXTENT_MIN_M == 0.02
    assert S.BORDER_CONTACT_MAX_M == 0.14
    assert S.HAND_AREA_MIN_M2 == 0.0025                             # 25 cm^2: below this it is noise, not a hand


# --------------------------------------------------------------------------- what must NOT count


def test_a_far_wall_is_not_presence():
    assert seg(room()).presence is False


def test_a_desk_edge_is_not_presence():
    desk = add_desk_edge(room())
    out = seg(desk)
    assert out.presence is False and out.blobs == []
    assert out.in_volume_share > 0.05                                # it IS inside the near volume: near is not enough
    # Why the old test said yes: the nearest 18 cm of that desk is a strip with a hand's AREA.
    strip = desk[desk <= 500 + int(S.SLAB_DEPTH_M * 1000)].astype(np.float64) / 1000.0
    area = float((strip ** 2).sum()) / (K.fx * K.fy)
    assert S.HAND_AREA_MIN_M2 <= area <= S.HAND_AREA_MAX_M2, f"the strip is {area:.3f} m^2"


def test_a_torso_at_70_cm_is_not_presence():
    out = seg(add_torso(room()))
    assert out.presence is False and out.blobs == []


def test_somebody_half_in_the_picture_is_not_presence():
    """0.04 m^2 and 0.40 m long: a hand with its forearm by area and by length. It is the EDGE that gives it away."""
    out = seg(add_shoulder(room()))
    assert out.presence is False


def test_a_whole_room_is_not_presence():
    out = seg(add_shoulder(add_torso(add_desk_edge(room()))))
    assert out.presence is False and out.blobs == []


# --------------------------------------------------------------------------- what MUST count


def test_a_hand_sized_blob_at_60_cm_is_presence():
    depth, box = add_hand(room())
    out = seg(depth)
    assert out.presence is True and len(out.blobs) == 1
    blob = out.blobs[0]
    assert blob.depth_m == pytest.approx(0.60, abs=0.005)
    assert 0.012 < blob.area_m2 < 0.022                              # 0.09 x 0.19 m is 0.017 m^2
    assert abs(blob.box.x0 - box[0]) <= 6 and abs(blob.box.y1 - box[3]) <= 6


def test_the_hand_still_counts_in_the_room_and_only_the_hand():
    depth, box = add_hand(add_shoulder(add_torso(add_desk_edge(room()), at_m=0.95)), x0=520, y0=150)
    out = seg(depth)
    assert out.presence is True and len(out.blobs) == 1
    assert out.blobs[0].box.x0 >= box[0] - 6 and out.blobs[0].box.x1 <= box[2] + 6


def test_a_hand_reaching_in_with_its_forearm_behind_it_is_presence():
    out = seg(add_reaching_arm(room()))
    assert out.presence is True and len(out.blobs) == 1
    assert out.blobs[0].near_m == pytest.approx(0.60, abs=0.005)


@pytest.mark.parametrize("at_m", [0.30, 0.45, 0.60, 0.80, 0.95])
def test_a_hand_counts_anywhere_in_the_near_volume(at_m):
    depth, _ = add_hand(room(), at_m=at_m, x0=250, y0=40)
    assert seg(depth).presence is True


@pytest.mark.parametrize("at_m", [0.20, 1.10, 1.60])
def test_a_hand_outside_the_near_volume_does_not(at_m):
    depth, _ = add_hand(room(), at_m=at_m, x0=250, y0=40)
    assert seg(depth).presence is False


def test_a_hand_at_the_edge_of_the_picture_still_counts():
    """A hand runs off the edge through its own width, 0.09 m: under the 0.14 m a desk or a torso exceeds."""
    depth = room()
    depth[200:200 + px(0.19, 0.6), 0:px(0.09, 0.6)] = 600          # the hand, flat against the left edge, vertical
    assert seg(depth).presence is False                              # 0.19 m along the edge: that is a strip, not a hand reaching in
    depth = room()
    depth[200:200 + px(0.09, 0.6), 0:px(0.19, 0.6)] = 600          # reaching in from the left: 0.09 m along the edge
    assert seg(depth).presence is True


# --------------------------------------------------------------------------- what it changes downstream


class CountingModel:
    name = "counting"

    def __init__(self) -> None:
        self.calls = 0

    def warm(self) -> dict:
        return {"name": self.name, "runtime": "cpu", "warm_ms": 0.0}

    def detect(self, color, t_ns, roi=None, boxes=None):
        self.calls += 1
        return []

    def close(self) -> None:
        pass


def capture(depth: np.ndarray, seq: int = 0) -> Capture:
    return Capture(seq=seq, t_capture_ns=seq * 16_666_667, color=np.zeros((H, W, 3), np.uint8), depth_mm=depth, ir=None,
                   intrinsics=K, gravity=None)


def test_an_empty_room_costs_no_model_run_and_a_hand_brings_the_model_back():
    model = CountingModel()
    perception = Perception(model=model)
    empty = add_shoulder(add_torso(add_desk_edge(room())))
    for i in range(60):
        result = perception.process(capture(empty, i))
        assert result.presence is False and result.hands == []
    assert model.calls == 0 and perception.model_skipped == 60      # it was 60 runs of the model before
    assert perception.presence_only(capture(empty)) is False

    with_hand, _ = add_hand(empty.copy(), x0=520, y0=150)
    result = perception.process(capture(with_hand, 61))
    assert result.presence is True and model.calls == 1             # depth saw a hand: now the model is asked
    assert perception.presence_only(capture(with_hand)) is True


def test_the_oracle_uses_the_same_test():
    empty = add_torso(add_desk_edge(room()))
    assert depth_presence(empty, K) is False
    with_hand, _ = add_hand(empty.copy(), x0=520, y0=150)
    assert depth_presence(with_hand, K) is True
    assert depth_presence(None, K) is False


def test_a_calibrated_box_is_not_changed_by_any_of_this():
    """With a calibration the box decides, as before: a blob the default would refuse for its shape still counts inside it."""
    calibration = {"rotation": [1, 0, 0, 0, -1, 0, 0, 0, -1], "translation": [0.0, 0.0, 0.7], "box": [0.6, 0.5, 0.25],
                   "desk_y": None, "keyboard": None, "hand_size_m": {"left": None, "right": None}}
    volume = S.Volume.from_calibration(calibration)
    assert volume.calibrated
    strip = add_shoulder(room())                                     # refused uncalibrated, for running along the edge
    assert S.segment(strip, K).presence is False
    assert S.segment(strip, K, volume).presence is True
