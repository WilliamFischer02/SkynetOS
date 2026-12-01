"""
Planes: the desk, the palm, and the rotation that turns the camera's frame into the desk's
(docs/13-GESTURE.md; the brief's "What depth adds", point 4, and "Three frames, one clock").

  - THE DESK. A RANSAC fit to the depth image gives the resting plane the keyboard gate is measured
    from (rule S10). Gravity from the camera's IMU, when there is one, says which plane is the desk
    rather than a monitor or a wall: only planes whose normal is near "up" are considered.
  - THE PALM. A least-squares plane through the wrist and the four finger bases; its normal, pointed
    OUT of the palm, is what "palm toward the screen" is decided from.
  - CAMERA TO DESK. The desk frame has +y up (against gravity), +z toward William, +x to his right,
    and its origin at the centre of the interaction box. Gravity fixes the tilt; the calibration's
    box centre fixes the origin; the heading is the lens's own, unless the caller knows better.

Pure functions, numpy only. The random generator is passed in, so a fit can be repeated exactly.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from ..types import PALM_ANCHORS, Intrinsics

# ── named thresholds, all *start* values ─────────────────────────────────────────────────────────

#: RANSAC: hypotheses tried, and how far from a plane a point may be and still support it, metres.
RANSAC_ITERATIONS = 200
RANSAC_INLIER_M = 0.006
#: At most this many points go into a fit (drawn evenly from what was given).
RANSAC_MAX_POINTS = 4000
#: A plane needs this share of the points behind it to be believed.
RANSAC_MIN_INLIER_SHARE = 0.15
#: With gravity known, the desk's normal must be within this of "up", degrees.
DESK_MAX_TILT_DEG = 12.0
#: The depth image is read at this stride for the desk fit, and readings beyond this are ignored, metres.
DESK_FIT_STRIDE = 8
DESK_FIT_MAX_RANGE_M = 2.0
#: Palm-side evidence weaker than this share of the palm's length is not decisive (hand-geometry.ts uses the same).
PALMAR_DECISIVE = 0.08


@dataclass
class Plane:
    """The plane normal . p + d = 0, `normal` unit length, metres. `ok` False means nothing was found."""

    normal: np.ndarray        # (3,)
    d: float
    inliers: int
    share: float              # inliers over points considered
    rms_m: float              # RMS distance of the inliers from the plane
    ok: bool

    def distance(self, points: np.ndarray) -> np.ndarray:
        """Signed distance of points (..., 3) from the plane, positive on the side the normal points to."""
        return np.asarray(points, dtype=np.float64) @ self.normal + self.d


_NO_PLANE = Plane(np.array([0.0, -1.0, 0.0]), 0.0, 0, 0.0, float('nan'), False)


def _least_squares_plane(points: np.ndarray) -> tuple[np.ndarray, float]:
    centre = points.mean(axis=0)
    _, _, vt = np.linalg.svd(points - centre, full_matrices=False)
    normal = vt[-1]
    return normal, -float(normal @ centre)


def fit_plane_ransac(
    points: np.ndarray,
    *,
    rng: np.random.Generator | None = None,
    iterations: int = RANSAC_ITERATIONS,
    inlier_m: float = RANSAC_INLIER_M,
    up: np.ndarray | None = None,
    max_tilt_deg: float = DESK_MAX_TILT_DEG,
    min_share: float = RANSAC_MIN_INLIER_SHARE,
) -> Plane:
    """
    A robust plane through (N, 3) points: RANSAC over three-point hypotheses, then a least-squares
    refit on the winner's inliers. With `up` given, only planes whose normal lies within
    `max_tilt_deg` of it are candidates, and the returned normal points along it.
    """
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    pts = pts[np.isfinite(pts).all(axis=1)]
    if pts.shape[0] > RANSAC_MAX_POINTS:
        pts = pts[np.linspace(0, pts.shape[0] - 1, RANSAC_MAX_POINTS).astype(np.intp)]
    n = pts.shape[0]
    if n < 3:
        return _NO_PLANE
    rng = rng or np.random.default_rng(0)
    idx = rng.integers(0, n, size=(iterations, 3))
    a, b, c = pts[idx[:, 0]], pts[idx[:, 1]], pts[idx[:, 2]]
    normals = np.cross(b - a, c - a)
    norms = np.linalg.norm(normals, axis=1)
    good = norms > 1e-9
    normals = normals / np.maximum(norms, 1e-12)[:, None]
    up_unit = None
    if up is not None:
        up_unit = np.asarray(up, dtype=np.float64)
        up_unit = up_unit / max(np.linalg.norm(up_unit), 1e-12)
        good &= np.abs(normals @ up_unit) >= np.cos(np.radians(max_tilt_deg))
    if not good.any():
        return _NO_PLANE
    normals, a = normals[good], a[good]
    offsets = -np.einsum('ij,ij->i', normals, a)
    support = (np.abs(pts @ normals.T + offsets[None, :]) <= inlier_m).sum(axis=0)
    best = int(np.argmax(support))
    inlier = np.abs(pts @ normals[best] + offsets[best]) <= inlier_m
    if int(inlier.sum()) < 3:
        return _NO_PLANE
    normal, d = _least_squares_plane(pts[inlier])
    # One more pass on the refit plane: the three-point guess is rarely the best the data can do.
    inlier = np.abs(pts @ normal + d) <= inlier_m
    if int(inlier.sum()) >= 3:
        normal, d = _least_squares_plane(pts[inlier])
    if up_unit is not None:
        if normal @ up_unit < 0:
            normal, d = -normal, -d
    elif d < 0:
        normal, d = -normal, -d            # no gravity: the normal faces the camera's side of the plane
    residual = pts[inlier] @ normal + d
    share = float(inlier.sum()) / n
    return Plane(normal, float(d), int(inlier.sum()), share, float(np.sqrt(np.mean(residual ** 2))), share >= min_share)


def depth_points(depth_mm: np.ndarray, intrinsics: Intrinsics, stride: int = DESK_FIT_STRIDE,
                 max_range_m: float = DESK_FIT_MAX_RANGE_M) -> np.ndarray:
    """Camera-frame points (N, 3), metres, from the valid readings of a depth image read at a stride."""
    h, w = depth_mm.shape[:2]
    z = depth_mm[::stride, ::stride].astype(np.float64) * 1e-3
    us = np.arange(0, w, stride, dtype=np.float64)
    vs = np.arange(0, h, stride, dtype=np.float64)
    keep = (z > 0) & (z <= max_range_m)
    x = (us[None, :] - intrinsics.cx) / intrinsics.fx * z
    y = (vs[:, None] - intrinsics.cy) / intrinsics.fy * z
    return np.stack([x[keep], y[keep], z[keep]], axis=1)


def fit_desk_plane(
    depth_mm: np.ndarray,
    intrinsics: Intrinsics,
    gravity: tuple[float, float, float] | np.ndarray | None = None,
    *,
    rng: np.random.Generator | None = None,
) -> Plane:
    """
    The desk plane in the camera frame, from depth. The normal points UP, away from the desk's
    surface toward the hands: against gravity when gravity is known, toward the camera otherwise.
    Without gravity the largest plane in view wins, which is the desk only if the desk fills the view.
    """
    pts = depth_points(depth_mm, intrinsics)
    up = None
    if gravity is not None:
        g = np.asarray(gravity, dtype=np.float64)
        if np.isfinite(g).all() and np.linalg.norm(g) > 1e-6:
            up = -g
    return fit_plane_ransac(pts, rng=rng, up=up)


def palm_plane_normal(joints: np.ndarray, side: str = 'unknown') -> np.ndarray:
    """
    The unit normal OUT of the palm, same frame as `joints` (21, 3).

    The plane is least squares through the wrist and the four finger bases. Which of its two sides
    is the palm is read from anatomy first, as packages/shared/hand-geometry.ts does: fingers only
    curl toward the palm, and the thumb rests in front of it. When the hand is flat and that says
    nothing decisive, the model's handedness decides; when that is unknown too, the side facing the
    camera does, because an engaged hand shows the camera its palm.
    """
    j = np.asarray(joints, dtype=np.float64)
    anchors = j[list(PALM_ANCHORS)]
    normal, _ = _least_squares_plane(anchors)
    wrist = j[0]
    palm_len = float(np.linalg.norm(j[9] - wrist))
    if palm_len < 1e-9:
        return np.array([0.0, 0.0, -1.0], dtype=np.float32)

    evidence = 0.0
    for mcp, pip, dip, tip in ((5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (17, 18, 19, 20)):
        chain = np.linalg.norm(j[pip] - j[mcp]) + np.linalg.norm(j[dip] - j[pip]) + np.linalg.norm(j[tip] - j[dip])
        reach = np.linalg.norm(j[tip] - j[mcp]) / max(chain, 1e-9)       # 1 straight, small when curled
        curl = float(np.clip((1.0 - reach) / 0.6, 0.0, 1.0))
        evidence += float((j[tip] - j[mcp]) @ normal) * curl
    evidence += 1.5 * float((j[4] - wrist) @ normal)
    if abs(evidence) > PALMAR_DECISIVE * palm_len:
        sign = 1.0 if evidence > 0 else -1.0
    elif side in ('left', 'right'):
        # For a right hand, (index base - wrist) x (little-finger base - wrist) points out of the palm.
        chiral = np.cross(j[5] - wrist, j[17] - wrist)
        if side == 'left':
            chiral = -chiral
        sign = 1.0 if chiral @ normal >= 0 else -1.0
    else:
        sign = 1.0 if normal[2] <= 0 else -1.0                           # toward the lens
    return (normal * sign).astype(np.float32)


def camera_to_desk(
    gravity: tuple[float, float, float] | np.ndarray,
    box_centre_cam: tuple[float, float, float] | np.ndarray,
    forward_cam: tuple[float, float, float] | np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """
    (R, t) with desk = R @ camera + t: the `rotation` (row-major) and `translation` of a
    DaemonCalibration.

    gravity         the direction gravity pulls, in the camera frame (the Gemini's IMU).
    box_centre_cam  the centre of the interaction box in the camera frame, metres: the desk origin.
    forward_cam     which way "toward William" is, in the camera frame. Default: out of the lens,
                    which is right for a camera that looks at him from beside the screen. A camera
                    mounted elsewhere needs the wizard to say.

    +y is up, +z is `forward_cam` made level, +x = y cross z, which is William's right when the
    camera faces him. Raises ValueError when gravity is missing or the forward direction is vertical.
    """
    g = np.asarray(gravity, dtype=np.float64).reshape(3)
    norm = np.linalg.norm(g)
    if not np.isfinite(g).all() or norm < 1e-6:
        raise ValueError('gravity is zero or not finite: the camera-to-desk rotation needs the IMU')
    up = -g / norm
    forward = np.array([0.0, 0.0, 1.0]) if forward_cam is None else np.asarray(forward_cam, dtype=np.float64).reshape(3)
    level = forward - up * (forward @ up)
    length = np.linalg.norm(level)
    if length < 1e-3:
        raise ValueError('the forward direction is vertical: the desk frame has no heading')
    z_axis = level / length
    x_axis = np.cross(up, z_axis)
    rotation = np.stack([x_axis, up, z_axis], axis=0)
    translation = -rotation @ np.asarray(box_centre_cam, dtype=np.float64).reshape(3)
    return rotation, translation


def angle_between_deg(a: np.ndarray, b: np.ndarray) -> float:
    """The unsigned angle between two vectors, degrees. atan2 form: exact near 0 and 180."""
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    return float(np.degrees(np.arctan2(np.linalg.norm(np.cross(a, b)), a @ b)))
