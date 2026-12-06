# 11 — JARVIS Voice: the hologram, speech, voice profiles, and desktop control

William, 2026-09-24: "a launch-on-boot fully voice controlled mini program … 'Jarvis, open after
effects on one and firefox on two' … open my most recent project in after effects and open my
hotmail in firefox … I'd want to see it move the mouse … a small square window that opened on
windows startup and that minimized on close … a blue hologram version of what siri's visual looks
like, a sort of audio reactive sphere … talk back … a 'train' button … 'record' their actions on the
desktop … agentic … connect a claude api." And then: "I will do an impression myself, reading the
lines, and it will be a dataset I want the program to be able to 'train' on … since the dataset is
my voice, I can consent to its use."

This document is normative for how it is built. Rules are in docs/07 § JARVIS Voice. What exists
today is marked; what does not is marked too, and nothing below pretends otherwise.

---

## The shape of it

```
  "Jarvis, open after effects on one and firefox on two"
        │
        ▼
  WAKE SIDECAR (System.Speech, closed grammar)          existing, docs/07 § Voice
        │  WAKE 0.87 jarvis
        ▼
  CAPTURE WINDOW (one sentence, microphone only)        existing
        │  wav → whisper-server on 127.0.0.1
        ▼
  voice:heard {text}  ──────────────►  the BOARD window: resolveIntent → actOnIntent
        │                                     │
        │                          desktop intent? ──► desktop:run (main) ──► DESKTOP HELPER
        │                                     │            step by step,           (user32, SendInput)
        │                                     │            desktop:state pushed     launches, places,
        │                                     ▼                                     moves the mouse
        │                          one line of reply ──► speech:say (main) ──► SPEECH SIDECAR
        │                                                                          (System.Speech, or
        ▼                                                                           the profile server)
  HOLOGRAM WINDOW  ◄── voice:state · voice:wake · voice:heard · speech:state · desktop:state
  a square, always up when enabled, close = minimise, opens with SkynetOS (which opens with Windows)
```

**Three streams, one view.** The hologram window owns nothing that hears, speaks or moves. It is
a view over the voice pipeline (which already exists and whose microphone rules do not change), the
speech service, and the desktop helper. That is why it can be on screen all day without opening a
microphone: the sphere reacts to what the wake sidecar, the capture window, the synthesiser and the
helper report, not to a live mic.

**The board window still decides.** A sentence, spoken or typed into the hologram, goes to the board
window as `voice:heard`, where `resolveIntent` already lives. Desktop commands are one more kind of
intent there. Nothing is re-implemented in the small window. (With no board window open, main
decides with the same grammar: § The window → Voice only.)

**Launch on boot** is SkynetOS's own start-with-Windows switch (docs/06 M10, `npm run autostart:on`)
plus `hologram.enabled`. There is no second program to register.

---

## The window

- `hologram.size` DIPs (a 480 square by default, resizable 320–1600 a side since 2026-09-27),
  frameless, on the taskbar, `alwaysOnTop` by setting. Bottom-right of the primary display's work
  area by default; it remembers a drag.
- **Close is minimise.** The X minimises; the app quits from the tray's Quit, or when the last
  window closes with voice off (§ Voice only below).
- Drawn like the board: a small canvas scaled by a whole number, nearest-neighbour, a limited
  palette, ordered dither, no filters. The "blue analog hologram" is six blues from near-black to
  white-cyan, latitude rings, scanlines drawn as pixels, and an occasional one-frame flicker.
  `prefers-reduced-motion` stills it.
- Moods, in precedence order (`moodFrom` in `packages/shared/hologram.ts`): `fault` (amber, still),
  `acting` (an orbiting dot and the step's text), `speaking` (the radius follows the word pulses),
  `listening` (rings expand from the centre), `thinking` (a band sweeps), `idle` (a slow breath),
  `off` (dim).
- One ALL-CAPS state line: READY · LISTENING · the sentence heard · what was said or done · the
  fault and what to do. Under `streamMode` the sentence is not shown.
- Controls, every one with a keyboard path: **MIC** (voice on/off), **SPEECH**, **DESKTOP** (the
  switch that lets it move things; its label says so), a text box (Enter sends the line down the
  spoken path), **TRAIN**, and minimise. **Esc** halts the desktop helper and stops speech.
- It may call only `HOLOGRAM_ALLOWED` (packages/shared/ipc.ts): status reads, the three switches,
  `voice:typed`, `speech:say`/`stop`, the profile recorder, and `desktop:halt`. It cannot run a
  plan, edit the board, open a file, or start a session.

**Built 2026-09-24.** Not yet seen on screen.

**Resizable (2026-09-27; William: "trouble scaling the jarvis voice window … its buttons are quite
squashed").** The window is frameless with `thickFrame`, so Windows' own resize borders work on all
four edges (checked: `WM_NCHITTEST` answers HTRIGHT and HTBOTTOMRIGHT just outside the visible edge),
and an 8×8 copper grip in the bottom-right corner resizes it by drag through `hologram:setSize`
(user-only, HOLOGRAM_ALLOWED; it sizes this window and nothing else). **Ctrl+=** and **Ctrl+-** step
both sides by 80 DIPs and **Ctrl+0** returns to 480, taken in main before the page so they never
zoom it. The head strip (the nav's gaps) and the stage drag the window; every control is no-drag.
The size is kept as `hologram.size: { w, h }` DIPs, clamped 320–1600, written by ONE writer, main's
`resize` handler, 300 ms after the last change and never in DESK (DESK is unchanged; leaving it
restores the saved size). An old bare number is read as both sides and rewritten as `{ w, h }`; one
under 400 (the 240 saved before the 480 default) is bumped to 480 once, and the log says so. Inside,
the globe canvas is the largest whole-pixel square between the nav and the caption, re-measured by
a ResizeObserver, its backing store in device pixels so the dither stays 1:1. The chrome takes an
integer `--holo-scale` from the window's shorter side (1 below 640 px, 2 to 1279, 3 above; CSS px
are device px here), every size a multiple of `--p`. The nav's buttons are at least 24×24 chrome px;
below 480 chrome px of width they wrap to two rows (of four until 2026-11-29; five and four since GEST joined, § Gesture control), below 400 they show icons (the word
stays as the accessible name, the title as the tooltip); the TRAIN, DESK and ACTIONS panels scroll
inside the stage; the text box and SEND share one row at every width. Pure helpers and tests:
`packages/shared/hologram.ts`, `test/hologram-size.test.ts`.

### The caption, word by word (2026-11-11)

William: "make the text JARVIS is saying appear word by word as the words are said … and the text
and typeface could have some effects applied to look more holographic." While a line is said, the
caption shows it one word at a time, in step with the voice (`HoloCaption.tsx`, timing in
`packages/shared/holo-caption.ts`, `test/holo-caption.test.ts`). No channel was added: the onsets
ride inside `speech:state` as `words: {at, position, length}[]`, and `speech:levels` frames (whose
`t` is ms into the line) keep the window's clock honest.

- **Windows' voice**: the sidecar's own WORD boundaries, forwarded by main as they happen (every
  one so far, ms from START). A word shows when it is said.
- **The profile and VoiceStudio**: nothing reports words, so main estimates every onset from the
  WAV's levels timeline before the line plays (`wordOnsetsFromLevels`): leading and trailing
  silence trimmed, silences of 130 ms or more matched to the line's commas and full stops, each
  stretch shared out by syllables, each onset snapped to the nearest rise in loudness within
  ±120 ms. Sent once, when the line starts.
- **Neither** (a WAV that could not be analysed, or a Windows line whose first word is 700 ms
  overdue): a timed reveal at five syllables a second.

The look keeps the anti-mush rules (docs/02): a word arrives in whole frames, never a fade (two
frames a ghost in the mid blue 3 px low, two frames white-hot with a 2 px blue/cyan fringe, two
bright with a 1 px fringe, then rest), and the glow is a ring of whole-pixel shadows in the blues
one and two steps above the background, never a blur. The word being said is the bright ink with
the stronger ring and a 1 px bar under it that fills in eighths. Departure Mono, already loaded;
no font is fetched. Every word is laid out, hidden, when the line starts, so a long line wraps
and never clips; since the chrome (below) the caption's box never changes height at all, and a
line that needs more rows rises over the foot of the stage. The finished
line stays 1.2 s when the turn has nothing else to say. It takes the caption's place only where
the caption would print the line (`spokenCaptionShows`): never in stream mode, never over a
failure, a question or a desktop step, never for a profile recording played back. Reduced motion:
the whole line at once, still. A frame loop runs only while a line is said and writes to the DOM
only when a word arrives or the bar steps. The page mounts it in the caption's own box, right
after the plain caption (it was `TurnStrip` until the chrome); the plain caption is hidden while it
shows (`.holo-caption:has(+ .holo-say)`). Not yet seen on screen.

### The chrome (2026-11-11)

William asked for "UI modernization" of this window. No state, channel or control changed meaning,
and every id and class the code reads is the same; what changed is how it is drawn. All of it is
one token layer at the top of `src/renderer/ui/hologram.css`, which every rule after it and
`hologram-actions.css` read. Not yet seen on screen. What to check it against:

- **Top to bottom:** the control bar; the stage (the globe, the action layer, and two corner
  readouts moved there from rows under the caption: the Claude Code session or its picker top
  left, the voice saying the line top right); the caption's box; the status strip; the text box.
  Every row but the stage is a FIXED height, so nothing JARVIS says or does re-measures the globe:
  the strip is always laid out (with nothing to say it is an empty box, which is what the table's
  "hidden" in § One turn at a time now means), and the caption's box is one caption line tall; a
  line that needs more rows rises over the foot of the stage on a dark scrim. The globe's side:
  330 px at the 480 default (it was 375 at rest and shrank to about 280 while a line was said with
  the strip up), 157 at 320, 301 at 640, 676 in a 720 × 1280 portrait (width-bound, with about
  250 px spare for a rising caption), 767 at 1920 × 1080, 1150 at 1600.
- **Palette:** the globe's own ramps as roles: field `#04090F`, raised `#0B1E36` (the bar, a hover,
  a lit card), line `#12466E`, mid `#1F80B8`, ink `#48C8F0`, bright `#B8F4FF`, white-hot `#FFFFFF`.
  The fault mood swaps the roles to the amber ramp. The status LEDs (docs/02) only on small marks:
  DONE green `#57C25A`, DESK live `#E0A22E`, the recording light `#D2453B`. The grip stays copper.
- **Type:** Departure Mono only (docs/02 rule 8), so the roles differ in size and tracking: the
  strip's state word (display, tracked 2 px), labels (buttons, chips, readouts, 1 px), body, and
  the caption, the largest whole multiple of 11 px the window allows (`captionTypeFor`,
  packages/shared/holo-caption.ts): 11 px at 320, 22 at 400–480, 33 at 640, 44 in a 720 × 1280
  portrait, 55 at 1920 × 1080, 66 at 1600; at most 40 characters a line, centred, tracked in whole
  pixels, a one-pixel same-colour shadow to the right for weight (the face has one weight), and the
  caption's ring of whole-pixel blues kept. From 44 px (32 px capitals, about 9 mm on a 24-inch
  1080p screen) it reads at 2 m; at the 480 default (16 px capitals) at about 1 m.
- **Space and motion:** spacing 1, 2, 4, 6, 8, 10, 14 px × the chrome scale; a control 24 px; the
  strip 30; accent bars and the focus ring 2. Radius 0 everywhere (a token: one line to change).
  Durations 120 ms (hover, press, a typed character), 200 ms (a phase's colours arriving), 150 ms
  (a caption word's stepped entrance), 500 ms (the fault blink), 600 ms (DONE's flash), 1 s
  (blinks), 1.4 s (the thinking light), 2.4 s (the listening breath). `prefers-reduced-motion`
  makes every one 0 and stops every loop.
- **The control bar:** one raised bar with a hairline; the same words and icons. On every button in
  the window: at rest a word; hover a raised fill and the bright word; pressed one pixel down onto
  the mid blue, the word white; ON (MIC live, SAY on, a panel open, DICT running) a 2 px accent
  under the bright word; DESK live the accent and the word in amber; keyboard focus a 2 px bright
  ring inside the button. STOP has a bright outline that goes amber under the pointer.
- **The strip, per phase:** a 2 px accent down the left edge, the glyph and the word in the phase's
  colour; the word sits in a nine-letter slot and the timer in a fixed tabular one, so the detail
  never slides. Idle: nothing (a microphone in `standby`, if a build ever reports one, is a 3 px
  dim dot). LISTENING `#B8F4FF`, border, accent and ● breathing. HEARD `#48C8F0`, one pass of light
  along the strip. THINKING `#1F80B8`, the light passing again and again. SPEAKING `#48C8F0`, a short
  bright carrier running along the bottom lane. ACTING white, with a white border, one cell per step
  in the lane, the done ones lit, the current one pulsing. WAITING FOR YOU `#B8F4FF` border, the ?
  blinking once a second in whole steps. DONE green, one dim flash. FAILED amber word, detail and
  border, the border blinking twice at 2 Hz, then still.
- **The overlays** (the program carousel, the typing box, the picture, film and model cards) take
  the same tokens: their heads carry the strip's 2 px bright accent on the left, the chosen program
  card the ON accent underneath, the labels the label tracking. Their sizes are unchanged.
- **The pixel rules,** held by `test/hologram-css.test.ts`: no blur anywhere, no backdrop-filter,
  every shadow zero-blur, no fractional `scale()` in either sheet, raster pictures nearest-neighbour,
  every phase a colour token, every duration zero under reduced motion, no colour outside the token
  layer. What moves is colour and opacity, and gradients of light sliding along the strip
  (screen-blended); no size or position is ever transitioned.

**Seen on 2026-11-12, by the smoke run, not yet by William.** `npm run smoke:shots` now photographs
the JARVIS window too (`src/main/smoke-hologram.ts`): it opens the window the write-nothing way
(`openHologramForSmoke`: no `hologram.enabled` write, no Claude pre-warm, the size and place savers
off), feeds it the same `turn:state`, `voice:state`, `speech:state` and level events main fans out,
and saves `holo-<width>-<state>.png` for READY, LISTENING (with a partial), HEARD, THINKING,
SPEAKING (with speech levels), ACTING (step 2 of 5), WAITING FOR YOU, DONE and FAILED, at the saved
size and again at 640 × 1080. `SKYNET_SMOKE_HOLOGRAM=0` skips it. The first run found two things and
both are fixed: on a fault the orb's canvas clears to the amber ramp's darkest step while the window
behind it stayed blue, so the canvas showed as a rectangle (`.mood-fault` now sets `--c-bg` to
`--amber-0`); and the page was asking main for `board:load` at start (`ui/boardVoice.ts` warmed the
board index on every page; now only on the board's).

### The tray icon (M13.5, built 2026-09-27)

A second home for the board and this window when both are minimised. `src/main/services/tray.ts`,
created at app ready (not during a smoke capture). The icon is the JARVIS orb in this window's six
blues on transparent, 16 px and 32 px (`npm run icon:tray` → `assets/tray/`, checked in; an install
reads `resources/assets/tray/`); Windows takes the one that matches the display scale. Tooltip
**SkynetOS**. Left click shows, restores and focuses the board, and opens a new one if it was
closed. Right click, built fresh each time (`trayMenuTemplate` in `packages/shared/tray.ts`):
**Open board**, **JARVIS Voice** (`openHologram`), **JARVIS Voice only** (§ Voice only), **Voice** ✓,
**Desk control** ✓, ─, **Start with Windows** ✓, ─, **Quit** (`app.quit()`: before-quit, every
window closes, will-quit). The checkboxes call the same main-side functions as the user-only
switches; the tray adds no channel. `tray.minimizeToTray` in settings.json (default false) hides the
board on minimise instead of putting it on the taskbar, only while the tray exists. An icon that
will not load is logged; the tray still works.

### Voice only (built 2026-11-11; not yet seen on screen)

William: "allow the JARVIS Voice program to run independently of SkynetOS's main board being open."
Until now the board's `closed` was `app.quit()`, so this window lived exactly as long as the board.

- **Starting without the board.** `SkynetOS.exe --voice-only` (a shortcut's target can carry it), or
  `npm run voice` from the repo (`electron-vite dev -- --voice-only`), starts everything in main as
  usual (tray, voice, speech, desktop helper, activity feed, planner, scheduler) and opens THIS
  window instead of the board. It writes no setting: `hologram.enabled` is not touched, and voice
  comes back as it was left (the flag never switches the microphone on; MIC is one press away).
  The cameras are not opened without a board; they come back when one opens.
- **From a running SkynetOS.** The tray's **JARVIS Voice only** brings this window forward, then
  closes the board. **Open board** (or a left click) builds a new board window when there is none.
- **Closing the board no longer quits** while this window is open or voice is on. One rule decides
  every close (`shouldQuitOnClose`, `packages/shared/voice-only.ts`, `test/voice-only.test.ts`):
  SkynetOS stays up while the board or this window is open; with neither, it stays up only while
  voice is on AND the tray exists (JARVIS listening in the tray, which brings either window back);
  otherwise that was the last window and it quits. So: **Quit** in the tray always quits;
  **SHUT DOWN** ("Jarvis, shut yourself down") switches voice off before it closes this window, so
  with no board open SkynetOS quits, and with the board open it is untouched, as before; **CLOSE**
  with no board quits when voice is off and leaves JARVIS in the tray when voice is on.
- **A sentence with no board** (`src/main/services/voice-only.ts`). The board has always decided; with
  none, main resolves the sentence with the same `resolveIntent`, over the root board read-only,
  and calls the same main functions the board's channels reach: desktop rules, the planner, then
  conversation, this window's own controls, saved actions, dictation targets, SPLIT, "stop", "stop
  listening". Everything that needs the board (an edit, a wire, a room, select, open a node, zoom,
  undo, a read-back "go", manual control, and "ask the face …") is said as **"The board is not
  open."** A spoken deletion keeps "I don't delete by voice." `voice:typed` no longer requires a
  board window, so the text box works too.
- **A second launch.** A copy started `--voice-only` while SkynetOS runs does not replace it (the
  newest-wins hand-over is for a fresher build): the running copy opens or restores this window,
  board and all, and the new copy exits. Any other second launch hands over as before.
- No channel was added. This window keeps exactly `HOLOGRAM_ALLOWED`, board or no board. Rules:
  docs/07 § JARVIS Voice, the Voice-only row.
- **With the console (docs/12-CONSOLE.md; the two were built on two machines and merged 2026-11-30,
  docs/DECISIONS.md).** Where this section and § The tray icon say "the board" as the window that
  opens, `console.primary` (default true) now puts the console in front and the board hidden behind
  it. `--voice-only` opens neither. The tray's left click shows the console when there is one, else
  the board. With the console in front, **JARVIS Voice only** hides the board rather than closing
  it (the hidden board still acts on sentences, so `actWithoutBoard` is not reached), the console
  stays, and closing the console quits SkynetOS whether or not this window is open or voice is on:
  the console's own rule (docs/12-CONSOLE.md § The window), not `shouldQuitOnClose`.

---

## Speech

`src/main/services/speech.ts`, types in `packages/shared/speech.ts`. Three backends for speaking, one switch (`speech.backend`); and since 2026-11-11 a second, separate switch for hearing (`voice.asr.backend`, the last row).

| Backend | What it is | State |
|---|---|---|
| `sapi` | Windows' own synthesiser, System.Speech in a PowerShell sidecar. Uses whichever voice `speech.voice` names, else the best en-GB male installed, else the first voice. Reports word boundaries, which is what the sphere breathes to | Built 2026-09-24. This PC has only David, Zira and Mark; an en-GB voice is an add-on: Settings → Time & Language → Speech → Add voices → English (United Kingdom) |
| `server` | A synthesis server on 127.0.0.1 that takes `{text, profile}` and answers a WAV, played through the same sidecar. The profile is William's own voice (below) | The client side is built; no server is installed. `speech:status` says so and `say` falls back to `sapi`, so JARVIS is never mute |
| `voicestudio` | VoiceStudio's local backend on 127.0.0.1:3900 (docs/12 § Part A): `POST /generate` as a form with `profile_id` = `speech.voicestudio.voice` (a VoiceStudio voice made from one of William's clips) and `engine` = `speech.voicestudio.engine`, answered as a WAV, played through the same sidecar. Health is `GET /.well-known/voicestudio-speech`; there is no warm route, the engine loads on the first line (the first bank line, in the background). `speech.profile` stays the SkynetOS profile name, so the acknowledgement bank lives in the same folder, keyed by `voicestudio:<engine>:<voice>`. Never started or installed by SkynetOS; William opens VoiceStudio | Built 2026-11-11; routed, labelled (`VOICESTUDIO jarvis · READY (omnivoice)`) and tested in `test/speech.test.ts`; not yet heard: the first synthesis waits on William accepting the OmniVoice licence in VoiceStudio's Model Catalogue. Set with `speech.backend: "voicestudio"` and `speech.voicestudio: { voice: "<id from GET /profiles>" }`; the hologram's toggle offers Windows' voice from it and the profile from Windows' voice |
| `voice.asr: voicestudio` (hearing, not speaking) | The other direction, and a separate switch: VoiceStudio's speech platform transcribes the sentence AS IT IS HEARD (`voice.asr.backend`, default `whisper`; packages/shared/asr.ts, services/asr-stream.ts). The capture window streams 16 kHz PCM16 in ~100 ms chunks on `voice:captured` from the moment the sentence certainly begins; main forwards them to `ws://127.0.0.1:3900/v1/audio/transcriptions/stream?sr=16000&pcm=1&model=<voice.asr.model>` (127.0.0.1 only, `asrStreamUrl`) and posts each partial to the turn as `partialTranscript`, so LISTENING shows “open fire …” while he speaks, never stepping backwards (`stablePartial`). The sentence ends at VoiceStudio's own utterance final or after 600 ms of quiet (`END_SILENCE_MS_STREAMING`), whichever comes first; at a quiet end, VoiceStudio (padded with 600 ms of digital silence so its gate passes) and whisper are asked for the same sentence together and the first to write words down answers (`firstHeard`). Refused, down, or silent within 1.2 s, whisper answers alone and the log says so. VoiceStudio's end-of-session summary is never asked for: it refines that text first (4,054 ms here). The model is `sherpa-parakeet-tdt-v3`, the one installed (offline-kind: partials re-decoded every 0.8 s); `sherpa-zipformer-en-20m` (44 MB, VoiceStudio's Model Catalogue) is the true streaming recogniser and would answer at the 600 ms end on its own. The model is warmed at voice start with an empty session (`warmAsrStream`, 1.97 s cold) | Built 2026-11-11; measured end to end on synthesised speech (§ Where the time goes: 571–650 ms from end of speech to text, against whisper's 1,151–1,177 ms); not yet heard on William's microphone. Off until settings.json says `"voice": { "asr": { "backend": "voicestudio" } }`. On this PC whisper answered first every time: the speed is the 600 ms end and the words on screen are VoiceStudio's. docs/07 § Voice has its row, including VoiceStudio's own refinement of the session's text |

What JARVIS says is composed, not generated: `replyFor(plan, result)` in
`packages/shared/desktop.ts` for desktop work, and the one-line result `actOnIntent` already returns
for board work. Register per `codex/personas/jarvis-voice.md`: answer first, one clause of
qualification, failures like weather, no exclamation marks, "sir" about one turn in four. A model
(slice 2) may compose a reply; it may not speak one directly, because `speech:say` is user-only.

**Not a cloned voice.** The first brief asked for a voice trained on Paul Bettany's lines. That is
a real person's voice taken without his consent, and it is not built, private use or not. William's
amendment replaces it: he records the lines himself.

**What speaks (built 2026-09-27).** After a reboot William heard Microsoft David with the "jarvis"
profile selected: settings.json said `speech.backend: sapi`, and nothing on screen did. The TRAIN
panel now says which voice the next line will be in, from `speech:status` (`voiceLabel` in
`packages/shared/speech.ts`): `WINDOWS VOICE · Microsoft David Desktop` on `sapi`; on `server`,
`PROFILE jarvis · WARMING`, `· READY`, or `· FINE-TUNED model_1500_pruned` once the model is loaded,
and `PROFILE jarvis · UNAVAILABLE — WINDOWS VOICE · …` when the server is down. The checkpoint
comes from the server's `GET /profile/<name>`, fetched by main in the background and cached per
profile (refreshed on a backend switch, when the server warms, and after a synthesis; no line ever
waits for it) into `SpeechStatus.model`. While a line is spoken the same label shows under the
caption, for THAT line: a server-backend line that fell back says `WINDOWS VOICE · … — PROFILE
jarvis NOT READY` (`SpeechState.via`). The toggle reads as what a press does, `USE THE JARVIS
PROFILE` on Windows' voice and `USE WINDOWS VOICE` on the profile; a switch that cannot take
effect says why in the server's own words (no venv: `NO SYNTHESIS ENVIRONMENT — RUN npm run
speech:install`). The voices dropdown sets `speech.voice` through the user-only `speech:setVoice`
(one of the names the sidecar reported, or none), shows the new name, and says "This is <name>."
in it when Windows' voice is the one speaking; on the server backend it is the fallback voice.

### How a line is said: pronunciation and cadence (2026-12-05; not yet heard)

William: "the voice is clearly accurate to the samples provided but it just lacks a human cadence and
additionally mispronounces certain words", and later "Jarvis mispronounced "Phantom Suite" for
example, reading them really quickly and out of cadence with the rest of his surrounding sentence".

- **Pronunciation** (`packages/shared/pronounce.ts`, `test/pronounce.test.ts`), on the main side, so
  for every backend. F5 (1.1.22) reads characters and takes no phonemes, so every fix is a
  RESPELLING in plain letters, in one pass: his own lexicon first, then numbers (dates, times, money,
  units, ordinals, versions, ranges, fractions, addresses), links and paths, the built-in lexicon
  (agent, product and repo names: SkynetOS → "Skynet O S", AE → "After Effects", JSON → "Jason"),
  then the word's own shape (`_`, `-`, camelCase, letters with digits; initialisms against ALL-CAPS
  words). Each rewrite remembers where it came from, so the caption still reads "U3" while he hears
  "U three". **His lexicon** is `%APPDATA%\SkynetOS\voice\lexicon.json`, e.g.
  `{"version":1,"words":{"Loci":"low sigh","nginx":{"say":"engine X","case":"insensitive"}}}`:
  whole words only; a key of 1 to 5 capitals matches only in capitals, any other in any case, and
  `case` overrides; at most 256 KB and 2,000 entries; a bad file or entry is skipped and logged
  (`[speech] lexicon: …`), never stopping a line; read again on the next line after it changes, with
  no restart. Not rebuilt from it: the acknowledgement bank's short lines, which are keyed by text.
- **Cadence** (`packages/shared/cadence.ts`, `test/cadence.test.ts`): a reply is a list of PHRASES,
  one per sentence, a long sentence cut at a comma, semicolon, colon or dash (never inside a list or
  a date like "December 5, 2026"); each phrase is one F5 call (VoiceStudio: sentences only, its
  per-call cost unmeasured). Each carries a speed (a clause about 3% quicker, a sentence's last
  phrase about 2% slower, questions and lists slower, text dense with spelled letters up to 15%
  slower) and the pause after it, written into the WAV as real silence once the model's own is
  trimmed: comma 190 ms, dash 280, semicolon 300, colon 330, sentence 420, question 480, ellipsis
  520, the last phrase's tail 80. Variation (speed ±2 %, pause ±12 %) comes from a hash of the
  words, so the same line always sounds the same. **Names:** a phrase is never only a name or under
  12 characters, and one holding a name is never quicker than 1.0: "Phantom Suite." was its own F5
  call, and F5 budgets a call's length by its text's bytes, so "AE-Phantom_Suite" (16 bytes, said
  as 27) was rushed.
- **The server** (`tools/speech-server.py`; `tools/test_speech_server.py`, 16 tests with a stand-in
  model): `POST /synthesize` takes two more optional fields, `speed` (0.7 to 1.4) and `style`
  (statement, question, exclamation): the style picks a matching reference line from the profile
  (its `style` field, or its last punctuation mark) when its score is within 0.75 of the best line's,
  with its pace evened to the best line's (0.85 to 1.18). `GET /profile` lists the reference chosen
  per style. `MAX_CHARS` is 800 (was 400), and main sends at most 800. A request without the new
  fields is answered exactly as before, so an older server simply ignores them.
- **Found and fixed:** `normaliseProfile` dropped `profile.json`'s `finetune` block, so any save of
  the profile (a transcript typed in TRAIN, a re-record, an import) would have put him back on the
  base model. It keeps it now, and keeps a line's `style`.
- **Not proven:** nothing has been heard. Whether F5 says the respellings as meant, whether the
  pauses sound natural, and whether a question reference lifts the pitch are for his ear. Some
  built-in respellings are guesses (Grainer, Flayer, "goob tropolis"): his lexicon overrides any of
  them. GPU time was argued, not measured (a second F5 was not loaded beside his live server): first
  audio stays at or under the old figure, and comes sooner when a long first sentence is cut at a
  clause (about 1,150 ms where it was 1,360 for 20 words); the CPU side costs under 1 ms a reply.

---

## Voice profiles

A profile is a dataset of William reading `PROFILE_LINES` (forty short lines in the register, in
`packages/shared/speech.ts`), recorded in the hologram window's TRAIN panel one line at a time, and
stored under `%LOCALAPPDATA%/SkynetOS/voice-profiles/<name>/`: `profile.json` and one WAV per line
(16 kHz mono, what the capture window already encodes). It is per machine and never in the repo.

- **Recording** goes through the existing capture window (`voice:record`), so the microphone rules
  hold: a line is captured only on a RECORD press, for at most 15 s, and written to the profile
  folder and nowhere else. It is the one WAV written to disk besides `warmup.wav`, and docs/07 says
  so. Voice must be ON, because the capture window exists only then.
- **Training** is the synthesis server's own job, not SkynetOS's. `profile.json` carries `trained:
  null` until a server-side tool fits a model and writes `{at, model}` back. SkynetOS never runs a
  training job unattended and never uploads a recording anywhere.
- **Which server.** Two shapes fit the contract; both run on this PC's GPU, both are William's to
  install (a download, his click):
  1. **Reference-clip synthesis** (F5-TTS or a similar zero-shot model): no training step; the
     profile's recorded lines are the reference, so a profile is usable the moment a few lines are
     recorded. Quality tracks the reference clips.
  2. **Fine-tuned synthesis** (GPT-SoVITS or a similar fine-tunable model): a training step over
     the forty lines produces a model that speaks the register more consistently. Slower to set up,
     better in the end.
  **Chosen 2026-09-24: shape 1 first, with F5-TTS.** It needs no training step, so a profile speaks
  as soon as one clip with a transcript exists, and William's existing samples can be the reference
  today. Shape 2 remains open for a later, more consistent voice.

### Installing the synthesis server (M13.2, built 2026-09-24)

| Step | Command | What it does |
|---|---|---|
| 1 | `npm run speech:install` | Makes a Python 3.10 venv at `%LOCALAPPDATA%/SkynetOS/voice/tts/venv`, installs torch and torchaudio from the CUDA 12.8 index (an RTX 50-series needs those wheels) and F5-TTS. About 4 GB. `-- --check` only reports |
| 2 | `npm run speech:serve` | Runs `tools/speech-server.py` on 127.0.0.1:47832: `GET /health`, `POST /synthesize {text, profile}` → WAV. The first synthesis fetches the model weights (about 1.3 GB) into the Hugging Face cache. SkynetOS starts the same server itself when `speech.backend` is `server` |
| 3 | `settings.json` → `"speech": { "backend": "server", "profile": "william" }` | JARVIS speaks with the profile; when the server is down it falls back to Windows' voice and says so |

The server picks, from the profile, the longest line **with a transcript** between 2 and 15 s as
the reference, and speaks the requested text in that voice. No line with a transcript, no voice:
the answer is a sentence naming the profile, and Windows' voice is used.

### Importing samples William already has

`%LOCALAPPDATA%/SkynetOS/voice-profiles/<name>/import/` is the drop folder, or any folder named as
the second argument (`voice-profiles/` inside the repo is gitignored for this; the profile itself
always lives under `%LOCALAPPDATA%`). `npm run profile:import -- <name> [folder] [--transcribe]`
(`tools/profile-import.ts`) decodes AIFF and WAV with the repo's own decoder
(`packages/shared/aiff.ts`; no ffmpeg on this machine, no dependency added), mixes to mono,
resamples to 16 kHz, trims silence, refuses clips under 0.5 s or over 30 s, writes
`line-import-<nn>.wav` and adds an imported line to `profile.json`. Transcripts come from a
`transcripts.txt` beside the clips (`file<TAB>text`), or from whisper-server with `--transcribe`,
or are typed later in the TRAIN panel, which marks a line NEEDS A TRANSCRIPT until then. Originals
are never modified or deleted; nothing is uploaded. Still open: the training trigger for shape 2.

---

## Desktop control

`src/main/services/desktop.ts`, rules in `packages/shared/desktop.ts`, a separate helper process.
Rules in docs/07 § Desktop control.

- **Off by default.** `desktop.enabled` is written only by the user-only `desktop:setEnabled`: the
  DESKTOP switch in the hologram window, or the file. With it off, every plan is refused with a
  sentence, which is shown and spoken.
- **A plan is a list of steps** (`DesktopStep`): `launch` (a catalogue entry, on a monitor, with a
  layout), `place`, `focus`, `url` (in a browser from the catalogue), `mouse` (travels visibly,
  then clicks), `keys` (text, or a combination; `alt+f4` is refused; never into a sign-in window
  or a shell), `wait`, `say`, and `uiaClick` (a control by its UI Automation name in a window by
  title; the planner's click, slice 2), and since 2026-09-27 `scroll` (the wheel at the pointer)
  and `focus` with `focusByPointer` (§ Reaching into windows). At most 12 steps; `desktop:state` is pushed per step; Esc,
  "stop" or the switch halts between steps.
- **The catalogue is the Start Menu**: every `.lnk` under the user's and the machine's
  `Start Menu\Programs` (299 on this PC), plus `settings.desktop.apps`. `launch` names an entry
  and nothing else; there is no step that runs an arbitrary path or command. Installing a program
  is how William consents to its being launched by voice.
- **Monitors are numbered** primary first, then left to right, unless `settings.desktop.monitors`
  names an order. "one", "two", "three" are those numbers. This PC: DISPLAY3 (primary) is one,
  DISPLAY1 is two, the portrait DISPLAY2 is three.
- **Sentences understood today** (`parseDesktopCommand`): `open <app> on <n>` with `and`,
  `move <app> to <n>`, `open <site> in <browser>`, `open <site>` (hotmail/outlook, gmail, youtube,
  github, claude, reddit, x, chatgpt). "Open the stalker" still opens the board node: the desktop
  rule fires only when a catalogue app or a site matches. Since 2026-09-27 also `press`, `scroll`,
  `click` and `type` "in <app>" (§ Reaching into windows, the board, and a terminal). Since
  2026-11-11 also `open <bookmark title> [in <browser>]` (below).
- **The helper** is its own PowerShell sidecar with user32 `SetWindowPos`, `ShowWindow`,
  `SetForegroundWindow`, `SetCursorPos` and `SendInput`. The window TRACKER (`window-tracker.ts`)
  stays read-only and untouched; `test/avatar-window.test.ts` holds it there.

**Built 2026-09-24.** Not yet run against the desktop; the first plan runs with William watching.

### Bookmarks by voice (built 2026-11-11; not yet said aloud)

docs/12 Part C, fact 3: "open my stream manager in firefox" opened a board node. `resolveIntent`'s
own "open" matched a node by one shared word before any rule knew the sentence named a browser, and
the rule grammar knew twelve sites, none of them a bookmark.

- **The catalogue** (`CatalogueEntry`, `mergeCatalogue` in `packages/shared/desktop.ts`;
  `src/main/services/bookmarks.ts`): the twelve named SITES, then William's bookmarks. Firefox's
  `places.sqlite` in the profile Firefox itself uses (profiles.ini's `[Install…] Default`): the WAL
  and the database are copied to `userData/bookmarks/`, the copy is opened read-only with
  `node:sqlite` (`moz_bookmarks` joined to `moz_places`, each with its folder; tags, separators and
  non-http(s) addresses left out), and the copy is deleted. Chrome's and Edge's `Bookmarks` JSON in
  every profile. Loaded 4 s after boot, refreshed every 10 minutes when a file changed, and on
  demand when a sentence asks for a bookmark that is not there. Measured 2026-11-11 on this PC:
  145 Firefox, 114 Chrome and 172 Edge bookmarks, read in 23 ms; STREAM MANAGER resolves, in
  "【 vids & streams 】".
- **Matching** (`catalogueKey`, `scoreCatalogue`, `matchCatalogue`): case, punctuation and
  typography do not count (fullwidth "ＷＯＲＫ", mathematical "𝑻𝑨𝑿𝑬𝑺", small capitals "ᴘᴀꜱᴛ ᴡᴏʀᴋ",
  "&" as "and"; "the", "my", "bookmark", "page" are filler). 100 for the same words, 92 for the name
  with words of its folder ("the work calendar"), 85 for the same words reordered, 65 to 85 for part
  of the name, 60 to 80 for the name among other words, and up to 81 for a near miss ("stream
  manger" scores 87 with the name's own words). At 80 a single match opens; 55 to 80 is asked about;
  under 55 is no match. Two bookmarks within 6 points with different addresses are asked about; the
  same page bookmarked twice is one choice; a named site beats a bookmark at the same score.
- **The grammar** (`catalogueIntent` in intent.ts, before the desktop and board rules): `open |
  launch | bring up | pull up | load | visit <title> [bookmark] [in|from <folder> [folder]] [in
  <browser> | in my browser] [on <monitor>]`; "go to", "take me to" and "show me" only with a
  browser or "bookmark". A sentence that names a browser, says "bookmark" or names a folder is NEVER
  a board node's: with the bookmark in `IntentContext.catalogue` it is a `url` plan; without (the
  board does not hold the bookmarks yet, below) it goes to main as `plannable`, where
  `beforePlanner` reads the catalogue. A sentence that names only a title ("open stream manager")
  is weighed against the room's best node (`pageOrNode`, packages/shared/phrasebook.ts): a node
  that shares only part of a word ("STREAMERBOT") loses to a clear bookmark; a node that holds every
  word said (`scoreNode` 70 or more: "CALENDAR PANE" for "open calendar") ties and main asks; a node
  that fits 6 points better keeps it; and a loose bookmark match (under 80) with no browser named is
  never asked about, it is the planner's to judge. "the … node", "the … chip" and "on the
  board" are the board's outright. A program of that name still launches ("open discord"), unless a
  browser was named ("open discord in firefox" is the page); the named sites are unchanged; several
  clauses still split ("open stream manager in firefox and discord on two").
- **The browser opens a catalogued page or nothing** (docs/07, the bookmarks row): `normalisePlan`
  keeps a planned `url` step only for a catalogue name (`{"kind":"url","bookmark":"Stream Manager"}`)
  or address and rewrites it to the catalogue's address; `runStep` refuses any other address at run
  time and hands one only to a browser. The planner's prompt lists at most 8 bookmark names that
  share a word with the sentence (`# BOOKMARKS`), never an address.

### The ask, and the phrasebook (built 2026-11-11; not yet said aloud)

`packages/shared/phrasebook.ts` (pure: folding, similarity, the list, the choice and its answer),
`src/main/services/phrasebook.ts` (the file, the question, `beforePlanner`), hooked into
`planAndRun` before its gates and before any model, so every sentence the board's grammar hands on
(`unknown`, `plannable` or not understood) passes through it first:

1. **"Forget that"** ("unlearn that", "don't remember that") removes the last learned pair, and a
   plan's action memory with it.
2. **The answer to the last question.** When JARVIS is unsure (two candidates within 6 points, or a
   best one under 80) he asks once, with at most three options: "Which one: the Stream Manager
   bookmark, or the Streamerbot node?", "Did you mean the Stream Manager bookmark?". Once it has been
   said, the turn is WAITING (the planner's own `ask` path), so the follow-up microphone opens. Only
   the very next turn may answer, within 45 s: "the bookmark", "the node", "the first one", "two",
   "the latter", "the one in work", a name, "yes" (to a single option), or "no" / "neither" /
   "cancel". Anything else is a new request and the question lapses. The answer is carried out (a
   page through `runPlan`; a node by handing the turn engine the typed line "open the <name> node",
   which the board's grammar opens as if he had said it) and the pair is learned.
3. **Tier 1, the phrasebook's exact match**: the sentence normalised (`normalisePhrase`: folded, the
   wake word and courtesy gone from both ends, "the", "a", "my" and "um" gone) equals a learned one.
   Applied without asking, if what it meant is still there (the bookmark kept, the node in the room).
4. **The catalogue rule**, as the grammar above, with the room's nodes from `board:context`.
5. **Tier 2, similarity** (`matchPhrase`: half Damerau-Levenshtein over the sentence, half token
   Jaccard where a near-miss word of four letters or more counts as the word): 0.85 and above is
   applied, 0.72 to 0.85 is asked about ("Did you mean …?"), two meanings within 0.02 belong to
   nobody, and a sentence of one word never matches by similarity. A learned PLAN is reused for a
   different sentence only at 0.92, never when it types text, by handing its action-memory key to
   the planner ("Same as last time.", the same read-back and halt).

Every planned sentence that runs is learned under its plan (`learnPlanned`), so JARVIS learns his
phrasings without asking. The file is `userData/phrasebook.jsonl`: `{"s": sentence, "k": "url" |
"node" | "plan", "id": …, "d": "YYYY-MM-DD"}` a line, at most 2,000, the oldest dropped; text only.
Every resolver path now reports a confidence (`intentConfidence`: a scored node or bookmark over 100,
a fixed phrase 1, an ambiguity 0.5, not understood 0). There is no third, embedding tier: that is a
dependency to decide separately (docs/12 Part C).

**Not wired yet (other owners' files):** the board's `IntentContext` does not carry the catalogue
(`useBoardStore` / `actOnIntent.ts`, and no channel hands it over yet), so on the board a title said
with no browser and no "bookmark" still loses to a node that shares a word with it; Voice only's
`contextWithoutBoard` the same; and `recallPlan` (action-memory.ts) re-checks a remembered plan
without the catalogue, so a remembered plan with a bookmark step is forgotten and planned again.

---

## Conversation: a reply, then the next sentence (built 2026-09-24, evening)

William, after the first try: "it opened a U1 jarvis window in claude web and said nothing in
response to me - my goal is for instead, it to talk back to me conversationally and me to be able
to continue by saying my next command. No need for the claude web window to open."

Before this, a sentence that was not a board or desktop command was handed to the Face after 2.2 s
(`prompt:send`), which opened the claude.ai window and typed it there. That path is gone from the
voice pipeline. Now:

- **A sentence that is not a command gets a spoken reply from JARVIS himself.**
  `converse:ask` (user-only) runs headless Claude Code (`claude -p`, Haiku by default,
  `converse.model` in settings) with the persona's voice rules and the last few turns, trims the
  answer to one or two spoken sentences, logs the exchange to `userData/conversation.jsonl`, and
  speaks it through the speech service. The model composes a reply to William's own sentence; it
  cannot start speech on its own, open the Face, or act. When the model is unavailable, a composed
  line says so and what JARVIS can still do. Since 2026-11-11 the Claude Code process stays up
  between sentences (one for conversation, one for the planner), is cleared after every reply so
  each reply sees only its own prompt, and is started when the microphone opens: a reply costs
  ~0.7–0.8 s of model time instead of ~3.6 s (§ Where the time goes, the warm process).
- **Then the microphone opens once more, without the wake phrase.** Once the TURN has ended (since
  2026-09-27; before, when JARVIS finished speaking, which opened it after the planner's read-back
  and before the plan ran: § One turn at a time), and a 350 ms pause for the room, the capture
  window listens for one sentence with a 5 s silence limit. A sentence takes the normal path (a
  command, or another reply, and another follow-up); silence closes the window without transcribing
  anything, and the next sentence needs "Jarvis" again. The sphere shows LISTENING throughout.
  `voice.followUp: false` removes the window entirely. This is the one bounded exception to
  "nothing is transcribed before the wake phrase" in docs/07, and it is written there.
- **It can see the board (2026-09-27).** William: the reply said it "needs the board state streamed
  to it". The board window sends main a read-only summary on every room change, selection change
  and board edit (`board:context`, the board window only, coalesced to one per 250 ms;
  `src/renderer/ui/useBoardContext.ts`), and main prints the last one into every conversation prompt
  as a BOARD block of at most 3,000 characters (`boardBlock`, packages/shared/board-context.ts,
  `test/board-context.test.ts`): the room and its path, the selected node (designator, name, kind,
  its path or URL, id), every node on the board one per line (at most 60), the root board's rooms
  (as last seen), the Claude Code sessions and whether they run, and the turn's phase. The system
  text tells the model it can SEE the board, to answer questions about it directly and never say it
  lacks the state, and that "select X" or "go to Y" are the grammar's to do, not its own.
- **The Face is reached only on purpose:** "ask the face …", "tell the face …", "send that to the
  face" still go to the claude.ai window, and nothing else does.

### It sees the agents and the day, and promises nothing it cannot do (2026-12-05)

William asked JARVIS what each running agent was doing and what was queued for today; it answered
that it could see only that they ran, and that it could not tell what was pending. Asked to list its
limits in a document for an agent, it said "I shall draft a document … and place it where the agents
can find it, sir", which it had no way to do. Now (`packages/shared/jarvis-sight.ts`,
`test/jarvis-sight.test.ts`, 39 tests):

- **AGENTS and TODAY blocks** beside BOARD, the three within the same 3,000 characters (the board's
  node list is trimmed first). AGENTS: each console agent's designator, phase in words and for how
  long, its tool or detail, the end of its last reply, its running subagents and its last local test
  run, from main's live statuses joined with the console's roster (at most 1,200). TODAY: the
  scheduler's tasks with their next run and last result, and the first 10 lines of
  `schedule/today.md`, flagged when it was written on another day (at most 760). Measured against
  today's board and card: 2,595 characters quiet, 2,977 with three agents busy.
- **The system text** is the old one plus seven rules; chief among them: the conversation cannot
  make, write, build, change or close anything, and says which spoken command can ("tell JARVIS
  PRIME to …", checked against the real grammar). A reply that still promises an action is replaced
  before it is spoken (`promisedAction` → `honestInstead`). The persona (§8 of
  `codex/personas/jarvis-voice.md`) says the same.
- **Its conversation in the console**: JARVIS VOICE under the main agent in the console's rail, at
  the PC only, opens `src/renderer/ui/console/jarvis-pane.tsx`: what he said (YOU, or YOU · TYPED)
  and what it answered, a line per day, live, READ-ONLY, from `console:jarvis` (the console window's
  alone, docs/07). JARVIS Voice has no terminal of its own; that conversation is all there is to show.
- **What it still cannot do**, and what building each would take, is
  `codex/briefs/jarvis-voice-limits.md`: closing a window (not built; WM_CLOSE after a confirmation,
  and the docs/07 questions it raises), a WINDOWS block, memory across restarts, calendar, mail and
  CI blocks, and biasing recognition toward the agents' names (it heard "Jervis").
- **Not proven:** main's real gathering is typechecked, not run; whether Haiku keeps the new rules,
  and the time the blocks add to a reply, are not measured. Everything here needs a SkynetOS restart
  (the warm process takes the new system text when it starts).

## One turn at a time (built 2026-09-27; not yet seen on screen)

William, after the first live session: "there is still quite a delay, and Jarvis often starts
listening again before taking its first directed action … commands keep getting cut off … make
sure an intelligent system that doesn't stack voice commands or prompt to listen again until the
current requested task is completed … the listening brighten animation … sometimes turns off while
Jarvis keeps listening … one action at a time … never confuses the user as to whether they've been
heard or if the action is in progress … one time Jarvis said it was doing an action but nothing was
happening … add an indicator that gives visual cues as to what Jarvis is doing in that exact moment."

**What was wrong.** Three streams (`voice:state`, `speech:state`, `desktop:state`) and every view
guessing the moment from them. The follow-up window opened when a line that answered a sentence
FINISHED BEING SPOKEN, so after the planner's read-back ("Opening Firefox and Notepad.") the
microphone reopened 1.5 s before the plan moved anything. The globe's mood ranked a desktop step and
a spoken line above LISTENING (`moodFrom`), and its halo was keyed to that mood, so when the plan
started with the follow-up still open, the brightening went out while the microphone was live.
Sentences ended after 700 ms of quiet and at 8 s.

**The engine.** `packages/shared/turn.ts` (pure, `test/turn.test.ts`) is one reducer,
`turnReduce(state, event, now)`, and `src/main/services/turn.ts` owns the one state, pushes
`turn:state` to the board and the hologram on every change (an identical state is not re-sent),
and ticks every 250 ms while anything is going on. Producers:

| Producer | Events |
|---|---|
| the capture window (`voice:mic`, capture window only), through services/voice.ts | `micOpened(wake \| followUp \| press \| hotkey)` when its tracks START, `speechStarted` when the endpointer hears the sentence begin, `micClosed` the instant the tracks STOP (since 2026-11-11: the instant the SENTENCE capture ends; the pre-roll ring's tracks report `standby`, which is shown as closed, `reportMic`); then `sentence(text)`, `partialTranscript(text)` (a continued sentence, or VoiceStudio's words so far on the `voicestudio` ASR backend) or `nothingHeard` |
| services/speech.ts | `speakStart` / `speakEnd` from the sidecar's own START, DONE, STOPPED and PLAYED (a profile recording played back is not a turn line) |
| services/desktop.ts `runPlan(plan, { onStep })` | `planStarted(of)`, `step(index, label)` per step with a label ("FOCUS FIREFOX", "PRESS SPACE", "LAUNCH NOTEPAD", "CLICK 'NEW TAB'", `stepLabel`), `failed` at once on a failure or refusal; `done` (with "Done." after more than one step) only for a plan nobody's sentence started (a gesture, a panel) |
| services/planner.ts | `thinking('PLANNING')`; then `ask(question)` once the question has been SPOKEN, or the read-back, `thinking('ABOUT TO ACT — ESC STOPS IT')` for the grace (1.5 s before several steps, 400 ms before one: `graceMs`), the run, and `done` after "Done." (more than one step) and after the speech has finished |
| services/converse.ts | `thinking('ASKING CLAUDE')`, then the reply, then `done` once it has been said |
| the board window (`turn:report`, the board only) | `done` / `failed` for a sentence it acted on itself (`actOnIntent`), after handing its one-line result to speech; main waits for that line to finish before DONE |
| the hologram text box (`voice:typed`) | `sentence(text)`, the same engine: held while busy, "stop" obeyed |

| Phase | Entered | The globe | The caption | The strip |
|---|---|---|---|---|
| `idle` | a stop; DONE after 2 s; FAILED after 4 s | resting breath (or speaking/acting for a line or a replay nobody asked for by voice) | READY — SAY JARVIS | hidden |
| `listening` | the capture window's tracks start (wake, follow-up, a press) | LISTENING: the full brightening and halo | LISTENING (with the words so far on a continuation) | ● LISTENING · SPEAK NOW / HEARING YOU / GO ON — NO WAKE WORD NEEDED / DICTATION |
| `heard` | the tracks stop (the endpointer closed); the transcript fills in when whisper answers | thinking pulse | “THE TRANSCRIPT” | ❝ HEARD · TRANSCRIBING, then “the transcript” |
| `thinking` | the planner or conversation starts | a fast low pulse (intensity 0.25–0.5, a cycle a second; since 2026-11-11, § The globe) | “THE TRANSCRIPT”, kept for the whole phase so he sees what was understood | … THINKING · PLANNING / ASKING CLAUDE / ABOUT TO ACT, a live timer, STOP |
| `speaking` | the sidecar reports the line started | speaking (radius and bands follow the voice) | the line | ≈ SPEAKING · the line (the step bar stays if a plan is running), STOP |
| `acting` | `planStarted`, and every step | acting: a quicker brightness pulse | STEP 2 OF 5 — FOCUS FIREFOX | ▶ ACTING · 2 / 5 · FOCUS FIREFOX, one cell per step, a live timer, STOP |
| `waiting` | a question, once it has been spoken | a soft brightening (less than LISTENING) | the question | ? WAITING FOR YOU · the question |
| `done` | the owner ends the turn, after its speech; lasts 2 s | resting | the summary, or the transcript | ✓ DONE |
| `failed` | a failure, a refusal, or the watchdog; lasts 4 s | amber (the fault palette) | the error | ✕ FAILED · the error (· THE HELD COMMAND WAS DROPPED) |

In every phase: **PENDING** when a sentence is held (its words in the tooltip), **● MIC** when a
microphone is open for a sentence that will be held, and **STOP** (Esc) during thinking, speaking
and acting: `turn:stop` halts the desktop, stops speech, drops a held sentence and goes to READY.
Stream mode prints nothing he said. The board's corner dock (JarvisDock) shows the same glyph, word
and step on one line (`turnOneLine`), also on its folded bar.

**The rules.**

- **Nothing stacks.** A sentence heard or typed while a turn is `heard`, `thinking`, `speaking` or
  `acting` is not started: it is held as PENDING (at most one; a second replaces it), and JARVIS
  says "One moment." once per turn. When the turn ends DONE (or WAITING on a question) the held
  sentence becomes the next turn and goes to the board then. A FAILED turn drops it (it may have
  depended on the one that failed) and the strip says so; a stop drops it.
- **"Stop" is never held.** "Jarvis, stop", "cancel that", "never mind" … during a busy turn is
  obeyed at once (`isStopSentence`, the same words intent.ts reads as stop): halt, silence, READY.
- **The follow-up waits for the turn to END**, not for speech to end: `mayListenAgain` now also
  asks `mayFollowUp` (DONE, WAITING or idle; never listening, heard, thinking, speaking, acting or
  FAILED; never with a sentence held or a microphone already open). The owner ends a turn only
  after its line has been spoken (`whenSpeechIdle`, which now also counts a line still being
  synthesised), and only then do the 350 ms pause and the 20 s heard-window rule apply. Only a turn
  that began with a spoken sentence may open it (not a typed line, not a gesture's plan). A
  consequence: a plan that runs longer than 20 s from the sentence ends without a follow-up; the
  next sentence needs "Jarvis".
- **A silent success never looks like a failure.** After a plan of more than one step succeeds,
  JARVIS says "Done." (a single step stays silent after its read-back; the rule grammar's plans
  still say what is open where).
- **The watchdog.** `heard`, `thinking` or `acting` with no progress (a phase change, a step, a
  line) for 60 s is FAILED — "TIMED OUT — nothing happened for 60 s" — said once, and the desktop is
  halted so a late plan cannot act after the fact. This is the answer to "it said it was doing an
  action but nothing was happening": the strip shows the step and the timer the whole time, and a
  step that never comes ends in words.
- **The light never lies.** LISTENING is the turn's `mic` field, set only by the capture window's
  tracks (`voice:mic`: open, speech, closed; the pre-roll ring's `standby` is dark, `micLit`), and the renderer's brightening and halo follow it
  (`setListening`, `listeningLight`) whatever the mood. A wake phrase during a busy turn lights it
  (the phase stays ACTING, the strip adds ● MIC) and what it hears is held.

### Where the time goes (measured 2026-09-27)

William, after the first live session: "there is still quite a delay … I can deal with the slight
delay, but … never confuses the user … look for ways to make the program even snappier." Every
turn now leaves one JSON line in `userData/turn-timing.jsonl` (`services/turn-timing.ts`, pure
half `packages/shared/turn-timing.ts`): the moments the microphone closed, the transcript arrived,
main knew what to do (planner, remembered plan, conversation, the board's result), the model was
asked and answered, the first line began synthesising and began playing, the plan's first step
started, and the turn ended; and one console line:

    [turn] heard→speak 1,840 ms (whisper 90, intent 3, model 1,400, synth 350) · converse

No words and no audio are written, only times and how the turn ended. The pieces, measured on
William-Desktop without a microphone (the whisper server on synthesised WAVs, `npm run
voice:probe`; the F5 server's `/synthesize` warm, profile `jarvis`, three runs each; `claude -p` on
Haiku 4.5 with this machine's real Start Menu (300 programs) and planner log, one call each; the
speech sidecar with a silent WAV):

| Piece | Before | After | What changed |
|---|---|---|---|
| whisper (large-v3-turbo q5, a 1–2 s sentence) | 67–84 ms | 67–84 ms | nothing to cut: greedy (no beam), no timestamps, English (`-l en` now named, not left to the build's default), flash attention, a warm model |
| End of speech → text, `whisper` backend (2026-11-11; six synthesised sentences streamed in real time, `SKYNET_ASR_PROBE=1 npx vitest run test/asr-stream-live.test.ts`; timed from the last voiced frame) | — | 1,151–1,177 ms: 1,090 ms of quiet, then whisper 61–87 ms | the 1,100 ms end silence is almost all of it |
| End of speech → text, `voicestudio` ASR backend (2026-11-11, the same run) | 1,151–1,177 ms | **571–650 ms**: the 600 ms end (495–577 ms after the last voiced frame), then whisper on the same WAV, 64–87 ms, which beat VoiceStudio's final in all six | `END_SILENCE_MS_STREAMING`, and the race (`firstHeard`). VoiceStudio's own final on parakeet-tdt-v3 came 756–1,595 ms after the end of speech (its offline handler commits on a 0.8 s tick); waiting for it alone measured 738–1,583 ms, no better than whisper. Its partials began 345–2,210 ms into the audio. Its end-of-session summary came 4,054 ms after the end of input (VoiceStudio's refinement), and is never waited for |
| A sentence already under way when the capture opened (2026-11-11, the same run: "Jarvis, so what is on my calendar for tomorrow afternoon?", the capture opened 700 ms into "so what") | heard "my calendar for tomorrow afternoon." | heard "So what is on my calendar for tomorrow afternoon?" (2,200 ms of pre-roll; the wake phrase cut) | the pre-roll ring (§ Endpointing) |
| The planner's `claude -p` (wall) | 12,011 ms: 20.6 K input tokens, 1,048 output (mostly thinking) | 3,061 ms: 1.7 K in, 72 out | thinking off (12.0 → 3.8 s on its own); `--system-prompt` for the whole system prompt, `--safe-mode` (no CLAUDE.md, skills, plugins, hooks, memory), `--tools ""` (~0.7 s more); the prompt 5,885 → 3,998 characters (15 windows, programs sharing a word + 20, 10 recent plans). ~1.6 s of each call is the CLI starting |
| Conversation's `claude -p` (wall) | 4,901 ms (19.9 K in, 212 out) | 2,484–3,045 ms (1.7 K in, 33 out) | the same arguments (`headlessClaudeArgs`, packages/shared/converse.ts) |
| The planner's `claude` (wall), 2026-11-11 | 3,715–4,035 ms one-shot, re-measured the same hour (a 4,486-character prompt, ~2.1 K in, 43–69 out) | **1,031–1,214 ms** on a pre-warmed process | the warm process (below): no CLI start per call, `/clear` between turns |
| Conversation's `claude` (wall), 2026-11-11 | 3,591 ms one-shot (a 2,259-character prompt) | **691–819 ms** on a pre-warmed process | the same |
| F5 synthesis, 2 words ("Right away.") | 1,063 ms | **0 ms: banked** | the acknowledgement bank (below) |
| F5 synthesis, 6 words | 1,142 ms | 1,142 ms | — (nfe 16 would be 780 ms for a 20-word line; a quality trade, not made) |
| F5 synthesis, a two-sentence reply (19 words) | 1,361 ms to first audio | 1,160 ms to first audio | sentence one is synthesised and played while sentence two is synthesised behind it (`splitFirstSentence`; since 2026-12-05 the phrase list, § How a line is said) |
| F5 synthesis, 20 words | 1,362 ms | 1,362 ms | — (one sentence) |
| Sidecar: sent → playing | ~95 ms (PlaySync on the read loop) | ~10–20 ms | the WAV plays on its own thread |
| Sidecar: "stop" during a server line | the whole line (1,096 ms for a 1 s WAV) | 14 ms | the same: the read loop is free, and `Stop` cuts the wait |
| The pause after the read-back | 1,500 ms | 1,500 ms before several steps, **400 ms** before one | `graceMs` |

What that makes of a turn (sums of the pieces, from the microphone closing):

| Turn | heard → first word | heard → first step |
|---|---|---|
| A question ("what is on the board") | ≈ 6.4 s (75 + 4,901 + 1,361 + 95) | — |
| — after | ≈ 3.7–4.3 s (75 + 2,484–3,045 + 1,160 + 20) | — |
| — warm process (2026-11-11) | ≈ 1.9–2.1 s (75 + 691–819 + 1,160 + 20) | — |
| A planned single step ("open Firefox on two") | ≈ 13.3 s (75 + 12,011 + 1,142 + 95) | ≈ 16.5 s (+ the 1.7 s line + 1,500) |
| — after | ≈ 4.3 s (75 + 3,061 + 1,142 + 20) | ≈ 6.4 s (+ the 1.7 s line + 400) |
| — warm process (2026-11-11) | ≈ 2.3–2.5 s (75 + 1,031–1,214 + 1,142 + 20) | ≈ 4.4–4.6 s (+ the 1.7 s line + 400) |
| A remembered plan ("Same as last time.") | ≈ 1.2 s (75 + 1,063 + 95) | ≈ 3.6 s |
| — after | ≈ 0.1 s (75 + banked + 20) | ≈ 1.3 s (+ the 0.9 s line + 400 for one step) |
| "One moment." for a held sentence; "Done." after a plan | ≈ 1.1 s after the moment | ≈ 20 ms |

**The acknowledgement bank** (`packages/shared/ack.ts`, `services/ack-bank.ts`). When the server
has loaded its model, main asks it which checkpoint the profile speaks with and synthesises, ONCE,
the short lines JARVIS says word for word, into
`%LOCALAPPDATA%/SkynetOS/voice-profiles/<profile>/ack/<hash>.wav` with `ack/index.json` (the hash
covers profile, checkpoint and text). One line at a time, and only while nothing is being said or
synthesised, so a real line never waits behind more than one bank line. `say` plays a banked line
when the text matches EXACTLY (whitespace aside) and never synthesises it again; a line not in the
bank is synthesised as before; a new checkpoint (a fine-tune applied) rebuilds the bank. The lines:
Right away. · One moment. · Done. · Opening it now. · On it. · Which one? · I heard you. · Same as
last time. · Stopping. · That is refused. · Very well. · Stopped before I began, as asked. · I am
still working out the last request. · That timed out; nothing happened for a minute. · Stopped
there, as asked. · Cancelled. · Undone. · Redone. · Going up. · Cleared. · Sent. · Back to the
board. · Stopped transcribing. · Voice off. The microphone is closed. Each saves the ~1.06 s a
synthesis costs, every time it is said.

**What William hears differently.** A question is answered about 2.5 s sooner and a planned
command read back about 9 s sooner (thinking was on in every `claude -p` call); "Same as last
time.", "One moment." and "Done." come at once, in the profile's voice; a two-sentence reply starts
~0.2 s sooner; a single step starts 1.1 s after its read-back ends instead of 1.5 s; and "stop",
Esc or STOP silences a line in his profile's voice at once instead of after the line.

**The warm process (2026-11-11).** ~1.6 s of every `claude -p` call was the CLI starting (docs/12
Part C, "Snappier turns" (4)). Now each role, the planner and conversation, keeps ONE Claude Code
process alive (`WarmClaude` in services/headless-claude.ts; the protocol and the policy are pure,
in packages/shared/converse.ts; `test/headless-warm.test.ts`):
`claude -p --input-format stream-json --output-format stream-json --verbose` and every other
argument exactly the one-shot call's (`headlessClaudeArgs({ stream: true })`: `--safe-mode`,
`--tools ""`, `--strict-mcp-config` on the empty server set, `--permission-mode dontAsk`, every
tool denied by name, `--system-prompt`, thinking off, `--no-session-persistence`). A call writes
one JSON user message and reads that turn's `result` event, under the same timeout (30 s for the
planner, `converse.timeoutMs` for conversation). Measured on William-Desktop, Haiku 4.5, the same
hour, same arguments (`prime/scratch/warm-claude/measure.ts` and `measure-converse.ts`, ten model
calls in all):

| `claude`, 2026-11-11 | One-shot `claude -p` | Warm, started by the call | Warm, pre-warmed: turn 1 / 2 / 3 |
|---|---|---|---|
| The planner (4,486-character prompt; 2,091 / 2,143 / 2,119 tokens in, 43–69 out) | 4,035 / 3,807 / 3,715 ms | 3,127 ms | 1,031 / 1,182 / 1,214 ms |
| Conversation (2,259 characters and the register) | 3,591 ms | — | 819 / 691 ms |
| Starting a process and clearing it (no model call) | — | — | 2,082 ms |
| `/clear` after a turn | — | — | 10–14 ms |

- **Every call stands alone.** The planner's prompt and conversation's each carry their own
  context, so a session remembering earlier turns would only repeat it, and cost more of William's
  plan with every turn. After every answer the process is sent `/clear`, which Claude Code runs
  itself in stream-json mode (a `conversation_reset` event, then a `result` with no turn and no
  token): the input tokens above stay flat across turns (each is ~100 more than a fresh process
  for the same prompt, and does not grow). A CLI that ever answers `/clear` with a model turn is
  noticed (`clearWorked`), and from then on the process is replaced after every turn instead.
- **Recycled anyway** after 20 turns or 15 minutes (`WARM_MAX_TURNS`, `WARM_MAX_AGE_MS`), checked
  when a turn ends; the replacement is started and cleared in the background, so no sentence
  waits for it. Killed after 10 minutes without a call (`WARM_IDLE_MS`) and at quit; a process
  whose stdin closes because SkynetOS died ends by itself.
- **Started before it is needed.** When the microphone opens for a sentence (the wake word or a
  follow-up window; `onTurn` in services/converse.ts), `prewarmVoiceModels` starts each process
  that is not up and could be asked (the planner when `plannerActive`, conversation when
  `converse.enabled`) and sends `/clear` at once, which also finishes the CLI's own start. Saying a
  sentence and the 1.1 s of quiet that ends it take about as long, so the first sentence pays
  little or nothing; a call that finds no process starts one and sends its message at once.
  Wired the same night: voice ON, voice restoring at boot and the JARVIS window opening all call
  `prewarmAllClaude`, and voice OFF calls `stopWarmClaude` (voice.ts, hologram-window.ts). A process
  left up by any other path goes after its 10 idle minutes.
- **Falls back to the one-shot call** (`oneShotClaude`, unchanged in what it runs), in the time left, whenever the warm
  process cannot answer: it died before answering, a call is already in flight on it, the prompt
  starts with "/" (it would run as a command), or this CLI rejects the stream arguments
  (`unknownOption`). Rejected arguments, or three deaths in a row, turn the warm process off for
  the rest of the run. A timeout kills the process, as it killed the one-shot call. Since 2026-11-13
  a one-shot child still running at quit is killed with the warm ones (`killOneShotClaude`,
  `test/headless-oneshot.test.ts`); before, it was left to end on its own when its stdin closed.
- **What it costs:** ~223 MB of memory per process while it is up (two while JARVIS is in use),
  and nothing on the plan: starting and clearing make no model call.
- **The timing log stays honest:** `modelAsked` and `modelAnswered` still bracket the whole call,
  so a wait for the previous turn's `/clear`, or for a process still starting, counts as model time.

**Kept on purpose.** The model is still asked for every unrecognised sentence (a remembered plan
skips it); the 1,100 ms end-of-speech silence is unchanged on the whisper backend (shortening it
cut William off in the first session; the opt-in `voicestudio` ASR backend ends at 600 ms, which is
its whole speed-up, and the connective extension is what stands between it and that cut-off); F5
still runs 32 steps.

**Endpointing (packages/shared/voice-capture.ts).**

| | Before | Now |
|---|---|---|
| End of speech (quiet that ends a sentence) | 700 ms (35 frames of 20 ms) | 1,100 ms (55 frames), `END_SILENCE_MS` |
| Longest sentence, wake and follow-up | 8 s | 20 s, `SENTENCE_MAX_MS` |
| Longest profile line / dictation take | 15 s | 15 s (unchanged) |
| Main's backstop per capture (`LISTEN_TIMEOUT_MS`) | 15 s (4 + 8 + 3) | 29.9 s: 4 s to begin + 20 s + 1.1 s + 1.8 s extension + 3 s (`listenTimeoutMs`; a follow-up adds its own silence budget) |
| A sentence stopped on a connective | cut there | continued once: 1.8 s more |
| End of speech on the `voicestudio` ASR backend (2026-11-11) | — | 600 ms (30 frames), `END_SILENCE_MS_STREAMING`, or VoiceStudio's own utterance final if it comes first (main sends the window `stop`) |
| What a wake capture starts with (2026-11-11) | nothing: its tracks opened after the wake fired (getUserMedia and an AudioContext, a few hundred ms) | the pre-roll ring: up to `voice.preRollMs` (3,000) heard before the wake, less JARVIS's own line and 350 ms after it; the floor from its oldest 200 ms; speech heard only there is not the sentence; `0` restores the column to the left |

**The pre-roll (2026-11-11, William: "scrub back when the capture started late").** Turns 4 and 5
that evening transcribed only "so": the capture window opened its microphone after the wake phrase
fired, he was already mid-sentence, and the floor (the first 200 ms) was his voice. Now, while voice
is on, the capture window keeps its tracks open and the last 3 s of 16 kHz audio in a ring in its
own memory (`createRing`; docs/07 § Voice says what it may and may not be). A capture starts on
those tracks at once, and a wake capture starts with the ring as HISTORY (`createSentenceCapture`,
`historyFrames` in the endpointer): the floor comes from the history's oldest 200 ms; a sentence
already under way is heard from its start; speech heard only in the history (the wake phrase and a
pause, a word before it) is dropped when its end silence comes, and the wait for speech is counted
from the first live frame. Whatever the recogniser writes before the wake phrase is cut
(`afterWakePhrase`), so the board never sees "Jarvis," or what he said before it. A pre-rolled transcript
with no wake phrase in it at all is heard again by whisper with the ring cut from the WAV
(`trimWavStart`; review 2026-11-12), since the ring's words cannot be told from the sentence. A follow-up window
takes no pre-roll (it opens 350 ms after JARVIS stops, on purpose); a continuation takes only what
was heard since its first half closed. When a transcript still looks heard from its middle (one
word that is not a whole command, or a lower-case start) and no pre-roll was in it, the log says
why (`cutOffSign`: the setting is 0, JARVIS was speaking, a follow-up, the ring was empty). The
ring's tracks report `standby`, which no light shows (`reportMic`, `micLit`, `listeningLight`).

**The connective extension.** whisper-server (whisper.cpp's `server`) answers a whole file at
`/inference`; it has no streaming partials, so on the whisper backend partial transcripts are not
posted and there is no interim text to watch (the `voicestudio` ASR backend posts VoiceStudio's,
§ Speech). Instead, when the CLOSED capture's transcript ends in "and", "then", "to",
"the", "with", "in", "on", "of", "a", "an", "for", "into", "my" or "that" (`endsInConnective`;
whisper's trailing full stop ignored; a whole command that merely ends on a particle or on "that",
"zoom in", "turn it on", "undo that", is not continued), and the transcript came back within 400 ms
of the close, the microphone reopens ONCE as part of the same sentence (the same door and turn; the
light comes back on; the strip shows GO ON · “open firefox and …”), for up to 1.8 s of silence and
what is left of the 20 s cap. What it hears is joined to the first half (`joinContinuation`); if he
says nothing more, the first half is the sentence. Transcription on this PC takes 118–153 ms, so
the 400 ms is normally met; when it is not, the sentence is taken as it is and the log says why.

## Slice 2: the planner (built 2026-09-27 as M13.3; not yet run against the desktop)

"Open my most recent project in After Effects", "put the stream chat on the portrait monitor", "do
the notepad test but in Word": sentences the rule grammar cannot express. With DESK on, they are
planned by a model, read back, and only then run by the same `runPlan` as a rule plan.

**The path.** The board's voice path (`src/renderer/ui/useVoice.ts`) resolves a sentence as before.
When the result is `unknown` (not understood, or an "open X" that named neither a node nor a
catalogue program, marked `plannable`), it first calls **`desktop:plan(sentence)`**, a new
user-only channel (the board, and the hologram window through `HOLOGRAM_ALLOWED`; never
`AGENT_METHODS` or `REMOTE_METHODS`; `test/planner.test.ts`, `test/jarvis-voice-contract.test.ts`).
A sentence typed into the hologram's text box takes the same path (`voice:typed` → `voice:heard`).
"Do the notepad test but in Word" no longer runs the saved action: a name with "but", "instead",
"except", "without" or "rather than" in it falls through to the planner (`actionIntent`).

Main (`src/main/services/planner.ts`, `planAndRun`) answers `handled: false` at once, and
conversation takes the sentence as before, unless all of these hold:

- `desktop.enabled` is true AND `desktop.planner` is not false (`plannerActive`). The planner
  setting defaults to TRUE, but a new install has `desktop.enabled: false`, so it never plans;
- the first word after the courtesy ("Jarvis", "please", "could you") is a desktop verb (`isPlannable`
  in `packages/shared/planner.ts`: open, launch, start, run, move, put, send, place, resize, click,
  press, type, write, switch, focus, bring, do, repeat, fill …). "Do you …" is a question, and
  close, quit, delete, shut down, restart, sign out and lock are never planned.

Then:

1. **The prompt** (`plannerPrompt`, pure, under 6,000 characters). Sections: RULES (the six step
   kinds with their JSON, at most 12 steps, the refused chords, no dialog, no closing, no shell, no
   coordinate, "if a step needs a decision, stop and ask"); WILLIAM SAID; MONITORS (spoken numbers,
   size, portrait or landscape, primary); WINDOWS (at most 15 since 2026-09-27, 25 before, from the helper's read-only
   `windows`, the one in front first, a sign-in window's title replaced by "(a sign-in window)");
   PROGRAMS (catalogue names, those sharing a word with the sentence first, then at most 20 others,
   alphabetical: `MAX_OTHER_PROGRAMS`; until 2026-09-27 the whole Start Menu filled the budget); SAVED ACTIONS (up to three TRAIN ACTION recordings chosen by word overlap with
   their name and description, as their `summary` lines, every coordinate scrubbed); RECENT PLANS
   (the last 10 lines of `planner.log.jsonl`, 20 before 2026-09-27, as sentence and step kinds only); ANSWER (`{"say":
   …, "steps": […], "ask": … or null}`, JSON only).
2. **The call** (`planDesktop`): headless Claude Code shaped exactly like `converse.ts`, on the
   planner's own warm process since 2026-11-11 (§ Where the time goes, the warm process): the
   prompt as one stream-json user message, the session cleared after every plan so no plan sees
   another (a one-shot `claude -p` with the prompt on stdin and `--output-format text` when the
   warm process cannot answer), `--strict-mcp-config` on an empty server set
   (`userData/planner-mcp.json`), `--permission-mode dontAsk`, every tool disallowed, model
   `desktop.plannerModel` (default the conversation model, Haiku), 30 s timeout. No screenshot:
   the model has no tools, so it cannot look at one; UI Automation names stand in for it.
3. **The parse** (`parsePlannerReply`): a bare object, one in a ```json fence, or the first
   balanced object in prose; missing fields default; anything else is "no plan".
4. **The rules** (`normalisePlan` in `packages/shared/desktop.ts`). Only these step kinds pass:
   `launch {app, monitor?, layout?}` (rewritten to the catalogue entry's exact name; never a shell,
   never a path), `focus {window}`, `place {window, monitor, layout?}` (move and resize by title),
   `uiaClick {window, control, type?}` (new: the control found BY NAME through the helper's
   `uiafind`, the replay's `element` tier, clicked at its centre; no coordinate fallback),
   `keys {text}` (at most 500 characters) or `keys {combo}` (never alt+f4, win+l, ctrl+alt+delete,
   ctrl+shift+esc, win, win+r, win+x, ctrl+w, ctrl+q, ctrl+f4, alt+space, or anything with the
   Windows key), and `wait {ms}` (clamped to 3,000); since 2026-11-11 also `url {bookmark}` for a
   catalogued bookmark or named site only (§ Desktop control → Bookmarks by voice). A `mouse`, `say`
   or unknown kind, a `url` outside the catalogue, a
   shell or interpreter (Terminal, PowerShell, Command Prompt, WSL, Python, IDLE, Git for Windows),
   the Run dialog, Control Panel or Administrative Tools (all on this PC's Start Menu), a control that answers a dialog or closes
   something (OK, Yes, Don't Save, Delete, Allow, Close, Sign in, Install …) or a sign-in window is
   dropped. **If anything was dropped, nothing runs** and JARVIS says the first reason; a plan of
   more than 12 steps is refused whole, never cut short.
5. **The read-back.** `ask` set: the question is spoken and nothing runs; once it has been said the
   turn is WAITING (§ One turn at a time), and only then may the follow-up open. Otherwise the `say`
   line is pushed to the hologram's state line and spoken from main through `say`; main waits for
   the speech service to go idle (`whenSpeechIdle`, fed by the sidecar's `done`), then 1.5 s more
   before a plan of several steps, 400 ms before a single step (`graceMs`, 2026-09-27)
   (the strip: THINKING · ABOUT TO ACT — ESC STOPS IT). A "stop", Esc or the DESK switch since the
   line began (`lastHaltRequest`), or a stop of the turn, cancels the run.
6. **The run.** `runPlan(plan)` with `source: 'planner'`: the same switch, twelve-step cap, halt and
   one-plan-at-a-time as a rule plan. At run time a `keys` step (any plan) refuses when the window
   in front is a sign-in window or a shell (`fgtitle`), and a `uiaClick` refuses in either. Success
   is not re-announced beyond "Done." after more than one step (the read-back said it); a failure or
   a halt is spoken. Each step shows in the strip as it runs (ACTING · 2 / 5 · FOCUS FIREFOX).
7. **The log.** One line per planned sentence in `%APPDATA%/SkynetOS/desktop/planner.log.jsonl`:
   `{at, sentence, say, ask, steps, dropped, tiers, ok, message, ms}`, where `tiers` is `element`
   for a control found by name, `ok`, or `failed: …` per step. Never in the repo.

**Settings** (`settings.json` → `desktop`): `planner` (default true; effective only with
`enabled`), `plannerModel` (default `claude-haiku-4-5-20251001`, as `converse.model`).

**Not done, on purpose.** No screenshot and no `--allowedTools Read` (the original design): the
planner has no tools at all, as conversation has none. No `url` step for the planner except a
catalogued bookmark or named site, by name (since 2026-11-11; before, none). No coordinate step. **No plan has run against the desktop**: the first one is
with William watching.

## Slice 3: training on actions (built 2026-09-26 as TRAIN ACTION; this section was the design)

**What was built, and where it differs.** The button is TRAIN ACTION at the bottom of the DESK
panel, visible only while DESK is on (William's ask), not a TRAIN tab. Press once: the light goes on
and the helper records; press again: a temporary save screen (name, description, the steps in
plain lines, SAVE or DISCARD). Saved actions appear in the ACTIONS panel with PLAY and can be run
by voice: "Jarvis, do the morning setup". Each click records its UI Automation target (process,
window title, control name and type, position relative to the control), so a replay finds the
control by name today even when the window, a taskbar button or a bookmark has moved, and falls
back to window-relative and then screen coordinates, logging which tier it used. The recorder
pauses itself over sign-in windows. No screenshots are taken at clicks (the UIA target replaced
them). Rules in docs/07 § JARVIS Voice. Types `packages/shared/actions.ts`; service
`services/action-recorder.ts`; the helper's `record`, `recstatus`, `uiafind`, `wheel`, `fgtitle`
ops in `packages/shared/desktop.ts`. The "intelligence" that adapts a recording to a new
situation beyond those tiers is still the planner (slice 2): a recording is its worked example.

The original design, for the record:

The TRAIN panel's second tab: type or dictate a command, press RECORD, do it by hand, press STOP.

- The recorder is the desktop helper in a **watch** mode: it polls the cursor, the mouse buttons
  (`GetAsyncKeyState` transitions), the foreground window's title and process, and takes a
  screenshot at each click. Keystrokes are recorded as key names and typed text **only while the
  RECORD light is on**, and the recording is written to `userData/desktop/recordings/<id>.json`
  with its screenshots, never into the repo and never into a prompt without the command it belongs
  to. A recording is a worked example for slice 2, not a macro to replay: the planner reads it and
  writes steps for today's layout.
- Recording is user-only (`desktop:record`), refused while a plan runs, and the light is in the
  hologram window the whole time. There is no way to start it from a sentence.

---

### Teach by voice (built 2026-11-12; William, 2026-11-11: "JARVIS, I want to teach you X")

The bracket over TRAIN ACTION, so a lesson never needs the window's button or its save screen.

- **Start.** "Teach you to set up the stream", "I want to teach you how to export the mix", "watch me
  open OBS", "learn this as morning setup" (`packages/shared/intent.ts`, a `train-action` control
  carrying `name`). Main starts the same recording the button does (`services/teach.ts` →
  `startRecording`), and says: *Watching. Show me how to set up the stream, then say "that's it".*
  The caption reads LEARNING SET UP THE STREAM; the button's light is on.
- **End.** "That's it", "I'm done", "done teaching", "stop watching" and the old stop phrases. The
  recording is saved at once under the name (`uniqueActionName`: a taken name becomes "name 2",
  nothing is replaced), then read back in words: *Saved as Stream setup, 5 steps: click Start
  Streaming in obs64, press control s, type hello from jarvis, double-click a listitem in explorer,
  and one more. Shall I do it back?* (`packages/shared/teach.ts`, at most `SPOKEN_STEPS` steps said).
  Nothing but mouse movement: *I saw nothing but the mouse move, so there is nothing to keep.*
- **The answer.** The question is held exactly as "which bookmark?" is (`services/phrasebook.ts`
  `askToReplay`): only the very next turn may answer, within `PENDING_CHOICE_MS`. "Yes" replays it
  through `runSavedAction` (the desktop switch, the halt, the caps, the sign-in pause: docs/07);
  "no" keeps it saved; any other sentence is a new request and the question lapses.
- **Remembered.** The name and the sentence that started the lesson become phrasebook pairs of the
  new `action` kind pointing at the recording id, so "set up the stream" finds it next time without
  "do the … action". A "that's it" with nothing recording answers *I am not recording anything.*
- **What is not here.** No summary by the model (the read-back is the recorder's own step list), no
  merging of several lessons, no branches. The window's TRAIN ACTION button, its save screen and
  DISCARD are untouched: a `train-action` control without a name still goes to the window.

Tests: `test/teach.test.ts` (the read-back, the name, the phrasebook kind), `test/intent.test.ts`
(the phrases). Nothing is run against a real recording here; the first lesson is William's, watched.


## What William does to see it

1. Restart SkynetOS (`npm run boot`). Everything above is main-process.
2. `L` → System: **JARVIS Voice window** on. The square appears bottom-right. (Or set
   `hologram.enabled` in settings.json.)
3. In the window: MIC on (the existing voice engine starts; VOICE … then READY). SPEECH is on by
   default and speaks with David until an en-GB voice is installed.
4. Type `open firefox on one` in the box and press Enter, with DESKTOP still off: it is refused in
   words and speech. Then DESKTOP on, and again: Firefox opens on the primary display, filled, and
   JARVIS says so.
5. Say "Jarvis, open after effects on one and firefox on two."
6. TRAIN → VOICE PROFILE: a name, CREATE, read the line, RECORD, PLAY.

## The globe (built 2026-09-26; William: "a sentient 3D hologram globe, like Tony Stark's")

The window is 480 px (full monitor height in DESK mode; since 2026-09-27 `hologram.desk` remembers
DESK across starts, written by the same user-only `hologram:setDesk`, so a window left on monitor
one at full height comes back there) and the sphere is a hand-written WebGL2
renderer under `src/renderer/hologram/`: a gridded short-depth globe that never stops turning,
wisps as particle trails, the ordered dither kept as a post pass so it is still the same blue orb,
sharper. It listens to two streams of numbers: `speech:levels` while JARVIS speaks (eight
frequency bands bend the grid sideways, band by latitude; loudness stretches it vertically) and
`voice:levels` while the microphone is open. LISTENING is no longer crescents: the whole picture
brightens over 180 ms with a halo and falls back over 400 ms, so the microphone's state is never
in doubt. WARMING THE VOICE shows while the synthesis model loads after boot.

Around it orbit the things Claude Code has touched lately, as their own icons, and every file,
folder and program has a permanent home on the globe: a coordinate from a hash of its path
(`packages/shared/globe-atlas.ts`), remembered in `userData/globe-atlas.json` so it never moves.
The activity feed (`services/activity-feed.ts`) tails every Claude Code transcript on this machine
and decides what deserves the centre: a write beats a read, a document beats a folder, a focus
holds for at least 2.5 s and at most 12 s, a burst of forty reads shows four and drops the rest.
The globe turns to the chosen item's pin, a tendril pulls the item in from its orbit, and it
"maximises": a document as a tall sheet of paper that
scrolls itself, code as a small terminal that types the change with a slight rove so it never
flickers, a model as a crude wireframe, a folder as a grid. The next item sends it back. Contracts:
`packages/shared/holo-scene.ts`; content builders `holo-content.ts`.

Every control has an id and a sentence (`packages/shared/hologram-control.ts`, docs § Voice
commands in intent.ts): "go to the train panel", "open the profiles dropdown", "turn off
talkback", "close yourself", "shut yourself down" (the program, never the machine; a sentence that
names the computer is refused), "stop" in its variants, "take dictation" (also `Ctrl+Alt+D`), "do
the morning setup". CLOSE (✕) closes the window and voice keeps running; shutdown closes it and
turns voice off.

**The session picker (built 2026-09-27).** The feed remembers every session that writes a line,
with its cwd. Under the caption sits the focus's session label (`SkynetOS · 4a2cf476`, the cwd's
last folder and the id's first eight characters); when more than one session has written in the
last ten minutes it becomes a dropdown (`data-control="dropdown-sessions"`, "open the sessions
dropdown"): ALL first, then each session, most recent first. Choosing one calls the user-only
`hologram:setSessionFilter(id | null)`; the feed then offers the scheduler only that session's
accesses, drops a focus or queued access from any other, and keeps in the orbit only what that
session touched, so the orbit and the focus come from it alone. The scene carries `sessions` and
`filter`; a filtered session stays in the list after it goes quiet, so ALL is always one step
away. Nothing is tailed less; the filter narrows the view. Pure rules in
`packages/shared/holo-sessions.ts`, tested in `test/holo-sessions.test.ts`.

**The audio reaction (built 2026-11-11; seen so far only in an offscreen test render).** William: "a
more stylish, more advanced audio reaction system", from the best open-source assistant orbs
(described and re-implemented, not copied). `packages/shared/holo-reaction.ts` (pure,
`test/holo-reaction.test.ts`) folds the mood into six reaction states, each with a motion envelope:
idle a slow breathe at intensity ~0.3; listening oscillating 0.5–0.8 at speed 2.5; thinking (and
heard) a fast low pulse 0.25–0.5 at speed 4; speaking 0.3 + 0.7 × the voice's volume, at once;
acting a quicker pulse; a fault still. Each input has an activity envelope (rise and fall ms, a
response exponent), and its bands a per-band attack/release smoother (release k 0.12 bass, 0.08
mids, 0.06 highs at 60 fps, frame-rate free; attack three times that). The two inputs pull opposite
ways. The microphone draws the orb IN: the globe's latitude bands go negative, the post pass shows an
inward rim broken into inward spikes, the wisps are pulled in, the spectrum ticks point in and the
pulse rings travel in. JARVIS's own voice pushes it OUT: bands out, an outward corona twisted into a
spiral, wisps twisted and pushed, ticks out. Bass sets the radius (through the bands and rms, never
the globe's `scale`, which also places the moons), mids drive turbulence (a 3D simplex ripple), highs
a crackle on the lit lines, overall energy the HUD's reach. The wisps spawn with energy: about two in
three at rest, all of them with a voice. Around the orb, drawn into the intensity target so they
dither into the same blues (`src/renderer/hologram/hud.ts`, `test/hud.test.ts`): a faint spectrum
ring (a tick per latitude's band), three dashed pulse rings, and an oscilloscope ribbon under the
orb. Brightness is capped at 1.42 (LISTENING was 1.35), so the full brightening is the one he knows,
and the HUD and the bloom give way to the LISTENING halo. Reduced motion flattens every envelope to
one gentle breathe, holds the pulse rings and the ribbon's drift, drops turbulence and the crackle,
and moves the surface at a third of the travel. Measured: the HUD's three layers 0.01–0.07 ms of CPU
a frame, the wisps 0.27 ms with every one out; the whole frame p95 under 1 ms in a 480 px offscreen
render.

**The mapped drive, moons, trails and tendrils (built 2026-11-11; first seen by William the same
day, before the turn and the tendrils were wired).** The globe is a map, and it turns to show where a
file lives: when a focus arrives, the orientation eases the short way round (600 ms, ease-in-out)
until that pin faces the viewer, rolled so north still leans up as it does at rest; it holds while
the item is focused, travels pin to pin as the focus moves, and when nothing is focused the pole
rights itself and the idle spin eases back in (1.1 s). The renderer still supplies the idle spin;
`globe.ts` (`Facing`, quaternions in `gl.ts`) turns it, and everything that orbits rides the turned
orientation: wisps, icons, moons and trails, like a camera flying round a world. As the turn settles,
a tendril of the orb's light (a ribbon of 36 segments with a slow wobble, additive into the intensity
pass so it dithers into the same blues) reaches from the pin out to the item on its orbit, then pulls
it in to the centre along a path that swings round the globe, never through it; the panel opens
250 ms after it lands. Sent back, the item is pushed out to its orbit and the tendril draws back into
the surface. **Moons:** four small spheres of the same material (grid, points, the glass disc, lit
from the disc's upper-left key light) on slow inclined orbits about 1.5 globe radii out hold the
files that do not belong on the terrain, by path (`moonOf` in `globe-atlas.ts`, first rule wins):
build output and dependencies (`node_modules`, `dist`, `out`, `build`, `release` …), downloads
(the profile's Downloads, a drive-root DOWNLOADS or TORRENTS), the streaming rig (OBS, Streamer.bot,
StreamFX, Twitch, a folder named `Stream`), and media (the profile's Videos, Music and Pictures,
`01_PROJECTS`, `RAW FOOTAGE`, `FILM ASSETS`, `PROJECT EXPORTS`). The feed sets `HoloItem.moon`; the
item's latitude and longitude are read on its moon, and its icon rides a small orbit round it.
Focusing one stops that moon on its orbit, turns its pin to the viewer and turns the globe to bring
the moon to the front left, clear of the panel. **Trails:** every orbiting item and every moon
leaves a dashed trail along the path it has actually travelled: a short arc when it is fresh (or
just back from the centre), growing to 270° and holding there as the oldest dashes fade over the
next 50°; reduced motion keeps the trail and cuts it at 270° with no fade. **Near and far:** the
globe hides what passes behind it (a sight-line test from the eye the perspective implies, the same
on the CPU and in the shaders, leaving a faint ghost through the glass); icons are drawn far to
near, the far side smaller, dimmer and greyer, the near side larger and brighter with a blue rim;
trails are thinner and dimmer on the far side; a moon's rim brightens as it comes round. Pure parts
in `test/hologram-globe.test.ts` and `test/globe-atlas.test.ts`. Nothing new is read or written: the
moon is a function of the path, like the pin.

**The link on the globe (built 2026-12-05; NOT YET SEEN ON A SCREEN: it has passed the typecheck
and its unit tests, and nothing of it has been drawn on a GPU or looked at).** docs/15-LINK.md pairs
two machines: the PC is the primary, the laptop the satellite. Main tells this window what to draw
with `hologram:link` (a `LinkView`, read through `parseLinkView`; a payload that does not read is a
solo machine). A solo machine, which is the default, is drawn exactly as before: no new body, no new
light, no new element, one null check a frame (held call for call against a recording WebGL in
`test/hologram-link.test.ts`). **On the PC** the centre stays the globe and the laptop is one more
moon, the largest: 0.2 of the globe's radius where the four are 0.10 to 0.12, 1.41 radii out on its
own inclined orbit, a lap every 105 seconds, with its own track, through the same disc, grid and
points as the others and held to the same window limit (`moonExtent`). **On the laptop** this
machine is the moon: the centre wears the moons' 30 degree grid on the same surface, so pins, the
land and the Workbench are where they were (the 15 degree grid comes back as the Workbench's camera
goes in, because the wall inside is read on it), and the other body is the PC, 0.26 of a radius at
1.35 radii, drawn with the globe's dense grid so it reads as the main globe seen from its moon. One
small line under the session readout says `<NAME> · THE MOON`. **The ribbon** is light between the
two facing surfaces, written into the same pass as the trails and tendrils, so it dithers into the
same blues. Linked: whole and steady, with a pulse crossing every 1.6 seconds the way work is moving
(out, in, or one each way), or a slow breathing when nothing is moving. Linked to a SkynetOS older
than the link: whole, dimmer, never pulsing. Dialling: dashes marching out from the centre. Offline
or refused: the other body is a ghost at 0.3 of its light and the ribbon is a short stub that
trails off; never paired: a ghost and no ribbon at all. A link that is not there is never drawn as
one. Reduced motion: nothing travels, marches or breathes, and the state still reads as whole,
dashed, a stub or nothing. The peer's CPU, when it was read, brightens its body by up to a fifth;
nothing else is driven by it. **The label** beside the other body is `peerLine` (`WF_LAPTOPMAIN ·
LINKED · CPU 12%`; no machine's name in stream mode), placed each frame in whole pixels on the
body's outer side, off the corner readouts and the caption's first rising line, and never on the
centre panel while something is at the centre (with no clear place it is hidden, which in the
default 480 window is whenever a panel is open). Inside the Workbench the body, its track, its
ribbon and its label go with the rest of the orbit; the orbit layer is not told about it. No buffer
or program is made for any of this (both grids already existed), so a role that changes while the
window is open has nothing to free. Every decision is pure, in `packages/shared/link-globe.ts`
(`LINK_MOON`, `LINK_GLOBE`, `linkRibbon`, `linkSpan`, `placeLabel`); `globe.ts` draws it
(`setLink`, `pushLink`, `peerAnchor`), `HologramApp.tsx` places the words (`LinkLabel`). The 2D
fallback draws none of it.

**Frame-time readout (built 2026-09-27).** `Ctrl+Shift+P` in the window, or `SKYNET_PERF=1`
(which adds `perf=1` to the window's URL), shows a tiny monospace line in the top-left corner: fps,
frame ms p50/p95 over the last two seconds, and how many content repaints the 8 ms budget skipped
(`renderer.ts` `stats().window`, `packages/shared/frame-stats.ts`). Off by default. The render loop
stops requesting frames while the window is minimised or hidden (`document.hidden`; the window
keeps Electron's background throttling) and restarts on `visibilitychange`; the caption tick
skips its work while hidden too.

**The orb (2026-11-11; seen so far only in an offscreen test render).** docs/12 Part C's recipe
("The orb"), on top of everything above: the globe's own surface lives. The grid is lines and
points, not a triangle mesh, so the vertex shader moves exactly those vertices (the grid's line
ends, its intersections, the pins) along their own normal: 3D simplex noise (the lattice and hash
of `simplex3`) sampled on the sphere in the globe's frame, so the lobes ride the map as it turns.
Big lobes whose height is the state's base × (0.5 + the reaction's intensity) plus 0.045 × the
bass (the radius breathing, lobe by lobe); a finer octave at 0.028 × the reaction's turbulence
(the mids, and THINKING's churn), which also speeds the flow; a fast shimmer at 0.012 × its
flicker (the highs). The field flows with the state's speed (idle 0.11 units a second, THINKING
0.88), so a fault holds still. The two inputs pull opposite ways: JARVIS's voice twists the field
about the pole (spirals) and turns every bump outward; the microphone turns every bump inward,
draws the silhouette in by up to 5% of the radius, and dims the rim by up to 60%. The Fresnel rim
is in the globe's fragment shader: the grid's own lines and points are multiplied by
1 + rim × (1 − |n·v|)^2.5, brightest where the sphere is seen edge on; rim 0.35 idle, 0.9
LISTENING, 0.45 THINKING pulsing ±60% with the reaction's once-a-second beat, 0.3 SPEAKING plus
0.75 × JARVIS's volume (the reaction's 45 ms rise, nothing slower on top), 0.5 ACTING ±30%, 0.3
and steady on a fault. Its colour is the palette's: post.ts dithers the extra light onto the
higher blues, nothing is blurred. The moons, the wisps and the centre's wireframe are neither
displaced nor rimmed; pins and tendril roots follow the surface (`distortSurface` runs the same
displacement on the CPU; GPU and CPU agreed to 1.2e-5 of the radius in the offscreen check). Every
number is in one place, `packages/shared/orb.ts` (`ORB_LOOKS` per state, `ORB_AUDIO`, `ORB_FIELD`,
`ORB_BLEND`: a livelier look rises in 180 ms, a calmer one settles over 400), with `orbTable()`
laying them beside the reaction's intensity and speed, pinned in `test/orb.test.ts`. Reduced
motion: the lobes and the rim's pulse at a third, no twist, no turbulence octave, no shimmer. Every
length is a fraction of the radius, so a 480 px square and a 720 × 1280 portrait monitor move
alike. Cost: the same draws, three more uniforms, three noise samples per grid vertex (about 3,600),
no allocation per frame. The globe reads the reaction frame from `GlobeUniforms.reaction`, or, left
out (as renderer.ts does today), from `lastReactionFrame()`, the frame the renderer stepped just
before `use`. HEARD looks like THINKING: the mood folds the two together.

**The Workbench (phase 1 built 2026-11-30; seen so far only in stills from a window that was never
shown).** The globe is now a place: **GLOBE** beside the text box, **F11**, or "go inside" fills one
display with this window and takes a real camera in through the surface, to the inside of the
sphere, where a drag, the arrows or a hand turn it, the wheel resizes it, and a ray picks out a
pin; "step out" or **Escape** (the stop first, as always) comes back. At rest outside the orb above
is drawn exactly as it was, byte for byte. The camera, the engine rules, the fullscreen layout and
its measured frame budget, the control table, what happens when it cannot, and everything in the
vision that is NOT built yet are in **docs/14-WORKBENCH.md**. Its one channel,
`hologram:setWorkbench`, is user-only and lays out this window; `btn-workbench` is one more control
a sentence can press.

## Reaching into windows, the board, and a terminal (built 2026-09-27; not yet run against the desktop)

William: "Jarvis, hit play on the video in my firefox browser … intelligently use my mouse to
select the firefox window, then hit spacebar." Four asks, one section: reach into a named window
without the model, dictate into a named Claude Code terminal with JARVIS beside it, drive the
board by voice across every room, and remember a planned action so the model is asked once.

### Reaching into a window: four rule sentences, no model

`parseReachCommand` in `packages/shared/desktop.ts`, reached from `resolveIntent` before the
older desktop rules. Each sentence becomes exactly two steps: `focus {window, focusByPointer:
true}`, then the action, and nothing else. The window is matched at RUN time, so no catalogue is
needed.

| Said | Steps after the focus | Reply |
|---|---|---|
| `press\|hit <key or phrase> in <app>` | `keys {combo}`: play / pause / play pause / resume → space, mute → m, fullscreen → f, next / skip → shift+n, back → alt+left, forward → alt+right, refresh / reload → f5, or any spoken key or chord ("space bar", "control shift t", "f five", "page down") that `plannerChord` passes | "Play in Firefox." |
| `press <control name> in <app>` (not a key) | `uiaClick {window: foreground, control}` | "Subscribe pressed in Firefox." |
| `scroll (up\|down) [a bit\|a lot\|<n> times] in <app>` | `scroll {direction, notches}` (5 by default, 1 to 20; the new wheel step, 120 per notch, at the pointer) | "Scrolled down in Firefox." |
| `click <control> in <app>` | `uiaClick {window: foreground, control}`: UI Automation by name, now case-insensitive (`PropertyConditionFlags.IgnoreCase`) | "Subscribe pressed in Firefox." |
| `type\|write <text> in(to) <app>` | `keys {text}`, the text as whisper wrote it, case and punctuation kept, at most 500 characters | "Typed it into Notepad." |

`<app>` (`windowTarget`, then `pickWindow` over the helper's read-only `windows` list): a process
name or its alias ("firefox", "notepad", "word" → WINWORD, "edge" → msedge), a title token (a
chip's "JARVIS-TQR", or its designator "U1"), "my browser" (the default browser's process: the
catalogue's first browser, through its shortcut), or "the terminal" (Windows Terminal, cmd,
PowerShell). An exact process beats a title that mentions the name; among equals, Windows'
Z-order wins, so the most recently active window is taken. SkynetOS's own windows and slivers
under 200×120 are never picked.

**The pointer (`focusByPointer`, `bringForward` in services/desktop.ts).** The pointer travels
visibly to the window's centre (the `mouse` op, `desktop.mouseTravelMs`), the window is restored
if minimised and brought forward (`focus`), and when Windows refuses the foreground (its
foreground lock), the pointer clicks the title bar at `titleBarPoint`: 10 DIPs down, 200 DIPs left
of the right edge, which clears the window buttons and a browser's tab-list button; then it
returns to the centre so a wheel step scrolls the page. Only the existing `mouse`, `click` and
`focus` ops; nothing new in the helper.

**Refused, in words.** A chord `plannerChord` refuses (alt+f4, ctrl+w, ctrl+q, the Windows key,
win+r …); a control that answers a dialog or closes something (OK, Delete, Don't Save, Close, Sign
in …); a sign-in window, by the spoken target or by the title found; typing into a shell ("the
terminal", PowerShell, Command Prompt), here by name and again at run time by process. A press or
scroll into a shell is still refused at run time by the `keys` step's existing rule.

### Dictating into a chip's terminal, side by side

- **The split** (`src/main/services/window-split.ts`, `hologram:split`, user-only):
  "split screen with JARVIS-TQR", "put JARVIS-TQR on monitor one and sit beside it", "sit beside
  JARVIS-TQR". The chip's terminal is found by title (session windows are titled "SkynetOS -
  <designator> - <name>" by launch-script.ts; a session title wins among equals) and placed on
  monitor one's left 62% at full work-area height; the JARVIS window takes the remaining width on
  the right (`splitBounds`, whole DIPs, no gap). This is the SPLIT layout in hologram-window.ts,
  distinct from DESK: it writes nothing to settings, so `hologram.desk` and `hologram.size` keep
  what they held, and "leave split screen" (or DESK on or off) goes back to them. The terminal
  also becomes the dictation target. Needs `desktop.enabled`.
- **The dictation target** (`src/main/services/dictate-target.ts`, `dictate:setTarget`,
  user-only): "transcribe into JARVIS-TQR", "dictate to JARVIS-TQR", "type this into JARVIS-TQR"
  set `{title, process, hwnd}` and start dictation. Before each take is typed, `aimDictation`
  brings THAT window forward (no pointer travel; a title-bar click only if Windows refuses), then
  the existing SendKeys path types. "Send it" / "enter" / "press enter" presses Enter there (with
  no target, "send it" is the JARVIS window's SEND button, as before). "Stop transcribing" clears
  the target and stops dictation. If the window has closed, JARVIS says so, clears the target,
  and that take is typed nowhere. Never a sign-in window; never a bare shell (a dictated line and
  Enter would run): a shell process is accepted only when its title is a SkynetOS session's,
  whose prompt is Claude Code's. Needs `desktop.enabled`. Per app run: nothing is written.

### The board by voice, on every board

`packages/shared/board-voice.ts` (pure matching), `src/renderer/ui/boardVoice.ts` (the index,
the walk, the one pending write), actOnIntent's `board` case. The index is every node on every
board, read the way the command palette reads it (`board:load`, `board:loadRoom`), cached 15 s.
A name is looked for in the room on screen first, then on every board, where only a whole-word
match counts; two equal fits are asked about: "Which one: TIMESERVED JAR in STORYOS, or TIMESERVED
NOTES in DEDUCTIONOS?"

| Said | Does | Refuses |
|---|---|---|
| "go to <room>", "open the <room> room", "go to the mainboard" | walks up to the root and down the room path (ascend, descend) | a room it cannot find is said; two equal rooms are asked about |
| "go back", "up" (inside a room) | ascend | at the root, "go back" is still the JARVIS window's main panel |
| "select <node>" | goes to its board, selects it, brings it into view | |
| "open <node>" | goes there and opens it as a click does (`openNode` → `node:open` as the user); a launch outside the rules still raises its confirmation on screen, and voice never answers it | an "open" that names nothing anywhere still goes to the planner |
| "inspect <node>", "show me <node>" | select, which opens the inspector, and bring it into view | |
| "zoom to <node>" | the same, by name | |
| "rename <node> to <text>" | READ BACK: "Renaming M4 TIMESERVED JAR in STORYOS to TimeServed 1.3. Go?" and waits | the text is what whisper wrote, case kept, at most 80 characters |
| "set <node>'s notes to <text>", "set the notes on <node> to <text>" | READ BACK: "Setting …'s notes to "…". Go?" and waits | at most 2,000 characters |
| "go", "yes", "do it" / "no", "cancel" | while a read-back waits (45 s): applies it through `command:apply` with actor `user`, or drops it. "Stop" drops it too | with nothing waiting, "yes" is conversation and "cancel" is stop |
| "move <node> to <room>" | nothing | refused in words: the bus has no command that moves a node between boards |
| "delete / remove / get rid of / erase / unapprove <node>" | nothing | "I don't delete by voice." |

The read-back "go" is its own path. It applies only what `boardWrite` built, a `node.update` of
`name` or `notes`; `boardWrite` returns nothing for a DESTRUCTIVE command, the renderer checks
`isDestructive` again before holding the edit and again before sending it, and nothing in this
path calls `command:confirmDestructive`. actOnIntent's refusal of `confirm` intents is unchanged:
that is the deletion dialog, and a microphone is still not a hand on it. Typed or gestured
("rename" with actor `user` or `gesture`), the old immediate rename is unchanged; a nudge ("move
the stalker left two") and a wire ("connect …") by voice are still immediate and undoable.

### Action memory

`packages/shared/action-memory.ts` (the key and the list), `src/main/services/action-memory.ts`
(the file and the run). After a PLANNER plan runs to completion, `rememberPlan` keeps `{key,
sentence, steps, windows, at, successes}` in `%APPDATA%/SkynetOS/desktop/action-memory.json`,
never the repo, at most 200 entries, the least recently run dropped first. The key
(`memoryKey`) is the sentence lower-cased, punctuation gone, the wake word and courtesy in front
("Jarvis", "hey Jarvis", "could you", "please", "I'd like you to") and at the end ("please",
"thanks", "for me") dropped, "please" / "um" / "uh" dropped anywhere; nothing is stemmed or
reordered. The next time a key matches, `recallPlan` re-checks the remembered plan with
`normalisePlan` against today's catalogue (a plan that no longer passes is forgotten and the model
is asked) and hands it to the planner in place of the model's answer, with "Same as last time." as
its read-back line: the same speech, pause ("stop" or Esc cancels), turn, switch, cap and halt as
any plan. A failure forgets it (`forgetPlan`).

**Wired (2026-09-27)** in services/planner.ts `planAndRun`: `recallPlan(heard)` first (the strip
shows THINKING · REMEMBERED — SAME AS LAST TIME), else `planDesktop(heard)`; after `runPlan`,
`rememberPlan(heard, plan)` on success, `forgetPlan(heard)` otherwise (a halt included).

## Gesture control (the GESTURE panel and its indicator; built 2026-11-29, not yet seen on a screen)

Gesture control of the Windows desktop is **docs/13-GESTURE.md**, which is normative: the camera,
the watch, the machine, the injector, the Safety table. This section is only what this window shows
of it and what a sentence may ask. Main publishes one `GestureOsStatus` on `gestureOs:state`
(`packages/shared/gesture-os-status.ts`); this window draws it and decides nothing.

**Not seen.** Every word and every state below is held by tests that open no window
(`test/gesture-os-words.test.ts`, `test/gesture-panel.test.ts`, `test/intent-gesture.test.ts`,
`test/hologram-controls.test.ts`, `test/hologram-css.test.ts`). How it looks at 480 px, whether the
amber reads from across the desk, and the panel against a real camera have been seen by nobody. The
nearest thing to a look: on 2026-11-29 thirteen states were rendered offscreen to PNG from the real
components and the real stylesheet, as static markup with no app, no bridge and no camera, at 480
and 320 px (the row is 60 px, the bar 30, nothing overflows, DICT with its light fits by 2 px). That
found a system-grey scrollbar in the panel, since drawn from the palette. It is not the live window.

- **The words are one pure file**, `packages/shared/gesture-os-words.ts`: every `GestureOsPhase`,
  every `IndicatorState` with every `IndicatorReason`, and every check line has a label, one line
  in plain words and a tone; a state added to the contract fails the typecheck and the test until
  it has them (`confirmation-open` did exactly that the day this was written). `present / keyboard`
  reads HANDS SEEN, "over the keyboard, typing never clicks". The machine's `asleep` reads ARMED,
  "nobody at the desk; a hand offered to the camera takes the pointer": the word "asleep" seen from
  across a desk would say "safe". Every reason fits two rows of 40 letters, the 320 px window. When
  the status disagrees with itself, the warning wins: a hand that has the pointer is shown as having
  it whatever the phase says.
- **The indicator** (`GestureIndicator.tsx`) is one more fixed row, 60 chrome px, directly under the
  control bar, on screen exactly while the switch is on. It sits there because the panels cover
  the stage and a long caption rises over its foot, and this row must be covered by neither. The
  globe is re-measured when the switch moves (a person's act) and never because a hand came or
  went. It answers one question, can a hand in the air move the mouse right now, three ways at
  once: the frame and accent are the warn LED's amber while it can (the colour DESK wears while
  the computer can be moved), blue while it cannot, the fault LED's red while it will not until a
  person acts; the lamp is a ring when armed, a core while a hand has the pointer, a full block
  while a button is held, bars, a cross, a bar or dots otherwise (a shape per meaning, so it does
  not rest on colour); the word is 22 px. Under it, the reason, two lines. L, R and CTRL light
  white-hot while the injector reports them held. The GEST button in the bar is amber on the same
  condition.
- **Nothing on that row is timed.** No transition, no animation, no loop: a colour changes on the
  frame the status changes; the aperture trace gains one column per reading main sends and stands
  still when none arrives; the ring fills in eighths by a measured right-click dwell. Its tones are
  tokens from the raw ramps and the LEDs (`--gt-*`), not the roles, so a fault mood cannot turn
  PAUSED amber. No new colour.
- **The panel** (`GesturePanel.tsx`, GEST in the bar, between DESK and TRAIN): the switch; what main
  last said; what is missing, a state per fault code (below), and what the status shows that no
  code covers (the daemon, with `npm run
  gesture:install`; the camera; the injector; SkynetOS running elevated); ARM, PAUSE, CHECK,
  and RE-ARM while the emergency stop is latched; the ten check lines, always ten, filling in as
  measured, each with its figure and a failing one with its instruction; the live figures (camera,
  frames, model and where it runs, main's decide time, the watch or CAMERA ONLY, the injector,
  the stop key). A pass that arrives with no figure is drawn as a question and counted as not
  passed. A number that is not a number prints as `?`. A daemon on its synthetic source is shown
  as NOT YOUR HANDS.
- **The switch and RE-ARM take a hand** (docs/13 S5, S3), three ways: neither has an id in
  `HOLOGRAM_CONTROLS`; neither carries a `data-control` attribute (they carry `data-hands-only`); and
  both act only on a click the browser vouches for (`isTrusted`: a mouse button, or Enter or Space
  on the focused control), so the scripted click a spoken "press" makes is refused in words.
  `gestureOs:setEnabled` and `gestureOs:rearm` are spelled in one renderer file and called from one
  place each. Every other control is a real button: Tab reaches it, Enter or Space presses it, Esc
  closes the panel.
- **By voice** (`gestureIntent` in `packages/shared/intent.ts`): "Jarvis, gesture mode", "hands on"
  ask to ARM; "pause gestures", "hands off" PAUSE; "gesture check" runs the systems check and he
  says "All ten pass." or reads the failing line. They become `{ op: 'gesture', request }`, carried
  out by `carryOutGestureVoice` against the status as it is, so the reply is what happened: with
  the switch off, "Gesture control is switched off. The switch is in the GESTURE panel.", and main
  is asked nothing. No sentence moves the switch ("turn on gesture control" is a request to arm;
  one that names the switch is refused: "The gesture switch is yours to press."), and none
  re-arms: "I can't re-arm that. Use the RE-ARM button." "Turn off gestures" pauses, and he says
  the camera is still on.
- **After the security review (2026-11-29), four things changed on this side.**
  1. **A sentence does not arm.** "Gesture mode" from a loudspeaker armed a paused system. A
     sentence now only asks: `gestureOs:resume` called with nothing opens main's ten-second wait
     (`code: 'show-hand'`, the indicator reads OPEN CLOSE OPEN with a palm in its lamp, OPEN TWICE
     where the window is narrow, the phase stays PAUSED) and he says the motion to make, in main's
     own words: "Open your hand, close it, open it again." **Since 2026-11-30 the signal is that
     motion, not a still palm** (a photograph is a still palm, and so is a hand at rest;
     `packages/shared/gesture-os-show-hand.ts`): one hand opens, closes and opens again, palm to
     the screen, and it arms. Every string of the state says the motion and none says to hold a
     hand up or still (`REASON_WORDS`, `SWITCH_WORDS.showHand`, `GESTURE_SAY.showHand`; the tests
     hold them to it, and hold `GESTURE_SAY.showHand` to main's `SAY_SHOW_HAND`). With no such
     motion, main's pushed status says "I didn't see your hand." and the window that asked speaks
     that line (`handWaitLine`). **Asking is rationed: three asks a minute.** The fourth is refused
     (`code: 'asked-too-often'`, `ArmResult` `capped`): nothing arms, no wait opens, and he says
     "I've asked three times this minute. Use the ARM button."; if the code is ever missing, main's
     own sentence is said instead. Main's status carries no progress through the motion, so the
     lamp's ring stays empty during the wait. Only the literal `'hand'` arms at once, and only two places pass
     it: the ARM button for a click the browser vouches for (a scripted click on ARM is passed on
     as a sentence), and the palette's entry, a key press in the board window.
  2. **The stop key only latches.** Every word that said pressing it again clears the stop was
     false and is gone, the spoken refusal included (it named "the key"). Only RE-ARM clears it,
     and main takes a re-arm only within a second of a hand's own movement of the real mouse: the
     control says "Move the mouse, then press RE-ARM", and so does a refusal.
  3. **The belt.** The refusals matched whole utterances, so "press the re-arm button on the
     Jarvis window" matched none, came out not understood, and reached the desktop planner. Now
     `gestureBelt` runs before every other rule: a sentence that names re-arming, or the gesture
     switch (by its word, its label or its setting) with a word for operating it, anywhere in it,
     is refused as understood and not plannable. "Click the ARM button" is read as a sentence
     asking to arm. Main's desktop helper refusing SkynetOS's own windows is the real lock.
  4. **While hands are armed, anything that destroys, discards or grants authority asks first;
     opening and starting things does not.** A pinch is a real click, and gestures control the
     program as well as the cursor: opening a node is what a click is for. So a pinch opens,
     launches and starts exactly as a mouse click does, the app's own confirmation included where
     its rules call for one (outside the dev roots, an executable, elevated), and a hand cannot
     press that either. What a stray pinch must not do alone asks in the confirmation window, the
     one surface a gesture cannot press. The policy is three lists in `src/renderer/ui/armedConfirm.ts`,
     each held to the code by `test/armed-confirm.test.ts`, **and since 2026-11-30 it is total**:
     every channel the bridge exposes (`CHANNELS`, which is all the preload builds it from) is on
     exactly one of `ARMED_ASKS`, `ARMED_DOES_NOT_ASK` and `ARMED_EXEMPT`. A control on neither of
     the first two used to be simply pressed by a stray pinch with no test failing; now a channel
     on no list fails the typecheck (`EveryChannelIsDecided` names it) and the test, so a channel
     cannot be added without someone deciding. **Asks:** session KILL, service STOP,
     recommendation APPROVE and DISMISS, gesture catalogue DELETE and REPAIR, mailbox SEND and
     ARCHIVE, remote ALLOW, PAIR and REVOKE, RESTART AND UPDATE, the plan, CLEAR on the Fable
     restart time (a setting, so Ctrl+Z does not bring it back), and, from 2026-11-30: voice ON
     (it opens a microphone; OFF is the hard mute and never asks), start with Windows (both ways),
     sleep-now at PLAN or WORK (an unattended agent starts at once; at VISUAL it is a sleep screen
     and does not ask; Shift+Z, the palette and the button are one function, `sleepNow`), and the
     away mode toward PLAN (a stricter mode, and the minutes and model he typed, do not ask).
     **Does not ask:** opening any node, the explorer, files on the MATRIX, a terminal, a summon,
     session LAUNCH, service START, a prompt to the Face, prompt-to-node, run-now, Play in this
     window; every board edit, undo and redo (each is on Ctrl+Z, and a destructive command already
     asks); a drag-out; the old in-app webcam gestures' switch; every stop (STOP, halt, pause,
     wake); and what only a sentence reaches. So a spoken "open the stalker" while hands are armed
     opens it. **Exempt**, each with its kind and reason: pure reads, view-only changes (a window's
     size, place or layout), the page's own housekeeping, RE-ARM (main takes it only from a hand on
     the real mouse), the confirmation itself, and channels no control in the board or this window
     calls (the test fails if one gains a caller). The console window's own channels (docs/12,
     merged 2026-11-30) are of that last kind: a hand cannot press that window at all (docs/13 S6),
     so its controls ask nothing, and the one console channel the board reaches with a sentence,
     `console:voice`, **asks** before it stops an agent. This window may not call the confirmation
     channel (`HOLOGRAM_ALLOWED`), so its six of the first kind do nothing while armed and say to
     pause first: TRAIN ACTION, DISCARD and DESK ON, and from 2026-11-30 the three that open a
     microphone, MIC ON, a voice profile's RECORD, and DICTATE when the press would start it
     (stopping never waits; the dictation hotkey is a key and is main's). That holds for a spoken
     "press" of those controls too, as it already did for DESK ON. Every other SkynetOS window is
     already unpressable by a hand (`agent-surface`).
- **Beside manual control** (the board's cameras, the 2026-09-12 engine): the noun decides.
  "manual", "hand", "air", "the controls", "let me drive" are the board's, as before; "gesture",
  "gestures", "hands on", "hands off" are the desktop's. Two sentences moved on 2026-11-29:
  "gesture mode" and "hands off" were manual control's. So that no stop has stopped working,
  acting on "hands off" also switches the board's cameras off, and every sentence that means stop
  ("manual control off", "disengage", "Jarvis, stop") also pauses gesture control when it is armed.
- **From the board**: the board window carries a sentence out itself and says the result; armed
  from there, it opens this window so the indicator is on screen. The command palette has the same
  three and "Open the GESTURE panel"; none for the switch, none for RE-ARM.
- **With no board open** main hands the control to this window (`hologram:control`), which carries
  it out and captions the result. It is not spoken there yet: that needs main (docs/13).
- **Every fault has its own state** (`FAULT_WORDS`, over `GestureOsFault`; the status has carried
  the code since later on 2026-11-29). Drawn large at the top of the panel: its name, what is
  missing, and THE ONE THING TO DO, labelled DO THIS and the one text in the window that can be
  selected and copied. `not-installed`: "Run: npm run gesture:install". `not-shipped`: "Start
  SkynetOS from the repo instead: npm run dev". `not-starting`: "Run: npm run gesture:install --
  --check". `daemon-lost` and `injector-failed`: "Switch gesture control off and on".
  `camera-missing`: "Plug the camera into a rear USB 3 port". `no-stop-key`: "Another program has
  the chord: choose another stop key in settings (gesture.os.stopKey)". Main's own sentence follows
  it, because it has the particulars. The indicator carries the same in 80 letters, and PAUSED with
  a fault says the fault, not "press ARM". A fault main named is not guessed at as well; with no
  code (an older main) what is missing is still read from the status's structure, never from a
  sentence.
- **The stop key** is printed as Windows registered it (`status.stopKey`, in words: CTRL + ALT +
  BACKSPACE) and never from a default. Null while the switch is off is simply off. Null while it
  is on is a refusal and reads as the fault NO STOP KEY whether or not main gave it the code: ARM
  is dead, and "gesture mode" is answered without asking main. It does not name the chord, because
  the status cannot (null is all it has); main's sentence does.
- **The trace's two lines** are the pinch thresholds in force (`status.pinch`): contact a solid
  line, release a broken one cut on whole pixels, under the readings. A calibration moves them.
  With no thresholds from main no line is drawn; the defaults are never drawn in their place.
- **The ring** is `OsProgress.dwell`, read in one place (`dwellOf`): absent, which the machine
  makes it whenever the hand is not dwelling, is an empty ring.

## The matrix beside the globe (built 2026-12-05; seen only in offline frames)

William, 2026-12-05: "Jarvis to also be able to visually show / represent Obsidian and the files in
a 3D dot matrix ... rendered in the forground / bottom right corner of the Jarvis globe window, kind
of like a second hologram outside / to the side / front of the globe."

A second, smaller hologram sits in the stage's bottom-right corner: the console's dot matrix
(packages/shared/vault-raster.ts, the same layout, sizes and colours) drawn as a round lens
(packages/shared/matrix-lens.ts) for **the one place in focus**. Its words sit above it, right
aligned: the place's name and what it is (VAULT, REPO or FOLDER), the counts, and how the dots were
sized. src/renderer/hologram/matrix-front.ts; main's half is `matrixFor` in
src/main/services/vault-graph.ts behind the channel `vault:matrix`.

**What is in focus.** One rule, in main (`chooseFocus`, packages/shared/matrix-focus.ts), asked in
this order: what the Workbench has selected (an agent's orb, or a file on the wall that lies under a
board node), then the board's selection, then the console's main agent. The first that names
something usable wins; one that names something gone or unknown is passed over and said in the
caption ("THE CHOSEN FILE IS UNDER NO NODE ON A BOARD"). **F** on the matrix switches the rule:
AUTO (that order), BOARD ONLY, CONSOLE ONLY; it is kept in this window's localStorage
(`skynet.hologram.matrixFocus`) and the matrix's tooltip says which is in force. Nothing in focus is
said, never drawn as an empty cloud.

**What is drawn for a place.** The place is a board node, resolved on the disk in main; a path from
the page is only ever matched against the boards' nodes. Its folder (or a file's folder) is read as:
the Obsidian vault it is in, else the git repo it is in (the nearest `.git`, at most 16 levels up),
else the folder itself. A whole drive or the home folder is refused in words: TOO WIDE TO READ. A
vault is read exactly as the console's VAULT tab reads it. A repo or folder is every markdown file
under it, the same bounds and the same off-the-main-thread layout, skipping dot-folders,
`node_modules`, `dist`, `build`, `release`, `out`, `vendor` and `coverage`; its dots are sized by
**agents' reads only** (Obsidian does not open a repo), counted from the moment SkynetOS first
showed that repo or saw it as a roster agent's folder, and kept in `vault-access.json` under
`repos`, beside the vaults. The focused file, when there is one, is the bright dot.

**How it moves.** It turns once in two minutes; not with reduced motion, and not for four seconds
after it is touched, hovered or held (Space). It is asked again when the focus changes (checked
twice a second, in the page, for nothing) and otherwise every ten seconds; an unchanged graph is not
sent again (`have`). It is drawn only when something changed, at most thirty times a second, from
the globe's own frame: no timer of its own, nothing in the orb's picture.

**Mouse and keys.** A drag turns it; a click picks the nearest dot (its name in the caption), and a
second click on the same dot opens it, inside the Workbench (outside, it says to go inside: the
Workbench's door is where a file opens). Tab reaches it; arrows walk between dots on the screen,
Shift+arrows turn it, Enter picks and then opens, F switches the focus rule.

**Where it sits, and how it is drawn.** A third of the stage's shorter side (88 to 240 CSS pixels),
6 pixels in from the corner, laid out in whole device pixels (packages/shared/workbench-hud.ts
`planHud`): a 2D canvas whose backing store is the picture, each picture pixel a whole number of
device pixels (at least 2), `image-rendering: pixelated`. It is beneath the window's own controls in
the page (it is the GL canvas's next sibling; the readouts, the Workbench's readout, every panel and
the grip come after it), and below the stage's top third, so it never covers them. Colours are the
hologram palette of the mood (amber on a fault), and `FAULT` for an unreadable note; nothing outside
the glass is drawn. The orb's picture is unchanged: docs/14 § Proof still reads the same GL canvas.

**Clarity (2026-12-05).** The dots follow the console cloud's rules (docs/12 § The vault's cloud,
Clarity; one raster, `packages/shared/vault-raster.ts`):
- *Depth:* the middle of the cloud's depth is at full, falling to 40% at its front and back as it
  turns.
- *Outside the core:* unconnected and exterior dots are at half that and smaller, once ten or more
  notes link.
- *Size:* a log-scaled diameter of opens plus reads. In a lens 60 picture pixels across or more
  (the corner's 68, the HUD's 75) the largest dot is 7 pixels; it was 5. That makes seven sizes.

The dot in focus, the picked dot and the focused file (`marked`) are never dimmed, in the blue
palette or the amber one.

## Still open

- The planner (slice 2, M13.3): **ran against the desktop 2026-09-27 21:11–23:14** (found 2026-11-11
  in `userData/desktop/planner.log.jsonl`): seven sentences, six planned and run ("open notepad and
  type hello from jarvis" launch+keys, 19.5 s; "make yourself full screen on monitor one"
  focus+place; OBS on monitor three or two, three times; "open the draft of my Dirty Plush novel"
  focus), one asked back ("hit play in Firefox window on monitor tool"). All before the speed work
  in § Where the time goes, so 10–19 s each; `turn-timing.jsonl` does not exist yet, so no
  post-optimisation turn has been measured live. Next: the same notepad sentence again, to log the
  first timed turn. `desktop.apps` already carries `notepad`.
- The fine-tuned voice (M13.8): training ran on 2026-09-26; `apply` and a listen are next.
- Nothing above has been seen on a screen: the first `npm run boot` compiles the shaders.
- M13.9: page cache for long documents, diffs from tool inputs, model textures. (The session
  picker and the frame-time readout are built: § The globe.)
