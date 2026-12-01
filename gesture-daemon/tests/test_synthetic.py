"""The synthetic source is deterministic, paced, and its depth image carries the hand at its true distance."""
from __future__ import annotations

import time

import numpy as np

from gesture_daemon.oracle import OraclePerception, depth_presence
from gesture_daemon.sources.synthetic import BACKGROUND_MM, SyntheticSource, pinch_amount
from gesture_daemon.types import PALM_ANCHORS, Capture


def _capture(src: SyntheticSource, seq: int) -> Capture:
    depth, color, ir = src.render(seq)
    return Capture(seq=seq, t_capture_ns=0, color=color, depth_mm=depth, ir=ir, intrinsics=src.intrinsics, gravity=src.gravity())


def test_the_same_seq_always_renders_the_same_arrays():
    a, b = SyntheticSource(), SyntheticSource()
    for seq in (0, 77, 250, 431):
        da, ca, ia = a.render(seq)
        db, cb, ib = b.render(seq)
        assert np.array_equal(da, db) and np.array_equal(ca, cb) and np.array_equal(ia, ib)
    assert not np.array_equal(a.render(0)[0], a.render(30)[0])     # and the scene does move


def test_capture_shapes_and_types_are_the_contract():
    src = SyntheticSource(realtime=False)
    src.open()
    cap = src.read()
    assert cap.color.shape == (480, 640, 3) and cap.color.dtype == np.uint8
    assert cap.depth_mm.shape == (480, 640) and cap.depth_mm.dtype == np.uint16
    assert cap.ir.shape == (480, 640) and cap.ir.dtype == np.uint8
    assert (cap.intrinsics.width, cap.intrinsics.height) == (640, 480)
    assert abs(np.linalg.norm(cap.gravity) - 1.0) < 1e-9
    assert (cap.depth_mm == 0).any() and (cap.depth_mm == BACKGROUND_MM).any()      # a hole, and a background


def test_the_script_has_one_hand_then_two_and_a_pinch():
    src = SyntheticSource()
    assert [h["side"] for h in src.truth(0)] == ["right"]
    assert sorted(h["side"] for h in src.truth(int(5 * 60))) == ["left", "right"]
    assert pinch_amount(0.5) == 0.0 and pinch_amount(1.5) == 1.0
    open_hand = src.truth(30)[0]["joints"]
    pinched = src.truth(int(1.5 * 60))[0]["joints"]
    assert np.linalg.norm(open_hand[4] - open_hand[8]) > 0.06
    assert np.linalg.norm(pinched[4] - pinched[8]) < 0.012        # index to thumb
    # A pinch barely moves the palm: the anchors keep their shape.
    a = open_hand[list(PALM_ANCHORS)] - open_hand[0]
    b = pinched[list(PALM_ANCHORS)] - pinched[0]
    assert np.allclose(np.linalg.norm(a, axis=1), np.linalg.norm(b, axis=1), atol=1e-6)


def test_oracle_lift_through_the_depth_image_matches_the_true_hand():
    """True 2D points + rendered depth -> metres. The lift's error is measured against the script's truth."""
    src = SyntheticSource()
    oracle = OraclePerception(src)
    palm_err, joint_err, valid_share = [], [], []
    for seq in range(0, 600, 7):
        truth = {h["side"]: h for h in src.truth(seq)}
        result = oracle.process(_capture(src, seq))
        assert result.presence is True
        assert sorted(h.side for h in result.hands) == sorted(truth)
        for hand in result.hands:
            t = truth[hand.side]["joints"].astype(np.float64)
            true_palm = t[list(PALM_ANCHORS)].mean(axis=0)
            palm_err.append(float(np.linalg.norm(hand.palm[:2] - true_palm[:2])))
            valid = hand.depth_valid
            joint_err.extend(np.linalg.norm(hand.joints[valid] - t[valid], axis=1).tolist())
            valid_share.append(float(valid.mean()))
            assert hand.joints.shape == (21, 3) and hand.joints.dtype == np.float32
            assert abs(np.linalg.norm(hand.palm_normal) - 1.0) < 1e-5
            assert hand.palm_normal[2] < 0                         # palm toward the lens
            assert 0.17 < hand.size_m < 0.21
    p95 = float(np.percentile(joint_err, 95))
    print(f"\noracle lift over {len(palm_err)} hands: palm xy error max {max(palm_err) * 1000:.2f} mm; "
          f"measured-depth joints: median {np.median(joint_err) * 1000:.2f} mm, p95 {p95 * 1000:.2f} mm; "
          f"{np.mean(valid_share):.1%} of joints had measured depth")
    assert max(palm_err) < 0.004
    assert p95 < 0.025            # nearer parts of the hand occlude farther joints, as they would for a camera
    assert np.mean(valid_share) > 0.9


def test_presence_needs_no_model():
    src = SyntheticSource()
    assert depth_presence(src.render(0)[0]) is True
    assert depth_presence(np.full((480, 640), BACKGROUND_MM, dtype=np.uint16)) is False
    assert depth_presence(np.zeros((480, 640), dtype=np.uint16)) is False
    assert depth_presence(None) is False


def test_realtime_pacing_is_the_nominal_rate():
    src = SyntheticSource(fps=60.0)
    src.open()
    src.read()
    t0 = time.perf_counter()
    stamps = [src.read().t_capture_ns for _ in range(90)]
    elapsed = time.perf_counter() - t0
    measured = 90 / elapsed
    print(f"\nsynthetic source alone: {measured:.2f} fps over {elapsed:.2f} s (nominal 60)")
    assert abs(measured - 60.0) < 60.0 * 0.05
    assert all(b > a for a, b in zip(stamps, stamps[1:]))          # stamped on the daemon clock, strictly rising
    assert src.delivered.color == 91 and src.delivered.depth == 91


def test_a_finite_script_ends_with_a_source_error():
    import pytest

    from gesture_daemon.sources import SourceError

    src = SyntheticSource(realtime=False, frames=3)
    src.open()
    assert [src.read().seq for _ in range(3)] == [0, 1, 2]
    with pytest.raises(SourceError):
        src.read()
