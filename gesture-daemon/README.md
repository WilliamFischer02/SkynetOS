# gesture-daemon

The Python sidecar for hand-gesture control in SkynetOS. The contract it is built to is
`docs/13-GESTURE.md`; the wire types are `packages/shared/hand-frame.ts`. Where this file and
those disagree, those win.

It owns two sensors and one clock:

- the **Orbbec Gemini 335** depth camera, through `pyorbbecsdk2`;
- the **Galaxy Watch**'s UDP stream (Contract B);

and it publishes what it sees as **HandFrame v1** on a loopback WebSocket (Contract A). It decides
nothing about what a hand means, and nothing it can be sent moves a cursor or presses a button.
SkynetOS does both.

**No image is ever written to disk or sent over the socket.** Colour, depth and infrared frames
live in memory for the frame they are processed in. A recording is HandFrame lines: numbers only.
The one other thing that can be put on disk, and only when asked for (`run --record-lift`), is the
lift's own input as numbers: per hand, 21 image points and the 5 x 5 depth readings under each.
**No image is in that file and none can be reconstructed from it** (see "Recording the lift's
inputs" below).

## Install

```
npm run gesture:install            # = node tools/gesture-install.mjs
node tools/gesture-install.mjs --check      # report only: changes nothing, downloads nothing
node tools/gesture-install.mjs --no-dxc     # everything but the shader compiler
```

Makes a Python 3.12 environment with `uv` under the **gesture home**: `SKYNET_GESTURE_HOME` when
set, else `%LOCALAPPDATA%/SkynetOS/gesture`. On William-Desktop that is `Z:\SkynetOS\gesture`.
The daemon finds its own home the same way, or from the `venv` it was started with.

| Under the home | What |
|---|---|
| `venv/` | the environment (32 packages, about 400 MB) |
| `uv-cache/` | uv's download cache (`UV_CACHE_DIR` is pointed here, so nothing large lands on C:) |
| `models/` | `hand_landmarker.task` when put here; else the copy SkynetOS's vision window keeps is used |
| `dxc/` | `dxcompiler.dll`, `dxil.dll` and their licence files, for the GPU path (24 MB) |
| `state/` | `watch-seq.json`: each watch key's sequence high-water mark |

It installs the dependencies in `pyproject.toml`, not this project: the daemon is run from this
folder (`python -m gesture_daemon`, working directory `gesture-daemon/`). `excludes.txt` lists
packages deliberately kept OUT of the environment and says why.

Written and run against: Python 3.12.16, pyorbbecsdk2 2.1.3 (Orbbec SDK 2.10.6), websockets 17.4,
numpy 2.5.5, mediapipe 1.2.3, opencv-python-headless 5.1.0.95, ai-edge-litert 2.4.1, pytest 9.2.0,
DirectX Shader Compiler 1.9.2609.

### The shader compiler, and its licence

The `litert` model runs on the GPU through LiteRT's WebGPU accelerator (Direct3D 12), and that
cannot start without Microsoft's DirectX Shader Compiler: `dxcompiler.dll` and `dxil.dll`.

- **How LiteRT finds them** (measured here, ai-edge-litert 2.4.1): it asks Windows for
  `dxcompiler.dll` by bare name and fails (`DynamicLib.Open: dxcompiler.dll Windows Error: 87`,
  then "Device could not be created") unless the module is already in the process. A folder on
  `PATH` does not help and neither does `os.add_dll_directory`. Loading both DLLs by full path
  first does. The daemon does that, from, in order: `SKYNET_GESTURE_DXC`, `<home>/dxc`, the folder
  the model is in, the Windows SDK's `Redist\D3D\x64`.
- **Where they come from**: the DirectXShaderCompiler project's own releases,
  <https://github.com/microsoft/DirectXShaderCompiler/releases>. The installer fetches exactly
  `v1.9.2609` / `dxc_2026_09_29.zip`, refuses it unless its SHA-256 is
  `ad31b1fc8443175d204f77a611fdb3ef2ec42759bdc2f1167368de24a4a7e7f1` (the digest GitHub publishes
  for that asset), unpacks the two x64 DLLs and the three licence files, and checks each DLL's
  SHA-256 as well. Both DLLs carry a valid Microsoft Authenticode signature.
- **The licence relied on**: the archive ships `LICENSE-LLVM.txt` (University of Illinois/NCSA),
  `LICENCE-MIT.txt`, and `LICENSE-MS.txt` ("Microsoft Software License Terms, Microsoft DirectX
  Shader Compiler"). The project README says: "DirectX Shader Compiler is distributed under the
  terms of the University of Illinois Open Source License." `LICENSE-MS.txt` says: "you may
  install and use any number of copies of the software, and solely for use on Windows", and
  allows distribution only of "the object code form of the software listed in the distributables
  file list in the software", on conditions (your application must add significant primary
  functionality, your users must agree to terms at least as protective, you indemnify Microsoft).
  The archive names no such list and does not say which licence covers which file.
- **So**: each machine DOWNLOADS its own copy from Microsoft and uses it on Windows, which every
  one of the three licences allows. The DLLs are NOT in this repo and must not be put in a
  SkynetOS build until somebody has decided the redistribution question; that is not a call this
  code makes.
- **Without them** the model runs on the CPU and the daemon says, in its log, in systems-check
  line 6 and in `models`: `GPU path unavailable: dxcompiler.dll not found (see README)`.

## The commands

Run from `gesture-daemon/` with the environment's Python (`<home>/venv/Scripts/python.exe`).

```
python -m gesture_daemon devices [--all]    what is on the bus, what profiles it offers
python -m gesture_daemon check [--json]     systems-check lines 1 to 8, each a measurement
python -m gesture_daemon run  [--port 7421] [--watch-port 7422] [--source orbbec|synthetic|replay:<file>] [--record-lift]
python -m gesture_daemon models [--runs 200] [--json]   warm each landmark model and measure it here
python -m gesture_daemon probe [--seconds 4]            numbers from the camera, and nothing but numbers

python tools/analyze_recording.py <recording.jsonl> [--recheck]     what a HandFrame recording says about the lift
python tools/relift.py <recording.lift.jsonl> [--set NAME=VALUE]    re-run the lift on its recorded inputs, offline
python tools/retarget_excerpt.py <recording.jsonl> <out.json> ...   excerpts on a generic hand, for test data
```

- **`devices`** lists every Orbbec device with its USB connection, firmware, its stream profiles
  (one line a resolution; `--all` for one line a profile), its motion sensors, the profiles this
  daemon would open, and the depth profiles the camera itself lists as hardware-alignable to that
  colour profile. With no camera: "Camera not found" and what Windows has on the bus. Exit 1.
- **`check`** runs lines 1 to 8. Every figure is measured in that run. Exit 1 when a line failed.
  The watch lines skip; they never fail.
- **`run`** serves `ws://127.0.0.1:<port>/v1?token=<hex32>`.
  - The token comes from the environment, `SKYNET_GESTURE_TOKEN` (32 lowercase hex characters).
    There is no tokenless mode and no `--token` option.
  - The watch is listened for only when `SKYNET_GESTURE_WATCH_KEY` (32 hex characters) is in the
    environment and `--watch-port` is not 0. No key is camera-only mode, not an error.
  - It prints ONE line of JSON on stdout when listening:
    `{"ready": true, "port": 7421, "watch_port": 7422, "daemon": "0.1.0"}`. Everything else is stderr.
  - It exits when its stdin closes. Start it with a pipe on stdin and keep the pipe open.
  - `--record-lift` also writes the lift's inputs, as numbers, to
    `%APPDATA%/SkynetOS/gesture/sessions/<stamp>-<model>.lift.jsonl`. It takes no path. With a
    perception that does no lifting (`oracle`, `null`) it says so and exits 2.
- **`models`** warms each model this machine can run and prints p50 and p95 of one inference and
  of a whole frame through `Perception.process`, on synthetic input.
- **`probe`** opens the camera as `run` does and prints the negotiated profile, whether hardware
  alignment engaged, measured rates, depth sanity figures, what the exposure lock wrote and read
  back, the accelerometer's reading, the camera's timestamps beside the arrival clock, and what the
  device says about laser interleave. It writes no frame anywhere.

`--perception auto|mediapipe|litert|oracle|null` on `check` and `run`. **auto** is the oracle for
the synthetic source, none for replay, and `mediapipe` for a camera. `litert` is asked for by name.

`mode: idle` (a request on the socket) keeps frames coming at 30 a second with no hands and
`presence` from depth alone; what it saves is the landmark model. It never goes quiet: the control
machine reads 200 ms of silence as a dead daemon.

Requests on the socket are a closed set of six: `ping`, `check`, `mode`, `haptic` (with an
optional `strength`, 1..255, sent to the watch as the amplitude), `watch` (which wrist, and which
way its buttons point; it outranks a calibration's `watch_wrist`) and `calibration`. None is input.

**Presence before a calibration.** Until a calibrated box is pushed, `presence` means: something
between **0.25 and 1.00 m** from the lens whose nearest part is hand-shaped in metres: a
silhouette of 0.0025 to 0.045 m^2, a box at most 0.50 m long and at least 0.02 m thin, and running
off the edge of the picture along at most 0.14 m (an arm leaves through its own width; a desk, a
torso or a monitor does not). Before this rule a room with nobody in it read as presence on every
frame. What it still cannot tell from a hand: a hand-sized object standing clear of everything
else. All four numbers are opening values (`perception/segment.py`), not tuned on the desk.

**Refusals before the WebSocket upgrade**, checked in this order, each a plain HTTP status with a
one-line body and nothing else:

1. the request target. One that is not a plain path (`//[`, an absolute URL, a query that will not
   parse) is **400**. A well-formed path that is not exactly `/v1` is **404**.
2. `Origin`. Any request that carries the header is **403**, before the token is looked at.
3. the token. Missing or wrong is **401** (compared in constant time).
4. `nonce`, when given. Not 32 lower-case hex characters is **400**.
5. the one place. A second client while one is connected is **409**.

Nothing a client sends before the upgrade produces a 500 or a traceback: anything unforeseen is a
400. The daemon counts refusals and logs none.

**`hello.proof`.** When the connect URL carries `nonce=<32 hex>`, `hello` carries `proof`: 64
lower-case hex characters of HMAC-SHA256 where the KEY is the token's 32 hex characters as UTF-8
bytes (the string in `SKYNET_GESTURE_TOKEN` as it stands, 32 bytes, NOT hex-decoded to 16) and the
MESSAGE is the nonce's 32 hex characters as UTF-8 bytes, exactly as they follow `nonce=`.
`tests/fixtures/hello.proof.json` holds a token, a nonce and their proof for both sides to check.

**After the upgrade** a request is parsed defensively: one that is not JSON, not one of the six, or
the wrong shape is counted and ignored; one that fails while being acted on is counted too. Neither
closes the connection (`tests/test_hostile.py` sends six thousand hostile payloads at the parser).

**The watch never blocks anything.** A sample that is not a finite, plausible reading is dropped
and counted; a battery level that is not a number from 0 to 100 is "not said"; and if the watch
block of a frame cannot be built or encoded for any reason, the frame goes without it.

**No image, on disk or on the wire, is a tested rule** (`tests/test_no_images.py`): the code is
parsed for every call that can write a file and compared with an allow-list of two (the watch's
sequence store, a few integers as JSON; and the lift-input recorder, off unless asked for); a
whole run in an empty folder must leave no file; and no array but the nine fixed-shape ones can be
encoded, nor any message over 32 kB. `tests/test_liftrec.py` holds the recorder to what it says.

**A hand SkynetOS would not take is not sent.** `gesture_daemon/wire_bounds.py` mirrors the bounds
of `packages/shared/hand-frame-parse.ts` (a test reads the TypeScript and fails when a constant
differs). Every hand is checked against them in the frame the message names; one that does not fit
is left out of `hands`, the frame still goes, and the omission is counted with its reason
(`Pipeline.hands_omitted_total`, `omitted_why`, `omitted_last_second`). The count is said on
stderr with the status second (at most every ten seconds) and in systems-check line 6. It is NOT
on the wire: `DaemonStatus` has no field for it, and `hand-frame.ts` is the contract.

## Layout

| File | What |
|---|---|
| `gesture_daemon/types.py` | `Capture`, `HandObs`, `PerceptionResult`: the in-process contract with perception |
| `gesture_daemon/frames.py` | HandFrame v1 dataclasses and encoder, mirroring `hand-frame.ts`; the closed request set |
| `gesture_daemon/clock.py` | the one clock: nanoseconds since the daemon started |
| `gesture_daemon/sources/` | `orbbec.py` the camera; `synthetic.py` scripted hands; `replay.py` recorded frames |
| `gesture_daemon/pipeline.py` | source -> perception -> HandFrame: ids, `seq`, drop counting, measured figures, the desk frame, idle |
| `gesture_daemon/server.py` | the WebSocket server, Contract A |
| `gesture_daemon/watch.py` | the watch codec, the UDP receiver, the sequence store, the link-delay estimator, which hand wears the watch |
| `gesture_daemon/check.py` | systems-check lines 1 to 8 |
| `gesture_daemon/bench.py`, `probe.py` | the `models` and `probe` commands |
| `gesture_daemon/runtime.py`, `home.py`, `gpuinfo.py`, `usbbus.py`, `oracle.py` | which perception runs; the gesture home; the GPU's name; the USB bus; stand-in perceptions |
| `gesture_daemon/perception/` | the landmark models (`mediapipe`, `litert`) and the metric lift (`lift.py`); `pipeline.py` holds `HandLifter`: the running bone reference, the hand's size, and the refusal of what is not a hand |
| `gesture_daemon/wire_bounds.py` | the sanitiser's bounds, mirrored, and the daemon's own narrower ones |
| `gesture_daemon/liftrec.py` | the opt-in lift-input recorder, and the reader for what it writes |
| `tools/analyze_recording.py`, `relift.py`, `retarget_excerpt.py` | numbers-only tools: see "Tools" below |
| `tests/fixtures/*.json` | one valid example of each message; `test/hand-frame.test.ts` reads the same files |
| `tests/data/generic-hand-session.json` | excerpts of a real session RETARGETED onto a generic hand (no real hand geometry): the regression data |
| `tests/fixtures/real/` | ignored by git: excerpts of a real hand as recorded, present only where they were made; tests on them skip elsewhere |

## Tests

```
<home>/venv/Scripts/python.exe -m pytest tests
```

550 tests. No camera and no watch are needed, and no test opens a camera: the two that exercise
"Camera not found" first ask Windows what is on the USB bus and skip when an Orbbec device is there.
`tests/test_real_hand.py` runs its cases twice: on the retargeted excerpt, everywhere, and on the
real one, which only the machine it was recorded on has; elsewhere those 14 skip and say why.

## What a confidence means

Rewritten 2026-11-30, after the first recordings of a real hand. The contract is `hand-frame.ts`.

- **`hand.conf` is the landmark model's own score for the hand.** Nothing in lifting lowers it.
  (For `mediapipe` it is the handedness category's score: the Tasks API gives no other.)
- **`joint_conf` says how far that joint's 3D position can be trusted**, by where its depth came
  from: 1.0 measured by the camera; 0.6 the model's relative depth hung on a measured palm; 0.4
  the palm's depth (a model with no depth); 0.25 on EVERY joint when the hand has no palm anchor
  (its distance is a guess from its size) or the anchor contradicts a calibrated hand size; 0.2 at
  the far end of a bone that failed the bone check. While the hand's size has not settled, every
  value is multiplied by 0.9.
- **The bone check** (`lift.judge_bones`) is one-sided: only a bone more than 20 % LONGER than
  its reference fails. A short bone is what a finger pointing at the lens looks like. A bone whose
  two ends were both measured is judged on its 3D length; one with an end on model depth only on
  what no depth could repair (how close the far joint's ray comes to the near joint). A failed bone
  inside a finger lowers its far joint and the joints beyond it on that finger; one from the wrist
  lowers that knuckle; three or more from the wrist lower the wrist alone. Nothing else moves.
- **The reference** is a calibration's `bone_lengths_m` when there is one. Otherwise it is learned
  and kept learning (`BoneReference`): per bone, the median of the last 600 samples, a sample being
  a frame in which the hand is open, within 35 degrees of facing the lens, has 15 of 21 joints
  measured, and that bone's two ends both measured. A bone is judged once it has 90 samples.
- **`size_m` is a ruler** (`HandSize`): a calibrated size when there is one; else the median of
  the last 300 open-hand frames, settled after 30; before that, provisional: the assumed 0.185 m
  pulled toward the median of the frames so far by n / (n + 300). Always inside 0.14 to 0.24 m. It
  holds between open-hand frames on purpose: a fist is not a new measurement of the hand.
- **What is not a hand is left out**: a NaN, a palm behind the lens or over 6 m away, or a thing
  whose palm depth was measured and which is under 0.07 m or over 0.36 m from wrist to fingertip.

## What the first recordings of a real hand showed (2026-11-30)

Two HandFrame recordings (A: 90 s of deliberate gestures; B: 5 minutes of desk life), analysed with
`tools/analyze_recording.py`, and one 15 s lift-input recording re-lifted with `tools/relift.py`.
A, replayed through SkynetOS's control machine, gave no click from ten deliberate pinches.

| Symptom | Measured cause |
|---|---|
| `hand.conf` under 0.5 in 81.3 % of A | It was the model's score times 0.5 whenever the lift was "not good". In every one of those frames all 21 `joint_conf` were at or under 0.5, and doubled the confidences are 0.95 to 1.00. In no other frame was it under 0.5. |
| Fingertip `joint_conf` under 0.3 in 72.9 %; believed in 3.9 % of 848 pinch frames | The bone check: 81.3 % of all joint confidences in A were its two constants (0.5 frame-wide, 0.2 on a failed bone's finger). It failed 97 % of frames against a reference learned from the first 90. |
| ...and why it failed | NOT because real bones vary: 42,308 bones with both ends measured stayed within 0.81 to 1.18 of their reference (1st to 99th percentile), over 1.20 in 0.1 to 0.5 %. Bones with an end on MODEL depth were a median 10 to 42 % too long (95th percentile 1.4 to 1.7). The model's relative depth is exaggerated, and such joints are most of a pinching hand. |
| B looked healthy (0.98, 0.60) | Only because the check never armed: no hand in B gave 90 frames with 15 measured joints. Its sizes (76 to 296 mm) were as wrong as A's. |
| `size_m` frozen at 201.54 mm for 1,328 frames | It was the median of the last 60 frames that PASSED the check. When the check began to fail, it stopped moving. |
| `size_m` 38 to 39 mm; 111 frames refused | A false second detection 31 pixels long, on the real hand, for two seconds: 33 to 39 mm from wrist to fingertip at a measured 0.48 m. It had no reference to fail against, so it was "good", and its size became the left hand's. Under 0.05 m the sanitiser of that day refused the whole frame, the real hand included. |
| `size_m` 76 to 296 mm in B | Briefly seen hands: with no history the frame's own size was sent, and out of an open pose that ran from 45 to 552 mm. |
| Depth valid for as few as 0 to 8 of 21 joints | Mostly not holes. In the lift-input recording 89 % of window readings were real, and of all joints 39 % were refused for being over 30 mm from where the model put them, 14 % for breaking a bone judged against the model's own, and 9 % for too few readings. The wrist's reading was refused in 98.6 % of frames, a fingertip's in 96 %. Camera against model at readable joints: camera = 0.65 x model - 31 mm. |

Re-judged with the code as it is now (`analyze_recording.py --recheck`: the recorded joints stand,
everything decided about them is done again), A reads: `hand.conf` at or over 0.5 in 100 % of
hand-frames (was 18.7 %); both tips believed in 99.4 % of pinch frames (was 3.9 %); `size_m` 185 to
198 mm (was 38 to 214); no frame holding a hand the sanitiser would not take (was 111); 118
detections left out as not hand-sized. B: `size_m` 179 to 189 mm (was 76 to 296); 36 left out.

## Recording the lift's inputs, and re-running the lift offline

A HandFrame recording holds what the lift ANSWERED. To change a depth gate and see what it would
have done, the depth the lift looked at is needed. That, and nothing more, is what this records:

```
<home>/venv/Scripts/python.exe tools/gesture-live.py 90 mediapipe --record --record-lift     (from the repo root)
```

`--record` keeps the HandFrames as before; `--record-lift` has the daemon write
`%APPDATA%/SkynetOS/gesture/sessions/<stamp>-mediapipe.lift.jsonl`. Per frame and per hand it holds
the model's 21 image points, 21 relative depths, score and side; the 25 depth readings in
millimetres of the 5 x 5 pixel window the lift sampled at each of those points; what the lift made
of the palm; and what it answered (to check a replay against). Per frame, the intrinsics (once)
and the depth segmenter's summary figures. About 3.4 kB a hand, 12 MB a minute.

**No image is in that file and none can be reconstructed from it.** It holds no colour and no
infrared. Of a depth frame's 307,200 pixels it keeps 525 a hand: 21 patches five pixels across,
on the hand's own landmarks and moving with them. That is how far away 21 points of a hand were,
and where a window missed the hand, how far away whatever was behind that point was. The recorder
cannot be handed a frame (every array it takes has one legal shape, the largest 21 x 25), no line
it writes is over 24 kB, it writes only under `%APPDATA%/SkynetOS/gesture/sessions/`, takes no
path, and refuses the repository. The file's first line says all this of itself.

```
<home>/venv/Scripts/python.exe tools/relift.py <file>.lift.jsonl
<home>/venv/Scripts/python.exe tools/relift.py <file>.lift.jsonl --set MODEL_AGREE_MM=60 --set BONE_TOLERANCE=0.35
```

Every recorded detection goes through the code the daemon runs between the model and the wire, in
order, and the same report `analyze_recording.py` prints comes out, followed by what only the
inputs can say: how exactly the replay matches the live lift (100 % of joints on the first real
recording), which rule refused each joint's depth, and the model's depth against the camera's.

## Tools

Run from `gesture-daemon/` with the environment's Python. All three read numbers and print numbers.

- **`tools/analyze_recording.py <recording.jsonl> [--recheck] [--bins 5] [--json]`**: for a
  HandFrame recording, the distribution of `hand.conf`; `joint_conf` and `depth_valid` per joint;
  how often each confidence constant appears; `size_m` over time, frozen runs, and how far outside a
  hand it goes; the 20 bone lengths recomputed from the joints and their spread about their median;
  how often the tips are believable while together; and which field would make the sanitiser refuse
  the frame or drop a hand. `--recheck` then reports the same joints as the daemon would send them
  now. It cannot show a changed depth gate: for that, `relift.py`.
- **`tools/relift.py <recording.lift.jsonl> [--set NAME=VALUE ...]`**: above.
- **`tools/retarget_excerpt.py <recording.jsonl> <out.json> --segment NAME:FROM:TO:WHAT [--raw <path>]`**:
  cuts excerpts out of a HandFrame recording and rebuilds every hand on a generic hand's bones,
  keeping each bone's direction, the timing, each bone's stretch (a ratio) and what was sent. That
  is how a case found on a real hand becomes test data with no real hand in it. `--raw` writes the
  excerpts unchanged and is refused anywhere inside the repository but `tests/fixtures/real/`.

## What was measured on the camera (2026-11-29, Gemini 335, firmware 1.4.60, USB 3.2)

The camera first appeared on the bus that evening. Everything below is from `devices`, `check`,
`probe`, and 60-second `run --source orbbec` sessions with a real WebSocket client.

- **Negotiated profile**: colour 640x480 @ 60 RGB; depth 848x480 @ 60 Y16 with hardware
  depth-to-colour alignment; left infrared 848x480 @ 60 Y8; accelerometer and gyroscope at 200 Hz.
- **Hardware alignment engaged at firmware 1.4.60**: depth frames arrive 640x480 at 1 mm a unit and
  their stream profile carries the colour intrinsics (fx 461.95, fy 462.00, cx 325.49, cy 238.85).
  No feature this daemon uses was missing at 1.4.60. 1.8.10 is the recommended firmware; the
  daemon flags it and never updates it.
- **Rates** over 10 s: colour, depth and infrared 59.93 fps each; IMU 199.4 samples a second.
- **Camera truth alone** (`--perception null`, 60 s): 3,595 frames, 59.91 fps at the client, no gap
  in `seq`, 0 dropped; capture stamp to socket write 0.76 ms median, 0.94 ms p95.
- **`mediapipe`** (60 s): 51.7 fps at the client, 493 frames dropped (14 %); the model took
  15.8 ms a frame at the median and 22.7 ms p95, so it cannot keep 60 fps; capture to socket
  27.2 ms median, 37.0 ms p95.
- **`litert`** (60 s), as first written: 21.4 fps, 2,309 frames dropped, the model's share 70 ms a
  frame, because every depth blob nobody held was searched in every rotation on every frame.
  With a budget on that search (`ACQUIRE_BUDGET_PASSES`, `ACQUIRE_BACKOFF_FRAMES`): 59.91 fps,
  0 dropped; the model's share 0.007 ms median and 9.7 ms p95; capture to socket 1.9 ms median,
  11.5 ms p95.
- **Depth**: 95.2 % of the frame valid, 92 % of the central third; median 785 mm in the central
  third; nearest 583 mm, farthest 4,108 mm; much the same two seconds later (781 mm).
- **Exposure lock**: auto-exposure had chosen 156; wrote 156, read back 156, auto off. The unit is
  assumed to be 100 us (156 would be 15.6 ms, one frame at 60 fps); that is not confirmed.
- **IMU**: the accelerometer read 9.807 m/s^2 before normalising; gravity (0.112, 0.932, 0.344) in
  the colour frame, a camera pitched about 20 degrees down.
- **Timestamps**: the daemon stamps frames on its own clock at arrival, always. Before Windows'
  UVC metadata registration every device stamp was 0. After it (it took effect on the next open;
  no re-plug) they advance 16.70 ms a frame with none repeated, drift +50 ppm against the arrival
  clock with 0.4 ms of jitter, and colour and depth stamps in one frameset sit a constant 2.9 ms
  apart. The SDK's arrival time is 15.3 ms after the device's stamp carried onto the host clock.
  Check line 3 reports this as a cross-check.
- **Laser interleave**: offered ("Depth from HDR", "Laser On-Off"), off, and left off. It was not
  switched on to measure. By the SDK's own example it splits each stream into two alternating
  sequences, so depth and dot-free infrared would each come at half the stream's rate.

Found wrong on first contact and fixed: frames the SDK queued while the exposure settled came out
in a burst (the first second read 70 fps of 60), so the queue is emptied at open; the first
`status` divided by the time since the pipeline was built; and the `litert` search cost above.

## What was measured with no camera (same day)

- `models`, 200 runs: `mediapipe` on CPU, one run 8.2 ms median and 13.9 ms p95 (8.0 and 8.9 on
  another run); `litert` on GPU (NVIDIA GeForce RTX 5070, Direct3D 12), one inference 1.2 ms median
  and 1.8 ms p95, a whole synthetic frame 3.3 ms median and 8.0 ms p95; `litert` forced onto the
  CPU (no shader compiler), one inference 3.6 ms median.
- The synthetic source with a real model on every frame, 30 s, real client: `litert` 60.05 fps,
  0 dropped, capture to socket 4.4 ms median and 9.4 ms p95; `mediapipe` 59.4 fps, 15 dropped,
  capture to socket 10.2 ms median and 13.8 ms p95. The synthetic picture is a flat, hand-shaped
  silhouette: `litert` reported a hand in most frames (its landmarks a median 6.5 px from the
  script's true joints) and `mediapipe` in 75 of 1,784. Neither is evidence about real hands.
- The synthetic source with the oracle, 60 s as a child process: 60.000 fps, 0 dropped, capture to
  socket 1.5 ms median and 2.6 ms p95. That is the daemon's own overhead.
- Idle mode, 5 s: 30.00 fps, the largest gap between frames 34.8 ms, the model run 0 times;
  presence from depth alone costs 0.37 ms a frame (the real segmenter, 640x480).
- The watch: all 11 valid Kotlin vectors decode exactly and encode back byte-identical; the 3
  invalid are dropped. A receiver object made anew over the same sequence file drops a replay of
  everything the first one accepted and takes the next real datagram. The delay estimator recovers
  an injected delay within 0.4 ms on clean traces; over real loopback UDP a simulated watch 60 ms
  late read 57.8 ms. Simulated signals, not a wrist.

## NOT verified

- **The new confidence, size and omission rules have not been watched on a live hand doing
  deliberate gestures.** They were re-run on the recorded joints of A and B (which cannot show a
  changed `depth_valid`), on 15 s of an unposed hand live (the daemon starts, streams at 44 fps
  with `mediapipe`, `hand.conf` 0.99, no hand under either floor, `size_m` 185 to 230 mm before
  the provisional figure was made to lean on the assumed hand), and on synthetic hands.
- Whether a pinch now clicks. That is the control machine's to show, on a live hand.
- The running bone reference and the settled size, live: neither armed in the 15 s run (no open
  hand facing the lens was shown).

- **Whether what either model reported on the real frames were hands.** Both reported some
  (`litert` in 343 of 3,595 frames, `mediapipe` in 628 of 3,100), with a hand size of 0.22 to
  0.26 m, which is large for a hand. No picture is kept, there was no calibration (so depth's
  default volume, which reaches past 2 m), and nobody confirmed a hand was in view. The frame rates
  and costs above are real; the detections are unexamined.
- No calibration has been pushed on real frames: the desk frame, check lines 4 and 5 against a
  stored value, and the keyboard zone are tested on the synthetic source only.
- The watch path has never met a watch in this daemon. The codec agrees with the Kotlin vectors
  byte for byte; the link delay and the watch hand are measured on simulated signals only. The
  axis mapping in `watch.py` for "right wrist, buttons toward the elbow" is derived, not measured.
- Ten minutes with under 1 % dropped (Phase 1's bar) has not been run: the longest session is 60 s.
- The exposure unit; the lens distortion (intrinsics are used as a pinhole).
- A camera on a USB 2 port, an unplug in mid-run, and firmware 1.8.10 have not been seen.

## Known limits

- The watch's address is pinned for the run to the first source that passes every check. Another
  source is heard only after the pinned one has been silent for 3 s, and then only with a `seq`
  above the mark.
- The sequence store (`<home>/state/watch-seq.json`) is kept 64 datagrams AHEAD of what has been
  accepted, so after a crash nothing the daemon ever accepted can be replayed at it. The cost is
  paid only then: the watch's next datagrams, at most 64 (about 1.3 s), are refused. A clean stop
  writes the exact count. What remains: a datagram sent while no daemon was listening, and
  recorded on the LAN, is new to the daemon and would be taken once.
- A FRAME's own size is the sum of four bone lengths in 3-D (wrist, middle knuckle, two finger
  joints, fingertip: `perception/lift.py` SIZE_CHAIN). A wrong depth at any joint lengthens it:
  simulated on a 0.190 m hand, 2 cm of depth error a joint reads 0.218 m and 3 cm reads 0.244 m.
  On the real hand it read 132 to 267 mm by pose. That is why `size_m` is no longer that number
  but a median over open-hand frames. Even that probably reads long: 194 mm, of which the last
  bone (to the middle fingertip, never measured, so on the model's depth) is 33 to 45 mm where the
  picture alone makes it 23. The same hand read 178 mm in an earlier clean run.
- **The lift trusts the landmark model's relative depth over the camera's reading**, and on real
  frames the model's depth is not metric (camera = 0.65 x model - 31 mm on the one lift-input
  recording there is). A reading over 30 mm from the model, or one that takes its bone 20 % from
  the model's own bone, is refused, so fingertips and the wrist are on model depth nearly always.
  This is the cause of the low measured-depth share and of the long bones, and it is NOT fixed:
  the confidences now say honestly what the depth is, and the gates are as they were. With both
  gates opened offline the measured share went from 38 % to 56 % and the frame's own size from 260
  to 207 mm, on 15 s of an unposed hand. It needs a recording of deliberate gestures made with
  `--record-lift`, and then a decision made on `relift.py`'s numbers.
- On an open hand held still, the index, middle and ring fingertips' depth was measured in 0 to
  2.5 % of frames (the little finger's in 97 %). So those three fingertip bones never get a
  reference, and are judged only on what no depth could repair.
- `size_m` settles only on an open hand facing the lens (or a calibrated size). In five minutes of
  desk life there were six such frames: until one is shown for half a second the size is the
  provisional figure, and every `joint_conf` carries the 0.9.
- A hand with no palm anchor now reaches SkynetOS with the model's score (it used to be halved,
  which hid it). Every one of its joints says 0.25. Whether to move a pointer on such a hand is
  SkynetOS's decision; the daemon no longer makes it by lowering `conf`.
- Before a calibration, a hand whose arm lies across the picture at one depth for more than half
  a metre, or one touching something nearer than itself, is not counted as presence.
- `watch_wrist` names only the hand the gyro picked. If the model mislabels the other hand, two
  hands can carry the same `side`; `watch: true` is the one to trust.
- `litert` spends at most eight network runs a frame looking for hands it does not hold (about
  10 ms on this GPU). A steady object that is not a hand costs that every fifteenth frame, but the
  wait starts over whenever the number of depth blobs changes, and on the uncalibrated desk it
  changed often enough that some seconds paid it on most frames (over 60 s the model's share was
  0.007 ms at the median and 9.7 ms at the 95th percentile). Bounded, not yet cheap.
