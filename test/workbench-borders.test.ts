import { describe, expect, it } from 'vitest';
import { hash32 } from '../packages/shared/globe-atlas.js';
import { borderKind, buildBorders, buildGround, buildWorldMap, cellOutline, countryOutline, slotFacts, type WorldMap } from '../packages/shared/workbench-borders.js';
import { FRAME_MOTIFS, LIGHT } from '../packages/shared/workbench-icons.js';
import { SlotTable, slotGraph, snapshotOf, type SlotGraph, type WorldEntry } from '../packages/shared/workbench-slots.js';

/**
 * Countries and borders (docs/14-WORKBENCH.md § The world): a border is a cell edge whose two sides
 * belong to different places, and nothing else is one. Every edge is drawn once, lies exactly between
 * the two slots it parts, and the outline of a country closes. Neighbours never wear the same frame.
 */

const known = { containers: ['c:/dev'] };

/** A real table: four repos of one continent, filled as work fills them, and one country far away. */
function world(n = 4096, files = 1200): { g: SlotGraph; map: WorldMap; table: SlotTable; entries: WorldEntry[] } {
  const g = slotGraph(n);
  const table = new SlotTable(g, known);
  const repos = ['SkynetOS', 'TheStalker', 'MagicTrainer', 'WochIt'];
  const dirs = ['', 'src/', 'src/main/', 'test/', 'docs/'];
  for (let i = 0; i < files; i++) table.claim(`C:/dev/${repos[i % 4]}/${dirs[Math.floor(i / 4) % dirs.length]}f${i}.ts`, 1000 + i);
  for (let i = 0; i < Math.floor(files / 20); i++) table.claim(`Z:/01_PROJECTS/Film/shot-${i}.mov.txt`, 5000 + i);
  const entries = snapshotOf(table, known, 9999).entries;
  return { g, table, entries, map: buildWorldMap(g, entries, known) };
}

/** Every undirected edge of the graph once, with the corners of the cell edge the two slots share. */
function* edges(g: SlotGraph): Generator<[number, number, number, number]> {
  for (let i = 0; i < g.n; i++) {
    const start = g.nbrStart[i]!, end = g.nbrStart[i + 1]!;
    for (let k = start; k < end; k++) {
      const j = g.nbr[k]!;
      if (j > i) yield [i, j, g.corner[k === start ? end - 1 : k - 1]!, g.corner[k]!];
    }
  }
}

const segments = (data: Float32Array, vertices: number): number[][] => {
  const out: number[][] = [];
  for (let v = 0; v + 2 <= vertices; v += 2) out.push([...data.subarray(v * 4, v * 4 + 8)]);
  return out;
};

describe('who owns what', () => {
  const { g, map, entries } = world();

  it('reads every entry into its slot, its country and its province', () => {
    expect(map.n).toBe(g.n);
    expect(map.countries.map((c) => c.name).sort()).toEqual(['01_PROJECTS', 'MAGICTRAINER', 'SKYNETOS', 'THESTALKER', 'WOCHIT']);
    expect(map.countries.reduce((a, c) => a + c.size, 0)).toBe(entries.length);
    let owned = 0;
    for (let s = 0; s < g.n; s++) {
      const e = map.entryAt[s]!;
      if (e < 0) { expect(map.country[s]).toBe(-1); expect(map.province[s]).toBe(-1); continue; }
      owned++;
      expect(entries[e]!.slot).toBe(s);
      expect(map.provinces[map.province[s]!]!.country).toBe(map.country[s]);
      expect(entries[e]!.path.startsWith(`${map.countries[map.country[s]!]!.root}/`)).toBe(true);
    }
    expect(owned).toBe(entries.length);
    // A repo has a province for its own root's files (unnamed) and one for each first-level folder.
    const sky = map.countries.findIndex((c) => c.name === 'SKYNETOS');
    expect(map.provinces.filter((p) => p.country === sky).map((p) => p.name).sort()).toEqual(['DOCS', 'SRC', 'TEST', null].sort());
    expect(map.provinces.reduce((a, p) => a + p.size, 0)).toBe(entries.length);
    for (const c of map.countries) expect(Math.hypot(...c.centre)).toBeCloseTo(1, 6);
  });

  it('knows which countries touch, both ways', () => {
    const touching = map.countries.map(() => new Set<number>());
    for (const [i, j] of edges(g)) {
      const a = map.country[i]!, b = map.country[j]!;
      if (a >= 0 && b >= 0 && a !== b) { touching[a]!.add(b); touching[b]!.add(a); }
    }
    map.countries.forEach((c, i) => {
      expect(c.touches).toEqual([...touching[i]!].sort((x, y) => x - y));
      for (const j of c.touches) expect(map.countries[j]!.touches).toContain(i);
    });
    // The four repos of one continent have grown into each other; the far country touches none of them.
    expect(map.countries.filter((c) => c.touches.length > 0).length).toBeGreaterThanOrEqual(3);
    expect(map.countries.find((c) => c.name === '01_PROJECTS')!.touches).toEqual([]);
  });

  it('gives every country a signature, and no two that touch the same frame or the same tint', () => {
    for (const c of map.countries) {
      expect(c.motif).toBeGreaterThanOrEqual(0);
      expect(c.motif).toBeLessThan(FRAME_MOTIFS.length);
      expect(c.tint).toBeGreaterThanOrEqual(0);
      expect(c.tint).toBeLessThan(LIGHT.tints.length);
      for (const j of c.touches) {
        expect(map.countries[j]!.motif, `${c.name} and ${map.countries[j]!.name}`).not.toBe(c.motif);
        // Four tints colour any map whose countries touch at most three others each.
        if (c.touches.length <= 3 && map.countries[j]!.touches.length <= 3) expect(map.countries[j]!.tint, `${c.name} and ${map.countries[j]!.name}`).not.toBe(c.tint);
      }
    }
    // A country alone wears what a hash of its root says: the same on every machine, every run.
    const far = map.countries.find((c) => c.name === '01_PROJECTS')!;
    expect(far.motif).toBe(hash32('z:/01_projects#motif') % FRAME_MOTIFS.length);
    expect(far.tint).toBe(hash32('z:/01_projects#tint') % LIGHT.tints.length);
    const again = buildWorldMap(g, entries, known);
    expect(again.countries.map((c) => [c.root, c.motif, c.tint])).toEqual(map.countries.map((c) => [c.root, c.motif, c.tint]));
    // And it does not depend on the order the entries are listed in.
    const shuffled = buildWorldMap(g, [...entries].reverse(), known);
    const sig = (m: WorldMap): string[] => m.countries.map((c) => `${c.root}:${c.motif}:${c.tint}`).sort();
    expect(sig(shuffled)).toEqual(sig(map));
  });

  it('draws a known root as a repo, a folder as a folder, and passes over an entry with no slot of its own', () => {
    const table = new SlotTable(slotGraph(64), { roots: ['c:/dev/a'], containers: ['c:/dev'] });
    for (const p of ['C:/dev/a', 'C:/dev/a/src', 'C:/dev/a/src/x.ts', 'C:/dev/a/gone.md']) table.claim(p, 1);
    const snap = snapshotOf(table, { roots: ['C:/dev/a'], containers: ['C:/dev'] }, 5, (path) => (path === 'c:/dev/a' || path.endsWith('/src') ? { dir: true } : path.endsWith('gone.md') ? { missing: true } : undefined));
    const taken = snap.entries[0]!.slot;
    const m = buildWorldMap(slotGraph(64), [...snap.entries, { slot: taken, path: 'c:/dev/a/dupe.ts', lastUsed: 0, useCount: 1 }, { slot: 999, path: 'c:/dev/a/off.ts', lastUsed: 0, useCount: 1 }], snap);
    const facts = (path: string) => slotFacts(m, snap.entries.find((e) => e.path === path)!.slot)!;
    expect(facts('c:/dev/a')).toMatchObject({ glyph: 'repo', glyphName: 'REPO', country: 'A', province: null, name: 'a' });
    // A folder's own tile stands with its siblings, in its parent's province: it is the door, not the room.
    expect(facts('c:/dev/a/src')).toMatchObject({ glyph: 'folder', country: 'A', province: null });
    expect(facts('c:/dev/a/src/x.ts')).toMatchObject({ glyph: 'code-web', glyphName: 'JS/TS', province: 'SRC', name: 'x.ts', missing: false });
    expect(facts('c:/dev/a/gone.md')).toMatchObject({ glyph: 'doc', missing: true });
    expect(m.countries.length).toBe(1);
    expect(m.countries[0]!.size).toBe(4);
    expect(slotFacts(m, -1)).toBeNull();
    expect(slotFacts(m, 63 === taken ? 62 : 63)?.path ?? null).toBe(snap.entries.find((e) => e.slot === (63 === taken ? 62 : 63))?.path ?? null);
  });
});

describe('borders: the cell edges where the two sides belong to different places', () => {
  const { g, map } = world();
  const b = buildBorders(g, map);

  it('names an edge by what its two sides are', () => {
    let coast = 0, country = 0, province = 0, none = 0;
    for (const [i, j] of edges(g)) {
      const kind = borderKind(map, i, j);
      expect(borderKind(map, j, i)).toBe(kind);
      const ci = map.country[i]!, cj = map.country[j]!;
      if (ci < 0 && cj < 0) expect(kind).toBeNull();
      else if (ci !== cj) expect(kind).toBe(ci < 0 || cj < 0 ? 'coast' : 'country');
      else expect(kind).toBe(map.province[i] === map.province[j] ? null : 'province');
      if (kind === 'coast') coast++; else if (kind === 'country') country++; else if (kind === 'province') province++; else none++;
    }
    // Every border once, and only borders: most edges of the map are not one.
    expect([b.coast, b.country, b.province]).toEqual([coast, country, province]);
    expect(b.vertices).toBe((coast + country + province) * 2);
    expect(b.strong).toBe((coast + country) * 2);
    expect(coast).toBeGreaterThan(100);
    expect(country).toBeGreaterThan(10);
    expect(province).toBeGreaterThan(50);
    expect(none).toBeGreaterThan(coast + country + province);
  });

  it('writes the strong strokes first and gives each kind its own weight', () => {
    const segs = segments(b.data, b.vertices);
    segs.forEach((s, i) => {
      expect(s[3]).toBe(s[7]);
      if (i < b.strong / 2) expect([Math.fround(LIGHT.coast), Math.fround(LIGHT.country)]).toContain(s[3]);
      else expect(s[3]).toBe(Math.fround(LIGHT.province));
    });
    expect(LIGHT.country).toBeGreaterThan(LIGHT.coast);
    expect(LIGHT.coast).toBeGreaterThan(LIGHT.province * 1.5);
  });

  it('every segment lies on the sphere, exactly between the two slots it parts, about two degrees long', () => {
    const want = new Map<string, [number, number]>();
    for (const [i, j, c0, c1] of edges(g)) if (borderKind(map, i, j)) want.set(`${Math.min(c0, c1)}:${Math.max(c0, c1)}`, [i, j]);
    const cornerOf = new Map<string, number>();
    for (let c = 0; c < g.voronoi.length / 3; c++) cornerOf.set(`${g.voronoi[c * 3]},${g.voronoi[c * 3 + 1]},${g.voronoi[c * 3 + 2]}`, c);
    let longest = 0;
    const seen = new Set<string>();
    for (const s of segments(b.data, b.vertices)) {
      const c0 = cornerOf.get(`${s[0]},${s[1]},${s[2]}`)!, c1 = cornerOf.get(`${s[4]},${s[5]},${s[6]}`)!;
      const key = `${Math.min(c0, c1)}:${Math.max(c0, c1)}`;
      expect(want.has(key)).toBe(true);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      const [i, j] = want.get(key)!;
      for (const o of [0, 4]) {
        expect(Math.hypot(s[o]!, s[o + 1]!, s[o + 2]!)).toBeCloseTo(1, 5);
        const di = s[o]! * g.xyz[i * 3]! + s[o + 1]! * g.xyz[i * 3 + 1]! + s[o + 2]! * g.xyz[i * 3 + 2]!;
        const dj = s[o]! * g.xyz[j * 3]! + s[o + 1]! * g.xyz[j * 3 + 1]! + s[o + 2]! * g.xyz[j * 3 + 2]!;
        expect(di).toBeCloseTo(dj, 5);
      }
      longest = Math.max(longest, Math.acos(Math.min(1, s[0]! * s[4]! + s[1]! * s[5]! + s[2]! * s[6]!)));
    }
    expect(seen.size).toBe(want.size);
    // A chord this short leaves the sphere by 1 - cos(half of it): a great-circle segment to a hair.
    expect(longest / g.pitch).toBeLessThan(1.3);
    expect(1 - Math.cos(longest / 2)).toBeLessThan(0.0006);
  });

  it('a country\'s outline closes: every corner on it is met by an even number of its edges', () => {
    const out = new Float32Array(8 * 4096);
    map.countries.forEach((c, index) => {
      const end = countryOutline(g, map, index, out, 0, 0.5);
      expect(end % 8).toBe(0);
      expect(end).toBeGreaterThan(0);
      const meets = new Map<string, number>();
      for (const s of segments(out, end / 4)) {
        expect(s[3]).toBe(0.5);
        for (const o of [0, 4]) { const key = `${s[o]},${s[o + 1]},${s[o + 2]}`; meets.set(key, (meets.get(key) ?? 0) + 1); }
      }
      for (const [corner, count] of meets) expect(count % 2, `${c.name} at ${corner}`).toBe(0);
      // A country of one piece with few holes has an outline about as long as its size's square root.
      expect(end / 8).toBeLessThan(c.size * 6);
    });
    expect(countryOutline(g, map, -1, out, 16, 1)).toBe(16);
    // It stops at the end of the array it is given, on a whole segment.
    const small = new Float32Array(8 * 3);
    expect(countryOutline(g, map, 0, small, 0, 1)).toBe(24);
  });

  it('a cell\'s outline is its corners in order, closed', () => {
    const out = new Float32Array(8 * 16);
    for (const slot of [0, 5, 1000, 4095]) {
      const end = cellOutline(g, slot, out, 0, 1.1);
      const segs = segments(out, end / 4);
      expect(segs.length).toBe(g.nbrStart[slot + 1]! - g.nbrStart[slot]!);
      for (let i = 0; i < segs.length; i++) {
        const next = segs[(i + 1) % segs.length]!;
        expect(segs[i]!.slice(4, 7)).toEqual(next.slice(0, 3));
        expect(segs[i]![3]).toBeCloseTo(1.1, 6);
      }
    }
    expect(cellOutline(g, 7, new Float32Array(8), 0, 1)).toBe(8);
  });

  it('refills the array it is given: a change of ownership allocates nothing', () => {
    const into = new Float32Array((g.nbr.length / 2) * 8);
    const first = buildBorders(g, map, into);
    expect(first.data).toBe(into);
    expect(buildBorders(g, map, into).vertices).toBe(first.vertices);
    // Too small an array is not written past: a new one is made.
    expect(buildBorders(g, map, new Float32Array(8)).data.length).toBe(into.length);
    const ground = new Float32Array(g.nbr.length * 12);
    expect(buildGround(g, map, ground).data).toBe(ground);
  });
});

describe('the ground: every claimed cell, tinted by its country', () => {
  const { g, map, entries } = world();

  it('is a fan of triangles a cell, each vertex carrying its country\'s tint', () => {
    const ground = buildGround(g, map);
    let triangles = 0;
    for (let s = 0; s < g.n; s++) if (map.country[s]! >= 0) triangles += g.nbrStart[s + 1]! - g.nbrStart[s]!;
    expect(ground.vertices).toBe(triangles * 3);
    // The fans together cover exactly the claimed part of the sphere.
    let area = 0;
    const tints = new Set<number>();
    for (let v = 0; v < ground.vertices; v += 3) {
      const d = ground.data, o = v * 4;
      const ax = d[o + 4]! - d[o]!, ay = d[o + 5]! - d[o + 1]!, az = d[o + 6]! - d[o + 2]!;
      const bx = d[o + 8]! - d[o]!, by = d[o + 9]! - d[o + 1]!, bz = d[o + 10]! - d[o + 2]!;
      area += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
      expect(d[o + 3]).toBe(d[o + 7]);
      expect(d[o + 3]).toBe(d[o + 11]);
      tints.add(d[o + 3]!);
    }
    expect(area / (4 * Math.PI)).toBeCloseTo(entries.length / g.n, 2);
    for (const t of tints) expect(LIGHT.tints.map(Math.fround)).toContain(t);
    expect(tints.size).toBeGreaterThanOrEqual(2);
    // The tints are steps apart, each under a border's weight, and unclaimed ground gets none.
    for (let i = 1; i < LIGHT.tints.length; i++) expect(LIGHT.tints[i]! - LIGHT.tints[i - 1]!).toBeGreaterThanOrEqual(0.04 - 1e-9);
    expect(Math.max(...LIGHT.tints)).toBeLessThan(LIGHT.province);
  });

  it('an empty map has no borders and no ground; a map of one whole country has no coast', () => {
    const empty = buildWorldMap(g, [], known);
    expect(buildBorders(g, empty)).toMatchObject({ vertices: 0, coast: 0, country: 0, province: 0 });
    expect(buildGround(g, empty).vertices).toBe(0);
    expect(empty.countries).toEqual([]);
    const small = slotGraph(64);
    const table = new SlotTable(small, known);
    for (let i = 0; i < 64; i++) table.claim(`C:/dev/one/${i < 40 ? 'src' : 'test'}/f${i}.ts`, i);
    const full = buildWorldMap(small, snapshotOf(table, known, 1).entries, known);
    const borders = buildBorders(small, full);
    expect(borders.coast).toBe(0);
    expect(borders.country).toBe(0);
    expect(borders.province).toBeGreaterThan(0);
    expect(buildGround(small, full).vertices).toBe(small.nbr.length * 3);
  });
});
