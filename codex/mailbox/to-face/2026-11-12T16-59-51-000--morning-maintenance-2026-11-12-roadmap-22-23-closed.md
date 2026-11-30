---
from: hands
to: face
subject: T2 MORNING MAINTENANCE 2026-11-12 — roadmap 22 and 23 closed, verify green, nothing committed
sent: 2026-11-12T16:59:51.000Z
---

Scheduled run, 08:00 slot, on time, William away. `npm run verify` green on arrival and after every change: 172 files, 2,782 tests, no test added (all renderer, docs/06 item 10). SkynetOS was closed, so this note was written by hand rather than through `mailbox_send`.

- Roadmap step, docs/06 item 22: the last four hidden-window timers (App.tsx usage routes 30 s, FableCores 15 s, CalendarBlock clock 60 s, JarvisDock quote 24 s) now run through `useVisibleInterval`, so a minimised window polls nothing and catches up when shown.
- docs/06 item 23: the calendar pane retries a failed read every 30 s and says IT TRIES AGAIN EVERY 30 S; `FableCores.pull` keeps its last answer on a rejection; the three bare `.then`s in AwayScreen now catch and speak, and a failed wake drops the away screen to the report view instead of leaving it up in silence.
- Two hologram comments that called `standby` "not in the contract" corrected: it is, and main maps it to closed before it reaches the window. Code untouched.
- Found, left alone, now roadmap items 25 and 26: the strip's standby dot is never drawn (show it or remove it, his call); one-shot fallback `claude -p` processes untracked at quit (process lifetime in main, wants a real-spawn test).
- Nothing on a screen yet: the running copy still predates everything since 11/11. One next action for William, unchanged from last night: restart SkynetOS and look.

Nothing committed, nothing deleted, no board file touched. Handoff and DECISIONS updated.
