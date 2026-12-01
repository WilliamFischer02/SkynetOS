"""
lift.py against a hand whose every joint is known.

A skeleton is posed, projected through known intrinsics, and rendered to an aligned depth image with
the faults a stereo camera has. The lifted joints must land within a stated distance of the truth.
The measured errors are PRINTED (run pytest with -s): they are what the report quotes.

Truth is the SKIN in front of each joint, because that is what depth measures. The distance to the
joint centres inside the hand is printed beside it and not asserted: it holds a constant few
millimetres of tissue that the lifting does not correct for.
"""
from __future__ import annotations

import numpy as np
import pytest

import perception_synth as synth
from gesture_daemon.perception import lift

# ── stated tolerances, millimetres ───────────────────────────────────────────────────────────────
PALM_MEAN_MM = 3.0            # palm centre, open and tilted hands
PALM_WORST_MM = 6.0
PALM_FOLDED_WORST_MM = 13.0   # palm centre when two fingers are folded over their knuckles
TIP_MEAN_MM = 8.0             # fingertips against the skin, a model with perfect relative depth
TIP_WORST_MM = 20.0
TIP_DEGRADED_MEAN_MM = 10.0   # ... a model 20 % short in depth, 6 mm noisy, 1 px noisy in the image
TIP_DEGRADED_WORST_MM = 35.0

RESOLUTIONS = [(640, 480), (640, 360), (848, 480), (1280, 720)]
POSES = [
    dict(yaw=0, pitch=0, roll=0, curl=(0, 0, 0, 0, 0)),
    dict(yaw=25, pitch=0, roll=10, curl=(0, 0, 0, 0, 0)),
    dict(yaw=0, pitch=30, roll=-15, curl=(0.1, 0.1, 0.1, 0.1, 0.1)),
    dict(yaw=-20, pitch=-20, roll=30, curl=(0.2, 0.3, 0.3, 0.3, 0.3)),
    dict(yaw=10, pitch=15, roll=0, curl=(0.3, 0.1, 0.1, 0.9, 0.9)),      # a peace-like hand
]
DISTANCES = [0.45, 0.60, 0.80]


def _lift_case(intr, pose, distance, rng, *, model='ideal', background='near'):
    h = synth.hand(position=(0.04, -0.02, distance), **pose)
    clean = synth.render(h, intr)
    px_true = synth.project(h.joints, intr)
    bg = distance + 0.09 if background == 'near' else distance + 0.60
    depth = synth.corrupt(clean, rng, background_m=bg, noise_mm=3.0, tip_holes=px_true[[8, 16, 20]],
                          tip_hole_px=max(3, int(round(4 * intr.width / 640))), shift_px=(1, 1))
    if model == 'ideal':
        px, rel = synth.model_output(h, intr)
    else:
        px, rel = synth.model_output(h, intr, rng=rng, px_noise=1.0 * intr.width / 640, depth_scale=0.8, depth_noise_m=0.006)
    out = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size, ref_bones_m=h.bones)
    return h, out


def _errors(h, out, intr):
    surface = np.linalg.norm(out.joints - h.surface, axis=1) * 1e3
    centre = np.linalg.norm(out.joints - h.joints, axis=1) * 1e3
    palm = float(np.linalg.norm(out.palm - palm_truth(h, intr)) * 1e3)
    literal = float(abs(out.palm_depth_literal_m - np.median(h.surface[list(synth.ANCHORS), 2])) * 1e3)
    return surface, centre, palm, literal


def palm_truth(h, intr):
    """The contract's palm (hand-frame.ts): the anchors' centre in the image, at the MEDIAN of their depths."""
    anchors = list(synth.ANCHORS)
    uv = synth.project(h.joints[anchors], intr).mean(axis=0)
    return intr.deproject(uv, np.median(h.surface[anchors, 2]))


@pytest.mark.parametrize('width,height', RESOLUTIONS)
@pytest.mark.parametrize('model', ['ideal', 'degraded'])
def test_lifted_joints_land_near_truth(width, height, model, monkeypatch):
    intr = synth.intrinsics(width, height)
    rng = np.random.default_rng(7)
    palm, folded, tips_surface, tips_centre, all_surface, measured = [], [], [], [], [], []
    for pose in POSES:
        for distance in DISTANCES:
            for background in ('near', 'far'):
                h, out = _lift_case(intr, pose, distance, rng, model=model, background=background)
                surface, centre, palm_err, _ = _errors(h, out, intr)
                (folded if pose is POSES[-1] else palm).append(palm_err)
                tips_surface.extend(surface[list(synth.TIPS)])
                tips_centre.extend(centre[list(synth.TIPS)])
                all_surface.extend(surface)
                measured.append(out.depth_valid.mean())
                assert out.anchor_ok
    # The same folded hands with the palm read through the model's shape, for the comparison only.
    monkeypatch.setattr(lift, 'PALM_SHAPE_AWARE', True)
    rng2 = np.random.default_rng(7)
    shaped = [_errors(*_lift_case(intr, POSES[-1], d, rng2, model=model, background=bg), intr)[2]
              for d in DISTANCES for bg in ('near', 'far')]
    palm, folded, tips_surface, tips_centre = np.array(palm), np.array(folded), np.array(tips_surface), np.array(tips_centre)
    print(f'\nMEASURED lift {width}x{height} model={model:8s} | '
          f'palm, open and tilted hands (n={len(palm)}): mean {palm.mean():.2f} worst {palm.max():.2f} mm | '
          f'palm, two fingers folded over their knuckles (n={len(folded)}): mean {folded.mean():.2f} worst {folded.max():.2f} mm '
          f'(shape-aware option: mean {np.mean(shaped):.2f} worst {np.max(shaped):.2f}) | '
          f'fingertips vs skin (n={len(tips_surface)}): mean {tips_surface.mean():.2f} worst {tips_surface.max():.2f} mm | '
          f'fingertips vs joint centres: mean {tips_centre.mean():.2f} worst {tips_centre.max():.2f} mm | '
          f'all joints vs skin: mean {np.mean(all_surface):.2f} mm | measured-depth share {np.mean(measured):.2f}')
    assert palm.mean() <= PALM_MEAN_MM and palm.max() <= PALM_WORST_MM
    assert folded.max() <= PALM_FOLDED_WORST_MM
    if model == 'ideal':
        assert tips_surface.mean() <= TIP_MEAN_MM and tips_surface.max() <= TIP_WORST_MM
    else:
        assert tips_surface.mean() <= TIP_DEGRADED_MEAN_MM and tips_surface.max() <= TIP_DEGRADED_WORST_MM


def test_fingertip_holes_fall_back_to_model_depth():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(1)
    h = synth.hand(position=(0.0, 0.0, 0.6))
    px, rel = synth.model_output(h, intr)
    depth = synth.corrupt(synth.render(h, intr), rng, background_m=None, tip_holes=px[list(synth.TIPS)], tip_hole_px=6)
    out = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size)
    assert not out.depth_valid[list(synth.TIPS)].any(), 'a fingertip in a hole cannot have measured depth'
    assert out.depth_valid[list(synth.ANCHORS)].all()
    assert (out.joint_conf[list(synth.TIPS)] == lift.CONF_MODEL_DEPTH).all()
    err = np.linalg.norm(out.joints - h.surface, axis=1)[list(synth.TIPS)] * 1e3
    print(f'\nMEASURED fallback: fingertips all in holes, model depth used: mean {err.mean():.2f} worst {err.max():.2f} mm')
    assert err.max() <= TIP_WORST_MM


def test_background_inside_the_gate_is_not_taken_for_a_finger():
    """A desk 8 cm behind the fingers is inside +/-12 cm. The bone rule must refuse it."""
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(2)
    h = synth.hand(position=(0.0, 0.0, 0.6))
    clean = synth.render(h, intr)
    px, rel = synth.model_output(h, intr)
    px = px.copy()
    px[[8, 12]] += (9.0, 0.0)                    # two fingertips' landmarks slip sideways, off the finger
    depth = synth.corrupt(clean, rng, background_m=0.68, edge=False, speckle=0.0)
    seen = depth[int(round(px[8, 1])), int(round(px[8, 0]))]
    assert abs(int(seen) - 680) < 15, 'the test is only a test if that landmark really sits on the background'
    out = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size, ref_bones_m=h.bones)
    assert not out.depth_valid[8] and not out.depth_valid[12]
    z_err = np.abs(out.joints[[8, 12], 2] - h.surface[[8, 12], 2]) * 1e3
    print(f'\nMEASURED background 80 mm behind two slipped fingertips: depth error after the bone rule {z_err.max():.1f} mm (untreated: 80)')
    assert z_err.max() <= 20.0


def test_bone_length_check_trips_on_a_stretched_hand():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(3)
    reference = synth.hand(position=(0.0, 0.0, 0.6)).bones

    normal = synth.hand(position=(0.0, 0.0, 0.6), yaw=15, pitch=10)
    px, rel = synth.model_output(normal, intr)
    depth = synth.corrupt(synth.render(normal, intr), rng, background_m=1.2)
    ok = lift.lift_hand(px, rel, depth, intr, hand_size_m=normal.size, ref_bones_m=reference)
    assert ok.bones_checked and ok.bones_ok, f'a true hand must pass: ratios {ok.bone_ratio}'

    stretched = synth.hand(position=(0.0, 0.0, 0.6), yaw=15, pitch=10, stretch={(5, 6): 1.4, (6, 7): 1.4})
    px, rel = synth.model_output(stretched, intr)
    depth = synth.corrupt(synth.render(stretched, intr), rng, background_m=1.2)
    bad = lift.lift_hand(px, rel, depth, intr, hand_size_m=normal.size, ref_bones_m=reference)
    worst = float(np.abs(bad.bone_ratio - 1).max())
    print(f'\nMEASURED bone check: true hand worst bone off by {np.abs(ok.bone_ratio - 1).max() * 100:.1f} %, '
          f'hand with the index stretched 40 % worst bone off by {worst * 100:.1f} % (trips above {lift.BONE_TOLERANCE * 100:.0f} %)')
    assert bad.bones_checked and not bad.bones_ok
    assert (bad.joint_conf[[6, 7, 8]] <= lift.CONF_BONE_FAIL).all(), 'the stretched finger is low confidence'
    # Changed 2026-11-30: a failed bone used to cap all 21 joints (CONF_FRAME_FAIL was 0.5). On a real
    # hand that cap fell on 81 % of frames. It now lowers the joints at its own far end and no others.
    rest = np.setdiff1d(np.arange(21), [6, 7, 8])
    assert (bad.joint_conf[rest] >= lift.CONF_MODEL_DEPTH).all(), 'and ONLY that finger: the rest keep what their depth earned'
    assert bad.bones_bad.sum() == 2 and bad.bones_bad[[5, 6]].all()
    # The check is on its own too.
    passed, ratio, flagged = lift.check_bones(stretched.joints, reference)
    assert not passed and flagged[5] and flagged[6] and flagged.sum() == 2


def test_the_check_is_not_armed_without_a_reference():
    intr = synth.intrinsics(640, 480)
    h = synth.hand(position=(0.0, 0.0, 0.6), stretch={(5, 6): 1.4})
    px, rel = synth.model_output(h, intr)
    depth = synth.corrupt(synth.render(h, intr), np.random.default_rng(4), background_m=1.2)
    out = lift.lift_hand(px, rel, depth, intr)
    assert not out.bones_checked and out.bones_ok and out.bone_ratio is None


def test_no_depth_guesses_distance_from_size_and_says_so():
    intr = synth.intrinsics(640, 480)
    h = synth.hand(position=(0.05, 0.0, 0.7))
    px, rel = synth.model_output(h, intr)
    for depth in (None, np.zeros((480, 640), np.uint16)):
        out = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size)
        assert not out.anchor_ok and not out.depth_valid.any()
        assert (out.joint_conf == lift.CONF_NO_ANCHOR).all()
        assert abs(out.palm_depth_m - 0.7) / 0.7 < 0.05
    print(f'\nMEASURED no depth: distance from apparent size {out.palm_depth_m:.3f} m (truth 0.700)')


def test_a_hand_of_the_wrong_size_for_its_depth_is_marked():
    intr = synth.intrinsics(640, 480)
    h = synth.hand(position=(0.0, 0.0, 0.6))
    px, rel = synth.model_output(h, intr)
    depth = synth.corrupt(synth.render(h, intr), np.random.default_rng(5), background_m=1.2)
    right = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size)
    wrong = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size * 1.5)
    assert right.scale_ok and not wrong.scale_ok
    assert (wrong.joint_conf <= lift.CONF_FRAME_FAIL).all()


def test_landmarks_off_the_image_do_not_crash():
    intr = synth.intrinsics(640, 480)
    h = synth.hand(position=(0.52, 0.0, 0.6))            # half out of the right edge
    px, rel = synth.model_output(h, intr)
    depth = synth.corrupt(synth.render(h, intr), np.random.default_rng(6), background_m=1.2)
    out = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size)
    assert np.isfinite(out.joints).all() and np.isfinite(out.palm).all()
    off = (px[:, 0] < 0) | (px[:, 0] > 639.5) | (px[:, 1] < 0) | (px[:, 1] > 479.5)
    assert off.any() and not out.depth_valid[off & ((px[:, 0] > 642) | (px[:, 0] < -3))].any()


def test_held_still_jitter_of_the_palm():
    """
    A hand held perfectly still, 300 frames, fresh depth noise each frame. The system is later
    judged on 5 mm raw. Noise model: 3 mm per pixel (independent), 1 mm common to the whole frame,
    3 % speckle holes and a ragged edge, both redrawn every frame.
    """
    intr = synth.intrinsics(640, 480)
    for distance in (0.60, 0.80):
        h = synth.hand(position=(0.03, 0.01, distance), yaw=10, pitch=10)
        clean = synth.render(h, intr)
        rows = []
        for label, px_noise, z_noise in (('depth noise only', 0.0, 0.0), ('depth noise + 1 px landmark noise', 1.0, 0.0),
                                         ('depth noise + 1 px landmark noise + 4 mm model-depth noise', 1.0, 0.004)):
            rng = np.random.default_rng(11)
            palms, tips = [], []
            for _ in range(300):
                depth = synth.corrupt(clean, rng, background_m=distance + 0.5, noise_mm=3.0, common_mm=1.0)
                px, rel = synth.model_output(h, intr, rng=rng, px_noise=px_noise, depth_noise_m=z_noise)
                out = lift.lift_hand(px, rel, depth, intr, hand_size_m=h.size, ref_bones_m=h.bones)
                palms.append(out.palm)
                tips.append(out.joints[8])
            palms, tips = np.array(palms, dtype=np.float64), np.array(tips, dtype=np.float64)
            palm_dev = np.linalg.norm(palms - palms.mean(axis=0), axis=1) * 1e3
            tip_dev = np.linalg.norm(tips - tips.mean(axis=0), axis=1) * 1e3
            rms, p95 = float(np.sqrt(np.mean(palm_dev ** 2))), float(np.percentile(palm_dev, 95))
            axis_rms = (palms - palms.mean(axis=0)).std(axis=0) * 1e3
            rows.append((label, rms, p95))
            print(f'\nMEASURED jitter at {distance:.2f} m, {label}: palm RMS {rms:.2f} mm, p95 {p95:.2f} mm '
                  f'(x {axis_rms[0]:.2f}, y {axis_rms[1]:.2f}, z {axis_rms[2]:.2f}); '
                  f'index fingertip RMS {np.sqrt(np.mean(tip_dev ** 2)):.2f} mm, p95 {np.percentile(tip_dev, 95):.2f} mm')
        assert rows[0][1] <= 5.0, 'held-still palm jitter under depth noise must be inside the 5 mm raw target'
        assert rows[1][1] <= 5.0 and rows[2][1] <= 5.0
