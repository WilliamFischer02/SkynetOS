# Prime log

Append-only. One entry per session, newest last. What worked, what did not, what to keep.

## 2026-09-23 — morning maintenance, then the away hour

- Morning run: three renderer fixes and the `notify` toast. Two survey forks (UX, tidying) were
  worth their cost; the tidying one reported after the bound, so its findings went to the roadmap.
  Keep: spawn surveys first, before reading code myself, and set them a shorter bound.
- Away hour: William handed over four goals (Tailscale guide, FinanceOS, email, this workspace).
  Three forks with one-owner-per-file briefs; the main session kept the shared docs. `private/`
  created and gitignored before any fork could write a figure anywhere else.
- Learned: the Gmail connector is live in this session; whether a chip-launched session has it is
  unknown. Windows toasts need an AUMID in dev. `vite-node --config vitest.config.ts` is how a
  `.ts` tool runs.
- Keep: `prime/tools/board-overlap.ts` replaces the inline overlap script every board edit re-wrote.
- The Tailscale guide fork read the code closely enough to find a doc/code disagreement (the
  lockout ignored bad tokens). Keep: a guide-writing fork doubles as a review; ask it to report
  faults, not just write.
- The overlap tool reported 286 faults on real boards before it used `isPrinted`; a footprint on a
  zone is for drawing, not for occupancy. Keep: reuse the shared rule, never re-derive it.

## 2026-09-24 — JARVIS Voice, slice 1

- The contract went first: types, channels, settings blocks and honest skeletons, green before any
  fork started. Three forks then built window, speech and desktop control without touching each
  other's files. Keep: lay the contract, then fork. One threshold in my own test was off by one and
  two forks reported it rather than editing my file; the ownership rule held.
- Declined a cloned actor's voice; William amended to his own recordings within the hour. Keep:
  say the line once, plainly, and offer the nearest thing.
- Learned: pwsh 7's Add-Type cannot see System.Speech without a reference set (the speech sidecar
  starts powershell.exe first); System.Speech lists only Desktop/SAPI voices, not OneCore ones;
  three forks running verify at once can trip the 8 s watch-plan deadline.
- Later: the AIFF importer fork, the F5-TTS server and its installer. `npm run speech:install`
  took about twenty minutes for 5 GB; torch cu128 wheels are what an RTX 50-series needs. Keep:
  check `pip index versions` against the specific Python before choosing a package; Python 3.14
  was the default here and 3.10 the one the TTS stack is tested on.
- The bash heredoc backslash landmine bit twice in one hour (a `'\n'` in settings.ts, a
  `/\r?\n/` in speech.ts). Keep: any line with a backslash goes through the Write or Edit tool.
- The profile spoke on the second try. torchaudio 2.9+ needs torchcodec+FFmpeg to load a WAV;
  soundfile over `torchaudio.load` was ten lines. Keep: when a stack wants FFmpeg for a WAV we
  wrote ourselves, read it ourselves. William put the clips inside the repo; the gitignore went in
  before the import ran. Keep: guard the public repo first, build second.
- Conversation and follow-up: two forks, one owning the reply (converse), one the microphone
  window (voice/speech), split on files not on features, and both green in under ten minutes of
  each other. Keep: split by file ownership first, then check the seam (here `heardRecently`, so
  neither fork needed the other's edit to work).
- William's first live try found two things a verify cannot: the Face hand-off was the wrong
  default for speech, and five buttons did not fit 208 px. Keep: a first-use walk with him beats
  another hour of building.

## 2026-11-01 — weekly wordcount, second firing (catch-up, unattended)

- The 2026-10-25 run left its figures in the ledger and its script in scratch, which is gitignored
  and gone. Nine reconstructions of the stated method gave nine different counts and none matched.
  Keep: a number that will be subtracted from next week goes in the ledger with the CODE that made
  it, in `prime/tools/`, the same session. A method described in prose is not a method.
- Node has no zip reader and the repo had no .docx reader; the central directory plus
  `inflateRawSync` is sixty lines and needs nothing. Keep: before reaching for a dependency,
  check whether the format is a zip of XML.
- `python -I script.py` with a `/c/Users/...` path INSIDE the script fails on Windows: Git Bash
  rewrites MSYS paths only in command-line arguments, not in string literals. Keep: `C:/...` in
  code, `/c/...` on the command line.
- Paragraph counts proved identity when word counts could not: 253 and 409 both weeks. Keep: record
  more than one figure per file, so a method change and a content change can be told apart later.

## 2026-11-03 — stream night, four asks, one hour

- Two forks in parallel (stream-tools fix+feature; Stream Deck diagnosis) while I held the plugin
  lane. Both reported in under eight minutes with verified results. Keep: split by system, not by
  symptom, so no two agents touch one file.
- The auto-mode classifier refuses writing a downloaded DLL into a program folder ("code from
  external"). Right call. Keep: stage the package and the install script, hand the click to William.
- "No longer working" can mean "never installed": StreamFX had no file on disk and no use in the
  collection. Keep: grep the scene collection for the plugin id before assuming a dependency.

## 2026-11-11 — desktop reorganisation with Fences

- Fences' truth is the registry (Groups/Icons, plus a per-monitor-config copy), and its daily XML
  snapshots are a byte-faithful dump of it, so the format could be learned from the snapshot and
  written back. Keep: when an app keeps backups, read the backup to learn the live format.
- Killing the app was not enough: a shell-extension module inside Explorer kept the old layout and
  would have written it back. Keep: for anything that hooks Explorer, restart Explorer too, and
  verify by reading the store back AFTER the restart (Fences re-ordered the records = it loaded them).
- The apply script refused to run until every existing icon was assigned somewhere. Keep: a
  "nothing unaccounted for" gate before any bulk move.
- Verification by screenshot of one uncovered monitor beat asking him to look. Keep: CopyFromScreen
  on the virtual screen, cropped per monitor, read as an image.
- Later, VoiceStudio: a web-fetch agent read seven doc pages in 36 s and came back with the facts
  and, more usefully, the list of what the pages do NOT say (no latency rows). Keep: ask the
  reader for the gaps, and turn the gaps into the gate.
- Evening: the "very slow, jumbled" report was two separate facts in turn-timing.jsonl (a 21 s
  checkpoint load; a fine-tune that garbles) and the "did not understand" was a third (a bookmark the
  grammar cannot see). Keep: read the timing log before theorising; one complaint is often three
  measurements. The VoiceStudio backend went in as a third value of an existing union behind one
  predicate (`isServerBackend`), so the route, the bank and the label needed one-line changes each.
- Night: five Opus agents on one window at once worked because ownership was by FILE, shared files
  were append-only, and cross-agent bugs were routed to owners by message rather than fixed by me.
  A session cut-off lost nothing: resume-by-message picked each one up from its transcript. Keep:
  the brief's "report, don't fix, errors in another's file" line; and never claim a visual landed
  until William has restarted and looked. The disk at 100 % busy (Roblox, OneDrive after 36 GB of
  deletions) is what fails perf-command; stop background crawls before the suite.
- Later that night, the second wave (warm Claude, orb, chrome, bookmarks + phrasebook, pre-roll +
  streaming ASR): the briefs' "one-line hooks you need in files you don't own" line did the merging
  for me; every agent listed its hooks and I made them in one pass with typecheck as the check.
  Keep: ask for the hooks list by name in every brief. The repo's files are CRLF; a perl multi-line
  edit with `\n` silently matches nothing — use `\r?\n` and re-normalise after. Keep: check `file`
  before a scripted edit. VoiceStudio: the probe's `/generate` 400 was ours (`effect_preset=none`);
  the "over a minute" was the first engine load (49 s) that the app's log shows plainly; the install
  "error" in its UI was wrong, the log says the install finished. Keep: the app's own log beats the
  app's own dialog. The agent that measured streaming ASR found the speed-up came from the shorter
  end-silence, not from the stream, and said so. Keep: ask for the measurement that could prove the
  idea wrong, and print it beside the one that flatters it.

- 2026-11-12. Two waves had landed on the JARVIS window and nobody had seen a pixel. A smoke capture
  that opens the window the write-nothing way and feeds it fabricated turn events found two bugs in
  its first minute (a fault-tint rectangle, a stray board:load), both invisible to 2,767 passing
  tests. Keep: when a window is the deliverable, the proof is a picture of it, and fabricating the
  events it listens to is cheaper and more honest than faking the microphone. Also: perl -e with
  backticks and ${} ate three edits silently; the Edit tool for anything multi-line in code.
