import type { WorldMap } from '@shared/workbench-borders.js';
import type { Relation } from '@shared/workbench-islands.js';
import { buildLand, type Land } from '@shared/workbench-land.js';
import type { SlotGraph } from '@shared/workbench-slots.js';
import { createBuffer, type Buffer } from './gl.js';
import type { Globe } from './globe.js';

/**
 * ONE LAND's buffers (2026-12-05, docs/14-WORKBENCH.md § Islands and inks): the world map's land as
 * islands, with their board and the bridges between them (packages/shared/workbench-land.ts), drawn
 * on the surface through the globe's own program (`Globe.drawSurface`). The same buffers outside, in
 * the JARVIS view, and inside, in the Workbench, where the surface program shows them from within.
 *
 * The world layer owns one and builds it when its map or the relations change (`build`); a frame
 * is `draw`: at most two `drawArrays` of buffers already on the GPU, nothing allocated.
 */
export class LandLayer {
  private readonly ground: Buffer;
  private readonly lines: Buffer;
  private groundCap = 0;
  private linesCap = 0;
  /** The last land built. Null before the first. */
  land: Land | null = null;
  /** ms the last build took. */
  buildMs = 0;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly globe: Globe) {
    this.ground = createBuffer(gl, new Float32Array(4), gl.STATIC_DRAW);
    this.lines = createBuffer(gl, new Float32Array(4), gl.STATIC_DRAW);
  }

  build(g: SlotGraph, map: WorldMap, relations: readonly Relation[]): void {
    const started = performance.now();
    const land = buildLand(g, map, relations);
    this.land = land;
    this.groundCap = this.upload(this.ground, land.ground, land.groundVerts * 4, this.groundCap);
    this.linesCap = this.upload(this.lines, land.lines, land.lineVerts * 4, this.linesCap);
    this.buildMs = performance.now() - started;
  }

  private upload(target: Buffer, data: Float32Array, floats: number, cap: number): number {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    if (floats > cap) { gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, floats), gl.STATIC_DRAW); cap = floats; }
    else if (floats) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, floats));
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return cap;
  }

  /** On the surface, under the pins and tiles: between `Globe.use` and `drawPins`. */
  draw(alpha: number): void {
    const land = this.land;
    if (!land || alpha <= 0.004) return;
    if (land.groundVerts) this.globe.drawSurface(this.ground, this.gl.TRIANGLES, land.groundVerts, alpha);
    if (land.lineVerts) this.globe.drawSurface(this.lines, this.gl.LINES, land.lineVerts, alpha);
  }

  destroy(): void {
    this.gl.deleteBuffer(this.ground.buffer);
    this.gl.deleteBuffer(this.lines.buffer);
  }
}
