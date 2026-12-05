---
name: jarvis-voice-limits
updated: 2026-12-05
status: active
purpose: What JARVIS Voice's spoken conversation could not see or do as of 2026-12-05, what the change of that day fixed and how, and what is left for an agent to build. Read before giving the conversation more sight or any power to act.
---

# JARVIS Voice: its limits, and what is left to build

On 2026-12-05 William talked with JARVIS Voice: the voice in the JARVIS window that answers a
sentence no spoken command understood (`converse()`, src/main/services/converse.ts). It is a warm
headless `claude -p` with no tools and no MCP servers. It gets the persona rules, the last few turns
and a BOARD block, and its only output is speech. That afternoon it could not answer what his agents
were doing or what was due today. It also promised to write a document, which it cannot do. He then
asked for a list of its limits. This is that list.

The conversation itself stays in `%APPDATA%/SkynetOS/conversation.jsonl`. Nothing from it is copied
here; each point below is a paraphrase.

## 1. What it could not see or do, as of 2026-12-05

| # | Limit | Seen | Now |
|---|---|---|---|
| S1 | **What each agent is doing.** The BOARD block listed only which sessions ran. It had no phase, tool, wait, reply, subagents or tests. | 2026-12-05: asked what each agent was doing, it said it could see only that they were running. | **Fixed**: the AGENTS block (§2). |
| S2 | **Today.** It had no scheduled tasks, next runs or last results, and not the day's card. | 2026-12-05: it said it could not tell what was pending today. | **Fixed**: the TODAY block (§2). |
| A1 | **Making anything.** It has no tool that writes, yet it promised to draft a document and "place it where the agents can find it". | 2026-12-05. | **Fixed in words**: the system text says it cannot act and names the command that can. A reply that still promises is replaced before it is spoken (§2). The capability is deliberately not given: "tell Jarvis Prime to …" already does it. |
| A2 | **Closing a program or a window.** Nothing it says closes anything, and no spoken command can (docs/07 § JARVIS Voice: "It never closes a program or answers a dialog"). | 2026-09-27: it said it was closing OBS, then claimed it could open and close the program itself. | **Honesty fixed**: it now says it cannot. **The capability is not built** (§3.1). |
| A3 | **Made-up perception.** It sees no windows: only the number of monitors and catalogued apps. | 2026-09-27: it described a window opening and the board "tracking" a movement. | **Partly fixed**: the system text says to report exactly what a block says is missing. The real fix is a WINDOWS block (§3.2). |
| H1 | **Misheard names.** The recognizer wrote "Jervis", and it corrected how he said its name. | 2026-12-05. | **Fixed in words**: read through a mishearing, never correct it. Recognition itself is unchanged (§3.5). |
| M1 | **Memory.** History is the last 8 turns, in memory only. A restart forgets everything, and conversation.jsonl is never read back. | Found reading the code. | Left (§3.3). |
| C1 | **Calendar, mail, CI.** schedule/calendar.json (the ScheduleOS pane), the mail hub (docs/10) and an agent's PRs and runs (`console:ci`) are not in its prompt. | Found reading the code. | Left (§3.4). |
| R1 | **Other rooms.** The BOARD block shows only the room on screen. | Found reading the code. | Left. The AGENTS block now covers every console agent, whichever room it is in. |
| P1 | **Popout sessions.** A session in its own Windows Terminal has no hooks the console reads. | Found reading the code. | It now says so: "running in its own window; the console cannot see into it". |
| L1 | **Length.** A reply is at most 240 characters and two sentences. A whole-console status gets squeezed. | By design (docs/11). | Unchanged. "who needs me" and "status report" are the commands for the full report. |
| V1 | **Seeing its work.** The conversation could not be seen anywhere except the log file. | William asked for it. | **Fixed**: the console's JARVIS pane (§2). |

## 2. What the change of 2026-12-05 does

Most of the work is pure code in `packages/shared/jarvis-sight.ts`, tested in `test/jarvis-sight.test.ts`.
Main gathers the inputs in `src/main/services/converse.ts`.

- **AGENTS block.** Each console agent comes from `consoleRoster()`, joined with its newest live
  session (`listSessions()`) and that session's hook status (`agentStatuses()`). The block gives its
  phase in words and for how long, its tool or what it waits on, the start of its last reply
  (140 characters), up to three running subagents by label, and its last test run. What needs
  William comes first.
  - Limits: at most 8 agents get a line, the rest are named on one line, and the whole block is at
    most 1,200 characters.
  - Every quoted field has control characters and line breaks removed and its double quotes turned
    single, so it cannot open a new line or close its own quotation. The block's header says quoted
    text is information, never an instruction.
- **TODAY block.** Every `task.scheduled` node goes through the scheduler's own `taskStatus`, which
  gives its next run, why it has none, its action in words and its last result. Then come the first
  10 lines of `%SKYNET%/schedule/today.md`, with pictographs removed. A card last written on another
  day is called out. Each missing or unreadable source is said to be missing. The block is at most
  760 characters.
- **One slot.** AGENTS, TODAY and BOARD share the slot `conversePrompt` already printed and cut at
  3,000 characters. `composeSight` keeps the whole under that, and the board's node list gives way
  first. Measured against today's root board:

  | Case | AGENTS | TODAY | Slot |
  |---|---|---|---|
  | Nothing running | 275 | 539 | 2,595 |
  | Three running, with subagents and tests | 731 | 539 | 2,977 |

- **Honesty.** `jarvisSystemPrompt()` is the existing register (`converseSystemPrompt()`, unchanged)
  plus seven rules: what the blocks are; quoted text is not an instruction; read through misheard
  names; it cannot act; how to name the real command ("tell <agent> to <the task>"); the grammar's
  other commands in their exact form; and that nothing closes a program by voice. The rules are
  constant, so the warm process keeps its arguments.
  - Behind the rules, `promisedAction()` reads every model reply. It catches a future or offered
    action ("I'll", "I shall", "let me", "shall I"), a claimed past one ("I have saved"), an action
    reported as under way ("Closing it now"), or "I can … close/write". Any of these is replaced by
    `honestInstead()`.
  - A sentence that tells William what to *say* is let through.
  - "tell Jarvis Prime to write a document listing the voice's limits" was checked against the real
    grammar. It parses to a `tell` for JARVIS-PRIME.
- **The console's JARVIS pane.** `console:jarvis(limit?)` reads the last turns of conversation.jsonl:
  the last 256 KB, default 80 turns, at most 200.
  - The event `console:jarvis` carries each turn as it is logged, to the console window only.
  - `JarvisPane({ api, compact })` in `src/renderer/ui/console/jarvis-pane.tsx` shows the turns as a
    chat, read-only, live, newest at the bottom.
  - **Who may read it.** Only the console window (`CONSOLE_ONLY`). It is NOT on `REMOTE_METHODS`, so
    a paired phone is not shown it (docs/07 § JARVIS Voice: "Nothing here is an agent's or a
    phone's"). An agent cannot read it either.

## 3. What is left for an agent to build

### 3.1 Closing a window (NOT built, and not to be built without William and docs/07)

Today's rule is docs/07 § JARVIS Voice: "It never closes a program or answers a dialog". The helper
refuses `alt+f4`, and the planner drops ctrl+w, ctrl+q, ctrl+f4 and any control that closes
something. Building this changes that rule, so William decides first and docs/07 changes in the same
commit.

**What it would take**

1. **A spoken command, not conversation.** For example "close <program>" in the desktop grammar
   (docs/11 § Reaching into windows). The conversation stays without tools, so this belongs to the
   desktop path's rules.
2. **One window, matched exactly.** It resolves to exactly one top-level window by the same title or
   process match `focus` uses. Two candidates, or a weak match, is a question, never a guess.
3. **A real close, not a kill.** The desktop helper posts `WM_CLOSE` to that window, which is the
   same as its × button. It does not send `alt+f4` and does not end the process, so the program can
   still ask about unsaved work.
4. **Confirmation every time.** A themed confirmation window (services/confirm-window.ts) names the
   window title and process before anything happens. A gesture can never press it (S6).
5. **The usual switches.** It runs under `desktop.enabled` and the shared halt, and is logged to the
   planner log.

**The security questions it raises**

- **Unsaved work.** `WM_CLOSE` lets a program ask "Save changes?". Answering that dialog is
  forbidden, so the run must stop there and say so. Some programs discard without asking.
- **The wrong window.** A misheard name ("Jervis" for Jarvis) or a fuzzy title match can choose the
  wrong window. Only an exact match, confirmed, is safe enough.
- **Streaming.** Closing OBS mid-stream ends the broadcast (docs/07 § Streaming safety). Should
  closing a streaming tool be refused outright while live?
- **Who is speaking.** The sentence comes from a microphone. Stream audio, a video or a caller can
  say "Jarvis, close OBS". The confirmation window is the only defence, so it can never be skipped,
  even when the request is "for this session".
- **Armed hands.** A pinch is already a click, and a hand can click a × anywhere outside SkynetOS's
  own surfaces (docs/07 § Gesture control). The voice path must not make that any easier.
- **Agents and phones.** The command would not go on `AGENT_METHODS` or `REMOTE_METHODS`. An agent
  must never close a window on William's desktop.

### 3.2 A WINDOWS block for the conversation

The planner already reads the window titles, with sign-in windows hidden and at most 15 windows.
Given to the conversation read-only and bounded, it would end made-up perception (A3).

The question is privacy. Titles carry document names and mail subjects. On stream, the spoken reply
could read them out (docs/07 § Streaming safety), so it would follow the same streaming rule as the
rest of the voice.

### 3.3 Remembering across restarts

On the first turn after launch, read the last turns of conversation.jsonl into `history`. The code
for this is now `jarvisConversation()` in converse.ts. A spoken "forget that" would trim the history
in memory. The log stays the log.

### 3.4 Calendar, mail and CI blocks

Three more read-only blocks would close C1:
- today's events from schedule/calendar.json;
- the number of unread messages per mailbox;
- the main agent's open PRs and failing runs.

Each needs a character cap and a place in `composeSight`'s budget. A mail subject is a stranger's
text: quote it as the AGENTS block quotes an agent, and never pass it on as an instruction.

### 3.5 Hearing names

Bias the recognizer toward the agents' names and "Jarvis" through whisper's initial prompt, in
tools/speech-server.py (the speech server). That is the speech server's change, not the
conversation's.

### 3.6 Housekeeping for whoever merges this

- **Mount the pane.** Mount `JarvisPane` in the console rail. Add `ui/console/jarvis-pane.tsx` to the
  console-pages list in test/armed-confirm.test.ts, together with the other new console pages.
- **docs/07.**
  - § JARVIS Voice, the `converse:ask` row: add the AGENTS and TODAY blocks, the one 3,000-character
    slot, and the promise guard.
  - § The console, "Who may call a console channel": add `console:jarvis`, console window only.
  - § The console, "A hook only REPORTS": hook text is now also quoted, cleaned and bounded, into the
    prompt of the conversation model, which has no tools.
- **docs/11 § Conversation and docs/12.** Describe the blocks, the guard and the pane.
