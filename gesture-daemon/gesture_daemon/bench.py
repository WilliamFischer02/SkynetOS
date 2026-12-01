"""
`python -m gesture_daemon models`: warm each landmark model this machine can run and measure it,
so the figure can be re-taken anywhere without a scratch script.

Two measurements for each model, 200 runs each by default, p50 and p95 of each:

  one inference      the model run once on a fixed synthetic input (noise). For `litert` that is
                     one pass of the landmark network on a 224 x 224 crop. For `mediapipe` it is
                     one run of its whole graph on a 640 x 480 frame with nothing in it, so its
                     palm detector runs.
  a whole frame      `Perception.process` on frames from the synthetic source: depth segmentation,
                     the model, the lift. The synthetic colour image is a flat, hand-shaped
                     silhouette, not a picture of a hand. What a model makes of it is reported, not
                     assumed: how many hands it said it saw, and how far its landmarks were from
                     the script's true joints. A frame in which depth says "something is there" and
                     the model does not hold it is the top-down `litert` model's worst case: it
                     tries the blob in several rotations, where a hand it is tracking costs one pass.

Neither says how well a model finds a real hand. No camera is opened and no picture is read.
"""
from __future__ import annotations

import time

import numpy as np

from . import gpuinfo, home
from .check import INFERENCE_BUDGET_MS, model_sentence
from .runtime import REAL_MODELS
from .sources.synthetic import SyntheticSource
from .types import Capture


def bench_model(name: str, runs: int = 200) -> dict:
    """Warm `name` and measure it. `{"model": name, "available": False, "error": ...}` when it cannot run here."""
    try:
        from .perception.pipeline import Perception  # noqa: WPS433

        perception = Perception(model=name, model_path=home.model_path())
        info = perception.warm()
    except Exception as e:
        return {"model": name, "available": False, "error": f"{type(e).__name__}: {str(e).splitlines()[0][:300]}"}
    try:
        once = [perception.time_once() for _ in range(runs)]
        source = SyntheticSource(realtime=False)
        whole, infer, passes, errors_px = [], [], [], []
        hands = presence = 0
        size = np.array([source.width, source.height], dtype=np.float64)
        for i in range(runs):
            depth, color, ir = source.render(i)                    # rendering is not timed
            cap = Capture(seq=i, t_capture_ns=1_000_000_000 + i * 16_666_667, color=color, depth_mm=depth, ir=ir,
                          intrinsics=source.intrinsics, gravity=source.gravity())
            t = time.perf_counter()
            result = perception.process(cap)
            whole.append((time.perf_counter() - t) * 1e3)
            infer.append(float(result.infer_ms))
            passes.append(perception.passes)
            hands += len(result.hands)
            presence += bool(result.presence)
            # Where the script says the joints really are, against where the model put them.
            truth = [h["pixels"] for h in source.truth(i)]
            for hand in result.hands:
                px = np.asarray(hand.image, dtype=np.float64) * size
                errors_px.append(min(float(np.linalg.norm(px - t_px, axis=1).mean()) for t_px in truth))
        runtime = info.get("runtime", "cpu")
        return {
            "model": name, "available": True, "name": info.get("name", name), "runtime": runtime,
            "gpu_detail": gpuinfo.gpu_detail() if runtime == "gpu" else "",
            "gpu_note": perception.gpu_note, "dxc_folder": perception.dxc_folder if runtime == "gpu" else "",
            "warm_ms": float(info.get("warm_ms", 0.0)), "runs": runs,
            "one_inference_ms": {"p50": float(np.percentile(once, 50)), "p95": float(np.percentile(once, 95))},
            "whole_frame_ms": {"p50": float(np.percentile(whole, 50)), "p95": float(np.percentile(whole, 95))},
            "whole_frame_model_ms": {"p50": float(np.percentile(infer, 50)), "p95": float(np.percentile(infer, 95))},
            "network_runs_per_frame": float(np.mean(passes)),
            "frames_with_presence": presence, "hands_found": hands,
            "landmark_error_px": {"p50": float(np.percentile(errors_px, 50)), "p95": float(np.percentile(errors_px, 95))}
            if errors_px else None,
        }
    finally:
        try:
            perception.close()
        except Exception:
            pass


def bench_all(runs: int = 200, only: tuple[str, ...] | None = None) -> list[dict]:
    return [bench_model(name, runs) for name in (only or REAL_MODELS)]


def format_bench(results: list[dict]) -> str:
    out = []
    for r in results:
        if not r["available"]:
            out.append(f"{r['model']}: not available on this machine: {r['error']}")
            continue
        o, w, m = r["one_inference_ms"], r["whole_frame_ms"], r["whole_frame_model_ms"]
        out.append(model_sentence(r["model"], r["runtime"], o["p50"], r["gpu_detail"]) + f"   [{r['name']}]")
        if r["gpu_note"]:
            out.append(f"    {r['gpu_note']}")
        if r["dxc_folder"]:
            out.append(f"    shader compiler loaded from {r['dxc_folder']}")
        out.append(f"    one inference, {r['runs']} runs on a synthetic input:   p50 {o['p50']:.2f} ms, p95 {o['p95']:.2f} ms")
        runs_note = f", {r['network_runs_per_frame']:.1f} network runs a frame" if r["network_runs_per_frame"] else ""
        out.append(f"    a whole frame, {r['runs']} synthetic frames:           p50 {w['p50']:.2f} ms, p95 {w['p95']:.2f} ms "
                   f"(the model's share p50 {m['p50']:.2f}, p95 {m['p95']:.2f}{runs_note})")
        seen = f"    depth saw something in {r['frames_with_presence']} of {r['runs']} frames; "
        if r["hands_found"] == 0:
            out.append(seen + "the model reported no hand in the silhouettes, so this is the cost of looking, not of tracking")
        else:
            e = r["landmark_error_px"]
            out.append(seen + f"the model reported {r['hands_found']} hands in the silhouettes, their landmarks "
                       f"{e['p50']:.1f} px (median) and {e['p95']:.1f} px (p95) from the script's true joints")
        if w["p95"] > INFERENCE_BUDGET_MS:
            out.append(f"    a whole frame is over the {INFERENCE_BUDGET_MS:g} ms inference budget at the 95th percentile")
    return "\n".join(out)
