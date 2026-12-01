"""
The gesture home: where the environment, the model weights, the shader compiler and the daemon's
small state files live (docs/13-GESTURE.md § Where data lives). Outside the repo, per machine.

    <home>/venv/                  the Python environment (tools/gesture-install.mjs makes it)
    <home>/models/                landmark model weights
    <home>/dxc/                   dxcompiler.dll and dxil.dll, for the GPU path (fetched by the installer)
    <home>/state/watch-seq.json   each watch key's high-water sequence number (watch.py)

Found in this order: `SKYNET_GESTURE_HOME`; the folder that holds the running interpreter's `venv`
(so a daemon started as `<home>/venv/Scripts/python.exe` finds its own home with nothing set);
`%LOCALAPPDATA%/SkynetOS/gesture`.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

HOME_ENV = "SKYNET_GESTURE_HOME"
DXC_FILES = ("dxcompiler.dll", "dxil.dll")
MODEL_FILE = "hand_landmarker.task"


def gesture_home() -> Path:
    override = (os.environ.get(HOME_ENV) or "").strip()
    if override:
        return Path(override)
    prefix = Path(sys.prefix)
    if prefix.name.lower() == "venv" and prefix.parent != prefix:
        return prefix.parent
    local = os.environ.get("LOCALAPPDATA")
    base = Path(local) if local else Path.home() / "AppData" / "Local"
    return base / "SkynetOS" / "gesture"


def dxc_dir() -> Path:
    return gesture_home() / "dxc"


def state_dir() -> Path:
    return gesture_home() / "state"


def model_path() -> Path | None:
    """`<home>/models/hand_landmarker.task` when it is there, else None (perception then uses its own default)."""
    path = gesture_home() / "models" / MODEL_FILE
    return path if path.is_file() else None
