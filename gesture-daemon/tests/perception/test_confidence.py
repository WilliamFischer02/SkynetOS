"""
What each confidence means, held one rule at a time (lift.py "What a confidence means"; perception/pipeline.py).

Written on 2026-11-30, after the first recordings of a real hand showed that one failed bone was
capping all 21 joints, halving the hand's confidence, and freezing its size. tests/test_real_hand.py
holds the same rules against that recording; here each is isolated on a synthetic hand whose truth
is known.
"""
from __future__ import annotations

import numpy as np
import pytest

import perception_synth as synth
from gesture_daemon import wire_bounds
from gesture_daemon.perception import Perception, lift
from gesture_daemon.perception import pipeline as P
from gesture_daemon.perception.landmarks import HandDetection
from gesture_daemon.types import Capture

#: SkynetOS does not believe an aperture taken from unmeasured depth with a fingertip under this
#: (packages/shared/gesture-os.ts `minTipConf`).
MIN_TIP_CONF = 0.3


class Oracle:
    """A landmark model that reports the hands it was told about, with a score of its own choosing."""

    name = 'oracle'

    def __init__(self, intr, score=0.95, **model):
        self.intr, self.score, self.model, self.hands = intr, score, model, []

    def warm(self):
        return {'name': self.name, 'runtime': 'cpu', 'warm_ms': 0.0}

    def detect(self, color_rgb, t_ns, roi=None):
        out = []
        for h in self.hands:
            px, rel_px = synth.model_output(h, self.intr, **self.model)
            image = (px / (self.intr.width, self.intr.height)).astype(np.float32)
            out.append(HandDetection(image, (rel_px / self.intr.width).astype(np.float32), 'left' if h.left else 'right', self.score))
        return out

    def close(self):
        pass


def _capture(intr, hands, rng, seq=0, depth=True, **corrupt):
    corrupt.setdefault('background_m', 1.6)
    depth_mm = synth.corrupt(synth.render(hands, intr), rng, noise_mm=3.0, **corrupt) if depth else None
    return Capture(seq=seq, t_capture_ns=seq * 16_666_667, color=np.zeros((intr.height, intr.width, 3), np.uint8),
                   depth_mm=depth_mm, ir=None, intrinsics=intr, gravity=None)


# --------------------------------------------------------------------------- the hand's confidence


@pytest.mark.parametrize('case', ['measured', 'no depth', 'a stretched bone', 'a size the calibration contradicts', 'size not settled'])
def test_the_hands_confidence_is_the_models_score_and_nothing_in_lifting_lowers_it(case):
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(0)
    true_hand = synth.hand(position=(0.0, 0.0, 0.6))
    hand, calibration, depth = true_hand, None, True
    if case == 'no depth':
        depth = False
    elif case == 'a stretched bone':
        hand = synth.hand(position=(0.0, 0.0, 0.6), stretch={(9, 10): 1.5})
        calibration = {'hand_size_m': {'left': None, 'right': true_hand.size},
                       'bone_lengths_m': {'left': None, 'right': true_hand.bones.tolist()}}
    elif case == 'a size the calibration contradicts':
        calibration = {'hand_size_m': {'left': None, 'right': true_hand.size * 1.5}}
    for score in (0.55, 0.83, 0.99):
        oracle = Oracle(intr, score=score)
        oracle.hands = [hand]
        perception = Perception(model=oracle, calibration=calibration)
        obs = perception.process(_capture(intr, hand, rng, depth=depth)).hands[0]
        assert obs.conf == pytest.approx(score), f'{case}: the hand carries the model\'s {score}'
    # ...while the joints say what happened, each in its own way.
    if case == 'no depth':
        assert (obs.joint_conf < MIN_TIP_CONF).all()
    elif case == 'a stretched bone':
        assert (obs.joint_conf[[10, 11, 12]] <= lift.CONF_BONE_FAIL).all() and obs.joint_conf[[0, 5, 8, 16, 20]].min() >= 0.6
    elif case == 'a size the calibration contradicts':
        assert (obs.joint_conf <= lift.CONF_FRAME_FAIL).all()
    elif case == 'size not settled':
        assert obs.joint_conf.max() == pytest.approx(lift.CONF_MEASURED * P.SIZE_SETTLING_FACTOR)


def test_the_two_frame_wide_confidences_and_the_failed_bone_are_under_the_pinch_floor_and_the_rest_are_over():
    """The daemon never vouches for a guessed distance or a broken bone; it does vouch for model depth, which is how a pinch looks."""
    assert max(lift.CONF_NO_ANCHOR, lift.CONF_FRAME_FAIL, lift.CONF_BONE_FAIL) < MIN_TIP_CONF
    over = (lift.CONF_MEASURED, lift.CONF_MODEL_DEPTH, lift.CONF_FLAT_DEPTH)
    assert min(over) >= MIN_TIP_CONF and min(over) * P.SIZE_SETTLING_FACTOR >= MIN_TIP_CONF, 'settling never switches a hand off'
    assert max(lift.CONF_NO_ANCHOR, lift.CONF_FRAME_FAIL, lift.CONF_BONE_FAIL) * P.SIZE_SETTLING_FACTOR < MIN_TIP_CONF


def test_joint_confidence_says_where_each_depth_came_from():
    measured = np.zeros(21, dtype=bool)
    measured[[0, 5, 9]] = True
    conf = lift.joint_confidence(measured, anchor_ok=True, has_model_depth=True)
    assert (conf[measured] == lift.CONF_MEASURED).all() and (conf[~measured] == np.float32(lift.CONF_MODEL_DEPTH)).all()
    flat = lift.joint_confidence(measured, anchor_ok=True, has_model_depth=False)
    assert (flat[~measured] == np.float32(lift.CONF_FLAT_DEPTH)).all()
    guessed = lift.joint_confidence(measured, anchor_ok=False, has_model_depth=True)
    assert (guessed == np.float32(lift.CONF_NO_ANCHOR)).all(), 'no anchor: the one case that lowers every joint for want of depth'
    blamed = np.zeros(21, dtype=bool)
    blamed[[5, 12]] = True
    marked = lift.joint_confidence(measured, anchor_ok=True, has_model_depth=True, blamed=blamed)
    assert marked[5] == marked[12] == np.float32(lift.CONF_BONE_FAIL)
    assert np.array_equal(np.delete(marked, [5, 12]), np.delete(conf, [5, 12])), 'and no other joint moved'


# --------------------------------------------------------------------------- the bone check


def _open_hand_joints():
    return synth.hand(position=(0.0, 0.0, 0.6)).joints.copy()


def test_the_bone_check_is_one_sided_a_short_bone_is_foreshortening_a_long_one_is_wrong():
    joints = _open_hand_joints()
    reference = lift.bone_lengths(joints)
    everything = np.ones(21, dtype=bool)
    bad, ratio = lift.judge_bones(joints, everything, reference)
    assert not bad.any() and np.allclose(ratio, 1.0, atol=1e-5)

    short = joints.copy()
    short[8] = short[7] + (short[8] - short[7]) * 0.3          # the index fingertip bone at 30 % of its length
    bad, ratio = lift.judge_bones(short, everything, reference)
    assert ratio[lift.BONES.index((7, 8))] == pytest.approx(0.3, abs=1e-3) and not bad.any(), 'short is never a failure'

    long = joints.copy()
    long[8] = long[7] + (long[8] - long[7]) * 1.21
    bad, _ = lift.judge_bones(long, everything, reference)
    assert bad[lift.BONES.index((7, 8))] and bad.sum() == 1, 'more than 20 % long, both ends measured: it fails'
    barely = joints.copy()
    barely[8] = barely[7] + (barely[8] - barely[7]) * 1.19
    assert not lift.judge_bones(barely, everything, reference)[0].any()


def test_a_bone_with_an_end_on_model_depth_is_judged_only_on_what_no_depth_could_repair():
    joints = _open_hand_joints()
    reference = lift.bone_lengths(joints)
    measured = np.ones(21, dtype=bool)
    measured[8] = False                                          # the index fingertip's depth is the model's guess
    tip_bone = lift.BONES.index((7, 8))

    # Pushed 30 mm along its own ray, the way a wrong depth moves a joint: the bone is twice as long in 3D...
    deep = joints.copy()
    deep[8] = deep[8] * (1 + 0.030 / float(np.linalg.norm(deep[8])))
    bad, ratio = lift.judge_bones(deep, measured, reference)
    assert ratio[tip_bone] > 1.5 and not bad.any(), 'a depth error on a model-depth joint is what 0.6 already says'
    # ...and the same skeleton with that depth MEASURED fails, because then it is a claim about the world.
    assert lift.judge_bones(deep, np.ones(21, dtype=bool), reference)[0][tip_bone]

    # Moved sideways in the image by twice the bone: no depth along that ray brings it back. That fails either way.
    aside = joints.copy()
    aside[8] = aside[8] + np.array([2.2 * reference[tip_bone], 0.0, 0.0])
    bad, _ = lift.judge_bones(aside, measured, reference)
    assert bad[tip_bone]


def test_a_bone_the_reference_does_not_know_is_not_judged():
    joints = _open_hand_joints()
    reference = lift.bone_lengths(joints).astype(np.float64)
    tip_bone = lift.BONES.index((7, 8))
    reference[tip_bone] = np.nan
    stretched = joints.copy()
    stretched[8] = stretched[7] + (stretched[8] - stretched[7]) * 3.0
    bad, ratio = lift.judge_bones(stretched, np.ones(21, dtype=bool), reference)
    assert not bad.any() and np.isnan(ratio[tip_bone]) and np.isfinite(np.delete(ratio, tip_bone)).all()
    assert not lift.judge_bones(stretched, np.ones(21, dtype=bool), None)[0].any()
    assert not lift.judge_bones(stretched, np.ones(21, dtype=bool), np.full(20, np.nan))[0].any()


def test_a_failed_bone_lowers_the_joints_at_its_far_end_and_no_others():
    def blamed(*bones):
        bad = np.zeros(20, dtype=bool)
        bad[[lift.BONES.index(b) for b in bones]] = True
        return sorted(np.flatnonzero(lift.blamed_joints(bad)).tolist())

    assert blamed() == []
    assert blamed((7, 8)) == [8]                                   # a fingertip bone: the tip
    assert blamed((6, 7)) == [7, 8]                                # mid-finger: that joint and what is beyond it on the finger
    assert blamed((5, 6)) == [6, 7, 8]
    assert blamed((0, 5)) == [5], 'a wrist-to-knuckle bone marks the knuckle, not the whole finger'
    assert blamed((0, 5), (0, 9)) == [5, 9]
    assert blamed((0, 5), (0, 9), (0, 13)) == [0], 'three of the wrist\'s five bones: it is the wrist that moved'
    assert blamed((0, 1), (0, 5), (0, 9), (0, 13), (0, 17), (11, 12)) == [0, 12]
    assert blamed((2, 3), (15, 16)) == [3, 4, 16]


def test_a_finger_pointing_at_the_lens_with_its_depth_unresolved_is_not_marked():
    """
    Foreshortening, the way it really arrives: the fingers lean toward the lens, the fingertips'
    depth is holes, and the model's depth is too shallow. The lifted finger bones come out SHORT.
    That is what a real hand looks like, and it must not cost the fingertips their confidence.
    """
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(5)
    reference = synth.hand(position=(0.0, 0.0, 0.6)).bones
    leaning = synth.hand(position=(0.0, 0.0, 0.6), pitch=-50)
    px, rel = synth.model_output(leaning, intr, depth_scale=0.25)
    depth = synth.corrupt(synth.render(leaning, intr), rng, background_m=1.6,
                          tip_holes=px[[6, 7, 8, 10, 11, 12, 14, 15, 16, 18, 19, 20]], tip_hole_px=7)
    out = lift.lift_hand(px, rel, depth, intr, ref_bones_m=reference)
    finger_bones = [lift.BONES.index(b) for b in ((6, 7), (7, 8), (10, 11), (11, 12), (14, 15), (15, 16))]
    print(f'\nMEASURED foreshortening: fingers leaning 50 degrees toward the lens, depth unresolved: finger bones lifted at '
          f'{np.nanmin(out.bone_ratio[finger_bones]):.2f} to {np.nanmax(out.bone_ratio[finger_bones]):.2f} of their length; '
          f'failed bones {int(out.bones_bad.sum())}')
    assert np.nanmin(out.bone_ratio[finger_bones]) < 1 - lift.BONE_TOLERANCE, 'the test is only a test if a bone really came out short'
    assert out.bones_ok and (out.joint_conf[list(synth.TIPS)] >= MIN_TIP_CONF).all()


# --------------------------------------------------------------------------- the reference: learned, and kept learning


def test_the_reference_takes_a_bone_only_when_both_its_ends_were_measured_and_arms_bone_by_bone():
    ref = P.BoneReference(window=50, min_samples=10)
    bones = np.linspace(0.02, 0.09, 20)
    measured = np.ones(21, dtype=bool)
    measured[8] = False                                           # the index fingertip is never measured
    tip_bone = lift.BONES.index((7, 8))
    for i in range(9):
        ref.add(bones, measured)
    assert ref.lengths() is None and ref.armed == 0, 'not armed before its tenth sample'
    ref.add(bones, measured)
    lengths = ref.lengths()
    assert ref.armed == 19 and np.isnan(lengths[tip_bone]) and np.allclose(np.delete(lengths, tip_bone), np.delete(bones, tip_bone))
    for i in range(10):
        ref.add(bones, np.ones(21, dtype=bool))
    assert ref.armed == 20 and ref.lengths()[tip_bone] == pytest.approx(bones[tip_bone])


def test_the_reference_is_a_median_it_shrugs_off_bad_frames_and_follows_the_hand():
    rng = np.random.default_rng(1)
    ref = P.BoneReference(window=200, min_samples=30)
    bones = np.linspace(0.02, 0.09, 20)
    everything = np.ones(21, dtype=bool)
    for i in range(200):
        sample = bones * (1 + rng.normal(0, 0.02, 20))
        if i % 10 == 0:
            sample = sample * 2.5                                  # one frame in ten is rubbish
        ref.add(sample, everything)
    assert np.abs(ref.lengths() / bones - 1).max() < 0.02, 'a tenth of the frames being 150 % long moves the median under 2 %'
    # It is not learned once and held: a different hand at the desk replaces it within one window.
    for i in range(200 + P.REF_REFRESH_SAMPLES):
        ref.add(bones * 1.15, everything)
    assert np.allclose(ref.lengths(), bones * 1.15, rtol=1e-6)


def test_the_running_reference_is_learned_only_from_an_open_frontal_measured_hand():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(2)
    oracle = Oracle(intr)
    perception = Perception(model=oracle)
    fist = synth.hand(position=(0.0, 0.0, 0.6), curl=(0.2, 0.9, 0.9, 0.9, 0.9))
    oracle.hands = [fist]
    for i in range(P.REF_MIN_SAMPLES + 20):
        perception.process(_capture(intr, fist, rng, seq=i))
    assert perception.lifter.bones_for('right') is None, 'a fist teaches the reference nothing'
    assert not perception.lifter.size_for('right')[1], 'and does not settle the size'

    open_hand = synth.hand(position=(0.0, 0.0, 0.6))
    oracle.hands = [open_hand]
    for i in range(P.REF_MIN_SAMPLES + 5):
        obs = perception.process(_capture(intr, open_hand, rng, seq=200 + i)).hands[0]
    learned = perception.lifter.bones_for('right')
    armed = np.isfinite(learned)
    assert armed.sum() >= 16
    # The lift measures skin, not joint centres, so a learned bone is a few per cent off the skeleton's. It is still that bone.
    assert np.abs(learned[armed] / open_hand.bones[armed] - 1).max() < 0.15
    assert perception.lifter.size_for('right')[1] and obs.joint_conf.max() == pytest.approx(lift.CONF_MEASURED)
    assert perception.lifter.bones_for('left') is not None, 'the other hand borrows it: they are mirror images'


def test_calibrated_bone_lengths_replace_the_learned_ones():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(3)
    hand = synth.hand(position=(0.0, 0.0, 0.6))
    oracle = Oracle(intr)
    oracle.hands = [hand]
    perception = Perception(model=oracle)
    for i in range(P.REF_MIN_SAMPLES + 5):
        perception.process(_capture(intr, hand, rng, seq=i))
    assert perception.lifter.bones_for('right') is not None
    calibrated = (hand.bones * 1.02).tolist()
    perception.set_calibration({'hand_size_m': {'left': None, 'right': hand.size}, 'bone_lengths_m': {'left': None, 'right': calibrated}})
    assert np.allclose(perception.lifter.bones_for('right'), calibrated) and np.allclose(perception.lifter.bones_for('left'), calibrated)
    perception.set_calibration(None)
    assert not np.allclose(perception.lifter.bones_for('right'), calibrated), 'and without them it is back to what it learned'


# --------------------------------------------------------------------------- the size: a ruler


def test_size_is_always_inside_the_range_the_daemon_emits_whatever_it_is_fed():
    rng = np.random.default_rng(4)
    size = P.HandSize()
    assert size.value() == pytest.approx(lift.DEFAULT_HAND_SIZE_M) and not size.settled
    for raw in (0.039, 0.296, 0.552, float('nan'), float('inf'), -1.0, 0.0):       # the sizes real frames produced on 2026-11-30
        size.add(raw, reference_pose=True)
        assert size.value() == pytest.approx(lift.DEFAULT_HAND_SIZE_M) and not size.settled, 'garbage is not a sample'
    for _ in range(2000):
        size.add(float(rng.uniform(0.0, 0.6)), reference_pose=bool(rng.random() < 0.3))
        assert wire_bounds.SIZE_MIN_M <= size.value() <= wire_bounds.SIZE_MAX_M
    for calibrated in (0.01, 0.9):
        assert wire_bounds.SIZE_MIN_M <= P.HandSize(calibrated).value() <= wire_bounds.SIZE_MAX_M
    assert wire_bounds.MIN_HAND_SIZE_M < wire_bounds.SIZE_MIN_M < wire_bounds.SIZE_MAX_M < wire_bounds.MAX_HAND_SIZE_M


def test_size_settles_on_the_open_hand_then_holds_through_other_poses_and_moves_with_new_open_frames():
    size = P.HandSize()
    for _ in range(P.SIZE_SETTLE_FRAMES - 1):
        size.add(0.190, reference_pose=True)
    assert not size.settled
    size.add(0.190, reference_pose=True)
    assert size.settled and size.value() == pytest.approx(0.190)
    for _ in range(500):
        size.add(0.235, reference_pose=False)                     # a pinch, a fist: the frame's own arithmetic runs long
    assert size.value() == pytest.approx(0.190), 'a fist is not a new measurement of the hand'
    for _ in range(P.SIZE_WINDOW_FRAMES):
        size.add(0.180, reference_pose=True)                      # ...but it is not frozen: open frames move it
    assert size.value() == pytest.approx(0.180)


def test_the_provisional_size_starts_at_the_assumed_hand_and_is_never_pulled_more_than_two_thirds_of_the_way():
    default = lift.DEFAULT_HAND_SIZE_M
    assert P.provisional_size([]) == default
    assert P.provisional_size([0.230]) == pytest.approx(default + (0.230 - default) / (1 + P.SIZE_PRIOR_FRAMES))
    assert P.provisional_size([0.230] * P.SIZE_PRIOR_FRAMES) == pytest.approx((default + 0.230) / 2)
    # Out of the reference pose a frame's own size ran 185 to 246 mm on a hand that reads 194 open: with both hands'
    # windows full of the worst of that (0.24 is the most a sample can be), the provisional figure is 222 mm, not 240.
    both_full = [wire_bounds.SIZE_MAX_M] * (2 * P.SIZE_WINDOW_FRAMES)
    assert P.provisional_size(both_full) == pytest.approx(default + (wire_bounds.SIZE_MAX_M - default) * 2 / 3)
    size = P.HandSize()
    for _ in range(P.SIZE_WINDOW_FRAMES):
        size.add(0.230, reference_pose=False)
    assert not size.settled and size.value() == pytest.approx((default + 0.230) / 2)


def test_before_the_size_settles_it_is_provisional_and_the_joints_say_so():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(6)
    fist = synth.hand(position=(0.0, 0.0, 0.6), curl=(0.2, 0.9, 0.9, 0.9, 0.9))
    oracle = Oracle(intr)
    oracle.hands = [fist]
    perception = Perception(model=oracle)
    for i in range(40):
        obs = perception.process(_capture(intr, fist, rng, seq=i)).hands[0]
        assert wire_bounds.SIZE_MIN_M <= obs.size_m <= wire_bounds.SIZE_MAX_M
        assert obs.joint_conf.max() <= lift.CONF_MEASURED * P.SIZE_SETTLING_FACTOR + 1e-6
    measured = obs.joint_conf[obs.depth_valid]
    assert measured.size and np.allclose(measured[measured > 0.5], lift.CONF_MEASURED * P.SIZE_SETTLING_FACTOR)
    # A calibrated size is settled from the first frame.
    calibrated = Perception(model=oracle, calibration={'hand_size_m': {'left': None, 'right': 0.191}})
    obs = calibrated.process(_capture(intr, fist, rng, seq=99)).hands[0]
    assert obs.size_m == pytest.approx(0.191) and obs.joint_conf.max() == pytest.approx(lift.CONF_MEASURED)


def test_one_hands_settled_size_serves_the_other_and_unsettled_hands_pool_what_they_have():
    lifter = P.HandLifter()
    for _ in range(150):
        lifter._sizes.setdefault('left', P.HandSize()).add(0.200, reference_pose=False)
        lifter._sizes.setdefault('right', P.HandSize()).add(0.230, reference_pose=False)
    # 300 frames between them, median 0.215: believed as much as the assumed 0.185 is, so half way.
    assert lifter.size_for('left') == lifter.size_for('right') == (pytest.approx(0.200), False)
    for _ in range(P.SIZE_SETTLE_FRAMES):
        lifter._sizes['right'].add(0.195, reference_pose=True)
    assert lifter.size_for('right') == (pytest.approx(0.195), True)
    assert lifter.size_for('left') == (pytest.approx(0.195), True), 'the left hand is the right hand\'s mirror image'


# --------------------------------------------------------------------------- what is not a hand is left out


def test_a_detection_that_is_not_hand_sized_at_its_depth_is_omitted_and_counted_and_the_hand_beside_it_stays():
    intr = synth.intrinsics(640, 480)
    rng = np.random.default_rng(7)
    real = synth.hand(position=(-0.12, 0.0, 0.6))
    tiny = synth.hand(position=(0.12, 0.0, 0.6), scale=0.3, left=True)      # 57 mm from wrist to fingertip, at arm's length
    oracle = Oracle(intr)
    oracle.hands = [real, tiny]
    perception = Perception(model=oracle)
    result = perception.process(_capture(intr, [real, tiny], rng))
    assert [h.side for h in result.hands] == ['right'] and result.presence
    assert perception.omitted == 1 and perception.omitted_why == {'not-hand-sized': 1}
    assert abs(result.hands[0].size_m - real.size) / real.size < 0.08
    # And the left hand's size was not taught 57 mm by it: the next real left hand reads as a hand.
    left = synth.hand(position=(0.12, 0.0, 0.6), left=True)
    oracle.hands = [real, left]
    hands = perception.process(_capture(intr, [real, left], rng, seq=1)).hands
    assert len(hands) == 2 and all(wire_bounds.SIZE_MIN_M <= h.size_m <= wire_bounds.SIZE_MAX_M for h in hands)
    assert abs(hands[1].size_m - left.size) / left.size < 0.08


@pytest.mark.parametrize('size_m, palm_z, expected', [
    (0.190, 0.60, None), (0.069, 0.60, 'not-hand-sized'), (0.070, 0.60, None), (0.361, 0.60, 'not-hand-sized'), (0.360, 0.60, None),
    (0.190, 6.5, 'out-of-reach'), (0.190, -0.2, 'out-of-reach'), (float('nan'), 0.60, 'not-finite'),
])
def test_what_makes_a_lift_undescribable(size_m, palm_z, expected):
    joints = synth.hand(position=(0.0, 0.0, 0.6)).joints
    joints = joints + np.array([0.0, 0.0, palm_z - 0.6])
    lifted = lift.result_from_joints(joints, np.ones(21, dtype=bool), joints[[0, 5, 9, 13, 17]].mean(axis=0))
    lifted.size_m = size_m
    assert P.HandLifter.undescribable(lifted) == expected
    # With no palm anchor the size is the assumed one by construction, so it is not evidence either way.
    if expected == 'not-hand-sized':
        lifted.anchor_ok = False
        assert P.HandLifter.undescribable(lifted) is None


def test_the_ranges_nest_omitted_outside_emitted_inside_the_sanitisers():
    assert P.RAW_SIZE_MIN_M < wire_bounds.SIZE_MIN_M < wire_bounds.SIZE_MAX_M < P.RAW_SIZE_MAX_M
    assert wire_bounds.MIN_HAND_SIZE_M < P.RAW_SIZE_MIN_M and P.RAW_SIZE_MAX_M < wire_bounds.MAX_HAND_SIZE_M
    assert wire_bounds.REACH_MAX_M < wire_bounds.MAX_METRES
