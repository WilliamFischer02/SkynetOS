/**
 * The pointer: how far the Windows cursor moves when a palm moves, and where it may not go.
 *
 * docs/13-GESTURE.md § The pointer is the contract; this is the arithmetic. Five decisions, each
 * made for a reason that is not obvious from the formula.
 *
 * ── 1. The palm, in metres, and RELATIVE ─────────────────────────────────────────────────────────
 *
 * The pointer is the palm centre (the daemon's `palm`: median depth at landmarks 0, 5, 9, 13, 17),
 * not a fingertip, because a pinch moves fingertips and leaves the palm where it was
 * (gesture-control.ts measured 22% of the frame against none). And it is relative: the cursor moves
 * by how far the palm MOVED, not to where the palm IS. An absolute mapping needs the arm held out
 * wherever the cursor has to be, which is the most tiring posture there is; a relative one works
 * with the elbow on the desk, and "lift the mouse" comes free: while the hand is not engaged
 * nothing accumulates, so William can drop his hand, bring it back anywhere, and carry on from
 * where the cursor sits. That is the clutch. This file never decides WHEN the hand is engaged
 * (gesture-os.ts does); it only refuses to move unless told to follow.
 *
 * ── 2. One Euro in METRES, before the gain ───────────────────────────────────────────────────────
 *
 * The filter runs on the palm in metres and the gain is applied to what comes out. The other order
 * would be wrong twice: the gain depends on speed, so jitter in the input would be multiplied by up
 * to Gmax BEFORE being smoothed, and the filter's two parameters would mean something different at
 * every speed. In metres they have one meaning, and the jitter target in docs/13 (2 mm filtered) can
 * be checked against them directly.
 *
 * ── 3. A gain that depends on speed ──────────────────────────────────────────────────────────────
 *
 *     delta_px = G(v) · delta_palm_m · K        G(v) = Gmin + (Gmax − Gmin) / (1 + exp(−(v − v0) / w))
 *
 * Slow hands get low gain (precision: a 12 px close button), fast hands get high gain (reach: three
 * monitors, 4,560 px, without re-clutching). A sigmoid rather than a line because both ends should
 * be FLAT: precise work should not get twitchier as the hand speeds up slightly, and a fast sweep
 * should not keep accelerating. Every value is a *start* from docs/13, to be fitted to William in
 * calibration step 8, not a finding.
 *
 * ── 4. The desktop has holes ─────────────────────────────────────────────────────────────────────
 *
 * Three displays, measured on this desk on 2026-11-29: the 1920 x 1080 primary at the origin, a
 * second 1920 x 1080 to its LEFT and 82 px lower, and a 720 x 1280 portrait panel left of that and
 * lower again. So the virtual desktop starts at x = -2640, and its 4560 x 1433 bounding box contains
 * pixels no monitor shows: above the two left displays, below the two landscape ones. Windows will
 * not put the cursor in a hole; ask for one and it lands somewhere Windows chose. "Clamp to the
 * nearest display" sounds right and is not: slide along the bottom of the portrait panel and the
 * nearest display flips to its neighbour at some arbitrary distance, and the cursor leaps hundreds
 * of pixels upward on its own.
 *
 * So the clamp is a WALL, like the edge of a real screen. A target on any display is taken as it
 * is. A target in a hole is projected onto the display the cursor is ALREADY on. Projection onto a
 * rectangle that contains the previous point never moves the cursor further than the hand asked
 * (it is non-expansive), so no clamp can produce a jump the hand did not make. And the clamped
 * position is what accumulates: pushing into a wall stores nothing, so reversing responds at once.
 *
 * ── 5. Integer pixels, and a memory of them ──────────────────────────────────────────────────────
 *
 * Position accumulates as a float (at Gmin a slow hand moves a third of a pixel a frame, and
 * rounding each step would stall it); what is commanded is the rounded pixel, and only when it
 * changed. Every commanded position goes into a 200 ms ring. A click reads the ring to land where
 * the cursor was when the fingers STARTED closing, because by the time thumb meets index the hand
 * has drifted (docs/13 § The vocabulary).
 *
 * Pure. No timers, no `Date.now()`: every call is given its time.
 */

import type { FrameSpace, Vec3Tuple } from './hand-frame.js';
import { oneEuro2D, type OneEuroConfig } from './one-euro.js';
import type { DisplayRect, VirtualDesktop } from './os-command.js';

export interface Point {
  x: number;
  y: number;
}

export interface PointerConfig {
  /** Gain at rest: below 1, so slow movement is finer than the hand. */
  gainMin: number;
  /** Gain flat out. */
  gainMax: number;
  /** The speed, m/s, at which the gain is halfway between the two. */
  gainMidSpeed: number;
  /** How wide the transition is, m/s. Smaller is a sharper switch between "precise" and "fast". */
  gainWidth: number;
  /** K: pixels per metre of palm travel at gain 1. */
  pxPerMetre: number;
  /** The One Euro filter on the palm. Speeds are m/s, so `beta` is hertz per m/s. */
  filter: OneEuroConfig;
  /** How far back the ring of cursor positions remembers, ms. */
  ringMs: number;
  /**
   * In the CAMERA frame (before any calibration) +x is the camera's right, and the camera faces
   * William, so his hand moving to HIS right moves toward −x. True reverses x so the cursor goes the
   * way the hand goes. The desk frame is already his own (+x to his right) and ignores this.
   */
  cameraMirrorX: boolean;
}

/**
 * The palm filter, in metres. *Start* values, nothing measured on the Gemini yet (docs/13).
 *
 * The arithmetic behind them, at 60 frames a second:
 *   - 1.0 Hz at rest passes 22% of white jitter (alpha 0.095), so the 5 mm raw target for a still
 *     palm becomes about 1.1 mm, inside the 2 mm filtered target.
 *   - beta 15 Hz per m/s lifts the cutoff to 4.75 Hz at the gain's midpoint (0.25 m/s) and 10 Hz at
 *     0.6 m/s: a lag of 34 ms and 16 ms. The repo's webcam value (beta 12 per frame-width) is 17 in
 *     these units for a 0.70 m frame at arm's length; this starts a little calmer, because a noisy
 *     still hand reads as speed and beta raises the cutoff on noise too.
 *   - 1.0 Hz on the speed estimate is the published value, kept for the reason one-euro.ts gives.
 * Tune in the authors' order: beta 0, lower minCutoff until a still hand passes, then raise beta
 * until a fast sweep shows no lag.
 */
export const POINTER_FILTER: OneEuroConfig = { minCutoff: 1.0, beta: 15, dCutoff: 1.0 };

export const DEFAULT_POINTER_CONFIG: PointerConfig = {
  // docs/13 § The pointer, all *start*.
  gainMin: 0.6,
  gainMax: 3.0,
  gainMidSpeed: 0.25,
  gainWidth: 0.08,
  // 30 cm of palm travel crosses one 1920 px monitor at gain 1.
  pxPerMetre: 1920 / 0.3,
  filter: POINTER_FILTER,
  // docs/13: "A 200 ms ring of cursor positions for the click rewind." A quick pinch takes 80 to
  // 150 ms from first movement to contact; 200 covers it with a frame or three to spare.
  ringMs: 200,
  cameraMirrorX: true
};

/**
 * A palm unseen for longer than this is a new stroke: the first sample after it moves nothing.
 * The same 300 ms after which one-euro.ts restarts its own state, so the two agree on what a gap is.
 */
export const POINTER_GAP_MS = 300;

/** G(v): the speed-dependent gain. Monotonic, bounded by gainMin and gainMax, and never NaN. */
export function pointerGain(speed: number, config: PointerConfig = DEFAULT_POINTER_CONFIG): number {
  if (!Number.isFinite(speed) || speed < 0) return config.gainMin;
  const width = Math.max(1e-6, config.gainWidth);
  return config.gainMin + (config.gainMax - config.gainMin) / (1 + Math.exp(-(speed - config.gainMidSpeed) / width));
}

// ── the desktop, and its holes ───────────────────────────────────────────────────────────────────

/** The displays a cursor can be on. A report with none falls back to the bounding box as one display. */
function usableDisplays(desktop: VirtualDesktop): DisplayRect[] {
  const ok = (d: { x: number; y: number; width: number; height: number }): boolean =>
    Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.width) && Number.isFinite(d.height) && d.width >= 1 && d.height >= 1;
  const displays = desktop.displays.filter(ok);
  if (displays.length) return displays;
  return ok(desktop) ? [{ x: desktop.x, y: desktop.y, width: desktop.width, height: desktop.height, primary: true }] : [];
}

/** Is this PIXEL (the position rounded) on the display? Inclusive of its last row and column. */
const onDisplay = (p: Point, d: DisplayRect): boolean => {
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  return x >= d.x && x <= d.x + d.width - 1 && y >= d.y && y <= d.y + d.height - 1;
};

/** The nearest point of the display to `p`. The display is convex, so this is a projection. */
const project = (p: Point, d: DisplayRect): Point => ({
  x: Math.min(d.x + d.width - 1, Math.max(d.x, p.x)),
  y: Math.min(d.y + d.height - 1, Math.max(d.y, p.y))
});

const distanceTo = (p: Point, d: DisplayRect): number => {
  const q = project(p, d);
  return Math.hypot(p.x - q.x, p.y - q.y);
};

/** Is this pixel on some display, rather than in a hole or off the edge of the virtual desktop? */
export function onDesktop(p: Point, desktop: VirtualDesktop): boolean {
  return usableDisplays(desktop).some((d) => onDisplay(p, d));
}

/**
 * Where the cursor goes when the hand asks for `target`, having been at `previous`.
 *
 * On a display: there. In a hole or off the edge: the nearest point of the display `previous` is
 * on (see the header, part 4). With no previous position, or one that is no longer on any display
 * (the layout changed under it), the display nearest the previous position is used, or nearest the
 * target when there is no previous: the cursor has to get back onto glass somehow, and that one
 * move is the only one here that can exceed what the hand asked for.
 *
 * Returns floats; the caller rounds. Returns `previous` unchanged when there is no display at all.
 */
export function clampToDesktop(previous: Point | null, target: Point, desktop: VirtualDesktop): Point {
  const displays = usableDisplays(desktop);
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !displays.length) {
    return previous ? { ...previous } : { x: 0, y: 0 };
  }
  if (displays.some((d) => onDisplay(target, d))) return { x: target.x, y: target.y };
  const from = previous ?? target;
  let home = displays.find((d) => onDisplay(from, d));
  if (!home) {
    let best = Number.POSITIVE_INFINITY;
    for (const d of displays) {
      const distance = distanceTo(from, d);
      if (distance < best) {
        best = distance;
        home = d;
      }
    }
  }
  return project(target, home!);
}

// ── the ring ─────────────────────────────────────────────────────────────────────────────────────

export interface CursorRing {
  push(atMs: number, x: number, y: number): void;
  /** The position at `atMs`: the newest entry not after it, or the oldest remembered when memory does not go back that far. */
  at(atMs: number): Point | null;
  latest(): Point | null;
  clear(): void;
  size(): number;
}

/**
 * The last `ringMs` of cursor positions. It keeps one entry from before the window as well, so
 * "where was the cursor exactly `ringMs` ago" has an answer rather than a near miss.
 */
export function createCursorRing(ringMs: number): CursorRing {
  const trail: { at: number; x: number; y: number }[] = [];
  return {
    push(atMs, x, y) {
      const last = trail[trail.length - 1];
      // The same instant twice: the later word wins. Time going backwards: forget, and start again.
      if (last && atMs === last.at) trail.pop();
      else if (last && atMs < last.at) trail.length = 0;
      trail.push({ at: atMs, x, y });
      while (trail.length > 1 && trail[1]!.at <= atMs - ringMs) trail.shift();
    },
    at(atMs) {
      for (let i = trail.length - 1; i >= 0; i--) {
        const entry = trail[i]!;
        if (entry.at <= atMs) return { x: entry.x, y: entry.y };
      }
      const oldest = trail[0];
      return oldest ? { x: oldest.x, y: oldest.y } : null;
    },
    latest() {
      const last = trail[trail.length - 1];
      return last ? { x: last.x, y: last.y } : null;
    },
    clear() {
      trail.length = 0;
    },
    size: () => trail.length
  };
}

// ── the pointer ──────────────────────────────────────────────────────────────────────────────────

/** One filtered palm sample, in metres oriented like the SCREEN: +x right, +y down. */
export interface PalmSample {
  x: number;
  y: number;
  /** Movement since the previous sample, metres. Zero on the first sample of a stroke. */
  dx: number;
  dy: number;
  /** Speed of the filtered palm, m/s. What the gain is read from. */
  speed: number;
}

/** A commanded cursor position: integer virtual-desktop pixels, and whether it differs from the last one commanded. */
export interface CursorStep extends Point {
  moved: boolean;
}

export interface OsPointer {
  /**
   * Feed one palm sample. Call it EVERY frame the hand is seen, engaged or not, so the filter is warm
   * when the clutch closes. It moves nothing by itself.
   *
   * `tMs` is the time of the SAMPLE on any monotonic millisecond clock (the machine derives it from the
   * frame's capture stamp, so socket jitter does not turn into phantom speed and wobble the gain).
   */
  observe(palm: Vec3Tuple, space: FrameSpace, tMs: number): PalmSample;
  /** The clutch closes: movement accumulates from here, starting at the REAL cursor (read from Windows). */
  clutchIn(cursor: Point, desktop: VirtualDesktop, atMs: number): CursorStep;
  /** The clutch opens: nothing accumulates, and the ring is forgotten. */
  clutchOut(): void;
  readonly clutched: boolean;
  /** Apply the last observed movement through the gain, clamped to the desktop. Null when not clutched. */
  follow(desktop: VirtualDesktop, atMs: number): CursorStep | null;
  /** The cursor is frozen this frame: the last observed movement is discarded, and the ring notes it stood still. */
  hold(atMs: number): CursorStep | null;
  /** Put the cursor exactly here (the click rewind, the double-click snap). Null when not clutched. */
  place(target: Point, desktop: VirtualDesktop, atMs: number): CursorStep | null;
  /** The last commanded position, integer pixels. */
  position(): Point | null;
  /** Where the cursor was at `atMs`, from the ring. */
  cursorAt(atMs: number): Point | null;
  /** Forget the palm (a different hand, or one lost and found). The cursor stays where it is. */
  resetPalm(): void;
  reset(): void;
}

const NO_MOVE = { dx: 0, dy: 0, speed: 0 };

export function createPointer(config: PointerConfig = DEFAULT_POINTER_CONFIG): OsPointer {
  const filter = oneEuro2D(config.filter);
  const ring = createCursorRing(config.ringMs);
  let last: { x: number; y: number; tMs: number; space: FrameSpace } | null = null;
  let pending = NO_MOVE;
  /** Where the cursor is, sub-pixel. Null while the clutch is open. */
  let exact: Point | null = null;
  /** The last pixel commanded. */
  let commanded: Point | null = null;

  const command = (next: Point, atMs: number): CursorStep => {
    exact = next;
    const pixel = { x: Math.round(next.x), y: Math.round(next.y) };
    // Math.round(-0.4) is -0, and -0 is not 0 to Object.is: keep the pixels plain integers.
    if (pixel.x === 0) pixel.x = 0;
    if (pixel.y === 0) pixel.y = 0;
    const moved = !commanded || commanded.x !== pixel.x || commanded.y !== pixel.y;
    commanded = pixel;
    ring.push(atMs, pixel.x, pixel.y);
    return { x: pixel.x, y: pixel.y, moved };
  };

  return {
    observe(palm, space, tMs) {
      // Screen-oriented metres. Depth (z) is dropped on purpose: pushing toward the screen does nothing.
      const sx = space === 'desk' ? palm[0] : config.cameraMirrorX ? -palm[0] : palm[0];
      const sy = space === 'desk' ? -palm[1] : palm[1];
      // The coordinate system changing under the hand (a calibration was just pushed) is a new stroke.
      if (last && last.space !== space) {
        filter.reset();
        last = null;
      }
      const filtered = filter.filter(sx, sy, tMs);
      if (!last || tMs - last.tMs > POINTER_GAP_MS) {
        pending = NO_MOVE;
      } else if (tMs > last.tMs) {
        const dx = filtered.x - last.x;
        const dy = filtered.y - last.y;
        pending = { dx, dy, speed: Math.hypot(dx, dy) / ((tMs - last.tMs) / 1000) };
      } else {
        // The same stamp twice: nothing new was measured, so nothing moves (one-euro.ts says the same).
        pending = NO_MOVE;
        return { x: last.x, y: last.y, ...NO_MOVE };
      }
      last = { x: filtered.x, y: filtered.y, tMs, space };
      return { x: filtered.x, y: filtered.y, ...pending };
    },

    clutchIn(cursor, desktop, atMs) {
      ring.clear();
      pending = NO_MOVE;
      // The real cursor is where Windows says it is: that pixel is already "commanded", so engaging moves nothing.
      commanded = null;
      const step = command(clampToDesktop(null, cursor, desktop), atMs);
      return { ...step, moved: step.x !== Math.round(cursor.x) || step.y !== Math.round(cursor.y) };
    },

    clutchOut() {
      exact = null;
      commanded = null;
      pending = NO_MOVE;
      ring.clear();
    },

    get clutched() {
      return exact !== null;
    },

    follow(desktop, atMs) {
      if (!exact) return null;
      const move = pending;
      pending = NO_MOVE;
      const k = pointerGain(move.speed, config) * config.pxPerMetre;
      return command(clampToDesktop(exact, { x: exact.x + move.dx * k, y: exact.y + move.dy * k }, desktop), atMs);
    },

    hold(atMs) {
      pending = NO_MOVE;
      if (!exact || !commanded) return null;
      ring.push(atMs, commanded.x, commanded.y);
      return { x: commanded.x, y: commanded.y, moved: false };
    },

    place(target, desktop, atMs) {
      if (!exact) return null;
      pending = NO_MOVE;
      return command(clampToDesktop(exact, target, desktop), atMs);
    },

    position: () => (commanded ? { ...commanded } : null),
    cursorAt: (atMs) => ring.at(atMs),

    resetPalm() {
      filter.reset();
      last = null;
      pending = NO_MOVE;
    },

    reset() {
      filter.reset();
      last = null;
      pending = NO_MOVE;
      exact = null;
      commanded = null;
      ring.clear();
    }
  };
}
