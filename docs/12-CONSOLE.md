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
the home-screen app are in. It was run end to end by `npm run smoke:console` on 2026-11-28
(a real Claude Code session, photographed). **William has not yet used it**, and it has not been
opened on a phone.

**The rule for typing into a session was rebuilt on 2026-11-30** (review 3, and review 4 the same
day: § Typing into a session). **None of that has met a live session or run in the live app.** It
was tested against terminals the tests draw and against a stand-in program; the smoke run has a new
step for it and has not been run since (§ The smoke run).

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
     claude.exe  ── POST http://127.0.0.1:<port>/hook/<token>/<session> ──►  hook server (console-hooks.ts)
        │                                                                        │
        │ terminal output ──► TermScreen: what is on its screen ──► readAgentScreen ──┐
        ▼                                                                        ▼    ▼
  console:data  ─────────────►  the tab's terminal (xterm)        agentReduce (packages/shared/agent-state.ts)
                                                                   console:status ──► the tab's light
```

**The backend is a real terminal.** Each agent is the same interactive `claude` William runs by
hand, in a real Windows pseudo-console. What changed is who holds it: a popout session lives in a
Windows Terminal window SkynetOS can only look at from outside (it knows the shell is alive, and
its one way in is to bring the window forward and simulate keys); an embedded session is held by
SkynetOS, so what it prints can be shown anywhere, what it is sent is a write to its input, and
nothing steals focus.

**The state is Claude Code's own**, told twice. Claude Code's hooks report each moment, and they
are supplied per launch with `--settings`, so neither William's `~/.claude/settings.json` nor any
repo's `.claude/` is edited, and a session started outside SkynetOS is untouched. Hook lists merge,
so his own hooks still run. And since 2026-11-30 main also FOLLOWS THE SCREEN: every byte a session
draws passes through the pseudo-console SkynetOS holds, so what is on its glass is known
(`TermScreen`, packages/shared/term-screen.ts) and one function says whether it shows a question
and what its prompt box holds (`readAgentScreen`, packages/shared/agent-screen.ts). The terminal
model is xterm.js's parser, state for state, because the tab's own view of the same bytes is
xterm.js; it is tested against xterm.js itself (`test/review4-screen-fuzz.test.ts`). The hooks say
WHAT is asked and are fast; the screen says THAT something is asked, and is the one of the two that
no other process can forge. Where they disagree, a question on the screen wins (§ State, and
§ Typing into a session).

A hook only reports. It cannot end a session (only its process exiting does), and what it says an
agent said is shown and never typed or quoted to another agent (§ State, § Group chats).

The `--settings` file holds the hook addresses and their tokens. It is named for the process that
wrote it, removed when its session ends, and any left by a SkynetOS that has gone are removed at
startup (`services/launch-settings.ts`). To the Workbench it is a credential, by where it lies and
by its name: never on the map, never opened by a deed (docs/07 § The Workbench).

**The same file carries the Workbench's hooks too (2026-11-30).** When its hook endpoint is
listening (`services/claude-hooks.ts`, started at launch before anything can start a session), an
embedded launch's `--settings` file has a second set of http hooks added AFTER the console's own
(`withWorkbenchHooks`), for the same session, to that endpoint: nine events, of which
`PreToolUse` is asked only for the two tools that are themselves a question. They feed the
Workbench's agents report (docs/14) and nothing in the console; the console's own hooks, port and
state are as they were. If they cannot be added, the file is exactly the one it always was. The
endpoint's one reply is a constant with no decision in it (docs/07 § The console). Verified against
`claude --help` of 2.1.332 and tested over loopback; not yet run against a live session from the app.

**An agent is an `agent.code` node.** The console's roster is every such node on every board
(19 on 2026-11-28). The board is still the data (prime directive 2): adding an agent is adding a
node, and the console shows it the next time it reads. A node whose folder does not resolve on this
machine is listed BROKEN with the resolver's reason (prime directive 1).

**Every launch opens in the console, and one agent has one session (2026-12-05).** William: "I
don't have agent terminal windows launching independently that I have to hunt down and close then
reopen in the console - and ensuring multiples of the windows don't accidentally open either". The
secretary had opened twice, each time in a Windows Terminal window: its 21:30 nudge and its 06:45
card were scheduled runs, and every scheduled run, summons and PROMPT → NODE build asked for a FRESH
session in the node's own mode (`popout` on every agent of his) beside whatever was running. Now
(`packages/shared/launch-route.ts`, asked by `startSession` for every caller): a launch that would
have opened a window opens in the console whenever the console's terminal can run here; an elevated
launch still gets its own window (the console is unelevated); and a run for an agent that is already
running starts nothing new. The scheduler, a summons and PROMPT → NODE hand their task to the running
console session, typed when it is next at rest (agent-rest.ts); an agent's `session:start` and mail
do not hand a task over, and say it was not delivered. A click on the board shows the console with
that tab in front; an agent starting another agent does not take the screen. `fresh` now only
chooses which conversation a NEW session opens.

**Reopened after a restart (2026-12-05).** A console session lives in a terminal SkynetOS holds, so
it ends when SkynetOS closes; its conversation was saved as it went. At the close SkynetOS writes
which agents were open (`open-at-close.json` in the data folder: board and node ids only), and at the
next start, once the console is up, it reopens each one, resuming its own conversation, one at a time
(`reopenAfterRestart`). Rows the database still had open count too, which covers a crash and a close
by a SkynetOS older than this. A turn that was in flight at the close is lost; the agent waits in its
tab for the next word. NOT BUILT: an agent that keeps running while SkynetOS is closed. That wants a
session host of its own that outlives the app (§ What is NOT built yet).

---

## State

The hook signals were measured against Claude Code 2.1.332 on this machine, 2026-11-28, not
assumed. What main reads off the screen (the dialog, the prompt box, a wait only a hook raised) was
built on 2026-11-30 from the program's own strings and drawing code, and has not met a live session:

| Moment | Signal | Phase | The light |
|---|---|---|---|
| The process is up, first screen drawing | (none) | `starting` | dim, blinking |
| The prompt box is SEEN on its screen (since review 4; it was "the first screen has been quiet 2.5 s", and quiet alone claimed a prompt nobody saw) | main's own `ready` | `idle` · READY | dim |
| The first screen is quiet and no prompt box is on it | (none) | unchanged: `starting`. A send is refused: STILL STARTING — ITS PROMPT BOX HAS NOT BEEN SEEN ON ITS SCREEN YET. TRY AGAIN IN A MOMENT, OR LOOK AT ITS TERMINAL. NOTHING WAS SENT | dim, blinking |
| A prompt is sent | `UserPromptSubmit` (and the console's own `sent`, at once) | `working` | blue, blinking |
| A tool is about to run | `PreToolUse` | `working`, with the tool's name | blue |
| A permission prompt appears | `PermissionRequest`, 100 ms after `PreToolUse`; and the dialog on its screen | `needs-input` · NEEDS YOU · WANTS PERMISSION — WRITE | amber, blinking fast |
| (the same, 6 s later) | `Notification: permission_prompt` | unchanged: too slow to be the signal, kept as a net | |
| A question, or a plan to approve | `PreToolUse` for `AskUserQuestion` / `ExitPlanMode`; and the dialog on its screen | `needs-input` | amber |
| Anything on its screen that takes an answer, hook or no hook | main's own `asking` (the screen) | `needs-input` · CLAUDE CODE IS ASKING SOMETHING | amber |
| A sibling's tool returns while a prompt is still up | `PostToolUse` with another `tool_use_id` | unchanged: NEEDS YOU (before 2026-11-30 this read WORKING) | amber |
| The prompt is answered | the screen is seen to stop asking; or that call's own `PostToolUse` | `working` | blue |
| The prompt is declined (no hook fires) | the screen stops asking, and nothing is running on it | `idle` · READY | dim |
| A hook says it is asking, and 1.5 s later its screen reads clear | main's own `unseen` | unchanged: NEEDS YOU · A HOOK SAYS IT IS ASKING; ITS SCREEN SHOWS NO QUESTION: LOOK AT ITS TERMINAL. It does not expire by itself | amber |
| He presses Enter in that terminal while such a wait stands and its screen reads clear | main's own `dismissed` (a raw key, which is him) | `idle`, or `working` if a turn is running; DONE or FAILED if a `Stop` was held | |
| The turn ends | `Stop`, with `last_assistant_message` and `background_tasks` | `done` · DONE, the reply's first line under the name. How many background tasks it says are still running is kept as a count (§ Typing into a session) | green |
| A `Stop` arrives while its screen is still asking | `Stop` | unchanged: NEEDS YOU; DONE once the screen stops asking | amber |
| The turn fails | `StopFailure` (rate limit, sign-in, server) | `error` · FAILED | red |
| Working, and nothing (no hook, no output) for 10 minutes | derived at read time (`withStaleness`) | `stuck` · STUCK | red |
| The session closes | the process exits, and nothing else | `ended` · CLOSED | hollow |
| A `SessionEnd` hook arrives while its process is still running | `SessionEnd` | unchanged. A note in its conversation, once: A HOOK SAYS THIS SESSION ENDED; ITS PROCESS IS STILL RUNNING, SO IT HAS NOT | |

DONE, NEEDS YOU and FAILED are **unread** until William looks at the tab (`console:seen`), which
is what the dot after the name and the DONE count at the top mean. The rail sorts what needs him
first, then what is moving, then what finished, then what is not running.

`SessionStart` did not arrive over an http hook in the measurement, which is why READY is main's
own event. Since review 4 that event is main SEEING the prompt box on the session's screen, not the
terminal going quiet: a session that kept printing was never ready, and one that was quiet at a
screen nobody recognised was called ready. So a session whose prompt box the reader never finds
stays STARTING, and says so when something is sent to it. If a later Claude Code sends
`SessionStart`, the reducer already takes it as READY; a line is still typed only into a prompt box
that was seen (§ Typing into a session).

**One forged hook cannot stop a session for good, nor speak for it** (review 4). Only the process
ending ends a session; a `SessionEnd` hook is a note. A wait that only a hook raised, on a screen
that shows no question, is still a wait (the reader can miss a dialog, so the hook is believed) and
every line is refused while it stands; but the tab says which kind of wait it is, and his own Enter
in that terminal, with the screen reading clear, ends it. A wait the screen itself showed ends only
when the screen is seen to stop asking.

The rule is `agentReduce` in `packages/shared/agent-state.ts`, pure: `test/agent-state.test.ts`
with the recorded hook order, `test/review3-typing-state.test.ts` for what leaves NEEDS YOU, and
`test/review4-typing-state.test.ts` for what ends a session and a hook-only wait.
A permission request carries no id of its own (Claude Code's hooks reference), so it is tied to
the one announced call of its tool with its input; a question or a plan is its own call. While the
screen is seen asking, no hook leaves NEEDS YOU.

### Subagents and test runs (2026-12-05)

William: "a little claude worker bot types on a computer for each deployed agent ... When the agent
completes their work they should get a simple little checkmark animation and disappear. And along
the agents tabs a little worker icon should appear next to an agents name for each subagent". Two
more hooks are asked for, `SubagentStart` and `SubagentStop` (Claude Code 2.1.337 sends both with
`agent_id` and `agent_type`), and the status carries three fields beside the phase, **never
changing it**:

| Field | From | What the console draws |
|---|---|---|
| `workers` | `SubagentStart` adds one (`agent_id`, checked against `[A-Za-z0-9_@.:-]{1,128}`; its label is the `description` of the oldest `Agent`/`Task` call announced in the last 2 minutes with the same `subagent_type`, kept from that call's `PreToolUse` as a `spawns` entry); `SubagentStop` marks it done. At most 24; a done one is dropped 10 s after it stopped; the process ending drops them all | A head beside the tab's name for each one still working (six, then `+N`); in the agent's window, a band of desks, one bot each, typing in three frames until its stop, then a tick drawn on its screen in two strokes while it hops, held, and gone 1.8 s after the stop (`src/renderer/ui/console/workers.tsx`) |
| `tests` | `PreToolUse` of `Bash`/`PowerShell` whose command, quotes stripped and split at `&&` `\|\|` `;` `\|`, has a segment that starts with a test runner (vitest, jest, playwright, pytest, unittest, cargo test, go test, ctest, gradle test/check, dotnet test, node --test, make test, npm/pnpm/yarn/bun test or verify: `packages/shared/test-runs.ts`) is `running`; that call's own `PostToolUse` (matched by `tool_use_id`) reads the counts from the end of its output (`readTestSummary`); `PostToolUseFailure` without counts is `failed`; an interrupt, a background run or the process ending is `unknown` | The test bar on the right edge of the agent's window (§ Views of one agent) |

The command itself is never kept: only the runner's name. These fields are display only, and a
forged hook can draw a bot or a bar and nothing more: nothing is typed, approved or refused because
of them. Tests: `test/agent-workers.test.ts`, `test/test-runs.test.ts`,
`test/console-workers.test.ts` (the art: one 16 x 11 grid for every frame, palette letters only, at
most six colours a frame, whole-pixel runs). Not yet seen with a live session's subagents.

## Typing into a session (2026-11-30; default deny since review 4, the same day)

Nothing but William, deliberately, ever answers an agent's prompt, and a line typed with its Enter
into a session that is asking answers it. So the guard is in the ONE function that types a line and
presses Enter, `typeLine` (`services/agent-pty.ts`), and two doors lead to it. `sendToAgent` is a
line from OUTSIDE the terminal, always: the "tell", the Workbench's brief, a group post, a task, an
agent's message, the answer to a request, the live `/model` and `/effort`. `sendOwnLine` is his own
line from the console's prompt box (`console:send`, at the desk or on a paired device), and has no
other caller.

- **Default deny.** The WORDS go in only when the session's screen was read, shows no question, and
  its prompt box is SEEN and EMPTY. ENTER is pressed, 350 ms later, only when the screen still shows
  no question and the box is seen holding exactly the words just typed. A screen SkynetOS does not
  understand gets nothing typed and nothing entered. (Before review 4 the test was that nothing on
  the screen looked wrong.) It is one rule (`atRest`, `packages/shared/agent-rest.ts`), asked with
  the session's phase, its screen, what its prompt box holds (none, empty, the line just typed, or
  a draft) and the count of background tasks its last `Stop` carried. A hook can be forged by any
  process of his, so a hook can refuse a line and is never what lets one in.
- **Each look is at the screen as it is.** Before a look main lets the session's pending output
  reach its model; two looks 60 ms apart must agree; a look that woke more than 25 ms late does not
  count and the looks start again (four times, then: SKYNETOS WAS TOO BUSY TO LOOK AT ITS SCREEN IN
  TIME — TRY AGAIN IN A MOMENT. NOTHING WAS SENT). The last look and the write are one step.
- **The words are never keys a dialog could take.** A digit at one of Claude Code's lists chooses
  at once, `j` and `k` move its pointer, and a survey takes one character alone in the box. So a
  line from outside is ALWAYS pasted, even a one-liner. His own line is typed as keys only if it is
  one line of at most 600 characters with no numeric character; otherwise it is pasted. A line of
  one character is refused by every door (TOO SHORT TO SEND FROM HERE: TYPE IT IN ITS TERMINAL), so
  "y" or "1" from the console box does not go. So is a line that begins with `!`, `#` or `?`, which
  would change the mode of the prompt box (A LINE BEGINNING WITH !, # OR ? CHANGES THE MODE OF ITS
  PROMPT BOX IN CLAUDE CODE: TYPE IT IN ITS TERMINAL. NOTHING WAS SENT). A slash command is not
  refused. A paste drops every control character but the line break and the tab.
- **Typed, not sent.** If the screen began asking, or the words were not seen in the box, the Enter
  is not sent, and whoever sent them is told: TYPED, NOT SENT, the reason, and THE WORDS MAY BE IN
  ITS PROMPT BOX OR IN A QUESTION'S OWN TEXT ROW: LOOK AT ITS TERMINAL BEFORE YOU PRESS ENTER THERE.
  They are never typed a second time.
- **From outside the terminal, only at rest.** At rest is READY or DONE, with the screen read and
  clear, the prompt box seen empty, no turn running on the screen, and no background task counted.
  `sendToAgent` refuses a session that is not; holding is the console's queue's
  (`services/agent-queue.ts`), which looks again at the moment it types: in order, at most 8 for a
  session, at most 30 minutes, and whatever is dropped is said. The table below says what becomes
  of each kind of line.
- **The terminal view is not guarded.** Keys typed there, and the answer strip, are his own hand:
  Enter at a prompt there is him answering it. Main takes those keys (`console:write`) and his own
  line (`console:send`) from the console window and a paired device, and from no other window
  (docs/07 § The console has the table of who may call each console channel).

**What becomes of a line that finds the session not at rest.** SkynetOS never clears a prompt box
itself, and each refusal says which condition failed (`restRefusal`).

| The session | A sentence (the "tell", a brief) | A task, a group post | An agent's message, a request's answer | His own line from the prompt box |
|---|---|---|---|---|
| is mid-turn | refused, said | held | held | goes in (Claude Code queues it) |
| has a subagent or a background task still running (`background`) | refused, said | held | held | goes in |
| failed its last turn | refused, said | refused | held | goes in |
| is still starting | refused, said | held | held | refused |
| has something in its prompt box, or is in shell `!` or memory `#` mode (`draft`) | refused, said | held until the box is empty | held | refused |
| shows no prompt box that main can see (`no-box`) | refused, said | refused (he should hear at once if the reader is blind) | held | refused |
| is waiting for an answer | refused, said | refused | held | refused: IT IS WAITING FOR AN ANSWER — ANSWER IN ITS TERMINAL FIRST. NOTHING WAS SENT |
| has a screen that could not be read | refused, said | refused | held | refused |

**What is still open.** An Enter, or his own letters, written in the few milliseconds between a
dialog taking the keyboard and its frame reaching main cannot be called back. Measured on a real
ConPTY with a stand-in program (not Claude Code): with main stalled 300 ms between the looks, an
Enter reached a mounted dialog in 0 of 5 trials (5 of 5 before review 4), and a digit sent as a key
in 0 of 48 (22 of 82 before); but in a sweep aimed at the Enter's own instant it arrived 0.7 to
1.0 ms after the dialog mounted in 12 of 42 trials. What bounds that in practice is Claude Code's
own refusal of keys just after a dialog mounts; whether an ordinary numbered permission dialog has
it is not established. docs/07 § The console has the whole of it, with what the screen reader
recognises and what it cannot.

**What he will notice.**

- If the reader misreads the real layout of the prompt box, every send is refused with a reason,
  and a session whose box is never found stays STARTING. That is the designed failure. With
  `SKYNET_SCREEN_DEBUG=1`, and never otherwise, each refused screen is saved under
  `userData/screen-debug/` and the refusal says where.
- Lines from outside always arrive as a paste, which an agent reads as pasted content.
- An agent that leaves a dev server or a subagent in the background cannot be sent anything from
  outside until its next turn ends with none running: a task, a group post and an agent's message
  are held meanwhile (30 minutes at most), and a sentence is refused. His own line still goes.
- A task, a group post and an agent's message wait for him to clear a draft, shell mode or memory
  mode in that session's prompt box; a sentence is refused and says so.
- More refusals while a reply QUOTES a key hint, a dialog's list or a survey (until it scrolls
  away), in the agents view, and with a footer pill selected.
- A send takes about half a second, and about 60 ms more for each look that woke late.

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
  strip appears: ACCEPT (Enter), 1, 2, 3, DECLINE (Esc); the prompt box then sends nothing (§ Typing
  into a session), because its Enter would be an answer. While it works, INTERRUPT (Esc).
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
| "tell the stalker agent to run the Gradle build", "ask pacekeeper to bump the version" | sends the words into its session when it is AT REST (below), or starts it with them as its task |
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

**And a "tell" cannot answer one by accident (2026-11-30).** Into a running session, "tell" puts
the words in (as a paste, since review 4) and presses Enter; at a permission prompt that Enter
would accept the highlighted answer.
So the words go in only when the session is at rest (READY or DONE), by the one rule everything
that types asks (`atRest`, `packages/shared/agent-rest.ts`; § Typing into a session): once here with
what the hooks say, and again where the typing is done, with the session's screen. Otherwise
nothing is typed and nothing is kept for later, and he says why: "Stalker is waiting for an answer: go to its
terminal. I have not sent it.", "Stalker is in the middle of a turn. Say it again when it is done:
I have not sent it.", and the same for starting, failed, just closed, not known, and since review 4
for something still running in the background, something already in its prompt box, and a prompt
box main cannot see. Before this, a "tell" went in whatever the session was doing
(`test/workbench-seam.test.ts`).

**What a sentence can do, spoken or typed, said plainly (review 4).** A line typed into the JARVIS
window's text box takes the same path as a spoken one (`voice:typed`, which main takes from the
JARVIS window and the board window and from nobody else; main cuts it to 600 characters). The board
window reads it and calls `console:voice`, which is the board window's alone. So by typing there he
can TELL an agent (the words go into its embedded session at rest; an agent that is not running is
started with them as its task; one in a popout is sent nothing), STOP one (its live session ends,
embedded or popout, with no check in main: the board page asks first only while hands are armed)
and START one. Main cannot tell his typed words from words a page invented: the screen check
protects a prompt, only the armed ask protects STOP, and nothing protects START. And the console's
"tell X to …" has no send word and no take-back: "tell stalker to delete the branch, no wait, never
mind" goes whole to an agent at rest. Inside the globe a sentence that ends in "send" is the
Workbench's brief instead, which can be taken back and which main refuses for a typed line
(docs/14 § The seam; docs/07 § The Workbench).

## From the phone

The console is what a paired device gets since 2026-11-28 (`#board` still gives the board). It is
the same page over the same bridge (docs/08); every console channel except `console:showBoard`,
`console:openUrl` and `console:voice` is in `REMOTE_METHODS`, by William's choice of **full control**: start and stop
agents, read their terminals, send prompts, answer permission prompts. One exception, since
2026-11-30: the same page opened in a browser ON THIS PC, while hands are armed, may look and may
start an agent, and is refused everything that types into or answers one or stops something
(HANDS ARE ARMED AT THIS PC): a pinch is a click, and a browser is not a window main can keep a
pinch off. A phone on the tailnet is not affected. Since review 4 "another machine" is something
main has to see positively (one forwarded address, in Tailscale's own ranges, that is not this
PC's): a device that arrives by any other tunnel is treated as this PC, and refused the same things
while hands are armed (docs/07 § Remote devices). On a small screen the rail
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

CHAT · TERMINAL · KIT, above the prompt box. A desk opens on TERMINAL, a small screen on CHAT.
(PR · CI was a fourth until 2026-12-05; it is now the rail on the stage's right edge, below.)

- **CHAT** is the clean conversation: what he sent, what the agent did (the last four tool steps
  of each run, as one line each: `Bash · npm test`), each permission request, and each turn's
  final message as prose with fenced code kept as code. It is built from the hooks' own payloads
  (`feedFromHook`), **not** from the transcript file, whose format is internal to Claude Code. So
  it has everything he needs to follow along and not every word: text the agent wrote between
  tool calls is only in TERMINAL. A prompt from another agent or a group is labelled with who it
  is from.
- **The rail** (2026-12-05, `src/renderer/ui/console/ci-rail.tsx`, pure logic in
  `packages/shared/ci-rail.ts`, `test/ci-rail.test.ts`), beside whichever view is open. William:
  "the Pr - Ci shouldn't be a tab ... a vertical progress bar along the right edge of a window for
  the open agent ... the progress bar for CI tests should tuck and untuck itself". Two parts:
  - **The test bar**, 10 px-units wide: green passed, red failed, yellow running (and a marching
    yellow band for a local run that has no counts yet: nothing is invented). Its groups split the
    height equally, top to bottom: the agent's own last local run (`tests`, § Subagents and test
    runs), then its repo's going or just-finished workflow runs, newest first, at most 3. CI's unit
    is a STEP (GitHub reports no single tests; a job with no steps counts as one), read from
    `gh api repos/{repo}/actions/runs/{id}/jobs`. It comes out the moment anything runs and tucks
    20 s after the last thing ended, sliding in five whole-pixel steps over 200 ms, no fade. A run
    queued with no runner counts as running and says NO RUNNER HAS TAKEN IT YET: an offline WSL
    runner shows.
  - **The PR queue**, 232 units wide, foldable to a 16-unit strip: the repo's open PRs as READY TO
    MERGE, UNREVIEWED, CHANGES REQUESTED or DRAFT, each longest-waiting first, then the PRs merged
    in the last 14 days (at most 6), newest first. Each carries the date its state began, labelled
    with what it is (APPROVED, CHANGES REQUESTED, READY FOR REVIEW, OPENED, MERGED), so a fallback
    is still true. The state is GitHub's review decision where the repo has one, else each
    reviewer's latest review (changes requested beats approved); his repos return none. Checks are
    shown apart from the state: the card's left edge and a CHECKS FAILING/RUNNING line.
  Read with William's own `gh` in the agent's folder: PRs (one `gh pr list` and one GraphQL query
  for draft events and merged PRs) at most once a minute; runs every 10 s while one is going, else
  cached as before; a finished run's jobs kept by run id. Owner and name are checked before they go
  into an API path and are passed with `-f`. On a phone, the bar alone, with the open-PR count over
  it. Switching agents shows that agent's last answer while a fresh one is read. Read-only: the
  console opens a PR on GitHub, it does not approve or merge one. **QUEUE** in the top bar is the
  same for every agent at once, three repositories at a time: what is waiting on him, and what is
  red; choosing an agent there opens it, with the rail showing its repo. *Not yet seen on screen*:
  the layout in the stage row, the slide, the band's edges at `--ui-scale` 2 and 3, the phone, and
  the GraphQL and jobs calls from inside Electron main (the same arguments were run from the CLI
  against AE-Phantom_Suite, TruthQuestRetro and SkynetOS).
- **The vault's cloud, under CHAT** (2026-12-05, `src/renderer/ui/console/vault-matrix.tsx`; pure
  in `packages/shared/vault-graph.ts` and `vault-raster.ts`, main in `src/main/services/vault-graph.ts`;
  `test/vault-graph.test.ts`, `test/vault-raster.test.ts`). William: "a dot matrix ... to pop up in
  the window with the chat for that agent, where the dot matrix represents all the files and their
  interconnections / references to eachother, and their dots are scaled based on frequency of
  accessing that file". For an agent whose folder is in an Obsidian vault (OBSIDIUS), and nothing
  for any other: every note a dot, every resolved link a line (wikilinks, aliases, headings, embeds,
  relative .md links; code ignored; ambiguous and unresolved links counted, not drawn), turning in a
  deterministic 3D layout (linked notes in a force-directed core, unlinked ones on an outer shell,
  so a new note moves little). A dot's SIZE is its opens plus reads: opens from Obsidian's
  `workspace.json` (a lower bound, polled every 30 s), reads from the console's own sessions
  (`noteVaultRead` on every `Read` hook, in agent-pty.ts). A whole-pixel canvas in the console's
  palette. **Clarity** (2026-12-05; William: "make unconnected or exterior dots half opacity and
  smaller, vary the scale of all dots to a higher degree ... lowers opacity at the parts of the dot
  matrix closest to user ... and farthest from the user ... with the innermost dots remaining closes
  to 100 opacity"; `packages/shared/vault-raster.ts`, `test/vault-clarity.test.ts`; the same raster
  draws the JARVIS window's matrix and the Workbench's HUD):
  - *Size:* a whole-pixel diameter, 1 for a note never used, then 2 up to the largest (7 at the
    desk, 5 compact) on a log scale of the count, so counts of 1, 2, 3, 4, 6 and 12 are six sizes.
    The old area scale made them three.
  - *Depth:* a dot in the middle band of the cloud's depth (within 0.3 of its radius) is at full,
    falling by a smoothstep to 40% at its very front and back. It is measured against the cloud's own
    radius, so it changes as the cloud turns and is the same at every turn. Links follow it, at half
    their pixels where their middle is under 75%.
  - *Outside the core:* a note with no link (the halo) and the outermost fifth of the linked notes,
    by distance from the centre, are drawn at half that visibility and smaller (70% across, never
    down to one pixel if used). This applies only when at least ten notes link, because a cloud that
    is all halo has no core to set them against. His vault: 189 linked notes, 121 set apart as
    unconnected, 37 as exterior. This repo's markdown: 3 linked, none set apart.
  - *How visibility becomes pixels:* the step of the dot's own ramp (ink, dim, line for a note; dim,
    line in the cloud; copper, copper-dark for a file) whose brightness, read from the palette itself,
    is nearest, either whole or at half its pixels by an ordered dither anchored to the dot (5 pixels
    across and up). Never a blended colour.
  - *Never dimmed:* the note in focus, the chosen note, the notes linked to the focus and an
    unreadable note.

  Arrows pick, Enter opens (today: shows the path; the console opens GitHub pages only),
  drag turns. The scan is read-only and never writes in the vault: at most 5,000 notes, 256 KB
  each, dot-folders and node_modules skipped, cached by mtime and size (his vault: 256 notes and 270
  links, 1.5 s first and 19 ms after). **OneDrive:** a note that may be cloud-only is never read (a
  stat, then one attribute check for the doubtful ones), so nothing is downloaded; it is drawn as a
  cloud dot with its own links unknown. Counts persist in `userData/vault-access.json`. *Not yet
  seen on screen.*
  **LINK NOTES** (2026-12-05, built; pure `packages/shared/vault-links.ts`, main
  `src/main/services/vault-links.ts`, `test/vault-links.test.ts`, `test/vault-links-service.test.ts`).
  William: "automatically create references / interconnections in all my obsidian files", and, asked
  how, "Add the managed blocks and links". A button in the cloud's header, on the desk only, opens a
  preview under the cloud: a dry run (`console:vaultLinksPlan`) that writes nothing in the vault,
  then the totals and each note to be written, with its new links in the words around them and its
  block's topics. Two kinds of edit, both idempotent (a second run over the first's output proposes
  nothing): in the text, the first plain mention of another note's title or alias becomes
  `[[Title]]` or `[[Title|as written]]` (never in frontmatter, code, links, URLs, HTML, math,
  headings, callout titles, tables, comments, tags or `::` lines; titles of at least two uncommon
  words, or one of five letters or more in its own case; never a title two notes share; at most 5
  per note, the most related first); and at the very end, a block of its most related notes, each
  with why (mentioned here, mentions this note, shared tags, similar words), as a `[!related]+`
  callout between two `%% skynet:related … %%` lines, replaced in place on a later run. How many
  (William, 2026-12-05: "5-10 topics per note adjusted to importance / how recent the note and how
  often its visited"): at most 5 + round(5 × importance), never a floor; importance is 0.4 × visits
  (opens and agents' reads, `vault-access.json`) + 0.4 × recency (his last edit, or his last visit
  when later; SkynetOS's own writes never count) + 0.2 × backlinks, each a rank within the vault. A
  block keeps the cap of its last write while the new one is within one of it. A topic related by
  shared tags alone needs a rare one (on at most max(3, 2% of the notes)) or two worth a score of 1
  together. Each row of the preview says its cap and why ("UP TO 7 TOPICS: OPENED 14×, EDITED 3
  DAYS AGO, 6 BACKLINKS"), and the totals count the notes at each cap. A block he
  typed into is left alone; a link he took out, or a block he deleted, is not put back. Line endings,
  BOM, trailing newline and frontmatter are kept byte for byte. APPLY (`console:vaultLinksApply`)
  and UNDO LAST RUN (`console:vaultLinksUndo`) each ask in the themed confirmation window with the
  counts; what they check and keep is docs/07's row "Link the notes of a vault". After either, the
  cloud reads the vault again. Plugin files (Kanban, Excalidraw), templates and conflict copies are
  never written and never a topic. His vault's dry run (2026-12-05, counts only): 256 notes, 191 to
  write, 15 links in the text and 1,127 topics in 191 new blocks (646 of them on shared tags alone),
  caps 5 for 25 notes, 6 for 93, 7 for 73 and none higher, as no visits are counted on this PC yet
  (no `vault-access.json`), 175 of the 191 blocks full; 19 needing nothing, 45 conflict copies and 1
  cloud-only note skipped, 2.0 s, nothing in the vault changed. (With a fixed 8 it was 1,411 topics,
  892 on tags alone: the drop is the cap; the tag rule moves this vault by a dozen.) *Not yet seen on
  screen, and not yet applied: he presses APPLY himself.*
- **KIT**: the loadout's switches for this agent, and four buttons that type Claude Code's own
  screens into the session (`/mcp` for connectors, `/plugin`, `/status`, `/compact`) and switch to
  TERMINAL, where they are driven like any other terminal screen, from the desk or a phone.

### JARVIS VOICE in the rail (2026-12-05)

William: "I want jarvis voice added as a viewable agent in the console so I can see its own work, if
it does have access to a unified chat / console". It has no Claude Code session and no terminal:
each reply is a headless `claude -p` call (docs/11 § Conversation). What it has is its spoken
conversation, so that is what the entry under the main agent shows: read-only, live, at the PC only
(`console:jarvis`, docs/07; a paired device sees no entry). He speaks to it through the JARVIS
window, as before.

### Model and effort

Two segmented controls beside the view tabs: MODEL (AUTO, FABLE, OPUS, SONNET, HAIKU) and EFFORT
(AUTO, LOW, MED, HIGH, XHIGH, MAX). A choice is saved per agent (`userData/console-prefs.json`)
and laid over the launch flags (`applyChoice`): AUTO leaves the node's own model or the
availability rule's (Fable while it lasts, else Opus). If the session is running and at rest, the
matching `/model` and `/effort` commands are sent into it at once (as a paste, like every line from
outside its terminal: § Typing into a session); mid-turn, or not at rest for any other reason, the
choice waits for the next start. The board's `model` field is untouched. *Not proven live:* that
Claude Code takes a pasted slash command as a command.

### Files and images

Drop files on the prompt box, paste an image, or press `+`. At the desk a dropped file already has
a path on this disk, so nothing is copied. A pasted image, or anything from a paired device, is
sent in 256 KB pieces to `console:upload` and kept under `userData/console-uploads/<day>/`, up to
25 MB a file, under a name that is only a name, never overwriting. The prompt then names the
paths, and Claude Code reads them like any other file here. Nothing is executed or opened.

### Group chats

`+` beside GROUP CHATS: a name and two to eight agents. A message there goes to every member
as a prompt that says it is a group, who else is in it, the rules (take only your own
repository's part, say what you are taking, report with the commands you ran, hand off rather than
edit another's repo), and **what the other members have said since this member last heard**. A
member that is not running is started with it. A running member is sent it only at rest: one that
is mid-turn, still starting, has something in its prompt box or has a background task running has
it held and gets it when it next comes to rest (the thread says what it is held for), and one that
is waiting on him, has failed, or whose screen or prompt box cannot be read is not sent it (the
thread says that too). Each member's reply is posted back to the group. Members reach each other
directly with `agent_send`.

**Whose words a reply is** (review 4). A hook says only THAT a member's turn ended. The reply's
words are read by main from that session's own transcript, which it finds from the conversation id
it launched the session with, and only once the session's own screen shows the turn is over. The
reply is the turn the prompt started: the first to begin after its Enter. Before, the words were
taken from the `Stop` hook, which any process of his can post for any session: a forged one wrote a
member's "reply" into the thread, and the thread was then quoted to the other members inside his
next post. Where the transcript cannot be read within about 2 s, the thread says
`A HOOK SAYS <NAME>'S TURN ENDED; ITS REPLY COULD NOT BE READ FROM ITS TRANSCRIPT — SEE ITS TAB. NOTHING IS QUOTED`.
A tab's last-message line still comes from the `Stop` hook: it is shown, never typed or
quoted. Every name that goes into a typed line has its control characters and line breaks removed.

There is deliberately no live relay of every reply to every member: two agents answering each
other is a loop that spends his usage for nothing. The room's state travels with his next message,
and `group_read` shows it on demand.

### Agent to agent

Every console session gets one more MCP server, `skynet-comms` (`tools/skynet-comms-mcp.mjs`, a
thin proxy like `skynet-mcp.mjs`), with three tools: `agent_roster` (names, folders, states),
`agent_send` (a message to one agent by name) and `group_read`. A message lands in the recipient's
session as a prompt whose first line is `[MESSAGE FROM <name> — an agent, not William]`; if the
recipient is not at rest (mid-turn, waiting on William, something in its prompt box, a background
task still running, or a screen or prompt box that cannot be read) it is held and sent when it next
is, at most 5 held for one recipient and 30 minutes each. At most 3 an hour per recipient (docs/07),
4,000 characters, only to a session the console is running. It is not the board's tool set: an agent
without `skynet` on its node still cannot edit the board.

**Who a message is from is main's to say** (review 4). Each embedded launch is given a random key
in its environment (`SKYNET_SESSION_ID`), held in memory only and forgotten when the process goes,
and the comms tools present that; main looks the session up itself. Before, they sent the session's
row id, which is a name anybody can read, so whatever held the pipe's token could send "from" any
agent. What the line can honestly claim is "from the session SkynetOS started under that name, or
something that read that process's environment". The sender's own conversation says SENT, HELD or
NOT SENT once that is known; it used to read SENT before the delivery had been tried.

### The loadout

`loadout/` in the repo, reviewed like code, shipped beside the executable:

| | |
|---|---|
| `kit.json` | The items: id, kind (`prompt`, `plugin`, `mcp`), path, whether it is on by default, and for which stacks |
| `prompts/core.md` | 24 lines every agent gets: how to end a turn so the console's one-message view is useful, this machine, other agents |
| `prompts/ci-wsl.md` | (2026-12-05) "Tests and CI on his runners", on by default for every agent: test locally first; CI in the private repos of `Goob-Entertainment-Co` runs on the self-hosted runners on his desktop (three Linux in WSL, three Windows) through the `fromJSON(vars.CI_RUNS_ON \|\| ...)` lines; never GitHub-hosted in a private repo unless he agrees (it is billed), never self-hosted in a public one. William: "so they write their tests for that and not for GitHub actions which costs money (unless absolutely necessary)" |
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

## Slice 3: getting unstuck (built 2026-11-28; proven that day by `npm run smoke:console`, 19 of 19)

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
tab read READY or WORKING while it waited. Now main reads the screen and the tab says NEEDS YOU · CLAUDE CODE ASKS WHETHER TO TRUST A
FOLDER. The answer strip has **↑ ↓** beside ACCEPT, so Yes is ↓ then ACCEPT, from the desk or a
phone. SkynetOS does not answer it for him: it is Claude Code's safeguard about running that
folder's own skills, commands and git settings. This was the one place the console read state off
the screen, from the tail of the output (`screenQuestion`). Since 2026-11-30 the screen itself is
followed, in every phase, and read by `readAgentScreen` (§ State, § Typing into a session): any
dialog with a list and a pointer reads NEEDS YOU, hook or no hook. Since review 4 that holds
for a pointer drawn as `>` as well as the heavy arrow `❯` (the program draws `>` where the terminal
is not known to draw the arrow). It can go stale with a Claude Code update. Then a question may read READY and the terminal is where to look; but since review 4 a
dialog the reader does not recognise usually has no prompt box under it, and nothing is typed into
a screen with no prompt box.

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
- **The same page in a browser on this PC is not this window.** A pinch can press a browser. So
  while hands can press, a remote call that comes from this PC is refused everything that types
  into or answers an agent or stops something, in words (docs/07 § Remote devices;
  `test/review3-typing-remote.test.ts`, `test/review4-remote.test.ts`). A phone on the tailnet is
  unaffected; a device that arrives by any other tunnel is treated as this PC.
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

## The smoke run (`npm run smoke:console`)

Proof, not a claim (`services/console-smoke.ts`). It opens the console window and drives REAL
embedded Claude Code sessions through what the console promises, photographing each step and
writing `console-smoke.log` beside the pictures. The sessions are probes, not William's agents:
three of them, bound to this repository's folder, on a board id no board file has, on Haiku with
one-line prompts, and in the roster only during the run.

- **Step 1.** A session starts, works and finishes, and the hooks say so.
- **Step 2.** A second prompt is sent into it, and its conversation feed has both turns. This send is
  the first time the typing rule meets a real screen, so the run prints every look the rule took:
  the phase, the screen, the prompt box, busy, the background count, how late the look woke, and the
  reason for any no. It prints the same for any later send that is refused. Not a word of the screen
  is printed; with `SKYNET_SCREEN_DEBUG=1` each refused screen is saved and the refusal names the
  file.
- **Step 3.** The loadout and the comms server are attached (the session calls `agent_roster`); and
  an agent asks for a folder, is granted it, and is restarted holding it.
- **Step 4.** A file is uploaded in pieces and lands where the console says.
- **Step 5.** The PR and CI queue reads this repository through `gh`.
- **Step 6.** A group chat with two members gets one message, and both replies are posted back.
- **Step 6b, new with review 4: a real permission dialog, and nothing typed into it.** A third probe
  is asked to write a file. The run waits for main's own reading of the screen to say ASKING, then
  tries both doors, `sendToAgent` and `deliverToAgent`, and both must refuse with nothing written to
  the terminal: no words, no Enter. THE DIALOG IS NEVER ANSWERED. The probe is ended by stopping its
  process, and the run checks that the write never happened. If a hook says the probe is asking and
  the screen reading does not, that is a FAIL that names the reader (and even then nothing is typed:
  a hook that says asking refuses). If this machine's settings allow the write, no dialog is raised,
  and the run says that the reading of a real dialog was not checked.
- **Step 7.** The same console, over the remote bridge, in an iPhone-sized and an iPad-sized window.

The run presses Enter on its own probes' prompts (raw keys), which nothing else in SkynetOS does. So
it is **not available in an installed (packaged) copy**, whatever its environment says: it is
refused in the log, and is run from the repository. Until review 4 two environment variables were
all that stood in front of it.

**Not run since the typing rule was rebuilt.** The 19 of 19 above was 2026-11-28, before reviews 3
and 4. The next run is the first time the rule, the screen reader and the prompt box's layout meet
a real session; a misread layout will show in step 2 or in 6b, as refusals with their reasons.

## What is NOT built yet

| | |
|---|---|
| **Approve or merge a PR from the queue** | The queue is read-only on purpose; merging is outward-facing and wants its own confirmation |
| **Push notifications** | A phone learns that an agent needs him by looking. A web app on iOS can be sent a push only through Apple's service, which needs a server on the internet; not built |
| **Words between tool calls in CHAT** | Only in TERMINAL (see CHAT above) |
| **Voice for groups** | JARVIS's console sentences reach one agent; there is no "tell the mods group …" |
| **A group member's failure to reply** | A member that ends its turn with nothing posts "(finished without a reply)"; one that never ends its turn posts nothing, and its own tab says why; one whose reply cannot be read from its transcript is said so in the thread, with nothing quoted (§ Group chats) |
| **The loadout on a popout launch** | Only console (embedded) launches get the kit and the comms server |
| **Agents that outlive SkynetOS** | Asked for 2026-12-05: agents keep running when the console and the program close, show as windows of their own meanwhile, and come back into the console when it starts. Needs a session host: a process of its own that holds the terminals (and the hook endpoint) and that the console and those windows both view. Until then they end with the app and are reopened, resumed, at the next start (§ The shape of it) |
| **Absorbing a session started by hand** | A `claude` he starts in a terminal of his own is not seen by the console. Planned with the session host |

## Still open

- **The hidden board keeps rendering.** It was built never to throttle (`backgroundThrottling:
  false`). Behind the console that is wasted GPU. The fix is to pause its ticker while hidden, or to
  move intent resolution to main so the board can really close.
- **First used by William on 2026-12-01.** JARVIS-PRIME was started from the console: its session
  came up resuming its own conversation, with both MCP servers and a tool's shell seen as its child
  processes. What he saw first was a tab reading NOT RUNNING and a START that would not light (next
  item). Not tried on a phone, not tried elevated.
- **A start that asks a question says nothing in the tab.** A launch outside the dev roots, or one
  that grants a folder outside them (JARVIS-PRIME grants `C:/`, so every start of it asks), is
  asked before any session exists. Until it is answered the tab reads NOT RUNNING and START is dim.
  Until 2026-12-01 the question opened over the hidden board, which on his desk is another monitor;
  it now opens over the console and is modal to it (docs/07 § Path and execution policy), which is
  what makes it seen. The tab itself still does not say that it is waiting for an answer.
- **The typing rule has not met a live session.** Everything in § Typing into a session since
  2026-11-30 was tested against terminals the tests draw and a stand-in program. What only a real
  session can settle: that the prompt box's rules and glyph start in the first two columns; that
  its placeholder is drawn faint and a typed draft never is; how a paste is shown; where the
  surveys are drawn; and whether an ordinary permission dialog refuses an Enter just after it
  mounts. The smoke run is where that is first seen (§ The smoke run).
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
7. `npm run smoke:console` reruns the proof from the repository (a few short Haiku turns across
   three probes; § The smoke run). It does not run in an installed copy.
