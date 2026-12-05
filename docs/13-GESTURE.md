# 13 — Gesture engine: the depth camera, the watch, and hands on the Windows desktop

Status: **IN BUILD, begun 2026-11-29 on branch `wave2/gesture-engine`. Nothing in this document has
been measured on the Gemini 335 or the Watch 7.** Every figure marked *target* is a target, and
every figure marked *start* is an opening value for tuning. A section says "built" only with the
test or the printed measurement that proves it beside it.

The research behind this is the Face's brief, "JARVIS Wave 2 — gesture engine and Virtual
Workbench" (2026-11-20, a Claude doc, summarised in `codex/projects/gesture-control.md`). This file
is what the repo holds itself to. Where the two disagree, this file wins and DECISIONS says why.

What it replaces: the 2026-09-12 gesture engine (`packages/shared/gesture-control.ts`, MediaPipe in
the vision window, a webcam) drove only SkynetOS's own canvases and was judged inaccurate at the
desk. Its limits were measured: 21 to 26 frames a second, flat 2D landmarks, 8.1 px RMS of jitter.
It stays, as the webcam fallback for the board. Nothing is deleted.

## The shape of it

Three sensors' worth of truth land in one Python process so they share one clock. SkynetOS keeps
every decision. One small process may touch Windows input.

| Process | Written in | Owns | Lives in |
|---|---|---|---|
| `gesture-daemon` | Python 3.12 | The Gemini through `pyorbbecsdk2`, the watch's UDP socket, the landmark model, the clock, the watch delay estimate | `gesture-daemon/` |
| SkynetOS main | TypeScript | Starting and stopping the daemon, its token, the socket client, the OS control machine, the gesture store, the switch | `src/main/services/gesture-daemon.ts`, `gesture-os.ts` |
| Injector | C# hosted by PowerShell, a process of its own outside Electron's tree, as the desktop helper is | `SendInput`. Nothing else | `src/inject/` |
| Hologram window | TypeScript, WebGL2 | The systems check, the state indicator, later calibration and the trainer | `src/renderer/hologram/` |
| Watch streamer | Kotlin, Wear OS | The watch's motion sensors and vibrator | `watch/streamer/` |

Why a sidecar: Orbbec ships Python and C++ bindings and no Node binding; a browser page can read the
colour stream but neither depth nor infrared; and one process stamping both sensors is the simplest
way to keep their timing honest.

Where the decisions run: the OS control machine is pure TypeScript in `packages/shared/` and runs in
**main**, fed by the socket, at the camera's rate. It does not run in a renderer, so it does not
slow down when a window is hidden. Main's event loop is shared with everything else main does, so
the per-frame time from socket message to injected input is measured and shown in the systems
check; if its 95th percentile passes 4 ms the machine moves to its own utility process (a decision
for the day that number exists, not before).

## Contract A — HandFrame v1 (daemon to SkynetOS)

**The types are the contract: `packages/shared/hand-frame.ts`.** `gesture-daemon/gesture_daemon/frames.py`
mirrors them field for field; fixtures in `gesture-daemon/tests/fixtures/*.json` are read by both
the Python tests and `test/hand-frame.test.ts`, so the two cannot drift silently.

- Transport: WebSocket, text frames, one JSON message each. `ws://127.0.0.1:<port>/v1?token=<hex32>`,
  port 7421 by default.
- The daemon is the **server**. It binds 127.0.0.1 only, never `0.0.0.0`.
- It refuses, before the upgrade: a missing or wrong token (401); **any request carrying an `Origin`
  header** (403: a browser page sends one, SkynetOS's main process does not); a second client while
  one is connected (409).
- The token is 16 random bytes, made by main at each launch, handed to the daemon in the
  environment (`SKYNET_GESTURE_TOKEN`), never on the command line, never written to disk.
- Messages from the daemon: `hello` (first), `frame` (one per camera frame, including empty ones),
  `status` (1 Hz), `check`, `pong`.
- Messages to the daemon are a closed set of six: `ping`, `check`, `mode`, `haptic`, `calibration`, `watch`.
  **None of them is input.** The daemon has no message that moves a cursor or presses a button.
- Lengths in metres. `t_*_ns` are integer nanoseconds since the daemon started.
- Frames: `camera` (colour optical: +x right, +y down, +z out of the lens) until a calibration has
  been pushed; `desk` after (origin at the interaction box centre, +x right, +y up, +z toward
  William).
- Main starts it with a stdin pipe and `gesture-daemon/` as the working directory, and waits for
  exactly one line on stdout: `{"ready":true,"port":7421,"watch_port":7422}`. The watch's key, when
  there is one, arrives in `SKYNET_GESTURE_WATCH_KEY`, beside the token and for the same reason.
  `run` takes a private copy of stdout before anything else and points fd 1 at stderr for the rest
  of its life; the ready line goes through that copy and nothing else can (2026-12-05: the capture
  thread points fd 1 at stderr while the camera SDK opens, an open outlasted the 8 s `run` waits for
  it, and the ready line went to stderr; main waited 20 s and said it "printed no ready line").
- The upgrade is judged path first, then `Origin`, then token, so a page learns nothing about
  whether a token was right; every malformed request is a clean 400.
- The daemon exits when its stdin closes (measured 2026-11-29: exit code 0 after 39 ms). It never
  outlives SkynetOS.
- With no camera on the bus the daemon stays up, says so in `hello` and in check line 2, and looks
  again every 2 s. A missing camera is shown broken, not hidden and not fatal.
- `mode: idle` stops the landmark model and keeps frames coming at 30 a second (largest gap measured
  34.8 ms), so the machine never mistakes an empty desk for a silent daemon. The service asks for it
  after 10 s with no hand and no presence; a hand was seen 17.8 ms after it returned. It does not
  yet lower the camera's own rate (*to build*).
- **No image crosses the socket and none is written to disk, ever** (the standing rule in
  `gesture-store.ts`). Colour, depth and infrared frames live in the daemon's memory for the frame
  they are processed in. A recording is HandFrame lines, numbers only.

Command line, the same code the app runs:

```
python -m gesture_daemon devices            what is on the bus, what profiles it offers
python -m gesture_daemon check [--json]     systems-check lines 1 to 8, each a measurement
python -m gesture_daemon run  [--port 7421] [--watch-port 7422] [--source orbbec|synthetic|replay:<file>]
```

## Contract B — Watch packet v1 (watch to daemon, UDP)

Little-endian. One datagram is at most 1,232 bytes. Default port 7422.

```
 0  4   magic "SKW1"
 4  1   kind      1 samples   2 status (JSON)   3 hello (JSON)
                 16 haptic   17 ping   18 pong
 5  1   flags     0
 6  2   count     samples in this datagram (kind 1), else 0
 8  4   seq       u32, +1 per datagram per sender
12  4   reserved  0
16  8   t_send_ns i64; watch: SystemClock.elapsedRealtimeNanos(); PC: daemon clock
24  ..  body
 -8 8   tag       first 8 bytes of HMAC-SHA256(key, every byte before the tag)
```

- Sample (kind 1), 28 bytes each: `u8 sensor` (1 accelerometer m/s², 2 gyroscope rad/s, 3 game
  rotation vector x y z w), `u8 accuracy`, `u16 0`, `i64 t_ns` (`SensorEvent.timestamp`), `f32 × 4`
  (w is 0 for sensors 1 and 2). Up to 42 a datagram.
- Status (kind 2), once a second: `{"battery":..,"charging":..,"rate":{"accel":..,"gyro":..,"grv":..},"rssi":..,"screen":"on|off","dropped":..}`.
- Hello (kind 3), on start and every 10 s until answered: model, Android SDK level, app version, and
  each sensor's name, vendor and `minDelay`.
- Haptic (kind 16), PC to watch: `u8 pattern` (1 tick, 2 double, 3 long), `u8 amplitude`, `u16 ms`.
- Ping (17) carries `u32 id`; pong (18) answers with `u32 id, i64 t_watch_ns`. A direct measure of
  the link, beside the gyro cross-correlation (§ Fusion).
- **Pairing.** SkynetOS makes a 16-byte key and hands the watch `host`, `port` and `key` over adb,
  which is an authenticated channel, through a receiver only the adb shell may call: `adb shell am
  broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.START
  --include-stopped-packages --es host <ip> --ei port 7422 --es key <hex32>` (and `...STOP`). The
  receiver is guarded by `android.permission.DUMP` (signature, privileged or development: the adb
  shell holds it, an ordinary app on the watch does not); the launcher activity reads no extras at
  all. The watch keeps them; the PC keeps the key in `userData/gesture-watch.json`. Never in the
  repo: the repo is public. Measured on the watch, 2026-11-29, app 0.2.0: Android refuses to start
  the foreground service from that receiver in the background ("PAIRED, START DEFERRED: OPEN THE
  APP"), so `tools/watch/start.mjs` then opens the app, with no extras, to finish the start.
- The daemon drops any datagram whose tag does not verify, whose `seq` does not advance, or whose
  source is not a private-LAN address. The watch's address is learned from the first verified
  datagram and replies go only there. A watch packet is evidence in a click decision once its model
  earns a vote, so it is authenticated, not merely tokened.
- **`seq` never restarts for a key.** The watch keeps its count in app-private storage per key, so a
  restarted app carries on where it stopped and the daemon's "must advance" rule holds across
  restarts (built in the streamer, 2026-11-29; at fifty datagrams a second a u32 lasts 994 days of
  streaming). The other half is *to build*: the daemon keeps each key's high-water mark on disk,
  beside the environment, written once a second, so a recording replayed at a freshly started
  daemon is dropped too. A watch whose app data was cleared is paired again, with a new key.
- From the PC, `seq` must advance unless the PC has been quiet for 5 s, so a restarted daemon is
  heard again. What that leaves replayable is a buzz on the wrist.
- The PC's datagrams are judged tag first, then kind (only haptic and ping are the PC's to send),
  then `seq`: one of the watch's own datagrams reflected back at it moves nothing (found by review,
  2026-11-29; fixed in 0.2.0). The watch keeps a `seq` for each of its last eight keys and resets
  none, so pairing again with an earlier key is not mistaken for a replay.
- The JSON bodies of hello and status, the haptic patterns and the shape of `gesture-watch.json`
  are written down once, in `watch/README.md` § Wire details the contract leaves open.
- The streamer is a foreground service, started and stopped from the watch itself or by
  `tools/watch/start.mjs` and `stop.mjs`. **SkynetOS does not yet start or stop it** (*to build*:
  it drains the battery, so it should run only while gesture mode is on); until then a `quiet_stop_s`
  given at start makes the watch stop by itself that long after the PC goes quiet.

## Contract C — OsCommand (machine to injector)

**The types are the contract: `packages/shared/os-command.ts`.** `move` (absolute, virtual-desktop
pixels), `button` (left or right, down or up), `wheel`, `ctrl`, `release`, `recover`, `heartbeat`.
No other key, no text, no window handle, no path. The injector answers with an `InjectReport`: what
is held, where the cursor really is (read from Windows), when a hand last moved the real mouse,
whether the foreground window is elevated, and the virtual desktop.

**The injector is not koffi in a utility process** (the brief's first choice), for three reasons
found on 2026-11-29. Measured: Electron ends a utility process together with main without running
its handlers (`child.kill()`, `app.quit()` and `app.exit()` all did, exit code 0, no handler run),
so an injector there cannot let go of a button when main dies, and S1 would need a second process
outside the tree with `SendInput` of its own anyway. The repo removed its native modules on
2026-09-09 and ships none. And the desktop helper already is the alternative, proven on this desk
since 2026-09-27: C# compiled by PowerShell at start, per-monitor DPI aware, fed lines on stdin,
with a low-level hook and a message loop. So the injector is that helper's sibling: one process,
spawned by main, **which releases what it holds when its stdin closes**, whoever closed it.

- **It is never spawned as main's direct child.** Measured 2026-11-29: Node puts its direct
  children in a kill-on-close job, and a helper spawned the way `services/desktop.ts` spawns its
  own died with a hard-killed parent before releasing in 19 of 20 kills. Spawned through
  `cmd.exe /d /s /c` the helper is a grandchild, outside that job, and released in 20 of 20, in 3
  to 100 ms, on stdin closing. `detached: true` is no answer: PowerShell started that way exits at
  once. The route is in `src/main/services/gesture-inject.ts`, and `npm run gesture:inject:orphan`
  measures it again on any machine.
- Known and accepted: a helper that itself dies mid-hold leaves the button down for one start-up
  (0.4 to 1.3 s) until its replacement's `recover`. A warm standby would close that at the price of
  a second hook and a second process; not built.
- `release` is up for what THIS injector pressed, never a bare button-up: Windows makes a context
  menu out of a stray right-button-up.
- `recover` is the first word to an injector that replaces a dead one: main names what the dead one
  may have held; the new one sends up only for those Windows itself still reports down.
- A hand on the real mouse is told from ours by the injected flag in a low-level mouse hook
  (`LLMHF_INJECTED`), not by guessing from where the cursor is.
- **An up is not believed just because `SendInput` said yes** (found by review, 2026-11-29 and
  2026-11-30). Windows silently drops input injected into a window of higher integrity and still
  reports success. So an up counts as released only if it went out with trustworthy windows both
  in front and under the cursor, before and after; otherwise the button stays `held` and is also
  reported `owed`. Nothing is re-sent while the untrusted window is there (a repeated bare
  right-up could open a menu if the first had landed); once it is gone the helper asks Windows
  (`GetAsyncKeyState`) on each dead-man tick and sends the up again only if the button is still
  down. Trust is judged by INTEGRITY LEVEL against the helper's own, not by the elevation flag
  (several ordinary Windows components run at high integrity without it), and anything that
  cannot be read is untrusted. A press is not sent at all into an untrusted target.
- So "it releases when its stdin closes" has one honest exception: a helper that still owes an up
  stays alive until it has delivered it, which is as long as the untrusted window stays in front
  or a hand holds that button on the real mouse. It never exits owing.
- What a helper may be holding is written to `might-hold.json` beside its script BEFORE each
  press and removed only by a report that proves release. A new owner reads it and begins with
  `recover`, and the service arms nothing while anything is held unasked, owed, or pending
  recovery; neither a systems check nor switching off and on clears that. A file that cannot be
  read means a recovery IS owed.
- A helper silent for a second while it should be reporting is killed, replaced and recovered,
  after main has first read whatever was already waiting, so a stall in main is not taken for a
  hang in the helper.
- Known limits, stated plainly: the hook knows a hand is holding a mouse button only if it saw
  the press; and Windows reports the PHYSICAL Ctrl key through the same call, so a recovery can
  lift a Ctrl the person is holding (telling them apart would take a keyboard hook, which this
  process must not have). A real click on the real mouse always clears a button; so does pressing
  and letting go of Ctrl.
- **Probes are run from a shell that is not elevated.** An elevated injector can drive elevated
  windows, which hides the very thing S7 exists to report. SkynetOS itself is never run elevated.

## The vocabulary (William, 2026-11-30; it replaces the one of 2026-11-20)

**Being built; not yet seen on a real hand.** One classifier, `packages/shared/hand-vocab.ts`
(`readHand`), names the pose for both the desktop machine and the Workbench.

| Gesture | You do | On the desktop | In the Workbench |
|---|---|---|---|
| Point | Open hand, palm toward the screen | The cursor follows the palm | A ray onto the sphere; it highlights what it crosses |
| Select | Index and middle fingers TOGETHER tap the thumb, then release | Left down on contact, left up on release: a real button. Held and moved, it drags | Select what was under the ray when the fingers started closing |
| Options | A fist, held still | One right click after the dwell; re-arms when the hand opens | The context ring for the selection |
| Grab | Index and middle together, extended toward the screen, ring and little finger curled | Presses nothing; the cursor keeps following | Hold and drag: the scene moves the way the hand moves; let go and it carries on with inertia |
| Zoom | Two hands apart or together | Ctrl + wheel | Expand or contract the sphere |

- Gone: the single index-to-thumb pinch as a click, and the peace sign as a right click.
- The fist used to be the thing to refuse (a closing hand passed through a pinch and clicked). It is
  now a command, so the two must be told apart in both directions: a fist reached through a
  tap-like shape is not a left click, and a tap is not the start of a fist. That is geometry on his
  real hand, not a guess: recording C exists for it.
- Inside the Workbench the desktop machine is released and kept paused, so a tap in the globe can
  never also click the desktop; leaving the globe returns it to PAUSED, never armed. The Workbench
  needs the switch on (the camera running) and injects nothing into Windows, which makes it the
  safe place to use hands first. **Changed 2026-12-05 by William:** ARM opens the Workbench, and
  leaving it by his own press (OUT, Esc, F11) goes on armed on the desktop, through every check ARM
  makes. The route alone still arms nothing; § Safety, "ARM opens the Workbench", has the rules.

### What his real hand showed (2026-11-30, recordings in `%APPDATA%\SkynetOS\gesture\sessions\`)

Recorded with `tools/gesture-live.py --record` (HandFrames, numbers only) and replayed through the
real machine with nothing attached (`tools/gesture-replay.ts`).

- **Ninety seconds of deliberate gestures in the first vocabulary: ten pinches, two drags, three
  peace signs, and the machine would have pressed NOTHING.** The geometry was good (fingertips
  steady to 1.5 to 3 mm, aperture 0.03 to 0.05 pinched against 0.55 to 0.65 open, hand size 178 mm).
  The confidences were not: the daemon's `hand.conf` sat at 0.49 (under the machine's 0.5 floor in
  82 % of hand-frames) and fingertip confidence at 0.20 (under 0.3 in 73 %); of 840 frames with the
  fingers really together, the machine believed 3 %. The bone-length check, with a reference
  guessed from the first second and a half, was failing most frames and dragging everything down.
- 111 frames were refused whole by the sanitiser over one out-of-range number in one hand, which
  the machine read as the daemon going silent, which PAUSED it, and a pause latched. One bad second
  switched hands off for the rest of the minute.
- **Five minutes of ordinary desk life: no press, no cursor movement, no activation at all.** (An
  earlier eight-second capture had shown a zoom starting; he was most likely moving both hands
  into view to begin recording. The five minutes are the measurement.)
- Detection was 100 % at 42 to 63 cm and flickered past about 70 cm.

So the first fault real hands found is the opposite of the one feared: it does too little, not too
much. Being fixed: the daemon's confidence means what the contract says; the machine decides from
the 2D picture when a 3D sample is doubtful; a bad hand is dropped, not the frame; silence releases
at once and recovers by the ordinary route when frames return.

### The first vocabulary (2026-11-20), replaced 2026-11-30

Kept for the record and behind a config flag.


| Gesture | You do | Windows receives | Guard |
|---|---|---|---|
| Move | Open hand, palm toward the screen, inside the box | Cursor movement | A clutch: not engaged, no movement |
| Left click | Index to thumb, then open | Left down on contact, left up on release | Cursor frozen while closing; the click lands where the cursor was when the fingers STARTED closing |
| Drag | Hold index to thumb and move | Left down, movement, left up | Nothing moves until the palm passes the drag slop |
| Right click | Peace sign, held still | One right click | A dwell with a still palm; fires once; re-arms only after open |
| Zoom | Two hands apart or together | Ctrl + wheel | Both hands engaged and a deliberate start |

One change from 2026-09-12: the button is **index to thumb**, not the whole hand closing. A pinch
barely moves the palm, and it is the motion a wrist sensor can be taught to feel. The layers stay
(`hand-geometry.ts`, `pose-model.ts`, `one-euro.ts`, `hand-roles.ts`); the closure metric becomes
thumb–index aperture over hand size.

The left button is a real button: down on contact, up on release. No timer decides whether a pinch
was a click or a drag. Pushing toward the screen does nothing; the depth axis is not a button.

### The machine (`packages/shared/gesture-os.ts`)

`ASLEEP → PRESENT → ENGAGED → (CLOSING → DOWN → DRAGGING) → ENGAGED`

- `ASLEEP`: nobody at the desk. `PRESENT`: hands seen, not engaged; the keyboard gate lives here.
  `ENGAGED`: the cursor follows the palm. `CLOSING`: aperture falling fast, cursor frozen, rewind
  armed. `DOWN`: button held, inside the slop. `DRAGGING`: button held, cursor follows.
- Any state goes to `PRESENT` on tracking loss, **after every button is released**.
- `presence` true with no hand is a dropped model frame: coast, do not release, for at most `lostMs`.
- Pure, owning no timers, decided from the timestamps it is given, like every layer before it.

### The pointer (`packages/shared/os-pointer.ts`)

- The pointer is the palm centre, in metres, in the desk frame.
- Relative, with a clutch: it moves only while engaged. Dropping or turning the hand is lifting the mouse.
- `delta_px = G(speed) × delta_palm_m × K`, `G(v) = Gmin + (Gmax − Gmin) / (1 + exp(−(v − v0) / w))`.
  *Start*: `Gmin 0.6`, `Gmax 3.0`, `v0 0.25 m/s`, `w 0.08 m/s`, `K = 1920 px / 0.30 m`.
- One Euro filter in metres, before the gain. A 200 ms ring of cursor positions for the click rewind.

## Safety

Each rule names where it is kept. A rule with no test beside it is not yet kept.

| # | Rule | Where it is kept |
|---|---|---|
| S1 | **A button is never left down.** Tracking lost past `lostMs`, the daemon silent for 200 ms, pause, emergency stop, the switch going off, a display change, the app quitting, the injector or the daemon dying: every one sends up for both buttons and Ctrl | **Kept, in three layers, each with its test.** The machine: every halt, and every way out the hand did not choose, writes `release` first (`leave`, `packages/shared/gesture-os.ts`; `test/gesture-os-safety.test.ts` § S1 and its fuzz). The injector: its own dead-man, a release when its stdin closes (what main dying looks like from outside), and `recover` as a replacement's first word (`src/inject/helper.ts`, `src/main/services/gesture-inject.ts`; `test/gesture-inject-owner.test.ts` § S1, `test/gesture-inject-surface.test.ts` § S1 in the C#). Measured at the injector on this desk, not elevated, 2026-11-29: 100 click cycles gave 100 downs and 100 ups strictly alternating; the dead-man lifted a held button after 200 ms; a helper killed while holding was let go 429 ms later by its replacement's `recover`; a helper orphaned by a hard-killed main released in 20 kills of 20, 3 to 100 ms after main's last line. Main: `src/main/services/gesture-os.ts` puts a `release` in front of the injector before it does anything else when the switch goes off, on pause, on the emergency stop, on a `screen` display change (and then pauses), when the daemon dies, when the injector dies (and from then shows the machine no report), and on quit, where `src/main/index.ts` holds the quit until the injector's `dispose` has resolved, whether the quit came from the tray or from the console window closing (`createQuitHold`, `src/main/services/quit-hold.ts`; `test/quit-hold.test.ts`, both orders with a button held) (`test/gesture-os-service.test.ts` § a button is never left down: one test for each way out, each begun with the left button really held). *Not yet measured:* the whole path at the desk with the real injector attached (the acceptance test below: killing the daemon mid-drag releases within 250 ms), and the quit inside a running Electron, which is written, not run |
| S2 | Starts paused, every launch, whatever was true at the last quit | **Kept.** A machine is born paused and its first word is `release` (`test/gesture-os-safety.test.ts` § S2). `src/main/services/gesture-os.ts` makes a NEW machine at every switch-on, and nothing in `bringUp` or `restore` passes `resume`: switching on ends `paused` after the check, a launch with the switch already on in the file ends `paused` and writes nothing, and off-then-on is paused again (`test/gesture-os-service.test.ts` § gesture control starts paused, every time) |
| S3 | A latched emergency stop on a global hotkey. The key only latches: pressing it again clears nothing. Re-armed only by RE-ARM, pressed by a real click or key, and only when the injector has seen a hand's own mouse event within the last second (so a re-arm by keyboard alone is refused until the mouse moves, and fails closed when the injector is not reporting); never by voice, never by a gesture, never by the voice desktop helper, whose clicks carry Windows' injected flag and which may not press SkynetOS's own windows at all | **Kept in main; the key has not been pressed at the desk yet.** `gesture.os.stopKey`, default `Control+Alt+Backspace` (the reasons are beside `DEFAULT_STOP_KEY` in `packages/shared/gesture-os-settings.ts`: Ctrl is the one key gestures can hold, so the chord must contain it), registered with `globalShortcut` at switch-on and let go at switch-off. `emergencyStop` latches in the service as well as in the machine, so it outlives the machine and the switch being cycled; only `gestureOs:rearm` clears it, and that leaves it paused. With no working stop key (another program holds it, or the chord has no Ctrl) nothing is started at all: phase `fault`, code `no-stop-key`. Stopped, a pinching hand sends nothing, so a gesture cannot press RE-ARM (`test/gesture-os-service.test.ts` § the emergency stop latches; `test/gesture-os-safety.test.ts` § S3; `test/gesture-os-contract.test.ts`). `gestureOs:rearm` is user-only and accepted from the board and the JARVIS window alone; that no sentence reaches it is held on the window side (`packages/shared/gesture-os-words.ts`; `test/gesture-os-words.test.ts`: "CANNOT flip the switch or re-arm"). *Not verified:* the registration itself in a running app |
| S4 | The real mouse wins: the cursor not being where the injector put it yields the pointer for one second | **Kept.** The injector's low-level hook stamps `physicalAt` on any mouse event (move, button, wheel) that does not carry Windows' injected flag (`test/gesture-inject-surface.test.ts` § S4 in the C#; measured at the desk 2026-11-29: 290 of William's mouse moves counted as a hand's and 0 as injected). The machine yields for `yieldMs` and lets go (`test/gesture-os-safety.test.ts` § S4). Main hands the machine every fresh report unchanged, and no report at all once it is 300 ms old (`test/gesture-os-service.test.ts` § the real mouse wins; § what the service owes the machine) |
| S5 | OS gesture control has ONE switch, `gesture.os.enabled`, off by default, written only by a user-only channel, the tray, or the file. Off means the daemon is not running and no camera is open | **Kept.** The switch is true only for a literal `true` in the file (`gestureOsConfig`). One function writes it (`setGestureOsEnabled`, `src/main/services/settings.ts`), called only by the service's `setEnabled`, which only `gestureOs:setEnabled` and the tray's Gesture control item (main-side, no channel) reach; the launch never writes it. Every `gestureOs:*` channel is in neither `AGENT_METHODS` nor `REMOTE_METHODS`, and `registerIpc` takes them from the board and the JARVIS window alone (`test/gesture-os-contract.test.ts`). Off: the daemon stopped, the injector disposed, the tick cleared, the stop key let go (`test/gesture-os-service.test.ts`: "is off, with no daemon, no injector and no tick", "the switch going off"). A synthetic or replayed source is never armed by the app |
| S6 | **A gesture never approves.** No button goes down while the cursor is over a SkynetOS confirmation window; the machine cannot produce a `confirm` intent; nothing here answers an agent's permission prompt | **Kept, for the themed window and for its native fallback.** Themed: `confirmBounds` (`src/main/services/confirm-window.ts`) gives every themed question's bounds from the moment its window is made; main hands them to the machine in the injector's pixels at every step, and a press that would land on one is swallowed (`test/gesture-os-safety.test.ts` § S6; `test/gesture-os-service.test.ts` § a confirmation window is never pressed). Native: the one `dialog.showMessageBox` in main (`nativeFallback`) is counted while it is on screen (`nativeQuestionOpen`), and `onNativeQuestion` tells main the moment it opens. Its rectangle cannot be read, so while one is open the machine's `nativeQuestion` fact is true: what is held is let go at once, nothing is pressed or moved anywhere, and the indicator reads `present` / `confirmation-open`. Closing it does not re-press a pinch held through it (`test/gesture-os-service.test.ts` § a native confirmation box; § the machine and the native-question fact). Both fail closed: rectangles or a flag that cannot be read are treated as "everywhere" and "open". Systems-check line 9 refuses arming until the injector and Electron agree about the displays, because the themed rectangles' conversion rests on it (`test/gesture-os-service-check.test.ts`). Also vetoed since 2026-11-29: every SkynetOS window that can show an agent's prompt (the console window of docs/12, since it was merged on 2026-11-30, where every embedded agent's terminal and answer strip are; chat and face windows: `agentSurfaceBounds` feeding `agentRects`, indicator `engaged` / `agent-surface`), and a right click while a console or terminal is UNDER THE PRESS or in front (the helper classes the root window at the cursor as well as the foreground one, because hands are armed from the JARVIS window, which is then the one in front; a terminal inside VS Code or another Electron app carries that app's window class and cannot be told) (`InjectReport.console`) (`test/gesture-os-service.test.ts` § a gesture presses nothing where an agent's prompt can be, and in it § the console window). What S6 does NOT cover is said plainly in docs/07: a pinch is a click, and outside these surfaces a gesture can do what a mouse click can. *Not verified:* the window-side reading in a live app (written, not run). docs/07 § Agent authority is unchanged |
| S7 | An elevated foreground window ignores injected input, silently. The indicator says "blocked". SkynetOS is never run elevated to get round it | **Kept.** The injector reports `blocked` when the foreground window is elevated (`test/gesture-inject-surface.test.ts` § S7 and the display in the C#; measured at the desk 2026-11-29: BLOCKED with Task Manager in front, the injector itself not elevated). The machine lets go and shows `blocked` (`test/gesture-os-safety.test.ts` § S7), and main carries it into `GestureOsStatus`. SkynetOS itself elevated is detected twice over (its own token, through `whoami /groups`; and the injector's hello), set as `elevated` and said in words; it is not refused (`test/gesture-os-service.test.ts` § elevation is said, not hidden) |
| S8 | The socket is loopback, token-checked, refuses an `Origin`, and carries no input | **Kept.** The daemon binds 127.0.0.1, refuses an `Origin` (403) before a wrong token (401) and a second client (409), and has no input message (`gesture-daemon/tests/test_server.py`, `test_cli.py`, and `test_frames.py`: `test_no_request_is_input`). Main makes 16 random bytes at each launch and hands them over in the environment only: never an argument, a file or a log line. It connects with the runtime's own WebSocket, which sends no `Origin` (measured in Electron 44.3.0's main process, 2026-11-29), believes a message only after `parseDaemonMessage`, can send only the closed `DaemonRequest` set (six: `ping`, `check`, `mode`, `haptic`, `watch`, `calibration`), and refuses a hello that does not prove, by HMAC over a fresh nonce, that it is the daemon main started (`src/main/services/gesture-daemon.ts`; `test/gesture-daemon-service.test.ts`, over real loopback against a stand-in that makes the same three refusals; `test/hand-frame.test.ts`) |
| S9 | No image is written or sent, ever | **Main's side kept; the daemon's side stated, not yet held by a test.** Nothing main receives can be a picture: `parseDaemonMessage` builds every message field by field from checked numbers, booleans and short strings, so nothing the contract does not name survives (`test/hand-frame.test.ts` § what the contract does not name does not survive), and main writes no frame to disk at all (no recorder exists yet). The daemon keeps colour, depth and infrared in memory for the frame they are processed in (`gesture-daemon/README.md`). *to build*: a test in `gesture-daemon/tests` that holds it |
| S10 | Typing never clicks: a hand within 6 cm (*start*) of the desk plane over the keyboard rectangle is not engaged | *to build*, needs calibration. What exists: the machine's gate (`overKeyboard`; `test/gesture-os-safety.test.ts` § S10), and main handing the machine the calibration as a fact and pushing it to the daemon when there is one (`test/gesture-os-service.test.ts`). There is no desk calibration yet (the wizard is phase 4): systems-check line 10 says "none yet" and that the keyboard gate is off, and until then typing is NOT protected |
| S11 | The watch never blocks anything. No watch is "camera only", a valid mode | **Kept in main.** No `userData/gesture-watch.json`, or no 32-hex key in it, is camera only: the daemon is started without `SKYNET_GESTURE_WATCH_KEY`, and a key left in the parent's environment is dropped (`watchKeyFrom`, `daemonRecipe`; `test/gesture-daemon-service.test.ts`). Check lines 7 and 8 never fail: the daemon skips them, and one it does not answer is a skip (`mergeCheck`; `test/gesture-os-service-check.test.ts`). Arming depends on lines 1 and 9 only, and a tick asked of a daemon with no watch is ignored |

Every `gesture:*` and `gestureOs:*` channel is user-only: in neither `AGENT_METHODS` nor
`REMOTE_METHODS`. An agent cannot switch hands on, and a phone cannot.

**Every pause he did not ask for says why (2026-12-05).** William: the cursor followed his hand,
"and it also turned itself off two times or at least I wasn't aware of how I turned the program
off". Every service pause reached the machine as `paused`, so the indicator read "you paused it"
for all of them, and main's console, the only place any of them was logged, is discarded by a
desktop-shortcut launch. Now the pushed status carries `pausedBy: { code, say, at, afterHandClick }`
(`GesturePausedBy`, gesture-os-status.ts), set only on a way out of ARMED he did not ask for and
cleared by the next arm: the JARVIS window hidden or minimised, a display change, the daemon
stopped or restarted, the camera gone, a button held that he did not hold, the machine throwing,
the clock running backwards, the Workbench taking the hands, a systems check, a sentence, a stop
for a JARVIS turn, the emergency stop, and a PAUSE press that a hand's own click made (a left up
from the machine within `HAND_CLICK_MS`, 1 s, with no real-mouse event since). His own click or
key on PAUSE sets nothing. The panel shows `PAUSED: <WHY> · HH:MM:SS` under its standing line
(`data-paused-by`), the indicator shows it as the first detail row with "say gesture mode or press
ARM" under it, and the words for each code are in `PAUSE_WHY` (gesture-os-words.ts). A pause
within a second of a hand's click, the real mouse untouched since, reads AFTER A HAND CLICK and
says that click most likely did it. Each one is also one
line in `userData/gesture/gesture-os.log` (local time, rotated to `.1` at 256 KB), with `armed`
and "PAUSE was pressed" beside it, so the next "it turned itself off" can be read back. On his
session of 13:22 to 13:25 nothing on disk says which pause it was: one daemon and one injector ran
throughout (no restart, no camera event), and the voice service was not running before 13:25:11.
The likeliest, in order: the JARVIS window minimised or closed while armed (a hand's click on its
own title bar counts), a hand's click landing on PAUSE beside ARM, a display or work-area change.

**ARM opens the Workbench; his own way out goes on on the desktop (2026-12-05).** William: "Yes to
pause cursor control in workbench, agreed to open Jarvis inside the workbench ... I think ARM should
open the workbench, and if the user leaves the workbench gesture control continues for the out of
workbench experience as the cursor control / desktop control etc". It reverses "leaving the globe
returns it to PAUSED, never armed" for one way out only, and no S rule moves:

- ARM pressed (`resume('hand')`; a press while the desktop helper runs or just ran is a sentence,
  as before) runs every arm check first (`armRefusal`: the switch, the latched stop, the stop key,
  the daemon and the camera, a button Windows may still hold, check line 9 read again, the JARVIS
  window on screen, which opens it if it is closed); then main asks the JARVIS window to
  go inside (`openWorkbench`, the road "go inside" already takes) and the desktop stays paused,
  reply code `workbench`. A sentence arms nothing still: its show-hand wait comes first, and the
  hand shown does the same as the press. If the globe has not gone in 4 s after (`WORKBENCH_OPEN_MS`),
  or the window cannot be asked, ARM arms the desktop as it always did. The ask counts for 15 s
  (`WORKBENCH_ASK_LIVES_MS`, room for a JARVIS window opened cold): going in later carries nothing,
  and an ARM after that asks again.
- Hands that went in armed or by ARM are "carried". Coming out, the route alone arms nothing: it
  is paused, `pausedBy` `workbench`, until the window, its globe back out, says whose act took it
  out (`gestureOs:resume` with `workbench-out` or `workbench-out-sentence`, within 5 s,
  `WORKBENCH_OUT_MS`). OUT clicked, Esc or F11, each only when the browser marks the event trusted,
  is his press: the desktop arms through `armNow`, every check again, and a refusal stays paused
  with `pausedBy` `workbench-out` saying which check. Words ("step out"), a scripted click, the
  palette, main's own "the display went": the show-hand wait, whose hand arms the desktop (not the
  globe again). A press made while the desktop helper is running or just ran counts as words.
- Anything else that pauses while inside (the JARVIS window hidden, closed or minimised, the
  emergency stop, a display change, a systems check, PAUSE, a fault) drops the carry: coming out
  is paused, with that reason shown. Going in by F11 while paused carries nothing.
- ARM pressed while inside carries (nothing is armed until he comes out); a sentence inside is
  still refused, and says the way that arms. Tests: `test/gesture-os-service.test.ts` § ARM opens
  the Workbench; `test/gesture-panel.test.ts` § the way out of the Workbench is a person's only
  when the browser vouches for it; `test/workbench-feed.test.ts`, restated.

## Voice, and the rest of the program

- "Jarvis, gesture mode" arms the machine when the switch is on. When the switch is off he says so
  and nothing happens: a sentence does not flip `gesture.os.enabled`. That is deliberately STRICTER
  than the DESKTOP switch, which a sentence can flip today ("desk on" reaches `desktop:setEnabled`;
  `test/intent.test.ts` asserts it): a voice plan runs once and stops, hands keep moving the pointer
  until told otherwise. The gesture request has three members, arm, pause and check, and its carrier
  is handed no `setEnabled` and no `rearm`. "Pause gestures", "hands off", and a plain "Jarvis, stop"
  pause it. The emergency stop is not re-armed by voice.
- "Gesture mode" and "hands off" used to belong to MANUAL control, the old in-app board gestures.
  They are reassigned here; "manual control" keeps its own words, and "manual control off" also
  pauses armed hands.
- In the Workbench the same gestures become intents on the intent bus (`packages/shared/intent.ts`),
  the grammar voice already uses, so the docs/07 gate applies unchanged.
- The systems check and the state indicator live in the JARVIS Voice window (docs/11), under
  `docs/02-VISUAL-LANGUAGE.md`: integer coordinates, six blues, no blur.
- **The console (docs/12, merged 2026-11-30).** The window that opens at launch is a surface hands
  do not press (S6), so armed hands work around it, not in it. A sentence that names an agent is
  the console's ("tell the stalker agent to …"), but the belt still runs first: one that names
  re-arming or the gesture switch is refused and reaches no agent. With a roster, "open the gesture
  tab" is still this window's panel. docs/12 § With gesture control and the Workbench has the list.

## Systems check

Runs when gesture mode is switched on. Every number shown was measured in that run; no tick without
a figure. Target: under five seconds. The watch never blocks it. Gesture mode starts paused after a
clean check.

| # | Check | Pass when | Who answers |
|---|---|---|---|
| 1 | Sidecar | Version handshake answered | daemon |
| 2 | Camera link | Gemini 335 enumerated on USB 3; firmware read | daemon |
| 3 | Camera streams | Depth and colour at the requested profile; measured rate within 5 % of nominal over one second | daemon |
| 4 | Depth quality | Valid-depth share in the interaction box above the stored baseline less a margin | daemon |
| 5 | Camera moved? | Gravity from the Gemini's IMU within 2° (*start*) of the stored one | daemon |
| 6 | Model | Landmark model loaded; one warm inference timed; GPU or CPU said plainly | daemon |
| 7 | Watch link | Streamer connected; battery read; sample rate measured over one second | daemon (skip, never fail) |
| 8 | Watch clock | A link delay estimate exists and is stable | daemon (skip, never fail) |
| 9 | Input path | Injector loaded; cursor read; the injector's displays match Electron's own reading, re-read at every resume (S6's pixel conversion depends on the two agreeing) | SkynetOS |
| 10 | Calibration | File present, same camera serial, same hand measurements | SkynetOS |

**An answer is never read as a silence (2026-12-04).** A check line's `value` and `say` may be
2,048 characters (`MAX_CHECK_TEXT`, hand-frame-parse.ts, in UTF-16 code units); every other string
on the wire stays at 512. The daemon cuts a line to that before sending it (`wire_bounds.py`). A
check that raises in the daemon, or whose answer is over the 32 KB message cap, is answered with
line 1 failed and the error named. An answer main's sanitiser refuses ends the wait at once, and
line 1 says why (`checkRefusal`). Only a daemon that sends nothing in 8 seconds reads "did not
answer the systems check in time". The first check on the real camera failed exactly that way:
line 3 came to about 525 characters, the whole answer was refused at 512, and the panel said the
daemon had not answered while it streamed at 60 fps.

**A fault met by taking everything down is one fault (2026-12-05).** Main meets five faults by
stopping the daemon, closing the injector and letting the stop key go (`GESTURE_OS_TEARDOWN_FAULTS`,
gesture-os-status.ts; `enterFault` takes no other code). In those the panel reads the null stop key
as LET GO WITH THE FAULT and the injector as NOT RUNNING, both quiet. Before, a daemon that never
said ready drew NO STOP KEY ("Windows refused it", fix: choose another chord) and THE INJECTOR IS
NOT ANSWERING beside it: two false faults, one with a wrong thing to do. `daemon-lost` and
`camera-missing` keep everything else up, so a null key or report there still reads as refused or
silent.

## Where data lives

- `userData/gesture-calibration.json`: the calibration. `userData/gesture-watch.json`: the pairing
  key. `userData/gesture/sessions/*.jsonl`: recorded HandFrames, numbers only.
- The Python environment and model weights: `gesture.daemon.home`, by default
  `%LOCALAPPDATA%/SkynetOS/gesture/`; on William-Desktop `Z:\SkynetOS\gesture\` (C: is short).
  `npm run gesture:install` makes it. SkynetOS starts the daemon; it never installs it.
- Nothing about William's hands is ever in the repo. The repo is public.

## Bringing the hardware up (facts checked 2026-11-29, each against the vendor's own page)

**The Gemini 335.**

- USB vendor id `2BC5`, product id `0800`. A composite device: UVC interface 0 for depth and
  infrared, UVC interface 4 for colour, a HID port for the IMU
  ([udev rules](https://github.com/orbbec/OrbbecSDK_v2/blob/main/scripts/env_setup/99-obsensor-libusb.rules),
  [G330Device.cpp](https://github.com/orbbec/OrbbecSDK_v2/blob/main/src/device/gemini330/G330Device.cpp)).
- **No driver.** It is a UVC camera; Orbbec's Windows driver is for its older OpenNI cameras only.
  A camera Windows has never enumerated is a cable, a port, a hub or the unit, never software.
- Power and data over one USB-C port: under 3 W average, 6.5 W peak, from a port that supplies
  1.5 A. On USB 2 it still appears, after about 20 seconds, but depth falls to 6 frames a second.
  No status light is documented, so a dark camera proves nothing.
- **One registry step, once, as administrator, after the camera first appears.** Windows withholds
  UVC frame metadata by default and without it the device's timestamps are wrong. The package
  ships the script: `python <site-packages>/pyorbbecsdk/shared/setup_env.py` (`--check` to look).
  It writes `MetadataBufferSizeInKB*` under `HKLM\SYSTEM\CurrentControlSet\Control\DeviceClasses`
  for `VID_2BC5` entries. William runs it; no agent does. Until then the daemon stamps frames on
  arrival, which it does anyway.
- **Hardware depth-to-colour alignment only reaches small colour modes**: colour 640×480, 640×360,
  424×240, 320×240 or 320×180, from depth 848×480 or smaller (datasheet V1.6, table 4-6-2). So the
  working profile is depth 848×480 at 60 aligned to colour 640×480 or 640×360 at 60, read from
  `get_d2c_depth_profile_list(colour, HW_MODE)` and never assumed. Depth and infrared also offer
  640×480 and 640×360 at 90.
- Firmware: 1.8.10 recommended for the plain 335 (minimum 1.2.20), updated with OrbbecViewer
  ([releases](https://github.com/orbbec/OrbbecSDK_v2/releases)). Close every stream first and never
  unplug during it: an interrupted update leaves the camera in a recovery mode that needs two
  flashes. The check prints the version it reads; nothing here updates firmware.
- `pyorbbecsdk2` 2.1.3, import name `pyorbbecsdk`, wheels for Python 3.8 to 3.14 on Windows x64.

**The Watch 7.**

- Developer options: Settings, About watch, Software information, tap "Software version" until it
  says developer mode is on. Then Developer options: ADB debugging, Wireless debugging, "Always
  allow on this network".
- Pairing is once per PC: "Pair new device" shows a six-digit code and an address with the PAIRING
  port (`adb pair`). The Wireless debugging screen itself shows the CONNECT port, a different
  number (`adb connect`), which is repeated after the watch restarts or the network changes.
- **The app must ask for Wi-Fi by name.** With the phone in Bluetooth range a Wear OS watch's
  traffic is proxied through the phone, which will not carry UDP to a LAN host: a `NetworkRequest`
  for `TRANSPORT_WIFI`, the socket bound to that network, released when streaming stops.
- Sensors: a typed foreground service (`health`) and a wake lock, or listeners stop with the screen
  off. **Read from the watch itself, 2026-11-29** (`dumpsys sensorservice`): LSM6DSV accelerometer,
  LSM6DSO gyroscope and Samsung's game rotation vector, each `maxRate=100.00Hz`, no batching,
  non-wake-up. 100 Hz is the ceiling on this watch; `HIGH_SAMPLING_RATE_SENSORS` (which lifts
  Android's 200 Hz cap) is declared and buys nothing here. Measured delivery: 99.9 Hz, screen on or off.
- The watch reached the PC with no new firewall rule when the listener was `node.exe`. The daemon
  listens as the environment's `python.exe`, which Windows treats as a different program: the rule
  below may still be needed for it, and the systems check will say.
- On a network Windows has marked Public, inbound UDP is blocked until one rule allows it (elevated
  PowerShell, William's to run): `New-NetFirewallRule -DisplayName "SkynetOS watch UDP in"
  -Direction Inbound -Action Allow -Protocol UDP -LocalPort 7422 -RemoteAddress <watch-ip> -Profile Public`.
  A dismissed first-run firewall prompt for `python.exe` leaves block rules that beat it. A VPN
  client's "invisible on LAN" setting makes the PC unreachable from the watch and must be off at home.

## What has been measured

| Phase | Done when | Measured |
|---|---|---|
| 0 Safe ground | Clean tree on a new branch; suite passing; decisions recorded | 2026-11-29: `npm run verify` exit 0, 173 files, 2,785 tests, on `wave2/gesture-engine` at `91ec8d4` |
| 1 Sidecar and camera truth | Check lines 1 to 5 print measured values; ten minutes with under 1 % dropped | **Camera seen 2026-11-29 18:33** after a move to another port. The daemon's `devices`, first contact: Gemini 335, `2BC5:0800`, USB 3.2, firmware **1.4.60** (older than the recommended 1.8.10, newer than the 1.2.20 minimum), laser interleave offered. Without a camera: 60.000 fps for 60 s on the synthetic source, 0 dropped, capture to socket 1.5 / 2.6 ms p50 / p95. Check lines and the ten-minute run on the real camera: in progress. **2026-12-04, first check from the app on the real camera:** lines 1 to 6 all read "did not answer" while the daemon streamed 59.9 fps with the model warm; line 3 was over the sanitiser's 512-character string bound and voided the answer (§ Systems check, fixed the same day; not yet re-run on the camera). **2026-12-05, the next switch-on:** the daemon never said ready (its ready line went to stderr while the camera was still opening: § Contract A) and the panel drew two false faults beside it (§ Systems check); both fixed the same day, not yet seen on the camera |
| 2 Landmarks in metres | 21 metric joints; held-still fingertip jitter ≤ 5 mm raw, ≤ 2 mm filtered; dropouts < 1 %, none > 100 ms | — |
| 3 Desktop control, camera only | Every acceptance test below; pinch precision ≥ 98 %, recall ≥ 95 %; false activations an hour measured; 60 minutes stable | **The input path, measured 2026-11-29, cursor movement only** (`npm run gesture:inject:*`, from an elevated shell): all twelve corners of the three displays commanded and read back with **0 px error**; write to acknowledgement 0.11 / 0.21 / 1.19 ms p50 / p95 / max over 1,000 batches at 60 Hz; start-up 394 ms warm, about 1.3 s cold; the hook counted our moves as injected and none as a hand's; parent hard-killed mid-"hold" (dry run): released in 3 to 100 ms, 20 of 20; dead-man 212 ms. The machine: 222 tests on a synthetic hand. **Real buttons, run by William from an ordinary (not elevated) terminal, 2026-11-29 18:5x** (`npm run gesture:inject:clicks -- go`, every press inside the probe's own window): 100 click cycles gave 100 downs and 100 ups, strictly alternating; the dead-man brought a held button up 200 ms after it went down; a helper killed while holding had its button released 429 ms later by the replacement's `recover` (one start-up, the accepted limit); a `release` with nothing held sent no button event and opened no context menu. `gesture:inject:report -- blocked`, same terminal: injector not elevated; with Task Manager in front it said BLOCKED; the hook counted 290 of his mouse moves as a hand's and none as injected; DPI awareness 2 (per-monitor). **The UIPI hazard is real on this Windows build, and the owed-up fix is what releases it: measured by William, 2026-11-30, ordinary terminal** (`npm run gesture:inject:uipi -- go`, helper wire 2): left held inside the probe's window; Task Manager brought to the front by keyboard; `release` sent; the helper booked `held left = true, owed left = true`; the page received NO button-up; back in a normal window 156 ms later Windows STILL had the button down (`GetAsyncKeyState`), the helper sent the owed up once, and the page received its button-up 5,512 ms after the release. Before the fix that button would have stayed down with every indicator saying up. `gesture:inject:report -- blocked`, same day: the injector at medium integrity reported BLOCKED with a normal terminal in front and the cursor over an administrator terminal (the under-cursor rule), not blocked over a normal window, BLOCKED again when Task Manager was clicked; a terminal under the cursor and in front withheld the right click; 304 hand moves counted, 0 injected. Seen and not explained: his click on Task Manager was not counted as a hand's button press (a hook at medium integrity may not be shown input bound for a higher window), so the hook's "a hand is holding this button" is blind over such windows. The 100-click run on the new helper first stopped at its own guard ("the real mouse was touched: not pressing"), then, hands off, PASSED: 100 downs and 100 ups strictly alternating; dead-man up at 214 ms; a helper killed while holding released 483 ms later by the replacement's `recover`; a `release` with nothing held sent no button event and no context menu. No `might-hold.json` and no helper process was left behind. Not yet: wheel and Ctrl on a real window; a hand driving any of it |
| 4 Systems check, calibration, trainer | William finishes the wizard unaided in under three minutes | — |
| 5 Watch | Rate and delay measured; hand identity 100 of 100; a tick on click | **Link and rate measured 2026-11-29** on the real watch (SM-L310, Android 16, One UI 8 Watch; the direct-built APK, `tools/watch/status.mjs`): 75 s, 2,949 verified datagrams, 0 lost, 0 out of order; accelerometer, gyroscope and game rotation vector 99.9 Hz each, **held with the screen off**; ping round trip 75 of 75 answered, 4.9 / 15.8 / 35.2 ms min / median / max; stopped clean (no service, `Wake Locks: size=0`). Haptics: a "long" buzz was felt (William, 2026-11-29; the watch's log shows the vibration finished, usage `HARDWARE_FEEDBACK`); the "double" was not clearly felt, so the short patterns are too gentle as built and their strength must become a setting before a tick on click means anything. Not yet: the delay by gyro correlation against the camera, hand identity, a tick on click, battery drain per hour |
| 6 Landmark model bake-off | One model chosen on this desk | needs William's decision on recordings |

Acceptance tests for desktop control: the cursor reaches all four corners of all three displays
within one pixel; a pinch held ten seconds while the hand leaves the frame ends with the button up;
one hundred click cycles give one hundred downs and one hundred ups, in order; killing the daemon
mid-drag releases the button within 250 ms; with Task Manager focused the indicator reads "blocked".

Targets for the whole path: motion to intent ≤ 60 ms (allocation: camera 20, inference 10, lift and
socket 3, decisions 1, injection 1); zero left/right swaps; no mouse button ever left down.

**"It took a bit for the program to recognize a click" (William, 2026-12-05), replayed the same
day** (his recordings of 2026-11-30, the real machine, nothing attached; contact = aperture under
`pinchOn`). Recording B, his index pinches: the machine as it was then (v1), 12 left downs, contact
to down 0 / 17 / 18 ms min / p50 / max; today's two-finger tap, with his middle finger made to
follow his index (a proxy: no real two-finger tap is recorded yet), 11 downs, 0 / 17 / 19 ms. The
daemon's capture to emit on the same files: 21 / 35 ms p50 / p95. Recording C (desk life, fists)
and A: no left down in either machine. A clean synthetic tap: 17 ms. So the machine adds one frame
to a clean tap. What does hold one: a tap made while the ring and little fingers are still folding
is held by the pending gate (`pinchPendingMs`, the gate that keeps a closing fist from clicking) for
83 to 283 ms, after which it is a whole click at release or nothing at 250 ms; shortening that gate
let a slow fist through as a left down in the synthetic fist runs, so **no value was changed**.
Also on the way, by design: each engagement needs the fingers opened past `pinchOff` before the
first tap counts, the engage dwell is 100 ms, and S4 yields the pointer for one second after the
real mouse moves. The idle wake (the daemon slowing when no hand is seen) costs at most about 33 ms
and one round trip on the first frame back, and is not the cause. Owed: one real two-finger tap
recorded on his hand, which is what would show whether his taps sit in the pending gate.

## Open, William's to answer

1. ~~Which wrist wears the watch?~~ **Answered 2026-11-29: the right wrist, buttons toward the
   body.** The right hand is the pointer hand (`gesture.watch.wrist`, `gesture.watch.buttons`).
2. Zoom start: both palms open and facing, or both hands pinched? Both are built behind a setting; he chooses at the desk.
3. Scroll grab with thumb to middle finger: wanted?
4. Bake-off recordings: keep the no-images rule (models run live, one after another), or a scoped,
   deleted-afterwards recording outside the repo? No agent chooses this.
5. Which monitor hosts the fullscreen Workbench? (Wave 2's second half; not this document.)
