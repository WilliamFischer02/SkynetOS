/**
 * The hologram's WebGL2 layer: the least that a hand-written renderer needs. No library.
 *
 * Programs are compiled once, buffers are typed arrays uploaded with `bufferData`, and every
 * failure throws a legible message so HologramApp can fall back to the 2D sphere rather than show
 * a black square. Everything here is context bookkeeping; the pictures live in globe.ts, wisps.ts,
 * post.ts and scene.ts.
 */

export interface Program {
  program: WebGLProgram;
  attribs: Record<string, number>;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

export function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('COULD NOT CREATE A SHADER');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'no log';
    gl.deleteShader(shader);
    throw new Error(`SHADER DID NOT COMPILE: ${log}`);
  }
  return shader;
}

export function createProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string, attribs: string[], uniforms: string[]): Program {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertex);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragment);
  const program = gl.createProgram();
  if (!program) throw new Error('COULD NOT CREATE A PROGRAM');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'no log';
    gl.deleteProgram(program);
    throw new Error(`PROGRAM DID NOT LINK: ${log}`);
  }
  const out: Program = { program, attribs: {}, uniforms: {} };
  for (const name of attribs) out.attribs[name] = gl.getAttribLocation(program, name);
  for (const name of uniforms) out.uniforms[name] = gl.getUniformLocation(program, name);
  return out;
}

export interface Buffer {
  buffer: WebGLBuffer;
  count: number;
}

export function createBuffer(gl: WebGL2RenderingContext, data: Float32Array, usage: number = gl.STATIC_DRAW): Buffer {
  const buffer = gl.createBuffer();
  if (!buffer) throw new Error('COULD NOT CREATE A BUFFER');
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, usage);
  return { buffer, count: data.length };
}

export function updateBuffer(gl: WebGL2RenderingContext, target: Buffer, data: Float32Array): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
  if (data.length > target.count) {
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    target.count = data.length;
  } else {
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
  }
}

export function bindAttrib(gl: WebGL2RenderingContext, location: number, buffer: Buffer, size: number, stride = 0, offset = 0): void {
  if (location < 0) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer.buffer);
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset * 4);
}

export interface Target {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

/** An RGBA8 render target. Resized by `resizeTarget` when the canvas changes. */
export function createTarget(gl: WebGL2RenderingContext, width: number, height: number): Target {
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  if (!texture || !framebuffer) throw new Error('COULD NOT CREATE A RENDER TARGET');
  const target: Target = { framebuffer, texture, width: 0, height: 0 };
  resizeTarget(gl, target, width, height);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`RENDER TARGET INCOMPLETE (${status})`);
  return target;
}

export function resizeTarget(gl: WebGL2RenderingContext, target: Target, width: number, height: number): void {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  if (target.width === w && target.height === h) return;
  gl.bindTexture(gl.TEXTURE_2D, target.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  target.width = w;
  target.height = h;
}

/** A texture from an image or canvas, nearest-neighbour, for icons and content panels. */
export function textureFrom(gl: WebGL2RenderingContext, source: TexImageSource, existing?: WebGLTexture | null): WebGLTexture {
  const texture = existing ?? gl.createTexture();
  if (!texture) throw new Error('COULD NOT CREATE A TEXTURE');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

/**
 * 3D simplex noise in GLSL ES 3.00, about -1..1: the same skew, corner order, falloff and uint
 * multiply-xorshift corner hash as `simplex3` / `cornerGradient` in packages/shared/holo-reaction.ts
 * (and hud.ts's copy), so a field sampled on the GPU is the field the CPU computes. Needs
 * `precision highp int` for the uint arithmetic; defines `simplex3(vec3)` and two helpers prefixed
 * `sx`. (2026-11-11, the orb.)
 */
export const GLSL_SIMPLEX3 = `
const vec3 SX_GRAD[12] = vec3[12](
  vec3(1.0, 1.0, 0.0), vec3(-1.0, 1.0, 0.0), vec3(1.0, -1.0, 0.0), vec3(-1.0, -1.0, 0.0),
  vec3(1.0, 0.0, 1.0), vec3(-1.0, 0.0, 1.0), vec3(1.0, 0.0, -1.0), vec3(-1.0, 0.0, -1.0),
  vec3(0.0, 1.0, 1.0), vec3(0.0, -1.0, 1.0), vec3(0.0, 1.0, -1.0), vec3(0.0, -1.0, -1.0));
vec3 sxGrad(ivec3 c) {
  uint h = (uint(c.x) * 0x8da6b343u) ^ (uint(c.y) * 0xd8163841u) ^ (uint(c.z) * 0xcb1ab31fu);
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  h *= 0x297a2d39u;
  h ^= h >> 15u;
  return SX_GRAD[int(h % 12u)];
}
float sxCorner(vec3 g, vec3 x) {
  float t = max(0.6 - dot(x, x), 0.0);
  t *= t;
  return t * t * dot(g, x);
}
float simplex3(vec3 v) {
  const float F3 = 1.0 / 3.0;
  const float G3 = 1.0 / 6.0;
  vec3 s = floor(v + (v.x + v.y + v.z) * F3);
  vec3 x0 = v - s + (s.x + s.y + s.z) * G3;
  vec3 i1;
  vec3 i2;
  if (x0.x >= x0.y) {
    if (x0.y >= x0.z) { i1 = vec3(1.0, 0.0, 0.0); i2 = vec3(1.0, 1.0, 0.0); }
    else if (x0.x >= x0.z) { i1 = vec3(1.0, 0.0, 0.0); i2 = vec3(1.0, 0.0, 1.0); }
    else { i1 = vec3(0.0, 0.0, 1.0); i2 = vec3(1.0, 0.0, 1.0); }
  } else if (x0.y < x0.z) { i1 = vec3(0.0, 0.0, 1.0); i2 = vec3(0.0, 1.0, 1.0); }
  else if (x0.x < x0.z) { i1 = vec3(0.0, 1.0, 0.0); i2 = vec3(0.0, 1.0, 1.0); }
  else { i1 = vec3(0.0, 1.0, 0.0); i2 = vec3(1.0, 1.0, 0.0); }
  ivec3 c = ivec3(s);
  float n = sxCorner(sxGrad(c), x0)
    + sxCorner(sxGrad(c + ivec3(i1)), x0 - i1 + G3)
    + sxCorner(sxGrad(c + ivec3(i2)), x0 - i2 + 2.0 * G3)
    + sxCorner(sxGrad(c + ivec3(1)), x0 - 1.0 + 3.0 * G3);
  return clamp(32.0 * n, -1.0, 1.0);
}`;

/** Two triangles over clip space, for full-screen passes. */
export const QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);

/* ────────────────────────── small maths ────────────────────────── */

export type Mat3 = Float32Array; // column-major 3x3

export function rotationY(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([c, 0, -s, 0, 1, 0, s, 0, c]);
}

export function rotationX(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([1, 0, 0, 0, c, s, 0, -s, c]);
}

export function rotationZ(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return new Float32Array([c, s, 0, -s, c, 0, 0, 0, 1]);
}

export function mul3(a: Mat3, b: Mat3): Mat3 {
  const out = new Float32Array(9);
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) {
      out[c * 3 + r] = a[r]! * b[c * 3]! + a[3 + r]! * b[c * 3 + 1]! + a[6 + r]! * b[c * 3 + 2]!;
    }
  }
  return out;
}

export function apply3(m: Mat3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0]! * v[0] + m[3]! * v[1] + m[6]! * v[2],
    m[1]! * v[0] + m[4]! * v[1] + m[7]! * v[2],
    m[2]! * v[0] + m[5]! * v[1] + m[8]! * v[2]
  ];
}

/**
 * The hologram's projection, shared by the shaders and the CPU (scene.ts places billboards with
 * it): orthographic with a short depth, `DEPTH` per unit of z toward the viewer. Returns clip-space
 * x, y for a point already rotated into view, at `scale` (globe radius in NDC) and `aspect` (w/h).
 */
export const DEPTH = 0.22;
export function project(v: readonly [number, number, number], scale: number, aspect: number): [number, number, number] {
  const k = 1 / (1 - v[2] * DEPTH);
  return [(v[0] * k * scale) / Math.max(aspect, 1e-6), v[1] * k * scale, v[2]];
}

/** The globe's radius in NDC-y units for a canvas of w x h: `R` of the shorter side. */
export const GLOBE_R = 0.58;
export function globeScale(width: number, height: number): number {
  return (GLOBE_R * Math.min(width, height)) / Math.max(1, height);
}

/** Unit vector for a latitude/longitude in degrees, y up, longitude 0 toward +z. */
export function latLonToXyz(lat: number, lon: number): [number, number, number] {
  const la = (lat * Math.PI) / 180;
  const lo = (lon * Math.PI) / 180;
  return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
}

export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
export const easeInOutCubic = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};

/* ────────────────────────── vectors and quaternions ────────────────────────── */

/*
 * The globe turns to face a pin (2026-11-11), which needs orientations that can be interpolated
 * the short way round: unit quaternions, [x, y, z, w]. They compose like the matrices above:
 * `quatMul(a, b)` applies `b` first, and `mat3FromQuat(quatAxisAngle(Y, a))` equals `rotationY(a)`.
 */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const AXIS_X: Readonly<Vec3> = [1, 0, 0];
export const AXIS_Y: Readonly<Vec3> = [0, 1, 0];
export const AXIS_Z: Readonly<Vec3> = [0, 0, 1];

export const dot3 = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len3 = (a: Readonly<Vec3>): number => Math.sqrt(dot3(a, a));
export function norm3(a: Readonly<Vec3>): Vec3 {
  const l = len3(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

export function quatAxisAngle(axis: Readonly<Vec3>, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

export function quatMul(a: Readonly<Quat>, b: Readonly<Quat>): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}

export const quatConj = (q: Readonly<Quat>): Quat => [-q[0], -q[1], -q[2], q[3]];

export function quatNormalize(q: Readonly<Quat>): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-12 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

/** `v` rotated by the unit quaternion `q`. */
export function quatRotate(q: Readonly<Quat>, v: Readonly<Vec3>): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** The quaternion of a column-major rotation matrix. */
export function quatFromMat3(m: Mat3): Quat {
  const m00 = m[0]!, m10 = m[1]!, m20 = m[2]!, m01 = m[3]!, m11 = m[4]!, m21 = m[5]!, m02 = m[6]!, m12 = m[7]!, m22 = m[8]!;
  const trace = m00 + m11 + m22;
  let q: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return quatNormalize(q);
}

/** The column-major matrix of a unit quaternion, into `out` when given (no allocation per frame). */
export function mat3FromQuat(q: Readonly<Quat>, out: Mat3 = new Float32Array(9)): Mat3 {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  out[0] = 1 - 2 * (yy + zz); out[1] = 2 * (xy + wz); out[2] = 2 * (xz - wy);
  out[3] = 2 * (xy - wz); out[4] = 1 - 2 * (xx + zz); out[5] = 2 * (yz + wx);
  out[6] = 2 * (xz + wy); out[7] = 2 * (yz - wx); out[8] = 1 - 2 * (xx + yy);
  return out;
}

/** Spherical interpolation, always the short way round. */
export function quatSlerp(a: Readonly<Quat>, b: Readonly<Quat>, t: number): Quat {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (d > 0.9995) {
    return quatNormalize([a[0] + (bx - a[0]) * t, a[1] + (by - a[1]) * t, a[2] + (bz - a[2]) * t, a[3] + (bw - a[3]) * t]);
  }
  const theta = Math.acos(Math.min(1, d));
  const s = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / s;
  const wb = Math.sin(t * theta) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}

/** The angle, in radians, of the rotation that takes orientation `a` to `b`. */
export function quatAngle(a: Readonly<Quat>, b: Readonly<Quat>): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}

/** The shortest rotation taking unit vector `from` onto unit vector `to` (a great-circle arc). */
export function quatBetween(from: Readonly<Vec3>, to: Readonly<Vec3>): Quat {
  const d = dot3(from, to);
  if (d < -0.999999) {
    let axis = cross3(AXIS_X, from);
    if (len3(axis) < 1e-6) axis = cross3(AXIS_Y, from);
    return quatAxisAngle(norm3(axis), Math.PI);
  }
  const c = cross3(from, to);
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}

/** The twist of `q` about the unit `axis`: the angle of the part of the rotation that spins about it. */
export function twistAngle(q: Readonly<Quat>, axis: Readonly<Vec3>): number {
  const p = q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2];
  return 2 * Math.atan2(p, q[3]);
}
