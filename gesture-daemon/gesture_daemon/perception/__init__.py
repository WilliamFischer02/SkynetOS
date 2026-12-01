"""
Perception: the landmark model on colour frames, and the maths that lifts 21 image landmarks to
metric 3D with the Gemini 335's aligned depth (docs/13-GESTURE.md).

    landmarks.py   the LandmarkModel interface and what stands behind it
    lift.py        21 image points + aligned depth -> 21 joints in metres (camera frame)
    segment.py     presence from depth alone, and the crop the model is allowed to see
    planes.py      the desk plane, the palm's normal, camera -> desk from gravity
    pipeline.py    Perception: the four above tied together, each stage timed

The daemon core imports `Perception` and nothing else. The landmark runtime is imported only when a
model is created, so the maths can be imported and tested without it.
"""
from .pipeline import Perception

__all__ = ['Perception']
