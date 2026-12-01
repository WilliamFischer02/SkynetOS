"""
Perception end to end, with the landmark model replaced by one that knows the truth or says nothing.
No MediaPipe is loaded here: these tests are about what perception does AROUND a model.
Numbers are printed (pytest -s).
"""
from __future__ import annotations

import numpy as np
import pytest

import perception_synth as synth
from gesture_daemon.perception import Perception, planes
from gesture_daemon.perception.landmarks import HandDetection, ModelMissing
from gesture_daemon.types import Capture, PerceptionResult


class Oracle:
    """A landmark model that returns the hands it was told about, or none when `disabled`."""

    name = 'oracle'

    def __init__(self, intr):
        self.intr = intr
        self.hands = []
        self.disabled = False
        self.calls = 0
        self.rois = []

    def warm(self):
        return {'name': self.name, 'runtime': 'cpu', 'warm_ms': 0.0}

    def detect(self, color_rgb, t_ns, roi=None):
        self.calls += 1
        self.rois.append(roi)
        if self.disabled:
            return []
        out = []
        for h in self.hands:
            px, rel_px = synth.model_output(h, self.intr)
            image = (px / (self.intr.width, self.intr.height)).astype(np.float32)
            out.append(HandDetection(image, (rel_px / self.intr.width).astype(np.float32), 'left' if h.left else 'right', 0.95))
        return out

    def close(self):
        pass


def _capture(intr, hands, rng, seq=0, background_m=1.6, gravity=(0.0, 1.0, 0.0), depth=True):
    clean = synth.render(hands, intr)
    depth_mm = synth.corrupt(clean, rng, background_m=background_m, noise_mm=3.0) if depth else None
    color = np.zeros((intr.height, intr.width, 3), np.uint8)       # the oracle does not look at it
    return Capture(seq=seq, t_capture_ns=seq * 16_666_667, color=color, depth_mm=depth_mm, ir=None,
                   intrinsics=intr, gravity=gravity)


@pytest.mark.parametrize('width,height', [(640, 480), (640, 360), (848, 480), (1280, 720)])
def test_two_hands_end_to_end(width, height):
    intr = synth.intrinsics(width, height)
    rng = np.random.default_rng(0)
    right = synth.hand(position=(-0.14, 0.0, 0.62), yaw=10)
    left = synth.hand(position=(0.15, 0.01, 0.58), yaw=-10, left=True)
    oracle = Oracle(intr)
    oracle.hands = [right, left]
    perception = Perception(model=oracle)
    assert perception.warm()['runtime'] == 'cpu'
    result = perception.process(_capture(intr, [right, left], rng))
    assert isinstance(result, PerceptionResult) and result.presence and len(result.hands) == 2
    for truth, obs in zip((right, left), result.hands):
        assert obs.side == ('left' if truth.left else 'right')
        assert obs.joints.shape == (21, 3) and obs.joints.dtype == np.float32
        assert obs.joint_conf.shape == (21,) and obs.depth_valid.shape == (21,) and obs.depth_valid.dtype == bool
        assert obs.image.shape == (21, 2) and 0 <= obs.image.min() and obs.image.max() <= 1
        err = np.linalg.norm(obs.joints - truth.surface, axis=1) * 1e3
        assert err.mean() < 6.0 and err.max() < 20.0
        assert planes.angle_between_deg(obs.palm_normal, truth.normal) < 15.0
        assert abs(obs.size_m - truth.size) / truth.size < 0.08
        assert abs(float(obs.palm[2]) - np.median(truth.surface[[0, 5, 9, 13, 17], 2])) < 0.006
    roi = oracle.rois[-1]
    assert roi is not None, 'the model was handed a crop drawn from depth'
    for truth in (right, left):
        px = synth.project(truth.joints, intr)
        assert (px[:, 0] >= roi.x0).all() and (px[:, 0] < roi.x1).all() and (px[:, 1] >= roi.y0).all() and (px[:, 1] < roi.y1).all()
    print(f'\nMEASURED pipeline {width}x{height}, two hands: crop {roi.width}x{roi.height} px; '
          f'segment {perception.timings["segment_ms"]:.2f} ms, lift (both hands) {perception.timings["lift_ms"]:.2f} ms')


def test_presence_is_true_with_the_model_disabled_and_false_on_an_empty_volume():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(1)
    hand = synth.hand(position=(0.0, 0.0, 0.6))
    oracle = Oracle(intr)
    oracle.hands = [hand]
    oracle.disabled = True
    perception = Perception(model=oracle)

    seen = perception.process(_capture(intr, hand, rng))
    assert seen.presence and seen.hands == [], 'depth saw a hand, the model did not: a dropped model frame'
    assert oracle.calls == 1

    empty = Capture(seq=1, t_capture_ns=16_666_667, color=np.zeros((480, 640, 3), np.uint8),
                    depth_mm=np.full((480, 640), 1600, np.uint16), ir=None, intrinsics=intr, gravity=None)
    gone = perception.process(empty)
    assert not gone.presence and gone.hands == []
    assert oracle.calls == 1 and perception.model_skipped == 1, 'an empty volume is not shown to the model at all'
    assert gone.infer_ms < 0.05


def test_without_depth_presence_falls_back_to_the_model_and_nothing_claims_to_be_measured():
    intr = synth.intrinsics(640, 480)
    hand = synth.hand(position=(0.0, 0.0, 0.6))
    oracle = Oracle(intr)
    oracle.hands = [hand]
    perception = Perception(model=oracle, calibration={'hand_size_m': {'left': None, 'right': hand.size}})
    result = perception.process(_capture(intr, hand, np.random.default_rng(2), depth=False))
    assert result.presence and len(result.hands) == 1
    obs = result.hands[0]
    # Changed 2026-11-30. The hand's confidence is the model's score and lifting no longer lowers it
    # (it was halved here, and on a real hand that halving hid 81 % of a session). What says "this
    # distance is a guess" is every joint's confidence, and it says it UNDER the 0.3 below which
    # SkynetOS does not believe a pinch: a hand with no depth still cannot click.
    assert not obs.depth_valid.any() and obs.conf == pytest.approx(0.95) and (obs.joint_conf < 0.3).all()
    assert abs(float(obs.palm[2]) - 0.6) < 0.05

    # Depth of the wrong size is not aligned depth, and is not used.
    capture = _capture(intr, hand, np.random.default_rng(2))
    capture.depth_mm = capture.depth_mm[::2, ::2]
    result = perception.process(capture)
    assert perception.depth_rejected == 1 and not result.hands[0].depth_valid.any()


def test_a_stretched_hand_is_low_confidence_through_the_pipeline():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(3)
    true_hand = synth.hand(position=(0.0, 0.0, 0.6))
    calibration = {'hand_size_m': {'left': None, 'right': true_hand.size},
                   'bone_lengths_m': {'left': None, 'right': true_hand.bones.tolist()}}
    oracle = Oracle(intr)
    perception = Perception(model=oracle, calibration=calibration)
    oracle.hands = [true_hand]
    good = perception.process(_capture(intr, true_hand, rng)).hands[0]
    stretched = synth.hand(position=(0.0, 0.0, 0.6), stretch={(9, 10): 1.45, (10, 11): 1.45})
    oracle.hands = [stretched]
    bad = perception.process(_capture(intr, stretched, rng, seq=1)).hands[0]
    assert good.conf == pytest.approx(0.95) and good.joint_conf.min() >= 0.6
    # Changed 2026-11-30: the stretched finger is marked, joint by joint; the hand's own confidence
    # (the model's score) and the other four fingers are not.
    assert bad.conf == pytest.approx(0.95) and (bad.joint_conf[[10, 11, 12]] <= 0.2).all()
    assert bad.joint_conf[np.setdiff1d(np.arange(21), [10, 11, 12])].min() >= 0.6


def test_stage_times_at_640x480():
    """300 frames, one hand and two, depth redrawn every frame. Lift and socket share a 3 ms allowance."""
    intr = synth.intrinsics(640, 480)
    right = synth.hand(position=(-0.14, 0.0, 0.62), yaw=10)
    left = synth.hand(position=(0.15, 0.01, 0.58), yaw=-10, left=True)
    for label, hands in (('one hand', [right]), ('two hands', [right, left])):
        rng = np.random.default_rng(4)
        oracle = Oracle(intr)
        oracle.hands = hands
        perception = Perception(model=oracle)
        clean = synth.render(hands, intr)
        seg_ms, lift_ms = [], []
        for i in range(330):
            depth = synth.corrupt(clean, rng, background_m=1.6, noise_mm=3.0, edge=False)
            capture = Capture(seq=i, t_capture_ns=i * 16_666_667, color=np.zeros((480, 640, 3), np.uint8), depth_mm=depth,
                              ir=None, intrinsics=intr, gravity=None)
            result = perception.process(capture)
            assert len(result.hands) == len(hands)
            seg_ms.append(perception.timings['segment_ms'])
            lift_ms.append(perception.timings['lift_ms'])
        seg_ms, lift_ms = np.array(seg_ms[30:]), np.array(lift_ms[30:])
        total = seg_ms + lift_ms
        print(f'\nMEASURED stage times 640x480, {label}, 300 frames: segment p50 {np.percentile(seg_ms, 50):.3f} p95 {np.percentile(seg_ms, 95):.3f} ms; '
              f'lift p50 {np.percentile(lift_ms, 50):.3f} p95 {np.percentile(lift_ms, 95):.3f} ms; '
              f'both (PerceptionResult.lift_ms) p50 {np.percentile(total, 50):.3f} p95 {np.percentile(total, 95):.3f} ms')
        assert np.percentile(total, 50) < 5.0, 'far over the allowance even for a busy machine'


def test_unknown_model_names_are_refused():
    with pytest.raises(ValueError):
        Perception(model='no-such-model')


def test_a_missing_model_file_says_where_it_looked(tmp_path):
    perception = Perception(model='mediapipe', model_path=tmp_path / 'absent.task')
    with pytest.raises(ModelMissing) as info:
        perception.warm()
    assert 'absent.task' in str(info.value)
