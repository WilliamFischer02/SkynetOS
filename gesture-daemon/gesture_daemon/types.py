"""
The in-process types every stage of the daemon passes to the next (docs/13-GESTURE.md).

    Source  --Capture-->  Perception  --PerceptionResult-->  pipeline  --HandFrame-->  socket

These are NOT the wire types: those live in frames.py and mirror packages/shared/hand-frame.ts.
These hold numpy arrays, live for one frame, and are never serialised. A Capture carries pixels;
no Capture, and nothing derived from its `color`, `depth_mm` or `ir`, is ever written to disk or
sent anywhere (docs/13 § Contract A, rule S9).

Units and frames: lengths are METRES unless a name says `_mm`; the camera frame is the Gemini's
colour optical frame (+x right, +y DOWN, +z out of the lens); landmark order is MediaPipe's 21.

The shapes below are a contract between the daemon core and the perception package. Add helpers;
do not rename a field or change a shape without changing both sides in one commit.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

#: MediaPipe's landmark count, the length of every per-joint array in this package and on the wire.
N_JOINTS = 21

#: The landmarks whose depth anchors the palm: wrist and the four finger bases.
PALM_ANCHORS = (0, 5, 9, 13, 17)


@dataclass(frozen=True)
class Intrinsics:
    """Pinhole intrinsics in pixels. Of the colour stream, hence of depth aligned to colour."""

    fx: float
    fy: float
    cx: float
    cy: float
    width: int
    height: int

    def project(self, xyz: np.ndarray) -> np.ndarray:
        """Camera-frame points (..., 3) in metres -> pixel coordinates (..., 2). z must be > 0."""
        xyz = np.asarray(xyz, dtype=np.float64)
        z = xyz[..., 2]
        u = self.fx * xyz[..., 0] / z + self.cx
        v = self.fy * xyz[..., 1] / z + self.cy
        return np.stack([u, v], axis=-1)

    def deproject(self, uv: np.ndarray, z_m: np.ndarray) -> np.ndarray:
        """Pixel coordinates (..., 2) and depth in metres (...) -> camera-frame points (..., 3)."""
        uv = np.asarray(uv, dtype=np.float64)
        z = np.asarray(z_m, dtype=np.float64)
        x = (uv[..., 0] - self.cx) * z / self.fx
        y = (uv[..., 1] - self.cy) * z / self.fy
        return np.stack([x, y, z], axis=-1)


@dataclass
class Capture:
    """One camera frame, as the source delivered it. Lives in memory for the frame it is processed in."""

    seq: int
    t_capture_ns: int                 # daemon monotonic clock, ns since daemon start
    color: np.ndarray                 # H x W x 3, uint8, RGB
    depth_mm: np.ndarray | None       # H x W, uint16, millimetres, ALIGNED to colour, 0 = no reading
    ir: np.ndarray | None             # H x W, uint8, left infrared, not aligned
    intrinsics: Intrinsics            # of the colour stream, hence of the aligned depth
    gravity: tuple[float, float, float] | None   # unit vector, camera frame, from the camera IMU


@dataclass
class HandObs:
    """One hand the perception stage saw in one Capture, lifted to metres in the CAMERA frame."""

    side: str                         # 'left' | 'right' | 'unknown'
    conf: float                       # the landmark model's own score for the hand. Nothing in lifting lowers it.
    joints: np.ndarray                # (21, 3) float32, metres, CAMERA frame
    joint_conf: np.ndarray            # (21,) float32: how far each joint's 3D position can be trusted (perception/lift.py)
    depth_valid: np.ndarray           # (21,) bool: True where the joint's depth was measured by the camera
    image: np.ndarray                 # (21, 2) float32, normalised 0..1, y down
    palm: np.ndarray                  # (3,) metres
    palm_normal: np.ndarray           # (3,) unit
    size_m: float                     # the hand's size as a ruler: a slow median inside a human range, never one frame's own


@dataclass
class PerceptionResult:
    """What perception made of one Capture. `presence` comes from depth alone, not from the model."""

    hands: list[HandObs]
    presence: bool
    infer_ms: float
    lift_ms: float
