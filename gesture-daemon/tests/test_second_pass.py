"""
The second pass: the model choice and what it says about itself, the timed inference, idle mode,
the three optional calibration fields in use, the GPU's shader compiler, and the camera probe's
arithmetic. Nothing here opens a camera.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time

import numpy as np
import pytest
from websockets.sync.client import connect

from conftest import REPO, ROOT, Harness, recv_json, recv_until
from gesture_daemon import check as C
from gesture_daemon import frames as F
from gesture_daemon import gpuinfo, home
from gesture_daemon.oracle import NullPerception, OraclePerception
from gesture_daemon.pipeline import IDLE_FPS, Pipeline
from gesture_daemon.probe import depth_numbers
from gesture_daemon.runtime import PERCEPTIONS, build_runtime, resolve_perception
from gesture_daemon.sources import orbbec as O
from gesture_daemon.sources.synthetic import SyntheticSource

IDENTITY = {"rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "translation": [0, 0, 0], "box": [0.3, 0.3, 0.3], "desk_y": -0.2,
            "keyboard": None, "hand_size_m": {"left": None, "right": None}}


def model_file_present() -> bool:
    from gesture_daemon.perception.landmarks import default_model_path

    return (home.model_path() or default_model_path()).is_file()


needs_model = pytest.mark.skipif(not model_file_present(), reason="no hand_landmarker.task on this machine")


class Collector:
    def __init__(self) -> None:
        self.frames: list[dict] = []
        self.lock = threading.Lock()

    def __call__(self, text: str, t_capture_ns: int) -> bool:
        with self.lock:
            self.frames.append(json.loads(text))
        return True

    def wait_for(self, n: int, timeout: float = 10.0) -> list[dict]:
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self.lock:
                if len(self.frames) >= n:
                    return list(self.frames)
            time.sleep(0.01)
        raise AssertionError(f"only {len(self.frames)} of {n} frames arrived")


# --------------------------------------------------------------------------- which perception


def test_auto_means_the_oracle_none_or_mediapipe_and_litert_is_asked_for_by_name():
    assert PERCEPTIONS == ("auto", "mediapipe", "litert", "oracle", "null")
    assert resolve_perception("auto", "synthetic") == "oracle"
    assert resolve_perception("auto", "replay") == "null"
    assert resolve_perception("auto", "orbbec") == "mediapipe"      # the default until litert has earned it on real frames
    assert resolve_perception("litert", "orbbec") == "litert" and resolve_perception("mediapipe", "synthetic") == "mediapipe"


def test_the_command_line_takes_litert():
    from gesture_daemon.__main__ import main

    with pytest.raises(SystemExit) as bad:
        main(["check", "--perception", "tensorflow"])
    assert bad.value.code == 2
    out = subprocess.run([sys.executable, "-m", "gesture_daemon", "run", "--help"], cwd=ROOT, capture_output=True, text=True)
    assert "litert" in out.stdout and "mediapipe" in out.stdout


@needs_model
@pytest.mark.parametrize("name", ["mediapipe", "litert"])
def test_hello_and_line_6_say_truthfully_what_the_chosen_model_is_and_where_it_runs(name):
    """The real perception package behind the real socket, on the synthetic source."""
    pytest.importorskip("mediapipe" if name == "mediapipe" else "ai_edge_litert")
    h = Harness(perception=name)
    try:
        perception = h.rt.pipeline.perception
        assert h.rt.perception_name == name, getattr(perception, "reason", "")
        with connect(h.url(), open_timeout=10) as ws:
            hello = recv_json(ws)
            ws.send(json.dumps({"type": "check"}))
            check = F.parse_message(recv_until(ws, "check", timeout=15))
        model = hello["model"]
        line = {ln.id: ln for ln in check.lines}["model"]
        print(f"\n{name}: hello.model = {model}\n  line 6: {line.value}")
        assert model is not None and model["warm_ms"] > 0
        if name == "mediapipe":
            assert "mediapipe-hand-landmarker" in model["name"] and model["runtime"] == "cpu"
            assert line.value.startswith("mediapipe on CPU: ")
        else:
            assert "litert" in model["name"]
            # GPU exactly when the model itself gave no reason for not being on it.
            assert (model["runtime"] == "gpu") == (perception.gpu_note == "")
            if model["runtime"] == "gpu":
                assert line.value.startswith("litert on GPU") and "Direct3D 12" in line.value
            else:
                assert line.value.startswith("litert on CPU: ") and perception.gpu_note in line.value
        assert line.state == "pass" and " ms" in line.value and "(timed when the model loaded)" not in line.value
        assert ("over the 10 ms budget" in line.value.split(";")[0]) == (float(line.value.split(": ")[1].split(" ms")[0]) > 10.0)
    finally:
        h.close()


def test_litert_without_the_shader_compiler_says_so_and_runs_on_the_cpu(monkeypatch):
    pytest.importorskip("ai_edge_litert")
    if not model_file_present():
        pytest.skip("no hand_landmarker.task on this machine")
    from gesture_daemon.perception import litert_hands

    monkeypatch.setattr(litert_hands, "find_dxc", lambda: None)
    model = litert_hands.LiteRtHands(home.model_path())
    info = model.warm()
    try:
        assert info["runtime"] == "cpu"
        assert model.gpu_note == "GPU path unavailable: dxcompiler.dll not found (see README)"
        assert model.time_once() > 0
    finally:
        model.close()


def test_the_shader_compiler_is_looked_for_in_the_gesture_home_before_the_windows_sdk(monkeypatch, tmp_path):
    from gesture_daemon.perception import litert_hands

    monkeypatch.delenv("SKYNET_GESTURE_DXC", raising=False)
    monkeypatch.setenv("SKYNET_GESTURE_HOME", str(tmp_path))
    assert home.gesture_home() == tmp_path and home.dxc_dir() == tmp_path / "dxc"
    monkeypatch.setattr(litert_hands, "_DXC_SDK_DIRS", ())
    monkeypatch.setattr(litert_hands, "default_model_path", lambda: tmp_path / "vision" / "hand_landmarker.task")
    assert litert_hands.find_dxc() is None                           # nothing anywhere
    (tmp_path / "dxc").mkdir()
    (tmp_path / "dxc" / "dxcompiler.dll").write_bytes(b"")
    assert litert_hands.find_dxc() is None                           # one of the two is not enough
    (tmp_path / "dxc" / "dxil.dll").write_bytes(b"")
    assert litert_hands.find_dxc() == tmp_path / "dxc"
    elsewhere = tmp_path / "mine"
    elsewhere.mkdir()
    for name in home.DXC_FILES:
        (elsewhere / name).write_bytes(b"")
    monkeypatch.setenv("SKYNET_GESTURE_DXC", str(elsewhere))
    assert litert_hands.find_dxc() == elsewhere                      # the explicit override still wins


def test_gesture_home_is_the_folder_that_holds_the_running_venv(monkeypatch, tmp_path):
    monkeypatch.delenv("SKYNET_GESTURE_HOME", raising=False)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "gesture" / "venv"))
    assert home.gesture_home() == tmp_path / "gesture"
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "some" / "other-env"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    assert home.gesture_home() == tmp_path / "local" / "SkynetOS" / "gesture"
    assert home.model_path() is None


def test_adapter_listing_never_raises_and_names_one_adapter_only_when_there_is_one():
    adapters = gpuinfo.hardware_adapters()
    assert isinstance(adapters, list) and all(isinstance(a, str) and a for a in adapters)
    detail = gpuinfo.gpu_detail()
    if len(adapters) == 1:
        assert detail.startswith(adapters[0])
    elif len(adapters) > 1:
        assert "does not say which" in detail
    print(f"\nadapters: {adapters}; detail: {detail!r}")


# --------------------------------------------------------------------------- the timed inference


class WhereAmI(OraclePerception):
    """Records which thread each call arrives on."""

    def __init__(self, source) -> None:
        super().__init__(source)
        self.process_threads: set[str] = set()
        self.timing_threads: list[str] = []

    def process(self, capture):
        self.process_threads.add(threading.current_thread().name)
        return super().process(capture)

    def time_once(self) -> float:
        self.timing_threads.append(threading.current_thread().name)
        return super().time_once()


def test_the_timed_inference_is_done_by_the_thread_that_owns_the_model():
    src = SyntheticSource(fps=60.0)
    perception = WhereAmI(src)
    p = Pipeline(src, perception, sink=Collector())
    before = p.timed_inference()                                     # not started: timed where it is asked
    assert before is not None and before > 0 and perception.timing_threads == [threading.current_thread().name]
    perception.process_threads.clear()               # the oracle times itself by processing a frame: that one was ours
    p.start()
    try:
        time.sleep(0.3)
        ms = [p.timed_inference() for _ in range(3)]
    finally:
        p.stop()
    assert all(m is not None and m > 0 for m in ms)
    assert perception.timing_threads[1:] == ["gesture-process"] * 3  # never a second thread in the model
    assert perception.process_threads == {"gesture-process"}
    assert Pipeline(src, NullPerception()).timed_inference() is None  # nothing to time is None, not a made-up figure


# --------------------------------------------------------------------------- idle mode


class Counting(OraclePerception):
    def __init__(self, source) -> None:
        super().__init__(source)
        self.model_runs = 0
        self.presence_runs = 0

    def process(self, capture):
        self.model_runs += 1
        return super().process(capture)

    def presence_only(self, capture) -> bool:
        self.presence_runs += 1
        return super().presence_only(capture)


def test_idle_keeps_frames_flowing_and_saves_the_model_not_the_frames():
    """
    The control machine in SkynetOS treats 200 ms without a frame as a silent daemon. Idle must
    never look like that: over five seconds the gap between consecutive frames stays under 100 ms.
    """
    src = SyntheticSource(fps=60.0)
    perception = Counting(src)
    h = Harness(source=src)
    h.rt.pipeline.perception = perception
    try:
        arrivals: list[float] = []
        frames: list[dict] = []
        statuses: list[dict] = []
        with connect(h.url(), open_timeout=5) as ws:
            recv_json(ws)
            recv_until(ws, "frame")
            ws.send(json.dumps({"type": "mode", "mode": "idle"}))
            time.sleep(0.3)                                          # let the switch land
            runs_before = perception.model_runs
            recv_until(ws, "status")
            t_end = time.perf_counter() + 5.0
            while time.perf_counter() < t_end:
                msg = recv_json(ws)
                if msg["type"] == "frame":
                    frames.append(msg)
                    arrivals.append(time.perf_counter())
                elif msg["type"] == "status":
                    statuses.append(msg)
            runs_idle = perception.model_runs - runs_before
            ws.send(json.dumps({"type": "mode", "mode": "active"}))
            deadline = time.time() + 3
            back = None
            while time.time() < deadline:
                msg = recv_until(ws, "frame")
                if msg["hands"]:
                    back = msg
                    break
    finally:
        h.close()
    capture_gaps = np.diff([f["t_capture_ns"] for f in frames]) / 1e6
    arrival_gaps = np.diff(arrivals) * 1000
    fps = (len(frames) - 1) / (arrivals[-1] - arrivals[0])
    cost = np.median([s["pipeline_ms_p50"] for s in statuses])
    print(f"\nIDLE, 5 s: {len(frames)} frames, {fps:.2f} fps; gap between captures max {capture_gaps.max():.1f} ms, "
          f"between arrivals max {arrival_gaps.max():.1f} ms (p95 {np.percentile(arrival_gaps, 95):.1f}); "
          f"capture -> socket p50 {cost:.3f} ms a frame; the model ran {runs_idle} times, presence-from-depth {perception.presence_runs} times")
    assert capture_gaps.max() < 100.0 and arrival_gaps.max() < 100.0, "an idle daemon must never look silent"
    assert fps >= 20.0 and abs(fps - IDLE_FPS) < 3.0
    assert runs_idle == 0, "idle is the landmark model NOT running"
    assert perception.presence_runs >= len(frames)
    assert all(f["hands"] == [] for f in frames)
    assert all(f["presence"] is True for f in frames)                # from depth alone: the synthetic hand is in the depth image
    seqs = [f["seq"] for f in frames]
    assert seqs == list(range(seqs[0], seqs[0] + len(seqs)))         # no gaps: a thinned frame is not a dropped one
    assert all(s["dropped"] == 0 for s in statuses)
    assert all(s["infer_ms_p50"] == 0.0 for s in statuses[1:])       # nothing was inferred, so nothing is reported as inference
    assert back is not None, "active mode brings the hands back"


def test_presence_from_depth_alone_for_each_perception():
    src = SyntheticSource(realtime=False)
    src.open()
    cap = src.read()
    assert OraclePerception(src).presence_only(cap) is True
    assert NullPerception().presence_only(cap) is False
    empty = SyntheticSource(realtime=False)
    cap.depth_mm[:] = 1200                                           # a bare background
    assert OraclePerception(empty).presence_only(cap) is False


def test_the_real_perceptions_presence_needs_no_model():
    from gesture_daemon.perception.pipeline import Perception

    class NeverCalled:
        name = "never"

        def warm(self):
            raise AssertionError("idle must not load the model")

        def detect(self, *a, **k):
            raise AssertionError("idle must not run the model")

        def close(self):
            pass

    src = SyntheticSource(realtime=False)
    src.open()
    cap = src.read()
    perception = Perception(model=NeverCalled())
    times = []
    for _ in range(50):
        t = time.perf_counter()
        seen = perception.presence_only(cap)
        times.append((time.perf_counter() - t) * 1e3)
    print(f"\npresence from depth alone, real segmenter, 640x480: p50 {np.percentile(times, 50):.3f} ms, p95 {np.percentile(times, 95):.3f} ms")
    assert seen is True
    cap.depth_mm[:] = 0
    assert perception.presence_only(cap) is False


# --------------------------------------------------------------------------- the calibration's optional fields, in use


def test_bone_lengths_in_a_pushed_calibration_reach_the_perception_package():
    from gesture_daemon.perception.lift import BONES
    from gesture_daemon.perception.pipeline import Perception

    class NoModel:
        name = "none"

        def warm(self):
            return {"name": "none", "runtime": "cpu", "warm_ms": 0.0}

        def detect(self, *a, **k):
            return []

        def close(self):
            pass

    src = SyntheticSource(realtime=False)
    perception = Perception(model=NoModel())
    p = Pipeline(src, perception)
    bones = [0.02 + 0.002 * i for i in range(len(BONES))]
    p.set_calibration(F.DaemonCalibration.from_wire(dict(IDENTITY, bone_lengths_m={"left": None, "right": bones})))
    assert np.allclose(perception._ref_bones["right"], bones) and perception._ref_bones["left"] is None
    assert np.allclose(perception._bones_for("left"), bones)         # one measured hand stands for the other
    p.set_calibration(F.DaemonCalibration.from_wire(IDENTITY))       # a calibration without them: back to learning
    assert perception._ref_bones == {"left": None, "right": None}
    p.set_calibration(None)
    assert perception.calibration is None


class StubLink:
    battery = 60.0

    class counters:
        lost = 0

    def streaming(self, now_ns: int) -> bool:
        return True

    def newest(self) -> dict:
        return {"t_ns": 1_000, "gyro": (0.0, 0.0, 0.0), "quat": (0.0, 0.0, 0.0, 1.0), "energy": 0.0}

    def rate_hz(self, now_ns: int) -> float:
        return 100.0


class StubTracker:
    watch_hand: int | None = None
    delay_ms = None
    jitter_ms = None

    def add_camera(self, *a) -> None:
        pass

    def update(self, *a) -> None:
        pass


class StubWatch:
    def __init__(self) -> None:
        self.link, self.tracker = StubLink(), StubTracker()


def test_the_watch_hand_is_named_by_the_wrist_william_gave_and_no_other_hand_is_renamed():
    from gesture_daemon import watch as W

    # The owner's answer, 2026-11-29: the RIGHT wrist, buttons toward the body (the elbow).
    assert W.WATCH_WRIST_DEFAULT == "right" and W.WATCH_BUTTONS_TOWARD == "body"

    src = SyntheticSource(fps=60.0, start_seq=200)                   # 3.3 s into the script: both hands in view
    watch = StubWatch()
    sink = Collector()
    p = Pipeline(src, OraclePerception(src), watch=watch, sink=sink)
    p.start()
    try:
        first = next(f for f in sink.wait_for(20)[5:] if len(f["hands"]) == 2)
        by_side = {h["side"]: h["id"] for h in first["hands"]}
        assert set(by_side) == {"left", "right"} and not any(h["watch"] for h in first["hands"])
        # Suppose the model has it wrong: the hand it calls LEFT is the one whose motion matches the gyro.
        picked, other_id = by_side["left"], by_side["right"]

        def latest() -> dict:
            n = len(sink.frames)
            return {h["id"]: h for h in next(f for f in reversed(sink.wait_for(n + 10)) if len(f["hands"]) == 2)["hands"]}

        watch.tracker.watch_hand = picked
        hands = latest()
        assert hands[picked]["watch"] is True and hands[picked]["side"] == "right"    # no calibration yet: the default wrist
        assert hands[other_id]["watch"] is False and hands[other_id]["side"] == "right"   # NOT renamed: still the model's word

        p.set_calibration(F.DaemonCalibration.from_wire(dict(IDENTITY, watch_wrist="left")))
        hands = latest()
        assert hands[picked]["side"] == "left" and hands[picked]["watch"] is True     # the calibration says otherwise, and wins

        p.set_calibration(F.DaemonCalibration.from_wire(IDENTITY))                    # a calibration that does not say
        assert latest()[picked]["side"] == "right"                                    # back to what William said

        watch.tracker.watch_hand = None                                               # the correlation picks nobody
        hands = latest()
        assert all(h["watch"] is False for h in hands.values())
        assert hands[picked]["side"] == "left" and hands[other_id]["side"] == "right"  # so the wrist names nobody
    finally:
        p.stop()


def test_the_watchs_orientation_is_a_named_fact_not_an_assumption():
    from gesture_daemon import watch as W

    assert tuple(W.FOREARM_AXIS_IN_WATCH) == F.WATCH_BUTTONS == ("body", "hand")       # the contract's two words
    assert W.FOREARM_AXIS_IN_WATCH["body"] == (-1.0, 0.0, 0.0)       # buttons (+x) toward the elbow: the forearm axis is -x
    assert W.FOREARM_AXIS_IN_WATCH["hand"] == (1.0, 0.0, 0.0)
    spin = (2.0, 0.3, -0.1)                                          # mostly about the watch's x axis
    assert W.forearm_roll_rate(spin) == -2.0                         # as William wears it
    assert W.forearm_roll_rate(spin, "hand") == 2.0                  # worn the other way round the sign flips
    with pytest.raises(KeyError):
        W.forearm_roll_rate(spin, "sideways")


def test_the_watch_request_names_the_wrist_and_outranks_the_calibration():
    """`{type: 'watch', wrist, buttons}`: stored, used exactly as the calibration's wrist is, and it wins."""
    src = SyntheticSource(fps=60.0, start_seq=200)
    watch = StubWatch()
    watch.link.buttons_toward = "body"
    sink = Collector()
    p = Pipeline(src, OraclePerception(src), watch=watch, sink=sink)
    assert p.watch_wrist() == "right" and p.watch_worn is None       # William's answer, before anything is said
    p.start()
    try:
        first = next(f for f in sink.wait_for(20)[5:] if len(f["hands"]) == 2)
        picked = {h["side"]: h["id"] for h in first["hands"]}["right"]
        watch.tracker.watch_hand = picked

        def side() -> str:
            n = len(sink.frames)
            frame = next(f for f in reversed(sink.wait_for(n + 10)) if len(f["hands"]) == 2)
            return {h["id"]: h for h in frame["hands"]}[picked]["side"]

        p.set_calibration(F.DaemonCalibration.from_wire(dict(IDENTITY, watch_wrist="right")))
        p.set_watch_worn("left", "hand")
        assert p.watch_worn == ("left", "hand") and side() == "left"  # the request wins over the calibration
        assert watch.link.buttons_toward == "hand"                   # and the axis sign follows the buttons
        p.set_calibration(None)
        assert side() == "left"                                      # it does not need a calibration at all
        p.set_watch_worn("right", "body")
        assert side() == "right" and watch.link.buttons_toward == "body"
        p.set_watch_worn("both", "body")                             # nonsense is not stored
        p.set_watch_worn("left", "elbow")
        assert p.watch_worn == ("right", "body")
    finally:
        p.stop()


def test_haptic_strength_is_the_datagrams_amplitude_and_absent_means_the_patterns_own():
    from gesture_daemon import watch as W

    key = bytes(range(16))
    link = W.WatchLink(key)
    t = 5_000_000_000
    link.handle_datagram(W.encode_samples(key, 1, t, [W.Sample(W.SENSOR_GYRO, 3, t, 2.0, 0.3, -0.1, 0.0)]), ("192.168.1.9", 5), 1)

    def amplitude(pattern: str, strength=None) -> tuple[int, int, int]:
        pkt = W.decode(key, link.make_haptic(pattern, 10, strength))
        return pkt.pattern, pkt.amplitude, pkt.ms

    assert amplitude("double") == (2, 200, 40)                       # absent: the pattern's default
    assert amplitude("double", 255) == (2, 255, 40) and amplitude("tick", 1) == (1, 1, 20)
    assert amplitude("long", 77) == (3, 77, 400)                     # only the amplitude changes: pattern and length are the pattern's
    for bad in (0, 256, -5, 3.5, True, "9"):
        assert amplitude("tick", bad) == (1, 128, 20)                # out of range falls back; it never becomes a byte by accident
    # The axis sign follows how the watch is said to be worn.
    assert link.forearm_roll_rate() == -2.0
    link.buttons_toward = "hand"
    assert link.forearm_roll_rate() == 2.0
    assert W.WatchLink(key).forearm_roll_rate() is None


# --------------------------------------------------------------------------- what the first run on the camera changed


def _fake_litert(monkeypatch, hand_in=None):
    """The top-down model with its network replaced: `_look` counts, and finds a hand only in `hand_in`."""
    from gesture_daemon.perception import litert_hands
    from gesture_daemon.sources.synthetic import HAND_OPEN

    model = litert_hands.LiteRtHands()
    model._model = object()                                          # "loaded": nothing here runs a network

    def look(color, roi):
        model.passes += 1
        if hand_in is None or not (hand_in.x0 <= roi.cx < hand_in.x1 and hand_in.y0 <= roi.cy < hand_in.y1):
            return None
        centre = np.array([(hand_in.x0 + hand_in.x1) / 2, (hand_in.y0 + hand_in.y1) / 2])
        px = centre + (HAND_OPEN[:, :2] - HAND_OPEN[[0, 5, 9, 13, 17], :2].mean(axis=0)) * np.array([400.0, -400.0])
        return litert_hands._Track(px, np.zeros(21), "right", 0.9)

    monkeypatch.setattr(model, "_look", look)
    return model, litert_hands


def test_looking_for_hands_is_budgeted_and_backs_off(monkeypatch):
    """
    First run on the Gemini: five blobs nobody held cost eight to sixteen network runs EACH, every
    frame, and the model's share was 70 ms. Now a frame spends at most ACQUIRE_BUDGET_PASSES
    looking, and a look that finds nothing is not repeated at once.
    """
    from gesture_daemon.perception.segment import Rect

    model, L = _fake_litert(monkeypatch)
    frame = np.zeros((480, 640, 3), np.uint8)
    blobs = [Rect(40 + 110 * i, 100, 120 + 110 * i, 200) for i in range(5)]      # five things that are not hands
    per_frame = []
    for _ in range(60):                                              # one second
        assert model.detect(frame, 0, boxes=blobs) == []
        per_frame.append(model.passes)
    assert max(per_frame) <= L.ACQUIRE_BUDGET_PASSES
    looked_on = [i for i, n in enumerate(per_frame) if n]
    assert looked_on == [0, 1, 3, 7, 15, 30, 45], looked_on          # waits of 1, 2, 4, 8, 15, 15 frames
    assert sum(per_frame) == 7 * L.ACQUIRE_BUDGET_PASSES             # 56 runs in the second, where it was 2,400
    # Something comes into the volume: it is looked at on the very next frame, not after the wait.
    model.detect(frame, 0, boxes=blobs + [Rect(400, 300, 480, 400)])
    assert model.passes == L.ACQUIRE_BUDGET_PASSES
    # And every view of every blob still gets its turn over time: none is starved by the budget.
    seen = set()
    real = model._look
    monkeypatch.setattr(model, "_look", lambda color, roi: (seen.add((round(roi.cx), round(roi.side), round(float(np.degrees(roi.rotation))))), real(color, roi))[1])
    for _ in range(600):
        model.detect(frame, 0, boxes=blobs)
    assert {cx for cx, _, _ in seen} == {round((b.x0 + b.x1) / 2) for b in blobs}
    assert {deg for _, _, deg in seen} == {0, 90, 180, 270}


def test_a_hand_is_still_found_at_once_and_then_costs_one_run_a_frame(monkeypatch):
    from gesture_daemon.perception.segment import Rect

    hand = Rect(260, 180, 380, 320)
    mug = Rect(40, 60, 120, 140)
    model, L = _fake_litert(monkeypatch, hand_in=hand)
    frame = np.zeros((480, 640, 3), np.uint8)
    first = model.detect(frame, 0, boxes=[hand])
    assert len(first) == 1 and first[0].side == "right"              # found on the frame it appeared
    assert model.passes <= L.ACQUIRE_BUDGET_PASSES + L.ACQUIRE_REFINE_PASSES
    costs = []
    for _ in range(120):                                             # two seconds with a mug beside the hand
        out = model.detect(frame, 0, boxes=[hand, mug])
        assert len(out) == 1
        costs.append(model.passes)
    assert min(costs) == 1                                           # tracking: one run
    assert max(costs) <= 1 + L.ACQUIRE_BUDGET_PASSES                 # a look at the mug, on the frames it is allowed
    assert np.mean(costs) < 2.0, f"the mug costs {np.mean(costs) - 1:.2f} runs a frame on average"


def test_the_cameras_clock_is_judged_beside_the_arrival_clock():
    rng = np.random.default_rng(4)
    n = 600
    # 60 fps on the camera's clock, which runs 50 ppm fast; arrival is that plus transport jitter.
    device_us = (800_000_000 + np.arange(n) * 16_666.7).astype(np.int64)
    arrival_ns = ((np.arange(n) * 16_666.7 * (1 + 50e-6) + rng.normal(0, 400, n) + 5_000_000) * 1000).astype(np.int64)
    got = O.stamp_agreement(list(zip(arrival_ns.tolist(), device_us.tolist())))
    assert got["usable"] is True and got["zero_or_backwards"] == 0 and got["frames"] == n
    assert got["step_ms"]["median"] == pytest.approx(16.667, abs=0.002)
    assert got["drift_ppm"] == pytest.approx(50.0, abs=15.0) and got["jitter_ms"] == pytest.approx(0.4, abs=0.08)
    # Before the metadata registration every device stamp was zero (measured on the Gemini, 2026-11-29).
    dead = O.stamp_agreement([(int(t), 0) for t in arrival_ns])
    assert dead["usable"] is False and dead["reason"] == "the device stamps do not move" and "jitter_ms" not in dead
    # One repeated stamp in a run is not "sane and monotonic".
    device_us[300] = device_us[299]
    assert O.stamp_agreement(list(zip(arrival_ns.tolist(), device_us.tolist())))["usable"] is False
    assert O.stamp_agreement([(1, 1)] * 5) is None                   # too few frames to say


def test_line_3_reports_the_cameras_clock_as_a_cross_check_only():
    """The sentence check line 3 adds; the arrival clock stays the truth whatever it says."""
    import inspect

    text = inspect.getsource(C.run_check)
    assert "camera clock agrees with arrival" in text and "arrival stamps are used and are not affected" in text


# --------------------------------------------------------------------------- the installer, the models command


def test_installer_check_reports_the_shader_compiler_and_downloads_nothing(tmp_path):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not on PATH")
    env = dict(os.environ, SKYNET_GESTURE_HOME=str(tmp_path / "home"))
    out = subprocess.run([node, str(REPO / "tools" / "gesture-install.mjs"), "--check"], capture_output=True, text=True, env=env, timeout=60)
    assert out.returncode == 1 and "venv:  MISSING" in out.stdout
    if sys.platform == "win32":
        assert "dxc:" in out.stdout and "MISSING" in out.stdout.split("dxc:")[1]
        assert "GPU path unavailable: dxcompiler.dll not found (see README)" in out.stdout
    assert not (tmp_path / "home").exists(), "--check must create nothing"
    script = (REPO / "tools" / "gesture-install.mjs").read_text(encoding="utf-8")
    assert "github.com/microsoft/DirectXShaderCompiler/releases/download/" in script
    import re
    assert len(re.findall(r"sha256: '[0-9a-f]{64}'", script)) == 3    # the archive and both DLLs are pinned


@needs_model
def test_models_command_measures_what_this_machine_can_run():
    out = subprocess.run([sys.executable, "-m", "gesture_daemon", "models", "--runs", "25", "--json"], cwd=ROOT,
                         capture_output=True, text=True, timeout=180, stdin=subprocess.DEVNULL)
    assert out.returncode == 0, out.stderr[-800:]
    assert out.stdout.count("\n") == 1, "stdout is the one JSON document"
    results = {r["model"]: r for r in json.loads(out.stdout)}
    assert set(results) == {"mediapipe", "litert"}
    for name, r in results.items():
        if not r["available"]:
            assert r["error"]
            continue
        assert r["runtime"] in ("gpu", "cpu") and r["runs"] == 25
        for key in ("one_inference_ms", "whole_frame_ms", "whole_frame_model_ms"):
            assert 0 < r[key]["p50"] <= r[key]["p95"] < 1000
        assert (r["runtime"] == "gpu") == (r["gpu_note"] == "") or name == "mediapipe"
        assert r["frames_with_presence"] == 25                       # depth always sees the synthetic hand
        assert (r["landmark_error_px"] is None) == (r["hands_found"] == 0)
    assert results["mediapipe"]["available"] is False or results["mediapipe"]["runtime"] == "cpu"


# --------------------------------------------------------------------------- the camera probe's arithmetic


def test_depth_numbers_are_numbers_about_the_frame_and_nothing_else():
    depth = np.zeros((480, 640), dtype=np.uint16)
    depth[:, :320] = 600                                             # the left half reads 600 mm
    depth[200:280, 280:320] = 450                                    # something nearer, inside the central third
    depth[0, 0] = 4000
    d = depth_numbers(depth)
    assert d["size"] == "640x480"
    assert d["valid_share"] == pytest.approx(0.5)
    centre = depth[160:320, 213:426]
    assert d["valid_share_centre"] == pytest.approx(np.count_nonzero(centre) / centre.size)
    assert d["median_centre_mm"] == 600.0 and d["min_mm"] == 450 and d["max_mm"] == 4000
    assert set(d) == {"size", "valid_share", "valid_share_centre", "median_centre_mm", "min_mm", "max_mm"}
    assert depth_numbers(None) is None
    blank = depth_numbers(np.zeros((480, 640), dtype=np.uint16))
    assert blank["valid_share"] == 0.0 and blank["median_centre_mm"] is None and blank["min_mm"] is None


def test_profiles_are_grouped_one_line_a_resolution():
    profiles = [(640, 480, f, fmt) for f in (60, 30, 15) for fmt in ("RGB", "MJPG")] + [(1280, 800, 30, "Y8"), (1280, 800, 25, "Y16"),
                                                                                     (1280, 800, 15, "Y8"), (1280, 800, 15, "Y16")]
    assert O.group_profiles(profiles) == ["1280x800: 30 15 fps, Y8; 25 15 fps, Y16", "640x480: 60 30 15 fps, MJPG RGB"]
    assert O.group_profiles([]) == []


def test_gravity_keeps_its_length_until_asked_for_a_direction():
    g = O.GravityFilter()
    assert g.magnitude() is None
    for i in range(300):
        g.add(1.08, -9.14, -3.36, i * 0.005)                         # a camera pitched down, as the Gemini on this desk read
    assert g.magnitude() == pytest.approx(9.80, abs=0.02)
    assert np.linalg.norm(g.value()) == pytest.approx(1.0, abs=1e-9)


def test_line_5_reports_the_reading_and_fails_one_that_is_not_one_g():
    ln = C.line_camera_moved(True, (0.110, 0.933, 0.343), 194, None, 9.78)
    assert ln.state == "skip" and "the accelerometer reading 9.78 m/s^2" in ln.value
    moving = C.line_camera_moved(True, (0.0, 1.0, 0.0), 200, None, 12.4)
    assert moving.state == "fail" and "not the 9.8 a still camera reads" in moving.value
    assert C.line_camera_moved(True, (0.0, 1.0, 0.0), 200, None, None).state == "skip"
