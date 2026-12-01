"""
The replay source: recorded HandFrames in, the same frames out, at the timing they were recorded with.

A recording is JSON lines, one message a line, numbers only (docs/13 § Where data lives:
`userData/gesture/sessions/*.jsonl`). Lines that are frames are replayed; `hello`, `status` and
anything else are skipped, and a line that is not a valid HandFrame v1 is counted and skipped
rather than trusted. There are no pixels in a recording, so this source yields frames, not
Captures: the pipeline skips perception and re-stamps each frame on the daemon's clock, keeping
the recorded spacing between captures.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from ..frames import HandFrame, WireError
from ..types import Capture
from .base import Source, SourceDevice, SourceError, StreamInfo


class ReplaySource(Source):
    kind = "replay"
    yields_frames = True

    def __init__(self, path: str, realtime: bool = True, loop: bool = False) -> None:
        super().__init__()
        self.path = Path(path)
        self.realtime = realtime
        self.loop = loop
        self.skipped = 0
        self._frames: list[HandFrame] = []
        self._i = 0
        self._t0: float | None = None
        self._base_ns = 0
        self._open = False

    def open(self) -> None:
        if not self.path.is_file():
            raise SourceError(f"replay file not found: {self.path}")
        frames: list[HandFrame] = []
        with self.path.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    self.skipped += 1
                    continue
                if not isinstance(obj, dict) or obj.get("type") != "frame":
                    continue
                try:
                    frames.append(HandFrame.from_wire(obj))
                except WireError:
                    self.skipped += 1
        if not frames:
            raise SourceError(f"no HandFrame lines in {self.path}")
        self._frames = frames
        self._i = 0
        self._t0 = None
        self._open = True

    def close(self) -> None:
        self._open = False

    def device(self) -> SourceDevice | None:
        return None

    def device_name(self) -> str:
        return self._frames[0].device if self._frames else "replay"

    def streams(self) -> list[StreamInfo]:
        return [StreamInfo("color", 0, 0, self.nominal_fps(), "recorded HandFrames", f"{len(self._frames)} frames")]

    def nominal_fps(self) -> float:
        if len(self._frames) < 2:
            return 0.0
        span = self._frames[-1].t_capture_ns - self._frames[0].t_capture_ns
        return (len(self._frames) - 1) * 1e9 / span if span > 0 else 0.0

    def notes(self) -> list[str]:
        note = f"replaying {len(self._frames)} frames from {self.path.name}"
        return [note + (f"; {self.skipped} unreadable lines skipped" if self.skipped else "")]

    def read(self, timeout_s: float = 1.0) -> Capture | None:
        raise SourceError("the replay source yields frames, not captures")

    def read_frame(self, timeout_s: float = 1.0) -> HandFrame | None:
        if not self._open:
            raise SourceError("the replay source is closed")
        if self._i >= len(self._frames):
            if not self.loop:
                raise SourceError("the recording has ended")
            self._i = 0
            self._t0 = None
        frame = self._frames[self._i]
        if self.realtime:
            now = time.perf_counter()
            if self._t0 is None:
                self._t0 = now
                self._base_ns = frame.t_capture_ns
            due = self._t0 + (frame.t_capture_ns - self._base_ns) / 1e9
            wait = due - now
            if wait > timeout_s:
                time.sleep(timeout_s)
                return None
            if wait > 0:
                time.sleep(wait)
        self._i += 1
        self.delivered.color += 1
        return frame
