import type { HandSide } from '@shared/hand-frame.js';
import type { CameraPose } from '@shared/workbench-camera.js';
import { HANDS_WHY, REACH_SIDES, WHY_WORDS } from '@shared/workbench-hands.js';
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
 * THE FRAME (2026-11-30; docs/14-WORKBENCH-IDEAS § 21). A quiet instrument at the edge of the view,
 * so that he always knows whether his hand is seen, offered, and inside the region where it works.
 * Like everything here it is light on the wall, laid out on the screen, and every part of it is a
 * spring of the engine pulled by something measured on the hand:
 *
 *   no hand                nothing. The frame is dark; the glyph below the middle says what the hands are.
 *   a hand seen            four short corners, dim. A hand is in view and is not his ray.
 *   being offered          the corners reach out as the offer's dwell fills.
 *   his                    the corners whole; brighter while a tap or a grab is held.
 *   where it is            a mark on the bottom edge (side to side) and one on the edge of the hand's
 *                          own side (up and down) slide with the hand in its region; the frame itself
 *                          is smaller the farther the hand is from the lens.
 *   about to leave         the edge on THAT side brightens and bows in, from 70 % of the way to the
 *                          wall, counted where the hand will be a fifth of a second on: BEFORE, not after.
 *   why it is not followed one word above the bottom edge, in strokes: NOT OFFERED, TURNED AWAY,
 *                          TOO FAR, TOO NEAR, OUT OF REACH, TOO FAST, LOST (and for LOST the frame
 *                          blinks twice and goes dark).
 *   turning                a pair of marks at the middle of each edge; the pair a grid line has just
 *                          passed flashes: the detent, in the picture.
 *   the wrist              two short strokes by the hand's own bottom corner while a watch can tick;
 *                          broken when a watch is there and detents are off.
 *
 * SNAP, DRAWN (workbench-detent.ts). A HAND's reticle sits on the pin the ray has taken; where the
 * ray truly lands is a small cross, joined to it by a dotted tether, drawn once the two are a degree
 * apart. The mouse's reticle is under the pointer, always: nothing pulls it.
 *
 * THE FRAME IS FIXED TO THE VIEW, NOT TO THE WALL, and that needed care. A mark on the wall moves with
 * the wall: the globe's shader pushes every point out from the centre as the surface breathes and as
 * JARVIS speaks (up to a quarter of the radius), and at the edge of the view that push is ACROSS the
 * line of sight. A frame laid on the wall was tried first: by the shader's own arithmetic it wanders
 * some eighteen pixels at the right edge with the orb only breathing, and in the probe's stills, with
 * JARVIS speaking, it had left the picture altogether (test/workbench-presence-frame.test.ts holds a
 * wall mark there to more than its 46 px of margin). So the frame's marks are not put on the wall. Each is put FAR
 * along the eye's own ray (`FRAME_FAR` radii): from there a push out from the centre is a push along
 * the line of sight, and moves nothing on the screen. What is left is that the shader stretches the
 * surface more one way than the other (the bands along the equator, the loudness along the pole);
 * `setSurface` hands the layer those two, and the mark is squeezed by exactly as much beforehand.
 * Without it the frame is exact in silence and sways with a loud voice (tens of pixels at his loudest). And the light at the
 * edge of the view is dimmer by the shader's own falloff; the frame's weights are lifted by as much.
 *
 * It also MEASURES one thing for the engine as it draws: the place of the map under the middle of the
 * view (`motion.input.viewLat`, `viewLon`), which is what a detent is counted from.
 *
 * WHERE IT GOES (for whoever wires it). The frame's corners draw today, from what the controller already
 * tells the engine. The rest needs three lines:
 *   src/renderer/hologram/workbench.ts `feed()`:      senseHand(inp, feel);        // workbench-motion.ts
 *   src/renderer/hologram/renderer.ts, once:          workbench.presence.setSurface(worldFrame);
 *   src/renderer/hologram/useWorkbench.ts, on status: workbench.motion.input.wrist = wristOf(status.watch);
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

/**
 * How far the reticle goes toward the pin under the ray, at full pull. A HAND's goes all the way: it
 * sits on the pin the ray has taken (the snap). The MOUSE's goes three quarters of the way, which is
 * what every ray did before the snap was built: the mouse is as it was.
 */
export const RETICLE_PULL = Object.freeze({ hand: 1, mouse: 0.75 });

/**
 * How far along the eye's ray a mark of the frame is put, in globe radii. Far enough that the surface's
 * breath (a push out from the centre, a fifth of a radius at the loudest) moves it under a pixel.
 */
export const FRAME_FAR = 200;

/** What the globe's shader stretches the surface by this frame, as far as the frame must undo it: the eight bands (in < 0 < out) and the loudness. */
export interface SurfaceDrive {
  bands: ArrayLike<number>;
  rms: number;
}

/** THE FRAME's measures, in half short sides of the canvas (1 is 540 px on a 1080 display). */
export const FRAME = Object.freeze({
  /** How far in from the canvas's edge it sits, and how much the hand's distance from the lens moves that (far: further in, a smaller frame). */
  inset: 0.085,
  depth: 0.45,
  /** A corner's arm when the hand has the ray; and the share of it a hand that is only seen gets. */
  arm: 0.12,
  armSeen: 0.4,
  /** The two marks of where the hand is. */
  tick: 0.04,
  /** How far an edge bows in at the wall. */
  bow: 0.03,
  /** The reason: a letter's height, and how far above the bottom edge its foot is. */
  letter: 0.042,
  wordY: 0.075,
  /** The detent marks: how far apart the two of a pair are. */
  pair: 0.012,
  /** The true landing point is marked when the reticle and it are further apart than this (about a degree of arc); and the half length of the cross that marks it. */
  tether: 0.014,
  cross: 0.009
});

/**
 * The reasons, lettered in strokes: a 4 by 6 cell a letter, straight strokes only, so each is a few
 * GL_LINES like every other mark here and is dithered with them. Built once, when the module loads:
 * for each of `HANDS_WHY`, its word's strokes (x0, y0, x1, y1 in letter heights, the word centred on
 * x = 0 and standing on y = 0), end to end in `WORD_STROKES`, with where each word starts in `WORD_AT`.
 */
const GLYPHS: Record<string, readonly number[]> = {
  A: [0, 0, 0, 4, 0, 4, 2, 6, 2, 6, 4, 4, 4, 4, 4, 0, 0, 2, 4, 2],
  C: [4, 0, 0, 0, 0, 0, 0, 6, 0, 6, 4, 6],
  D: [0, 0, 0, 6, 0, 6, 3, 6, 3, 6, 4, 5, 4, 5, 4, 1, 4, 1, 3, 0, 3, 0, 0, 0],
  E: [4, 0, 0, 0, 0, 0, 0, 6, 0, 6, 4, 6, 0, 3, 3, 3],
  F: [0, 0, 0, 6, 0, 6, 4, 6, 0, 3, 3, 3],
  H: [0, 0, 0, 6, 4, 0, 4, 6, 0, 3, 4, 3],
  L: [0, 6, 0, 0, 0, 0, 4, 0],
  N: [0, 0, 0, 6, 0, 6, 4, 0, 4, 0, 4, 6],
  O: [0, 0, 0, 6, 0, 6, 4, 6, 4, 6, 4, 0, 4, 0, 0, 0],
  R: [0, 0, 0, 6, 0, 6, 4, 6, 4, 6, 4, 3, 4, 3, 0, 3, 1, 3, 4, 0],
  S: [4, 6, 0, 6, 0, 6, 0, 3, 0, 3, 4, 3, 4, 3, 4, 0, 4, 0, 0, 0],
  T: [0, 6, 4, 6, 2, 6, 2, 0],
  U: [0, 6, 0, 0, 0, 0, 4, 0, 4, 0, 4, 6],
  W: [0, 6, 1, 0, 1, 0, 2, 3, 2, 3, 3, 0, 3, 0, 4, 6],
  Y: [0, 6, 2, 3, 4, 6, 2, 3, 2, 3, 2, 0]
};
/** A letter's cell is 4 wide and 6 tall; the next begins 5.5 on, and a space is 3.5. */
const GLYPH_ADVANCE = 5.5;
const SPACE_ADVANCE = 3.5;

function letter(words: readonly string[]): { at: Int16Array; strokes: Float32Array } {
  const at = new Int16Array(words.length + 1);
  const all: number[] = [];
  words.forEach((word, i) => {
    at[i] = all.length / 4;
    let width = 0;
    for (const ch of word) width += ch === ' ' ? SPACE_ADVANCE : GLYPH_ADVANCE;
    width -= GLYPH_ADVANCE - 4;
    let x = -width / 2;
    for (const ch of word) {
      if (ch === ' ') { x += SPACE_ADVANCE; continue; }
      const g = GLYPHS[ch];
      // A letter with no strokes would be a word that silently lost one: refuse at load, where a test sees it.
      if (!g) throw new Error(`THE FRAME HAS NO STROKES FOR "${ch}" IN "${word}"`);
      for (let k = 0; k < g.length; k += 4) all.push((x + g[k]!) / 6, g[k + 1]! / 6, (x + g[k + 2]!) / 6, g[k + 3]! / 6);
      x += GLYPH_ADVANCE;
    }
  });
  at[words.length] = all.length / 4;
  return { at, strokes: Float32Array.from(all) };
}
const WORDS = letter(HANDS_WHY.map((why) => WHY_WORDS[why]));
const WORD_AT = WORDS.at;
const WORD_STROKES = WORDS.strokes;
const WHY_LOST = HANDS_WHY.indexOf('lost');
/** LOST: the frame is lit for the first and the third of these, ms, and dark after; steady for three of them when motion is reduced. */
const BLINK_MS = 180;

/** Strokes in the longest word: the most the reason can add to a frame. */
export const FRAME_WORD_STROKES_MAX = Math.max(...HANDS_WHY.map((_, i) => WORD_AT[i + 1]! - WORD_AT[i]!));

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
  /** The frame is being drawn: a point is put far along the eye's ray, not on the wall, and its light is lifted for where it is. */
  private far = false;
  private gain = 1;
  private surface: SurfaceDrive | null = null;
  /** Segments written by the last `write`: for the budget's readout. */
  segments = 0;

  /**
   * What the globe's shader will stretch the surface by this frame: its bands and its loudness. Handed
   * in by whoever holds them (the renderer's own frame object is one; it is read every frame, never
   * copied). With it the frame stays exactly where it is drawn while JARVIS speaks; null, or never
   * called, and it is exact only in silence.
   */
  setSurface(surface: SurfaceDrive | null): void { this.surface = surface; }

  /**
   * THE FRAME's point: the canvas point g[NX], g[NY] (NDC) put `FRAME_FAR` radii along the eye's ray, in
   * the body's frame, into `out`; squeezed beforehand by what the shader will stretch it by; and the
   * light it needs there (the shader dims the edge of the view) into `gain`.
   */
  private dropFar(out: Float64Array): void {
    const pose = this.pose!;
    const v = pose.view;
    const rx = this.g[NX]! / pose.fx, ry = this.g[NY]! / pose.fy;
    let dx = v[0]! * rx + v[1]! * ry - v[2]!;
    let dy = v[4]! * rx + v[5]! * ry - v[6]!;
    let dz = v[8]! * rx + v[9]! * ry - v[10]!;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    // globe.ts: light is 0.45 + 0.55 smoothstep(0.2, 0.95, how squarely ahead of the eye the point is). Undone here.
    const ahead = 1 / Math.sqrt(1 + rx * rx + ry * ry);
    const t = ahead <= 0.2 ? 0 : ahead >= 0.95 ? 1 : (ahead - 0.2) / 0.75;
    this.gain = 1 / (0.45 + 0.55 * t * t * (3 - 2 * t));
    // The shader scales the world by the sphere's radius after everything else: the point is given in radii.
    const far = FRAME_FAR, s = pose.sphere;
    const wx = (pose.eye[0]! + dx * far) / s, wy = (pose.eye[1]! + dy * far) / s, wz = (pose.eye[2]! + dz * far) / s;
    const q = this.conj;
    const qx = q[0]!, qy = q[1]!, qz = q[2]!, qw = q[3]!;
    const tx = 2 * (qy * wz - qz * wy), ty = 2 * (qz * wx - qx * wz), tz = 2 * (qx * wy - qy * wx);
    let bx = wx + qw * tx + (qy * tz - qz * ty);
    let by = wy + qw * ty + (qz * tx - qx * tz);
    let bz = wz + qw * tz + (qx * ty - qy * tx);
    const surface = this.surface;
    if (surface) {
      // The shader: y times (1 + 0.16 rms); then x and z times (1 + 0.24 h), h the bands at the latitude of the point it was given.
      by /= 1 + 0.16 * surface.rms;
      const lat = Math.asin(by < -1 ? -1 : by > 1 ? 1 : by);
      const bandF = ((lat < 0 ? -lat : lat) / (Math.PI / 2)) * 8;
      const whole = Math.floor(bandF);
      const b0 = whole < 0 ? 0 : whole > 7 ? 7 : whole, b1 = whole + 1 < 0 ? 0 : whole + 1 > 7 ? 7 : whole + 1;
      const k = bandF - whole;
      const h = surface.bands[b0]! * (1 - k) + surface.bands[b1]! * k;
      const kxz = 1 + 0.24 * h;
      if (kxz > 0.05) { bx /= kxz; bz /= kxz; }
    }
    // Inside, the shader flips the longitude of what it is given: so is this.
    out[0] = bx * pose.mirror; out[1] = by; out[2] = bz;
  }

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
    if (this.far) { this.dropFar(out); return; }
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
        const w = this.g[W]! * this.gain;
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

  /** `line`, dotted: every other one of its `n` pieces is left out. */
  private dots(n: number): void {
    const g = this.g;
    g[NX] = g[X0]!; g[NY] = g[Y0]!;
    this.drop(this.a);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      g[NX] = g[X0]! + (g[X1]! - g[X0]!) * t; g[NY] = g[Y0]! + (g[Y1]! - g[Y0]!) * t;
      this.drop(this.b);
      if (!this.join(i % 2 === 1)) return;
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
    if (show <= 0.01) { if (top === 0) m.cutA = m.n; else motion.input.viewOn = false; return; }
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
      // SNAP, drawn: a hand's reticle sits on the pin the ray has taken (the pull is a hand's alone, and fades with
      // its speed). Where the ray truly lands stays shown, as the far end of a dotted tether, once the two are apart.
      const pull = s[M.PULL]!;
      // THE MOUSE, AS IT ALWAYS WAS: its reticle leans three quarters of the way to the pin under it, on its own spring
      // (workbench-motion.ts `MPULL`). No cross, no tether: those are the snap's, and the snap is a hand's.
      const mouse = s[M.MPULL]!;
      if (f.hover && mouse > 0.01) { cx += (f.n[PF.HOVER_X]! - cx) * RETICLE_PULL.mouse * mouse; cy += (f.n[PF.HOVER_Y]! - cy) * RETICLE_PULL.mouse * mouse; }
      if (f.hover && pull > 0.01) {
        const tx0 = cx, ty0 = cy;
        cx += (f.n[PF.HOVER_X]! - cx) * pull; cy += (f.n[PF.HOVER_Y]! - cy) * pull;
        const ax = (cx - tx0) / kx, ay = (cy - ty0) / ky;
        const apart = Math.sqrt(ax * ax + ay * ay);
        if (apart > FRAME.tether && pull > 0.3) {
          g[W] = MARK.reticleWeight * 0.9 * show * alive * sure * pull;
          // Where the ray truly lands: a small cross. It is never hidden by the reticle having gone to the pin.
          const c = FRAME.cross;
          g[X0] = tx0 - c * kx; g[Y0] = ty0; g[X1] = tx0 + c * kx; g[Y1] = ty0; this.line(1);
          g[X0] = tx0; g[Y0] = ty0 - c * ky; g[X1] = tx0; g[Y1] = ty0 + c * ky; this.line(1);
          // And, once it is clear of the reticle, the tether between the two: dotted, a relation and not a thing.
          if (apart > R + c * 2) {
            g[X0] = tx0 + (ax / apart) * c * kx; g[Y0] = ty0 + (ay / apart) * c * ky;
            g[X1] = cx - (ax / apart) * R * kx; g[Y1] = cy - (ay / apart) * R * ky;
            this.dots(5);
          }
        }
      }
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

    this.frameMarks(motion, f);
    this.far = false;
    this.gain = 1;

    this.segments += (m.n - before) / 8;
    this.m = null;
    this.pose = null;
    this.shown = null;
  }

  /**
   * THE FRAME: the corners, the hand's two marks, the edge it is about to leave by, the reason in a word,
   * the detent marks and the wrist's. And the one measurement this layer makes for the engine: the place
   * of the map under the middle of the view.
   */
  private frameMarks(motion: WorkbenchMotion, f: PresenceFrame): void {
    const s = this.shown!;
    const g = this.g;
    const kx = this.k[0]!, ky = this.k[1]!;
    const show = f.n[PF.SHOW]!;

    // The middle of the view, on the map: what a detent is counted from. (The mark's place is flipped inside, as the map's is.)
    g[NX] = 0; g[NY] = 0;
    this.drop(this.b);
    const inp = motion.input;
    const by = this.b[1]!;
    inp.viewLat = Math.asin(by < -1 ? -1 : by > 1 ? 1 : by) / DEG;
    inp.viewLon = Math.atan2(this.b[0]!, this.b[2]!) / DEG;
    inp.viewOn = f.pose.inside;

    const hand = s[M.HAND]!, seen = s[M.SEEN]!;
    const word = s[M.WORD]! < 0 ? 0 : s[M.WORD]! > 1 ? 1 : s[M.WORD]!;
    const why = s[M.WHY]!;
    const notch = s[M.NOTCH]! < 0 ? 0 : s[M.NOTCH]! > 1 ? 1 : s[M.NOTCH]!;
    let p = hand > seen ? hand : seen;
    if (p > 1) p = 1;
    // LOST: the frame blinks twice and goes dark. Reduced motion: it is lit, steadily, for as long, and goes.
    if (why === WHY_LOST && word > p) {
      const age = s[M.WHY_AGE]!;
      if (f.reducedMotion ? age < BLINK_MS * 3 : age < BLINK_MS || (age >= BLINK_MS * 2 && age < BLINK_MS * 3)) p = word;
    }
    if (p <= 0.02 && word <= 0.02 && notch <= 0.02) return;
    // From here on every mark is the frame's: fixed to the view, far along the eye's rays.
    this.far = true;

    const trust = s[M.TRUST]! < 0 ? 0 : s[M.TRUST]! > 1 ? 1 : s[M.TRUST]!;
    const dim = 0.45 + 0.55 * trust;
    const reach = s[M.REACH]! < 0 ? 0 : s[M.REACH]! > 1 ? 1 : s[M.REACH]!;
    const edge = s[M.EDGE]! < 0 ? 0 : s[M.EDGE]! > 1 ? 1 : s[M.EDGE]!;
    const side = s[M.EDGE_SIDE]!;
    const offer = s[M.OFFER]! < 0 ? 0 : s[M.OFFER]! > 1 ? 1 : s[M.OFFER]!;
    const grip = s[M.GRIP]! < 0 ? 0 : s[M.GRIP]! > 1 ? 1 : s[M.GRIP]!;
    // A tap or a grab held: how far the reticle has tightened, or the grip closed.
    const tight = (1 - s[M.R]!) / WB_FEEL.tighten;
    const press = grip > tight ? grip : tight < 0 ? 0 : tight > 1 ? 1 : tight;
    const sideways = side === REACH_SIDES.left || side === REACH_SIDES.right ? edge : 0;
    const upDown = side === REACH_SIDES.low || side === REACH_SIDES.high ? edge : 0;
    const depth = side === REACH_SIDES.near || side === REACH_SIDES.far ? edge : 0;

    // The frame is smaller the farther the hand is from the lens: its distance, shown as its size.
    const rz = s[M.RZ]! < -1 ? -1 : s[M.RZ]! > 1 ? 1 : s[M.RZ]!;
    const inset = FRAME.inset * (1 + FRAME.depth * rz * reach);
    const L = -1 + inset * kx, Rt = 1 - inset * kx, B = -1 + inset * ky, T = 1 - inset * ky;
    const left = f.side === 'left';
    const arm = FRAME.arm * (FRAME.armSeen + (1 - FRAME.armSeen) * offer) * (1 + 0.5 * depth);

    if (p > 0.02) {
      // ── the corners: seen, offered, his; all four at once when the wall is the near one or the far one ──
      const w = show * p * dim * (0.5 + 0.25 * hand + 0.35 * press + 0.7 * depth);
      for (let c = 0; c < 4; c++) {
        const x = (c & 1) !== 0 ? Rt : L, y = (c & 2) !== 0 ? T : B;
        const dx = (c & 1) !== 0 ? -1 : 1, dy = (c & 2) !== 0 ? -1 : 1;
        g[W] = w;
        g[X0] = x; g[Y0] = y; g[X1] = x + dx * arm * kx; g[Y1] = y; this.line(2);
        g[X0] = x; g[Y0] = y; g[X1] = x; g[Y1] = y + dy * arm * ky; this.line(2);
      }

      if (reach > 0.02) {
        // ── where the hand is in its region: side to side along the bottom, up and down along its own side ──
        const rx = s[M.RX]! < -1 ? -1 : s[M.RX]! > 1 ? 1 : s[M.RX]!;
        const ry = s[M.RY]! < -1 ? -1 : s[M.RY]! > 1 ? 1 : s[M.RY]!;
        const spanX = (Rt - L) / 2 - FRAME.arm * 1.2 * kx, spanY = (T - B) / 2 - FRAME.arm * 1.2 * ky;
        const mx = rx * spanX, my = ry * spanY;
        const sx = left ? L : Rt, sd = left ? 1 : -1;
        g[W] = show * p * reach * dim * (0.8 + 0.45 * sideways);
        g[X0] = mx; g[Y0] = B; g[X1] = mx; g[Y1] = B + FRAME.tick * (1 + 1.2 * sideways) * ky; this.line(1);
        g[W] = show * p * reach * dim * (0.8 + 0.45 * upDown);
        g[X0] = sx; g[Y0] = my; g[X1] = sx + sd * FRAME.tick * (1 + 1.2 * upDown) * kx; g[Y1] = my; this.line(1);

        // ── about to leave: that side's edge, brighter the nearer the wall, bowing in ──
        if (edge > 0.03 && depth === 0 && side !== REACH_SIDES.none) {
          const bow = f.reducedMotion ? 0 : FRAME.bow * edge;
          g[W] = show * p * (0.3 + 0.95 * edge) * edge;
          if (side === REACH_SIDES.left || side === REACH_SIDES.right) {
            const x = side === REACH_SIDES.left ? L : Rt, into = side === REACH_SIDES.left ? 1 : -1;
            g[X0] = x; g[Y0] = B + arm * ky; g[X1] = x + into * bow * kx; g[Y1] = 0; this.line(4);
            g[X0] = g[X1]!; g[Y0] = 0; g[X1] = x; g[Y1] = T - arm * ky; this.line(4);
          } else {
            const y = side === REACH_SIDES.low ? B : T, into = side === REACH_SIDES.low ? 1 : -1;
            g[X0] = L + arm * kx; g[Y0] = y; g[X1] = 0; g[Y1] = y + into * bow * ky; this.line(4);
            g[X0] = 0; g[Y0] = g[Y1]!; g[X1] = Rt - arm * kx; g[Y1] = y; this.line(4);
          }
        }
      }

      // ── the wrist: two short strokes by the hand's own bottom corner; broken when detents are off ──
      const wrist = s[M.WRIST]!;
      if (wrist > 0.5) {
        const sx = left ? L : Rt, sd = left ? 1 : -1;
        g[W] = show * p * 0.6;
        for (let n = 0; n < 2; n++) {
          const y = B + (0.03 + 0.02 * n) * ky;
          g[X0] = sx + sd * 0.03 * kx; g[Y0] = y; g[X1] = sx + sd * 0.07 * kx; g[Y1] = y;
          if (wrist > 1.5) this.dots(3); else this.line(1);
        }
      }
    }

    // ── turning: a pair of marks at the middle of each edge; the pair a grid line has just passed flashes ──
    if (notch > 0.02) {
      const dx = s[M.DETX]!, dy = s[M.DETY]!;
      for (let n = -1; n <= 1; n += 2) {
        const ox = n * FRAME.pair * kx, oy = n * FRAME.pair * ky;
        const lx = FRAME.tick * (0.7 + 0.9 * dx), ly = FRAME.tick * (0.7 + 0.9 * dy);
        g[W] = show * notch * (0.4 + 1.0 * dx);
        g[X0] = ox; g[Y0] = T; g[X1] = ox; g[Y1] = T - lx * ky; this.line(1);
        g[X0] = ox; g[Y0] = B; g[X1] = ox; g[Y1] = B + lx * ky; this.line(1);
        g[W] = show * notch * (0.4 + 1.0 * dy);
        g[X0] = L; g[Y0] = oy; g[X1] = L + ly * kx; g[Y1] = oy; this.line(1);
        g[X0] = Rt; g[Y0] = oy; g[X1] = Rt - ly * kx; g[Y1] = oy; this.line(1);
      }
    }

    // ── why a hand is not followed: one word, in strokes, above the bottom edge ──
    if (word > 0.02 && why >= 1 && why < HANDS_WHY.length) {
      const h = FRAME.letter;
      const y0 = B + FRAME.wordY * ky;
      g[W] = show * word * 1.15;
      for (let k = WORD_AT[why]!, end = WORD_AT[why + 1]!; k < end; k++) {
        const o = k * 4;
        g[X0] = WORD_STROKES[o]! * h * kx; g[Y0] = y0 + WORD_STROKES[o + 1]! * h * ky;
        g[X1] = WORD_STROKES[o + 2]! * h * kx; g[Y1] = y0 + WORD_STROKES[o + 3]! * h * ky;
        this.line(1);
      }
    }
  }
}
