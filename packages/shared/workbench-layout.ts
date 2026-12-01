/**
 * The Workbench's layout (docs/14-WORKBENCH.md § Fullscreen): which display the JARVIS window fills,
 * at what fraction of it the picture is rendered, and where the window goes back to. Pure; main
 * (services/hologram-window.ts) does the moving, the renderer the drawing.
 *
 * Two settings, both under `hologram.workbench` in settings.json:
 *
 *   display   'window' (the default: whichever display the JARVIS window is on when it goes in) or a
 *             monitor number as desktop control counts them (packages/shared/desktop.ts
 *             `numberMonitors`: one is the primary, then left to right). NOTHING here assumes the
 *             primary: the owner has not chosen, and this desk has three displays of two shapes.
 *   fraction  N: the picture is rendered at 1/N of the display each way and every rendered pixel is
 *             drawn as an N x N block of whole device pixels. 1 is native. The default is the
 *             measured choice (docs/14 § The frame budget).
 *
 * And, since 2026-11-30, the Workbench's sound beside them: `sound` (off, subtle, full; absent is
 * subtle) and `soundLevel` (0..1; absent is WORKBENCH_DEFAULT_SOUND_LEVEL). Written, like `display`,
 * only by `hologram:setWorkbench`; they lay nothing out.
 */
import type { StationFile } from './workbench-nav.js';

export interface WorkbenchSettings {
  display: 'window' | number;
  fraction: number;
  /** `hologram.workbench.sound` and `.soundLevel` (workbench-sound.ts `readSoundSettings` reads them): absent is `subtle` at the default level. */
  sound?: WorkbenchSoundMode;
  soundLevel?: number;
}

/** The fractions offered. 4 is a 480 x 270 picture on a 1080p display: the floor of legible. */
export const WORKBENCH_FRACTIONS = [1, 2, 3, 4] as const;

/**
 * The default fraction, chosen by measurement on this desk's RTX 5070 (docs/14 § The frame budget):
 * 2 keeps the grid's lines two device pixels wide, the weight they have in the 480 px window, and
 * leaves the frame far inside the budget on both display shapes.
 */
export const WORKBENCH_DEFAULT_FRACTION = 2;

export const DEFAULT_WORKBENCH: WorkbenchSettings = Object.freeze({ display: 'window', fraction: WORKBENCH_DEFAULT_FRACTION });

export function clampFraction(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : WORKBENCH_DEFAULT_FRACTION;
  return Math.max(WORKBENCH_FRACTIONS[0], Math.min(WORKBENCH_FRACTIONS[WORKBENCH_FRACTIONS.length - 1]!, n));
}

/** `hologram.workbench` as it is in the file, made safe: a hand-typed "big" or 2.5 is the default, never a broken window. */
export function readWorkbenchSettings(raw: unknown): WorkbenchSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = o['display'];
  const display = typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 16 ? d : 'window';
  const out: WorkbenchSettings = { display, fraction: clampFraction(o['fraction']) };
  const s = o['sound'];
  // Anything that is not one of the three words is left out, and so is the default (`subtle`): never a silent `off`, never a loud guess.
  if (typeof s === 'string' && (WORKBENCH_SOUND_MODES as readonly string[]).includes(s)) out.sound = s as WorkbenchSoundMode;
  const level = o['soundLevel'];
  if (typeof level === 'number' && Number.isFinite(level)) out.soundLevel = Math.min(1, Math.max(0, level));
  return out;
}

/** A display, as far as the layout needs one: `MonitorInfo` (desktop.ts) fits. Bounds in DIPs. */
export interface WorkbenchDisplay {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  primary?: boolean;
  scale?: number;
  label?: string;
}

export interface Rect { x: number; y: number; width: number; height: number }

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** The display a window is on: the one holding its centre, else the one it overlaps most, else none. */
export function displayOfWindow(win: Rect, displays: readonly WorkbenchDisplay[]): WorkbenchDisplay | null {
  const cx = win.x + win.width / 2;
  const cy = win.y + win.height / 2;
  const holding = displays.find((d) => cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height);
  if (holding) return holding;
  let best: WorkbenchDisplay | null = null;
  let area = 0;
  for (const d of displays) {
    const a = overlap(win, d);
    if (a > area) { area = a; best = d; }
  }
  return best;
}

export interface DisplayChoice {
  display: WorkbenchDisplay | null;
  /** Said to the owner when the choice is not the one the setting asked for. */
  note?: string;
}

/**
 * Which display the Workbench fills. The setting's display when it is connected; otherwise the one
 * the window is on, and the note says so. With the window on no display at all (it can happen for a
 * moment as one is unplugged) the first there is. Never "the primary" by assumption.
 */
export function pickWorkbenchDisplay(setting: 'window' | number, displays: readonly WorkbenchDisplay[], win: Rect): DisplayChoice {
  if (!displays.length) return { display: null, note: 'NO DISPLAY IS CONNECTED — THE WORKBENCH STAYS IN THE WINDOW' };
  const here = displayOfWindow(win, displays) ?? displays[0]!;
  if (setting === 'window') return { display: here };
  const asked = displays.find((d) => d.index === setting);
  if (asked) return { display: asked };
  return { display: here, note: `DISPLAY ${setting} IS NOT CONNECTED — THE WORKBENCH IS ON DISPLAY ${here.index}` };
}

/** The display after `current` in number order, round again to the first: the D key. */
export function nextWorkbenchDisplay(current: number | null, displays: readonly WorkbenchDisplay[]): number | null {
  if (!displays.length) return null;
  const order = displays.map((d) => d.index).sort((a, b) => a - b);
  const at = current === null ? -1 : order.indexOf(current);
  return order[(at + 1) % order.length]!;
}

/** The Workbench's sound: `hologram.workbench.sound`. (workbench-sound.ts `SoundMode` is the same three words; test/workbench-meet.test.ts holds them equal.) */
export type WorkbenchSoundMode = 'off' | 'subtle' | 'full';
export const WORKBENCH_SOUND_MODES: readonly WorkbenchSoundMode[] = ['off', 'subtle', 'full'];
export const WORKBENCH_DEFAULT_SOUND: WorkbenchSoundMode = 'subtle';
/** `hologram.workbench.soundLevel` when the file says nothing, 0..1. (workbench-sound.ts `WB_SOUND.defaultLevel` is the same number; test/workbench-meet.test.ts holds them equal.) */
export const WORKBENCH_DEFAULT_SOUND_LEVEL = 0.8;

/** The next of the three, round again: the S key and the HUD's button. */
export function nextSoundMode(mode: WorkbenchSoundMode): WorkbenchSoundMode {
  return mode === 'subtle' ? 'full' : mode === 'full' ? 'off' : 'subtle';
}

/** The sound as it is SAVED, with what the file leaves out filled in: `subtle` at the default level. What the status carries. */
export function savedWorkbenchSound(settings: Pick<WorkbenchSettings, 'sound' | 'soundLevel'>): { sound: WorkbenchSoundMode; soundLevel: number } {
  return { sound: settings.sound ?? WORKBENCH_DEFAULT_SOUND, soundLevel: settings.soundLevel ?? WORKBENCH_DEFAULT_SOUND_LEVEL };
}

/** A change to the saved sound: either key, or both. */
export interface WorkbenchSoundChange { sound?: WorkbenchSoundMode; soundLevel?: number }

/**
 * A change to the saved sound, CHECKED, for the one writer (main's settings.ts `setHologramWorkbenchSound`).
 * A word that is not one of the three, a level that is not a number from 0 to 1, or nothing at all is
 * refused in words. Nothing is clamped and nothing is guessed: what is written is what was asked.
 */
export function checkWorkbenchSound(raw: unknown): { ok: true; change: WorkbenchSoundChange } | { ok: false; error: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const change: WorkbenchSoundChange = {};
  const s = o['sound'];
  if (s !== undefined) {
    if (typeof s !== 'string' || !(WORKBENCH_SOUND_MODES as readonly string[]).includes(s)) return { ok: false, error: `THE WORKBENCH SOUND IS ${WORKBENCH_SOUND_MODES.join(', ')} — NOT ${JSON.stringify(s) ?? String(s)}` };
    change.sound = s as WorkbenchSoundMode;
  }
  const level = o['soundLevel'];
  if (level !== undefined) {
    if (typeof level !== 'number' || !Number.isFinite(level) || level < 0 || level > 1) return { ok: false, error: `THE WORKBENCH SOUND LEVEL IS A NUMBER FROM 0 TO 1 — NOT ${typeof level === 'number' ? String(level) : JSON.stringify(level) ?? String(level)}` };
    change.soundLevel = level;
  }
  if (change.sound === undefined && change.soundLevel === undefined) return { ok: false, error: 'NO WORKBENCH SOUND TO SAVE — GIVE sound, soundLevel OR BOTH' };
  return { ok: true, change };
}

/**
 * What `hologram:setWorkbench` asks for. `display` also writes the setting; `on` alone does not.
 *
 * `sound` and `soundLevel` (2026-11-30) ask main to REMEMBER the Workbench's sound
 * (`hologram.workbench.sound`, `.soundLevel`); they lay nothing out.
 *
 * `inside` (2026-11-30) is the page saying where the GLOBE is, apart from where the WINDOW is: true
 * when it has gone inside in the window as it is (no display could be filled), false when it has come
 * out. Main routes hands by it: a globe that is inside has the hands, fullscreen or not. `on: true`
 * means inside too; `on: false` means out.
 */
export interface WorkbenchRequest {
  on?: boolean;
  display?: 'window' | 'next' | number;
  sound?: WorkbenchSoundMode;
  soundLevel?: number;
  inside?: boolean;
  /**
   * The eight stations to KEEP (2026-11-30, wave 3; workbench-nav.ts `StationFile`): main writes them
   * to userData and answers with them (`WorkbenchStatus.stations`). Read and checked by main's handler
   * (src/main/services/workbench-stations.ts), not by `readWorkbenchRequest`: they lay nothing out, and
   * a request that carries only this moves nothing.
   */
  stations?: StationFile;
}

/** What a request means, made safe: anything else is refused by main in words. */
export function readWorkbenchRequest(raw: unknown): WorkbenchRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const out: WorkbenchRequest = {};
  if (typeof o['on'] === 'boolean') out.on = o['on'];
  const d = o['display'];
  if (d === 'window' || d === 'next') out.display = d;
  else if (typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 16) out.display = d;
  else if (d !== undefined) return null;
  const s = o['sound'];
  if (typeof s === 'string' && (WORKBENCH_SOUND_MODES as readonly string[]).includes(s)) out.sound = s as WorkbenchSoundMode;
  else if (s !== undefined) return null;
  const level = o['soundLevel'];
  if (typeof level === 'number' && Number.isFinite(level) && level >= 0 && level <= 1) out.soundLevel = level;
  else if (level !== undefined) return null;
  if (typeof o['inside'] === 'boolean') out.inside = o['inside'];
  else if (o['inside'] !== undefined) return null;
  return out.on === undefined && out.display === undefined && out.sound === undefined && out.soundLevel === undefined && out.inside === undefined ? null : out;
}

/**
 * Whether the hands are the Workbench's, for main (src/main/services/workbench-hands.ts `follow`):
 * the window fills a display as the Workbench, OR the page has said its globe is inside in the window
 * as it is. One rule, here, so the page and main cannot mean two things by it.
 */
export function workbenchHasHands(layoutOn: boolean, insideInWindow: boolean): boolean {
  return layoutOn || insideInWindow;
}

/**
 * Whether a request asks for the WINDOW to be laid out at all. One that carries only `sound`,
 * `soundLevel` or `inside` moves nothing: main neither enters nor leaves the layout for it.
 */
export function workbenchRequestLaysOut(req: WorkbenchRequest): boolean {
  return req.on !== undefined || req.display !== undefined;
}

/**
 * The page's `inside` word after a request, for main to keep: `on: false` means out, whatever else it
 * says; otherwise its own `inside` when it gave one; otherwise what it last said.
 */
export function insideAfter(inside: boolean, req: WorkbenchRequest): boolean {
  if (req.on === false) return false;
  return req.inside ?? inside;
}

/** The Workbench layout as the window sees it (`HologramStatus.workbench`). */
export interface WorkbenchStatus {
  /** The window fills a display now. */
  on: boolean;
  /** Which, by number; null when it is off. */
  display: number | null;
  /** `hologram.workbench.display` as it is saved. */
  setting: 'window' | number;
  fraction: number;
  /** Every display connected, for the readout and the D key. */
  displays: { index: number; width: number; height: number; primary: boolean }[];
  /** One line when something is not as asked: a display that is gone, a fallback. */
  note?: string;
  /** `hologram.workbench.sound` and `.soundLevel` as they are saved. Absent from a main that does not send them yet: the window then holds `subtle` for the run. */
  sound?: WorkbenchSoundMode;
  soundLevel?: number;
  /**
   * The stations as main keeps them (userData/workbench-stations.json), in the ANSWER to
   * `hologram:setWorkbench` only. Absent: none saved yet, or the file could not be read (then
   * `stationsNote` says why, as it does when a save was refused).
   */
  stations?: StationFile;
  stationsNote?: string;
}

export const WORKBENCH_OFF: WorkbenchStatus = Object.freeze({ on: false, display: null, setting: 'window', fraction: WORKBENCH_DEFAULT_FRACTION, displays: [] });

/**
 * The size of the picture rendered for a canvas of w x h device pixels at 1/fraction: rounded UP, so
 * the N x N blocks cover the canvas and the last row or column is cropped rather than left black
 * (a 720 x 1280 display at 1/3 is 240 x 427, its top row one device pixel short).
 */
export function renderSize(width: number, height: number, fraction: number): { w: number; h: number } {
  const f = Math.max(1, Math.round(fraction) || 1);
  return { w: Math.max(1, Math.ceil(Math.max(1, width) / f)), h: Math.max(1, Math.ceil(Math.max(1, height) / f)) };
}

/**
 * Where the window goes when the Workbench closes: where it was, if that is still on a display;
 * otherwise the bottom-right of `fallback` (a work area), cut to fit, as the window's own start does.
 */
export function restoreBounds(before: Rect | null, displays: readonly WorkbenchDisplay[], fallback: Rect, margin = 16): Rect {
  if (before && displayOfWindow(before, displays)) {
    const cx = before.x + before.width / 2;
    const cy = before.y + before.height / 2;
    if (displays.some((d) => cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height)) return before;
  }
  const width = Math.min(before?.width ?? 480, Math.max(1, fallback.width - 2 * margin));
  const height = Math.min(before?.height ?? 480, Math.max(1, fallback.height - 2 * margin));
  return { x: Math.max(fallback.x, fallback.x + fallback.width - width - margin), y: Math.max(fallback.y, fallback.y + fallback.height - height - margin), width, height };
}
