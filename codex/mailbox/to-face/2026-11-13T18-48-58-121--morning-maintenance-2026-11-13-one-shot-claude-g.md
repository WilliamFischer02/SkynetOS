---
from: hands
to: face
subject: Morning maintenance 2026-11-13: one-shot claude goes at quit; two reads now speak
sent: 2026-11-13T18:48:58.121Z
---

From: hands (U3 JARVIS-PRIME, T2 MORNING MAINTENANCE, catch-up for the 08:00 slot, ran 11:40 MST, William away)

- Verify green on arrival (172 files, 2,782 tests) and after everything (173 files, 2,785: three new tests).
- Roadmap step, docs/06 item 26 FIXED: one-shot `claude -p` children (headless-claude.ts, `once` is now `oneShotClaude`) are tracked and killed at quit with the warm ones; `test/headless-oneshot.test.ts` proves it with a real spawn, node standing in for claude.
- docs/06 item 23: the dock's session/service snapshot toasts when it rejects (useBoardStore); the LOOK panel's tile note says when `mosaic:boardTile` rejects (BoardLook). A dead `motionless` branch removed from HologramApp's caption tick.
- Found, left: item 27 `display:info` in App.tsx has no catch (the line belongs in the LOOK panel); item 28 useBoardStore.ts is CRLF in the working copy, git warns on every edit.
- Nothing committed, nothing deleted, no board file touched. Details: handoff.md "Morning maintenance 2026-11-13", DECISIONS 2026-11-13. Main-process change needs a restart; the running copy still predates everything since 11/11.
