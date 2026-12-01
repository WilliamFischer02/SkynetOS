import { ATLAS_COLS, CARD_LIGHT, GLYPH_H, GLYPH_W, INK_FLOATS, LAYER, bakeCardFont, type CardInk } from '@shared/workbench-cards.js';
import { GHOST } from '@shared/workbench-orbits.js';
import { createProgram, type Program } from './gl.js';

/**
 * The card layer: the Workbench's file cards as light (docs/14-WORKBENCH.md § The orbit).
 *
 * packages/shared/workbench-cards.ts lays a card out as rectangles and glyphs in its own whole
 * pixels; this draws them into the INTENSITY target, before the post pass. That is the whole of the
 * holographic treatment's honesty: a card is never a colour, only an amount of light, so the same
 * ordered dither that makes the orb puts it on the same six blues, the post pass's scanline and
 * flicker fall across it as they do across the globe, and at a fraction it is made of the same
 * blocks. There is nothing here that could put an off-palette pixel on the canvas.
 *
 * One program, one instanced draw for every card on screen:
 *
 *   - each primitive is a rectangle of whole picture pixels (the vertex shader is given pixels and
 *     does no arithmetic that could leave them);
 *   - text is Departure Mono's own bitmap (workbench-cards.ts `bakeCardFont`: the face's pixels as
 *     data, the same letters as on the wall), read with `texelFetch`: no sampler, no filter, no
 *     canvas, and nothing that waits for a font to load;
 *   - the blend is `ONE, ONE_MINUS_SRC_ALPHA`: a plate puts out most of what is behind it (the
 *     grid, the wisps, a farther card), and everything else adds its light;
 *   - the globe hides a card PER PIXEL: each fragment runs the sight-line test (`GHOST` of its light
 *     is left where the line from the eye crosses the sphere first, and it puts out nothing there),
 *     so a card coming round the limb is cut by the limb, and inside, one beyond the wall is behind
 *     the wall.
 *
 * Nothing here is drawn, and no GL state is touched after construction, while the Workbench is off.
 */

const VERTEX = `#version 300 es
precision highp float;
in vec2 aCorner;
in vec4 aRect;
in vec4 aTex;
in vec4 aInk;
in vec4 aFx;
uniform vec2 uTarget;
out vec2 vUv;
out vec2 vLocal;
flat out vec4 vInk;
flat out vec4 vFx;
flat out float vGlyph;
void main() {
  vec2 p = aRect.xy + aCorner * aRect.zw;
  gl_Position = vec4(p / uTarget * 2.0 - 1.0, 0.0, 1.0);
  // Card pixels within this primitive, y down from its top.
  vec2 at = vec2(aCorner.x, 1.0 - aCorner.y) * aFx.zw;
  vUv = aTex.xy + at;
  vLocal = aTex.zw + at;
  vInk = aInk;
  vFx = aFx;
  vGlyph = aTex.x;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
in vec2 vLocal;
flat in vec4 vInk;
flat in vec4 vFx;
flat in float vGlyph;
uniform sampler2D uFont;
uniform vec2 uTarget;
uniform vec4 uLens;
uniform float uClear;
uniform float uSweep;
out vec4 o;
float bayer(ivec2 p) {
  int x = p.x & 3;
  int y = p.y & 3;
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return float(m[y * 4 + x]) / 16.0;
}
// packages/shared/workbench-orbits.ts sightGain, per pixel: the fragment is at eye + d * depth.
float seen(float depth) {
  vec2 ndc = gl_FragCoord.xy / uTarget * 2.0 - 1.0;
  vec3 d = vec3(ndc.x * uLens.x, ndc.y * uLens.y, -1.0);
  float a = dot(d, d);
  float b = -uLens.z;
  float c = uLens.z * uLens.z - uLens.w * uLens.w;
  float disc = b * b - a * c;
  if (disc <= 0.0) return 1.0;
  float r = sqrt(disc);
  float far = (-b + r) / a;
  if (c <= 0.0) return far < depth ? ${GHOST.toFixed(2)} : 1.0;
  if (far > 0.0 && far < depth) return ${GHOST.toFixed(2)};
  float near = (-b - r) / a;
  return near > 0.0 && near < depth ? ${GHOST.toFixed(2)} + ${(1 - GHOST).toFixed(2)} * uClear : 1.0;
}
void main() {
  if (vGlyph >= 0.0 && texelFetch(uFont, ivec2(floor(vUv)), 0).a < 0.5) discard;
  ivec2 l = ivec2(floor(vLocal));
  float i = vInk.x;
  float knock = vInk.y;
  // The style, with its coverage (or the interlace's dim rows) in the fraction: style + cover / 2.
  int style = int(floor(vInk.z));
  float cover = fract(vInk.z) * 2.0;
  if (style == 1) {
    // The interlace, and the refresh: a bright pair of rows on its way down the plate.
    if ((l.y & 1) == 1) i *= cover;
    if (l.y == int(vFx.x) || l.y == int(vFx.x) + 1) i += uSweep;
  } else if (style == 2) {
    if (bayer(l) >= cover) discard;
  }
  float g = seen(vInk.w);
  i *= g * vFx.y;
  // What the globe hides puts out nothing of what is in front of it; coming up through the glass, as much as it shows.
  knock *= (g - ${GHOST.toFixed(2)}) / ${(1 - GHOST).toFixed(2)};
  o = vec4(i, i, i, knock);
}`;

/** The sources and the names looked up, for the test that holds them to the rule (a test has no WebGL). */
export const CARD_PROGRAM = {
  vertex: VERTEX, fragment: FRAGMENT,
  attribs: ['aCorner', 'aRect', 'aTex', 'aInk', 'aFx'],
  uniforms: ['uTarget', 'uFont', 'uLens', 'uClear', 'uSweep']
} as const;

const INSTANCE_FLOATS = 16;

export interface CardPlace {
  /** The card's left edge and the row of its place on the orbit, picture pixels (x right, y up). */
  x: number;
  baseY: number;
  /** One card pixel in picture pixels, and the card's height and rise (card pixels), which put its top `(h + rise + 1) * k` above `baseY`. */
  k: number;
  h: number;
  rise: number;
  /** View depth of the card, for the sight line. */
  depth: number;
  /** Everything it shows is multiplied by this (depth, how much of it is there); its plate puts out `solid` of what it would. */
  gain: number;
  solid: number;
  /** The refresh's row. */
  sweep: number;
  /** Whole picture pixels the echo behind and the brackets in front are shifted by. */
  backX: number;
  backY: number;
  frontX: number;
  frontY: number;
}

export class CardLayer {
  private readonly program: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly corner: WebGLBuffer;
  private readonly instances: WebGLBuffer;
  private data = new Float32Array(INSTANCE_FLOATS * 2048);
  private capacity = 0;
  private n = 0;
  private readonly font: WebGLTexture;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const P = CARD_PROGRAM;
    this.program = createProgram(gl, P.vertex, P.fragment, [...P.attribs], [...P.uniforms]);
    const vao = gl.createVertexArray();
    const corner = gl.createBuffer();
    const instances = gl.createBuffer();
    const font = gl.createTexture();
    if (!vao || !corner || !instances || !font) throw new Error('COULD NOT CREATE THE CARD LAYER');
    this.vao = vao; this.corner = corner; this.instances = instances; this.font = font;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const a = this.program.attribs;
    gl.enableVertexAttribArray(a['aCorner']!);
    gl.vertexAttribPointer(a['aCorner']!, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    (['aRect', 'aTex', 'aInk', 'aFx'] as const).forEach((name, k) => {
      const loc = a[name]!;
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, k * 16);
      gl.vertexAttribDivisor(loc, 1);
    });
    // Its own vertex array: nothing it enables is left on for the globe's draws.
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    // The font: one byte a pixel, 255 lit. Nearest, and read with texelFetch.
    const { data, width, height } = bakeCardFont();
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i++) { const v = data[i]!; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = v; }
    gl.bindTexture(gl.TEXTURE_2D, font);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  begin(): void { this.n = 0; }

  /** How many primitives this frame holds so far. */
  get count(): number { return this.n / INSTANCE_FLOATS; }

  /** One card's ink, placed on the picture. */
  add(ink: CardInk, at: CardPlace): void {
    const count = ink.count;
    if (this.n + count * INSTANCE_FLOATS > this.data.length) {
      let size = this.data.length * 2;
      while (size < this.n + count * INSTANCE_FLOATS) size *= 2;
      const next = new Float32Array(size);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    const s = ink.data;
    const k = at.k;
    const top = at.baseY + (at.h + at.rise + 1) * k;
    let n = this.n;
    for (let p = 0; p < count; p++) {
      const o = p * INK_FLOATS;
      const x = s[o]!, y = s[o + 1]!, w = s[o + 2]!, h = s[o + 3]!, glyph = s[o + 4]!, layer = s[o + 9]!;
      const dx = layer === LAYER.back ? at.backX : layer === LAYER.front ? at.frontX : 0;
      const dy = layer === LAYER.back ? at.backY : layer === LAYER.front ? at.frontY : 0;
      d[n++] = at.x + x * k + dx;
      d[n++] = top - (y + h) * k + dy;
      d[n++] = w * k;
      d[n++] = h * k;
      // The atlas cell (or -1: a rectangle), and where this primitive is on its card.
      d[n++] = glyph >= 0 ? (glyph % ATLAS_COLS) * GLYPH_W : -1;
      d[n++] = glyph >= 0 ? Math.floor(glyph / ATLAS_COLS) * GLYPH_H : 0;
      d[n++] = x;
      d[n++] = y;
      // Intensity; what it puts out; the style, with its coverage packed into the fraction; the depth.
      d[n++] = s[o + 5]!;
      d[n++] = s[o + 6]! * at.solid;
      d[n++] = s[o + 7]! + Math.min(0.49, s[o + 8]! * 0.5);
      d[n++] = at.depth;
      d[n++] = at.sweep;
      d[n++] = at.gain;
      d[n++] = w;
      d[n++] = h;
    }
    this.n = n;
  }

  /**
   * Draw everything added since `begin` into whatever is bound, `width` x `height` picture pixels.
   * `lens` is what the sight-line test needs: 1 / fx, 1 / fy, the eye's z, the sphere's radius; and
   * `clear`, how far the glass has cleared (workbench-orbits.ts `sightGain`).
   * Leaves the blend as the intensity pass has it (`ONE, ONE`) and no vertex array bound.
   */
  flush(width: number, height: number, invFx: number, invFy: number, eyeZ: number, sphere: number, clear: number): void {
    if (this.n <= 0) return;
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    if (this.data.length > this.capacity) { gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW); this.capacity = this.data.length; }
    else gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.n);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.font);
    gl.uniform1i(p.uniforms['uFont']!, 0);
    gl.uniform2f(p.uniforms['uTarget']!, width, height);
    gl.uniform4f(p.uniforms['uLens']!, invFx, invFy, eyeZ, sphere);
    gl.uniform1f(p.uniforms['uClear']!, clear);
    gl.uniform1f(p.uniforms['uSweep']!, CARD_LIGHT.sweep);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n / INSTANCE_FLOATS);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.corner);
    gl.deleteBuffer(this.instances);
    gl.deleteTexture(this.font);
    gl.deleteProgram(this.program.program);
  }
}
