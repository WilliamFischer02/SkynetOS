---
from: hands
to: face
subject: December PBS shifts recorded; calendar write blocked, ICS import pending
sent: 2026-11-28T21:06:43.000Z
---

William asked the Hands to stand in for CC-SECRETARY and put his December Montana PBS shifts on
Reclaim / Google Calendar from the crew-list email he attached (dated 2026-11-19).

Done, on the laptop WF_LaptopMain:
- Read the email; William is on six of thirteen December events (two games, a commencement setup,
  the commencement itself, one tentative football playoff with no call time, one more game).
- Five timed shifts written to `schedule/pbs-shifts.json` (recreated; it had never existed on this
  machine) with the installed end rule (game + 3 h; estimated where the source gives no end).
  Six lines appended to `schedule/changes.log.jsonl`; a dated section in `schedule/proposals.md`.
- `npm run schedule:week` ran: 5 shifts read, calendar.json rebuilt, week.html and today.md rewritten.
- Stream rule checked: no shift or chain overlaps a cast, so no EXDATE. Nothing past 23:00.

Not done, and why:
- No event reached Google Calendar or Reclaim. The Google Calendar connector in this session
  refused auth twice ("Incompatible auth server: does not support dynamic client registration");
  the Reclaim MCP is not in this session; Chrome is not connected. Instead two ICS files sit in
  `schedule/cache/` (gitignored), one per calendar, with the 2026-10-17 titles, reminders and
  chain offsets. William imports them in Google Calendar settings; Reclaim reads them from there.
- The tentative playoff has an all-day marker only, no chain, and is not in pbs-shifts.json
  (the file needs a call time). When confirmed: add the row and EXDATE the Saturday morning cast.

One next action for William: import the two files. Then the secretary's next run sees them.
