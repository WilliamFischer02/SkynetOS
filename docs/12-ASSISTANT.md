# 12 — JARVIS as a desktop assistant: VoiceStudio, and the road to "better than Cortana"

**Status: PROPOSED 2026-11-11 (JARVIS Prime, at William's ask). Not normative until William adopts it;
docs/07 and docs/11 govern until then.** Everything below is sized against what docs/11 measured on
2026-09-27 and what the code does today.

William's ask: "look into the ElevenLabs clone repo VoiceStudio and see if it could improve our
JARVIS Voice … continue to develop the voice assistant and increase its capabilities to control and
do tasks on my desktop, integrating it into Windows as a better Cortana or Siri … expanded capability
to control my desktop on command in more advanced ways."

---

## Part A — VoiceStudio

### What it is (read 2026-11-11: README, docs/engines, docs/speech-platform, docs/install/windows)

`debpalash/VoiceStudio`, AGPL-3.0, 108k stars, 7,634 commits, 9 open issues. An Electron desktop app
with a Python backend (uv-managed), Windows x64 stable, per-user NSIS installer or
`irm https://voicestudio.sh/install.ps1 | iex`. About 10 GB (Python env, FFmpeg, weights); 6 GB VRAM
floor for the default engine; CUDA automatic. Twenty-odd TTS engines behind one API: OmniVoice
(default, zero-shot clone from a 3–10 s clip), VoxCPM2 (clone + voice design), CosyVoice 3,
IndexTTS 2.5 (clone + **emotion**), MOSS-TTS, GPT-SoVITS (external), PocketTTS, Kokoro (Mac only)…
Eleven ASR engines: WhisperX, faster-whisper, whisper.cpp, Parakeet, Moonshine, SenseVoice,
Sherpa-ONNX streaming. **A local HTTP API on 127.0.0.1:3900**: OpenAI-compatible
`POST /v1/audio/transcriptions`, a **WebSocket streaming ASR** (`/v1/audio/transcriptions/stream`,
PCM 16 kHz with partial and final text), `POST /generate` for TTS with `ref_audio`, `GET /engines`,
an MCP endpoint, discovery at `/.well-known/voicestudio-speech`. Loopback needs no key.

What the pages do NOT say: any latency figure (`docs/benchmarks.md` has "no verified rows yet"),
whether TTS streams, the full `/generate` schema, the OmniVoice weight licence (a third-party
write-up says CC-BY-NC), whether the backend runs headless without the Electron window, and whether a
cloned voice can be exported.

### What JARVIS Voice has today (docs/11 § Speech, measured 2026-09-27)

| Piece | Today | Number |
|---|---|---|
| TTS | our own `tools/speech-server.py`, F5-TTS zero-shot, one engine, 400 lines we maintain | 1,142 ms for 6 words; 1,160 ms to first audio for a two-sentence reply; short lines 0 ms from the acknowledgement bank |
| ASR | whisper-server (large-v3-turbo q5) | 67–84 ms per sentence; no streaming partials |
| Voice | profile `jarvis`, 358 clips William recorded in the register; a fine-tune ran 2026-09-26, `apply` never done | — |
| Fallback | Windows SAPI (David) | — |

### Verdict

**Worth a two-hour spike, not a rewrite.** VoiceStudio does not change what JARVIS can *say*; it can
change how good the voice is and how early JARVIS *hears*. Three things it offers that we do not have:

1. **Better clones and emotion.** IndexTTS 2.5 and CosyVoice 3 are a generation past F5-TTS on
   timbre and prosody, and IndexTTS takes an emotion instruction, which is the only way a synthetic
   JARVIS will ever do "deadpan" on purpose. The same 358 clips are the reference.
2. **Streaming ASR with partials.** Our turn waits ~1.1 s of silence, then whisper, then intent. With
   partial text arriving while William is still talking, intent can be decided on the partial and
   the acknowledgement can start before the sentence ends. That is the single biggest latency lever
   left in docs/11 § Where the time goes, and we cannot get it from whisper-server.
3. **One maintained host instead of two sidecars of ours.** speech-server.py and the whisper build
   are code we own and nobody else tests.

What it costs: 10 GB; an Electron app that must be running (or its backend started by us, if it runs
headless); AGPL (irrelevant for private use, and SkynetOS only talks HTTP to it); non-commercial
weights on some engines (irrelevant for a private assistant); unknown latency.

**The gate.** Adopt only if, measured the way docs/11 measured F5 (warm server, profile `jarvis`,
three runs): time-to-first-audio for a 6-word line **≤ 1,000 ms** with a voice William prefers in a
blind A/B against F5, OR streaming-ASR partials arrive **≥ 400 ms before** whisper's final transcript
on the same sentence. Either one earns a backend; both earn making it the default.

### The spike (one session, William's clicks marked)

1. **Install** (William: the installer, 10 GB; or the PowerShell one-liner). Open it once so it
   bootstraps Python and weights; pick IndexTTS 2.5 and OmniVoice in its engine list.
2. **Probe the API** from a script in `prime/scratch/`: `GET /.well-known/voicestudio-speech`,
   `GET /engines`, then `POST /generate` with the best `jarvis` clip as `ref_audio` (the one
   `speech-server.py` scores highest: 6–10 s, steady, ends on a sentence) and the 6-word line docs/11
   timed. Record TTFA. Same with the two-sentence line. Three runs each, each engine.
3. **Probe streaming ASR**: feed the `voice:probe` WAVs over the WebSocket as PCM; log the time of
   the first partial and the final against whisper-server's figure.
4. **Listen**: William hears F5 vs OmniVoice vs IndexTTS on three lines, blind. His pick wins.
5. **If it passes**: a `voicestudio` value for `speech.backend` in `src/main/services/speech.ts`,
   speaking the same contract the `server` backend does (`/health` → `/.well-known`, `/synthesize`
   → `/generate`); a `voicestudio` ASR source in `services/voice.ts` behind the same transcript
   event; the ack bank rebuilds per engine as it does per checkpoint. F5 and SAPI stay as fallbacks.
   docs/07 rows that must stay true: audio never leaves the machine (3900 is loopback; the app's
   own telemetry is William's setting to turn off), nothing is uploaded, no recording is written
   anywhere new.

---

### What the spike measured (2026-11-11, evening; VoiceStudio 0.5.7 on Z:, OmniVoice licence accepted)

Probe: `npm run voicestudio:probe` (`prime/tools/voicestudio-probe.ts`), profile `jarvis-spike`
(id 4762841b, one reference clip, F5's best), warm server, three runs each, the two lines docs/11 timed.

| Engine | Line | `/ws/tts` first audio, median | server `ttfa_ms` | `gen_time_s` / audio s (RTF) | F5 today | Gate ≤ 1,000 ms |
|---|---|---|---|---|---|---|
| OmniVoice (`omnivoice-subprocess`) | six words | 1,182 ms | 1,182 | 1.19 / 2.12 (0.55) | 1,142 ms | **fail**, by 182 ms |
| OmniVoice | two sentences | 1,213 ms | 1,191 | 2.38 / 5.80 (0.41) | 1,160 ms | **fail**, by 213 ms |
| IndexTTS 2.5 | both | — | — | — | — | not measured: installed 18:52, **licence not yet accepted** (403 `model_licence_required`; William's click in Model Catalogue) |

Facts behind the numbers:

- `/ws/tts` is not a token stream: `backend/api/routers/tts_stream.py` splits the text into sentences
  and renders each whole, so first audio = the first sentence's full synthesis. Streaming buys
  nothing on a one-sentence line; on a two-sentence line it is the same trick `splitFirstSentence`
  already does for F5.
- The first `/generate` of the session took 48.96 s (`omnivoice.log` render trace: synthesis 2.7 s,
  the rest the engine loading). That is the "over a minute" William saw in the app; warm runs are
  1.2–3.5 s there too (the app's path adds effects and a watermark pass).
- `/generate` refused `effect_preset=none` (valid: broadcast, cinematic, podcast, raw, warm,
  bright). Ours now sends `raw` (`services/speech.ts`, the probe). The very first probe run of the
  evening died with ECONNRESET because the engine load stalled the backend's event loop
  (`loop_stall` warnings in its log), not because of anything ours sent.
- William, in the app: the OmniVoice clone "applies an American accent" to the British reference.
  OmniVoice is a zero-shot cloner from one clip; accent drift is the known weakness. IndexTTS 2.5 is
  the engine to judge on accent, once licensed. The `jarvis-spike` sample itself "sounded great" —
  that was the reference clip playing, not synthesis.
- Install errors he saw: IndexTTS kept installing in the background after the UI reported an error
  and finished at 18:52:45 ("installed successfully", `OMNIVOICE_INDEXTTS_DIR` saved). CosyVoice 3
  failed at the import probe (120 s timeout on a cold venv under a saturated disk); a retry when the
  disk is quiet may pass. The 10 GB CosyVoice weights are already in the cache.
- Storage: the app's Settings > Storage wrote `OMNIVOICE_CACHE_DIR='Z:\\VoiceStudio'` to
  `%USERPROFILE%\.config\omnivoice\env` at 18:33 but the backend had not restarted, so the cache
  (26.3 GB) is still on C: (9.8 GB free; VoiceStudio refuses downloads under 10 GB). The data-dir
  move failed with the generic message because engine installs were writing the data folder at
  that moment. Recipe in `private/voicestudio/relocate-models.ps1` (William runs it with
  VoiceStudio closed).

**Verdict on the numbers so far:** OmniVoice is F5's equal on latency and fails the gate by under a
quarter second; it does not earn the default. The backend stays built and switchable
(`speech.backend: "voicestudio"`, `speech.voicestudio.voice: "4762841b"`) for the blind listen,
which is the other half of the gate. IndexTTS 2.5 decides it: licence, probe with
`npm run voicestudio:probe -- --engine indextts2`, listen. Streaming ASR (gate clause two) is being
built as an optional `voice.asr.backend` against VoiceStudio's `/v1/audio/transcriptions/stream`
(sherpa-onnx-asr reports available) — see docs/11 once it lands.

## Part B — the assistant: from "a planner that has never run" to a desktop agent

### Where we actually are

docs/11 is further along than it looks and less far than it reads. Built: wake word, whisper,
rule grammar (`open X on two`, `move`, `press`, `scroll`, `click`, `type`), a one-shot planner
(headless `claude -p`, no tools, no screenshot, UI Automation names instead; `normalisePlan`
allow-list; read-back then run), TRAIN ACTION recordings with three-tier replay, action memory,
board-by-voice, dictation into a named window, conversation, the hologram, the turn engine, the
ack bank. **Never run against the desktop: the planner (M13.3).** Docs/11 § Still open says the
first plan runs with William watching, and that has not happened.

So step zero is not new code. It is one evening of William and the planner, with
`"notepad": "C:\\Windows\\notepad.exe"` in `desktop.apps`, saying "open notepad and type hello from
jarvis". Everything below assumes that evening happened and the planner log has ten real entries.

### What "modern AI assistant" means, concretely

Cortana and Siri were intent routers: a fixed list of skills, one shot each. What William is asking
for is the thing that replaced them in 2025–26: an agent that **looks** at the screen, **acts** in
small steps, **checks** the result, and **keeps going** until the task is done or it needs him.
Four capabilities, each missing today:

| Capability | Today | Needed |
|---|---|---|
| Perception | window titles + UIA names in the prompt, no screenshot | the model sees the screen (screenshot + UIA tree) when a task needs it |
| Loop | one plan, read back, run, done | act → observe → act, until done, with a step cap and a halt |
| Memory | last 10 plans, action memory by sentence | what William asked for last week, what "my stream scene" means, what failed and why |
| Reach | Start Menu launch, click-by-name, keys, scroll | files, clipboard, browser pages, the board, mail/calendar through the connectors JARVIS already has |

### The architecture that fits this repo

**Keep headless Claude Code as the brain; give it a desktop as tools.** Today's planner runs
`claude -p` with `--tools ""`. The change is to run it with ONE MCP server, ours, and nothing else:

```
claude -p --strict-mcp-config --mcp-config userData/jarvis-desktop-mcp.json
         --allowedTools "mcp__jarvis-desktop__*" --disallowedTools "Bash,Edit,Write,…"
         --permission-mode dontAsk --safe-mode --system-prompt <the operator prompt>
```

`jarvis-desktop` is a small MCP server we write in `src/main/services/desktop-mcp.ts`, started by
main per task on a loopback port, exposing exactly these tools and no others:

| Tool | What it does | docs/07 rule it inherits |
|---|---|---|
| `observe` | window list + UIA tree of the front window (names, types, rects); **screenshot only if `desktop.vision` is on**, scaled to 1280 wide, sign-in windows blanked | the sign-in title regex; nothing written to disk |
| `launch {app}` | Start Menu catalogue only | no shell, no path |
| `focus {window}`, `place {window, monitor, layout}` | as today | — |
| `click {control}` / `click_at {x,y}` | UIA by name; coordinates only when vision is on and the model saw a screenshot | never a control that answers a dialog or closes |
| `keys {text|combo}` | as today | the refused-chord list; never a shell or sign-in window |
| `scroll`, `wait` | as today | — |
| `read_clipboard` / `write_clipboard` | text only, 64 KB | new row |
| `open_file {path}` | under trusted roots only, with the default app | new row: the globe's `trustedRoots()` |
| `board {op}` | the board-by-voice ops, read + rename + note | as today |
| `ask {question}` | ends the loop, JARVIS speaks the question, WAITING | as today |
| `done {summary}` | ends the loop | — |

Why this shape and not an SDK agent loop in TypeScript: it runs on William's Max plan through the CLI
he already pays for (the planner does today), it reuses `headlessClaudeArgs`, and every tool is a
function we wrote with the docs/07 rule inside it, so the allow-list is enforced by the server, not
by prompt. The model never gets Bash, never gets a file tool, never gets the Windows key.

**The loop lives in main** (`services/agent.ts`): start the MCP server for this task, run `claude -p`
with the sentence, stream its progress lines to the hologram's state line (and speak "One moment."
from the bank at 2 s, "Still working." at 10 s), enforce **at most 25 tool calls and 120 s**, halt on
Esc / "stop" / the switch exactly as `runPlan` does (the MCP server refuses every call after the halt
flag). Every tool call and its result (no screenshot bytes) goes to `planner.log.jsonl` as today.

**Vision is a separate switch** (`desktop.vision`, user-only, off by default, a light on the
hologram while any screenshot is in flight), because a screenshot is the one thing in this design
that can carry a password field or a private message into a model prompt. The sign-in regex blanks
the obvious cases; the switch is for the rest.

### Phases, sized

| # | Phase | What William gets | Size | docs/07 change |
|---|---|---|---|---|
| 0 | **Run the planner** (M13.3 as built) | "open notepad and type hello" works; ten real plans logged | one evening, his | none |
| 1 | **The tool loop, no vision** | multi-step tasks on UIA names: "open my latest project in After Effects", "put the stream chat on three and the game on one"; progress spoken; `ask` when stuck | 2–3 sessions | the `uiaClick` rows become per-tool rows on the MCP server; a new "model with tools" row stating the allow-list |
| 2 | **Vision** | tasks the names cannot express: "click the red button in the Discord call", "what does this error say" | 1–2 sessions | the `desktop.vision` row; screenshot never written, never uploaded beyond the one prompt |
| 3 | **Reach** | clipboard, open-file under trusted roots, "read me my last email from X" and "what is on my calendar" through the Gmail/Calendar connectors the Face already has (read-only first) | 2 sessions | new rows per tool |
| 4 | **Memory** | `userData/assistant-memory.md` the model reads at the top of every task and may append to through a `remember` tool (the memory_20250818 shape, local file): what "my stream scene" is, what failed last time | 1 session | a row: memory is a local file, never the repo, William can open and edit it |
| 5 | **Windows integration** | a global hotkey (Win+J) and the wake word both open the same box; tray icon; "Hey JARVIS" over any app; toast replies when the hologram is closed; **start with Windows** is his switch (docs/07 already) | 1 session | none new |
| 6 | **Proactive** | docs/11 already allows unprompted speech only on failure, threshold, contradiction. Add: a task JARVIS was asked to watch ("tell me when the render finishes") polls `observe` every N s and speaks once | 1 session | a row: watches are user-started, time-boxed, and listed |
| 7 | **VoiceStudio** (Part A) runs in parallel with 1–2 if the spike passes | better voice, earlier hearing | 1–2 sessions | none |

Cortana-style things deliberately **not** in the plan: taking over Windows Search, answering the
Windows "assistant" hotkey (the API Cortana used is gone), any always-on screenshot, any action with
the Windows key, closing programs, deletion, sign-in windows. Those stay refused by rule; the model
gets to ask for them and JARVIS says "That is refused."

### Cost and latency, honestly

- **Money:** phases 0–6 run through `claude -p` on the Max plan: no API bill. A tool loop of 8 calls
  on Haiku 4.5 is ~8 × 2.5 s of CLI round trips (~1.6 s of each is the CLI starting; see docs/11).
  **That is the latency problem of this design**: a 10-step task takes ~25 s with progress spoken.
  Two fixes, in order: (a) `claude -p` keeps the session (`--resume`) so later calls skip the cold
  start; (b) if William wants it faster than the CLI allows, the same MCP server works unchanged
  with the Anthropic SDK's tool runner on `claude-haiku-5-5` ($0.10 / $0.50 per MTok, roughly a cent
  per task), which is a billed API key and his decision, not a default.
- **Model:** keep `desktop.plannerModel` as the switch. Haiku for the loop by default (fast, cheap on
  the plan), Sonnet when vision is on (screens need the better eye).

### What I would do first, if told to go

Phase 1, in this order: (1) `desktop-mcp.ts` with `observe`, `launch`, `focus`, `click`, `keys`,
`wait`, `ask`, `done`, each wrapping the exact helper call `runPlan` makes today and the exact
refusal; (2) `services/agent.ts`, the loop and the caps; (3) `test/desktop-mcp.test.ts` holding the
allow-list and the refusals the way `test/planner.test.ts` holds today's; (4) the docs/07 rows; (5)
William says "open notepad and type hello from jarvis" and we watch it think.

---

## Part C — what 2026-11-11 measured, and the features William asked for that evening

### Three facts from the logs

1. **The 21-second reply.** `userData/turn-timing.jsonl` turn 3 (voice, 21:09:46): whisper 99 ms, intent
   6 ms, **synth 21,146 ms**. The F5 server was loading the fine-tuned checkpoint
   (`model_1500_pruned.pt`) on its first use of the day: `GET /profile/jarvis` said `finetuneLoaded:
   false` before the turn and `true` after. "Jumbled and unnatural" is that checkpoint: 1,500 steps
   over 398 lines is a small fine-tune, and F5 at nfe 32 garbles on it. Two fixes, either sufficient:
   VoiceStudio (Part A) replaces the engine; or `speech-server.py` warms the fine-tune at `/warm`
   instead of on the first line and `finetune` is removed from `profile.json` so the base model speaks.
2. **The cut-off start.** Turns 4 and 5 heard "so" and answered "I am ready, sir." twice. Whisper
   got a fragment: the capture opened after William had started talking. That is the pre-roll buffer
   he asked for, below.
3. **"Open my stream manager in firefox" went to the board.** `resolveIntent` matched a board node
   before the desktop rule saw the sentence, and the rule grammar knows twelve sites by name, none of
   them a bookmark. The bookmark exists: Firefox toolbar, folder "vids & streams", **STREAM MANAGER**,
   `https://dashboard.twitch.tv/u/bingusthewizard/stream-manager` (270 bookmarks in
   `places.sqlite`, readable from a copy while Firefox runs; the WORK folder holds EMAIL HUB, CALENDAR
   and My DOR). The planner would not have helped: `normalisePlan` drops `url` steps.

### The features, each with the approach the research points at

| Feature (William's words) | Approach | Source worth copying | Where it lands |
|---|---|---|---|
| **Bookmarks by voice** ("open my stream manager in firefox") | A bookmark catalogue beside the Start Menu catalogue: read `places.sqlite` (copied, read-only) at boot and every 10 min; `open <bookmark title> [in <browser>]` becomes a `url` step; the planner may emit `url` for a catalogued bookmark only | none needed | `packages/shared/desktop.ts` (SITES becomes a merged catalogue), `services/bookmarks.ts`; docs/07 row: the browser opens only a catalogued bookmark or a named site, never a dictated URL |
| **Ask when unsure, then remember** | Every intent resolver returns a confidence; below it JARVIS asks ("Which one: the Stream Manager bookmark, or the StreamerBot node?"), the answer is applied, and the pair (sentence, intent) is written to `userData/phrasebook.jsonl` | Home Assistant's hassil fuzzy matcher (n-gram over the known sentences); hass-closest-intent ("normalise, then match, then ask") | `packages/shared/phrasebook.ts` plus the `ask` path the planner already has |
| **Alternative phrasing** | Three tiers in order: exact and template match (today's grammar); the phrasebook (learned pairs, string similarity, no model); an embedding match (`Xenova/all-MiniLM-L6-v2` ONNX through `@huggingface/transformers`, cosine against canonical phrasings, local, about 20 ms) with the model as the last resort. Every clarification adds a pair; every successful plan adds its sentence under its intent | ovos-padatious (append an example, retrain in milliseconds); MayaFdn/voice-gate-m1 (int8 MiniLM for voice intents) | `phrasebook.ts`; one new dependency to decide (`@huggingface/transformers`) or an ONNX runtime already in the voice stack |
| **"JARVIS, I want to teach you X"** (watch, offer to demonstrate, remember) | TRAIN ACTION already records cursor, clicks with UIA targets, wheel and keys, and replays in three tiers. Add the voice bracket: "teach you to <name>" starts a recording with that name; "I'm done" or "that's it" stops it; JARVIS summarises the steps aloud and asks "Shall I do it back?"; a yes replays it under the halt rules; the name and William's words become phrasebook entries pointing at the action. Later: the planner summarises a recording into a numbered procedure with branches (UFO's record_processor idea) | OpenAdapt (UIA-first compile, replay with no model calls, `--induce` to merge several recordings); Microsoft UFO (recording, then an LLM plan, then memory) | `services/desktop.ts` recording API plus voice intents; docs/07: a recording still pauses on sign-in windows, is never uploaded, and a replay is a plan |
| **Move, resize, dock itself** | `hologram:split` already parks JARVIS beside one terminal. Generalise to "place yourself beside <window>" (any window from the tracker), "make yourself small / full screen on <n>" (turn 2 on 2026-09-27 already did this through `focus` and `place`), and an automatic dock: when a plan targets a window, the hologram slides to that window's free edge for the duration | none needed | `hologram-window.ts` and `window-split.ts`; no new docs/07 row, it is its own window |
| **Pre-roll buffer** (scrub back when the capture started late) | A 3 s ring buffer of 16 kHz PCM kept by the capture window whenever voice is ON, in memory only; on wake, or on a late VAD start, the buffer is prepended to the sentence (`audio_seconds_to_buffer` in Home Assistant; `keep_ms` in whisper.cpp stream; 500 ms is Amazon's spec). Cut-off detection: if whisper's first word timestamp is near 0 ms, or the first token is a fragment under a confidence floor, re-transcribe with the pre-roll prepended | Home Assistant assist_pipeline (`stt_audio_buffer` deque, `queued_audio` from the wake detector) | `src/renderer/voice.ts`, `packages/shared/voice-capture.ts`; docs/07: the buffer lives in memory only and is dropped when voice is OFF |
| **Snappier turns** | In order of payoff: (1) streaming ASR partials (VoiceStudio's `/v1/audio/transcriptions/stream`, or sherpa-onnx Zipformer with `rule2.min-trailing-silence` at 0.6 s) replacing the 1.1 s silence wait; (2) speculative intent: resolve the intent on the last stable partial, say the banked acknowledgement, cancel if the final transcript differs (LiveKit's `preemptive_generation`); (3) a turn detector instead of fixed silence (pipecat smart-turn v3, 8 MB, 10 to 100 ms, lets VAD stop at 0.25 s); (4) one warm `claude -p --input-format stream-json` process per role so the CLI start is paid once (BUILT 2026-11-11: planner 3.8 s → 1.1 s, conversation 3.6 s → 0.7 s, `/clear` after every turn; docs/11 § Where the time goes); (5) VoiceStudio's `/ws/tts` PCM stream played as it arrives (it reports `ttfa_ms`; the route targets under 100 ms warm) once the sidecar can play a stream | Moonshine v2 (50 to 258 ms time to first token with a streaming encoder); SimulStreaming; smart-turn; LiveKit turn detector (50 to 160 ms text, 0.3 s minimum delay) | `voice.ts`, `turn.ts`, `planner.ts`, `speech.ts` |
| **The orb** (speech-driven, abstract) | Keep the sphere; give it the state machine and the smoothing the good ones share: per-state intensity and speed (idle 0.3; listening 0.5 to 0.8 oscillating; thinking a fast low pulse; speaking follows volume at once), per-band lerp with separate attack and release (bass to radius, mids to turbulence, highs to flicker), two inputs (microphone to an inward rim, JARVIS's audio to an outward twist), a vertex-shader noise displacement scaled by amplitude with a Fresnel rim. The 8 bands at 30 Hz already feed this; the analyser must sit after the scheduler so the picture matches the audio actually playing | exprmntl/orb-ui (the `{state, inputVolume, outputVolume}` contract, rise and fall ms); 7g3n/phase-viz (the band-to-parameter and smoothing recipe); naveed-gung/nova (the GLSL noise sphere); jincocodev/openclaw-jarvis-ui (HUD rings for the JARVIS look); LiveKit's visualizer page for the per-state numbers | `src/renderer/hologram/` |
| **Smarter, faster desktop control** | Stay UIA-first; the Windows papers converge there (UFO2: UIA alone 23 to 25% task success, hybrid 27 to 30%, and OmniParser costs about 1 s a frame). Add vision only as the Phase 2 fallback; add API actions where they exist (a browser via a `url` step, the board via `board`), which UFO2 found halves the steps. Windows-MCP is the nearest open design to ours (UIA snapshot with element ids, 0.2 to 0.5 s between actions) | Windows-MCP; the UFO2 paper; OmniParser v2 | Phases 1 and 2 of Part B |

### The order to build, if told to go on

1. **Part A to the finish**: licence accepted, probe passes or fails on numbers, `speech.backend`
   set to `voicestudio` on his word, a blind listen. One session, mostly waiting on downloads.
2. **Bookmarks by voice, ask-then-remember, and the phrasebook's first two tiers** — BUILT 2026-11-11, unseen on screen (docs/11 § Desktop control) (no model, no new
   dependency): the sentence that failed tonight works, and the next misheard one teaches JARVIS. One
   to two sessions. The embedding tier is a decision about a dependency, taken separately.
3. **Pre-roll buffer and the cut-off check** — BUILT 2026-11-11 (`voice.preRollMs`, default 3000; the check logs only): one session, measurable on the "so" fragments.
4. **Teach-by-voice bracket over TRAIN ACTION** — BUILT 2026-11-12, not yet run against a real recording (docs/11 § Teach by voice): "teach you to <name>" … "that's it" … read-back … "Shall I do it back?"; the name becomes a phrasebook pair.
5. **Streaming ASR partials and the speculative acknowledgement** — partials BUILT 2026-11-11 as opt-in `voice.asr: voicestudio` (measured no faster than whisper at the end; the 600 ms end-silence is the win); speculative ack NOT built: the big latency win, two sessions,
   after Part A has shown VoiceStudio's stream works here (else sherpa-onnx).
6. **The orb** — BUILT 2026-11-11, unseen on screen: one session, once the voice is worth looking at.
7. **Part B Phase 1**, the tool loop, after the above has made single commands reliable.
