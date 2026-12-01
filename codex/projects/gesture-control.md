---
updated: 2026-11-29
status: active — Wave 2 in build on branch `wave2/gesture-engine`; hardware on the desk, camera not yet seen by Windows
---

# Gesture control (M10 replacement) and JARVIS Wave 2

Where to read:
- **The repo's own contract: `docs/13-GESTURE.md`.** Normative. What is built, what is measured, the safety table.
- **The Face's research brief:** "JARVIS Wave 2 — gesture engine and Virtual Workbench: research and build brief", claude.ai artifact Sq71wuPn3ZtncjafPH2oeg (2026-11-20). 15 sections. The design authority behind docs/13; where they differ, docs/13 wins and DECISIONS says why.
- Hardware survey, historical: artifact TREeZzqiiMFGxTdBMb3tW6 (pass 1 2026-11-06, pass 2 2026-11-15). Its WowMouse lines are void.

This file is the codex summary: the Face's of 2026-11-20, then the terminal agent's of 2026-11-29.

## Decided (William, 2026-11-20)
- Hardware: Orbbec Gemini 335 + Samsung Galaxy Watch 7.
- Home: the SkynetOS repo.
- Gestures: open hand moves the cursor; index-to-thumb then open = left click; hold index-to-thumb and move = drag (also his scroll method); peace sign = right click; two hands apart / together = zoom in / out.
- Wave 2 scope: gesture engine; boot systems check; calibration; gesture training with outlier culling; Virtual Workbench (globe fullscreen with the camera inside, one persistent slot per file, last-8 satellites, tendril grab, constructs, Jarvis as an orb of code, other drives as planets).
- Roles: Face = lead researcher; a Claude Code terminal agent directs and builds.

## State on 2026-11-29 (terminal agent, read from the machine)
- **Hardware arrived.** Watch 7 set up with the Android phone. Gemini 335 plugged in, but **Windows has never enumerated it**: no USB device with Orbbec's vendor id (2BC5), present or historical, and no unknown-device entry. That is cable, port or power, before it is software.
- **Repo.** William committed the outstanding work to `main` (`91ec8d4`, "Voice updates"). Baseline `npm run verify` green: 173 files, 2,785 tests. Wave 2 is on `wave2/gesture-engine`.
- **The laptop's console feature is not on GitHub.** The remote has only ever received pushes to `main`; no second branch exists to merge yet.
- **Correction to the brief:** an Android toolchain is already on this machine: Android Studio 2025.2.3 with JDK 21, and an SDK at `Z:\dev\Android\LocalAppData-Android\Sdk` (platform 36, build-tools 36.1.0, adb 36.0.2). adb is simply not on PATH. Nothing large needs installing for the watch app.
- Machine as read today: C: 35 GB free, Z: 751 GB. The PC is wired and the watch is on Wi-Fi, on one home subnet; whether Windows' firewall lets the watch's UDP in depends on the network profile, and a VPN client's "invisible on LAN" setting stops it. Addresses and the rest of the network's detail are not written here: the repo is public.
- **In build, first wave (five agents, ownership by file):** the daemon core (`gesture-daemon/`), perception (landmarks, metric lifting), the OS control machine (`packages/shared/gesture-os.ts`, `os-pointer.ts`), the injector (`src/inject/`, koffi), the watch streamer (`watch/streamer/`). Second wave: main-process wiring, the switch, voice sentences, the systems-check screen in the JARVIS window.

## Corrections on record
- 2026-11-29: "No Android SDK on the PC" was wrong (see above).
- 2026-11-20: WowMouse and Doublepoint's Touch SDK are discontinued. WowMouse left Google Play 2026-03-02 (AppBrain); notice at docs.doublepoint.com. Every earlier recommendation resting on WowMouse or `touch-sdk` is void. The watch route is a Wear OS streamer of our own, with a pinch model trained from camera labels.
- 2026-11-20: the pass-1 guess that the old rig ran MediaPipe on the CPU was wrong. The repo runs MediaPipe Tasks JS on the GPU (3.3–7.7 ms). The limits were camera frame rate (21–26 fps), 2D-only landmarks and jitter.
- 2026-11-18: BLU G33 (Android Go) is not compatible with Galaxy Wearable.

## Design decisions (the brief's; docs/13 is where they are held)
- Python sidecar `gesture-daemon` owns the Gemini (pyorbbecsdk2) and the watch's UDP socket on one clock → HandFrame v1 over ws://127.0.0.1:7421 (loopback only, per-launch token, any `Origin` refused) → the TypeScript decision layers, which run in main.
- Depth supplies scale, distance and segmentation, not finger detail. Palm anchor = median aligned depth at landmarks 0, 5, 9, 13, 17; fingers fall back to model depth scaled by measured hand size.
- Pointer = palm centre. Relative mapping with a clutch, speed-dependent gain, One Euro filter in metres, cursor freeze on closure plus click rewind.
- Left button goes down on pinch contact and up on release. Drag slop. Buttons released on tracking loss.
- Watch on day one: angular velocity (decides which hand is which), orientation, motion energy, haptics. Pinch probability only after our own model reaches ≥ 98 % precision on held-out camera-labelled data. **Added 2026-11-29:** watch datagrams are authenticated (HMAC, key handed over adb), because a watch packet becomes evidence in a click decision.
- Camera-to-watch delay found by cross-correlating angular speed, re-estimated continuously.
- OS input: koffi calling user32 `SendInput` (ABSOLUTE | VIRTUALDESK) from an Electron utility process. Zoom = Ctrl + wheel by default. Windows blocks injected input to elevated windows. **Added 2026-11-29:** no button goes down over a SkynetOS confirmation window; that is how "a gesture never approves" is kept once clicks are real.
- Workbench: keep the hand-written WebGL2 renderer; add a real view/projection camera; Fibonacci-lattice slots (start N = 4,096) with spherical Voronoi borders; least-recently-used eviction; eight satellites; glyph-stream tendril; a director that scores and budgets what is drawn.
- Agent events: Claude Code HTTP hooks as primary (PreToolUse = reach, PostToolUse = grab), stream-json for sessions SkynetOS launches, transcript tail as backfill. The Workbench never answers a permission request.
- Build order: 0 safe ground → 1 sidecar → 2 metric landmarks → 3 desktop control (camera only) → 4 systems check, calibration, trainer → 5 watch → 6 landmark model bake-off → 7–9 Workbench.

## Acceptance targets
Motion-to-intent ≤ 60 ms; fingertip jitter ≤ 2 mm filtered / ≤ 5 mm raw; dropouts < 1 % and none > 100 ms; pinch precision ≥ 98 %, recall ≥ 95 %; 0 left/right swaps; passes with the monitor as the only light; 60 min with stable fps; false activations per hour measured on a recorded session of ordinary desk activity; no mouse button ever left down.

## Open
- William to answer: which wrist wears the watch; which monitor hosts the fullscreen Workbench; zoom start (open palms facing, or both hands pinched); scroll grab with thumb-to-middle wanted or not; bake-off recordings versus the no-images rule.
- William to do: get the Gemini seen by Windows (rear USB 3 port, no hub, the boxed cable); pair the watch with adb (developer options, wireless debugging); push the laptop's console work to a branch.
- Unverified: sensor rate on the Watch 7; Gemini latency; touch-injection behaviour; any accuracy figure for the new hardware.

## Constraints learned
- One active-IR emitter per volume.
- Sensor on a rear-panel USB 3 port, no hub, 5 Gbps-rated cable.
- A depth camera does not supply the hand skeleton. The 21 joints come from a landmark model; depth adds true distance.
- Orbbec ships Python bindings and no Node wrapper.
- Bluetooth Galaxy Wear OS watches must be set up with an Android phone running Galaxy Wearable. No iPhone, tablet or Android Go. After setup the phone is needed only for a reset or re-pair.
- `SendInput` absolute coordinates map to the primary monitor unless MOUSEEVENTF_VIRTUALDESK is set.
- Board edits stay on the command bus behind the docs/07 gate; a gesture can never approve a destructive request.

## Purchase record
In the Face's hardware survey (artifact TREeZzqiiMFGxTdBMb3tW6). Not repeated here: the repo is public.
