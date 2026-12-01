"""
Byte-exact agreement with the Kotlin sender: watch/vectors/packets-v1.json (docs/13, Contract B).

The vectors are written by the watch's own codec (watch/protocol, `gradlew :protocol:generateVectors`).
Every `valid` entry must verify and decode to exactly its `decoded` value; every `invalid` entry
must be dropped. And in the other direction: this side's encoders must produce the same bytes.
"""
from __future__ import annotations

import json

import pytest

from conftest import WATCH_VECTORS
from gesture_daemon import watch as W

pytestmark = pytest.mark.skipif(not WATCH_VECTORS.is_file(), reason="watch/vectors/packets-v1.json is not in this checkout")


def _vectors() -> dict:
    return json.loads(WATCH_VECTORS.read_text(encoding="utf-8"))


def _cases(group: str) -> list:
    if not WATCH_VECTORS.is_file():
        return []
    return [pytest.param(v, id=v["name"]) for v in _vectors()[group]]


def test_the_file_is_the_format_and_limits_this_decoder_was_written_for():
    v = _vectors()
    assert v["format"] == "skynet-watch-packet-vectors" and v["version"] == 1
    lim = v["limits"]
    assert (lim["max_datagram"], lim["header"], lim["tag"], lim["sample"], lim["max_samples"]) == (
        W.MAX_DATAGRAM, W.HEADER.size, W.TAG_BYTES, W.SAMPLE.size, W.MAX_SAMPLES)
    assert lim["max_json_body"] == W.MAX_JSON_BODY
    assert len(v["valid"]) >= 1 and len(v["invalid"]) >= 1


@pytest.mark.parametrize("vec", _cases("valid"))
def test_valid_vector_decodes_to_exactly_its_value(vec):
    key = bytes.fromhex(_vectors()["key_hex"])
    data = bytes.fromhex(vec["hex"])
    assert len(data) == vec["length"]
    assert data[-8:].hex() == vec["tag_hex"] == W.make_tag(key, data[:-8]).hex()
    pkt = W.decode(key, data)
    want = vec["decoded"]
    assert (pkt.kind, pkt.flags, pkt.count, pkt.seq, pkt.t_send_ns) == (
        want["kind"], want["flags"], want["count"], want["seq"], want["t_send_ns"])
    assert W.KIND_NAMES[pkt.kind] == want["kind_name"]
    if "samples" in want:
        assert len(pkt.samples) == len(want["samples"]) == want["count"]
        for got, exp in zip(pkt.samples, want["samples"]):
            # float32 widened to float64 on both sides: compared exactly, as the file asks.
            assert (got.sensor, got.accuracy, got.t_ns, got.x, got.y, got.z, got.w) == (
                exp["sensor"], exp["accuracy"], exp["t_ns"], exp["x"], exp["y"], exp["z"], exp["w"])
            assert W.SENSOR_NAMES[got.sensor] == exp["sensor_name"]
    if "body_utf8" in want:
        assert pkt.body_utf8 == want["body_utf8"] and pkt.json == want["json"]
    if "pattern" in want:
        assert (pkt.pattern, pkt.amplitude, pkt.ms) == (want["pattern"], want["amplitude"], want["ms"])
        assert W.HAPTICS[want["pattern_name"]] == (want["pattern"], want["amplitude"], want["ms"])
    if "id" in want:
        assert pkt.id == want["id"]
    if "t_watch_ns" in want:
        assert pkt.t_watch_ns == want["t_watch_ns"]


@pytest.mark.parametrize("vec", _cases("valid"))
def test_this_side_encodes_the_same_bytes(vec):
    key = bytes.fromhex(_vectors()["key_hex"])
    d = vec["decoded"]
    kind = d["kind"]
    if kind == W.KIND_SAMPLES:
        samples = [W.Sample(s["sensor"], s["accuracy"], s["t_ns"], s["x"], s["y"], s["z"], s["w"]) for s in d["samples"]]
        out = W.encode_samples(key, d["seq"], d["t_send_ns"], samples)
    elif kind in (W.KIND_STATUS, W.KIND_HELLO):
        out = W.encode_json(key, kind, d["seq"], d["t_send_ns"], d["body_utf8"])
    elif kind == W.KIND_HAPTIC:
        out = W.encode_haptic(key, d["seq"], d["t_send_ns"], d["pattern"], d["amplitude"], d["ms"])
    elif kind == W.KIND_PING:
        out = W.encode_ping(key, d["seq"], d["t_send_ns"], d["id"])
    else:
        out = W.encode_pong(key, d["seq"], d["t_send_ns"], d["id"], d["t_watch_ns"])
    assert out.hex() == vec["hex"]


@pytest.mark.parametrize("vec", _cases("invalid"))
def test_invalid_vector_is_dropped(vec):
    key = bytes.fromhex(_vectors()["key_hex"])
    with pytest.raises(W.PacketError) as err:
        W.decode(key, bytes.fromhex(vec["hex"]))
    # The contract only requires the drop; where the Kotlin decoder names a reason, ours agrees.
    assert err.value.reason == vec["reject"]


@pytest.mark.parametrize("vec", _cases("invalid"))
def test_invalid_vector_is_dropped_by_the_link_and_teaches_it_nothing(vec):
    key = bytes.fromhex(_vectors()["key_hex"])
    link = W.WatchLink(key)
    assert link.handle_datagram(bytes.fromhex(vec["hex"]), ("192.168.1.50", 40000), 1_000_000) == []
    assert link.address is None and link.counters.accepted == 0 and link.counters.dropped() == 1


def test_the_watch_side_vectors_flow_through_the_link_in_order():
    """The watch's own datagrams, in seq order, from one LAN address: all accepted, the address learned once."""
    v = _vectors()
    key = bytes.fromhex(v["key_hex"])
    link = W.WatchLink(key)
    from_watch = sorted((x for x in v["valid"] if x["sender"] == "watch" and x["decoded"]["seq"] < 2**31),
                        key=lambda x: x["decoded"]["seq"])
    for i, vec in enumerate(from_watch):
        link.handle_datagram(bytes.fromhex(vec["hex"]), ("192.168.1.50", 40000), 1_000_000_000 + i * 10_000_000)
    assert link.counters.accepted == len(from_watch) and link.counters.dropped() == 0
    assert link.address == ("192.168.1.50", 40000)
    assert link.hello is not None and link.hello["model"] == "TEST-WATCH"
    # A datagram the PC would send is never accepted FROM the watch's side.
    for vec in (x for x in v["valid"] if x["sender"] == "pc"):
        fresh = W.WatchLink(key)
        assert fresh.handle_datagram(bytes.fromhex(vec["hex"]), ("192.168.1.50", 40000), 1) == []
        assert fresh.address is None
