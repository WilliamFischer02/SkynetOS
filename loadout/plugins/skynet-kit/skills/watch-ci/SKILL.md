---
name: watch-ci
description: "Follow GitHub Actions runs with gh after a push, read failed job logs, separate flaky from real failures, fix and re-push. Use after pushing or when asked whether CI is green."
---

# Watch CI

A push is not finished until the run it triggered has a result you have read. Workflows here run on self-hosted GitHub Actions runners in the org `Goob-Entertainment-Co`, which changes what "stuck" and "flaky" usually mean.

## 1. Find the run

```
git rev-parse --short HEAD
gh run list --branch <branch> --limit 5
```

- Match the run to your commit by its title and time. To be certain: `gh run list --commit <full-sha>`.
- For a branch with a PR, `gh pr checks` shows every required check in one table.
- No run appeared within a minute: check that the workflow's `on:` triggers cover this branch and these paths (`.github/workflows/*.yml`). A path filter that excludes your files is a legitimate reason for no run. Say which it is.

## 2. Watch it

```
gh run watch <run-id> --exit-status
```

- `--exit-status` makes the command exit non-zero when the run fails, so the result is unambiguous.
- For long runs, run the watch in the background and carry on; do not sit in a polling loop.
- Status meanings: `queued` (waiting for a runner), `in_progress`, `completed` with a conclusion of `success`, `failure`, `cancelled`, `skipped`, or `timed_out`.

**Queued for more than about five minutes** on self-hosted runners almost always means no runner with the requested labels is online or all are busy. Check the job's `runs-on:` labels in the workflow file. You may be able to list runners with `gh api repos/{owner}/{repo}/actions/runners --jq ".runners[] | {name,status,busy}"`; this needs admin rights and may return 403. Either way, report "queued, no runner picked it up, labels: ..." to the user. Do not try to start, restart, or reconfigure a runner yourself.

## 3. Read a failure

```
gh run view <run-id>                 # which jobs and steps failed
gh run view <run-id> --log-failed    # logs of the failed steps only
```

- Find the first error, not the last. Later errors are usually fallout. Search the log for the first `error`, `FAILED`, `Error:`, or non-zero exit.
- Note the job name, the step name, and the exact failing line. Quote it verbatim in your report.
- If `--log-failed` is too large or empty, get one job: `gh run view --job <job-id> --log`. Write big logs to a scratch file and search them rather than printing them.
- Reproduce locally with the same command the step ran (copy it from the workflow file). A local reproduction turns a CI problem into an ordinary bug.

## 4. Flaky or real

Treat a failure as **real** until evidence says otherwise.

Real, fix it:
- It reproduces locally with the same command.
- The failing test or file is in or near what you changed.
- It is deterministic: compile error, type error, lint error, missing file, failed assertion with a stable message.

Probably infrastructure or flaky, verify before saying so:
- The same commit, or the base branch, passed this job recently and nothing relevant changed: `gh run list --workflow <file> --branch <default-branch> --limit 5`.
- The error is about the machine, not the code: network timeout, download failure, disk full, a locked file, a process left over from a previous job, a missing tool on the runner, a dirty workspace. Self-hosted runners keep state between jobs, so stale build output and leftover files are common causes.
- The failure is in a test known to be timing-sensitive and unrelated to your diff.

To test the flaky theory, rerun only the failed jobs once:

```
gh run rerun <run-id> --failed
```

- Passes on rerun with no code change: report it as flaky, name the test or step, and include the original error. A flaky pass is not a clean pass.
- Fails the same way again: it is real. Stop rerunning. A second rerun is not a debugging technique.
- Never rerun more than once to get to green, and never report green without saying a rerun was needed.

## 5. Fix and re-push

- Fix on the same branch with a new commit whose message says what it fixes: `fix(ci): ...` or the ordinary type for the code change.
- Run the failing command locally before pushing. Pushing to find out is slow and burns runner time.
- `git push`, then go back to step 1 for the new run. Do not rewrite pushed history to hide the red run.
- Do not edit the workflow to make it pass: no removing steps, no `continue-on-error`, no skipping tests, no loosening a required check. If the workflow itself is wrong, show the user the proposed change and wait.
- If the failure is on the runner (missing tool, full disk, stale state), you cannot fix it from the repo. Report the evidence and what needs doing on the machine.

## 6. Report in one line

Always end with a single status line, in this form:

```
CI: <green|red|queued|running|flaky-green> - <workflow> run <id> on <branch>@<short-sha> - <what failed or "all N jobs passed"> - <url>
```

Examples:
- `CI: green - verify run 18234 on fix/142-null-session@a1b2c3d - all 3 jobs passed - <url>`
- `CI: red - verify run 18240 on feat/undo@9f8e7d6 - job test, step "vitest run": board-undo.test.ts > inverse of move: expected 4, got 3 - <url>`
- `CI: queued - build run 18251 on main@4c5d6e7 - 12 min with no runner, labels [self-hosted, windows, x64] - <url>`

Get the URL from `gh run view <run-id> --json url --jq .url`.

## Done when

- [ ] The run for the exact pushed commit was identified
- [ ] Its final conclusion was observed, not assumed
- [ ] Any failure is quoted verbatim with job and step
- [ ] Flaky was claimed only with evidence, and at most one rerun was used
- [ ] No workflow, check, or test was weakened to get to green
- [ ] The one-line status was given to the user
