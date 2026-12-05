"""
Contract A over a real loopback socket, with a real WebSocket client (docs/13-GESTURE.md).

The daemon here is the real server, pipeline and synthetic source in this process; the client is
`websockets.sync.client`, which, like SkynetOS's main process, sends no `Origin` unless asked to.
"""
from __future__ import annotations

import json
import math
import secrets
import socket
import threading
import time

import numpy as np
import pytest
from websockets.exceptions import InvalidStatus
from websockets.sync.client import connect

from conftest import Harness, recv_json, recv_until
from gesture_daemon import __version__
from gesture_daemon import frames as F
from gesture_daemon import watch as W
from gesture_daemon.server import GestureServer, valid_token
from gesture_daemon.sources.synthetic import roll_rate


def refused(url: str, **kw) -> int:
    with pytest.raises(InvalidStatus) as err:
        with connect(url, open_timeout=5, **kw):
            pass
    return err.value.response.status_code


# --------------------------------------------------------------------------- the refusals


def test_a_missing_token_is_refused_401(daemon):
    assert refused(daemon.url(token=None)) == 401
    assert daemon.server.refused[401] == 1 and daemon.server.connections == 0


@pytest.mark.parametrize("wrong", ["0" * 32, "deadbeef", "", "x" * 32, "%00", "é"])
def test_a_wrong_token_is_refused_401(daemon, wrong):
    assert refused(f"ws://127.0.0.1:{daemon.port}/v1?token={wrong}") == 401
    assert daemon.server.connections == 0


def test_a_token_that_differs_only_in_case_or_by_one_character_is_refused(daemon):
    near = daemon.token[:-1] + ("0" if daemon.token[-1] != "0" else "1")
    assert refused(daemon.url(token=near)) == 401
    if daemon.token != daemon.token.upper():
        assert refused(daemon.url(token=daemon.token.upper())) == 401


def test_any_request_with_an_origin_is_refused_403_even_with_the_right_token(daemon):
    for origin in ("http://localhost:3000", "https://example.com", "null", "file://"):
        assert refused(daemon.url(), origin=origin) == 403
    assert refused(daemon.url(token=None), origin="http://evil.test") == 403     # and it learns nothing about the token
    assert daemon.server.refused[403] == 5 and daemon.server.refused[401] == 0
    assert daemon.server.connections == 0


def test_a_second_client_is_refused_409_and_the_place_frees_when_the_first_leaves(daemon):
    with connect(daemon.url(), open_timeout=5) as first:
        assert recv_json(first)["type"] == "hello"
        assert refused(daemon.url()) == 409
        assert recv_until(first, "frame")["type"] == "frame"       # the first client is undisturbed
    deadline = time.time() + 3
    while time.time() < deadline:
        try:
            with connect(daemon.url(), open_timeout=5) as again:
                assert recv_json(again)["type"] == "hello"
            break
        except InvalidStatus:
            time.sleep(0.05)
    else:
        pytest.fail("the place was not freed after the first client left")
    assert daemon.server.refused[409] >= 1


def test_any_other_path_is_refused_404(daemon):
    assert refused(daemon.url(path="/")) == 404
    assert refused(daemon.url(path="/v2")) == 404


def test_it_listens_on_loopback_only(daemon):
    names = [s.getsockname()[0] for s in daemon.server._server.sockets]
    assert names == ["127.0.0.1"]
    with pytest.raises(ValueError):
        GestureServer(daemon.rt, daemon.token, 0, host="0.0.0.0")
    # From this machine's LAN address the port is closed.
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))                            # no packet is sent: this only picks an interface
        lan = probe.getsockname()[0]
    except OSError:
        lan = None
    finally:
        probe.close()
    if lan and not lan.startswith("127."):
        s = socket.socket()
        s.settimeout(1.0)
        try:
            assert s.connect_ex((lan, daemon.port)) != 0, f"the daemon answered on {lan}"
        finally:
            s.close()


def test_the_token_must_be_32_hex_characters():
    assert valid_token(secrets.token_hex(16))
    for bad in ("", None, "abc", "g" * 32, secrets.token_hex(16).upper(), secrets.token_hex(17)):
        assert not valid_token(bad)
    with pytest.raises(ValueError):
        GestureServer(object(), "short", 0)


# --------------------------------------------------------------------------- the conversation


def test_hello_is_first_and_says_what_is_running(daemon):
    with connect(daemon.url(), open_timeout=5) as ws:
        hello = recv_json(ws)
        msg = F.parse_message(hello)
    assert isinstance(msg, F.DaemonHello)
    assert hello["v"] == 1 and hello["daemon"] == __version__ and hello["source"] == "synthetic"
    assert hello["model"]["name"] == "synthetic-oracle" and hello["model"]["runtime"] == "cpu" and hello["model"]["warm_ms"] > 0
    assert hello["device"]["name"] == "synthetic"
    assert abs(hello["t_wall_ms"] - time.time() * 1000) < 5000 and hello["t_mono_ns"] > 0


def test_ping_gets_a_pong_and_unknown_messages_are_counted_and_ignored(daemon):
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_json(ws)
        for junk in ('{"type":"move","dx":5,"dy":5}', '{"type":"click","button":"left"}', "not json", '{"type":"key","key":"enter"}'):
            ws.send(junk)
        ws.send(b"\x00\x01binary")
        ws.send(json.dumps({"type": "ping", "id": 41, "t_client_ms": 1234.5}))
        pong = recv_until(ws, "pong")
        assert pong["id"] == 41 and pong["t_client_ms"] == 1234.5 and isinstance(pong["t_mono_ns"], int)
        F.parse_message(pong)
        ws.send(json.dumps({"type": "haptic", "pattern": "tick"}))  # no watch: ignored
        ws.send(json.dumps({"type": "ping", "id": 42, "t_client_ms": 0}))
        assert recv_until(ws, "pong")["id"] == 42                   # still alive and in order after the junk
    assert daemon.server.unknown_requests == 5
    assert daemon.server.haptics_ignored == 1


def test_status_arrives_once_a_second_and_every_message_is_one_of_the_five(daemon):
    kinds: dict[str, int] = {}
    status_times: list[float] = []
    with connect(daemon.url(), open_timeout=5) as ws:
        t_end = time.time() + 3.4
        while time.time() < t_end:
            msg = recv_json(ws)
            F.parse_message(msg)
            kinds[msg["type"]] = kinds.get(msg["type"], 0) + 1
            if msg["type"] == "status":
                status_times.append(time.perf_counter())
    assert set(kinds) <= {"hello", "frame", "status", "check", "pong"} and kinds["hello"] == 1
    assert len(status_times) in (3, 4)
    gaps = np.diff(status_times)
    assert np.all(np.abs(gaps - 1.0) < 0.15), gaps


def test_mode_idle_slows_the_frames_and_active_restores_them(daemon):
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_until(ws, "status", timeout=5)
        ws.send(json.dumps({"type": "mode", "mode": "idle"}))
        time.sleep(0.4)
        recv_until(ws, "status", timeout=5)
        idle = 0
        while True:
            msg = recv_json(ws)
            if msg["type"] == "status":
                break
            idle += msg["type"] == "frame"
        ws.send(json.dumps({"type": "mode", "mode": "active"}))
        time.sleep(0.4)
        recv_until(ws, "status", timeout=5)
        active = 0
        while True:
            msg = recv_json(ws)
            if msg["type"] == "status":
                break
            active += msg["type"] == "frame"
    assert 27 <= idle <= 33 and 54 <= active <= 66, (idle, active)      # idle still speaks: 30 a second, not 5


def test_a_pushed_calibration_turns_the_frames_to_desk_and_null_turns_them_back(daemon):
    r = [1, 0, 0, 0, -1, 0, 0, 0, -1]
    cal = {"rotation": r, "translation": [-0.10, 0.05, 0.55], "box": [0.25, 0.18, 0.15], "desk_y": -0.2,
           "keyboard": {"x0": -0.2, "x1": 0.2, "z0": 0.0, "z1": 0.15}, "hand_size_m": {"left": 0.185, "right": 0.19}}
    with connect(daemon.url(), open_timeout=5) as ws:
        assert recv_until(ws, "frame")["frame"] == "camera"
        ws.send(json.dumps({"type": "calibration", "calibration": cal}))
        deadline = time.time() + 3
        desk = None
        while time.time() < deadline:
            msg = recv_until(ws, "frame")
            if msg["frame"] == "desk":
                desk = msg
                break
        assert desk is not None and abs(desk["hands"][0]["palm"][2]) < 0.15
        ws.send(json.dumps({"type": "calibration", "calibration": dict(cal, rotation=[2, 0, 0, 0, 1, 0, 0, 0, 1])}))
        time.sleep(0.2)                                             # not a rotation: counted, ignored, still desk
        assert recv_until(ws, "frame")["frame"] == "desk"
        statuses = [recv_until(ws, "status") for _ in range(2)]
        assert statuses[-1]["depth_valid_share"] is not None and 0.5 < statuses[-1]["depth_valid_share"] <= 1.0
        ws.send(json.dumps({"type": "calibration", "calibration": None}))
        deadline = time.time() + 3
        while time.time() < deadline and recv_until(ws, "frame")["frame"] != "camera":
            pass
        assert recv_until(ws, "frame")["frame"] == "camera"
    assert daemon.server.unknown_requests == 1


def test_a_check_that_raises_is_answered_at_once_with_what_raised_not_left_to_main_to_wait_out(daemon, monkeypatch):
    from gesture_daemon import check as C

    def boom(rt, measure_s=1.0):
        raise KeyError("step_ms")

    monkeypatch.setattr(C, "run_check", boom)
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_json(ws)
        t0 = time.perf_counter()
        ws.send(json.dumps({"type": "check"}))
        msg = F.parse_message(recv_until(ws, "check", timeout=5))
        took = time.perf_counter() - t0
    assert took < 2.0
    assert [(ln.n, ln.id, ln.state) for ln in msg.lines] == [(1, "sidecar", "fail")]
    assert "KeyError" in msg.lines[0].value and "step_ms" in msg.lines[0].value
    assert msg.lines[0].say == "The daemon's systems check stopped with an error. Check again; if it repeats, the daemon's log has it"


def test_a_check_whose_answer_is_too_big_to_send_is_still_answered(daemon, monkeypatch):
    from gesture_daemon import check as C

    # Eight lines of non-ASCII words cut to MAX_CHECK_TEXT: JSON writes each character as six bytes.
    huge = F.DaemonCheck([F.CheckLine(n, cid, "pass", "é" * 5000) for n, cid in enumerate(F.CHECK_IDS[:8], start=1)], 1.0)
    monkeypatch.setattr(C, "run_check", lambda rt, measure_s=1.0: huge)
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_json(ws)
        ws.send(json.dumps({"type": "check"}))
        msg = F.parse_message(recv_until(ws, "check", timeout=5))
    assert [(ln.n, ln.state) for ln in msg.lines] == [(1, "fail")]
    assert "over the 32768-byte cap" in msg.lines[0].value


def test_check_request_is_answered_with_lines_1_to_8_measured_in_that_second(daemon):
    with connect(daemon.url(), open_timeout=5) as ws:
        recv_json(ws)
        t0 = time.perf_counter()
        ws.send(json.dumps({"type": "check"}))
        check = recv_until(ws, "check", timeout=10)
        took = time.perf_counter() - t0
    msg = F.parse_message(check)
    assert [ln.n for ln in msg.lines] == list(range(1, 9))
    by = {ln.id: ln for ln in msg.lines}
    assert by["sidecar"].state == "pass" and __version__ in by["sidecar"].value
    assert by["camera-link"].state == "skip" and "synthetic" in by["camera-link"].value
    assert by["camera-streams"].state == "pass" and "of 60" in by["camera-streams"].value
    assert by["depth-quality"].state == "skip" and "% of the frame has depth" in by["depth-quality"].value
    assert by["camera-moved"].state == "skip" and "gravity (" in by["camera-moved"].value
    assert by["model"].state == "pass" and "CPU" in by["model"].value and "ms" in by["model"].value
    assert by["watch-link"].state == "skip" and by["watch-clock"].state == "skip"
    assert all(ln.value for ln in msg.lines)
    assert 900 <= msg.took_ms <= 5000 and took < 5.0               # under five seconds, and it did measure for one
    print("\n" + "\n".join(f"  [{ln.state}] {ln.n} {ln.id}: {ln.value}" for ln in msg.lines) + f"\n  took {msg.took_ms:.0f} ms")


# --------------------------------------------------------------------------- the full run, measured


def test_full_synthetic_run_through_the_server_with_a_real_client(daemon):
    """
    Five seconds of the whole path: synthetic source -> capture thread -> oracle lift -> ids ->
    encode -> WebSocket -> a real client. Prints what was measured.
    """
    frames: list[dict] = []
    arrivals: list[float] = []
    statuses: list[dict] = []
    with connect(daemon.url(), open_timeout=5) as ws:
        assert recv_json(ws)["type"] == "hello"
        recv_until(ws, "status")                                    # start on a status boundary
        t_end = time.perf_counter() + 5.0
        while time.perf_counter() < t_end:
            msg = recv_json(ws)
            if msg["type"] == "frame":
                frames.append(msg)
                arrivals.append(time.perf_counter())
            elif msg["type"] == "status":
                statuses.append(msg)
    for f in frames[::10]:
        F.parse_message(f)
    seqs = [f["seq"] for f in frames]
    gaps = sum(b - a - 1 for a, b in zip(seqs, seqs[1:]))
    client_fps = (len(arrivals) - 1) / (arrivals[-1] - arrivals[0])
    capture_fps = (len(frames) - 1) * 1e9 / (frames[-1]["t_capture_ns"] - frames[0]["t_capture_ns"])
    emit_ms = np.array([(f["t_emit_ns"] - f["t_capture_ns"]) / 1e6 for f in frames])
    p50 = float(np.median([s["pipeline_ms_p50"] for s in statuses]))
    p95 = float(np.max([s["pipeline_ms_p95"] for s in statuses]))
    infer = float(np.median([s["infer_ms_p50"] for s in statuses]))
    size = np.mean([len(json.dumps(f, separators=(",", ":"))) for f in frames])
    hands = [len(f["hands"]) for f in frames]
    print(f"\nFULL SYNTHETIC RUN, {len(frames)} frames in {arrivals[-1] - arrivals[0]:.2f} s:"
          f"\n  fps at the client {client_fps:.2f}; fps from capture stamps {capture_fps:.2f}; daemon-reported fps {frames[-1]['fps']:.2f} (nominal 60)"
          f"\n  status fps_color {np.mean([s['fps_color'] for s in statuses]):.2f}, fps_depth {np.mean([s['fps_depth'] for s in statuses]):.2f}"
          f"\n  capture -> socket write: p50 {p50:.3f} ms (median of {len(statuses)} status seconds), p95 {p95:.3f} ms (worst second)"
          f"\n  capture -> encoded (t_emit - t_capture): p50 {np.percentile(emit_ms, 50):.3f} ms, p95 {np.percentile(emit_ms, 95):.3f} ms, max {emit_ms.max():.3f} ms"
          f"\n  oracle 'inference' p50 {infer:.3f} ms; seq gaps {gaps}; dropped_total {statuses[-1]['dropped_total']}"
          f"\n  frame size {size:.0f} bytes mean; hands per frame min {min(hands)} max {max(hands)}")
    assert len(statuses) in (4, 5, 6)
    assert abs(client_fps - 60.0) < 3.0 and abs(capture_fps - 60.0) < 3.0
    assert all(abs(s["fps_color"] - 60.0) < 3.0 and abs(s["fps_depth"] - 60.0) < 3.0 for s in statuses)
    assert gaps == 0 and statuses[-1]["dropped_total"] == 0
    assert seqs == list(range(seqs[0], seqs[0] + len(seqs)))
    assert 0 < p50 < 10.0 and p95 < 25.0                             # the daemon's share of the 60 ms budget is "lift and socket 3"
    assert all(f["t_emit_ns"] >= f["t_capture_ns"] for f in frames)
    assert max(hands) == 2 and min(hands) >= 1                       # the left hand comes and goes on the script
    right_ids = {h["id"] for f in frames for h in f["hands"] if h["side"] == "right"}
    assert len(right_ids) == 1
    for f in frames[::15]:
        for h in f["hands"]:
            assert 0.17 < h["size_m"] < 0.21 and 0.4 < h["palm"][2] < 0.7 and h["watch"] is False
    assert all(s["watch"] is None and s["gravity"] is not None and s["depth_valid_share"] is None for s in statuses)


# --------------------------------------------------------------------------- with a (simulated) watch


class SimWatch(threading.Thread):
    """
    A stand-in for the Wear OS streamer on 127.0.0.1: signs with the pairing key, sends gyro samples
    that follow the synthetic RIGHT hand's scripted roll, `delay_ms` late, and answers pings.
    """

    RATE = 100.0
    BATCH = 5

    def __init__(self, key: bytes, port: int, source, delay_ms: float) -> None:
        super().__init__(daemon=True)
        self.key, self.source, self.delay_ms = key, source, delay_ms
        self.dest = ("127.0.0.1", port)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.settimeout(0.002)
        self.stop = threading.Event()
        self.haptics: list[W.Packet] = []
        self.seq = 0
        # The watch's own clock: an arbitrary epoch, nothing like the daemon's.
        self.epoch = 777_000_000_000 - time.perf_counter_ns()

    def now_ns(self) -> int:
        """
        The watch's clock when a datagram LEFT the watch. The network is modelled as taking
        `delay_ms`: a datagram this thread puts on the wire now is one the watch sent that long ago.
        Every datagram is stamped this way, so the link's lag is one constant, as a real link's floor is.
        """
        return time.perf_counter_ns() + self.epoch - int(self.delay_ms * 1e6)

    def next_seq(self) -> int:
        self.seq += 1
        return self.seq

    def run(self) -> None:
        hello = json.dumps({"model": "SIM-WATCH", "sdk": 36, "app": "0.1.0", "sensors": {"accel": None, "gyro": None, "grv": None}})
        self.sock.sendto(W.encode_json(self.key, W.KIND_HELLO, self.next_seq(), self.now_ns(), hello), self.dest)
        status = json.dumps({"battery": 73, "charging": False, "rate": {"accel": 0.0, "gyro": self.RATE, "grv": 0.0},
                             "rssi": -48, "screen": "off", "dropped": 0})
        self.sock.sendto(W.encode_json(self.key, W.KIND_STATUS, self.next_seq(), self.now_ns(), status), self.dest)
        script_t0 = None
        n = 0
        while not self.stop.is_set():
            self._answer()
            if self.source._t0 is None:
                continue
            if script_t0 is None:
                script_t0 = self.source._t0                          # perf_counter seconds at script time 0
                n = int((time.perf_counter() - script_t0) * self.RATE)
            # Samples are made at their true time, leave the watch at once, and arrive `delay_ms` later.
            due = script_t0 + (n + self.BATCH - 1) / self.RATE + self.delay_ms / 1000.0
            if time.perf_counter() < due:
                continue
            samples = []
            for i in range(n, n + self.BATCH):
                ts = i / self.RATE
                wx, wy, wz = self.source.angular_velocity(ts)
                samples.append(W.Sample(W.SENSOR_GYRO, 3, int((script_t0 + ts) * 1e9) + self.epoch, wx, wy, wz, 0.0))
            n += self.BATCH
            self.sock.sendto(W.encode_samples(self.key, self.next_seq(), max(self.now_ns(), samples[-1].t_ns), samples), self.dest)
        self.sock.close()

    def _answer(self) -> None:
        """Wait up to 2 ms for a datagram from the PC: note a haptic, answer a ping."""
        try:
            data, _ = self.sock.recvfrom(2048)
        except (socket.timeout, OSError):
            return
        try:
            pkt = W.decode(self.key, data)
        except W.PacketError:
            return
        if pkt.kind == W.KIND_HAPTIC:
            self.haptics.append(pkt)
        elif pkt.kind == W.KIND_PING:
            now = self.now_ns()
            self.sock.sendto(W.encode_pong(self.key, self.next_seq(), now, pkt.id, now), self.dest)


def test_watch_block_delay_and_watch_hand_over_real_udp_and_the_real_socket():
    """
    The synthetic right hand rolls on its script; a simulated watch streams that same roll 60 ms
    late over real UDP. The daemon must fill `watch`, find the delay, and mark the RIGHT hand as the
    watch hand, by correlation alone.
    """
    key = secrets.token_bytes(16)
    injected_ms = 60.0
    h = Harness(watch_key_hex=key.hex())
    sim = SimWatch(key, h.rt.watch.port, h.source, injected_ms)
    try:
        sim.start()
        seen_watch_hand: set[tuple[str, bool]] = set()
        last_status = None
        last_frame = None
        with connect(h.url(), open_timeout=5) as ws:
            recv_json(ws)
            t_end = time.time() + 9.0
            sent_haptic = False
            while time.time() < t_end:
                msg = recv_json(ws)
                if msg["type"] == "frame" and msg["watch"] is not None:
                    last_frame = msg
                    if time.time() > t_end - 2.0:
                        for hand in msg["hands"]:
                            seen_watch_hand.add((hand["side"], hand["watch"]))
                    if not sent_haptic:
                        ws.send(json.dumps({"type": "haptic", "pattern": "tick", "strength": 201}))
                        ws.send(json.dumps({"type": "watch", "wrist": "right", "buttons": "body"}))
                        sent_haptic = True
                elif msg["type"] == "status" and msg["watch"] is not None:
                    last_status = msg
            ws.send(json.dumps({"type": "check"}))
            check = F.parse_message(recv_until(ws, "check", timeout=10))
    finally:
        sim.stop.set()
        sim.join(timeout=2)
        h.close()
    assert last_frame is not None and last_status is not None, "the watch block never appeared"
    F.parse_message(last_frame)
    w = last_frame["watch"]
    sw = last_status["watch"]
    tracker = h.rt.watch.tracker
    # What the camera and the watch each call "now" differ by the camera's own lag too: the oracle
    # stamps a frame the moment it is rendered, so here the camera's lag is ~0 and the delay is the injected one.
    print(f"\nWATCH OVER UDP: injected {injected_ms:.1f} ms -> delay_ms {sw['delay_ms']:.2f}, jitter {sw['delay_jitter_ms']:.2f} ms, "
          f"{tracker.count} estimates, peak {tracker.last.peak:.3f}; rate {sw['rate_hz']:.1f} Hz (sent at 100); "
          f"battery {sw['battery']}; lost {sw['lost']}; ping round trip {h.rt.watch.link.rtt_ms()}")
    assert sw["battery"] == 73 and w["battery"] == 73 and w["pinch_p"] is None
    assert abs(sw["rate_hz"] - 100.0) <= 10.0
    assert abs(sw["delay_ms"] - injected_ms) <= 15.0, "the link delay was not recovered within 15 ms"
    assert w["delay_ms"] == pytest.approx(sw["delay_ms"], abs=20.0)
    assert 0.0 <= w["energy"] <= 1.0 and len(w["gyro"]) == 3 and w["quat"] == [0.0, 0.0, 0.0, 1.0]
    assert abs(math.hypot(*w["gyro"])) <= abs(roll_rate(0.0)) + 0.01
    assert ("right", True) in seen_watch_hand and ("right", False) not in seen_watch_hand
    assert ("left", True) not in seen_watch_hand                     # never the other hand
    assert len(sim.haptics) == 1 and sim.haptics[0].pattern == 1     # the tick reached the wrist
    assert sim.haptics[0].amplitude == 201 and sim.haptics[0].ms == 20   # at the strength asked for
    assert h.rt.pipeline.watch_worn == ("right", "body")             # and the `watch` request was stored
    by = {ln.id: ln for ln in check.lines}
    assert by["watch-link"].state == "pass" and "SIM-WATCH" in by["watch-link"].value and "battery 73" in by["watch-link"].value
    assert by["watch-clock"].state in ("pass", "skip") and "link delay" in by["watch-clock"].value
    print(f"  [{by['watch-link'].state}] 7 {by['watch-link'].value}\n  [{by['watch-clock'].state}] 8 {by['watch-clock'].value}")
