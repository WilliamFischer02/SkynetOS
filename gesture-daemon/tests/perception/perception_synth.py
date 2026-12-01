"""
A synthetic hand and a synthetic Gemini, for the perception tests. No camera, no picture, no file:
everything is made from numbers in memory and thrown away.

  - `hand(...)`: a 21-joint skeleton in metres with known bone lengths, posed and placed in the
    camera frame (+x right, +y down, +z out of the lens).
  - `render(...)`: the depth image a camera with the given intrinsics would see of it: every bone a
    chain of spheres, the palm a filled slab, z-buffered.
  - `corrupt(...)`: what a stereo depth camera really returns: holes at fingertips, a ragged edge
    of holes and flying pixels round the silhouette, speckle, a pixel of misalignment against the
    colour image, millimetres of noise, and a background behind the fingers.

Truth comes in two kinds, and the tests print both. A depth camera measures SKIN: `surface` is each
joint moved toward the lens by the tissue over it. `joints` are the joint centres inside the hand.
The lifting in lift.py does not correct for the difference; it is a constant of a few millimetres.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from gesture_daemon.types import Intrinsics

#: A right hand, open, palm toward the lens, fingers up, wrist at the origin. Millimetres.
CANON_MM = np.array([
    (0, 0, 0),
    (25, -22, -10), (48, -50, -16), (64, -76, -18), (76, -100, -18),      # thumb
    (26, -92, 0), (30, -132, -2), (32, -157, -3), (33, -178, -4),          # index
    (4, -96, 0), (4, -141, -2), (4, -169, -3), (4, -191, -4),              # middle
    (-15, -90, 0), (-18, -130, -2), (-20, -156, -3), (-21, -177, -4),      # ring
    (-32, -78, 0), (-38, -109, -2), (-41, -128, -3), (-43, -145, -4),      # little
], dtype=np.float64)

FINGERS = ((1, 2, 3, 4), (5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (17, 18, 19, 20))
TIPS = (4, 8, 12, 16, 20)
ANCHORS = (0, 5, 9, 13, 17)
BONES = ((0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (0, 9), (9, 10), (10, 11), (11, 12),
         (0, 13), (13, 14), (14, 15), (15, 16), (0, 17), (17, 18), (18, 19), (19, 20))

#: Tissue over each joint, metres: the radius of the sphere drawn there.
RADIUS_M = np.array([0.013] + [0.011, 0.010, 0.009, 0.008] + [0.011, 0.008, 0.0075, 0.007] * 2
                    + [0.011, 0.0075, 0.007, 0.0065] + [0.010, 0.007, 0.0065, 0.006])
PALM_RADIUS_M = 0.012


def intrinsics(width: int, height: int, hfov_deg: float = 90.0) -> Intrinsics:
    """A pinhole with the given horizontal field of view and square pixels, principal point centred."""
    f = (width / 2) / np.tan(np.radians(hfov_deg) / 2)
    return Intrinsics(fx=f, fy=f, cx=width / 2 - 0.5, cy=height / 2 - 0.5, width=width, height=height)


def rot(yaw_deg: float = 0.0, pitch_deg: float = 0.0, roll_deg: float = 0.0) -> np.ndarray:
    """Rotation about camera y (yaw), then x (pitch), then z (roll)."""
    y, p, r = np.radians([yaw_deg, pitch_deg, roll_deg])
    ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    rx = np.array([[1, 0, 0], [0, np.cos(p), -np.sin(p)], [0, np.sin(p), np.cos(p)]])
    rz = np.array([[np.cos(r), -np.sin(r), 0], [np.sin(r), np.cos(r), 0], [0, 0, 1]])
    return rz @ rx @ ry


def local_hand(curl=(0.0, 0.0, 0.0, 0.0, 0.0), stretch=None, left: bool = False) -> np.ndarray:
    """
    The canonical hand in its own frame, metres. `curl` is per finger (thumb first), 0 open to 1
    closed: each of the finger's three joints flexes curl * 80 degrees toward the palm. `stretch`
    maps a bone (parent, child) to a factor on its length. `left` mirrors the hand.
    """
    pts = CANON_MM.copy() * 1e-3
    out = pts.copy()
    for f, chain in enumerate(FINGERS):
        joints = (0,) + chain                      # the wrist, then the finger from its base
        angle = 0.0
        for k, (a, b) in enumerate(zip(joints[:-1], joints[1:])):
            bone = pts[b] - pts[a]
            if k >= 1:                             # the bone from the wrist does not flex
                angle += np.radians(80.0) * curl[f] * (0.6 if f == 0 else 1.0)
                c, s = np.cos(angle), np.sin(angle)
                # Flexion about the knuckle axis (x): a finger pointing along -y turns toward -z, the palm.
                bone = np.array([bone[0], bone[1] * c - bone[2] * s, bone[1] * s + bone[2] * c])
            if stretch and (a, b) in stretch:
                bone = bone * stretch[(a, b)]
            out[b] = out[a] + bone
    if left:
        out[:, 0] = -out[:, 0]
    return out


@dataclass
class Hand:
    joints: np.ndarray        # (21, 3) joint centres, metres, camera frame
    surface: np.ndarray       # (21, 3) the skin in front of each joint, along its ray
    radius: np.ndarray        # (21,)
    normal: np.ndarray        # (3,) unit, out of the palm
    left: bool

    @property
    def bones(self) -> np.ndarray:
        return np.array([np.linalg.norm(self.joints[b] - self.joints[a]) for a, b in BONES])

    @property
    def size(self) -> float:
        return float(sum(np.linalg.norm(self.joints[b] - self.joints[a]) for a, b in ((0, 9), (9, 10), (10, 11), (11, 12))))


def hand(position=(0.0, 0.0, 0.6), yaw=0.0, pitch=0.0, roll=0.0, curl=(0, 0, 0, 0, 0), stretch=None,
         left: bool = False, scale: float = 1.0) -> Hand:
    """A posed hand whose palm centre (the centroid of the five anchors) sits at `position`."""
    local = local_hand(curl, stretch, left) * scale
    r = rot(yaw, pitch, roll)
    centre = local[list(ANCHORS)].mean(axis=0)
    joints = (local - centre) @ r.T + np.asarray(position, dtype=np.float64)
    radius = RADIUS_M * scale
    rays = joints / np.linalg.norm(joints, axis=1, keepdims=True)
    surface = joints - rays * radius[:, None]
    normal = r @ np.array([0.0, 0.0, -1.0])
    return Hand(joints, surface, radius, normal, left)


def project(points: np.ndarray, intr: Intrinsics) -> np.ndarray:
    """Camera-frame points -> pixel coordinates (N, 2)."""
    return intr.project(points)


def model_output(h: Hand, intr: Intrinsics, *, rng=None, px_noise=0.0, depth_scale=1.0, depth_noise_m=0.0):
    """
    What a landmark model would say about this hand: (image_px, rel_depth_px). The image points are
    the joint centres projected; the relative depth is each joint's depth less the wrist's, in
    pixel-equivalents at the palm's distance. `depth_scale` and `depth_noise_m` make the model's
    depth as wrong as a real one's; `px_noise` shakes the image points.
    """
    px = project(h.joints, intr)
    z = h.joints[:, 2]
    palm_z = float(np.median(z[list(ANCHORS)]))
    rel_m = (z - z[0]) * depth_scale
    if rng is not None and depth_noise_m > 0:
        rel_m = rel_m + rng.normal(0, depth_noise_m, size=21)
        rel_m[0] = 0.0
    if rng is not None and px_noise > 0:
        px = px + rng.normal(0, px_noise, size=px.shape)
    focal = 0.5 * (intr.fx + intr.fy)
    return px, rel_m * focal / palm_z


def _spheres(h: Hand, step_m: float = 0.0015):
    centres, radii = [], []
    for a, b in BONES:
        n = max(2, int(np.ceil(np.linalg.norm(h.joints[b] - h.joints[a]) / step_m)))
        t = np.linspace(0, 1, n)[:, None]
        centres.append(h.joints[a] * (1 - t) + h.joints[b] * t)
        radii.append(h.radius[a] * (1 - t[:, 0]) + h.radius[b] * t[:, 0])
    palm_r = PALM_RADIUS_M * float(h.radius[0] / RADIUS_M[0])
    for a, b, c in ((0, 1, 5), (0, 5, 9), (0, 9, 13), (0, 13, 17)):
        pa, pb, pc = h.joints[a], h.joints[b], h.joints[c]
        n = max(3, int(np.ceil(max(np.linalg.norm(pb - pa), np.linalg.norm(pc - pa)) / 0.0025)))
        for i in range(n + 1):
            for j in range(n + 1 - i):
                u, v = i / n, j / n
                centres.append((pa * (1 - u - v) + pb * u + pc * v)[None, :])
                radii.append(np.array([palm_r]))
    return np.concatenate(centres), np.concatenate(radii)


def render(hands, intr: Intrinsics, extra_spheres=None) -> np.ndarray:
    """
    Clean depth in METRES, float32, (H, W); 0 where nothing is. `hands` is a Hand or a list of them.
    `extra_spheres` is (centres (N, 3), radii (N,)) for anything else in view (a forearm, a head).
    """
    hands = [hands] if isinstance(hands, Hand) else list(hands)
    depth = np.full((intr.height, intr.width), np.inf, dtype=np.float32)
    parts = [_spheres(h) for h in hands]
    if extra_spheres is not None:
        parts.append((np.asarray(extra_spheres[0], dtype=np.float64), np.asarray(extra_spheres[1], dtype=np.float64)))
    for centres, radii in parts:
        for c, r in zip(centres, radii):
            if c[2] <= r:
                continue
            u = intr.fx * c[0] / c[2] + intr.cx
            v = intr.fy * c[1] / c[2] + intr.cy
            ru = r * intr.fx / c[2]
            rv = r * intr.fy / c[2]
            x0, x1 = int(np.floor(u - ru)), int(np.ceil(u + ru)) + 1
            y0, y1 = int(np.floor(v - rv)), int(np.ceil(v + rv)) + 1
            x0, y0 = max(x0, 0), max(y0, 0)
            x1, y1 = min(x1, intr.width), min(y1, intr.height)
            if x0 >= x1 or y0 >= y1:
                continue
            dx = (np.arange(x0, x1) - u) * c[2] / intr.fx
            dy = (np.arange(y0, y1) - v) * c[2] / intr.fy
            d2 = dx[None, :] ** 2 + dy[:, None] ** 2
            inside = d2 < r * r
            z = (c[2] - np.sqrt(np.maximum(r * r - d2, 0.0))).astype(np.float32)
            patch = depth[y0:y1, x0:x1]
            np.minimum(patch, np.where(inside, z, np.inf), out=patch)
    depth[~np.isfinite(depth)] = 0.0
    return depth


def capsule(a, b, radius: float, step_m: float = 0.004):
    """Spheres along a segment: a forearm, an upper arm."""
    a, b = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    n = max(2, int(np.ceil(np.linalg.norm(b - a) / step_m)))
    t = np.linspace(0, 1, n)[:, None]
    return a * (1 - t) + b * t, np.full(n, radius)


def plane_depth(intr: Intrinsics, normal, d: float) -> np.ndarray:
    """Depth in metres of the plane normal . p + d = 0 at every pixel; 0 where the ray misses it."""
    us = (np.arange(intr.width) - intr.cx) / intr.fx
    vs = (np.arange(intr.height) - intr.cy) / intr.fy
    n = np.asarray(normal, dtype=np.float64)
    denom = n[0] * us[None, :] + n[1] * vs[:, None] + n[2]
    with np.errstate(divide='ignore', invalid='ignore'):
        z = -d / denom
    z[~np.isfinite(z) | (z <= 0)] = 0.0
    return z.astype(np.float32)


def corrupt(clean_m: np.ndarray, rng: np.random.Generator, *, background_m=None, noise_mm: float = 3.0,
            common_mm: float = 0.0, tip_holes=None, tip_hole_px: int = 4, edge: bool = True,
            speckle: float = 0.03, shift_px=(0, 0)) -> np.ndarray:
    """
    Turn a clean rendering into what the sensor returns: uint16 millimetres, 0 = no reading.

    background_m  a depth image (or a scalar) for everything the hand does not cover; None leaves holes.
    noise_mm      per-pixel Gaussian noise; common_mm: one more draw shared by the whole frame.
    tip_holes     pixel positions (N, 2) to punch holes of radius tip_hole_px at (fingertips).
    edge          the silhouette's one-pixel rim becomes half holes, half flying pixels.
    speckle       share of all pixels dropped at random.
    shift_px      (dx, dy) the depth image is displaced against the colour image.
    """
    h, w = clean_m.shape
    hand_mask = clean_m > 0
    depth = clean_m.astype(np.float64).copy()
    if background_m is not None:
        bg = np.broadcast_to(np.asarray(background_m, dtype=np.float64), depth.shape)
        depth = np.where(hand_mask, depth, bg)
    if edge:
        inner = hand_mask.copy()
        inner[1:, :] &= hand_mask[:-1, :]
        inner[:-1, :] &= hand_mask[1:, :]
        inner[:, 1:] &= hand_mask[:, :-1]
        inner[:, :-1] &= hand_mask[:, 1:]
        rim = hand_mask & ~inner
        draw = rng.random(depth.shape)
        depth[rim & (draw < 0.5)] = 0.0
        if background_m is not None:
            fly = rim & (draw >= 0.5)
            depth[fly] = depth[fly] + rng.random(int(fly.sum())) * (bg[fly] - depth[fly])
    valid = depth > 0
    depth = depth * 1e3 + rng.normal(0, noise_mm, size=depth.shape) + (rng.normal(0, common_mm) if common_mm > 0 else 0.0)
    depth[~valid] = 0.0
    if speckle > 0:
        depth[rng.random(depth.shape) < speckle] = 0.0
    if tip_holes is not None:
        yy, xx = np.mgrid[0:h, 0:w]
        for (u, v) in np.asarray(tip_holes, dtype=np.float64):
            depth[(xx - u) ** 2 + (yy - v) ** 2 <= tip_hole_px ** 2] = 0.0
    if shift_px != (0, 0):
        depth = np.roll(depth, (shift_px[1], shift_px[0]), axis=(0, 1))
    return np.clip(np.rint(depth), 0, 65535).astype(np.uint16)
