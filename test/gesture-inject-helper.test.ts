/**
 * The injector helper itself: the real C#, compiled and run, in a DRY RUN with a pretend Windows
 * (docs/13-GESTURE.md § Safety S1; src/inject/helper.ts).
 *
 * The other injector tests read the C# or fake its parent. This one starts it, the way the app
 * does (PowerShell behind cmd.exe, `helperRecipe`), and drives it through every rule that keeps a
 * button from being left down. NOTHING IS EVER SENT TO WINDOWS: `-Dry` replaces the one SendInput
 * call with a line in a log, and that log is what these tests read.
 *
 * Three things those rules turn on cannot be made to happen for real without pressing a button:
 * an elevated window in front (where Windows drops injected input and says it did not), what
 * GetAsyncKeyState answers, and a hand on a physical mouse button. In a dry run, and only then,
 * the helper takes `t` lines that set those three (`pretendLine`), and its pretend button state
 * changes exactly when a real one would: a "sent" event lands unless the pretend elevated window
 * is in front. So the hazard an independent review found is reproduced here, in the compiled
 * class, and the fix is what these tests watch release it:
 *
 *   1. An up sent behind an elevated window is NOT booked as released. It is owed: still held,
 *      reported as owed, and delivered again when a normal window is in front.
 *   2. `recover` behind an elevated window does not conclude "up" from a Windows that cannot be asked.
 *   4. No up is ever sent for a button a hand is physically holding.
 *   And the keystone: at the end of stdin the helper releases, and does not leave while an up is owed.
 *
 * A `t` line also says, separately, whether the window under the cursor and the window in front
 * are terminals (S6: a right click pastes there, and it lands under the cursor whoever is in
 * front). The pretence answers in place of WindowFromPoint, so the one case it cannot reach, a
 * point with NO window under it, is asked of the real Windows instead, at the bottom of this file:
 * the same compiled class, its own `ConsoleAt`, a point far off every display. That reads which
 * window is at a point and nothing else.
 *
 * A SECOND REVIEW ran the compiled helper and found more (the tests marked R1 to R5 below). The
 * pretend Windows grew to reproduce each: it now says the INTEGRITY LEVEL of the window in front
 * and of the window under the cursor (or that Windows would not say it, or that no window is
 * there) and the helper's own; a press that lands on an untrusted window under the cursor brings
 * that window to the front, as a real one does; an untrusted window can be made to arrive at one
 * chosen instant (as Windows is asked for a key, just before an event goes out, just after); and
 * the helper can be made to throw, which is the only road to its last ditch.
 *
 *   R1. Privilege is judged by integrity level, against the helper's own, and "could not be read"
 *       is untrusted. (Elevation, which was asked before, is not what Windows blocks by.)
 *   R2. The window under the press counts, not only the one in front.
 *   R3. Nothing is pressed into an untrusted target; a down overtaken by one is held and owed.
 *   R4. An owed button is struck off only if trust held across the question put to Windows.
 *   R5. The last ditch sends once, and nothing for a button Windows can say is up.
 *
 * Windows only, about twenty seconds (five helper starts and one more compile). What it cannot
 * show is that the real Windows behaves as the pretend one does; `npm run gesture:inject:uipi -- go`
 * is that measurement. One thing IS asked of the real Windows at the bottom of this file: the
 * helper's own reading of an integrity level, against the one `whoami` prints.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OsCommand } from '../packages/shared/os-command.js';
import { INJECT_HELPER_CS } from '../src/inject/helper.js';
import { encodeCommand, parseHelperLine, pretendLine, type InjectorInfo, type Pretend, type WireReport } from '../src/inject/wire.js';
import { helperRecipe, writeHelperScript } from '../src/main/services/gesture-inject.js';

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const L_DOWN: OsCommand = { op: 'button', button: 'left', down: true };
const L_UP: OsCommand = { op: 'button', button: 'left', down: false };
const R_DOWN: OsCommand = { op: 'button', button: 'right', down: true };
const R_UP: OsCommand = { op: 'button', button: 'right', down: false };
const CTRL_DOWN: OsCommand = { op: 'ctrl', down: true };
const BEAT: OsCommand = { op: 'heartbeat' };
const NONE = { left: false, right: false, ctrl: false };
const LEFT = { left: true, right: false, ctrl: false };

/** One real helper process, in a dry run unless told otherwise. */
class Helper {
  hello: InjectorInfo | null = null;
  reports: WireReport[] = [];
  /** Its last words, if it died of something. */
  fatal: string | null = null;
  exitCode: number | null | undefined = undefined;
  private seq = 0;
  private buffer = '';
  private readonly dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-test-'));
  private readonly dryLog = join(this.dir, 'dry.log');
  private proc: ChildProcess;

  constructor(options: { dry: boolean } = { dry: true }) {
    const recipe = helperRecipe(writeHelperScript(this.dir), options.dry ? { dryRunLog: this.dryLog } : {});
    this.proc = spawn(recipe.command, recipe.args, { ...recipe.options, stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc.stdin?.on('error', () => {});
    this.proc.on('exit', (code) => { this.exitCode = code; });
    this.proc.stdout?.setEncoding('utf8');
    this.proc.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const message = parseHelperLine(this.buffer.slice(0, nl));
        if (message?.t === 'hello') this.hello = message.info;
        else if (message?.t === 'report') this.reports.push(message.report);
        else if (message?.t === 'fatal') this.fatal = message.error;
        this.buffer = this.buffer.slice(nl + 1);
        nl = this.buffer.indexOf('\n');
      }
    });
  }

  async ready(): Promise<void> {
    for (let i = 0; i < 400 && !(this.hello && this.reports.length); i++) await sleep(50);
    if (!this.hello) throw new Error(`the helper did not start (exit code ${String(this.exitCode)})`);
  }

  /** Write one batch of commands and pretences, and wait for the report that answers it. */
  async batch(...items: (OsCommand | Pretend)[]): Promise<WireReport> {
    const seq = ++this.seq;
    this.proc.stdin?.write(`${this.spell(seq, items)}${seq} .\n`);
    return this.until((r) => r.seq >= seq && r.why === 'batch', `the report for batch ${seq}`);
  }

  /** Write commands and pretences in one piece and wait for nothing: for a helper that will not answer. */
  write(...items: (OsCommand | Pretend)[]): void {
    this.proc.stdin?.write(this.spell(++this.seq, items));
  }

  private spell(seq: number, items: (OsCommand | Pretend)[]): string {
    let text = '';
    for (const item of items) text += 'op' in item ? `${seq} ${encodeCommand(item) ?? 'X'}\n` : pretendLine(seq, item);
    return text;
  }

  /** Write a raw line, for what the encoder will not write. */
  raw(line: string): void {
    this.proc.stdin?.write(`${line}\n`);
  }

  /** The first report from now on (or the last one already here) that satisfies `test`. */
  async until(test: (r: WireReport) => boolean, what: string, ms = 4000): Promise<WireReport> {
    const from = Math.max(0, this.reports.length - 1);
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = this.reports.slice(from).find(test);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; last report ${JSON.stringify(this.last())}`);
      await sleep(10);
    }
  }

  last(): WireReport {
    const r = this.reports[this.reports.length - 1];
    if (!r) throw new Error('no report yet');
    return r;
  }

  /** What the helper WOULD have sent, in order: "left down", "left up (owed)", ... */
  wouldHaveSent(): string[] {
    if (!existsSync(this.dryLog)) return [];
    return readFileSync(this.dryLog, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').slice(2).join(' '));
  }
  /** Only what it would have sent since `mark`. */
  since(mark: number): string[] {
    return this.wouldHaveSent().slice(mark);
  }
  mark(): number {
    return this.wouldHaveSent().length;
  }

  endInput(): void {
    this.proc.stdin?.end();
  }
  async exited(ms = 5000): Promise<number | null> {
    for (let i = 0; i < ms / 20 && this.exitCode === undefined; i++) await sleep(20);
    if (this.exitCode === undefined) throw new Error('the helper did not exit');
    return this.exitCode;
  }
  async close(): Promise<void> {
    this.endInput();
    for (let i = 0; i < 150 && this.exitCode === undefined; i++) await sleep(20);
    if (this.exitCode === undefined) this.proc.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== 'win32')('the real helper, in a dry run with a pretend Windows', () => {
  let h: Helper;
  beforeAll(async () => {
    h = new Helper();
    await h.ready();
  }, 30_000);
  afterAll(async () => {
    await h.close();
  }, 15_000);

  it('started as the app starts it, in a dry run, laid out as Windows lays INPUT out', () => {
    expect(h.hello).toMatchObject({ wire: 2, dry: true, inputSize: 40, dpiAfter: 2 });
  });

  it('a press and its up: held, then not; and exactly those two events', async () => {
    const mark = h.mark();
    expect((await h.batch({ reset: true }, L_DOWN)).held).toEqual(LEFT);
    const after = await h.batch(L_UP);
    expect(after.held).toEqual(NONE);
    expect(after.owed).toEqual(NONE);
    expect(h.since(mark)).toEqual(['left down', 'left up (up)']);
  });

  it('never a bare up: an up for a button it does not hold is not sent, by any road', async () => {
    const mark = h.mark();
    await h.batch({ reset: true }, L_UP, R_UP, { op: 'ctrl', down: false }, { op: 'release', reason: 'paused' });
    await h.batch(R_DOWN, { op: 'release', reason: 'paused' });
    expect(h.since(mark)).toEqual(['right down', 'right up (paused)']);
    expect(h.last().held).toEqual(NONE);
  });

  /* ── 1. an up sent while an elevated window is in front ── */

  it('1. an up sent behind an elevated window is NOT booked as released: held and owed', async () => {
    const mark = h.mark();
    await h.batch({ reset: true }, L_DOWN);
    const blocked = await h.batch({ blocked: true }, L_UP);
    expect(blocked.blocked).toBe(true);
    expect(blocked.held).toEqual(LEFT);
    expect(blocked.owed).toEqual(LEFT);
    // The up did go out once (it might have landed); it is simply not believed.
    expect(h.since(mark)).toEqual(['left down', 'left up (up)']);
  });

  it('1. while it stays in front nothing more is sent: no stream of bare ups into an elevated window', async () => {
    const mark = h.mark();
    await sleep(350);
    const still = await h.batch(BEAT);
    expect(still.held).toEqual(LEFT);
    expect(still.owed).toEqual(LEFT);
    expect(h.since(mark)).toEqual([]);
    // Nor does asking again send another.
    await h.batch(L_UP, { op: 'release', reason: 'paused' });
    expect(h.since(mark)).toEqual([]);
  });

  it('1. when a normal window is in front again and Windows still says DOWN, the up is sent again and only then is it released', async () => {
    const mark = h.mark();
    const before = h.last().owedSent;
    await h.batch({ blocked: false });
    const released = await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be delivered');
    expect(released.owedSent).toBe(before + 1);
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  it('1. belt and braces: if Windows had delivered the first up after all, nothing more is sent', async () => {
    await h.batch({ reset: true }, L_DOWN);
    await h.batch({ blocked: true }, L_UP);
    const mark = h.mark();
    const before = h.last().owedSent;
    // The pretend Windows now says the button is up, as if the up behind the elevated window had landed.
    await h.batch({ windowsSaysDown: NONE }, { blocked: false });
    const released = await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be struck off');
    expect(released.owedSent).toBe(before);
    expect(h.since(mark)).toEqual([]);
  });

  it('1. release behind an elevated window: everything it held is owed, each delivered later', async () => {
    await h.batch({ reset: true }, L_DOWN, CTRL_DOWN);
    const mark = h.mark();
    const blocked = await h.batch({ blocked: true }, { op: 'release', reason: 'emergency-stop' });
    expect(blocked.held).toEqual({ left: true, right: false, ctrl: true });
    expect(blocked.owed).toEqual({ left: true, right: false, ctrl: true });
    await h.batch({ blocked: false });
    await h.until((r) => !r.held.left && !r.held.ctrl, 'both owed ups to be delivered');
    expect(h.since(mark)).toEqual(['left up (emergency-stop)', 'ctrl up (emergency-stop)', 'left up (owed)', 'ctrl up (owed)']);
  });

  it('1. the dead-man behind an elevated window fires once, owes, and does not keep firing', async () => {
    await h.batch({ reset: true }, L_DOWN, { blocked: true });
    const mark = h.mark();
    const fired = await h.until((r) => r.why === 'deadman', 'the dead-man');
    expect(fired.held).toEqual(LEFT);
    expect(fired.owed).toEqual(LEFT);
    await sleep(500);
    expect(h.since(mark)).toEqual(['left up (deadman)']);
    await h.batch({ blocked: false });
    await h.until((r) => !r.held.left, 'the owed up to be delivered');
    expect(h.since(mark)).toEqual(['left up (deadman)', 'left up (owed)']);
  });

  it('an up Windows refused outright is owed too, and tried again', async () => {
    await h.batch({ reset: true }, L_DOWN);
    const mark = h.mark();
    const refused = await h.batch({ refuse: true }, L_UP);
    expect(refused.held).toEqual(LEFT);
    expect(refused.owed).toEqual(LEFT);
    expect(refused.failed).toBeGreaterThan(0);
    await h.batch({ refuse: false });
    await h.until((r) => !r.held.left, 'the refused up to be sent again');
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  it('a new press of an owed button is a new fact: held, no longer owed (once it can be pressed at all)', async () => {
    await h.batch({ reset: true }, L_DOWN);
    await h.batch({ blocked: true }, L_UP);
    // Behind the untrusted window the new press is refused (R3), and what was owed stays owed.
    const mark = h.mark();
    const refused = await h.batch(L_DOWN);
    expect(refused.held).toEqual(LEFT);
    expect(refused.owed).toEqual(LEFT);
    expect(h.since(mark)).toEqual([]);
    // In front of a normal one it goes out, and supersedes the debt.
    const again = await h.batch({ blocked: false }, L_DOWN);
    expect(again.held).toEqual(LEFT);
    expect(again.owed).toEqual(NONE);
    await h.batch(L_UP);
    expect(h.last().held).toEqual(NONE);
  });

  /* ── R1. privilege is integrity level, measured against the helper's own ── */

  it('R1. a window ABOVE the helper is untrusted, whatever it would say about elevation: it is judged by integrity level', async () => {
    // The helper is medium (the reset). A high window in front: a uiAccess process is exactly this, and says "not elevated".
    expect((await h.batch({ reset: true }, { integrity: { underCursor: 'medium', inFront: 'high' } })).blocked).toBe(true);
    expect((await h.batch({ integrity: { underCursor: 'medium', inFront: 'system' } })).blocked).toBe(true);
    // The same level, and anything below it, is not above it.
    expect((await h.batch({ integrity: { underCursor: 'medium', inFront: 'medium' } })).blocked).toBe(false);
    expect((await h.batch({ integrity: { underCursor: 'low', inFront: 'low' } })).blocked).toBe(false);
    // And it is acted on as it is reported: an up sent while the high window is in front is not believed.
    await h.batch(L_DOWN);
    const owed = await h.batch({ integrity: { underCursor: 'medium', inFront: 'high' } }, L_UP);
    expect(owed.held).toEqual(LEFT);
    expect(owed.owed).toEqual(LEFT);
    await h.batch({ integrity: { underCursor: 'medium', inFront: 'medium' } });
    await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be delivered');
  });

  it('R1. HIGHER THAN THE HELPER, not higher than some fixed level: a high helper is not blocked by a high window and is by a system one; a low helper is blocked by a medium one', async () => {
    await h.batch({ reset: true }, { ownIntegrity: 'high' });
    expect((await h.batch({ integrity: { underCursor: 'high', inFront: 'high' } })).blocked).toBe(false);
    expect((await h.batch({ integrity: { underCursor: 'medium', inFront: 'system' } })).blocked).toBe(true);
    expect((await h.batch({ integrity: { underCursor: 'system', inFront: 'medium' } })).blocked).toBe(true);
    await h.batch({ ownIntegrity: 'low' });
    expect((await h.batch({ integrity: { underCursor: 'low', inFront: 'medium' } })).blocked).toBe(true);
    expect((await h.batch({ integrity: { underCursor: 'low', inFront: 'low' } })).blocked).toBe(false);
  });

  it('R1. a level Windows would not say is untrusted, in front or under the cursor: nothing is pressed into it, and no up is believed past it', async () => {
    for (const where of [{ underCursor: 'medium', inFront: 'unreadable' }, { underCursor: 'unreadable', inFront: 'medium' }] as const) {
      const before = await h.batch({ reset: true }, { integrity: where });
      expect(before.blocked, JSON.stringify(where)).toBe(true);
      const mark = h.mark();
      const refused = await h.batch(L_DOWN);
      expect(refused.held).toEqual(NONE);
      expect(refused.failed).toBe(before.failed + 1);
      expect(h.since(mark)).toEqual([]);
    }
    // A button already down when the unreadable window comes: its up is owed, not booked.
    await h.batch({ reset: true }, L_DOWN);
    const owed = await h.batch({ integrity: { underCursor: 'medium', inFront: 'unreadable' } }, L_UP);
    expect(owed.held).toEqual(LEFT);
    expect(owed.owed).toEqual(LEFT);
    await h.batch({ integrity: { underCursor: 'medium', inFront: 'medium' } });
    await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be delivered');
  });

  it('R1. a helper that could not read its OWN level trusts nothing: every window is above it', async () => {
    const blind = await h.batch({ reset: true }, { ownIntegrity: 'unreadable' });
    expect(blind.blocked).toBe(true);
    const mark = h.mark();
    expect((await h.batch(L_DOWN, R_DOWN, CTRL_DOWN)).held).toEqual(NONE);
    // Not even a low window is known to be at or below it.
    expect((await h.batch({ integrity: { underCursor: 'low', inFront: 'low' } }, L_DOWN)).held).toEqual(NONE);
    expect(h.since(mark)).toEqual([]);
  });

  it('R1. no window in front at all (a secure desktop) is not a "blocked" window, and still nothing is pressed into it', async () => {
    const none = await h.batch({ reset: true }, { integrity: { underCursor: 'none', inFront: 'none' } });
    expect(none.blocked).toBe(false);
    const mark = h.mark();
    const refused = await h.batch(L_DOWN);
    expect(refused.held).toEqual(NONE);
    expect(refused.failed).toBe(none.failed + 1);
    expect(h.since(mark)).toEqual([]);
    // No window under the cursor, with a normal one in front, blocks nothing.
    const pressed = await h.batch({ integrity: { underCursor: 'none', inFront: 'medium' } }, L_DOWN);
    expect(pressed.held).toEqual(LEFT);
    expect((await h.batch(L_UP)).held).toEqual(NONE);
  });

  /* ── R2. the window under the press, not only the one in front ── */

  it('R2. a normal window in front and an UNTRUSTED window under the cursor: reported blocked, and the press that would have stuck is never sent', async () => {
    // The press would land on the high window and bring it to the front; every up after that
    // would be dropped, and the button would be down until someone clicked the real mouse.
    const over = await h.batch({ reset: true }, { integrity: { underCursor: 'high', inFront: 'medium' } });
    expect(over.blocked).toBe(true);
    const mark = h.mark();
    const pressed = await h.batch(L_DOWN);
    expect(pressed.held).toEqual(NONE);
    expect(pressed.owed).toEqual(NONE);
    expect(pressed.failed).toBe(over.failed + 1);
    // The machine, told "blocked", lets go; and there is nothing to let go of.
    await h.batch({ op: 'release', reason: 'blocked-window' }, L_UP);
    expect(h.since(mark)).toEqual([]);
    // Off that window again, a press is a press.
    const off = await h.batch({ integrity: { underCursor: 'medium', inFront: 'medium' } }, L_DOWN);
    expect(off.blocked).toBe(false);
    expect(off.held).toEqual(LEFT);
    expect((await h.batch(L_UP)).held).toEqual(NONE);
  });

  it('R2. a drag carried over an untrusted window: its up goes out once, is not believed while the cursor is there, and is not sent twice', async () => {
    await h.batch({ reset: true }, L_DOWN);
    const mark = h.mark();
    const over = await h.batch({ integrity: { underCursor: 'high', inFront: 'medium' } }, { op: 'release', reason: 'blocked-window' });
    expect(over.blocked).toBe(true);
    expect(over.held).toEqual(LEFT);
    expect(over.owed).toEqual(LEFT);
    await sleep(300);
    expect(h.since(mark)).toEqual(['left up (blocked-window)']);
    // The cursor leaves it. Windows is asked, says the button is up (the up had landed), and nothing more is sent.
    await h.batch({ integrity: { underCursor: 'medium', inFront: 'medium' } });
    await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be struck off');
    expect(h.since(mark)).toEqual(['left up (blocked-window)']);
  });

  /* ── R3. never a press into an untrusted target ── */

  it('R3. a press into an untrusted window is REFUSED: nothing is sent, it is counted, the button is not held; so the up that follows is not a bare one', async () => {
    const before = await h.batch({ reset: true }, { blocked: true });
    const mark = h.mark();
    const refused = await h.batch(L_DOWN, R_DOWN, CTRL_DOWN);
    // The owner and the machine read this: not held. (Windows would have dropped all three and said nothing.)
    expect(refused.held).toEqual(NONE);
    expect(refused.owed).toEqual(NONE);
    expect(refused.failed).toBe(before.failed + 3);
    expect(refused.sent).toBe(before.sent);
    // The window leaves, and the machine lets go of what it believes it pressed. A right-button-up
    // for a button that was never down is a context menu: none goes out, by any road.
    await h.batch({ blocked: false }, L_UP, R_UP, { op: 'ctrl', down: false }, { op: 'release', reason: 'blocked-window' });
    await sleep(300);
    expect(h.since(mark)).toEqual([]);
    expect(h.last().held).toEqual(NONE);
  });

  it('R3. a down that went out just as an untrusted window arrived is held AND owed: it gets its up once Windows can be asked', async () => {
    await h.batch({ reset: true });
    const mark = h.mark();
    // Trusted when it was looked at, sent, landed; and then the window was there.
    const pressed = await h.batch({ untrustedArrives: 'after-send' }, L_DOWN);
    expect(pressed.blocked).toBe(true);
    expect(pressed.held).toEqual(LEFT);
    expect(pressed.owed).toEqual(LEFT);
    await sleep(300);
    expect(h.since(mark)).toEqual(['left down']);
    await h.batch({ blocked: false });
    await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be delivered');
    expect(h.since(mark)).toEqual(['left down', 'left up (owed)']);
  });

  it('R3. and if Windows dropped that down, it is struck off with nothing sent: no up for a button that never went down', async () => {
    await h.batch({ reset: true });
    const mark = h.mark();
    // Trusted when it was looked at; the window arrived before the event did, and swallowed it.
    const pressed = await h.batch({ untrustedArrives: 'before-send' }, L_DOWN);
    expect(pressed.held).toEqual(LEFT);
    expect(pressed.owed).toEqual(LEFT);
    await h.batch({ blocked: false });
    await h.until((r) => !r.held.left && !r.owed.left, 'the button to be struck off');
    await h.batch(L_UP, { op: 'release', reason: 'paused' });
    await sleep(150);
    // "left down" is what the helper asked of Windows; no up, of any kind, ever followed it.
    expect(h.since(mark)).toEqual(['left down']);
  });

  /* ── R4. an untrusted window arriving between the look and the question ── */

  it('R4. an untrusted window that arrives as Windows is being asked does NOT strike off a button that is still down', async () => {
    await h.batch({ reset: true }, L_DOWN);
    await h.batch({ blocked: true }, L_UP);
    const mark = h.mark();
    // The window in front leaves, the helper looks (trusted), asks Windows about the button, and
    // at that instant another untrusted window is in front: Windows answers "up" for a button that is down.
    await h.batch({ untrustedArrives: 'when-asked' }, { blocked: false });
    await sleep(300);
    const during = await h.batch(BEAT);
    expect(during.blocked).toBe(true);
    expect(during.held).toEqual(LEFT);
    expect(during.owed).toEqual(LEFT);
    expect(h.since(mark)).toEqual([]);
    // When it can really be asked, the button is found down and gets its up.
    await h.batch({ blocked: false });
    await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be delivered');
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  it('R4. the same in `recover`: a predecessor\'s button is not concluded up from an answer given behind a window that had just arrived', async () => {
    await h.batch({ reset: true }, { windowsSaysDown: LEFT });
    const mark = h.mark();
    const recovered = await h.batch({ untrustedArrives: 'when-asked' }, { op: 'recover', held: LEFT });
    expect(recovered.held).toEqual(LEFT);
    expect(recovered.owed).toEqual(LEFT);
    await sleep(200);
    expect(h.since(mark)).toEqual([]);
    await h.batch({ blocked: false });
    await h.until((r) => !r.held.left, 'recover to finish');
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  /* ── 4. a hand on the physical button ── */

  it('4. an owed up is NOT sent while a hand is physically holding that button', async () => {
    await h.batch({ reset: true }, L_DOWN);
    await h.batch({ blocked: true }, L_UP);
    const mark = h.mark();
    // The person presses the real left button, and the elevated window goes away.
    await h.batch({ handHolds: { left: true, right: false } }, { blocked: false });
    await sleep(350);
    const during = await h.batch(BEAT);
    expect(during.held).toEqual(LEFT);
    expect(during.owed).toEqual(LEFT);
    expect(h.since(mark)).toEqual([]);
  });

  it('4. when the hand lets go, Windows says up, and it is struck off with nothing sent', async () => {
    const mark = h.mark();
    // (Windows first, then the hand, as it really happens: the release IS the hand letting go.)
    await h.batch({ windowsSaysDown: NONE }, { handHolds: { left: false, right: false } });
    await h.until((r) => !r.held.left && !r.owed.left, 'the owed up to be struck off');
    expect(h.since(mark)).toEqual([]);
  });

  it('4. but a button the hand has let go of while Windows still says down IS ours: the up goes out', async () => {
    await h.batch({ reset: true }, L_DOWN);
    await h.batch({ blocked: true }, L_UP);
    await h.batch({ handHolds: { left: true, right: false } }, { blocked: false });
    const mark = h.mark();
    await h.batch({ handHolds: { left: false, right: false } });
    await h.until((r) => !r.held.left, 'the owed up to be delivered');
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  /* ── 2. recover ── */

  it('2. recover, Windows can be asked: up only for the named button Windows says is down', async () => {
    const mark = h.mark();
    await h.batch({ reset: true }, { windowsSaysDown: { left: true, right: false, ctrl: true } });
    // Left and right are named. Ctrl is down too, but nobody named it: it is not ours to touch.
    await h.batch({ op: 'recover', held: { left: true, right: true, ctrl: false } });
    const done = await h.until((r) => !r.held.left && !r.held.right, 'recover to finish');
    expect(done.owed).toEqual(NONE);
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  it('2. recover behind an elevated window does NOT conclude "up": the named buttons are held and owed', async () => {
    await h.batch({ reset: true }, { windowsSaysDown: LEFT }, { blocked: true });
    const mark = h.mark();
    const recovered = await h.batch({ op: 'recover', held: { left: true, right: true, ctrl: false } });
    expect(recovered.held).toEqual({ left: true, right: true, ctrl: false });
    expect(recovered.owed).toEqual({ left: true, right: true, ctrl: false });
    await sleep(300);
    expect(h.since(mark)).toEqual([]);
    // The elevated window leaves: left was really down and gets its up; right was not, and gets none.
    await h.batch({ blocked: false });
    const done = await h.until((r) => !r.held.left && !r.held.right, 'recover to finish');
    expect(done.owed).toEqual(NONE);
    expect(h.since(mark)).toEqual(['left up (owed)']);
  });

  it('2 and 4. recover does not drop a drag the person is really doing with the mouse', async () => {
    await h.batch({ reset: true }, { windowsSaysDown: LEFT }, { handHolds: { left: true, right: false } });
    const mark = h.mark();
    const recovered = await h.batch({ op: 'recover', held: LEFT });
    expect(recovered.held).toEqual(LEFT);
    await sleep(300);
    expect(h.since(mark)).toEqual([]);
    await h.batch({ windowsSaysDown: NONE }, { handHolds: { left: false, right: false } });
    await h.until((r) => !r.held.left, 'the hand to let go');
    expect(h.since(mark)).toEqual([]);
  });

  /* ── the rest of what a report says ── */

  /* ── S6: a right click pastes in a terminal, and it lands UNDER THE CURSOR, whoever is in front ── */

  it('S6 a terminal under the cursor with a normal window in front: console, though the window in front says nothing', async () => {
    // Hands are armed from the JARVIS window, so JARVIS is in front while the pointer is over an agent's terminal.
    const r = await h.batch({ reset: true }, { console: { underCursor: true, inFront: false } });
    expect(r).toMatchObject({ console: true, consoleUnder: true, consoleFront: false });
  });

  it('S6 a terminal in front with a normal window under the cursor: console too', async () => {
    const r = await h.batch({ reset: true }, { console: { underCursor: false, inFront: true } });
    expect(r).toMatchObject({ console: true, consoleUnder: false, consoleFront: true });
  });

  it('S6 neither window is a terminal: not a console; and it follows the windows as they change', async () => {
    await h.batch({ reset: true }, { console: { underCursor: true, inFront: true } });
    expect(h.last()).toMatchObject({ console: true, consoleUnder: true, consoleFront: true });
    expect(await h.batch({ console: { underCursor: false, inFront: false } })).toMatchObject({ console: false, consoleUnder: false, consoleFront: false });
    // Starting the pretence again forgets both.
    await h.batch({ console: { underCursor: true, inFront: true } });
    expect(await h.batch({ reset: true })).toMatchObject({ console: false, consoleUnder: false, consoleFront: false });
  });

  it('S6 the pretend line is two bits, one per window: the old single bit is refused, not half understood', async () => {
    const before = await h.batch({ reset: true }, { console: { underCursor: false, inFront: false } });
    for (const value of ['1', '2', '111', 'x0']) h.raw(`0 t c ${value}`);
    const after = await h.batch(BEAT);
    expect(after.bad).toBe(before.bad + 4);
    expect(after).toMatchObject({ console: false, consoleUnder: false, consoleFront: false });
  });

  it('the plain dead-man: 200 ms of silence and it lets go by itself', async () => {
    await h.batch({ reset: true }, L_DOWN);
    const mark = h.mark();
    const started = Date.now();
    const fired = await h.until((r) => r.why === 'deadman', 'the dead-man');
    expect(fired.held).toEqual(NONE);
    expect(Date.now() - started).toBeLessThan(450);
    expect(h.since(mark)).toEqual(['left up (deadman)']);
  });
});

describe.skipIf(process.platform !== 'win32')('the end of stdin: the keystone', () => {
  it('releases what it holds and leaves', async () => {
    const h = new Helper();
    try {
      await h.ready();
      await h.batch({ reset: true }, L_DOWN, R_DOWN);
      h.endInput();
      expect(await h.exited()).toBe(0);
      expect(h.wouldHaveSent()).toEqual(['left down', 'right down', 'left up (eof)', 'right up (eof)']);
      expect(h.last()).toMatchObject({ why: 'eof', held: NONE });
    } finally {
      await h.close();
    }
  }, 30_000);

  it('does NOT leave while an up is owed: it stays, alone, until Windows says the button is up', async () => {
    const h = new Helper();
    try {
      await h.ready();
      // An elevated window is in front and will stay for 900 ms. Main dies now.
      await h.batch({ reset: true }, L_DOWN, { blocked: true }, { unblockAfterMs: 900 });
      h.endInput();
      const last = await h.until((r) => r.why === 'eof', 'its last report');
      expect(last.held).toEqual(LEFT);
      expect(last.owed).toEqual(LEFT);
      await sleep(450);
      expect(h.exitCode).toBeUndefined();
      expect(h.wouldHaveSent()).toEqual(['left down', 'left up (eof)']);
      // The elevated window leaves. Nobody tells the helper; it is still looking.
      expect(await h.exited()).toBe(0);
      expect(h.wouldHaveSent()).toEqual(['left down', 'left up (eof)', 'left up (owed)']);
    } finally {
      await h.close();
    }
  }, 30_000);

  it('outside a dry run the pretend lines are refused: nothing can make a real helper pretend', async () => {
    // A real helper. It is sent nothing but pretend lines and a heartbeat, so it injects nothing.
    const h = new Helper({ dry: false });
    try {
      await h.ready();
      expect(h.hello?.dry).toBe(false);
      const before = h.last();
      h.raw('1 t z 0');
      h.raw('1 t b 1');
      h.raw('1 t k 111');
      // Least of all "neither window is a terminal": that would let a right click through.
      h.raw('1 t c 00');
      const after = await h.batch(BEAT);
      expect(after.bad - before.bad).toBe(4);
      expect(after.sent).toBe(0);
      expect(after.held).toEqual(NONE);
    } finally {
      await h.close();
    }
  }, 30_000);
});

describe.skipIf(process.platform !== 'win32')('R5. the last ditch: a helper that dies of a bug', () => {
  it('sends ONE up for a button it holds that Windows says is down, never a second; and none at all for a button Windows says is up', async () => {
    const h = new Helper();
    try {
      await h.ready();
      // It pressed both. Then the person clicked the real right button, which let it go: Windows
      // has right up while the helper still believes it held. And then the helper throws.
      // (Written in one piece: nothing, not even the dead-man, comes between the lines.)
      h.write({ reset: true }, L_DOWN, R_DOWN, { windowsSaysDown: LEFT }, { crash: true });
      expect(await h.exited()).toBe(70);
      expect(h.fatal).toMatch(/InvalidOperationException: a pretend bug/);
      // Before: "left up (exception)", "right up (exception)" (a bare one: a context menu), and
      // then both again as the process exited.
      expect(h.wouldHaveSent()).toEqual(['left down', 'right down', 'left up (exception)']);
    } finally {
      await h.close();
    }
  }, 30_000);

  it('THE TRADE: when Windows cannot be asked, the up goes out anyway, unchecked, and still only once', async () => {
    const h = new Helper();
    try {
      await h.ready();
      // Both held; an untrusted window in front, so Windows would answer "up" for anything. The
      // pretend Windows has in fact let right go: the helper cannot know, and nothing will run
      // after this to find out. A possible stray up is better than a button stuck down for good.
      h.write({ reset: true }, L_DOWN, R_DOWN, { windowsSaysDown: LEFT }, { blocked: true }, { crash: true });
      expect(await h.exited()).toBe(70);
      expect(h.fatal).toMatch(/a pretend bug/);
      expect(h.wouldHaveSent()).toEqual(['left down', 'right down', 'left up (exception)', 'right up (exception)']);
    } finally {
      await h.close();
    }
  }, 30_000);
});

describe.skipIf(process.platform !== 'win32')('S6 against the real Windows: a point with no window under it', () => {
  it('WindowFromPoint answering null is "not a terminal", and not a crash; a window whose class cannot be read still counts as one', () => {
    // The class the app compiles, with nothing started (`Run` is never called): its own private
    // checks are called directly. They only READ: which window is at a point, and a window's class.
    const dir = mkdtempSync(join(tmpdir(), 'skynetos-inject-test-'));
    try {
      const script = join(dir, 'console-at.ps1');
      writeFileSync(script, [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -TypeDefinition @'",
        INJECT_HELPER_CS,
        "'@",
        "$private = [Reflection.BindingFlags]'NonPublic,Static'",
        "$at = [SkyInject].GetMethod('ConsoleAt', $private)",
        "$is = [SkyInject].GetMethod('IsConsole', $private)",
        // Far outside any desktop Windows allows (and clear of -32000, where minimised windows are parked).
        // First the helper's own binding is asked what is there, so that "False" below is known to
        // be the null road and not merely a window that is no terminal.
        "$type = [SkyInject].GetNestedType('POINT', [Reflection.BindingFlags]'NonPublic')",
        '$point = [Activator]::CreateInstance($type)',
        "$type.GetField('X').SetValue($point, [int]-100000)",
        "$type.GetField('Y').SetValue($point, [int]-100000)",
        "Write-Output ('window ' + [SkyInject].GetMethod('WindowFromPoint', $private).Invoke($null, @($point)))",
        "Write-Output ('nowhere ' + $at.Invoke($null, @([int]-100000, [int]-100000)))",
        "Write-Output ('no-window ' + $is.Invoke($null, @([IntPtr]::Zero, [int]0)))",
        // 1 is not a window. Its class cannot be read, and what cannot be read is withheld from.
        "Write-Output ('unreadable ' + $is.Invoke($null, @([IntPtr]1, [int]0)))",
        // R1, against the real Windows: the helper's own reading of an integrity level (it only
        // READS a token), for this very PowerShell, beside the label `whoami` prints for the same
        // token. 8192 is medium, 12288 high (an elevated shell); either way the two must agree.
        "$integrity = [SkyInject].GetMethod('IntegrityOf', $private)",
        "Write-Output ('own-level ' + $integrity.Invoke($null, @([uint32]$PID)))",
        // (Windows' own whoami, by its full path: a shell's PATH may put another one first.)
        "Write-Output ('whoami-level ' + ([regex]::Match((& \"$env:SystemRoot\\System32\\whoami.exe\" /groups /fo csv | Out-String), 'S-1-16-(\\d+)').Groups[1].Value))",
        // A process that cannot be opened is not "level zero": it is unreadable (-1), which is untrusted.
        "Write-Output ('no-such-process ' + $integrity.Invoke($null, @([uint32]0)))",
        ''
      ].join('\n'), 'utf8');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', windowsHide: true, timeout: 25_000 });
      const lines = out.split(/\r?\n/).filter(Boolean);
      expect(lines.slice(0, 4)).toEqual(['window 0', 'nowhere False', 'no-window False', 'unreadable True']);
      const own = /^own-level (\d+)$/.exec(lines[4] ?? '')?.[1];
      expect(own, lines[4]).toBeDefined();
      expect([4096, 8192, 8448, 12288, 16384]).toContain(Number(own));
      expect(lines[5]).toBe(`whoami-level ${own}`);
      expect(lines[6]).toBe('no-such-process -1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
