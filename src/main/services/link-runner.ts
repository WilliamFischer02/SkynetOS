import { execFile, spawn } from 'node:child_process';
import {
  KEEPALIVE_STABLE_MS,
  NO_RUNNER,
  PROBE_SCRIPT,
  RUNNER_UNREADABLE,
  WSL_ASLEEP_UNSEEN,
  WSL_NOT_INSTALLED,
  WSL_NO_ANSWER,
  WSL_NO_DISTRO,
  WSL_UNREADABLE,
  asleepReading,
  decodeWslOutput,
  keepaliveBackoffMs,
  parseRunnerProbe,
  parseWslList,
  readRunner,
  runnerCandidates,
  runnerCount,
  worthKeepingAwake,
  type RunnerProbe,
  type RunnerReading,
  type WslDistro
} from '@shared/link-runner.js';
import type { RunnerState } from '@shared/link.js';

/**
 * This machine's WSL self-hosted runner: what state it is in, and one idle process that keeps WSL
 * awake so it can take work. The reasoning and every parser are in packages/shared/link-runner.ts;
 * the guide for William is docs/guides/two-machine-ci.md. This file is only the spawning.
 *
 * ── What it does ──────────────────────────────────────────────────────────────────────────────
 *
 *   - `runnerStatus()` reads `wsl -l -v`, and looks inside a distro ONLY when that table says the
 *     distro is already running. Asking a stopped distro anything starts it, so a stopped one is
 *     answered from memory: `asleep` when a runner was seen there earlier in this run of SkynetOS,
 *     `unknown · WSL IS ASLEEP · NOT LOOKED INSIDE` when nothing has been seen yet.
 *   - `startRunnerKeepalive()` (settings.json `link.wslRunner`) finds the distro that has a runner
 *     unit, waking distros to look because holding one awake is what it was switched on to do, and
 *     then holds that distro up with ONE child: `wsl.exe -d <distro> --exec cat`, its stdin a pipe
 *     this process never writes to. systemd then starts the runner service that is already
 *     installed and enabled there, and GitHub sees the runner online within seconds.
 *
 * ── Why `cat` on a pipe and not `sleep infinity` ──────────────────────────────────────────────
 *
 * Both hold the distro (tried on WFLaptopMain, 2026-12-05). The difference is what happens when
 * SkynetOS dies without running its exit handlers. `cat` ends when its stdin does, and the pipe
 * closes with this process however it goes, so the hold cannot outlive SkynetOS and leave the
 * laptop's WSL awake for good. A `sleep` has no such tie.
 *
 * ── What it never does ────────────────────────────────────────────────────────────────────────
 *
 * It never registers, configures, removes or updates a runner, never runs `config.sh` or `svc.sh`,
 * never passes or reads a token (the runner folder is not opened at all), never starts, stops or
 * enables a unit, never calls GitHub, and never runs anything elevated or as root. The only
 * commands are `wsl.exe -l -v`, the fixed read-only `PROBE_SCRIPT`, and `cat`.
 *
 * No Electron imports: plain Node, and the spawning is a seam (`setRunnerSeams`) so the tests
 * start no process.
 */

/** A reading is reused for this long. */
const STATUS_TTL_MS = 20_000;
/** `wsl -l -v` answers in well under 100 ms; this is the ceiling, not the expectation. */
const LIST_TIMEOUT_MS = 3_000;
/** The probe in a running distro: about 100 ms measured. */
const PROBE_TIMEOUT_MS = 3_000;
/** The probe in a distro the keepalive is starting: systemd took about 6 s to come up. */
const WAKE_PROBE_TIMEOUT_MS = 25_000;
/** `runnerStatus` answers by now, with WSL DID NOT ANSWER if it has to. */
const STATUS_DEADLINE_MS = 5_000;
/**
 * A distro this process is NOT holding is looked inside at most this often, `force` or not. Every
 * look is a process in the distro, and WSL counts 15 s of idleness from the last one to leave: a
 * look every few seconds would keep the distro awake by looking, which is the keepalive's decision
 * and not the status read's. Between looks the last one is reused while the table still says
 * Running.
 */
const UNHELD_PROBE_GAP_MS = 60_000;
/** A distro the keepalive started this recently and that does not answer yet is waking, not broken. */
const WAKING_MS = 45_000;

const WSL = 'wsl.exe';

/* ────────────────────────── the seam ────────────────────────── */

export interface RunResult {
  /** stdout, as bytes: wsl.exe's encoding is decided by `decodeWslOutput`. */
  out: Uint8Array;
  /** The exit code, or null when there was none (not found, killed). */
  code: number | null;
  /** The program is not on this machine. */
  missing: boolean;
  timedOut: boolean;
}

export interface HeldProcess {
  /** Called once when the process has gone, however it went. */
  onExit(cb: () => void): void;
  kill(): void;
}

export interface RunnerSeams {
  /** Run to the end. Never rejects. */
  run(file: string, args: readonly string[], timeoutMs: number): Promise<RunResult>;
  /** Start the one long-lived process. */
  hold(file: string, args: readonly string[]): HeldProcess;
  now(): number;
  later(fn: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
}

/** `WSL_UTF8=1`: a current wsl.exe then writes its own messages in UTF-8 too. An old one ignores it. */
function wslEnv(): NodeJS.ProcessEnv {
  return { ...process.env, WSL_UTF8: '1' };
}

const EMPTY = new Uint8Array(0);

const REAL: RunnerSeams = {
  run(file, args, timeoutMs) {
    return new Promise((resolve) => {
      try {
        execFile(
          file,
          [...args],
          { windowsHide: true, timeout: timeoutMs, encoding: 'buffer', maxBuffer: 1024 * 1024, env: wslEnv() },
          (error, stdout) => {
            const e = error as (Error & { code?: number | string | null; killed?: boolean }) | null;
            resolve({
              out: stdout ?? EMPTY,
              code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
              missing: e?.code === 'ENOENT',
              timedOut: e?.killed === true
            });
          }
        );
      } catch {
        resolve({ out: EMPTY, code: null, missing: false, timedOut: false });
      }
    });
  },
  hold(file, args) {
    // stdin is a pipe nobody writes to: `cat` waits on it for as long as this process lives.
    const child = spawn(file, [...args], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env: wslEnv() });
    let gone = false;
    const waiting: Array<() => void> = [];
    const end = (): void => {
      if (gone) return;
      gone = true;
      for (const cb of waiting.splice(0)) cb();
    };
    child.once('exit', end);
    child.once('error', end);
    // The pipe breaks when the child dies first: that is the `exit` above, not a second failure.
    child.stdin?.on('error', () => undefined);
    return {
      onExit(cb) { if (gone) queueMicrotask(cb); else waiting.push(cb); },
      kill() {
        try { child.stdin?.end(); } catch { /* already closed */ }
        try { child.kill(); } catch { /* already gone */ }
      }
    };
  },
  now: () => Date.now(),
  later: (fn, ms) => setTimeout(fn, ms),
  cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
};

let seams: RunnerSeams = REAL;

/* ────────────────────────── what is remembered (in memory only) ────────────────────────── */

/** Per distro, from the last time it was seen running: how many runners, and whether holding it helps. */
const seen = new Map<string, { runners: number; holdable: boolean }>();
/** The last look inside each distro, for `UNHELD_PROBE_GAP_MS`. */
const lastProbe = new Map<string, { at: number; probe: RunnerProbe }>();
/** The distro with the runner, once found. */
let runnerDistro: string | null = null;

let cache: { at: number; value: RunnerReading } | null = null;
let inflight: Promise<RunnerReading> | null = null;

/** The keepalive. `turn` invalidates anything a stopped keepalive still has in flight. */
let wanted = false;
let turn = 0;
let held: { proc: HeldProcess; distro: string; since: number } | null = null;
let failures = 0;
let retry: unknown = null;
let say: (m: string) => void = () => undefined;
let exitHooked = false;

function isHeld(distro: string): boolean {
  return held !== null && held.distro === distro;
}

/* ────────────────────────── reading ────────────────────────── */

type Listing =
  | { ok: true; distros: WslDistro[] }
  | { ok: false; reading: RunnerReading; final: boolean };

/** `wsl -l -v`. Starts nothing. `final`: a fact about the machine (no WSL, no distro), not a failed read. */
async function listDistros(): Promise<Listing> {
  const res = await seams.run(WSL, ['-l', '-v'], LIST_TIMEOUT_MS);
  if (res.missing) return { ok: false, reading: WSL_NOT_INSTALLED, final: true };
  if (res.timedOut) return { ok: false, reading: WSL_NO_ANSWER, final: false };
  const list = parseWslList(decodeWslOutput(res.out));
  if (list.kind === 'not-installed') return { ok: false, reading: WSL_NOT_INSTALLED, final: true };
  if (list.kind === 'no-distro') return { ok: false, reading: WSL_NO_DISTRO, final: true };
  if (list.kind === 'unreadable') return { ok: false, reading: WSL_UNREADABLE, final: false };
  const names = new Set(list.distros.map((d) => d.name));
  for (const name of [...seen.keys()]) if (!names.has(name)) { seen.delete(name); lastProbe.delete(name); }
  if (runnerDistro && !names.has(runnerDistro)) runnerDistro = null;
  return { ok: true, distros: list.distros };
}

/**
 * Look inside one distro. THIS STARTS THE DISTRO IF IT IS STOPPED: the status read calls it only
 * for a distro `wsl -l -v` has just listed as Running; the keepalive calls it for a stopped one on
 * purpose.
 */
async function probe(distro: string, timeoutMs: number, reuse: boolean): Promise<RunnerProbe | RunnerReading> {
  const last = lastProbe.get(distro);
  if (reuse && last && !isHeld(distro) && seams.now() - last.at < UNHELD_PROBE_GAP_MS) return last.probe;
  const res = await seams.run(WSL, ['-d', distro, '--exec', 'sh', '-c', PROBE_SCRIPT], timeoutMs);
  if (res.timedOut) return WSL_NO_ANSWER;
  const parsed = parseRunnerProbe(decodeWslOutput(res.out));
  if (!parsed) return RUNNER_UNREADABLE;
  lastProbe.set(distro, { at: seams.now(), probe: parsed });
  seen.set(distro, { runners: runnerCount(parsed), holdable: worthKeepingAwake(parsed) });
  return parsed;
}

function isProbe(v: RunnerProbe | RunnerReading): v is RunnerProbe {
  return 'units' in v;
}

/** The distro with the runner first, then likeliest first. */
function ordered(distros: WslDistro[]): WslDistro[] {
  const c = runnerCandidates(distros);
  const first = c.find((d) => d.name === runnerDistro);
  return first ? [first, ...c.filter((d) => d !== first)] : c;
}

async function read(): Promise<RunnerReading> {
  const listing = await listDistros();
  if (!listing.ok) return listing.reading;

  let asleep: RunnerReading | null = null;
  let unread: RunnerReading | null = null;
  let unseen = false;

  for (const d of ordered(listing.distros)) {
    const known = seen.get(d.name);
    if (!d.running) {
      // Not woken to be looked at. What is known from the last time it was up is the answer.
      if (known && known.runners > 0) asleep ??= asleepReading(known.runners, wanted && isHeld(d.name));
      else if (!known) unseen = true;
      continue;
    }
    const got = await probe(d.name, PROBE_TIMEOUT_MS, true);
    if (isProbe(got)) {
      if (runnerCount(got) === 0) continue;
      runnerDistro = d.name;
      return readRunner(got);
    }
    // Running, and it did not answer. Just started by the keepalive: it is booting.
    const waking = held !== null && isHeld(d.name) && seams.now() - held.since < WAKING_MS;
    if (waking) asleep ??= asleepReading(known?.runners ?? 1, true);
    else if (!known || known.runners > 0) unread ??= got;
  }

  // A runner that could not be read outranks one remembered asleep elsewhere: say the less sure thing.
  return unread ?? asleep ?? (unseen ? WSL_ASLEEP_UNSEEN : NO_RUNNER);
}

/**
 * The state of this machine's WSL runner. Cached for 20 s (`force` reads again), never throws,
 * answers within 5 s, and never starts a stopped distro.
 */
export async function runnerStatus(force = false): Promise<{ state: RunnerState; detail: string }> {
  try {
    if (!force && cache && seams.now() - cache.at < STATUS_TTL_MS) return cache.value;
    inflight ??= read()
      .catch((): RunnerReading => RUNNER_UNREADABLE)
      .then((value) => { cache = { at: seams.now(), value }; return value; })
      .finally(() => { inflight = null; });
    const job = inflight;
    let timer: unknown = null;
    const deadline = new Promise<RunnerReading>((resolve) => { timer = seams.later(() => resolve(WSL_NO_ANSWER), STATUS_DEADLINE_MS); });
    try {
      return await Promise.race([job, deadline]);
    } finally {
      seams.cancel(timer);
    }
  } catch {
    return RUNNER_UNREADABLE;
  }
}

/* ────────────────────────── the keepalive ────────────────────────── */

type Found = { distro: string } | { nothing: string } | { again: string };

/**
 * The distro to hold: the one with a runner unit that is enabled or up. Remembered once found.
 * Stopped distros ARE started here to be looked at; one with no runner goes back to sleep by
 * itself 15 s later.
 */
async function findHoldable(): Promise<Found> {
  const listing = await listDistros();
  if (!listing.ok) return listing.final ? { nothing: listing.reading.detail } : { again: listing.reading.detail };
  const candidates = ordered(listing.distros);
  if (runnerDistro && seen.get(runnerDistro)?.holdable && candidates.some((d) => d.name === runnerDistro)) {
    return { distro: runnerDistro };
  }
  let failed: string | null = null;
  let disabled = false;
  for (const d of candidates) {
    const got = await probe(d.name, d.running ? PROBE_TIMEOUT_MS : WAKE_PROBE_TIMEOUT_MS, false);
    if (!isProbe(got)) { failed ??= `${d.name}: ${got.detail}`; continue; }
    if (worthKeepingAwake(got)) { runnerDistro = d.name; return { distro: d.name }; }
    if (got.units.length > 0) disabled = true;
  }
  if (failed) return { again: failed };
  return { nothing: disabled ? 'THE RUNNER SERVICE IS NOT ENABLED, SO HOLDING WSL AWAKE WOULD NOT START IT' : NO_RUNNER.detail };
}

function schedule(mine: number, why: string): void {
  failures++;
  const ms = keepaliveBackoffMs(failures);
  say(`runner keepalive: ${why}; trying again in ${Math.round(ms / 1000)} s`);
  retry = seams.later(() => { retry = null; void bring(mine); }, ms);
}

async function bring(mine: number): Promise<void> {
  if (!wanted || mine !== turn || held) return;
  let found: Found;
  try { found = await findHoldable(); } catch (err) { found = { again: (err as Error)?.message ?? String(err) }; }
  if (!wanted || mine !== turn || held) return;
  if ('nothing' in found) { say(`runner keepalive: nothing to keep awake (${found.nothing})`); return; }
  if ('again' in found) { schedule(mine, found.again); return; }

  let proc: HeldProcess;
  try {
    proc = seams.hold(WSL, ['-d', found.distro, '--exec', 'cat']);
  } catch (err) {
    schedule(mine, `could not start the hold on ${found.distro} (${(err as Error)?.message ?? String(err)})`);
    return;
  }
  const hold = { proc, distro: found.distro, since: seams.now() };
  held = hold;
  cache = null;
  say(`runner keepalive: holding ${found.distro} awake`);
  proc.onExit(() => {
    if (held !== hold) return; // stopped on purpose
    held = null;
    cache = null;
    if (!wanted || mine !== turn) return;
    // A hold that lasted was a working one: someone shut WSL down. Start the patience over.
    if (seams.now() - hold.since >= KEEPALIVE_STABLE_MS) failures = 0;
    schedule(mine, `the hold on ${hold.distro} ended`);
  });
}

function release(): void {
  const h = held;
  held = null;
  if (h) { try { h.proc.kill(); } catch { /* already gone */ } }
}

/**
 * Keep the WSL distro that has a runner awake, with one idle child process, until
 * `stopRunnerKeepalive` or this process exits. Calling it again while on does nothing. With no WSL,
 * no distro or no enabled runner unit it does nothing, says so once through `log`, and
 * `runnerStatus` carries the same fact.
 */
export function startRunnerKeepalive(log?: (m: string) => void): void {
  if (log) say = log;
  if (wanted) return;
  wanted = true;
  failures = 0;
  const mine = ++turn;
  if (!exitHooked) {
    exitHooked = true;
    // Belt and braces: the pipe closing ends `cat` anyway.
    process.once('exit', release);
  }
  void bring(mine);
}

/** Let go of the distro. WSL stops it about 15 s later if nothing else is using it. */
export function stopRunnerKeepalive(): void {
  if (!wanted && !held) return;
  wanted = false;
  turn++;
  if (retry !== null) { seams.cancel(retry); retry = null; }
  const distro = held?.distro;
  release();
  failures = 0;
  cache = null;
  if (distro) say(`runner keepalive: let go of ${distro}`);
}

/* ────────────────────────── for the tests ────────────────────────── */

/** Replace the spawning (and the clock). Null puts the real ones back. */
export function setRunnerSeams(next: Partial<RunnerSeams> | null): void {
  seams = next ? { ...REAL, ...next } : REAL;
}

/** Forget everything: the keepalive, the cache, what was seen. */
export function resetRunnerForTests(): void {
  wanted = false;
  turn++;
  if (retry !== null) { seams.cancel(retry); retry = null; }
  release();
  failures = 0;
  cache = null;
  inflight = null;
  seen.clear();
  lastProbe.clear();
  runnerDistro = null;
  say = () => undefined;
}
