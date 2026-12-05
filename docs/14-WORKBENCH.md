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

**Wave 3, joined 2026-11-30.** Eight more features were built apart and are now one scene in this
window: the lens and age in the fill; bring, the thread and stations; the latch; the options ring
with eight fixed directions; session orbs with hallmarks and the waiting mark; "since you left"; and
a hand that can be trusted (the frame, the snap, a reach fitted to an elbow at the lap, the wrist).
What that changed in the sections below is marked *(wave 3)*; the whole of it, with its order, its
keys, its seam and its measurements, is § Wave 3, joined. **None of it has been seen moving either.**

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
- Everything the seven scene actions do changes the **view**. *(wave 3)* The options ring now has
  commands, and a sentence can ask for one: a closed list of **deeds**
  (`packages/shared/workbench-deeds.ts`). Seven of them only change this window's view and are
  carried out here. Six reach outside it (a terminal's tab, the editor, Explorer, the board's node,
  starting a service, his own words to an agent): those go to main as `hologram:deed`, which
  performs them or refuses in words. **No deed stops, kills, deletes, discards, approves or answers
  anything**, and none is on the list to be asked for.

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
| **context** | right button | C, Menu | a fist, held | — |

*(wave 3)* **What the ring, a key or a sentence can ask for.** Every row ends in one deed. "Ring"
is the sector of the options ring, which is taken the same three ways whatever it is (below).

| Deed | Ring | Key | Voice or a typed line |
|---|---|---|---|
| **lens** (view) | S, `5` | I | "lens on", "lens off" |
| **bring** (view) | SW, `6` | — | "bring `<name>`", "bring this", "go to `<name>`" |
| **back** (view) | — | B, Backspace | "back", "go back" |
| **station**: go (view) | — | 1 to 8 | "station three" |
| **station**: save (view) | — | Shift + 1 to 8 | "save station three" |
| **thread** (view) | — | T | "thread on", "thread off" |
| **since** (view) | — | R (again), Shift + R (put away) | "what changed", "since I left", "hide the changes" |
| **filter-session** (view) | SE, `4` | — | "show only `<agent>`", "show everyone" |
| **open-node** (reach) | N, `1` | — | "show it on the board" |
| **go-to-terminal** (reach) | NE, `2` | W then Enter, for one that is waiting | "go to its terminal", "go to `<agent>`'s terminal" |
| **open-in-editor** (reach) | E, `3` | — | "open it in the editor" |
| **reveal** (reach) | W, `7` | — | "reveal it", "show it in Explorer" |
| **start-service** (reach) | NW, `8` | — | "start it", "start `<service>`" |
| **brief** (speak) | never | never | "tell `<agent>` `<his words>` send". A VOICE only: the window binds a typed one too, and main refuses it (`by: 'key'` has no way in until there is a typed path main can vouch for). A typed line that does not end in "send" is the console's tell, as it is outside the globe (docs/12 § JARVIS) |

**Choosing from the ring**, three ways (`packages/shared/workbench-ring.ts`). A direction never
changes its meaning; one that does not apply is drawn dotted in its place and is refused in words.

- **Keys:** C or Menu opens it; the arrows aim (two make a diagonal) and Enter takes; or 1 to 8,
  clockwise from the top, take at once (the numpad: by where the key sits); C closes.
- **Mouse:** the right button down opens it, moving aims, letting go takes; back in the middle
  takes nothing. A plain right click leaves it open: then point at a sector and click.
- **Hand:** the held fist opens it. With the fist still closed, move it toward a direction; OPEN
  the hand to take it. Opened in the middle, or gone slack, or lost: nothing is taken.

**The keys, all of them, and who reads each** (no key answers twice: `test/workbench-wave3-meet.test.ts`):

| Keys | Read by | Does |
|---|---|---|
| F11 · arrows · `+` `-` · Enter · C, Menu · Esc | `workbenchKey` | the seven scene actions |
| D · S · H | the page (`useWorkbench.ts`) | next display · sound · the whole help |
| I · T · B, Backspace · 1 to 8 (Shift saves) · R (Shift puts away) · W | `benchKey` (`workbench-meet.ts`) | lens · thread · back · station · since you left · next waiting agent |
| arrows · Enter · 1 to 8 · numpad · C | the open ring, asked FIRST | aim, take, close |

- **Nothing is mouse-only.** With no pointer over the globe the ray is the middle of the view; the
  arrows aim it, Enter selects, C opens the ring. A key that turns the globe puts the ray back there.
- **A press that stays inside 5 px is a click**, and turns nothing.
- **S** cycles the sound (off, subtle, full) and **H** shows the help lines; both are on the HUD too.
- **Escape is the window's STOP first, always**, and then the way out. F11 does not stop anything.
  *(wave 3)* With the options ring open, what follows the stop is the ring closing, and he stays inside.
- **A sentence**: `{ op: 'workbench', on }` is one more control of the window (`hologram:control`),
  performed exactly as the button. THE MATRIX keeps its own words ("enter the matrix").
  *(wave 3)* While he is inside, a sentence FOR the Workbench rides the same control with `said`
  (what was asked, and by a voice or a typed line: `packages/shared/workbench-sentences.ts`), and
  is bound in this window, where the three things it needs are: what "this" is, the map's real
  places, and main's report of the sessions. It comes to one deed, an answer in words, a refusal in
  words, or an honest question ("Two places are called docs: ..."). A name the map does not hold is
  a miss, never a guess. The answer is SHOWN in the caption; it is not spoken yet (§ Still open).
- *(review 4, 2026-11-30)* **What is a brief, and whose.** "Tell `<agent>` `<his words>` send" is a
  brief unless its final "send" is negated ("do not send", "don't send", "never send") or the
  sentence takes itself back on the way ("no wait", "never mind", "cancel that", "scratch that",
  "actually no", "forget that"). Such a sentence is an ask of its own, `nothing` (`not-send` or
  `taken-back`): it is the Workbench's own while he is inside, so it does not fall through to the
  console's tell, which has no send word and would send it; it binds to no deed; and it is answered
  with a refusal that quotes what was heard
  (`That ended on "do not send", so nothing was sent to <agent>. When you mean it, say it again and end on "send".`).
  **A name is never settled silently between two agents.** Each agent his words fit is scored (its
  whole label 2, plus 1 if "agent" or "session" follows the name). A unique best wins, and the
  window SAYS whom it did not choose ("Telling SKYNET OS, not CC-SKYNET."). A tie between different
  names is refused, and both are named. "The X agent" and "the X session" mark where a name ends.
  False refusals to expect: a brief whose own words hold "never mind", "actually no", "cancel that"
  or "forget that", or that ends "... does not send". "... without sending" and "... don't send it"
  never ended on "send", so they were never briefs
  (`packages/shared/workbench-sentences.ts`, `test/review4-words.test.ts`).
- *(wave 3)* **"This" is latched at the wake word** (`workbench-latch.ts`). Whatever the ray is on
  when "Jarvis" is heard (or the microphone is opened by any other door) is "this" until the
  sentence has been dealt with: his hand can drop, the ray can wander. With nothing under the ray,
  "this" is what is selected. It wears four brackets on the wall while it is held.
- **Hands.** Since 2026-11-30 the vocabulary is docs/13's second one and the mapping is the presence
  layer's (`workbench-hands.ts`, tested on synthetic streams and on his recordings: five minutes of
  desk life produce no action). A hand must be OFFERED, open and palm to the screen, before it has a
  ray. Hands reach the window as `workbench:hands` while the globe is inside, fullscreen or not.
  **Not yet seen on his hand:** the two-finger point and the two-finger tap.
- *(wave 3)* **The hand is mapped for an elbow at his lap or hip** (`workbench-reach.ts`
  `reachHands(DEFAULT_REACH)`, handed to the controller by `renderer.ts`): a patch 16.6 cm to either
  side, 7.4 cm up and 11.5 cm down of where the hand is first offered, is the whole view. The earlier
  mapping is still what a bare `WorkbenchController` uses, and what the earlier tests pin. What a
  real seated hand does under it was measured, and the patch made larger for it: § Wave 3, joined →
  A real hand under the reach.
- *(wave 3)* **Snap is a hand's only** (`workbench-detent.ts`). A hand's ray keeps the pin it has
  taken until it is clearly on another, its reticle sits ON that pin, and a dotted tether runs back
  to where the ray truly lands. **The mouse is exactly as it was before the wave:** the snap answers
  as the bare pick for it, and its reticle leans three quarters of the way to the pin under it, on a
  spring of its own (`M.MPULL`). The frame at the edge of the view says whether his hand is seen,
  offered, his, and near the edge of its reach; a grid line passing the middle of the view while he
  turns the globe is a detent, and a tick on the wrist when a watch is streaming (`hologram:tick`).

## The ray, what is selected, and the ring

- The ray goes through the pointer (or the middle of the view) from the eye. Where it meets the
  sphere: a small **reticle**, the outline of the **15° cell** it is in, and a ring round the
  nearest **pin** within 4° of arc. They are light ON the surface, in the body's frame
  (`workbench-marks.ts`), drawn by the globe's own shader with the pins, so they turn, flip,
  displace and dither as the grid does. No new colour: inside, the canvas holds exactly the
  palette's seven (census of the captured stills).
- **Select** chooses the pin under the ray (a double ring), or on empty map clears. **Context**
  opens the ring on what the ray is on, else on what is selected. In the readout: the facts main
  already sent for it (path, kind, coordinate, when it was last touched). In stream mode no full
  path is printed (the name is), and the scene arrives redacted.
- *(wave 3)* **The ring is eight sectors that never move**, drawn where the ray was when it opened
  (`ring-layer.ts`), not eight arcs round the pin: NODE, TERMINAL, EDITOR, ONLY, LENS, BRING,
  REVEAL, START, clockwise from the top. The lower three only change the view (a tired arm sinks);
  the one that starts a process is up and across. It is about what is SELECTED, a file or an agent.
- *(wave 3)* **What the ray is on is still found once, by the controller, for every layer**, and is
  whatever is drawn in front: the open ring while the ray is on it (what it is "on" there is the
  thing the ring is about, so nothing behind its plate answers); then an agent's orb or its mark at
  the edge; then a card; then the wall. An orb is chosen by its session and lights nothing on the wall.
- *(wave 3)* **The lens does not change what is chosen.** With the lens on, "what the ray is on" is
  the same one pin, which is the file the lens's plate of facts is about. The other rows it names
  are neighbours, and none is "this" until the ray is on it. So the ring, the latch and a tap mean
  the same file with the lens on as with it off.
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

**2026-12-05: no longer the whole picture, by design.** William asked for four things that are seen
at rest, outside the orb (§ Islands and inks), so the run above no longer holds for every pixel:

1. the satellites' trails are in **inks** (dark purples, blues and pinks) on the blue palette;
2. with more than four satellites, each trail is **shorter** (`satelliteTrail`);
3. a planet's (a drive's) trail is its **whole track**, 360 degrees less the gap round it;
4. the map's land is drawn **outside** too (second cut, the same day): every mapped file's cell, as
   **islands** with coasts and **bridges**, on the surface under the pins. Before the first map
   arrives it is the land of this session's pinned files alone.

Everything else is unchanged in the same sense as before: the grid, the pins, the wisps, the HUD,
the glass, and every pixel whose light is grey go through the same expressions in the same order
(post.ts's ink branch is taken only where green and blue fall short of red, which no grey writer
does; the icons' sprite now writes its red into green and blue too, which post.ts never read). The
identity run has **not** been made again: Electron was not launched for this work. It is expected
to differ exactly at trail, track and land pixels, and to be 0 bytes with no orbit items, no map
and no session files (an empty world builds no land: `test/workbench-land.test.ts`) and the moons'
tracks masked. **Re-baselining**, the next probe run: (1) the identity run with the probe's scene
emptied of orbit items and no `workbench:world` sent, against `91ec8d4`, must still be 0 bytes,
which proves nothing else moved; (2) the full run, against the commit that lands this, recorded as
the new baseline frames, which every later identity run compares to instead of `91ec8d4`.

## The seam: what main must push for live hands

*As phase 1 specified it, kept for the type and the reasons. It is built: main pushes
`workbench:hands`, and since wave 3 three more events and two more channels cross the seam. The
whole of it as it now stands is § Wave 3, joined → The seam.* What the window needs is exactly this:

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
edges whose sides differ: coast, country, province. (Since 2026-12-05 the ground and borders drawn
are ONE LAND's, § Islands and inks: the map's land cut into islands, two countries that touch kept
apart by a strait, so the country stroke is a strait of water; the same land outside the orb.) Each file is a tile from one atlas, drawn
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

**ARM opens the Workbench, and his own way out goes on on the desktop (William, 2026-12-05).**
"Yes to pause cursor control in workbench, agreed to open Jarvis inside the workbench ... I think
ARM should open the workbench, and if the user leaves the workbench gesture control continues for
the out of workbench experience as the cursor control / desktop control etc". It replaces "stays
paused on leaving" above for one way out only. ARM, every check passed, asks this window to go
inside (`hologram:control` `{ op: 'workbench', on: true }`, as "go inside" does); the desktop stays
let go of and paused while the hands are here. When the globe is back out and main has the window
back (`putBack`), the page says whose act it was: OUT clicked, Esc or F11 with a trusted event is
his press, and main arms the desktop through the same checks as ARM, or stays paused and says which
check refused; words ("step out"), a scripted click, the palette and main's own "the display went"
are a sentence, and open the show-hand wait. The window hidden, closed or minimised, the emergency
stop, a display change, PAUSE: paused on leaving, as before, with the reason shown. The route
change alone never arms (`test/workbench-feed.test.ts`, which still holds that; docs/13 § Safety,
"ARM opens the Workbench", has the rest).

**Together (consolidated the same day).** The controller resolves the ray once, card first and then
wall; selecting a file on the wall flies its card up; a file with a card gets no wall plate; plates
dodge cards. Main sends the atlas as `workbench:world` to this window alone (on entering, when a slot
changes hands, after a disk refresh that changed an answer); a map that will not parse is refused
whole, in words. Sound is wired (`hologram.workbench.sound`, saved; S and a HUD button). The second
hand is drawn. Everything on at 1920x1080, machine quiet: **1.2 / 1.4 / 2.1 ms** p50 / p95 / max of
8.67 (before the consolidation 1.7 / 5.7 / 17.0: the slow frames were garbage collection, 209 KB a
frame, and the map rebuilding on every touch). *Still open then, and what became of each:* about
10 KB a frame was allocated (§ Wave 3, joined: measured again); a globe inside in the ordinary
window got hands but no map; `hologram:setWorkbench` was accepted from the board window as well as
this one; a tap inside the globe had no tick on the wrist (it has one now: `hologram:tick`).

**What is on the map, and what is not (restated by review 4, 2026-11-30 and 2026-12-01).** The map
holds three kinds of thing and says which: agents' touches (a write or an edit is stamped
`agentAt`), changes seen on disk with no agent active (`youAt`), and the board's nodes (`nodes`).
All three are held to one rule (docs/07 § The Workbench, "A place is a path the disk confirms"): a
path is on the map only as a PLACE, which is under a trusted root, is not a secret, and is confirmed
by the disk where it really is. One file is one place: a short name or a junction is the file it
leads to.

**So not every bound path is on the map.** A board node's path is placed only as such a place. A
node bound to a program in `Program Files`, to a folder on a drive that is no trusted root, or to a
secret is on the board and not on the wall. A node under a trusted root whose target is missing IS
placed, and drawn broken. What is left off is said, as a count, on the map's own line of the
readout (`nodesLeftOutLine`, `src/renderer/hologram/workbench-words.ts`), for example:

`MAP · 748 FILES · 12 COUNTRIES · 13 BOARD NODES ARE OUTSIDE YOUR TRUSTED FOLDERS OR ARE SECRETS — NOT ON THE MAP`

and for one, `1 BOARD NODE IS OUTSIDE YOUR TRUSTED FOLDERS OR IS A SECRET — NOT ON THE MAP`. The
count is all the window is told: no node's name and no path. Measured by spelling alone, against the
profile and `C:/dev`, 13 of 63 node paths on the repository's own boards fall outside. *Not seen:*
whether the readout shows the long line whole.

A secret is never on the map, whatever put it there: at every load the map lets go of any slot a
secret holds, and this program's own data folder is a secret, whole. And what an older run placed
under a second name of a file is rewritten to its real place, or let go, once (docs/07 has both
passes; the second has not yet run over his real map, and runs at the next start).

## Wave 3, joined (2026-11-30)

Eight features were built apart, each as modules with tests and a probe of its own, and mounted
nowhere. They are now one scene in the JARVIS window. **Seen only in stills from a window that was
never shown** (`private/workbench-stills/wave3/`, 22 of them, each holding only the palette's seven
colours). **Not run in the live app, not seen moving, and not tried with a hand, a voice or a
watch.** What is decided where they meet is `packages/shared/workbench-meet.ts`, held by
`test/workbench-wave3-meet.test.ts`.

### What is mounted

| | Where it is drawn | What feeds it |
|---|---|---|
| **The lens** (`lens-layer.ts`, inside the world layer) | a ring on the wall under the tiles; rows of names and a plate of facts on the canvas | the map; the ray. Key I, the ring's S, "lens on" |
| **Age in the fill, the touch signs** | inside each tile | `WorldEntry.lastUsed`, `agentAt`, `youAt`, `nodes` |
| **Getting around** (`nav-layer.ts`) | the thread, the station diamonds, the latch's brackets, a bring's way to go: on the wall | the controller's `navState`, `turn`, `latch` |
| **Agents** (`agents-layer.ts`) | an orb with its hallmark over the file its agent last touched; a waiting plate; marks at the edge for waits out of view; a rank for agents with no place | `workbench:agents` |
| **Since you left** (`since-layer.ts`) | a square round each changed file; the words at the head of the view | `workbench:since` |
| **The options ring** (`ring-layer.ts`) | eight sectors where the ray was when it opened | the controller's `ring` |
| **A hand** (`presence-layer.ts`) | the frame at the edge of the view; the snap's tether; detent marks | `workbench:hands`; the watch's status |

### The order, bottom to top

`renderer.ts` draws in exactly this order (`DRAW_ORDER`; a test holds the two to each other).
Three of the layers each asked for the same place, "after the cards, before the pointer".

Into the light (the intensity target; the post pass dithers the sum onto the palette):

1. the grid, the wisps
2. the world's ground and borders, **and the lens's ring** (under the tiles: it never covers a pin)
3. marks 0: the cell under the ray
4. the old pins (gone as the world arrives)
5. the world's tiles (age in their fill, touch signs in their corners)
6. marks 1: the selection's rings, a tap's ripple
7. **the navigation layer**: on the wall, so before the cards, which are in front of the wall
8. the orbit: trajectories, tendrils, cards
9. **the agents**: over the cards. A wait is never under a card
10. **since you left**: over the orbs. It leads the entry and is gone at his first act
11. **the options ring**: over all of that. He is choosing from it; its plate puts out what is behind it
12. marks 2: the pointer, the hands, **the hand's frame**: over everything, the ring included
13. the old HUD (only on the way in)

Onto the canvas, after the post pass, at its own resolution:

14. the old icons and the centre panel
15. **the lens's rows and plate**, and the name plates

**Who yields.** The plates of step 15 are drawn last and over everything, so it is they that keep
clear. Every frame the ring, each waiting plate and edge mark, and the words of "since you left"
hand the rectangle they cover to the world layer (`reserve`). The name plates and the lens then
treat each as they treat a card that is open: they take another side, or are not drawn (the readout
still has the name). An idle card under any of them is drawn as a ghost. In one line: the pointer
yields to nothing; then the ring; the since words; a waiting plate; a card that is open or being
worked on; a name plate or the lens; an idle card.

**How each known collision was settled.**

- *The chosen file's name plate lay over the ring's south-east.* The ring reserves its rectangle; the plate takes another side or is held.
- *The agents' and since plates did not yield, and nothing yielded to them.* They reserve theirs: names and the lens keep off, idle cards ghost. A waiting plate is drawn over a card that holds; the wait wins.
- *Orbs at neighbouring slots overlapped* (an orb is 26 tile pixels across; two slots can be 13 apart). Each place's orbs, in the report's order (waiting first), step UP by whole rows on a longer trunk until clear of those already placed, up to four rows. Each is still planted on its own file. Reckoned on the picture each frame, so it steps rather than slides when the globe turns.
- *The lens replaced the ray's plate: what is "selected"?* Nothing changed: see § The ray. The lens has no region where the ray is on a card, an orb or the ring.
- *Layers ride the orb's swell and a pick ignores it.* Every pick (the wall's, the lens's, the orbs') is made on the still sphere; everything that marks a pick (the reticle, the lens's ring, an orb's brackets, the thread) is drawn through the swell with the wall. So a mark stays on the thing it marks while JARVIS speaks, and the mouse's own arrow and the reticle part by the swell, as they did before the wave. The hand's frame is the one thing fixed to the view; it is told what the surface is stretched by and undoes it.
- *Draw order across seven layers.* Above.

### The entry: "since you left" leads

- Main sends `workbench:since` each time the globe goes inside. The entry plays the moment the eye
  is inside; if the report comes later, it plays when it comes, provided he has done nothing yet.
- **Anything he does skips it at once**: a tap, a turn, the size, the ring, a key, a sentence,
  Escape. The words go in that call; the marks stay until he has looked at each file (chosen it, or
  held the lens on it for 0.6 s). **Looking round with the ray does not skip it:** a hand that is
  merely offered must not cost him the answer.
- With nothing changed it says so in one line for 2.5 s. With no report it plays nothing.
- R plays it again; Shift + R puts it away (it is then not drawn until asked for).
- **Main sends the report again** on every request that says he is inside (going in, `inside`, the
  D key). A re-send never replays the entry over him: the entry is owed once a visit; the same
  absence sent again leaves a playing entry playing where it was, and one that is over, over.
- A file changed three ways is told apart by shape: a solid square, an agent wrote it; dotted,
  changed on disk with no agent active; dotted with a chevron on its upper left corner, **changed on
  disk while an agent was active, whose hand is not known** (`SinceWho` `'command'`, worded as
  exactly that and no more).
- **What each word claims was restated on 2026-11-30** (docs/07 § The Workbench, "Who changed a file
  is claimed only as far as it was seen"). `you` is said only when no agent session ANYWHERE showed
  any activity from ten minutes before the change to one minute after, everything could be seen, and
  it is known this program did not write it; `command` whenever some session was active in that
  stretch, wherever it worked. Where neither can be said the file is left OFF the list and counted
  in the note, which then begins PARTIAL. **The words the window draws say exactly that**
  (`SINCE_LEGEND_WORDS`, packages/shared/workbench-since-view.ts): "CHANGED ON DISK, NO AGENT
  ACTIVE" and "CHANGED ON DISK WHILE AN AGENT WAS ACTIVE, HAND NOT KNOWN". The lens's plate is 38
  characters wide and says "CHANGED, NO AGENT ACTIVE, 30 MIN AGO".
- *(review 4, 2026-11-30)* **When a change happened is the later of two times.** A change is dated
  by the LATER of the file's modified time and its change time (`changedAt`,
  `packages/shared/workbench-since-build.ts`; the live map's `changedOf`). The modified time is
  whatever its last writer says it is: one command that edited a file and set its time three hours
  back was listed as `you`. The change time is the file system's own. Proven on this disk in
  `test/review4-claims.test.ts`: a write moves both; `utimes` sets the modified time and moves the
  change time to now; a rename and an attribute change move the change time only; a read moves
  neither. So a rename, an attribute change or a OneDrive state change now counts as a change, which
  errs toward `command`.
- *(review 4)* **"Everything could be seen" takes in older transcripts**, back to the machine's last
  start (from the OS uptime: a fact, not a guess, since a background command cannot outlive a
  restart). A watcher an agent started hours before he left is in a transcript last written before
  the window. While any of those is unread nothing is `you`: the note says N OLDER TRANSCRIPTS NOT
  READ, and the reason given is OLDER TRANSCRIPTS UNREAD. On a machine with a long history the first
  reports of a run may therefore be partial; what was read is not read again. A session counts as
  ENDED only when main itself saw its process end, never on a `SessionEnd` hook (a forged one made
  later changes read "no agent active"); so on the live map a session started outside SkynetOS that
  sent a command to the background stands in the way of `youAt` until SkynetOS restarts.
- **The stated limit.** NOT COVERED, and not fixable from outside: a process an agent started and
  left running without telling Claude Code it was a background task (`start /b`, `Start-Process`,
  `nohup`, a scheduled task) writes after its session's last line, and its transcript shows only an
  ordinary command that answered. More than ten minutes after that line, with nobody else at work,
  its change reads CHANGED ON DISK, NO AGENT ACTIVE. The words claim that and no more. A program
  that sets a file's change time itself can likewise backdate both of its times; no shell command
  does.
- **Measured** on this machine's real last 24 hours, by a read-only script that printed counts only:
  256 files listed; 242 `agent`; 123 `command` (14 of them named by no write at all); 0 `you`; 289
  scratch files and 7 agent files not on the disk now left out, 0 unattributed; 170 transcripts
  found, 52 in the window, all read to their end; 373 MB read in 740 ms; 856 paths asked of the disk
  and 856 answered. 48 background commands in 18 transcripts had no end on record since the last
  start, so a quiet change that day would have read PARTIAL: A BACKGROUND COMMAND, not `you`.

### A wait is shown and never answered

A waiting agent's orb wears brackets and a plate: who, what for (PERMISSION and the tool's name, A
QUESTION, YOUR TURN), for how long. Out of view, the same words stand at the edge with an arrow
along the shortest turn. **The one thing a waiting mark leads to is the deed `go-to-terminal`**, and
only when he asks: W chooses the next waiting agent and brings its place to face him; Enter (with
the ray on nothing), a second tap on it, or the ring's TERMINAL then asks main to bring its tab
forward. An agent with no tab in the console leads nowhere, and the words say where it is answered.
Nothing in this window approves, denies, answers or types into an agent: there is no such deed.

The hallmark is the NUMBER main sends (`AgentOrb.hallmark`). The window draws sign N and maps
nothing to a number (a second mapping, `hallmarkFor`, was removed).

*(review 4, 2026-11-30)* **Which session an orb stands for is main's own knowledge.** A hook's
`session_id` is a claim, and main's own ids always win: the row id, and the conversation main
launched the session on. A claim two running sessions both make stands for neither; a hook that
names another RUNNING session's conversation is dropped whole; a new id that is nobody else's is
taken, which is how an orb follows its session through a /clear, a /resume or a compaction. Two
running sessions are always two orbs. And where an orb SITS is a place the disk confirms: the folder
a hook or a transcript names is shown only then, and never when it is a credential store.
**Known:** a hook may still name a conversation that is no running launch's. A session started
outside SkynetOS then has no orb of its own, and the launched session's orb takes its transcript
and its touches; it cannot be briefed or typed into. And if he /resumes, inside one terminal, a
conversation another running agent is on, that terminal's Workbench hooks are dropped and its orb
stops updating until it moves on (docs/07 § The Workbench; `test/review4-identity.test.ts`).

### The seam

Main to this window alone (events; nothing can ask for them):

| Event | Carries | When |
|---|---|---|
| `workbench:hands` | one `WorkbenchHandSample` per camera frame | while the globe is inside |
| `workbench:world` | the whole map (`WorldSnapshot`), and `nodesLeftOut`: how many board nodes are NOT on it (a count from 0 to 4096; no id, no path) | on entering; when a slot changes hands; after a disk refresh that changed an answer; when the count of nodes left off changes |
| `workbench:since` | `SinceReport` | each time the globe goes inside |
| `workbench:agents` | `AgentsReport` | on entering, then on change, at most four a second |

Each report is READ in the page (`readWorldSnapshot`, `readSinceReport`, `readAgentsReport`) and
taken whole or **refused whole, in words**: the caption says why, a line of the readout keeps saying
it, and the wall goes on showing the last good one. The map has one way into the renderer
(`world.setSnapshot`), which tells every other layer that places things on it (`world.onMap`).

This window to main (channels; `WORKBENCH_METHODS`, the JARVIS window's alone):

| Channel | Carries | Answers |
|---|---|---|
| `hologram:setWorkbench` | the layout, the display, the sound, `inside`, and `stations` (the eight to keep) | `HologramStatus`; its `workbench.stations` are the stations main keeps, `stationsNote` why it could not read or save them |
| `hologram:deed` | `(deed, by)`: a reach or a speak deed and who asked (`hand`, `mouse`, `key`, `voice`) | `DeedResult`: done, or a refusal in words, which is shown |
| `hologram:tick` | one of six words for the wrist | whether a haptic was sent |

`useWorkbench.ts` invokes those three and no other channel. "Only this agent's files" sets the
session picker the window already had (HologramApp hands its own setter in).

**Stations are kept by main** (`src/main/services/workbench-stations.ts`, userData). Saving one
sends the eight with `hologram:setWorkbench({ stations })`; every answer to that channel carries
them back, and the page checks them (`readStations`) before the controller has them: whole, or
refused in words; one station that cannot be read is left empty and named. `stationsNote` is shown
in main's words. A main that answers with neither does not keep them, and saving says so.

**The deed door** (`src/main/services/workbench-door.ts`) decides four things before a deed reaches
the service that carries it out, because none of them can be decided from what a window says. Each
refusal is words the window shows.

1. **The globe is inside.** With the globe outside every deed is refused (the page says `inside`
   when no display was filled, so main knows): `THE GLOBE IS NOT INSIDE — A DEED IS ASKED FROM
   INSIDE THE WORKBENCH. NOTHING DONE`.
2. **A brief is what main itself reads out of what it heard.** The window says who asked, to whom
   and what; none of that is evidence. Main keeps its own record of the sentences the voice
   pipeline HEARD (a typed line never gets there) and reads them itself with the shared grammar. A
   brief goes through only when, for a sentence heard in the last 15 seconds, all of these hold:
   - the sentence IS a brief, by the grammar's own reading ("tell `<agent>` `<his words>` send";
     one whose "send" was negated, or that took itself back, is not);
   - it NAMES its agent, and main finds exactly one session of that name among the sessions it
     started itself that are running now, by the board's names. Never in the agents report: that is
     fed by hooks, and until review 4 one forged hook on ALPHA's address naming BRAVO's
     conversation had "tell Bravo ... send" typed into ALPHA with an honest window;
   - the id the window sent agrees with that row. It is a cross-check that can only refuse;
   - the brief's text EQUALS the text main read after the name, exactly;
   - and those words are not nothing but an answer to a prompt ("yes", "allow").

   What is then performed is MAIN'S reading (its session row, its text), not the object the window
   sent, and that sentence is SPENT, whether or not the brief then goes in. Every way it fails has
   its own words: the words are not the ones heard after the name; "tell it" names nobody; two
   sessions have that name; the words are only an answer to a prompt; no brief was heard in the
   last 15 seconds. And, with the target (review 4):

   | When | Main says |
   |---|---|
   | The window pointed at another agent than the one he named | `I HEARD THAT FOR ANOTHER AGENT — A BRIEF GOES TO THE AGENT YOU NAMED, AND TO NO OTHER. NOTHING SENT` |
   | It pointed at a session main is not running | `THIS WINDOW POINTED AT A SESSION I AM NOT RUNNING — A BRIEF GOES TO THE AGENT YOU NAMED ONLY WHEN THE WINDOW AND I MEAN THE SAME ONE. SAY IT AGAIN. NOTHING SENT` |
   | It pointed at an id more than one running session answers to | `MORE THAN ONE RUNNING SESSION ANSWERS TO THE ONE THIS WINDOW POINTED AT — I DO NOT CHOOSE BETWEEN THEM. TYPE IT IN THE AGENT'S OWN TERMINAL. NOTHING SENT` |
   | The running sessions could not be read | `I COULD NOT READ WHICH SESSIONS ARE RUNNING JUST NOW, SO I CANNOT TELL WHO THAT IS FOR. SAY IT AGAIN. NOTHING SENT` |
   | He named an agent no running session has (one whose session has ended, too) | `I HEARD A BRIEF FOR A NAME NO SESSION HAS NOW. NOTHING SENT` |

3. **A typed brief has no way in yet.** `by: 'key'` is refused in words until there is a typed path
   main can vouch for, as it vouches for a heard sentence. A hand or a click never sends one.
4. **What was said to the Workbench is main's to hand over.** A sentence for the Workbench rides
   `hologram:control` to this window as `said`. No window's `said` is passed on: a control that
   carries one is refused, or, from the board window for the sentence main handed out for the turn
   now running, once, it is REPLACED by main's own reading of that sentence, with who asked taken
   from where main got it (its voice pipeline, or `voice:typed`).

Then the deed itself is checked (`src/main/services/workbench-deeds.ts`): is it one, may this asker
ask it, is the path real and trusted and no secret, is the session at rest. A brief's words go in
by the one function that types into a session, as a line from outside: pasted, only into a session
at rest by its own screen, with a prompt box seen empty (docs/07 § The console).

**Stream mode** (docs/07 § Streaming safety). At the door: a waiting plate keeps who and how long and
drops the tool's name; main's free-text notes are dropped (a report that was partial is still said
to be). No full path is printed or said: the readout's facts show the name. File and session names
stay, as they always have in stream mode.

### Measured, everything on

`npx electron tools/workbench-probe.mjs combined --wave3`, 2026-11-30, the same GPU as above, a
window never shown, fraction 1/2. The scene: 4,096 tiles, 8 or 9 cards with their trails, 12 orbs (4
waiting: 2 plates, 2 marks at the edge), 60 changed places marked, the lens on (8 to 12 files
inside), a thread three back, three stations, a recorded hand. 600 frames a row; four runs, in two
sittings of the probe.

| Display | Whole frame, GPU waited for after every pass: p50 / p95 / max, each of four runs | GPU waited for once a frame | CPU submit |
|---|---|---|---|
| 1920 x 1080 | **1.4 / 1.6 / 2.3** · 1.3 / 1.6 / 2.6 · 1.5 / 2.4 / 3.0 · 1.4 / 2.4 / 2.7 ms | 1.0 / 1.2 / 1.7 | 0.6 / 0.7 / 1.0 |
| 720 x 1280 | **1.3 / 1.7 / 2.5** · 1.3 / 2.1 / 2.6 · 1.3 / 1.9 / 2.6 · 1.3 / 1.8 / 2.7 ms | 0.9 / 1.2 / 1.9 | 0.6 / 0.7 / 1.4 |

Of a limit of 8.67 ms: the worst p95 of any run is 2.4 ms and the worst frame 3.0 ms. Before the
wave the same scene without the wave's layers measured 1.2 / 1.4 / 2.1 at 1920 x 1080. So everything
the wave added costs about 0.2 ms at the median, and the spread between sittings (0.8 ms at p95) is
larger than that.

**The lens, with the ray moving.** Its builder could not tell its cost from the spread between two
runs. Measured here as a difference inside ONE scene: the ray swept on the same path, the lens
turned on and off in alternating batches, 16 batches each way of 300 frames.

| | CPU submit: mean, lens on against off | GPU waited for once a frame |
|---|---|---|
| 1920 x 1080 | **+0.019 ms** (0.395 against 0.376; standard error 0.007, t = 2.9). Again: +0.023 (t = 2.8) | +0.011 ms (standard error 0.015, t = 0.7: not told apart). Again: +0.015 (t = 0.9) |
| 720 x 1280 | **+0.017 ms** (0.374 against 0.356; standard error 0.005, t = 3.6). Again: +0.018 (t = 2.3) | +0.011 ms (standard error 0.014, t = 0.8: not told apart). Again: +0.002 (t = 0.1) |

So the lens costs about two hundredths of a millisecond a frame of CPU, which is measurable (four
measurements, each two to four standard errors clear), and nothing that can be told from the spread
once the GPU is waited for. p95 is the same with it on and off (0.5 ms CPU, 0.9 ms with the GPU).

**Bytes a frame** (600 frames a batch, median of five, 1920 x 1080, inside):

| | The frame loop alone | With a hand sample every frame |
|---|---|---|
| Before the wave (documented above) | about 10,000 | about 10,000 |
| The earlier scene on this build (the wave's layers mounted, nothing fed to them) | 11,043 | 11,560 |
| Everything on | 8,246 | 9,569 |

**Not zero, and not brought nearer to it.** The engine's rule is still broken by the older code,
and the join did not fix it. The sampling profiler (`combined --wave3 --heap-profile`), everything
on, names, in bytes a frame: `quatMul` 1,690, `quatRotate` 390, `mat3FromQuat` and `quatFromMat3`
340, and the two `update`s that call them 1,260 (the globe's and the moons' facing, `globe.ts`);
the renderer's own `draw` 1,690 (the option objects it hands each pass) and `mul3` 320 (with the
three `rotation*` matrices); `layoutCard` 1,070 (`workbench-cards.ts`); `fillWisps` 890 and its
noise 300 (`wisps.ts`); the orbit's `trail` 310; `globe.use` 175. Of the wave's own code the first
profile named the presence layer's `part` (about 500, though its own test holds it at none over
20,000 frames in Node) and the agents' sprites' uniforms (290); the uniforms now go up from one
array, the second profile names neither, and the exact measure did not move (8,220 before the change, 8,246 after): the wave's layers add nothing that can be measured, and the old 8 to 11 KB is all still there. The frame budget above is met with all of
it allocating; what it risks is a collection landing in a frame, which is what the max column shows.

### A real hand under the reach

The recorded hand read `unsure` in the probe when the wave was joined. Measured on the same frames
under both mappings (`test/workbench-wave3-reach.test.ts`: the tracked generic session always; his
own recordings where they are, never copied, and no figure of them written):

- **Whether a hand is followed is not the reach's to decide.** The same frames are followed under
  phase 1 and under the reach, to the frame, on every recording. What stops a hand being followed is
  its shape (not an open hand) and the angle of its palm to the lens (60 degrees to take the ray,
  80 to keep it): the clutch, which the reach does not touch and which keeps desk life from acting.
- **`unsure` is the hand's confidence against 0.63, and nothing else.** The recordings were made by
  a daemon that halved a hand's confidence whenever the lift into metres failed its checks, which
  on real hands was nearly every frame (0.98 became 0.49). Under both mappings alike. The daemon no
  longer lowers it; scored as it scores now, the same frames are never unsure and are followed
  exactly as before. *Open:* a failed lift is therefore no longer shown as `unsure` at all (the
  doubt is in each joint's confidence, which the window's sample does not carry).
- **What the reach decides is where the ray is.** Under phase 1 a hand held below the lens has its
  ray in the bottom half of the view and cannot reach the top. Under the reach as first written
  (28, 12 and 18 degrees) the whole view was in reach, but the ray was pressed against an edge
  about a tenth of the time it was followed, and wandered half as much again. **The default patch
  was made larger** (38, 18 and 22 degrees: 16.6 cm either side, 7.4 up, 11.5 down), keeping its
  shape (wider than tall, less up than down): on the same frames the ray is at an edge half to two
  thirds as often and wanders a quarter less. Five minutes of desk life still produce no action.
- **Not settled without a survey:** where his hand RESTS in the patch. It is learnt from the first
  offer of a sitting, which on recorded motion is often a hand still rising, so the resting ray
  sits high. A measured `home` would fix that; no number can.

### Still open

- **None of it has been seen moving**, by anyone. Every claim above about how it looks is from stills.
- **Nothing has been tried against the real main.** The window's side of `hologram:deed`,
  `hologram:tick`, `workbench:agents` and `workbench:since` is tested against fakes that keep the
  contract; whether a tab comes forward, an editor opens or a wrist ticks has not been run.
- **Nothing of review 4 has run in the live app** (2026-11-30 and 2026-12-01: the real-place rule,
  the board nodes left off the map and their count, whose session is whose, the brief's target and
  what counts as a brief, how a change is dated). It was tested against fakes and made-up disks,
  and the two-times rule on this disk. The second pass over the map has not run over his real map
  (748 entries), and whether the readout shows the count's long line whole has not been seen.
- **A sentence's answer is shown and not spoken.** The page invokes only the Workbench's three
  channels, and none speaks. What is needed: main says the line the window bound, or the window is
  allowed `speech:say` for it.
- **"Only this agent's files" does not thin the wall.** The map does not say whose each file is. It
  sets the session picker (the orbit and the feed follow), and says exactly that.
- **Whether a board node is a service is not known in this window**, so the ring's START is drawn
  as not read (dashed) for a file with a node, and main decides.
- **The reach is the default profile**, nobody's measured arm, and its rest place is a guess (above).
- **Bytes a frame**, above.
- A hand's snap, the frame's edge warning, the detents and every tick: built, tested on synthetic
  hands, never felt.

## The view's HUD: the matrix and JARVIS's voice, pinned to the view (built 2026-12-05; seen only in offline frames)

William, 2026-12-05: "the obsidian dot matrix for the current focuse agent / file / repo is
represented to the user in the foreground / in their hud / pov, and also the waveform reacting
jarvis voice mini globe also is pinnid to that pov / hud ... I can use my two-finger point to drag /
rotate the globe around me and interact with the objects / files on it, interact with jarvis voice,
or interact with the obsidian dot matrix hologram".

Outside, the JARVIS window shows the dot matrix in its corner (docs/11 § The matrix beside the
globe). Inside, the same matrix follows the camera in: it is drawn larger (30% of the stage's
shorter side, 140 to 380 CSS pixels) in the bottom-right corner, and **a small voice globe** sits to
its left, half its size, bottoms aligned. Both are pinned to the view: they do not move when the
globe turns. src/renderer/hologram/matrix-front.ts, mounted by renderer.ts in three lines; the
placement, what a point is on and a hand's routes are pure (packages/shared/workbench-hud.ts,
`test/workbench-hud.test.ts`).

**What is in focus inside.** The Workbench's own selection comes first: the selected agent orb's
session (its node in main), else the selected wall file, which must lie under a board node; then the
board's selection, then the console's main agent (docs/11 for the rule and its F switch). A new
selection on the globe is noticed within half a second and main is asked again at once.

**The voice globe** is JARVIS's voice as dots on a sphere: one latitude per level band, low at the
south pole, high at the north (packages/shared/voice-globe.ts). It is fed the orb's own levels each
frame (`ReactionFrame`: JARVIS's bands push a ring out, the microphone's draw it in, the latter only
while LISTENING; `energy` lifts the rim; the spin is the reaction's clock), so the small globe and the
big one never disagree. Listening adds an inner rim. Whole pixels, 2 x 2 dots when a band is loud,
the back of the sphere by ordered dither in a darker palette colour.

**A hand, when its ray is on the HUD** (`HudRouter`; no new gesture, the existing actions only):

| The action | On the matrix | On the voice globe | Anywhere else |
|---|---|---|---|
| point (the open hand's ray) | the nearest dot is hovered, its name in the caption; the globe is told the ray is off, so nothing of it lights at the same time | the rim lights | the globe's, as before |
| select (the pinch) | picks the dot; a second select on the same dot opens it (`open-in-editor`, by `hand`, checked in main as every deed) | refused in words (below) | the globe's |
| rotate grab, drag, release (the two-finger drag) | **turns the matrix**, not the globe, until it is let go, even if the hand drifts off the HUD; a lost hand ends the turn | the globe's (there is nothing on it to turn) | the globe's, even across the HUD |
| anything while the ring is open; context, expand, enter, leave, nudge | the globe's | the globe's | the globe's |

Mouse and keys are not routed: the two canvases take their own pointer and key events (they lie
above the GL canvas, not inside it, so the Workbench's own pointer handlers never see them). On the
matrix: a drag turns it, a click picks and a second click opens, arrows walk, Shift+arrows turn,
Enter picks then opens, Space holds it still, F switches the focus rule. On the voice globe: a click,
Enter or Space.

**The voice globe opens the microphone the way the window's MIC does, and only for a person's
press.** MIC ON is `voice:setEnabled(true)` (listening for "JARVIS"), behind the same armed gate as
the MIC button: while hands are armed it does nothing and says why (`ARMED_INERT`). A click, Enter or
Space does it, or says LISTENING if it is already on. **A hand's select never does**: a pinch is not
a press, and the MIC button itself will not switch the microphone on while hands are armed, so the
globe answers a hand in words ("A HAND DOES NOT SWITCH THE MICROPHONE ON — CLICK THIS GLOBE OR PRESS
MIC, THEN SAY \"JARVIS\""), or, with the microphone already on, tells him to say the wake word. The
microphone is switched off where it always was: MIC.

**Opening a note** is the Workbench's door: `open-in-editor` with the vault's or repo's path joined to
the note's, by whoever asked, so main's checks (trusted roots, credential names, the file on the disk)
decide. Outside the Workbench the door is shut, and the matrix says to go inside.

**Proof is unchanged.** The HUD is two 2D canvases and a caption in the page, beside the GL canvas;
nothing of it is drawn into the globe's picture, and with no bridge (the probe's pages have none),
or a bridge without `vault:matrix`, nothing is mounted at all. § Proof reads the same pixels as before.
Its frame is called after the overlay pass (`lap(4)`), so it is not in the passes the budget
measures; it draws only when something changed, at most thirty times a second.

**Measured offline** (vite-node, this repo: 392 notes, agents' reads replayed from this project's
own transcripts): a matrix frame 0.073 ms inside (75 picture pixels a side), 0.062 ms outside (68),
the voice globe 0.012 ms (37); `putImageData` of those pictures was not measured (no browser).
Every pixel of every frame was a palette colour or transparent.

**Clarity (2026-12-05).** The HUD's matrix follows the console cloud's rules (docs/12 § The vault's
cloud, Clarity):
- *Depth:* the dots dim toward the front and the back of the cloud as it turns, by a hand, the mouse
  or its own slow turn.
- *Outside the core:* unconnected and exterior dots are at half that and smaller.
- *Size:* the largest dot is now 7 pixels at 75 across.

The hovered, picked and focused dots are never dimmed. The HUD keeps the raster's per-node marks as
scratch (`flags`, `radii`), and keeps its scene, view and lens objects too, so a turning frame makes
no arrays of its own. The raster's few closures and its sort's view of `order` are made per draw, as
they were before. A lens draw measured, fastest of five rounds:

| Graph | Before | After |
|---|---|---|
| His vault (310 dots, 270 links) | 0.080 ms | 0.091 ms |
| This repo (392 dots) | 0.088 ms | 0.069 ms |

The repo's two figures are within the machine's noise.

**Each piece in its own area (2026-12-05, after the first live look).** William: "The ui is sort of
blocking the screen, can you find a way to resize it / make the elements sit in their own areas and
not block eachother?" His screenshot, inside, at DISPLAY 1 · 1/2: the readout ran nearly the whole
width over the bottom of the view and covered the matrix and the voice globe, and the gesture
indicator was a 60-pixel panel across the top. Now:
- **The HUD keeps a strip of the stage's right side**: the matrix, the voice globe and the words over
  the matrix, plus a margin (`hudReserve`, workbench-hud.ts). matrix-front.ts sets it on the stage as
  `--hud-reserve` whenever it places them (0 with nothing shown; removed when it is destroyed).
- **The readout** (WorkbenchHud.tsx) stays bottom left and is never wider than the stage less that
  strip, nor than 46% of the stage (or 36 characters, whichever is more). A long line wraps to two
  rows at most instead of running across the view.
- **The hints:** the one line of keys (it names H and Esc) is always there. The second line of keys and
  the hands' line come with H, beside the help's table, which has every key and every hand either way.
- **The gesture indicator, inside, is one row**: lamp, word, why and what to do (cut, the whole
  sentence is its tooltip and the screen reader's), the trace, L R CTRL. Same colours, same lamp,
  still on screen whenever the switch is on. Outside it is the panel it was.

**Still open.**
- Not seen in the window, with a hand, or with the microphone live: the frames above are offline.
- The world layer's labels are not kept clear of the HUD's corner: a label that falls there is under
  the matrix.
- A repo's dots start the same size until agents have read in it since counting began.

## Islands and inks (built 2026-12-05; seen only in offline frames)

William, 2026-12-05: the globe should draw borders round related file dots, as holographic islands
that look like circuit-board islands, with what is unmapped as water; dots only loosely related, or
related but too far apart, get a **bridge** instead; never a mega island or an odd oblong one. The
satellites' trails each a slightly different colour, **dark purples, blues and pinks**, and as long
as there are few of them (up to 270 degrees), shorter when there are many; the planets (other
drives) a full 360-degree track.

Then, having seen the first cut (islands round the pinned dots alone, which outside showed mostly
bridges): the islands he likes are the world map's land inside; he wants them **outside** the globe
in the normal JARVIS view too, rendered as islands and bridges, and inside the same land seen from
within. So there is **ONE LAND** (second cut, the same day), and the first cut's own islands are gone.

### One land: islands, bridges, ocean

`packages/shared/workbench-land.ts` decides it, pure, from the world map (§ The world: every file a
cell of the 4,096-slot lattice, every cell its file's country and province). Its header is the full
account; in short:

- **Land** is the claimed cells. A **landmass** is cells joined edge to edge within one country, so
  two countries that touch are two landmasses with a strait between. **Ocean** is every cell no
  file has, never drawn.
- **Caps** (split, never oversized): at most **40 cells**, no cell farther than **14 degrees** from
  the island's middle, widths across sixteen directions within **2.4 times** of each other. A
  landmass that breaks one is cut into whole pieces (farthest-point seeds, three rounds of moving
  each seed to its group's middle, every group kept connected; more pieces until every one fits).
- **Never overlapping**: an island's edge corners are pulled towards its own cells (30 percent, more
  where four cells share a circle), the same point for every cell of the island, so every drawn
  island lies inside its own cells. Where two islands' cells touch there is a strait of water.
- **The board**: each island's ground (tinted by its country, as inside), its **coast**, a
  **keep-out** line inside it (islands of four cells or more), its provinces' borders, and a
  **trace** between two of its files an import or a link joins.
- **Bridges**, at most one between two islands, rails and ties: `far` (an import or a link, weight
  0.55 or more, between files on different islands), `split` (pieces cut from one landmass), `loose`
  (one country on different landmasses, a shortest tree, no edge over 35 degrees; or a weak
  relation). Routed on the sphere every half degree, every sample **0.7 degrees** clear of every
  island it does not join (by the cells' reach), the great circle first, then a waypoint either side,
  at most 1.35 times the straight way; drawn from the coast it leaves to the coast it reaches. At
  most 48, four an island, none over 40 degrees; the rest are counted, not drawn.

**Outside and inside, the same buffers.** The world layer owns the land (`land-layer.ts`) and draws
it on the surface through the globe's own program, in the JARVIS view and in the Workbench alike
(`world.prepareLand()`, `world.drawLand(1)`, renderer.ts), so inside is that land seen from within.
Outside there are no tiles, labels or lens; the pins stay as the dots. The world layer's own ground
and border buffers are gone: one land, not two. Which land outside: main's whole map once it has
been sent (every mapped file), and until then this session's pinned files alone (single-cell islets,
which read as dots and a few bridges, not islands).

The relations: **imports** in code (0.8) and **links** and wiki links in notes (0.85), read by main
(`src/main/services/globe-relations.ts`, `hologram:relations`): 400 ms after the scene settles, at
most 48 files, the first 32 KB of each, code and notes only, only where `readPlace` allows (a
trusted root, not a secret, not `.git` or `node_modules`), a file read again only when its size or
time changed, and sent only when the result differs. Folders need no relation: on the map a folder
is already a country or a province. THE SEAM for the vault's links (`packages/shared/vault-graph.ts`,
not edited) is `relationsFromGraph` (`packages/shared/workbench-islands.ts`, now the relations alone).

**Cost**, measured offline on his real map (687 files, 24 countries; Node, this machine): 198
islands, the largest 36 cells, radius at most 13.8 degrees, aspect at most 2.37; 48 bridges (13
split, 34 loose, 1 far), 97 over the caps and 6 unroutable counted; built in about 8-10 ms warm, 20
ms cold, once per change of the map or the relations, never in the frame. **Frame**: two
`drawArrays` of static buffers through the globe's surface program, **12,387 vertices** of ground
(4,129 triangles) and **8,782** of lines (4,391 segments), nothing allocated (`LandLayer.draw`, held
by `test/workbench-land.test.ts`); outside this is all it adds. Before main's map: 432 and 1,214.

### Inks and lengths

- **Six inks**, three shades each, darkest first: violet `#1A0B33 #2E1260 #4B1F96`, ultramarine
  `#0E0F4A #1B1E85 #2F35C2`, pink `#33081F #5E1240 #9A2068`, plum `#2A0A2E #4E1457 #7A2388`,
  cobalt `#0B1C52 #14307F #2148B0`, rose `#3A0A16 #681630 #A8264E` (`TRAIL_INKS`). A satellite's
  ink is its id's (FNV-1a), unless the satellite before it has it: then the next ink round (and
  the last differs from the first, a ring of three or more). Deterministic, nothing allocated.
- **How it reaches the screen**: the intensity pass stays grey light in red; an inked trail makes
  green and blue fall short of red by i·cos and i·sin of its ink's angle (18 degrees a step). post.ts
  reads the angle back where more than half of a pixel's light is ink, and draws that ink's shade
  for the same level (levels 1 to 3; the shade is dithered like the blues). Every pixel is still one
  entry of a fixed list. On a fault's amber palette there are no inks.
- **Length**: `satelliteTrail(n) = clamp(1080° / n, 40°, 270°)`: 1-4 satellites 270, 6 180, 8 135,
  12 90, 27 and more 40; never longer for one more. The fade after it is 50 degrees at 270 and
  proportionally less. Outside, n is every satellite in orbit (on the globe or a moon); inside the
  Workbench, the slots taken, and the shorter of that and the stage's span.
- **Planets**: a moon's trail is its **track**, the whole lap less 7 degrees either side of it,
  whole from the start and not fading (globe.ts `MOON_TRACK`; inside, orbit-layer.ts `moonLines`).

### What holds it

`test/workbench-land.test.ts` (17): every claimed cell on exactly one island and nothing else land;
two countries that touch are two islands; every drawn vertex in its own island's cells (no overlap);
the same map the same buffers; an empty map all water; every island within the caps and connected,
the 18-degree disc cut; tighter caps cut finer; split and loose bridges, and two countries never
bridged for touching; an import between islands a `far` bridge and within one a trace; every bridge
sample clear of every other island by the cells' reach plus 0.7 degrees (checked against every
cell); one bridge a pair and the caps; the module pure and its work bounded by the land; the layer's
draws and its allocation-free frame; and the renderer drawing the land outside, ungated, with no
second ground in the world layer. `test/workbench-islands.test.ts` (6): the readers of imports,
links and the vault seam, the wire read whole or not at all. `test/workbench-trails.test.ts` (15):
the length's curve and its monotony, the track, the inks' families and neighbours, the ink's round
trip through 8 bits. `test/workbench-globe-relations.test.ts` (5): main's reader's bounds.

### Not seen, and not wired

- Never seen in the window. The look was judged on software renders of his real map's geometry
  (front and far side, 480, 720 and 1080 outside; inside from the centre), not on the GPU.
- **Main sends the map only while the globe is inside** (`src/main/services/workbench-world.ts`).
  Until main also sends it outside (a line in `src/main/index.ts` and in `hologram-window.ts`'s page
  load, not made here), the land outside is this session's pinned files alone until he has been
  inside once in the run; after that the window keeps main's map, and the land outside is all of it.
- At the window's size a one-cell islet is 5 to 6 pixels; the board's detail (keep-out, traces,
  ties) is legible from 720 up. The far side shows through at the globe's depth light (35 percent).
- The world layer's tiles inside stand on the same cells as before; whether a tile's edge overhangs
  the strait at a coast has not been looked at in the window.

## Not built, in the order it will be

Phase 1 is items 1 and 2 of the brief's eleven. **Since built (2026-11-30):** 1 (live hands), 2
(one coordinate, one file), 3 (countries), 5 (text on the wall: plates, the lens, the ring's
words), the director of 8, and 10 (commands in the ring: § Wave 3, joined). 6, 7 and 9 are part
built: eight satellites and their tendrils orbit inside; the constructs do not exist. What follows
is the list as it was written, kept for its order:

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
| The controller, the marks, the page side, the readout | `src/renderer/hologram/workbench.ts`, `workbench-marks.ts`, `useWorkbench.ts`, `WorkbenchHud.tsx`, `workbench-words.ts` |
| *(wave 3)* What is decided where the features meet: the keys, the order, whose a deed is, stream mode | `packages/shared/workbench-meet.ts` |
| *(wave 3)* Deeds; the ring; bring, thread, stations; the latch; sentences | `packages/shared/workbench-deeds.ts`, `-ring.ts`, `-nav.ts`, `-latch.ts`, `-sentences.ts` |
| *(wave 3)* Agents and "since you left": contracts, readers and sequences | `packages/shared/workbench-agents.ts`, `-agents-view.ts`, `-hallmarks.ts`, `-since.ts`, `-since-view.ts` |
| *(wave 3)* The lens, age; snap and detent; the reach; the wrist | `packages/shared/workbench-lens.ts`, `-age.ts`, `-detent.ts`, `-reach.ts`, `-ticks.ts` |
| *(wave 3)* The layers | `src/renderer/hologram/lens-layer.ts` (inside `world-layer.ts`), `nav-layer.ts`, `agents-layer.ts`, `since-layer.ts`, `ring-layer.ts`, `presence-layer.ts` (the frame) |
| The second program, the camera in the CPU's projections | `src/renderer/hologram/globe.ts`, `scene.ts` |
| One land (islands, bridges, ocean, outside and inside); inks and trail lengths (2026-12-05) | `packages/shared/workbench-land.ts`, `src/renderer/hologram/land-layer.ts` (owned by `world-layer.ts`), `packages/shared/workbench-islands.ts` (relations), `src/main/services/globe-relations.ts`; `packages/shared/workbench-orbits.ts` (`satelliteTrail`, `TRAIL_INKS`, `assignInks`), `globe.ts` (`MOON_TRACK`), `post.ts` (the ink branch) |
| The loop, the fraction, the pass times | `src/renderer/hologram/renderer.ts`, `post.ts` (`Upscale`) |
| The layout | `src/main/services/hologram-window.ts`, `settings.ts` |
| The probe | `tools/workbench-probe.mjs`, `tools/workbench-probe-page.mjs`; everything together: `tools/workbench-probe-combined.mjs` and `-combined-page.mjs` (`combined`, `combined --wave3`) |
| Tests | `test/workbench-camera`, `-sim`, `-control`, `-hands`, `-render` `.test.ts`; where the layers met: `test/workbench-meet.test.ts`; where wave 3 met: `test/workbench-wave3-meet.test.ts` |
