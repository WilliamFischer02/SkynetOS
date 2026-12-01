import { approach, simplex3 } from '@shared/holo-reaction.js';
import { apply3, createBuffer, mul3, rotationX, rotationZ, updateBuffer, type Buffer, type Mat3 } from './gl.js';

/**
 * The blue wisps: a few hundred particles on tilted elliptical orbits around the globe, each
 * trailing a short tail, blended additively so where they cross they glow. Positions are computed
 * on the CPU every frame (a few thousand numbers) and uploaded as one dynamic buffer of GL_LINES.
 *
 * Also the orbits the scene's icons ride: `orbitAt` is exported so an item can sit in the flow
 * of the tendrils rather than beside it.
 *
 * The audio reaction (2026-11-11, packages/shared/holo-reaction.ts): wisps SPAWN with energy (at
 * rest about two in three are out; with a voice they all are, each new one fading in and rising
 * from near the surface), the mids' turbulence displaces them through a 3D simplex field, JARVIS's
 * own voice twists the outer ones into a spiral and pushes them out, and the microphone draws them
 * in. Their clock is accumulated, so a change of speed (THINKING slows them) never makes them jump.
 */

export const WISP_COUNT = 360;
export const TRAIL = 7;
const TRAIL_DT_MS = 42;

/** Share of wisps out at rest, and how much energy adds (past 1, every one is fully out). */
export const SPAWN_REST = 0.65;
export const SPAWN_GAIN = 0.45;
/** The fade band around each wisp's threshold. */
const SPAWN_SOFT = 0.12;
/** A wisp still fading in rides this far down its orbit (×radius), rising as it brightens. */
const SPAWN_RISE_FROM = 0.84;
/** Noise displacement at full turbulence, as a fraction of the radius. */
const WISP_TURBULENCE = 0.14;
/** Spiral twist at full voice, radians per unit of radius beyond the surface. */
const WISP_TWIST = 1.6;
/** Outward push at full voice, inward pull at a full microphone. */
const WISP_PUSH = 0.06;
const WISP_PULL = 0.1;

export interface Orbit {
  tilt: Mat3;
  radius: number;
  /** radians per ms */
  speed: number;
  phase: number;
  /** 0..1 how bright the head is */
  glow: number;
  /** Ellipse squash along the orbit's local z. */
  squash: number;
}

/** A deterministic orbit from a seed, so the same item always rides the same path. */
export function orbitFor(seed: number): Orbit {
  let s = (seed >>> 0) || 1;
  const rand = (): number => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const tx = (rand() - 0.5) * 1.3;
  const tz = (rand() - 0.5) * 2.4;
  return {
    tilt: mul3(rotationZ(tz), rotationX(tx)),
    radius: 1.08 + rand() * 0.5,
    speed: (0.00035 + rand() * 0.00055) * (rand() < 0.5 ? 1 : -1),
    phase: rand() * Math.PI * 2,
    glow: 0.35 + rand() * 0.65,
    squash: 0.72 + rand() * 0.28
  };
}

/** Where an orbit is at time `t` (ms), before the view rotation. `spread` scales the radius. */
export function orbitAt(o: Orbit, t: number, spread = 1): [number, number, number] {
  const a = o.phase + o.speed * t;
  return apply3(o.tilt, [Math.cos(a) * o.radius * spread, 0, Math.sin(a) * o.radius * o.squash * spread]);
}

/** Each wisp's spawn threshold, evenly spread over 0..1 (the golden-ratio sequence). */
export function spawnThreshold(index: number): number {
  const v = index * 0.6180339887498949;
  return v - Math.floor(v);
}

/** How far out a wisp is (0 hidden … 1 fully out) when `share` of them are spawned. */
export function spawnAlpha(threshold: number, share: number): number {
  const a = (share - threshold) / SPAWN_SOFT + 0.5;
  return a > 0 ? (a < 1 ? a : 1) : 0;
}

/** One frame's inputs to the trail fill. */
export interface WispFill {
  /** The wisps' own clock, ms (accumulated at their speed). */
  clock: number;
  /** 0..1 loudness: brighter, longer tails. */
  energy: number;
  /** Every orbit pushed out (LISTENING breathes them out). */
  spread: number;
  /** Spawned share, 0..~1.1. */
  share: number;
  /** 0..1 noise displacement. */
  turbulence: number;
  /** Noise time, in noise units. */
  noiseT: number;
  /** 0..1 JARVIS's voice: spiral twist and outward push. */
  twist: number;
  /** 0..1 the microphone: inward pull. */
  pull: number;
}

/*
 * Scratch for the orbit maths: the point being placed. A typed array, not three `let`s: a module's
 * variable lives in a context slot, and a fraction stored there is put in a box on the heap, every
 * time. Three of them, written for every point of every trail, were 130 KB of garbage a frame
 * (measured 2026-11-30, tools/workbench-probe.mjs combined --heap-profile). The arithmetic below is
 * the arithmetic it always was, in the order it always was: the picture is the same to the bit.
 */
/** 0..2 the point; 3 the noise `deform` reads; 4 the time and 5 the spread `placeOn` reads. */
const P = new Float64Array(6);

/** The orbit's point at time `P[4]`, its radius scaled by `P[5]`, into the scratch. */
function placeOn(o: Orbit): void {
  const t = P[4]!, rad = P[5]!;
  const a = o.phase + o.speed * t;
  const lx = Math.cos(a) * o.radius * rad;
  const lz = Math.sin(a) * o.radius * o.squash * rad;
  const m = o.tilt;
  P[0] = m[0]! * lx + m[6]! * lz;
  P[1] = m[1]! * lx + m[7]! * lz;
  P[2] = m[2]! * lx + m[8]! * lz;
}

/** Push, pull, noise and twist on the point in the scratch: radial scale, then a turn about y. The noise is `P[3]` (a fraction handed over as an argument would be boxed). */
function deform(f: WispFill): void {
  const noise = P[3]!;
  let px = P[0]!, py = P[1]!, pz = P[2]!;
  const r = Math.sqrt(px * px + py * py + pz * pz);
  const k = (1 + f.turbulence * WISP_TURBULENCE * noise) * (1 + WISP_PUSH * f.twist) * (1 - WISP_PULL * f.pull);
  px *= k; py *= k; pz *= k;
  if (f.twist > 0.001) {
    const a = f.twist * WISP_TWIST * Math.max(0, r * k - 1);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const x = px * c - pz * s;
    pz = px * s + pz * c;
    px = x;
  }
  P[0] = px; P[1] = py; P[2] = pz;
}

/**
 * Fill `out` with the trails as GL_LINES (xyz + weight per vertex) and return the vertex count.
 * Wisps not yet spawned are left out altogether. Pure in its inputs (tested in test/hud.test.ts).
 */
export function fillWisps(orbits: readonly Orbit[], f: WispFill, out: Float32Array): number {
  let o = 0;
  const dt = TRAIL_DT_MS * (1 + f.energy * 0.6);
  const noisy = f.turbulence > 0.001;
  const glowGain = 0.18 + 0.32 * f.energy;
  for (let i = 0; i < orbits.length; i++) {
    const orbit = orbits[i]!;
    const alpha = spawnAlpha(spawnThreshold(i), f.share);
    if (alpha < 0.004) continue;
    if (o + (TRAIL - 1) * 8 > out.length) break;
    const rad = f.spread * (SPAWN_RISE_FROM + (1 - SPAWN_RISE_FROM) * alpha);
    // The noise field is sampled at the head and the tail and blended along the trail: two noise
    // calls a wisp rather than seven, and the trail still bends as one stroke.
    let nHead = 0;
    let nTail = 0;
    P[5] = rad;
    if (noisy) {
      P[4] = f.clock;
      placeOn(orbit);
      nHead = simplex3(P[0]! * 1.4, P[1]! * 1.4, P[2]! * 1.4 + f.noiseT);
      P[4] = f.clock - (TRAIL - 1) * dt;
      placeOn(orbit);
      nTail = simplex3(P[0]! * 1.4, P[1]! * 1.4, P[2]! * 1.4 + f.noiseT);
    }
    P[4] = f.clock;
    placeOn(orbit);
    P[3] = nHead;
    deform(f);
    let ax = P[0]!; let ay = P[1]!; let az = P[2]!;
    for (let k = 1; k < TRAIL; k++) {
      P[4] = f.clock - k * dt;
      placeOn(orbit);
      P[3] = nHead + (nTail - nHead) * (k / (TRAIL - 1));
      deform(f);
      const fade = 1 - k / TRAIL;
      const w = orbit.glow * glowGain * fade * alpha;
      out[o++] = ax; out[o++] = ay; out[o++] = az; out[o++] = w * 1.15;
      out[o++] = P[0]!; out[o++] = P[1]!; out[o++] = P[2]!; out[o++] = w * fade;
      ax = P[0]!; ay = P[1]!; az = P[2]!;
    }
  }
  return o / 4;
}

/** What the renderer hands the wisps each frame. */
export interface WispDrive {
  /** ms since the last frame. */
  dt: number;
  /** 0..1 loudness (the reaction's energy, or the LISTENING halo): brightens, lengthens, spawns. */
  energy: number;
  /** Every orbit pushed outward (LISTENING breathes them out). */
  spread: number;
  /** How fast the wisps' clock runs: 0 holds them still (a fault, reduced motion). */
  speedScale: number;
  /** 0..1 mids: noise displacement. */
  turbulence?: number;
  /** 0..1 JARVIS's voice: outward twist. */
  twist?: number;
  /** 0..1 the microphone: inward pull. */
  pull?: number;
  /** The reaction's motion clock, ms: drives the noise field. */
  motionMs?: number;
}

const unit = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export class Wisps {
  readonly orbits: Orbit[];
  private readonly buffer: Buffer;
  private readonly data: Float32Array;
  private clock = 0;
  private spawn = 0;
  private twist = 0;
  private pull = 0;
  private readonly fill: WispFill = { clock: 0, energy: 0, spread: 1, share: SPAWN_REST, turbulence: 0, noiseT: 0, twist: 0, pull: 0 };

  constructor(private readonly gl: WebGL2RenderingContext, count = WISP_COUNT) {
    this.orbits = [];
    for (let i = 0; i < count; i++) this.orbits.push(orbitFor(0x9e3779b9 ^ (i * 2654435761)));
    // Each particle: TRAIL-1 segments, 2 vertices each, 4 floats each.
    this.data = new Float32Array(count * (TRAIL - 1) * 2 * 4);
    this.buffer = createBuffer(gl, this.data, gl.DYNAMIC_DRAW);
  }

  /**
   * Fill and upload the trails for this frame; returns the vertex count to draw. Spawning, the
   * twist and the pull are smoothed here (slow to let go), so a syllable does not blink wisps in
   * and out or jerk the spiral.
   */
  update(d: WispDrive): number {
    const dt = Number.isFinite(d.dt) ? Math.min(100, Math.max(0, d.dt)) : 0;
    this.clock += dt * (Number.isFinite(d.speedScale) ? Math.max(0, d.speedScale) : 0);
    this.spawn = approach(this.spawn, unit(d.energy), dt, 140, 900);
    this.twist = approach(this.twist, unit(d.twist), dt, 250, 900);
    this.pull = approach(this.pull, unit(d.pull), dt, 120, 500);
    const f = this.fill;
    f.clock = this.clock;
    f.energy = unit(d.energy);
    f.spread = d.spread;
    f.share = SPAWN_REST + SPAWN_GAIN * this.spawn;
    f.turbulence = unit(d.turbulence);
    f.noiseT = (d.motionMs ?? 0) * 0.0006;
    f.twist = this.twist;
    f.pull = this.pull;
    const count = fillWisps(this.orbits, f, this.data);
    // The same floats to the same buffer (it was made the size of `data`), without a view made per frame.
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffer.buffer);
    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, this.data, 0, Math.max(4, count * 4));
    return count;
  }

  get glBuffer(): Buffer { return this.buffer; }

  destroy(): void {
    this.gl.deleteBuffer(this.buffer.buffer);
  }
}
