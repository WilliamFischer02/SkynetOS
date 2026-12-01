"""
The lift-input recorder (gesture_daemon/liftrec.py) and the offline re-lift (tools/relift.py).

S9 says no image is written, ever (tests/test_no_images.py). This recorder is the one deliberate
addition to what the daemon may put on disk, so it is held here to being what it says it is:

  1. IT CANNOT BE HANDED A FRAME. Not a colour frame, not a depth frame, not an infrared frame,
     not a Capture: every array it takes has one legal shape, and the largest is 21 x 25.
  2. IT WRITES IN ONE PLACE: %APPDATA%/SkynetOS/gesture/sessions/. No path can be given to it, and
     it refuses the repository.
  3. WHAT IT WRITES IS TEXT, numbers a line, no line longer than 24 kB, and the file says of itself
     that it holds no image and none can be made from it.
  4. IT IS OFF unless `run --record-lift` asks for it, and a perception that does no lifting has
     nothing to record.

And it is worth having: a recording made live, re-lifted offline, gives the lift's answers back
exactly, and a changed threshold changes them.
"""
from __future__ import annotations

import ast
import inspect
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from websockets.sync.client import connect

from conftest import REPO, ROOT, recv_json
from gesture_daemon import home, liftrec
from gesture_daemon.perception import Perception, lift
from gesture_daemon.perception.landmarks import HandDetection
from gesture_daemon.types import Capture, Intrinsics

for extra in (ROOT / "tools", ROOT / "tests" / "perception"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))
import perception_synth as synth  # noqa: E402
import relift as R  # noqa: E402

INTR = Intrinsics(fx=460.0, fy=460.0, cx=319.5, cy=239.5, width=640, height=480)
COLOR = np.zeros((480, 640, 3), dtype=np.uint8)
DEPTH = np.full((480, 640), 600, dtype=np.uint16)
IR = np.zeros((480, 640), dtype=np.uint8)
#: File extensions a picture, a video or a raw array would carry (the list tests/test_no_images.py holds a run to).
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp", ".gif", ".pgm", ".ppm", ".exr", ".raw", ".bin",
                  ".npy", ".npz", ".pkl", ".pickle", ".h5", ".hdf5", ".avi", ".mp4", ".mkv", ".mov", ".bag", ".dat"}


@pytest.fixture
def appdata(tmp_path, monkeypatch) -> Path:
    """APPDATA for the length of one test: a recording made here goes to a throwaway folder, never the real one."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "appdata"))
    return tmp_path / "appdata"


def _sample(**over) -> liftrec.LiftSample:
    base = dict(side="right", score=0.97, kept=True, image=np.full((21, 2), 0.5), rel_depth=np.zeros(21),
                windows_mm=np.full((21, 25), 600, dtype=np.uint16), palm_mm=600.0, palm_samples=120, anchor_ok=True,
                z_mm=np.full(21, 600.0), measured=np.ones(21, dtype=bool), why=np.zeros(21, dtype=np.int8))
    base.update(over)
    return liftrec.LiftSample(**base)


def _lines(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


# --------------------------------------------------------------------------- 1. it cannot be handed a frame


@pytest.mark.parametrize("field, value", [
    ("windows_mm", DEPTH), ("windows_mm", COLOR), ("windows_mm", IR), ("windows_mm", DEPTH[:21, :26]), ("windows_mm", DEPTH[:22, :25]),
    ("windows_mm", DEPTH.reshape(-1)), ("windows_mm", np.zeros((21, 5, 5))), ("windows_mm", np.zeros((21, 7, 7))),
    ("image", COLOR), ("image", DEPTH), ("image", COLOR[:21, :2]), ("image", np.zeros((21, 3))),
    ("rel_depth", DEPTH), ("rel_depth", DEPTH[0]), ("rel_depth", COLOR),
    ("z_mm", DEPTH), ("z_mm", DEPTH[:, 0]), ("measured", DEPTH), ("why", COLOR),
])
def test_a_whole_frame_or_any_piece_of_one_that_is_not_the_lifts_own_shape_is_refused(appdata, field, value):
    recorder = liftrec.LiftRecorder("test")
    try:
        with pytest.raises(liftrec.RecorderError):
            recorder.frame(1, 1000, INTR, 640, 480, None, [_sample(**{field: value})])
        assert recorder.frames == 0 and recorder.hands == 0
    finally:
        recorder.close()
    written = _lines(recorder.path)
    assert [line["type"] for line in written] == ["lift-input"], "nothing of the refused frame reached the file, not even its good half"


def test_the_recorder_has_no_way_in_for_a_capture_or_an_array(appdata):
    recorder = liftrec.LiftRecorder("test")
    capture = Capture(seq=1, t_capture_ns=1, color=COLOR, depth_mm=DEPTH, ir=IR, intrinsics=INTR, gravity=None)
    try:
        for samples in ([capture], capture, [DEPTH], DEPTH, [COLOR], [{"win": DEPTH.tolist()}], [_sample(), DEPTH]):
            with pytest.raises(liftrec.RecorderError):
                recorder.frame(1, 1000, INTR, 640, 480, None, samples)
        for seg in (DEPTH, COLOR, capture, [1, 2, 3]):
            with pytest.raises(liftrec.RecorderError):
                recorder.frame(1, 1000, INTR, 640, 480, seg, [_sample()])
        for intrinsics in (capture, DEPTH, None, (460.0, 460.0, 320.0, 240.0)):
            with pytest.raises(liftrec.RecorderError):
                recorder.frame(1, 1000, intrinsics, 640, 480, None, [_sample()])
        assert recorder.frames == 0
    finally:
        recorder.close()
    assert len(_lines(recorder.path)) == 1
    # Its whole surface: a label in, numbers and LiftSamples per frame. No parameter is named for, or typed as, an image.
    assert list(inspect.signature(liftrec.LiftRecorder.__init__).parameters) == ["self", "label"]
    assert list(inspect.signature(liftrec.LiftRecorder.frame).parameters) == [
        "self", "seq", "t_capture_ns", "intrinsics", "width", "height", "seg", "samples"]
    fields = [f.name for f in liftrec.LiftSample.__dataclass_fields__.values()]
    assert fields == ["side", "score", "kept", "image", "rel_depth", "windows_mm", "palm_mm", "palm_samples", "anchor_ok",
                      "z_mm", "measured", "why"]


def test_the_recorders_source_never_touches_a_capture_or_its_pixels():
    """Parsed, not searched, so a comment cannot hide a use or fake one: no `.color`, `.depth_mm` or `.ir` is read in liftrec.py."""
    tree = ast.parse((ROOT / "gesture_daemon" / "liftrec.py").read_text(encoding="utf-8"))
    attributes = {node.attr for node in ast.walk(tree) if isinstance(node, ast.Attribute)}
    assert not attributes & {"color", "depth_mm", "ir", "tobytes", "tofile", "imwrite", "imencode"}
    imported = {alias.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) for alias in node.names}
    imported |= {alias.name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
    assert "Capture" not in imported and not imported & {"cv2", "PIL", "pickle", "imageio", "matplotlib"}
    # And where perception hands it a frame's worth of numbers, it passes detections and LiftResults, never the Capture's arrays.
    source = (ROOT / "gesture_daemon" / "perception" / "pipeline.py").read_text(encoding="utf-8")
    record = ast.get_source_segment(source, next(n for n in ast.walk(ast.parse(source))
                                                 if isinstance(n, ast.FunctionDef) and n.name == "_record"))
    used = {node.attr for node in ast.walk(ast.parse(record.lstrip())) if isinstance(node, ast.Attribute)}
    assert not used & {"color", "depth_mm", "ir"}


def test_a_lift_result_carries_only_the_windows_never_the_depth_image():
    hand = synth.hand(position=(0.0, 0.0, 0.6))
    intr = synth.intrinsics(640, 480)
    px, rel = synth.model_output(hand, intr)
    depth = synth.corrupt(synth.render(hand, intr), np.random.default_rng(0), background_m=1.6)
    out = lift.lift_hand(px, rel, depth, intr)
    assert out.windows_mm.shape == (21, liftrec.WINDOW_SAMPLES) and out.windows_mm.dtype == np.uint16
    assert liftrec.WINDOW_SAMPLES == lift.DEPTH_WINDOW_PX ** 2 == 25
    biggest = max(np.asarray(v).size for v in vars(out).values() if isinstance(v, np.ndarray))
    assert biggest == 21 * 25, "no field of a LiftResult is larger than the 525 readings: there is no frame in it to leak"
    assert out.windows_mm.size * 585 < depth.size, "525 readings of 307,200"


def test_no_line_can_be_longer_than_the_cap_and_a_picture_does_not_fit(appdata):
    assert liftrec.MAX_LINE_BYTES == 24 * 1024
    assert len(json.dumps(DEPTH.tolist())) > 50 * liftrec.MAX_LINE_BYTES, "one depth frame as JSON numbers is over a megabyte"
    recorder = liftrec.LiftRecorder("test")
    try:
        assert recorder.frame(1, 1000, INTR, 640, 480, None, [_sample() for _ in range(9)]), "more than four hands: four are written"
        with pytest.raises(liftrec.RecorderError, match="over the 24576-byte cap"):
            recorder._line({"type": "lift", "pad": "x" * liftrec.MAX_LINE_BYTES})
    finally:
        recorder.close()
    written = _lines(recorder.path)
    assert len(written[-1]["hands"]) == liftrec.MAX_HANDS
    assert max(len(line) for line in recorder.path.read_text(encoding="utf-8").splitlines()) <= liftrec.MAX_LINE_BYTES


# --------------------------------------------------------------------------- 2. one place


def test_it_writes_under_appdata_skynetos_gesture_sessions_and_nowhere_else(appdata):
    assert liftrec.sessions_dir() == appdata / "SkynetOS" / "gesture" / "sessions"
    for label in ("mediapipe", "../../../evil", "C:\\Windows\\x", "a/b\\c", "", "x" * 200):
        recorder = liftrec.LiftRecorder(label)
        recorder.close()
        assert recorder.path.parent == appdata / "SkynetOS" / "gesture" / "sessions", label
        assert recorder.path.name.endswith(liftrec.SUFFIX) and len(recorder.path.name) < 80
    everything = sorted(p for p in appdata.rglob("*") if p.is_file())
    assert everything and all(p.parent == appdata / "SkynetOS" / "gesture" / "sessions" for p in everything)
    assert all(p.suffix.lower() not in IMAGE_SUFFIXES and p.name.endswith(".lift.jsonl") for p in everything)


def test_it_refuses_the_repository_and_a_missing_appdata(monkeypatch, tmp_path):
    monkeypatch.delenv("APPDATA", raising=False)
    with pytest.raises(liftrec.RecorderError, match="APPDATA is not set"):
        liftrec.LiftRecorder("x")
    for inside in (REPO, REPO / "gesture-daemon" / "tests", ROOT):
        monkeypatch.setenv("APPDATA", str(inside))
        with pytest.raises(liftrec.RecorderError, match="inside the repository"):
            liftrec.LiftRecorder("x")
    assert not (REPO / "SkynetOS" / "gesture" / "sessions").exists() and not (ROOT / "SkynetOS").exists()


def test_a_recording_never_overwrites_another(appdata, monkeypatch):
    monkeypatch.setattr(liftrec.time, "strftime", lambda fmt: "20261130-120000")
    first = liftrec.LiftRecorder("same")
    first.close()
    with pytest.raises(FileExistsError):
        liftrec.LiftRecorder("same")


# --------------------------------------------------------------------------- 3. what it writes


class Oracle:
    name = "oracle"

    def __init__(self, intr):
        self.intr, self.hands = intr, []

    def warm(self):
        return {"name": self.name, "runtime": "cpu", "warm_ms": 0.0}

    def detect(self, color_rgb, t_ns, roi=None):
        out = []
        for h in self.hands:
            px, rel_px = synth.model_output(h, self.intr)
            image = (px / (self.intr.width, self.intr.height)).astype(np.float32)
            out.append(HandDetection(image, (rel_px / self.intr.width).astype(np.float32), "left" if h.left else "right", 0.95))
        return out

    def close(self):
        pass


def _record_a_session(frames: int = 130) -> tuple[Path, list[list]]:
    """A hand that opens, moves and closes, with a second one for part of it, through the real Perception with a recorder on."""
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(11)
    oracle = Oracle(intr)
    perception = Perception(model=oracle)
    perception.recorder = liftrec.LiftRecorder("oracle")
    path = perception.recorder.path
    live = []
    for i in range(frames):
        curl = 0.0 if i < 100 else 0.8
        # Open and leaning 20 degrees toward the lens for the first hundred frames, then a fist.
        right = synth.hand(position=(-0.10 + 0.0004 * i, 0.0, 0.60 + 0.0003 * i), yaw=8, pitch=-20, curl=(0.1, curl, curl, curl, curl))
        hands = [right]
        if 40 <= i < 70:
            hands.append(synth.hand(position=(0.14, 0.01, 0.58), yaw=-10, left=True))
        if i == 80:
            hands.append(synth.hand(position=(0.14, 0.0, 0.60), scale=0.3, left=True))        # not hand-sized: omitted, and recorded as such
        oracle.hands = hands
        depth = synth.corrupt(synth.render(hands, intr), rng, background_m=1.6, noise_mm=3.0,
                              tip_holes=synth.project(right.joints, intr)[[8, 12]], tip_hole_px=4)
        capture = Capture(seq=i, t_capture_ns=i * 16_666_667, color=np.zeros((480, 640, 3), np.uint8), depth_mm=depth, ir=None,
                          intrinsics=intr, gravity=None)
        live.append(perception.process(capture).hands)
    assert perception.record_errors == 0
    perception.close()
    return path, live


def test_what_is_written_is_text_numbers_a_line_and_says_of_itself_that_it_is_no_image(appdata):
    path, live = _record_a_session(60)
    raw = path.read_bytes()
    text = raw.decode("utf-8")                                        # it IS text
    assert b"\x00" not in raw and b"\r" not in raw and text.endswith("\n")
    lines = text.splitlines()
    assert max(len(line) for line in lines) <= liftrec.MAX_LINE_BYTES
    header, intrinsics, *frames = [json.loads(line) for line in lines]
    assert header["type"] == "lift-input" and header["format"] == liftrec.FORMAT and header["v"] == liftrec.VERSION
    assert "NO IMAGE IS IN THIS FILE AND NONE CAN BE RECONSTRUCTED FROM IT" in header["not_an_image"]
    assert "no colour and no infrared" in header["not_an_image"] and "525" in header["not_an_image"]
    assert set(header["fields"]) == {"image", "rel", "win", "palm", "out", "seg"}
    assert intrinsics["type"] == "intrinsics" and set(intrinsics) == {"type", "fx", "fy", "cx", "cy", "width", "height"}
    assert len(frames) == 60 and all(f["type"] == "lift" for f in frames), "one line a processed frame, and the intrinsics once"
    for f in frames:
        assert set(f) == {"type", "seq", "t_capture_ns", "seg", "hands"}
        assert set(f["seg"]) == {"presence", "blobs", "in_volume_share", "valid_share"}
        assert all(set(b) == {"depth_m", "near_m", "area_m2", "cells"} for b in f["seg"]["blobs"]), "figures, no rectangle, no mask"
        for h in f["hands"]:
            assert set(h) == {"side", "score", "kept", "image", "rel", "win", "palm", "out"}
            assert np.asarray(h["image"]).shape == (21, 2) and np.asarray(h["rel"]).shape == (21,)
            assert np.asarray(h["win"]).shape == (21, 25) and all(isinstance(v, int) and 0 <= v <= 65535 for row in h["win"] for v in row)
            assert set(h["palm"]) == {"mm", "samples", "ok"} and set(h["out"]) == {"z_mm", "measured", "why"}

    def biggest_list(obj) -> int:
        if isinstance(obj, list):
            return max([len(obj)] + [biggest_list(x) for x in obj])
        if isinstance(obj, dict):
            return max([0] + [biggest_list(x) for x in obj.values()])
        return 0

    assert max(biggest_list(f) for f in frames) == 25, "the longest run of numbers anywhere in the file is one 5 x 5 window"
    per_hand = sum(len(line) for line in lines[2:]) / sum(len(f["hands"]) for f in frames)
    assert 2000 < per_hand < 6000, f"{per_hand:.0f} bytes a hand: 21 points and 525 readings, not a picture"


def test_reading_refuses_what_is_not_a_lift_input_recording(appdata, tmp_path):
    handframes = tmp_path / "a-handframe-recording.jsonl"
    handframes.write_text(json.dumps({"type": "frame", "v": 1, "seq": 1, "hands": []}) + "\n", encoding="utf-8")
    with pytest.raises(liftrec.RecorderError, match="holds the lift's output, not its input"):
        list(liftrec.read_recording(handframes))
    garbage = tmp_path / "garbage.lift.jsonl"
    garbage.write_text("not json\n", encoding="utf-8")
    with pytest.raises(liftrec.RecorderError):
        list(liftrec.read_recording(garbage))
    assert R.main([str(handframes)]) == 2 and R.main([str(tmp_path / "absent.lift.jsonl")]) == 2


# --------------------------------------------------------------------------- and it is worth having: the offline re-lift


def test_a_recording_relifted_offline_gives_the_live_lift_back_exactly(appdata):
    path, live = _record_a_session()
    report, notes, diagnostics, header = R.relift(path)
    figures = diagnostics.figures()
    replay = figures["replay"]
    assert replay["joints"] == 21 * figures["hands"] and figures["hands"] >= 160
    assert replay["measured_flag_same_pct"] == 100.0, "every joint is measured-or-not exactly as it was live"
    assert replay["depth_diff_max_mm"] <= 0.011, "and at the same depth, to the 0.01 mm the recording keeps"
    assert replay["kept_changed"] == 0
    assert notes["left_out"] == {"perception:not-hand-sized": 1}, "the one detection that was not a hand is left out offline too"
    # The same hands come out, frame for frame, with the same confidence and the same size.
    relifted = report.figures()
    assert relifted["frames"] == len(live) and relifted["hand_frames"] == sum(len(h) for h in live)
    live_conf = np.concatenate([h.joint_conf for hands in live for h in hands])
    live_size = np.array([h.size_m for hands in live for h in hands])
    assert np.allclose(np.asarray(report.h_jconf).reshape(-1), live_conf, atol=1e-4)
    assert np.allclose(np.asarray(report.h_size), live_size, atol=1e-5)
    assert np.allclose(np.asarray(report.h_joints).reshape(-1, 3), np.concatenate([h.joints for hands in live for h in hands]), atol=2e-5)
    assert notes["learned"]["right"]["size_settled"] and notes["learned"]["right"]["bones_armed"] >= 15
    # What only the inputs can say is there to be read.
    # The model here is the truth (an oracle), so its depth is metric: the slope against the camera's is 1, within the tissue.
    assert figures["model_depth"]["pairs"] > 500 and 0.85 < figures["model_depth"]["slope"] < 1.15
    assert 90 <= figures["open_hands"] <= 131, "the fist's frames are left out of it: a folded finger hides its own joints"
    why = np.asarray(figures["why_pct"])
    assert why.shape == (21, len(lift.WHY_NAMES)) and np.allclose(why.sum(axis=1), 100.0)
    text = "\n".join([report.text(), diagnostics.text()])
    for line in ("RE-LIFTED offline", "-- hand.conf", "-- size_m", "-- the 20 bones", "replay check", "depth, by joint", "model depth against the camera"):
        assert line in text


def test_a_threshold_changed_offline_changes_the_answer_and_is_put_back(appdata, monkeypatch):
    path, _live = _record_a_session(60)
    before = R.relift(path)[2].figures()
    measured_before = np.asarray(before["why_pct"])[:, lift.WHY_MEASURED].mean()
    assert measured_before > 60
    monkeypatch.setattr(lift, "MODEL_AGREE_MM", lift.MODEL_AGREE_MM)   # so the override below is undone after this test
    monkeypatch.setattr(lift, "BONE_TOLERANCE", lift.BONE_TOLERANCE)
    assert R.apply_overrides(["MODEL_AGREE_MM=0.5"]) == ["lift.MODEL_AGREE_MM: 30.0 -> 0.5"]
    after = R.relift(path)[2].figures()
    why = np.asarray(after["why_pct"])
    assert why[:, lift.WHY_MEASURED].mean() < measured_before - 30, "almost no reading is within half a millimetre of the model"
    assert why[:, lift.WHY_MODEL_DISAGREES].mean() > 30 and after["replay"]["measured_flag_same_pct"] < 80
    for bad in ("MODEL_AGREE_MM", "NOPE=1", "bones=2", "BONES=3"):
        with pytest.raises(SystemExit):
            R.apply_overrides([bad])


# --------------------------------------------------------------------------- 4. off unless asked for


def _run_daemon(tmp_path: Path, *args: str, seconds: float = 2.0) -> tuple[int, str, Path]:
    appdata = tmp_path / "appdata"
    work = tmp_path / "work"
    for d in (appdata, work, tmp_path / "home", tmp_path / "temp"):
        d.mkdir(exist_ok=True)
    token = secrets.token_hex(16)
    env = dict(os.environ, SKYNET_GESTURE_TOKEN=token, APPDATA=str(appdata), TEMP=str(tmp_path / "temp"), TMP=str(tmp_path / "temp"),
               PYTHONPATH=str(ROOT), PYTHONDONTWRITEBYTECODE="1")
    env.pop("SKYNET_GESTURE_WATCH_KEY", None)
    proc = subprocess.Popen([sys.executable, "-m", "gesture_daemon", "run", "--source", "synthetic", "--port", "0", "--watch-port", "0", *args],
                            cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        line = proc.stdout.readline()
        if line.strip().startswith("{"):
            port = json.loads(line)["port"]
            with connect(f"ws://127.0.0.1:{port}/v1?token={token}", open_timeout=5) as ws:
                import time
                t_end = time.time() + seconds
                while time.time() < t_end:
                    recv_json(ws)
        proc.stdin.close()
        code = proc.wait(timeout=15)
        return code, proc.stderr.read(), appdata
    finally:
        if proc.poll() is None:
            proc.kill()


def test_without_the_flag_a_run_writes_no_recording(tmp_path):
    code, _err, appdata = _run_daemon(tmp_path, seconds=0.5)
    assert code == 0 and [p for p in appdata.rglob("*") if p.is_file()] == []


def test_the_flag_with_a_perception_that_does_no_lifting_is_refused_and_writes_nothing(tmp_path):
    code, err, appdata = _run_daemon(tmp_path, "--record-lift", "--perception", "oracle")
    assert code == 2 and "does no lifting" in err and "nothing to record" in err
    assert [p for p in appdata.rglob("*") if p.is_file()] == []


def test_run_record_lift_writes_one_numbers_only_recording_in_the_sessions_folder(tmp_path):
    model = home.model_path()
    if model is None:
        from gesture_daemon.perception.landmarks import default_model_path
        if not default_model_path().is_file():
            pytest.skip("the hand landmark model is not on this machine: the flag is tested without a subprocess above")
    code, err, appdata = _run_daemon(tmp_path, "--record-lift", "--perception", "mediapipe", seconds=3.0)
    assert code == 0, err[-2000:]
    assert "recording the lift's inputs to" in err and "no image" in err
    made = sorted(p for p in appdata.rglob("*") if p.is_file())
    assert len(made) == 1 and made[0].parent == appdata / "SkynetOS" / "gesture" / "sessions"
    assert made[0].name.endswith("-mediapipe.lift.jsonl") and made[0].suffix.lower() not in IMAGE_SUFFIXES
    kinds = [kind for kind, _ in liftrec.read_recording(made[0])]
    assert kinds[0] == "header" and kinds.count("frame") > 60, "a line for every frame the perception processed"
    assert max(len(line) for line in made[0].read_text(encoding="utf-8").splitlines()) <= liftrec.MAX_LINE_BYTES
    assert R.main([str(made[0])]) == 0, "and the offline tool reads what the daemon wrote"
    # Nothing else was written anywhere the run could reach.
    assert [p for p in (tmp_path / "work").rglob("*") if p.is_file()] == []
