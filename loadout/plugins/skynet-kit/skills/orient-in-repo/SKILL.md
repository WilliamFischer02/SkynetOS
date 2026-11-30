---
name: orient-in-repo
description: "Bounded first pass over an unfamiliar repo that yields a 10-line map of purpose, entry points, commands, conventions and landmines. Use when starting work in a repo you have not read."
---

# Orient in a repo

The goal is a working map in a few minutes, not understanding of everything. Read in a fixed order, stop at a fixed budget, write the map, then start the actual task.

## Budget

- At most **12 files read** and **about 15 tool calls** before the map is written.
- Read at most the first 150 lines of any file over that length during this pass.
- Do not open source files to "see how it works" yet. One entry-point file is allowed, at step 6.
- If the budget runs out, write the map with the gaps marked `unknown`. An honest gap beats another twenty minutes of reading.

## Reading order

1. **Where am I.** One call each:
   - `git status --short --branch` (branch, dirty files; someone may be mid-change)
   - `git log --oneline -15` (what has been happening, and the commit message style)
   - `git remote -v` (which GitHub org/repo this is)
   - List the top-level directory. Names alone tell you most of the layout.
2. **Instructions written for agents.** `CLAUDE.md`, `AGENTS.md`, `.claude/` rules. These override your defaults. If they name required reading, that reading comes out of the budget first.
3. **Handoff state.** `handoff.md`, `HANDOFF.md`, `TODO.md`, `NOTES.md` at the root. If present, this is the most current statement of what is mid-flight.
4. **README.md.** Purpose, how to run, prerequisites. Skim; skip badges and marketing.
5. **The manifest.** Exactly one of: `package.json` (scripts, main, workspaces), `build.gradle(.kts)` + `settings.gradle(.kts)`, `CMakeLists.txt` + `CMakePresets.json`, `pyproject.toml`, `Cargo.toml`, `*.sln`. From it take: language and versions, the build/test/lint commands, the declared entry point, whether it is a monorepo.
6. **CI.** `.github/workflows/`: list the files, read the one that runs on `pull_request` or `push`. Take: the exact gate commands, the runner labels (`runs-on:`), required secrets.
7. **One entry point.** The file the manifest or README names as the start (`main`, `index`, `App`, `Program`). Read the top of it only, to see how the program is wired together.
8. **Recent change shape.** `git log --stat -5` to see which directories are actually being worked in.

Skip during this pass: `node_modules`, `build`, `dist`, `out`, `.gradle`, `target`, vendored code, generated files, lockfiles, binary assets.

## Things to notice while reading

- A single gate command (`verify`, `check`, `ci`). Record it exactly.
- Generated or baked directories that must not be hand-edited, and the command that regenerates them.
- Anything described as append-only, normative, or "do not edit".
- Docs that the instructions say must be updated in the same commit as code.
- Platform assumptions: Windows paths, PowerShell scripts, required local tools, required environment variables.
- Dirty files in `git status` that you did not create. They belong to someone; do not touch or revert them without asking.
- Disagreement between README and CI. CI is what is true.

## Output: the map

Write exactly this, ten lines, one line each. Use `unknown` rather than a guess.

```
Purpose:      <what it is and who uses it, one sentence>
Stack:        <language, framework, runtime versions>
Layout:       <the 3-5 directories that matter and what each holds>
Entry points: <file(s) where execution starts>
Build:        <exact command>
Test:         <exact command>
Lint/gate:    <exact command, and the CI workflow file that runs it>
Conventions:  <commit style, branch style, doc-update rules, naming>
Landmines:    <generated dirs, do-not-edit files, dirty tree, platform traps>
State:        <branch, last commit subject, anything mid-flight from handoff notes>
```

Then one sentence on where the task at hand most likely lives, and begin.

## Decision rules

- **Instructions conflict with your habits**: the repo's instructions win.
- **Monorepo**: orient at the root (steps 1-6), then repeat steps 5 and 7 only for the one package the task touches.
- **No README, no instructions, no CI**: say so in the map, and take commands from the manifest alone. Treat every command as unverified until run.
- **The task is a one-line fix in a named file**: do steps 1 and 2 only, then go to the file.
- **You already have a map from earlier in this session**: do not redo it. Run `git status --short --branch` and `git log --oneline -5` to refresh the State line.

## Done when

- [ ] The ten-line map is written and shown to the user
- [ ] Build, test and gate commands are exact strings taken from files, with gaps marked `unknown`
- [ ] Agent instructions and handoff notes, if present, were read before anything else was acted on
- [ ] No more than 12 files were read
- [ ] Pre-existing uncommitted changes were noted and left alone
