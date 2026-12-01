import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { AgeClock, fillLit } from '../packages/shared/workbench-age.js';
import { buildWorldMap, slotFacts, type WorldMap } from '../packages/shared/workbench-borders.js';
import { cameraPose, createPose } from '../packages/shared/workbench-camera.js';
import {
  ATLAS_H, ATLAS_W, EXTRA_Y, FONT_CELL_H, FONT_LAST, FONT_Y, ICON, ICON_PITCH, SWATCHES, TILE, TOUCH, TOUCH_NOTCH, TOUCH_SIGNS, bakeAtlas, fontOrigin, signOrigin, swatchOrigin, swatchRows,
  tileSize, tileLod, touchBits, touchNotchAt, touchSignAt
} from '../packages/shared/workbench-icons.js';
import { LENS, LENS_EMPTY, LENS_RING_VERTS } from '../packages/shared/workbench-lens.js';
import { WORLD_SLOTS, slotGraph, type WorldEntry } from '../packages/shared/workbench-slots.js';
import { LensLayer, type LensHost } from '../src/renderer/hologram/lens-layer.js';
import { WORLD_PROGRAMS, type WorldFrame } from '../src/renderer/hologram/world-layer.js';

/**
 * THE LENS, drawn (src/renderer/hologram/lens-layer.ts), run here with no WebGL: a real lattice, a
 * real camera inside the globe, a map, and a host that records every rectangle the lens asks for.
 * Held: off, it draws nothing; on, it opens at the ray and follows it; every file in the region has a
 * row; NOTHING it draws touches a tile of the region; every pixel is a whole one of the label's grid;
 * the plate says the facts and has a place or none; a card that does not yield is kept clear of; and
 * a frame of it makes no garbage.
 *
 * And WHOSE TOUCH: the three signs are where the table says, on no icon and no frame, and a map that
 * says nothing of them draws nothing of them.
 */

const W = 1920, H = 1080, S = 2, K = 2;
const FRAME = 1000 / 60;
const NOW = Date.UTC(2026, 10, 30, 14, 0, 0);
const g = slotGraph(WORLD_SLOTS);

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

/** A map with a file in every slot `keep(slot)` says. The names are made up: this is a test. */
function mapOf(keep: (slot: number) => boolean, more?: (e: WorldEntry) => void): WorldMap {
  const entries: WorldEntry[] = [];
  for (let slot = 0; slot < g.n; slot++) {
    if (!keep(slot)) continue;
    const e: WorldEntry = { slot, path: `c:/dev/repo/part${slot % 5}/thing-${slot}.ts`, lastUsed: NOW - slot * 60_000, useCount: 1 + (slot % 9) };
    more?.(e);
    entries.push(e);
  }
  return buildWorldMap(g, entries, { roots: ['c:/dev/repo'] });
}

/**
 * The frame the renderer hands the world layer, inside the globe at rest. Every one of them is made
 * here, the same way, so they are all ONE shape of object, as the renderer's one frame is: a frame of
 * another shape (a field deleted, say) makes every read of a time or a ray a generic one, which puts
 * the number in a box, and the measure of garbage below would be measuring this file.
 */
function frameAt(x: number, y: number): WorldFrame {
  const rot = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  return { width: W / K, height: H / K, pose: cameraPose(1, 1, W / H, createPose()), rot, quat: [0, 0, 0, 1], bands: [], rms: 0, now: 0.5, pointing: true, pointX: x + 0, pointY: y + 0, sim: 0.5 };
}

interface Rect { x: number; y: number; w: number; h: number; u: number; ink: number }

/** The world layer, as far as the lens borrows from it: tiles where the camera puts them (nine pixels of the wall each), and everything asked for written down. */
class Host implements LensHost {
  drawn: Rect[] = [];
  claims: Rect[] = [];
  tiles = new Map<number, Rect>();
  cards: { x: number; y: number; w: number; h: number; holds: boolean }[] = [];
  bits = new Map<number, number>();
  constructor(readonly f: WorldFrame, readonly size = 9) {}

  reset(): void { this.drawn = []; this.claims = []; this.tiles = new Map(); }

  locate(slot: number, out: Int32Array): boolean {
    const pose = this.f.pose, vp = pose.viewProj;
    const x = g.xyz[slot * 3]! * pose.mirror * pose.sphere, y = g.xyz[slot * 3 + 1]! * pose.sphere, z = g.xyz[slot * 3 + 2]! * pose.sphere;
    const w = vp[3]! * x + vp[7]! * y + vp[11]! * z + vp[15]!;
    if (w < pose.near * 1.5) return false;
    const nx = (vp[0]! * x + vp[4]! * y + vp[8]! * z + vp[12]!) / w, ny = (vp[1]! * x + vp[5]! * y + vp[9]! * z + vp[13]!) / w;
    if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return false;
    out[0] = Math.floor((nx * 0.5 + 0.5) * this.f.width - this.size * 0.5 + 0.5) * K;
    out[1] = Math.floor((ny * 0.5 + 0.5) * this.f.height - this.size * 0.5 + 0.5) * K;
    out[2] = this.size * K;
    this.tiles.set(slot, { x: out[0]!, y: out[1]!, w: out[2]!, h: out[2]!, u: 0, ink: 0 });
    return true;
  }

  glyphOf(): number { return 3; }
  bitsOf(slot: number): number { return this.bits.get(slot) ?? 0; }
  rect(x: number, y: number, w: number, h: number, ink: number): void { this.drawn.push({ x, y, w, h, u: -1, ink }); }
  quad(x: number, y: number, w: number, h: number, u: number, _v: number, _uw: number, _vh: number, ink: number): void { this.drawn.push({ x, y, w, h, u, ink }); }
  claim(x: number, y: number, w: number, h: number): void { this.claims.push({ x, y, w, h, u: -1, ink: 0 }); }

  against(x: number, y: number, w: number, h: number): number {
    let worst = 0;
    for (const c of this.cards) {
      if (x >= c.x + c.w || x + w <= c.x || y >= c.y + c.h || y + h <= c.y) continue;
      if (c.holds) return 2;
      worst = 1;
    }
    return worst;
  }

  cardUnder(x: number, y: number, out: Int32Array): boolean {
    for (const c of this.cards) {
      if (x < c.x || x >= c.x + c.w || y < c.y || y >= c.y + c.h) continue;
      out[0] = c.x; out[1] = c.y; out[2] = c.w; out[3] = c.h;
      return true;
    }
    return false;
  }
}

const touch = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

interface Rig { lens: LensLayer; host: Host; f: WorldFrame; map: WorldMap; age: AgeClock; t: number; hover: number; onCard: boolean; selected: number }

function rig(map: WorldMap, x = 0, y = 0): Rig {
  const f = frameAt(x, y);
  const age = new AgeClock();
  age.at[0] = NOW;
  age.tick();
  return { lens: new LensLayer(), host: new Host(f), f, map, age, t: 1000, hover: -2, onCard: false, selected: -1 };
}

/** The file the ray is on, as the controller would say: the nearest in the region, when it is within the ray's own reach (4 of the region's 5.5 degrees). */
function under(r: Rig): number {
  const set = (r.lens as unknown as { set: { slots: Int32Array; t: Float32Array; inside: number } | null }).set;
  return set && set.inside > 0 && set.t[0]! <= 4 / LENS.deg ? set.slots[0]! : -1;
}

/** One frame of it, as the world layer runs it: `begin` before anything is drawn, `overlay` after. */
function step(r: Rig): void {
  r.f.now = r.t; r.f.sim = r.t;
  r.lens.begin(r.f, g, r.map.entryAt, r.onCard);
  r.host.reset();
  const hover = r.hover === -2 ? under(r) : r.hover;
  r.lens.overlay(r.host, r.map, r.f, hover, r.selected, r.onCard, W, H, S, r.age, 1);
  r.t += FRAME;
}

function run(r: Rig, frames: number): void { for (let i = 0; i < frames; i++) step(r); }

/* ────────────────────────── off, on, opening ────────────────────────── */

describe('the lens, off and on', () => {
  const full = mapOf(() => true);

  it('off, it draws nothing and holds nothing', () => {
    const r = rig(full);
    expect(r.lens.on).toBe(false);
    r.host.reset();
    r.lens.overlay(r.host, r.map, r.f, 5, -1, false, W, H, S, r.age, 1);
    expect(r.host.drawn).toEqual([]);
    expect(r.host.claims).toEqual([]);
    expect(r.lens.ringVerts).toBe(0);
    expect(r.lens.stats()).toMatchObject({ on: false, inside: 0, rows: 0, plate: false, open: 0 });
  });

  it('on, it opens where the ray is: the ring in thirds, then the names as half of themselves, then whole', () => {
    const r = rig(full, 0.2, -0.1);
    r.lens.setOn(true);
    const seen: { open: number; rows: number; plate: boolean; half: number; whole: number }[] = [];
    for (let i = 0; i < 30; i++) {
      step(r);
      const glyphs = r.host.drawn.filter((q) => q.u >= 0);
      seen.push({ open: r.lens.stats().open, rows: r.lens.stats().rows, plate: r.lens.stats().plate, half: glyphs.filter((q) => q.ink >= 8).length, whole: glyphs.filter((q) => q.ink < 8).length });
      expect(r.lens.stats().x).toBe(0.2);
      expect(r.lens.stats().y).toBe(-0.1);
      expect(r.lens.ringVerts).toBe(LENS_RING_VERTS);
    }
    // Five frames to a twelfth of a second.
    expect(seen[0]).toMatchObject({ open: 1, rows: 0, plate: false });
    expect(seen[5]).toMatchObject({ open: 2, rows: 0, plate: false });
    expect(seen[10]).toMatchObject({ open: 3, rows: 0, plate: false });
    const first = seen.findIndex((s) => s.rows > 0);
    expect(first).toBe(15);
    // The rows arrive as half of themselves (every name, every glyph), with the plate, which is whole.
    expect(seen[first]!.half).toBeGreaterThan(40);
    expect(seen[first]!.plate).toBe(true);
    expect(seen[first + 4]!.half).toBeGreaterThan(40);
    expect(seen[first + 5]!.half).toBe(0);
    expect(seen[first + 5]!.whole).toBeGreaterThan(seen[first]!.half);
    expect(seen[first + 5]!.rows).toBe(seen[first]!.rows);
  });

  it('off again, it is gone in one step, and on again it opens afresh', () => {
    const r = rig(full, 0.2, -0.1);
    r.lens.setOn(true);
    run(r, 40);
    expect(r.lens.stats().rows).toBeGreaterThan(5);
    r.lens.setOn(false);
    expect(r.lens.ringVerts).toBe(0);
    r.host.reset();
    r.lens.overlay(r.host, r.map, r.f, 5, -1, false, W, H, S, r.age, 1);
    expect(r.host.drawn).toEqual([]);
    r.lens.setOn(true);
    step(r);
    expect(r.lens.stats()).toMatchObject({ open: 1, rows: 0 });
  });

  it('reduced motion: it is open, where the ray is, with its names whole, at once', () => {
    const r = rig(full, 0.2, -0.1);
    r.lens.reduced = true;
    r.lens.setOn(true);
    step(r);
    expect(r.lens.stats().open).toBe(3);
    expect(r.lens.stats().rows).toBeGreaterThan(5);
    expect(r.host.drawn.filter((q) => q.ink >= 8)).toEqual([]);
    r.f.pointX = -0.5; r.f.pointY = 0.4;
    step(r);
    expect(r.lens.stats().x).toBe(-0.5);
    expect(r.lens.stats().y).toBe(0.4);
  });
});

/* ────────────────────────── following ────────────────────────── */

describe('it follows the ray, however the ray arrives', () => {
  const full = mapOf(() => true);

  it('a ray that moves is followed, sprung: part of the way in a frame, there in a fifth of a second', () => {
    const r = rig(full, 0, 0);
    r.lens.setOn(true);
    run(r, 30);
    r.f.pointX = 0.5; r.f.pointY = 0.3;
    step(r);
    const one = r.lens.stats().x;
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThan(0.3);
    run(r, 5);
    expect(r.lens.stats().x).toBeGreaterThan(0.35);
    run(r, 60);
    expect(r.lens.stats().x).toBe(0.5);
    expect(r.lens.stats().y).toBe(0.3);
  });

  it('with no pointer the ray is the middle of the view: the keyboard\'s', () => {
    const r = rig(full, 0.6, 0.6);
    r.lens.setOn(true);
    run(r, 30);
    r.f.pointing = false;
    run(r, 60);
    expect(r.lens.stats().x).toBe(0);
    expect(r.lens.stats().y).toBe(0);
    expect(r.lens.stats().rows).toBeGreaterThan(5);
  });

  it('a simulation that is paused holds it: the clock it follows on is the frame\'s `sim`', () => {
    const r = rig(full, 0, 0);
    r.lens.setOn(true);
    run(r, 30);
    r.f.pointX = 0.5;
    step(r);
    const held = r.lens.stats().x;
    // The frames go on (their own time moves), the simulation's clock does not.
    for (let i = 0; i < 30; i++) {
      r.f.now = r.t + i * FRAME;
      r.lens.begin(r.f, g, r.map.entryAt, false);
      expect(r.lens.stats().x).toBe(held);
    }
  });

  it('without a simulation clock on the frame it runs on the frame\'s own time: what a renderer not yet wired gives it', () => {
    // (Held in the source, not by handing it a frame of another shape: see `frameAt`.)
    const lens = readFileSync('src/renderer/hologram/lens-layer.ts', 'utf8');
    expect(lens).toContain('const now = f.sim !== undefined ? f.sim : f.now;');
    expect(lens.match(/f\.now/g)?.length).toBe(1);
  });
});

/* ────────────────────────── what it never covers ────────────────────────── */

describe('it never hides what is under it', () => {
  const maps: [string, WorldMap][] = [['a full globe', mapOf(() => true)], ['half of one', mapOf((s) => (s * 7919) % 2 === 0)], ['a sparse one', mapOf((s) => (s * 7919) % 11 === 0)]];
  const rays: [number, number][] = [[0, 0], [0.21, -0.09], [-0.4, 0.3], [0.93, -0.12], [-0.93, 0.5], [0.1, 0.9], [0.05, -0.9], [0.9, 0.86], [-0.9, -0.86], [0.55, 0.62]];

  it.each(maps)('%s: nothing it draws touches a tile of the region, wherever the ray is', (_name, map) => {
    let rows = 0, checked = 0;
    for (const [x, y] of rays) {
      const r = rig(map, x, y);
      r.lens.setOn(true);
      run(r, 40);
      const set = (r.lens as unknown as { set: { slots: Int32Array; inside: number; count: number } }).set;
      const region = [...set.slots.slice(0, set.inside)].map((slot) => r.host.tiles.get(slot)).filter((t): t is Rect => t !== undefined);
      const near = [...set.slots.slice(0, set.count)].map((slot) => r.host.tiles.get(slot)).filter((t): t is Rect => t !== undefined);
      for (const q of r.host.drawn) {
        for (const tile of region) { expect(touch(q, tile), `ray ${x},${y}: ${JSON.stringify(q)} on tile ${JSON.stringify(tile)}`).toBe(false); checked++; }
      }
      // The region itself is taken first (so idle cards give way over it), and no column and no plate is put on it.
      if (set.inside > 0 || r.host.claims.length) {
        const [box, ...rest] = r.host.claims;
        for (const tile of region) expect(tile.x >= box!.x && tile.y >= box!.y && tile.x + tile.w <= box!.x + box!.w && tile.y + tile.h <= box!.y + box!.h).toBe(true);
        for (const other of rest) expect(touch(other, box!), `ray ${x},${y}`).toBe(false);
        // The columns and the plate are apart from each other too.
        for (let a = 0; a < rest.length; a++) for (let b = a + 1; b < rest.length; b++) expect(touch(rest[a]!, rest[b]!)).toBe(false);
      }
      // A leader's level line out of the region meets no tile at all, the region's or its neighbours': it is cut at each.
      const thin = r.host.drawn.filter((q) => q.u < 0 && q.h === S && q.w > 0);
      const box = r.host.claims[0];
      if (box) for (const q of thin) {
        if (q.x < box.x || q.x + q.w > box.x + box.w) continue;
        for (const tile of near) expect(touch(q, tile), `ray ${x},${y}: leader ${JSON.stringify(q)} on ${JSON.stringify(tile)}`).toBe(false);
      }
      rows += r.lens.stats().rows;
      expect(r.lens.stats().rows).toBe(r.lens.stats().seen);
      expect(r.lens.stats().dropped).toBe(0);
    }
    expect(rows).toBeGreaterThan(8);
    expect(checked).toBeGreaterThan(1000);
  });

  it('everything is on the canvas and on the label\'s own pixel grid: whole pixels, a whole multiple', () => {
    const map = mapOf(() => true);
    let drawn = 0;
    for (const [x, y] of rays) {
      const r = rig(map, x, y);
      r.lens.setOn(true);
      run(r, 40);
      for (const q of r.host.drawn) {
        for (const v of [q.x, q.y, q.w, q.h]) { expect(Number.isInteger(v)).toBe(true); expect(v % S, JSON.stringify(q)).toBe(0); }
        expect(q.w).toBeGreaterThan(0);
        expect(q.h).toBeGreaterThan(0);
        // A leader may run to the edge of the picture after a tile that is half off it; nothing else leaves the canvas.
        if (q.w > S && q.h > S) { expect(q.x).toBeGreaterThanOrEqual(0); expect(q.y).toBeGreaterThanOrEqual(0); expect(q.x + q.w).toBeLessThanOrEqual(W); expect(q.y + q.h).toBeLessThanOrEqual(H); }
        // A glyph is the atlas's cell at a whole multiple: 16 x 32 (a letter at twice), 14 x 14 (a sign or a swatch at twice), 28 x 28 (an icon at four times).
        if (q.u >= 0) expect([`${8 * S}x${FONT_CELL_H * S}`, `${ICON * S}x${ICON * S}`, `${ICON * 2 * S}x${ICON * 2 * S}`]).toContain(`${q.w}x${q.h}`);
        drawn++;
      }
    }
    expect(drawn).toBeGreaterThan(2000);
  });
});

/* ────────────────────────── the rows and the plate ────────────────────────── */

describe('what it says', () => {
  it('a row for every file in the region, and the plate for the one under the ray', () => {
    const map = mapOf(() => true);
    const r = rig(map, 0.21, -0.09);
    r.lens.setOn(true);
    run(r, 40);
    const stats = r.lens.stats();
    expect(stats.inside).toBeGreaterThanOrEqual(7);
    expect(stats.rows).toBe(stats.inside);
    expect(stats.plate).toBe(true);
    expect(stats.held).toBe(0);
    // Two columns and the plate, after the region: four places taken.
    expect(r.host.claims.length).toBe(4);
    // The file under the ray is drawn in white, and is the only one that is.
    const white = r.host.drawn.filter((q) => q.u >= 0 && q.ink === 6 && q.h === FONT_CELL_H * S);
    const hover = under(r);
    const name = slotFacts(map, hover)!.name.toUpperCase();
    // Its name in its row, and again as the plate's title.
    expect(white.length).toBe(name.replace(/ /g, '').length * 2);
  });

  it('over ground with no file: the ring, no rows, and the words for it', () => {
    const map = mapOf((s) => s < 40);
    const r = rig(map, 0, 0);
    r.lens.setOn(true);
    run(r, 40);
    expect(r.lens.stats()).toMatchObject({ inside: 0, rows: 0, plate: true });
    expect(r.lens.ringVerts).toBe(LENS_RING_VERTS);
    const letters = r.host.drawn.filter((q) => q.u >= 0);
    expect(letters.length).toBe(LENS_EMPTY.replace(/ /g, '').length);
    // In order, they spell it.
    const cells = [...LENS_EMPTY.replace(/ /g, '')].map((ch) => fontOrigin(ch.charCodeAt(0))[0]);
    expect(letters.map((q) => q.u)).toEqual(cells);
  });

  it('a file that does not resolve is struck through in its row and on the plate, and never left out', () => {
    const map = mapOf(() => true, (e) => { if (e.slot % 2 === 0) e.missing = true; });
    const r = rig(map, 0.21, -0.09);
    for (let slot = 0; slot < g.n; slot += 2) r.host.bits.set(slot, TOUCH.missing);
    r.lens.setOn(true);
    run(r, 40);
    // The strike is the atlas's broken mark, the size of the glyph it is laid over (a letter in that column of the atlas is not square).
    const struck = r.host.drawn.filter((q) => q.u === 120 && q.w === q.h);
    const broken = [...Array(r.lens.stats().inside).keys()].filter((i) => (r.lens as unknown as { set: { slots: Int32Array } }).set.slots[i]! % 2 === 0).length;
    expect(broken).toBeGreaterThan(0);
    expect(struck.length).toBe(broken + (under(r) % 2 === 0 ? 1 : 0));
    expect(r.lens.stats().rows).toBe(r.lens.stats().inside);
  });

  it('the ray on a card: the wall behind does not answer, and the plate stands beside the card', () => {
    const map = mapOf(() => true);
    const r = rig(map, 0, 0);
    r.host.cards.push({ x: 800, y: 440, w: 320, h: 200, holds: true });
    r.onCard = true;
    r.hover = 1234;
    r.lens.setOn(true);
    run(r, 40);
    expect(r.lens.ringVerts).toBe(0);
    expect(r.lens.stats()).toMatchObject({ inside: 0, rows: 0, plate: true });
    const plate = r.host.claims.at(-1)!;
    expect(touch(plate, { x: 800, y: 440, w: 320, h: 200, u: 0, ink: 0 })).toBe(false);
  });

  it('a card that does not yield is kept clear of: the rows go to the other side, the plate somewhere else; with nowhere, they are not drawn', () => {
    const map = mapOf(() => true);
    const free = rig(map, 0, 0);
    free.lens.setOn(true);
    run(free, 40);
    const [, left, right, plate] = free.host.claims;
    expect(left!.x).toBeLessThan(right!.x);

    // A card that holds where the right column was.
    const one = rig(map, 0, 0);
    one.host.cards.push({ ...right!, holds: true });
    one.lens.setOn(true);
    run(one, 40);
    expect(one.lens.stats().rows).toBe(one.lens.stats().inside);
    for (const c of one.host.claims.slice(1)) expect(touch(c, { ...right!, u: 0, ink: 0 })).toBe(false);

    // An idle card there is not kept clear of: it gives way (the orbit layer reads what was taken).
    const idle = rig(map, 0, 0);
    idle.host.cards.push({ ...right!, holds: false });
    idle.lens.setOn(true);
    run(idle, 40);
    expect(idle.host.claims[2]).toEqual(right);

    // A card that holds where the plate was: the plate is somewhere else.
    const moved = rig(map, 0, 0);
    moved.host.cards.push({ ...plate!, holds: true });
    moved.lens.setOn(true);
    run(moved, 40);
    expect(moved.lens.stats().plate).toBe(true);
    expect(touch(moved.host.claims.at(-1)!, { ...plate!, u: 0, ink: 0 })).toBe(false);

    // The whole canvas under a card that holds: no rows, no plate, and it says so.
    const none = rig(map, 0, 0);
    none.host.cards.push({ x: 0, y: 0, w: W, h: H, holds: true });
    none.lens.setOn(true);
    run(none, 40);
    expect(none.lens.stats()).toMatchObject({ rows: 0, plate: false, held: 2 });
    expect(none.host.drawn).toEqual([]);
  });
});

/* ────────────────────────── cost ────────────────────────── */

describe('a frame of it', () => {
  /** A host that writes nothing down: what is measured is the lens. */
  class Quiet extends Host {
    count = 0;
    override reset(): void { this.count = 0; }
    override locate(slot: number, out: Int32Array): boolean {
      const pose = this.f.pose, vp = pose.viewProj;
      const x = g.xyz[slot * 3]! * pose.mirror * pose.sphere, y = g.xyz[slot * 3 + 1]! * pose.sphere, z = g.xyz[slot * 3 + 2]! * pose.sphere;
      const w = vp[3]! * x + vp[7]! * y + vp[11]! * z + vp[15]!;
      if (w < pose.near * 1.5) return false;
      const nx = (vp[0]! * x + vp[4]! * y + vp[8]! * z + vp[12]!) / w, ny = (vp[1]! * x + vp[5]! * y + vp[9]! * z + vp[13]!) / w;
      if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return false;
      out[0] = Math.floor((nx * 0.5 + 0.5) * this.f.width - 4) * K; out[1] = Math.floor((ny * 0.5 + 0.5) * this.f.height - 4) * K; out[2] = 18;
      return true;
    }
    override rect(): void { this.count++; }
    override quad(): void { this.count++; }
    override claim(): void { this.count++; }
    override against(): number { return 0; }
  }

  it('makes no garbage: the ray still on a file, and the ray moving over files it has met', () => {
    const map = mapOf(() => true);
    const r = rig(map, 0.21, -0.09);
    const quiet = new Quiet(r.f);
    r.lens.setOn(true);
    const hover = (() => { run(r, 40); return under(r); })();
    const xs = new Float64Array(256), ys = new Float64Array(256);
    for (let i = 0; i < 256; i++) { xs[i] = 0.4 * Math.cos((i / 256) * Math.PI * 2); ys[i] = 0.3 * Math.sin((i / 256) * Math.PI * 2); }
    const t = new Float64Array([r.t]);
    const frame = (moving: boolean) => (i: number): void => {
      if (moving) { r.f.pointX = xs[i & 255]!; r.f.pointY = ys[i & 255]!; }
      t[0] = t[0]! + FRAME;
      r.f.now = t[0]!; r.f.sim = t[0]!;
      r.lens.begin(r.f, g, map.entryAt, false);
      quiet.reset();
      r.lens.overlay(quiet, map, r.f, hover, -1, false, W, H, S, r.age, 1);
    };
    const still = heapMoved(4000, frame(false));
    expect(quiet.count).toBeGreaterThan(200);
    // One boxed number a frame would be 64 KB a batch; a string a frame, far more.
    expect(still).toBeLessThan(24 * 1024);
    const moving = heapMoved(4096, frame(true));
    expect(moving).toBeLessThan(24 * 1024);
  });

  it('costs tens of microseconds: far inside the half millisecond a layer may add', () => {
    const map = mapOf(() => true);
    const r = rig(map, 0.21, -0.09);
    const quiet = new Quiet(r.f);
    r.lens.setOn(true);
    run(r, 40);
    const hover = under(r);
    const one = (i: number): void => {
      r.f.pointX = 0.4 * Math.cos(i * 0.02); r.f.pointY = 0.3 * Math.sin(i * 0.02);
      r.t += FRAME; r.f.now = r.t; r.f.sim = r.t;
      r.lens.begin(r.f, g, map.entryAt, false);
      quiet.reset();
      r.lens.overlay(quiet, map, r.f, hover, -1, false, W, H, S, r.age, 1);
    };
    for (let i = 0; i < 3000; i++) one(i);
    const times: number[] = [];
    for (let k = 0; k < 40; k++) {
      const a = performance.now();
      for (let i = 0; i < 500; i++) one(k * 500 + i);
      times.push((performance.now() - a) / 500);
    }
    times.sort((x, y) => x - y);
    console.log(`\nTHE LENS, one frame of its own (follow, find, lay out, write every quad; twelve rows and a plate): ${(times[20]! * 1000).toFixed(1)} us p50, ${(times[37]! * 1000).toFixed(1)} us p95\n`);
    expect(times[37]!).toBeLessThan(0.25);
  });
});

/* ────────────────────────── mounted ────────────────────────── */

describe('in the world layer', () => {
  const layer = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
  const lens = readFileSync('src/renderer/hologram/lens-layer.ts', 'utf8');

  it('off, it costs one test a frame; on, it is called at the layer\'s own three moments and nowhere else', () => {
    expect(layer).toContain('setLens(on: boolean): void {\n    if (on === this.lens.on) return;\n    this.lens.setOn(on);');
    // One name for one file: the old plate's words are not even made while the lens is on, and are made again when it goes off.
    expect(layer).toContain('this.hoverLabel = on ? null : this.labelOf(this.hover);');
    expect(layer.match(/this\.hoverLabel = this\.lens\.on \? null : this\.labelOf\(/g)?.length).toBe(2);
    expect(layer).toContain('get lensOn(): boolean { return this.lens.on; }');
    const begin = layer.slice(layer.indexOf('  begin(f: WorldFrame): boolean {'), layer.indexOf('  setTarget('));
    expect(begin).toContain('if (this.lens.on) {\n      if (this.shown >= 1 && f.pose.inside) this.lens.begin(f, this.graph, this.map.entryAt, this.rayOnCard);\n      else this.lens.rest();\n    }');
    expect(layer.match(/this\.lens\.begin\(/g)?.length).toBe(1);
    expect(layer.match(/this\.lens\.overlay\(/g)?.length).toBe(1);
    const overlay = layer.slice(layer.indexOf('  drawOverlay('), layer.indexOf('  stats(): WorldStats'));
    expect(overlay).toContain('const lens = this.lens.on;\n    if (lens) {');
    // With the lens on, the file under the ray is named by the lens: its old plate is not drawn as well.
    expect(overlay).toContain('if (!lens && this.hover >= 0 && this.hoverLabel && !hoverNamed)');
    // The ring is drawn ON the surface with the borders, before the tiles: under them.
    const surface = layer.slice(layer.indexOf('  drawSurface(): void {'), layer.indexOf('  drawTiles('));
    expect(surface).toContain('this.globe.drawSurface(this.lensRing, gl.LINES, ring, this.shown);');
    expect(layer.indexOf('this.lensRing, gl.LINES')).toBeLessThan(layer.indexOf('gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);'));
    // Still one instanced draw, one atlas, no filter.
    expect(layer.match(/drawArraysInstanced/g)?.length).toBe(1);
    expect(layer.match(/gl\.NEAREST/g)?.length).toBe(2);
  });

  it('reads no clock of its own, no file, and nothing but the map and the frame', () => {
    const code = lens.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const banned of ['Date.now', 'performance.', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'new Date', 'window.', 'document.', 'fetch(', 'readFile', 'require(', 'localStorage', 'getContext(', 'fillText']) {
      expect(code, banned).not.toContain(banned);
    }
    // The clock is the frame's: the simulation's when the frame carries it.
    expect(lens).toContain('const now = f.sim !== undefined ? f.sim : f.now;');
    expect(layer).toContain('sim?: number;');
    // The ray is the frame's: a mouse's, a key's and a hand's arrive there the same way.
    expect(lens).toContain('sp[LS.TO_X] = f.pointing ? f.pointX : 0;');
    expect(lens).toContain('sp[LS.TO_Y] = f.pointing ? f.pointY : 0;');
    // The plate's words are made from `slotFacts`, which has no content to give.
    expect(lens).toContain('const facts = slotFacts(map, hover);');
    expect(lens.match(/lensLines\(/g)?.length).toBe(1);
  });

  it('a name is whole pixels of the font\'s own bitmap: the atlas, by texel; half of itself is every second of them', () => {
    const { vertex, fragment } = WORLD_PROGRAMS.label;
    expect(vertex).toContain('vInk = ink & 7;');
    expect(vertex).toContain('vHalf = ink / 8;');
    expect(fragment).toContain('if (vUv.x >= 0.0 && texelFetch(uAtlas, ivec2(floor(vUv)), 0).r < 0.5) discard;');
    expect(fragment).toContain('if (vHalf != 0 && vUv.x >= 0.0 && ((int(floor(vUv.x)) + int(floor(vUv.y))) & 1) != 0) discard;');
    expect(fragment).toContain('o = vec4(uPalette[clamp(vInk, 0, 6)], 1.0);');
    for (const banned of ['texture(', 'mix(', 'smoothstep(', 'fwidth', 'dFdx']) expect(fragment).not.toContain(banned);
  });
});

/* ────────────────────────── whose touch ────────────────────────── */

describe('whose touch: three signs in the corners of the 9 x 9', () => {
  it('each is on the clear ring round the icon: on no icon, on no frame, and no two share a pixel', () => {
    expect(TOUCH_SIGNS.map((s) => s.who)).toEqual(['agent', 'you', 'node']);
    const seen = new Set<string>();
    for (const sign of TOUCH_SIGNS) {
      for (const [x, y] of [sign.corner, ...sign.arms]) {
        // Inside the frame's ring (0 and 10), outside the icon (2 to 8): the ring between them.
        expect(x === 1 || x === TILE - 2 || y === 1 || y === TILE - 2, `${sign.who} ${x},${y}`).toBe(true);
        expect(x >= 1 && x <= TILE - 2 && y >= 1 && y <= TILE - 2).toBe(true);
        expect(seen.has(`${x},${y}`)).toBe(false);
        seen.add(`${x},${y}`);
      }
      // A corner, and arms along the two sides that meet there.
      expect([1, TILE - 2]).toContain(sign.corner[0]);
      expect([1, TILE - 2]).toContain(sign.corner[1]);
      expect(sign.rows.length).toBe(ICON);
      for (const row of sign.rows) expect(row).toMatch(/^[#.]{7}$/);
    }
    // Three corners, each its own; the upper left is left free.
    expect(new Set(TOUCH_SIGNS.map((s) => s.corner.join())).size).toBe(3);
    expect(TOUCH_SIGNS.some((s) => s.corner[0] === 1 && s.corner[1] === 1)).toBe(false);
    // The board's is the long one.
    expect(TOUCH_SIGNS[2]!.arms.length).toBeGreaterThan(TOUCH_SIGNS[0]!.arms.length);
    expect(TOUCH_SIGNS[0]!.arms.length).toBe(TOUCH_SIGNS[1]!.arms.length);
  });

  it('a map that says nothing of them has no bit and no sign: it is the picture it was', () => {
    expect(touchBits(undefined, undefined, undefined)).toBe(0);
    expect(touchBits(0, Number.NaN, [])).toBe(0);
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) { expect(touchSignAt(x, y, 0)).toBe(false); expect(touchSignAt(x, y, TOUCH.missing)).toBe(false); }
    const layer = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
    expect(layer).toContain('const flags = (e.missing ? TOUCH.missing : 0) | touchBits(e.agentAt, e.youAt, e.nodes);');
    expect(TOUCH.missing).toBe(1);
  });

  it('each fact lights its own sign; of an agent\'s write and a change on disk, the older is its corner alone', () => {
    const lit = (bits: number): string[] => {
      const out: string[] = [];
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) if (touchSignAt(x, y, bits)) out.push(`${x},${y}`);
      return out;
    };
    const whole = (i: number): string[] => [TOUCH_SIGNS[i]!.corner, ...TOUCH_SIGNS[i]!.arms].map((p) => p.join()).sort();
    expect(touchBits(1000, undefined, undefined)).toBe(TOUCH.agent);
    expect(touchBits(undefined, 1000, undefined)).toBe(TOUCH.you);
    expect(touchBits(undefined, undefined, ['s1'])).toBe(TOUCH.node);
    expect(lit(TOUCH.agent).sort()).toEqual(whole(0));
    expect(lit(TOUCH.you).sort()).toEqual(whole(1));
    expect(lit(TOUCH.node).sort()).toEqual(whole(2));
    // Both: whoever touched it last has the whole tick.
    const agentLast = touchBits(2000, 1000, undefined), youLast = touchBits(1000, 2000, ['s1']);
    expect(agentLast).toBe(TOUCH.agent | TOUCH.you | TOUCH.youOlder);
    expect(youLast).toBe(TOUCH.agent | TOUCH.you | TOUCH.node | TOUCH.agentOlder);
    expect(lit(agentLast).sort()).toEqual([...whole(0), TOUCH_SIGNS[1]!.corner.join()].sort());
    expect(lit(youLast).sort()).toEqual([TOUCH_SIGNS[0]!.corner.join(), ...whole(1), ...whole(2)].sort());
    // At the same instant, both are whole.
    expect(touchBits(1000, 1000, undefined)).toBe(TOUCH.agent | TOUCH.you);
    // Every combination of what is known is told from every other by what is lit: nothing, an agent, the disk, an agent
    // then the disk, the disk then an agent; each with a node or without. (WHEN an agent wrote it alone is the fill's to say.)
    const looks = new Set<string>();
    for (const a of [undefined, 1000, 3000]) for (const y of [undefined, 2000]) for (const n of [undefined, ['s1']]) looks.add(lit(touchBits(a, y, n)).join(' '));
    expect(looks.size).toBe(10);
  });

  it('is the rule the shaders run: the table, written into the fragment shader, on the bits the vertex shader hands it', () => {
    const { vertex, fragment } = WORLD_PROGRAMS.tile;
    expect(vertex).toContain('bits += 4.0 * floor(aMeta.z / 2.0) + 128.0 * fill;');
    for (const sign of TOUCH_SIGNS) {
      const arms = sign.arms.map((arm) => `q == ivec2(${arm[0]}, ${arm[1]})`).join(' || ');
      const whole = sign.older ? `((bits & ${sign.older * 2}) == 0 && (${arms}))` : `(${arms})`;
      expect(fragment).toContain(`if ((bits & ${sign.bit * 2}) != 0 && (q == ivec2(${sign.corner[0]}, ${sign.corner[1]}) || ${whole})) return true;`);
    }
    // Cut INTO the clear ring: lit where the ring is dark, dark where it is lit (under the ray), and as bright as anything on the wall.
    expect(fragment).toContain('if (touched(q, bits)) { set = !set; mark = true; }');
    expect(fragment).toContain('float hi = mark && on > off ? 1.0 : on;');
    // Only on the ring between the frame and the icon.
    const gap = fragment.slice(fragment.indexOf('} else if (gap) {'), fragment.indexOf('ivec2 ic = q - 2;'));
    expect(gap).toContain('touched(q, bits)');
    expect(fragment.match(/touched\(q, bits\)/g)?.length).toBe(1);
    // The fill never lights a sign's own pixel away: a sign is `set`, the fill is what is not.
    expect(fragment.indexOf('float hi = mark')).toBeGreaterThan(fragment.indexOf('lo = max(off'));
  });

  it('a sign stands in a notch: its corner of the tile is cleared of the frame and the fill, never of the icon', () => {
    const { fragment } = WORLD_PROGRAMS.tile;
    expect(TOUCH_NOTCH).toBe(4);
    for (const sign of TOUCH_SIGNS) {
      const bits = sign.bit;
      const right = sign.corner[0] > 5, low = sign.corner[1] > 5;
      let cleared = 0;
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        const inCorner = (right ? x >= TILE - 4 : x < 4) && (low ? y >= TILE - 4 : y < 4);
        expect(touchNotchAt(x, y, bits), `${sign.who} ${x},${y}`).toBe(inCorner);
        expect(touchNotchAt(x, y, 0)).toBe(false);
        expect(touchNotchAt(x, y, TOUCH.missing)).toBe(false);
        if (inCorner) cleared++;
      }
      expect(cleared).toBe(16);
      // The corner pixel and the first of each arm are inside it: dark all round them.
      expect(touchNotchAt(sign.corner[0], sign.corner[1], bits)).toBe(true);
      const x = right ? `q.x >= ${TILE - 4}` : 'q.x < 4', y = low ? `q.y >= ${TILE - 4}` : 'q.y < 4';
      expect(fragment).toContain(`if ((bits & ${sign.bit * 2}) != 0 && ${x} && ${y}) return true;`);
    }
    // Out of the frame's ring, and out of the fill; the icon's own pixels are drawn as they are.
    expect(fragment).toContain('bool notch = bits >= 4 && notched(q, bits);');
    expect(fragment).toContain('if (notch) inner = false;');
    expect(fragment).toContain('set = !notch && lit(ivec2(');
    expect(fragment.match(/notched\(q, bits\)/g)?.length).toBe(1);
    const icon = fragment.slice(fragment.indexOf('ivec2 ic = q - 2;'), fragment.indexOf('if (vLook.w >= 0.0'));
    expect(icon).not.toContain('notch');
    // A tile with no sign asks nothing: `bits` under 4 is only broken and under-the-ray.
    expect(4).toBe(TOUCH.agent * 2);
  });

  it('the legends are in the atlas under the font: the five fills and the three signs, as written', () => {
    const atlas = bakeAtlas();
    expect(ATLAS_H).toBeGreaterThanOrEqual(EXTRA_Y + ICON);
    expect(EXTRA_Y).toBe(FONT_Y + (Math.floor((FONT_LAST - 32) / 16) + 1) * FONT_CELL_H);
    const cell = (x0: number, y0: number): string[] => Array.from({ length: ICON }, (_, y) => Array.from({ length: ICON }, (_, x) => (atlas[(y0 + y) * ATLAS_W + x0 + x] ? '#' : '.')).join(''));
    let lit = 0;
    for (let q = 0; q < SWATCHES; q++) {
      const rows = swatchRows(q);
      expect(cell(...swatchOrigin(q))).toEqual(rows);
      // A box, and inside it the fill's own mask.
      for (let y = 1; y < ICON - 1; y++) for (let x = 1; x < ICON - 1; x++) expect(rows[y]![x] === '#').toBe(fillLit(x - 1, y - 1, q));
      expect(rows[0]).toBe('#######');
      lit += rows.join('').split('#').length - 1;
    }
    expect(swatchRows(0).join('').split('#').length - 1).toBe(24);
    expect(swatchRows(4).join('')).toBe('#'.repeat(49));
    TOUCH_SIGNS.forEach((sign, i) => {
      expect(signOrigin(i)).toEqual([(SWATCHES + i) * ICON_PITCH, EXTRA_Y]);
      expect(cell(...signOrigin(i))).toEqual([...sign.rows]);
      lit += sign.rows.join('').split('#').length - 1;
    });
    // Nothing else is under the font.
    let under = 0;
    for (let i = EXTRA_Y * ATLAS_W; i < atlas.length; i++) if (atlas[i]) under++;
    expect(under).toBe(lit);
  });

  it('the lens says them in words and shows them where they sit on a pin', () => {
    const map = mapOf((s) => s % 3 === 0, (e) => { e.agentAt = NOW - 3_600_000; e.youAt = NOW - 86_400_000; e.nodes = ['s1_repo']; });
    const facts = slotFacts(map, 0)!;
    expect(facts).toMatchObject({ agentAt: NOW - 3_600_000, youAt: NOW - 86_400_000, nodes: ['s1_repo'], useCount: 1 });
    expect(slotFacts(mapOf((s) => s === 0), 0)).not.toHaveProperty('agentAt');
    const r = rig(map, 0, 0);
    for (let slot = 0; slot < g.n; slot += 3) r.host.bits.set(slot, touchBits(NOW - 3_600_000, NOW - 86_400_000, ['s1_repo']));
    r.lens.setOn(true);
    run(r, 40);
    // On the plate: the three legends from the atlas, in the order of the lines (the newest first), beside the fill's.
    const legends = r.host.drawn.filter((q) => q.u >= 0 && q.w === ICON * S && q.h === ICON * S).map((q) => q.u / ICON_PITCH);
    expect(legends.length).toBe(4);
    expect(legends.slice(1)).toEqual([SWATCHES + 0, SWATCHES + 1, SWATCHES + 2]);
    expect(legends[0]).toBeLessThan(SWATCHES);
    // In each row: ticks round the glyph, in white. An agent's whole (two rectangles), the disk's older (one), the node's whole (two).
    const rows = r.lens.stats().rows;
    expect(rows).toBeGreaterThan(1);
    const ticks = r.host.drawn.filter((q) => q.u < 0 && q.ink === 6 && (q.w === S || q.h === S) && q.w <= 9 * S && q.h <= 9 * S && !(q.h === (LENS.rowH - 4) * S));
    expect(ticks.length).toBeGreaterThanOrEqual(rows * 5);
  });

  it('the size the lens gives a tile is the size the shader gives it', () => {
    for (let pitch = 0; pitch <= 80; pitch += 0.25) expect(tileSize(pitch)).toBe(tileLod(pitch).size);
    expect(tileSize(Number.NaN)).toBe(1);
    const layer = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
    expect(layer).toContain('const size = !(pitch >= TIER.dot) ? 1 : pitch < TIER.mini ? 2 : pitch < TIER.bare ? MINI : pitch < TIER.tile ? BARE : TILE * Math.max(1, Math.min(TIER.maxScale, Math.floor(pitch / TIER.step)));');
  });
});
