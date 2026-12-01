"""
Shared test harness. Everything here runs with no camera and no watch: the synthetic source, real
loopback sockets, and a simulated watch that signs its datagrams with a throwaway key.

Nothing in the suite opens a camera, and nothing writes an image, a depth map or an infrared
frame anywhere: frames are arrays in memory.
"""
from __future__ import annotations

import asyncio
import json
import secrets
import socket
import sys
import tempfile
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures"
HAND_FRAME_TS = REPO / "packages" / "shared" / "hand-frame.ts"
WATCH_VECTORS = REPO / "watch" / "vectors" / "packets-v1.json"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def free_udp_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class Harness:
    """A whole daemon in this process: synthetic source, pipeline, real WebSocket server on a free loopback port."""

    def __init__(self, source=None, watch_key_hex: str | None = None, perception: str = "auto", fps: float = 60.0) -> None:
        from gesture_daemon.runtime import build_runtime
        from gesture_daemon.server import GestureServer
        from gesture_daemon.sources.synthetic import SyntheticSource

        self.token = secrets.token_hex(16)
        self.source = source if source is not None else SyntheticSource(fps=fps)
        # The watch's sequence store goes to a throwaway folder: a test never writes the real gesture home.
        self._state_dir = tempfile.TemporaryDirectory(prefix="gesture-test-state-")
        self.rt = build_runtime(
            "synthetic", watch_port=free_udp_port() if watch_key_hex else 0, watch_host="127.0.0.1",
            perception=perception, watch_key_hex=watch_key_hex or "", allow_loopback_watch=True, source=self.source,
            watch_state_path=Path(self._state_dir.name) / "watch-seq.json",
        )
        self.rt.pipeline.warm()
        self.rt.pipeline.start()
        self.server = GestureServer(self.rt, self.token, 0)
        self._loop = asyncio.new_event_loop()
        self._ready = threading.Event()
        self._stop: asyncio.Event | None = None
        self._thread = threading.Thread(target=self._run, name="test-daemon", daemon=True)
        self._thread.start()
        assert self._ready.wait(10), "the test daemon did not start"

    def _run(self) -> None:
        asyncio.set_event_loop(self._loop)

        async def main() -> None:
            self._stop = asyncio.Event()
            await self.server.start()
            self._ready.set()
            await self._stop.wait()
            await self.server.stop()

        self._loop.run_until_complete(main())

    @property
    def port(self) -> int:
        return self.server.port

    def url(self, token: str | None = "", path: str = "/v1") -> str:
        """`token=""` uses the right token, None leaves it out, anything else is sent as given."""
        if token is None:
            return f"ws://127.0.0.1:{self.port}{path}"
        return f"ws://127.0.0.1:{self.port}{path}?token={self.token if token == '' else token}"

    def close(self) -> None:
        if self._stop is not None:
            self._loop.call_soon_threadsafe(self._stop.set)
        self._thread.join(timeout=5)
        self.rt.close()
        self._state_dir.cleanup()


@pytest.fixture
def daemon():
    h = Harness()
    try:
        yield h
    finally:
        h.close()


def recv_json(ws, timeout: float = 5.0) -> dict:
    return json.loads(ws.recv(timeout=timeout))


def recv_until(ws, kind: str, timeout: float = 5.0, limit: int = 2000) -> dict:
    """Read messages until one of `kind` arrives."""
    for _ in range(limit):
        msg = recv_json(ws, timeout)
        if msg.get("type") == kind:
            return msg
    raise AssertionError(f"no {kind} message in {limit} messages")
