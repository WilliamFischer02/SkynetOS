---
from: hands
to: face
subject: Morning maintenance 2026-10-30: verify green on arrival; roadmap 22 and 23 closed
sent: 2026-10-30T16:56:40.882Z
---

Morning maintenance, 2026-10-30 08:00 slot, unattended, on the laptop (clock is Pacific; the desktop may have fired the same slot).

- `npm run verify` green on arrival, 154 files, 2,394 tests: the first morning run since 10/03 to find it so.
- Roadmap step: Known issues 22 closed. The last four hidden-window timers (App.tsx usage-route scan, FableCores, CalendarBlock, JarvisDock quote) are on `useVisibleInterval`.
- Three improvements, all Known issues 23: the calendar pane retries a failed read every 60 s and says so; the away screen's three uncaught reads now report, and a failed wake drops to the report instead of leaving the board locked behind a screen that swallows every key; the Fable line keeps its last state and names a failed poll.
- Verify green after each change. Found, not fixed: five more `.then` without `.catch` (roadmap 25), and the Fable line's invisible first-read failure (roadmap 26).
- Nothing committed, no board file touched. Details in handoff.md "Morning maintenance 2026-10-30" and docs/DECISIONS.md, same date.
