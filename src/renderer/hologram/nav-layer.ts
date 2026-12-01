import { cornerGradient } from '@shared/holo-reaction.js';
import { ORB_EYE_Z, ORB_FIELD, type OrbDrive } from '@shared/orb.js';
import type { CameraPose } from '@shared/workbench-camera.js';
import { LATCH, type LatchState } from '@shared/workbench-latch.js';
import { NAV, type NavStation, type NavTurn } from '@shared/workbench-nav.js';
import { WB_STEP_MS } from '@shared/workbench-sim.js';
import { createProgram, type Program } from './gl.js';

/**
 * The navigation layer (docs/14-WORKBENCH-IDEAS § 1, § 23): what getting around with the hand down
 * looks like on the wall.
 *
 *   the thread       where he has been this visit, as a line of light ALONG THE WALL: great-circle
 *                    arcs through each place in order, so it bends with the sphere. Dashed, 4 on and
 *                    3 off ("a way to go", the rules' second kind of line), each dash an exact number
 *                    of whole pixels cut on the CPU, as the orbit's trajectories are. The dashes march
 *                    one pixel a step the way BACK goes: from where he is toward where he came from.
 *                    A small square stands at each place.
 *   stations         a diamond with its number where each saved view looks. One whose place has left
 *                    the map is drawn DOTTED (1 on, 2 off: a doubt), never left out.
 *   the latch        four brackets round the latched thing, at full light while it is "this", then
 *                    losing a brightness step every twelfth of a second (workbench-latch.ts).
 *   a bring          while the turn is in flight: a dashed way to go along the wall from the middle
 *                    of the view to where it is going, marching toward it, and a target there. On
 *                    arrival the target is at its brightest for two steps, then stays a moment.
 *
 * PIXEL RULES. All of it is LIGHT in the intensity pass: GL_LINES between pixel centres, whole pixels
 * in, with an intensity and no colour. The post pass dithers the sum onto the palette, so a still
 * holds only the palette's colours. Nothing is antialiased, scaled or blurred.
 *
 * ON THE WALL AS THE WALL IS DRAWN. The globe's surface breathes, and bulges with JARVIS's voice (up
 * to a quarter of its radius). `WallPoint` is the CPU's copy of what the globe's vertex shader does
 * to a point of the map (`ORB_GLSL_CAM`, packages/shared/orb.ts `orbDisplacement`, globe.ts
 * `distortSurface`), so the thread stays on the tiles it runs over. test/workbench-nav-layer.test.ts
 * holds it to those two, point for point.
 *
 * ALLOCATES NOTHING per frame. Every buffer is made once. A fraction handed to a function that is not
 * inlined, or returned from one, is put in a box on the heap, which is why `orbDisplacement` itself is
 * not called here (it returns one, and so does the noise under it): its arithmetic is written out
 * over registers, and every helper below takes whole numbers and flags only.
 *
 * WHERE IT GOES (for whoever wires it; nothing here is called by the app yet):
 *   const nav = new NavLayer(gl);                           // beside the other layers, renderer.ts
 *   nav.update(ranSteps, reduced);                          // after `workbench.step`: the simulation's steps this frame
 *   nav.draw(frame);                                        // in the intensity pass, after the marks over the tiles
 *                                                           // (`globe.drawMarks(marks.cutA, marks.cutB)`) and BEFORE
 *                                                           // `orbits.draw`: a card is in front of the wall and covers it
 *   nav.setThread / setStations / setLatch / setTurn        // on events, never per frame
 */

const DEG = Math.PI / 180;
const F3 = 1 / 3;
const G3 = 1 / 6;
/** The twelve cube-edge gradients of simplex noise (packages/shared/holo-reaction.ts `GRAD3`). */
const GRAD3 = new Float64Array([1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1]);

// WallPoint's registers.
const DX = 0, DY = 1, DZ = 2;          // in: a place, a unit vector in the map's own frame
const KN = 3;                          // 1 + the orb's displacement there: written by `fieldR`, read by `placeR`
const W = 4;                           // out: the clip w of the placed point
const QX = 5, QY = 6, QZ = 7, QW = 8;  // the globe's whole orientation
const MIRROR = 9, SPHERE = 10, RMS = 11, NEAR = 12, WIDTH = 13, HEIGHT = 14;
const M = 15;                          // 15..30: view-projection, column-major
const OT = 31, OFT = 32, OAMP = 33, OTURB = 34, OFINE = 35, OTWIST = 36, OBIAS = 37, OPULL = 38; // the orb's drive
const NIN = 39;                        // 39..41: the noise's point
const NOUT = 42;                       // the noise there
const VX = 43, VY = 44, VZ = 45;       // the place as drawn, turned by the orientation (unit)
const BX = 46, BY = 47, BZ = 48;       // the place as drawn, in the body's frame (longitude flipped inside)
const TMP = 49;                        // a clamp in progress: a fraction that shares a variable with a whole number is boxed
const BAND = 50;                       // 50..57: the globe's eight bands
const WP_SIZE = 58;

/** What `WallPoint` needs of a frame: the camera, the globe's whole orientation, and what the surface is deformed by. */
export interface WallFrame {
  /** The picture being drawn into (the intensity target), pixels. */
  width: number;
  height: number;
  pose: CameraPose;
  /** The globe's whole orientation this frame, body to world (`globe.orientation`). */
  quat: ArrayLike<number>;
  /** What the surface is deformed by this frame: the globe's bands and loudness, and the orb's drive (`globe.orb.drive`). */
  bands: readonly number[];
  rms: number;
  orb: Readonly<OrbDrive>;
}

/**
 * A point of the map, put where the globe's shader draws it, and through the camera onto a whole
 * pixel of the picture. Registers in, registers out: nothing here takes or returns a fraction, and
 * no fraction shares a variable with a whole number (either is a box on the heap in the tiers below
 * the optimising compiler, which is where a function that runs once a frame can stay for minutes).
 */
export class WallPoint {
  readonly r = new Float64Array(WP_SIZE);
  /** The pixel `placeR` found: x, y from the bottom-left, whole. */
  readonly px = new Int32Array(2);

  /** This frame's camera, orientation and surface, read off the frame itself (a loudness handed over as an argument would be a boxed fraction). Once a frame. */
  frame(f: WallFrame): void {
    const r = this.r;
    const pose = f.pose, quat = f.quat, orb = f.orb, bands = f.bands;
    r[QX] = quat[0]!; r[QY] = quat[1]!; r[QZ] = quat[2]!; r[QW] = quat[3]!;
    r[MIRROR] = pose.mirror; r[SPHERE] = pose.sphere; r[RMS] = f.rms; r[NEAR] = pose.near; r[WIDTH] = f.width; r[HEIGHT] = f.height;
    const m = pose.viewProj;
    for (let i = 0; i < 16; i++) r[M + i] = m[i]!;
    r[OT] = orb.t; r[OFT] = orb.fineT; r[OAMP] = orb.amp; r[OTURB] = orb.turb; r[OFINE] = orb.fine; r[OTWIST] = orb.twist; r[OBIAS] = orb.bias; r[OPULL] = orb.pull;
    for (let b = 0; b < 8; b++) { r[BAND + b] = 0; if (b < bands.length) r[BAND + b] = bands[b]!; }
  }

  /** The place in `r[DX..DZ]` as it is drawn: flipped inside (`r[BX..]`), and turned by the orientation (`r[VX..]`). */
  private turnR(): void {
    const r = this.r;
    const x = r[DX]! * r[MIRROR]!, y = r[DY]!, z = r[DZ]!;
    r[BX] = x; r[BY] = y; r[BZ] = z;
    const qx = r[QX]!, qy = r[QY]!, qz = r[QZ]!, qw = r[QW]!;
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    r[VX] = x + qw * tx + (qy * tz - qz * ty);
    r[VY] = y + qw * ty + (qz * tx - qx * tz);
    r[VZ] = z + qw * tz + (qx * ty - qy * tx);
  }

  /** 3D simplex noise at `r[NIN..]`, into `r[NOUT]`: packages/shared/holo-reaction.ts `simplex3`, written out. */
  private noiseR(): void {
    const r = this.r;
    const x = r[NIN]!, y = r[NIN + 1]!, z = r[NIN + 2]!;
    const s = (x + y + z) * F3;
    // Floors, as whole numbers: cut toward zero, then one down when that went up.
    let i = (x + s) | 0, j = (y + s) | 0, k = (z + s) | 0;
    if (i > x + s) i--;
    if (j > y + s) j--;
    if (k > z + s) k--;
    const t = (i + j + k) * G3;
    const x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
    let i1 = 0, j1 = 0, k1 = 0, i2 = 0, j2 = 0, k2 = 0;
    if (x0 >= y0) {
      if (y0 >= z0) { i1 = 1; i2 = 1; j2 = 1; } else if (x0 >= z0) { i1 = 1; i2 = 1; k2 = 1; } else { k1 = 1; i2 = 1; k2 = 1; }
    } else if (y0 < z0) { k1 = 1; j2 = 1; k2 = 1; } else if (x0 < z0) { j1 = 1; j2 = 1; k2 = 1; } else { j1 = 1; i2 = 1; j2 = 1; }
    r[NOUT] = 0;
    let g = cornerGradient(i, j, k) * 3;
    let ax = x0, ay = y0, az = z0;
    let f = 0.6 - ax * ax - ay * ay - az * az;
    if (f > 0) r[NOUT] = r[NOUT]! + f * f * f * f * (GRAD3[g]! * ax + GRAD3[g + 1]! * ay + GRAD3[g + 2]! * az);
    g = cornerGradient(i + i1, j + j1, k + k1) * 3;
    ax = x0 - i1 + G3; ay = y0 - j1 + G3; az = z0 - k1 + G3;
    f = 0.6 - ax * ax - ay * ay - az * az;
    if (f > 0) r[NOUT] = r[NOUT]! + f * f * f * f * (GRAD3[g]! * ax + GRAD3[g + 1]! * ay + GRAD3[g + 2]! * az);
    g = cornerGradient(i + i2, j + j2, k + k2) * 3;
    ax = x0 - i2 + 2 * G3; ay = y0 - j2 + 2 * G3; az = z0 - k2 + 2 * G3;
    f = 0.6 - ax * ax - ay * ay - az * az;
    if (f > 0) r[NOUT] = r[NOUT]! + f * f * f * f * (GRAD3[g]! * ax + GRAD3[g + 1]! * ay + GRAD3[g + 2]! * az);
    g = cornerGradient(i + 1, j + 1, k + 1) * 3;
    ax = x0 - 1 + 3 * G3; ay = y0 - 1 + 3 * G3; az = z0 - 1 + 3 * G3;
    f = 0.6 - ax * ax - ay * ay - az * az;
    if (f > 0) r[NOUT] = r[NOUT]! + f * f * f * f * (GRAD3[g]! * ax + GRAD3[g + 1]! * ay + GRAD3[g + 2]! * az);
    r[NOUT] = 32 * r[NOUT]!;
    if (r[NOUT]! > 1) r[NOUT] = 1;
    if (r[NOUT]! < -1) r[NOUT] = -1;
  }

  /**
   * The orb's displacement at the place in `r[DX..DZ]`, as 1 + displacement, into `r[KN]`:
   * packages/shared/orb.ts `orbDisplacement`, written out. The costly part of a point (three noises).
   */
  fieldR(): void {
    const r = this.r;
    this.turnR();
    const nx = r[BX]!, ny = r[BY]!, nz = r[BZ]!;
    // JARVIS's twist: the field turned about the pole, by more the further from the equator.
    const a = r[OTWIST]! * ny;
    const c = Math.cos(a), s = Math.sin(a);
    const qx = c * nx + s * nz, qz = -s * nx + c * nz;
    const lo = ORB_FIELD.lowFreq, mid = ORB_FIELD.midFreq, fine = ORB_FIELD.fineFreq;
    r[NIN] = qx * lo; r[NIN + 1] = ny * lo; r[NIN + 2] = qz * lo + r[OT]!;
    this.noiseR();
    r[KN] = r[OAMP]! * r[NOUT]!;
    r[NIN] = qx * mid + 17.1; r[NIN + 1] = ny * mid; r[NIN + 2] = qz * mid - 1.3 * r[OT]!;
    this.noiseR();
    r[KN] = r[KN]! + r[OTURB]! * r[NOUT]!;
    // Every bump out (JARVIS) or in (the microphone): mix(field, |field| * sign(b), |b|).
    r[TMP] = r[OBIAS]!;
    if (r[TMP]! > 1) r[TMP] = 1;
    if (r[TMP]! < -1) r[TMP] = -1;
    const b = r[TMP]!;
    const field = r[KN]!;
    const mag = field < 0 ? -field : field;
    const sign = b > 0 ? 1 : b < 0 ? -1 : 0;
    r[KN] = field + (mag * sign - field) * (b < 0 ? -b : b);
    r[NIN] = nx * fine; r[NIN + 1] = ny * fine + r[OFT]!; r[NIN + 2] = nz * fine;
    this.noiseR();
    r[KN] = r[KN]! + r[OFINE]! * r[NOUT]!;
    // The microphone draws the silhouette in: by how edge-on the point is seen from the orb's own eye.
    const vx = r[VX]!, vy = r[VY]!, vz = r[VZ]!;
    const ex = -vx, ey = -vy, ez = ORB_EYE_Z - vz;
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    const nl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
    const cosine = (vx * ex + vy * ey + vz * ez) / (el * nl);
    r[TMP] = 1 - (cosine < 0 ? -cosine : cosine);
    if (r[TMP]! > 1) r[TMP] = 1;
    if (r[TMP]! > 0) r[KN] = r[KN]! - r[OPULL]! * r[TMP]! * r[TMP]!;
    r[KN] = 1 + r[KN]!;
  }

  /**
   * The place in `r[DX..DZ]`, displaced by `r[KN]` and the bands, through the camera: its pixel into
   * `px`, its clip w into `r[W]`. False when it is behind the near plane or far off the picture (it is
   * then not to be drawn to).
   */
  placeR(): boolean {
    const r = this.r;
    this.turnR();
    const nx = r[BX]!, ny = r[BY]!, nz = r[BZ]!;
    // globe.ts `distortSurface`: the bands push each latitude out; the loudness lifts the poles.
    r[TMP] = ny;
    if (r[TMP]! > 1) r[TMP] = 1;
    if (r[TMP]! < -1) r[TMP] = -1;
    const lat = Math.asin(r[TMP]!);
    const bandF = ((lat < 0 ? -lat : lat) / (Math.PI / 2)) * 8;
    let b0 = bandF | 0;
    const t = bandF - b0;
    if (b0 > 7) b0 = 7;
    if (b0 < 0) b0 = 0;
    const b1 = b0 + 1 > 7 ? 7 : b0 + 1;
    const h = r[BAND + b0]! * (1 - t) + r[BAND + b1]! * t;
    const k = r[KN]!;
    const sx = k * (1 + 0.24 * h) * r[SPHERE]!;
    const x = nx * sx, y = ny * k * (1 + 0.16 * r[RMS]!) * r[SPHERE]!, z = nz * sx;
    const qx = r[QX]!, qy = r[QY]!, qz = r[QZ]!, qw = r[QW]!;
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    const wx = x + qw * tx + (qy * tz - qz * ty), wy = y + qw * ty + (qz * tx - qx * tz), wz = z + qw * tz + (qx * ty - qy * tx);
    const w = r[M + 3]! * wx + r[M + 7]! * wy + r[M + 11]! * wz + r[M + 15]!;
    r[W] = w;
    if (w < r[NEAR]!) return false;
    const ndcX = (r[M]! * wx + r[M + 4]! * wy + r[M + 8]! * wz + r[M + 12]!) / w;
    const ndcY = (r[M + 1]! * wx + r[M + 5]! * wy + r[M + 9]! * wz + r[M + 13]!) / w;
    // Far off the picture: a line to it would be thousands of pixels of nothing.
    if (ndcX > 1.5 || ndcX < -1.5 || ndcY > 1.5 || ndcY < -1.5) return false;
    // The pixel it falls in: floors, as above.
    const fx = (ndcX * 0.5 + 0.5) * r[WIDTH]!, fy = (ndcY * 0.5 + 0.5) * r[HEIGHT]!;
    let ix = fx | 0, iy = fy | 0;
    if (ix > fx) ix--;
    if (iy > fy) iy--;
    this.px[0] = ix;
    this.px[1] = iy;
    return true;
  }
}

/* ────────────────────────── the layer ────────────────────────── */

const VERTEX = `#version 300 es
precision highp float;
in vec3 aV;
uniform vec2 uTarget;
out float vI;
void main() {
  vI = aV.z;
  // Whole pixels in, pixel centres out: a line between two centres lights exactly the pixels between them.
  gl_Position = vec4((aV.xy + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in float vI;
out vec4 o;
void main() {
  o = vec4(vI, vI, vI, vI);
}`;

/** The line program's sources, for the test that holds them to the pixel rules. */
export const NAV_LINE_PROGRAM = { vertex: VERTEX, fragment: FRAGMENT, attribs: ['aV'], uniforms: ['uTarget'] } as const;

export const NAV_LOOK = Object.freeze({
  /** The dash languages, in pixels of the picture at scale 1: a way to go, and a doubt (docs/14-IDEAS, rule 6). */
  dashOn: 4,
  dashOff: 3,
  dotOn: 1,
  dotOff: 2,
  /** The thread's light where he is, and at its oldest end. (About the palette's fifth step, and its third: a wall of tiles is bright.) */
  threadNear: 1.05,
  threadFar: 0.5,
  stop: 1.2,
  station: 1,
  /** The latch's brackets at full light: the palette's top step. */
  latch: 1.7,
  /** A bring's way to go, its target in flight, and the target's flash on arrival. */
  way: 1.1,
  target: 1.3,
  flash: 2,
  /** A sample of an arc every this many degrees, and the orb's field read at every `fieldEvery`-th of them (it is smooth; the rest is interpolated). */
  sampleDeg: 2,
  fieldEvery: 6,
  /** A stepped mark changes this many times a second, on the simulation's clock. */
  stepsPerSecond: 12
});

const SAMPLE_MAX = 1536;
const SEGMENT_MAX = 8192;
const ARC_MAX = 96;

/** Digits one to eight, three wide and five tall: a row a number, its bits the lit pixels (4 is the left). */
const DIGITS: readonly (readonly number[])[] = [
  [], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1], [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 2, 2, 2], [7, 5, 7, 5, 7]
];

/** One frame, as the renderer has it. Made once and refilled. */
export interface NavFrame extends WallFrame {
  /** The latch's clock, ms: the time its events were stamped with. */
  now: number;
}

export class NavLayer {
  /** False only for measuring: nothing is drawn, so the layer's cost is a difference. */
  enabled = true;
  /** Line segments drawn in the last frame, and how many of the thread's samples were on the picture. */
  segments = 0;
  onPicture = 0;
  readonly wall = new WallPoint();

  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  /** x, y, intensity; two vertices a segment. */
  private readonly data = new Float32Array(SEGMENT_MAX * 6);
  private n = 0;

  // The thread: its samples in the map's frame, from where he is back to the oldest place.
  private readonly sample = new Float32Array(SAMPLE_MAX * 3);
  private readonly light = new Float32Array(SAMPLE_MAX);
  private readonly stopAt = new Int32Array(NAV.threadMax + 2);
  private samples = 0;
  private stops = 0;
  private threadOn = false;

  // A run of points, projected: the thread this frame, then a bring's way to go.
  private readonly lx = new Int32Array(SAMPLE_MAX);
  private readonly ly = new Int32Array(SAMPLE_MAX);
  private readonly lok = new Uint8Array(SAMPLE_MAX);
  private readonly lk = new Float64Array(SAMPLE_MAX);
  private readonly arc = new Float32Array(ARC_MAX * 3);
  private readonly arcLight = new Float32Array(ARC_MAX);

  private readonly stationDir = new Float32Array(NAV.stations * 3);
  /** 0 empty, 1 a station, 2 a station whose place has left the map. */
  private readonly stationIs = new Uint8Array(NAV.stations);
  private latch: LatchState | null = null;
  private readonly latchDir = new Float32Array(3);
  private latchOn = false;
  private turn: NavTurn | null = null;

  /** Registers for this layer's own calls: [0] the light of the next strokes, [1] how much of everything shows. */
  private readonly reg = new Float64Array(4);
  /** The simulation's steps so far, for the marching dashes. */
  private simSteps = 0;
  private reduced = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const P = NAV_LINE_PROGRAM;
    this.program = createProgram(gl, P.vertex, P.fragment, [...P.attribs], [...P.uniforms]);
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error('COULD NOT CREATE THE NAVIGATION LAYER');
    this.vao = vao;
    this.buffer = buffer;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // Sized once to the whole array, then refilled in place.
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.program.attribs['aV']!);
    gl.vertexAttribPointer(this.program.attribs['aV']!, 3, gl.FLOAT, false, 0, 0);
    // Its own vertex array: nothing this layer enables is left on for the globe's draws.
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /* ────────────────────────── what it is told, on events ────────────────────────── */

  /**
   * The thread (workbench-nav.ts `threadPoints`): `count` places in the map's frame, three floats
   * each, oldest first, the last being where he is or is going. `on`: it is drawn at all. The arcs
   * between them are laid out here, once; the frame loop only projects them.
   */
  setThread(points: ArrayLike<number>, count: number, on: boolean): void {
    this.threadOn = on;
    this.samples = 0;
    this.stops = 0;
    if (count < 1) return;
    const out = this.sample;
    const legs = count - 1;
    let n = 0;
    const put = (x: number, y: number, z: number, light: number): void => {
      if (n >= SAMPLE_MAX) return;
      out[n * 3] = x; out[n * 3 + 1] = y; out[n * 3 + 2] = z;
      this.light[n] = light;
      n++;
    };
    // From where he is, back: the newest leg first, so that what is cut when it is too long is the oldest end.
    for (let j = count - 1; j >= 1 && n < SAMPLE_MAX; j--) {
      const ax = points[j * 3]!, ay = points[j * 3 + 1]!, az = points[j * 3 + 2]!;
      const bx = points[(j - 1) * 3]!, by = points[(j - 1) * 3 + 1]!, bz = points[(j - 1) * 3 + 2]!;
      const age = legs > 1 ? (count - 1 - j) / (legs - 1) : 0;
      const light = NAV_LOOK.threadNear + (NAV_LOOK.threadFar - NAV_LOOK.threadNear) * age;
      if (this.stops < this.stopAt.length) this.stopAt[this.stops++] = n;
      const d = Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz));
      const angle = Math.acos(d);
      const steps = Math.max(1, Math.ceil(angle / (NAV_LOOK.sampleDeg * DEG)));
      // The great circle from a to b: a and the unit vector at right angles to it toward b.
      let cx = bx - ax * d, cy = by - ay * d, cz = bz - az * d;
      let cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
      if (cl < 1e-6) {
        // The same place, or its antipode: any way round is as short. About the vertical.
        cx = az; cy = 0; cz = -ax;
        cl = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
        if (cl === 1 && cx === 0 && cz === 0) cx = 1;
      }
      cx /= cl; cy /= cl; cz /= cl;
      for (let i = 0; i < steps; i++) {
        const at = (angle * i) / steps;
        const c = Math.cos(at), s = Math.sin(at);
        put(ax * c + cx * s, ay * c + cy * s, az * c + cz * s, light);
      }
    }
    // The oldest place closes the line.
    if (this.stops < this.stopAt.length) this.stopAt[this.stops++] = n;
    put(points[0]!, points[1]!, points[2]!, legs > 0 ? NAV_LOOK.threadFar : NAV_LOOK.threadNear);
    this.samples = n;
  }

  /** The eight stations (workbench-nav.ts `NavState.stations`), and which of them are broken (`stationBroken`). */
  setStations(stations: readonly (NavStation | null)[], broken: readonly boolean[] = []): void {
    for (let i = 0; i < NAV.stations; i++) {
      const s = stations[i];
      this.stationIs[i] = s ? (broken[i] ? 2 : 1) : 0;
      if (!s) continue;
      this.stationDir[i * 3] = s.dir[0]; this.stationDir[i * 3 + 1] = s.dir[1]; this.stationDir[i * 3 + 2] = s.dir[2];
    }
  }

  /**
   * The latch, and where the latched thing is on the map (a unit vector in the map's frame; null when
   * it has no place on the wall, and then nothing is drawn for it here). Told when the latch takes
   * hold; the layer reads the state's phase each frame for the fade.
   */
  setLatch(state: LatchState | null, at: ArrayLike<number> | null): void {
    this.latch = state;
    this.latchOn = state !== null && at !== null;
    if (at) { this.latchDir[0] = at[0]!; this.latchDir[1] = at[1]!; this.latchDir[2] = at[2]!; }
  }

  /** The turn (workbench-nav.ts `NavTurn`): the one object, kept. Its `dir`, `active`, `ended` and `sinceEnd` are read each frame. */
  setTurn(turn: NavTurn | null): void { this.turn = turn; }

  /* ────────────────────────── the frame loop ────────────────────────── */

  /** Once a frame: how many steps the simulation ran (its one clock: paused, the dashes stand still). */
  update(steps: number, reduced: boolean): void {
    this.simSteps += steps;
    this.reduced = reduced;
  }

  /** A line of exactly the pixels from (x0, y0) up to, and not including, (x1, y1), at the light in `reg[0]`. Whole numbers only. */
  private seg(x0: number, y0: number, x1: number, y1: number): void {
    const n = this.n;
    if (n + 6 > this.data.length) return;
    const d = this.data;
    const light = this.reg[0]!;
    d[n] = x0; d[n + 1] = y0; d[n + 2] = light; d[n + 3] = x1; d[n + 4] = y1; d[n + 5] = light;
    this.n = n + 6;
  }

  /**
   * `count` points of `from` (the map's frame) placed on the picture into the scratch line: the orb's
   * field read at every few of them and interpolated between. Returns how many are on the picture.
   */
  private project(from: Float32Array, count: number): number {
    const wall = this.wall, r = wall.r, lk = this.lk;
    const every = NAV_LOOK.fieldEvery;
    // The field, at the control points.
    for (let i = 0; i < count; i += every) {
      r[DX] = from[i * 3]!; r[DY] = from[i * 3 + 1]!; r[DZ] = from[i * 3 + 2]!;
      wall.fieldR();
      lk[i] = r[KN]!;
    }
    const last = count - 1;
    if (last % every !== 0) {
      r[DX] = from[last * 3]!; r[DY] = from[last * 3 + 1]!; r[DZ] = from[last * 3 + 2]!;
      wall.fieldR();
      lk[last] = r[KN]!;
    }
    let seen = 0;
    for (let i = 0; i < count; i++) {
      const lo = i - (i % every);
      const hi = lo + every > last ? last : lo + every;
      const share = hi > lo ? (i - lo) / (hi - lo) : 0;
      r[KN] = lk[lo]! + (lk[hi]! - lk[lo]!) * share;
      r[DX] = from[i * 3]!; r[DY] = from[i * 3 + 1]!; r[DZ] = from[i * 3 + 2]!;
      if (wall.placeR()) { this.lx[i] = wall.px[0]!; this.ly[i] = wall.px[1]!; this.lok[i] = 1; seen++; } else this.lok[i] = 0;
    }
    return seen;
  }

  /**
   * Dashes along the scratch line's first `count` points: `on` pixels lit, `off` dark, each an exact
   * number of whole pixels, the pattern starting `phase` pixels in. The light is each point's own
   * (`lights`) times `reg[1]`. `thick`: that many pixels across.
   */
  private dash(count: number, lights: Float32Array, on: number, off: number, phase: number, thick: number): void {
    const lx = this.lx, ly = this.ly, lok = this.lok, reg = this.reg;
    const period = on + off;
    let at = ((phase % period) + period) % period;
    for (let k = 0; k < count - 1; k++) {
      if (!lok[k] || !lok[k + 1]) continue;
      const x0 = lx[k]!, y0 = ly[k]!, x1 = lx[k + 1]!, y1 = ly[k + 1]!;
      const dx = x1 - x0, dy = y1 - y0;
      const ax = dx < 0 ? -dx : dx, ay = dy < 0 ? -dy : dy;
      const wide = ax >= ay;
      const len = wide ? ax : ay;
      if (len === 0) continue;
      reg[0] = lights[k]! * reg[1]!;
      const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1;
      let t = 0;
      while (t < len) {
        const lit = at < on;
        const left = (lit ? on : period) - at;
        const run = len - t < left ? len - t : left;
        if (lit) {
          // Cut on whole pixels: exact along the way it runs, the nearest row or column across it.
          const t1 = t + run;
          // (Whole-number rounding: the product plus half the length, cut toward zero.)
          const half = len >> 1;
          const xa = wide ? x0 + sx * t : x0 + sx * (((ax * t + half) / len) | 0);
          const ya = wide ? y0 + sy * (((ay * t + half) / len) | 0) : y0 + sy * t;
          const xb = wide ? x0 + sx * t1 : x0 + sx * (((ax * t1 + half) / len) | 0);
          const yb = wide ? y0 + sy * (((ay * t1 + half) / len) | 0) : y0 + sy * t1;
          for (let w = 0; w < thick; w++) this.seg(wide ? xa : xa + w, wide ? ya + w : ya, wide ? xb : xb + w, wide ? yb + w : yb);
        }
        t += run;
        at += run;
        if (at >= period) at = 0;
      }
    }
  }

  /** A filled square of side `side` with its lower-left corner at (x, y), at the light in `reg[0]`. */
  private block(x: number, y: number, side: number): void {
    for (let row = 0; row < side; row++) this.seg(x, y + row, x + side, y + row);
  }

  /** A diamond round (x, y) of radius `r` pixels; `dotted`: one pixel in three (a doubt). */
  private diamond(x: number, y: number, r: number, dotted: boolean): void {
    if (!dotted) {
      this.seg(x - r, y, x, y + r); this.seg(x, y + r, x + r, y); this.seg(x + r, y, x, y - r); this.seg(x, y - r, x - r, y);
      return;
    }
    const step = NAV_LOOK.dotOn + NAV_LOOK.dotOff;
    for (let i = 0; i < r; i += step) {
      this.seg(x - r + i, y + i, x - r + i + 1, y + i + 1);
      this.seg(x + i, y + r - i, x + i + 1, y + r - i - 1);
      this.seg(x + r - i, y - i, x + r - i - 1, y - i - 1);
      this.seg(x - i, y - r + i, x - i - 1, y - r + i + 1);
    }
  }

  /** A digit, one to eight, its lower-left corner at (x, y), each of its pixels `k` picture pixels. */
  private digit(n: number, x: number, y: number, k: number): void {
    const rows = DIGITS[n];
    if (!rows) return;
    for (let row = 0; row < rows.length; row++) {
      const bits = rows[row]!;
      for (let col = 0; col < 3; col++) {
        if (bits & (4 >> col)) this.block(x + col * k, y + (rows.length - 1 - row) * k, k);
      }
    }
  }

  /** Four corners round (x, y): half the side `half`, each arm `arm` pixels, `thick` across. */
  private brackets(x: number, y: number, half: number, arm: number, thick: number): void {
    for (let w = 0; w < thick; w++) {
      const a = half - w;
      this.seg(x - a, y + a, x - a + arm, y + a); this.seg(x - a, y + a - arm + 1, x - a, y + a + 1);
      this.seg(x + a - arm + 1, y + a, x + a + 1, y + a); this.seg(x + a, y + a - arm + 1, x + a, y + a + 1);
      this.seg(x - a, y - a, x - a + arm, y - a); this.seg(x - a, y - a, x - a, y - a + arm);
      this.seg(x + a - arm + 1, y - a, x + a + 1, y - a); this.seg(x + a, y - a, x + a, y - a + arm);
    }
  }

  /** A target round (x, y): a square outline and a tick out from the middle of each side. */
  private target(x: number, y: number, half: number, thick: number): void {
    for (let w = 0; w < thick; w++) {
      const a = half - w;
      this.seg(x - a, y - a, x + a, y - a); this.seg(x + a, y - a, x + a, y + a); this.seg(x + a, y + a, x - a, y + a); this.seg(x - a, y + a, x - a, y - a);
    }
    const tick = half >> 1;
    for (let w = 0; w < thick; w++) {
      this.seg(x - half - tick, y + w, x - half, y + w); this.seg(x + half + 1, y + w, x + half + tick + 1, y + w);
      this.seg(x + w, y - half - tick, x + w, y - half); this.seg(x + w, y + half + 1, x + w, y + half + tick + 1);
    }
  }

  /** A place of the map (`at`, three floats from `o`) on the picture, the orb's field read there: true when it is on it, its pixel in `wall.px`. */
  private place(at: ArrayLike<number>, o: number): boolean {
    const wall = this.wall, r = wall.r;
    r[DX] = at[o]!; r[DY] = at[o + 1]!; r[DZ] = at[o + 2]!;
    wall.fieldR();
    return wall.placeR();
  }

  /**
   * Draw the layer into the intensity target, which is bound and blending additively (the intensity
   * pass's own state: it is left exactly as it was found).
   */
  draw(f: NavFrame): void {
    this.n = 0;
    this.segments = 0;
    this.onPicture = 0;
    if (!this.enabled) return;
    const pose = f.pose;
    // The marks belong to the inside: they arrive with it.
    const show = pose.insideMix;
    if (show <= 0.01) return;
    const reg = this.reg;
    reg[1] = show;
    // One of this layer's pixels is `k` of the picture's, as a card's is (workbench-cards.ts `cardScale`).
    let k = (((f.width < f.height ? f.width : f.height) + 270) / 540) | 0;
    if (k < 1) k = 1;
    const wall = this.wall;
    wall.frame(f);
    // One step of a stepped mark is ten of the simulation's.
    const tick = this.reduced ? 0 : ((this.simSteps * WB_STEP_MS * NAV_LOOK.stepsPerSecond) / 1000) | 0;

    /* ── the thread ── */
    if (this.threadOn && this.samples > 1) {
      this.onPicture = this.project(this.sample, this.samples);
      // The pattern moves away from where he is, a pixel a step: the way back.
      this.dash(this.samples, this.light, NAV_LOOK.dashOn * k, NAV_LOOK.dashOff * k, -tick * k, k);
      reg[0] = NAV_LOOK.stop * show;
      for (let s = 0; s < this.stops; s++) {
        const i = this.stopAt[s]!;
        if (i < this.samples && this.lok[i]) this.block(this.lx[i]! - k, this.ly[i]! - k, 3 * k);
      }
    }

    /* ── stations ── */
    for (let s = 0; s < NAV.stations; s++) {
      const is = this.stationIs[s]!;
      if (!is || !this.place(this.stationDir, s * 3)) continue;
      const x = wall.px[0]!, y = wall.px[1]!;
      reg[0] = NAV_LOOK.station * show;
      for (let w = 0; w < k; w++) this.diamond(x, y, 6 * k - w, is === 2);
      this.digit(s + 1, x + 8 * k, y - 2 * k, k);
    }

    /* ── the latch ── */
    const latch = this.latch;
    if (latch && this.latchOn && latch.phase !== 'idle' && latch.from === 'ray' && latch.subject !== null) {
      // workbench-latch.ts `latchLevel`, written out: whole brightness steps, one lost every twelfth of a second once released.
      reg[2] = 1;
      if (latch.phase === 'released') {
        const gone = (((f.now - latch.since) / LATCH.fadeStepMs) | 0) + 1;
        if (gone >= LATCH.fadeSteps) reg[2] = 0; else reg[2] = 1 - gone / LATCH.fadeSteps;
      }
      if (reg[2]! > 0 && this.place(this.latchDir, 0)) {
        reg[0] = NAV_LOOK.latch * reg[2]! * show;
        this.brackets(wall.px[0]!, wall.px[1]!, 11 * k, 5 * k, k);
      }
    }

    /* ── a bring ── */
    const turn = this.turn;
    if (turn && turn.marked) {
      if (turn.active) this.way(turn, tick, k);
      if (this.place(turn.dir, 0)) {
        reg[0] = (turn.active ? NAV_LOOK.target : turn.sinceEnd < NAV.flashMs ? NAV_LOOK.flash : NAV_LOOK.target) * show;
        this.target(wall.px[0]!, wall.px[1]!, 8 * k, k);
      }
    }

    this.flush(f.width, f.height);
  }

  /** The way a turn in flight is going: along the wall from the middle of the view to its destination, the dashes marching toward it. */
  private way(turn: NavTurn, tick: number, k: number): void {
    const r = this.wall.r;
    // What is in the middle of the view, in the map's frame: the front, turned back by the orientation, the inside's flip undone.
    const fz = this.wall.r[MIRROR]! < 0 ? -1 : 1;
    const qx = -r[QX]!, qy = -r[QY]!, qz = -r[QZ]!, qw = r[QW]!;
    const tx = 2 * (qy * fz), ty = 2 * (-qx * fz);
    const ax = (qw * tx + (-qz * ty)) * (r[MIRROR]! < 0 ? -1 : 1), ay = qw * ty + qz * tx, az = fz + (qx * ty - qy * tx);
    const bx = turn.dir[0]!, by = turn.dir[1]!, bz = turn.dir[2]!;
    this.reg[3] = ax * bx + ay * by + az * bz;
    if (this.reg[3]! > 1) this.reg[3] = 1;
    if (this.reg[3]! < -1) this.reg[3] = -1;
    const d = this.reg[3]!;
    const angle = Math.acos(d);
    let cx = bx - ax * d, cy = by - ay * d, cz = bz - az * d;
    const cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (cl < 1e-6) return;
    cx /= cl; cy /= cl; cz /= cl;
    const wanted = ((angle / (NAV_LOOK.sampleDeg * DEG)) | 0) + 2;
    const count = wanted > ARC_MAX ? ARC_MAX : wanted;
    const arc = this.arc;
    for (let i = 0; i < count; i++) {
      const at = (angle * i) / (count - 1);
      const c = Math.cos(at), s = Math.sin(at);
      arc[i * 3] = ax * c + cx * s; arc[i * 3 + 1] = ay * c + cy * s; arc[i * 3 + 2] = az * c + cz * s;
      this.arcLight[i] = NAV_LOOK.way;
    }
    this.project(arc, count);
    // Toward the destination: the pattern moves away from the middle of the view.
    this.dash(count, this.arcLight, NAV_LOOK.dashOn * k, NAV_LOOK.dashOff * k, -tick * k, k);
  }

  private flush(width: number, height: number): void {
    const n = this.n;
    this.segments = n / 6;
    if (n <= 0) return;
    const gl = this.gl;
    // Light, added to what is there: the intensity pass's own blending, set again in case a layer before this one left it otherwise.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.program.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, n);
    gl.uniform2f(this.program.uniforms['uTarget']!, width, height);
    gl.drawArrays(gl.LINES, 0, n / 3);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.buffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program.program);
  }
}
