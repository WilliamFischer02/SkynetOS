import { describe, expect, it } from 'vitest';
import { HOLOGRAM_FAULT_PALETTE, HOLOGRAM_PALETTE } from '../packages/shared/hologram.js';
import { FAULT } from '../packages/shared/palette.js';
import { dotRadius, layoutGraph, type VaultNode } from '../packages/shared/vault-graph.js';
import {
  DEPTH_CORE,
  DEPTH_FLOOR,
  EXTERIOR,
  LOOSE,
  OUTER_VISIBILITY,
  PixelFrame,
  SHELL_MIN_LINKED,
  SHELL_PART,
  classifyCloud,
  depthVisibility,
  dotDiameter,
  dotShade,
  outerDiameter,
  pixelOf,
  rasteriseCloud,
  relativeBrightness,
  type CloudPalette,
  type CloudScene,
  type CloudView
} from '../packages/shared/vault-raster.js';

/**
 * CLARITY (William, 2026-12-05): "make unconnected or exterior dots half opacity and smaller, vary
 * the scale of all dots to a higher degree ... a dynamic dot opacity thing that lowers opacity at the
 * parts of the dot matrix closest to user ... and farthest from the user ... with the innermost dots
 * remaining closes to 100 opacity". Opacity in whole pixels: a darker step of the same palette, or an
 * ordered dither of the dot's own pixels, never a blended colour.
 */

const hologram = (colours: readonly string[]): CloudPalette => ({
  bg: pixelOf(colours[0]!), line: pixelOf(colours[2]!), dim: pixelOf(colours[3]!), ink: pixelOf(colours[4]!),
  bright: pixelOf(colours[6]!), text: pixelOf(colours[5]!), copper: pixelOf(HOLOGRAM_FAULT_PALETTE[3]), copperDark: pixelOf(HOLOGRAM_FAULT_PALETTE[2]), fault: pixelOf(FAULT)
});
const BLUE = hologram(HOLOGRAM_PALETTE);
const AMBER = hologram(HOLOGRAM_FAULT_PALETTE);
// The console's --cx-* colours, as test/vault-raster.test.ts has them.
const CONSOLE: CloudPalette = {
  bg: pixelOf('#04090f'), line: pixelOf('#12466e'), dim: pixelOf('#4f8fb8'), ink: pixelOf('#48c8f0'), bright: pixelOf('#b8f4ff'),
  text: pixelOf('#b9dcec'), copper: pixelOf('#c08a3e'), copperDark: pixelOf('#7a5423'), fault: pixelOf('#d2453b')
};

type Dot = Pick<VaultNode, 'kind' | 'state'>;
const note: Dot = { kind: 'note', state: 'read' };

describe('depth: the middle of the cloud at full, its front and back dimmer', () => {
  it('is full through the middle band, symmetric, and falls to about 40% at the front and back', () => {
    for (const z of [0, 0.1, -0.2, DEPTH_CORE, -DEPTH_CORE]) expect(depthVisibility(z)).toBe(1);
    expect(DEPTH_FLOOR).toBeGreaterThanOrEqual(0.35);
    expect(DEPTH_FLOOR).toBeLessThanOrEqual(0.45);
    expect(depthVisibility(1)).toBeCloseTo(DEPTH_FLOOR, 9);
    expect(depthVisibility(-1)).toBeCloseTo(DEPTH_FLOOR, 9);
    expect(depthVisibility(3)).toBeCloseTo(DEPTH_FLOOR, 9);
    let last = 1;
    for (let z = 0; z <= 1.0001; z += 0.05) {
      const v = depthVisibility(z);
      expect(v).toBeLessThanOrEqual(last + 1e-12);
      expect(depthVisibility(-z)).toBeCloseTo(v, 12);
      last = v;
    }
    expect(depthVisibility(Number.NaN)).toBe(1);
  });
});

describe('unconnected and exterior: which dots are outside the linked core', () => {
  // Fifty linked notes in a chain with cross links, and ten with no link at all.
  const linked = 50;
  const loose = 10;
  const n = linked + loose;
  const paths = Array.from({ length: n }, (_, i) => `n${String(i).padStart(2, '0')}.md`);
  const edges: [number, number][] = [];
  for (let i = 1; i < linked; i++) edges.push([i - 1, i]);
  for (let i = 0; i + 5 < linked; i += 5) edges.push([i, i + 5]);
  const positions = layoutGraph(paths, edges);

  it('UNCONNECTED is a note with no link in or out; EXTERIOR is the outermost fifth of the linked core, by distance from the centre', () => {
    const flags = new Uint8Array(n);
    const radius = classifyCloud(positions, n, edges, flags, new Float32Array(n));
    const dist = (i: number): number => Math.hypot(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
    for (let i = 0; i < n; i++) expect(Boolean(flags[i]! & LOOSE)).toBe(i >= linked);
    const outer = [...Array(linked).keys()].filter((i) => flags[i]! & EXTERIOR);
    const inner = [...Array(linked).keys()].filter((i) => !(flags[i]! & EXTERIOR));
    expect(outer.length).toBe(linked - Math.ceil(linked * (1 - SHELL_PART)));
    expect(Math.min(...outer.map(dist))).toBeGreaterThan(Math.max(...inner.map(dist)));
    // A loose note is never also counted as exterior: it is outside already.
    for (let i = linked; i < n; i++) expect(flags[i]! & EXTERIOR).toBe(0);
    // The cloud's radius, for the depth: the furthest point from the centre.
    expect(radius).toBeCloseTo(Math.max(...[...Array(n).keys()].map(dist)), 5);
  });

  it('holds as the cloud turns: it is a property of where the notes sit, not of the view', () => {
    // Distances from the centre do not change with a turn; the rule reads nothing else.
    const turned = new Float64Array(positions.length);
    const c = Math.cos(1.1);
    const s = Math.sin(1.1);
    for (let i = 0; i < n; i++) {
      turned[i * 3] = positions[i * 3]! * c + positions[i * 3 + 2]! * s;
      turned[i * 3 + 1] = positions[i * 3 + 1]!;
      turned[i * 3 + 2] = -positions[i * 3]! * s + positions[i * 3 + 2]! * c;
    }
    const a = new Uint8Array(n);
    const b = new Uint8Array(n);
    classifyCloud(positions, n, edges, a, new Float32Array(n));
    classifyCloud(turned, n, edges, b, new Float32Array(n));
    expect(Array.from(b)).toEqual(Array.from(a));
  });

  it('no core, nothing set apart: with fewer linked notes than that (a repo whose markdown hardly links), no dot is unconnected or exterior', () => {
    // Nine linked notes and thirty with no link: dimming the thirty would only dim the whole picture.
    const few = SHELL_MIN_LINKED - 1;
    const all = few + 30;
    const e: [number, number][] = [];
    for (let i = 1; i < few; i++) e.push([i - 1, i]);
    const p = layoutGraph(Array.from({ length: all }, (_, i) => `${i}.md`), e);
    const flags = new Uint8Array(all);
    classifyCloud(p, all, e, flags, new Float32Array(all));
    expect(Array.from(flags).every((f) => (f & (EXTERIOR | LOOSE)) === 0)).toBe(true);
  });

  it('a link to itself or to a note that is not there links nothing', () => {
    // A chain of twelve (a core), then a note linked only to itself and one linked only to a note that is not there.
    const n = 14;
    const e: [number, number][] = [];
    for (let i = 1; i < 12; i++) e.push([i - 1, i]);
    e.push([12, 12], [13, 99]);
    const p = layoutGraph(Array.from({ length: n }, (_, i) => `${i}.md`), e);
    const flags = new Uint8Array(n);
    classifyCloud(p, n, e, flags, new Float32Array(n));
    expect(Array.from(flags).map((f) => f & LOOSE)).toEqual([...Array<number>(12).fill(0), LOOSE, LOOSE]);
  });
});

describe('size: more steps between the least and the most used note', () => {
  const counts = [0, 1, 2, 3, 4, 6, 8, 12];

  it('a whole-pixel diameter from one pixel (never used) to the largest (the top of the scale), never shrinking as use grows', () => {
    expect(dotDiameter(0, 12, 7)).toBe(1);
    expect(dotDiameter(-3, 12, 7)).toBe(1);
    expect(dotDiameter(Number.NaN, 12, 7)).toBe(1);
    expect(dotDiameter(12, 12, 7)).toBe(7);
    expect(dotDiameter(400, 12, 7)).toBe(7);
    expect(dotDiameter(1, 12, 7)).toBeGreaterThanOrEqual(2);
    let last = 0;
    for (let c = 0; c <= 30; c++) {
      const d = dotDiameter(c, 12, 7);
      expect(Number.isInteger(d)).toBe(true);
      expect(d).toBeGreaterThanOrEqual(last);
      last = d;
    }
  });

  it('tells more counts apart than the old radius scale did, on the same counts', () => {
    const before = new Set(counts.map((c) => 2 * dotRadius(c, 12, 3) + 1));
    const after = new Set(counts.map((c) => dotDiameter(c, 12, 7)));
    expect(after.size).toBeGreaterThan(before.size);
    expect(after.size).toBeGreaterThanOrEqual(6);
  });

  it('an unconnected or exterior dot is smaller than a linked inner one of the same weight, and a used one never shrinks to the never-used pixel', () => {
    for (let d = 3; d <= 9; d++) expect(outerDiameter(d, 5)).toBeLessThan(d);
    for (let d = 2; d <= 9; d++) expect(outerDiameter(d, 1)).toBeGreaterThanOrEqual(2);
    expect(outerDiameter(1, 0)).toBe(1);
  });
});

describe('opacity in whole pixels: a darker step of the palette, or half the dot\'s pixels', () => {
  const rel = [1, 0.62, 0.32];

  it('never brighter for less visibility; full visibility is the top step at full; a small dot is never dithered', () => {
    const value = (code: number): number => rel[code >> 1]! * (code & 1 ? 0.5 : 1);
    expect(dotShade(1, rel, 3, true)).toBe(0);
    let last = Infinity;
    for (let v = 1; v >= 0; v -= 0.02) {
      const now = value(dotShade(v, rel, 3, true));
      expect(now).toBeLessThanOrEqual(last + 1e-12);
      last = now;
      expect(dotShade(v, rel, 3, false) & 1).toBe(0);
    }
    // Half: half the dot's pixels in the top colour, or the step nearest half.
    expect(value(dotShade(OUTER_VISIBILITY, rel, 3, true))).toBeCloseTo(0.5, 1);
  });

  it('reads brightness from the palette itself, so the amber palette is ranked as the blue one is', () => {
    for (const p of [BLUE, AMBER, CONSOLE]) {
      const ink = relativeBrightness(p.ink, p.bg, p.ink);
      const dim = relativeBrightness(p.dim, p.bg, p.ink);
      const line = relativeBrightness(p.line, p.bg, p.ink);
      expect(ink).toBeCloseTo(1, 9);
      expect(dim).toBeLessThan(ink);
      expect(line).toBeLessThan(dim);
      expect(line).toBeGreaterThan(0);
    }
  });

  it('a dot of any whole diameter is round and whole; half density lights about half its pixels and always its centre', () => {
    const lit = (d: number, density = 1): { count: number; frame: PixelFrame } => {
      const frame = new PixelFrame(24, 24);
      frame.dot(12, 12, d, 1, density);
      return { count: frame.data.filter((p) => p === 1).length, frame };
    };
    expect(lit(1).count).toBe(1);
    expect(lit(2).count).toBe(4);
    expect(lit(4).count).toBe(12);
    // An odd diameter is the old disc of that radius, pixel for pixel.
    for (const r of [1, 2, 3, 4]) {
      const disc = new PixelFrame(24, 24);
      disc.disc(12, 12, r, 1);
      expect(Array.from(lit(2 * r + 1).frame.data)).toEqual(Array.from(disc.data));
    }
    const half = lit(7, 0.5);
    expect(half.count / lit(7).count).toBeGreaterThan(0.4);
    expect(half.count / lit(7).count).toBeLessThan(0.65);
    expect(half.frame.data[12 * 24 + 12]).toBe(1);
  });
});

describe('the raster: all three, whole pixels, palette colours only', () => {
  /** How much light is in a box around a dot: each pixel by its colour's place on the ramp. */
  const lightAround = (frame: PixelFrame, x: number, y: number, palette: CloudPalette, reach = 5): number => {
    const weight = new Map<number, number>([
      [palette.bright, 1.2], [palette.ink, 1], [palette.text, 1], [palette.dim, relativeBrightness(palette.dim, palette.bg, palette.ink)],
      [palette.line, relativeBrightness(palette.line, palette.bg, palette.ink)], [palette.fault, 1]
    ]);
    let sum = 0;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const px = Math.round(x) + dx;
      const py = Math.round(y) + dy;
      if (px < 0 || py < 0 || px >= frame.width || py >= frame.height) continue;
      sum += weight.get(frame.data[py * frame.width + px]!) ?? 0;
    }
    return sum;
  };
  const view = (over: Partial<CloudView> = {}): CloudView => ({ yaw: 0, pitch: 0, maxRadius: 3, focus: null, selected: null, background: null, ...over });
  const draw = (scene: CloudScene, v: CloudView, palette = BLUE): { frame: PixelFrame; projected: Float32Array } => {
    const frame = new PixelFrame(96, 96);
    frame.clear(0);
    const projected = rasteriseCloud(frame, scene, v, palette);
    return { frame, projected };
  };

  // Node 0 sits at the front of the cloud at yaw 0, at its middle depth at yaw pi/2, and at its back at yaw pi.
  const depthScene = (state: Dot['state'] = 'read'): CloudScene => ({
    nodes: [{ kind: 'note', state }, note, note],
    positions: [0, 0, 0.95, 0, 0.5, 0, 0, -0.5, 0],
    edges: [[0, 1], [1, 2]],
    used: [12, 0, 0],
    top: 12
  });

  it('the same dot is dimmer at the front and at the back than in the middle, and changes as the cloud turns', () => {
    const scene = depthScene();
    const at = (yaw: number): number => {
      const { frame, projected } = draw(scene, view({ yaw }));
      return lightAround(frame, projected[0]!, projected[1]!, BLUE, 4);
    };
    const front = at(0);
    const middle = at(Math.PI / 2);
    const back = at(Math.PI);
    expect(front).toBeLessThan(middle * 0.6);
    expect(back).toBeLessThan(middle * 0.6);
    expect(front).toBeGreaterThan(0);
  });

  it('an unconnected dot is half as visible and smaller than a linked one of the same weight, at the same depth', () => {
    // Node 0 at the centre, linked into a ring of eleven (a core of twelve), all at the middle depth;
    // node 12 linked to nothing, also at the middle depth. 0 and 12 are used the same.
    const positions = [0, 0, 0];
    for (let k = 0; k < 11; k++) positions.push(0.5 * Math.cos((2 * Math.PI * k) / 11), 0.5 * Math.sin((2 * Math.PI * k) / 11), 0);
    positions.push(0, 0.75, 0);
    const edges: [number, number][] = [[0, 1]];
    for (let k = 1; k < 11; k++) edges.push([k, k + 1]);
    const used = new Array<number>(13).fill(0);
    used[0] = 6;
    used[12] = 6;
    const scene: CloudScene = { nodes: Array.from({ length: 13 }, () => note), positions, edges, used, top: 8 };
    const { frame, projected } = draw(scene, view());
    const linked = lightAround(frame, projected[0]!, projected[1]!, BLUE, 4);
    const loose = lightAround(frame, projected[36]!, projected[37]!, BLUE, 4);
    expect(loose).toBeLessThan(linked * 0.6);
    expect(loose).toBeGreaterThan(0);
  });

  it('the dot in focus, the chosen dot and the marked file stay fully legible at the very front, in the blue and the amber palette', () => {
    for (const palette of [BLUE, AMBER]) {
      const scene = depthScene();
      const focused = draw(scene, view({ focus: 0 }), palette);
      const x = Math.round(focused.projected[0]!);
      const y = Math.round(focused.projected[1]!);
      expect(focused.frame.data[y * 96 + x]).toBe(palette.bright);
      expect(focused.frame.data.filter((p) => p === palette.bright).length).toBeGreaterThanOrEqual(37 + 8);
      const chosen = draw(scene, view({ selected: 0 }), palette);
      expect(chosen.frame.data.filter((p) => p === palette.ink).length).toBeGreaterThanOrEqual(37);
      expect(chosen.frame.data.some((p) => p === palette.text)).toBe(true);
      const marked = draw(scene, view({ marked: 0 }), palette);
      expect(marked.frame.data.filter((p) => p === palette.ink).length).toBeGreaterThanOrEqual(37);
    }
  });

  it('an unreadable note keeps its fault colour, whole, wherever it is', () => {
    const { frame } = draw(depthScene('unreadable'), view({ yaw: 0 }));
    expect(frame.data.filter((p) => p === BLUE.fault).length).toBeGreaterThanOrEqual(37);
  });

  it('writes only palette colours, in every palette, with every rule at work', () => {
    const n = 70;
    const paths = Array.from({ length: n }, (_, i) => `n${i}.md`);
    const edges: [number, number][] = [];
    for (let i = 1; i < 50; i++) edges.push([i - 1, i]);
    const nodes: Dot[] = paths.map((_, i) => (i % 17 === 3 ? { kind: 'attachment', state: 'listed' } : i % 13 === 5 ? { kind: 'note', state: 'cloud' } : i === 7 ? { kind: 'note', state: 'unreadable' } : note));
    const scene: CloudScene = { nodes, positions: layoutGraph(paths, edges), edges, used: paths.map((_, i) => (i * 7) % 13) };
    for (const palette of [BLUE, AMBER, CONSOLE]) {
      const allowed = new Set([0, ...Object.values(palette)]);
      for (const yaw of [0, 0.8, 2.4]) {
        const { frame } = draw(scene, view({ yaw, pitch: 0.38, focus: 9, selected: 30, marked: 44 }), palette);
        for (const p of frame.data) expect(allowed.has(p)).toBe(true);
      }
    }
  });

  it('draws into the caller\'s scratch when it keeps one (the HUD does, so a frame of it makes no arrays)', () => {
    const n = 40;
    const scene: CloudScene = { nodes: Array.from({ length: n }, () => note), positions: layoutGraph(Array.from({ length: n }, (_, i) => `${i}`), [[0, 1]]), edges: [[0, 1]], used: new Float32Array(n), top: 8, neighbours: [] };
    const scratch = { projected: new Float32Array(n * 3), order: new Uint32Array(n), flags: new Uint8Array(n), radii: new Float32Array(n) };
    const frame = new PixelFrame(64, 64);
    const out = rasteriseCloud(frame, scene, view(), BLUE, scratch);
    expect(out).toBe(scratch.projected);
  });
});
