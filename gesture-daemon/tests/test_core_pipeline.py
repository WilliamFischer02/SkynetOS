"""The pipeline's own promises: stable ids, honest drop counting, measured figures, the desk frame, and not dying."""
from __future__ import annotations

import json
import sys
import threading
import time

import numpy as np
import pytest

from gesture_daemon import frames as F
from gesture_daemon.oracle import NullPerception, OraclePerception
from gesture_daemon.pipeline import ID_COAST_NS, HandIds, Pipeline, box_mask, percentile
from gesture_daemon.runtime import build_runtime, load_perception
from gesture_daemon.sources.synthetic import SyntheticSource
from gesture_daemon.types import PerceptionResult


class Collector:
    """A sink that keeps what the pipeline emits, as a connected client would receive it."""

    def __init__(self, pipeline: Pipeline | None = None) -> None:
        self.frames: list[dict] = []
        self.pipeline = pipeline
        self.lock = threading.Lock()

    def __call__(self, text: str, t_capture_ns: int) -> bool:
        with self.lock:
            self.frames.append(json.loads(text))
        if self.pipeline is not None:
            self.pipeline.note_written(t_capture_ns)
        return True

    def wait_for(self, n: int, timeout: float = 10.0) -> list[dict]:
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self.lock:
                if len(self.frames) >= n:
                    return list(self.frames)
            time.sleep(0.01)
        raise AssertionError(f"only {len(self.frames)} of {n} frames arrived")


def run(source, perception=None, **kw):
    perception = perception if perception is not None else OraclePerception(source)
    p = Pipeline(source, perception, **kw)
    sink = Collector(p)
    p.set_sink(sink)
    p.warm()
    p.start()
    return p, sink


# --------------------------------------------------------------------------- ids


def test_ids_follow_the_palm_not_the_order_or_the_label():
    ids = HandIds()
    a, b = np.array([0.10, 0.0, 0.5]), np.array([-0.15, 0.0, 0.6])
    first = ids.assign([a, b], 0)
    assert first == [1, 2]
    # Next frame the model lists them the other way round, each a centimetre on.
    assert ids.assign([b + 0.01, a + 0.01], 16_000_000) == [2, 1]
    assert ids.assign([a + 0.02], 33_000_000) == [1]


def test_a_dropped_model_frame_keeps_the_id_and_a_lost_hand_gets_a_new_one():
    ids = HandIds()
    palm = np.array([0.1, 0.0, 0.5])
    assert ids.assign([palm], 0) == [1]
    assert ids.assign([], 16_000_000) == []
    assert ids.assign([palm], 50_000_000) == [1]                   # back within the coast window
    assert ids.assign([palm], 50_000_000 + ID_COAST_NS + 1) == [2]  # gone too long: lost and found
    assert ids.assign([palm + np.array([0.5, 0, 0])], 60_000_000 + ID_COAST_NS) == [3]   # too far to be the same hand


def test_ids_are_stable_through_the_synthetic_script():
    src = SyntheticSource(realtime=False, frames=600)              # ten seconds of script, as fast as it will go
    p, sink = run(src, on_end=lambda why: None)
    try:
        deadline = time.time() + 20
        while p.ended is None and time.time() < deadline:
            time.sleep(0.02)
        frames = sink.wait_for(1)
    finally:
        p.stop()
    right = {h["id"] for f in frames for h in f["hands"] if h["side"] == "right"}
    left = {h["id"] for f in frames for h in f["hands"] if h["side"] == "left"}
    assert len(right) == 1, f"the right hand changed id: {right}"
    assert len(left) == 1 and not right & left
    assert all(f["presence"] for f in frames)


# --------------------------------------------------------------------------- frames, seq, drops


def test_every_capture_becomes_a_valid_frame_with_rising_stamps():
    src = SyntheticSource(fps=60.0)
    p, sink = run(src)
    try:
        frames = sink.wait_for(90)
    finally:
        p.stop()
    for obj in frames:
        F.parse_message(obj)                                       # exactly the contract's shape
        assert obj["frame"] == "camera" and obj["device"] == "synthetic" and obj["watch"] is None
        assert obj["t_emit_ns"] >= obj["t_capture_ns"]
    seqs = [f["seq"] for f in frames]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    gaps = sum(y - x - 1 for x, y in zip(seqs, seqs[1:]))
    assert gaps <= p.dropped_total                                 # a gap in seq is a counted drop, never a silent one
    assert gaps <= 2, f"{gaps} of {len(seqs)} frames dropped on an idle machine"
    assert 57.0 < frames[-1]["fps"] < 63.0                         # measured from capture stamps, not the nominal 60


class SlowPerception(NullPerception):
    """Takes longer than a frame period, so the camera overruns it."""

    def process(self, capture):
        time.sleep(0.030)
        return PerceptionResult(hands=[], presence=True, infer_ms=30.0, lift_ms=0.0)


def test_frames_the_pipeline_could_not_finish_are_counted_and_leave_gaps_in_seq():
    src = SyntheticSource(fps=100.0)
    p, sink = run(src, SlowPerception())
    try:
        frames = sink.wait_for(40)
        time.sleep(0.05)
        status = p.status()
    finally:
        p.stop()
    seqs = [f["seq"] for f in frames]
    gaps = sum(b - a - 1 for a, b in zip(seqs, seqs[1:]))
    assert gaps > 10, "a 30 ms model on a 100 fps camera must drop frames"
    assert status.dropped_total >= gaps and status.dropped > 0
    assert status.infer_ms_p50 == pytest.approx(30.0)
    assert all(f["presence"] and f["hands"] == [] for f in frames)   # the coast frame: presence, no hands


def test_idle_mode_thins_the_frames_to_thirty_a_second_without_counting_drops():
    src = SyntheticSource(fps=60.0)
    p, sink = run(src)
    try:
        sink.wait_for(10)
        p.set_mode("idle")
        time.sleep(0.3)
        with sink.lock:
            n0 = len(sink.frames)
        time.sleep(1.5)
        with sink.lock:
            n1 = len(sink.frames)
        dropped = p.dropped_total
    finally:
        p.stop()
    assert 40 <= n1 - n0 <= 50, f"{n1 - n0} frames in 1.5 s of idle"   # about 30 a second: thinned, never silent
    assert dropped == 0
    with sink.lock:
        idle_frames = sink.frames[n0:n1]
    assert all(f["hands"] == [] and f["presence"] is True for f in idle_frames)   # no model; presence from depth alone


def test_status_figures_are_measured_over_the_second():
    src = SyntheticSource(fps=60.0)
    p, sink = run(src)
    try:
        sink.wait_for(5)
        p.status()                                                 # start a fresh second
        time.sleep(1.0)
        s = p.status()
    finally:
        p.stop()
    obj = json.loads(F.encode(s))
    F.parse_message(obj)
    assert abs(s.fps_color - 60.0) < 3.0 and abs(s.fps_depth - 60.0) < 3.0
    assert 0.0 < s.infer_ms_p50 <= s.infer_ms_p95 < 20.0
    assert 0.0 < s.pipeline_ms_p50 <= s.pipeline_ms_p95 < 50.0
    assert s.depth_valid_share is None                             # null before calibration
    assert s.gravity is not None and abs(np.linalg.norm(s.gravity) - 1.0) < 1e-4
    assert s.watch is None and s.dropped == 0


def test_percentile_of_nothing_is_zero_not_a_guess():
    assert percentile([], 95) == 0.0
    assert percentile([1.0, 2.0, 3.0, 4.0], 50) == 2.5


# --------------------------------------------------------------------------- the desk frame


def _desk_calibration() -> F.DaemonCalibration:
    # Desk: +x right, +y UP, +z toward the person; origin 0.55 m out along the camera's axis.
    r = np.array([[1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0]])
    t = -r @ np.array([0.10, 0.05, 0.55])
    return F.DaemonCalibration.from_wire({
        "rotation": r.reshape(-1).tolist(), "translation": t.tolist(), "box": [0.25, 0.18, 0.15], "desk_y": -0.2,
        "keyboard": None, "hand_size_m": {"left": None, "right": 0.19},
    })


def test_a_pushed_calibration_moves_every_length_into_the_desk_frame():
    src = SyntheticSource(fps=60.0)
    p, sink = run(src)
    try:
        before = sink.wait_for(20)[-1]
        p.set_calibration(_desk_calibration())
        time.sleep(0.4)
        after = sink.wait_for(1)[-1]
        p.status()
        time.sleep(1.1)
        share = p.status().depth_valid_share
        p.set_calibration(None)
        time.sleep(0.3)
        cleared = sink.wait_for(1)[-1]
    finally:
        p.stop()
    assert before["frame"] == "camera" and after["frame"] == "desk" and cleared["frame"] == "camera"
    hb, ha = before["hands"][0], after["hands"][0]
    assert hb["palm"][2] > 0.4 and abs(ha["palm"][2]) < 0.12       # depth from the lens became depth from the box centre
    # Undo the calibration on the desk-frame joints and project them: they must land on the frame's own image points.
    r, t = _desk_calibration().matrix()
    cam = (np.array(ha["joints"]) - t) @ r                         # camera = R^T (desk - t)
    k = src.intrinsics
    px = k.project(cam) / np.array([k.width, k.height])
    assert np.abs(px - np.array(ha["image"])).max() < 0.004, "desk-frame joints do not come from this frame's pixels"
    assert ha["palm_normal"][2] > 0.5 and hb["palm_normal"][2] < -0.5      # out of the palm: toward the person, was toward the lens
    # Rigid: bone lengths do not change with the frame they are written in.
    def bones(h):
        j = np.array(h["joints"])
        return np.linalg.norm(j[[5, 9, 13, 17]] - j[0], axis=1)
    assert np.allclose(bones(hb), bones(ha), atol=2e-3)
    assert ha["size_m"] == pytest.approx(hb["size_m"], abs=3e-3)
    assert ha["image"] != [] and all(0 <= u <= 1 for u, _ in ha["image"])       # image points stay image points
    assert share is not None and 0.5 < share <= 1.0                # valid depth inside the box, measured


def test_box_mask_covers_the_projected_box_and_is_none_behind_the_camera():
    cal = _desk_calibration()
    mask = box_mask(cal, 460.0, 460.0, 320.0, 240.0, 640, 480)
    assert mask is not None and mask.dtype == bool and 0.2 < mask.mean() < 1.0
    assert mask[240, 400]                                          # the box centre projects right of the image centre
    behind = F.DaemonCalibration.from_wire(dict(cal.to_wire(), translation=[0.0, 0.0, -2.0]))
    assert box_mask(behind, 460.0, 460.0, 320.0, 240.0, 640, 480) is None


# --------------------------------------------------------------------------- not dying


class BrokenPerception(NullPerception):
    def process(self, capture):
        raise RuntimeError("model fell over")


class NanPerception(OraclePerception):
    def process(self, capture):
        result = super().process(capture)
        for h in result.hands:
            h.joints[3, 1] = np.nan
        return result


def test_a_perception_that_raises_costs_a_frame_of_hands_not_the_daemon(capsys):
    src = SyntheticSource(fps=60.0)
    p, sink = run(src, BrokenPerception())
    try:
        frames = sink.wait_for(20)
    finally:
        p.stop()
    assert all(f["hands"] == [] for f in frames) and p.perception_errors >= 20
    assert "model fell over" in capsys.readouterr().err


def test_a_hand_with_a_nan_in_it_is_counted_not_sent():
    src = SyntheticSource(fps=60.0)
    p, sink = run(src, NanPerception(src))
    try:
        frames = sink.wait_for(20)
    finally:
        p.stop()
    assert all(f["hands"] == [] for f in frames) and p.bad_hands >= 20


def test_without_the_perception_package_the_daemon_runs_with_a_null_perception(monkeypatch, capsys):
    monkeypatch.setitem(sys.modules, "gesture_daemon.perception.pipeline", None)      # import now fails
    src = SyntheticSource(fps=60.0)
    percept, name = load_perception("mediapipe", src)
    assert name == "null" and isinstance(percept, NullPerception)
    assert "not importable" in percept.reason and "no perception" in capsys.readouterr().err
    p, sink = run(src, percept)
    try:
        frames = sink.wait_for(10)
    finally:
        p.stop()
    assert p.model is None and "not importable" in p.model_error   # hello.model is null, and the reason is kept
    assert all(f["hands"] == [] and f["presence"] is False for f in frames)


def test_runtime_picks_the_oracle_for_synthetic_and_no_watch_without_a_key(monkeypatch):
    monkeypatch.delenv("SKYNET_GESTURE_WATCH_KEY", raising=False)
    rt = build_runtime("synthetic")
    try:
        assert rt.perception_name == "oracle" and rt.watch is None and "no pairing key" in rt.watch_note
    finally:
        rt.close()
    rt = build_runtime("synthetic", watch_key_hex="zz")
    try:
        assert rt.watch is None and "not 32 hex" in rt.watch_note
    finally:
        rt.close()
