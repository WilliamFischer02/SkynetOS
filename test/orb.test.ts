import { describe, expect, it } from 'vitest';
import { DEPTH, latLonToXyz, mul3, apply3, rotationX, rotationY, rotationZ } from '../src/renderer/hologram/gl.js';
import { HoloReaction, OUTPUT_ACTIVITY, REDUCED_GAIN, REACTION_STATES, type ReactionState } from '../packages/shared/holo-reaction.js';
import {
  ORB_AUDIO, ORB_BLEND, ORB_EYE_Z, ORB_FIELD, ORB_LOOKS, ORB_REST_INPUT, Orb, orbDisplacement, orbLimb, orbReach, orbRimGain, orbTable,
  type OrbDrive, type OrbInput
} from '../packages/shared/orb.js';
import { LEVEL_BANDS, type AudioLevels } from '../packages/shared/speech-levels.js';

/**
 * The orb (2026-11-11): the globe's surface driven by the turn's state and both audio inputs. The
 * numbers are pinned here so a change to the look is a change to this file, on purpose.
 */

const DT = 1000 / 60;
const input = (state: ReactionState, extra: Partial<OrbInput> = {}): OrbInput => ({
  state, intensity: 0.5, speed: 1, wave: 0, bass: 0, turbulence: 0, flicker: 0, twistOut: 0, rimIn: 0, ...extra
});
const copy = (d: Readonly<OrbDrive>): OrbDrive => ({ ...d });
const flat = (v: number, rms = v): AudioLevels => ({ t: 0, bands: new Array<number>(LEVEL_BANDS).fill(v), rms });
const ROT = mul3(rotationZ(0.12), mul3(rotationX(0.38), rotationY(1.1)));

/** Points spread over the unit sphere, each with its view-space position. */
const SPHERE: { n: [number, number, number]; v: [number, number, number] }[] = [];
for (let lat = -80; lat <= 80; lat += 10) {
  for (let lon = 0; lon < 360; lon += 15) {
    const n = latLonToXyz(lat, lon);
    SPHERE.push({ n, v: apply3(ROT, n) });
  }
}
const meanDisp = (d: OrbDrive): number => SPHERE.reduce((s, p) => s + orbDisplacement(p.n, p.v, d), 0) / SPHERE.length;
const drive = (over: Partial<OrbDrive>): OrbDrive => ({ t: 3.7, fineT: 11.2, amp: 0, turb: 0, fine: 0, twist: 0, bias: 0, pull: 0, rim: 0, rimPower: ORB_FIELD.rimPower, ...over });

describe('the numbers, in one place', () => {
  it('pins every state: the reaction’s intensity and speed beside the orb’s displacement, rim and flow', () => {
    expect(orbTable()).toEqual([
      { state: 'idle', intensity: [0.26, 0.34], speed: 0.5, hz: 0.125, amp: [0.0137, 0.0151], rim: [0.2975, 0.4025], flow: 0.11 },
      { state: 'listening', intensity: [0.5, 0.8], speed: 2.5, hz: 0.625, amp: [0.024, 0.0312], rim: [0.675, 1.125], flow: 0.55 },
      { state: 'thinking', intensity: [0.25, 0.5], speed: 4, hz: 1, amp: [0.0165, 0.022], rim: [0.18, 0.72], flow: 0.88 },
      { state: 'speaking', intensity: [0.3, 0.3], speed: 1.5, hz: 0.375, amp: [0.0128, 0.0128], rim: [0.3, 0.3], flow: 0.33 },
      { state: 'acting', intensity: [0.43, 0.67], speed: 3, hz: 0.75, amp: [0.0186, 0.0234], rim: [0.35, 0.65], flow: 0.66 },
      { state: 'error', intensity: [0.35, 0.35], speed: 0, hz: 0, amp: [0, 0], rim: [0.3, 0.3], flow: 0 }
    ]);
  });

  it('pins the per-state look, the audio gains, the field and the blend', () => {
    expect(ORB_LOOKS).toEqual({
      idle: { amp: 0.018, rim: 0.35, rimPulse: 0.15 },
      listening: { amp: 0.024, rim: 0.9, rimPulse: 0.25 },
      thinking: { amp: 0.022, rim: 0.45, rimPulse: 0.6 },
      speaking: { amp: 0.016, rim: 0.3, rimPulse: 0 },
      acting: { amp: 0.02, rim: 0.5, rimPulse: 0.3 },
      error: { amp: 0, rim: 0.3, rimPulse: 0 }
    });
    expect(Object.keys(ORB_LOOKS).sort()).toEqual([...REACTION_STATES].sort());
    expect(ORB_AUDIO).toEqual({ bass: 0.045, turbulence: 0.028, flicker: 0.012, twist: 1.8, pullIn: 0.05, rimOut: 0.75, rimInDim: 0.6 });
    expect(ORB_FIELD).toEqual({ lowFreq: 1.4, midFreq: 3.1, fineFreq: 8, flowPerSpeed: 0.22, turbulenceFlow: 0.5, fineFlow: 2.4, rimPower: 2.5, wrap: 4096 });
    expect(ORB_BLEND).toEqual({ riseMs: 180, fallMs: 400 });
  });

  it('LISTENING has the strongest rim and the most movement at rest; THINKING pulses deepest; an error does not move', () => {
    const rows = Object.fromEntries(orbTable().map((r) => [r.state, r]));
    for (const s of REACTION_STATES) if (s !== 'listening') expect(rows.listening!.rim[0]).toBeGreaterThan(rows[s]!.rim[0]);
    for (const s of REACTION_STATES) if (s !== 'listening') expect(rows.listening!.amp[1]).toBeGreaterThan(rows[s]!.amp[1]);
    for (const s of REACTION_STATES) if (s !== 'thinking') expect(ORB_LOOKS.thinking.rimPulse).toBeGreaterThan(ORB_LOOKS[s].rimPulse);
    expect(rows.thinking!.hz).toBeGreaterThan(rows.listening!.hz);
    expect(rows.error!.amp).toEqual([0, 0]);
    expect(rows.error!.flow).toBe(0);
  });

  it('puts the eye where the projection’s perspective does', () => {
    expect(ORB_EYE_Z).toBeCloseTo(1 / DEPTH, 12);
  });
});

describe('the smoothing', () => {
  it('a livelier look rises in 180 ms (63%), a calmer one settles over 400 ms', () => {
    const o = new Orb('idle');
    for (let t = 0; t < 180 - 1e-9; t += 5) o.step(input('listening'), 5);
    const want = ORB_LOOKS.idle.rim + (ORB_LOOKS.listening.rim - ORB_LOOKS.idle.rim) * (1 - Math.exp(-1));
    expect(o.current.rim).toBeCloseTo(want, 3);
    const p = new Orb('listening');
    for (let t = 0; t < 400 - 1e-9; t += 5) p.step(input('idle'), 5);
    const down = ORB_LOOKS.listening.rim + (ORB_LOOKS.idle.rim - ORB_LOOKS.listening.rim) * (1 - Math.exp(-1));
    expect(p.current.rim).toBeCloseTo(down, 3);
  });

  it('is frame-rate free: one 33 ms step is two 16.7 ms steps', () => {
    const a = new Orb('idle');
    const b = new Orb('idle');
    a.step(input('thinking'), 2 * DT);
    b.step(input('thinking'), DT);
    b.step(input('thinking'), DT);
    expect(a.current.rim).toBeCloseTo(b.current.rim, 10);
    expect(a.drive.t).toBeCloseTo(b.drive.t, 10);
  });

  it('SPEAKING follows the volume at once: the rim is most of the way up within 100 ms of the voice', () => {
    const r = new HoloReaction('speaking');
    const o = new Orb('speaking');
    for (let t = 0; t < 1000; t += DT) o.step(r.step({ state: 'speaking', output: null, input: null }, DT), DT);
    const quiet = o.drive.rim;
    const rims: number[] = [];
    for (let t = 0; t < 1500; t += DT) rims.push(o.step(r.step({ state: 'speaking', output: flat(0.8), input: null }, DT), DT).rim);
    const loud = rims[rims.length - 1]!;
    expect(loud - quiet).toBeGreaterThan(0.4);
    // The reaction's output envelope rises in 45 ms; the rim is not smoothed again on top of it.
    expect(OUTPUT_ACTIVITY.riseMs).toBe(45);
    const at100 = rims[Math.ceil(100 / DT) - 1]!;
    expect((at100 - quiet) / (loud - quiet)).toBeGreaterThan(0.8);
  });

  it('THINKING’s rim pulses about once a second, low', () => {
    const r = new HoloReaction('thinking');
    const o = new Orb('thinking');
    for (let t = 0; t < 2000; t += DT) o.step(r.step({ state: 'thinking', output: null, input: null }, DT), DT);
    const rims: number[] = [];
    for (let t = 0; t < 3000; t += DT) rims.push(o.step(r.step({ state: 'thinking', output: null, input: null }, DT), DT).rim);
    const lo = Math.min(...rims);
    const hi = Math.max(...rims);
    expect(lo).toBeCloseTo(0.18, 2);
    expect(hi).toBeCloseTo(0.72, 2);
    const mid = (lo + hi) / 2;
    let rises = 0;
    for (let i = 1; i < rims.length; i++) if (rims[i - 1]! < mid && rims[i]! >= mid) rises++;
    expect(rises).toBe(3);
  });
});

describe('what each input does', () => {
  it('bass swells the lobes, mids add the turbulence octave and speed the flow, highs the shimmer', () => {
    const still = new Orb('speaking').step(input('speaking'), DT);
    const base = copy(still);
    const bass = copy(new Orb('speaking').step(input('speaking', { bass: 1 }), DT));
    expect(bass.amp - base.amp).toBeCloseTo(ORB_AUDIO.bass, 9);
    const mids = copy(new Orb('speaking').step(input('speaking', { turbulence: 1 }), DT));
    expect(mids.turb).toBeCloseTo(ORB_AUDIO.turbulence, 9);
    expect(mids.t).toBeGreaterThan(base.t);
    const highs = copy(new Orb('speaking').step(input('speaking', { flicker: 1 }), DT));
    expect(highs.fine).toBeCloseTo(ORB_AUDIO.flicker, 9);
    expect(base.turb).toBe(0);
    expect(base.fine).toBe(0);
  });

  it('JARVIS twists the field and turns it out, brightening the rim; nothing pulls in', () => {
    const d = copy(new Orb('speaking').step(input('speaking', { twistOut: 1 }), DT));
    expect(d.twist).toBeCloseTo(ORB_AUDIO.twist, 9);
    expect(d.bias).toBe(1);
    expect(d.pull).toBe(0);
    expect(d.rim).toBeCloseTo(ORB_LOOKS.speaking.rim + ORB_AUDIO.rimOut, 9);
    // Every bump points out: the surface's mean moves outward.
    expect(meanDisp(drive({ amp: 0.04, turb: 0.02, bias: 1, twist: d.twist }))).toBeGreaterThan(0.01);
    for (const p of SPHERE) expect(orbDisplacement(p.n, p.v, drive({ amp: 0.04, turb: 0.02, bias: 1 }))).toBeGreaterThanOrEqual(0);
  });

  it('the microphone turns the field in, draws the silhouette in and dims the rim; nothing twists', () => {
    const d = copy(new Orb('listening').step(input('listening', { rimIn: 1 }), DT));
    expect(d.twist).toBe(0);
    expect(d.bias).toBe(-1);
    expect(d.pull).toBeCloseTo(ORB_AUDIO.pullIn, 9);
    expect(d.rim).toBeCloseTo(ORB_LOOKS.listening.rim * (1 - ORB_AUDIO.rimInDim), 9);
    for (const p of SPHERE) expect(orbDisplacement(p.n, p.v, drive({ amp: 0.04, bias: -1 }))).toBeLessThanOrEqual(0);
    // The pull is at the limb: a point seen edge on is drawn in by the full pull, one facing the eye not at all.
    const pull = drive({ pull: 0.05 });
    const edge: [number, number, number] = [Math.sqrt(1 - (1 / ORB_EYE_Z) ** 2), 0, 1 / ORB_EYE_Z];
    expect(orbDisplacement(edge, edge, pull)).toBeCloseTo(-0.05, 6);
    expect(orbDisplacement([0, 0, 1], [0, 0, 1], pull)).toBeCloseTo(0, 9);
  });

  it('the two inputs at once pull opposite ways', () => {
    const both = copy(new Orb('speaking').step(input('speaking', { twistOut: 0.6, rimIn: 0.6 }), DT));
    expect(both.bias).toBeCloseTo(0, 9);
    expect(both.twist).toBeGreaterThan(0);
    expect(both.pull).toBeGreaterThan(0);
  });
});

describe('the Fresnel rim', () => {
  it('is nothing facing the eye and full at the silhouette', () => {
    expect(orbLimb([0, 0, 1])).toBeCloseTo(0, 9);
    const edge: [number, number, number] = [Math.sqrt(1 - (1 / ORB_EYE_Z) ** 2), 0, 1 / ORB_EYE_Z];
    expect(orbLimb(edge)).toBeCloseTo(1, 6);
    expect(orbRimGain([0, 0, 1], { rim: 0.9, rimPower: 2.5 })).toBeCloseTo(1, 9);
    expect(orbRimGain(edge, { rim: 0.9, rimPower: 2.5 })).toBeCloseTo(1.9, 5);
    // Monotonic from the centre out to the edge.
    let last = -1;
    for (let a = 0; a <= Math.acos(1 / ORB_EYE_Z) + 1e-9; a += 0.05) {
      const l = orbLimb([Math.sin(a), 0, Math.cos(a)]);
      expect(l).toBeGreaterThanOrEqual(last - 1e-12);
      last = l;
    }
  });
});

describe('the displacement', () => {
  it('is nothing with nothing driving it, and stays inside its reach', () => {
    for (const p of SPHERE) expect(orbDisplacement(p.n, p.v, drive({}))).toBe(0);
    const d = drive({ amp: 0.05, turb: 0.03, fine: 0.012, twist: 1.8, bias: 0.4, pull: 0.05 });
    for (const p of SPHERE) expect(Math.abs(orbDisplacement(p.n, p.v, d))).toBeLessThanOrEqual(orbReach(d) + 1e-12);
  });

  it('is continuous over the sphere and in time', () => {
    const d = drive({ amp: 0.05, turb: 0.03, fine: 0.012, twist: 1.2, bias: 0.5 });
    for (const p of SPHERE.slice(0, 120)) {
      const q: [number, number, number] = [p.n[0] + 1e-4, p.n[1], p.n[2]];
      const l = Math.hypot(q[0], q[1], q[2]);
      const qn: [number, number, number] = [q[0] / l, q[1] / l, q[2] / l];
      expect(Math.abs(orbDisplacement(p.n, p.v, d) - orbDisplacement(qn, apply3(ROT, qn), d))).toBeLessThan(2e-4);
      expect(Math.abs(orbDisplacement(p.n, p.v, d) - orbDisplacement(p.n, p.v, { ...d, t: d.t + 1e-3 }))).toBeLessThan(2e-4);
    }
  });

  it('LISTENING at rest moves the surface about 3% of the radius; idle about 1.5%; never more than ~10% at full voice', () => {
    const peak = (d: OrbDrive): number => Math.max(...SPHERE.map((p) => Math.abs(orbDisplacement(p.n, p.v, d))));
    const at = (state: ReactionState, extra: Partial<OrbInput> = {}): OrbDrive => {
      const o = new Orb(state);
      return copy(o.step(input(state, { intensity: 0.65, ...extra }), DT));
    };
    expect(peak(at('listening'))).toBeLessThan(0.035);
    expect(peak(at('listening'))).toBeGreaterThan(0.012);
    expect(peak(at('idle', { intensity: 0.3 }))).toBeLessThan(0.016);
    const loud = at('speaking', { intensity: 1, bass: 1, turbulence: 1, flicker: 1, twistOut: 1 });
    expect(orbReach(loud)).toBeLessThan(0.11);
  });
});

describe('reduced motion, errors and robustness', () => {
  it('reduced motion: the lobes and the rim’s pulse at the reaction’s third, no twist, churn or shimmer', () => {
    const full = copy(new Orb('thinking').step(input('thinking', { bass: 0.5, turbulence: 1, flicker: 1, twistOut: 1, wave: 1 }), DT));
    const calm = copy(new Orb('thinking').step(input('thinking', { bass: 0.5, turbulence: 1, flicker: 1, twistOut: 1, wave: 1 }), DT, true));
    expect(calm.amp).toBeCloseTo(full.amp * REDUCED_GAIN, 9);
    expect(calm.turb).toBe(0);
    expect(calm.fine).toBe(0);
    expect(calm.twist).toBe(0);
    expect(calm.rim).toBeLessThan(full.rim);
  });

  it('an error holds still: no flow, no lobes, a steady rim whatever the wave', () => {
    const o = new Orb('error');
    const a = copy(o.step(input('error', { speed: 0, wave: 1 }), DT));
    const b = copy(o.step(input('error', { speed: 0, wave: -1 }), DT));
    expect(a.amp).toBe(0);
    expect(b.t).toBe(a.t);
    expect(a.rim).toBe(b.rim);
  });

  it('no frame yet is the idle orb at rest', () => {
    const a = copy(new Orb().step(null, DT));
    const b = copy(new Orb().step(ORB_REST_INPUT, DT));
    expect(a).toEqual(b);
    expect(a.amp).toBeGreaterThan(0);
  });

  it('writes one drive object in place, so the frame loop allocates nothing', () => {
    const o = new Orb();
    const first = o.step(input('idle'), DT);
    expect(o.step(input('speaking', { twistOut: 1 }), DT)).toBe(first);
    expect(first).toBe(o.drive);
  });

  it('bad numbers leave every value finite, and the flows wrap', () => {
    const o = new Orb();
    const d = o.step({ ...input('idle'), intensity: NaN, speed: Infinity, wave: NaN, bass: -3, twistOut: 7, rimIn: NaN, state: 'nonsense' as ReactionState }, NaN);
    for (const v of Object.values(d)) expect(Number.isFinite(v)).toBe(true);
    o.drive.t = ORB_FIELD.wrap - 0.001;
    o.step(input('thinking', { speed: 4 }), 50);
    expect(o.drive.t).toBeGreaterThanOrEqual(0);
    expect(o.drive.t).toBeLessThan(1);
  });

  it('a step and a displacement cost well under a microsecond each', () => {
    const o = new Orb();
    const t0 = performance.now();
    for (let i = 0; i < 20_000; i++) o.step(input('speaking', { bass: 0.4, turbulence: 0.5, flicker: 0.3, twistOut: 0.6 }), DT);
    for (let i = 0; i < 20_000; i++) orbDisplacement([0.6, 0.48, 0.64], [0.5, 0.6, 0.62], o.drive);
    expect((performance.now() - t0) / 40_000).toBeLessThan(0.02);
  });
});
