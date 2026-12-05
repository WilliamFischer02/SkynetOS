import { PixelFrame, rasteriseCloud, type CloudPalette, type CloudScene, type CloudScratch } from './vault-raster.js';

/**
 * THE MATRIX'S GLASS (2026-12-05): the dot matrix drawn as a round lens, for the JARVIS window's
 * matrix beside the globe and the Workbench's HUD (src/renderer/hologram/matrix-front.ts). Pure.
 *
 * The shared rasteriser (vault-raster.ts, the console's too) fits the unit ball into a third of its
 * frame's side: right for a panel, too small for a lens. So the cloud is laid out in a larger,
 * virtual square centred on the frame (`ShiftedFrame`), a whole number of pixels bigger on each
 * side, and only the frame is drawn into: the cloud then fills the glass, and every pixel is still a
 * whole pixel of the frame, at the same scale. Nothing is resampled.
 *
 * What is drawn: nothing outside the glass (the caller's transparent pixels), the ground inside it,
 * a one-pixel rim, the cloud, and a ring round the focused file when something else is looked at.
 */

/** The largest a point of the unit ball lands from the centre, as a part of the frame's side (vault-graph.ts `projectCloud`: 0.326). */
export const CLOUD_REACH = 0.33;

/** The glass's radius in a frame of this side. */
export function lensRim(side: number): number {
  return Math.max(3, (side >> 1) - 1);
}

/** How many pixels the virtual square overhangs the frame on each side, so the cloud (and its biggest dot) fills the glass. */
export function lensOverhang(side: number, maxRadius: number): number {
  const virtual = Math.floor((lensRim(side) - 2 - maxRadius) / CLOUD_REACH);
  return Math.max(0, Math.floor((virtual - side) / 2));
}

/** A frame seen through a larger square: what is drawn at (x, y) lands at (x - off, y - off), clipped as the frame clips. */
export class ShiftedFrame {
  readonly data: Uint32Array;
  readonly width: number;
  readonly height: number;

  constructor(private readonly inner: PixelFrame, private readonly off: number) {
    this.data = inner.data;
    this.width = inner.width + 2 * off;
    this.height = inner.height + 2 * off;
  }

  clear(colour: number): void { this.inner.clear(colour); }
  set(x: number, y: number, colour: number): void { this.inner.set(x - this.off, y - this.off, colour); }
  line(x0: number, y0: number, x1: number, y1: number, colour: number, level = 1): void {
    this.inner.line(Math.round(x0) - this.off, Math.round(y0) - this.off, Math.round(x1) - this.off, Math.round(y1) - this.off, colour, level);
  }
  disc(cx: number, cy: number, r: number, colour: number): void { this.inner.disc(cx - this.off, cy - this.off, r, colour); }
  dot(cx: number, cy: number, diameter: number, colour: number, density = 1): void { this.inner.dot(cx - this.off, cy - this.off, diameter, colour, density); }
  ring(cx: number, cy: number, r: number, colour: number): void { this.inner.ring(cx - this.off, cy - this.off, r, colour); }
}

export interface LensView {
  yaw: number;
  pitch: number;
  /** The biggest dot's radius (`lensDotRadius`): its diameter, 2r + 1, is the top of the size scale. */
  maxRadius: number;
  /** The note looked at (hovered, picked, else the focused file): bright, its links in ink. */
  focus: number | null;
  /** The note picked, ringed when it is not the one looked at. */
  selected: number | null;
  /** The focused file: a ring of its own while something else is looked at. */
  marked: number | null;
  /** The rim's colour (the caller's: quiet, looked at, focused, a fault). */
  rim: number;
}

/**
 * The biggest dot's radius for a lens this many picture pixels across (2026-12-05, clarity): a
 * 7-pixel dot from 60 up (the HUD's 75, the corner's 68), so the size scale has seven steps; 9 from
 * 120; 5 below 60.
 */
export const lensDotRadius = (side: number): number => (side >= 120 ? 4 : side >= 60 ? 3 : 2);

let lastShifted: ShiftedFrame | null = null;
let lastFrame: PixelFrame | null = null;
let lastOff = -1;

/**
 * Draw the lens into `frame` (cleared to transparent first). `scene` null: the empty glass. Returns
 * where each dot landed IN THE FRAME's pixels (x, y, depth), into `scratch.projected` when it is
 * given: what `nearestPoint` and `stepInScreen` pick from.
 */
export function drawLens(frame: PixelFrame, scene: CloudScene | null, view: LensView, palette: CloudPalette, scratch?: CloudScratch): Float32Array {
  const cx = frame.width >> 1;
  const cy = frame.height >> 1;
  const rim = lensRim(Math.min(frame.width, frame.height));
  frame.clear(0);
  frame.disc(cx, cy, rim, palette.bg);
  frame.ring(cx, cy, rim, view.rim);
  const n = scene ? scene.nodes.length : 0;
  if (!scene || n === 0) return scratch?.projected ?? new Float32Array(0);
  const off = lensOverhang(Math.min(frame.width, frame.height), view.maxRadius);
  // One view of the frame, kept while the frame and the overhang stay: a turning lens makes no object a frame.
  if (!lastShifted || lastFrame !== frame || lastOff !== off) {
    lastShifted = new ShiftedFrame(frame, off);
    lastFrame = frame;
    lastOff = off;
  }
  const projected = rasteriseCloud(lastShifted as unknown as PixelFrame, scene, {
    yaw: view.yaw, pitch: view.pitch, maxRadius: view.maxRadius, focus: view.focus, selected: view.selected, marked: view.marked, background: null
  }, palette, scratch);
  // Into the frame's own pixels, so a pointer is matched where the dot is drawn.
  for (let i = 0; i < n; i++) {
    projected[i * 3] = projected[i * 3]! - off;
    projected[i * 3 + 1] = projected[i * 3 + 1]! - off;
  }
  if (view.marked !== null && view.marked < n && view.marked !== view.focus) {
    frame.ring(Math.round(projected[view.marked * 3]!), Math.round(projected[view.marked * 3 + 1]!), 4, palette.text);
  }
  return projected;
}
