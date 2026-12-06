import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  KEEPALIVE_BACKOFF_MAX_MS,
  KEEPALIVE_STABLE_MS,
  PROBE_SCRIPT,
  asleepReading,
  decodeWslOutput,
  keepaliveBackoffMs,
  parseRunnerProbe,
  parseWslList,
  readRunner,
  runnerCandidates,
  runnerCount,
  worthKeepingAwake
} from '../packages/shared/link-runner.js';
import {
  resetRunnerForTests,
  runnerStatus,
  setRunnerSeams,
  startRunnerKeepalive,
  stopRunnerKeepalive,
  type HeldProcess,
  type RunResult
} from '../src/main/services/link-runner.js';

/**
 * The WSL runner: the parsing, and the keepalive's decisions.
 *
 * The fixtures are real: captured on WFLaptopMain on 2026-12-05 from the commands
 * src/main/services/link-runner.ts runs (WSL 2.7.13, Ubuntu-24.04 with systemd, one repo-level
 * runner for FormatPhantom). The busy, two-runner and stopped cases are that output with the lines
 * a second runner, a `Runner.Worker` or a dead unit add. No test here starts a process: the
 * spawning is a seam.
 */

const UNIT = 'actions.runner.Goob-Entertainment-Co-FormatPhantom.WFLaptopMain-formatphantom.service';
const UNIT_2 = 'actions.runner.Goob-Entertainment-Co.WFLaptopMain-org-1.service';
const LISTENER = '/home/wills/actions-runner-formatphantom/bin/Runner.Listener run --startuptype service';
const LISTENER_2 = '/home/wills/actions-runner-org-1/bin/Runner.Listener run --startuptype service';
const WORKER = '/home/wills/actions-runner-formatphantom/bin/Runner.Worker spawnclient 138 141';

const LIST_RUNNING = '  NAME            STATE           VERSION\r\n* Ubuntu-24.04    Running         2\r\n';
const LIST_STOPPED = '  NAME            STATE           VERSION\r\n* Ubuntu-24.04    Stopped         2\r\n';
const NO_SUCH_DISTRO = 'There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n';
const NO_DISTROS = "Windows Subsystem for Linux has no installed distributions.\r\nYou can resolve this by installing a distribution with the instructions below:\r\n\r\nUse 'wsl.exe --list --online' to list available distributions\r\nand 'wsl.exe --install <Distro>' to install.\r\n";
const NOT_INSTALLED = "The Windows Subsystem for Linux is not installed. You can install by running 'wsl.exe --install'.\r\nFor more information please visit https://aka.ms/wslinstall\r\n";

function probeText(units: string[], files: string[], procs: string[]): string {
  return ['#units', ...units, '#files', ...files, '#procs', ...procs, '#end', ''].join('\n');
}

const unitLine = (unit: string, active = 'active', sub = 'running'): string =>
  `${unit} loaded ${active} ${sub} GitHub Actions Runner (${unit.slice('actions.runner.'.length, -'.service'.length)})`;
const fileLine = (unit: string, state = 'enabled'): string => `${unit} ${state} enabled`;

const PROBE_IDLE = probeText([unitLine(UNIT)], [fileLine(UNIT)], [LISTENER]);
const PROBE_BUSY = probeText([unitLine(UNIT)], [fileLine(UNIT)], [LISTENER, WORKER]);
const PROBE_TWO = probeText([unitLine(UNIT), unitLine(UNIT_2)], [fileLine(UNIT), fileLine(UNIT_2)], [LISTENER, LISTENER_2]);
const PROBE_TWO_ONE_BUSY = probeText([unitLine(UNIT), unitLine(UNIT_2)], [fileLine(UNIT), fileLine(UNIT_2)], [LISTENER, LISTENER_2, WORKER]);
const PROBE_NONE = probeText([], [], []);

const utf16 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf16le'));
const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));

/* ────────────────────────── the pure half ────────────────────────── */

describe('decodeWslOutput', () => {
  it('reads wsl.exe\'s own table, which is UTF-16LE with no byte order mark', () => {
    const bytes = utf16(LIST_STOPPED);
    expect(bytes[1]).toBe(0); // ' ' then NUL: the shape that reads as "S t o p p e d" if taken for UTF-8
    expect(decodeWslOutput(bytes)).toBe(LIST_STOPPED);
    expect(parseWslList(decodeWslOutput(bytes))).toEqual({
      kind: 'distros',
      distros: [{ name: 'Ubuntu-24.04', state: 'Stopped', running: false, version: 2, isDefault: true }]
    });
  });

  it('reads UTF-16LE with a byte order mark, and drops the mark', () => {
    const bytes = new Uint8Array([0xff, 0xfe, ...utf16(LIST_RUNNING)]);
    expect(decodeWslOutput(bytes)).toBe(LIST_RUNNING);
  });

  it('reads wsl.exe\'s own error, which arrives on stdout in UTF-16LE where a probe was expected', () => {
    const text = decodeWslOutput(utf16(NO_SUCH_DISTRO));
    expect(text).toContain('WSL_E_DISTRO_NOT_FOUND');
    expect(parseRunnerProbe(text)).toBeNull();
  });

  it('reads what a Linux command printed, and the table under WSL_UTF8=1, as UTF-8', () => {
    expect(decodeWslOutput(utf8(PROBE_IDLE))).toBe(PROBE_IDLE);
    expect(decodeWslOutput(utf8(LIST_RUNNING))).toBe(LIST_RUNNING);
    // Non-ASCII UTF-8 of even length is not mistaken for UTF-16.
    expect(decodeWslOutput(utf8('é·é·'))).toBe('é·é·');
  });

  it('takes nothing, and a string that was already decoded the wrong way', () => {
    expect(decodeWslOutput(new Uint8Array(0))).toBe('');
    expect(decodeWslOutput(Buffer.from(LIST_RUNNING, 'utf16le').toString('latin1'))).toBe(LIST_RUNNING);
  });
});

describe('parseWslList', () => {
  it('reads a running distro', () => {
    expect(parseWslList(LIST_RUNNING)).toEqual({
      kind: 'distros',
      distros: [{ name: 'Ubuntu-24.04', state: 'Running', running: true, version: 2, isDefault: true }]
    });
  });

  it('reads several, and which is the default', () => {
    const list = parseWslList('  NAME                   STATE           VERSION\r\n  Ubuntu                 Running         2\r\n* Ubuntu-24.04           Stopped         2\r\n  docker-desktop         Stopped         2\r\n  Legacy                 Stopped         1\r\n');
    expect(list.kind).toBe('distros');
    if (list.kind !== 'distros') return;
    expect(list.distros.map((d) => [d.name, d.running, d.isDefault, d.version])).toEqual([
      ['Ubuntu', true, false, 2], ['Ubuntu-24.04', false, true, 2], ['docker-desktop', false, false, 2], ['Legacy', false, false, 1]
    ]);
    // Running first, then the default; Docker's own distro is never looked into.
    expect(runnerCandidates(list.distros).map((d) => d.name)).toEqual(['Ubuntu', 'Ubuntu-24.04', 'Legacy']);
  });

  it('tells WSL with nothing in it from no WSL from something it cannot read', () => {
    expect(parseWslList(NO_DISTROS)).toEqual({ kind: 'no-distro' });
    expect(parseWslList(NOT_INSTALLED)).toEqual({ kind: 'not-installed' });
    expect(parseWslList('')).toEqual({ kind: 'unreadable' });
    expect(parseWslList('Access is denied.\r\n')).toEqual({ kind: 'unreadable' });
  });
});

describe('parseRunnerProbe and readRunner', () => {
  it('an idle runner: the service is up and there is a listener and no worker', () => {
    const probe = parseRunnerProbe(PROBE_IDLE);
    expect(probe).toEqual({ units: [{ unit: UNIT, active: 'active', sub: 'running', enabled: true }], listeners: 1, workers: 0 });
    expect(readRunner(probe!)).toEqual({ state: 'idle', detail: '1 RUNNER · IDLE' });
    expect(worthKeepingAwake(probe!)).toBe(true);
  });

  it('a busy runner: a Runner.Worker is running a job', () => {
    const probe = parseRunnerProbe(PROBE_BUSY)!;
    expect(probe.workers).toBe(1);
    expect(readRunner(probe)).toEqual({ state: 'busy', detail: '1 RUNNER · BUSY' });
  });

  it('two runners: idle, one busy, both busy', () => {
    expect(readRunner(parseRunnerProbe(PROBE_TWO)!)).toEqual({ state: 'idle', detail: '2 RUNNERS · IDLE' });
    expect(readRunner(parseRunnerProbe(PROBE_TWO_ONE_BUSY)!)).toEqual({ state: 'busy', detail: '2 RUNNERS · 1 BUSY' });
    const both = parseRunnerProbe(probeText([unitLine(UNIT), unitLine(UNIT_2)], [fileLine(UNIT), fileLine(UNIT_2)], [LISTENER, LISTENER_2, WORKER, WORKER]))!;
    expect(readRunner(both)).toEqual({ state: 'busy', detail: '2 RUNNERS · ALL BUSY' });
  });

  it('a runner whose service is not running is asleep, and says which way', () => {
    const dead = parseRunnerProbe(probeText([unitLine(UNIT, 'inactive', 'dead')], [fileLine(UNIT)], []))!;
    expect(readRunner(dead)).toEqual({ state: 'asleep', detail: '1 RUNNER · SERVICE STOPPED' });
    const failed = parseRunnerProbe(probeText([`● ${unitLine(UNIT, 'failed', 'failed')}`], [fileLine(UNIT)], []))!;
    expect(readRunner(failed)).toEqual({ state: 'asleep', detail: '1 RUNNER · SERVICE FAILED' });
    const oneDown = parseRunnerProbe(probeText([unitLine(UNIT), unitLine(UNIT_2, 'inactive', 'dead')], [fileLine(UNIT), fileLine(UNIT_2)], [LISTENER]))!;
    expect(readRunner(oneDown)).toEqual({ state: 'idle', detail: '2 RUNNERS · IDLE · 1 STOPPED' });
  });

  it('a unit that is installed, disabled and never started is a runner holding WSL awake would not start', () => {
    const probe = parseRunnerProbe(probeText([], [fileLine(UNIT, 'disabled')], []))!;
    expect(probe.units).toEqual([{ unit: UNIT, active: 'inactive', sub: 'dead', enabled: false }]);
    expect(runnerCount(probe)).toBe(1);
    expect(worthKeepingAwake(probe)).toBe(false);
    expect(readRunner(probe).state).toBe('asleep');
  });

  it('runners started by hand, with no unit, are counted and are nothing to keep awake', () => {
    const probe = parseRunnerProbe(probeText([], [], [LISTENER, LISTENER_2, WORKER]))!;
    expect(readRunner(probe)).toEqual({ state: 'busy', detail: '2 RUNNERS · 1 BUSY' });
    expect(worthKeepingAwake(probe)).toBe(false);
  });

  it('no runner, a unit nobody installed, and text that is not the probe at all', () => {
    expect(readRunner(parseRunnerProbe(PROBE_NONE)!)).toEqual({ state: 'none', detail: 'NO RUNNER ON THIS MACHINE' });
    const ghost = parseRunnerProbe(probeText([`${UNIT} not-found inactive dead ${UNIT}`], [], []))!;
    expect(ghost.units).toEqual([]);
    expect(parseRunnerProbe(NO_SUCH_DISTRO)).toBeNull();
    expect(parseRunnerProbe('#units\n')).toBeNull(); // cut short by a timeout
  });

  it('a grep for the runner does not count as one, and other lines are ignored', () => {
    const probe = parseRunnerProbe(probeText(
      ['System has not been booted with systemd as init system (PID 1). Can\'t operate.'],
      ['0 unit files listed.'],
      ['grep -E [R]unner\\.(Listener|Worker)', 'vim Runner.Worker.notes']
    ))!;
    expect(probe).toEqual({ units: [], listeners: 0, workers: 0 });
  });

  it('the probe is one line that changes nothing and has no double quote to lose on a Windows command line', () => {
    expect(PROBE_SCRIPT).not.toMatch(/["\n]/);
    expect(PROBE_SCRIPT).not.toMatch(/\b(sudo|start|stop|restart|enable|disable|config\.sh|svc\.sh|rm|token)\b/);
  });
});

describe('asleepReading and keepaliveBackoffMs', () => {
  it('says how many runners are waiting on WSL', () => {
    expect(asleepReading(1)).toEqual({ state: 'asleep', detail: '1 RUNNER · WSL IS ASLEEP' });
    expect(asleepReading(3)).toEqual({ state: 'asleep', detail: '3 RUNNERS · WSL IS ASLEEP' });
    expect(asleepReading(1, true)).toEqual({ state: 'asleep', detail: '1 RUNNER · WSL IS WAKING' });
  });

  it('doubles from 2 s and stops at five minutes', () => {
    expect([1, 2, 3, 4].map(keepaliveBackoffMs)).toEqual([2000, 4000, 8000, 16000]);
    expect(keepaliveBackoffMs(0)).toBe(2000);
    expect(keepaliveBackoffMs(50)).toBe(KEEPALIVE_BACKOFF_MAX_MS);
    expect(keepaliveBackoffMs(5000)).toBe(KEEPALIVE_BACKOFF_MAX_MS);
  });
});

/* ────────────────────────── the service, with nothing spawned ────────────────────────── */

interface FakeHold extends HeldProcess { args: readonly string[]; killed: number; die(): void }

/** A machine: what `wsl -l -v` prints, and what each distro's probe prints. */
function machine(initial: { list: string | 'missing' | 'hang'; probes?: Record<string, string | 'hang'> }) {
  const world = { list: initial.list, probes: { ...(initial.probes ?? {}) } as Record<string, string | 'hang'> };
  const calls: string[][] = [];
  const holds: FakeHold[] = [];
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean; fired: boolean }> = [];
  const logs: string[] = [];
  let now = 1_000_000;
  const ok = (out: Uint8Array): RunResult => ({ out, code: 0, missing: false, timedOut: false });

  setRunnerSeams({
    run(file, args) {
      calls.push([file, ...args]);
      if (args[0] === '-l') {
        if (world.list === 'missing') return Promise.resolve({ out: new Uint8Array(0), code: null, missing: true, timedOut: false });
        if (world.list === 'hang') return new Promise<RunResult>(() => undefined);
        // As wsl.exe really writes it.
        return Promise.resolve(ok(utf16(world.list)));
      }
      const text = world.probes[args[1] ?? ''];
      if (text === 'hang') return Promise.resolve({ out: new Uint8Array(0), code: null, missing: false, timedOut: true });
      if (text === undefined) return Promise.resolve({ ...ok(utf16(NO_SUCH_DISTRO)), code: 4294967295 });
      return Promise.resolve(ok(utf8(text)));
    },
    hold(_file, args) {
      const listeners: Array<() => void> = [];
      const h: FakeHold = {
        args,
        killed: 0,
        onExit(cb) { listeners.push(cb); },
        kill() { h.killed++; },
        die() { for (const cb of listeners.splice(0)) cb(); }
      };
      holds.push(h);
      return h;
    },
    now: () => now,
    later(fn, ms) { const t = { fn, ms, cancelled: false, fired: false }; timers.push(t); return t; },
    cancel(t) { if (t) (t as { cancelled: boolean }).cancelled = true; }
  });

  return {
    world, calls, holds, logs,
    log: (m: string) => { logs.push(m); },
    advance(ms: number) { now += ms; },
    /** Timers set for the keepalive's retries (the status read's 5 s deadline is not one). */
    retries: () => timers.filter((t) => t.ms !== 5000 && !t.cancelled && !t.fired),
    deadlines: () => timers.filter((t) => t.ms === 5000 && !t.cancelled && !t.fired),
    fire(t: { fn: () => void; fired: boolean }) { t.fired = true; t.fn(); },
    probed: () => calls.filter((c) => c[1] === '-d').map((c) => c[2]),
    listed: () => calls.filter((c) => c[1] === '-l').length
  };
}

/** Let the service's awaits run. Its own timers are the seam's, so nothing real is waited for. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('runnerStatus', () => {
  beforeEach(() => { resetRunnerForTests(); });
  afterEach(() => { resetRunnerForTests(); setRunnerSeams(null); });

  it('does not wake a stopped distro to look: it reads the table and says it has not looked', async () => {
    const m = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    expect(await runnerStatus()).toEqual({ state: 'unknown', detail: 'WSL IS ASLEEP · NOT LOOKED INSIDE' });
    expect(m.calls).toEqual([['wsl.exe', '-l', '-v']]);
  });

  it('reads an idle and then a busy runner in a running distro', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    expect(await runnerStatus()).toEqual({ state: 'idle', detail: '1 RUNNER · IDLE' });
    expect(m.calls[1]).toEqual(['wsl.exe', '-d', 'Ubuntu-24.04', '--exec', 'sh', '-c', PROBE_SCRIPT]);
    m.world.probes['Ubuntu-24.04'] = PROBE_BUSY;
    m.advance(61_000);
    expect(await runnerStatus()).toEqual({ state: 'busy', detail: '1 RUNNER · BUSY' });
  });

  it('remembers the runner once the distro has stopped, and still does not wake it', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_TWO } });
    expect((await runnerStatus()).state).toBe('idle');
    m.world.list = LIST_STOPPED;
    m.advance(21_000);
    expect(await runnerStatus()).toEqual({ state: 'asleep', detail: '2 RUNNERS · WSL IS ASLEEP' });
    expect(m.probed()).toEqual(['Ubuntu-24.04']); // the one look, while it was up
  });

  it('remembers that there was no runner, too', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_NONE } });
    expect(await runnerStatus()).toEqual({ state: 'none', detail: 'NO RUNNER ON THIS MACHINE' });
    m.world.list = LIST_STOPPED;
    m.advance(21_000);
    expect(await runnerStatus()).toEqual({ state: 'none', detail: 'NO RUNNER ON THIS MACHINE' });
  });

  it('is cached for 20 s, and force reads again', async () => {
    const m = machine({ list: LIST_STOPPED });
    await runnerStatus();
    m.advance(19_000);
    await runnerStatus();
    expect(m.listed()).toBe(1);
    await runnerStatus(true);
    expect(m.listed()).toBe(2);
    m.advance(21_000);
    await runnerStatus();
    expect(m.listed()).toBe(3);
  });

  it('does not keep a distro awake by looking: forced reads reuse the last look for a minute', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    for (let i = 0; i < 6; i++) { await runnerStatus(true); m.advance(5_000); }
    expect(m.listed()).toBe(6);
    expect(m.probed()).toEqual(['Ubuntu-24.04']);
    m.advance(60_000);
    await runnerStatus(true);
    expect(m.probed().length).toBe(2);
  });

  it('says so when there is no WSL, and when WSL has no distro', async () => {
    const m = machine({ list: 'missing' });
    expect(await runnerStatus()).toEqual({ state: 'none', detail: 'WSL IS NOT INSTALLED' });
    m.world.list = NOT_INSTALLED;
    expect(await runnerStatus(true)).toEqual({ state: 'none', detail: 'WSL IS NOT INSTALLED' });
    m.world.list = NO_DISTROS;
    expect(await runnerStatus(true)).toEqual({ state: 'none', detail: 'WSL HAS NO DISTRO' });
    m.world.list = 'Access is denied.\r\n';
    expect(await runnerStatus(true)).toEqual({ state: 'unknown', detail: 'WSL COULD NOT BE READ' });
  });

  it('finds the distro that has the runner among several, looking only into the running ones', async () => {
    const m = machine({
      list: '  NAME            STATE           VERSION\r\n* Ubuntu          Running         2\r\n  Ubuntu-24.04    Running         2\r\n  Debian          Stopped         2\r\n',
      probes: { Ubuntu: PROBE_NONE, 'Ubuntu-24.04': PROBE_BUSY, Debian: PROBE_IDLE }
    });
    expect(await runnerStatus()).toEqual({ state: 'busy', detail: '1 RUNNER · BUSY' });
    expect(m.probed()).toEqual(['Ubuntu', 'Ubuntu-24.04']);
  });

  it('answers unknown when a running distro does not answer, and when the read throws', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': 'hang' } });
    expect(await runnerStatus()).toEqual({ state: 'unknown', detail: 'WSL DID NOT ANSWER' });
    setRunnerSeams({ run: () => { throw new Error('spawn EPERM'); }, later: () => null, cancel: () => undefined });
    expect(await runnerStatus(true)).toEqual({ state: 'unknown', detail: 'RUNNER COULD NOT BE READ' });
    expect(m.holds).toEqual([]);
  });

  it('answers by its deadline when wsl.exe hangs', async () => {
    const m = machine({ list: 'hang' });
    const pending = runnerStatus();
    await settle();
    const [deadline] = m.deadlines();
    expect(deadline).toBeDefined();
    m.fire(deadline!);
    expect(await pending).toEqual({ state: 'unknown', detail: 'WSL DID NOT ANSWER' });
  });
});

describe('the keepalive', () => {
  beforeEach(() => { resetRunnerForTests(); });
  afterEach(() => { resetRunnerForTests(); setRunnerSeams(null); });

  it('starts one process, once, in the distro that has the runner', async () => {
    const m = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive(m.log);
    startRunnerKeepalive(m.log);
    await settle();
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds.length).toBe(1);
    expect(m.holds[0]!.args).toEqual(['-d', 'Ubuntu-24.04', '--exec', 'cat']);
    expect(m.logs).toEqual(['runner keepalive: holding Ubuntu-24.04 awake']);
    // Nothing but the table, the read-only probe and the hold was ever run.
    expect(m.calls).toEqual([['wsl.exe', '-l', '-v'], ['wsl.exe', '-d', 'Ubuntu-24.04', '--exec', 'sh', '-c', PROBE_SCRIPT]]);
  });

  it('chooses the distro by its runner unit, not by name or by being the default', async () => {
    const m = machine({
      list: '  NAME            STATE           VERSION\r\n* Ubuntu          Stopped         2\r\n  docker-desktop  Stopped         2\r\n  Builders        Stopped         2\r\n',
      probes: { Ubuntu: PROBE_NONE, Builders: PROBE_TWO, 'docker-desktop': PROBE_IDLE }
    });
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds.map((h) => h.args[1])).toEqual(['Builders']);
    expect(m.probed()).toEqual(['Ubuntu', 'Builders']);
  });

  it('while it holds, the status is read from inside and says waking until the distro answers', async () => {
    const m = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive();
    await settle();
    // The hold is up; the table has not caught up yet.
    expect(await runnerStatus()).toEqual({ state: 'asleep', detail: '1 RUNNER · WSL IS WAKING' });
    m.world.list = LIST_RUNNING;
    m.world.probes['Ubuntu-24.04'] = 'hang';
    expect(await runnerStatus(true)).toEqual({ state: 'asleep', detail: '1 RUNNER · WSL IS WAKING' });
    m.world.probes['Ubuntu-24.04'] = PROBE_BUSY;
    expect(await runnerStatus(true)).toEqual({ state: 'busy', detail: '1 RUNNER · BUSY' });
    // Held: every forced read looks, because looking cannot be what keeps it awake.
    m.world.probes['Ubuntu-24.04'] = PROBE_IDLE;
    expect(await runnerStatus(true)).toEqual({ state: 'idle', detail: '1 RUNNER · IDLE' });
  });

  it('holds again after the hold dies, waiting longer each time', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds.length).toBe(1);

    m.holds[0]!.die();
    await settle();
    expect(m.holds.length).toBe(1); // not at once
    expect(m.retries().map((t) => t.ms)).toEqual([2000]);
    m.fire(m.retries()[0]!);
    await settle();
    expect(m.holds.length).toBe(2);

    m.holds[1]!.die();
    await settle();
    expect(m.retries().map((t) => t.ms)).toEqual([4000]);
    m.fire(m.retries()[0]!);
    await settle();
    expect(m.holds.length).toBe(3);

    m.holds[2]!.die();
    expect(m.retries().map((t) => t.ms)).toEqual([8000]);
    expect(m.logs.at(-1)).toBe('runner keepalive: the hold on Ubuntu-24.04 ended; trying again in 8 s');
    // The distro was found once and remembered: no second look to choose it.
    expect(m.probed()).toEqual(['Ubuntu-24.04']);
  });

  it('starts its patience over after a hold that lasted', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive();
    await settle();
    for (let i = 0; i < 3; i++) {
      m.holds.at(-1)!.die();
      m.fire(m.retries()[0]!);
      await settle();
    }
    expect(m.holds.length).toBe(4);
    m.advance(KEEPALIVE_STABLE_MS);
    m.holds.at(-1)!.die();
    expect(m.retries().map((t) => t.ms)).toEqual([2000]);
  });

  it('stops cleanly: the process is killed, nothing is pending, and its death afterwards restarts nothing', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive(m.log);
    await settle();
    stopRunnerKeepalive();
    expect(m.holds[0]!.killed).toBe(1);
    m.holds[0]!.die();
    await settle();
    expect(m.retries()).toEqual([]);
    expect(m.holds.length).toBe(1);
    expect(m.logs.at(-1)).toBe('runner keepalive: let go of Ubuntu-24.04');
    stopRunnerKeepalive(); // twice is nothing
    expect(m.holds[0]!.killed).toBe(1);

    // And it can be switched on again.
    startRunnerKeepalive();
    await settle();
    expect(m.holds.length).toBe(2);
  });

  it('a stop while waiting to retry cancels the retry, and a stop mid-search starts nothing', async () => {
    const m = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive();
    await settle();
    m.holds[0]!.die();
    expect(m.retries().length).toBe(1);
    stopRunnerKeepalive();
    expect(m.retries()).toEqual([]);

    resetRunnerForTests();
    const n = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': PROBE_IDLE } });
    startRunnerKeepalive();
    stopRunnerKeepalive(); // before the search has answered
    await settle();
    expect(n.holds).toEqual([]);
  });

  it('does nothing when there is no runner, and says so once', async () => {
    const m = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': PROBE_NONE } });
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds).toEqual([]);
    expect(m.retries()).toEqual([]);
    expect(m.logs).toEqual(['runner keepalive: nothing to keep awake (NO RUNNER ON THIS MACHINE)']);
    // Having looked, the status knows: none, not "asleep".
    expect(await runnerStatus()).toEqual({ state: 'none', detail: 'NO RUNNER ON THIS MACHINE' });
  });

  it('does nothing when there is no WSL or no distro, and looks into nothing', async () => {
    const m = machine({ list: 'missing' });
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds).toEqual([]);
    expect(m.calls).toEqual([['wsl.exe', '-l', '-v']]);
    expect(m.logs).toEqual(['runner keepalive: nothing to keep awake (WSL IS NOT INSTALLED)']);

    resetRunnerForTests();
    const n = machine({ list: NO_DISTROS });
    startRunnerKeepalive(n.log);
    await settle();
    expect(n.holds).toEqual([]);
    expect(n.logs).toEqual(['runner keepalive: nothing to keep awake (WSL HAS NO DISTRO)']);
  });

  it('does nothing for a runner unit that is not enabled, or for runners started by hand', async () => {
    const m = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': probeText([], [fileLine(UNIT, 'disabled')], []) } });
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds).toEqual([]);
    expect(m.logs[0]).toContain('NOT ENABLED');

    resetRunnerForTests();
    const n = machine({ list: LIST_RUNNING, probes: { 'Ubuntu-24.04': probeText([], [], [LISTENER]) } });
    startRunnerKeepalive(n.log);
    await settle();
    expect(n.holds).toEqual([]);
  });

  it('tries again, with the same patience, when WSL could not be read', async () => {
    const m = machine({ list: LIST_STOPPED, probes: { 'Ubuntu-24.04': 'hang' } });
    startRunnerKeepalive(m.log);
    await settle();
    expect(m.holds).toEqual([]);
    expect(m.retries().map((t) => t.ms)).toEqual([2000]);
    m.world.probes['Ubuntu-24.04'] = PROBE_IDLE;
    m.fire(m.retries()[0]!);
    await settle();
    expect(m.holds.length).toBe(1);
  });
});
