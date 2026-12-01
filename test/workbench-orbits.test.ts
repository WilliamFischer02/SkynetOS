import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { CARD } from '../packages/shared/workbench-cards.js';
import { WB_CAMERA, cameraPose, createPose, projectPoint } from '../packages/shared/workbench-camera.js';
import {
  DASHES, GHOST, GONE, INSIDE_FACE_CLEAR, INSIDE_ORBITS, INSIDE_PERIOD_MS, LineBatch, ORBIT_COUNT, ORBIT_GAIN, ORBIT_LAG, ORBIT_MS, ORBIT_REG, ORBIT_Z, SPINE_IN, depthGainR, orbitPointR, spineIntoR, OUTSIDE_CLEARANCE, OUTSIDE_ORBITS, OrbitRing,
  Polyline, SAT, SLOT_ORDER, SPINE_FLOATS, SPINE_SEGMENTS, TRAIL_FADE, TRAIL_INSIDE, TRAIL_OUTSIDE, apsisLag, createInsideFrame, createOrbitView, cutDash,
  cutDashes, cutTick, depthGain, insideAngle, insideDepth, insideFrame, insidePoint, insideTheta, insideUV, keplerE, lapAngle, lapDir, orbitPoint, orbitRate, outsideE,
  outsidePoint, pixelLength, prepareView, reverseSpine, sightGain, spineInto, spinePoint, stageOf, trailFade, trailSpan, type OrbitFile, type OrbitView
} from '../packages/shared/workbench-orbits.js';
import { WorkbenchSim } from '../packages/shared/workbench-sim.js';
import { mat3FromQuat, quatAxisAngle } from '../src/renderer/hologram/gl.js';
import { BEHIND_GHOST, globeOcclusion, tendrilSpine } from '../src/renderer/hologram/globe.js';

/**
 * The eight satellites (docs/14-WORKBENCH.md § The orbit; packages/shared/workbench-orbits.ts): the
 * things the picture rests on that a test can hold without a GPU.
 *
 *   - no two satellites can ever meet, outside or inside, and inside none comes near the viewer's
 *     face or leaves the display;
 *   - everything is a function of the simulation's clock: the same at any frame rate, still while it
 *     is paused, the same again after a scrub;
 *   - a file's life is reach, latch, pull, release, and the ninth sends the oldest home;
 *   - the spine is the tendril's; the sight line is the globe's;
 *   - a dash is a whole number of pixels, starts at a fixed point of its orbit, and does not change
 *     length when the camera moves.
 */

const TAU = Math.PI * 2;
const IDENTITY = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
const file = (n: number, extra: Partial<OrbitFile> = {}): OrbitFile => ({ id: `c:/dev/p/f${n}.ts`, name: `f${n}.ts`, path: `C:/dev/p/f${n}.ts`, kind: 'code', lat: (n * 37) % 70 - 35, lon: (n * 83) % 360 - 180, ...extra });

/** The room a card has on a picture `w` x `h` card pixels, as orbit-layer.ts works it out. */
function frameFor(w: number, h: number, radius = 1, cardW: number = CARD.w) {
  const edge = 2 + Math.max(8, 0.025 * Math.min(w, h));
  return insideFrame(w / h, radius, w / 2, h / 2, cardW / 2 + 5 + edge, CARD.fullH + CARD.rise + 6 + edge, CARD.ringRy + 5 + edge, cardW, createInsideFrame());
}

function viewAt(t: number, stage: number, w = 960, h = 540, radius = 1): OrbitView {
  const view = createOrbitView();
  view.frame = frameFor(w, h, radius, w >= 600 ? CARD.w : CARD.narrowW);
  return prepareView(view, t, stage, IDENTITY);
}

describe('outside: eight Kepler ellipses that cannot meet', () => {
  it('every orbit stays between the living surface and the edge of a square window', () => {
    expect(OUTSIDE_ORBITS).toHaveLength(ORBIT_COUNT);
    const p = new Float64Array(3);
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const o = OUTSIDE_ORBITS[i]!;
      let lo = Infinity, hi = 0;
      for (let k = 0; k < 720; k++) { outsidePoint(i, (k / 720) * TAU, p); const r = Math.hypot(p[0]!, p[1]!, p[2]!); lo = Math.min(lo, r); hi = Math.max(hi, r); }
      // The focus is the globe's centre: nearest at periapsis, a(1 - e), farthest at apoapsis, a(1 + e).
      expect(lo).toBeCloseTo(o.a * (1 - o.e), 6);
      expect(hi).toBeCloseTo(o.a * (1 + o.e), 6);
      expect(lo).toBeGreaterThanOrEqual(1.27);
      expect(hi).toBeLessThanOrEqual(1.6);
      outsidePoint(i, 0, p);
      expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeCloseTo(lo, 6);
    }
    // Each its own inclination and size; two go the other way round.
    expect(new Set(OUTSIDE_ORBITS.map((o) => o.incl)).size).toBe(8);
    expect(new Set(OUTSIDE_ORBITS.map((o) => o.a)).size).toBe(8);
    expect(OUTSIDE_ORBITS.filter((o) => o.n < 0)).toHaveLength(2);
  });

  it('no two of the curves come within the clearance, so no phase and no speed can bring two satellites together', () => {
    const S = 720;
    const curves = OUTSIDE_ORBITS.map((_, i) => { const c = new Float64Array(S * 3); for (let k = 0; k < S; k++) outsidePoint(i, (k / S) * TAU, c, k * 3); return c; });
    let least = Infinity;
    for (let a = 0; a < ORBIT_COUNT; a++) for (let b = a + 1; b < ORBIT_COUNT; b++) {
      const A = curves[a]!, B = curves[b]!;
      for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) {
        const d = (A[i * 3]! - B[j * 3]!) ** 2 + (A[i * 3 + 1]! - B[j * 3 + 1]!) ** 2 + (A[i * 3 + 2]! - B[j * 3 + 2]!) ** 2;
        if (d < least) least = d;
      }
    }
    expect(Math.sqrt(least)).toBeGreaterThanOrEqual(OUTSIDE_CLEARANCE);
  });

  it('moves by Kepler: the anomaly solves the equation, never jumps a lap, and is fastest at periapsis', () => {
    for (const e of [0.03, 0.11, 0.4]) for (const M of [-9, -0.3, 0, 1, 3.14159, 17.5, 400]) {
      const E = keplerE(M, e);
      expect(E - e * Math.sin(E)).toBeCloseTo(M, 9);
    }
    let last = -Infinity;
    for (let t = 0; t < 400_000; t += 500) { const E = outsideE(0, t); expect(E).toBeGreaterThan(last); last = E; }
    const view = viewAt(0, 0);
    for (let i = 0; i < ORBIT_COUNT; i++) {
      view.e[i] = 0;
      const atPeri = orbitRate(view, i);
      view.e[i] = Math.PI;
      const atApo = orbitRate(view, i);
      const e = OUTSIDE_ORBITS[i]!.e;
      expect(atPeri / atApo).toBeCloseTo((1 + e) / (1 - e), 9);
    }
  });
});

describe('inside: a carousel round the line of sight', () => {
  const DISPLAYS: [string, number, number][] = [['1920 x 1080 at 1/2', 960, 540], ['720 x 1280 at 1/2', 360, 640], ['a 640 px window', 640, 640], ['a 480 px window', 480, 480]];

  it('lays the view out as the camera sees it: the frame is the inside camera', () => {
    for (const aspect of [16 / 9, 9 / 16, 1]) {
      const pose = cameraPose(1, 1, aspect, createPose());
      const f = insideFrame(aspect, 1, 100, 100, 0, 0, 0, 10, createInsideFrame());
      expect(f.tanH).toBeCloseTo(1 / pose.fx, 9);
      expect(f.tanV).toBeCloseTo(1 / pose.fy, 9);
      expect(f.eyeZ).toBeCloseTo(pose.eye[2]!, 12);
    }
  });

  it('none ever crosses the middle of the view, leaves the display, comes near the eye or reaches the wall', () => {
    const uv = new Float64Array(2);
    const p = new Float64Array(3);
    const ndc = new Float64Array(3);
    for (const [name, w, h] of DISPLAYS) {
      for (const radius of [WB_CAMERA.radiusMin, 1, WB_CAMERA.radiusMax]) {
        const cardW = w >= 600 ? CARD.w : CARD.narrowW;
        const frame = frameFor(w, h, radius, cardW);
        const pose = cameraPose(1, radius, w / h, createPose());
        for (let i = 0; i < ORBIT_COUNT; i++) for (let k = 0; k < 720; k++) {
          const theta = (k / 720) * TAU;
          insideUV(i, theta, frame, uv);
          // The middle of the view: an ellipse half the size of the room a card has.
          const fromMiddle = Math.hypot(uv[0]! / frame.fitU, (uv[1]! - frame.midV) / frame.fitV);
          expect(fromMiddle, `${name} slot ${i}`).toBeGreaterThanOrEqual(INSIDE_FACE_CLEAR);
          expect(fromMiddle).toBeLessThanOrEqual(1.0001);
          insidePoint(i, theta, frame, p);
          // Where the camera puts it is where the layout said.
          expect(projectPoint(pose, p[0]!, p[1]!, p[2]!, ndc)).toBe(true);
          expect(ndc[0]).toBeCloseTo(uv[0]!, 5);
          expect(ndc[1]).toBeCloseTo(uv[1]!, 5);
          // A whole card, with its ring, is on the picture.
          const x = (ndc[0]! * 0.5 + 0.5) * w, y = (ndc[1]! * 0.5 + 0.5) * h;
          expect(x - cardW / 2).toBeGreaterThanOrEqual(0);
          expect(x + cardW / 2).toBeLessThanOrEqual(w);
          expect(y + CARD.rise + CARD.fullH).toBeLessThanOrEqual(h);
          expect(y - CARD.ringRy).toBeGreaterThanOrEqual(0);
          // Never in his face, and never at or beyond the wall.
          expect(Math.hypot(p[0]!, p[1]!, p[2]! - frame.eyeZ)).toBeGreaterThanOrEqual(0.3);
          expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeLessThan(radius * 0.93);
          expect(sightGain(frame.eyeZ, p[0]!, p[1]!, p[2]!, radius)).toBe(1);
          const depth = insideDepth(i, theta);
          expect(depth).toBeGreaterThan(0.38);
          expect(depth).toBeLessThan(0.7);
        }
      }
    }
  });

  it('a card does not move on the display when the sphere is resized', () => {
    const a = new Float64Array(3), b = new Float64Array(3), na = new Float64Array(3), nb = new Float64Array(3);
    for (let i = 0; i < ORBIT_COUNT; i++) {
      insidePoint(i, 1.1, frameFor(960, 540, WB_CAMERA.radiusMin), a);
      insidePoint(i, 1.1, frameFor(960, 540, WB_CAMERA.radiusMax), b);
      projectPoint(cameraPose(1, WB_CAMERA.radiusMin, 16 / 9, createPose()), a[0]!, a[1]!, a[2]!, na);
      projectPoint(cameraPose(1, WB_CAMERA.radiusMax, 16 / 9, createPose()), b[0]!, b[1]!, b[2]!, nb);
      expect(na[0]).toBeCloseTo(nb[0]!, 6);
      expect(na[1]).toBeCloseTo(nb[1]!, 6);
      // But it is farther away in a larger room.
      expect(nb[2]).toBeGreaterThan(na[2]! * 1.5);
    }
  });

  it('all eight share one period, so none overtakes: no two cards ever overlap, on any of four displays', () => {
    const report: string[] = [];
    for (const [name, w, h] of DISPLAYS) {
      const cardW = w >= 600 ? CARD.w : CARD.narrowW;
      const frame = frameFor(w, h, 1, cardW);
      const uv = new Float64Array(ORBIT_COUNT * 2);
      let closest = Infinity;
      for (let t = 0; t <= INSIDE_PERIOD_MS; t += 200) {
        for (let i = 0; i < ORBIT_COUNT; i++) insideUV(i, insideTheta(i, t), frame, uv, i * 2);
        for (let a = 0; a < ORBIT_COUNT; a++) for (let b = a + 1; b < ORBIT_COUNT; b++) {
          const dx = Math.abs(uv[a * 2]! - uv[b * 2]!) * (w / 2);
          const dy = Math.abs(uv[a * 2 + 1]! - uv[b * 2 + 1]!) * (h / 2);
          // Two cards (each with its cone and ring) overlap only if they are nearer than a card both ways.
          const apart = Math.max(dx - cardW, dy - (CARD.fullH + CARD.rise + CARD.ringRy));
          if (apart < closest) closest = apart;
        }
      }
      report.push(`${name}: ${closest.toFixed(1)}`);
      expect(closest, name).toBeGreaterThan(4);
    }
    for (let i = 0; i < ORBIT_COUNT; i++) {
      expect((insideTheta(i, INSIDE_PERIOD_MS) - insideTheta(i, 0)) / TAU).toBeCloseTo(-1, 9);
      expect(INSIDE_ORBITS[i]!.phase).toBeCloseTo((i * TAU) / 8, 9);
    }
    // Each its own shape: two lanes, eight different ellipses, where the display is wide enough to pass in;
    // one ring in single file where it is not.
    expect(new Set(INSIDE_ORBITS.map((o) => `${o.ax}/${o.by}/${o.roll}/${o.depth}`)).size).toBe(8);
    expect(frameFor(960, 540).lanes).toBe(1);
    expect(frameFor(360, 640, 1, CARD.narrowW).lanes).toBe(0);
    // A lap is counted in distance along the ring on the display: an eighth of a lap is an eighth of the way round.
    const f = frameFor(360, 640, 1, CARD.narrowW);
    const at = new Float64Array(2), was = new Float64Array(2);
    const steps: number[] = [];
    insideUV(0, 0, f, was);
    for (let k = 1; k <= 64; k++) {
      insideUV(0, (k / 64) * TAU, f, at);
      steps.push(Math.hypot((at[0]! - was[0]!) * 180, (at[1]! - was[1]!) * 320));
      was.set(at);
    }
    expect(Math.max(...steps) / Math.min(...steps)).toBeLessThan(1.04);
    expect(insideAngle(3, 0, f)).toBe(0);
    expect(insideAngle(3, TAU / 4, f)).toBeCloseTo(TAU / 4, 3);
    expect(insideAngle(3, -TAU / 2, f)).toBeCloseTo(-TAU / 2, 3);
    expect(insideAngle(3, 5 * TAU, f)).toBeCloseTo(5 * TAU, 9);
  });
});

describe('between: the same satellites, staged for wherever the camera is', () => {
  it('is outside at rest, inside once in, and one eased way between', () => {
    expect(stageOf(0)).toBe(0);
    expect(stageOf(1)).toBe(1);
    let last = 0;
    for (let e = 0; e <= 1.0001; e += 0.01) { const s = stageOf(e); expect(s).toBeGreaterThanOrEqual(last); last = s; }
    // The orbit has not begun to move while the old one would still be on screen, and has arrived before the camera has.
    expect(stageOf(0.3)).toBe(0);
    expect(stageOf(0.92)).toBe(1);
  });

  it('a satellite is on its outside orbit at 0, on its inside one at 1, and on the straight line between them otherwise', () => {
    const rot = mat3FromQuat(quatAxisAngle([0.3, 0.9, 0.1].map((v) => v / Math.hypot(0.3, 0.9, 0.1)) as [number, number, number], 1.1));
    const out = new Float64Array(3), inn = new Float64Array(3), mid = new Float64Array(3), body = new Float64Array(3);
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const view = createOrbitView();
      view.frame = frameFor(960, 540);
      prepareView(view, 12_345, 0, rot);
      orbitPoint(view, i, 0.4, out);
      outsidePoint(i, view.e[i]! - Math.sign(OUTSIDE_ORBITS[i]!.n) * 0.4, body);
      expect(out[0]).toBeCloseTo(rot[0]! * body[0]! + rot[3]! * body[1]! + rot[6]! * body[2]!, 9);
      expect(Math.hypot(out[0]!, out[1]!, out[2]!)).toBeCloseTo(Math.hypot(body[0]!, body[1]!, body[2]!), 6);
      prepareView(view, 12_345, 1, rot);
      orbitPoint(view, i, 0.4, inn);
      insidePoint(i, view.theta[i]! + 0.4, view.frame, body);
      expect([inn[0], inn[1], inn[2]]).toEqual([body[0], body[1], body[2]]);
      prepareView(view, 12_345, 0.25, rot);
      orbitPoint(view, i, 0.4, mid);
      for (let k = 0; k < 3; k++) expect(mid[k]).toBeCloseTo(out[k]! + (inn[k]! - out[k]!) * 0.25, 9);
    }
  });

  it('counts the lap by whichever staging it is mostly in, and knows where its apsides are', () => {
    const outside = viewAt(5000, 0), inside = viewAt(5000, 1);
    const p = new Float64Array(3), q = new Float64Array(3);
    for (let i = 0; i < ORBIT_COUNT; i++) {
      expect(lapAngle(outside, i)).toBe(outside.e[i]);
      expect(lapDir(outside, i)).toBe(OUTSIDE_ORBITS[i]!.n < 0 ? -1 : 1);
      expect(lapAngle(inside, i)).toBe(inside.theta[i]);
      expect(lapDir(inside, i)).toBe(-1);
      // Outside: the point `apsisLag` behind the satellite is the nearest (0) and the farthest (1) the orbit comes.
      orbitPoint(outside, i, apsisLag(outside, i, 0), p);
      orbitPoint(outside, i, apsisLag(outside, i, 1), q);
      const o = OUTSIDE_ORBITS[i]!;
      expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeCloseTo(o.a * (1 - o.e), 6);
      expect(Math.hypot(q[0]!, q[1]!, q[2]!)).toBeCloseTo(o.a * (1 + o.e), 6);
      for (const second of [false, true]) expect(apsisLag(inside, i, 1, second)).toBeGreaterThanOrEqual(0);
    }
    // A dimmer far side and a brighter near one, in both stagings.
    expect(depthGain(outside, 0, -1.5)).toBeLessThan(depthGain(outside, 0, 1.5));
    expect(depthGain(outside, 0, -9)).toBeCloseTo(0.42, 6);
    expect(depthGain(inside, 0, 0)).toBeGreaterThan(depthGain(inside, 1, 0));
  });
});

describe('one clock: paused, slowed, scrubbed, and the same at any frame rate', () => {
  const positions = (t: number, stage: number): number[] => {
    const view = viewAt(t, stage);
    const p = new Float64Array(3);
    const out: number[] = [];
    for (let i = 0; i < ORBIT_COUNT; i++) { orbitPoint(view, i, 0, p); out.push(p[0]!, p[1]!, p[2]!); }
    return out;
  };

  it('the same simulated time is the same picture at 30, 60 and 144 frames a second', () => {
    const run = (fps: number): number[] => {
      const sim = new WorkbenchSim();
      sim.apply({ kind: 'enter', t: 0 });
      for (let i = 0; i < fps * 3; i++) sim.advance(1000 / fps);
      sim.scrubTo(3000);
      return [sim.time, sim.enter, ...positions(sim.time, stageOf(sim.enter))];
    };
    const a = run(30), b = run(60), c = run(144);
    for (let k = 0; k < a.length; k++) { expect(b[k]).toBeCloseTo(a[k]!, 6); expect(c[k]).toBeCloseTo(a[k]!, 6); }
  });

  it('nothing moves while the clock is paused, half as far at half the rate, and a scrub lands where playing would', () => {
    const sim = new WorkbenchSim();
    for (let i = 0; i < 60; i++) sim.advance(1000 / 60);
    const before = positions(sim.time, 0);
    sim.pause();
    for (let i = 0; i < 60; i++) sim.advance(1000 / 60);
    expect(positions(sim.time, 0)).toEqual(before);
    sim.resume();
    const at = sim.time;
    sim.rate = 0.5;
    for (let i = 0; i < 120; i++) sim.advance(1000 / 60);
    expect(sim.time - at).toBeCloseTo(1000, 0);
    const played = new WorkbenchSim();
    for (let i = 0; i < 600; i++) played.advance(1000 / 60);
    const scrubbed = new WorkbenchSim();
    scrubbed.scrubTo(played.time);
    expect(positions(scrubbed.time, 0)).toEqual(positions(played.time, 0));
  });
});

describe("a file's life: reach, latch, pull, release; and the ninth sends the oldest home", () => {
  it('goes through its phases at exactly the times the durations add up to', () => {
    const ring = new OrbitRing();
    const slot = ring.admit(file(1), 1000, { flight: true, verb: 'read' });
    expect(slot).toBe(SLOT_ORDER[0]);
    const R = ORBIT_MS;
    const at = (t: number): number => { const r = new OrbitRing(); r.admit(file(1), 1000, { flight: true, verb: 'read' }); r.advanceTo(t); return r.phase(slot); };
    expect(at(1000)).toBe(SAT.reach);
    expect(at(1000 + R.reach - 1)).toBe(SAT.reach);
    expect(at(1000 + R.reach)).toBe(SAT.latch);
    expect(at(1000 + R.reach + R.latch)).toBe(SAT.lift);
    expect(at(1000 + R.reach + R.latch + R.lift - 1)).toBe(SAT.lift);
    expect(at(1000 + R.reach + R.latch + R.lift)).toBe(SAT.orbit);
    ring.advanceTo(1000 + R.reach + R.latch + R.lift + 5);
    // Its trail begins where it joined the orbit, not where a step noticed.
    expect(ring.joined(slot)).toBe(1000 + R.reach + R.latch + R.lift);
    expect(ring.flights).toBe(0);
    expect(ring.count).toBe(1);
  });

  it('each part has its own motion: the spine reaches, the latch closes, the file is pulled up eased, the spine lets go', () => {
    const ring = new OrbitRing();
    const s = ring.admit(file(1), 0, { flight: true, verb: 'write' });
    const R = ORBIT_MS;
    const sample = (t: number) => { ring.advanceTo(t); return { grow: ring.spineGrow(s, t), latch: ring.latched(s, t), up: ring.lifted(s, t) }; };
    // Reach: the spine grows from nothing to the file; the file has not moved.
    expect(sample(0)).toEqual({ grow: 0, latch: 0, up: 0 });
    const mid = sample(R.reach / 2);
    expect(mid.grow).toBeGreaterThan(0.5);
    expect(mid.up).toBe(0);
    // Latch: the spine is whole, the latch closes in a straight line, the file still has not moved.
    expect(sample(R.reach + R.latch / 2)).toEqual({ grow: 1, latch: 0.5, up: 0 });
    // Pull: eased in and out, never backwards, never a jump.
    let last = 0;
    for (let t = R.reach + R.latch; t <= R.reach + R.latch + R.lift; t += 5) {
      const { up, grow } = sample(t);
      expect(grow).toBe(1);
      expect(up).toBeGreaterThanOrEqual(last);
      expect(up - last).toBeLessThan(0.013);
      last = up;
    }
    expect(last).toBeCloseTo(1, 6);
    const half = new OrbitRing();
    half.admit(file(1), 0, { flight: true, verb: 'write' });
    half.advanceTo(R.reach + R.latch + R.lift / 2);
    expect(half.lifted(s, R.reach + R.latch + R.lift / 2)).toBeCloseTo(0.5, 9);
    half.advanceTo(R.reach + R.latch + R.lift / 10);
    expect(half.lifted(s, R.reach + R.latch + R.lift / 10)).toBeLessThan(0.01);
    // Release: in orbit, the spine draws back from the far end and is gone.
    const docked = R.reach + R.latch + R.lift;
    expect(sample(docked).up).toBe(1);
    expect(sample(docked).grow).toBe(1);
    expect(sample(docked + R.release / 2).grow).toBeCloseTo(0.5, 9);
    expect(sample(docked + R.release).grow).toBe(0);
    expect(ring.flown(s)).toBe(true);
  });

  it('is the same however the time between was cut up', () => {
    const script = (ring: OrbitRing, steps: number[]): void => {
      let n = 0;
      for (const t of steps) {
        ring.advanceTo(t);
        while (n < 14 && n * 400 <= t) { ring.admit(file(n), n * 400, { flight: n % 3 !== 0, verb: n % 2 ? 'edit' : 'read', open: n === 5 }); n++; }
        if (t >= 2600) ring.complete(file(5).id, 2600);
      }
    };
    const marks = Array.from({ length: 15 }, (_, n) => n * 400).concat([2600, 9000]).sort((a, b) => a - b);
    const coarse = new OrbitRing();
    script(coarse, marks);
    const fine = new OrbitRing();
    const all = new Set<number>(marks);
    for (let t = 0; t <= 9000; t += 1000 / 120) all.add(t);
    script(fine, [...all].sort((a, b) => a - b));
    const a = coarse.snapshot(), b = fine.snapshot();
    expect([...a.flags]).toEqual([...b.flags]);
    for (let k = 0; k < a.numbers.length; k++) expect(a.numbers[k]).toBe(b.numbers[k]);
    expect(a.files.map((f) => f?.id)).toEqual(b.files.map((f) => f?.id));
  });

  it('the ninth takes the slot of the file touched longest ago, which eases back to its place and is gone', () => {
    const ring = new OrbitRing();
    for (let n = 0; n < 8; n++) ring.admit(file(n), n * 100, { flight: false, verb: 'read', active: false });
    ring.advanceTo(5000);
    expect(ring.count).toBe(8);
    // Slots are taken so that two, four and six files are spread round the lap.
    expect(SLOT_ORDER.map((s) => ring.files[s]!.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => file(n).id));
    // File 0 is touched again, so file 1 is now the oldest.
    ring.touch(ring.slotOf(file(0).id), 5100, 'read', false, false, false);
    const slot = ring.admit(file(8), 6000, { flight: true, verb: 'write' });
    expect(slot).toBe(SLOT_ORDER[1]);
    expect(ring.files[slot]!.id).toBe(file(8).id);
    expect(ring.leavers[slot]!.id).toBe(file(1).id);
    expect(ring.leaving(slot)).toBe(GONE.back);
    expect(ring.count).toBe(8);
    let last = 1;
    for (let t = 6000; t < 6000 + ORBIT_MS.back; t += 10) {
      ring.advanceTo(t);
      const up = ring.leaverLifted(slot, t);
      expect(up).toBeLessThanOrEqual(last);
      last = up;
      expect(ring.leaverPresence(slot, t)).toBeGreaterThan(0);
    }
    expect(last).toBeLessThan(0.001);
    ring.advanceTo(6000 + ORBIT_MS.back);
    expect(ring.leaving(slot)).toBe(GONE.none);
    expect(ring.leavers[slot]).toBeNull();
    // One being worked on is never the one sent home.
    const busy = new OrbitRing();
    for (let n = 0; n < 8; n++) busy.admit(file(n), n, { flight: false, verb: 'read', active: n === 0 });
    busy.advanceTo(2000);
    busy.admit(file(8), 2000, { flight: true, verb: 'read' });
    expect(busy.slotOf(file(0).id)).toBeGreaterThanOrEqual(0);
    expect(busy.slotOf(file(1).id)).toBe(-1);
  });

  it('an open touch holds the file at its place until it is finished, and not for ever', () => {
    const R = ORBIT_MS;
    const ring = new OrbitRing();
    const s = ring.admit(file(1), 0, { flight: true, verb: 'write', open: true });
    ring.advanceTo(R.reach + R.latch + 2000);
    expect(ring.phase(s)).toBe(SAT.latch);
    expect(ring.latched(s, R.reach + R.latch + 2000)).toBe(1);
    expect(ring.lifted(s, R.reach + R.latch + 2000)).toBe(0);
    ring.complete(file(1).id, 3000);
    ring.advanceTo(3000);
    expect(ring.phase(s)).toBe(SAT.lift);
    expect(ring.since(s)).toBe(3000);
    // Nobody says it is finished: it is pulled up anyway.
    const stuck = new OrbitRing();
    stuck.admit(file(1), 0, { flight: true, verb: 'write', open: true });
    stuck.advanceTo(R.reach + R.holdMax - 1);
    expect(stuck.phase(s)).toBe(SAT.latch);
    stuck.advanceTo(R.reach + R.holdMax);
    expect(stuck.phase(s)).toBe(SAT.lift);
  });

  it('a file already in orbit is touched where it is: marked, reached by a tendril, and let go when the feed moves on', () => {
    const ring = new OrbitRing();
    const s = ring.admit(file(1), 0, { flight: false, verb: 'read', active: false });
    ring.advanceTo(1000);
    expect(ring.phase(s)).toBe(SAT.orbit);
    expect(ring.active(s)).toBe(false);
    ring.touch(s, 1000, 'edit', false, true);
    expect(ring.active(s)).toBe(true);
    expect(ring.verb(s)).toBe('edit');
    expect(ring.activeSince(s)).toBe(1000);
    expect(ring.linkGrow(s, 1000 + ORBIT_MS.reach)).toBe(1);
    expect(ring.linkLatched(s, 1000 + ORBIT_MS.reach + ORBIT_MS.latch)).toBe(1);
    expect(ring.links(2000)).toBe(1);
    ring.settle(file(1).id, 4000);
    expect(ring.active(s)).toBe(false);
    expect(ring.settledAt(s)).toBe(4000);
    expect(ring.linkGrow(s, 4000 + ORBIT_MS.release / 2)).toBeCloseTo(0.5, 9);
    expect(ring.linkGrow(s, 4000 + ORBIT_MS.release)).toBe(0);
    expect(ring.links(5000)).toBe(0);
    // It did not go anywhere.
    expect(ring.lifted(s, 2000)).toBe(1);
  });

  it('with reduced motion nothing flies: a file is in orbit or it is not', () => {
    const ring = new OrbitRing();
    ring.reduced = true;
    for (let n = 0; n < 9; n++) ring.admit(file(n), n, { flight: true, verb: 'read', active: false });
    expect(ring.flights).toBe(0);
    for (let s = 0; s < ORBIT_COUNT; s++) { expect(ring.phase(s)).toBe(SAT.orbit); expect(ring.leaving(s)).toBe(GONE.none); expect(ring.lifted(s, 9)).toBe(1); }
    ring.touch(0, 20, 'read', false, true);
    expect(ring.links(30)).toBe(0);
  });

  it('a file the feed no longer lists dissolves where it is; a snapshot brings any moment back', () => {
    const ring = new OrbitRing();
    for (let n = 0; n < 4; n++) ring.admit(file(n), 0, { flight: false, verb: 'read', active: false });
    ring.advanceTo(1000);
    const saved = ring.snapshot();
    ring.retain((id) => id !== file(2).id, 1000);
    expect(ring.count).toBe(3);
    const slot = SLOT_ORDER[2]!;
    expect(ring.leaving(slot)).toBe(GONE.dismiss);
    expect(ring.leaverLifted(slot, 1100)).toBe(1);
    expect(ring.leaverPresence(slot, 1000 + ORBIT_MS.dismiss / 2)).toBeCloseTo(0.5, 9);
    ring.advanceTo(1000 + ORBIT_MS.dismiss);
    expect(ring.leaving(slot)).toBe(GONE.none);
    ring.restore(saved);
    expect(ring.count).toBe(4);
    expect(ring.time).toBe(1000);
    expect(ring.slotOf(file(2).id)).toBe(slot);
  });
});

describe('the spine is the tendril, and the sight line is the globe', () => {
  it('spineInto is globe.ts tendrilSpine, number for number, without its allocations', () => {
    const cases: [number[], number[], number[], number, number, number][] = [
      [[0.2, 0.6, 0.77], [1.3, -0.4, 0.5], [0, 0, 0], 1234, 2.2, 1],
      [[0, 1, 0], [0, 1.5, 0], [0, 0, 0], 0, 0, 0],
      [[0.5, 0, 0.3], [0.9, 0.2, 0.2], [0.4, 0, 0], 98765, 7.7, 1],
      [[-0.6, 0.64, 0.48], [0.7, -0.5, -1.1], [0, 0, 0], 40, 0.3, 0.5]
    ];
    for (const [root, tip, centre, t, seed, wobble] of cases) {
      const theirs = tendrilSpine(root as [number, number, number], tip as [number, number, number], centre as [number, number, number], t, seed, wobble);
      const ours = spineInto(root[0]!, root[1]!, root[2]!, tip[0]!, tip[1]!, tip[2]!, centre[0]!, centre[1]!, centre[2]!, t, seed, wobble, 1, new Float32Array(SPINE_FLOATS));
      expect(ours.length).toBe(theirs.length);
      for (let k = 0; k < ours.length; k++) expect(ours[k]).toBeCloseTo(theirs[k]!, 5);
    }
  });

  it('starts on the file, ends on the orbit, and inside does not swing out through the wall', () => {
    const spine = spineInto(0, 0, -1, 0.3, -0.2, 0.1, 0, 0, 0, 500, 1, 1, -0.25, new Float32Array(SPINE_FLOATS));
    const p = new Float64Array(3);
    spinePoint(spine, 0, p);
    expect([p[0], p[1], p[2]]).toEqual([0, 0, -1]);
    spinePoint(spine, 1, p);
    expect(p[0]).toBeCloseTo(0.3, 6);
    expect(p[2]).toBeCloseTo(0.1, 6);
    for (let s = 0; s <= SPINE_SEGMENTS; s++) expect(Math.hypot(spine[s * 3]!, spine[s * 3 + 1]!, spine[s * 3 + 2]!)).toBeLessThanOrEqual(1.0001);
    // With the swing it has always had outside, the same spine would have left the room.
    const swung = spineInto(0, 0, -1, 0.3, -0.2, 0.1, 0, 0, 0, 500, 1, 1, 1, new Float32Array(SPINE_FLOATS));
    let far = 0;
    for (let s = 0; s <= SPINE_SEGMENTS; s++) far = Math.max(far, Math.hypot(swung[s * 3]!, swung[s * 3 + 1]!, swung[s * 3 + 2]!));
    expect(far).toBeGreaterThan(1.02);
    const rev = reverseSpine(spine, new Float32Array(SPINE_FLOATS));
    expect([rev[0], rev[1], rev[2]]).toEqual([spine[SPINE_SEGMENTS * 3], spine[SPINE_SEGMENTS * 3 + 1], spine[SPINE_SEGMENTS * 3 + 2]]);
    spinePoint(spine, 0.5, p);
    expect(p[0]).toBeCloseTo(spine[18 * 3]!, 9);
  });

  it('hides what is behind the globe from outside and beyond the wall from inside, as globeOcclusion does', () => {
    const eye = 1 / 0.22;
    expect(GHOST).toBe(BEHIND_GHOST);
    // Where the globe's own test is certain (clear of its soft limb), the two agree.
    for (const [x, y, z] of [[0, 0, -1.4], [0, 0, 1.4], [1.5, 0, -0.5], [0.3, 0.2, -2], [-0.2, 0.5, 1.2], [2.2, 0, -3], [0, 0.4, -1.6]] as const) {
      const theirs = globeOcclusion(x, y, z);
      if (theirs === 1 || Math.abs(theirs - BEHIND_GHOST) < 1e-9) expect(sightGain(eye, x, y, z, 1), `${x},${y},${z}`).toBeCloseTo(theirs, 9);
    }
    // From inside: anything in the room is seen, anything past the wall is not.
    expect(sightGain(0.6, 0.2, 0.1, -0.5, 1)).toBe(1);
    expect(sightGain(0.6, 0, 0, -0.99, 1)).toBe(1);
    expect(sightGain(0.6, 0, 0, -1.2, 1)).toBe(GHOST);
    expect(sightGain(0.6, 1.4, 0, 0.3, 1)).toBe(GHOST);
    // And the wall moves with the radius.
    expect(sightGain(0.6, 0, 0, -1.2, 2)).toBe(1);
    // As the eye comes up to the glass it clears: what is WITHIN the globe shows by that much, what is behind it never.
    expect(sightGain(2, 0.1, 0, 0.2, 1, 0)).toBe(GHOST);
    expect(sightGain(2, 0.1, 0, 0.2, 1, 0.5)).toBeCloseTo(GHOST + (1 - GHOST) * 0.5, 9);
    expect(sightGain(2, 0.1, 0, 0.2, 1, 1)).toBe(1);
    expect(sightGain(2, 0.1, 0, -1.6, 1, 1)).toBe(GHOST);
    expect(sightGain(2, 0, 0, 1.5, 1, 0)).toBe(1);
  });
});

describe('trajectories: dashes of whole pixels', () => {
  const line = (pts: [number, number][], light = 1): Polyline => { const p = new Polyline(); for (const [x, y] of pts) p.push(x, y, light, 2, true); return p; };
  const pixels = (b: LineBatch): number => { let n = 0; for (let s = 0; s < b.n; s += 8) n += pixelLength(b.data[s]!, b.data[s + 1]!, b.data[s + 4]!, b.data[s + 5]!); return n; };
  const wholePixels = (b: LineBatch): boolean => { for (let s = 0; s < b.n; s += 8) for (const k of [0, 1, 4, 5]) if (!Number.isInteger(b.data[s + k]!)) return false; return true; };

  it('a dash is exactly as many pixels as asked, across, up, on a slope and round a corner', () => {
    for (const pts of [
      [[0, 0], [40, 0]], [[5, 5], [5, 60]], [[0, 0], [30, 30]], [[0, 0], [37, 11]], [[10, 10], [3, 50]],
      [[0, 0], [4, 1], [7, 4], [8, 9], [8, 20]], [[0, 0], [2, 0], [2, 2], [5, 2], [5, 9]]
    ] as [number, number][][]) {
      for (const want of [1, 3, 8, 11]) {
        const out = new LineBatch(16);
        expect(cutDash(line(pts), 0, pts.length - 1, want, 1, out)).toBe(want);
        expect(pixels(out)).toBe(want);
        expect(wholePixels(out)).toBe(true);
      }
    }
  });

  it('is cut on a pixel of the line itself, with its light and depth read off at the cut', () => {
    const p = new Polyline();
    p.push(0, 0, 1, 2, true);
    p.push(20, 10, 0, 4, true);
    const out = new LineBatch(4);
    cutDash(p, 0, 1, 5, 1, out);
    expect([...out.data.subarray(0, 8)]).toEqual([0, 0, 1, 2, 5, 3, 0.75, 2.5]);
    // Never past the vertex it is told to stop at, and nothing through a point behind the eye.
    const stop = new LineBatch(4);
    expect(cutDash(line([[0, 0], [4, 0], [9, 0], [20, 0]]), 0, 2, 99, 1, stop)).toBe(9);
    const broken = new Polyline();
    broken.push(0, 0, 1, 1, true); broken.push(5, 0, 1, 1, false); broken.push(9, 0, 1, 1, true);
    expect(cutDash(broken, 0, 2, 99, 1, new LineBatch(4))).toBe(0);
  });

  it('dashes belong to the orbit: the same samples carry them wherever the visible stretch begins', () => {
    const circle = (first: number, n: number): Polyline => {
      const p = new Polyline();
      for (let k = 0; k < n; k++) { const a = ((first + k) * 3 * Math.PI) / 180; p.push(Math.round(300 + 200 * Math.cos(a)), Math.round(300 + 120 * Math.sin(a)), 1, 2, true); }
      return p;
    };
    const starts = (first: number, n: number): string[] => {
      const out = new LineBatch(256);
      cutDashes(circle(first, n), first, DASHES.idle, 1, out);
      const s: string[] = [];
      for (let k = 0; k < out.n; k += 8) s.push(`${out.data[k]},${out.data[k + 1]}`);
      return s;
    };
    // The stretch from sample 10 and the stretch from sample 13 share every dash that both contain.
    const a = starts(10, 40), b = starts(13, 37);
    for (const dash of b) expect(a).toContain(dash);
    expect(b.length).toBeGreaterThan(10);
    // Long, short, long, short, by the dash's place on the orbit, not by where the stretch starts.
    const lengths = (first: number): number[] => { const out = new LineBatch(256); const p = line(Array.from({ length: 30 }, (_, k) => [(first + k) * 20, 0] as [number, number])); cutDashes(p, first, DASHES.active, 1, out); const l: number[] = []; for (let k = 0; k < out.n; k += 8) l.push(pixelLength(out.data[k]!, out.data[k + 1]!, out.data[k + 4]!, out.data[k + 5]!)); return l; };
    const { on, alt } = DASHES.active;
    expect(lengths(0).slice(0, 4)).toEqual([on, alt, on, alt]);
    expect(lengths(2).slice(0, 4)).toEqual([alt, on, alt, on]);
    expect(lengths(-4).slice(0, 4)).toEqual([on, alt, on, alt]);
  });

  it('a dash keeps its length while the camera moves: an orbit seen at a hundred sizes and tilts never has a dash of another length', () => {
    const { on, every } = DASHES.idle;
    let whole = 0, closedUp = 0;
    for (let step = 0; step < 100; step++) {
      // The camera dollies in and the orbit tilts: every projected position slides by a fraction of a pixel a step.
      const zoom = 180 + step * 1.37;
      const tilt = 0.25 + step * 0.006;
      const p = new Polyline();
      for (let k = 0; k <= 90; k++) { const a = (k * 3 * Math.PI) / 180; p.push(Math.floor(480 + zoom * Math.cos(a)), Math.floor(270 + zoom * tilt * Math.sin(a)), 1, 2, true); }
      for (let k = 0; k + every <= 90; k += every) {
        const out = new LineBatch(8);
        const drawn = cutDash(p, k, k + every, on, 1, out);
        // What is drawn is what is in the batch, on whole pixels.
        expect(pixels(out)).toBe(drawn);
        for (let s = 0; s < out.n; s += 8) for (const j of [0, 1, 4, 5]) expect(Number.isInteger(out.data[s + j]!)).toBe(true);
        let room = 0;
        for (let j = k; j < k + every; j++) room += pixelLength(p.x[j]!, p.y[j]!, p.x[j + 1]!, p.y[j + 1]!);
        // Nine pixels, always; or, where the lap is seen edge on and the next dash starts sooner, exactly up to it.
        if (room >= on) { expect(drawn).toBe(on); whole++; } else { expect(drawn).toBe(room); closedUp++; }
      }
    }
    expect(whole).toBeGreaterThan(3000);
    expect(closedUp).toBeGreaterThan(0);
  });

  it('a different dash language for each state, a tick straight across the line, and a trail that fades by age', () => {
    const words = Object.values(DASHES).map((d) => `${d.every}:${d.on}:${d.alt}`);
    expect(new Set(words).size).toBe(words.length);
    expect(Object.keys(DASHES).sort()).toEqual(['active', 'departing', 'idle', 'moon', 'returning', 'track']);
    // A dash that starts on a bold point is doubled, one whole pixel across the way it runs.
    const flat = line([[0, 0], [20, 0], [40, 0], [60, 0]]);
    flat.bold[0] = 1;
    const bold = new LineBatch(8);
    cutDashes(flat, 0, DASHES.idle, 1, bold);
    expect(bold.segments).toBe(3);
    expect([...bold.data.subarray(8, 16)].filter((_, k) => k % 4 < 2)).toEqual([0, 1, DASHES.idle.on, 1]);
    const across = new LineBatch(4);
    cutTick(line([[0, 0], [10, 1], [20, 2]]), 1, 4, 2, across);
    expect([...across.data.subarray(0, 8)]).toEqual([10, -3, 2, 2, 10, 6, 2, 2]);
    const up = new LineBatch(4);
    cutTick(line([[0, 0], [1, 10], [2, 20]]), 1, 2, 1, up);
    expect([...up.data.subarray(0, 8)]).toEqual([-1, 10, 1, 2, 4, 10, 1, 2]);
    expect(trailSpan(0)).toBe(TRAIL_OUTSIDE);
    expect(trailSpan(1)).toBe(TRAIL_INSIDE);
    expect(trailFade(1, TRAIL_OUTSIDE, false)).toBe(1);
    expect(trailFade(TRAIL_OUTSIDE + TRAIL_FADE / 2, TRAIL_OUTSIDE, false)).toBeCloseTo(0.5, 9);
    expect(trailFade(TRAIL_OUTSIDE + TRAIL_FADE, TRAIL_OUTSIDE, false)).toBeCloseTo(0, 9);
    // Reduced motion keeps the trail and drops the fade.
    expect(trailFade(TRAIL_OUTSIDE + 0.01, TRAIL_OUTSIDE, true)).toBe(0);
  });
});

describe('engine rules', () => {
  it('names no clock and no timer', () => {
    for (const name of ['workbench-orbits', 'workbench-cards', 'workbench-director']) {
      const src = readFileSync(`packages/shared/${name}.ts`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const banned of ['Date.now', 'performance.', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'new Date']) expect(src, `${name}: ${banned}`).not.toContain(banned);
    }
  });

  it('a frame of orbits allocates nothing', () => {
    const view = createOrbitView();
    view.frame = frameFor(960, 540);
    const ring = new OrbitRing();
    for (let n = 0; n < 8; n++) ring.admit(file(n), 0, { flight: n > 5, verb: 'read' });
    const p = new Float64Array(3);
    const poly = new Polyline(192);
    const out = new LineBatch(4096);
    const spine = new Float32Array(SPINE_FLOATS);
    const loop = (frames: number, from: number): void => {
      for (let f = 0; f < frames; f++) {
        const t = from + f * 16.7;
        ring.advanceTo(t);
        prepareView(view, t, (f % 100) / 100, IDENTITY);
        out.reset();
        for (let i = 0; i < ORBIT_COUNT; i++) {
          poly.reset();
          // As the layer's frame loop calls them (orbit-layer.ts `sample`, `spineFor`): the fractions in the
          // registers, whole numbers and arrays as arguments. A fraction handed to a call that is not inlined
          // is boxed, which is why the layer calls them this way, and why this test does.
          for (let k = 0; k < 90; k++) {
            ORBIT_REG[ORBIT_LAG] = k * 0.05;
            orbitPointR(view, i, p, 0);
            ORBIT_REG[ORBIT_Z] = p[2]!;
            depthGainR(view, i);
            const at = poly.n++;
            poly.x[at] = Math.floor(p[0]! * 200); poly.y[at] = Math.floor(p[1]! * 200); poly.i[at] = ORBIT_REG[ORBIT_GAIN]!; poly.w[at] = 1; poly.ok[at] = 1; poly.bold[at] = 0;
          }
          cutDashes(poly, 0, DASHES.active, 1, out);
          SPINE_IN[0] = 0; SPINE_IN[1] = 0; SPINE_IN[2] = 1; SPINE_IN[3] = p[0]!; SPINE_IN[4] = p[1]!; SPINE_IN[5] = p[2]!; SPINE_IN[6] = 0; SPINE_IN[7] = 0; SPINE_IN[8] = 0;
          SPINE_IN[9] = t; SPINE_IN[10] = i; SPINE_IN[11] = 1; SPINE_IN[12] = 1;
          spineIntoR(spine);
          spinePoint(spine, ring.lifted(i, t), p);
          ring.spineGrow(i, t); ring.presence(i, t); ring.linkGrow(i, t);
        }
      }
    };
    loop(400, 0);
    /*
     * 2026-11-30: the measure was the LEAST of three batches, which a loop that allocates a great deal
     * passes by accident (a collection lands inside a batch and the heap comes out smaller than it went
     * in). It did: in the window these functions were making 70 KB of garbage a frame while this test
     * was green (tools/workbench-probe.mjs combined). It is now the MEDIAN of the sizes of seven moves,
     * as test/workbench-motion.test.ts measures it: a loop that allocates moves the heap in every batch.
     */
    const moves: number[] = [];
    for (let k = 0; k < 7; k++) {
      const before = getHeapStatistics().used_heap_size;
      loop(3000, 10_000 * (k + 1));
      moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
    }
    // 3,000 frames of eight orbits: one boxed number a point would be 34 MB.
    expect(moves.sort((a, b) => a - b)[3]!).toBeLessThan(128 * 1024);
  });

  it('the register forms are the ordinary ones, number for number', () => {
    const view = createOrbitView();
    view.frame = frameFor(960, 540);
    const a = new Float64Array(3), b = new Float64Array(3);
    for (const stage of [0, 0.37, 1]) {
      prepareView(view, 12_345, stage, IDENTITY);
      for (let i = 0; i < ORBIT_COUNT; i++) {
        for (const lag of [0, 0.4, -0.2, 2.9]) {
          orbitPoint(view, i, lag, a);
          ORBIT_REG[ORBIT_LAG] = lag;
          orbitPointR(view, i, b, 0);
          expect([...b]).toEqual([...a]);
          ORBIT_REG[ORBIT_Z] = a[2]!;
          depthGainR(view, i);
          expect(ORBIT_REG[ORBIT_GAIN]).toBe(depthGain(view, i, a[2]!));
        }
      }
    }
    const one = spineInto(0.2, 0.1, -1, 0.3, -0.2, 0.1, 0, 0, 0, 500, 1.7, 1, -0.25, new Float32Array(SPINE_FLOATS));
    SPINE_IN.set([0.2, 0.1, -1, 0.3, -0.2, 0.1, 0, 0, 0, 500, 1.7, 1, -0.25]);
    expect([...spineIntoR(new Float32Array(SPINE_FLOATS))]).toEqual([...one]);
  });
});
