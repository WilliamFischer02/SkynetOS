"""
The watch receiver's four gates, the link's bookkeeping, and the delay estimator.

Every datagram here is signed by this test with a throwaway key. No watch is involved, and nothing
is sent anywhere but 127.0.0.1.
"""
from __future__ import annotations

import json
import math
import socket
import time

import numpy as np
import pytest

from conftest import free_udp_port
from gesture_daemon import clock
from gesture_daemon import watch as W
from gesture_daemon.sources.synthetic import hand_pose, roll_rate

KEY = bytes(range(16, 32))
WATCH = ("192.168.1.77", 51000)


def gyro_packet(seq: int, t_send_ns: int, n: int = 10, rate_hz: float = 100.0, value: float = 0.5) -> bytes:
    step = int(1e9 / rate_hz)
    samples = [W.Sample(W.SENSOR_GYRO, 3, t_send_ns - (n - 1 - i) * step, value, 0.0, 0.0, 0.0) for i in range(n)]
    return W.encode_samples(KEY, seq, t_send_ns, samples)


# --------------------------------------------------------------------------- the gates


def test_a_verified_datagram_is_parsed_and_teaches_the_address():
    link = W.WatchLink(KEY)
    assert link.handle_datagram(gyro_packet(1, 5_000_000_000), WATCH, 9_000_000_000) == []
    assert link.address == WATCH and link.counters.accepted == 1 and link.counters.dropped() == 0
    t, mag = link.gyro_series(0)
    assert len(t) == 10 and np.allclose(mag, 0.5)
    assert np.all(np.diff(t) == 10_000_000)                       # the samples keep their own spacing
    assert t[-1] == 9_000_000_000                                  # the newest sample lands at the arrival stamp


def test_a_bad_tag_is_dropped():
    link = W.WatchLink(KEY)
    good = bytearray(gyro_packet(1, 5_000_000_000))
    good[-1] ^= 0x01
    assert link.handle_datagram(bytes(good), WATCH, 1) == []
    body = bytearray(gyro_packet(1, 5_000_000_000))
    body[40] ^= 0xFF                                               # a sample changed after signing
    assert link.handle_datagram(bytes(body), WATCH, 2) == []
    wrong_key = W.encode_samples(bytes(16), 1, 5_000_000_000, [W.Sample(2, 3, 1, 0.0, 0.0, 0.0, 0.0)])
    assert link.handle_datagram(wrong_key, WATCH, 3) == []
    assert link.counters.bad_tag == 3 and link.counters.accepted == 0 and link.address is None


def test_a_replayed_or_older_seq_is_dropped():
    link = W.WatchLink(KEY)
    first = gyro_packet(10, 5_000_000_000)
    link.handle_datagram(first, WATCH, 1_000)
    link.handle_datagram(first, WATCH, 2_000)                      # the same datagram again
    link.handle_datagram(gyro_packet(9, 5_100_000_000), WATCH, 3_000)   # an older one
    assert link.counters.accepted == 1 and link.counters.replayed == 2
    link.handle_datagram(gyro_packet(11, 5_200_000_000), WATCH, 4_000)
    assert link.counters.accepted == 2


def test_seq_wraps_as_an_unsigned_32_bit_serial():
    assert W.seq_advances(1, None) and W.seq_advances(2, 1) and not W.seq_advances(1, 1) and not W.seq_advances(1, 2)
    assert W.seq_advances(0, 0xFFFFFFFF) and W.seq_advances(5, 0xFFFFFFF0)
    assert not W.seq_advances(0xFFFFFFFF, 0)
    link = W.WatchLink(KEY)
    link.handle_datagram(gyro_packet(0xFFFFFFFF, 5_000_000_000), WATCH, 1_000)
    link.handle_datagram(gyro_packet(0, 5_100_000_000), WATCH, 2_000)
    assert link.counters.accepted == 2 and link.counters.lost == 0


def test_a_source_that_is_not_on_the_private_lan_is_dropped_even_when_it_verifies():
    for host in ("8.8.8.8", "203.0.113.9", "127.0.0.1", "100.64.0.1", "2001:db8::1", "not-an-address"):
        link = W.WatchLink(KEY)
        assert link.handle_datagram(gyro_packet(1, 5_000_000_000), (host, 4000), 1) == []
        assert link.counters.not_lan == 1 and link.address is None, host
    for host in ("192.168.0.4", "10.1.2.3", "172.16.5.5", "172.31.255.1", "169.254.10.10", "fe80::1", "fd12:3456::1"):
        assert W.is_private_lan(host), host
    assert not W.is_private_lan("172.32.0.1") and not W.is_private_lan("192.169.0.1")


def test_only_the_learned_address_is_listened_to_afterwards():
    link = W.WatchLink(KEY)
    link.handle_datagram(gyro_packet(1, 5_000_000_000), WATCH, 1_000)
    other = ("192.168.1.78", 51000)                                # verifies, advances, wrong address
    assert link.handle_datagram(gyro_packet(2, 5_100_000_000), other, 2_000) == []
    other_port = (WATCH[0], 51001)
    assert link.handle_datagram(gyro_packet(3, 5_200_000_000), other_port, 3_000) == []
    assert link.counters.wrong_source == 2 and link.address == WATCH and link.counters.accepted == 1


def test_lost_datagrams_are_counted_from_gaps_in_seq():
    link = W.WatchLink(KEY)
    for i, seq in enumerate((1, 2, 5, 6, 10)):
        link.handle_datagram(gyro_packet(seq, 5_000_000_000 + i * 100_000_000), WATCH, 1_000 + i)
    assert link.counters.lost == 2 + 3


def test_malformed_but_signed_datagrams_are_dropped():
    link = W.WatchLink(KEY)
    bad_sensor = W._seal(KEY, W.KIND_SAMPLES, 1, 1, 5, W.SAMPLE.pack(9, 3, 0, 1, 0.0, 0.0, 0.0, 0.0))
    bad_count = W._seal(KEY, W.KIND_SAMPLES, 2, 2, 5, W.SAMPLE.pack(2, 3, 0, 1, 0.0, 0.0, 0.0, 0.0))
    bad_json = W._seal(KEY, W.KIND_STATUS, 0, 3, 5, b"{not json")
    bad_kind = W._seal(KEY, 99, 0, 4, 5, b"")
    flags = W.HEADER.pack(W.MAGIC, W.KIND_STATUS, 1, 0, 5, 0, 5) + b"{}"
    for data in (bad_sensor, bad_count, bad_json, bad_kind, flags + W.make_tag(KEY, flags), b"SKW1", b""):
        assert link.handle_datagram(data, WATCH, 1) == []
    assert link.counters.accepted == 0 and link.address is None
    with pytest.raises(W.PacketError):
        W.decode(KEY, b"\x00" * 1300)                              # longer than one datagram may be


def test_status_and_hello_are_kept_and_a_hello_is_answered_with_a_ping():
    link = W.WatchLink(KEY)
    hello = json.dumps({"model": "SIM", "sdk": 36, "app": "0.1.0", "sensors": {"accel": None, "gyro": None, "grv": None}})
    replies = link.handle_datagram(W.encode_json(KEY, W.KIND_HELLO, 1, 5, hello), WATCH, 1_000)
    assert len(replies) == 1
    ping = W.decode(KEY, replies[0])
    assert ping.kind == W.KIND_PING and ping.t_send_ns == 1_000
    status = json.dumps({"battery": 64, "charging": False, "rate": {"accel": 100.0, "gyro": 100.0, "grv": 50.0},
                         "rssi": -50, "screen": "off", "dropped": 0})
    link.handle_datagram(W.encode_json(KEY, W.KIND_STATUS, 2, 6, status), WATCH, 2_000)
    assert link.battery == 64.0 and link.hello["model"] == "SIM"
    # The pong measures the link: 30 ms round trip.
    link.handle_datagram(W.encode_pong(KEY, 3, 7, ping.id, 123), WATCH, 1_000 + 30_000_000)
    assert link.rtt_ms() == pytest.approx(30.0)


def test_haptic_and_ping_go_nowhere_until_a_watch_has_been_heard():
    link = W.WatchLink(KEY)
    assert link.make_haptic("tick", 1) is None and link.make_ping(1) is None
    link.handle_datagram(gyro_packet(1, 5_000_000_000), WATCH, 1_000)
    tick = W.decode(KEY, link.make_haptic("tick", 2_000))
    assert (tick.kind, tick.pattern, tick.amplitude, tick.ms) == (W.KIND_HAPTIC, 1, 128, 20)
    long = W.decode(KEY, link.make_haptic("long", 3_000))
    assert (long.pattern, long.ms) == (3, 400) and long.seq == tick.seq + 1
    assert link.make_haptic("buzz", 4_000) is None


def test_the_sample_rate_is_what_arrived_in_the_last_second():
    link = W.WatchLink(KEY)
    base = 10_000_000_000
    for i in range(30):                                            # 3 s of 100 Hz in datagrams of 10
        t = base + i * 100_000_000
        link.handle_datagram(gyro_packet(i + 1, t), WATCH, t)
    now = base + 29 * 100_000_000
    assert link.rate_hz(now) == pytest.approx(100.0, abs=10.0)
    assert link.streaming(now) and not link.streaming(now + 3_000_000_000)
    assert link.newest()["energy"] == pytest.approx(0.5 / W.ENERGY_FULL_RAD_S, abs=1e-6)


def test_arrival_jitter_does_not_smear_the_samples():
    """Datagrams that queue in the network arrive late; the samples inside keep their true spacing."""
    link = W.WatchLink(KEY)
    rng = np.random.default_rng(3)
    base = 20_000_000_000
    for i in range(50):
        t_send = 1_000_000_000 + i * 100_000_000
        jitter = 0 if i % 7 == 0 else int(rng.uniform(0, 25e6))    # some arrive on time, most are late
        link.handle_datagram(gyro_packet(i + 1, t_send), WATCH, base + i * 100_000_000 + jitter)
    t, _ = link.gyro_series(0)
    steps = np.diff(t[100:])
    assert np.all(steps == 10_000_000)


# --------------------------------------------------------------------------- the delay estimator


def smooth_motion(t: np.ndarray, seed: int = 1) -> np.ndarray:
    """An angular-speed trace like a wrist turning back and forth, with no single period to alias on."""
    rng = np.random.default_rng(seed)
    w = np.zeros_like(t)
    for f in (0.43, 0.71, 1.17, 1.9, 2.6):
        w += rng.uniform(0.4, 1.2) * np.sin(2 * math.pi * f * t + rng.uniform(0, 2 * math.pi))
    return np.abs(w)


#: The estimator is asked to find an injected delay to within this.
TOLERANCE_MS = 5.0


@pytest.mark.parametrize("delay_ms", [85.0, 12.5, 0.0, -40.0, 163.0, 240.0])
def test_the_estimator_recovers_a_known_injected_delay(delay_ms):
    rng = np.random.default_rng(7)
    cam_t = np.arange(0.0, 6.0, 1 / 60.0) + rng.normal(0, 0.0004, 360)          # 60 fps with a little timing noise
    cam_w = smooth_motion(cam_t) + rng.normal(0, 0.08, cam_t.size)              # landmark jitter
    watch_t = np.arange(-0.5, 6.5, 1 / 100.0)
    watch_w = smooth_motion(watch_t - delay_ms / 1000.0) + rng.normal(0, 0.02, watch_t.size)
    est = W.estimate_delay(cam_t, cam_w, watch_t, watch_w)
    assert est is not None and est.peak > 0.9
    print(f"\ninjected {delay_ms:+.1f} ms -> estimated {est.delay_ms:+.2f} ms (error {est.delay_ms - delay_ms:+.2f}, peak {est.peak:.3f})")
    assert abs(est.delay_ms - delay_ms) <= TOLERANCE_MS


def test_the_estimator_says_nothing_about_a_still_hand_or_too_little_data():
    t = np.arange(0.0, 6.0, 1 / 60.0)
    still = np.full_like(t, 0.02)
    wt = np.arange(-0.5, 6.5, 0.01)
    assert W.estimate_delay(t, still, wt, np.full_like(wt, 0.02)) is None
    assert W.estimate_delay(t[:30], smooth_motion(t[:30]), wt[:60], smooth_motion(wt[:60])) is None
    assert W.estimate_delay(np.zeros(0), np.zeros(0), wt, smooth_motion(wt)) is None


def test_palm_angular_speed_matches_the_scripted_roll():
    """The camera side of the correlation: orientation from landmarks 0, 5, 17, differenced."""
    fps = 60.0
    speeds, truth = [], []
    prev = None
    for k in range(120):
        t = k / fps
        joints, _ = hand_pose("right", t)
        r = W.palm_frames(joints)
        if prev is not None:
            speeds.append(W.angular_speed(prev, r, 1 / fps))
            truth.append(abs(roll_rate(t - 0.5 / fps)))
        prev = r
    assert np.max(np.abs(np.array(speeds) - np.array(truth))) < 0.02       # rad/s


def _feed(tracker: W.DelayTracker, link: W.WatchLink, delay_ms: float, follow: int, seconds: float = 8.0,
          tx_jitter_ms: float = 0.0) -> None:
    """Two tracked hands for `seconds`; the watch's gyro follows hand `follow`, arriving `delay_ms` late."""
    rng = np.random.default_rng(11)
    fps, rate = 60.0, 100.0
    motion = {1: lambda t: smooth_motion(np.asarray([t]), seed=1)[0], 2: lambda t: smooth_motion(np.asarray([t]), seed=2)[0]}
    angle = {1: 0.0, 2: 0.0}
    next_tx, seq, next_eval = 0.1, 0, 1.0
    pending: list[W.Sample] = []
    sample_i = 0
    base = 50_000_000_000
    for k in range(int(seconds * fps)):
        t = k / fps
        # the watch: samples every 10 ms, sent in datagrams every 100 ms, stamped `delay_ms` late on arrival
        while sample_i / rate <= t:
            ts = sample_i / rate
            pending.append(W.Sample(W.SENSOR_GYRO, 3, int(ts * 1e9), float(motion[follow](ts)), 0.0, 0.0, 0.0))
            sample_i += 1
        if t >= next_tx and pending:
            seq += 1
            t_send = pending[-1].t_ns
            arrive = base + t_send + int(delay_ms * 1e6) + int(rng.uniform(0, tx_jitter_ms) * 1e6)
            link.handle_datagram(W.encode_samples(KEY, seq, t_send, pending[:40]), WATCH, arrive)
            pending = pending[40:]
            next_tx += 0.1
        # the camera: each hand turns about its forearm axis at its own scripted speed
        for hid in (1, 2):
            # Midpoint rule: the turn made over the last frame period is the speed at the middle of
            # it. (Using the speed at the END of the period would shift the camera trace by half a
            # frame, 8.3 ms, and the tracker would faithfully report that as extra delay.)
            angle[hid] += motion[hid](t - 0.5 / fps) / fps
            c, s = math.cos(angle[hid]), math.sin(angle[hid])
            rot = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
            joints = (hand_pose("right", 0.0)[0] - hand_pose("right", 0.0)[0][0]) @ rot.T
            joints += rng.normal(0, 0.0003, joints.shape)          # 0.3 mm of landmark noise
            tracker.add_camera(hid, base + int(t * 1e9), joints)
        if t >= next_eval:
            tracker.update(base + int(t * 1e9), link)
            next_eval += 1.0


@pytest.mark.parametrize("follow", [1, 2])
def test_the_tracker_finds_the_delay_and_which_hand_wears_the_watch(follow):
    tracker, link = W.DelayTracker(), W.WatchLink(KEY)
    _feed(tracker, link, delay_ms=70.0, follow=follow, tx_jitter_ms=12.0)
    assert tracker.watch_hand == follow                            # by correlation, never by a left/right label
    assert tracker.count >= 3 and tracker.stable
    print(f"\nwatch on hand {follow}: delay {tracker.delay_ms:.2f} ms (injected 70.0), jitter {tracker.jitter_ms:.2f} ms, "
          f"{tracker.count} estimates, last peak {tracker.last.peak:.3f}")
    assert abs(tracker.delay_ms - 70.0) <= 2 * TOLERANCE_MS
    assert tracker.jitter_ms <= W.DelayTracker.STABLE_JITTER_MS


def test_the_tracker_claims_nothing_when_no_hand_follows_the_watch():
    tracker, link = W.DelayTracker(), W.WatchLink(KEY)
    rng = np.random.default_rng(5)
    base = 50_000_000_000
    for i in range(80):                                            # a watch moving on its own, off camera
        t_send = i * 100_000_000
        samples = [W.Sample(2, 3, t_send - (9 - j) * 10_000_000, float(smooth_motion(np.asarray([(t_send / 1e9) - (9 - j) * 0.01]), seed=9)[0]),
                            0.0, 0.0, 0.0) for j in range(10)]
        link.handle_datagram(W.encode_samples(KEY, i + 1, t_send, samples), WATCH, base + t_send)
    still = hand_pose("right", 0.0)[0]
    for k in range(480):
        tracker.add_camera(1, base + int(k / 60 * 1e9), still + rng.normal(0, 0.0003, still.shape))
        if k % 60 == 59:
            tracker.update(base + int(k / 60 * 1e9), link)
    assert tracker.watch_hand is None and tracker.delay_ms is None and not tracker.stable


# --------------------------------------------------------------------------- real UDP, on loopback


def test_receiver_over_real_udp_learns_the_address_pings_it_and_delivers_a_haptic():
    recv = W.WatchReceiver(KEY, free_udp_port(), host="127.0.0.1", allow_loopback=True)
    recv.start()
    watch = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    watch.bind(("127.0.0.1", 0))
    watch.settimeout(2.0)
    try:
        assert recv.haptic("tick") is False                        # no watch yet: ignored, not queued
        hello = json.dumps({"model": "SIM-WATCH", "sdk": 36, "app": "0.1.0", "sensors": {"accel": None, "gyro": None, "grv": None}})
        watch.sendto(W.encode_json(KEY, W.KIND_HELLO, 1, 1_000, hello), ("127.0.0.1", recv.port))
        data, _ = watch.recvfrom(2048)                             # the hello is answered
        ping = W.decode(KEY, data)
        assert ping.kind == W.KIND_PING
        watch.sendto(W.encode_pong(KEY, 2, 2_000, ping.id, 2_000), ("127.0.0.1", recv.port))
        watch.sendto(gyro_packet(3, 3_000_000_000), ("127.0.0.1", recv.port))
        deadline = time.time() + 2.0
        while time.time() < deadline and (recv.link.rtt_ms() is None or recv.link.counters.accepted < 3):
            time.sleep(0.01)
        assert recv.link.address == watch.getsockname()
        assert recv.link.rtt_ms() is not None and recv.link.rtt_ms() < 250
        assert recv.link.rate_hz(clock.now_ns()) == 10.0
        assert recv.haptic("double") is True
        got = None
        for _ in range(5):                                         # a 1 Hz ping may arrive first
            pkt = W.decode(KEY, watch.recvfrom(2048)[0])
            if pkt.kind == W.KIND_HAPTIC:
                got = pkt
                break
        assert got is not None and (got.pattern, got.amplitude, got.ms) == (2, 200, 40)
        # An unsigned datagram from the same address changes nothing.
        watch.sendto(b"SKW1" + b"\x00" * 40, ("127.0.0.1", recv.port))
        time.sleep(0.1)
        assert recv.link.counters.bad_tag == 1 and recv.link.counters.accepted == 3
    finally:
        watch.close()
        recv.close()


def test_receiver_refuses_loopback_unless_a_test_asks_for_it():
    recv = W.WatchReceiver(KEY, free_udp_port(), host="127.0.0.1")
    recv.start()
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.sendto(gyro_packet(1, 1_000_000_000), ("127.0.0.1", recv.port))
        deadline = time.time() + 2.0
        while time.time() < deadline and recv.link.counters.not_lan == 0:
            time.sleep(0.01)
        assert recv.link.counters.not_lan == 1 and recv.link.address is None
    finally:
        s.close()
        recv.close()
