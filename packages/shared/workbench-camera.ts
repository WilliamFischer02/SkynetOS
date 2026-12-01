/**
 * The Workbench's camera (docs/14-WORKBENCH.md): a real eye, a view matrix and a projection matrix,
 * and the rig that carries the eye between its two rest states.
 *
 * Until 2026-11-30 the hologram had no camera. The eye was a constant in the shaders (1 / DEPTH up
 * the +z axis, about 4.545 radii) and the globe turned under a 3x3 rotation. That projection is
 * `x' = x * scale / (1 - z * DEPTH)`, which is exactly a pinhole at z = 1 / DEPTH whose focal
 * length is `scale / DEPTH`: so OUTSIDE below is today's picture, and the renderer keeps drawing it
 * with today's shader, bit for bit, whenever the rig is at rest outside (`enter === 0`).
 *
 * The world frame is the one the renderer has always called view space: the globe at the origin,
 * +x right, +y up, +z toward the outside viewer. The camera looks down -z. The globe still turns
 * by its own orientation (the idle spin, a focus, the arcball); the camera only dollies.
 *
 *   OUTSIDE  eye at z = 4.545, half field of view 20.8 deg on the shorter side: the orb as it is.
 *   INSIDE   eye at z = 0.6 (behind the centre, looking through it at the far wall, so the sphere
 *            wraps round the edges of the view), half field of view 42 deg on the shorter side, the
 *            sphere scaled by the chosen radius. Both chosen from captured stills (docs/14).
 *
 * Between them `enter` runs 0..1 (workbench-sim.ts eases it): the eye dollies in through the near
 * surface while the field of view widens. The instant the eye is inside the sphere, longitude is
 * flipped (`mirror` -1), because a surface seen from behind is a mirror image: with the flip, what
 * was east of a pin is still to its right. The grid is symmetric under that flip, and the surface's
 * displacement is sampled at the DRAWN position, so nothing but the pins moves at the crossing.
 *
 * Pure, and allocation-free on every path the frame loop takes: callers own the outputs. That is why
 * no length here is `Math.hypot`: V8's makes an array of its arguments on every call (40 bytes for
 * three), which was 75 bytes a frame from the simulation and as much again from the pose (measured
 * 2026-11-30). A length is the square root of the sum of the squares, written out.
 */

/** gl.ts `DEPTH`: the legacy projection's perspective per unit of z. (test/workbench-camera.test.ts holds the two equal.) */
export const WB_DEPTH = 0.22;
/** Where that perspective puts the eye. */
export const WB_OUTSIDE_EYE_Z = 1 / WB_DEPTH;
/** gl.ts `GLOBE_R`: the globe's radius as a fraction of the canvas's shorter half-side, outside. */
export const WB_GLOBE_R = 0.58;

const DEG = Math.PI / 180;

export const WB_CAMERA = Object.freeze({
  /**
   * INSIDE: the eye, in world units, behind the centre on the view axis. Fixed, so a larger sphere is
   * a larger room: at radius 0.72 the eye is five sixths of the way to the wall behind it, at 2.5 a quarter.
   */
  insideEyeZ: 0.6,
  /** INSIDE: half the field of view across the canvas's shorter side. */
  insideHalfFovDeg: 42,
  /** Nothing nearer the eye than this is drawn (world units). */
  near: 0.05,
  /** The sphere's radius while inside: its limits, and where it starts. */
  radiusMin: 0.72,
  radiusMax: 2.5,
  radiusDefault: 1,
  /** The orbit (icons, trails, tendrils, moons, the HUD) is gone by this much of the way in. */
  orbitFadeFrom: 0.05,
  orbitFadeTo: 0.5,
  /** The glass disc of the post pass never needs to be larger than this many canvas half-diagonals. */
  discCap: 2.2
});

const OUT_FOCAL = WB_GLOBE_R * WB_OUTSIDE_EYE_Z;
const OUT_HALF_FOV = Math.atan(1 / OUT_FOCAL);
const IN_HALF_FOV = WB_CAMERA.insideHalfFovDeg * DEG;

export type Vec3F = Float64Array;
export type QuatF = Float64Array;

/** One frame's camera. Made once (`createPose`) and refilled by `cameraPose`. */
export interface CameraPose {
  /** 0 outside .. 1 inside. */
  enter: number;
  /** The eye, world space: on the +z axis this phase. */
  eye: Vec3F;
  /** The sphere's scale (1 outside). */
  sphere: number;
  /** cot(half fov) across the shorter side, and the clip multipliers it gives: clip.x = x_view * fx. */
  focal: number;
  fx: number;
  fy: number;
  near: number;
  aspect: number;
  /** True once the eye is within the sphere. */
  inside: boolean;
  /** -1 inside (longitude flipped so nothing reads mirrored), +1 outside. */
  mirror: 1 | -1;
  /** 0 far outside .. 1 inside, smooth across the surface: blends the depth cue from "far side dim" to "what I look at is lit". */
  insideMix: number;
  /** 1 outside .. 0: how much of the orbit (icons, trails, tendrils, moons, HUD) is still drawn. */
  orbitFade: number;
  /** gl_PointSize = base * pointK / w: equals the legacy `k` at rest outside. */
  pointK: number;
  /** The glass disc's radius for the post pass, in units of the canvas half-height. */
  disc: number;
  /** Column-major 4x4: world to view, view to clip (infinite far plane), and their product. */
  view: Float32Array;
  proj: Float32Array;
  viewProj: Float32Array;
}

export function createPose(): CameraPose {
  const pose: CameraPose = {
    enter: 0, eye: new Float64Array(3), sphere: 1, focal: OUT_FOCAL, fx: OUT_FOCAL, fy: OUT_FOCAL, near: WB_CAMERA.near, aspect: 1,
    inside: false, mirror: 1, insideMix: 0, orbitFade: 1, pointK: WB_OUTSIDE_EYE_Z, disc: WB_GLOBE_R,
    view: new Float32Array(16), proj: new Float32Array(16), viewProj: new Float32Array(16)
  };
  return cameraPose(0, 1, 1, pose);
}

export const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
export const clampRadius = (r: number): number => (Number.isFinite(r) ? Math.min(WB_CAMERA.radiusMax, Math.max(WB_CAMERA.radiusMin, r)) : WB_CAMERA.radiusDefault);

/* ────────────────────────── matrices ────────────────────────── */

/** View to clip, infinite far plane: clip = (fx x, fy y, -z - 2 near, -z). Depth is not tested; z only clips at the near plane. */
export function mat4Perspective(fx: number, fy: number, near: number, out: Float32Array): Float32Array {
  out.fill(0);
  out[0] = fx;
  out[5] = fy;
  out[10] = -1;
  out[11] = -1;
  out[14] = -2 * near;
  return out;
}

/** World to view for an eye looking at `target`, `up` roughly up. Right-handed, the camera looks down its own -z. */
export function mat4LookAt(eye: Vec3F, tx: number, ty: number, tz: number, ux: number, uy: number, uz: number, out: Float32Array): Float32Array {
  let fx = tx - eye[0]!, fy = ty - eye[1]!, fz = tz - eye[2]!;
  const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  fx /= fl; fy /= fl; fz /= fl;
  // right = f x up
  let rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
  const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  // true up = right x f
  const vx = ry * fz - rz * fy, vy = rz * fx - rx * fz, vz = rx * fy - ry * fx;
  out[0] = rx; out[1] = vx; out[2] = -fx; out[3] = 0;
  out[4] = ry; out[5] = vy; out[6] = -fy; out[7] = 0;
  out[8] = rz; out[9] = vz; out[10] = -fz; out[11] = 0;
  out[12] = -(rx * eye[0]! + ry * eye[1]! + rz * eye[2]!);
  out[13] = -(vx * eye[0]! + vy * eye[1]! + vz * eye[2]!);
  out[14] = fx * eye[0]! + fy * eye[1]! + fz * eye[2]!;
  out[15] = 1;
  return out;
}

/** out = a * b (apply b first). `out` may not alias an input. */
export function mat4Mul(a: Float32Array, b: Float32Array, out: Float32Array): Float32Array {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!, b1 = b[c * 4 + 1]!, b2 = b[c * 4 + 2]!, b3 = b[c * 4 + 3]!;
    out[c * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[c * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[c * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[c * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

/* ────────────────────────── the rig ────────────────────────── */

/**
 * The camera at `enter` (0 outside .. 1 inside) of the way in, for a sphere of `radius` and a canvas
 * of `aspect` (w / h). Everything the shaders, the CPU projection, the post pass and the arcball
 * need for one frame, written into `out`.
 */
export function cameraPose(enter: number, radius: number, aspect: number, out: CameraPose): CameraPose {
  POSE_IN[0] = enter;
  POSE_IN[1] = radius;
  POSE_IN[2] = aspect;
  return cameraPoseR(out);
}

/**
 * The registers `cameraPoseR` reads: the way in, the radius, the aspect. The frame loop writes them
 * and calls it with the pose alone, because a fraction handed to a function that is not inlined is
 * put in a box on the heap (the aspect of a 16:9 display was sixteen bytes a frame, measured).
 */
export const POSE_IN = new Float64Array(3);

/** `cameraPose`, its three numbers in `POSE_IN`. The helpers it used (`smoothstep`, `clampRadius`) are written out for the same reason. */
export function cameraPoseR(out: CameraPose): CameraPose {
  const enter = POSE_IN[0]!, radius = POSE_IN[1]!, aspect = POSE_IN[2]!;
  const e = enter < 0 ? 0 : enter > 1 ? 1 : enter;
  const a = aspect > 1e-6 ? aspect : 1;
  const short = Math.min(1, a);
  out.enter = e;
  out.aspect = a;
  out.near = WB_CAMERA.near;
  out.eye[0] = 0;
  out.eye[1] = 0;
  out.eye[2] = WB_OUTSIDE_EYE_Z + (WB_CAMERA.insideEyeZ - WB_OUTSIDE_EYE_Z) * e;
  // The chosen radius arrives only after the orbit has faded, so nothing outside ever rides a scaled world.
  const r = Number.isFinite(radius) ? Math.min(WB_CAMERA.radiusMax, Math.max(WB_CAMERA.radiusMin, radius)) : WB_CAMERA.radiusDefault;
  let k = (e - WB_CAMERA.orbitFadeTo) / (1 - WB_CAMERA.orbitFadeTo);
  k = k < 0 ? 0 : k > 1 ? 1 : k;
  out.sphere = 1 + (r - 1) * (k * k * (3 - 2 * k));
  // The view widens as the SQUARE of the way in: slowly at first, so the globe only ever grows on the
  // canvas as the eye approaches (widening as fast as the eye moved would shrink it for the first quarter).
  out.focal = e === 0 ? OUT_FOCAL : 1 / Math.tan(OUT_HALF_FOV + (IN_HALF_FOV - OUT_HALF_FOV) * e * e);
  out.fy = out.focal * short;
  out.fx = out.fy / a;
  const ez = out.eye[2]!;
  const s = out.sphere;
  out.inside = ez < s;
  out.mirror = out.inside ? -1 : 1;
  let m = (ez - 0.9 * s) / (1.6 * s - 0.9 * s);
  m = m < 0 ? 0 : m > 1 ? 1 : m;
  out.insideMix = 1 - m * m * (3 - 2 * m);
  let f = (e - WB_CAMERA.orbitFadeFrom) / (WB_CAMERA.orbitFadeTo - WB_CAMERA.orbitFadeFrom);
  f = f < 0 ? 0 : f > 1 ? 1 : f;
  out.orbitFade = 1 - f * f * (3 - 2 * f);
  out.pointK = out.focal / WB_GLOBE_R;
  // The glass disc: the legacy radius (the z = 0 plane's magnification) at rest, the true silhouette
  // (the tangent cone) from a quarter of the way in, and the whole canvas once the eye is inside.
  const cap = WB_CAMERA.discCap * Math.sqrt(1 + a * a);
  const b = Math.min(1, 4 * e);
  const d2 = ez * ez - b * s * s;
  out.disc = out.inside || d2 <= 1e-6 ? cap : Math.min(cap, (s * out.fy) / Math.sqrt(d2));
  poseMatrices(out);
  return out;
}

/**
 * The pose's three matrices, from the pose itself: `mat4LookAt` for an eye looking down its own -z
 * with +y up, `mat4Perspective`, and their product. The same arithmetic as those two, taking its
 * numbers from `out` rather than as arguments: a fraction passed to a function that is not inlined
 * is put in a box on the heap, and this runs every frame (it was 75 bytes of each, measured).
 */
function poseMatrices(out: CameraPose): void {
  const eye = out.eye;
  const tx = 0, ty = 0, tz = eye[2]! - 1, ux = 0, uy = 1, uz = 0;
  let fx = tx - eye[0]!, fy = ty - eye[1]!, fz = tz - eye[2]!;
  const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  fx /= fl; fy /= fl; fz /= fl;
  let rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
  const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  const vx = ry * fz - rz * fy, vy = rz * fx - rx * fz, vz = rx * fy - ry * fx;
  const v = out.view;
  v[0] = rx; v[1] = vx; v[2] = -fx; v[3] = 0;
  v[4] = ry; v[5] = vy; v[6] = -fy; v[7] = 0;
  v[8] = rz; v[9] = vz; v[10] = -fz; v[11] = 0;
  v[12] = -(rx * eye[0]! + ry * eye[1]! + rz * eye[2]!);
  v[13] = -(vx * eye[0]! + vy * eye[1]! + vz * eye[2]!);
  v[14] = fx * eye[0]! + fy * eye[1]! + fz * eye[2]!;
  v[15] = 1;
  const p = out.proj;
  p.fill(0);
  p[0] = out.fx;
  p[5] = out.fy;
  p[10] = -1;
  p[11] = -1;
  p[14] = -2 * out.near;
  mat4Mul(p, v, out.viewProj);
}

/**
 * A world point through the camera: `out` = (ndc x, ndc y, w). False when the point is nearer than
 * the near plane (or behind the eye), and then `out` is not to be drawn.
 */
export function projectPoint(pose: CameraPose, x: number, y: number, z: number, out: Vec3F): boolean {
  const m = pose.viewProj;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  out[2] = w;
  if (w < pose.near) { out[0] = 0; out[1] = 0; return false; }
  out[0] = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w;
  out[1] = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
  return true;
}

/** The unit direction, world space, of the ray through NDC (nx, ny). */
export function pointerRay(pose: CameraPose, nx: number, ny: number, out: Vec3F): Vec3F {
  // The camera's axes are the rows of the view matrix's rotation.
  const v = pose.view;
  const cx = nx / pose.fx;
  const cy = ny / pose.fy;
  const dx = v[0]! * cx + v[1]! * cy - v[2]!;
  const dy = v[4]! * cx + v[5]! * cy - v[6]!;
  const dz = v[8]! * cx + v[9]! * cy - v[10]!;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  out[0] = dx / l; out[1] = dy / l; out[2] = dz / l;
  return out;
}

const rayScratch = new Float64Array(3);

/**
 * Where the ray through NDC (nx, ny) meets the sphere: the near face from outside, the wall ahead
 * from inside. `out` is the world point. Returns false when the ray misses (outside, past the limb);
 * `out` is then the point of the sphere nearest the ray, so a drag past the limb keeps turning the
 * globe instead of stopping dead.
 */
export function sphereHit(pose: CameraPose, nx: number, ny: number, out: Vec3F): boolean {
  const d = pointerRay(pose, nx, ny, rayScratch);
  const ox = pose.eye[0]!, oy = pose.eye[1]!, oz = pose.eye[2]!;
  const s = pose.sphere;
  const b = ox * d[0]! + oy * d[1]! + oz * d[2]!;
  const c = ox * ox + oy * oy + oz * oz - s * s;
  const disc = b * b - c;
  if (disc < 0) {
    // Closest approach, pushed out to the surface.
    const t = -b;
    const px = ox + d[0]! * t, py = oy + d[1]! * t, pz = oz + d[2]! * t;
    const l = Math.sqrt(px * px + py * py + pz * pz) || 1;
    out[0] = (px / l) * s; out[1] = (py / l) * s; out[2] = (pz / l) * s;
    return false;
  }
  const root = Math.sqrt(disc);
  // Outside (c > 0) the nearer root; inside the only one ahead.
  const t = c > 0 ? -b - root : -b + root;
  if (t < 0) { out[0] = 0; out[1] = 0; out[2] = -s; return false; }
  out[0] = ox + d[0]! * t; out[1] = oy + d[1]! * t; out[2] = oz + d[2]! * t;
  return true;
}

/* ────────────────────────── quaternions, written into the caller's arrays ────────────────────────── */

/*
 * The same conventions as src/renderer/hologram/gl.ts ([x, y, z, w]; `quatMulInto(a, b)` applies b
 * first), without its allocations: the simulation steps 120 times a second and must leave nothing
 * for the collector. test/workbench-camera.test.ts holds these to gl.ts's.
 */

export function quatIdentity(out: QuatF, o = 0): QuatF {
  out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 1;
  return out;
}

export function quatIsIdentity(q: ArrayLike<number>, o = 0): boolean {
  return q[o] === 0 && q[o + 1] === 0 && q[o + 2] === 0 && q[o + 3] === 1;
}

/** out = a * b. `out` may alias either. */
export function quatMulInto(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, out: QuatF, oo = 0): QuatF {
  const ax = a[ao]!, ay = a[ao + 1]!, az = a[ao + 2]!, aw = a[ao + 3]!;
  const bx = b[bo]!, by = b[bo + 1]!, bz = b[bo + 2]!, bw = b[bo + 3]!;
  out[oo] = aw * bx + ax * bw + ay * bz - az * by;
  out[oo + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[oo + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[oo + 3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

export function quatNormalizeInto(q: QuatF, o = 0): QuatF {
  const l = Math.sqrt(q[o]! * q[o]! + q[o + 1]! * q[o + 1]! + q[o + 2]! * q[o + 2]! + q[o + 3]! * q[o + 3]!);
  if (l > 1e-12) { q[o] = q[o]! / l; q[o + 1] = q[o + 1]! / l; q[o + 2] = q[o + 2]! / l; q[o + 3] = q[o + 3]! / l; } else quatIdentity(q, o);
  return q;
}

/** The rotation of `angle` radians about the axis (x, y, z), which need not be unit. */
export function quatAxisAngleInto(x: number, y: number, z: number, angle: number, out: QuatF, o = 0): QuatF {
  const l = Math.sqrt(x * x + y * y + z * z);
  if (l < 1e-12 || angle === 0) return quatIdentity(out, o);
  const s = Math.sin(angle / 2) / l;
  out[o] = x * s; out[o + 1] = y * s; out[o + 2] = z * s; out[o + 3] = Math.cos(angle / 2);
  return out;
}

/** The shortest rotation taking direction a onto direction b (neither need be unit). */
export function quatBetweenInto(ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: QuatF, o = 0): QuatF {
  const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz);
  if (la < 1e-12 || lb < 1e-12) return quatIdentity(out, o);
  ax /= la; ay /= la; az /= la; bx /= lb; by /= lb; bz /= lb;
  const d = ax * bx + ay * by + az * bz;
  if (d < -0.999999) {
    // Antipodes: any axis perpendicular to a.
    let px = 0, py = -az, pz = ay;
    if (Math.sqrt(px * px + py * py + pz * pz) < 1e-6) { px = -az; py = 0; pz = ax; }
    return quatAxisAngleInto(px, py, pz, Math.PI, out, o);
  }
  out[o] = ay * bz - az * by; out[o + 1] = az * bx - ax * bz; out[o + 2] = ax * by - ay * bx; out[o + 3] = 1 + d;
  return quatNormalizeInto(out, o);
}

/** v rotated by q, into `out`. */
export function quatRotateInto(q: ArrayLike<number>, qo: number, vx: number, vy: number, vz: number, out: Vec3F): Vec3F {
  const x = q[qo]!, y = q[qo + 1]!, z = q[qo + 2]!, w = q[qo + 3]!;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  out[0] = vx + w * tx + (y * tz - z * ty);
  out[1] = vy + w * ty + (z * tx - x * tz);
  out[2] = vz + w * tz + (x * ty - y * tx);
  return out;
}

/** Spherical interpolation the short way, into `out` (which may alias a or b). */
export function quatSlerpInto(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, t: number, out: QuatF, oo = 0): QuatF {
  const ax = a[ao]!, ay = a[ao + 1]!, az = a[ao + 2]!, aw = a[ao + 3]!;
  let bx = b[bo]!, by = b[bo + 1]!, bz = b[bo + 2]!, bw = b[bo + 3]!;
  let d = ax * bx + ay * by + az * bz + aw * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let wa: number, wb: number;
  if (d > 0.9995) { wa = 1 - t; wb = t; } else {
    const theta = Math.acos(Math.min(1, d));
    const s = Math.sin(theta);
    wa = Math.sin((1 - t) * theta) / s;
    wb = Math.sin(t * theta) / s;
  }
  out[oo] = ax * wa + bx * wb; out[oo + 1] = ay * wa + by * wb; out[oo + 2] = az * wa + bz * wb; out[oo + 3] = aw * wa + bw * wb;
  return quatNormalizeInto(out, oo);
}

/** The angle of the rotation q, radians, 0..pi. */
export function quatAngleOf(q: ArrayLike<number>, o = 0): number {
  return 2 * Math.acos(Math.min(1, Math.abs(q[o + 3]!)));
}

/* ────────────────────────── the arcball, and the map under the ray ────────────────────────── */

const hitA = new Float64Array(3);
const hitB = new Float64Array(3);

/**
 * The arcball: the rotation, in world space, that carries the point of the sphere under NDC
 * (x0, y0) to the ray through (x1, y1). From outside it is the near face that follows the pointer;
 * from inside, the wall ahead. Past the limb the globe rolls about the view axis.
 */
export function arcballDelta(pose: CameraPose, x0: number, y0: number, x1: number, y1: number, out: QuatF, o = 0): QuatF {
  sphereHit(pose, x0, y0, hitA);
  sphereHit(pose, x1, y1, hitB);
  return quatBetweenInto(hitA[0]!, hitA[1]!, hitA[2]!, hitB[0]!, hitB[1]!, hitB[2]!, out, o);
}

/** Unit vector for a latitude and longitude in degrees: y up, longitude 0 toward +z (gl.ts `latLonToXyz`). */
export function latLonInto(lat: number, lon: number, out: Vec3F): Vec3F {
  const la = lat * DEG, lo = lon * DEG;
  out[0] = Math.cos(la) * Math.sin(lo); out[1] = Math.sin(la); out[2] = Math.cos(la) * Math.cos(lo);
  return out;
}

const bodyScratch = new Float64Array(3);
const conjScratch = new Float64Array(4);

/**
 * The map coordinate under a world point of the sphere: undo the globe's orientation `q` (body to
 * world), undo the inside's longitude flip, and read latitude and longitude in degrees into `out`
 * (lat, lon), longitude in -180..180.
 */
export function worldToLatLon(q: ArrayLike<number>, qo: number, mirror: number, x: number, y: number, z: number, out: Float64Array): Float64Array {
  conjScratch[0] = -q[qo]!; conjScratch[1] = -q[qo + 1]!; conjScratch[2] = -q[qo + 2]!; conjScratch[3] = q[qo + 3]!;
  const b = quatRotateInto(conjScratch, 0, x, y, z, bodyScratch);
  const l = Math.sqrt(b[0]! * b[0]! + b[1]! * b[1]! + b[2]! * b[2]!) || 1;
  const bx = (b[0]! / l) * (mirror < 0 ? -1 : 1);
  out[0] = Math.asin(Math.max(-1, Math.min(1, b[1]! / l))) / DEG;
  out[1] = Math.atan2(bx, b[2]! / l) / DEG;
  return out;
}

/** The great-circle angle between two map coordinates, degrees. */
export function angleBetweenDeg(lat0: number, lon0: number, lat1: number, lon1: number): number {
  const a0 = lat0 * DEG, a1 = lat1 * DEG;
  const c = Math.sin(a0) * Math.sin(a1) + Math.cos(a0) * Math.cos(a1) * Math.cos((lon1 - lon0) * DEG);
  return Math.acos(Math.max(-1, Math.min(1, c))) / DEG;
}
