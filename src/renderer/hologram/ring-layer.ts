import { BROKEN_X, BROKEN_Y, FONT_CELL_BASE, FONT_COLS, ICON, ICON_PER_ROW, ICON_PITCH, ICON_Y, fontOrigin } from '@shared/workbench-icons.js';
import { RING, RING_ATLAS_H, RING_ATLAS_W, RING_GEOM, RING_SECTORS, bakeRingAtlas, ringHasWords, ringSignOrigin, type WorkbenchRing } from '@shared/workbench-ring.js';
import { createProgram, type Program } from './gl.js';

/**
 * The options ring, drawn (docs/14-WORKBENCH-IDEAS.md § 25; the choosing is
 * packages/shared/workbench-ring.ts, which this only reads).
 *
 * Eight sectors that never move, round the place the ray was when the ring opened:
 *
 *   the plate      a dark disc that puts out most of the wall behind it, so the ring reads over 4,096 tiles
 *   the arcs       one a sector, with a gap between: SOLID when the deed applies, DOTTED (one on, two
 *                  off) when it does not, DASHED (four on, three off) when nobody has read whether it
 *                  does. The three kinds of line, and no others (docs/14-WORKBENCH-IDEAS § Rules, 6)
 *   the signs      each sector's 7 x 7 sign in an 11 x 11 cell, in the file language's own material; a
 *                  dimmed one is drawn whole at half the light and never removed (state is brightness
 *                  and the way the line is drawn; it never redraws the sign)
 *   the middle     the selection's own sign (the ring is about THIS), the dotted circle the pull must
 *                  cross before anything is aimed, and a needle from the middle that grows toward it
 *   the aimed      its cell inverted, its arc thick and bright, its word bright
 *   the chosen     for five steps after it is taken, it alone, blinking once; everything else is gone at once
 *   the refusal    the sector struck through with the broken mark, blinking three times; the ring stays
 *   the words      each sector's word outside its arc, where the picture has room for them
 *
 * HOW IT IS HONEST ABOUT PIXELS. All of it is LIGHT in the intensity target, drawn before the post
 * pass: the same ordered dither that makes the orb puts it on the same blues, the scanline falls
 * across it, and at a fraction it is made of the same blocks. Every primitive is a rectangle of whole
 * picture pixels; the ring itself is decided pixel by pixel from whole coordinates (no line is
 * rasterised, nothing is smoothed); the signs and letters are read with `texelFetch`. One program,
 * one instanced draw.
 *
 * It moves in STEPS: a blink changes twelve times a second on the SIMULATION's clock (it is handed the
 * simulation and reads its time, so pause, slow and scrub hold a blink as they hold the camera), and
 * with reduced motion a blink is a steady mark.
 *
 * Nothing is allocated per frame: the instances are one Float32Array made at construction, and every
 * number the frame needs is in a typed array. While the ring is closed and nothing is flashing,
 * `draw` returns before it touches GL.
 *
 * WIRING, for whoever joins it to the renderer (tools/workbench-probe-ring-page.mjs does exactly
 * this from outside, to make the stills):
 *
 *   once                 `const ring = new RingLayer(gl)`, and `workbench.marks.ringLayer = true` (the old
 *                        eight arcs round the pin are then not drawn under it; the orbit layer's eight
 *                        pieces round a card want the same: `ringAtCard` false).
 *   every engaged frame  in the intensity pass, after the orbit's cards and BEFORE the last marks (the
 *                        pointer stays over the ring's plate):
 *                            ring.update(workbench.ring, workbench.sim, reduced);
 *                            ring.draw(w, h);            // the rendered size, not the canvas's
 *   keeping clear        `workbench.ring.rectInto(rect)` is what the open ring covers (picture pixels,
 *                        y up): the chosen file's name plate lies over its south-east until its card is
 *                        up, unless the world layer is told (its `claim` takes canvas pixels: times the fraction).
 *   at the end           `ring.destroy()`.
 */

const VERTEX = `#version 300 es
precision highp float;
in vec2 aCorner;
in vec4 aRect;
in vec4 aTex;
in vec4 aFx;
uniform vec2 uTarget;
out vec2 vAt;
flat out vec4 vTex;
flat out vec4 vFx;
void main() {
  vec2 p = aRect.xy + aCorner * aRect.zw;
  gl_Position = vec4(p / uTarget * 2.0 - 1.0, 0.0, 1.0);
  // Pixels of the bitmap within this primitive, y down from its top.
  vAt = vec2(aCorner.x, 1.0 - aCorner.y) * aRect.zw / aFx.y;
  vTex = aTex;
  vFx = aFx;
}`;

const G = RING_GEOM;
const f1 = (n: number): string => n.toFixed(4);

/** What each mark is worth, as light. The post pass turns it into one of the blues. */
export const RING_LIGHT = Object.freeze({
  arc: 0.85,
  arcDim: 0.5,
  arcAimed: 1.25,
  circle: 0.45,
  needle: 1,
  sign: 0.95,
  signDim: 0.5,
  hub: 0.7,
  word: 0.8,
  wordDim: 0.42,
  wordAimed: 1.05,
  lit: 1,
  frame: 0.65,
  strike: 1.25
});

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vAt;
flat in vec4 vTex;
flat in vec4 vFx;
uniform sampler2D uAtlas;
uniform vec2 uCentre;
uniform float uUnit;
uniform float uSector[8];
uniform vec4 uRadii;
uniform vec3 uNeedle;
uniform vec2 uGain;
out vec4 o;
const float EIGHTH = 0.78539816;
void main() {
  if (vTex.x < -1.5) {
    // THE RING. One ring pixel is uUnit picture pixels; each is decided from its own whole coordinates.
    vec2 d = floor((gl_FragCoord.xy - uCentre) / uUnit);
    float r = length(d);
    if (r > uRadii.w + 0.5) discard;
    float i = 0.0;
    float turn = atan(d.x, d.y) / EIGHTH;
    float k = floor(turn + 0.5);
    float off = turn - k;
    float look = uSector[int(mod(k + 8.0, 8.0))];
    float line = mod(look, 4.0);
    bool aimed = look >= 4.0;
    float grow = aimed ? 1.0 : 0.0;
    // This sector's arc: solid, dotted (one on, two off) or dashed (four on, three off), counted in pixels along it.
    if (line > 0.5 && r >= uRadii.y - grow - 0.5 && r < uRadii.y + uRadii.z + grow - 0.5 && abs(off) < 0.5 - ${f1(G.gapDeg / 45)}) {
      float along = floor(off * EIGHTH * uRadii.y + 64.0);
      bool on = line > 2.5 ? mod(along, 7.0) < 4.0 : line > 1.5 ? true : mod(along, 3.0) < 1.0;
      if (on) i = aimed ? ${f1(RING_LIGHT.arcAimed)} : line > 1.5 ? ${f1(RING_LIGHT.arc)} : ${f1(RING_LIGHT.arcDim)};
    }
    // The dotted circle the pull must cross before anything is aimed.
    if (uRadii.x > 0.5 && abs(r - uRadii.x) < 0.5 && mod(floor(turn * EIGHTH * uRadii.x + 64.0), 3.0) < 1.0) i = max(i, ${f1(RING_LIGHT.circle)});
    // The needle: from the middle toward where the pull is going, as far as it has gone.
    if (uNeedle.z > 0.02) {
      float along = dot(d, uNeedle.xy);
      float across = abs(d.x * uNeedle.y - d.y * uNeedle.x);
      float reach = ${f1(G.hub / 2 + 2)} + (uRadii.x - ${f1(G.hub / 2 + 2)}) * uNeedle.z;
      if (along >= ${f1(G.hub / 2 + 1)} && along <= reach && across < 0.75) i = max(i, ${f1(RING_LIGHT.needle)});
    }
    i *= uGain.x;
    o = vec4(i, i, i, uGain.y);
    return;
  }
  float light = vTex.w * uGain.x;
  if (vTex.x < -0.5) {
    // A plain rectangle: a plate, or a side of a frame.
    o = vec4(light, light, light, vFx.x);
    return;
  }
  // A bitmap: one texel of the atlas a bitmap pixel, exactly.
  ivec2 at = ivec2(floor(vAt));
  if (texelFetch(uAtlas, ivec2(vTex.xy) + at, 0).r < 0.5) discard;
  // Carved: dark, out of a lit plate.
  if (vTex.z > 0.5) light = 0.0;
  o = vec4(light, light, light, 1.0);
}`;

/** The sources and the names looked up, for the test that holds them to the rule (a test has no WebGL). */
export const RING_PROGRAM = {
  vertex: VERTEX, fragment: FRAGMENT,
  attribs: ['aCorner', 'aRect', 'aTex', 'aFx'],
  uniforms: ['uTarget', 'uAtlas', 'uCentre', 'uUnit', 'uSector', 'uRadii', 'uNeedle', 'uGain']
} as const;

const INSTANCE_FLOATS = 12;
/** The ring, the middle, and for each sector a plate, a sign, a frame's four sides, a strike, a word's plate and its letters. */
export const RING_MAX_INSTANCES = 3 + RING_SECTORS * (7 + 1 + 8);

/** A blink's step: twelve a second (docs/02, docs/14 § Engine rules). */
const STEP_MS = 1000 / 12;
/** How long the chosen sector stays, and how long a refusal blinks, in steps. */
export const RING_FLASH = Object.freeze({ taken: 5, refused: 6 });

// The lights, by index: a fraction passed to a function is put in a box, a whole number is not.
const L_NONE = 0, L_SIGN = 1, L_SIGN_DIM = 2, L_HUB = 3, L_WORD = 4, L_WORD_DIM = 5, L_WORD_AIMED = 6, L_LIT = 7, L_FRAME = 8, L_STRIKE = 9;
const LIGHTS = new Float32Array([0, RING_LIGHT.sign, RING_LIGHT.signDim, RING_LIGHT.hub, RING_LIGHT.word, RING_LIGHT.wordDim, RING_LIGHT.wordAimed, RING_LIGHT.lit, RING_LIGHT.frame, RING_LIGHT.strike]);
// What a rectangle puts out of what is behind it, by index: nothing, everything, the plate's share.
const K_ADD = 0, K_ALL = 1, K_PLATE = 2;
const KNOCKS = new Float32Array([0, 1, G.knock]);
/** Bitmap styles: lit, or carved dark out of a lit plate. */
const S_PLAIN = 0, S_CARVED = 1;

const FLASH_NONE = 0, FLASH_TAKEN = 1, FLASH_REFUSED = 2;
// Where each uniform's numbers are in the layer's one array of them.
const U_TARGET = 0, U_CENTRE = 2, U_RADII = 4, U_NEEDLE = 8, U_GAIN = 11, U_UNIT = 13, U_NUMBERS = 14;

/** What the layer reads of the simulation (packages/shared/workbench-sim.ts `WorkbenchSim` is one): its clock, ms, and the ring's opening, 0..1. */
export interface RingClock {
  readonly time: number;
  readonly context: number;
}

/** Each sector's sign in the atlas: its top-left pixel. */
const SIGN_AT: readonly (readonly [number, number])[] = RING.map((s) => ringSignOrigin(s.index));

/** The rows of a font cell a capital letter and one clear row above and below it occupy: what a word is drawn from. */
const WORD_TOP = FONT_CELL_BASE - 8;
const WORD_H = 10;
/** Where each sector's sign sits from the ring's middle, ring pixels, at full size; and the eight directions. */
const DIR_X = new Float64Array(RING_SECTORS);
const DIR_Y = new Float64Array(RING_SECTORS);
for (let s = 0; s < RING_SECTORS; s++) { DIR_X[s] = Math.sin((s * Math.PI) / 4); DIR_Y[s] = Math.cos((s * Math.PI) / 4); }

export class RingLayer {
  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly corner: WebGLBuffer;
  private readonly buffer: WebGLBuffer;
  private readonly atlas: WebGLTexture;
  private readonly data = new Float32Array(RING_MAX_INSTANCES * INSTANCE_FLOATS);
  private n = 0;
  private drawn = 0;
  private readonly sector = new Float32Array(RING_SECTORS);
  /** Every other uniform's numbers, in one array, each at its own place. */
  private readonly uniform = new Float32Array(U_NUMBERS);
  /** How far the ring has opened, 0..1: in an array, so it is never put in a box. */
  private readonly opened = new Float64Array(1);
  /** Each word's letters as atlas cells (x, y a letter), and its length. */
  private readonly wordAt: Int16Array[] = [];
  private readonly wordLen = new Int32Array(RING_SECTORS);
  private ring: WorkbenchRing | null = null;
  private reduced = false;
  /** The last counts seen on the machine: a change is a new event. */
  private opens = 0;
  private takes = 0;
  private refusals = 0;
  private flash = FLASH_NONE;
  private flashSector = -1;
  private flashFrom = 0;
  private tick = 0;
  /** This frame's unit and middle, whole picture pixels. */
  private k = 1;
  private cx = 0;
  private cy = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const P = RING_PROGRAM;
    this.program = createProgram(gl, P.vertex, P.fragment, [...P.attribs], [...P.uniforms]);
    const vao = gl.createVertexArray();
    const corner = gl.createBuffer();
    const buffer = gl.createBuffer();
    const atlas = gl.createTexture();
    if (!vao || !corner || !buffer || !atlas) throw new Error('COULD NOT CREATE THE RING LAYER');
    this.vao = vao; this.corner = corner; this.buffer = buffer; this.atlas = atlas;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const a = this.program.attribs;
    gl.enableVertexAttribArray(a['aCorner']!);
    gl.vertexAttribPointer(a['aCorner']!, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // Its whole size, once: every frame after this is a `bufferSubData` into it.
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    (['aRect', 'aTex', 'aFx'] as const).forEach((name, i) => {
      const loc = a[name]!;
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, i * 16);
      gl.vertexAttribDivisor(loc, 1);
    });
    // Its own vertex array: nothing it enables is left on for the globe's draws.
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // The atlas: the file language's own, and the eight signs. One byte a pixel, nearest, read with texelFetch.
    const bits = bakeRingAtlas();
    const rgba = new Uint8Array(RING_ATLAS_W * RING_ATLAS_H * 4);
    for (let i = 0; i < bits.length; i++) { const v = bits[i]!; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, RING_ATLAS_W, RING_ATLAS_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    // The words, as atlas cells: worked out once.
    for (const sector of RING) {
      const at = new Int16Array(sector.word.length * 2);
      for (let i = 0; i < sector.word.length; i++) { const [x, y] = fontOrigin(sector.word.charCodeAt(i)); at[i * 2] = x; at[i * 2 + 1] = y + WORD_TOP; }
      this.wordAt.push(at);
      this.wordLen[sector.index] = sector.word.length;
    }
  }

  /** How many rectangles the last frame drew: 0 while the ring is closed and nothing is flashing. */
  get instances(): number { return this.drawn; }

  /**
   * Once a frame, before `draw`: the ring as it is now, and the simulation (for its clock, and for how
   * far the ring has opened). No fraction is passed in: both are read where they are kept.
   */
  update(ring: WorkbenchRing, clock: RingClock, reduced: boolean): void {
    this.ring = ring;
    this.reduced = reduced;
    const open = clock.context;
    this.opened[0] = open > 1 ? 1 : open > 0 ? open : 0;
    this.tick = Math.floor(clock.time / STEP_MS);
    // A new ring: whatever the last one was still showing is over.
    if (ring.opens !== this.opens) { this.opens = ring.opens; this.flash = FLASH_NONE; }
    if (ring.takes !== this.takes) { this.takes = ring.takes; this.flash = FLASH_TAKEN; this.flashSector = ring.taken; this.flashFrom = this.tick; }
    if (ring.refusals !== this.refusals) { this.refusals = ring.refusals; this.flash = FLASH_REFUSED; this.flashSector = ring.refused; this.flashFrom = this.tick; }
    // Over when its steps have run; and when the clock was taken back past where it began.
    const since = this.tick - this.flashFrom;
    if (this.flash !== FLASH_NONE && (since < 0 || since >= (this.flash === FLASH_TAKEN ? RING_FLASH.taken : RING_FLASH.refused))) this.flash = FLASH_NONE;
  }

  /** One rectangle. Whole numbers only: the place in picture pixels, the atlas cell (or -1: plain; -2: the ring), and which style, light and knock. */
  private put(x: number, y: number, w: number, h: number, tx: number, ty: number, style: number, light: number, knock: number): void {
    const d = this.data;
    let n = this.n;
    if (n + INSTANCE_FLOATS > d.length) return;
    d[n++] = x; d[n++] = y; d[n++] = w; d[n++] = h;
    d[n++] = tx; d[n++] = ty; d[n++] = style; d[n++] = LIGHTS[light]!;
    d[n++] = KNOCKS[knock]!; d[n++] = this.k; d[n++] = 0; d[n++] = 0;
    this.n = n;
  }

  /** A square cell of `side` ring pixels whose middle is (ux, uy) ring pixels from the ring's: a plate, or a bitmap of that size. */
  private cell(ux: number, uy: number, side: number, tx: number, ty: number, style: number, light: number, knock: number): void {
    const k = this.k, half = (side - 1) >> 1;
    this.put(this.cx + (ux - half) * k, this.cy + (uy - half) * k, side * k, side * k, tx, ty, style, light, knock);
  }

  /**
   * One sector's cell, sign and word, `reach` ring pixels out. `mode`: 0 dimmed, 1 live, 2 aimed at
   * (inverted), 3 dimmed and aimed at (framed: it cannot be taken), 4 chosen, 5 refused (struck through).
   */
  private sectorMarks(index: number, reach: number, mode: number, words: boolean): void {
    const k = this.k;
    const ux = Math.round(DIR_X[index]! * reach), uy = Math.round(DIR_Y[index]! * reach);
    const lit = mode === 2 || mode === 4, dim = mode === 0 || mode === 3, struck = mode === 5, framed = mode === 3 || mode === 5;
    // The cell: dark, or lit under a carved sign.
    this.cell(ux, uy, G.cell, -1, 0, S_PLAIN, lit ? L_LIT : L_NONE, K_ALL);
    const sign = SIGN_AT[index]!;
    // Dimmed, the sign is whole and at half the light. Refused, it steps back so the strike across it is what is seen.
    this.cell(ux, uy, ICON, sign[0], sign[1], lit ? S_CARVED : S_PLAIN, dim || struck ? L_SIGN_DIM : L_SIGN, K_ADD);
    if (framed) {
      // A frame: aimed at, and not to be taken.
      const half = (G.cell - 1) >> 1;
      const x0 = this.cx + (ux - half) * k, y0 = this.cy + (uy - half) * k, side = G.cell * k;
      const light = struck ? L_STRIKE : L_FRAME;
      this.put(x0, y0, side, k, -1, 0, S_PLAIN, light, K_ALL);
      this.put(x0, y0 + side - k, side, k, -1, 0, S_PLAIN, light, K_ALL);
      this.put(x0, y0 + k, k, side - 2 * k, -1, 0, S_PLAIN, light, K_ALL);
      this.put(x0 + side - k, y0 + k, k, side - 2 * k, -1, 0, S_PLAIN, light, K_ALL);
    }
    // Refused: the broken mark, across the sign.
    if (struck) this.cell(ux, uy, ICON, BROKEN_X, BROKEN_Y, S_PLAIN, L_STRIKE, K_ADD);
    if (!words) return;
    // The word, outside the arc: beside it east and west, over it north, under it south, off its corner on a diagonal.
    const len = this.wordLen[index]!, w = len * FONT_COLS;
    const dx = Math.round(DIR_X[index]!), dy = Math.round(DIR_Y[index]!);
    const out = dx !== 0 && dy !== 0 ? Math.round(G.label * 0.68) : G.label;
    const left = dx > 0 ? out + 1 : dx < 0 ? -out - w : -(w >> 1);
    const bottom = dy > 0 ? out + 1 : dy < 0 ? -out - WORD_H : -(WORD_H >> 1);
    this.put(this.cx + (left - 2) * k, this.cy + (bottom - 1) * k, (w + 3) * k, (WORD_H + 2) * k, -1, 0, S_PLAIN, L_NONE, K_PLATE);
    const at = this.wordAt[index]!;
    const light = lit ? L_WORD_AIMED : dim ? L_WORD_DIM : L_WORD;
    for (let i = 0; i < len; i++) this.put(this.cx + (left + i * FONT_COLS) * k, this.cy + bottom * k, FONT_COLS * k, WORD_H * k, at[i * 2]!, at[i * 2 + 1]!, S_PLAIN, light, K_ADD);
  }

  /**
   * Into whatever is bound: the intensity target, `width` x `height` picture pixels. Returns whether
   * anything was drawn. Leaves the blend as the intensity pass has it (`ONE, ONE`) and no vertex array bound.
   */
  draw(width: number, height: number): boolean {
    const ring = this.ring;
    this.drawn = 0;
    if (!ring) return false;
    const open = ring.isOpen;
    if (!open && this.flash === FLASH_NONE) return false;
    // The machine aims at the ring this draws: the same picture, the same middle.
    ring.setPicture(width, height);
    const k = ring.unit;
    this.k = k; this.cx = ring.cx; this.cy = ring.cy;
    this.n = 0;
    const opened = this.opened[0]!;
    const words = ringHasWords(width, height);
    const blinkOn = this.reduced || ((this.tick - this.flashFrom) & 1) === 0;
    const sector = this.sector;
    // How far it has opened: the radii grow in whole ring pixels, and the light comes up with them.
    const grown = open ? 0.55 + 0.45 * opened : 1;
    const gain = open ? (opened * 1.5 > 1 ? 1 : opened * 1.5) : 1;
    const band = Math.round(G.band * grown), reach = Math.round(G.cellAt * grown), plate = Math.round(G.plate * grown);

    // The ring's own rectangle: its plate, arcs, circle and needle, in the fragment shader.
    const span = plate + 1;
    this.put(this.cx - span * k, this.cy - span * k, (2 * span + 1) * k, (2 * span + 1) * k, -2, 0, 0, L_NONE, K_ADD);

    if (open) {
      for (let i = 0; i < RING_SECTORS; i++) {
        const bit = 1 << i;
        const live = (ring.live & bit) !== 0;
        const aimed = ring.aimed === i;
        const refusing = this.flash === FLASH_REFUSED && this.flashSector === i;
        // The arc: dotted, solid or dashed; thick when aimed at and takeable; gone on a refusal's dark steps.
        sector[i] = refusing && !blinkOn ? 0 : (live ? ((ring.unread & bit) !== 0 ? 3 : 2) : 1) + (aimed && live ? 4 : 0);
        // 0 dim, 1 live, 2 aimed (inverted), 3 dim and aimed (framed), 5 refused (struck).
        const mode = refusing && blinkOn ? 5 : live ? (aimed ? 2 : 1) : aimed ? 3 : 0;
        this.sectorMarks(i, reach, mode, words && opened > 0.9);
      }
      // The middle: the selection's own sign on a dark cell.
      this.cell(0, 0, G.hub, -1, 0, S_PLAIN, L_NONE, K_ALL);
      if (ring.hub >= 0) this.cell(0, 0, ICON, (ring.hub % ICON_PER_ROW) * ICON_PITCH, ICON_Y + Math.floor(ring.hub / ICON_PER_ROW) * ICON_PITCH, S_PLAIN, L_HUB, K_ADD);
      else this.cell(0, 0, 3, -1, 0, S_PLAIN, L_HUB, K_ALL);
    } else {
      // Closed, and one sector still says what happened: the chosen one, or the one main refused.
      for (let i = 0; i < RING_SECTORS; i++) sector[i] = 0;
      const i = this.flashSector;
      // The chosen one is on for two steps, off for one, on for two; a refusal is on every other step.
      const on = this.flash === FLASH_TAKEN ? this.reduced || this.tick - this.flashFrom !== 2 : blinkOn;
      if (i >= 0 && i < RING_SECTORS && on) {
        sector[i] = this.flash === FLASH_TAKEN ? 2 + 4 : 1;
        this.sectorMarks(i, reach, this.flash === FLASH_TAKEN ? 4 : 5, words);
      }
    }
    this.drawn = this.n / INSTANCE_FLOATS;
    if (this.n <= INSTANCE_FLOATS && !open) { this.drawn = 0; return false; }

    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.n);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.uniform1i(p.uniforms['uAtlas']!, 0);
    // Every uniform goes up as an array made once: a fraction handed to a GL call one at a time is put in a box
    // on the way (measured here: 12 bytes each), and an array is not.
    const u = this.uniform;
    u[U_TARGET] = width; u[U_TARGET + 1] = height;
    u[U_CENTRE] = this.cx; u[U_CENTRE + 1] = this.cy;
    // The dotted circle (none once the ring has closed), the arcs' radius and thickness, and how far out the ring reaches.
    u[U_RADII] = open ? G.chooseU : 0; u[U_RADII + 1] = band; u[U_RADII + 2] = G.bandT; u[U_RADII + 3] = open ? plate : band + G.bandT + 1;
    const pull = ring.pull;
    u[U_NEEDLE] = pull[0]!; u[U_NEEDLE + 1] = pull[1]!; u[U_NEEDLE + 2] = open ? pull[2]! : 0;
    u[U_GAIN] = gain; u[U_GAIN + 1] = open ? G.knock * gain : 0;
    u[U_UNIT] = k;
    gl.uniform2fv(p.uniforms['uTarget']!, u, U_TARGET, 2);
    gl.uniform2fv(p.uniforms['uCentre']!, u, U_CENTRE, 2);
    gl.uniform4fv(p.uniforms['uRadii']!, u, U_RADII, 4);
    gl.uniform3fv(p.uniforms['uNeedle']!, u, U_NEEDLE, 3);
    gl.uniform2fv(p.uniforms['uGain']!, u, U_GAIN, 2);
    gl.uniform1fv(p.uniforms['uUnit']!, u, U_UNIT, 1);
    gl.uniform1fv(p.uniforms['uSector']!, sector);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.drawn);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return true;
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.corner);
    gl.deleteBuffer(this.buffer);
    gl.deleteTexture(this.atlas);
    gl.deleteProgram(this.program.program);
  }
}
