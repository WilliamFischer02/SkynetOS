# 14 — The Virtual Workbench: ideas to choose from

**PROPOSED, 2026-11-30. Nothing in this document is built, scheduled or decided.** It is a design
proposal for William and the build lead to pick from. `docs/14-WORKBENCH.md` stays the normative
document: what exists, and the order of what is already planned. Where the two disagree, that one
wins. A number marked *start* is an opening value nobody has measured. A label such as `2 OF 7` or
`+12 −4` shows a format, not a reading.

---

## William's answers (2026-11-30)

He read the summary of this document and answered its questions. The proposals below are still
written as proposals; this block is what has been DECIDED, and it is the authority for what gets
built next. Nothing here is built yet.

- **Approved:** the top eight as ranked (the lens; age in the fill; bring, the thread and stations;
  latch on the wake word; session orbs and hallmarks; since you left; the waiting mark; the ring
  with eight fixed directions), and the rest of the list as the direction to grow in.
- **The first ten seconds answer "what changed".** So "since you left" leads every entry.
- **Hand plus voice has the full range asked about:** focus a terminal, open an editor, start a
  service, a spoken "send". What does not move: docs/07's gate. A gesture or a sentence still never
  approves a destructive request and never answers an agent's permission prompt (docs/13 S6), and
  the waiting mark shows the wait and never answers it.
- **Whose map: all of it.** Agents' touches, his own edits, and the board's nodes.
- **His elbow rests at his lap or hip.** The interaction box is fitted there, low and close, not at
  chest height; the camera must see that region (calibration, docs/13 phase 4). A good visit length
  was not answered; ten to ninety seconds stands as the design assumption.
- **Sound: yes, subtle, for Workbench motion and actions.** And the watch may tick outside the
  Workbench.
- **Overruled from the rejected list, because he asked for them:** two hands apart and together to
  expand and contract the sphere (being built), and an air keyboard as a later idea (not scheduled).

## How to read it

### What was read, and what was checked

Read: CLAUDE.md; docs/02; docs/14; docs/11 §§ The shape of it and The globe; docs/13 §§ The
vocabulary and Safety, and Contract B for the watch's haptic line; docs/01 and docs/03, skimmed; the
wave-2 brief §§ Virtual Workbench engine and Jarvis agent to visual engine event protocol; the seven
phase 1 stills in `private/workbench-stills/`.

Checked in the code, to keep each "bound to" line honest: the file names under `src/main/services/`
and `packages/shared/`; the header comments of `activity-feed.ts`, `visits.ts`, `presence.ts`,
`usage.ts`, `mailbox.ts`, `control-server.ts` and `terminal.ts`; the types in `holo-scene.ts`; the
palette constant; and the searches named below. Nothing was run and the app was not started. "Not
checked" in an entry means exactly that.

Eight findings decide what can be promised:

1. **The atlas learns a path only when an agent touches it.** `pinFor` is called from
   `activity-feed.ts` and from nowhere else in `src/main`. A file William edits by hand, and a board
   node no agent has touched, have no place on the globe today.
2. **The feed does not know the past.** It reads only bytes appended after it starts ("history is
   never replayed"). Anything about earlier today needs a reader that does not exist.
   `services/usage.ts` reads the same transcripts whole for the meters, so the files, and one way of
   reading them, are there.
3. **The feed knows that a command ran, not how it ended.** `activity-events.ts` parses Read, Edit,
   MultiEdit, NotebookEdit, Write, Glob, Grep, Bash and PowerShell calls. A search of that file and
   of `activity-feed.ts` for `tool_result` and `is_error` found neither.
4. **No general git reader was found.** docs/01 names a GitService and a `git_state` table, and
   `simple-git` is in package.json. A search of `src/main` for `simple-git`, `git_state` and
   `porcelain` matched only `artifacts.ts`, which runs git itself.
5. **The watch plays three patterns today**: tick, double, long, each with an amplitude and a length
   in milliseconds (docs/13 Contract B).
6. **Live hands need a calibrated desk.** The Workbench refuses a hand sample in the camera's frame
   (docs/14 § The seam), and calibration is the wizard of phase 4, not built. So some calibration is
   on the path to any hand reaching the globe.
7. **The console feature is not in this tree.** handoff.md says it is on the laptop's branch and was
   never pushed. docs/10 (the mail hub) was not read.
8. **docs/14's control table is one vocabulary behind.** It gives the hand shapes of 2026-11-20
   (index to thumb, peace sign). docs/13 replaced them on 2026-11-30. This file uses docs/13's five
   names; docs/14's table wants the same edit.

### Words used here

- **Gestures**, by docs/13's names: **Point** (open hand: a ray), **Select** (index and middle
  together tap the thumb), **Options** (a fist held still: the context ring), **Grab** (two fingers
  extended: hold and drag the scene), **Zoom** (two hands: the sphere's radius). No proposal adds a
  sixth.
- **P0 to P6**: the seven colours of `HOLOGRAM_PALETTE`, dark to light: `#04090F` (ground),
  `#0B1E36`, `#12466E`, `#1F80B8`, `#48C8F0`, `#B8F4FF`, `#FFFFFF`. The names are this document's.
- A **block** is one rendered pixel of the dither pass: 2 × 2 device pixels at the default fraction.
  **px** is one device pixel, used for the overlay, which is drawn at the display's own resolution.
  A **step** is a twelfth of a second (83 ms).
- **Cost.** *Small*: one module and its tests; no new service, contract or kind of thing to draw.
  *Medium*: one of those. *Large*: several, or an index that has to be kept true.

### Rules every proposal keeps

1. **A hand changes the view.** A command that acts on the machine becomes an intent on the intent
   bus, where the docs/07 gate applies unchanged (docs/13 § Voice, and the rest of the program).
   Anything the gate would ask about is drawn locked and is answered on the keyboard or the mouse. A
   gesture never approves and never answers an agent's permission prompt (S6).
2. **Three states, not two.** A fact is known true, known false, or not read. Not read is drawn as
   not read, never as fine.
3. **No new colour.** Light in the intensity pass, which the dither puts onto P0 to P6, or a one-bit
   bitmap in the overlay. State is shape, fill, brightness step and motion. Amber stays what it is
   today: JARVIS's own fault palette.
4. **State is drawn on the thing, in the world**, not in a corner panel: the rule Dead Space's
   interface was built on, and the "diegetic" and "spatial" classes of Fagerholt and Lorentzon's
   taxonomy. The corner readout stays for exact figures.
5. **One clock.** Stepped marks change twelve times a second on the simulation's clock, so pause,
   slow and scrub work on them; things that travel are springs like the rest (docs/14 § Engine
   rules). Reduced motion: a blink becomes a steady mark, a travel becomes a cut.
6. **Three kinds of line, and no others.** Solid is structure: a border, a rule, a tether. Dashed, 4
   on and 3 off, is a way to go. Dotted, 1 on and 2 off, is a relation or a doubt. They are docs/02's
   two dash patterns, cut on the CPU in whole blocks.
7. **Contents only under trusted roots, never a secret path, and no more in stream mode than
   `redactScene` allows.**
8. **Each has a keyboard path**, given in its entry. The keys are suggestions; none was checked
   against the window's existing bindings.

---

## 1. Why go inside at all

A file explorer shows one folder, a terminal shows one session, and a task list shows what was meant
to happen. None of them shows the whole machine at once, with what several agents are doing to it
now and what they did while he was away, laid out so that nothing moves and a thing's place can be
remembered the way a room is (Robertson and others measured that advantage for documents arranged in
space in 1998). That is the Workbench's one claim: **ten seconds inside should answer "what changed,
who is working where, and does anything need me", and one pointed hand with one sentence should put
the right file in front of him or send him to the right terminal.** It is not a place to work for an
hour. An arm held out from the shoulder tires quickly, which is the best-documented reason gesture
interfaces are abandoned (Hincapié-Ramos and others built a fatigue metric for exactly this in 2014;
Apple's guidance for its headset is to let hands rest "in their lap or at their sides"), so
everything below is designed for visits of ten to ninety seconds with the right elbow resting on the
desk or the chair arm and the forearm doing the pointing. The globe turns to bring a thing to the
middle instead of asking the hand to travel to it. Voice carries every noun and verb, and the hand
carries only "this one". The wake word latches what the ray is on, so the hand can drop before the
sentence ends. Holding still reveals and never acts. Every proposal has a keyboard path and most
have a spoken one, so a day when the arm is tired or the camera is unsure loses the pointing and
nothing else. An idea that works only with the hand raised is in the rejected list.

---

## 2. Proposals

Thirty, in nine groups. The table is for choosing; the entries follow.

| # | Proposal | Cost | Needs first |
|---|---|---|---|
| 1 | Bring, the thread, and stations | small to medium | nothing |
| 2 | Edge arcs | small | nothing |
| 3 | Names by scale | medium | text in 3D, countries (docs/14 § Not built, 5 and 3) |
| 4 | Age in the fill | small | nothing |
| 5 | Git weather | medium | a git reader |
| 6 | The lens | small to medium | nothing |
| 7 | Find lights the map | small, medium with contents | a content search service, for contents |
| 8 | Change-together arcs | large | a git reader |
| 9 | Session orbs and hallmarks | medium | nothing; hooks for sub-agents |
| 10 | The waiting mark | medium | the hook endpoint |
| 11 | Turn tape | medium | turn boundaries; results, for failures |
| 12 | Collision and loop marks | small, medium for loops | results or hooks, for loops |
| 13 | Point and brief | medium to large | ring commands; the answer to question 2 |
| 14 | The bench | medium | constructs inside (§ Not built, 6) |
| 15 | Diff slab | medium | the bench; a git reader for the second form |
| 16 | Plan sheet | small | the bench; a parser for the to-do tool |
| 17 | Verdict lamps | small, medium with lamps | tool results |
| 18 | Since you left | medium | a reader of past transcripts |
| 19 | Replay: a session's path, then the day | medium, then large | a time index |
| 20 | Snap and detent | small | live hands; the watch is optional |
| 21 | The frame | small | live hands, for its inside half |
| 22 | The visit clock | small | live hands |
| 23 | Latch on the wake word | small to medium | nothing (it works with the mouse's ray) |
| 24 | Tours | medium | whatever list is toured |
| 25 | The ring, eight fixed directions | medium | it is § Not built, 10 |
| 26 | The reach survey | medium | live hands; it is part of the phase 4 wizard |
| 27 | First visit, and the ghost hand | medium | live hands, the ring, chosen recordings |
| 28 | Board beacons | medium | the answer to question 3 |
| 29 | The horizon band | small to medium | the calendar pushed to the JARVIS window |
| 30 | Doors | small for the mailbox | mail hub and console: unknown |

### Navigation and wayfinding

Inside, the view is 42° either side of centre on the shorter side (docs/14 § The camera). Most of
the sphere is always out of sight. These three are about never having to hunt for it.

#### 1. Bring, the thread, and stations

Say a name and the globe turns until that place is in the middle of the wall in front of him; the
hand does not travel. When several things answer to the name a dashed line runs along the wall from
the reticle to each, numbered, and a view he has named himself (a station) can be gone back to by
that name.

- **Bound to.** `userData/globe-atlas.json` for where. For names: `HoloItem.name`, and the names and
  designators of board nodes (`board/*.json`). The turn is the existing focus turn (docs/14: "a
  focus still turns the globe to its pin"). A station is new, user-written state: a name, the
  selected path, the radius and the orientation, in a small file under userData. A station whose
  path no longer resolves is listed broken, not dropped.
- **Looks and moves.** The turn is the 600 ms ease that exists. On arrival the target's cell outline
  is P6 for two steps, then P5. The thread is 1 block wide, P4, dashed 4 on and 3 off, drawn on the
  surface so it bends with the wall, and its dashes march toward the target one block a step. At
  most five threads, each ending in a number; more than five is a count and a request to say more.
- **Hand and voice.** "Bring me gesture o s", "bring me U4", "where is the stalker jar", "take me to
  two", "call this the mod bench", "go to the mod bench", "go back". Spoken names are matched word by
  word against names split at separators and camelCase, the rule docs/02 uses to wrap a designator.
  Hand: Point at a thread's numbered end and Select. Keys: `/` to type a name, `1` to `5`, Backspace
  for back.
- **Cost.** Small for an exact name. Medium with loose matching and threads (arc geometry beside
  `workbench-marks.ts`). Stations are small after that. The numbers can be overlay text until text
  in 3D exists.
- **Risk.** The recogniser will mishear file names. One exact match turns at once; anything looser
  shows its candidates and waits. The readout always shows the full path. Bring never opens
  anything.

#### 2. Edge arcs

Something worth knowing that is out of view shows as an arc of a ring reaching in from the edge of
the screen, centred on where the thing is. Where the arc sits says which way to turn and its
curvature says how far, with no number to read (Baudisch and Rosenholtz's Halo, 2003).

- **Bound to.** The latitude and longitude of `HoloScene.focus` and of the orbit's items against
  the camera's frustum (`workbench-camera.ts`); later, `WorkbenchEvent`. Only what the director
  scores highly: a write, a failure, a wait.
- **Looks and moves.** A ring 1 block wide, P4, centred on the target's projected position, its
  radius set so the arc reaches 12 blocks (*start*) into the view. A write is a steady arc. A wait
  is the same arc blinking once a second. A target more than 90° away is drawn as two arcs 2 blocks
  apart. It holds as long as the feed holds a focus (2.5 to 12 s), then loses one brightness step
  every two steps until gone. Four arcs at most; more merge, per edge, into the strongest with a
  count.
- **Hand and voice.** Grab toward the arc and the thing comes in. "Show me that", "what is behind
  me". Keys: Tab cycles the arcs, Enter turns to one.
- **Cost.** Small: geometry and overlay marks.
- **Risk.** Behind the eye, "which way" is ambiguous; it takes the shorter turn and draws that. Arcs
  must not read as alarms: never P6, never a sound.

#### 3. Names by scale

Names appear by level as the sphere is resized: drives and roots when it is tight round him,
repositories and folders in the middle, the files near the ray when it is a hall. A line at the top
always says what the middle of the view is on, like the board's breadcrumb.

- **Bound to.** Folder ownership of slots (docs/14 § Not built, 2 and 3), board names where a place
  is a board node, and the sphere's radius, 0.72 to 2.5, from the simulation.
- **Looks and moves.** Bitmap text at 11 or 22 px only, thresholded, placed at whole pixels at each
  patch's centre and never scaled with distance: perspective moves a name, it does not resize it.
  *Start*: radius under 1.0, top-level names at 22 px; 1.0 to 1.7, repository and folder names at
  11 px with the top level dropped to P2; over 1.7, file names at 11 px within 10° of the ray, twelve
  at most. A name arrives in two steps (a 50 % dither of itself, then whole), not a fade. Names that
  would overlap are dropped by rank, never shrunk. The line at the top reads
  `C: / dev / SkynetOS / packages / shared`.
- **Hand and voice.** Zoom is the control. "Names off", "names on", "what is this place". Keys: `+`
  and `-` (they exist), `N` for names.
- **Cost.** Medium. Before countries exist it can label only pins that are board nodes, which is
  small.
- **Risk.** Text is the first thing to break pixel purity in a perspective view. The rule above
  (fixed size, whole pixels) is the defence, and it has a cost: a far label is as large as a near
  one, so the count shown must stay low.

### File intelligence

#### 4. Age in the fill

How recently a file was touched is drawn in its pin's fill, in four steps, so one look at the wall
says where the work has been. Size is left to mean one thing only: file or folder.

- **Bound to.** `HoloItem.lastSeen`, the last agent access, already in the scene. Proposed beside
  it: the file's mtime, read lazily for pins in view, so his own edits count; `visits.json` already
  counts his opens made through SkynetOS. The stills show discs of several sizes; what size encodes
  today was not checked.
- **Looks and moves.** A disc's fill, through a 4 × 4 Bayer mask in the intensity pass: solid P4
  within the hour; three cells in four today; two in four this week; one in four older; an empty
  1-block ring for a path the atlas knows and nothing has touched since. A pin changes step in one
  frame, with no cross-fade. Below 7 blocks across a disc cannot carry four fills: two states only,
  solid and ring.
- **Hand and voice.** Nothing to do. Point reads the exact times: `AGENT 14:02 · DISK 15:40`. "Show
  me today's work" is a tour (24).
- **Cost.** Small.
- **Risk.** Without the mtime half, a file he edited all morning looks old, and the picture says
  "agents worked here" while he reads "work happened here". The readout names both clocks for that
  reason. Stats on a network or OneDrive path follow CLAUDE.md's five-second polling rule or are not
  made.

#### 5. Git weather

A repository shows its state where it lives: uncommitted work, commits ahead and behind, and the
last fortnight's commits as a row of ticks under its name. "Which repositories have I left dirty"
becomes a look instead of a round of `git status`.

- **Bound to.** To be built (finding 4): `git status --porcelain=v2 --branch` and
  `git log --since=14.days` per repository root, read off the main thread. Roots: `store.repo` nodes
  on the boards, and any folder on the atlas that holds a `.git`.
- **Looks and moves.** A name plate (§ 3): repository icon, name, branch, then two 5 × 5 chevrons
  with counts, up for ahead and down for behind. The plate's rule is 1 block and solid for a clean
  tree, 3 blocks of 50 % dither for uncommitted work, dotted when git has not been read. Under it,
  fourteen columns, one a day, each tick 1 to 4 blocks tall for 1, 2 to 3, 4 to 7, and 8 or more
  commits. A file with uncommitted changes carries the lower-right corner tick. A reading older than
  five minutes (*start*) drops the plate to P3 and appends its age.
- **Hand and voice.** Point at a plate for the full line. "What is dirty" tours them. "Refresh git".
  Key: `G` re-reads the selected place.
- **Cost.** Medium.
- **Risk.** A stale reading shown as current: the age is drawn, not hidden. Ahead and behind are
  against the last fetch, and the plate says `VS LAST FETCH`; the reader never fetches unasked and
  never runs a git command that writes. No arc on any ring commits, stashes or discards. Discarding
  is destruction.

#### 6. The lens

Hold the ray still on a pin and a small card opens beside it with what is known about the file, and
six lines or a dithered thumbnail of what is in it. It is the corner readout moved to where he is
looking; it reveals and never acts.

- **Bound to.** The facts main already sends for the ring (path, kind, coordinate, last touched:
  docs/14). Contents through the `holo-content.ts` builders, under trusted roots. Pictures through
  `services/mosaic.ts`, which today dithers onto a board room's six colours and would need the
  hologram's seven as its ramp.
- **Looks and moves.** It opens after 500 ms (*start*) with the palm still to within 8 mm. The dwell
  is visible: the reticle's ring fills clockwise in four quarter-steps, so he sees it about to open.
  The card is overlay: 264 × 154 px (*start*), eight rows of 11 px text and a 66 px strip, its
  outline growing from the pin in three steps, joined to the pin by a 1 px line with one right-angle
  bend. It stands on the side with fewer pins and never over the reticle. It closes in one step when
  the ray leaves.
- **Hand and voice.** Point and hold. "What is this", and "read it to me" for the first lines. Key:
  `I`.
- **Cost.** Small for facts; medium with thumbnails.
- **Risk.** A dwell that did something would be the Midas touch problem (Jacob, 1990); this one only
  shows. Holding still in the air is itself tiring, so the spoken form must do exactly the same. In
  stream mode the card has facts and no contents.

#### 7. Find lights the map

A search, spoken or typed, lights every match where it lives and dims the rest. The answer is then a
shape as well as a list: all in one repository and scattered across four look different at once.

- **Bound to.** Names: the atlas's own paths, which is certain. Contents: docs/03 lists a global
  search over bound repository paths among the systems the app needs; whether it is built was not
  checked. An agent's own Grep and Glob calls are already parsed, so the same picture can show what
  an agent searched for.
- **Looks and moves.** Non-matches drop two brightness steps, by palette, not by alpha. A match gets
  a 1-block square bracket and alternates P6 and P4 twice a second for one second, then holds P5. A
  single line of light crosses the wall once at 60° a second (*start*) and matches light as it
  passes, which tells him the search ran over everything and has finished. Counts per place: `×12`.
  No match: `NO MATCH` at the reticle, and nothing is dimmed.
- **Hand and voice.** "Find hand frame", "find the word clutch in shared", "next", "clear". Select a
  match to keep it. Keys: `/`, `N`, Esc.
- **Cost.** Small for names. Medium for contents: a service, cancelling, a cap of 200 hits.
- **Risk.** Only files the atlas knows have places (finding 1), so a content search will hit files
  with no pin. They must be counted and said, `+31 NOT ON THE MAP`, or the map lies by leaving them
  out. The dim must not hide live work: a file an agent is touching is exempt.

#### 8. Change-together arcs

Select a file and arcs run to the files that have most often changed in the same commits. It is
history, not imports, and its label says so.

- **Bound to.** To be built: `git log --name-only` per repository, counted in pairs and cached per
  HEAD (the method of Zimmermann and others, 2004). The same count over agent turns is possible once
  transcripts are indexed. No import parser is known to exist in the app, and none was looked for.
- **Looks and moves.** Up to six arcs along great circles, lifted off the wall by 2 % of the radius
  at mid-span so they are not read as borders; dotted; 2 blocks wide for the strongest third, 1
  block for the rest. They draw outward from the selection one after another, 60 ms apart. Each ends
  at its partner with a count.
- **Hand and voice.** Options, then LINKS. "What changes with this". Select an arc's far end to go
  there. Key: `L`.
- **Cost.** Large: an index in a worker and its invalidation.
- **Risk.** It reads as "depends on". The plate says `CHANGED TOGETHER 9 OF 14 COMMITS`. Sweeping
  commits fake a bond, so commits touching more than 30 files (*start*) are ignored, with lockfiles
  and everything `moonOf` sends to the build moon.

### Watching and steering agents

#### 9. Session orbs and hallmarks

Each live Claude Code session is a small orb standing off the wall over the folder it works in, with
a five-by-five mark of its own that is stamped beside every file it touches. Which agent is doing
what, where, stops being a question for a terminal.

- **Bound to.** `HoloScene.sessions` (id, label, last line; "seen in the last ten minutes") and the
  session on each access. Selecting an orb sets the existing, user-only `hologram:setSessionFilter`.
  From hooks, when they exist: true start and end, and sub-agents (`agent_id`, `SubagentStart`,
  `SubagentStop`). For sessions SkynetOS launched, `sessions` in skynet.db has the pid and the exit
  code.
- **Looks and moves.** The JARVIS orb's own material at 24 blocks across (*start*), 8 % of the
  radius in from the wall over the working folder's place, on a 1-block stem. Working: a 3 × 3 block
  packet runs the stem and on to the file, one cell per 100 ms, the board's packet in blue. Quiet
  for a minute: the lobes stop and it drops to P3. Ended: it sinks into the wall over 400 ms and
  leaves a ring for ten minutes. The hallmark is one bit, symmetric left to right, from fifteen bits
  of a hash of the session id; 2 blocks a pixel beside the orb, 1 beside a pin. A pin shows two
  hallmarks, then `+N`. A sub-agent is a 12-block orb on a short tether to its parent.
- **Hand and voice.** Point: label, folder, how long it has run, its last action. Select: only this
  session, as the dropdown does. Options: PATH (19), TAPE (11), GO TO TERMINAL. "Who is working",
  "only this one", "show everyone". Keys: `S` cycles sessions, `A` shows all.
- **Cost.** Medium.
- **Risk.** "Wrote a line in the last ten minutes" is not "alive". Without hooks an ended session
  and a thinking one look the same, so after a minute the orb says `QUIET 3 MIN`, never `IDLE` or
  `DONE`. Two sessions can draw the same hallmark (one pair in 32,768); the label is always in the
  readout. GO TO TERMINAL can find a window SkynetOS opened; whether it can find one he opened
  himself was not checked.

#### 10. The waiting mark

When a session has asked for permission and is blocked on William, its orb stops moving and is
bracketed, and the wrist gets one pattern. The Workbench shows the wait and the way to the terminal,
and never answers.

- **Bound to.** The `PermissionRequest` hook, posted to a loopback, token-checked endpoint that
  returns an empty success (brief § Rules that are not negotiable). Not built.
  `tools/claude-hooks/install.mjs` exists and was not read. Without hooks, the nearest signal is a
  tool call with no later line in the transcript, which cannot tell "waiting for him" from "running
  a long command".
- **Looks and moves.** The orb stops dead, the only still thing in a moving scene. Two brackets, 7
  blocks tall, close on it in two steps. A 5 × 7 `?` blinks inside once a second in P6. Out of view,
  it raises an edge arc (2). It clears the moment a result arrives. The hook-less form is a
  different drawing: hollow brackets, no `?`, the words `NO RESULT 45 S`, and nothing on the wrist.
- **Hand and voice.** Point: the tool and its target, under rule 7. Options offers GO TO TERMINAL
  and nothing else. "Who is waiting". Wrist: M1 (§ 4), once, once more after a minute, then never.
  Key: `W` brings the waiting orb.
- **Cost.** Small once the endpoint exists; medium with it.
- **Risk.** This is the feature most likely to grow a shortcut: "let me tap to approve". It must
  not, by S6 and by the brief. The Workbench is not always-on-top while it fills a display (docs/14),
  so the terminal can come in front and be answered there. In stream mode the command's text is not
  drawn.

#### 11. Turn tape

A strip low in the view shows the chosen session's current turn as one cell per tool call, in order.
Putting the ray on a cell rings the file it touched.

- **Bound to.** The accesses `activity-events.ts` already makes from a session's transcript. A
  turn's edges from `UserPromptSubmit` and `Stop` hooks, or from the user's lines in the transcript.
  Failed cells need results (finding 3).
- **Looks and moves.** Overlay, bottom centre. Each cell is a 9 × 9 icon at the chrome's scale in a
  24 px box, the chrome's smallest target (docs/02). One glyph per verb: read, edit, write, run,
  search. Newest at the right; the row moves left one cell a step; 32 visible. A burst of one verb
  in one folder is one cell with `×40`, the director's rule. The call in progress has a 1 px gap
  running round its box. A failed call is the cell inverted: P6 box, P0 glyph.
- **Hand and voice.** Point along it; it sits low, where a resting forearm aims. Select a cell to
  bring that file. With the ray on the tape, Grab slides the tape and not the globe. "What did it
  just do" is answered by a sentence built by rule from the cells. Keys: `T`, then left and right.
- **Cost.** Medium.
- **Risk.** A 24 px target is small for a ray from a hand; it leans on snap (20). The spoken summary
  must not claim what the feed cannot see: without results it says "ran the tests", never "the tests
  passed".

#### 12. Collision and loop marks

Two marks for the two things most worth interrupting an agent for: a file written by more than one
session inside ten minutes, and a session repeating the same step. Each states its evidence and
neither gives a verdict.

- **Bound to.** Writes and edits by session and path in the feed, which is certain today. A repeat:
  the same command line three times in one turn, also available today; that it failed each time
  needs results or `PostToolUseFailure`.
- **Looks and moves.** Collision: the two hallmarks sit either side of the pin, joined by a 1-block
  zigzag of three teeth that blinks twice a second for 3 s, then holds. Plate:
  `2 SESSIONS · 4 WRITES · 6 MIN`. Loop: the orb's stem is drawn as a square spiral of two turns.
  Plate: `npm test ×4`. Either raises an edge arc when out of view. Neither stays at P6 past the
  first 3 s.
- **Hand and voice.** Point for the plate. "Any collisions". Wrist: M2 once for a collision; nothing
  for a loop unless he asks for it. Key: `X` tours them.
- **Cost.** Small for collisions. Medium for loops.
- **Risk.** Sub-agents of one session writing one file by design cannot be told from a real
  collision until hooks carry `agent_id`. Two of his own terminals on one repository on purpose will
  trip it; a per-repository "expected" switch in settings, off by default, is the way out. The
  command text falls under rule 7.

#### 13. Point and brief

Mark up to five files with the hand, then say what is wanted; the Workbench writes a prompt with
their real paths and shows it before anything is sent. The hand supplies "these", the sentence
supplies the verb, and a key supplies consent (Bolt's "Put that there", 1980).

- **Bound to.** The marked pins' paths. For the road out: `services/prompt-send.ts`, `dictate.ts`
  and `dictate-target.ts` exist, as do `agent.run` and `session_start` in skynet-mcp; they are known
  here by name only, and docs/11 § Dictating into a chip's terminal was not read, so their own
  consent rule is unknown. The text is plain: the sentence, then the paths, one a line.
- **Looks and moves.** Each held pin takes the upper-right corner tick and a solid 1-block tether,
  P3, down to a tray on the lower edge where its icon stands. The prompt is the paper construct that
  exists (`PaperContent`): the destination's label and hallmark at the top, the text, and at the
  foot `ENTER: SEND · ESC: DISCARD`.
- **Hand and voice.** Options, then HOLD, makes Select add and remove. "Hold this", "and this",
  "drop that". "Tell the SkynetOS session to review these", "start the auditor here". Keys: `H`
  holds the selection, Enter sends, Esc discards.
- **Cost.** Medium to large: a set where there was one selection, the tray, the composing, and the
  road out with its rules.
- **Risk.** A prompt is not harmless: the agent that gets it can act. So no gesture sends: Select on
  the sheet does nothing and no arc is called SEND. Whether a spoken "send" is enough is question 2.
  A path outside trusted roots or a secret path is refused into the set, with the reason. The sheet
  shows full paths, so a wrong pick can be seen.

### Constructs

The brief plans six: code stream, terminal, paper, model, directory circuit, search sweep. These
four add a place for them to stand and three that answer "is the work right" rather than "is work
happening".

#### 14. The bench

A fixed shelf in front of him, below the eye line, where constructs stand: three at most, each
showing how long it has left and tied by a thin line to the file it is about. A construct can be
held past its time, moved, or sent away.

- **Bound to.** The director's queue and budget (brief § The director; three alive is its *start*),
  `HoloScene.queue` today, and each construct's own event and path.
- **Looks and moves.** Anchored to the camera, so it does not turn with the globe: three bays across
  the lower third, clear of the orb's station. A construct's life is a row of dots under it, one a
  second up to twelve (the 2.5 to 12 s hold), going out from the left. Held: the dots become a solid
  rule and a 5 × 5 pin, and the title gains `HELD 14:02`. The tether is solid, 1 block, P3, from the
  construct's top corner to the file's pin, re-drawn as the globe turns; when the pin is out of view
  it ends at the edge in an arc. Arriving: outline in two steps, then contents. Leaving: the
  reverse. No fades.
- **Hand and voice.** Select a construct to hold or let go. Grab on one moves it between bays. "Hold
  that", "dismiss", "clear the bench", "bigger" (one construct takes two bays). Keys: `1` `2` `3`
  pick a bay, `H` holds, Delete dismisses a construct from the view.
- **Cost.** Medium.
- **Risk.** A held construct is a picture of the past presented in the present. The time in its
  title, and a `CHANGED SINCE` mark when the file's mtime moves, are what keep it honest.

#### 15. Diff slab

When a write ends, the code stream folds into a slab of two columns: what the lines were, what they
are. Asking for any file's changes builds the same slab from git.

- **Bound to.** Live: the edit's own before and after. `activity-feed.ts` keeps the previous text of
  32 files and reads a file again 1.5 s after an edit is announced. On request: `git diff` for that
  path against HEAD (5). Outside trusted roots the slab is a title and two counts.
- **Looks and moves.** Two columns of 11 px text, 40 characters each (*start*). Removed lines P2
  with a 1 px rule through the row. Added lines P5 on a band of one-in-four dither. Two lines of
  context each side in P3. A gutter of `-` and `+`. Title:
  `gesture-os.ts · +12 −4 · AGENT 14:02`, or `· VS HEAD`. Three hunks, then `+5 MORE`.
- **Hand and voice.** Options, then CHANGES. "Show me the changes to this", "next hunk", "open it in
  the editor" (an intent, through the gate). Keys: `D`, then `[` and `]`.
- **Cost.** Medium.
- **Risk.** Its two sources can disagree: what an agent wrote at 14:02, and what is on disk now. The
  title always says which. The slab never offers REVERT or DISCARD.

#### 16. Plan sheet

The agent's own to-do list for its turn, as a sheet with ticks: what it says it will do, what it is
on, what it says is done. It is the cheapest way to see intent before the work happens.

- **Bound to.** The to-do tool's input in the transcript. It was called TodoWrite in the versions
  known here; the installed version must be checked. `activity-events.ts` does not parse it today.
- **Looks and moves.** The paper construct. One row an item, 11 px: `[ ]` pending in P3; `[>]` in
  progress in P6 with a 1 px gap running under the row; `[x]` done in P4 with a 1 px rule through
  it. Title: the session's label and hallmark, `3 OF 7`, and the words `THE AGENT'S OWN LIST`.
- **Hand and voice.** "What is the plan", "what is it on". Select the sheet to hold it. Key: `P`.
- **Cost.** Small after the bench: one parser and one content builder.
- **Risk.** A plan is a claim. `[x]` means the agent ticked it, which is why the title says whose
  list it is. A session with no list shows no sheet, not an empty one.

#### 17. Verdict lamps

When a command an agent ran comes back, the terminal construct is stamped with how it ended. For a
test run it also gets a row of lamps, one per test file, with lines to the ones that failed.

- **Bound to.** Tool results: the transcript's result lines, or `PostToolUse` and
  `PostToolUseFailure`. Not read today (finding 3). First tier: failed or not. Second tier: a parser
  for vitest's summary, this repository's own runner, and no other until asked for.
- **Looks and moves.** The stamp is a 22 px word in a 1 px double border at the terminal's lower
  right: `EXIT 0` in P4; `EXIT 1` inverted, P0 on P6. Lamps are 5 × 5 squares 2 px apart: an outline
  is a pass; a filled one, blinking twice a second for 3 s and then steady, is a fail, with a solid
  tether to that test file's pin. Under the lamps, the runner's own last line, word for word.
- **Hand and voice.** Point at a lamp for the file. Select to bring it. "Did it pass", "what
  failed". Wrist: M2 once on a failure, if he has asked for it.
- **Cost.** Small for the stamp. Medium with lamps.
- **Risk.** A parser that misreads and shows a pass. Lamps appear only when the counts parsed add up
  to the runner's own total; otherwise the stamp alone. `EXIT 0` is not "correct", and the stamp
  says only `EXIT 0`.

### Time

#### 18. Since you left

On the way in, everything agents changed since he was last inside lights once, in the order it
happened, and stays marked until he has looked at it. The first ten seconds of a visit answer "what
happened while I was away".

- **Bound to.** The time he last left the Workbench (one new number in userData), and writes and
  edits by session since then. Across a restart that needs a reader of past transcripts (finding 2).
  `services/presence.ts` judges whether he is at the desk and could give "since you left the desk"
  instead; how it judges was not read.
- **Looks and moves.** It starts 600 ms after the way in settles. For each changed pin a square ring
  grows through 5, 9 and 13 blocks, one size a step, and is gone. Pins go 40 ms apart, in the order
  they changed. Forty rings at most; the rest are a count on their place. Afterwards a changed pin
  keeps the upper-left corner tick until it is selected, lensed, or he says "seen". One line in the
  readout: `SINCE 18:04 YESTERDAY · BY AGENTS · 14 FILES · 2 SESSIONS · 3 REPOS`.
- **Hand and voice.** Nothing to do. "What changed" plays it again. "Next" tours it. "Mark all
  seen". Key: `Y`.
- **Cost.** Medium.
- **Risk.** It covers what agents did, to files already on the map. The words `BY AGENTS` are in the
  line because the picture alone would promise more. After a long absence it is hundreds of files:
  counts, not rings.

#### 19. Replay: a session's path, then the day

A session's work is drawn as a path through the files it touched, in order, and can be played. The
second stage puts the whole day on one dial that can be pulled back.

- **Bound to.** Transcripts: ordered tool calls with their times. Commits from git log. `sessions`
  in skynet.db for the start and end of sessions SkynetOS launched. `board/.snapshots/` for the
  times of board edits. An index of transcripts by time is new.
- **Looks and moves.** The path: dashed, still, along great circles through up to 60 stops, every
  fifth numbered; a 3 × 3 block packet runs it at a stop per 100 ms; a burst in one place is a loop
  with a count. The dial: an arc across the bottom, 24 hours, a tick per quarter hour 1 to 4 blocks
  tall by how much happened, commits as hollow 5 × 5 diamonds, NOW at the right end. Whenever the
  dial is off NOW, the whole scene is drawn from P0 to P4 only, every second row carries a
  one-in-four hatch, and `REPLAY 14:32` stands top centre at 22 px.
- **Hand and voice.** Options on an orb, then PATH. "Replay this session", "faster", "stop". With
  the ray on the dial, Grab pulls time. "Show me three o'clock", "back to now". Keys: `[`, `]`, End.
- **Cost.** Medium for a session's path. Large for the day.
- **Risk.** Taking the past for the present. Three guards: the withheld brightness, the label, and a
  return to NOW after 60 s without input, with a tick (T2). During replay the ring offers view
  commands only. The simulation's `scrubTo` (docs/14) scrubs animation and this scrubs data; they
  are two clocks and should not share a name in the code.

### Feedback through sight, the wrist and sound

The patterns T1 to T4 and M1 to M4 are defined in § 4.

#### 20. Snap and detent

The ray takes the nearest pin within reach rather than the exact point under it, and the wrist ticks
when it takes a new one. Pointing in the air has no surface to feel; this gives it one.

- **Bound to.** The pick (`workbench-control.ts`: the nearest pin within 4° of arc, which exists),
  the daemon's `haptic` request (docs/13 Contract B, pattern 1), and the watch link's measured delay
  (systems check line 8).
- **Looks and moves.** The reticle jumps to the taken pin's centre with no travel. The new ring
  appears and the old one goes in the same frame, with one frame of P6 on the take. The reach grows
  with the ray's speed, 4° at rest to 7° when sweeping (*start*), so a fast sweep catches and slow
  aim is exact (Grossman and Balakrishnan's bubble cursor, 2005). Where the true landing point and
  the taken pin differ by more than 1°, a dotted line joins them.
- **Hand and voice.** Point. Wrist: T1, at most six a second, none during Grab or Zoom, none while
  JARVIS is speaking. Keys: none; the arrows already aim the ray.
- **Cost.** Small.
- **Risk.** A tick that arrives late is worse than none. If the delay estimate is over 60 ms
  (*start*) or unsteady, detents switch themselves off and the frame (21) says so. Ticking on every
  hover is also what drains a watch and numbs a wrist: the rate cap, and a setting.

#### 21. The frame

The margin round the fullscreen view becomes an instrument. On the way in it shows the ten systems
checks as ten segments; inside it shows what the hand machine believes it is seeing.

- **Bound to.** The systems check's ten lines and their measured figures (docs/13 § Systems check).
  `GestureOsStatus` with the machine's state and reason. Inside, the Workbench's own reading of the
  hand (`workbench-hands.ts`). The stills show a dark margin about 8 blocks wide round the inside
  view; what draws it was not checked.
- **Looks and moves.** On the way in the top edge is cut into ten segments. Each is P2 while its
  check runs, then P4 for a pass, or stays P1 with its number for a fail or a skip, left to right as
  the answers come; the figures are in the readout. Inside: no hand, the frame is dark; a hand seen,
  four corner brackets in P3; pointing, the whole frame in P3; Select or Grab held, P5; a hand lost
  mid-action, two blinks and dark. When the keyboard gate (S10) exists, the bottom edge is hatched
  while it holds. Detents off for delay: the right edge is dotted.
- **Hand and voice.** None. "Systems check" runs it again. Key: none needed.
- **Cost.** Small.
- **Risk.** It must not look like a gate. Going inside never waits for the check: mouse and keyboard
  work at once and the segments fill in behind. The chrome has a gesture indicator already; both
  must read one source or they will disagree.

#### 22. The visit clock

The Workbench counts how long his hand has been up during a visit and shows it as a line that fills.
When it is full it says so once, without sound, and shows the spoken way to do what he is doing.

- **Bound to.** Palm height and engaged time from the hand frames, which are numbers, never an image
  (S9). The desk plane comes from calibration; until one exists, height above the palm's own running
  low.
- **Looks and moves.** A 1-block line up the frame's left edge, filling with seconds the hand is
  raised, full at 90 s (*start*). It drains at twice that rate while the hand is down. When full, a
  9 × 9 glyph (a hand over a down arrow) shows beside it for 3 s in P4, and the sentence for
  whatever is under the ray appears by the reticle. No blink, no sound, nothing on the wrist.
- **Hand and voice.** "How long have I been in here". Key: none.
- **Cost.** Small: a pure function over frames.
- **Risk.** Nagging: one cue per fill, never a dialog, and a setting to turn it off. And it is a
  proxy. Palm height is not shoulder load; Consumed Endurance models the shoulder, and a 2024
  follow-up (NICER) says that model handles light work badly. It should be called time with the hand
  up, not fatigue.

### Voice and hands together

#### 23. Latch on the wake word

Whatever the ray is on when the wake word is heard is bracketed and kept as "this" until the
sentence has been dealt with. The hand can drop as soon as he has said "Jarvis".

- **Bound to.** `voice:wake`, which the JARVIS window already receives (docs/11 § The shape of it);
  the pick at that instant; `voice:heard` and the grammar in `packages/shared/intent.ts`.
- **Looks and moves.** At the wake word, brackets snap round the picked pin in one step, P6, and its
  name is written at the head of the caption before the sentence arrives:
  `[gesture-os.ts] what changed here`. The brackets hold until the reply ends, or 8 s, then lose a
  brightness step a step. With nothing under the ray there are no brackets, "this" means the
  selection, and with neither he says he does not know which.
- **Hand and voice.** Point, say the wake word, lower the hand, finish: "what is this", "who touched
  this", "show me its changes", "no, the next one" (the latch moves to the next nearest pin). The
  mouse's ray latches the same way. Key: none; the selection is the keyboard's "this".
- **Cost.** Small to medium: the latch, and "this" as a slot in the grammar.
- **Risk.** A latch on the wrong thing acts on the wrong thing. That is why the name is written
  before anything happens. A sentence that goes past a view change meets the gate like any other. A
  wake word set off by the television latches a pin and does nothing more.

#### 24. Tours

A question whose answer is several places is answered by going to each in turn, with the hands down:
what is dirty, what changed, who is waiting. A hand on the globe ends the tour where it stands.

- **Bound to.** The lists other proposals make (5, 7, 9, 12, 18), each a list of real paths; the
  focus turn; the feed's hold of 2.5 to 12 s.
- **Looks and moves.** `2 OF 7` top centre at 22 px, over a row of seven dots. Each stop is the
  600 ms turn, then the lens (6) opens by itself, then one short line from JARVIS built by rule:
  "SkynetOS. Fourteen files changed. Branch wave two gesture engine."
- **Hand and voice.** "What is dirty", "next", "back", "stay", "stop". A Grab ends it at once: the
  hand outranks the tour. Keys: `N`, `B`, Esc.
- **Cost.** Medium with its sources. The tour itself is small.
- **Risk.** Speech is slow: seven stops are half a minute. Seven at most, then "and nineteen more";
  a setting for silent tours. A tour and the director both want the camera: the tour takes it and
  says so, `TOUR · LIVE VIEW PAUSED`.

#### 25. The ring, eight fixed directions

The context ring's eight arcs get commands, and each command keeps one compass direction for good,
so choosing becomes a movement he knows rather than a menu he reads (Kurtenbach and Buxton's marking
menus, 1993). An arc that would change anything outside the view is drawn locked.

- **Bound to.** `hologram-control.ts`, where every control has an id and a sentence; the intent bus
  and its gate; the selection's kind, for which arcs are live.
- **Looks and moves.** The eight arcs exist (docs/14, and the still). Proposed places: N LENS, NE
  LINKS, E NEXT, SE HOLD, S CHANGES, SW PATH, W BACK, NW GO TO, which opens one second ring:
  terminal, board, editor, Explorer. Each arc has a 9 × 9 icon and an 11 px word outside it. An arc
  with no meaning for this kind is dotted and cannot be taken, and is never removed, so nothing ever
  shifts. A locked arc carries a 5 × 5 padlock and the word `KEYBOARD`. The sentence that does the
  same thing shows under the readout while the ray is on an arc.
- **Hand and voice.** Inside today's vocabulary: Options opens it; open the hand, Point at an arc,
  Select. Or say the arc's word. Proposed for a test, not assumed: with the fist still closed, move
  it 4 cm (*start*) toward an arc and open the hand to take it; opening it in the middle 2.5 cm
  takes nothing. That changes what a moving fist means and is William's to accept. Keys: `C`, then
  the numpad's eight directions.
- **Cost.** Medium.
- **Risk.** Taking by release would make every Options a possible command, so only view commands
  may be taken that way, and S and SW, where a tired arm drifts, hold view commands only. Every
  target under GO TO is an intent through the gate. Marking menus degrade with depth: one ring, and
  at most one more.

### Onboarding and calibration, as part of the world

#### 26. The reach survey

Calibration done on the wall: with his elbow resting, he points at lit cells until the Workbench has
drawn the patch his hand covers without the arm lifting. That patch is where things are then brought
to, and the run reports his pointing as numbers.

- **Bound to.** Hand frames during the run, and `userData/gesture-calibration.json`, the file
  docs/13 names. Results: the patch in degrees, jitter in millimetres, a throughput in bits a second
  from the standard round-the-circle pointing task (ISO 9241-9), and the range at which the hand is
  seen. The brief's § Calibration wizard was not read; this may repeat it or contradict it.
- **Looks and moves.** Nine cells in a ring and one in the middle light one at a time with a P5
  outline. Holding the ray on one fills it through one, two, three cells in four and then solid over
  800 ms; then a frame of P6 and T2 on the wrist. Visited cells stay at one in four. At the end the
  patch's outline is drawn solid, 1 block, and labelled `REST REACH nn° × nn°`.
- **Hand and voice.** Point, and nothing else: it is the first thing learned. "Start the survey",
  "again", "skip". Under a minute. Keys: Enter accepts each cell for a run without hands, which
  measures nothing and says so.
- **Cost.** Medium.
- **Risk.** Calibrating to a bad posture fixes it in place: the survey begins by asking for the
  elbow down and checks the palm's height before the first cell. One tired evening must not become
  the layout: it offers a re-run when jitter in use differs from the survey's by half (*start*).

#### 27. First visit, and the ghost hand

The first time inside, five steps teach the five gestures on his own files, each ending when he has
done the thing. At any time "show me select" draws the gesture as a hand of lines beside his own
tracked hand, so the difference is visible.

- **Bound to.** His atlas and boards: the steps are computed, so "the brightest patch is SkynetOS"
  is true or is not said. `readHand` in `packages/shared/hand-vocab.ts` for what the classifier
  sees and why it refuses. For the ghost, his own good recordings (they exist as numbers under
  `%APPDATA%\SkynetOS\gesture\sessions\`), not an invented animation.
  `packages/shared/gesture-os-show-hand.ts` exists and was not read.
- **Looks and moves.** One line top centre at 22 px, the target marked as the thread marks it (1). A
  step done: a frame of P6 on the target, T2, the next line. Point at the brightest patch; Select a
  pin; Options, read, open the hand; Grab until a named second place is centred; Zoom out and back;
  then "say: Jarvis, what is this". The ghost: two hands of lines 60 blocks tall, 1-block bones and
  3-block joints; the recording in P3, looping at its own speed with 400 ms held on the last pose;
  his in P5, live, with any finger that is off in P6; and under his, the classifier's own reading:
  `SELECT 0.41 · NEEDS 0.50 · FINGERS NOT TOGETHER`.
- **Hand and voice.** The five gestures. "Skip", "show me select", "enough". Keys: each step has a
  key that does the same and counts.
- **Cost.** Medium.
- **Risk.** A lesson that cannot be finished on a day of poor tracking is a trap: "skip" always
  works and it never runs again unasked. The ghost draws landmarks, which are numbers, and stores
  nothing, so S9 holds. Where no good recording exists for a gesture it says so and plays nothing.

### Connections to the board, the console, mail and the schedule

#### 28. Board beacons

A board node that points at a path stands at that path's place on the wall with its designator, so
the board and the globe are two views of the same things. Each can send him to the other.

- **Bound to.** `board/*.json` nodes with a `path`, `cwd` or `glob`; `target-resolver.ts` for the
  resolved path; live state where the board has it, known here by file name: a service up or down
  (`service-runner.ts`), an artifact's newest file (`artifacts.ts`), a task's next run
  (`scheduler.ts`).
- **Looks and moves.** The kind's icon (§ 3) on a 1-block mast 6 blocks tall, with the designator at
  11 px: `S1`, `U4`. Room colour is not used: inside the globe there are only the blues, and the
  room is named in the readout. A running service: the mast's top block blinks once a second. A
  target that does not resolve: the icon's outline is dotted and the readout says
  `TARGET NOT FOUND`, the board's own words.
- **Hand and voice.** Options, GO TO, BOARD brings the board window forward on that node. "Show U4",
  "show this on the board". Key: `B`.
- **Cost.** Medium.
- **Risk.** A node no agent has touched has no place (finding 1). Giving it one means the board
  feeds the atlas, which changes what the map is: question 3, and a line in DECISIONS. From the
  globe, starting a service is an intent through the gate; stopping one kills a process tree and is
  locked.

#### 29. The horizon band

A thin band at the bottom of the view carries the next twelve hours: calendar blocks, scheduled
runs, and now. It answers "how long have I got" without leaving.

- **Bound to.** `schedule/calendar.json` through `services/schedule-feed.ts`, which pushes
  `schedule:calendar` to the board window; pushing it to the JARVIS window too is new. Next runs of
  `task.scheduled` nodes from `scheduler.ts`.
- **Looks and moves.** Twelve hours across the view's width, 4 blocks tall, on the lower frame. Hour
  ticks 2 blocks tall, every third labelled at 11 px. A block of time is a filled pad in P3 with its
  first word when it is at least 44 px wide. A scheduled run is a 5 × 5 diamond. NOW is a 1-block P6
  line at the left end. A pad that starts within ten minutes blinks once a second. No calendar file:
  the band reads `NO CALENDAR`.
- **Hand and voice.** Point at a pad for its title and times. "What is next", "how long until the
  shift". Wrist: M4 ten minutes before, only if he asks for it. Key: `K`.
- **Cost.** Small to medium.
- **Risk.** Calendar titles on a streamed screen: in stream mode a pad carries its category mark
  only. The feed does not expand repeating events (docs/03), so one can be missing and the band
  cannot know; it says where it reads from: `PBS · EXPORT · ICAL, NO REPEATS`.

#### 30. Doors

Three small marks at the frame's lower right, one for each other surface of the program: the
mailbox, the mail hub, the console. Each shows a count and nothing else, and selecting one brings
that window forward.

- **Bound to.** The mailbox (`services/mailbox.ts`): message files between the Face and the Hands,
  so a count of those waiting is certain. The mail hub (docs/10): not read; an unread count is
  assumed and unknown. The console: not in this tree (finding 7); nothing to bind.
- **Looks and moves.** 9 × 9 icons, each with a count at 11 px. A count that has risen since he
  looked takes the upper-left corner tick. Zero: the icon in P2. Unknown: the icon dotted and no
  number.
- **Hand and voice.** Point for a breakdown. Select, or "open the mailbox". "Any mail". Keys: `M`.
- **Cost.** Small for the mailbox. Unknown for the other two.
- **Risk.** No subject and no sender is ever drawn. The console's door should not be drawn until the
  console exists here: a door to nothing is a mock, which prime directive 1 forbids.

---

## 3. Icons and signs: a direction

A teammate is drawing a first set now. This is the shape that set should be able to grow into
without being redrawn.

### Principles

1. **One bit.** An icon is lit and unlit pixels, written as rows of text like the chrome's (docs/02
   § Chrome icons). It has no colour of its own; the scene gives it a brightness step. The same rows
   serve the overlay, as whole-pixel rectangles, and the intensity pass.
2. **Three nested squares.** A **slot** of 11 × 11, a **cell** of 9 × 9 inside it, a **glyph** of
   5 × 5 inside that, one pixel between each. The cell's outline says the class. The glyph says the
   type. The slot's outer ring belongs to state. 11 is the text row, so an icon sits in a line of
   type with nothing to adjust, and 9 × 9 is the chrome's grid, so the rules of `test/icons.test.ts`
   (9 × 9, five lit pixels at least, no two alike) carry over to the cell.
3. **Class by outline, so it survives distance.** Four outlines, each readable with nothing inside
   it: a **sheet** with a cut corner is a file; a **tabbed box** is a place that holds things; a
   **disc** is a drive, a world of its own; an **open ring** is something alive. Kare's first
   Macintosh icons and the 1974 AIGA symbol signs work the same way: the outline carries the
   meaning and the inside refines it.
4. **State never redraws the glyph.** State is the slot's ring, the way the outline is drawn, and
   brightness. So any icon can be in any state, and a new file type costs one 5 × 5 glyph.
5. **Whole scales only.** An icon is drawn at 1 or 2 blocks a pixel, never between. What changes
   with distance and crowding is which of four levels is drawn: a **dot** (a disc, its age in its
   fill), a **mark** (the bare outline at 5 × 5), an **icon**, an **icon with its name**.
6. **A letter is a fallback, not an icon.** In the outside still the orbit's tiles carry one letter
   each (D, M, X, C, V, F, I). Letters collide and say nothing at the size of a mark. Keep them for
   a kind that has no glyph yet, the way a missing sprite is a labelled rectangle.
7. **One vocabulary for the map**, Lynch's five (1960): a country is a district, its border an
   edge, the thread a path, a session orb a node, a board beacon a landmark. Anything drawn on the
   wall should be one of the five.

### How state is shown

| State | Drawn as | From |
|---|---|---|
| Age | The whole icon's brightness: P5 within the hour, P4 today, P3 this week, P2 older. Inside only; outside, brightness already means near and far. A dot uses its fill (proposal 4) | `lastSeen`, mtime |
| Changed since he looked | Corner tick, upper left of the slot: (0,0) (1,0) (0,1) | proposal 18 |
| Held | Corner tick, upper right: (10,0) (9,0) (10,1) | proposal 13 |
| Uncommitted | Corner tick, lower right: (10,10) (9,10) (10,9) | a git reader |
| Being written now | A gap two pixels long runs clockwise round the cell's outline, a pixel a step | the feed's focus |
| Missing: the path no longer resolves | The outline dotted, every second pixel; no glyph | a stat, when in view |
| Contents not shown | The glyph replaced by one bar across the middle | trusted roots, stream mode |
| Secret | The glyph's square filled solid | `isSecretPath` |
| Not read | The glyph replaced by its centre pixel | — |
| Selected, or under the ray | The scene's own rings (docs/14), never the icon | — |

Missing deserves its own line. The atlas remembers a path for good, so a deleted file keeps its
place. By prime directive 1 it must show broken. Whether anything checks today was not checked.

### Ten worked cells

`#` is lit. Each is the 9 × 9 cell; the slot's ring is not shown. The eight kinds in `HoloKind` are
doc, code, model, folder, exe, image, video and other.

```
document     code         image        program
#######..    #######..    #######..    #######..
#......#.    #......#.    #......#.    #......#.
#.#####.#    #.......#    #....#..#    #.#.....#
#.......#    #..#.#..#    #.......#    #.###...#
#.#####.#    #.#...#.#    #...#...#    #.#####.#
#.......#    #..#.#..#    #..#.#..#    #.###...#
#.###...#    #.......#    #.#...#.#    #.#.....#
#.......#    #.......#    #.......#    #.......#
#########    #########    #########    #########
```

The sheet: top edge seven pixels, the corner cut by one diagonal step, then full height and width.
Document: two full lines and a short one. Code: two angle brackets facing apart. Image: a sun over a
peak. Program: a filled triangle pointing right. Not drawn here, same sheet: video is a row of three
sprocket holes above and below a three-pixel bar; model is a hollow diamond; other is a hollow 3 × 3
square.

```
folder       repository   drive, 3/5   session
####.....    ####.....    ..#####..    ..###....
#...#....    #...#....    .#.....#.    .#.......
#....####    #....####    #.......#    #.#.#.#.#
#.......#    #.#...#.#    #.......#    #..###..#
#.......#    #.#..#..#    #.#####.#    #.##.##.#
#.......#    #.###...#    #.#####.#    #..#.#..#
#.......#    #.#.....#    #.#####.#    #.#...#.#
#.......#    #.......#    .#.....#.    .#.....#.
#########    #########    ..#####..    ..#####..
```

Folder: a tab four pixels wide on the upper left, then the box. Repository: the folder, with a trunk
on the left and one branch leaving it up and to the right. Drive: a disc whose five inner rows fill
from the bottom, one row for each fifth of the volume in use, rounded up, from the free space
`services/hardware.ts` already reads. Session: the disc with three pixels missing at the upper right
(a closed ring is an ended session) and, inside, that session's hallmark: five rows of five, columns
one and two mirrored into five and four. The one shown is an example.

```
missing      not shown
#.#.#.#..    #######..
.......#.    #......#.
#........    #.......#
........#    #.......#
#........    #.#####.#
........#    #.......#
#........    #.......#
........#    #.......#
#.#.#.#.#    #########
```

### Signs for places

A place's sign is a **plate**: icon, two pixels, name, then state, over a rule.

| Level | Name | Rule under it | Icon |
|---|---|---|---|
| Drive | 22 px | Two rules, 1 block each, 1 block apart | Disc, filled by use |
| Repository | 11 px | One rule, with a 3 × 3 block at its left end | Repository |
| Folder | 11 px | One rule | Folder |
| File | 11 px | None | Its kind |

- **Level is size and rule count. State is how the rule is drawn**: solid when the tree is clean; 3
  blocks of 50 % dither for uncommitted work; dotted when not read. A plain folder's rule is always
  solid.
- **Borders** are solid and never carry state: 2 blocks between top-level places, 1 block inside
  one (the brief's two weights).
- **A name that does not fit** wraps at spaces, after hyphens and at camelCase, as a designator
  does (docs/02); then it is cut and the readout has the rest. The type is never shrunk.
- **A board node's designator leads its name**, `S1 TRUTH QUEST RETRO`, because that is how he
  refers to it when talking to an agent.
- **Which level shows** is proposal 3's rule: by the sphere's radius and nearness to the ray, never
  by scaling.

---

## 4. Sound and the wrist

### What the wrist is for

Two different jobs, and they should not be confused.

- **Feels** confirm his own action. He knows what he just did, so a feel has to be felt, not
  recognised. They are short and single.
- **Messages** tell him something he did not cause. A message has to be recognised with his eyes
  elsewhere, so each has its own rhythm. Rhythm is the property people identify best in a
  vibration: 93 % correct against 80 % for texture in Brown, Brewster and Purchase's 2005 study. No
  two messages here differ only in strength.

All figures are *start*. The watch is on the right wrist, the pointing hand (docs/13).

| | Event | Pattern, in ms | On the watch today |
|---|---|---|---|
| **T1 detent** | The ray takes a new pin (20) | 12 on, low strength | tick |
| **T2 take** | A Select lands; an arc is taken; a survey cell fills; replay returns to now | 25 on, high strength | tick |
| **T3 refuse** | Select on nothing; a locked arc; a press S6 vetoes | 20 on, 70 off, 20 on | double |
| **T4 limit** | The radius reaches 0.72 or 2.5; a hand is lost mid-Grab and the globe is let go | 120 on, middle strength | long |
| **M1 waiting** | A session is blocked on a permission request (10) | 180 on, 120 off, 40 on, 80 off, 40 on | new |
| **M2 attention** | A collision (12); a failed run he asked to hear about (17) | 40 on, 80 off, 40 on, 80 off, 40 on | new |
| **M3 done** | A session he is filtered to ends its turn (`Stop`) | 40 on, 100 off, 180 on | new |
| **M4 soon** | A calendar block starts in ten minutes (29), if asked for | 150 on, 150 off, 150 on | new |

By feel alone the four messages are: long, short, short; three shorts; short, long; two longs.

- **Messages should be played by the watch, each as one new pattern id.** A rhythm sent as separate
  datagrams from the PC would be smeared by the network, and rhythm is the whole message. That is a
  change to Contract B and to `watch/README.md`.
- **Limits.** One message every 2 s at most; a message outranks a feel; nothing repeats more than
  once. Whether the Watch 7's motor renders a 12 ms pulse as a tick at all is not measured;
  Android's guidance notes that pulses under about 20 ms behave differently, and warns against long,
  buzzy vibration in general.
- **Battery.** The watch reports it once a second. Under 15 % detents stop and messages stay.
- **No watch** is a valid mode (S11). Every feel has a visible twin in its proposal, and the daemon
  ignores a tick with no watch.
- **The test that would prove it**: forty trials in random order, at the desk, half of them while
  typing; he names each message. Pass at nine in ten.

### Sound

Off by default, as docs/03 has audio. Synthesised in the page as square and triangle waves, so there
is nothing to license or bake. No reverb and no fade longer than 10 ms, which is the audible form of
binary alpha. Each sound is its wrist pattern's rhythm, so the two are learned once (the idea of an
earcon: Blattner, Sumikawa and Greenberg, 1989). Whether the JARVIS window plays any sound of its
own today besides speech was not checked.

| Sound | When | What |
|---|---|---|
| Through the glass | The eye crosses the surface, in or out | One 40 ms click |
| Take | A Select lands, only when no watch is linked | One 20 ms tick, 1.2 kHz |
| Refuse | As T3, only when no watch is linked | Two 30 ms ticks at 200 Hz, 70 ms apart |
| Waiting | As M1 | M1's rhythm on one note, 520 Hz |
| Attention | As M2 | M2's rhythm at 330 Hz |
| Done | As M3 | M3's rhythm, 440 Hz then 660 Hz |

### What stays silent, on both

- **Everything, while the microphone is open or JARVIS is speaking.** A tone into an open capture
  degrades the sentence being heard. A message that falls in that window waits for its end.
- **Hover, turning, resizing.** Too frequent; the detent on the wrist is the only exception.
- **An agent's ordinary reads and writes.** The picture is enough, and a tick per tool call is a
  noise he would switch off within the hour.
- **The lens, since you left, tours, constructs arriving.** He is already looking at them.
- **The visit clock's cue.** A rest reminder that buzzes is a nag.
- **Mail counts, and the calendar unless asked for.** The Workbench is not a notification centre.
- **A passed systems check.** Only a failure is news, and it is in the frame.

---

## 5. What to build next, and what to refuse

### Top eight

Ordered so that each is useful on the day it lands with nothing after it. None waits for live hands:
each works with the mouse's ray, the keyboard and the voice that exist.

1. **The lens (6).** Makes every pin readable where he is looking, and gives everything built later
   a way to be asked "what is this".
2. **Age in the fill (4).** One look says where work has been; the data is already in the scene.
3. **Bring, the thread, and stations (1).** Getting anywhere by voice with the hand down, on the
   focus turn that exists.
4. **Latch on the wake word (23).** Joins the ray and the voice into one tool, and is the largest
   single cut in arm time.
5. **Session orbs and hallmarks (9).** The first thing the Workbench shows that no other window
   does: which agent is where.
6. **Since you left (18).** The reason to go inside every morning; it needs the reader of past
   transcripts, which replay will use too.
7. **The hook endpoint, with the waiting mark (10).** The single event most worth knowing about,
   shown and never answered; the endpoint also makes every tendril arrive on time.
8. **The ring, eight fixed directions (25).** Gives a selection something to do, starting with view
   commands and GO TO TERMINAL.

When live hands arrive: the frame (21) and snap and detent (20) first, because they are what make a
hand trustworthy, then the reach survey (26).

### Tempting, and refused

| Idea | Why not |
|---|---|
| A gesture, a nod or a tap that approves a permission prompt or confirms a destructive action | Safety: S6. A hand in the air twitches. Approval stays on the keyboard, in the terminal |
| Throwing a file away, or dragging a pin to move the file on disk | Safety: destruction by a gesture, and a tremor becomes a moved file. It also teaches that a Grab on the globe might move real things |
| Rearranging the globe by hand | A file's place is a function of its path, so every window, restart and agent agrees. Hand placement adds state that can be lost and a drag that looks like moving the file. Stations give him places of his own without moving anything |
| An air keyboard, or writing letters in the air | Too tiring, and voice exists. Text entry is the worst case for a raised arm |
| Flying through a city of code in first person | Too tiring: steering needs the arm up all the time. The Workbench's point is that he stays put and the world comes to him |
| Ambient particles, "data rain", activity that stands for nothing | Not bound to real data. Prime directive 1. The existing wisps are bound to audio levels; nothing new may be bound to nothing |
| Red for failure, green for pass, room colours inside the globe | Style-breaking: seven colours. State is shape, fill, brightness and motion |
| Glow, bloom, depth of field, motion blur, text that scales smoothly | Style-breaking: docs/02's anti-mush rules, each of them |
| Hold still to open or launch | Safety and feel: a dwell that acts fires by accident. Holding still only reveals |
| JARVIS narrating what an agent is "thinking" or "trying to do", written by a model | It can mislead: a guess delivered as a fact, in a confident voice. Spoken lines are built by rule from counted events |
| A hum per agent, or music that follows activity | Tiring within the hour, and it plays into a microphone that is listening for a wake word |
| Rotating a model, or pulling a window wider, with two hands | Two hands already mean Zoom, and two raised arms tire twice as fast |

---

## 6. Questions only William can answer

1. **What is a visit for?** If the first ten seconds inside could answer one question only, is it
   "what changed", "who needs me", or "where is that file"? It decides whether since you left, the
   waiting mark or bring is built first, and what the way in is spent on.
2. **How far may a hand and a sentence go without the keyboard?** S6 settles approval and
   destruction. It does not settle bringing a terminal to the front, opening a file in its editor,
   starting a service, or sending a written prompt to an agent on a spoken "send". Each needs his
   yes or no. So does the moving fist of proposal 25.
3. **Whose map is it?** Today a file has a place only once an agent has touched it. Should his own
   edits and the board's nodes give files places too? That makes the globe a map of his machine
   rather than of his agents, and fills 4,096 slots much sooner.
4. **Where does his right elbow rest when he points, and how long is a good visit?** Desk edge,
   chair arm, or nowhere; thirty seconds or five minutes. The interaction box, the rest patch and
   the visit clock all follow from the answer, and only he can feel it.
5. **Sound and the wrist.** Is the microphone ever live for a stream while he works? Does he want
   any sound from the Workbench besides JARVIS's voice? And may the watch tick for a waiting agent
   when he is not in the Workbench at all?

---

## Sources

Looked up on 2026-11-30, from abstracts and publishers' pages, not the full papers:

- Hincapié-Ramos, Guo, Moghadasian, Irani. "Consumed Endurance: a metric to quantify arm fatigue of
  mid-air interactions." CHI 2014.
  <https://hci.cs.umanitoba.ca/publications/details/consumed-endurance-a-metric-to-quantify-arm-fatigue-of-mid-air-interactions>.
  The 2024 follow-up, NICER: <https://arxiv.org/html/2406.08875v1>.
- Liu, Nancel, Vogel. "Gunslinger: subtle arms-down mid-air interaction." UIST 2015.
  <https://www.lri.fr/~anab/teaching/evaluation/papers/gunslinger.pdf>. Pointing with the arms down
  works; the reason a resting elbow is designed for here.
- Apple. Human Interface Guidelines, Designing for visionOS.
  <https://developer.apple.com/design/human-interface-guidelines/designing-for-visionos>.
- Baudisch, Rosenholtz. "Halo: a technique for visualizing off-screen objects." CHI 2003, 481–488.
  <https://bibtex.github.io/CHI-2003-BaudischR.html>.
- Kurtenbach, Buxton. "The limits of expert performance using hierarchic marking menus."
  INTERCHI 1993. <https://www.billbuxton.com/MMExpert.html>.
- Brown, Brewster, Purchase. "A first investigation into the effectiveness of Tactons." World
  Haptics 2005. <https://core.ac.uk/download/1393758.pdf>. And Brewster, Brown. "Tactons: structured
  tactile messages for non-visual information display." AUIC 2004.
- Android. Haptics design principles.
  <https://developer.android.com/develop/ui/views/haptics/haptics-principles>. Haptics UX design.
  <https://source.android.com/docs/core/interaction/haptics/haptics-ux-design>.
- Fagerholt, Lorentzon. "Beyond the HUD: user interfaces for increased player immersion in FPS
  games." Chalmers, 2009. <https://publications.lib.chalmers.se/records/fulltext/111921.pdf>.
- Ignacio. "Crafting Destruction: the evolution of the Dead Space user interface." GDC 2013.
  <https://gdcvault.com/play/1018819/Crafting-Destruction-The-Evolution-of>.

Cited from memory and not looked up today; check before quoting further:

- Bolt. "Put-that-there: voice and gesture at the graphics interface." SIGGRAPH 1980.
- Robertson and others. "Data Mountain: using spatial memory for document management." UIST 1998.
- Grossman, Balakrishnan. "The bubble cursor." CHI 2005.
- Jacob. "What you look at is what you get." CHI 1990. The Midas touch problem.
- Zimmermann, Weißgerber, Diehl, Zeller. "Mining version histories to guide software changes."
  ICSE 2004.
- Blattner, Sumikawa, Greenberg. "Earcons and icons: their structure and common design principles."
  Human-Computer Interaction 4, 1989.
- Lynch. The Image of the City. MIT Press, 1960.
- Kare's icons for the first Macintosh (1984); the AIGA and US Department of Transportation symbol
  signs (1974).
- ISO 9241-9, the multi-directional pointing task and its throughput measure.
- Retro Studios. Metroid Prime (2002): the scan visor, behind the lens. Gource
  (<https://gource.io>), behind replay.
