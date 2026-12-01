"""
The perception stand-ins the daemon core owns: `NullPerception` and `OraclePerception`.

The real one is `gesture_daemon.perception.pipeline.Perception` (a landmark model plus the metric
lift). The pipeline imports it lazily. These two cover the cases where it is not what runs:

  - NullPerception: the perception package is not importable, or failed to load its model. No
    hands, no presence, `hello.model` is null, and the reason is kept to be shown. The daemon still
    runs, so the screen can say why.
  - OraclePerception: for the synthetic source. A landmark model sees nothing in a flat silhouette,
    so the oracle takes the TRUE image points from the script and lifts them through the rendered
    depth image: a 5 x 5 median of valid depth at each landmark, back-projected with the
    intrinsics. The 2D points are given; the metres are measured from the depth image. That is
    enough to exercise everything after the model, end to end, with no hardware.

All three share one shape: `warm() -> {name, runtime, warm_ms}` and `process(Capture) -> PerceptionResult`.
"""
from __future__ import annotations

import time

import numpy as np

from .types import N_JOINTS, PALM_ANCHORS, Capture, HandObs, PerceptionResult

#: A landmark's depth is believed when it lies this close to the palm's (brief, Fusion part 2, *start*).
FINGER_BAND_M = 0.12
#: Presence from depth alone: this many pixels nearer than `PRESENCE_MAX_M` (and not zero).
PRESENCE_MAX_M = 0.90
PRESENCE_MIN_PIXELS = 400


class NullPerception:
    """Sees nothing. `reason` says why the real perception is not running."""

    name = None

    def __init__(self, reason: str = "no perception") -> None:
        self.reason = reason

    def warm(self) -> dict | None:
        return None

    def process(self, capture: Capture) -> PerceptionResult:
        return PerceptionResult(hands=[], presence=False, infer_ms=0.0, lift_ms=0.0)

    def presence_only(self, capture: Capture) -> bool:
        return False


def depth_presence(depth_mm: np.ndarray | None, intrinsics=None) -> bool:
    """
    A hand-sized blob in the near volume, from depth alone: the SAME test the real perception
    uses before a calibration (perception/segment.py), so the oracle cannot call a room a hand
    either. Only when that package cannot be imported, or no intrinsics are given, does it fall
    back to counting near pixels.
    """
    if depth_mm is None:
        return False
    if intrinsics is not None:
        try:
            from .perception.segment import segment  # noqa: WPS433
        except Exception:
            segment = None
        if segment is not None:
            return bool(segment(depth_mm, intrinsics).presence)
    sub = depth_mm[::4, ::4]
    near = (sub > 0) & (sub < int(PRESENCE_MAX_M * 1000))
    return int(near.sum()) * 16 >= PRESENCE_MIN_PIXELS


def median_depth_m(depth_mm: np.ndarray, u: float, v: float, half: int = 2) -> float:
    """Median of the valid depth in a (2*half+1)^2 window at pixel (u, v), in metres. 0.0 when none is valid."""
    h, w = depth_mm.shape
    x, y = int(round(u)), int(round(v))
    if x < 0 or y < 0 or x >= w or y >= h:
        return 0.0
    win = depth_mm[max(0, y - half): y + half + 1, max(0, x - half): x + half + 1]
    valid = win[win > 0]
    if valid.size == 0:
        return 0.0
    return float(np.median(valid)) / 1000.0


class OraclePerception:
    """True image points from the synthetic script, lifted through the synthetic depth image."""

    name = "synthetic-oracle"

    def __init__(self, source, calibration: dict | None = None) -> None:
        self._source = source
        self.calibration = calibration
        self._bench: Capture | None = None

    def warm(self) -> dict:
        return {"name": self.name, "runtime": "cpu", "warm_ms": self.time_once()}

    def presence_only(self, capture: Capture) -> bool:
        """Presence from depth alone: what idle mode asks for instead of `process`."""
        return depth_presence(capture.depth_mm, capture.intrinsics)

    def time_once(self) -> float:
        """Milliseconds for one lift of the script's first frame. It is not a model, and says so by its name."""
        if self._bench is None:
            depth, color, ir = self._source.render(0)
            self._bench = Capture(seq=0, t_capture_ns=0, color=color, depth_mm=depth, ir=ir,
                                  intrinsics=self._source.intrinsics, gravity=self._source.gravity())
        t = time.perf_counter()
        self.process(self._bench)
        return (time.perf_counter() - t) * 1000.0

    def process(self, capture: Capture) -> PerceptionResult:
        t0 = time.perf_counter()
        truth = self._source.truth(capture.seq)          # the "model": 2D points and a relative shape
        t1 = time.perf_counter()
        hands: list[HandObs] = []
        depth = capture.depth_mm
        k = capture.intrinsics
        for hand in truth:
            px = hand["pixels"]
            true_joints = hand["joints"].astype(np.float64)
            if depth is None:
                continue
            anchors = [median_depth_m(depth, px[i, 0], px[i, 1]) for i in PALM_ANCHORS]
            anchors = [z for z in anchors if 0.0 < z < PRESENCE_MAX_M + 0.3]
            if not anchors:
                continue
            palm_z = float(np.median(anchors))
            z = np.zeros(N_JOINTS)
            valid = np.zeros(N_JOINTS, dtype=bool)
            for i in range(N_JOINTS):
                zi = median_depth_m(depth, px[i, 0], px[i, 1])
                if zi > 0.0 and abs(zi - palm_z) <= FINGER_BAND_M:
                    z[i], valid[i] = zi, True
                else:
                    # The fallback a real lift uses: the model's relative depth, hung on the palm anchor.
                    z[i] = palm_z + float(true_joints[i, 2] - np.median(true_joints[list(PALM_ANCHORS), 2]))
            joints = k.deproject(px, z)
            palm_xy = joints[list(PALM_ANCHORS), :2].mean(axis=0)
            palm = np.array([palm_xy[0], palm_xy[1], palm_z])
            normal = np.cross(joints[5] - joints[0], joints[17] - joints[0])
            if hand["side"] == "left":
                normal = -normal
            n = float(np.linalg.norm(normal))
            normal = normal / n if n > 1e-9 else np.array([0.0, 0.0, -1.0])
            hands.append(HandObs(
                side=hand["side"], conf=0.99,
                joints=joints.astype(np.float32),
                joint_conf=np.where(valid, 0.98, 0.6).astype(np.float32),
                depth_valid=valid,
                image=hand["image"].astype(np.float32),
                palm=palm.astype(np.float32),
                palm_normal=normal.astype(np.float32),
                size_m=float(np.linalg.norm(joints[12] - joints[0])),
            ))
        t2 = time.perf_counter()
        return PerceptionResult(hands=hands, presence=depth_presence(depth, capture.intrinsics),
                                infer_ms=(t1 - t0) * 1000.0, lift_ms=(t2 - t1) * 1000.0)
