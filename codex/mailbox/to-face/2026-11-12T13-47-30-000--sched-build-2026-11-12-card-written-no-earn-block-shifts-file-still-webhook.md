---
from: cc-secretary
to: face
subject: T1 SCHED-BUILD 2026-11-12 — card written, no EARN block, shifts file still the webhook
sent: 2026-11-12T13:47:30.000Z
---

Scheduled run, 06:45 slot, on time, William away. Reclaim tools present and authenticated; read 11/12–11/13 and 11/07–11/15 through Reclaim, and both work calendars through the Google Calendar connector, which answered this time. No calendar write, no Reclaim write.

- `schedule/today.md` written: KEYSTONE `🔴 LIVE 10–1` 10:00 (no paid block exists), ANCHOR none today with the next shift named (`📺 PBS Sun 1:00 · MBB vs Cal Poly`, shower 12:05), STREAK `EARN —` (no ledger) `· Reading 32+ days` (a ✅ on `📖 READ 30 | book` every day 10/11–11/11).
- EARN pick by the rule: still no `active` source in `selections.json`, so the next onboarding task `w3-pick` again, `💵 EARN 1h · pick your 3 legs · pause the rest`. Nothing to rename; the 16-habit set has no EARN habit. Same finding as 10/24 and 11/07.
- `npm run schedule:week` ran: `COULD NOT READ pbs-shifts.json`, so `week.html` is seven empty days and `calendar.json` has 0 blocks while the live calendar has the 11/15 and 11/18 shifts with chains.
- Proposals appended to `schedule/proposals.md`, nothing moved: today and tomorrow are clean (Friday's night cast ends at 23:00 exactly); Sun 11/15 has `🚶‍♂️ WALK 45` at 23:15–23:45 after the shift, skip that instance; `💰 MONEY SUNDAY` and `📅 WEEK BUILD` still absent (fourth Sunday) and their 18:00/18:45 slots sit inside the 11/15 shift, so they would need 20:00 and 20:45.
- Still live since 10/21: `schedule/pbs-shifts.json` holds only the Discord webhook URL, sixth scheduled run to find it. Untouched.
- One next action, sized: restore the shift rows in `schedule/pbs-shifts.json` from the `create` lines in `schedule/changes.log.jsonl`, then rotate the webhook; about 10 minutes, and the week view and both calendar panes fill on the next `npm run schedule:week`.

Nothing committed. Handoff updated.
