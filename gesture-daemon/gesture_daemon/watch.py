"""
The watch: Contract B of docs/13-GESTURE.md, the UDP receiver, and the link-delay estimator.

Three layers, each usable without the one above it:

  1. The packet codec (`decode`, `encode_*`): bytes <-> Packet, pure. Byte-exact against the Kotlin
     sender's vectors in watch/vectors/packets-v1.json (tests/test_watch_vectors.py).
  2. `WatchLink`: what is believed about the watch. It is handed datagrams with the address they
     came from and the daemon-clock time they arrived, and it applies every rule of the contract:
     the tag must verify, the source must be a private-LAN address, `seq` must advance, and the
     watch's address is the one the FIRST verified datagram came from; replies go only there.
     No socket in it, so every rule is tested without a network.
  3. `WatchReceiver`: the thread and the UDP socket around a WatchLink.

And the fusion pieces the brief's "Fusion and pointer math" parts 6 and 7 ask of the daemon:

  - `estimate_delay`: cross-correlate the camera's palm angular speed against the gyro's magnitude
    over +/- 300 ms. The peak is the link delay. Magnitudes of angular velocity match between two
    rigidly joined sensors whatever their relative orientation, so no extrinsic calibration is needed.
  - `DelayTracker`: keeps doing that in the background while a wrist is visible and moving, keeps
    the last few estimates (their median is `delay_ms`, their spread is `delay_jitter_ms`), and
    decides which tracked hand wears the watch: the one whose angular speed correlates with the gyro.

Replay across restarts. The watch never restarts its `seq` for a key (it keeps the count in its own
storage), so "seq must advance" holds for as long as the key lives. The daemon's half is `SeqStore`:
each key's high-water `seq` is kept on disk under the gesture home, in a file named by a HASH of the
key (never the key), written about once a second and when the receiver closes, and loaded at
start. A recording replayed at a freshly started daemon is therefore dropped like any other replay.
The mark on disk is kept AHEAD of what has been accepted (SEQ_RESERVE), so even after a crash
nothing the daemon ever accepted can be replayed at it. What is left: a datagram the daemon never
saw (sent while no daemon was listening, and recorded by someone on the LAN) is new to it, and
would be taken once. Only a challenge the sender must answer could tell that from the watch.

The watch never blocks anything (S11). With no key, no datagram, or no estimate, every figure here
is simply absent and the daemon runs camera-only.

Time: a datagram is stamped on the daemon clock when it ARRIVES. Samples inside it keep their own
spacing (their sensor timestamps) and are placed on the daemon clock through the smallest
`arrival - t_send` seen lately, which removes queueing jitter. What is left over, the constant lag
between a motion and its sample's stamp relative to the camera's own lag, is what the
cross-correlation measures. It can be negative: the camera's frames are stamped at arrival too.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import math
import os
import socket
import struct
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from . import clock

MAGIC = b"SKW1"
HEADER = struct.Struct("<4sBBHIIq")        # magic, kind, flags, count, seq, reserved, t_send_ns
SAMPLE = struct.Struct("<BBHq4f")          # sensor, accuracy, pad, t_ns, x, y, z, w
HAPTIC_BODY = struct.Struct("<BBH")        # pattern, amplitude, ms
PING_BODY = struct.Struct("<I")            # id
PONG_BODY = struct.Struct("<Iq")           # id, t_watch_ns
TAG_BYTES = 8
MAX_DATAGRAM = 1232
MAX_SAMPLES = 42
MAX_JSON_BODY = MAX_DATAGRAM - HEADER.size - TAG_BYTES
assert HEADER.size == 24 and SAMPLE.size == 28

KIND_SAMPLES, KIND_STATUS, KIND_HELLO = 1, 2, 3
KIND_HAPTIC, KIND_PING, KIND_PONG = 16, 17, 18
KIND_NAMES = {1: "samples", 2: "status", 3: "hello", 16: "haptic", 17: "ping", 18: "pong"}
SENSOR_ACCEL, SENSOR_GYRO, SENSOR_GRV = 1, 2, 3
SENSOR_NAMES = {1: "accel", 2: "gyro", 3: "grv"}
#: pattern name -> (code, amplitude, milliseconds), as the Kotlin vectors spell them.
HAPTICS = {"tick": (1, 128, 20), "double": (2, 200, 40), "long": (3, 255, 400)}

#: WHERE THE WATCH IS WORN. William's answer, 2026-11-29 (docs/13 § Open, question 1): the RIGHT
#: wrist, buttons toward the body, that is toward the elbow. A calibration may say otherwise
#: (`DaemonCalibration.watch_wrist`); until one does, this is what the daemon takes.
WATCH_WRIST_DEFAULT = "right"
WATCH_BUTTONS_TOWARD = "body"           # hand-frame.ts spells the two ways 'body' and 'hand'
#: What that orientation makes of the watch's axes. Android's sensor frame for a watch is +x toward
#: the right edge of the screen (where a Galaxy Watch's buttons are), +y toward the top of the
#: screen, +z out of the glass. With the buttons toward the elbow, +x runs along the forearm FROM
#: THE HAND TO THE ELBOW, so the forearm's own axis, pointing from elbow to hand, is -x; +z points
#: out of the back of the wrist. Turned the other way round (buttons toward the hand) the sign of
#: x and y would flip. DERIVED from the two facts above, not measured on the watch. Nothing in the
#: daemon decides anything from it yet (the delay and the watch hand use only the gyro's
#: MAGNITUDE, which no orientation changes); anything that ever does must read it from HERE.
FOREARM_AXIS_IN_WATCH = {"body": (-1.0, 0.0, 0.0), "hand": (1.0, 0.0, 0.0)}


def forearm_roll_rate(gyro: tuple[float, float, float], buttons_toward: str = WATCH_BUTTONS_TOWARD) -> float:
    """
    rad/s about the forearm, positive the way a right-handed screw advances from elbow to hand,
    from a gyro sample in the watch's frame. The orientation is an argument, never an assumption.
    """
    axis = FOREARM_AXIS_IN_WATCH[buttons_toward]
    return gyro[0] * axis[0] + gyro[1] * axis[1] + gyro[2] * axis[2]


#: The search window of the cross-correlation, and the grid it runs on (brief, Fusion part 6).
MAX_LAG_S = 0.300
GRID_S = 0.005
#: Motion energy: gyro RMS over this window, mapped to 0..1 by this much rad/s (*start*).
ENERGY_WINDOW_NS = 200_000_000
ENERGY_FULL_RAD_S = 3.0


class PacketError(ValueError):
    """A datagram that must be dropped. `reason` names why, in the Kotlin decoder's words."""

    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(f"{reason}{': ' + detail if detail else ''}")
        self.reason = reason


@dataclass(frozen=True)
class Sample:
    sensor: int          # 1 accelerometer m/s^2, 2 gyroscope rad/s, 3 game rotation vector x y z w
    accuracy: int
    t_ns: int            # SensorEvent.timestamp, the watch's clock
    x: float
    y: float
    z: float
    w: float


@dataclass(frozen=True)
class Packet:
    kind: int
    flags: int
    count: int
    seq: int
    t_send_ns: int
    samples: tuple[Sample, ...] = ()
    body_utf8: str | None = None
    json: dict | None = None
    pattern: int = 0
    amplitude: int = 0
    ms: int = 0
    id: int = 0
    t_watch_ns: int = 0


def parse_key(hex32: str | None) -> bytes | None:
    """A 16-byte key from 32 hex characters, or None when it is not one."""
    if not hex32:
        return None
    try:
        key = bytes.fromhex(hex32.strip())
    except ValueError:
        return None
    return key if len(key) == 16 else None


def make_tag(key: bytes, data: bytes) -> bytes:
    """First 8 bytes of HMAC-SHA256(key, every byte before the tag)."""
    return hmac.new(key, data, hashlib.sha256).digest()[:TAG_BYTES]


def decode(key: bytes, data: bytes) -> Packet:
    """Bytes -> Packet, or PacketError. The tag is checked before anything inside the datagram is believed."""
    n = len(data)
    if n > MAX_DATAGRAM:
        raise PacketError("TOO_LONG", f"{n} bytes")
    if n < HEADER.size + TAG_BYTES:
        raise PacketError("BAD_TAG", "too short to hold a header and a tag")
    if data[:4] != MAGIC:
        raise PacketError("BAD_MAGIC")
    if not hmac.compare_digest(make_tag(key, data[:-TAG_BYTES]), data[-TAG_BYTES:]):
        raise PacketError("BAD_TAG")
    _, kind, flags, count, seq, reserved, t_send_ns = HEADER.unpack_from(data, 0)
    if flags != 0 or reserved != 0:
        raise PacketError("BAD_HEADER", "flags and reserved must be 0")
    body = data[HEADER.size: n - TAG_BYTES]
    if kind == KIND_SAMPLES:
        if count > MAX_SAMPLES or len(body) != count * SAMPLE.size:
            raise PacketError("BAD_COUNT", f"count {count}, body {len(body)} bytes")
        samples = []
        for i in range(count):
            sensor, accuracy, pad, t_ns, x, y, z, w = SAMPLE.unpack_from(body, i * SAMPLE.size)
            if sensor not in SENSOR_NAMES or pad != 0:
                raise PacketError("BAD_BODY", f"sample {i}")
            samples.append(Sample(sensor, accuracy, t_ns, x, y, z, w))
        return Packet(kind, flags, count, seq, t_send_ns, samples=tuple(samples))
    if count != 0:
        raise PacketError("BAD_COUNT", "count must be 0 unless the datagram carries samples")
    if kind in (KIND_STATUS, KIND_HELLO):
        try:
            text = body.decode("utf-8")
            obj = json.loads(text, parse_constant=_not_json)      # NaN and Infinity are not JSON
        except (UnicodeDecodeError, ValueError, RecursionError) as e:
            raise PacketError("BAD_BODY", "not UTF-8 JSON") from e
        if not isinstance(obj, dict):
            raise PacketError("BAD_BODY", "JSON body is not an object")
        return Packet(kind, flags, count, seq, t_send_ns, body_utf8=text, json=obj)
    if kind == KIND_HAPTIC:
        if len(body) != HAPTIC_BODY.size:
            raise PacketError("BAD_BODY", "haptic body length")
        pattern, amplitude, ms = HAPTIC_BODY.unpack(body)
        if pattern not in (1, 2, 3):
            raise PacketError("BAD_BODY", "haptic pattern")
        return Packet(kind, flags, count, seq, t_send_ns, pattern=pattern, amplitude=amplitude, ms=ms)
    if kind == KIND_PING:
        if len(body) != PING_BODY.size:
            raise PacketError("BAD_BODY", "ping body length")
        return Packet(kind, flags, count, seq, t_send_ns, id=PING_BODY.unpack(body)[0])
    if kind == KIND_PONG:
        if len(body) != PONG_BODY.size:
            raise PacketError("BAD_BODY", "pong body length")
        pid, t_watch_ns = PONG_BODY.unpack(body)
        return Packet(kind, flags, count, seq, t_send_ns, id=pid, t_watch_ns=t_watch_ns)
    raise PacketError("BAD_HEADER", f"unknown kind {kind}")


def _not_json(token: str):
    raise ValueError(f"{token} is not JSON")


def _seal(key: bytes, kind: int, count: int, seq: int, t_send_ns: int, body: bytes) -> bytes:
    head = HEADER.pack(MAGIC, kind, 0, count, seq & 0xFFFFFFFF, 0, t_send_ns)
    data = head + body
    if len(data) + TAG_BYTES > MAX_DATAGRAM:
        raise PacketError("TOO_LONG", f"{len(data) + TAG_BYTES} bytes")
    return data + make_tag(key, data)


def encode_haptic(key: bytes, seq: int, t_send_ns: int, pattern: int, amplitude: int, ms: int) -> bytes:
    return _seal(key, KIND_HAPTIC, 0, seq, t_send_ns, HAPTIC_BODY.pack(pattern, amplitude, ms))


def encode_ping(key: bytes, seq: int, t_send_ns: int, ping_id: int) -> bytes:
    return _seal(key, KIND_PING, 0, seq, t_send_ns, PING_BODY.pack(ping_id & 0xFFFFFFFF))


def encode_pong(key: bytes, seq: int, t_send_ns: int, ping_id: int, t_watch_ns: int) -> bytes:
    return _seal(key, KIND_PONG, 0, seq, t_send_ns, PONG_BODY.pack(ping_id & 0xFFFFFFFF, t_watch_ns))


def encode_samples(key: bytes, seq: int, t_send_ns: int, samples: list[Sample] | tuple[Sample, ...]) -> bytes:
    if len(samples) > MAX_SAMPLES:
        raise PacketError("BAD_COUNT", f"{len(samples)} samples")
    body = b"".join(SAMPLE.pack(s.sensor, s.accuracy, 0, s.t_ns, s.x, s.y, s.z, s.w) for s in samples)
    return _seal(key, KIND_SAMPLES, len(samples), seq, t_send_ns, body)


def encode_json(key: bytes, kind: int, seq: int, t_send_ns: int, text: str) -> bytes:
    return _seal(key, kind, 0, seq, t_send_ns, text.encode("utf-8"))


_LAN_NETS = tuple(ipaddress.ip_network(n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "fc00::/7", "fe80::/10",
))


def is_private_lan(host: str) -> bool:
    """True for RFC 1918, link-local and IPv6 unique-local addresses. Loopback is NOT a LAN address."""
    try:
        ip = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return any(ip in net for net in _LAN_NETS if net.version == ip.version)


def clean_battery(value) -> float | None:
    """A battery percentage, or None. Only a finite number from 0 to 100 is a percentage; anything else is "not said"."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        level = float(value)
    except (OverflowError, ValueError):
        return None
    return level if math.isfinite(level) and 0.0 <= level <= 100.0 else None


def sample_ok(s: Sample) -> bool:
    """One sample, judged alone: finite, and within what its sensor can say."""
    if not (math.isfinite(s.x) and math.isfinite(s.y) and math.isfinite(s.z) and math.isfinite(s.w)):
        return False
    if s.sensor == SENSOR_GYRO:
        return math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z) <= GYRO_MAX_RAD_S
    if s.sensor == SENSOR_GRV:
        return 0.5 <= math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z + s.w * s.w) <= 1.5      # near enough a unit quaternion to be made one
    return True


def seq_advances(seq: int, last: int | None) -> bool:
    """u32 serial arithmetic: `seq` is ahead of `last` by less than half the number space."""
    if last is None:
        return True
    return 0 < ((seq - last) & 0xFFFFFFFF) < 0x80000000


# --------------------------------------------------------------------------- what survives a restart

#: The high-water mark is written at most this often, and when the receiver closes.
PERSIST_EVERY_NS = 1_000_000_000
#: THE MARK ON DISK IS ALWAYS AHEAD OF WHAT HAS BEEN ACCEPTED. Before a datagram above the mark is
#: taken, the mark is moved this many datagrams past it and written. So a daemon that dies without
#: a clean stop still finds, when it starts again, a mark at or above everything it ever accepted,
#: and a recording of any of it is a replay. (As first written the mark trailed by up to a second,
#: and a datagram from that last second, replayed from any LAN host after a crash, was accepted and
#: became "the watch".) The price is paid only after an unclean stop: the watch's next datagrams,
#: at most this many (about 1.3 s at fifty a second), are refused until its count passes the mark.
#: A clean stop writes the exact count, and nothing is refused after it.
SEQ_RESERVE = 64
#: A source other than the one the run is pinned to is heard only after the pinned one has been
#: silent this long (and only with a verifying tag and a `seq` above the mark, like any datagram).
ADDRESS_SILENCE_NS = 3_000_000_000
#: A gyro reading above this is not a wrist: 40 rad/s is 2,290 degrees a second, past the sensor's range.
GYRO_MAX_RAD_S = 40.0
#: A sample whose own timestamp is this far from its datagram's newest sample is not from this datagram.
SAMPLE_SPREAD_NS = 5_000_000_000
#: The PC's own `seq` restarts this far past the last value written, to clear anything sent since.
TX_RESTART_MARGIN = 64
_SEQ_LABEL = b"skynet-watch-seq-v1\x00"


class SeqStore:
    """
    Each pairing key's high-water sequence numbers, on disk: `{"v":1,"keys":{"<id>":{"rx_high","tx_seq",...}}}`.

    `<id>` is the first 32 hex characters of SHA-256 over a fixed label and the key. The key itself
    is never written: the file tells a reader how many datagrams a watch has sent, and nothing that
    would let them sign one. Writes are whole-file and atomic (a temporary file, then a rename).
    A file that cannot be read is treated as empty; a file that cannot be written is counted, and
    the daemon carries on with what it holds in memory.
    """

    VERSION = 1

    def __init__(self, path: str | os.PathLike) -> None:
        self.path = Path(path)
        self.writes = 0
        self.errors = 0

    @staticmethod
    def key_id(key: bytes) -> str:
        return hashlib.sha256(_SEQ_LABEL + key).hexdigest()[:32]

    def _read(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        keys = data.get("keys") if isinstance(data, dict) and data.get("v") == self.VERSION else None
        return keys if isinstance(keys, dict) else {}

    def load(self, key: bytes) -> tuple[int | None, int]:
        """(the highest `seq` ever accepted from this key's watch, or None; the last `seq` the PC sent)."""
        entry = self._read().get(self.key_id(key))
        if not isinstance(entry, dict):
            return None, 0
        rx, tx = entry.get("rx_high"), entry.get("tx_seq", 0)
        rx = rx if isinstance(rx, int) and not isinstance(rx, bool) and 0 <= rx <= 0xFFFFFFFF else None
        tx = tx if isinstance(tx, int) and not isinstance(tx, bool) and 0 <= tx <= 0xFFFFFFFF else 0
        return rx, tx

    def put(self, key: bytes, rx_high: int | None, tx_seq: int) -> bool:
        """Write this key's marks (a few integers, as JSON text). Called `put`: nothing in the daemon is named `save`."""
        keys = self._read()
        keys[self.key_id(key)] = {"rx_high": rx_high, "tx_seq": tx_seq, "saved_wall_ms": time.time_ns() // 1_000_000}
        text = json.dumps({"v": self.VERSION, "keys": keys}, separators=(",", ":"))
        tmp = self.path.with_name(self.path.name + ".tmp")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, self.path)
        except OSError:
            self.errors += 1
            return False
        self.writes += 1
        return True


# --------------------------------------------------------------------------- the link


@dataclass
class WatchCounters:
    accepted: int = 0
    bad_tag: int = 0
    bad_packet: int = 0
    not_lan: int = 0
    wrong_source: int = 0
    replayed: int = 0
    lost: int = 0
    sent: int = 0
    bad_samples: int = 0        # samples dropped inside accepted datagrams: not finite, out of range, or out of time
    repinned: int = 0           # times the watch was heard from a new address after the old one fell silent

    def dropped(self) -> int:
        return self.bad_tag + self.bad_packet + self.not_lan + self.wrong_source + self.replayed


class WatchLink:
    """Everything believed about the watch, behind the contract's four gates. Thread-safe."""

    def __init__(self, key: bytes, allow_loopback: bool = False, store: SeqStore | None = None) -> None:
        if len(key) != 16:
            raise ValueError("the watch key is 16 bytes")
        self._key = key
        self._allow_loopback = allow_loopback       # tests only: a real watch is never on 127.0.0.1
        self._lock = threading.Lock()
        self.counters = WatchCounters()
        self.address: tuple[str, int] | None = None
        self._last_seq: int | None = None
        self._tx_seq = 0
        self._heard_this_run = False
        #: Which way the watch's buttons point along the forearm. Set by the `watch` request; William's
        #: answer until then. Anything that needs the sign of the watch's axes reads it from here.
        self.buttons_toward = WATCH_BUTTONS_TOWARD
        # What an earlier run of the daemon accepted and sent, so a replay of it is still a replay.
        self._store = store
        self.restored_seq: int | None = None
        if store is not None:
            rx_high, tx_seq = store.load(key)
            self._last_seq = self.restored_seq = rx_high
            self._tx_seq = (tx_seq + TX_RESTART_MARGIN) & 0xFFFFFFFF if tx_seq else 0
        #: The mark as it stands on disk: at or above every `seq` this link has accepted.
        self._reserved: int | None = self._last_seq
        self._reserve_retry_ns = 0
        self._saved = (self._last_seq, self._tx_seq)
        self._saved_at_ns: int | None = None
        self._gyro: deque[tuple[int, float, float, float]] = deque(maxlen=8192)    # (t_daemon_ns, x, y, z)
        self._quat: tuple[float, float, float, float] | None = None
        self._arrivals: deque[tuple[int, int]] = deque()                           # (t_recv_ns, gyro samples)
        self._offsets: deque[tuple[int, int]] = deque()                            # (t_recv_ns, t_recv - t_send)
        self._base_shift_ns = 0
        self.battery: float | None = None
        self.status: dict | None = None
        self.hello: dict | None = None
        self.first_ns: int | None = None
        self.last_ns: int | None = None
        self._pings: dict[int, int] = {}
        self._ping_id = 0
        self._rtts_ms: deque[float] = deque(maxlen=30)

    # ---- inbound

    def handle_datagram(self, data: bytes, addr: tuple[str, int], t_recv_ns: int) -> list[bytes]:
        """
        One datagram in. Returns the datagrams to send back to the watch (possibly none).
        Order of the gates: a LAN source, a verifying tag, the pinned address, an advancing seq.

        The address. A run is pinned to the first source whose datagram passes every gate. Another
        source is heard only once the pinned one has been silent for ADDRESS_SILENCE_NS, and then
        only with a tag that verifies and a `seq` above the mark: a watch that came back on a new
        port or a new lease. While the pinned watch is talking, nobody else is listened to.
        """
        host = addr[0]
        source = (addr[0], addr[1])
        with self._lock:
            if not (is_private_lan(host) or (self._allow_loopback and _is_loopback(host))):
                self.counters.not_lan += 1
                return []
            try:
                pkt = decode(self._key, data)
            except PacketError as e:
                if e.reason == "BAD_TAG":
                    self.counters.bad_tag += 1
                else:
                    self.counters.bad_packet += 1
                return []
            moved = self.address is not None and source != self.address
            if moved and self.last_ns is not None and t_recv_ns - self.last_ns < ADDRESS_SILENCE_NS:
                self.counters.wrong_source += 1
                return []
            if not seq_advances(pkt.seq, self._last_seq):
                self.counters.replayed += 1
                return []
            if pkt.kind in (KIND_HAPTIC, KIND_PING):
                self.counters.bad_packet += 1           # those travel PC to watch, never the other way
                return []
            # From here the datagram is accepted. The mark on disk goes ahead of it FIRST.
            self._reserve(pkt.seq, t_recv_ns)
            if self._heard_this_run and self._last_seq is not None:
                # Gaps count as lost only between datagrams of THIS run: what the watch sent while
                # no daemon was listening was not lost on the way.
                self.counters.lost += ((pkt.seq - self._last_seq) & 0xFFFFFFFF) - 1
            self._last_seq = pkt.seq
            self._heard_this_run = True
            if self.address is None:
                self.address = source                   # pinned to the first verified source
                self.first_ns = t_recv_ns
            elif moved:
                self.address = source                   # the old source was silent; the watch has moved
                self.counters.repinned += 1
                self._pings.clear()
            self.last_ns = t_recv_ns
            self.counters.accepted += 1
            self._offsets.append((t_recv_ns, t_recv_ns - pkt.t_send_ns))
            while self._offsets and t_recv_ns - self._offsets[0][0] > 10_000_000_000:
                self._offsets.popleft()
            replies: list[bytes] = []
            if pkt.kind == KIND_SAMPLES:
                self._take_samples(pkt, t_recv_ns)
            elif pkt.kind == KIND_STATUS:
                self.status = pkt.json
                self.battery = clean_battery((pkt.json or {}).get("battery"))
            elif pkt.kind == KIND_HELLO:
                self.hello = pkt.json
                replies.append(self._ping_locked(t_recv_ns))   # a hello is answered, so the watch stops repeating it
            elif pkt.kind == KIND_PONG:
                sent = self._pings.pop(pkt.id, None)
                if sent is not None:
                    self._rtts_ms.append((t_recv_ns - sent) / 1e6)
            return replies

    def _reserve(self, seq: int, now_ns: int) -> None:
        """Move the on-disk mark SEQ_RESERVE past `seq` when `seq` is beyond it. A disk that will not write is retried once a second."""
        if self._store is None:
            return
        if self._reserved is not None and not seq_advances(seq, self._reserved):
            return
        if now_ns < self._reserve_retry_ns:
            return
        mark = (seq + SEQ_RESERVE) & 0xFFFFFFFF
        if self._store.put(self._key, mark, self._tx_seq):
            self._reserved = mark
            self._saved = (mark, self._tx_seq)
            self._saved_at_ns = now_ns
        else:
            self._reserve_retry_ns = now_ns + PERSIST_EVERY_NS     # the watch is still heard; the file is tried again later

    def _take_samples(self, pkt: Packet, t_recv_ns: int) -> None:
        """
        Samples are believed one by one. A reading that is not a finite number, a gyro reading no
        wrist could make, a rotation that is not a rotation, or a timestamp that does not belong to
        this datagram is dropped and counted. What is kept can always be turned into a frame.
        """
        good = [s for s in pkt.samples if sample_ok(s)]
        self.counters.bad_samples += len(pkt.samples) - len(good)
        if good:
            newest = max(s.t_ns for s in good)
            in_time = [s for s in good if newest - s.t_ns <= SAMPLE_SPREAD_NS]
            self.counters.bad_samples += len(good) - len(in_time)
            good = in_time
        n_gyro = 0
        if good:
            offset = min(o for _, o in self._offsets)
            skew = pkt.t_send_ns - newest
            # SensorEvent.timestamp normally shares elapsedRealtime's base. Where a watch's does not,
            # the newest sample is taken to have been made when the datagram was sent.
            self._base_shift_ns = 0 if 0 <= skew < 1_000_000_000 else skew
            for s in good:
                t = s.t_ns + self._base_shift_ns + offset
                if s.sensor == SENSOR_GYRO:
                    self._gyro.append((t, s.x, s.y, s.z))
                    n_gyro += 1
                elif s.sensor == SENSOR_GRV:
                    n = math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z + s.w * s.w)
                    self._quat = (s.x / n, s.y / n, s.z / n, s.w / n)
        self._arrivals.append((t_recv_ns, n_gyro))
        while self._arrivals and t_recv_ns - self._arrivals[0][0] > 2_000_000_000:
            self._arrivals.popleft()

    # ---- across restarts

    def persist(self, now_ns: int, force: bool = False) -> bool:
        """
        Keep the file current. Normally that is the PC's own `seq` (the watch's mark is already
        ahead, see SEQ_RESERVE), written at most once a second. `force` is the clean stop: the
        EXACT count is written, so a daemon that stopped cleanly refuses nothing when it starts
        again. True when the file was written.
        """
        if self._store is None:
            return False
        with self._lock:
            rx = self._last_seq if force else self._reserved
            state = (rx, self._tx_seq)
            if state == self._saved:
                return False
            if not force and self._saved_at_ns is not None and now_ns - self._saved_at_ns < PERSIST_EVERY_NS:
                return False
            self._saved_at_ns = now_ns
            if not self._store.put(self._key, rx, self._tx_seq):
                return False
            self._saved = state
            self._reserved = rx
            return True

    # ---- outbound

    def _next_tx(self) -> int:
        self._tx_seq = (self._tx_seq + 1) & 0xFFFFFFFF
        self.counters.sent += 1
        return self._tx_seq

    def _ping_locked(self, now_ns: int) -> bytes:
        self._ping_id = (self._ping_id + 1) & 0xFFFFFFFF
        self._pings[self._ping_id] = now_ns
        for old in [k for k, t in self._pings.items() if now_ns - t > 5_000_000_000]:
            del self._pings[old]
        return encode_ping(self._key, self._next_tx(), now_ns, self._ping_id)

    def make_ping(self, now_ns: int) -> bytes | None:
        """A ping for the learned address, or None when no watch has been heard yet."""
        with self._lock:
            if self.address is None:
                return None
            return self._ping_locked(now_ns)

    def make_haptic(self, pattern: str, now_ns: int, strength: int | None = None) -> bytes | None:
        """
        A haptic datagram, or None without a watch: a tick is ignored, never queued. `strength`
        (1..255) is the datagram's amplitude; None, or anything outside 1..255, is the pattern's own.
        """
        with self._lock:
            if self.address is None or pattern not in HAPTICS:
                return None
            code, amplitude, ms = HAPTICS[pattern]
            if isinstance(strength, int) and not isinstance(strength, bool) and 1 <= strength <= 255:
                amplitude = strength
            return encode_haptic(self._key, self._next_tx(), now_ns, code, amplitude, ms)

    def forearm_roll_rate(self) -> float | None:
        """The newest gyro sample's rate about the forearm, by how the watch is said to be worn. None before a sample."""
        with self._lock:
            if not self._gyro:
                return None
            _, x, y, z = self._gyro[-1]
            return forearm_roll_rate((x, y, z), self.buttons_toward)

    # ---- what the pipeline reads

    def streaming(self, now_ns: int, silence_ns: int = 1_500_000_000) -> bool:
        with self._lock:
            return self.last_ns is not None and now_ns - self.last_ns <= silence_ns

    def rate_hz(self, now_ns: int) -> float:
        """Gyro samples that really arrived in the last second."""
        with self._lock:
            return float(sum(n for t, n in self._arrivals if now_ns - t <= 1_000_000_000))

    def rtt_ms(self) -> float | None:
        with self._lock:
            return float(np.median(self._rtts_ms)) if self._rtts_ms else None

    def gyro_series(self, since_ns: int) -> tuple[np.ndarray, np.ndarray]:
        """(t_ns int64, |gyro| rad/s) for samples stamped after `since_ns`, on the daemon clock, uncorrected."""
        with self._lock:
            rows = [(t, x, y, z) for t, x, y, z in self._gyro if t >= since_ns]
        if not rows:
            return np.zeros(0, dtype=np.int64), np.zeros(0)
        a = np.asarray(rows, dtype=np.float64)
        return a[:, 0].astype(np.int64), np.sqrt((a[:, 1:] ** 2).sum(axis=1))

    def newest(self) -> dict | None:
        """The newest gyro sample, the newest orientation, and the motion energy. None before any gyro sample."""
        with self._lock:
            if not self._gyro:
                return None
            t, x, y, z = self._gyro[-1]
            recent = [(gx, gy, gz) for (ts, gx, gy, gz) in self._gyro if t - ts <= ENERGY_WINDOW_NS]
            rms = math.sqrt(sum(gx * gx + gy * gy + gz * gz for gx, gy, gz in recent) / len(recent))
            return {
                "t_ns": t, "gyro": (x, y, z), "quat": self._quat or (0.0, 0.0, 0.0, 1.0),
                "energy": max(0.0, min(1.0, rms / ENERGY_FULL_RAD_S)),
            }


def _is_loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


# --------------------------------------------------------------------------- the delay estimator


def palm_frames(joints: np.ndarray) -> np.ndarray:
    """
    The palm's orientation as a 3 x 3 rotation, from landmarks 0 (wrist), 5 and 17 (index and little
    finger bases): x along wrist -> index base, z along the palm normal, y completing the frame.
    """
    j = np.asarray(joints, dtype=np.float64)
    x = j[5] - j[0]
    x /= max(float(np.linalg.norm(x)), 1e-9)
    z = np.cross(x, j[17] - j[0])
    z /= max(float(np.linalg.norm(z)), 1e-9)
    y = np.cross(z, x)
    return np.stack([x, y, z], axis=1)


def angular_speed(r_prev: np.ndarray, r_next: np.ndarray, dt_s: float) -> float:
    """rad/s between two orientations: the angle of the rotation that carries one onto the other."""
    if dt_s <= 0:
        return 0.0
    c = (float(np.trace(r_next @ r_prev.T)) - 1.0) / 2.0
    return math.acos(max(-1.0, min(1.0, c))) / dt_s


@dataclass(frozen=True)
class DelayEstimate:
    delay_ms: float          # how far the watch's stamps lag the camera's for the same motion
    peak: float              # normalised correlation at the peak, -1..1
    overlap_s: float


def estimate_delay(cam_t_s: np.ndarray, cam_w: np.ndarray, watch_t_s: np.ndarray, watch_w: np.ndarray,
                   max_lag_s: float = MAX_LAG_S, grid_s: float = GRID_S, min_overlap_s: float = 2.0,
                   min_motion: float = 0.15) -> DelayEstimate | None:
    """
    Cross-correlate two angular-speed traces and return the lag at the peak.

    `cam_w` is the palm's angular speed at camera times `cam_t_s`; `watch_w` is the gyro magnitude
    at watch times `watch_t_s` (both in seconds on the daemon clock, both rad/s). The watch trace
    is modelled as the camera trace delayed: watch(t) ~ cam(t - d). The answer is d, positive when
    the watch's stamps lag. Both traces are resampled on one grid; the peak is refined between grid
    points with a parabola, so the answer is not limited to the grid step.

    None when there is not enough overlap, or the hand was not moving enough to say anything.
    """
    if len(cam_t_s) < 8 or len(watch_t_s) < 8:
        return None
    # Only the stretch where the watch trace is real at EVERY lag in the window: nothing is extrapolated.
    start = max(float(cam_t_s[0]), float(watch_t_s[0]) + max_lag_s)
    end = min(float(cam_t_s[-1]), float(watch_t_s[-1]) - max_lag_s)
    if end - start < min_overlap_s:
        return None
    k = int(round(max_lag_s / grid_s))
    n = int((end - start) / grid_s)
    grid = start + grid_s * np.arange(n)
    wgrid = (start - max_lag_s) + grid_s * np.arange(n + 2 * k)
    cam = np.interp(grid, cam_t_s, cam_w)
    wat = np.interp(wgrid, watch_t_s, watch_w)          # wat[i + k + lag] is watch(grid[i] + lag * grid_s)
    if float(cam.std()) < min_motion or float(wat.std()) < min_motion:
        return None
    cam0 = cam - cam.mean()
    cam_norm = float(np.sqrt((cam0 ** 2).sum()))
    corr = np.empty(2 * k + 1)
    for i, lag in enumerate(range(-k, k + 1)):
        seg = wat[k + lag: k + lag + n]
        seg0 = seg - seg.mean()
        denom = cam_norm * float(np.sqrt((seg0 ** 2).sum()))
        corr[i] = float((cam0 * seg0).sum()) / denom if denom > 1e-12 else 0.0
    best = int(np.argmax(corr))
    shift = 0.0
    if 0 < best < 2 * k:
        a, b, c = corr[best - 1], corr[best], corr[best + 1]
        curve = a - 2 * b + c
        if curve < -1e-12:
            shift = 0.5 * (a - c) / curve
    delay_s = (best - k + shift) * grid_s
    return DelayEstimate(delay_ms=delay_s * 1000.0, peak=float(corr[best]), overlap_s=float(end - start))


@dataclass
class _HandTrace:
    times: deque = field(default_factory=lambda: deque(maxlen=1024))     # t_ns at the midpoint of two frames
    speeds: deque = field(default_factory=lambda: deque(maxlen=1024))
    last_t: int | None = None
    last_r: np.ndarray | None = None
    peak: float = 0.0
    seen_ns: int = 0


class DelayTracker:
    """
    Keeps a short trace of each tracked hand's palm angular speed, and once a second asks which
    trace the watch's gyro follows and by how much it lags.
    """

    WINDOW_NS = 5_000_000_000
    MIN_PEAK = 0.6            # a correlation below this says nothing (*start*)
    MARGIN = 0.15             # the watch hand must beat the other hand by this much (*start*)
    STABLE_JITTER_MS = 15.0   # (*start*)
    STABLE_COUNT = 3

    def __init__(self) -> None:
        self._hands: dict[int, _HandTrace] = {}
        self._estimates: deque[float] = deque(maxlen=15)
        self.watch_hand: int | None = None
        self._challenger: tuple[int, int] | None = None
        self.last: DelayEstimate | None = None
        self.evaluations = 0

    def add_camera(self, hand_id: int, t_ns: int, joints_camera: np.ndarray) -> None:
        """One tracked hand in one frame: 21 x 3 joints in the CAMERA frame (a rotation would not change speeds)."""
        tr = self._hands.setdefault(hand_id, _HandTrace())
        r = palm_frames(joints_camera)
        if tr.last_t is not None and tr.last_r is not None and 0 < t_ns - tr.last_t < 200_000_000:
            tr.times.append((t_ns + tr.last_t) // 2)
            tr.speeds.append(angular_speed(tr.last_r, r, (t_ns - tr.last_t) / 1e9))
        tr.last_t, tr.last_r, tr.seen_ns = t_ns, r, t_ns

    def forget_missing(self, now_ns: int, alive_ns: int = 1_000_000_000) -> None:
        for hid in [h for h, tr in self._hands.items() if now_ns - tr.seen_ns > alive_ns]:
            del self._hands[hid]
            if self.watch_hand == hid:
                self.watch_hand = None

    def update(self, now_ns: int, link: WatchLink) -> None:
        """Run the correlation for every tracked hand. Call about once a second."""
        self.forget_missing(now_ns)
        since = now_ns - self.WINDOW_NS
        wt, ww = link.gyro_series(since - int(MAX_LAG_S * 1e9))
        if len(wt) < 8:
            return
        self.evaluations += 1
        results: dict[int, DelayEstimate] = {}
        for hid, tr in self._hands.items():
            t = np.asarray(tr.times, dtype=np.int64)
            w = np.asarray(tr.speeds, dtype=np.float64)
            keep = t >= since
            est = estimate_delay(t[keep] / 1e9, w[keep], wt / 1e9, ww)
            tr.peak = est.peak if est is not None else 0.0
            if est is not None:
                results[hid] = est
        if not results:
            return
        ranked = sorted(results.items(), key=lambda kv: -kv[1].peak)
        best_id, best = ranked[0]
        runner_up = ranked[1][1].peak if len(ranked) > 1 else -1.0
        if best.peak < self.MIN_PEAK or best.peak - runner_up < self.MARGIN:
            return
        self.last = best
        self._estimates.append(best.delay_ms)
        if self.watch_hand is None or self.watch_hand == best_id:
            self.watch_hand, self._challenger = best_id, None
        else:
            # A different hand has to win twice running before the watch changes wrists.
            count = self._challenger[1] + 1 if self._challenger and self._challenger[0] == best_id else 1
            if count >= 2:
                self.watch_hand, self._challenger = best_id, None
            else:
                self._challenger = (best_id, count)

    @property
    def count(self) -> int:
        return len(self._estimates)

    @property
    def delay_ms(self) -> float | None:
        return float(np.median(self._estimates)) if self._estimates else None

    @property
    def jitter_ms(self) -> float | None:
        """Robust spread of the recent estimates: 1.4826 x the median absolute deviation."""
        if len(self._estimates) < 2:
            return None
        e = np.asarray(self._estimates)
        return float(1.4826 * np.median(np.abs(e - np.median(e))))

    @property
    def stable(self) -> bool:
        j = self.jitter_ms
        return self.count >= self.STABLE_COUNT and j is not None and j <= self.STABLE_JITTER_MS


# --------------------------------------------------------------------------- the socket


class WatchReceiver:
    """The UDP socket and its thread. Binds, receives, applies WatchLink, pings once a second."""

    def __init__(self, key: bytes, port: int, host: str = "0.0.0.0", allow_loopback: bool = False,
                 state_path: str | os.PathLike | None = None) -> None:
        self.store = SeqStore(state_path) if state_path is not None else None
        self.link = WatchLink(key, allow_loopback=allow_loopback, store=self.store)
        self.tracker = DelayTracker()
        self._host = host
        self._port = port
        self._sock: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._send_lock = threading.Lock()
        self.error: str | None = None

    @property
    def port(self) -> int:
        return self._sock.getsockname()[1] if self._sock is not None else self._port

    def start(self) -> None:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.bind((self._host, self._port))
        except OSError as e:
            sock.close()
            self.error = f"UDP {self._host}:{self._port} could not be bound: {e}"
            raise
        sock.settimeout(0.2)
        self._sock = sock
        self._thread = threading.Thread(target=self._run, name="watch-udp", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        next_ping = 0
        sock = self._sock
        while not self._stop.is_set() and sock is not None:
            try:
                data, addr = sock.recvfrom(2048)
            except socket.timeout:
                data = None
            except OSError:
                if self._stop.is_set():
                    break
                continue                         # Windows reports a refused send as an error on the next receive
            now = clock.now_ns()
            if data is not None:
                for reply in self.link.handle_datagram(data, addr, now):
                    self._send(reply)
            if now >= next_ping:
                next_ping = now + 1_000_000_000
                ping = self.link.make_ping(now)
                if ping is not None:
                    self._send(ping)
            self.link.persist(now)                   # at most one write a second, and only when something moved

    def _send(self, datagram: bytes) -> None:
        addr = self.link.address
        if addr is None or self._sock is None:
            return
        with self._send_lock:
            try:
                self._sock.sendto(datagram, addr)    # replies go only to the learned address
            except OSError:
                pass

    def haptic(self, pattern: str, strength: int | None = None) -> bool:
        """Send a tick to the wrist, at `strength` (1..255) when given. False (and nothing sent) when no watch has been heard."""
        datagram = self.link.make_haptic(pattern, clock.now_ns(), strength)
        if datagram is None:
            return False
        self._send(datagram)
        return True

    def close(self) -> None:
        self._stop.set()
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
        if self._thread is not None:
            self._thread.join(timeout=1.0)
        self._sock = None
        self.link.persist(clock.now_ns(), force=True)    # a clean stop leaves nothing replayable behind
