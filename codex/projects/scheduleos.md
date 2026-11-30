---
updated: 2026-11-28
status: active — room not yet built; drop installed by Prime in Phase 1
owner-node: CC-SECRETARY (ScheduleOS room), U3 until Phase 7
---

# ScheduleOS

**Identity.** The week, visible and buildable. Reclaim is the engine, Google Calendar the store,
CC-SECRETARY the editor, the week preview the picture. Spec: `codex/drops/…/specs/scheduleos-room.md`
(on disk). Time model: `specs/schedule-model.md`. Names: `specs/notification-copy.md`. Agent
directive: `directives/30-schedule-secretary-agent.md`.

**Board.** `board/scheduleos/room.board.json` (Phase 5); drive `d6_scheduleos` on root. Theme signal
`#9CF0FF` proposed.

**Where things live (decision 2026-09-25, private split).**
- Tracked: `schedule/` scripts (`build-week`, written in Phase 5).
- Private, gitignored: `private/schedule/reclaim/` (`habits.json`, `tasks-seed.json`,
  `hours-and-timezone.md` with the calendar IDs), and the generated `schedule/week.html`,
  `schedule/today.md`, `schedule/pbs-shifts.json`, `schedule/changes.log.jsonl`,
  `schedule/proposals.md`.

**Engine facts (verified by the Face, 2026-09-25).** Official Reclaim MCP:
`claude mcp add Reclaim -t http https://mcp.reclaim.ai`. Unofficial `npx reclaim-mcp` (API key) for
habits if needed; the key would live in `%APPDATA%/SkynetOS/secrets/`. Google Tasks `🗓 Reclaim`
list syncs both ways as a fallback. William is on Reclaim Starter. The Google Calendar connector is
connected in Prime's own session (2026-09-25), which makes the timezone check a read.

**Google account facts (found by the Face).** Every calendar is `America/Los_Angeles`; must become
`America/Denver`. Reclaim placed habits at 02:45–03:45 PT on 9/25. Calendars: `[MAIN]`, `Work –
Shifts`, `Work – Prep Blocks` (both empty; IDs in the private hours file), `Work (WorkJam)` (Ross;
status unknown), `BitRunners Development`. Existing habits: Reading, Meditation, Exercise, Writing,
Update Software Systems & Drivers.

**Constraints (stated by William).** 2–3 days off a week. PBS prep chain: shower 25 min, drive 5,
walk 10. Streams 4/wk alternating morning/night. Reading books and comics are separate blocks.
Writing and music blocks. Buffer/prep blocks before physical tasks. Titles and notifications must
catch attention at a glance.

## State

- **2026-09-26, Phase 5 built (U3, William present).** The room exists:
  `board/scheduleos/room.board.json`, 31 nodes, 10 traces, D6 on root, reached from the root board.
  `.mcp.json` at the repo root declares `Reclaim` (http, `https://mcp.reclaim.ai`); the endpoint
  answers 401 unauthenticated, so it is real and still wants his browser login — no session has
  authenticated yet, so no tool names are recorded in `private/schedule/reclaim/mcp-tools.md`.
  `npm run schedule:week` exists and ran once against empty inputs (seven empty days); it has not
  run against a real shift. CC-SECRETARY (`u_cc_secretary`) has not had its first run. 0/4
  phantoms on the room, checked in full on 2026-09-26 (away pass, 16:13) — every real fact already
  has a node, nothing deserves a recommendation yet.
- **2026-09-30, the calendar pane (`panel.calendar`) built.** K1 CALENDAR (7 days, 14×8, in THIS WEEK,
  fed `produces` from SCHED-BUILD) and K1 THIS WEEK on root beside D6 (compact, 3 days) draw
  `schedule/calendar.json`, the merged calendar: PBS shifts with their chains, the secretary's
  `private/schedule/events.json`, and any private iCal feeds William puts in settings.json
  `schedule.icsUrls` (none yet; fetched every 10 min by the app). The app rebuilds the file when an
  input changes and pushes it to the board; `npm run schedule:week` writes it too and draws
  `week.html` from it. It ran once on 2026-09-30: 0 shifts, no export, 0 blocks, so both panes show
  empty dotted days until the first real shift or export lands. Not yet seen on screen by William.
- **Timezone still wrong as of 2026-09-26:** every calendar reads `America/Los_Angeles` through
  the Google Calendar connector. William's hands (`private/schedule/reclaim/hours-and-timezone.md`
  §1), before any habit is re-timed or any chain is written.
- Phase 6 (first week build with William: timezone fix, Reclaim login, one real shift fed in)
  pending — see `codex/projects/skynetos.md` "Next" for the concrete one-action-each queue.

- **2026-10-17, first CC-SECRETARY run (William present).** Reclaim MCP authenticated; its tools are
  live (`get_schedule`, `add_event`, `update_event`, `reschedule_event`, task and habit-adjacent tools) —
  `private/schedule/reclaim/mcp-tools.md` still needs the full list pasted. Calendars now read
  `America/Denver`, so the timezone fix landed. Added the 10/18 shift on William's word (9:30 AM–2 PM,
  sport/opponent/role TBD, not on the October crew list) plus its six-event prep chain, built to the
  installed 10/17 convention rather than `notification-copy.md`: titles read
  `📺 MTPBS: <role> – <sport> vs <opponent>` and the shift reminder is 60 min, not 0. Logged to
  `schedule/changes.log.jsonl`; row added to `schedule/pbs-shifts.json` (8 rows).
- **Open, 2026-10-17:** Reclaim re-planned 10/18 around the shift and put `🎬 CHANNEL 60` at
  22:45–23:45, across the hard 23:00 boundary, with `🍽 LUNCH 45` at 16:45 and Walk, Meditate, Movie
  and the comic read dropped from the day. Nothing moved; awaiting William. The Sunday rituals
  (`💰 MONEY SUNDAY` 18:00, `📅 WEEK BUILD` 18:45, `💻 UPDATE SYSTEMS` 13:00) do not exist on the
  calendar yet.

- **2026-11-06, November shifts on the calendar (U1 CC-SECRETARY, William present).** William dropped
  the "November Athletics Crew Lists" email (Audrey Schied, 2026-10-20; `.eml` in his Downloads). Six
  rows carry his name. Read back, approved in session, written through the Google Calendar connector:
  four shifts on `Work – Shifts` (Sat 11/07 XPression, VB vs Northern Arizona, 16:00–22:00 · Sun 11/08
  Replay, WBB vs Portland, 12:00–17:00 · Sun 11/15 XPression, MBB vs Cal Poly, 13:00–19:00 · Wed 11/18
  Camera 4 (Wireless), VB vs Northern Colorado, 16:00–22:00), installed convention (start = call, end =
  game start + 3 h estimated, popup 60), and 24 chain events on `Work – Prep Blocks`, six per shift.
  All 28 logged by event id in `schedule/changes.log.jsonl`. No stream overlapped, so no EXDATE. The two
  rows already past (Mon 11/02 Replay, WBB vs Black Hills State, call 9:00; Thu 11/05 Replay, VB vs
  Portland St, call 17:00) were skipped on his word. He is not on 11/07 MBB, 11/20, 11/21 or 11/25.
- **Open, 2026-11-06:** Reclaim re-planned the weekend within a minute. Sat 11/07: `🍽 DINNER 60` now
  23:00–23:45 after DECOMPRESS, MOVIE dropped, EDIT pushed to Sunday. Sun 11/08: `🍽 LUNCH 45` 18:00 and
  `🍽 DINNER 60` 19:00 back to back, `🧠 SKYNET 60` 22:45–23:45. Flagged to William, nothing moved.
  `schedule/pbs-shifts.json` was NOT written (it still holds the webhook URL), so `week.html` and both
  calendar panes still do not show these shifts; the change log is the only local record.

## 2026-11-28 — December shifts, by the Hands (U3, William present, laptop WF_LaptopMain)

- William could not reach CC-SECRETARY and asked U3 to add his December PBS shifts from Audrey
  Schied's "December Athletics Crew Lists" email (2026-11-19). He is on six of thirteen events:
  Dec 10 Replay, Dec 13 XPression, Dec 15 Commencement Setup, Dec 18 Graphics (commencement),
  Dec 19 Camera 3 (FB playoff, TENTATIVE, call TBD), Dec 20 Camera 4.
- Five timed rows written to `schedule/pbs-shifts.json` (recreated on the laptop); Dec 19 left out
  (no call time) and recorded as an all-day marker + a proposals line. Six `changes.log.jsonl` lines.
- **The calendar write did not happen from this session.** The Google Calendar connector refused
  auth ("Incompatible auth server: does not support dynamic client registration"), Reclaim's MCP was
  not loaded, Chrome was not connected. Two ICS files in `schedule/cache/` carry the shifts and the
  30 chain events with the 2026-10-17 titles and reminders; William imports them into `Work – Shifts`
  and `Work – Prep Blocks`. Until he does, Reclaim and the live calendars do not have December.
- Stream rule: no overlap with any cast, no EXDATE. Quiet rule: Dec 10 decompress ends 22:45.
- Open: the same secretary sessions that worked 10/17–10/30 used this connector; whether the auth
  failure is this session only or a plugin regression is unknown. The secretary's own tab would tell.

## Blockers

- How the PBS schedule arrives: **answered 2026-11-06.** A monthly email, "<Month> Athletics Crew Lists", from Audrey Schied (Live Producer, Montana PBS), one block per game: position, name, call time. Per the November email, When I Work is dropped (it became Rippling) and email is the only place crew lists are posted; he tracks his own hours and files timesheets in MyMSU. Ingest: he drops the `.eml`, the secretary parses the plain-text part for his name.
- Ross: ended (William, 2026-09-25). The `Work (WorkJam)` calendar is to be hidden or removed by him, and no WorkJam workflow survives.
- **`schedule/pbs-shifts.json` keeps losing its shift rows.** First seen 2026-10-21 (SCHED-NUDGE):
  the file had been overwritten to hold only a Discord webhook URL, the 8 shift rows from 10-17
  gone. Seen again, untouched, on 2026-10-23 and in the 2026-10-24 06:45 SCHED-BUILD run (third time
  in a row) — this is why the week view and both calendar panes read empty while the live Reclaim
  calendar still has real shifts and prep chains. Gitignored, so no git history, but every shift is
  recoverable from `schedule/changes.log.jsonl` by event id. William's hands: restore the rows and
  rotate the webhook — per SkynetOS `handoff.md` 2026-10-21/23/24 blocks.
- **No EARN habit exists yet**, so the SCHED-BUILD/SCHED-NUDGE routines keep defaulting to an
  onboarding placeholder (`💰 LOG IT` / the `w3-pick` task) instead of a real earn-tracking line.
  Ties into item 1 below (`habits.json` rewrite) and to William's DataAnnotation/Prolific
  applications once either is accepted.

## 2026-09-30 — the first real schedule (U3, William present)

- William set every calendar to `America/Denver` (verified through the connector) and logged a
  session in to Reclaim: 32 tools, events and tasks, **no habit create or update**
  (`private/schedule/reclaim/mcp-tools.md`). Reclaim's own time zone and Hours are his to set in
  the web app; not yet confirmed.
- Seven October Montana PBS shifts are in `schedule/pbs-shifts.json` (six from the crew list, one he
  added for Oct 11 with call about 8 am, details TBD) and on the `Work – Shifts` calendar as
  `📺 MTPBS: <position> – <event>`, start = call time, end = game start + 3 h, a 60-minute popup.
  Logged in `schedule/changes.log.jsonl`. The prep chains exist in the week view and the board pane;
  they are NOT yet on `Work – Prep Blocks` (his go).
- Found: Saturday Oct 3's 11:00 am call overlaps the Saturday morning stream (10 am–1 pm Mountain).
- `panel.calendar` built the same day: K1 in the room, K1 THIS WEEK on root; shows after a restart.
- **Streams are calendar events now (2026-09-30).** Two weekly series on `[MAIN]`: `🔴 LIVE 10–1 ·
  morning cast` Thu+Sat 10:00–13:00 and `🔴 LIVE 8–11 · night cast` Tue+Fri 20:00–23:00 Mountain,
  each with a 45-minute `🎛 STREAM PREP` before it. **William's rule: a PBS shift takes priority
  over everything.** An overlapping stream occurrence is removed (EXDATE), never the shift; Oct 3's
  morning cast is removed for the 11:00 call. The secretary applies this whenever a shift is added.
- **Habits rebuilt 2026-09-30** in Reclaim by William (16: WRITE, ALBUM, EDIT, BUILD, SKYNET,
  CHANNEL, READ book, READ Comic, MOVIE, WALK, EXERCISE, MEDITATE, LUNCH, DINNER, PAY CARD, UPDATE
  SYSTEMS), checked against the calendar and his screenshot. He set Personal and Working hours "to
  taste": the 23:00–07:30 quiet rule in the Face's model is no longer a rule, his Hours are.
  `private/schedule/reclaim/habits.json` still holds the Face's older set and should be rewritten
  from his.
- **Prep chains are on the calendar (2026-09-30).** 42 events on `Work – Prep Blocks`, six per
  shift for the seven October shifts: shower T−55 (popup 10 min), gear + eat T−30, leave now T−20
  (popup at start), walk in T−15, home +0, decompress +15. Verified by a read of the calendar.
  Reclaim moved the habits clear of them within minutes (Oct 1: BUILD now ends 3:45, MEDITATE moved
  to 9:00 AM). The secretary adds the same six whenever a shift is added.

## Next

0. **Restore `schedule/pbs-shifts.json`'s shift rows** from `schedule/changes.log.jsonl` and rotate
   the Discord webhook (William's hands) — the recurring landmine above, now hit on the fifteenth
   separate scheduled run per `handoff.md`'s own count (10-17, 10-21, 10-23, 10-24, 11-03, 11-11,
   11-13, 11-14, 11-16, 11-17 06:45, 11-17 21:30, 11-18 06:45, 11-19 21:30, 11-20 06:45, 11-21 06:45
   (fourteenth), 11-23 06:45 (fifteenth, a catch-up run three and a half hours late); 11-15's 21:30
   slot has no logged run at all — a gap, not a clean miss) with no fix yet. The four November shifts
   (2026-11-06) are in the change log too, waiting for the same restore.
1. **Rewrite `private/schedule/reclaim/habits.json`** from William's real 16-habit set (WRITE, ALBUM,
   EDIT, BUILD, SKYNET, CHANNEL, READ book, READ Comic, MOVIE, WALK, EXERCISE, MEDITATE, LUNCH,
   DINNER, PAY CARD, UPDATE SYSTEMS) and his own Personal/Working hours — the file still holds the
   Face's older placeholder set (S, agent work, data entry only, no design decision).
2. **Confirm Reclaim's own time zone and Hours in the web app** match the Denver fix made through
   the Google Calendar connector — stated "not yet confirmed" as of 2026-09-30 (William's hands).
3. **William sees `panel.calendar` (K1 CALENDAR / K1 THIS WEEK) on screen for the first time** — built
   and populated with the real October shifts, never yet opened (William's hands).
4. Remove or hide the `Work (WorkJam)` calendar — Ross ended 2026-09-25, no WorkJam workflow survives
   (William's hands, queued since Phase 5).
