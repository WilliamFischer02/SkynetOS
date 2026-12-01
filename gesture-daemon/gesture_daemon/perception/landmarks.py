"""
The landmark model: a colour frame in, 21 image points per hand out (docs/13-GESTURE.md).

`LandmarkModel` is the whole interface the rest of the daemon knows:

    warm()                          load, run once, say what it is running on
    detect(color_rgb, t_ns, roi)    -> a list of HandDetection, one per hand

A HandDetection is the tuple (image, rel_depth, side, score): 21 image points normalised 0..1 over
the FULL colour frame with y down, in MediaPipe's landmark order; 21 depths relative to the wrist in
units of the image WIDTH (MediaPipe's own convention: "roughly the same scale as x"), positive away
from the lens, or None when the model has no depth; 'left' | 'right' | 'unknown' for the SUBJECT'S
hand; and the model's confidence. Nothing metric comes out of a model: lift.py makes metres.

`roi` is the rectangle the model may look at (segment.py draws it round the depth blobs). The model
is given those pixels and no others, and answers in full-frame coordinates. A model may also set
`wants_boxes = True` to be handed each blob's own rectangle (`boxes=`), as the top-down model in
litert_hands.py does.

The baseline is MediaPipe's Hand Landmarker (Apache-2.0; the Tasks API of mediapipe 1.2.x, a ctypes
binding over a C library). Two facts about it, both measured on this machine on 2026-11-29 with
mediapipe 1.2.3 and recorded in the report that came with this file:

  - It runs on the CPU. The Windows wheel is built without GPU support: asking for the GPU delegate
    fails at creation with "GPU processing is disabled in build flags". So `runtime` is 'cpu', said
    plainly, and nothing here asks for the GPU on Windows. It does not meet the 10 ms allowance
    with two hands wanted; litert_hands.py runs the same network on the GPU and does.
  - Handedness names the subject's own hand in an unmirrored image, which is what the camera gives,
    so the label is passed through unswapped.

Running mode: VIDEO. It is synchronous, so the landmarks belong to the same Capture as the depth
they are lifted with, and it tracks, so the palm detector does not run on every frame. LIVE_STREAM
answers on another thread and drops frames when busy, which would cut that tie.

No image is written or sent by anything in this file.
"""
from __future__ import annotations

import os
import platform
import time
from pathlib import Path
from typing import NamedTuple, Protocol

import numpy as np

from ..types import N_JOINTS
from .segment import Rect

#: Hands looked for. Two: the vocabulary's zoom needs both.
MAX_HANDS = 2
#: MediaPipe's three thresholds, at its own defaults (start values, untuned).
MIN_DETECTION_CONFIDENCE = 0.5
MIN_PRESENCE_CONFIDENCE = 0.5
MIN_TRACKING_CONFIDENCE = 0.5
#: Frames run through a model in `warm` before the timed one.
WARM_RUNS = 3
#: The file MediaPipe's Hand Landmarker is loaded from, and where it is looked for by default: the
#: copy SkynetOS's own vision window already keeps.
HAND_LANDMARKER_FILE = 'hand_landmarker.task'


class HandDetection(NamedTuple):
    """One hand as a landmark model saw it. See the module docstring for the units."""

    image: np.ndarray               # (21, 2) float32, normalised 0..1 over the full frame, y down
    rel_depth: np.ndarray | None    # (21,) float32, relative to the wrist, in image widths, + is farther
    side: str                       # 'left' | 'right' | 'unknown'
    score: float


class LandmarkModel(Protocol):
    """What the pipeline needs from a landmark model, and all it may assume."""

    name: str

    def warm(self) -> dict:
        """Load the model and run it. Returns {'name', 'runtime': 'gpu' | 'cpu', 'warm_ms'}."""
        ...

    def detect(self, color_rgb: np.ndarray, t_ns: int, roi: Rect | None = None) -> list[HandDetection]:
        """Hands in one H x W x 3 uint8 RGB frame stamped `t_ns`. Only `roi` is looked at, when given."""
        ...

    def close(self) -> None:
        ...


class ModelMissing(RuntimeError):
    """The model's weights are not where they were looked for. The message says where."""


def default_model_path() -> Path:
    """`%LOCALAPPDATA%/SkynetOS/vision/hand_landmarker.task`, the copy the app's vision window uses."""
    local = os.environ.get('LOCALAPPDATA')
    base = Path(local) if local else Path.home() / 'AppData' / 'Local'
    return base / 'SkynetOS' / 'vision' / HAND_LANDMARKER_FILE


def _world_depth_in_widths(image_px: np.ndarray, world: np.ndarray, width: int) -> np.ndarray | None:
    """
    Relative depth from MediaPipe's WORLD landmarks, put in the image's units.

    The scale is the least-squares fit of world x, y onto image x, y over all 21 points: the
    weak-perspective model, which packages/shared/hand-geometry.ts uses for the same purpose. World
    depth is the model's better depth; the image landmarks are its better x and y.
    """
    wc = world[:, :2] - world[:, :2].mean(axis=0)
    ic = image_px - image_px.mean(axis=0)
    den = float((wc * wc).sum())
    if den <= 0:
        return None
    px_per_m = float((ic * wc).sum()) / den
    if not np.isfinite(px_per_m) or px_per_m <= 0:
        return None
    return ((world[:, 2] - world[0, 2]) * px_per_m / width).astype(np.float32)


class MediaPipeHands:
    """MediaPipe Hand Landmarker behind `LandmarkModel`."""

    name = 'mediapipe-hand-landmarker'

    def __init__(self, model_path: str | os.PathLike | None = None, max_hands: int = MAX_HANDS) -> None:
        self.model_path = Path(model_path) if model_path else default_model_path()
        self.max_hands = max_hands
        self.runtime = 'cpu'
        self._landmarker = None
        self._mp = None
        self._last_ts_ms = 0
        self._bench_input = None

    # ── loading ────────────────────────────────────────────────────────────────────────────────
    def _create(self):
        if not self.model_path.is_file():
            raise ModelMissing(
                f'The hand landmark model is not at {self.model_path}. It is the file the vision window '
                f'downloads ({HAND_LANDMARKER_FILE}); put it there or pass its path.'
            )
        import mediapipe as mp
        from mediapipe.tasks.python import vision
        from mediapipe.tasks.python.core.base_options import BaseOptions

        self._mp = mp
        # The buffer, not the path: the C library's own file opening does not survive every Windows path.
        options = vision.HandLandmarkerOptions(
            base_options=BaseOptions(model_asset_buffer=self.model_path.read_bytes(), delegate=BaseOptions.Delegate.CPU),
            running_mode=vision.RunningMode.VIDEO,
            num_hands=self.max_hands,
            min_hand_detection_confidence=MIN_DETECTION_CONFIDENCE,
            min_hand_presence_confidence=MIN_PRESENCE_CONFIDENCE,
            min_tracking_confidence=MIN_TRACKING_CONFIDENCE,
        )
        return vision.HandLandmarker.create_from_options(options)

    def warm(self) -> dict:
        if self._landmarker is None:
            self._landmarker = self._create()
        # A frame of noise: nothing to find, but every stage up to the palm detector runs and allocates.
        frame = np.random.default_rng(0).integers(0, 255, size=(480, 640, 3), dtype=np.uint8)
        for _ in range(WARM_RUNS):
            self._run(frame)
        start = time.perf_counter()
        self._run(frame)
        warm_ms = (time.perf_counter() - start) * 1e3
        return {'name': f'{self.name} (mediapipe {self._mp.__version__}, {platform.system()})',
                'runtime': self.runtime, 'warm_ms': round(warm_ms, 3)}

    def time_once(self) -> float:
        """
        Milliseconds for ONE run on a fixed frame of noise: nothing to find, so the palm detector
        runs. It goes through the same VIDEO-mode graph as real frames, so a hand being tracked may
        have to be found again afterwards.
        """
        if self._landmarker is None:
            self._landmarker = self._create()
        if self._bench_input is None:
            self._bench_input = np.random.default_rng(0).integers(0, 255, size=(480, 640, 3), dtype=np.uint8)
        start = time.perf_counter()
        self._run(self._bench_input)
        return (time.perf_counter() - start) * 1e3

    # ── running ────────────────────────────────────────────────────────────────────────────────
    def _run(self, rgb: np.ndarray, ts_ms: int | None = None):
        mp = self._mp
        ts = self._last_ts_ms + 1 if ts_ms is None or ts_ms <= self._last_ts_ms else ts_ms
        self._last_ts_ms = ts
        image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
        return self._landmarker.detect_for_video(image, ts)

    def detect(self, color_rgb: np.ndarray, t_ns: int, roi: Rect | None = None) -> list[HandDetection]:
        if self._landmarker is None:
            self.warm()
        height, width = color_rgb.shape[:2]
        if roi is None or roi.width < 2 or roi.height < 2:
            view = color_rgb
        else:
            # The crop is a MASK: everything outside it is black, and the frame keeps its size.
            # Cutting the rectangle out instead moves the picture under MediaPipe's tracker, which
            # carries each hand from frame to frame in image coordinates and cannot be told to let
            # go: measured on 2026-11-29, a crop that moved 40 px put that frame's landmarks 3 to
            # 11 px out, and one that jumped put a hand 35 px from where it was.
            view = np.zeros_like(color_rgb)
            view[roi.y0:roi.y1, roi.x0:roi.x1] = color_rgb[roi.y0:roi.y1, roi.x0:roi.x1]
        result = self._run(view, int(t_ns // 1_000_000))
        return self._convert(result, width, height)

    def _convert(self, result, width: int, height: int) -> list[HandDetection]:
        ox, oy, cw, ch = 0, 0, width, height
        hands: list[HandDetection] = []
        for i, landmarks in enumerate(result.hand_landmarks):
            if len(landmarks) != N_JOINTS:
                continue
            raw = np.array([(p.x, p.y, p.z) for p in landmarks], dtype=np.float64)
            px = np.stack([raw[:, 0] * cw + ox, raw[:, 1] * ch + oy], axis=1)        # full-frame pixels
            rel = None
            if i < len(result.hand_world_landmarks) and len(result.hand_world_landmarks[i]) == N_JOINTS:
                world = np.array([(p.x, p.y, p.z) for p in result.hand_world_landmarks[i]], dtype=np.float64)
                rel = _world_depth_in_widths(px, world, width)
            if rel is None:
                rel = ((raw[:, 2] - raw[0, 2]) * cw / width).astype(np.float32)
            side, score = 'unknown', 0.0
            if i < len(result.handedness) and result.handedness[i]:
                category = result.handedness[i][0]
                label = (category.category_name or '').lower()
                side = label if label in ('left', 'right') else 'unknown'
                score = float(category.score or 0.0)
            image = np.stack([px[:, 0] / width, px[:, 1] / height], axis=1).astype(np.float32)
            hands.append(HandDetection(image, rel, side, score))
        return hands

    def close(self) -> None:
        if self._landmarker is not None:
            self._landmarker.close()
            self._landmarker = None


#: The names `create_model` knows, and what each builds.
def _litert(path):
    from .litert_hands import LiteRtHands
    return LiteRtHands(path)


MODELS = {
    #: The baseline: MediaPipe's Hand Landmarker through its own Tasks API. CPU only on Windows.
    'mediapipe': lambda path: MediaPipeHands(path),
    #: The same landmark network run directly on LiteRT, on the GPU, top-down from depth boxes.
    'litert': _litert,
}


def create_model(model: 'str | LandmarkModel' = 'mediapipe', model_path: str | os.PathLike | None = None) -> LandmarkModel:
    """
    The landmark model a name stands for. Unknown names are an error, never a silent default.
    Anything that already has `warm` and `detect` is taken as it is: the synthetic source and the
    tests bring their own.
    """
    if not isinstance(model, str):
        if callable(getattr(model, 'detect', None)) and callable(getattr(model, 'warm', None)):
            return model
        raise TypeError('a landmark model must have warm() and detect()')
    if model not in MODELS:
        raise ValueError(f'unknown landmark model {model!r}: known are {sorted(MODELS)}')
    return MODELS[model](model_path)
