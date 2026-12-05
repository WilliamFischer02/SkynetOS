import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { buildWorldMap } from '../packages/shared/workbench-borders.js';
import { LAND_DEFAULTS, LAND_LIGHT, buildLand, type Land } from '../packages/shared/workbench-land.js';
import type { Relation } from '../packages/shared/workbench-islands.js';
import { nearestSlot, slotGraph, type SlotGraph, type WorldEntry } from '../packages/shared/workbench-slots.js';
import { LandLayer } from '../src/renderer/hologram/land-layer.js';
import type { Globe } from '../src/renderer/hologram/globe.js';

/*
 * ONE LAND (2026-12-05, docs/14 § Islands and inks): the world map's land as islands, the same
 * outside and inside; capped, never overlapping, water where nothing is mapped; bridges between
 * distinct islands, clear of every other; and a frame of it that allocates nothing.
 */

const DEG = Math.PI / 180;
const g: SlotGraph = slotGraph(4096);
const dot = (a: number, b: number): number => g.xyz[a * 3]! * g.xyz[b * 3]! + g.xyz[a * 3 + 1]! * g.xyz[b * 3 + 1]! + g.xyz[a * 3 + 2]! * g.xyz[b * 3 + 2]!;
const angle = (a: number, b: number): number => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
const at = (latDeg: number, lonDeg: number): number => {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  return nearestSlot(g, Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
};

/** Every slot within `radiusDeg` of a place, as files of one repo's folder. */
function patch(repo: string, folder: string, latDeg: number, lonDeg: number, radiusDeg: number): WorldEntry[] {
  const c = at(latDeg, lonDeg);
  const out: WorldEntry[] = [];
  for (let s = 0; s < g.n; s++) if (angle(c, s) <= radiusDeg * DEG) out.push({ slot: s, path: `c:/dev/${repo}/${folder}/f${s}.ts`, lastUsed: s, useCount: 1 });
  return out;
}
const known = { containers: ['c:/dev'] };
const mapOf = (entries: WorldEntry[]) => buildWorldMap(g, entries, known);

/** Two repos side by side (they touch), a far-off small one, a mega landmass, and the same repo twice apart. */
const entries: WorldEntry[] = [
  ...patch('alpha', 'src', 10, 0, 6), ...patch('beta', 'src', 10, 11, 6),
  ...patch('gamma', 'docs', -40, 120, 4),
  ...patch('mega', 'src', 40, -90, 18), ...patch('mega', 'docs', 40, -60, 9),
  ...patch('alpha', 'docs', -10, 30, 4)
];
// No slot twice: the first file in a slot keeps it.
const seen = new Set<number>();
const world = entries.filter((e) => (seen.has(e.slot) ? false : (seen.add(e.slot), true)));
const map = mapOf(world);
const land = buildLand(g, map);
const islandOfPath = (l: Land, path: string): number => { const e = world.find((x) => x.path === path)!; return l.islandAt[e.slot]!; };

describe('which land is drawn', () => {
  it('every claimed cell is on exactly one island, and nothing else is land: water where nothing is mapped', () => {
    for (let s = 0; s < g.n; s++) {
      if (map.country[s]! >= 0) expect(land.islandAt[s]).toBeGreaterThanOrEqual(0);
      else expect(land.islandAt[s]).toBe(-1);
    }
    const counted = land.islands.reduce((n, s) => n + s.cells.length, 0);
    expect(counted).toBe(world.length);
    land.islands.forEach((s, k) => { for (const c of s.cells) expect(land.islandAt[c]).toBe(k); });
  });

  it('two countries that touch are two islands, with a strait between their coasts', () => {
    const a = islandOfPath(land, world.find((e) => e.path.startsWith('c:/dev/alpha/src'))!.path);
    const b = islandOfPath(land, world.find((e) => e.path.startsWith('c:/dev/beta/src'))!.path);
    expect(a).not.toBe(b);
    // Their cells touch...
    const touch = land.islands[a]!.cells.some((c) => { for (let k = g.nbrStart[c]!; k < g.nbrStart[c + 1]!; k++) if (land.islandAt[g.nbr[k]!] === b) return true; return false; });
    expect(touch).toBe(true);
  });

  it('every drawn corner of an island lies in its own cells: islands never overlap', () => {
    const G = land.ground;
    let checked = 0;
    for (let v = 0; v < land.groundVerts; v++) {
      const o = v * 4;
      const s = nearestSlot(g, G[o]!, G[o + 1]!, G[o + 2]!);
      // Which island this triangle is: its first vertex is a cell's own centre.
      const t = Math.floor(v / 3) * 3 * 4;
      const own = land.islandAt[nearestSlot(g, G[t]!, G[t + 1]!, G[t + 2]!)]!;
      expect(own).toBeGreaterThanOrEqual(0);
      expect(land.islandAt[s], `vertex ${v}`).toBe(own);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('the same map makes the same land, buffer for buffer', () => {
    const again = buildLand(g, mapOf(world));
    expect(again.islands.map((s) => s.cells.join(','))).toEqual(land.islands.map((s) => s.cells.join(',')));
    expect(Array.from(again.ground.subarray(0, again.groundVerts * 4))).toEqual(Array.from(land.ground.subarray(0, land.groundVerts * 4)));
    expect(Array.from(again.lines)).toEqual(Array.from(land.lines));
  });

  it('an empty map is all water', () => {
    const none = buildLand(g, mapOf([]));
    expect(none.islands).toEqual([]);
    expect(none.groundVerts).toBe(0);
    expect(none.lineVerts).toBe(0);
  });
});

describe('the caps', () => {
  it('no island is oversized or oblong: a landmass that breaks a cap is cut, into whole pieces', () => {
    for (const s of land.islands) {
      if (s.cells.length === 1) continue;
      expect(s.cells.length).toBeLessThanOrEqual(LAND_DEFAULTS.maxCells);
      expect(s.radiusDeg).toBeLessThanOrEqual(LAND_DEFAULTS.maxRadiusDeg);
      expect(s.aspect).toBeLessThanOrEqual(LAND_DEFAULTS.maxAspect);
      // Whole: every cell reaches every other through the island's own cells.
      const inside = new Set(s.cells);
      const reached = new Set([s.cells[0]!]);
      const stack = [s.cells[0]!];
      while (stack.length) {
        const c = stack.pop()!;
        for (let k = g.nbrStart[c]!; k < g.nbrStart[c + 1]!; k++) { const j = g.nbr[k]!; if (inside.has(j) && !reached.has(j)) { reached.add(j); stack.push(j); } }
      }
      expect(reached.size).toBe(s.cells.length);
    }
    // The mega repo's landmass (an 18 degree disc) was cut.
    const mega = new Set(land.islands.filter((s) => map.countries[s.country]!.name.toLowerCase().includes('mega')).map((s) => s.piece));
    const parts = land.islands.filter((s) => mega.has(s.piece));
    expect(parts.length).toBeGreaterThan(3);
  });

  it('tighter caps cut finer, and still never oversize', () => {
    const tight = buildLand(g, map, [], { maxCells: 12, maxRadiusDeg: 8 });
    expect(tight.islands.length).toBeGreaterThan(land.islands.length);
    for (const s of tight.islands) if (s.cells.length > 1) { expect(s.cells.length).toBeLessThanOrEqual(12); expect(s.radiusDeg).toBeLessThanOrEqual(8); }
  });
});

describe('bridges', () => {
  /** Every sample of every bridge, clear of every island it does not join by the cells' reach plus 0.7 degrees. */
  const clearOf = (l: Land): void => {
    const reach = 0.62 * g.pitch + LAND_DEFAULTS.bridgeGapDeg * DEG;
    for (const b of l.bridges) {
      expect(b.a).not.toBe(b.b);
      for (let k = 0; k < b.route.length; k += 3) {
        const p = [b.route[k]!, b.route[k + 1]!, b.route[k + 2]!];
        for (let s = 0; s < g.n; s++) {
          const I = l.islandAt[s]!;
          if (I < 0 || I === b.a || I === b.b) continue;
          const d = Math.acos(Math.max(-1, Math.min(1, p[0]! * g.xyz[s * 3]! + p[1]! * g.xyz[s * 3 + 1]! + p[2]! * g.xyz[s * 3 + 2]!)));
          expect(d, `bridge ${b.a}-${b.b} at sample ${k / 3}`).toBeGreaterThan(reach - 1e-6);
        }
      }
    }
  };

  it('pieces cut from one landmass are joined (split), and so is one repo on two landmasses (loose)', () => {
    expect(land.bridges.some((b) => b.reason === 'split')).toBe(true);
    const alphaSrc = islandOfPath(land, world.find((e) => e.path.startsWith('c:/dev/alpha/src'))!.path);
    const alphaDocs = islandOfPath(land, world.find((e) => e.path.startsWith('c:/dev/alpha/docs'))!.path);
    expect(alphaSrc).not.toBe(alphaDocs);
    expect(land.bridges.some((b) => b.reason === 'loose' && ((b.a === alphaSrc && b.b === alphaDocs) || (b.a === alphaDocs && b.b === alphaSrc)))).toBe(true);
    // Two countries are never joined for being neighbours.
    for (const b of land.bridges) if (b.reason !== 'far') expect(land.islands[b.a]!.country).toBe(land.islands[b.b]!.country);
    clearOf(land);
  });

  it('an import between files on different islands is a bridge (far); within one island it is a trace, no bridge', () => {
    const a = world.find((e) => e.path.startsWith('c:/dev/alpha/docs'))!;
    const b = world.find((e) => e.path.startsWith('c:/dev/beta/src'))!;
    const a2 = world.filter((e) => e.path.startsWith('c:/dev/alpha/docs'))[1]!;
    const rel: Relation[] = [{ a: a.path, b: b.path, weight: 0.8, source: 'import' }, { a: a.path, b: a2.path, weight: 0.8, source: 'import' }];
    const linked = buildLand(g, map, rel);
    const A = linked.islandAt[a.slot]!, B = linked.islandAt[b.slot]!;
    expect(linked.bridges.filter((x) => x.reason === 'far' && ((x.a === A && x.b === B) || (x.a === B && x.b === A))).length).toBe(1);
    expect(linked.counts.traces).toBe(1);
    clearOf(linked);
  });

  it('at most one bridge between two islands, and the caps hold', () => {
    const pairs = new Set<string>();
    for (const b of land.bridges) { const k = `${Math.min(b.a, b.b)}:${Math.max(b.a, b.b)}`; expect(pairs.has(k)).toBe(false); pairs.add(k); }
    expect(land.bridges.length).toBeLessThanOrEqual(LAND_DEFAULTS.maxBridges);
    const per = new Map<number, number>();
    for (const b of land.bridges) { per.set(b.a, (per.get(b.a) ?? 0) + 1); per.set(b.b, (per.get(b.b) ?? 0) + 1); }
    for (const n of per.values()) expect(n).toBeLessThanOrEqual(LAND_DEFAULTS.bridgesPerIsland);
  });

  it('the lines carry the world\'s own coast and province light, and the board\'s', () => {
    const lights = new Set<number>();
    for (let k = 3; k < land.lines.length; k += 4) lights.add(Math.round(land.lines[k]! * 1000));
    for (const w of [LAND_LIGHT.coast, LAND_LIGHT.keepOut, LAND_LIGHT.bridgeLoose]) expect(lights.has(Math.round(w * 1000))).toBe(true);
  });
});

describe('pure, and bounded', () => {
  it('the module touches no WebGL, clock or file system', () => {
    const src = readFileSync('packages/shared/workbench-land.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const banned of ['WebGL', 'gl.', 'Date.now', 'performance.now', 'node:', 'window.', 'document.', 'Math.random']) expect(src, banned).not.toContain(banned);
  });

  it('its work grows with the land, not the sphere', () => {
    const small = buildLand(g, mapOf(patch('alpha', 'src', 0, 0, 5)));
    expect(small.work).toBeLessThan(land.work);
    expect(small.work).toBeLessThan(20_000);
  });
});

/* ────────────────────────── the layer ────────────────────────── */

describe('the land layer', () => {
  const fakes = (): { gl: WebGL2RenderingContext; globe: Globe; uploads: number[]; draws: [number, number][] } => {
    const uploads: number[] = [];
    const draws: [number, number][] = [];
    const gl = {
      ARRAY_BUFFER: 0x8892, STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8, LINES: 1, TRIANGLES: 4,
      createBuffer: () => ({}),
      bindBuffer: () => undefined,
      bufferData: (_t: number, data: Float32Array) => { uploads.push(data.length); },
      bufferSubData: (_t: number, _o: number, data: Float32Array) => { uploads.push(data.length); },
      deleteBuffer: () => undefined
    } as unknown as WebGL2RenderingContext;
    const globe = { drawSurface: (_b: unknown, mode: number, count: number) => { draws.push([mode, count]); } } as unknown as Globe;
    return { gl, globe, uploads, draws };
  };

  it('draws nothing before a map; then the ground and the lines, through the surface program, with what was built', () => {
    const f = fakes();
    const layer = new LandLayer(f.gl, f.globe);
    layer.draw(1);
    expect(f.draws).toEqual([]);
    layer.build(g, map, []);
    expect(layer.land!.islands.length).toBe(land.islands.length);
    layer.draw(1);
    expect(f.draws).toEqual([[4, layer.land!.groundVerts], [1, layer.land!.lineVerts]]);
    layer.draw(0);
    expect(f.draws.length).toBe(2);
    // A smaller land again: written into the buffers it has, not new ones.
    const before = f.uploads.length;
    layer.build(g, mapOf(patch('alpha', 'src', 0, 0, 5)), []);
    expect(f.uploads.length).toBe(before + 2);
  });

  it('a frame of it allocates nothing', () => {
    let count = 0;
    const f = fakes();
    const globe = { drawSurface: () => { count++; } } as unknown as Globe;
    const layer = new LandLayer(f.gl, globe);
    layer.build(g, map, []);
    const loop = (n: number): void => { for (let k = 0; k < n; k++) layer.draw(1); };
    loop(5000);
    const moves: number[] = [];
    for (let k = 0; k < 7; k++) {
      const before = getHeapStatistics().used_heap_size;
      loop(50_000);
      moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
    }
    expect(count).toBeGreaterThan(0);
    expect(moves.sort((a, b) => a - b)[3]!).toBeLessThan(128 * 1024);
  });
});

describe('one land, on both sides', () => {
  const renderer = readFileSync('src/renderer/hologram/renderer.ts', 'utf8');
  const layer = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');

  it('outside, the land is drawn whether or not the Workbench is on; the PCB islands are gone', () => {
    expect(renderer).toContain('world.prepareLand();');
    expect(renderer).toContain('world.drawLand(1);');
    expect(renderer).not.toContain('IslandsLayer');
    const frame = renderer.slice(renderer.indexOf('world.prepareLand();'), renderer.indexOf('world.drawLand(1);'));
    expect(frame).not.toContain('if (worldOn)');
  });

  it('inside, the world layer draws the same land and no second ground', () => {
    expect(layer).not.toContain('buildGround(');
    expect(layer).not.toContain('buildBorders(');
    expect(layer).toContain('this.landLayer.build(g, map, this.relations);');
  });
});
