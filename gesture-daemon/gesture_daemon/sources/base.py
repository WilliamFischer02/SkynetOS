"""
The Source interface: something that yields `Capture`s, and says what device they came from.

A source stamps `t_capture_ns` itself, on the daemon clock, at the moment the frame ARRIVES in this
process. It does not trust a device timestamp (clock.py says why).

A source that has no pixels to give (replay) yields recorded HandFrames instead: `yields_frames`
is True and the pipeline calls `read_frame()`, skipping perception entirely.

Counting: `delivered` holds how many frames of each stream the source has handed over since it
opened. The pipeline turns those counts into `fps_color` and `fps_depth`, measured, once a second.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Iterator

from ..types import Capture


class SourceError(RuntimeError):
    """The source could not be opened or has stopped. The message is fit to show a person."""


@dataclass(frozen=True)
class SourceDevice:
    """What is on the other end. `usb` is 'usb3' | 'usb2' | 'unknown' (hand-frame.ts DeviceInfo)."""

    name: str
    serial: str
    firmware: str
    usb: str
    #: The connection exactly as the SDK named it ("USB3.2"), for the systems check to print.
    connection: str = ""
    vid: int = 0
    pid: int = 0


@dataclass(frozen=True)
class StreamInfo:
    """One stream as it is ACTUALLY open: read from the device, not assumed."""

    kind: str               # 'color' | 'depth' | 'ir' | 'accel' | 'gyro'
    width: int = 0
    height: int = 0
    fps: float = 0.0        # nominal: what was asked for
    format: str = ""
    note: str = ""          # e.g. "hardware-aligned to colour"

    def describe(self) -> str:
        size = f" {self.width}x{self.height}" if self.width else ""
        note = f" ({self.note})" if self.note else ""
        return f"{self.kind}{size} @ {self.fps:g} {self.format}{note}".rstrip()


@dataclass
class Delivered:
    """Frames handed over since open, per stream. Monotonic counters."""

    color: int = 0
    depth: int = 0
    ir: int = 0
    imu: int = 0


class Source(ABC):
    """Yields Captures. One thread reads it; `close` may be called from another."""

    #: 'orbbec' | 'synthetic' | 'replay': `DaemonHello.source`.
    kind: str = "synthetic"
    #: True when the source yields recorded HandFrames, not Captures.
    yields_frames: bool = False

    def __init__(self) -> None:
        self.delivered = Delivered()

    @abstractmethod
    def open(self) -> None:
        """Start the streams. Raises SourceError with a sentence a person can act on."""

    @abstractmethod
    def read(self, timeout_s: float = 1.0) -> Capture | None:
        """The next Capture, or None when nothing arrived in time. Raises SourceError when it has ended."""

    @abstractmethod
    def close(self) -> None:
        """Stop the streams and let go of the device. Safe to call twice."""

    @abstractmethod
    def device(self) -> SourceDevice | None:
        """The device, or None when there is none (hello.device is then null)."""

    @abstractmethod
    def streams(self) -> list[StreamInfo]:
        """The streams that are open, as the device confirmed them."""

    @abstractmethod
    def nominal_fps(self) -> float:
        """The frame rate that was asked for: what 'within 5 %' is measured against."""

    def device_name(self) -> str:
        """`HandFrame.device`."""
        dev = self.device()
        return dev.name if dev is not None else self.kind

    def gravity(self) -> tuple[float, float, float] | None:
        """Gravity as a unit vector in the camera frame, or None when no IMU is answering."""
        return None

    def gravity_samples(self) -> int:
        """How many IMU samples the current gravity estimate rests on."""
        return 0

    def notes(self) -> list[str]:
        """Things found while opening that a person should see (alignment mode, exposure, firmware)."""
        return []

    def read_frame(self, timeout_s: float = 1.0) -> dict | None:
        """Only for `yields_frames` sources: the next recorded HandFrame as a wire dict."""
        raise NotImplementedError

    def __iter__(self) -> Iterator[Capture]:
        while True:
            cap = self.read(1.0)
            if cap is not None:
                yield cap


__all__ = ["Source", "SourceDevice", "SourceError", "StreamInfo", "Delivered", "field"]
