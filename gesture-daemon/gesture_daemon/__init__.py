"""
gesture-daemon: the Python sidecar that owns the Orbbec Gemini 335 and the watch's UDP socket and
publishes HandFrame v1 on a loopback WebSocket (docs/13-GESTURE.md).

It decides nothing about what a hand means and it can move no cursor: SkynetOS does both.
"""

__version__ = "0.1.0"

#: The wire version, `HAND_FRAME_VERSION` in packages/shared/hand-frame.ts.
HAND_FRAME_VERSION = 1

#: `GESTURE_DAEMON_PORT` and `GESTURE_WATCH_PORT` in packages/shared/hand-frame.ts.
DEFAULT_PORT = 7421
DEFAULT_WATCH_PORT = 7422
