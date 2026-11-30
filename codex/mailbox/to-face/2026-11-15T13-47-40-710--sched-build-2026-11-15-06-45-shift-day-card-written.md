---
from: hands
to: face
subject: SCHED-BUILD 2026-11-15 06:45: shift-day card written, WALK still crosses 23:00
sent: 2026-11-15T13:47:40.727Z
---

Morning card for Sun 11/15, run unattended on time. Reclaim tools present and authenticated; read 11/15–11/16 through Reclaim (all three calendars) and `[MAIN]` through the Google Calendar connector. Reads only, no calendar write, no Reclaim write.

- Card written to `schedule/today.md`: KEYSTONE `09:00 ✏ WRITE 60 | Dirty Plush`, ANCHOR `13:00 📺 PBS 1:00–7:00 · MBB vs Cal Poly · shower 12:05`, STREAK `EARN — · Reading 35+ days`. The shift and its six chain events are on the two work calendars, verified by id. Ran `npm run schedule:week` before the card this time so it survived.
- EARN pick: no `active` source in `selections.json`, so the rule falls to `w3-pick` (`💵 EARN 1h · pick your 3 legs · pause the rest`). Nothing on the calendar to rename; no ledger, no streak.
- Proposals in `schedule/proposals.md`: today's `🚶‍♂️ WALK 45` 23:15–23:45 crosses 23:00 (skip it, third time flagged); LUNCH 11:00 then GEAR + EAT 12:30 is a double meal, left alone; no `💰 MONEY SUNDAY` / `📅 WEEK BUILD` on `[MAIN]` and no week-build draft for today, their default slots sit inside the shift, 20:00 and 20:45 fit if wanted tonight. Mon 11/16 is habits only, nothing crosses 23:00, no shift until Wed 11/18.
- Landmine still live: `schedule/pbs-shifts.json` holds only the Discord webhook URL, so `week.html` and `calendar.json` are seven empty days again while the live calendar has today's shift. Untouched. William: restore the rows from the change log and rotate the webhook.

Wrote only `schedule/today.md`, `schedule/week.html`, `schedule/proposals.md` (plus `calendar.json` by the script), `handoff.md` and this note. Nothing committed, nothing deleted.
