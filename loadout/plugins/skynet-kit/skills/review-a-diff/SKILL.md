---
name: review-a-diff
description: "Review a change for correctness, then tests, then clarity, and report findings ranked by severity with file:line. Use when asked to review a diff, branch or PR, or before committing your own."
---

# Review a diff

The job is to find what is wrong, not to describe what the change does. Go in three passes, in order. Do not spend attention on naming while a correctness question is open.

## 0. Get the diff and the intent

- Your own uncommitted work: `git diff` and `git diff --staged`. Include new files: `git status --short`.
- A branch: `git diff <base>...HEAD` (three dots: changes since the branch point) and `git log --oneline <base>..HEAD`.
- A pull request: `gh pr view <n> --json title,body,baseRefName,files` then `gh pr diff <n>`.
- State in one sentence what the change is supposed to do. If you cannot tell from the description, commits, or linked issue, that is the first finding.
- Read the changed code in context. Open each touched file around the hunk; a diff alone hides the caller, the early return above, and the lock held below.
- Review all of it. If the diff is too big to review properly (roughly over 600 changed lines of real logic), say so and review by commit or by directory rather than skimming.

## Pass 1: correctness

For each hunk, ask what input or sequence of events makes it wrong.

**Edge cases**
- Empty, null/undefined, zero, one, many, maximum. Negative numbers. Duplicates.
- Boundaries: off-by-one in loops and slices, inclusive versus exclusive ranges, integer overflow, float comparison.
- Strings: empty, whitespace, Unicode, very long, containing the separator or quote character.
- Paths on Windows: backslashes, spaces, drive letters, case-insensitivity, long paths, a file locked by another process.
- Time: time zones, DST, clock moving backward, midnight.

**Error paths**
- Every call that can fail: is the failure checked, and is the handling right, or is it swallowed?
- Empty `catch` blocks, ignored return values, promises without `await` or a rejection handler.
- Is the error message enough for someone to act on? Does it leak secrets or paths it should not?
- After a failure halfway through, is state left consistent, or half-written?

**Concurrency**
- Shared mutable state touched from more than one thread, task, process, or event handler.
- Check-then-act sequences (exists then open, read then write) that another actor can interleave.
- Async ordering: can two calls resolve in the opposite order to the one assumed? Is a stale response applied over a newer one?
- Locks: taken in a consistent order, released on every path, not held across an await or I/O.

**Resource cleanup**
- Files, handles, sockets, child processes, timers, listeners, subscriptions, watchers, temp files: each one opened has a close on every path, including the error path.
- Cleanup in `finally` / `using` / `defer` / RAII, not only on the success path.

**Behaviour and contract**
- Does it do what the stated intent says, completely? What did the author forget to change: other callers, the other platform, the docs, the schema, the migration?
- Does it change behaviour for existing callers? Search for usages of anything whose signature or semantics changed.
- Input from outside the process (user, file, network, another agent): validated before use? Injection into shell commands, SQL, paths, or HTML?
- Secrets, tokens, or personal data in code, logs, or test fixtures.

## Pass 2: tests

- Is there a test that would fail if this change were reverted? If not, the behaviour is unprotected.
- Do the tests assert on the outcome, or only that nothing threw?
- Are the edge cases you found in pass 1 covered? Each uncovered one is a finding.
- Were existing tests deleted, skipped, or loosened? That needs a stated reason.
- Do the tests depend on timing, ordering, network, or the local machine?
- Run them if you can. A review that includes "I ran X and it passed/failed" is worth more than one that does not.

## Pass 3: clarity

Only now, and only where it matters to the next reader.

- Names that mislead (a `count` that is an index, an `isReady` that means "started").
- Functions doing two jobs; deep nesting that an early return would flatten.
- Comments that contradict the code, or code whose reason is not recoverable from reading it.
- Duplication of logic that already exists elsewhere in the repo.
- Dead code, leftover debug output, commented-out blocks, unrelated changes mixed in.
- Do not report formatting a linter would catch, or personal preference.

## Report

Lead with a one-line verdict, then findings ordered by severity. Every finding has a location, the concrete failure, and a suggested fix.

Severity:
- **Blocker**: wrong results, data loss, crash, security hole, or broken build. Must be fixed.
- **Major**: wrong in a plausible case, missing error handling, missing test for core behaviour. Should be fixed before merge.
- **Minor**: unlikely edge case, clarity problem that will cause a future bug.
- **Nit**: optional polish. At most five; drop the rest.

Format:

```
Verdict: <ready | ready after majors | not ready> - <one sentence>

[Blocker] src/session/store.ts:88 - resume() reads sessionId before the null check on line 91; a node with no prior session throws TypeError. Move the check above the read.
[Major]   src/session/store.ts:120 - write is not awaited; a crash right after returns success with nothing on disk. Await it and propagate the error.
[Minor]   test/store.test.ts:40 - asserts only that no error is thrown; assert the stored id.

Checked and found sound: <areas you examined that are fine>
Not reviewed: <files or aspects you did not examine, and why>
Ran: <commands run and their results, or "nothing run">
```

Rules:
- State a finding as a failure scenario ("when X, Y happens"), not as a doubt ("might this be an issue?"). If you are unsure, say what you would need to check, and check it if you can.
- Verify before reporting: open the line and confirm it says what you think. A wrong finding costs the author more than a missed nit.
- No findings is a valid result. Say what you checked.
- Reviewing your own change: fix blockers and majors before presenting, then report what you fixed.
- Reviewing someone else's PR: report to the user. Post comments to GitHub only if the user asked for that.

## Done when

- [ ] Intent was stated and the whole diff was read in context
- [ ] All three passes were done in order
- [ ] Every finding has file:line, a concrete failure scenario, and a fix
- [ ] Findings are ranked, with a verdict on top
- [ ] The report says what was not reviewed and what was run
