"""
The same hand-landmark network MediaPipe ships, run directly, on the GPU (docs/13-GESTURE.md).

Why this exists. Measured on this machine on 2026-11-29 (i5-13600K, RTX 5070, mediapipe 1.2.3):
MediaPipe's Python Tasks API cannot use the GPU on Windows, and with two hands wanted it took 14 to
39 ms a frame at the median (two runs, the machine busy with other work both times). The allowance
for inference is 10 ms. The network inside it is not the slow part: `hand_landmarks_detector.tflite`,
taken from the very `hand_landmarker.task` the app already holds, runs in about a millisecond on
the RTX 5070 through LiteRT's WebGPU accelerator (Direct3D 12), and in about 6 ms on the CPU with
four threads. Through Perception.process this model measured 1.8 ms a frame for one hand and 3.7 ms
for two (medians; 2.5 and 4.7 ms at the 95th percentile).

So this model is top-down, and depth is its detector. segment.py says where a hand-sized blob is;
that box is looked at in four rotations and the landmark network's own presence score picks the one
that is a hand; from then on the hand is followed the way MediaPipe follows it, each frame's crop
drawn from the last frame's landmarks. MediaPipe's palm detector is never run.

Licences: the network is MediaPipe's (Apache-2.0); the runtime is `ai-edge-litert` (Apache-2.0).

The GPU path needs Microsoft's shader compiler, `dxcompiler.dll` with `dxil.dll`, which the LiteRT
wheel does not carry. It is looked for in SKYNET_GESTURE_DXC, then in the gesture home's `dxc`
folder (where `tools/gesture-install.mjs` puts the pinned release from the DirectXShaderCompiler
project), then beside the model, then in the Windows SDK's redistributable folder. When it is not
found, or the GPU refuses, the model runs on the CPU, `runtime` says 'cpu' and `gpu_note` says why.
Nothing is hidden.

How LiteRT finds them (measured 2026-11-29, ai-edge-litert 2.4.1): its WebGPU accelerator asks
Windows for `dxcompiler.dll` by bare name and fails with error 87 unless the module is ALREADY in
the process. A folder on PATH does not satisfy it and neither does `os.add_dll_directory`. Loading
both DLLs by full path first does, which is what `_load` does.

FIRST RUN ON THE GEMINI 335, 2026-11-29 (60 s, no calibration, so depth's default volume). Looking
was the whole cost: every blob nobody held was tried in every rotation on every frame, the model's
share was 70 ms a frame at the median, and two frames in three were dropped. A hand it is tracking
costs one pass; a mug, a keyboard or a sleeve in the volume cost eight to sixteen, every frame, for
ever. Hence the two limits below: a frame may spend only ACQUIRE_BUDGET_PASSES looking, and a look
that finds nothing is not repeated at once (ACQUIRE_BACKOFF_FRAMES). Whether what it then reports
on that desk are hands has NOT been checked: no picture is kept to check it against.

No image is written or sent by anything in this file.
"""
from __future__ import annotations

import os
import platform
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from ..home import dxc_dir
from ..types import N_JOINTS
from .landmarks import MAX_HANDS, HandDetection, ModelMissing, default_model_path
from .segment import Rect

#: The network's input is this many pixels square, RGB, 0..1.
INPUT_SIZE = 224
#: The file inside `hand_landmarker.task` that is the landmark network.
LANDMARK_MEMBER = 'hand_landmarks_detector.tflite'
#: A crop is a hand when the network's presence score is at least this (MediaPipe's default).
MIN_PRESENCE = 0.5
#: The crop round a tracked hand: its landmarks' box in the hand's own frame, made square, grown by
#: this, and moved this share of its height toward the fingers. MediaPipe's own two numbers.
TRACK_SCALE = 2.0
TRACK_SHIFT_Y = -0.1
#: Acquisition: the rotations a depth box is tried in, degrees, and how much the box is grown
#: (once as if it held the whole hand, once as if it held only the palm).
ACQUIRE_ROTATIONS_DEG = (0.0, 90.0, 180.0, 270.0)
ACQUIRE_SCALES = (1.25, 2.0)
#: After a hand is first found its crop is redrawn from its own landmarks and run again, this often.
ACQUIRE_REFINE_PASSES = 2
#: Network runs ONE frame may spend looking for hands nobody is tracking (*start*). A blob tried in
#: four rotations at two sizes is eight; with about a millisecond a run, eight keeps a frame of
#: looking inside the 10 ms allowance.
ACQUIRE_BUDGET_PASSES = 8
#: After a look that found nothing, frames to wait before looking again: 1, then 2, 4, 8, and 15 from
#: then on (a quarter of a second at 60 fps). A change in how many blobs depth sees starts over at
#: once, so a hand entering the volume is looked at on the frame it appears (*start*).
ACQUIRE_BACKOFF_FRAMES = (1, 2, 4, 8, 15)
#: Two tracks whose landmark boxes overlap by more than this share are one hand.
DUPLICATE_IOU = 0.5
#: CPU threads when the GPU is not to be had. Four was the fastest measured here.
CPU_THREADS = 4
#: What `gpu_note` says when the shader compiler is not on the machine. The daemon prints it as it is.
GPU_NOTE_NO_DXC = 'GPU path unavailable: dxcompiler.dll not found (see README)'
#: Landmarks MediaPipe draws the tracking crop from: the wrist, the thumb's base and the finger bases.
_RECT_IDS = np.array([0, 1, 2, 3, 5, 6, 9, 10, 13, 14, 17, 18], dtype=np.intp)

_DXC_SDK_DIRS = (
    r'C:\Program Files (x86)\Windows Kits\10\Redist\D3D\x64',
)


@dataclass
class _Roi:
    """A square in the image, turned: centre, side, and the rotation that stands the hand upright."""

    cx: float
    cy: float
    side: float
    rotation: float          # radians

    def matrix(self) -> np.ndarray:
        """The 2 x 3 affine that takes a network-input pixel to an image pixel."""
        a = self.side / INPUT_SIZE
        c, s = np.cos(self.rotation) * a, np.sin(self.rotation) * a
        half = INPUT_SIZE / 2
        return np.array([[c, -s, self.cx - c * half + s * half],
                         [s, c, self.cy - s * half - c * half]], dtype=np.float64)


@dataclass
class _Track:
    px: np.ndarray           # (21, 2) image pixels
    rel: np.ndarray          # (21,) relative depth in image pixels
    side: str
    score: float


def _roi_from_landmarks(px: np.ndarray) -> _Roi:
    """MediaPipe's tracking rectangle: where to look for this hand in the next frame."""
    wrist = px[0]
    toward = (0.5 * (px[5] + px[13]) + px[9]) * 0.5
    rotation = np.pi / 2 - np.arctan2(-(toward[1] - wrist[1]), toward[0] - wrist[0])
    rotation = rotation - 2 * np.pi * np.floor((rotation + np.pi) / (2 * np.pi))
    pts = px[_RECT_IDS]
    lo, hi = pts.min(axis=0), pts.max(axis=0)
    centre = (lo + hi) * 0.5
    c, s = np.cos(rotation), np.sin(rotation)
    d = pts - centre
    rx = d[:, 0] * c + d[:, 1] * s
    ry = -d[:, 0] * s + d[:, 1] * c
    mid = np.array([(rx.min() + rx.max()) * 0.5, (ry.min() + ry.max()) * 0.5])
    width, height = rx.max() - rx.min(), ry.max() - ry.min()
    cx = centre[0] + mid[0] * c - mid[1] * s
    cy = centre[1] + mid[0] * s + mid[1] * c
    cx += -height * TRACK_SHIFT_Y * s
    cy += height * TRACK_SHIFT_Y * c
    return _Roi(float(cx), float(cy), float(max(width, height) * TRACK_SCALE), float(rotation))


def _box(px: np.ndarray) -> tuple[float, float, float, float]:
    lo, hi = px.min(axis=0), px.max(axis=0)
    return float(lo[0]), float(lo[1]), float(hi[0]), float(hi[1])


def _iou(a, b) -> float:
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    inter = w * h
    return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def find_dxc() -> Path | None:
    """The folder that holds dxcompiler.dll and dxil.dll, or None."""
    candidates = []
    if os.environ.get('SKYNET_GESTURE_DXC'):
        candidates.append(Path(os.environ['SKYNET_GESTURE_DXC']))
    candidates.append(dxc_dir())
    candidates.append(default_model_path().parent)
    candidates.extend(Path(p) for p in _DXC_SDK_DIRS)
    for folder in candidates:
        if (folder / 'dxcompiler.dll').is_file() and (folder / 'dxil.dll').is_file():
            return folder
    return None


class LiteRtHands:
    """MediaPipe's landmark network on LiteRT, top-down from depth boxes, behind `LandmarkModel`."""

    name = 'mediapipe-landmarks-litert'
    #: The pipeline hands this model each depth blob's rectangle, not one crop for all of them.
    wants_boxes = True

    def __init__(self, model_path: str | os.PathLike | None = None, max_hands: int = MAX_HANDS,
                 prefer_gpu: bool = True) -> None:
        self.model_path = Path(model_path) if model_path else default_model_path()
        self.max_hands = max_hands
        self.prefer_gpu = prefer_gpu
        self.runtime = 'cpu'
        self.gpu_note = ''              # why the GPU was not used, when it was not
        self.dxc_folder = ''            # where the shader compiler was loaded from, when it was
        self._bench_input = None
        self._model = None
        self._inputs = None
        self._outputs = None
        self._order: dict[str, int] = {}
        self._tracks: list[_Track] = []
        self.passes = 0                 # network runs in the last `detect`
        self.looked = 0                 # of those, the runs spent looking for a hand nobody held
        self._frame = 0                 # frames seen, for the back-off
        self._next_look = 0             # the frame from which looking is allowed again
        self._backoff = 0               # where in ACQUIRE_BACKOFF_FRAMES the next wait comes from
        self._blobs_seen = -1           # how many blobs the last frame had
        self._turn = 0                  # which unheld blob, and which of its views, goes first

    # ── loading ────────────────────────────────────────────────────────────────────────────────
    def _network(self) -> bytes:
        if not self.model_path.is_file():
            raise ModelMissing(
                f'The hand landmark model is not at {self.model_path}. It is the file the vision window '
                f'downloads (hand_landmarker.task); put it there or pass its path.'
            )
        if self.model_path.suffix == '.tflite':
            return self.model_path.read_bytes()
        with zipfile.ZipFile(self.model_path) as bundle:
            return bundle.read(LANDMARK_MEMBER)

    def _load(self) -> None:
        from ai_edge_litert.compiled_model import CompiledModel
        from ai_edge_litert.hardware_accelerator import HardwareAccelerator

        data = self._network()
        model = None
        if self.prefer_gpu and platform.system() == 'Windows':
            folder = find_dxc()
            if folder is None:
                self.gpu_note = GPU_NOTE_NO_DXC
            else:
                self.dxc_folder = str(folder)
                import ctypes
                try:
                    os.add_dll_directory(str(folder))
                    ctypes.WinDLL(str(folder / 'dxil.dll'))
                    ctypes.WinDLL(str(folder / 'dxcompiler.dll'))
                except OSError as error:
                    self.gpu_note = f'the shader compiler in {folder} would not load: {error}'
        if self.prefer_gpu and not self.gpu_note:
            try:
                model = CompiledModel.from_buffer(data, hardware_accel=HardwareAccelerator.GPU)
                if not model.is_non_cpu_fully_accelerated():
                    self.gpu_note = 'the GPU did not take the whole network'
                    model.close()
                    model = None
                else:
                    self.runtime = 'gpu'
            except Exception as error:                       # the accelerator raises plain RuntimeError
                self.gpu_note = f'the GPU accelerator refused: {str(error)[:200]}'
                model = None
        if model is None:
            from ai_edge_litert.cpu_options import CpuOptions
            from ai_edge_litert.options import Options
            self.runtime = 'cpu'
            try:
                options = Options(hardware_accelerators=HardwareAccelerator.CPU, cpu_options=CpuOptions(num_threads=CPU_THREADS))
                model = CompiledModel.from_buffer(data, options=options)
            except Exception:
                model = CompiledModel.from_buffer(data, hardware_accel=HardwareAccelerator.CPU)
        self._model = model
        self._inputs = model.create_input_buffers(0)
        self._outputs = model.create_output_buffers(0)
        self._identify_outputs()

    def _identify_outputs(self) -> None:
        """Which output is which. Two hold 63 numbers and two hold one; a known input tells them apart."""
        sizes = []
        for buffer in self._outputs:
            details = buffer.get_tensor_details()
            shape = details.get('shape', details.get('dimensions', ()))
            sizes.append(int(np.prod(shape)) if len(shape) else 1)
        self._sizes = sizes
        big = [i for i, n in enumerate(sizes) if n == 63]
        small = [i for i, n in enumerate(sizes) if n == 1]
        if len(big) != 2 or len(small) != 2:
            raise RuntimeError(f'this is not the hand landmark network: its outputs hold {sizes} numbers')
        self._inputs[0].write(np.full((1, INPUT_SIZE, INPUT_SIZE, 3), 0.5, dtype=np.float32))
        self._model.run_by_index(0, self._inputs, self._outputs)
        spread = {i: float(np.abs(np.asarray(self._outputs[i].read(63, np.float32))).max()) for i in big}
        landmarks = max(big, key=lambda i: spread[i])        # pixels of a 224 crop; the other is metres
        world = [i for i in big if i != landmarks][0]
        # MediaPipe's graph reads them in this order: landmarks, presence, handedness, world.
        self._order = {'landmarks': landmarks, 'presence': small[0], 'handedness': small[1], 'world': world}

    def warm(self) -> dict:
        if self._model is None:
            self._load()
        frame = np.random.default_rng(0).random((1, INPUT_SIZE, INPUT_SIZE, 3), dtype=np.float32)
        for _ in range(5):
            self._infer(frame)
        start = time.perf_counter()
        self._infer(frame)
        warm_ms = (time.perf_counter() - start) * 1e3
        return {'name': f'{self.name} (ai-edge-litert, {platform.system()})', 'runtime': self.runtime,
                'warm_ms': round(warm_ms, 3)}

    def time_once(self) -> float:
        """Milliseconds for ONE run of the network on a fixed synthetic input. Touches no track."""
        if self._model is None:
            self._load()
        if self._bench_input is None:
            self._bench_input = np.random.default_rng(0).random((1, INPUT_SIZE, INPUT_SIZE, 3), dtype=np.float32)
        start = time.perf_counter()
        self._infer(self._bench_input)
        return (time.perf_counter() - start) * 1e3

    # ── one run of the network ─────────────────────────────────────────────────────────────────
    def _infer(self, tensor: np.ndarray):
        self._inputs[0].write(tensor)
        self._model.run_by_index(0, self._inputs, self._outputs)
        o = self._order
        landmarks = np.asarray(self._outputs[o['landmarks']].read(63, np.float32), dtype=np.float64).reshape(N_JOINTS, 3)
        world = np.asarray(self._outputs[o['world']].read(63, np.float32), dtype=np.float64).reshape(N_JOINTS, 3)
        presence = float(np.asarray(self._outputs[o['presence']].read(1, np.float32))[0])
        handedness = float(np.asarray(self._outputs[o['handedness']].read(1, np.float32))[0])
        return landmarks, world, presence, handedness

    def _look(self, color: np.ndarray, roi: _Roi) -> _Track | None:
        """Run the network on one turned square of the image. None when it does not hold a hand."""
        matrix = roi.matrix()
        crop = cv2.warpAffine(color, matrix, (INPUT_SIZE, INPUT_SIZE),
                              flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_CONSTANT)
        tensor = (crop.astype(np.float32) * (1.0 / 255.0))[None]
        landmarks, world, presence, handedness = self._infer(tensor)
        self.passes += 1
        if not np.isfinite(landmarks).all() or presence < MIN_PRESENCE:
            return None
        px = landmarks[:, :2] @ matrix[:, :2].T + matrix[:, 2]
        # Depth from the WORLD output, as MediaPipeHands and hand-geometry.ts take it: metres for the
        # model's idea of a hand, turned into image pixels by how big this hand is in the image. The
        # ratio of spreads does not care that the world output is in the crop's turned frame.
        world_spread = float(np.sqrt(((world[:, :2] - world[:, :2].mean(axis=0)) ** 2).sum()))
        image_spread = float(np.sqrt(((px - px.mean(axis=0)) ** 2).sum()))
        if np.isfinite(world).all() and world_spread > 1e-6:
            rel = (world[:, 2] - world[0, 2]) * (image_spread / world_spread)
        else:
            rel = (landmarks[:, 2] - landmarks[0, 2]) * (roi.side / INPUT_SIZE)
        # The handedness output is the score for the subject's RIGHT hand in an unmirrored image
        # (checked against MediaPipe's own answer on the same photograph).
        side = 'right' if handedness >= 0.5 else 'left'
        return _Track(px, rel, side, presence)

    def _acquire(self, color: np.ndarray, box: Rect, budget: int | None = None, turn: int = 0) -> _Track | None:
        """
        Find a hand in a depth box nobody is tracking: four rotations, the best presence wins.
        At most `budget` runs are spent looking (all the views when None); `turn` picks which views
        go first, so a box with more views than one frame's budget has them all tried over frames.
        """
        cx, cy = (box.x0 + box.x1) * 0.5, (box.y0 + box.y1) * 0.5
        long_side, short_side = max(box.width, box.height), min(box.width, box.height)
        # A blob may be the whole hand or, when the fingers are depth holes, only the palm.
        squares = [(cx, cy, long_side * scale) for scale in ACQUIRE_SCALES]
        if long_side > 1.5 * short_side:
            # A hand with its forearm: look at each end of the box too, where the hand alone would be.
            side = short_side * 1.6
            reach = (long_side - short_side) * 0.5
            dx, dy = (reach, 0.0) if box.width >= box.height else (0.0, reach)
            squares += [(cx - dx, cy - dy, side), (cx + dx, cy + dy, side)]
        best = None
        views = [(sx, sy, side, degrees) for sx, sy, side in squares for degrees in ACQUIRE_ROTATIONS_DEG]
        count = len(views) if budget is None else max(0, min(len(views), budget))
        first = (turn * count) % len(views) if count else 0
        for k in range(count):
            sx, sy, side, degrees = views[(first + k) % len(views)]
            found = self._look(color, _Roi(sx, sy, side, np.radians(degrees)))
            self.looked += 1
            if found is not None and (best is None or found.score > best.score):
                best = found
        for _ in range(ACQUIRE_REFINE_PASSES):
            if best is None:
                break
            best = self._look(color, _roi_from_landmarks(best.px))
        return best

    # ── the interface ──────────────────────────────────────────────────────────────────────────
    def detect(self, color_rgb: np.ndarray, t_ns: int, roi: Rect | None = None,
               boxes: list[Rect] | None = None) -> list[HandDetection]:
        """
        `boxes` are the depth blobs' rectangles (segment.py): where a hand may be. Without them the
        only place looked at is `roi`, or the whole frame, which finds a hand only when it fills it.
        """
        if self._model is None:
            self.warm()
        self.passes = 0
        self.looked = 0
        self._frame += 1
        height, width = color_rgb.shape[:2]
        color = np.ascontiguousarray(color_rgb)
        tracks: list[_Track] = []
        for track in self._tracks:
            followed = self._look(color, _roi_from_landmarks(track.px))
            if followed is not None:
                tracks.append(followed)
        if boxes is None:
            boxes = [roi if roi is not None else Rect(0, 0, width, height)]

        def held(box: Rect) -> bool:
            for track in tracks:
                centre = track.px[[0, 5, 9, 13, 17]].mean(axis=0)
                if box.x0 <= centre[0] < box.x1 and box.y0 <= centre[1] < box.y1:
                    return True
            return False

        if len(boxes) != self._blobs_seen:
            # Something came into the volume or left it: look now, and forget how long we had waited.
            self._blobs_seen = len(boxes)
            self._backoff = 0
            self._next_look = self._frame
        unheld = [box for box in boxes if not held(box)]
        if unheld and len(tracks) < self.max_hands and self._frame >= self._next_look:
            budget = ACQUIRE_BUDGET_PASSES
            found_any = False
            for k in range(len(unheld)):
                if budget <= 0 or len(tracks) >= self.max_hands:
                    break
                box = unheld[(self._turn + k) % len(unheld)]
                before = self.looked
                found = self._acquire(color, box, budget, self._turn // max(1, len(unheld)))
                budget -= self.looked - before
                if found is not None and not held(box):
                    tracks.append(found)
                    found_any = True
            self._turn += 1
            if found_any:
                self._backoff = 0
                self._next_look = self._frame + 1
            else:
                self._next_look = self._frame + ACQUIRE_BACKOFF_FRAMES[self._backoff]
                self._backoff = min(self._backoff + 1, len(ACQUIRE_BACKOFF_FRAMES) - 1)
        tracks.sort(key=lambda t: -t.score)
        kept: list[_Track] = []
        for track in tracks:
            if all(_iou(_box(track.px), _box(other.px)) <= DUPLICATE_IOU for other in kept):
                kept.append(track)
        self._tracks = kept[:self.max_hands]
        return [HandDetection(
            image=np.stack([t.px[:, 0] / width, t.px[:, 1] / height], axis=1).astype(np.float32),
            rel_depth=(t.rel / width).astype(np.float32),
            side=t.side,
            score=float(t.score),
        ) for t in self._tracks]

    def close(self) -> None:
        if self._model is not None:
            self._model.close()
            self._model = None
        self._tracks = []
