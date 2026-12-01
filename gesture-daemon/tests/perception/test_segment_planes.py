"""
segment.py and planes.py against scenes whose geometry is known. Numbers are printed (pytest -s).
"""
from __future__ import annotations

import numpy as np
import pytest

import perception_synth as synth
from gesture_daemon.perception import planes, segment

RESOLUTIONS = [(640, 480), (640, 360), (848, 480), (1280, 720)]

# ── stated tolerances ────────────────────────────────────────────────────────────────────────────
PLANE_ANGLE_DEG = 1.0
PLANE_OFFSET_MM = 3.0


def _mm(depth_m: np.ndarray, rng=None, noise_mm: float = 0.0, speckle: float = 0.0) -> np.ndarray:
    d = depth_m.astype(np.float64) * 1e3
    valid = d > 0
    if rng is not None and noise_mm:
        d = d + rng.normal(0, noise_mm, size=d.shape)
    if rng is not None and speckle:
        valid &= rng.random(d.shape) >= speckle
    d[~valid] = 0
    return np.clip(np.rint(d), 0, 65535).astype(np.uint16)


def _arm_scene(intr, hand, toward=(0.0, 0.25, 0.25)):
    """A hand with a forearm behind it, running away from the lens and down out of the picture."""
    wrist = hand.joints[0]
    elbow = wrist + np.asarray(toward)
    return synth.render(hand, intr, extra_spheres=synth.capsule(wrist, elbow, 0.035))


# ── presence ─────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize('width,height', RESOLUTIONS)
def test_presence_from_depth_alone(width, height):
    intr = synth.intrinsics(width, height)
    rng = np.random.default_rng(0)
    hand = synth.hand(position=(0.05, 0.0, 0.6), yaw=15)
    scene = np.where(_arm_scene(intr, hand) > 0, _arm_scene(intr, hand), 1.8)          # a wall 1.8 m away
    seg = segment.segment(_mm(scene, rng, 3.0, 0.03), intr)
    assert seg.presence and len(seg.blobs) == 1
    blob = seg.blobs[0]
    px = synth.project(hand.joints, intr)
    inside = (px[:, 0] >= blob.roi.x0) & (px[:, 0] < blob.roi.x1) & (px[:, 1] >= blob.roi.y0) & (px[:, 1] < blob.roi.y1)
    assert inside.all(), 'the region of interest must hold every joint of the hand'
    assert abs(blob.depth_m - 0.6) < 0.05
    print(f'\nMEASURED presence {width}x{height}: hand at 0.60 m found, blob area {blob.area_m2 * 1e4:.0f} cm2, '
          f'median depth {blob.depth_m:.3f} m, roi {blob.roi.width}x{blob.roi.height} px of {width}x{height}')

    empty = segment.segment(_mm(np.full((height, width), 1.8), rng, 3.0, 0.03), intr)
    assert not empty.presence and empty.blobs == []
    assert not segment.segment(np.zeros((height, width), np.uint16), intr).presence      # no reading at all


def test_presence_ignores_what_is_not_hand_sized():
    intr = synth.intrinsics(640, 480)
    # A torso: a wall-sized thing inside the depth range. Too large to be a hand.
    torso = np.zeros((480, 640), np.float32)
    torso[100:480, 150:500] = 0.75
    assert not segment.segment(_mm(torso), intr).presence
    # Speckle: a few stray readings in range. Too small.
    stray = np.zeros((480, 640), np.float32)
    stray[200:203, 300:303] = 0.5
    assert not segment.segment(_mm(stray), intr).presence


def test_a_hand_in_front_of_a_body_is_cut_from_it_nearest_first():
    intr = synth.intrinsics(640, 480)
    near = synth.hand(position=(-0.12, 0.0, 0.50))
    far = synth.hand(position=(0.16, 0.02, 0.62), left=True)
    scene = synth.render([near, far], intr)
    body = np.zeros_like(scene)
    body[60:480, 120:520] = 0.90                                  # a torso behind both hands, in range
    scene = np.where(scene > 0, scene, body)
    seg = segment.segment(_mm(scene, np.random.default_rng(1), 3.0, 0.02), intr)
    assert seg.presence
    assert len(seg.blobs) >= 1 and abs(seg.blobs[0].depth_m - 0.50) < 0.05, 'nearest first'
    px = synth.project(near.joints, intr)
    roi = seg.blobs[0].roi
    assert ((px[:, 0] >= roi.x0) & (px[:, 0] < roi.x1) & (px[:, 1] >= roi.y0) & (px[:, 1] < roi.y1)).all()
    print(f'\nMEASURED nearest-first: {len(seg.blobs)} blob(s) cut from a torso at 0.90 m; depths '
          + ', '.join(f'{b.depth_m:.2f} m' for b in seg.blobs))


def test_the_calibrated_box_decides_presence():
    intr = synth.intrinsics(640, 480)
    gravity = (0.0, np.cos(np.radians(30)), np.sin(np.radians(30)))        # a camera pitched down 30 degrees
    centre = np.array([0.0, 0.05, 0.60])
    rotation, translation = planes.camera_to_desk(gravity, centre)
    calibration = {'rotation': rotation.ravel().tolist(), 'translation': translation.tolist(),
                   'box': [0.25, 0.15, 0.15], 'desk_y': None, 'keyboard': None,
                   'hand_size_m': {'left': None, 'right': None}}
    volume = segment.Volume.from_calibration(calibration)
    assert volume.calibrated
    inside = synth.hand(position=tuple(centre + (0.05, 0.0, 0.0)))
    outside = synth.hand(position=(0.05, 0.05, 0.95))               # in the default depth range, outside the box
    assert segment.segment(_mm(synth.render(inside, intr)), intr, volume).presence
    assert not segment.segment(_mm(synth.render(outside, intr)), intr, volume).presence
    assert segment.segment(_mm(synth.render(outside, intr)), intr).presence, 'the uncalibrated range would have said yes'
    assert not segment.Volume.from_calibration({'rotation': [1, 2]}).calibrated, 'a malformed calibration is no calibration'


def test_crop_holds_still_until_the_hand_leaves_it():
    tracker = segment.CropTracker()
    first = tracker.update(segment.Rect(200, 150, 320, 290), 640, 480)
    assert tracker.changed and first.contains(segment.Rect(200, 150, 320, 290))
    same = tracker.update(segment.Rect(215, 160, 335, 300), 640, 480)          # the hand moved 15 px
    assert same == first and not tracker.changed
    moved = tracker.update(segment.Rect(420, 150, 540, 290), 640, 480)         # the hand left
    assert tracker.changed and moved != first and moved.contains(segment.Rect(420, 150, 540, 290))
    assert tracker.update(None, 640, 480) is None and tracker.changed
    assert 0 <= moved.x0 < moved.x1 <= 640 and 0 <= moved.y0 < moved.y1 <= 480


# ── planes ───────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize('width,height', [(640, 480), (640, 360)])
def test_desk_plane_is_recovered(width, height):
    """A desk seen from a camera pitched down 35 degrees, with clutter on it, holes and 3 mm of noise."""
    intr = synth.intrinsics(width, height)
    rng = np.random.default_rng(5)
    pitch = np.radians(35.0)
    up = np.array([0.0, -np.cos(pitch), -np.sin(pitch)])           # the desk's normal in the camera frame
    d = 0.45                                                        # the lens is 45 cm above the desk
    desk = synth.plane_depth(intr, up, d)
    desk[desk > 1.9] = 0
    scene = desk.copy()
    hand = synth.hand(position=(0.0, 0.10, 0.55), pitch=-40)
    clutter = synth.render(hand, intr, extra_spheres=(np.array([[0.2, 0.12, 0.6], [-0.25, 0.2, 0.5]]), np.array([0.07, 0.06])))
    scene = np.where(clutter > 0, clutter, scene)
    wall = synth.plane_depth(intr, np.array([0.0, 0.0, -1.0]), 1.2)            # a wall facing the lens
    scene = np.where((scene == 0) | (wall < scene) & (wall > 0), wall, scene)
    depth = _mm(scene, rng, 3.0, 0.05)

    with_gravity = planes.fit_desk_plane(depth, intr, gravity=tuple(-up), rng=np.random.default_rng(1))
    assert with_gravity.ok
    angle = planes.angle_between_deg(with_gravity.normal, up)
    offset = abs(with_gravity.d - d) * 1e3
    print(f'\nMEASURED desk plane {width}x{height}, with gravity: normal off by {angle:.3f} deg, height off by {offset:.2f} mm, '
          f'{with_gravity.inliers} inliers ({with_gravity.share * 100:.0f} %), residual RMS {with_gravity.rms_m * 1e3:.2f} mm')
    assert angle <= PLANE_ANGLE_DEG and offset <= PLANE_OFFSET_MM

    # A hand hovering 60 mm over the desk must measure as 60 mm over it: the keyboard gate's quantity.
    hover = np.array([0.05, 0.0, 0.5])
    hover = hover + up * (0.06 - (hover @ up + d))
    assert abs(float(with_gravity.distance(hover)) - 0.06) < 0.004


def test_plane_fit_survives_outliers_and_is_repeatable():
    rng = np.random.default_rng(9)
    normal = np.array([0.2, -0.9, -0.3])
    normal /= np.linalg.norm(normal)
    basis_a = np.cross(normal, [1.0, 0, 0]); basis_a /= np.linalg.norm(basis_a)
    basis_b = np.cross(normal, basis_a)
    on = rng.uniform(-0.4, 0.4, (3000, 1)) * basis_a + rng.uniform(-0.4, 0.4, (3000, 1)) * basis_b + normal * 0.5
    on = on + normal * rng.normal(0, 0.003, (3000, 1))
    junk = rng.uniform(-0.5, 0.5, (2000, 3)) + normal * 0.5                    # 40 % of the points are not the plane
    pts = np.concatenate([on, junk])
    a = planes.fit_plane_ransac(pts, rng=np.random.default_rng(3))
    b = planes.fit_plane_ransac(pts, rng=np.random.default_rng(3))
    assert a.ok and np.array_equal(a.normal, b.normal), 'the same generator gives the same plane'
    angle = min(planes.angle_between_deg(a.normal, normal), planes.angle_between_deg(-a.normal, normal))
    print(f'\nMEASURED plane fit, 40 % outliers, 3 mm noise: normal off by {angle:.3f} deg, offset off by {abs(abs(a.d) - 0.5) * 1e3:.2f} mm')
    assert angle <= PLANE_ANGLE_DEG and abs(abs(a.d) - 0.5) * 1e3 <= PLANE_OFFSET_MM
    assert not planes.fit_plane_ransac(np.zeros((2, 3))).ok


def test_camera_to_desk_from_gravity():
    # A level camera looking at William: desk +x is his right, which is the image's left.
    rotation, translation = planes.camera_to_desk((0.0, 1.0, 0.0), (0.1, 0.2, 0.6))
    assert np.allclose(rotation, [[-1, 0, 0], [0, -1, 0], [0, 0, 1]])
    assert np.allclose(rotation @ np.array([0.1, 0.2, 0.6]) + translation, 0), 'the box centre is the origin'

    # A camera pitched down 30 degrees and rolled 10.
    r = synth.rot(0, 30, 10)
    gravity = r @ np.array([0.0, 1.0, 0.0])
    rotation, translation = planes.camera_to_desk(gravity, (0.0, 0.1, 0.7))
    assert np.allclose(rotation @ rotation.T, np.eye(3), atol=1e-12) and np.isclose(np.linalg.det(rotation), 1.0)
    assert np.allclose(rotation @ (-gravity), [0, 1, 0]), 'against gravity is +y'
    forward = rotation @ np.array([0.0, 0.0, 1.0])
    assert forward[2] > 0 and abs(forward[0]) < 1e-12, 'out of the lens, made level, is +z'
    with pytest.raises(ValueError):
        planes.camera_to_desk((0.0, 0.0, 0.0), (0, 0, 0.5))
    with pytest.raises(ValueError):
        planes.camera_to_desk((0.0, 0.0, 1.0), (0, 0, 0.5))                   # looking straight down: no heading


def test_palm_normal_points_out_of_the_palm():
    worst = 0.0
    for left in (False, True):
        for yaw, pitch in ((0, 0), (30, 0), (0, 35), (-25, -20)):
            h = synth.hand(position=(0.0, 0.0, 0.6), yaw=yaw, pitch=pitch, left=left)
            side = 'left' if left else 'right'
            n = planes.palm_plane_normal(h.joints, side)
            assert np.isclose(np.linalg.norm(n), 1.0, atol=1e-5)
            worst = max(worst, planes.angle_between_deg(n, h.normal))
    print(f'\nMEASURED palm normal, open hands, either side, four tilts: worst {worst:.2f} deg from truth')
    assert worst <= 12.0
    # Back of the hand to the camera: the normal points away from the lens.
    back = synth.hand(position=(0.0, 0.0, 0.6), yaw=180)
    assert planes.palm_plane_normal(back.joints, 'right')[2] > 0.8
    # A fist says which side is the palm by itself, whatever the model called the hand.
    fist = synth.hand(position=(0.0, 0.0, 0.6), curl=(0.5, 0.9, 0.9, 0.9, 0.9))
    assert planes.angle_between_deg(planes.palm_plane_normal(fist.joints, 'left'), fist.normal) < 25.0
    # Unknown side, flat hand: the side facing the lens.
    flat = synth.hand(position=(0.0, 0.0, 0.6))
    assert planes.palm_plane_normal(flat.joints, 'unknown')[2] < 0
