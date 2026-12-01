/**
 * The Workbench in MAIN: what `hologram:setWorkbench` does in src/main/services/hologram-window.ts
 * beyond laying the window out (docs/14-WORKBENCH.md; 2026-11-30).
 *
 *   - THE SOUND IS SAVED AND REPORTED. `sound` and `soundLevel` are written to
 *     `hologram.workbench.sound` / `.soundLevel` and read back in the status; a request that carries
 *     only them moves nothing; a bad value is refused in words and nothing is written.
 *   - HANDS REACH THE GLOBE WHEREVER IT IS INSIDE. The page's `inside` word is kept, the one answer
 *     `hologramWorkbenchHasHands` follows it, and it is cleared when the window closes, the page
 *     reloads or the Workbench is left. The route is worked out again at every change.
 *
 * The module under test is the REAL one, with the REAL settings writer on a settings.json in a
 * temporary folder, and the real hand feed (src/main/services/workbench-hands.ts) wired to it exactly
 * as index.ts and ipc.ts wire it. Electron is a stand-in that records what was asked of the window:
 * no window is opened, no camera, no input. (The rule that the DESKTOP presses nothing meanwhile is
 * held with the real gesture machine in test/workbench-feed.test.ts.)
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  type Fn = (...args: unknown[]) => void;
  class Emitter {
    private fns = new Map<string, Fn[]>();
    on(event: string, fn: Fn): this { this.fns.set(event, [...(this.fns.get(event) ?? []), fn]); return this; }
    once(event: string, fn: Fn): this { return this.on(event, fn); }
    removeAllListeners(event: string): this { this.fns.delete(event); return this; }
    emit(event: string, ...args: unknown[]): void { for (const fn of [...(this.fns.get(event) ?? [])]) fn(...args); }
  }
  class FakeContents extends Emitter {
    sent: { channel: string; payload: unknown }[] = [];
    setWindowOpenHandler(): void { /* nothing opens */ }
    setZoomFactor(): void { /* no page */ }
    isLoading(): boolean { return false; }
    send(channel: string, payload: unknown): void { this.sent.push({ channel, payload }); }
  }
  class FakeWindow extends Emitter {
    static made: FakeWindow[] = [];
    readonly webContents = new FakeContents();
    bounds: { x: number; y: number; width: number; height: number };
    destroyed = false;
    minimized = false;
    onTop: boolean;
    /** Everything that moves, sizes, shows or raises the window, in the order it was asked. */
    calls: string[] = [];
    constructor(options: { x: number; y: number; width: number; height: number; alwaysOnTop?: boolean }) {
      super();
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.onTop = options.alwaysOnTop !== false;
      FakeWindow.made.push(this);
    }
    getBounds(): { x: number; y: number; width: number; height: number } { return { ...this.bounds }; }
    setBounds(b: { x: number; y: number; width: number; height: number }): void { this.calls.push('setBounds'); this.bounds = { ...b }; }
    setMinimumSize(): void { this.calls.push('setMinimumSize'); }
    setMaximumSize(): void { this.calls.push('setMaximumSize'); }
    isDestroyed(): boolean { return this.destroyed; }
    isMinimized(): boolean { return this.minimized; }
    isAlwaysOnTop(): boolean { return this.onTop; }
    setAlwaysOnTop(on: boolean): void { this.calls.push('setAlwaysOnTop'); this.onTop = on; }
    show(): void { this.calls.push('show'); }
    showInactive(): void { this.calls.push('showInactive'); }
    focus(): void { this.calls.push('focus'); }
    restore(): void { this.calls.push('restore'); this.minimized = false; }
    minimize(): void { this.minimized = true; }
    loadFile(): Promise<void> { return Promise.resolve(); }
    loadURL(): Promise<void> { return Promise.resolve(); }
    close(): void {
      let prevented = false;
      this.emit('close', { preventDefault: () => { prevented = true; } });
      if (prevented) return;
      this.destroyed = true;
      this.emit('closed');
    }
  }
  const work = { x: 0, y: 0, width: 1920, height: 1040 };
  return {
    FakeWindow,
    /** The temporary userData folder of the test that is running. Never empty while a module is loaded. */
    userData: '',
    /** What desktop control says is connected: the Workbench's displays. */
    monitors: [] as { index: number; id: number; x: number; y: number; width: number; height: number; primary?: boolean }[],
    screen: new Emitter(),
    work
  };
});

vi.mock('electron', () => ({
  app: {
    getPath: () => { if (!h.userData) throw new Error('no temporary userData: a test must never reach the real settings file'); return h.userData; },
    isPackaged: true,
    once: () => undefined
  },
  BrowserWindow: h.FakeWindow,
  screen: {
    getPrimaryDisplay: () => ({ workArea: h.work, scaleFactor: 1 }),
    getAllDisplays: () => [{ workArea: h.work, scaleFactor: 1 }],
    getDisplayMatching: () => ({ scaleFactor: 1 }),
    getDisplayNearestPoint: () => ({ scaleFactor: 1 }),
    on: (event: string, fn: (...args: unknown[]) => void) => h.screen.on(event, fn)
  }
}));
vi.mock('../src/main/services/home.js', () => ({ homeRoot: () => 'X:/home', programRoot: () => 'X:/repo' }));
vi.mock('../src/main/services/desktop.js', () => ({ desktopMonitors: () => h.monitors, desktopStatus: () => ({ monitors: [] }), haltPlan: () => undefined }));
vi.mock('../src/main/services/speech.js', () => ({ stopSpeaking: () => undefined }));
vi.mock('../src/main/services/voice.js', () => ({ setVoiceEnabled: () => undefined }));
vi.mock('../src/main/services/headless-claude.js', () => ({ prewarmAllClaude: () => undefined }));

import type { FrameHand, HandFrame } from '@shared/hand-frame.js';
import { POSES } from '@shared/hand-synth.js';
import { metricFrame, metricHand } from '@shared/hand-synth-metric.js';
import type { WorkbenchHandSample } from '@shared/workbench-hands.js';
import { WORKBENCH_DEFAULT_SOUND_LEVEL, type WorkbenchRequest, type WorkbenchStatus } from '@shared/workbench-layout.js';
import { WORKBENCH_RECHECK_MS, createWorkbenchFeed } from '../src/main/services/workbench-hands.js';

const FRAME = 1000 / 60;
const ONE = { index: 1, id: 11, x: 0, y: 0, width: 1920, height: 1080, primary: true };
const TWO = { index: 2, id: 22, x: 1920, y: 0, width: 1080, height: 1920 };

const settingsPath = (): string => join(h.userData, 'settings.json');
/** `hologram.workbench` as it is in the file on disk, now. */
const onDisk = (): Record<string, unknown> => ((JSON.parse(readFileSync(settingsPath(), 'utf8')) as { hologram?: { workbench?: Record<string, unknown> } }).hologram?.workbench ?? {});

/** A start of the app: the modules fresh, the settings file as given (or none), the JARVIS window open. */
async function start(file?: unknown, open = true) {
  vi.resetModules();
  if (file !== undefined) writeFileSync(settingsPath(), JSON.stringify(file), 'utf8');
  const holo = await import('../src/main/services/hologram-window.js');
  const settings = await import('../src/main/services/settings.js');
  if (open) holo.showHologram(false);
  const win = h.FakeWindow.made[h.FakeWindow.made.length - 1];
  if (win) win.calls.length = 0;
  const bench = (): WorkbenchStatus => holo.hologramStatus().workbench!;
  return { holo, settings, win: win!, bench };
}

beforeEach(() => {
  h.userData = mkdtempSync(join(tmpdir(), 'skynet-workbench-window-'));
  h.monitors = [];
  h.FakeWindow.made = [];
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(h.userData, { recursive: true, force: true });
  h.userData = '';
});

/* ────────────────────────── the sound is saved and reported ────────────────────────── */

describe('hologram.workbench.sound and .soundLevel: saved by `hologram:setWorkbench`, reported in its status', () => {
  it('a file that says nothing is reported as subtle at the default level, and asking writes nothing', async () => {
    const app = await start();
    expect(settingsPath().startsWith(tmpdir())).toBe(true);
    expect(app.bench()).toMatchObject({ on: false, sound: 'subtle', soundLevel: WORKBENCH_DEFAULT_SOUND_LEVEL });
    expect(onDisk()).toEqual({});
    // A hand-typed word that is not one of the three, a level that is not a number: the defaults, never a loud guess.
    const typed = await start({ hologram: { workbench: { sound: 'LOUD', soundLevel: 'high' } } });
    expect(typed.bench()).toMatchObject({ sound: 'subtle', soundLevel: WORKBENCH_DEFAULT_SOUND_LEVEL });
  });

  it('the choice is written to the file, read back in the answer, and is there at the next start', async () => {
    const app = await start({ hologram: { enabled: true, workbench: { display: 2, fraction: 3 } } });
    const answer = app.holo.setHologramWorkbench({ sound: 'full' }).workbench!;
    expect(answer).toMatchObject({ sound: 'full', soundLevel: WORKBENCH_DEFAULT_SOUND_LEVEL });
    // Beside what was already there, which is untouched: the display, the fraction, the switch.
    expect(onDisk()).toEqual({ display: 2, fraction: 3, sound: 'full' });
    expect(app.holo.setHologramWorkbench({ soundLevel: 0.25 }).workbench).toMatchObject({ sound: 'full', soundLevel: 0.25 });
    expect(onDisk()).toEqual({ display: 2, fraction: 3, sound: 'full', soundLevel: 0.25 });
    expect(app.holo.setHologramWorkbench({ sound: 'off', soundLevel: 0 }).workbench).toMatchObject({ sound: 'off', soundLevel: 0 });
    expect(onDisk()).toEqual({ display: 2, fraction: 3, sound: 'off', soundLevel: 0 });
    expect((JSON.parse(readFileSync(settingsPath(), 'utf8')) as { hologram: { enabled: boolean } }).hologram.enabled).toBe(true);
    // The next run: nothing but the file remembers it.
    const next = await start(undefined, false);
    expect(next.bench()).toMatchObject({ on: false, setting: 2, fraction: 3, sound: 'off', soundLevel: 0 });
  });

  it('a request that carries only a sound moves nothing: not in the window, not while the window fills a display', async () => {
    h.monitors = [ONE, TWO];
    const app = await start();
    const place = app.win.getBounds();
    expect(app.holo.setHologramWorkbench({ sound: 'full' }).workbench).toMatchObject({ on: false, sound: 'full' });
    expect(app.win.calls).toEqual([]);
    expect(app.win.getBounds()).toEqual(place);

    // Fullscreen, as the Workbench: the stand-in does see a layout when there is one.
    expect(app.holo.setHologramWorkbench({ on: true }).workbench).toMatchObject({ on: true, display: 1, sound: 'full' });
    expect(app.win.calls).toEqual(expect.arrayContaining(['setBounds', 'show', 'focus']));
    expect(app.win.getBounds()).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    app.win.calls.length = 0;
    // Now the sound, three ways: still on, the same display, and the window was not asked for a thing.
    expect(app.holo.setHologramWorkbench({ sound: 'off' }).workbench).toMatchObject({ on: true, display: 1, sound: 'off' });
    expect(app.holo.setHologramWorkbench({ soundLevel: 0.5 }).workbench).toMatchObject({ on: true, display: 1, soundLevel: 0.5 });
    expect(app.holo.setHologramWorkbench({ sound: 'subtle', soundLevel: 1 }).workbench).toMatchObject({ on: true, display: 1, sound: 'subtle', soundLevel: 1 });
    expect(app.win.calls).toEqual([]);
    expect(app.win.getBounds()).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    // CONTROL: asking for the layout again does re-lay it (the D key), so the silence above is the sound's.
    expect(app.holo.setHologramWorkbench({ display: 'next' }).workbench).toMatchObject({ on: true, display: 2, sound: 'subtle', soundLevel: 1 });
    expect(app.win.calls).toContain('setBounds');
    // And a sound beside a layout request does both.
    app.win.calls.length = 0;
    expect(app.holo.setHologramWorkbench({ on: false, sound: 'full' }).workbench).toMatchObject({ on: false, sound: 'full' });
    expect(app.win.calls).toContain('setBounds');
    expect(app.win.getBounds()).toEqual(place);
  });

  it('a bad value is refused in words, whole, and nothing is written or moved', async () => {
    h.monitors = [ONE];
    const app = await start({ hologram: { workbench: { sound: 'full', soundLevel: 0.4 } } });
    const before = readFileSync(settingsPath(), 'utf8');
    for (const bad of [{ sound: 'LOUD' }, { sound: true }, { soundLevel: 11 }, { soundLevel: -1 }, { soundLevel: '0.5' }, { soundLevel: Number.NaN }, { inside: 'yes' }]) {
      expect(() => app.holo.setHologramWorkbench(bad), JSON.stringify(bad)).toThrow(/hologram:setWorkbench NEEDS .*\{ sound: "off" \| "subtle" \| "full" \}, \{ soundLevel: 0\.\.1 \} OR \{ inside \}/);
    }
    // A good word beside a bad one is refused WHOLE: the good half is not written, the window is not laid out.
    expect(() => app.holo.setHologramWorkbench({ sound: 'off', soundLevel: 2 })).toThrow(/NEEDS/);
    expect(() => app.holo.setHologramWorkbench({ on: true, sound: 'LOUD' })).toThrow(/NEEDS/);
    expect(() => app.holo.setHologramWorkbench({ inside: true, soundLevel: 9 })).toThrow(/NEEDS/);
    expect(readFileSync(settingsPath(), 'utf8')).toBe(before);
    expect(app.win.calls).toEqual([]);
    expect(app.bench()).toMatchObject({ on: false, sound: 'full', soundLevel: 0.4 });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);

    // The writer itself checks again, for whoever calls it: in words, never clamped to something near.
    expect(app.settings.setHologramWorkbenchSound({ sound: 'LOUD' as never })).toEqual({ ok: false, error: 'THE WORKBENCH SOUND IS off, subtle, full — NOT "LOUD"' });
    expect(app.settings.setHologramWorkbenchSound({ soundLevel: 1.5 })).toEqual({ ok: false, error: 'THE WORKBENCH SOUND LEVEL IS A NUMBER FROM 0 TO 1 — NOT 1.5' });
    expect(app.settings.setHologramWorkbenchSound({})).toMatchObject({ ok: false });
    expect(readFileSync(settingsPath(), 'utf8')).toBe(before);
    expect(app.settings.setHologramWorkbenchSound({ soundLevel: 1 })).toEqual({ ok: true });
    expect(onDisk()).toEqual({ sound: 'full', soundLevel: 1 });
  });

  it('a smoke capture writes nothing, and the status says what IS saved, not what was asked', async () => {
    const app = await start({ hologram: { workbench: { sound: 'off' } } }, false);
    const before = readFileSync(settingsPath(), 'utf8');
    const smoke = app.holo.openHologramForSmoke();
    expect(app.holo.setHologramWorkbench({ sound: 'full', soundLevel: 0.9 }).workbench).toMatchObject({ sound: 'off', soundLevel: WORKBENCH_DEFAULT_SOUND_LEVEL });
    expect(readFileSync(settingsPath(), 'utf8')).toBe(before);
    smoke.close();
  });
});

/* ────────────────────────── hands reach the globe wherever it is inside ────────────────────────── */

/** The hand feed, wired to the window module as index.ts and ipc.ts wire it. The gesture service is a recorder. */
function wire(holo: typeof import('../src/main/services/hologram-window.js')) {
  const routes: string[] = [];
  const sent: WorkbenchHandSample[] = [];
  const feed = createWorkbenchFeed({
    send: (sample) => { sent.push(sample); return true; },
    setRoute: (route) => { routes.push(route); },
    windowHasWorkbench: () => holo.hologramWorkbenchHasHands(),
    log: () => undefined
  });
  holo.onHologramClosed(() => feed.follow(false));
  holo.onHologramWorkbenchHands((has) => feed.follow(has));
  /** `hologram:setWorkbench` as ipc.ts answers it (its hands line). */
  const ask = (req: WorkbenchRequest): WorkbenchStatus => {
    const status = holo.setHologramWorkbench(req);
    feed.follow(holo.hologramWorkbenchHasHands());
    return status.workbench!;
  };
  let seq = 0;
  let t = 0;
  const frame = (hands: FrameHand[]): HandFrame => { t += FRAME; return metricFrame({ seq: seq++, tMs: t, hands }); };
  /** `ms` of camera frames, a hand in each. Returns how many. */
  const play = (ms: number): number => {
    const n = Math.round(ms / FRAME);
    for (let i = 0; i < n; i++) feed.frame(frame([metricHand(POSES.open, { at: [0.05, 0, 0] })]), 9000 + t);
    return n;
  };
  return { feed, routes, sent, ask, play };
}

describe('`inside`: main keeps the page\'s word, and the hands follow the globe, not the size of the window', () => {
  it('no display can be filled: fullscreen is refused in words and takes no hands; `inside: true` gives them, and the window stays where it is', async () => {
    const app = await start();
    const rig = wire(app.holo);
    const place = app.win.getBounds();
    expect(() => rig.ask({ on: true })).toThrow(/NO DISPLAY IS CONNECTED/);
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.feed.route()).toBe('desktop');
    expect(rig.play(300)).toBeGreaterThan(0);
    expect(rig.sent).toEqual([]);

    // The globe went inside in the window as it is, and the page said so.
    const answer = rig.ask({ inside: true });
    expect(answer).toMatchObject({ on: false, display: null });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(true);
    expect(rig.routes).toEqual(['workbench']);
    expect(app.win.calls).toEqual([]);
    expect(app.win.getBounds()).toEqual(place);
    // Samples flow, and go on flowing past the feed's own look, once a second, at whether the window still has them.
    const n = rig.play(2 * WORKBENCH_RECHECK_MS + 500);
    expect(rig.sent).toHaveLength(n);
    expect(rig.feed.route()).toBe('workbench');
    expect(rig.routes).toEqual(['workbench']);
  });

  it('what is not a word about the globe leaves it alone: a sound, the D key, asking again', async () => {
    const app = await start();
    const rig = wire(app.holo);
    rig.ask({ inside: true });
    rig.ask({ sound: 'full' });
    rig.ask({ soundLevel: 0.3 });
    rig.ask({ display: 'next' });
    rig.ask({ display: 'window' });
    rig.ask({ inside: true });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(true);
    expect(rig.routes).toEqual(['workbench']);
    expect(app.win.calls).toEqual([]);
    expect(rig.play(1500)).toBe(rig.sent.length);
  });

  it('coming out gives them back at once: `inside: false`, and `on: false`, which means out', async () => {
    const app = await start();
    const rig = wire(app.holo);
    rig.ask({ inside: true });
    rig.play(200);
    rig.ask({ inside: false });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.routes).toEqual(['workbench', 'desktop']);
    const n = rig.sent.length;
    rig.play(500);
    expect(rig.sent).toHaveLength(n);

    rig.ask({ inside: true });
    expect(rig.routes).toEqual(['workbench', 'desktop', 'workbench']);
    // The page's way out is `on: false` (useWorkbench.ts `putBack`): no layout to leave, and the word is cleared.
    expect(rig.ask({ on: false })).toMatchObject({ on: false });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.routes).toEqual(['workbench', 'desktop', 'workbench', 'desktop']);
    expect(app.win.calls).toEqual([]);
  });

  it('the page RELOADS, or its process dies: its word goes with it and the route is worked out again without a request or a frame', async () => {
    const app = await start();
    const rig = wire(app.holo);
    rig.ask({ inside: true });
    // Not a reload: the same document (a hash), and a frame that is not the page.
    app.win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    app.win.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(true);
    expect(rig.routes).toEqual(['workbench']);
    // A reload.
    app.win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.routes).toEqual(['workbench', 'desktop']);
    expect(rig.play(300)).toBeGreaterThan(0);
    expect(rig.sent).toEqual([]);
    // The page that came up says so again when its globe goes in again; then its process dies.
    rig.ask({ inside: true });
    app.win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.routes).toEqual(['workbench', 'desktop', 'workbench', 'desktop']);
  });

  it('the window CLOSES, by its button or any other way: cleared, and the window opened next starts outside', async () => {
    const app = await start();
    const rig = wire(app.holo);
    rig.ask({ inside: true });
    expect(app.holo.closeHologram()).toEqual({ ok: true });
    expect(app.win.destroyed).toBe(true);
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.routes).toEqual(['workbench', 'desktop']);
    app.holo.showHologram(false);
    const second = h.FakeWindow.made[h.FakeWindow.made.length - 1]!;
    expect(second).not.toBe(app.win);
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.play(300)).toBeGreaterThan(0);
    expect(rig.sent).toEqual([]);
    // Destroyed without `close()` having been asked: the same.
    rig.ask({ inside: true });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(true);
    second.destroyed = true;
    second.emit('closed');
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.feed.route()).toBe('desktop');
    // And with no window there is nobody to have said it.
    app.holo.setHologramWorkbench({ inside: true });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
  });

  it('the fullscreen Workbench has the hands as it always did, and LEAVING it clears the word too: asked to, or its display unplugged', async () => {
    h.monitors = [ONE];
    const app = await start();
    const rig = wire(app.holo);
    expect(rig.ask({ on: true })).toMatchObject({ on: true, display: 1 });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(true);
    expect(rig.routes).toEqual(['workbench']);
    expect(rig.ask({ on: false })).toMatchObject({ on: false });
    expect(rig.routes).toEqual(['workbench', 'desktop']);

    // Both said (a page that goes fullscreen and says `inside` as well): one route, taken once.
    rig.ask({ on: true, inside: true });
    expect(rig.routes).toEqual(['workbench', 'desktop', 'workbench']);
    // Its display goes: the window is put back, the page is told to come out, and the hands are the desktop's (paused)
    // at once, although the page has not yet said a word.
    h.monitors = [];
    h.screen.emit('display-removed');
    expect(app.holo.hologramStatus().workbench).toMatchObject({ on: false, note: expect.stringContaining('WAS DISCONNECTED') });
    expect(app.win.webContents.sent).toContainEqual({ channel: 'hologram:control', payload: { op: 'workbench', on: false } });
    expect(app.holo.hologramWorkbenchHasHands()).toBe(false);
    expect(rig.routes).toEqual(['workbench', 'desktop', 'workbench', 'desktop']);
  });

  it('it is this run\'s and this page\'s: no setting holds it, and the status does not carry it', async () => {
    const app = await start();
    const rig = wire(app.holo);
    const answer = rig.ask({ inside: true });
    expect(answer).not.toHaveProperty('inside');
    expect(JSON.stringify(JSON.parse(readFileSync(settingsPath(), 'utf8')))).not.toMatch(/inside/);
    const next = await start(undefined, false);
    expect(next.holo.hologramWorkbenchHasHands()).toBe(false);
  });
});
