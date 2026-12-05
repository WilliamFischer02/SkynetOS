import { HOLOGRAM_PALETTE } from '@shared/hologram.js';
import { INK_COUNT, INK_STEP, TRAIL_INKS } from '@shared/workbench-orbits.js';
import { QUAD, bindAttrib, createBuffer, createProgram, type Buffer, type Program } from './gl.js';

/**
 * The post pass: the intensity picture becomes the JARVIS orb.
 *
 * Everything before this is grey light in a texture. Here it is quantised through a 4x4 ordered
 * Bayer dither onto the six blues (or ambers, on a fault) at 1:1 device pixels, with the shaded
 * disc that made the old sphere read as glass, a halo that grows while LISTENING, and the odd-row
 * scanline. That is the same recipe as `renderSphere` (packages/shared/hologram.ts), so the orb
 * William liked is the orb he gets, at four times the pixels.
 *
 * The audio reaction (2026-11-11, packages/shared/holo-reaction.ts) adds, all analytic, all
 * through the same dither (no blur, no texture filtering, nothing off the palette):
 *  - a Fresnel rim on the glass, breathing with the intensity;
 *  - the microphone's inward rim: light drawn in from the limb, broken into inward spikes;
 *  - JARVIS's outward twist: a corona of spikes swirled into a spiral by distance, longer at the
 *    latitudes whose band is loud;
 *  - the highs' crackle on lit pixels; a soft bloom at the limb; the dither's amplitude.
 * Every new uniform left at its default (0, and 1 for the dither) is the orb exactly as it was,
 * except at the very edge: the last few pixels of the canvas fade to black, so nothing (a wisp, a
 * trail, the halo) is ever cut off in a straight line along the square.
 */

const VERTEX = `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
uniform sampler2D uScene;
uniform vec3 uPalette[7];
uniform float uBright;
uniform vec2 uCentre;
uniform float uRadius;
uniform float uDisc;
uniform float uHalo;
uniform float uScan;
uniform float uFlicker;
uniform float uFresnel;
uniform float uRimIn;
uniform float uTwistOut;
uniform float uSpin;
uniform float uSparkle;
uniform float uTick;
uniform float uBloom;
uniform float uDither;
uniform float uBands[8];
uniform float uInk;
uniform vec3 uInks[${INK_COUNT * 3}];
out vec4 o;
float bayer(ivec2 p) {
  int x = p.x & 3;
  int y = p.y & 3;
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return float(m[y * 4 + x]) / 16.0;
}
// An integer hash, 0..1: exact at any float precision.
float hash12(vec2 p) {
  uvec2 q = uvec2(ivec2(p)) * uvec2(0x8da6b343u, 0xd8163841u);
  uint h = q.x ^ q.y;
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  return float(h & 0xffffu) / 65535.0;
}
// Value noise around a ring of cells, periodic in the angle so there is no seam at +-pi.
float ringNoise(float a, float cells, float seed) {
  float x = fract(a / 6.2831853) * cells;
  float i0 = floor(x);
  float f = x - i0;
  float i1 = mod(i0 + 1.0, cells);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash12(vec2(i0, seed)), hash12(vec2(i1, seed)), f);
}
// The band of a latitude (0 at the equator .. 1 at the poles), as globe.ts maps them.
float bandAt(float lat01) {
  float f = clamp(lat01, 0.0, 1.0) * 8.0;
  int b0 = int(min(floor(f), 7.0));
  int b1 = min(b0 + 1, 7);
  return mix(uBands[b0], uBands[b1], fract(f));
}
void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 uv = vUv;
  if (uFlicker > 0.5) uv.x -= 1.0 / float(textureSize(uScene, 0).x);
  vec4 sc = texture(uScene, uv);
  float s = sc.r;
  float i = s;
  vec2 d = (px - uCentre) / uRadius;
  float d2 = dot(d, d);
  if (d2 <= 1.0) {
    float nz = sqrt(1.0 - d2);
    float lit = clamp(0.3 + 0.7 * (-0.45 * d.x + 0.5 * d.y + 0.55 * nz), 0.0, 1.0);
    float rim = d2 > 0.82 ? 0.25 : 0.0;
    i += (lit + rim) * uDisc;
    i += pow(1.0 - nz, 3.0) * uFresnel;
    if (uRimIn > 0.003) {
      float r = sqrt(d2);
      float spike = ringNoise(atan(d.y, d.x) - uSpin * 0.5, 40.0, 3.0);
      float reach = uRimIn * (0.05 + 0.2 * spike * spike * spike);
      float k = clamp((r - (1.0 - reach)) / max(reach, 0.001), 0.0, 1.0);
      i += k * k * uRimIn * 0.4;
    }
  } else {
    float r = sqrt(d2);
    if (uHalo > 0.0) {
      float ring = exp(-pow((r - (1.0 + 0.3 * uHalo)) * 5.0, 2.0));
      float glow = exp(-(r - 1.0) * 4.0);
      i += (ring * 0.4 + glow * 0.25) * uHalo;
    }
    if (uBloom > 0.0) i += exp(-(r - 1.0) * 7.0) * uBloom;
    if (uTwistOut > 0.003 && r < 1.8) {
      float band = bandAt(asin(clamp(abs(d.y) / r, 0.0, 1.0)) / 1.5707963);
      float a = atan(d.y, d.x) + (r - 1.0) * 2.4 * uTwistOut + uSpin;
      float spike = ringNoise(a, 56.0, 11.0);
      spike *= spike;
      float len = uTwistOut * (0.04 + (0.15 + 0.3 * band) * spike * spike);
      float k = clamp(1.0 - (r - 1.0) / max(len, 0.001), 0.0, 1.0);
      i += k * k * uTwistOut * 0.45;
    }
  }
  // The crackle rides the lines (the scene's own light), never the glass disc.
  if (uSparkle > 0.003 && s > 0.06) {
    float h = hash12(px + vec2(uTick * 7.0, uTick * 13.0));
    i += (h - 0.5) * 0.28 * uSparkle * min(1.0, s * 3.0);
  }
  // Nothing reaches the canvas's edge: the last few device pixels fade every light to black, so a
  // wisp, a trail, the halo or the corona never ends in a straight cut along the square.
  vec2 size = vec2(textureSize(uScene, 0));
  float edge = min(min(px.x, px.y), min(size.x - px.x, size.y - px.y));
  i *= smoothstep(2.0, 2.0 + max(8.0, 0.05 * min(size.x, size.y) * 0.5), edge);
  i *= uBright;
  if (uFlicker > 0.5) i *= 0.8;
  float level = floor(clamp(i, 0.0, 1.0) * 6.0 + 0.5 + (bayer(ivec2(px)) - 0.5) * uDither);
  // INKS (2026-12-05, docs/14 § Islands and inks): where most of the scene's light is a trail's ink
  // (green and blue short of red, globe.ts LIGHT_FRAGMENT), the pixel is that ink's shade for the
  // same level, the darkest three of seven: one of a fixed list, dithered as the blues are.
  if (uInk > 0.5) {
    float dg = max(sc.r - sc.g, 0.0);
    float db = max(sc.r - sc.b, 0.0);
    float inked = length(vec2(dg, db));
    if (inked > 0.002 && inked > 0.5 * s) {
      int ink = int(clamp(floor(atan(db, dg) / ${INK_STEP.toFixed(7)} + 0.5), 0.0, ${(INK_COUNT - 1).toFixed(1)}));
      int shade = int(clamp(level, 0.0, 3.0));
      if (i <= 0.004) shade = 0;
      if (uScan > 0.5 && (int(px.y) & 1) == 1 && shade > 1) shade -= 1;
      o = vec4(shade == 0 ? uPalette[0] : uInks[ink * 3 + shade - 1], 1.0);
      return;
    }
  }
  int idx = int(clamp(level, 0.0, 6.0));
  if (i <= 0.004) idx = 0;
  if (uScan > 0.5 && (int(px.y) & 1) == 1 && idx > 1) idx -= 1;
  o = vec4(uPalette[idx], 1.0);
}`;

export interface PostUniforms {
  palette: readonly string[];
  bright: number;
  /** Device pixels, GL origin (bottom-left). */
  centre: [number, number];
  radius: number;
  disc: number;
  halo: number;
  scan: boolean;
  flicker: boolean;
  /* The audio reaction (2026-11-11). Each left out is the orb as it was. */
  /** Limb glow on the glass, 0..~0.4. */
  fresnel?: number;
  /** 0..1 the microphone: the inward rim and spikes. */
  rimIn?: number;
  /** 0..1 JARVIS's voice: the outward twisted corona. */
  twistOut?: number;
  /** Radians: the corona's turn (the reaction's motion clock). */
  spin?: number;
  /** 0..1 the highs: crackle on lit pixels. */
  sparkle?: number;
  /** A frame counter (wrapped): reseeds the crackle. */
  tick?: number;
  /** Soft glow just outside the limb. */
  bloom?: number;
  /** Dither amplitude: 1 is the original ordered dither. */
  dither?: number;
  /** The eight smoothed bands, for the corona's length by latitude. */
  bands?: readonly number[];
}

function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
}

const num = (v: number | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export class Post {
  private readonly program: Program;
  private readonly quad: Buffer;
  private paletteKey = '';
  private paletteOf: readonly string[] | null = null;
  private readonly paletteData = new Float32Array(21);
  private readonly bandData = new Float32Array(8);
  /** The trails' inks, three shades each (workbench-orbits.ts `TRAIL_INKS`): constant, uploaded each draw as the palette is. */
  private readonly inkData = new Float32Array(INK_COUNT * 9);

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, ['aPos'], [
      'uScene', 'uPalette', 'uBright', 'uCentre', 'uRadius', 'uDisc', 'uHalo', 'uScan', 'uFlicker',
      'uFresnel', 'uRimIn', 'uTwistOut', 'uSpin', 'uSparkle', 'uTick', 'uBloom', 'uDither', 'uBands', 'uInk', 'uInks'
    ]);
    this.quad = createBuffer(gl, QUAD);
    TRAIL_INKS.forEach((shades, k) => shades.forEach((hex, s) => this.inkData.set(hexToRgb(hex), (k * 3 + s) * 3)));
  }

  draw(scene: WebGLTexture, u: PostUniforms): void {
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.uniform1i(p.uniforms['uScene']!, 0);
    // The palette is one of a few frozen lists (hologram.ts `paletteFor`): the same list is the same colours, so its
    // string is made only when the list is another one, not on every frame. What is uploaded is what always was.
    const key = u.palette === this.paletteOf ? this.paletteKey : u.palette.join(',');
    this.paletteOf = u.palette;
    if (key !== this.paletteKey) {
      this.paletteKey = key;
      for (let i = 0; i < 7; i++) {
        const [r, g, b] = hexToRgb(u.palette[i] ?? u.palette[u.palette.length - 1] ?? '#000000');
        this.paletteData[i * 3] = r; this.paletteData[i * 3 + 1] = g; this.paletteData[i * 3 + 2] = b;
      }
    }
    gl.uniform3fv(p.uniforms['uPalette']!, this.paletteData);
    gl.uniform1f(p.uniforms['uBright']!, u.bright);
    gl.uniform2f(p.uniforms['uCentre']!, u.centre[0], u.centre[1]);
    gl.uniform1f(p.uniforms['uRadius']!, Math.max(1, u.radius));
    gl.uniform1f(p.uniforms['uDisc']!, u.disc);
    gl.uniform1f(p.uniforms['uHalo']!, u.halo);
    gl.uniform1f(p.uniforms['uScan']!, u.scan ? 1 : 0);
    gl.uniform1f(p.uniforms['uFlicker']!, u.flicker ? 1 : 0);
    gl.uniform1f(p.uniforms['uFresnel']!, num(u.fresnel, 0));
    gl.uniform1f(p.uniforms['uRimIn']!, num(u.rimIn, 0));
    gl.uniform1f(p.uniforms['uTwistOut']!, num(u.twistOut, 0));
    gl.uniform1f(p.uniforms['uSpin']!, num(u.spin, 0) % (Math.PI * 2));
    gl.uniform1f(p.uniforms['uSparkle']!, num(u.sparkle, 0));
    gl.uniform1f(p.uniforms['uTick']!, num(u.tick, 0) % 4096);
    gl.uniform1f(p.uniforms['uBloom']!, num(u.bloom, 0));
    gl.uniform1f(p.uniforms['uDither']!, num(u.dither, 1));
    for (let b = 0; b < 8; b++) this.bandData[b] = num(u.bands?.[b], 0);
    gl.uniform1fv(p.uniforms['uBands']!, this.bandData);
    // The inks are the blue palette's: on a fault's ambers a trail is grey light, as it always was.
    gl.uniform1f(p.uniforms['uInk']!, u.palette[0] === HOLOGRAM_PALETTE[0] ? 1 : 0);
    gl.uniform3fv(p.uniforms['uInks']!, this.inkData);
    bindAttrib(gl, p.attribs['aPos']!, this.quad, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  destroy(): void {
    this.gl.deleteBuffer(this.quad.buffer);
    this.gl.deleteProgram(this.program.program);
  }
}

/*
 * ── At a fraction (2026-11-30, docs/14-WORKBENCH.md § Fullscreen) ────────────────────────────────
 *
 * In the Workbench layout the intensity pass and the post pass above are rendered at 1/N of the
 * canvas each way, and this pass draws the result to the canvas: device pixel (x, y) takes rendered
 * pixel (x / N, y / N) by integer division, with `texelFetch`, so there is no sampler, no filter
 * and no fractional coordinate anywhere. Every rendered pixel is an N x N block of whole device
 * pixels, anchored at the canvas's bottom-left; where the canvas is not a multiple of N the last row
 * or column of blocks is cropped. The dither's 4 x 4 cell and the odd-row scanline are whole blocks
 * too, which is the point: it is the same picture as a smaller window's, drawn larger.
 */
const UPSCALE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uTex;
uniform int uN;
out vec4 o;
void main() {
  o = texelFetch(uTex, ivec2(gl_FragCoord.xy) / uN, 0);
}`;

/** The sources, for the test that holds them to the rule (no WebGL in a test). */
export const UPSCALE_PROGRAM = { vertex: VERTEX, fragment: UPSCALE_FRAGMENT } as const;
/** The post pass's sources, for the test that holds the inks to the rule (test/workbench-trails.test.ts). */
export const POST_PROGRAM = { vertex: VERTEX, fragment: FRAGMENT } as const;

export class Upscale {
  private readonly program: Program;
  private readonly quad: Buffer;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, UPSCALE_FRAGMENT, ['aPos'], ['uTex', 'uN']);
    this.quad = createBuffer(gl, QUAD);
  }

  /** Draw `texture` to whatever is bound, each of its pixels `n` device pixels a side. */
  draw(texture: WebGLTexture, n: number): void {
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(p.uniforms['uTex']!, 0);
    gl.uniform1i(p.uniforms['uN']!, Math.max(1, Math.round(n)));
    bindAttrib(gl, p.attribs['aPos']!, this.quad, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  destroy(): void {
    this.gl.deleteBuffer(this.quad.buffer);
    this.gl.deleteProgram(this.program.program);
  }
}
