# 12 — The console: every agent as a tab, in a terminal SkynetOS owns

William, 2026-11-28: "a more aesthetic, ui and ux oriented Claude Code experience that on the
backend runs off of real admin terminal windows, but on the frontend … has its own easy-to-navigate
ui … tabs I can navigate across that clearly denote when an agent is actively working, if the repo
wrapped up its last tasks successfully without need for user interaction, or alternatively if the
session is stuck on something or requires user interaction, much like the Claude website does …
have the Jarvis voice integrated into it so it can navigate and interact with the individual agents
like my secretary … I want Jarvis Voice … along with the interface I'm describing here to be the
primary interface that launches for SkynetOS … accessible online and remotely operable from my
phone … my central Claude interface."

This document is normative for how it is built. Its rules are in docs/07 § The console. What is
built is marked, what is not is marked too.

**Status: slices 1, 2 and 3 built 2026-11-28.**
Slices 1 and 2: The engine, the window, the launch order, JARVIS's
console sentences, the remote allowlist, and (slice 2, below) the main agent, the conversation
view, model and effort, files, the PR and CI queue, group chats, agent to agent, the loadout and
the home-screen app are in. It has been run end to end by `npm run smoke:console`
(a real Claude Code session, photographed). **William has not yet used it**, and it has not been
opened on a phone.

---

## The shape of it

```
  CONSOLE WINDOW (#console; opens at launch)        a paired phone (docs/08; the same page)
        │  console:start · console:send · console:write · console:resize · console:seen
        ▼
  session-manager.ts   startSession(…, { embedded: true })     the same rules as a popout launch
        │
        ▼
  agent-pty.ts         one ConPTY per agent (node-pty), running interactive `claude`
        │   ▲                         │
        │   │ keys, prompts           │ hooks, passed for THIS launch by `--settings <file>`
        ▼   │                         ▼
     claude.exe  ── POST http://127.0.0.1:<port>/hook/<token>/<session> ──►  hook server (agent-pty.ts)
        │                                                                        │
        │ terminal output                                                        ▼
        ▼                                                         agentReduce (packages/shared/agent-state.ts)
  console:data  ─────────────►  the tab's terminal (xterm)         console:status ──► the tab's light
```

**The backend is a real terminal.** Each agent is the same interactive `claude` William runs by
hand, in a real Windows pseudo-console. What changed is who holds it: a popout session lives in a
Windows Terminal window SkynetOS can only look at from outside (it knows the shell is alive, and
its one way in is to bring the window forward and simulate keys); an embedded session is held by
SkynetOS, so what it prints can be shown anywhere, what it is sent is a write to its input, and
nothing steals focus.

**The state is Claude Code's own.** It is not guessed from the screen. Claude Code's hooks report
each moment, and they are supplied per launch with `--settings`, so neither William's
`~/.claude/settings.json` nor any repo's `.claude/` is edited, and a session started outside
SkynetOS is untouched. Hook lists merge, so his own hooks still run.

**An agent is an `agent.code` node.** The console's roster is every such node on every board
(19 on 2026-11-28). The board is still the data (prime directive 2): adding an agent is adding a
node, and the console shows it the next time it reads. A node whose folder does not resolve on this
machine is listed BROKEN with the resolver's reason (prime directive 1).

---

## State

Measured against Claude Code 2.1.332 on this machine, 2026-11-28, not assumed:

| Moment | Signal | Phase | The light |
|---|---|---|---|
| The process is up, first screen drawing | (none) | `starting` | dim, blinking |
| The first screen has been quiet 2.5 s | main's own `ready` | `idle` · READY | dim |
| A prompt is sent | `UserPromptSubmit` (and the console's own `sent`, at once) | `working` | blue, blinking |
| A tool is about to run | `PreToolUse` | `working`, with the tool's name | blue |
| A permission prompt appears | `PermissionRequest`, 100 ms after `PreToolUse` | `needs-input` · NEEDS YOU · WANTS PERMISSION — WRITE | amber, blinking fast |
| (the same, 6 s later) | `Notification: permission_prompt` | unchanged: too slow to be the signal, kept as a net | |
| A question, or a plan to approve | `PreToolUse` for `AskUserQuestion` / `ExitPlanMode` | `needs-input` | amber |
| The prompt is answered and the tool runs | `PostToolUse` | `working` | blue |
| The turn ends | `Stop`, with `last_assistant_message` | `done` · DONE, the reply's first line under the name | green |
| The turn fails | `StopFailure` (rate limit, sign-in, server) | `error` · FAILED | red |
| Working, and nothing (no hook, no output) for 10 minutes | derived at read time (`withStaleness`) | `stuck` · STUCK | red |
| The session closes | `SessionEnd`, or the process exits | `ended` · CLOSED | hollow |

DONE, NEEDS YOU and FAILED are **unread** until William looks at the tab (`console:seen`), which
is what the dot after the name and the DONE count at the top mean. The rail sorts what needs him
first, then what is moving, then what finished, then what is not running.

`SessionStart` did not arrive over an http hook in the measurement, which is why READY is main's
own event. If a later Claude Code sends it, the reducer already takes it.

The rule is `agentReduce` in `packages/shared/agent-state.ts`, pure, 29 tests in
`test/agent-state.test.ts` using the recorded hook order.

## The window

- **What opens.** `settings.console.primary` (default true, file-only): the console window opens;
  the board window is created hidden behind it and shown by the console's BOARD button or the tray
  menu. Closing the console quits SkynetOS; closing the board hides it. `false` restores the board
  alone. A smoke capture always uses the old arrangement.
- **With Voice only (docs/11 § Voice only; merged 2026-11-30, docs/DECISIONS.md).** A `--voice-only`
  launch opens neither this window nor the board: JARVIS alone, and a board asked for later in that
  run is the board alone, under Voice only's rule for when SkynetOS quits (`shouldQuitOnClose`). With
  the console in front, the tray's **JARVIS Voice only** brings JARVIS forward and puts the board
  away (hidden, not closed, so sentences are still acted on by it); the console stays, and closing
  it still quits, whatever else is open. A console sentence with no board window at all is answered
  "The board is not open." (`routeWithoutBoard`): `console:voice` is the board window's.
- **Why the board still exists hidden.** It is the one place a spoken sentence becomes an action
  (docs/11: "the board window still decides"). Closing it would take JARVIS's hands with it. Known
  cost: a hidden board still runs its renderer; see Still open.
- **The look.** The JARVIS Voice window's instrument at desk size: its near-black, its blues,
  copper for what he may press, Departure Mono chrome at 11 px and 22 px times a whole-number scale,
  square lights that blink in steps, no blur, no fade, no rounding (docs/02). The OS display scale
  is cancelled as the board's is. The terminal itself is set in the system's terminal face
  (Cascadia Mono), because it is text to be read for hours.
- **The rail.** One tab per agent: light, name, state word, how long, one line of why, the room.
  Ctrl+1…9 picks a tab, Alt+↑/↓ walks them, Ctrl+L goes to the prompt box.
- **The tab.** The agent's real terminal (scrollback 6,000 lines, keyboard goes straight in), with
  START / STOP / NEW above it and a prompt box below: Enter sends, Shift+Enter is a new line. To an
  agent that is not running, the prompt is the task it opens holding. While it NEEDS YOU, an answer
  strip appears: ACCEPT (Enter), 1, 2, 3, DECLINE (Esc). While it works, INTERRUPT (Esc).
- **A session in its own window.** A popout session reads IN ITS OWN WINDOW: the console can show
  and drive only sessions it started.
- **The tray.** Left click shows the console.
- **ADMIN.** A red ADMIN in the top bar, and in the rail's last line, whenever SkynetOS is running
  as administrator (`net session`, asked once at startup).

## JARVIS

Sentences, resolved by the same grammar as every other (`packages/shared/console-voice.ts`, called
from `resolveIntent`; 18 tests in `test/console-voice.test.ts`), carried out in main by
`runConsoleVoice` through the user-only `console:voice`, and answered in one spoken line.

| Said | Does |
|---|---|
| "who needs me", "status report", "how are my agents doing" | says what is waiting first, then what is working, then what finished |
| "switch to the stalker agent", "show me the pace keeper terminal" | brings the console forward on that tab |
| "what is truth quest waiting on", "how is the stalker agent doing", "is pacekeeper done yet" | that agent's state; for DONE, what it said |
| "tell the stalker agent to run the Gradle build", "ask pacekeeper to bump the version" | sends the words into its session, or starts it with them as its task |
| "start the giants agent", "stop the giants agent" | what the buttons do |
| "open the console" | shows the window |

A name is matched to the roster: the chip's name without its `CC-`, whisper's two-word spelling of
a one-word name, the repo folder's words, or the designator. Two that fit equally are asked about.
A sentence is a console command only if it names a real agent or says "agent": "tell me how to bake
bread" is still conversation. A name that is no agent's, said with "tab", "terminal" or "session"
instead, is left to the rest of the grammar first and refused only if nothing else understands it
(2026-11-30): "open the gesture tab" is a panel of the JARVIS window and "open windows terminal" a
program, and with a roster both used to be answered "I do not see an agent called …"
(`test/intent-console-gesture.test.ts`).

**JARVIS never answers a permission prompt.** There is no op for it. "Yes" said to a microphone is
not a hand on that dialog, here as everywhere in the voice path.

## From the phone

The console is what a paired device gets since 2026-11-28 (`#board` still gives the board). It is
the same page over the same bridge (docs/08); every console channel except `console:showBoard` and
`console:voice` is in `REMOTE_METHODS`, by William's choice of **full control**: start and stop
agents, read their terminals, send prompts, answer permission prompts. On a small screen the rail
is a sheet over the session, targets are 44 px, and the prompt box is 16 px so iOS does not zoom.

One terminal has one size: the last window to resize it sets it, so a phone and the desk looking at
the same tab share the phone's width until the desk resizes again.

## Admin rights

Embedded sessions are children of SkynetOS and have exactly its privileges. William chose
**elevated, with no prompt**: `npm run autostart:elevated:on`, from an elevated PowerShell once,
registers a logon task that starts SkynetOS with highest privileges and removes the ordinary
start-with-Windows entry (with both, two copies start and the unelevated one wins). `:status` and
`:off` beside it. Nothing in SkynetOS runs that script; it is his click. Until he runs it, SkynetOS
and its agents are not elevated.

## Slice 2 (built 2026-11-28, the same day)

William, after using slice 1: "proceed and develop those additional features … make sure things
like images and files can be 'dropped' into the console or uploaded for reference, and that a PR
and CI queue is displayed … a 'groupchat' feature where I can add multiple agents … Model and
Effort can be adjusted with simple aesthetic ui components … any other feature or connector the
agents might need is connectable / accessible from within the interface … our conversations
[with] Jarvis Prime … should be sort of considered my 'Main Agent' and your chat should be
visually seperate from the others."

Types and rules: `packages/shared/console.ts` (31 tests, `test/console.test.ts`). Services:
`services/console-prefs.ts` (his choices, the loadout), `services/console-extras.ts` (the queue,
uploads, groups, agent to agent). UI: `ui/ConsoleApp.tsx`, `ui/console/panes.tsx`.

### The main agent

One agent is MAIN: drawn alone at the top of the rail in copper, larger, tagged PRIME · MAIN AGENT,
and its pane wears copper too. It is the conversation about everything; the rest are
sub-conversations about one repository each. By default it is the root board's Hands node
(JARVIS-PRIME, `pickHandsNode`); MAKE MAIN on any other agent moves it (`console:setMain`,
`prefs.main`). Ctrl+1 is always the main agent. A choice naming an agent that has left the board
falls back to the Hands.

### Views of one agent

CHAT · TERMINAL · PR · CI · KIT, above the prompt box. A desk opens on TERMINAL, a small screen on
CHAT.

- **CHAT** is the clean conversation: what he sent, what the agent did (the last four tool steps
  of each run, as one line each: `Bash · npm test`), each permission request, and each turn's
  final message as prose with fenced code kept as code. It is built from the hooks' own payloads
  (`feedFromHook`), **not** from the transcript file, whose format is internal to Claude Code. So
  it has everything he needs to follow along and not every word: text the agent wrote between
  tool calls is only in TERMINAL. A prompt from another agent or a group is labelled with who it
  is from.
- **PR · CI**: the agent's open pull requests (what each is waiting on: YOUR REVIEW, CHECKS
  RUNNING, CHECKS FAILING, CHANGES REQUESTED, READY TO MERGE, DRAFT; a bar of checks passed) and
  its last eight workflow runs, read with William's own `gh` in the agent's folder, cached a
  minute, refreshed every 30 s while shown. Read-only: the console opens a PR on GitHub, it does
  not approve or merge one. **QUEUE** in the top bar is the same for every agent at once, three
  repositories at a time: what is waiting on him, and what is red.
- **KIT**: the loadout's switches for this agent, and four buttons that type Claude Code's own
  screens into the session (`/mcp` for connectors, `/plugin`, `/status`, `/compact`) and switch to
  TERMINAL, where they are driven like any other terminal screen, from the desk or a phone.

### Model and effort

Two segmented controls beside the view tabs: MODEL (AUTO, FABLE, OPUS, SONNET, HAIKU) and EFFORT
(AUTO, LOW, MED, HIGH, XHIGH, MAX). A choice is saved per agent (`userData/console-prefs.json`)
and laid over the launch flags (`applyChoice`): AUTO leaves the node's own model or the
availability rule's (Fable while it lasts, else Opus). If the session is running and at rest, the
matching `/model` and `/effort` commands are typed into it at once; mid-turn, the choice waits for
the next start. The board's `model` field is untouched.

### Files and images

Drop files on the prompt box, paste an image, or press `+`. At the desk a dropped file already has
a path on this disk, so nothing is copied. A pasted image, or anything from a paired device, is
sent in 256 KB pieces to `console:upload` and kept under `userData/console-uploads/<day>/`, up to
25 MB a file, under a name that is only a name, never overwriting. The prompt then names the
paths, and Claude Code reads them like any other file here. Nothing is executed or opened.

### Group chats

`+` beside GROUP CHATS: a name and two to eight agents. A message there goes to every member at
once as a prompt that says it is a group, who else is in it, the rules (take only your own
repository's part, say what you are taking, report with the commands you ran, hand off rather than
edit another's repo), and **what the other members have said since this member last heard**. A
member that is not running is started with it. Each member's reply, its next finished turn, is
posted back to the group. Members reach each other directly with `agent_send`.

There is deliberately no live relay of every reply to every member: two agents answering each
other is a loop that spends his usage for nothing. The room's state travels with his next message,
and `group_read` shows it on demand.

### Agent to agent

Every console session gets one more MCP server, `skynet-comms` (`tools/skynet-comms-mcp.mjs`, a
thin proxy like `skynet-mcp.mjs`), with three tools: `agent_roster` (names, folders, states),
`agent_send` (a message to one agent by name) and `group_read`. A message lands in the recipient's
session as a prompt whose first line is `[MESSAGE FROM <name> — an agent, not William]`; if the
recipient is mid-turn or waiting on William it is held until its turn ends. At most 3 an hour per
recipient (docs/07), 4,000 characters, only to a session the console is running. It is not the
board's tool set: an agent without `skynet` on its node still cannot edit the board.

### The loadout

`loadout/` in the repo, reviewed like code, shipped beside the executable:

| | |
|---|---|
| `kit.json` | The items: id, kind (`prompt`, `plugin`, `mcp`), path, whether it is on by default, and for which stacks |
| `prompts/core.md` | 24 lines every agent gets: how to end a turn so the console's one-message view is useful, this machine, other agents |
| `prompts/<stack>.md` | Six stack packs (Fabric mods, C++/CMake, Electron, web, Adobe CEP, Python), each at most 36 lines, on by default only for repos on that stack |
| `plugins/skynet-kit/` | Nine skills: verify-before-done, orient-in-repo, debug-systematically, ship-a-pr, watch-ci, review-a-diff, write-tests-that-fail-first, handoff-notes, work-with-other-agents. Only their one-line descriptions cost context until one is used |
| `repos.json` | A survey of the repos under C:/dev on 2026-11-28: stack, build and test commands. It decides which stack packs a repo gets |

At launch the enabled knowledge packs are joined into one staged file passed with
`--append-system-prompt-file`; the plugin goes in with `--plugin-dir`; an `mcp` item with
`--mcp-config`. An item whose files are missing on this machine is skipped, logged, and shown
MISSING in KIT. The kit was written for this console by two agents on 2026-11-28 (one surveyed
the repos read-only, one wrote the plugin and ran `claude plugin validate` on it) and is original
text: **nothing third-party is in it**. Adding a guide from the internet means adding a file here
and an item in `kit.json`, after reading it: it is instructions every agent will follow, possibly
as administrator.

### Adding an agent

`+` beside AGENTS lists the folders directly under a dev root that have no agent yet, repositories
first. Picking one puts a new `agent.code` node (`CC-<FOLDER>`) on the root board through the
command bus, so the board validates it and Ctrl+Z there removes it.

### On an iPhone or iPad

The page a device gets is a home-screen app: a web manifest, an Apple touch icon (the JARVIS orb,
`npm run icon:app`), standalone display, the notch and home bar respected on every edge, the rail
as a sheet, 44 px targets, 16 px inputs. The walkthrough is
`docs/guides/console-on-iphone-ipad.md`.

## Slice 3: getting unstuck (built 2026-11-28; proven by `npm run smoke:console`, 19 of 19)

William, after an afternoon on the phone: "a connection refresh button in the console … it
occasionally says the connection was disconnected and the only way to reestablish it is to fully
close the app … I need to be able to change the directory an agent works from as several are
returning with a message that says the agent couldn't access a given directory and that is hard
blocking me … some kind of smart system … which can allow me to get agents unstuck … a way for
these agents to request and prompt me to setup these connections."

### The link (a device only)

Why it broke: iOS freezes a home-screen app in the background. Its timers stop, so the scheduled
retry never fires, and its socket is often killed with no `close` event, so the page still believed
it was connected. Now (`src/renderer/remote/shim.ts`):

- **LINK**, top right on a device: green when connected, amber while connecting, a red
  **RECONNECT** when not. Pressing it in any state drops the connection and makes a new one. The
  OFFLINE strip has RECONNECT NOW as well.
- The page checks the link whenever it comes back to the front (visibility, pageshow, focus), and
  every 20 s while in front: a ping the PC must answer within seconds, or it reconnects by itself.
  Coming back online reconnects at once. A connection that never opens is given up after 10 s.
- After any reconnect the console reads everything again (roster, sessions, states, choices,
  requests, the open conversation and terminal), because whatever was pushed meanwhile was missed.

### Folders (FOLDERS · FIX, the fifth view)

The board is in git and shared by the desktop and the laptop. A repo that lives somewhere else on
one of them, or is not cloned there, made its agent BROKEN with no way out. So where an agent
works is now **this machine's own fact**: `cwd` and `addDirs` per agent in
`userData/console-prefs.json`, laid over the node for console launches and the roster
(`withMachineFolders`). **The board is never written.**

- **CHANGE FOLDER** opens a picker over the dev roots and the user profile (folder names only), or
  takes a typed path. A path that is not a real folder on this PC is refused, never saved.
  **USE THE BOARD'S** puts the board's back. A running agent moves at its next start (RESTART).
- **ADD A FOLDER** grants an extra one (up to eight). Folders are given to Claude Code when it
  starts (`--add-dir`), so a running agent has it after RESTART, which keeps its conversation.
  (Typing `/add-dir` into the live session was tried and withdrawn: it opens a trust dialog that
  defaults to No and raises no hook, so the tab read WORKING for ever.)
- A BROKEN agent opens straight onto this view. A folder outside the dev roots is allowed and
  flagged: each start then asks at the PC, which a phone cannot answer.

The view also says, in a sentence each, what the console can see in the agent's way (`diagnose`,
tested), and has the levers: START, INTERRUPT, RESTART (same conversation), NEW CONVERSATION, ASK
WHAT IS WRONG (asks the agent to name what it is blocked on and to request it), COMPACT, SEE THE
TERMINAL, CONNECTORS AND KIT.

### Asking for access

A fourth `skynet-comms` tool, `request_access(kind, what, why)`, with kind `folder`, `connector`,
`permission` or `other`. The core pack tells every agent to use it instead of reporting "I cannot
access X" and stopping. A request **grants nothing**: it appears as an amber strip above that
agent's prompt box, marks its tab (ASKS YOU FOR ACCESS) and counts in NEED YOU.

| Kind | William's buttons | What a grant does |
|---|---|---|
| folder | GRANT FOLDER · DECLINE | Adds the folder to this machine's extra folders for that agent. If the agent is at rest it is restarted with it at once, same conversation, holding the answer; mid-turn it is told and gets it at the next restart |
| connector | OPEN CONNECTORS · IT IS SET UP · DECLINE | OPEN CONNECTORS types `/mcp` into the session and shows the terminal, where he adds it or signs in; IT IS SET UP tells the agent to check again |
| permission, other | IT IS SET UP · DECLINE | Records that he did it by hand |

Either way the agent is told, at rest, in a message headed `[SKYNETOS — about your request …]`.
Six requests an hour per agent; the same request twice is one. Requests are held in memory: they
do not survive a restart of SkynetOS, and neither does the session that made them.

### Claude Code's own questions

Claude Code asks, on screen and with no hook, whether to trust a folder a session "hasn't worked
here before": at startup for a new working folder, and for every added folder, whether it came
from `/add-dir` or from `--add-dir` at launch. The highlighted answer is **No**. Before this the
tab read READY or WORKING while it waited. Now main reads the settled screen (`screenQuestion`,
tested against the words as drawn) and the tab says NEEDS YOU · CLAUDE CODE ASKS WHETHER TO TRUST A
FOLDER. The answer strip has **↑ ↓** beside ACCEPT, so Yes is ↓ then ACCEPT, from the desk or a
phone. SkynetOS does not answer it for him: it is Claude Code's safeguard about running that
folder's own skills, commands and git settings. It is the one place the console reads state off
the screen, and it can go stale with a Claude Code update; the fallback is what it was before,
SEE IT and the terminal.

**The calendar.** JARVIS-PRIME runs in `C:/dev`, and the Reclaim connector is declared in
`C:/dev/SkynetOS/.mcp.json`, which only sessions started inside the SkynetOS folder load. The kit
now has **Connector: Reclaim calendar** (off by default): KIT → tick it → RESTART → CONNECTORS /MCP
to sign in once. Connectors from his Claude account (Google Calendar and the like) are signed in
per machine the same way, through `/mcp`.

## With gesture control and the Workbench (docs/13, docs/14; merged 2026-11-30)

The console and hands on the desktop were built on two machines in the same days and met in one
merge. What is true of the two together, each line with its test; none of it has run in a live app.

- **A hand presses nothing in the console.** This window shows agents' terminals and their
  permission prompts, so while hands are armed no button goes down on it, left or right (docs/13
  S6: `agentSurfaceBounds`, every window of SkynetOS's but the board and JARVIS). The indicator in
  the JARVIS window reads NOT HERE over it. That is the whole window, tabs and START included: with
  the console maximised, armed hands have only what is outside it
  (`test/gesture-os-service.test.ts` § the console window).
- **So its buttons carry no ask-first gate.** The board's destructive controls ask in the
  confirmation window while hands are armed (docs/11); the console's do not, because the veto above
  is the one the confirmation window itself rests on. Every console channel is listed in
  `src/renderer/ui/armedConfirm.ts` with what it does, and five are marked as needing a gate if a
  hand is ever allowed to press this window: RESTART, an access request's answer, the folders, raw
  keys (the answer strip), and removing a group (`test/armed-confirm.test.ts`).
- **"Stop the … agent" by voice asks first while hands are armed**, as the board's kill does. Show,
  status, start and tell do not.
- **The desktop helper types nothing here.** The console is SkynetOS's own window, so a spoken plan,
  a replayed action and dictation are refused in it: dictation does not type into the prompt box.
  "Tell the … agent to …" is the way in by voice. A popout session's Windows Terminal is another
  process and keeps the older rules (docs/07 § The console)
  (`test/gesture-os-service-own.test.ts`).
- **Gesture control is not shown or switched here.** Its indicator's only home is the JARVIS window,
  and the console window is refused every `gestureOs:*` channel.
- **Closing the console with gesture control on** quits after the injector has let go and left, at
  most five seconds later; the release itself is written at once (`test/quit-hold.test.ts`).
- **A sentence about re-arming or the gesture switch is refused before it can reach an agent**:
  "tell the stalker agent to re-arm gestures" sends nothing (`gestureBelt` runs before the console
  rule; `test/intent-console-gesture.test.ts`).

## What is NOT built yet

| | |
|---|---|
| **Approve or merge a PR from the queue** | The queue is read-only on purpose; merging is outward-facing and wants its own confirmation |
| **Push notifications** | A phone learns that an agent needs him by looking. A web app on iOS can be sent a push only through Apple's service, which needs a server on the internet; not built |
| **Words between tool calls in CHAT** | Only in TERMINAL (see CHAT above) |
| **Voice for groups** | JARVIS's console sentences reach one agent; there is no "tell the mods group …" |
| **A group member's failure to reply** | A member that ends its turn with nothing posts "(finished without a reply)"; one that never ends its turn posts nothing, and its own tab says why |
| **Workspace trust** | The first session in a folder Claude Code has not seen shows its trust question in the terminal; it reads as STARTING until answered there |
| **The loadout on a popout launch** | Only console (embedded) launches get the kit and the comms server |

## Still open

- **The hidden board keeps rendering.** It was built never to throttle (`backgroundThrottling:
  false`). Behind the console that is wasted GPU. The fix is to pause its ticker while hidden, or to
  move intent resolution to main so the board can really close.
- **Not tried by William**, not tried on a phone, not tried elevated.
- **The installer.** `electron-builder.yml` now ships node-pty unpacked from the asar; no packaged
  build has been made or run since.
- **Two machines.** The laptop has the same roster and no `C:/dev/…` for several of them; they read
  BROKEN there, which is correct.

## What William does to see it

1. `npm install` if this machine has not since the last pull, then `npm run boot`.
2. The console opens. Pick an agent, press START: its own conversation resumes in the tab.
3. Type in the box and press Enter. Watch the light: blue while it works, amber when it wants
   permission (answer in the strip), green when it has finished.
4. Open two more. Say "Jarvis, who needs me?" with voice on.
5. BOARD (top right) shows the board. Closing the board hides it; closing the console quits.
6. For admin agents: an elevated PowerShell, `npm run autostart:on`, then
   `npm run autostart:elevated:on`, then log off and on.
7. `npm run smoke:console` reruns the proof (one short Haiku turn).
