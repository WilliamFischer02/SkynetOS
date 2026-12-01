import { cameraPose, createPose, type CameraPose } from '../packages/shared/workbench-camera.js';
import { AGENT_ATLAS, PlaceIndex } from '../packages/shared/workbench-agents-view.js';
import { ATLAS_COLS, CARD_GLYPHS, GLYPH_H, GLYPH_W } from '../packages/shared/workbench-cards.js';
import type { OrbDrive } from '../packages/shared/orb.js';
import type { WallFrame } from '../src/renderer/hologram/agents-layer.js';

/**
 * For the tests of the agents' layer and the "since you left" layer: a WebGL2 that draws nothing
 * and remembers what it was handed. There is no GPU in a test; what a layer WRITES (its sprites, as
 * numbers) is all of what it decides, and that is what these tests read back.
 */

export interface Sprite {
  /** The anchor: a unit vector of the wall or a pixel of the picture, and its kind (agents-layer.ts `ANCHOR`). */
  ax: number; ay: number; az: number; kind: number;
  /** Where it is attached (multiplied by the tile's scale for the scaled kinds), its size, and the shift that is never multiplied. */
  x: number; y: number; w: number; h: number; ox: number; oy: number;
  /** The atlas texel of its bitmap (u < 0: a solid rectangle), pixels to the texel, dotted or hatched. */
  u: number; v: number; scale: number; dotted: number;
  light: number; knock: number; cover: number;
}

export interface FakeGl {
  gl: WebGL2RenderingContext;
  /** GL calls made since `reset`, by name. */
  calls: Map<string, number>;
  /** The sprites and dashes of every instanced draw since `reset`, in the order drawn. */
  sprites: Sprite[];
  dashes: number[][];
  /** Every pair of blend factors set since `reset`. */
  blends: [number, number][];
  reset(): void;
}

const SPRITE_FLOATS = 20;
const DASH_FLOATS = 8;

/** `record` false: nothing is copied or counted (for measuring what a frame allocates). */
export function fakeGl(record = true): FakeGl {
  const calls = new Map<string, number>();
  const sprites: Sprite[] = [];
  const dashes: number[][] = [];
  const blends: [number, number][] = [];
  let bound: object | null = null;
  const data = new Map<object, Float32Array>();
  const count = (name: string): void => { if (record) calls.set(name, (calls.get(name) ?? 0) + 1); };
  const target: Record<string, unknown> = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, STATIC_DRAW: 6, DYNAMIC_DRAW: 7, FLOAT: 8, TEXTURE_2D: 9, RGBA: 10,
    UNSIGNED_BYTE: 11, UNPACK_ALIGNMENT: 12, TEXTURE_MIN_FILTER: 13, TEXTURE_MAG_FILTER: 14, NEAREST: 15, LINEAR: 16, TEXTURE_WRAP_S: 17, TEXTURE_WRAP_T: 18,
    CLAMP_TO_EDGE: 19, TEXTURE0: 20, ONE: 21, ONE_MINUS_SRC_ALPHA: 22, LINES: 23, TRIANGLE_STRIP: 24, TRIANGLES: 25,
    createShader: () => ({}), shaderSource: () => undefined, compileShader: () => undefined, getShaderParameter: () => true, getShaderInfoLog: () => '', deleteShader: () => undefined,
    createProgram: () => ({}), attachShader: () => undefined, linkProgram: () => undefined, getProgramParameter: () => true, getProgramInfoLog: () => '', deleteProgram: () => undefined,
    getAttribLocation: (_p: unknown, name: string) => name.length, getUniformLocation: (_p: unknown, name: string) => ({ name }),
    createVertexArray: () => ({}), createBuffer: () => ({}), createTexture: () => ({}), deleteVertexArray: () => undefined, deleteBuffer: () => undefined, deleteTexture: () => undefined,
    bindVertexArray: () => undefined, bindTexture: () => undefined, activeTexture: () => undefined, pixelStorei: () => undefined, texImage2D: () => undefined, texParameteri: () => undefined,
    enableVertexAttribArray: () => undefined, vertexAttribPointer: () => undefined, vertexAttribDivisor: () => undefined,
    bindBuffer: (_t: number, buffer: object | null) => { bound = buffer; },
    bufferData: () => undefined,
    bufferSubData: (_t: number, _at: number, src: Float32Array, _from: number, length: number) => { count('bufferSubData'); if (record && bound) data.set(bound, src.slice(0, length)); },
    useProgram: () => { count('useProgram'); },
    uniformMatrix3fv: () => undefined, uniformMatrix4fv: () => undefined, uniform1fv: () => undefined, uniform1f: () => undefined, uniform1i: () => undefined, uniform2f: () => undefined,
    uniform3f: () => undefined, uniform4f: () => undefined, uniform2fv: () => undefined, uniform3fv: () => undefined, uniform4fv: () => undefined,
    blendFunc: (a: number, b: number) => { count('blendFunc'); if (record) blends.push([a, b]); },
    drawArraysInstanced: (mode: number, _first: number, _verts: number, n: number) => {
      count('drawArraysInstanced');
      if (!record || !bound) return;
      const d = data.get(bound);
      if (!d) return;
      if (mode === 24) {
        for (let i = 0; i < n; i++) {
          const o = i * SPRITE_FLOATS;
          sprites.push({ ax: d[o]!, ay: d[o + 1]!, az: d[o + 2]!, kind: d[o + 3]!, x: d[o + 4]!, y: d[o + 5]!, w: d[o + 6]!, h: d[o + 7]!, u: d[o + 8]!, v: d[o + 9]!, scale: d[o + 10]!, dotted: d[o + 11]!, light: d[o + 12]!, knock: d[o + 13]!, cover: d[o + 14]!, ox: d[o + 16]!, oy: d[o + 17]! });
        }
      } else {
        for (let i = 0; i < n; i++) dashes.push(Array.from(d.subarray(i * DASH_FLOATS, (i + 1) * DASH_FLOATS)));
      }
    }
  };
  return { gl: target as unknown as WebGL2RenderingContext, calls, sprites, dashes, blends, reset: () => { calls.clear(); sprites.length = 0; dashes.length = 0; blends.length = 0; } };
}

/** The camera inside the globe, at rest, for a picture of `width` x `height`; the globe unturned. */
export function insideFrame(width = 960, height = 540, enter = 1): WallFrame & { pose: CameraPose } {
  const pose = cameraPose(enter, 1, width / height, createPose());
  return { width, height, pose, rot: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), bands: [0, 0, 0, 0, 0, 0, 0, 0], rms: 0 };
}

export const DRIVE: OrbDrive = { t: 0, fineT: 0, amp: 0, turb: 0, fine: 0, twist: 0, bias: 0, pull: 0, rim: 0, rimPower: 2 };

/** A map of `n` made-up files, one a slot (test names only), and the index over it. */
export function testMap(n = 4096): { snapshot: { n: number; entries: { slot: number; path: string }[] }; places: PlaceIndex; path: (slot: number) => string } {
  const path = (slot: number): string => `c:/test/repo/file-${slot}.ts`;
  const snapshot = { n, entries: Array.from({ length: n }, (_, slot) => ({ slot, path: path(slot) })) };
  const places = new PlaceIndex();
  places.set(snapshot);
  return { snapshot, places, path };
}

/** The slot nearest a direction of the body's frame. */
export function slotToward(places: PlaceIndex, x: number, y: number, z: number): number {
  let best = 0, most = -2;
  for (let s = 0; s < places.n; s++) {
    const d = places.xyz[s * 3]! * x + places.xyz[s * 3 + 1]! * y + places.xyz[s * 3 + 2]! * z;
    if (d > most) { most = d; best = s; }
  }
  return best;
}

/** The words a list of sprites spells: glyph sprites grouped into lines by anchor and row, left to right. */
export function wordsOf(sprites: readonly Sprite[]): string[] {
  const A = AGENT_ATLAS;
  const rows = new Map<string, { x: number; ch: string; scale: number }[]>();
  for (const s of sprites) {
    if (s.u < 0 || s.w !== GLYPH_W * s.scale || s.h !== GLYPH_H * s.scale) continue;
    if (s.v < A.fontY || s.v >= A.hallY || s.u >= ATLAS_COLS * GLYPH_W) continue;
    const cell = Math.round((s.v - A.fontY) / GLYPH_H) * ATLAS_COLS + Math.round((s.u - A.fontX) / GLYPH_W);
    // Where it is: its place and its shift together (one of the two carries the letter's own x).
    const key = `${s.kind}|${s.ax.toFixed(5)}|${s.ay.toFixed(5)}|${s.az.toFixed(5)}|${s.kind === 3 ? s.oy : s.y + s.oy}|${s.kind === 3 ? `${s.x},${s.y}` : ''}`;
    const row = rows.get(key) ?? [];
    row.push({ x: s.kind === 3 ? s.ox : s.x + s.ox, ch: CARD_GLYPHS[cell] ?? '?', scale: s.scale });
    rows.set(key, row);
  }
  const out: string[] = [];
  for (const row of rows.values()) {
    row.sort((a, b) => a.x - b.x);
    let text = '';
    for (let i = 0; i < row.length; i++) {
      if (i > 0) text += ' '.repeat(Math.max(0, Math.round((row[i]!.x - row[i - 1]!.x) / (GLYPH_W * row[i]!.scale)) - 1));
      text += row[i]!.ch;
    }
    out.push(text);
  }
  return out;
}
