"""
`python -m gesture_daemon probe`: numbers about the camera, taken from the camera, and nothing else.

It opens the Orbbec source exactly as `run` does, reads frames for a few seconds, and prints:

  - the profile that was negotiated, and whether depth really arrives in the colour image's geometry
    (hardware depth-to-colour alignment engaged: the depth frame has the colour frame's size and
    the colour stream's intrinsics);
  - the measured rate of each stream;
  - depth sanity, twice (at once, and after two seconds): the share of pixels with a reading over
    the whole frame and in the central third, the median depth in the central third in
    millimetres, and the nearest and farthest reading;
  - what the exposure lock read, wrote and read back;
  - the accelerometer: gravity as a unit vector and the reading's length before it was normalised;
  - the timestamps: the daemon stamps frames on its own clock at arrival; this shows what the
    device's own stamps look like beside that (they need Windows' UVC metadata registration to be
    trusted, a registry step this tool never takes);
  - laser interleave: what the device offers and what is set now. It is read, never switched on.

NUMBERS ONLY. No colour, depth or infrared frame is written anywhere, shown, or kept past the
moment it is measured.
"""
from __future__ import annotations

import time

import numpy as np

from .sources.base import SourceError


def depth_numbers(depth_mm: np.ndarray | None) -> dict | None:
    """The four figures about one depth frame. None when there is no aligned depth frame."""
    if depth_mm is None:
        return None
    h, w = depth_mm.shape
    centre = depth_mm[h // 3: 2 * h // 3, w // 3: 2 * w // 3]
    valid = depth_mm[depth_mm > 0]
    centre_valid = centre[centre > 0]
    return {
        "size": f"{w}x{h}",
        "valid_share": float(np.count_nonzero(depth_mm)) / depth_mm.size,
        "valid_share_centre": float(np.count_nonzero(centre)) / centre.size,
        "median_centre_mm": float(np.median(centre_valid)) if centre_valid.size else None,
        "min_mm": int(valid.min()) if valid.size else None,
        "max_mm": int(valid.max()) if valid.size else None,
    }


def _mean_depth_numbers(frames: list[dict]) -> dict | None:
    frames = [f for f in frames if f]
    if not frames:
        return None
    med = [f["median_centre_mm"] for f in frames if f["median_centre_mm"] is not None]
    mins = [f["min_mm"] for f in frames if f["min_mm"] is not None]
    maxs = [f["max_mm"] for f in frames if f["max_mm"] is not None]
    return {
        "frames": len(frames), "size": frames[0]["size"],
        "valid_share": float(np.mean([f["valid_share"] for f in frames])),
        "valid_share_centre": float(np.mean([f["valid_share_centre"] for f in frames])),
        "median_centre_mm": float(np.median(med)) if med else None,
        "min_mm": int(min(mins)) if mins else None, "max_mm": int(max(maxs)) if maxs else None,
    }


def _step_stats(values_us: list[int]) -> dict:
    steps = np.diff(np.asarray(values_us, dtype=np.int64)) / 1000.0
    if steps.size == 0:
        return {"n": 0}
    return {"n": int(steps.size), "median_ms": float(np.median(steps)), "min_ms": float(steps.min()),
            "max_ms": float(steps.max()), "zero_or_backwards": int((steps <= 0).sum())}


def read_interleave(source) -> dict:
    """What the device says about laser interleave. Reads properties; sets none."""
    ob, dev = source._ob, source._dev
    out: dict = {}
    try:
        out["supported"] = bool(dev.isFrameInterleaveSupported())
    except Exception as e:
        out["supported"] = None
        out["error"] = str(e)
        return out
    if not out["supported"]:
        return out
    try:
        names = dev.get_available_frame_interleave_list()
        out["modes"] = [str(names.get_name(i)) for i in range(names.get_count())]
    except Exception as e:
        out["modes_error"] = str(e)
    for key, call in (("current_mode", lambda: str(dev.get_current_frame_interleave_name())),
                      ("enabled", lambda: bool(dev.get_bool_property(ob.OBPropertyID.OB_PROP_FRAME_INTERLEAVE_ENABLE_BOOL))),
                      ("laser_on", lambda: bool(dev.get_bool_property(ob.OBPropertyID.OB_PROP_LASER_BOOL))),
                      ("laser_control", lambda: int(dev.get_int_property(ob.OBPropertyID.OB_PROP_LASER_CONTROL_INT))),
                      ("laser_pattern", lambda: int(dev.get_int_property(ob.OBPropertyID.OB_PROP_LASER_ON_OFF_PATTERN_INT)))):
        try:
            out[key] = call()
        except Exception as e:
            out[key + "_error"] = str(e).strip().splitlines()[-1][:120] if str(e).strip() else type(e).__name__
    return out


def run_probe(seconds: float = 4.0) -> dict:
    """Open the camera, measure for `seconds`, close it. Raises SourceError when there is no camera."""
    from .sources.orbbec import OrbbecSource  # noqa: WPS433

    src = OrbbecSource()
    src.open()
    out: dict = {}
    try:
        src.timestamps = []
        dev = src.device()
        plan = src._plan
        out["device"] = {"name": dev.name, "serial": dev.serial, "firmware": dev.firmware, "connection": dev.connection, "usb": dev.usb}
        out["streams"] = [s.describe() for s in src.streams()]
        out["align"] = plan.align if plan else None
        out["notes"] = src.notes()
        k = src._intrinsics
        out["color_intrinsics"] = (k.fx, k.fy, k.cx, k.cy, k.width, k.height)
        out["flushed_at_open"] = src.diag.get("flushed_at_open")

        first: list[dict] = []
        later: list[dict] = []
        color_shape = None
        frame_meta: dict = {}
        t0 = time.perf_counter()
        mark = (t0, src.delivered.color, src.delivered.depth, src.delivered.ir, src.delivered.imu)
        none_reads = 0
        while time.perf_counter() - t0 < seconds:
            cap = src.read(0.5)
            if cap is None:
                none_reads += 1
                continue
            color_shape = cap.color.shape
            age = time.perf_counter() - t0
            if age < 0.25:
                first.append(depth_numbers(cap.depth_mm))
            elif 2.0 <= age < 2.25:
                later.append(depth_numbers(cap.depth_mm))
            if not frame_meta:
                frame_meta = {"color_mean_level": float(cap.color.mean()), "ir_mean_level": float(cap.ir.mean()) if cap.ir is not None else None,
                              "ir_size": f"{cap.ir.shape[1]}x{cap.ir.shape[0]}" if cap.ir is not None else None}
        t1 = time.perf_counter()
        dt = t1 - mark[0]
        out["measured_s"] = dt
        out["fps"] = {"color": (src.delivered.color - mark[1]) / dt, "depth": (src.delivered.depth - mark[2]) / dt,
                      "ir": (src.delivered.ir - mark[3]) / dt, "imu": (src.delivered.imu - mark[4]) / dt}
        out["nominal_fps"] = src.nominal_fps()
        out["empty_reads"] = none_reads
        out["counters"] = {"color_missing": src.color_missing, "convert_failed": src.convert_failed, "depth_mismatch": src.depth_mismatch}
        out["color_frame"] = f"{color_shape[1]}x{color_shape[0]}" if color_shape else None
        out["levels"] = frame_meta
        out["depth_at_start"] = _mean_depth_numbers(first)
        out["depth_after_2s"] = _mean_depth_numbers(later)
        seen = src.diag.get("depth_frame")
        out["depth_frame"] = seen
        engaged = None
        if seen and color_shape:
            same_size = (seen["width"], seen["height"]) == (color_shape[1], color_shape[0])
            ki = seen.get("intrinsics")
            same_k = ki is not None and all(abs(a - b) < 0.5 for a, b in zip(ki[:4], out["color_intrinsics"][:4]))
            engaged = {"depth_has_colour_size": same_size, "depth_has_colour_intrinsics": same_k}
        out["hardware_alignment"] = engaged
        out["exposure"] = src.diag.get("exposure")
        g = src.gravity()
        out["imu"] = {"gravity_unit": g, "magnitude_m_s2": src.gravity_magnitude(), "samples": src.gravity_samples(),
                      "rotation_to_colour": None if src._gravity.rotation is None else np.round(src._gravity.rotation, 4).tolist()}

        ts = src.timestamps
        if ts and len(ts) > 5:
            from .sources.orbbec import stamp_agreement  # noqa: WPS433

            arrival = _step_stats([r[0] // 1000 for r in ts])
            device_color = _step_stats([r[1] for r in ts])
            system_color = _step_stats([r[2] for r in ts])
            device_depth = _step_stats([r[3] for r in ts if r[3] >= 0])
            sync = [abs(r[1] - r[3]) / 1000.0 for r in ts if r[3] >= 0]
            # The SDK's "global" stamp is the device's clock carried onto the host's: with it, how
            # long a frame took from the camera's stamp to the SDK seeing it.
            lag = [(r[2] - r[4]) / 1000.0 for r in ts if r[4] > 0]
            out["timestamps"] = {
                "frames": len(ts), "arrival_step": arrival, "device_color_step": device_color,
                "system_color_step": system_color, "device_depth_step": device_depth,
                "first_device_color_us": ts[0][1], "first_system_color_us": ts[0][2], "first_global_color_us": ts[0][4],
                "agreement": stamp_agreement([(r[0], r[1]) for r in ts]),
                "color_vs_depth_device_ms": {"median": float(np.median(sync)), "p95": float(np.percentile(sync, 95)),
                                             "max": float(max(sync))} if sync else None,
                "sdk_system_minus_global_ms": {"median": float(np.median(lag)), "p95": float(np.percentile(lag, 95)),
                                               "min": float(min(lag)), "max": float(max(lag))} if lag else None,
            }
        try:
            out["global_timestamp_supported"] = bool(src._dev.is_global_timestamp_supported())
        except Exception:
            out["global_timestamp_supported"] = None
        out["interleave"] = read_interleave(src)
    finally:
        src.close()
    return out


def _depth_line(label: str, d: dict | None) -> str:
    if not d:
        return f"  {label}: no aligned depth frame"
    med = "none" if d["median_centre_mm"] is None else f"{d['median_centre_mm']:.0f} mm"
    return (f"  {label} ({d['frames']} frames, {d['size']}): valid {d['valid_share']:.1%} of the frame, "
            f"{d['valid_share_centre']:.1%} of the central third; median depth in the central third {med}; "
            f"nearest {d['min_mm']} mm, farthest {d['max_mm']} mm")


def format_probe(p: dict) -> str:
    out = []
    d = p["device"]
    out.append(f"{d['name']} on {d['connection']} ({d['usb']}), firmware {d['firmware']}, serial {d['serial']}")
    out.append("negotiated: " + "; ".join(p["streams"]) + f"; alignment mode: {p['align']}")
    ha = p["hardware_alignment"]
    seen = p["depth_frame"]
    if seen:
        out.append(f"depth frames arrive {seen['width']}x{seen['height']}, {seen['scale_mm']:g} mm a unit; colour frames {p['color_frame']}")
    if ha:
        verdict = "ENGAGED" if ha["depth_has_colour_size"] else "NOT ENGAGED"
        out.append(f"hardware depth-to-colour alignment: {verdict} (depth has the colour frame's size: {ha['depth_has_colour_size']}; "
                   f"its stream profile carries the colour intrinsics: {ha['depth_has_colour_intrinsics']})")
    k = p["color_intrinsics"]
    out.append(f"colour intrinsics: fx {k[0]:.2f} fy {k[1]:.2f} cx {k[2]:.2f} cy {k[3]:.2f} for {k[4]}x{k[5]}"
               + (f"; depth profile intrinsics: fx {seen['intrinsics'][0]:.2f} fy {seen['intrinsics'][1]:.2f} "
                  f"cx {seen['intrinsics'][2]:.2f} cy {seen['intrinsics'][3]:.2f} for {seen['intrinsics'][4]}x{seen['intrinsics'][5]}"
                  if seen and seen.get("intrinsics") else ""))
    f = p["fps"]
    out.append(f"measured over {p['measured_s']:.2f} s: colour {f['color']:.2f} fps, depth {f['depth']:.2f} fps, infrared {f['ir']:.2f} fps "
               f"(nominal {p['nominal_fps']:g}); IMU {f['imu']:.1f} samples a second; {p['flushed_at_open']} stale framesets thrown away at open; "
               f"empty reads {p['empty_reads']}; {p['counters']}")
    out.append("depth, numbers only:")
    out.append(_depth_line("at once", p["depth_at_start"]))
    out.append(_depth_line("after 2 s", p["depth_after_2s"]))
    lv = p["levels"]
    if lv:
        out.append(f"mean level of one frame (0..255): colour {lv['color_mean_level']:.1f}"
                   + (f", infrared {lv['ir_mean_level']:.1f} ({lv['ir_size']})" if lv["ir_mean_level"] is not None else ", no infrared frame"))
    e = p["exposure"]
    if e:
        out.append(f"colour exposure: auto was {'on' if e['auto_before'] else 'off'} and had chosen {e['auto_chose']}; one frame allows {e['limit']}; "
                   f"wrote {e['wrote']}, read back {e['read_back']}; auto is now {'on' if e['auto_after'] else 'off'}"
                   + (f"; gain {e['gain']}" if "gain" in e else "") + " (units as the device counts them; 100 us each is assumed, not confirmed)")
    else:
        out.append("colour exposure: not locked (see the notes)")
    i = p["imu"]
    if i["gravity_unit"]:
        g = i["gravity_unit"]
        out.append(f"IMU: gravity ({g[0]:.3f}, {g[1]:.3f}, {g[2]:.3f}) as a unit vector in the colour frame; the accelerometer's "
                   f"reading was {i['magnitude_m_s2']:.3f} m/s^2 long before normalising; {i['samples']} samples")
        if i["rotation_to_colour"] is not None:
            rows = "; ".join(" ".join(f"{v:+.3f}" for v in row) for row in i["rotation_to_colour"])
            out.append(f"     accelerometer-to-colour rotation the device gave: [{rows}]")
    else:
        out.append("IMU: no accelerometer sample arrived")
    t = p.get("timestamps")
    if t:
        a, dc, sc, dd = t["arrival_step"], t["device_color_step"], t["system_color_step"], t["device_depth_step"]
        out.append(f"timestamps over {t['frames']} frames (the daemon uses ARRIVAL, on its own clock):")
        out.append(f"  arrival step: median {a['median_ms']:.2f} ms, min {a['min_ms']:.2f}, max {a['max_ms']:.2f}")
        out.append(f"  device stamp (colour) step: median {dc['median_ms']:.2f} ms, min {dc['min_ms']:.2f}, max {dc['max_ms']:.2f}; "
                   f"{dc['zero_or_backwards']} steps of zero or backwards; first value {t['first_device_color_us']} us")
        if dd.get("n"):
            out.append(f"  device stamp (depth) step: median {dd['median_ms']:.2f} ms, min {dd['min_ms']:.2f}, max {dd['max_ms']:.2f}; "
                       f"{dd['zero_or_backwards']} steps of zero or backwards")
        out.append(f"  SDK system stamp (colour) step: median {sc['median_ms']:.2f} ms, min {sc['min_ms']:.2f}, max {sc['max_ms']:.2f}; "
                   f"first value {t['first_system_color_us']} us (the SDK's own arrival time, on the wall clock)")
        dead = dc["zero_or_backwards"] == dc["n"]
        ag = t.get("agreement")
        if dead:
            out.append("  the device stamps do not move at all: Windows is withholding the frame metadata they come from "
                       "(the UVC metadata registration has not been done). They are unusable; arrival stamps are not affected.")
        else:
            if ag and "jitter_ms" in ag:
                out.append(f"  device clock against the arrival clock over {ag['span_s']:.1f} s: "
                           f"{'sane and monotonic' if ag['usable'] else str(ag['zero_or_backwards']) + ' stamps did not advance'}; "
                           f"drift {ag['drift_ppm']:+.0f} ppm; jitter {ag['jitter_ms']:.3f} ms (standard deviation about the line), "
                           f"{ag['worst_ms']:.2f} ms at worst. The two clocks have different zeros: there is no offset to report, only this.")
            if t["color_vs_depth_device_ms"]:
                cd = t["color_vs_depth_device_ms"]
                out.append(f"  frame sync: colour and depth device stamps in one frameset differ by {cd['median']:.2f} ms (median), "
                           f"{cd['p95']:.2f} ms (p95), {cd['max']:.2f} ms at most")
        lag = t.get("sdk_system_minus_global_ms")
        if lag:
            out.append(f"  SDK arrival minus the device stamp carried onto the host clock ('global' stamp): median {lag['median']:.2f} ms, "
                       f"p95 {lag['p95']:.2f}, min {lag['min']:.2f}, max {lag['max']:.2f} (global stamps supported: {p.get('global_timestamp_supported')})")
        else:
            out.append(f"  the SDK gave no 'global' stamp (supported: {p.get('global_timestamp_supported')}): "
                       "the camera's capture-to-arrival latency cannot be read this way")
    il = p["interleave"]
    out.append("laser interleave (read, not switched on): " + ", ".join(f"{k}={v}" for k, v in il.items()))
    for note in p["notes"]:
        out.append(f"note: {note}")
    return "\n".join(out)


__all__ = ["run_probe", "format_probe", "depth_numbers", "SourceError"]
