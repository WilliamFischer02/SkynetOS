"""
The daemon's one clock (docs/13 § The shape of it: "one process stamping both sensors").

Every `t_*_ns` on the wire is integer nanoseconds on this clock, counted from the moment the daemon
started, so the numbers stay far inside 2^53 for any run a person leaves going (hand-frame.ts).

`time.perf_counter_ns`, not `time.monotonic_ns`: on Windows under Python 3.12 `monotonic` ticks at
the system timer (about 15.6 ms), which is a whole camera frame. `perf_counter` is
QueryPerformanceCounter, monotonic and sub-microsecond.

Camera frames and watch datagrams are both stamped HERE, at arrival. Nothing downstream depends on
a device's own timestamp being sane: Windows withholds UVC frame metadata until a registry step
only an administrator can take, and a watch's clock is a different clock.
"""
from __future__ import annotations

import time

_T0_NS = time.perf_counter_ns()


def now_ns() -> int:
    """Nanoseconds since the daemon started. Monotonic."""
    return time.perf_counter_ns() - _T0_NS


def now_ms() -> float:
    """Milliseconds since the daemon started, as a float. For durations, not for the wire."""
    return (time.perf_counter_ns() - _T0_NS) / 1e6


def wall_ms() -> int:
    """Wall-clock milliseconds since the Unix epoch. Only `hello.t_wall_ms` uses it."""
    return time.time_ns() // 1_000_000


def ns_to_ms(ns: int) -> float:
    return ns / 1e6
