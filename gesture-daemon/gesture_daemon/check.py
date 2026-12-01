"""
The systems check, lines 1 to 8 (docs/13-GESTURE.md § Systems check). SkynetOS answers 9 and 10.

Every line is a MEASUREMENT taken in this run: `run_check` marks the source's counters, waits one
second, marks them again, and builds every figure from the difference. No line passes without a
`value`, and a line that could not be measured says so instead of passing.

Each line is its own small function of the measurements it needs, so each is tested without a
camera or a watch (tests/test_check.py). `run_check` gathers the measurements from a live Runtime:
the same code answers a `check` request on the socket and `python -m gesture_daemon check`.

The watch never fails the check: lines 7 and 8 are 'pass' or 'skip', never 'fail' (S11).
"""
from __future__ import annotations

import math
import os
import platform
import time

import numpy as np

from . import HAND_FRAME_VERSION, __version__, clock
from .frames import CheckLine, DaemonCalibration, DaemonCheck, ModelInfo
from .pipeline import RateSample, percentile
from .sources.base import SourceDevice

#: "within 5 % of nominal over one second".
RATE_TOLERANCE = 0.05
#: Gravity within this of the calibrated one (*start*).
GRAVITY_LIMIT_DEG = 2.0
#: Valid-depth share inside the interaction box: "above the stored baseline less a margin". The
#: baseline is `DaemonCalibration.depth_baseline`; this is the margin, in share points (*start*).
DEPTH_MARGIN = 0.10
#: ...and the fixed floor held when a calibration carries no baseline (hand-frame.ts says 70 %).
DEPTH_FLOOR = 0.70
#: The allowance for landmark inference in the 60 ms motion-to-intent budget (docs/13).
INFERENCE_BUDGET_MS = 10.0

SAY_NOT_FOUND = "Camera not found"
SAY_USB2 = "Camera is on a USB 2 port"
SAY_HOLES = "Depth has holes here"
SAY_MOVED = "Camera has moved. Recalibrate placement"
SAY_NO_WATCH = "Watch not streaming. Camera-only mode"
SAY_NO_SYNC = "No sync yet. Rotate your wrist"


def line_sidecar(uptime_s: float) -> CheckLine:
    return CheckLine(1, "sidecar", "pass",
                     f"gesture-daemon {__version__}, HandFrame v{HAND_FRAME_VERSION}, Python {platform.python_version()}, "
                     f"pid {os.getpid()}, up {uptime_s:.1f} s")


def line_camera_link(source_kind: str, device: SourceDevice | None, error: str | None,
                     bus: str | None = None, metadata: str | None = None, firmware_note: str | None = None,
                     firmware_too_old: bool = False) -> CheckLine:
    if source_kind != "orbbec":
        return CheckLine(2, "camera-link", "skip", f"source is {source_kind}: no camera opened")
    if device is None:
        seen = bus or "the USB bus was not read"
        detail = f" ({error})" if error and error != SAY_NOT_FOUND else ""
        return CheckLine(2, "camera-link", "fail", f"no Orbbec camera opened{detail}; {seen}", SAY_NOT_FOUND)
    value = f"{device.name} on {device.connection or 'an unnamed connection'}, firmware {device.firmware}, serial {device.serial}"
    if metadata:
        value += f"; {metadata}"
    if firmware_note:
        value += f"; {firmware_note}"
    if device.usb == "usb2":
        return CheckLine(2, "camera-link", "fail", value, SAY_USB2)
    if device.usb != "usb3":
        return CheckLine(2, "camera-link", "fail", value,
                         f"Could not confirm a USB 3 port: the camera reported {device.connection or 'nothing'!r}")
    if firmware_too_old:
        return CheckLine(2, "camera-link", "fail", value, "Camera firmware is too old for this SDK. Update it with OrbbecViewer")
    return CheckLine(2, "camera-link", "pass", value)


def line_camera_streams(source_open: bool, nominal: float, rate: RateSample | None, has_depth: bool,
                        streams: str = "", require_depth: bool = True) -> CheckLine:
    if not source_open or rate is None:
        return CheckLine(3, "camera-streams", "fail", "no streams running: the camera is not open", SAY_NOT_FOUND)
    if nominal <= 0:
        return CheckLine(3, "camera-streams", "fail", f"{rate.fps_color:.1f} fps measured, but the source names no nominal rate",
                         "The source did not say what rate it should run at")
    value = (f"{rate.fps_depth:.1f} fps depth, {rate.fps_color:.1f} fps colour of {nominal:g} over {rate.seconds:.2f} s; "
             f"{rate.dropped} dropped")
    if streams:
        value += f"; {streams}"
    short: list[str] = []
    if abs(rate.fps_color - nominal) > RATE_TOLERANCE * nominal:
        short.append(f"Colour is at {rate.fps_color:.1f} fps of {nominal:g} ({(rate.fps_color - nominal) / nominal:+.1%})")
    if require_depth:
        if not has_depth:
            short.append("There is no depth stream")
        elif abs(rate.fps_depth - nominal) > RATE_TOLERANCE * nominal:
            short.append(f"Depth is at {rate.fps_depth:.1f} fps of {nominal:g} ({(rate.fps_depth - nominal) / nominal:+.1%})")
    if short:
        return CheckLine(3, "camera-streams", "fail", value, ". ".join(short))
    return CheckLine(3, "camera-streams", "pass", value)


def line_depth_quality(source_open: bool, has_depth: bool, frame_share: float | None, box_share: float | None,
                       calibrated: bool, baseline: float | None = None) -> CheckLine:
    if not source_open:
        return CheckLine(4, "depth-quality", "skip", "not measured: the camera is not open")
    if not has_depth or frame_share is None:
        return CheckLine(4, "depth-quality", "fail", "no depth frame arrived in the measuring second", SAY_HOLES)
    if not calibrated:
        return CheckLine(4, "depth-quality", "skip",
                         f"{frame_share:.1%} of the frame has depth; no interaction box yet (not calibrated)")
    if box_share is None:
        return CheckLine(4, "depth-quality", "fail",
                         f"{frame_share:.1%} of the frame has depth, but the interaction box is outside the camera's view",
                         "The interaction box is not in view. Recalibrate placement")
    if baseline is not None:
        floor = baseline - DEPTH_MARGIN
        against = f"stored baseline {baseline:.1%}, margin {DEPTH_MARGIN:.0%}: must be at least {floor:.1%}"
    else:
        floor = DEPTH_FLOOR
        against = f"fixed floor {DEPTH_FLOOR:.0%}: the calibration carries no stored baseline"
    value = (f"{box_share:.1%} valid depth inside the interaction box, {frame_share:.1%} over the whole frame "
             f"({against})")
    if box_share < floor:
        return CheckLine(4, "depth-quality", "fail", value, SAY_HOLES)
    return CheckLine(4, "depth-quality", "pass", value)


def gravity_angle_deg(a, b) -> float:
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    if na < 1e-9 or nb < 1e-9:
        return 180.0
    return math.degrees(math.acos(max(-1.0, min(1.0, float(a @ b) / (na * nb)))))


def line_camera_moved(source_open: bool, gravity, samples: int, calibration: DaemonCalibration | None,
                      magnitude: float | None = None) -> CheckLine:
    """`magnitude` is the accelerometer reading's length in m/s^2 before it was normalised: about 9.8 when still."""
    if not source_open:
        return CheckLine(5, "camera-moved", "skip", "not measured: the camera is not open")
    if gravity is None:
        return CheckLine(5, "camera-moved", "fail", "the camera's IMU gave no gravity reading",
                         "The camera's motion sensor is silent, so a moved camera cannot be noticed")
    g = f"gravity ({gravity[0]:.3f}, {gravity[1]:.3f}, {gravity[2]:.3f}) from {samples} samples"
    if magnitude is not None:
        g += f", the accelerometer reading {magnitude:.2f} m/s^2"
        if not 9.3 <= magnitude <= 10.3:
            # A reading that is not about 1 g is a camera being moved, or a sensor that is not saying metres.
            return CheckLine(5, "camera-moved", "fail", g + ", which is not the 9.8 a still camera reads",
                             "The camera is moving, or its motion sensor is misreporting. Hold it still and check again")
    if calibration is None:
        return CheckLine(5, "camera-moved", "skip", f"{g}; nothing stored to compare with (not calibrated)")
    angle = gravity_angle_deg(gravity, calibration.gravity_camera())
    value = f"{angle:.2f} degrees from the calibrated gravity (limit {GRAVITY_LIMIT_DEG:g}); {g}"
    if angle > GRAVITY_LIMIT_DEG:
        return CheckLine(5, "camera-moved", "fail", value, SAY_MOVED)
    return CheckLine(5, "camera-moved", "pass", value)


def model_sentence(label: str, runtime: str, ms: float, gpu_detail: str = "") -> str:
    """
    "litert on GPU (NVIDIA GeForce RTX 5070, Direct3D 12): 1.9 ms" or
    "mediapipe on CPU: 16.0 ms, over the 10 ms budget". GPU or CPU, in plain words, with the figure.
    """
    where = "GPU" if runtime == "gpu" else "CPU"
    detail = f" ({gpu_detail})" if runtime == "gpu" and gpu_detail else ""
    over = f", over the {INFERENCE_BUDGET_MS:g} ms budget" if ms > INFERENCE_BUDGET_MS else ""
    return f"{label} on {where}{detail}: {ms:.1f} ms{over}"


def line_model(source_kind: str, model: ModelInfo | None, error: str | None, infer_ms: list[float],
               label: str = "", timed_ms: float | None = None, gpu_detail: str = "", note: str = "",
               omitted: int = 0) -> CheckLine:
    """
    `timed_ms` is one warm inference timed in THIS run; without one the figure from when the model
    loaded is shown and said to be that. `note` is why the model is not on the GPU, when it asked.
    `omitted` is how many hands have been left out of frames since the daemon started because they
    could not be described inside the bounds SkynetOS accepts; said only when it is not zero.
    """
    if model is None:
        if source_kind == "replay":
            return CheckLine(6, "model", "skip", "replay source: the recording already holds the hands, no model is loaded")
        why = error or "no landmark model is loaded"
        return CheckLine(6, "model", "fail", why, "Landmark model did not load")
    ms = timed_ms if timed_ms is not None else model.warm_ms
    value = model_sentence(label or model.name, model.runtime, ms, gpu_detail)
    if timed_ms is None:
        value += " (timed when the model loaded)"
    if label and label != model.name:
        value += f"; {model.name}"
    if note:
        value += f"; {note}"
    if infer_ms:
        value += (f"; per frame {percentile(infer_ms, 50):.2f} ms median, {percentile(infer_ms, 95):.2f} ms p95 "
                  f"over {len(infer_ms)} frames this second")
    else:
        value += "; no frame went through it in the measuring second"
    if omitted > 0:
        value += f"; {omitted} hand{'s' if omitted != 1 else ''} left out of frames since start (not describable as a hand)"
    return CheckLine(6, "model", "pass", value)


def line_watch_link(note: str, port: int, streaming: bool, rate_hz: float, battery: float | None, model: str | None,
                    address: str | None, lost: int, dropped: int, seconds: float) -> CheckLine:
    if note:
        return CheckLine(7, "watch-link", "skip", note, SAY_NO_WATCH)
    if not streaming:
        extra = f" ({dropped} datagrams refused)" if dropped else ""
        return CheckLine(7, "watch-link", "skip", f"no verified datagram on UDP {port} in {seconds:.2f} s{extra}", SAY_NO_WATCH)
    bat = "battery not reported" if battery is None else f"battery {battery:g} %"
    return CheckLine(7, "watch-link", "pass",
                     f"{model or 'watch'} at {address}, {bat}, {rate_hz:.1f} gyro samples a second over {seconds:.2f} s, "
                     f"{lost} datagrams lost")


def line_watch_clock(streaming: bool, delay_ms: float | None, jitter_ms: float | None, count: int, stable: bool,
                     rtt_ms: float | None) -> CheckLine:
    if not streaming:
        return CheckLine(8, "watch-clock", "skip", "no link delay estimate: no watch is streaming", SAY_NO_SYNC)
    rtt = "" if rtt_ms is None else f"; ping round trip {rtt_ms:.1f} ms"
    if delay_ms is None:
        return CheckLine(8, "watch-clock", "skip", f"no link delay estimate yet{rtt}", SAY_NO_SYNC)
    spread = "one estimate" if jitter_ms is None else f"spread {jitter_ms:.1f} ms over {count} estimates"
    value = f"link delay {delay_ms:.1f} ms, {spread}{rtt}"
    if not stable:
        return CheckLine(8, "watch-clock", "skip", value + "; not yet stable", SAY_NO_SYNC)
    return CheckLine(8, "watch-clock", "pass", value)


def run_check(rt, measure_s: float = 1.0) -> DaemonCheck:
    """Lines 1 to 8 from a live Runtime. Blocks for `measure_s` (one second) while the rates are measured."""
    t0 = time.perf_counter()
    p = rt.pipeline
    src = p.source
    watch = rt.watch

    p.opened_once.wait(timeout=30.0)             # a camera on USB 2 can take 20 s to identify itself
    # A source that has only just opened is given a moment to be flowing before the second is counted.
    settle_until = time.perf_counter() + 1.0
    while p.source_open and p.frames_total < 5 and time.perf_counter() < settle_until:
        time.sleep(0.02)
    a = p.rates()
    time.sleep(measure_s)
    b = p.rates()
    rate = p.rate_between(a, b)
    infer_window = p.infer_since(a[0])           # only the frames that went through the model in this second

    is_open = bool(p.source_open)
    device = src.device() if is_open else None
    streams = src.streams() if is_open else []
    has_depth = any(s.kind == "depth" for s in streams) and rate.fps_depth > 0
    lines: list[CheckLine] = [line_sidecar(clock.now_ns() / 1e9)]

    bus = metadata = fw_note = None
    too_old = False
    if src.kind == "orbbec":
        from . import usbbus  # noqa: WPS433
        from .sources.orbbec import FIRMWARE_MINIMUM, firmware_note, parse_version  # noqa: WPS433

        if device is None:
            bus = usbbus.bus_summary()
        else:
            metadata = usbbus.metadata_sentence()
            fw_note = firmware_note(device.firmware)
            v = parse_version(device.firmware)
            too_old = bool(v) and v < FIRMWARE_MINIMUM
    lines.append(line_camera_link(src.kind, device, p.source_error, bus, metadata, fw_note, too_old))

    described = ", ".join(s.describe() for s in streams if s.kind in ("color", "depth", "ir"))
    agree = getattr(src, "clock_check", lambda: None)() if is_open else None
    if agree is not None:
        # The daemon stamps frames at ARRIVAL. The camera's own stamps are a cross-check, said here.
        if agree["usable"]:
            described += (f"; camera clock agrees with arrival: {agree['step_ms']['median']:.2f} ms steps, jitter "
                          f"{agree['jitter_ms']:.2f} ms, drift {agree['drift_ppm']:+.0f} ppm over {agree['span_s']:.1f} s")
        else:
            described += (f"; camera's own timestamps unusable ({agree.get('reason') or str(agree['zero_or_backwards']) + ' did not advance'}): "
                          "arrival stamps are used and are not affected")
    notes = src.notes() if is_open else []
    if notes:
        described += ("; " if described else "") + "; ".join(notes)
    lines.append(line_camera_streams(is_open, src.nominal_fps(), rate if is_open else None, has_depth, described,
                                     require_depth=src.kind != "replay"))
    measured_frames = rate.fps_frames > 0
    lines.append(line_depth_quality(is_open and src.kind != "replay", has_depth and measured_frames,
                                    p.last_depth_share_frame if measured_frames else None,
                                    p.last_depth_share_box if measured_frames else None, p.calibration is not None,
                                    p.calibration.depth_baseline if p.calibration is not None else None))
    magnitude = getattr(src, "gravity_magnitude", lambda: None)() if is_open else None
    lines.append(line_camera_moved(is_open and src.kind != "replay", src.gravity() if is_open else None,
                                   src.gravity_samples(), p.calibration, magnitude))
    timed = p.timed_inference() if p.model is not None else None       # one warm inference, timed now
    detail = ""
    if p.model is not None and p.model.runtime == "gpu":
        from . import gpuinfo  # noqa: WPS433
        detail = gpuinfo.gpu_detail()
    lines.append(line_model(src.kind, p.model, p.model_error, infer_window, label=getattr(rt, "label", ""),
                            timed_ms=timed, gpu_detail=detail, note=str(getattr(p.perception, "gpu_note", "") or ""),
                            omitted=int(getattr(p, "hands_omitted_total", 0) or 0)))

    if watch is None:
        lines.append(line_watch_link(rt.watch_note or "the watch is not being listened for", rt.watch_port, False, 0.0,
                                     None, None, None, 0, 0, measure_s))
        lines.append(line_watch_clock(False, None, None, 0, False, None))
    else:
        link, tracker = watch.link, watch.tracker
        now = clock.now_ns()
        streaming = link.streaming(now)
        addr = f"{link.address[0]}:{link.address[1]}" if link.address else None
        model = (link.hello or {}).get("model") if isinstance(link.hello, dict) else None
        model = "".join(c for c in model[:48] if c.isprintable()) if isinstance(model, str) else None
        lines.append(line_watch_link("", watch.port, streaming, link.rate_hz(now), link.battery,
                                     model or None, addr, link.counters.lost, link.counters.dropped(),
                                     rate.seconds))
        lines.append(line_watch_clock(streaming, tracker.delay_ms, tracker.jitter_ms, tracker.count, tracker.stable,
                                      link.rtt_ms()))
    return DaemonCheck(lines=lines, took_ms=(time.perf_counter() - t0) * 1000.0)


def format_lines(check: DaemonCheck) -> str:
    """The check as text for a terminal: one line a check, the thing to do under a failed one."""
    mark = {"pass": "PASS", "fail": "FAIL", "skip": "SKIP"}
    out = []
    for ln in check.lines:
        out.append(f"[{mark[ln.state]}] {ln.n:>2} {ln.id:<15} {ln.value}")
        if ln.say and ln.state != "pass":
            out.append(f"          -> {ln.say}")
    failed = sum(1 for ln in check.lines if ln.state == "fail")
    out.append(f"{len(check.lines)} lines, {failed} failed, in {check.took_ms:.0f} ms")
    return "\n".join(out)
