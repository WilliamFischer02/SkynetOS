## Session 2026-12-05 evening (laptop WF_LaptopMain, William by console): THE LINK built (M16), never run between the two machines

**State.** docs/15-LINK.md is the design and is normative with docs/07 § The link. Built on the
laptop, typechecked clean, unit tested. **Nothing was launched** (the session's shell was elevated,
and SkynetOS is never started elevated) and **the two machines have never been linked**. The laptop
was already level with origin/main (`79ba883`, nothing to port by hand: the PC's work of the day was
in git) and `npm ls` reported nothing missing.

**What it is.** The PC is the primary (the globe); the laptop is its satellite (the moon). The laptop
dials the PC's docs/08 bridge, shows the PC's console in a contained window, takes two kinds of job
from the PC (`task`: one of the laptop's own scheduled tasks by key; `tests`: vitest shards in its
own checkout at the same clean commit), and reports its load every 5 s. One clock while linked: each
due slot goes through `taskGate`. A scheduled task may say `machine: primary | satellite | auto`.
JARVIS' globe draws the other machine and a ribbon to it.

**Done on this laptop, outside the repo.** `%APPDATA%SkynetOSsettings.json` now has
`"link": { "role": "satellite", "primaryUrl": "<the PC's tailnet address>", "wslRunner": true }`
(the file as it was: `settings.json.before-link-2026-12-05` beside it). So this laptop is a satellite
from its next launch, unpaired until William types a code.

**William's steps (docs/15 § Setting it up). The order matters.**
1. PC: `git pull`, `npm install`, quit and relaunch SkynetOS.
2. Laptop, ordinary terminal: `npm run boot`. The LINK window opens.
3. PC: LOOK → SYSTEM → REMOTE → PAIR A DEVICE. Laptop: type the code, PAIR WITH THE PC.
4. The PC's console opens on the laptop; the laptop is the moon on the PC's globe.
A laptop paired with a PC still on the old code is a plain device and shows `old`: REVOKE it on the
PC and pair again.

**Mid-flight / next.**
- Everything in docs/15 § What is not proven: the real link, every window, the globe on a GPU, a
  timed split test run, `safeStorage` on this laptop.
- docs/15 § Later: laptop-run agents in the PC's console (needs the console's rules re-read, not a
  transport); hold a quit while this machine's runner is `busy`; more than one satellite.
- `loadout/prompts/ci-wsl.md` still says the runners are on the desktop only. True until the laptop
  gets an org runner (docs/guides/two-machine-ci.md § 4); its one repo runner is FormatPhantom's.

**Landmines.**
- **Anything that fires a `task.scheduled` node must ask `taskGate`** (scheduler.ts does, for the
  clock and for RUN NOW). A new path that skips it brings back the double run.
- **The laptop never runs the PC's tasks**, linked or not. A task meant for the laptop needs
  `machine: satellite` (or `auto`) and must exist on the laptop's own board under the same key.
- **A refused token is never retried**, on purpose: a retry loop trips the PC's lockout and turns
  remote off for every device. `REFUSED` on the LINK panel means pair again.
- **The PC window is the only window that loads from the network.** Its session's allow rule is
  `linkPageMayLoad`; do not give that window a preload, and do not loosen the default session.
- **Closing SkynetOS on the laptop while its runner is BUSY kills that CI job** about 15 s later
  (the WSL hold ends with the app).
- Guard tests that had to be told: `test/armed-confirm.test.ts` (six new channels, the gate's call
  count), `test/review4-senders.test.ts` (two new services faked, one new window file, who may call
  `link:*`). A new `link:*` channel needs both.

## Session 2026-12-05 (U2 agent SkynetOS, William present by console): eleven features built, none seen live

**State.** Everything below is built, typechecked clean (`npm run typecheck` 0 errors) and unit tested,
and the production bundle compiles (`npx electron-vite build --outDir <scratch>`: main, preload,
renderer, exit 0; the real `out/` was left alone because his copy runs from it). **Nothing was
launched, nothing committed.** `npm run verify` is RED only in timing and memory floors (docs/06
Known issues item 30, extended today: 26 then 14 failures in `review3-*`, `review4-*`, and once
`workbench-cards`' heap test; each file alone passes, 113/113 and 22/22). His running copy (electron
pid 10484, started 13:20:57 by the desktop shortcut) predates all of it: **a full quit and relaunch
is needed** (main, preload and renderer all changed); the speech server is SkynetOS's child and
restarts with it.

**Built today** (reasons and rejections: the 2026-12-05 entries at the end of docs/DECISIONS.md):
- **Console.** Worker bots for subagents and a test-run mark on tabs (`ui/console/workers.tsx`).
  PR · CI is no longer a view: a right-edge CI rail that tucks (`ui/console/ci-rail.tsx`) plus the
  per-repo queue. The vault's dot cloud under CHAT (`vault-matrix.tsx`, channel `console:vault`).
  A JARVIS VOICE entry in the rail, read-only (`jarvis-pane.tsx`, `console:jarvis`, console only).
  The `ci-wsl` loadout pack: self-hosted runners first, never GitHub-hosted in a private repo
  without asking, never self-hosted on a public repo.
- **Vault linking** (`packages/shared/vault-links.ts`, `src/main/services/vault-links.ts`; LINK NOTES
  in the vault cloud's header, console window only, never remote or agent). Preview, APPLY, UNDO
  LAST RUN, each write asked in the themed window. A `[!related]+` block of 5 to 10 topics by
  importance (visits, recency, backlinks), plus at most 5 links in the text. Read-only dry run on
  his vault: 191 notes to write, 1,127 topics, caps 5 to 7 only (visits not yet counted here).
  **Never applied to his vault. He presses APPLY himself.** Refused while Obsidian runs on this PC.
- **JARVIS window.** A dot matrix of the focused agent's, repo's or vault's markdown in the bottom
  right (`hologram/matrix-front.ts`, channel `vault:matrix`, board and JARVIS windows only). Inside
  the Workbench it and a voice globe are pinned to the view (`packages/shared/workbench-hud.ts`).
  Globe islands, bridges and ocean (`packages/shared/workbench-islands.ts`, `hologram/islands-layer.ts`,
  `services/globe-relations.ts`, event `hologram:relations`). Six satellite inks, trail length by
  crowd (`satelliteTrail`), planets draw a full track. **No shader has been compiled on a real GPU;
  docs/14 § Proof's rest picture will differ at trail, track and island pixels (re-baseline).**
- **JARVIS sight and voice.** AGENTS and TODAY blocks in its context, and it no longer promises what
  it cannot do (`packages/shared/jarvis-sight.ts`; brief `codex/briefs/jarvis-voice-limits.md`).
  Pronunciation by respelling and his lexicon at `%APPDATA%/SkynetOS/voice/lexicon.json`
  (`pronounce.ts`); cadence by phrases with real pauses (`cadence.ts`); server fields `speed` and
  `style`, `MAX_CHARS` 800. `normaliseProfile` no longer drops his `finetune` block. **Not heard.**
- **Gesture.** Every pause he did not ask for carries `pausedBy`, shown on the panel and indicator and
  logged to `userData/gesture/gesture-os.log`. ARM opens the Workbench (4 s fallback to arming the
  desktop); a trusted OUT, Esc or F11 arms the desktop through every check; words go through the
  show-hand wait. The slow click was not found in the code (0 to 19 ms on replays); the 250 ms gate
  for a folding fist was kept.

**After his first restart (15:20), two fixes from what he saw, built and not yet seen:** the chrome
inside the Workbench keeps its own areas (`hudReserve` / `--hud-reserve`, the readout's width, the
one-row gesture indicator; DECISIONS "each piece of the chrome keeps its own area"); and ONE LAND:
the world map's folders, cut into islands with bridges, on the outside of the globe in the normal
view and the inside in the Workbench (`workbench-land.ts`, `land-layer.ts`; the pin-only islands
are removed; main now sends the map while the JARVIS window is open). Typecheck 0; every test file
passes (5,817 + the 19 review files alone, 487); production build compiles. Needs a second restart.
Two small fixes beside them: roadmap 26 (FableCores draws `UNKNOWN` and the error when its first
read fails; `test/fable-cores-view.test.ts`), and the console's 1 s tab clock now sleeps while the
window is hidden (`startVisibleInterval` in ConsoleApp.tsx; display only). And the dot matrix
clarity pass (DECISIONS "the dot matrix's clarity"): depth dimming front and back, faint smaller
unconnected and exterior dots, a log size scale up to 9 px; in vault-raster.ts, so the console,
the JARVIS corner and the HUD all have it. His vault has no counts yet, so its dots stay 1 px
until SkynetOS has watched it. Committed and pushed 2026-12-05 at his word (`7a714c1`, `1bcce89`;
the repo is PUBLIC). CI on main had been red since 2026-12-01 in `review3-claims` F4 (6 tests):
the runner's temp folder is `C:\Users\RUNNER~1\...`, an 8.3 short name the service resolves to its
long name; reproduced here with a short-name TMP, fixed in the test with `realpathSync.native` as
review 4 already does (26 of 26 both ways). The laptop needs `git pull` and `npm install`.

**For William after the restart, in order:** listen to JARVIS (names, pauses, whether a question
rises); press ARM and see the Workbench open, then leave by OUT and see the cursor arm; look at the
matrix in the JARVIS window's corner and the islands on the globe; in the console, LINK NOTES,
read the preview, then APPLY with Obsidian closed if he likes it (UNDO LAST RUN is there). Optional:
a 30 s `tools/gesture-live.py 30 --record` of real two-finger taps, with gestures switched OFF.

**Open, his to decide:** migrate the 4 private org repos still on GitHub-hosted runners (via their
agents); what "admin" means for JARVIS-CHESS; Z:/dev in devRoots; a serial pool for the `review*`
tests (item 30); commit (nothing is committed; standing permission exists for ordinary commits).
**Not done:** the cost check in the `watch-ci` and `ship-a-pr` skills (the auto-mode classifier gave
no verdict; not retried).

**Landmines, new.** `hologram:relations` (an event) and `vault:matrix` (a channel, in
`ARMED_EXEMPT`) are new; the tests that count channels, callers and events pass with them.
The icon sprite's fragment now writes grey (`scene.ts`) so it is never read as an ink: any new
writer into the intensity pass must keep red at or below green and blue. Vault linking keeps its
run records (before copies, hashes, caps) under `userData/vault-links/`: deleting them loses undo.
A world-layer label that falls in the HUD's corner sits under the matrix.

## Morning maintenance 2026-12-05

The MORNING MAINTENANCE task for the 08:00 slot. The session's `claude` process started 09:58 by
the process list, and the first verify at 10:01, while OBS had been live since 09:57 (the Saturday
morning cast on his card). Unattended, per `codex/briefs/morning-maintenance.md`. Nothing committed,
nothing deleted, no board file touched, no dependency added, no code touched. No mail on `to-hands`,
no `codex/face-brief.md` on disk. Stopped at the brief's first gate.

**Verify on arrival: RED.** 263 files: 259 passed, 3 failed, 1 skipped; 5,892 tests: 5,885 passed,
4 failed, 3 skipped; exit 1. The four: `test/review3-hooks.test.ts:262` (pipelined flood sent 500,
wants > 1000), `test/review4-hooks.test.ts:311` and `:396` (real hooks through a sustained flood:
19 and 10, want ≥ 20), `test/review3-typing.test.ts:502` (`TYPED, NOT SENT` where `ok: true` was
expected: the late-look rule). **The three files alone: 71 of 71, green, 23 s.** So it is load, not
a regression: the floors are throughput and timing, OBS was streaming, five other `claude` sessions
were up, a `python` process had 110,000 CPU-seconds, CPU read 39 % at the sample. Same shape as the
`watch-plan` / `workbench-orbits` landmine. Logged as docs/06 "Known issues" **item 30**, with the
three choices (load-aware floor, a serial pool for the review files, or verify wants a quiet
machine), all William's: never loosen a review's test unattended.

**Not done, by the brief's rule (red verify = the only job):** no improvements, no roadmap step.
The full verify was **not re-run** during the stream; it takes every core for 45 s. His to run after
13:00, or tomorrow's 08:00 run does it.

**Found in the survey before the verify came back, left alone, for tomorrow's run:**
- **Roadmap merge note corrected (the one roadmap edit):** `CommandPalette.tsx:166` is no longer a
  bare `.then`; `c03f43a` made it `void sleepNow(s.toast)` (import line 10, call line 167). The
  laptop's item 25 is closed on all five sites; the landmine line in the 2026-11-30 block below is
  stale on that point.
- **Laptop's item 26 is still open and is the smallest roadmap step going:** `FableCores.tsx:85`
  `if (!status) return null;` throws away the `note` the catch sets when the FIRST `models:status`
  read rejects. Draw `note` in a `cores offline` box when `status` is null and `note` is set, about
  six lines; renderer, so no test (item 10).
- **`codex/index.md` is 160 lines against its 150 and lists two files twice:**
  `projects/galactic-immersion-mod.md` at lines 83 (PC, 2026-11-05) and 92 (laptop, 2026-11-28),
  with states that disagree; `projects/jamcrammer.md` at 78 (GoobOS) and 132 (Personal tooling).
  Each file's merged frontmatter already carries both machines' write-ups. One line each, in the
  first position, with the frontmatter's status, takes the index to about 151. Codex edit, no code.
- Display clocks that tick while hidden, not on `useVisibleInterval`: `RemotePanel.tsx:36` (1 s,
  only while a pairing code is shown), `ConsoleApp.tsx:122` (1 s, always), `TurnStrip.tsx:52`
  (500 ms, only while timed). Cheap; the console's is the one that always runs.

---

## Session (2026-12-01 afternoon, U3 JARVIS-PRIME, William present, stream at 20:00): StreamTools built and started

**Read first:** `codex/projects/streamtools.md` (state, decisions, landmines) and `C:/dev/StreamTools/SPEC.md` (the contract). Not SkynetOS code: a new repo at `C:/dev/StreamTools`, git initialised, **nothing committed, no remote**.

- **What exists.** `StreamTools.exe` (tray launcher, C#, built with the Windows csc) starts the hub `node hub/server.js` on 127.0.0.1:8790 and opens the app window. Six modules: modes, footage, vod, clipper, react, calibrate; an app shell in `ui/`. Zero dependencies. `npm test`: 179 pass.
- **How it was built.** PM wrote the core (hub, OBS client, HTTP, launcher) and `SPEC.md`, then seven Opus agents by file ownership. A user interrupt stopped all of them 25 minutes in; they cannot be resumed, so seven fresh agents finished from the files on disk. Each report was checked by re-running its tests here.
- **Proven live at 16:42:** obs-websocket auth to his OBS 33; the Stream-mode switch (relay 8791 and ChessOverlay 8765 started by the hub, OBS maximised on the middle monitor, Stream Manager top and Spotify bottom of the vertical monitor, Streamer.bot minimised); Streamer.bot chat feed connected; services survive a hub restart; calibrate found mic `AT2020 [MICROPHONE]`, `SPOTIFY AUDIO`, `GAME AUDIO`, `a6300 [WEBCAM]`.
- **Fixed after the first live run:** Streamer.bot draws its window after the 15 s wait, so a 90 s late-window watch now minimises it; the Stream Manager window is titled "Twitch", so placed windows are remembered by handle for Arrange and the next switch (`hub/modules/modes/index.js`, `state/modes.json` `windows`).
- **Not yet run against the real thing:** a calibration run, a recording through footage, the clipper on a live stream, yt-dlp against Twitch, Google sign-in and any upload, the OBS React setup route, the Resolve Lua script, the Fusion templates.
- **Changed on his machine:** `Startup/StreamTools.lnk` (`--minimized`) and a Desktop shortcut created; `%APPDATA%/StreamTools` and `Z:/StreamTools` created (test media left under `Z:/StreamTools/_test`); yt-dlp installed by him via winget. Nothing of his was edited or deleted.
- **My mistake, once:** a screenshot script clicked the React MODE button on a test hub and opened OBS. Nothing else launched.
- **C: drive.** Read-only survey done: about 12.5 GB of junk, about 92 GB movable to Z: (the 2026-11-11 script was never applied), about 45 GB of VoiceStudio/OmniVoice. William: "you have permission to delete and move the files you referenced later tonight at like midnight if you are active then". Show him the list once more before running `private/disk/c-reclaim-2026-11-11.ps1 -Phase junk -Apply`; the moves stop his CI runners and need the Claude desktop app closed.
- **Network fault found 17:00, and a correction.** Twitch chat stuck on connecting, a game server unreachable, Google not loading, winget and npm refused: Surfshark VPN had been connected for seven days (WireGuard, Salt Lake City) and was disconnected at 16:53:56; every test passed from then on and the PC is seen as Charter again. My earlier line that agent sessions are blocked from Twitch was wrong, and the 2026-11-29 note below about a session network policy refusing npm, Gradle and Google hosts is probably the same VPN. Also seen: the Ethernet link (Intel I226-V) dropped seven times on 2026-11-29 and is negotiating 100 Mbps, which points at the cable or the port.
- **His clicks still owed:** enable YouTube Data API v3 on the JARVIS-mail Cloud project, then VOD panel: Use my existing Google client, Sign in. Calibrate once before the stream. After the stream: approve the VOD and the clips.

## Session (2026-11-29 evening to 2026-12-01; William present at the start and at the end): waves 2 and 3 are built, attacked twice by independent reviewers and fixed, and MERGED INTO `main` on his word (2026-12-01). Nothing has been armed, and when this was written NOTHING HAD BEEN SEEN IN THE LIVE APP

**Read first:** `docs/13-GESTURE.md`, `docs/14-WORKBENCH.md`, `docs/12-CONSOLE.md` § Typing into a session and § The smoke run, `docs/07-SECURITY.md` § The console and § The Workbench, and the `2026-11-30` and `2026-12-01` entries at the end of `docs/DECISIONS.md` (wave 3: five; review 3: two; review 4: four).

**Git.** `main` on GitHub holds everything: `074cf8a` (console + voice), `c03f43a` (wave 2), `dcf7996` (the merge), `abfeff1` (wave 3 and both reviews), then the installer-manifest commit. `wave2/gesture-engine` names the same commit and is kept. Ordinary pushes only. **Never `--force` on this repo.** William gave standing permission to commit, merge and push as needed (not force, not history rewriting). The laptop needs only `git pull`. The leftover worktree `C:\dev\SkynetOS-merge` has been removed.

**Merged before the live tests, on purpose.** On 2026-12-01 William said to get everything into the program, and that he would spend the day working in the console and JARVIS, on stream, not testing. On this PC there is no installed copy: the program is this checkout, started with `npm run boot`. So his day's work is the first time the typing rule, the screen reader and the launch hooks meet a real Claude Code session. Claude Code here is still 2.1.332, the version the reader was drawn from. If the reader is wrong, lines sent from the console's box, group posts and JARVIS's "tell" are refused in words, and typing in the agent's own terminal tab still works (his keys are written straight to it, `writeAgent`). The list below is still owed, in the same order. **Ask him first what he saw that day:** which sends went in, which were refused and with what words.

**First live start (2026-12-01, 15:03).** William asked for a desktop shortcut and for the console to be started. The shortcut `SkynetOS.lnk` on his Desktop runs `node tools/boot.mjs` in the repo (build, then start), minimized, with `build/icon.ico`; it is per machine and not in the repo. It was started through the Windows shell (`explorer.exe <the shortcut>`), which is how an elevated session can start SkynetOS as the ordinary user: the main process's token was read back and is NOT elevated, and that check reads 1 for the elevated session itself. What the session could see: the process stayed up, and two visible windows, `JARVIS` and one `SkynetOS` (the console and the board share that title; one visible is what docs/12 says a launch shows). Nothing else was observed at the start.

**What the first live day has shown so far (2026-12-01).** His first report: "jarvis says not running and when I type a command in the start button won't illuminate". Cause, from the code and the process list, not from a screen: JARVIS-PRIME grants `C:/`, so every start asks a question first; the question was modal to the hidden board and opened over the board's bounds on his left monitor. The session did start at 15:38 (`claude.exe --resume ... --add-dir C:\ --settings ...`, both MCP servers and a tool's shell as children), so **a real Claude Code session has now been launched by the console with the per-launch hook settings, and it ran tools.** Fixed the same hour: a question opens over the window he is using (`questionOwner`; docs/07, DECISIONS). The fix needs a restart of SkynetOS to reach him, and he was told not to restart mid-work. Still unknown: whether a line sent from the console's box went in or was refused, what the screen reader saw, whether the waiting mark and the lights follow the hooks. **Ask him.**

**The installer (2026-12-01).** `electron-builder.yml` now also carries `tools/speech-server.py` and the gesture daemon's code; before, an installed copy could start neither. `test/installer-manifest.test.ts` holds the manifest against main's source. No packaged build has been made since 2026-09-21, and this session could not make one (elevated): `npm run pack` from an ordinary terminal is the proof, and it is his to run on a day that is not a stream.

**Verified at the last commit:** `npm run verify` exit 0: 262 test files passed and 1 skipped, 5,875 tests passed and 3 skipped (at `abfeff1`: 261 files and 5,861 tests; at the merge: 214 files, 4,422 tests). `npm run build:app` builds the production bundle clean at the same tree, which verify does not check. Python daemon: 548 passed, 2 skipped (they open the camera). All 23 of the reviewers' reproduction scripts were re-run against the final code by an agent that wrote none of the fixes: every recorded hole no longer reproduces except the limits listed below, and every "still allowed" control passes. **Those controls pass only against stand-in sessions made to draw the prompt box the way the reader expects Claude Code to draw it.** The reviewers' original stand-ins, which never draw typed words, now get TYPED, NOT SENT on every send, which is the rule working and is also exactly what a wrong guess about the real layout would look like.

**What was built after wave 2 (wave 3, the eight features William approved):** "since you left" leads every entry and answers WHAT CHANGED; agents as orbs with hallmarks, and a waiting mark that shows and never answers (Claude Code hooks, per launch, on a loopback endpoint whose reply is a constant); the map carries agents' writes, changes on disk and board nodes; age in the fill; the lens; bring, the thread and eight stations; the ring with eight fixed directions; deeds (terminal, editor, reveal, node, start a service, and a spoken brief to a named agent); wrist ticks; a reach made for an elbow resting at the lap or hip. Keys inside the globe: I lens, T thread, B back, 1 to 8 stations (Shift saves), R what changed again, W next waiting agent, C or right click or a held fist for the ring.

**The promise both reviews were about: nothing but William, at that terminal, answers what an agent's session is asking.** The reviewers broke it five ways in all, each reproduced against the real code with stand-in sessions. Where it stands:
- SkynetOS types the WORDS of a line only into a prompt box it SEES, EMPTY, on a screen showing no question; it presses ENTER only when it sees those words in the box. A screen it does not understand gets nothing. Lines from outside a terminal (group posts, tasks, agents' messages, a spoken tell or brief, `/model`) are always pasted and need the session at rest; his own line from the console's prompt box may go in mid-turn. One-character lines, and lines beginning `!`, `#` or `?`, are refused: he types those in the terminal.
- A hook can refuse, and never permits, never says which session, never ends a session, never speaks for an agent.
- **What remains and cannot be closed by looking:** an Enter written within about a millisecond of a dialog starting to take keys cannot be called back. What bounds it is Claude Code's own refusal of keys just after a dialog mounts, which is NOT established for an ordinary permission dialog. His live run must measure it (step 2, last line).
- **None of it has met a real Claude Code session.** The prompt box's layout and every dialog the reader knows are rebuilt from the installed 2.1.332 program's own strings. If the reader has the layout wrong, EVERY send is refused, with the reason in words. That is the designed failure, and the smoke run shows it in a minute.

**FIRST THINGS FOR WILLIAM, in this order. Everything from an ORDINARY (not administrator) terminal.**
1. **`npm run smoke:console`.** Its first send prints every look. Good: `clear / empty` twice for the words, `clear / own` twice for the Enter, late 0 to 16 ms. Step 6b raises a real permission dialog in a probe session: good is "screen asking, both doors refuse, nothing written, probe stopped". If any send is refused, run it again with `SKYNET_SCREEN_DEBUG=1` set and keep the files it names (under the app's data folder, `screen-debug`): they are what the reader saw, and one of them fixes the reader.
2. **The console, by hand** (`npm run dev`): a fresh agent tab reaches READY; with grey suggestion text in its prompt box a group post still goes in; with a few words of his own left in the box, a post is HELD and his own line is refused BOX NOT EMPTY; a five-line message shows as `[Pasted text #1 +4 lines]` and is entered; change the model from the tab (a pasted `/model`: unproven); a real permission dialog reads NEEDS YOU and note which pointer it draws (`>` or the heavy arrow); two agents in a group quote each other's real replies. To MEASURE: press Enter by hand as fast as possible after a permission dialog appears: taken, or refused for a moment?
3. **Recording C**, the new vocabulary: `Z:\SkynetOS\gesture\venv\Scripts\python.exe tools\gesture-live.py 150 mediapipe --record --record-lift` from the repo root (open hand between everything; two-finger taps to the thumb quick, held, double, held-and-moved, with ring and little finger relaxed and folded; fists held about a second, fast and slow, and straight after a tap; the two-finger point aimed at the screen, still and moving; thirty seconds idle). Then `npx vite-node --config vitest.config.ts tools/gesture-replay.ts <file>`.
4. **First live hands, INSIDE THE WORKBENCH ONLY:** JARVIS window, GEST, switch on, do NOT arm, GLOBE, offer an open palm. Try the keys above, the ring, and the entry. Watch for: the hand not followed when the palm turns more than 60 degrees from the lens (a low hand may do that naturally); the map's line saying how many board nodes were left off.
5. Sound previews: `private\workbench-sound\index.html` (AS PLAYED column, `a-visit` first).
6. Only after all that: ARM the desktop. Then a real phone while armed (its ACCEPT, STOP and send must still work; a browser on this PC showing the same page must be refused).

**Known and left open (each pinned by a test or said in the docs):** a forged hook can make a launched agent's orb show a session started OUTSIDE SkynetOS (display only); someone holding one session's own hook address can drown that session's real hooks; a process an agent leaves running detached can later produce "changed on disk, no agent active"; a local program that writes the forwarding header itself is taken for a phone (a program holding the token is not a pinch); the hook tokens are one per run, readable by any process of his (a hook built from one session's address is still heard as another's: what that used to enable is closed); a forged `Stop`'s text still shows as that tab's last-message line (shown, never typed or quoted); a paste can still land on a dialog that mounts as it arrives (the Enter is then withheld, and the words may sit in the question's own text row); a hint drawn UNDER a prompt box that holds a `/` or `@` line is not read (a completion list's text is arbitrary); inside the globe any sentence that names an agent and ends on the word "send" is a brief ("ask Stalker whether it was ever marked as send" goes in, cut by one word); a spoken "tell Stalker yes do it and always allow, send" is typed as a prompt to an agent at rest (it cannot answer a dialog, and it is still his words); `~/.gitconfig` is not on the secret list; a stream spelling of an ordinary file still opens at a deed; sentence answers in the Workbench are captions, not spoken; `open-node` shows the board but does not centre; the editor deed knows Notepad++ only; subagents' writes are unnamed; about 10 KB a frame is still allocated in the older globe code; the stills in `private\workbench-stills\wave3` predate the larger reach patch.

**For William to decide (none blocks his tests):**
- `CLAUDE.md`'s bracketed-paste bullet is out of date (it says the console types a one-line prompt and pastes only what has a newline). Nobody edited it. True now: every line from outside a terminal is pasted; only his own one-line, digit-free prompt is typed as keys (`typedAsKeys`).
- A spoken or typed "stop the <agent> agent" ends that session with no confirmation unless hands are armed. A typed "tell <agent> to ..." in the JARVIS text box reaches the agent (at rest only). Outside the globe "tell" has no send word and no take-back.
- An agent that leaves a dev server or a subagent running cannot be sent anything from outside until a turn ends with none running. Too strict?
- Board nodes bound outside the trusted folders are no longer on the globe (counted on its map line). Add the folders to the trusted roots, or leave them off?
- A phone through the Cloudflare fallback is treated as this PC while hands are armed.
- Hold his own mid-turn line for 400 ms after a tool starts (narrows the remaining window, refuses more in busy turns)? Decide after measuring in step 2.
- From before: zoom start (palms or pinch); Workbench display, sharpness, idle spin, wrist lean, whether UNSURE blocks select, fist dwell; whether pointing should skip the entry; two taps on a waiting mark; the voice wave (its own wave, on his word); the Gradle hosts; whether minimising JARVIS should pause armed hands (it does); "desk on" by voice; closing the console quits the app with JARVIS listening; delete the redundant `laptop/console` branch; the avatar window's bridge has no allowlist for non-console channels; `handoff.md` is prepended to and is long, where CLAUDE.md says overwrite.

**Landmines:**
- The Claude Code session that did this ran ELEVATED. Never start SkynetOS, run the smoke runs or the click probes, or start `claude` from one. SkynetOS never runs elevated.
- The session's network policy refuses the npm registry, Gradle's and Maven's hosts, Google's download hosts and Orbbec's firmware host. Nothing was installed. The watch's Gradle project is unverified; the APK was built directly (`tools/watch/build-direct.mjs`).
- Nothing about his hands is committed: recordings and calibration live in the app's data folder, real-hand fixtures in ignored folders, and their tests skip elsewhere. The app's data folder is now a credential store to the Workbench, whole.
- At the next start the map is re-judged once by real path (`globe-atlas.before-gate-2.json` is the copy kept); entries that are secrets, or outside the trusted roots, go.
- `test/watch-plan.test.ts` and `test/workbench-orbits.test.ts` have each failed once under load and pass alone.
- xterm.js loops once per count, so a test stream with a huge repeat count hangs it; the fuzz generator keeps counts short.
- Wireless debugging was left on on the watch. Gemini 335 firmware is 1.4.60 (1.8.10 recommended; his to update with OrbbecViewer at `Z:\SkynetOS\orbbec\viewer-2.10.6\`).

**What his hardware and hand have shown (all in docs/13):** watch SM-L310 at 100 Hz, 0 loss, right wrist, buttons toward the body, long buzz felt; Gemini 335 on USB 3.2 at 60 fps, camera delay about 15 ms; his real hand 100 % detected at 42 to 63 cm, fingertips steady to 1.5 to 3 mm; the injector's no-hand tests from an ordinary terminal, including that the UIPI hazard is real here and the owed-up fix releases it. In his 85-second recording the hand was followed about half the time (the rest: hand not open, by design, or palm turned from the lens).

**Later phases, not started:** desk calibration (docs/13 phase 4: S10 "typing never clicks" is not kept without it; his elbow rests at his lap or hip, so the box is low and close); the watch's gyro-to-camera delay on real data; SkynetOS starting and stopping the watch stream; the model choice (`mediapipe` default; `litert` never checked on a real hand); a first packaged build and a run of it (the manifest is complete on paper, docs/09 § Verified, and not); the voice-engine wave (600 ms end-of-speech without VoiceStudio, the model warm from voice-on, the speculative acknowledgement, the IndexTTS 2.5 blind listen); the approved Workbench ideas beyond the first eight.

## Session (2026-11-12, small hours): the window seen by the smoke run; teach by voice built

- **Seen at last, by a capture.** `npm run smoke:shots` now photographs the JARVIS window in all nine turn states at the saved size and at 640x1080 (`src/main/smoke-hologram.ts`; `openHologramForSmoke` in hologram-window.ts writes nothing). Shots from this run: `%TEMP%\claude\...\scratchpad\smoke-holo\holo-*.png` (session scratchpad; rerun to regenerate). Orb, strip, caption (22 px at 480), control bar and the per-state colours all render as designed. Two bugs found and fixed: fault tint left the canvas as a visible rectangle (`.mood-fault --c-bg`), and `ui/boardVoice.ts` warmed the board index on the hologram page (`board:load` refused in main's log).
- **Teach by voice (docs/12 item 4) BUILT, untested against a real recording:** `packages/shared/teach.ts` (read-back, unique name, lines), `src/main/services/teach.ts` (the bracket), intent phrases ("teach you to <name>", "watch me <x>", "learn this as <x>"; "that's it", "I'm done"), `HologramControl` train-action widened with `name`, phrasebook kind `action` + `askToReplay`/`learnAction`, `apply` runs a saved action on "yes". `hologram:control` callers now speak main's `said` when it has one. docs/07 row extended, docs/11 § Teach by voice, DECISIONS. Tests: `test/teach.test.ts` (9), intent +1.
- **Review of last night's wave** (fresh agent, code only): nothing in the warm process; six findings, five fixed (DECISIONS 2026-11-12 second entry): pre-rolled transcript with no wake phrase is re-heard without the ring (`trimWavStart`, docs/07 rule kept); VoiceStudio wake-only final no longer empties the sentence; ring dropped on UNAVAILABLE; RECORD/dictation before first wake use the ring's mic; Firefox DB copied before WAL; browser gets the catalogue URL. Test `test/voice-trim.test.ts`. Not changed: dead `standby` branches in caption/strip; one-shot fallback processes untracked at quit.
- Nothing committed. William's running copy still predates everything: restart and look is still the first thing.
## C: filled again (2026-11-11, late night): deep scan done, reclaim script written, nothing deleted or moved

- C: 3.9 GB free of 464. Users\wills 252 GB (AppData 176), Program Files 83 (Adobe 35), dev 60, Windows 48, ProgramData 36.
- Script: `private/disk/c-reclaim-2026-11-11.ps1` (dry run by default; `-Phase junk|dev|claude -Apply`). Dry run verified: junk 69 GB, dev junction moves 75 GB (10.6 overlaps: AboveThem target), Claude desktop data 12.9 GB.
- VoiceStudio on C: hf_cache 25.7 (7.5 GB of it stale .part files), data/engines 19.6, runtime 18.6 (half is uv cache HARDLINKED to the venv, so robocopy totals double-count; deleting the uv caches frees ~nothing). Moves: `private/voicestudio/relocate-models.ps1`, then Settings > Storage, then setup Change...
- His-call items not in the script: Recycle Bin 5.3, CosyVoice venv 6.2 (failed install), obs-browser profile 1.9 (cookies), Animal Jam ~2.2, Twitch\Minecraft 1.0, stackassembler 0.4, Claude worktrees (AE-Phantom 1.25 from 10/17-11/9; DeadByMapper 3.2 active), Topaz models 9.9 / Spotify 5.0 / iTunes 4.7 via each app's storage setting, WinSxS 22.9 via Disk Cleanup (admin).
- WSL Ubuntu and pagefile already on Z:. OneDrive is 1.8 GB on disk (54 GB logical, cloud-only).
# handoff.md

Rewritten at the end of every session. This is what the next agent reads first, after `CLAUDE.md`.

**Latest (2026-11-30, a merge agent on the PC WILLIAM-DESKTOP, in the worktree
`C:/dev/SkynetOS-merge`): the laptop's console and the PC's voice are one `main` again.** The
laptop's `147d0fc` ("skynet console creation") had been force-pushed over GitHub's `main`, which
dropped the PC's `91ec8d4` ("Voice updates") from it; nothing was lost, `91ec8d4` was the local
`main`. Merged as a merge commit on local `main`, in the worktree. **Not pushed.** GitHub's `main` is
an ancestor of it now, so an ordinary push (no force) would carry it up: William's call.
`C:/dev/SkynetOS` (branch `wave2/gesture-engine`, large uncommitted work) was not touched.

**What met, and how it was settled** (docs/DECISIONS.md, 2026-11-30, has the reasons and what was
rejected). `src/main/index.ts`: one boot path. The board is built through the PC's `openBoard`,
hidden when the console is in front; closing the console quits, closing the board behind it hides
it; with the board alone, Voice only's `shouldQuitOnClose` decides as before; `--voice-only` opens
neither window. `packages/shared/voice-only.ts`: the new intent kind `console` answers "The board
is not open." with no board. Roadmap items 22 and 23 had been fixed on both machines; one
implementation per file is kept, both records are in docs/06. Every log entry of both machines is
kept, in order. Both sides' docs/11 and docs/12-CONSOLE.md say how the two live together.

**Checked.** `npm run verify` green: 177 test files (176 passed, the live ASR file skipped), 2,872
tests passed, 3 skipped. `electron-vite build` green. No dependency differs: everything the console
needs (node-pty, @xterm/xterm) was already installed. **Not launched and not seen on a screen**, and
`npm run smoke:console` (a real Claude Code session) was not run: the first thing is still to
restart and look, now at the console as well as the JARVIS window.

**Landmines, new.**
- **`FACE-BOOT.md` in the merge commit was baked in the worktree, and its Board truth is wrong in
  one way.** A worktree has no gitignored data, so eight targets under `private/`, `schedule/` and
  `codex/drops/` read MISSING (FinanceOS 7 and ScheduleOS 6, where the PC's own bake has 4 and 1),
  the total reads 42 where it is 34, and two paths say `C:/dev/SkynetOS-merge`. Everything else in
  it is the merged truth. The next commit made from `C:/dev/SkynetOS` (the pre-commit hook), or
  `npm run face:bake` there, puts it right.
- **`C:/dev/SkynetOS` has to take this merge under its uncommitted work.** That work is on
  `91ec8d4`. It will meet this commit in `src/main/index.ts` (the boot block), `AwayScreen.tsx`
  (both now have a `sleepNow`; theirs is the fuller one), the one-line `EVENTS` array in
  `packages/shared/ipc.ts` (the console added seven), `packages/shared/intent.ts`, `tray.ts`, and
  the tails of DECISIONS and this file. `test/console.test.ts` pins thirty `console:` channels and
  exactly four `agent:`/`group:` channels.
- **Closing the console quits, even with JARVIS open and voice listening.** That is
  docs/12-CONSOLE.md's rule, kept; a closed board alone stays in the tray. The tray's JARVIS Voice
  only cannot shed the console. William's decision (DECISIONS 2026-11-30, "Left for William").
- **"docs/12" is two files**: `12-ASSISTANT.md` (the voice side's "docs/12 Part A", "Part C") and
  `12-CONSOLE.md` (the console side's). A bare "docs/12" means its author's.
- **Roadmap items 25 and 26 exist twice** (the laptop's of 2026-10-30, the PC's of 2026-11-12 on);
  the merge note above them in docs/06 says which is which. `CommandPalette.tsx:166` is still a
  bare `.then`.
- `codex/index.md` is 159 lines against its 150.
- `C:/dev/SkynetOS-merge/node_modules` is a junction to `C:/dev/SkynetOS/node_modules` (made for
  verify; ignored, not committed). A recursive delete that follows junctions would empty the real
  one: remove the link FIRST, with `rmdir` on `node_modules` from cmd in the worktree's folder (on a
  junction it removes the link only), whatever then removes the worktree.

**Latest (2026-11-29 06:45, T1 SCHED-BUILD, CC-SECRETARY unattended, the LAPTOP WF_LaptopMain):
morning card written, Sunday with nothing fixed, 58-day read streak, December still on no calendar.**
Fired 06:46 MST, on time (the laptop clock is Mountain now; the PDT hour-late landmine is gone).
Reclaim MCP and the Google Calendar connector both answered: Reclaim 11/29–11/30 plus 10/18–10/31,
11/01–11/14, 11/15–11/28 for the streak; Google calendar list, `[MAIN]` 11/29–11/30, `Work –
Shifts` and `Work – Prep Blocks` 11/29–12/20. No calendar write. Card: KEYSTONE 09:00 `✏ WRITE 60 |
Dirty Plush` · ANCHOR 14:00 `🧠 SKYNET 60 | SkynetOS` · STREAK `EARN — · Reading 58+ days`. Sunday
has no shift, stream, EARN or BUILD block, so the 10/24 keystone precedent was extended one step to
the first FOCUS block; no fixed-time block exists, so the anchor is the day's pivot (reasoning in
`schedule/proposals.md`). EARN pick = Prolific by fallback (`private/` is not on this machine).
Both work calendars are EMPTY through 12/20: the December ICS files in `schedule/cache/` have not
been imported, so the Dec 10 shift (call 17:00) is on no calendar and Reclaim cannot see it.
Quiet rule clean both days (last block ends 22:30). `npm run schedule:week` ran: 5 shifts, 0
events, 0 habits, seven empty days in the week view, `calendar.json` 20 days / 7 blocks (all Dec
10); its empty `today.md` was overwritten with the real card. Written: `schedule/today.md`,
`schedule/week.html`, `schedule/proposals.md` (one section), this block, one `to-face` note.
`calendar.json` was rewritten by the script as a side effect. No commit, nothing deleted, no code
touched, `changes.log.jsonl` not touched (the brief's write list excludes it).

**William's hands, in order:** (1) import the two December ICS files before Dec 10; (2) create the
Sunday rituals `💰 MONEY SUNDAY` 18:00 / `📅 WEEK BUILD` 18:45 and the standing `💰 LOG IT` 21:30
on `[MAIN]` at a week build, so SCHED-BUILD stops guessing a Sunday anchor and SCHED-NUDGE stops
logging false; (3) `private/finance/selections.json` on the laptop, or accept Prolific as the
laptop's permanent EARN pick.


**Latest (2026-12-05 06:45, T1 SCHED-BUILD, U1 CC-SECRETARY unattended, this desktop): morning
card written, Saturday morning cast, no paid block, December still on no calendar.** Fired 06:47
MST, on time. Both engines answered: Reclaim MCP (`get_schedule` 11/23–12/06, one call, the streak
included) and the Google Calendar connector (`[MAIN]` 12/05–12/06; `Work – Shifts` and `Work – Prep
Blocks` 12/05–12/20, both empty, both last changed 2026-11-06). Every calendar reads
`America/Denver`. No calendar write, no Reclaim write. Card: KEYSTONE 15:00 `📝 EDIT 90 | Farlands
ARG` · ANCHOR 10:00 `🔴 LIVE 10–1 · morning cast · prep 09:15` · STREAK `EARN — · Reading 64+
days`. No BUILD, EARN or OUTREACH block exists today or tomorrow, so the keystone is the day's one
focus block (the 11/13, 11/20 and 11/21 convention). EARN pick = `plan-30-day.json` `w3-pick`
(`💵 EARN 1h · pick your 3 legs · pause the rest`): nothing in `selections.json` is `active`, and no
EARN habit exists to rename. **Streak reconciled:** the desktop lineage (43 through 11/22) and the
laptop lineage (58+ through 11/28) differed by nine days of baseline; twelve of twelve `📖 READ 30 |
book ✅` verified 11/23–12/04, so the card continues the laptop's longer read as 64+ (reasoning in
`schedule/proposals.md`). Quiet rule clean both days (today ends 22:15, tomorrow 22:30). Sun 12/06
would be the tenth Sunday without `💰 MONEY SUNDAY` / `📅 WEEK BUILD`; proposed again, not written.
`npm run schedule:week` ran first (the script blanks `today.md` while `pbs-shifts.json` is
unreadable): 0 shifts, 0 events, 14 habits, seven empty days (Mon 11/30 → Sun 12/06),
`calendar.json` 19 days / 0 blocks, then the real card overwrote its dashes. Written:
`schedule/today.md`, `schedule/week.html`, `schedule/proposals.md` (one section), this block, one
`to-face` note. `calendar.json` rewritten by the script as a side effect. No commit, nothing
deleted, no code touched, `changes.log.jsonl` not touched (the brief's write list excludes it).
**Seen:** `schedule/pbs-shifts.json` here is still the webhook URL (eighteenth scheduled run here to
hit it); `schedule/cache/` does not exist on this PC, so the December ICS files have to come from
the laptop or be regenerated here before 12/09, or the Dec 10 Replay (call 17:00, chain head
SHOWER 16:05) stays off every calendar and off the 12/09 nudge.

**Latest (2026-12-04 21:30, T2 SCHED-NUDGE, U1 CC-SECRETARY unattended, this desktop): LOG IT
check, fifteenth miss across both machines.** Fired on time. Both engines answered: Reclaim MCP
(`get_schedule` 12/04–12/05) and the Google Calendar connector (`[MAIN]` full-text "LOG IT";
`Work – Shifts` and `Work – Prep Blocks` for 12/04–12/05). No `💰 LOG IT` event exists for 12/04.
Tomorrow (Sat 12/05) is a morning cast: first block `🎛 T-45 STREAM PREP` 09:15, nothing before
08:00, no shift, no chain, so the title it should carry is the plain `💰 LOG IT · earned today?
2 taps`, 21:30–21:35, reminder 0. Not created (the brief forbids it unattended). Tonight's slot sits
inside `🔴 LIVE 8–11 · night cast` 20:00–23:00; nothing crosses 23:00 either day. Written: one
section in `schedule/proposals.md`, one `nudge-check` line (`ok: false`) in
`schedule/changes.log.jsonl`, this block, one `to-face` note. No calendar write, no commit, nothing
deleted, no code touched. **Gap:** no record of a 12/03 21:30 run (log goes 12/02 → 12/04), same
shape as 11/15 and 11/18. **Seen:** both work calendars still last changed 2026-11-06, so December
is on no calendar; `schedule/cache/` does not exist on this PC (the ICS files live only on the
laptop), so the import has to happen from there or the files have to be regenerated here. Dec 10
Replay (call 17:00) has no chain; import before 12/09 or that nudge cannot carry the chain head.
`schedule/pbs-shifts.json` here is still the webhook URL (seventeenth scheduled run here to hit it).

**Latest (2026-12-02 21:30, T2 SCHED-NUDGE, U1 CC-SECRETARY unattended, this desktop): LOG IT
check, fourteenth miss across both machines.** Fired on time. Both engines answered: Reclaim MCP
(`get_schedule` 12/02–12/03) and the Google Calendar connector (`[MAIN]` full-text "LOG IT";
`Work – Shifts` and `Work – Prep Blocks` for 12/03). No `💰 LOG IT` event exists for 12/02.
Tomorrow (Thu 12/03) is a morning cast: first block `🎛 T-45 STREAM PREP` 09:15, nothing before
08:00, no shift, no chain, so the title it should carry is the plain `💰 LOG IT · earned today?
2 taps`, 21:30–21:35, reminder 0. Not created (the brief forbids it unattended). Tonight's slot sits
inside `🎞 MOVIE 🔒` 19:45–21:45; nothing crosses 23:00 either day. Written: one section in
`schedule/proposals.md`, one `nudge-check` line (`ok: false`) in `schedule/changes.log.jsonl`, this
block, one `to-face` note. No calendar write, no commit, nothing deleted, no code touched.
**Seen:** `Work – Shifts` and `Work – Prep Blocks` last changed 2026-11-06 (connector metadata), so
the December ICS files in `schedule/cache/` are still not imported and the Dec 10 Replay shift (call
17:00) is on no calendar; import before 12/09 or that nudge cannot carry the chain head.
`schedule/pbs-shifts.json` on this PC is still the webhook URL (sixteenth scheduled run here to hit
it); the laptop's December rows never reached this machine (gitignored).

**Latest (2026-11-28 21:30, T2 SCHED-NUDGE, CC-SECRETARY unattended, the LAPTOP WF_LaptopMain):
LOG IT check, fifth miss.** Fired on time. Both engines answered this session: Reclaim MCP
(`get_schedule` 11/28–11/29) and the Google Calendar connector (`[MAIN]`, full-text "LOG IT") — the
connector auth failure U3 hit in the afternoon did not recur. No `💰 LOG IT` event exists for 11/28.
Tomorrow's first block is `✏ WRITE 60 | Dirty Plush` 09:00, nothing before 08:00, no PBS shift
11/29, so the title it should carry is the plain `💰 LOG IT · earned today? 2 taps`, 21:30–21:35,
reminder 0. Not created (the brief forbids it unattended). Written: one section in
`schedule/proposals.md`, one `nudge-check` line (`ok: false`) in `schedule/changes.log.jsonl`, one
`to-face` note. No calendar write, no commit, nothing deleted, no code touched. Missing on every
nudge run so far (10/17, 10/21, 10/23, 10/29, 11/28): William enables the standing event once at a
week build, or the run keeps logging false.


**Latest (2026-11-28 afternoon, U3 JARVIS-PRIME in the console, William present, the LAPTOP
WF_LaptopMain): December PBS shifts, standing in for CC-SECRETARY.** William attached Audrey
Schied's "December Athletics Crew Lists" email (2026-11-19) and asked for his shifts on Reclaim /
Google Calendar. He is on six events: Dec 10 Replay (call 5p), Dec 13 XPression (11a), Dec 15
Commencement Setup (9a), Dec 18 Graphics (7:30a, processional 9:40a), Dec 19 Camera 3 (FB playoff,
TENTATIVE, call TBD), Dec 20 Camera 4 (1p). Five timed rows now in `schedule/pbs-shifts.json`
(recreated on the laptop), six lines in `schedule/changes.log.jsonl`, a section in
`schedule/proposals.md`, `npm run schedule:week` run (5 shifts, calendar.json 7 blocks in its
window; today.md overwritten with an empty card). Codex: `codex/projects/scheduleos.md` state entry;
one `to-face` note. **No calendar event was created:** the Google Calendar connector refused auth
twice ("Incompatible auth server: does not support dynamic client registration"), the Reclaim MCP
is not in this session, Chrome is not connected. Two ICS files in `schedule/cache/`
(`2026-12-work-shifts.ics`, 6 events incl. the all-day tentative marker; `2026-12-work-prep-blocks.ics`,
30 chain events) carry the 2026-10-17 titles, reminders and offsets for William to import into
`Work – Shifts` and `Work – Prep Blocks`. No stream overlap, so no EXDATE; nothing past 23:00.
No code touched, so `npm run verify` was not run. Nothing committed.

**Landmine:** Dec 19 is not in `pbs-shifts.json` because the file needs a `call` time and the
source says TBD; when confirmed, add the row and EXDATE the Saturday morning cast for 12/19.

**Latest (2026-11-28, evening, the LAPTOP, William present and USING the app): slice 3, getting
unstuck.** From the phone he hit three walls; all three are addressed. He closed his copy, so it
was rebuilt and `npm run smoke:console` passes 19 of 19, including ask → grant → restart → Claude
Code's trust question → the agent reading the granted folder. The phone reconnect is unit-reasoned
only: it needs a real iPhone left in the background. The three: (1) the phone's link now checks
itself on waking and every 20 s, reconnects by itself, and has a LINK / RECONNECT button
(`src/renderer/remote/shim.ts`); (2) an agent's folder is per machine (`cwd`, `addDirs` in
`console-prefs.json`, `withMachineFolders`), set from a new FOLDERS · FIX view with a picker,
never written to the board, with a diagnosis line and the levers to restart or interrupt;
(3) agents ask for what they lack with `request_access` (a fourth skynet-comms tool), and the
request shows above the prompt box with GRANT FOLDER / OPEN CONNECTORS / IT IS SET UP / DECLINE.
The kit gained an opt-in Reclaim calendar connector. Verify green (counts in the session's last
message). **Landmine found:** Claude Code shows a TRUST THIS FOLDER? dialog, default NO, with no
hook, for any folder new to a session, even one passed by `--add-dir`. The console now reads it
off the screen (`screenQuestion`) and says NEEDS YOU; it never answers it. Typing `/add-dir` or
any built-in slash command into a session is not a turn: no hook follows, so nothing may wait on
one.
Reasoning: docs/DECISIONS.md "slice 3". **To see it: `npm run boot`** (it rebuilds; running
console sessions close and resume on START), then on the phone reopen the app.

**First things to check after the restart:** a BROKEN agent opens on FOLDERS · FIX and CHANGE
FOLDER unbreaks it; the phone shows LINK top right and recovers after being backgrounded for a
few minutes; "ASK WHAT IS WRONG" on JARVIS-PRIME produces a request strip; `npm run smoke:console`
still passes 15 of 15 (run it with his copy CLOSED).

**Also today:** Tailscale on the laptop was stuck in Starting because Surfshark VPN was connected
and its filters refused every connection the Tailscale service made. Not a SkynetOS fault.

**Latest (2026-11-28, later, William present, the LAPTOP WF_LaptopMain): the console, M14 slice 2.**
William used slice 1, said it worked, and asked for the rest. Built the same day: the MAIN agent
drawn apart (JARVIS-PRIME by default, MAKE MAIN moves it); CHAT / TERMINAL / PR · CI / KIT views
per agent; MODEL and EFFORT controls; files and images by drop, paste, `+`, or upload from a
device; a QUEUE of every agent's PRs and CI; group chats; agent-to-agent messages (`skynet-comms`,
3 an hour); the loadout (`loadout/`: a core pack, six stack packs, a nine-skill plugin, a repo
survey), written by two agents; ADD AGENT; an ADMIN badge; and the page as a home-screen app with
its own icon. Design docs/12 § Slice 2, rules docs/07 § The console, reasoning docs/DECISIONS.md
"The console, slice 2". **Nothing committed.**

**Proven:** `npm run smoke:console`, 15 of 15: a real session through a turn and a follow-up, the
chat feed, the comms tool ("ROSTER 20"), the skills plugin, an upload, the queue (this repo, 8
runs), a two-member group chat with both replies posted back, and the console over the bridge at
iPhone and iPad size with its icon and manifest served. Verify green: 157 files, 2,469 tests (see the session's last
message for the counts). **Not proven:** a real iPhone or iPad, a real multi-repo group task,
`agent_send` between two real agents (only `agent_roster` was called), dropping a file by hand,
the model and effort controls against a live session, voice, a packaged build.

**For William:** `npm run boot`; then docs/guides/console-on-iphone-ipad.md for the phone and the
iPad. It starts with signing the laptop's Tailscale in (it is signed out) and switching remote on.

**Landmines, new in slice 2.**
- **The crash William saw** ("cannot be bound to SQLite parameter 2") was the proof run's own
  SkynetOS, stopping its probes: node-pty reports a killed process's exit code as `undefined`.
  Fixed in agent-pty.ts and db.ts. The dialog was on his screen because a smoke run is a real
  window.
- **A smoke run rebuilds `out/`** under a running dev copy of SkynetOS. Do not run
  `npm run smoke:console` while his own copy is open from `npm run boot`.
- **The smoke run writes to his userData**: a session row per probe (board `smoke`), and briefly a
  group in `console-prefs.json`, which it removes. If a run dies mid-way, a SMOKE GROUP can be left
  in the rail: REMOVE takes it out.
- **Six board agents point at folders not on the laptop** (TimeServed, JohnWickMobs, Hurtcraft,
  TheBlobs, Just1Nudge, AE-Phantom_Suite). They read BROKEN here, correctly.
- **`loadout/repos.json` is a survey of the LAPTOP's C:/dev** on 2026-11-28. A repo only on the
  desktop gets the core pack and the skills but no stack pack until it is added there.
- **Every console launch now carries `--plugin-dir`, `--append-system-prompt-file` and a second
  `--mcp-config`.** If a Claude Code update renames one, every embedded launch fails at once;
  `claude --help` on 2.1.332 lists all three.
- **The chat view is not the whole conversation**: it has prompts, tool steps and each turn's last
  message. TERMINAL has every word.

**Latest (2026-11-28, William present, the LAPTOP WF_LaptopMain): the console, M14 slice 1.** SkynetOS now
opens on a console instead of the board: every `agent.code` node on every board is a tab, each
running the real interactive `claude` in a terminal SkynetOS holds, with a light that says WORKING,
NEEDS YOU, DONE, STUCK or CLOSED from Claude Code's own hooks. Design docs/12-CONSOLE.md, rules
docs/07 § The console, roadmap M14, reasoning docs/DECISIONS.md 2026-11-28. Verify green: 156
files, 2,441 tests. **Nothing committed. William has not used it yet.**

**What is built and proven.** `npm run smoke:console` starts one real session (a probe on Haiku,
board id `smoke`, so no chip's conversation is touched), sees STARTING → WORKING → DONE with the
reply "OK", and photographs the tab. Ran green four times today.
- Engine: `src/main/services/agent-pty.ts` (node-pty ConPTY, a hook server on 127.0.0.1 with a
  token in the path, hooks passed per launch by `--settings`), `packages/shared/agent-state.ts`
  (the pure reducer), `session-manager.ts` (`embedded` is a real launch mode now; `startSession`
  takes `{ embedded, deliver }`).
- Window: `src/renderer/ui/ConsoleApp.tsx` + `console.css` at `#console`,
  `src/main/services/console-window.ts`, `settings.console.primary` (default true, file-only).
  The board window is created HIDDEN behind it; BOARD in the console's top bar shows it.
- JARVIS: `packages/shared/console-voice.ts`, called from `resolveIntent`, run by `console:voice`
  (board window only). "who needs me", "switch to the stalker agent", "what is truth quest waiting
  on", "tell pacekeeper to …", "start/stop the giants agent". **Never spoken yet.**
- Phone: a paired device now opens on the console (`#board` for the board). Eight console channels
  are in `REMOTE_METHODS`, William's choice of full control. **Never opened on a phone.**
- Admin: `npm run autostart:elevated:on|off|status` (`tools/autostart-elevated.ps1`). **Not run.**

**William's three decisions today** (asked, answered): agents run with admin rights and no UAC
prompt; a paired phone has full control (start, prompt, answer permission prompts); the look is the
JARVIS hologram instrument. docs/07 was amended for the first two in the same change.

**For William, in order.**
1. `npm run boot`. The console opens; the board does not. Pick an agent, START, type, Enter.
2. Make one ask for permission (anything outside its folder): the tab goes amber, the answer strip
   appears.
3. BOARD shows the board. Closing the board hides it; closing the console quits SkynetOS.
4. Voice on: "Jarvis, who needs me?"
5. Admin, when wanted: an ELEVATED PowerShell in the repo, `npm run autostart:on`, then
   `npm run autostart:elevated:on`, then log off and on. `:off` undoes it.
6. To go back to the board alone: `"console": { "primary": false }` in settings.json.

**Not built (docs/12 has the table):** the loadout (skills, plugins, MCP and standing knowledge
injected at launch: designed, not started, and nothing third-party goes in unreviewed); agent to
agent messages; a clean conversation view beside the terminal; adding a repo from the console;
prelaunch steps (git fetch) for embedded launches; a badge that says SkynetOS is elevated.

**Landmines, new.**
- **The hidden board still renders** (`backgroundThrottling: false`). Wasted GPU behind the
  console. Fix: pause its ticker while hidden, or move intent resolution to main.
- **Voice needs the hidden board.** `resolveIntent` and `actOnIntent` live in its renderer. If the
  board window fails to load, the console still works and every voice command stops.
- **A session started from under Claude Code** inherits `CLAUDE_CODE_CHILD_SESSION` and never saves
  its conversation. Embedded launches scrub it (`childEnv`); anything else that spawns `claude`
  must too. Now in CLAUDE.md.
- **Embedded sessions die with SkynetOS.** Popouts survived a restart; these do not. Their
  conversations are on disk and resume on START.
- **A popout session reads IN ITS OWN WINDOW** in the console and cannot be driven from it. On
  2026-11-28 CC-SECRETARY showed that way with no terminal open: `restoreSessions` re-adopted a row
  whose pid is alive but is probably no longer that shell (a restored session has no pid file).
  Pre-existing; not fixed.
- **The installer is untested with node-pty.** `electron-builder.yml` now ships it unpacked from the
  asar. No `npm run pack` has been run since.
- **Two machines.** On the laptop, agents whose `C:/dev/...` folder is missing read BROKEN, which is
  correct. Run `npm install` after pulling this.
- **The contract counts.** `test/agent-state.test.ts` pins ten `console:*` channels and which of
  them a phone has; `jarvis-voice-contract.test.ts`'s 46 is untouched (it does not count `console:`).

**Scheduled run (2026-11-23 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away; catch-up at 10:22).** Tenth
run of the morning card, three and a half hours late: the slot fell while SkynetOS was closed and fired as a
catch-up. No shift. Reclaim tools present and authenticated; read 11/21–11/24 through Reclaim `get_schedule`
and `[MAIN]` plus both work calendars for 11/23–11/24 through the Google Calendar connector (every calendar
`America/Denver`; both work calendars empty for both days). No calendar write, no Reclaim write. Ran `npm run
schedule:week` first (it rewrites `today.md` to dashes while `pbs-shifts.json` is unreadable), then wrote
`schedule/today.md`: KEYSTONE `09:00 ✏ WRITE 60 | Dirty Plush` (first focus block; no paid block today),
ANCHOR `none today · next 🔴 LIVE 8–11 Tue · night cast · prep 19:15` (Monday, no stream, no shift), STREAK
`EARN — · Reading 43 days` (✅ on `📖 READ 30 | book` 11/21 and 11/22 verified). EARN pick: no `active`
source in `selections.json` (unchanged since 09-26), so the rule falls to `w3-pick`; nothing to rename, no
ledger. Proposals appended to `schedule/proposals.md`: Sunday rituals missed again on 11/22 (eighth Sunday;
proposed for 11/29), `🛠 BUILD 60 | FormatPhantom` tomorrow runs 90 min under a "60" title, LOG IT plain
title tonight (lands inside MOVIE 19:45–21:45), LIVE 11/24 carries a 30-min popup against
`notification-copy.md`, and a run gap: no record of the 11/21 21:30, 11/22 06:45 or 11/22 21:30 slots.
Today ends 22:30, tomorrow 23:00 exactly, both clean against 23:00–07:30. `schedule:week` still reads
`COULD NOT READ pbs-shifts.json`, seven empty days, 0 blocks. **Landmine still live:**
`schedule/pbs-shifts.json` still holds only a Discord webhook URL (fifteenth scheduled run to hit it);
untouched, William to restore from the change log and rotate the webhook. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed, nothing deleted. The 2026-11-21 06:45 block below stands.

**Scheduled run (2026-11-21 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Ninth run of the
morning card, on time, no shift. Reclaim tools present and authenticated; read 11/20–11/22 through
Reclaim `get_schedule` and `[MAIN]` plus both work calendars through the Google Calendar connector
(every calendar `America/Denver`; both work calendars empty for 11/21 and 11/22). No calendar write,
no Reclaim write. Ran `npm run schedule:week` first (it rewrites `today.md` to dashes while
`pbs-shifts.json` is unreadable), then wrote `schedule/today.md`: KEYSTONE `15:00 📝 EDIT 90 |
Farlands ARG` (the day's one focus block; no paid block exists today or tomorrow), ANCHOR `10:00 🔴
LIVE 10–1 · morning cast · prep 09:15`, STREAK `EARN — · Reading 41 days` (✅ on `📖 READ 30 | book`
11/20 verified). EARN pick: no `active` source in `selections.json` (unchanged since 09-26), so the
rule falls to `w3-pick`; nothing on the calendar to rename, no ledger. Proposals appended to
`schedule/proposals.md`: Sunday rituals absent for 11/22 (seventh Sunday; MONEY SUNDAY and WEEK BUILD
proposed, DINNER sits on top), LOG IT plain title tonight (lands inside MOVIE 19:45–22:15), LIVE
carries a 30-min popup against `notification-copy.md`. Today ends 22:15, tomorrow 22:30, both clean
against 23:00–07:30. `schedule:week` still reads `COULD NOT READ pbs-shifts.json`, seven empty days,
0 blocks. **Landmine still live:** `schedule/pbs-shifts.json` still holds only a Discord webhook URL
(fourteenth scheduled run to hit it); untouched, William to restore from the change log and rotate
the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed, nothing deleted. The
2026-11-20 21:30 block below stands.

**Scheduled run (2026-11-20 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/20–11/21
through Reclaim `get_schedule` (tools present, authenticated) and `[MAIN]` plus both work calendars
through the Google Calendar connector; reads only, no writes. No `💰 LOG IT` event exists for today:
the standing event has still not been enabled at a week build (eleventh nudge run to find it missing:
10/17, 10/21, 10/23, 11/03, 11/11, 11/13, 11/14, 11/16, 11/17, 11/19, 11/20). Not created, per the
brief. Tomorrow (Sat 11/21) has no shift and no chain, first block STREAM PREP 09:15, so the correct
title is the plain `💰 LOG IT · earned today? 2 taps` 21:30–21:35 on `[MAIN]`, reminder 0; written as
a proposal to `schedule/proposals.md` and logged as `nudge-check ok:false` in
`schedule/changes.log.jsonl`. Tonight's slot sits inside the night cast 20:00–23:00; nothing moved.
Tomorrow clean (ends 22:15, no paid block); Sunday rituals still absent for 11/22. **Landmine still
live:** `schedule/pbs-shifts.json` still holds only a Discord webhook URL; untouched. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed, nothing deleted. The 06:45 block below stands.

**Scheduled run (2026-11-20 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Eighth run of the
morning card, on time, no shift. Reclaim tools present and authenticated; read 11/20–11/21 through
Reclaim `get_schedule` and `[MAIN]` plus both work calendars through the Google Calendar connector
(every calendar `America/Denver`; both work calendars empty for the two days). No calendar write, no
Reclaim write. Ran `npm run schedule:week` first (it rewrites `today.md` to dashes while
`pbs-shifts.json` is unreadable), then wrote `schedule/today.md`: KEYSTONE `09:00 ✏ WRITE 60 | Dirty
Plush` (first focus block; no paid block exists today or tomorrow), ANCHOR `20:00 🔴 LIVE 8–11 · night
cast · prep 19:15`, STREAK `EARN — · Reading 40+ days` (✅ on `📖 READ 30 | book` 11/18 and 11/19
verified). EARN pick: no `active` source in `selections.json` (unchanged since 09-26), so the rule falls
to `w3-pick`; nothing on the calendar to rename, no ledger. Proposals appended to
`schedule/proposals.md`: no keystone possible, LOG IT plain title tonight (lands inside the cast),
Sunday rituals absent for 11/22 (seventh Sunday), LIVE events carry a 30-min popup against
`notification-copy.md`. Today and tomorrow both clean against 23:00–07:30. `schedule:week` still reads
`COULD NOT READ pbs-shifts.json`, seven empty days, 0 blocks. **Landmine still live:**
`schedule/pbs-shifts.json` still holds only a Discord webhook URL; untouched, William to restore from
the change log and rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed,
nothing deleted. The 2026-11-19 21:30 block below stands.

**Scheduled run (2026-11-19 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/19–11/20
through Reclaim `get_schedule` (tools present, authenticated) and `[MAIN]` plus both work calendars
through the Google Calendar connector; reads only, no writes. No `💰 LOG IT` event exists for today:
the standing event has still not been enabled at a week build (tenth nudge run to find it missing:
10/17, 10/21, 10/23, 11/03, 11/11, 11/13, 11/14, 11/16, 11/17, 11/19). Not created, per the brief.
Tomorrow Fri 11/20 has no shift and no chain (both work calendars empty; he is not on the crew list
for 11/20), first block `✏ WRITE 60` 09:00, so the plain title applies: `💰 LOG IT · earned today?
2 taps` 21:30–21:35 `[MAIN]` reminder 0. Written to `schedule/proposals.md`; one `nudge-check` line
(`ok: false`) appended to `schedule/changes.log.jsonl`. Seen, not touched: tonight's slot sits inside
`🏃 EXERCISE 45` 21:00–21:45; today and tomorrow both end exactly at 23:00, clean against the rule;
**no record of the 11/18 21:30 nudge run** (no log line, no proposals section), the same gap shape as
11/15, both shift nights. **Landmine still live:** `schedule/pbs-shifts.json` still holds only a
Discord webhook URL; untouched. Mailbox note in `codex/mailbox/to-face/`. Nothing committed, nothing
deleted. The 2026-11-18 06:45 block below stands.

**Scheduled run (2026-11-18 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Seventh run of the
morning card, on time, a shift day. Reclaim tools present and authenticated; read 11/18–11/19 through
Reclaim `get_schedule` (all three calendars) and `[MAIN]` plus both work calendars through the Google
Calendar connector (every calendar `America/Denver`). No calendar write, no Reclaim write. Ran
`npm run schedule:week` first (it rewrites `today.md` to dashes while `pbs-shifts.json` is unreadable),
then wrote `schedule/today.md`: KEYSTONE `11:00 Apply to the 3 queued jobs` (the only income block,
title verbatim), ANCHOR `16:00 📺 PBS 4:00–10:00 · VB vs Northern Colorado · shower 15:05` (shift and
six chain events verified by id), STREAK `EARN — · Reading 38+ days`. EARN pick: no `active` source in
`selections.json` (unchanged since 09-26), so the rule falls to `w3-pick`; nothing on the calendar to
rename, no ledger. **New overnight:** four events created on `[MAIN]` 02:17–02:50 MT without glyph or
size (two job-application reminders, VOD uploader start, FormatPhantom price review); proposed titles
in `schedule/proposals.md`, not renamed. Other proposals appended there: Apply 11:00 overlaps DINNER
and is third before lunch (swap with WRITE 09:00); four blocks before lunch (skip CHANNEL); DINNER
11:00 + LUNCH 12:15 before noon (drop DINNER); `📖 READ 30` 23:00–23:30 crosses the rule (move to
14:45 or skip); tomorrow's backup job reminder 11:00 sits inside the morning cast with a 0-min popup
(move to 13:15 or delete); LOG IT and the Sunday rituals still absent. `schedule:week` still reads
`COULD NOT READ pbs-shifts.json`, seven empty days, 0 blocks. **Landmine still live:**
`schedule/pbs-shifts.json` still holds only a Discord webhook URL; untouched, William to restore from
the change log and rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed,
nothing deleted. The 2026-11-17 21:30 block below stands.


**Scheduled run (2026-11-17 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/17–11/18
through Reclaim `get_schedule` (tools present, authenticated) and `[MAIN]` plus both work calendars
through the Google Calendar connector; reads only, no writes. No `💰 LOG IT` event exists for today:
the standing event has still not been enabled at a week build (ninth nudge run to find it missing:
10/17, 10/21, 10/23, 11/03, 11/11, 11/13, 11/14, 11/16, 11/17). Not created, per the brief. Tomorrow
Wed 11/18 is the Northern Colorado shift 16:00–22:00 on `Work – Shifts` with chain head
`🚿 T-55 SHOWER → PBS 4:00` 15:05 on `Work – Prep Blocks` (verified by id), so the chain-head title
applies: `💰 LOG IT · tmrw: shower 3:05 → PBS` 21:30–21:35 `[MAIN]` reminder 0. Written to
`schedule/proposals.md`; one `nudge-check` line (`ok: false`) appended to `schedule/changes.log.jsonl`.
Seen, not touched: tonight's `🔴 LIVE 8–11 · night cast` 20:00–23:00 sits across the slot; tomorrow's
`📖 READ 30` 23:00–23:30 still crosses the 23:00 rule and DINNER 11:00 + LUNCH 12:15 still sit before
noon (both raised by the 06:45 run). **Landmine still live:** `schedule/pbs-shifts.json` still holds
only a Discord webhook URL; untouched. Mailbox note in `codex/mailbox/to-face/`. Nothing committed,
nothing deleted. The 2026-11-17 06:45 block below stands.


**Scheduled run (2026-11-17 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Sixth run of the
morning card, on time. Reclaim tools present and authenticated; read 11/15–11/18 through Reclaim
`get_schedule` (all three calendars) and the calendar list through the Google Calendar connector
(answering again, every calendar `America/Denver`). No calendar write, no Reclaim write. Ran
`npm run schedule:week` first (it rewrites `today.md` to dashes while `pbs-shifts.json` is unreadable),
then wrote `schedule/today.md`: KEYSTONE `15:00 🛠 BUILD 60 | FormatPhantom` (the only paid block; it
sits after lunch, flagged), ANCHOR `20:00 🔴 LIVE 8–11 · night cast · prep 19:15`, STREAK `EARN — ·
Reading 37+ days` (✅ on `📖 READ 30 | book` 11/15 and 11/16 verified). EARN pick: no `active` source in
`selections.json`, so the rule falls to `w3-pick` (`💵 EARN 1h · pick your 3 legs · pause the rest`);
nothing on the calendar to rename, no ledger for a streak. Proposals appended to
`schedule/proposals.md`: swap BUILD into 9:00 and EDIT to 15:00 (keystone rule); tomorrow Wed 11/18 is
the Northern Colorado shift 16:00–22:00, chain head shower 15:05, six chain events verified by id;
tomorrow's `📖 READ 30` 23:00–23:30 crosses the 23:00 rule (move to 14:45 or skip); tomorrow's DINNER
11:00 + LUNCH 12:15 before noon (drop DINNER, GEAR + EAT covers it); LOG IT and the Sunday rituals still
absent (sixth Sunday without a week build). `schedule:week` still reads `COULD NOT READ pbs-shifts.json`,
seven empty days, 0 blocks. **Landmine still live:** `schedule/pbs-shifts.json` still holds only a
Discord webhook URL; untouched, William to restore from the change log and rotate the webhook. Mailbox
note in `codex/mailbox/to-face/`. Nothing committed, nothing deleted. The 2026-11-16 21:30 block below
stands.


**Scheduled run (2026-11-16 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/16–11/17
through Reclaim `get_schedule` (tools present, authenticated) and `[MAIN]` plus both work calendars
through the Google Calendar connector; reads only, no writes. No `💰 LOG IT` event exists for today:
the standing event has still not been enabled at a week build (eighth nudge run to find it missing:
10/17, 10/21, 10/23, 11/03, 11/11, 11/13, 11/14, 11/16). Not created, per the brief. Tomorrow Tue
11/17 has no shift on `Work – Shifts` and no chain on `Work – Prep Blocks`; first block READ 09:00, so
the plain title applies: `💰 LOG IT · earned today? 2 taps` 21:30–21:35 `[MAIN]` reminder 0. Written
to `schedule/proposals.md`; one `nudge-check` line (`ok: false`) appended to
`schedule/changes.log.jsonl`. **Gap noticed:** no record of a 21:30 run on Sun 11/15 (no log line, no
proposals section); the task either did not fire on the shift night or wrote nothing. Seen, not
touched: `🎞 MOVIE 🔒` 19:45–21:45 across tonight's slot; 11/17 clean (EDIT 10:30, BUILD 15:00, night
cast 20:00–23:00, nothing past 23:00); the 11/15 week build did not happen (sixth Sunday without one);
Wed 11/18 Northern Colorado shift 16:00–22:00 with chain already on the work calendars, so the 11/17
nudge should read `tmrw: shower 3:05 → PBS`. **Landmine still live:** `schedule/pbs-shifts.json` still
holds only a Discord webhook URL; untouched. Mailbox note in `codex/mailbox/to-face/`. Nothing
committed, nothing deleted. The 2026-11-15 06:45 block below stands.


**Scheduled run (2026-11-15 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Fifth run of the
morning card, on time, the first on a shift day. Reclaim tools present and authenticated; read
11/15–11/16 through Reclaim `get_schedule` (all three calendars) and `[MAIN]` through the Google
Calendar connector. No calendar write, no Reclaim write. Ran `npm run schedule:week` first this time
(it rewrites `today.md` to dashes when `pbs-shifts.json` is unreadable), then wrote
`schedule/today.md`: KEYSTONE `09:00 ✏ WRITE 60 | Dirty Plush` (first focus block; no paid block
before the call), ANCHOR `13:00 📺 PBS 1:00–7:00 · MBB vs Cal Poly · shower 12:05`, STREAK `EARN — ·
Reading 35+ days`. Shift and six chain events verified by id. EARN pick: no `active` source in
`selections.json`, so the rule falls to `w3-pick` (`💵 EARN 1h · pick your 3 legs · pause the rest`);
nothing on the calendar to rename, no ledger for a streak. Proposals appended to
`schedule/proposals.md`: today's `🚶‍♂️ WALK 45` 23:15–23:45 across the 23:00 rule (skip it, restated
from 11/12 and 11/14), LUNCH 11:00 + GEAR + EAT 12:30 double meal (left alone), Sunday rituals still
absent with their default slots inside the shift (20:00/20:45 if wanted tonight), Mon 11/16 clean.
`schedule:week` still reads `COULD NOT READ pbs-shifts.json`, seven empty days, 0 blocks. **Landmine
still live:** `schedule/pbs-shifts.json` still holds only a Discord webhook URL; untouched, William to
restore from the change log and rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing
committed, nothing deleted. The 2026-11-14 21:30 block below stands.

**Scheduled run (2026-11-14 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/14–11/15
through Reclaim (tools present, authenticated) and both work calendars through the Google Calendar
connector (one shift, six chain events, all Sun 11/15); reads only, no writes. No `💰 LOG IT` event
exists for today: the standing event has still not been enabled at a week build (seventh nudge run to
find it missing: 10/17, 10/21, 10/23, 11/03, 11/11, 11/13, 11/14). Not created, per the brief. Tomorrow
Sun 11/15 carries `📺 MTPBS: XPression – MBB vs Cal Poly` 13:00–19:00 with its chain, head
`🚿 T-55 SHOWER → PBS 1:00` at 12:05, so the line it should carry is
`💰 LOG IT · tmrw: shower 12:05 → PBS`; appended to `schedule/proposals.md`, with one `nudge-check` line
in `schedule/changes.log.jsonl` (`ok: false`). Seen, not touched: `🎞 MOVIE 🔒` 19:45–22:15 sits across
tonight's 21:30 slot; Sunday's `🚶‍♂️ WALK 45` 23:15–23:45 still crosses 23:00 (proposal to skip it
stands); no 11/15 week-build draft and no Sunday rituals on `[MAIN]`, whose default slots sit inside
the shift. **Landmine still live:** `schedule/pbs-shifts.json` still holds only a Discord webhook URL, no
shift rows; untouched, William to restore from the change log and rotate the webhook. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed, nothing deleted. The 2026-11-14 08:00 block below stands.

**Scheduled run (2026-11-14 08:00 slot, U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, William away; first
verify 12:00 MST).** `npm run verify` green on arrival (173 files, 2,785 tests) and green after
everything, same counts: every change is renderer, so no test added (docs/06 item 10). Roadmap step:
item 27, `App.tsx` `display:info` now says COULD NOT READ THE DISPLAY SCALE — THE CHROME STAYS AT 1X;
SET UI SCALE IN LOOK OR SETTINGS (CTRL+,) when the read rejects; the three `mosaic:*` chains in
`BoardCanvas.tsx` it left unread were read and already catch. Improvements: the last three bare
`.then`s in `src/renderer/` (`DragBadges.tsx` and `Explorer.tsx` drag-out, `useGesture.ts` trained
gesture) catch and speak, the explorer's bare fallback through `failureLine`. Item 27 ticked with
evidence, item 28 widened (App.tsx and useGesture.ts are CRLF too, before this run), item 29 added as
fixed. Details under "Morning maintenance 2026-11-14" below. Nothing committed, nothing deleted, no
board file touched. Mailbox note in `codex/mailbox/to-face/`. The 2026-11-14 06:45 block below stands.

**Scheduled run (2026-11-14 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Fourth run of the
morning card, on time. Reclaim tools present and authenticated; read 11/14–11/15 through Reclaim
`get_schedule` (all three calendars) and both work calendars through the Google Calendar connector
(one shift and six chain events, all Sun 11/15). No calendar write, no Reclaim write. Wrote
`schedule/today.md`: KEYSTONE `10:00 🔴 LIVE 10–1 · morning cast · title set?` (no paid block exists),
ANCHOR `none today · next 📺 PBS Sun 1:00 · MBB vs Cal Poly · shower 12:05`, STREAK `EARN — · Reading
34+ days`. EARN pick: no `active` source in `selections.json`, so the rule falls to `w3-pick`
(`💵 EARN 1h · pick your 3 legs · pause the rest`); nothing on the calendar to rename, no ledger for a
streak. `npm run schedule:week` ran: `COULD NOT READ pbs-shifts.json`, seven empty days, 0 blocks, and
it rewrote `today.md` to dashes, so the card was written again after it (brief step order noted in
proposals). Proposals appended to `schedule/proposals.md`: Sun 11/15 `🚶‍♂️ WALK 45` at 23:15–23:45
(restated from 11/12), the Sunday rituals still absent for a fifth Sunday, the LUNCH + GEAR + EAT
double meal tomorrow (left alone). **Landmine still live:** `schedule/pbs-shifts.json` still holds
only a Discord webhook URL; untouched, William to restore from the change log and rotate the webhook.
Mailbox note in `codex/mailbox/to-face/`. Nothing committed, nothing deleted. The 2026-11-13 21:30
block below stands.

**Scheduled run (2026-11-13 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/13–11/14
through Reclaim (tools present, authenticated) and both work calendars through the Google Calendar
connector (empty); reads only, no writes. No `💰 LOG IT` event exists for today: the standing event has
still not been enabled at a week build (sixth nudge run to find it missing: 10/17, 10/21, 10/23, 11/03,
11/11, 11/13). Not created, per the brief. Tomorrow Sat 11/14 has no shift, no chain, and opens with
`🎛 T-45 STREAM PREP` at 09:15 before the morning cast, so the line it should carry is the plain
`💰 LOG IT · earned today? 2 taps`; appended to `schedule/proposals.md`, with one `nudge-check` line in
`schedule/changes.log.jsonl` (`ok: false`). Seen, not touched: `🔴 LIVE 8–11 · night cast` 20:00–23:00
sits across tonight's 21:30 slot (the nudge would land mid-stream on Tue/Fri; a word for the week
build); nothing crosses 23:00 either day; `schedule/today.md` still reads Thu Nov 12, so SCHED-BUILD did
not fire this morning; no 11/15 week-build draft exists. **Landmine still live:** `schedule/pbs-shifts.json`
still holds only a Discord webhook URL, no shift rows, and `calendar.json` draws 18 empty days from it;
untouched, William to restore from the change log and rotate the webhook. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed, nothing deleted. The 2026-11-13 08:00 block below stands.

**Scheduled run (2026-11-13 08:00 slot, U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, William away; a
catch-up, ran 11:40 MST).** `npm run verify` green on arrival (172 files, 2,782 tests) and green after
everything (173 files, 2,785 tests: three new). Roadmap step: item 26, one-shot `claude -p` children
(`headless-claude.ts` `oneShotClaude`, was `once`) are tracked and killed at quit with the warm ones
(`killOneShotClaude`, `hookQuit`), held by `test/headless-oneshot.test.ts` with a real spawn (node in
claude's place). Improvements: item 23, `useBoardStore.subscribeToProcesses` toasts when a session or
service snapshot rejects, `BoardLook` says when the tile read rejects; and a dead `motionless` branch
at the end of `HologramApp`'s caption tick removed. Item 26 ticked with evidence; items 27 (`display:info`
has no catch) and 28 (`useBoardStore.ts` is CRLF in the working copy) added. Details under "Morning
maintenance 2026-11-13" below. Nothing committed, nothing deleted, no board file touched. Mailbox note
in `codex/mailbox/to-face/`. The 2026-11-12 08:00 block below stands.

**Scheduled run (2026-11-12 08:00 slot, U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, William away; ran
09:55 MST).** `npm run verify` green on arrival (172 files, 2,782 tests) and green after every change,
same counts: no test added, everything touched is renderer (docs/06 item 10). Roadmap step: item 22,
the four hidden-window timers (`App.tsx` usage routes, `FableCores.tsx`, `CalendarBlock.tsx`,
`JarvisDock.tsx`) now go through `useVisibleInterval`. Improvements: item 23, `CalendarBlock` retries a
failed read every 30 s and says so, `FableCores.pull` and the three bare `.then`s in `AwayScreen.tsx`
catch and speak (a failed wake now drops to the report view); and the two hologram comments calling
`standby` "not in the contract" corrected. Items 22 and 23 ticked with evidence; items 25 (standby
branches are guards) and 26 (one-shot fallback processes untracked at quit) added. Details under
"Morning maintenance 2026-11-12" below. Nothing committed, nothing deleted, no board file touched.
Mailbox note in `codex/mailbox/to-face/`. The 2026-11-12 06:45 block below stands.

**Scheduled run (2026-11-12 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** Third run of the
morning card, on time. Reclaim tools present and authenticated; read 11/12–11/13 and 11/07–11/15 through
Reclaim `get_schedule`, and both work calendars through the Google Calendar connector (which worked
again; empty 11/12–11/13). No calendar write, no Reclaim write. Wrote `schedule/today.md`: KEYSTONE
`🔴 LIVE 10–1` 10:00 (no EARN block exists), ANCHOR none today, next `📺 PBS Sun 1:00 · MBB vs Cal Poly`
shower 12:05, STREAK `EARN —` (no ledger) `· Reading 32+ days` (a ✅ on `📖 READ 30 | book` every day
10/11–11/11). EARN pick by the rule: still no `active` source, so `w3-pick` again, `💵 EARN 1h · pick
your 3 legs · pause the rest`; nothing to rename. Ran `npm run schedule:week`: `COULD NOT READ
pbs-shifts.json`, `week.html` seven empty days, `calendar.json` 0 blocks, `today.md` overwritten
afterwards with the real card. Eight proposal lines appended to `schedule/proposals.md`: nothing crosses
23:00 today or tomorrow (Friday's night cast ends at 23:00 exactly); Sun 11/15 has `🚶‍♂️ WALK 45` at
23:15 after the shift (skip that instance); Sunday rituals absent for a fourth Sunday and their default
slots sit inside the 11/15 shift. Nothing moved. **Landmine still live:** `schedule/pbs-shifts.json`
holds only the Discord webhook URL (sixth scheduled run to find it); untouched, William to restore from
the change log and rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed,
nothing deleted. The 2026-11-12 small-hours block below stands.

**Scheduled run (2026-11-11 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/11–11/12
through Reclaim (tools present, authenticated); reads only, no writes. No `💰 LOG IT` event exists for
today: the standing event has still not been enabled at a week build (fifth nudge run to find it
missing: 10/17, 10/21, 10/23, 11/03, 11/11). Not created, per the brief. Tomorrow 11/12 has no shift, no
chain, and opens with `🎛 T-45 STREAM PREP` at 09:15 before the morning cast, so the line it should
carry is the plain `💰 LOG IT · earned today? 2 taps`; appended to `schedule/proposals.md`, with one
`nudge-check` line in `schedule/changes.log.jsonl` (`ok: false`). Seen, not touched: `🎞 MOVIE 🔒`
19:45–21:45 sits across tonight's 21:30 slot; nothing crosses 23:00 either day; both work calendars
are empty until the 11/15 shift; no 11/08 SCHED-WEEK draft exists (fourth Sunday running) and
`schedule/today.md` still reads Sat Nov 7, so SCHED-BUILD has not fired since 11/07. **Landmine still
live:** `schedule/pbs-shifts.json` still holds only a Discord webhook URL, no shift rows, and
`calendar.json` draws 16 empty days from it; untouched, William to restore from the change log and
rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 11/11 night
block below stands.

**Session (2026-11-11, night, U3 JARVIS-PRIME, William present then away): the second wave of five
agents; VoiceStudio measured.** William's word: "continue working on JARVIS Voice from both the
animation and UI modernization aspect to the actual efficiency and responsiveness." Five Opus agents,
ownership by file, all finished; typecheck green; the serial suite's final count is in the terminal
(the agents' own last runs: 2,767 passed, 3 skipped, 0 failed). **Landed, uncommitted, unseen on any
screen:** (1) one warm `claude -p --input-format stream-json` process per role
(`services/headless-claude.ts` `WarmClaude`, `/clear` after every turn, recycled at 20 turns/15 min,
idle-killed at 10 min; planner 3.8 s → 1.1 s, conversation 3.6 s → 0.7 s measured; pre-warmed on
voice-on, voice restore at boot, and hologram open); (2) the orb (`packages/shared/orb.ts`, globe.ts
vertex noise + Fresnel rim, GLSL compiled on ANGLE in a throwaway Electron, renders in the session
scratchpad); (3) the window's chrome (`ui/hologram.css` token layer, fixed rows so the globe never
resizes with state, caption 22 px at the 480 window, `test/hologram-css.test.ts` guards blur/scale);
(4) bookmarks by voice (`services/bookmarks.ts` reads a copy of Firefox `places.sqlite` + Chrome/Edge
JSON; STREAM MANAGER resolves from the real profile), ask-when-unsure (one question, ≤ 3 options, 45 s)
and `userData/phrasebook.jsonl` tiers 1–2; a `url` step opens only a catalogued bookmark or named
site, checked in the grammar, `normalisePlan` and `runStep`; catalogue carried on
`DesktopStatus.catalogue` into the board store (my hook); (5) the pre-roll ring (`voice.preRollMs`,
default 3000: the capture window keeps the mic open with 3 s in memory while voice is ON, reports
`standby`, docs/07 row rewritten; recovers "So what is on my calendar…" where the old capture heard
"my calendar…") and an opt-in streaming-ASR backend `voice.asr: 'voicestudio'` (VoiceStudio WS,
parakeet-tdt-v3; measured NO faster than whisper on its own; the gain is `END_SILENCE_MS_STREAMING`
600 ms with whisper and VoiceStudio raced at the quiet end: 571–650 ms vs 1,151–1,177 ms). **Landmine:**
VoiceStudio's configured LLM is Anthropic (claude-opus-5-5, an API key William entered) and its
sherpa handlers send the session's text there for a "summary" when our socket closes — text, not
audio, but off the machine and billed. `voice.asr` stays `whisper` (default) until he turns that off
in VoiceStudio; docs/07 says so. **VoiceStudio (docs/12 Part A table):** OmniVoice first audio 1,182 ms
(F5 1,142; gate ≤ 1,000 missed by 182 ms); `/ws/tts` renders whole sentences; `effect_preset` must be
`raw` (fixed in speech.ts and the probe); the "over a minute" was the first engine load (49 s);
IndexTTS 2.5 INSTALLED (the UI's error was wrong; the log says 18:52 success) but 403
`model_licence_required` until his click; CosyVoice's install died at a 120 s import probe (retry when
the disk is quiet). C: is at 9.8 GB free with 56 GB of VoiceStudio on it (hf_cache 26 GB, data 20 GB,
runtime 9.6 GB); his Settings > Storage wrote `OMNIVOICE_CACHE_DIR='Z:\VoiceStudio'` (the program
folder) without moving files; `private/voicestudio/relocate-models.ps1` moves the cache to
`Z:\VoiceStudio-data\models` and rewrites that line (he runs it with VoiceStudio closed). **His
decisions:** restart SkynetOS and look (orb, chrome, caption size, strip states); pre-roll default-on
stays?; the 600 ms end stays opt-in?; whisper/VoiceStudio race at the end; IndexTTS licence then
`npm run voicestudio:probe -- --engine indextts2` and the blind listen; `speech.backend` to
`voicestudio` only on his word. Not built: speculative acknowledgement, teach-by-voice bracket,
self-docking, the embedding tier, Part B Phase 1. Nothing committed (106 changed files, 43 new).

**Session (2026-11-11, late afternoon → evening, U3 JARVIS-PRIME, William present): the hologram
rebuilt by five agents; VoiceStudio removed for space; the disk cleared.** Session was cut off once at
15:39 with four Opus agents mid-build; all were resumed by message and finished, a fifth (voice only)
added. **Landed, uncommitted (68 files, 26 new):** word-by-word caption synced to speech
(`holo-caption.ts`, `HoloCaption.tsx`; words from the SAPI WORD events or estimated from the levels
timeline); audio-reaction system (`holo-reaction.ts`, `hud.ts`, wisps/post: per-state envelopes,
signed bands, spectrum ring, pulse rings, oscilloscope ribbon clamped inside the canvas); the globe
(spin-to-face pins, four moons at 1.42–1.48 radii, tendrils, 270° dashed trails ~3 px, depth sorting
and occlusion); action cinema (`actions.ts`: program carousel on launch, typing fill paced to the
helper, image/video/model holograms, ghosted centre cross-fades; `desktop:state` enriched); voice-only
launch (`--voice-only`, `npm run voice`, tray "JARVIS Voice only", board closable, `shouldQuitOnClose`,
sentences without a board). Each agent appended a DECISIONS entry; docs/11 and docs/07 updated by
them; I added the voice-only judgement calls and the five-agent method to DECISIONS. **Verify:**
typecheck green, validate:board green, 2,570/2,572 serially (perf-command and watch-plan are timing
tests failing under a 100 %-busy disk; both pass when quiet). **Nobody has seen it on a screen**:
William's running copy predates all of it; he restarts SkynetOS to look. **VoiceStudio:** William
uninstalled it (C: full); on his word I deleted its model cache (22.7 GB), runtime (9.8 GB), uv
cache (8.2 GB), three old FL Studio installers (3.2 GB) and emptied the Recycle Bin: 35.9 GB freed,
C: at 55.1 GB. The old C:\JARVIS (an August Python Twitch-chat assistant, no git, keys in .env) went
to the Recycle Bin, not deleted outright; its desktop shortcut is in `_Review 2026-11-11`. The
`voicestudio` speech backend stays built and untested; the probe and `jarvis-spike` voice must be
redone when he reinstalls VoiceStudio on another drive. Nothing committed.

**Same session, evening (2026-11-11): VoiceStudio backend built; planner re-run; findings.** William
ran the planner (typed notepad line OK, 9.8 s turn) and tried the mic: turn 3 took 21 s, which was
the F5 server loading the fine-tuned checkpoint on first use (jumbled voice = that 1,500-step
checkpoint); turns 4–5 heard only "so" (capture started late); "open my stream manager in firefox"
went to the board (a Firefox bookmark, STREAM MANAGER, in the vids & streams folder; the grammar has
no bookmarks and the planner drops `url`). VoiceStudio 0.5.7 installed by him; its backend answers on
:3900; `npm run voicestudio:probe` (`prime/tools/voicestudio-probe.ts`) created voice `jarvis-spike`
(id 4762841b) from his best clip and is blocked on the OmniVoice licence click in its Model Catalogue.
**Built:** `speech.backend: 'voicestudio'` (`packages/shared/speech.ts` union + `isServerBackend`,
`voiceStudioSettings`; `src/main/services/speech.ts` health via /.well-known, POST /generate as a
form, no warm route, never started by us; labels; tests in test/speech*.test.ts; docs/07 two rows;
docs/11 backend table row). Typecheck green, 2,398 tests green. Not yet heard. `docs/12-ASSISTANT.md`
gained Part C: the three log facts and a per-feature table (bookmarks by voice, ask-then-remember,
phrasebook tiers, teach-by-voice over TRAIN ACTION, self-docking hologram, 3 s pre-roll ring buffer,
streaming ASR + speculative ack, the orb recipe, UIA-first control) with the repos two research agents
found, and a build order. Settings untouched: `speech.backend` is still `server`; switching to
`voicestudio` with `speech.voicestudio.voice: "4762841b"` is the next step once the probe passes.
Nothing committed. Upstream clones for reading: `C:/dev/VoiceStudio` (shallow).

**Same session, later (2026-11-11): VoiceStudio and the assistant roadmap.** William asked whether
`VoiceStudio` (debpalash/VoiceStudio: local ElevenLabs alternative, Electron + Python, 20 TTS and 11
ASR engines, loopback API on :3900 with streaming ASR, 108k stars) could improve JARVIS Voice, and for
a path to a "better Cortana". Written: `docs/12-ASSISTANT.md` (PROPOSED). Verdict: a two-hour spike
behind a gate (TTFA ≤ 1,000 ms for a 6-word line vs F5's measured 1,142, or ASR partials ≥ 400 ms
before whisper's final), adopt as a backend only if it passes; the pages give no latency numbers.
Assistant: keep headless `claude -p` on the Max plan as the brain, give it ONE MCP server of ours
(`observe`, `launch`, `focus`, `place`, `click`, `keys`, `scroll`, `wait`, clipboard, `open_file`
under trusted roots, `board`, `ask`, `done`), a loop in main with 25-call/120-s caps and the existing
halt, vision behind its own user-only switch; seven phases sized. Step zero is William running the
planner built 2026-09-27, which has never touched the desktop. Artifact "JARVIS Assistant Plan"
published for his two decisions (spike yes/no; start Phase 1). Nothing built, nothing committed.
`codex/index.md` gained the doc's line.

**Session (2026-11-11, U3 JARVIS-PRIME, William present): desktop reorganisation, Fences 5.9.1.3.**
Inventory: 106 desktop icons (OneDrive Desktop 70 + Public Desktop 37), 46 in no fence; 6 Steam
shortcuts to uninstalled games, 2 dead .lnk, a stray Firefox.exe stub, 3 dead store-app shortcuts.
Draft 1 published as an artifact (Desktop Draft 1); William approved it minus COMMS and the 00 MR
CENTIGRADE portal. **Applied:** 11 fences (GAMES 27, MY GAME TOOLS 4, STREAM 6, LAUNCHERS 5 on the
primary; APPS 8, INTERNET 7, MEDIA 6, SYSTEM 10 on the left 1080p; WRITING 4 new shortcuts, PROJECT
FOLDERS 4, Downloads portal on the portrait), 29 items MOVED to `OneDrive\Desktop\_Review 2026-11-11\`,
nothing deleted. Plan, script, rollback .reg and format notes in `private/desktop/` (gitignored).
Landmine learned: Fences' layout lives in `HKCU\Software\Stardock\Fences` plus a per-monitor-config
copy, but the drawing module runs inside Explorer and keeps the old layout in memory; writing the
registry needs Fences.exe stopped AND an Explorer restart. Nothing committed. The 11/07 block below stands.

**Scheduled run (2026-11-07 06:45 slot, U1 CC-SECRETARY, SCHED-BUILD, William away; caught up 09:59
MST).** Second run of the morning card. Reclaim tools present and authenticated; read 11/07–11/08 and
10/11–11/06 through Reclaim `get_schedule` (which returned `[MAIN]`, `Work – Shifts` and `Work – Prep
Blocks` together). **The Google Calendar connector refused every read** (`Incompatible auth server: does
not support dynamic client registration`), new today; Reclaim covered all three calendars so nothing was
missed, but the connector that wrote the 28 November events on 11/06 is not reachable from this session.
No calendar write, no Reclaim write. Wrote `schedule/today.md`: KEYSTONE `🔴 LIVE 10–1` 10:00 (no EARN
block exists), ANCHOR `📺 PBS · VB vs Northern Arizona` 16:00, shower 15:05, STREAK `EARN —` (no ledger,
template only) `· Reading 27+ days` (a ✅ on `📖 READ 30 | book` every day 10/11–11/06). EARN pick by the
rule: still no `active` source, so `w3-pick` again, `💵 EARN 1h · pick your 3 legs · pause the rest`;
nothing to rename. Ran `npm run schedule:week`: `COULD NOT READ pbs-shifts.json`, `week.html` seven empty
days, `calendar.json` 0 blocks, `today.md` overwritten afterwards with the real card. Seven proposal
lines appended to `schedule/proposals.md`: DINNER 23:00 tonight (skip it; GEAR + EAT is the meal),
SKYNET 22:45–23:45 and the LUNCH/DINNER pair tomorrow (one move set, ends 22:30), Sunday rituals absent
for the third Sunday, the shifts file, the connector. Nothing moved. **Landmine still live:**
`schedule/pbs-shifts.json` holds only the Discord webhook URL (fifth scheduled run to find it; SkynetOS
was running and rewrote `calendar.json` at 09:49 from the same empty input, so both K1 panes show
nothing while the live calendar has two shifts this weekend). Mailbox note in `codex/mailbox/to-face/`.
Nothing committed, nothing deleted. The 11/06 block below stands.

**Session (2026-11-06 afternoon, U1 CC-SECRETARY, William present).** He dropped the "November
Athletics Crew Lists" email and asked for his shifts on the calendar. Six rows carry his name; read
back, approved in session. **Written, 28 events, all verified by the connector's response in Mountain
time:** four shifts on `Work – Shifts` (Sat 11/07 XPression VB vs Northern Arizona 16:00–22:00, Sun
11/08 Replay WBB vs Portland 12:00–17:00, Sun 11/15 XPression MBB vs Cal Poly 13:00–19:00, Wed 11/18
Camera 4 (Wireless) VB vs Northern Colorado 16:00–22:00; end = game start + 3 h, estimated; popup 60)
and six chain events per shift on `Work – Prep Blocks`. Logged by event id in
`schedule/changes.log.jsonl` (9 lines). The two rows already past (11/02, 11/05) skipped on his word.
No stream overlapped. **Open:** Reclaim re-planned and put `🍽 DINNER 60` at 23:00–23:45 on Sat 11/07
and `🧠 SKYNET 60` at 22:45–23:45 on Sun 11/08; flagged, nothing moved. **Landmine still live:**
`schedule/pbs-shifts.json` still holds only the Discord webhook URL, so it was not written and
`week.html` / the calendar panes do not show the new shifts. `codex/projects/scheduleos.md` updated
(state, the "how the schedule arrives" blocker answered). Nothing committed, nothing deleted. The
11/03 nudge block below stands.

**Scheduled run (2026-11-03 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 11/03–11/04
through Reclaim (tools present, authenticated) and the three Google calendars; reads only, no writes.
No `💰 LOG IT` event exists for today: the standing event has still not been enabled at a week build
(fourth nudge run to find it missing: 10/17, 10/21, 10/23, 11/03). Not created, per the brief. Tomorrow
11/04 has no shift, no chain, and opens with `✏ WRITE 60` at 09:00, so the line it should carry is the
plain `💰 LOG IT · earned today? 2 taps`; appended to `schedule/proposals.md`, with one `nudge-check`
line in `schedule/changes.log.jsonl` (`ok: false`). Seen, not touched: `🔴 LIVE 8–11 · night cast`
20:00–23:00 sits across tonight's 21:30 slot; both work calendars are empty for 11/03–11/04; no 11/01
SCHED-WEEK draft exists in `proposals.md`. **Landmine still live:** `schedule/pbs-shifts.json` still
holds only a Discord webhook URL, no shift rows; untouched, William to restore from the change log and
rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 11/03 evening
block below stands.

**Then, 2026-11-04 (same session, William present).** Stream Deck cutscenes: William confirmed the cause and retargeted tonight's scene himself; the OVL - Stream Tools nesting is the post-stream fix. obs-shaderfilter 2.6.1 installed once OBS was closed (2.5.1 backed up). StreamFX scoped in `codex/projects/streamfx.md`, no build. **ChessOverlay** (`C:/StreamTools/ChessOverlay`, found via the Desktop CHESSBOARD shortcut; no codex entry before today): added the panel's "Reconnect chess.com" button (`POST /reconnect`, heartbeat reply `resync:true`, status `reconnect` block, userscript v3.1 with `pieces`/`page` diagnostics); verified with `src/test/reconnect-e2e.js` on port 8766 (10/10) and `npm test` (23/23). Backups `*.bak-2026-11-04-hands` beside server.js, panel.html and both userscript copies. His clicks: paste the v3.1 userscript into Tampermonkey; run from `Start-Dev.bat` until the exe is rebuilt. Nothing committed (ChessOverlay has no git). Paused until he says go after the stream.

**Session (2026-11-03 evening, U3 JARVIS-PRIME, William present, stream in an hour).** Four stream
asks. (1) **StreamFX:** not installed anywhere on the machine and the live collection `STREAM 2026 V3`
uses no StreamFX filter or source; no fork has a build past 0.12.0b299 (2023), nothing for OBS 30+.
Composite Blur, 3D Effect, Advanced Masks and Stroke Glow Shadow are loaded and cover its main uses.
Upstream `Xaymar/obs-StreamFX` cloning into `C:/dev/StreamFX` (slow network; a port to OBS 33 / Qt
6.11 is a multi-session C++/CMake job, not started). (2) **Poll overlay** fixed by a fork: the dock's
saved "hide while no votes for 1 min" default closed the gate on every poll start; relay now opens it
unconditionally, default 0, row hidden; relay restarted on the new code. (3) **Announcer "Show again"**
built: `repeatSeconds`, stop endpoint, pill row and STOP REPEAT in the panel; not persisted across a
relay restart. (4) **Stream Deck DEAD/SPONSOR keys** diagnosed, not fixed on disk: Routines targeting
the item inside `01 [LIVE] AMONG US` only; his clicks in the Stream Deck app. Also
**obs-shaderfilter** 2.5.1 fails on OBS 33.0.1; 2.6.1 staged at `C:/dev/Stream/obs-shaderfilter-2.6.1/`
with an install .bat; installed once he closed OBS (2.5.1 backed up beside it); unverified until OBS
next starts. Full table in `C:/dev/Stream/STREAMERBOT-SETUP.md` 2026-11-03;
`codex/projects/streaming.md` state line added. Backups `*.bak-2026-11-03-hands` beside every
stream-tools file changed. Nothing committed, nothing deleted. The 11/01 wordcount block below stands.

**Scheduled run (2026-11-01 20:00 slot, U3 JARVIS-PRIME, T1 WEEKLY WORDCOUNT on StoryOS, William
away; caught up 2026-11-01 23:56 MST).** Both deltas 0: `PANIC_NovelRoughDraft.docx` and
`Dirty Plush - Novel 063026.docx` carry the same mtime, `dcterms:modified` and `cp:revision` (206,
2300) the 10/25 run recorded, and no `.docx` under Documents or OneDrive/Documents is newer than
2026-10-18. F1/F2/F3 still REPLACE_ME, both phantoms still unticked, no bible file. **Last week's
word figures could not be reproduced** (the script lived in gitignored scratch; nine
reconstructions of the prose method disagreed; paragraph counts 253/409 matched exactly, so same
text). Pinned the method as `prime/tools/wordcount.ts` (`npm run wordcount`: dependency-free .docx
reader, reads the StoryOS board's document nodes and phantoms, no Word process) and re-based the
ledger on its figures, 5,116 and 8,638, with the discrepancy stated in the week's section of
`codex/journal/wordcount.md`. Next week's delta is the first meaningful one. Typecheck green,
validate:board green; full verify not run (the brief leaves the code alone; the only code change is
the new tool plus its package.json line). Also touched: `prime/toolbox.md` (tool row), `prime/log.md`
(entry), `docs/DECISIONS.md` (2026-11-01 entry), `codex/index.md` (journal line). Mailbox note in
`codex/mailbox/to-face/`. Nothing committed, nothing deleted. One next action for William:
unchanged, tick `ph_panic_rough_draft` and `ph_dirty_plush_novel` on StoryOS. The 10/26 08:00
block below stands.

**Scheduled run (2026-10-30 08:00 slot, U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, William away;
first verify 09:50 PDT, so this was the laptop WF_LaptopMain).** `npm run verify` was GREEN on
arrival (154 files, 2,394 tests), the first morning run since 2026-10-03 to find it so. Roadmap step:
"Known issues" 22 closed, the last four timers that ran in a hidden window (`App.tsx`'s usage-route
scan, `FableCores`, `CalendarBlock`, `JarvisDock`'s quote) now on `useVisibleInterval`. Three
improvements, all "Known issues" 23: the calendar pane retries a failed read on its minute tick and
says so; the away screen's three uncaught reads now report, and a failed wake drops to the report
instead of leaving every key swallowed; the Fable line keeps its last state and names a failed poll.
Verify green after each change, same counts. Found, not fixed: five more `.then` calls without a
`.catch` (roadmap 25) and the Fable line's invisible first-read failure (roadmap 26). Details under
"Morning maintenance 2026-10-30" below; reasoning in docs/DECISIONS.md, same date. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed; no board file touched. The 06:45 block's two laptop
landmines (clock an hour behind Mountain, double-fire if the desktop is open) apply to this run.

**Scheduled run (2026-10-30 06:45 slot, U1 CC-SECRETARY, T1 SCHED-BUILD, William away; fired on the
laptop WF_LaptopMain at 06:46 PDT = 07:46 Mountain).** Reclaim tools present and authenticated; Google
Calendar connector present. Six reads (Reclaim 10/30–10/31, Reclaim 10/17–10/29 for the streak, the
calendar list, `[MAIN]` 10/30–10/31, `Work – Shifts` and `Work – Prep Blocks` 10/30–11/13), no calendar
write, no Reclaim write. Wrote `schedule/today.md`: KEYSTONE 20:00 `🔴 LIVE 8–11 · night cast · title
set?` (no EARN block and no BUILD block today, so the stream by the 10/24 precedent); ANCHOR 19:15
`🎛 T-45 STREAM PREP · scenes+chat+update` (the only other fixed-time block; no shift today); STREAK
`EARN — · Reading 28+ days` (`📖 READ 30 | book` ticked every day 10/02–10/29 across yesterday's read and
this one). EARN pick by the brief's fallback is Prolific: `private/finance/selections.json` is not on this
machine, and nothing exists to rename. Ran `npm run schedule:week`: 0 shifts, 0 events, seven empty days;
`week.html` and `calendar.json` regenerated empty, its `today.md` overwritten with the real card
afterwards. Five lines appended to `schedule/proposals.md`: the Prolific fallback, no November shift on
either work calendar through 11/13, no quiet-rule violation 10/30 or 10/31 (the night cast ends 23:00 on
the line, MOVIE ends 22:15), the keystone and anchor choice, and the streak count. The two laptop
landmines from the 10/29 06:45 block (clock an hour behind Mountain, double-fire if the desktop is open)
apply to this run unchanged. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 10/29
21:30 block below stands.

**Scheduled run (2026-10-29 21:30 slot, U1 CC-SECRETARY, T2 SCHED-NUDGE, William away; fired on the
laptop WF_LaptopMain at 21:30 PDT = 22:30 Mountain).** Reclaim tools present and authenticated; Google
Calendar connector present. Three reads (Reclaim 10/29–10/30, `[MAIN]` 10/29–10/30 full-text "LOG IT",
`Work – Shifts` 10/30), no calendar write, no Reclaim write. No `💰 LOG IT` event on `[MAIN]` for 10/29:
fourth consecutive run to find it missing (10/17, 10/21, 10/23, 10/29); not created, per the brief.
Tomorrow's first block is `✏ WRITE 60 | Dirty Plush` 09:00 and no shift exists 10/30, so the title it
should carry is the plain `💰 LOG IT · earned today? 2 taps`. One proposal line appended to
`schedule/proposals.md`; one `nudge-check` line (`ok: false`) appended to `schedule/changes.log.jsonl`,
which is new on this machine (the desktop's copy holds the earlier lines and the recoverable shift rows).
Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 06:45 block below stands, and its two
landmines (laptop clock an hour behind Mountain, double-fire if the desktop is open) apply to this run.

**Scheduled run (2026-10-29 08:00 slot, U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, William away;
first verify 12:29).** `npm run verify` was RED on arrival: `test/watch-plan.test.ts` "survives
`gradlew clean`" waited 8 s for a `removed` that never came, the roadmap "Known issues" 19 fault
from 2026-09-26. Alone it passed three of three; the cause is a window, not a slow disk:
`watchBoard` returned before chokidar had opened its handles, and a folder deleted in that window
is never reported (chokidar swallows the ENOENT and watches nothing). Reproduced deterministically
with a scratch script, then fixed: `watchBoard` now resolves on chokidar's `ready` (bounded 2 s),
the test's blind 300 ms sleep is gone, and a third test pins the window. Three full verifies green
after: 154 files, 2,394 tests. Per the brief a red verify is the day's only job, so no survey and no
other roadmap step. Details under "Morning maintenance 2026-10-29" below; reasoning in
docs/DECISIONS.md, same date. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The
06:45 block below stands, and its two landmines (laptop clock, double-fire) apply to this run too
if it is the laptop.

**Scheduled run (2026-10-29 06:45 slot, U1 CC-SECRETARY, T1 SCHED-BUILD, William away; fired on
the laptop WF_LaptopMain, whose clock is Pacific, so 06:45 PDT = 07:45 Mountain).** Reclaim tools
present and authenticated; Google Calendar connector present. Five reads (Reclaim 10/29–10/30, the
three Google calendars, Reclaim 10/02–10/15 and 10/16–10/28 for the streak), no calendar write, no
Reclaim write. Wrote `schedule/today.md`: KEYSTONE 15:00 `🛠 BUILD 60 | FormatPhantom` (no EARN block,
so BUILD by the 10/24 precedent); ANCHOR 10:00 `🔴 LIVE 10–1 · morning cast · title set?` (no shift
today); STREAK `EARN — · Reading 27+ days` (`📖 READ 30 | book` carries a tick on every day 10/02–10/28,
the whole window read). EARN pick by the brief's fallback is Prolific: `private/finance/selections.json`
is not on this machine (`private/` is desktop-only, gitignored), and nothing exists to rename. Ran
`npm run schedule:week`: 0 shifts, 0 events, seven empty days; `week.html` and `calendar.json`
regenerated empty, its `today.md` overwritten with the real card afterwards. Four lines in
`schedule/proposals.md` (new on this machine; the desktop's copy with the 10/17–10/25 entries is
separate): the Prolific fallback, no November shift on `Work – Shifts`/`Work – Prep Blocks` through
11/12, no quiet-rule violation 10/29 or 10/30 (MOVIE ends 22:15, the night cast ends 23:00 on the
line), and the keystone choice. **Two landmines for this run:** (1) this is the laptop, so the
secretary ran without `private/`, `schedule/pbs-shifts.json` or the drop's spec files, and the
desktop will fire the same 06:45 slot if SkynetOS is open there (the double-fire noted on 10/29
02:45 below); (2) the laptop's system clock is PDT while every calendar is `America/Denver`, so every
scheduled slot here lands an hour late in Mountain time. Mailbox note in `codex/mailbox/to-face/`.
Nothing committed. The 10/29 02:45 laptop block below stands.

**Laptop session (2026-10-29 02:15–02:45 PDT, WFLaptopMain, William present): the repo launches
here again; what the laptop still lacks to carry Prime and CI.**

**Why it would not launch.** `npm run dev` on the laptop built main and preload, started Electron,
and then sat: a main process with a GPU and a network helper and no renderer, for an hour. The
laptop's `node_modules` dated from 2026-09-09 and six packages added to `package.json` since
(`omggif`, `jsqr`, `qrcode-generator`, `electron-updater`, `@mediapipe/tasks-vision`,
`@types/omggif`) were never installed; the main bundle imports `omggif` at module load, so main
threw before `whenReady` and Electron held its error dialog open with no window. `npm install`
fixed it (10 packages added). Relaunched with captured output: `[instance] primary copy`, board
painted at 3.0 s, `[control] listening`, scheduler started. `npm run verify` green here: 154
files, 2,393 tests. **Rule worth keeping: after `git pull` on either machine, run `npm install`
before `npm run dev`; a stale node_modules fails as a silent headless Electron, not as an error
in the terminal.** The first stuck copy (the user's terminal from 02:18) was left for him to
Ctrl+C; the permission layer refused to kill it.

**What the laptop has.** Claude Code 2.1.312 signed in (claude.ai), `gh` signed in as
WilliamFischer02 with scopes `gist, read:org, repo` (no `admin:org`, so org runners and org
variables are read-only 403 from here), WSL Ubuntu-24.04 with systemd, cmake and gcc, and the
repo-level runner `WFLaptopMain-formatphantom` (labels `self-hosted, Linux, X64, formatphantom`,
registered under the old `WilliamFischer02/FormatPhantom` URL, which GitHub carried across the
transfer). It is enabled as a systemd unit and ran a real FormatPhantom job at 09:32 UTC today
the moment WSL came up. No Tailscale, no Windows runner, no `private/` folder (gitignored, so
finance ledger, mail credentials and schedule events exist only on the desktop), no
`C:/dev/jarvis-mail` or `C:/dev/jarvis-editor` (desktop-only, not on GitHub), no `JARVIS mail
sort` task, SkynetOS autostart OFF.

**The laptop runner's real fault: nothing keeps WSL alive.** `journalctl --list-boots` shows the
distro boots only while someone has a WSL window open (minutes at a time; one long boot 10/10 to
10/16 while a terminal sat open). With no session, WSL idles the distro out and the runner goes
offline with it. The desktop fixed the same thing with a logon task (`autostart-wsl-runner.ps1`,
which lives only on the desktop, uncommitted). The equivalent for the laptop is written at the
scratchpad path named in the session's final message and in docs/DECISIONS.md 2026-10-29;
registering it was refused by the permission layer as persistence, so it is William's to run.

**Landmine, new: two machines, one board, one scheduler each.** The scheduler keys its state on
`scheduler-state.json` in userData, per machine, with no machine affinity on `task.scheduled`
nodes. The laptop's copy saw all nine tasks for the first time at 09:30 UTC today and will fire
them on their next slots exactly as the desktop does, so with SkynetOS open on both, every
scheduled run (morning maintenance, SCHED-BUILD, the nightly journal, the Sunday finance review)
happens twice, with two journal notes and two mailbox notes. Before leaving SkynetOS open on the
laptop as a matter of course, either untick the task nodes here (local only is not possible, the
board is in git) or add a machine affinity field to `task.scheduled`; the latter is a docs/06 +
schema + DECISIONS change and was not started.

**Also seen, not touched:** `C:/dev/TruthQuestRetro` on the laptop is 5 commits ahead of
origin/main (M20-B and M20-C, 2026-10-09, Rig Lab Bones and Clips) and never pushed; its
workflows still say `ubuntu-latest`/`windows-latest` because PR #2 (`ci/self-hosted-runners`) is
open and unmerged. `C:/dev/StackAssembler` is 13 behind and retired. Root board paths `Z:/` and
`Z:/DOWNLOADS/...` (u_drive_audit, f_sock_in_my_drawer) are broken on the laptop, no Z: drive.

Nothing committed. The 10/26 blocks below stand.

**Scheduled run (2026-10-26 08:00 slot, U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, William away;
caught up 13:20 MDT).** `npm run verify` was RED on arrival and had been since 2026-10-20:
`test/board-types.test.ts` pinned seven room boards and William's commit `53da08b` added the eighth,
`board/phantomos/room.board.json` (D7 on root). The board validates; only the pin was stale. Updated
the pin to eight rooms naming `phantomos`. Verify green after: 154 files, 2,393 tests. Per the brief,
a red verify is the day's only job, so no survey, no other improvement and no roadmap step. Why it
sat red: the away passes cannot run Bash and the other scheduled runs do not verify; this task last
fired 2026-10-03. Details under "Morning maintenance 2026-10-26" below. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed. The 10/25 20:00 block below stands.

**Scheduled run (2026-10-25 20:00 slot, U3 JARVIS-PRIME, T1 WEEKLY WORDCOUNT on StoryOS, William
away; ran 2026-10-26 11:22 MDT).** First firing to reach a session: the node's notes say it failed every
week since 2026-09-28 as `jarvis.headless`. All three StoryOS document nodes (F1, F2, F3) still
carry `C:/Users/REPLACE_ME/...` paths and resolve to nothing, so the files the room's own unticked
phantoms name were counted: `PANIC_NovelRoughDraft.docx` 5,307 words (last modified 2025-06-23) and
`Dirty Plush - Novel 063026.docx` 8,988 words (2026-10-01 11:32). Neither was written to during the
week, so both deltas are 0; no earlier ledger existed, so these are the baseline. No file found for
the series bible. Wrote `codex/journal/wordcount.md`, a new running ledger with the method at the
top and one section appended per week. No board edit, no Word process, no network. One next action
for William: tick `ph_panic_rough_draft` and `ph_dirty_plush_novel` on StoryOS so F1 and F2 bind
to the real files. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 10/25 18:45
block below stands.

**Then, same session, William present (2026-10-26 11:30 MDT):** CI checked on request: all six
self-hosted runners online and backed by live services (3 Windows services Running, 3 WSL systemd
units active), real jobs through all of them this morning; the 10/17 line "the Windows runner has
never executed a job" is stale (85/50/54 jobs). StackAssembler Release had one failed run on
10/17, moot since: **William retired StackAssembler** ("gone, I no longer want to develop it").
Marked RETIRED in `codex/projects/stackassembler.md` and `codex/index.md`, dated the boundary line
in `magictrainer.md`, wrote Prime's memory `stackassembler-retired.md`, withdrew `ph_stackassembler`
from `board/root.board.json` by direct edit because SkynetOS was closed (validate green, root now
3/4 phantoms, **no snapshot, Ctrl+Z will not undo it, git will**). GitHub repo left up and
unarchived: his click. Reasoning in docs/DECISIONS.md 2026-10-26.

**Scheduled run (2026-10-25 18:45, U1 CC-SECRETARY, T3 SCHED-WEEK, William away).** First firing of
the Sunday week-build draft. Reclaim tools present and authenticated; read 10/25–11/07 through Reclaim (137
events on `[MAIN]`) and 10/25–11/08 on `[MAIN]`, `Work – Shifts` and `Work – Prep Blocks` through the
Google Calendar connector. No calendar write, no Reclaim write. Wrote the week draft at the top of
`schedule/proposals.md`: anchors Mon 10/26–Sun 11/01 are the four recurring casts and nothing else; the
PROPOSED chain section is empty because no shift after today exists on any calendar and the October crew
list is exhausted; the hour budget is 71.0 h (streams 15, income 3, hobbies 15.5, meals 12.25, MOVIE 11,
EDIT 3, SKYNET 3), under the 85 h ceiling so §3 trims nothing; the five §6 questions carry last week's
answers from the calendar (two shifts 10/24–10/25, Tue/Thu/Fri/Sat casts, no off days, no appointments,
READ/EDIT/UPDATE SYSTEMS past 23:00 to never-again). The earlier proposal entries were kept beneath the
draft rather than overwritten: they are open proposals, not a prior draft, and the brief says delete
nothing. Still absent from the calendar: OFF DAY, MONEY SUNDAY, WEEK BUILD, LOG IT, any EARN block.
**Landmine still live:** `schedule/pbs-shifts.json` holds only a Discord webhook URL (fourth scheduled run
to find it); untouched. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 10/25 18:00 block
below stands.

**Scheduled run (2026-10-25 18:00, U1 CC-FINANCE, T1 WEEKLY FINANCE REVIEW, William away).** First
firing of the Sunday review. `npm run finance:report` returned NO LEDGER YET (exit 2):
`private/finance/ledger.json` has never been created, `report.json` is all zeros with one `no-data`
alert, and `imports/` is empty. Position, debt order, outflows and plan therefore cannot be stated and
nothing was invented. Wrote `private/finance/reviews/2026-10-25.md` (new folder, gitignored) saying
that, with an inventory of what the folder does hold (template, `subscriptions.json` from 2026-09-25
with 19 items and two debts, `institutions.md`). `plan.md` not created, per the brief. One next action
for William: copy `ledger.template.json` to `ledger.json` and fill `accounts[]` from the bank and card
apps, about 20 minutes, then rerun the report; until then every Sunday run writes the same one-line
review. No bank site, no mail, no network. Mailbox note in `codex/mailbox/to-face/`. Nothing committed.
The 10/24 block below stands.

**Scheduled run (2026-10-24 06:45, U1 CC-SECRETARY, SCHED-BUILD, William away).** First run of the
morning card. Reclaim tools present and authenticated; read 10/24–10/25 through Reclaim and all three
Google calendars, plus 10/11–10/23 through Reclaim for the streak line. No calendar write. Wrote
`schedule/today.md` (card: KEYSTONE `🔴 LIVE 10–1` 10:00, since no EARN block exists; ANCHOR `📺 PBS ·
VB vs Idaho St` 17:00, shower 16:05; STREAK `EARN —` (no ledger) `· Reading 13+ days` (a tick on every
day in the 13-day window)). EARN pick by the rule: no `active` source, so the next onboarding task
`w3-pick`, title `💵 EARN 1h · pick your 3 legs · pause the rest`; nothing to rename because the
rebuilt 16-habit set has no EARN habit. Ran `npm run schedule:week`: it regenerated `week.html`,
`calendar.json` (0 blocks) and then `today.md`, which this run overwrote afterwards with the real card.
Seven proposal lines appended to `schedule/proposals.md`: READ 23:00 tonight and EDIT/UPDATE SYSTEMS past
23:00 tomorrow (quiet-rule violations, not moved), Sunday rituals still absent, meals bunched before the
shift, and the shifts file. **Landmine still live:** `schedule/pbs-shifts.json` holds only a Discord
webhook URL, which is why the week view and both calendar panes are empty while the live calendar has
two shifts and twelve chain events this weekend; untouched, William to restore from the change log and
rotate the webhook. `private/schedule/events.json` has never been written. Mailbox note in
`codex/mailbox/to-face/`. Nothing committed. The 10/23 block below stands.


**Scheduled run (2026-10-23 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 10/23–10/24
through Reclaim (tools present, authenticated); one read, no writes. No `💰 LOG IT` event exists for
today: the standing event has still not been enabled at a week build (third run in a row: 10/17, 10/21,
10/23). Not created, per the brief. Tomorrow 10/24 is the Idaho St volleyball shift (PBS 17:00–22:00,
chain head SHOWER 16:05), so the line it should carry is `💰 LOG IT · tmrw: shower 4:05 → PBS`; appended
to `schedule/proposals.md`, with one `nudge-check` line in `schedule/changes.log.jsonl` (`ok: false`).
Seen, not touched: `🔴 LIVE 8–11 · night cast` 20:00–23:00 sits across tonight's 21:30 slot; Reclaim has
`📖 READ 30` at 23:00–23:30 tomorrow after DECOMPRESS. **Landmine still live:** `schedule/pbs-shifts.json`
still holds only a Discord webhook URL, no shift rows; untouched, William to restore from the change log
and rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing committed. The 10/21 block
below stands.

**Scheduled run (2026-10-21 21:30, U1 CC-SECRETARY, SCHED-NUDGE, William away).** Read 10/21–10/22
through Reclaim (tools present, authenticated); two reads, no writes. No `💰 LOG IT` event exists for
today: the standing event has still not been enabled at a week build. Not created, per the brief.
Tomorrow's first block is `🎛 T-45 STREAM PREP` 09:15 (Thursday morning cast), not before 08:00 and no
chain, so the line it should carry is the plain `💰 LOG IT · earned today? 2 taps`; appended to
`schedule/proposals.md`, with one `nudge-check` line in `schedule/changes.log.jsonl` (`ok: false`).
The 10/17 run found the same thing with the chain-head title. Seen, not touched: `🎞 MOVIE`
19:45–21:45 sits across the 21:30 slot tonight. **Landmine:** `schedule/pbs-shifts.json` has been
overwritten and now holds only a Discord webhook URL; the 8 shift rows from 10/17 are gone. Gitignored,
so no git history; every shift is still recoverable from the change log by event id. Nothing deleted,
William to restore the rows and rotate the webhook. Mailbox note in `codex/mailbox/to-face/`. Nothing
committed. The block below is Prime's session from 10/17 and still stands.

**Latest (2026-10-17, U3 JARVIS-PRIME, William present): mail sorts itself; CI runs on his own
hardware.**

**Mail.** The five destinations exist in all seven mailboxes (35 created, none failed) and
**3,535 messages have been filed** — verified by counting the mailboxes, not by trusting the run
output: 3,535 journalled, 3,535 in the destinations. Every one is reversible with
`npm run undo`; nothing is ever deleted. A retroactive full-depth sweep is running. The sort
repeats by itself at 03:00 and 15:00 under the task `JARVIS mail sort`.

An earlier version of this block said no message had been written to. That was true when it was
written and is now the opposite of true, which is the whole reason this file gets rewritten.

Four real faults were found and fixed in the process: Gmail quota 403s (both transports now
share `backoff.mjs`), every Microsoft move 404ing on a missing `/me` prefix, `pool()`
swallowing those 598 failures so the run read "0 moved" beside a five-line plan, and a sweep that
re-read the newest 400 each pass and so reported success while 18,000 older messages were never
looked at. The journal is now flushed after each account rather than once at the end.

**CI.** Organization `Goob-Entertainment-Co`, five billed repos transferred, two runners online
on the desktop — Windows service and WSL systemd. A FormatPhantom run was re-triggered and went
green on `william-desktop-wsl` in about sixty seconds, billing nothing. That is proven, not
assumed.

The notable mistake: I documented the WSL autostart task as running at startup under SYSTEM.
WSL refuses — `WSL_E_LOCAL_SYSTEM_NOT_SUPPORTED` — because distributions are per-user. It now
runs as William at logon, so CI returns when he logs in rather than at the boot screen. Script
and README corrected.

**Open, and needing William:**
1. Seven workflow files across four repos are rewritten and **uncommitted**. Until pushed, only
   FormatPhantom runs self-hosted. `CI_RUNS_ON_WINDOWS` is still pinned to GitHub-hosted on
   purpose: the Windows runner is online but has never executed a job.
2. The Google OAuth client must be moved to **Production**. In Testing, refresh tokens expire
   after seven days and every Gmail account will drop out of the 03:00 schedule weekly, with a
   quiet `invalid_grant` as the only symptom.
3. The laptop has no runner yet, and is not on the tailnet, so its two commands are his.

Nothing committed.

**Latest (2026-10-16 evening, U3 JARVIS-PRIME, William present):** `apply.ps1` is proven — the
Word line editor in `C:/dev/jarvis-editor` now writes tracked changes and anchored comments into a
live document, with a timestamped backup first and the markup toggle verified both ways. Proving it
found three bugs, all fixed: `docx.mjs` undercounted the manuscript by 35 paragraphs (self-closing
`<w:p/>` eaten by the opener branch), `export.ps1` refused every real document so the live-Word read
path had never once been used, and `apply.ps1` could staple a comment to the wrong paragraph. Also:
`f_sock_in_my_drawer` (F8) added to the root board under WRITING & PUBLICATION with a `reads` edge
to STORYOS; six scheduled tasks that could never have run were switched on and one unsupported
action type fixed, verified by running `planDispatch` over all nine tasks — nine dispatch, zero
refuse; and the email agent was redesigned to two APIs over one taxonomy with `C:/dev/jarvis-mail`
holding both OAuth layers, **unauthenticated**, waiting on William's two app registrations.
Verify green: 154 files, 2,387 tests. Details under "2026-10-16 evening" in `docs/DECISIONS.md`.
Nothing committed.

**Last session (2026-10-03, MORNING MAINTENANCE, unattended):** the panel polls (usage, finance,
schedule, remote) stop while the window is minimised or hidden, through a hook that had been written
and never used; the usage meter says why when its read fails; the explorer's junction test reports
SKIPPED instead of passing on nothing; and `which()` has its first test (roadmap 18). Verify green:
154 files, 2,387 tests. Details under "Morning maintenance 2026-10-03" below. Nothing committed.

**Last session (2026-09-24, U3 JARVIS-PRIME, JARVIS Voice slice 1):** the hologram window, speech
through Windows' own voice, the voice-profile recorder, and rule-based desktop control ("open after
effects on one and firefox on two"), all off or unseen until William restarts and switches them on.
Design docs/11, rules docs/07 § JARVIS Voice, roadmap M13. Verify green: 109 files, 1,708 tests.

**Last session (2026-09-27 night, U3 JARVIS-PRIME, William present): one turn at a time.**
William's first live session: listening reopened before the first action, long commands were cut,
the light went out while still listening, "doing it" was said with nothing visibly happening.
Now: ONE turn engine (`packages/shared/turn.ts`, `services/turn.ts`) owns every phase; the
follow-up mic opens only after a turn ENDS (measured from its end, so long plans still get one);
a second sentence mid-turn is held as PENDING and answered "One moment."; the sentence cap is
20 s with 1.1 s end silence and a one-time continuation on a connective; the light follows the
capture window's real track state; a status strip shows phase, step `2 / 5 · FOCUS FIREFOX`, a
live timer, the transcript heard, the question asked; multi-step plans end with "Done.". Plus:
"hit play in my firefox browser" and friends without the model; "split screen with JARVIS-TQR"
and dictation into that terminal; the board by voice (go to, select, open, inspect, rename, set
notes; read-back before a write; no deletion); remembered plans; a BOARD snapshot in every
conversational prompt (the "needs the board state" complaint). Then the latency pass: thinking
was ON in every headless `claude -p` call (about 1,000 tokens before a five-line plan); off, with
lean flags and trimmed prompts, the planner call went 12.0 s → 3.1 s; 24 acknowledgement lines
are pre-synthesised in the profile voice so "One moment." and "Done." are instant; the first
sentence of a reply plays while the second synthesises; stop now cuts a profile line in 14 ms;
thirteen voice bugs fixed. Verify green: 148 files, 2,306 tests. Details under "One turn at a
time — 2026-09-27 night".

**Session before (2026-09-27 evening, U3 JARVIS-PRIME, William present): the JARVIS window made
resizable, and the planner.** William: "still having trouble scaling the jarvis voice window … its
buttons are squashed". Cause: `hologram.size: 240` saved in settings.json before the 480 default,
and `resizable: false`. Now: edges, a corner grip, Ctrl+= / Ctrl+- / Ctrl+0, size kept in
`hologram.size {w,h}`, the chrome scales with the window. Also found: `speech.backend` had gone
back to `sapi`, which is why David spoke; set to `server` + jarvis in the file, and the TRAIN panel
now SAYS which voice will speak. Plus the voices dropdown, DESK remembered, a session picker,
Ctrl+Shift+P frame stats, and M13.3 the planner (built, never run). Verify green: 142 files,
2,131 tests. Details under "The window and the planner — 2026-09-27 evening". **Restart first.**

**Session before (2026-09-27 afternoon, U3 JARVIS-PRIME, William present): the window and the
meter.** Four Opus workers, paced for credits: MAXIMIZE/RESTORE in the chrome (F11) and a UI SCALE
setting (AUTO/1×/2×/3×) with the HUD and inspector reflowing so nothing is squashed (layout audit 8
→ 0 clipped, 64 → 0 undersized controls); the usage meter with the fixed Max 20x plan, both weekly
pools and the Monday 8 pm Denver reset (today's 48% / 78% seeded); the tray orb with a live menu;
the explorer, the training wizard and 77 missing tooltips fixed. Verify green: 137 files, 2,078
tests. Details under "The window and the meter — 2026-09-27". **Restart before changing any
setting in the running app, or the seeded readings are overwritten.**

**Session before (2026-09-26 evening into 09-27, U3 JARVIS-PRIME, William present): the JARVIS
globe and everything around it.** Fourteen forks: the boot voice fixed, a WebGL2 orb at 480 px that
moves to its own audio and shows what Claude Code touches, every control by voice, TRAIN ACTION
recording and replay, dictation, the eased board with depth, themed dialogs, a UX pass, a
performance pass, a correctness review, JARVIS-TQR on the board, the claude.ai window gated to U1,
a drop hook for terminals, and a fine-tuned voice trained and applied. Verify green: 132 files,
2,007 tests. **Nothing seen on screen; `npm run boot` is the first compile.** Details under
"The JARVIS globe — 2026-09-26" below; reasoning in docs/DECISIONS.md, same date.

**Session before (2026-09-26 afternoon, U3 JARVIS-PRIME, William present): ScheduleOS Phase 5.**
Reclaim declared in `.mcp.json` (his browser login still to do), the ScheduleOS room built (31
nodes, D6 on root), `npm run schedule:week` renders PBS shifts and their prep chains into
`schedule/week.html`. Verify green: 114 files, 1,773 tests. Timezone still Los Angeles on every
calendar: his hands, first. Details under "ScheduleOS Phase 5 — 2026-09-26" below.

**This morning (2026-09-26, MORNING MAINTENANCE, unattended):** one `idSlug` for three copies, the
mailbox and gesture catalogue no longer claim emptiness before they have read, two layout tests that
could pass on nothing now fail, and the five wrong-name comments (roadmap 16) fixed. Verify green:
113 files, 1,751 tests. Details under "Morning maintenance 2026-09-26" below. Nothing committed.

**Session before (2026-09-23, U3 JARVIS-PRIME, the away hour):**
- The Tailscale guide for William's side: `docs/guides/remote-setup-tailscale.md`.
- FinanceOS: a room, a ledger model, `npm run finance:report`, a finance-advisor persona; numbers
  live only in gitignored `private/finance/`, which William fills from a template.
- Mail: `docs/10-EMAIL.md` and `codex/briefs/email-triage.md`; the Gmail inbox surveyed read-only
  (1 P0, 11 P1 found); labels blocked until the connector gets the modify scope.
- `prime/`: JARVIS Prime's own workspace, with `board:overlap` and `board:snapshot`.
- A bad remote token now counts toward the lockout, as docs/07 said.
- That morning: the `notify` task shows a Windows toast; three renderer fixes.

Details under "The away hour — 2026-09-23" and "Morning maintenance 2026-09-23" below, and in
docs/DECISIONS.md. Nothing committed; William has not asked. Nothing has been seen on screen.

**Session before (2026-09-12, voice and THE MATRIX):** voice control end to end, two raised hands
place the cursor, a Windows 3.1 arrow, THE MATRIX (`G`). Nothing tried with a microphone or on
camera. Details under "Voice, two hands and THE MATRIX — 2026-09-12".

## Morning maintenance 2026-11-14

The MORNING MAINTENANCE task for the 08:00 slot (first verify at 12:00 MST). Unattended, per
`codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no board file touched, no
dependency added, no mail on `to-hands`, no `codex/face-brief.md` on disk. Stopped at the brief's
bound: the roadmap step plus the survey's findings fixed, about 20 minutes of work after the reading.

The working tree already held 138 modified or untracked paths from the 11/11–11/13 sessions. This
run touched only: `src/renderer/App.tsx`, `src/renderer/ui/DragBadges.tsx`,
`src/renderer/ui/Explorer.tsx`, `src/renderer/ui/useGesture.ts`, `docs/06-ROADMAP.md`,
`docs/DECISIONS.md`, this file, and one `to-face` note.

**Verify on arrival: GREEN.** 173 files, 2,785 tests, 3 skipped. Typecheck after the four edits,
the full verify after everything: green, same counts. Reasoning in docs/DECISIONS.md "2026-11-14 —
Morning maintenance".

**Changes, all uncommitted, none seen on screen:**

1. **Roadmap step, docs/06 item 27: the display-scale read says when it fails.** `App.tsx`, the
   `display:info` effect: a rejection toasts COULD NOT READ THE DISPLAY SCALE — THE CHROME STAYS AT
   1X; SET UI SCALE IN LOOK OR SETTINGS (CTRL+,) through `failureLine` (now imported there);
   `toast` added to the effect's dependencies. The store's defaults (factor 1, setting `auto`) are
   what draws the chrome at 1x on that path, so the line says what is on screen and where the
   override lives (`SystemSettings.tsx`, shown in LOOK and in Settings). The item's other half, the
   three `mosaic:*` chains in `BoardCanvas.tsx` (1476, 1710, 2291): read, all three end in a
   `.catch` already.
2. **Drag-out, both doors.** `DragBadges.tsx` (`drag:startFile`) and `Explorer.tsx`
   (`explorer:drag`): a rejected call now gets the same line a refused one gets. The explorer's
   `?? 'COULD NOT START THE DRAG'` was item 15's bare-fallback shape, missed by that list; it now
   goes through `failureLine` with PRESS ENTER TO OPEN IT INSTEAD (Enter opens the selected entry).
3. **A trained gesture that throws is named.** `useGesture.ts`, the `gesture` case: `sayAndAct`'s
   rejection toasts `<gesture name> — <error> — TRY IT AGAIN, OR SAY IT`. Before, a thrown action
   was an unhandled rejection and no toast, which on camera reads as "it did not see me".

The grep behind 2 and 3: every `.then(` in `src/renderer/` (31 sites), each read for a `.catch` on
the same chain. These three were the last bare ones; everything else catches, including
`useVoice.ts` (the `spoken` promise catches before its `.then`).

**Found, left alone**, now in docs/06 "Known issues":

- **28 widened.** `App.tsx` and `useGesture.ts` are CRLF in the working copy too, before this
  run's edits (git's warning on the diff). Same fix: `git add --renormalize` on the three files.
- `src/renderer/board/sprites.ts` `layoutLabel` is dead by its own header, which also says why it
  is kept and that its old test must not come back against board data. Nothing to do; noted so
  the next grep for "test file named in a comment that does not exist" (`test/labels.test.ts`)
  does not count it as stale. Every other test path named in a comment exists.
- Items 8, 18, 25: still William's call, unchanged. Item 19 (`watch-plan` timing) did not trip in
  today's two verifies.

**For William:** all four changes hot-reload in `npm run dev`; the running copy predates them, as
it predates everything since 11/11. Each needs a failed IPC call to appear, so on a healthy build
nothing looks different. Ctrl+Z has nothing to undo; no board edit.

## Morning maintenance 2026-11-13

The MORNING MAINTENANCE task, fired as a catch-up for the 08:00 slot (SkynetOS was closed at 08:00;
first verify at 11:42 MST). Unattended, per `codex/briefs/morning-maintenance.md`. Nothing
committed, nothing deleted, no board file touched, no dependency added, no mail on `to-hands`, no
`codex/face-brief.md` on disk. Stopped at the brief's bound: three improvements and one roadmap
step, about 25 minutes of work after the reading.

The working tree already held 127 modified or untracked paths from the 11/11–11/12 sessions. This
run touched only: `src/main/services/headless-claude.ts`, `test/headless-oneshot.test.ts` (new),
`src/renderer/store/useBoardStore.ts`, `src/renderer/ui/BoardLook.tsx`,
`src/renderer/ui/HologramApp.tsx`, `docs/11-JARVIS-VOICE.md` (four lines), `docs/06-ROADMAP.md`,
`docs/DECISIONS.md`, this file, and one `to-face` note.

**Verify on arrival: GREEN.** 172 files, 2,782 tests, 3 skipped. The two headless tests were run
alone after the main-process change (28 passed), the full verify after everything: green, 173
files, 2,785 tests, 3 skipped. Reasoning in docs/DECISIONS.md "2026-11-13 — Morning maintenance".

**Changes, all uncommitted, none seen on screen:**

1. **Roadmap step, docs/06 item 26: the one-shot claude goes at quit.** `once` in
   `headless-claude.ts` is now `oneShotClaude`, exported. Each child it spawns sits in a module
   `Set` until its `close`; `killOneShotClaude()` kills what is still there and returns the count;
   `oneShotClaudeCount()` reports it. The quit hook is now `hookQuit()`, shared: installed by
   whichever process comes first (warm or one-shot, so a legacy CLI with no warm process gets it
   too), and at `will-quit` / `exit` it runs `stopWarmClaude(true)` then `killOneShotClaude()`. A
   child we killed ourselves (timeout, quit) no longer logs "claude exited null" as a warning.
   Test: `test/headless-oneshot.test.ts`, three cases with a REAL spawn, node standing in for
   claude (echo answers and is forgotten; a stuck child is counted, killed, resolves `error`, count
   back to 0; a 300 ms timeout kills and forgets). docs/11 § the warm process names the new
   function and the quit rule.
2. **docs/06 item 23, the dock's snapshot.** `useBoardStore.subscribeToProcesses`: the
   `session:list` and `service:list` reads each catch a rejection and toast COULD NOT READ THE
   SESSIONS (or SERVICES) — THE DOCK FILLS AT THE NEXT CHANGE through `failureLine`. The push
   still fills it. Before, the rejection was unhandled and the dock stayed empty in silence.
3. **docs/06 item 23, the tile note.** `BoardLook.tsx`: a rejected `mosaic:boardTile` sets the
   same note a refused one gets ("<reason>. The room's own substrate is shown instead."), guarded
   by `live`.
4. **Dead code.** `HologramApp.tsx`, the caption tick: `const motionless = reducedMotion()` was
   read only by `if (!motionless) return;` as the last statement of a void function. Both gone;
   `reducedMotion` keeps five other readers in the file.

**Found, left alone**, now in docs/06 "Known issues":

- **27.** `App.tsx:268` `display:info` has no `.catch`; the chrome stays at 1x with no word. The
  line to show belongs in the LOOK panel, which this run could not see. The three `mosaic:*` chains
  in `BoardCanvas.tsx` were not read.
- **28.** `useBoardStore.ts` is CRLF in the working copy while git normalises to LF; every edit
  draws git's warning. `git add --renormalize` on that file when William next commits.
- The `git diff --stat` for `headless-claude.ts`, `HologramApp.tsx` and `docs/11` reads in the
  hundreds because those files already carried the 11/11–11/12 waves uncommitted; this run's share
  is about 35, 2 and 4 lines.

**For William:** 1 is main-process, so it needs a restart to be live; 2–4 hot-reload in `npm run
dev`. To see 1: with voice on and the warm process disabled (or a prompt starting with "/"), quit
mid-answer and check Task Manager for a `claude` left behind. 2 and 3 need a failed read to appear.
Ctrl+Z has nothing to undo; no board edit.

## Morning maintenance 2026-11-12

The MORNING MAINTENANCE task, fired on time for the 08:00 slot (first verify at 09:55 MST).
Unattended, per `codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no board
file touched, no dependency added, no mail on `to-hands`, no `codex/face-brief.md` on disk. Stopped
at the brief's bound: three improvements and one roadmap step, about 35 minutes.

The working tree already held 121 modified or untracked paths from the 11/11–11/12 sessions. This
run touched only: `src/renderer/App.tsx`, `src/renderer/ui/FableCores.tsx`, `JarvisDock.tsx`,
`CalendarBlock.tsx`, `AwayScreen.tsx`, `src/renderer/hologram/TurnStrip.tsx`, `HoloCaption.tsx`,
`docs/06-ROADMAP.md`, `docs/DECISIONS.md`, this file, and one `to-face` note.

**Verify on arrival: GREEN.** 172 files, 2,782 tests, 3 skipped. Typecheck run after the first
batch (change 1 and the `CalendarBlock` half of 2), the full verify after everything: green, same
counts. Reasoning in docs/DECISIONS.md "2026-11-12 — Morning maintenance".

**Changes, all uncommitted, none seen on screen:**

1. **Roadmap step, docs/06 item 22: the last four hidden-window timers sleep.** `App.tsx`
   (`refreshUsageRoutes`, 30 s, a scan of every conversation file: catches up when the window is
   shown), `FableCores.tsx` (`pull`, 15 s, catches up), `CalendarBlock.tsx` (the 60 s clock tick)
   and `JarvisDock.tsx` (the quote, 24 s, `runOnVisible: false`, so the line does not change the
   instant the window comes back). The hook was already there with its test; this is the move its
   header promised.
2. **docs/06 item 23, the calendar pane retries.** `CalendarBlock.tsx`: `read` is a callback; a
   failed read is asked again every 30 s while visible, through the same hook with `ms = 0` when
   there is nothing to retry, and the warn state gains IT TRIES AGAIN EVERY 30 S. A good read is
   still kept current by main's push alone.
3. **docs/06 item 23, the bare `.then`s.** `FableCores.pull` keeps the last answer on a rejection
   (the block used to show nothing, with an unhandled rejection). `AwayScreen.tsx`: the first
   `away:status` read toasts COULD NOT READ AWAY MODE — IT UPDATES AT THE NEXT CHANGE; a failed
   `away:wake` sets the view to `report` and toasts COULD NOT WAKE — PRESS ESC TO CLOSE THIS
   SCREEN, so the away screen can no longer stay up in silence; `AwaySettings` shows the failure
   line where "Reading…" used to stand forever. `toast` added to both effects' dependency lists.
4. **Comments that said the opposite of the code.** `TurnStrip.tsx` and `HoloCaption.tsx` said
   `standby` was "not in the contract today"; it has been since 2026-11-11, and `reportMic` in
   `services/turn.ts` maps it to closed before it leaves main, so the branches are guards. The
   comments now say that; the code is untouched (roadmap item 25 is the call).

**Found, left alone**, now in docs/06 "Known issues":

- **25.** The `standby` dot in the strip is never drawn, by main's mapping. Show it or remove it:
  William's.
- **26.** One-shot fallback `claude -p` processes (`services/headless-claude.ts`, the path when
  the warm process is unavailable) are untracked at quit, as the 2026-11-12 review said. Process
  lifetime in main; wants a test with a real spawn, not a maintenance edit.
- Roadmap 19 (`watch-plan` timing) did not trip in today's two verifies.
- The `git diff --stat` for `TurnStrip.tsx` reads 60 lines because the file already carried the
  11/11 wave's uncommitted changes; this run's share of it is six comment lines.

**For William:** all four changes hot-reload in `npm run dev`; the running copy predates them, as
it predates everything since 11/11. To see 1: minimise SkynetOS for a minute, restore it, and the
couriers and the Fable block refresh at once. 2 and 3 need a failed read to appear. Ctrl+Z has
nothing to undo; no board edit.

## Morning maintenance 2026-10-30

The MORNING MAINTENANCE task, fired on time for the 08:00 slot (first verify at 09:50 by this
machine's clock, which is Pacific: the laptop). Unattended, per `codex/briefs/morning-maintenance.md`.
Nothing committed, nothing deleted, no board file touched, no dependency added, no mail on `to-hands`,
no `codex/face-brief.md` on disk. Stopped at the brief's bound: three improvements and one roadmap
step. Reasoning in docs/DECISIONS.md "2026-10-30 — Morning maintenance".

The working tree already held 39 modified or untracked paths from earlier sessions (the 10/29 runs
and today's 06:45 secretary and 08:24 away pass). This run touched only: `src/renderer/App.tsx`,
`src/renderer/ui/AwayScreen.tsx`, `CalendarBlock.tsx`, `FableCores.tsx`, `JarvisDock.tsx` (same
folder), `docs/06-ROADMAP.md`, `docs/DECISIONS.md`, this file, and one `to-face` note.

**Verify on arrival: GREEN.** 154 files, 2,394 tests.

**Changes, all uncommitted, verify green after each (154 files, 2,394 tests):**

1. **Roadmap step, docs/06 "Known issues" 22: the last hidden-window timers.** `src/renderer/App.tsx`
   `refreshUsageRoutes` (30 s, a scan of every conversation file), `src/renderer/ui/FableCores.tsx`
   (15 s), `CalendarBlock.tsx` (the minute tick) and `JarvisDock.tsx` (the quote, 24 s) are on
   `useVisibleInterval`. The first three catch up when the window is shown again; the quote passes
   `runOnVisible: false` so the line on screen is kept. `FableCores` keeps its read on mount. No new
   test: the hook is held by `test/visible-interval.test.ts`; these are renderer files (roadmap 10).
   **Not seen on screen.**
2. **The calendar pane retries** (roadmap 23). `CalendarBlock.tsx`: the one-shot read is now `read()`,
   called on mount and again on the minute tick while the last read failed; the warn box says IT
   TRIES AGAIN EVERY 60 S. Main's push is still the normal path.
3. **The away screen reports its failures** (roadmap 23). `AwayScreen.tsx`: the first `away:status`
   read toasts a failure; `away:wake` rejecting drops the view to the report and toasts, because the
   away screen swallows every key behind it and a silent rejection locked the board; `AwaySettings`
   shows COULD NOT READ THE AWAY STATE instead of "Reading…" for ever; Shift+Z and the Sleep now
   button share one `sleepNow` helper (module-level, beside `awayBridge`).
4. **The Fable line names a failed poll** (roadmap 23). `FableCores.tsx` `pull`: a rejection keeps
   the last state and sets the note to the reason with the retry interval. Before the first good read
   the component still returns null, so that first failure is invisible: roadmap 26.

**Found, left alone**, now in docs/06 "Known issues":

- **25.** Five more `.then` with no `.catch`: `CommandPalette.tsx:166` (sleep now from the palette;
  export `sleepNow` and use it), `App.tsx:268` (`display:info`), `BoardLook.tsx:91`,
  `DragBadges.tsx:138`, `Explorer.tsx:316`. One line each.
- **26.** `FableCores` has nowhere to draw a failure before its first good read.

**For William:** all five files hot-reload in `npm run dev`; nothing to see unless a read fails.
To see 1: minimise SkynetOS for a minute and restore it; the couriers' usage routes should refresh
at once. Ctrl+Z has nothing to undo; no board edit. If the desktop was also open at 08:00 Mountain,
it fired this same task and its handoff block will sit above this one.

## Morning maintenance 2026-10-29

The MORNING MAINTENANCE task, fired on time for the 08:00 slot (first verify at 12:29 by this
machine's clock). Unattended, per `codex/briefs/morning-maintenance.md`. Nothing committed, nothing
deleted, no board file touched, no dependency added, no mail on `to-hands`, no `codex/face-brief.md`
on disk. Stopped at the brief's first bound: verify was not green, so fixing it was the only job.

The working tree already held 18 modified or untracked paths from earlier sessions today (the
secretary's run and three away passes). This run touched only: `src/main/services/watchers.ts`,
`test/watch-plan.test.ts`, `docs/06-ROADMAP.md`, `docs/DECISIONS.md`, this file, and one `to-face`
note.

**Verify on arrival: RED.** 153 files passed, 1 failed, 2,392 of 2,393 tests. The failure:
`test/watch-plan.test.ts` "survives `gradlew clean`" at line 151, `expected [] to include
'removed'` after its 8 s deadline. Roadmap "Known issues" 19, open since 2026-09-26.

**Change, uncommitted:**

1. **`watchBoard` resolves once chokidar is ready.** `src/main/services/watchers.ts`: `chokidar.watch()`
   returns before its stat, readdir and `fs.watch` have run, and a directory deleted in that window
   is never reported, because chokidar swallows the ENOENT and watches nothing. The re-plan at the
   end of the first test resolved and sent `appeared`; the second test deleted `build/` at once;
   nothing was ever seen. A scratch script (`watch-race.ts` in this session's scratchpad, not in the
   repo) made it deterministic: delete at once, nothing in 3 s, three of three; delete after 300 ms,
   `removed` in about 150 ms. New `whenReady` waits on chokidar's `ready`, bounded at 2 s because a
   watcher closed mid-scan never emits it; chokidar 4 counts errored paths toward `ready`, so the
   wait on a local disk is milliseconds. The four renderer callers of `watch:board` fire-and-forget.
   `test/watch-plan.test.ts`: the 300 ms "let chokidar finish its initial scan" sleep in the first
   test is removed, and a third test, "sees a deletion made the instant watchBoard resolves", pins
   the window; it failed on every run before the change. Verify: green three times in a row, 154
   files, 2,394 tests; the file alone green three of three.

**Not done, per the brief:** the survey, the up-to-three improvements, and a further roadmap step.
Roadmap "Known issues" 22 and 23 from 2026-10-03 remain the smallest open items for the next run.

**Still true in the product, named in DECISIONS:** between `stopWatching()` and the new watcher's
`ready`, a build that lands is missed; the relink poll and the refresh on focus are the net.

**For William:** a service change and tests; nothing to see on screen. Ctrl+Z has nothing to undo;
no board edit. If this fired on the laptop, the 06:45 block's landmines (clock an hour off in
Mountain time, every task fires on both machines) apply here too.

## Morning maintenance 2026-10-26

The MORNING MAINTENANCE task, fired as a catch-up for the 08:00 slot (first verify at 13:20 MDT).
Unattended, per `codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no board
file touched, no dependency added, no mail on `to-hands`, no `codex/face-brief.md` on disk. Stopped
at the brief's first bound: verify was not green, so fixing it was the only job.

The working tree already held 37 modified or untracked paths from earlier sessions. This run
touched only: `test/board-types.test.ts`, `docs/DECISIONS.md`, this file, and one `to-face` note.

**Verify on arrival: RED.** 153 files passed, 1 failed, 2,392 of 2,393 tests. The failure:
`test/board-types.test.ts` "found the seven rooms" expected 7 `.board.json` files under `board/`
and found 8.

**Change, uncommitted:**

1. **The room-count pin now names eight rooms.** `test/board-types.test.ts:74`: the eighth board is
   `board/phantomos/room.board.json`, the AE Phantom Suite room, committed by William on 2026-10-20
   (`53da08b`, "Latest board updates") and wired from root as `d7_phantomos` with two edges. It
   passes `npm run validate:board`. The test is renamed "found the eight rooms", expects 8, and the
   id list gains `phantomos`; a comment says why. Not loosened: a ninth room still fails it.
   Verify: green, 154 files, 2,393 tests.

**Why nobody saw it for six days:** every away-mode PLAN pass since 2026-10-20 reports Bash denied,
so none ran verify; the wordcount, finance and schedule runs are briefed not to touch the code; and
this task had not fired since 2026-10-03. Recorded in docs/DECISIONS.md "2026-10-26 — Morning
maintenance".

**Not done, per the brief:** the survey, the up-to-three improvements, and the one roadmap step.
Roadmap "Known issues" 22 and 23 from 2026-10-03 are still the smallest open items for the next run.

**For William:** a test only; nothing to see on screen. Ctrl+Z has nothing to undo; no board edit.

## Morning maintenance 2026-10-03

The MORNING MAINTENANCE task, fired for the 08:00 slot (the machine's clock read 19:20 MDT at the
session's first verify). Unattended, per `codex/briefs/morning-maintenance.md`. Nothing committed,
nothing deleted, no board file touched, no dependency added, no mail on `to-hands`, no
`codex/face-brief.md` on disk. `npm run verify` was green before (152 files, 2,375 tests) and after
every change (154 files, 2,387). Stopped at the brief's bound: three improvements and one roadmap
step. Reasoning in docs/DECISIONS.md "2026-10-03 — Morning maintenance".

The working tree already held 67 modified and 67 untracked files from earlier sessions. This
run touched only: `src/renderer/ui/useVisibleInterval.ts`, `UsageMeter.tsx`, `FinanceBlock.tsx`,
`ScheduleBlock.tsx`, `RemotePanel.tsx` (same folder), `test/explorer.test.ts`, the new
`test/visible-interval.test.ts` and `test/which.test.ts`, `docs/06-ROADMAP.md`, `docs/DECISIONS.md`,
this file, and one `to-face` note.

**Changes, all uncommitted:**

1. **The panel polls sleep while nobody can see them** (roadmap 20). `useVisibleInterval` was
   written on 2026-09-26 and imported by nothing, so the polls it was written for still ran in a
   minimised or hidden window. Now used by `src/renderer/ui/UsageMeter.tsx` (20 s, a scan of every
   conversation file on disk), `FinanceBlock.tsx` and `ScheduleBlock.tsx` (30 s) and
   `RemotePanel.tsx` (4 s). Each still reads once on mount and once when the window is shown again.
   The hook's behaviour moved into `startVisibleInterval`, a plain function, so it has a test:
   `test/visible-interval.test.ts` (6, fake timers). Verify: green, 153 files, 2,381 tests.
   **Not seen on screen.**
2. **The usage meter says why it is missing** (roadmap 21). `src/renderer/ui/UsageMeter.tsx`: a
   `usage:summary` call that rejected left no meter and no word. Before the first good read it now
   shows USAGE, the reason, and IT TRIES AGAIN EVERY 20 S. After a good read a failed poll keeps the
   last figures (a meter whose every poll fails stays frozen with no mark: named in DECISIONS). No
   test (renderer, roadmap 10). Verify: green, 153 files, 2,381 tests. **Not seen on screen.**
3. **A test that could pass on nothing** (roadmap 24). `test/explorer.test.ts` "refuses a junction
   whose real path leaves the root" returned silently when the junction could not be made; it now
   calls `ctx.skip()`. On this PC the junction is made and the test runs (16 passed, 0 skipped).
   The skip path was read in the installed vitest runner, not run. Verify: green.
4. **Roadmap step, docs/06 "Known issues" 18** — `clearWhichCache` (`src/main/services/which.ts:73`)
   said "for tests" and no test used it. New `test/which.test.ts` (6): case, PATH order, an
   unreadable entry, a quoted entry, a miss, and a remembered miss that stands until the cache is
   cleared. The first test `which()` has had. Verify: green, 154 files, 2,387 tests. Eleven of the
   twelve exports in item 18 remain William's call.

**Found, left alone**, now in docs/06 "Known issues":

- **22.** Four more timers run while the window is hidden: `src/renderer/App.tsx:206`
  (`refreshUsageRoutes`, 30 s, a second scan of every conversation file), `FableCores.tsx:64`
  (15 s), `CalendarBlock.tsx:43` (60 s), `JarvisDock.tsx:93` (24 s). One line each. App.tsx first.
- **23.** `CalendarBlock.tsx:55` reads once and never retries after a failed read, and does not say
  so. `AwayScreen.tsx:205`, `:239`, `:323` and `FableCores.tsx:59` have `.then` with no `.catch`.
- **19, still open.** `test/watch-plan.test.ts` did not trip in today's six lone verifies.
- **The away passes.** Three PLAN passes ran on 2026-10-03 with an identical picture, and each one's
  note asks for the next to wait on a change. That is a schedule setting, so it is William's.

**For William:** 1 and 2 hot-reload in `npm run dev`; 3 and 4 are tests. To see 1: minimise
SkynetOS for a minute, restore it, and the usage meter should refresh at once rather than up to
20 s later. 2 needs a failed read to appear. Ctrl+Z has nothing to undo; this run made no board
edits.

## One turn at a time — 2026-09-27 night (U3 JARVIS-PRIME, William present, three Opus workers)

All uncommitted; each worker appended its docs/DECISIONS.md entry (2026-09-27). Nothing seen on
screen. Contract test channel count is now 46.

**W1, the turn engine.** Phases idle · listening · heard · thinking · speaking · acting · waiting
· done · failed (`packages/shared/turn.ts` reducer, 36 tests; `services/turn.ts` singleton,
`turn:state` pushed to both windows, 60 s watchdog that fails a stuck turn and halts the desktop).
Producers: voice.ts (mic tracks via the new capture-only `voice:mic`), speech.ts (sidecar's real
start/done), desktop.ts `runPlan` (`onStep` labels), planner.ts, converse.ts, the typed box.
Follow-up: only from DONE or WAITING, never while acting/thinking/speaking/failed/pending; the
Hands changed `listenAgain` so the 20 s heard-window is measured from the turn's END. Endpointing:
end silence 700 → 1,100 ms, cap 8 → 20 s, backstop 15 → 29.9 s, connective continuation ≤ 1.8 s
(not for whole commands like "zoom in"); no partial transcripts (whisper-server has none). The
strip: `src/renderer/hologram/TurnStrip.tsx`; the dock shows the same line. `Done.` after
multi-step plans. `board:context` (board window → main) feeds a ≤ 3,000-char BOARD block into the
conversation prompt; the system text says the model can see the board.
**W2, reach.** `press|hit <key> in <app>` (play/pause → space, mute, fullscreen, next, back,
forward, refresh, spoken chords), `click <control> in <app>` (uiaClick), `scroll up|down in
<app>`, `type <text> in <app>`: two steps, a VISIBLE pointer focus then the action; `<app>` by
process, title token, "my browser", "the terminal"; refused: sign-in windows, shells for typing,
the refused chords, dialog controls. `hologram:split` + `dictate:setTarget`: the chip's terminal
to monitor one's left 62%, JARVIS on the right, every take typed into it, "send it" presses
Enter, "stop transcribing" clears. Board by voice (`packages/shared/board-voice.ts`,
`src/renderer/ui/boardVoice.ts`): go to / go back / select / inspect / show me / zoom to / open
(the launch confirm still on screen, voice never answers it) / rename / set notes, read back and
awaiting "go" within 45 s; "move to room" refused (no such command); delete/remove/unapprove
refused ("I don't delete by voice."), and that path can never reach `command:confirmDestructive`.
Action memory (`userData/desktop/action-memory.json`, 200, normalised sentence → plan, evicted on
failure), wired into `planAndRun`.

**W3, the delay.** `userData/turn-timing.jsonl` logs every turn's marks and the console prints
`[turn] heard→speak … (whisper, intent, model, synth)`. Cuts, measured on this PC: planner
`claude -p` 12,011 → 3,061 ms and conversation 4,901 → ~2,700 ms (thinking off via
`--settings {"alwaysThinkingEnabled":false}` + `MAX_THINKING_TOKENS=0`, `--system-prompt`,
`--safe-mode`, `--tools ""`, `--no-session-persistence`, one shared runner
`services/headless-claude.ts` that retries with the old flags if the CLI rejects the new); the
acknowledgement bank (`packages/shared/ack.ts`, `services/ack-bank.ts`: 24 lines synthesised once
after `/warm` into `voice-profiles/<profile>/ack/`, ~26 s of GPU on first warm, exact-match play,
1,060 ms saved per line); first sentence first (−200 ms to first audio); sidecar plays on its own
thread (start 95 → 15 ms, stop on a profile line 1,096 → 14 ms); read-back pause 1,500 → 400 ms
for single-step plans; spoken WAVs rotate through 8 files (a queued line could be overwritten);
watchdog heartbeats during synthesis and long steps; a plan stops after a failed step; a
remembered plan is forgotten only on a real step failure; the chip window retitles when `claude`
exits so dictation can never type into a bare shell. Estimated whole turns: a question 6.4 → ~4 s;
a planned single step 13.3 → 4.3 s to speak, 16.5 → 6.4 s to the first step; a remembered plan
1.2 → 0.1 s. `test/voice-latency.test.ts` (25). Left as findings in docs/DECISIONS.md: the
1.6 s CLI start per call (a persistent session would remove it); a non-desktop sentence pays two
model calls; "send it" said during a dictation take is typed, not obeyed; the split and target
survive shutdown.

**For William, in order:** `npm run boot`; then, with DESK on: (1) "Jarvis, hit play on the video
in my firefox browser." (2) a long command with a pause on "and": the light should stay on. (3)
a second command while a plan runs: PENDING, "One moment.", then it runs after "Done.". (4)
"Jarvis, split screen with JARVIS-TQR", say a sentence, "send it". (5) "Jarvis, rename
TIMESERVED JAR to TimeServed 1.3", then "go". (6) Ask it what is on the board.

**Landmines:** the contract count moves with every channel (46); the follow-up window still
needs `voice.followUp: true` and a sentence heard in the turn; the split and dictation target are
per app run; SPLIT and DESK never save size or position.

## The window and the planner — 2026-09-27 evening (U3 JARVIS-PRIME, William present, three Opus workers)

All uncommitted; verify green, 142 files, 2,131 tests; each worker appended its own
docs/DECISIONS.md entry (2026-09-27). Nothing seen on screen. Two settings.json edits by the
Hands at William's ask (backups `settings.json.bak-2026-09-27-backend`): `speech.backend: server`,
`speech.profile: jarvis` (it had reverted to `sapi`); `desktop.apps.notepad:
C:/Windows/notepad.exe` so the planner's first test has something to launch (this PC's Start Menu
has no Notepad shortcut). `speech.enabled` is still `false` in the file: that is the SAY switch.

1. **Resizable window (T):** `resizable: true, thickFrame: true`, 320–1600; a copper 8×8 grip
   bottom-right (`hologram:setSize`, user-only); Ctrl+= / Ctrl+- step 80 px, Ctrl+0 → 480; the
   `resize` event is the one writer of `hologram.size {w,h}` (300 ms debounce, never in DESK); a
   saved size under 400 is bumped to 480 once with a log line. `--holo-scale` 1/2/3 from the
   shorter side (640, 1280); nav one row ≥ 480, two rows below, icons below 400; every control ≥
   24 px; panels scroll; the canvas is the largest centred square at 1:1 device pixels.
   `test/hologram-size.test.ts` (15).
2. **What speaks (U):** `voiceLabel(status)`: WINDOWS VOICE · <name> / PROFILE jarvis · WARMING |
   READY | FINE-TUNED model_1500_pruned | UNAVAILABLE; the toggle reads USE THE JARVIS PROFILE or
   USE WINDOWS VOICE; `speech:setVoice` (user-only) drives the voices dropdown; `hologram.desk`
   remembered; the session picker (`dropdown-sessions`, `hologram:setSessionFilter`) when more than
   one Claude Code session is live; Ctrl+Shift+P frame-time readout; the render loop stops
   requesting frames when hidden. `speech:status` now starts the Windows sidecar so it can name
   the voice (one extra PowerShell process when the window opens).
3. **The planner, M13.3 (V):** an unmatched desktop sentence with DESK and `desktop.planner` on goes
   to headless `claude -p` (no tools, 30 s, `desktop.plannerModel` Haiku) with the rules, monitors,
   windows, programs, up to 3 saved actions as summaries, and the last 20 plans; the answer
   `{say, steps, ask}` is normalised (`normalisePlan`, new; six step kinds incl. `uiaClick` and
   `wait ≤ 3 s`; anything dropped means NOTHING runs and the reason is spoken), spoken, then run
   after speech is idle + 1.5 s under the same switch, cap and halt. `desktop:plan` user-only.
   `keys` steps now refuse sign-in and shell windows in front. Log:
   `%APPDATA%/SkynetOS/desktop/planner.log.jsonl`. `test/planner.test.ts` (18). **Never run.**

**For William, in order:** (1) `npm run boot`; the log should say the 240 was bumped to 480 and
`[speech]` should start the server. (2) Drag the JARVIS window's corner; press Ctrl+= twice. (3)
TRAIN panel: the voice line should read PROFILE jarvis · WARMING, then FINE-TUNED
model_1500_pruned; press SAY if it reads SPEECH OFF; say "Jarvis, hello". (4) DESK on, Notepad
closed, then: **"open notepad and type hello from jarvis"**. Watch the first plan run. Esc stops it.

**Landmines:** the contract test's channel count is 40 and moves with every new channel; the
scratchpad is shared between parallel workers (unique file names); a settings edit through
`node -e` in bash loses backslashes (use forward slashes); `handoff.md`'s 26th section still says
`clampHologramSize 160–960`, which is now `{w,h}` 320–1600.

## The window and the meter — 2026-09-27 (U3 JARVIS-PRIME, William present, four Opus workers)

William: a maximize button and window scalability because "a lot of the buttons and UI elements
are squashed"; the usage meter tuned to a plan that never changes (Max 20x) and always resets
Mondays 8 pm; keep refining UI and adding features; pace the credits to the Monday reset (22% of
the week's Fable left, 48% of the week's overall used). Workers ran on Opus 5.5 with self-contained
briefs. All uncommitted; verify green, 137 files, 2,078 tests. Each worker appended its own entry
to docs/DECISIONS.md (2026-09-27). Nothing seen on screen.

1. **Window (O):** `window:maximize|minimize|state` + `window:changed` (board window only, new
   `WINDOW_METHODS` gate); MAXIMIZE/RESTORE icon after SETTINGS in the breadcrumb row, F11, palette
   entries; `settings.uiScale` AUTO/1×/2×/3× in LOOK → SYSTEM, carried in `display:info`; the HUD
   gains an icons level and chips fold behind +N; an open inspector narrows to 320 px and scrolls;
   every docked control ≥ 24 px; the smoke probe now audits hit sizes, sideways overflow and 2×/3×.
   Audit: 8 → 0 clipped states, 64 → 0 states with an undersized control, at 85 desktop states.
2. **Meter (P):** `packages/shared/usage-week.ts` (DST-safe week window via Intl, `percentNow`
   extrapolated by tokens actually spent since the reading), `settings.usage.weeklyAnchor` and
   `usage.pools` (last 20 readings each), `settings:addUsageReadings` user-only, PlanDialog inputs
   for both weekly percentages, WEEK · ALL and WEEK · FABLE bars with RESETS MON 8:00 PM · 1d 6h.
   Seeded: all 48%, top 78% at 2026-09-27T19:03Z. Test: `test/usage-week.test.ts` (24).
3. **Tray (Q):** `services/tray.ts`, `assets/tray/tray-16.png|32.png` (six palette blues,
   `npm run icon:tray`), menu Open board / JARVIS Voice / Voice ✓ / Desk control ✓ / Start with
   Windows ✓ / Quit; `tray.minimizeToTray` (default false, file only). **Behaviour change:** closing
   the board window now quits SkynetOS (before, the hologram or capture window kept it alive
   headless). Test: `test/tray.test.ts` (13).
4. **UX leftovers (R):** the explorer aligned (StateBox states, keyboard: arrows, Home/End, Enter,
   Backspace, Alt+←, F5, Esc); the vision wizard with the panel head, state boxes, Esc rules per
   screen, `gate:wizard` clean on all seven phases; `npm run audit:tooltips` and
   `test/tooltip-audit.test.ts` hold missing tooltips at 0 (was 77 of 138).

**For William, in order:** (1) `npm run boot` FIRST, before touching any setting in the old
instance. (2) Press the new MAXIMIZE icon, then LOOK → SYSTEM → UI SCALE 2×: nothing should clip.
(3) Open the usage meter: two weekly bars with today's readings; CALIBRATE to enter new ones from
claude.ai /usage. (4) The tray orb: right-click for the menu. (5) Everything from the 26th is still
unseen: VOICE, the globe, TRAIN ACTION, the eval WAVs.

**Landmines:** the dev server running since the 26th serves a stale module (`scratchFor is not
defined` in router.ts) until it restarts; the built renderer is fine. `ELECTRON_RENDERER_URL` is
inherited by smoke runs from the running app: use `env -u ELECTRON_RENDERER_URL npm run
smoke:shots` for the built path. 3× UI scale on a 1080p screen is below the window minimum and is
not audited.

## The JARVIS globe — 2026-09-26 (U3 JARVIS-PRIME, William present, fourteen forks)

William's brief and the eight defaults he accepted are in docs/DECISIONS.md "2026-09-26 — The
JARVIS globe". **All uncommitted. Nothing seen on a screen.** `npm run verify` green: 132 files,
2,007 tests. Snapshots before the two board edits:
`board/.snapshots/2026-09-27T03-06-04-036Z-agent-tqr-agent/` (and the ScheduleOS one earlier in the
day). **Ctrl+Z will not undo either.**

**What exists now, by fork:**
- **C, the boot voice:** `startSpeechAtBoot` (index.ts) starts and warms the synthesis server;
  `speechRoute` (packages/shared/speech.ts) holds a line up to `speech.warmWaitMs` (120 s) and
  shows WARMING instead of falling back to David.
- **F1, the renderer:** `src/renderer/hologram/` (gl, globe, wisps, post, content, scene,
  renderer, controls); 480 px default (`clampHologramSize` 160–960); `speech:levels` and
  `voice:levels` at 30 Hz; LISTENING brightens everything; DESK = monitor one, full height;
  CLOSE (✕) closes; `hologram:close|shutdown|setDesk`; every control has `data-control`.
- **F2, the feed:** `services/activity-feed.ts` tails `~/.claude/projects/**/*.jsonl`;
  `globe-atlas.ts` + `userData/globe-atlas.json` pin every path; `activity-events.ts` scheduler
  (2.5–12 s holds, pre-empt at +10 priority, queue of 3); `holo-content.ts` paper / terminal diff
  / OBJ+STL wireframe / folder. Contract: `holo-scene.ts` (+ `redactScene` for stream mode).
- **G, the voice:** `hologram-control.ts` ids; spoken forms for every control (`intent.ts`,
  `test/intent.test.ts` walks the list); "stop" variants; "shut yourself down" (program only; a
  sentence naming the computer is refused); `dictate:*` with `Ctrl+Alt+D` (SendKeys, ≤ 60 s);
  "do the <name>" runs a saved action.
- **H, TRAIN ACTION:** `packages/shared/actions.ts`, `services/action-recorder.ts`; the helper
  records clicks with UIA targets, wheel and keys, pauses on sign-in titles; replay tiers element /
  window / screen with a `.replay.log`; channels `desktop:recordStart|recordStop|recordStatus|
  actionSave|actionList|actionRun`, no delete. **No recording or replay has been run.**
- **I, the board:** `motion.ts` springs (zoom 160 ms, mouse 90, gesture 180, glide ≤ 250);
  ZOOM_LEVELS + 10, 12; CSS-scaled tween at integer render; parallax 0.94/0.97; package shadow and
  lit edge; the orb replaces the head in `AvatarApp.tsx`.
- **J, gates and drops:** `prompt:send` refuses unless U1's window is open; `tools/claude-hooks/`
  + `npm run drop:install` → `~/.claude/hooks/drop-attach.mjs`, `~/.claude/skills/drop/`, hook in
  `~/.claude/settings.json` (backup beside it).
- **L, the voice:** `npm run speech:finetune -- prepare|train|status|prune|apply|eval jarvis`;
  1,500 updates in 56 min; `model_1500_pruned.pt` (1.3 GB) applied in `profile.json`
  (`use_ema:false`); `tools/speech-server.py` loads it and scores references; eval WAVs in
  `%LOCALAPPDATA%\SkynetOS\voice\tts\finetune\jarvis\eval\`.
- **D:** `u_jarvis_tqr` U7 at (106,90) beside GameOS, `cwd C:/dev/TruthQuestRetro`.
- **E:** `confirm-window.ts` + `ConfirmApp.tsx` replace every `dialog.showMessageBox`.
- **M:** `PanelHead.tsx`, `StateBox.tsx`, `ui-copy.ts`; focus ring; reduced motion; roadmap 13–15.
- **K:** deferred boot (`did-finish-load`), async snapshot prune, router scratch, `route-cache.ts`,
  placeholder canvas cache, render-when-dirty, observers in `useChromeLayout` (roadmap 7),
  `SKYNET_PERF=1`, `userData/boot-timing.json`, `tools/png-census.mjs`.
- **N:** `isSecretPath`, `redactScene`, the scene generation guard, the 8 MB model cap, the
  recorder stop that tolerates a dead helper, the replayed last scene on load, refused chords
  shared by plan/replay/helper. `test/holo-redact.test.ts`.

**For William, in order (one action each):**
1. `npm run boot`. Everything is main-process or a shader. Watch the terminal for `[boot]` lines
   and any WebGL error; the window falls back to the 2D orb if WebGL2 is refused.
2. Press VOICE. Say "Jarvis, hello": WARMING THE VOICE for up to two minutes on the first line
   after boot, then his profile. The globe should move to the words. If it is David, read
   `[speech]` lines: the fine-tune load failing falls back to the base model, and the base model
   failing falls back to David.
3. Open any file from a Claude Code session: it should travel to the centre of the globe.
4. DESK on: the window goes to monitor one. Press TRAIN ACTION, open Notepad and type a word,
   press it again, name it "notepad test", SAVE, then "Jarvis, do the notepad test" with Notepad
   closed. Watch the first replay.
5. Listen to `finetune\jarvis\eval\`: `*_base.wav` against `*_tuned.wav`. Say which is closer.
6. On the board: wheel zoom and drag; `L` and `M` and About for the new panels; a launch outside
   the dev roots for the themed confirm.
7. In a fresh terminal session: drag a file onto it and press Enter; `/drop` explains it.

**Landmines from today:**
- `"mcpServers": ["Reclaim"]` on a node is dropped silently (only `skynet` resolves by name).
- The drop hook fires on ANY prompt naming a path, including pasted reports; over 1,500 characters
  it lists rather than inlines. It applies to sessions started after the install.
- A smoke run beside a running app used to share Chromium's cache and stall 6 s; now it has its own
  `sessionData`. Never start `release/win-unpacked/SkynetOS.exe` plainly beside the live copy.
- Smoke runs and the fine-tune fought for the GPU: training went from 1 s to 19 s per update.
- The `speech:finetune status` watcher matched "NOT RUNNING" against "RUNNING"; read the second
  line, not the first.
- `test/watch-plan.test.ts` still trips its 8 s deadline now and then in a lone run (roadmap 19).

## ScheduleOS Phase 5 — 2026-09-26 (U3 JARVIS-PRIME, William present)

William: Reclaim hooked up to a scheduling OS so he can feed it his PBS schedule, then on to Fiverr
and the sign-ups. Two forks, one owner per file; reasoning in docs/DECISIONS.md "2026-09-26 —
ScheduleOS". **Nothing committed, nothing deleted, no calendar touched, no Reclaim login made.**
`npm run verify` green: 114 files, 1,773 tests (was 113 / 1,751).

**What exists now:**
1. **Reclaim in `.mcp.json`** (repo root, tracked, no secret): `Reclaim`, http,
   `https://mcp.reclaim.ai`. Answers 401 unauthenticated. Any `claude` session with cwd
   `C:/dev/SkynetOS` gets it after William allows it once. Tool names: none recorded yet
   (`private/schedule/reclaim/mcp-tools.md` says what to do).
2. **The room** `board/scheduleos/room.board.json` (31 nodes, 10 traces; THIS WEEK, ENGINE,
   SECRETARY zones; `u_cc_secretary` CC-SECRETARY with `mcpServers: ["skynet"]`; SCHED-BUILD 06:45,
   SCHED-NUDGE 21:30, SCHED-WEEK Sunday 18:45, all `agent.run` on briefs `codex/briefs/sched-*.md`,
   all disabled). Root: `d6_scheduleos` D6 at (135,92), `e_scheduleos` from JARVIS. Palette row
   `scheduleos` `#9CF0FF` in palette.ts, skynet.gpl, docs/02, `test/palette.test.ts`. Snapshot
   `board/.snapshots/2026-09-26T21-29-42-504Z-agent-scheduleos-room/`; **Ctrl+Z will not undo it.**
3. **The week tool** `npm run schedule:week`: `schedule/pbs-shifts.json` (+ optional
   `private/schedule/events.json`) → `schedule/week.html`, `schedule/today.md`; prints a line per
   day and any 23:00–07:30 violation. `packages/shared/schedule-week.ts`,
   `test/schedule-week.test.ts` (15). Ran once against the empty inputs: seven empty days.
4. **Record:** `codex/projects/scheduleos.md` State, `private/schedule/reclaim/mcp-tools.md`,
   `codex/handoffs/financeos-scheduleos.md` (Phase 2 line, DataAnnotation done).

**Not built:** the habit import (needs the Reclaim tool list), the Hours schemes (William, in
Reclaim), CC-SECRETARY's first run, `schedule/proposals.md`, the smoke screenshot.

**For William, in order (one action each):**
1. Timezone: Google Calendar → Settings → General → Time zone → Mountain Time - Denver, then each
   of `Work – Shifts`, `Work – Prep Blocks`, `BitRunners Development`; Reclaim → Settings → time
   zone. I verify with one calendar read.
2. Reclaim login: a terminal in `C:/dev/SkynetOS`, `claude`, `/mcp`, Reclaim, finish in the
   browser, then tell me and I record the tools.
3. Feed one shift: say "PBS <day> <call time> <sport>" here, or paste rows; they go into
   `schedule/pbs-shifts.json` and `npm run schedule:week` shows the chain. The chip and the
   room appear after a restart (`npm run boot`) or the next `board:load` of root.

**Landmines:**
- `"mcpServers": ["Reclaim"]` on a node is dropped silently by `resolveMcpConfigs`; only `skynet`
  resolves. Project servers come from `.mcp.json` in the cwd.
- `f_model` points into `codex/drops/…`, which is gitignored: real here, absent on a fresh clone.
- `schedule/week.html` and `today.md` are gitignored outputs; the WEEK VIEW node is provisional
  until the first real render.

## Morning maintenance 2026-09-26

The MORNING MAINTENANCE task, fired on time for the 08:00 slot (the session's first verify started at
09:46). Unattended, per `codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no
board file touched, no dependency added, no mail on `to-hands`, no `codex/face-brief.md` on disk.
`npm run verify` was green before (112 files, 1,747 tests; up from the 109/1,708 the lead block
records, the Face's 2026-09-25 drop having landed since) and after every change (113 files, 1,751).
Stopped at the brief's bound: three improvements and one roadmap step. Reasoning in
docs/DECISIONS.md "2026-09-26 — Morning maintenance".

**Changes, all uncommitted:**

1. **Roadmap step, docs/06 "Known issues" 16** — five comments that named things that do not
   exist: `src/main/services/shell-opener.ts:279` (`trustedByUser()`), `packages/shared/vision.ts:7`
   (`vision.ts`), `src/main/services/watchers.ts:46` (`test/artifacts.test.ts`),
   `packages/shared/room-title.ts:18` (`suffixSize()`), `packages/shared/usage.ts:20`
   (`remainingHours`). One word each. Verify: green.
2. **One id slug** (roadmap 17) — new `packages/shared/id-slug.ts` (`idSlug`), imported by
   `packages/shared/phantoms.ts`, `src/main/services/ingest.ts` and
   `src/main/services/node-factory.ts` in place of three identical lines. `normaliseRoot` in
   `src/main/services/settings.ts` is now `normalisePath` (`packages/shared/usage.ts`) under its old
   name; `session-manager.ts` `underTrustedRoot` drops its redundant backslash replace. Test:
   `test/id-slug.test.ts` (4), the last one holding that `freePhantomId` and `freeNodeId` build from
   the same slug. Verify: green, 1,751.
3. **The mailbox and the gesture catalogue read before they speak** (roadmap 11 and 12) —
   `src/renderer/ui/Mailbox.tsx`: `mail` starts `null`; READING codex/mailbox/… until the first
   answer; a failed read shows COULD NOT READ with the reason and the retry (close and reopen); the
   count reads `…` until known; "Copy for the Face" toasts COULD NOT REACH THE CLIPBOARD and names
   the file when the clipboard refuses. `src/renderer/ui/GestureCatalogue.tsx`: READING THE GESTURE
   LIBRARY… and COULD NOT READ in place of "No gestures yet." before a read has answered. No test
   (renderer, roadmap 10). Verify: green. **Not seen on screen.**
4. **Two layout tests that could pass on nothing** (roadmap 18, the test half) —
   `test/layout.test.ts` "picks the component, not the zone" and "still allows selecting a zone by
   its empty margin" returned silently when their MinecraftOS node was missing; each now throws,
   naming the node. Verify: green.

**Found, left alone**, now roadmap "Known issues" 19: `test/watch-plan.test.ts` "survives `gradlew
clean`" tripped its 8 s deadline once in six lone verifies (passed in 3.1 s on the rerun). The
landmine below that says it fails only under three parallel verifies is wrong by one case. The 1 s
tickers in `FableCores.tsx` and `RemotePanel.tsx` were checked and are already gated on a countdown.

**For William:** 3 hot-reloads in `npm run dev`; 1, 2 and 4 are main-process or tests and need a
restart to matter. To see 3: press `M` and watch the head count read `…` for a frame before the
list; the failure states need a broken `codex/mailbox/` to appear. Ctrl+Z has nothing to undo here;
this session made no board edits.

## JARVIS Voice — 2026-09-24 (U3 JARVIS-PRIME, William present)

William: a launch-on-boot voice-controlled window with a blue hologram that opens programs on named
monitors, moves the mouse visibly, talks back, trains, and plans. First asked for a voice trained on
Paul Bettany's lines; declined (a real person's voice without consent); he amended it to his own
recordings as the dataset, which is the design. Built as **roadmap M13, slice 1**: design
`docs/11-JARVIS-VOICE.md`, rules docs/07 § JARVIS Voice, reasoning docs/DECISIONS.md 2026-09-24.
The contract (types, channels, settings, skeleton services) was laid first; three forks built on it.
`npm run verify` green: 109 files, 1,708 tests (was 105 and 1,651). **Nothing seen on screen; no
plan has touched the desktop.** Nothing committed.

**What exists now:**
1. **The window** (`services/hologram-window.ts`, `ui/HologramApp.tsx`, `hologram.css`,
   `packages/shared/hologram.ts`): a 240 px square, frameless, bottom-right of the primary display,
   always-on-top by setting, on the taskbar, **close is minimise**, opens with SkynetOS when
   `hologram.enabled`. A Bayer-dithered six-blue sphere at whole-number scale with rings, scanlines
   as pixels, a flicker frame; moods fault/acting/speaking/listening/thinking/idle/off from
   `moodFrom`; one ALL-CAPS caption. Buttons MIC / SAY / DESK / TRAIN / minimise, a text box (Enter →
   `voice:typed` → the board's own intent path), Esc halts and stops. TRAIN is the voice-profile
   recorder. Switch: LOOK → System → **JARVIS Voice window** (`SystemSettings.tsx`). It may call only
   `HOLOGRAM_ALLOWED`; it opens no microphone.
2. **Speech** (`services/speech.ts`, `packages/shared/speech.ts`): System.Speech in a PowerShell
   sidecar with word-boundary progress (`speech:state`), a queue, interrupt; a `server` backend
   (`POST /synthesize`, loopback only) that falls back to `sapi`. `npm run speech:probe` spoke one
   line with Microsoft David (this PC has no en-GB voice; System.Speech sees only Desktop voices).
   After `actOnIntent`, the board now speaks its one-line result (`useVoice.ts`).
3. **Voice profiles**: `PROFILE_LINES` (40 original lines in the register), profiles under
   `%LOCALAPPDATA%/SkynetOS/voice-profiles/<name>/`, recorded one line at a time through the existing
   capture window (`voice:record`, `recordOnce` in `voice.ts`, the renderer's `listen` with `maxMs`).
   `trained` stays null: the synthesis server (M13.2, not installed) trains.
4. **Desktop control** (`services/desktop.ts`, `packages/shared/desktop.ts`, `intent.ts`,
   `actOnIntent.ts`, the store's `desktopApps`/`desktopMonitors`): a separate PowerShell helper with
   `SetWindowPos`, `SetCursorPos`, `SendInput`; a Start Menu catalogue (299 shortcuts here) plus
   `settings.desktop.apps`; monitors numbered primary first then left to right ("one" = DISPLAY3,
   "two" = the 1920×1080 to its left, "three" = the portrait); `parseDesktopCommand` for "open X on
   N (and Y on M)", "move X to N", "open <site> in <browser>", "open <site>"; `replyFor` composes the
   spoken reply; ≤12 steps, halt between steps, `alt+f4`/`win+l`/`ctrl+alt+delete` refused; the
   tracker untouched. **OFF by default**: the DESK switch or `desktop.enabled`. `npm run desktop:probe`
   is read-only and ran (20 windows).
5. **The contract**: `packages/shared/ipc.ts` (19 channels, 3 events, `HOLOGRAM_ALLOWED`),
   `test/jarvis-voice-contract.test.ts` holds that none is an agent's or a phone's.

**Later the same day, M13.2 begun (William: "keep building", AIFF samples to import):**
6. **The importer** (`packages/shared/aiff.ts`, `tools/profile-import.ts`, `npm run profile:import
   -- william`): decodes AIFF and WAV in-repo (no ffmpeg here), mono, 16 kHz, silence trimmed,
   `line-import-NN.wav` plus an imported line in `profile.json`; transcripts from `transcripts.txt`,
   `--transcribe` (whisper-server), or typed in the TRAIN panel (`profile:setText`, NEEDS A
   TRANSCRIPT until then). Drop folder: `%LOCALAPPDATA%\SkynetOS\voice-profiles\william\import\`
   (created, empty at the time of writing; `profile.json` for `william` exists with 0 lines).
7. **The synthesis server**: `tools/speech-server.py` (F5-TTS, reference-clip synthesis, 127.0.0.1:
   47832, picks the longest transcribed line 2–15 s), `npm run speech:install` (Python 3.10 venv at
   `%LOCALAPPDATA%\SkynetOS\voice\tts\venv`, CUDA 12.8 torch, F5-TTS; **installed 2026-09-24: torch 2.11.0+cu128, CUDA seen on the RTX
   5070, f5-tts 1.1.22**), `npm run speech:serve`. The speech service
   now starts the server itself when `speech.backend` is `server` and nothing answers
   (`startSynthServer`), and kills it on quit. **USE THIS VOICE** in the TRAIN panel
   (`speech:setBackend`, user-only) switches to a profile; pressing it again goes back to Windows'
   voice. Every failure falls back to Windows' voice and says so. The first synthesis downloads the
   model weights (about 1.3 GB) into the Hugging Face cache. **Nothing has been heard through the
   server yet.**

8. **The profile is heard.** William dropped 380 AIFF clips (his own JARVIS impression, 2024) in
   `voice-profiles/Jarvis/import/` inside the repo; `.gitignore` now excludes `voice-profiles/`.
   `npm run profile:import -- jarvis <that folder> --transcribe`: 358 imported, 22 refused (under
   0.5 s after trimming), all transcribed by whisper, 122 usable as a reference. The first synthesis
   failed on torchcodec wanting FFmpeg; `tools/speech-server.py` now reads its WAVs with soundfile.
   The second produced an 8 s line in his voice, played aloud. `settings.json` set by the Hands at
   his request: `speech.backend: server`, `profile: jarvis`. The service's synthesis timeout went
   8 s → 90 s and the server gets a `/warm` call after it comes up, so the first line after a restart
   does not fall back to David. My trial server was stopped; SkynetOS starts its own.

9. **The VOICE button opens JARVIS** (`src/renderer/App.tsx`, `hologram:open`, `openHologram` in
   `hologram-window.ts`). A click switches the window on if needed, opens or restores it, and
   focuses it; MIC inside it is the microphone. Shift+click is the old toggle (the hard mute), and
   "Voice off" in the palette and "stop listening" still work. docs/07 Voice row updated.

10. **The buttons fit the square** (William: TRAIN ran off the right edge). `hologram.css`: the five
    nav buttons share the row's width (`flex: 1 1 0`, clip rather than push), minimise is fixed
    width, every TRAIN-panel row clips with an ellipsis, and the profile switch reads USE VOICE /
    THIS VOICE ●. Labels are held to five characters. Not seen on screen; the arithmetic at 240 px
    leaves about 45 px per button for at most 36 px of text.

11. **JARVIS answers, then listens once more** (William: "it opened a U1 jarvis window in claude
    web and said nothing … talk back to me conversationally and me to be able to continue by saying
    my next command"). Two forks:
    - **Reply** (`packages/shared/converse.ts`, `services/converse.ts`, `converse:ask` user-only,
      `useVoice.ts` rewritten, `intent.ts` `faceSend`): an unrecognised sentence goes to headless
      `claude -p` (Haiku, `converse.model`, no tools, empty MCP set, 25 s), the reply is trimmed to
      two spoken sentences and spoken by main, the exchange logged to `userData/conversation.jsonl`.
      Smoke test: 8.2 s to a two-sentence reply in the register. The 2.2 s hand-off to the Face is
      gone; "ask the face …" is the only road to claude.ai now. `test/converse.test.ts` (11).
    - **Follow-up** (`packages/shared/voice.ts`, `services/voice.ts` `listenAgain`, renderer
      `voice.ts`, `services/speech.ts` hook): after JARVIS finishes an answer to a sentence heard
      within 20 s, 350 ms later the microphone opens once without the wake phrase, for one
      sentence or 5 s of silence; silence ends the exchange. `voice.followUp: false` removes it.
      `test/voice-service.test.ts` (+6). docs/07 Voice table: two rows changed, one added.
    **Not heard live.** The 8 s on Haiku shows as `thinking` on the sphere.

**Not built (M13.3–M13.5, designed in docs/11):** the `claude -p` planner ("open my most recent
project"); action recording; a tray icon; the fine-tuned voice (shape 2) and its training trigger;
a streaming reply to cut the 8 s; an inspector for the conversation log.

**For William, in order:**
1. `npm run boot` (all main-process).
2. `L` → System → tick **JARVIS Voice window**. The square appears bottom-right.
3. MIC on. SAY is on already: type `hello` in the box; JARVIS should answer aloud with David.
4. Type `open firefox on one` with DESK off: refused in words and speech. DESK on, again: Firefox
   opens filled on the primary display. **Watch the first one.** Esc stops it.
5. Say "Jarvis, open after effects on one and firefox on two."
6. TRAIN: a profile name, CREATE, read the line, RECORD, PLAY.
7. Install an en-GB voice: Settings → Time & Language → Speech → Add voices → English (United
   Kingdom). It must be a Desktop/SAPI voice for System.Speech to see it.

**Landmines from today:**
- The speech sidecar starts `powershell.exe` first (pwsh 7's Add-Type cannot reference
  System.Speech); the wake sidecar does the reverse. Do not "fix" either to match the other.
- Three forks running `npm run verify` at once trip the 8 s real-filesystem deadline in
  `test/watch-plan.test.ts`; alone it passes. Serialise the final verify.
- The sidecar's `play` blocks its stdin loop for the WAV's duration, so `stop` cannot interrupt a
  playing profile line.
- The `url` step opens an existing browser's window and cannot tell which tab it landed in.

## The away hour — 2026-09-23 (U3 JARVIS-PRIME, William at work)

William: a detailed Tailscale setup for his side; a FinanceOS room with meters, alerts and a place to
work on income and debt; JARVIS reading and managing his inboxes with an urgency scale through one
hub; and a persistent workspace for JARVIS Prime. "Proceed." Three forks, one owner per file; this
session kept the shared docs. **Nothing committed, nothing deleted, no dialog raised, no account
logged into, no mail sent or moved.** Reasoning in docs/DECISIONS.md "2026-09-23 — The away hour".

**1. Read this first: `docs/guides/remote-setup-tailscale.md`.** Eleven sections, one action per
step with what the screen should say. On this PC everything is already done except one restart and
three presses: `npm run boot`, then `L` → System → REMOTE → **Allow remote devices** → **PUBLISH TO
MY TAILNET** (a confirm dialog; Cancel is the default) → **PAIR A DEVICE** → scan the QR with the
iPhone within 5 minutes → Share → Add to Home Screen. Not tried on a real phone; the guide says
where each "you should see" is a prediction.

**2. `private/` is the home for anything about William, and git never sees it.** `.gitignore` has
`private/`; `private/finance/`, `private/email/`, `private/prime/` exist with a README. The repo is
public: a balance or a bank's name in a handoff would ship with the next commit.

**3. FinanceOS (roadmap M11).** `board/financeos/room.board.json` (27 nodes: INSTITUTIONS zone with
J1–J4 `link.url` provisional BANK / CREDIT CARD / LOAN / SAVINGS; LEDGER zone with S1 LEDGER →
`private/finance`, S2 IMPORTS, F1 README; ADVISOR zone with U1 CC-FINANCE on the new
`codex/personas/finance-advisor.md`, T1 WEEKLY FINANCE REVIEW Sunday 18:00 and T2 BILLS DUE Monday
09:00, **both disabled**), reached from **D5 FINANCEOS** on the root board (edited on disk, snapshot
`board/.snapshots/2026-09-23T17-51-27-000Z-agent-financeos/`, **Ctrl+Z will not undo it**). The
model: `packages/shared/finance.ts` (accounts, bills, transactions, CSV import with per-institution
mappings, meters, 30-day spending and earning rates, utilisation, alerts each ending in an action;
`test/finance.test.ts`, 32). The tool: `npm run finance:report` reads `private/finance/ledger.json`
and `imports/*.csv`, prints the summary, writes `report.json`. The board: `finance:status`
(board window only) and `FinanceBlock.tsx` on the LEDGER node's inspector: a meter per account,
stale ones dotted, every alert as a state box. New room theme in `palette.ts` and docs/02.
`private/finance/` holds the README, `ledger.template.json` (fake round numbers) and
`mappings.json`; **no `ledger.json` exists: the numbers are his.** `private/finance/institutions.md`
lists what the mail survey revealed, for the J1–J4 links. Unbuilt: a `monitor.finance` kind drawing
meters on the board face; live bank data (rejected for now, DECISIONS). `npm run board:overlap`:
six boards, no overlap.

**4. Mail.** `docs/10-EMAIL.md` (Gmail as the hub; the Outlook phone app aggregates on the phone
only, so a server-side hub is needed) and `codex/briefs/email-triage.md` (the P0–P3 scale, the
categories, what runs unattended). The Gmail inbox was surveyed read-only: about 10,000 threads,
read to zero, six unread, roughly nine tenths promotions and notifications, **1 P0, 11 P1, 5 P2**
items that look like they need him, listed with dates and reasons in
`private/email/survey-2026-09-23.md`. **No label was created or applied:** the connector is
authorised read-only ("Insufficient scope"), so the mailbox is untouched; the 26-thread labelling
plan is in `private/email/labels-applied-2026-09-23.json` for a run after he re-authorises. No bank
or card writes to Gmail at all, so banking mail almost certainly lives in the hotmail account, which
this session cannot see. The Microsoft 365 connector is present and deliberately left
unauthenticated.

**5. Prime's workspace: `prime/`.** `README.md`, `toolbox.md` (every tool a session can reach, and
where things live), `playbooks/` (session start, board edit on disk, report and stop, parallel
forks, unattended run), `learning/` (repo patterns, Electron notes, a reading list), `log.md`, and
two tools: `npm run board:overlap` (all five boards clean) and `npm run board:snapshot -- <label>`.
`prime/tools/**` is typechecked by verify; `test/board-overlap.test.ts` (6). `codex/index.md`
points at it. `prime/scratch/` is gitignored. My Claude Code memory (outside the repo) now holds
William's profile, the working rules, and today's goals.

**6. A security fix, wanting his eye:** `src/main/services/remote-server.ts` now counts a bad
device token toward the ten-in-ten-minutes lockout, as docs/07 "Wrong guesses turn it off" always
claimed; before, only pairing codes counted. Test added. Verify green.

**For William, in order (one action each):**
1. `npm run boot`. Everything main-process today (the toast, `finance:status`, the remote lockout)
   needs it, and it is step 1 of the phone guide.
2. Open `docs/guides/remote-setup-tailscale.md` and do sections 2–4: three presses and a QR scan.
3. Open FINANCEOS from the root board; copy `private/finance/ledger.template.json` to
   `ledger.json`, replace every number, run `npm run finance:report`, select LEDGER.
4. Read `private/email/survey-2026-09-23.md`: the one P0 and eleven P1 items. Then docs/10 step 8
   (re-authorise the Gmail connector with the modify scope) so the next run can label.
5. Decide: which institutions go on the public board (J1–J4), and whether hotmail forwards into
   Gmail.

**Landmines from today:**
- `board/.snapshots/2026-09-23T17-47-10-359Z-agent-help/` was made by running `board:snapshot`
  with `--help` (the label became "help"). Harmless, gitignored, not deleted (docs/07).
- vite-node strips the script path from `process.argv`; a `.ts` tool cannot recognise itself there.
- The Gmail connector's scope, and whether a chip-launched session has the connector at all, are
  the two facts that gate every mail automation. Neither is in the repo's control.

## Morning maintenance 2026-09-23

The MORNING MAINTENANCE task, run as a catch-up for the 08:00 slot. Unattended, per
`codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no board file touched, no
dependency added. `npm run verify` was green before (103 files, 1,604 tests) and after every change
(103 files, 1,606). Stopped at the brief's bound: three improvements and one roadmap step, inside the 45
minutes. Reasoning in docs/DECISIONS.md "2026-09-23 — Morning maintenance".

**Changes, all uncommitted:**

1. **Roadmap step, M8 "Windows toasts"** — `packages/shared/schedule.ts` (`notify` is a `TaskAction` and a
   `DispatchPlan`; `taskLabel` shared with the scheduled prompt), `src/main/services/scheduler.ts` (an
   Electron `Notification`, titled with the task; a dev copy borrows electron.exe's App User Model ID),
   `packages/shared/node-fields.ts` (the Action field's help). Tests: `test/schedule.test.ts` "reads a
   notify action as its message, and refuses one with nothing to say" and "shows a notify action as a
   toast titled with the task". One older assertion, that `notify` was unsupported, was replaced by the
   new tests rather than loosened. Verify: green, 1,606. **The toast has not been seen on screen.**
2. **Space works on the usage meter's three role="button" spans** — `src/renderer/ui/UsageMeter.tsx` lines
   143, 165, 182. They answered Enter only. No test (renderer). Verify: green.
3. **A gesture switch that fails to save says so** — `src/renderer/ui/GestureCatalogue.tsx`, `toggle`.
   It never read `result.ok`. No test (renderer). Verify: green.
4. **A failed schedule read shows as a warning** — `src/renderer/ui/ScheduleBlock.tsx`. A rejected
   `task:status` rendered READING THE SCHEDULE… in green for as long as it failed; now COULD NOT READ THE
   SCHEDULE with the reason and the 30 s retry. No test (renderer). Verify: green.

**Found, left alone**, now on the roadmap as "Known issues" 11–15: mailbox and gesture catalogue claim
emptiness before and after a failed read; the mailbox's clipboard copy has no failure path; a failed
away-mode save keeps the typed value; the MANUAL chip's tooltip drops its instruction on failure; six
bare fallback strings. And, reported after the bound was reached, "Known issues" 16–18: five comments
naming things that do not exist (one word each), the id slug and the path normaliser each written
three and two times, and twelve exports in `src/main/services/` with no reader, four of them saying
they exist for tests. 16 is the obvious first pick for the next run.

**For William:** 2, 3 and 4 hot-reload in `npm run dev`; 1 is main-process and needs a restart. To see 1:
open DeductionOS, select T1 Daily drill reminder, press **Run now**; a Windows toast titled "T1 Daily drill
reminder" should appear, and the inspector's LAST MANUAL RUN line should read "showed a toast: …". If
nothing appears in a dev copy, check Windows Settings → Notifications for an "electron" entry that is off.
Ctrl+Z has nothing to undo here; this session made no board edits.

## Refresh, the installer, updates, and sessions on the phone — 2026-09-21 (U3 JARVIS-PRIME)

William asked for three things: a board that notices a rebuilt jar, an exe with an update workflow,
and Tailscale for his phone and iPad. All uncommitted. `npm run verify` green at the end (103 files, 1,604 tests; was 98 and 1,544). Reasoning in docs/DECISIONS.md, 2026-09-21.

**1. The board sees builds (the TimeServed fault).**
- Cause: `watchBoard` skipped directories that did not exist, so a never-built mod was never
  watched; and the relink poll refreshed targets but not artifacts, so the cartridge kept NO BUILD.
- `packages/shared/watch-plan.ts` + `src/main/services/watchers.ts`: a missing directory is waited
  for at its nearest existing ancestor (three steps at most, never a drive root or a Windows system folder), and the watch
  re-plans when it appears or when a watched directory is removed.
- `refreshFiles` in the store: **F5**, the palette ("Refresh files and builds"), a **Refresh (F5)**
  button on file nodes in the inspector, the window regaining focus, and the relink poll. The toast
  names what changed (`packages/shared/refresh-summary.ts`).
- Tests: `test/watch-plan.test.ts` (16, two against a real temp directory: first build, clean then
  rebuild), `test/refresh-summary.test.ts` (9).
- **Needs a restart** (the watcher is main-process). Not seen on screen by a person; the packed exe's
  smoke capture of MinecraftOS does show `TIMESERVED-1.2.0.JAR V1.2.0`.

**2. The installed program (docs/09-RELEASE.md, roadmap M10).**
- `release/SkynetOS-0.1.0-x64.exe` exists (145 MB). **William has not run it.** `npm run install:local`.
- Program and data are separate: an install's data home is the repo (`services/home.ts`). ABOUT shows
  the home, the build and the update state.
- `npm run pack | dist | release | install:local | release:publish`, `tools/make-icon.mjs`,
  `tools/build-info.mjs`, `tools/release.mjs`, `tools/ship.mjs`. Version is now **0.1.0**.
- Updates: `src/main/services/updater.ts`, electron-updater, GitHub Releases. Nothing is published;
  `npm run release:publish` is William's.
- Start with Windows sets the exe when pressed in the installed copy.
- The packed exe was run through the smoke harness beside the live dev copy: home
  `C:/dev/SkynetOS (built-from)`, five boards, the full screenshot set.

**3. Tailscale and the phone.**
- This PC needs nothing installed: Tailscale is signed in, MagicDNS and HTTPS certificates are on
 , the iPhone is on the tailnet. Nothing is published yet.
- Left for William, all user-only switches: restart SkynetOS, `L` → SYSTEM → REMOTE → **Allow remote
  devices** → **PUBLISH TO MY TAILNET** → **PAIR A DEVICE**, scan the QR with the iPhone.
- Sessions: an `agent.code` node's editor has **Reachable from my phone** (`remoteControl`). Its next
  launch adds `--remote-control "<designator> <name>"`; the Claude app, signed in as William, then
  reads and drives the session. docs/07 "Sessions from the phone". Not tried on a phone.
- Roadmap "Known issues" 9 (half revoke) is fixed, with a test.

**An incident, caused by this session and fixed in it.** The smoke runs of the packed exe overwrote
and then removed the live app's `%APPDATA%/SkynetOS/control.json`. William's app kept running, but the
skynet MCP tools answer SKYNETOS IS NOT RUNNING until it is restarted. `npm run smoke:shots` always
had this fault. Fixed: a smoke run keeps its control file in its capture folder, and a process removes
only a file that names its own pid (`packages/shared/control-file.ts`, `test/control-file.test.ts`),
proved with a decoy that survived a run. The `to-face` note for this session was written by hand.

**Landmines from today:**
- **Never start `release/win-unpacked/SkynetOS.exe` plainly while William's app is open:** it takes
  over from the running copy (`services/instance.ts`). Run it with `SKYNET_SMOKE_DIR` and
  `SKYNET_SMOKE_SHOTS_ONLY=1`, which is exempt and writes nothing to the board.
- A bash heredoc collapses doubled backslashes even with a quoted delimiter. Write regex-bearing
  scripts with the Write tool.
- `npm install` from the Claude Code shell needs `env -u npm_config_allow_scripts`.
- The installed copy and the dev copy share `%APPDATA%/SkynetOS`, settings and `skynet.db` included.
- An older installed build refuses a board that uses a schema field it does not know.
  `remoteControl` is the first such field. It is in the 0.1.0 installer as rebuilt at the end of this
  session; any build made earlier today is not the one to install.

## Morning maintenance 2026-09-19

The MORNING MAINTENANCE task, run as a catch-up for the 08:00 slot. Unattended, per
`codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no board file touched, no
dependency added. `npm run verify` was green before (98 files, 1,538 tests) and after every change
(98 files, 1,544). Stopped at the brief's bound: three improvements and one roadmap step, well inside
the 45 minutes. Reasoning in docs/DECISIONS.md "2026-09-19 — Morning maintenance".

**Changes, all uncommitted:**

1. **The Frame select says what each frame draws** — `packages/shared/node-fields.ts` (`optionHelp`
   on `FieldSpec`, set to `FRAME_BLURB` on the frame field) and `src/renderer/ui/NodeEditor.tsx` (the
   `title` of each option, and of the select for the chosen option). `FRAME_BLURB` was written for
   this tooltip and nothing read it. Test: `test/node-fields.test.ts` "says what each frame does, for
   every frame the select offers". Verify: green, 1,539. **Not seen on screen.**
2. **The schedule readout's errors end in an action** — `packages/shared/schedule.ts`, `nextRunFor`.
   "DISABLED" and "THIS SCHEDULE NEVER FIRES" now say to tick Enabled, or to check the day and month
   fields. Test: five new cases in `test/schedule.test.ts`; `nextRunFor` had none. Verify: green, 1,544.
3. **The REMOTE panel survives a rejected call** — `src/renderer/ui/RemotePanel.tsx`. `toggle` no
   longer leaves the switch disabled when main rejects, and `revoke`, `makeCode` and `publish` say
   what failed instead of nothing. No test: there is no DOM environment (roadmap "Known issues" 10).
   Verify: green, 1,544. **Not seen on screen.**
4. **Roadmap step, docs/06 "Known issues" 8 (exports nobody imports)** — every one of the fifteen
   read: fourteen are live inside their own file and stay exported; `FRAME_BLURB` was the dead one
   and is change 1. A wider count found three more with no second mention. One fixed:
   `src/main/services/settings.ts` imports `REMOTE_DEFAULT_PORT` instead of repeating 47821. Two
   left for William: `isChannel` and `FEATURE_NAMES`. Verify: green, 1,544.

**Found, left alone**, now on the roadmap as "Known issues" 9 and 10: a failed save in
`revokeDevice` leaves a device half revoked (socket still open, token good again after a restart);
and no `.tsx` handler can be unit-tested without a DOM library, which is a new dependency.

**For William:** the renderer half (1 and 3) hot-reloads in `npm run dev`; 2 and 4 are main-process
and need a restart. To see 1: open any node's editor, Appearance, hover the Frame select with a frame
chosen. To see 2: untick Enabled on a `task.scheduled` node and read its inspector. Ctrl+Z has
nothing to undo here; this session made no board edits. The working tree already held several
hundred uncommitted files, so `git diff` on a file shows earlier work as well as this run's.

## The MinecraftOS mod grid — 2026-09-15 (afternoon, U3 JARVIS-PRIME)

William: "build out the layout of the other minecraft mods … formatted the same as The Stalker …
background image behind, and its agent, repo, and jar lined up … all of the mod layouts sorted
neatly into a grid." Seven mods: LociBook, Just1Nudge, TimeServed, ThereCouldBeGiants, PaceKeeper,
TheStalker, MCCamOp. All seven repos are on disk under `C:/dev`.

**Done, in `board/minecraftos/room.board.json`, uncommitted:**
- Seven identical clusters in two columns (x 32 and 110) and four rows (y 30, 54, 78, 102). Each:
  a 59x18 backdrop (`minecraft-cover.jpg`, the Stalker's) three tiles proud of a 53x12 zone; an
  8x7 castellated agent at +2,+3 with the mod's `icon.png` as its face; the LED beside it; the repo
  at +21,+3; the jar at +46,+3; screws at the zone's corners; agent → repo → jar wires, and jar →
  Client mods. Row 3 is LociBook and Just1Nudge; row 4, left, is MCCamOp.
- PaceKeeper, Giants and TimeServed were brought to the Stalker's shape (agent 7x6 → 8x7, zone 11 →
  12 tall, castellated frame, backdrop, icon). Their ids, designators, notes and priorities are
  unchanged. The Stalker's own nodes did not move.
- William's `u_new_agent` (Claude-MCCamOp, made in-app at 17:17) is now `u8_agent_mccamop`,
  CC-MCCAMOP, keeping his `prelaunch` and icon. Its session id in `skynet.db`, if any, is under the
  old id.
- The deployment bus, the backlog and the second fiducial moved down 48 tiles; `grid.height` 132 →
  180. Nothing else moved.
- Phantoms `ph_just1nudge` and `ph_mccamop` withdrawn (U3's own; they are real nodes now). The two
  remaining phantoms moved with the bus.
- Not added: TimeServed → Client mods. It is a server-side mod that deploys to Goobtropolis only.
- Snapshot of every board before the edit: `board/.snapshots/2026-09-15T17-51-43-000Z-agent-mod-grid/`.
  **Ctrl+Z will not undo this** (edited outside the command bus); `git checkout board/` or the
  snapshot restores it.
- Checks: `validate:board` ok (80 nodes, 24 traces); `paths:check` portable; no two components
  overlap; extent 166x163 inside 192x180; vitest 1,538 green (the router test routes the real board).
- The running app re-reads the file on the next `board:load`, so leaving and re-entering the room
  shows it; a room already open shows the old layout until then.

**Not seen on screen.** Backdrop overlap of the two columns: column L's backdrop ends at x 88,
column R's starts at 107, so they do not touch. Icons on chips have been seen only for William's
own MCCamOp node.

## Morning maintenance 2026-09-15

The MORNING MAINTENANCE task, run as a catch-up for the 08:00 slot. Unattended, per
`codex/briefs/morning-maintenance.md`. Nothing committed, nothing deleted, no board file touched.
`npm run verify` was green before (97 files, 1,529 tests) and after every change (98 files, 1,538).
Stopped at the brief's bound: three improvements and one roadmap step. Reasoning in
docs/DECISIONS.md "2026-09-15 — Morning maintenance".

**Changes, all uncommitted:**

1. **Drag badges no longer overlap** — `src/renderer/ui/DragBadges.tsx`. The DIRTY PLUSH over PANIC
   fault from "What is next" 1 ("Known, seen in a screenshot"). The phantom plates' push-below rule
   now lives in `src/renderer/ui/stack-plates.ts` (`pushBelow`, `boxesOverlap`, `plateOrder`) and
   both overlays use it. `Phantoms.tsx` calls the helper instead of its inline loop; same comparison,
   same order. Test: `test/stack-plates.test.ts`, 8 cases. **Not seen on screen**: the rAF placement
   cannot run under vitest. Verify: green.
2. **Dead helper removed** — `packages/shared/adaptive.ts`, `ema`. No importer, no caller in its own
   file, a comment describing callers that did not exist. Verify: green.
3. **Roadmap step, docs/06 "Known issues" 1 (rotation)** — `test/node-fields.test.ts` now pins that
   the rotation control is offered on `decor.part` and `decor.image` only, for every kind. The
   hiding half is ticked with that evidence; rotating component art stays open. Verify: green.

**Found, left alone**, now on the roadmap as "Known issues" 7 and 8: `useChromeLayout`'s 400 ms
re-measure, and a dozen never-imported exports in `packages/shared/`.

**For William:** restart `npm run dev` or `npm run boot` and zoom the root board out to 1/4x: the
DIRTY PLUSH and PANIC badges should stack instead of covering each other. Ctrl+Z has nothing to undo
here; this session made no board edits.

**Session before (2026-09-12, U3 JARVIS-PRIME, gesture baseline):** rebuilt gesture recognition from
geometry up for the five controls. Details under "Gesture control — 2026-09-12, the baseline".

**Before that (2026-09-11/12, U3 JARVIS-PRIME, gesture rig):** hand roles, the training wizard, the
catalogue audit. Details under "Gesture control — 2026-09-11".

**Session before (2026-09-11, U3 JARVIS-PRIME):** gave the Face a way to read this machine. `FACE-BOOT.md` at the repo root, rebaked by a pre-commit hook. `standing:` mail now writes `codex/face-brief.md`. The panel honours a pasted header, so `run:` works through it for the first time.
**Then:** the Face sent its face-brief protocol (v1: five sections, a header with written-at and supersedes). SkynetOS now writes that header itself, and FACE-BOOT shows the orders in force as section 5. The Face has not yet sent a first instance; the protocol message William relayed was cut off mid-sentence.
**Restart SkynetOS once more** before the first `standing:` message: the dev app was restarted before the protocol header landed. An older app still works; it just writes the pre-protocol header, which is still read correctly.
**Session before that:** stood SkynetOS up on the second desktop (`William-Desktop`). No code changed.
**Milestones done:** M0–M4, plus most of M5 (usage telemetry, animation).
**Committed by William since:** U3's read list, zoom down to 1/4x, the Browse fix, group selection, couriers on the traces, file-based usage credit, and the system monitor panel.
**Uncommitted, built on 2026-09-11 by this session and its parallel agents (forks A–F), in three batches:**
- **Batch 1:**
  - wires: black outlines, parallel lanes, selectable, trace inspector;
  - prompt node `agent.prompt` (quick chat to the Face);
  - monitor widget on the PSU/MONITOR faces;
  - Fable 5.1 → Opus 5 fallback with the CORES countdown;
  - effects (chase and scan, plus colour and speed on every effect);
  - drive auditor `agent.audit`;
  - usage calibration;
  - node editor sections;
  - one-line help and the `?` key panel;
  - wrapped drag badges.
- **Batch 2:**
  - copy, paste and duplicate (Ctrl+C/V and a right-click menu, one undo per paste);
  - Summon JARVIS from any node;
  - countdown digits in seven whites and greys;
  - earthy tones on the editor sections;
  - the board LOOK panel (`L`: hue, saturation, brightness and contrast, a dithered vignette, a square tiled background);
  - phantom recommended nodes: about 4 per room, a tick or a cross, seeded on every board, Shift+H hides them;
  - `store.explorer`, a retro file explorer (RESEARCH → `C:/dev/DirtyPlush/research`);
  - the DIRTY PLUSH REPO node;
  - the research library with its fetch tool (`npm run research:fetch`);
  - the Dirty Plush codex entry;
  - an efficiency pass: the monitor widget no longer keeps PowerShell running, and the relink poll backs off.
- **Batch 3:**
  - the corner prompt to the Face (bottom left, `/`) with rotating quotes;
  - `agent.prompt-to-node` (PROMPT → NODE: briefs a fresh JARVIS Prime to build a node);
  - a proposed voice, `codex/personas/voice-blend.md`, not in force;
  - `npm run smoke:shots`, screenshots only, safe beside a running app;
  - OBSIDIUS (`u_obsidius`, an `agent.code` in the SolidState Sync vault, tagged `obsidian`),
    wired to the nightly journal;
  - a click on the journal (`t1_nightly`) writes a new Obsidian note into
    `01 Personal/-a- JOURNAL/SkynetOS/`, with frontmatter and the vault's own tag spelling. It
    never overwrites (`wx`);
  - every Obsidian-aware session gets `codex/personas/obsidian.md` inlined (`isObsidianAware`);
  - recommendation plates never overlap, and their tick and cross say why when they cannot act.
- **Remote (fork Q):** the whole app on an iPhone, iPad, Mac or second PC. It is the same renderer,
  served from 127.0.0.1 over a WebSocket, reached through Tailscale, with pairing by QR code and a
  `remote` actor. It is off until William turns it on in LOOK → SYSTEM → REMOTE. Steps are in
  "What is next" item 9. The same fork fixed a desktop bug: when the pool was 90% spent or more,
  the usage meter's `fault` class picked up the fault-screen layout, which stretched the meter
  down the window and turned its bars vertical.

**`npm run verify` is green at 1,233 tests (77 files)** after the overnight batch: forks N–Q, the room restyle, the Face window fix, and the usage meter folding on a phone.

It has been seen only in smoke captures (`npm run smoke:shots`):
- the four restyled rooms;
- the layout audit: 56 desktop states plus the phone and tablet windows, with 0 overlaps, 0 off-screen and 0 clipped;
- the remote pages, over the bridge.

It has not been seen in William's running app. SkynetOS needs a restart for everything main-process: the renderer half hot-reloads in `npm run dev`; the main-process half does not.

---

## Voice, two hands and THE MATRIX — 2026-09-12

**Voice.**
- `src/main/services/voice.ts` runs three things, and `voice:setEnabled(false)` stops all three:
  - the wake sidecar: PowerShell and System.Speech, with a closed grammar from `wakeScript`;
  - `whisper-server.exe` on 127.0.0.1:47831;
  - the hidden capture window: `src/renderer/voice.html`, partition `voice`, microphone only, no network.
- The board side is `ui/useVoice.ts` and the summoned JarvisDock.
- Settings keys: `voice.server`, `voice.serverModel`, `voice.port`, `voice.phrases` and
  `voice.captureLabel`. The defaults point at `%LOCALAPPDATA%/SkynetOS/voice/cuda/Release/whisper-server.exe`
  and `…/voice/models/ggml-large-v3-turbo-q5_0.bin`, both present on William-Desktop.
- `npm run voice:probe` checks the engine with synthesised speech and no microphone. Last run: loaded in
  1,325 ms; sentences took 64–83 ms, and all four came back word for word.
- Rules: docs/07-SECURITY.md → Voice.

**Gestures** (`gesture-control.ts`):
- Two raised open hands put the cursor between them.
- Zoom events carry x and y, and `useGesture.ts` zooms with a wheel event at that point.
- A click lands at the cursor 70 ms before the close was noticed.
- An unmistakable fist enters at once.
- Movement starts a drag only after 150 ms closed.
- The hand that closes while two are up keeps the controls.
- `test/gesture-two-hands.test.ts`: 7 of its 8 tests failed on the old code, and all pass now.

**The pointer.** `ui/cursor-sprites.ts`: a Windows 3.1 arrow, and a closed hand while dragging.

**THE MATRIX.**
- The code:
  - `packages/shared/matrix.ts` — the geometry, with 21 tests;
  - `src/renderer/matrix/MatrixView.tsx` — a software rasteriser;
  - `src/main/services/visits.ts` — `userData/visits.json`, written on every successful `node:open` from
    the board window;
  - the `node:visits` channel.
- It opens with `G`, the MATRIX button, or "open the matrix".
- `npm run smoke:shots` now also captures `07-matrix.png` and `08-matrix-zoomed.png`.
- A colour census of the globe in that capture found exactly the room's four colours.

**The breadcrumb row.**
- The room path truncates; the switches do not.
- Below 1100 px wide the switches show icons alone.
- The planner places the usage meter and LOOK (`usageTop`, `lookTop`).
- A remote screen does not show MANUAL or VOICE.
- Layout audit: all 56 desktop states failing → 6. Those 6 are the HUD clipped with the inspector open,
  which was already the case before this work.

## Gesture control — 2026-09-12, the baseline

**Why most gestures did nothing:** the driving-hand gate required the old pointing posture (so an open
hand and a fist never drove), `hand-metrics.ts` measured upright hands 44% too narrow at 16:9 (so they
failed the readability gate), and the pointer sat on a fingertip that moves 22% of the frame when a
fist closes. Not the training data.

**New files:** `packages/shared/hand-geometry.ts` (3D curl as reach, fused points with perspective undone,
palm side from anatomy), `pose-model.ts` (Student-t mixture with near-miss rejection; refinement from
recordings), `one-euro.ts` (cursor filter), `hand-synth.ts` (kinematic hand + pinhole camera);
`tools/gesture-eval.ts` (`npm run gesture:eval`) and `tools/gesture-model-probe.mjs`
(`npm run gesture:probe`). Tests for each, plus a rewritten `test/gesture-control.test.ts` in which a
synthetic hand performs every control frame by frame.

**Rewritten:** `gesture-control.ts` for the five controls; `hand-roles.ts` takes an injected control-pose
gate and the aspect ratio; the vision page prefers MediaPipe's GestureRecognizer
(`%LOCALAPPDATA%/SkynetOS/vision/gesture_recognizer.task`, downloaded 2026-09-12, SHA-256 in DECISIONS)
and falls back to the HandLandmarker; the wizard records pose features at the shutter and has a CHECK
DIRECTION step; `useGesture.ts` moves the cursor by the driving camera's measured mirroring.

**Measured:** synthetic accuracy table in DECISIONS (open 98–100%, fist 99.6–100%, peace 96.5%, per
frame). The model probe loads the recognizer in-app on GPU in 330 ms and runs at 3.3 ms a frame.

**Landmines:**
- Recordings made before today carry no pose features, so they sharpen nothing. Re-record to teach the
  pose model.
- `DEFAULT_MIRRORED` changed meaning and value: it is now camera geometry, default `false`. The label
  correction is `labelsSwapped`. Never derive one from the other.
- `handMetrics(hand, aspect)` defaults to 1 for the older square-coordinate test hands. Anything fed
  real camera landmarks must pass 16/9.
- Top-level `await` in an ESM Electron entry deadlocks `app.whenReady()` — every probe uses an unawaited
  `main()`.

## Gesture control — 2026-09-11

Reasoning in `docs/DECISIONS.md` under "Hands have roles, training has a conscience, and gestures
have variants". Everything here is **built, typechecked, tested and bundled, and none of it has
been in front of a camera yet.** That is the whole of what is next.

### Per-hand roles (`packages/shared/hand-roles.ts`, `test/hand-roles.test.ts`)

`assignHands(hands, previousDriver, config)` gives every hand a role each frame — `driver`,
`support`, `resting`, `edge` — from where it is (a title-safe action boundary), what shape it is
in, and how readable it is. Sticky driver, so the pointer does not flick between two raised hands.
This replaces `hands[0]`, which is what made the cursor work only with both hands present.

`gesture-control.ts` now separates the SUBJECT of recognition (any readable hand) from the hand
that is DRIVING, because a fist is not a pointing posture and the halt and suppression gestures
were unreachable while recognition was gated on a driver. Zoom needs two `raised` hands, not two
pointing ones — a zoom is made with cupped hands.

### The wizard (`src/renderer/vision-train.ts`), rewritten

- **Paced.** 3 s countdown before the first keyframe, 1.8 s between keyframes, 2 s between takes,
  and the shutter waits for four frames within 0.045 hand spans before firing — with a 2.5 s
  timeout so a tremor cannot deadlock it.
- **Cropped hand thumbnail per keyframe** (`snapshotHand` in `vision.ts`). Transient data URL,
  never written, never sent over IPC.
- **Keyframe editor** before START: `+`/`−` between 1 and 3. Arms on the first click, acts on the
  second, because it discards the gesture's examples.
- **RETRY CAPTURES** per gesture, and **REDO LAST KEYFRAME** within a take.
- **Alternative takes** — clean, rough, angled, other-hand, far — offered once a clean set exists.
- **A fourth phase, CHECK**, which audits what was just taught and offers REPAIR.

### The wizard's buttons are pinned (fixed after William hit it)

The first run trapped him on the intro screen: the window is a fixed 820x620 with
`overflow: hidden`, and the new furniture pushed START and NOT NOW below the fold. `.wz` is now a
flex column with a scrolling `.wz-body` and the action row pinned outside it; empty furniture
collapses; the previews use `clamp(120px, 24vh, 220px)`.

`npm run gate:wizard` (`tools/wizard-layout-probe.mjs`) checks all six phases at the real window
size in real Electron and reports which buttons, if any, fall off. Holds to a 150px viewport.
**Landmine:** a top-level `await` in an ESM Electron entry deadlocks `app.whenReady()` — put the
work in an unawaited `main()`.

### The 2026-09-12 rework (second pass, after William's first real training run)

- **Shutter is a clock**: 8s countdown per keyframe, banks whatever is in shot at zero; 2s red grace
  only when nothing at all was visible. No detection gate.
- **Training detection at 0.15** (control stays 0.5), `numHands: 2` always in train mode.
- **Both cameras banked** per take, one example each, tagged by lens. Thumbnail wall shows a row per
  camera.
- **Three hand modes**: `one` / `two` / `both`, declared per gesture. Second hand on its own
  `offhand` track. `hands: 2` from earlier that day migrates to `mode: 'two'`.
- **Travel gestures**: `travel: true` changes the prompts to START/FINISH positions; every sample
  records `path` (palm centre per keyframe).
- **New vocabulary**: open hand = cursor, fist = click, fist + travel = drag, open to peace = right
  click. ONE FIST is RETIRED (`RETIRED_BUILT_INS`) because it was trained to be ignored and a fist
  is now the click.
- **Confirmation after every take** — which also kills the endless-variant loop (only a successful
  take used to count toward the end condition). Plus BACK between gestures.
- **Handedness — reworked after William reported it inverted.** ONE calibrated fact, `mirrored` on
  the calibration profile (default `true`, i.e. most webcams present a mirror). Both rules derive
  from it: `sideFromLabel` for labels, `rightHandHasSmallerX` for the position fallback. The camera
  page passes the landmarker's label through untranslated. Loaded back on wizard start — the first
  version wrote it and never read it. Correctable from AIM *and* from the gesture card
  (`SWAP L/R`), and the detected hand is named on every camera row during a take.
  **Landmine:** never interpret a handedness label or a left/right position anywhere without going
  through those two helpers. Two independent guesses is what caused the bug.
- **`packages/shared/gesture-analysis.ts`**: leave-one-out accuracy, per-gesture separation, fitted
  thresholds (geometric mean of own-spread and nearest-rival), measured travel axes. `TUNE FROM MY
  DATA` in CHECK writes the thresholds in and reports accuracy before/after. New IPC:
  `gesture:analysis`, `gesture:tune`, `gesture:setMode`, `gesture:setTravel`.

**Not yet done, and it matters:** `gesture-control.ts` still implements the OLD poses at run time —
aperture-based pinch for the click, roll for the right click. The catalogue now describes the new
vocabulary and the trainer records it, but the live tracker has not been rewritten to match. Until
it is, training teaches the right things and control still acts on the old ones.

### The safety net (`libraryHealth`, `gesture:health`, `gesture:repair`)

A sample is condemned only if it is nearer to a different gesture than to its own siblings AND does
not belong with its siblings either. The second clause is load-bearing: without it, one intruder
landing on CURSOR condemns the whole of CURSOR too. Endangered-but-innocent classes are marked
`watch` and left alone. The board's catalogue shows the verdict as a banner with a REPAIR button.

### New IPC

`gesture:resetSamples`, `gesture:dropSample`, `gesture:setFrames`, `gesture:repair` (vision page
only, `VISION_METHODS`); `gesture:health` (both windows, `VISION_SHARED`).

### CLOSE THE BOOK

One hand shutting like a cover switches manual control off. Intercepted in `visionEvents` in main —
the way out must not depend on the board being responsive — then forwarded so the board can put its
crosshair away.

## What landed this session

Reasoning for each is in `docs/DECISIONS.md` under 2026-09-11.

### 1. FACE-BOOT.md: the Face's whole view of the repo

The Face tested its reach. Drive is search-only. GitHub works, but it can fetch only URLs that
William pasted or that appeared in an earlier result, and it cannot list directories. Its entire
cold-start reach is the root page plus one hop. So `FACE-BOOT.md` sits at the root and inlines:
the codex index, unread `to-face/` mail, board truth (every unresolved target, every provisional
node, resolved through `target-resolver.ts`), this handoff's lead block and "What is next" titles,
and the MCP tool names.

- `npm run face:bake` → `tools/face-bake.ts` (vite-node) → `src/main/services/face-boot.ts` (pure).
- `npm run face:hook` installs a **pre-commit** hook that bakes and stages it. Installed on
  William-Desktop and WF_LAPTOPMAIN; the laptop's first bake landed as `04cb826`. Board truth is
  resolved on whichever machine committed last, and the file names it.
- The lead block and numbered bold titles under "What is next" in THIS file are what the Face sees
  as the Hands' state. Keep them accurate and keep that shape.

### 2. Standing orders

A message with `standing: true` makes SkynetOS write its body over `codex/face-brief.md`, then
archive it. The Face owns the file and the Hands never edit it. Every Hands session opens with it
inlined between the briefing and the mail (`session-manager.ts`). Only the node picked by
`pickHandsNode` (`packages/shared/face-brief.ts`) receives it, and `run:` dispatch now uses the same
function. The file does not exist yet: the Face has a shape for it and has not sent it.

### 3. Mailbox fixes

- The panel lifts a pasted header (`liftPastedHeader`). Before this, a `run:` pasted through the
  panel landed in the body and never fired.
- MCP `mailbox_send` never passed `from`, so agent mail was signed `undefined`. It also wrote
  `to: to-head`. `normaliseSide` fixes the side and `from: 'hands'` fixes the signature.
  Verified live after the restart: the side is right. The signature still came out `unknown`,
  because the MCP server is spawned once per Claude Code session and this one predates the fix.
  A fresh session picks it up.
- The mail section of a briefing now gives absolute paths, because U3 runs from `C:/dev`.

### 4. The resolver runs without Electron

`settings.ts` reads `%APPDATA%/SkynetOS/settings.json` directly when `app` is absent, and never
creates it from there. `target-resolver.ts` derives its board root from `skynetRoot()`. `tools/**/*.ts`
is now typechecked.

### 5. Today's board work (uncommitted)

- **Wires.** Parallel lanes (`board/wire-lanes.ts`, pure). A black outline under every run, drawn in
  one Graphics per wire (`traces.ts`). Per-edge `color`, `stroke` and `width` 1–4, with `ink` as a
  wire-only token (`palette.ts`). `EdgeInspector.tsx`. Click hit-testing is `wireAt`.
- **Prompt node** (fork A). `agent.prompt` sits under U1 as `q_quick_chat`. `prompt:*` channels are
  user-only. Delivery is `prompt-send.ts` and `prompt-page.ts`.
- **Monitor widget** (fork B). `monitor-widget.ts` and `live-slots.ts`. `showSystemGraphics: false`
  puts the node's chosen image back.
- **Fable fallback** (fork C). `model-availability.ts` in shared and main, `FableCores.tsx`, and
  `--model`/`--effort` in `launch-args`. Settings `autoModel` and `fableResetsAt`.
- **Effects.** `board/effects.ts` (pure). Chase and scan, plus a colour and a speed (25–400%) on every
  effect. They are drawn on `effectLayer` above the nodes.
- **Drive auditor.** `agent.audit` is launched as an `agent.code` session with
  `codex/personas/drive-auditor.md` inlined. The persona quarantines and never deletes.
- **Calibration.** `calibrateFromLimits` reads `quotaLimits` refusals out of the transcripts.
  `PlanDialog` offers the measured limit, or a percentage typed in from `/usage`.
- **Editor sections.** `SECTION_ORDER` and `sectionOf` in `node-fields.ts`. A section with a missing
  required field opens itself.

---

## Second desktop — state as of 2026-09-10

`npm ci` and `npm run verify` are green here. Of 63 target paths across the five boards, 41
resolve. Everything the board points at inside the repo (`%SKYNET%`), in OneDrive
(`%USERPROFILE%`), and in `%APPDATA%/.minecraft` relinked untouched. FACE-BOOT's count differs (32
unresolved primary targets) because it counts one target per node, not every path field.

The rest is **not a portability bug**:

- **TruthQuestRetro was cloned here.** This machine has Build Tools 2026 and no VS 2022, so the
  repo's `win-debug` preset cannot configure. A gitignored `CMakeUserPresets.json` in that repo
  adds `win-debug-vs2026`, which builds into the same `build/win-debug` folder the root board's
  PLAYER and FORGE nodes point at. Rebuild with `cmake --build --preset win-debug-vs2026` using the
  CMake bundled in Build Tools, since none is on PATH.
- **The gameos room's TQR paths are stale on every machine.** `tools/forge` is `forge/`,
  `docs/design.md` is `docs/design/game-design.md`, the executables are `player.exe` and
  `forge.exe`, and there is no `assets/` folder (art lives in `content/` and `assets-inbox/`).
  Not repointed: Release vs Debug is the user's call.
- **Five Minecraft repos exist nowhere but the primary desktop.** GoobtropolisTest, Hurtcraft,
  JohnWickMobs, TheBlobs, TimeServed are not on GitHub.
- **storyos and deductionos still carry `REPLACE_ME` template paths** from the base commit. The
  novels are actually in `%USERPROFILE%/OneDrive/Documents/01 DOCUMENTATION/` and the
  "Something In The Woods (PANIC) Novel" Claude project folder.
- **Anki is not installed** on either desktop.

Session ids in `skynet.db` do not travel, so "Resume conversation" on an agent node starts fresh
here the first time.

---

## Landmines

### New this session

- **Voice hears the wake phrase on the Windows DEFAULT input only.** The sentence after it uses the same
  device unless `voice.captureLabel` names another.
- **`src/main/services/voice-status.ts` is now only a re-export** of `voice.ts`. Removing the file needs
  William's approval (docs/07).
- **whisper-server's first start after a reboot compiles CUDA kernels**, so VOICE … can last far longer than
  the 1.3 s measured warm. Port 47831 must be free.
- **`ControlEvent` `click` and `zoom` now carry `x` and `y`.** Use them: the click point is deliberately not
  the last cursor drawn.
- **The MATRIX swallows plain keys while it is open**, so the board underneath cannot act unseen. Ctrl
  shortcuts still pass.
- **Smoke shots-only now opens and closes the MATRIX** between `05-whole-board.png` and the face shots. Its
  `07-` and `08-` names sit beside the face's `07-` to `09-`.
- **Pillow is not installed.** The pixel census used a stdlib PNG decoder in the session scratchpad, not in
  the repo.

- **U3 runs from `C:/dev`, so its `readOnLaunch` entries are prefixed `SkynetOS/`.** Fixed
  2026-09-11. `resolveReading` joins them to the cwd and does not expand `%SKYNET%`, so keep that
  prefix when editing the list. `persona` is `%SKYNET%/codex/personas/persona.md`, so the
  inspector's Verify resolves it.
- **Start with Windows is per machine.** The Run value (`HKCU\...\Run\SkynetOS`) and its login
  script (`%APPDATA%/SkynetOS/boot.vbs`, with this machine's node and repo paths) are never in the
  repo. Switch it on separately on each desktop: the LOOK panel's SYSTEM section, or
  `npm run autostart:on`. On 2026-09-11 it was tested on William-Desktop (on, read back, off) and
  left OFF. Each sign-in start logs one line to `%APPDATA%/SkynetOS/boot.log`.
- **Replace-on-launch needs one restart to begin.** A copy started before 2026-09-11's
  `instance.ts` holds no single-instance lock, so a new copy runs beside it instead of replacing
  it. After one restart, `npm run boot` (or a sign-in start) closes the open copy and takes over.
  `npm run dev` takes part too: starting a boot copy closes the dev copy.
- **JARVIS Prime's face finds its terminal BY TITLE.** The launch script sets
  `SkynetOS — <designator> — <name>` (made ASCII) and `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1`.
  Change either and the face loses its window. `test/avatar-window.test.ts` holds the fragment
  and the script together.
  - The tracker is ONE hidden `powershell.exe` (user32 P/Invokes), started with the first tracked
    terminal and stopped with the last. If faces stop following, look for it in Task Manager and
    for `[tracker]` lines in the log.
- **The rooms were restyled outside the command bus on 2026-09-11** (DECISIONS: "The rooms,
  restyled"). Ctrl+Z will not undo it. The originals are in
  `board/.snapshots/2026-09-11T12-00-06-237Z-agent-room-restyle/`.
- **The Face window now waits for claude.ai to finish loading** before the face attaches or its
  probe runs. If it still hangs, Ctrl+Shift+R in that window clears its cache (the login is
  kept), and F12 shows why.
- **Every path a process is started in must be EXPANDED.** Board values carry `%USERPROFILE%` and
  `%SKYNET%`. Hand one to `spawn` or `Start-Process` raw and it is a folder that does not exist:
  the launch dies before a window opens. That is how every terminal and admin terminal on a
  portable node broke on 2026-09-11. Use `expandPath` or the resolved target. `openTerminal` now
  refuses a missing working directory up front.
- **`%APPDATA%/SkynetOS/launch/` is the evidence locker.** Every launch leaves `<key>.ps1`, and a
  `<key>.pid` once the shell actually runs. A script with no pid never ran. Read the script: it is
  exactly what was executed.
- **`npm run smoke` edits the real `board/`.** It does a node drag, a notes edit and a hand-drawn
  wire, each undone, and writes a probe row to `skynet.db`. Beside a running SkynetOS, use
  `npm run smoke:shots`, which stops before the first write.
- **Parallel agents and board files.** On 2026-09-11 fork C rewrote every board file whole while
  fork A was adding nodes to `root.board.json`. Fork A's nodes survived, checked by id afterwards,
  but only because the timing was kind. When more than one agent edits a board, have each use
  targeted edits or the command bus, never a read-modify-write of the whole file.
- **DirtyPlush is a PUBLIC repo.** `research/.gitignore` keeps out the POST workbooks (state
  copyright, no redistribution licence) and every file over 20 MB. `node tools/fetch-research.mjs
  --restore <dir>` rebuilds them on another machine from `SOURCES.json`, checking each sha256.
- **New user-only channels need a restart:** `node:paste`, `jarvis:summon`, `prompt:build`,
  `phantom:approve`/`dismiss`, `explorer:open`/`drag`, `mosaic:boardTile`, and `prompt:send` with no
  node. Until main restarts, each fails as "no handler".
- **The prompt node's delivery has never run against claude.ai.** Its selectors are best knowledge;
  the failure path (window stays open, text on the clipboard, toast says where it stopped) is the
  guarantee. Fix selectors in `src/main/services/prompt-page.ts`.
- **Usage is per machine; limits are per account.** This machine's only recorded five-hour limit
  hit had no local usage in its window at all: the work ran elsewhere. Every meter figure is
  this machine's share. On the roadmap (docs/06 item 5).
- **`npm run dev` hot-reloads the renderer mid-edit.** A half-applied edit shows up as a Render Fault
  on William's screen and clears itself when the edit lands ("monitorFaces is not defined" was
  exactly that). Keep each renderer edit self-consistent.
- **Never find a window with `BrowserWindow.getAllWindows()[0]`.** It is the newest window, which
  is the Face's once that has been opened. Use `boardWindow()` from `services/main-window.ts`.
- **Two persona files disagree.** U1 uses `codex/personas/persona.md`, U3 the older
  `codex/persona.md`, which lacks the voice section. Root-level `persona.md` and `jarvis-voice.md`
  are untracked copies William added; they match `codex/personas/` apart from whitespace.
- **The Claude Code shell sets `npm_config_allow_scripts`**, and npm 12 refuses it in a
  project-scoped install (`EALLOWSCRIPTS`). Clear it for that one command:
  `Remove-Item Env:npm_config_allow_scripts; npm install ...`.
- **The repo is public.** `FACE-BOOT.md` and `codex/mailbox/` are world-readable.
- **Board edits made in the running (pre-restart) app store absolute image paths.** Three
  backdrops arrived as `C:/dev/SkynetOS/...` and turned `paths:check` red; each was rewritten with
  `npm run paths:portable`. The picker fix stops this once SkynetOS is restarted.
- **The system monitor cannot read CPU die, fan or drive temperatures non-elevated.** It says so
  under NOT READABLE. Running LibreHardwareMonitor as administrator fills them in automatically
  (WMI namespace `root/LibreHardwareMonitor`).
- **`git commit -- <paths>`** uses a temporary index, so the pre-commit hook's `git add` may not
  make it into that commit. A normal `git commit` and GitHub Desktop are fine.

### `sendInputEvent` does not produce pointer events

`BoardCanvas` listens for `pointerdown`. `win.webContents.sendInputEvent({ type: 'mouseDown' })`
produces the mouse half and **no pointer event at all**. The smoke harness dispatches real
`PointerEvent`s: `pointerdown` on the canvas, `pointermove`/`pointerup` on `window`.

### The smoke harness must not guess where things are

Ask the page. `document.elementFromPoint` arbitrates "clickable"; `window.__skynetCamera` and
`window.__skynetWire` say where things actually are; poll for a change rather than sleeping; and
always undo what you created, because this runs against the real `board/`. scaleFactor 2 means
main sees 1267x717 while the page is 2534x1434.

### Renderer `console.info` is filtered in the smoke log

Forwarded only when the level is not `info` **or** the message starts with
`[router|atlas|ui|mosaic]`. Use one of those prefixes for a probe.

### Bash heredocs eat backslashes

`\n` inside a heredoc becomes a literal newline in the file. Use the Write/Edit tools, a Python
heredoc with a quoted delimiter, or `String.fromCharCode(92)`.

### The older ones, still true

- **Never use `existsSync` to test for an executable.** Windows App Execution Aliases are
  zero-length reparse points and `stat` throws EACCES. Use `services/which.ts`.
- **A node texture is described in exactly one place** (`specFor` in `BoardCanvas.tsx`).
  `test/render-invariants.test.ts` guards it structurally.
- **A control inside `.breadcrumb`, `.hud` or `.help` needs `pointer-events: auto`.**
- **The Ajv validator is keyed on the schema file's mtime+size.**

---

## What is next

**0 (2026-10-16 evening). Two things only William can do.**
1. **The two mail consoles.** `C:/dev/jarvis-mail/README.md` §"Two consoles, once each": an Entra
   app registration with *Allow public client flows* ON, and a Google Cloud Desktop OAuth client
   with the Gmail API enabled. Paste both into `SkynetOS/private/mail/credentials.json`, then
   `npm run connect:ms`, `npm run connect:google`, `npm run whoami`. `whoami` answers the one open
   question: whether a consumer Outlook.com account accepts `messageRules` through Graph.
2. **Open SkynetOS and leave it open.** The scheduler only ticks while the app runs; `runs` in
   `scheduler-state.json` shows two ticks in two days, and `t_morning_maintenance` last recorded
   CANCELLED on 2026-10-15. Six tasks were just enabled and none can fire with the app closed.

   Then, on the editor: open the manuscript in Word and run `npm run once` in `C:/dev/jarvis-editor`
   for the first real pass over Dirty Plush. Known wart: the StoryOS manuscript nodes still point at
   `C:/Users/REPLACE_ME/...`, so the newly-enabled weekly wordcount will report over broken nodes
   until `ph_panic_rough_draft` / `ph_dirty_plush_novel` are ticked.

**0. Voice, two hands and THE MATRIX, live (2026-09-12).** Restart SkynetOS first: most of this is
main-process. Nothing opens a microphone or a camera until you press its switch.
1. Settings (`L`) → Audio should read Off, with the speech engine ON THIS MACHINE. Make the microphone you
   speak into the Windows default input.
2. Press VOICE. It reads VOICE … while the model loads, which takes longer on the first start after a
   reboot, then VOICE ON.
3. Say "Hey JARVIS", wait for LISTENING in the middle of the screen, then say "zoom in".
4. Say "what did I work on yesterday". It is shown with Esc to cancel, then sent to the Face.
5. Say "stop listening". If the wake phrase never fires, suspect the Windows default input first.
6. Turn MANUAL ON and raise both hands: the arrow goes between them. Move the hands apart and together to
   zoom about it, and close one hand to click where they put it.
7. With one hand, make quick close-and-open clicks. Report any miss with the monitor's pose line.
8. Press `G`. Drag the globe and let go while it moves; try WASD; turn the wheel onto a file; press Enter to
   open it. Then do the same with MANUAL ON.

**0 (earlier on 2026-09-12). The five controls, on camera.** Relaunch SkynetOS so the main process picks up the
gesture model route. Turn manual control on and watch the monitor: between actions it shows the pose and
its probability ("OPEN 94%"). Then, in order: open hand moves the cursor; close-and-open clicks; close,
hold and move drags; peace sign right-clicks once; two hands pointed at each other zoom. If the cursor
runs backwards, run CALIBRATE AND TRAIN → AIM → CHECK DIRECTION and save. Report the probabilities the
monitor shows for any pose that does not work — that number says whether it is the model or the timing.

**0′. (Superseded 2026-09-12 — kept for the record.) The gesture rig, on camera.** Nothing below has been seen working; every claim about it is a
claim about tests, not about hands.

   - **0a.** Relaunch SkynetOS first — a probe cleanup on 2026-09-11 killed every `electron.exe`
     on the machine, which closed the running app and its MCP server with it. Then turn manual control on, and check the resting posture — pointer and
     thumb toward the screen, not touching — no longer produces a stream of double clicks. The
     hysteresis band was widened (`apertureThresholds`, 0.30/0.62 of the learned range) and a 70 ms
     debounce plus an 0.85 excursion test were added; whether that is enough is a question only his
     hand can answer.
   - **0b.** One hand up, one resting on the desk: the raised one should keep the cursor and the
     resting one should not start a zoom.
   - **0c.** CLOSE THE BOOK: open flat palm, then shut it. Manual control should switch off.
   - **0d.** Run CALIBRATE AND TRAIN end to end. Watch the countdown, the HOLD gate and the
     thumbnails. Then add one alternative take (SLOPPY) to CURSOR and see whether the CHECK phase
     still passes.
   - **0e.** If gestures are already misbehaving from the last training pass, open the catalogue on
     the board first: if the amber banner is there, press REPAIR before re-training.
   - **Known unbuilt, and named in DECISIONS:** per-camera roles from `viewpointOf`, the
     POINT·CLICK·TWIST calibration phase, transition learning, and the whole of voice.

1. **Restart SkynetOS and check today's work on screen.** None of it has been seen yet. Items 1a–1c have never been run at all; do those first.
   - **1a. The prompt node against the real claude.ai page.** Type in QUICK CHAT under JARVIS and press Enter.
   - **1b. The Fable countdown.** It shows UNKNOWN until a restart time is typed into it.
   - **1c. A drive auditor on a spare drive.**
   - **1d. PROMPT → NODE** (`q_prompt_node`, below QUICK CHAT): type "a node for the TimeServed jar" and see whether the fresh Prime builds it through the MCP tools.
   - **1e. Summon JARVIS** from a right-click, with and without a directive.
   - **1f. The corner prompt** (bottom left, `/`): a real send to the Face.
   - **1g. Phantoms:** tick one and cross one on the root board, then undo both. On an app started
     before the phantom channels existed, the X only closes the plate on screen, and a toast asks for
     a restart.
   - **1h. The journal:** click `t1_nightly` and check the note in
     `SolidState Sync/01 Personal/-a- JOURNAL/SkynetOS/`. Launch OBSIDIUS once: the path has spaces
     and is on OneDrive, and its briefing should carry the Obsidian section.
   - **Known, seen in a screenshot:** at overview zoom the DIRTY PLUSH and PANIC drag badges overlap
     each other. It is the same fault the phantom plates had; give DragBadges the same de-overlap.
   - **The rest:**
     - wires selectable and restylable, with parallel lanes and black outlines;
     - the effects' colour and speed;
     - the monitor widget and its switch;
     - CALIBRATE in the usage meter;
     - the grouped node editor, now in earthy tones;
     - `?` for keys;
     - copy and paste across rooms;
     - the LOOK panel (`L`);
     - the RESEARCH explorer window;
     - the quotes above the corner prompt.
   - **Before any of that,** `npm run smoke:shots` puts six screenshots in `.smoke/` without touching the board.
2. **Prove standing orders end to end with the Face's first real brief** — restart SkynetOS, paste the Face's `standing:` message into the panel whole, confirm `codex/face-brief.md` appears with the protocol header, and open U3 fresh to see it in the briefing. Not yet run.
3. **A board selector** — save and load board variations, so alternatives can be tried side by side.
4. **Rooms within rooms.** `drive.room` already points at a board file; the descend stack already holds more than two levels.
5. **Agent node output boxes.** A summary of the agent's last output (no model needed: the last assistant turn is in `~/.claude/projects/<cwd>/<uuid>.jsonl`) and an in-character remark (`claude -p` on the Max subscription).
6. **A commercial UI pass** — tooltips, auto-closing submenus, more symbols, fewer words, transitions.
7. **William's logged overhauls, docs/06 "Known issues":**
   - rotation that actually rotates component art;
   - the TruthQuestRetro fonts, each at its exact pixel-clean sizes;
   - a private cross-machine usage ledger;
   - the editor's remaining simplification.
8. **The JARVIS face.**
   - **Done:** William's 12 frames are in `assets/avatar/jarvis`, pass every rule
     (`test/avatar-frames-real.test.ts`), and render crisp at 2x in a preview window, photographed
     by `npm run smoke:shots` (`.smoke/07-09`). PREVIEW FACE is in LOOK → SYSTEM.
   - **Still unseen live:** a face tethered to the real Face window or a Prime terminal, and the
     talking signals from claude.ai and from a transcript. Check both after the next restart.
9. **Remote from the iPhone, iPad, a Mac or another PC (M9): built, off, never tried on a real
   phone.** The phone runs the desktop renderer itself, in Safari, over a WebSocket to the PC
   (`docs/08-REMOTE.md`). Pairing William's iPhone:
   1. `npm run boot` (the remote code is main-process, so the running app does not have it).
   2. Install Tailscale on the PC (tailscale.com/download) and on the iPhone (App Store), signed
      into the same account.
   3. On the PC, press `L` for LOOK, then open SYSTEM → REMOTE and tick **Allow remote devices**.
      The status line shows the port (47821) and whether Tailscale is up.
   4. Press **PUBLISH TO MY TAILNET** and confirm the dialog. It runs
      `tailscale serve --bg http://127.0.0.1:47821`, which reaches William's own devices only and is
      never Funnel. If Tailscale says HTTPS is off for the tailnet, turn on MagicDNS and HTTPS
      certificates in the Tailscale admin console and press it again.
   5. Press **PAIR A DEVICE** and scan the QR code with the iPhone camera within 5 minutes. Safari
      opens `https://<pc>.<tailnet>.ts.net/#pair=…` and pairs itself.
   6. In Safari, Share → Add to Home Screen gives a full-screen app.
   7. Check that the iPhone appears in the REMOTE device list. REVOKE removes it.
      `userData/remote-audit.log` records every call it makes.
   - **From a phone:**
     - no deleting (undo still works);
     - no desktop dialogs: they answer CONFIRM ON THE DESKTOP;
     - no settings, autostart or opening files on the PC.
   - **Fallbacks:**
     - Cloudflare Tunnel with Access (add the hostname to `remoteAllowedHosts` in settings.json);
     - today, with no setup: Parsec, RustDesk or Chrome Remote Desktop.
   - **Unverified:**
     - Safari on a real iPhone;
     - touch on real glass;
     - that `tailscale serve` passes the tailnet Host through. The origin check depends on it; if the
       socket is refused, look there first.

Still outstanding from earlier:

- **Component sprites are still 12 drawn placeholders.** `component.*` keys have no atlas entries.
- **The `@theme` colour-key swap is unimplemented**, so no sprite may use `@mask-dark`,
  `@mask-light` or `@signal`.
- **A tilesheet-CELL palette** — pick an arbitrary cell from a vendor sheet, not just a baked key.

## 2026-12-04 evening: StreamTools clipper humour engine (JARVIS-PRIME)

Done and live on the hub: humour engine (laughter detector, transcript cues, chat mood, fusion with moment
types, learning) and refined trims (three suggested cuts, richer Trim editor). 445 of 445 tests. Details,
open items and landmines: `codex/projects/streamtools.md`, section "Clipper humour engine and refined
trims". Waiting on William: the blind laugh check at
`Z:/StreamTools/_test/humor/laughter/check/index.html`; when he says "laugh check done", read
`laugh-check-answers.json` from his Downloads folder against `check/key.json`, report precision for the
new detector and the old rule, and retrain or reweight. Nothing was committed (StreamTools is not a git
repo). Do not re-analyse the 2026-12-01 stream without his word: it replaces 4 pending clips.
