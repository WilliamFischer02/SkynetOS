"""
The lift-input recorder: what lift.py was GIVEN, as numbers, so a lifting change can be replayed.

A HandFrame recording (tools/gesture-live.py --record) holds the lift's OUTPUT. When the output is
wrong, as it was on 2026-11-30, such a recording can say so and cannot say why: the question "would
this joint have been measured with a 40 mm gate" needs the depth the lift looked at. This file
records exactly that and nothing more, and `tools/relift.py` re-runs lift.py on it with no camera
and no person.

OFF unless asked for: `python -m gesture_daemon run --record-lift`.

WHAT IS WRITTEN, per frame and per hand the landmark model reported:

    image    21 landmark positions in the colour image, normalised 0..1 (the model's answer)
    rel      the model's 21 relative depths, and its score and its left/right label
    win      the 25 depth readings, in millimetres, of the 5 x 5 pixel window the lift sampled at
             each of those 21 landmarks (0 = no reading). 21 x 25 = 525 distances.
    palm     what the lift made of the five palm windows: the pooled median, how many samples
             survived, whether an anchor existed
    out      what the lift answered, for checking a replay against: each joint's depth, whether it
             was measured, and why not

and per frame the camera intrinsics (once, and again if they change) and the depth segmenter's
summary figures (is something hand-sized there, how many blobs, each blob's distance and area).

WHAT IS NOT, AND CANNOT BE:

  NO IMAGE IS IN THE FILE AND NONE CAN BE RECONSTRUCTED FROM IT. There is no colour and no infrared
  in it at all. Of the depth image's 307,200 pixels a frame, 525 a hand are kept: 21 patches five
  pixels across, placed on the hand's own landmarks and moving with them. What the file does hold
  is how far from the lens the 21 points of a hand were, and, where a window missed the hand, how
  far away whatever lay behind that point was. That is depth at 21 points. It is not a picture of
  a hand, a face or a room, and no sequence of them is.

The recorder is BUILT so that it cannot be otherwise (tests/test_liftrec.py):

  - it is never handed a Capture. `frame()` takes numbers and `LiftSample`s, and a LiftSample has
    one legal shape for every array: (21, 2), (21,), (21, 25). A 480 x 640 depth frame or a colour
    frame put in any field is a `RecorderError`, not a line in the file;
  - no line is longer than MAX_LINE_BYTES, which four hands fit in and a picture does not;
  - it writes in ONE place, %APPDATA%/SkynetOS/gesture/sessions/, takes no path from the command
    line, and refuses to write anywhere inside this repository;
  - it stops by itself at MAX_FILE_BYTES.

`read_recording` is the other direction, for relift and the tests. It reads; it writes nothing.
"""
from __future__ import annotations

import json
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

import numpy as np

from . import __version__
from .types import N_JOINTS, Intrinsics

FORMAT = "skynet-lift-input"
VERSION = 1
#: A lift-input recording ends in this, so it is never taken for a HandFrame recording (`*.jsonl`
#: of `type: frame` lines) by the replay tools, or the other way round.
SUFFIX = ".lift.jsonl"
#: Samples in one depth window: lift.py's DEPTH_WINDOW_PX squared. Checked against lift.py by a test.
WINDOW_SAMPLES = 25
#: More hands than this in a frame are not written (the wire allows four).
MAX_HANDS = 4
#: One hand is about 3.4 kB as text. No line is longer than this; a 640 x 480 picture as JSON
#: numbers would be over a megabyte.
MAX_LINE_BYTES = 24 * 1024
#: The recorder stops by itself here: about 80 minutes of one hand at 60 frames a second.
MAX_FILE_BYTES = 1024 * 1024 * 1024
#: Frames between flushes: a second at 60 fps. A crash loses at most this much.
FLUSH_EVERY = 60

SIDES = ("left", "right", "unknown")

NOT_AN_IMAGE = (
    "NO IMAGE IS IN THIS FILE AND NONE CAN BE RECONSTRUCTED FROM IT. It holds no colour and no infrared. "
    "Per frame and per hand it holds 21 landmark positions and, at each, the 25 depth readings in millimetres "
    "of the 5 x 5 pixel window the lift sampled there: 525 distances at 21 points that move with the hand, "
    "out of 307,200 pixels in a depth frame. That is how far away 21 points of a hand were, and where a "
    "window missed the hand, how far away whatever was behind that point was. It is not a picture."
)


class RecorderError(ValueError):
    """Something that is not the lift's input was offered to the recorder, or it was pointed somewhere it may not write."""


def sessions_dir() -> Path:
    """
    %APPDATA%/SkynetOS/gesture/sessions: the ONE place a recording is written (docs/13 § Where data
    lives). There is no option that changes it. Refused when APPDATA is not set, and when the folder
    turns out to be inside this repository: the repository is public and a recording is William's hand.
    """
    appdata = (os.environ.get("APPDATA") or "").strip()
    if not appdata:
        raise RecorderError("APPDATA is not set: there is nowhere a lift-input recording may be written")
    folder = Path(appdata) / "SkynetOS" / "gesture" / "sessions"
    repo = Path(__file__).resolve().parents[2]
    try:
        resolved = folder.resolve()
    except OSError:
        resolved = folder
    if resolved == repo or repo in resolved.parents:
        raise RecorderError(f"{resolved} is inside the repository: a recording is never written there")
    return folder


# --------------------------------------------------------------------------- one hand


def _array(value: Any, shape: tuple[int, ...], what: str) -> np.ndarray:
    """A finite float array of EXACTLY `shape`. Anything else (a frame, most of all) is refused."""
    try:
        arr = np.asarray(value, dtype=np.float64)
    except (TypeError, ValueError) as e:
        raise RecorderError(f"{what}: not numbers") from e
    if arr.shape != shape:
        raise RecorderError(f"{what}: shape {arr.shape} is not {shape}; the recorder takes the lift's inputs, never a frame")
    if not np.isfinite(arr).all():
        raise RecorderError(f"{what}: not finite")
    return arr


def _f32(arr: np.ndarray) -> list:
    """Float32 values as JSON numbers that read back to the SAME float32: nine significant digits."""
    return [float(f"{float(x):.9g}") for x in arr.reshape(-1)]


@dataclass(frozen=True)
class LiftSample:
    """
    One hand's lift, as the numbers that went in and the numbers that came out. Every array has ONE
    legal shape, checked when the sample is turned into a record, so nothing image-shaped survives.
    """

    side: str
    score: float
    kept: bool                          # False: the lift was omitted from `hands` as not describable
    image: Any                          # (21, 2) normalised landmark positions
    rel_depth: Any | None               # (21,) the model's relative depth in image widths, or None
    windows_mm: Any | None              # (21, 25) the depth readings the lift sampled, or None without depth
    palm_mm: float | None               # the palm anchor's depth, None when there was no anchor
    palm_samples: int
    anchor_ok: bool
    z_mm: Any                           # (21,) each joint's depth as lifted
    measured: Any                       # (21,) bool
    why: Any                            # (21,) lift.WHY_*

    @classmethod
    def from_lift(cls, image: Any, rel_depth: Any | None, side: str, score: float, result: Any, kept: bool) -> "LiftSample":
        """From a landmark model's answer and the `lift.LiftResult` made of it. Reads no image: a LiftResult holds none."""
        return cls(
            side=side, score=float(score), kept=bool(kept), image=image, rel_depth=rel_depth,
            windows_mm=result.windows_mm,
            palm_mm=float(result.palm_depth_literal_m) * 1e3 if result.anchor_ok else None,
            palm_samples=int(result.palm_samples), anchor_ok=bool(result.anchor_ok),
            z_mm=np.asarray(result.joints, dtype=np.float64)[:, 2] * 1e3, measured=result.depth_valid, why=result.why,
        )

    def to_record(self) -> dict:
        if self.side not in SIDES:
            raise RecorderError(f"side: {self.side!r}")
        score = float(self.score)
        if not np.isfinite(score):
            raise RecorderError("score: not finite")
        image = _array(self.image, (N_JOINTS, 2), "image")
        rel = None if self.rel_depth is None else _array(self.rel_depth, (N_JOINTS,), "rel")
        win = None
        if self.windows_mm is not None:
            w = _array(self.windows_mm, (N_JOINTS, WINDOW_SAMPLES), "win")
            if (w < 0).any() or (w > 65535).any():
                raise RecorderError("win: not a depth reading in millimetres")
            win = np.rint(w).astype(np.int64).tolist()
        z = _array(self.z_mm, (N_JOINTS,), "out.z_mm")
        measured = np.asarray(self.measured)
        why = np.asarray(self.why)
        if measured.shape != (N_JOINTS,) or why.shape != (N_JOINTS,):
            raise RecorderError("out.measured / out.why: not 21 long")
        palm_mm = None if self.palm_mm is None else float(self.palm_mm)
        if palm_mm is not None and not np.isfinite(palm_mm):
            raise RecorderError("palm.mm: not finite")
        return {
            "side": self.side, "score": float(f"{score:.9g}"), "kept": bool(self.kept),
            "image": [_f32(row) for row in image], "rel": None if rel is None else _f32(rel), "win": win,
            "palm": {"mm": None if palm_mm is None else round(palm_mm, 2), "samples": int(self.palm_samples), "ok": bool(self.anchor_ok)},
            "out": {"z_mm": [round(float(v), 2) for v in z], "measured": [int(bool(b)) for b in measured],
                    "why": [int(v) for v in why]},
        }


def segmentation_stats(seg: Any) -> dict | None:
    """
    The depth segmenter's summary of a frame, as plain numbers: presence, and each blob's distance,
    nearest point, area and cell count. No rectangle and no mask: nothing here says where in the
    picture anything is.
    """
    if seg is None:
        return None
    blobs = []
    for b in list(getattr(seg, "blobs", []) or [])[:8]:
        blobs.append({"depth_m": round(float(b.depth_m), 4), "near_m": round(float(b.near_m), 4),
                      "area_m2": round(float(b.area_m2), 5), "cells": int(b.cells)})
    return {"presence": bool(seg.presence), "blobs": blobs,
            "in_volume_share": round(float(seg.in_volume_share), 4), "valid_share": round(float(seg.valid_share), 4)}


# --------------------------------------------------------------------------- the file


class LiftRecorder:
    """Writes one lift-input recording. `frame()` per processed frame, `close()` at the end."""

    def __init__(self, label: str = "lift") -> None:
        folder = sessions_dir()
        os.makedirs(folder, exist_ok=True)
        tag = "".join(c for c in str(label) if c.isalnum() or c in "-_")[:24] or "lift"
        self.path = folder / f"{time.strftime('%Y%m%d-%H%M%S')}-{tag}{SUFFIX}"
        self.frames = 0
        self.hands = 0
        self.bytes = 0
        self.full = False
        self._intrinsics: tuple | None = None
        self._lock = threading.Lock()
        # Text, one JSON object a line. 'x': a recording never overwrites another.
        self._fh = open(self.path, "x", encoding="utf-8", newline="\n")
        self._line({
            "type": "lift-input", "format": FORMAT, "v": VERSION, "daemon": __version__, "label": tag,
            "made_wall_ms": int(time.time() * 1000), "not_an_image": NOT_AN_IMAGE,
            "fields": {
                "image": "21 landmark positions, normalised 0..1 over the colour image, y down",
                "rel": "the model's 21 depths relative to the wrist, in image widths, + is farther; null when it has none",
                "win": "21 x 25 depth readings in millimetres: the 5 x 5 window at each landmark, row by row; 0 is no reading",
                "palm": "the lift's palm anchor: pooled median in mm, samples that survived, whether it exists",
                "out": "what the lift answered: each joint's depth in mm, measured or not (1/0), and why (lift.WHY_*)",
                "seg": "the depth segmenter's figures for the frame: presence, and each blob's distance, nearest point, area, cells",
            },
        })

    def _line(self, obj: dict) -> None:
        text = json.dumps(obj, separators=(",", ":"), allow_nan=False)
        if len(text) > MAX_LINE_BYTES:
            raise RecorderError(f"a {len(text)}-byte line is over the {MAX_LINE_BYTES}-byte cap: not the lift's input")
        self._fh.write(text)
        self._fh.write("\n")
        self.bytes += len(text) + 1

    def frame(self, seq: int, t_capture_ns: int, intrinsics: Intrinsics, width: int, height: int,
              seg: dict | None, samples: list[LiftSample]) -> bool:
        """
        One processed frame. Returns False when nothing was written (the recorder is closed or full).
        Takes numbers, a dict of numbers and LiftSamples. It has no parameter a frame could go in,
        and a LiftSample refuses one.
        """
        if not isinstance(intrinsics, Intrinsics):
            raise RecorderError("intrinsics: not an Intrinsics")
        if seg is not None and not isinstance(seg, dict):
            raise RecorderError("seg: not the segmenter's figures")
        if not isinstance(samples, (list, tuple)) or not all(isinstance(s, LiftSample) for s in samples):
            raise RecorderError("samples: not a list of LiftSample")
        records = [s.to_record() for s in samples[:MAX_HANDS]]          # every shape is checked BEFORE anything is written
        with self._lock:
            if self._fh is None or self.full:
                return False
            key = (float(intrinsics.fx), float(intrinsics.fy), float(intrinsics.cx), float(intrinsics.cy), int(width), int(height))
            if key != self._intrinsics:
                self._intrinsics = key
                self._line({"type": "intrinsics", "fx": key[0], "fy": key[1], "cx": key[2], "cy": key[3],
                            "width": key[4], "height": key[5]})
            self._line({"type": "lift", "seq": int(seq), "t_capture_ns": int(t_capture_ns), "seg": seg, "hands": records})
            self.frames += 1
            self.hands += len(records)
            if self.frames % FLUSH_EVERY == 0:
                self._fh.flush()
            if self.bytes >= MAX_FILE_BYTES:
                self.full = True
                self._fh.flush()
            return True

    def close(self) -> None:
        with self._lock:
            fh, self._fh = self._fh, None
        if fh is not None:
            fh.flush()
            fh.close()


# --------------------------------------------------------------------------- reading one back


def read_recording(path: str | os.PathLike) -> Iterator[tuple[str, Any]]:
    """
    A lift-input recording, line by line: ('header', dict), ('intrinsics', Intrinsics), and
    ('frame', dict) with each hand's arrays as numpy: `image` (21, 2) float32, `rel` (21,) float32 or
    None, `win` (21, 25) uint16 or None. A line that is not one of those is skipped; a file whose
    first line is not this format's header is refused.
    """
    with Path(path).open("r", encoding="utf-8") as fh:
        first = True
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                if first:
                    raise RecorderError(f"{path}: not a lift-input recording") from None
                continue                                  # a torn last line after a crash
            if first:
                first = False
                if not isinstance(obj, dict) or obj.get("format") != FORMAT or obj.get("v") != VERSION:
                    raise RecorderError(f"{path}: not a {FORMAT} v{VERSION} recording (a HandFrame recording holds the lift's "
                                        f"output, not its input, and cannot be re-lifted)")
                yield "header", obj
                continue
            kind = obj.get("type") if isinstance(obj, dict) else None
            if kind == "intrinsics":
                yield "intrinsics", Intrinsics(fx=float(obj["fx"]), fy=float(obj["fy"]), cx=float(obj["cx"]), cy=float(obj["cy"]),
                                               width=int(obj["width"]), height=int(obj["height"]))
            elif kind == "lift":
                for hand in obj.get("hands", []):
                    hand["image"] = np.asarray(hand["image"], dtype=np.float32).reshape(N_JOINTS, 2)
                    hand["rel"] = None if hand.get("rel") is None else np.asarray(hand["rel"], dtype=np.float32).reshape(N_JOINTS)
                    hand["win"] = None if hand.get("win") is None else np.asarray(hand["win"], dtype=np.uint16).reshape(N_JOINTS, WINDOW_SAMPLES)
                yield "frame", obj
