---
name: debug-systematically
description: "Reproduce, minimise, test one hypothesis at a time, bisect, fix the cause and add a regression test. Use for any bug, failing test or unexpected behaviour before proposing a fix."
---

# Debug systematically

A fix proposed before the failure has been reproduced is a guess. Work through these stages in order. Do not skip ahead because the cause seems obvious; obvious causes are checked in two minutes at stage 3.

## 1. Reproduce

- Get the exact failure on your screen: one command, its full output, its exit code. Write the command down.
- Record the expected behaviour and the actual behaviour as two concrete sentences. "It's broken" is not a symptom.
- Capture the environment that matters: branch and commit (`git rev-parse --short HEAD`), dirty files (`git status --short`), runtime versions, OS, relevant environment variables.
- If it fails only sometimes, run it 10 times and record the ratio. In PowerShell: `1..10 | ForEach-Object { <cmd>; $LASTEXITCODE }`. A 3-in-10 failure needs a different approach (stage 4, timing and shared state) than a 10-in-10.
- If you cannot reproduce it, stop and say so. Ask for the exact steps, input, and logs. Do not fix a bug you have not seen.

## 2. Minimise

Shrink the reproduction until removing anything else makes the failure disappear.

- Run one failing test, not the suite. Use the runner's filter (`vitest run path -t "name"`, `gradlew test --tests "Class.method"`, `ctest -R name --output-on-failure`, `pytest path::test`).
- Cut the input: half the file, half the records, half the config. Keep the half that still fails.
- Remove layers: call the function directly instead of through the UI, the IPC, the network.
- The result is a reproduction that runs in seconds. Every later stage depends on that speed.

## 3. Hypothesise, one at a time

- Read the error message and the full stack trace, top to bottom, before forming a theory. Open the file:line it names.
- State one hypothesis in a form that can be proven false: "X is null at line N because Y returns early when Z".
- State the observation that would confirm it and the one that would refute it, before looking.
- Make one change or one observation to test it. Never two at once; you will not know which mattered.
- Refuted: write it down as ruled out and form the next one. Do not revisit it.
- After three refuted hypotheses, stop theorising and go to stage 4 or 5. You are missing a fact.

## 4. Instrument, do not guess

- Print or log the actual values at the boundary where correct data becomes incorrect data. Follow the data backward from the failure until you find the first place it is wrong.
- Log inputs and outputs of the suspect function, with types and lengths, not just "got here".
- Use the debugger or a breakpoint when the state is too large to print.
- For intermittent failures, log timestamps and identifiers (thread, process, request id), then compare a passing run against a failing run line by line.
- Suspect, in rough order of frequency: your most recent change, wrong assumptions about input shape, stale build output or caches, environment differences, concurrency, the dependency. Rebuild clean once before blaming anything exotic.
- Remove all temporary instrumentation before finishing. Check with `git diff`.

## 5. Bisect when it used to work

Use this when there is a known good commit and no clear suspect.

1. The working tree must be clean: `git status --short` prints nothing. If it is not, stop and ask the user how they want the uncommitted work kept. Do not discard it.
2. Find a good commit: a release tag, or check out an older commit and confirm the reproduction passes there.
3. Run:
   ```
   git bisect start
   git bisect bad                 # current commit fails
   git bisect good <good-sha>
   ```
4. At each step git checks out a commit. Rebuild if needed, run the reproduction, then `git bisect good` or `git bisect bad`. If the commit cannot be built or tested, `git bisect skip`.
5. Automate when the reproduction is one command that exits 0 on pass and non-zero on fail: `git bisect run <command>`. Exit code 125 means skip.
6. Git names the first bad commit. Read it with `git show <sha>`.
7. Always finish with `git bisect reset` to return to the original branch, and confirm with `git status --short --branch`.

## 6. Fix the cause

- Explain the mechanism in two sentences: what happens, and why that produces the symptom. If you cannot, you have not found the cause yet.
- Fix where the bad value is created, not where it finally crashes. A null check at the crash site that hides a broken producer is a symptom patch.
- Search for the same mistake elsewhere (`rg` for the pattern) and report siblings; fix them if they are in scope.
- Keep the fix minimal. Refactoring you noticed along the way is a separate change.

## 7. Lock it in

- Write a test that fails on the unfixed code for the reason you identified, then passes with the fix. Run it both ways and watch it fail first.
- Rerun the original reproduction from stage 1, then the repo's full gate.
- Report: symptom, cause, fix, the test added, and what was run.

## Stop and ask when

- The failure cannot be reproduced after a genuine attempt.
- The fix requires changing behaviour other code or other people may rely on, a public interface, a schema, or data on disk.
- The cause is in another repo, a dependency, or infrastructure you do not own.
- Roughly 45 minutes have gone without narrowing. Report what is ruled out and what you would try next.
- Continuing would need a destructive step, elevated rights, or secrets.

## Done when

- [ ] The failure was reproduced with a written command before any fix
- [ ] The cause is explained as a mechanism, not a correlation
- [ ] The fix is at the origin of the fault
- [ ] A regression test was seen failing before the fix and passing after
- [ ] Temporary logging is removed and `git bisect reset` was run if bisect was used
- [ ] The full gate was rerun and its result reported
