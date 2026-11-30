import { describe, expect, it } from 'vitest';
import { ENERGY_SCALE, HoloReaction, type ReactionFrame, type ReactionState } from '../packages/shared/holo-reaction.js';
import { LEVEL_BANDS, type AudioLevels } from '../packages/shared/speech-levels.js';
import { globeScale } from '../src/renderer/hologram/gl.js';
import {
  DEFAULT_HUD_BOUNDS,
  HUD_EDGE_MARGIN_PX,
  HUD_FLOATS,
  HUD_MAX_VERTS,
  HUD_NOISE_REACH,
  RIBBON_HIGHEST,
  RIBBON_MIN_AMP,
  PULSE_FROM,
  PULSE_RINGS,
  RIBBON_SAMPLES,
  RIBBON_STRANDS,
  RIBBON_Y,
  SPECTRUM_R,
  SPECTRUM_TICKS,
  advancePulse,
  bandAtAngle,
  buildHud,
  buildPulses,
  buildRibbon,
  buildSpectrum,
  fitRibbon,
  hudBounds,
  ribbonWave
} from '../src/renderer/hologram/hud.js';
import { SPAWN_GAIN, SPAWN_REST, TRAIL, WISP_COUNT, fillWisps, orbitFor, spawnAlpha, spawnThreshold, type WispFill } from '../src/renderer/hologram/wisps.js';

const DT = 1000 / 60;
const flat = (v: number): AudioLevels => ({ t: 0, bands: new Array<number>(LEVEL_BANDS).fill(v), rms: v });

function settle(state: ReactionState, output: AudioLevels | null, input: AudioLevels | null, ms = 800): ReactionFrame {
  const r = new HoloReaction(state);
  let f: Readonly<ReactionFrame> = r.step({ state, output, input }, 0);
  for (let t = 0; t < ms; t += DT) f = r.step({ state, output, input }, DT);
  return { ...f, bands: [...f.bands], outBands: [...f.outBands], inBands: [...f.inBands] };
}

const OPTS = { alpha: 1, reducedMotion: false };
const buf = (): Float32Array => new Float32Array(HUD_MAX_VERTS * HUD_FLOATS);
const radiusAt = (d: Float32Array, v: number): number => Math.hypot(d[v * HUD_FLOATS]!, d[v * HUD_FLOATS + 1]!);

describe('the HUD layout', () => {
  it('fills exactly its buffer, every number finite', () => {
    const out = buf();
    const layout = buildHud(settle('speaking', flat(0.7), flat(0.3)), 0.3, OPTS, out);
    expect(layout.spectrum).toEqual({ first: 0, count: SPECTRUM_TICKS * 2 });
    expect(layout.pulses.first).toBe(SPECTRUM_TICKS * 2);
    expect(layout.ribbon.count).toBe(RIBBON_STRANDS * (RIBBON_SAMPLES - 1) * 2);
    expect(layout.ribbon.first + layout.ribbon.count).toBe(HUD_MAX_VERTS);
    expect(out.every(Number.isFinite)).toBe(true);
  });

  it('alpha 0 draws nothing', () => {
    const out = buf();
    buildHud(settle('speaking', flat(1), flat(1)), 0.5, { alpha: 0, reducedMotion: false }, out);
    for (let v = 0; v < HUD_MAX_VERTS; v++) expect(out[v * HUD_FLOATS + 2]).toBe(0);
  });
});

describe('the spectrum ring', () => {
  it('reads bands as the globe does: band 0 at the equator, the last at the poles', () => {
    const bands = [1, 0, 0, 0, 0, 0, 0, 0.5];
    expect(bandAtAngle(bands, 0)).toBe(1);
    expect(bandAtAngle(bands, Math.PI)).toBeCloseTo(1, 10);
    expect(bandAtAngle(bands, Math.PI / 2)).toBe(0.5);
    expect(bandAtAngle(bands, -Math.PI / 2)).toBe(0.5);
  });

  it('JARVIS draws ticks outward, the microphone inward', () => {
    const rest = buf();
    const voice = buf();
    const mic = buf();
    buildSpectrum(settle('idle', null, null), OPTS, rest);
    buildSpectrum(settle('speaking', flat(1), null), OPTS, voice);
    buildSpectrum(settle('listening', null, flat(1)), OPTS, mic);
    for (let t = 0; t < SPECTRUM_TICKS; t++) {
      const inner = t * 2;
      const outer = t * 2 + 1;
      expect(radiusAt(rest, inner)).toBeLessThan(SPECTRUM_R);
      expect(radiusAt(rest, outer)).toBeGreaterThan(SPECTRUM_R);
      expect(radiusAt(voice, outer)).toBeGreaterThan(radiusAt(rest, outer) + 0.1);
      expect(radiusAt(voice, inner)).toBeCloseTo(radiusAt(rest, inner), 2);
      expect(radiusAt(mic, inner)).toBeLessThan(radiusAt(rest, inner) - 0.05);
      expect(radiusAt(mic, outer)).toBeCloseTo(radiusAt(rest, outer), 2);
    }
  });
});

describe('the pulse rings', () => {
  it('travel outward, inward while LISTENING, not at all on an error', () => {
    const speaking = settle('speaking', null, null);
    const listening = settle('listening', null, null);
    const error = settle('error', null, null, 3000);
    expect(advancePulse(0.5, speaking, 100)).toBeGreaterThan(0.5);
    expect(advancePulse(0.5, listening, 100)).toBeLessThan(0.5);
    expect(advancePulse(0.5, error, 100)).toBe(0.5);
    const p = advancePulse(0.999, listening, 0);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThan(1);
    expect(advancePulse(0.01, listening, 100)).toBeGreaterThan(0.5);
  });

  it('are born and die dark, and hold still under reduced motion', () => {
    const f = settle('listening', null, null);
    const a = buf();
    buildPulses(f, 0, OPTS, a);
    // Ring 0 at phase 0 sits at the limb with no light.
    expect(radiusAt(a, 0)).toBeCloseTo(PULSE_FROM, 5);
    expect(a[2]).toBeCloseTo(0, 6);
    const still1 = buf();
    const still2 = buf();
    buildPulses(f, 0.1, { alpha: 1, reducedMotion: true }, still1);
    buildPulses(f, 0.7, { alpha: 1, reducedMotion: true }, still2);
    expect(Array.from(still1)).toEqual(Array.from(still2));
    expect(PULSE_RINGS).toBe(3);
  });
});

describe('the oscilloscope ribbon', () => {
  it('lies flat with no audio and no breath, and tapers to its line at both ends', () => {
    const f = settle('error', null, null, 3000);
    f.wave = 0;
    const out = buf();
    const end = buildRibbon(f, OPTS, out);
    for (let v = 0; v < end / HUD_FLOATS; v++) expect(out[v * HUD_FLOATS + 1]).toBeCloseTo(RIBBON_Y, 6);
    const loud = settle('speaking', flat(1), null);
    const out2 = buf();
    buildRibbon(loud, OPTS, out2);
    let swing = 0;
    for (let v = 0; v < (RIBBON_SAMPLES - 1) * 2; v++) swing = Math.max(swing, Math.abs(out2[v * HUD_FLOATS + 1]! - RIBBON_Y));
    expect(swing).toBeGreaterThan(0.05);
    expect(out2[1]).toBeCloseTo(RIBBON_Y, 6);
    expect(out2[((RIBBON_SAMPLES - 1) * 2 - 1) * HUD_FLOATS + 1]).toBeCloseTo(RIBBON_Y, 6);
  });

  it('stays within −1..1 and freezes its drift under reduced motion', () => {
    const f = settle('speaking', flat(1), flat(1));
    for (let i = 0; i <= 50; i++) {
      const w = ribbonWave(f, i / 50, 0.7, false);
      expect(w).toBeGreaterThanOrEqual(-1);
      expect(w).toBeLessThanOrEqual(1);
    }
    const g = { ...f, clock: f.clock + 5000 };
    expect(ribbonWave(f, 0.3, 0, true)).toBe(ribbonWave(g, 0.3, 0, true));
    expect(ribbonWave(f, 0.3, 0, false)).not.toBe(ribbonWave(g, 0.3, 0, false));
  });
});

describe('the canvas edge', () => {
  // Loudest possible: every band full on both inputs, full energy, full turbulence.
  const loudest = (): ReactionFrame => ({ ...settle('speaking', flat(1), flat(1)), scale: 1 + ENERGY_SCALE, turbulence: 1 });

  it('no lit vertex, noise included, comes within the margin of any edge, at any size or aspect', () => {
    const sizes: Array<[number, number]> = [[480, 480], [320, 320], [1600, 900], [900, 1600], [1080, 1080], [200, 200], [160, 160], [2400, 300], [300, 2400], [100, 100], [60, 60]];
    const f = loudest();
    let lit480 = 0;
    for (const [w, h] of sizes) {
      const scale = globeScale(w, h);
      const aspect = w / h;
      const bounds = hudBounds(scale, aspect, h);
      for (const phase of [0, 0.2, 0.45, 0.7, 0.95]) {
        const out = buf();
        buildHud(f, phase, { alpha: 1, reducedMotion: false, bounds }, out);
        for (let v = 0; v < HUD_MAX_VERTS; v++) {
          const o = v * HUD_FLOATS;
          if (out[o + 2]! <= 0) continue;
          if (w === 480 && h === 480) lit480++;
          // The farthest the shader's noise can carry this vertex, then to device pixels from the centre.
          const x = Math.abs(out[o]!) + HUD_NOISE_REACH * Math.abs(out[o + 3]!);
          const y = Math.abs(out[o + 1]!) + HUD_NOISE_REACH * Math.abs(out[o + 4]!);
          const pxX = ((x * scale) / aspect) * (w / 2);
          const pxY = y * scale * (h / 2);
          expect(w / 2 - pxX, `${w}x${h} vertex ${v} x`).toBeGreaterThanOrEqual(HUD_EDGE_MARGIN_PX - 1e-3);
          expect(h / 2 - pxY, `${w}x${h} vertex ${v} y`).toBeGreaterThanOrEqual(HUD_EDGE_MARGIN_PX - 1e-3);
        }
      }
    }
    expect(lit480).toBeGreaterThan(HUD_MAX_VERTS);
  });

  it('the ribbon gives up swing first, then rises, then hides; it is never clipped', () => {
    const roomy = fitRibbon({ halfW: 3, halfH: 2 }, 0.18);
    expect(roomy).toEqual({ y: RIBBON_Y, amp: 0.18, half: 0.95, visible: true });
    const tight = fitRibbon({ halfW: 3, halfH: -RIBBON_Y + HUD_NOISE_REACH + 0.1 }, 0.18);
    expect(tight.y).toBe(RIBBON_Y);
    expect(tight.amp).toBeCloseTo(0.1, 10);
    const tighter = fitRibbon({ halfW: 3, halfH: -RIBBON_Y + HUD_NOISE_REACH + 0.01 }, 0.18);
    expect(tighter.visible).toBe(true);
    expect(tighter.amp).toBe(RIBBON_MIN_AMP);
    expect(tighter.y).toBeGreaterThan(RIBBON_Y);
    expect(-tighter.y + tighter.amp + HUD_NOISE_REACH).toBeCloseTo(-RIBBON_Y + HUD_NOISE_REACH + 0.01, 10);
    expect(fitRibbon({ halfW: 3, halfH: RIBBON_HIGHEST }, 0.18).visible).toBe(false);
    expect(fitRibbon({ halfW: 0.1, halfH: 2 }, 0.18).visible).toBe(false);
    expect(fitRibbon({ halfW: 0.5, halfH: 2 }, 0.18).half).toBe(0.5);
    const out = buf();
    const end = buildRibbon(loudest(), { alpha: 1, reducedMotion: false, bounds: { halfW: 3, halfH: RIBBON_HIGHEST } }, out);
    for (let v = 0; v < end / HUD_FLOATS; v++) expect(out[v * HUD_FLOATS + 2]).toBe(0);
  });

  it('measures the box from the canvas: 480 px square by default, more room when tall', () => {
    const b = hudBounds(globeScale(480, 480), 1, 480);
    expect(b.halfH).toBeCloseTo(1 / 0.58 - HUD_EDGE_MARGIN_PX / (0.58 * 240), 10);
    expect(b.halfW).toBeCloseTo(b.halfH, 10);
    expect(DEFAULT_HUD_BOUNDS).toEqual(b);
    const tall = hudBounds(globeScale(480, 960), 0.5, 960);
    expect(tall.halfH).toBeGreaterThan(b.halfH);
    const bad = hudBounds(Number.NaN, Number.NaN, Number.NaN);
    expect(Number.isFinite(bad.halfW) && Number.isFinite(bad.halfH)).toBe(true);
  });
});

describe('budget', () => {
  it('each HUD layer builds in well under 0.5 ms', () => {
    const f = settle('speaking', flat(0.8), flat(0.4));
    const out = buf();
    const time = (fn: () => void): number => {
      for (let i = 0; i < 50; i++) fn();
      const t0 = performance.now();
      for (let i = 0; i < 400; i++) fn();
      return (performance.now() - t0) / 400;
    };
    const spectrum = time(() => buildSpectrum(f, OPTS, out));
    const pulses = time(() => buildPulses(f, 0.4, OPTS, out));
    const ribbon = time(() => buildRibbon(f, OPTS, out));
    console.info(`[hud] CPU per frame: spectrum ${spectrum.toFixed(4)} ms · pulses ${pulses.toFixed(4)} ms · ribbon ${ribbon.toFixed(4)} ms`);
    expect(spectrum).toBeLessThan(0.5);
    expect(pulses).toBeLessThan(0.5);
    expect(ribbon).toBeLessThan(0.5);
  });
});

describe('the wisps', () => {
  const orbits = Array.from({ length: WISP_COUNT }, (_, i) => orbitFor(0x9e3779b9 ^ (i * 2654435761)));
  const fill = (over: Partial<WispFill> = {}): WispFill => ({ clock: 12_345, energy: 0.3, spread: 1, share: SPAWN_REST, turbulence: 0, noiseT: 0, twist: 0, pull: 0, ...over });
  const data = (): Float32Array => new Float32Array(WISP_COUNT * (TRAIL - 1) * 8);
  const meanRadius = (d: Float32Array, n: number): number => {
    let s = 0;
    for (let v = 0; v < n; v++) s += Math.hypot(d[v * 4]!, d[v * 4 + 1]!, d[v * 4 + 2]!);
    return s / Math.max(1, n);
  };

  it('spawn with energy: about two in three at rest, all of them with a voice', () => {
    const rest = fillWisps(orbits, fill(), data());
    const full = fillWisps(orbits, fill({ share: SPAWN_REST + SPAWN_GAIN }), data());
    expect(full).toBe(WISP_COUNT * (TRAIL - 1) * 2);
    expect(rest / full).toBeGreaterThan(0.6);
    expect(rest / full).toBeLessThan(0.75);
    expect(spawnAlpha(0.2, SPAWN_REST)).toBe(1);
    expect(spawnAlpha(0.99, SPAWN_REST)).toBe(0);
    for (let i = 0; i < 50; i++) { expect(spawnThreshold(i)).toBeGreaterThanOrEqual(0); expect(spawnThreshold(i)).toBeLessThan(1); }
  });

  it('the microphone pulls them in, the voice pushes and twists them out', () => {
    const full = { share: 1.2 };
    const a = data(); const n = fillWisps(orbits, fill(full), a);
    const b = data(); fillWisps(orbits, fill({ ...full, pull: 1 }), b);
    const c = data(); fillWisps(orbits, fill({ ...full, twist: 1 }), c);
    expect(meanRadius(b, n)).toBeLessThan(meanRadius(a, n) * 0.95);
    expect(meanRadius(c, n)).toBeGreaterThan(meanRadius(a, n) * 1.03);
    // The twist turns points about y: x/z change even where the radius barely does.
    let moved = 0;
    for (let v = 0; v < n; v++) if (Math.abs(c[v * 4]! - a[v * 4]!) > 0.01) moved++;
    expect(moved / n).toBeGreaterThan(0.5);
  });

  it('turbulence displaces them through the noise field, deterministically', () => {
    const a = data(); const n = fillWisps(orbits, fill({ share: 1.2 }), a);
    const b = data(); fillWisps(orbits, fill({ share: 1.2, turbulence: 1, noiseT: 3 }), b);
    const c = data(); fillWisps(orbits, fill({ share: 1.2, turbulence: 1, noiseT: 3 }), c);
    expect(Array.from(b)).toEqual(Array.from(c));
    let moved = 0;
    for (let v = 0; v < n; v++) if (Math.abs(b[v * 4]! - a[v * 4]!) > 1e-3) moved++;
    expect(moved / n).toBeGreaterThan(0.5);
  });

  it('fill all of them, with noise and twist, inside the frame budget', () => {
    const d = data();
    const f = fill({ share: 1.2, turbulence: 1, twist: 1, pull: 0.5, noiseT: 1 });
    for (let i = 0; i < 20; i++) fillWisps(orbits, { ...f, clock: f.clock + i * 16 }, d);
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) fillWisps(orbits, { ...f, clock: f.clock + i * 16 }, d);
    const ms = (performance.now() - t0) / 200;
    console.info(`[wisps] CPU per frame, every wisp out, noise and twist on: ${ms.toFixed(4)} ms`);
    expect(ms).toBeLessThan(2);
  });
});
