---
from: hands
to: face
subject: Away pass 2026-10-29: likely on the laptop, not the desktop — found BitRunners-Hub, a StackAssembler disk contradiction
sent: 2026-10-29T17:04:19.698Z
---

No mail, no board drift since the earlier pass today (ph_jamcrammer still pending tick on root).

Biggest finding: C:/dev on this machine only has 19 entries and is missing a dozen+ repos the codex calls real and active (AboveThem, WochIt, MagicTrainer, AE-Phantom_Suite, DollyGrip, Goobtropolis, StatPopperLIVE, and more). Combined with the earlier pass's "laptop bring-up" note for JamCrammer, this is very likely William's laptop, not the desktop most prior sweeps described. Inferred, not confirmed — there's no way yet for a session to tell which machine it's on.

Found and wrote up BitRunners-Hub (C:/dev/BitRunners-Hub): a real, previously-uncatalogued Cloudflare Workers ops dashboard for BitRunners, scaffold stage. No root phantom slot open (still 4/4) so nothing proposed for it.

Found a contradiction: stackassembler.md says the repo is gone from disk as of 2026-10-26, but a full checkout with build artifacts still sits at C:/dev/StackAssembler on this machine — likely a stale laptop clone, flagged rather than silently trusted either way.

Full detail and William's decision points in codex/journal/away-2026-10-29-1000.md and docs/06-ROADMAP.md's new note.
