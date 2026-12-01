"""
Presence and the model's crop, from depth ALONE (docs/13-GESTURE.md; the brief's "What depth adds",
points 2 and 3).

  - PRESENCE. A hand-sized blob inside the interaction volume means a hand is there, whatever the
    landmark model says. `presence` true with no hand is then a dropped model frame, and the engine
    coasts instead of releasing a drag.
  - THE CROP. The nearest blob in the volume is the hand. The model is handed a rectangle round the
    blobs and nothing else, so it does not see a face, a second person or the room. At 640 x 480
    with a wide lens a hand 60 to 80 cm away is only 75 to 100 pixels long, so the crop is also what
    makes the hand large enough for a palm detector to find.

How a blob is found: the depth image is read at a stride (a view, no copy), every reading is tested
against the volume, the surviving pixels are grouped into bodies (an arm reaching in is one body),
and each body's NEAREST slab is taken: the part within SLAB_DEPTH_M of its closest point. That is
the hand at the end of the arm, cut off from the forearm and from anything behind it. A slab
component counts when its area in square metres is a hand's.

The volume is the calibrated interaction box when a calibration has been pushed (desk frame, tested
per pixel through the calibration's rotation and translation). When none has, it is a depth range
in front of the lens, 0.25 to 1.00 m, AND the blob must be hand-shaped in metres: no larger than a
hand with its forearm, no longer than 0.50 m, and leaving the picture, if it does, only through a
forearm's width (`_hand_shaped`). A room is full of near things; few of them are that shape.
What still counts and should not: an object the size of a hand standing clear of everything else,
a mug held up, a phone. Only a calibrated box, or a memory of the empty desk, can rule those out.
Nothing here assumes a resolution: pixels become metres through the Intrinsics, and the stride is
chosen from the image width.

Stateless except `CropTracker`, which holds the crop still between frames on purpose.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from ..types import Intrinsics

# ── named thresholds, all *start* values, none tuned on the Gemini 335 ───────────────────────────

#: Depth is read on a grid about this many pixels wide; the stride follows from the image width.
SEGMENT_GRID_WIDTH = 212
#: Without a calibration the volume is this depth range in front of the lens, metres.
DEFAULT_Z_NEAR_M = 0.25
DEFAULT_Z_FAR_M = 1.00
#: ... and, without a calibration, "near" is not enough. Measured on the Gemini 335 on 2026-11-29
#: with nobody's hand in view: presence was true in every one of 6,000 frames, because a desk edge,
#: a monitor or a chair inside that range has SOME part whose area is a hand's. So before there is
#: a calibrated box a blob must also be hand-SHAPED in metres (all *start*, none tuned on the desk):
#:   its silhouette no larger than a hand with its forearm,
DEFAULT_AREA_MAX_M2 = 0.045
#:   its box no longer than a hand with a forearm behind it, nor thinner than an edge-on hand,
HAND_EXTENT_MAX_M = 0.50
HAND_EXTENT_MIN_M = 0.02
#:   and it may run off the edge of the picture only as wide as a forearm does. A desk, a torso or
#:   a monitor leaves the picture along a long line; an arm leaves it through its own width.
BORDER_CONTACT_MAX_M = 0.14
#: Aligned depth has no readings in a thin frame round the picture, so "the edge" is this many
#: grid cells deep.
BORDER_BAND_CELLS = 4
#: The part of a body within this of its nearest point is the hand, metres.
SLAB_DEPTH_M = 0.18
#: A hand-sized blob, by silhouette area in square metres: an edge-on hand up to a hand and forearm.
HAND_AREA_MIN_M2 = 0.0025
HAND_AREA_MAX_M2 = 0.0600
#: Bodies and slab components smaller than this many grid cells are noise.
MIN_BLOB_CELLS = 6
#: With a calibration, readings this close to the desk plane are the desk, metres.
DESK_CLEARANCE_M = 0.015
#: The nearest point of a body is this percentile of its depths, so one flying pixel is not it.
NEAR_PERCENTILE = 2.0
#: At most this many blobs are reported, nearest first.
MAX_BLOBS = 4
#: The crop is the blob's box grown by this much on every side, metres at the blob's depth. A blob
#: is often only the palm (fingers are depth holes), and the fingers reach a hand's length past it.
ROI_PAD_M = 0.10
#: ... and never by fewer pixels than this.
ROI_PAD_MIN_PX = 12
#: CropTracker: the crop is redrawn this much larger than needed, as a fraction of its side, so the
#: hand can move inside it before the crop has to move.
CROP_SLACK_FRAC = 0.35
#: CropTracker: a held crop more than this many times the needed area is let go.
CROP_SHRINK_RATIO = 4.0
#: The model is never handed a crop narrower than this, pixels.
CROP_MIN_SIDE_PX = 96


@dataclass(frozen=True)
class Rect:
    """A pixel rectangle in the colour image: x0 <= x < x1, y0 <= y < y1."""

    x0: int
    y0: int
    x1: int
    y1: int

    @property
    def width(self) -> int:
        return self.x1 - self.x0

    @property
    def height(self) -> int:
        return self.y1 - self.y0

    @property
    def area(self) -> int:
        return max(0, self.width) * max(0, self.height)

    def contains(self, other: 'Rect') -> bool:
        return self.x0 <= other.x0 and self.y0 <= other.y0 and self.x1 >= other.x1 and self.y1 >= other.y1

    def union(self, other: 'Rect') -> 'Rect':
        return Rect(min(self.x0, other.x0), min(self.y0, other.y0), max(self.x1, other.x1), max(self.y1, other.y1))

    def grow(self, px: int, width: int, height: int) -> 'Rect':
        return Rect(max(0, self.x0 - px), max(0, self.y0 - px), min(width, self.x1 + px), min(height, self.y1 + px))


@dataclass(frozen=True)
class Volume:
    """
    Where a hand counts. In the CAMERA frame it is a depth range; with a calibration it is the
    interaction box in the DESK frame (desk = rotation @ camera + translation), minus the desk itself.
    """

    z_near_m: float = DEFAULT_Z_NEAR_M
    z_far_m: float = DEFAULT_Z_FAR_M
    rotation: np.ndarray | None = None       # (3, 3)
    translation: np.ndarray | None = None    # (3,)
    half_extents: np.ndarray | None = None   # (3,) metres, desk frame
    desk_y: float | None = None

    @property
    def calibrated(self) -> bool:
        return self.rotation is not None

    @staticmethod
    def from_calibration(calibration: dict | None) -> 'Volume':
        """The volume a DaemonCalibration (packages/shared/hand-frame.ts) describes; the default without one."""
        if not calibration:
            return Volume()
        try:
            rotation = np.asarray(calibration['rotation'], dtype=np.float64).reshape(3, 3)
            translation = np.asarray(calibration['translation'], dtype=np.float64).reshape(3)
            half = np.asarray(calibration['box'], dtype=np.float64).reshape(3)
        except (KeyError, TypeError, ValueError):
            return Volume()
        if not (np.isfinite(rotation).all() and np.isfinite(translation).all() and np.isfinite(half).all() and (half > 0).all()):
            return Volume()
        desk_y = calibration.get('desk_y')
        desk_y = float(desk_y) if isinstance(desk_y, (int, float)) and np.isfinite(desk_y) else None
        return Volume(rotation=rotation, translation=translation, half_extents=half, desk_y=desk_y)


@dataclass
class Blob:
    """One hand-sized thing in the volume, seen by depth alone."""

    box: Rect                 # tight box in full-resolution pixels
    roi: Rect                 # the box grown by ROI_PAD_M: what the model may look at
    depth_m: float            # median depth
    near_m: float             # nearest depth
    area_m2: float            # silhouette area
    centroid_px: tuple[float, float]
    cells: int                # grid cells in the blob


@dataclass
class Segmentation:
    presence: bool
    blobs: list[Blob]         # nearest first
    in_volume_share: float    # share of the grid that held a valid reading inside the volume
    valid_share: float        # share of the grid that held any valid reading


class _Grid:
    """The per-pixel rays of the sampling grid, cached: they change only with the intrinsics or the volume."""

    def __init__(self, intr: Intrinsics, shape: tuple[int, int], volume: Volume):
        h, w = shape
        self.stride = max(1, int(round(w / SEGMENT_GRID_WIDTH)))
        s = self.stride
        us = np.arange(0, w, s, dtype=np.float32)
        vs = np.arange(0, h, s, dtype=np.float32)
        rx = (us - intr.cx) / intr.fx
        ry = (vs - intr.cy) / intr.fy
        self.shape = (len(vs), len(us))
        #: Square metres one grid cell covers at one metre: multiply by depth squared.
        self.cell_area_at_1m = float(s * s / (intr.fx * intr.fy))
        self.focal = 0.5 * (intr.fx + intr.fy)
        if volume.calibrated:
            r = volume.rotation.astype(np.float32)
            ray = np.stack([np.broadcast_to(rx[None, :], self.shape), np.broadcast_to(ry[:, None], self.shape),
                            np.ones(self.shape, np.float32)], axis=-1)
            self.desk_ray = ray @ r.T                          # desk-frame direction per cell, (gh, gw, 3)
        else:
            self.desk_ray = None


_KERNEL = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))


class Segmenter:
    """`segment` for one volume, keeping the grid's rays between frames."""

    def __init__(self, volume: Volume | None = None) -> None:
        self.volume = volume or Volume()
        self._grid: _Grid | None = None
        self._key: tuple | None = None

    def __call__(self, depth_mm: np.ndarray, intrinsics: Intrinsics) -> Segmentation:
        key = (intrinsics, depth_mm.shape[:2])
        if self._grid is None or self._key != key:
            self._grid = _Grid(intrinsics, depth_mm.shape[:2], self.volume)
            self._key = key
        return _segment(depth_mm, self.volume, self._grid)


def segment(depth_mm: np.ndarray, intrinsics: Intrinsics, volume: Volume | None = None) -> Segmentation:
    """Find the hand-sized blobs inside the volume, nearest first. Depth alone; no model, no colour."""
    return Segmenter(volume)(depth_mm, intrinsics)


def _segment(depth_mm: np.ndarray, volume: Volume, grid: _Grid) -> Segmentation:
    h, w = depth_mm.shape[:2]
    s = grid.stride
    z = depth_mm[::s, ::s].astype(np.float32) * 1e-3           # metres, on the grid
    valid = z > 0
    if volume.calibrated:
        t = volume.translation
        e = volume.half_extents
        dx = grid.desk_ray[..., 0] * z + t[0]
        dy = grid.desk_ray[..., 1] * z + t[1]
        dz = grid.desk_ray[..., 2] * z + t[2]
        floor = -e[1] if volume.desk_y is None else max(-e[1], volume.desk_y + DESK_CLEARANCE_M)
        inside = valid & (np.abs(dx) <= e[0]) & (dy >= floor) & (dy <= e[1]) & (np.abs(dz) <= e[2])
    else:
        inside = valid & (z >= volume.z_near_m) & (z <= volume.z_far_m)

    cells = z.size
    result = Segmentation(False, [], float(inside.sum()) / cells, float(valid.sum()) / cells)
    if int(inside.sum()) < MIN_BLOB_CELLS:
        return result

    mask = cv2.morphologyEx(inside.astype(np.uint8), cv2.MORPH_CLOSE, _KERNEL)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    blobs: list[Blob] = []
    for body in range(1, count):
        if stats[body, cv2.CC_STAT_AREA] < MIN_BLOB_CELLS:
            continue
        x, y, bw, bh = (int(stats[body, k]) for k in (cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT))
        sub_z = z[y:y + bh, x:x + bw]
        sub = (labels[y:y + bh, x:x + bw] == body) & inside[y:y + bh, x:x + bw]
        depths = sub_z[sub]
        if depths.size < MIN_BLOB_CELLS:
            continue
        near = float(np.percentile(depths, NEAR_PERCENTILE))
        slab = (sub & (sub_z <= near + SLAB_DEPTH_M)).astype(np.uint8)
        n2, lab2, st2, cen2 = cv2.connectedComponentsWithStats(slab, connectivity=8)
        for part in range(1, n2):
            if st2[part, cv2.CC_STAT_AREA] < MIN_BLOB_CELLS:
                continue
            sel = lab2 == part
            pz = sub_z[sel]
            area = float((pz * pz).sum()) * grid.cell_area_at_1m
            if not (HAND_AREA_MIN_M2 <= area <= HAND_AREA_MAX_M2):
                continue
            if not volume.calibrated and not _hand_shaped(sel, pz, area, x, y, z.shape, st2[part], grid):
                continue
            px0 = (x + int(st2[part, cv2.CC_STAT_LEFT])) * s
            py0 = (y + int(st2[part, cv2.CC_STAT_TOP])) * s
            box = Rect(px0, py0, min(w, px0 + int(st2[part, cv2.CC_STAT_WIDTH]) * s), min(h, py0 + int(st2[part, cv2.CC_STAT_HEIGHT]) * s))
            depth = float(np.median(pz))
            pad = max(ROI_PAD_MIN_PX, int(round(ROI_PAD_M * grid.focal / max(depth, 1e-3))))
            blobs.append(Blob(
                box=box, roi=box.grow(pad, w, h), depth_m=depth, near_m=float(pz.min()), area_m2=area,
                centroid_px=((x + float(cen2[part, 0])) * s, (y + float(cen2[part, 1])) * s),
                cells=int(st2[part, cv2.CC_STAT_AREA]),
            ))
    blobs.sort(key=lambda b: b.near_m)
    result.blobs = blobs[:MAX_BLOBS]
    result.presence = len(result.blobs) > 0
    return result


def _hand_shaped(sel: np.ndarray, pz: np.ndarray, area: float, x: int, y: int, grid_shape: tuple[int, int],
                 stat: np.ndarray, grid: _Grid) -> bool:
    """
    The uncalibrated test: is this near thing the SIZE AND SHAPE of a hand, in metres?
    `sel` is the part's mask inside its body's window, whose top-left grid cell is (x, y).
    """
    if area > DEFAULT_AREA_MAX_M2:
        return False
    depth = float(np.median(pz))
    metres_per_cell = grid.stride * depth / grid.focal
    width_m = int(stat[cv2.CC_STAT_WIDTH]) * metres_per_cell
    height_m = int(stat[cv2.CC_STAT_HEIGHT]) * metres_per_cell
    if max(width_m, height_m) > HAND_EXTENT_MAX_M or min(width_m, height_m) < HAND_EXTENT_MIN_M:
        return False
    # How much of each edge of the picture the part runs along: the cells it has inside the band
    # at that edge, counted ALONG the edge.
    gh, gw = grid_shape
    band = BORDER_BAND_CELLS
    rows = np.flatnonzero(sel.any(axis=1)) + y            # grid rows the part occupies
    cols = np.flatnonzero(sel.any(axis=0)) + x
    contact = 0
    if rows.size and rows.min() < band:
        contact = max(contact, int(sel[: max(0, band - y), :].any(axis=0).sum()))
    if rows.size and rows.max() >= gh - band:
        contact = max(contact, int(sel[max(0, gh - band - y):, :].any(axis=0).sum()))
    if cols.size and cols.min() < band:
        contact = max(contact, int(sel[:, : max(0, band - x)].any(axis=1).sum()))
    if cols.size and cols.max() >= gw - band:
        contact = max(contact, int(sel[:, max(0, gw - band - x):].any(axis=1).sum()))
    return contact * metres_per_cell <= BORDER_CONTACT_MAX_M


def crop_for(blobs: list[Blob]) -> Rect | None:
    """The one rectangle that holds every blob's region of interest, or None when there is no blob."""
    if not blobs:
        return None
    rect = blobs[0].roi
    for blob in blobs[1:]:
        rect = rect.union(blob.roi)
    return rect


class CropTracker:
    """
    Holds the model's crop still.

    A tracking landmark model carries the hand's position from one frame to the next in the
    coordinates of the image it was given. A crop that follows the hand every frame would move those
    coordinates under it. So the crop is drawn with slack, kept while the hand stays inside it, and
    redrawn only when the hand leaves or the crop has become far too large. `changed` says when.
    """

    def __init__(self) -> None:
        self.rect: Rect | None = None
        self.changed = False

    def reset(self) -> None:
        self.rect = None
        self.changed = False

    def update(self, needed: Rect | None, width: int, height: int) -> Rect | None:
        if needed is None:
            self.changed = self.rect is not None
            self.rect = None
            return None
        held = self.rect
        if held is not None and held.contains(needed) and held.area <= CROP_SHRINK_RATIO * max(needed.area, 1):
            self.changed = False
            return held
        side = max(needed.width, needed.height, CROP_MIN_SIDE_PX)
        slack = int(round(side * CROP_SLACK_FRAC))
        cx = (needed.x0 + needed.x1) // 2
        cy = (needed.y0 + needed.y1) // 2
        half_w = max(needed.width, CROP_MIN_SIDE_PX) // 2 + slack
        half_h = max(needed.height, CROP_MIN_SIDE_PX) // 2 + slack
        rect = Rect(max(0, cx - half_w), max(0, cy - half_h), min(width, cx + half_w), min(height, cy + half_h))
        self.changed = rect != held
        self.rect = rect
        return rect
