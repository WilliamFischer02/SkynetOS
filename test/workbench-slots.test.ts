import { describe, expect, it } from 'vitest';
import { coordFor } from '../packages/shared/globe-atlas.js';
import {
  SlotTable, WORLD_SLOTS, buildSlotGraph, convexHull, countryOf, fibonacciLattice, isSlotFile, nearestSlot, placeName, placeOf, slotAt, slotGraph,
  snapshotOf, type LegacyPin, type SlotGraph
} from '../packages/shared/workbench-slots.js';

/**
 * One slot per file (docs/14-WORKBENCH.md § The world). The lattice must be even, the graph a true
 * triangulation of the sphere, every cell a closed polygon; a path's slot must be its own and its
 * for good; a folder must be one patch; and when the globe is full the right file must go.
 */

const DEG = Math.PI / 180;
const dot = (g: SlotGraph, a: number, b: number): number => g.xyz[a * 3]! * g.xyz[b * 3]! + g.xyz[a * 3 + 1]! * g.xyz[b * 3 + 1]! + g.xyz[a * 3 + 2]! * g.xyz[b * 3 + 2]!;
const neighbours = (g: SlotGraph, i: number): number[] => [...g.nbr.subarray(g.nbrStart[i]!, g.nbrStart[i + 1]!)];

/** The slots of `set` reachable from its first member through neighbours also in `set`. */
function connected(g: SlotGraph, set: Set<number>): number {
  const [first] = set;
  if (first === undefined) return 0;
  const seen = new Set<number>([first]);
  const queue = [first];
  while (queue.length) {
    const s = queue.pop()!;
    for (const j of neighbours(g, s)) if (set.has(j) && !seen.has(j)) { seen.add(j); queue.push(j); }
  }
  return seen.size;
}

/** The size of the largest connected piece of `set`. */
function largestPiece(g: SlotGraph, set: Set<number>): number {
  const left = new Set(set);
  let best = 0;
  while (left.size) {
    const size = connected(g, left);
    const [first] = left;
    const seen = new Set<number>([first!]);
    const queue = [first!];
    while (queue.length) {
      const s = queue.pop()!;
      for (const j of neighbours(g, s)) if (left.has(j) && !seen.has(j)) { seen.add(j); queue.push(j); }
    }
    for (const s of seen) left.delete(s);
    best = Math.max(best, size);
  }
  return best;
}

describe('the lattice: N equal-area slots on a Fibonacci spiral', () => {
  it('puts every point on the unit sphere, evenly, with none on a pole', () => {
    const n = WORLD_SLOTS;
    const p = fibonacciLattice(n);
    let north = 0;
    const bands = new Array<number>(16).fill(0);
    for (let i = 0; i < n; i++) {
      const x = p[i * 3]!, y = p[i * 3 + 1]!, z = p[i * 3 + 2]!;
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 12);
      expect(Math.abs(y)).toBeLessThan(1);
      if (y > 0) north++;
      // Equal area: equal steps of y hold equal numbers of points.
      bands[Math.min(15, Math.floor(((1 - y) / 2) * 16))]!++;
    }
    expect(north).toBe(n / 2);
    for (const count of bands) expect(count).toBe(n / 16);
  });

  it('has no polar crowding: the nearest neighbour is about the same distance everywhere', () => {
    const g = slotGraph();
    let min = Infinity, max = 0;
    for (let i = 0; i < g.n; i++) {
      let nearest = Infinity;
      for (const j of neighbours(g, i)) nearest = Math.min(nearest, Math.acos(Math.min(1, dot(g, i, j))));
      min = Math.min(min, nearest);
      max = Math.max(max, nearest);
    }
    // About 3.4 degrees between neighbours; the old grid's cells shrank to a sixth of their width at 80 degrees.
    expect(g.pitch / DEG).toBeGreaterThan(3.3);
    expect(g.pitch / DEG).toBeLessThan(3.5);
    expect(min / g.pitch).toBeGreaterThan(0.72);
    expect(max / g.pitch).toBeLessThan(1.05);
  });
});

describe('the graph: a spherical Delaunay triangulation, built once', () => {
  it.each([12, 64, 257, 1024, WORLD_SLOTS])('is a closed triangulation of the sphere for %i slots', (n) => {
    const g = buildSlotGraph(n);
    const faces = g.tris.length / 3;
    // Euler: V - E + F = 2 with every face a triangle.
    expect(faces).toBe(2 * n - 4);
    expect(g.nbr.length).toBe(6 * n - 12);
    expect(g.voronoi.length).toBe(faces * 3);
    const edges = new Set<number>();
    const wrong = { few: 0, repeated: 0, self: 0, order: 0, oneWay: 0 };
    let most = 0;
    for (let i = 0; i < n; i++) {
      const ns = neighbours(g, i);
      most = Math.max(most, ns.length);
      if (ns.length < 3) wrong.few++;
      if (new Set(ns).size !== ns.length) wrong.repeated++;
      if (ns.includes(i)) wrong.self++;
      // It starts at the lowest, so the same build always gives the same order.
      if (ns[0] !== Math.min(...ns)) wrong.order++;
      for (const j of ns) { edges.add(i * n + j); if (!neighbours(g, j).includes(i)) wrong.oneWay++; }
    }
    expect(wrong).toEqual({ few: 0, repeated: 0, self: 0, order: 0, oneWay: 0 });
    expect(edges.size).toBe(6 * n - 12);
    // Six neighbours on average, and never a spider.
    expect(most).toBeLessThanOrEqual(9);
  });

  it('is Delaunay: no slot lies inside the circle through any triangle', () => {
    for (const n of [1024, WORLD_SLOTS]) {
      const g = slotGraph(n);
      let inside = 0;
      for (let f = 0; f < g.tris.length / 3; f++) {
        const a = g.tris[f * 3]!;
        const cx = g.voronoi[f * 3]!, cy = g.voronoi[f * 3 + 1]!, cz = g.voronoi[f * 3 + 2]!;
        const radius = cx * g.xyz[a * 3]! + cy * g.xyz[a * 3 + 1]! + cz * g.xyz[a * 3 + 2]!;
        for (let i = 0; i < g.n; i++) if (cx * g.xyz[i * 3]! + cy * g.xyz[i * 3 + 1]! + cz * g.xyz[i * 3 + 2]! > radius + 1e-6) inside++;
      }
      expect(inside, `${n} slots`).toBe(0);
    }
  });

  it('gives every slot a cell: its corners in order, each as far from it as from the two neighbours it lies between', () => {
    const g = slotGraph();
    let area = 0;
    const wrong = { triangle: 0, length: 0, distance: 0, winding: 0 };
    for (let i = 0; i < g.n; i++) {
      const start = g.nbrStart[i]!, end = g.nbrStart[i + 1]!;
      for (let k = start; k < end; k++) {
        const j = g.nbr[k]!;
        const jNext = g.nbr[k + 1 < end ? k + 1 : start]!;
        const c = g.corner[k]!;
        const tri = [g.tris[c * 3]!, g.tris[c * 3 + 1]!, g.tris[c * 3 + 2]!];
        if (!tri.includes(i) || !tri.includes(j) || !tri.includes(jNext)) wrong.triangle++;
        const vx = g.voronoi[c * 3]!, vy = g.voronoi[c * 3 + 1]!, vz = g.voronoi[c * 3 + 2]!;
        if (Math.abs(Math.hypot(vx, vy, vz) - 1) > 1e-5) wrong.length++;
        const to = (s: number): number => vx * g.xyz[s * 3]! + vy * g.xyz[s * 3 + 1]! + vz * g.xyz[s * 3 + 2]!;
        if (Math.abs(to(j) - to(i)) > 1e-5 || Math.abs(to(jNext) - to(i)) > 1e-5) wrong.distance++;
        // The cell's area, as a fan of flat triangles: together the cells cover the sphere.
        const c1 = g.corner[k + 1 < end ? k + 1 : start]!;
        const ax = vx - g.xyz[i * 3]!, ay = vy - g.xyz[i * 3 + 1]!, az = vz - g.xyz[i * 3 + 2]!;
        const bx = g.voronoi[c1 * 3]! - g.xyz[i * 3]!, by = g.voronoi[c1 * 3 + 1]! - g.xyz[i * 3 + 1]!, bz = g.voronoi[c1 * 3 + 2]! - g.xyz[i * 3 + 2]!;
        const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        // Anticlockwise from outside: the fan's normal points out along the slot.
        if (nx * g.xyz[i * 3]! + ny * g.xyz[i * 3 + 1]! + nz * g.xyz[i * 3 + 2]! <= 0) wrong.winding++;
        area += Math.hypot(nx, ny, nz) / 2;
      }
    }
    expect(wrong).toEqual({ triangle: 0, length: 0, distance: 0, winding: 0 });
    expect(area / (4 * Math.PI)).toBeGreaterThan(0.995);
    expect(area / (4 * Math.PI)).toBeLessThan(1.001);
  });

  it('is built once: the same object the second time, and quickly the first', () => {
    const t0 = performance.now();
    const g = buildSlotGraph(WORLD_SLOTS);
    const ms = performance.now() - t0;
    expect(g.n).toBe(4096);
    // Generous: it is a few tens of ms on this desk, and it runs once.
    expect(ms).toBeLessThan(1500);
    expect(slotGraph()).toBe(slotGraph());
    expect(slotGraph(64)).toBe(slotGraph(64));
    expect(slotGraph(64)).not.toBe(slotGraph());
    expect(() => buildSlotGraph(4)).toThrow(/12 TO 65,535/);
    expect(() => convexHull(new Float64Array(9), 3)).toThrow(/FOUR POINTS/);
  });

  it('finds the slot nearest any direction by walking downhill, from any start', () => {
    const g = slotGraph();
    let seed = 7;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let t = 0; t < 300; t++) {
      const y = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - y * y);
      const x = r * Math.sin(a), z = r * Math.cos(a);
      let best = -1, bestDot = -2;
      for (let i = 0; i < g.n; i++) { const d = x * g.xyz[i * 3]! + y * g.xyz[i * 3 + 1]! + z * g.xyz[i * 3 + 2]!; if (d > bestDot) { bestDot = d; best = i; } }
      expect(nearestSlot(g, x, y, z)).toBe(best);
      expect(nearestSlot(g, x * 3, y * 3, z * 3, Math.floor(rnd() * g.n))).toBe(best);
    }
    // A slot's own coordinate is that slot.
    for (const i of [0, 1, 777, 2048, 4095]) expect(slotAt(g, g.lat[i]!, g.lon[i]!)).toBe(i);
  });
});

describe('where a path belongs', () => {
  const known = { roots: ['C:/dev/SkynetOS', 'c:/dev/skynetos/gesture-daemon'], containers: ['C:/dev'] };

  it.each([
    ['C:/dev/SkynetOS/src/main/ipc.ts', 'c:/dev/skynetos', 'c:/dev/skynetos/src', 'c:/dev/skynetos/src/main'],
    ['C:\\dev\\SkynetOS\\handoff.md', 'c:/dev/skynetos', 'c:/dev/skynetos', 'c:/dev/skynetos'],
    ['C:/dev/SkynetOS', 'c:/dev/skynetos', 'c:/dev/skynetos', 'c:/dev/skynetos'],
    // The deepest root wins: a repo inside a repo is its own country.
    ['C:/dev/SkynetOS/gesture-daemon/src/main.py', 'c:/dev/skynetos/gesture-daemon', 'c:/dev/skynetos/gesture-daemon/src', 'c:/dev/skynetos/gesture-daemon/src'],
    // A child of a container, with no root known for it.
    ['C:/dev/TheStalker/build/libs/x.jar', 'c:/dev/thestalker', 'c:/dev/thestalker/build', 'c:/dev/thestalker/build/libs'],
    ['C:/dev/notes.txt', 'c:/dev', 'c:/dev', 'c:/dev'],
    // The profile: its first-level folders are countries; what lies in the profile is the profile's.
    ['C:/Users/wills/Documents/taxes/2026.pdf', 'c:/users/wills/documents', 'c:/users/wills/documents/taxes', 'c:/users/wills/documents/taxes'],
    ['C:/Users/wills/.gitconfig', 'c:/users/wills', 'c:/users/wills', 'c:/users/wills'],
    // Elsewhere: the drive's first-level folder; a file in the drive's root is the drive's.
    ['Z:/01_PROJECTS/Film/edit.drp', 'z:/01_projects', 'z:/01_projects/film', 'z:/01_projects/film'],
    ['C:/Windows/System32/drivers/etc/hosts', 'c:/windows', 'c:/windows/system32', 'c:/windows/system32/drivers/etc'],
    ['C:/pagefile.sys', 'c:', 'c:', 'c:'],
    ['C:/', 'c:', 'c:', 'c:'],
    ['//nas/share/films/a.mkv', '//nas/share/films', '//nas/share/films', '//nas/share/films']
  ])('%s is in %s, province %s', (path, country, province, dir) => {
    expect(countryOf(path, known)).toBe(country);
    expect(placeOf(path, known)).toMatchObject({ country, province, dir });
  });

  it('with nothing known, a repo is still found by where it sits, one level less finely', () => {
    expect(countryOf('C:/dev/SkynetOS/src/main/ipc.ts')).toBe('c:/dev');
    expect(placeOf('C:/dev/SkynetOS/src/main/ipc.ts').province).toBe('c:/dev/skynetos');
  });

  it('names a place as it is engraved, and puts neighbours in one continent', () => {
    expect(placeName('c:/dev/skynetos')).toBe('SKYNETOS');
    expect(placeName('C:/')).toBe('C:');
    expect(placeOf('C:/dev/SkynetOS/a.ts', known).continent).toBe('c:/dev');
    expect(placeOf('C:/dev/TheStalker/a.java', known).continent).toBe('c:/dev');
    expect(placeOf('C:/pagefile.sys', known).continent).toBe('#drives');
  });
});

describe('the table: one slot, one file, for good', () => {
  const known = { containers: ['c:/dev'] };

  it('gives every path a slot of its own, however it is spelled, and the same one every time', () => {
    const t = new SlotTable(slotGraph(256), known);
    const a = t.claim('C:\\dev\\SkynetOS\\handoff.md', 1000);
    expect(a.created).toBe(true);
    expect(a.evicted).toBeNull();
    const again = t.claim('c:/dev/skynetos/handoff.md/', 2000);
    expect(again.created).toBe(false);
    expect(again.record).toBe(a.record);
    expect(again.record).toMatchObject({ path: 'c:/dev/skynetos/handoff.md', firstSeen: 1000, lastUsed: 2000, useCount: 2 });
    const taken = new Set<number>([a.record.slot]);
    for (let i = 0; i < 200; i++) {
      const r = t.claim(`C:/dev/p${i % 9}/src/f${i}.ts`, 3000 + i).record;
      expect(taken.has(r.slot)).toBe(false);
      taken.add(r.slot);
      expect(t.owner[r.slot]).toBe(r);
    }
    expect(t.size).toBe(201);
    expect(t.get('C:/dev/p3/src/f3.ts')?.slot).toBe(t.claim('c:/dev/p3/src/f3.ts', 9000).record.slot);
  });

  it('one access is one use, however many times it is reported', () => {
    const t = new SlotTable(slotGraph(64));
    t.claim('C:/a/b.ts', 100);
    t.claim('C:/a/b.ts', 100);
    expect(t.touch('C:/a/b.ts', 100)).toBe(true);
    expect(t.get('c:/a/b.ts')).toMatchObject({ useCount: 1, lastUsed: 100 });
    t.touch('C:/a/b.ts', 250);
    expect(t.get('c:/a/b.ts')).toMatchObject({ useCount: 2, lastUsed: 250 });
    // An older report never moves the date back.
    t.touch('C:/a/b.ts', 50);
    expect(t.get('c:/a/b.ts')).toMatchObject({ useCount: 2, lastUsed: 250 });
    expect(t.touch('C:/a/never.ts', 1)).toBe(false);
  });

  it('a folder is one patch, a repo is one country, and a sub-folder is a province inside it', () => {
    const g = slotGraph();
    const t = new SlotTable(g, known);
    const repos = ['SkynetOS', 'TheStalker', 'MagicTrainer', 'WochIt'];
    const dirs = ['', 'src/', 'src/main/', 'src/main/services/', 'src/renderer/', 'test/', 'docs/', 'packages/shared/'];
    // Interleaved, as real work is: no repo is filled before the next begins.
    for (let i = 0; i < 1600; i++) t.claim(`C:/dev/${repos[i % 4]}/${dirs[Math.floor(i / 4) % dirs.length]}f${i}.ts`, i);
    const byCountry = new Map<string, Set<number>>();
    const byProvince = new Map<string, Set<number>>();
    for (const r of t.records()) {
      const place = placeOf(r.path, known);
      for (const [map, key] of [[byCountry, place.country], [byProvince, place.province]] as const) {
        if (!map.has(key)) map.set(key, new Set());
        map.get(key)!.add(r.slot);
      }
    }
    expect(byCountry.size).toBe(4);
    for (const [name, slots] of byCountry) {
      expect(slots.size, name).toBe(400);
      expect(connected(g, slots), name).toBe(400);
    }
    // Provinces (the root's own files, src, test, docs, packages) are wedges from the capital to the
    // country's edge. Each is one patch, or one patch and the few slots it took by the capital before
    // its wedge began: what is not in a province's largest piece is a few slots, never a second half.
    expect(byProvince.size).toBe(20);
    let whole = 0, stray = 0;
    for (const [name, slots] of byProvince) {
      const main = largestPiece(g, slots);
      if (main === slots.size) whole++;
      stray += slots.size - main;
      expect(main / slots.size, name).toBeGreaterThan(0.75);
    }
    expect(whole).toBeGreaterThanOrEqual(10);
    expect(stray / 1600).toBeLessThan(0.04);
    // Countries of one continent sit together. These four hold 39 % of the globe between them, which
    // as one round cap would reach 77 degrees from its middle: no two centres are further apart than that cap is wide.
    const centre = (slots: Set<number>): [number, number, number] => {
      let x = 0, y = 0, z = 0;
      for (const s of slots) { x += g.xyz[s * 3]!; y += g.xyz[s * 3 + 1]!; z += g.xyz[s * 3 + 2]!; }
      const l = Math.hypot(x, y, z);
      return [x / l, y / l, z / l];
    };
    const centres = [...byCountry.values()].map(centre);
    for (const a of centres) for (const b of centres) expect(Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / DEG).toBeLessThan(120);
  });

  it('a new country starts with room round it, near the middle of its continent', () => {
    const g = slotGraph();
    const t = new SlotTable(g, known);
    const first = t.claim('C:/dev/A/a.ts', 1).record.slot;
    expect(first).toBe(t.continentSlot('c:/dev'));
    const second = t.claim('C:/dev/B/b.ts', 2).record.slot;
    const apart = Math.acos(dot(g, first, second)) / g.pitch;
    expect(apart).toBeGreaterThan(3.5);
    expect(apart).toBeLessThan(9);
    // Another continent is centred somewhere of its own.
    const other = t.claim('Z:/01_PROJECTS/x.drp', 3).record.slot;
    expect(other).toBe(t.continentSlot('z:'));
  });

  it('is the same map for the same history', () => {
    const run = (): string => {
      const t = new SlotTable(slotGraph(512), known);
      for (let i = 0; i < 300; i++) t.claim(`C:/dev/r${i % 5}/d${i % 3}/f${i}.md`, i);
      return JSON.stringify(t.toFile());
    };
    expect(run()).toBe(run());
  });
});

describe('when the globe is full', () => {
  const fill = (n: number): SlotTable => {
    const t = new SlotTable(slotGraph(n), { containers: ['c:/dev'] });
    for (let i = 0; i < n; i++) t.claim(`C:/dev/r${i % 3}/f${i}.ts`, 1000 + i);
    return t;
  };

  it('holds exactly N files, and the least recently used gives up its slot to the next', () => {
    const t = fill(64);
    expect(t.full).toBe(true);
    expect(t.size).toBe(64);
    // Everything but file 5 is used again; file 5 is now the oldest use.
    for (let i = 0; i < 64; i++) if (i !== 5) t.touch(`C:/dev/r${i % 3}/f${i}.ts`, 5000 + i);
    const victim = t.get('C:/dev/r2/f5.ts')!;
    const r = t.claim('C:/dev/new/arrival.ts', 9000);
    expect(r.created).toBe(true);
    expect(r.evicted).toBe(victim);
    // The new one takes exactly the freed slot: nothing else moves.
    expect(r.record.slot).toBe(victim.slot);
    expect(t.get('C:/dev/r2/f5.ts')).toBeUndefined();
    expect(t.size).toBe(64);
    for (let i = 0; i < 64; i++) if (i !== 5) expect(t.get(`C:/dev/r${i % 3}/f${i}.ts`)).toBeDefined();
  });

  it('breaks a tie on when by how often: the less used goes first', () => {
    const t = new SlotTable(slotGraph(12));
    for (let i = 0; i < 12; i++) t.claim(`C:/x/f${i}.ts`, 100);
    // Same last use for all; all but f7 have been used twice.
    for (let i = 0; i < 12; i++) if (i !== 7) { t.touch(`C:/x/f${i}.ts`, 200); }
    t.touch('C:/x/f7.ts', 200);
    for (let i = 0; i < 12; i++) if (i !== 7) { t.touch(`C:/x/f${i}.ts`, 300); }
    t.touch('C:/x/f7.ts', 300);
    // Now equal again; give everyone but f3 one more use at the same instant as f3's last.
    expect(t.leastUsed()?.useCount).toBe(3);
    const before = new Map([...t.records()].map((r) => [r.path, r.lastUsed]));
    expect(new Set(before.values()).size).toBe(1);
    t.get('C:/x/f3.ts')!.useCount = 1;
    expect(t.leastUsed()?.path).toBe('c:/x/f3.ts');
    expect(t.claim('C:/x/late.ts', 300).evicted?.path).toBe('c:/x/f3.ts');
  });

  it('a file that was just placed is not the next to go', () => {
    const t = fill(64);
    const a = t.claim('C:/dev/new/a.ts', 9000);
    const b = t.claim('C:/dev/new/b.ts', 9001);
    expect(b.evicted?.path).not.toBe(a.record.path);
    expect(t.get('C:/dev/new/a.ts')).toBeDefined();
    // A hundred arrivals: the table never grows and never loses the newest.
    for (let i = 0; i < 100; i++) t.claim(`C:/dev/wave/f${i}.ts`, 10_000 + i);
    expect(t.size).toBe(64);
    for (let i = 36; i < 100; i++) expect(t.get(`C:/dev/wave/f${i}.ts`)).toBeDefined();
    expect(t.release('C:/dev/wave/f99.ts')?.path).toBe('c:/dev/wave/f99.ts');
    expect(t.size).toBe(63);
    expect(t.release('C:/dev/wave/f99.ts')).toBeNull();
  });
});

describe('the old atlas, brought over once', () => {
  const g = slotGraph();
  const pins = (count: number): Record<string, LegacyPin> => {
    const out: Record<string, LegacyPin> = {};
    for (let i = 0; i < count; i++) {
      const path = `c:/dev/project-${i % 23}/src/file-${i}.ts`;
      out[path] = { ...coordFor(path), firstSeen: 1_700_000_000_000 + i * 1000 };
    }
    return out;
  };

  it('moves each pin to the free slot nearest where it was, and no two share one', () => {
    const t = new SlotTable(g);
    const old = pins(900);
    const report = t.migrate(old);
    expect(report).toMatchObject({ placed: 900, dropped: 0 });
    expect(t.size).toBe(900);
    // Thirty-nine siblings shared each 5 degree cell of the old grid; each now has a slot of its own,
    // so a folder spreads into a patch about six slots across, centred where its cell was.
    expect(report.meanMoveDeg).toBeLessThan(10);
    expect(report.maxMoveDeg).toBeLessThan(22);
    const slots = new Set<number>();
    for (const r of t.records()) {
      slots.add(r.slot);
      expect(r).toMatchObject({ useCount: 1, lastUsed: r.firstSeen });
      const pin = old[r.path]!;
      const la = pin.lat * DEG, lo = pin.lon * DEG;
      const d = Math.cos(la) * Math.sin(lo) * g.xyz[r.slot * 3]! + Math.sin(la) * g.xyz[r.slot * 3 + 1]! + Math.cos(la) * Math.cos(lo) * g.xyz[r.slot * 3 + 2]!;
      expect(Math.acos(Math.min(1, d)) / DEG).toBeLessThanOrEqual(report.maxMoveDeg + 1e-6);
    }
    expect(slots.size).toBe(900);
    // Once: a second run finds nothing to do, and moves nothing.
    const before = JSON.stringify(t.toFile());
    expect(t.migrate(old)).toMatchObject({ placed: 0, dropped: 0 });
    expect(JSON.stringify(t.toFile())).toBe(before);
  });

  it('a pin with no sibling in its old cell lands on the slot nearest it', () => {
    const t = new SlotTable(g);
    const old: Record<string, LegacyPin> = {};
    for (let i = 0; i < 300; i++) { const path = `c:/dev/lonely-${i}/readme.md`; old[path] = { ...coordFor(path), firstSeen: i }; }
    const report = t.migrate(old);
    expect(report.placed).toBe(300);
    // The nearest slot is never more than about two thirds of a pitch away.
    expect(report.meanMoveDeg).toBeLessThan(2);
    let exact = 0;
    for (const r of t.records()) if (r.slot === slotAt(g, old[r.path]!.lat, old[r.path]!.lon)) exact++;
    expect(exact).toBeGreaterThan(280);
  });

  it('keeps the newest when the old atlas held more than the globe has slots', () => {
    const small = new SlotTable(slotGraph(64));
    const report = small.migrate(pins(100));
    expect(report).toMatchObject({ placed: 64, dropped: 36 });
    expect(small.get('c:/dev/project-0/src/file-0.ts')).toBeUndefined();
    expect(small.get('c:/dev/project-7/src/file-99.ts')).toBeDefined();
    // Junk in the old file is passed over.
    const t = new SlotTable(slotGraph(64));
    expect(t.migrate({ 'c:/ok.ts': { lat: 10, lon: 20 }, 'c:/bad.ts': { lat: Number.NaN, lon: 0 }, '': { lat: 0, lon: 0 } }).placed).toBe(1);
    expect(t.get('c:/ok.ts')).toMatchObject({ firstSeen: 0, useCount: 1 });
  });
});

describe('the stored table', () => {
  const known = { containers: ['c:/dev'] };

  it('round-trips: the same slots, dates and counts', () => {
    const t = new SlotTable(slotGraph(256), known);
    for (let i = 0; i < 120; i++) t.claim(`C:/dev/r${i % 4}/src/f${i}.ts`, 100 + i);
    t.touch('C:/dev/r1/src/f1.ts', 999);
    const file = JSON.parse(JSON.stringify(t.toFile())) as unknown;
    expect(isSlotFile(file)).toBe(true);
    if (!isSlotFile(file)) return;
    const back = new SlotTable(slotGraph(256), known);
    expect(back.load(file)).toBe(0);
    expect(back.toFile()).toEqual(t.toFile());
    expect(back.get('c:/dev/r1/src/f1.ts')).toMatchObject({ lastUsed: 999, useCount: 2 });
    // And it goes on placing beside the folders it read.
    const next = back.claim('C:/dev/r1/src/new.ts', 2000).record.slot;
    const own = new Set([...back.records()].filter((r) => r.path.startsWith('c:/dev/r1/')).map((r) => r.slot));
    expect(connected(slotGraph(256), own)).toBe(own.size);
    expect(own.has(next)).toBe(true);
  });

  it('survives a damaged file: a slot claimed twice or out of range is placed again, junk is skipped', () => {
    const t = new SlotTable(slotGraph(64), known);
    const moved = t.load({ v: 2, n: 64, slots: [
      ['c:/dev/a/1.ts', 10, 1, 1, 1], ['c:/dev/a/2.ts', 10, 2, 2, 5], ['c:/dev/a/3.ts', 999, 3, 3, 1], ['c:/dev/a/1.ts', 11, 9, 9, 9],
      ['', 4, 0, 0, 0], [7, 5, 0, 0, 0] as never, 'nonsense' as never
    ] });
    expect(moved).toBe(2);
    expect(t.size).toBe(3);
    expect(t.get('c:/dev/a/1.ts')).toMatchObject({ slot: 10, firstSeen: 1 });
    expect(t.get('c:/dev/a/2.ts')).toMatchObject({ firstSeen: 2, useCount: 5 });
    expect(new Set([...t.records()].map((r) => r.slot)).size).toBe(3);
    expect(isSlotFile({ v: 1, n: 64, slots: [] })).toBe(false);
    expect(isSlotFile({ 'c:/x.ts': { lat: 1, lon: 2, firstSeen: 3 } })).toBe(false);
    expect(isSlotFile(null)).toBe(false);
  });

  it('a table stored for a globe of another size comes over by position', () => {
    const small = new SlotTable(slotGraph(256), known);
    for (let i = 0; i < 100; i++) small.claim(`C:/dev/r${i % 2}/f${i}.ts`, i);
    const big = new SlotTable(slotGraph(1024), known);
    big.load(small.toFile());
    expect(big.size).toBe(100);
    const gs = slotGraph(256), gb = slotGraph(1024);
    for (const r of small.records()) {
      const now = big.get(r.path)!;
      const d = gs.xyz[r.slot * 3]! * gb.xyz[now.slot * 3]! + gs.xyz[r.slot * 3 + 1]! * gb.xyz[now.slot * 3 + 1]! + gs.xyz[r.slot * 3 + 2]! * gb.xyz[now.slot * 3 + 2]!;
      expect(Math.acos(Math.min(1, d)) / gs.pitch).toBeLessThan(1.2);
    }
  });

  it('the snapshot for the window is the table, by slot, with what is known of each path', () => {
    const t = new SlotTable(slotGraph(64), known);
    t.claim('C:/dev/a/x.ts', 5);
    t.claim('C:/dev/a/sub', 6);
    t.claim('C:/dev/a/gone.ts', 7);
    const snap = snapshotOf(t, { roots: ['C:/dev/a'], containers: ['C:/dev'] }, 1234, (path) => (path.endsWith('/sub') ? { dir: true } : path.endsWith('gone.ts') ? { missing: true } : undefined));
    expect(snap).toMatchObject({ n: 64, rev: t.rev, at: 1234, roots: ['c:/dev/a'], containers: ['c:/dev'] });
    expect(snap.entries.map((e) => e.slot)).toEqual([...snap.entries.map((e) => e.slot)].sort((a, b) => a - b));
    expect(snap.entries.find((e) => e.path === 'c:/dev/a/sub')).toMatchObject({ dir: true, useCount: 1, lastUsed: 6 });
    expect(snap.entries.find((e) => e.path === 'c:/dev/a/gone.ts')?.missing).toBe(true);
    expect(snap.entries.find((e) => e.path === 'c:/dev/a/x.ts')).not.toHaveProperty('missing');
    const rev = t.rev;
    t.touch('C:/dev/a/x.ts', 99);
    expect(t.rev).toBe(rev);
    t.claim('C:/dev/a/y.ts', 100);
    expect(t.rev).toBeGreaterThan(rev);
  });
});
