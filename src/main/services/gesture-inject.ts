import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HeldState, InjectReport, OsCommand, ReleaseReason, VirtualDesktop } from '@shared/os-command.js';
import { injectScript } from '../../inject/helper.js';
import { encodeBatch, parseHelperLine, type InjectorInfo, type WireReport } from '../../inject/wire.js';

/**
 * The main-side owner of the injector (docs/13-GESTURE.md § Contract C, § Safety S1).
 *
 * It writes the helper's script (src/inject/helper.ts: C# hosted by PowerShell, the desktop
 * helper's sibling) under the directory it is given, spawns it with stdio pipes, writes batches of
 * `OsCommand` to its stdin as lines (src/inject/wire.ts) and hands back its `InjectReport`s. It
 * adds no command of its own and no heartbeat: a heartbeat made here would prove only that main's
 * event loop turns, not that the machine is still deciding, and the helper's dead-man exists to
 * catch exactly the second.
 *
 * WHO LETS GO OF A BUTTON, AND WHEN
 *
 *   main dies, any way at all     the helper's stdin ends; it releases what it holds and exits.
 *                                 Nothing in this file has to run for that. (See HOW IT IS SPAWNED.)
 *   main hangs                    the helper's own dead-man, after INJECT_DEADMAN_MS of silence.
 *   the helper dies               nobody is left holding the pipe, and an injected button stays
 *                                 down in Windows until an up arrives. So if anything MIGHT be held
 *                                 a new helper is spawned at once and its first word, written
 *                                 before it has even started, is `recover` with that set.
 *   the helper hangs              no report for REPORT_SILENCE_MS from a helper that should be
 *                                 reporting sixteen times a second: it is killed and replaced the
 *                                 same way. Two cares. (1) The timer saying a second has passed
 *                                 does not say no report ARRIVED: if main's own loop stalled, the
 *                                 reports sit in the pipe unread and the timer runs first. So the
 *                                 verdict waits until pending I/O has been read, and falls only on
 *                                 a helper that is STILL silent. (2) It is killed as the tree
 *                                 under the cmd.exe this owner spawned, never by the pid in its
 *                                 hello, which Windows may since have given to something else.
 *   everything dies together,     the might-hold set is on disk beside the script BEFORE the press
 *   or no helper will start       is written to the helper, and is removed only by a report that
 *                                 proves the release. The next owner, whenever it is made, reads
 *                                 it and begins with `recover`. FAIL CLOSED: only a file that is
 *                                 not there means nothing is owed. One that cannot be read, or
 *                                 does not say what it should (a write cut short), means every
 *                                 button might be down. And a record the running owner did not
 *                                 write is taken over by it: recovered, and removed on the proof.
 *
 * "Might be held" is not "main intended it held". An `up` that was written and never carried out
 * leaves the button down while every intention says it is released. So after a `down` for a button
 * is written, that button stays in the might-hold set until a report arrives that (a) covers that
 * batch or a later one (`seq`) and (b) shows it not held. The helper keeps a button `held` while an
 * up for it is only OWED (sent behind an elevated window, where Windows may have dropped it), so
 * such a button stays in the set too, and on disk, until Windows itself says it is up.
 *
 * NOTHING IS QUEUED FOR A HELPER THAT IS NOT READY. PowerShell takes about a second to compile the
 * class. A click carried out a second late is worse than a click that did not happen, so until the
 * helper has said hello `send` returns 0 and writes nothing. The one exception is `recover`.
 *
 * HOW IT IS SPAWNED. Not as a direct child, and this is measured, not guessed. Node puts every
 * direct child into a job object that Windows kills the instant main dies (libuv's kill-on-close
 * job). On 2026-11-29 a helper spawned directly and "holding" a button in a dry run died with its
 * hard-killed parent BEFORE releasing in 19 runs of 20 (10 of 10 under Node, 9 of 10 under
 * Electron). Grandchildren are not in that job. So `cmd.exe /c` is spawned and PowerShell is its
 * child: when main is killed, cmd goes with it and the helper lives to read the end of its stdin.
 * Spawned that way it released in 20 runs of 20, between 3 and 100 ms after main's last line.
 * `npm run gesture:inject:orphan` repeats the measurement (add `direct` for the other).
 * (`detached: true` is not the answer: PowerShell started that way exits at once.)
 *
 * This is also why the desktop helper's spawn (services/desktop.ts) is not copied here: that
 * helper is a direct child, which is right for it (it holds nothing) and wrong for this.
 *
 * Nothing here is wired to IPC or settings, and it imports nothing from Electron: main passes the
 * directory (`join(app.getPath('userData'), 'gesture')`), and the probes run this same file.
 */

/* ────────────────────────── the helper process ────────────────────────── */

/** `launcher` is what the app uses. `direct` exists only so the probe can show why it must not be. */
export type SpawnRoute = 'launcher' | 'direct';

export interface HelperRecipe {
  command: string;
  args: string[];
  options: { windowsHide: true; windowsVerbatimArguments?: boolean };
}

const POWERSHELL = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];

/** How the helper is started. Pure: the probes and the tests read it as the app does. */
export function helperRecipe(scriptPath: string, options: { dryRunLog?: string; route?: SpawnRoute } = {}): HelperRecipe {
  const route = options.route ?? 'launcher';
  const dry = options.dryRunLog ? ['-Dry', options.dryRunLog] : [];
  if (route === 'direct') return { command: 'powershell.exe', args: [...POWERSHELL, scriptPath, ...dry], options: { windowsHide: true } };
  // cmd.exe reads its own command line. Inside double quotes only these two can still change it.
  for (const path of [scriptPath, options.dryRunLog ?? '']) {
    if (/["%]/.test(path)) throw new Error(`THE INJECTOR'S PATH HAS A CHARACTER cmd.exe WOULD REINTERPRET: ${path}`);
  }
  const quoted = [...POWERSHELL, `"${scriptPath}"`, ...(options.dryRunLog ? ['-Dry', `"${options.dryRunLog}"`] : [])].join(' ');
  // /d no AutoRun, /s strip exactly the outer quotes, /c run and exit with the helper's own code.
  return { command: process.env['ComSpec'] || 'cmd.exe', args: ['/d', '/s', '/c', `"powershell.exe ${quoted}"`], options: { windowsHide: true, windowsVerbatimArguments: true } };
}

/** Write the helper's script where it will be run from, and say where that is. */
export function writeHelperScript(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'inject.ps1');
  writeFileSync(file, injectScript(), 'utf8');
  return file;
}

/** The helper as this file needs it; a fake in tests. */
export interface InjectorChild {
  /** Write text to its stdin. Never throws: a dead pipe is found out by the exit. */
  write(text: string): void;
  /** Close its stdin: the helper releases what it holds and exits by itself. */
  end(): void;
  /** End the launcher (cmd.exe) only. A helper that outlives it finds its stdin closed. */
  kill(): void;
  /**
   * End the helper ITSELF, for one that has stopped answering: every process under the launcher
   * this child is, found from the launcher down. Never by a process id the helper reported.
   * Required: ending the launcher alone (`kill`) leaves a hung helper holding what it held, so
   * there is no child without this and no fallback to `kill`.
   */
  killTree(): void;
  onLine(cb: (line: string) => void): void;
  /** `detail` is the last of its stderr, or why it could not be started. */
  onExit(cb: (code: number | null, detail: string) => void): void;
}

/**
 * End what the launcher started. `rootPid` is the cmd.exe THIS owner spawned and had not yet seen
 * exit when this was called: Node holds its handle until then, so Windows cannot have given that
 * number to anything else. The looking-up takes a moment, though, and a number is only a number.
 * So the process found under it must also have been BORN when this owner spawned its launcher
 * (`bornFrom`..`bornTo`, epoch ms), or nothing is touched; and a process is taken for its child
 * only if it names it as parent AND started after it: the parent id Windows keeps is never
 * cleared, so an older process may name an earlier holder of the same number, and "the tree" by
 * parent id alone (taskkill /T) would take that stranger with it. The helper starts nothing, so
 * one level down is the whole tree. `done` runs when it is over, however it went.
 */
function endChildrenOf(rootPid: number, bornFrom: number, bornTo: number, done: () => void): void {
  const script =
    `$root = Get-CimInstance Win32_Process -Filter 'ProcessId = ${rootPid}'; ` +
    'if ($root) { $born = ([DateTimeOffset]$root.CreationDate).ToUnixTimeMilliseconds(); ' +
    `if ($born -ge ${Math.floor(bornFrom)} -and $born -le ${Math.ceil(bornTo)}) { ` +
    `Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${rootPid}' | ` +
    'Where-Object { $_.CreationDate -ge $root.CreationDate } | ' +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } }';
  try {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15_000 }, () => done());
  } catch {
    done();
  }
}

/**
 * A launcher's creation time, as Windows records it, lies this close to the `spawn` call that made
 * it. Far less than the second (at least) that passes before a helper can be taken for hung, so
 * nothing created at that later moment can be mistaken for the launcher.
 */
const LAUNCHER_BORN_SLACK_MS = 250;

/** The real child. Exported for the one test that must see a real helper really ended. */
export function spawnHelper(recipe: HelperRecipe): InjectorChild {
  // When the launcher was born, to within the clock's grain: part of who it is (see `endChildrenOf`).
  const bornFrom = Date.now() - LAUNCHER_BORN_SLACK_MS;
  const proc = spawn(recipe.command, recipe.args, { ...recipe.options, stdio: ['pipe', 'pipe', 'pipe'] });
  const bornTo = Date.now() + LAUNCHER_BORN_SLACK_MS;
  let lineCb: (line: string) => void = () => {};
  let exitCb: (code: number | null, detail: string) => void = () => {};
  let exited = false;
  let buffer = '';
  let stderr = '';
  const exit = (code: number | null, detail: string): void => {
    if (exited) return;
    exited = true;
    // What exited may be cmd.exe alone. Closing the pipe tells a helper that outlived it to let go and leave.
    proc.stdin.destroy();
    exitCb(code, detail);
  };
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      lineCb(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
  // Writing to a helper that has just died raises EPIPE here; the exit event is what matters.
  proc.stdin.on('error', () => {});
  proc.on('error', (err) => exit(null, err.message));
  proc.on('exit', (code) => exit(code, stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')));
  return {
    write: (text) => { if (!exited && proc.stdin.writable) proc.stdin.write(text); },
    end: () => { if (proc.stdin.writable) proc.stdin.end(); },
    // With the launcher, kill ends cmd.exe only. Closing stdin is what ends the helper itself.
    kill: () => { proc.stdin.destroy(); proc.kill(); },
    killTree: () => {
      // Its stdin first: a helper that wakes after all finds the end of it, lets go and leaves.
      proc.stdin.destroy();
      const launcher = proc.pid;
      // An exit already seen: the launcher is gone, its number may be anyone's, nothing is looked up by it.
      if (exited || launcher === undefined) return;
      // The launcher must still be there while its children are found; it is ended last.
      endChildrenOf(launcher, bornFrom, bornTo, () => { if (!exited) proc.kill(); });
    },
    onLine: (cb) => { lineCb = cb; },
    onExit: (cb) => { exitCb = cb; }
  };
}

/* ────────────────────────── what might be held, on disk ────────────────────────── */

type HeldKey = keyof HeldState;
const KEYS: readonly HeldKey[] = ['left', 'right', 'ctrl'];
const NONE: HeldState = { left: false, right: false, ctrl: false };
const nothingHeld = (held: HeldState): boolean => !held.left && !held.right && !held.ctrl;

const MIGHT_HOLD_FILE = 'might-hold.json';
/** What a record that cannot say what it holds is taken to say: all of it. */
const EVERYTHING: HeldState = { left: true, right: true, ctrl: true };

/**
 * What a previous owner left possibly held down, or null. The file exists exactly while a button
 * may be down that no report has proved released. Whoever switches gestures on reads this (or
 * `status().recoveryOwed` once an owner exists) and does not arm while it is not null.
 *
 * FAIL CLOSED. Null has one meaning, "there is no file" (ENOENT), because that is the only state
 * in which nothing is owed. A file that is there and cannot be read, or is cut short, or is not
 * the three true-or-false answers this owner writes with at least one of them true, was put there
 * because a button might be down and can no longer say which: every button is named, and the
 * recovery that follows asks Windows about each. It never throws.
 */
export function pendingRecovery(scriptDir: string): HeldState | null {
  let text: string;
  try {
    text = readFileSync(join(scriptDir, MIGHT_HOLD_FILE), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? null : { ...EVERYTHING };
  }
  try {
    const raw = JSON.parse(text) as Partial<Record<HeldKey, unknown>> | null;
    if (typeof raw !== 'object' || raw === null || KEYS.some((key) => typeof raw[key] !== 'boolean')) return { ...EVERYTHING };
    const held: HeldState = { left: raw.left === true, right: raw.right === true, ctrl: raw.ctrl === true };
    return nothingHeld(held) ? { ...EVERYTHING } : held;
  } catch {
    return { ...EVERYTHING };
  }
}

function storeMightHold(scriptDir: string, held: HeldState | null): void {
  const file = join(scriptDir, MIGHT_HOLD_FILE);
  if (!held) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(scriptDir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...held, at: new Date().toISOString() }), 'utf8');
}

/* ────────────────────────── the owner ────────────────────────── */

export type InjectorPhase = 'starting' | 'ready' | 'failed' | 'disposed';

export interface InjectorStatus {
  phase: InjectorPhase;
  /** What may be down in Windows right now. Anything true with `failed`: click the real mouse. */
  mightHold: HeldState;
  /**
   * The helper has let go of these as far as it can, but an elevated window was in front and
   * Windows may have dropped the up. It is still trying; they are still in `mightHold`.
   */
  owed: HeldState;
  /**
   * A button may be down that nobody is holding on purpose: a `recover` is in flight, or the
   * injector has failed with something in `mightHold`. DO NOT ARM while this is true.
   */
  recoveryOwed: boolean;
  /** How many times a helper has been spawned again after one died. */
  restarts: number;
  info?: InjectorInfo;
  /** Why it failed, in words for the indicator. */
  error?: string;
}

export interface GestureInjector {
  /** Write one batch. Returns its number, or 0 when nothing was written (not ready, failed, disposed). */
  send(commands: readonly OsCommand[]): number;
  /**
   * Every report. `seq` is the last batch the helper had finished when it made it. `detail` is the
   * helper's own line for what the contract has no field for: why it reported, what is owed,
   * which window made `console` true (the one under the cursor, the one in front; the contract
   * carries one bit, true if either), and how many mouse events its hook has seen as injected and
   * as a hand's.
   */
  onReport(cb: (report: InjectReport, seq: number, detail: WireReport) => void): () => void;
  onStatus(cb: (status: InjectorStatus) => void): () => void;
  status(): InjectorStatus;
  /** Write `release`; true once a report that covers it shows nothing held, false if none does in time. */
  releaseAll(reason: ReleaseReason): Promise<boolean>;
  /** Close the helper's stdin (it releases and exits) and wait for it to be gone. */
  dispose(): Promise<void>;
}

export interface GestureInjectorOptions {
  /** Where inject.ps1 and the might-hold file are written: `join(app.getPath('userData'), 'gesture')` in the app. */
  scriptDir: string;
  /** Probes only: the helper appends what it WOULD send to this file and sends nothing. */
  dryRunLog?: string;
  /** Probes only. The app uses the default. */
  route?: SpawnRoute;
  spawnChild?: (recipe: HelperRecipe) => InjectorChild;
  writeScript?: (dir: string) => string;
  /** Where the might-hold set is kept between owners. The default is a file in `scriptDir`. */
  store?: { read(): HeldState | null; write(held: HeldState | null): void };
  /**
   * Run `fn` once everything the helper has already written has been READ by main. The default
   * waits two turns of the event loop: the timers of one turn run before its I/O, so a helper is
   * only called silent after the pipe has had its say (libuv hands completed reads over before the
   * `setImmediate` phase of the same turn, older libuv at the top of the next: two covers both).
   */
  afterIo?: (fn: () => void) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: (line: string) => void;
}

/** How long `releaseAll` waits for the confirming report. */
export const RELEASE_ACK_MS = 400;
/** How long `dispose` waits for the helper to leave by itself before it is killed. */
export const DISPOSE_WAIT_MS = 3000;
/** A ready helper reports sixteen times a second. This long with none and it is taken for hung. */
export const REPORT_SILENCE_MS = 1000;
/** A helper that has not said hello in this long is not going to. (A cold start measured 1.3 s.) */
export const HELLO_WAIT_MS = 20_000;
/** This many helpers in a row that died without saying hello, and it is left dead. */
export const MAX_FAILED_STARTS = 3;
/** More deaths than this inside the window, and it is left dead. */
export const MAX_RESTARTS = 5;
export const RESTART_WINDOW_MS = 60_000;
/** The might-hold record is looked at again, for one this owner did not write, no sooner than this. */
export const DISK_RECHECK_MS = 1000;

/** Which buttons a batch presses. */
function pressed(commands: readonly OsCommand[]): HeldKey[] {
  const keys: HeldKey[] = [];
  for (const c of commands) {
    if (c.op === 'button' && c.down && (c.button === 'left' || c.button === 'right')) keys.push(c.button);
    else if (c.op === 'ctrl' && c.down) keys.push('ctrl');
  }
  return keys;
}

const NO_DESKTOP: VirtualDesktop = { x: 0, y: 0, width: 0, height: 0, displays: [] };

export function createGestureInjector(options: GestureInjectorOptions): GestureInjector {
  const spawnChild = options.spawnChild ?? spawnHelper;
  const writeScript = options.writeScript ?? writeHelperScript;
  const store = options.store ?? { read: () => pendingRecovery(options.scriptDir), write: (held: HeldState | null) => storeMightHold(options.scriptDir, held) };
  const afterIo = options.afterIo ?? ((fn: () => void) => { setImmediate(() => setImmediate(fn)); });
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout));
  const log = options.log ?? ((line: string) => console.warn(`[gesture-inject] ${line}`));

  let child: InjectorChild | null = null;
  /** The helper `dispose` is waiting on: no longer ours to command, still worth hearing its last report. */
  let leaving: InjectorChild | null = null;
  let phase: InjectorPhase = 'starting';
  let info: InjectorInfo | undefined;
  let error: string | undefined;
  let desktop: VirtualDesktop = NO_DESKTOP;
  let owed: HeldState = NONE;
  let seq = 0;
  /** Per button: not null means it may be down until a report with at least this `seq` shows it up. */
  const settleAt: Record<HeldKey, number | null> = { left: null, right: null, ctrl: null };
  /** Buttons named in a `recover` that no report has yet settled. */
  const recovering = new Set<HeldKey>();
  /** What the record on disk says, as far as this owner knows: '' is no file. */
  let persisted = '';
  /** When the disk was last asked. */
  let diskReadAt = Number.NEGATIVE_INFINITY;
  let restarts = 0;
  let failedStarts = 0;
  let deaths: number[] = [];
  let lastBad = 0;
  let waiting: { seq: number; resolve: (ok: boolean) => void; timer: unknown }[] = [];
  let watch: unknown = null;
  let gone: (() => void) | null = null;
  const reportListeners = new Set<(report: InjectReport, seq: number, detail: WireReport) => void>();
  const statusListeners = new Set<(status: InjectorStatus) => void>();

  const mightHold = (): HeldState => ({ left: settleAt.left !== null, right: settleAt.right !== null, ctrl: settleAt.ctrl !== null });
  const status = (): InjectorStatus => {
    const might = mightHold();
    return {
      phase,
      mightHold: might,
      owed,
      recoveryOwed: recovering.size > 0 || (phase === 'failed' && !nothingHeld(might)),
      restarts,
      ...(info ? { info } : {}),
      ...(error ? { error } : {})
    };
  };

  const announce = (): void => {
    const s = status();
    for (const cb of statusListeners) {
      try { cb(s); } catch (err) { log(`a status listener threw: ${(err as Error).message}`); }
    }
  };

  const asText = (held: HeldState): string => (nothingHeld(held) ? '' : `${held.left}${held.right}${held.ctrl}`);

  /** What the record says. A store that cannot be read has not said "nothing": everything might be held. */
  const readStore = (): HeldState | null => {
    try {
      return store.read();
    } catch (err) {
      log(`could not read what an earlier injector might have held (${(err as Error).message}): taking every button as possibly down`);
      return { ...EVERYTHING };
    }
  };

  /** Put the might-hold set on disk when it has changed. Before the press it describes, never after. */
  const persist = (): void => {
    const might = mightHold();
    const text = asText(might);
    if (text === persisted) return;
    try {
      store.write(text ? might : null);
      persisted = text;
    } catch (err) {
      log(`could not ${text ? 'record' : 'clear'} what might be held: ${(err as Error).message}`);
    }
  };

  /** Number the batch, note what it presses (on disk first), write it. */
  const write = (commands: readonly OsCommand[]): number => {
    seq += 1;
    const { text, dropped } = encodeBatch(seq, commands);
    if (dropped) log(`dropped ${dropped} command(s) that are not in the vocabulary`);
    for (const key of pressed(commands)) settleAt[key] = seq;
    persist();
    child?.write(text);
    return seq;
  };

  const answerWaiting = (upTo: number, ok: boolean): void => {
    const due = waiting.filter((w) => w.seq <= upTo);
    waiting = waiting.filter((w) => w.seq > upTo);
    for (const w of due) {
      clearTimer(w.timer);
      w.resolve(ok);
    }
  };

  const stopWatch = (): void => {
    if (watch !== null) clearTimer(watch);
    watch = null;
  };
  /** A helper that should be talking: `ms` of silence from now and it is replaced. */
  const startWatch = (ms: number, what: string): void => {
    stopWatch();
    watch = setTimer(() => {
      watch = null;
      const quiet = child;
      if (!quiet || phase === 'disposed' || phase === 'failed') return;
      // The timer says `ms` have passed. It does not say the helper said nothing in them: when
      // main's own loop has stalled, this runs BEFORE the reports waiting in the pipe are read,
      // and a healthy helper would be killed for main's silence. So what has arrived is read
      // first. Anything it held (a report, a hello) started the watch again; an exit replaced it.
      afterIo(() => {
        if (child !== quiet || watch !== null || phase === 'disposed' || phase === 'failed') return;
        // Not ours any more, whatever it does next: its lines and its exit are ignored from here.
        child = null;
        // The helper itself, not only cmd.exe: one that has stopped reading will not notice its
        // stdin close. By the tree under the launcher this owner spawned, never by the pid in its
        // hello: that number may belong to something else by now.
        try {
          quiet.killTree();
        } catch (err) {
          log(`could not end the hung injector: ${(err as Error).message}`);
        }
        onDeath(null, what);
      });
    }, ms);
  };

  /**
   * A record on disk that this owner did not write: another owner's, a restored one, one whose
   * removal failed. It names buttons nobody is recovering, and whoever reads the file before
   * arming (the service does) would wait for ever. This owner's helper holding nothing proves
   * nothing about them, so the record is not simply deleted: its buttons are taken on as "might
   * hold", the ready helper is told to `recover` them (it asks Windows, and sends an up only where
   * Windows says down), and the record goes when a report covering that batch shows them up.
   * Asked of the disk at most once every DISK_RECHECK_MS, and only with a helper that can act.
   */
  const adoptStrays = (): void => {
    const at = now();
    if (at - diskReadAt < DISK_RECHECK_MS) return;
    diskReadAt = at;
    const found = readStore();
    if (!found) return;
    const might = mightHold();
    const strays = KEYS.filter((key) => found[key] && !might[key]);
    if (!strays.length) return;
    if (asText(found) === persisted) {
      // Exactly what this owner last knew to be there, and more than it now holds: its own record,
      // already proved released, whose removal failed. Nothing to recover: the removal is tried again.
      persist();
      return;
    }
    log(`a record this injector did not write says a button may be down (${strays.join(', ')}): recovering`);
    // From here the record is this owner's to keep right, and its buttons are in doubt BEFORE the
    // batch that asks about them is written.
    persisted = asText(found);
    for (const key of strays) {
      settleAt[key] = seq + 1;
      recovering.add(key);
    }
    write([{ op: 'recover', held: { left: strays.includes('left'), right: strays.includes('right'), ctrl: strays.includes('ctrl') } }]);
    announce();
  };

  const onReport = (wire: WireReport): void => {
    let settled = false;
    for (const key of KEYS) {
      const at = settleAt[key];
      if (at !== null && wire.seq >= at && !wire.held[key]) {
        settleAt[key] = null;
        recovering.delete(key);
        settled = true;
      }
    }
    if (settled) persist();
    const owedChanged = KEYS.some((key) => owed[key] !== wire.owed[key]);
    owed = wire.owed;
    if (wire.bad > lastBad) log(`the helper could not parse ${wire.bad - lastBad} line(s): a bug in wire.ts`);
    lastBad = wire.bad;
    if (settled || owedChanged) announce();
    answerWaiting(wire.seq, nothingHeld(wire.held));
    const report: InjectReport = { held: wire.held, cursor: wire.cursor, physicalAt: wire.physicalAt, blocked: wire.blocked, console: wire.console, desktop, sent: wire.sent, failed: wire.failed };
    for (const cb of reportListeners) {
      try { cb(report, wire.seq, wire); } catch (err) { log(`a report listener threw: ${(err as Error).message}`); }
    }
  };

  const onLine = (line: string, from: InjectorChild): void => {
    const message = parseHelperLine(line);
    if (!message) {
      if (line.trim()) log(`helper: ${line.trim().slice(0, 200)}`);
      return;
    }
    if (message.t === 'report') {
      if (from === child && phase === 'ready') startWatch(REPORT_SILENCE_MS, `no report for ${REPORT_SILENCE_MS} ms: taken for hung and killed`);
      onReport(message.report);
      // Only a helper that can be told to recover can take a stray record on.
      if (from === child && phase === 'ready') adoptStrays();
      return;
    }
    // A helper on its way out has nothing new to say about itself.
    if (from !== child) return;
    if (message.t === 'hello') {
      info = message.info;
      failedStarts = 0;
      if (phase === 'starting') phase = 'ready';
      if (message.info.elevated) log('THE INJECTOR IS RUNNING ELEVATED (high integrity): it can drive elevated windows, so "blocked" is reported only for a window above even that');
      startWatch(REPORT_SILENCE_MS, `no report for ${REPORT_SILENCE_MS} ms: taken for hung and killed`);
      announce();
    } else if (message.t === 'desktop') {
      desktop = message.desktop;
    } else {
      error = `THE INJECTOR STOPPED: ${message.error}`;
      log(error);
    }
  };

  const fail = (why: string): void => {
    stopWatch();
    phase = 'failed';
    error = `${why}${nothingHeld(mightHold()) ? '' : ' — A BUTTON MAY BE DOWN: CLICK THE REAL MOUSE'}`;
    log(error);
    announce();
  };

  const start = (recover: boolean): void => {
    let proc: InjectorChild;
    try {
      proc = spawnChild(helperRecipe(writeScript(options.scriptDir), { ...(options.dryRunLog ? { dryRunLog: options.dryRunLog } : {}), ...(options.route ? { route: options.route } : {}) }));
    } catch (err) {
      fail(`THE INJECTOR COULD NOT BE STARTED: ${(err as Error).message}`);
      return;
    }
    child = proc;
    phase = 'starting';
    owed = NONE;
    lastBad = 0;
    proc.onLine((line) => { if (child === proc || leaving === proc) onLine(line, proc); });
    proc.onExit((code, detail) => {
      if (child === proc) onDeath(code, detail);
      else if (leaving === proc) {
        leaving = null;
        gone?.();
      }
    });
    if (recover) {
      // Written before the helper exists: the pipe keeps it, so it is the first thing the helper
      // ever reads. Each button named stays "might hold" until this very batch is confirmed.
      const held = mightHold();
      const at = write([{ op: 'recover', held }]);
      for (const key of KEYS) {
        if (!held[key]) continue;
        settleAt[key] = at;
        recovering.add(key);
      }
    }
    startWatch(HELLO_WAIT_MS, `no hello in ${Math.round(HELLO_WAIT_MS / 1000)} s: killed`);
    announce();
  };

  function onDeath(code: number | null, detail: string): void {
    const hadSaidHello = phase === 'ready';
    stopWatch();
    child = null;
    answerWaiting(Number.POSITIVE_INFINITY, false);
    if (phase === 'disposed' || phase === 'failed') {
      announce();
      return;
    }
    const at = now();
    deaths = deaths.filter((t) => at - t < RESTART_WINDOW_MS);
    deaths.push(at);
    failedStarts = hadSaidHello ? 0 : failedStarts + 1;
    const what = `code ${code ?? 'none'}${detail ? `: ${detail}` : ''}`;
    if (failedStarts >= MAX_FAILED_STARTS) return fail(`THE INJECTOR WOULD NOT START, ${failedStarts} TIMES (${what})`);
    if (deaths.length > MAX_RESTARTS) return fail(`THE INJECTOR EXITED ${deaths.length} TIMES IN ${Math.round(RESTART_WINDOW_MS / 1000)} S (${what})`);
    restarts += 1;
    const recover = !nothingHeld(mightHold());
    log(`the injector is gone (${what}); starting another${recover ? ', recover first' : ''}`);
    start(recover);
  }

  const releaseAll = (reason: ReleaseReason): Promise<boolean> => {
    if (!child || phase !== 'ready') return Promise.resolve(false);
    const want = write([{ op: 'release', reason }]);
    return new Promise<boolean>((resolve) => {
      const timer = setTimer(() => {
        waiting = waiting.filter((w) => w.resolve !== resolve);
        resolve(false);
      }, RELEASE_ACK_MS);
      waiting.push({ seq: want, resolve, timer });
    });
  };

  // What an earlier owner left possibly down: it failed with a button held, or it and its helper
  // were killed together. This owner's first word to its first helper is `recover`. A record that
  // cannot be read is not an empty one: then every button is taken as possibly down.
  const inherited = readStore();
  diskReadAt = now();
  if (inherited && !nothingHeld(inherited)) {
    for (const key of KEYS) if (inherited[key]) settleAt[key] = 0;
    persisted = `${inherited.left}${inherited.right}${inherited.ctrl}`;
    log(`an earlier injector may have left a button down (${KEYS.filter((key) => inherited?.[key]).join(', ')}): recover first`);
    for (const key of KEYS) if (inherited[key]) recovering.add(key);
    start(true);
  } else {
    start(false);
  }

  return {
    send(commands) {
      if (!child || phase !== 'ready') return 0;
      return write(commands);
    },
    onReport(cb) {
      reportListeners.add(cb);
      return () => reportListeners.delete(cb);
    },
    onStatus(cb) {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    status,
    releaseAll,
    dispose() {
      if (phase === 'disposed') return Promise.resolve();
      const last = child;
      stopWatch();
      phase = 'disposed';
      child = null;
      answerWaiting(Number.POSITIVE_INFINITY, false);
      announce();
      if (!last) return Promise.resolve();
      // The end of its stdin is the helper's order to release what it holds and leave. It obeys
      // it even half-started, and would have obeyed it if this line had never run and main had
      // simply died. Its last report is still heard: if it shows everything up, the might-hold
      // file goes; if not, the file stays for the next owner.
      leaving = last;
      return new Promise<void>((resolve) => {
        const timer = setTimer(() => {
          // Only cmd.exe is killed. A helper still there is there because an up is owed (an
          // elevated window is in front), and it is the only thing left that can deliver it.
          log('the injector did not leave when its stdin closed; it stays until what it owes is delivered');
          gone = null;
          leaving = null;
          last.kill();
          resolve();
        }, DISPOSE_WAIT_MS);
        gone = () => {
          gone = null;
          clearTimer(timer);
          resolve();
        };
        last.end();
      });
    }
  };
}
