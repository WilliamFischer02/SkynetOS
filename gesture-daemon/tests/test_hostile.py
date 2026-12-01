"""
What an independent security review found on 2026-11-29, each held by a test.

  1. A watch that sends numbers that are not numbers (or anyone holding its key) stopped every
     frame: 0 frames in 3 seconds. The watch must never block anything (S11).
  2. After an unclean stop, a recorded datagram replayed from any LAN host became "the watch".
  3. `hello` proves which process answered: HMAC-SHA256 of the client's nonce under the token.
  4. `GET //[` drew a 500 from an unauthenticated stranger; a token-holder could close the socket
     with a request the parser threw on.

No camera, no watch: the synthetic source, loopback sockets, and datagrams signed here.
"""
from __future__ import annotations

import json
import math
import random
import secrets
import socket
import struct
import time

import numpy as np
import pytest
from websockets.sync.client import connect

from conftest import FIXTURES, Harness, load_fixture, recv_json, recv_until
from gesture_daemon import frames as F
from gesture_daemon import watch as W
from gesture_daemon.oracle import OraclePerception
from gesture_daemon.pipeline import Pipeline
from gesture_daemon.sources.synthetic import SyntheticSource

KEY = bytes(range(96, 112))
WATCH = ("192.168.1.77", 51000)
OTHER = ("192.168.1.66", 40000)
NAN, INF = float("nan"), float("inf")


def samples(seq: int, rows, t_send: int = 5_000_000_000, key: bytes = KEY) -> bytes:
    """A samples datagram whose floats are packed as given, NaN and infinity included."""
    body = b"".join(W.SAMPLE.pack(sensor, 3, 0, t_send if t is None else t, x, y, z, w) for sensor, t, x, y, z, w in rows)
    return W._seal(key, W.KIND_SAMPLES, len(rows), seq, t_send, body)


def status(seq: int, body: str, key: bytes = KEY) -> bytes:
    return W._seal(key, W.KIND_STATUS, 0, seq, 5_000_000_000, body.encode("utf-8"))


# =========================================================================== 1. the watch never blocks anything


@pytest.mark.parametrize("bad", [
    (W.SENSOR_GYRO, None, NAN, 0.0, 0.0, 0.0), (W.SENSOR_GYRO, None, 0.0, INF, 0.0, 0.0), (W.SENSOR_GYRO, None, 0.0, 0.0, -INF, 0.0),
    (W.SENSOR_GYRO, None, 3.0e38, 0.0, 0.0, 0.0), (W.SENSOR_GYRO, None, 41.0, 0.0, 0.0, 0.0), (W.SENSOR_GYRO, None, 0.1, 0.1, 0.1, NAN),
    (W.SENSOR_GRV, None, NAN, 0.0, 0.0, 1.0), (W.SENSOR_GRV, None, 0.0, 0.0, 0.0, INF), (W.SENSOR_GRV, None, 0.0, 0.0, 0.0, 0.0),
    (W.SENSOR_GRV, None, 3.0e38, 0.0, 0.0, 0.0), (W.SENSOR_GYRO, 5_000_000_000 - 3600 * 10**9, 0.5, 0.0, 0.0, 0.0),
])
def test_a_sample_that_is_not_a_reading_is_dropped_and_counted(bad):
    link = W.WatchLink(KEY)
    good = (W.SENSOR_GYRO, None, 0.5, -0.25, 0.125, 0.0)
    assert link.handle_datagram(samples(1, [bad, good]), WATCH, 9_000_000_000) == []
    assert link.counters.accepted == 1 and link.counters.bad_samples == 1     # the datagram is the watch's; that sample is not kept
    t, mag = link.gyro_series(0)
    assert len(t) == 1 and np.isfinite(mag).all()
    newest = link.newest()
    assert all(math.isfinite(v) for v in (*newest["gyro"], *newest["quat"], newest["energy"]))
    assert newest["quat"] == (0.0, 0.0, 0.0, 1.0)                              # no believable rotation yet: the identity


def test_a_datagram_of_nothing_but_rubbish_leaves_nothing_behind():
    link = W.WatchLink(KEY)
    rows = [(W.SENSOR_GYRO, None, NAN, NAN, NAN, NAN), (W.SENSOR_GRV, None, INF, INF, INF, INF), (W.SENSOR_GYRO, None, 3e38, 3e38, 3e38, 0.0)]
    link.handle_datagram(samples(1, rows), WATCH, 1_000)
    assert link.counters.bad_samples == 3 and link.newest() is None and link.rate_hz(1_000) == 0.0


def test_a_rotation_is_normalised_and_a_sane_gyro_kept():
    link = W.WatchLink(KEY)
    link.handle_datagram(samples(1, [(W.SENSOR_GRV, None, 0.0, 0.0, 0.6, 0.6), (W.SENSOR_GYRO, None, 1.0, 2.0, -2.0, 0.0)]), WATCH, 1_000)
    q = link.newest()["quat"]
    assert math.sqrt(sum(c * c for c in q)) == pytest.approx(1.0) and link.counters.bad_samples == 0


@pytest.mark.parametrize("body, battery", [
    ('{"battery":87}', 87.0), ('{"battery":0}', 0.0), ('{"battery":100}', 100.0), ('{"battery":73.5}', 73.5),
    ('{"battery":-1}', None), ('{"battery":101}', None), ('{"battery":1e9}', None), ('{"battery":1e400}', None),
    ('{"battery":"full"}', None), ('{"battery":true}', None), ('{"battery":null}', None), ('{"battery":[87]}', None),
    ('{"battery":{"level":87}}', None), ('{}', None), ('{"battery":87,"rate":"fast","rssi":{"a":[1,2]},"screen":7,"dropped":"x"}', 87.0),
])
def test_battery_is_a_percentage_or_nothing(body, battery):
    link = W.WatchLink(KEY)
    link.handle_datagram(status(1, body), WATCH, 1_000)
    assert link.counters.accepted == 1 and link.battery == battery
    assert json.dumps({"battery": link.battery}, allow_nan=False)


@pytest.mark.parametrize("body", ['{"battery":NaN}', '{"battery":Infinity}', '{"rate":{"gyro":-Infinity}}', '[' * 1100, '"just a string"', '87'])
def test_a_status_that_is_not_json_is_not_a_status(body):
    link = W.WatchLink(KEY)
    assert link.handle_datagram(status(1, body), WATCH, 1_000) == []
    assert link.counters.accepted == 0 and link.counters.bad_packet == 1 and link.battery is None and link.address is None


class LyingLink:
    """A watch link that reports things no frame can carry, or simply falls over."""

    battery = float("nan")

    class counters:
        lost = 0

    def __init__(self, how: str) -> None:
        self.how = how

    def streaming(self, now_ns: int) -> bool:
        if self.how == "raises":
            raise RuntimeError("the watch link fell over")
        return True

    def newest(self) -> dict:
        return {"t_ns": 1_000, "gyro": (NAN, 0.0, 0.0) if self.how == "nan" else (INF, 0.0, 0.0),
                "quat": (0.0, 0.0, 0.0, 1.0), "energy": NAN}

    def rate_hz(self, now_ns: int) -> float:
        return INF


class LyingTracker:
    watch_hand = None
    delay_ms = float("nan")
    jitter_ms = float("inf")

    def add_camera(self, *a) -> None:
        pass

    def update(self, *a) -> None:
        raise ZeroDivisionError("the estimator fell over")


class LyingWatch:
    def __init__(self, how: str) -> None:
        self.link, self.tracker = LyingLink(how), LyingTracker()


@pytest.mark.parametrize("how", ["nan", "inf", "raises"])
def test_a_watch_block_that_cannot_be_encoded_becomes_null_and_the_frame_still_goes(how, capsys):
    src = SyntheticSource(fps=60.0)
    frames: list[dict] = []
    p = Pipeline(src, OraclePerception(src), watch=LyingWatch(how), sink=lambda text, t: frames.append(json.loads(text)) or True)
    p.start()
    try:
        deadline = time.time() + 5
        while len(frames) < 60 and time.time() < deadline:
            time.sleep(0.01)
        st = p.status()
    finally:
        p.stop()
    assert len(frames) >= 60, "the camera path stopped because of the watch"
    assert all(f["watch"] is None and len(f["hands"]) >= 1 for f in frames)
    assert all(h["watch"] is False for f in frames for h in f["hands"])
    assert p.watch_errors >= 60 and st.watch is None
    F.parse_message(json.loads(F.encode(st)))
    assert "left out of a frame" in capsys.readouterr().err            # said once, not sixty times a second


def test_the_reviewers_case_hostile_samples_over_udp_do_not_stop_the_frames():
    """The measured failure was 0 frames in 3 s. With the key, over real UDP, into the real daemon."""
    key = secrets.token_bytes(16)
    h = Harness(watch_key_hex=key.hex())
    sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sender.bind(("127.0.0.1", 0))
    dest = ("127.0.0.1", h.rt.watch.port)
    try:
        frames: list[dict] = []
        with connect(h.url(), open_timeout=5) as ws:
            recv_json(ws)
            seq = 0
            t_end = time.time() + 3.0
            next_send = 0.0
            while time.time() < t_end:
                if time.time() >= next_send:
                    next_send = time.time() + 0.02
                    t = time.perf_counter_ns()
                    rows = [(W.SENSOR_GYRO, t, NAN, INF, -INF, 0.0), (W.SENSOR_GRV, t, NAN, NAN, NAN, NAN),
                            (W.SENSOR_GYRO, t, 3e38, -3e38, 3e38, 0.0), (W.SENSOR_GYRO, t, 0.4, 0.1, -0.2, 0.0)]
                    seq += 1
                    sender.sendto(samples(seq, rows, t_send=t, key=key), dest)
                    seq += 1
                    sender.sendto(status(seq, '{"battery":1e9,"rate":"x"}', key=key), dest)
                msg = recv_json(ws)
                if msg["type"] == "frame":
                    frames.append(msg)
            ws.send(json.dumps({"type": "check"}))
            check = F.parse_message(recv_until(ws, "check", timeout=10))
        link = h.rt.watch.link
        print(f"\nhostile watch for 3 s: {len(frames)} frames; {link.counters.accepted} datagrams accepted, "
              f"{link.counters.bad_samples} samples dropped; battery {link.battery}; frames with a watch block "
              f"{sum(f['watch'] is not None for f in frames)}")
        assert len(frames) >= 150, f"only {len(frames)} frames in 3 s with a hostile watch"
        assert link.counters.bad_samples >= 3 * (link.counters.accepted // 2) > 0
        for f in frames:
            F.parse_message(f)
            if f["watch"] is not None:
                assert f["watch"]["battery"] is None and all(math.isfinite(v) for v in f["watch"]["gyro"])
        assert any(f["watch"] is not None for f in frames)           # the one sane sample in each datagram still arrives
        assert h.rt.pipeline.watch_errors == 0                       # nothing even needed the fence: the rubbish never got in
        assert [ln.n for ln in check.lines] == list(range(1, 9))
    finally:
        sender.close()
        h.close()


def test_a_watch_that_names_itself_at_length_does_not_break_the_systems_check():
    from gesture_daemon.check import run_check

    key = secrets.token_bytes(16)
    h = Harness(watch_key_hex=key.hex())
    sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sender.bind(("127.0.0.1", 0))
    try:
        dest = ("127.0.0.1", h.rt.watch.port)
        hello = json.dumps({"model": "W" * 900 + "\n\x1b[31m", "sdk": [1, 2], "app": {"v": 1}, "sensors": "none"})
        sender.sendto(W._seal(key, W.KIND_HELLO, 0, 1, time.perf_counter_ns(), hello.encode()), dest)
        sender.sendto(W._seal(key, W.KIND_HELLO, 0, 2, time.perf_counter_ns(), b'{"model":{"nested":[1,2,3]}}'), dest)
        time.sleep(0.3)
        check = run_check(h.rt, measure_s=0.3)
        text = F.encode(check)
        line = {ln.id: ln for ln in check.lines}["watch-link"]
        assert len(text) < 4000 and "\x1b" not in line.value and "\n" not in line.value and line.state in ("pass", "skip")
    finally:
        sender.close()
        h.close()


# =========================================================================== 2. replay after an unclean stop; the address rule


def gyro(seq: int) -> bytes:
    t = 5_000_000_000 + seq * 20_000_000
    return samples(seq, [(W.SENSOR_GYRO, t, 0.25, 0.0, 0.0, 0.0)], t_send=t)


def test_the_reviewers_case_after_an_unclean_stop_a_replay_from_any_lan_host_is_refused(tmp_path):
    path = tmp_path / "watch-seq.json"
    second = 1_000_000_000
    recorded = [gyro(seq) for seq in range(1, 101)]
    first = W.WatchLink(KEY, store=W.SeqStore(path))
    for i, d in enumerate(recorded):                                 # two seconds of stream ...
        now = 10 * second + i * 20_000_000
        first.handle_datagram(d, WATCH, now)
        first.persist(now)
        assert W.SeqStore(path).load(KEY)[0] >= i + 1                # the file is NEVER behind what has been accepted
    assert first.counters.accepted == 100
    del first                                                        # ... and the process dies: no clean stop, nothing flushed

    again = W.WatchLink(KEY, store=W.SeqStore(path))
    assert again.restored_seq is not None and again.restored_seq >= 100
    for i, d in enumerate(recorded):                                 # every recorded datagram, from ANOTHER host on the LAN
        assert again.handle_datagram(d, OTHER, 60 * second + i) == []
    assert again.handle_datagram(recorded[-1], OTHER, 61 * second) == []         # the very last one too
    assert again.counters.accepted == 0 and again.counters.replayed == 101
    assert again.address is None, "a replay became the watch"

    # The price, paid only after an unclean stop: the real watch's next datagrams up to the mark.
    refused = 0
    seq = 100
    while True:
        seq += 1
        again.handle_datagram(gyro(seq), WATCH, 62 * second + seq * 20_000_000)
        if again.counters.accepted:
            break
        refused += 1
        assert refused <= W.SEQ_RESERVE
    assert again.address == WATCH and refused <= W.SEQ_RESERVE
    print(f"\nafter an unclean stop: 101 replays refused from another host; the real watch was heard again after {refused} datagrams "
          f"({refused / 50:.2f} s at fifty a second)")


def test_a_clean_stop_refuses_nothing_of_the_real_watch_afterwards(tmp_path):
    path = tmp_path / "watch-seq.json"
    first = W.WatchLink(KEY, store=W.SeqStore(path))
    for seq in range(1, 31):
        first.handle_datagram(gyro(seq), WATCH, seq * 20_000_000)
    assert W.SeqStore(path).load(KEY)[0] > 30                        # ahead while running
    first.persist(10**10, force=True)
    assert W.SeqStore(path).load(KEY)[0] == 30                       # exact once stopped cleanly
    again = W.WatchLink(KEY, store=W.SeqStore(path))
    assert again.handle_datagram(gyro(30), OTHER, 1) == [] and again.counters.replayed == 1
    again.handle_datagram(gyro(31), WATCH, 2)
    assert again.counters.accepted == 1 and again.address == WATCH


def test_the_mark_is_written_ahead_about_once_a_second_not_once_a_datagram(tmp_path):
    store = W.SeqStore(tmp_path / "watch-seq.json")
    link = W.WatchLink(KEY, store=store)
    for i in range(250):                                             # fifty datagrams a second for five seconds
        now = 10**10 + i * 20_000_000
        link.handle_datagram(gyro(i + 1), WATCH, now)
        link.persist(now)
    assert store.writes == math.ceil(250 / (W.SEQ_RESERVE + 1)) == 4, store.writes
    assert link.persist(10**11) is False                             # an idle link writes nothing


def test_the_run_is_pinned_to_its_first_source_and_moves_only_after_silence():
    link = W.WatchLink(KEY)
    second = 1_000_000_000
    link.handle_datagram(gyro(1), WATCH, 1 * second)
    assert link.address == WATCH
    # Another host, a verifying tag, an advancing seq: refused while the pinned watch is talking.
    assert link.handle_datagram(gyro(2), OTHER, 1 * second + 10) == []
    assert link.handle_datagram(gyro(3), OTHER, 3 * second) == []                # 2 s of silence is not enough
    assert link.counters.wrong_source == 2 and link.address == WATCH and link.counters.accepted == 1
    link.handle_datagram(gyro(4), WATCH, 3 * second + 10)                        # the watch speaks: the clock starts again
    assert link.handle_datagram(gyro(5), OTHER, 5 * second) == [] and link.counters.wrong_source == 3
    # After the silence, an OLD datagram from the new host is still a replay ...
    assert link.handle_datagram(gyro(2), OTHER, 10 * second) == []
    assert link.counters.replayed == 1 and link.address == WATCH
    # ... and one above the mark is the watch, come back on a new address.
    link.handle_datagram(gyro(6), OTHER, 10 * second + 10)
    assert link.address == OTHER and link.counters.repinned == 1 and link.counters.accepted == 3
    # Replies now go there, and the old address is the stranger.
    assert W.decode(KEY, link.make_ping(10 * second + 20)).kind == W.KIND_PING
    assert link.handle_datagram(gyro(7), WATCH, 10 * second + 30) == [] and link.counters.wrong_source == 4


def test_the_same_host_on_a_new_port_is_a_new_source():
    link = W.WatchLink(KEY)
    link.handle_datagram(gyro(1), WATCH, 1_000)
    assert link.handle_datagram(gyro(2), (WATCH[0], WATCH[1] + 1), 2_000) == [] and link.counters.wrong_source == 1
    link.handle_datagram(gyro(3), (WATCH[0], WATCH[1] + 1), 2_000 + W.ADDRESS_SILENCE_NS)   # the app restarted on a new port
    assert link.address == (WATCH[0], WATCH[1] + 1) and link.counters.repinned == 1


def test_an_unwritable_file_is_tried_once_a_second_not_once_a_datagram(tmp_path):
    blocked = tmp_path / "a-file"
    blocked.write_text("x", encoding="utf-8")
    store = W.SeqStore(blocked / "cannot" / "watch-seq.json")
    link = W.WatchLink(KEY, store=store)
    for i in range(100):                                             # two seconds
        link.handle_datagram(gyro(i + 1), WATCH, 10**10 + i * 20_000_000)
    assert link.counters.accepted == 100 and 2 <= store.errors <= 3  # still heard; the disk asked twice or three times, not a hundred


# =========================================================================== 3. peer proof


def test_the_proof_vector_is_the_one_both_sides_check():
    vector = json.loads((FIXTURES / "hello.proof.json").read_text(encoding="utf-8"))
    token, nonce = vector["token"], vector["nonce"]
    assert F.peer_proof(token, nonce) == vector["proof"] == load_fixture("hello")["proof"]
    # The conventions, spelled out: the key is the token's 32 characters as bytes, not its 16 decoded bytes.
    import hashlib
    import hmac

    assert hmac.new(token.encode("utf-8"), nonce.encode("utf-8"), hashlib.sha256).hexdigest() == vector["proof"]
    assert hmac.new(bytes.fromhex(token), nonce.encode("utf-8"), hashlib.sha256).hexdigest() != vector["proof"]
    assert hmac.new(token.encode("utf-8"), bytes.fromhex(nonce), hashlib.sha256).hexdigest() != vector["proof"]
    assert len(token.encode("utf-8")) == 32 and len(vector["proof"]) == 64 and vector["proof"] == vector["proof"].lower()


def test_hello_carries_the_proof_for_the_nonce_in_the_url(daemon):
    nonce = secrets.token_hex(16)
    with connect(daemon.url() + f"&nonce={nonce}", open_timeout=5) as ws:
        hello = recv_json(ws)
    assert hello["proof"] == F.peer_proof(daemon.token, nonce)
    assert list(hello)[-1] == "proof"
    F.parse_message(hello)
    with connect(daemon.url() + f"&nonce={secrets.token_hex(16)}", open_timeout=5) as ws:
        assert recv_json(ws)["proof"] != hello["proof"]              # a new nonce, a new proof: it cannot be replayed
    with connect(daemon.url(), open_timeout=5) as ws:
        assert "proof" not in recv_json(ws)                          # no nonce asked, none answered


def test_a_stranger_on_the_port_cannot_make_the_proof():
    """What main checks: only a process that was handed the token can answer a nonce it has never seen."""
    token, nonce = secrets.token_hex(16), secrets.token_hex(16)
    real = F.peer_proof(token, nonce)
    assert F.peer_proof(secrets.token_hex(16), nonce) != real and F.peer_proof(token, secrets.token_hex(16)) != real
    hello = dict(load_fixture("hello"), proof="not-a-proof")
    with pytest.raises(F.WireError):
        F.parse_message(hello)
    for bad in ("F5B2EE21CAE10F33B21AEA70C3E66054B4F29856D11592674FB577ED3EA2D0D2", "f5b2", 7, None):
        candidate = dict(load_fixture("hello"), proof=bad)
        if bad is None:
            F.parse_message(candidate)                               # null is "absent"
        else:
            with pytest.raises(F.WireError):
                F.parse_message(candidate)


# =========================================================================== 4. nothing a stranger or a client sends is fatal


def raw(port: int, request: bytes, wait: float = 2.0) -> tuple[int | None, bytes]:
    """Send bytes at the port and read what comes back: (HTTP status or None, everything received)."""
    s = socket.create_connection(("127.0.0.1", port), timeout=wait)
    try:
        s.sendall(request)
        data = b""
        try:
            while len(data) < 65536:
                chunk = s.recv(4096)
                if not chunk:
                    break
                data += chunk
        except (socket.timeout, ConnectionError):
            pass
    finally:
        s.close()
    status = None
    if data.startswith(b"HTTP/1.1 ") and data[9:12].isdigit():
        status = int(data[9:12])
    return status, data


def upgrade(target: str, extra: str = "") -> bytes:
    return (f"GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n{extra}\r\n").encode("latin-1")


def test_the_reviewers_case_a_malformed_path_is_a_clean_400_not_a_500(daemon):
    status, body = raw(daemon.port, upgrade("//["))
    assert status == 400, body[:200]
    assert b"Traceback" not in body and b"urlsplit" not in body and b"IPv6" not in body and daemon.token.encode() not in body
    assert body.endswith(b"bad request\n")


@pytest.mark.parametrize("target, expect", [
    ("//[", 400), ("//evil.test/v1", 400), ("http://127.0.0.1/v1", 400), ("/v1?" + "&".join(f"a{i}=1" for i in range(40)), 400),
    ("/", 404), ("/v2", 404), ("/v1/", 404), ("/V1", 404), ("/v1%00", 404), ("/../v1", 404),
    ("/v1", 401), ("/v1?token=", 401), ("/v1?token=%zz", 401), ("/v1?token=%00%ff", 401), ("/v1?token[]=x", 401),
])
def test_every_request_target_gets_a_clean_refusal(daemon, target, expect):
    status, body = raw(daemon.port, upgrade(target))
    assert status == expect, (target, body[:120])
    assert status != 500 and b"Traceback" not in body and daemon.token.encode() not in body


def test_the_order_is_path_then_origin_then_token_then_nonce_then_the_one_place(daemon):
    good = f"/v1?token={daemon.token}"
    origin = "Origin: http://evil.test\r\n"
    assert raw(daemon.port, upgrade("//[", origin))[0] == 400                    # a malformed target, whatever else is true
    assert raw(daemon.port, upgrade("/nope", origin))[0] == 404                  # a wrong path beats an Origin
    assert raw(daemon.port, upgrade("/v1?token=wrong", origin))[0] == 403        # an Origin beats a wrong token
    assert raw(daemon.port, upgrade(good, origin))[0] == 403                     # ... and a right one
    assert raw(daemon.port, upgrade(good + "&nonce=xyz"))[0] == 400              # a nonce that is not 32 hex characters
    assert raw(daemon.port, upgrade("/v1?token=wrong&nonce=xyz"))[0] == 401      # but the token is judged first
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_json(ws)
        assert raw(daemon.port, upgrade(good))[0] == 409                         # the one place is taken
        assert raw(daemon.port, upgrade(good + "&nonce=xyz"))[0] == 400
    assert daemon.server.refused[400] >= 3 and daemon.server.refused[404] == 1


@pytest.mark.parametrize("junk", [
    b"\x00\x01\x02\x03\r\n\r\n", b"GET\r\n\r\n", b"GET //[ HTTP/9.9\r\n\r\n", b"POST /v1 HTTP/1.1\r\nHost: x\r\n\r\n",
    b"GET /v1 HTTP/1.1\r\n" + b"X: " + b"A" * 20000 + b"\r\n\r\n", b"GET /" + b"a" * 20000 + b" HTTP/1.1\r\n\r\n",
    b"GET /v1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n", b"\r\n\r\n", b"GET /v1?token=x HTTP/1.1\r\nSec-WebSocket-Key: \xff\xfe\r\n\r\n",
])
def test_a_malformed_request_never_draws_a_500_or_a_secret_and_the_daemon_carries_on(daemon, junk):
    status, body = raw(daemon.port, junk, wait=1.0)
    assert status != 500, body[:200]
    assert b"Traceback" not in body and daemon.token.encode() not in body and b"gesture_daemon" not in body
    with connect(daemon.url(), open_timeout=5) as ws:                # and it still serves the real client
        assert recv_json(ws)["type"] == "hello"


def _random_json(rng: random.Random, depth: int = 0):
    kinds = ["num", "str", "bool", "null", "big", "list", "dict"] if depth < 4 else ["num", "str", "bool", "null"]
    k = rng.choice(kinds)
    if k == "num":
        return rng.choice([0, 1, -1, 255, 256, 2**31, 2**53, 2**64, 10**40, 0.5, -1e308, 1e-320, rng.random() * 1e6, rng.randrange(-10**6, 10**6)])
    if k == "str":
        return rng.choice(["", "tick", "idle", "left", "body", "ping", "\u0000", "😀", "x" * rng.randrange(0, 200), "é", "9" * 30])
    if k == "bool":
        return rng.random() < 0.5
    if k == "null":
        return None
    if k == "big":
        return 10 ** rng.randrange(300, 400)
    if k == "list":
        return [_random_json(rng, depth + 1) for _ in range(rng.randrange(0, 12))]
    keys = ["type", "id", "t_client_ms", "mode", "pattern", "strength", "wrist", "buttons", "calibration", "rotation", "translation",
            "box", "desk_y", "keyboard", "hand_size_m", "bone_lengths_m", "depth_baseline", "watch_wrist", "left", "right", "x0", "zzz"]
    return {rng.choice(keys): _random_json(rng, depth + 1) for _ in range(rng.randrange(0, 8))}


def hostile_payloads(n: int, seed: int = 20261129) -> list:
    rng = random.Random(seed)
    types = ["ping", "check", "mode", "haptic", "watch", "calibration", "move", "click", "key", 7, None, [], {}]
    fixed = [
        "", " ", "null", "true", "0", "[]", "{}", '"x"', "{", "}", "[" * 5000, "{" * 5000, '{"type":' * 2000, "[" * 100000,
        '{"type":"ping","id":NaN,"t_client_ms":0}', '{"type":"ping","id":Infinity,"t_client_ms":-Infinity}',
        '{"type":"ping","id":' + "9" * 400 + ',"t_client_ms":0}', '{"type":"ping","id":' + "9" * 5000 + ',"t_client_ms":0}',
        '{"type":"ping","id":1e400,"t_client_ms":1e400}', '{"type":"haptic","pattern":"tick","strength":' + "9" * 400 + "}",
        '{"type":"calibration","calibration":{"rotation":[1e308,1e308,1e308,1e308,1e308,1e308,1e308,1e308,1e308],"translation":[0,0,0],'
        '"box":[1,1,1],"desk_y":0,"keyboard":null,"hand_size_m":{"left":null,"right":null}}}',
        '{"type":"calibration","calibration":{"rotation":[[1,0,0],[0,1,0],[0,0,1]],"translation":"x","box":{},"desk_y":[],"keyboard":7,"hand_size_m":[]}}',
        '{"type":"calibration","calibration":' + "[" * 2000 + "]" * 2000 + "}",
        '{"type":"watch","wrist":{"__class__":"x"},"buttons":["body"]}', '{"type":"mode","mode":["idle"]}', '{"type":["ping"]}',
        '{"type":"ping","type":"check"}', "﻿{}", '{"type":"check"}\x00', "\ud800", '{"type":"haptic","pattern":"tick","strength":1.0}',
        b"\x00\xff\xfe", b'{"type":"check"}', b"",
    ]
    out = list(fixed)
    while len(out) < n:
        roll = rng.random()
        if roll < 0.25:
            out.append("".join(chr(rng.randrange(0, 0x250)) for _ in range(rng.randrange(0, 80))))
        elif roll < 0.35:
            out.append(bytes(rng.randrange(256) for _ in range(rng.randrange(0, 64))))
        else:
            body = _random_json(rng)
            if isinstance(body, dict) and rng.random() < 0.8:
                body["type"] = rng.choice(types)
            try:
                out.append(json.dumps(body))
            except (TypeError, ValueError):
                out.append(repr(body))
    return out


def test_the_request_parser_never_raises_whatever_it_is_sent():
    payloads = hostile_payloads(6000)
    accepted = 0
    for p in payloads:
        result = F.parse_request(p)                                  # must not raise: that is the whole test
        assert result is None or isinstance(result, F.Request)
        if result is not None:
            accepted += 1
            assert result.type in F.REQUEST_TYPES
            if result.type == "ping":
                assert math.isfinite(result.id) and abs(result.id) <= 2**53 and json.dumps(result.id)
            if result.type == "haptic":
                assert result.strength is None or 1 <= result.strength <= 255
    print(f"\n{len(payloads)} hostile and random payloads: {accepted} were well-formed requests, the rest ignored, none raised")
    assert accepted < len(payloads) // 10                            # almost all of it is rubbish, and is treated as such
    assert F.parse_request('{"type":"check"}') == F.Request("check")   # and the parser still parses


def test_a_client_with_the_token_cannot_close_the_socket_with_a_bad_request(daemon):
    def sendable(p) -> bool:
        # A text frame is UTF-8. A string that is not (a lone surrogate) cannot be sent by any
        # conforming client; one that sends it anyway has its OWN connection closed by the protocol.
        if isinstance(p, bytes):
            return True
        try:
            p.encode("utf-8")
        except UnicodeEncodeError:
            return False
        return True

    payloads = [p for p in hostile_payloads(700, seed=7) if len(p) < 12000 and sendable(p)]
    with connect(daemon.url(), open_timeout=5, max_size=None) as ws:
        recv_json(ws)
        for i, p in enumerate(payloads):
            ws.send(p)
            if i % 100 == 99:
                ws.send(json.dumps({"type": "ping", "id": i, "t_client_ms": 0}))
                assert recv_until(ws, "pong", timeout=10)["id"] == i  # still there, still in order
        ws.send(json.dumps({"type": "ping", "id": -1, "t_client_ms": 0}))
        assert recv_until(ws, "pong", timeout=10)["id"] == -1
        assert recv_until(ws, "frame", timeout=5)["type"] == "frame"  # and the frames never stopped
    assert daemon.server.bad_requests == 0, "the parser let something through that then threw"
    assert daemon.server.unknown_requests > 500


def test_a_request_that_throws_while_being_acted_on_is_counted_not_fatal(daemon, capsys):
    def explode(cal):
        raise RuntimeError("perception fell over on this calibration")

    daemon.rt.pipeline.set_calibration = explode
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_json(ws)
        ws.send(json.dumps({"type": "calibration", "calibration": None}))
        ws.send(json.dumps({"type": "ping", "id": 5, "t_client_ms": 0}))
        assert recv_until(ws, "pong", timeout=5)["id"] == 5
    assert daemon.server.bad_requests == 1


def test_oversized_and_binary_frames_do_not_hurt_the_daemon(daemon):
    with connect(daemon.url(), open_timeout=5, max_size=None) as ws:
        recv_json(ws)
        ws.send(b"\x00" * 1000)
        ws.send(struct.pack("<4sI", b"SKW1", 7))
        ws.send(json.dumps({"type": "ping", "id": 1, "t_client_ms": 0}))
        assert recv_until(ws, "pong")["id"] == 1
    with connect(daemon.url(), open_timeout=5, max_size=None) as ws:  # over the 16 kB limit: THAT connection is closed ...
        recv_json(ws)
        try:
            ws.send("x" * 100_000)
            for _ in range(500):
                ws.recv(timeout=2)
        except Exception:
            pass
    with connect(daemon.url(), open_timeout=5) as ws:                 # ... and the daemon takes the next one
        assert recv_json(ws)["type"] == "hello"
