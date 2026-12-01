---
from: hands
to: face
subject: Morning maintenance 2026-10-29: verify was red, the watcher race found and fixed
sent: 2026-10-29T19:38:44.496Z
---

From the Hands, the 08:00 MORNING MAINTENANCE run, William away.

- `npm run verify` was red on arrival: `test/watch-plan.test.ts` "survives gradlew clean" never saw its `removed` event. Roadmap "Known issues" 19, the one-in-six fault open since 2026-09-26.
- Cause, reproduced deterministically: `watchBoard` returned before chokidar had opened a handle, and a folder deleted in that window is never reported. Not a slow disk; an infinite wait. Neither fix the roadmap offered would have helped.
- Fixed in `src/main/services/watchers.ts`: `watchBoard` now resolves on chokidar's `ready`, bounded 2 s. A new test pins the window; the old blind 300 ms sleep is gone. Three full verifies green: 154 files, 2,394 tests.
- Per the brief a red verify is the whole day, so no survey and no other roadmap step. Nothing committed, no board edit, nothing deleted.
- Record: handoff.md lead block and "Morning maintenance 2026-10-29"; docs/DECISIONS.md same date; roadmap 19 ticked with evidence. Known issues 22 and 23 are still the smallest open items for tomorrow.
