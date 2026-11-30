# 07 — Security and blast radius

This app spawns shells, launches executables, and lets an AI agent modify its own configuration. That's the point, and it's also exactly how a fun project turns into a bad afternoon. The rules below are cheap and non-negotiable.

## Electron hardening
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`
- All IPC channels explicitly allowlisted and typed; no `ipcRenderer.invoke(arbitraryChannel)` pass-through
- `will-navigate` and `setWindowOpenHandler` deny everything except `shell.openExternal` for `https:`
- CSP on the renderer; no remote code loaded into the main window
- The claude.ai `WebContentsView` runs in its own partition and has **no** preload, no bridge, no access to SkynetOS APIs. It is a browser tab, nothing more.
  - **Amended 2026-09-11, honestly:** main now types INTO it. When William presses Enter in an
    `agent.prompt` box, main opens that conversation's window and uses `executeJavaScript` with
    fixed scripts (`src/main/services/prompt-page.ts`), plus `insertText` and key events, to hand
    over the files, type the text and press send. The page still gets no preload, no bridge and no
    way to call SkynetOS: it runs scripts it is given and answers with small JSON values. File names
    and bytes enter those scripts only through `JSON.stringify`. The bytes come from `readFileSync`
    on the paths the user picked or dropped, capped at 10 files, 20 MB each and 30 MB in total.
  - The `prompt:*` channels are user-only and are **not** in AGENT_METHODS. No agent, JARVIS
    included, can type into William's claude.ai conversation or make SkynetOS read a file into it.
  - **A prompt box never opens the Face's window** (2026-09-26, William's rule). `prompt:send`
    delivers only into a claude.ai window he already opened by clicking U1 on the board; otherwise
    it refuses in words (OPEN JARVIS FIRST). Held by `test/prompt.test.ts`, which also asserts that
    `prompt-send.ts` contains no `openChatWindow(` call. Only `shell-opener.ts`, on a user
    activation of the chip, opens it.

## Path and execution policy
- `devRoots` in settings (default `C:/dev`). Any node whose target resolves outside a dev root or
  the user profile requires confirmation on activation.
- `file.exe` nodes: `confirmBeforeLaunch: true` by default. A launch shows the full resolved path
  and asks.
- **One question, not two.** Opening a program outside a dev root used to raise two dialogs in a
  row — "target outside your dev roots", then "launch this program?" — for one click, about one
  file, both answered by the same person for the same reason. They are now a single dialog carrying
  the same path, the same out-of-root warning and the same refusal default. No consent is lost; a
  second dialog for the same decision only teaches people to click through without reading.
- **`confirmBeforeLaunch: false` means it.** It used to be overridden by an unconditional
  "ask once per binary per run", so a user who explicitly turned confirmation off still got a
  dialog. Setting it now suppresses the prompt — for a **user-initiated** activation only.
- **An agent is asked every time, whatever the board says.** Board JSON is agent-writable
  (`command:apply` is in `AGENT_METHODS`) and so is activation (`node:open`). If a node could
  silence its own prompt for everyone, an agent could point one at anything, clear the flag,
  activate it, and run an arbitrary program with nothing on screen. `openTarget` therefore takes an
  actor and `trustedByUser` refuses anything that is not `'user'`.
- **Elevation is always confirmed**, whatever the node says and whoever asked. "Run this" and "run
  this as administrator" are different questions.
- **The question is a SkynetOS window, since 2026-09-26** (`services/confirm-window.ts`,
  `ui/ConfirmApp.tsx`), not Electron's grey message box. Nothing about the consent changed: the
  refusal is still the focused default, Esc and the close box still refuse, an answer outside the
  button list is the refusal, and a remote device is still turned away before any window opens.
  The page may call exactly one channel, `confirm:answer`, for its own question only
  (`CONFIRM_ALLOWED`, `test/confirm-window.test.ts`); if the window cannot be made, the native
  box asks the same question and the fallback is logged.
- `settings.confirmAllLaunches` puts every prompt back. It lives in settings.json, which has no
  write channel, so it is the one lever an agent cannot touch.
- Path traversal is rejected: a board file may not reference `..` past its room root without an explicit `allowEscape: true` flag on that node.
- Board JSON is data. It never contains executable code, template expressions, or shell strings that aren't `startCommand`/`args` on a node that declares them.

## Elevation
- Default is **non-elevated**. `popout-elevated` is opt-in per node, shows a distinct sprite badge (a lightning bolt on the package), and is listed in Settings so you can audit which nodes have it.
- SkynetOS itself does not elevate itself, and by default is not elevated. It launches an elevated
  child when asked.
- **Amended 2026-11-28 (William's decision; § The console).** This line used to read "SkynetOS
  itself never runs elevated". William may now start SkynetOS elevated at logon with
  `npm run autostart:elevated:on`, which he runs himself from an elevated PowerShell; no code path
  in SkynetOS runs it or asks for elevation. When he has, every embedded session is elevated,
  because it is a child of SkynetOS. `popout-elevated` and its per-launch confirmation are
  unchanged.
- The supervision loop may never start an elevated session, ever, regardless of node config.

## Agent authority
What agents can do through `skynet-mcp`:

| Action | Policy |
|---|---|
| Read board, telemetry, sessions, codex | Allowed, always |
| Create/update/move nodes and edges | Allowed, auto-snapshot first, diff shown; per-room policy `require-approval` (default) or `auto` |
| Delete a node, edge, or room | **Always requires explicit approval in the UI.** No auto policy can override this. |
| Propose a recommended node (phantom) | Allowed, at most 4 per board — enforced by the command bus and by the schema's `maxItems`, not by the agent. Signed with the agent's name; it may never sign as `user` |
| Withdraw a recommended node | Allowed for an agent's OWN proposals only. William's are his to dismiss |
| Approve a recommended node | **Never.** `phantom:approve` is user-only, and the bus refuses `phantom.approve` from any actor but the user. The tick on the board is the approval. Its inverse (`phantom.unapprove`) removes a real node and is in DESTRUCTIVE, so undo is its only door |
| Write codex files | Allowed |
| Start/stop a declared session | Allowed |
| Send a message to a running session | Allowed by this rule, rate-limited to 3/hour/session. **Not built** (2026-11-28): the console can deliver into an embedded session (§ The console), but no agent tool reaches it yet, and none will without this limit |
| Approve a Claude Code permission prompt | **Never.** Not exposed as a tool. |
| Type into the claude.ai conversation, or attach files to it (prompt node) | **Never.** `prompt:send`, `prompt:pickFiles` and `prompt:describeFiles` are user-only and not in AGENT_METHODS. Only William pressing Enter in a prompt box sends anything |
| Brief JARVIS Prime to build a node (PROMPT → NODE box) | **Never.** `prompt:build` is user-only and not in AGENT_METHODS: it opens a Prime terminal on William's desktop, and only his Enter in the box may do that. An agent that wants a node proposes it with `phantom_propose` or places it with `node_create` |
| Make SkynetOS start with Windows, or stop it doing so | **Never.** `app:autostart` and `app:setAutostart` are user-only and not in AGENT_METHODS. The Run value runs code at every sign-in, so only William's switch in the LOOK panel, the tray menu's Start with Windows (main-side, no channel), or his own `npm run autostart:on`, may set it |
| Check for, or install, a program update | **Never.** `update:check` and `update:install` are user-only, in neither AGENT_METHODS nor REMOTE_METHODS. Installing restarts the app, which ends sessions nobody asked an agent about, and a phone must not be able to restart the desktop it is reaching. `update:status` is read-only and open to the board window |
| Move the data home | **Never.** The home (where `board/` and `codex/` live for an installed copy) is a trusted root. It is chosen by `settings.json` `home`, which has no write channel, or by main itself (`userData/home.json`); no channel writes either. See docs/09 |
| Maximise, minimise or read the board window; change the chrome's UI scale | **Never.** `window:maximize`, `window:minimize`, `window:state` and `settings:setUiScale` are user-only, in neither AGENT_METHODS nor REMOTE_METHODS (test/window-controls-contract.test.ts). The three window channels are also refused from every window but the board's (`WINDOW_METHODS`, checked against the sender in `registerIpc`): an agent that could minimise the board could hide what it is doing, and a phone has no business resizing a desktop it is not in front of. `settings:setUiScale` writes `uiScale` and nothing else, clamped to auto/1/2/3 |
| Run a scheduled task now | **Never.** `task:runNow` is user-only and not in AGENT_METHODS: a scheduled `agent.run` opens a Prime terminal on the desktop |
| Configure a scheduled task (`schedule`, `action`, `taskTarget`, `taskBrief`, `taskPrompt`) | Allowed, as with any board field. It is limited by what a scheduled run may do: at most 6 scheduled runs a day across all tasks, one per slot, never elevated (an elevated target is refused, not downgraded), a brief must be a `.md` inside the SkynetOS repo, and every run is a FRESH session told it is a standing task that must commit, push and delete nothing. Board edits are snapshotted and undoable like any other |
| Switch the JARVIS face windows on or off | **Never.** `avatar:setEnabled` is user-only and not in AGENT_METHODS. The face windows themselves only OBSERVE. The terminal tracker reads window titles, rectangles and state through user32, and moves, clicks and types nothing. The web face asks claude.ai whether a response is streaming and never clicks, types or dispatches anything in the page (`streamingProbeScript`, held to that by a test) |
| Summon JARVIS Prime onto a node | **Never.** `jarvis:summon` is user-only and not in AGENT_METHODS: it opens a terminal on William's desktop, and only his right-click may do that |
| Write the journal note into an Obsidian vault | **Never** by an agent: only William's click on a journal `task.scheduled` (`node:open` with actor `user`). It creates ONE new file with `wx`, so it can never overwrite; it never deletes; and a `journalFolder` containing `..` or a drive letter is refused, so it stays inside the vault |
| Paste copied nodes | **Never** through `node:paste`, which is user-only. Agents place nodes with `node_create`. The paste's inverse, `node.removeMany`, is in DESTRUCTIVE, so undo is its only door |
| Delete files on disk, `git push --force`, `git reset --hard` | **Never.** Not exposed as a tool. JARVIS may print the command for you to run. |
| Modify settings, allowlists, or elevation policy | **Never.** Settings are user-only. |
| Run arbitrary shell | Only within a node's declared `cwd`, and only via a session the node already declares |
| Open a terminal or session on a node, with a task | Allowed. The node supplies the working directory; the task reaches it through a staged FILE, never a command line |
| Launch elevated | **Never.** A node set to `popout-elevated` is refused, not downgraded — elevation is a decision a human made about that node |
| Start a session from a mailbox message | Allowed when the message carries `run:`, capped at 3/hour, never elevated, message archived before launch so it cannot fire twice. `autoRunMail: false` disables it |
| Replace the Face's standing orders from a mailbox message | Allowed when the message carries `standing:`. Writes exactly one file, `codex/face-brief.md`, whole, then archives the message; every earlier version stays in `archive/`. Never launches anything, even with `run:` also set. Injected only into the Hands node's briefing. Not gated on `autoRunMail`, because it starts nothing: it changes what the next session is told, which every message in `to-hands/` already does |
| Put the app to sleep, wake it, or change the away level (`away:*`) | **Never.** All four channels are user-only and not in AGENT_METHODS: an agent that could send the app to sleep could hand itself the autonomous loop |
| Act as the away session (away mode `plan` or `work`) | Only inside bounds William chose by choosing the level. SkynetOS starts a headless `claude -p` with `--permission-mode dontAsk --permission-prompts none` and fixed `--allowedTools`/`--disallowedTools` lists (packages/shared/away.ts). Anything no rule allows is denied, and nothing waits for a human who is not there. This is a policy William set, not an agent approving its own prompts. It may write only `SkynetOS/codex/**` and `docs/06-ROADMAP.md`, propose phantoms and send mail. It can never commit, push, delete, run elevated, open terminals, or edit or remove board nodes. `--strict-mcp-config` loads only the skynet server |
| Start sessions while William is away | Only at level `work`, which is **settings.json only** (the in-app control refuses it), and at most 2, counted in main at `session:start` rather than trusted to the prompt. They open on the away model, not Fable or Opus |
| Automate the claude.ai conversation while William is away | **Never.** claude.ai's consumer terms forbid scripted use of the web conversation. The away session is headless Claude Code, and the Face receives its summary as `to-face` mail |
| Undo or redo | **Never.** The undo stack is shared with the user and is not per-actor: an agent's undo reverts whatever happened last, which may be William's work |
| Summon a native file picker or any modal | **Never.** A modal an agent raised is a modal the user may dismiss by reflex |

### Where this is enforced

`callAsAgent` in `src/main/ipc.ts`, against `AGENT_METHODS` in `packages/shared/ipc.ts`. It is an
allowlist of things granted, not a denylist — a channel added later is unreachable by an agent
until someone deliberately adds it. It also rewrites every `command:apply` request so it cannot lie
about itself: `actor` becomes `agent` regardless of what was asked for, and `approved` is stripped,
because that flag means "a human approved THIS command in THIS exchange" and an agent setting it
for itself would turn the delete guard in `command-bus.ts` into a comment.

Everything an agent can reach goes through that one function. The MCP server
(`tools/skynet-mcp.mjs`) is a proxy with no authority of its own; editing it to ask for something
else changes nothing.

The transport is a **named pipe**, not a localhost port. A port is reachable by every process on
the machine and, on a misconfigured box, from the network; a pipe is subject to the same
user-account boundary that already protects `sessions.db` and `settings.json`. A token is written
beside it in userData and required on every request — not as the security boundary, but so a
process that stumbles onto the pipe name still cannot drive the board without being able to read
the user's own AppData. The token is minted per run, so a stale control file names a pipe that no
longer exists and a token nothing will accept.

## The console (docs/12)

Since 2026-11-28 a session can run **embedded**: interactive `claude` in a pseudo-console that
SkynetOS holds (`services/agent-pty.ts`). That gives SkynetOS a way into a live session, which
this document used to say did not exist ("there is no channel into a live console"). It exists
now, and these are its rules.

| Rule | How it is enforced |
|---|---|
| Who may type into a session | William at the console window; William on a paired device (below); William's voice for a whole prompt ("tell the stalker agent to …", `console:voice`, the board window only). **No agent**: no `console:*` channel is in `AGENT_METHODS`, and `test/agent-state.test.ts` holds that |
| Who may answer a permission prompt | William, by key or by the console's answer strip, at the desk or on a paired device. **Never JARVIS's voice** (there is no op for it in `packages/shared/console-voice.ts`; a test holds that) and **never an agent** |
| Starting an embedded session | The same `startSession` as a popout: the same confirmation outside a dev root and for granted directories, the same refusal of a dialog from a remote device (CONFIRM ON THE DESKTOP). The briefing is still a staged FILE; the one sentence on the command line is fixed text naming that file |
| What a session is sent | `console:send` pastes one prompt of at most 20,000 characters as a bracketed paste with every escape character removed, so a prompt cannot end the paste and press keys of its own; longer is refused, not cut. `console:write` is raw keys from the terminal view |
| How state is learned | Claude Code's hooks, passed for that launch by `--settings <file>` (a file under userData holding hooks and nothing else). No settings file of William's or of any repo is edited |
| The hook server | `127.0.0.1` only, on a port the OS picks, with a random 24-byte token in the path; anything else is a 404. A hook only REPORTS: the answer is always `{}`, so the server can never allow a tool, block one, or put text in a session's context |
| What a child inherits | `childEnv` drops `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_CODE_SSE_PORT` (a session started from under another Claude Code otherwise never saves its conversation). Everything else is SkynetOS's own environment, and its own privileges |
| When SkynetOS closes | Embedded sessions close with it. Their conversations are on disk and resume at the next START |

**Slice 2, the same day.**

| Rule | How it is enforced |
|---|---|
| One agent may message another | Through `skynet-comms` and `agent:send` only (`AGENT_METHODS`; a window calling it is refused in `registerIpc`). Labelled `[MESSAGE FROM <name> — an agent, not William]` by main, never by the sender. 3 an hour per recipient (`SendWindow`), 4,000 characters, only to a session the console is running, held while the recipient is mid-turn or waiting on William. The sender is the session id the console put in that session's own environment; it is a name, and the pipe's token is the credential |
| An agent may never answer another's prompt | A message is a prompt, delivered only at rest. There is no tool that sends a key, and `console:write` is not an agent's |
| What an agent may know of the others | `agent:roster`: names, folders, states. `group:read`: the posts of groups it is a member of. Never a terminal's contents |
| A group message is William's | `console:groupPost` is the console's and a paired device's, never an agent's. A member's reply is posted by main from that member's own finished turn |
| Uploads | `console:upload` writes in one place, `userData/console-uploads/<day>/`, a name that is only a name (`safeUploadName`), 25 MB a file, eight at once, never overwriting (`wx`), pieces in order or the half is removed. Nothing is run or opened. **This replaces "No files from the phone"** for the console: William asked for it on 2026-11-28. `prompt:send` to the Face still carries no files from a device |
| The PR and CI queue | William's own `gh`, in the agent's folder, two read-only subcommands (`pr list`, `run list`) and `repo view`. The console opens a `https://github.com/…` page and nothing else (`isGithubUrl`); from a device the link is the device's own to follow |
| The loadout | Files inside `loadout/` only (`normaliseKit` refuses `..`, a drive, a leading slash). It is instructions every agent follows: reviewed like code, nothing third-party unread. Switches are per agent, in `console-prefs.json`, William's and a paired device's |
| Adding an agent | Only a folder directly under a dev root with no agent yet (`isCandidate`), through the command bus as `user`, undoable on the board |
| Model, effort, the main agent, groups | `console-prefs.json` in userData. No agent can write it |

**Slice 3, the same day.**

| Rule | How it is enforced |
|---|---|
| An agent may ASK for access and nothing more | `agent:request` (skynet-comms `request_access`) puts a note on its tab. No agent door answers a request, sets a folder or changes a choice (`test/console.test.ts`). Six an hour per agent |
| Granting is William's press | `console:answerRequest`, from the console or a paired device. A granted FOLDER is checked against the disk and joins that agent's extra folders on this machine. A granted connector or permission grants nothing in code: it records that he set it up with his own hands, in Claude Code's own `/mcp` screen |
| Where an agent works on this machine | `console:setFolders`, William's or a paired device's. Every path must be an existing directory here. Kept in `console-prefs.json`; the board is not written. A folder outside the dev roots still raises the launch confirmation at the PC on every start, as before: setting it here does not pre-approve it |
| The folder picker | `console:browse` lists folder names under the trusted roots (dev roots, the user profile, the data home) and nowhere else. A path outside them can be typed and is checked when saved |
| The answer an agent gets | Composed by main and headed `[SKYNETOS — about your request …]`, delivered only at rest. It cannot be mistaken for a prompt William typed |

**From a paired device, by William's choice of full control (2026-11-28).** Asked whether a phone
should watch, prompt, or have full control, he chose full control. `REMOTE_METHODS` therefore has
`console:roster`, `:status`, `:start`, `:buffer`, `:write`, `:send`, `:resize` and `:seen`. Said
plainly: **a paired device is a shell on this PC.** It can start any agent on the board, read its
terminal, type into it and approve its tool use. If SkynetOS was started elevated, that shell is an
administrator's. What stands between the internet and that is unchanged and is all of it: remote is
off until he turns it on at the desk, the server binds 127.0.0.1, the only way in is his own
tailnet, a device needs a one-time pairing code, and ten bad attempts turn remote off. A lost
phone is revoked from LOOK → REMOTE. The audit log records each console call by channel, never its
contents, so prompts and terminal text stay out of it. Still refused from a device: settings,
elevation, autostart, deleting, any desktop dialog, `console:showBoard`, `console:voice` and
`console:openUrl`. Slice 2's channels (choices, the feed, the queue, uploads, groups, the kit,
adding an agent) are a device's too.

## Remote devices (docs/08)

A phone, tablet or second computer runs the same renderer in a browser and drives the app over a
WebSocket. It is a third door, next to the desktop window and the agent pipe, and it is narrower
than the first.

| Rule | How it is enforced |
|---|---|
| Off unless William turns it on | `remoteEnabled` in settings.json defaults to `false`. Only the desktop's LOOK → REMOTE switch sets it: `remote:setEnabled` is in neither AGENT_METHODS nor REMOTE_METHODS |
| Never on the network directly | `remote-server.ts` binds `127.0.0.1` and nothing else. Never `0.0.0.0`, never a LAN address. The only way in from another device is a tunnel William sets up (Tailscale, or Cloudflare Tunnel with Access) |
| Publishing to the tailnet is William's click | `remote:tailscaleServe` is desktop-only and raises a native confirm before it runs `tailscale serve --bg http://127.0.0.1:<port>`. That shares the port with William's own devices only; it is never `tailscale funnel` |
| Only paired devices | A one-time code: 8 characters from an alphabet without look-alikes, single use, expiring in 5 minutes, held in memory only. It is exchanged for a 256-bit device token. `remote-devices.json` stores only the SHA-256 of each token, compared in constant time. Devices are listed on the desktop and revocable there; a revoked device is closed with 4403 |
| Wrong guesses turn it off | 10 failed pairings or authentications in 10 minutes switch remote off until William turns it back on |
| No DNS rebinding, no cross-site sockets | Requests are answered only for `localhost` or `127.0.0.1` on the server's own port, `*.ts.net`, or a host in `remoteAllowedHosts`. A WebSocket upgrade's Origin must match its Host |
| An allowlist, not a mirror | `callAsRemote` in `src/main/ipc.ts`, against `REMOTE_METHODS` in `packages/shared/ipc.ts`. A channel added later is unreachable remotely until someone adds it deliberately. Refused from a phone: settings, autostart, elevation, the face windows, opening files or programs on the desktop, pickers, and every `remote:*` channel |
| A phone cannot delete | `command:apply` from a remote device is rewritten: `actor` becomes `remote` and `approved` is stripped. A DESTRUCTIVE command is refused outright, because the delete confirmation is a dialog on a desktop nobody may be sitting at. Undo on the phone is still allowed; it reverts, it does not destroy |
| A phone cannot answer a desktop dialog | A remote call runs inside `runAsRemote` (AsyncLocalStorage). Every confirm and picker checks `refuseDialogWhenRemote` and fails with CONFIRM ON THE DESKTOP, instead of raising a modal William might dismiss by reflex when he gets home |
| Phantoms stay William's | Actor `remote` is treated as `user` for phantom tick and cross: William on his phone is still William. It is never treated as `agent` |
| An audit trail without contents | `userData/remote-audit.log` records each pairing and call: time, device id, channel and ok or error. It never records arguments, so prompts and paths stay out of it |
| No files from the phone, to the Face | `prompt:send` from a remote device carries no file paths. (The console's `console:upload` is the one way a device's file reaches this disk: § The console) |

The token lives in the phone browser's localStorage for that origin only. It is not a secret the
repo, the board or the audit log ever sees.

## Sessions from the phone: Claude Code's Remote Control

Added 2026-09-21. SkynetOS's own remote (docs/08) puts the BOARD on a phone. It does not put a
running agent's terminal there: sessions are real console windows on the desktop. Claude Code has
its own feature for that, Remote Control, and an `agent.code` node may ask for it with
`remoteControl: true`, which adds `--remote-control "<designator> <name>"` to that chip's launch.

| Rule | Where it is kept |
|---|---|
| Off unless the node says so | `claudeArgs` adds the flag only for `remoteControl === true` (`test/sessions.test.ts`). The schema default is `false` |
| SkynetOS opens nothing for it | Remote Control is outbound HTTPS from the `claude` process to Anthropic. No port, no pipe, no token of SkynetOS's is involved, and docs/08's server is not part of it |
| Only William can reach the session | The session appears in the Claude app and at claude.ai/code for the Anthropic account `claude` is signed in with, and for nobody else. The grant is that login, which no board edit can change |
| What an agent gains by setting the flag | Nothing it can use. Board JSON is agent-writable, so an agent could turn the flag on; the session would then be reachable by William's account, which the agent does not hold. It is still listed here because the phone side CAN answer that session's permission prompts: that is William answering them, from a different room |
| The hard off | `"disableRemoteControl": true` in `~/.claude/settings.json`. It is Claude Code's setting, outside the repo and outside every SkynetOS channel, and it wins over any node |
| Never elevated | Unchanged: a node set to `popout-elevated` is still refused for an agent, and Remote Control does not alter how a session is launched, only what the CLI is told |

Not verified on a phone yet. The flag was read from `claude --help` on this machine (2.1.278) and
the feature's behaviour from code.claude.com/docs/en/remote-control.

## Program updates (docs/09)

An installed SkynetOS downloads and runs new versions of itself, so the rules are written down.
Added 2026-09-21 with `src/main/services/updater.ts`.

| Rule | Where it is kept |
|---|---|
| Only an installed copy updates itself | `startUpdater` returns at once unless `app.isPackaged`. `electron-updater` is imported only then, so a dev build never loads it and never asks GitHub anything |
| Updates come from one place | The GitHub releases of `WilliamFischer02/SkynetOS`, over HTTPS, named in `electron-builder.yml` `publish` and baked into the install as `app-update.yml`. Pre-releases are ignored |
| An update is checked before it runs | electron-updater compares the download's SHA-512 with `latest.yml`. There is no publisher signature to check, because the build is not code-signed: whoever can publish a release on that repo can ship code to every installed copy. Two-factor authentication on the GitHub account is the control |
| An update never touches data | The installer replaces `%LOCALAPPDATA%/Programs/SkynetOS` and nothing else. Boards, codex, `%APPDATA%/SkynetOS` and the home folder are outside it; `deleteAppDataOnUninstall: false` |
| No administrator prompt, ever | `perMachine: false`. SkynetOS itself still never runs elevated |
| Nothing is published by a build | Every electron-builder script passes `--publish never` (`test/update.test.ts`). `npm run release:publish` is a separate command that William runs; no agent runs it, as with every push |
| Nobody else can trigger it | `update:check` and `update:install` are user-only channels |

## Secrets
- No tokens, keys, or passwords in `board/*.json` — the board is git-tracked and will end up on stream. Secrets live in Windows Credential Manager via `keytar`, referenced by name.
- `service.process` nodes reference a `.env` path, never inline values.
- **The repo is public.** `FACE-BOOT.md` and `codex/mailbox/` are how the Face reads this machine,
  and anyone can read them too. Mail to the Face never quotes a secret, a token, or a path outside
  what the boards already expose.
- Before any screenshot export, the exporter redacts full paths beyond the dev root and any string matching a secret-like pattern.

## ScheduleOS: the calendar pane and its feeds (2026-09-30)

| Rule | Where it is kept |
|---|---|
| `schedule:calendar` is the board window's alone | The channel returns `schedule/calendar.json` (William's week). It is in neither AGENT_METHODS nor REMOTE_METHODS, is refused by `registerIpc` from any sender but the board window, and its push goes to the board window only, never through `remoteBroadcast` (`test/schedule-calendar-contract.test.ts`). An agent that wants the week reads the calendar through its own connector, as the secretary does |
| A private iCal URL is a credential, so it lives in settings.json and nowhere else | `schedule.icsUrls` in `%APPDATA%/SkynetOS/settings.json`, default `[]`, set by hand. No channel writes it (the contract test holds that no `schedule:set*` channel exists). It is never in board JSON, never in the repo, never in `calendar.json`, never in a log line or a toast: a failed feed is reported by its number ("ICS FEED 2: HTTP 404"), never its address. Only `https://` (and `webcal://`, read as https) is fetched; anything else is dropped by `normaliseScheduleSettings` |
| The feed only reads | `services/schedule-feed.ts` makes one GET per configured URL every 10 minutes (20 s timeout, 5 MB cap), and nothing else leaves the machine. It writes one file, `schedule/calendar.json` (gitignored, written whole and renamed into place), and never touches the calendars themselves. It fetches nothing during a smoke capture |
| The week is personal | `schedule/calendar.json`, `schedule/week.html` and the inputs are gitignored. The board nodes carry no calendar data, only `days`, `start`, `showHours` and `compact` |

## Recovery
- Auto-snapshot to `board/.snapshots/` before every agent mutation, retained 30 days.
- `board/` is git-tracked, so `git checkout board/` is always the escape hatch.
- Deleting `skynet.db` loses telemetry and session ids only; the board and codex are unaffected.
- Deleting `codex.db` loses nothing — it rebuilds from the markdown.

## Voice

Voice control opens a microphone, so it is held to the standard the cameras are, and to one more:
nothing is transcribed that was not addressed to JARVIS. Added 2026-09-12 with the service that
runs it (src/main/services/voice.ts).

| Rule | Where it is kept |
|---|---|
| Nothing is transcribed before the wake phrase | Windows' recogniser runs a closed grammar of the wake phrases and nothing else (`wakeScript`, packages/shared/voice.ts). A `Choices` grammar can only return one of its choices; no dictation grammar is loaded. |
| **The follow-up window is the one exception to the line above** (2026-09-24; since 2026-09-27 it waits for the TURN to end) | `listenAgain` in services/voice.ts, gated by `mayListenAgain` (packages/shared/voice.ts, `test/voice-service.test.ts`), which now also asks `mayFollowUp` (packages/shared/turn.ts, `test/turn.test.ts`): the microphone opens without the wake phrase only once the turn that a SPOKEN sentence started has ENDED — DONE, or WAITING after a question has been spoken — never while it is heard, thinking, speaking or acting, never after it FAILED, never while a sentence is held or a microphone is already open. It no longer opens when a line finishes being spoken (that is how it opened after the planner's read-back, before the plan ran). Then, as before: only for a sentence heard within the last 20 s, 350 ms after, once. It lasts one sentence or 5 s of silence (`voice.followUpNoSpeechMs`, 2–8 s), under the same 20 s sentence cap (8 s until 2026-09-27) and the capture backstop (`listenTimeoutMs`), and is shown as LISTENING. Silence closes it with no transcript and ends the exchange: the next sentence needs "Jarvis" again. A stop, a profile playback, a typed line, a gesture's plan, or a line that answered nothing never opens it. `voice.followUp: false` removes it |
| **The pre-roll ring is the one thing held before the wake phrase** (2026-11-11, William's ask: "scrub back when the capture started late"; turns 4 and 5 that evening heard only "so") | While voice is ON, and only then, the capture window keeps its microphone tracks open and holds the last `voice.preRollMs` of 16 kHz mono audio (3,000 by default, at most 3,000) in its own memory (`createRing`, packages/shared/voice-capture.ts; src/renderer/voice.ts). It is never written, never posted, never measured for levels and never sent anywhere, and nothing reads it until a wake phrase fires; then only the capture that wake opened starts with it, so a sentence begun while the phrase was being recognised is heard whole. A follow-up window takes none of it, a continuation only what was heard since its first half closed, and a wake none of JARVIS's own line or the 350 ms after it (`preRollFor`). Speech found only in the ring is not called the sentence (the endpointer's `historyFrames`), and everything the recogniser writes before the wake phrase is cut from the transcript and never shown or acted on (`afterWakePhrase`). Voice OFF destroys the capture window, and the ring and its tracks with it; a page that unloads first stops the tracks and zeroes the ring. Its tracks report `standby` on `voice:mic`, which lights nothing (`reportMic`, services/turn.ts; `micLit`, packages/shared/turn.ts). `voice.preRollMs: 0` removes it, and the capture is the one before 2026-11-11 (`test/voice-preroll.test.ts` holds it byte for byte). File-only **When the transcript holds no wake phrase at all** (a false wake, a misspelt one; review 2026-11-12), the ring's words cannot be told from his, so whisper hears the capture again with the ring cut from the WAV (`trimWavStart`), and VoiceStudio-only early text in that state is dropped: nothing from before the wake is shown either way. The ring is let go when voice turns UNAVAILABLE |
| Nothing is heard after the sentence | The capture ends the moment the endpointer decides the sentence has ended (1.1 s of quiet since 2026-09-27, 700 ms before; 600 ms on the `voicestudio` ASR backend, or sooner when VoiceStudio's own final comes first), and nothing heard after that reaches a recogniser. With `voice.preRollMs: 0` the capture window stops every track then; with the ring on, the tracks stay open for the ring alone (row above). At most 20 s of sentence (8 s before; a profile line or dictation take keeps 15 s) (src/renderer/voice.ts, packages/shared/voice-capture.ts). One exception, part of the SAME sentence: when its transcript ends on a connective ("and", "then", "to" …, `endsInConnective`), the microphone reopens once, within 400 ms of closing, for at most 1.8 s of silence and what is left of the 20 s, and the two halves are one sentence (services/voice.ts `continueSentence`). It is never chained and never opens for anything else. |
| **The turn engine never opens the microphone by itself** (2026-09-27) | services/turn.ts (docs/11 § One turn at a time) holds the moment: listening, heard, thinking, speaking, acting, waiting, done, failed. It can say a line ("One moment.", "Done.", a time-out), wait for silence, halt the desktop and stop speech; it has no call and no channel that opens a capture (`test/jarvis-voice-contract.test.ts`: the only `turn:*` channels are `turn:state`, `turn:report` and `turn:stop`). The microphone still opens only through the existing doors: the wake phrase (and its one connective continuation, the same sentence), the follow-up window above, and a press or a hotkey (a profile RECORD, dictation). `turn:*` is user-only (neither AGENT_METHODS nor REMOTE_METHODS); `turn:report` is the board window's alone (`registerIpc` checks the sender); `voice:mic`, the tracks' state that drives the LISTENING light, is the capture window's alone (VOICE_METHODS) and is accepted only while a capture is open (its `standby`, the pre-roll ring's, whenever voice is on, and it lights nothing). A sentence heard while a turn is busy is held, never run over it, and a held one is dropped on a failure or a stop. |
| Audio never leaves the machine | whisper-server binds 127.0.0.1 only. The capture window's CSP gives it no network, and its partition grants a microphone and refuses a camera (`allowMicrophoneOnly`). |
| **The `voicestudio` ASR backend is loopback only** (2026-11-11, docs/11 § Speech; the same standing as the `voicestudio` speech backend) | `voice.asr.backend` is `whisper` unless settings.json says `voicestudio` (file-only; no channel writes it). On `voicestudio` the sentence is streamed while it is heard: 16 kHz PCM16 chunks of ~100 ms from the capture window to main on the existing `voice:captured` (capture window only, VOICE_METHODS; no new channel), and from main to VoiceStudio's speech platform at `ws://127.0.0.1:<port>/v1/audio/transcriptions/stream`. `asrStreamUrl` (packages/shared/asr.ts) refuses every host but 127.0.0.1 (`localhost` and `::1` included), `wss:`, a user or password in the URL, and a model id that is not a plain name; refused, whisper hears every sentence and the log says why. Loopback needs no key. Main forwards each chunk and keeps none; the sentence's WAV still travels to whisper-server as before, and at the endpointer's end both are asked and the first to answer answers. VoiceStudio is neither started nor installed by SkynetOS and downloads no model for it (an absent model is refused by VoiceStudio before any recogniser is built). The client never ends the input, so VoiceStudio's end-of-session summary is never asked for; but VoiceStudio treats the socket closing as the end of the session and then runs its own dictation refinement on that session's TEXT through whatever LLM provider VoiceStudio is configured with (on this PC, 2026-11-11: Anthropic, claude-opus-5-5, an API key William entered in VoiceStudio; it did not answer within its 4 s budget on the probe). That is transcript TEXT leaving the machine and billed, so `voice.asr.backend` stays `whisper` until that provider is local or off. That is VoiceStudio's setting, not SkynetOS's: to keep the words on this PC too, point VoiceStudio's dictation refinement at a local provider or switch its `auto` off |
| No recording is written to disk | A sentence exists in memory between the capture window and the server (and, on the `voicestudio` ASR backend, in VoiceStudio's own process, which keeps the session's audio in memory for its silent-model recovery and writes none of it here). The pre-roll ring exists only in the capture window's memory. The only WAV the service writes is `warmup.wav`, synthesised by Windows' speech synthesiser. |
| Off means off | `voice:setEnabled(false)` kills the wake sidecar and the speech engine and destroys the capture window. It is the hard mute. Since 2026-09-24 the VOICE button beside MANUAL opens the JARVIS Voice window (William's ask); the mute is one press away there (MIC), one Shift+click away on the VOICE button, one line away in the palette (Voice off), and one sentence away ("stop listening"). |
| Nobody else can switch it on | `voice:setEnabled` is in neither AGENT_METHODS nor REMOTE_METHODS. The tray menu's Voice item (M13.5) calls the same main-side function with no channel at all; only a click on William's taskbar reaches it. `voice:captured` may be called only by the capture window, and that window may call nothing else. |
| Voice cannot approve a deletion | `actOnIntent` refuses every `confirm` intent from every producer. A microphone is not a hand on the confirmation. Since 2026-09-27 a spoken deletion is refused outright ("I don't delete by voice."), and the spoken "go" that confirms a read-back board edit is a separate path that only ever applies a rename or a note (§ JARVIS Voice, the board-by-voice row). |
| A question is answered here; the Face hears only what is addressed to it (changed 2026-09-24) | An unrecognised sentence used to be shown for 2.2 s and then typed into William's claude.ai conversation. Now it is answered aloud by `converse:ask` (row below). Only "ask the face …", "tell the face …" or "send that to the face" (`faceSend`) still reach `prompt:send`. Audio is never sent anywhere. |

## JARVIS Voice: the hologram, speech, voice profiles, desktop control (docs/11)

Added 2026-09-24. This is the first feature that MOVES things on William's desktop at a spoken
request, so it is held to the voice rules above and to these.

| Rule | Where it is kept |
|---|---|
| The hologram window opens no microphone and has no network | It has no partition and no media grant; `denyAllPermissions` applies. It is a view over `voice:*`, `speech:state` and `desktop:state` events pushed by main |
| The hologram may call only what a switch panel needs | `HOLOGRAM_ALLOWED` in packages/shared/ipc.ts, enforced by `isHologramSender` in `registerIpc`; `test/jarvis-voice-contract.test.ts` holds that `desktop:run`, `command:apply`, `node:open`, `terminal:open`, `session:start` and `prompt:send` are not on it |
| The size grip sizes this window, nothing else (2026-09-27) | `hologram:setSize({ w, h })` is user-only and in `HOLOGRAM_ALLOWED` (`test/jarvis-voice-contract.test.ts`): it clamps to 320–1600 DIPs, keeps the top-left, is refused in DESK, and writes nothing itself; main's `resize` handler is the one writer of `hologram.size` in settings.json. It grants no access and names no other window |
| Nothing here is an agent's or a phone's | Every `hologram:*`, `speech:*`, `profile:*`, `desktop:*` channel and `voice:typed` is in neither AGENT_METHODS nor REMOTE_METHODS (same test) |
| Only William can put words in JARVIS's mouth | `speech:say` is user-only. The text is composed by `replyFor`/`actOnIntent` from what happened, or typed by him; a model may compose a line for him (docs/11 slice 2) but cannot call the channel |
| Audio never leaves the machine, in either direction | The `sapi` backend is System.Speech on this PC; the `server` backend is refused for any host but 127.0.0.1, and so is the `voicestudio` backend (2026-11-11, docs/12 § Part A: VoiceStudio's own local backend on 127.0.0.1:3900, `POST /generate`, loopback needs no key). A profile recording is written only to `%LOCALAPPDATA%/SkynetOS/voice-profiles/` and is never uploaded by SkynetOS. The one clip VoiceStudio holds as a voice reference was uploaded to it by `npm run voicestudio:probe` on William's word, to its own data folder on this PC, and VoiceStudio's own telemetry switch is his |
| A profile line is the ONE recording written to disk besides `warmup.wav` | It happens only on `profile:record` (user-only), through the existing capture window, for at most 15 s, on a RECORD press in the hologram window. No line is recorded from a sentence |
| The acknowledgement bank is the only synthesis kept on disk besides `warmup.wav` and the profile's own lines (2026-09-27) | Short fixed lines (`ACK_LINES`, packages/shared/ack.ts: "One moment.", "Done.", "Same as last time." …), synthesised once through the profile's checkpoint by the local server after it warms, into `%LOCALAPPDATA%/SkynetOS/voice-profiles/<profile>/ack/` (`<hash>.wav` + `index.json`; the hash covers profile, checkpoint and text). Synthesis output, never a recording of anyone; never uploaded, never in the repo; rebuilt when the checkpoint changes. `say` plays a banked line only for an exact text match. Nothing here listens, and the importer and the fine-tune never read the `ack/` folder. (Spoken lines themselves rotate through eight scratch files in `%LOCALAPPDATA%/SkynetOS/voice/spoken/`, overwritten, as `latest.wav` was.) |
| A clip enters a profile only by import or by the RECORD press | `npm run profile:import` reads a dropped AIFF or WAV, writes one 16 kHz WAV into the profile folder and never modifies, moves or deletes the original; its only network call is `--transcribe` to whisper-server on 127.0.0.1. Nothing is uploaded anywhere |
| The synthesis server is started by SkynetOS, never installed by it | `startSynthServer` in services/speech.ts runs `tools/speech-server.py` from the venv only if the venv exists; the download is `npm run speech:install`, William's own command. The server binds 127.0.0.1 and reads only the profile folders. VoiceStudio is neither started nor installed by SkynetOS: on the `voicestudio` backend `startSynthServer` only reports VOICESTUDIO NOT RUNNING, and Windows' voice speaks until William opens it |
| A model composes a reply to William's own sentence, and nothing more | `converse:ask` is user-only (neither AGENT_METHODS nor REMOTE_METHODS; `test/jarvis-voice-contract.test.ts`); the sentence came from the wake word, the follow-up window, or his typing. `claude -p` runs with `--strict-mcp-config` on an empty server set, `--permission-mode dontAsk`, `--tools ""` and every tool disallowed by name, and since 2026-09-27 with `--safe-mode` (no CLAUDE.md, skills, plugins, hooks or memory), `--system-prompt` (the JARVIS register is the whole system prompt), `--no-session-persistence` and thinking off (`headlessClaudeArgs`, packages/shared/converse.ts; a CLI that does not know those falls back to the older list), so it can neither act, open the Face, nor start speech: main speaks the trimmed reply (two sentences, 240 characters) and appends the exchange to `userData/conversation.jsonl`, never to the repo. The Face is reached only by saying "ask the face …". Since 2026-09-27 the prompt carries a read-only BOARD block (at most 3,000 characters, `boardBlock` in packages/shared/board-context.ts): the room and its path, the selected node with its path or URL, every node on the board as designator, name and kind (at most 60), the root board's rooms, the sessions and whether they run, and what JARVIS is doing. It comes from `board:context`, which only the board window may send (user-only, `registerIpc` checks the sender; neither AGENT_METHODS nor REMOTE_METHODS; `test/jarvis-voice-contract.test.ts`), is held in memory by main and written nowhere; nothing in it can act |
| A voice is never a real person's without consent | Profiles are datasets William records of his own voice. A voice trained on an actor's lines was asked for and is not built (docs/11 § Speech) |
| Desktop control is OFF by default and has one switch | `desktop.enabled`, written only by the user-only `desktop:setEnabled` (the DESKTOP switch), the tray menu's Desk control (main-side, no channel), or the file. Off, every plan is refused in words |
| It launches only what is in the Start Menu, or what William listed | `launch` names a catalogue entry (`.lnk` under `Start Menu\Programs`, or `settings.desktop.apps`); there is no step that runs a path or a shell string. Installing a program is the consent to launching it by voice |
| It can be stopped from the keyboard at any moment | Esc in the hologram window, "stop", or the switch: `desktop:halt` between steps, and the helper's current mouse move is cut. At most 12 steps per plan |
| It never closes a program or answers a dialog | `alt+f4` is refused by the helper; no step clicks a confirmation the user did not ask for. A plan that needs a dialog answered stops there and says so |
| The window tracker stays read-only | Desktop control is a separate sidecar. `window-tracker.ts` still contains none of `SendInput`, `SetWindowPos`, `SetForegroundWindow` …, and `test/avatar-window.test.ts` holds it |
| **Action recording is a keylogger while lit, and only then** (built 2026-09-26, TRAIN ACTION) | `desktop:recordStart` is user-only (the button in the DESK panel, or "Jarvis, watch what I do"); the light is on the button the whole time. The helper records cursor, clicks with their UI Automation target, wheel and keys only between start and stop, and PAUSES itself, emitting only a `paused` marker, while the foreground title matches `password|passcode|sign in|log in|login|2fa|verification code`. Recordings and replay logs go under `%APPDATA%/SkynetOS/desktop/recordings/`, never the repo, never a prompt. No channel deletes one (`test/jarvis-voice-contract.test.ts` holds that `desktop:actionDelete` does not exist); William deletes the file. **Teach by voice (2026-11-12, services/teach.ts)** is the same light by another door: "teach you to <name>" calls the same `startRecording`, the helper pauses over the same titles, and "that's it" saves the recording under that name at once (a taken name gets " 2"; nothing is replaced or deleted), reads the steps back, and asks "Shall I do it back?". Only a "yes" in the very next turn replays it, through `runSavedAction` under the desktop switch, the halt, and the step and time caps; "no" or any other sentence leaves it saved and does nothing. The name and the sentence go into the phrasebook as text (`action` kind, the recording id); no audio, nothing uploaded |
| A replayed action obeys every rule a spoken plan does | `desktop:actionRun` runs under `desktop.enabled`, the shared halt (Esc, "stop", the switch), at most 400 steps and 120 s, and refuses `alt+f4`, `win+l`, `ctrl+alt+delete`, `ctrl+shift+esc`, bare `win`, `win+r`, `win+x`; it never types into a window whose title matches the sign-in pattern. Each step's adaptation tier (`element` by UI Automation name, `window` by relative position, `screen` by raw coordinate) is written to `<id>.replay.log` |
| Dictation opens the microphone on a press or a hotkey, nothing else | `dictate:toggle` is user-only (the DICT button, `Ctrl+Alt+D`, or "Jarvis, take dictation"); takes of at most 15 s chained to 60 s through the existing capture window; whisper on 127.0.0.1; the text is typed into the focused window by SendKeys and written nowhere. A second press stops at the next take boundary |
| Levels are numbers, never audio | `speech:levels` (from the WAV main already holds, or an envelope from the Windows voice's word boundaries) and `voice:levels` (an AnalyserNode in the capture window, accepted only while a capture is open, `VOICE_METHODS`) carry eight band magnitudes and an rms at 30 Hz to the hologram. Nothing is recorded to produce them |
| The globe shows what Claude touched, not what a system file says | The activity feed tails `~/.claude/projects/**/*.jsonl` read-only, from the end at start. Every path gets a pin and an icon; contents are read for the centre panel only under `trustedRoots()` (dev roots, the user profile, the data home), capped at 512 KB, never for PDFs or Office files. The only file it writes is `userData/globe-atlas.json` |
| The session picker narrows the view, never the tailing (2026-09-27) | `hologram:setSessionFilter(id \| null)` is user-only (HOLOGRAM_ALLOWED; neither AGENT_METHODS nor REMOTE_METHODS, `test/jarvis-voice-contract.test.ts`) and accepts only a session id the feed has already seen, or null for ALL. It changes which accesses reach the centre and which pins stay in orbit; every transcript is still tailed, nothing new is read, and it writes nothing |
| Only William picks the Windows voice (2026-09-27) | `speech:setVoice(name)` is user-only (the TRAIN panel's voices dropdown; same test) and writes `speech.voice` only with a name from the installed list the sidecar reported, or '' for "choose". The "This is <name>." it says afterwards is a `speech:say` from his own click. The DESK layout is remembered in `hologram.desk` through the existing user-only `hologram:setDesk`; no other channel writes either setting |
| "Shut yourself down" is the program, never the machine | `{op:'shutdown'}` and `hologram:shutdown` both end in `shutdownHologram()`: halt, stop speaking, voice off, `hologram.enabled: false`, window closed. A sentence that pairs shutting down with "computer", "pc", "machine", "windows" or "system" is refused in words. SkynetOS itself is untouched while the board is open; with no board open it quits, since nothing is left (Voice only, next row) |
| **Voice only: JARVIS without the board** (2026-11-11; docs/11 § The window → Voice only) | Adds no channel and widens no grant: the JARVIS window keeps exactly `HOLOGRAM_ALLOWED` (`isHologramSender` does not depend on the board), `turn:report` and `board:context` stay the board window's alone, and `test/voice-only.test.ts` holds that `command:apply`, `node:open`, `terminal:open`, `session:start`, `prompt:send` and `desktop:run` are still not on it. `--voice-only` (the executable, `npm run voice`) and the tray's "JARVIS Voice only" write no setting and never switch the microphone on: voice comes back as it was left. Without a board the cameras stay closed (closed when the board closes, restored when one opens). A sentence with no board is resolved in main by the board's own grammar over the root board read-only, and carried out only through the main functions the user-only channels already reach, under their own switches, caps and halts (`routeWithoutBoard`, packages/shared/voice-only.ts; services/voice-only.ts); every board edit, board-by-voice op, view action and the Face's "ask the face …" is answered "The board is not open." and reaches neither the command bus nor `prompt:send`; a spoken deletion is still refused in words. `voice:typed` no longer requires a board window; it is still user-only and callable only by the board and the JARVIS window. Quitting is one pure rule, `shouldQuitOnClose`: SkynetOS runs on with no window only while voice is on AND the tray icon exists, so a microphone is never left listening behind nothing William can see or quit from. A second launch with `--voice-only` opens JARVIS in the running copy instead of replacing it (`secondLaunchAction`) |
| The planner writes steps, it does not act (M13.3, built 2026-09-27; no plan has run against the desktop yet) | `desktop:plan` is user-only (the board and the hologram window; neither AGENT_METHODS nor REMOTE_METHODS; `test/planner.test.ts`) and does nothing unless `desktop.enabled` is true, `desktop.planner` is not false, and the sentence starts with a desktop verb. Headless `claude -p` answers with a plan, run exactly like `converse:ask`: the prompt on stdin, `--strict-mcp-config` on an empty server set, `--permission-mode dontAsk`, every tool disallowed, 30 s; it sees the window titles (a sign-in window's hidden), monitors, catalogue names, its own last 10 log lines (20 before 2026-09-27), at most 15 windows, the catalogue names that share a word with the sentence plus 20 others, and up to three saved actions' summary lines with every coordinate scrubbed, and no screenshot. `normalisePlan` passes only `launch` (a catalogue entry, never a shell, an interpreter such as Python, IDLE or Git for Windows, the Run dialog, Control Panel or Administrative Tools, or a path), `focus`/`place` by title, `uiaClick` (a control by UI Automation name, never one that answers a dialog or closes something), `keys` (≤ 500 characters, or a chord that is not refused, not ctrl+w/ctrl+q/ctrl+f4/alt+space, and has no Windows key) and `wait` (≤ 3 s), and since 2026-11-11 `url` only for a catalogued bookmark or named site, by its exact name (the bookmarks row below); if it drops anything, or the plan is over 12 steps, NOTHING runs and the reason is said. A question is spoken and nothing runs. Otherwise the line is spoken from main, main waits for the speech to finish and 1.5 s more (400 ms before a single-step plan, since 2026-09-27), a halt in that window cancels, and `runPlan` runs it under the same switch, cap and halt. At run time a `keys` step refuses a sign-in window or a shell or interpreter process in front. Each sentence is logged to `%APPDATA%/SkynetOS/desktop/planner.log.jsonl`, never the repo |
| **Reaching into a window by rule** (2026-09-27; docs/11 § Reaching into windows) | "press / hit <key> in <app>", "scroll … in <app>", "click <control> in <app>", "type <text> in <app>" become exactly two steps, `focus` with `focusByPointer` then the action, under `desktop.enabled`, the halt and every run-time check a plan already has. The pointer travels visibly to the window and clicks only its title bar, and only when Windows refuses the foreground. Refused in words: any chord `plannerChord` refuses, a control that answers a dialog or closes something, a sign-in window, typing into a shell (`parseReachCommand`, `test/reach-grammar.test.ts`) |
| **`dictate:setTarget`: dictation into a named window** (2026-09-27) | User-only (the board and the hologram window through `HOLOGRAM_ALLOWED`; neither AGENT_METHODS nor REMOTE_METHODS; `test/jarvis-voice-contract.test.ts`). Aims dictation at one window by title (`{title, process, hwnd}`), which is brought forward before each take is typed by the existing SendKeys path; "send it" presses Enter there; "stop transcribing" clears it. Needs `desktop.enabled`, because it brings another program forward. Never a sign-in window; never a bare shell, where a dictated line and Enter would run: a shell window is accepted only when it is a SkynetOS session window ("SkynetOS - <designator> - <name>"), whose prompt is Claude Code's. A closed window is said aloud and cleared, and that take is typed nowhere. Per app run: nothing is written (`dictate-target.ts`) |
| **`hologram:split`: JARVIS beside a chip's terminal** (2026-09-27) | User-only (same allowlists, same test). Moves the named terminal to monitor one's left 62% and the JARVIS window into the rest, under `desktop.enabled`; never a sign-in window. The SPLIT layout writes nothing: `hologram.desk` stays written only by `hologram:setDesk` (the test holds that no other hologram channel names DESK), `hologram.size` only by the `resize` handler, which does not save in SPLIT; leaving SPLIT restores them (`window-split.ts`, `hologram-window.ts`) |
| **The board by voice, on every board** (2026-09-27) | Adds no channel. Reads every board read-only (`board:load`, `board:loadRoom`, as the command palette). Navigation, select, inspect and zoom are view changes. "Open <node>" is `openNode` as a click, so a launch outside the rules still raises its confirmation ON SCREEN, and voice never answers it. A write by voice is a rename or a note only (`boardWrite` builds a `node.update` and nothing DESTRUCTIVE), READ BACK in one line ("Renaming … to …. Go?") and applied through `command:apply` with actor `user` only after a spoken "go" / "yes" / "do it" within 45 s; "no", "cancel" or "stop" drops it. That "go" is a separate path from the deletion dialog and cannot reach `command:confirmDestructive`: the edit is checked against DESTRUCTIVE when it is built, when it is held and when it is sent. A deletion by voice (delete, remove, get rid of, erase, unapprove …) is refused in words: "I don't delete by voice." Moving a node between rooms is refused in words: the bus has no such command (`board-voice.ts`, `boardVoice.ts`, `test/board-voice.test.ts`) |
| **Action memory** (2026-09-27) | A planner plan that ran to completion is kept in `%APPDATA%/SkynetOS/desktop/action-memory.json` (never the repo, at most 200) under a filler-insensitive key, and reused for the same sentence without the model ("Same as last time."): re-checked by `normalisePlan` first, then the same read-back pause, switch, cap and halt as any plan. A failure evicts it. No channel reads or writes it; William deletes the file (`action-memory.ts`, `test/action-memory.test.ts`) |
| **The browser opens a catalogued bookmark or a named site, never a dictated URL** (2026-11-11; docs/11 § Desktop control → Bookmarks by voice) | Adds no channel. The catalogue is the twelve named SITES plus William's bookmarks: Firefox's `places.sqlite` (the profile Firefox uses), whose WAL and database are COPIED to `%APPDATA%/SkynetOS/bookmarks/`, opened `readOnly` with `node:sqlite`, and the copy deleted; Chrome's and Edge's `Bookmarks` JSON, read as text. Firefox's and Chrome's files are only read. Held in memory, refreshed every 10 minutes when a file changed; the log carries counts, never a title or an address. A `url` step is checked three times: the grammar makes one only from a catalogue entry (`catalogueIntent`, intent.ts); `normalisePlan` keeps a planned one only for a catalogue name or address and rewrites it to the catalogue's own address; `runStep` refuses any address not in the catalogue at run time, whatever made the plan (`desktop:run` included), and hands an address only to a program that is a browser (a planned or spoken "in PowerShell" is refused). The planner's prompt carries at most 8 bookmark NAMES that share a word with the sentence, never an address. A sentence that names a browser or says "bookmark" is never a board node's (`test/intent-bookmarks.test.ts`, `test/planner-bookmarks.test.ts`, `test/bookmarks.test.ts`) |
| **The phrasebook holds text only** (2026-11-11; docs/11 § Desktop control → The ask, and the phrasebook) | When JARVIS is unsure (two candidates within 6 points, or a best match under 80 of 100) he asks one question of at most three options and nothing runs; only the very next turn, within 45 s, may answer it, and the answer is carried out by the same rules as the sentence would have been (a page through `runPlan`; a node as the typed line "open the <name> node" through the turn engine and the board's own grammar). The pair is appended to `%APPDATA%/SkynetOS/phrasebook.jsonl`: the normalised sentence, the kind (`url`, `node`, `plan`) and its id (the catalogue address, `<board>/<node>`, or the action-memory key), and the ISO date; no audio, no time of day, at most 2,000 lines, oldest dropped, never uploaded, never the repo. A learned pair is applied without the model only while what it meant still exists and still passes the rules above; a learned plan is reused for another phrasing only at 0.92 similarity and never when it types text. "Forget that" removes the last pair (and a plan's action memory). No channel reads or writes the file; William deletes it (`phrasebook.ts`, `test/phrasebook.test.ts`) |

## Streaming safety
You will put this on stream. Add a `Stream mode` toggle that: hides the full path column in the inspector, blurs nothing (no blur — it *hides* rather than obscures), suppresses toast contents to a generic "Activity", and disables the claude.ai webview from rendering conversation text until you re-enable it.
