/**
 * This machine's self-hosted GitHub Actions runner, as this machine can see it. docs/15-LINK.md,
 * docs/guides/two-machine-ci.md.
 *
 * William, 2026-12-05: "this means the WSL workload / ci tests workload can be split as well."
 *
 * CI is already split between two machines by GitHub: a job goes to whichever online, idle runner
 * carries all of its labels. Nothing here hands out jobs. What stands in the way is smaller and
 * duller: a runner installed as a systemd service inside WSL is offline whenever WSL is, and WSL
 * stops a distro about 15 s after the last process started from Windows leaves it, systemd services
 * and all (measured on WFLaptopMain, 2026-12-05: 15.9 s). So the laptop's runner took no work at
 * all. src/main/services/link-runner.ts holds the distro up with one idle process while SkynetOS is
 * open; this file is everything that can be decided without spawning anything:
 *
 *   - `decodeWslOutput`: wsl.exe writes its OWN text (the `-l -v` table, its errors) in UTF-16LE with
 *     no byte order mark, and relays what a Linux command prints as UTF-8. Both arrive on stdout.
 *   - `parseWslList`: the `wsl -l -v` table, which is the one thing that can be read without waking
 *     a stopped distro.
 *   - `PROBE_SCRIPT` and `parseRunnerProbe`: one fixed read-only command run inside a distro that is
 *     ALREADY running, and its output: the runner units, whether each is enabled, and the runner
 *     processes.
 *   - `readRunner`, `asleepReading` and the fixed readings: a `RunnerState` and one upper-case line.
 *   - `keepaliveBackoffMs`: how long to wait before holding the distro again after the hold died.
 *
 * Pure: no Node imports. `TextDecoder` is a global in Node and in the renderer alike.
 */

import type { RunnerState } from './link.js';

/** What `runnerStatus` answers: the state for the beat, and one line for the panel. */
export interface RunnerReading {
  state: RunnerState;
  detail: string;
}

/* ────────────────────────── wsl.exe's two encodings ────────────────────────── */

/**
 * Bytes from wsl.exe's stdout as text. UTF-16LE when it looks like it (a byte order mark, or a NUL
 * in at least a quarter of the odd positions: ASCII text in UTF-16LE is `T\0h\0e\0`), UTF-8
 * otherwise. `WSL_UTF8=1` makes a current wsl.exe write UTF-8 throughout, and the service sets it,
 * but an older wsl.exe ignores it, so the bytes decide.
 */
export function decodeWslOutput(bytes: Uint8Array | string): string {
  if (typeof bytes === 'string') return bytes.replace(/\u0000/g, '').replace(/^﻿/, '');
  if (bytes.length === 0) return '';
  const bom16 = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
  let utf16 = bom16;
  if (!utf16 && bytes.length >= 2 && bytes.length % 2 === 0) {
    const pairs = Math.min(bytes.length >> 1, 256);
    let nul = 0;
    for (let i = 0; i < pairs; i++) if (bytes[i * 2 + 1] === 0) nul++;
    utf16 = nul * 4 >= pairs;
  }
  const text = new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
  return text.replace(/^﻿/, '');
}

/* ────────────────────────── `wsl -l -v` ────────────────────────── */

export interface WslDistro {
  name: string;
  /** The STATE column as printed: `Running`, `Stopped`, `Installing`, ... */
  state: string;
  running: boolean;
  /** WSL 1 or 2. */
  version: number;
  /** The row marked `*`. */
  isDefault: boolean;
}

/**
 * What `wsl -l -v` said.
 *   - `distros`: at least one row.
 *   - `no-distro`: WSL is there and has nothing installed in it.
 *   - `not-installed`: wsl.exe is the stub that offers to install WSL (or is not on the PATH at
 *     all, which the service reports as this without calling the parser).
 *   - `unreadable`: anything else. Never guessed into one of the above.
 */
export type WslList =
  | { kind: 'distros'; distros: WslDistro[] }
  | { kind: 'no-distro' }
  | { kind: 'not-installed' }
  | { kind: 'unreadable' };

const LIST_ROW = /^\s*(\*)?\s*(\S+)\s+([A-Za-z]+)\s+([12])\s*$/;

export function parseWslList(text: string): WslList {
  const distros: WslDistro[] = [];
  for (const line of text.split(/\r?\n/)) {
    // The header's third column is the word VERSION, not a digit, so it never matches.
    const m = LIST_ROW.exec(line);
    if (!m) continue;
    const state = m[3] ?? '';
    distros.push({ name: m[2] ?? '', state, running: state.toLowerCase() === 'running', version: Number(m[4]), isDefault: m[1] === '*' });
  }
  if (distros.length) return { kind: 'distros', distros };
  if (/no installed distributions/i.test(text)) return { kind: 'no-distro' };
  if (/is not installed|wsl(\.exe)? --install\b/i.test(text)) return { kind: 'not-installed' };
  return { kind: 'unreadable' };
}

/**
 * The distros worth looking inside for a runner, likeliest first: running before stopped, the
 * default before the rest. Docker Desktop's and Rancher Desktop's own distros are appliances with
 * no systemd of ours in them, and starting one starts the product: never looked at.
 */
export function runnerCandidates(distros: readonly WslDistro[]): WslDistro[] {
  const rank = (d: WslDistro): number => (d.running ? 0 : 2) + (d.isDefault ? 0 : 1);
  return distros
    .filter((d) => !/^(docker-desktop|rancher-desktop)/i.test(d.name))
    .map((d, i) => ({ d, i }))
    .sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i)
    .map((x) => x.d);
}

/* ────────────────────────── the look inside a running distro ────────────────────────── */

/**
 * The one command run inside a distro, as `wsl.exe -d <distro> --exec sh -c PROBE_SCRIPT`. A
 * constant: nothing is ever spliced into it. It reads and changes nothing, as the distro's
 * ordinary user. One line, single quotes only, because it crosses a Windows command line.
 *
 * `[R]unner` keeps grep from matching its own command line. A runner that is executing a job has a
 * `Runner.Worker` process beside its `Runner.Listener`; an idle one has the listener alone.
 */
export const PROBE_SCRIPT = [
  "echo '#units'",
  "systemctl list-units --type=service --all --no-legend --plain --no-pager 'actions.runner.*' 2>/dev/null",
  "echo '#files'",
  "systemctl list-unit-files --no-legend --plain --no-pager 'actions.runner.*' 2>/dev/null",
  "echo '#procs'",
  "ps -eo args= 2>/dev/null | grep -E '[R]unner\\.(Listener|Worker)'",
  "echo '#end'"
].join('; ');

export interface RunnerUnit {
  /** `actions.runner.<owner>-<repo>.<runner name>.service`, or `<org>.<runner name>` for an org runner. */
  unit: string;
  /** systemd's ACTIVE column: `active`, `inactive`, `failed`, `activating`, ... */
  active: string;
  /** systemd's SUB column: `running`, `dead`, `exited`, ... */
  sub: string;
  /** Starts with the distro. Null when the unit files could not be listed. */
  enabled: boolean | null;
}

export interface RunnerProbe {
  units: RunnerUnit[];
  /** `Runner.Listener` processes: runners that are up, started by a unit or by hand. */
  listeners: number;
  /** `Runner.Worker` processes: jobs running now. */
  workers: number;
}

const UNIT_NAME = /^(actions\.runner\.\S+\.service)\b/;

/** The probe's output, or null when it is not the probe's output at all (cut short, or an error from wsl.exe). */
export function parseRunnerProbe(text: string): RunnerProbe | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (!lines.includes('#units') || !lines.includes('#end')) return null;
  const units = new Map<string, RunnerUnit>();
  let section = '';
  let listeners = 0;
  let workers = 0;
  for (const line of lines) {
    if (line.startsWith('#')) { section = line; continue; }
    if (!line) continue;
    if (section === '#units') {
      // A failed unit is listed with a leading mark even under --plain on some systemd versions.
      const cols = line.replace(/^[●○×*]\s*/, '').split(/\s+/);
      const name = UNIT_NAME.exec(cols[0] ?? '')?.[1];
      if (!name) continue;
      // LOAD `not-found` is a unit something refers to and nobody installed: not a runner.
      if (cols[1] === 'not-found') continue;
      units.set(name, { unit: name, active: cols[2] ?? 'unknown', sub: cols[3] ?? 'unknown', enabled: units.get(name)?.enabled ?? null });
    } else if (section === '#files') {
      const cols = line.split(/\s+/);
      const name = UNIT_NAME.exec(cols[0] ?? '')?.[1];
      if (!name) continue;
      const enabled = cols[1] === 'enabled' || cols[1] === 'enabled-runtime';
      const seen = units.get(name);
      // Installed and never loaded (disabled, and nothing has started it): a runner all the same.
      units.set(name, seen ? { ...seen, enabled } : { unit: name, active: 'inactive', sub: 'dead', enabled });
    } else if (section === '#procs') {
      const exe = line.split(/\s+/)[0] ?? '';
      if (/(^|\/)Runner\.Worker$/.test(exe)) workers++;
      else if (/(^|\/)Runner\.Listener$/.test(exe)) listeners++;
    }
  }
  return { units: [...units.values()], listeners, workers };
}

/** Runners in the distro: the installed units, or the listeners when some were started by hand. */
export function runnerCount(probe: RunnerProbe): number {
  return Math.max(probe.units.length, probe.listeners);
}

/**
 * Whether holding this distro awake would do anything: a runner unit that starts with the distro
 * (enabled) or is up now. A unit that is installed, disabled and stopped stays stopped however
 * long WSL is held, and a runner started by hand is held by whatever started it.
 */
export function worthKeepingAwake(probe: RunnerProbe): boolean {
  return probe.units.some((u) => u.enabled === true || u.active === 'active');
}

function runners(n: number): string {
  return `${n} ${n === 1 ? 'RUNNER' : 'RUNNERS'}`;
}

/** The reading for a distro that is running and answered the probe. */
export function readRunner(probe: RunnerProbe): RunnerReading {
  const total = runnerCount(probe);
  if (total === 0) return NO_RUNNER;
  const activeUnits = probe.units.filter((u) => u.active === 'active').length;
  const up = Math.min(total, Math.max(activeUnits, probe.listeners));
  if (up === 0) {
    const failed = probe.units.some((u) => u.active === 'failed');
    const starting = probe.units.some((u) => u.active === 'activating');
    const what = failed ? 'FAILED' : starting ? 'STARTING' : 'STOPPED';
    return { state: 'asleep', detail: `${runners(total)} · ${total === 1 ? 'SERVICE' : 'SERVICES'} ${what}` };
  }
  const busy = Math.min(probe.workers, up);
  const down = total - up;
  const tail = down > 0 ? ` · ${down} STOPPED` : '';
  if (busy === 0) return { state: 'idle', detail: `${runners(total)} · IDLE${tail}` };
  const work = total === 1 ? 'BUSY' : busy === total ? 'ALL BUSY' : `${busy} BUSY`;
  return { state: 'busy', detail: `${runners(total)} · ${work}${tail}` };
}

/** A runner is known to be in a distro that is not running now. `waking`: the keepalive has just started it. */
export function asleepReading(count: number, waking = false): RunnerReading {
  const n = Math.max(1, count);
  return { state: 'asleep', detail: `${runners(n)} · ${waking ? 'WSL IS WAKING' : 'WSL IS ASLEEP'}` };
}

export const WSL_NOT_INSTALLED: RunnerReading = { state: 'none', detail: 'WSL IS NOT INSTALLED' };
export const WSL_NO_DISTRO: RunnerReading = { state: 'none', detail: 'WSL HAS NO DISTRO' };
export const NO_RUNNER: RunnerReading = { state: 'none', detail: 'NO RUNNER ON THIS MACHINE' };
/**
 * WSL is stopped and SkynetOS has not seen inside it since it started. Looking would wake it, and
 * waking it is the keepalive's business (`link.wslRunner`), never the status read's. So: unknown,
 * and it says why. Not `asleep`, which would claim a runner nobody has seen.
 */
export const WSL_ASLEEP_UNSEEN: RunnerReading = { state: 'unknown', detail: 'WSL IS ASLEEP · NOT LOOKED INSIDE' };
export const WSL_NO_ANSWER: RunnerReading = { state: 'unknown', detail: 'WSL DID NOT ANSWER' };
export const WSL_UNREADABLE: RunnerReading = { state: 'unknown', detail: 'WSL COULD NOT BE READ' };
export const RUNNER_UNREADABLE: RunnerReading = { state: 'unknown', detail: 'RUNNER COULD NOT BE READ' };

/* ────────────────────────── the keepalive's patience ────────────────────────── */

export const KEEPALIVE_BACKOFF_MIN_MS = 2_000;
export const KEEPALIVE_BACKOFF_MAX_MS = 5 * 60_000;
/** A hold that lasted this long was a working one: the next death starts the backoff over. */
export const KEEPALIVE_STABLE_MS = 60_000;

/**
 * How long to wait before holding the distro again after the hold died `failures` times in a row:
 * 2 s, 4 s, 8 s, ... capped at five minutes. A distro someone shut down on purpose (`wsl --shutdown`
 * to free memory) is brought back, but not fought every second.
 */
export function keepaliveBackoffMs(failures: number): number {
  const n = Math.max(1, Math.floor(failures));
  return Math.min(KEEPALIVE_BACKOFF_MAX_MS, KEEPALIVE_BACKOFF_MIN_MS * 2 ** Math.min(n - 1, 20));
}
