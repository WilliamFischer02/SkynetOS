import type { WorkbenchAction } from './workbench-control.js';

/**
 * THE MATRIX BESIDE THE GLOBE, AND THE VIEW'S HUD (William, 2026-12-05). Outside, a second, smaller
 * hologram in the bottom-right foreground of the JARVIS window: the dot matrix of what is in focus
 * (packages/shared/matrix-focus.ts). Inside the Workbench, the same matrix pinned to his view (it
 * does not turn with the globe), and beside it a small globe of JARVIS's voice
 * (packages/shared/voice-globe.ts). The renderer half is src/renderer/hologram/matrix-front.ts.
 *
 * This file is the pure half: where each piece sits, in whole device pixels; which piece a point is
 * on; and, inside, what a HAND's action means when its ray is on the HUD. Mouse and keys reach the
 * HUD's own element and never the canvas, so only a hand's actions, which arrive by the controller,
 * are routed here. No new gesture: the hand's own vocabulary (workbench-control.ts), aimed.
 *
 *   point    on the HUD: the controller is told the ray is gone (nothing on the wall behind the
 *            glass is hovered, or chosen by a select), and the HUD shows what the ray is on.
 *   select   on the matrix: pick the note under the ray (picked again: open it, through the deed
 *            the wall's own files open by). On the voice globe: talk (the MIC rule, matrix-front.ts).
 *   rotate   a grab that begins on the matrix turns the MATRIX until it is let go: the globe does
 *            not turn. A grab anywhere else is the globe's, as before, even if it crosses the HUD.
 *   context, expand, a nudge, enter, leave: the controller's, as before.
 *
 * While the options ring is open the hand is the ring's: nothing is routed here.
 *
 * Timerless and allocation-free (the house rule of workbench-*.ts): times come from the actions.
 */

export type HudZone = 'matrix' | 'voice';

/** A box, CSS pixels, in the page's client space (as `getBoundingClientRect` gives it). */
export interface HudBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/* ────────────────────────── where it sits ────────────────────────── */

export const HUD = Object.freeze({
  /** Outside: the matrix's side, as a part of the stage's shorter side, and its bounds in CSS pixels. */
  outsidePart: 0.34,
  outsideMinCss: 88,
  outsideMaxCss: 240,
  /** Inside: the same, for the HUD's matrix; the voice globe is a part of the matrix's side. */
  insidePart: 0.3,
  insideMinCss: 140,
  insideMaxCss: 380,
  voicePart: 0.5,
  /** About this many picture pixels across the matrix: the device pixels per picture pixel follow. */
  matrixPixels: 84,
  /** The gap from the stage's edges and between the pieces, CSS pixels. */
  marginCss: 6,
  /** Below this stage side there is no room: nothing is shown (and it is said, once). */
  minStageCss: 220
});

/** Where the pieces go: picture sizes, device pixels per picture pixel, and CSS boxes relative to the stage. */
export interface HudPlan {
  /** Device pixels per picture pixel: a whole number, so the canvas is scaled up exactly. */
  unit: number;
  /** The matrix's picture side, and its box (CSS pixels from the stage's top left). */
  matrix: { side: number; left: number; top: number; css: number };
  /** The voice globe's: inside only. */
  voice: { side: number; left: number; top: number; css: number } | null;
}

/**
 * The plan for a stage of `stage` (client CSS pixels) at `dpr`. Every edge lands on a whole device
 * pixel of the client space (the stage's own offset is taken out), and every size is a whole number
 * of picture pixels times `unit` device pixels. Null when the stage is too small to give it room.
 */
export function planHud(stage: HudBox, dpr: number, inside: boolean): HudPlan | null {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const short = Math.min(stage.w, stage.h);
  if (!(short >= HUD.minStageCss)) return null;
  const want = Math.max(inside ? HUD.insideMinCss : HUD.outsideMinCss, Math.min(inside ? HUD.insideMaxCss : HUD.outsideMaxCss, short * (inside ? HUD.insidePart : HUD.outsidePart)));
  const unit = Math.max(2, Math.round((want * ratio) / HUD.matrixPixels));
  const side = Math.max(24, Math.floor((want * ratio) / unit));
  const deviceSide = side * unit;
  const margin = Math.round(HUD.marginCss * ratio);
  // The stage's bottom-right corner, in device pixels of the client space, pulled in by the margin.
  const right = Math.floor((stage.x + stage.w) * ratio) - margin;
  const bottom = Math.floor((stage.y + stage.h) * ratio) - margin;
  const at = (device: number, origin: number): number => device / ratio - origin;
  const mLeft = right - deviceSide;
  const mTop = bottom - deviceSide;
  const matrix = { side, left: at(mLeft, stage.x), top: at(mTop, stage.y), css: deviceSide / ratio };
  if (!inside) return { unit, matrix, voice: null };
  const vSide = Math.max(16, Math.floor(side * HUD.voicePart));
  const vDevice = vSide * unit;
  const vLeft = mLeft - margin - vDevice;
  const vTop = bottom - vDevice;
  return { unit, matrix, voice: { side: vSide, left: at(vLeft, stage.x), top: at(vTop, stage.y), css: vDevice / ratio } };
}

/** How wide the words over the matrix may be, CSS pixels: twice its side, or 160 at least. */
export function hudCaptionMax(plan: HudPlan): number {
  return Math.max(plan.matrix.css * 2, 160);
}

/**
 * The strip of the stage's right side that the HUD keeps for itself, CSS pixels, rounded up: the
 * matrix, the voice globe and the words over the matrix, plus one margin. The Workbench's readout
 * stays left of it (hologram.css `.holo-bench`, `--hud-reserve`), so the two never cover each other
 * (2026-12-05: William, "the ui is sort of blocking the screen ... make the elements sit in their own
 * areas and not block eachother"). 0 when nothing is shown.
 */
export function hudReserve(plan: HudPlan | null, stageW: number): number {
  if (!plan || !(stageW > 0)) return 0;
  const right = plan.matrix.left + plan.matrix.css;
  let left = Math.min(plan.matrix.left, right - hudCaptionMax(plan));
  if (plan.voice) left = Math.min(left, plan.voice.left);
  return Math.max(0, Math.min(stageW, Math.ceil(stageW - left + HUD.marginCss)));
}

/* ────────────────────────── what a point is on ────────────────────────── */

/** A point of the canvas's NDC (x right, y up, -1..1) in client CSS pixels, into `out` ([x, y]). */
export function ndcToClient(nx: number, ny: number, canvas: HudBox, out: Float64Array): Float64Array {
  out[0] = canvas.x + ((nx + 1) / 2) * canvas.w;
  out[1] = canvas.y + ((1 - ny) / 2) * canvas.h;
  return out;
}

const inBox = (x: number, y: number, b: HudBox | null): boolean => b !== null && b.w > 0 && b.h > 0 && x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;

/** Which piece of the HUD a client point is on. The voice globe is a disc: its box's corners are not it. */
export function hudZoneAt(x: number, y: number, matrix: HudBox | null, voice: HudBox | null): HudZone | null {
  if (inBox(x, y, voice)) {
    const r = voice!.w / 2;
    const dx = x - (voice!.x + r);
    const dy = y - (voice!.y + voice!.h / 2);
    if (dx * dx + dy * dy <= r * r) return 'voice';
  }
  if (inBox(x, y, matrix)) return 'matrix';
  return null;
}

/* ────────────────────────── a hand's action, routed ────────────────────────── */

/** What the router decided. Numbers, so a decision allocates nothing. */
export const HUD_ROUTE = Object.freeze({
  /** The controller takes the action as it came. */
  scene: 0,
  /** The ray is on the HUD: the controller is told the ray is gone; the HUD shows `x`, `y`. */
  hover: 1,
  /** A select on the matrix at `x`, `y`. */
  pick: 2,
  /** A select on the voice globe. */
  talk: 3,
  /** A grab on the matrix: the matrix turns from here. */
  turnStart: 4,
  /** The matrix turns by `dx`, `dy` (client CSS pixels since the last). */
  turn: 5,
  /** The matrix is let go. */
  turnEnd: 6,
  /** The ray left the HUD: the controller takes this point, and the HUD's hover is cleared. */
  unhover: 7
});
export type HudRoute = (typeof HUD_ROUTE)[keyof typeof HUD_ROUTE];

/** Where the HUD is this frame, for the router: client CSS pixels; null for a piece not shown. */
export interface HudWhere {
  canvas: HudBox;
  matrix: HudBox | null;
  voice: HudBox | null;
}

export class HudRouter {
  /** The piece the hand's ray is on, or null. */
  zone: HudZone | null = null;
  /** The ray, client CSS pixels (the last point, or the grab and the drag). */
  x = 0;
  y = 0;
  /** This step's turn, client CSS pixels. */
  dx = 0;
  dy = 0;
  /** A grab on the matrix is being held. */
  turning = false;
  private readonly at = new Float64Array(2);

  /** Forget the hand: it left the globe, or the HUD is not shown. */
  reset(): void {
    this.zone = null;
    this.turning = false;
    this.dx = 0;
    this.dy = 0;
  }

  /**
   * One action and who made it. Only a hand's is ever routed to the HUD; with `where` null (nothing
   * shown) or the ring open, everything is the controller's.
   */
  route(action: WorkbenchAction, by: string, where: HudWhere | null, ringOpen: boolean): HudRoute {
    if (action.kind === 'enter' || action.kind === 'leave') { this.reset(); return HUD_ROUTE.scene; }
    if (by !== 'hand' || where === null || ringOpen) {
      if (this.turning || this.zone !== null) this.reset();
      return HUD_ROUTE.scene;
    }
    switch (action.kind) {
      case 'point': {
        if (action.on === false) {
          const was = this.zone;
          this.zone = null;
          return was !== null ? HUD_ROUTE.unhover : HUD_ROUTE.scene;
        }
        ndcToClient(action.x, action.y, where.canvas, this.at);
        this.x = this.at[0]!;
        this.y = this.at[1]!;
        const was = this.zone;
        this.zone = hudZoneAt(this.x, this.y, where.matrix, where.voice);
        if (this.zone !== null) return HUD_ROUTE.hover;
        return was !== null ? HUD_ROUTE.unhover : HUD_ROUTE.scene;
      }
      case 'select':
        return this.zone === 'matrix' ? HUD_ROUTE.pick : this.zone === 'voice' ? HUD_ROUTE.talk : HUD_ROUTE.scene;
      case 'rotate': {
        if (action.phase === 'grab') {
          ndcToClient(action.x, action.y, where.canvas, this.at);
          if (hudZoneAt(this.at[0]!, this.at[1]!, where.matrix, null) !== 'matrix') return HUD_ROUTE.scene;
          this.turning = true;
          this.x = this.at[0]!;
          this.y = this.at[1]!;
          this.dx = 0;
          this.dy = 0;
          return HUD_ROUTE.turnStart;
        }
        if (!this.turning) return HUD_ROUTE.scene;
        if (action.phase === 'drag') {
          ndcToClient(action.x, action.y, where.canvas, this.at);
          this.dx = this.at[0]! - this.x;
          this.dy = this.at[1]! - this.y;
          this.x = this.at[0]!;
          this.y = this.at[1]!;
          return HUD_ROUTE.turn;
        }
        if (action.phase === 'release' || action.phase === 'cancel') {
          this.turning = false;
          this.dx = 0;
          this.dy = 0;
          return HUD_ROUTE.turnEnd;
        }
        // A nudge is a key's: the globe's.
        return HUD_ROUTE.scene;
      }
      default:
        return HUD_ROUTE.scene;
    }
  }
}

/** A turn of the matrix for a drag of `dx`, `dy` client pixels across a box `side` pixels wide: half a turn across it. */
export function turnFor(dx: number, dy: number, side: number, out: Float64Array): Float64Array {
  const rate = Math.PI / Math.max(60, side);
  out[0] = dx * rate;
  out[1] = dy * rate;
  return out;
}

/** The highest the matrix is tipped, either way: the cloud is never seen from straight over a pole. */
export const HUD_MAX_PITCH = 1.25;
