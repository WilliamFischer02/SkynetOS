"""
The Orbbec source: the Gemini 335 through pyorbbecsdk2. The only module that opens a camera.

Coded against pyorbbecsdk2 2.1.3 (PyPI, 2026-10-30; import name `pyorbbecsdk`), from the type stubs
and examples that wheel ships. STATUS: first run on a Gemini 335 (firmware 1.4.60, USB 3.2) on
2026-11-29, the evening it was written. What that run showed, and the one thing it found wrong
(frames queued by the SDK while the exposure settled were handed over in a burst, so the first
second read 70 fps on a 60 fps stream; the queue is now emptied before the first read), is in
gesture-daemon/README.md. `plan_streams` and the helpers below it are pure and are unit-tested;
what touches a device is checked by running `devices`, `check` and `probe` against the camera.

What it does, in order:

  1. Enumerates. Only a device with Orbbec's USB vendor id (0x2BC5) is ever opened: never a webcam.
  2. Reads the connection ("USB3.2", "USB2.0"...) and the firmware version from the device.
  3. Reads the stream profiles the device ACTUALLY offers and plans from them (`plan_streams`):
     colour at 60 fps in a size the camera can hardware-align depth to, and the depth profile the
     device itself lists for that colour profile under hardware depth-to-colour alignment
     (`Pipeline.get_d2c_depth_profile_list(colour, OBAlignMode.HW_MODE)`), preferring 848 x 480.
     The Gemini 335's alignment chip only targets colour at 640x480, 640x360 and smaller (datasheet
     V1.6), which is why colour is not opened at 1280x720. Nothing is assumed: if the device lists
     no hardware-aligned pair, the plan falls back to software alignment and says so.
  4. Opens colour + aligned depth + left infrared on one pipeline, and the accelerometer and
     gyroscope on a second one (the SDK's own multi-stream example does the same), for gravity.
  5. Fixes the colour exposure: lets auto-exposure settle for a moment, reads the value it chose,
     turns auto off and writes that value back, clamped to what one frame period allows. Auto
     exposure in a dim room is what held the old webcam rig to 26 fps.

Timing: every Capture is stamped with the daemon's clock when `wait_for_frames` returns. Device
timestamps are not used: Windows withholds UVC frame metadata until a registry step is taken as an
administrator (pyorbbecsdk/shared/setup_env.py), and without it they are not to be trusted.

This module never updates firmware, never writes the registry, and never writes a frame to disk.
"""
from __future__ import annotations

import contextlib
import os
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable

import numpy as np

from .. import clock
from ..types import Capture, Intrinsics
from .base import Source, SourceDevice, SourceError, StreamInfo

ORBBEC_VID = 0x2BC5
GEMINI_335_PID = 0x0800
#: The firmware Orbbec SDK 2.x recommends for the Gemini 330 series, and the oldest it supports.
FIRMWARE_RECOMMENDED = (1, 8, 10)
FIRMWARE_MINIMUM = (1, 2, 20)

#: Colour formats in the order we would rather receive them: cheapest to turn into RGB first.
COLOR_FORMATS = ("RGB", "BGR", "YUYV", "YUY2", "UYVY", "NV12", "NV21", "I420", "MJPG")
#: Colour sizes the Gemini 335 can hardware-align depth to (datasheet V1.6), best first.
COLOR_SIZES = ((640, 480), (640, 360), (424, 240), (320, 240), (320, 180))
DEPTH_PREFERRED = (848, 480)
IR_FORMATS = ("Y8", "Y10", "Y12", "Y16")
WANT_FPS = 60

_sdk_module = None
_sdk_lock = threading.Lock()


@contextlib.contextmanager
def _stdout_to_stderr():
    """
    The SDK's native side prints to the process's stdout ("load extensions from ..."). stdout is
    where `check --json` puts its one JSON document, so anything the SDK says goes to stderr instead.
    """
    try:
        sys.stdout.flush()
        saved = os.dup(1)
    except (OSError, ValueError):
        yield
        return
    try:
        os.dup2(2, 1)
        yield
    finally:
        os.dup2(saved, 1)
        os.close(saved)


def sdk():
    """Import pyorbbecsdk once, quietly, with its file log switched off (it would write ./Log otherwise)."""
    global _sdk_module
    with _sdk_lock:
        if _sdk_module is None:
            with _stdout_to_stderr():
                try:
                    import pyorbbecsdk as ob  # noqa: WPS433
                except Exception as e:  # ImportError, or a missing Visual C++ runtime
                    raise SourceError(f"pyorbbecsdk2 could not be loaded: {type(e).__name__}: {e}") from e
                try:
                    ob.Context.set_logger_to_file(ob.OBLogLevel.NONE, "")
                    ob.Context.set_logger_to_console(ob.OBLogLevel.NONE)
                except Exception:
                    pass
            _sdk_module = ob
        return _sdk_module


def sdk_version() -> str:
    ob = sdk()
    try:
        return f"pyorbbecsdk2 {ob.__version__}, Orbbec SDK {ob.get_version()}"
    except Exception:
        return "pyorbbecsdk2 (version unreadable)"


# --------------------------------------------------------------------------- pure helpers (tested)


def usb_kind(connection: str) -> str:
    """The SDK's connection string -> 'usb3' | 'usb2' | 'unknown' (hand-frame.ts DeviceInfo.usb)."""
    c = (connection or "").upper().replace(" ", "")
    if c.startswith("USB3"):
        return "usb3"
    if c.startswith("USB2") or c.startswith("USB1"):
        return "usb2"
    return "unknown"


def parse_version(text: str) -> tuple[int, ...]:
    """'1.8.10' or 'v1.8.10-rc' -> (1, 8, 10). Unreadable parts stop the parse; () when nothing is readable."""
    out: list[int] = []
    for part in (text or "").strip().lstrip("vV").split("."):
        digits = ""
        for ch in part:
            if ch.isdigit():
                digits += ch
            else:
                break
        if not digits:
            break
        out.append(int(digits))
    return tuple(out)


def firmware_note(firmware: str) -> str | None:
    """What to say about a firmware version, or None when it is the recommended one or newer."""
    v = parse_version(firmware)
    rec = ".".join(map(str, FIRMWARE_RECOMMENDED))
    if not v:
        return f"firmware version unreadable ({firmware!r}); {rec} is recommended"
    if v < FIRMWARE_MINIMUM:
        low = ".".join(map(str, FIRMWARE_MINIMUM))
        return f"firmware {firmware} is older than the oldest this SDK supports ({low}): update with OrbbecViewer"
    if v < FIRMWARE_RECOMMENDED:
        return f"firmware {firmware} is older than the recommended {rec}: update with OrbbecViewer"
    return None


@dataclass(frozen=True)
class Prof:
    """A video stream profile as plain numbers. `index` is its place in the SDK's list."""

    width: int
    height: int
    fps: int
    fmt: str
    index: int = -1

    def describe(self) -> str:
        return f"{self.width}x{self.height} @ {self.fps} {self.fmt}"


@dataclass
class StreamPlan:
    color: Prof
    depth: Prof | None
    ir: Prof | None
    align: str                      # 'hw' | 'sw' | 'none'
    reasons: list[str] = field(default_factory=list)


def _pick_depth(candidates: list[Prof], fps: int) -> Prof | None:
    same = [p for p in candidates if p.fps == fps]
    if not same:
        return None
    exact = [p for p in same if (p.width, p.height) == DEPTH_PREFERRED]
    if exact:
        return exact[0]
    fits = [p for p in same if p.width <= DEPTH_PREFERRED[0] and p.height <= DEPTH_PREFERRED[1]]
    pool = fits or same
    return max(pool, key=lambda p: p.width * p.height)


def plan_streams(color: list[Prof], d2c_hw: Callable[[Prof], list[Prof]], depth: list[Prof], ir: list[Prof],
                 want_fps: int = WANT_FPS) -> StreamPlan:
    """
    Choose colour, depth and infrared profiles from what the device offers. Pure: no SDK calls
    except through `d2c_hw`, which answers "which depth profiles can the device hardware-align to
    this colour profile?" (an empty list when it cannot).

    Order of preference: the wanted frame rate before anything else; then a colour size the device
    can hardware-align to; then a colour format that is cheap to turn into RGB. Depth 848 x 480 when
    the aligned list has it. When no pair can be hardware-aligned, software alignment at the wanted
    rate, said plainly.
    """
    usable = [p for p in color if p.fmt in COLOR_FORMATS]
    if not usable:
        raise SourceError("the camera offers no colour format this daemon can read: "
                          + ", ".join(sorted({p.fmt for p in color})))

    def size_rank(p: Prof) -> int:
        size = (p.width, p.height)
        return COLOR_SIZES.index(size) if size in COLOR_SIZES else len(COLOR_SIZES)

    rates = sorted({p.fps for p in usable}, key=lambda f: (abs(f - want_fps), -f))
    reasons: list[str] = []
    for fps in rates:
        at_rate = sorted((p for p in usable if p.fps == fps),
                         key=lambda p: (size_rank(p), COLOR_FORMATS.index(p.fmt), -p.width * p.height))
        for cand in at_rate:
            aligned = d2c_hw(cand)
            chosen = _pick_depth(aligned, fps) if aligned else None
            if chosen is not None:
                if fps != want_fps:
                    reasons.append(f"the camera offers no hardware-aligned pair at {want_fps} fps; using {fps}")
                if (chosen.width, chosen.height) != DEPTH_PREFERRED:
                    reasons.append(f"depth {DEPTH_PREFERRED[0]}x{DEPTH_PREFERRED[1]} is not in the aligned list for "
                                   f"colour {cand.describe()}; using {chosen.describe()}")
                return StreamPlan(cand, chosen, _pick_ir(ir, chosen), "hw", reasons)
    # No hardware alignment at any rate: align on the PC instead.
    fps = rates[0]
    cand = sorted((p for p in usable if p.fps == fps),
                  key=lambda p: (size_rank(p), COLOR_FORMATS.index(p.fmt), -p.width * p.height))[0]
    chosen = _pick_depth(depth, fps)
    if chosen is None and depth:
        chosen = min(depth, key=lambda p: (abs(p.fps - fps), -p.width * p.height))
    reasons.append("the camera lists no hardware depth-to-colour alignment; aligning in software on the PC")
    if chosen is None:
        reasons.append("the camera offers no depth stream")
        return StreamPlan(cand, None, None, "none", reasons)
    return StreamPlan(cand, chosen, _pick_ir(ir, chosen), "sw", reasons)


def _pick_ir(ir: list[Prof], depth: Prof) -> Prof | None:
    """Left infrared at the depth sensor's own mode: depth and infrared share one sensor mode."""
    same = [p for p in ir if (p.width, p.height, p.fps) == (depth.width, depth.height, depth.fps) and p.fmt in IR_FORMATS]
    if not same:
        return None
    return min(same, key=lambda p: IR_FORMATS.index(p.fmt))


def exposure_limit(fps: float, unit_us: float = 100.0, margin_us: float = 1000.0) -> int:
    """The longest exposure, in device units, that still fits one frame period with a margin."""
    return max(1, int((1e6 / fps - margin_us) // unit_us))


def color_to_rgb(data: np.ndarray, width: int, height: int, fmt: str) -> np.ndarray | None:
    """A colour frame's bytes -> H x W x 3 uint8 RGB, owning its memory. None when the format is not handled."""
    import cv2  # noqa: WPS433

    buf = np.asarray(data)
    try:
        if fmt == "RGB":
            return buf.reshape(height, width, 3).copy()
        if fmt == "BGR":
            return buf.reshape(height, width, 3)[:, :, ::-1].copy()
        if fmt in ("YUYV", "YUY2"):
            return cv2.cvtColor(buf.reshape(height, width, 2), cv2.COLOR_YUV2RGB_YUY2)
        if fmt == "UYVY":
            return cv2.cvtColor(buf.reshape(height, width, 2), cv2.COLOR_YUV2RGB_UYVY)
        if fmt == "NV12":
            return cv2.cvtColor(buf.reshape(height * 3 // 2, width), cv2.COLOR_YUV2RGB_NV12)
        if fmt == "NV21":
            return cv2.cvtColor(buf.reshape(height * 3 // 2, width), cv2.COLOR_YUV2RGB_NV21)
        if fmt == "I420":
            return cv2.cvtColor(buf.reshape(height * 3 // 2, width), cv2.COLOR_YUV2RGB_I420)
        if fmt == "MJPG":
            bgr = cv2.imdecode(buf, cv2.IMREAD_COLOR)      # decoded in memory; nothing touches disk
            return None if bgr is None else cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    except (ValueError, cv2.error):
        return None
    return None


def ir_to_u8(data: np.ndarray, width: int, height: int, fmt: str) -> np.ndarray | None:
    """An infrared frame's bytes -> H x W uint8, owning its memory."""
    buf = np.asarray(data)
    try:
        if fmt == "Y8":
            return buf.reshape(height, width).copy()
        bits = {"Y10": 10, "Y12": 12, "Y16": 16}.get(fmt)
        if bits is None:
            return None
        wide = np.frombuffer(buf.tobytes(), dtype="<u2").reshape(height, width)
        return (wide >> (bits - 8)).astype(np.uint8)
    except ValueError:
        return None


def depth_to_mm(data: np.ndarray, width: int, height: int, scale: float) -> np.ndarray | None:
    """A depth frame's bytes -> H x W uint16 millimetres, owning its memory. `scale` is millimetres per unit."""
    try:
        raw = np.ascontiguousarray(np.asarray(data, dtype=np.uint8)).view("<u2").reshape(height, width)
    except ValueError:
        return None
    if abs(scale - 1.0) < 1e-6:
        return raw.copy()
    return np.clip(np.rint(raw.astype(np.float32) * scale), 0, 65535).astype(np.uint16)


def stamp_agreement(rows: list[tuple[int, int]]) -> dict | None:
    """
    [(arrival_ns, device_us)] -> how the device's clock sits beside the arrival clock.

    `usable` is False when the device stamps do not advance on every frame (all zero is what
    Windows gives until the UVC metadata registration is done). When they do: the step between
    stamps, the drift between the two clocks in parts per million (a straight-line fit), and the
    jitter, which is how far arrival wanders from that line (the standard deviation, in ms). The
    two clocks have different zeros, so there is no "offset" to speak of, only how steady it is.
    """
    if len(rows) < 30:
        return None
    arrival = np.asarray([r[0] for r in rows], dtype=np.float64) / 1e6          # ms
    device = np.asarray([r[1] for r in rows], dtype=np.float64) / 1e3           # ms
    steps = np.diff(device)
    stuck = int((steps <= 0).sum())
    out = {"frames": len(rows), "span_s": float((arrival[-1] - arrival[0]) / 1e3), "zero_or_backwards": stuck,
           "usable": stuck == 0}
    if stuck == len(steps):
        out["reason"] = "the device stamps do not move"
        return out
    out["step_ms"] = {"median": float(np.median(steps)), "min": float(steps.min()), "max": float(steps.max())}
    d = device - device[0]
    gap = (arrival - arrival[0]) - d
    slope, intercept = np.polyfit(d, gap, 1)
    out["drift_ppm"] = float(slope * 1e6)
    out["jitter_ms"] = float(np.std(gap - (slope * d + intercept)))
    out["worst_ms"] = float(np.abs(gap - (slope * d + intercept)).max())
    return out


class GravityFilter:
    """
    Gravity from the accelerometer: a low-passed, unit-length direction in the colour optical frame.

    An accelerometer at rest reads the force holding it up, which points AWAY from the ground, so
    gravity is the negated reading. With the camera level and looking straight ahead that is
    (0, 1, 0): +y is down in the optical frame.
    """

    def __init__(self, tau_s: float = 0.5) -> None:
        self.tau_s = tau_s
        self.rotation: np.ndarray | None = None      # accelerometer frame -> colour optical frame
        self._g: np.ndarray | None = None
        self._last_t: float | None = None
        self.samples = 0
        self._lock = threading.Lock()

    def add(self, ax: float, ay: float, az: float, t_s: float) -> None:
        a = np.array([ax, ay, az], dtype=np.float64)
        if not np.all(np.isfinite(a)) or float(np.linalg.norm(a)) < 1.0:
            return                                    # free fall or a bad read: no direction in it
        if self.rotation is not None:
            a = self.rotation @ a
        with self._lock:
            if self._g is None or self._last_t is None:
                self._g = -a
            else:
                dt = max(0.0, min(0.1, t_s - self._last_t))
                k = dt / (self.tau_s + dt)
                self._g = self._g + k * (-a - self._g)
            self._last_t = t_s
            self.samples += 1

    def value(self) -> tuple[float, float, float] | None:
        with self._lock:
            if self._g is None:
                return None
            n = float(np.linalg.norm(self._g))
            if n < 1e-6:
                return None
            g = self._g / n
            return (float(g[0]), float(g[1]), float(g[2]))

    def magnitude(self) -> float | None:
        """The low-passed reading's length in m/s^2, BEFORE it is made a unit vector. About 9.8 on a still camera."""
        with self._lock:
            return None if self._g is None else float(np.linalg.norm(self._g))


# --------------------------------------------------------------------------- the device


@dataclass
class FoundDevice:
    """One device as enumeration saw it, before anything is opened."""

    index: int
    name: str
    vid: int
    pid: int
    serial: str
    connection: str

    @property
    def usb(self) -> str:
        return usb_kind(self.connection)


def enumerate_devices() -> list[FoundDevice]:
    """Every Orbbec device the SDK can see. Opens none of them."""
    ob = sdk()
    with _stdout_to_stderr():
        ctx = ob.Context()
        devices = ctx.query_devices()
        out = []
        for i in range(devices.get_count()):
            try:
                out.append(FoundDevice(
                    index=i,
                    name=str(devices.get_device_name_by_index(i)),
                    vid=int(devices.get_device_vid_by_index(i)),
                    pid=int(devices.get_device_pid_by_index(i)),
                    serial=str(devices.get_device_serial_number_by_index(i)),
                    connection=str(devices.get_device_connection_type_by_index(i)),
                ))
            except Exception as e:
                print(f"[gesture-daemon] device {i} could not be described: {e}", file=sys.stderr)
    return out


def _fmt_name(ob, fmt) -> str:
    try:
        return str(fmt.name)
    except Exception:
        try:
            return str(ob.convert_format_to_string(fmt))
        except Exception:
            return str(fmt)


def _video_profiles(ob, plist) -> tuple[list[Prof], list]:
    """An SDK StreamProfileList -> (plain Profs, the SDK objects in the same order)."""
    profs: list[Prof] = []
    objs: list = []
    for i in range(plist.get_count()):
        try:
            p = plist.get_stream_profile_by_index(i)
            if not p.is_video_stream_profile():
                continue
            v = p.as_video_stream_profile()
            profs.append(Prof(int(v.get_width()), int(v.get_height()), int(v.get_fps()), _fmt_name(ob, v.get_format()), len(objs)))
            objs.append(v)
        except Exception:
            continue
    return profs, objs


def _motion_profiles(plist) -> list[str]:
    """Accelerometer and gyroscope profiles as words: full-scale range and sample rate."""
    out: list[str] = []
    for i in range(plist.get_count()):
        try:
            p = plist.get_stream_profile_by_index(i)
            if p.is_accel_stream_profile():
                a = p.as_accel_stream_profile()
                out.append(f"accelerometer {a.get_full_scale_range().name} at {a.get_sample_rate().name}")
            elif p.is_gyro_stream_profile():
                g = p.as_gyro_stream_profile()
                out.append(f"gyroscope {g.get_full_scale_range().name} at {g.get_sample_rate().name}")
            else:
                out.append("a profile that is neither video nor motion")
        except Exception as e:
            out.append(f"profile {i} unreadable: {e}")
    return out


def group_profiles(profiles: list[tuple[int, int, int, str]]) -> list[str]:
    """
    [(w, h, fps, fmt)] -> one line a resolution, largest first: "640x480: 60 30 15 10 6 fps, RGB BGR MJPG YUYV".
    Where formats of one resolution offer different rates, each rate set gets its own clause.
    """
    by_size: dict[tuple[int, int], dict[tuple[int, ...], list[str]]] = {}
    for w, h, fps, fmt in profiles:
        rates = by_size.setdefault((w, h), {})
        key = tuple(sorted({f for ww, hh, f, ff in profiles if (ww, hh, ff) == (w, h, fmt)}, reverse=True))
        if fmt not in rates.setdefault(key, []):
            rates[key].append(fmt)
    lines = []
    for (w, h), rates in sorted(by_size.items(), key=lambda kv: (-kv[0][0] * kv[0][1], -kv[0][0])):
        clauses = [f"{' '.join(map(str, key))} fps, {' '.join(sorted(fmts))}" for key, fmts in rates.items()]
        lines.append(f"{w}x{h}: " + "; ".join(clauses))
    return lines


def choose_device(found: list[FoundDevice], serial: str | None = None) -> FoundDevice | None:
    """The Gemini 335 when it is there, else any Orbbec device; by serial when one is asked for. Never a non-Orbbec device."""
    orbbec = [d for d in found if d.vid == ORBBEC_VID]
    if serial:
        orbbec = [d for d in orbbec if d.serial == serial]
    if not orbbec:
        return None
    for d in orbbec:
        if d.pid == GEMINI_335_PID:
            return d
    for d in orbbec:
        if "335" in d.name:
            return d
    return orbbec[0]


def describe_devices() -> list[dict]:
    """
    For the `devices` command: every Orbbec device, opened just long enough to read its firmware,
    its sensors, every stream profile it offers, and what it can hardware-align. Starts no stream.
    """
    ob = sdk()
    out: list[dict] = []
    with _stdout_to_stderr():
        ctx = ob.Context()
        devices = ctx.query_devices()
        for i in range(devices.get_count()):
            entry: dict = {"index": i}
            try:
                entry["name"] = str(devices.get_device_name_by_index(i))
                entry["vid"] = int(devices.get_device_vid_by_index(i))
                entry["pid"] = int(devices.get_device_pid_by_index(i))
                entry["serial"] = str(devices.get_device_serial_number_by_index(i))
                entry["connection"] = str(devices.get_device_connection_type_by_index(i))
                entry["usb"] = usb_kind(entry["connection"])
                if entry["vid"] != ORBBEC_VID:
                    entry["error"] = "not an Orbbec device; not opened"
                    out.append(entry)
                    continue
                dev = devices.get_device_by_index(i)
                info = dev.get_device_info()
                entry["firmware"] = str(info.get_firmware_version())
                entry["hardware"] = str(info.get_hardware_version())
                entry["firmware_note"] = firmware_note(entry["firmware"])
                try:
                    entry["interleave_supported"] = bool(dev.isFrameInterleaveSupported())
                except Exception:
                    entry["interleave_supported"] = None
                pipe = ob.Pipeline(dev)
                sensors: dict[str, list[str]] = {}
                profs_by_sensor: dict[str, tuple[list[Prof], list]] = {}
                slist = dev.get_sensor_list()
                for s in range(slist.get_count()):
                    stype = slist.get_type_by_index(s)
                    sname = str(getattr(stype, "name", stype))
                    try:
                        plist = pipe.get_stream_profile_list(stype)
                    except Exception as e:
                        sensors[sname] = [f"profiles unreadable: {e}"]
                        continue
                    profs, objs = _video_profiles(ob, plist)
                    if profs:
                        profs_by_sensor[sname] = (profs, objs)
                        sensors[sname] = [p.describe() for p in profs]
                    else:
                        sensors[sname] = _motion_profiles(plist)
                entry["sensors"] = sensors
                entry["profiles"] = {name: [(p.width, p.height, p.fps, p.fmt) for p in profs]
                                     for name, (profs, _) in profs_by_sensor.items()}
                try:
                    names = dev.get_available_frame_interleave_list()
                    entry["interleave_modes"] = [str(names.get_name(k)) for k in range(names.get_count())]
                except Exception:
                    entry["interleave_modes"] = []
                color = profs_by_sensor.get("COLOR_SENSOR")
                if color:
                    cprofs, cobjs = color

                    def d2c(p: Prof) -> list[Prof]:
                        try:
                            lst = pipe.get_d2c_depth_profile_list(cobjs[p.index], ob.OBAlignMode.HW_MODE)
                        except Exception:
                            return []
                        return _video_profiles(ob, lst)[0]

                    depth = profs_by_sensor.get("DEPTH_SENSOR", ([], []))[0]
                    ir = profs_by_sensor.get("LEFT_IR_SENSOR", profs_by_sensor.get("IR_SENSOR", ([], [])))[0]
                    try:
                        plan = plan_streams(cprofs, d2c, depth, ir)
                        entry["plan"] = {
                            "color": plan.color.describe(),
                            "depth": plan.depth.describe() if plan.depth else None,
                            "ir": plan.ir.describe() if plan.ir else None,
                            "align": plan.align, "reasons": plan.reasons,
                        }
                        # What the device itself lists as hardware-alignable to the colour profile we would open.
                        entry["d2c_hw"] = [(p.width, p.height, p.fps, p.fmt) for p in d2c(plan.color)]
                    except SourceError as e:
                        entry["plan"] = {"error": str(e)}
            except Exception as e:
                entry["error"] = f"{type(e).__name__}: {e}"
            out.append(entry)
    return out


class OrbbecSource(Source):
    """Colour, hardware-aligned depth, left infrared and gravity from one Orbbec device."""

    kind = "orbbec"

    def __init__(self, serial: str | None = None, want_fps: int = WANT_FPS, fix_exposure: bool = True) -> None:
        super().__init__()
        self._serial = serial
        self._want_fps = want_fps
        self._fix_exposure = fix_exposure
        self._ob = None
        self._ctx = None
        self._dev = None
        self._pipe = None
        self._imu_pipe = None
        self._align_filter = None
        self._device: SourceDevice | None = None
        self._streams: list[StreamInfo] = []
        self._notes: list[str] = []
        self._plan: StreamPlan | None = None
        self._intrinsics: Intrinsics | None = None
        self._color_profile = None
        self._gravity = GravityFilter()
        self._restore_auto_exposure: bool | None = None
        self._seq = 0
        self._open = False
        self.color_missing = 0
        self.convert_failed = 0
        self.depth_mismatch = 0
        #: Things read from the device while opening and running, for `check` and `probe`. Numbers and words only.
        self.diag: dict = {}
        #: When set to a list, `read` appends
        #: (arrival_ns, colour device us, colour system us, depth device us, colour global us).
        self.timestamps: list | None = None
        #: The last 15 s of (arrival_ns, colour device us): the device's clock beside ours. A cross-check only.
        self._stamps: deque[tuple[int, int]] = deque(maxlen=900)

    # ------------------------------------------------------------------ Source

    def device(self) -> SourceDevice | None:
        return self._device

    def streams(self) -> list[StreamInfo]:
        return list(self._streams)

    def nominal_fps(self) -> float:
        return float(self._plan.color.fps) if self._plan else float(self._want_fps)

    def gravity(self) -> tuple[float, float, float] | None:
        return self._gravity.value()

    def gravity_samples(self) -> int:
        return self._gravity.samples

    def gravity_magnitude(self) -> float | None:
        return self._gravity.magnitude()

    def clock_check(self) -> dict | None:
        """
        The device's own frame stamps beside the daemon's arrival stamps, over the frames remembered
        (up to 15 s). The daemon's truth stays ARRIVAL; this only says whether the camera's clock
        agrees with it. None before thirty frames. See `stamp_agreement`.
        """
        return stamp_agreement(list(self._stamps))

    def notes(self) -> list[str]:
        return list(self._notes)

    def open(self) -> None:
        ob = self._ob = sdk()
        # A fresh attempt: the pipeline calls this again every two seconds while the camera is away.
        self._notes = []
        self._streams = []
        self._device = None
        self._gravity = GravityFilter()
        self.diag = {}
        with _stdout_to_stderr():
            try:
                self._ctx = ob.Context()
                devices = self._ctx.query_devices()
                found = []
                for i in range(devices.get_count()):
                    found.append(FoundDevice(
                        i, str(devices.get_device_name_by_index(i)), int(devices.get_device_vid_by_index(i)),
                        int(devices.get_device_pid_by_index(i)), str(devices.get_device_serial_number_by_index(i)),
                        str(devices.get_device_connection_type_by_index(i))))
            except Exception as e:
                raise SourceError(f"the Orbbec SDK could not enumerate devices: {e}") from e
            pick = choose_device(found, self._serial)
            if pick is None:
                raise SourceError("Camera not found")
            try:
                self._dev = devices.get_device_by_index(pick.index)
                info = self._dev.get_device_info()
                firmware = str(info.get_firmware_version())
                connection = str(info.get_connection_type()) or pick.connection
            except Exception as e:
                raise SourceError(f"{pick.name} is on the bus but could not be opened: {e}") from e
            self._device = SourceDevice(name=pick.name, serial=pick.serial, firmware=firmware,
                                        usb=usb_kind(connection), connection=connection, vid=pick.vid, pid=pick.pid)
            note = firmware_note(firmware)
            if note:
                self._notes.append(note)
            try:
                self._open_streams(ob)
            except SourceError:
                self.close()
                raise
            except Exception as e:
                self.close()
                raise SourceError(f"{pick.name} would not start its streams: {type(e).__name__}: {e}") from e
        self._open = True

    def _open_streams(self, ob) -> None:
        pipe = self._pipe = ob.Pipeline(self._dev)
        cprofs, cobjs = _video_profiles(ob, pipe.get_stream_profile_list(ob.OBSensorType.COLOR_SENSOR))
        try:
            dprofs, dobjs = _video_profiles(ob, pipe.get_stream_profile_list(ob.OBSensorType.DEPTH_SENSOR))
        except Exception:
            dprofs, dobjs = [], []
        try:
            iprofs, iobjs = _video_profiles(ob, pipe.get_stream_profile_list(ob.OBSensorType.LEFT_IR_SENSOR))
        except Exception:
            iprofs, iobjs = [], []

        hw_objs: dict[tuple[int, int], object] = {}

        def d2c(p: Prof) -> list[Prof]:
            try:
                lst = pipe.get_d2c_depth_profile_list(cobjs[p.index], ob.OBAlignMode.HW_MODE)
            except Exception:
                return []
            profs, objs = _video_profiles(ob, lst)
            for q, o in zip(profs, objs):
                hw_objs[(p.index, q.index)] = o
            return profs

        plan = self._plan = plan_streams(cprofs, d2c, dprofs, iprofs, self._want_fps)
        self._notes.extend(plan.reasons)
        color_obj = self._color_profile = cobjs[plan.color.index]

        config = ob.Config()
        config.enable_stream(color_obj)
        self._streams = [StreamInfo("color", plan.color.width, plan.color.height, plan.color.fps, plan.color.fmt)]
        if plan.depth is not None:
            if plan.align == "hw":
                config.enable_stream(hw_objs[(plan.color.index, plan.depth.index)])
                config.set_align_mode(ob.OBAlignMode.HW_MODE)
                note = "hardware-aligned to colour"
            else:
                config.enable_stream(dobjs[plan.depth.index])
                self._align_filter = ob.AlignFilter(align_to_stream=ob.OBStreamType.COLOR_STREAM)
                note = "software-aligned to colour on the PC"
            self._streams.append(StreamInfo("depth", plan.depth.width, plan.depth.height, plan.depth.fps, plan.depth.fmt, note))
        if plan.ir is not None:
            try:
                config.enable_stream(iobjs[plan.ir.index])
                self._streams.append(StreamInfo("ir", plan.ir.width, plan.ir.height, plan.ir.fps, plan.ir.fmt, "left, not aligned"))
            except Exception as e:
                self._notes.append(f"left infrared could not be enabled: {e}")
                plan.ir = None
        else:
            self._notes.append("no left infrared profile matches the depth mode; infrared is off")
        # A frameset is handed over as soon as it holds colour, so a short depth stream shows up
        # as missing depth frames that can be counted, not as a hidden wait.
        config.set_frame_aggregate_output_mode(ob.OBFrameAggregateOutputMode.COLOR_FRAME_REQUIRE)
        try:
            pipe.enable_frame_sync()
        except Exception as e:
            self._notes.append(f"frame sync could not be enabled: {e}")

        k = color_obj.get_intrinsic()
        self._intrinsics = Intrinsics(fx=float(k.fx), fy=float(k.fy), cx=float(k.cx), cy=float(k.cy),
                                      width=int(k.width) or plan.color.width, height=int(k.height) or plan.color.height)
        try:
            self._notes.append("dot-free infrared (laser interleave) is "
                               + ("offered by this device; not enabled" if self._dev.isFrameInterleaveSupported() else "not offered by this device"))
        except Exception:
            pass

        pipe.start(config)
        if self._fix_exposure:
            self._lock_exposure(ob, plan.color.fps)
        self._start_imu(ob)
        # The SDK queued frames while the exposure settled. Handed over now they would arrive in a
        # burst and be stamped as new when they are up to a second old (first seen on the camera
        # as 70 fps in the first second of a 60 fps stream). They are thrown away instead.
        flushed = 0
        try:
            while flushed < 300 and pipe.wait_for_frames(2) is not None:
                flushed += 1
        except Exception:
            pass
        self.diag["flushed_at_open"] = flushed

    def _lock_exposure(self, ob, fps: float) -> None:
        """Let auto-exposure choose once, then hold that value. Unverified on a device: units assumed to be 100 us."""
        dev = self._dev
        prop_auto = ob.OBPropertyID.OB_PROP_COLOR_AUTO_EXPOSURE_BOOL
        prop_exp = ob.OBPropertyID.OB_PROP_COLOR_EXPOSURE_INT
        try:
            if not dev.is_property_supported(prop_auto, ob.OBPermissionType.PERMISSION_READ_WRITE):
                self._notes.append("colour auto-exposure cannot be switched on this device; exposure left as it is")
                return
            was_auto = bool(dev.get_bool_property(prop_auto))
            self._restore_auto_exposure = was_auto
            if was_auto:
                time.sleep(0.8)                      # a second of frames for auto-exposure to settle
            chosen = int(dev.get_int_property(prop_exp))
            limit = exposure_limit(fps)
            try:
                rng = dev.get_int_property_range(prop_exp)
                limit = max(int(rng.min), min(limit, int(rng.max)))
            except Exception:
                pass
            value = min(chosen, limit)
            dev.set_bool_property(prop_auto, False)
            dev.set_int_property(prop_exp, value)
            read_back = int(dev.get_int_property(prop_exp))
            auto_after = bool(dev.get_bool_property(prop_auto))
            self.diag["exposure"] = {"auto_before": was_auto, "auto_chose": chosen, "limit": limit, "wrote": value,
                                     "read_back": read_back, "auto_after": auto_after}
            try:
                self.diag["exposure"]["gain"] = int(dev.get_int_property(ob.OBPropertyID.OB_PROP_COLOR_GAIN_INT))
            except Exception:
                pass
            self._notes.append(f"colour exposure fixed at {read_back} (auto chose {chosen}, one frame allows {limit}); "
                               "depth exposure left on auto")
        except Exception as e:
            self._notes.append(f"colour exposure could not be fixed: {e}")

    def _start_imu(self, ob) -> None:
        try:
            self._dev.get_sensor(ob.OBSensorType.ACCEL_SENSOR)
        except Exception:
            self._notes.append("this device has no accelerometer; gravity is unknown")
            return
        try:
            imu = ob.Pipeline(self._dev)
            cfg = ob.Config()
            try:
                cfg.enable_accel_stream(sample_rate=ob.OBGyroSampleRate.SAMPLE_RATE_200_HZ)
                cfg.enable_gyro_stream(sample_rate=ob.OBGyroSampleRate.SAMPLE_RATE_200_HZ)
                rate = 200.0
            except Exception:
                cfg = ob.Config()
                cfg.enable_accel_stream()
                cfg.enable_gyro_stream()
                rate = 0.0
            imu.start(cfg, self._on_imu)
            self._imu_pipe = imu
            self._streams.append(StreamInfo("accel", fps=rate, format="m/s^2", note="for gravity"))
            self._streams.append(StreamInfo("gyro", fps=rate, format="rad/s"))
        except Exception as e:
            self._notes.append(f"the IMU would not start: {e}; gravity is unknown")

    def _on_imu(self, frames) -> None:
        """Runs on an SDK thread. Must never raise into native code."""
        try:
            if frames is None:
                return
            accel = frames.get_accel_frame()
            if accel is None:
                return
            if self._gravity.rotation is None and self._color_profile is not None:
                try:
                    ext = accel.get_stream_profile().get_extrinsic_to(self._color_profile)
                    self._gravity.rotation = np.asarray(ext.rot, dtype=np.float64).reshape(3, 3)
                except Exception:
                    self._gravity.rotation = np.eye(3)
            v = accel.get_value()
            self._gravity.add(float(v.x), float(v.y), float(v.z), time.perf_counter())
            self.delivered.imu += 1
        except Exception:
            pass

    def read(self, timeout_s: float = 1.0) -> Capture | None:
        if not self._open or self._pipe is None:
            raise SourceError("the camera is not open")
        ob = self._ob
        try:
            frames = self._pipe.wait_for_frames(max(1, int(timeout_s * 1000)))
        except Exception as e:
            raise SourceError(f"the camera stopped delivering frames: {e}") from e
        t_capture = clock.now_ns()                    # arrival, on the daemon's clock
        if frames is None:
            return None
        color_frame = frames.get_color_frame()
        if color_frame is None:
            self.color_missing += 1
            return None
        if self._align_filter is not None:
            try:
                aligned = self._align_filter.process(frames)
                if aligned is not None:
                    frames = aligned.as_frame_set() if hasattr(aligned, "as_frame_set") else aligned
                    color_frame = frames.get_color_frame() or color_frame
            except Exception:
                pass
        cw, ch = int(color_frame.get_width()), int(color_frame.get_height())
        rgb = color_to_rgb(color_frame.get_data(), cw, ch, _fmt_name(ob, color_frame.get_format()))
        if rgb is None:
            self.convert_failed += 1
            return None
        self.delivered.color += 1

        depth_mm = None
        depth_frame = frames.get_depth_frame()
        try:
            device_us = int(color_frame.get_timestamp_us())
            self._stamps.append((t_capture, device_us))
            if self.timestamps is not None:
                self.timestamps.append((t_capture, device_us, int(color_frame.get_system_timestamp_us()),
                                        int(depth_frame.get_timestamp_us()) if depth_frame is not None else -1,
                                        int(color_frame.get_global_timestamp_us())))
        except Exception:
            pass
        if depth_frame is not None:
            dw, dh = int(depth_frame.get_width()), int(depth_frame.get_height())
            if "depth_frame" not in self.diag:
                seen = {"width": dw, "height": dh, "scale_mm": float(depth_frame.get_depth_scale())}
                try:
                    k = depth_frame.get_stream_profile().as_video_stream_profile().get_intrinsic()
                    seen["intrinsics"] = (float(k.fx), float(k.fy), float(k.cx), float(k.cy), int(k.width), int(k.height))
                except Exception:
                    seen["intrinsics"] = None
                self.diag["depth_frame"] = seen
            depth = depth_to_mm(depth_frame.get_data(), dw, dh, float(depth_frame.get_depth_scale()))
            if depth is not None:
                self.delivered.depth += 1
                if (dw, dh) == (cw, ch):
                    depth_mm = depth
                else:
                    self.depth_mismatch += 1          # not in the colour frame: not "aligned", so not handed on

        ir = None
        try:
            ir_frame = frames.get_left_ir_frame() if self._plan and self._plan.ir else None
        except Exception:
            ir_frame = None
        if ir_frame is not None:
            ir = ir_to_u8(ir_frame.get_data(), int(ir_frame.get_width()), int(ir_frame.get_height()),
                          _fmt_name(ob, ir_frame.get_format()))
            if ir is not None:
                self.delivered.ir += 1

        seq = self._seq
        self._seq += 1
        return Capture(seq=seq, t_capture_ns=t_capture, color=rgb, depth_mm=depth_mm, ir=ir,
                       intrinsics=self._intrinsics, gravity=self._gravity.value())

    def close(self) -> None:
        self._open = False
        with _stdout_to_stderr():
            if self._dev is not None and self._restore_auto_exposure:
                try:
                    self._dev.set_bool_property(self._ob.OBPropertyID.OB_PROP_COLOR_AUTO_EXPOSURE_BOOL, True)
                except Exception:
                    pass
            for pipe in (self._imu_pipe, self._pipe):
                if pipe is not None:
                    try:
                        pipe.stop()
                    except Exception:
                        pass
        self._imu_pipe = None
        self._pipe = None
        self._dev = None
        self._ctx = None
