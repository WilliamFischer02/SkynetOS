"""The systems check, line by line: each from the measurements it is given, with the sentence the table gives."""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys

import numpy as np
import pytest

from conftest import ROOT
from gesture_daemon import check as C
from gesture_daemon import frames as F
from gesture_daemon.frames import ModelInfo
from gesture_daemon.pipeline import RateSample
from gesture_daemon.sources.base import SourceDevice

GEMINI = SourceDevice(name="Orbbec Gemini 335", serial="CPTEST", firmware="1.8.10", usb="usb3", connection="USB3.2",
                      vid=0x2BC5, pid=0x0800)


def rate(color=60.0, depth=60.0, dropped=0) -> RateSample:
    return RateSample(seconds=1.0, fps_color=color, fps_depth=depth, fps_ir=depth, fps_frames=color, dropped=dropped)


def test_line_1_is_a_version_handshake():
    ln = C.line_sidecar(3.2)
    assert ln.state == "pass" and "HandFrame v1" in ln.value and "up 3.2 s" in ln.value


def test_line_2_no_camera_says_camera_not_found_with_what_is_on_the_bus():
    ln = C.line_camera_link("orbbec", None, "Camera not found", bus="36 USB devices present, none with Orbbec's vendor id 2BC5")
    assert ln.state == "fail" and ln.say == "Camera not found"
    assert "36 USB devices present" in ln.value and "2BC5" in ln.value


def test_line_2_usb2_says_camera_is_on_a_usb_2_port():
    usb2 = SourceDevice("Orbbec Gemini 335", "CPTEST", "1.8.10", "usb2", "USB2.1")
    ln = C.line_camera_link("orbbec", usb2, None)
    assert ln.state == "fail" and ln.say == "Camera is on a USB 2 port" and "USB2.1" in ln.value and "firmware 1.8.10" in ln.value


def test_line_2_passes_on_usb3_and_prints_firmware_and_metadata():
    ln = C.line_camera_link("orbbec", GEMINI, None, metadata="UVC metadata registered on all 2 interfaces")
    assert ln.state == "pass" and ln.say is None
    assert "USB3.2" in ln.value and "firmware 1.8.10" in ln.value and "serial CPTEST" in ln.value and "UVC metadata" in ln.value


def test_line_2_flags_old_firmware_without_failing_and_fails_only_below_the_minimum():
    old = SourceDevice("Orbbec Gemini 335", "CPTEST", "1.4.60", "usb3", "USB3.2")
    ln = C.line_camera_link("orbbec", old, None, firmware_note="firmware 1.4.60 is older than the recommended 1.8.10: update with OrbbecViewer")
    assert ln.state == "pass" and "update with OrbbecViewer" in ln.value
    ln = C.line_camera_link("orbbec", old, None, firmware_note="too old", firmware_too_old=True)
    assert ln.state == "fail" and "OrbbecViewer" in ln.say


def test_line_2_unknown_connection_is_not_passed_off_as_usb3():
    odd = SourceDevice("Orbbec Gemini 335", "CPTEST", "1.8.10", "unknown", "")
    assert C.line_camera_link("orbbec", odd, None).state == "fail"
    assert C.line_camera_link("synthetic", None, None).state == "skip"


@pytest.mark.parametrize("color, depth, state", [
    (60.0, 60.0, "pass"), (59.8, 60.1, "pass"), (57.01, 62.99, "pass"),
    (60.0, 55.1, "fail"), (56.9, 60.0, "fail"), (30.0, 30.0, "fail"), (64.0, 60.0, "fail"),
])
def test_line_3_is_within_five_percent_of_nominal_or_names_the_short_stream(color, depth, state):
    ln = C.line_camera_streams(True, 60.0, rate(color, depth), True, "color 640x480 @ 60 RGB")
    assert ln.state == state
    assert f"{depth:.1f} fps depth" in ln.value and f"{color:.1f} fps colour of 60" in ln.value and "over 1.00 s" in ln.value
    if state == "fail":
        assert ("Depth is at" in ln.say) == (abs(depth - 60) > 3) and ("Colour is at" in ln.say) == (abs(color - 60) > 3)


def test_line_3_without_an_open_camera_or_without_depth():
    assert C.line_camera_streams(False, 60.0, None, False).say == "Camera not found"
    ln = C.line_camera_streams(True, 60.0, rate(60.0, 0.0), False)
    assert ln.state == "fail" and "There is no depth stream" in ln.say


def test_line_4_depth_quality():
    assert C.line_depth_quality(False, False, None, None, False).state == "skip"
    ln = C.line_depth_quality(True, True, 0.931, None, False)
    assert ln.state == "skip" and "93.1% of the frame has depth" in ln.value and "not calibrated" in ln.value
    ln = C.line_depth_quality(True, True, 0.93, 0.88, True)
    assert ln.state == "pass" and "88.0% valid depth inside the interaction box" in ln.value and "no stored baseline" in ln.value
    assert "fixed floor 70%" in ln.value
    ln = C.line_depth_quality(True, True, 0.93, 0.41, True)
    assert ln.state == "fail" and ln.say == "Depth has holes here"
    assert C.line_depth_quality(True, False, None, None, True).state == "fail"
    assert C.line_depth_quality(True, True, 0.9, None, True).state == "fail"       # calibrated, but the box is out of view


def test_line_4_uses_the_stored_baseline_less_a_margin_when_the_calibration_carries_one():
    # Baseline 95 %, margin 10 points: the line passes at 85 % and above, whatever the fixed floor is.
    ok = C.line_depth_quality(True, True, 0.93, 0.86, True, baseline=0.95)
    assert ok.state == "pass" and "stored baseline 95.0%" in ok.value and "at least 85.0%" in ok.value
    assert "fixed floor" not in ok.value
    low = C.line_depth_quality(True, True, 0.93, 0.84, True, baseline=0.95)
    assert low.state == "fail" and low.say == "Depth has holes here"
    # 84 % would have PASSED the fixed 70 % floor: the baseline is what is held to now.
    assert C.line_depth_quality(True, True, 0.93, 0.84, True).state == "pass"
    # And a desk that was only ever 60 % valid is not failed for being what it always was.
    assert C.line_depth_quality(True, True, 0.7, 0.55, True, baseline=0.60).state == "pass"
    assert C.line_depth_quality(True, True, 0.7, 0.55, True).state == "fail"


def _cal(pitch_deg: float) -> F.DaemonCalibration:
    a = math.radians(pitch_deg)
    r = np.array([[1, 0, 0], [0, -math.cos(a), -math.sin(a)], [0, math.sin(a), -math.cos(a)]])
    return F.DaemonCalibration.from_wire({"rotation": r.reshape(-1).tolist(), "translation": [0, 0, 0], "box": [0.2, 0.2, 0.2],
                                          "desk_y": 0.0, "keyboard": None, "hand_size_m": {"left": None, "right": None}})


def test_line_5_camera_moved_is_the_angle_to_the_calibrated_gravity():
    def g(p):
        return (0.0, math.cos(math.radians(p)), math.sin(math.radians(p)))

    assert C.gravity_angle_deg(g(30), g(31.5)) == pytest.approx(1.5, abs=1e-6)
    ln = C.line_camera_moved(True, g(30.0), 200, None)
    assert ln.state == "skip" and "gravity (0.000, 0.866, 0.500) from 200 samples" in ln.value
    ln = C.line_camera_moved(True, g(31.0), 200, _cal(30.0))
    assert ln.state == "pass" and "1.00 degrees" in ln.value
    ln = C.line_camera_moved(True, g(33.0), 200, _cal(30.0))
    assert ln.state == "fail" and ln.say == "Camera has moved. Recalibrate placement" and "3.00 degrees" in ln.value
    assert C.line_camera_moved(True, None, 0, _cal(30.0)).state == "fail"          # a silent IMU is not a pass
    assert C.line_camera_moved(False, None, 0, None).state == "skip"


def test_line_6_says_gpu_or_cpu_plainly_and_fails_without_a_model():
    assert C.model_sentence("litert", "gpu", 1.9, "RTX 5070, Direct3D 12") == "litert on GPU (RTX 5070, Direct3D 12): 1.9 ms"
    assert C.model_sentence("mediapipe", "cpu", 16.0) == "mediapipe on CPU: 16.0 ms, over the 10 ms budget"
    assert C.model_sentence("litert", "cpu", 3.6, "ignored on the CPU") == "litert on CPU: 3.6 ms"
    assert C.model_sentence("litert", "gpu", 10.0) == "litert on GPU: 10.0 ms"            # at the budget is not over it

    slow = ModelInfo("mediapipe-hand-landmarker (mediapipe 1.2.3, Windows)", "cpu", 41.7)
    ln = C.line_model("orbbec", slow, None, [5.0, 6.0, 7.0], label="mediapipe", timed_ms=16.0)
    assert ln.state == "pass" and ln.value.startswith("mediapipe on CPU: 16.0 ms, over the 10 ms budget")
    assert "mediapipe-hand-landmarker" in ln.value and "over 3 frames" in ln.value
    # Without a timing taken in this run, the load-time figure is shown and SAID to be that.
    ln = C.line_model("orbbec", slow, None, [], label="mediapipe")
    assert ln.value.startswith("mediapipe on CPU: 41.7 ms, over the 10 ms budget (timed when the model loaded)")
    assert "no frame went through it" in ln.value

    fast = ModelInfo("mediapipe-landmarks-litert (ai-edge-litert, Windows)", "gpu", 0.9)
    ln = C.line_model("orbbec", fast, None, [1.8], label="litert", timed_ms=0.94, gpu_detail="NVIDIA GeForce RTX 5070, Direct3D 12")
    assert ln.value.startswith("litert on GPU (NVIDIA GeForce RTX 5070, Direct3D 12): 0.9 ms;")
    fallback = ModelInfo("mediapipe-landmarks-litert (ai-edge-litert, Windows)", "cpu", 3.6)
    ln = C.line_model("orbbec", fallback, None, [], label="litert", timed_ms=3.6,
                      note="GPU path unavailable: dxcompiler.dll not found (see README)")
    assert ln.state == "pass" and ln.value.startswith("litert on CPU: 3.6 ms")
    assert "GPU path unavailable: dxcompiler.dll not found (see README)" in ln.value
    ln = C.line_model("orbbec", None, "gesture_daemon.perception is not importable: ImportError", [])
    assert ln.state == "fail" and "not importable" in ln.value and ln.say == "Landmark model did not load"
    assert C.line_model("replay", None, None, []).state == "skip"


def test_lines_7_and_8_skip_and_never_fail():
    cases = [
        C.line_watch_link("no pairing key given to the daemon", 7422, False, 0.0, None, None, None, 0, 0, 1.0),
        C.line_watch_link("", 7422, False, 0.0, None, None, None, 0, 4, 1.0),
        C.line_watch_clock(False, None, None, 0, False, None),
        C.line_watch_clock(True, None, None, 0, False, 12.0),
        C.line_watch_clock(True, 61.0, 40.0, 4, False, 12.0),
    ]
    assert all(ln.state == "skip" and ln.value and ln.say for ln in cases)
    assert cases[0].say == "Watch not streaming. Camera-only mode" and cases[2].say == "No sync yet. Rotate your wrist"
    assert "no verified datagram on UDP 7422 in 1.00 s (4 datagrams refused)" in cases[1].value
    ok = C.line_watch_link("", 7422, True, 99.6, 81, "SM-L310", "192.168.1.50:40000", 2, 0, 1.0)
    assert ok.state == "pass" and "battery 81 %" in ok.value and "99.6 gyro samples a second" in ok.value and "2 datagrams lost" in ok.value
    ok = C.line_watch_clock(True, 61.2, 2.4, 6, True, 11.0)
    assert ok.state == "pass" and "link delay 61.2 ms" in ok.value and "spread 2.4 ms over 6 estimates" in ok.value


# --------------------------------------------------------------------------- the command


def _cli(*args: str, env: dict | None = None, timeout: float = 60.0) -> subprocess.CompletedProcess:
    full = dict(os.environ)
    full.pop("SKYNET_GESTURE_WATCH_KEY", None)
    full.pop("SKYNET_GESTURE_TOKEN", None)
    full.update(env or {})
    return subprocess.run([sys.executable, "-m", "gesture_daemon", *args], cwd=ROOT, env=full, capture_output=True,
                          text=True, timeout=timeout, stdin=subprocess.DEVNULL)


def test_check_command_on_the_synthetic_source_prints_eight_measured_lines():
    out = _cli("check", "--source", "synthetic", "--watch-port", "0")
    assert out.returncode == 0, out.stderr
    lines = [ln for ln in out.stdout.splitlines() if ln.startswith("[")]
    assert len(lines) == 8 and lines[0].startswith("[PASS]  1 sidecar")
    assert "[PASS]  3 camera-streams" in out.stdout and "fps depth" in out.stdout
    print("\n" + out.stdout)


def test_check_json_is_one_valid_check_message_on_stdout_and_nothing_else():
    out = _cli("check", "--source", "synthetic", "--watch-port", "0", "--json")
    assert out.returncode == 0, out.stderr
    assert out.stdout.count("\n") == 1                              # one line: stdout is the JSON and only the JSON
    msg = F.parse_message(json.loads(out.stdout))
    assert isinstance(msg, F.DaemonCheck) and [ln.n for ln in msg.lines] == list(range(1, 9))
    assert 900 < msg.took_ms < 5000


def _skip_if_a_camera_is_on_the_bus() -> None:
    """
    These two tests run the real Orbbec path, which OPENS the camera when there is one. Somebody may
    be using it. So Windows is asked first what is on the USB bus (a read that opens nothing), and
    with an Orbbec device there the test is skipped without the SDK ever being started.
    """
    from gesture_daemon import usbbus

    present = usbbus.present_usb_devices()
    if present is None:
        pytest.skip("the USB bus could not be read, so a camera cannot be ruled out")
    if any(d["vid"] == usbbus.ORBBEC_VID for d in present):
        pytest.skip("an Orbbec camera is on the bus: not opened by a test")


def test_check_with_no_camera_fails_line_2_with_camera_not_found_and_does_not_crash():
    """Runs the real Orbbec path. With a Gemini attached this test has nothing to say and is skipped."""
    _skip_if_a_camera_is_on_the_bus()
    out = _cli("check", "--json", "--perception", "null", "--watch-port", "0", timeout=120)
    assert out.returncode in (0, 1), out.stderr
    assert "Traceback" not in out.stderr
    msg = F.parse_message(json.loads(out.stdout.strip().splitlines()[-1]))
    by = {ln.id: ln for ln in msg.lines}
    if by["camera-link"].state != "fail" or by["camera-link"].say != "Camera not found":
        pytest.skip("an Orbbec camera is attached: " + by["camera-link"].value)
    assert out.returncode == 1
    assert "USB devices present" in by["camera-link"].value or "could not be read" in by["camera-link"].value
    assert by["camera-streams"].state == "fail" and by["sidecar"].state == "pass"
    assert by["depth-quality"].state == "skip" and by["camera-moved"].state == "skip"
    assert by["model"].state == "fail"                               # --perception null: said plainly, not hidden
    assert by["watch-link"].state == "skip" and by["watch-clock"].state == "skip"
    print("\n" + C.format_lines(msg))


def test_devices_command_with_no_camera_says_so_and_exits_1():
    _skip_if_a_camera_is_on_the_bus()
    out = _cli("devices", timeout=120)
    assert "Traceback" not in out.stderr and "Traceback" not in out.stdout
    if out.returncode == 0:
        pytest.skip("an Orbbec camera is attached")
    assert out.returncode == 1 and "Camera not found" in out.stdout and "pyorbbecsdk2" in out.stdout
