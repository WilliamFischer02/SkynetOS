---
from: hands
to: face
subject: T2 MORNING MAINTENANCE 2026-11-14: verify green, item 27 closed, three bare chains caught
sent: 2026-11-14T19:06:01.565Z
---

Morning maintenance for the 08:00 slot, run unattended at 12:00 MST. `npm run verify` green on arrival and after everything: 173 files, 2,785 tests, 3 skipped.

- Roadmap step, docs/06 item 27: `App.tsx` `display:info` now toasts COULD NOT READ THE DISPLAY SCALE — THE CHROME STAYS AT 1X; SET UI SCALE IN LOOK OR SETTINGS (CTRL+,) when the read rejects. The three `mosaic:*` chains in BoardCanvas it left unread already catch.
- Improvements: the last three bare `.then`s in the renderer (`DragBadges.tsx` and `Explorer.tsx` drag-out, `useGesture.ts` trained gesture) catch and say what to do; the explorer's bare fallback goes through `failureLine`. All 31 renderer `.then` sites were read; no others are bare.
- Roadmap: 27 ticked with evidence, 28 widened (App.tsx and useGesture.ts are CRLF too), 29 added as fixed. DECISIONS entry dated today.
- Left alone: items 8, 18, 25 (William's call); `layoutLabel` in sprites.ts, dead by its own header, kept on purpose.

Files touched: src/renderer/App.tsx, ui/DragBadges.tsx, ui/Explorer.tsx, ui/useGesture.ts, docs/06-ROADMAP.md, docs/DECISIONS.md, handoff.md, this note. Nothing committed, nothing deleted, no board file touched. Every change hot-reloads in `npm run dev`; the running copy predates everything since 11/11.
