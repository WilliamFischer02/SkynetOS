import type { ReactionFrame } from '@shared/holo-reaction.js';
import { LEVEL_BANDS } from '@shared/speech-levels.js';
import { bindAttrib, createBuffer, createProgram, globeScale, updateBuffer, type Buffer, type Program } from './gl.js';

/**
 * The HUD around the orb (2026-11-11): a faint spectrum ring, pulsing concentric rings and an
 * oscilloscope ribbon under it. They are GL_LINES drawn into the INTENSITY target, so post.ts
 * dithers them onto the same six blues (amber on a fault) as the grid, at 1:1 device pixels: one
 * picture, not a sticker on top, and nothing off the palette.
 *
 *  - Spectrum ring: 96 radial ticks at 1.22 globe radii. A tick shows the band that pushes the
 *    globe's latitude at its angle (band 0 at the equator, 7 at the poles, as globe.ts maps them).
 *    JARVIS's voice draws it OUTWARD, the microphone INWARD (the two-input model); every eighth
 *    tick is a longer dial mark.
 *  - Pulse rings: three dashed rings travelling outward from the limb, or INWARD while LISTENING
 *    (the microphone draws in), at the state's speed; their phase is accumulated so a change of
 *    direction never jumps. Reduced motion holds them still.
 *  - Oscilloscope ribbon: three strands under the orb, a sum of sines weighted by the smoothed
 *    bands, tapered at both ends.
 *
 * Geometry is built on the CPU from the ReactionFrame (pure: `buildSpectrum`, `buildPulses`,
 * `buildRibbon`; test/hud.test.ts), in globe radii about the centre. The vertex shader places it,
 * aspect-corrected, and adds the noise displacement: 3D simplex noise (the same lattice and hash
 * as `simplex3` in holo-reaction.ts) along each vertex's own direction, scaled by turbulence.
 *
 * Nothing reaches the canvas's edge (2026-11-11, William: "lines pooling, cut off in a square shape
 * at the bottom of the globe"). Every layer is fitted to the drawable box (`hudBounds`: the canvas
 * in globe radii, less `HUD_EDGE_MARGIN_PX`), with the noise's reach counted in: the spectrum's
 * ticks are shortened, the rings travel less, and the ribbon gives up swing first, then rises, and
 * is hidden when there is no room for it, never clipped (`fitRibbon`).
 */

/** Floats per vertex: x, y (globe radii), intensity, displacement direction dx, dy (× weight). */
export const HUD_FLOATS = 5;

export const SPECTRUM_TICKS = 96;
export const SPECTRUM_R = 1.22;
export const PULSE_RINGS = 3;
export const PULSE_SEGMENTS = 96;
/** Every sixth segment is a gap: the dashes. */
const PULSE_DASH = 6;
export const PULSE_FROM = 1.06;
export const PULSE_TRAVEL = 0.46;
/** One ring's travel at speed 1. LISTENING (2.5) is 1.6 s, THINKING (4) 1 s, idle (0.5) 8 s. */
export const PULSE_MS = 4000;
export const RIBBON_STRANDS = 3;
export const RIBBON_SAMPLES = 96;
export const RIBBON_Y = -1.42;
export const RIBBON_HALF = 0.95;
export const RIBBON_AMP = 0.14;
/** How far the vertex shader's noise can move a vertex: globe radii at full turbulence, weight 1. */
export const HUD_NOISE_REACH = 0.07;
/** No HUD vertex comes nearer the canvas's edge than this many device pixels, noise included. */
export const HUD_EDGE_MARGIN_PX = 12;
/** The ribbon's least swing worth drawing, and the highest its line may rise (it would sit on the ring). */
export const RIBBON_MIN_AMP = 0.04;
export const RIBBON_HIGHEST = 1.3;

const SPECTRUM_VERTS = SPECTRUM_TICKS * 2;
const PULSE_VERTS = PULSE_RINGS * (PULSE_SEGMENTS - Math.floor(PULSE_SEGMENTS / PULSE_DASH)) * 2;
const RIBBON_VERTS = RIBBON_STRANDS * (RIBBON_SAMPLES - 1) * 2;
export const HUD_MAX_VERTS = SPECTRUM_VERTS + PULSE_VERTS + RIBBON_VERTS;

/** The drawable box, centre to edge, in globe radii, with the edge margin already taken off. */
export interface HudBounds {
  halfW: number;
  halfH: number;
}

/**
 * The box the HUD may draw in, for a canvas whose globe radius is `scale` in NDC-y (gl.ts
 * `globeScale`), `aspect` wide and `heightPx` device pixels tall: the HUD's units are globe radii,
 * so the edges are 1 / scale up and down and aspect / scale across, less the margin.
 */
export function hudBounds(scale: number, aspect: number, heightPx: number): HudBounds {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const radiusPx = (s * Math.max(1, Number.isFinite(heightPx) ? heightPx : 1)) / 2;
  const margin = HUD_EDGE_MARGIN_PX / radiusPx;
  return { halfW: Math.max(0, a / s - margin), halfH: Math.max(0, 1 / s - margin) };
}

/** The 480 px square window, for callers (and tests) that do not say. */
export const DEFAULT_HUD_BOUNDS: Readonly<HudBounds> = Object.freeze(hudBounds(globeScale(480, 480), 1, 480));

export interface HudOptions {
  /** 0..1 over everything: fades while a document is at the centre, dims while voice is off. */
  alpha: number;
  reducedMotion: boolean;
  /** The drawable box (`hudBounds`); the 480 px square when left out. */
  bounds?: HudBounds;
}

const TWO_PI = Math.PI * 2;
const boundsOf = (opts: HudOptions): HudBounds => opts.bounds ?? DEFAULT_HUD_BOUNDS;
/** The largest radius a ring vertex with noise weight `weight` may sit at. */
const ringLimit = (b: HudBounds, weight: number): number => Math.min(b.halfW, b.halfH) - HUD_NOISE_REACH * weight;

/** A band at a ring angle, by the globe's own latitude mapping (globe.ts: |lat| / 90° × 8, clamped). */
export function bandAtAngle(bands: readonly number[], angle: number): number {
  const lat = Math.asin(Math.min(1, Math.abs(Math.sin(angle))));
  const f = (lat / (Math.PI / 2)) * LEVEL_BANDS;
  const fl = Math.floor(f);
  const b0 = Math.min(LEVEL_BANDS - 1, fl);
  const b1 = Math.min(LEVEL_BANDS - 1, fl + 1);
  const v0 = bands[b0] ?? 0;
  const v1 = bands[b1] ?? 0;
  return v0 + (v1 - v0) * (f - fl);
}

function vertex(out: Float32Array, o: number, x: number, y: number, i: number, dx: number, dy: number): number {
  out[o] = x; out[o + 1] = y; out[o + 2] = i; out[o + 3] = dx; out[o + 4] = dy;
  return o + HUD_FLOATS;
}

/** The spectrum ring from offset `o` (floats); returns the next offset. */
export function buildSpectrum(frame: Readonly<ReactionFrame>, opts: HudOptions, out: Float32Array, o = 0): number {
  const lift = 0.08 * frame.intensity;
  const outerMax = ringLimit(boundsOf(opts), 1);
  // No room for the ring at all (a window too small): drawn dark rather than clipped.
  const room = outerMax >= SPECTRUM_R + 0.02 ? 1 : 0;
  for (let t = 0; t < SPECTRUM_TICKS; t++) {
    const a = (t / SPECTRUM_TICKS) * TWO_PI;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const vOut = bandAtAngle(frame.outBands, a);
    const vIn = bandAtAngle(frame.inBands, a);
    const major = t % 8 === 0;
    const base = major ? 0.03 : 0.012;
    const outer = Math.max(0, Math.min(SPECTRUM_R + base + 0.17 * vOut * frame.scale, outerMax));
    const inner = Math.min(SPECTRUM_R - base - 0.12 * vIn * frame.scale, outer);
    const dial = major ? 0.06 : 0;
    const a0 = opts.alpha * room;
    o = vertex(out, o, c * inner, s * inner, a0 * (0.12 + dial + lift + 0.5 * vIn), c * 0.5, s * 0.5);
    o = vertex(out, o, c * outer, s * outer, a0 * (0.12 + dial + lift + 0.55 * vOut), c, s);
  }
  return o;
}

/**
 * The pulse rings at `phase` (accumulated ring cycles; it falls while the rings travel inward).
 * A ring is born and dies dark (sin over its travel), so either direction starts from nothing.
 */
export function buildPulses(frame: Readonly<ReactionFrame>, phase: number, opts: HudOptions, out: Float32Array, o = 0): number {
  // The rings travel less in a small window rather than pile up against its edge.
  const reach = Math.min(PULSE_TRAVEL + 0.1 * (frame.scale - 1), ringLimit(boundsOf(opts), 0.6) - PULSE_FROM);
  const strength = reach > 0.05 ? opts.alpha * (0.035 + 0.2 * frame.intensity) : 0;
  for (let j = 0; j < PULSE_RINGS; j++) {
    const p0 = opts.reducedMotion ? (j + 0.5) / PULSE_RINGS : phase + j / PULSE_RINGS;
    const p = p0 - Math.floor(p0);
    const r = PULSE_FROM + Math.max(0, reach) * p;
    const life = opts.reducedMotion ? 0.6 : Math.sin(Math.PI * p);
    const i = strength * life;
    const spin = j * 0.4 + (opts.reducedMotion ? 0 : phase * 0.3);
    for (let s = 0; s < PULSE_SEGMENTS; s++) {
      if (s % PULSE_DASH === PULSE_DASH - 1) continue;
      const a0 = (s / PULSE_SEGMENTS) * TWO_PI + spin;
      const a1 = ((s + 1) / PULSE_SEGMENTS) * TWO_PI + spin;
      const c0 = Math.cos(a0); const s0 = Math.sin(a0);
      const c1 = Math.cos(a1); const s1 = Math.sin(a1);
      o = vertex(out, o, c0 * r, s0 * r, i, c0 * 0.6, s0 * 0.6);
      o = vertex(out, o, c1 * r, s1 * r, i, c1 * 0.6, s1 * 0.6);
    }
  }
  return o;
}

const STRAND_AMP = [1, 0.65, 0.4] as const;
const STRAND_I = [0.34, 0.2, 0.12] as const;
const STRAND_LAG = [0, 0.7, 1.4] as const;
const ribbonY = new Float32Array(RIBBON_SAMPLES);
const ribbonW = new Float32Array(RIBBON_SAMPLES);

/** The ribbon's wave at u (0..1 across) for one strand: −1..1. Exported for the tests. */
export function ribbonWave(frame: Readonly<ReactionFrame>, u: number, lag: number, frozen: boolean): number {
  let sum = 0;
  const t = frozen ? 0 : frame.clock * 0.002;
  for (let b = 0; b < LEVEL_BANDS; b++) {
    const v = frame.bands[b] ?? 0;
    if (v <= 0.001) continue;
    sum += v * Math.sin(TWO_PI * (1.5 + b * 0.85) * u + t * (1 + b * 0.3) + lag + b * 1.3);
  }
  // A small ripple with no audio, so the ribbon breathes with the orb rather than lying dead flat.
  sum += 0.25 * frame.wave * Math.sin(TWO_PI * 2 * u + lag);
  const w = sum / 3;
  return w > 1 ? 1 : w < -1 ? -1 : w;
}

/** Where the ribbon may go: its line (y, globe radii, negative is down), its swing, its half-width. */
export interface RibbonFit {
  y: number;
  amp: number;
  half: number;
  visible: boolean;
}

/**
 * Fit the ribbon inside the box: its lowest point, swing and noise included, stays inside the
 * bottom margin. It keeps its line (`RIBBON_Y`) and gives up swing first; below `RIBBON_MIN_AMP` it
 * rises instead; if that would put it on the ring (`RIBBON_HIGHEST`), or there is no width, it is
 * hidden. Never clipped.
 */
export function fitRibbon(bounds: HudBounds, wantAmp: number): RibbonFit {
  const floor = bounds.halfH - HUD_NOISE_REACH;
  let depth = -RIBBON_Y;
  let amp = Math.min(Math.max(0, wantAmp), floor - depth);
  if (amp < RIBBON_MIN_AMP) { amp = Math.min(Math.max(0, wantAmp), RIBBON_MIN_AMP); depth = floor - amp; }
  const half = Math.min(RIBBON_HALF, bounds.halfW);
  if (depth < RIBBON_HIGHEST || half < 0.2 || !(amp >= 0)) return { y: 0, amp: 0, half: 0, visible: false };
  return { y: -depth, amp, half, visible: true };
}

export function buildRibbon(frame: Readonly<ReactionFrame>, opts: HudOptions, out: Float32Array, o = 0): number {
  const lit = 0.6 + 0.4 * frame.intensity;
  const fit = fitRibbon(boundsOf(opts), RIBBON_AMP * (0.6 + 0.4 * frame.scale));
  const alpha = fit.visible ? opts.alpha : 0;
  for (let k = 0; k < RIBBON_STRANDS; k++) {
    const amp = fit.amp * STRAND_AMP[k]!;
    for (let n = 0; n < RIBBON_SAMPLES; n++) {
      const u = n / (RIBBON_SAMPLES - 1);
      const env = Math.pow(Math.sin(Math.PI * u), 1.5);
      const w = fit.visible ? ribbonWave(frame, u, STRAND_LAG[k]!, opts.reducedMotion) : 0;
      ribbonY[n] = fit.y + amp * env * w;
      ribbonW[n] = alpha * STRAND_I[k]! * lit * (0.45 + 0.55 * Math.min(1, Math.abs(w) * 2.5)) * (0.3 + 0.7 * env);
    }
    for (let n = 0; n < RIBBON_SAMPLES - 1; n++) {
      const u0 = n / (RIBBON_SAMPLES - 1);
      const u1 = (n + 1) / (RIBBON_SAMPLES - 1);
      const e0 = fit.visible ? Math.pow(Math.sin(Math.PI * u0), 1.5) : 0;
      const e1 = fit.visible ? Math.pow(Math.sin(Math.PI * u1), 1.5) : 0;
      o = vertex(out, o, (u0 * 2 - 1) * fit.half, ribbonY[n]!, ribbonW[n]!, 0, e0);
      o = vertex(out, o, (u1 * 2 - 1) * fit.half, ribbonY[n + 1]!, ribbonW[n + 1]!, 0, e1);
    }
  }
  return o;
}

/** Vertex ranges of the three layers in the buffer, so each can be drawn (or timed) alone. */
export interface HudLayout {
  spectrum: { first: number; count: number };
  pulses: { first: number; count: number };
  ribbon: { first: number; count: number };
}

/** All three layers into `out`; returns where each landed. */
export function buildHud(frame: Readonly<ReactionFrame>, pulsePhase: number, opts: HudOptions, out: Float32Array): HudLayout {
  const a = buildSpectrum(frame, opts, out, 0);
  const b = buildPulses(frame, pulsePhase, opts, out, a);
  const c = buildRibbon(frame, opts, out, b);
  const v = (floats: number): number => floats / HUD_FLOATS;
  return {
    spectrum: { first: 0, count: v(a) },
    pulses: { first: v(a), count: v(b - a) },
    ribbon: { first: v(b), count: v(c - b) }
  };
}

/**
 * Advance the pulse rings' phase: outward at the state's speed, inward while LISTENING. Pure.
 */
export function advancePulse(phase: number, frame: Readonly<ReactionFrame>, dtMs: number): number {
  const dt = Number.isFinite(dtMs) ? Math.min(100, Math.max(0, dtMs)) : 0;
  const dir = frame.state === 'listening' ? -1 : 1;
  const next = phase + (dir * dt * frame.speed) / PULSE_MS;
  return next - Math.floor(next);
}

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
in vec2 aPos;
in float aI;
in vec2 aDisp;
uniform vec2 uScale;
uniform float uTurb;
uniform float uTime;
out float vI;

const vec3 GRAD[12] = vec3[12](
  vec3(1.0, 1.0, 0.0), vec3(-1.0, 1.0, 0.0), vec3(1.0, -1.0, 0.0), vec3(-1.0, -1.0, 0.0),
  vec3(1.0, 0.0, 1.0), vec3(-1.0, 0.0, 1.0), vec3(1.0, 0.0, -1.0), vec3(-1.0, 0.0, -1.0),
  vec3(0.0, 1.0, 1.0), vec3(0.0, -1.0, 1.0), vec3(0.0, 1.0, -1.0), vec3(0.0, -1.0, -1.0));

// The corner's gradient: the uint multiply-xorshift of cornerGradient (holo-reaction.ts).
vec3 gradAt(ivec3 c) {
  uint h = (uint(c.x) * 0x8da6b343u) ^ (uint(c.y) * 0xd8163841u) ^ (uint(c.z) * 0xcb1ab31fu);
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  h *= 0x297a2d39u;
  h ^= h >> 15u;
  return GRAD[int(h % 12u)];
}

float corner(vec3 g, vec3 x) {
  float t = max(0.6 - dot(x, x), 0.0);
  t *= t;
  return t * t * dot(g, x);
}

// 3D simplex noise, about -1..1: the same skew, corner order and falloff as simplex3 on the CPU.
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
  float n = corner(gradAt(c), x0)
    + corner(gradAt(c + ivec3(i1)), x0 - i1 + G3)
    + corner(gradAt(c + ivec3(i2)), x0 - i2 + 2.0 * G3)
    + corner(gradAt(c + ivec3(1)), x0 - 1.0 + 3.0 * G3);
  return clamp(32.0 * n, -1.0, 1.0);
}

void main() {
  vec2 p = aPos;
  if (uTurb > 0.001) p += aDisp * (simplex3(vec3(aPos * 2.2, uTime)) * uTurb * ${HUD_NOISE_REACH.toFixed(3)});
  gl_Position = vec4(p * uScale, 0.0, 1.0);
  vI = aI;
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in float vI;
out vec4 o;
void main() {
  o = vec4(vI, vI, vI, vI);
}`;

export interface HudView {
  /** The globe's radius in NDC-y (gl.ts `globeScale`), unmodulated: the HUD does not pulse with bass. */
  scale: number;
  /** width / height. */
  aspect: number;
}

export class Hud {
  private readonly program: Program;
  private readonly buffer: Buffer;
  private readonly data = new Float32Array(HUD_MAX_VERTS * HUD_FLOATS);
  private pulsePhase = 0;
  private layout: HudLayout | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERTEX, FRAGMENT, ['aPos', 'aI', 'aDisp'], ['uScale', 'uTurb', 'uTime']);
    this.buffer = createBuffer(gl, this.data, gl.DYNAMIC_DRAW);
  }

  /** Build this frame's geometry and upload it. */
  update(frame: Readonly<ReactionFrame>, dtMs: number, opts: HudOptions): HudLayout {
    if (!opts.reducedMotion) this.pulsePhase = advancePulse(this.pulsePhase, frame, dtMs);
    this.layout = buildHud(frame, this.pulsePhase, opts, this.data);
    const floats = (this.layout.ribbon.first + this.layout.ribbon.count) * HUD_FLOATS;
    updateBuffer(this.gl, this.buffer, this.data.subarray(0, floats));
    return this.layout;
  }

  /**
   * Draw into whatever target is bound, with the caller's blending (additive in the intensity
   * pass). Leaves its attribute arrays disabled, so no later program inherits them.
   */
  draw(view: HudView, frame: Readonly<ReactionFrame>): void {
    const layout = this.layout;
    if (!layout) return;
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.uniform2f(p.uniforms['uScale']!, view.scale / Math.max(view.aspect, 1e-6), view.scale);
    gl.uniform1f(p.uniforms['uTurb']!, frame.turbulence);
    // The noise clock wraps every 1000 units (over half an hour of the fastest state), keeping
    // the shader's float precision; one seam that rarely is not visible under the dither.
    gl.uniform1f(p.uniforms['uTime']!, (frame.clock * 0.0005) % 1000);
    bindAttrib(gl, p.attribs['aPos']!, this.buffer, 2, HUD_FLOATS, 0);
    bindAttrib(gl, p.attribs['aI']!, this.buffer, 1, HUD_FLOATS, 2);
    bindAttrib(gl, p.attribs['aDisp']!, this.buffer, 2, HUD_FLOATS, 3);
    const total = layout.ribbon.first + layout.ribbon.count;
    gl.drawArrays(gl.LINES, 0, total);
    for (const name of ['aPos', 'aI', 'aDisp']) {
      const loc = p.attribs[name]!;
      if (loc >= 0) gl.disableVertexAttribArray(loc);
    }
  }

  destroy(): void {
    this.gl.deleteBuffer(this.buffer.buffer);
    this.gl.deleteProgram(this.program.program);
  }
}
