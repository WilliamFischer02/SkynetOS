import type { CameraPose } from './workbench-camera.js';

/**
 * The Workbench's scene actions (docs/14-WORKBENCH.md § Control): the ONE small set every input
 * ends in. A mouse, a keyboard and a hand in the air are three ways of saying the same seven things:
 *
 *   enter     go inside the globe
 *   leave     come back out
 *   rotate    turn the globe: grab it and drag it (inertia on release), or nudge it by an angle
 *   expand    make the sphere larger or smaller round the viewer, within limits
 *   point     where the ray goes; what it crosses is highlighted
 *   select    choose what the ray is on
 *   context   the context ring for what is selected
 *
 * The mappings below are pure and timerless: each takes an event with its own timestamp and returns
 * actions, and none of them knows what a canvas, a camera feed or a WebGL context is. The gesture
 * mapping is in workbench-hands.ts; the simulation that carries the actions out is workbench-sim.ts.
 *
 * Every action changes the VIEW and nothing else. None opens a file, runs a program, edits the board
 * or reaches main: `select` marks an item, `context` shows what is known about it. The docs/07 gate
 * is untouched because nothing here can ask for anything it guards.
 */

/** NDC: x right, y up, each -1..1 across the canvas. `t` is milliseconds on whatever clock the source keeps. */
export type WorkbenchAction =
  | { kind: 'enter'; t: number }
  | { kind: 'leave'; t: number }
  /** Take hold of the globe at a point of the canvas, move it, let it go (it coasts if it was moving). */
  | { kind: 'rotate'; phase: 'grab' | 'drag' | 'release'; x: number; y: number; t: number }
  /** Let go without a throw: the hand was lost, the click was only a click. */
  | { kind: 'rotate'; phase: 'cancel'; t: number }
  /** Look right by `yaw` and up by `pitch`, radians: an impulse that decays to exactly that turn. */
  | { kind: 'rotate'; phase: 'nudge'; yaw: number; pitch: number; t: number }
  /** Multiply the sphere's radius. */
  | { kind: 'expand'; factor: number; t: number }
  | { kind: 'point'; x: number; y: number; on?: true; t: number }
  /** The ray is gone: the pointer left, the hand dropped. */
  | { kind: 'point'; on: false; t: number }
  | { kind: 'select'; t: number }
  /** The context ring: toggled, or set. */
  | { kind: 'context'; open?: boolean; t: number };

export type WorkbenchActionKind = WorkbenchAction['kind'];
export const WORKBENCH_ACTION_KINDS: readonly WorkbenchActionKind[] = ['enter', 'leave', 'rotate', 'expand', 'point', 'select', 'context'];

export const WB_CONTROL = Object.freeze({
  /** One arrow press: half a grid cell. Shift is three of them. */
  nudgeRad: (7.5 * Math.PI) / 180,
  nudgeShift: 3,
  /** One press of + or -. */
  keyExpand: 1.15,
  /** The wheel: the radius is multiplied by exp(-deltaY * this). One notch of 100 is about 14 %. */
  wheelExpand: 0.0013,
  /** A press that moves less than this many CSS pixels is a click, not a drag. */
  dragSlopPx: 5,
  /** The ray picks the nearest pin within this many degrees of arc. */
  pickDeg: 4,
  /** The canvas's shorter side, device pixels, below which there is no going inside. */
  minSide: 360
});

/* ────────────────────────── can it go inside ────────────────────────── */

export interface EnterCheck { ok: boolean; reason?: string }

/**
 * Whether a canvas of this size can show the inside. Below 360 px a side the wall's grid is a
 * handful of lines and the ray cannot tell two pins apart, so it is refused in words.
 */
export function canEnter(width: number, height: number): EnterCheck {
  const side = Math.floor(Math.min(width, height));
  if (!Number.isFinite(side) || side < WB_CONTROL.minSide) {
    return { ok: false, reason: `TOO SMALL TO GO INSIDE — ${Math.max(0, side || 0)} PX, NEEDS ${WB_CONTROL.minSide}. MAKE THE WINDOW LARGER` };
  }
  return { ok: true };
}

/* ────────────────────────── keyboard ────────────────────────── */

export interface WorkbenchKey {
  key: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
  /** The physical key (`KeyboardEvent.code`), when the source has it: only the options ring reads it, to tell the numpad's eight from the row of digits (workbench-ring.ts). */
  code?: string;
}

export interface WorkbenchKeyState {
  /** The Workbench is on (going in, inside, or coming out). */
  active: boolean;
  /** The caret is in a text box or a list: letters, arrows and Enter belong to it. */
  typing: boolean;
  /**
   * The options ring is open (workbench-ring.ts `WorkbenchRing.isOpen`). Its keys are its own: the
   * ring is asked first (`WorkbenchRing.key`), and if a key of its reaches here anyway, Escape closes
   * the ring instead of leaving the Workbench, and the arrows, Enter and the digits do nothing here.
   */
  ring?: boolean;
}

/** The keys that are the open ring's and nobody else's: the arrows, Enter, and the digits that name a sector. */
const RING_OWNS = /^(Arrow(Left|Right|Up|Down)|Enter|[1-9])$/;

/**
 * The whole keyboard path. F11 goes in and comes out from anywhere in the window. While the
 * Workbench is on and nobody is typing: the arrows look round (Shift for bigger steps), + and -
 * resize the sphere, Enter selects what the ray is on, C or the Menu key opens the context ring,
 * Escape leaves. Returns null for a key that is not the Workbench's, which then does what it always did.
 */
export function workbenchKey(e: WorkbenchKey, state: WorkbenchKeyState, t: number): WorkbenchAction | null {
  if (e.ctrl || e.alt || e.meta) return null;
  if (e.key === 'F11') return state.active ? { kind: 'leave', t } : { kind: 'enter', t };
  if (!state.active) return null;
  // The options ring is open: Escape closes IT, and the keys that choose from it turn and select nothing.
  if (state.ring && !state.typing) {
    if (e.key === 'Escape') return { kind: 'context', open: false, t };
    if (RING_OWNS.test(e.key)) return null;
  }
  if (e.key === 'Escape') return { kind: 'leave', t };
  if (state.typing) return null;
  const step = WB_CONTROL.nudgeRad * (e.shift ? WB_CONTROL.nudgeShift : 1);
  switch (e.key) {
    case 'ArrowLeft': return { kind: 'rotate', phase: 'nudge', yaw: -step, pitch: 0, t };
    case 'ArrowRight': return { kind: 'rotate', phase: 'nudge', yaw: step, pitch: 0, t };
    case 'ArrowUp': return { kind: 'rotate', phase: 'nudge', yaw: 0, pitch: step, t };
    case 'ArrowDown': return { kind: 'rotate', phase: 'nudge', yaw: 0, pitch: -step, t };
    case '+': case '=': return { kind: 'expand', factor: WB_CONTROL.keyExpand, t };
    case '-': case '_': return { kind: 'expand', factor: 1 / WB_CONTROL.keyExpand, t };
    case 'Enter': return { kind: 'select', t };
    case 'c': case 'C': case 'ContextMenu': return { kind: 'context', t };
    default: return null;
  }
}

/** The keys, for the help line and the doc: one place. */
export const WORKBENCH_KEYS: readonly { keys: string; does: string }[] = [
  { keys: 'F11', does: 'go inside, or come back out' },
  { keys: 'Arrows', does: 'look round (Shift: three times as far)' },
  { keys: '+  -', does: 'make the sphere larger or smaller' },
  { keys: 'Enter', does: 'select the file or the card under the ray' },
  { keys: 'C  Menu', does: 'the options ring for what is under the ray, or what is selected' },
  { keys: 'D', does: 'move the Workbench to the next display' },
  { keys: 'S', does: 'sound: subtle, full, off' },
  { keys: 'H', does: 'show or hide this help' },
  { keys: 'Esc', does: 'stop, and come back out' }
];

/**
 * What a hand does, for the help and the doc: one place. The vocabulary since 2026-11-30 (docs/13 §
 * The vocabulary; the mapping is workbench-hands.ts). The old shapes (a pinch to turn, a peace sign
 * for the ring) are gone and are named nowhere a person reads.
 */
export const WORKBENCH_HANDS: readonly { hand: string; does: string }[] = [
  { hand: 'Open hand, palm to the screen', does: 'the ray: what it crosses is lit' },
  { hand: 'Index and middle together, pointing', does: 'grab the globe and drag it; open the hand to let go (it coasts)' },
  { hand: 'Those two fingers tapped to the thumb', does: 'select the file or the card under the ray' },
  { hand: 'A fist, held', does: 'the options ring' },
  { hand: 'Two hands, apart or together', does: 'make the sphere larger or smaller' }
];

/* ────────────────────────── mouse ────────────────────────── */

export interface PointerSample {
  /** CSS pixels from the canvas's top-left corner, and the canvas's CSS size. */
  x: number;
  y: number;
  width: number;
  height: number;
  t: number;
}

/**
 * The mouse, as scene actions. Moving points the ray; the left button grabs the globe, and a press
 * that never leaves the slop is a click (select) rather than a turn; the wheel resizes the sphere;
 * the right button is the context ring. One instance per canvas; it holds only what a press needs.
 */
export class WorkbenchPointer {
  private down = false;
  private dragging = false;
  private downX = 0;
  private downY = 0;
  private readonly out: WorkbenchAction[] = [];

  private ndcX(p: PointerSample): number { return p.width > 0 ? (p.x / p.width) * 2 - 1 : 0; }
  private ndcY(p: PointerSample): number { return p.height > 0 ? 1 - (p.y / p.height) * 2 : 0; }

  /** The returned array is reused by the next call: read it at once. */
  move(p: PointerSample): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    const x = this.ndcX(p), y = this.ndcY(p);
    out.push({ kind: 'point', x, y, t: p.t });
    if (this.down) {
      if (!this.dragging && Math.hypot(p.x - this.downX, p.y - this.downY) > WB_CONTROL.dragSlopPx) this.dragging = true;
      if (this.dragging) out.push({ kind: 'rotate', phase: 'drag', x, y, t: p.t });
    }
    return out;
  }

  press(p: PointerSample): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    const x = this.ndcX(p), y = this.ndcY(p);
    this.down = true;
    this.dragging = false;
    this.downX = p.x;
    this.downY = p.y;
    out.push({ kind: 'point', x, y, t: p.t }, { kind: 'rotate', phase: 'grab', x, y, t: p.t });
    return out;
  }

  release(p: PointerSample): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    if (!this.down) return out;
    const x = this.ndcX(p), y = this.ndcY(p);
    const wasDrag = this.dragging;
    this.down = false;
    this.dragging = false;
    if (wasDrag) out.push({ kind: 'rotate', phase: 'release', x, y, t: p.t });
    else out.push({ kind: 'rotate', phase: 'cancel', t: p.t }, { kind: 'point', x, y, t: p.t }, { kind: 'select', t: p.t });
    return out;
  }

  /** The press was taken away (pointercancel, the window lost the pointer): let go, throw nothing. */
  cancel(t: number): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    if (this.down) out.push({ kind: 'rotate', phase: 'cancel', t });
    this.down = false;
    this.dragging = false;
    return out;
  }

  leave(t: number): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    if (!this.down) out.push({ kind: 'point', on: false, t });
    return out;
  }

  wheel(deltaY: number, t: number): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    if (Number.isFinite(deltaY) && deltaY !== 0) out.push({ kind: 'expand', factor: Math.exp(-deltaY * WB_CONTROL.wheelExpand), t });
    return out;
  }

  context(p: PointerSample): readonly WorkbenchAction[] {
    const out = this.out;
    out.length = 0;
    out.push({ kind: 'point', x: this.ndcX(p), y: this.ndcY(p), t: p.t }, { kind: 'context', open: true, t: p.t });
    return out;
  }
}

/* ────────────────────────── what the ray is on ────────────────────────── */

/** A thing on the globe the ray can find: a `HoloItem`, as far as picking needs it. */
export interface Pickable {
  id: string;
  lat: number;
  lon: number;
  /** Items on a moon are not on this sphere. */
  moon?: string;
}

export interface Pick {
  /** The ray meets the sphere. */
  hit: boolean;
  /** Where, on the map, degrees. */
  lat: number;
  lon: number;
  /** The grid cell it is in: its south-west corner, degrees, on the 15 degree grid. */
  cellLat: number;
  cellLon: number;
  /** The nearest pin within reach, or -1. An index into the items given. */
  index: number;
}

export function createPick(): Pick {
  return { hit: false, lat: 0, lon: 0, cellLat: 0, cellLon: 0, index: -1 };
}

/**
 * Something that can find the item nearest a direction WITHOUT reading the whole list. With 4,096
 * files on the globe a search of all of them for every ray was most of the controller's cost (a
 * third of a millisecond a frame, and again for every hand sample; measured 2026-11-30); the world
 * layer answers from its lattice, by walking the neighbour graph from where the ray was last
 * (src/renderer/hologram/world-layer.ts). The answer must be the one the whole list would give:
 * test/workbench-meet.test.ts holds the two equal, ray for ray.
 */
export interface PickIndex {
  /**
   * The index, into the items this index was made for, of the item nearest the body-frame unit
   * direction `dir` and within `WB_CONTROL.pickDeg` of it; -1 when there is none. `dir` is read, not kept.
   */
  nearest(dir: Float64Array): number;
}

const pickRayAt = new Float64Array(2);
const pickDir = new Float64Array(3);
const PICK_DEG = Math.PI / 180;
const PICK_COS = Math.cos(WB_CONTROL.pickDeg * PICK_DEG);

/**
 * What the ray through NDC (nx, ny) is on: the map coordinate, its grid cell, and the nearest pin
 * within `WB_CONTROL.pickDeg`. `q` at `qo` is the globe's whole orientation, body to world. Into
 * `out`; allocates nothing. With an `index` for `items` the pin is asked of it; without, every item
 * is looked at (two dozen pins: the scene's own).
 */
export function pickAt(pose: CameraPose, q: ArrayLike<number>, qo: number, items: readonly Pickable[], nx: number, ny: number, out: Pick, cellDeg = 15, index: PickIndex | null = null): Pick {
  pickRayAt[0] = nx;
  pickRayAt[1] = ny;
  return pickRay(pose, q, qo, items, pickRayAt, out, cellDeg, index);
}

/**
 * `pickAt` with the ray's NDC point in `ray` (x, y): what the frame loop calls. It is
 * workbench-camera.ts's `sphereHit` and `worldToLatLon` written out as arithmetic, because this runs
 * every frame and for every hand sample, and a fraction handed to a function that was not inlined is
 * put in a box on the heap. Held to those two, ray for ray, by test/workbench-meet.test.ts.
 */
export function pickRay(pose: CameraPose, q: ArrayLike<number>, qo: number, items: readonly Pickable[], ray: ArrayLike<number>, out: Pick, cellDeg: number, index: PickIndex | null): Pick {
  out.index = -1;
  out.hit = false;
  // The ray: the camera's axes are the rows of the view matrix's rotation.
  const v = pose.view;
  const cx = ray[0]! / pose.fx, cy = ray[1]! / pose.fy;
  let dx = v[0]! * cx + v[1]! * cy - v[2]!;
  let dy = v[4]! * cx + v[5]! * cy - v[6]!;
  let dz = v[8]! * cx + v[9]! * cy - v[10]!;
  const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= dl; dy /= dl; dz /= dl;
  const ox = pose.eye[0]!, oy = pose.eye[1]!, oz = pose.eye[2]!;
  const s = pose.sphere;
  const along = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - s * s;
  const disc = along * along - c;
  if (disc < 0) return out;
  const root = Math.sqrt(disc);
  // Outside (c > 0) the nearer root; inside the only one ahead.
  const t = c > 0 ? -along - root : -along + root;
  if (t < 0) return out;
  const wx = ox + dx * t, wy = oy + dy * t, wz = oz + dz * t;
  // World to the body's frame: the conjugate of the globe's orientation; then the inside's flip undone.
  const qx = -q[qo]!, qy = -q[qo + 1]!, qz = -q[qo + 2]!, qw = q[qo + 3]!;
  const tx = 2 * (qy * wz - qz * wy), ty = 2 * (qz * wx - qx * wz), tz = 2 * (qx * wy - qy * wx);
  const rx = wx + qw * tx + (qy * tz - qz * ty);
  const ry = wy + qw * ty + (qz * tx - qx * tz);
  const rz = wz + qw * tz + (qx * ty - qy * tx);
  const l = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
  const bx = (rx / l) * (pose.mirror < 0 ? -1 : 1), by = ry / l, bz = rz / l;
  out.hit = true;
  out.lat = Math.asin(by < -1 ? -1 : by > 1 ? 1 : by) / PICK_DEG;
  out.lon = Math.atan2(bx, bz) / PICK_DEG;
  out.cellLat = Math.max(-90, Math.min(90 - cellDeg, Math.floor(out.lat / cellDeg) * cellDeg));
  out.cellLon = Math.floor(out.lon / cellDeg) * cellDeg;
  if (index) {
    pickDir[0] = bx; pickDir[1] = by; pickDir[2] = bz;
    out.index = index.nearest(pickDir);
    return out;
  }
  // The scene's own two dozen: the nearest within reach, the later of two equally near.
  let best = PICK_COS;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.moon) continue;
    const la = item.lat * PICK_DEG, lo = item.lon * PICK_DEG;
    const cl = Math.cos(la);
    const d = cl * Math.sin(lo) * bx + Math.sin(la) * by + cl * Math.cos(lo) * bz;
    if (d >= best) { best = d; out.index = i; }
  }
  return out;
}

/* ────────────────────────── what is selected ────────────────────────── */

export interface WorkbenchSelection {
  /** The item the ray is on now, or null. */
  hover: string | null;
  /** The item chosen, or null. */
  selected: string | null;
  /** The context ring is open on the selected item. */
  context: boolean;
}

export const NO_SELECTION: WorkbenchSelection = Object.freeze({ hover: null, selected: null, context: false });

/**
 * Selection as a reducer: `under` is the item the ray is on when the action arrives (null for empty
 * map). Select on a pin chooses it; on empty map it clears. Context is for what the ray is on, or,
 * with the ray on empty map, for what is already selected; with neither it does nothing. Asked
 * again of the same item it closes. Leaving closes the ring and keeps the choice. Returns the same
 * object when nothing changed.
 */
export function reduceSelection(state: WorkbenchSelection, action: WorkbenchAction, under: string | null): WorkbenchSelection {
  switch (action.kind) {
    case 'point': {
      const hover = action.on === false ? null : under;
      return hover === state.hover ? state : { ...state, hover };
    }
    case 'select': {
      if (under === state.selected && (under !== null || !state.context)) return state;
      return { hover: state.hover, selected: under, context: under === null ? false : state.context && under === state.selected };
    }
    case 'context': {
      const target = under ?? state.selected;
      if (target === null) return state.context ? { ...state, context: false } : state;
      const open = action.open ?? !(state.context && target === state.selected);
      return open === state.context && target === state.selected ? state : { hover: state.hover, selected: target, context: open };
    }
    case 'leave':
      return state.context ? { ...state, context: false } : state;
    default:
      return state;
  }
}
