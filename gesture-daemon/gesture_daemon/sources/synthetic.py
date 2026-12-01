"""
The synthetic source: a scripted pair of hands, rendered into a synthetic depth image.

It exists so the whole daemon (capture thread, perception, hand ids, the desk transform, the
socket, the systems check) can run and be measured with no camera attached. Nothing here is
random: frame `seq` always produces the same scene, so a test can ask `truth(seq)` what the hands
really were and compare it with what came out of the socket.

The script, per frame time t = seq / fps:

  - a RIGHT hand, always present, palm toward the lens, drifting on a slow Lissajous, rolling about
    its forearm axis like a doorknob (that roll is what a wrist gyro would feel: see
    `angular_velocity`), and pinching index to thumb for about half a second in every two;
  - a LEFT hand that is in view for five seconds in every ten.

What a Capture holds: `depth_mm` is a uint16 image with a flat background at 1.2 m, a block of
zeros (a "glare hole") in one corner, and the hands drawn at their true depths; `color` is a plain
grey image with the hand silhouettes in one flat tone; `ir` is the same silhouette in grey.
They are arrays in memory. Nothing is ever written to disk.

A landmark model finds nothing in a flat silhouette, so `--source synthetic` is paired with the
oracle perception (oracle.py), which takes the true image points and lifts them through THIS depth
image, the way a real lift would.
"""
from __future__ import annotations

import math
import time

import cv2
import numpy as np

from .. import clock
from ..types import Capture, Intrinsics
from .base import Source, SourceDevice, SourceError, StreamInfo

#: Canonical open RIGHT hand, hand-local metres: +x toward the thumb, +y toward the fingertips,
#: +z out of the palm. Landmark order is MediaPipe's. Wrist to middle fingertip is 0.190 m.
HAND_OPEN = np.array([
    (0.000, 0.000, 0.000),
    (0.032, 0.028, 0.004), (0.055, 0.050, 0.008), (0.070, 0.072, 0.010), (0.080, 0.092, 0.011),
    (0.025, 0.092, 0.000), (0.027, 0.132, 0.002), (0.028, 0.156, 0.003), (0.029, 0.176, 0.004),
    (0.004, 0.096, 0.000), (0.004, 0.141, 0.002), (0.004, 0.168, 0.003), (0.004, 0.190, 0.004),
    (-0.015, 0.091, 0.000), (-0.017, 0.131, 0.002), (-0.018, 0.156, 0.003), (-0.018, 0.176, 0.004),
    (-0.032, 0.080, 0.000), (-0.036, 0.110, 0.002), (-0.038, 0.129, 0.003), (-0.039, 0.146, 0.004),
], dtype=np.float64)

#: The same hand with index and thumb closed onto each other in front of the palm. Only the thumb
#: (2, 3, 4) and the index finger (6, 7, 8) differ: a pinch barely moves the palm, which is the point.
HAND_PINCH = HAND_OPEN.copy()
HAND_PINCH[2] = (0.050, 0.052, 0.020)
HAND_PINCH[3] = (0.052, 0.078, 0.036)
HAND_PINCH[4] = (0.044, 0.098, 0.048)
HAND_PINCH[6] = (0.030, 0.124, 0.022)
HAND_PINCH[7] = (0.036, 0.118, 0.040)
HAND_PINCH[8] = (0.042, 0.100, 0.050)

#: Bones as landmark index pairs, for drawing.
BONES = (
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (5, 9), (9, 10), (10, 11), (11, 12),
    (9, 13), (13, 14), (14, 15), (15, 16),
    (13, 17), (17, 18), (18, 19), (19, 20), (0, 17),
)
PALM_POLY = (0, 1, 5, 9, 13, 17)

BACKGROUND_MM = 1200
FINGER_WIDTH_M = 0.016

#: Hand-local to camera when the palm faces the lens with the fingers up the image: a half turn about x.
_BASE = np.diag([1.0, -1.0, -1.0])

ROLL_AMPLITUDE_RAD = 0.5
ROLL_HZ = 0.7
PINCH_PERIOD_S = 2.0


def pinch_amount(t: float) -> float:
    """0 open .. 1 closed. Open 1.2 s, closing 0.15 s, held 0.5 s, opening 0.15 s."""
    p = t % PINCH_PERIOD_S
    if p < 1.2:
        return 0.0
    if p < 1.35:
        return (p - 1.2) / 0.15
    if p < 1.85:
        return 1.0
    return 1.0 - (p - 1.85) / 0.15


def roll_angle(t: float) -> float:
    return ROLL_AMPLITUDE_RAD * math.sin(2.0 * math.pi * ROLL_HZ * t)


def roll_rate(t: float) -> float:
    """d(roll)/dt in rad/s: the right hand's angular speed about its forearm axis."""
    return ROLL_AMPLITUDE_RAD * 2.0 * math.pi * ROLL_HZ * math.cos(2.0 * math.pi * ROLL_HZ * t)


def _rot_y(a: float) -> np.ndarray:
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]])


def _rot_x(a: float) -> np.ndarray:
    c, s = math.cos(a), math.sin(a)
    return np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]])


def hand_pose(side: str, t: float) -> tuple[np.ndarray, float] | None:
    """(21 x 3 joints in the CAMERA frame, pinch amount) for one hand at time t, or None when it is out of view."""
    if side == "right":
        a = pinch_amount(t)
        local = HAND_OPEN + (HAND_PINCH - HAND_OPEN) * a
        rot = _BASE @ _rot_x(math.radians(-10.0)) @ _rot_y(roll_angle(t))
        origin = np.array([
            0.10 + 0.07 * math.sin(2.0 * math.pi * t / 4.0),
            0.09 + 0.04 * math.sin(2.0 * math.pi * t / 5.0 + 1.0),
            0.55 + 0.03 * math.sin(2.0 * math.pi * t / 7.0),
        ])
        return local @ rot.T + origin, a
    if side == "left":
        if not 3.0 <= (t % 10.0) < 8.0:
            return None
        local = HAND_OPEN * np.array([-1.0, 1.0, 1.0])
        rot = _BASE @ _rot_x(math.radians(-6.0))
        origin = np.array([-0.15 + 0.02 * math.sin(2.0 * math.pi * t / 6.0), 0.10, 0.60])
        return local @ rot.T + origin, 0.0
    raise ValueError(side)


class SyntheticSource(Source):
    """Deterministic hands on a script. `realtime=False` returns frames as fast as they are asked for."""

    kind = "synthetic"

    def __init__(self, fps: float = 60.0, width: int = 640, height: int = 480, realtime: bool = True,
                 frames: int | None = None, start_seq: int = 0) -> None:
        super().__init__()
        self.fps = float(fps)
        self.width = int(width)
        self.height = int(height)
        self.realtime = realtime
        self.limit = frames
        self._seq = int(start_seq)
        self._t0: float | None = None
        self._open = False
        f = 460.0 * self.width / 640.0
        self.intrinsics = Intrinsics(fx=f, fy=f, cx=self.width / 2.0, cy=self.height / 2.0, width=self.width, height=self.height)
        #: Pitched down 30 degrees: gravity leans toward +z in the optical frame.
        self._gravity = (0.0, math.cos(math.radians(30.0)), math.sin(math.radians(30.0)))
        self._bg_depth = np.full((self.height, self.width), BACKGROUND_MM, dtype=np.uint16)
        # A block with no depth reading, like glare off a monitor.
        self._bg_depth[: self.height // 6, self.width * 5 // 6:] = 0
        self._bg_color = np.full((self.height, self.width, 3), 40, dtype=np.uint8)
        self._bg_ir = np.full((self.height, self.width), 30, dtype=np.uint8)

    # ------------------------------------------------------------------ Source

    def open(self) -> None:
        self._open = True
        self._t0 = None

    def close(self) -> None:
        self._open = False

    def device(self) -> SourceDevice | None:
        return SourceDevice(name="synthetic", serial="SYNTHETIC", firmware="0", usb="unknown", connection="none")

    def streams(self) -> list[StreamInfo]:
        return [
            StreamInfo("color", self.width, self.height, self.fps, "RGB", "synthetic silhouette"),
            StreamInfo("depth", self.width, self.height, self.fps, "Y16", "synthetic, already in the colour frame"),
            StreamInfo("ir", self.width, self.height, self.fps, "Y8", "synthetic silhouette"),
        ]

    def nominal_fps(self) -> float:
        return self.fps

    def gravity(self) -> tuple[float, float, float] | None:
        return self._gravity

    def gravity_samples(self) -> int:
        return self._seq

    def notes(self) -> list[str]:
        return ["synthetic source: no camera is open"]

    def read(self, timeout_s: float = 1.0) -> Capture | None:
        if not self._open:
            raise SourceError("the synthetic source is closed")
        if self.limit is not None and self._seq >= self.limit:
            raise SourceError("the synthetic source has played its script")
        if self.realtime:
            now = time.perf_counter()
            if self._t0 is None:
                self._t0 = now - self._seq / self.fps
            due = self._t0 + self._seq / self.fps
            wait = due - now
            if wait > timeout_s:
                time.sleep(timeout_s)
                return None
            if wait > 0:
                time.sleep(wait)
        seq = self._seq
        self._seq += 1
        depth, color, ir = self.render(seq)
        self.delivered.color += 1
        self.delivered.depth += 1
        self.delivered.ir += 1
        return Capture(seq=seq, t_capture_ns=clock.now_ns(), color=color, depth_mm=depth, ir=ir,
                       intrinsics=self.intrinsics, gravity=self._gravity)

    # ------------------------------------------------------------------ the script

    def time_of(self, seq: int) -> float:
        return seq / self.fps

    def truth(self, seq: int) -> list[dict]:
        """
        What the hands really were in frame `seq`: for each hand in view,
        {side, joints (21,3) float32 metres camera frame, image (21,2) float32 normalised, pinch 0..1}.
        """
        t = self.time_of(seq)
        out = []
        for side in ("right", "left"):
            pose = hand_pose(side, t)
            if pose is None:
                continue
            joints, pinch = pose
            px = self.intrinsics.project(joints)
            image = px / np.array([self.width, self.height], dtype=np.float64)
            out.append({"side": side, "joints": joints.astype(np.float32), "image": image.astype(np.float32),
                        "pixels": px, "pinch": pinch})
        return out

    def angular_velocity(self, t: float) -> tuple[float, float, float]:
        """The right hand's angular velocity in its own frame at time t, rad/s: what a watch on that wrist would feel."""
        return (0.0, roll_rate(t), 0.0)

    def render(self, seq: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(depth_mm uint16 HxW, colour uint8 HxWx3 RGB, ir uint8 HxW) for frame `seq`. In memory only."""
        depth = self._bg_depth.copy()
        hands = sorted(self.truth(seq), key=lambda h: -float(h["joints"][:, 2].mean()))  # far hand first
        for hand in hands:
            self._draw_hand(depth, hand["joints"], hand["pixels"])
        mask = (depth != BACKGROUND_MM) & (depth != 0)
        color = self._bg_color.copy()
        color[mask] = (205, 160, 130)
        ir = self._bg_ir.copy()
        ir[mask] = 190
        return depth, color, ir

    def _draw_hand(self, depth: np.ndarray, joints: np.ndarray, pixels: np.ndarray) -> None:
        pts = np.round(pixels).astype(np.int32)
        z_mm = np.clip(np.round(joints[:, 2].astype(np.float64) * 1000.0), 1, 65535).astype(int)
        thick = max(2, int(round(FINGER_WIDTH_M * self.intrinsics.fx / float(joints[:, 2].mean()))))
        # The palm first, at its own median depth, then bones and joints from far to near so the
        # nearer part of the hand wins a pixel, as it would in a depth camera.
        palm_z = int(np.median(z_mm[list(PALM_POLY)]))
        cv2.fillConvexPoly(depth, cv2.convexHull(pts[list(PALM_POLY)]), palm_z)
        for a, b in sorted(BONES, key=lambda ab: -(z_mm[ab[0]] + z_mm[ab[1]])):
            cv2.line(depth, tuple(map(int, pts[a])), tuple(map(int, pts[b])), int((z_mm[a] + z_mm[b]) // 2), thick)
        for i in np.argsort(-z_mm):
            cv2.circle(depth, tuple(map(int, pts[i])), max(2, thick // 2 + 1), int(z_mm[i]), -1)
