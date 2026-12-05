import { describe, expect, it } from 'vitest';
import { getHeapStatistics } from 'node:v8';
import {
  INK_COUNT, INK_STEP, TRAIL_INKS, TRAIL_INSIDE, TRAIL_LEAST, TRAIL_MOST, TRAIL_OUTSIDE, assignInks, inkOf, satelliteTrail, trailSpan
} from '../packages/shared/workbench-orbits.js';
import { HOLOGRAM_PALETTE } from '../packages/shared/hologram.js';
import { GLOBE_PROGRAMS, LightWriter, MOON_TRACK, TRAIL_DEG, TRAIL_FADE_DEG, fadeFor, pushTrail, trailAlpha, trailDashes } from '../src/renderer/hologram/globe.js';
import { ORBIT_LINE_PROGRAM } from '../src/renderer/hologram/orbit-layer.js';
import { POST_PROGRAM } from '../src/renderer/hologram/post.js';

/*
 * The satellites' trails (2026-12-05, docs/14 § Islands and inks): how long, in which ink, and a
 * planet's whole track. (The land's layer is test/workbench-land.test.ts.)
 */

const DEG = Math.PI / 180;

describe('a trail by how many satellites there are', () => {
  it('is 270 degrees for one to four, shorter for more, never under 40', () => {
    for (const n of [0, 1, 2, 3, 4]) expect(satelliteTrail(n)).toBeCloseTo(270 * DEG, 12);
    expect(satelliteTrail(6)).toBeCloseTo(180 * DEG, 12);
    expect(satelliteTrail(8)).toBeCloseTo(135 * DEG, 12);
    expect(satelliteTrail(12)).toBeCloseTo(90 * DEG, 12);
    expect(satelliteTrail(27)).toBeCloseTo(40 * DEG, 12);
    expect(satelliteTrail(4096)).toBe(TRAIL_LEAST);
    expect(satelliteTrail(Number.NaN)).toBe(TRAIL_MOST);
    expect(satelliteTrail(-3)).toBe(TRAIL_MOST);
  });

  it('never lengthens when one more satellite comes', () => {
    let last = Infinity;
    for (let n = 0; n <= 5000; n++) {
      const s = satelliteTrail(n);
      expect(s).toBeLessThanOrEqual(last);
      expect(s).toBeGreaterThanOrEqual(TRAIL_LEAST);
      expect(s).toBeLessThanOrEqual(TRAIL_MOST);
      last = s;
    }
  });

  it("is the Workbench's span by stage unless the count is shorter", () => {
    expect(trailSpan(0)).toBe(TRAIL_OUTSIDE);
    expect(trailSpan(1)).toBe(TRAIL_INSIDE);
    expect(trailSpan(0, 2)).toBe(TRAIL_OUTSIDE);
    expect(trailSpan(1, 2)).toBe(TRAIL_INSIDE);
    expect(trailSpan(0, 8)).toBeCloseTo(135 * DEG, 12);
    expect(trailSpan(1, 8)).toBeCloseTo(135 * DEG, 12);
  });

  it('globe.ts: whole for `whole`, then a fade as much shorter as the trail is', () => {
    expect(fadeFor(TRAIL_DEG * DEG)).toBeCloseTo(TRAIL_FADE_DEG * DEG, 12);
    expect(fadeFor(135 * DEG)).toBeCloseTo(25 * DEG, 12);
    expect(trailAlpha(100 * DEG, false, 135 * DEG)).toBe(1);
    expect(trailAlpha((135 + 12.5) * DEG, false, 135 * DEG)).toBeCloseTo(0.5, 9);
    expect(trailAlpha(136 * DEG, true, 135 * DEG)).toBe(0);
    // The default is the trail as it was.
    expect(trailAlpha(270 * DEG, false)).toBe(1);
    expect(trailAlpha(295 * DEG, false)).toBeCloseTo(0.5, 9);
  });

  it('globe.ts: a satellite of a crowd draws less of its lap', () => {
    const extent = (whole: number): number => {
      let lo = Infinity, hi = -Infinity;
      trailDashes(40, 0, 2 * DEG, false, (a0, a1) => { lo = Math.min(lo, a0); hi = Math.max(hi, a1); }, whole);
      return hi - lo;
    };
    expect(extent(270 * DEG)).toBeGreaterThan(300 * DEG);
    expect(extent(satelliteTrail(12))).toBeLessThan((90 + 17) * DEG);
    expect(extent(satelliteTrail(12))).toBeGreaterThan(80 * DEG);
    expect(extent(satelliteTrail(40))).toBeLessThan((40 + 8) * DEG);
  });
});

describe("a planet's track", () => {
  it('is its whole lap, less the gap either side of it, from the moment it is born, never fading', () => {
    for (const [now, born] of [[5, 5], [5, 4.9], [40, 0], [-3, 2]] as const) {
      let lo = Infinity, hi = -Infinity, dim = 0;
      const n = trailDashes(now, born, 6 * DEG, false, (a0, a1, alpha) => { lo = Math.min(lo, a0); hi = Math.max(hi, a1); if (alpha < 1) dim++; }, MOON_TRACK);
      expect(n).toBeGreaterThan(40);
      expect(dim).toBe(0);
      expect(hi - lo).toBeGreaterThan(340 * DEG);
      expect(hi - lo).toBeLessThan(347 * DEG);
      // The planet itself is clear: nothing within the gap of it.
      expect(Math.min(Math.abs(now - lo), Math.abs(now - hi))).toBeGreaterThanOrEqual(7 * DEG - 1e-9);
    }
  });

  it('under reduced motion it is the same track', () => {
    let a = 0, b = 0;
    trailDashes(9, 1, 6 * DEG, false, () => { a++; }, MOON_TRACK);
    trailDashes(9, 1, 6 * DEG, true, () => { b++; }, MOON_TRACK);
    expect(a).toBe(b);
  });
});

describe('inks', () => {
  const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

  it('six, three shades each, darkest first: dark purples, blues and pinks, none of them a palette blue', () => {
    expect(TRAIL_INKS.length).toBe(INK_COUNT);
    for (const shades of TRAIL_INKS) {
      expect(shades.length).toBe(3);
      let lum = -1;
      for (const hex of shades) {
        expect(hex).toMatch(/^#[0-9A-F]{6}$/);
        const [r, g, b] = rgb(hex);
        // Purple, blue or pink: never green-led, and dark.
        expect(g).toBeLessThan(b);
        expect(g).toBeLessThan(Math.max(r, b) * 0.6);
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        expect(l).toBeLessThan(0.36 * 255);
        expect(l).toBeGreaterThan(lum);
        lum = l;
        expect((HOLOGRAM_PALETTE as readonly string[]).includes(hex)).toBe(false);
      }
    }
    // Two of each family, by hue: blues 215-250 degrees, purples 250-300, pinks 300-360.
    const hue = ([r, g, b]: [number, number, number]): number => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; const h = mx === r ? 60 * ((g - b) / d) : mx === g ? 120 + 60 * ((b - r) / d) : 240 + 60 * ((r - g) / d); return (h + 360) % 360; };
    const hues = TRAIL_INKS.map((s) => hue(rgb(s[2])));
    expect(hues.filter((h) => h >= 215 && h < 250).length).toBe(2);
    expect(hues.filter((h) => h >= 250 && h < 300).length).toBe(2);
    expect(hues.filter((h) => h >= 300 && h < 360).length).toBe(2);
  });

  it("a satellite's own ink is its id's, the same every time", () => {
    const seen = new Set<number>();
    for (let k = 0; k < 600; k++) {
      const id = `c:/dev/repo/src/file${k}.ts`;
      const ink = inkOf(id);
      expect(ink).toBe(inkOf(id));
      expect(ink).toBeGreaterThanOrEqual(0);
      expect(ink).toBeLessThan(INK_COUNT);
      seen.add(ink);
    }
    expect(seen.size).toBe(INK_COUNT);
  });

  it('neighbours never share one, round a ring too; an empty place has none', () => {
    const out = new Int8Array(64);
    for (let trial = 0; trial < 400; trial++) {
      const ids: (string | null)[] = [];
      const n = 1 + (trial % 40);
      for (let k = 0; k < n; k++) ids.push(trial % 7 === 0 && k % 5 === 2 ? null : `d:/w/${trial}/${k}.md`);
      assignInks(ids, out, true);
      const placed: number[] = [];
      for (let k = 0; k < ids.length; k++) {
        if (!ids[k]) { expect(out[k]).toBe(-1); continue; }
        expect(out[k]).toBeGreaterThanOrEqual(0);
        placed.push(out[k]!);
      }
      for (let k = 1; k < placed.length; k++) expect(placed[k]).not.toBe(placed[k - 1]);
      if (placed.length >= 3) expect(placed[placed.length - 1]).not.toBe(placed[0]);
      for (let k = ids.length; k < out.length; k++) expect(out[k]).toBe(-1);
      // The same list, the same inks.
      const again = new Int8Array(64);
      assignInks(ids, again, true);
      expect([...again]).toEqual([...out]);
    }
  });

  it('assigning them allocates nothing', () => {
    const ids = Array.from({ length: 8 }, (_, k) => `c:/x/slot${k}.ts`);
    const out = new Int8Array(8);
    const loop = (n: number): void => { for (let k = 0; k < n; k++) assignInks(ids, out, true); };
    loop(2000);
    const moves: number[] = [];
    for (let k = 0; k < 7; k++) {
      const before = getHeapStatistics().used_heap_size;
      loop(20_000);
      moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
    }
    expect(moves.sort((a, b) => a - b)[3]!).toBeLessThan(128 * 1024);
  });

  /*
   * The ink's round trip through an RGBA8 target, as the shaders do it: the trail writes red = i and
   * green and blue short of it by i·cos and i·sin of the ink's angle (globe.ts LIGHT_FRAGMENT), the
   * GPU adds what else is there and rounds to 8 bits, and post.ts reads the angle back. Mirrored
   * here, line for line.
   */
  const write = (i: number, ink: number): [number, number, number] => {
    const a = ink * INK_STEP;
    return [i, i * (1 - Math.cos(a)), i * (1 - Math.sin(a))];
  };
  const byte = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255) / 255;
  const read = (r: number, g: number, b: number): number => {
    const dg = Math.max(r - g, 0), db = Math.max(r - b, 0);
    const inked = Math.hypot(dg, db);
    if (!(inked > 0.002 && inked > 0.5 * r)) return -1;
    return Math.min(INK_COUNT - 1, Math.max(0, Math.floor(Math.atan2(db, dg) / INK_STEP + 0.5)));
  };

  it('reads back as the ink it was written in, at every brightness a trail has', () => {
    for (let ink = 0; ink < INK_COUNT; ink++) {
      for (const i of [0.03, 0.05, 0.1, 0.2, 0.46, 0.8, 1]) {
        const [r, g, b] = write(i, ink);
        expect(read(byte(r), byte(g), byte(b))).toBe(ink);
      }
    }
  });

  it('reads back through a dimmer grey line under it; a grey pixel, or an icon, is never an ink', () => {
    for (let ink = 0; ink < INK_COUNT; ink++) {
      const [r, g, b] = write(0.4, ink);
      const grey = 0.1;
      expect(read(byte(r + grey), byte(g + grey), byte(b + grey))).toBe(ink);
    }
    for (const v of [0, 0.01, 0.3, 1]) expect(read(byte(v), byte(v), byte(v))).toBe(-1);
    // The centre's wire is tinted (0.72, 0.96, 1): less red than green and blue reads as no ink.
    expect(read(0.72 * 0.5, 0.96 * 0.5, 0.5)).toBe(-1);
  });

  it('the shaders carry it exactly as mirrored, and post.ts lights it only on the blue palette', () => {
    const step = INK_STEP.toFixed(7);
    expect(GLOBE_PROGRAMS.light.fragment).toContain(`float(vInk - 1) * ${step}`);
    expect(GLOBE_PROGRAMS.light.fragment).toContain('vec4(i, i * (1.0 - cos(a)), i * (1.0 - sin(a)), i)');
    expect(ORBIT_LINE_PROGRAM.fragment).toContain('vec4(i, i * (1.0 - cos(a)), i * (1.0 - sin(a)), i)');
    expect(POST_PROGRAM.fragment).toContain(`atan(db, dg) / ${step} + 0.5`);
    expect(POST_PROGRAM.fragment).toContain('inked > 0.002 && inked > 0.5 * s');
    // Nothing filtered, nothing blended: one entry of a fixed list a pixel.
    expect(POST_PROGRAM.fragment).toContain('uInks[ink * 3 + shade - 1]');
    expect(POST_PROGRAM.fragment).not.toMatch(/\bmix\(uInks|\bmix\(uPalette/);
  });

  it("globe.ts: a dash's position across carries its ink, and reads back whole", () => {
    const out = new LightWriter(64);
    const m = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const proj = { scale: 1, aspect: 1, width: 480, height: 480 };
    for (const ink of [0, 1, 3, 6]) {
      out.reset();
      const n = pushTrail(out, proj, m, [0, 0, 0], 1.4, 0.9, 9, 0, false, 0.46, 1, 1, TRAIL_DEG * DEG, ink);
      expect(n).toBeGreaterThan(0);
      const d = out.view();
      for (let k = 3; k < d.length; k += 4) {
        const e = d[k]!;
        const back = Math.floor((e + 2) / 4);
        expect(back).toBe(ink);
        expect(Math.abs(e - back * 4)).toBeLessThanOrEqual(0.6 + 1e-6);
      }
    }
  });
});
