/*
 * tools/gesture-inject-probe.ts — the gesture injector, run for real and measured.
 *
 * The injector (src/inject/helper.ts, docs/13-GESTURE.md § Contract C, § Safety) is the one
 * process that may touch Windows input. vitest holds its owner and its wire with a fake child;
 * this is the other half: the real helper, started by the real owner
 * (src/main/services/gesture-inject.ts, the same file the app runs), and numbers printed from it.
 *
 *   npm run gesture:inject:spike     the cursor one pixel and back, read with GetCursorPos.
 *   npm run gesture:inject:report    one InjectReport: displays, DPI awareness, elevation, the
 *                                    hook, whether the window under the cursor and the window in
 *                                    front are terminals (said separately: put the cursor over a
 *                                    terminal and run it from another window to see the first);
 *                                    and the helper's coordinate arithmetic checked against
 *                                    `toAbsolute` in a dry run. Injects NOTHING. Add `-- blocked`
 *                                    and click on Task Manager when it says to: it should say BLOCKED.
 *   npm run gesture:inject:corners   the cursor to all four corners of every display, commanded
 *                                    against read back, the worst error in pixels, then back where
 *                                    it started. MOVES THE REAL CURSOR for about two seconds.
 *   npm run gesture:inject:latency   1,000 heartbeats at 60 Hz: write-to-report p50 / p95 / max,
 *                                    and how long the helper takes to start. Injects NOTHING.
 *   npm run gesture:inject:orphan    S1's keystone. A parent "holds" the left button through a
 *                                    helper in DRY RUN and is hard-killed (taskkill /F); the
 *                                    helper's log says how long after main's last line it let go.
 *                                    Five times under Node, five under Electron. Injects NOTHING.
 *                                    Add `direct` to see the route the app must not use, and why.
 *   npm run gesture:inject:clicks    one hundred click cycles, the dead-man, a killed helper and a
 *                                    release with nothing held, all inside a window this probe
 *                                    opens. PRESSES THE REAL MOUSE BUTTONS. It explains itself and
 *                                    stops unless run with `go`. Every press is preceded by a check
 *                                    that the probe's own window is what is under the cursor.
 *   npm run gesture:inject:uipi      THE MEASUREMENT behind the owed up: is a button-up sent while
 *                                    Task Manager is in front really dropped, and does the helper
 *                                    then deliver it? ONE REAL LEFT PRESS, in the probe's window,
 *                                    guarded like `clicks`; it asks for Ctrl+Shift+Esc and then
 *                                    Alt+Tab, and says in one line what it found. Stops unless `go`.
 *
 * RUN THESE FROM A TERMINAL THAT IS NOT ELEVATED. An elevated injector can drive elevated windows,
 * so it never reports "blocked", which hides the very thing S7 exists to report. Every mode says
 * so, plainly, when it finds itself elevated.
 *
 * Exit code 0 means the acceptance bar for that mode was met.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { toAbsolute, type DisplayRect, type InjectReport, type OsCommand, type VirtualDesktop } from '@shared/os-command.js';
import { encodeBatch, type WireReport } from '../src/inject/wire.js';
import { createGestureInjector, helperRecipe, writeHelperScript, type GestureInjector, type SpawnRoute } from '../src/main/services/gesture-inject.js';

const REPO = resolve(__dirname, '..');
const ELECTRON = join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const MODES = ['spike', 'report', 'corners', 'latency', 'orphan', 'clicks', 'uipi'] as const;
const words = process.argv.slice(2).map((a) => a.replace(/^--/, ''));
const mode = MODES.find((m) => words.includes(m));

const say = (line = ''): void => console.log(line);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const fmt = (p: { x: number; y: number }): string => `(${p.x}, ${p.y})`;
const AWARENESS: Record<number, string> = { [-1]: 'INVALID', 0: 'UNAWARE', 1: 'SYSTEM AWARE', 2: 'PER-MONITOR AWARE' };
const scratch = (): string => mkdtempSync(join(tmpdir(), 'skynetos-inject-'));

/* ────────────────────────── the injector, as the app owns it ────────────────────────── */

interface Seen {
  report: InjectReport;
  seq: number;
  at: number;
  /** The helper's own line: what is owed, why it reported, and what its hook has counted. */
  detail: WireReport;
}

interface Session {
  injector: GestureInjector;
  seen: Seen[];
  logs: string[];
  startedAt: number;
  helloAt: number | null;
  /** Resolves true when the helper has said hello and reported once; false when it failed. */
  ready(): Promise<boolean>;
  /** Write one batch and wait for the report that answers it. */
  send(commands: OsCommand[], ms?: number): Promise<Seen>;
  last(): Seen;
}

function open(options: { dryRunLog?: string; route?: SpawnRoute } = {}): Session {
  const seen: Seen[] = [];
  const logs: string[] = [];
  let waiters: (() => void)[] = [];
  const wake = (): void => {
    const all = waiters;
    waiters = [];
    for (const w of all) w();
  };
  const startedAt = performance.now();
  const injector = createGestureInjector({ scriptDir: scratch(), ...options, log: (line) => logs.push(line) });
  const session: Session = {
    injector,
    seen,
    logs,
    startedAt,
    helloAt: null,
    async ready() {
      const deadline = performance.now() + 20_000;
      for (;;) {
        const phase = injector.status().phase;
        if (phase === 'ready' && seen.length) return true;
        if (phase === 'failed' || performance.now() > deadline) {
          say(`THE INJECTOR DID NOT START: ${injector.status().error ?? 'no hello in 20 s'}`);
          for (const line of logs) say(`  ${line}`);
          return false;
        }
        await new Promise<void>((done) => {
          waiters.push(done);
          setTimeout(done, 100);
        });
      }
    },
    async send(commands, ms = 2000) {
      const seq = injector.send(commands);
      if (!seq) throw new Error(`the injector took nothing (${injector.status().phase}): ${injector.status().error ?? ''}`);
      const deadline = performance.now() + ms;
      for (;;) {
        const hit = seen.find((s) => s.seq >= seq);
        if (hit) return hit;
        if (performance.now() > deadline) throw new Error(`no report for batch ${seq} in ${ms} ms`);
        await new Promise<void>((done) => {
          waiters.push(done);
          setTimeout(done, 50);
        });
      }
    },
    last() {
      const s = seen[seen.length - 1];
      if (!s) throw new Error('no report yet');
      return s;
    }
  };
  injector.onReport((report, seq, detail) => {
    seen.push({ report, seq, at: performance.now(), detail });
    wake();
  });
  injector.onStatus((status) => {
    if (status.phase === 'ready' && session.helloAt === null) session.helloAt = performance.now();
    wake();
  });
  return session;
}

/** Said by every mode: what an elevated shell does to these readings. */
function elevationWarning(session: Session): void {
  if (!session.injector.status().info?.elevated) return;
  say('');
  say('  ************************************************************************************');
  say('  WARNING: THIS PROBE IS RUNNING ELEVATED (the terminal was opened as administrator).');
  say('  An elevated injector can drive elevated windows, so "blocked" is not reported for them');
  say('  here and Windows does not drop its input. Cursor movement, timing and release readings');
  say('  are still true. For the blocked check and for `clicks`, use an ordinary terminal.');
  say('  ************************************************************************************');
  say('');
}

function printDesk(desktop: VirtualDesktop): void {
  say(`virtual desktop   ${desktop.width} x ${desktop.height} at (${desktop.x}, ${desktop.y})   [GetSystemMetrics 76..79]`);
  desktop.displays.forEach((m, i) => say(`display ${i + 1}         ${m.width} x ${m.height} at (${m.x}, ${m.y})${m.primary ? '   primary' : ''}${m.height > m.width ? '   portrait' : ''}`));
}

/* ────────────────────────── spike ────────────────────────── */

async function spike(): Promise<number> {
  say('SPIKE: the cursor one pixel and back, through the real helper. Movement only.');
  const s = open();
  try {
    if (!(await s.ready())) return 1;
    elevationWarning(s);
    const before = s.last();
    const first = before.report;
    const start = { ...first.cursor };
    const d = first.desktop;
    const step = start.x + 1 <= d.x + d.width - 1 ? 1 : -1;
    const target = { x: start.x + step, y: start.y };
    const out = await s.send([{ op: 'move', ...target }]);
    await sleep(30);
    const settled = s.last().report.cursor;
    const back = await s.send([{ op: 'move', ...start }]);
    await sleep(150);
    // S4: our own two moves must be counted as injected, whatever a hand is doing meanwhile.
    const after = s.last();
    const ours = after.detail.movesInjected - before.detail.movesInjected;
    const moves = after.detail.movesByHand - before.detail.movesByHand;
    const presses = after.detail.clicksByHand - before.detail.clicksByHand;
    const wheels = after.detail.wheelsByHand - before.detail.wheelsByHand;
    const stamped = after.report.physicalAt !== first.physicalAt;
    // A button coming UP stamps the time too and is in none of the three counts, so a stamp
    // with no count is possible; a count with no stamp is not.
    const hookRight = ours >= 2 && (stamped || moves + presses + wheels === 0);
    say(`the mouse hook saw      ${ours} move(s) with the injected flag (we sent 2); from a hand: ${moves} move(s), ${presses} press(es), ${wheels} wheel turn(s); physicalAt ${stamped ? 'changed' : 'did not change'}`);
    say(`                        ${hookRight ? 'our moves are told from a hand\'s, and physicalAt follows the hand only' : 'THE HOOK IS NOT TELLING OUR MOVES FROM A HAND\'S'}`);
    say(`cursor started at       ${fmt(start)}   [GetCursorPos]`);
    say(`commanded               ${fmt(target)}   SendInput(MOVE | ABSOLUTE | VIRTUALDESK) as ${JSON.stringify(toAbsolute(target.x, target.y, d))}`);
    say(`read back in the same report  ${fmt(out.report.cursor)};  30 ms later ${fmt(settled)}`);
    say(`commanded back          ${fmt(start)};  read back ${fmt(back.report.cursor)}`);
    say(`SendInput calls accepted ${back.report.sent}, refused ${back.report.failed}`);
    const moved = out.report.cursor.x === target.x && out.report.cursor.y === target.y;
    const restored = back.report.cursor.x === start.x && back.report.cursor.y === start.y;
    say(`moved one pixel: ${moved ? 'YES' : 'NO'}   read-back is immediate: ${moved ? 'YES' : settled.x === target.x ? 'NO (it took a moment)' : 'NO'}   restored: ${restored ? 'YES' : 'NO'}`);
    const ok = moved && restored && hookRight && back.report.failed === 0 && back.report.sent === 2;
    say(ok ? 'SPIKE PASSED' : 'SPIKE FAILED');
    return ok ? 0 : 1;
  } finally {
    await s.injector.dispose();
  }
}

/* ────────────────────────── report ────────────────────────── */

/** A spread of pixels across (and a little outside) a desktop: every display corner, then a lattice. */
function parityPoints(desktop: VirtualDesktop): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  for (const m of desktop.displays) {
    for (const x of [m.x, m.x + 1, m.x + m.width - 2, m.x + m.width - 1]) for (const y of [m.y, m.y + 1, m.y + m.height - 2, m.y + m.height - 1]) points.push({ x, y });
  }
  for (let i = 0; i <= 40; i++) {
    for (let j = 0; j <= 12; j++) {
      points.push({ x: desktop.x - 3 + Math.round((i * (desktop.width + 5)) / 40), y: desktop.y - 3 + Math.round((j * (desktop.height + 5)) / 12) });
    }
  }
  return points;
}

/** The helper's own arithmetic against `toAbsolute`, in a dry run: it logs what it WOULD send. */
async function parity(desktop: VirtualDesktop): Promise<{ checked: number; wrong: string[] }> {
  const dryRunLog = join(scratch(), 'parity.log');
  const s = open({ dryRunLog });
  try {
    if (!(await s.ready())) return { checked: 0, wrong: ['the dry-run helper did not start'] };
    const points = parityPoints(desktop);
    for (let i = 0; i < points.length; i += 40) await s.send(points.slice(i, i + 40).map((p) => ({ op: 'move', ...p }) as OsCommand));
    const lines = readFileSync(dryRunLog, 'utf8').split('\n').map((line) => /move (-?\d+) (-?\d+) as (\d+) (\d+)/.exec(line)).filter((m): m is RegExpExecArray => m !== null);
    const wrong: string[] = [];
    for (const [i, p] of points.entries()) {
      const m = lines[i];
      const want = toAbsolute(p.x, p.y, desktop);
      if (!m || Number(m[1]) !== p.x || Number(m[2]) !== p.y || Number(m[3]) !== want.nx || Number(m[4]) !== want.ny) wrong.push(`${fmt(p)}: toAbsolute ${want.nx},${want.ny}; helper ${m ? `${m[3]},${m[4]}` : 'nothing'}`);
    }
    return { checked: points.length, wrong };
  } finally {
    await s.injector.dispose();
  }
}

async function report(): Promise<number> {
  say('REPORT: one InjectReport from the real helper. Nothing is injected.');
  const s = open();
  try {
    if (!(await s.ready())) return 1;
    elevationWarning(s);
    const info = s.injector.status().info;
    if (!info) return 1;
    const first = s.last();
    const r = first.report;
    say(`helper            pid ${info.pid}, wire ${info.wire}, sizeof(INPUT) ${info.inputSize}${info.dry ? ', DRY RUN' : ''}`);
    say(`DPI awareness     at start ${info.dpiBefore} (${AWARENESS[info.dpiBefore] ?? '?'}); after SetProcessDpiAwarenessContext(-4): ${info.dpiAfter} (${AWARENESS[info.dpiAfter] ?? '?'})`);
    say(`mouse hook        ${info.hook ? 'installed (WH_MOUSE_LL, observing only)' : 'NOT INSTALLED: physicalAt will never be set'}`);
    printDesk(r.desktop);
    say(`cursor            ${fmt(r.cursor)}   [GetCursorPos]`);
    say(`held              left ${r.held.left}, right ${r.held.right}, ctrl ${r.held.ctrl}`);
    say(`physicalAt        ${r.physicalAt === null ? 'null (no move, press or wheel turn without the injected flag since it started)' : `${new Date(r.physicalAt).toISOString()} (${Date.now() - r.physicalAt} ms ago)`}`);
    say(`injector elevated ${info.elevated}${info.elevated ? '   (its own integrity level is High or above)' : ''}`);
    // S7. Two windows are judged, by the integrity level of the process that owns each: in front, and under the cursor.
    say(`blocked           ${r.blocked ? 'BLOCKED: the window in front or the window under the cursor runs above the injector (or would not say its level); Windows would drop injected input, and a press is refused' : info.elevated ? 'not blocked (and this says little: the injector is elevated, so almost nothing is above it)' : 'not blocked: neither the window in front nor the window under the cursor is above the injector'}`);
    // S6. Two windows are judged, by window class: the one a press would land in, and the one in front.
    say(`terminal check    window under the cursor ${first.detail.consoleUnder ? 'IS a terminal' : 'is not a terminal'}   [WindowFromPoint at ${fmt(r.cursor)}, its root window]`);
    say(`                  window in front ${first.detail.consoleFront ? 'IS a terminal' : 'is not a terminal'}   [GetForegroundWindow]`);
    say(`                  ${r.console ? `right click is WITHHELD: the window ${[first.detail.consoleUnder ? 'under the cursor' : '', first.detail.consoleFront ? 'in front' : ''].filter(Boolean).join(' and the window ')} is a terminal, and a right click pastes there` : 'right click is allowed: neither the window under the cursor nor the window in front is a terminal'}`);
    say('                  (judged by window class only: a terminal inside VS Code or another Electron app has that app\'s class and is NOT seen)');
    say(`held / owed       left ${r.held.left}, right ${r.held.right}, ctrl ${r.held.ctrl} / owed left ${first.detail.owed.left}, right ${first.detail.owed.right}, ctrl ${first.detail.owed.ctrl}`);
    if (words.includes('blocked')) {
      // The window in front while this command is typed is the terminal, so the check has to wait
      // for a click somewhere else.
      say('');
      say('  >>> THE BLOCKED CHECK: click on Task Manager NOW and leave it in front. Watching for 10 seconds...');
      let sawBlocked = false;
      for (let i = 0; i < 100 && !sawBlocked; i++) {
        await sleep(100);
        sawBlocked = s.last().report.blocked;
      }
      say(sawBlocked ? '  >>> BLOCKED: the injector saw a window above its own integrity level in front or under the cursor, as it should.' : `  >>> NOT BLOCKED in 10 seconds${info.elevated ? ': and it will not be from here, because this terminal is elevated and Task Manager is not above it. Use an ordinary one.' : ': either Task Manager was not clicked, or S7 is not working.'}`);
      say('');
    } else {
      say(`  To check "blocked": open Task Manager, run  npm run gesture:inject:report -- blocked  ${info.elevated ? 'FROM AN ORDINARY (NOT ADMINISTRATOR) TERMINAL' : 'from this terminal'}, and click on Task Manager when it says to: it should say BLOCKED.`);
    }
    say(`sent / failed     ${r.sent} / ${r.failed}`);
    const from = performance.now();
    await sleep(1000);
    const perSecond = s.seen.filter((x) => x.at >= from).length;
    say(`idle reports      ${perSecond} in one second (the contract says at least 10)`);
    const now = s.last();
    const after = now.report;
    say(`physicalAt now    ${after.physicalAt === null ? 'null' : `${Date.now() - after.physicalAt} ms ago`}   (move, click or scroll the real mouse while this runs and it follows)`);
    say(`the hook has seen ${now.detail.movesInjected} injected move(s); from a hand: ${now.detail.movesByHand} move(s), ${now.detail.clicksByHand} button press(es), ${now.detail.wheelsByHand} wheel turn(s)`);
    const p = await parity(r.desktop);
    say(`coordinate parity ${p.checked} pixels through the helper in a dry run against toAbsolute: ${p.wrong.length ? `${p.wrong.length} DIFFER` : 'all identical'}`);
    for (const line of p.wrong.slice(0, 5)) say(`  ${line}`);
    say('raw:');
    say(JSON.stringify(r));
    const ok = info.dpiAfter === 2 && info.inputSize === 40 && info.hook && r.desktop.displays.length > 0 && perSecond >= 10 && r.sent === 0 && p.checked > 0 && p.wrong.length === 0;
    say(ok ? 'REPORT OK' : 'REPORT NOT OK (see the lines above)');
    return ok ? 0 : 1;
  } finally {
    await s.injector.dispose();
  }
}

/* ────────────────────────── corners ────────────────────────── */

const CORNERS: [string, (d: DisplayRect) => { x: number; y: number }][] = [
  ['top-left', (d) => ({ x: d.x, y: d.y })],
  ['top-right', (d) => ({ x: d.x + d.width - 1, y: d.y })],
  ['bottom-left', (d) => ({ x: d.x, y: d.y + d.height - 1 })],
  ['bottom-right', (d) => ({ x: d.x + d.width - 1, y: d.y + d.height - 1 })]
];

async function corners(): Promise<number> {
  say('CORNERS: the cursor to every corner of every display, read back from Windows. Movement only.');
  const s = open();
  let start: { x: number; y: number } | null = null;
  try {
    if (!(await s.ready())) return 1;
    elevationWarning(s);
    const first = s.last().report;
    start = { ...first.cursor };
    printDesk(first.desktop);
    say(`cursor starts at ${fmt(start)}; it will be put back`);
    say('');
    say('display  corner         commanded          read back          error (x, y)');
    let worst = 0;
    const handBefore = first.physicalAt;
    for (const [i, d] of first.desktop.displays.entries()) {
      for (const [name, at] of CORNERS) {
        const want = at(d);
        const got = (await s.send([{ op: 'move', ...want }])).report;
        const ex = got.cursor.x - want.x;
        const ey = got.cursor.y - want.y;
        worst = Math.max(worst, Math.abs(ex), Math.abs(ey));
        say(`${String(i + 1).padEnd(8)} ${name.padEnd(14)} ${fmt(want).padEnd(18)} ${fmt(got.cursor).padEnd(18)} ${ex}, ${ey}`);
        await sleep(140);
      }
    }
    const end = s.last().report;
    say('');
    say(`worst error: ${worst} px   (acceptance: every corner within 1 px)`);
    say(`SendInput calls accepted ${end.sent}, refused ${end.failed}`);
    if (end.physicalAt !== handBefore) say('NOTE: the real mouse moved during the sweep (physicalAt changed). A corner read while a hand was on it is not a fair reading.');
    return worst <= 1 && end.failed === 0 ? 0 : 1;
  } finally {
    if (start && s.injector.status().phase === 'ready') {
      const back = await s.send([{ op: 'move', ...start }]).catch(() => null);
      say(back ? `cursor restored to ${fmt(back.report.cursor)} (it started at ${fmt(start)})` : 'THE CURSOR WAS NOT RESTORED');
    }
    await s.injector.dispose();
  }
}

/* ────────────────────────── latency ────────────────────────── */

const pct = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? Number.NaN;

async function latency(): Promise<number> {
  say('LATENCY: 1,000 heartbeat batches at 60 Hz through the real helper. Nothing is injected.');
  const s = open();
  try {
    if (!(await s.ready())) return 1;
    elevationWarning(s);
    const first = s.seen[0];
    say(`startup           spawn to hello ${((s.helloAt ?? Number.NaN) - s.startedAt).toFixed(0)} ms; spawn to first report ${((first?.at ?? Number.NaN) - s.startedAt).toFixed(0)} ms   (PowerShell start + C# compile)`);
    const sentAt = new Map<number, number>();
    const took: number[] = [];
    const off = s.injector.onReport((_report, seq) => {
      const at = sentAt.get(seq);
      if (at === undefined) return;
      sentAt.delete(seq);
      took.push(performance.now() - at);
    });
    const began = performance.now();
    await new Promise<void>((done) => {
      let n = 0;
      const tick = (): void => {
        const seq = s.injector.send([{ op: 'heartbeat' }]);
        if (seq) sentAt.set(seq, performance.now());
        n += 1;
        if (n >= 1000) return done();
        // Aim at the schedule, not at the last tick, so the rate is 60 Hz on average.
        setTimeout(tick, Math.max(0, began + (n * 1000) / 60 - performance.now()));
      };
      tick();
    });
    await sleep(300);
    off();
    const seconds = (performance.now() - began - 300) / 1000;
    const sorted = [...took].sort((a, b) => a - b);
    const end = s.last().report;
    say(`sent              1000 batches in ${seconds.toFixed(1)} s (${(1000 / seconds).toFixed(1)} Hz); answered ${took.length}; unanswered ${sentAt.size}`);
    say(`write to report   p50 ${pct(sorted, 50).toFixed(2)} ms   p95 ${pct(sorted, 95).toFixed(2)} ms   p99 ${pct(sorted, 99).toFixed(2)} ms   max ${(sorted[sorted.length - 1] ?? Number.NaN).toFixed(2)} ms`);
    say(`SendInput calls   accepted ${end.sent}, refused ${end.failed}   (heartbeats inject nothing: both stay 0)`);
    const ok = took.length === 1000 && end.sent === 0 && pct(sorted, 95) < 4;
    say(ok ? 'LATENCY OK (p95 under the 4 ms the injection allocation allows)' : 'LATENCY NOT OK');
    return ok ? 0 : 1;
  } finally {
    await s.injector.dispose();
  }
}

/* ────────────────────────── orphan ────────────────────────── */

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

interface OrphanRun {
  parent: 'node' | 'electron';
  released: string | null;
  sinceLastLineMs: number | null;
  /** The release's wall-clock time less the moment taskkill was launched (taskkill itself takes `taskkillMs`). */
  afterKillLaunchedMs: number | null;
  taskkillMs: number | null;
  helperGone: boolean;
  note: string;
}

async function orphanOnce(parent: 'node' | 'electron', route: SpawnRoute): Promise<OrphanRun> {
  const dir = scratch();
  const dryRunLog = join(dir, 'dry.log');
  const status = join(dir, 'status.json');
  const kitFile = join(dir, 'kit.json');
  const MARK = 987654321;
  const kit = {
    ...helperRecipe(writeHelperScript(dir), { dryRunLog, route }),
    hold: encodeBatch(1, [{ op: 'button', button: 'left', down: true }]).text,
    beat: encodeBatch(MARK, [{ op: 'heartbeat' }]).text.replaceAll(String(MARK), '{seq}'),
    beatEveryMs: 5,
    status
  };
  writeFileSync(kitFile, JSON.stringify(kit));
  const proc = spawn(parent === 'node' ? process.execPath : ELECTRON, [join(REPO, 'tools', 'gesture-inject-parent.mjs'), kitFile], { stdio: 'ignore', windowsHide: true });
  const run: OrphanRun = { parent, released: null, sinceLastLineMs: null, afterKillLaunchedMs: null, taskkillMs: null, helperGone: false, note: '' };
  let ids: { parent: number; helper: number; failed?: string } | null = null;
  for (let i = 0; i < 300 && !ids; i++) {
    await sleep(50);
    if (existsSync(status)) {
      try { ids = JSON.parse(readFileSync(status, 'utf8')); } catch { /* being written */ }
    }
  }
  if (!ids || ids.failed) {
    proc.kill();
    run.note = ids?.failed ?? 'the parent never reported ready';
    return run;
  }
  const held = existsSync(dryRunLog) && /left down/.test(readFileSync(dryRunLog, 'utf8'));
  if (!held) run.note = 'the hold was never carried out; ';
  await sleep(300);
  // The parent only. Not /T: the helper must be left to find out by itself.
  const killLaunched = Date.now();
  execFileSync('taskkill', ['/F', '/PID', String(ids.parent)], { stdio: 'ignore' });
  run.taskkillMs = Date.now() - killLaunched;
  for (let i = 0; i < 150; i++) {
    await sleep(10);
    const hit = /^(\d+) ([\d.]+) left up \((\w+)\)/m.exec(existsSync(dryRunLog) ? readFileSync(dryRunLog, 'utf8') : '');
    if (hit) {
      // Two clocks (the helper's and this probe's, both the system's): good to a tick, about 16 ms.
      run.afterKillLaunchedMs = Number(hit[1]) - killLaunched;
      run.sinceLastLineMs = Number(hit[2]);
      run.released = hit[3] ?? null;
      break;
    }
  }
  await sleep(200);
  run.helperGone = !alive(ids.helper);
  if (!run.helperGone) {
    run.note += 'the helper was still running 1.7 s later and was killed by the probe';
    try { process.kill(ids.helper); } catch { /* gone meanwhile */ }
  } else if (run.released === null) run.note += 'THE HELPER DIED WITH ITS PARENT BEFORE IT RELEASED';
  return run;
}

async function orphan(): Promise<number> {
  const route: SpawnRoute = words.includes('direct') ? 'direct' : 'launcher';
  say(`ORPHAN: a parent holding the left button (DRY RUN: nothing is pressed) is hard-killed. Does the helper let go?`);
  say(`  spawn route: ${route}${route === 'launcher' ? ' (what the app uses)' : ' (NOT what the app uses; shown for comparison)'}   command: ${JSON.stringify(helperRecipe('<script>', { route }))}`);
  say('  "after last line" is on the helper\'s own clock: the time from the last heartbeat it read (the parent sends one');
  say('  every 5 ms) to the release, so it includes up to one heartbeat gap. "after taskkill launched" is across two');
  say('  clocks, and includes however long taskkill.exe took to start and kill (the last column).');
  say('');
  say('run  parent    released by   ms after last line   ms after taskkill launched   taskkill took   helper exited   note');
  const runs: OrphanRun[] = [];
  const cell = (v: number | null, digits: number, width: number): string => (v === null ? '-' : v.toFixed(digits)).padEnd(width);
  for (const parent of ['node', 'electron'] as const) {
    for (let i = 1; i <= 5; i++) {
      const r = await orphanOnce(parent, route);
      runs.push(r);
      say(`${String(i).padEnd(4)} ${parent.padEnd(9)} ${(r.released ?? 'NOT RELEASED').padEnd(13)} ${cell(r.sinceLastLineMs, 2, 20)} ${cell(r.afterKillLaunchedMs, 0, 27)} ${cell(r.taskkillMs, 0, 15)} ${(r.helperGone ? 'yes' : 'NO').padEnd(15)} ${r.note}`);
    }
  }
  const times = runs.flatMap((r) => (r.sinceLastLineMs === null ? [] : [r.sinceLastLineMs]));
  const released = runs.filter((r) => r.released !== null).length;
  say('');
  say(`released in ${released} of ${runs.length} runs${times.length ? `; slowest ${Math.max(...times).toFixed(2)} ms, fastest ${Math.min(...times).toFixed(2)} ms after main's last line` : ''}`);
  const ok = released === runs.length && runs.every((r) => r.helperGone && r.released === 'eof') && Math.max(...times) < 250;
  say(ok ? 'ORPHAN PASSED: every hard kill ended with the button released by the end of stdin, and the helper gone' : 'ORPHAN FAILED');
  return ok ? 0 : 1;
}

/* ────────────────────────── the probe's own window, and the guard ────────────────────────── */

interface PageState {
  log: { k: 'down' | 'up'; b: 'L' | 'R' | 'other'; t: number }[];
  moves: number;
  /** `MouseEvent.buttons` of the last mouse move the page received (bit 0: Windows says left is down), and when. */
  buttons: number;
  moveAt: number;
  contextmenu: number;
  /** The page's content rectangle in the physical pixels the injector speaks. */
  rect: { x: number; y: number; width: number; height: number };
  visible: boolean;
}

/** The probe's own window, hosted by Electron (tools/gesture-inject-window.mjs), asked over Node IPC. */
function openWindow(hidden: boolean): { proc: ChildProcess; ask(): Promise<PageState>; close(): void } {
  const proc = spawn(ELECTRON, [join(REPO, 'tools', 'gesture-inject-window.mjs'), ...(hidden ? ['--hidden'] : [])], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  let pending: ((state: PageState) => void)[] = [];
  proc.on('message', (m) => {
    const all = pending;
    pending = [];
    for (const p of all) p(m as PageState);
  });
  return {
    proc,
    ask: () =>
      new Promise<PageState>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('the probe window did not answer')), 3000);
        pending.push((state) => {
          clearTimeout(timer);
          res(state);
        });
        proc.send('state');
      }),
    close: () => {
      try { proc.send('quit'); } catch { /* already gone */ }
      setTimeout(() => proc.kill(), 500).unref();
    }
  };
}

type ProbeWindow = ReturnType<typeof openWindow>;

/**
 * THE GUARD, shared by every mode that presses a button. Before any press: move onto the page,
 * and refuse unless (a) Windows says the cursor is inside this window's content, (b) the page
 * itself received that move, which is only true if this window is what is under the cursor, (c)
 * no hand has touched the real mouse since `handsOff()` was last called, and (d) the window in
 * front is not blocked. Any refusal is thrown, and every caller ends released.
 */
function makeGuard(w: ProbeWindow, s: Session): { aim(): Promise<InjectReport>; handsOff(): void; untouched(): boolean } {
  let hand: number | null = null;
  let nudge = 0;
  return {
    /** From now on, any touch of the real mouse is a reason to stop. */
    handsOff() {
      hand = s.last().report.physicalAt;
    },
    untouched: () => s.last().report.physicalAt === hand,
    async aim() {
      const before = await w.ask();
      if (!before.visible) throw new Error('the probe window is not visible: not pressing');
      const c = before.rect;
      nudge = nudge === 0 ? 3 : 0;
      const r = (await s.send([{ op: 'move', x: Math.round(c.x + c.width / 2) + nudge, y: Math.round(c.y + c.height / 2) }])).report;
      const inside = r.cursor.x > c.x + 8 && r.cursor.x < c.x + c.width - 8 && r.cursor.y > c.y + 8 && r.cursor.y < c.y + c.height - 8;
      if (!inside) throw new Error(`the cursor is at ${fmt(r.cursor)}, outside the probe window: not pressing`);
      if (r.physicalAt !== hand) throw new Error('the real mouse was touched: not pressing');
      if (r.blocked) throw new Error('the window in front or under the cursor runs above the injector: not pressing');
      for (let i = 0; i < 20; i++) {
        if ((await w.ask()).moves > before.moves) return r;
        await sleep(10);
      }
      throw new Error('the probe page did not receive the move, so something else is under the cursor: not pressing');
    }
  };
}

/* ────────────────────────── uipi ────────────────────────── */

/**
 * THE MEASUREMENT behind the "owed up" rule. Microsoft says SendInput succeeds even when UIPI
 * drops the event, and nothing reports it. Is that so on this Windows build, for a button-up sent
 * while Task Manager is in front; and if it is, does the helper's owed up then release the button?
 *
 * It presses the left button once, inside the probe's own window, and never anywhere else. The
 * person's part is two key presses and no mouse: Ctrl+Shift+Esc, then Alt+Tab.
 */
async function uipi(): Promise<number> {
  say('UIPI: is an up sent while Task Manager is in front really dropped by Windows, and does the owed up then deliver it?');
  say('  One left press, inside a window this probe opens (guarded exactly like `clicks`). You will be');
  say('  asked for two key presses: Ctrl+Shift+Esc, then Alt+Tab. Do not touch the mouse at any point.');
  if (!words.includes('go')) {
    say('');
    say('  THIS PRESSES THE REAL LEFT MOUSE BUTTON. Nothing was sent. To run it, from a terminal that is NOT elevated:');
    say('    npm run gesture:inject:uipi -- go');
    return 2;
  }

  const w = openWindow(false);
  const s = open();
  const guard = makeGuard(w, s);
  let start: { x: number; y: number } | null = null;
  let beat: ReturnType<typeof setInterval> | null = null;
  let finished = false;
  const stopBeat = (): void => {
    if (beat) clearInterval(beat);
    beat = null;
  };
  /** Every way out goes through here. The end of the helper's stdin releases what it holds (and it stays until an owed up is delivered). */
  const finish = async (): Promise<void> => {
    if (finished) return;
    finished = true;
    stopBeat();
    if (s.injector.status().phase === 'ready') {
      await s.injector.releaseAll('quit');
      if (start) await s.send([{ op: 'move', ...start }]).catch(() => null);
      const end = s.last();
      say(`released; the injector reports held = ${JSON.stringify(end.report.held)}, owed = ${JSON.stringify(end.detail.owed)}`);
    }
    await s.injector.dispose();
    w.close();
  };
  process.once('SIGINT', () => {
    say('Ctrl+C: letting go.');
    void finish().then(() => process.exit(130));
  });
  /** Wait, up to a minute, for the helper to report the foreground as elevated (or not). */
  const waitBlocked = async (want: boolean): Promise<boolean> => {
    for (let i = 0; i < 600; i++) {
      if (s.last().report.blocked === want) return true;
      await sleep(100);
    }
    return false;
  };
  const leftEvents = async (mark: number): Promise<PageState['log']> => (await w.ask()).log.slice(mark).filter((e) => e.b === 'L');

  try {
    if (!(await s.ready())) return 1;
    if (s.injector.status().info?.elevated) {
      say('');
      say('  THIS TERMINAL IS ELEVATED. An elevated injector is never blocked, so there is nothing to measure.');
      say('  Open an ordinary terminal (not "Run as administrator") and run it there.');
      return 2;
    }
    await sleep(600);
    start = { ...s.last().report.cursor };
    guard.handsOff();

    // 1. Press, inside our own window, and keep main "alive" so the dead-man stays out of it.
    await guard.aim();
    const mark = (await w.ask()).log.length;
    const pressed = (await s.send([{ op: 'button', button: 'left', down: true }])).report;
    if (!pressed.held.left) throw new Error('the injector does not report the button held');
    beat = setInterval(() => void s.injector.send([{ op: 'heartbeat' }]), 50);
    await sleep(150);
    if (!(await leftEvents(mark)).some((e) => e.k === 'down')) throw new Error('the probe page did not receive the press: stopping');
    say('');
    say('  The left button is down, inside the probe window.');
    say('  >>> NOW PRESS  Ctrl+Shift+Esc  (Task Manager comes to the front). Do not touch the mouse. Waiting up to a minute...');
    if (!(await waitBlocked(true))) throw new Error('no elevated window came to the front in a minute');
    if (!guard.untouched()) throw new Error('the real mouse was touched: the reading would mean nothing');

    // 2. Task Manager is in front. Let go, and see what the helper makes of it.
    stopBeat();
    const sentBefore = s.last().detail.owedSent;
    const releasedAt = Date.now();
    const booked = await s.send([{ op: 'release', reason: 'paused' }]);
    say('');
    say(`  Task Manager is in front (blocked = ${booked.report.blocked}). \`release\` was sent.`);
    say(`  the helper booked: held left = ${booked.report.held.left}, owed left = ${booked.detail.owed.left}   ${booked.report.held.left && booked.detail.owed.left ? '(not believed released: as it should be)' : '(BOOKED AS RELEASED while an elevated window was in front)'}`);
    // Did the up reach our window anyway? And what does Windows say is held, as a move arrives?
    await sleep(400);
    const movesBefore = (await w.ask()).moves;
    const c = (await w.ask()).rect;
    for (const dx of [5, 0]) await s.send([{ op: 'move', x: Math.round(c.x + c.width / 2) + dx, y: Math.round(c.y + c.height / 2) }]);
    await sleep(150);
    const behind = await w.ask();
    const upBehind = (await leftEvents(mark)).find((e) => e.k === 'up') ?? null;
    const movesBehind = behind.moves - movesBefore;
    say(`  the page, with Task Manager in front: ${upBehind ? `received the button-up ${upBehind.t - releasedAt} ms after the release` : 'received NO button-up'}; ${movesBehind ? `${movesBehind} injected move(s) arrived, and Windows said left was ${behind.buttons & 1 ? 'DOWN' : 'up'} as they did` : 'no injected move arrived either'}`);

    say('');
    say('  >>> NOW PRESS  Alt+Tab  to come back to the probe window. Do not touch the mouse. Waiting up to a minute...');
    if (!(await waitBlocked(false))) throw new Error('the elevated window stayed in front for a minute');
    const unblockedAt = Date.now();

    // 3. A normal window is in front again. The owed up is delivered if Windows still says down.
    let settled = s.last();
    for (let i = 0; i < 60 && (settled.report.held.left || settled.detail.owed.left); i++) {
      await sleep(50);
      settled = s.last();
    }
    const resent = settled.detail.owedSent - sentBefore;
    await s.send([{ op: 'move', x: Math.round(c.x + c.width / 2) + 2, y: Math.round(c.y + c.height / 2) }]);
    await sleep(150);
    const after = await w.ask();
    const ups = (await leftEvents(mark)).filter((e) => e.k === 'up');
    const untouched = guard.untouched();
    say('');
    say(`  A normal window is in front again (${Date.now() - unblockedAt} ms ago).`);
    say(`  (a) at that moment Windows ${resent > 0 ? 'STILL HAD THE BUTTON DOWN (GetAsyncKeyState): the helper sent the owed up' : 'already had the button up (GetAsyncKeyState): nothing more was sent'}; owed ups sent again: ${resent}`);
    say(`  (b) now: the helper reports held left = ${settled.report.held.left}, owed left = ${settled.detail.owed.left}; the page has received ${ups.length} button-up(s)${ups[0] ? `, the first ${ups[0].t - releasedAt} ms after the release` : ''}; on an injected move Windows says left is ${after.buttons & 1 ? 'DOWN' : 'up'}`);
    if (!untouched) say('  NOTE: the real mouse was touched during the measurement. A physical click releases the button by itself; run it again, hands off.');
    say('');
    const up = !settled.report.held.left && !settled.detail.owed.left && (after.buttons & 1) === 0;
    if (!up) say('  THE BUTTON IS NOT KNOWN TO BE UP. Click the real mouse once.');
    else if (resent > 0) say('  FOUND: Windows dropped the up while Task Manager was in front: the fix is what released it.');
    else say('  FOUND: Windows delivered the up even then: the hazard does not occur on this build; the fix is belt and braces.');
    return up && untouched ? 0 : 1;
  } catch (err) {
    say(`STOPPED: ${(err as Error).message}`);
    return 1;
  } finally {
    await finish();
  }
}

/* ────────────────────────── clicks ────────────────────────── */

async function clicks(): Promise<number> {
  say('CLICKS: one hundred click cycles, the dead-man, a killed helper, and a release with nothing held.');
  say('  Every press happens inside a window this probe opens, and only after the probe has seen its');
  say('  own page receive the mouse at that spot. Hands off the mouse and keyboard while it runs (about 25 s).');
  if (words.includes('window-check')) {
    // The window host alone, hidden: proves the plumbing without showing or pressing anything.
    const w = openWindow(true);
    try {
      const state = await w.ask();
      say(`  window host answers: visible ${state.visible}, content ${state.rect.width} x ${state.rect.height} at (${state.rect.x}, ${state.rect.y}), ${state.log.length} button events, ${state.moves} moves`);
      return 0;
    } finally {
      w.close();
    }
  }
  if (!words.includes('go')) {
    say('');
    say('  THIS PRESSES THE REAL MOUSE BUTTONS. Nothing was sent. To run it, from a terminal that is NOT elevated:');
    say('    npm run gesture:inject:clicks -- go');
    return 2;
  }

  const w = openWindow(false);
  const s = open();
  let start: { x: number; y: number } | null = null;
  const guard = makeGuard(w, s);
  const aim = guard.aim;
  const leftSince = async (mark: number, kind: 'down' | 'up'): Promise<PageState['log'][number] | null> => (await w.ask()).log.slice(mark).find((e) => e.k === kind && e.b === 'L') ?? null;

  try {
    if (!(await s.ready())) return 1;
    elevationWarning(s);
    await sleep(600);
    start = { ...s.last().report.cursor };
    guard.handsOff();
    let ok = true;

    // 1. One hundred click cycles: read from the receiving end, not from what was sent.
    const base = (await w.ask()).log.length;
    for (let i = 0; i < 100; i++) {
      await aim();
      const d = (await s.send([{ op: 'button', button: 'left', down: true }])).report;
      if (!d.held.left) throw new Error(`cycle ${i + 1}: the injector does not report the button held`);
      await sleep(15);
      const u = (await s.send([{ op: 'button', button: 'left', down: false }])).report;
      if (u.held.left) throw new Error(`cycle ${i + 1}: the injector still reports the button held`);
      await sleep(15);
    }
    await sleep(200);
    const seen = (await w.ask()).log.slice(base).filter((e) => e.b === 'L');
    const downs = seen.filter((e) => e.k === 'down').length;
    const ups = seen.filter((e) => e.k === 'up').length;
    const ordered = seen.every((e, i) => e.k === (i % 2 === 0 ? 'down' : 'up'));
    say(`1. click cycles: the page received ${downs} downs and ${ups} ups, ${ordered ? 'strictly alternating' : 'OUT OF ORDER'}   (acceptance: 100 and 100, in order)`);
    ok = ok && downs === 100 && ups === 100 && ordered;

    // 2. The dead-man: press, then say nothing at all. The owner sends no heartbeat of its own.
    await aim();
    const mark2 = (await w.ask()).log.length;
    await s.send([{ op: 'button', button: 'left', down: true }]);
    let up2 = null;
    for (let i = 0; i < 100 && !up2; i++) {
      await sleep(10);
      up2 = await leftSince(mark2, 'up');
    }
    const down2 = await leftSince(mark2, 'down');
    const deadman = up2 && down2 ? up2.t - down2.t : null;
    say(`2. dead-man: ${deadman === null ? 'NO button-up within a second' : `the page saw the button come up ${deadman} ms after it went down`}   (the interval is 200 ms; acceptance: within 250)`);
    say(`   the injector now reports left held = ${s.last().report.held.left}`);
    ok = ok && deadman !== null && deadman >= 190 && deadman <= 250;

    // 3. The helper is killed while holding. The owner starts another whose first word is `recover`.
    await aim();
    const mark3 = (await w.ask()).log.length;
    await s.send([{ op: 'button', button: 'left', down: true }]);
    const victim = s.injector.status().info?.pid ?? 0;
    const killedAt = Date.now();
    process.kill(victim);
    let up3 = null;
    for (let i = 0; i < 600 && !up3; i++) {
      await sleep(10);
      up3 = await leftSince(mark3, 'up');
    }
    say(`3. helper killed while holding: ${up3 ? `the button came up ${up3.t - killedAt} ms after the kill, from the replacement's recover (one helper startup)` : 'THE BUTTON NEVER CAME UP'}`);
    say(`   restarts ${s.injector.status().restarts}; might hold now ${JSON.stringify(s.injector.status().mightHold)}`);
    ok = ok && up3 !== null;
    if (!(await s.ready())) return 1;
    await sleep(300);
    guard.handsOff();

    // 4. A release with nothing held must send nothing: no stray button-up, no context menu.
    await aim();
    const before4 = await w.ask();
    await s.send([{ op: 'release', reason: 'paused' }]);
    await sleep(250);
    const after4 = await w.ask();
    const stray = after4.log.slice(before4.log.length);
    say(`4. release with nothing held: the page received ${stray.map((e) => `${e.b}-${e.k}`).join(', ') || 'no button events'}; contextmenu events ${after4.contextmenu - before4.contextmenu}   (acceptance: none, and 0)`);
    ok = ok && stray.length === 0 && after4.contextmenu === before4.contextmenu;

    say(ok ? 'CLICKS PASSED' : 'CLICKS FAILED');
    return ok ? 0 : 1;
  } catch (err) {
    say(`STOPPED: ${(err as Error).message}`);
    return 1;
  } finally {
    if (s.injector.status().phase === 'ready') {
      await s.injector.releaseAll('quit');
      if (start) await s.send([{ op: 'move', ...start }]).catch(() => null);
      say(`released; the injector reports held = ${JSON.stringify(s.last().report.held)}`);
    }
    await s.injector.dispose();
    w.close();
  }
}

/* ────────────────────────── main ────────────────────────── */

async function main(): Promise<void> {
  if (process.platform !== 'win32') {
    say('The injector is Windows only.');
    process.exit(2);
  }
  const watchdog = setTimeout(() => {
    say('WATCHDOG: the probe did not finish in 4 minutes');
    process.exit(3);
  }, 240_000);
  let code = 2;
  try {
    if (mode === 'spike') code = await spike();
    else if (mode === 'report') code = await report();
    else if (mode === 'corners') code = await corners();
    else if (mode === 'latency') code = await latency();
    else if (mode === 'orphan') code = await orphan();
    else if (mode === 'clicks') code = await clicks();
    else if (mode === 'uipi') code = await uipi();
    else say(`usage: vite-node tools/gesture-inject-probe.ts ${MODES.join(' | ')}`);
  } catch (err) {
    say(`THE PROBE THREW: ${(err as Error).stack ?? String(err)}`);
    code = 1;
  }
  clearTimeout(watchdog);
  process.exit(code);
}

void main();
