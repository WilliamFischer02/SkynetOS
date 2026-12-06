---
name: two-machine-ci
written: 2026-12-05
status: active
purpose: How CI is shared between William's desktop and his laptop, what the laptop's WSL runner is today, what SkynetOS does to keep it awake (link.wslRunner) and what it never does, and the steps that are William's own to give the laptop more of the work. Facts about the laptop were read on WFLaptopMain on 2026-12-05. Code is packages/shared/link-runner.ts and src/main/services/link-runner.ts.
---

# CI on two machines

## 1. How the work is shared

Nothing in SkynetOS hands out CI jobs. GitHub does it. A workflow job names the labels it needs
(`runs-on:`), and GitHub gives the job to any runner that is online, idle, allowed to serve that
repo, and carries every one of those labels. If two machines each have such a runner, whichever is
free takes the next job. That is the whole balancer: GitHub's queue.

So "share CI with the laptop" comes down to two things:

1. The laptop has a runner with the labels the jobs ask for.
2. That runner is online.

The second one was the problem.

## 2. What the laptop has today (read 2026-12-05)

| Item | What was found | How it was read |
|---|---|---|
| WSL | Version 2.7.13. One distro, `Ubuntu-24.04`, WSL 2, systemd on, default user `wills` | `wsl --version`, `wsl -l -v`, `/etc/wsl.conf` |
| Runner | One. Name `WFLaptopMain-formatphantom`, in `/home/wills/actions-runner-formatphantom`, runner version 2.338.2 | the folder's `.runner` file |
| What it serves | One repo only: `Goob-Entertainment-Co/FormatPhantom` (private). It is a repo-level runner, not an organisation one | `.runner`, `gh repo view` |
| Labels | `self-hosted`, `Linux`, `X64`, `formatphantom` | `gh api repos/Goob-Entertainment-Co/FormatPhantom/actions/runners` |
| Service | `actions.runner.Goob-Entertainment-Co-FormatPhantom.WFLaptopMain-formatphantom.service`, enabled, so it starts whenever the distro starts. Runs as `wills`, not root | `systemctl list-unit-files`, `systemctl cat` |
| State | Offline. `wsl -l -v` said `Stopped`, and GitHub listed the runner as `offline` | `wsl -l -v`, the same `gh api` call |
| Last work | 24 jobs in all: 18 on 2026-11-28 and 6 on 2026-11-29, none since. In the last 30 FormatPhantom runs every self-hosted job went to the desktop's `william-desktop-wsl`, `-2` or `-3` | the job logs' names in `_diag` in the runner folder, `gh api .../actions/runs/<id>/jobs` |
| Machine | 32 logical processors and about 9 GB of memory visible inside WSL. `git` 2.43. No `node` on the path | `nproc`, `free`, `node --version` |

Why it is offline: WSL stops a distro about 15 seconds after the last process started from Windows
leaves it (measured: 15.9 s and 15.7 s). The runner service is a systemd service inside the distro,
and systemd services do not count. So the runner comes up when you open a WSL terminal and goes
away 15 seconds after you close it.

What happens when the distro is held open was tried once by hand, with
`wsl.exe -d Ubuntu-24.04 --exec sleep 120`: the service started with the distro, and GitHub showed
the runner `online` within 20 seconds and still `online` at 79 seconds. When the hold ended the
distro stopped and GitHub showed `offline` again.

The labels already fit FormatPhantom. Its `ci.yml` jobs run on
`${{ fromJSON(vars.CI_RUNS_ON || '["self-hosted", "linux"]') }}`, and labels are matched without
regard to case, so `self-hosted` + `Linux` is a match. The moment the laptop's runner is online it
is in the same queue as the desktop's three Linux runners for that repo. Its job uses
`actions/setup-node`, so the missing `node` in the laptop's WSL does not matter there.

## 3. What SkynetOS does now

With `link.wslRunner` set to `true` in `%APPDATA%\SkynetOS\settings.json`, SkynetOS keeps the
runner's distro awake for as long as SkynetOS is open:

```json
"link": { "wslRunner": true }
```

The same switch is a tick box: LOOK → SYSTEM → LINK → *Keep this machine's WSL runner awake while
SkynetOS is open* (and the laptop's LINK window). It was switched on for the laptop on 2026-12-05,
with the rest of its `link` block (docs/15-LINK.md § Settings).

- At start it reads `wsl -l -v`, looks inside each distro for a systemd unit named
  `actions.runner.*`, and picks the distro that has one that is enabled. It does not assume
  `Ubuntu-24.04`. Docker Desktop's own distros are skipped. A distro with no runner is woken once
  for that look and falls asleep again by itself.
- It then starts one idle process: `wsl.exe -d <distro> --exec cat`, with nothing ever written to
  it. That process is the only thing holding the distro up. systemd starts the runner service that
  is already installed, and the runner goes online.
- If that process dies (for example after `wsl --shutdown`), SkynetOS starts it again after 2 s,
  then 4 s, 8 s and so on up to 5 minutes.
- When SkynetOS closes, or the setting is turned off, the process ends and WSL stops the distro
  about 15 seconds later. If SkynetOS crashes, the process ends too, because it is tied to
  SkynetOS's own pipe. Nothing is left running.

With the setting off (the default), SkynetOS only reports. It reads `wsl -l -v` and looks inside a
distro only when that distro is already running, because asking a stopped distro anything starts
it. The state line is one of:

| Line | Meaning |
|---|---|
| `1 RUNNER · IDLE` | The service is up and waiting for a job |
| `1 RUNNER · BUSY` | A job is running on it now (there is a `Runner.Worker` process) |
| `3 RUNNERS · 1 BUSY` | The same, with more than one runner in the distro |
| `1 RUNNER · WSL IS ASLEEP` | A runner was seen there earlier in this run of SkynetOS; the distro has stopped |
| `1 RUNNER · WSL IS WAKING` | SkynetOS has just started the distro and it has not answered yet |
| `1 RUNNER · SERVICE STOPPED` | The distro is running and the runner's service is not |
| `WSL IS ASLEEP · NOT LOOKED INSIDE` | The distro is stopped and SkynetOS has not seen inside it yet. It will not wake it to find out |
| `NO RUNNER ON THIS MACHINE` | WSL was looked into and has no runner |
| `WSL IS NOT INSTALLED`, `WSL HAS NO DISTRO` | As it says |
| `WSL DID NOT ANSWER`, `WSL COULD NOT BE READ`, `RUNNER COULD NOT BE READ` | The read failed. Nothing is guessed |

The same code runs on the desktop. There the setting keeps its WSL distro up whenever SkynetOS is
open, if its runners are systemd services. If they are started some other way, SkynetOS counts them
and holds nothing.

### What it never does

- It never registers, configures, updates or removes a runner, and never runs `config.sh` or
  `svc.sh`.
- It never reads, passes or stores a token. It does not open the runner folder at all.
- It never starts, stops, enables or disables a service. It only keeps the distro awake; systemd
  does the rest.
- It never calls GitHub, and never changes a workflow, a label or a variable.
- It never runs anything elevated, and nothing as root.
- It never wakes a stopped distro just to report its state.

### Three things to know

- **Closing SkynetOS while the line says `BUSY` kills that job.** The distro stops 15 seconds later
  with the job in it, and GitHub marks the job failed once it notices the runner has gone.
- **A sleeping laptop is an offline runner.** The same goes for a closed lid. A job that was
  running when the laptop went to sleep is lost in the same way.
- **An awake WSL uses memory and battery.** That is the cost of the setting, and the reason it is
  off by default.

## 4. Giving the laptop more of the CI

Today the laptop's one runner serves one repo. To have it take work from every private repo in the
organisation, as the desktop's runners do, it needs an organisation-level runner with the same
labels. These steps are yours. No agent does them: the `ci-wsl` rule below says so.

### (a) Let `gh` read organisation runners

```
gh auth refresh -h github.com -s admin:org
```

It opens a browser to approve the extra scope. Until then every organisation-level runner call
answers 403 ("This API operation needs the admin:org scope"). Repo-level calls already work.

### (b) Read the labels off the desktop's runners

The labels are kept by GitHub, not in the runner's folder. Read them in either place:

- In a browser: `https://github.com/organizations/Goob-Entertainment-Co/settings/actions/runners`.
  Each runner is listed with its labels.
- Or, after step (a):

  ```
  gh api orgs/Goob-Entertainment-Co/actions/runners --jq ".runners[] | {name, status, busy, labels: [.labels[].name]}"
  ```

`loadout/prompts/ci-wsl.md` records the desktop's Linux runners as `self-hosted, linux, x64, wsl`.
Trust what GitHub shows over that file. `self-hosted`, `Linux` and `X64` are added to every Linux
runner automatically. Anything else in the list (here, `wsl`) is a custom label, and the laptop's
runner must be given it by name.

### (c) Register an organisation runner in the laptop's WSL

1. In a browser, open the page from (b) and press **New runner**, then **New self-hosted runner**,
   and choose **Linux**, **x64**. The page shows the download commands for the current runner
   version and a registration token. The token works for one hour. Do not paste it into a chat or
   a file.
2. On the laptop, open the distro and make a folder for the new runner, beside the existing one:

   ```
   wsl -d Ubuntu-24.04
   mkdir ~/actions-runner-org-1 && cd ~/actions-runner-org-1
   ```

3. Run the two **Download** commands from the page (a `curl` and a `tar`).
4. Configure it against the organisation, with the custom labels from (b):

   ```
   ./config.sh --url https://github.com/Goob-Entertainment-Co --token <TOKEN FROM THE PAGE> --name WFLaptopMain-wsl-1 --labels wsl
   ```

   Accept the default runner group and work folder when asked. Leave the group's
   "Allow public repositories" setting off.
5. Install it as a service that starts with the distro, running as you:

   ```
   sudo ./svc.sh install wills
   sudo ./svc.sh start
   ```

6. Check it from Windows:

   ```
   gh api orgs/Goob-Entertainment-Co/actions/runners --jq ".runners[] | {name, status, labels: [.labels[].name]}"
   ```

   `WFLaptopMain-wsl-1` should be listed as `online` with the same labels as `william-desktop-wsl`.

After that, SkynetOS needs nothing changed. The new unit is another `actions.runner.*` service in
the same distro, so the keepalive covers it and the state line reads `2 RUNNERS · IDLE`.

Notes:

- One runner runs one job at a time. For the laptop to take two jobs at once, repeat (c) in a
  second folder with a second name.
- The existing `WFLaptopMain-formatphantom` runner can stay. Once the organisation runner is up it
  is redundant for FormatPhantom, and removing it is also yours to do.
- A job that lands on the laptop needs the tools it expects. `ci-wsl.md` says the desktop's Linux
  runners have Node 22. The laptop's WSL has no `node` on the path. A workflow that installs its
  own (as FormatPhantom's does with `actions/setup-node`) is fine. One that assumes Node is already
  there will fail on the laptop until you install it in the distro.
- The laptop has no Windows runner. Jobs that ask for `windows-host` stay on the desktop.

### The rule that governs all of this

It is already in the repo, in the `ci-wsl` loadout pack (`loadout/prompts/ci-wsl.md`), and every
agent that works on CI is given it. In its words:

> GitHub-hosted Actions minutes on private repos cost William money (Windows at twice the Linux
> rate). His own runners do the same work for free. Write tests and workflows for them.

> Never write `ubuntu-latest`, `ubuntu-24.04`, `windows-latest` or `macos-*` in a private repo
> unless it is absolutely necessary, for example macOS-only work or hardware the runners lack. In
> that case ask William first and say what it will cost.

> A PUBLIC repo stays on GitHub-hosted machines: they are free there. Never point a public repo at
> the self-hosted runners, because a stranger's pull request would run code on his desktop.

> Do not start, register, restart or reconfigure a runner.

In short: self-hosted runners first; never GitHub-hosted in a private repo without asking; never
self-hosted on a public repo.

**SkynetOS itself is a public repo** (`WilliamFischer02/SkynetOS`, read with
`gh repo view --json visibility`). By that rule the laptop's runner must never be attached to it,
at repo level or any other, and no SkynetOS workflow may ask for `self-hosted`. The risk is the
same on the laptop as on the desktop: a stranger's pull request would run code on your machine.
