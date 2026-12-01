import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { Orb, orbDisplacement, type OrbDrive } from '../packages/shared/orb.js';
import { cameraPose, createPose, projectPoint, quatAxisAngleInto, quatMulInto, quatNormalizeInto, quatRotateInto, type CameraPose } from '../packages/shared/workbench-camera.js';
import { LATCH, createLatch, latchStep, type LatchSubject } from '../packages/shared/workbench-latch.js';
import { NAV, NavTurn, bringView, viewOf, type NavStation } from '../packages/shared/workbench-nav.js';
import { NAV_LINE_PROGRAM, NAV_LOOK, NavLayer, WallPoint, type NavFrame } from '../src/renderer/hologram/nav-layer.js';

/**
 * The navigation layer's CPU half (src/renderer/hologram/nav-layer.ts): that a point of the map is
 * put where the globe's shader draws it; that the thread's dashes are an exact number of whole
 * pixels; that every mark is whole pixels and light only; and that a frame leaves nothing behind.
 *
 * The GPU is a stand-in that records what it is handed: what the layer DRAWS is a list of line
 * segments in whole pixels, and that list is the thing to hold. (What those segments look like after
 * the dither is the probe's to show: tools/workbench-probe-nav.mjs.)
 */

const DEG = Math.PI / 180;

interface Seg { x0: number; y0: number; x1: number; y1: number; light: number }

function fakeGl(): { gl: WebGL2RenderingContext; segments: () => Seg[]; draws: () => number } {
  let data: Float32Array | null = null;
  let floats = 0;
  let draws = 0;
  const nothing = (): void => undefined;
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, FLOAT: 7, LINES: 8, BLEND: 9, ONE: 10,
    createShader: () => ({}), shaderSource: nothing, compileShader: nothing, getShaderParameter: () => true, getShaderInfoLog: () => '', deleteShader: nothing,
    createProgram: () => ({}), attachShader: nothing, linkProgram: nothing, getProgramParameter: () => true, getProgramInfoLog: () => '', deleteProgram: nothing,
    getAttribLocation: () => 0, getUniformLocation: () => ({}), createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: nothing, bindBuffer: nothing,
    bufferData: nothing, enableVertexAttribArray: nothing, vertexAttribPointer: nothing, enable: nothing, blendFunc: nothing, useProgram: nothing, uniform2f: nothing,
    deleteBuffer: nothing, deleteVertexArray: nothing,
    bufferSubData(_target: number, _at: number, src: Float32Array, _from: number, n: number): void { data = src; floats = n; },
    drawArrays(_mode: number, _first: number, _count: number): void { draws++; }
  };
  return {
    gl: gl as unknown as WebGL2RenderingContext,
    draws: () => draws,
    segments: () => {
      const out: Seg[] = [];
      for (let i = 0; data && i < floats; i += 6) out.push({ x0: data[i]!, y0: data[i + 1]!, light: data[i + 2]!, x1: data[i + 3]!, y1: data[i + 4]! });
      return out;
    }
  };
}

const STILL: OrbDrive = { t: 0, fineT: 0, amp: 0, turb: 0, fine: 0, twist: 0, bias: 0, pull: 0, rim: 0, rimPower: 2.5 };
const NO_BANDS = [0, 0, 0, 0, 0, 0, 0, 0];

/** A frame of the inside at rest: the eye inside, the globe unturned, the surface still. */
function frameOf(width: number, height: number, over: Partial<NavFrame> = {}): NavFrame {
  const pose = cameraPose(1, 1, width / height, createPose());
  return { width, height, pose, quat: [0, 0, 0, 1], bands: NO_BANDS, rms: 0, orb: STILL, now: 0, ...over };
}

/** The pixels a segment lights: from its first end up to, and not including, its second. */
function lit(seg: Seg): [number, number][] {
  const dx = seg.x1 - seg.x0, dy = seg.y1 - seg.y0;
  const len = Math.max(Math.abs(dx), Math.abs(dy));
  const out: [number, number][] = [];
  for (let t = 0; t < len; t++) out.push([seg.x0 + Math.round((dx * t) / len), seg.y0 + Math.round((dy * t) / len)]);
  return out;
}

/** A place on the equator of the map, `deg` to the right of the middle of the far wall as he sees it from inside. */
const onEquator = (deg: number): [number, number, number] => [-Math.sin(deg * DEG), 0, -Math.cos(deg * DEG)];
const points = (...ps: [number, number, number][]): Float32Array => new Float32Array(ps.flat());

/* ────────────────────────── on the wall as the wall is drawn ────────────────────────── */

describe('WallPoint: the CPU\'s copy of what the globe\'s shader does to a point of the map', () => {
  /** A deterministic spread of numbers in 0..1. */
  const spread = (i: number, k: number): number => { const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  const drives: OrbDrive[] = [
    STILL,
    { ...STILL, t: 3.7, fineT: 11.2, amp: 0.05 },
    { ...STILL, t: 91.4, fineT: 2.2, amp: 0.07, turb: 0.03, fine: 0.012, twist: 1.3, bias: 0.8 },
    { ...STILL, t: 401.9, fineT: 77, amp: 0.04, turb: 0.02, fine: 0.01, twist: 0, bias: -1, pull: 0.11 },
    { ...STILL, t: 4000.5, fineT: 0.4, amp: 0.09, turb: 0.045, fine: 0.02, twist: 2.4, bias: 0.3, pull: 0.05 }
  ];

  it('the orb\'s displacement is orb.ts\'s own, point for point, inside and outside, for every kind of drive', () => {
    const wall = new WallPoint();
    const v = new Float64Array(3);
    let checked = 0;
    for (const drive of drives) {
      for (const enter of [0, 1]) {
        const pose = cameraPose(enter, 1.4, 16 / 9, createPose());
        for (let i = 0; i < 200; i++) {
          const q = quatAxisAngleInto(spread(i, 1) - 0.5, spread(i, 2) - 0.5, spread(i, 3) - 0.5, spread(i, 4) * 6, new Float64Array(4));
          const la = (spread(i, 5) - 0.5) * 178 * DEG, lo = spread(i, 6) * 360 * DEG;
          const d: [number, number, number] = [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
          wall.frame({ pose, quat: q, bands: NO_BANDS, rms: 0, orb: drive, width: 960, height: 540 });
          wall.r[0] = d[0]; wall.r[1] = d[1]; wall.r[2] = d[2];
          wall.fieldR();
          // orb.ts, as world-layer.ts and globe.ts call it: the place as drawn, and that turned by the orientation.
          const n: [number, number, number] = [d[0] * pose.mirror, d[1], d[2]];
          quatRotateInto(q, 0, n[0], n[1], n[2], v);
          expect(wall.r[3]!, `drive ${drives.indexOf(drive)} point ${i}`).toBeCloseTo(1 + orbDisplacement(n, [v[0]!, v[1]!, v[2]!], drive), 12);
          checked++;
        }
      }
    }
    expect(checked).toBe(2000);
  });

  it('a place lands on the pixel the globe draws it on: displaced by the orb, the bands and the loudness, through the camera', () => {
    const wall = new WallPoint();
    const v = new Float64Array(3), w = new Float64Array(3), ndc = new Float64Array(3);
    const bands = [0.1, 0.5, 0.9, 0.7, 0.4, 0.2, 0.1, 0.05];
    let onPicture = 0;
    for (const drive of drives) {
      for (const [width, height, radius] of [[960, 540, 1], [1920, 1080, 2.2], [360, 640, 0.8]] as const) {
        const pose = cameraPose(1, radius, width / height, createPose());
        for (let i = 0; i < 300; i++) {
          const q = quatAxisAngleInto(spread(i, 7) - 0.5, spread(i, 8) - 0.5, spread(i, 9) - 0.5, spread(i, 10) * 6, new Float64Array(4));
          const la = (spread(i, 11) - 0.5) * 178 * DEG, lo = spread(i, 12) * 360 * DEG;
          const d: [number, number, number] = [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
          wall.frame({ pose, quat: q, bands, rms: 0.35, orb: drive, width, height });
          wall.r[0] = d[0]; wall.r[1] = d[1]; wall.r[2] = d[2];
          wall.fieldR();
          const ok = wall.placeR();
          // world-layer.ts `place`, with the library's own functions.
          const n: [number, number, number] = [d[0] * pose.mirror, d[1], d[2]];
          quatRotateInto(q, 0, n[0], n[1], n[2], v);
          const k = 1 + orbDisplacement(n, [v[0]!, v[1]!, v[2]!], drive);
          const bandF = (Math.abs(Math.asin(Math.max(-1, Math.min(1, n[1])))) / (Math.PI / 2)) * 8;
          const b0 = Math.min(7, Math.max(0, Math.floor(bandF))), b1 = Math.min(7, b0 + 1), t = bandF - Math.floor(bandF);
          const h = bands[b0]! * (1 - t) + bands[b1]! * t;
          quatRotateInto(q, 0, n[0] * k * (1 + 0.24 * h), n[1] * k * (1 + 0.16 * 0.35), n[2] * k * (1 + 0.24 * h), w);
          const seen = projectPoint(pose, w[0]! * pose.sphere, w[1]! * pose.sphere, w[2]! * pose.sphere, ndc) && Math.abs(ndc[0]!) <= 1.5 && Math.abs(ndc[1]!) <= 1.5;
          expect(ok, `point ${i}`).toBe(seen);
          if (!ok) continue;
          onPicture++;
          // The same pixel; a point that falls within a millionth of a pixel's edge may floor either way.
          const x = (ndc[0]! * 0.5 + 0.5) * width, y = (ndc[1]! * 0.5 + 0.5) * height;
          if (Math.abs(x - Math.round(x)) > 1e-6) expect(wall.px[0]).toBe(Math.floor(x));
          if (Math.abs(y - Math.round(y)) > 1e-6) expect(wall.px[1]).toBe(Math.floor(y));
        }
      }
    }
    expect(onPicture).toBeGreaterThan(1000);
  });

  it('follows the orb as it lives: the same drive object the globe steps', () => {
    const orb = new Orb('speaking');
    const drive = orb.step({ state: 'speaking', intensity: 0.9, speed: 1.2, wave: 0.4, bass: 0.6, turbulence: 0.5, flicker: 0.4, twistOut: 0.7, rimIn: 0 }, 400);
    const wall = new WallPoint();
    const pose = cameraPose(1, 1, 16 / 9, createPose());
    wall.frame({ pose, quat: [0, 0, 0, 1], bands: NO_BANDS, rms: 0, orb: drive, width: 960, height: 540 });
    wall.r[0] = 0.3; wall.r[1] = 0.2; wall.r[2] = -Math.sqrt(1 - 0.13);
    wall.fieldR();
    expect(wall.r[3]).toBeCloseTo(1 + orbDisplacement([-0.3, 0.2, wall.r[2]!], [-0.3, 0.2, wall.r[2]!], drive), 12);
    expect(Math.abs(wall.r[3]! - 1)).toBeGreaterThan(1e-4);
  });
});

/* ────────────────────────── the thread: exact pixel dashes ────────────────────────── */

describe('the thread: dashes of whole pixels along the wall', () => {
  /** The thread's own strokes: by their light (one leg: the newest, at `threadNear`). */
  const threadOf = (segs: Seg[]): Seg[] => segs.filter((s) => Math.abs(s.light - NAV_LOOK.threadNear) < 1e-6);
  /** The lit columns of row `y`, as runs: [first column, length]. */
  function runs(segs: Seg[], y: number): [number, number][] {
    const cols = [...new Set(segs.flatMap(lit).filter((p) => p[1] === y).map((p) => p[0]))].sort((a, b) => a - b);
    const out: [number, number][] = [];
    for (const c of cols) { const last = out[out.length - 1]; if (last && last[0] + last[1] === c) last[1]++; else out.push([c, 1]); }
    return out;
  }

  it('four on and three off, each dash and each gap an exact number of whole pixels, at any picture size', () => {
    for (const [width, height, k] of [[960, 540, 1], [1920, 1080, 2], [480, 270, 1]] as const) {
      const g = fakeGl();
      const layer = new NavLayer(g.gl);
      // Along the equator, through the middle of the view: a straight row on the picture.
      layer.setThread(points(onEquator(-30), onEquator(30)), 2, true);
      layer.draw(frameOf(width, height));
      const thread = threadOf(g.segments());
      expect(thread.length).toBeGreaterThan(10);
      for (const s of thread) for (const v of [s.x0, s.y0, s.x1, s.y1]) expect(Number.isInteger(v)).toBe(true);
      const row = Math.floor(height / 2);
      // `k` rows thick, and the same on each of them.
      for (let w = 0; w < k; w++) {
        const r = runs(thread, row + w);
        expect(r.length).toBeGreaterThan(8);
        // Every dash but the one cut off by the end of the line is exactly four pixels (times the scale); every gap exactly three.
        for (const [, length] of r.slice(0, -1).slice(1)) expect(length).toBe(NAV_LOOK.dashOn * k);
        for (let i = 1; i < r.length; i++) expect(r[i]![0] - (r[i - 1]![0] + r[i - 1]![1])).toBe(NAV_LOOK.dashOff * k);
        expect(r[0]![1]).toBeLessThanOrEqual(NAV_LOOK.dashOn * k);
      }
      expect(runs(thread, row + k)).toEqual([]);
      expect(runs(thread, row - 1)).toEqual([]);
    }
  });

  it('marches one pixel a step, a twelfth of a second on the simulation\'s clock, away from where he is: the way BACK goes', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    // Oldest first: he came from the left (-30) and is at the right (+30).
    layer.setThread(points(onEquator(-30), onEquator(30)), 2, true);
    const f = frameOf(960, 540);
    const first = (): number => { layer.draw(f); return Math.max(...threadOf(g.segments()).flatMap(lit).map((p) => p[0])); };
    // Where he is, is on the right: the dash that starts there.
    const head = first();
    // No steps: nothing moves (the clock is paused, or the frame was a repeat).
    layer.update(0, false);
    expect(first()).toBe(head);
    // Eleven of the simulation's steps are just over a twelfth of a second: one pixel, toward the left.
    layer.update(11, false);
    expect(first()).toBe(head - 1);
    layer.update(20, false);
    expect(first()).toBe(head - 3);
    // A whole pattern later it is where it began.
    layer.update(10 * (NAV_LOOK.dashOn + NAV_LOOK.dashOff) - 31 + 1, false);
    expect(first()).toBe(head);
  });

  it('under reduced motion it stands still', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    layer.setThread(points(onEquator(-30), onEquator(30)), 2, true);
    const f = frameOf(960, 540);
    layer.draw(f);
    const before = JSON.stringify(g.segments());
    layer.update(47, true);
    layer.draw(f);
    expect(JSON.stringify(g.segments())).toBe(before);
  });

  it('lies on the wall: it bends with the sphere, and moves with the surface when JARVIS speaks', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    // A leg well above the middle: on a sphere seen from inside, not a straight row.
    const a: [number, number, number] = [-Math.sin(-35 * DEG) * Math.cos(25 * DEG), Math.sin(25 * DEG), -Math.cos(-35 * DEG) * Math.cos(25 * DEG)];
    const b: [number, number, number] = [-Math.sin(35 * DEG) * Math.cos(25 * DEG), Math.sin(25 * DEG), -Math.cos(35 * DEG) * Math.cos(25 * DEG)];
    layer.setThread(points(a, b), 2, true);
    layer.draw(frameOf(960, 540));
    const still = threadOf(g.segments()).flatMap(lit);
    const rows = new Set(still.map((p) => p[1]));
    expect(rows.size).toBeGreaterThan(3);
    // The bands push that latitude's wall out and away from him: the whole line moves on the picture, by whole pixels.
    layer.draw(frameOf(960, 540, { bands: [0, 0, 0.8, 0.8, 0.8, 0, 0, 0], rms: 0.5 }));
    const loud = threadOf(g.segments()).flatMap(lit);
    const mean = (ps: [number, number][]): number => ps.reduce((sum, p) => sum + p[1], 0) / ps.length;
    expect(Math.abs(mean(loud) - mean(still))).toBeGreaterThan(2);
  });

  it('stands a small square at each place he has been, dims toward the oldest, and can be put away', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    layer.setThread(points(onEquator(-40), onEquator(-10), onEquator(20)), 3, true);
    layer.draw(frameOf(960, 540));
    const segs = g.segments();
    const stops = segs.filter((s) => Math.abs(s.light - NAV_LOOK.stop) < 1e-6);
    // Three places, each a 3 x 3 block: three rows of three pixels.
    expect(stops.length).toBe(9);
    for (const s of stops) expect(Math.abs(s.x1 - s.x0)).toBe(3);
    const lights = [...new Set(segs.filter((s) => !stops.includes(s)).map((s) => +s.light.toFixed(4)))].sort();
    expect(lights).toEqual([+NAV_LOOK.threadFar.toFixed(4), +NAV_LOOK.threadNear.toFixed(4)]);
    // Off: nothing of it is drawn.
    layer.setThread(points(onEquator(-40), onEquator(-10), onEquator(20)), 3, false);
    layer.draw(frameOf(960, 540));
    expect(layer.segments).toBe(0);
    // One place is no line.
    layer.setThread(points(onEquator(0)), 1, true);
    layer.draw(frameOf(960, 540));
    expect(layer.segments).toBe(0);
  });

  it('a thread that runs behind him is simply not drawn there: no line is thrown across the picture', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    // From the middle of the wall in front, right round to the wall behind his head.
    layer.setThread(points(onEquator(0), onEquator(90), onEquator(175)), 3, true);
    layer.draw(frameOf(960, 540));
    const segs = g.segments();
    expect(segs.length).toBeGreaterThan(5);
    expect(layer.onPicture).toBeLessThan(90);
    for (const s of segs) {
      expect(Math.max(Math.abs(s.x1 - s.x0), Math.abs(s.y1 - s.y0))).toBeLessThanOrEqual(NAV_LOOK.dashOn);
      for (const v of [s.x0, s.x1]) { expect(v).toBeGreaterThan(-960); expect(v).toBeLessThan(2 * 960); }
    }
  });
});

/* ────────────────────────── stations, the latch, a bring ────────────────────────── */

describe('stations, the latch and a bring, as marks of whole pixels', () => {
  const station = (deg: number): NavStation => ({ q: [0, 0, 0, 1], radius: 1, dir: onEquator(deg), path: null, savedAt: 1 });

  it('a station is a diamond with its number; a broken one is dotted, never left out', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    const eight: (NavStation | null)[] = [null, null, station(0), null, null, null, null, null];
    layer.setStations(eight);
    layer.draw(frameOf(960, 540));
    const solid = g.segments();
    for (const s of solid) { expect(s.light).toBeCloseTo(NAV_LOOK.station, 6); for (const v of [s.x0, s.y0, s.x1, s.y1]) expect(Number.isInteger(v)).toBe(true); }
    // The diamond: four sides of six pixels round the middle of the picture.
    const sides = solid.filter((s) => Math.abs(s.x1 - s.x0) === 6 && Math.abs(s.y1 - s.y0) === 6);
    expect(sides.length).toBe(4);
    const outline = sides.flatMap(lit);
    expect(outline.length).toBe(24);
    for (const [x, y] of outline) expect(Math.abs(x - 480) + Math.abs(y - 270)).toBe(6);
    // The digit three, three wide and five tall, to its right: eleven lit pixels.
    const digit = solid.filter((s) => !sides.includes(s)).flatMap(lit);
    expect(digit.length).toBe(11);
    expect(Math.min(...digit.map((p) => p[0]))).toBe(488);
    expect(Math.max(...digit.map((p) => p[0]))).toBe(490);
    expect(Math.max(...digit.map((p) => p[1])) - Math.min(...digit.map((p) => p[1]))).toBe(4);
    // Broken: the same place, the same number, the diamond in single pixels with gaps.
    layer.setStations(eight, [false, false, true]);
    layer.draw(frameOf(960, 540));
    const dotted = g.segments();
    expect(dotted.filter((s) => Math.abs(s.x1 - s.x0) === 6 && Math.abs(s.y1 - s.y0) === 6)).toEqual([]);
    const dots = dotted.filter((s) => Math.abs(s.x1 - s.x0) === 1 && Math.abs(s.y1 - s.y0) === 1);
    expect(dots.length).toBe(8);
    for (const [x, y] of dots.flatMap(lit)) expect(Math.abs(x - 480) + Math.abs(y - 270)).toBeLessThanOrEqual(7);
    expect(dotted.length - dots.length).toBe(solid.length - sides.length);
    // All eight numbers have a shape, and no two the same.
    const shapes = new Set<string>();
    for (let n = 0; n < NAV.stations; n++) {
      const all: (NavStation | null)[] = new Array<NavStation | null>(NAV.stations).fill(null);
      all[n] = station(0);
      layer.setStations(all);
      layer.draw(frameOf(960, 540));
      shapes.add(JSON.stringify(g.segments().filter((s) => !(Math.abs(s.x1 - s.x0) === 6 && Math.abs(s.y1 - s.y0) === 6)).flatMap(lit).sort()));
    }
    expect(shapes.size).toBe(NAV.stations);
  });

  it('the latch: four brackets at full light while it is "this", then a brightness step lost every twelfth of a second', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    const latch = createLatch();
    const file: LatchSubject = { kind: 'place', path: 'c:/dev/skynetos/handoff.md', name: 'handoff.md' };
    layer.setLatch(latch, onEquator(10));
    layer.draw(frameOf(960, 540, { now: 0 }));
    expect(layer.segments).toBe(0);
    latchStep(latch, { type: 'wake', t: 1000, under: file, selected: null });
    layer.draw(frameOf(960, 540, { now: 1016 }));
    const held = g.segments();
    // Four corners, two arms each, five pixels an arm.
    expect(held.length).toBe(8);
    for (const s of held) { expect(s.light).toBeCloseTo(NAV_LOOK.latch, 6); expect(Math.abs(s.x1 - s.x0) + Math.abs(s.y1 - s.y0)).toBe(5); }
    const xs = held.flatMap(lit).map((p) => p[0]), ys = held.flatMap(lit).map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBe(22);
    expect(Math.max(...ys) - Math.min(...ys)).toBe(22);
    // Held through the sentence.
    latchStep(latch, { type: 'heard', t: 3000, text: 'open it' });
    layer.draw(frameOf(960, 540, { now: 3500 }));
    expect(g.segments()[0]!.light).toBeCloseTo(NAV_LOOK.latch, 6);
    // Dealt with: it fades in whole steps, and is gone.
    latchStep(latch, { type: 'done', t: 4000 });
    const lights: number[] = [];
    for (let step = 0; step < LATCH.fadeSteps + 1; step++) {
      layer.draw(frameOf(960, 540, { now: 4000 + step * LATCH.fadeStepMs + 1 }));
      lights.push(layer.segments ? +(g.segments()[0]!.light / NAV_LOOK.latch).toFixed(3) : 0);
    }
    expect(lights).toEqual([0.8, 0.6, 0.4, 0.2, 0, 0]);
    // The selection, not the ray: it already wears its rings, and gets no brackets.
    const chosen = createLatch();
    latchStep(chosen, { type: 'wake', t: 0, under: null, selected: file });
    layer.setLatch(chosen, onEquator(10));
    layer.draw(frameOf(960, 540, { now: 10 }));
    expect(layer.segments).toBe(0);
    // A latched thing with no place on the wall: nothing is drawn for it here.
    const off = createLatch();
    latchStep(off, { type: 'wake', t: 0, under: file, selected: null });
    layer.setLatch(off, null);
    layer.draw(frameOf(960, 540, { now: 10 }));
    expect(layer.segments).toBe(0);
  });

  it('a bring: the way to go and its target while the turn is in flight; the target flashes on arrival, stays a moment, and goes', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    const q = new Float64Array([0, 0, 0, 1]);
    const place = { x: onEquator(40)[0], y: 0, z: onEquator(40)[2], path: 'c:/dev/skynetos/handoff.md' };
    const turn = new NavTurn();
    layer.setTurn(turn);
    layer.draw(frameOf(960, 540, { quat: q }));
    expect(layer.segments).toBe(0);
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), place, -1, true), q, 0);
    layer.draw(frameOf(960, 540, { quat: q }));
    const flying = g.segments();
    const way = flying.filter((s) => Math.abs(s.light - NAV_LOOK.way) < 1e-6);
    const target = flying.filter((s) => Math.abs(s.light - NAV_LOOK.target) < 1e-6);
    expect(way.length).toBeGreaterThan(8);
    expect(target.length).toBe(8);
    // The way starts at the middle of the view and runs to the right, on the middle row, in dashes of four.
    const wayPixels = way.flatMap(lit);
    expect(Math.min(...wayPixels.map((p) => p[0]))).toBe(480);
    expect(new Set(wayPixels.map((p) => p[1]))).toEqual(new Set([270]));
    for (const s of way.slice(0, -1)) expect(Math.abs(s.x1 - s.x0)).toBeLessThanOrEqual(NAV_LOOK.dashOn);
    // The target is where the way ends.
    const tx = target.flatMap(lit).map((p) => p[0]);
    expect((Math.max(...tx) + Math.min(...tx)) / 2).toBeGreaterThan(Math.max(...wayPixels.map((p) => p[0])) - 16);
    // In flight: turn the globe as the arcball would, and the target comes to the middle.
    while (turn.active) { if (turn.step(1000 / 60, q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); } }
    layer.draw(frameOf(960, 540, { quat: q }));
    const arrived = g.segments();
    // Arrived: no way left to go; the target alone, at its brightest, round the middle of the view.
    expect(arrived.length).toBe(8);
    for (const s of arrived) expect(s.light).toBeCloseTo(NAV_LOOK.flash, 6);
    const ax = arrived.flatMap(lit).map((p) => p[0]);
    expect(Math.abs((Math.max(...ax) + Math.min(...ax)) / 2 - 480)).toBeLessThanOrEqual(1);
    turn.step(NAV.flashMs + 1, q, 0, false);
    layer.draw(frameOf(960, 540, { quat: q }));
    expect(g.segments()[0]!.light).toBeCloseTo(NAV_LOOK.target, 6);
    turn.step(NAV.settleMs, q, 0, false);
    layer.draw(frameOf(960, 540, { quat: q }));
    expect(layer.segments).toBe(0);
    // A hand took the globe: the mark goes with the turn.
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), { ...place, x: onEquator(-60)[0], z: onEquator(-60)[2] }, -1, true), q, 0);
    turn.step(16, q, 0, true);
    layer.draw(frameOf(960, 540, { quat: q }));
    expect(layer.segments).toBe(0);
  });

  it('belongs to the inside: outside nothing is drawn, on the way in it arrives with the wall, and switched off it costs a return', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    layer.setThread(points(onEquator(-30), onEquator(30)), 2, true);
    layer.setStations([station(0)]);
    const outside: CameraPose = cameraPose(0, 1, 16 / 9, createPose());
    layer.draw(frameOf(960, 540, { pose: outside }));
    expect(layer.segments).toBe(0);
    expect(g.draws()).toBe(0);
    // Mid-flight, the eye at the surface: there, and dimmer than at rest.
    const mid = cameraPose(0.85, 1, 16 / 9, createPose());
    expect(mid.insideMix).toBeGreaterThan(0.01);
    expect(mid.insideMix).toBeLessThan(1);
    layer.draw(frameOf(960, 540, { pose: mid }));
    expect(layer.segments).toBeGreaterThan(0);
    expect(Math.max(...g.segments().map((s) => s.light))).toBeLessThan(NAV_LOOK.station);
    layer.enabled = false;
    layer.draw(frameOf(960, 540));
    expect(layer.segments).toBe(0);
  });
});

/* ────────────────────────── house rules ────────────────────────── */

describe('house rules', () => {
  it('the shader is light at pixel centres and nothing else: no texture, no filter, no colour', () => {
    expect(NAV_LINE_PROGRAM.vertex).toContain('gl_Position = vec4((aV.xy + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);');
    expect(NAV_LINE_PROGRAM.fragment).toContain('o = vec4(vI, vI, vI, vI);');
    for (const banned of ['texture(', 'texelFetch', 'smoothstep(', 'mix(', 'blur', 'dFdx', 'fwidth', 'discard']) expect(NAV_LINE_PROGRAM.vertex + NAV_LINE_PROGRAM.fragment, banned).not.toContain(banned);
    for (const u of NAV_LINE_PROGRAM.uniforms) expect(NAV_LINE_PROGRAM.vertex + NAV_LINE_PROGRAM.fragment, u).toMatch(new RegExp(`uniform \\w+ ${u};`));
  });

  it('reads no clock, no disk and no bridge: it draws what it is handed', () => {
    const src = readFileSync(join(__dirname, '../src/renderer/hologram/nav-layer.ts'), 'utf8');
    expect(src).not.toMatch(/window\.skynet|ipcRenderer|readdir|readFile|fetch\(|require\(|localStorage|readPixels|getContext\(|Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame/);
    // The dash lengths are the rules': four on and three off for a way to go, one on and two off for a doubt.
    expect([NAV_LOOK.dashOn, NAV_LOOK.dashOff, NAV_LOOK.dotOn, NAV_LOOK.dotOff]).toEqual([4, 3, 1, 2]);
  });

  it('a frame with everything on allocates nothing: a long thread, eight stations, a latch held and a turn in flight', () => {
    const g = fakeGl();
    const layer = new NavLayer(g.gl);
    // Seventeen places round the wall: the longest thread there can be.
    const places: [number, number, number][] = [];
    for (let i = 0; i < NAV.threadMax + 1; i++) {
      const la = Math.sin(i * 1.3) * 50 * DEG, lo = i * 47 * DEG;
      places.push([Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)]);
    }
    layer.setThread(points(...places), places.length, true);
    layer.setStations(places.slice(0, 8).map((dir) => ({ q: [0, 0, 0, 1], radius: 1, dir, path: null, savedAt: 1 })), [false, true]);
    const latch = createLatch();
    latchStep(latch, { type: 'wake', t: 0, under: { kind: 'place', path: 'c:/dev/skynetos/handoff.md', name: 'handoff.md' }, selected: null });
    layer.setLatch(latch, onEquator(12));
    const q = quatAxisAngleInto(0.2, 1, 0.1, 0.4, new Float64Array(4));
    const turn = new NavTurn();
    const to = bringView(viewOf(q, 0, -1, true, 1), { x: places[5]![0], y: places[5]![1], z: places[5]![2], path: 'c:/dev/skynetos/handoff.md' }, -1, true);
    turn.begin(to, q, 0);
    layer.setTurn(turn);
    // The orb as it is while JARVIS speaks: every term of its displacement at work. (Stepped before the count: the
    // orb's own step is the globe's to pay for, and this measure is fine enough to see it.)
    const orb = new Orb('speaking');
    for (let i = 0; i < 40; i++) orb.step({ state: 'speaking', intensity: 0.8, speed: 1.2, wave: 0.3, bass: 0.5, turbulence: 0.4, flicker: 0.3, twistOut: 0.6, rimIn: 0.1 }, 16);
    expect(orb.drive.amp * orb.drive.turb * orb.drive.fine * orb.drive.twist * orb.drive.pull).not.toBe(0);
    const f = frameOf(1920, 1080, { quat: q, bands: [0.1, 0.4, 0.8, 0.6, 0.3, 0.2, 0.1, 0], rms: 0.4, orb: orb.drive });
    const spin = quatAxisAngleInto(0.1, 1, 0.05, 0.004, new Float64Array(4));
    let most = 0;
    const body = (): void => {
      // The globe turning and the dashes marching: what changes from one frame to the next.
      quatMulInto(spin, 0, q, 0, q, 0);
      quatNormalizeInto(q, 0);
      layer.update(2, false);
      layer.draw(f);
      if (layer.segments > most) most = layer.segments;
    };
    for (let i = 0; i < 6000; i++) body();
    const moves: number[] = [];
    for (let batch = 0; batch < 7; batch++) {
      const before = getHeapStatistics().used_heap_size;
      for (let i = 0; i < 3000; i++) body();
      moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
    }
    expect(turn.active).toBe(true);
    expect(most).toBeGreaterThan(100);
    // Three thousand frames: one 16-byte number a frame would be 48 KB a batch.
    expect(moves.sort((a, b) => a - b)[3]!).toBeLessThan(16 * 1024);
  });
});
