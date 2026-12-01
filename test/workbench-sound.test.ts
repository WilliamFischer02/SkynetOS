import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WB_CAMERA } from '../packages/shared/workbench-camera.js';
import {
  DEFAULT_SOUND, SOUND_CUES, SOUND_LANGUAGE, SOUND_PITCH, SOUND_RECIPES, SOUND_TICK_HZ, WB_SOUND, WorkbenchSoundMap, createSoundQuantities, dbToGain, gainToDb,
  limit, limiterCurve, radiusPitch, readSoundSettings, recipeMs,
  type SoundCue, type SoundFrame, type SoundQuantities, type SoundSettings
} from '../packages/shared/workbench-sound.js';
import { createWorkbenchSound, type WorkbenchSound } from '../src/renderer/hologram/sound.js';

/**
 * The Workbench's sound, the pure half (packages/shared/workbench-sound.ts): the language as
 * numbers, and the mapping from what the Workbench measures to voices.
 *
 * Held here: that a fast sweep is a texture and not a machine gun; that it gets out of JARVIS's way
 * by the levels the window already receives, and is silent while he listens; that nothing is
 * emitted when the setting is off, the window hidden or the clock paused; that NOTHING SOUNDS FOR
 * WHAT DID NOT HAPPEN; that there are never more voices than there are; and that the same inputs
 * give the same voices, at any frame rate.
 *
 * No test waits for real time, and none makes a sound: this half has no audio in it. The last
 * block is the audio half (src/renderer/hologram/sound.ts) with an AudioContext that is a stand-in:
 * when the one real context is made, when the device is let go, and that nothing is ever queued.
 */

const FRAME = 1000 / 60;

interface Heard { cue: SoundCue; t: number; gain: number; rate: number; bright: number; pan: number; slot: number; steal: boolean }

/** A map, the one object of quantities it is fed, a clock, and everything it has asked to be played. */
class Rig {
  readonly map: WorkbenchSoundMap;
  readonly q: SoundQuantities = createSoundQuantities();
  readonly heard: Heard[] = [];
  t = 0;
  private angle = 0;

  constructor(settings: Partial<SoundSettings> = {}, start: 'inside' | 'outside' = 'inside') {
    this.map = new WorkbenchSoundMap(settings);
    // The first frame is where things are, and makes no sound: begin there.
    if (start === 'inside') { this.q.enter = 1; this.q.inside = true; }
    this.frame();
  }

  take(frame: SoundFrame, t = this.t): SoundFrame {
    for (let i = 0; i < frame.count; i++) {
      const tr = frame.triggers[i]!;
      this.heard.push({ cue: tr.cue, t, gain: tr.gain, rate: tr.rate, bright: tr.bright, pan: tr.pan, slot: tr.slot, steal: tr.steal });
    }
    return frame;
  }

  /** `n` frames of `dt` ms with the quantities as they stand. Returns the last frame. */
  frame(n = 1, dt = FRAME): SoundFrame {
    let f = this.map.frame;
    for (let i = 0; i < n; i++) {
      this.t += dt;
      this.q.t = this.t;
      f = this.take(this.map.quantities(this.q));
    }
    return f;
  }

  /** Run for `ms`, calling `each` before every frame with the milliseconds since it began. */
  run(ms: number, each: (at: number) => void = () => undefined, dt = FRAME): SoundFrame {
    let f = this.map.frame;
    const start = this.t;
    while (this.t - start < ms - 1e-9) { each(this.t - start + dt); f = this.frame(1, dt); }
    return f;
  }

  /** Turn the globe (his own turn) by `radians` about the vertical. */
  turn(radians: number): void {
    this.angle += radians;
    this.q.qx = 0; this.q.qy = Math.sin(this.angle / 2); this.q.qz = 0; this.q.qw = Math.cos(this.angle / 2);
  }

  /** The ray, on a cell. */
  ray(x: number, y: number, cellLat: number, cellLon: number): void {
    this.q.ray = true; this.q.x = x; this.q.y = y; this.q.cellLat = cellLat; this.q.cellLon = cellLon;
  }

  cues(from = 0): SoundCue[] { return this.heard.filter((h) => h.t >= from).map((h) => h.cue); }
  count(cue: SoundCue): number { return this.heard.filter((h) => h.cue === cue).length; }
  clear(): void { this.heard.length = 0; }
}

/** A sweep of the ray that crosses a new meridian every frame for `ms`. */
function sweep(rig: Rig, ms: number): void {
  let cell = 0;
  rig.run(ms, () => { cell++; rig.ray(-0.8 + (cell % 100) * 0.016, 0, 0, cell * 15); });
}

function heapMoved(frames: number, body: (i: number) => void): number {
  for (let i = 0; i < frames; i++) body(i);
  const moves: number[] = [];
  for (let batch = 0; batch < 7; batch++) {
    const before = getHeapStatistics().used_heap_size;
    for (let i = 0; i < frames; i++) body(i);
    moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
  }
  return moves.sort((a, b) => a - b)[3]!;
}

describe('the language, as numbers', () => {
  it('six pitches, each a pure fifth above the last, and the tick one more', () => {
    expect(SOUND_PITCH).toHaveLength(6);
    for (let i = 1; i < SOUND_PITCH.length; i++) expect(SOUND_PITCH[i]! / SOUND_PITCH[i - 1]!).toBeCloseTo(1.5, 12);
    expect(SOUND_TICK_HZ / SOUND_PITCH[5]!).toBeCloseTo(1.5, 12);
  });

  it('every sound has a recipe one voice can play, and nothing in it is off the lattice', () => {
    for (const cue of SOUND_CUES) {
      const r = SOUND_RECIPES[cue];
      expect(r, cue).toBeDefined();
      expect(r.layers.filter((l) => l.src === 'tone').length, `${cue}: tones`).toBeLessThanOrEqual(2);
      expect(r.layers.filter((l) => l.src === 'noise').length, `${cue}: noise`).toBeLessThanOrEqual(1);
      expect(r.layers.length, cue).toBeGreaterThan(0);
      for (const l of r.layers) {
        const fifths = Math.log(l.hz / SOUND_PITCH[0]!) / Math.log(1.5);
        expect(Math.abs(fifths - Math.round(fifths)), `${cue}: ${l.hz} Hz`).toBeLessThan(1e-9);
        expect(l.attack, `${cue}: attack`).toBeGreaterThan(0);
        expect(l.t60, `${cue}: fall`).toBeGreaterThan(0);
      }
      // Nothing is louder than the tap, and nothing in the family is long.
      expect(r.db, cue).toBeLessThanOrEqual(0);
      expect(recipeMs(r), cue).toBeLessThanOrEqual(700);
    }
    expect(Object.keys(SOUND_RECIPES).sort()).toEqual([...SOUND_CUES].sort());
  });

  it('the lengths the header gives are the recipes', () => {
    const header: Record<SoundCue, number> = {
      'cell': 16, 'settle': 124, 'tap': 192, 'tap-empty': 112, 'refuse': 195, 'grab': 133, 'release': 82, 'dwell': 46, 'ring': 262, 'ring-close': 73,
      'detent': 62, 'limit': 173, 'step': 430, 'glass': 261, 'lift': 200, 'return': 200, 'needs-you': 692, 'thin': 255
    };
    for (const cue of SOUND_CUES) expect(Math.round(recipeMs(SOUND_RECIPES[cue])), cue).toBe(header[cue]);
  });

  it('only the three sounds of the world itself wait for `full`, and only one sound is a message', () => {
    expect(SOUND_CUES.filter((c) => SOUND_RECIPES[c].full)).toEqual(['ring-close', 'lift', 'return']);
    expect(SOUND_CUES.filter((c) => SOUND_RECIPES[c].cls === 'message')).toEqual(['needs-you']);
    // The message outranks everything, and the cell tick nothing.
    for (const c of SOUND_CUES) if (c !== 'needs-you') expect(SOUND_RECIPES[c].priority).toBeLessThan(SOUND_RECIPES['needs-you'].priority);
    for (const c of SOUND_CUES) if (c !== 'cell') expect(SOUND_RECIPES[c].priority).toBeGreaterThan(SOUND_RECIPES['cell'].priority);
  });

  it('every sound is written down: what drives it, and why it exists', () => {
    const named = SOUND_LANGUAGE.map((row) => row.sound);
    for (const cue of SOUND_CUES) expect(named, cue).toContain(cue);
    expect(named).toContain('air');
    expect(named).toContain('tension');
    expect(new Set(named).size).toBe(named.length);
    for (const row of SOUND_LANGUAGE) { expect(row.drives.length).toBeGreaterThan(10); expect(row.why.length).toBeGreaterThan(10); }
  });
});

describe('the limiter: nothing can be loud', () => {
  it('is the identity below the knee', () => {
    for (const x of [0, 1e-6, 0.01, -0.05, 0.1, -WB_SOUND.knee, WB_SOUND.knee]) expect(limit(x)).toBe(x);
  });

  it('never passes the ceiling, whatever it is given', () => {
    for (const x of [0.126, 0.2, 0.25, 0.5, 1, 4, 1e9, Number.POSITIVE_INFINITY]) {
      expect(limit(x)).toBeLessThanOrEqual(WB_SOUND.ceiling);
      expect(limit(-x)).toBeGreaterThanOrEqual(-WB_SOUND.ceiling);
      expect(limit(-x)).toBe(-limit(x));
    }
    expect(limit(Number.NaN)).toBe(0);
    expect(gainToDb(WB_SOUND.ceiling)).toBeCloseTo(-12.04, 2);
    expect(gainToDb(WB_SOUND.knee)).toBeCloseTo(-18.06, 2);
  });

  it('rises all the way, with no step at the knee', () => {
    let last = -1;
    for (let i = 0; i <= 4000; i++) {
      const y = limit(i / 4000);
      expect(y).toBeGreaterThanOrEqual(last);
      if (i > 0) expect(y - last).toBeLessThanOrEqual(1 / 4000 + 1e-12);
      last = y;
    }
  });

  it('the curve a WaveShaper is given is that function, with zero at its middle and the ceiling at its ends', () => {
    const curve = limiterCurve();
    expect(curve.length % 2).toBe(1);
    expect(curve[(curve.length - 1) / 2]).toBe(0);
    let peak = 0;
    for (let i = 0; i < curve.length; i++) {
      peak = Math.max(peak, Math.abs(curve[i]!));
      expect(curve[i]).toBeCloseTo(limit((i / (curve.length - 1)) * 2 - 1), 6);
      expect(curve[i]).toBeCloseTo(-curve[curve.length - 1 - i]!, 6);
    }
    // A WaveShaper clamps its input to the ends of the curve, so this is the most that can ever leave it.
    expect(peak).toBeLessThanOrEqual(WB_SOUND.ceiling);
    expect(peak).toBeGreaterThan(WB_SOUND.ceiling * 0.999);
  });

  it('the loudest sound there is, alone, is all but untouched by it: the limiter is for crowds', () => {
    for (const cue of SOUND_CUES) {
      const r = SOUND_RECIPES[cue];
      // The worst it could be: every layer at its peak at the same instant, a band of noise given a crest of three, through the panner's 3 dB.
      let peak = 0;
      for (const l of r.layers) peak += WB_SOUND.ref * dbToGain(r.db + l.db) * (l.src === 'noise' ? 3 : 1);
      peak *= Math.SQRT1_2;
      expect(gainToDb(limit(peak) / peak), cue).toBeGreaterThan(-1);
    }
    // (Rendered, a tap alone at the loudest setting peaks at -21 dBFS, under the knee: tools/workbench-sound-probe.mjs.)
  });
});

describe('the setting', () => {
  it('is subtle by default, because he asked for subtle', () => {
    expect(DEFAULT_SOUND).toEqual({ mode: 'subtle', level: WB_SOUND.defaultLevel });
    expect(readSoundSettings(undefined)).toEqual(DEFAULT_SOUND);
    expect(readSoundSettings(null)).toEqual(DEFAULT_SOUND);
    expect(readSoundSettings({})).toEqual(DEFAULT_SOUND);
    expect(new WorkbenchSoundMap().settings).toEqual(DEFAULT_SOUND);
  });

  it('reads `hologram.workbench` as it would be in the file, and a status that carries the same two', () => {
    expect(readSoundSettings({ display: 'window', fraction: 2, sound: 'full', soundLevel: 0.5 })).toEqual({ mode: 'full', level: 0.5 });
    expect(readSoundSettings({ sound: 'off' })).toEqual({ mode: 'off', level: WB_SOUND.defaultLevel });
    expect(readSoundSettings({ on: true, display: 2, sound: 'subtle', soundLevel: 1 })).toEqual({ mode: 'subtle', level: 1 });
    expect(readSoundSettings('full')).toEqual({ mode: 'full', level: WB_SOUND.defaultLevel });
    expect(readSoundSettings({ sound: { mode: 'full', level: 0.25 } })).toEqual({ mode: 'full', level: 0.25 });
    expect(readSoundSettings({ mode: 'off', level: 0.3 })).toEqual({ mode: 'off', level: 0.3 });
    expect(readSoundSettings({ sound: false })).toEqual({ mode: 'off', level: WB_SOUND.defaultLevel });
  });

  it('a hand-typed mistake is the default, never a loud one', () => {
    expect(readSoundSettings({ sound: 'LOUD', soundLevel: 11 })).toEqual({ mode: 'subtle', level: 1 });
    expect(readSoundSettings({ sound: 3, soundLevel: 'high' })).toEqual(DEFAULT_SOUND);
    expect(readSoundSettings({ soundLevel: -4 })).toEqual({ mode: 'subtle', level: 0 });
    expect(readSoundSettings({ soundLevel: Number.NaN })).toEqual(DEFAULT_SOUND);
    expect(readSoundSettings(42)).toEqual(DEFAULT_SOUND);
  });

  it('`subtle` is half of `full`, the level scales both, and the ceiling at the default is -20 dBFS', () => {
    const subtle = new Rig({ mode: 'subtle', level: 1 }).frame().master;
    const full = new Rig({ mode: 'full', level: 1 }).frame().master;
    expect(subtle).toBe(0.5);
    expect(full).toBe(1);
    expect(new Rig({ mode: 'full', level: 0.3 }).frame().master).toBeCloseTo(0.3, 12);
    const atDefault = new Rig().frame().master;
    expect(gainToDb(WB_SOUND.ceiling * atDefault)).toBeCloseTo(-20, 0);
  });
});

describe('a fast sweep is a texture, not a machine gun', () => {
  it('a new cell every frame for a second is at most one tick in 60 ms', () => {
    const rig = new Rig();
    sweep(rig, 1000);
    const ticks = rig.heard.filter((h) => h.cue === 'cell');
    // Sixty cells were crossed.
    expect(ticks.length).toBeLessThanOrEqual(Math.ceil(1000 / SOUND_RECIPES['cell'].gapMs) + 1);
    expect(ticks.length).toBeGreaterThanOrEqual(12);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i]!.t - ticks[i - 1]!.t).toBeGreaterThanOrEqual(SOUND_RECIPES['cell'].gapMs);
    expect(rig.map.counts.rate).toBeGreaterThanOrEqual(40);
    // And nothing else came of it: no pin, no tap, no noise.
    expect(new Set(rig.cues())).toEqual(new Set(['cell']));
  });

  it('each tick of a dense sweep is quieter than one alone, so the sweep does not add up', () => {
    const alone = new Rig();
    alone.frame(30);
    alone.ray(0, 0, 0, 15);
    alone.frame();
    const dense = new Rig();
    sweep(dense, 600);
    const one = alone.heard[0]!;
    expect(one.cue).toBe('cell');
    expect(gainToDb(one.gain)).toBeCloseTo(SOUND_RECIPES['cell'].db, 6);
    const later = dense.heard.slice(1);
    expect(later.length).toBeGreaterThan(5);
    for (const tick of later) expect(gainToDb(tick.gain)).toBeLessThanOrEqual(SOUND_RECIPES['cell'].db - 6);
    // Sixteen ticks a second at this level carry less than three of the lone tick would.
    const power = later.reduce((sum, tick) => sum + tick.gain * tick.gain, 0) / 0.6;
    expect(power).toBeLessThan(3 * one.gain * one.gain);
  });

  it('a slow, deliberate crossing is a whole tick each time', () => {
    const rig = new Rig();
    for (let cell = 1; cell <= 4; cell++) { rig.frame(18); rig.ray(cell * 0.1, 0, 0, cell * 15); rig.frame(); }
    expect(rig.count('cell')).toBe(4);
    for (const tick of rig.heard) expect(gainToDb(tick.gain)).toBeCloseTo(SOUND_RECIPES['cell'].db, 6);
  });

  it('a parallel crossed is a fifth above a meridian, and the tick comes from where the ray is', () => {
    const rig = new Rig();
    rig.ray(-1, 0, 0, 0); rig.frame(20);
    rig.ray(-1, 0.01, 0, 15); rig.frame(20);
    rig.ray(1, 0.2, 15, 15); rig.frame(20);
    const [appeared, meridian, parallel] = rig.heard;
    // The ray arriving on the sphere is a cell entered, and is how he hears that he has the ray.
    expect(appeared!.rate).toBe(1);
    expect(meridian!.rate).toBe(1);
    expect(parallel!.rate).toBe(1.5);
    expect(meridian!.pan).toBeCloseTo(-WB_SOUND.pan, 12);
    expect(parallel!.pan).toBeCloseTo(WB_SOUND.pan, 12);
  });
});

describe('it gets out of the way of JARVIS', () => {
  it('while his speech levels are not zero there is no texture, and what the hand did is quieter', () => {
    const rig = new Rig();
    let frames = 0;
    let duck = 1;
    rig.run(800, () => {
      // `speech:levels`, thirty a second.
      if (frames++ % 2 === 0) rig.take(rig.map.voice({ kind: 'levels', t: rig.t, rms: 0.6 }));
    });
    duck = rig.frame().duck;
    expect(duck).toBeCloseTo(WB_SOUND.duckSoft + (WB_SOUND.duckDeep - WB_SOUND.duckSoft) * 0.6, 12);
    // A sweep under his voice: nothing.
    let cell = 0;
    rig.run(500, () => { cell++; rig.ray(cell * 0.01, 0, 0, cell * 15); if (cell % 2 === 0) rig.map.voice({ kind: 'levels', t: rig.t, rms: 0.6 }); });
    expect(rig.count('cell')).toBe(0);
    expect(rig.map.counts.room).toBeGreaterThan(5);
    // The globe turning under his voice: no air.
    rig.map.voice({ kind: 'levels', t: rig.t, rms: 0.6 });
    rig.q.grabbed = true;
    let f = rig.map.frame;
    for (let i = 0; i < 12; i++) { rig.turn(0.05); rig.map.voice({ kind: 'levels', t: rig.t, rms: 0.6 }); f = rig.frame(); }
    expect(f.airGain).toBe(0);
    // A tap under his voice still confirms, and the bus is down by 6 to 12 dB.
    rig.map.voice({ kind: 'levels', t: rig.t, rms: 0.6 });
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin', strength: 1 }));
    expect(rig.count('tap')).toBe(1);
    expect(gainToDb(rig.map.frame.duck)).toBeLessThanOrEqual(-6);
    expect(gainToDb(rig.map.frame.duck)).toBeGreaterThanOrEqual(-12.1);
  });

  it('louder speech ducks deeper, and silence in a line that is still being said ducks too', () => {
    const quiet = new Rig();
    const loud = new Rig();
    quiet.map.voice({ kind: 'levels', t: quiet.t, rms: 0.1 });
    loud.map.voice({ kind: 'levels', t: loud.t, rms: 1 });
    expect(loud.frame().duck).toBeLessThan(quiet.frame().duck);
    expect(loud.map.frame.duck).toBe(WB_SOUND.duckDeep);
    // `speech:state` says a line is being said, and no levels have come: still his turn.
    const said = new Rig();
    said.map.voice({ kind: 'speaking', t: said.t, on: true });
    expect(said.frame(30).duck).toBe(WB_SOUND.duckSoft);
    said.ray(0.1, 0, 0, 15);
    said.frame();
    expect(said.count('cell')).toBe(0);
    expect(said.map.counts.room).toBe(1);
  });

  it('comes back when he stops: after the tail, the duck is 1 and the grid ticks again', () => {
    const rig = new Rig();
    rig.map.voice({ kind: 'levels', t: rig.t, rms: 0.7 });
    expect(rig.frame().duck).toBeLessThan(1);
    // The levels stop. They are stale after 250 ms, and the duck holds 180 ms more.
    const f = rig.run(WB_SOUND.levelsFreshMs + WB_SOUND.speechTailMs - 40);
    expect(f.duck).toBeLessThan(1);
    expect(rig.run(80).duck).toBe(1);
    rig.ray(0, 0, 0, 15);
    rig.frame();
    expect(rig.count('cell')).toBe(1);
  });

  it('a level of zero is not speech', () => {
    const rig = new Rig();
    rig.map.voice({ kind: 'levels', t: rig.t, rms: 0 });
    expect(rig.frame().duck).toBe(1);
    rig.ray(0, 0, 0, 15);
    rig.frame();
    expect(rig.count('cell')).toBe(1);
  });

  it('never plays over the wake acknowledgement: nothing at all for a second and a half after the wake word', () => {
    const rig = new Rig();
    rig.take(rig.map.voice({ kind: 'wake', t: rig.t }));
    expect(rig.map.frame.duck).toBe(0);
    let cell = 0;
    rig.run(WB_SOUND.wakeHoldMs - 40, (at) => {
      cell++;
      rig.ray(cell * 0.01, 0, 0, cell * 15);
      if (Math.abs(at - 500) < FRAME / 2) rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin', strength: 1 }));
      if (Math.abs(at - 700) < FRAME / 2) rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
    });
    expect(rig.heard).toEqual([]);
    expect(rig.map.frame.duck).toBe(0);
    expect(rig.run(100).duck).toBe(1);
  });

  it('is silent while the microphone is open for a sentence, however long that is', () => {
    const rig = new Rig();
    rig.map.voice({ kind: 'listening', t: rig.t, on: true });
    let cell = 0;
    rig.run(4000, (at) => {
      cell++;
      rig.ray(Math.sin(cell), 0, 0, cell * 15);
      rig.turn(0.03);
      if (Math.round(at / FRAME) % 40 === 0) rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin' }));
    });
    expect(rig.heard).toEqual([]);
    expect(rig.map.frame.duck).toBe(0);
    expect(rig.map.frame.airGain).toBe(0);
    rig.map.voice({ kind: 'listening', t: rig.t, on: false });
    expect(rig.frame().duck).toBe(1);
  });
});

describe('nothing is emitted when it is off, hidden or paused', () => {
  /** Everything at once: the way in, a sweep, a turn in the hand, a fist, taps, a refusal, an agent waiting. */
  function busy(rig: Rig, ms = 3000): SoundFrame[] {
    const frames: SoundFrame[] = [];
    let cell = 0;
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.run(ms, (at) => {
      cell++;
      rig.q.enter = Math.min(1, at / 900);
      rig.q.inside = rig.q.enter > 0.6;
      rig.q.hand = true;
      rig.ray(Math.sin(at / 200), 0, 0, cell * 15);
      rig.q.hover = at > 1200 && at < 1800 ? 'pin-a' : null;
      rig.q.grabbed = at > 1000 && at < 1600;
      rig.turn(0.04);
      rig.q.closing = (at % 300) / 300;
      rig.q.dwell = at > 2000 ? Math.min(1, (at - 2000) / 450) : 0;
      rig.q.context = at > 2460;
      rig.q.radius = 1 + Math.min(1.5, at / 1000);
      rig.q.trust = at > 2600 ? 0.4 : 1;
      if (cell % 20 === 0) rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: cell % 40 === 0 ? 'pin' : 'empty', strength: 1 }));
      if (cell % 50 === 0) rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
      frames.push({ ...rig.map.frame });
    });
    return frames;
  }

  function silent(rig: Rig, frames: SoundFrame[]): void {
    expect(rig.heard).toEqual([]);
    for (const f of frames) {
      expect(f.master).toBe(0);
      expect(f.airGain).toBe(0);
      expect(f.tensionGain).toBe(0);
    }
  }

  it('the busy story does make sound when nothing stops it', () => {
    const rig = new Rig({ mode: 'subtle' }, 'outside');
    const frames = busy(rig);
    const cues = new Set(rig.cues());
    for (const cue of ['step', 'glass', 'cell', 'grab', 'release', 'dwell', 'ring', 'detent', 'limit', 'tap', 'tap-empty', 'refuse', 'thin'] as SoundCue[]) expect(cues, cue).toContain(cue);
    expect(frames.some((f) => f.airGain > 0)).toBe(true);
    expect(frames.some((f) => f.tensionGain > 0)).toBe(true);
    // (Each copy is taken before its frame runs: the first is the Workbench at rest outside.)
    expect(frames[0]!.master).toBe(0);
    expect(frames.slice(1).every((f) => f.master === 0.5 * WB_SOUND.defaultLevel)).toBe(true);
  });

  it('off: nothing', () => {
    const rig = new Rig({ mode: 'off' }, 'outside');
    silent(rig, busy(rig));
    expect(rig.map.counts.played).toBe(0);
  });

  it('hidden: nothing', () => {
    const rig = new Rig({ mode: 'full' }, 'outside');
    rig.take(rig.map.setHidden(true));
    silent(rig, busy(rig));
  });

  it('paused: nothing', () => {
    const rig = new Rig({ mode: 'full' }, 'outside');
    rig.q.paused = true;
    silent(rig, busy(rig));
  });

  it('outside the globe: nothing, whatever is asked', () => {
    const rig = new Rig({ mode: 'full' }, 'outside');
    let cell = 0;
    rig.run(1500, () => {
      cell++;
      rig.ray(Math.sin(cell), 0, 0, cell * 15);
      rig.turn(0.05);
      rig.q.radius = 1 + cell / 200;
      if (cell % 10 === 0) { rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin' })); rig.take(rig.map.event({ kind: 'refuse', t: rig.t })); rig.take(rig.map.event({ kind: 'lift', t: rig.t })); }
    });
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'a', on: true }));
    rig.frame(120);
    expect(rig.heard).toEqual([]);
    expect(rig.map.frame.master).toBe(0);
  });

  it('switched off, hidden or paused part way: silent from that frame, and nothing is owed for what was missed', () => {
    for (const stop of ['off', 'hidden', 'paused'] as const) {
      const rig = new Rig();
      sweep(rig, 300);
      expect(rig.count('cell')).toBeGreaterThan(2);
      rig.clear();
      if (stop === 'off') rig.take(rig.map.setMode('off'));
      else if (stop === 'hidden') rig.take(rig.map.setHidden(true));
      else rig.q.paused = true;
      expect(rig.frame().master, stop).toBe(0);
      sweep(rig, 500);
      rig.q.hover = 'pin';
      rig.frame(30);
      expect(rig.heard, stop).toEqual([]);
      // Back on: the pin the ray has been resting on all along does not announce itself now.
      if (stop === 'off') rig.take(rig.map.setMode('subtle'));
      else if (stop === 'hidden') rig.take(rig.map.setHidden(false));
      else rig.q.paused = false;
      const f = rig.frame(30);
      expect(f.master, stop).toBeGreaterThan(0);
      expect(rig.heard, stop).toEqual([]);
    }
  });

  it('at rest inside the globe there is nothing: no bed, no room tone', () => {
    const rig = new Rig();
    rig.ray(0.1, 0.1, 15, 30);
    rig.q.hand = true;
    rig.frame();
    rig.clear();
    const f = rig.frame(600);
    expect(rig.heard).toEqual([]);
    expect(f.airGain).toBe(0);
    expect(f.tensionGain).toBe(0);
    expect(f.thinHz).toBe(WB_SOUND.thinLoHz);
  });
});

describe('no sound for what did not happen', () => {
  it('a press that never moved the globe is not a grab, and its release is not a release', () => {
    const rig = new Rig();
    rig.q.grabbed = true;
    rig.frame(20);
    rig.q.grabbed = false;
    rig.frame(20);
    expect(rig.heard).toEqual([]);
  });

  it('the grab sounds when the globe has moved half a degree in the hand, and then the release does', () => {
    const rig = new Rig();
    rig.q.grabbed = true;
    rig.frame(5);
    expect(rig.heard).toEqual([]);
    rig.turn(0.004); rig.frame();
    expect(rig.count('grab')).toBe(0);
    rig.turn(0.006); rig.frame();
    expect(rig.cues()).toEqual(['grab']);
    for (let i = 0; i < 10; i++) { rig.turn(0.01); rig.frame(); }
    expect(rig.count('grab')).toBe(1);
    rig.q.grabbed = false;
    rig.frame();
    expect(rig.cues()).toEqual(['grab', 'release']);
  });

  it('a ray that crosses a pin without stopping has not settled on it', () => {
    const rig = new Rig();
    rig.ray(0, 0, 0, 0);
    rig.frame(20);
    rig.clear();
    rig.q.x = 0.01; rig.q.hover = 'pin-a'; rig.frame(4);
    rig.q.x = 0.02; rig.q.hover = null; rig.frame(4);
    rig.q.x = 0.03; rig.q.hover = 'pin-b'; rig.frame(3);
    rig.q.x = 0.04; rig.q.hover = null; rig.frame(30);
    expect(rig.heard).toEqual([]);
  });

  it('a ray that stays on a pin for 90 ms settles, once', () => {
    const rig = new Rig();
    rig.ray(0, 0, 0, 0);
    rig.frame(20);
    rig.clear();
    rig.q.x = 0.3; rig.q.hover = 'pin-a';
    rig.frame(5);
    expect(rig.heard).toEqual([]);
    rig.frame(2);
    expect(rig.cues()).toEqual(['settle']);
    expect(rig.heard[0]!.pan).toBeCloseTo(0.3 * WB_SOUND.pan, 12);
    rig.frame(200);
    expect(rig.count('settle')).toBe(1);
  });

  it('cells and pins that pass under a still ray because the WORLD turned are not his, and are silent', () => {
    const rig = new Rig();
    rig.ray(0, 0, 0, 0);
    rig.frame(20);
    rig.clear();
    // JARVIS turns the globe to a focus: the cell under the ray changes; the ray and his own turn do not.
    for (let cell = 1; cell <= 6; cell++) { rig.q.cellLon = cell * 15; rig.frame(8); }
    rig.q.hover = 'pin-focus';
    rig.frame(60);
    expect(rig.heard).toEqual([]);
    // He moves the ray: now it is his.
    rig.q.x = 0.05; rig.q.cellLon = 105;
    rig.frame();
    expect(rig.cues()).toEqual(['cell']);
  });

  it('a tap said to have landed while he is outside is not played', () => {
    const rig = new Rig({}, 'outside');
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin', strength: 1 }));
    rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
    expect(rig.heard).toEqual([]);
    expect(rig.map.counts.muted).toBe(2);
  });

  it('the fist let go before the dwell is over opens no ring, and a second fist counts again from one', () => {
    const rig = new Rig();
    rig.q.hand = true;
    rig.run(450 * 0.6, (at) => { rig.q.dwell = at / 450; });
    expect(rig.cues()).toEqual(['dwell', 'dwell']);
    rig.run(200, (at) => { rig.q.dwell = Math.max(0, 0.6 - at / 100); });
    rig.frame(30);
    expect(rig.cues()).toEqual(['dwell', 'dwell']);
    rig.run(450 * 0.3, (at) => { rig.q.dwell = at / 450; });
    expect(rig.cues()).toEqual(['dwell', 'dwell', 'dwell']);
    expect(rig.count('ring')).toBe(0);
  });

  it('a ring that is already open does not open again, and its closing is silent in `subtle`', () => {
    const rig = new Rig();
    rig.q.context = true;
    rig.frame(30);
    expect(rig.cues()).toEqual(['ring']);
    rig.frame(60);
    rig.q.context = false;
    rig.frame(30);
    expect(rig.cues()).toEqual(['ring']);
    const full = new Rig({ mode: 'full' });
    full.q.context = true; full.frame(30);
    full.q.context = false; full.frame(30);
    expect(full.cues()).toEqual(['ring', 'ring-close']);
  });

  it('an agent that stopped waiting before the sign could be played gets no sign', () => {
    const rig = new Rig();
    rig.frame(60);
    rig.map.voice({ kind: 'speaking', t: rig.t, on: true });
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.frame(60);
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: false }));
    rig.map.voice({ kind: 'speaking', t: rig.t, on: false });
    rig.frame(240);
    expect(rig.heard).toEqual([]);
  });

  it('a sphere pushed against its limit says so once, and the radius it had at the start says nothing', () => {
    const rig = new Rig();
    rig.frame(30);
    expect(rig.heard).toEqual([]);
    rig.run(600, (at) => { rig.q.radius = Math.min(WB_CAMERA.radiusMax, 2.2 + at / 600); });
    expect(rig.count('limit')).toBe(1);
    rig.frame(120);
    expect(rig.count('limit')).toBe(1);
    // A sphere that begins at its limit has not arrived at it.
    const fresh = new WorkbenchSoundMap();
    const q = createSoundQuantities();
    Object.assign(q, { enter: 1, inside: true, radius: WB_CAMERA.radiusMax, t: 16 });
    fresh.quantities(q);
    q.t = 32;
    expect(fresh.quantities(q).count).toBe(0);
  });

  it('files lifting and returning are silent in `subtle`, heard in `full`, and never both in one breath', () => {
    const subtle = new Rig();
    subtle.take(subtle.map.event({ kind: 'lift', t: subtle.t }));
    subtle.frame(120);
    subtle.take(subtle.map.event({ kind: 'return', t: subtle.t }));
    expect(subtle.heard).toEqual([]);
    const full = new Rig({ mode: 'full' });
    full.take(full.map.event({ kind: 'lift', t: full.t, x: 1 }));
    full.frame(6);
    full.take(full.map.event({ kind: 'return', t: full.t }));
    full.take(full.map.event({ kind: 'lift', t: full.t }));
    expect(full.cues()).toEqual(['lift']);
    expect(full.heard[0]!.pan).toBeCloseTo(WB_SOUND.pan, 12);
    full.run(WB_SOUND.liftGapMs);
    full.take(full.map.event({ kind: 'return', t: full.t }));
    expect(full.cues()).toEqual(['lift', 'return']);
  });
});

describe('the cap: never more voices than there are', () => {
  /** How many voices are still sounding at `t`, by the lengths of what was started. */
  function soundingAt(heard: Heard[], t: number): number {
    const bySlot = new Map<number, Heard>();
    for (const h of heard) if (h.t <= t) bySlot.set(h.slot, h);
    let n = 0;
    for (const h of bySlot.values()) if (h.t + recipeMs(SOUND_RECIPES[h.cue]) > t) n++;
    return n;
  }

  /** Six long sounds of the heaviest weight a hand has, all still falling at the end: two taps of each kind, a refusal and the ring. */
  function six(rig: Rig): void {
    rig.frame(10);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin' }));
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'empty' }));
    rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
    rig.q.context = true;
    rig.frame(4);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin' }));
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'empty' }));
  }

  it('six, whatever is asked: a seventh of equal weight is dropped, and counted', () => {
    const rig = new Rig();
    six(rig);
    expect(rig.cues()).toEqual(['tap', 'tap-empty', 'refuse', 'ring', 'tap', 'tap-empty']);
    expect(new Set(rig.heard.map((h) => h.slot)).size).toBe(WB_SOUND.polyphony);
    expect(rig.heard.every((h) => !h.steal)).toBe(true);
    expect(soundingAt(rig.heard, rig.t)).toBe(WB_SOUND.polyphony);
    expect(rig.map.counts.cap).toBe(0);
    // The eye passes through the surface: a sound of the same weight as all six. There is no voice for it.
    rig.q.inside = false;
    rig.frame();
    expect(rig.count('glass')).toBe(0);
    expect(rig.map.counts.cap).toBe(1);
    for (let t = 0; t < rig.t + 400; t += 5) expect(soundingAt(rig.heard, t)).toBeLessThanOrEqual(WB_SOUND.polyphony);
  });

  it('the cap holds through three seconds of everything at once', () => {
    const rig = new Rig({ mode: 'full' });
    let n = 0;
    rig.run(3000, (at) => {
      n++;
      rig.ray(Math.sin(n), 0, (n % 3) * 15, n * 15);
      rig.q.grabbed = n % 14 < 7;
      rig.turn(0.05);
      rig.q.context = n % 22 < 11;
      rig.q.radius = 1.4 + Math.sin(at / 90);
      rig.q.hand = true;
      rig.q.dwell = (n % 30) / 30;
      rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: n % 2 ? 'pin' : 'empty', strength: 1 }));
      rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
      rig.take(rig.map.event({ kind: 'lift', t: rig.t }));
    });
    expect(rig.heard.length).toBeGreaterThan(60);
    for (let t = 0; t < rig.t + 700; t += 4) expect(soundingAt(rig.heard, t)).toBeLessThanOrEqual(WB_SOUND.polyphony);
    for (const h of rig.heard) expect(h.slot).toBeLessThan(WB_SOUND.polyphony);
    expect(rig.map.counts.cap).toBeGreaterThan(0);
  });

  it('when every voice is sounding, the least important gives way to a more important sound, and never the other way', () => {
    const rig = new Rig();
    // (Long enough inside that a message would not be held back for the camera's sake.)
    rig.frame(60);
    // Six voices of mixed weight: tap and tap-empty and refuse (3), a grab (2), the ring (3), a detent (1).
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin' }));
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'empty' }));
    rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
    rig.q.grabbed = true; rig.turn(0.02); rig.frame();
    rig.q.context = true; rig.frame();
    rig.q.radius = 1.2; rig.frame();
    expect(rig.cues()).toEqual(['tap', 'tap-empty', 'refuse', 'grab', 'ring', 'detent']);
    expect(new Set(rig.heard.map((h) => h.slot)).size).toBe(WB_SOUND.polyphony);
    // A cell tick (the lightest sound there is) finds no voice, and takes none.
    rig.ray(0.1, 0, 0, 15);
    rig.frame();
    expect(rig.count('cell')).toBe(0);
    expect(rig.map.counts.cap).toBe(1);
    // "Needs you" (the heaviest) takes the detent's voice: the lightest of the six.
    const detent = rig.heard.find((h) => h.cue === 'detent')!;
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    const sign = rig.heard.find((h) => h.cue === 'needs-you');
    expect(sign).toBeDefined();
    expect(sign!.steal).toBe(true);
    expect(sign!.slot).toBe(detent.slot);
    // And nothing can take a voice from it.
    rig.q.inside = false;
    rig.frame();
    const glass = rig.heard.find((h) => h.cue === 'glass');
    if (glass) expect(glass.slot).not.toBe(sign!.slot);
  });

  it('a new voice is quieter the more are already sounding', () => {
    const rig = new Rig();
    rig.frame(10);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin', strength: 1 }));
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'empty', strength: 1 }));
    rig.take(rig.map.event({ kind: 'refuse', t: rig.t }));
    const [first, second, third] = rig.heard;
    expect(first!.gain).toBeCloseTo(1, 12);
    expect(second!.gain).toBeCloseTo(dbToGain(SOUND_RECIPES['tap-empty'].db) / Math.sqrt(1 + WB_SOUND.density), 12);
    expect(third!.gain).toBeCloseTo(dbToGain(SOUND_RECIPES['refuse'].db) / Math.sqrt(1 + 2 * WB_SOUND.density), 12);
  });
});

describe('the same inputs give the same voices', () => {
  /** A whole visit, as quantities: in, a sweep, a pin, a tap, a turn thrown and running down, a fist, the ring, larger, out. */
  function visit(rig: Rig, dt: number): void {
    let spin = 0;
    let lon = 0;
    rig.run(9000, (at) => {
      const q = rig.q;
      q.enter = at < 1500 ? 1 - (1 + 7.4 * (at / 1000)) * Math.exp(-7.4 * (at / 1000)) : at > 7600 ? (1 + 7.4 * ((at - 7600) / 1000)) * Math.exp(-7.4 * ((at - 7600) / 1000)) : 1;
      if (q.enter < 5e-4) q.enter = 0;
      if (q.enter > 1 - 5e-4) q.enter = 1;
      q.inside = q.enter > 0.7;
      if (at > 1600 && at < 2500) { const x = -0.8 + (at - 1600) / 500; rig.ray(x, 0, 0, Math.floor(Math.min(x, 0.8) * 6) * 15); }
      q.hover = at > 2400 && at < 3000 ? 'pin-a' : null;
      q.hand = at > 1600;
      q.closing = at > 2700 && at < 2850 ? (at - 2700) / 150 : 0;
      q.grabbed = at > 3200 && at < 3900;
      if (q.grabbed) spin = 2.5;
      else spin *= Math.exp(-dt / 450);
      if (spin < 0.01) spin = 0;
      rig.turn((spin * dt) / 1000);
      lon += (spin * dt) / 1000;
      if (at > 3200) q.cellLon = Math.floor((lon * 180) / Math.PI / 15) * 15;
      q.dwell = at > 5600 && at < 6200 ? Math.min(1, (at - 5600) / 450) : 0;
      q.context = at > 6060 && at < 6800;
      q.radius = at > 6900 ? Math.min(2.5, 1 + (at - 6900) / 400) : 1;
    }, dt);
  }

  it('twice the same story is twice the same sound, to the last bit', () => {
    const a = new Rig({}, 'outside');
    const b = new Rig({}, 'outside');
    visit(a, FRAME);
    visit(b, FRAME);
    expect(a.heard.length).toBeGreaterThan(25);
    expect(b.heard).toEqual(a.heard);
    expect(b.map.counts).toEqual(a.map.counts);
    expect(b.map.frame).toEqual(a.map.frame);
  });

  it('what is decided by a quantity crossing a line is the same at 30, 60 and 144 frames a second', () => {
    const story = (hz: number): string => {
      const rig = new Rig({}, 'outside');
      visit(rig, 1000 / hz);
      // The sounds whose count does not depend on how finely time was cut: everything but the grid's ticks.
      return rig.heard.filter((h) => h.cue !== 'cell').map((h) => `${h.cue}x${h.rate}`).join(' ');
    };
    const at60 = story(60);
    expect(at60).toContain('stepx1 stepx1.5 stepx2.25 glassx1 stepx3.375');
    expect(story(30)).toBe(at60);
    expect(story(144)).toBe(at60);
  });

  it('a clock that goes back is a new beginning: nothing sounds, and nothing is held up by a time that has not come', () => {
    const rig = new Rig();
    sweep(rig, 400);
    const before = rig.heard.length;
    rig.t = 100;
    rig.q.cellLon += 15;
    expect(rig.frame().count).toBe(0);
    expect(rig.heard.length).toBe(before);
    rig.q.cellLon += 15; rig.q.x += 0.01;
    rig.frame();
    expect(rig.heard.length).toBe(before + 1);
  });
});

describe('the way in is a stair, and it is the camera that climbs it', () => {
  const spring = (ms: number): number => {
    const x = 1 - (1 + 7.38 * (ms / 1000)) * Math.exp(-7.38 * (ms / 1000));
    return x > 1 - 5e-4 ? 1 : x;
  };

  it('four fifths up going in, the glass as the eye passes through, and the same four down coming out', () => {
    const rig = new Rig({}, 'outside');
    rig.frame(10);
    rig.run(1400, (at) => { rig.q.enter = spring(at); rig.q.inside = rig.q.enter > 0.62; });
    expect(rig.heard.map((h) => `${h.cue}:${h.rate}`)).toEqual(['step:1', 'step:1.5', 'step:2.25', 'glass:1', 'step:3.375']);
    // At the camera's pace: the last note is most of a second after the first.
    expect(rig.heard[4]!.t - rig.heard[0]!.t).toBeGreaterThan(120);
    rig.clear();
    rig.run(1600, (at) => { rig.q.enter = 1 - spring(at); if (rig.q.enter < 5e-4) rig.q.enter = 0; rig.q.inside = rig.q.enter > 0.62; });
    expect(rig.heard.map((h) => `${h.cue}:${h.rate}`)).toEqual(['step:3.375', 'glass:1', 'step:2.25', 'step:1.5', 'step:1']);
    // Out and at rest: the master is closed once the last note has fallen.
    expect(rig.frame(60).master).toBe(0);
  });

  it('turned round mid-flight, the notes come back down the stairs they went up', () => {
    const rig = new Rig({}, 'outside');
    rig.frame(10);
    rig.run(600, (at) => { rig.q.enter = Math.min(0.5, at / 800); });
    expect(rig.heard.map((h) => h.rate)).toEqual([1, 1.5]);
    rig.run(800, (at) => { rig.q.enter = Math.max(0, 0.5 - at / 800); });
    expect(rig.heard.map((h) => h.rate)).toEqual([1, 1.5, 1.5, 1]);
    expect(rig.count('glass')).toBe(0);
  });

  it('a cut (reduced motion) has no stair: the glass alone', () => {
    const rig = new Rig({}, 'outside');
    rig.frame(10);
    rig.q.enter = 1; rig.q.inside = true;
    rig.frame(30);
    expect(rig.cues()).toEqual(['glass']);
    rig.q.enter = 0; rig.q.inside = false;
    const f = rig.frame();
    expect(rig.cues()).toEqual(['glass', 'glass']);
    // The camera is out and at rest in the same frame; what was struck as it landed is let fall.
    expect(f.master).toBeGreaterThan(0);
    expect(rig.frame(30).master).toBe(0);
  });
});

describe('the drag and the inertia are one sound: the measured angular speed', () => {
  it('still, the air is exactly nothing; turning, it is louder and brighter the faster the globe goes', () => {
    const at = (radPerS: number): SoundFrame => {
      const rig = new Rig();
      rig.q.grabbed = true;
      let f = rig.map.frame;
      for (let i = 0; i < 90; i++) { rig.turn((radPerS * FRAME) / 1000); f = rig.frame(); }
      return { ...f };
    };
    const still = at(0), slow = at(0.5), fast = at(3), cap = at(8);
    expect(still.airGain).toBe(0);
    expect(slow.airGain).toBeGreaterThan(0);
    expect(fast.airGain).toBeGreaterThan(slow.airGain * 2);
    expect(cap.airGain).toBeGreaterThan(fast.airGain);
    expect(gainToDb(cap.airGain)).toBeCloseTo(WB_SOUND.airDb, 1);
    expect(slow.airHz).toBeGreaterThanOrEqual(WB_SOUND.airLoHz);
    expect(fast.airHz).toBeGreaterThan(slow.airHz * 1.5);
    expect(cap.airHz).toBeCloseTo(WB_SOUND.airHiHz, 0);
  });

  it('thrown, it runs down as the globe does, to exactly nothing, and the cells tick further and further apart', () => {
    const rig = new Rig();
    rig.ray(0, 0, 0, 0);
    rig.q.grabbed = true;
    let spin = 4;
    let lon = 0;
    const step = (): SoundFrame => {
      rig.turn((spin * FRAME) / 1000);
      lon += (spin * FRAME * 180) / Math.PI / 1000;
      rig.q.cellLon = Math.floor(lon / 15) * 15;
      return rig.frame();
    };
    for (let i = 0; i < 30; i++) step();
    rig.q.grabbed = false;
    const levels: number[] = [];
    for (let i = 0; i < 300; i++) {
      // The simulation's own decay: a 450 ms time constant, stopped below 0.01 rad/s.
      spin *= Math.exp(-FRAME / 450);
      if (spin < 0.01) spin = 0;
      levels.push(step().airGain);
    }
    expect(levels[0]!).toBeGreaterThan(0);
    for (let i = 6; i < levels.length; i++) expect(levels[i]!).toBeLessThanOrEqual(levels[i - 1]!);
    expect(levels[levels.length - 1]).toBe(0);
    // It is over when the globe is: within a few frames of the spin reaching the air's floor.
    const silentFrom = levels.findIndex((v) => v === 0);
    expect(silentFrom * FRAME).toBeGreaterThan(450 * Math.log(4 / WB_SOUND.airFloor) - 100);
    expect(silentFrom * FRAME).toBeLessThan(450 * Math.log(4 / WB_SOUND.airFloor) + 250);
    const ticks = rig.heard.filter((h) => h.cue === 'cell' && h.t > 30 * FRAME).map((h) => h.t);
    expect(ticks.length).toBeGreaterThan(3);
    const gaps = ticks.slice(1).map((t, i) => t - ticks[i]!);
    expect(gaps[gaps.length - 1]!).toBeGreaterThan(gaps[0]! * 1.5);
    expect(rig.cues()).toContain('release');
  });

  it('JARVIS turning the globe is not in it: only the arcball is measured', () => {
    // The quantities carry HIS turn alone, so a world that turns under a still arcball is silent by construction.
    const rig = new Rig();
    const f = rig.frame(120);
    expect(f.airGain).toBe(0);
  });

  it('on the way out the arcball easing home is not a drag', () => {
    const rig = new Rig();
    rig.q.grabbed = true;
    for (let i = 0; i < 30; i++) { rig.turn(0.03); rig.frame(); }
    expect(rig.map.frame.airGain).toBeGreaterThan(0);
    rig.q.grabbed = false;
    let f = rig.map.frame;
    rig.run(300, (at) => { rig.q.enter = 1 - at / 2000; rig.turn(-0.02); });
    f = rig.frame();
    expect(f.airGain).toBe(0);
  });
});

describe('the fist: a count of three, then the ring', () => {
  it('ticks as the dwell passes a quarter, a half and three quarters, each a little louder; the ring is what follows', () => {
    const rig = new Rig();
    rig.q.hand = true;
    rig.q.pose = 'fist';
    rig.run(520, (at) => { rig.q.dwell = Math.min(1, at / 450); rig.q.context = at >= 450; });
    expect(rig.cues()).toEqual(['dwell', 'dwell', 'dwell', 'ring']);
    const [a, b, c] = rig.heard;
    expect(gainToDb(b!.gain) - gainToDb(a!.gain)).toBeCloseTo(WB_SOUND.dwellStepDb, 6);
    expect(gainToDb(c!.gain) - gainToDb(b!.gain)).toBeGreaterThan(0);
    // Evenly spaced, because the dwell is: a rhythm he can learn and stop.
    expect(b!.t - a!.t).toBeCloseTo(c!.t - b!.t, -1.5);
    expect(rig.map.frame.tensionGain).toBe(0);
  });

  it('the ring opened with the mouse or a key has no count before it', () => {
    const rig = new Rig();
    rig.q.context = true;
    rig.frame(10);
    expect(rig.cues()).toEqual(['ring']);
  });
});

describe('the fingers closing: a tension that only confirms', () => {
  it('rises as they close, beats faster the nearer they are, and is gone the moment they stop', () => {
    const rig = new Rig();
    rig.q.hand = true;
    rig.q.pose = 'open';
    rig.frame(10);
    const seen: { gain: number; beat: number }[] = [];
    rig.run(150, (at) => { rig.q.closing = at / 150; seen.push({ gain: rig.map.frame.tensionGain, beat: rig.map.frame.tensionBeatHz }); });
    const peak = Math.max(...seen.map((s) => s.gain), rig.map.frame.tensionGain);
    expect(peak).toBeGreaterThan(0);
    expect(gainToDb(peak)).toBeLessThanOrEqual(WB_SOUND.tensionDb);
    expect(rig.map.frame.tensionBeatHz).toBeCloseTo(WB_SOUND.beatHiHz, 6);
    expect(seen[seen.length - 1]!.beat).toBeGreaterThan(seen[1]!.beat);
    // Contact: the fingers are on the thumb and still. Within 200 ms it is silence.
    const f = rig.run(200);
    expect(f.tensionGain).toBe(0);
    expect(rig.heard).toEqual([]);
  });

  it('a hand held half closed and still makes no sound', () => {
    const rig = new Rig();
    rig.q.hand = true;
    rig.q.pose = 'relaxed';
    rig.q.closing = 0.6;
    expect(rig.frame(120).tensionGain).toBe(0);
  });

  it('is not for a fist, for two fingers pointing, for a held globe, or for the mouse', () => {
    for (const set of [{ pose: 'fist' }, { pose: 'point2' }, { grabbed: true }, { hand: false }] as Partial<SoundQuantities>[]) {
      const rig = new Rig();
      Object.assign(rig.q, { hand: true, pose: 'open' }, set);
      rig.frame(10);
      let most = 0;
      rig.run(150, (at) => { rig.q.closing = at / 150; most = Math.max(most, rig.map.frame.tensionGain); });
      expect(Math.max(most, rig.map.frame.tensionGain), JSON.stringify(set)).toBe(0);
    }
  });
});

describe('the size of the sphere is a ratchet', () => {
  it('one press of + is one detent; larger is lower, smaller is higher', () => {
    const rig = new Rig();
    rig.frame(10);
    const press = (factor: number): void => { const to = rig.q.radius * factor; rig.run(300, (at) => { rig.q.radius = rig.q.radius + (to - rig.q.radius) * Math.min(1, at / 260); }); rig.q.radius = to; rig.frame(); };
    press(1.15);
    expect(rig.cues()).toEqual(['detent']);
    press(1.15); press(1.15); press(1.15);
    expect(rig.cues()).toEqual(['detent', 'detent', 'detent', 'detent']);
    const up = rig.heard.map((h) => h.rate);
    for (let i = 1; i < up.length; i++) expect(up[i]!).toBeLessThanOrEqual(up[i - 1]!);
    expect(up[up.length - 1]!).toBeLessThan(up[0]!);
    rig.clear();
    press(1 / 1.15); press(1 / 1.15);
    const down = rig.heard.map((h) => h.rate);
    expect(down).toHaveLength(2);
    expect(down[1]!).toBeGreaterThanOrEqual(down[0]!);
  });

  it('the pitch is the radius: the tightest sphere is P6, the hall is P1', () => {
    expect(radiusPitch(WB_CAMERA.radiusMin)).toBe(5);
    expect(radiusPitch(WB_CAMERA.radiusMax)).toBe(0);
    expect(radiusPitch(0.01)).toBe(5);
    expect(radiusPitch(99)).toBe(0);
    let last = 6;
    for (let r = WB_CAMERA.radiusMin; r <= WB_CAMERA.radiusMax; r += 0.01) { expect(radiusPitch(r)).toBeLessThanOrEqual(last); last = radiusPitch(r); }
  });

  it('a radius trembling at a step does not chatter', () => {
    const rig = new Rig();
    rig.frame(10);
    const edge = Math.pow(1.15, 0.5);
    rig.run(1000, (at) => { rig.q.radius = edge * (1 + 0.004 * Math.sin(at / 7)); });
    expect(rig.count('detent')).toBeLessThanOrEqual(1);
  });

  it('from one limit to the other is a handful of detents and one stop at each end', () => {
    const rig = new Rig();
    rig.frame(10);
    rig.run(1500, (at) => { rig.q.radius = Math.min(WB_CAMERA.radiusMax, 1 * Math.exp(at / 1000)); });
    expect(rig.count('detent')).toBe(6);
    expect(rig.count('limit')).toBe(1);
    rig.clear();
    rig.run(2500, (at) => { rig.q.radius = Math.max(WB_CAMERA.radiusMin, WB_CAMERA.radiusMax * Math.exp(-at / 1000)); });
    expect(rig.count('detent')).toBe(8);
    expect(rig.count('limit')).toBe(1);
  });
});

describe('"something needs you": the one sound he did not cause', () => {
  it('one sign for one wait, and never again for the same wait', () => {
    const rig = new Rig();
    rig.frame(60);
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    expect(rig.cues()).toEqual(['needs-you']);
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.frame(600);
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.frame(600);
    expect(rig.cues()).toEqual(['needs-you']);
  });

  it('waits for JARVIS to finish, and a moment more', () => {
    const rig = new Rig();
    rig.frame(60);
    rig.map.voice({ kind: 'speaking', t: rig.t, on: true });
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.frame(120);
    expect(rig.heard).toEqual([]);
    const ended = rig.t;
    rig.take(rig.map.voice({ kind: 'speaking', t: rig.t, on: false }));
    rig.frame(120);
    expect(rig.cues()).toEqual(['needs-you']);
    expect(rig.heard[0]!.t - ended).toBeGreaterThanOrEqual(WB_SOUND.speechTailMs + WB_SOUND.messageGraceMs - FRAME);
    expect(rig.heard[0]!.t - ended).toBeLessThan(WB_SOUND.speechTailMs + WB_SOUND.messageGraceMs + 3 * FRAME);
  });

  it('waits while he is listened to, and through the wake', () => {
    const rig = new Rig();
    rig.frame(60);
    rig.map.voice({ kind: 'wake', t: rig.t });
    rig.map.voice({ kind: 'listening', t: rig.t, on: true });
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.frame(300);
    expect(rig.heard).toEqual([]);
    rig.map.voice({ kind: 'listening', t: rig.t, on: false });
    rig.frame(60);
    expect(rig.cues()).toEqual(['needs-you']);
  });

  it('several agents at once are one sign; one more, later, is one more, no sooner than two seconds on', () => {
    const rig = new Rig();
    rig.frame(60);
    for (const id of ['a', 'b', 'c']) rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id, on: true }));
    rig.frame(30);
    expect(rig.cues()).toEqual(['needs-you']);
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'd', on: true }));
    rig.frame(30);
    expect(rig.count('needs-you')).toBe(1);
    rig.frame(120);
    expect(rig.count('needs-you')).toBe(2);
    expect(rig.heard[1]!.t - rig.heard[0]!.t).toBeGreaterThanOrEqual(SOUND_RECIPES['needs-you'].gapMs);
  });

  it('an agent that began waiting while he was outside is announced when he has arrived inside, if it still waits', () => {
    const rig = new Rig({}, 'outside');
    rig.frame(10);
    rig.take(rig.map.event({ kind: 'waiting', t: rig.t, id: 'agent-1', on: true }));
    rig.frame(120);
    expect(rig.heard).toEqual([]);
    rig.q.enter = 1; rig.q.inside = true;
    rig.frame(20);
    expect(rig.cues()).toEqual(['glass']);
    rig.frame(40);
    expect(rig.cues()).toEqual(['glass', 'needs-you']);
    expect(rig.heard[1]!.t - rig.heard[0]!.t).toBeGreaterThanOrEqual(WB_SOUND.messageSettleMs);
  });

  it('is two pitches, rising, and nothing else in the family is', () => {
    const tones = (cue: SoundCue): number[] => SOUND_RECIPES[cue].layers.filter((l) => l.src === 'tone').map((l) => l.hz);
    const melody = SOUND_CUES.filter((cue) => {
      const layers = SOUND_RECIPES[cue].layers.filter((l) => l.src === 'tone');
      return layers.length === 2 && layers[1]!.at > layers[0]!.at && layers[1]!.hz !== layers[0]!.hz;
    });
    expect(melody).toEqual(['needs-you']);
    expect(tones('needs-you')[1]! / tones('needs-you')[0]!).toBeCloseTo(1.5, 12);
    // "No" is the same pitch twice.
    expect(tones('refuse')[0]).toBe(tones('refuse')[1]);
    // What the world does has no tick in it; what his hand does, does.
    for (const cue of ['needs-you', 'refuse', 'step', 'lift', 'return'] as SoundCue[]) expect(SOUND_RECIPES[cue].layers.some((l) => l.src === 'noise'), cue).toBe(false);
    for (const cue of ['cell', 'settle', 'tap', 'tap-empty', 'grab', 'release', 'dwell', 'ring', 'detent'] as SoundCue[]) expect(SOUND_RECIPES[cue].layers.some((l) => l.src === 'noise'), cue).toBe(true);
  });
});

describe('tracking becoming unsure is a thinning', () => {
  it('everything loses its body as the confidence falls, and it is said once', () => {
    const rig = new Rig();
    rig.q.hand = true;
    rig.frame(10);
    expect(rig.map.frame.thinHz).toBe(WB_SOUND.thinLoHz);
    rig.q.trust = 0.7;
    const a = rig.frame(4).thinHz;
    expect(rig.heard).toEqual([]);
    rig.frame(8);
    expect(rig.cues()).toEqual(['thin']);
    rig.q.trust = 0.4;
    const b = rig.frame().thinHz;
    expect(a).toBeGreaterThan(WB_SOUND.thinLoHz);
    expect(b).toBeGreaterThan(a);
    expect(b).toBeCloseTo(WB_SOUND.thinHiHz, 6);
    rig.frame(600);
    expect(rig.count('thin')).toBe(1);
    // Sure again: the body is back, and that is not announced.
    rig.q.trust = 1;
    expect(rig.frame().thinHz).toBe(WB_SOUND.thinLoHz);
    expect(rig.count('thin')).toBe(1);
  });

  it('a flicker of doubt is not said, and it is not said twice in four seconds', () => {
    const rig = new Rig();
    rig.q.hand = true;
    rig.frame(10);
    rig.q.trust = 0.5; rig.frame(5);
    rig.q.trust = 1; rig.frame(30);
    expect(rig.heard).toEqual([]);
    rig.q.trust = 0.5; rig.frame(15);
    rig.q.trust = 1; rig.frame(15);
    rig.q.trust = 0.5; rig.frame(15);
    expect(rig.count('thin')).toBe(1);
    expect(rig.map.counts.rate).toBe(1);
  });

  it('the mouse and the keys have no confidence to lose', () => {
    const rig = new Rig();
    rig.q.hand = false;
    rig.q.trust = 0.1;
    expect(rig.frame(60).thinHz).toBe(WB_SOUND.thinLoHz);
    expect(rig.heard).toEqual([]);
  });
});

describe('the tap', () => {
  it('on a pin, on empty map; sharper is louder and brighter; and it comes from where it landed', () => {
    const rig = new Rig();
    rig.frame(10);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin', strength: 1, x: -0.5 }));
    rig.frame(30);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin', strength: 0.4 }));
    rig.frame(30);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'empty' }));
    const [sharp, slow, empty] = rig.heard;
    expect(sharp!.cue).toBe('tap');
    expect(sharp!.gain).toBeCloseTo(1, 12);
    expect(sharp!.bright).toBe(1);
    expect(sharp!.pan).toBeCloseTo(-0.5 * WB_SOUND.pan, 12);
    expect(gainToDb(slow!.gain)).toBeCloseTo(-6, 6);
    expect(slow!.bright).toBe(0);
    expect(empty!.cue).toBe('tap-empty');
    expect(gainToDb(empty!.gain)).toBeLessThan(gainToDb(slow!.gain));
  });

  it('said twice in the same breath, it is one tap', () => {
    const rig = new Rig();
    rig.frame(10);
    rig.take(rig.map.event({ kind: 'tap', t: rig.t, target: 'pin' }));
    rig.take(rig.map.event({ kind: 'tap', t: rig.t + 5, target: 'pin' }));
    expect(rig.cues()).toEqual(['tap']);
  });
});

describe('house rules', () => {
  it('reads no clock and starts no timer: every decision is made from the timestamps it is given', () => {
    const s = readFileSync(join(__dirname, '../packages/shared/workbench-sound.ts'), 'utf8');
    expect(s).not.toMatch(/Date\.now|performance\.|setTimeout|setInterval|requestAnimationFrame|new Date|AudioContext|window\.|document\./);
  });

  it('the pure half has no audio in it, and the audio half decides nothing of the language', () => {
    const pure = readFileSync(join(__dirname, '../packages/shared/workbench-sound.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(pure).not.toMatch(/createOscillator|createGain|AudioParam|OscillatorNode/);
    const audio = readFileSync(join(__dirname, '../src/renderer/hologram/sound.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    // No microphone, no file, no network, no worklet: oscillators and one buffer of noise made in place.
    expect(audio).not.toMatch(/getUserMedia|mediaDevices|fetch\(|XMLHttpRequest|decodeAudioData|new Audio\(|audioWorklet|createMediaStreamSource|createMediaElementSource|import\(/);
    // One context, and it is not made when the module loads or when the sound is created.
    expect(audio.match(/new AudioContext\(/g)).toHaveLength(1);
  });

  it('one frame object and one pool of triggers, refilled: read at once', () => {
    const rig = new Rig();
    const a = rig.map.quantities(rig.q);
    rig.q.t += FRAME;
    const b = rig.map.quantities(rig.q);
    expect(b).toBe(a);
    expect(b).toBe(rig.map.frame);
    const pool = a.triggers;
    expect(rig.map.event({ kind: 'tap', t: rig.q.t, target: 'pin' })).toBe(a);
    expect(a.count).toBe(1);
    const first = a.triggers[0];
    rig.q.t += 200;
    rig.map.quantities(rig.q);
    expect(a.count).toBe(0);
    const again = rig.map.event({ kind: 'tap', t: rig.q.t, target: 'pin' });
    expect(again.count).toBe(1);
    expect(again.triggers).toBe(pool);
    expect(again.triggers[0]).toBe(first);
    expect(pool.length).toBe(8);
  });

  it('allocates nothing in the frame loop: 60,000 busy frames, batch after batch', () => {
    const map = new WorkbenchSoundMap({ mode: 'full' });
    const q = createSoundQuantities();
    q.enter = 1; q.inside = true;
    const moved = heapMoved(60_000, (i) => {
      // Everything changing, written so that the TEST allocates nothing: no fraction kept in a closure, and
      // no `a ? 0.5 : 1` (a join of a fraction and a whole number is a boxed number: this measure sees one).
      q.t += FRAME;
      q.ray = true; q.x = Math.sin(i / 50) * 0.5; q.y = Math.cos(i / 70) * 0.3;
      q.cellLat = ((i >> 3) % 6) * 15; q.cellLon = ((i >> 2) % 12) * 15;
      q.hover = i % 400 < 200 ? 'pin-a' : null;
      q.grabbed = i % 200 > 100;
      q.qy = Math.sin(i * 0.01); q.qw = Math.cos(i * 0.01);
      q.hand = i % 1000 > 100; q.closing = (i % 60) / 60; q.dwell = (i % 90) / 90; q.context = i % 180 > 90; q.trust = 1 - 0.5 * (i % 300 > 150 ? 1 : 0);
      q.radius = 1.4 + Math.sin(i / 40);
      q.enter = Math.min(1, (i % 5000) / 100);
      map.quantities(q);
    });
    expect(map.counts.played).toBeGreaterThan(10_000);
    // One 16-byte number a frame would be a megabyte a batch.
    expect(moved).toBeLessThan(64 * 1024);
  });

  it('the measure can see an allocation: one boxed number a frame fails it', () => {
    const box: (number | null)[] = [null];
    const moved = heapMoved(60_000, (i) => { box[0] = i * 0.37 + 0.5; });
    expect(moved).toBeGreaterThan(64 * 1024);
  });

  it('a frame of it costs microseconds', () => {
    const rig = new Rig({ mode: 'full' });
    const times: number[] = [];
    let n = 0;
    const body = (): void => {
      n++;
      rig.q.t += FRAME;
      rig.q.ray = true; rig.q.x = Math.sin(n / 50); rig.q.cellLon = (n >> 2) * 15; rig.q.grabbed = n % 200 > 100;
      rig.q.qy = Math.sin(n * 0.01); rig.q.qw = Math.cos(n * 0.01);
      rig.q.hand = true; rig.q.closing = (n % 60) / 60; rig.q.dwell = (n % 90) / 90;
      rig.map.quantities(rig.q);
    };
    for (let i = 0; i < 5000; i++) body();
    for (let k = 0; k < 40; k++) {
      const a = performance.now();
      for (let i = 0; i < 1000; i++) body();
      times.push((performance.now() - a) / 1000);
    }
    times.sort((x, y) => x - y);
    console.log(`\nSOUND MAP, one frame (every quantity changing): ${(times[20]! * 1000).toFixed(2)} us p50, ${(times[37]! * 1000).toFixed(2)} us p95\n`);
    expect(times[37]!).toBeLessThan(0.05);
  });
});

/* ────────────────────────── the audio half, with a context that makes no sound ────────────────────────── */

/** How many times anything was scheduled on any parameter of any fake context. */
let scheduled = 0;

class FakeParam {
  value = 0;
  setValueAtTime(v: number): this { this.value = v; scheduled++; return this; }
  linearRampToValueAtTime(v: number): this { this.value = v; scheduled++; return this; }
  setTargetAtTime(v: number): this { this.value = v; scheduled++; return this; }
  cancelScheduledValues(): this { return this; }
}

class FakeNode {
  gain = new FakeParam();
  frequency = new FakeParam();
  Q = new FakeParam();
  pan = new FakeParam();
  type = 'sine';
  curve: Float32Array | null = null;
  oversample = 'none';
  buffer: unknown = null;
  loop = false;
  started = false;
  connect<T>(to: T): T { return to; }
  disconnect(): void { /* nothing to let go of */ }
  start(): void { this.started = true; }
  stop(): void { this.started = false; }
}

/** An AudioContext as far as the synth uses one. It starts `suspended`; `willStart: false` is Chromium waiting for a gesture. */
class FakeContext {
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  sampleRate = 48000;
  currentTime = 0;
  baseLatency = 0.01;
  outputLatency = 0.03;
  destination = new FakeNode();
  nodes = 0;
  resumes = 0;
  suspends = 0;
  willStart = true;
  private waiting: (() => void)[] = [];
  private node(): FakeNode { this.nodes++; return new FakeNode(); }
  createGain(): FakeNode { return this.node(); }
  createOscillator(): FakeNode { return this.node(); }
  createBiquadFilter(): FakeNode { return this.node(); }
  createStereoPanner(): FakeNode { return this.node(); }
  createWaveShaper(): FakeNode { return this.node(); }
  createBufferSource(): FakeNode { return this.node(); }
  createBuffer(_channels: number, length: number): { getChannelData(): Float32Array } { const data = new Float32Array(length); return { getChannelData: () => data }; }
  resume(): Promise<void> {
    this.resumes++;
    if (this.willStart) { this.state = 'running'; return Promise.resolve(); }
    return new Promise((resolve) => { this.waiting.push(resolve); });
  }
  /** The gesture Chromium was waiting for. */
  allow(): void { this.willStart = true; }
  suspend(): Promise<void> { this.suspends++; this.state = 'suspended'; return Promise.resolve(); }
  close(): Promise<void> { this.state = 'closed'; return Promise.resolve(); }
  /** What `resume()` does once it may: every promise still waiting is kept. */
  started(): void { this.state = 'running'; for (const done of this.waiting.splice(0)) done(); }
}

class FakeDocument {
  hidden = false;
  private readonly handlers = new Map<string, Set<() => void>>();
  addEventListener(type: string, handler: () => void): void { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type)!.add(handler); }
  removeEventListener(type: string, handler: () => void): void { this.handlers.get(type)?.delete(handler); }
  fire(type: string): void { for (const handler of [...(this.handlers.get(type) ?? [])]) handler(); }
  listening(type: string): number { return this.handlers.get(type)?.size ?? 0; }
}

describe('the audio half: one context, made late, let go early', () => {
  function rig(settings: unknown = undefined, willStart = true): { sound: WorkbenchSound; made: FakeContext[]; doc: FakeDocument; frame: (n?: number) => void } {
    const made: FakeContext[] = [];
    const doc = new FakeDocument();
    const sound = createWorkbenchSound({
      settings,
      document: doc as unknown as Document,
      createContext: () => { const c = new FakeContext(); c.willStart = willStart; made.push(c); return c as unknown as AudioContext; }
    });
    const frame = (n = 1): void => { for (let i = 0; i < n; i++) { sound.input.t += FRAME; sound.quantities(sound.input); } };
    return { sound, made, doc, frame };
  }
  const inside = (sound: WorkbenchSound): void => { sound.input.enter = 1; sound.input.inside = true; };
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('makes no AudioContext when it is created, nor for any frame or event: only `resume()` makes one', async () => {
    const { sound, made, frame } = rig();
    expect(sound.stats().state).toBe('idle');
    frame();
    inside(sound);
    frame(30);
    sound.event({ kind: 'tap', target: 'pin' });
    expect(made).toHaveLength(0);
    expect(sound.stats().sampleRate).toBeNull();
    sound.resume();
    await settle();
    expect(made).toHaveLength(1);
    expect(sound.stats().state).toBe('running');
    // And only one, however often it is asked.
    sound.resume(); sound.suspend(); sound.resume();
    frame(30);
    expect(made).toHaveLength(1);
  });

  it('with the setting off there is no context at all, and one is made when it is switched on', async () => {
    const { sound, made, frame } = rig({ sound: 'off' });
    inside(sound); frame(); frame(10);
    sound.resume();
    frame(60);
    await settle();
    expect(made).toHaveLength(0);
    expect(sound.stats().state).toBe('off');
    sound.setMode('subtle');
    await settle();
    expect(made).toHaveLength(1);
    expect(sound.stats().mode).toBe('subtle');
  });

  it('reads the setting defensively, and again when it is told to', () => {
    const { sound } = rig({ display: 'window', fraction: 2, sound: 'full', soundLevel: 0.25 });
    expect(sound.stats()).toMatchObject({ mode: 'full', level: 0.25 });
    sound.configure({ sound: 'nonsense', soundLevel: 99 });
    expect(sound.stats()).toMatchObject({ mode: 'subtle', level: 1 });
    sound.configure(undefined);
    expect(sound.stats()).toMatchObject({ mode: 'subtle', level: WB_SOUND.defaultLevel });
    sound.setLevel(0.5);
    expect(sound.stats().level).toBe(0.5);
  });

  it('a sound asked for while the device is not running is not played later: it is counted, and dropped', async () => {
    const { sound, made, frame } = rig();
    inside(sound); frame(); frame(10);
    // Nobody has said he is going inside: nothing is played, and nothing is owed.
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().unheard).toBe(1);
    sound.resume();
    await settle();
    const before = scheduled;
    frame(5);
    // The tap that was missed does not arrive now.
    expect(sound.stats().started).toBe(0);
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(1);
    expect(scheduled).toBeGreaterThan(before);
    expect(made[0]!.state).toBe('running');
  });

  it('builds the graph once: starting a sound makes no node, and a frame that changes nothing schedules nothing', async () => {
    const { sound, made, frame } = rig();
    inside(sound); frame();
    sound.resume();
    await settle();
    frame(5);
    const nodes = made[0]!.nodes;
    // Six voices of two oscillators, three gains, a band and a panner; the air and the tension; and the way out.
    expect(nodes).toBeGreaterThan(40);
    expect(nodes).toBeLessThan(70);
    let before = scheduled;
    frame(300);
    expect(scheduled).toBe(before);
    for (let i = 0; i < 20; i++) { sound.event({ kind: 'tap', target: i % 2 ? 'pin' : 'empty', strength: 1 }); frame(30); }
    expect(sound.stats().started).toBe(20);
    expect(made[0]!.nodes).toBe(nodes);
    before = scheduled;
    frame(300);
    expect(scheduled).toBe(before);
  });

  it('lets the device go when the window is hidden, and picks it up again when it is shown', async () => {
    const { sound, made, doc, frame } = rig();
    inside(sound); frame();
    sound.resume();
    await settle();
    frame(10);
    doc.hidden = true;
    doc.fire('visibilitychange');
    // The master is closed at once; the device a moment later, when it has faded.
    expect(made[0]!.suspends).toBe(0);
    vi.advanceTimersByTime(120);
    expect(made[0]!.suspends).toBe(1);
    expect(sound.stats().state).toBe('suspended');
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(0);
    doc.hidden = false;
    doc.fire('visibilitychange');
    await settle();
    expect(sound.stats().state).toBe('running');
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(1);
  });

  it('lets the device go two seconds after the Workbench has come to rest outside, and has it back by the first note of the way in', async () => {
    const { sound, made, frame } = rig();
    inside(sound); frame();
    sound.resume();
    await settle();
    frame(10);
    // Out, as a cut: the glass is struck as the camera lands, and is let fall (a quarter of a second) before the idle begins.
    sound.input.enter = 0; sound.input.inside = false;
    for (let i = 0; i < 100; i++) { vi.advanceTimersByTime(17); frame(); }
    expect(made[0]!.suspends).toBe(0);
    for (let i = 0; i < 60; i++) { vi.advanceTimersByTime(17); frame(); }
    expect(made[0]!.suspends).toBe(1);
    expect(sound.stats().state).toBe('suspended');
    // He goes in again: the first frame of the way in asks for the device, 60 ms before the first note.
    const resumes = made[0]!.resumes;
    const started = sound.stats().started;
    sound.input.enter = 0.01;
    frame();
    await settle();
    expect(made[0]!.resumes).toBe(resumes + 1);
    expect(sound.stats().state).toBe('running');
    sound.input.enter = 0.2;
    frame();
    expect(sound.stats().started).toBe(started + 1);
  });

  it('`suspend()` silences it until `resume()`, whatever the Workbench is doing', async () => {
    const { sound, made, frame } = rig();
    inside(sound); frame();
    sound.resume();
    await settle();
    sound.suspend();
    vi.advanceTimersByTime(120);
    expect(made[0]!.state).toBe('suspended');
    sound.event({ kind: 'tap', target: 'pin' });
    frame(30);
    await settle();
    expect(made[0]!.state).toBe('suspended');
    expect(sound.stats().started).toBe(0);
    sound.resume();
    await settle();
    expect(made[0]!.state).toBe('running');
  });

  it('a context that will not start says so (`locked`), asks once, and starts on the next click or key', async () => {
    const { sound, made, doc, frame } = rig(undefined, false);
    inside(sound); frame();
    sound.resume();
    await settle();
    frame(30);
    expect(made[0]!.resumes).toBe(1);
    expect(sound.stats().state).toBe('suspended');
    vi.advanceTimersByTime(600);
    expect(sound.stats().state).toBe('locked');
    expect(doc.listening('pointerdown')).toBe(1);
    expect(doc.listening('keydown')).toBe(1);
    // Thirty frames of wanting to sound did not ask thirty times.
    frame(30);
    expect(made[0]!.resumes).toBe(1);
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(0);
    // The click.
    made[0]!.allow();
    doc.fire('pointerdown');
    made[0]!.started();
    await settle();
    expect(sound.stats().state).toBe('running');
    expect(doc.listening('pointerdown')).toBe(0);
    expect(doc.listening('keydown')).toBe(0);
    // (A moment later: the tap that was asked for while it was locked is not owed, and is not too recent to tap again.)
    frame(10);
    expect(sound.stats().started).toBe(0);
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(1);
  });

  it('the room reaches the graph: his voice, the microphone and the wake word, stamped with the Workbench clock', async () => {
    const { sound, frame } = rig();
    inside(sound); frame();
    sound.resume();
    await settle();
    frame(60);
    sound.voice({ kind: 'wake' });
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(0);
    expect(sound.stats().map.room).toBe(1);
    // A second and a half of the Workbench's clock later (the frames carry it), the hold is over.
    frame(100);
    sound.event({ kind: 'tap', target: 'pin' });
    expect(sound.stats().started).toBe(1);
  });

  it('says what the browser says of the device, and `dispose` closes it and takes its listeners back', async () => {
    const { sound, made, doc, frame } = rig();
    expect(doc.listening('visibilitychange')).toBe(1);
    inside(sound); frame();
    sound.resume();
    await settle();
    expect(sound.stats()).toMatchObject({ sampleRate: 48000, baseLatencyMs: 10, outputLatencyMs: 30, error: null });
    sound.dispose();
    await settle();
    expect(made[0]!.state).toBe('closed');
    expect(doc.listening('visibilitychange')).toBe(0);
    expect(sound.stats().state).toBe('closed');
    // Nothing after that does anything, or throws.
    sound.event({ kind: 'tap', target: 'pin' });
    frame(5);
    sound.resume();
    expect(made).toHaveLength(1);
  });

  it('a context that cannot be made is a silent Workbench with the reason kept, never an exception in the frame loop', () => {
    const doc = new FakeDocument();
    const sound = createWorkbenchSound({ document: doc as unknown as Document, createContext: () => { throw new Error('NO AUDIO DEVICE'); } });
    sound.input.enter = 1; sound.input.inside = true;
    sound.quantities(sound.input);
    expect(() => { sound.resume(); sound.input.t += FRAME; sound.quantities(sound.input); sound.event({ kind: 'tap', target: 'pin' }); }).not.toThrow();
    expect(sound.stats()).toMatchObject({ state: 'idle', error: 'NO AUDIO DEVICE' });
  });
});
