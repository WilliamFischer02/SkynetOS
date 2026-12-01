import type { HandSide } from '@shared/hand-frame.js';
import type { CameraPose } from '@shared/workbench-camera.js';
import { M, MOTION_CELLS, MOTION_RIPPLES, WB_FEEL, type PresenceState, type WorkbenchMotion } from '@shared/workbench-motion.js';
import { MARK, type MarkWriter } from './workbench-marks.js';

/**
 * The presence layer (docs/14-WORKBENCH.md § Presence): the drawing of the behavioural animation
 * engine (packages/shared/workbench-motion.ts). It turns the engine's state, this frame, into marks
 * on the globe: the reticle that leans and tightens, the cell that swells and its neighbours that
 * yield, the ripple of a tap, the grip and its tension, the hand's own strokes, the fist's ring, and
 * the glyph that says what the hands are when no hand has the ray.
 *
 * PIXEL RULES. Nothing here chooses a colour or a pixel. Every mark is a GL_LINES segment between two
 * points ON the sphere, in the body's frame, with a weight (an intensity); the globe's own shader
 * turns, flips and displaces them with the grid, and the post pass dithers the sum onto the six blues
 * at whole pixels (post.ts). So a mark can be dim, and it can be broken into dashes, and it can never
 * be blurred, feathered or an off-palette colour. A census of the captured stills holds that
 * (tools/workbench-probe.mjs presence).
 *
 * Shapes are laid out on the SCREEN (in units of half the canvas's shorter side, so a ring is round
 * on any display) and each vertex is then dropped onto the wall along the eye's ray: they face the
 * viewer wherever the globe has been turned to, and still lie on its surface.
 *
 * ALLOCATES NOTHING, and that shapes how it is written. In V8 a number handed to a function that
 * was not inlined, or returned from one, is put in a box on the heap: sixteen bytes each, a few
 * kilobytes a frame for a drawing made of calls like `arc(cx, cy, ra, rb, ...)`. So the shapes here
 * take their NUMBERS from one scratch array (`g`, by the names below) and only whole numbers and
 * flags as arguments. It reads a little like setting registers; it is why 60,000 frames leave the
 * heap where it was (test/workbench-motion.test.ts).
 */

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

export const PRESENCE = Object.freeze({
  /** The reticle's radius at rest, in half short sides: 19 px on a 1080 display. */
  reticle: 0.035,
  /** How far a finger's stroke starts from the centre, and how long it is when the finger is straight. */
  fingerFrom: 0.058,
  fingerLong: 0.07,
  /** The fist's ring. */
  dwellRadius: 0.085,
  /** Where the glyph sits when no hand has the ray: below the middle of the view. */
  homeY: -0.62,
  /** The second hand is drawn in the same strokes as a hand that is seen, at this share of their light. */
  otherDim: 0.62,
  /** How much the swollen cell grows and leans toward the ray, and how much its neighbours give way. */
  swell: 0.07,
  lean: 0.09,
  yieldBy: 0.055,
  /** Below this trust the hand's strokes are drawn broken. */
  brokenBelow: 0.75
});

/** What the layer needs to know of this frame that the engine does not hold. */
export interface PresenceFrame {
  pose: CameraPose;
  /** The globe's whole orientation, body to world: x, y, z, w. */
  quat: Float64Array;
  /** show (0..1: how far inside the eye is), the ray's lat and lon, the hovered pin's lat, lon and place on the canvas (NDC x, y). */
  n: Float64Array;
  state: PresenceState;
  side: HandSide;
  /** The ray meets the sphere. */
  hit: boolean;
  /** Something is under the ray, and whether it is the selected one (which has its own rings). */
  hover: boolean;
  hoverSelected: boolean;
  /** What is under the ray is a CARD in orbit, not a place on the wall: the orbit layer draws its outline, and no ring is put on the wall behind it. */
  hoverCard: boolean;
  /** Which hand the second one is. */
  otherSide: HandSide;
  reducedMotion: boolean;
}

/** The numbers of a `PresenceFrame`, by their place in `n`. */
export const PF = Object.freeze({ SHOW: 0, LAT: 1, LON: 2, HOVER_LAT: 3, HOVER_LON: 4, HOVER_X: 5, HOVER_Y: 6, SIZE: 7 });

export function createPresenceFrame(pose: CameraPose): PresenceFrame {
  return { pose, quat: new Float64Array([0, 0, 0, 1]), n: new Float64Array(PF.SIZE), state: 'switch-off', side: 'unknown', hit: false, hover: false, hoverSelected: false, hoverCard: false, otherSide: 'unknown', reducedMotion: false };
}

/** The strokes of a right hand seen from behind, degrees from straight up: index, middle, ring, little; and the thumb, open and closed. */
const FINGER_DEG = new Float64Array([-33, -11, 11, 33]);
const THUMB_OPEN_DEG = -98;
const THUMB_SHUT_DEG = -52;

// The scratch every shape reads its numbers from.
const X0 = 0, Y0 = 1, X1 = 2, Y1 = 3;           // a line's ends, NDC
const CX = 4, CY = 5;                           // a centre, NDC
const RA = 6, RB = 7, ROT = 8, A0 = 9, A1 = 10; // an ellipse's semi-axes (half short sides), its turn, and the arc's two angles
const W = 11;                                   // the weight
const DEGREES = 12, R0 = 13, R1 = 14;           // a stroke: degrees from straight up, and from how far to how far
const NX = 15, NY = 16;                         // the point being dropped onto the wall
const G_SIZE = 17;

export class PresenceLayer {
  private readonly g = new Float64Array(G_SIZE);
  private readonly conj = new Float64Array(4);
  private readonly a = new Float64Array(3);
  private readonly b = new Float64Array(3);
  /** One half short side in NDC, each way: a screen circle of radius r is (r k[0], r k[1]). */
  private readonly k = new Float64Array(2);
  private pose: CameraPose | null = null;
  private m: MarkWriter | null = null;
  private shown: Float64Array | null = null;
  /** Segments written by the last `write`: for the budget's readout. */
  segments = 0;

  /**
   * The body-frame unit vector under the canvas point g[NX], g[NY] (NDC), into `out`.
   *
   * It is workbench-camera.ts's `sphereHit` (the eye's ray through the point, met with the sphere: the
   * near face from outside, the wall ahead from inside, the nearest point of the sphere when the ray
   * misses) and then the globe's turn undone, written out here as arithmetic: it runs for every vertex
   * of every mark, and through those functions each call would box its numbers. Held to them, point
   * for point, by test/workbench-motion.test.ts.
   */
  private drop(out: Float64Array): void {
    const pose = this.pose!;
    const v = pose.view;
    // The ray: the camera's axes are the rows of the view matrix's rotation.
    const rx = this.g[NX]! / pose.fx, ry = this.g[NY]! / pose.fy;
    let dx = v[0]! * rx + v[1]! * ry - v[2]!;
    let dy = v[4]! * rx + v[5]! * ry - v[6]!;
    let dz = v[8]! * rx + v[9]! * ry - v[10]!;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    const ox = pose.eye[0]!, oy = pose.eye[1]!, oz = pose.eye[2]!;
    const radius = pose.sphere;
    const along = ox * dx + oy * dy + oz * dz;
    const c = ox * ox + oy * oy + oz * oz - radius * radius;
    const disc = along * along - c;
    let wx: number, wy: number, wz: number;
    if (disc < 0) {
      // Past the limb: the closest the ray comes, pushed out to the surface.
      wx = ox - dx * along; wy = oy - dy * along; wz = oz - dz * along;
    } else {
      const root = Math.sqrt(disc);
      const t = c > 0 ? -along - root : -along + root;
      if (t < 0) { wx = 0; wy = 0; wz = -radius; } else { wx = ox + dx * t; wy = oy + dy * t; wz = oz + dz * t; }
    }
    // Body from world: the conjugate of the globe's orientation.
    const q = this.conj;
    const qx = q[0]!, qy = q[1]!, qz = q[2]!, qw = q[3]!;
    const tx = 2 * (qy * wz - qz * wy), ty = 2 * (qz * wx - qx * wz), tz = 2 * (qx * wy - qy * wx);
    const bx = wx + qw * tx + (qy * tz - qz * ty);
    const by = wy + qw * ty + (qz * tx - qx * tz);
    const bz = wz + qw * tz + (qx * ty - qy * tx);
    const l = Math.sqrt(bx * bx + by * by + bz * bz) || 1;
    // Inside, the surface is drawn with its longitude flipped (workbench-camera.ts `mirror`): so is a mark's place.
    out[0] = (bx / l) * pose.mirror; out[1] = by / l; out[2] = bz / l;
  }

  /** For a test: the body-frame unit vector under the canvas point (nx, ny) for this pose and orientation. */
  dropAt(pose: CameraPose, quat: ArrayLike<number>, nx: number, ny: number, out: Float64Array): Float64Array {
    this.pose = pose;
    this.conj[0] = -quat[0]!; this.conj[1] = -quat[1]!; this.conj[2] = -quat[2]!; this.conj[3] = quat[3]!;
    this.g[NX] = nx; this.g[NY] = ny;
    this.drop(out);
    this.pose = null;
    return out;
  }

  /** One segment from `a` to `b`, weight g[W]; then `b` becomes `a`. False when the marks are full. */
  private join(draw: boolean): boolean {
    const m = this.m!;
    const a = this.a, b = this.b;
    let ok = true;
    if (draw) {
      const o = m.data;
      if (m.n + 8 > o.length) ok = false;
      else {
        const w = this.g[W]!;
        let n = m.n;
        o[n++] = a[0]!; o[n++] = a[1]!; o[n++] = a[2]!; o[n++] = w;
        o[n++] = b[0]!; o[n++] = b[1]!; o[n++] = b[2]!; o[n++] = w;
        m.n = n;
      }
    }
    a[0] = b[0]!; a[1] = b[1]!; a[2] = b[2]!;
    return ok;
  }

  /** A straight line on the screen from g[X0], g[Y0] to g[X1], g[Y1], in `n` pieces so it follows the wall. */
  private line(n: number): void {
    const g = this.g;
    g[NX] = g[X0]!; g[NY] = g[Y0]!;
    this.drop(this.a);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      g[NX] = g[X0]! + (g[X1]! - g[X0]!) * t; g[NY] = g[Y0]! + (g[Y1]! - g[Y0]!) * t;
      this.drop(this.b);
      if (!this.join(true)) return;
    }
  }

  /**
   * An arc of an ellipse on the screen: centre g[CX], g[CY]; semi-axes g[RA] along g[ROT] and g[RB]
   * across it; from angle g[A0] to g[A1], in `n` pieces. `dash`: only every other piece is drawn.
   */
  private arc(n: number, dash: boolean): void {
    const g = this.g;
    const cr = Math.cos(g[ROT]!), sr = Math.sin(g[ROT]!);
    for (let i = 0; i <= n; i++) {
      const t = g[A0]! + ((g[A1]! - g[A0]!) * i) / n;
      const ex = Math.cos(t) * g[RA]!, ey = Math.sin(t) * g[RB]!;
      g[NX] = g[CX]! + (ex * cr - ey * sr) * this.k[0]!; g[NY] = g[CY]! + (ex * sr + ey * cr) * this.k[1]!;
      this.drop(this.b);
      if (i === 0) { this.a[0] = this.b[0]!; this.a[1] = this.b[1]!; this.a[2] = this.b[2]!; continue; }
      if (!this.join(!(dash && i % 2 === 0))) return;
    }
  }

  /** A whole ring: centre g[CX], g[CY], radius g[RA] (set g[RB] to it), weight g[W]. */
  private ring(n: number, dash: boolean): void {
    const g = this.g;
    g[RB] = g[RA]!; g[ROT] = 0; g[A0] = 0; g[A1] = TAU;
    this.arc(n, dash);
  }

  /** A stroke out from g[CX], g[CY] at g[DEGREES] from straight up, from g[R0] to g[R1]. Broken: the middle third is left out. */
  private stroke(broken: boolean): void {
    const g = this.g;
    const dx = Math.sin(g[DEGREES]! * DEG) * this.k[0]!, dy = Math.cos(g[DEGREES]! * DEG) * this.k[1]!;
    const r0 = g[R0]!, r1 = g[R1]!;
    g[X0] = g[CX]! + dx * r0; g[Y0] = g[CY]! + dy * r0;
    if (!broken) { g[X1] = g[CX]! + dx * r1; g[Y1] = g[CY]! + dy * r1; this.line(2); return; }
    const third = (r1 - r0) / 3;
    g[X1] = g[CX]! + dx * (r0 + third); g[Y1] = g[CY]! + dy * (r0 + third);
    this.line(1);
    g[X0] = g[CX]! + dx * (r1 - third); g[Y0] = g[CY]! + dy * (r1 - third);
    g[X1] = g[CX]! + dx * r1; g[Y1] = g[CY]! + dy * r1;
    this.line(1);
  }

  /**
   * A hand, as a few strokes round g[CX], g[CY], weight g[W]: four fingers as long as each is extended, and a
   * thumb that closes on them. `base` is where its five fingers are in the engine's state: `M.F` the hand
   * that has the ray (or is seen), `M.OF` the second hand.
   */
  private handMark(left: boolean, broken: boolean, base: number = M.F): void {
    const g = this.g;
    const s = this.shown!;
    const flip = left ? -1 : 1;
    for (let i = 0; i < 4; i++) {
      const out = s[base + i]!;
      const ext = out < 0 ? 0 : out > 1.2 ? 1.2 : out;
      g[DEGREES] = FINGER_DEG[i]! * flip; g[R0] = PRESENCE.fingerFrom; g[R1] = PRESENCE.fingerFrom + PRESENCE.fingerLong * (0.22 + 0.78 * ext);
      this.stroke(broken);
    }
    const gap = s[base + 4]! < 0 ? 0 : s[base + 4]! > 1 ? 1 : s[base + 4]!;
    g[DEGREES] = (THUMB_SHUT_DEG + (THUMB_OPEN_DEG - THUMB_SHUT_DEG) * gap) * flip;
    g[R0] = PRESENCE.fingerFrom * 0.9; g[R1] = PRESENCE.fingerFrom * 0.9 + PRESENCE.fingerLong * 0.62;
    this.stroke(broken);
  }

  /** The cell at slot `i` of the engine's field, by `kind`: 0 itself (swollen, leaning to the ray), 1..4 its north, south, east and west neighbours (giving way). */
  private cell(i: number, kind: number, f: PresenceFrame): void {
    const m = this.m!;
    const s = this.shown!;
    const o = M.CELLS + i * M.CELL_STRIDE;
    const p = m.p;
    const cLat = s[o]!, cLon = s[o + 1]!;
    const show = f.n[PF.SHOW]!;
    if (kind === 0) {
      const e = s[o + 2]!;
      // Toward the hand: by a share of how far the ray is from the cell's middle.
      let dLon = f.n[PF.LON]! - (cLon + 7.5);
      if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
      const dLat = f.n[PF.LAT]! - (cLat + 7.5);
      const near = f.hit && Math.abs(dLat) < 16 && Math.abs(dLon) < 16;
      p[0] = cLat; p[1] = cLon; p[2] = 15; p[3] = 1 + PRESENCE.swell * e;
      p[4] = near ? dLat * PRESENCE.lean * e : 0; p[5] = near ? dLon * PRESENCE.lean * e : 0;
      p[6] = MARK.cellWeight * show * (e * 1.3 < 1 ? e * 1.3 : 1);
      m.cellP();
      return;
    }
    const e = s[o + 2]! > 1.2 ? 1.2 : s[o + 2]!;
    const give = 15 * PRESENCE.yieldBy * e;
    const lat = kind === 1 ? cLat + 15 : kind === 2 ? cLat - 15 : cLat;
    if (lat >= 90 || lat < -90) return;
    p[0] = lat; p[1] = kind === 3 ? cLon + 15 : kind === 4 ? cLon - 15 : cLon; p[2] = 15; p[3] = 1 - PRESENCE.yieldBy * e;
    p[4] = kind === 1 ? give : kind === 2 ? -give : 0; p[5] = kind === 3 ? give : kind === 4 ? -give : 0;
    p[6] = MARK.cellWeight * 0.5 * show * (e < 1 ? e : 1);
    m.cellP();
  }

  /**
   * Everything the engine has to show, this frame, into the marks: the surface's share, then the pointer's
   * (workbench-marks.ts: three layers). The controller calls the two halves itself, with the selection's
   * rings written between them.
   */
  write(m: MarkWriter, motion: WorkbenchMotion, f: PresenceFrame): void {
    this.writeSurface(m, motion, f);
    m.cutB = m.n;
    this.writeTop(m, motion, f);
  }

  /** ON THE WALL: the cell field (under the tiles; `m.cutA` is set after it), then the ripples and the ring round what the ray is on. */
  writeSurface(m: MarkWriter, motion: WorkbenchMotion, f: PresenceFrame): void {
    this.segments = 0;
    this.part(m, motion, f, 0);
  }

  /** OVER EVERYTHING: the reticle, the grip, the tension, the hands' strokes, the fist's ring, the glyph. */
  writeTop(m: MarkWriter, motion: WorkbenchMotion, f: PresenceFrame): void {
    this.part(m, motion, f, 1);
  }

  private part(m: MarkWriter, motion: WorkbenchMotion, f: PresenceFrame, top: number): void {
    const before = m.n;
    const show = f.n[PF.SHOW]!;
    if (show <= 0.01) { if (top === 0) m.cutA = m.n; return; }
    const pose = f.pose;
    const s = motion.shown;
    const g = this.g;
    this.pose = pose;
    this.m = m;
    this.shown = s;
    this.conj[0] = -f.quat[0]!; this.conj[1] = -f.quat[1]!; this.conj[2] = -f.quat[2]!; this.conj[3] = f.quat[3]!;
    this.k[0] = pose.aspect >= 1 ? 1 / pose.aspect : 1;
    this.k[1] = pose.aspect >= 1 ? 1 : pose.aspect;
    const kx = this.k[0]!, ky = this.k[1]!;
    const alive = s[M.ALIVE]!;
    const hand = s[M.HAND]!;
    const trust = s[M.TRUST]! < 0 ? 0 : s[M.TRUST]! > 1 ? 1 : s[M.TRUST]!;
    const broken = trust < PRESENCE.brokenBelow;
    const left = f.side === 'left';
    // A hand's marks dim with the tracking's confidence; the mouse's ray is always sure.
    const sure = 1 - hand * (1 - (0.4 + 0.6 * trust));
    const R = PRESENCE.reticle;

    if (top === 0) {
    // ── the cell field: the one under the ray swells toward it, the ones round it give way ───────
    let strongest = -1;
    let most = 0.2;
    for (let i = 0; i < MOTION_CELLS; i++) {
      const o = M.CELLS + i * M.CELL_STRIDE;
      if (s[o + 4]! < 0.5 || s[o + 2]! <= 0.01) continue;
      this.cell(i, 0, f);
      if (s[o + 2]! > most) { most = s[o + 2]!; strongest = i; }
    }
    if (strongest >= 0) for (let kind = 1; kind <= 4; kind++) this.cell(strongest, kind, f);
    // The grid's own marks end here: what follows is over the tiles.
    m.cutA = m.n;

    // ── the ripples: rings that run out across the grid from where a tap landed ──────────────────
    for (let i = 0; i < MOTION_RIPPLES; i++) {
      const o = M.RIPPLES + i * M.RIPPLE_STRIDE;
      const age = s[o + 3]!;
      if (age < 0) continue;
      const life = age / WB_FEEL.rippleMs;
      const fade = (1 - life) * (1 - life) * s[o + 4]! * show;
      // Reduced motion: it does not travel; a ring marks the place and fades.
      const r = f.reducedMotion ? 6 : 2.5 + (WB_FEEL.rippleDegPerS * age) / 1000;
      const p = m.p;
      p[0] = s[o]!; p[1] = s[o + 1]!; p[2] = s[o + 2]!; p[3] = r; p[4] = 1.25 * fade;
      m.ringP(44);
      if (!f.reducedMotion && r > 9) { p[3] = r * 0.6; p[4] = 0.55 * fade; m.ringP(32); }
    }

    // ── a pin under the ray: its ring swells out (and a little past) as the ray arrives. A card has its own outline. ──
    const over = s[M.HOVER]!;
    if (alive > 0.01 && f.hover && !f.hoverCard && !f.hoverSelected && over > 0.02) {
      const p = m.p;
      p[0] = f.n[PF.HOVER_LAT]!; p[1] = f.n[PF.HOVER_LON]!; p[2] = MARK.hoverDeg * (0.55 + 0.45 * over); p[3] = MARK.hoverWeight * show * (over < 1 ? over : 1);
      m.pinRingP();
    }
    this.segments += (m.n - before) / 8;
    this.m = null;
    this.pose = null;
    this.shown = null;
    return;
    }

    // ── the reticle: head and tail are its two ends ──────────────────────────────────────────────
    const kickX = s[M.KX]! * kx, kickY = s[M.KY]! * ky;
    let cx = (s[M.HX]! + s[M.TX]!) / 2 + kickX, cy = (s[M.HY]! + s[M.TY]!) / 2 + kickY;
    // In half short sides: how far the tail trails, and which way.
    const lagX = (s[M.HX]! - s[M.TX]!) / kx, lagY = (s[M.HY]! - s[M.TY]!) / ky;
    const lag = Math.sqrt(lagX * lagX + lagY * lagY);
    const grip = s[M.GRIP]!;
    const breath = motion.breath;
    if (alive > 0.01) {
      const pull = s[M.PULL]!;
      if (f.hover && pull > 0.01) { cx += (f.n[PF.HOVER_X]! - cx) * 0.75 * pull; cy += (f.n[PF.HOVER_Y]! - cy) * 0.75 * pull; }
      const base = R * (s[M.R]! > 0.25 ? s[M.R]! : 0.25) * (1 + 0.12 * breath) * (1 + 0.2 * s[M.FLASH]!) * (1 - 0.22 * grip);
      // Stretched along the movement by half the lag, and narrowed across it, so it keeps its area.
      const ra = base + lag * 0.5;
      const w = MARK.reticleWeight * show * alive * sure * (1 + 0.25 * breath);
      g[CX] = cx; g[CY] = cy; g[RA] = ra; g[RB] = (base * base) / ra; g[ROT] = lag > 1e-5 ? Math.atan2(lagY, lagX) : 0; g[W] = w;
      if (grip > 0.03) {
        // Taking hold: the ring opens into four brackets that close in on the point.
        const span = (Math.PI / 4) * (1 - 0.5 * (grip < 1 ? grip : 1));
        const gg = grip > 1.3 ? 1.3 : grip;
        const r0 = R * (2.6 - 1.15 * gg), r1 = R * (3.5 - 1.15 * gg);
        for (let q = 0; q < 4; q++) {
          const mid = Math.PI / 4 + (q * Math.PI) / 2;
          g[W] = w; g[A0] = mid - span; g[A1] = mid + span;
          this.arc(4, false);
          g[X0] = cx + Math.cos(mid) * r0 * kx; g[Y0] = cy + Math.sin(mid) * r0 * ky;
          g[X1] = cx + Math.cos(mid) * r1 * kx; g[Y1] = cy + Math.sin(mid) * r1 * ky;
          g[W] = w * (grip * 1.5 < 1 ? grip * 1.5 : 1);
          this.line(1);
        }
      } else {
        g[A0] = 0; g[A1] = TAU;
        this.arc(20, false);
      }
    }

    // ── the tension: streaks behind the grip, along the drag, as long as it is fast ──────────────
    const tx = s[M.TENX]!, ty = s[M.TENY]!;
    const ten = Math.sqrt((tx / kx) * (tx / kx) + (ty / ky) * (ty / ky));
    if (ten > 0.004 && alive > 0.01) {
      const ux = tx / kx / ten, uy = ty / ky / ten;
      g[W] = MARK.reticleWeight * 0.8 * show * sure * (ten / 0.08 < 1 ? ten / 0.08 : 1);
      for (let n = -1; n <= 1; n++) {
        const ox = -uy * n * R * 0.9, oy = ux * n * R * 0.9;
        const from = R * 1.3, to = from + ten * (n === 0 ? 1 : 0.62);
        g[X0] = cx + (ox - ux * from) * kx; g[Y0] = cy + (oy - uy * from) * ky;
        g[X1] = cx + (ox - ux * to) * kx; g[Y1] = cy + (oy - uy * to) * ky;
        this.line(3);
      }
    }

    // ── the hand's own presence: a few strokes, dim and broken when the system is unsure ─────────
    if (hand > 0.02) {
      g[CX] = cx; g[CY] = cy; g[W] = MARK.reticleWeight * 0.85 * show * hand * (0.35 + 0.65 * trust);
      this.handMark(left, broken);
    }
    const seen = s[M.SEEN]!;
    if (seen > 0.02) {
      // Not engaged: a dashed ring where the hand is, and its strokes, faint. It has no ray.
      g[CX] = s[M.SX]!; g[CY] = s[M.SY]!; g[RA] = R; g[W] = MARK.reticleWeight * 0.42 * show * seen * (0.4 + 0.6 * trust);
      this.ring(16, true);
      this.handMark(left, broken);
    }

    // ── the second hand: where it is, in the same strokes, dimmer. It has no ray and no ring of its own. ──
    const other = s[M.OTHER]!;
    if (other > 0.02) {
      const sureO = s[M.OTRUST]! < 0 ? 0 : s[M.OTRUST]! > 1 ? 1 : s[M.OTRUST]!;
      g[CX] = s[M.OX]!; g[CY] = s[M.OY]!; g[W] = MARK.reticleWeight * 0.42 * PRESENCE.otherDim * show * other * (0.4 + 0.6 * sureO);
      this.handMark(f.otherSide === 'left', sureO < PRESENCE.brokenBelow, M.OF);
    }

    // ── the fist's ring: a faint track, and the dwell filling it from the top ────────────────────
    const dwell = s[M.DWELL]!;
    if (dwell > 0.005 && alive > 0.01) {
      g[CX] = cx; g[CY] = cy; g[RA] = PRESENCE.dwellRadius; g[W] = 0.22 * show * sure;
      this.ring(24, true);
      g[A0] = Math.PI / 2; g[A1] = Math.PI / 2 - TAU * dwell; g[W] = (1.05 + 0.6 * s[M.FLASH]!) * show * sure;
      const n = Math.ceil(36 * dwell);
      this.arc(n < 2 ? 2 : n, false);
    }

    // ── no hand has the ray: one glyph, below the middle of the view, says what the hands are ────
    const home = (1 - hand) * (1 - seen);
    if (home > 0.02) {
      const gy = PRESENCE.homeY * ky;
      const r = R * 0.9;
      const w = show * home;
      const state = f.state;
      if (state === 'switch-off') {
        // Switched off: a closed bar. Nothing is looking.
        g[X0] = -r * 1.6 * kx; g[Y0] = gy; g[X1] = r * 1.6 * kx; g[Y1] = gy; g[W] = 0.4 * w;
        this.line(2);
      } else if (state === 'starting') {
        // Coming up: three ticks.
        g[W] = 0.45 * w;
        for (let n = -1; n <= 1; n++) { g[X0] = n * r * 1.1 * kx; g[Y0] = gy - r * 0.5 * ky; g[X1] = n * r * 1.1 * kx; g[Y1] = gy + r * 0.5 * ky; this.line(1); }
      } else if (state === 'camera-off') {
        // Shown broken: the ring, struck through.
        g[CX] = 0; g[CY] = gy; g[RA] = r; g[W] = 0.45 * w;
        this.ring(16, false);
        g[X0] = -r * 1.5 * kx; g[Y0] = gy - r * 1.5 * ky; g[X1] = r * 1.5 * kx; g[Y1] = gy + r * 1.5 * ky; g[W] = 0.6 * w;
        this.line(2);
      } else if (state === 'no-feed') {
        // Up, and nothing arriving: the ring in pieces.
        g[CX] = 0; g[CY] = gy; g[RA] = r; g[RB] = r; g[ROT] = 0; g[W] = 0.45 * w;
        for (let q = 0; q < 4; q++) { g[A0] = (q * Math.PI) / 2 + 0.35; g[A1] = ((q + 1) * Math.PI) / 2 - 0.35; this.arc(3, false); }
      } else if (state === 'no-hand') {
        // Waiting for a hand: the whole ring, breathing.
        g[CX] = 0; g[CY] = gy; g[RA] = r * (1 + 0.16 * breath); g[W] = (0.5 + 0.2 * breath) * w;
        this.ring(16, false);
      }
    }

    this.segments += (m.n - before) / 8;
    this.m = null;
    this.pose = null;
    this.shown = null;
  }
}
