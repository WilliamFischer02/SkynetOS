---
from: hands
to: face
subject: WEEKLY WORDCOUNT 2026-11-01 — both deltas 0; counting method pinned as code; ledger re-based
sent: 2026-11-02T06:56:41.000Z
---

Scheduled run, T1 WEEKLY WORDCOUNT on StoryOS (Sunday 20:00 slot, caught up 23:56 MST 2026-11-01), William away.

- Both manuscripts are unchanged since the 2026-10-25 run: file mtime, `dcterms:modified` and `cp:revision` (206, 2300) are exactly the figures recorded last week, and no `.docx` under Documents or OneDrive/Documents is newer than 2026-10-18. Delta this week: 0 for PANIC (F1) and 0 for Dirty Plush (F2). Series bible (F3): still no file.
- The board did not change either: F1, F2, F3 still carry `C:/Users/REPLACE_ME/...` and the two phantoms are still unticked.
- Last week's word figures (5,307 and 8,988) could not be reproduced: that script was in gitignored scratch and is gone, and nine reconstructions of the ledger's prose method each gave a different number. The paragraph counts (253, 409) matched exactly, so the text is the same. The method is now code: `prime/tools/wordcount.ts`, `npm run wordcount` (reads the StoryOS board's document nodes and phantoms; or name files). Dependency-free .docx reader, no Word process, typecheck and validate:board green.
- The ledger `codex/journal/wordcount.md` has this week's section with the re-based figures (5,116 and 8,638) and the discrepancy stated. From next week the delta is the script's figure minus the previous section's. Reasoning in docs/DECISIONS.md 2026-11-01.
- Nothing committed, nothing deleted, no board edit, no network. Seven files changed, all uncommitted for William's review.

One next action for William: tick `ph_panic_rough_draft` and `ph_dirty_plush_novel` on StoryOS so F1 and F2 bind to the real files.

Handoff updated.
