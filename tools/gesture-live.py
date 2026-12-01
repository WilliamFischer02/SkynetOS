"""Numbers-only live look at the gesture daemon on the real camera. No image is read or written.

Starts the daemon exactly as SkynetOS will (stdin pipe, token in the environment, one ready line),
connects as the one client, and prints what the hands look like as numbers.

Usage, from the repo root, with the gesture environment's Python (docs/13 § Where data lives):
    <gesture home>/venv/Scripts/python.exe tools/gesture-live.py [seconds] [mediapipe|litert] [--watch] [--record] [--record-lift]

One line a second: how many frames had a hand, and for the first hand its side, size, where the
palm is in metres from the lens (x right, y down, z away), the pinch aperture, how many joints had
measured depth, and how much the palm and index tip wandered within that second.

--record also writes every HandFrame, as the daemon sent it, one JSON line each, to
%APPDATA%/SkynetOS/gesture/sessions/ (numbers only; never an image; never inside the repo), so the
same minute can be replayed through the control machine with tools/gesture-replay.ts.

--record-lift has the daemon itself write the lift's INPUTS to the same folder, as a second file
ending `.lift.jsonl`: per hand, the model's 21 image points and the 5 x 5 depth readings under each
(numbers only; no image, and none can be made from it: gesture-daemon/gesture_daemon/liftrec.py).
That is the file gesture-daemon/tools/relift.py re-runs the lift on, so a threshold can be tuned
with no camera and no person. --record keeps what the daemon SAID; --record-lift keeps what it SAW
at 21 points. Use both to have the two side by side.
"""
import asyncio
import json
import math
import os
import secrets
import statistics
import subprocess
import sys
import time

import websockets

_POSITIONAL = [a for a in sys.argv[1:] if not a.startswith("--")]      # so a flag is never taken for the model's name
SECONDS = float(_POSITIONAL[0]) if len(_POSITIONAL) > 0 else 20
MODEL = _POSITIONAL[1] if len(_POSITIONAL) > 1 else "litert"
WATCH = "--watch" in sys.argv
RECORD = "--record" in sys.argv
RECORD_LIFT = "--record-lift" in sys.argv
SESSIONS = os.path.join(os.environ.get("APPDATA", ""), "SkynetOS", "gesture", "sessions")
TIP_CONF_FLOOR = 0.3   # the machine does not believe a pinch below this (gesture-os.ts minTipConf)
HAND_CONF_FLOOR = 0.5  # the machine ignores a hand below this (minHandConf)
DAEMON_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "gesture-daemon")
PORT = 7431
WATCH_PORT = 7422 if WATCH else 7433


def dist(a, b):
    return math.sqrt(sum((a[i] - b[i]) ** 2 for i in range(3)))


def rms_about_mean(points):
    if len(points) < 5:
        return None
    m = [statistics.fmean(p[i] for p in points) for i in range(3)]
    return math.sqrt(statistics.fmean(dist(p, m) ** 2 for p in points))


async def main():
    token = secrets.token_hex(16)
    env = dict(os.environ, SKYNET_GESTURE_TOKEN=token)
    if WATCH:
        with open(os.path.join(os.environ["APPDATA"], "SkynetOS", "gesture-watch.json"), "r", encoding="utf-8") as fh:
            env["SKYNET_GESTURE_WATCH_KEY"] = json.load(fh)["key"]
    started = time.time()
    proc = subprocess.Popen(
        [sys.executable, "-m", "gesture_daemon", "run", "--source", "orbbec", "--perception", MODEL,
         "--port", str(PORT), "--watch-port", str(WATCH_PORT)] + (["--record-lift"] if RECORD_LIFT else []),
        cwd=DAEMON_DIR, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        ready = None
        t0 = time.time()
        while time.time() - t0 < 60:
            line = await asyncio.get_event_loop().run_in_executor(None, proc.stdout.readline)
            if not line:
                break
            line = line.strip()
            if line.startswith("{") and '"ready"' in line:
                ready = json.loads(line)
                break
        if not ready:
            print("THE DAEMON DID NOT SAY READY")
            return
        print(f"daemon ready on {ready.get('port')} (model {MODEL}, watch {'on' if WATCH else 'off'})")
        async with websockets.connect(f"ws://127.0.0.1:{ready['port']}/v1?token={token}", max_size=None) as ws:
            start = time.time()
            sec = 0
            bucket = []
            all_frames = 0
            with_hand = 0
            with_two = 0
            sizes, apertures, palm_z = [], [], []
            per_sec_palm_rms, per_sec_tip_rms = [], []
            last_status = None
            hello = None
            rec = None
            rec_path = None
            if RECORD:
                folder = os.path.join(os.environ["APPDATA"], "SkynetOS", "gesture", "sessions")
                os.makedirs(folder, exist_ok=True)
                rec_path = os.path.join(folder, time.strftime("%Y%m%d-%H%M%S") + "-" + MODEL + ".jsonl")
                rec = open(rec_path, "w", encoding="utf-8", newline="\n")
                print(f"recording HandFrames (numbers only) to {rec_path}")
            hand_frames = 0
            tips_low = 0
            hand_low = 0
            hand_confs = []
            tip_confs = []
            while time.time() - start < SECONDS:
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=1.0)
                except asyncio.TimeoutError:
                    continue
                msg = json.loads(raw)
                kind = msg.get("type")
                if kind == "hello":
                    hello = msg
                    dev = msg.get("device") or {}
                    print(f"hello: device {dev.get('name')} usb {dev.get('usb')} fw {dev.get('firmware')}; model {msg.get('model')}")
                    continue
                if kind == "status":
                    last_status = msg
                    continue
                if kind != "frame":
                    continue
                all_frames += 1
                if rec:
                    rec.write(raw if isinstance(raw, str) else raw.decode("utf-8"))
                    rec.write("\n")
                for hx in msg["hands"]:
                    hand_frames += 1
                    tc = min(hx["joint_conf"][4], hx["joint_conf"][8])
                    tip_confs.append(tc)
                    hand_confs.append(hx["conf"])
                    if tc < TIP_CONF_FLOOR:
                        tips_low += 1
                    if hx["conf"] < HAND_CONF_FLOOR:
                        hand_low += 1
                bucket.append(msg)
                now_sec = int(time.time() - start)
                if now_sec > sec:
                    frames = bucket[:-1] or bucket
                    hands = [f["hands"] for f in frames]
                    n1 = sum(1 for h in hands if len(h) >= 1)
                    n2 = sum(1 for h in hands if len(h) >= 2)
                    with_hand += n1
                    with_two += n2
                    line = f"{sec + 1:3d}s  {len(frames):3d} fr  hand {100 * n1 // max(1, len(frames)):3d}%  two {100 * n2 // max(1, len(frames)):3d}%  presence {100 * sum(1 for f in frames if f.get('presence')) // max(1, len(frames)):3d}%"
                    firsts = [h[0] for h in hands if h]
                    if firsts:
                        h0 = firsts[-1]
                        j = h0["joints"]
                        size = h0["size_m"]
                        ap = [dist(x["joints"][4], x["joints"][8]) / max(1e-6, x["size_m"]) for x in firsts]
                        palms = [x["palm"] for x in firsts]
                        tips = [x["joints"][8] for x in firsts]
                        pr, tr = rms_about_mean(palms), rms_about_mean(tips)
                        if pr is not None:
                            per_sec_palm_rms.append(pr * 1000)
                            per_sec_tip_rms.append(tr * 1000)
                        sizes.extend(x["size_m"] for x in firsts)
                        apertures.extend(ap)
                        palm_z.extend(x["palm"][2] for x in firsts)
                        line += (f"  | {h0['side']:<7} watch={str(h0['watch'])[0]} size {size * 1000:4.0f}mm"
                                 f"  palm ({h0['palm'][0]:+.2f},{h0['palm'][1]:+.2f},{h0['palm'][2]:+.2f})m"
                                 f"  aperture {min(ap):.2f}..{max(ap):.2f}"
                                 f"  depth {sum(1 for v in h0['depth_valid'] if v):2d}/21  conf {statistics.fmean(h0['joint_conf']):.2f}"
                                 f"  palm-rms {pr * 1000 if pr else float('nan'):5.1f}mm  tip-rms {tr * 1000 if tr else float('nan'):5.1f}mm")
                    w = frames[-1].get("watch")
                    if w:
                        line += f"  | watch {w['rate_hz']:.0f}Hz delay {w['delay_ms']:.0f}ms"
                    print(line)
                    bucket = bucket[-1:]
                    sec = now_sec
            print("--- summary ---")
            print(f"frames {all_frames} in {SECONDS:.0f}s = {all_frames / SECONDS:.1f} fps; frame space '{(bucket[-1] if bucket else {}).get('frame')}'")
            counted = max(1, all_frames)
            print(f"a hand in {100 * with_hand / counted:.1f}% of frames, two in {100 * with_two / counted:.1f}%")
            if sizes:
                print(f"hand size median {statistics.median(sizes) * 1000:.0f} mm (min {min(sizes) * 1000:.0f}, max {max(sizes) * 1000:.0f}); palm distance median {statistics.median(palm_z) * 1000:.0f} mm")
                print(f"aperture (thumb tip to index tip over hand size): min {min(apertures):.2f}, median {statistics.median(apertures):.2f}, max {max(apertures):.2f}")
                if per_sec_palm_rms:
                    print(f"within-second scatter, best (stillest) second: palm {min(per_sec_palm_rms):.1f} mm rms, index tip {min(per_sec_tip_rms):.1f} mm rms; median second: palm {statistics.median(per_sec_palm_rms):.1f}, tip {statistics.median(per_sec_tip_rms):.1f}")
            if hand_frames:
                print(f"what the control machine would make of it: hand confidence median {statistics.median(hand_confs):.2f}, below its floor of {HAND_CONF_FLOOR} (hand ignored) in {100 * hand_low / hand_frames:.1f}% of hand-frames; "
                      f"thumb/index fingertip confidence median {statistics.median(tip_confs):.2f}, below its floor of {TIP_CONF_FLOOR} (pinch not believed) in {100 * tips_low / hand_frames:.1f}% of hand-frames")
            if rec:
                rec.close()
                print(f"recorded {all_frames} frames to {rec_path}")
            if last_status:
                s = last_status
                print(f"daemon status: colour {s.get('fps_color')} fps, depth {s.get('fps_depth')} fps, dropped_total {s.get('dropped_total')}, "
                      f"model p50/p95 {s.get('infer_ms_p50')}/{s.get('infer_ms_p95')} ms, capture->socket p50/p95 {s.get('pipeline_ms_p50')}/{s.get('pipeline_ms_p95')} ms, "
                      f"depth_valid_share {s.get('depth_valid_share')}, watch {s.get('watch')}")
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        print(f"daemon exit code {proc.returncode}")
        if RECORD_LIFT:
            # The daemon chose the file (it takes no path); find the one it made during this run.
            made = []
            if os.path.isdir(SESSIONS):
                made = [os.path.join(SESSIONS, n) for n in os.listdir(SESSIONS) if n.endswith(".lift.jsonl")]
                made = [p for p in made if os.path.getmtime(p) >= started - 1]
            if made:
                newest = max(made, key=os.path.getmtime)
                print(f"lift inputs (numbers only, no image) recorded to {newest} ({os.path.getsize(newest) / 1e6:.1f} MB)")
                print(f"re-run the lift on it offline:  python gesture-daemon/tools/relift.py \"{newest}\"")
            else:
                print("NO LIFT-INPUT RECORDING WAS MADE: the daemon did not write one (run it by hand to see why)")


asyncio.run(main())
