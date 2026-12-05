# Tests and CI on William's machines

GitHub-hosted Actions minutes on private repos cost William money (Windows at twice the Linux rate). His own runners do the same work for free. Write tests and workflows for them.

Test locally first
- Run the repo's own test command on this PC before any push. That is the gate. CI is a second look, never the way to find out whether something works.

Where CI runs
- The org `Goob-Entertainment-Co` has self-hosted runners on his desktop: three Linux runners in WSL Ubuntu (labels `self-hosted, linux, x64, wsl`, Node 22) and three Windows runners (`self-hosted, windows-host`). GitHub's scheduler is the queue: a job waits for an idle runner that has all of its labels.
- In a PRIVATE repo in the org, every job uses this line:
  `runs-on: ${{ fromJSON(vars.CI_RUNS_ON || '["self-hosted", "linux"]') }}`
  A job that really needs Windows uses this one:
  `runs-on: ${{ fromJSON(vars.CI_WINDOWS_RUNS_ON || '["self-hosted", "windows-host"]') }}`
- Prefer Linux jobs. Tests should pass on Ubuntu: no drive letters or backslash paths, file names are case-sensitive, and nothing may assume a Windows-only tool unless the code itself is Windows-only.
- Never write `ubuntu-latest`, `ubuntu-24.04`, `windows-latest` or `macos-*` in a private repo unless it is absolutely necessary, for example macOS-only work or hardware the runners lack. In that case ask William first and say what it will cost.
- A PUBLIC repo stays on GitHub-hosted machines: they are free there. Never point a public repo at the self-hosted runners, because a stranger's pull request would run code on his desktop. To check: `gh repo view --json visibility`.
- A private repo outside the org (owner `WilliamFischer02`) cannot reach the runners, so every run it makes is billed. Do not add or widen CI there. Tell William the repo would have to move into the org; that is his decision.

Hands off
- Do not start, register, restart or reconfigure a runner. Do not touch the org variables `CI_RUNS_ON` and `CI_WINDOWS_RUNS_ON`: they are his switch back to GitHub-hosted machines.
- A job queued for more than about five minutes means the runners are busy or offline. They come up when he logs in. Report it with the job's labels and do not wait it out.
- Self-hosted runners keep files between jobs. Start each job from a fresh checkout, rely on nothing an earlier job left behind, and cache on purpose.
- Keep workflows cheap. Run the same commands you ran locally, with no matrix or schedule the repo does not need. A scheduled workflow in a private repo is a recurring bill unless it runs self-hosted.
