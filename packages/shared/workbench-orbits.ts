import type { HoloAction, HoloKind } from './holo-scene.js';
import { WB_CAMERA, clamp01, smoothstep } from './workbench-camera.js';

/**
 * The Workbench's eight satellites (docs/14-WORKBENCH.md § The orbit; wave-2 brief, item 6): the
 * last eight files touched, each on an orbit of its own, outside the globe and inside it.
 *
 * Everything here is a pure function of ONE number, the simulation's time in milliseconds
 * (workbench-sim.ts's clock). Nothing integrates: where a satellite is, how far a flight has got and
 * which phase it is in are all read off that time, so the layer can be paused, slowed, scrubbed and
 * drawn at any frame rate and comes out the same (test/workbench-orbits.test.ts).
 *
 * TWO STAGINGS, AND THE WAY BETWEEN THEM
 *
 *   OUTSIDE   Eight Kepler ellipses round the globe, the globe's centre at a focus, in the globe's
 *             own frame: they ride its turn like the moons do, so the picture is still a camera
 *             flying round a world. The elements were searched so that the eight CURVES never come
 *             within 0.07 globe radii of each other (`OUTSIDE_ORBITS`): whatever the phases and the
 *             speeds, two satellites cannot meet. Each moves by Kepler's second law, faster at
 *             periapsis; two of them go the other way round.
 *
 *   INSIDE    The viewer sits at z = 0.6 looking at the far wall, and an orbit round the globe's
 *             centre would pass through his face twice a lap. So inside the satellites circle his
 *             LINE OF SIGHT instead: ellipses in the frame of the view, round its edge, each with
 *             its own depth and tilt, and where the display is wide enough alternately in an outer
 *             and an inner lane with its own shape and roll (`INSIDE_ORBITS`). All eight take the
 *             same time to go round, an eighth of a lap apart, measured in distance along the ring
 *             on the display: none can overtake another, and no two cards ever overlap (tested on
 *             four display shapes). Their depth is a FRACTION of the way to the wall along each
 *             line of sight, so they are in front of the wall at any radius, they do not move on the
 *             display when the sphere is resized, and none comes nearer the eye than a third of a
 *             globe radius. The middle of the view, where the ray, the wall and (later) the orb are,
 *             is never entered.
 *
 *   BETWEEN   `stageOf(enter)`, 0 outside to 1 inside, blends the two positions in world space as the
 *             camera dollies in: the ring of files follows him through the glass and opens out round
 *             him. It is a function of the same eased `enter`, so it reverses as the camera does.
 *
 * A FILE'S LIFE (`OrbitRing`). A touch reserves a slot; the orb's spine REACHES from the slot's
 * place on the orbit to the file's place on the sphere, LATCHES on it, and the file is PULLED along
 * the spine into orbit, the spine letting go from the far end (`ORBIT_MS`). The ninth file takes the
 * slot of the one touched longest ago, which eases back down a spine of its own to its place. All of
 * it is a chain of durations from one start time, so it too is a function of the clock.
 *
 * Trajectories. `cutDashes` turns a projected orbit into dashes of WHOLE pixels: each starts at a
 * fixed point of the orbit and is an exact number of pixels long however the line is foreshortened,
 * so a dash never changes length as the camera moves, and never lands between two pixels.
 *
 * Allocation: every function the frame loop calls writes into arrays the caller owns.
 */

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

export const ORBIT_COUNT = 8;

/** A file in the ring: what the feed said about it (holo-scene.ts `HoloItem`), and nothing invented. */
export interface OrbitFile {
  id: string;
  name: string;
  path: string;
  kind: HoloKind;
  lat: number;
  lon: number;
  moon?: string;
}

/* ────────────────────────── outside: Kepler ellipses round the globe ────────────────────────── */

export interface KeplerOrbit {
  /** Semi-major axis, globe radii. */
  a: number;
  e: number;
  /** Inclination (about x) and the turn of the ascending node (about y, the globe's pole), radians. */
  incl: number;
  node: number;
  /** Argument of periapsis, in the orbit's own plane. */
  peri: number;
  /** Mean anomaly at time zero, and the mean motion in radians per ms (negative: retrograde). */
  m0: number;
  n: number;
}

/** One lap of an orbit of semi-major axis 1.43 takes this long; the others follow Kepler's third law. */
export const OUTSIDE_PERIOD_MS = 84_000;
const N0 = TAU / OUTSIDE_PERIOD_MS;
const kepler = (a: number, e: number, incl: number, node: number, peri: number, m0: number, dir: 1 | -1): KeplerOrbit =>
  ({ a, e, incl, node, peri, m0, n: dir * N0 * Math.pow(1.43 / a, 1.5) });

/**
 * The eight. Found by a search (annealing on the smallest distance between any two of the curves)
 * under these limits: every radius between 1.27 and 1.60 globe radii (above the living surface at
 * its loudest, inside what a square window shows, as the moons are), inclinations in eight bands
 * from 4 to 62 degrees with alternating sign so they read as a gyroscope, eccentricity 0.05 to 0.11
 * so periapsis and apoapsis are real. The curves stay at least 0.07 apart (tested at 0.25 degrees).
 */
export const OUTSIDE_ORBITS: readonly KeplerOrbit[] = [
  kepler(1.496, 0.069, 0.067, 0.866, 4.971, 0.4, 1),
  kepler(1.429, 0.058, -0.324, 1.731, 2.642, 2.9, 1),
  kepler(1.43, 0.11, 0.664, 1.916, 3.356, 5.1, 1),
  kepler(1.414, 0.057, -0.85, 2.962, 0.198, 1.3, -1),
  kepler(1.337, 0.05, 1.089, 4.013, 1.726, 3.7, 1),
  kepler(1.507, 0.061, -0.298, 3.892, 0.491, 0.0, 1),
  kepler(1.427, 0.11, 0.441, 5.576, 5.354, 4.4, -1),
  kepler(1.468, 0.082, -0.786, 5.782, 4.8, 2.1, 1)
];
/** No two of the curves above come nearer than this, globe radii. */
export const OUTSIDE_CLEARANCE = 0.07;

// Per orbit: cos and sin of incl, node, peri, and the semi-minor axis. Built once.
const KEP = new Float64Array(ORBIT_COUNT * 7);
OUTSIDE_ORBITS.forEach((o, i) => {
  KEP.set([Math.cos(o.incl), Math.sin(o.incl), Math.cos(o.node), Math.sin(o.node), Math.cos(o.peri), Math.sin(o.peri), o.a * Math.sqrt(1 - o.e * o.e)], i * 7);
});

/** Kepler's equation, E - e sin E = M, not wrapped: E grows with M for ever, so a lap never jumps. */
export function keplerE(M: number, e: number): number {
  let E = M + e * Math.sin(M);
  for (let k = 0; k < 5; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return E;
}

/** Slot `slot`'s eccentric anomaly at simulation time `t` ms. */
export function outsideE(slot: number, t: number): number {
  const o = OUTSIDE_ORBITS[slot]!;
  return keplerE(o.m0 + o.n * t, o.e);
}

/**
 * REGISTERS. The orbit layer asks for about a thousand points of these orbits every frame, and each
 * goes through four functions. In optimised code a fraction handed to a function that was not
 * inlined, or returned from one, is put in a box on the heap (sixteen bytes), and in the window's
 * frame loop these are not inlined: that was 70 KB of garbage a frame (measured 2026-11-30,
 * tools/workbench-probe.mjs combined --heap-profile). So the `...R` functions below take their
 * fractions from this array and leave their answers in it, and take only whole numbers and objects
 * as arguments. The functions with ordinary signatures are the same arithmetic through them.
 */
const R = new Float64Array(6);
/** In: the lap (or the eccentric anomaly). Out: the ellipse's angle. In: the lag behind the satellite. */
const R_LAP = 0, R_ANGLE = 1, R_LAG = 2;

/** A point of slot `slot`'s orbit at eccentric anomaly `E`, in the globe's own frame, into `out`. */
export function outsidePoint(slot: number, E: number, out: Float64Array, o = 0): void {
  R[R_LAP] = E;
  outsidePointR(slot, out, o);
}

/** `outsidePoint`, the eccentric anomaly in the register. */
function outsidePointR(slot: number, out: Float64Array, o: number): void {
  const E = R[R_LAP]!;
  const k = OUTSIDE_ORBITS[slot]!;
  const j = slot * 7;
  const px = k.a * (Math.cos(E) - k.e);
  const pz = KEP[j + 6]! * Math.sin(E);
  const cp = KEP[j + 4]!, sp = KEP[j + 5]!;
  const lx = px * cp - pz * sp;
  const lz = px * sp + pz * cp;
  // The plane, as globe.ts builds a moon's: rotationY(node) * rotationX(incl), the orbit in local xz.
  const y1 = -KEP[j + 1]! * lz;
  const z1 = KEP[j]! * lz;
  const cn = KEP[j + 2]!, sn = KEP[j + 3]!;
  out[o] = cn * lx + sn * z1;
  out[o + 1] = y1;
  out[o + 2] = -sn * lx + cn * z1;
}

/* ────────────────────────── inside: the carousel round the line of sight ────────────────────────── */

export interface CarouselOrbit {
  /** Semi-axes, as fractions of the room the display leaves a card (`InsideFrame.fitU`, `fitV`), where there is room for two lanes. */
  ax: number;
  by: number;
  /** The ellipse turned in the plane of the view, radians. */
  roll: number;
  /** How far to the wall it floats (0 the eye, 1 the wall), and how much that swings round the lap. */
  depth: number;
  tilt: number;
  /** Where on the lap it is deepest. */
  tiltAt: number;
  /** Where on the lap it starts, radians of lap. */
  phase: number;
}

/** One lap, for every one of them, so none ever overtakes. Clockwise as he sees it. */
export const INSIDE_PERIOD_MS = 96_000;
export const INSIDE_RATE = -TAU / INSIDE_PERIOD_MS;

/**
 * Even slots in the outer lane, odd in the inner, an eighth of a lap apart. The inner lane is wide
 * and low, so a card at its top sits a whole card under the outer lane's.
 *
 * Two lanes need room to pass: an outer card and an inner one are abreast twice a lap. A 1920 x 1080
 * display has it. A 720 x 1280 one has room for barely three cards across, so there the two lanes
 * close up into ONE ring (`InsideFrame.lanes` goes to 0) and the eight go round in single file.
 * Either way a lap is counted in distance along the ring ON THE DISPLAY, not in the ellipse's angle,
 * so the eight are spaced evenly along it wherever they are and never bunch at the tight ends.
 * Held on four display shapes by a test: no two cards ever overlap.
 */
export const INSIDE_ORBITS: readonly CarouselOrbit[] = [
  { ax: 1.0, by: 1.0, roll: 0.035, depth: 0.46, tilt: 0.06, tiltAt: 0.4, phase: 0 },
  { ax: 0.78, by: 0.52, roll: -0.05, depth: 0.62, tilt: 0.05, tiltAt: 2.2, phase: TAU / 8 },
  { ax: 0.97, by: 0.98, roll: -0.03, depth: 0.48, tilt: 0.07, tiltAt: 1.9, phase: (2 * TAU) / 8 },
  { ax: 0.76, by: 0.5, roll: 0.04, depth: 0.64, tilt: 0.04, tiltAt: 3.7, phase: (3 * TAU) / 8 },
  { ax: 0.99, by: 0.96, roll: 0.05, depth: 0.44, tilt: 0.05, tiltAt: 3.3, phase: (4 * TAU) / 8 },
  { ax: 0.8, by: 0.54, roll: 0.06, depth: 0.6, tilt: 0.06, tiltAt: 5.1, phase: (5 * TAU) / 8 },
  { ax: 0.96, by: 1.0, roll: -0.05, depth: 0.47, tilt: 0.06, tiltAt: 4.9, phase: (6 * TAU) / 8 },
  { ax: 0.77, by: 0.51, roll: -0.04, depth: 0.63, tilt: 0.05, tiltAt: 0.9, phase: (7 * TAU) / 8 }
];
/** No satellite's place is ever nearer the middle of the view than this, as a fraction of the room a card has. */
export const INSIDE_FACE_CLEAR = 0.48;
/** Two lanes open out once the room across is this many cards wide to the middle, and are fully apart at `LANES_FULL`. */
export const LANES_FROM = 2.3;
export const LANES_FULL = 2.9;

/** Samples of an ellipse the distance along it is measured between. */
const ARC_N = 128;

/** The view the carousel is laid out in: the camera at rest inside, and the room the display leaves a card. */
export interface InsideFrame {
  /** tan of the half field of view, across and up: a point at frame (u, v) is on the ray (u tanH, v tanV, -1). */
  tanH: number;
  tanV: number;
  eyeZ: number;
  /** The sphere's radius. */
  radius: number;
  /** The half-extent, in the frame's -1..1, a satellite's place may reach: across, and up and down about `midV`. */
  fitU: number;
  fitV: number;
  midV: number;
  /** 0 one ring, single file .. 1 two lanes. */
  lanes: number;
  /** Per slot, the share of its lap covered at each of `ARC_N + 1` angles of its ellipse, by distance on the display. */
  arc: Float32Array;
  /** What `arc` was built for: the ring's half-size in pixels, and the lanes. */
  arcA: number;
  arcB: number;
  arcLanes: number;
}

export function createInsideFrame(): InsideFrame {
  const frame: InsideFrame = {
    tanH: 1, tanV: 1, eyeZ: WB_CAMERA.insideEyeZ, radius: 1, fitU: 1, fitV: 1, midV: 0, lanes: 0,
    arc: new Float32Array(ORBIT_COUNT * (ARC_N + 1)), arcA: -1, arcB: -1, arcLanes: -1
  };
  return insideFrame(1, 1, 1, 1, 0, 0, 0, 1, frame);
}

/** Slot `slot`'s ellipse in this frame: its semi-axes (fractions of the room), closed up toward the one ring as the lanes close. */
function laneAx(slot: number, frame: InsideFrame): number { return 1 + (INSIDE_ORBITS[slot]!.ax - 1) * frame.lanes; }
function laneBy(slot: number, frame: InsideFrame): number { return 1 + (INSIDE_ORBITS[slot]!.by - 1) * frame.lanes; }

/**
 * The frame for a display of `aspect` (w / h) round a sphere of `radius`, `halfW` x `halfH` pixels to
 * its middle, where a card `cardW` pixels wide needs `marginX` pixels clear of the left and right
 * edges, `marginTop` of the top (it stands above its place) and `marginBottom` of the bottom.
 */
export function insideFrame(aspect: number, radius: number, halfW: number, halfH: number, marginX: number, marginTop: number, marginBottom: number, cardW: number, out: InsideFrame): InsideFrame {
  const a = aspect > 1e-6 ? aspect : 1;
  // workbench-camera.ts `cameraPose` at enter 1: fy = cot(half fov) * min(1, aspect), fx = fy / aspect.
  out.tanV = Math.tan(WB_CAMERA.insideHalfFovDeg * DEG) / Math.min(1, a);
  out.tanH = out.tanV * a;
  out.eyeZ = WB_CAMERA.insideEyeZ;
  out.radius = Math.max(WB_CAMERA.radiusMin, radius);
  const top = 1 - marginTop / Math.max(1, halfH);
  const bottom = 1 - marginBottom / Math.max(1, halfH);
  out.fitU = Math.max(0.2, 1 - marginX / Math.max(1, halfW));
  out.fitV = Math.max(0.2, (top + bottom) / 2);
  out.midV = (top - bottom) / 2;
  // The ring's half-size on the display, pixels; two lanes only where there is the room across for them.
  const A = out.fitU * halfW, B = out.fitV * halfH;
  out.lanes = clamp01((A / Math.max(1, cardW) - LANES_FROM) / (LANES_FULL - LANES_FROM));
  if (A !== out.arcA || B !== out.arcB || out.lanes !== out.arcLanes) {
    out.arcA = A; out.arcB = B; out.arcLanes = out.lanes;
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const pa = laneAx(i, out) * A, pb = laneBy(i, out) * B;
      const base = i * (ARC_N + 1);
      let sum = 0, lx = pa, ly = 0;
      out.arc[base] = 0;
      for (let k = 1; k <= ARC_N; k++) {
        const th = (k / ARC_N) * TAU;
        const x = pa * Math.cos(th), y = pb * Math.sin(th);
        sum += Math.sqrt((x - lx) * (x - lx) + (y - ly) * (y - ly));
        out.arc[base + k] = sum;
        lx = x; ly = y;
      }
      for (let k = 1; k <= ARC_N; k++) out.arc[base + k] = out.arc[base + k]! / sum;
    }
  }
  return out;
}

/** Slot `slot`'s place on its lap at simulation time `t` ms, radians of lap: even in time and in distance along the ring. */
export function insideTheta(slot: number, t: number): number {
  return INSIDE_ORBITS[slot]!.phase + INSIDE_RATE * t;
}

/** The angle of slot `slot`'s ellipse that is `lap` radians of lap round it, by distance on the display. */
export function insideAngle(slot: number, lap: number, frame: InsideFrame): number {
  R[R_LAP] = lap;
  insideAngleR(slot, frame);
  return R[R_ANGLE]!;
}

/** `insideAngle`: the lap in the register, the angle left in the register. */
function insideAngleR(slot: number, frame: InsideFrame): void {
  const turns = R[R_LAP]! / TAU;
  const whole = Math.floor(turns);
  const s = turns - whole;
  const base = slot * (ARC_N + 1);
  const arc = frame.arc;
  let lo = 0, hi = ARC_N;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arc[base + mid]! <= s) lo = mid; else hi = mid; }
  const a0 = arc[base + lo]!, a1 = arc[base + hi]!;
  R[R_ANGLE] = (whole + (lo + (a1 > a0 ? (s - a0) / (a1 - a0) : 0)) / ARC_N) * TAU;
}

/** Where on the display (the frame's -1..1, v up) slot `slot` is `lap` radians round its lap: `out` = (u, v). */
export function insideUV(slot: number, lap: number, frame: InsideFrame, out: Float64Array, o = 0): void {
  R[R_LAP] = lap;
  insideUVR(slot, frame, out, o);
}

/** `insideUV`, the lap in the register (left as it was). */
function insideUVR(slot: number, frame: InsideFrame, out: Float64Array, o: number): void {
  const k = INSIDE_ORBITS[slot]!;
  insideAngleR(slot, frame);
  const theta = R[R_ANGLE]!;
  const x = laneAx(slot, frame) * Math.cos(theta);
  const y = laneBy(slot, frame) * Math.sin(theta);
  const roll = k.roll * frame.lanes;
  const c = Math.cos(roll), s = Math.sin(roll);
  out[o] = (x * c - y * s) * frame.fitU;
  out[o + 1] = frame.midV + (x * s + y * c) * frame.fitV;
}

const uv = new Float64Array(2);

/** The same place in the world: along that line of sight, `depth` of the way to the wall. */
export function insidePoint(slot: number, theta: number, frame: InsideFrame, out: Float64Array, o = 0): void {
  R[R_LAP] = theta;
  insidePointR(slot, frame, out, o);
}

/** `insidePoint`, the lap in the register. */
function insidePointR(slot: number, frame: InsideFrame, out: Float64Array, o: number): void {
  const k = INSIDE_ORBITS[slot]!;
  const theta = R[R_LAP]!;
  insideUVR(slot, frame, uv, 0);
  const dx = uv[0]! * frame.tanH;
  const dy = uv[1]! * frame.tanV;
  const l = Math.sqrt(dx * dx + dy * dy + 1);
  // The eye is inside the sphere: the ray leaves it once, ahead.
  const b = -frame.eyeZ / l;
  const wall = -b + Math.sqrt(Math.max(0, b * b - (frame.eyeZ * frame.eyeZ - frame.radius * frame.radius)));
  const f = (k.depth + k.tilt * Math.sin(theta - k.tiltAt)) * wall / l;
  out[o] = dx * f;
  out[o + 1] = dy * f;
  out[o + 2] = frame.eyeZ - f;
}

/** The fraction of the way to the wall slot `slot` floats at, at angle `theta`. */
export function insideDepth(slot: number, theta: number): number {
  const k = INSIDE_ORBITS[slot]!;
  return k.depth + k.tilt * Math.sin(theta - k.tiltAt);
}

/* ────────────────────────── the staging: outside, inside, and between ────────────────────────── */

/** 0 while the camera is outside, 1 once it is in: where the satellites are staged. */
export function stageOf(enter: number): number {
  return smoothstep(0.3, 0.92, enter);
}

/** One frame's view of the orbits. Made once (`createOrbitView`), refilled by `prepareView`. */
export interface OrbitView {
  /** Simulation time, ms. */
  t: number;
  /** 0 outside .. 1 inside. */
  stage: number;
  /** The globe's orientation, body to world: a column-major 3 x 3 (gl.ts `Mat3`). */
  rot: ArrayLike<number>;
  frame: InsideFrame;
  /** Each slot's place on its outside orbit (eccentric anomaly) and on its inside one (angle), now. */
  e: Float64Array;
  theta: Float64Array;
}

const IDENTITY3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

export function createOrbitView(): OrbitView {
  return { t: 0, stage: 0, rot: IDENTITY3, frame: createInsideFrame(), e: new Float64Array(ORBIT_COUNT), theta: new Float64Array(ORBIT_COUNT) };
}

export function prepareView(view: OrbitView, t: number, stage: number, rot: ArrayLike<number>): OrbitView {
  view.t = t;
  view.stage = clamp01(stage);
  view.rot = rot;
  for (let i = 0; i < ORBIT_COUNT; i++) {
    view.e[i] = outsideE(i, t);
    view.theta[i] = insideTheta(i, t);
  }
  return view;
}

const body = new Float64Array(3);
const inner = new Float64Array(3);

/**
 * A point of slot `slot`'s orbit, world space, `lag` radians of its lap BEHIND the satellite (0 is
 * the satellite itself; negative is ahead of it). Outside the lap is counted in eccentric anomaly,
 * inside in the ellipse's angle; between, the two points are blended as the satellite's own is.
 */
export function orbitPoint(view: OrbitView, slot: number, lag: number, out: Float64Array, o = 0): void {
  R[R_LAG] = lag;
  orbitPointR(view, slot, out, o);
}

/**
 * The registers the frame loop's own calls use: `ORBIT_REG[ORBIT_LAG]` is the lag `orbitPointR` reads,
 * `ORBIT_REG[ORBIT_Z]` the depth `depthGainR` reads, and `ORBIT_REG[ORBIT_GAIN]` where it leaves its answer.
 */
export const ORBIT_REG = R;
export const ORBIT_LAG = R_LAG;
export const ORBIT_Z = 3;
export const ORBIT_GAIN = 4;

/** `orbitPoint`, the lag in `ORBIT_REG[ORBIT_LAG]`: what the frame loop calls, a thousand times a frame. */
export function orbitPointR(view: OrbitView, slot: number, out: Float64Array, o: number): void {
  const s = view.stage;
  const lag = R[R_LAG]!;
  if (s < 1) {
    R[R_LAP] = view.e[slot]! - Math.sign(OUTSIDE_ORBITS[slot]!.n) * lag;
    outsidePointR(slot, body, 0);
    const m = view.rot;
    const x = m[0]! * body[0]! + m[3]! * body[1]! + m[6]! * body[2]!;
    const y = m[1]! * body[0]! + m[4]! * body[1]! + m[7]! * body[2]!;
    const z = m[2]! * body[0]! + m[5]! * body[1]! + m[8]! * body[2]!;
    if (s <= 0) { out[o] = x; out[o + 1] = y; out[o + 2] = z; return; }
    R[R_LAP] = view.theta[slot]! - Math.sign(INSIDE_RATE) * lag;
    insidePointR(slot, view.frame, inner, 0);
    out[o] = x + (inner[0]! - x) * s;
    out[o + 1] = y + (inner[1]! - y) * s;
    out[o + 2] = z + (inner[2]! - z) * s;
    return;
  }
  R[R_LAP] = view.theta[slot]! - Math.sign(INSIDE_RATE) * lag;
  insidePointR(slot, view.frame, out, o);
}

/** How fast slot `slot` is going round its lap now, radians per ms (never negative). */
export function orbitRate(view: OrbitView, slot: number): number {
  const k = OUTSIDE_ORBITS[slot]!;
  const out = Math.abs(k.n) / (1 - k.e * Math.cos(view.e[slot]!));
  return out + (Math.abs(INSIDE_RATE) - out) * view.stage;
}

/**
 * The lap as the dashes count it: the angle of whichever staging the satellite is mostly in, and
 * which way it grows. Dashes sit at fixed multiples of a step of this angle, so they belong to the
 * orbit, not to the satellite.
 */
export function lapAngle(view: OrbitView, slot: number): number {
  return view.stage < 0.5 ? view.e[slot]! : view.theta[slot]!;
}
export function lapDir(view: OrbitView, slot: number): 1 | -1 {
  return (view.stage < 0.5 ? OUTSIDE_ORBITS[slot]!.n : INSIDE_RATE) < 0 ? -1 : 1;
}

/**
 * How far behind the satellite (radians of lap, 0..2pi) the nearest apsis of kind `which` is:
 * 0 periapsis (outside: nearest the globe; inside: an end of the short axis, nearest the middle of
 * the view), 1 apoapsis. Inside there are two of each; `second` picks the other.
 */
export function apsisLag(view: OrbitView, slot: number, which: 0 | 1, second = false): number {
  const outside = view.stage < 0.5;
  const at = outside ? (which === 0 ? 0 : Math.PI) : (which === 0 ? Math.PI / 2 : 0) + (second ? Math.PI : 0);
  const d = (lapAngle(view, slot) - at) * lapDir(view, slot);
  return ((d % TAU) + TAU) % TAU;
}

/**
 * A dimmer far side, a brighter near one: the dither does the rest. 0.42..1 outside, where the far
 * side is the far side of a globe; 0.8..1 inside, where every card is at reading distance and the
 * deeper lane is only a little the dimmer.
 */
export function depthGain(view: OrbitView, slot: number, z: number): number {
  R[ORBIT_Z] = z;
  depthGainR(view, slot);
  return R[ORBIT_GAIN]!;
}

/** `depthGain`: z in `ORBIT_REG[ORBIT_Z]`, the gain left in `ORBIT_REG[ORBIT_GAIN]`. */
export function depthGainR(view: OrbitView, slot: number): void {
  const z = R[ORBIT_Z]!;
  const zn = (z / 1.6) * 0.5 + 0.5;
  const out = 0.42 + 0.58 * (zn < 0 ? 0 : zn > 1 ? 1 : zn);
  if (view.stage <= 0) { R[ORBIT_GAIN] = out; return; }
  const k = INSIDE_ORBITS[slot]!;
  const f = k.depth + k.tilt * Math.sin(view.theta[slot]! - k.tiltAt);
  const fn = (0.7 - f) / 0.3;
  const inn = 0.8 + 0.2 * (fn < 0 ? 0 : fn > 1 ? 1 : fn);
  R[ORBIT_GAIN] = out + (inn - out) * view.stage;
}

/* ────────────────────────── the sight line ────────────────────────── */

/** How much of something the sphere hides still shows through the glass (globe.ts `BEHIND_GHOST`). */
export const GHOST = 0.14;

/**
 * 1 when the straight line from the eye, at (0, 0, eyeZ), to the point is clear of the sphere of
 * radius `R` about the origin; `GHOST` when it crosses the surface on the way. From outside that is
 * a point behind the globe, or within it; from inside, a point beyond the wall. The card and line
 * shaders run the same test per pixel.
 *
 * `clear` (0..1, the camera's `insideMix`) is how far the glass has cleared as the eye comes up to
 * it: a point WITHIN the globe, seen from outside, shows by that much more, so the satellites that
 * have gone in ahead of the camera come up out of the glass instead of appearing all at once when
 * the eye crosses the surface. What is behind the globe is hidden whatever `clear` is.
 */
export function sightGain(eyeZ: number, x: number, y: number, z: number, R: number, clear = 0): number {
  const dz = z - eyeZ;
  const a = x * x + y * y + dz * dz;
  if (a < 1e-12) return 1;
  const b = eyeZ * dz;
  const c = eyeZ * eyeZ - R * R;
  const disc = b * b - a * c;
  if (disc <= 0) return 1;
  const root = Math.sqrt(disc);
  const far = (-b + root) / a;
  // Inside the sphere the line leaves it once, at the farther root: beyond that is behind the wall.
  if (c <= 0) return far < 1 ? GHOST : 1;
  if (far > 0 && far < 1) return GHOST;
  const near = (-b - root) / a;
  return near > 0 && near < 1 ? GHOST + (1 - GHOST) * clamp01(clear) : 1;
}

/* ────────────────────────── the spine a file travels ────────────────────────── */

export const SPINE_SEGMENTS = 36;
export const SPINE_FLOATS = (SPINE_SEGMENTS + 1) * 3;

/**
 * The spine between a file's place on a sphere (`root`, on the sphere about `centre`) and a point
 * off it (`tip`): `SPINE_SEGMENTS + 1` points into `out`. It is globe.ts's `tendrilSpine`, the same
 * arithmetic (held equal by a test) without its allocations, and with one more number: `lift`, 1
 * for the swing round the outside of a globe that the tendril has always had, 0 or less inside,
 * where the way from the wall to the viewer is through open space and a swing would leave the room.
 */
export function spineInto(
  rx: number, ry: number, rz: number, tx: number, ty: number, tz: number, cx: number, cy: number, cz: number,
  t: number, seed: number, wobble: number, lift: number, out: Float32Array
): Float32Array {
  const g = SPINE_IN;
  g[0] = rx; g[1] = ry; g[2] = rz; g[3] = tx; g[4] = ty; g[5] = tz; g[6] = cx; g[7] = cy; g[8] = cz;
  g[9] = t; g[10] = seed; g[11] = wobble; g[12] = lift;
  return spineIntoR(out);
}

/**
 * The registers `spineIntoR` reads, in the order of `spineInto`'s arguments: the root (0..2), the tip
 * (3..5), the centre (6..8), the time, the seed, the wobble, the lift. The frame loop fills them and
 * calls it with the array alone (a fraction handed to a call that is not inlined is boxed).
 */
export const SPINE_IN = new Float64Array(13);

/** `spineInto`, its thirteen numbers in `SPINE_IN`. */
export function spineIntoR(out: Float32Array): Float32Array {
  const g = SPINE_IN;
  const rx = g[0]!, ry = g[1]!, rz = g[2]!, tx = g[3]!, ty = g[4]!, tz = g[5]!, cx = g[6]!, cy = g[7]!, cz = g[8]!;
  const t = g[9]!, seed = g[10]!, wobble = g[11]!, lift = g[12]!;
  let ax = rx - cx, ay = ry - cy, az = rz - cz;
  let bx = tx - cx, by = ty - cy, bz = tz - cz;
  const r0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const r1 = Math.sqrt(bx * bx + by * by + bz * bz);
  if (r0 > 1e-12) { ax /= r0; ay /= r0; az /= r0; } else { ax = 0; ay = 0; az = 1; }
  if (r1 > 1e-6) { bx /= r1; by /= r1; bz /= r1; } else { bx = ax; by = ay; bz = az; }
  const angle = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz)));
  let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  if (Math.sqrt(nx * nx + ny * ny + nz * nz) < 1e-5) {
    // Parallel: any axis across `a`.
    if (Math.abs(ax) < 0.9) { nx = 0; ny = az; nz = -ay; } else { nx = -az; ny = 0; nz = ax; }
  }
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  const rise = r0 * 0.32 * Math.min(1, angle / 1.2) * lift;
  const span = Math.max(0.08, Math.sqrt((tx - rx) * (tx - rx) + (ty - ry) * (ty - ry) + (tz - rz) * (tz - rz)));
  const amp = wobble * Math.min(0.06, span * 0.08);
  // `a` turned about the axis: a cos + (axis x a) sin.
  const px = ny * az - nz * ay, py = nz * ax - nx * az, pz = nx * ay - ny * ax;
  for (let s = 0; s <= SPINE_SEGMENTS; s++) {
    const u = s / SPINE_SEGMENTS;
    // The angle lags the radius at first, so it rises off the surface before it bends.
    const turn = angle * Math.pow(u, 1.6);
    const c = Math.cos(turn), sn = Math.sin(turn);
    const dx = ax * c + px * sn, dy = ay * c + py * sn, dz = az * c + pz * sn;
    const rad = r0 + (r1 - r0) * u + rise * Math.sin(Math.PI * u);
    let x = cx + dx * rad, y = cy + dy * rad, z = cz + dz * rad;
    if (amp > 0) {
      const env = Math.sin(Math.PI * u);
      const w1 = Math.sin(u * 7.3 + t * 0.0041 + seed) * amp * env;
      const w2 = Math.sin(u * 11.1 - t * 0.0057 + seed * 1.7) * amp * 0.6 * env;
      // dir x axis
      const qx = dy * nz - dz * ny, qy = dz * nx - dx * nz, qz = dx * ny - dy * nx;
      x += nx * w1 + qx * w2;
      y += ny * w1 + qy * w2;
      z += nz * w1 + qz * w2;
    }
    out[s * 3] = x; out[s * 3 + 1] = y; out[s * 3 + 2] = z;
  }
  return out;
}

/** The point `u` (0 the root .. 1 the tip) of the way along a spine. */
export function spinePoint(spine: Float32Array, u: number, out: Float64Array, o = 0): void {
  const f = clamp01(u) * SPINE_SEGMENTS;
  const i = Math.min(SPINE_SEGMENTS - 1, Math.floor(f));
  const k = f - i;
  const a = i * 3, b = a + 3;
  out[o] = spine[a]! + (spine[b]! - spine[a]!) * k;
  out[o + 1] = spine[a + 1]! + (spine[b + 1]! - spine[a + 1]!) * k;
  out[o + 2] = spine[a + 2]! + (spine[b + 2]! - spine[a + 2]!) * k;
}

/** The same spine the other way round (tip first), for a ribbon that grows from the tip. */
export function reverseSpine(spine: Float32Array, out: Float32Array): Float32Array {
  for (let s = 0; s <= SPINE_SEGMENTS; s++) {
    const a = s * 3, b = (SPINE_SEGMENTS - s) * 3;
    out[a] = spine[b]!; out[a + 1] = spine[b + 1]!; out[a + 2] = spine[b + 2]!;
  }
  return out;
}

/* ────────────────────────── the ring: eight files, and the lives they lead ────────────────────────── */

/** How long each part of a file's life takes, ms. */
export const ORBIT_MS = Object.freeze({
  /** The spine reaching from the orbit to the file's place. */
  reach: 320,
  /** Its head closing on the file. */
  latch: 200,
  /** The file pulled along the spine into orbit. */
  lift: 1150,
  /** The spine letting go, from the far end. */
  release: 360,
  /** The ninth arrives: the oldest eases back to its place. */
  back: 950,
  /** A file that is simply there (the window opened on it, a filter changed): it resolves in place. */
  seed: 420,
  /** One that is simply gone: it dissolves in place. */
  dismiss: 320,
  /** A touch the feed has not finished holds the latch no longer than this. */
  holdMax: 6000
});

/** Where a slot's resident is in its life. */
export const SAT = Object.freeze({ empty: 0, seed: 1, reach: 2, latch: 3, lift: 4, orbit: 5 });
/** How the file that left a slot is going. */
export const GONE = Object.freeze({ none: 0, back: 1, dismiss: 2 });

export const ORBIT_VERBS: readonly HoloAction[] = ['read', 'edit', 'write', 'run', 'open', 'browse', 'search'];

/** New files take the free slots in this order, so two, four and six of them are spread round the lap. */
export const SLOT_ORDER: readonly number[] = [0, 4, 2, 6, 1, 5, 3, 7];

const easeInOut = (x: number): number => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const easeOut = (x: number): number => 1 - Math.pow(1 - clamp01(x), 3);

export interface AdmitOptions {
  /** With a flight (reach, latch, pull), or simply there. */
  flight: boolean;
  verb: HoloAction;
  /** The file was created just now. */
  fresh?: boolean;
  /** The feed has not said the touch is finished: the latch holds until `complete`. */
  open?: boolean;
  /** It is what the feed is on now. */
  active?: boolean;
}

export interface RingSnapshot { time: number; seq: number; numbers: Float64Array; flags: Uint8Array; files: (OrbitFile | null)[]; leavers: (OrbitFile | null)[] }

// Per slot, in `num`: the resident's times, then the leaver's.
const T0 = 0, JOINED = 1, TOUCHED = 2, ORDER = 3, ACTIVE_AT = 4, SETTLED = 5, LINK = 6, LINK_END = 7, L_T0 = 8, L_JOINED = 9, L_FROM = 10, NUM = 11;
// Per slot, in `flag`.
const PHASE = 0, ACTIVE = 1, VERB = 2, FRESH = 3, OPEN = 4, FLOWN = 5, L_KIND = 6, BURST = 7, FLAGS = 8;

/**
 * The ring buffer: eight slots, each with at most one resident and, for a while after it is
 * replaced, the file that left. Every time in it is simulation time. `advanceTo(t)` moves each life
 * on; because each phase starts exactly when the last one ended, not when a step noticed, the state
 * at `t` is the same however the time in between was cut up.
 */
export class OrbitRing {
  readonly files: (OrbitFile | null)[] = new Array<OrbitFile | null>(ORBIT_COUNT).fill(null);
  readonly leavers: (OrbitFile | null)[] = new Array<OrbitFile | null>(ORBIT_COUNT).fill(null);
  private readonly num = new Float64Array(ORBIT_COUNT * NUM);
  private readonly flag = new Uint8Array(ORBIT_COUNT * FLAGS);
  private seq = 0;
  /** The last time `advanceTo` was given. */
  time = 0;
  /** prefers-reduced-motion: nothing flies; a file is in orbit, or it is not. */
  reduced = false;

  constructor() { this.clear(); }

  clear(): void {
    this.files.fill(null);
    this.leavers.fill(null);
    this.num.fill(0);
    this.flag.fill(0);
    for (let i = 0; i < ORBIT_COUNT; i++) { this.num[i * NUM + LINK] = -1; this.num[i * NUM + LINK_END] = Infinity; }
    this.seq = 0;
  }

  /* ── reading ── */

  phase(slot: number): number { return this.flag[slot * FLAGS + PHASE]!; }
  /** When the phase it is in began. */
  since(slot: number): number { return this.num[slot * NUM + T0]!; }
  /** When it joined its orbit: where its trail begins. */
  joined(slot: number): number { return this.num[slot * NUM + JOINED]!; }
  touched(slot: number): number { return this.num[slot * NUM + TOUCHED]!; }
  active(slot: number): boolean { return this.flag[slot * FLAGS + ACTIVE] === 1; }
  activeSince(slot: number): number { return this.num[slot * NUM + ACTIVE_AT]!; }
  settledAt(slot: number): number { return this.num[slot * NUM + SETTLED]!; }
  verb(slot: number): HoloAction { return ORBIT_VERBS[this.flag[slot * FLAGS + VERB]!] ?? 'read'; }
  fresh(slot: number): boolean { return this.flag[slot * FLAGS + FRESH] === 1; }
  /** It came up a spine (and the spine is letting go), rather than resolving in place. */
  flown(slot: number): boolean { return this.flag[slot * FLAGS + FLOWN] === 1; }
  /** Touches the director folded into this one (workbench-director.ts). */
  burst(slot: number): number { return this.flag[slot * FLAGS + BURST]!; }
  leaving(slot: number): number { return this.flag[slot * FLAGS + L_KIND]!; }
  leftAt(slot: number): number { return this.num[slot * NUM + L_T0]!; }
  leaverJoined(slot: number): number { return this.num[slot * NUM + L_JOINED]!; }
  /** When the tendril to an orbiting file began to reach, or -1; and when it was let go. */
  linkAt(slot: number): number { return this.num[slot * NUM + LINK]!; }
  linkEnd(slot: number): number { return this.num[slot * NUM + LINK_END]!; }

  slotOf(id: string): number {
    for (let i = 0; i < ORBIT_COUNT; i++) if (this.files[i]?.id === id) return i;
    return -1;
  }

  /** How many files the ring holds. */
  get count(): number {
    let n = 0;
    for (let i = 0; i < ORBIT_COUNT; i++) if (this.flag[i * FLAGS + PHASE] !== SAT.empty) n++;
    return n;
  }

  /** How many are on their way up a spine: what the director caps. */
  get flights(): number {
    let n = 0;
    for (let i = 0; i < ORBIT_COUNT; i++) { const p = this.flag[i * FLAGS + PHASE]!; if (p === SAT.reach || p === SAT.latch || p === SAT.lift) n++; }
    return n;
  }

  /** How many tendrils reach to files already in orbit. */
  links(t: number): number {
    let n = 0;
    for (let i = 0; i < ORBIT_COUNT; i++) if (this.linkGrow(i, t) > 0) n++;
    return n;
  }

  /* ── what happens to it ── */

  /**
   * A file joins the ring at `t`: into a free slot, or, when all eight are taken, into the slot of
   * the one touched longest ago, which starts back to its place. Returns the slot.
   */
  admit(file: OrbitFile, t: number, opts: AdmitOptions): number {
    const have = this.slotOf(file.id);
    if (have >= 0) { this.touch(have, t, opts.verb, opts.fresh === true, false, opts.active !== false); return have; }
    let slot = -1;
    for (const s of SLOT_ORDER) if (this.flag[s * FLAGS + PHASE] === SAT.empty) { slot = s; break; }
    if (slot < 0) {
      slot = this.oldest();
      this.leave(slot, t, opts.flight ? GONE.back : GONE.dismiss);
    }
    const n = slot * NUM, f = slot * FLAGS;
    const flight = opts.flight && !this.reduced;
    this.files[slot] = file;
    this.flag[f + PHASE] = flight ? SAT.reach : this.reduced ? SAT.orbit : SAT.seed;
    this.flag[f + FLOWN] = flight ? 1 : 0;
    this.flag[f + OPEN] = flight && opts.open ? 1 : 0;
    this.flag[f + VERB] = Math.max(0, ORBIT_VERBS.indexOf(opts.verb));
    this.flag[f + FRESH] = opts.fresh ? 1 : 0;
    this.flag[f + ACTIVE] = opts.active === false ? 0 : 1;
    this.flag[f + BURST] = 0;
    this.num[n + T0] = t;
    this.num[n + JOINED] = t;
    this.num[n + TOUCHED] = t;
    this.num[n + ORDER] = ++this.seq;
    this.num[n + ACTIVE_AT] = t;
    this.num[n + SETTLED] = opts.active === false ? t : Infinity;
    this.num[n + LINK] = -1;
    this.num[n + LINK_END] = Infinity;
    return slot;
  }

  /** The feed touched a file that is already in the ring. `link`: a tendril reaches to it where it is. */
  touch(slot: number, t: number, verb: HoloAction, fresh: boolean, link: boolean, active = true): void {
    const n = slot * NUM, f = slot * FLAGS;
    if (this.flag[f + PHASE] === SAT.empty) return;
    this.num[n + TOUCHED] = t;
    this.flag[f + VERB] = Math.max(0, ORBIT_VERBS.indexOf(verb));
    if (fresh) this.flag[f + FRESH] = 1;
    if (active) {
      if (this.flag[f + ACTIVE] === 0) this.num[n + ACTIVE_AT] = t;
      this.flag[f + ACTIVE] = 1;
      this.num[n + SETTLED] = Infinity;
    }
    if (link && !this.reduced && this.flag[f + PHASE] === SAT.orbit && this.linkGrow(slot, t) <= 0) {
      this.num[n + LINK] = t;
      this.num[n + LINK_END] = active ? Infinity : t + ORBIT_MS.reach + ORBIT_MS.latch;
    }
  }

  /** The feed moved on from a file: it is no longer being read or written. */
  settle(id: string, t: number): void {
    const slot = this.slotOf(id);
    if (slot < 0) return;
    const n = slot * NUM, f = slot * FLAGS;
    if (this.flag[f + ACTIVE] === 1) { this.flag[f + ACTIVE] = 0; this.num[n + SETTLED] = t; }
    if (this.num[n + LINK]! >= 0 && this.num[n + LINK_END] === Infinity) this.num[n + LINK_END] = Math.max(t, this.num[n + LINK]! + ORBIT_MS.reach + ORBIT_MS.latch);
    this.complete(id, t);
  }

  /** A touch that was open is finished: the latch lets the file be pulled up. */
  complete(id: string, t: number): void {
    const slot = this.slotOf(id);
    if (slot < 0) return;
    const n = slot * NUM, f = slot * FLAGS;
    if (this.flag[f + OPEN] === 0) return;
    this.flag[f + OPEN] = 0;
    const p = this.flag[f + PHASE]!;
    // Still reaching: the latch will take its usual time. Latched: the pull begins now, or when the latch has closed.
    if (p === SAT.latch) this.num[n + T0] = Math.max(this.num[n + T0]!, t - ORBIT_MS.latch);
  }

  /** `n` more touches were folded into this file's (a burst in its folder). */
  fold(slot: number, n: number): void {
    const f = slot * FLAGS + BURST;
    this.flag[f] = Math.min(255, this.flag[f]! + n);
  }

  /** A file leaves without a flight (the feed no longer lists it). */
  dismiss(slot: number, t: number): void {
    if (this.flag[slot * FLAGS + PHASE] === SAT.empty) return;
    this.leave(slot, t, GONE.dismiss);
    this.files[slot] = null;
    this.flag[slot * FLAGS + PHASE] = SAT.empty;
  }

  /** Keep only the files `keep` answers true for; the rest dissolve where they are. */
  retain(keep: (id: string) => boolean, t: number): void {
    for (let i = 0; i < ORBIT_COUNT; i++) { const file = this.files[i]; if (file && !keep(file.id)) this.dismiss(i, t); }
  }

  private oldest(): number {
    let best = -1;
    let bestAt = Infinity;
    // One that is in orbit and not being worked on, by when it was last touched; else simply the earliest in.
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const f = i * FLAGS;
      if (this.flag[f + PHASE] !== SAT.orbit || this.flag[f + ACTIVE] === 1) continue;
      const at = this.num[i * NUM + TOUCHED]!;
      if (at < bestAt || (at === bestAt && best >= 0 && this.num[i * NUM + ORDER]! < this.num[best * NUM + ORDER]!)) { bestAt = at; best = i; }
    }
    if (best >= 0) return best;
    let order = Infinity;
    for (let i = 0; i < ORBIT_COUNT; i++) if (this.num[i * NUM + ORDER]! < order) { order = this.num[i * NUM + ORDER]!; best = i; }
    return Math.max(0, best);
  }

  private leave(slot: number, t: number, how: number): void {
    const n = slot * NUM, f = slot * FLAGS;
    const p = this.flag[f + PHASE]!;
    if (p === SAT.empty) return;
    // One that never left its place has nothing to fly back from.
    const up = p === SAT.orbit || p === SAT.seed ? 1 : p === SAT.lift ? easeInOut((t - this.num[n + T0]!) / ORBIT_MS.lift) : 0;
    if (up <= 0 || this.reduced) { this.leavers[slot] = null; this.flag[f + L_KIND] = GONE.none; return; }
    this.leavers[slot] = this.files[slot] ?? null;
    this.flag[f + L_KIND] = how;
    this.num[n + L_T0] = t;
    this.num[n + L_JOINED] = this.num[n + JOINED]!;
    this.num[n + L_FROM] = up;
  }

  /** Move every life on to `t` (which never goes back: `restore` a snapshot for that). */
  advanceTo(t: number): void {
    this.time = t;
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const n = i * NUM, f = i * FLAGS;
      // A chain: each phase begins exactly when the one before ended.
      for (let guard = 0; guard < 6; guard++) {
        const p = this.flag[f + PHASE]!;
        const t0 = this.num[n + T0]!;
        if (p === SAT.seed && t >= t0 + ORBIT_MS.seed) { this.flag[f + PHASE] = SAT.orbit; this.num[n + T0] = t0 + ORBIT_MS.seed; }
        else if (p === SAT.reach && t >= t0 + ORBIT_MS.reach) { this.flag[f + PHASE] = SAT.latch; this.num[n + T0] = t0 + ORBIT_MS.reach; }
        else if (p === SAT.latch && t >= t0 + (this.flag[f + OPEN] === 1 ? ORBIT_MS.holdMax : ORBIT_MS.latch)) {
          this.num[n + T0] = t0 + (this.flag[f + OPEN] === 1 ? ORBIT_MS.holdMax : ORBIT_MS.latch);
          this.flag[f + PHASE] = SAT.lift;
          this.flag[f + OPEN] = 0;
        } else if (p === SAT.lift && t >= t0 + ORBIT_MS.lift) {
          this.flag[f + PHASE] = SAT.orbit;
          this.num[n + T0] = t0 + ORBIT_MS.lift;
          this.num[n + JOINED] = t0 + ORBIT_MS.lift;
        } else break;
      }
      const g = this.flag[f + L_KIND]!;
      if (g !== GONE.none && t >= this.num[n + L_T0]! + (g === GONE.back ? ORBIT_MS.back : ORBIT_MS.dismiss)) { this.flag[f + L_KIND] = GONE.none; this.leavers[i] = null; }
    }
  }

  /* ── the motion, read off the clock ── */

  /** 0..1: how much of a resident is there (it resolves in place over `ORBIT_MS.seed`). */
  presence(slot: number, t: number): number {
    const p = this.flag[slot * FLAGS + PHASE]!;
    if (p === SAT.empty) return 0;
    if (p === SAT.seed) return easeOut((t - this.num[slot * NUM + T0]!) / ORBIT_MS.seed);
    return 1;
  }

  /** 0 at its place on the sphere .. 1 on its orbit: how far up its spine a resident is, eased. */
  lifted(slot: number, t: number): number {
    const p = this.flag[slot * FLAGS + PHASE]!;
    if (p === SAT.orbit || p === SAT.seed) return 1;
    if (p === SAT.lift) return easeInOut((t - this.num[slot * NUM + T0]!) / ORBIT_MS.lift);
    return 0;
  }

  /** The spine to a rising file: how far it has reached from the orbit toward the file's place, 0..1. */
  spineGrow(slot: number, t: number): number {
    const p = this.flag[slot * FLAGS + PHASE]!;
    const dt = t - this.num[slot * NUM + T0]!;
    if (p === SAT.reach) return easeOut(dt / ORBIT_MS.reach);
    if (p === SAT.latch || p === SAT.lift) return 1;
    // In orbit, having flown: it lets go, drawing back from the file's place to the orbit.
    if (p === SAT.orbit && this.flag[slot * FLAGS + FLOWN] === 1 && dt < ORBIT_MS.release) return 1 - easeInOut(dt / ORBIT_MS.release);
    return 0;
  }

  /** The latch on a rising file: 0 open .. 1 closed on it (and held closed while the touch is open). */
  latched(slot: number, t: number): number {
    const p = this.flag[slot * FLAGS + PHASE]!;
    if (p === SAT.latch) return clamp01((t - this.num[slot * NUM + T0]!) / ORBIT_MS.latch);
    return p === SAT.lift ? 1 : 0;
  }

  /** The tendril to a file already in orbit: how far it has reached from the file's place to its card, 0..1. */
  linkGrow(slot: number, t: number): number {
    const n = slot * NUM;
    const at = this.num[n + LINK]!;
    if (at < 0 || t < at) return 0;
    const end = this.num[n + LINK_END]!;
    if (t >= end) return t >= end + ORBIT_MS.release ? 0 : 1 - easeInOut((t - end) / ORBIT_MS.release);
    return easeOut((t - at) / ORBIT_MS.reach);
  }

  /** Its latch on the card, 0..1. */
  linkLatched(slot: number, t: number): number {
    const n = slot * NUM;
    const at = this.num[n + LINK]!;
    if (at < 0 || t >= this.num[n + LINK_END]!) return 0;
    return clamp01((t - at - ORBIT_MS.reach) / ORBIT_MS.latch);
  }

  /** 1 on its orbit .. 0 back at its place: how far up its spine the file that left a slot still is. */
  leaverLifted(slot: number, t: number): number {
    const n = slot * NUM;
    if (this.flag[slot * FLAGS + L_KIND] !== GONE.back) return this.num[n + L_FROM]!;
    return this.num[n + L_FROM]! * (1 - easeInOut((t - this.num[n + L_T0]!) / ORBIT_MS.back));
  }

  /** 1..0: how much of the file that left is still there. */
  leaverPresence(slot: number, t: number): number {
    const g = this.flag[slot * FLAGS + L_KIND]!;
    if (g === GONE.none) return 0;
    const dt = t - this.num[slot * NUM + L_T0]!;
    if (g === GONE.dismiss) return 1 - easeInOut(dt / ORBIT_MS.dismiss);
    // On the way back it is whole until the last fifth, where it folds into its place.
    return 1 - smoothstep(0.8, 1, dt / ORBIT_MS.back);
  }

  /* ── going back in time (tests, a scrubbed clock) ── */

  snapshot(): RingSnapshot {
    return { time: this.time, seq: this.seq, numbers: this.num.slice(), flags: this.flag.slice(), files: [...this.files], leavers: [...this.leavers] };
  }

  restore(s: RingSnapshot): void {
    this.time = s.time;
    this.seq = s.seq;
    this.num.set(s.numbers);
    this.flag.set(s.flags);
    for (let i = 0; i < ORBIT_COUNT; i++) { this.files[i] = s.files[i] ?? null; this.leavers[i] = s.leavers[i] ?? null; }
  }
}

/* ────────────────────────── trajectories: dashes of whole pixels ────────────────────────── */

/** One step of lap between two samples of an orbit line. */
export const TRAIL_STEP = 3 * DEG;
/** A trail is whole for this much of the lap behind its satellite (270 degrees outside, as it has been; shorter inside, where eight laps share two rings), then fades over `TRAIL_FADE`. */
export const TRAIL_OUTSIDE = 270 * DEG;
export const TRAIL_INSIDE = 150 * DEG;
export const TRAIL_FADE = 50 * DEG;
/** The dots that run on ahead of a satellite, showing where it is going. */
export const TRAIL_LEAD = 24 * DEG;
/** The trail starts this far behind its satellite, clear of the base ring. */
export const TRAIL_GAP = 4 * DEG;

/**
 * A trail's whole span for `stage`, and, given, for how many satellites are in orbit: the shorter of
 * the stage's span and `satelliteTrail(count)`. Without a count, as it always was.
 */
export function trailSpan(stage: number, count?: number): number {
  const span = TRAIL_OUTSIDE + (TRAIL_INSIDE - TRAIL_OUTSIDE) * clamp01(stage);
  return count === undefined ? span : Math.min(span, satelliteTrail(count));
}

/*
 * ── Trails by how many, and in inks (2026-12-05, docs/14 § Islands and inks) ──────────────────────
 *
 * William: few satellites, long tails, up to 270 degrees; many, short ones. The lap the satellites
 * share is three full turns: each of `count` gets `TRAIL_SHARE / count`, never more than 270 degrees
 * and never less than 40. So 1 to 4 satellites: 270; 6: 180; 8: 135; 12: 90; 27 and more: 40.
 * Monotone: one more satellite never lengthens a trail. A moon is not a satellite here: it gets its
 * whole lap, a track (globe.ts `MOON_TRACK`).
 */
export const TRAIL_MOST = 270 * DEG;
export const TRAIL_LEAST = 40 * DEG;
export const TRAIL_SHARE = 1080 * DEG;

/** How much of its lap a satellite's trail is whole for, when `count` satellites are in orbit. */
export function satelliteTrail(count: number): number {
  const n = Number.isFinite(count) && count > 1 ? count : 1;
  return Math.min(TRAIL_MOST, Math.max(TRAIL_LEAST, TRAIL_SHARE / n));
}

/**
 * The trails' inks: dark purples, blues and pinks, three shades each, darkest first. post.ts draws a
 * trail's light in its ink's shades instead of the blues (only on the blue palette: a fault's ambers
 * stay as they are), so every pixel is still one of a fixed list. The order alternates the families,
 * so two inks next to each other in the list are a purple and a blue, a blue and a pink.
 */
export const TRAIL_INKS: readonly (readonly [string, string, string])[] = Object.freeze([
  Object.freeze(['#1A0B33', '#2E1260', '#4B1F96'] as const), // violet
  Object.freeze(['#0E0F4A', '#1B1E85', '#2F35C2'] as const), // ultramarine
  Object.freeze(['#33081F', '#5E1240', '#9A2068'] as const), // pink
  Object.freeze(['#2A0A2E', '#4E1457', '#7A2388'] as const), // plum
  Object.freeze(['#0B1C52', '#14307F', '#2148B0'] as const), // cobalt
  Object.freeze(['#3A0A16', '#681630', '#A8264E'] as const) // rose
]);
export const INK_COUNT = 6;
/**
 * How an ink rides the intensity pass (globe.ts LIGHT_FRAGMENT, orbit-layer.ts LINE_FRAGMENT, read
 * back in post.ts): the light stays in red, and green and blue fall short of it by i·cos and i·sin of
 * the ink's angle, `ink · INK_STEP` across a quarter turn. The shortfall's angle says which ink, its
 * size how much of the pixel's light is ink. Every other writer writes r = g = b (or less red than
 * green and blue), so nothing else reads as an ink.
 */
export const INK_STEP = Math.PI / 2 / (INK_COUNT - 1);

/** A satellite's own ink, by its id alone (FNV-1a): 0..INK_COUNT-1. No allocation. */
export function inkOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) % INK_COUNT;
}

/**
 * Every satellite's ink, into `out` (-1 for an empty place): its own (`inkOf`), unless the one before
 * it in `ids` already has it (or, for the last, the first, when they close a ring of three or more):
 * then the next ink round that neither has. Deterministic for the same list; no allocation.
 */
export function assignInks(ids: readonly (string | null | undefined)[], out: Int8Array, ring = false): void {
  let prev = -1, first = -1, firstAt = -1, lastAt = -1, count = 0;
  for (let i = 0; i < ids.length && i < out.length; i++) {
    const id = ids[i];
    if (!id) { out[i] = -1; continue; }
    let ink = inkOf(id);
    if (ink === prev) ink = (ink + 1) % INK_COUNT;
    out[i] = ink;
    prev = ink;
    if (first < 0) { first = ink; firstAt = i; }
    lastAt = i;
    count++;
  }
  for (let i = ids.length; i < out.length; i++) out[i] = -1;
  if (ring && count >= 3 && lastAt !== firstAt && out[lastAt] === first) {
    let before = -1;
    for (let i = lastAt - 1; i >= 0; i--) if (out[i]! >= 0) { before = out[i]!; break; }
    let ink = (first + 1) % INK_COUNT;
    while (ink === before || ink === first) ink = (ink + 1) % INK_COUNT;
    out[lastAt] = ink;
  }
}

/** How much of the line is left `age` radians of lap behind the satellite. */
export function trailFade(age: number, span: number, reduced: boolean): number {
  if (age < 0) return 1;
  if (age <= span) return 1;
  if (reduced) return 0;
  return Math.max(0, 1 - (age - span) / TRAIL_FADE);
}

/**
 * A dash language: a dash starts at every `every`-th sample of the lap and is `on` pixels long, or
 * `alt` pixels on alternate dashes. Lengths are in pixels of the picture, whatever the orbit's size
 * or tilt: where the lap is foreshortened the dashes close up into a line, which is how depth reads.
 */
export interface DashStyle { every: number; on: number; alt: number }

export type TrailState = 'idle' | 'active' | 'departing' | 'returning' | 'moon' | 'track';

export const DASHES: Readonly<Record<TrailState, DashStyle>> = Object.freeze({
  /** Nothing is happening to it: even dashes, a third of the way from one to the next. */
  idle: { every: 2, on: 9, alt: 9 },
  /** Being read or written: long, short, long, short. */
  active: { every: 2, on: 15, alt: 4 },
  /** Rising to its orbit: a rail, almost unbroken. */
  departing: { every: 1, on: 6, alt: 6 },
  /** Going back to its place: pairs of dots. */
  returning: { every: 2, on: 2, alt: 2 },
  /** A moon's lap: sparse and even. */
  moon: { every: 3, on: 6, alt: 6 },
  /** The lap itself, all the way round, where the satellite has not lately been: a short mark a sample. */
  track: { every: 1, on: 3, alt: 3 }
});

/** A growable list of line segments: x0, y0, intensity, depth; x1, y1, intensity, depth. Pixel coordinates, whole numbers. */
export class LineBatch {
  data: Float32Array;
  n = 0;
  constructor(segments = 4096) { this.data = new Float32Array(segments * 8); }
  reset(): void { this.n = 0; }
  seg(x0: number, y0: number, i0: number, w0: number, x1: number, y1: number, i1: number, w1: number): void {
    if (this.n + 8 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    let n = this.n;
    d[n++] = x0; d[n++] = y0; d[n++] = i0; d[n++] = w0;
    d[n++] = x1; d[n++] = y1; d[n++] = i1; d[n++] = w1;
    this.n = n;
  }
  get segments(): number { return this.n / 8; }
}

/** A projected line: whole-pixel positions, and at each an intensity and a depth. Reused every frame. */
export class Polyline {
  x: Int32Array;
  y: Int32Array;
  i: Float32Array;
  w: Float32Array;
  /** False where the point is behind the eye: the line is broken there. */
  ok: Uint8Array;
  /** A dash that starts here is two pixels thick: the near side of an orbit, and one being worked on. */
  bold: Uint8Array;
  n = 0;
  constructor(points = 256) {
    this.x = new Int32Array(points); this.y = new Int32Array(points);
    this.i = new Float32Array(points); this.w = new Float32Array(points); this.ok = new Uint8Array(points); this.bold = new Uint8Array(points);
  }
  reset(): void { this.n = 0; }
  push(x: number, y: number, i: number, w: number, ok: boolean, bold = false): void {
    if (this.n >= this.x.length) return;
    const k = this.n++;
    this.x[k] = x; this.y[k] = y; this.i[k] = i; this.w[k] = w; this.ok[k] = ok ? 1 : 0; this.bold[k] = bold ? 1 : 0;
  }
}

/** How many pixels a line from (x0, y0) to (x1, y1) lights: the longer of its two extents (the last pixel is the next segment's first). */
export function pixelLength(x0: number, y0: number, x1: number, y1: number): number {
  return Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
}

/**
 * One dash: from vertex `from` of `line`, forward, exactly `pixels` pixels (or to vertex `stop`,
 * whichever comes first), as segments with whole-pixel ends into `out`, every intensity multiplied
 * by `gain`. Returns the pixels drawn.
 */
export function cutDash(line: Polyline, from: number, stop: number, pixels: number, gain: number, out: LineBatch, dx = 0, dy = 0): number {
  let left = pixels;
  let drawn = 0;
  const last = Math.min(stop, line.n - 1);
  for (let k = from; k < last && left > 0; k++) {
    if (!line.ok[k] || !line.ok[k + 1]) break;
    const x0 = line.x[k]!, y0 = line.y[k]!, x1 = line.x[k + 1]!, y1 = line.y[k + 1]!;
    const len = pixelLength(x0, y0, x1, y1);
    if (len === 0) continue;
    const i0 = line.i[k]! * gain, i1 = line.i[k + 1]! * gain;
    const w0 = line.w[k]!, w1 = line.w[k + 1]!;
    if (len <= left) {
      out.seg(x0 + dx, y0 + dy, i0, w0, x1 + dx, y1 + dy, i1, w1);
      left -= len;
      drawn += len;
      continue;
    }
    // Cut inside this segment, on a whole pixel: `left` steps along its longer extent.
    const f = left / len;
    const cx = Math.abs(x1 - x0) >= Math.abs(y1 - y0) ? x0 + Math.sign(x1 - x0) * left : Math.round(x0 + (x1 - x0) * f);
    const cy = Math.abs(x1 - x0) >= Math.abs(y1 - y0) ? Math.round(y0 + (y1 - y0) * f) : y0 + Math.sign(y1 - y0) * left;
    out.seg(x0 + dx, y0 + dy, i0, w0, cx + dx, cy + dy, i0 + (i1 - i0) * f, w0 + (w1 - w0) * f);
    drawn += left;
    left = 0;
  }
  return drawn;
}

/**
 * Dashes along `line`, whose vertex `k` is sample `first + k` of the lap (so a dash's start is a
 * fixed point of the orbit): one at every sample divisible by `style.every`, `on` or `alt` pixels
 * long times `scale`, never running into the next. `boost(k)` multiplies a dash's light (the moving
 * highlight); left out, 1. Returns the dashes drawn.
 */
export function cutDashes(line: Polyline, first: number, style: DashStyle, scale: number, out: LineBatch, boost?: (k: number) => number): number {
  let count = 0;
  const every = Math.max(1, style.every);
  for (let k = 0; k < line.n - 1; k++) {
    const sample = first + k;
    if (((sample % every) + every) % every !== 0) continue;
    const odd = (((Math.floor(sample / every)) % 2) + 2) % 2 === 1;
    const pixels = Math.max(1, Math.round((odd ? style.alt : style.on) * scale));
    const gain = boost ? boost(k) : 1;
    if (cutDash(line, k, k + every, pixels, gain, out) <= 0) continue;
    count++;
    if (line.bold[k]) {
      // Thickened by one whole pixel, across the way it runs.
      const across = Math.abs(line.x[k + 1]! - line.x[k]!) >= Math.abs(line.y[k + 1]! - line.y[k]!);
      cutDash(line, k, k + every, pixels, gain, out, across ? 0 : 1, across ? 1 : 0);
    }
  }
  return count;
}

/** A tick across the line at vertex `k`: `half` pixels each way, straight up and down or straight across, whichever is more across the line. */
export function cutTick(line: Polyline, k: number, half: number, gain: number, out: LineBatch): void {
  if (k < 0 || k >= line.n || !line.ok[k]) return;
  const a = Math.max(0, k - 1), b = Math.min(line.n - 1, k + 1);
  const tx = line.x[b]! - line.x[a]!, ty = line.y[b]! - line.y[a]!;
  const x = line.x[k]!, y = line.y[k]!, i = line.i[k]! * gain, w = line.w[k]!;
  if (Math.abs(tx) >= Math.abs(ty)) out.seg(x, y - half, i, w, x, y + half + 1, i, w);
  else out.seg(x - half, y, i, w, x + half + 1, y, i, w);
}
