import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUIT_HOLD_MS, createQuitHold } from '../src/main/services/quit-hold.js';

/**
 * Quitting with a button held, now that there are two ways to quit (docs/13 § Safety, S1; docs/12).
 *
 * Wave 2 holds the first `before-quit` until the injector has let go and left. The console, merged
 * 2026-11-30, added a second way in (closing the console window quits the app) and a board that
 * only HIDES when it is closed, unless a flag the first `before-quit` sets says the app is quitting.
 * So the first `before-quit` now both sets that flag and is cancelled, and for up to five seconds
 * the app is alive with the flag true. These tests run both orders, console closed first and the
 * tray's Quit, each begun with the left button held, and say what becomes of the button.
 *
 * The hold is the real one (src/main/services/quit-hold.ts). Electron is a model of the three rules
 * of `app.quit()` that matter here: a prevented `before-quit` closes nothing; an allowed one closes
 * every window; a window that refuses to close cancels the quit. The windows are wired by hand the
 * way index.ts wires them, and the last test holds index.ts to that wiring.
 */

interface CloseEvent { preventDefault(): void }

class ModelWindow {
  hidden = false;
  closedForReal = false;
  readonly onClose: ((event: CloseEvent) => void)[] = [];
  readonly onClosed: (() => void)[] = [];
  constructor(readonly name: string, private readonly app: ModelApp) { app.windows.push(this); }
  /** True when it closed. A `close` handler that prevents it leaves the window standing. */
  close(): boolean {
    let prevented = false;
    for (const handler of this.onClose) handler({ preventDefault: () => { prevented = true; } });
    if (prevented) return false;
    this.closedForReal = true;
    this.app.windows.splice(this.app.windows.indexOf(this), 1);
    this.app.said.push(`${this.name} closed`);
    for (const handler of this.onClosed) handler();
    return true;
  }
}

class ModelApp {
  readonly windows: ModelWindow[] = [];
  readonly beforeQuit: ((event: CloseEvent) => void)[] = [];
  readonly said: string[] = [];
  exited = false;
  private quitting = false;
  quit(): void {
    if (this.quitting || this.exited) return;
    let prevented = false;
    for (const handler of this.beforeQuit) handler({ preventDefault: () => { prevented = true; } });
    if (prevented) { this.said.push('quit held'); return; }
    this.quitting = true;
    for (const win of [...this.windows]) {
      if (!win.close()) { this.quitting = false; this.said.push('quit cancelled'); return; }
    }
    this.exited = true;
    this.said.push('exit');
  }
}

/** One timer at a time is all the hold ever sets: its five-second backstop. */
class Clock {
  private pending: { fn: () => void; ms: number } | null = null;
  setTimer = (fn: () => void, ms: number): unknown => { this.pending = { fn, ms }; return this.pending; };
  clearTimer = (handle: unknown): void => { if (this.pending === handle) this.pending = null; };
  armedFor(): number | null { return this.pending ? this.pending.ms : null; }
  fire(): void { const due = this.pending; this.pending = null; due?.fn(); }
}

/** SkynetOS as index.ts wires it with the console in front: the console, the board hidden behind it, JARVIS. */
function skynet(options: { gestureOn: boolean; helperLeaves?: boolean } = { gestureOn: true }) {
  const app = new ModelApp();
  const clock = new Clock();
  // The injector's helper: holding the left button, and gone only when `leave` is called.
  const injector = { alive: options.gestureOn, leftHeld: options.gestureOn, leave: (): void => {} };
  let shutdowns = 0;

  // index.ts, in this order: the flag first, then the hold.
  let appQuitting = false;
  app.beforeQuit.push(() => { appQuitting = true; });
  const hold = createQuitHold({
    active: () => injector.alive,
    shutdown: () => {
      shutdowns += 1;
      // services/gesture-os.ts `tearDown('quit')`: the release is written before anything is awaited.
      injector.leftHeld = false;
      app.said.push('release');
      return new Promise<void>((resolve) => {
        injector.leave = (): void => { injector.alive = false; app.said.push('injector gone'); resolve(); };
      });
    },
    quit: () => app.quit(),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    log: (line) => app.said.push(line)
  });
  app.beforeQuit.push((event) => hold.beforeQuit(event));

  const theConsole = new ModelWindow('console', app);
  const board = new ModelWindow('board', app);
  const jarvis = new ModelWindow('jarvis', app);
  // `wireBoard` with the console first: closing the board only puts it away, unless the app is quitting.
  board.hidden = true;
  board.onClose.push((event) => { if (appQuitting) return; event.preventDefault(); board.hidden = true; });
  // hologram-window.ts: the OS close is a minimise until the app is going (its own flag, set the same way).
  let jarvisQuitting = false;
  app.beforeQuit.push(() => { jarvisQuitting = true; });
  jarvis.onClose.push((event) => { if (!jarvisQuitting) event.preventDefault(); });
  // "The console is the program now: closing it quits."
  theConsole.onClosed.push(() => app.quit());

  return { app, clock, hold, injector, theConsole, board, jarvis, shutdowns: () => shutdowns, appQuitting: () => appQuitting };
}

/** Let the hold's promise chain run. */
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('quitting with a button held (S1), with the console in front', () => {
  it('the console closed first: the button is let go at once, the app waits for the injector, then everything closes', async () => {
    const s = skynet();
    expect(s.injector.leftHeld).toBe(true);
    s.theConsole.close();
    // Its `closed` asked for the quit; the quit is held, and the release was written in that same turn.
    expect(s.app.said).toEqual(['console closed', 'release', 'quit held']);
    expect(s.injector.leftHeld).toBe(false);
    expect(s.hold.phase()).toBe('waiting');
    expect(s.app.exited).toBe(false);
    // Held, the app is alive with the flag true, and the board and JARVIS still stand.
    expect(s.appQuitting()).toBe(true);
    expect(s.app.windows.map((w) => w.name)).toEqual(['board', 'jarvis']);
    expect(s.clock.armedFor()).toBe(QUIT_HOLD_MS);

    s.injector.leave();
    await settle();
    // The helper has gone: the quit is asked for again, and the hidden board closes for real this time.
    expect(s.app.said).toEqual(['console closed', 'release', 'quit held', 'injector gone', 'board closed', 'jarvis closed', 'exit']);
    expect(s.board.closedForReal).toBe(true);
    expect(s.app.exited).toBe(true);
    expect(s.shutdowns()).toBe(1);
    expect(s.clock.armedFor()).toBeNull();
  });

  it('the tray\'s Quit: the same, and the console closing on the way out asks for nothing twice', async () => {
    const s = skynet();
    s.app.quit();
    expect(s.app.said).toEqual(['release', 'quit held']);
    expect(s.injector.leftHeld).toBe(false);
    // Every window still stands while the injector is let go of.
    expect(s.app.windows.map((w) => w.name)).toEqual(['console', 'board', 'jarvis']);

    s.injector.leave();
    await settle();
    // The console's `closed` calls quit again from inside the quit; it is already under way.
    expect(s.app.said).toEqual(['release', 'quit held', 'injector gone', 'console closed', 'board closed', 'jarvis closed', 'exit']);
    expect(s.app.said.filter((line) => line === 'exit')).toHaveLength(1);
    expect(s.shutdowns()).toBe(1);
  });

  it('the console closed WHILE a tray quit is waiting starts no second shutdown and does not quit early', async () => {
    const s = skynet();
    s.app.quit();
    s.theConsole.close();
    expect(s.app.said).toEqual(['release', 'quit held', 'console closed', 'quit held']);
    expect(s.shutdowns()).toBe(1);
    expect(s.app.exited).toBe(false);
    s.injector.leave();
    await settle();
    expect(s.app.exited).toBe(true);
    expect(s.shutdowns()).toBe(1);
  });

  it('a helper that will not leave holds the quit five seconds and no longer; the button was let go at the start', async () => {
    const s = skynet();
    s.theConsole.close();
    expect(s.injector.leftHeld).toBe(false);
    expect(s.app.exited).toBe(false);
    s.clock.fire();
    expect(s.hold.phase()).toBe('done');
    expect(s.app.exited).toBe(true);
    // If it leaves after all, nothing is asked a second time.
    s.injector.leave();
    await settle();
    expect(s.app.said.filter((line) => line === 'exit')).toHaveLength(1);
  });

  it('a shutdown that throws is said, and the quit still goes through', async () => {
    const app = new ModelApp();
    const clock = new Clock();
    const said: string[] = [];
    const hold = createQuitHold({ active: () => true, shutdown: () => Promise.reject(new Error('the pipe is gone')), quit: () => app.quit(), setTimer: clock.setTimer, clearTimer: clock.clearTimer, log: (line) => said.push(line) });
    app.beforeQuit.push((event) => hold.beforeQuit(event));
    app.quit();
    expect(app.exited).toBe(false);
    await settle();
    expect(said).toEqual(['shutdown failed: the pipe is gone']);
    expect(app.exited).toBe(true);
  });

  it('gesture control off: nothing is held, and closing the console quits in one go', () => {
    const s = skynet({ gestureOn: false });
    s.theConsole.close();
    expect(s.app.said).toEqual(['console closed', 'board closed', 'jarvis closed', 'exit']);
    expect(s.shutdowns()).toBe(0);
    expect(s.hold.phase()).toBe('idle');
  });

  it('not quitting: closing the board behind the console only puts it away, and JARVIS only minimises', () => {
    const s = skynet();
    expect(s.board.close()).toBe(false);
    expect(s.board.hidden).toBe(true);
    expect(s.jarvis.close()).toBe(false);
    expect(s.app.windows.map((w) => w.name)).toEqual(['console', 'board', 'jarvis']);
    expect(s.shutdowns()).toBe(0);
  });

  it('while the quit is held the flag is already true: a board closed in those seconds really closes, and the quit still completes', async () => {
    const s = skynet();
    s.app.quit();
    expect(s.appQuitting()).toBe(true);
    expect(s.app.exited).toBe(false);
    // Not put away: closed. Harmless, because the quit that set the flag always follows.
    expect(s.board.close()).toBe(true);
    expect(s.board.closedForReal).toBe(true);
    expect(s.app.exited).toBe(false);
    s.injector.leave();
    await settle();
    expect(s.app.said).toEqual(['release', 'quit held', 'board closed', 'injector gone', 'console closed', 'jarvis closed', 'exit']);
  });
});

describe('index.ts is wired the way the model is', () => {
  const index = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8').replace(/\r\n/g, '\n');

  it('the flag is set by every before-quit, held or not, and only the hold can cancel one', () => {
    expect(index).toContain("app.on('before-quit', () => { appQuitting = true; });");
    expect(index).toContain("app.on('before-quit', (event) => gestureQuit.beforeQuit(event));");
    // Two handlers on before-quit in index.ts, and no third that could cancel a quit.
    expect(index.split("app.on('before-quit'").length - 1).toBe(2);
    expect(index).toMatch(/const gestureQuit = createQuitHold\(\{\n {2}active: \(\) => gestureOsActive\(\),\n {2}shutdown: \(\) => shutdownGestureOs\(\),\n {2}quit: \(\) => app\.quit\(\),/);
  });

  it('closing the console quits; closing the board behind it hides, unless the app is quitting', () => {
    expect(index).toMatch(/const front = createConsoleWindow\(\);\n[^\n]*\n {4}front\.on\('closed', \(\) => app\.quit\(\)\);/);
    expect(index).toMatch(/board\.on\('close', \(event\) => \{\n {8}if \(appQuitting\) return;\n {8}event\.preventDefault\(\);\n {8}board\.hide\(\);\n {6}\}\);/);
  });

  it('the injector is let go of FIRST inside the shutdown the hold awaits', () => {
    const service = readFileSync(join(process.cwd(), 'src/main/services/gesture-os.ts'), 'utf8').replace(/\r\n/g, '\n');
    expect(service).toMatch(/shutdown\(\) \{\n {6}if \(shutdownPromise\) return shutdownPromise;[\s\S]{0,300}await tearDown\('quit', false\);/);
    expect(service).toContain('export function gestureOsActive(): boolean { return service !== null && service.active(); }');
  });

  it('the JARVIS window still opens when the switch goes on, and closing or minimising it still pauses armed hands', () => {
    expect(index).toMatch(/showIndicator: \(\) => \{\n {6}showHologram\(false\);/);
    expect(index).toContain('onHologramClosed(() => gestureOsIndicatorHidden());');
    expect(index).toContain('onHologramMinimized(() => gestureOsIndicatorHidden());');
    // And the service is made lazily, by calls that all come after app ready: nothing at module load.
    const service = readFileSync(join(process.cwd(), 'src/main/services/gesture-os.ts'), 'utf8').replace(/\r\n/g, '\n');
    expect(service).toMatch(/let service: GestureOsService \| null = null;\nfunction theService\(\): GestureOsService \{\n {2}if \(service\) return service;/);
    const ready = index.indexOf('app.whenReady().then(async () => {');
    expect(ready).toBeGreaterThan(0);
    for (const call of ['setGestureOsHandlers({', 'watchGestureOsDisplays();', 'restoreGestureOs()']) {
      expect(index.indexOf(call), call).toBeGreaterThan(ready);
      expect(index.split(call).length - 1, call).toBe(1);
    }
  });
});
