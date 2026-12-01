/**
 * The main-side owner of the injector, with a fake helper (docs/13-GESTURE.md § Safety, S1).
 *
 * The rule under test: an injected button stays down in Windows until an up arrives, and a dead
 * helper sends none. So when the helper dies while anything MIGHT be held, a new one is spawned
 * at once and the first thing it is ever sent is `recover`, naming exactly that set.
 *
 * "Might" is the careful word. Three cases look alike from main and must all end in a recover:
 * a `down` that was carried out; a `down` that was written and may or may not have been; and an
 * `up` that was written and never carried out, where every intention says the button is released
 * and Windows says it is down. Only a report that covers the batch and shows that button up ends it.
 *
 * Three more, found by an independent review that tried to break "a button is never left down":
 *   - the set must outlive its owner: it is on disk before the press, and a NEW owner begins with
 *     `recover` (the old one failed, or was killed together with its helper);
 *   - a helper that is alive but hung is replaced: silence for a second is a death;
 *   - a button whose up is only OWED (sent behind an elevated window) is still held, here too.
 *
 * And the other direction: nothing is queued for a helper that is not ready. PowerShell takes about
 * a second to start, and a click carried out a second late is worse than one that did not happen.
 *
 * And from a second review (the tests numbered 6 and 7):
 *   - the hang detector must not kill a healthy helper because MAIN stalled: when its timer runs,
 *     the reports that arrived meanwhile are still unread. The verdict waits until they are read;
 *   - a hung helper is ended as the tree under the launcher this owner spawned, never by the pid
 *     in its hello, which may be another process by then;
 *   - the record on disk fails closed: only "no file" means nothing is owed, and a record the
 *     running owner did not write is recovered and removed by it, not left to block arming.
 * The last block of this file runs a REAL helper (Windows only, in a DRY RUN: nothing is ever
 * injected) through a real stall of this process's own event loop, and really ends one.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HeldState, InjectReport, OsCommand } from '../packages/shared/os-command.js';
import { pretendLine } from '../src/inject/wire.js';
import {
  DISK_RECHECK_MS,
  DISPOSE_WAIT_MS,
  HELLO_WAIT_MS,
  MAX_FAILED_STARTS,
  MAX_RESTARTS,
  RELEASE_ACK_MS,
  REPORT_SILENCE_MS,
  createGestureInjector,
  helperRecipe,
  pendingRecovery,
  spawnHelper,
  type GestureInjector,
  type HelperRecipe,
  type InjectorChild
} from '../src/main/services/gesture-inject.js';

class FakeChild implements InjectorChild {
  written = '';
  ended = false;
  /** Only the launcher (cmd.exe) was ended. */
  killed = false;
  /** The helper itself was ended, as the tree under the launcher. */
  treeKilled = false;
  private lineCb: (line: string) => void = () => {};
  private exitCb: (code: number | null, detail: string) => void = () => {};
  write(text: string): void { this.written += text; }
  end(): void { this.ended = true; }
  kill(): void { this.killed = true; }
  killTree(): void { this.treeKilled = true; }
  onLine(cb: (line: string) => void): void { this.lineCb = cb; }
  onExit(cb: (code: number | null, detail: string) => void): void { this.exitCb = cb; }
  /** The helper prints a line. */
  say(line: string): void { this.lineCb(line); }
  hello(pid = 4242): void { this.say(`H 2 ${pid} 0 2 0 0 40 1`); this.say(DESK_LINE); this.report(0); }
  /** `held` and `owed` are three digits: left, right, ctrl. Console is two: under the cursor, in front. */
  report(seq: number, held = '000', why = 'b', owed = '000'): void { this.say(`R ${seq} ${held} ${owed} 10 20 - 0 00 0 0 0 0 0 0 0 0 ${why}`); }
  die(code: number | null = 1, detail = ''): void { this.exitCb(code, detail); }
  lines(): string[] { return this.written.split('\n').filter(Boolean); }
}

const DESK_LINE = 'D -2640 0 4560 1433 3 -1920 82 1920 1080 0 -2640 153 720 1280 0 0 0 1920 1080 1';

/** What the owner keeps on disk between owners, as a thing tests can share and look into. */
class FakeDisk {
  held: HeldState | null = null;
  writes: { held: HeldState | null; helperHadBeenTold: string }[] = [];
  failWrites = false;
  failReads = false;
  reads = 0;
}

interface Rig {
  owner: GestureInjector;
  children: FakeChild[];
  recipes: HelperRecipe[];
  current(): FakeChild;
  advance(ms: number): void;
  logs: string[];
  disk: FakeDisk;
  /**
   * Main's own event loop has stalled: timers that come due run, and what the helper has written
   * meanwhile is NOT read until the test says so (`say` it, then `io()`). When false, the loop is
   * healthy: whatever has arrived is read as soon as a timer has run, which is nothing unless the
   * test put it there.
   */
  stalled: boolean;
  /** The pending I/O has been read: whoever was waiting on that goes on. */
  io(): void;
}

function rig(options: { failSpawn?: () => boolean; failScript?: boolean; ready?: boolean; disk?: FakeDisk } = {}): Rig {
  const children: FakeChild[] = [];
  const recipes: HelperRecipe[] = [];
  const logs: string[] = [];
  const disk = options.disk ?? new FakeDisk();
  const t = { now: 50_000 };
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  let waitingOnIo: (() => void)[] = [];
  const io = (): void => {
    const all = waitingOnIo;
    waitingOnIo = [];
    for (const fn of all) fn();
  };
  const owner = createGestureInjector({
    scriptDir: 'X:\\userData\\gesture',
    writeScript: (dir) => {
      if (options.failScript) throw new Error('disk full');
      return `${dir}\\inject.ps1`;
    },
    spawnChild: (recipe) => {
      if (options.failSpawn?.()) throw new Error('spawn failed');
      recipes.push(recipe);
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    store: {
      read: () => {
        disk.reads += 1;
        if (disk.failReads) throw new Error('access denied');
        return disk.held;
      },
      write: (held) => {
        if (disk.failWrites) throw new Error('disk full');
        disk.writes.push({ held, helperHadBeenTold: children[children.length - 1]?.written ?? '' });
        disk.held = held;
      }
    },
    afterIo: (fn) => { waitingOnIo.push(fn); },
    now: () => t.now,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ at: t.now + ms, fn, id }); return id; },
    clearTimer: (handle) => { timers = timers.filter((timer) => timer.id !== handle); },
    log: (line) => logs.push(line)
  });
  const self: Rig = {
    owner,
    children,
    recipes,
    current: () => { const last = children[children.length - 1]; if (!last) throw new Error('nothing was spawned'); return last; },
    /** Move the clock, firing each timer at the instant it is due (a timer may set another). */
    advance(ms) {
      const end = t.now + ms;
      for (;;) {
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        t.now = Math.max(t.now, next.at);
        next.fn();
        if (!self.stalled) io();
      }
      t.now = end;
    },
    logs,
    disk,
    stalled: false,
    io
  };
  if (options.ready !== false && children[0]) children[0].hello();
  return self;
}

const DOWN: OsCommand = { op: 'button', button: 'left', down: true };
const UP: OsCommand = { op: 'button', button: 'left', down: false };
const RIGHT_DOWN: OsCommand = { op: 'button', button: 'right', down: true };
const CTRL_DOWN: OsCommand = { op: 'ctrl', down: true };
const MOVE: OsCommand = { op: 'move', x: 10, y: 10 };
const NONE = { left: false, right: false, ctrl: false };
const LEFT = { left: true, right: false, ctrl: false };
const ALL = { left: true, right: true, ctrl: true };

describe('how the helper is started', () => {
  it('through cmd.exe, so that PowerShell is a grandchild and outlives a killed main long enough to let go', () => {
    const recipe = helperRecipe('C:\\Users\\A B\\AppData\\Roaming\\SkynetOS\\gesture\\inject.ps1');
    expect(recipe.command.toLowerCase()).toMatch(/cmd\.exe$/);
    expect(recipe.args).toEqual(['/d', '/s', '/c', '"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\Users\\A B\\AppData\\Roaming\\SkynetOS\\gesture\\inject.ps1""']);
    expect(recipe.options).toEqual({ windowsHide: true, windowsVerbatimArguments: true });
  });

  it('never detached, never with a shell option, never with an argument main did not write', () => {
    const recipe = helperRecipe('C:\\x\\inject.ps1');
    expect(recipe.options).not.toHaveProperty('detached');
    expect(recipe.options).not.toHaveProperty('shell');
    expect(recipe.args.join(' ')).not.toMatch(/-Command|-EncodedCommand|Invoke-Expression/i);
  });

  it('a dry run is one more argument, and the only one', () => {
    const recipe = helperRecipe('C:\\x\\inject.ps1', { dryRunLog: 'C:\\t\\dry.log' });
    expect(recipe.args[3]).toBe('"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\x\\inject.ps1" -Dry "C:\\t\\dry.log""');
  });

  it('the app never asks for a dry run: only an option named for probes can', () => {
    const r = rig({ ready: false });
    expect(r.recipes[0]?.args.join(' ')).not.toContain('-Dry');
  });

  it('refuses a path cmd.exe would reinterpret', () => {
    expect(() => helperRecipe('C:\\x\\%TEMP%\\inject.ps1')).toThrow(/REINTERPRET/);
    expect(() => helperRecipe('C:\\x\\a"&calc&"\\inject.ps1')).toThrow(/REINTERPRET/);
    expect(() => helperRecipe('C:\\x\\inject.ps1', { dryRunLog: 'C:\\%x%\\dry.log' })).toThrow(/REINTERPRET/);
  });

  it('the direct route exists for the probe only, and is not the default', () => {
    expect(helperRecipe('C:\\x\\inject.ps1', { route: 'direct' })).toEqual({
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\x\\inject.ps1'],
      options: { windowsHide: true }
    });
  });

  it('the owner writes the script where it was told and starts exactly one helper from it', () => {
    const r = rig({ ready: false });
    expect(r.children).toHaveLength(1);
    expect(r.recipes[0]?.args[3]).toContain('-File "X:\\userData\\gesture\\inject.ps1"');
    expect(r.owner.status()).toEqual({ phase: 'starting', mightHold: NONE, owed: NONE, recoveryOwed: false, restarts: 0 });
  });
});

describe('the owner passes commands and reports through, and adds nothing', () => {
  it('is ready when the helper says hello, and knows what it said', () => {
    const r = rig({ ready: false });
    r.current().say('H 2 4242 0 2 0 0 40 1');
    expect(r.owner.status()).toMatchObject({ phase: 'ready', info: { wire: 2, pid: 4242, dpiBefore: 0, dpiAfter: 2, elevated: false, dry: false, inputSize: 40, hook: true } });
  });

  it('says so, loudly, when the helper is elevated', () => {
    const r = rig({ ready: false });
    r.current().say('H 2 4242 0 2 1 0 40 1');
    expect(r.logs.join('\n')).toMatch(/ELEVATED/);
  });

  it('writes NOTHING to a helper that has not said hello: a late click is worse than no click', () => {
    const r = rig({ ready: false });
    expect(r.owner.send([MOVE])).toBe(0);
    expect(r.owner.send([DOWN])).toBe(0);
    expect(r.current().written).toBe('');
    expect(r.owner.status().mightHold).toEqual(NONE);
    expect(r.disk.held).toBeNull();
    r.current().hello();
    expect(r.owner.send([MOVE])).toBe(1);
  });

  it('numbers each batch and writes it in the wire\'s words', () => {
    const r = rig();
    expect(r.owner.send([MOVE])).toBe(1);
    expect(r.owner.send([DOWN, MOVE])).toBe(2);
    expect(r.current().written).toBe('1 m 10 10\n1 .\n2 b l 1\n2 m 10 10\n2 .\n');
  });

  it('adds no command and no heartbeat of its own', () => {
    const r = rig();
    for (let i = 0; i < 20; i++) {
      r.advance(500);
      r.current().report(0, '000', 'i');
    }
    expect(r.children).toHaveLength(1);
    expect(r.current().written).toBe('');
  });

  it('hands every report to every listener, as the contract shapes it, with the desktop and the batch number', () => {
    const r = rig();
    const seen: [InjectReport, number][] = [];
    const off = r.owner.onReport((report, seq) => seen.push([report, seq]));
    r.owner.send([DOWN]);
    r.current().say('R 1 100 000 -1920 82 1796002016310 1 00 1 0 0 7 3 2 1 0 b');
    off();
    r.current().report(1);
    expect(seen).toHaveLength(1);
    const [report, seq] = seen[0] ?? [];
    expect(seq).toBe(1);
    expect(report).toEqual({
      held: { left: true, right: false, ctrl: false },
      cursor: { x: -1920, y: 82 },
      physicalAt: 1796002016310,
      blocked: true,
      console: false,
      desktop: {
        x: -2640, y: 0, width: 4560, height: 1433,
        displays: [
          { x: -1920, y: 82, width: 1920, height: 1080, primary: false },
          { x: -2640, y: 153, width: 720, height: 1280, primary: false },
          { x: 0, y: 0, width: 1920, height: 1080, primary: true }
        ]
      },
      sent: 1,
      failed: 0
    });
  });

  it('says when a right click would land in a console: under the cursor OR in front, one bit, and the machine withholds right clicks', () => {
    const r = rig();
    const seen: InjectReport[] = [];
    const which: [boolean, boolean][] = [];
    r.owner.onReport((report, _seq, detail) => {
      seen.push(report);
      which.push([detail.consoleUnder, detail.consoleFront]);
    });
    // A terminal under the cursor, a normal window in front: the case the foreground alone missed.
    r.current().say('R 0 000 000 5 5 - 0 10 0 0 0 0 0 0 0 0 i');
    // A terminal in front, a normal window under the cursor.
    r.current().say('R 0 000 000 5 5 - 0 01 0 0 0 0 0 0 0 0 i');
    r.current().say('R 0 000 000 5 5 - 0 11 0 0 0 0 0 0 0 0 i');
    r.current().say('R 0 000 000 5 5 - 0 00 0 0 0 0 0 0 0 0 i');
    expect(seen.map((report) => report.console)).toEqual([true, true, true, false]);
    // The contract keeps its one bit; which window it was is in the detail, for the probe and the log.
    expect(which).toEqual([[true, false], [false, true], [true, true], [false, false]]);
    for (const report of seen) expect(Object.keys(report).sort()).toEqual(['blocked', 'console', 'cursor', 'desktop', 'failed', 'held', 'physicalAt', 'sent']);
  });

  it('a report from a helper that judged only the window in front (one console digit) is not a report at all', () => {
    const r = rig();
    const seen: InjectReport[] = [];
    r.owner.onReport((report) => seen.push(report));
    r.current().say('R 0 000 000 5 5 - 0 0 0 0 0 0 0 0 0 0 i');
    r.current().say('R 0 000 000 5 5 - 0 1 0 0 0 0 0 0 0 0 i');
    // Not guessed at: "not a console" is never read out of a line that could not say where the cursor was.
    expect(seen).toEqual([]);
    expect(r.logs.filter((line) => line.startsWith('helper: R 0'))).toHaveLength(2);
  });

  it('hands on what the hook has counted, for the checks the contract has no field for', () => {
    const r = rig();
    const details: unknown[] = [];
    r.owner.onReport((_report, _seq, detail) => details.push(detail));
    r.current().say('R 0 000 000 5 5 1796002016310 0 00 0 0 0 7 3 2 1 4 i');
    expect(details[0]).toMatchObject({ movesInjected: 7, movesByHand: 3, clicksByHand: 2, wheelsByHand: 1, owedSent: 4, why: 'idle', physicalAt: 1796002016310 });
  });

  it('follows the desktop when the helper says it changed', () => {
    const r = rig();
    const seen: InjectReport[] = [];
    r.owner.onReport((report) => seen.push(report));
    r.current().say('D 0 0 1920 1080 1 0 0 1920 1080 1');
    r.current().report(0);
    expect(seen[0]?.desktop).toEqual({ x: 0, y: 0, width: 1920, height: 1080, displays: [{ x: 0, y: 0, width: 1920, height: 1080, primary: true }] });
  });

  it('logs what is not a message and carries on; says so when the helper could not parse a line', () => {
    const r = rig();
    const seen: InjectReport[] = [];
    r.owner.onReport((report) => seen.push(report));
    r.current().say('WARNING: something PowerShell felt like saying');
    r.current().say('');
    r.current().say('R 0 000 000 0 0 - 0 00 0 0 2 0 0 0 0 0 i');
    expect(seen).toHaveLength(1);
    expect(r.logs.join('\n')).toMatch(/something PowerShell felt like saying/);
    expect(r.logs.join('\n')).toMatch(/could not parse 2 line/);
  });

  it('survives a listener that throws', () => {
    const r = rig();
    const seen: InjectReport[] = [];
    r.owner.onReport(() => { throw new Error('listener bug'); });
    r.owner.onReport((report) => seen.push(report));
    r.current().report(0);
    expect(seen).toHaveLength(1);
  });

  it('leaves a command outside the vocabulary out of the batch, and says so', () => {
    const r = rig();
    r.owner.send([{ op: 'key', vk: 13 } as never, MOVE]);
    expect(r.current().written).toBe('1 m 10 10\n1 .\n');
    expect(r.logs.join('\n')).toMatch(/dropped 1 command/);
  });
});

describe('S1: what might be held', () => {
  it('a button is "might hold" from the moment its down is written', () => {
    const r = rig();
    r.owner.send([DOWN]);
    expect(r.owner.status().mightHold).toEqual(LEFT);
    r.owner.send([CTRL_DOWN, RIGHT_DOWN]);
    expect(r.owner.status().mightHold).toEqual({ left: true, right: true, ctrl: true });
  });

  it('and stops being so only when a report covering that batch shows it up', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().report(1, '100');
    expect(r.owner.status().mightHold.left).toBe(true);
    r.owner.send([UP]);
    expect(r.owner.status().mightHold.left).toBe(true);
    r.current().report(2, '000');
    expect(r.owner.status().mightHold).toEqual(NONE);
  });

  it('each button is settled by itself', () => {
    const r = rig();
    r.owner.send([DOWN, CTRL_DOWN]);
    r.current().report(1, '001');
    expect(r.owner.status().mightHold).toEqual({ left: false, right: false, ctrl: true });
  });

  it('a stale report from before the down does not make it look safe', () => {
    const r = rig();
    r.owner.send([MOVE]);
    r.owner.send([DOWN]);
    // An idle report that left the helper before it had read batch 2.
    r.current().report(1, '000', 'i');
    expect(r.owner.status().mightHold.left).toBe(true);
  });

  it('the helper\'s own dead-man clearing the button is believed, once it reports it', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().report(1, '100');
    r.current().report(1, '000', 'd');
    expect(r.owner.status().mightHold).toEqual(NONE);
  });

  it('a press Windows refused is not held: the report covering it shows it up', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().report(1, '000');
    expect(r.owner.status().mightHold).toEqual(NONE);
  });

  it('an up that is only OWED (sent behind an elevated window) is not a release: still might-hold, and said to be owed', () => {
    const r = rig();
    const statuses: boolean[] = [];
    r.owner.onStatus((s) => statuses.push(s.owed.left));
    r.owner.send([DOWN]);
    r.owner.send([UP]);
    // The helper sent the up, and does not believe it: held and owed.
    r.current().report(2, '100', 'b', '100');
    expect(r.owner.status()).toMatchObject({ mightHold: LEFT, owed: LEFT, recoveryOwed: false });
    expect(r.disk.held).toEqual(LEFT);
    expect(statuses).toContain(true);
    // The elevated window leaves; the helper delivers it and Windows says up.
    r.current().report(2, '000', 'o', '000');
    expect(r.owner.status()).toMatchObject({ mightHold: NONE, owed: NONE });
    expect(r.disk.held).toBeNull();
  });
});

describe('S1: a dead helper is not allowed to be the last word', () => {
  it('dies while a button is held: a new one is spawned at once and its FIRST word is recover, naming that button', () => {
    const r = rig();
    const first = r.current();
    r.owner.send([DOWN]);
    first.report(1, '100');

    first.die();

    expect(r.children).toHaveLength(2);
    const second = r.current();
    expect(second).not.toBe(first);
    expect(second.written).toBe('2 v 100\n2 .\n');
    expect(r.owner.status()).toMatchObject({ phase: 'starting', mightHold: LEFT, recoveryOwed: true, restarts: 1 });
  });

  it('the spawn and the recover happen inside the exit event, before the new helper has even started', () => {
    const r = rig();
    r.owner.send([DOWN]);
    const before = r.children.length;
    r.current().die();
    // No timer ran and nothing was awaited between the death and this line; the new one has not said hello.
    expect(r.children.length).toBe(before + 1);
    expect(r.current().lines()).toEqual(['2 v 100', '2 .']);
  });

  it('names exactly the set that might be held, no more', () => {
    const r = rig();
    r.owner.send([DOWN, CTRL_DOWN]);
    r.current().die();
    expect(r.current().lines()[0]).toBe('2 v 101');

    const other = rig();
    other.owner.send([RIGHT_DOWN]);
    other.current().die();
    expect(other.current().lines()[0]).toBe('2 v 010');
  });

  it('dies after a down was written but before any report: still recover first', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().die();
    expect(r.current().lines()[0]).toBe('2 v 100');
  });

  it('dies after the up was written but never confirmed: still recover first', () => {
    const r = rig();
    const first = r.current();
    r.owner.send([DOWN]);
    first.report(1, '100');
    r.owner.send([UP]);
    // Every intention says the button is released. Windows has not been told.
    first.die();
    expect(r.current().lines()[0]).toBe('3 v 100');
  });

  it('dies while an up is only owed: recover first', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.owner.send([UP]);
    r.current().report(2, '100', 'b', '100');
    r.current().die();
    expect(r.current().lines()[0]).toBe('3 v 100');
  });

  it('dies with nothing held: started again, and sent nothing', () => {
    const r = rig();
    r.owner.send([MOVE]);
    r.current().die();
    expect(r.children).toHaveLength(2);
    expect(r.current().written).toBe('');
    expect(r.owner.status()).toMatchObject({ mightHold: NONE, recoveryOwed: false, restarts: 1 });
  });

  it('dies after a click was confirmed released: no recover for the new one', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.owner.send([UP]);
    r.current().report(2, '000');
    r.current().die();
    expect(r.current().written).toBe('');
  });

  it('nothing but the recover reaches the replacement until it is ready', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().die();
    expect(r.owner.send([MOVE])).toBe(0);
    expect(r.owner.send([DOWN])).toBe(0);
    expect(r.current().lines()).toEqual(['2 v 100', '2 .']);
    r.current().hello();
    expect(r.owner.send([MOVE])).toBe(3);
  });

  it('only the replacement confirming the recover ends "might hold", and "recovery owed" with it', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().die();
    const second = r.current();
    // Its first report, made before it has read anything: it holds nothing, and knows nothing.
    second.hello();
    expect(r.owner.status()).toMatchObject({ mightHold: LEFT, recoveryOwed: true });
    second.report(2, '000');
    expect(r.owner.status()).toMatchObject({ mightHold: NONE, recoveryOwed: false });
  });

  it('a replacement that could not ask Windows (an elevated window in front) reports the button held and owed: recovery is still owed', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().die();
    const second = r.current();
    second.hello();
    second.report(2, '100', 'b', '100');
    expect(r.owner.status()).toMatchObject({ mightHold: LEFT, owed: LEFT, recoveryOwed: true });
    expect(r.disk.held).toEqual(LEFT);
    second.report(2, '000', 'o', '000');
    expect(r.owner.status()).toMatchObject({ mightHold: NONE, recoveryOwed: false });
  });

  it('the replacement dies too, before confirming: the third is told the same', () => {
    const r = rig();
    r.owner.send([DOWN, CTRL_DOWN]);
    r.current().die();
    r.current().die();
    expect(r.children).toHaveLength(3);
    expect(r.current().lines()[0]).toBe('3 v 101');
  });

  it('hears nothing more from a helper that has died', () => {
    const r = rig();
    const first = r.current();
    const seen: InjectReport[] = [];
    r.owner.onReport((report) => seen.push(report));
    first.die();
    first.report(99, '000');
    expect(seen).toEqual([]);
  });
});

describe('S1: what might be held outlives the owner that knew it', () => {
  it('is on disk BEFORE the press is written to the helper, never after', () => {
    const r = rig();
    r.owner.send([MOVE]);
    expect(r.disk.writes).toEqual([]);
    r.owner.send([DOWN]);
    expect(r.disk.held).toEqual(LEFT);
    // At the moment it was recorded, the helper had been told to move and nothing else.
    expect(r.disk.writes).toEqual([{ held: LEFT, helperHadBeenTold: '1 m 10 10\n1 .\n' }]);
    expect(r.current().written).toBe('1 m 10 10\n1 .\n2 b l 1\n2 .\n');
  });

  it('is removed only by a report that proves the release', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.owner.send([UP]);
    expect(r.disk.held).toEqual(LEFT);
    r.current().report(1, '100');
    expect(r.disk.held).toEqual(LEFT);
    r.current().report(2, '000');
    expect(r.disk.held).toBeNull();
  });

  it('is written when the set changes, not on every batch', () => {
    const r = rig();
    r.owner.send([DOWN]);
    for (let i = 0; i < 50; i++) r.owner.send([MOVE, { op: 'heartbeat' }]);
    r.owner.send([CTRL_DOWN]);
    expect(r.disk.writes.map((w) => w.held)).toEqual([LEFT, { left: true, right: false, ctrl: true }]);
  });

  it('the owner fails with a button held; a NEW owner begins with recover, not a plain start', () => {
    const disk = new FakeDisk();
    const first = rig({ disk });
    first.owner.send([DOWN]);
    first.current().die();
    for (let i = 0; i < MAX_FAILED_STARTS; i++) first.current().die();
    expect(first.owner.status()).toMatchObject({ phase: 'failed', mightHold: LEFT, recoveryOwed: true });
    expect(disk.held).toEqual(LEFT);

    // Gestures are switched off and on again: a new owner, which knows nothing but the file.
    const second = rig({ disk, ready: false });
    expect(second.current().lines()).toEqual(['1 v 100', '1 .']);
    expect(second.owner.status()).toMatchObject({ phase: 'starting', mightHold: LEFT, recoveryOwed: true });
    expect(second.logs.join('\n')).toMatch(/earlier injector may have left a button down \(left\)/);
  });

  it('main and the helper are killed together: the next owner still begins with recover', () => {
    const disk = new FakeDisk();
    const first = rig({ disk });
    first.owner.send([RIGHT_DOWN, CTRL_DOWN]);
    // No exit event, no dispose, nothing: the process that held `first` is simply gone.

    const second = rig({ disk, ready: false });
    expect(second.current().lines()[0]).toBe('1 v 011');
  });

  it('the new owner is not armed until the recover is proved: "recovery owed" is what the service reads', () => {
    const disk = new FakeDisk();
    disk.held = LEFT;
    const r = rig({ disk, ready: false });
    expect(r.owner.status().recoveryOwed).toBe(true);
    r.current().hello();
    // Ready, and able to take commands, and STILL owing a recovery: the first report knew nothing.
    expect(r.owner.status()).toMatchObject({ phase: 'ready', recoveryOwed: true });
    r.current().report(1, '100', 'b', '100');
    expect(r.owner.status().recoveryOwed).toBe(true);
    expect(disk.held).toEqual(LEFT);
    r.current().report(1, '000', 'o');
    expect(r.owner.status()).toMatchObject({ mightHold: NONE, recoveryOwed: false });
    expect(disk.held).toBeNull();
  });

  it('a new owner that cannot even start a helper leaves the file, and says recovery is owed', () => {
    const disk = new FakeDisk();
    disk.held = LEFT;
    const spawn = rig({ disk, failSpawn: () => true });
    expect(spawn.owner.status()).toMatchObject({ phase: 'failed', mightHold: LEFT, recoveryOwed: true, error: expect.stringMatching(/spawn failed.*CLICK THE REAL MOUSE/) });
    expect(disk.held).toEqual(LEFT);

    const script = rig({ disk, failScript: true });
    expect(script.owner.status()).toMatchObject({ phase: 'failed', recoveryOwed: true, error: expect.stringContaining('disk full') });
    expect(disk.held).toEqual(LEFT);
  });

  it('nothing on disk: a plain start, and nothing owed', () => {
    const r = rig({ ready: false });
    expect(r.current().written).toBe('');
    expect(r.owner.status().recoveryOwed).toBe(false);
  });

  it('a disk that will not take the write is said, and the press still goes out', () => {
    const r = rig();
    r.disk.failWrites = true;
    expect(r.owner.send([DOWN])).toBe(1);
    expect(r.current().written).toBe('1 b l 1\n1 .\n');
    expect(r.logs.join('\n')).toMatch(/could not record what might be held: disk full/);
  });

  it('the real file: written beside the script, read back by `pendingRecovery`, and gone once released', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-owner-'));
    try {
      const children: FakeChild[] = [];
      const make = (): GestureInjector =>
        createGestureInjector({ scriptDir: dir, writeScript: (d) => `${d}\\inject.ps1`, spawnChild: () => { const c = new FakeChild(); children.push(c); return c; }, setTimer: () => 0, clearTimer: () => {}, log: () => {} });
      expect(pendingRecovery(dir)).toBeNull();
      const first = make();
      children[0]?.hello();
      first.send([DOWN, CTRL_DOWN]);
      expect(pendingRecovery(dir)).toEqual({ left: true, right: false, ctrl: true });

      // A second owner over the same directory, as after a crash.
      make();
      expect(children[1]?.lines()[0]).toBe('1 v 101');
      children[1]?.hello();
      children[1]?.report(1, '000');
      expect(pendingRecovery(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('7. the real file, damaged: ONLY "there is no file" means nothing is owed. Cut short, unreadable, or not what the owner writes, it means every button might be down', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-owner-'));
    const file = join(dir, 'might-hold.json');
    try {
      expect(pendingRecovery(dir)).toBeNull();
      // A directory that is not there at all is "no file" too.
      expect(pendingRecovery(join(dir, 'nowhere'))).toBeNull();
      // A write cut short by a crash leaves the file there, empty or half a record. And a record
      // that says nothing is held is not one this owner ever writes: it removes the file instead.
      const damaged = ['', '{"left":tr', '{"left":true,"right":false', 'not json at all', 'null', '[]', '7', '{}', '{"left":true}', '{"left":"yes","right":false,"ctrl":false}', '{"left":false,"right":false,"ctrl":false}'];
      for (const text of damaged) {
        writeFileSync(file, text, 'utf8');
        expect(pendingRecovery(dir), JSON.stringify(text)).toEqual(ALL);
      }
      // What the owner really writes still reads back as exactly what it said, and no more.
      writeFileSync(file, JSON.stringify({ left: false, right: true, ctrl: false, at: '2026-11-30T00:00:00.000Z' }), 'utf8');
      expect(pendingRecovery(dir)).toEqual({ left: false, right: true, ctrl: false });
      // Unreadable for a reason that is NOT "it is not there": something else stands where the file should be.
      rmSync(file);
      mkdirSync(file);
      expect(pendingRecovery(dir)).toEqual(ALL);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('7. an owner over a file cut short begins with recover for EVERY button, does not arm, and removes the file once a report proves them up', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-owner-'));
    try {
      writeFileSync(join(dir, 'might-hold.json'), '{"left":tr', 'utf8');
      const children: FakeChild[] = [];
      const owner = createGestureInjector({ scriptDir: dir, writeScript: (d) => `${d}\\inject.ps1`, spawnChild: () => { const c = new FakeChild(); children.push(c); return c; }, setTimer: () => 0, clearTimer: () => {}, log: () => {} });
      expect(children[0]?.lines()).toEqual(['1 v 111', '1 .']);
      expect(owner.status()).toMatchObject({ mightHold: ALL, recoveryOwed: true });
      children[0]?.hello();
      // Its first report knew nothing of the recover: the file stays, and so does "do not arm".
      expect(pendingRecovery(dir)).toEqual(ALL);
      expect(owner.status().recoveryOwed).toBe(true);
      children[0]?.report(1, '000');
      expect(pendingRecovery(dir)).toBeNull();
      expect(owner.status()).toMatchObject({ mightHold: NONE, recoveryOwed: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('7. a store that cannot be read at all has not said "nothing": recover for everything', () => {
    const disk = new FakeDisk();
    disk.failReads = true;
    const r = rig({ disk, ready: false });
    expect(r.current().lines()).toEqual(['1 v 111', '1 .']);
    expect(r.owner.status()).toMatchObject({ mightHold: ALL, recoveryOwed: true });
    expect(r.logs.join('\n')).toMatch(/could not read what an earlier injector might have held \(access denied\)/);
  });

  it('7. a record the RUNNING owner did not write is taken over by it: recovered first, and removed only when a report proves the release', () => {
    const r = rig();
    const helper = r.current();
    // The owner is up, holds nothing, and wrote nothing. A record appears that it never wrote.
    r.disk.held = { left: true, right: false, ctrl: true };
    // (Reports keep coming, so the helper is not taken for hung while the clock moves.)
    r.advance(DISK_RECHECK_MS / 2);
    helper.report(0, '000', 'i');
    expect(helper.written).toBe('');
    r.advance(DISK_RECHECK_MS / 2);
    helper.report(0, '000', 'i');
    // It is NOT simply deleted on this helper's word: a helper that holds nothing has proved
    // nothing about a button it never pressed. It is told to ask Windows.
    expect(helper.lines()).toEqual(['1 v 101', '1 .']);
    expect(r.disk.held).toEqual({ left: true, right: false, ctrl: true });
    expect(r.owner.status()).toMatchObject({ mightHold: { left: true, right: false, ctrl: true }, recoveryOwed: true });
    // A report from before that batch proves nothing either.
    helper.report(0, '000', 'i');
    expect(r.disk.held).not.toBeNull();
    // The helper could not ask Windows yet (an untrusted window in front): held and owed, and the record stays.
    helper.report(1, '101', 'b', '101');
    expect(r.disk.held).not.toBeNull();
    expect(r.owner.status().recoveryOwed).toBe(true);
    // Windows says both are up. Now, and only now, the record goes: nothing is left to stop arming.
    helper.report(1, '000', 'o');
    expect(r.disk.held).toBeNull();
    expect(r.owner.status()).toMatchObject({ mightHold: NONE, recoveryOwed: false });
    expect(r.logs.join('\n')).toMatch(/a record this injector did not write says a button may be down \(left, ctrl\)/);
  });

  it('7. beside what the owner itself holds: only the stray button is recovered, and the owner\'s own stays on record', () => {
    const r = rig();
    const helper = r.current();
    r.owner.send([DOWN]);
    helper.report(1, '100');
    expect(r.disk.held).toEqual(LEFT);
    // Something else adds the right button to the record.
    r.disk.held = { left: true, right: true, ctrl: false };
    r.advance(DISK_RECHECK_MS / 2);
    helper.report(1, '100', 'i');
    r.advance(DISK_RECHECK_MS / 2);
    helper.report(1, '100', 'i');
    expect(helper.lines().slice(-2)).toEqual(['2 v 010', '2 .']);
    helper.report(2, '100');
    // Right is proved up and leaves the record; left, which this owner pressed, is still held and still there.
    expect(r.disk.held).toEqual(LEFT);
    expect(r.owner.status()).toMatchObject({ mightHold: LEFT, recoveryOwed: false });
  });

  it('7. its OWN record whose removal failed is removed at the next look, and Windows is not asked a second time', () => {
    const r = rig();
    const helper = r.current();
    r.owner.send([DOWN]);
    r.owner.send([UP]);
    r.disk.failWrites = true;
    helper.report(2, '000');
    // Proved released; the removal failed, and the record is still there for whoever reads it before arming.
    expect(r.owner.status().mightHold).toEqual(NONE);
    expect(r.disk.held).toEqual(LEFT);
    expect(r.logs.join('\n')).toMatch(/could not clear what might be held: disk full/);
    r.disk.failWrites = false;
    r.advance(DISK_RECHECK_MS / 2);
    helper.report(2, '000', 'i');
    r.advance(DISK_RECHECK_MS / 2);
    helper.report(2, '000', 'i');
    expect(r.disk.held).toBeNull();
    // It was this owner's own, and already proved up: no recover, and nothing more written to the helper.
    expect(helper.lines()).toEqual(['1 b l 1', '1 .', '2 b l 0', '2 .']);
    expect(r.owner.status().recoveryOwed).toBe(false);
  });

  it('7. the disk is asked at most once a second, not with every report; and never by a helper that could not act on the answer', () => {
    const r = rig();
    const before = r.disk.reads;
    for (let i = 0; i < 40; i++) r.current().report(0, '000', 'i');
    expect(r.disk.reads).toBe(before);
    r.advance(DISK_RECHECK_MS / 2);
    r.current().report(0, '000', 'i');
    r.advance(DISK_RECHECK_MS / 2);
    for (let i = 0; i < 40; i++) r.current().report(0, '000', 'i');
    expect(r.disk.reads).toBe(before + 1);
    // A helper that is leaving (disposed) is not asked to recover anything: the record stays for the next owner.
    const leaving = rig();
    const helper = leaving.current();
    const done = leaving.owner.dispose();
    leaving.disk.held = LEFT;
    leaving.advance(DISK_RECHECK_MS);
    helper.report(0, '000', 'e');
    expect(helper.written).toBe('');
    expect(leaving.disk.held).toEqual(LEFT);
    helper.die(0);
    return done;
  });
});

describe('S1: a helper that is alive but hung is replaced', () => {
  it('no report for a second from a ready helper: the helper itself is killed, as the tree under its launcher, and another is started', () => {
    const r = rig();
    const hung = r.current();
    r.advance(REPORT_SILENCE_MS - 1);
    expect(r.children).toHaveLength(1);
    r.advance(1);
    // Ending cmd.exe alone would leave it: the helper itself has stopped listening.
    expect(hung.treeKilled).toBe(true);
    expect(r.children).toHaveLength(2);
    expect(r.owner.status()).toMatchObject({ phase: 'starting', restarts: 1 });
    expect(r.logs.join('\n')).toMatch(/taken for hung/);
  });

  it('6. it is NEVER killed by the pid in its hello: Windows may have given that number to something else', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const r = rig({ ready: false });
      // The hello names this very test process. If the owner killed by that number, it would be killing us.
      r.current().hello(process.pid);
      const hung = r.current();
      r.advance(REPORT_SILENCE_MS);
      expect(hung.treeKilled).toBe(true);
      expect(r.children).toHaveLength(2);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
    // Nor is there any way left to ask for it: the owner reads no pid out of the hello to act on.
    const source = readFileSync(join(__dirname, '..', 'src', 'main', 'services', 'gesture-inject.ts'), 'utf8');
    expect(source).not.toMatch(/process\.kill\(|info\.pid|childPid|killPid\(/);
    // And the real child finds its tree from the launcher this owner spawned, taking for a child
    // only what also STARTED after it (a parent id alone may name an earlier holder of the number).
    expect(source).toContain('const launcher = proc.pid;');
    expect(source).toContain("Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${rootPid}'");
    expect(source).toContain('Where-Object { $_.CreationDate -ge $root.CreationDate }');
    // And the launcher's own number is not taken on trust either while it is looked up: the
    // process found under it must have been born when this owner spawned it, or nothing is touched.
    expect(source).toContain('if ($born -ge ${Math.floor(bornFrom)} -and $born -le ${Math.ceil(bornTo)}) { ');
    expect(source).toMatch(/const bornFrom = Date\.now\(\) - LAUNCHER_BORN_SLACK_MS;\s*const proc = spawn\([^\n]*\n\s*const bornTo = Date\.now\(\) \+ LAUNCHER_BORN_SLACK_MS;/);
  });

  it('6. main stalls, not the helper: the timer runs BEFORE the reports waiting in the pipe are read, and a healthy helper is not killed for it', () => {
    const r = rig();
    const healthy = r.current();
    // Main's loop stops for 1.3 s. The helper went on reporting; nothing of it has been read.
    r.stalled = true;
    r.advance(1300);
    // The timer has run, and has NOT passed a verdict: it is waiting for what has arrived to be read.
    expect(healthy.treeKilled).toBe(false);
    expect(healthy.killed).toBe(false);
    expect(r.children).toHaveLength(1);
    // The loop turns again: the reports that were waiting are read, and only then is the question asked.
    for (let i = 0; i < 20; i++) healthy.report(0, '000', 'i');
    r.io();
    expect(healthy.treeKilled).toBe(false);
    expect(healthy.killed).toBe(false);
    expect(r.children).toHaveLength(1);
    expect(r.owner.status()).toMatchObject({ phase: 'ready', restarts: 0 });
    expect(r.logs.join('\n')).not.toMatch(/taken for hung/);
    // And the second counts again from the report that was read: it is not left unwatched.
    r.stalled = false;
    r.advance(REPORT_SILENCE_MS - 1);
    expect(r.children).toHaveLength(1);
    r.advance(1);
    expect(healthy.treeKilled).toBe(true);
    expect(r.children).toHaveLength(2);
  });

  it('6. main stalls AND the helper is hung: nothing was waiting in the pipe, so it is still silent, and it is killed', () => {
    const r = rig();
    const hung = r.current();
    r.owner.send([DOWN]);
    hung.report(1, '100');
    r.stalled = true;
    r.advance(1300);
    expect(hung.treeKilled).toBe(false);
    r.io();
    expect(hung.treeKilled).toBe(true);
    expect(r.children).toHaveLength(2);
    expect(r.current().lines()).toEqual(['2 v 100', '2 .']);
  });

  it('6. what arrives while the verdict waits is acted on: an exit replaces the helper once, a dispose is obeyed, a hello counts', async () => {
    // Its exit was waiting in the queue: it is replaced for having died, and not killed a second time.
    const died = rig();
    const first = died.current();
    died.stalled = true;
    died.advance(REPORT_SILENCE_MS);
    first.die(1);
    expect(died.children).toHaveLength(2);
    died.io();
    expect(first.treeKilled).toBe(false);
    expect(died.children).toHaveLength(2);
    expect(died.current().treeKilled).toBe(false);
    expect(died.owner.status().restarts).toBe(1);

    // Disposed while the verdict waits: the helper is being let go, and is not then killed for silence.
    const gone = rig();
    const leaving = gone.current();
    gone.stalled = true;
    gone.advance(REPORT_SILENCE_MS);
    const done = gone.owner.dispose();
    gone.io();
    expect(leaving.treeKilled).toBe(false);
    expect(gone.children).toHaveLength(1);
    leaving.die(0);
    await done;

    // A helper slow to start whose hello was waiting in the pipe when the twenty seconds ran out.
    const slow = rig({ ready: false });
    slow.stalled = true;
    slow.advance(HELLO_WAIT_MS);
    slow.current().hello();
    slow.io();
    expect(slow.current().treeKilled).toBe(false);
    expect(slow.children).toHaveLength(1);
    expect(slow.owner.status().phase).toBe('ready');
  });

  it('hung while holding: the replacement\'s first word is recover', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().report(1, '100');
    r.advance(REPORT_SILENCE_MS);
    expect(r.children).toHaveLength(2);
    expect(r.current().lines()).toEqual(['2 v 100', '2 .']);
    expect(r.owner.status().recoveryOwed).toBe(true);
  });

  it('every report pushes the second back: a helper that keeps reporting is left alone', () => {
    const r = rig();
    for (let i = 0; i < 40; i++) {
      r.advance(REPORT_SILENCE_MS - 100);
      r.current().report(0, '000', 'i');
    }
    expect(r.children).toHaveLength(1);
    expect(r.current().treeKilled).toBe(false);
    expect(r.current().killed).toBe(false);
  });

  it('whatever a hung helper says or does after it was given up on is ignored', () => {
    const r = rig();
    const hung = r.current();
    const seen: InjectReport[] = [];
    r.owner.onReport((report) => seen.push(report));
    r.advance(REPORT_SILENCE_MS);
    hung.report(5, '000');
    hung.die(1);
    expect(seen).toEqual([]);
    expect(r.children).toHaveLength(2);
  });

  it('a helper that never says hello is not waited on for ever', () => {
    const r = rig({ ready: false });
    const silent = r.current();
    r.advance(HELLO_WAIT_MS - 1);
    expect(r.children).toHaveLength(1);
    r.advance(1);
    // It never said who it was, and does not need to have: it is found from the launcher down.
    expect(silent.treeKilled).toBe(true);
    expect(r.children).toHaveLength(2);
  });

  it('three that never say hello, and it is left dead', () => {
    const r = rig({ ready: false });
    r.advance(HELLO_WAIT_MS * MAX_FAILED_STARTS);
    expect(r.children).toHaveLength(MAX_FAILED_STARTS);
    expect(r.owner.status()).toMatchObject({ phase: 'failed', error: expect.stringMatching(/WOULD NOT START.*no hello/) });
  });

  it('a helper that hangs again and again is left dead, with what might be held still on disk', () => {
    const r = rig();
    r.owner.send([DOWN]);
    for (let i = 0; i <= MAX_RESTARTS; i++) {
      r.advance(REPORT_SILENCE_MS);
      if (r.owner.status().phase !== 'failed') r.current().hello(5000 + i);
    }
    expect(r.owner.status()).toMatchObject({ phase: 'failed', mightHold: LEFT, recoveryOwed: true });
    expect(r.disk.held).toEqual(LEFT);
  });
});

describe('a helper that cannot work is left dead, and says why', () => {
  it('stops after three starts in a row that never said hello, with what PowerShell said', () => {
    const r = rig({ ready: false });
    for (let i = 0; i < MAX_FAILED_STARTS - 1; i++) r.current().die(1, 'Add-Type : (12) : ; expected');
    expect(r.children).toHaveLength(MAX_FAILED_STARTS);
    r.current().die(1, 'Add-Type : (12) : ; expected');
    expect(r.children).toHaveLength(MAX_FAILED_STARTS);
    expect(r.owner.status()).toMatchObject({ phase: 'failed', error: expect.stringMatching(/WOULD NOT START.*expected/) });
    expect(r.owner.send([MOVE])).toBe(0);
  });

  it('and says a button may be down when one might be', () => {
    const r = rig();
    r.owner.send([DOWN]);
    r.current().die();
    for (let i = 0; i < MAX_FAILED_STARTS; i++) r.current().die();
    const status = r.owner.status();
    expect(status.phase).toBe('failed');
    expect(status.mightHold.left).toBe(true);
    expect(status.error).toMatch(/CLICK THE REAL MOUSE/);
  });

  it('a helper that starts and then dies, again and again inside a minute, is also left dead', () => {
    const r = rig();
    for (let i = 0; i < MAX_RESTARTS; i++) {
      r.current().die();
      r.current().hello();
    }
    expect(r.children).toHaveLength(1 + MAX_RESTARTS);
    r.current().die();
    expect(r.children).toHaveLength(1 + MAX_RESTARTS);
    expect(r.owner.status()).toMatchObject({ phase: 'failed', error: expect.stringMatching(/EXITED 6 TIMES/) });
  });

  it('deaths spread out over time are not a crash loop', () => {
    const r = rig();
    for (let i = 0; i < MAX_RESTARTS * 3; i++) {
      r.current().die();
      // The replacement takes a while to come up; it is not hung, it has not said hello yet.
      r.advance(15_000);
      r.current().hello();
    }
    expect(r.owner.status().phase).toBe('ready');
    expect(r.children).toHaveLength(1 + MAX_RESTARTS * 3);
  });

  it('a spawn that throws is a failure with a reason, not an exception out of the constructor', () => {
    const r = rig({ failSpawn: () => true });
    expect(r.children).toHaveLength(0);
    expect(r.owner.status()).toMatchObject({ phase: 'failed', error: expect.stringContaining('spawn failed') });
    expect(r.owner.send([MOVE])).toBe(0);
  });

  it('keeps the helper\'s last words', () => {
    const r = rig();
    r.current().say('F sizeof(INPUT) is 28, not what the Windows headers say');
    expect(r.owner.status().error).toMatch(/sizeof\(INPUT\) is 28/);
  });
});

describe('releaseAll', () => {
  it('writes a release and is true once a report covering it shows nothing held', async () => {
    const r = rig();
    r.owner.send([DOWN]);
    const done = r.owner.releaseAll('paused');
    expect(r.current().lines().slice(-2)).toEqual(['2 r paused', '2 .']);
    r.current().report(1, '100');
    r.current().report(2, '000');
    await expect(done).resolves.toBe(true);
    expect(r.owner.status().mightHold).toEqual(NONE);
  });

  it('is false when the report shows a button still down', async () => {
    const r = rig();
    r.owner.send([DOWN]);
    const done = r.owner.releaseAll('emergency-stop');
    r.current().report(2, '100');
    await expect(done).resolves.toBe(false);
    expect(r.owner.status().mightHold.left).toBe(true);
  });

  it('is false when the release is only owed: an elevated window is in front, and nothing has been proved', async () => {
    const r = rig();
    r.owner.send([DOWN]);
    const done = r.owner.releaseAll('emergency-stop');
    r.current().report(2, '100', 'b', '100');
    await expect(done).resolves.toBe(false);
    expect(r.owner.status()).toMatchObject({ mightHold: LEFT, owed: LEFT });
  });

  it('is false when no report comes in time', async () => {
    const r = rig();
    const done = r.owner.releaseAll('paused');
    r.advance(RELEASE_ACK_MS);
    await expect(done).resolves.toBe(false);
  });

  it('is false, at once, when the helper dies before answering', async () => {
    const r = rig();
    const done = r.owner.releaseAll('paused');
    r.current().die();
    await expect(done).resolves.toBe(false);
  });

  it('is false, and writes nothing, for a helper that is not ready', async () => {
    const r = rig({ ready: false });
    await expect(r.owner.releaseAll('paused')).resolves.toBe(false);
    expect(r.current().written).toBe('');
  });
});

describe('dispose', () => {
  it('closes the helper\'s stdin, which is its order to release and leave, and waits for it to go', async () => {
    const r = rig();
    const helper = r.current();
    r.owner.send([DOWN]);
    let finished = false;
    const done = r.owner.dispose().then(() => { finished = true; });
    expect(helper.ended).toBe(true);
    expect(helper.killed).toBe(false);
    await Promise.resolve();
    expect(finished).toBe(false);
    helper.die(0);
    await done;
    expect(finished).toBe(true);
    expect(helper.killed).toBe(false);
    expect(r.owner.status().phase).toBe('disposed');
  });

  it('the leaving helper\'s last report still counts: everything up, and the file goes', async () => {
    const r = rig();
    const helper = r.current();
    r.owner.send([DOWN]);
    const done = r.owner.dispose();
    expect(r.disk.held).toEqual(LEFT);
    helper.report(1, '000', 'e');
    expect(r.disk.held).toBeNull();
    helper.die(0);
    await done;
  });

  it('a helper that leaves owing an up leaves the file behind: the next owner begins with recover', async () => {
    const disk = new FakeDisk();
    const r = rig({ disk });
    const helper = r.current();
    r.owner.send([DOWN]);
    const done = r.owner.dispose();
    // An elevated window is in front: the helper has let go as far as it can, and stays.
    helper.report(1, '100', 'e', '100');
    r.advance(DISPOSE_WAIT_MS);
    await done;
    expect(disk.held).toEqual(LEFT);
    // The helper itself is NOT killed: it is the only thing left that can deliver the up.
    expect(helper.treeKilled).toBe(false);
    expect(rig({ disk, ready: false }).current().lines()[0]).toBe('1 v 100');
  });

  it('does not take a helper that is being let go for a hung one', async () => {
    const r = rig();
    const helper = r.current();
    const done = r.owner.dispose();
    r.advance(REPORT_SILENCE_MS * 2);
    expect(r.children).toHaveLength(1);
    expect(helper.treeKilled).toBe(false);
    expect(helper.killed).toBe(false);
    helper.die(0);
    await done;
  });

  it('gives up waiting after a while, and ends only cmd.exe', async () => {
    const r = rig();
    const helper = r.current();
    const done = r.owner.dispose();
    r.advance(DISPOSE_WAIT_MS);
    await done;
    expect(helper.ended).toBe(true);
    expect(helper.killed).toBe(true);
    expect(helper.treeKilled).toBe(false);
  });

  it('starts nothing afterwards and writes nothing', async () => {
    const r = rig();
    const helper = r.current();
    const done = r.owner.dispose();
    helper.die(0);
    await done;
    expect(r.children).toHaveLength(1);
    expect(r.owner.send([MOVE])).toBe(0);
    await expect(r.owner.releaseAll('paused')).resolves.toBe(false);
    await r.owner.dispose();
  });

  it('works on a helper that is still starting: the end of stdin is waiting for it when it wakes', async () => {
    const r = rig({ ready: false });
    const helper = r.current();
    const done = r.owner.dispose();
    expect(helper.ended).toBe(true);
    helper.die(0);
    await done;
    expect(r.children).toHaveLength(1);
  });

  it('is immediate when there is no helper left', async () => {
    const r = rig({ failSpawn: () => true });
    await r.owner.dispose();
    expect(r.owner.status().phase).toBe('disposed');
  });
});

/* ────────────────────────── a real helper, a real event loop ────────────────────────── */

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(test: () => boolean, what: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
/**
 * Main's own event loop, stalled, from the phase of the loop out of which the timers are reached
 * BEFORE the pipe is read (`setImmediate`): the order in which the "no report for a second" timer
 * runs ahead of the reports that are waiting.
 */
const stallMain = (ms: number): Promise<void> =>
  new Promise((done) => {
    setImmediate(() => {
      const end = Date.now() + ms;
      while (Date.now() < end) { /* nothing is read, nothing is run */ }
      done();
    });
  });

describe.skipIf(process.platform !== 'win32')('6. a real helper and a real stall of main (DRY RUN: nothing is injected)', () => {
  it('main stalls for 1.3 s: the healthy helper is still there afterwards, the same one, not killed and not replaced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-owner-'));
    const logs: string[] = [];
    const owner = createGestureInjector({ scriptDir: dir, dryRunLog: join(dir, 'dry.log'), log: (line) => logs.push(line) });
    try {
      await until(() => owner.status().phase === 'ready', 'the helper to start', 30_000);
      const pid = owner.status().info?.pid ?? 0;
      let reports = 0;
      owner.onReport(() => { reports += 1; });
      await sleep(300);
      expect(reports).toBeGreaterThan(2);
      const before = reports;

      await stallMain(REPORT_SILENCE_MS + 300);
      await sleep(400);

      expect(logs.join('\n')).not.toMatch(/taken for hung/);
      expect(owner.status()).toMatchObject({ phase: 'ready', restarts: 0 });
      expect(owner.status().info?.pid).toBe(pid);
      expect(alive(pid)).toBe(true);
      // It never stopped: what it wrote during the stall was all there to be read.
      expect(reports - before).toBeGreaterThan(15);
    } finally {
      await owner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('the control, and the real kill: with the verdict passed at once (as it used to be) the same stall kills it; and a helper that will NOT leave when its stdin closes is ended, found under its launcher', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-owner-'));
    const logs: string[] = [];
    const real: InjectorChild[] = [];
    const owner = createGestureInjector({
      scriptDir: dir,
      dryRunLog: join(dir, 'dry.log'),
      spawnChild: (recipe) => { const child = spawnHelper(recipe); real.push(child); return child; },
      // The old behaviour: the timer's word is taken, without reading what has arrived.
      afterIo: (fn) => fn(),
      log: (line) => logs.push(line)
    });
    let pid = 0;
    try {
      await until(() => owner.status().phase === 'ready', 'the helper to start', 30_000);
      pid = owner.status().info?.pid ?? 0;
      expect(alive(pid)).toBe(true);
      // Make it a helper that stays when its stdin closes, as one that owes an up does: it "holds"
      // the left button (a dry run: nothing is pressed) behind a pretend untrusted window.
      real[0]?.write(pretendLine(0, { reset: true }) + '0 b l 1\n' + pretendLine(0, { blocked: true }) + '0 .\n');
      let held = false;
      owner.onReport((report) => { held ||= report.held.left && report.blocked; });
      await until(() => held, 'the helper to hold behind the pretend window', 5000);

      await stallMain(REPORT_SILENCE_MS + 300);

      // Without the wait for pending I/O, the healthy helper is taken for hung at once.
      await until(() => owner.status().restarts === 1, 'the helper to be taken for hung', 2000);
      expect(logs.join('\n')).toMatch(/taken for hung/);
      // Closing its stdin does not end THIS helper, and ending cmd.exe alone would leave it for
      // ever. It goes because it is found under the launcher and ended itself.
      await until(() => !alive(pid), 'the helper process itself to be ended', 30_000);
      // And the replacement is a different process, up and reporting.
      await until(() => owner.status().phase === 'ready' && owner.status().info?.pid !== pid, 'the replacement to start', 30_000);
    } finally {
      await owner.dispose();
      // Should the kill under test have failed, nothing of this test is left running.
      if (pid && alive(pid)) process.kill(pid);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
