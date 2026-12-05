"""
HandFrame v1 on the Python side: the mirror of `packages/shared/hand-frame.ts`, field for field.

hand-frame.ts is the contract. Every dataclass here carries the same field names in the same
order as the interface of the same name there, and `tests/test_frames.py` holds the two together
twice over: it reads the fixtures the TypeScript test also reads, and it reads hand-frame.ts
itself and compares field names. Change a shape there, here and in docs/13 in one commit.

Three rules the encoder keeps for every message:

  - numbers only. Nothing here can hold a pixel, and no image is ever encoded (docs/13, S9).
  - no NaN and no infinity: `encode` refuses them, because JSON has no way to say them and a parser
    on the other side would be right to drop the whole frame.
  - integers stay integers: `t_*_ns`, `seq` and ids are `int`, never floats that happen to be whole.

`parse_request` is the other direction: the CLOSED set of things SkynetOS may send. None of them is
input. Anything else is None, which the server counts and ignores.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import re
from dataclasses import dataclass, field, fields
from typing import Any

import numpy as np

from . import HAND_FRAME_VERSION
from .wire_bounds import MAX_CHECK_TEXT, clamp_check_text, utf16_len

N_JOINTS = 21
#: Bones a hand has in `perception/lift.py` BONES: four to a finger, each finger hung on the wrist.
N_BONES = 20

FRAME_SPACES = ("camera", "desk")
HAND_SIDES = ("left", "right", "unknown")
DAEMON_SOURCES = ("orbbec", "synthetic", "replay")
USB_KINDS = ("usb3", "usb2", "unknown")
RUNTIMES = ("gpu", "cpu")
CHECK_STATES = ("pass", "fail", "skip")
CHECK_IDS = (
    "sidecar", "camera-link", "camera-streams", "depth-quality", "camera-moved", "model",
    "watch-link", "watch-clock", "input-path", "calibration",
)
MODES = ("active", "idle")
HAPTIC_PATTERNS = ("tick", "double", "long")
WATCH_WRISTS = ("left", "right")
#: Which way the watch's buttons point along the forearm: toward the body (the elbow) or the hand.
WATCH_BUTTONS = ("body", "hand")
#: No message the daemon sends is ever larger than this. A two-hand frame is about 2.3 kB and a
#: systems check about 3 kB; a 640 x 480 picture as JSON numbers would be megabytes. `encode`
#: refuses anything over the cap, so nothing shaped like a picture can leave by this door (S9).
MAX_MESSAGE_BYTES = 32 * 1024

#: Metres are rounded to 10 micrometres and image coordinates to 1e-5 of the frame on the wire: far
#: below any sensor's noise, and it keeps a two-hand frame near 2 kB instead of 5.
_M_DIGITS = 5
_UNIT_DIGITS = 5


class WireError(ValueError):
    """A message that is not the shape hand-frame.ts says it is."""


NONCE_RE = re.compile(r"^[0-9a-f]{32}$")
PROOF_RE = re.compile(r"^[0-9a-f]{64}$")


def peer_proof(token: str, nonce: str) -> str:
    """
    `hello.proof`: lower-case hex of HMAC-SHA256(key, message), where

      key      the token EXACTLY as it stands in SKYNET_GESTURE_TOKEN: its 32 hex characters as
               UTF-8 (ASCII) bytes, 32 bytes long. It is NOT hex-decoded to 16 bytes.
      message  the nonce EXACTLY as it stands after `nonce=` in the connect URL: its 32 hex
               characters as UTF-8 (ASCII) bytes. Not decoded, no newline, nothing appended.

    64 characters, 0-9 and a-f. Main computes the same and refuses a hello whose proof differs:
    only a process that was handed the token can have made it for a nonce it had never seen.
    """
    return hmac.new(token.encode("utf-8"), nonce.encode("utf-8"), hashlib.sha256).hexdigest()


# --------------------------------------------------------------------------- small checkers


#: No number in a message is larger than this: 2^53, past which JavaScript cannot count either.
MAX_NUMBER = float(2 ** 53)


def _finite(v: Any) -> bool:
    """A real, finite number of a size both ends can hold. An integer too large for a float is not one."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v) and abs(v) <= MAX_NUMBER
    except (OverflowError, ValueError):
        return False


def _num(v: Any, what: str) -> float:
    if not _finite(v):
        raise WireError(f"{what}: not a finite number")
    return float(v)


def _keep(v: Any, what: str) -> int | float:
    """A finite number, returned exactly as it arrived: an echoed id stays `7`, not `7.0`."""
    if not _finite(v):
        raise WireError(f"{what}: not a finite number")
    return v


def _int(v: Any, what: str) -> int:
    if isinstance(v, bool) or not isinstance(v, int) or abs(v) > 2 ** 63:
        raise WireError(f"{what}: not an integer")
    return v


def _bool(v: Any, what: str) -> bool:
    if not isinstance(v, bool):
        raise WireError(f"{what}: not a boolean")
    return v


def _str(v: Any, what: str) -> str:
    if not isinstance(v, str):
        raise WireError(f"{what}: not a string")
    return v


def _check_text(v: Any, what: str) -> str:
    """A check line's words: a string no longer than SkynetOS takes (wire_bounds.MAX_CHECK_TEXT)."""
    v = _str(v, what)
    if utf16_len(v) > MAX_CHECK_TEXT:
        raise WireError(f"{what}: longer than {MAX_CHECK_TEXT} UTF-16 code units")
    return v


def _enum(v: Any, allowed: tuple[str, ...], what: str) -> str:
    if not isinstance(v, str) or v not in allowed:
        raise WireError(f"{what}: {v!r} is not one of {allowed}")
    return v


def _vec(v: Any, n: int, what: str) -> list[float]:
    if not isinstance(v, list) or len(v) != n:
        raise WireError(f"{what}: not a list of {n}")
    return [_num(x, what) for x in v]


def _obj(v: Any, keys: tuple[str, ...], what: str, optional: tuple[str, ...] = ()) -> dict:
    if not isinstance(v, dict):
        raise WireError(f"{what}: not an object")
    have = set(v.keys())
    missing = set(keys) - have
    extra = have - set(keys) - set(optional)
    if missing:
        raise WireError(f"{what}: missing {sorted(missing)}")
    if extra:
        raise WireError(f"{what}: unknown {sorted(extra)}")
    return v


def _bool_list(a: Any, n: int, what: str) -> list[bool]:
    arr = np.asarray(a)
    if arr.shape != (n,):
        raise WireError(f"{what}: shape {arr.shape} is not ({n},)")
    return [bool(b) for b in arr]


def _names(cls) -> tuple[str, ...]:
    return tuple(f.name for f in fields(cls))


def _round_list(a: Any, digits: int, shape: tuple[int, ...] | None = None, what: str = "") -> list:
    """
    Numbers for the wire. `shape` is the ONLY shape accepted: a field that holds 21 joints takes a
    (21, 3) array and nothing else, so an image handed over by mistake is an error, not a message.
    """
    arr = np.asarray(a, dtype=np.float64)
    if shape is not None and arr.shape != shape:
        raise WireError(f"{what}: shape {arr.shape} is not {shape}")
    return np.round(arr, digits).tolist()


# --------------------------------------------------------------------------- frame


@dataclass
class FrameHand:
    """One hand in one frame. Arrays are exactly 21 long, in MediaPipe's landmark order."""

    id: int
    side: str                       # 'left' | 'right' | 'unknown'
    watch: bool
    conf: float
    joints: list[list[float]]       # 21 x [x, y, z] metres, in the frame the message names
    joint_conf: list[float]         # 21
    depth_valid: list[bool]         # 21
    image: list[list[float]]        # 21 x [u, v], normalised 0..1, y down
    palm: list[float]               # [x, y, z] metres
    palm_normal: list[float]        # unit
    size_m: float

    def to_wire(self) -> dict:
        return {
            "id": self.id, "side": self.side, "watch": self.watch, "conf": round(float(self.conf), 4),
            "joints": _round_list(self.joints, _M_DIGITS, (N_JOINTS, 3), "hand.joints"),
            "joint_conf": _round_list(self.joint_conf, 4, (N_JOINTS,), "hand.joint_conf"),
            "depth_valid": _bool_list(self.depth_valid, N_JOINTS, "hand.depth_valid"),
            "image": _round_list(self.image, _UNIT_DIGITS, (N_JOINTS, 2), "hand.image"),
            "palm": _round_list(self.palm, _M_DIGITS, (3,), "hand.palm"),
            "palm_normal": _round_list(self.palm_normal, _UNIT_DIGITS, (3,), "hand.palm_normal"),
            "size_m": round(float(self.size_m), _M_DIGITS),
        }

    @classmethod
    def from_wire(cls, o: Any) -> "FrameHand":
        o = _obj(o, _names(cls), "hand")
        joints = o["joints"]
        image = o["image"]
        if not isinstance(joints, list) or len(joints) != N_JOINTS:
            raise WireError("hand.joints: not 21 long")
        if not isinstance(image, list) or len(image) != N_JOINTS:
            raise WireError("hand.image: not 21 long")
        dv = o["depth_valid"]
        if not isinstance(dv, list) or len(dv) != N_JOINTS:
            raise WireError("hand.depth_valid: not 21 long")
        return cls(
            id=_int(o["id"], "hand.id"),
            side=_enum(o["side"], HAND_SIDES, "hand.side"),
            watch=_bool(o["watch"], "hand.watch"),
            conf=_num(o["conf"], "hand.conf"),
            joints=[_vec(j, 3, "hand.joints[]") for j in joints],
            joint_conf=_vec(o["joint_conf"], N_JOINTS, "hand.joint_conf"),
            depth_valid=[_bool(b, "hand.depth_valid[]") for b in dv],
            image=[_vec(p, 2, "hand.image[]") for p in image],
            palm=_vec(o["palm"], 3, "hand.palm"),
            palm_normal=_vec(o["palm_normal"], 3, "hand.palm_normal"),
            size_m=_num(o["size_m"], "hand.size_m"),
        )


@dataclass
class FrameWatch:
    """The watch, as of this frame. The frame carries None when no watch is streaming."""

    t_ns: int
    gyro: list[float]               # rad/s, watch frame
    quat: list[float]               # game rotation vector as x, y, z, w
    energy: float                   # 0..1
    pinch_p: float | None           # None until our own model has passed its bar
    delay_ms: float
    rate_hz: float
    battery: float | None

    def to_wire(self) -> dict:
        return {
            "t_ns": int(self.t_ns),
            "gyro": _round_list(self.gyro, 5, (3,), "watch.gyro"),
            "quat": _round_list(self.quat, 6, (4,), "watch.quat"),
            "energy": round(float(self.energy), 4),
            "pinch_p": None if self.pinch_p is None else round(float(self.pinch_p), 4),
            "delay_ms": round(float(self.delay_ms), 2),
            "rate_hz": round(float(self.rate_hz), 2),
            "battery": self.battery,
        }

    @classmethod
    def from_wire(cls, o: Any) -> "FrameWatch":
        o = _obj(o, _names(cls), "watch")
        return cls(
            t_ns=_int(o["t_ns"], "watch.t_ns"),
            gyro=_vec(o["gyro"], 3, "watch.gyro"),
            quat=_vec(o["quat"], 4, "watch.quat"),
            energy=_num(o["energy"], "watch.energy"),
            pinch_p=None if o["pinch_p"] is None else _num(o["pinch_p"], "watch.pinch_p"),
            delay_ms=_num(o["delay_ms"], "watch.delay_ms"),
            rate_hz=_num(o["rate_hz"], "watch.rate_hz"),
            battery=None if o["battery"] is None else _num(o["battery"], "watch.battery"),
        )


@dataclass
class HandFrame:
    """`type: 'frame'`: one per camera frame, even when no hand is in it."""

    seq: int
    device: str
    t_capture_ns: int
    t_emit_ns: int
    fps: float
    frame: str                      # 'camera' | 'desk'
    presence: bool
    hands: list[FrameHand] = field(default_factory=list)
    watch: FrameWatch | None = None
    type: str = "frame"
    v: int = HAND_FRAME_VERSION

    WIRE_ORDER = ("type", "v", "seq", "device", "t_capture_ns", "t_emit_ns", "fps", "frame", "presence", "hands", "watch")

    def to_wire(self) -> dict:
        return {
            "type": "frame", "v": HAND_FRAME_VERSION, "seq": int(self.seq), "device": self.device,
            "t_capture_ns": int(self.t_capture_ns), "t_emit_ns": int(self.t_emit_ns),
            "fps": round(float(self.fps), 2), "frame": self.frame, "presence": bool(self.presence),
            "hands": [h.to_wire() for h in self.hands],
            "watch": None if self.watch is None else self.watch.to_wire(),
        }

    @classmethod
    def from_wire(cls, o: Any) -> "HandFrame":
        o = _obj(o, cls.WIRE_ORDER, "frame")
        if o["type"] != "frame":
            raise WireError("frame.type")
        if o["v"] != HAND_FRAME_VERSION:
            raise WireError(f"frame.v: {o['v']!r}, this daemon speaks {HAND_FRAME_VERSION}")
        hands = o["hands"]
        if not isinstance(hands, list):
            raise WireError("frame.hands: not a list")
        return cls(
            seq=_int(o["seq"], "frame.seq"),
            device=_str(o["device"], "frame.device"),
            t_capture_ns=_int(o["t_capture_ns"], "frame.t_capture_ns"),
            t_emit_ns=_int(o["t_emit_ns"], "frame.t_emit_ns"),
            fps=_num(o["fps"], "frame.fps"),
            frame=_enum(o["frame"], FRAME_SPACES, "frame.frame"),
            presence=_bool(o["presence"], "frame.presence"),
            hands=[FrameHand.from_wire(h) for h in hands],
            watch=None if o["watch"] is None else FrameWatch.from_wire(o["watch"]),
        )


# --------------------------------------------------------------------------- hello


@dataclass
class DeviceInfo:
    name: str
    serial: str
    firmware: str
    usb: str                        # 'usb3' | 'usb2' | 'unknown'

    def to_wire(self) -> dict:
        return {"name": self.name, "serial": self.serial, "firmware": self.firmware, "usb": self.usb}

    @classmethod
    def from_wire(cls, o: Any) -> "DeviceInfo":
        o = _obj(o, _names(cls), "device")
        return cls(_str(o["name"], "device.name"), _str(o["serial"], "device.serial"),
                   _str(o["firmware"], "device.firmware"), _enum(o["usb"], USB_KINDS, "device.usb"))


@dataclass
class ModelInfo:
    """`DaemonHello.model`: the landmark model and where it is running."""

    name: str
    runtime: str                    # 'gpu' | 'cpu'
    warm_ms: float

    def to_wire(self) -> dict:
        return {"name": self.name, "runtime": self.runtime, "warm_ms": round(float(self.warm_ms), 2)}

    @classmethod
    def from_wire(cls, o: Any) -> "ModelInfo":
        o = _obj(o, _names(cls), "model")
        return cls(_str(o["name"], "model.name"), _enum(o["runtime"], RUNTIMES, "model.runtime"),
                   _num(o["warm_ms"], "model.warm_ms"))


@dataclass
class DaemonHello:
    """`type: 'hello'`: the first message on every connection."""

    daemon: str
    source: str                     # 'orbbec' | 'synthetic' | 'replay'
    device: DeviceInfo | None
    model: ModelInfo | None
    t_mono_ns: int
    t_wall_ms: int
    type: str = "hello"
    v: int = HAND_FRAME_VERSION
    #: Proof that this is the daemon main started: `peer_proof(token, nonce)`. Present when the
    #: client put `nonce=` in the connect URL; optional in the type so an older fixture still parses.
    proof: str | None = None

    WIRE_ORDER = ("type", "v", "daemon", "source", "device", "model", "t_mono_ns", "t_wall_ms", "proof")

    def to_wire(self) -> dict:
        out = {
            "type": "hello", "v": HAND_FRAME_VERSION, "daemon": self.daemon, "source": self.source,
            "device": None if self.device is None else self.device.to_wire(),
            "model": None if self.model is None else self.model.to_wire(),
            "t_mono_ns": int(self.t_mono_ns), "t_wall_ms": int(self.t_wall_ms),
        }
        if self.proof is not None:
            out["proof"] = self.proof
        return out

    @classmethod
    def from_wire(cls, o: Any) -> "DaemonHello":
        o = _obj(o, cls.WIRE_ORDER[:-1], "hello", optional=("proof",))
        if o["type"] != "hello" or o["v"] != HAND_FRAME_VERSION:
            raise WireError("hello.type or hello.v")
        proof = o.get("proof")
        if proof is not None and (not isinstance(proof, str) or PROOF_RE.match(proof) is None):
            raise WireError("hello.proof: not 64 lower-case hex characters")
        return cls(
            daemon=_str(o["daemon"], "hello.daemon"),
            source=_enum(o["source"], DAEMON_SOURCES, "hello.source"),
            device=None if o["device"] is None else DeviceInfo.from_wire(o["device"]),
            model=None if o["model"] is None else ModelInfo.from_wire(o["model"]),
            t_mono_ns=_int(o["t_mono_ns"], "hello.t_mono_ns"),
            t_wall_ms=_int(o["t_wall_ms"], "hello.t_wall_ms"),
            proof=proof,
        )


# --------------------------------------------------------------------------- status


@dataclass
class StatusWatch:
    """`DaemonStatus.watch`."""

    rate_hz: float
    delay_ms: float
    delay_jitter_ms: float
    battery: float | None
    lost: int

    def to_wire(self) -> dict:
        return {
            "rate_hz": round(float(self.rate_hz), 2), "delay_ms": round(float(self.delay_ms), 2),
            "delay_jitter_ms": round(float(self.delay_jitter_ms), 2), "battery": self.battery, "lost": int(self.lost),
        }

    @classmethod
    def from_wire(cls, o: Any) -> "StatusWatch":
        o = _obj(o, _names(cls), "status.watch")
        return cls(
            rate_hz=_num(o["rate_hz"], "status.watch.rate_hz"),
            delay_ms=_num(o["delay_ms"], "status.watch.delay_ms"),
            delay_jitter_ms=_num(o["delay_jitter_ms"], "status.watch.delay_jitter_ms"),
            battery=None if o["battery"] is None else _num(o["battery"], "status.watch.battery"),
            lost=_int(o["lost"], "status.watch.lost"),
        )


@dataclass
class DaemonStatus:
    """`type: 'status'`: once a second. Every figure is measured over that second."""

    t_mono_ns: int
    fps_color: float
    fps_depth: float
    dropped: int
    dropped_total: int
    infer_ms_p50: float
    infer_ms_p95: float
    pipeline_ms_p50: float
    pipeline_ms_p95: float
    depth_valid_share: float | None
    gravity: list[float] | None
    watch: StatusWatch | None
    # Hands the model reported that were left out of `hands` because they could not be described
    # sanely, in total since the daemon started (hand-frame.ts `hands_omitted_total`). The frame still went.
    hands_omitted_total: int = 0
    type: str = "status"

    WIRE_ORDER = (
        "type", "t_mono_ns", "fps_color", "fps_depth", "dropped", "dropped_total", "hands_omitted_total", "infer_ms_p50", "infer_ms_p95",
        "pipeline_ms_p50", "pipeline_ms_p95", "depth_valid_share", "gravity", "watch",
    )

    def to_wire(self) -> dict:
        return {
            "type": "status", "t_mono_ns": int(self.t_mono_ns),
            "fps_color": round(float(self.fps_color), 2), "fps_depth": round(float(self.fps_depth), 2),
            "dropped": int(self.dropped), "dropped_total": int(self.dropped_total),
            "hands_omitted_total": int(self.hands_omitted_total),
            "infer_ms_p50": round(float(self.infer_ms_p50), 3), "infer_ms_p95": round(float(self.infer_ms_p95), 3),
            "pipeline_ms_p50": round(float(self.pipeline_ms_p50), 3),
            "pipeline_ms_p95": round(float(self.pipeline_ms_p95), 3),
            "depth_valid_share": None if self.depth_valid_share is None else round(float(self.depth_valid_share), 4),
            "gravity": None if self.gravity is None else _round_list(self.gravity, 5, (3,), "status.gravity"),
            "watch": None if self.watch is None else self.watch.to_wire(),
        }

    @classmethod
    def from_wire(cls, o: Any) -> "DaemonStatus":
        o = _obj(o, tuple(n for n in cls.WIRE_ORDER if n != "hands_omitted_total"), "status", optional=("hands_omitted_total",))
        if o["type"] != "status":
            raise WireError("status.type")
        return cls(
            t_mono_ns=_int(o["t_mono_ns"], "status.t_mono_ns"),
            fps_color=_num(o["fps_color"], "status.fps_color"),
            fps_depth=_num(o["fps_depth"], "status.fps_depth"),
            dropped=_int(o["dropped"], "status.dropped"),
            dropped_total=_int(o["dropped_total"], "status.dropped_total"),
            hands_omitted_total=_int(o["hands_omitted_total"], "status.hands_omitted_total") if "hands_omitted_total" in o else 0,
            infer_ms_p50=_num(o["infer_ms_p50"], "status.infer_ms_p50"),
            infer_ms_p95=_num(o["infer_ms_p95"], "status.infer_ms_p95"),
            pipeline_ms_p50=_num(o["pipeline_ms_p50"], "status.pipeline_ms_p50"),
            pipeline_ms_p95=_num(o["pipeline_ms_p95"], "status.pipeline_ms_p95"),
            depth_valid_share=None if o["depth_valid_share"] is None else _num(o["depth_valid_share"], "status.depth_valid_share"),
            gravity=None if o["gravity"] is None else _vec(o["gravity"], 3, "status.gravity"),
            watch=None if o["watch"] is None else StatusWatch.from_wire(o["watch"]),
        )


# --------------------------------------------------------------------------- check and pong


@dataclass
class CheckLine:
    """One line of the systems check. A tick is never shown without `value`."""

    n: int
    id: str
    state: str                      # 'pass' | 'fail' | 'skip'
    value: str
    say: str | None = None          # optional on the wire: present when there is something to do

    def to_wire(self) -> dict:
        # Cut to what SkynetOS's sanitiser takes (wire_bounds.MAX_CHECK_TEXT): one line past it would
        # void the whole answer, and main would read a daemon that answered as one that did not.
        out = {"n": int(self.n), "id": self.id, "state": self.state, "value": clamp_check_text(self.value)}
        if self.say is not None:
            out["say"] = clamp_check_text(self.say)
        return out

    @classmethod
    def from_wire(cls, o: Any) -> "CheckLine":
        o = _obj(o, ("n", "id", "state", "value"), "check line", optional=("say",))
        n = _int(o["n"], "line.n")
        if not 1 <= n <= 10:
            raise WireError("line.n: not 1..10")
        value = _check_text(o["value"], "line.value")
        if not value:
            raise WireError("line.value: empty; no tick without a figure")
        return cls(n, _enum(o["id"], CHECK_IDS, "line.id"), _enum(o["state"], CHECK_STATES, "line.state"), value,
                   None if "say" not in o else _check_text(o["say"], "line.say"))


@dataclass
class DaemonCheck:
    """`type: 'check'`: the daemon's answer to a `check` request."""

    lines: list[CheckLine]
    took_ms: float
    type: str = "check"

    WIRE_ORDER = ("type", "lines", "took_ms")

    def to_wire(self) -> dict:
        return {"type": "check", "lines": [ln.to_wire() for ln in self.lines], "took_ms": round(float(self.took_ms), 1)}

    @classmethod
    def from_wire(cls, o: Any) -> "DaemonCheck":
        o = _obj(o, cls.WIRE_ORDER, "check")
        if o["type"] != "check" or not isinstance(o["lines"], list):
            raise WireError("check.type or check.lines")
        return cls([CheckLine.from_wire(ln) for ln in o["lines"]], _num(o["took_ms"], "check.took_ms"))


@dataclass
class DaemonPong:
    id: int | float
    t_client_ms: int | float
    t_mono_ns: int
    type: str = "pong"

    WIRE_ORDER = ("type", "id", "t_client_ms", "t_mono_ns")

    def to_wire(self) -> dict:
        return {"type": "pong", "id": self.id, "t_client_ms": self.t_client_ms, "t_mono_ns": int(self.t_mono_ns)}

    @classmethod
    def from_wire(cls, o: Any) -> "DaemonPong":
        o = _obj(o, cls.WIRE_ORDER, "pong")
        if o["type"] != "pong":
            raise WireError("pong.type")
        return cls(_keep(o["id"], "pong.id"), _keep(o["t_client_ms"], "pong.t_client_ms"), _int(o["t_mono_ns"], "pong.t_mono_ns"))


DaemonMessage = HandFrame | DaemonHello | DaemonStatus | DaemonCheck | DaemonPong

_BY_TYPE = {"frame": HandFrame, "hello": DaemonHello, "status": DaemonStatus, "check": DaemonCheck, "pong": DaemonPong}


def encode(message: DaemonMessage) -> str:
    """
    One message as one compact JSON text frame. Raises ValueError (WireError is one) on NaN or
    infinity, on an array of the wrong shape, and on anything longer than MAX_MESSAGE_BYTES.
    """
    text = json.dumps(message.to_wire(), separators=(",", ":"), allow_nan=False)
    if len(text) > MAX_MESSAGE_BYTES:
        raise WireError(f"a {len(text)}-byte message is over the {MAX_MESSAGE_BYTES}-byte cap: not a HandFrame v1 message")
    return text


def parse_message(obj: Any) -> DaemonMessage:
    """A decoded JSON object -> the matching dataclass, checked as strictly as the TypeScript side would."""
    if not isinstance(obj, dict) or obj.get("type") not in _BY_TYPE:
        raise WireError("not a daemon message")
    return _BY_TYPE[obj["type"]].from_wire(obj)


# --------------------------------------------------------------------------- requests (SkynetOS -> daemon)


@dataclass
class DaemonCalibration:
    """The part of the calibration the daemon needs to speak the desk frame. Numbers only."""

    rotation: list[float]           # row-major 3x3: desk = R * camera + t
    translation: list[float]        # metres
    box: list[float]                # interaction box half-extents in the desk frame, metres
    desk_y: float
    keyboard: dict | None           # {x0, x1, z0, z1} on the desk plane
    hand_size_m: dict               # {left: number | None, right: number | None}
    # The three below are OPTIONAL on the wire (`?` in hand-frame.ts): a calibration made before
    # they existed is still a calibration. None here means absent or null there.
    bone_lengths_m: dict | None = None      # {left: [20] | None, right: [20] | None}, in perception/lift.py BONES order
    depth_baseline: float | None = None     # valid-depth share in the box when the calibration was made, 0..1
    watch_wrist: str | None = None          # 'left' | 'right': which wrist wears the watch, when William has said

    OPTIONAL = ("bone_lengths_m", "depth_baseline", "watch_wrist")

    def to_wire(self) -> dict:
        out = {
            "rotation": list(self.rotation), "translation": list(self.translation), "box": list(self.box),
            "desk_y": self.desk_y, "keyboard": self.keyboard, "hand_size_m": self.hand_size_m,
        }
        if self.bone_lengths_m is not None:
            out["bone_lengths_m"] = self.bone_lengths_m
        if self.depth_baseline is not None:
            out["depth_baseline"] = self.depth_baseline
        if self.watch_wrist is not None:
            out["watch_wrist"] = self.watch_wrist
        return out

    @classmethod
    def from_wire(cls, o: Any) -> "DaemonCalibration":
        required = tuple(n for n in _names(cls) if n not in cls.OPTIONAL)
        o = _obj(o, required, "calibration", optional=cls.OPTIONAL)
        rotation = _vec(o["rotation"], 9, "calibration.rotation")
        r = np.asarray(rotation, dtype=np.float64).reshape(3, 3)
        # A calibration that is not a rotation would silently bend every length the daemon reports.
        if not np.allclose(r @ r.T, np.eye(3), atol=1e-3) or abs(float(np.linalg.det(r)) - 1.0) > 1e-3:
            raise WireError("calibration.rotation: not a proper rotation matrix")
        box = _vec(o["box"], 3, "calibration.box")
        if min(box) <= 0:
            raise WireError("calibration.box: half-extents must be positive")
        keyboard = o["keyboard"]
        if keyboard is not None:
            keyboard = _obj(keyboard, ("x0", "x1", "z0", "z1"), "calibration.keyboard")
            keyboard = {k: _num(keyboard[k], f"calibration.keyboard.{k}") for k in ("x0", "x1", "z0", "z1")}
        hs = _obj(o["hand_size_m"], ("left", "right"), "calibration.hand_size_m")
        hand_size = {k: (None if hs[k] is None else _num(hs[k], f"calibration.hand_size_m.{k}")) for k in ("left", "right")}
        bones = o.get("bone_lengths_m")
        if bones is not None:
            bones = _obj(bones, ("left", "right"), "calibration.bone_lengths_m")
            checked = {}
            for side in ("left", "right"):
                if bones[side] is None:
                    checked[side] = None
                    continue
                lengths = _vec(bones[side], N_BONES, f"calibration.bone_lengths_m.{side}")
                if min(lengths) <= 0 or max(lengths) > 0.5:
                    raise WireError(f"calibration.bone_lengths_m.{side}: a bone is between 0 and 0.5 m long")
                checked[side] = lengths
            bones = checked
        baseline = o.get("depth_baseline")
        if baseline is not None:
            baseline = _num(baseline, "calibration.depth_baseline")
            if not 0.0 < baseline <= 1.0:
                raise WireError("calibration.depth_baseline: a share is above 0 and at most 1")
        wrist = o.get("watch_wrist")
        if wrist is not None:
            wrist = _enum(wrist, ("left", "right"), "calibration.watch_wrist")
        return cls(rotation, _vec(o["translation"], 3, "calibration.translation"), box,
                   _num(o["desk_y"], "calibration.desk_y"), keyboard, hand_size,
                   bone_lengths_m=bones, depth_baseline=baseline, watch_wrist=wrist)

    def matrix(self) -> tuple[np.ndarray, np.ndarray]:
        """(R 3x3, t 3) as float64: desk = R @ camera + t."""
        return np.asarray(self.rotation, dtype=np.float64).reshape(3, 3), np.asarray(self.translation, dtype=np.float64)

    def gravity_camera(self) -> np.ndarray:
        """
        The gravity direction this calibration was made under, as a unit vector in the CAMERA frame.
        Desk +y is up, so gravity is desk (0, -1, 0); in the camera frame that is R^T (0, -1, 0).
        """
        r, _ = self.matrix()
        return -r[1, :]


@dataclass(frozen=True)
class Request:
    """One accepted request. `type` is one of the six; the other fields are set only for their type."""

    type: str
    id: int | float = 0
    t_client_ms: int | float = 0
    mode: str = "active"
    pattern: str = "tick"
    strength: int | None = None         # haptic: 1..255, or None for the pattern's own default
    wrist: str = "right"                # watch: which wrist wears it
    buttons: str = "body"               # watch: which way its buttons point along the forearm
    calibration: DaemonCalibration | None = None


REQUEST_TYPES = ("ping", "check", "mode", "haptic", "watch", "calibration")


def parse_request(text: str | bytes) -> Request | None:
    """
    A text frame from SkynetOS -> a Request, or None when it is not one of the closed set
    (unknown type, wrong shape, not JSON, not text). None is counted and ignored by the server.
    """
    if not isinstance(text, str):
        return None
    try:
        return _parse_request(text)
    except Exception:
        # WireError for a wrong shape; ValueError for what is not JSON; RecursionError for a
        # thousand nested brackets; OverflowError for a number no float can hold. A request is
        # refused by being ignored. It is never allowed to throw into the connection.
        return None


def _not_json(token: str):
    raise ValueError(f"{token} is not JSON")


def _parse_request(text: str) -> Request | None:
    o = json.loads(text, parse_constant=_not_json)               # NaN and Infinity are not JSON
    if not isinstance(o, dict):
        return None
    kind = o.get("type")
    if kind == "ping":
        _obj(o, ("type", "id", "t_client_ms"), "ping")
        return Request("ping", id=_keep(o["id"], "ping.id"), t_client_ms=_keep(o["t_client_ms"], "ping.t_client_ms"))
    if kind == "check":
        _obj(o, ("type",), "check")
        return Request("check")
    if kind == "mode":
        _obj(o, ("type", "mode"), "mode")
        return Request("mode", mode=_enum(o["mode"], MODES, "mode.mode"))
    if kind == "haptic":
        _obj(o, ("type", "pattern"), "haptic", optional=("strength",))
        strength = o.get("strength")
        if strength is not None:
            strength = _int(strength, "haptic.strength")
            if not 1 <= strength <= 255:
                raise WireError("haptic.strength: not 1..255")
        return Request("haptic", pattern=_enum(o["pattern"], HAPTIC_PATTERNS, "haptic.pattern"), strength=strength)
    if kind == "watch":
        _obj(o, ("type", "wrist", "buttons"), "watch")
        return Request("watch", wrist=_enum(o["wrist"], WATCH_WRISTS, "watch.wrist"),
                       buttons=_enum(o["buttons"], WATCH_BUTTONS, "watch.buttons"))
    if kind == "calibration":
        _obj(o, ("type", "calibration"), "calibration")
        cal = o["calibration"]
        return Request("calibration", calibration=None if cal is None else DaemonCalibration.from_wire(cal))
    return None
