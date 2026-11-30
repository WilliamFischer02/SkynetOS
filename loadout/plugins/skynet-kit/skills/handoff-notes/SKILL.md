---
name: handoff-notes
description: "Write end-of-session notes for the next agent covering done, mid-flight, next, landmines and exact resume commands. Use when wrapping up a session or when asked for a handoff."
---

# Handoff notes

The reader is an agent or person with none of this session's context, starting cold, possibly on another machine. They should be able to resume in five minutes from the notes alone. Everything in the notes must be true at the moment you write it.

## 1. Gather facts first

Run these and use their output. Do not write the notes from memory of the session.

```
git status --short --branch
git log --oneline -10
git diff --stat
git stash list
```

Also collect:
- The last result of the repo's gate (build/test/lint): the command, pass or fail, and when it ran relative to your final edit. If you edited after the last run, either rerun it or record it as not rerun.
- Open PRs for this work: `gh pr list --head <branch>`, and their check state with `gh pr checks <n>`.
- Background processes, dev servers, or watchers you started. Stop the ones you started, or list them.
- Temporary files, debug logging, or scratch branches you created.

## 2. Where the notes go

1. If the repo has `handoff.md` (any case) at its root, that is the place. Read it first, and follow the repo's own rule for it. Many repos say to overwrite it each session; if the instructions do not say, overwrite it, carrying forward any still-true items from the old "Next" and "Landmines" sections.
2. If the repo's instructions name a different file or location (a `docs/` file, a journal directory), use that.
3. If there is nothing, do not create a file unprompted. Give the notes in the conversation and propose adding `handoff.md` at the repo root; create it only if the user agrees.
4. Never put handoff notes in the README, in code comments, or in a commit message alone.

The notes are a working file. Whether they are committed follows the repo's convention; if the file is already tracked, leave committing to the usual commit flow and the user's say-so.

## 3. Structure

Use these sections, in this order. Keep the whole file under about 80 lines; it is a briefing, not a log of the session.

```markdown
# Handoff - <YYYY-MM-DD HH:MM local> - <branch>@<short-sha>

## State
<one or two sentences: what this session was for and where it stands>
Gate: `<command>` -> <pass | fail: what> (<run after final edit | not rerun since edit to X>)
Tree: <clean | N uncommitted files: list them> - <pushed | N commits unpushed>

## Done
- <finished and verified thing> (<commit sha or file>)

## Mid-flight
- <thing started and not finished>: <exact current state>, <file:line where work stopped>, <what remains>

## Next
1. <the single most useful next step, concrete enough to start immediately>
2. <then>

## Landmines
- <thing that will waste the next person's time or cause damage>: <how to avoid it>

## Resume
<exact commands, in order, from a fresh shell at the repo root>
```

## 4. What goes in each section

**Done**: only things that are complete and that you verified. One line each, with the commit or file. If it was not verified, it belongs in Mid-flight with "unverified".

**Mid-flight**: the most valuable section. For each item: what state the code is in right now (compiles? tests pass? half-renamed?), where you stopped, and the remaining steps. Include uncommitted changes and say whether they are safe to keep or are experiments. Include any hypothesis you were testing and what is already ruled out, so it is not repeated.

**Next**: ordered, starting with a step that needs no further investigation to begin. Mark anything that is waiting on the user or on another person, and what exactly it is waiting for.

**Landmines**: things you learned the hard way. Flaky tests and their names. Commands that look right and are wrong. Files that must not be edited by hand. Steps that need to happen in a particular order. Machine-specific facts (a path that exists only on one machine, a tool that must be installed). Decisions the user made this session that the code does not make obvious.

**Resume**: literal commands that work when pasted, in PowerShell unless the repo uses Git Bash scripts. For example:

```
cd C:\dev\<Repo>
git switch <branch>
git pull
npm install
npm run verify
```

Followed by the one command that reproduces the thing being worked on.

## 5. Truthfulness rules

- Write what is, not what was intended. "Implemented and tested" requires both to have happened.
- Carry the same distinction as a verification report: ran and passed, ran and failed, not run.
- Failing tests, a red CI run, or a broken build go in State on the first lines, not buried in Landmines.
- No "should work", "mostly done", or "nearly there". Say what remains.
- Do not leave stale items from the previous handoff. Each carried-forward line must be re-checked or dropped.
- Use absolute dates and times, exact branch names, exact file paths. "Yesterday" and "the new file" mean nothing to the next reader.
- Never include secrets, tokens, or credentials. Refer to where they are configured instead.
- If you made a mistake this session that left something in a worse state, say so plainly and say how to recover.

## Done when

- [ ] The notes were built from fresh `git status`, `git log`, and the last gate result
- [ ] They are in the repo's handoff file, or were given in the conversation with a proposal to add one
- [ ] State, Done, Mid-flight, Next, Landmines, and Resume are all present; empty ones say "none"
- [ ] Every Done item was verified; everything else is under Mid-flight
- [ ] Resume commands are literal and paste-ready
- [ ] Processes started this session are stopped or listed, and temporary debris is removed or listed
- [ ] A reader with no context could start the first Next step without asking a question
