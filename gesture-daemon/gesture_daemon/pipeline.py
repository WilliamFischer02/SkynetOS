"""
The pipeline: source -> perception -> HandFrame, and every figure the daemon reports about itself.

Two threads, with a one-place mailbox between them:

    capture thread   source.read()  ->  stamps, numbers  ->  mailbox (holds ONE capture)
    process thread   mailbox  ->  perception.process  ->  ids, desk frame, watch  ->  encode  ->  sink

The mailbox is how dropped frames are counted honestly. When the camera delivers a frame while the
previous one is still waiting, the waiting one is overwritten and counted: that is "a frame the
camera delivered that the pipeline did not finish". `seq` is given to a capture when it ARRIVES,
so a dropped frame leaves a gap in `seq` on the wire, which is what hand-frame.ts says a gap means.

Nothing here is nominal. `fps` is counted from capture stamps over the last second. `fps_color`
and `fps_depth` are the source's delivered counts over the status second. The percentiles are of
the samples taken in that second. A figure that could not be measured is 0, or null where the
contract allows null; it is never the number we hoped for.

The camera never has to be there. The capture thread opens the source itself and, for a camera,
keeps trying every two seconds, so the daemon answers `hello` and `check` and says "Camera not
found" instead of dying.
"""
from __future__ import annotations

import json
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

import numpy as np

from . import clock, wire_bounds
from .frames import (
    DaemonCalibration, DaemonStatus, DeviceInfo, FrameHand, FrameWatch, HandFrame, ModelInfo, StatusWatch, encode,
)
from .sources.base import Source, SourceError
from .types import N_JOINTS, Capture, HandObs, PerceptionResult
from .watch import WATCH_WRIST_DEFAULT

#: A hand keeps its id through a gap this long (a dropped model frame is not a lost hand) (*start*).
ID_COAST_NS = 250_000_000
#: ...and only when it comes back within this distance of where it was (*start*).
ID_MAX_JUMP_M = 0.20
#: The frame rate the daemon still EMITS at in 'idle' mode. Nobody is at the desk, and what idle
#: saves is the landmark model, never the frames: SkynetOS's control machine reads 200 ms without a
#: frame as a silent daemon and lets go of everything. At 30 the gap is 33 ms, and one lost frame
#: makes it 67. An idle frame has no hands, and `presence` from depth alone.
IDLE_FPS = 30.0
#: How often the camera is tried again when it is not there.
REOPEN_S = 2.0
#: Hands left out of frames are said on stderr at most this often, with the count and the reasons.
OMITTED_LOG_S = 10.0


def percentile(samples: list[float], q: float) -> float:
    """The q-th percentile (0..100) by linear interpolation. 0.0 for no samples: nothing was measured."""
    if not samples:
        return 0.0
    return float(np.percentile(np.asarray(samples, dtype=np.float64), q))


class HandIds:
    """
    Stable ids. A hand keeps its id while it stays tracked, matched frame to frame by where its palm
    is, never by the model's left/right label (that label is what used to swap). A hand that is
    lost for longer than a dropped frame or two and found again gets a new id.
    """

    def __init__(self) -> None:
        self._next = 1
        self._known: dict[int, tuple[np.ndarray, int]] = {}      # id -> (palm in the camera frame, last seen ns)

    def assign(self, palms: list[np.ndarray], t_ns: int) -> list[int]:
        for hid in [h for h, (_, seen) in self._known.items() if t_ns - seen > ID_COAST_NS]:
            del self._known[hid]
        pairs = sorted(
            (float(np.linalg.norm(palm - known)), i, hid)
            for i, palm in enumerate(palms) for hid, (known, _) in self._known.items()
        )
        ids: list[int | None] = [None] * len(palms)
        taken: set[int] = set()
        for dist, i, hid in pairs:
            if dist > ID_MAX_JUMP_M:
                break
            if ids[i] is None and hid not in taken:
                ids[i] = hid
                taken.add(hid)
        for i, palm in enumerate(palms):
            if ids[i] is None:
                ids[i] = self._next
                self._next += 1
            self._known[ids[i]] = (np.asarray(palm, dtype=np.float64), t_ns)
        return [int(i) for i in ids]


def box_mask(cal: DaemonCalibration, fx: float, fy: float, cx: float, cy: float, width: int, height: int) -> np.ndarray | None:
    """
    The pixels the interaction box covers, as a boolean H x W mask: the convex hull of the box's
    eight corners projected into the image. None when the box is behind the camera or out of view.
    """
    import cv2  # noqa: WPS433

    r, t = cal.matrix()
    hx, hy, hz = cal.box
    corners_desk = np.array([[sx * hx, sy * hy, sz * hz] for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)])
    corners_cam = (corners_desk - t) @ r                 # camera = R^T (desk - t)
    if float(corners_cam[:, 2].min()) <= 0.05:
        return None
    u = fx * corners_cam[:, 0] / corners_cam[:, 2] + cx
    v = fy * corners_cam[:, 1] / corners_cam[:, 2] + cy
    pts = np.round(np.stack([u, v], axis=1)).astype(np.int32)
    mask = np.zeros((height, width), dtype=np.uint8)
    cv2.fillConvexPoly(mask, cv2.convexHull(pts), 1)
    return mask.astype(bool) if mask.any() else None


@dataclass
class RateSample:
    """Stream rates measured between two looks at the source's counters."""

    seconds: float
    fps_color: float
    fps_depth: float
    fps_ir: float
    fps_frames: float          # frames this pipeline finished and handed to the sink
    dropped: int


class Pipeline:
    """Owns the source, runs perception, and hands encoded frames to `sink(text, t_capture_ns) -> bool`."""

    def __init__(self, source: Source, perception, watch=None,
                 sink: Callable[[str, int], bool] | None = None, on_end: Callable[[str], None] | None = None) -> None:
        self.source = source
        self.perception = perception
        self.watch = watch                              # a watch.WatchReceiver, or None
        self._sink = sink
        self._on_end = on_end
        self.model: ModelInfo | None = None
        self.model_error: str | None = None
        self.calibration: DaemonCalibration | None = None
        #: (wrist, buttons) from a `watch` request, or None before one. It outranks the calibration's `watch_wrist`.
        self.watch_worn: tuple[str, str] | None = None
        self.mode = "active"
        self.ended: str | None = None
        self.source_error: str | None = None
        self.source_open = False
        self.opened_once = threading.Event()            # set after the FIRST attempt to open, whatever came of it

        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._slot: tuple[Capture, int] | None = None
        self._slot_ready = threading.Condition(self._lock)
        self._seq = 0
        self._idle_phase = 0
        self._ids = HandIds()
        self._threads: list[threading.Thread] = []
        # a timed inference asked for by the systems check, done by the process thread
        self._timing_guard = threading.Lock()
        self._timing_request = threading.Event()
        self._timing_done = threading.Event()
        self._timing_result: float | None = None

        # counters since start
        self.dropped_total = 0
        self.frames_total = 0
        self.bad_hands = 0              # hands refused HERE: a NaN, a wrong shape, a number outside the wire's bounds
        #: Hands left out of `hands` since the start, here and in perception together: something was
        #: seen that could not be described as a hand inside the bounds SkynetOS holds a frame to
        #: (wire_bounds.py). The frame still went. `omitted_last_second` is the status second's share.
        self.hands_omitted_total = 0
        self.omitted_last_second = 0
        self.omitted_why: dict[str, int] = {}
        self._omitted_second = 0
        self._omitted_seen = 0          # perception's own counter, as of the last frame
        self._omitted_logged = (0.0, 0)
        self.perception_errors = 0
        self._last_perception_error = ""
        self.watch_errors = 0           # frames and statuses that went out without a watch block because it could not be built
        self._last_watch_error = ""
        # the status second
        self._dropped_second = 0
        self._infer_ms: list[float] = []
        self._infer_recent: deque[tuple[float, float]] = deque(maxlen=1024)    # (perf_counter, ms): for the systems check
        self._pipeline_ms: list[float] = []
        self._depth_share_box: list[float] = []
        self._depth_share_frame: list[float] = []
        self._status_mark = (time.perf_counter(), 0, 0)
        # the last second of capture stamps, for `fps`
        self._stamps: deque[int] = deque()
        self._mask: np.ndarray | None = None
        self._mask_key: tuple | None = None
        self._frame_count_for_depth = 0
        self._last_tracker_update = 0
        self.last_depth_share_box: float | None = None
        self.last_depth_share_frame: float | None = None

    # ------------------------------------------------------------------ lifecycle

    def warm(self) -> None:
        """Load the model and time one inference. Blocking; call before the socket opens."""
        try:
            info = self.perception.warm()
        except Exception as e:
            self.model_error = f"{type(e).__name__}: {e}"
            self.model = None
            return
        if not info:
            self.model = None
            self.model_error = getattr(self.perception, "reason", None)
            return
        runtime = info.get("runtime", "cpu")
        self.model = ModelInfo(name=str(info.get("name", "unknown")), runtime=runtime if runtime in ("gpu", "cpu") else "cpu",
                               warm_ms=float(info.get("warm_ms", 0.0)))

    def start(self) -> None:
        target = self._run_frames if self.source.yields_frames else self._run_capture
        self._threads = [threading.Thread(target=target, name="gesture-capture", daemon=True)]
        if not self.source.yields_frames:
            self._threads.append(threading.Thread(target=self._run_process, name="gesture-process", daemon=True))
        for t in self._threads:
            t.start()

    def stop(self) -> None:
        self._stop.set()
        with self._slot_ready:
            self._slot_ready.notify_all()
        for t in self._threads:
            t.join(timeout=2.0)
        try:
            self.source.close()
        except Exception:
            pass
        closer = getattr(self.perception, "close", None)
        if callable(closer) and not any(t.is_alive() for t in self._threads):
            try:
                closer()                                 # lets the model go: the GPU's, when it has one
            except Exception:
                pass

    def set_sink(self, sink: Callable[[str, int], bool] | None) -> None:
        self._sink = sink

    def set_mode(self, mode: str) -> None:
        if mode in ("active", "idle"):
            self.mode = mode

    def set_calibration(self, cal: DaemonCalibration | None) -> None:
        """Push (or clear) the calibration. From the next frame the daemon speaks the frame it implies."""
        with self._lock:
            self.calibration = cal
            self._mask = None
            self._mask_key = None
        hook = getattr(self.perception, "set_calibration", None)
        if callable(hook):
            try:
                hook(None if cal is None else cal.to_wire())
            except Exception as e:
                print(f"[gesture-daemon] perception refused the calibration: {e}", file=sys.stderr)

    def set_watch_worn(self, wrist: str, buttons: str) -> None:
        """
        How the watch is worn, as SkynetOS says on connect: which wrist, and which way its buttons
        point. The wrist NAMES the hand the gyro correlation picks; it never picks one. The buttons
        fix the sign of the watch's axes against the forearm (watch.py).
        """
        if wrist in ("left", "right") and buttons in ("body", "hand"):
            self.watch_worn = (wrist, buttons)
            if self.watch is not None:
                self.watch.link.buttons_toward = buttons

    def watch_wrist(self, cal: DaemonCalibration | None = None) -> str:
        """The wrist the watch is on: the `watch` request's, else the calibration's, else William's answer."""
        if self.watch_worn is not None:
            return self.watch_worn[0]
        cal = cal if cal is not None else self.calibration
        if cal is not None and cal.watch_wrist in ("left", "right"):
            return cal.watch_wrist
        return WATCH_WRIST_DEFAULT

    def device_info(self) -> DeviceInfo | None:
        dev = self.source.device() if self.source_open or self.source.kind != "orbbec" else None
        if dev is None:
            return None
        usb = dev.usb if dev.usb in ("usb3", "usb2", "unknown") else "unknown"
        return DeviceInfo(name=dev.name, serial=dev.serial, firmware=dev.firmware, usb=usb)

    # ------------------------------------------------------------------ capture thread

    def _open_source(self) -> bool:
        try:
            self.source.open()
        except SourceError as e:
            self.source_error = str(e)
            self.source_open = False
            return False
        except Exception as e:
            self.source_error = f"{type(e).__name__}: {e}"
            self.source_open = False
            return False
        self.source_error = None
        self.source_open = True
        return True

    def _end(self, reason: str) -> None:
        self.ended = reason
        self.source_open = False
        if self._on_end is not None:
            try:
                self._on_end(reason)
            except Exception:
                pass

    def _run_capture(self) -> None:
        retry = self.source.kind == "orbbec"
        while not self._stop.is_set():
            ok = self._open_source()
            self.opened_once.set()
            if not ok:
                if not retry:
                    self._end(self.source_error or "the source would not open")
                    return
                self._stop.wait(REOPEN_S)
                continue
            while not self._stop.is_set():
                try:
                    cap = self.source.read(0.5)
                except SourceError as e:
                    self.source_error = str(e)
                    self.source_open = False
                    try:
                        self.source.close()
                    except Exception:
                        pass
                    if not retry:
                        self._end(str(e))
                        return
                    break
                if cap is None:
                    continue
                if self.mode == "idle":
                    every = max(1, int(round(self.source.nominal_fps() / IDLE_FPS)))
                    self._idle_phase = (self._idle_phase + 1) % every
                    if self._idle_phase != 0:
                        continue                         # decimated on purpose: not a dropped frame
                with self._slot_ready:
                    self._seq += 1
                    if self._slot is not None:
                        self.dropped_total += 1          # delivered, never finished
                        self._dropped_second += 1
                    self._slot = (cap, self._seq)
                    self._slot_ready.notify()
            if not self._stop.is_set():
                self._stop.wait(REOPEN_S)

    # ------------------------------------------------------------------ process thread

    def timed_inference(self, timeout_s: float = 5.0) -> float | None:
        """
        Milliseconds for ONE inference of the landmark model on a fixed synthetic input, taken now.

        The model belongs to the process thread, so the timing is asked of that thread and done
        between two frames; nothing here calls the model from a second thread. Before the pipeline
        has started there is no such thread and it is timed where it is asked. None when the
        perception has nothing to time, or the answer did not come in time.
        """
        timer = getattr(self.perception, "time_once", None)
        if not callable(timer) or self.source.yields_frames:
            return None
        process_alive = any(t.name == "gesture-process" and t.is_alive() for t in self._threads)
        if not process_alive:
            try:
                return float(timer())
            except Exception:
                return None
        with self._timing_guard:
            self._timing_done.clear()
            self._timing_result = None
            self._timing_request.set()
            with self._slot_ready:
                self._slot_ready.notify_all()
            if not self._timing_done.wait(timeout_s):
                self._timing_request.clear()
                return None
            return self._timing_result

    def _serve_timing(self) -> None:
        self._timing_request.clear()
        try:
            self._timing_result = float(self.perception.time_once())
        except Exception as e:
            self._timing_result = None
            print(f"[gesture-daemon] the timed inference failed: {type(e).__name__}: {e}", file=sys.stderr)
        self._timing_done.set()

    def _run_process(self) -> None:
        while not self._stop.is_set():
            item = None
            with self._slot_ready:
                while self._slot is None and not self._stop.is_set() and not self._timing_request.is_set():
                    self._slot_ready.wait(0.25)
                if self._stop.is_set():
                    return
                if self._slot is not None:
                    item = self._slot
                    self._slot = None
            if self._timing_request.is_set():
                self._serve_timing()
            if item is None:
                continue
            cap, seq = item
            try:
                self._process(cap, seq)
            except Exception as e:                       # one bad frame must not stop the daemon
                self.perception_errors += 1
                if str(e) != self._last_perception_error:
                    self._last_perception_error = str(e)
                    print(f"[gesture-daemon] frame {seq} failed: {type(e).__name__}: {e}", file=sys.stderr)

    def _process(self, cap: Capture, seq: int) -> None:
        idle = self.mode == "idle"
        try:
            if idle:
                # The model is not run. Depth alone says whether anybody has come back to the desk.
                looker = getattr(self.perception, "presence_only", None)
                seen = bool(looker(cap)) if callable(looker) else False
                result: PerceptionResult = PerceptionResult(hands=[], presence=seen, infer_ms=0.0, lift_ms=0.0)
            else:
                result = self.perception.process(cap)
        except Exception as e:
            self.perception_errors += 1
            if str(e) != self._last_perception_error:
                self._last_perception_error = str(e)
                print(f"[gesture-daemon] perception failed: {type(e).__name__}: {e}", file=sys.stderr)
            result = PerceptionResult(hands=[], presence=False, infer_ms=0.0, lift_ms=0.0)
        with self._lock:
            cal = self.calibration
        hands = [h for h in result.hands if self._sane(h)]
        refused = len(result.hands) - len(hands)
        if refused:
            self._note_omitted(refused, "not-finite-or-wrong-shape")
        self._note_perception_omitted()
        ids = self._ids.assign([np.asarray(h.palm, dtype=np.float64) for h in hands], cap.t_capture_ns)

        # THE WATCH NEVER BLOCKS ANYTHING (S11). Everything that touches it is fenced: whatever the
        # watch sends, and whatever goes wrong reading it, the frame still goes, without a watch block.
        tracker = self.watch.tracker if self.watch is not None else None
        link = self.watch.link if self.watch is not None else None
        now = clock.now_ns()
        streaming = False
        watch_hand = None
        watch_block = None
        try:
            streaming = bool(link is not None and link.streaming(now))
            if tracker is not None:
                for h, hid in zip(hands, ids):
                    tracker.add_camera(hid, cap.t_capture_ns, h.joints)
                if streaming and now - self._last_tracker_update >= 1_000_000_000:
                    self._last_tracker_update = now
                    tracker.update(now, link)
                watch_hand = tracker.watch_hand if streaming else None
            watch_block = self._frame_watch(link, tracker, streaming, now)
            if watch_block is not None:
                json.dumps(watch_block.to_wire(), allow_nan=False)       # can it be said at all? if not, it is left out
        except Exception as e:
            self.watch_errors += 1
            streaming, watch_hand, watch_block = False, None, None
            if type(e).__name__ != self._last_watch_error:
                self._last_watch_error = type(e).__name__
                print(f"[gesture-daemon] the watch block was left out of a frame: {type(e).__name__}: {e}", file=sys.stderr)

        rotation = translation = None
        if cal is not None:
            rotation, translation = cal.matrix()
        wire_hands = []
        for h, hid in zip(hands, ids):
            joints = np.asarray(h.joints, dtype=np.float64)
            palm = np.asarray(h.palm, dtype=np.float64)
            normal = np.asarray(h.palm_normal, dtype=np.float64)
            if rotation is not None:
                joints = joints @ rotation.T + translation
                palm = rotation @ palm + translation
                normal = rotation @ normal
            # The last look before the wire, in the frame the message will name: a hand SkynetOS's
            # sanitiser would not take as sent is left out HERE, where it can be counted and its reason
            # kept. (Until 2026-11-30 such a hand voided its whole frame there; it is now dropped silently.)
            why = wire_bounds.hand_fits(h.conf, joints, h.joint_conf, h.image, palm, normal, h.size_m)
            if why is not None:
                self._note_omitted(1, why)
                continue
            wears_watch = watch_hand is not None and watch_hand == hid
            side = h.side if h.side in ("left", "right", "unknown") else "unknown"
            if wears_watch:
                # The gyro correlation decided WHICH hand this is; the wrist only gives it its name:
                # the `watch` request's, else the calibration's, else the wrist William named (watch.py).
                # No other hand is renamed on the strength of it.
                side = self.watch_wrist(cal)
            wire_hands.append(FrameHand(
                id=hid, side=side,
                watch=wears_watch,
                conf=float(h.conf), joints=joints, joint_conf=h.joint_conf, depth_valid=np.asarray(h.depth_valid).tolist(),
                image=h.image, palm=palm, palm_normal=normal, size_m=float(h.size_m),
            ))

        self._measure_depth(cap, cal)
        fps = self._note_stamp(cap.t_capture_ns)
        frame = HandFrame(
            seq=seq, device=self.source.device_name(), t_capture_ns=cap.t_capture_ns, t_emit_ns=clock.now_ns(),
            fps=fps, frame="desk" if cal is not None else "camera", presence=bool(result.presence),
            hands=wire_hands, watch=watch_block,
        )
        text = encode(frame)
        with self._lock:
            if not idle:                                 # an idle frame ran no model: it is not an inference of 0 ms
                self._infer_ms.append(float(result.infer_ms))
                self._infer_recent.append((time.perf_counter(), float(result.infer_ms)))
            self.frames_total += 1
        self._hand_over(text, cap.t_capture_ns)

    def _note_omitted(self, count: int, why: str) -> None:
        """`count` hands were left out of a frame by this pipeline, for `why`."""
        with self._lock:
            self.bad_hands += count
            self.hands_omitted_total += count
            self._omitted_second += count
            self.omitted_why[why] = self.omitted_why.get(why, 0) + count

    def _note_perception_omitted(self) -> None:
        """Perception counts what IT left out (a detection that is not hand-sized, say); take the new ones into the totals."""
        try:
            seen = int(getattr(self.perception, "omitted", 0) or 0)
            reasons = dict(getattr(self.perception, "omitted_why", {}) or {})
        except Exception:
            return
        new = seen - self._omitted_seen
        if new <= 0:
            return
        self._omitted_seen = seen
        with self._lock:
            self.hands_omitted_total += new
            self._omitted_second += new
            for why, n in reasons.items():
                self.omitted_why[f"perception:{why}"] = int(n)

    @staticmethod
    def _sane(h: HandObs) -> bool:
        """A hand with a NaN in it, or the wrong number of joints, is not sent: it is counted instead."""
        try:
            j = np.asarray(h.joints)
            return (j.shape == (N_JOINTS, 3) and np.asarray(h.image).shape == (N_JOINTS, 2)
                    and len(h.joint_conf) == N_JOINTS and len(h.depth_valid) == N_JOINTS
                    and bool(np.isfinite(j).all()) and bool(np.isfinite(np.asarray(h.palm)).all())
                    and bool(np.isfinite(np.asarray(h.palm_normal)).all()) and bool(np.isfinite(np.asarray(h.image)).all())
                    and bool(np.isfinite(np.asarray(h.joint_conf)).all()) and np.isfinite(h.size_m) and np.isfinite(h.conf))
        except Exception:
            return False

    def _frame_watch(self, link, tracker, streaming: bool, now_ns: int) -> FrameWatch | None:
        if link is None or not streaming:
            return None
        newest = link.newest()
        if newest is None:
            return None
        delay_ms = (tracker.delay_ms if tracker is not None else None) or 0.0
        return FrameWatch(
            t_ns=int(newest["t_ns"] - delay_ms * 1e6), gyro=list(newest["gyro"]), quat=list(newest["quat"]),
            energy=newest["energy"], pinch_p=None, delay_ms=delay_ms, rate_hz=link.rate_hz(now_ns), battery=link.battery,
        )

    def _note_stamp(self, t_capture_ns: int) -> float:
        """Record a capture stamp; return frames a second over the last second of stamps."""
        s = self._stamps
        s.append(t_capture_ns)
        while s and t_capture_ns - s[0] > 1_000_000_000:
            s.popleft()
        if len(s) < 2 or s[-1] == s[0]:
            return 0.0
        return (len(s) - 1) * 1e9 / (s[-1] - s[0])

    def _measure_depth(self, cap: Capture, cal: DaemonCalibration | None) -> None:
        """Every sixth frame: the share of pixels with a depth reading, in the whole frame and inside the box."""
        self._frame_count_for_depth += 1
        if cap.depth_mm is None or self._frame_count_for_depth % 6 != 0:
            return
        depth = cap.depth_mm
        frame_share = float(np.count_nonzero(depth)) / depth.size
        box_share = None
        if cal is not None:
            k = cap.intrinsics
            key = (id(cal), depth.shape, k.fx, k.fy, k.cx, k.cy)
            if self._mask_key != key:
                self._mask = box_mask(cal, k.fx, k.fy, k.cx, k.cy, depth.shape[1], depth.shape[0])
                self._mask_key = key
            if self._mask is not None:
                inside = depth[self._mask]
                if inside.size:
                    box_share = float(np.count_nonzero(inside)) / inside.size
        with self._lock:
            self._depth_share_frame.append(frame_share)
            self.last_depth_share_frame = frame_share
            if box_share is not None:
                self._depth_share_box.append(box_share)
                self.last_depth_share_box = box_share
            elif cal is None:
                self.last_depth_share_box = None

    def _hand_over(self, text: str, t_capture_ns: int) -> None:
        taken = False
        if self._sink is not None:
            try:
                taken = bool(self._sink(text, t_capture_ns))
            except Exception:
                taken = False
        if not taken:
            # Nobody is connected: the pipeline's share ends at the encoded frame.
            self.note_written(t_capture_ns)

    def note_written(self, t_capture_ns: int) -> None:
        """Called when a frame has been written to the socket: capture stamp to socket write, in ms."""
        ms = (clock.now_ns() - t_capture_ns) / 1e6
        with self._lock:
            self._pipeline_ms.append(ms)

    # ------------------------------------------------------------------ replay

    def _run_frames(self) -> None:
        ok = self._open_source()
        self.opened_once.set()
        if not ok:
            self._end(self.source_error or "the recording would not open")
            return
        base_rec: int | None = None
        base_now = 0
        while not self._stop.is_set():
            try:
                rec = self.source.read_frame(0.5)
            except SourceError as e:
                self._end(str(e))
                return
            if rec is None:
                continue
            now = clock.now_ns()
            if base_rec is None:
                base_rec, base_now = rec.t_capture_ns, now
            # Re-stamped on this daemon's clock, keeping the recorded spacing between captures.
            t_capture = base_now + (rec.t_capture_ns - base_rec)
            self._seq += 1
            fps = self._note_stamp(t_capture)
            frame = HandFrame(seq=self._seq, device=rec.device, t_capture_ns=t_capture, t_emit_ns=clock.now_ns(),
                              fps=fps, frame=rec.frame, presence=rec.presence, hands=rec.hands, watch=rec.watch)
            with self._lock:
                self.frames_total += 1
            self._hand_over(encode(frame), t_capture)

    # ------------------------------------------------------------------ figures

    def rates(self, since: tuple[float, int, int, int, int, int] | None = None) -> tuple:
        """A mark of (time, delivered colour, depth, ir, frames finished, dropped) to difference later."""
        d = self.source.delivered
        return (time.perf_counter(), d.color, d.depth, d.ir, self.frames_total, self.dropped_total)

    @staticmethod
    def rate_between(a: tuple, b: tuple) -> RateSample:
        dt = max(1e-9, b[0] - a[0])
        return RateSample(seconds=dt, fps_color=(b[1] - a[1]) / dt, fps_depth=(b[2] - a[2]) / dt,
                          fps_ir=(b[3] - a[3]) / dt, fps_frames=(b[4] - a[4]) / dt, dropped=b[5] - a[5])

    def _say_omitted(self, now_perf: float) -> None:
        """
        Hands left out, said on stderr with the status second: at most every OMITTED_LOG_S, and only
        when there are new ones. `DaemonStatus` has no field for the count (hand-frame.ts is the
        contract and does not name one), so it is kept here, in the systems check's model line, and
        in this line; putting it on the wire needs the contract changed first.
        """
        last_t, last_total = self._omitted_logged
        total = self.hands_omitted_total
        if total == last_total or (last_total and now_perf - last_t < OMITTED_LOG_S):
            return
        self._omitted_logged = (now_perf, total)
        reasons = ", ".join(f"{why} {n}" for why, n in sorted(self.omitted_why.items()))
        print(f"[gesture-daemon] {total - last_total} hand(s) left out of frames since the last such line "
              f"({total} since start): they could not be described inside the bounds SkynetOS accepts ({reasons})",
              file=sys.stderr, flush=True)

    def infer_since(self, t_perf: float) -> list[float]:
        """Inference times of the frames finished since `t_perf` (a `time.perf_counter()` reading)."""
        with self._lock:
            return [ms for t, ms in self._infer_recent if t >= t_perf]

    def status(self) -> DaemonStatus:
        """The figures for the second that just ended. Resets the per-second samples."""
        d = self.source.delivered
        now_perf = time.perf_counter()
        with self._lock:
            t_prev, color_prev, depth_prev = self._status_mark
            dt = max(1e-9, now_perf - t_prev)
            self._status_mark = (now_perf, d.color, d.depth)
            infer, self._infer_ms = self._infer_ms, []
            pipe, self._pipeline_ms = self._pipeline_ms, []
            box, self._depth_share_box = self._depth_share_box, []
            self._depth_share_frame = []
            dropped, self._dropped_second = self._dropped_second, 0
            self.omitted_last_second, self._omitted_second = self._omitted_second, 0
            cal = self.calibration
        self._say_omitted(now_perf)
        gravity = self.source.gravity() if self.source_open else None
        watch = None
        if self.watch is not None:
            try:
                link, tracker = self.watch.link, self.watch.tracker
                now = clock.now_ns()
                if link.streaming(now):
                    watch = StatusWatch(rate_hz=link.rate_hz(now), delay_ms=tracker.delay_ms or 0.0,
                                        delay_jitter_ms=tracker.jitter_ms or 0.0, battery=link.battery, lost=link.counters.lost)
                    json.dumps(watch.to_wire(), allow_nan=False)         # a status never fails on the watch either
            except Exception:
                self.watch_errors += 1
                watch = None
        return DaemonStatus(
            t_mono_ns=clock.now_ns(),
            fps_color=(d.color - color_prev) / dt, fps_depth=(d.depth - depth_prev) / dt,
            dropped=dropped, dropped_total=self.dropped_total, hands_omitted_total=self.hands_omitted_total,
            infer_ms_p50=percentile(infer, 50), infer_ms_p95=percentile(infer, 95),
            pipeline_ms_p50=percentile(pipe, 50), pipeline_ms_p95=percentile(pipe, 95),
            depth_valid_share=(float(np.mean(box)) if box else None) if cal is not None else None,
            gravity=list(gravity) if gravity is not None else None,
            watch=watch,
        )
