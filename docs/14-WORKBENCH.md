# 14 — The Virtual Workbench: inside the globe

William, 2026-11-20: a 3D gesture-controlled globe INTERIOR, "a physical globe grid around the user
in 3D space", cinematic, where his files live on the sphere and his AI's work is drawn live.

**Phase 1, built 2026-11-30: the globe is a place you can go inside, fullscreen, and steer.** It has
a real camera, a fixed-step simulation, a fullscreen layout at a measured cost, and one small set of
scene actions that a mouse, a keyboard, a sentence and (when main feeds them) hands all end in.

**Not yet seen on a screen by William.** It has been seen in stills captured from an Electron
window that was never shown (`tools/workbench-probe.mjs shots`), and every number below was
measured there. What that cannot tell him is in § What the probe cannot see. Everything in the
vision that is NOT built is listed, in the order it will be, in § Not built.

This document is normative for the Workbench the way docs/11 is for the window it lives in. The
window, the chrome and the orb are docs/11; the pixel rules are docs/02; hands are docs/13.

---

## The shape of it

- The Workbench is a **mode of the JARVIS window**, not a new window. GLOBE (beside the text box),
  F11, "go inside", or the palette: the window fills one display, the camera dollies in through the
  surface, and you are inside the sphere looking at its far wall. The same again, or Escape, comes
  back out, and the window goes back exactly where it was.
- **At rest outside, nothing has changed.** The orb in the 480 window is drawn by the same shader
  binary, from the same numbers, as before this phase. That is held by a captured comparison, byte
  for byte (§ Proof).
- Everything it does changes the **view**. Nothing here opens a file, runs a program, edits the
  board or reaches a channel docs/07 guards. `select` marks an item; the context ring shows what is
  known about it. The ring has no commands yet.

## The camera

`packages/shared/workbench-camera.ts`, tested in `test/workbench-camera.test.ts`.

Until this phase the eye was a constant in the shaders (z = 1 / 0.22 = 4.545 globe radii) and the
globe turned under a 3 x 3 rotation. That projection, `x' = x * scale / (1 - 0.22 z)`, is exactly a
pinhole at z = 4.545 with focal length `scale / 0.22`. So there was always a camera; it could not
move. Now there is a pose with a view matrix (`mat4LookAt`), a projection matrix (`mat4Perspective`,
infinite far plane, a real near plane) and their product, and a rig with two rest states:

| | Eye | Half field of view, shorter side | Sphere |
|---|---|---|---|
| **OUTSIDE** | z = 4.545 | 20.8° | radius 1 |
| **INSIDE** | z = 0.6: behind the centre, looking through it at the far wall | 42° | the chosen radius, 0.72 to 2.5 |

- **The way in** is `enter`, 0 to 1. The eye dollies down the view axis through the near surface;
  the field of view widens as the SQUARE of the way in (widening as fast as the eye moves would
  shrink the globe on the canvas for the first quarter of the flight; measured, then fixed).
- It is **eased, about 900 ms, interruptible and reversible**: `enter` is a critically damped
  spring toward 0 or 1 (within 1 % at 900 ms), so asking to leave mid-flight carries the speed it
  had, slows, and comes back, with no jump in position or in speed. `prefers-reduced-motion` makes
  it a cut.
- **Inside, the surface is seen from behind**, which is a mirror image. The instant the eye is
  within the sphere, longitude is flipped (the body's x, in its own frame), so what was east of a
  pin is still to its right and nothing that is ever written on the sphere will read backwards.
  The 15° grid is symmetric under that flip and the surface's displacement is sampled at the DRAWN
  position, so at the crossing nothing moves but the pins. What is behind the eye is clipped at the
  near plane by the GPU (the "other faces"), and light fades over the last stretch before that
  plane, so nothing pops as the eye passes through the shell.
- The field of view is measured on the **shorter side**, so the 720 x 1280 portrait display sees
  as much of the wall as a 1920 x 1080 one.
- **Rotation is an arcball.** The point of the sphere under the pointer follows the pointer: from
  outside the near face, from inside the wall ahead (`arcballDelta`: the rotation between the two
  rays' hits). Past the limb it rolls about the view axis. Released while moving it coasts (the
  spin decays with a 450 ms time constant, capped at 8 rad/s); set down, it stays. The turn is
  applied on top of the globe's own orientation, so a hand can steer while JARVIS holds a focus.
- **A focus still turns the globe to its pin**: to the front of whichever side the eye is on (the
  far wall's middle, inside), re-aimed when the eye crosses the surface.
- **Inside, the idle spin eases to a stop.** A place that is steered holds still.
- **Expand and contract** change the sphere's radius round a viewer who stays put (0.6 from the
  centre): at 0.72 the eye is five sixths of the way to the wall behind it and the sphere is tight
  round the view; at 2.5 it is a hall. The grid's cells grow a little with it and the pins shrink
  with distance. (From the exact centre a radius is invisible, which is why the eye is not there.)
- **Leaving**, the arcball's turn eases home, so OUTSIDE is JARVIS's own orientation again and rest
  is exact: `enter` 0, the identity, nothing moving.

**What fades out on the way in.** The orbit (the icons, their trails, the tendrils, the moons, the
centre panel, the HUD's rings and ribbon) is placed through the camera while it shows, fades over
the first half of the flight, and is not drawn inside. Bringing each of them inside is a later
phase (§ Not built, 6, 7, 9, 10); this phase does not pretend to. The wisps stay: from inside they
are light beyond the glass.

## Engine rules

`packages/shared/workbench-sim.ts`, tested in `test/workbench-sim.test.ts`.

- **Simulation and drawing are separate.** The simulation advances in fixed steps of 1/120 s by the
  real time passed (`advance`), and what is drawn is the last two steps blended by the remainder.
  The same 600 ms reaches the same state at 30, 60 and 144 frames a second (tested to 1e-6).
- **Everything that moves is a spring or a decay on one clock**: the way in, the radius, the ring
  opening (critically damped springs, exact per step), the spin after a release and after an arrow
  key (a decaying impulse whose sum is the angle asked). The clock can be paused, slowed (`rate`)
  and scrubbed (`scrubTo`; `save` / `load` to go back). No test waits for real time.
- **No allocation in the frame loop.** The simulation's state is three Float64Arrays; the camera,
  the pick and the marks are made once and refilled. Tested: 60,000 frames grow the heap by less
  than 96 KB. (The renderer's older per-frame allocations, in `Facing` and `mul3`, are unchanged.)
- **Rest is exact, never 0.0003.** A spring this close to its target IS at its target, which is
  what lets the renderer hand the picture back to the old shader.
- **The loop still stops when the window is hidden.** Unchanged.
- **Pure and timerless.** No file under `packages/shared/workbench-*.ts` names a clock or a timer
  (tested): time arrives as `advance(dt)` and as the `t` on each action.

## Fullscreen, at an honest cost

- **The layout** (`hologram:setWorkbench`, `src/main/services/hologram-window.ts`): the window fills
  one display, edge to edge. It is a layout of its own, per run, like SPLIT: it writes neither
  `hologram.size` nor `hologram.desk`, and leaving puts the window back exactly where it was (or
  into SPLIT or DESK, if one was on). While it fills a display the window is **not** always-on-top,
  so a confirmation, the board or a terminal can come in front of it.
- **Which display** is `hologram.workbench.display` in settings.json: `"window"` (the default: the
  display the window is on when it goes in) or a monitor number as desktop control counts them.
  **Nothing assumes the primary**; the only mention of it is where the window goes back to if its
  own place has gone. **D**, inside, moves the Workbench to the next display and remembers it.
- **The fraction** is `hologram.workbench.fraction`, N: the intensity pass and the dither pass are
  rendered at 1/N of the display each way, and a third pass draws that to the canvas with every
  rendered pixel an N x N block of whole device pixels (`texelFetch`, integer division: no sampler,
  no filter, no fractional coordinate). The dither's cell and the scanline are whole blocks too. The
  overlay (icons, the panel) stays at the display's own resolution. File-only; 1 to 4.
- **The default is 2, and cost is not why.** Measured (below), every fraction from 1/1 to 1/4 fits
  the budget several times over on this GPU. The reason is the look, from captured stills: at 1/1
  the grid is one device pixel wide on a 1080p display, a hairline that does not read as the orb;
  at 1/2 it is two, the weight it has in the 480 window, and a 1920 x 1080 display shows a
  960 x 540 picture. **William should look at 1 and 2 (and 3) on his own displays and say.**
- In the chrome, the canvas is the whole window behind the rows; every row keeps its place and its
  own field, the gesture indicator among them (armed hands are paused when it is not on screen).

## Control: three ways to the same seven actions

`packages/shared/workbench-control.ts` (`WorkbenchAction`), tested in `test/workbench-control.test.ts`.

| Action | Mouse | Keyboard | Hand (`workbench-hands.ts`) | Voice, palette |
|---|---|---|---|---|
| **enter** | GLOBE | F11 | — | "workbench", "enter the globe", "go inside" |
| **leave** | OUT | Esc (after the stop), F11 | — | "leave the globe", "step out", "outside" |
| **rotate** | drag; it coasts on release | arrows (Shift: three times as far) | index and middle together, pointing; move; open the hand to let go and it coasts | — |
| **expand** | wheel | `+` `-` | two hands apart or together | — |
| **point** | move | the middle of the view | open hand, palm to the screen | — |
| **select** | click | Enter | those two fingers tapped to the thumb | — |
| **context** | right click | C, Menu | a fist, held | — |

- **Nothing is mouse-only.** With no pointer over the globe the ray is the middle of the view; the
  arrows aim it, Enter selects, C opens the ring. A key that turns the globe puts the ray back there.
- **A press that stays inside 5 px is a click**, and turns nothing.
- **S** cycles the sound (off, subtle, full) and **H** shows the help lines; both are on the HUD too.
- **Escape is the window's STOP first, always**, and then the way out. F11 does not stop anything.
- **A sentence changes this view and nothing else.** `{ op: 'workbench', on }` is one more control
  of the window (`hologram:control`), performed exactly as the button. THE MATRIX keeps its own
  words ("enter the matrix").
- **Hands.** Since 2026-11-30 the vocabulary is docs/13's second one and the mapping is the presence
  layer's (`workbench-hands.ts`, tested on synthetic streams and on his recordings: five minutes of
  desk life produce no action). A hand must be OFFERED, open and palm to the screen, before it has a
  ray. Hands reach the window as `workbench:hands` while the globe is inside, fullscreen or not.
  **Not yet seen on his hand:** the two-finger point and the two-finger tap.

## The ray, what is selected, and the ring

- The ray goes through the pointer (or the middle of the view) from the eye. Where it meets the
  sphere: a small **reticle**, the outline of the **15° cell** it is in, and a ring round the
  nearest **pin** within 4° of arc. They are light ON the surface, in the body's frame
  (`workbench-marks.ts`), drawn by the globe's own shader with the pins, so they turn, flip,
  displace and dither as the grid does. No new colour: inside, the canvas holds exactly the
  palette's seven (census of the captured stills).
- **Select** chooses the pin under the ray (a double ring), or on empty map clears. **Context**
  opens the ring on what the ray is on, else on what is selected: eight arcs that open out round
  the pin, and in the readout the facts main already sent for it (path, kind, coordinate, when it
  was last touched). In stream mode the scene arrives redacted, so the readout shows no more than
  the globe does.
- Items that live on a moon are not on this sphere and are never what the ray finds.
- The readout (`WorkbenchHud.tsx`) is DOM text in the window's face, in the stage's corner.

## What happens when it cannot

| What fails | What happens |
|---|---|
| WebGL2 is refused | The 2D sphere draws, as before. Going inside is refused: `THE WORKBENCH NEEDS WEBGL2 — THIS WINDOW IS DRAWING THE 2D SPHERE`. |
| The camera's shader does not compile or link | The orb is untouched (its own program is separate). Going inside is refused with the compiler's first line. Seen for real while building this: a uniform's precision differed between the two stages. |
| No display can be filled (none connected, an older main) | Said, and it goes inside in the window as it is. |
| The chosen display is not connected | The display the window is on is used, and the caption says so. |
| The Workbench's display is unplugged while inside | Main puts the window back, tells the page to come out, and the caption says `DISPLAY n WAS DISCONNECTED — THE WORKBENCH CLOSED, BACK IN THE WINDOW`. It does not take over another display unasked. |
| The canvas is under 360 px a side | `TOO SMALL TO GO INSIDE — 330 PX, NEEDS 360. MAKE THE WINDOW LARGER`, and the window is put back. |
| A hand is lost mid-turn | The globe is let go of without a throw; the ray goes. |

**Not handled:** a WebGL context lost while running. The renderer has never handled that, in or
out of the Workbench; it is the same black canvas as before and wants its own fix.

**Two small lies it can still tell.** A sentence is answered before the window has tried: he says
"Going inside." even when the caption then says it was refused. And "step out" said with the JARVIS
window closed opens the window to tell it (`services/hologram-control.ts` opens it for every
control but close and minimise). Neither changes anything; both want fixing where the reply is made.

### What has been run, and what has not

- **Run, offscreen, on the built page** (`out/renderer`, an Electron window in offscreen mode, a
  stand-in bridge that answers `hologram:status`, `hologram:setWorkbench` and `turn:stop` and
  resizes the window as main would): GLOBE fills a 1920 x 1080 "display" and goes inside; the arrows,
  `+`, the mouse's move, drag and wheel each change what the readout says; D moves it to a
  720 x 1280 one; Escape comes out and the window is 480 again; a 330 px window with no display to
  fill is refused in words; a 640 px one goes inside in the window; a display that "goes" while
  inside brings it out with the reason in the caption. 60 frames a second there, FRAME 0.2 to 0.5 ms.
- **Not run at all: main's side.** `setHologramWorkbench` in `hologram-window.ts` (the real
  displays, `setBounds`, the focus, always-on-top handed back, `display-removed`) has been
  typechecked and read, and its pure half (`workbench-layout.ts`) is tested, but it has never
  moved a real window. SkynetOS was not started for this phase. **That is the first thing to look at.**
- **Not run: a pin under the ray in the page.** The page smoke had no scene (nothing feeds it), so
  select and the ring were exercised in the renderer (the probe's stills, the controller's tests)
  and not through the page's readout.

## The frame budget

The target is the brief's: 60 frames a second with at least 8 ms of headroom, so a frame may take
**8.67 ms**, everything included. `packages/shared/workbench-budget.ts` holds that table as numbers
(`checkBudget`), and `tools/workbench-probe.mjs budget` fails when a row is over.

Measured 2026-11-30 on this desk: **ANGLE (NVIDIA GeForce RTX 5070, Direct3D 11)**, Electron 44, in
a window that was never shown, 400 frames a row, JARVIS speaking, 24 items on the globe. Three
figures per row, because no single one is honest alone:

- **GPU waited for**: each pass ends with a one-pixel read-back, which blocks until the GPU has
  drawn it. This is the table. It is an upper bound: it includes one round trip to the GPU process
  per pass (0.1 to 0.3 ms each, measured on its own).
- **CPU submit**: the time to build and submit the frame, the figure the perf readout has always
  shown.
- **GPU alone**: the GPU's own time for the whole frame, from `EXT_disjoint_timer_query_webgl2`.

The page's clock has a resolution of 0.1 ms, so every figure is a multiple of it. p50 / p95, ms, at
the default fraction 1/2:

| Display, rendered | Camera | Sim | Light (intensity) | Dither (post) | Blocks (upscale) | Icons (overlay) | **Total, GPU waited for** | Total, CPU submit | GPU alone |
|---|---|---|---|---|---|---|---|---|---|
| 1920 x 1080, 960 x 540 | outside | 0.0 / 0.0 | 0.7 / 0.9 | 0.1 / 0.2 | 0.1 / 0.2 | 0.2 / 0.3 | **1.2 / 1.4** | 0.5 / 0.6 | 0.057 / 0.060 |
| | mid-flight | 0.0 / 0.1 | 0.5 / 0.6 | 0.1 / 0.2 | 0.1 / 0.2 | 0.1 / 0.2 | **0.8 / 1.0** | 0.3 / 0.4 | 0.045 / 0.052 |
| | inside | 0.0 / 0.1 | 0.5 / 0.6 | 0.1 / 0.2 | 0.1 / 0.2 | 0.1 / 0.2 | **0.9 / 1.1** | 0.3 / 0.4 | 0.043 / 0.047 |
| 720 x 1280, 360 x 640 | outside | 0.0 / 0.1 | 0.9 / 1.1 | 0.2 / 0.3 | 0.1 / 0.3 | 0.2 / 0.3 | **1.4 / 1.9** | 0.6 / 0.8 | 0.048 / 0.052 |
| | mid-flight | 0.0 / 0.1 | 0.5 / 0.8 | 0.2 / 0.3 | 0.2 / 0.3 | 0.1 / 0.2 | **1.0 / 1.4** | 0.3 / 0.4 | 0.035 / 0.042 |
| | inside | 0.0 / 0.1 | 0.5 / 0.6 | 0.1 / 0.2 | 0.1 / 0.2 | 0.1 / 0.2 | **0.8 / 1.0** | 0.3 / 0.4 | 0.034 / 0.040 |

That is one run of `npx electron tools/workbench-probe.mjs budget`. It was run three times while
other work was building on the same machine, and the runs differ by up to three times: **the worst
p95 total seen in any row of any run was 3.9 ms** (720 x 1280 at 1/2, outside: light 2.3, dither
0.6, blocks 0.6, icons 0.7). That frame is the one `test/workbench-sim.test.ts` holds the budget
table against.

Every other fraction is in the same range (`budget.json` beside the log has all 24 rows): at 1/1
the worst p95 with the GPU waited for was **1.4 ms** in that run and 3.2 ms in the slowest. The simulation's own cost, timed in Node
where the clock is fine enough: **0.3 µs a frame** at p50, 0.5 µs at p95 (two steps and a pose).
Outside costs more than inside because the orbit (trails, tendrils, icons, moons) is CPU work that
inside does not do.

**So: the budget is met with room.** The worst row of the slowest run, at any fraction, with the
GPU waited for, is under half of 8.67 ms (12.8 ms to spare of the frame's 16.67), and the GPU
itself spends under a tenth of a millisecond on a frame.

### What the probe cannot see

A window that is never shown is not composited, is not presented, and does not wait for vsync. So
the probe says nothing about: whether Windows gives a frameless window that fills a display an
independent flip or composes it; how evenly `requestAnimationFrame` paces on each of the three
displays; whether anything else on the desk (OBS, a game) takes the GPU. **William must look at
that himself**: inside the Workbench, **Ctrl+Shift+P** adds a line to the readout,
`FRAME 0.7 MS OF 8.7 · SIM 0.0 · LIGHT 0.6 · DITHER 0.0 · BLOCKS 0.0 · ICONS 0.0`, beside the
existing fps and p50/p95 line in the corner. If the corner says 60 fps (or the display's own rate)
and FRAME stays in single digits, it is as measured.

## Proof: at rest, it is the picture it was

`npx electron tools/workbench-probe.mjs identity`

The same 630 frames (every mood, both level streams, a focus arriving and leaving, the Workbench
never touched) rendered by the working tree's renderer and by the renderer of commit `91ec8d4` (the
last before the camera), each driven through its own `requestAnimationFrame` loop with a fake
clock, at 480 x 480, 330 x 330, 640 x 900 and 767 x 767. Twelve frames of each are read back and
compared: **48 frames, 0 bytes differ**, and the same run twice differs by 0 bytes too, so the
comparison is not passing by accident of noise.

It holds by construction, not by luck: the globe has two programs, the first is not edited and is
the one in use whenever no camera is set, and every expression the renderer changed reduces to the
old operand in the old order when the Workbench is not engaged (`test/workbench-render.test.ts`
holds the sources to that).

## The seam: what main must push for live hands

Not built, and not this phase's to build. What the window needs is exactly this:

1. **The type** `WorkbenchHandSample` (`packages/shared/workbench-hands.ts`), one per camera frame:
   `{ t, frame, presence, hands }`, where `t` is milliseconds on ONE monotonic clock (main's
   `atMs`), `frame` is `'desk'` (a `'camera'` sample is refused: there is no box to map), `presence`
   is the depth blob, and each of at most two `hands` (the pointer hand first) is
   `{ id, palm, direction, pinch, pose }`: `FrameHand.id`; `FrameHand.palm` and
   `FrameHand.palm_normal` in metres in the desk frame; `pinch` the OS machine's own decision (its
   DOWN or DRAGGING), not a raw aperture; `pose` `'open' | 'peace' | 'other'` from the pose model.
2. **One function** the window calls with each: `renderer.workbench.hand(sample)`
   (`WorkbenchController.hand`, `src/renderer/hologram/workbench.ts`).

Main has every field already. What it has to add: a push event to the JARVIS window carrying the
sample while the Workbench is on, and **the rule for which machine a pinch belongs to**. While the
Workbench has the hands, the OS machine must not also press Windows' button with them; that is
main's decision ("what has focus", wave-2 brief § Gesture set) and the one rule this side cannot
enforce. The mapping's numbers marked *start* (`WB_HANDS`) are opening values for the desk, and its
two-hand start has the OS machine's two modes by the same names (`palms`, the default, and `pinch`).

## Built on 2026-11-30: the world, the orbit, presence (each seen only in stills)

Three layers went on top of phase 1 the same day, each built by an engineer who owned its files and
measured offscreen. **None has run in the live app, and none has been seen moving on a screen.**
Stills: `private/workbench-stills/world`, `orbits`, `presence` (git-ignored). The hand column of the
control table above and "The seam" below describe phase 1; the vocabulary changed on 2026-11-30
(docs/13 § The vocabulary) and the seam is now the feed described here.

**The world.** The sphere is 4,096 equal-area slots on a Fibonacci lattice; a file has one slot for
good (`workbench-slots.ts`). A repo is a country, its first-level folders provinces growing as
wedges from the capital; countries sharing a parent folder form a continent. Borders are Voronoi
edges whose sides differ: coast, country, province. Each file is a tile from one atlas, drawn
instanced: its icon says what it is (24 glyphs, `workbench-icons.ts`), its frame and ground tint
where, its light how recently and what is happening to it; a missing path is drawn broken. The
layer draws only while the Workbench has the camera, dissolving in over the first fifth of the
flight. Full, the least recently used file gives up its slot. Measured with a full globe on a busy
machine: 2.8 / 7.6 ms p50 / p95 at 1920x1080 at 1/2, of a limit of 8.67. *Not yet:* main does not
push its map to the window (so the live app would show only this session's files); no eviction or
creation animation; reading and writing shown only for the focused file.

**The orbit.** In Workbench mode the last eight files the feed reported orbit as cards: Kepler
ellipses outside, round the line of sight inside (an orbit round the centre would cross his face).
A touch reserves a slot; the spine reaches, latches, pulls the file up and lets go; the ninth sends
the oldest home. Cards, trajectories and tendrils are light in the intensity pass, so the post pass
dithers them and every still holds exactly the palette. A card shows contents only when the feed
sent them (the trusted-roots rule). A director caps flights at two and folds a folder's burst into
one flight and a count (`workbench-orbits.ts`, `workbench-cards.ts`, `workbench-director.ts`).
Measured: 1.4 / 4.9 ms. *Not yet:* a satellite cannot be picked by the ray; cards overlap the
world's labels in places.

**Presence.** While the window has the Workbench layout main sends `workbench:hands`, one sample per
camera frame, to this window alone; the desktop machine is let go of and kept paused, and stays
paused on leaving (`test/workbench-feed.test.ts`, with the real machine). A hand must be offered
(open, palm to the screen) before it has a ray; from the ray, two fingers held and moved drag, two
fingers to the thumb select, a held fist opens the ring. Everything it touches is sprung from a
measured quantity of the hand (`workbench-motion.ts`, `presence-layer.ts`): the reticle leans and
tightens, the cell swells, a tap ripples, a grab takes hold and overshoots on release, the hand's
own strokes dim when tracking is unsure. Eight hand states, each drawn and worded. Replayed with
his recordings: five minutes of desk life produce no action; the ray on his still hand wanders
2.3 px at 1080p. *Not yet seen on his hand:* the two-finger point and the two-finger tap.

**Together (consolidated the same day).** The controller resolves the ray once, card first and then
wall; selecting a file on the wall flies its card up; a file with a card gets no wall plate; plates
dodge cards. Main sends the atlas as `workbench:world` to this window alone (on entering, when a slot
changes hands, after a disk refresh that changed an answer); a map that will not parse is refused
whole, in words. Sound is wired (`hologram.workbench.sound`, saved; S and a HUD button). The second
hand is drawn. Everything on at 1920x1080, machine quiet: **1.2 / 1.4 / 2.1 ms** p50 / p95 / max of
8.67 (before the consolidation 1.7 / 5.7 / 17.0: the slow frames were garbage collection, 209 KB a
frame, and the map rebuilding on every touch). *Still open:* about 10 KB a frame is allocated,
against the engine's zero rule (the `combined` probe exits 1 on it); a globe inside in the ordinary
window gets hands but no map (`workbench:world` follows the fullscreen layout only);
`hologram:setWorkbench` is accepted from the board window as well as this one; a tap inside the
globe has no tick on the wrist.

## Not built, in the order it will be

Phase 1 is items 1 and 2 of the brief's eleven. Everything else in the vision:

1. **Live hands in the Workbench** (the seam above): the push from main, and whose pinch it is.
2. **One coordinate, one file** (brief 3): 4,096 equal-area slots on a Fibonacci lattice, the
   neighbour graph, the migration of the atlas. Pins are still `globe-atlas.ts`'s hashed cells.
3. **Countries and continents** (4): folders as contiguous patches, borders as great-circle lines.
   Until then the wall is a grid with dots on it; **the files are not yet readable as places.**
4. **When the globe is full** (5): eviction, and its dissolve.
5. **Text in 3D** (8): no label is drawn on the sphere. A pin's name is in the readout only.
6. **Eight satellites** (6), **the tendril with glyphs** (7), **constructs** (9: code stream,
   terminal, paper, model, directory circuit, search sweep) and **the orb in front of him** (10),
   INSIDE. Today the orbit, the tendril, the centre panel and the HUD fade out on the way in. Inside
   the globe, JARVIS's live work is not drawn in this phase except as its pins and the turn to them.
7. **Other drives as planets** (11).
8. **The director** and **agent events** (`WorkbenchEvent`).
9. **A ray that is a ray**: from a hand, along its direction, drawn as a beam. Today it is the
   view ray through a point of the canvas, shown by where it lands.
10. **Commands in the context ring.** It shows facts.
11. **A setting for the fraction and the display in the window**: both are in settings.json; only D
    changes the display from inside.
12. **WebGL context loss.**

## What William does to see it, and what he decides

1. Start SkynetOS, open JARVIS, press **GLOBE** (or F11, or say "go inside").
2. Drag, wheel, click a dot, right-click it; then the same with the arrows, `+` `-`, Enter, C.
   Escape comes out.
3. Press **D** inside to try each display; **Ctrl+Shift+P** for the frame line.
4. In settings.json try `"hologram": { "workbench": { "fraction": 1 } }` against 2 and 3.

To decide: the **fraction** (2 is a look, not a cost); the **display** (`window` follows the
window; a number pins it); whether **inside should hold still** (it does: the idle spin stops) or
drift; whether the **eye belongs behind the centre** (more of the sphere wraps round the view) or
nearer the wall (bigger cells, flatter); and docs/13's open question on the two-hand start, which
now covers the Workbench too.

## Where it is

| | |
|---|---|
| Camera, rig, ray, arcball, quaternions | `packages/shared/workbench-camera.ts` |
| Simulation, the one clock | `packages/shared/workbench-sim.ts` |
| Scene actions, keyboard, mouse, pick, selection | `packages/shared/workbench-control.ts` |
| Hands to actions, the seam's type | `packages/shared/workbench-hands.ts` |
| Display, fraction, restore | `packages/shared/workbench-layout.ts` |
| The budget table | `packages/shared/workbench-budget.ts` |
| The controller, the marks, the page side, the readout | `src/renderer/hologram/workbench.ts`, `workbench-marks.ts`, `useWorkbench.ts`, `WorkbenchHud.tsx` |
| The second program, the camera in the CPU's projections | `src/renderer/hologram/globe.ts`, `scene.ts` |
| The loop, the fraction, the pass times | `src/renderer/hologram/renderer.ts`, `post.ts` (`Upscale`) |
| The layout | `src/main/services/hologram-window.ts`, `settings.ts` |
| The probe | `tools/workbench-probe.mjs`, `tools/workbench-probe-page.mjs` |
| Tests | `test/workbench-camera`, `-sim`, `-control`, `-hands`, `-render` `.test.ts` |
