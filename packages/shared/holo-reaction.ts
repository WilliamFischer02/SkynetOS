/**
 * The hologram's audio reaction (William, 2026-11-11: "a more stylish, more advanced audio
 * reaction system", from the best open-source assistant orbs, described and re-implemented here,
 * not copied). Pure and deterministic: given the turn's moment, the two level streams and the
 * elapsed ms, one `ReactionFrame` of numbers that renderer.ts feeds to the globe's existing
 * deformation inputs, the wisps, the post pass and the HUD. No DOM, no clock of its own.
 *
 *  - A state machine: the turn's moments (docs/11 § One turn at a time) fold into six reaction
 *    states, each with a motion envelope: idle a slow breathe at ~0.3; listening oscillating
 *    0.5–0.8 at speed 2.5; thinking a fast low pulse 0.25–0.5 at speed 4; speaking follows the
 *    voice at once, 0.3 + 0.7 × volume; acting a quicker pulse; error still.
 *  - Activity envelopes per input (rise ms, fall ms, response exponent), so loudness becomes a
 *    level that swells at once and lets go slowly.
 *  - A per-band attack/release smoother, `cur += (target − cur) × k` with k per band at 60 fps
 *    (0.12 bass, 0.08 mids, 0.06 highs on release; attack three times that), frame-rate free.
 *  - Two inputs: the microphone pulls the orb IN (an inward rim, inward spikes), JARVIS's own
 *    voice pushes it OUT (an outward twist, outward spikes).
 *  - Bass → radius and depth, mids → turbulence, highs → flicker, overall energy → scale.
 *
 * Reduced motion flattens every envelope to the one gentle breathe and zeroes turbulence and
 * flicker; the audio still moves the orb, at a third of the travel.
 */

import type { HologramMood } from './hologram.js';
import { LEVEL_BANDS, type AudioLevels } from './speech-levels.js';
import type { TurnPhase } from './turn.js';

/* ────────────────────────── states ────────────────────────── */

export type ReactionState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'acting' | 'error';

export const REACTION_STATES: readonly ReactionState[] = ['idle', 'listening', 'thinking', 'speaking', 'acting', 'error'];

/**
 * Every turn moment's reaction. HEARD is the thinking pulse (transcribing is work in progress);
 * WAITING and DONE rest (WAITING adds `WAITING_LIFT`, the soft brightening); FAILED is the error.
 */
export const TURN_REACTION: Readonly<Record<TurnPhase, ReactionState>> = Object.freeze({
  idle: 'idle',
  listening: 'listening',
  heard: 'thinking',
  thinking: 'thinking',
  speaking: 'speaking',
  acting: 'acting',
  waiting: 'idle',
  done: 'idle',
  failed: 'error'
});

/** WAITING on a question: a soft lift, less than LISTENING's oscillation. */
export const WAITING_LIFT = 0.12;

/**
 * The reaction for a turn moment. An open microphone in a resting moment is LISTENING (the light
 * never lies: the capture window's own tracks decide, docs/11); a busy moment keeps its state and
 * the microphone shows through `rimIn` instead.
 */
export function reactionStateForTurn(phase: TurnPhase, mic: 'closed' | 'open' | 'speech' = 'closed'): ReactionState {
  const state = TURN_REACTION[phase] ?? 'idle';
  return state === 'idle' && mic !== 'closed' ? 'listening' : state;
}

/** The intensity lift for a turn moment: only WAITING has one. */
export function reactionLiftForTurn(phase: TurnPhase): number {
  return phase === 'waiting' ? WAITING_LIFT : 0;
}

/**
 * The same from the window's mood, which is what renderer.ts is handed (`moodFromTurn` already
 * folded the turn into it). `listening` is the LISTENING light (`listeningLight`).
 */
export function reactionStateForMood(mood: HologramMood, listening = false): ReactionState {
  switch (mood) {
    case 'fault': return 'error';
    case 'acting': return 'acting';
    case 'speaking': return 'speaking';
    case 'listening': return 'listening';
    case 'thinking': return 'thinking';
    case 'idle':
    case 'off':
      return listening ? 'listening' : 'idle';
  }
}

/* ────────────────────────── envelopes ────────────────────────── */

export interface StateEnvelope {
  /** Intensity at the middle of the oscillation, 0..1. */
  base: number;
  /** Half the oscillation's travel: the intensity swings base ± swing. */
  swing: number;
  /** Oscillation speed: 1 is one cycle every `CYCLE_MS`. Also how fast the motion clock runs. */
  speed: number;
  /** How much JARVIS's own volume adds: speaking is base + outGain × volume (0.3 + 0.7 v). */
  outGain: number;
  /** How much the microphone's volume adds. */
  inGain: number;
  /** Turbulence with no audio at all: thinking churns a little. */
  churn: number;
}

/** One oscillation at speed 1. Idle's 0.5 is an eight-second breath, as the old resting breath. */
export const CYCLE_MS = 4000;

export const STATE_ENVELOPES: Readonly<Record<ReactionState, Readonly<StateEnvelope>>> = Object.freeze({
  idle: { base: 0.3, swing: 0.04, speed: 0.5, outGain: 0.35, inGain: 0.1, churn: 0 },
  listening: { base: 0.65, swing: 0.15, speed: 2.5, outGain: 0.2, inGain: 0.15, churn: 0.04 },
  thinking: { base: 0.375, swing: 0.125, speed: 4, outGain: 0.2, inGain: 0.05, churn: 0.22 },
  speaking: { base: 0.3, swing: 0, speed: 1.5, outGain: 0.7, inGain: 0.1, churn: 0 },
  acting: { base: 0.55, swing: 0.12, speed: 3, outGain: 0.3, inGain: 0.1, churn: 0.1 },
  error: { base: 0.35, swing: 0, speed: 0, outGain: 0.2, inGain: 0, churn: 0 }
});

/** Reduced motion: every state is the one gentle breathe, its level kept but pulled toward the middle. */
export const REDUCED_BREATH = Object.freeze({ swing: 0.03, speed: 0.5, outGain: 0.15, inGain: 0.08, centre: 0.35, keep: 0.4 });

/** The travel the audio keeps under reduced motion. */
export const REDUCED_GAIN = 0.35;

export function envelopeFor(state: ReactionState, reducedMotion = false): StateEnvelope {
  const e = STATE_ENVELOPES[state] ?? STATE_ENVELOPES.idle;
  if (!reducedMotion) return { ...e };
  const still = e.speed === 0;
  return {
    base: REDUCED_BREATH.centre + (e.base - REDUCED_BREATH.centre) * REDUCED_BREATH.keep,
    swing: still ? 0 : REDUCED_BREATH.swing,
    speed: still ? 0 : REDUCED_BREATH.speed,
    outGain: REDUCED_BREATH.outGain,
    inGain: REDUCED_BREATH.inGain,
    churn: 0
  };
}

/** How long a change of state takes to blend its envelope in (63%): no snap between moments. */
export const STATE_BLEND_MS = 220;

/* ────────────────────────── activity ────────────────────────── */

export interface ActivityEnvelope {
  /** ms to cover ~63% of a rise. */
  riseMs: number;
  /** ms to cover ~63% of a fall: slower, so a word leaves a swell. */
  fallMs: number;
  /** volume^exponent before the envelope: under 1 lifts quiet speech so a soft word still moves it. */
  responseExponent: number;
}

/** JARVIS's voice: rises at once (speaking "follows volume at once"), lets go over a fifth of a second. */
export const OUTPUT_ACTIVITY: Readonly<ActivityEnvelope> = Object.freeze({ riseMs: 45, fallMs: 220, responseExponent: 0.7 });
/** The microphone: a touch slower both ways, and a lower exponent (a room voice is quieter than a WAV). */
export const INPUT_ACTIVITY: Readonly<ActivityEnvelope> = Object.freeze({ riseMs: 60, fallMs: 300, responseExponent: 0.6 });

const clamp01 = (v: number): number => (v > 0 ? (v < 1 ? v : 1) : 0);
const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A volume shaped by the response exponent, 0..1; a bad input is silence. */
export function shapeVolume(volume: number, exponent: number): number {
  const v = clamp01(finite(volume));
  return v === 0 ? 0 : Math.pow(v, exponent > 0 ? exponent : 1);
}

/** Exponential approach with separate rise and fall time constants. */
export function approach(previous: number, target: number, dtMs: number, riseMs: number, fallMs: number): number {
  const p = finite(previous);
  const g = finite(target);
  const dt = dtMs > 0 && Number.isFinite(dtMs) ? dtMs : 0;
  const tau = g > p ? riseMs : fallMs;
  const k = tau > 0 ? 1 - Math.exp(-dt / tau) : 1;
  return p + (g - p) * k;
}

/** One step of an activity envelope toward `volume`. */
export function activityStep(previous: number, volume: number, dtMs: number, envelope: ActivityEnvelope): number {
  return clamp01(approach(previous, shapeVolume(volume, envelope.responseExponent), dtMs, envelope.riseMs, envelope.fallMs));
}

/* ────────────────────────── per-band smoothing ────────────────────────── */

/** The coefficients below are per frame at this rate; `kForDt` rescales them for any frame time. */
export const FRAME_REF_MS = 1000 / 60;

/** Release k per band at 60 fps: bass settles fastest (0.12), mids 0.08, highs linger (0.06). */
export const BAND_RELEASE_K: readonly number[] = Object.freeze([0.12, 0.12, 0.08, 0.08, 0.08, 0.06, 0.06, 0.06]);
/** Attack is three times the release: a syllable registers at once, a gap does not snap shut. */
export const BAND_ATTACK_K: readonly number[] = Object.freeze(BAND_RELEASE_K.map((k) => Math.min(1, k * 3)));

/** A per-frame coefficient `k` (at `FRAME_REF_MS`) as the equivalent for a frame of `dtMs`. */
export function kForDt(k: number, dtMs: number): number {
  const kk = clamp01(finite(k));
  const dt = dtMs > 0 && Number.isFinite(dtMs) ? dtMs : 0;
  if (kk >= 1) return 1;
  return 1 - Math.pow(1 - kk, dt / FRAME_REF_MS);
}

/**
 * `cur += (target − cur) × k` per band, k by band and by direction (attack when rising, release
 * when falling), scaled to the frame time. Writes into `out` (which may be `previous`) and returns
 * it, so the frame loop allocates nothing. Targets are clamped to 0..1; a bad value is silence.
 */
export function smoothBandsAR(
  previous: readonly number[],
  target: readonly number[] | null,
  dtMs: number,
  out: number[] = new Array<number>(LEVEL_BANDS).fill(0),
  attack: readonly number[] = BAND_ATTACK_K,
  release: readonly number[] = BAND_RELEASE_K
): number[] {
  for (let b = 0; b < LEVEL_BANDS; b++) {
    const p = finite(previous[b]);
    const g = target ? clamp01(finite(target[b])) : 0;
    const k = kForDt(g > p ? (attack[b] ?? 0.3) : (release[b] ?? 0.1), dtMs);
    out[b] = p + (g - p) * k;
  }
  return out;
}

/* ────────────────────────── noise ────────────────────────── */

/** The twelve cube-edge gradients of simplex noise. */
const GRAD3: readonly number[] = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];

/**
 * Which gradient a lattice corner gets: an integer hash of the corner, the same arithmetic as the
 * GLSL in hud.ts (uint multiply-xorshift), so the CPU and the GPU noise fields agree.
 */
export function cornerGradient(i: number, j: number, k: number): number {
  // `^` yields a signed int32 in JS; every step is brought back to uint32 (>>> 0) so the bits, and
  // the final `% 12`, are the GPU's.
  let h = (Math.imul(i | 0, 0x8da6b343) ^ Math.imul(j | 0, 0xd8163841) ^ Math.imul(k | 0, 0xcb1ab31f)) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 12)) >>> 0;
  h = Math.imul(h, 0x297a2d39) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return h % 12;
}

const F3 = 1 / 3;
const G3 = 1 / 6;

function cornerContribution(gi: number, x: number, y: number, z: number): number {
  const t = 0.6 - x * x - y * y - z * z;
  if (t <= 0) return 0;
  const t2 = t * t;
  const g = gi * 3;
  return t2 * t2 * (GRAD3[g]! * x + GRAD3[g + 1]! * y + GRAD3[g + 2]! * z);
}

/**
 * 3D simplex noise, about −1..1, continuous, deterministic: skew into the simplex lattice, find
 * the four corners of the tetrahedron the point falls in, and sum each corner's gradient falloff.
 */
export function simplex3(x: number, y: number, z: number): number {
  const s = (x + y + z) * F3;
  const i = Math.floor(x + s);
  const j = Math.floor(y + s);
  const k = Math.floor(z + s);
  const t = (i + j + k) * G3;
  const x0 = x - (i - t);
  const y0 = y - (j - t);
  const z0 = z - (k - t);
  let i1: number, j1: number, k1: number, i2: number, j2: number, k2: number;
  if (x0 >= y0) {
    if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
    else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
  } else if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
  else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
  else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
  const n0 = cornerContribution(cornerGradient(i, j, k), x0, y0, z0);
  const n1 = cornerContribution(cornerGradient(i + i1, j + j1, k + k1), x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3);
  const n2 = cornerContribution(cornerGradient(i + i2, j + j2, k + k2), x0 - i2 + 2 * G3, y0 - j2 + 2 * G3, z0 - k2 + 2 * G3);
  const n3 = cornerContribution(cornerGradient(i + 1, j + 1, k + 1), x0 - 1 + 3 * G3, y0 - 1 + 3 * G3, z0 - 1 + 3 * G3);
  const v = 32 * (n0 + n1 + n2 + n3);
  return v > 1 ? 1 : v < -1 ? -1 : v;
}

/* ────────────────────────── the frame ────────────────────────── */

export interface ReactionInput {
  state: ReactionState;
  /** JARVIS's own audio (`speech:levels`), or null when nothing fresh is playing. */
  output: AudioLevels | null;
  /** The microphone (`voice:levels`), or null when no track is open. */
  input: AudioLevels | null;
  reducedMotion?: boolean;
  /** Extra intensity: `WAITING_LIFT` while a question waits. */
  lift?: number;
}

export interface ReactionFrame {
  state: ReactionState;
  /** 0..1: how lit and how lively the orb is this frame. */
  intensity: number;
  /** The blended envelope speed (the research's unit; 0 is still). */
  speed: number;
  /** The oscillation's phase in radians, continuous across states. */
  phase: number;
  /** sin(phase): the breathe, −1..1. */
  wave: number;
  /** Motion clock, ms advanced at `speed`: noise drift, HUD pulses, the corona's spin. Stops on an error. */
  clock: number;
  /** Globe radius multiplier: JARVIS's bass pushes it out, the microphone's bass draws it in. 1 at rest. */
  radius: number;
  /** Overall energy as scale, `1 + energy × 0.8`: the HUD's reach (the orb itself does not grow). */
  scale: number;
  /** 0..1 from the mids (plus the state's churn): noise displacement. */
  turbulence: number;
  /** 0..1 from the highs: the post pass's crackle. */
  flicker: number;
  /** 0..1 the microphone's activity: the inward rim and inward spikes. */
  rimIn: number;
  /** 0..1 JARVIS's activity: the outward twist and outward spikes. */
  twistOut: number;
  /** Smoothed bands, both inputs together, 0..1, low to high. */
  bands: number[];
  /** Smoothed bands of JARVIS's voice alone. */
  outBands: number[];
  /** Smoothed bands of the microphone alone. */
  inBands: number[];
  bass: number;
  mids: number;
  highs: number;
  /** 0..1 overall. */
  energy: number;
}

/** Overall energy → scale, `1 + energy × ENERGY_SCALE`. */
export const ENERGY_SCALE = 0.8;
/** How far JARVIS's bass pushes the globe's radius, and the microphone's draws it in. */
export const RADIUS_OUT = 0.06;
export const RADIUS_IN = 0.04;
/** The microphone's weight in the combined bands. */
export const IN_BAND_WEIGHT = 0.8;
/** Levels older than this are not fresh (the streams run at 30 Hz). */
export const LEVELS_STALE_MS = 400;

/** Levels that are fresh at `now`, else null. */
export function freshLevels(levels: AudioLevels | null, at: number, now: number): AudioLevels | null {
  return levels && now - at < LEVELS_STALE_MS ? levels : null;
}

const mean = (a: readonly number[], from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] ?? 0;
  return s / Math.max(1, to - from);
};

/**
 * The reaction over time. `step` is deterministic in its inputs and the dt sequence; it returns
 * the same frame object each call, updated in place (copy what you keep).
 */
export class HoloReaction {
  private readonly frame: ReactionFrame;
  private readonly env: StateEnvelope;
  private outAct = 0;
  private inAct = 0;

  constructor(initial: ReactionState = 'idle', reducedMotion = false) {
    this.env = envelopeFor(initial, reducedMotion);
    this.frame = {
      state: initial,
      intensity: this.env.base,
      speed: this.env.speed,
      phase: 0,
      wave: 0,
      clock: 0,
      radius: 1,
      scale: 1,
      turbulence: 0,
      flicker: 0,
      rimIn: 0,
      twistOut: 0,
      bands: new Array<number>(LEVEL_BANDS).fill(0),
      outBands: new Array<number>(LEVEL_BANDS).fill(0),
      inBands: new Array<number>(LEVEL_BANDS).fill(0),
      bass: 0,
      mids: 0,
      highs: 0,
      energy: 0
    };
  }

  step(input: ReactionInput, dtMs: number): Readonly<ReactionFrame> {
    const f = this.frame;
    const dt = Number.isFinite(dtMs) ? Math.min(100, Math.max(0, dtMs)) : 0;
    const reduced = input.reducedMotion === true;
    const state: ReactionState = STATE_ENVELOPES[input.state] ? input.state : 'idle';

    // The envelope blends toward the state's: one moment never snaps into the next.
    const want = envelopeFor(state, reduced);
    const kb = 1 - Math.exp(-dt / STATE_BLEND_MS);
    const e = this.env;
    e.base += (want.base - e.base) * kb;
    e.swing += (want.swing - e.swing) * kb;
    e.speed += (want.speed - e.speed) * kb;
    e.outGain += (want.outGain - e.outGain) * kb;
    e.inGain += (want.inGain - e.inGain) * kb;
    e.churn += (want.churn - e.churn) * kb;
    // A still state stops the clock outright rather than creeping toward zero for a second.
    if (want.speed === 0 && e.speed < 0.02) e.speed = 0;

    f.state = state;
    f.speed = e.speed;
    f.phase = (f.phase + (dt * e.speed * Math.PI * 2) / CYCLE_MS) % (Math.PI * 2);
    f.wave = Math.sin(f.phase);
    f.clock += dt * e.speed;

    // The two inputs: loudness envelopes, then the bands.
    this.outAct = activityStep(this.outAct, input.output?.rms ?? 0, dt, OUTPUT_ACTIVITY);
    this.inAct = activityStep(this.inAct, input.input?.rms ?? 0, dt, INPUT_ACTIVITY);
    smoothBandsAR(f.outBands, input.output?.bands ?? null, dt, f.outBands);
    smoothBandsAR(f.inBands, input.input?.bands ?? null, dt, f.inBands);
    for (let b = 0; b < LEVEL_BANDS; b++) f.bands[b] = clamp01(f.outBands[b]! + f.inBands[b]! * IN_BAND_WEIGHT);

    f.bass = mean(f.bands, 0, 2);
    f.mids = mean(f.bands, 2, 5);
    f.highs = mean(f.bands, 5, 8);
    f.energy = clamp01(0.55 * Math.max(this.outAct, this.inAct) + 0.45 * mean(f.bands, 0, LEVEL_BANDS));

    const gain = reduced ? REDUCED_GAIN : 1;
    const lift = clamp01(finite(input.lift));
    f.intensity = clamp01(e.base + e.swing * f.wave + e.outGain * this.outAct + e.inGain * this.inAct + lift);
    f.radius = 1 + (RADIUS_OUT * mean(f.outBands, 0, 2) - RADIUS_IN * mean(f.inBands, 0, 2)) * gain;
    f.scale = 1 + f.energy * ENERGY_SCALE * gain;
    f.turbulence = reduced ? 0 : clamp01(f.mids * 1.25 + e.churn);
    f.flicker = reduced ? 0 : clamp01(f.highs * 1.2);
    f.rimIn = clamp01(this.inAct) * gain;
    f.twistOut = clamp01(this.outAct) * gain;
    lastStepped = f;
    return f;
  }
}

/* ────────────────────────── the last frame (the orb's reader) ────────────────────────── */

let lastStepped: Readonly<ReactionFrame> | null = null;

/**
 * The frame most recently returned by any `HoloReaction.step` in this window, or null before the
 * first (2026-11-11, the orb). renderer.ts steps its one reaction just before it calls
 * `Globe.use`, so inside `use` this IS that frame; globe.ts reads it when it is not handed the
 * frame directly (`GlobeUniforms.reaction`), because renderer.ts was another agent's file the day
 * the orb was built. Read-only: the same object `step` updates in place. A process that steps
 * several reactions (a test) sees the last one stepped.
 */
export function lastReactionFrame(): Readonly<ReactionFrame> | null {
  return lastStepped;
}

/* ────────────────────────── into the globe ────────────────────────── */

/** JARVIS's bands push each latitude out at full weight; the microphone's draw it in at this. */
export const GLOBE_IN_PULL = 0.45;
/** Turbulence's noise ripple across the latitude bands. */
export const GLOBE_TURBULENCE = 0.16;
/** The resting breath in the equatorial bands (the old 0.06 + 0.05 sin). */
export const GLOBE_BREATH = Object.freeze({ floor: 0.06, swing: 0.05, reducedSwing: 0.02 });
/** The globe shader's own gains (globe.ts): `p.xz *= 1 + 0.24 h`, `p.y *= 1 + 0.16 rms`. */
export const GLOBE_BAND_GAIN = 0.24;
export const GLOBE_RMS_GAIN = 0.16;

export interface GlobeDrive {
  /** The globe's `uRms`: vertical stretch (negative squashes: the microphone drawing in). */
  rms: number;
  /** Mean of the signed bands before the radius: the post disc follows it, times `frame.radius`. */
  mean: number;
}

/**
 * The frame as the globe's EXISTING deformation inputs, written into `bands` (its `uBands`: each
 * latitude band's horizontal push, `p.xz *= 1 + 0.24 h`; negative draws it in) and returned `rms`
 * (its `uRms`). The two inputs keep their directions: JARVIS out, the microphone in; turbulence
 * is a simplex ripple across the bands on the motion clock. `breathe` is false for OFF and a
 * fault, which have no resting breath.
 *
 * Bass → radius goes in through the same two inputs (every band and the rms lifted so the surface
 * grows by `frame.radius`), NOT through the globe's `scale`: since 2026-11-11 that scale also places
 * the moons, their trails and the tendrils the scene's icons ride (globe.ts `GlobeFrame`), and
 * those must not pump with the bass.
 */
export function globeDrive(frame: Readonly<ReactionFrame>, bands: number[], opts: { breathe: boolean; reducedMotion?: boolean }): GlobeDrive {
  const t = frame.clock * 0.0011;
  // Reduced motion: the voice still moves the surface, at a third of the travel.
  const gain = opts.reducedMotion ? REDUCED_GAIN : 1;
  for (let b = 0; b < LEVEL_BANDS; b++) {
    let v = (frame.outBands[b]! - frame.inBands[b]! * GLOBE_IN_PULL) * gain;
    if (frame.turbulence > 0) v += frame.turbulence * GLOBE_TURBULENCE * simplex3(b * 0.55, t, 7.3);
    bands[b] = v;
  }
  let rest = 0;
  if (opts.breathe) {
    rest = GLOBE_BREATH.floor + (opts.reducedMotion ? GLOBE_BREATH.reducedSwing : GLOBE_BREATH.swing) * frame.wave;
    bands[0] = bands[0]! + rest;
    bands[1] = bands[1]! + rest * 0.6;
  }
  let sum = 0;
  for (let b = 0; b < LEVEL_BANDS; b++) sum += bands[b]!;
  // (1 + 0.24 h) × r ≈ 1 + 0.24 (h + (r − 1) / 0.24) for the small r the bass gives.
  const lift = Number.isFinite(frame.radius) ? frame.radius - 1 : 0;
  for (let b = 0; b < LEVEL_BANDS; b++) bands[b] = bands[b]! + lift / GLOBE_BAND_GAIN;
  // twistOut and rimIn already carry the reduced-motion gain (HoloReaction.step).
  const rms = frame.twistOut - frame.rimIn * 0.3 + rest * 0.5 + lift / GLOBE_RMS_GAIN;
  return { rms, mean: sum / LEVEL_BANDS };
}
