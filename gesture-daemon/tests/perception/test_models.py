"""
The landmark models themselves: what can be checked without a picture of a hand.

  - The crop geometry of the top-down model (pure maths, always runs).
  - That each real model loads and reports what it runs on. These need the model file and its
    runtime on the machine, and are SKIPPED, not failed, where either is missing. No camera is
    opened and no image is read: the models are warmed on noise.

How well a model finds a real hand cannot be tested here. That was measured once on a public
photograph (the report beside this code) and waits for the Gemini 335 for the rest.
"""
from __future__ import annotations

import numpy as np
import pytest

from gesture_daemon.perception import landmarks
from gesture_daemon.perception.landmarks import create_model, default_model_path

import perception_synth as synth


def test_tracking_crop_stands_the_hand_upright_and_holds_it():
    litert_hands = pytest.importorskip('gesture_daemon.perception.litert_hands')
    intr = synth.intrinsics(640, 480)
    for roll in (0.0, 90.0, -90.0, 180.0, 37.0):
        hand = synth.hand(position=(0.05, -0.02, 0.6), roll=roll)
        px = synth.project(hand.joints, intr)
        roi = litert_hands._roi_from_landmarks(px)
        matrix = roi.matrix()
        # Image pixels -> crop pixels: the inverse of the crop's own affine.
        inverse = np.linalg.inv(np.vstack([matrix, [0, 0, 1]]))[:2]
        crop = px @ inverse[:, :2].T + inverse[:, 2]
        assert crop.min() > 0.05 * 224 and crop.max() < 0.95 * 224, f'roll {roll}: the whole hand must be inside the crop'
        assert crop[12, 1] < crop[0, 1] - 60, f'roll {roll}: fingers up, wrist down, in the crop'
        assert abs(crop[9, 0] - crop[0, 0]) < 12, f'roll {roll}: the hand stands upright'
        # And back again: a crop pixel returns to the image pixel it came from.
        again = crop @ matrix[:, :2].T + matrix[:, 2]
        assert np.allclose(again, px, atol=1e-6)


def test_relative_depth_from_world_landmarks_is_in_image_widths():
    intr = synth.intrinsics(640, 480)
    hand = synth.hand(position=(0.0, 0.0, 0.6), pitch=30)
    px = synth.project(hand.joints, intr)
    world = hand.joints - hand.joints.mean(axis=0)            # what MediaPipe calls world landmarks
    rel = landmarks._world_depth_in_widths(px, world, intr.width)
    truth_px = (hand.joints[:, 2] - hand.joints[0, 2]) * intr.fx / 0.6
    # Weak perspective on a hand tilted 30 degrees: good to about 5 % of the hand's own depth range.
    assert np.abs(rel * intr.width - truth_px).max() < 4.0


def test_mediapipe_loads_and_says_cpu():
    pytest.importorskip('mediapipe')
    if not default_model_path().is_file():
        pytest.skip(f'no model at {default_model_path()}')
    model = create_model('mediapipe')
    info = model.warm()
    print(f'\nMEASURED warm: {info}')
    assert info['runtime'] == 'cpu' and info['warm_ms'] > 0
    assert model.detect(np.zeros((480, 640, 3), np.uint8), 1_000_000_000) == [], 'a black frame holds no hand'
    model.close()


def test_litert_loads_and_says_what_it_runs_on():
    pytest.importorskip('ai_edge_litert')
    if not default_model_path().is_file():
        pytest.skip(f'no model at {default_model_path()}')
    model = create_model('litert')
    info = model.warm()
    print(f'\nMEASURED warm: {info}' + (f' (GPU not used: {model.gpu_note})' if model.gpu_note else ''))
    assert info['runtime'] in ('gpu', 'cpu') and info['warm_ms'] > 0
    assert (info['runtime'] == 'gpu') == (model.gpu_note == '')
    from gesture_daemon.perception.segment import Rect
    assert model.detect(np.zeros((480, 640, 3), np.uint8), 0, boxes=[Rect(200, 100, 400, 300)]) == []
    model.close()
