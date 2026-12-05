"""
The WebSocket server: Contract A of docs/13-GESTURE.md, exactly.

  - `ws://127.0.0.1:<port>/v1?token=<hex32>`. Bound to 127.0.0.1, never 0.0.0.0.
  - Refused BEFORE the upgrade, with a plain HTTP status, checked in THIS order:
        400  a request target that is not a plain path: `//[`, an absolute URL, a query that will
             not parse.
        404  a well-formed path that is not /v1.
        403  any request that carries an `Origin` header. A browser page always sends one;
             SkynetOS's main process does not. It is checked before the token, so a page learns
             nothing about a token.
        401  a missing or wrong token.
        400  a `nonce` that is not 32 lower-case hex characters.
        409  a second client while one is connected.
    And anything unforeseen at all is a 400: nothing a client sends before the upgrade can
    produce a 500 or a traceback.
  - `hello.proof` answers the `nonce=` in the connect URL (frames.peer_proof): proof that the
    process on the port is the one that was handed the token.
  - The token comes from the environment (`SKYNET_GESTURE_TOKEN`): never the command line, never
    disk, never a log line.
  - `hello` is the first message on every connection. Then `frame` per camera frame, `status` once
    a second, and `check` / `pong` in answer to requests.
  - Requests are a CLOSED set: ping, check, mode, haptic, watch, calibration. None of them is input: there
    is no message that moves a cursor or presses a button. Anything else is counted and ignored.

Coded against websockets 17.4 (`websockets.asyncio.server`).

The pipeline's threads hand frames over with `publish`, which only schedules onto the event loop.
One sender task writes them in order. If a client stops reading, frames older than two seconds'
worth are dropped and counted rather than queued without bound; `status` is never dropped.
"""
from __future__ import annotations

import asyncio
import hmac
import http
import logging
import re
import sys
import time
from collections import deque
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

from . import HAND_FRAME_VERSION, __version__, clock
from .frames import NONCE_RE, CheckLine, DaemonCheck, DaemonHello, DaemonPong, encode, parse_request, peer_proof

SAY_CHECK_STOPPED = "The daemon's systems check stopped with an error. Check again; if it repeats, the daemon's log has it"


def check_stopped(e: Exception, took_ms: float) -> DaemonCheck:
    """The answer to a check that raised: line 1 fails and says what stopped it. Always encodable (one clamped line)."""
    return DaemonCheck(lines=[CheckLine(1, "sidecar", "fail", f"the systems check stopped with {type(e).__name__}: {e}",
                                        SAY_CHECK_STOPPED)], took_ms=took_ms)

#: The library's own logger writes tracebacks for a handshake that fails. Ours says nothing: a
#: refusal is counted, and nothing a stranger sends ends up as a line in the daemon's log.
_QUIET = logging.getLogger("gesture_daemon.websocket")
_QUIET.addHandler(logging.NullHandler())
_QUIET.propagate = False

TOKEN_RE = re.compile(r"^[0-9a-f]{32}$")
HOST = "127.0.0.1"
PATH = "/v1"
#: Frames waiting for a client that has stopped reading. Beyond this the oldest is dropped.
MAX_QUEUED_FRAMES = 120
#: A request larger than this closes the connection: the largest real one is a calibration, under 1 kB.
MAX_REQUEST_BYTES = 16 * 1024


def valid_token(token: str | None) -> bool:
    """16 random bytes as 32 lowercase hex characters."""
    return bool(token) and TOKEN_RE.match(token) is not None


class GestureServer:
    """One client at a time. `runtime` supplies the pipeline, the watch and the systems check."""

    def __init__(self, runtime, token: str, port: int, host: str = HOST) -> None:
        if not valid_token(token):
            raise ValueError("the token must be 32 lowercase hex characters")
        if host != HOST:
            raise ValueError("the gesture daemon binds 127.0.0.1 only")
        self._rt = runtime
        self._token = token
        self._host = host
        self._port = port
        self._loop: asyncio.AbstractEventLoop | None = None
        self._server = None
        self._client: ServerConnection | None = None
        self._queue: deque[tuple[str, int | None]] = deque()
        self._wake: asyncio.Event | None = None
        self._check_lock: asyncio.Lock | None = None
        self._queued_frames = 0
        # counted, never logged in detail: a refused request tells nobody anything about the token
        self.refused = {400: 0, 401: 0, 403: 0, 404: 0, 409: 0}
        self._client_nonce: str | None = None
        self._tasks: set = set()        # systems checks in flight, so a stop does not leave one half-done
        self.bad_requests = 0           # requests that raised while being acted on: counted, never fatal
        self.unknown_requests = 0
        self.socket_dropped = 0
        self.haptics_ignored = 0
        self.connections = 0

    @property
    def port(self) -> int:
        if self._server is not None and self._server.sockets:
            return self._server.sockets[0].getsockname()[1]
        return self._port

    # ------------------------------------------------------------------ before the upgrade

    def _process_request(self, connection: ServerConnection, request):
        """Every answer before the upgrade. Whatever goes wrong in here is a 400, never a 500."""
        try:
            return self._judge(connection, request)
        except Exception:
            return self._refuse(connection, http.HTTPStatus.BAD_REQUEST, "bad request\n")

    def _judge(self, connection: ServerConnection, request):
        target = request.path
        bad = self._refuse_later(http.HTTPStatus.BAD_REQUEST, "bad request\n")
        # A request target is one "/" and a path. "//[" is the start of an authority, and urlsplit
        # raises on it; an absolute URL is for a proxy. Neither is a path on this server.
        if not isinstance(target, str) or not target.startswith("/") or target.startswith("//"):
            return bad(connection)
        try:
            parts = urlsplit(target)
            query = parse_qs(parts.query, keep_blank_values=True, strict_parsing=False, max_num_fields=8)
        except ValueError:
            return bad(connection)
        if parts.scheme or parts.netloc:
            return bad(connection)
        if parts.path != PATH:
            return self._refuse(connection, http.HTTPStatus.NOT_FOUND, "not found\n")
        if request.headers.get("Origin") is not None:
            return self._refuse(connection, http.HTTPStatus.FORBIDDEN, "requests with an Origin are refused\n")
        given = query.get("token", [""])[0]
        if not hmac.compare_digest(given.encode("utf-8", "replace"), self._token.encode("ascii")):
            return self._refuse(connection, http.HTTPStatus.UNAUTHORIZED, "missing or wrong token\n")
        nonce = query.get("nonce", [None])[0]
        if nonce is not None and NONCE_RE.match(nonce) is None:
            return bad(connection)
        if self._client is not None:
            return self._refuse(connection, http.HTTPStatus.CONFLICT, "a client is already connected\n")
        # Hold the one place from here, so two requests arriving together cannot both pass.
        self._client = connection
        self._client_nonce = nonce
        asyncio.ensure_future(self._release_when_closed(connection))
        return None

    def _refuse_later(self, status: http.HTTPStatus, text: str):
        return lambda connection: self._refuse(connection, status, text)

    def _refuse(self, connection: ServerConnection, status: http.HTTPStatus, text: str):
        self.refused[int(status)] = self.refused.get(int(status), 0) + 1
        return connection.respond(status, text)

    async def _release_when_closed(self, connection: ServerConnection) -> None:
        try:
            await connection.wait_closed()
        finally:
            if self._client is connection:
                self._client = None
                self._client_nonce = None
                self._queue.clear()
                self._queued_frames = 0

    # ------------------------------------------------------------------ one connection

    def hello(self) -> DaemonHello:
        p = self._rt.pipeline
        nonce = self._client_nonce
        return DaemonHello(daemon=__version__, source=p.source.kind, device=p.device_info(), model=p.model,
                           t_mono_ns=clock.now_ns(), t_wall_ms=clock.wall_ms(),
                           proof=peer_proof(self._token, nonce) if nonce is not None else None)

    async def _handler(self, connection: ServerConnection) -> None:
        self.connections += 1
        try:
            await connection.send(encode(self.hello()))          # hello is the first message, always
            sender = asyncio.ensure_future(self._sender(connection))
            try:
                async for message in connection:
                    try:
                        await self._on_request(connection, message)
                    except Exception as e:                        # a request is never fatal to the connection
                        self.bad_requests += 1
                        print(f"[gesture-daemon] a request could not be acted on: {type(e).__name__}", file=sys.stderr)
            finally:
                sender.cancel()
        except ConnectionClosed:
            pass

    async def _sender(self, connection: ServerConnection) -> None:
        pipeline = self._rt.pipeline
        assert self._wake is not None
        try:
            while True:
                while self._queue:
                    text, t_capture_ns = self._queue.popleft()
                    if t_capture_ns is not None:
                        self._queued_frames -= 1
                    await connection.send(text)
                    if t_capture_ns is not None:
                        pipeline.note_written(t_capture_ns)       # capture stamp to socket write
                self._wake.clear()
                await self._wake.wait()
        except (ConnectionClosed, asyncio.CancelledError):
            return

    async def _on_request(self, connection: ServerConnection, message) -> None:
        req = parse_request(message)
        if req is None:
            self.unknown_requests += 1
            return
        rt = self._rt
        if req.type == "ping":
            self._enqueue(encode(DaemonPong(id=req.id, t_client_ms=req.t_client_ms, t_mono_ns=clock.now_ns())), None)
        elif req.type == "mode":
            rt.pipeline.set_mode(req.mode)
        elif req.type == "calibration":
            rt.pipeline.set_calibration(req.calibration)
        elif req.type == "haptic":
            if rt.watch is None or not rt.watch.haptic(req.pattern, req.strength):
                self.haptics_ignored += 1                         # ignored without a watch
        elif req.type == "watch":
            rt.pipeline.set_watch_worn(req.wrist, req.buttons)
        elif req.type == "check":
            task = asyncio.ensure_future(self._run_check(connection))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    async def _run_check(self, connection: ServerConnection) -> None:
        """
        Every check is answered, never left to main to wait out: one that cannot run, or whose
        answer cannot be encoded, is a failed line 1 saying what stopped it (`check_stopped`), not a
        silence main would read as a daemon that is not there (2026-12-04).
        """
        from .check import run_check  # noqa: WPS433

        assert self._check_lock is not None
        async with self._check_lock:
            t0 = time.perf_counter()
            try:
                text = encode(await asyncio.to_thread(run_check, self._rt))
            except Exception as e:
                print(f"[gesture-daemon] systems check failed to run: {type(e).__name__}: {e}", file=sys.stderr)
                text = encode(check_stopped(e, (time.perf_counter() - t0) * 1000.0))
            if self._client is connection:
                self._enqueue(text, None)

    # ------------------------------------------------------------------ out

    def _enqueue(self, text: str, t_capture_ns: int | None) -> None:
        """On the event loop. `t_capture_ns` is set for frames, None for everything else."""
        if self._client is None or self._wake is None:
            return
        if t_capture_ns is not None:
            if self._queued_frames >= MAX_QUEUED_FRAMES:
                for i, (_, t) in enumerate(self._queue):
                    if t is not None:
                        del self._queue[i]                        # the oldest frame goes; status and pong stay
                        self._queued_frames -= 1
                        self.socket_dropped += 1
                        break
            self._queued_frames += 1
        self._queue.append((text, t_capture_ns))
        self._wake.set()

    def publish(self, text: str, t_capture_ns: int) -> bool:
        """Called from the pipeline's thread for every frame. False when nobody is connected."""
        loop = self._loop
        if loop is None or self._client is None:
            return False
        try:
            loop.call_soon_threadsafe(self._enqueue, text, t_capture_ns)
        except RuntimeError:
            return False
        return True

    async def _status_ticker(self) -> None:
        """Once a second, always: the per-second figures are taken (and reset) whether or not anyone is listening."""
        loop = asyncio.get_running_loop()
        due = loop.time() + 1.0
        while True:
            await asyncio.sleep(max(0.0, due - loop.time()))
            due += 1.0
            status = self._rt.pipeline.status()
            if self._client is not None:
                self._enqueue(encode(status), None)

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._wake = asyncio.Event()
        self._check_lock = asyncio.Lock()
        self._server = await serve(
            self._handler, self._host, self._port,
            process_request=self._process_request,
            compression=None,                 # loopback: compression would only add latency
            max_size=MAX_REQUEST_BYTES,
            server_header=None,
            logger=_QUIET,
        )
        self._rt.pipeline.set_sink(self.publish)
        # Start the status second NOW. Without this the first status divided its frames by the time
        # since the pipeline was built, camera start-up included, and read 17 fps on a 60 fps camera.
        self._rt.pipeline.status()
        self._ticker = asyncio.ensure_future(self._status_ticker())

    async def stop(self) -> None:
        self._rt.pipeline.set_sink(None)
        ticker = getattr(self, "_ticker", None)
        if ticker is not None:
            ticker.cancel()
        for task in list(self._tasks):
            task.cancel()
        if self._server is not None:
            self._server.close()
            try:
                await asyncio.wait_for(self._server.wait_closed(), timeout=2.0)
            except (asyncio.TimeoutError, Exception):
                pass
        self._loop = None


__all__ = ["GestureServer", "valid_token", "HOST", "PATH", "HAND_FRAME_VERSION"]
