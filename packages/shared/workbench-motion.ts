import { DETENT_MERIDIAN, DETENT_PARALLEL, TurnDetents } from './workbench-detent.js';
import type { HandsFeel } from './workbench-hands.js';
import { WB_MAX_FRAME_MS, WB_STEP_MS } from './workbench-sim.js';

/**
 * The Workbench's behavioural animation engine (docs/14-WORKBENCH.md § Presence): everything the
 * hand touches RESPONDS, continuously and physically, so control feels alive rather than switched.
 *
 * It is springs and fields, not tweens. Nothing here has a duration or a curve: each thing has a
 * stiffness and a damping and is pulled, every fixed step, toward a quantity MEASURED on the real
 * hand (where the ray is, how fast it moves, how far the fingers have closed, how sure the tracking
 * is, how long the fist has been held). Stop the hand and the springs settle; move it and they lean.
 * That is also the visual-language rule (docs/02): motion is functional, and none of it implies
 * activity that is not happening, because none of it happens without a measurement behind it.
 *
 * WHAT IT SIMULATES, the quantity that drives each, and what it is for:
 *
 *   the reticle's head     the ray, plus its measured velocity carried forward for the age of the
 *                          sample (at most 25 ms): where the hand IS now, not where the camera saw it.
 *   the reticle's tail     an underdamped follower of the head. Head and tail are the two ends of the
 *                          drawn reticle, so it LEANS into a movement and STRETCHES with its speed
 *                          (lag = speed x 2 zeta / omega), and when the hand stops it overshoots a
 *                          little and SETTLES: the hand's velocity, shown.
 *   the radius             tightens with `closing` (the two fingers' aperture): a tap is ANTICIPATED
 *                          before it lands, and a hand that is only drifting shut is seen doing it.
 *   the cell field         the grid cell under the ray swells (underdamped), the one it left relaxes:
 *                          what the ray is on, and the moment it changes.
 *   the pull               a soft snap of the reticle toward the pin within reach, which fades with
 *                          the ray's speed: it never fights a deliberate move, and what it snaps to is
 *                          exactly what a tap would select. A HAND's ray only: the mouse's reticle is
 *                          where the pointer is, always (2026-11-30, with workbench-detent.ts).
 *   the ripple             a ring that runs out across the grid from the point of a tap, as strong as
 *                          the tap was sharp: that it landed, and where (the hand has drifted since).
 *   the grip               `point2` taking hold of the grid (0..1 over the hold), released underdamped,
 *                          so it springs open past rest: the grab state, on the surface.
 *   the tension            a vector along the drag, as long as the drag is fast; and the kick, an
 *                          impulse of the release velocity that overshoots and settles: inertia, seen.
 *   the fingers            four strokes and a thumb, each as long as that finger is extended: the
 *                          hand's own presence as a few strokes, not a picture of a skeleton.
 *   the trust              follows the tracking confidence: the strokes dim and break when the
 *                          system is unsure, so he SEES it.
 *   the breath             a slow breathing of the waiting ring while a camera is live and no hand is
 *                          engaged. It stops the INSTANT a hand engages (cut, not eased).
 *   the dwell              the fist's ring: it IS the dwell (no spring while filling), and unwinds if
 *                          the fist is let go early.
 *
 * AND THE FRAME (2026-11-30; docs/14-WORKBENCH-IDEAS § 21), the quiet instrument at the edge of the
 * view that says whether his hand is seen, offered, and inside the region where it works:
 *
 *   the offer              the frame's corners reach out as the offer's dwell fills (`offer`): seen,
 *                          then offered, then his.
 *   the place              two marks on the frame's edges follow where the hand is in its region
 *                          (`reachX`, `reachY`), and the frame's own size its distance (`reachZ`).
 *   the edge               the side he is about to leave by brightens and bows in, by `edge`: the
 *                          hand's nearness to a wall with its own speed counted, so it comes BEFORE.
 *   the word               why a hand that is seen is not followed (`why`): present while it is so.
 *   the detent             a grid line passing the middle of the view while a hand turns the globe:
 *                          the marks at the middle of the frame's edges flash, the grip twitches,
 *                          and `takeDetents` hands the count to whoever ticks the wrist.
 *
 * ENGINE RULES, the simulation's own (workbench-sim.ts): fixed steps of 1/120 s; what is drawn is
 * the last two steps blended; the state is typed arrays made once, so a step allocates nothing; rest
 * is exact; and it owns no clock. "Allocates nothing" is meant literally and was measured by counting
 * collections, which is why a spring here is called with whole numbers only (a number passed to a
 * function that was not inlined is boxed on the heap) and why a length is a square root written out
 * (the variadic library call boxes every argument and its result: 64 bytes a call). In the window it is stepped by the SIMULATION's step count
 * (`run`), so there is one clock; alone (a test) it has the same `advance`, `pause`, `scrubTo`,
 * `save` and `load` as the simulation.
 */

/* ────────────────────────── the numbers ────────────────────────── */

export const WB_FEEL = Object.freeze({
  /**
   * The head: critically damped, this stiff (rad/s): 60 % of a correction in 10 ms. It is stiff because
   * it has little to smooth: between samples the target itself moves, carried by the measured velocity.
   */
  headOmega: 200,
  /** A sample's measured velocity is carried forward for its age, at most this long. */
  predictMs: 25,
  /** The tail: stiffness and damping. Underdamped: it overshoots the head by about 12 % and settles. */
  tailOmega: 34,
  tailZeta: 0.56,
  /** The radius: stiffness, damping, and how much of it `closing` takes away. */
  radiusOmega: 60,
  radiusZeta: 0.62,
  tighten: 0.58,
  /** The cell under the ray swells with this spring; one that was left relaxes critically at the second stiffness. */
  cellOmega: 30,
  cellZeta: 0.5,
  cellRelaxOmega: 16,
  /** The pull toward a pin: its stiffness, and the ray speed (NDC a second) at which it is gone. */
  pullOmega: 26,
  pullGoneSpeed: 0.6,
  /** A pin under the ray swells its ring with this spring. */
  hoverOmega: 32,
  hoverZeta: 0.45,
  /** The ripple: degrees of arc a second, how long it lives (ms), and how far it has faded by then. */
  rippleDegPerS: 70,
  rippleMs: 900,
  /** The grip: stiffness; damping while taking hold and while letting go. */
  gripOmega: 34,
  gripZeta: 0.9,
  gripReleaseZeta: 0.32,
  /** The tension: seconds of the drag's velocity it is long, its cap (NDC), and its spring. */
  tensionS: 0.09,
  tensionMax: 0.3,
  tensionOmega: 42,
  tensionZeta: 0.8,
  /** The kick on release: seconds of the release velocity, its cap, and its (very underdamped) spring. */
  kickS: 0.06,
  kickMax: 0.22,
  kickOmega: 21,
  kickZeta: 0.3,
  /** The fingers and the trust. */
  fingerOmega: 55,
  fingerZeta: 0.75,
  trustOmega: 24,
  /** The marks' presence (the ray alive, a hand engaged, a hand seen): critically damped. */
  aliveOmega: 40,
  /** The breath: its period (ms), and how fast it eases IN (it never eases out: it is cut). */
  breathMs: 4200,
  breathInOmega: 6,
  /** A hand that is seen and not engaged: how closely its mark follows where it is. */
  seenOmega: 30,
  /** The dwell ring unwinding, and the flash when it fires (time constant, ms). */
  dwellOmega: 30,
  flashTauMs: 220,
  /** THE FRAME. The warning of an edge: critically damped, and quick (it is a warning). */
  edgeOmega: 45,
  /** A detent's flash dies away with this time constant (ms), and kicks the grip's spring by this much. */
  detentTauMs: 140,
  detentKick: 5
});

export const MOTION_CELLS = 6;
export const MOTION_RIPPLES = 3;

/** A spring this close to its target, and this slow, IS at its target. */
const SNAP_X = 2e-4;
const SNAP_V = 2e-3;

// The state, as offsets into a Float64Array. Exported: the layer that draws it reads `shown` by these.
export const M = Object.freeze({
  TIME: 0,
  HX: 1, HY: 2, HVX: 3, HVY: 4,
  TX: 5, TY: 6, TVX: 7, TVY: 8,
  R: 9, RV: 10,
  ALIVE: 11, ALIVE_V: 12,
  HAND: 13, HAND_V: 14,
  SEEN: 15, SEEN_V: 16,
  SX: 17, SY: 18, SVX: 19, SVY: 20,
  TRUST: 21, TRUST_V: 22,
  F: 23, // 23..27: index, middle, ring, little, thumb
  FV: 28, // 28..32
  GRIP: 33, GRIP_V: 34,
  TENX: 35, TENY: 36, TENVX: 37, TENVY: 38,
  KX: 39, KY: 40, KVX: 41, KVY: 42,
  DWELL: 43, DWELL_V: 44, FLASH: 45,
  BREATH_PHASE: 46, BREATH_AMP: 47, BREATH_V: 48,
  PULL: 49, PULL_V: 50,
  HOVER: 51, HOVER_V: 52,
  /** How old the newest measurement of the ray is, ms: set by `measured`, and it grows with every step. */
  AGE: 53,
  /** Cells: MOTION_CELLS of (lat, lon, swell, velocity, in use). */
  CELLS: 54,
  CELL_STRIDE: 5,
  /** Ripples: MOTION_RIPPLES of (x, y, z of the body-frame point, age ms, strength). Age < 0: not in use. */
  RIPPLES: 54 + MOTION_CELLS * 5,
  RIPPLE_STRIDE: 5,
  /**
   * THE SECOND HAND (2026-11-30): its presence and that spring's speed; where it is and how fast it is
   * getting there (as SX, SY for a hand that is seen); its trust; then its five fingers and their speeds.
   */
  OTHER: 54 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OTHER_V: 55 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OX: 56 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OY: 57 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OVX: 58 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OVY: 59 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OTRUST: 60 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OTRUST_V: 61 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OF: 62 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5, // five
  OFV: 67 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5, // five
  /**
   * THE FRAME (2026-11-30). The offer; the warning and which wall it is of (a flag); where the hand is
   * in its region, how fast those marks are getting there, and whether that is being measured at all;
   * the reason's presence, which reason (a flag: `HANDS_WHY`'s place) and for how long, ms; the two
   * detent flashes and the presence of the marks they flash on; and what the wrist can do (a flag).
   */
  OFFER: 72 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  OFFER_V: 73 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  EDGE: 74 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  EDGE_V: 75 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  EDGE_SIDE: 76 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  RX: 77 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  RY: 78 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  RZ: 79 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  RVX: 80 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  RVY: 81 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  RVZ: 82 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  REACH: 83 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  REACH_V: 84 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  WORD: 85 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  WORD_V: 86 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  WHY: 87 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  WHY_AGE: 88 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  DETX: 89 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  DETY: 90 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  NOTCH: 91 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  NOTCH_V: 92 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  WRIST: 93 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  /**
   * THE MOUSE'S PULL (2026-11-30, when wave 3 was joined): the soft pull of the reticle toward the pin
   * under a ray that is NOT a hand's, exactly as `PULL` was for every ray before the snap was built.
   * `PULL` became the hand's alone (a hand's reticle goes all the way to the pin it has taken, with a
   * tether back to where the ray lands); the mouse keeps the law it always had, on a spring of its own.
   */
  MPULL: 94 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  MPULL_V: 95 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5,
  SIZE: 96 + MOTION_CELLS * 5 + MOTION_RIPPLES * 5
});

/**
 * The springs, by kind. A step of a damped spring is a fixed 2 x 2 matrix on (distance from the
 * target, velocity): the EXACT solution over the step, so a damping means what it says (a
 * semi-implicit step at these stiffnesses adds a quarter of critical damping of its own, and nothing
 * overshot). The four numbers depend only on the kind, and are made once.
 */
const K = Object.freeze({
  HEAD: 0, TAIL: 1, RADIUS: 2, CELL: 3, CELL_RELAX: 4, PULL: 5, HOVER: 6, HOVER_OUT: 7, GRIP: 8, GRIP_RELEASE: 9,
  TENSION: 10, KICK: 11, FINGER: 12, TRUST: 13, ALIVE: 14, BREATH_IN: 15, DWELL: 16, SEEN_AT: 17, EDGE: 18, COUNT: 19
});

function fillCoef(table: Float64Array, kind: number, omega: number, zeta: number, h: number): void {
  const o = kind * 4;
  if (zeta >= 1) {
    const e = Math.exp(-omega * h);
    table[o] = e * (1 + omega * h); table[o + 1] = e * h; table[o + 2] = -e * omega * omega * h; table[o + 3] = e * (1 - omega * h);
    return;
  }
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const e = Math.exp(-zeta * omega * h);
  const c = Math.cos(wd * h), sn = Math.sin(wd * h) / wd;
  table[o] = e * (c + zeta * omega * sn); table[o + 1] = e * sn; table[o + 2] = -e * omega * omega * sn; table[o + 3] = e * (c - zeta * omega * sn);
}

/** What the engine is pulled toward. One object; the caller writes its fields between steps. */
export interface MotionInput {
  /** There is a ray (a hand has it, or the mouse does, or the keyboard's in the middle of the view). */
  active: boolean;
  /** The ray is a hand's: the hand's mark is drawn. */
  hand: boolean;
  /** The ray, NDC, and its measured velocity, NDC a second. A new measurement of them is announced with `measured()`. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 0..1: how far the two fingers have closed toward the thumb. */
  closing: number;
  /** 0..1: how sure the tracking is. */
  trust: number;
  /** Extension of index, middle, ring, little, and the thumb's gap: 1 out .. 0 in. */
  fingers: Float64Array;
  /** `point2` taking hold, 0..1; and the globe is in the hand. */
  hold: number;
  dragging: boolean;
  /** The fist's dwell, 0..1. */
  dwell: number;
  /** A hand is seen that is not engaged, and where it is in its box, NDC. */
  seen: boolean;
  seenX: number;
  seenY: number;
  /** A camera is live and nobody has the ray: the waiting ring breathes. */
  waiting: boolean;
  /** The grid cell under the ray (its south-west corner, degrees), when the ray is on the sphere. */
  cellOn: boolean;
  cellLat: number;
  cellLon: number;
  /** A pin is within reach of the ray. */
  pinOn: boolean;
  /** A second hand is in view: where it is in its box (NDC), how sure, and its fingers (as `fingers`). */
  other: boolean;
  otherX: number;
  otherY: number;
  otherTrust: number;
  otherFingers: Float64Array;
  /**
   * THE FRAME (2026-11-30). What `senseHand` copies from the hand's own measurements, every sample.
   * `reachOn`: the hand's place in its region is being measured (false: nobody has said, and the frame
   * draws no place rather than a made-up one). Then the place, each axis -1..1 at the region's walls;
   * how near the hand is to leaving, 0..1, and by which wall (`REACH_SIDES`); the offer's dwell, 0..1;
   * why it is not followed (`HANDS_WHY`'s place; 0: it is); and the ray's wander at rest, NDC (RMS),
   * which the snap's band is scaled by (workbench-detent.ts).
   */
  reachOn: boolean;
  reachX: number;
  reachY: number;
  reachZ: number;
  edge: number;
  edgeSide: number;
  offer: number;
  why: number;
  jitter: number;
  /** The wrist (workbench-ticks.ts `wristOf`): 0 no watch is streaming, 1 it ticks, 2 it is there and detents are off. */
  wrist: number;
  /** The place of the map under the middle of the view, degrees: written by the presence layer as it draws, read by the detents. */
  viewOn: boolean;
  viewLat: number;
  viewLon: number;
}

export function createMotionInput(): MotionInput {
  return {
    active: false, hand: false, x: 0, y: 0, vx: 0, vy: 0, closing: 0, trust: 1, fingers: new Float64Array([1, 1, 1, 1, 1]), hold: 0, dragging: false, dwell: 0,
    seen: false, seenX: 0, seenY: 0, waiting: false, cellOn: false, cellLat: 0, cellLon: 0, pinOn: false,
    other: false, otherX: 0, otherY: 0, otherTrust: 1, otherFingers: new Float64Array([1, 1, 1, 1, 1]),
    reachOn: false, reachX: 0, reachY: 0, reachZ: 0, edge: 0, edgeSide: 0, offer: 0, why: 0, jitter: 0, wrist: 0,
    viewOn: false, viewLat: 0, viewLon: 0
  };
}

/**
 * The hand's own measurements of this sample, into the engine's input: THE FRAME's share, and the
 * wander the snap is scaled by. One call beside the controller's own copying
 * (src/renderer/hologram/workbench.ts `feed`); everything it writes is a number or a flag.
 */
export function senseHand(inp: MotionInput, feel: HandsFeel): void {
  inp.reachOn = feel.state !== 'none';
  inp.reachX = feel.reachX; inp.reachY = feel.reachY; inp.reachZ = feel.reachZ;
  inp.edge = feel.edge; inp.edgeSide = feel.edgeSide;
  inp.offer = feel.offer;
  inp.why = feel.whyCode;
  inp.jitter = feel.jitter;
}

export class WorkbenchMotion {
  readonly stepMs: number;
  readonly input: MotionInput = createMotionInput();
  private readonly prev = new Float64Array(M.SIZE);
  private readonly curr = new Float64Array(M.SIZE);
  /** The drawn state: the last two steps blended. Read by the offsets in `M`. */
  readonly shown = new Float64Array(M.SIZE);
  /** Where each spring is being pulled this step, by its own offset: a spring is called with whole numbers only. */
  private readonly to = new Float64Array(M.SIZE);
  /** The springs' step matrices, as asked for, and all critically damped (reduced motion). */
  private readonly coefs = new Float64Array(K.COUNT * 4);
  private readonly calm = new Float64Array(K.COUNT * 4);
  private acc = 0;
  private reduced = false;
  private wasActive = false;
  /** The grid lines passing the middle of the view while a hand turns the globe. */
  private readonly turn = new TurnDetents();
  private detents = 0;
  private readonly detentDecay: number;
  /** Alone, the engine has the simulation's clock controls. In the window `run` is called instead. */
  paused = false;
  rate = 1;
  steps = 0;

  constructor(stepMs: number = WB_STEP_MS) {
    this.stepMs = stepMs;
    const F = WB_FEEL;
    const kinds: readonly (readonly [number, number, number])[] = [
      [K.HEAD, F.headOmega, 1], [K.TAIL, F.tailOmega, F.tailZeta], [K.RADIUS, F.radiusOmega, F.radiusZeta],
      [K.CELL, F.cellOmega, F.cellZeta], [K.CELL_RELAX, F.cellRelaxOmega, 1], [K.PULL, F.pullOmega, 1],
      [K.HOVER, F.hoverOmega, F.hoverZeta], [K.HOVER_OUT, F.hoverOmega, 1], [K.GRIP, F.gripOmega, F.gripZeta], [K.GRIP_RELEASE, F.gripOmega, F.gripReleaseZeta],
      [K.TENSION, F.tensionOmega, F.tensionZeta], [K.KICK, F.kickOmega, F.kickZeta], [K.FINGER, F.fingerOmega, F.fingerZeta],
      [K.TRUST, F.trustOmega, 1], [K.ALIVE, F.aliveOmega, 1], [K.BREATH_IN, F.breathInOmega, 1], [K.DWELL, F.dwellOmega, 1], [K.SEEN_AT, F.seenOmega, 1],
      [K.EDGE, F.edgeOmega, 1]
    ];
    this.detentDecay = Math.exp(-stepMs / F.detentTauMs);
    for (const [kind, omega, zeta] of kinds) {
      fillCoef(this.coefs, kind, omega, zeta, stepMs / 1000);
      fillCoef(this.calm, kind, omega, 1, stepMs / 1000);
    }
    this.reset();
  }

  reset(): void {
    this.curr.fill(0);
    this.curr[M.R] = 1;
    this.curr[M.TRUST] = 1;
    for (let i = 0; i < 5; i++) { this.curr[M.F + i] = 1; this.curr[M.OF + i] = 1; }
    this.curr[M.OTRUST] = 1;
    for (let i = 0; i < MOTION_RIPPLES; i++) this.curr[M.RIPPLES + i * M.RIPPLE_STRIDE + 3] = -1;
    this.prev.set(this.curr);
    this.shown.set(this.curr);
    this.acc = 0;
    this.wasActive = false;
    this.steps = 0;
    const inp = this.input;
    inp.active = false; inp.hand = false; inp.seen = false; inp.waiting = false; inp.cellOn = false; inp.pinOn = false; inp.other = false;
    inp.vx = 0; inp.vy = 0; inp.closing = 0; inp.hold = 0; inp.dragging = false; inp.dwell = 0;
    inp.reachOn = false; inp.edge = 0; inp.edgeSide = 0; inp.offer = 0; inp.why = 0; inp.viewOn = false;
    this.turn.reset();
    this.detents = 0;
  }

  /** prefers-reduced-motion: nothing overshoots, nothing breathes, nothing leans; state is still shown. */
  setReducedMotion(on: boolean): void { this.reduced = on; }

  /* ────────────────────────── the clock ────────────────────────── */

  pause(): void { this.paused = true; }
  resume(): void { this.paused = false; }
  /** Engine time, ms: whole steps only. */
  get time(): number { return this.curr[M.TIME]!; }

  /** Real time passed (for a test, or a caller with no simulation): whole steps, then the blend. */
  advance(dtMs: number): number {
    if (this.paused || !(dtMs > 0)) return 0;
    this.acc += Math.min(WB_MAX_FRAME_MS, dtMs) * this.rate;
    let n = 0;
    while (this.acc >= this.stepMs) { this.step(); this.acc -= this.stepMs; n++; }
    this.blend(this.acc / this.stepMs);
    return n;
  }

  /** In the window: the simulation ran `steps` steps this frame and its remainder is `alpha` of one. */
  run(steps: number, alpha: number): void {
    this.remainder[0] = alpha;
    this.runFrame(steps);
  }

  /** The simulation's remainder of a step, 0..1, for `runFrame`: written here so that the call carries whole numbers only. */
  readonly remainder = new Float64Array(1);

  /** `run`, with the remainder taken from `remainder[0]`: what the frame loop calls. */
  runFrame(steps: number): void {
    for (let i = 0; i < steps; i++) this.step();
    this.blend(this.remainder[0]!);
  }

  scrubTo(ms: number): void {
    if (ms < this.curr[M.TIME]! - 1e-9) throw new Error('THE MOTION CLOCK SCRUBS FORWARD: load() A SAVED STATE TO GO BACK');
    while (this.curr[M.TIME]! + this.stepMs <= ms + 1e-9) this.step();
    // The view is the state AT that time (not one step behind it), and motion goes on from there.
    this.prev.set(this.curr);
    this.acc = 0;
    this.blend(0);
  }

  save(): Float64Array {
    const out = new Float64Array(M.SIZE * 2 + 5);
    out.set(this.curr, 0);
    out.set(this.prev, M.SIZE);
    out[M.SIZE * 2] = this.acc;
    out[M.SIZE * 2 + 1] = this.wasActive ? 1 : 0;
    out.set(this.turn.zone, M.SIZE * 2 + 2);
    return out;
  }

  load(saved: Float64Array): void {
    this.curr.set(saved.subarray(0, M.SIZE));
    this.prev.set(saved.subarray(M.SIZE, M.SIZE * 2));
    this.acc = saved[M.SIZE * 2]!;
    this.wasActive = saved[M.SIZE * 2 + 1]! > 0.5;
    this.turn.zone.set(saved.subarray(M.SIZE * 2 + 2, M.SIZE * 2 + 5));
    this.blend(this.acc / this.stepMs);
  }

  /** Nothing is moving and nothing is shown: the engine has nothing to draw. */
  get atRest(): boolean {
    const s = this.curr;
    if (s[M.ALIVE]! !== 0 || s[M.SEEN]! !== 0 || s[M.HAND]! !== 0 || s[M.BREATH_AMP]! !== 0 || s[M.FLASH]! !== 0 || s[M.OTHER]! !== 0) return false;
    if (s[M.OFFER]! !== 0 || s[M.EDGE]! !== 0 || s[M.REACH]! !== 0 || s[M.WORD]! !== 0 || s[M.NOTCH]! !== 0 || s[M.DETX]! !== 0 || s[M.DETY]! !== 0) return false;
    for (let i = 0; i < MOTION_RIPPLES; i++) if (s[M.RIPPLES + i * M.RIPPLE_STRIDE + 3]! >= 0) return false;
    for (let i = 0; i < MOTION_CELLS; i++) if (s[M.CELLS + i * M.CELL_STRIDE + 4]! > 0.5) return false;
    return true;
  }

  /* ────────────────────────── events ────────────────────────── */

  /** A new measurement of the ray has just been written to `input` (x, y, vx, vy), and it is this old, ms. */
  measured(ageMs = 0): void {
    this.curr[M.AGE] = ageMs > 0 ? ageMs : 0;
  }

  /** A tap landed on the body-frame point (x, y, z), this sharp (0..1): a ripple runs out from it, and the radius pops. */
  tap(x: number, y: number, z: number, strength: number): void {
    const s = this.curr;
    // The oldest slot (or a free one).
    let slot = 0;
    let oldest = -1;
    for (let i = 0; i < MOTION_RIPPLES; i++) {
      const age = s[M.RIPPLES + i * M.RIPPLE_STRIDE + 3]!;
      if (age < 0) { slot = i; oldest = Number.POSITIVE_INFINITY; break; }
      if (age > oldest) { oldest = age; slot = i; }
    }
    const o = M.RIPPLES + slot * M.RIPPLE_STRIDE;
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    const k = strength < 0.2 ? 0.2 : strength > 1 ? 1 : strength;
    s[o] = x / l; s[o + 1] = y / l; s[o + 2] = z / l; s[o + 3] = 0; s[o + 4] = k;
    for (let i = 0; i < M.RIPPLE_STRIDE; i++) this.prev[o + i] = s[o + i]!;
    // The fingers have just come apart: the reticle springs open from tight.
    if (!this.reduced) s[M.RV] = s[M.RV]! + 9 * k;
  }

  /** The globe was let go of while the hand moved at (vx, vy) NDC a second: the kick, which overshoots and settles. */
  released(vx: number, vy: number): void {
    if (this.reduced) return;
    const s = this.curr;
    let kx = vx * WB_FEEL.kickS, ky = vy * WB_FEEL.kickS;
    const l = Math.sqrt(kx * kx + ky * ky);
    if (l > WB_FEEL.kickMax) { kx *= WB_FEEL.kickMax / l; ky *= WB_FEEL.kickMax / l; }
    s[M.KX] = kx; s[M.KY] = ky; s[M.KVX] = 0; s[M.KVY] = 0;
  }

  /** The fist's dwell completed. */
  fired(): void {
    this.curr[M.FLASH] = 1;
  }

  /**
   * Detents crossed since this was last asked: grid lines that passed the middle of the view while a
   * HAND was turning the globe. Whoever ticks the wrist asks once a frame; asking empties it.
   */
  takeDetents(): number {
    const n = this.detents;
    this.detents = 0;
    return n;
  }

  /* ────────────────────────── one step ────────────────────────── */

  /** The spring at offset `x` (velocity at `v`), of this kind, one step toward `to[x]`. Whole-number arguments only: nothing is boxed. */
  private spring(x: number, v: number, kind: number): void {
    const s = this.curr;
    const to = this.to[x]!;
    const d = s[x]! - to;
    const vel = s[v]!;
    if (d === 0 && vel === 0) return;
    const k = this.reduced ? this.calm : this.coefs;
    const o = kind * 4;
    let nx = to + k[o]! * d + k[o + 1]! * vel;
    let nv = k[o + 2]! * d + k[o + 3]! * vel;
    if (Math.abs(nx - to) < SNAP_X && Math.abs(nv) < SNAP_V) { nx = to; nv = 0; }
    s[x] = nx;
    s[v] = nv;
  }

  step(): void {
    const s = this.curr;
    const to = this.to;
    const inp = this.input;
    const F = WB_FEEL;
    this.prev.set(s);
    const hand = inp.active && inp.hand;

    // ── the ray: head, tail ──────────────────────────────────────────────────────────────────────
    if (inp.active) {
      const age = s[M.AGE]!;
      const lead = hand && !this.reduced ? (age < F.predictMs ? age : F.predictMs) / 1000 : 0;
      const tx = inp.x + inp.vx * lead;
      const ty = inp.y + inp.vy * lead;
      if (!this.wasActive && s[M.ALIVE]! < 0.05) {
        // A ray that appears is THERE: it does not fly in from where the last one was.
        s[M.HX] = tx; s[M.HY] = ty; s[M.HVX] = 0; s[M.HVY] = 0;
        s[M.TX] = tx; s[M.TY] = ty; s[M.TVX] = 0; s[M.TVY] = 0;
        this.prev[M.HX] = tx; this.prev[M.HY] = ty; this.prev[M.TX] = tx; this.prev[M.TY] = ty;
      }
      to[M.HX] = tx; to[M.HY] = ty;
      this.spring(M.HX, M.HVX, K.HEAD);
      this.spring(M.HY, M.HVY, K.HEAD);
      s[M.AGE] = age + this.stepMs;
    }
    to[M.TX] = s[M.HX]!; to[M.TY] = s[M.HY]!;
    this.spring(M.TX, M.TVX, K.TAIL);
    this.spring(M.TY, M.TVY, K.TAIL);
    to[M.ALIVE] = inp.active ? 1 : 0;
    this.spring(M.ALIVE, M.ALIVE_V, K.ALIVE);
    to[M.HAND] = hand ? 1 : 0;
    this.spring(M.HAND, M.HAND_V, K.ALIVE);

    // ── the radius: tighter as the fingers close ─────────────────────────────────────────────────
    const closing = hand ? (inp.closing < 0 ? 0 : inp.closing > 1 ? 1 : inp.closing) : 0;
    to[M.R] = 1 - F.tighten * closing;
    this.spring(M.R, M.RV, K.RADIUS);

    // ── a hand that is seen and not engaged ──────────────────────────────────────────────────────
    const seen = inp.seen && !hand;
    if (seen) {
      if (s[M.SEEN]! < 0.02) { s[M.SX] = inp.seenX; s[M.SY] = inp.seenY; s[M.SVX] = 0; s[M.SVY] = 0; this.prev[M.SX] = inp.seenX; this.prev[M.SY] = inp.seenY; }
      to[M.SX] = inp.seenX; to[M.SY] = inp.seenY;
      this.spring(M.SX, M.SVX, K.SEEN_AT);
      this.spring(M.SY, M.SVY, K.SEEN_AT);
    }
    to[M.SEEN] = seen ? 1 : 0;
    this.spring(M.SEEN, M.SEEN_V, K.ALIVE);

    // ── the second hand: where it is, how sure, its fingers; the same springs as the first's ──────
    const other = inp.other && inp.active;
    if (other) {
      if (s[M.OTHER]! < 0.02) { s[M.OX] = inp.otherX; s[M.OY] = inp.otherY; s[M.OVX] = 0; s[M.OVY] = 0; this.prev[M.OX] = inp.otherX; this.prev[M.OY] = inp.otherY; }
      to[M.OX] = inp.otherX; to[M.OY] = inp.otherY;
      this.spring(M.OX, M.OVX, K.SEEN_AT);
      this.spring(M.OY, M.OVY, K.SEEN_AT);
    }
    to[M.OTHER] = other ? 1 : 0;
    this.spring(M.OTHER, M.OTHER_V, K.ALIVE);
    to[M.OTRUST] = other ? (inp.otherTrust < 0 ? 0 : inp.otherTrust > 1 ? 1 : inp.otherTrust) : 1;
    this.spring(M.OTRUST, M.OTRUST_V, K.TRUST);
    for (let i = 0; i < 5; i++) {
      const want = other ? inp.otherFingers[i]! : 1;
      to[M.OF + i] = want < 0 ? 0 : want > 1 ? 1 : want;
      this.spring(M.OF + i, M.OFV + i, K.FINGER);
    }

    // ── the hand's own strokes, and how sure the system is of them ───────────────────────────────
    const shownHand = hand || seen;
    for (let i = 0; i < 5; i++) {
      const want = shownHand ? inp.fingers[i]! : 1;
      to[M.F + i] = want < 0 ? 0 : want > 1 ? 1 : want;
      this.spring(M.F + i, M.FV + i, K.FINGER);
    }
    to[M.TRUST] = shownHand ? (inp.trust < 0 ? 0 : inp.trust > 1 ? 1 : inp.trust) : 1;
    this.spring(M.TRUST, M.TRUST_V, K.TRUST);

    // ── the grip, the tension, the kick ──────────────────────────────────────────────────────────
    const hold = hand ? (inp.dragging ? 1 : inp.hold < 0 ? 0 : inp.hold > 1 ? 1 : inp.hold) : 0;
    to[M.GRIP] = hold;
    this.spring(M.GRIP, M.GRIP_V, hold > 0 ? K.GRIP : K.GRIP_RELEASE);
    let wantX = 0, wantY = 0;
    if (hand && inp.dragging && !this.reduced) {
      wantX = inp.vx * F.tensionS; wantY = inp.vy * F.tensionS;
      const l = Math.sqrt(wantX * wantX + wantY * wantY);
      if (l > F.tensionMax) { wantX *= F.tensionMax / l; wantY *= F.tensionMax / l; }
    }
    to[M.TENX] = wantX; to[M.TENY] = wantY;
    this.spring(M.TENX, M.TENVX, K.TENSION);
    this.spring(M.TENY, M.TENVY, K.TENSION);
    to[M.KX] = 0; to[M.KY] = 0;
    this.spring(M.KX, M.KVX, K.KICK);
    this.spring(M.KY, M.KVY, K.KICK);

    // ── the fist's ring: it IS the dwell while it fills, and unwinds when the fist is let go ─────
    const dwell = hand ? (inp.dwell < 0 ? 0 : inp.dwell > 1 ? 1 : inp.dwell) : 0;
    if (dwell >= s[M.DWELL]!) { s[M.DWELL] = dwell; s[M.DWELL_V] = 0; } else { to[M.DWELL] = dwell; this.spring(M.DWELL, M.DWELL_V, K.DWELL); }
    if (s[M.FLASH]! > 0) { const f = s[M.FLASH]! * Math.exp(-this.stepMs / F.flashTauMs); s[M.FLASH] = f < 0.004 ? 0 : f; }

    // ── the breath: only while waiting, and cut the instant a hand engages ───────────────────────
    if (hand || !inp.waiting || this.reduced) {
      s[M.BREATH_AMP] = 0; s[M.BREATH_V] = 0; s[M.BREATH_PHASE] = 0;
    } else {
      to[M.BREATH_AMP] = 1;
      this.spring(M.BREATH_AMP, M.BREATH_V, K.BREATH_IN);
      const phase = s[M.BREATH_PHASE]! + (2 * Math.PI * this.stepMs) / F.breathMs;
      s[M.BREATH_PHASE] = phase >= 2 * Math.PI ? phase - 2 * Math.PI : phase;
    }

    // ── THE FRAME: the offer, the hand's place in its region, the edge it is about to leave by, the reason ──
    to[M.OFFER] = hand ? 1 : seen ? (inp.offer < 0 ? 0 : inp.offer > 1 ? 1 : inp.offer) : 0;
    this.spring(M.OFFER, M.OFFER_V, K.ALIVE);
    const placed = inp.reachOn && shownHand;
    if (placed) {
      const rx = inp.reachX < -1.25 ? -1.25 : inp.reachX > 1.25 ? 1.25 : inp.reachX;
      const ry = inp.reachY < -1.25 ? -1.25 : inp.reachY > 1.25 ? 1.25 : inp.reachY;
      const rz = inp.reachZ < -1.25 ? -1.25 : inp.reachZ > 1.25 ? 1.25 : inp.reachZ;
      if (s[M.REACH]! < 0.02) {
        // Marks that appear are THERE, as the ray is.
        s[M.RX] = rx; s[M.RY] = ry; s[M.RZ] = rz; s[M.RVX] = 0; s[M.RVY] = 0; s[M.RVZ] = 0;
        this.prev[M.RX] = rx; this.prev[M.RY] = ry; this.prev[M.RZ] = rz;
      }
      to[M.RX] = rx; to[M.RY] = ry; to[M.RZ] = rz;
      this.spring(M.RX, M.RVX, K.SEEN_AT);
      this.spring(M.RY, M.RVY, K.SEEN_AT);
      this.spring(M.RZ, M.RVZ, K.SEEN_AT);
      if (inp.edgeSide > 0) s[M.EDGE_SIDE] = inp.edgeSide;
    }
    to[M.REACH] = placed ? 1 : 0;
    this.spring(M.REACH, M.REACH_V, K.ALIVE);
    to[M.EDGE] = placed ? (inp.edge < 0 ? 0 : inp.edge > 1 ? 1 : inp.edge) : 0;
    this.spring(M.EDGE, M.EDGE_V, K.EDGE);
    const why = inp.why > 0 ? inp.why : 0;
    if (why > 0) {
      if (s[M.WHY]! !== why) { s[M.WHY] = why; s[M.WHY_AGE] = 0; } else s[M.WHY_AGE] = s[M.WHY_AGE]! + this.stepMs;
    }
    to[M.WORD] = why > 0 ? 1 : 0;
    this.spring(M.WORD, M.WORD_V, K.ALIVE);
    if (why === 0 && s[M.WORD]! === 0) { s[M.WHY] = 0; s[M.WHY_AGE] = 0; }
    s[M.WRIST] = inp.wrist;

    // ── detents: a grid line passes the middle of the view while a hand turns the globe ──────────
    const turning = hand && inp.dragging;
    if (turning && inp.viewOn) {
      this.turn.at[0] = inp.viewLat; this.turn.at[1] = inp.viewLon;
      const crossed = this.turn.step();
      if (crossed !== 0) {
        if ((crossed & DETENT_MERIDIAN) !== 0) s[M.DETX] = 1;
        if ((crossed & DETENT_PARALLEL) !== 0) s[M.DETY] = 1;
        this.detents++;
        // Felt in the picture: the grip twitches shut and comes back.
        if (!this.reduced) s[M.GRIP_V] = s[M.GRIP_V]! + F.detentKick;
      }
    } else {
      this.turn.reset();
    }
    if (s[M.DETX]! > 0) { const d = s[M.DETX]! * this.detentDecay; s[M.DETX] = d < 0.004 ? 0 : d; }
    if (s[M.DETY]! > 0) { const d = s[M.DETY]! * this.detentDecay; s[M.DETY] = d < 0.004 ? 0 : d; }
    to[M.NOTCH] = turning ? 1 : 0;
    this.spring(M.NOTCH, M.NOTCH_V, K.ALIVE);

    // ── the pull toward a pin, and the pin's own swell ───────────────────────────────────────────
    const speed = Math.sqrt(inp.vx * inp.vx + inp.vy * inp.vy);
    const near = inp.active && inp.pinOn;
    // The pull is a hand's: the mouse's reticle is exactly where the pointer is.
    to[M.PULL] = near && hand && speed < F.pullGoneSpeed ? 1 - speed / F.pullGoneSpeed : 0;
    this.spring(M.PULL, M.PULL_V, K.PULL);
    // The mouse's (and the keyboard's) own, as it always was: the same law, the same spring, for a ray that is no hand's.
    to[M.MPULL] = near && !hand && speed < F.pullGoneSpeed ? 1 - speed / F.pullGoneSpeed : 0;
    this.spring(M.MPULL, M.MPULL_V, K.PULL);
    to[M.HOVER] = near ? 1 : 0;
    this.spring(M.HOVER, M.HOVER_V, near ? K.HOVER : K.HOVER_OUT);

    // ── the cell field ───────────────────────────────────────────────────────────────────────────
    let mine = -1;
    if (inp.active && inp.cellOn) {
      let free = -1;
      let weakest = -1;
      let least = Number.POSITIVE_INFINITY;
      for (let i = 0; i < MOTION_CELLS; i++) {
        const o = M.CELLS + i * M.CELL_STRIDE;
        if (s[o + 4]! > 0.5) {
          if (s[o] === inp.cellLat && s[o + 1] === inp.cellLon) { mine = i; break; }
          if (s[o + 2]! < least) { least = s[o + 2]!; weakest = i; }
        } else if (free < 0) free = i;
      }
      if (mine < 0) {
        mine = free >= 0 ? free : weakest;
        const o = M.CELLS + mine * M.CELL_STRIDE;
        s[o] = inp.cellLat; s[o + 1] = inp.cellLon; s[o + 2] = 0; s[o + 3] = 0; s[o + 4] = 1;
        for (let k = 0; k < M.CELL_STRIDE; k++) this.prev[o + k] = s[o + k]!;
      }
    }
    for (let i = 0; i < MOTION_CELLS; i++) {
      const o = M.CELLS + i * M.CELL_STRIDE;
      if (s[o + 4]! < 0.5) continue;
      if (i === mine) { to[o + 2] = 1; this.spring(o + 2, o + 3, K.CELL); } else {
        to[o + 2] = 0;
        this.spring(o + 2, o + 3, K.CELL_RELAX);
        if (s[o + 2] === 0 && s[o + 3] === 0) s[o + 4] = 0;
      }
    }

    // ── the ripples ──────────────────────────────────────────────────────────────────────────────
    for (let i = 0; i < MOTION_RIPPLES; i++) {
      const o = M.RIPPLES + i * M.RIPPLE_STRIDE + 3;
      if (s[o]! < 0) continue;
      const age = s[o]! + this.stepMs;
      s[o] = age >= F.rippleMs ? -1 : age;
    }

    this.wasActive = inp.active;
    s[M.TIME] = s[M.TIME]! + this.stepMs;
    this.steps++;
  }

  /** The drawn state: the last two steps blended by `alpha`. Flags, places and slots are the current ones. */
  blend(alpha: number): void {
    const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    const p = this.prev, c = this.curr, o = this.shown;
    for (let i = 0; i < M.SIZE; i++) o[i] = p[i]! + (c[i]! - p[i]!) * a;
    for (let i = 0; i < MOTION_CELLS; i++) {
      const k = M.CELLS + i * M.CELL_STRIDE;
      o[k] = c[k]!; o[k + 1] = c[k + 1]!; o[k + 4] = c[k + 4]!;
      if (p[k + 4]! < 0.5) o[k + 2] = c[k + 2]!;
    }
    for (let i = 0; i < MOTION_RIPPLES; i++) {
      const k = M.RIPPLES + i * M.RIPPLE_STRIDE;
      o[k] = c[k]!; o[k + 1] = c[k + 1]!; o[k + 2] = c[k + 2]!; o[k + 4] = c[k + 4]!;
      // A ripple that ended, or one that began: not a blend of the two.
      if (c[k + 3]! < 0 || p[k + 3]! < 0) o[k + 3] = c[k + 3]!;
    }
    o[M.BREATH_PHASE] = c[M.BREATH_PHASE]!;
    // Flags, and a count that starts again: the current ones, never a blend of two.
    o[M.EDGE_SIDE] = c[M.EDGE_SIDE]!; o[M.WHY] = c[M.WHY]!; o[M.WHY_AGE] = c[M.WHY_AGE]!; o[M.WRIST] = c[M.WRIST]!;
  }

  /** The breath, -1..1, as drawn. Zero unless waiting. */
  get breath(): number {
    return this.shown[M.BREATH_AMP]! * Math.sin(this.shown[M.BREATH_PHASE]!);
  }
}

/* ────────────────────────── the honest states ────────────────────────── */

/**
 * What the hands are, for the person inside the globe: one of these, always, each drawn differently
 * and each with one line of words (docs/14 § Presence).
 *
 *   switch-off  gesture control is switched off: no camera is open. The mouse and the keys work.
 *   starting    the switch is on and the daemon is coming up or being checked.
 *   camera-off  the daemon is up and the camera is not (or another fault): shown broken.
 *   no-feed     everything says it is up, and no frame has reached this window for half a second.
 *   no-hand     frames are arriving and nobody's hand is in them. The waiting ring breathes.
 *   seen        a hand is seen and is not engaged: it must be offered, open, palm to the screen.
 *   unsure      a hand is tracked and the system is not sure of it (the daemon's lift into metres
 *               is failing its checks). It still obeys; it is drawn dim and broken.
 *   engaged     the hand has the ray.
 */
export type PresenceState = 'switch-off' | 'starting' | 'camera-off' | 'no-feed' | 'no-hand' | 'seen' | 'unsure' | 'engaged';

export const PRESENCE_STATES: readonly PresenceState[] = ['switch-off', 'starting', 'camera-off', 'no-feed', 'no-hand', 'seen', 'unsure', 'engaged'];

/** What main's gesture status says of the source, as the window reads it. */
export type HandsSource = 'unknown' | 'off' | 'starting' | 'fault' | 'live';

/** A feed is stale when its last sample is older than this. The daemon sends frames at 30 a second even when idle. */
export const FEED_STALE_MS = 500;

export function presenceState(input: { source: HandsSource; feedAgeMs: number | null; hands: 'none' | 'seen' | 'engaged'; unsure: boolean }): PresenceState {
  return presenceOf(input.source, input.feedAgeMs === null ? -1 : input.feedAgeMs, input.hands, input.unsure);
}

/** `presenceState` by position, for the frame loop: `feedAgeMs` below zero is "no sample has ever arrived". */
export function presenceOf(source: HandsSource, feedAgeMs: number, hands: 'none' | 'seen' | 'engaged', unsure: boolean): PresenceState {
  const fresh = feedAgeMs >= 0 && feedAgeMs <= FEED_STALE_MS;
  // Frames that are arriving are believed over a status that has not caught up.
  if (!fresh) {
    if (source === 'off' || source === 'unknown') return 'switch-off';
    if (source === 'starting') return 'starting';
    if (source === 'fault') return 'camera-off';
    return 'no-feed';
  }
  if (hands === 'none') return 'no-hand';
  if (unsure) return 'unsure';
  return hands === 'seen' ? 'seen' : 'engaged';
}

/** One line each, in the board's voice: what is so, and what to do. */
export const PRESENCE_WORDS: Record<PresenceState, string> = {
  'switch-off': 'HANDS OFF — THE GESTURE SWITCH IS OFF. MOUSE AND KEYS WORK',
  starting: 'HANDS STARTING — THE CAMERA IS COMING UP',
  'camera-off': 'NO CAMERA — HANDS CANNOT BE SEEN. MOUSE AND KEYS WORK',
  'no-feed': 'NO HAND DATA — THE CAMERA IS ON AND NOTHING IS ARRIVING',
  'no-hand': 'NO HAND — OFFER AN OPEN PALM TO THE SCREEN',
  seen: 'HAND SEEN, NOT ENGAGED — OPEN IT, PALM TO THE SCREEN',
  unsure: 'TRACKING UNSURE — DEPTH DOES NOT AGREE WITH THE HAND. IT STILL OBEYS',
  engaged: 'HAND ENGAGED'
};
