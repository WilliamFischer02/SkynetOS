---
updated: 2026-11-28 (away-mode pass, PLAN level)
---

# XRealMultiview

Goob Entertainment Co. tool: a Windows 11 C++ app that turns XREAL 1S AR glasses plugged into
William's laptop into a multi-monitor workspace (virtual monitors via the Parsec Virtual Display
Driver, captured and composited into the glasses). Found this pass with zero prior codex/board
presence.

## State (per README, v0.1.0 tagged 2026-11-17)
**Canvas mode works**: glasses keep their own head tracking (Anchor + UltraWide 32:9), panels
packed side by side into one 3840x1080 frame. Layouts: `canvas-mirror-wings` (default),
`canvas-2/3`, `canvas-portrait-wings`, `canvas-mirror-wings-fine`, plus user-defined rows in
`%APPDATA%\XRealMultiview\config.json`. Tray icon, cursor fence, window rescue, idle skip, desktop
layout restore on exit/crash.
**World mode (panels fixed in space via the glasses' IMU) is being built and not yet tested by a
person** (`--mode world`).

## Known limits (from README)
Three monitors share the glasses' 3840x1080 screen, so panels are small/flat until World mode
ships bigger/angled ones. Copy-protected video (HBO Max etc.) shows black in a panel. Moving a
*maximized* window off the glasses is unverified.

## Next
1. Finish and get a person to test World mode (IMU-driven, panels fixed in space).
2. Verify maximized-window handoff between the laptop screen and glasses panels.

## Board
No board presence. Same shape as GalacticImmersionMod/ComicCaster — waiting on either a freed
root slot or a GoobOS/personal-tooling room. No phantom proposed, no capacity anywhere.
