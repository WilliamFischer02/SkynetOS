"""
The parts of the Orbbec source that need no camera: choosing stream profiles from what a device
offers, reading a connection string, comparing firmware, converting frame bytes.

The profile tables below are modelled on the Gemini 335 datasheet (V1.6), not read from a device.
Nothing here imports the SDK or opens anything.
"""
from __future__ import annotations

import numpy as np
import pytest

from gesture_daemon.sources import SourceError
from gesture_daemon.sources import orbbec as O
from gesture_daemon.sources.orbbec import Prof


def color_profiles() -> list[Prof]:
    out = []
    for w, h, rates in ((1920, 1080, (30, 15)), (1280, 720, (60, 30, 15)), (640, 480, (60, 30)), (640, 360, (60, 30)),
                        (424, 240, (60, 30))):
        for fps in rates:
            for fmt in ("MJPG", "YUYV", "RGB"):
                out.append(Prof(w, h, fps, fmt, len(out)))
    return out


def depth_profiles() -> list[Prof]:
    out = []
    for w, h, rates in ((1280, 800, (30, 15)), (1280, 720, (30, 15)), (848, 480, (60, 30)), (640, 480, (90, 60, 30)),
                        (640, 360, (90, 60, 30)), (424, 240, (90, 60))):
        for fps in rates:
            out.append(Prof(w, h, fps, "Y16", len(out)))
    return out


def ir_profiles() -> list[Prof]:
    return [Prof(p.width, p.height, p.fps, fmt, i * 2 + j) for i, p in enumerate(depth_profiles()) for j, fmt in enumerate(("Y8", "Y16"))]


def d2c_like_the_datasheet(color: Prof) -> list[Prof]:
    """Hardware alignment only targets colour at 640x480 and smaller, from depth 848x480 or smaller."""
    if (color.width, color.height) not in O.COLOR_SIZES:
        return []
    return [Prof(p.width, p.height, p.fps, p.fmt, i) for i, p in enumerate(depth_profiles())
            if p.width <= 848 and p.height <= 480 and p.fps == color.fps]


def test_plan_prefers_60_fps_colour_the_camera_can_align_to_and_depth_848x480():
    plan = O.plan_streams(color_profiles(), d2c_like_the_datasheet, depth_profiles(), ir_profiles())
    assert (plan.color.width, plan.color.height, plan.color.fps, plan.color.fmt) == (640, 480, 60, "RGB")
    assert (plan.depth.width, plan.depth.height, plan.depth.fps) == (848, 480, 60)
    assert plan.align == "hw" and plan.reasons == []
    assert (plan.ir.width, plan.ir.height, plan.ir.fps, plan.ir.fmt) == (848, 480, 60, "Y8")


def test_plan_never_picks_1280x720_colour_when_it_cannot_be_hardware_aligned():
    plan = O.plan_streams(color_profiles(), d2c_like_the_datasheet, depth_profiles(), ir_profiles())
    assert (plan.color.width, plan.color.height) != (1280, 720)


def test_plan_reads_what_is_offered_rather_than_assuming_848x480():
    def only_640(color: Prof) -> list[Prof]:
        return [p for p in d2c_like_the_datasheet(color) if (p.width, p.height) == (640, 360)]

    plan = O.plan_streams(color_profiles(), only_640, depth_profiles(), ir_profiles())
    assert (plan.depth.width, plan.depth.height) == (640, 360) and plan.align == "hw"
    assert any("848x480" in r for r in plan.reasons)


def test_plan_drops_to_30_fps_and_says_so_when_nothing_aligns_at_60():
    def only_30(color: Prof) -> list[Prof]:
        return [p for p in d2c_like_the_datasheet(color) if p.fps == 30]

    plan = O.plan_streams(color_profiles(), only_30, depth_profiles(), ir_profiles())
    assert plan.color.fps == 30 and plan.depth.fps == 30 and plan.align == "hw"
    assert any("60 fps" in r for r in plan.reasons)


def test_plan_falls_back_to_software_alignment_and_says_so():
    plan = O.plan_streams(color_profiles(), lambda c: [], depth_profiles(), ir_profiles())
    assert plan.align == "sw" and plan.color.fps == 60 and (plan.depth.width, plan.depth.height, plan.depth.fps) == (848, 480, 60)
    assert any("software" in r for r in plan.reasons)


def test_plan_takes_a_cheaper_format_only_when_rgb_is_not_offered():
    no_rgb = [p for p in color_profiles() if p.fmt != "RGB"]
    plan = O.plan_streams(no_rgb, d2c_like_the_datasheet, depth_profiles(), ir_profiles())
    assert plan.color.fmt == "YUYV" and (plan.color.width, plan.color.height, plan.color.fps) == (640, 480, 60)
    with pytest.raises(SourceError):
        O.plan_streams([Prof(640, 480, 60, "H264", 0)], d2c_like_the_datasheet, depth_profiles(), ir_profiles())


def test_plan_without_depth_or_infrared_is_still_a_plan():
    plan = O.plan_streams(color_profiles(), lambda c: [], [], [])
    assert plan.depth is None and plan.ir is None and plan.align == "none"
    plan = O.plan_streams(color_profiles(), d2c_like_the_datasheet, depth_profiles(), [])
    assert plan.ir is None and plan.align == "hw"


@pytest.mark.parametrize("text, kind", [("USB3.2", "usb3"), ("USB3.1", "usb3"), ("usb3.0", "usb3"), ("USB2.0", "usb2"),
                                        ("USB2.1", "usb2"), ("USB1.1", "usb2"), ("Ethernet", "unknown"), ("", "unknown")])
def test_usb_kind(text, kind):
    assert O.usb_kind(text) == kind


def test_firmware_is_read_and_flagged_but_never_updated():
    assert O.parse_version("1.8.10") == (1, 8, 10) and O.parse_version("v1.2.20-rc1") == (1, 2, 20) and O.parse_version("?") == ()
    assert O.firmware_note("1.8.10") is None and O.firmware_note("1.9.0") is None
    assert "update with OrbbecViewer" in O.firmware_note("1.4.60")
    assert "oldest this SDK supports" in O.firmware_note("1.2.10")
    assert "unreadable" in O.firmware_note("")
    assert not hasattr(O.OrbbecSource, "update_firmware")


def test_only_an_orbbec_device_is_ever_chosen():
    webcam = O.FoundDevice(0, "c922 Pro Stream Webcam", 0x046D, 0x085C, "x", "USB2.0")
    gemini = O.FoundDevice(1, "Orbbec Gemini 335", O.ORBBEC_VID, O.GEMINI_335_PID, "CP1", "USB3.2")
    other = O.FoundDevice(2, "Orbbec Astra", O.ORBBEC_VID, 0x0660, "A1", "USB2.0")
    assert O.choose_device([webcam]) is None
    assert O.choose_device([webcam, other, gemini]) is gemini
    assert O.choose_device([webcam, other]) is other
    assert O.choose_device([gemini, other], serial="A1") is other
    assert O.choose_device([gemini], serial="nope") is None


def test_exposure_fits_inside_one_frame():
    assert O.exposure_limit(60.0) == 156          # (16 667 us - 1 000 us) / 100 us
    assert O.exposure_limit(30.0) == 323


def test_colour_bytes_become_rgb_arrays_in_memory():
    rgb = np.arange(4 * 6 * 3, dtype=np.uint8)
    out = O.color_to_rgb(rgb, 6, 4, "RGB")
    assert out.shape == (4, 6, 3) and out[0, 0].tolist() == [0, 1, 2] and out.flags.owndata
    assert O.color_to_rgb(rgb, 6, 4, "BGR")[0, 0].tolist() == [2, 1, 0]
    grey = np.tile(np.array([128, 128], dtype=np.uint8), 4 * 6)               # YUYV mid grey
    out = O.color_to_rgb(grey, 6, 4, "YUYV")
    assert out.shape == (4, 6, 3) and abs(int(out[2, 3, 0]) - 128) < 4
    assert O.color_to_rgb(rgb, 6, 4, "H264") is None
    assert O.color_to_rgb(rgb[:10], 6, 4, "RGB") is None                        # a short frame is refused, not guessed at


def test_infrared_bytes_become_uint8():
    y8 = np.arange(12, dtype=np.uint8)
    assert O.ir_to_u8(y8, 4, 3, "Y8").tolist() == y8.reshape(3, 4).tolist()
    y16 = np.array([0, 256, 65535, 32768] * 3, dtype="<u2").view(np.uint8)
    assert O.ir_to_u8(y16, 4, 3, "Y16")[0].tolist() == [0, 1, 255, 128]
    assert O.ir_to_u8(y8, 4, 3, "Z16") is None


def test_depth_bytes_become_millimetres():
    raw = np.array([0, 550, 1200, 65535, 1, 2], dtype="<u2")
    out = O.depth_to_mm(raw.view(np.uint8), 3, 2, 1.0)
    assert out.dtype == np.uint16 and out.tolist() == [[0, 550, 1200], [65535, 1, 2]] and out.flags.owndata and out.flags.writeable
    assert O.depth_to_mm(raw.view(np.uint8), 3, 2, 0.1).tolist() == [[0, 55, 120], [6554, 0, 0]]     # 0.1 mm units
    assert O.depth_to_mm(raw.view(np.uint8)[:7], 3, 2, 1.0) is None


def test_gravity_is_the_negated_low_passed_accelerometer():
    g = O.GravityFilter()
    assert g.value() is None
    for i in range(200):
        g.add(0.02, -9.80, 0.05, i * 0.005)        # level camera: the reading points up, which is -y
    v = g.value()
    assert np.allclose(v, [0.0, 1.0, 0.0], atol=0.01) and abs(np.linalg.norm(v) - 1.0) < 1e-9
    g.add(0.0, 0.0, 0.0, 1.1)                       # free fall says nothing about direction
    assert g.samples == 200
    rotated = O.GravityFilter()
    rotated.rotation = np.array([[1.0, 0, 0], [0, 0, -1.0], [0, 1.0, 0]])
    rotated.add(0.0, -9.8, 0.0, 0.0)
    assert np.allclose(rotated.value(), [0.0, 0.0, 1.0], atol=1e-9)
