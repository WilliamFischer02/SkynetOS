"""
Putting the daemon together: a source, a perception, the watch, and the pipeline between them.

`build_runtime` is the one place that decides which perception runs:

    --perception auto (the default)
        synthetic source  ->  the oracle (oracle.py): a landmark model sees nothing in a silhouette
        replay source     ->  none: a recording already holds the hands
        orbbec source     ->  mediapipe. It is the baseline that has been seen to find hands; it runs
                              on the CPU and is over the 10 ms allowance. `litert` is the same
                              network on the GPU and far faster, but it has never seen a frame from
                              the camera, so it is chosen by name until it has earned the default.
    --perception mediapipe   MediaPipe's Hand Landmarker through its own Tasks API (CPU on Windows)
    --perception litert      the same landmark network on LiteRT: the GPU when the shader compiler is
                             there, else the CPU, and it says which
    --perception oracle      the oracle (synthetic source only)
    --perception null        no perception at all

The real ones are `gesture_daemon.perception.pipeline.Perception`, imported lazily. When that
package is not importable or will not construct, the daemon runs with NullPerception: no hands,
`hello.model` null, and the reason is kept for the systems check to print. It does not crash.

And the one place that decides whether the watch is listened for: only when a 16-byte pairing key
arrives in the environment (`SKYNET_GESTURE_WATCH_KEY`, 32 hex characters; like the token, never on
the command line), and the watch port is not 0. No key is not an error. It is camera-only mode.
The watch's high-water sequence numbers are kept in `<gesture home>/state/watch-seq.json`.
"""
from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path

from . import home
from .oracle import NullPerception, OraclePerception
from .pipeline import Pipeline
from .sources import Source, open_source
from .watch import WatchReceiver, parse_key

WATCH_KEY_ENV = "SKYNET_GESTURE_WATCH_KEY"
TOKEN_ENV = "SKYNET_GESTURE_TOKEN"
#: The landmark models `Perception` knows by name.
REAL_MODELS = ("mediapipe", "litert")
PERCEPTIONS = ("auto", *REAL_MODELS, "oracle", "null")
#: What `auto` means for a camera. See the module docstring for why it is not `litert` yet.
CAMERA_DEFAULT = "mediapipe"
#: The short word for a perception in the systems check.
LABELS = {"oracle": "synthetic-oracle"}


@dataclass
class Runtime:
    source_spec: str
    source: Source
    pipeline: Pipeline
    watch: WatchReceiver | None
    #: Why there is no watch receiver, in words, when `watch` is None.
    watch_note: str
    watch_port: int
    perception_name: str

    @property
    def label(self) -> str:
        return LABELS.get(self.perception_name, self.perception_name)

    def close(self) -> None:
        self.pipeline.stop()
        if self.watch is not None:
            self.watch.close()


def resolve_perception(kind: str, source_kind: str) -> str:
    """What `auto` stands for with this source; any other name is itself."""
    if kind != "auto":
        return kind
    return {"synthetic": "oracle", "replay": "null"}.get(source_kind, CAMERA_DEFAULT)


def load_perception(kind: str, source: Source):
    """The perception object for `kind`, and a word for which one it turned out to be."""
    kind = resolve_perception(kind, source.kind)
    if kind == "null":
        reason = "replay source: the recording already holds the hands" if source.kind == "replay" else "perception switched off"
        return NullPerception(reason), "null"
    if kind == "oracle":
        if source.kind != "synthetic":
            return NullPerception("the oracle perception only works with the synthetic source"), "null"
        return OraclePerception(source), "oracle"
    try:
        from .perception.pipeline import Perception  # noqa: WPS433
    except Exception as e:
        reason = f"gesture_daemon.perception is not importable: {type(e).__name__}: {e}"
        print(f"[gesture-daemon] {reason}; running with no perception", file=sys.stderr)
        return NullPerception(reason), "null"
    try:
        return Perception(model=kind, calibration=None, model_path=home.model_path()), kind
    except Exception as e:
        reason = f"the perception would not start: {type(e).__name__}: {e}"
        print(f"[gesture-daemon] {reason}; running with no perception", file=sys.stderr)
        return NullPerception(reason), "null"


def build_runtime(source_spec: str = "orbbec", watch_port: int = 7422, watch_host: str = "0.0.0.0",
                  perception: str = "auto", watch_key_hex: str | None = None, allow_loopback_watch: bool = False,
                  source: Source | None = None, watch_state_path: str | os.PathLike | None = None) -> Runtime:
    """Build everything; start nothing but the watch socket. Call `pipeline.warm()` then `pipeline.start()`."""
    src = source if source is not None else open_source(source_spec)
    percept, name = load_perception(perception, src)

    watch: WatchReceiver | None = None
    note = ""
    key_hex = watch_key_hex if watch_key_hex is not None else os.environ.get(WATCH_KEY_ENV)
    key = parse_key(key_hex)
    if watch_port == 0:
        note = "the watch port is 0: not listening"
    elif key_hex and key is None:
        note = f"{WATCH_KEY_ENV} is not 32 hex characters"
    elif key is None:
        note = f"no pairing key given to the daemon ({WATCH_KEY_ENV} is not set)"
    else:
        state = Path(watch_state_path) if watch_state_path is not None else home.state_dir() / "watch-seq.json"
        watch = WatchReceiver(key, watch_port, host=watch_host, allow_loopback=allow_loopback_watch, state_path=state)
        try:
            watch.start()
        except OSError as e:
            note = f"UDP port {watch_port} could not be opened: {e}"
            watch = None

    pipeline = Pipeline(src, percept, watch=watch)
    return Runtime(source_spec=source_spec, source=src, pipeline=pipeline, watch=watch, watch_note=note,
                   watch_port=watch.port if watch is not None else watch_port, perception_name=name)
