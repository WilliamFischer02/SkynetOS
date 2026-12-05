"""
S9: no image is written or sent, ever (docs/13-GESTURE.md § Safety).

Three ways of holding it:

  1. THE SOURCE. Every call in `gesture_daemon/` that can put bytes in a file is found by parsing
     the code (not by searching text, so a comment cannot hide one or fake one) and compared with
     an explicit list of the calls that may. Today that list has two entries: the watch's sequence
     store, which writes a few numbers as JSON text, and (added on purpose, 2026-11-30) the
     lift-input recorder, which is off unless `run --record-lift` asks for it and writes text lines
     of numbers: 21 image points and the 5 x 5 depth readings under each, per hand. What keeps THAT
     from ever being a picture is held in tests/test_liftrec.py. A new writer anywhere fails this
     test until a person adds it to the list on purpose.
  2. THE RUN. The whole daemon is run on the synthetic source as a child process with its working
     directory, its gesture home and its temporary directory all inside one empty folder. When it
     exits, that folder must hold no file that could be a picture or an array, and in fact no file
     at all.
  3. THE WIRE. `frames.py` cannot turn an array of image shape into a message: every array field
     has one legal shape, and `encode` refuses a message longer than 32 kB.
"""
from __future__ import annotations

import ast
import json
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest
from websockets.sync.client import connect

from conftest import ROOT, free_udp_port, recv_json, recv_until
from gesture_daemon import frames as F

PACKAGE = ROOT / "gesture_daemon"

#: Method or function names that write a picture or an array somewhere. None may be called at all.
IMAGE_WRITERS = {
    "imwrite", "imwritemulti", "imencode", "VideoWriter", "imsave", "savefig",          # OpenCV, matplotlib, imageio
    "save", "savez", "savez_compressed", "savetxt", "tofile", "memmap",                 # numpy; PIL's Image.save
    "dump", "to_csv", "to_pickle", "write_bytes",                                       # pickle, pandas, pathlib
}
#: Names that write text or bytes to a file. Each call must be on the allow-list below.
FILE_WRITERS = {"write_text", "open", "fdopen", "NamedTemporaryFile", "TemporaryFile", "mkstemp"}
#: (file, function it is in, call) that may write a file, and what it writes.
ALLOWED = {
    ("watch.py", "SeqStore.put", "write_text"): "each watch key's high-water sequence number, as JSON text",
    ("__main__.py", "_say_ready", "fdopen"): (
        "the one ready line, JSON text, to the process's own stdout: a copy of fd 1 taken at start "
        "(`_claim_stdout`), never a path, closed after that line; tests/test_cli.py reads it"),
    ("liftrec.py", "LiftRecorder.__init__", "open"): (
        "the opt-in lift-input recording (run --record-lift): JSON text lines of numbers, 21 image points and 21 five-by-five "
        "depth windows a hand, only under %APPDATA%/SkynetOS/gesture/sessions; tests/test_liftrec.py holds it to that"),
}
#: File extensions a picture, a video or a raw array would carry.
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp", ".gif", ".pgm", ".ppm", ".exr", ".raw", ".bin",
                  ".npy", ".npz", ".pkl", ".pickle", ".h5", ".hdf5", ".avi", ".mp4", ".mkv", ".mov", ".bag", ".dat"}


def _write_mode(call: ast.Call) -> bool:
    """True when an `open(...)` call asks to write: its mode holds w, a, x or +. A mode that is not a literal counts as writing."""
    mode = None
    # open(path, mode) takes the mode second; path.open(mode) takes it first.
    at = 0 if isinstance(call.func, ast.Attribute) else 1
    if len(call.args) > at:
        mode = call.args[at]
    for kw in call.keywords:
        if kw.arg == "mode":
            mode = kw.value
    if mode is None:
        return False                                                 # the default mode is 'r'
    if isinstance(mode, ast.Constant) and isinstance(mode.value, str):
        return any(c in mode.value for c in "wax+")
    return True


def _calls_that_write() -> list[tuple[str, str, str, int]]:
    found = []
    for path in sorted(PACKAGE.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        rel = path.relative_to(PACKAGE).as_posix()

        def visit(node: ast.AST, scope: str) -> None:
            for child in ast.iter_child_nodes(node):
                inner = scope
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    inner = f"{scope}.{child.name}" if scope else child.name
                if isinstance(child, ast.Call):
                    func = child.func
                    name = func.attr if isinstance(func, ast.Attribute) else func.id if isinstance(func, ast.Name) else ""
                    if name in IMAGE_WRITERS:
                        found.append((rel, scope, name, child.lineno))
                    elif name in FILE_WRITERS and (name != "open" or _write_mode(child)):
                        found.append((rel, scope, name, child.lineno))
                visit(child, inner)

        visit(tree, "")
    return found


def test_nothing_in_the_daemon_can_write_a_picture_or_an_array_to_a_file():
    found = _calls_that_write()
    unexpected = [f for f in found if (f[0], f[1], f[2]) not in ALLOWED]
    assert not unexpected, "calls that can write a file and are not on the allow-list:\n" + "\n".join(
        f"  gesture_daemon/{rel}:{line}  {name}()  in {scope or 'module'}" for rel, scope, name, line in unexpected)
    # And the allow-list is exact: an entry nothing uses any more is removed, not left as a standing permission.
    used = {(f[0], f[1], f[2]) for f in found}
    assert used == set(ALLOWED), f"allow-list entries with no call behind them: {set(ALLOWED) - used}"
    assert len(list(PACKAGE.rglob('*.py'))) > 20                     # the scan really walked the package


def test_the_scan_would_catch_a_writer_if_one_were_added(tmp_path, monkeypatch):
    """The scan is not vacuous: planted in a copy of a module, each kind of writer is found."""
    planted = tmp_path / "gesture_daemon"
    planted.mkdir()
    (planted / "leak.py").write_text(
        "import cv2, numpy as np\n"
        "def f(frame, depth):\n"
        "    cv2.imwrite('x.png', frame)\n"
        "    np.save('d.npy', depth)\n"
        "    depth.tofile('d.raw')\n"
        "    open('x.bin', 'wb').write(frame.tobytes())\n"
        "    ok, buf = cv2.imencode('.png', frame)\n"
        "    open('notes.txt').read()\n"                            # reading is not writing
        "    path.open('r').read()\n"
        "    path.open('wb').write(frame.tobytes())\n"
        "    # cv2.imwrite('commented.png', frame)\n",
        encoding="utf-8")
    monkeypatch.setattr(sys.modules[__name__], "PACKAGE", planted)
    names = sorted(name for _, _, name, _ in _calls_that_write())
    assert names == ["imencode", "imwrite", "open", "open", "save", "tofile"]


def test_no_image_library_that_writes_is_imported_for_writing():
    """PIL, imageio and pickle are not imported anywhere in the daemon; matplotlib is not imported at all."""
    banned = {"PIL", "imageio", "pickle", "shelve", "matplotlib", "h5py", "pandas"}
    hits = []
    for path in PACKAGE.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            mods = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""] if isinstance(node, ast.ImportFrom) else []
            hits += [(path.name, m) for m in mods if m.split(".")[0] in banned]
    assert hits == []


def _files_under(folder: Path) -> list[Path]:
    return sorted(p for p in folder.rglob("*") if p.is_file())


@pytest.mark.parametrize("with_watch", [False, True])
def test_a_whole_run_leaves_no_file_behind(tmp_path, with_watch):
    """Synthetic source, real server, real client, a calibration pushed, idle and back: then look at the disk."""
    work = tmp_path / "work"
    home = tmp_path / "home"
    temp = tmp_path / "temp"
    for d in (work, home, temp):
        d.mkdir()
    token = secrets.token_hex(16)
    env = dict(os.environ, SKYNET_GESTURE_TOKEN=token, SKYNET_GESTURE_HOME=str(home), TEMP=str(temp), TMP=str(temp),
               TMPDIR=str(temp), PYTHONPATH=str(ROOT), PYTHONDONTWRITEBYTECODE="1")
    env.pop("SKYNET_GESTURE_WATCH_KEY", None)
    args = ["--watch-port", "0"]
    if with_watch:
        env["SKYNET_GESTURE_WATCH_KEY"] = secrets.token_hex(16)
        args = ["--watch-port", str(free_udp_port()), "--watch-host", "127.0.0.1"]
    proc = subprocess.Popen([sys.executable, "-m", "gesture_daemon", "run", "--source", "synthetic", "--port", "0", *args],
                            cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        port = json.loads(proc.stdout.readline())["port"]
        calibration = {"rotation": [1, 0, 0, 0, -1, 0, 0, 0, -1], "translation": [-0.1, 0.05, 0.55], "box": [0.25, 0.18, 0.15],
                       "desk_y": -0.2, "keyboard": None, "hand_size_m": {"left": None, "right": 0.19}}
        frames = 0
        with connect(f"ws://127.0.0.1:{port}/v1?token={token}", open_timeout=5) as ws:
            recv_json(ws)
            for request in ({"type": "calibration", "calibration": calibration}, {"type": "mode", "mode": "idle"},
                            {"type": "check"}, {"type": "haptic", "pattern": "tick", "strength": 200},
                            {"type": "watch", "wrist": "right", "buttons": "body"}, {"type": "mode", "mode": "active"}):
                ws.send(json.dumps(request))
            recv_until(ws, "check", timeout=15)
            t_end = time.time() + 1.5
            while time.time() < t_end:
                frames += recv_json(ws)["type"] == "frame"
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
    assert frames > 30, "the daemon was really running and sending frames"
    left = _files_under(tmp_path)
    pictures = [p for p in left if p.suffix.lower() in IMAGE_SUFFIXES]
    assert pictures == [], f"files that could hold a picture or an array: {pictures}"
    assert left == [], f"the run wrote files: {[str(p.relative_to(tmp_path)) for p in left]}"


def test_the_one_file_the_daemon_does_write_holds_only_numbers(tmp_path):
    from gesture_daemon import watch as W

    key = secrets.token_bytes(16)
    store = W.SeqStore(tmp_path / "state" / "watch-seq.json")
    link = W.WatchLink(key, store=store)
    t = 5_000_000_000
    link.handle_datagram(W.encode_samples(key, 41, t, [W.Sample(W.SENSOR_GYRO, 3, t, 0.25, 0.0, 0.0, 0.0)]), ("192.168.1.9", 5), 1)
    assert link.persist(2, force=True)
    left = _files_under(tmp_path)
    assert [p.name for p in left] == ["watch-seq.json"] and left[0].stat().st_size < 400
    data = json.loads(left[0].read_text(encoding="utf-8"))
    entry = next(iter(data["keys"].values()))
    assert set(entry) == {"rx_high", "tx_seq", "saved_wall_ms"} and all(isinstance(v, int) for v in entry.values())


# --------------------------------------------------------------------------- the wire


def _hand(**over) -> F.FrameHand:
    base = dict(id=1, side="right", watch=False, conf=0.9, joints=np.zeros((21, 3)), joint_conf=np.ones(21),
                depth_valid=np.ones(21, dtype=bool), image=np.zeros((21, 2)), palm=np.zeros(3),
                palm_normal=np.array([0.0, 0.0, -1.0]), size_m=0.19)
    base.update(over)
    return F.FrameHand(**base)


def _frame(*hands) -> F.HandFrame:
    return F.HandFrame(seq=1, device="synthetic", t_capture_ns=1, t_emit_ns=2, fps=60.0, frame="camera", presence=True, hands=list(hands))


COLOR = np.zeros((480, 640, 3), dtype=np.uint8)
DEPTH = np.zeros((480, 640), dtype=np.uint16)


@pytest.mark.parametrize("field, value", [
    ("joints", COLOR), ("joints", DEPTH), ("image", COLOR), ("image", DEPTH), ("joint_conf", DEPTH), ("depth_valid", DEPTH),
    ("palm", COLOR), ("palm_normal", DEPTH), ("joints", np.zeros((22, 3))), ("image", np.zeros((21, 3))),
    ("joints", COLOR.reshape(-1, 3)[:21 * 7].reshape(21, 7, 3)),
])
def test_an_image_shaped_array_cannot_be_put_in_a_frame(field, value):
    with pytest.raises(ValueError):
        F.encode(_frame(_hand(**{field: value})))


def test_every_array_field_on_the_wire_has_one_legal_shape():
    text = F.encode(_frame(_hand(), _hand(id=2, side="left")))
    assert len(text) < 5000                                          # a two-hand frame is a few kB of numbers
    with pytest.raises(ValueError):
        F.FrameWatch(t_ns=1, gyro=DEPTH, quat=[0, 0, 0, 1], energy=0.0, pinch_p=None, delay_ms=0.0, rate_hz=0.0, battery=None).to_wire()
    with pytest.raises(ValueError):
        F.encode(F.DaemonStatus(t_mono_ns=1, fps_color=0, fps_depth=0, dropped=0, dropped_total=0, infer_ms_p50=0, infer_ms_p95=0,
                                pipeline_ms_p50=0, pipeline_ms_p95=0, depth_valid_share=None, gravity=COLOR, watch=None))


def test_no_message_larger_than_32_kb_is_ever_encoded():
    assert F.MAX_MESSAGE_BYTES == 32 * 1024
    # 640 x 480 x 3 bytes is 921,600: as JSON numbers a picture would be megabytes, 28 times the cap at the very least.
    assert COLOR.size > 28 * F.MAX_MESSAGE_BYTES
    crowd = _frame(*[_hand(id=i) for i in range(40)])                # no real frame has 40 hands; it is simply too big
    with pytest.raises(ValueError, match="over the 32768-byte cap"):
        F.encode(crowd)
    # A check line is cut to MAX_CHECK_TEXT characters before it is sent; JSON writes a non-ASCII one
    # as six bytes, so eight cut lines can still be over the cap, and the cap still refuses them
    # (server.py then answers with a failed line 1 instead: tests/test_server.py).
    long_check = F.DaemonCheck([F.CheckLine(n, "sidecar", "pass", "é" * 5000) for n in range(1, 9)], 1.0)
    with pytest.raises(ValueError):
        F.encode(long_check)


def test_no_wire_type_has_a_field_that_could_hold_pixels():
    """Every field name on the wire, listed. A new one is a decision somebody makes here, in the open."""
    from dataclasses import fields

    names = {cls.__name__: sorted(f.name for f in fields(cls)) for cls in
             (F.FrameHand, F.FrameWatch, F.HandFrame, F.DeviceInfo, F.ModelInfo, F.DaemonHello, F.StatusWatch, F.DaemonStatus,
              F.CheckLine, F.DaemonCheck, F.DaemonPong)}
    every = {n for group in names.values() for n in group}
    assert every == {
        "id", "side", "watch", "conf", "joints", "joint_conf", "depth_valid", "image", "palm", "palm_normal", "size_m",
        "t_ns", "gyro", "quat", "energy", "pinch_p", "delay_ms", "rate_hz", "battery",
        "type", "v", "seq", "device", "t_capture_ns", "t_emit_ns", "fps", "frame", "presence", "hands",
        "name", "serial", "firmware", "usb", "runtime", "warm_ms", "daemon", "source", "model", "t_mono_ns", "t_wall_ms",
        "delay_jitter_ms", "lost", "fps_color", "fps_depth", "dropped", "dropped_total", "infer_ms_p50", "infer_ms_p95",
        "pipeline_ms_p50", "pipeline_ms_p95", "depth_valid_share", "gravity",
        "n", "state", "value", "say", "lines", "took_ms", "t_client_ms",
        "proof",        # added 2026-11-29: 64 hex characters of an HMAC, checked against ^[0-9a-f]{64}$. Not pixels.
        "hands_omitted_total",  # added 2026-11-30: one integer, a count of hands left out of `hands`. Not pixels.
    }
    with pytest.raises(ValueError):
        F.parse_message({"type": "hello", "v": 1, "daemon": "x", "source": "synthetic", "device": None, "model": None,
                         "t_mono_ns": 1, "t_wall_ms": 1, "proof": "A" * 100000})
    # Of those, nine take an array, and each of the nine has exactly one legal shape (tested above):
    # joints, joint_conf, depth_valid, image, palm, palm_normal; gyro, quat; gravity. `fps_color` and
    # `fps_depth` are rates, `frame` is the word 'camera' or 'desk', `depth_valid_share` is one number.
    assert names["FrameHand"] == sorted(["id", "side", "watch", "conf", "joints", "joint_conf", "depth_valid", "image", "palm",
                                         "palm_normal", "size_m"])
    # `image` is 21 points IN the image, never the image: (21, 2) and nothing else.
    with pytest.raises(ValueError):
        _hand(image=COLOR).to_wire()
