"""
Where frames come from. Three sources, one interface (base.Source):

    orbbec      the Gemini 335, through pyorbbecsdk2. The only source that opens a camera.
    synthetic   a scripted hand rendered into a synthetic depth image: the whole pipeline, no hardware.
    replay      recorded HandFrame lines, at the timing they were recorded with.

`open_source('orbbec' | 'synthetic' | 'replay:<file>')` picks one. The Orbbec module is imported
only when it is asked for, so the synthetic source and the tests never load the SDK.
"""
from __future__ import annotations

from .base import Source, SourceDevice, SourceError, StreamInfo


def open_source(spec: str, **kwargs) -> Source:
    """Build (not open) the source a `--source` argument names."""
    if spec == "synthetic":
        from .synthetic import SyntheticSource
        return SyntheticSource(**kwargs)
    if spec.startswith("replay:"):
        from .replay import ReplaySource
        return ReplaySource(spec[len("replay:"):], **kwargs)
    if spec == "orbbec":
        from .orbbec import OrbbecSource
        return OrbbecSource(**kwargs)
    raise SourceError(f"unknown source {spec!r}: use orbbec, synthetic or replay:<file>")


__all__ = ["Source", "SourceDevice", "SourceError", "StreamInfo", "open_source"]
