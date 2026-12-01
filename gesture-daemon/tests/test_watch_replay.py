"""
Replay across restarts (docs/13 § Contract B): the watch never restarts its `seq` for a key, and
the daemon keeps each key's high-water mark on disk, so a recording replayed at a freshly started
daemon is dropped like any other replay.

"Yesterday's datagrams" here are datagrams this test signed and a first receiver accepted. The
second receiver is a NEW object, as a restarted daemon would make: nothing is carried over in
memory. Only the file is.
"""
from __future__ import annotations

import json
import socket
import time

from conftest import free_udp_port
from gesture_daemon import watch as W

KEY = bytes(range(32, 48))
OTHER_KEY = bytes(range(64, 80))
WATCH = ("192.168.1.77", 51000)


def datagram(seq: int, key: bytes = KEY) -> bytes:
    t = 5_000_000_000 + seq * 20_000_000
    return W.encode_samples(key, seq, t, [W.Sample(W.SENSOR_GYRO, 3, t, 0.25, 0.0, 0.0, 0.0)])


def test_yesterdays_datagrams_are_dropped_by_a_restarted_link_and_the_next_real_one_is_accepted(tmp_path):
    path = tmp_path / "state" / "watch-seq.json"
    yesterday = [datagram(seq) for seq in range(1, 51)]

    first = W.WatchLink(KEY, store=W.SeqStore(path))
    for i, d in enumerate(yesterday):
        first.handle_datagram(d, WATCH, 1_000_000 * i)
    assert first.counters.accepted == 50
    assert first.persist(60_000_000, force=True) is True            # what a clean stop does

    restarted = W.WatchLink(KEY, store=W.SeqStore(path))             # a new object: nothing in memory
    assert restarted.restored_seq == 50 and restarted.address is None
    for i, d in enumerate(yesterday):                                # the whole recording, played again
        assert restarted.handle_datagram(d, WATCH, 2_000_000_000 + 1_000_000 * i) == []
    assert restarted.counters.replayed == 50 and restarted.counters.accepted == 0
    assert restarted.address is None, "a replay must not even teach the daemon an address"
    assert restarted.gyro_series(0)[0].size == 0

    assert restarted.handle_datagram(datagram(51), WATCH, 3_000_000_000) == []    # the watch carries on where it stopped
    assert restarted.counters.accepted == 1 and restarted.address == WATCH
    assert restarted.counters.lost == 0                              # nothing was lost on the way: nobody was listening


def test_without_the_store_the_same_replay_would_have_been_accepted(tmp_path):
    """What the file is for: the same replay against a link with no memory of yesterday."""
    forgetful = W.WatchLink(KEY)
    forgetful.handle_datagram(datagram(7), WATCH, 1)
    assert forgetful.counters.accepted == 1                          # this is the hole the store closes


def test_restarted_receiver_over_real_udp_drops_the_replay(tmp_path):
    path = tmp_path / "watch-seq.json"
    yesterday = [datagram(seq) for seq in range(1, 21)]
    sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sender.bind(("127.0.0.1", 0))
    try:
        a = W.WatchReceiver(KEY, free_udp_port(), host="127.0.0.1", allow_loopback=True, state_path=path)
        a.start()
        for d in yesterday:
            sender.sendto(d, ("127.0.0.1", a.port))
        deadline = time.time() + 3
        while time.time() < deadline and a.link.counters.accepted < 20:
            time.sleep(0.01)
        assert a.link.counters.accepted == 20
        a.close()                                                    # the daemon stops

        b = W.WatchReceiver(KEY, free_udp_port(), host="127.0.0.1", allow_loopback=True, state_path=path)   # and starts again
        b.start()
        assert b.link.restored_seq == 20
        for d in yesterday:
            sender.sendto(d, ("127.0.0.1", b.port))
        deadline = time.time() + 3
        while time.time() < deadline and b.link.counters.replayed < 20:
            time.sleep(0.01)
        assert b.link.counters.replayed == 20 and b.link.counters.accepted == 0 and b.link.address is None
        sender.sendto(datagram(21), ("127.0.0.1", b.port))
        deadline = time.time() + 3
        while time.time() < deadline and b.link.counters.accepted < 1:
            time.sleep(0.01)
        assert b.link.counters.accepted == 1 and b.link.address == sender.getsockname()
        b.close()
        assert W.SeqStore(path).load(KEY)[0] == 21
    finally:
        sender.close()


# How often the file is written, and what a crash leaves replayable (nothing), are in test_hostile.py:
# the mark on disk is kept AHEAD of what has been accepted.


def test_the_file_never_holds_the_key_and_keys_do_not_share_a_mark(tmp_path):
    path = tmp_path / "watch-seq.json"
    a = W.WatchLink(KEY, store=W.SeqStore(path))
    a.handle_datagram(datagram(900), WATCH, 1)
    a.persist(2, force=True)
    b = W.WatchLink(OTHER_KEY, store=W.SeqStore(path))
    assert b.restored_seq is None                                    # a different key starts clean
    b.handle_datagram(datagram(3, OTHER_KEY), WATCH, 3)
    b.persist(4, force=True)
    text = path.read_text(encoding="utf-8")
    assert KEY.hex() not in text and OTHER_KEY.hex() not in text
    data = json.loads(text)
    assert set(data["keys"]) == {W.SeqStore.key_id(KEY), W.SeqStore.key_id(OTHER_KEY)}
    assert all(len(k) == 32 and int(k, 16) >= 0 for k in data["keys"])
    assert data["keys"][W.SeqStore.key_id(KEY)]["rx_high"] == 900    # the second key did not disturb the first
    assert W.SeqStore.key_id(KEY) != W.SeqStore.key_id(OTHER_KEY)


def test_the_pcs_own_seq_restarts_past_what_it_last_sent(tmp_path):
    path = tmp_path / "watch-seq.json"
    first = W.WatchLink(KEY, store=W.SeqStore(path))
    first.handle_datagram(datagram(1), WATCH, 1)
    sent = [W.decode(KEY, first.make_haptic("tick", 10 + i)).seq for i in range(5)]
    assert sent == [1, 2, 3, 4, 5]
    first.persist(100, force=True)
    restarted = W.WatchLink(KEY, store=W.SeqStore(path))
    restarted.handle_datagram(datagram(2), WATCH, 200)
    again = W.decode(KEY, restarted.make_haptic("tick", 300)).seq
    assert again > 5 + 1, "a restarted daemon's datagrams must still advance for the watch"


def test_a_missing_corrupt_or_unwritable_file_never_stops_the_watch(tmp_path):
    path = tmp_path / "watch-seq.json"
    assert W.SeqStore(path).load(KEY) == (None, 0)                   # missing
    path.write_text("{ this is not json", encoding="utf-8")
    link = W.WatchLink(KEY, store=W.SeqStore(path))                  # corrupt: treated as empty
    assert link.restored_seq is None
    link.handle_datagram(datagram(5), WATCH, 1)
    assert link.persist(2, force=True) is True
    assert W.SeqStore(path).load(KEY)[0] == 5                        # and rewritten whole
    for junk in ('{"v":2,"keys":{}}', '[]', '{"v":1,"keys":{"%s":{"rx_high":"7"}}}' % W.SeqStore.key_id(KEY),
                 '{"v":1,"keys":{"%s":{"rx_high":-4}}}' % W.SeqStore.key_id(KEY)):
        path.write_text(junk, encoding="utf-8")
        assert W.SeqStore(path).load(KEY)[0] is None
    blocked = tmp_path / "a-file"
    blocked.write_text("x", encoding="utf-8")
    store = W.SeqStore(blocked / "cannot" / "watch-seq.json")        # its folder cannot be made: a file is in the way
    stuck = W.WatchLink(KEY, store=store)
    stuck.handle_datagram(datagram(9), WATCH, 1)
    assert stuck.persist(2, force=True) is False and store.errors >= 1
    stuck.handle_datagram(datagram(10), WATCH, 3)
    assert stuck.counters.accepted == 2                              # the watch is still heard
