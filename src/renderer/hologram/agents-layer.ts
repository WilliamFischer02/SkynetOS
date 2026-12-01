import type { OrbDrive } from '@shared/orb.js';
import type { AgentsReport } from '@shared/workbench-agents.js';
import {
  AGENT_ATLAS, AGENT_LIGHT, AGENT_MOTION, AS, AgentsView, EDGE, ORB, PlaceIndex, RING, RING_PATH, RING_STEPS, WAIT_UNITS, bakeAgentAtlas, bracketGap, edgeMarkR, fontCell,
  orbLook, rankPlace, waitBlink, waitedFieldsS
} from '@shared/workbench-agents-view.js';
import { smoothstep, type CameraPose } from '@shared/workbench-camera.js';
import { GLYPH_H, GLYPH_W, cardScale } from '@shared/workbench-cards.js';
import { HALLMARK } from '@shared/workbench-hallmarks.js';
import { TIER, WORLD_FPS } from '@shared/workbench-icons.js';
import { GLSL_SIMPLEX3, createProgram, type Mat3, type Program } from './gl.js';
import { ORB_GLSL_CAM } from './globe.js';

/**
 * AGENTS IN THE WORLD (docs/14-WORKBENCH-IDEAS § 9 Session orbs and hallmarks, § 10 The waiting
 * mark): the drawing of an `AgentsReport`. The rules and the motion are
 * packages/shared/workbench-agents-view.ts; this file puts them on the picture and decides nothing.
 *
 * WHAT IT DRAWS, all of it LIGHT in the intensity pass, so the post pass dithers every pixel of it
 * onto the same six blues as the globe and it can never bring a colour of its own:
 *
 *   an orb        a ring of 13 pixels round the agent's hallmark, on a short trunk above the place
 *                 its agent last touched. Its state is its shape and its light: a turn running is a
 *                 bright ring with a packet of light going round it; at rest it is dim and still;
 *                 ended, the ring is closed and it has sunk onto its place; not known, the ring is
 *                 in pieces and the hallmark hatched. Known only from a transcript (seconds late),
 *                 the ring is dotted, whatever the state.
 *   its travel    when the agent touches something new the orb goes there along the wall, and a
 *                 trail of dashes follows it: each dash starts at a fixed point of the way and is an
 *                 exact number of pixels long, a GL line between two pixel centres.
 *   a fan         several agents at one place stand in a row (then rows) joined to one trunk.
 *   the rank      agents with no known place, in a row at the foot of the view, under their own
 *                 words: NO KNOWN PLACE. It is part of the view, not of the map.
 *   THE WAITING MARK  brackets close on the orb, a `?` blinks over it once a second, and a plate
 *                 beside it says who, what for (permission and the tool's name, a question, his
 *                 turn), for how long, and the one thing it leads to. When the orb is not in view
 *                 (its place is behind him, or off the canvas) the same words stand at the EDGE of
 *                 the view with an arrow along the shortest turn to it.
 *
 * IT NEVER ANSWERS. Nothing here is a control, and nothing here performs a deed. What a waiting mark
 * leads to is `waitDeed(orb)` in the shared half: `go-to-terminal`, or null when the agent has no
 * tab in the console (and then the plate says so). That is the whole of it: no approve, no deny,
 * nothing typed. What picks an orb and what key steps through the waits is the controller's; this
 * layer answers `pick`, `where` and `waitingAfter`, and the controller does the rest.
 *
 * WHERE THINGS ARE is decided on the GPU, by the same lines the globe's camera program and the
 * world's tiles use (test/workbench-agents-view.test.ts holds them equal): the wall breathes with
 * JARVIS's voice, and a mark worked out on the CPU would slide off its tile when he speaks. So every
 * sprite carries the POINT OF THE SPHERE it belongs to and an offset from it in whole pixels; the
 * vertex shader puts the point through the camera, snaps it to the pixel grid, and adds the offset.
 * An orb is drawn at the same whole multiple as the tile under it (the tile's own rule, on the GPU).
 * The CPU's own idea of where an orb is (no displacement) is used only to say "in view or not",
 * which side a plate goes, and what a pointer is over.
 *
 * ALLOCATES NOTHING in a frame: sprites are written into arrays made once, by calls that take whole
 * numbers only (a fraction handed to a function that is not inlined is boxed: lights travel as
 * hundredths), and a duration is drawn digit by digit with no string made.
 *
 * WHEN. Only inside the globe (`pose.inside`), dissolving in over the last of the way in, in
 * sixteenths, as the world's tiles do. Outside, nothing of this runs.
 */

/* ────────────────────────── shaders ────────────────────────── */

const f1 = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/**
 * A point of the wall, by its unit vector in the body's frame: the pixel the globe's own camera
 * program draws it at (the same flip, displacement and bands, line for line), its clip w, and the
 * whole multiple the tile there is drawn at (world-layer.ts's level of detail, from the same table).
 */
const WALL_GLSL = `
vec4 wallPixel(vec3 unit) {
  vec3 q = unit;
  q.x *= uCam.x;
  float lat = asin(clamp(q.y, -1.0, 1.0));
  float bandF = (abs(lat) / 1.5707963) * 8.0;
  int b0 = int(clamp(floor(bandF), 0.0, 7.0));
  int b1 = int(clamp(floor(bandF) + 1.0, 0.0, 7.0));
  float h = mix(uBands[b0], uBands[b1], fract(bandF));
  vec3 nv = uRot * q;
  vec3 p = q * (1.0 + orbDisplace(q, nv));
  p.xz *= 1.0 + 0.24 * h;
  p.y *= 1.0 + 0.16 * uRms;
  vec3 v = (uRot * p) * uCam.y;
  vec4 clip = uViewProj * vec4(v, 1.0);
  vec3 ray = v - uEye;
  float dist = length(ray);
  float facing = abs(dot(normalize(v), ray / max(dist, 1e-6)));
  float w = max(clip.w, uCam.z);
  float pitch = (uPitchPx * uCam.y / w) * min(facing * dist / w, 1.0);
  float scale = pitch < ${f1(TIER.tile)} ? 1.0 : clamp(floor(pitch / ${f1(TIER.step)}), 1.0, ${f1(TIER.maxScale)});
  return vec4(floor((clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5) * uTarget), clip.w, scale);
}`;

const WALL_UNIFORMS = `
uniform mat3 uRot;
uniform mat4 uViewProj;
uniform float uBands[8];
uniform float uRms;
uniform vec2 uTarget;
uniform float uPitchPx;`;

/**
 * Sprites: one instanced quad each. `aAnchor.w` says what the anchor is and what scales with it:
 *   0  a point of the wall; the offset and the size are picture pixels as given;
 *   1  a pixel of the picture (x, y): nothing is projected;
 *   2  a point of the wall; offset AND size are multiplied by the tile's whole multiple there;
 *   3  a point of the wall; only the OFFSET is multiplied (words beside an orb keep their own size).
 * `aOff` is a further offset in picture pixels that is never multiplied.
 */
const SPRITE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
in vec2 aCorner;
in vec4 aAnchor;
in vec4 aRect;
in vec4 aTex;
in vec4 aInk;
in vec4 aOff;
${WALL_UNIFORMS}
out vec2 vLocal;
flat out vec4 vTex;
flat out vec4 vInk;
${GLSL_SIMPLEX3}
${ORB_GLSL_CAM}
${WALL_GLSL}
void main() {
  vec2 base = aAnchor.xy;
  float s = 1.0;
  bool hidden = false;
  if (aAnchor.w != 1.0) {
    vec4 at = wallPixel(aAnchor.xyz);
    base = at.xy;
    // Nearer than the near plane, or behind the eye: not drawn.
    hidden = at.z < uCam.z * 1.5;
    if (aAnchor.w >= 2.0) s = at.w;
  }
  float z = aAnchor.w == 2.0 ? s : 1.0;
  // Whole pixels in, whole pixels out: the anchor is snapped, and every offset and size is a whole number.
  vec2 px = base + aRect.xy * s + aOff.xy + aCorner * aRect.zw * z;
  if (hidden) px = vec2(-8.0);
  gl_Position = vec4(px / uTarget * 2.0 - 1.0, 0.0, 1.0);
  vLocal = vec2(aCorner.x, 1.0 - aCorner.y) * aRect.zw * z;
  vTex = vec4(aTex.xy, aTex.z * z, aTex.w);
  vInk = aInk;
}`;

const SPRITE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vLocal;
flat in vec4 vTex;
flat in vec4 vInk;
uniform sampler2D uAtlas;
uniform float uAlpha;
out vec4 o;
float bayer(ivec2 p) {
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[(p.y & 3) * 4 + (p.x & 3)]) + 0.5) / 16.0;
}
void main() {
  // This primitive's own pixel, in its own units (a bitmap's texel, or one unit of a rectangle), y down from its top.
  ivec2 c = ivec2(floor(vLocal)) / max(int(vTex.z), 1);
  // A bitmap: one texel of the atlas, exactly. A negative u is a solid rectangle.
  if (vTex.x >= 0.0 && texelFetch(uAtlas, ivec2(vTex.xy) + c, 0).r < 0.5) discard;
  // Dotted, or hatched: every second pixel of it is left out. This language's word for doubt.
  if (vTex.w > 0.5 && ((c.x + c.y) & 1) == 1) discard;
  // Coverage, and the way in and out: the ordered matrix on the picture's own pixels. Never a fade.
  float cover = vInk.z * uAlpha;
  if (cover < 1.0 && bayer(ivec2(gl_FragCoord.xy)) >= cover) discard;
  float i = vInk.x;
  // Light for the post pass to colour; the alpha is how much of what is behind it this puts out.
  o = vec4(i, i, i, vInk.y);
}`;

/**
 * Trail dashes: instanced GL lines, from a fixed point of the way (`aA`) toward the next (`aB`),
 * exactly `aB.w` pixels along its longer extent, between two pixel centres. A dash is four of them,
 * a whole pixel apart across the way it runs: two lit rows, and a dark row either side that puts out
 * the wall, so a dash is read on a bright country as well as on the sea. `aA.w` carries the light
 * and which row: light + 2 x row. Nothing is antialiased and nothing lies between two pixels.
 */
const DASH_VERTEX = `#version 300 es
precision highp float;
precision highp int;
in float aEnd;
in vec4 aA;
in vec4 aB;
${WALL_UNIFORMS}
out float vI;
out float vDark;
${GLSL_SIMPLEX3}
${ORB_GLSL_CAM}
${WALL_GLSL}
void main() {
  vec4 a = wallPixel(aA.xyz);
  vec4 b = wallPixel(aB.xyz);
  vec2 d = b.xy - a.xy;
  float len = max(abs(d.x), abs(d.y));
  float want = aB.w;
  vec2 e = b.xy;
  if (len > want) {
    e = abs(d.x) >= abs(d.y)
      ? a.xy + vec2(sign(d.x) * want, floor(d.y * want / len + 0.5))
      : a.xy + vec2(floor(d.x * want / len + 0.5), sign(d.y) * want);
  }
  vec2 px = aEnd < 0.5 ? a.xy : e;
  // Which row of the dash: 0 and 1 lit, side by side; 2 and 3 dark, one outside each. Whole pixels across the way it runs.
  float row = floor(aA.w / 2.0);
  float across = row == 1.0 ? 1.0 : row == 2.0 ? -1.0 : row == 3.0 ? 2.0 : 0.0;
  px += (abs(d.x) >= abs(d.y) ? vec2(0.0, 1.0) : vec2(1.0, 0.0)) * across;
  if (a.z < uCam.z * 1.5 || b.z < uCam.z * 1.5) px = vec2(-8.0);
  vI = aA.w - 2.0 * row;
  vDark = row >= 2.0 ? 1.0 : 0.0;
  // Whole pixels in, pixel centres out: a line between two centres lights exactly the pixels between them.
  gl_Position = vec4((px + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);
}`;

const DASH_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in float vI;
in float vDark;
uniform float uAlpha;
out vec4 o;
float bayer(ivec2 p) {
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[(p.y & 3) * 4 + (p.x & 3)]) + 0.5) / 16.0;
}
void main() {
  if (uAlpha < 1.0 && bayer(ivec2(gl_FragCoord.xy)) >= uAlpha) discard;
  // Light for the post pass to colour; a dark row adds none and puts out most of what is behind it.
  o = vDark > 0.5 ? vec4(0.0, 0.0, 0.0, ${AGENT_LIGHT.knock.toFixed(2)}) : vec4(vI, vI, vI, 0.0);
}`;

const WALL_UNIFORM_NAMES = ['uRot', 'uViewProj', 'uBands', 'uRms', 'uTarget', 'uPitchPx', 'uEye', 'uCam', 'uOrbA', 'uOrbB'] as const;

/** The sources and what they look up, for the tests (no WebGL there). */
export const AGENT_PROGRAMS = {
  sprite: { vertex: SPRITE_VERTEX, fragment: SPRITE_FRAGMENT, attribs: ['aCorner', 'aAnchor', 'aRect', 'aTex', 'aInk', 'aOff'], uniforms: [...WALL_UNIFORM_NAMES, 'uAtlas', 'uAlpha'] },
  dash: { vertex: DASH_VERTEX, fragment: DASH_FRAGMENT, attribs: ['aEnd', 'aA', 'aB'], uniforms: [...WALL_UNIFORM_NAMES, 'uAlpha'] }
} as const;

/* ────────────────────────── the frame ────────────────────────── */

/**
 * What a wall layer needs of a frame: renderer.ts's `worldFrame` is one (world-layer.ts `WorldFrame`),
 * filled once the globe has turned.
 */
export interface WallFrame {
  /** The intensity target's size, pixels of that target. */
  width: number;
  height: number;
  pose: CameraPose;
  /** The globe's whole orientation this frame, body to world. */
  rot: Mat3;
  bands: readonly number[];
  rms: number;
}

/** The simulation's clock, as far as a wall layer reads it (workbench-sim.ts `WorkbenchSim`). */
export interface WallClock { readonly time: number }

/** The spacing between neighbouring slots, radians, for a globe of `n`: workbench-slots.ts `SlotGraph.pitch`, without building the graph. */
export function slotPitch(n: number): number {
  return Math.sqrt((2 * ((4 * Math.PI) / Math.max(12, n))) / Math.sqrt(3));
}

/* ────────────────────────── sprites ────────────────────────── */

/** Anchor kinds: what a sprite hangs from, and what is multiplied by the tile's scale there. */
export const ANCHOR = Object.freeze({ wall: 0, screen: 1, wallScaled: 2, wallOffset: 3 });

const SPRITE_FLOATS = 20;
const DASH_FLOATS = 8;
/** Lines to a dash: two lit, two dark. */
export const DASH_ROWS = 4;
const hundredths = (v: number): number => Math.round(v * 100);

/**
 * One program, one atlas, one instanced draw: everything the agents' layer and the "since you left"
 * layer put on the picture. Written between `begin` and `flush`. Every writer takes WHOLE NUMBERS
 * only: positions and sizes in pixels, lights, knock-outs and coverage in hundredths.
 *
 * A sprite is placed by three things, set before it is written: the ANCHOR (`wall`, `screen`), the
 * place it is ATTACHED at (`attach`: an offset from the anchor that IS multiplied by the tile's scale
 * for the scaled kinds), and a SHIFT (`shift`: picture pixels, never multiplied). Its own x and y
 * are then local: multiplied with the attachment for `wallScaled`, never for `wallOffset`.
 */
export class WallSprites {
  private readonly program: Program;
  private readonly dashProgram: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly dashVao: WebGLVertexArrayObject;
  private readonly corner: WebGLBuffer;
  private readonly ends: WebGLBuffer;
  private readonly instances: WebGLBuffer;
  private readonly dashBuffer: WebGLBuffer;
  private readonly texture: WebGLTexture;
  private readonly data: Float32Array;
  private readonly dashData: Float32Array;
  private n = 0;
  private dashN = 0;
  /** Sprites and dashes that did not fit since the last `begin`: not drawn, and counted. */
  dropped = 0;
  private readonly bandData = new Float32Array(8);
  private readonly cell = new Int32Array(2);
  /** What the sprites that follow hang from: the anchor (x, y, z, kind), the shift (x, y), the attachment (x, y). */
  private readonly an = new Float64Array(8);
  /** The dash being written: where it starts and the next sample of the way (unit vectors), three each. `dash` reads them. */
  readonly seg = new Float64Array(6);

  constructor(private readonly gl: WebGL2RenderingContext, sprites = 4096, dashes = 10240) {
    const P = AGENT_PROGRAMS;
    this.program = createProgram(gl, P.sprite.vertex, P.sprite.fragment, [...P.sprite.attribs], [...P.sprite.uniforms]);
    this.dashProgram = createProgram(gl, P.dash.vertex, P.dash.fragment, [...P.dash.attribs], [...P.dash.uniforms]);
    this.data = new Float32Array(sprites * SPRITE_FLOATS);
    this.dashData = new Float32Array(dashes * DASH_FLOATS);
    const vao = gl.createVertexArray(), dashVao = gl.createVertexArray();
    const corner = gl.createBuffer(), ends = gl.createBuffer(), instances = gl.createBuffer(), dashBuffer = gl.createBuffer(), texture = gl.createTexture();
    if (!vao || !dashVao || !corner || !ends || !instances || !dashBuffer || !texture) throw new Error('COULD NOT CREATE THE AGENTS LAYER');
    this.vao = vao; this.dashVao = dashVao; this.corner = corner; this.ends = ends; this.instances = instances; this.dashBuffer = dashBuffer; this.texture = texture;

    // Vertex arrays of its own: an instanced attribute never leaks onto the slots the globe's programs bind by hand.
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const a = this.program.attribs;
    gl.enableVertexAttribArray(a['aCorner']!);
    gl.vertexAttribPointer(a['aCorner']!, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    (['aAnchor', 'aRect', 'aTex', 'aInk', 'aOff'] as const).forEach((name, k) => {
      const loc = a[name]!;
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, SPRITE_FLOATS * 4, k * 16);
      gl.vertexAttribDivisor(loc, 1);
    });
    gl.bindVertexArray(dashVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, ends);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1]), gl.STATIC_DRAW);
    const d = this.dashProgram.attribs;
    gl.enableVertexAttribArray(d['aEnd']!);
    gl.vertexAttribPointer(d['aEnd']!, 1, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, dashBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.dashData, gl.DYNAMIC_DRAW);
    (['aA', 'aB'] as const).forEach((name, k) => {
      const loc = d[name]!;
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, DASH_FLOATS * 4, k * 16);
      gl.vertexAttribDivisor(loc, 1);
    });
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // ONE atlas: the font, the hallmarks, the rings, the arrows and the marks, as written in the shared half.
    const atlas = bakeAgentAtlas();
    const rgba = new Uint8Array(atlas.width * atlas.height * 4);
    for (let i = 0; i < atlas.data.length; i++) { const v = atlas.data[i]!; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, atlas.width, atlas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  begin(): void { this.n = 0; this.dashN = 0; this.dropped = 0; this.an.fill(0); }

  /** Sprites and dashes written since `begin`. */
  get count(): number { return this.n / SPRITE_FLOATS; }
  get dashes(): number { return this.dashN / DASH_FLOATS; }

  /** What follows hangs from the point of the wall at `src[o..o+2]` (a unit vector, body frame), as `kind` of `ANCHOR`. */
  wall(src: ArrayLike<number>, o: number, kind: number): void {
    const a = this.an;
    a[0] = src[o]!; a[1] = src[o + 1]!; a[2] = src[o + 2]!; a[3] = kind; a[4] = 0; a[5] = 0; a[6] = 0; a[7] = 0;
  }

  /** What follows hangs from the picture's pixel (x, y), y up. */
  screen(x: number, y: number): void {
    const a = this.an;
    a[0] = x; a[1] = y; a[2] = 0; a[3] = ANCHOR.screen; a[4] = 0; a[5] = 0; a[6] = 0; a[7] = 0;
  }

  /** Where what follows is attached, from the anchor: multiplied by the tile's scale for the scaled kinds of anchor. */
  attach(x: number, y: number): void { this.an[6] = x; this.an[7] = y; }

  /** A further offset for what follows, picture pixels, never multiplied. */
  shift(x: number, y: number): void { this.an[4] = x; this.an[5] = y; }

  private put(x: number, y: number, w: number, h: number, u: number, v: number, scale: number, dotted: number, light: number, knock: number, cover: number): void {
    if (w <= 0 || h <= 0) return;
    if (this.n + SPRITE_FLOATS > this.data.length) { this.dropped++; return; }
    const d = this.data, a = this.an;
    // Beside a wall point at a fixed size: only the attachment is multiplied; the sprite's own place is not.
    const fixed = a[3] === ANCHOR.wallOffset;
    let n = this.n;
    d[n++] = a[0]!; d[n++] = a[1]!; d[n++] = a[2]!; d[n++] = a[3]!;
    d[n++] = fixed ? a[6]! : a[6]! + x; d[n++] = fixed ? a[7]! : a[7]! + y; d[n++] = w; d[n++] = h;
    d[n++] = u; d[n++] = v; d[n++] = scale; d[n++] = dotted;
    d[n++] = light / 100; d[n++] = knock / 100; d[n++] = cover / 100; d[n++] = 0;
    d[n++] = fixed ? a[4]! + x : a[4]!; d[n++] = fixed ? a[5]! + y : a[5]!; d[n++] = 0; d[n++] = 0;
    this.n = n;
  }

  /** A rectangle, its lower left corner at (x, y). `dotted`: every second pixel of it, in units of `unit` pixels. `knock`: how much of what is behind it it puts out. */
  rect(x: number, y: number, w: number, h: number, light: number, knock: number, cover: number, dotted: number, unit: number): void {
    this.put(x, y, w, h, -1, 0, unit, dotted, light, knock, cover);
  }

  /** A bitmap of the atlas, `tw` x `th` texels from (u, v), each texel `scale` pixels, its lower left corner at (x, y). `hatched`: half its pixels knocked out. */
  bitmap(x: number, y: number, u: number, v: number, tw: number, th: number, scale: number, light: number, knock: number, cover: number, hatched: number): void {
    this.put(x, y, tw * scale, th * scale, u, v, scale, hatched, light, knock, cover);
  }

  /** A line of words from (x, y), the lower left corner of its first cell, each letter's pixel `scale` pixels. Returns the pixels it took. */
  text(s: string, x: number, y: number, scale: number, light: number, cover: number): number {
    const cell = this.cell;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code === 32) continue;
      fontCell(code, cell);
      this.put(x + i * GLYPH_W * scale, y, GLYPH_W * scale, GLYPH_H * scale, cell[0]!, cell[1]!, scale, 0, light, 0, cover);
    }
    return s.length * GLYPH_W * scale;
  }

  /** A whole number, 0 to 9999, from (x, y), with no string made. Returns the pixels it took. */
  number(value: number, x: number, y: number, scale: number, light: number, cover: number): number {
    const v = value < 0 ? 0 : value > 9999 ? 9999 : value | 0;
    const digits = v >= 1000 ? 4 : v >= 100 ? 3 : v >= 10 ? 2 : 1;
    let div = digits === 4 ? 1000 : digits === 3 ? 100 : digits === 2 ? 10 : 1;
    const cell = this.cell;
    for (let k = 0; k < digits; k++) {
      fontCell(48 + (((v / div) | 0) % 10), cell);
      this.put(x + k * GLYPH_W * scale, y, GLYPH_W * scale, GLYPH_H * scale, cell[0]!, cell[1]!, scale, 0, light, 0, cover);
      div = (div / 10) | 0;
    }
    return digits * GLYPH_W * scale;
  }

  /** A dash from `seg[0..2]` toward `seg[3..5]`, `pixels` long: two lit rows, and a dark row either side (written first, so the light lies over them). */
  dash(pixels: number, light: number): void {
    if (this.dashN + DASH_ROWS * DASH_FLOATS > this.dashData.length) { this.dropped++; return; }
    const d = this.dashData, s = this.seg;
    let n = this.dashN;
    for (let k = 0; k < DASH_ROWS; k++) {
      // In the order written: the two dark rows (2 and 3), then the two lit (0 and 1).
      const row = k < 2 ? k + 2 : k - 2;
      d[n++] = s[0]!; d[n++] = s[1]!; d[n++] = s[2]!; d[n++] = (row < 2 ? light / 100 : 0) + 2 * row;
      d[n++] = s[3]!; d[n++] = s[4]!; d[n++] = s[5]!; d[n++] = pixels;
    }
    this.dashN = n;
  }

  private readonly uniformData = new Float32Array(20);
  private wallUniforms(p: Program, f: WallFrame, drive: Readonly<OrbDrive>, slots: number, alpha: number): void {
    const gl = this.gl;
    const u = p.uniforms;
    const pose = f.pose;
    gl.useProgram(p.program);
    gl.uniformMatrix3fv(u['uRot']!, false, f.rot);
    gl.uniformMatrix4fv(u['uViewProj']!, false, pose.viewProj);
    for (let b = 0; b < 8; b++) this.bandData[b] = f.bands[b] ?? 0;
    gl.uniform1fv(u['uBands']!, this.bandData);
    // Every other uniform goes up from ONE array made once (2026-11-30, when the wave was joined: the profiler named this
    // function at 290 bytes a frame). A fraction handed to a GL call one at a time is put in a box on the way; a slice of
    // an array is not. The numbers are the same numbers: a float uniform is a 32-bit float either way.
    const n = this.uniformData;
    n[0] = f.rms;
    n[1] = pose.eye[0]!; n[2] = pose.eye[1]!; n[3] = pose.eye[2]!;
    n[4] = pose.mirror; n[5] = pose.sphere; n[6] = pose.near; n[7] = pose.pointK;
    n[8] = drive.t; n[9] = drive.fineT; n[10] = drive.amp; n[11] = drive.turb;
    n[12] = drive.fine; n[13] = drive.twist; n[14] = drive.bias; n[15] = drive.pull;
    n[16] = f.width; n[17] = f.height;
    n[18] = slotPitch(slots) * pose.fy * f.height * 0.5;
    n[19] = alpha;
    gl.uniform1fv(u['uRms']!, n, 0, 1);
    gl.uniform3fv(u['uEye']!, n, 1, 3);
    gl.uniform4fv(u['uCam']!, n, 4, 4);
    gl.uniform4fv(u['uOrbA']!, n, 8, 4);
    gl.uniform4fv(u['uOrbB']!, n, 12, 4);
    gl.uniform2fv(u['uTarget']!, n, 16, 2);
    gl.uniform1fv(u['uPitchPx']!, n, 18, 1);
    gl.uniform1fv(u['uAlpha']!, n, 19, 1);
  }

  /**
   * Draw what was written, dashes first, into whatever is bound. `slots` is how many the globe has
   * (the tile's scale is worked out from their spacing); `alpha` is the layer's own way in and out,
   * 0..1 in sixteenths. Leaves the blend as the intensity pass has it and no vertex array bound.
   */
  flush(f: WallFrame, drive: Readonly<OrbDrive>, slots: number, alpha: number): void {
    if (this.n <= 0 && this.dashN <= 0) return;
    const gl = this.gl;
    // A plate puts out most of what is behind it; everything else adds its light.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.dashN > 0) {
      this.wallUniforms(this.dashProgram, f, drive, slots, alpha);
      gl.bindVertexArray(this.dashVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dashBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.dashData, 0, this.dashN);
      gl.drawArraysInstanced(gl.LINES, 0, 2, this.dashN / DASH_FLOATS);
    }
    if (this.n > 0) {
      this.wallUniforms(this.program, f, drive, slots, alpha);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.uniform1i(this.program.uniforms['uAtlas']!, 0);
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.n);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n / SPRITE_FLOATS);
    }
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.dashVao);
    for (const b of [this.corner, this.ends, this.instances, this.dashBuffer]) gl.deleteBuffer(b);
    gl.deleteTexture(this.texture);
    gl.deleteProgram(this.program.program);
    gl.deleteProgram(this.dashProgram.program);
  }
}

/** How much of a wall layer is shown for a pose, in sixteenths: nothing until the eye is inside, all of it by the end of the way in. */
export function wallAlpha(pose: CameraPose): number {
  if (!pose.inside) return 0;
  return Math.round(smoothstep(0.7, 0.96, pose.enter) * 16) / 16;
}

/** The margin the post pass fades to black, picture pixels: nothing stands in it. */
export function wallEdge(width: number, height: number): number {
  return (2 + Math.max(8, Math.round(0.025 * Math.min(width, height)))) | 0;
}

/* ────────────────────────── the layer ────────────────────────── */

const N = 32;
const LI = Object.freeze({
  bright: hundredths(AGENT_LIGHT.bright), lit: hundredths(AGENT_LIGHT.lit), soft: hundredths(AGENT_LIGHT.soft), dim: hundredths(AGENT_LIGHT.dim), faint: hundredths(AGENT_LIGHT.faint),
  knock: hundredths(AGENT_LIGHT.knock), packet: hundredths(AGENT_LIGHT.packet), trunk: hundredths(AGENT_LIGHT.trunk), trail: hundredths(AGENT_LIGHT.trail), trailNear: hundredths(AGENT_LIGHT.trailNear)
});
/** Each look's lights in hundredths, by state and source: ring, hallmark, glass. Whole numbers, so nothing is boxed on its way to a sprite. */
const LOOK_LIGHT = (() => {
  const out = new Int32Array(5 * 2 * 3);
  for (let state = 0; state < 5; state++) for (let source = 0; source < 2; source++) {
    const l = orbLook(state, source);
    const o = (state * 2 + source) * 3;
    out[o] = hundredths(l.ringLight); out[o + 1] = hundredths(l.markLight); out[o + 2] = hundredths(l.glass);
  }
  return out;
})();
/** How many waiting agents get a plate of words beside their orb, and how many a mark at the edge: the rest are counted on the last. */
export const WAIT_PLATES = 6;
export const EDGE_MARKS = 4;
/** How much larger than drawn a plate beside an orb is taken to be, picture units each side: the wall's swell moves it, and the CPU reckons without it. */
const RECT_PAD = 6;
/** The most rows an orb steps up to stand clear of a neighbour: beyond that the crowd is the crowd, and the first of the report is on top. */
const CROWD_ROWS = 4;
const LINE = GLYPH_H + 1;
/** The wall clock is read this often while somebody waits (frames); between readings the simulation's clock carries it. */
const CLOCK_EVERY = 30;
const RANK_WORDS = 'NO KNOWN PLACE';
const GO_WORDS = 'ANSWER IN ITS TERMINAL';
const NO_TAB_WORDS = 'NO TAB IN THE CONSOLE';
const LATE_WORDS = 'READ LATE';
const ABOUT_WORDS = 'ABOUT';
const MORE_WORDS = 'MORE WAITING';

export interface AgentsStats {
  orbs: number;
  waiting: number;
  /** Waiting agents with a plate beside their orb, and marks at the edge for those not in view. */
  plates: number;
  edges: number;
  /** In the rank by the horizon. */
  ranked: number;
  sprites: number;
  dashes: number;
  /** Sprites that did not fit and were not drawn. */
  dropped: number;
}

export class AgentsLayer {
  /** The pure half: who is where, in motion. */
  readonly view = new AgentsView();
  /** The map the orbs are placed on: main's, by way of `setSnapshot`. */
  readonly places = new PlaceIndex();
  readonly sprites: WallSprites;
  /** False only for measuring: the layer then draws nothing, so its cost is a difference. */
  enabled = true;
  /** The wall clock, ms since epoch: how long an agent has waited is measured against it. The probe sets its own. */
  clock: () => number = () => Date.now();
  private reduced = false;
  private alpha = 0;
  // Where each orb is for the CPU (no displacement): its pixel, whether it is in front and on the canvas, and the tile's scale there.
  private readonly px = new Int32Array(N * 2);
  private readonly vis = new Uint8Array(N);
  private readonly lod = new Uint8Array(N);
  /** What a pointer can find: x, y (from the bottom left), w, h, and whose it is; orbs, then the marks at the edge. */
  private readonly hit = new Int32Array((N + EDGE_MARKS) * 5);
  private hits = 0;
  private readonly fields = new Int32Array(4);
  private readonly rk = new Int32Array(2);
  private readonly boxes = new Int32Array(EDGE_MARKS * 4);
  /**
   * WHERE THE LAYERS MEET (2026-11-30). What this layer's plates of words cover on the picture this
   * frame: the waiting plates beside orbs in view, then the marks at the edge. Picture pixels, x from
   * the left, y UP, four a plate (x, y, w, h). The renderer hands them to the world layer, whose name
   * plates and lens then keep off them, and under which an idle card gives way: a wait is never
   * covered by a name. A plate beside an orb is placed by the GPU with the wall's swell and reckoned
   * here without it, so each is taken a little larger than it is drawn (`RECT_PAD`).
   */
  readonly rects = new Int32Array((WAIT_PLATES + EDGE_MARKS) * 4);
  rectCount = 0;
  /**
   * ORBS AT NEIGHBOURING PLACES (2026-11-30, when the layers met). An orb is 26 tile pixels across and
   * two slots can be 13 apart: agents on neighbouring files stood on each other. Several at ONE place
   * are parted by the fan; these are not at one place. So each place's orbs (a single one, or a whole
   * fan) are taken in the report's order (the waiting first, then the working), and one that would
   * stand on a company already placed steps UP by whole rows on a longer trunk until it is clear:
   * `lift`, in rows of `ORB.fanRow`. Every orb is still planted on ITS OWN file; nothing is moved
   * sideways off its place. Reckoned from where the orbs are on the picture this frame, so it is
   * right however the globe is turned and at every size a tile is drawn; whole rows, so it steps
   * rather than slides.
   */
  private readonly lift = new Uint8Array(N);
  private readonly crowd = new Int32Array(N * 4);
  private readonly stat = { plates: 0, edges: 0, sprites: 0, dashes: 0, dropped: 0 };
  private width = 0;
  private height = 0;
  private k = 1;
  private edge = 10;
  /** The wall clock as last read, and the simulation's time when it was; and how many frames ago. */
  private readonly wall = new Float64Array(2);
  private sinceClock = CLOCK_EVERY;
  private readonly owned: boolean;

  /** `shared`: sprites made elsewhere, to draw through. Left out, the layer makes its own (and the "since you left" layer may be handed them). */
  constructor(gl: WebGL2RenderingContext, shared?: WallSprites) {
    this.owned = !shared;
    this.sprites = shared ?? new WallSprites(gl);
  }

  /* ── data in ── */

  /** The map main sent (the same snapshot the world layer is given): where a path is. Null: there is none. An event, not a frame. */
  setSnapshot(snapshot: { n: number; entries: readonly { slot: number; path: string }[] } | null): void {
    this.places.set(snapshot);
    this.view.setPlaces(this.places);
  }

  /** The report main sent, already read (`readAgentsReport`), at the simulation's time. Null clears the layer. An event, not a frame. */
  setReport(report: AgentsReport | null, sim: WallClock): void {
    this.view.setReport(report, this.places, sim.time);
    this.sinceClock = CLOCK_EVERY;
  }

  setReducedMotion(on: boolean): void { this.reduced = on; this.view.setReducedMotion(on); }

  /* ── what the controller asks ── */

  /**
   * The orb under a point of the canvas (NDC), from the last frame drawn: its index in the report,
   * or -1. A mark at the edge answers for the agent it points to. Performs nothing.
   */
  pick(ndcX: number, ndcY: number): number {
    const x = (ndcX * 0.5 + 0.5) * this.width, y = (ndcY * 0.5 + 0.5) * this.height;
    const h = this.hit;
    // Asked from the last written: the marks at the edge are over everything, and the first of the report is over the rest.
    for (let i = this.hits - 1; i >= 0; i--) {
      const o = i * 5;
      if (x >= h[o]! && x < h[o]! + h[o + 2]! && y >= h[o + 1]! && y < h[o + 1]! + h[o + 3]!) return h[o + 4]!;
    }
    return -1;
  }

  /** Where orb `index` is on the canvas, NDC, into `out`; false when it is not in view. */
  where(index: number, out: Float64Array): boolean {
    if (index < 0 || index >= this.view.count || !this.vis[index] || !this.width) return false;
    out[0] = ((this.px[index * 2]! + 0.5) / this.width) * 2 - 1;
    out[1] = ((this.px[index * 2 + 1]! + 0.5) / this.height) * 2 - 1;
    return true;
  }

  /** The next waiting orb after `index` (-1 to begin), round and round; -1 when nobody waits. For a key. */
  waitingAfter(index: number): number { return this.view.nextWaiting(index); }

  stats(): AgentsStats {
    return { orbs: this.view.count, waiting: this.view.waiting, plates: this.stat.plates, edges: this.stat.edges, ranked: this.view.rankCount, sprites: this.stat.sprites, dashes: this.stat.dashes, dropped: this.stat.dropped };
  }

  /* ── the frame ── */

  /**
   * Once a frame, into the intensity target, after the orbit's cards and before the pointer's marks.
   * `sim` is the Workbench's one clock: the orbs move on it, so pausing, slowing and scrubbing the
   * simulation pause, slow and scrub them.
   */
  draw(f: WallFrame, drive: Readonly<OrbDrive>, sim: WallClock): void {
    this.alpha = this.enabled ? wallAlpha(f.pose) : 0;
    this.hits = 0;
    this.rectCount = 0;
    const stat = this.stat;
    stat.plates = 0; stat.edges = 0; stat.sprites = 0; stat.dashes = 0; stat.dropped = 0;
    if (this.alpha <= 0) return;
    const view = this.view;
    view.clock[0] = sim.time;
    view.run();
    if (!view.count) return;
    const s = this.sprites;
    s.begin();
    const w = f.width, h = f.height;
    if (w !== this.width || h !== this.height) { this.width = w; this.height = h; this.k = cardScale(w, h) | 0; this.edge = wallEdge(w, h); }
    const k = this.k;
    const tick = (((sim.time > 0 ? sim.time : 0) * WORLD_FPS) / 1000) | 0;
    this.locate(f);
    for (let i = 0; i < view.count; i++) if (view.moving[i] || view.trail[i]! > 0) this.trail(i, k);
    // The far end of the report first, so the first of it (the waiting, then the working) is on top where two meet.
    // The rank's plate goes down first: the orbs in it stand on it.
    if (view.rankCount > 0) this.rankWords(k);
    for (let i = view.count - 1; i >= 0; i--) this.orb(i, k, tick, sim);
    if (view.waiting > 0) this.marks(f, k, sim);
    stat.sprites = s.count; stat.dashes = s.dashes; stat.dropped = s.dropped;
    s.flush(f, drive, this.places.n, this.alpha);
  }

  /** Where every orb is for the CPU, without the surface's displacement: written out, because this is the frame loop. */
  private locate(f: WallFrame): void {
    const view = this.view;
    const pose = f.pose;
    const m = f.rot, vp = pose.viewProj;
    const sphere = pose.sphere, near = pose.near;
    const ex = pose.eye[0]!, ey = pose.eye[1]!, ez = pose.eye[2]!;
    const pitchPx = slotPitch(this.places.n) * pose.fy * f.height * 0.5;
    for (let i = 0; i < view.count; i++) {
      this.vis[i] = 0; this.lod[i] = 1;
      if (view.slot[i]! < 0) continue;
      const o = i * 3;
      const ux = view.at[o]! * pose.mirror, uy = view.at[o + 1]!, uz = view.at[o + 2]!;
      const wx = (m[0]! * ux + m[3]! * uy + m[6]! * uz) * sphere, wy = (m[1]! * ux + m[4]! * uy + m[7]! * uz) * sphere, wz = (m[2]! * ux + m[5]! * uy + m[8]! * uz) * sphere;
      const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!;
      if (cw < near * 1.5) continue;
      const nx = (vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!) / cw, ny = (vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!) / cw;
      this.px[i * 2] = Math.floor((nx * 0.5 + 0.5) * f.width);
      this.px[i * 2 + 1] = Math.floor((ny * 0.5 + 0.5) * f.height);
      if (nx < -1 || nx > 1 || ny < -1 || ny > 1) continue;
      this.vis[i] = 1;
      // The tile's own level of detail, as the vertex shader works it out.
      const rx = wx - ex, ry = wy - ey, rz = wz - ez;
      const dist = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
      const wl = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
      const facing = Math.abs((wx * rx + wy * ry + wz * rz) / (wl * dist));
      const wv = cw > near ? cw : near;
      const across = (facing * dist) / wv;
      const pitch = ((pitchPx * sphere) / wv) * (across < 1 ? across : 1);
      const scale = pitch < TIER.tile ? 1 : Math.floor(pitch / TIER.step);
      this.lod[i] = scale < 1 ? 1 : scale > TIER.maxScale ? TIER.maxScale : scale;
    }
    // ORBS AT NEIGHBOURING PLACES: each place's company, in the report's order, steps up clear of those already placed.
    const box = this.crowd;
    for (let i = 0; i < view.count; i++) {
      this.lift[i] = 0;
      box[i * 4 + 2] = 0;
      if (view.slot[i]! < 0) continue;
      // One of a fan stands with its fan: the first of the company decides for all of it.
      if (view.fanIndex[i] !== 0) {
        for (let j = 0; j < i; j++) if (view.slot[j] === view.slot[i] && view.fanIndex[j] === 0) { this.lift[i] = this.lift[j]!; break; }
        continue;
      }
      if (!this.vis[i]) continue;
      const sc = this.lod[i]!;
      const count = view.fanCount[i]!;
      const cols = count < ORB.fanCols ? count : ORB.fanCols;
      const rows = ((count + ORB.fanCols - 1) / ORB.fanCols) | 0;
      // The company's own room, tile pixels: its orbs, their brackets, and the mark over a waiting one.
      const wide = (cols - 1) * ORB.fanPitch + ORB.size * ORB.zoom + 2 * (ORB.bracketOut + 2) * ORB.zoom;
      const tall = (rows - 1) * ORB.fanRow + ORB.size * ORB.zoom + 4;
      const raised = view.state[i] !== AS.ended;
      const x0 = this.px[i * 2]! - ((wide * sc) >> 1), w = wide * sc, h = tall * sc;
      let level = 0;
      let y0 = this.px[i * 2 + 1]! + (raised ? ORB.rise : ORB.sunk) * sc;
      // An agent that has ended has sunk onto its place and stays there: it is the others that step over it.
      for (; raised && level < CROWD_ROWS; level++) {
        y0 = this.px[i * 2 + 1]! + (ORB.rise + level * ORB.fanRow) * sc;
        let free = 1;
        for (let j = 0; j < i; j++) {
          const o = j * 4;
          if (box[o + 2]! <= 0) continue;
          if (x0 < box[o]! + box[o + 2]! && x0 + w > box[o]! && y0 < box[o + 1]! + box[o + 3]! && y0 + h > box[o + 1]!) { free = 0; break; }
        }
        if (free) break;
      }
      if (level >= CROWD_ROWS) { level = CROWD_ROWS - 1; y0 = this.px[i * 2 + 1]! + (ORB.rise + level * ORB.fanRow) * sc; }
      this.lift[i] = level;
      box[i * 4] = x0; box[i * 4 + 1] = y0; box[i * 4 + 2] = w; box[i * 4 + 3] = h;
    }
  }

  /** The dashes behind a travelling orb: from where it set off to where it is, along the great circle, drawn in from the far end once it has arrived. */
  private trail(i: number, k: number): void {
    const view = this.view;
    const s = this.sprites;
    const o = i * 3;
    const fx = view.from[o]!, fy = view.from[o + 1]!, fz = view.from[o + 2]!;
    const px = view.at[o]!, py = view.at[o + 1]!, pz = view.at[o + 2]!;
    const dot = fx * px + fy * py + fz * pz;
    const gone = Math.acos(dot < -1 ? -1 : dot > 1 ? 1 : dot);
    const step = AGENT_MOTION.dashRad;
    const count = Math.floor(gone / step);
    if (count < 1) return;
    // The unit vector across from the start, in the plane of the way.
    let ex = px - fx * dot, ey = py - fy * dot, ez = pz - fz * dot;
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (el < 1e-9) return;
    ex /= el; ey /= el; ez /= el;
    const shown = view.shown[i]!;
    const first = Math.floor((1 - view.trail[i]!) * count);
    const seg = s.seg;
    for (let j = first < 0 ? 0 : first; j < count; j++) {
      const a0 = j * step, a1 = a0 + step;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      seg[0] = fx * c0 + ex * s0; seg[1] = fy * c0 + ey * s0; seg[2] = fz * c0 + ez * s0;
      seg[3] = fx * c1 + ex * s1; seg[4] = fy * c1 + ey * s1; seg[5] = fz * c1 + ez * s1;
      // Faint, and a little brighter toward the orb: which way it went.
      s.dash(AGENT_MOTION.dashPx * k, ((LI.trail + ((LI.trailNear - LI.trail) * (j + 1)) / count) * shown) | 0);
    }
  }

  /** One orb: its trunk, its glass, its ring, its hallmark, and what its state adds. */
  private orb(i: number, k: number, tick: number, sim: WallClock): void {
    const view = this.view;
    const s = this.sprites;
    const shown = view.shown[i]!;
    if (shown <= 0.01) return;
    // In sixteenths, as hundredths: the dissolve has sixteen steps.
    const cover = (Math.round(shown * 16) * 6.25) | 0;
    const ranked = view.slot[i]! < 0;
    // On the wall the GPU multiplies by the tile's scale; in the rank a unit is one picture unit.
    const u = ranked ? k : 1;
    if (ranked) {
      if (view.rank[i]! < 0) return;
      rankPlace(view.rank[i]!, this.width, k, this.edge, this.rk);
      s.screen(this.rk[0]!, this.rk[1]!);
      this.px[i * 2] = this.rk[0]!; this.px[i * 2 + 1] = this.rk[1]!;
      this.vis[i] = 1; this.lod[i] = k;
    } else {
      s.wall(view.at, i * 3, ANCHOR.wallScaled);
    }
    const state = view.state[i]!, source = view.source[i]!;
    const look = orbLook(state, source);
    const lo = (state * 2 + source) * 3;
    // Picture pixels to the orb's pixel; the orb's foot and its left edge, from its place.
    const z = ORB.zoom * u;
    const fx = (Math.round(view.fanAt[i * 2]!) | 0) * u, fy = (Math.round(view.fanAt[i * 2 + 1]!) | 0) * u;
    // Stepped up clear of an orb at a neighbouring place: whole rows, on a longer trunk. None in the rank, none once ended.
    const up = ranked || !look.raised ? 0 : this.lift[i]! * ORB.fanRow * u;
    const base = (look.raised ? ORB.rise : ORB.sunk) * u + fy + up;
    const left = fx - ((ORB.size * z) >> 1);
    const count = view.fanCount[i]!;
    // The trunk: one for the place; a fan joins on a bus above it, each of its lowest row by a stub.
    if (ranked) s.rect(-u, 0, 2 * u, base, LI.soft, 0, cover, 0, u);
    else if (look.raised) {
      // Planted on the top edge of its place: a foot, so it is seen WHICH place.
      if (count <= 1 || view.fanIndex[i] === 0) s.rect(-3 * u, (ORB.trunkFrom - 1) * u, 6 * u, u, LI.trunk, 0, cover, 0, u);
      if (count <= 1) s.rect(-u, ORB.trunkFrom * u, 2 * u, base - ORB.trunkFrom * u, LI.trunk, 0, cover, 0, u);
      else if (fy === 0) {
        if (view.fanIndex[i] === 0) {
          const cols = count < ORB.fanCols ? count : ORB.fanCols;
          const half = (((cols - 1) * ORB.fanPitch) >> 1) * u;
          s.rect(-u, ORB.trunkFrom * u, 2 * u, (ORB.bus - ORB.trunkFrom) * u + up, LI.trunk, 0, cover, 0, u);
          s.rect(-half - u, ORB.bus * u + up, 2 * half + 2 * u, u, LI.trunk, 0, cover, 0, u);
        }
        s.rect(fx - u, (ORB.bus + 1) * u + up, 2 * u, base - (ORB.bus + 1) * u - up, LI.trunk, 0, cover, 0, u);
      }
    }
    const A = AGENT_ATLAS;
    // The glass: it puts out the wall behind the orb, so the hallmark is read on dark.
    s.bitmap(left, base, A.ringX + RING.disc * A.ringPitch, A.ringY, ORB.size, ORB.size, z, LOOK_LIGHT[lo + 2]!, LI.knock, cover, 0);
    s.bitmap(left, base, A.ringX + look.ring * A.ringPitch, A.ringY, ORB.size, ORB.size, z, LOOK_LIGHT[lo]!, 0, cover, 0);
    s.bitmap(left + ORB.mark * z, base + ORB.mark * z, A.hallX + view.hallmark[i]! * A.hallPitch, A.hallY, HALLMARK, HALLMARK, z, LOOK_LIGHT[lo + 1]!, 0, cover, look.hatched ? 1 : 0);
    // A turn is running: a packet of three pixels goes round the ring, a pixel a step of the 12 fps timeline. Reduced motion: it stands at the top.
    if (look.packet) {
      const head = this.reduced ? 1 : tick % RING_STEPS;
      for (let n = 0; n < 3; n++) {
        const at = (((head - n) % RING_STEPS) + RING_STEPS) % RING_STEPS;
        s.rect(left + RING_PATH[at * 2]! * z, base + (ORB.size - 1 - RING_PATH[at * 2 + 1]!) * z, z, z, LI.packet - n * 25, 0, cover, 0, z);
      }
    }
    if (look.brackets) this.brackets(i, left, base, z, cover, look.brackets === 2 ? 1 : 0, look.query, sim);
    // What a pointer finds: the orb's own square (on the wall, at the tile's scale as the CPU reckons it).
    if (this.vis[i] && this.hits < N + EDGE_MARKS) {
      const sc = ranked ? 1 : this.lod[i]!;
      const o = this.hits++ * 5;
      const hit = this.hit;
      hit[o] = this.px[i * 2]! + left * sc; hit[o + 1] = this.px[i * 2 + 1]! + base * sc; hit[o + 2] = ORB.size * z * sc; hit[o + 3] = ORB.size * z * sc; hit[o + 4] = i;
    }
  }

  /** THE WAITING MARK on an orb: two brackets that close on it in two steps and then stand still; and the `?` over it, once a second. `z`: picture pixels to the orb's pixel. */
  private brackets(i: number, left: number, base: number, z: number, cover: number, dotted: number, query: boolean, sim: WallClock): void {
    const s = this.sprites;
    const since = (sim.time - this.view.waitSeen[i]!) | 0;
    const gap = (ORB.bracketOut + bracketGap(since, this.reduced)) * z;
    const tall = (ORB.size + 2) * z;
    const arm = (ORB.bracketArm - 1) * z;
    const x0 = left - gap - z, x1 = left + ORB.size * z + gap;
    const y0 = base - z;
    s.rect(x0, y0, z, tall, LI.bright, 0, cover, dotted, z);
    s.rect(x0 + z, y0, arm, z, LI.bright, 0, cover, dotted, z);
    s.rect(x0 + z, y0 + tall - z, arm, z, LI.bright, 0, cover, dotted, z);
    s.rect(x1, y0, z, tall, LI.bright, 0, cover, dotted, z);
    s.rect(x1 - arm, y0, arm, z, LI.bright, 0, cover, dotted, z);
    s.rect(x1 - arm, y0 + tall - z, arm, z, LI.bright, 0, cover, dotted, z);
    // Only a hook says "it is waiting for you": a transcript cannot tell that from a long command, and asks nothing.
    if (query && waitBlink(since, this.reduced)) s.text('?', left + ORB.mark * z, base + (ORB.size + 2) * z, z, LI.bright, cover);
  }

  /** The rank's own words, under it, and the rule it stands on. */
  private rankWords(k: number): void {
    const s = this.sprites;
    const rk = this.rk;
    const across = ORB.size * ORB.zoom * k;
    rankPlace(this.view.rankCount - 1, this.width, k, this.edge, rk);
    const lastX = rk[0]!, rows = rk[1]!;
    rankPlace(0, this.width, k, this.edge, rk);
    const x0 = rk[0]! - (across >> 1);
    // One row: the rule runs under its orbs. More: under the whole width of the first.
    const wide = rows === rk[1] ? lastX - x0 + (across >> 1) + k : this.width - 2 * x0;
    const words = RANK_WORDS.length * GLYPH_W * k;
    const pw = (wide > words ? wide : words) + 8 * k;
    // Its top: over the highest row of orbs (the first row is the lowest).
    const top = rows - rk[1]! + (ORB.rise + ORB.size * ORB.zoom + 4) * k;
    s.screen(x0, rk[1]!);
    // A plate of its own: the map does not show through the rank, so it is never taken for part of it.
    s.rect(-4 * k, -(GLYPH_H + 6) * k, pw, top + (GLYPH_H + 6) * k, 3, LI.knock, 100, 0, k);
    s.rect(-4 * k, top - k, pw, k, LI.dim, 0, 100, 1, k);
    s.rect(0, -2 * k, pw - 8 * k, k, LI.lit, 0, 100, 0, k);
    s.text(RANK_WORDS, 0, -(GLYPH_H + 4) * k, k, LI.lit, 100);
  }

  /** How long, `seconds` of it, from (x, y): digits and units, no string made. Returns the pixels it took. */
  private waited(seconds: number, x: number, y: number, k: number, light: number, about: number): number {
    const s = this.sprites;
    const f = this.fields;
    waitedFieldsS(seconds, f);
    let at = x;
    if (about) at += s.text(ABOUT_WORDS, at, y, k, light, 100) + GLYPH_W * k;
    for (let n = 0; n < 2; n++) {
      if (f[n * 2]! < 0) break;
      if (n) at += GLYPH_W * k;
      at += s.number(f[n * 2]!, at, y, k, light, 100) + GLYPH_W * k;
      at += s.text(WAIT_UNITS[f[n * 2 + 1]!]!, at, y, k, light, 100);
    }
    return at - x;
  }

  /**
   * THE WAITING MARK's words: for each waiting agent, a plate beside its orb when the orb is in view,
   * and when it is not, a mark at the edge of the view with an arrow along the shortest turn to it.
   */
  private marks(f: WallFrame, k: number, sim: WallClock): void {
    const view = this.view;
    const s = this.sprites;
    const pose = f.pose;
    const w = f.width, h = f.height;
    const edge = this.edge;
    // The wall clock, read now and then; between readings the simulation's clock carries it.
    if (++this.sinceClock >= CLOCK_EVERY) { this.sinceClock = 0; this.wall[0] = this.clock(); this.wall[1] = sim.time; }
    const now = this.wall[0]! + (sim.time - this.wall[1]!);
    const E = EDGE;
    let plates = 0, edges = 0, uncounted = 0;
    for (let n = 0; n < view.waiting; n++) {
      const i = view.waitOrder[n]!;
      if (view.shown[i]! < 0.5) continue;
      const ranked = view.slot[i]! < 0;
      let inView = ranked;
      if (!ranked) {
        // Where it is for the eye: its direction from the eye, in the camera's own frame.
        const o = i * 3;
        const m = f.rot, v = pose.view;
        const ux = view.at[o]! * pose.mirror, uy = view.at[o + 1]!, uz = view.at[o + 2]!;
        const wx = (m[0]! * ux + m[3]! * uy + m[6]! * uz) * pose.sphere, wy = (m[1]! * ux + m[4]! * uy + m[7]! * uz) * pose.sphere, wz = (m[2]! * ux + m[5]! * uy + m[8]! * uz) * pose.sphere;
        E[0] = v[0]! * wx + v[4]! * wy + v[8]! * wz + v[12]!;
        E[1] = v[1]! * wx + v[5]! * wy + v[9]! * wz + v[13]!;
        E[2] = v[2]! * wx + v[6]! * wy + v[10]! * wz + v[14]!;
        E[3] = pose.fx; E[4] = pose.fy; E[5] = pose.aspect;
        // In view means the whole orb is on the picture: its square and its brackets, clear of the edge.
        E[6] = ((edge + 26 * this.lod[i]!) * 2) / w; E[7] = ((edge + 66 * this.lod[i]!) * 2) / h;
        inView = edgeMarkR() === 1;
      }
      const late = view.source[i] === 1 ? 1 : 0;
      const title = view.titles[i]!, what = view.waits[i]!;
      const leads = view.console[i] ? GO_WORDS : NO_TAB_WORDS;
      const seconds = ((now - view.waitSince[i]!) / 1000) | 0;
      const since = (sim.time - view.waitSeen[i]!) | 0;
      if (inView) {
        if (plates >= WAIT_PLATES) continue;
        plates++;
        // Beside the orb: to the right of its whole fan, or to the left where the picture ends.
        const long = late ? ABOUT_WORDS.length + 13 + LATE_WORDS.length : 11;
        const cols = Math.max(title.length, what.length, leads.length, long) | 0;
        const pw = (cols * GLYPH_W + 8) * k, ph = (4 * LINE + 5) * k;
        const count = view.fanCount[i]!;
        const fanCols = count < ORB.fanCols ? count : ORB.fanCols;
        // From the place to clear of the whole fan and its brackets, tile pixels.
        const half = (((fanCols - 1) * ORB.fanPitch) >> 1) + ((ORB.size * ORB.zoom) >> 1) + (ORB.bracketOut + 5) * ORB.zoom + 3;
        const sc = ranked ? k : this.lod[i]!;
        const right = this.px[i * 2]! + half * sc + pw + edge < w;
        // One under another when several at one place are waiting (in the rank: one over another, above it).
        let under = 0;
        for (let q = 0; q < n; q++) { const j = view.waitOrder[q]!; if (j !== i && (ranked ? view.slot[j]! < 0 : view.slot[j] === view.slot[i]) && view.shown[j]! >= 0.5) under++; }
        if (ranked) {
          // Over the rank, clear of the orbs in it and of the mark over this one; kept on the picture.
          const lift = (ORB.rise + (ORB.size + 2 + GLYPH_H + 3) * ORB.zoom) * k;
          const x = this.px[i * 2]! - ((ORB.size * ORB.zoom * k) >> 1);
          s.screen(x + pw + edge > w ? w - edge - pw : x, this.px[i * 2 + 1]!);
          s.shift(0, lift + under * (ph + 2 * k));
          if (this.rectCount < WAIT_PLATES + EDGE_MARKS) {
            const ro = this.rectCount++ * 4, rr = this.rects;
            rr[ro] = x + pw + edge > w ? w - edge - pw : x; rr[ro + 1] = this.px[i * 2 + 1]! + lift + under * (ph + 2 * k); rr[ro + 2] = pw; rr[ro + 3] = ph;
          }
        } else {
          s.wall(view.at, i * 3, ANCHOR.wallOffset);
          s.attach(right ? half : -half, ORB.rise + this.lift[i]! * ORB.fanRow);
          s.shift(right ? 0 : -pw, -under * (ph + 2 * k));
          if (this.rectCount < WAIT_PLATES + EDGE_MARKS) {
            // Reckoned without the wall's swell, which the GPU places it with: taken a little larger than it is drawn.
            const ro = this.rectCount++ * 4, rr = this.rects, pad = RECT_PAD * k;
            rr[ro] = this.px[i * 2]! + (right ? half * sc : -half * sc - pw) - pad; rr[ro + 1] = this.px[i * 2 + 1]! + (ORB.rise + this.lift[i]! * ORB.fanRow) * sc - under * (ph + 2 * k) - pad; rr[ro + 2] = pw + 2 * pad; rr[ro + 3] = ph + 2 * pad;
          }
        }
        this.plate(pw, ph, k, late);
        const x = 4 * k;
        let y = ph - (3 + GLYPH_H) * k;
        s.text(title, x, y, k, LI.bright, 100);
        y -= LINE * k;
        s.text(what, x, y, k, LI.bright, 100);
        y -= LINE * k;
        const used = this.waited(seconds, x, y, k, LI.lit, late);
        if (late) s.text(LATE_WORDS, x + used + GLYPH_W * k, y, k, LI.soft, 100);
        y -= LINE * k;
        s.text(leads, x, y, k, view.console[i] ? LI.lit : LI.soft, 100);
        continue;
      }
      if (edges >= EDGE_MARKS) { uncounted++; continue; }
      // At the edge, toward it: an arrow, its hallmark, what it waits for, for how long, and who.
      const dir = E[10]! | 0;
      const cols = Math.max(what.length, (late ? 18 : 12) + title.length) | 0;
      // The hallmark and the arrow at two pixels a pixel: they are read at the edge of the eye.
      const big = 2 * k;
      const bw = ((cols + 1) * GLYPH_W + 14) * k + HALLMARK * big, bh = (2 * LINE + 5) * k;
      const reach = AGENT_ATLAS.arrow * big + 4 * k;
      const lo = edge + reach, hiX = w - edge - reach - bw, hiY = h - edge - reach - bh;
      let bx = Math.round((E[8]! * 0.5 + 0.5) * w) - (bw >> 1), by = Math.round((E[9]! * 0.5 + 0.5) * h) - (bh >> 1);
      bx = bx < lo ? lo : bx > hiX ? hiX : bx;
      by = by < lo ? lo : by > hiY ? hiY : by;
      // Clear of the marks already placed: along the edge it sits on, a step at a time, either way.
      const upright = dir === 0 || dir === 4 || ((dir & 1) === 1 && Math.abs(E[8]!) >= 1 - E[6]! - 1e-6);
      for (let go = 0; go <= 2 * EDGE_MARKS; go++) {
        const stepN = go === 0 ? 0 : (go & 1 ? 1 : -1) * ((go + 1) >> 1);
        const tx = upright ? bx : bx + stepN * (bw + 3 * k), ty = upright ? by + stepN * (bh + 3 * k) : by;
        if (tx < lo || tx > hiX || ty < lo || ty > hiY) continue;
        let free = 1;
        for (let q = 0; q < edges; q++) {
          const b = this.boxes, qo = q * 4;
          if (tx < b[qo]! + b[qo + 2]! + 2 * k && tx + bw + 2 * k > b[qo]! && ty < b[qo + 1]! + b[qo + 3]! + 2 * k && ty + bh + 2 * k > b[qo + 1]!) { free = 0; break; }
        }
        if (free) { bx = tx; by = ty; break; }
      }
      const bo = edges * 4;
      this.boxes[bo] = bx; this.boxes[bo + 1] = by; this.boxes[bo + 2] = bw; this.boxes[bo + 3] = bh;
      edges++;
      if (this.rectCount < WAIT_PLATES + EDGE_MARKS) {
        const ro = this.rectCount++ * 4, rr = this.rects;
        rr[ro] = bx; rr[ro + 1] = by; rr[ro + 2] = bw; rr[ro + 3] = bh;
      }
      s.screen(bx, by);
      this.plate(bw, bh, k, late);
      // The arrow, outside the plate on the side the turn is.
      const arrow = AGENT_ATLAS.arrow * big;
      const ax = dir === 0 || dir === 1 || dir === 7 ? bw + 2 * k : dir === 3 || dir === 4 || dir === 5 ? -arrow - 2 * k : (bw - arrow) >> 1;
      const ay = dir === 1 || dir === 2 || dir === 3 ? bh + 2 * k : dir === 5 || dir === 6 || dir === 7 ? -arrow - 2 * k : (bh - arrow) >> 1;
      s.bitmap(ax, ay, AGENT_ATLAS.arrowX + dir * AGENT_ATLAS.arrowPitch, AGENT_ATLAS.arrowY, AGENT_ATLAS.arrow, AGENT_ATLAS.arrow, big, LI.bright, 0, 100, 0);
      s.bitmap(4 * k, (bh - HALLMARK * big) >> 1, AGENT_ATLAS.hallX + view.hallmark[i]! * AGENT_ATLAS.hallPitch, AGENT_ATLAS.hallY, HALLMARK, HALLMARK, big, LI.bright, 0, 100, 0);
      const tx = 8 * k + HALLMARK * big;
      s.text(what, tx, bh - (3 + GLYPH_H) * k, k, LI.bright, 100);
      const used = this.waited(seconds, tx, 3 * k, k, LI.lit, late);
      s.text(title, tx + used + GLYPH_W * k, 3 * k, k, LI.soft, 100);
      // The `?`, once a second, in the plate's corner: only when a hook said so.
      if (!late && waitBlink(since, this.reduced)) s.text('?', bw - (GLYPH_W + 3) * k, bh - (3 + GLYPH_H) * k, k, LI.bright, 100);
      if (this.hits < N + EDGE_MARKS) {
        const o = this.hits++ * 5;
        this.hit[o] = bx; this.hit[o + 1] = by; this.hit[o + 2] = bw; this.hit[o + 3] = bh; this.hit[o + 4] = i;
      }
    }
    // More are waiting out of view than there are marks: said on a line by the last, never dropped.
    if (uncounted > 0 && edges > 0) {
      const b = this.boxes, o = (edges - 1) * 4;
      const below = b[o + 1]! - (LINE + 4) * k >= edge;
      s.screen(b[o]!, below ? b[o + 1]! - (LINE + 3) * k : b[o + 1]! + b[o + 3]! + 2 * k);
      s.rect(0, 0, (MORE_WORDS.length + 6) * GLYPH_W * k, (LINE + 1) * k, 2, LI.knock, 100, 0, k);
      let at = 3 * k;
      at += s.text('+', at, k, k, LI.bright, 100);
      at += s.number(uncounted, at, k, k, LI.bright, 100) + GLYPH_W * k;
      s.text(MORE_WORDS, at, k, k, LI.bright, 100);
    }
    this.stat.plates = plates; this.stat.edges = edges;
  }

  /** A plate of words, its lower left corner where the sprites are attached: it puts out the wall behind it, inside an outline that is dotted when what it says was read late. */
  private plate(w: number, h: number, k: number, dotted: number): void {
    const s = this.sprites;
    s.rect(0, 0, w, h, 3, LI.knock, 100, 0, k);
    s.rect(0, h - k, w, k, LI.lit, 0, 100, dotted, k);
    s.rect(0, 0, w, k, LI.dim, 0, 100, dotted, k);
    s.rect(0, k, k, h - 2 * k, LI.lit, 0, 100, dotted, k);
    s.rect(w - k, k, k, h - 2 * k, LI.dim, 0, 100, dotted, k);
  }

  destroy(): void {
    if (this.owned) this.sprites.destroy();
  }
}
