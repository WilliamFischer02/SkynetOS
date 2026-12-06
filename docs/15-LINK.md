# 15 — The link: two machines, one SkynetOS (M16)

**Status: built 2026-12-05 on the laptop. Unit tested and typechecked. Never run between the two
real machines, and nothing in it has been seen on a screen.** § What is not proven lists exactly
what that leaves open.

William, 2026-12-05: "a feature … that runs SkynetOS remotely on my PC and the version running on my
laptop simply remotely controls the PC skynetOS and runs its tasks on that device. On Skynet I want
the laptop to appear as the largest other planet / moon in JARVIS' ui globe, and the connection
between the laptop and the PC to be visually represented in JARVIS. Both devices processing power
can also be utilized, I want skynet to automatically load certain tasks onto the laptop and others
onto the PC. My laptop SkynetOS should be aware that it is the moon and should center the moon in
the graphic. whereas on my PC the graphic remains as the main globe. But additionally this means the
WSL workload / ci tests workload can be split as well."

## The shape of it

Two roles, and a machine that has neither.

| Role | Which machine | How it gets the role | On JARVIS' globe |
|---|---|---|---|
| `primary` | the PC | nothing is set: a device paired with it **as a satellite** makes it one (`effectiveRole`) | the globe, as always, with the laptop as its largest moon |
| `satellite` | the laptop | `link.role: "satellite"` in that machine's settings.json, with the PC's tailnet address | the moon, centred, with the PC as the globe beside it |
| `solo` | either, unpaired | the default | unchanged: nothing new is drawn |

The laptop does three things once it is a paired satellite:

1. **It shows the PC's console.** A window of the laptop's SkynetOS holds the page the PC's remote
   server already serves to a paired device (docs/08). It is the PC's own page, so it always matches
   the PC's version, and every agent, tab and command in it runs on the PC.
2. **It takes work the PC hands it.** The laptop's main process keeps one connection to the PC. Over
   it the PC can ask for one of two things (§ Jobs) and nothing else.
3. **It says how it is.** Every 5 s it reports load, memory, power and its runner's state, which is
   what the PC places work by and what the globe draws.

Nothing new listens anywhere. The laptop dials the PC's existing bridge
(`https://<pc>.<tailnet>.ts.net`, published by `tailscale serve`, bound to 127.0.0.1 on the PC). The
PC never dials the laptop, and the laptop does not need its own remote server on.

```
 LAPTOP (satellite, the moon)                         PC (primary, the globe)
 ┌──────────────────────────────┐                     ┌───────────────────────────────┐
 │ PC window  ── https + wss ───┼──── tailnet ───────►│ remote-server.ts 127.0.0.1    │
 │  (the PC's page, no bridge)  │   one device token  │   /            the console    │
 │ link-client.ts ── wss /ws ───┼────────────────────►│   /ws  auth { link: 1 }       │
 │   hello · beat · report  ──► │                     │        link-host.ts           │
 │   ◄── welcome · beat · job   │                     │ scheduler.ts ─ taskGate ─┐    │
 │ scheduler.ts (gated)         │                     │ link.ts ─ runSplitTests ─┴──► │
 │ link-jobs.ts (its own tree)  │                     │                               │
 └──────────────────────────────┘                     └───────────────────────────────┘
```

| File | What it is |
|---|---|
| `packages/shared/link.ts` | every rule, pure: roles, addresses, frames, placement, the scheduler's gate, the test cut, what is shown |
| `src/main/services/link-host.ts` | the PC's half: the satellite it knows, jobs out, reports in. Plain Node |
| `src/main/services/link-client.ts` | the laptop's half: dial, pair, beat, run a job, back off. Plain Node |
| `src/main/services/link-jobs.ts` | what a machine does in its own checkout: read its commit, run test shards |
| `src/main/services/link.ts` | the Electron glue: which role, this machine's load, the sealed token, who is told |
| `src/main/services/satellite-window.ts` | the laptop's two windows: the PC's console, and its own LINK panel |
| `src/main/services/link-runner.ts`, `packages/shared/link-runner.ts` | this machine's WSL runner: its state, and the hold that keeps it awake |
| `src/renderer/ui/LinkPanel.tsx` | the LINK panel (LOOK → SYSTEM, and the `#link` window) |
| `packages/shared/link-globe.ts`, `src/renderer/hologram/globe.ts` | the other machine as a body on the globe, and the ribbon between them |

## Pairing

It is the docs/08 pairing with one more word. The laptop posts
`{ code, name, kind: "satellite" }` to the PC's `/pair`; the PC stores `kind: "satellite"` beside
the device's token hash (`remote-devices.json`). That stored kind is the whole of the PC's
configuration: it is what makes the PC the primary, and revoking the device makes it solo again.

The laptop keeps its token sealed with the OS's own key (`safeStorage`, DPAPI on Windows) in
`userData/link-token.json`. It is never in settings.json, the board, the repo or a log. A machine
that cannot seal a secret keeps the pairing for that run only.

**A refused token is never tried twice.** The PC counts bad tokens toward the lockout that turns
remote off for every device (docs/07 § Remote devices: 10 in 10 minutes). So the client clears a
refused token, says `REFUSED` and stops dialling until William pairs again.

**A PC that predates the link** answers the same handshake without `link: 1`. The laptop then shows
`old`: its window onto the PC works, and no work is shared. It also means a laptop that paired with
an old PC paired as a plain device and must pair again after the PC updates.

## The wire

The docs/08 socket, with one field more in each direction. The laptop authenticates with
`{ t: "auth", token, link: 1 }`. A PC that knows the link answers `{ t: "auth", ok: true, link: 1 }`
only when that device paired as a satellite. From then on `{ t: "link", m }` frames flow both ways,
each read by a parser that keeps only the fields it knows (`parseLinkUp`, `parseLinkDown`).

| Direction | Frame | What it carries |
|---|---|---|
| laptop → PC | `hello` | name, processors, memory, the checkout's commit and whether it is clean, the version, what it can do (`task`, `tests`) |
| laptop → PC | `beat` (every 5 s) | CPU in use, memory free, work running, on battery or not, the runner's state |
| laptop → PC | `report` | a job's id, `accepted` · `running` · `done` · `failed` · `refused`, a sentence, and for tests a tally |
| PC → laptop | `welcome`, `beat` | the same facts about the PC |
| PC → laptop | `job`, `cancel` | § Jobs |

A link connection carries nothing else. It receives none of the events a console page gets, and a
`call` on it is answered `A LINK CONNECTION CARRIES NO CALLS`. The laptop's window onto the PC is a
separate, ordinary device connection, under the ordinary `REMOTE_METHODS` allowlist.

20 s of silence either way and the link is treated as down. The laptop redials with a backoff that
tops out at 30 s; while it is not linked it asks `HEAD /` once a minute to tell "the PC is there but
will not link" (`reachable`) from "the PC is gone" (`away`).

## Jobs

**What crosses is never a command line.** The job list is closed (`JOB_KINDS`):

| Job | What the PC sends | What the laptop runs |
|---|---|---|
| `task` | a task's key, the run mode, the slot | **its own** copy of that scheduled task, from its own board, by its own rules (`runTaskForPeer`). Refused (`peerTaskRefusal`): a key that is not a task on the laptop's board, one switched off there, and **one the laptop's own board does not give to the laptop** (`satellite` or `auto`). The PC's tasks are on the laptop's board too, and no job runs one there |
| `tests` | which shards of how many, and the commit | `node <its own checkout>/node_modules/vitest/vitest.mjs run --shard=i/n`, only if its checkout is at that commit and clean |

So the worst a PC that had been taken over could do over the link is start the tasks the laptop's
board already gives the laptop, and the laptop's own test suite. It cannot name a program, a path, an argument or a prompt.

A job is accepted within 15 s or counted as not delivered. A task job has 3 minutes to report (a
scheduled `agent.run` reports once the session is started, not when it ends); a test job has 20.

## Where work goes

A `task.scheduled` node has one new field, `machine`:

| `machine` | Means |
|---|---|
| absent, or `primary` | the PC runs it. This is every task that existed before the link |
| `satellite` | the laptop runs it |
| `auto` | whichever has room, decided at the moment it is due |

`placeWork`, first rule that applies:

1. **A pin is kept.** A task pinned to a machine that is not there waits, and says why. It is never
   moved to the other machine.
2. Only one machine can run it: that one.
3. `auto`, both able: the PC, unless the laptop is on mains power, has at least 10% of its memory
   free, and either has clearly more room (a quarter more free processors, and at least one more) or
   the PC is saturated (CPU at 80% or memory under 10%) while the laptop is not. Ties go to the PC.

"Room" is free processors less the work already running there (`headroom`).

### One clock

SkynetOS open on both machines used to fire every task twice (the 2026-10-29 landmine). Now each due
slot is asked of `scheduleGate`:

| This machine | The other one | Own / PC's task | `satellite` task | `auto` task |
|---|---|---|---|---|
| solo | — | runs | not run, says so | runs |
| primary | linked | runs | handed to the laptop | placed (`placeWork`) |
| primary | not linked | runs | **held**, says so, slot left unspent | runs here |
| satellite | linked | nothing: the PC's clock decides | nothing | nothing |
| satellite | PC reachable, not linked | nothing | runs here | nothing (the PC runs its own) |
| satellite | PC away | nothing | runs here | runs here |

Three slot rules close the gaps between the rows (`planRuns`, `markSlot`):

- A machine that leaves a slot to the other one **spends it** too, so it does not "catch up" the
  same slot when the link drops a minute later.
- A held slot is **not** spent: when the laptop links inside the task's catch-up window, it runs
  once. Past the window it does not: a task is never run hours late.
- A slot the laptop runs for the PC is marked on the laptop before the run starts.

The table is total and is tested as such: for every pair of beliefs the two machines can hold about
the link, no task is run by both (`test/link.test.ts`).

RUN NOW follows the pin, not the clock (`manualGate`): on the PC a `satellite` task is handed over or
refused in words; on the laptop a PC task is refused with where to press instead.

**The laptop never runs the PC's tasks**, linked or not. The morning maintenance and the nightly
journal need the PC's runners, mail and private folders, which the laptop does not have.

## The test suite, cut in two

`RUN THE TESTS ON BOTH MACHINES` (LINK panel, on the PC) runs `npm test` across both:

- vitest's own `--shard=i/n`, in the lane `npm test` runs first. The cut follows free processors,
  in at most 8 shards (`splitShards`): 24 free processors on one machine and 16 on the other cut 3
  and 2 of 5.
- Both checkouts must be at the same commit with nothing uncommitted, or the whole run stays on the
  PC and the message says which condition failed. The laptop checks again when the job arrives.
- If the laptop does not return a tally (the link dropped, it refused), its shards run on the PC
  afterwards. The answer is always for the whole suite.
- The timing lane (`test:timing`, the files with timing floors) runs afterwards on the PC alone, and
  only if everything before it passed. Timing floors are not shared with a second machine.
- It is not `npm run verify`: typecheck, board validation and the asset bake stay local.

## CI and the WSL runners

The link does not move GitHub Actions jobs. GitHub's own queue does that, once both machines have a
self-hosted runner with the labels a workflow asks for. What SkynetOS adds is on the laptop's side,
where WSL stops about 15 s after the last process leaves it and takes the runner offline:

- `link.wslRunner: true` holds the distro that has a runner unit awake while SkynetOS is open, with
  one child (`wsl.exe -d <distro> --exec cat` on a pipe, so the hold cannot outlive SkynetOS).
- The runner's state (`none`, `asleep`, `idle`, `busy`, `unknown`) is in every beat, on the LINK
  panel, and in the line under the other machine on the globe.
- It never registers, configures or removes a runner, never reads a token, never calls GitHub, never
  runs anything elevated. Reading the state never wakes a stopped distro.

`docs/guides/two-machine-ci.md` is the guide: what is on the laptop today, how to add an org runner
there, and the rule that **no self-hosted runner is ever attached to a public repo, SkynetOS
included**.

## On JARVIS' globe

Main sends `hologram:link` (a `LinkView`: role, this machine, the other one, which way work is
moving) to the JARVIS window when it changes, every 5 s while paired, and once to a page that has
just loaded. A solo machine sends nothing and draws nothing new.

- **On the PC** the laptop is the largest moon, and a ribbon joins it to the globe.
- **On the laptop** the centre body is drawn as the moon, and the PC is a small globe beside it,
  joined by the same ribbon.
- The ribbon says the state: steady when linked, a pulse travelling toward whichever machine is
  being handed work, dashed and dim when the link is broken. The label under the other machine is
  `peerLine`: its name, its load, its runner, or why it is not linked.

The drawing is docs/11-JARVIS-VOICE.md § The other machine.

## The laptop's windows

A satellite still starts as SkynetOS: its own console is the program, and closing it quits. Then:

- **Paired:** the PC's console opens in front, in its own window (`SkynetOS · PC`). Closing it only
  closes it; the tray and the LINK panel bring it back.
- **Not paired yet:** its own LINK panel opens (`#link`), where the code from the PC is typed.

The PC window is the one window in SkynetOS that loads a page from the network, so it is held apart:

| Rule | How |
|---|---|
| It can reach the PC and nothing else | its own session (`persist:skynet-link`) cancels every http(s) and ws(s) request that is not the PC's address (`linkPageMayLoad`). The address is read at each request |
| It has no way to this laptop | no preload, no bridge, no Node, sandboxed. The page talks to the PC over its own socket |
| It cannot leave | `will-navigate` off the PC's address is blocked; a new window is denied, and an `https` link opens in the laptop's browser instead |
| It is given nothing but the clipboard | every other permission is refused |
| It is one device, not two | main puts this laptop's own token into that page's storage once, only when the page's origin is the PC's address. A token is never given a second time: a page that lost it was refused |
| The page's copy goes with the pairing | unpaired here, refused by the PC, or pointed at a new address: the window closes and that session's stored data is cleared (`forgetPcPage`) |

The default session, which the board, the console and JARVIS use, still refuses every http(s)
request, as it always has.

While the PC cannot be reached the window shows a note built on the laptop (`THE PC CANNOT BE
REACHED`), and tries again every 15 s and whenever the link changes.

## Security

docs/07 § The link is normative. In short:

- **Nothing new listens.** The laptop dials out; the PC's door is the docs/08 one, with its pairing,
  lockout, origin check and audit log.
- **Roles are William's.** `link:set`, `link:pair`, `link:unpair` and `link:runTests` are in neither
  `AGENT_METHODS` nor `REMOTE_METHODS`, and main accepts them only from the board window and the
  LINK window. No agent and no paired device can make a machine a satellite, point it somewhere
  else, pair it, or start work on the other machine.
- **Only a satellite gets the link.** A phone's token cannot open a link connection, and a link
  connection cannot make calls.
- **A closed job list**, by key, into the receiver's own board and checkout (§ Jobs).
- **The audit log** gains `link:open`, `link:hello` and `link:report` lines, without contents. Beats
  are not logged.

## Settings

`settings.json`, per machine, never synced:

```json
"link": { "role": "satellite", "primaryUrl": "https://<pc>.<tailnet>.ts.net", "wslRunner": false }
```

`role` is `solo` or `satellite`. `primaryUrl` is only ever `https://*.ts.net` on 443 (or loopback
with a port, for the tests); anything else is refused and a satellite with no address is read as
solo. The PC needs no `link` block.

## Setting it up

1. **PC:** `git pull`, `npm install`, restart SkynetOS. Remote must be on and published
   (LOOK → SYSTEM → REMOTE; it already is).
2. **Laptop:** `git pull`, `npm install`, start SkynetOS from an ordinary terminal (`npm run boot`).
   LOOK → SYSTEM → LINK: tick *This machine is the satellite*, with the PC's address.
3. **PC:** REMOTE → PAIR A DEVICE. **Laptop:** type the code into LINK → PAIR WITH THE PC.
4. The PC's console opens on the laptop, the laptop appears as the moon on the PC's globe, and the
   LINK panel on both shows the other machine.

Update the PC before pairing. A laptop that pairs with a PC still on the old code is paired as a
plain device, shows `old`, and has to be revoked and paired again.

## What is not proven

Said plainly, because the session that built this could launch nothing (it ran elevated, and
SkynetOS is never started elevated):

- **The two real machines have never been linked.** The wire is tested end to end on one machine:
  the real remote server on loopback, the real host and the real client (`test/link-wire.test.ts`).
  Tailscale's proxy in between is the docs/08 path and is known to work for a phone.
- **No window has been seen.** Not the PC window on the laptop, the LINK panel, the token hand-over
  into the PC page, or the away note.
- **The globe has not been drawn on a GPU.** The geometry and the rules are tested; the picture is
  not.
- **A split test run has never been timed.** Whether it beats one machine depends on the two
  machines and on vitest's sharding of this suite.
- **`safeStorage`** has been exercised only through Electron's contract, not on this laptop.

## Later

- **Agent sessions that run on the laptop, shown in the PC's console.** Today an agent runs on the
  machine whose console started it: the PC's agents through the PC window, the laptop's own in the
  laptop's console. Federating them means carrying terminals and typing across machines, and the
  console's reviewed rules (docs/07 § The console) assume a session is local. A slice of its own.
- Stopping a quit while this machine's runner is `busy` (closing SkynetOS ends the hold, and the job
  about 15 s later).
- More than one satellite. The frames allow it; the host keeps one.
- `npm run verify`, not only `npm test`, across both machines.
