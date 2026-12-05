"""
The command line, the same code the app runs (docs/13-GESTURE.md § Contract A):

    python -m gesture_daemon devices            what is on the bus, what profiles it offers
    python -m gesture_daemon check [--json]     systems-check lines 1 to 8, each a measurement
    python -m gesture_daemon run  [--port 7421] [--watch-port 7422] [--source orbbec|synthetic|replay:<file>] [--record-lift]
    python -m gesture_daemon models [--runs 200] [--json]   warm each landmark model and measure it here

`check` and `run` take `--perception auto|mediapipe|litert|oracle|null` (runtime.py says what auto means).

`run --record-lift` also writes the lift's INPUTS, as numbers, to %APPDATA%/SkynetOS/gesture/sessions/
(liftrec.py: 21 image points and the 5 x 5 depth readings under each, per hand; no image, and none
can be made from it). It takes no path. Off unless asked for, and `tools/relift.py` reads the result.

`run` needs `SKYNET_GESTURE_TOKEN` (32 hex characters) in the environment and refuses to start
without it: there is no tokenless mode. It prints ONE line of JSON on stdout when it is listening
(`{"ready": true, "port": ..., "watch_port": ...}`), everything else goes to stderr, and it exits
when its stdin closes, so it never outlives the process that started it. Started with no stdin at
all, it exits at once.

Exit codes: 0 fine; 1 `devices` found no Orbbec camera, or `check` has a failed line; 2 bad
arguments or environment; 3 the port could not be bound.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import threading

from . import DEFAULT_PORT, DEFAULT_WATCH_PORT, __version__


def log(msg: str) -> None:
    print(f"[gesture-daemon] {msg}", file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- devices


def cmd_devices(args: argparse.Namespace) -> int:
    from . import usbbus
    from .sources import SourceError
    from .sources import orbbec

    try:
        print(orbbec.sdk_version())
        found = orbbec.describe_devices()
    except SourceError as e:
        print(f"The Orbbec SDK is not usable: {e}")
        return 1
    if args.json:
        print(json.dumps({"devices": found, "bus": usbbus.bus_summary(), "metadata": usbbus.metadata_state()}, indent=2))
        return 0 if any(d.get("vid") == orbbec.ORBBEC_VID for d in found) else 1
    if not found:
        print("No Orbbec device found.")
        print("Camera not found: " + usbbus.bus_summary())
        return 1
    for d in found:
        print(f"\n[{d['index']}] {d.get('name', '?')}  VID {d.get('vid', 0):04X} PID {d.get('pid', 0):04X}  "
              f"serial {d.get('serial', '?')}")
        print(f"    connection {d.get('connection', '?')} ({d.get('usb', 'unknown')})"
              + ("" if d.get("usb") == "usb3" else "   <- not USB 3: depth at 60 fps needs a USB 3 port"))
        if "error" in d:
            print(f"    {d['error']}")
            continue
        print(f"    firmware {d.get('firmware', '?')}, hardware {d.get('hardware', '?')}")
        if d.get("firmware_note"):
            print(f"    {d['firmware_note']}")
        if d.get("interleave_supported") is not None:
            modes = ", ".join(d.get("interleave_modes") or []) or "no modes listed"
            print("    laser interleave (dot-free infrared): "
                  + (f"offered ({modes}); not switched on" if d["interleave_supported"] else "not offered"))
        grouped = d.get("profiles") or {}
        for sensor, profiles in (d.get("sensors") or {}).items():
            if args.all or sensor not in grouped:
                print(f"    {sensor}: {len(profiles)} profiles")
                for line in profiles:
                    print(f"        {line}")
                continue
            # One line a resolution: the camera lists 400 colour profiles, which nobody can read one a line.
            print(f"    {sensor}: {len(profiles)} profiles")
            for line in orbbec.group_profiles(grouped[sensor]):
                print(f"        {line}")
        plan = d.get("plan")
        if plan and "error" not in plan:
            print(f"    this daemon would open: colour {plan['color']}; depth {plan['depth']} ({plan['align']} alignment); "
                  f"infrared {plan['ir']}")
            for reason in plan["reasons"]:
                print(f"        note: {reason}")
            aligned = d.get("d2c_hw")
            if aligned is not None:
                print(f"    depth the camera can hardware-align to colour {plan['color']}: "
                      + (f"{len(aligned)} profiles" if aligned else "none"))
                for line in orbbec.group_profiles(aligned):
                    print(f"        {line}")
        elif plan:
            print(f"    no usable plan: {plan['error']}")
    print("\n" + usbbus.metadata_sentence())
    return 0


# --------------------------------------------------------------------------- probe


def cmd_probe(args: argparse.Namespace) -> int:
    from .probe import format_probe, run_probe
    from .sources import SourceError

    try:
        result = run_probe(args.seconds)
    except SourceError as e:
        print(f"{e}")
        return 1
    print(json.dumps(result, default=str) if args.json else format_probe(result))
    return 0


# --------------------------------------------------------------------------- check


def cmd_check(args: argparse.Namespace) -> int:
    from .check import format_lines, run_check
    from .frames import encode
    from .runtime import build_runtime
    from .sources import SourceError

    try:
        rt = build_runtime(args.source, watch_port=args.watch_port, watch_host=args.watch_host, perception=args.perception)
    except SourceError as e:
        print(str(e), file=sys.stderr)
        return 2
    try:
        rt.pipeline.warm()
        rt.pipeline.start()
        result = run_check(rt)
    finally:
        rt.close()
    if args.json:
        print(encode(result))
    else:
        print(format_lines(result))
    return 1 if any(ln.state == "fail" for ln in result.lines) else 0


# --------------------------------------------------------------------------- models


def cmd_models(args: argparse.Namespace) -> int:
    from .bench import bench_all, format_bench

    # The model runtimes print to stdout while they load; stdout is kept for this command's own answer.
    saved = None
    try:
        sys.stdout.flush()
        saved = os.dup(1)
        os.dup2(2, 1)
    except (OSError, ValueError):
        saved = None
    try:
        results = bench_all(args.runs, tuple(args.model) if args.model else None)
    finally:
        if saved is not None:
            sys.stdout.flush()
            os.dup2(saved, 1)
            os.close(saved)
    if args.json:
        print(json.dumps(results))
    else:
        print(f"landmark models on this machine, {args.runs} runs each, synthetic input (no camera, no picture of a hand):")
        print(format_bench(results))
    return 0 if any(r["available"] for r in results) else 1


def _model_line(rt) -> str | None:
    """One line for the log: which model is loaded, where it runs, and how long one inference took."""
    from . import gpuinfo
    from .check import model_sentence

    model = rt.pipeline.model
    if model is None:
        return None
    detail = gpuinfo.gpu_detail() if model.runtime == "gpu" else ""
    return f"model: {model_sentence(rt.label, model.runtime, model.warm_ms, detail)} [{model.name}]"


# --------------------------------------------------------------------------- run


def _claim_stdout() -> int | None:
    """
    Keep the process's real stdout for the ready line alone, and point fd 1 at stderr from here on.

    fd 1 belongs to the whole process. The capture thread points it at stderr while the camera SDK
    opens (sources/orbbec.py `_stdout_to_stderr`), and an open can outlast the 8 s `cmd_run` waits for
    it; a ready line printed through fd 1 then went to stderr, and SkynetOS waited 20 s for a line it
    never saw (2026-12-05). Taken before any thread starts, this copy is the only way to stdout, and
    nothing but `_say_ready` holds it: whatever else writes to fd 1 (a model runtime loading, the SDK)
    goes to stderr, and every save-and-restore of fd 1 restores stderr. Returns the copy, or None when
    there is no stdout to copy.
    """
    try:
        sys.stdout.flush()
        fd = os.dup(1)
    except (AttributeError, OSError, ValueError):
        return None
    try:
        os.dup2(2, 1)
    except OSError:
        pass
    return fd


def _say_ready(fd: int | None, ready: dict) -> None:
    """The one line this process says on stdout, then stdout is closed: there is nothing more to say there."""
    line = json.dumps(ready) + "\n"
    if fd is None:
        print(line, end="", flush=True)
        return
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as out:
        out.write(line)


def _watch_stdin(on_closed) -> None:
    """Exit when stdin closes: the daemon never outlives the process that started it."""

    def reader() -> None:
        try:
            stream = sys.stdin.buffer if sys.stdin is not None else None
            if stream is not None:
                while stream.read(1):
                    pass
        except (OSError, ValueError):
            pass
        on_closed()

    threading.Thread(target=reader, name="stdin-watch", daemon=True).start()


async def _serve(rt, token: str, port: int, ready_fd: int | None = None) -> int:
    from .server import GestureServer

    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    reason = {"why": "stopped"}

    def request_stop(why: str) -> None:
        reason["why"] = why
        try:
            loop.call_soon_threadsafe(stop.set)
        except RuntimeError:
            pass

    def stdin_closed() -> None:
        request_stop("stdin closed")
        # If a clean stop hangs (a camera that will not let go), leave anyway.
        t = threading.Timer(3.0, lambda: os._exit(0))
        t.daemon = True
        t.start()

    rt.pipeline._on_end = lambda why: request_stop(f"the source ended: {why}")
    server = GestureServer(rt, token, port)
    try:
        await server.start()
    except OSError as e:
        log(f"127.0.0.1:{port} could not be bound: {e}")
        return 3
    log(f"listening on ws://127.0.0.1:{server.port}/v1 (source {rt.source.kind}, perception {rt.perception_name}"
        f"{', watch on UDP ' + str(rt.watch_port) if rt.watch is not None else ', no watch: ' + rt.watch_note})")
    # The only thing this process ever says on stdout, through the copy `cmd_run` took before any
    # thread started: fd 1 has been stderr since then, so a native library that prints (the camera
    # SDK does) can never be mistaken for a message from us, and no thread can take this line away.
    _say_ready(ready_fd, {"ready": True, "port": server.port, "watch_port": rt.watch_port if rt.watch is not None else None,
                          "daemon": __version__})
    _watch_stdin(stdin_closed)
    await stop.wait()
    log(f"stopping: {reason['why']}")
    await server.stop()
    return 0


def _record_lift(rt):
    """
    `--record-lift`: give the perception a lift-input recorder. Returns it, or None when there is
    nothing to record or nowhere it may be written, which is said plainly. The recorder chooses the
    file (liftrec.sessions_dir); nothing on the command line can point it anywhere else.
    """
    from .liftrec import LiftRecorder, RecorderError

    target = rt.pipeline.perception
    if not hasattr(target, "recorder") or not hasattr(target, "lifter"):
        log(f"--record-lift: the '{rt.perception_name}' perception does no lifting (it is not a landmark model on a "
            f"camera's depth), so there is nothing to record. Use --perception mediapipe or litert.")
        return None
    try:
        recorder = LiftRecorder(rt.perception_name)
    except (RecorderError, OSError) as e:
        log(f"--record-lift: {e}")
        return None
    target.recorder = recorder
    log(f"recording the lift's inputs to {recorder.path} (numbers only: 21 image points and 525 depth readings a hand; "
        f"no image, and none can be made from it)")
    return recorder


def cmd_run(args: argparse.Namespace) -> int:
    from .runtime import TOKEN_ENV, build_runtime
    from .server import valid_token
    from .sources import SourceError

    ready_fd = _claim_stdout()                   # before anything can start a thread or print
    token = os.environ.get(TOKEN_ENV, "")
    if not valid_token(token):
        log(f"{TOKEN_ENV} must be set to 32 lowercase hex characters (16 random bytes). Refusing to start without it.")
        return 2
    if sys.stdin is None:
        log("no stdin: nothing to tie this daemon's life to. Exiting.")
        return 2
    try:
        rt = build_runtime(args.source, watch_port=args.watch_port, watch_host=args.watch_host, perception=args.perception,
                           allow_loopback_watch=args.watch_host == "127.0.0.1")
    except SourceError as e:
        log(str(e))
        return 2
    recorder = None
    try:
        if args.record_lift:
            recorder = _record_lift(rt)
            if recorder is None:
                return 2
        rt.pipeline.warm()                       # the model is loaded, and timed, before anyone can connect
        if rt.pipeline.model is None and rt.pipeline.model_error:
            log(f"no landmark model: {rt.pipeline.model_error}")
        line = _model_line(rt)
        if line:
            log(line)
        gpu_note = str(getattr(rt.pipeline.perception, "gpu_note", "") or "")
        if gpu_note:
            log(gpu_note)                        # e.g. "GPU path unavailable: dxcompiler.dll not found (see README)"
        rt.pipeline.start()
        rt.pipeline.opened_once.wait(timeout=8.0)
        if not rt.pipeline.source_open:
            log(f"the source is not open: {rt.pipeline.source_error or 'still trying'}")
        for note in rt.source.notes():
            log(note)
        return asyncio.run(_serve(rt, token, args.port, ready_fd))
    except KeyboardInterrupt:
        return 0
    finally:
        rt.close()
        if recorder is not None:
            failed = int(getattr(rt.pipeline.perception, "record_errors", 0) or 0)
            log(f"lift inputs recorded: {recorder.frames} frames, {recorder.hands} hands, {recorder.bytes / 1e6:.1f} MB in {recorder.path}"
                + (f"; {failed} frames could not be written" if failed else "")
                + ("; stopped at the size limit" if recorder.full else ""))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m gesture_daemon",
                                     description=f"SkynetOS gesture daemon {__version__} (docs/13-GESTURE.md)")
    sub = parser.add_subparsers(dest="command", required=True)

    p_dev = sub.add_parser("devices", help="what is on the bus, what profiles it offers")
    p_dev.add_argument("--json", action="store_true")
    p_dev.add_argument("--all", action="store_true", help="every profile on its own line, not one line a resolution")
    p_dev.set_defaults(fn=cmd_devices)

    p_probe = sub.add_parser("probe", help="numbers from the camera: rates, depth sanity, exposure, IMU, timestamps")
    p_probe.add_argument("--seconds", type=float, default=4.0)
    p_probe.add_argument("--json", action="store_true")
    p_probe.set_defaults(fn=cmd_probe)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--source", default="orbbec", help="orbbec | synthetic | replay:<file>")
        p.add_argument("--watch-port", type=int, default=DEFAULT_WATCH_PORT, help="UDP port for the watch; 0 to not listen")
        p.add_argument("--watch-host", default="0.0.0.0",
                       help="address the watch socket binds (127.0.0.1 for a local test; it is not the WebSocket)")
        p.add_argument("--perception", default="auto", choices=("auto", "mediapipe", "litert", "oracle", "null"),
                       help="auto: the oracle for synthetic, none for replay, mediapipe for a camera")

    p_check = sub.add_parser("check", help="systems-check lines 1 to 8, each a measurement")
    p_check.add_argument("--json", action="store_true")
    common(p_check)
    p_check.set_defaults(fn=cmd_check)

    p_run = sub.add_parser("run", help="serve HandFrame v1 on ws://127.0.0.1:<port>/v1")
    p_run.add_argument("--port", type=int, default=DEFAULT_PORT)
    p_run.add_argument("--record-lift", action="store_true",
                       help="also write the lift's inputs, as numbers, under %%APPDATA%%/SkynetOS/gesture/sessions/ "
                            "(no image; tools/relift.py re-runs the lift on it)")
    common(p_run)
    p_run.set_defaults(fn=cmd_run)

    p_models = sub.add_parser("models", help="warm each landmark model and print its measured p50/p95 on this machine")
    p_models.add_argument("--runs", type=int, default=200)
    p_models.add_argument("--model", action="append", choices=("mediapipe", "litert"), help="only this model (repeatable)")
    p_models.add_argument("--json", action="store_true")
    p_models.set_defaults(fn=cmd_models)

    args = parser.parse_args(argv)
    return int(args.fn(args))


if __name__ == "__main__":
    sys.exit(main())
