import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, screen, type WebContents } from 'electron';
import {
  HOLOGRAM_WINDOW_MAX,
  HOLOGRAM_WINDOW_MIN,
  clampHologramSize,
  deskBounds,
  readHologramSize,
  sizeStepForKey,
  stepHologramSize,
  type HologramSize,
  type HologramStatus
} from '@shared/hologram.js';
import type { HologramControl } from '@shared/hologram-control.js';
import type { HoloScene } from '@shared/holo-scene.js';
import { restoreWindowState } from '@shared/window-state.js';
import { getSettings, setHologramDesk as writeHologramDesk, setHologramEnabled as writeHologramEnabled, setHologramSize as writeHologramSize } from './settings.js';
import { desktopStatus, haltPlan } from './desktop.js';
import { stopSpeaking } from './speech.js';
import { setVoiceEnabled } from './voice.js';
import { prewarmAllClaude } from './headless-claude.js';

/**
 * JARVIS Voice: the hologram window (docs/11-JARVIS-VOICE.md).
 *
 * A frameless window that shows the globe and takes a typed command. It is a VIEW: main pushes it
 * the voice, speech and desktop events it already pushes the board (index.ts fans them out), plus
 * the levels (`speech:levels`, `voice:levels`), the scene (`hologram:scene`) and voice-driven
 * controls (`hologram:control`). It may call only HOLOGRAM_ALLOWED (packages/shared/ipc.ts). It
 * has no partition and asks for no media permission: the microphone stays with the capture window
 * (services/voice.ts), so docs/07 "Voice" is unchanged by this window being on screen.
 *
 * Two ways out, since 2026-09-26 (William: "a close button that fully closes the window"):
 *   - CLOSE (`hologram:close`) destroys the window. Voice and speech keep running; the VOICE button
 *     or the next start brings it back, because `hologram.enabled` is untouched.
 *   - SHUT DOWN (`hologram:shutdown`, "Jarvis, shut yourself down") closes it, switches the
 *     microphone off (the hard mute), stops speaking, halts any desktop plan, and writes
 *     `hologram.enabled: false`. Never the computer, never SkynetOS.
 * The OS-level close (Alt+F4) still minimises, as before.
 *
 * Voice only, since 2026-11-11 (William: "allow the JARVIS Voice program to run independently of
 * SkynetOS's main board being open"): this window no longer lives and dies with the board. It opens
 * on its own with `--voice-only` (`showHologram`, which writes no setting), and whether SkynetOS
 * quits when it closes is index.ts's call (`onHologramClosed`, `shouldQuitOnClose` in
 * packages/shared/voice-only.ts). Its grant is unchanged: HOLOGRAM_ALLOWED, board or no board.
 *
 * DESK layout (`hologram:setDesk`): the window moves to monitor one, full work-area height at the
 * right edge, 0.6 wide per tall; off, it goes back to the square bottom-right of the primary
 * display. Monitor numbering is `packages/shared/desktop.ts`'s, read through `desktopStatus()`.
 *
 * Resizable since 2026-09-27 (William: "trouble scaling the jarvis voice window ... its buttons
 * are quite squashed"). Frameless with `thickFrame`, so Windows gives it its own resize borders;
 * the page also draws a size grip that calls `hologram:setSize`, and Ctrl+= / Ctrl+- / Ctrl+0 step
 * it here in `before-input-event`. 320-1600 DIPs a side. ONE writer saves `hologram.size`: the
 * `resize` handler below, 300 ms after the last change, never in DESK. A bare number in the file
 * is the old square and is migrated to `{ w, h }` once, with a 240 bumped to the 480 default.
 */

const MARGIN = 16;
const SAVE_DEBOUNCE_MS = 600;
const SIZE_SAVE_DEBOUNCE_MS = 300;

let win: BrowserWindow | null = null;
let quitting = false;
/** A smoke capture (smoke-hologram.ts) owns this window: nothing it does is saved. */
let smoke = false;
let quitHooked = false;
/**
 * The OS close is minimise until the app is going. Hooked by whichever comes first, `initHologramWindow`
 * or the first window: since 2026-11-11 the tray, a second `--voice-only` launch or Voice only can
 * open the window before the deferred `initHologramWindow` has run, and without this a quit would be
 * stopped by the window minimising itself instead of closing.
 */
function hookQuit(): void {
  if (quitHooked) return;
  quitHooked = true;
  app.once('before-quit', () => { quitting = true; });
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let sizeTimer: ReturnType<typeof setTimeout> | null = null;
let sizeMigrated = false;
let desk = false;
/**
 * SPLIT layout (2026-09-27, window-split.ts): JARVIS on the right of monitor one beside a chip's
 * terminal. Per app run: never written to settings, so `hologram.desk` and `hologram.size` keep
 * what they held, and leaving it restores DESK or the saved size.
 */
let split: { x: number; y: number; width: number; height: number } | null = null;
/** DESK or SPLIT own the bounds: nothing is saved and the grip does not resize. */
const laidOut = (): boolean => desk || split !== null;
let sceneOff: (() => void) | null = null;
/** The last scene pushed, replayed to a window that was still loading when it arrived. */
let lastScene: HoloScene | null = null;
/** Told when the window has closed for real (not a minimise, not the app quitting): index.ts decides whether to quit. */
const closedListeners = new Set<() => void>();

function stateFile(): string {
  return join(app.getPath('userData'), 'hologram-window.json');
}

/**
 * The saved size, `{ w, h }` DIPs. The first read of a run migrates the old bare number: written
 * back as `{ w, h }` so the bump of a pre-480 240 happens once, and said in the log.
 */
function savedSize(): HologramSize {
  const raw = getSettings().hologram.size;
  const read = readHologramSize(raw);
  if (read.legacy && !sizeMigrated) {
    sizeMigrated = true;
    const written = writeHologramSize(read.size);
    if (read.bumped) console.log(`[hologram] hologram.size ${String(raw)} is from before the 480 default: bumped once to ${read.size.w}x${read.size.h}${written.ok ? ', saved as { w, h }' : ` (not saved: ${written.error})`}`);
    else console.log(`[hologram] hologram.size ${String(raw)} migrated to { w: ${read.size.w}, h: ${read.size.h} }`);
  }
  return read.size;
}

/**
 * Bottom-right of a work area, the size cut to fit it: a size saved on a large monitor opened on a
 * small one used to put the window's top (and its CLOSE) above the screen (bug sweep 2026-09-27).
 */
function cornerOf(work: { x: number; y: number; width: number; height: number }, size: HologramSize): { x: number; y: number; width: number; height: number } {
  const width = Math.min(size.w, Math.max(1, work.width - 2 * MARGIN));
  const height = Math.min(size.h, Math.max(1, work.height - 2 * MARGIN));
  return { x: Math.max(work.x, work.x + work.width - width - MARGIN), y: Math.max(work.y, work.y + work.height - height - MARGIN), width, height };
}

/** Bottom-right of the primary display's work area, or where William last put it if still on screen. */
function initialBounds(size: HologramSize): { x: number; y: number; width: number; height: number } {
  const work = screen.getPrimaryDisplay().workArea;
  const fallback = cornerOf(work, size);
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(stateFile(), 'utf8')); } catch { /* first run */ }
  const areas = screen.getAllDisplays().map((d) => d.workArea);
  const dims = { width: size.w, height: size.h };
  const saved = restoreWindowState(raw, areas, dims, dims);
  return saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y, width: size.w, height: size.h } : fallback;
}

/** The only writer of `hologram.size`: the window's size 300 ms after it last changed, never in DESK. */
function saveSize(): void {
  sizeTimer = null;
  if (smoke) return;
  if (!win || win.isDestroyed() || win.isMinimized() || laidOut()) return;
  const b = win.getBounds();
  const next = clampHologramSize({ w: b.width, h: b.height });
  const current = readHologramSize(getSettings().hologram.size).size;
  if (current.w === next.w && current.h === next.h) return;
  const written = writeHologramSize(next);
  if (!written.ok) console.warn('[hologram] could not save the window size:', written.error);
}

/** Resize to `size`, keeping the top-left where it is. Not in DESK. */
function resizeTo(size: HologramSize): void {
  if (!win || win.isDestroyed() || laidOut()) return;
  const b = win.getBounds();
  const next = clampHologramSize(size);
  if (b.width === next.w && b.height === next.h) return;
  win.setBounds({ x: b.x, y: b.y, width: next.w, height: next.h }, false);
}

/** The square window's constraints, lifted in DESK so a tall monitor is not clipped at 1600. */
function constrain(target: BrowserWindow, forDesk: { width: number; height: number } | null): void {
  if (forDesk) {
    target.setMinimumSize(Math.min(HOLOGRAM_WINDOW_MIN, forDesk.width), Math.min(HOLOGRAM_WINDOW_MIN, forDesk.height));
    target.setMaximumSize(Math.max(HOLOGRAM_WINDOW_MAX, forDesk.width), Math.max(HOLOGRAM_WINDOW_MAX, forDesk.height));
  } else {
    target.setMinimumSize(HOLOGRAM_WINDOW_MIN, HOLOGRAM_WINDOW_MIN);
    target.setMaximumSize(HOLOGRAM_WINDOW_MAX, HOLOGRAM_WINDOW_MAX);
  }
}

function savePlace(): void {
  if (smoke) return;
  if (!win || win.isDestroyed() || win.isMinimized() || laidOut()) return;
  const b = win.getBounds();
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(stateFile(), JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: false }, null, 2), 'utf8');
  } catch (err) {
    console.warn('[hologram] could not save the window place:', (err as Error).message);
  }
}

/** Cancel the OS display scale, as the board and face windows do, so frame pixels are device pixels. */
function neutralize(target: BrowserWindow): void {
  const scale = screen.getDisplayNearestPoint(target.getBounds()).scaleFactor || 1;
  target.webContents.setZoomFactor(1 / scale);
}

function create(): BrowserWindow {
  hookQuit();
  const settings = getSettings();
  const size = savedSize();
  const bounds = initialBounds(size);
  const display = screen.getDisplayMatching(bounds);
  const ui = Math.min(3, Math.max(1, Math.round(display.scaleFactor || 1)));
  const created = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    // Resizable since 2026-09-27. thickFrame gives a frameless window Windows' own resize borders.
    resizable: true,
    thickFrame: true,
    minWidth: HOLOGRAM_WINDOW_MIN,
    minHeight: HOLOGRAM_WINDOW_MIN,
    maxWidth: HOLOGRAM_WINDOW_MAX,
    maxHeight: HOLOGRAM_WINDOW_MAX,
    maximizable: false,
    minimizable: true,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: settings.hologram.alwaysOnTop !== false,
    title: 'JARVIS',
    backgroundColor: '#04090F',
    webPreferences: {
      // docs/07, exactly as the board and face windows: the same bridge and no more. No partition:
      // this page gets no microphone and no camera, ever.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(__dirname, '../preload/index.cjs')
    }
  });
  created.on('page-title-updated', (event) => event.preventDefault());
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', (event, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL'];
    if (!(dev && url.startsWith(dev))) event.preventDefault();
  });
  created.webContents.on('did-finish-load', () => {
    neutralize(created);
    // A scene that arrived while the page was loading was dropped by `sendToHologram`; the globe
    // would otherwise stay empty until the next change, which may be minutes away.
    if (lastScene && !created.isDestroyed()) created.webContents.send('hologram:scene', lastScene);
  });
  created.once('ready-to-show', () => { if (!created.isDestroyed()) created.showInactive(); });

  // The OS close (Alt+F4, the taskbar) is minimise, unless the app itself is going. The window's
  // own CLOSE button goes through `closeHologram`, which really closes.
  created.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    created.minimize();
  });
  created.on('moved', () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(savePlace, SAVE_DEBOUNCE_MS);
  });
  // A border drag, the grip (`hologram:setSize`) or a Ctrl step all end here: the one writer.
  created.on('resize', () => {
    if (laidOut()) return;
    if (sizeTimer) clearTimeout(sizeTimer);
    sizeTimer = setTimeout(saveSize, SIZE_SAVE_DEBOUNCE_MS);
  });
  // Ctrl+= / Ctrl+- step the size by 80, Ctrl+0 returns to 480. Taken here, before the page and
  // before any menu accelerator, so the keys never zoom the page off its whole-pixel scale.
  created.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const step = sizeStepForKey(input);
    if (step === null) return;
    event.preventDefault();
    if (laidOut() || created.isDestroyed()) return;
    const b = created.getBounds();
    resizeTo(stepHologramSize({ w: b.width, h: b.height }, step));
  });
  created.on('closed', () => {
    if (win === created) win = null;
    if (quitting) return;
    for (const listener of closedListeners) {
      try { listener(); } catch (err) { console.warn('[hologram] a closed listener threw:', (err as Error).message); }
    }
  });

  // SKYNET_PERF=1 starts the window with its frame-time readout on (Ctrl+Shift+P toggles it there).
  const hash = `hologram?ui=${ui}&w=${size.w}&h=${size.h}${settings.streamMode ? '&stream=1' : ''}${process.env['SKYNET_PERF'] ? '&perf=1' : ''}`;
  const dev = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && dev) void created.loadURL(`${dev}#${hash}`);
  else void created.loadFile(join(__dirname, '../renderer/index.html'), { hash });
  return created;
}

function open(): void {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.showInactive();
    return;
  }
  win = create();
  if (split) applySplit(split);
  else if (desk) applyDesk(true);
}

function close(): void {
  if (!win || win.isDestroyed()) { win = null; return; }
  const target = win;
  win = null;
  target.removeAllListeners('close');
  target.close();
}

/* ────────────────────────── DESK layout ────────────────────────── */

/** Monitor one's work area per desktop.ts's numbering, or the primary display's. */
function monitorOneWork(): { x: number; y: number; width: number; height: number } {
  try {
    const one = desktopStatus().monitors.find((m) => m.index === 1);
    if (one) return one.work;
  } catch { /* the desktop service may not be up */ }
  return screen.getPrimaryDisplay().workArea;
}

function applyDesk(on: boolean): void {
  if (!win || win.isDestroyed()) return;
  if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
  if (on) {
    const b = deskBounds(monitorOneWork());
    constrain(win, b);
    win.setBounds(b, false);
  } else {
    // Leaving DESK restores the saved size, bottom-right of the primary display as before.
    const size = savedSize();
    const work = screen.getPrimaryDisplay().workArea;
    constrain(win, null);
    win.setBounds(cornerOf(work, size), false);
  }
  neutralize(win);
}

/* ────────────────────────── the public surface ────────────────────────── */

export function isHologramSender(sender: WebContents): boolean {
  return win !== null && !win.isDestroyed() && sender === win.webContents;
}

/** For index.ts: where voice, speech and desktop events are fanned out to. */
export function hologramWindow(): BrowserWindow | undefined {
  return win && !win.isDestroyed() ? win : undefined;
}

/** Push one event to the hologram window, if it is up. Levels, scene and controls come through here. */
export function sendToHologram<T>(event: 'speech:levels' | 'voice:levels' | 'hologram:scene' | 'hologram:control', payload: T): boolean {
  const target = hologramWindow();
  if (!target || target.webContents.isLoading()) return false;
  target.webContents.send(event, payload);
  return true;
}

/** A spoken command for a control in the window (packages/shared/hologram-control.ts). */
export function controlHologram(control: HologramControl): { ok: boolean; error?: string } {
  if (control.op === 'close') return closeHologram();
  if (control.op === 'shutdown') return shutdownHologram();
  if (control.op === 'minimise') return minimizeHologram();
  if (!hologramWindow()) open();
  return sendToHologram('hologram:control', control) ? { ok: true } : { ok: false, error: 'THE JARVIS WINDOW IS STILL LOADING' };
}

/** The scene producer (services/activity-feed.ts) calls this with every change. */
export function pushHologramScene(scene: HoloScene): void {
  lastScene = scene;
  sendToHologram('hologram:scene', scene);
}

export function hologramStatus(): HologramStatus {
  const s = getSettings().hologram;
  const live = win !== null && !win.isDestroyed();
  const b = live ? win!.getBounds() : null;
  return {
    enabled: s.enabled,
    open: live,
    minimized: live ? win!.isMinimized() : false,
    alwaysOnTop: live ? win!.isAlwaysOnTop() : s.alwaysOnTop !== false,
    desk,
    size: b ? { w: b.width, h: b.height } : readHologramSize(s.size).size,
    scaleFactor: b ? screen.getDisplayMatching(b).scaleFactor || 1 : 1
  };
}

/** Writes the setting AND acts on it now: opens the window, or closes it for good. */
export function setHologramEnabled(on: boolean): HologramStatus {
  const written = writeHologramEnabled(on);
  if (!written.ok) throw new Error(written.error ?? 'COULD NOT SAVE THE HOLOGRAM SETTING');
  if (on) open();
  else close();
  return hologramStatus();
}

/**
 * The VOICE button on the board: William asked for it to "directly open the Jarvis program". It
 * switches the window on if it is off (so it comes back at the next start too), opens or restores
 * it, and gives it focus, which `open()` deliberately does not do on its own.
 */
export function openHologram(): HologramStatus {
  if (!getSettings().hologram.enabled) {
    const written = writeHologramEnabled(true);
    if (!written.ok) throw new Error(written.error ?? 'COULD NOT SAVE THE HOLOGRAM SETTING');
  }
  open();
  // The planner and conversation processes start now, so the first sentence does not pay the CLI start.
  prewarmAllClaude();
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  return hologramStatus();
}

/**
 * Open (or restore) the window WITHOUT writing `hologram.enabled`: `--voice-only` at launch, a second
 * `--voice-only` launch, and the tray's "JARVIS Voice only". A launch flag changes nothing in
 * settings.json, so the next ordinary start opens the window only if William switched it on.
 * `focus` brings it forward (a second launch, the tray); at launch it is shown without focus.
 */
export function showHologram(focus: boolean): HologramStatus {
  open();
  prewarmAllClaude();
  if (focus && win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  return hologramStatus();
}

/** index.ts: called each time the window closes for real (CLOSE, SHUT DOWN, the switch). */
export function onHologramClosed(listener: () => void): () => void {
  closedListeners.add(listener);
  return () => closedListeners.delete(listener);
}

export function minimizeHologram(): { ok: boolean } {
  if (!win || win.isDestroyed()) return { ok: false };
  win.minimize();
  return { ok: true };
}

/** The window's CLOSE button: the window goes, everything behind it keeps running. */
export function closeHologram(): { ok: boolean } {
  if (!win || win.isDestroyed()) { win = null; return { ok: false }; }
  savePlace();
  close();
  return { ok: true };
}

/**
 * "Jarvis, shut yourself down": the JARVIS Voice program, never the machine. Microphone off (the
 * hard mute), nothing more said, any desktop plan halted, the window closed and not reopened at the
 * next start. SkynetOS itself is untouched while the board is open; with no board open (Voice only)
 * nothing is left running, so index.ts quits it (`shouldQuitOnClose`).
 */
export function shutdownHologram(): { ok: boolean } {
  try { haltPlan(); } catch { /* no plan */ }
  try { stopSpeaking(); } catch { /* no sidecar */ }
  try { setVoiceEnabled(false); } catch (err) { console.warn('[hologram] shutdown: voice off failed:', (err as Error).message); }
  const written = writeHologramEnabled(false);
  if (!written.ok) console.warn('[hologram] shutdown: could not write hologram.enabled:', written.error);
  desk = false;
  split = null;
  close();
  return { ok: true };
}

/**
 * DESK layout on or off. Since 2026-09-27 the choice is written to `hologram.desk` and restored at
 * the next start (`initHologramWindow`), so a window left on monitor one at full height comes back
 * there. A failed write is logged; the layout still changes for this run.
 */
export function setHologramDesk(on: boolean): HologramStatus {
  desk = on;
  split = null;
  const written = writeHologramDesk(on);
  if (!written.ok) console.warn('[hologram] could not remember the DESK layout:', written.error);
  applyDesk(on);
  return hologramStatus();
}

/**
 * The size grip (`hologram:setSize`, from the window itself): resize to `{ w, h }` DIPs, clamped.
 * It only sizes the window; the `resize` handler saves it. Refused in DESK, which owns the bounds.
 */
export function setHologramSize(size: unknown): HologramStatus {
  if (desk) throw new Error('THE WINDOW IS IN DESK LAYOUT — SWITCH DESK OFF TO RESIZE IT');
  if (split) throw new Error('THE WINDOW IS BESIDE A TERMINAL — SAY "LEAVE SPLIT SCREEN" TO RESIZE IT');
  resizeTo(clampHologramSize(size));
  return hologramStatus();
}

/** Wire the scene producer once it exists; idempotent. Called from index.ts after the feed starts. */
export function attachHologramScene(subscribe: (cb: (scene: HoloScene) => void) => () => void): void {
  if (sceneOff) sceneOff();
  sceneOff = subscribe((scene) => pushHologramScene(scene));
}

/** At app.whenReady: the window comes up with the app when William has switched it on. */
export function initHologramWindow(): void {
  hookQuit();
  // DESK layout as it was left (hologram.desk); `open()` applies it to the new window.
  desk = getSettings().hologram.desk === true;
  if (getSettings().hologram.enabled) open();
}

/** At will-quit: the window is ours and goes with the app. */
export function closeHologramWindow(): void {
  quitting = true;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (sizeTimer) { clearTimeout(sizeTimer); saveSize(); }
  if (sceneOff) { sceneOff(); sceneOff = null; }
  close();
}

/* ────────────────────────── SPLIT layout (2026-09-27, window-split.ts) ────────────────────────── */

function applySplit(bounds: { x: number; y: number; width: number; height: number }): void {
  if (!win || win.isDestroyed()) return;
  if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
  constrain(win, bounds);
  win.setBounds(bounds, false);
  neutralize(win);
}

/**
 * SPLIT on (`bounds`, DIPs, from `splitBounds` on monitor one) or off (null). A layout of its own:
 * DESK is not written or cleared, and leaving SPLIT goes back to DESK if it was on, else to the
 * saved size bottom-right, exactly as leaving DESK does. Opens the window if it is closed.
 */
export function setHologramSplit(bounds: { x: number; y: number; width: number; height: number } | null): { ok: boolean; split: boolean } {
  if (bounds) {
    // Never narrower than the window's minimum, and never past the right edge it was given: on a
    // narrow monitor one it overlaps the terminal a little instead (bug sweep 2026-09-27).
    const width = Math.max(HOLOGRAM_WINDOW_MIN, Math.round(bounds.width));
    const height = Math.max(HOLOGRAM_WINDOW_MIN, Math.round(bounds.height));
    split = { x: Math.round(bounds.x + bounds.width) - width, y: Math.round(bounds.y), width, height };
    if (!win || win.isDestroyed()) open();
    else applySplit(split);
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.showInactive(); }
    return { ok: true, split: true };
  }
  const was = split !== null;
  split = null;
  if (was) applyDesk(desk);
  return { ok: true, split: false };
}

export function hologramSplitActive(): boolean {
  return split !== null;
}

/* ────────────────────────── smoke capture (src/main/smoke-hologram.ts) ────────────────────────── */

/**
 * Open the window for a smoke capture and hand it over. Writes nothing: `hologram.enabled` is not
 * touched, no Claude process is pre-warmed, and the size and place savers are off for the run.
 * `close()` destroys the window without saving where it was.
 */
export function openHologramForSmoke(): { win: BrowserWindow; close: () => void } {
  smoke = true;
  open();
  const target = win;
  if (!target) throw new Error('the hologram window did not open');
  return {
    win: target,
    close: () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
      close();
      smoke = false;
    }
  };
}
