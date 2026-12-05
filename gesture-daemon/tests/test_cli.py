"""`python -m gesture_daemon run` as SkynetOS starts it: a child process, a token in the environment, a pipe on stdin."""
from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import threading
import time

import pytest
from websockets.exceptions import InvalidStatus
from websockets.sync.client import connect

from conftest import ROOT, recv_json, recv_until


def spawn(token: str | None, *extra: str, stdin=subprocess.PIPE) -> subprocess.Popen:
    env = dict(os.environ)
    env.pop("SKYNET_GESTURE_WATCH_KEY", None)
    env.pop("SKYNET_GESTURE_TOKEN", None)
    if token is not None:
        env["SKYNET_GESTURE_TOKEN"] = token
    return subprocess.Popen(
        [sys.executable, "-m", "gesture_daemon", "run", "--source", "synthetic", "--port", "0", "--watch-port", "0", *extra],
        cwd=ROOT, env=env, stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )


def read_ready(proc: subprocess.Popen, timeout: float = 20.0) -> dict:
    """The one line of JSON the daemon prints on stdout when it is listening."""
    box: dict = {}

    def reader() -> None:
        box["line"] = proc.stdout.readline()

    t = threading.Thread(target=reader, daemon=True)
    t.start()
    t.join(timeout)
    assert box.get("line"), f"no ready line; stderr: {proc.stderr.read() if proc.poll() is not None else '(still running)'}"
    return json.loads(box["line"])


def test_the_daemon_exits_when_its_stdin_closes():
    token = secrets.token_hex(16)
    proc = spawn(token)
    try:
        ready = read_ready(proc)
        assert ready["ready"] is True and ready["port"] > 0 and ready["watch_port"] is None
        with connect(f"ws://127.0.0.1:{ready['port']}/v1?token={token}", open_timeout=5) as ws:
            assert recv_json(ws)["type"] == "hello"
            assert recv_until(ws, "frame")["type"] == "frame"
            assert proc.poll() is None                               # alive while its stdin is open
            t0 = time.perf_counter()
            proc.stdin.close()                                       # SkynetOS went away
            code = proc.wait(timeout=5)
            took = time.perf_counter() - t0
        print(f"\nstdin closed -> exit code {code} after {took * 1000:.0f} ms")
        assert code == 0 and took < 3.5
        err = proc.stderr.read()
        assert "stdin closed" in err
        assert token not in err and token not in json.dumps(ready)   # the token is never logged
    finally:
        if proc.poll() is None:
            proc.kill()


# What a slow camera open does to the process (2026-12-05): the capture thread points fd 1 at stderr
# while the Orbbec SDK opens (sources/orbbec.py `_stdout_to_stderr`), fd 1 belongs to the whole
# process, and an open can outlast the 8 s `cmd_run` waits for it. A native library that writes to
# fd 1 outside any such wrapper is in it too. This stands in for both, then runs the real `main`.
SLOW_CAMERA_OPEN = r"""
import os, sys, threading, time
from gesture_daemon import __main__ as daemon
from gesture_daemon.pipeline import Pipeline
from gesture_daemon.sources.orbbec import _stdout_to_stderr

inside = threading.Event()

def a_camera_open_that_takes_its_time():
    with _stdout_to_stderr():
        inside.set()
        time.sleep(15.0)

start = Pipeline.start

def start_while_the_camera_opens(self):
    os.write(1, b"load extensions from a native library\n")
    threading.Thread(target=a_camera_open_that_takes_its_time, daemon=True).start()
    inside.wait(5.0)
    start(self)

Pipeline.start = start_while_the_camera_opens
sys.exit(daemon.main(sys.argv[1:]))
"""


def test_the_ready_line_reaches_stdout_whoever_else_holds_fd_1():
    """
    2026-12-05, on William's camera: the ready line went to stderr while the camera was still opening,
    and SkynetOS waited 20 s for a line it never saw ("it printed no ready line"). The ready line must
    be the first and only line on stdout whatever any thread has done to fd 1.
    """
    token = secrets.token_hex(16)
    env = dict(os.environ)
    env.pop("SKYNET_GESTURE_WATCH_KEY", None)
    env["SKYNET_GESTURE_TOKEN"] = token
    proc = subprocess.Popen(
        [sys.executable, "-c", SLOW_CAMERA_OPEN, "run", "--source", "synthetic", "--perception", "oracle",
         "--port", "0", "--watch-port", "0"],
        cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        ready = read_ready(proc, timeout=10.0)                       # the open holds fd 1 for 15 s
        assert ready["ready"] is True and ready["port"] > 0
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0
        assert proc.stdout.read() == ""                              # nothing after it, either
        err = proc.stderr.read()
        assert "load extensions from a native library" in err and '"ready"' not in err
    finally:
        if proc.poll() is None:
            proc.kill()


def test_the_daemon_started_with_no_stdin_at_all_does_not_linger():
    token = secrets.token_hex(16)
    proc = spawn(token, stdin=subprocess.DEVNULL)
    try:
        assert proc.wait(timeout=20) == 0                            # the null device is already at end of file
    finally:
        if proc.poll() is None:
            proc.kill()


@pytest.mark.parametrize("token", [None, "", "short", "G" * 32, "A" * 32])
def test_run_refuses_to_start_without_a_proper_token(token):
    proc = spawn(token)
    try:
        code = proc.wait(timeout=20)
        err = proc.stderr.read()
    finally:
        if proc.poll() is None:
            proc.kill()
    assert code == 2 and "SKYNET_GESTURE_TOKEN" in err and proc.stdout.read() == ""


def test_the_token_is_not_accepted_on_the_command_line():
    proc = spawn(None, "--token", secrets.token_hex(16))
    try:
        assert proc.wait(timeout=20) == 2                            # argparse: no such option
        assert "unrecognized arguments" in proc.stderr.read()
    finally:
        if proc.poll() is None:
            proc.kill()


def test_a_child_daemon_enforces_the_same_refusals():
    token = secrets.token_hex(16)
    proc = spawn(token)
    try:
        port = read_ready(proc)["port"]

        def status(url: str, **kw) -> int:
            with pytest.raises(InvalidStatus) as err:
                with connect(url, open_timeout=5, **kw):
                    pass
            return err.value.response.status_code

        assert status(f"ws://127.0.0.1:{port}/v1") == 401
        assert status(f"ws://127.0.0.1:{port}/v1?token={'0' * 32}") == 401
        assert status(f"ws://127.0.0.1:{port}/v1?token={token}", origin="http://localhost") == 403
        with connect(f"ws://127.0.0.1:{port}/v1?token={token}", open_timeout=5) as ws:
            assert recv_json(ws)["type"] == "hello"
            assert status(f"ws://127.0.0.1:{port}/v1?token={token}") == 409
    finally:
        try:
            proc.stdin.close()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def test_replay_source_plays_recorded_frames_at_their_recorded_timing(tmp_path):
    """Record two seconds of HandFrame lines from the synthetic source (numbers only), then replay the file."""
    from gesture_daemon import frames as F
    from gesture_daemon.oracle import OraclePerception
    from gesture_daemon.pipeline import Pipeline
    from gesture_daemon.sources.replay import ReplaySource
    from gesture_daemon.sources.synthetic import SyntheticSource

    lines: list[str] = []
    src = SyntheticSource(fps=60.0)
    rec = Pipeline(src, OraclePerception(src), sink=lambda text, t: lines.append(text) or True)
    rec.start()
    time.sleep(2.0)
    rec.stop()
    path = tmp_path / "session.jsonl"
    path.write_text("\n".join(lines[:100]) + "\nnot json\n" + '{"type":"status"}\n', encoding="utf-8")
    assert b"\x89PNG" not in path.read_bytes() and path.read_text(encoding="utf-8").isascii()   # numbers and names only

    out: list[dict] = []
    stamps: list[float] = []
    ended: list[str] = []
    replay = ReplaySource(str(path))

    def sink(text: str, t: int) -> bool:
        out.append(json.loads(text))
        stamps.append(time.perf_counter())
        return True

    p = Pipeline(replay, object(), sink=sink, on_end=ended.append)
    p.start()
    deadline = time.time() + 10
    while not ended and time.time() < deadline:
        time.sleep(0.02)
    p.stop()
    assert ended == ["the recording has ended"] and len(out) == 100 and replay.skipped == 1
    recorded = [json.loads(x) for x in lines[:100]]
    for got, want in zip(out, recorded):
        F.parse_message(got)
        assert got["hands"] == want["hands"] and got["presence"] == want["presence"] and got["frame"] == want["frame"]
    assert [f["seq"] for f in out] == list(range(1, 101))            # renumbered by this daemon
    rec_span = (recorded[-1]["t_capture_ns"] - recorded[0]["t_capture_ns"]) / 1e9
    out_span = (out[-1]["t_capture_ns"] - out[0]["t_capture_ns"]) / 1e9
    wall_span = stamps[-1] - stamps[0]
    print(f"\nreplay: recorded span {rec_span:.3f} s, replayed stamps span {out_span:.3f} s, wall clock {wall_span:.3f} s, "
          f"nominal {replay.nominal_fps():.2f} fps")
    assert out_span == pytest.approx(rec_span, abs=1e-6)             # the recorded spacing, exactly
    assert wall_span == pytest.approx(rec_span, abs=0.08)            # and played back in real time
