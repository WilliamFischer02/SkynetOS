/**
 * The orb (William, 2026-11-11; docs/12 Part C "The orb", docs/11 § The globe "The orb"): the
 * globe's own surface made a living sphere, driven by the turn's state and both audio inputs.
 * Pure and deterministic: from the reaction frame (holo-reaction.ts) and the elapsed ms, one
 * `OrbDrive` of numbers that globe.ts hands its shaders, and the same displacement on the CPU
 * (`orbDisplacement`) so a tendril takes root on the pin the GPU draws. No DOM, no clock.
 *
 *  - Intensity and speed per state are the reaction's, not repeated here (`STATE_ENVELOPES`: idle
 *    0.3; listening 0.5–0.8 oscillating at speed 2.5; thinking a fast low pulse, 0.25–0.5 at 4;
 *    speaking 0.3 + 0.7 × volume, at once; acting a quicker pulse; an error still). `ORB_LOOKS` is
 *    what the orb does with them, per state: how far the surface moves, how bright the Fresnel
 *    rim is, how deep the rim pulses with the state's own oscillation. `orbTable()` lays the two
 *    side by side, and test/orb.test.ts pins every number.
 *  - The displacement: 3D simplex noise sampled on the sphere in the globe's own frame (so the
 *    lobes ride the map as it turns), the same noise as `simplex3` and the GLSL in gl.ts. Big
 *    lobes, their amplitude the state's base times (0.5 + intensity) plus the bass (the radius
 *    breathing, lobe by lobe); a finer octave from the mids (turbulence: the field also flows
 *    faster); a fast fine shimmer from the highs (flicker). Per-band attack and release are the
 *    reaction's (`BAND_ATTACK_K` / `BAND_RELEASE_K`); the look between states blends here
 *    (`ORB_BLEND`, rise 180 ms, fall 400 ms: the LISTENING brightening's own pace).
 *  - Two inputs, kept apart. JARVIS's own voice twists the noise field about the pole (spirals)
 *    and turns every bump outward. The microphone turns every bump inward, draws the silhouette in,
 *    and dims the rim. Both come from the reaction's signed activities (`twistOut`, `rimIn`).
 *  - The Fresnel rim (the fragment shader): the grid's light is multiplied by
 *    1 + rim × (1 − |n·v|)^power, brightest where the sphere is seen edge on. The rim's colour is
 *    the palette's: post.ts dithers the brighter light onto the higher blues.
 *
 * Every length is a fraction of the globe's radius and every other number a plain gain or a rate:
 * nothing here depends on the canvas size, so a 480 px square and a 720 × 1280 portrait window
 * move the same.
 */

import { REDUCED_GAIN, STATE_ENVELOPES, CYCLE_MS, REACTION_STATES, approach, simplex3, type ReactionFrame, type ReactionState } from './holo-reaction.js';

/* ────────────────────────── the per-state look ────────────────────────── */

export interface OrbLook {
  /** The big lobes' displacement, as a fraction of the radius, at intensity 0.5 (it is scaled by 0.5 + intensity). */
  amp: number;
  /** Fresnel rim gain: 1 doubles a grid line's light where the sphere is seen edge on. */
  rim: number;
  /** How deep the rim pulses with the state's own oscillation (the reaction's `wave`), 0 steady. */
  rimPulse: number;
}

/**
 * Per state. Idle a slow lumpy breath; LISTENING the strongest rim and the most movement, oscillating
 * with the reaction's 0.5–0.8; THINKING a rim that pulses fast and low (the reaction's speed 4: a beat
 * a second, deep); SPEAKING a quiet base, everything else from the voice; ACTING a quicker pulse;
 * an error still (no movement, a steady dim rim).
 */
export const ORB_LOOKS: Readonly<Record<ReactionState, Readonly<OrbLook>>> = Object.freeze({
  idle: Object.freeze({ amp: 0.018, rim: 0.35, rimPulse: 0.15 }),
  listening: Object.freeze({ amp: 0.024, rim: 0.9, rimPulse: 0.25 }),
  thinking: Object.freeze({ amp: 0.022, rim: 0.45, rimPulse: 0.6 }),
  speaking: Object.freeze({ amp: 0.016, rim: 0.3, rimPulse: 0 }),
  acting: Object.freeze({ amp: 0.02, rim: 0.5, rimPulse: 0.3 }),
  error: Object.freeze({ amp: 0, rim: 0.3, rimPulse: 0 })
});

/** What the audio adds, the same in every state (the state's envelope already scales the activity). */
export const ORB_AUDIO = Object.freeze({
  /** Bass (bands 0–1, both inputs) → the big lobes swell: the radius breathing, fraction of the radius at full bass. */
  bass: 0.045,
  /** The reaction's turbulence (mids, and the state's churn) → the finer octave's displacement. */
  turbulence: 0.028,
  /** The reaction's flicker (highs) → the fast shimmer's displacement. */
  flicker: 0.012,
  /** JARVIS's activity → the noise field's twist about the pole, radians per unit of height. */
  twist: 1.8,
  /** The microphone's activity → the silhouette drawn in, fraction of the radius at the very limb. */
  pullIn: 0.05,
  /** JARVIS's activity → rim gain added at once: SPEAKING follows the volume. */
  rimOut: 0.75,
  /** The microphone's activity → this share of the rim taken away. */
  rimInDim: 0.6
});

/** The noise field. */
export const ORB_FIELD = Object.freeze({
  /** Frequencies over the unit sphere: the big lobes, the turbulence octave, the shimmer. */
  lowFreq: 1.4,
  midFreq: 3.1,
  fineFreq: 8,
  /** Flow in field units a second, per unit of the state's speed (idle 0.5 → 0.11/s, thinking 4 → 0.88/s). */
  flowPerSpeed: 0.22,
  /** Flow added at full turbulence. */
  turbulenceFlow: 0.5,
  /** The shimmer's flow (constant: only its amplitude follows the highs). */
  fineFlow: 2.4,
  /** The Fresnel exponent: how fast the rim falls off from the silhouette inward. */
  rimPower: 2.5,
  /** The flows wrap here, so the noise coordinates stay precise in a float32 shader. */
  wrap: 4096
});

/** The look between states: a livelier one rises in 180 ms, a calmer one settles over 400 ms. */
export const ORB_BLEND = Object.freeze({ riseMs: 180, fallMs: 400 });

/**
 * The eye the projection's perspective implies (gl.ts `DEPTH` = 0.22, so 1 / 0.22 along +z): the
 * silhouette is where the sphere is seen edge on from here. test/orb.test.ts holds it to `DEPTH`.
 */
export const ORB_EYE_Z = 1 / 0.22;

/* ────────────────────────── the table ────────────────────────── */

export interface OrbRow {
  state: ReactionState;
  /** The reaction's intensity swing, low and high, with no audio. */
  intensity: [number, number];
  /** The reaction's speed, and what it is in cycles a second. */
  speed: number;
  hz: number;
  /** The big lobes' displacement over that swing, fraction of the radius, with no audio. */
  amp: [number, number];
  /** The rim gain over that swing, with no audio. */
  rim: [number, number];
  /** Noise flow, field units a second, with no audio. */
  flow: number;
}

const round = (v: number, d = 4): number => Math.round(v * 10 ** d) / 10 ** d;

/** Every state's intensity, speed, displacement, rim and flow side by side: the numbers in one place. */
export function orbTable(): OrbRow[] {
  return REACTION_STATES.map((state) => {
    const e = STATE_ENVELOPES[state];
    const l = ORB_LOOKS[state];
    const lo = e.base - e.swing;
    const hi = e.base + e.swing;
    return {
      state,
      intensity: [round(lo), round(hi)],
      speed: e.speed,
      hz: round((e.speed * 1000) / CYCLE_MS),
      amp: [round(l.amp * (0.5 + lo)), round(l.amp * (0.5 + hi))],
      rim: [round(l.rim * (1 - l.rimPulse)), round(l.rim * (1 + l.rimPulse))],
      flow: round(e.speed * ORB_FIELD.flowPerSpeed)
    };
  });
}

/* ────────────────────────── the drive ────────────────────────── */

/** What the orb reads from the reaction frame. */
export type OrbInput = Pick<ReactionFrame, 'state' | 'intensity' | 'speed' | 'wave' | 'bass' | 'turbulence' | 'flicker' | 'twistOut' | 'rimIn'>;

/** No frame yet (nothing has stepped a reaction): the idle state at rest. */
export const ORB_REST_INPUT: Readonly<OrbInput> = Object.freeze({
  state: 'idle', intensity: STATE_ENVELOPES.idle.base, speed: STATE_ENVELOPES.idle.speed, wave: 0,
  bass: 0, turbulence: 0, flicker: 0, twistOut: 0, rimIn: 0
});

/** One frame of the orb: the shader's uniforms, and `orbDisplacement`'s input. */
export interface OrbDrive {
  /** The field's flow, field units (wraps at `ORB_FIELD.wrap`). */
  t: number;
  /** The shimmer's flow. */
  fineT: number;
  /** The big lobes' amplitude, fraction of the radius. */
  amp: number;
  /** The turbulence octave's amplitude. */
  turb: number;
  /** The shimmer's amplitude. */
  fine: number;
  /** The field's twist about the pole, radians per unit of height (JARVIS). */
  twist: number;
  /** −1..1: +1 turns every bump outward (JARVIS), −1 inward (the microphone), 0 leaves the noise as it falls. */
  bias: number;
  /** The silhouette drawn in, fraction of the radius at the limb (the microphone). */
  pull: number;
  /** The Fresnel rim gain this frame. */
  rim: number;
  /** The Fresnel exponent. */
  rimPower: number;
}

const finite = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp01 = (v: number): number => (v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * The orb over time. `step` is deterministic in its inputs and the dt sequence and returns the same
 * drive object each call, updated in place (the frame loop allocates nothing; copy what you keep).
 */
export class Orb {
  private readonly look: OrbLook;
  readonly drive: OrbDrive;

  constructor(initial: ReactionState = 'idle') {
    this.look = { ...(ORB_LOOKS[initial] ?? ORB_LOOKS.idle) };
    this.drive = { t: 0, fineT: 0, amp: 0, turb: 0, fine: 0, twist: 0, bias: 0, pull: 0, rim: this.look.rim, rimPower: ORB_FIELD.rimPower };
  }

  /** The blended look (a copy). */
  get current(): OrbLook { return { ...this.look }; }

  step(input: Readonly<OrbInput> | null, dtMs: number, reducedMotion = false): Readonly<OrbDrive> {
    const f = input ?? ORB_REST_INPUT;
    const dt = Number.isFinite(dtMs) ? Math.min(100, Math.max(0, dtMs)) : 0;
    const state: ReactionState = ORB_LOOKS[f.state] ? f.state : 'idle';
    const want = ORB_LOOKS[state];
    const l = this.look;
    l.amp = approach(l.amp, want.amp, dt, ORB_BLEND.riseMs, ORB_BLEND.fallMs);
    l.rim = approach(l.rim, want.rim, dt, ORB_BLEND.riseMs, ORB_BLEND.fallMs);
    l.rimPulse = approach(l.rimPulse, want.rimPulse, dt, ORB_BLEND.riseMs, ORB_BLEND.fallMs);

    const intensity = clamp01(finite(f.intensity));
    const speed = Math.max(0, finite(f.speed));
    const wave = Math.max(-1, Math.min(1, finite(f.wave)));
    const bass = clamp01(finite(f.bass));
    const turbulence = clamp01(finite(f.turbulence));
    const flicker = clamp01(finite(f.flicker));
    const out = clamp01(finite(f.twistOut));
    const into = clamp01(finite(f.rimIn));
    const reduced = reducedMotion === true;
    const gain = reduced ? REDUCED_GAIN : 1;

    const d = this.drive;
    d.t = (d.t + (dt / 1000) * (speed * ORB_FIELD.flowPerSpeed + turbulence * ORB_FIELD.turbulenceFlow)) % ORB_FIELD.wrap;
    d.fineT = (d.fineT + (dt / 1000) * ORB_FIELD.fineFlow) % ORB_FIELD.wrap;
    d.amp = (l.amp * (0.5 + intensity) + ORB_AUDIO.bass * bass) * gain;
    // Reduced motion: the lobes at a third of the travel, and no twist, churn or shimmer.
    d.turb = reduced ? 0 : ORB_AUDIO.turbulence * turbulence;
    d.fine = reduced ? 0 : ORB_AUDIO.flicker * flicker;
    d.twist = reduced ? 0 : ORB_AUDIO.twist * out;
    d.bias = Math.max(-1, Math.min(1, out - into));
    d.pull = ORB_AUDIO.pullIn * into;
    const pulse = l.rimPulse * (reduced ? REDUCED_GAIN : 1);
    d.rim = Math.max(0, (l.rim * (1 + pulse * wave) + ORB_AUDIO.rimOut * out) * (1 - ORB_AUDIO.rimInDim * into));
    d.rimPower = ORB_FIELD.rimPower;
    return d;
  }
}

/* ────────────────────────── the displacement ────────────────────────── */

type V3 = readonly [number, number, number];

/**
 * How edge-on the unit sphere is seen at `v` (a point of it in view space): 0 facing the eye, 1 at
 * the silhouette. The fragment shader's Fresnel term and the microphone's pull both use it.
 */
export function orbLimb(v: V3): number {
  const ex = -v[0];
  const ey = -v[1];
  const ez = ORB_EYE_Z - v[2];
  const el = Math.hypot(ex, ey, ez) || 1;
  const nl = Math.hypot(v[0], v[1], v[2]) || 1;
  const c = (v[0] * ex + v[1] * ey + v[2] * ez) / (el * nl);
  return clamp01(1 - Math.abs(c));
}

/** The Fresnel rim's multiplier on a grid line's light at `v`: 1 + rim × limb^power. */
export function orbRimGain(v: V3, d: Readonly<Pick<OrbDrive, 'rim' | 'rimPower'>>): number {
  return 1 + d.rim * Math.pow(orbLimb(v), d.rimPower);
}

/**
 * The radial displacement at `n`, a point of the unit sphere in the globe's own frame, with `v` the
 * same point in view space (where it is seen from decides the microphone's pull). A fraction of
 * the radius: the surface point moves to `n × (1 + displacement)`. globe.ts's vertex shader runs
 * exactly this arithmetic (`ORB_GLSL`), so pins, tendril roots and the grid agree.
 */
export function orbDisplacement(n: V3, v: V3, d: Readonly<OrbDrive>): number {
  // JARVIS's twist: the field turned about the pole, by more the further from the equator.
  const a = d.twist * n[1];
  const c = Math.cos(a);
  const s = Math.sin(a);
  const qx = c * n[0] + s * n[2];
  const qy = n[1];
  const qz = -s * n[0] + c * n[2];
  const lo = ORB_FIELD.lowFreq;
  const mid = ORB_FIELD.midFreq;
  let field = d.amp * simplex3(qx * lo, qy * lo, qz * lo + d.t) + d.turb * simplex3(qx * mid + 17.1, qy * mid, qz * mid - 1.3 * d.t);
  // Every bump out (JARVIS) or in (the microphone): mix(field, |field| × sign(b), |b|).
  const b = Math.max(-1, Math.min(1, d.bias));
  field += (Math.abs(field) * Math.sign(b) - field) * Math.abs(b);
  const fine = ORB_FIELD.fineFreq;
  field += d.fine * simplex3(n[0] * fine, n[1] * fine + d.fineT, n[2] * fine);
  const limb = orbLimb(v);
  field -= d.pull * limb * limb;
  return field;
}

/**
 * The most the surface can move this frame either way, fraction of the radius: every amplitude at
 * its peak. The globe never leaves the window (the moons sit at 1.4 radii and more).
 */
export function orbReach(d: Readonly<OrbDrive>): number {
  return Math.abs(d.amp) + Math.abs(d.turb) + Math.abs(d.fine) + Math.abs(d.pull);
}
