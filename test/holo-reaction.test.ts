import { describe, expect, it } from 'vitest';
import {
  BAND_ATTACK_K,
  BAND_RELEASE_K,
  ENERGY_SCALE,
  FRAME_REF_MS,
  GLOBE_BAND_GAIN,
  GLOBE_RMS_GAIN,
  HoloReaction,
  INPUT_ACTIVITY,
  LEVELS_STALE_MS,
  OUTPUT_ACTIVITY,
  REDUCED_GAIN,
  STATE_ENVELOPES,
  TURN_REACTION,
  WAITING_LIFT,
  activityStep,
  cornerGradient,
  envelopeFor,
  freshLevels,
  globeDrive,
  kForDt,
  lastReactionFrame,
  reactionLiftForTurn,
  reactionStateForMood,
  reactionStateForTurn,
  shapeVolume,
  simplex3,
  smoothBandsAR,
  type ReactionFrame,
  type ReactionInput,
  type ReactionState
} from '../packages/shared/holo-reaction.js';
import { LEVEL_BANDS, type AudioLevels } from '../packages/shared/speech-levels.js';
import type { TurnPhase } from '../packages/shared/turn.js';

const DT = 1000 / 60;
const flat = (v: number, rms = v): AudioLevels => ({ t: 0, bands: new Array<number>(LEVEL_BANDS).fill(v), rms });
const only = (from: number, to: number, v = 1, rms = v): AudioLevels => ({ t: 0, bands: Array.from({ length: LEVEL_BANDS }, (_, b) => (b >= from && b < to ? v : 0)), rms });
const copy = (f: Readonly<ReactionFrame>): ReactionFrame => ({ ...f, bands: [...f.bands], outBands: [...f.outBands], inBands: [...f.inBands] });

/** Run `ms` of frames at 60 fps; returns every frame (copied). */
function run(r: HoloReaction, input: ReactionInput, ms: number, dt = DT): ReactionFrame[] {
  const out: ReactionFrame[] = [];
  for (let t = 0; t < ms; t += dt) out.push(copy(r.step(input, dt)));
  return out;
}
const quiet = (state: ReactionState, extra: Partial<ReactionInput> = {}): ReactionInput => ({ state, output: null, input: null, ...extra });
const range = (frames: ReactionFrame[], key: 'intensity'): [number, number] => {
  let lo = Infinity; let hi = -Infinity;
  for (const f of frames) { lo = Math.min(lo, f[key]); hi = Math.max(hi, f[key]); }
  return [lo, hi];
};

describe('the state machine', () => {
  it('maps every turn moment to a reaction state', () => {
    const want: Record<TurnPhase, ReactionState> = {
      idle: 'idle', listening: 'listening', heard: 'thinking', thinking: 'thinking', speaking: 'speaking',
      acting: 'acting', waiting: 'idle', done: 'idle', failed: 'error'
    };
    expect(TURN_REACTION).toEqual(want);
    for (const phase of Object.keys(want) as TurnPhase[]) expect(reactionStateForTurn(phase)).toBe(want[phase]);
  });

  it('an open microphone in a resting moment is LISTENING; a busy moment keeps its state', () => {
    expect(reactionStateForTurn('idle', 'open')).toBe('listening');
    expect(reactionStateForTurn('done', 'speech')).toBe('listening');
    expect(reactionStateForTurn('acting', 'open')).toBe('acting');
    expect(reactionStateForTurn('speaking', 'speech')).toBe('speaking');
    expect(reactionStateForTurn('failed', 'open')).toBe('error');
  });

  it('only WAITING lifts', () => {
    expect(reactionLiftForTurn('waiting')).toBe(WAITING_LIFT);
    expect(reactionLiftForTurn('idle')).toBe(0);
    expect(reactionLiftForTurn('listening')).toBe(0);
  });

  it('maps the window mood, the LISTENING light lifting a resting one', () => {
    expect(reactionStateForMood('fault')).toBe('error');
    expect(reactionStateForMood('acting', true)).toBe('acting');
    expect(reactionStateForMood('speaking', true)).toBe('speaking');
    expect(reactionStateForMood('listening')).toBe('listening');
    expect(reactionStateForMood('thinking')).toBe('thinking');
    expect(reactionStateForMood('idle')).toBe('idle');
    expect(reactionStateForMood('off')).toBe('idle');
    expect(reactionStateForMood('off', true)).toBe('listening');
    expect(reactionStateForMood('idle', true)).toBe('listening');
  });
});

describe('the per-state envelopes', () => {
  it('idle is a slow breathe at about 0.3', () => {
    const r = new HoloReaction('idle');
    const frames = run(r, quiet('idle'), 16_000);
    const [lo, hi] = range(frames, 'intensity');
    expect(lo).toBeGreaterThan(0.25);
    expect(hi).toBeLessThan(0.35);
    expect(hi - lo).toBeGreaterThan(0.05);
    expect(frames[frames.length - 1]!.speed).toBeCloseTo(STATE_ENVELOPES.idle.speed, 5);
  });

  it('listening oscillates 0.5–0.8 at speed 2.5', () => {
    const r = new HoloReaction('listening');
    const frames = run(r, quiet('listening'), 4000);
    const [lo, hi] = range(frames, 'intensity');
    expect(lo).toBeGreaterThan(0.49);
    expect(lo).toBeLessThan(0.52);
    expect(hi).toBeGreaterThan(0.78);
    expect(hi).toBeLessThan(0.81);
    expect(frames[0]!.speed).toBe(2.5);
  });

  it('thinking is a fast low pulse, 0.25–0.5 at speed 4, a cycle a second', () => {
    const r = new HoloReaction('thinking');
    const frames = run(r, quiet('thinking'), 3000);
    const [lo, hi] = range(frames, 'intensity');
    expect(lo).toBeGreaterThan(0.24);
    expect(hi).toBeLessThan(0.51);
    expect(hi - lo).toBeGreaterThan(0.24);
    // Upward zero crossings of the wave: one per CYCLE_MS / speed = 1000 ms.
    let crossings = 0;
    for (let i = 1; i < frames.length; i++) if (frames[i - 1]!.wave < 0 && frames[i]!.wave >= 0) crossings++;
    expect(crossings).toBe(3);
  });

  it('speaking follows the voice at once: 0.3 + 0.7 × volume', () => {
    const r = new HoloReaction('speaking');
    const loud = run(r, { state: 'speaking', output: flat(1), input: null }, 150);
    expect(loud[loud.length - 1]!.intensity).toBeGreaterThan(0.95);
    const settled = run(r, { state: 'speaking', output: flat(0.5), input: null }, 2000);
    expect(settled[settled.length - 1]!.intensity).toBeCloseTo(0.3 + 0.7 * shapeVolume(0.5, OUTPUT_ACTIVITY.responseExponent), 3);
    const silent = run(r, quiet('speaking'), 3000);
    expect(silent[silent.length - 1]!.intensity).toBeCloseTo(0.3, 2);
  });

  it('acting pulses quicker than listening; an error is still', () => {
    expect(STATE_ENVELOPES.acting.speed).toBeGreaterThan(STATE_ENVELOPES.speaking.speed);
    const r = new HoloReaction('error');
    const frames = run(r, quiet('error'), 2000);
    expect(new Set(frames.map((f) => f.intensity.toFixed(6))).size).toBe(1);
    expect(frames[frames.length - 1]!.clock).toBe(0);
  });

  it('a change of moment blends in, never snaps', () => {
    const r = new HoloReaction('idle');
    run(r, quiet('idle'), 1000);
    let prev = r.step(quiet('idle'), DT).intensity;
    let worst = 0;
    for (const f of run(r, quiet('listening'), 1500)) { worst = Math.max(worst, Math.abs(f.intensity - prev)); prev = f.intensity; }
    for (const f of run(r, quiet('error'), 1500)) { worst = Math.max(worst, Math.abs(f.intensity - prev)); prev = f.intensity; }
    expect(worst).toBeLessThan(0.05);
  });

  it('a stopped clock stays stopped once an error has blended in', () => {
    const r = new HoloReaction('listening');
    run(r, quiet('listening'), 500);
    run(r, quiet('error'), 2000);
    const a = r.step(quiet('error'), DT).clock;
    const b = r.step(quiet('error'), DT).clock;
    expect(b).toBe(a);
  });

  it('WAITING lifts the resting intensity', () => {
    const a = run(new HoloReaction('idle'), quiet('idle'), 1000).pop()!;
    const b = run(new HoloReaction('idle'), quiet('idle', { lift: WAITING_LIFT }), 1000).pop()!;
    expect(b.intensity - a.intensity).toBeCloseTo(WAITING_LIFT, 5);
  });
});

describe('activity and the per-band smoother', () => {
  it('rises faster than it falls, and the exponent lifts a quiet voice', () => {
    expect(OUTPUT_ACTIVITY.riseMs).toBeLessThan(OUTPUT_ACTIVITY.fallMs);
    expect(INPUT_ACTIVITY.riseMs).toBeLessThan(INPUT_ACTIVITY.fallMs);
    const up = activityStep(0, 1, 50, OUTPUT_ACTIVITY);
    const down = 1 - activityStep(1, 0, 50, OUTPUT_ACTIVITY);
    expect(up).toBeGreaterThan(down);
    expect(shapeVolume(0.25, 0.7)).toBeGreaterThan(0.25);
    expect(shapeVolume(Number.NaN, 0.7)).toBe(0);
    expect(shapeVolume(2, 0.7)).toBe(1);
  });

  it('uses k 0.12 bass / 0.08 mids / 0.06 highs on release, attack faster', () => {
    expect(BAND_RELEASE_K).toEqual([0.12, 0.12, 0.08, 0.08, 0.08, 0.06, 0.06, 0.06]);
    for (let b = 0; b < LEVEL_BANDS; b++) expect(BAND_ATTACK_K[b]!).toBeGreaterThan(BAND_RELEASE_K[b]!);
    expect(kForDt(0.12, FRAME_REF_MS)).toBeCloseTo(0.12, 10);
    const one = smoothBandsAR(new Array(LEVEL_BANDS).fill(1), null, FRAME_REF_MS);
    expect(one[0]).toBeCloseTo(0.88, 10);
    expect(one[3]).toBeCloseTo(0.92, 10);
    expect(one[7]).toBeCloseTo(0.94, 10);
  });

  it('is frame-rate free: one 33 ms step is two 16.7 ms steps', () => {
    const target = [1, 0.8, 0.6, 0.4, 0.2, 0.1, 0.5, 0.9];
    const once = smoothBandsAR(new Array(LEVEL_BANDS).fill(0), target, FRAME_REF_MS * 2);
    const half = smoothBandsAR(new Array(LEVEL_BANDS).fill(0), target, FRAME_REF_MS);
    const twice = smoothBandsAR(half, target, FRAME_REF_MS);
    for (let b = 0; b < LEVEL_BANDS; b++) expect(once[b]!).toBeCloseTo(twice[b]!, 10);
  });

  it('writes in place, clamps, and treats a bad value as silence', () => {
    const buf = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const out = smoothBandsAR(buf, [Number.NaN, 2, -1, 0.5, Infinity, 0.5, 0.5, 0.5], 1000, buf);
    expect(out).toBe(buf);
    expect(out[0]).toBeLessThan(0.5);
    expect(out[1]).toBeLessThanOrEqual(1);
    expect(out[2]).toBeGreaterThanOrEqual(0);
    expect(out.every(Number.isFinite)).toBe(true);
  });
});

describe('the two inputs', () => {
  it('JARVIS pushes out: twist, bigger radius, globe bands out', () => {
    const r = new HoloReaction('speaking');
    const f = run(r, { state: 'speaking', output: only(0, 2, 1, 0.9), input: null }, 600).pop()!;
    expect(f.twistOut).toBeGreaterThan(0.8);
    expect(f.rimIn).toBe(0);
    expect(f.radius).toBeGreaterThan(1.05);
    const bands = new Array<number>(LEVEL_BANDS).fill(0);
    const drive = globeDrive(f, bands, { breathe: false });
    expect(bands[0]).toBeGreaterThan(0.9);
    expect(drive.rms).toBeGreaterThan(0.8);
  });

  it('the microphone draws in: inward rim, smaller radius, globe bands in', () => {
    const r = new HoloReaction('listening');
    const f = run(r, { state: 'listening', output: null, input: flat(1, 0.8) }, 600).pop()!;
    expect(f.rimIn).toBeGreaterThan(0.8);
    expect(f.twistOut).toBe(0);
    expect(f.radius).toBeLessThan(0.97);
    const bands = new Array<number>(LEVEL_BANDS).fill(0);
    const drive = globeDrive(f, bands, { breathe: false });
    for (const v of bands) expect(v).toBeLessThan(0);
    expect(drive.rms).toBeLessThan(0);
    expect(drive.mean).toBeLessThan(0);
  });

  it('bass → radius, mids → turbulence, highs → flicker, energy → scale', () => {
    const bass = run(new HoloReaction('speaking'), { state: 'speaking', output: only(0, 2), input: null }, 600).pop()!;
    const mids = run(new HoloReaction('speaking'), { state: 'speaking', output: only(2, 5), input: null }, 600).pop()!;
    const highs = run(new HoloReaction('speaking'), { state: 'speaking', output: only(5, 8), input: null }, 600).pop()!;
    expect(bass.radius).toBeGreaterThan(mids.radius);
    expect(mids.radius).toBeCloseTo(1, 5);
    expect(mids.turbulence).toBeGreaterThan(0.9);
    expect(bass.turbulence).toBeLessThan(0.01);
    expect(highs.flicker).toBeGreaterThan(0.9);
    expect(mids.flicker).toBeLessThan(0.01);
    for (const f of [bass, mids, highs]) expect(f.scale).toBeCloseTo(1 + f.energy * ENERGY_SCALE, 10);
  });

  it('bass grows the surface through the bands and rms, not through the globe scale', () => {
    const f = run(new HoloReaction('speaking'), { state: 'speaking', output: only(0, 2, 1, 0), input: null }, 800).pop()!;
    expect(f.radius).toBeGreaterThan(1.05);
    expect(f.turbulence).toBe(0);
    const bands = new Array<number>(LEVEL_BANDS).fill(0);
    const drive = globeDrive(f, bands, { breathe: false });
    // A quiet band (7) carries only the lift: (1 + 0.24 h) is the radius.
    expect(1 + GLOBE_BAND_GAIN * bands[7]!).toBeCloseTo(f.radius, 10);
    expect(drive.rms).toBeGreaterThan((f.radius - 1) / GLOBE_RMS_GAIN - 1e-9);
    // The disc's mean leaves the lift out; the renderer multiplies the radius in once.
    expect(drive.mean).toBeCloseTo(2 * f.outBands[0]! / LEVEL_BANDS, 6);
  });

  it('the resting breath sits in the equatorial bands, and not when off', () => {
    const f = run(new HoloReaction('idle'), quiet('idle'), 500).pop()!;
    const on = new Array<number>(LEVEL_BANDS).fill(0);
    const off = new Array<number>(LEVEL_BANDS).fill(0);
    globeDrive(f, on, { breathe: true });
    globeDrive(f, off, { breathe: false });
    expect(on[0]).toBeGreaterThan(0.005);
    expect(on[1]).toBeGreaterThan(0);
    expect(on[2]).toBe(0);
    expect(off.every((v) => v === 0)).toBe(true);
  });

  it('stale levels are not levels', () => {
    const l = flat(0.5);
    expect(freshLevels(l, 1000, 1000 + LEVELS_STALE_MS - 1)).toBe(l);
    expect(freshLevels(l, 1000, 1000 + LEVELS_STALE_MS)).toBeNull();
    expect(freshLevels(null, 0, 0)).toBeNull();
  });
});

describe('reduced motion', () => {
  it('flattens every envelope to the one gentle breathe and zeroes turbulence and flicker', () => {
    for (const state of ['listening', 'thinking', 'acting', 'speaking', 'idle'] as const) {
      const e = envelopeFor(state, true);
      expect(e.swing).toBeLessThanOrEqual(0.03);
      expect(e.speed).toBe(0.5);
      expect(e.churn).toBe(0);
    }
    expect(envelopeFor('error', true).speed).toBe(0);
    const r = new HoloReaction('listening', true);
    const frames = run(r, { state: 'listening', output: flat(1), input: flat(1), reducedMotion: true }, 4000);
    const tail = frames.slice(60);
    const [lo, hi] = range(tail, 'intensity');
    expect(hi - lo).toBeLessThan(0.07);
    for (const f of tail) { expect(f.turbulence).toBe(0); expect(f.flicker).toBe(0); }
    const last = tail[tail.length - 1]!;
    expect(last.twistOut).toBeLessThanOrEqual(REDUCED_GAIN + 1e-9);
    expect(last.rimIn).toBeLessThanOrEqual(REDUCED_GAIN + 1e-9);
  });

  it('moves the globe surface at a third of the travel', () => {
    const f = run(new HoloReaction('speaking', true), { state: 'speaking', output: only(5, 8), input: null, reducedMotion: true }, 800).pop()!;
    const full = new Array<number>(LEVEL_BANDS).fill(0);
    const calm = new Array<number>(LEVEL_BANDS).fill(0);
    globeDrive(f, full, { breathe: false });
    globeDrive(f, calm, { breathe: false, reducedMotion: true });
    expect(full[7]!).toBeGreaterThan(0.9);
    expect(calm[7]!).toBeCloseTo(full[7]! * REDUCED_GAIN, 10);
  });
});

describe('determinism and robustness', () => {
  it('two reactions fed the same sequence agree exactly', () => {
    const seq: Array<[ReactionInput, number]> = [];
    for (let i = 0; i < 300; i++) {
      const s: ReactionState = i < 100 ? 'listening' : i < 200 ? 'thinking' : 'speaking';
      const v = Math.abs(Math.sin(i * 0.37));
      seq.push([{ state: s, output: i >= 200 ? flat(v) : null, input: i < 100 ? flat(v * 0.5) : null }, 10 + (i % 7)]);
    }
    const a = new HoloReaction();
    const b = new HoloReaction();
    for (const [input, dt] of seq) expect(copy(a.step(input, dt))).toEqual(copy(b.step(input, dt)));
  });

  it('a bad dt or bad levels leave every number finite', () => {
    const r = new HoloReaction();
    const bad: AudioLevels = { t: 0, bands: [Number.NaN, Infinity, -5, 2, Number.NaN, 0, 0, 0], rms: Number.NaN };
    for (const dt of [Number.NaN, -10, Infinity, 0, 1e9]) {
      const f = r.step({ state: 'speaking', output: bad, input: bad }, dt);
      for (const v of [f.intensity, f.speed, f.phase, f.clock, f.radius, f.scale, f.turbulence, f.flicker, f.rimIn, f.twistOut, f.energy, ...f.bands]) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('a step costs a few microseconds', () => {
    const r = new HoloReaction();
    const input: ReactionInput = { state: 'speaking', output: flat(0.6), input: flat(0.3) };
    const t0 = performance.now();
    for (let i = 0; i < 5000; i++) r.step(input, DT);
    expect((performance.now() - t0) / 5000).toBeLessThan(0.05);
  });
});

describe('simplex3', () => {
  it('is deterministic, bounded and centred', () => {
    let sum = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < 4000; i++) {
      const v = simplex3(i * 0.173 - 40, i * 0.091 + 3, -i * 0.057);
      expect(v).toBe(simplex3(i * 0.173 - 40, i * 0.091 + 3, -i * 0.057));
      sum += v; lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    expect(lo).toBeGreaterThanOrEqual(-1);
    expect(hi).toBeLessThanOrEqual(1);
    expect(hi - lo).toBeGreaterThan(1);
    expect(Math.abs(sum / 4000)).toBeLessThan(0.08);
  });

  it('is continuous', () => {
    for (let i = 0; i < 500; i++) {
      const x = i * 0.31 - 70;
      expect(Math.abs(simplex3(x, 1.7, -2.2) - simplex3(x + 1e-4, 1.7, -2.2))).toBeLessThan(0.01);
    }
  });

  it('picks one of twelve gradients for any corner, negative ones included', () => {
    const seen = new Set<number>();
    for (let i = -40; i < 40; i++) for (let j = -3; j < 3; j++) {
      const g = cornerGradient(i, j, i - j);
      expect(Number.isInteger(g)).toBe(true);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThan(12);
      seen.add(g);
    }
    expect(seen.size).toBe(12);
  });
});

describe('the last frame (the orb reads it)', () => {
  it('is the frame the last step returned, the very object, whichever reaction stepped it', () => {
    const a = new HoloReaction('idle');
    const fa = a.step(quiet('idle'), DT);
    expect(lastReactionFrame()).toBe(fa);
    const b = new HoloReaction('speaking');
    const fb = b.step({ state: 'speaking', output: flat(0.6), input: null }, DT);
    expect(lastReactionFrame()).toBe(fb);
    expect(lastReactionFrame()!.state).toBe('speaking');
    expect(lastReactionFrame()!.twistOut).toBeGreaterThan(0);
  });
});
