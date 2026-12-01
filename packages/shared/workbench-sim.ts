import {
  POSE_IN, WB_CAMERA, arcballDelta, cameraPose, cameraPoseR, clampRadius, createPose, quatAngleOf, quatAxisAngleInto, quatIdentity, quatIsIdentity, quatMulInto,
  quatNormalizeInto, type CameraPose
} from './workbench-camera.js';
import type { WorkbenchAction } from './workbench-control.js';

/**
 * The Workbench's simulation (docs/14-WORKBENCH.md § Engine rules): everything in the Workbench
 * that moves, on ONE clock, advanced in fixed steps and drawn by interpolation.
 *
 *   - Simulation and drawing are separate. `advance(dt)` runs whole steps of `stepMs` (1/120 s) and
 *     keeps the remainder; `view` is the previous and the current step blended by that remainder,
 *     so a frame at any rate, or a dropped one, never changes how fast anything moves.
 *   - Everything that moves is a spring or a decay stepped from the clock. The clock can be paused
 *     (`pause`, `resume`), slowed (`rate`) and scrubbed (`scrubTo`, with `save` / `load` to go
 *     back), which is how the transitions are tested: no test waits for real time.
 *   - Nothing here allocates after the constructor: the state is two Float64Arrays and a third for
 *     the view, and every helper writes into scratch owned by this object.
 *   - Pure and timerless: it never reads a clock. Time arrives as `advance(dt)` and as the `t` on
 *     each action; the fling on release is decided from those timestamps alone.
 *
 * What it holds: the way in (`enter`, a critically damped spring toward 0 or 1, so it is eased,
 * about 900 ms, and can be turned round mid-flight with no jump in speed), the sphere's radius (a
 * spring toward the chosen one), the arcball's orientation with its angular velocity (inertia after
 * a release, a decaying impulse per arrow key), the pointer the ray goes through, and how far the
 * context ring is open. It does NOT hold what is selected: that is not motion, and lives with the
 * scene (workbench-control.ts `reduceSelection`).
 */

/** One fixed step: 120 a second, two per frame at 60 Hz. */
export const WB_STEP_MS = 1000 / 120;
/** A frame that took longer than this is treated as this long: a stall is not replayed as a sprint. */
export const WB_MAX_FRAME_MS = 100;

export const WB_MOTION = Object.freeze({
  /** The way in settles to within 1 % in about this long. */
  enterMs: 900,
  /** The radius, the same measure. */
  radiusMs: 260,
  /** The context ring opening. */
  contextMs: 180,
  /** After a release the spin decays with this time constant. */
  inertiaTauMs: 450,
  /** A fling is capped here, radians a second. */
  maxSpin: 8,
  /** Below this the spin is stopped, radians a second. */
  minSpin: 0.01,
  /** A hand that stopped this long before letting go did not throw anything. */
  flingWindowMs: 90,
  /** The velocity estimate's smoothing while dragging. */
  velocityTauMs: 40,
  /** Leaving: the arcball's turn eases home with this time constant, so OUTSIDE is JARVIS's own orientation again. */
  homeTauMs: 220
});

/** Critically damped: within 1 % of the target when omega * t = 6.64. */
const omegaFor = (settleMs: number): number => 6.64 / (settleMs / 1000);
const ENTER_OMEGA = omegaFor(WB_MOTION.enterMs);
const RADIUS_OMEGA = omegaFor(WB_MOTION.radiusMs);
const CONTEXT_OMEGA = omegaFor(WB_MOTION.contextMs);
/** A spring this close to its target, and this slow, IS at its target: rest is exact, never 0.0003. */
const SNAP_X = 5e-4;
const SNAP_V = 5e-3;

// The state, as offsets into a Float64Array.
const ENTER = 0, ENTER_V = 1, ENTER_TO = 2;
const RADIUS = 3, RADIUS_V = 4, RADIUS_TO = 5;
const Q = 6; // 6..9
const SPIN = 10; // 10..12, radians a second, world space
const GRAB = 13, GRAB_X = 14, GRAB_Y = 15;
const POINT = 16, POINT_X = 17, POINT_Y = 18;
const CONTEXT = 19, CONTEXT_V = 20, CONTEXT_TO = 21;
const TIME = 22;
const DRAG_T = 23;
const EST = 24; // 24..26, the drag's angular velocity estimate
const SIZE = 28;

export type WorkbenchRest = 'outside' | 'entering' | 'inside' | 'leaving';

export class WorkbenchSim {
  readonly stepMs: number;
  private readonly prev = new Float64Array(SIZE);
  private readonly curr = new Float64Array(SIZE);
  /** The drawn state: `prev` and `curr` blended by the step's remainder. Read through the getters. */
  private readonly shown = new Float64Array(SIZE);
  private readonly dq = new Float64Array(4);
  /** A register: the share of the way `slerp` goes. */
  private readonly t = new Float64Array(1);
  /** Per step, and fixed for a step length: what the spin keeps of itself, and the share of the way home the arcball's turn goes. */
  private readonly spinDecay: number;
  private readonly homeShare: number;
  private readonly scratchPose: CameraPose = createPose();
  private acc = 0;
  private aspect = 1;
  private reduced = false;
  /** The one clock: paused, nothing advances; `rate` 0.25 is quarter speed. */
  paused = false;
  rate = 1;
  /** Steps run since construction: the simulation's cost is this times one step. */
  steps = 0;

  constructor(stepMs: number = WB_STEP_MS) {
    this.stepMs = stepMs;
    this.spinDecay = Math.exp(-stepMs / WB_MOTION.inertiaTauMs);
    this.homeShare = 1 - Math.exp(-stepMs / WB_MOTION.homeTauMs);
    this.reset();
  }

  /** Back to rest outside, at time zero. */
  reset(): void {
    this.curr.fill(0);
    this.curr[RADIUS] = WB_CAMERA.radiusDefault;
    this.curr[RADIUS_TO] = WB_CAMERA.radiusDefault;
    quatIdentity(this.curr, Q);
    this.prev.set(this.curr);
    this.shown.set(this.curr);
    this.acc = 0;
  }

  setAspect(aspect: number): void { if (aspect > 1e-6 && Number.isFinite(aspect)) this.aspect = aspect; }

  /** prefers-reduced-motion: the way in is a cut, the radius jumps, nothing coasts. */
  setReducedMotion(on: boolean): void { this.reduced = on; }

  /* ────────────────────────── the clock ────────────────────────── */

  pause(): void { this.paused = true; }
  resume(): void { this.paused = false; }
  /** Simulation time, ms: whole steps only. */
  get time(): number { return this.curr[TIME]!; }

  /**
   * Real time passed. Runs the whole steps it covers and blends the view; returns how many ran.
   * A paused clock runs none and the view holds still.
   */
  advance(dtMs: number): number {
    if (this.paused || !(dtMs > 0)) return 0;
    this.acc += Math.min(WB_MAX_FRAME_MS, dtMs) * this.rate;
    let n = 0;
    while (this.acc >= this.stepMs) {
      this.step();
      this.acc -= this.stepMs;
      n++;
    }
    this.blend();
    return n;
  }

  /** Scrub forward to simulation time `ms` (paused or not), exactly: whole steps, the view on the last. */
  scrubTo(ms: number): void {
    if (ms < this.curr[TIME]! - 1e-9) throw new Error('THE WORKBENCH CLOCK SCRUBS FORWARD: load() A SAVED STATE TO GO BACK');
    while (this.curr[TIME]! + this.stepMs <= ms + 1e-9) this.step();
    this.acc = 0;
    this.blend();
  }

  /** The whole state, to come back to. */
  save(): Float64Array {
    const out = new Float64Array(SIZE * 2 + 1);
    out.set(this.curr, 0);
    out.set(this.prev, SIZE);
    out[SIZE * 2] = this.acc;
    return out;
  }

  load(saved: Float64Array): void {
    this.curr.set(saved.subarray(0, SIZE));
    this.prev.set(saved.subarray(SIZE, SIZE * 2));
    this.acc = saved[SIZE * 2]!;
    this.blend();
  }

  /* ────────────────────────── what is drawn ────────────────────────── */

  /** 0 outside .. 1 inside, as drawn this frame. */
  get enter(): number { return this.shown[ENTER]!; }
  get radius(): number { return this.shown[RADIUS]!; }
  /** How far the context ring is open, 0..1. */
  get context(): number { return this.shown[CONTEXT]!; }
  /** The arcball's orientation, world space, on top of the globe's own: x, y, z, w at `quatOffset` of `state`. */
  get state(): Float64Array { return this.shown; }
  readonly quatOffset = Q;
  get pointing(): boolean { return this.curr[POINT]! > 0.5; }
  get pointX(): number { return this.curr[POINT_X]!; }
  get pointY(): number { return this.curr[POINT_Y]!; }
  get grabbed(): boolean { return this.curr[GRAB]! > 0.5; }
  /** Where the rig is going: 1 inside, 0 outside. */
  get target(): 0 | 1 { return this.curr[ENTER_TO]! > 0.5 ? 1 : 0; }
  get radiusTarget(): number { return this.curr[RADIUS_TO]!; }
  /** Radians a second: how fast the arcball is coasting. */
  get spin(): number { const s = this.curr; return Math.sqrt(s[SPIN]! * s[SPIN]! + s[SPIN + 1]! * s[SPIN + 1]! + s[SPIN + 2]! * s[SPIN + 2]!); }

  /**
   * At rest outside with the arcball home: the renderer draws today's picture with today's shader,
   * bit for bit. True only when the previous step, the current one and the view all are.
   */
  get atRest(): boolean {
    return this.rests(this.curr) && this.rests(this.prev);
  }

  private rests(s: Float64Array): boolean {
    return s[ENTER] === 0 && s[ENTER_V] === 0 && s[ENTER_TO] === 0 && quatIsIdentity(s, Q) && s[SPIN] === 0 && s[SPIN + 1] === 0 && s[SPIN + 2] === 0 && s[GRAB] === 0 && s[CONTEXT] === 0;
  }

  get rest(): WorkbenchRest {
    const to = this.curr[ENTER_TO]!;
    const x = this.curr[ENTER]!;
    if (to > 0.5) return x === 1 ? 'inside' : 'entering';
    return x === 0 ? 'outside' : 'leaving';
  }

  /** The camera for the drawn state, into `out`. */
  pose(out: CameraPose): CameraPose {
    POSE_IN[0] = this.shown[ENTER]!;
    POSE_IN[1] = this.shown[RADIUS]!;
    POSE_IN[2] = this.aspect;
    return cameraPoseR(out);
  }

  /* ────────────────────────── actions ────────────────────────── */

  /**
   * One scene action (workbench-control.ts). `select` and `context` move nothing here except the
   * ring; what they select is the scene's to decide (`reduceSelection`). Returns false for an action
   * that did nothing (a drag with nothing grabbed, a radius already at its limit).
   */
  apply(action: WorkbenchAction): boolean {
    const s = this.curr;
    switch (action.kind) {
      case 'enter':
        if (s[ENTER_TO] === 1) return false;
        s[ENTER_TO] = 1;
        if (this.reduced) this.snapEnter();
        return true;
      case 'leave':
        if (s[ENTER_TO] === 0 && s[ENTER] === 0) return false;
        s[ENTER_TO] = 0;
        s[CONTEXT_TO] = 0;
        this.letGo();
        if (this.reduced) this.snapEnter();
        return true;
      case 'expand': {
        if (!(action.factor > 0) || !Number.isFinite(action.factor)) return false;
        const next = clampRadius(s[RADIUS_TO]! * action.factor);
        if (next === s[RADIUS_TO]) return false;
        s[RADIUS_TO] = next;
        if (this.reduced) { s[RADIUS] = next; s[RADIUS_V] = 0; }
        return true;
      }
      case 'point':
        if (action.on === false) { if (s[POINT] === 0) return false; s[POINT] = 0; return true; }
        s[POINT] = 1; s[POINT_X] = action.x; s[POINT_Y] = action.y;
        return true;
      case 'select':
        return true;
      case 'context':
        s[CONTEXT_TO] = action.open === false ? 0 : action.open === true ? 1 : s[CONTEXT_TO]! > 0.5 ? 0 : 1;
        if (this.reduced) { s[CONTEXT] = s[CONTEXT_TO]!; s[CONTEXT_V] = 0; }
        return true;
      case 'rotate':
        return this.rotate(action);
    }
  }

  private rotate(action: Extract<WorkbenchAction, { kind: 'rotate' }>): boolean {
    const s = this.curr;
    switch (action.phase) {
      case 'grab':
        s[GRAB] = 1; s[GRAB_X] = action.x; s[GRAB_Y] = action.y;
        s[SPIN] = 0; s[SPIN + 1] = 0; s[SPIN + 2] = 0;
        s[EST] = 0; s[EST + 1] = 0; s[EST + 2] = 0;
        s[DRAG_T] = action.t;
        return true;
      case 'drag': {
        if (s[GRAB] === 0) return false;
        const pose = cameraPose(s[ENTER]!, s[RADIUS]!, this.aspect, this.scratchPose);
        const dq = arcballDelta(pose, s[GRAB_X]!, s[GRAB_Y]!, action.x, action.y, this.dq);
        quatMulInto(dq, 0, s, Q, s, Q);
        quatNormalizeInto(s, Q);
        // The angular velocity this move implies, smoothed: what a release would throw.
        const dt = Math.max(1, action.t - s[DRAG_T]!);
        const axis = Math.sqrt(dq[0]! * dq[0]! + dq[1]! * dq[1]! + dq[2]! * dq[2]!);
        const angle = 2 * Math.atan2(axis, dq[3]!);
        const k = axis > 1e-12 ? (angle / axis) * (1000 / dt) : 0;
        const a = 1 - Math.exp(-dt / WB_MOTION.velocityTauMs);
        s[EST] = s[EST]! + (dq[0]! * k - s[EST]!) * a;
        s[EST + 1] = s[EST + 1]! + (dq[1]! * k - s[EST + 1]!) * a;
        s[EST + 2] = s[EST + 2]! + (dq[2]! * k - s[EST + 2]!) * a;
        s[GRAB_X] = action.x; s[GRAB_Y] = action.y; s[DRAG_T] = action.t;
        return true;
      }
      case 'release': {
        if (s[GRAB] === 0) return false;
        s[GRAB] = 0;
        // Thrown only if it was still moving when the fingers opened, and never under reduced motion.
        if (this.reduced || action.t - s[DRAG_T]! > WB_MOTION.flingWindowMs) return true;
        const speed = Math.sqrt(s[EST]! * s[EST]! + s[EST + 1]! * s[EST + 1]! + s[EST + 2]! * s[EST + 2]!);
        const cap = speed > WB_MOTION.maxSpin ? WB_MOTION.maxSpin / speed : 1;
        s[SPIN] = s[EST]! * cap; s[SPIN + 1] = s[EST + 1]! * cap; s[SPIN + 2] = s[EST + 2]! * cap;
        return true;
      }
      case 'cancel':
        if (s[GRAB] === 0) return false;
        this.letGo();
        return true;
      case 'nudge': {
        // "Look right" turns the world about +y; "look up" about -x. An impulse whose decay sums to the angle asked.
        if (this.reduced) {
          quatAxisAngleInto(-action.pitch, action.yaw, 0, Math.sqrt(action.yaw * action.yaw + action.pitch * action.pitch), this.dq);
          quatMulInto(this.dq, 0, s, Q, s, Q);
          quatNormalizeInto(s, Q);
          return true;
        }
        const perS = 1000 / WB_MOTION.inertiaTauMs;
        s[SPIN] = s[SPIN]! - action.pitch * perS;
        s[SPIN + 1] = s[SPIN + 1]! + action.yaw * perS;
        const speed = Math.sqrt(s[SPIN]! * s[SPIN]! + s[SPIN + 1]! * s[SPIN + 1]! + s[SPIN + 2]! * s[SPIN + 2]!);
        if (speed > WB_MOTION.maxSpin) { const c = WB_MOTION.maxSpin / speed; s[SPIN] = s[SPIN]! * c; s[SPIN + 1] = s[SPIN + 1]! * c; s[SPIN + 2] = s[SPIN + 2]! * c; }
        return true;
      }
    }
  }

  /**
   * A PLANNED turn's share for this frame (workbench-nav.ts `NavTurn.dq`: bring, back, a station): a
   * rotation in world space multiplied onto the arcball's own, exactly as a drag's is
   * (`arcball = dq * arcball`). On the step being simulated, so call it BEFORE `advance`: the steps
   * that then run carry it into the drawn view. It throws nothing (no spin is left behind), and it is
   * refused while the globe is held: a planned turn never fights a hand. Allocates nothing.
   */
  turnBy(dq: ArrayLike<number>): boolean {
    const s = this.curr;
    if (s[GRAB] !== 0) return false;
    quatMulInto(dq, 0, s, Q, s, Q);
    quatNormalizeInto(s, Q);
    return true;
  }

  /** Whatever is coasting stops where it is: a planned turn starts from a globe that is not also being thrown. */
  stopSpin(): void {
    const s = this.curr;
    s[SPIN] = 0; s[SPIN + 1] = 0; s[SPIN + 2] = 0;
  }

  private letGo(): void {
    const s = this.curr;
    s[GRAB] = 0;
    s[SPIN] = 0; s[SPIN + 1] = 0; s[SPIN + 2] = 0;
    s[EST] = 0; s[EST + 1] = 0; s[EST + 2] = 0;
  }

  private snapEnter(): void {
    const s = this.curr;
    s[ENTER] = s[ENTER_TO]!;
    s[ENTER_V] = 0;
    s[RADIUS] = s[RADIUS_TO]!;
    s[RADIUS_V] = 0;
    if (s[ENTER_TO] === 0) { quatIdentity(s, Q); s[CONTEXT] = 0; s[CONTEXT_V] = 0; }
  }

  /* ────────────────────────── one step ────────────────────────── */

  private spring(x: number, v: number, omega: number, lo: number, hi: number): void {
    const s = this.curr;
    const to = s[x + 2]!;
    const h = this.stepMs / 1000;
    const d = s[x]! - to;
    const vel = s[v]!;
    if (d === 0 && vel === 0) return;
    const e = Math.exp(-omega * h);
    const c = vel + omega * d;
    let nx = to + (d + c * h) * e;
    let nv = (vel - c * omega * h) * e;
    if (Math.abs(nx - to) < SNAP_X && Math.abs(nv) < SNAP_V) { nx = to; nv = 0; }
    // A spring thrown the other way mid-flight may not leave its range.
    if (nx < lo) { nx = lo; nv = Math.max(0, nv); } else if (nx > hi) { nx = hi; nv = Math.min(0, nv); }
    s[x] = nx;
    s[v] = nv;
  }

  private step(): void {
    const s = this.curr;
    this.prev.set(s);
    const h = this.stepMs / 1000;
    this.spring(ENTER, ENTER_V, ENTER_OMEGA, 0, 1);
    this.spring(RADIUS, RADIUS_V, RADIUS_OMEGA, WB_CAMERA.radiusMin, WB_CAMERA.radiusMax);
    this.spring(CONTEXT, CONTEXT_V, CONTEXT_OMEGA, 0, 1);

    if (s[GRAB] === 0) {
      const wx = s[SPIN]!, wy = s[SPIN + 1]!, wz = s[SPIN + 2]!;
      // Not `Math.hypot`: V8's makes an array of its arguments, and this runs every step (workbench-camera.ts).
      const speed = Math.sqrt(wx * wx + wy * wy + wz * wz);
      if (speed > 0) {
        // `quatAxisAngleInto` (the turn of this step about the spin's axis), with its numbers left in the scratch
        // rather than handed over: a fraction passed to a call that is not inlined is boxed, and this is every step.
        const dq = this.dq;
        const half = (speed * h) / 2;
        const k = speed < 1e-12 ? 0 : Math.sin(half) / speed;
        if (speed < 1e-12) { dq[0] = 0; dq[1] = 0; dq[2] = 0; dq[3] = 1; } else { dq[0] = wx * k; dq[1] = wy * k; dq[2] = wz * k; dq[3] = Math.cos(half); }
        quatMulInto(dq, 0, s, Q, s, Q);
        quatNormalizeInto(s, Q);
        const decay = this.spinDecay;
        if (speed * decay < WB_MOTION.minSpin) { s[SPIN] = 0; s[SPIN + 1] = 0; s[SPIN + 2] = 0; } else { s[SPIN] = wx * decay; s[SPIN + 1] = wy * decay; s[SPIN + 2] = wz * decay; }
      }
      // Leaving, or outside: the turn the arcball added eases home, and at home it IS the identity.
      if (s[ENTER_TO] === 0 && !quatIsIdentity(s, Q)) {
        if (quatAngleOf(s, Q) < 2e-3) quatIdentity(s, Q);
        else {
          quatIdentity(this.dq);
          this.t[0] = this.homeShare;
          this.slerp(s, Q, this.dq, 0, s, Q);
        }
      }
    }
    s[TIME] = s[TIME]! + this.stepMs;
    this.steps++;
  }

  /** `quatSlerpInto`, the share of the way in `t[0]`: a fraction handed to a call that is not inlined would be boxed. */
  private slerp(a: Float64Array, ao: number, b: Float64Array, bo: number, out: Float64Array, oo: number): void {
    const t = this.t[0]!;
    const ax = a[ao]!, ay = a[ao + 1]!, az = a[ao + 2]!, aw = a[ao + 3]!;
    let bx = b[bo]!, by = b[bo + 1]!, bz = b[bo + 2]!, bw = b[bo + 3]!;
    let d = ax * bx + ay * by + az * bz + aw * bw;
    if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    let wa: number, wb: number;
    if (d > 0.9995) { wa = 1 - t; wb = t; } else {
      const theta = Math.acos(d < 1 ? d : 1);
      const s = Math.sin(theta);
      wa = Math.sin((1 - t) * theta) / s;
      wb = Math.sin(t * theta) / s;
    }
    out[oo] = ax * wa + bx * wb; out[oo + 1] = ay * wa + by * wb; out[oo + 2] = az * wa + bz * wb; out[oo + 3] = aw * wa + bw * wb;
    quatNormalizeInto(out, oo);
  }

  /** The drawn state: the last two steps blended by the remainder of a step. */
  private blend(): void {
    const alpha = this.acc / this.stepMs;
    const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    const p = this.prev, c = this.curr, o = this.shown;
    for (let i = 0; i < SIZE; i++) o[i] = p[i]! + (c[i]! - p[i]!) * a;
    // The orientation is a rotation, not four numbers: blend it on the sphere. Flags are the current ones.
    this.t[0] = a;
    this.slerp(p, Q, c, Q, o, Q);
    if (quatIsIdentity(p, Q) && quatIsIdentity(c, Q)) quatIdentity(o, Q);
    o[GRAB] = c[GRAB]!; o[POINT] = c[POINT]!; o[POINT_X] = c[POINT_X]!; o[POINT_Y] = c[POINT_Y]!;
    o[ENTER_TO] = c[ENTER_TO]!; o[RADIUS_TO] = c[RADIUS_TO]!; o[CONTEXT_TO] = c[CONTEXT_TO]!;
  }
}
