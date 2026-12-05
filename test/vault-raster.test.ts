import { describe, expect, it } from 'vitest';
import { layoutGraph, type VaultNode } from '../packages/shared/vault-graph.js';
import { PixelFrame, neighboursOf, pixelOf, rasteriseCloud, type CloudPalette } from '../packages/shared/vault-raster.js';

const PALETTE: CloudPalette = {
  bg: pixelOf('#04090f'), line: pixelOf('#12466e'), dim: pixelOf('#4f8fb8'), ink: pixelOf('#48c8f0'), bright: pixelOf('#b8f4ff'),
  text: pixelOf('#b9dcec'), copper: pixelOf('#c08a3e'), copperDark: pixelOf('#7a5423'), fault: pixelOf('#d2453b')
};
const ALLOWED = new Set(Object.values(PALETTE));

type Dot = Pick<VaultNode, 'kind' | 'state'>;
const paths = ['A.md', 'B.md', 'C.md', 'D.md', 'img/x.png', 'Loose.md'];
const nodes: Dot[] = [
  { kind: 'note', state: 'read' }, { kind: 'note', state: 'read' }, { kind: 'note', state: 'cloud' },
  { kind: 'note', state: 'unreadable' }, { kind: 'attachment', state: 'listed' }, { kind: 'note', state: 'read' }
];
const edges: [number, number][] = [[0, 1], [1, 2], [2, 3], [0, 4]];
const positions = layoutGraph(paths, edges);

function render(over: Partial<Parameters<typeof rasteriseCloud>[2]> = {}, used = [0, 0, 0, 0, 0, 0]): { frame: PixelFrame; projected: Float32Array } {
  const frame = new PixelFrame(96, 64);
  const projected = rasteriseCloud(frame, { nodes, positions, edges, used }, { yaw: 0.6, pitch: 0.38, maxRadius: 3, focus: null, selected: null, ...over }, PALETTE);
  return { frame, projected };
}

describe('pixelOf: #rrggbb as ImageData stores it', () => {
  it('is little-endian ABGR, fully opaque', () => {
    expect(pixelOf('#ff0000')).toBe(0xff0000ff);
    expect(pixelOf('#00ff00')).toBe(0xff00ff00);
    expect(pixelOf('#0000ff')).toBe(0xffff0000);
  });
});

describe('rasteriseCloud: whole pixels, palette colours only', () => {
  it('every pixel is a palette colour: no blending, no in-between shades', () => {
    for (const focus of [null, 0, 4]) {
      const { frame } = render({ focus, selected: 1 }, [9, 0, 2, 0, 1, 0]);
      for (const p of frame.data) expect(ALLOWED.has(p)).toBe(true);
    }
  });

  it('the same input draws the same pixels', () => {
    expect(Array.from(render().frame.data)).toEqual(Array.from(render().frame.data));
  });

  it('a note used more is drawn bigger; one never used is a single pixel', () => {
    const count = (used: number[]): number => render({}, used).frame.data.filter((p) => p === PALETTE.ink || p === PALETTE.dim).length;
    expect(count([20, 0, 0, 0, 0, 0])).toBeGreaterThan(count([0, 0, 0, 0, 0, 0]));
  });

  it('the note in focus is bright, ringed, and its links are drawn in ink', () => {
    const { frame } = render({ focus: 0 });
    expect(frame.data.filter((p) => p === PALETTE.bright).length).toBeGreaterThan(8);
    expect(frame.data.some((p) => p === PALETTE.text)).toBe(true); // its neighbours
  });

  it('with no background it draws over what is there, so a hologram can lay it over its own frame', () => {
    const frame = new PixelFrame(96, 64);
    frame.data.fill(0);
    rasteriseCloud(frame, { nodes, positions, edges, used: [0, 0, 0, 0, 0, 0] }, { yaw: 0, pitch: 0, maxRadius: 2, focus: null, selected: null, background: null }, PALETTE);
    expect(frame.data.some((p) => p === 0)).toBe(true);
    expect(frame.data.some((p) => p !== 0)).toBe(true);
  });

  it('answers where each dot landed, for picking', () => {
    const { projected } = render();
    expect(projected).toHaveLength(nodes.length * 3);
    for (let i = 0; i < nodes.length; i++) {
      expect(projected[i * 3]).toBeGreaterThanOrEqual(0);
      expect(projected[i * 3]).toBeLessThan(96);
    }
  });

  it('neighboursOf lists each link both ways', () => {
    expect(neighboursOf(3, [[0, 1], [1, 2], [5, 0]])).toEqual([[1], [0, 2], [1]]);
  });
});
