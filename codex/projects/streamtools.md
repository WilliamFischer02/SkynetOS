---
updated: 2026-12-01
status: active — first build 2026-12-01, running on William's desktop, first real Stream-mode switch done; nothing has met Twitch, Google or Resolve yet
owner-node: U3 (JARVIS-PRIME) until a STREAM room exists
---

# StreamTools (the creator hub)

**Identity.** One local program for William's streaming, react videos and let's plays. Repo
`C:/dev/StreamTools` (git initialised, NOTHING committed, no remote). `StreamTools.exe` (a C# tray
launcher built with the Windows-supplied csc) starts the hub `node hub/server.js` on
127.0.0.1:8790 and opens the app in an Edge app-mode window. Zero dependencies: Node 24 built-ins,
ffmpeg, PowerShell, csc. Contract and machine facts: `C:/dev/StreamTools/SPEC.md`. Data in
`%APPDATA%/StreamTools` (config, secrets, state, logs); media under `Z:/StreamTools`.

**Modes:** idle, stream, react, letsplay. A switch is a visible checklist: services, apps, windows,
OBS, games. Stream mode = relay (8791) + ChessOverlay (8765) started or adopted, OBS maximised on the
middle monitor, Stream Manager top half and Spotify bottom half of the vertical monitor, Streamer.bot
minimised, games to main.

**Modules** (`hub/modules/<name>`, each with `panel.js`, tests in `test/`, a page in `docs/`):
modes (windows via `tools/win/stwin.exe`), footage (organise into
`Z:/RAW FOOTAGE/StreamTools/<Mode>/<Year>/…`, sidecars, drive guard), vod (Twitch archive via yt-dlp →
YouTube resumable upload, approval gate), clipper (chat + mic moments while live, clips and 9:16 Shorts
cut after the stream, review queue), react (side-by-side capture split, ffmpeg analysis, cut list,
FCPXML + Lua script for Resolve, meme machine, style profiles), calibrate (audio wizard with Undo,
camera check with one own filter).

## State (2026-12-01, 16:45 MST)

- `npm test`: 179 pass. All six modules load in the live hub; no warnings in `logs/hub.log`.
- PROVEN LIVE: obs-websocket auth against his OBS 33; Streamer.bot WebSocket handshake (chat feed
  connected, `CMD_clip` found); the Stream-mode switch on his three monitors; relay and chess started by
  the hub and surviving a hub restart; calibrate's input discovery (mic `AT2020 [MICROPHONE]`, music
  `SPOTIFY AUDIO`, game `GAME AUDIO`, camera `a6300 [WEBCAM]`).
- NOT YET RUN AGAINST THE REAL THING: a calibration run (meters), any recording through footage, the
  clipper on a live stream, yt-dlp against Twitch, Google sign-in and any upload, the OBS React setup
  route, the Resolve script inside Resolve, the Fusion templates.
- Autostart: `Startup/StreamTools.lnk` (`--minimized`, tray only). Desktop shortcut created.
- yt-dlp installed by William through winget (on PATH).

## Decisions William made (2026-12-01)

VOD source = Twitch archive after the stream; uploads wait for approval now, automatic later; he flips
private → public himself (Google locks API uploads private until the project is audited). Clips are cut
after the stream into a review queue. React capture = one 3840x1080 recording, content left, a6300
right, content audio ALWAYS its own track. Reference creators for cadence: ItalianBach, Payton King
(`docs/style-references.md`; he downloads, `tools/style-learn.js` measures local files only).

## Next

1. His clicks: enable YouTube Data API v3 on the JARVIS-mail Cloud project, then VOD panel → Use my
   existing Google client → Sign in. Run Calibrate once. After a stream: approve the VOD and clips.
2. Known defects: Spotify will not go under 800 px wide, so it overhangs the 720 px monitor by 80 px;
   the monitor drawing in Modes & Layout overlaps its labels; ChessOverlay opens its own control window
   on the middle monitor at start (not placed by any mode yet).
3. Planned: music removal (stem separation) after the auto-cut (`docs/react.md`); Twitch clips while
   live (`ST_CreateClip` action or Helix sign-in); a first commit when he asks.

## Landmines

- CORRECTED 2026-12-01 17:00: the "agent sessions cannot reach Twitch" belief was wrong. Surfshark VPN had
  been connected (WireGuard, Salt Lake City) for seven days and was the cause: refused sockets to Twitch
  and npm, Google not loading, the game server unreachable, Twitch chat stuck on connecting. It was
  disconnected at 16:53:56 and every test passed from then on. Before blaming a sandbox for a refused
  connection, check `Get-Service Surfshark*`, the Surfshark log, and `curl https://ipinfo.io/org`.
  Starting StreamTools from the shortcut is still the normal way; it is no longer a network matter.
- A headless-browser test that clicks by text can hit the MODE buttons (it opened OBS once). Drive tabs
  by role, on a test port with `--only=` modules that cannot launch anything.
- Agents stopped by a user interrupt cannot be resumed; relaunch with the files on disk named.
- Do not edit `C:/dev/Stream/stream-tools`, `C:/StreamTools/ChessOverlay`, OBS's files or Streamer.bot's
  files from here: StreamTools supervises them in place.

## Clipper humour engine and refined trims (2026-12-04, live on the hub since 18:40 MST)

- New, all pure JS and local: `hub/modules/clipper/humor/` (laughter.js + dsp.js laughter detector,
  transcribe.js whisper.cpp runner, words.js + lexicon.js word cues, chatmood.js + emotes.js, engine.js
  fusion/types/learning, run.js the step as one function), `autotrim.js` (Tight / Standard / With context),
  richer `trim.js` + `ui/trim-editor.js` (waveform, snapping, frame nudge, loop the cut, clickable words).
  Wired in analyse.js, pipeline.js, index.js, panel.js. Settings under `clipper`: `humor` (true),
  `transcribe` (true), `autoTrim` ('recommended' | 'off'). `npm test`: 445 of 445.
- Proof: `Z:/StreamTools/_test/humor/integration/compare-2026-12-01.txt` (8 picks before and after, offline
  on copies). The real Trim editor was opened read-only against the live hub and showed suggestions,
  waveform, 79 word buttons and a playing preview.
- OPEN, William: the blind laugh check `Z:/StreamTools/_test/humor/laughter/check/index.html` (46 clips,
  answers download as `laugh-check-answers.json`; key in `check/key.json`). The new detector and the old
  burst rule disagree on his clips (old heard laughs in 6 of 8, new in 1); both feed the engine, the old
  one at half strength, until his answers say which to trust. Use the answers as real training labels.
- OPEN, William's call: re-analysing 2026-12-01 would supersede 4 pending clips and add 5; an own mic
  track on stream nights (removes lyric and game-voice false alarms; changes his streaming OBS profile);
  YAMNet as a second laugh witness (download + onnxruntime); an LLM judge (off, not built).
- Not proven: whisper inside a real hub analysis (the cache-hit path only), cancel during a real whisper
  run, chat mood on real chat (no chat log exists for any stream yet), learning (needs 5 decisions).
- Landmines: the Clips tab is hidden while the app is in React mode; to check the panel without switching
  modes, mount `/modules/clipper/panel.js` on a blank hub page in a throwaway headless Chrome and refuse
  non-GET requests (the editor needs `POST .../trim/preview`, which only writes a cached preview).
  Backups: `%APPDATA%/StreamTools/backups/*.2026-12-04-before-humor-wiring`, `state-2026-12-04-pre-humor`.
