import { GLYPH_KIND } from '@shared/globe-atlas.js';
import type { HoloItem, HoloScene } from '@shared/holo-scene.js';
import { orbDisplacement, type OrbDrive } from '@shared/orb.js';
import { buildBorders, buildGround, buildWorldMap, cellOutline, countryOutline, slotFacts, type WorldMap } from '@shared/workbench-borders.js';
import { projectPoint, smoothstep, type CameraPose } from '@shared/workbench-camera.js';
import { WB_CONTROL, type PickIndex } from '@shared/workbench-control.js';
import {
  ATLAS_H, ATLAS_W, BARE, BROKEN_X, BROKEN_Y, FONT_ADVANCE, FONT_CAP, FONT_CELL_BASE, FONT_CELL_H, FONT_CELL_W, FONT_LINE, FRAME_PER_ROW, FRAME_PITCH, FRAME_Y,
  ICON, ICON_PER_ROW, ICON_PITCH, ICON_Y, LIGHT, MINI, MINI_Y, RECENCY, TIER, TILE, activityOf, bakeAtlas, classIndex, fontOrigin, glyphIndex, iconOrigin,
  tileLabel, worldTick, type TileLabel
} from '@shared/workbench-icons.js';
import { SlotIndex, WORLD_SLOTS, slotAt, slotGraph, type SlotGraph, type WorldEntry, type WorldSnapshot } from '@shared/workbench-slots.js';
import { normalisePath } from '@shared/usage.js';
import { GLSL_SIMPLEX3, createBuffer, createProgram, updateBuffer, type Buffer, type Mat3, type Program } from './gl.js';
import { ORB_GLSL_CAM, type Globe } from './globe.js';

/**
 * The WORLD on the Workbench's sphere (docs/14-WORKBENCH.md § The world): every file in its own
 * slot, folders as countries with borders, and a tile for each file that says what it is, where it
 * is and how it is. The data and the rules are packages/shared/workbench-slots.ts (the slots),
 * -borders.ts (who owns what, the lines) and -icons.ts (the visual language); this file draws them.
 *
 * WHEN. Only while the Workbench has the camera (`engaged` in renderer.ts). At rest outside this
 * layer draws nothing and touches nothing, so the orb in the 480 window is the picture it was. It
 * fades in over the first fifth of the way in, by an ordered dissolve, and out the same way.
 *
 * WHAT, in four draws:
 *   ground    every claimed cell, tinted by its country: TRIANGLES in one static buffer, through the
 *             globe's own program, so the ground turns, flips, displaces and dithers as the grid does;
 *   borders   coast, country and province lines: LINES in one static buffer, the same way;
 *   tiles     one instanced quad per file, in one draw call, from ONE atlas texture. The vertex
 *             shader puts each slot through the camera, measures how many pixels it has to itself,
 *             and picks what it can be there: a point, a 5 x 5 mini of its class, its 7 x 7 icon, or
 *             the framed 11 x 11 tile at 1, 2 or 3 times. Every tile is a whole number of pixels,
 *             snapped to the pixel grid, sampled with `texelFetch`: no filter, no fraction;
 *   labels    the hovered and the selected file's names, in Departure Mono's own pixels at a whole
 *             multiple of 11 px, on the overlay at the canvas's own resolution. The letters are data
 *             in the same atlas: no canvas draws them, so no font stack can soften them.
 * The first three are light in the intensity pass, so post.ts makes every pixel of them one of the
 * six blues. The ground and borders are rebuilt only when ownership changes; per frame the CPU sets
 * uniforms and finds the slot under the ray, and that is all.
 *
 * FROM WHAT. Real paths only: the map main sends (`setSnapshot`: the `workbench:world` event, by way
 * of ./useWorkbench.ts, which refuses one that does not parse), and, until main has sent one, every
 * item the activity feed has put on the globe this session (`setScene`), each in the slot its
 * coordinate names. Nothing here invents a file.
 *
 * WHERE THE LAYERS MEET (2026-11-30).
 *   - WHAT THE RAY IS ON is the controller's to say (./workbench.ts), once, for every layer. This
 *     layer answers its question (`nearest`: which file is nearest a direction, found by walking the
 *     lattice from where the ray was last, never by reading 4,096 files) and is TOLD the answer
 *     (`setTarget`). It finds no hover of its own, so it cannot disagree with the reticle.
 *   - ONE NAME FOR ONE FILE. A file that has a card in orbit is named by its card; this layer draws
 *     no plate for it. A file with none is named by a plate here, under the ray or chosen.
 *   - WHICH YIELDS (`CardRects`, the orbit layer). A card that is open or being worked on never
 *     yields. The ray's plate comes next: it takes the first side of its tile that is clear of every
 *     card, and failing that the first that is clear of every card that does not yield; the idle
 *     cards under it then give way (the orbit layer draws them as ghosts: it reads `plates`). A
 *     plate with no side clear of a card that does not yield is not drawn at all: the HUD still says
 *     the name. Between two cards the nearer is drawn over the farther, as it always was.
 */

/* ────────────────────────── shaders ────────────────────────── */

const f1 = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/**
 * The tile program's vertex shader: the slot's place on the sphere exactly as globe.ts's camera
 * program computes it (the same flip, displacement and bands: test/workbench-icons.test.ts holds the
 * lines equal), then the level of detail and the state, decided here so the CPU does nothing per slot.
 */
const TILE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
in vec2 aCorner;
in vec4 aSlot;
in vec4 aMeta;
uniform mat3 uRot;
uniform mat4 uViewProj;
uniform float uBands[8];
uniform float uRms;
uniform vec2 uTarget;
uniform float uPitchPx;
uniform vec4 uPick;
uniform vec2 uTime;
flat out ivec4 vTile;
flat out vec4 vLook;
out vec2 vPx;
${GLSL_SIMPLEX3}
${ORB_GLSL_CAM}
void main() {
  vec3 q = aSlot.xyz;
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

  // How many pixels this slot has to itself: the spacing at its depth, by how square-on it is seen.
  vec3 ray = v - uEye;
  float dist = length(ray);
  float facing = abs(dot(normalize(v), ray / max(dist, 1e-6)));
  float w = max(clip.w, uCam.z);
  float pitch = (uPitchPx * uCam.y / w) * min(facing * dist / w, 1.0);
  // From outside, the far side of the globe is seen through the glass: a point, and dim.
  bool behind = uCam.x > 0.0 && dot(v, uEye - v) < 0.0;

  int tier = 4;
  float scale = 1.0;
  float size = ${f1(TILE)};
  if (behind || pitch < ${f1(TIER.dot)}) { tier = 0; size = 1.0; }
  else if (pitch < ${f1(TIER.mini)}) { tier = 1; size = 2.0; }
  else if (pitch < ${f1(TIER.bare)}) { tier = 2; size = ${f1(MINI)}; }
  else if (pitch < ${f1(TIER.tile)}) { tier = 3; size = ${f1(BARE)}; }
  else { scale = clamp(floor(pitch / ${f1(TIER.step)}), 1.0, ${f1(TIER.maxScale)}); size = ${f1(TILE)} * scale; }

  // State. Recency in steps; then what is happening to it; then the ray and the choice.
  float age = uTime.x - aMeta.w;
  float on = age < ${f1(RECENCY[0]!.withinS)} ? ${f1(RECENCY[0]!.light)} : age < ${f1(RECENCY[1]!.withinS)} ? ${f1(RECENCY[1]!.light)} : age < ${f1(RECENCY[2]!.withinS)} ? ${f1(RECENCY[2]!.light)} : ${f1(LIGHT.untouched)};
  float off = ${f1(LIGHT.ground)};
  float bits = mod(aMeta.z, 2.0) >= 1.0 ? 1.0 : 0.0;
  float sweep = -1.0;
  if (aSlot.w == uPick.z && uPick.w > 0.5) {
    on = 1.0;
    if (uPick.w < 1.5) { sweep = mod(uTime.y, ${f1(TILE + 3)}); }
    else if (mod(floor(uTime.y / 2.0), 2.0) >= 1.0) { on = 0.0; off = 1.0; }
  }
  if (aSlot.w == uPick.x) { on = 1.0; off = ${f1(LIGHT.ground)}; bits += 2.0; }
  if (aSlot.w == uPick.y) { on = 0.0; off = 1.0; bits = mod(bits, 2.0); }
  if (behind) on *= 0.45;

  // A whole number of pixels, on the pixel grid.
  vec2 centre = (clip.xy / clip.w * 0.5 + 0.5) * uTarget;
  vec2 corner = floor(centre - size * 0.5 + 0.5);
  vec2 px = corner + aCorner * size;
  // Nearer than the near plane (or behind the eye): not drawn.
  if (clip.w < uCam.z * 1.5) px = vec2(-8.0);
  gl_Position = vec4(px / uTarget * 2.0 - 1.0, 0.0, 1.0);
  vPx = aCorner * size;
  vTile = ivec4(tier, int(scale), int(aMeta.x), int(aMeta.y));
  vLook = vec4(on, off, bits, sweep);
}`;

const TILE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in ivec4 vTile;
flat in vec4 vLook;
in vec2 vPx;
uniform sampler2D uAtlas;
uniform float uAlpha;
out vec4 o;
float bayer(ivec2 p) {
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[(p.y & 3) * 4 + (p.x & 3)]) + 0.5) / 16.0;
}
bool lit(ivec2 at) { return texelFetch(uAtlas, at, 0).r > 0.5; }
void main() {
  // The way in and out: an ordered dissolve, never a fade.
  if (uAlpha < 1.0 && bayer(ivec2(gl_FragCoord.xy)) >= uAlpha) discard;
  int tier = vTile.x;
  int scale = max(vTile.y, 1);
  ivec2 px = ivec2(floor(vPx));
  float on = vLook.x;
  float off = vLook.y;
  int bits = int(vLook.z);
  if (tier <= 1) { float i = max(on, off) * ${f1(LIGHT.point)}; o = vec4(i, i, i, 1.0); return; }
  bool set = false;
  int row = 0;
  if (tier == 2) {
    ivec2 q = ivec2(px.x, ${MINI - 1} - px.y);
    row = q.y + 3;
    set = lit(ivec2((vTile.w / 16) * ${ICON_PITCH}, ${MINI_Y}) + q);
  } else {
    // The tile's own 11 x 11, row 0 at the top. Without its frame it is the middle 9 x 9 of it.
    ivec2 q = tier == 3 ? ivec2(px.x + 1, ${BARE} - px.y) : ivec2(px.x / scale, ${TILE - 1} - px.y / scale);
    row = q.y;
    bool ring = q.x == 0 || q.x == ${TILE - 1} || q.y == 0 || q.y == ${TILE - 1};
    bool gap = !ring && (q.x == 1 || q.x == ${TILE - 2} || q.y == 1 || q.y == ${TILE - 2});
    if (ring) {
      int m = vTile.w % 16;
      set = lit(ivec2((m % ${FRAME_PER_ROW}) * ${FRAME_PITCH}, ${FRAME_Y} + (m / ${FRAME_PER_ROW}) * ${FRAME_PITCH}) + q);
    } else if (gap) {
      set = (bits & 2) != 0;
    } else {
      ivec2 ic = q - 2;
      set = lit(ivec2((vTile.z % ${ICON_PER_ROW}) * ${ICON_PITCH}, ${ICON_Y} + (vTile.z / ${ICON_PER_ROW}) * ${ICON_PITCH}) + ic);
      // Broken: half of it knocked out, and struck through.
      if ((bits & 1) != 0) set = (set && ((ic.x + ic.y) & 1) == 0) || lit(ivec2(${BROKEN_X}, ${BROKEN_Y}) + ic);
    }
  }
  if (vLook.w >= 0.0 && row == int(vLook.w)) set = !set;
  float i = set ? on : off;
  o = vec4(i, i, i, 1.0);
}`;

const TILE_UNIFORMS = ['uRot', 'uViewProj', 'uBands', 'uRms', 'uTarget', 'uPitchPx', 'uPick', 'uTime', 'uEye', 'uCam', 'uOrbA', 'uOrbB', 'uAtlas', 'uAlpha'] as const;

/** Labels: quads in canvas pixels, a palette index a vertex, the atlas for the letters. */
const LABEL_VERTEX = `#version 300 es
precision highp float;
in vec4 aQuad;
in float aInk;
uniform vec2 uCanvas;
out vec2 vUv;
flat out int vInk;
void main() {
  vUv = aQuad.zw;
  vInk = int(aInk);
  gl_Position = vec4(aQuad.xy / uCanvas * 2.0 - 1.0, 0.0, 1.0);
}`;

const LABEL_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
flat in int vInk;
uniform sampler2D uAtlas;
uniform vec3 uPalette[7];
out vec4 o;
void main() {
  // A negative u is a solid quad; otherwise one texel of the atlas, exactly.
  if (vUv.x >= 0.0 && texelFetch(uAtlas, ivec2(floor(vUv)), 0).r < 0.5) discard;
  o = vec4(uPalette[clamp(vInk, 0, 6)], 1.0);
}`;

/** The sources and what they look up, for the tests (no WebGL there). */
export const WORLD_PROGRAMS = {
  tile: { vertex: TILE_VERTEX, fragment: TILE_FRAGMENT, attribs: ['aCorner', 'aSlot', 'aMeta'], uniforms: TILE_UNIFORMS },
  label: { vertex: LABEL_VERTEX, fragment: LABEL_FRAGMENT, attribs: ['aQuad', 'aInk'], uniforms: ['uCanvas', 'uAtlas', 'uPalette'] as const }
} as const;

/* ────────────────────────── the layer ────────────────────────── */

export interface WorldFrame {
  /** The intensity target's size, device pixels of that target (the canvas, or 1/N of it). */
  width: number;
  height: number;
  pose: CameraPose;
  /** The globe's whole orientation this frame, body to world: its matrix and its quaternion. */
  rot: Mat3;
  quat: ArrayLike<number>;
  bands: readonly number[];
  rms: number;
  /** The frame's time, ms. */
  now: number;
  /** The ray: on, and where in NDC. Off, it is the middle of the view. */
  pointing: boolean;
  pointX: number;
  pointY: number;
}

/**
 * The cards on the picture, as far as the plates need them: the orbit layer. Rectangles are picture
 * pixels of the intensity target, x from the left, y from the TOP.
 */
export interface CardRects {
  /** How many bodies there are to ask about. */
  readonly bodies: number;
  /** Body `b`'s card into `out` (x, y, w, h); false when it has none on the picture. */
  cardRect(b: number, out: Int32Array): boolean;
  /** That card does not yield: it is open, or being worked on. */
  cardHolds(b: number): boolean;
  /** The file has a card that can be read: the card is its name. */
  cardNames(id: string): boolean;
}

export interface WorldStats {
  /** Slots with a file in them, countries, provinces. */
  files: number;
  countries: number;
  provinces: number;
  /** Border segments drawn, by kind, and the ground's triangles. */
  coast: number;
  country: number;
  province: number;
  triangles: number;
  /** ms the last rebuild of the map took, and how many there have been. */
  rebuildMs: number;
  rebuilds: number;
  /** The slot under the ray, or -1. */
  hover: number;
  /** The map came from main (true) or only from this session's scene (false). */
  fromMain: boolean;
  /** Plates drawn last frame, and plates that had nowhere to go. */
  plates: number;
  platesHeld: number;
}

/** A label ready to draw: its lines, the widest of them, the icon beside them. Made when the hover or the choice changes. */
interface Plate {
  lines: readonly string[];
  cols: number;
  /** The second line is the fault (`TARGET NOT FOUND`). */
  fault: boolean;
  iconU: number;
  iconV: number;
}

const INSTANCE_FLOATS = 8;
const LABEL_FLOATS = 5;
const LABEL_QUADS = 512;
/** Palette indices (hologram.ts `HOLOGRAM_PALETTE`): the label's ground, its rule, its words. */
const INK = Object.freeze({ ground: 0, plate: 1, rule: 3, dim: 3, text: 4, bright: 5, white: 6 });
const DEG = Math.PI / 180;
/** The ray's reach, as the cosine the dot products are held against. */
const PICK_COS = Math.cos(WB_CONTROL.pickDeg * DEG);

/** Two snapshots of one `rev` say the same of every slot: the same file, a folder or not, there or gone. */
function sameOwners(a: WorldSnapshot, b: WorldSnapshot): boolean {
  for (let i = 0; i < a.entries.length; i++) {
    const x = a.entries[i]!, y = b.entries[i]!;
    if (x.slot !== y.slot || x.path !== y.path || (x.dir === true) !== (y.dir === true) || (x.missing === true) !== (y.missing === true)) return false;
  }
  return true;
}

export class WorldLayer implements PickIndex {
  private readonly tile: Program;
  private readonly label: Program;
  private readonly tileVao: WebGLVertexArrayObject;
  private readonly labelVao: WebGLVertexArrayObject;
  private readonly corners: Buffer;
  private readonly instances: Buffer;
  private readonly ground: Buffer;
  private readonly borders: Buffer;
  private readonly marks: Buffer;
  private readonly labels: Buffer;
  private readonly atlasTexture: WebGLTexture;
  private readonly atlas: Uint8Array;

  private graph: SlotGraph | null = null;
  private snapshot: WorldSnapshot | null = null;
  /** What the scene has put on the globe this session, by slot. */
  private readonly session = new Map<number, WorldEntry>();
  private entries: WorldEntry[] = [];
  private map: WorldMap | null = null;
  private pickables: HoloItem[] = [];
  /** By slot: the item made for the file there, kept from one map to the next (most slots keep their file). */
  private itemAt: (HoloItem | null)[] = [];
  /** `pickables[i]` is the file in slot `pickSlot[i]`; `pickOf[slot]` is its index, or -1. */
  private pickSlot = new Uint16Array(0);
  private pickOf = new Int32Array(0);
  /** The lattice's own way of finding the file nearest a direction (workbench-slots.ts `SlotIndex`): made with the graph. */
  private slotIndex: SlotIndex | null = null;
  /** A scene that arrived before the neighbour graph was built: taken in when it is. */
  private pendingScene: HoloScene | null = null;
  private warming: number | null = null;
  /** The cards the plates keep clear of (the orbit layer); null: there are none. */
  cards: CardRects | null = null;
  /** The plates drawn last frame, picture pixels (x, y from the top, w, h) four a plate, and how many: the orbit layer reads them. */
  readonly plates = new Int32Array(8);
  plateCount = 0;
  private platesHeld = 0;
  private readonly cardBox = new Int32Array(4);
  private instanceData = new Float32Array(0);
  private groundData: Float32Array | null = null;
  private borderData: Float32Array | null = null;
  private readonly markData = new Float32Array(8 * 2048);
  private readonly labelData = new Float32Array(LABEL_QUADS * 6 * LABEL_FLOATS);
  private labelVerts = 0;
  private count = 0;
  private groundVerts = 0;
  private borderVerts = 0;
  private markVerts = 0;
  private dirtyMap = true;
  private dirtyMeta = false;
  /** Entry times are sent to the GPU as seconds since this, so a float holds them. */
  private epoch = 0;

  private hover = -1;
  private hoverCountry = -1;
  private selected = -1;
  private selectedId: string | null = null;
  private hoverId: string | null = null;
  private active = -1;
  private activeMode = 0;
  private hoverLabel: Plate | null = null;
  private selectedLabel: Plate | null = null;
  /** The hover and the choice the outlines were last built for. */
  private markedHover = -2;
  private markedSelected = -2;
  private shown = 0;
  private readonly bandData = new Float32Array(8);
  private readonly anchor = new Float64Array(3);
  private readonly dir: [number, number, number] = [0, 0, 0];
  private readonly view: [number, number, number] = [0, 0, 0];
  private readonly paletteData = new Float32Array(21);
  private paletteOf: readonly string[] | null = null;
  private rebuildMs = 0;
  private rebuilds = 0;
  private lastStats = { coast: 0, country: 0, province: 0 };
  /** The wall clock, ms since epoch: recency is measured against it. The probe sets its own. */
  clock: () => number = () => Date.now();

  constructor(private readonly gl: WebGL2RenderingContext, private readonly globe: Globe) {
    const P = WORLD_PROGRAMS;
    this.tile = createProgram(gl, P.tile.vertex, P.tile.fragment, [...P.tile.attribs], [...P.tile.uniforms]);
    this.label = createProgram(gl, P.label.vertex, P.label.fragment, [...P.label.attribs], [...P.label.uniforms]);
    this.corners = createBuffer(gl, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]));
    this.instances = createBuffer(gl, new Float32Array(INSTANCE_FLOATS * 64), gl.DYNAMIC_DRAW);
    this.ground = createBuffer(gl, new Float32Array(16), gl.DYNAMIC_DRAW);
    this.borders = createBuffer(gl, new Float32Array(16), gl.DYNAMIC_DRAW);
    this.marks = createBuffer(gl, this.markData, gl.DYNAMIC_DRAW);
    this.labels = createBuffer(gl, this.labelData, gl.DYNAMIC_DRAW);

    // Vertex array objects of this layer's own: an instanced attribute must never leak onto the
    // hologram's shared attribute slots, which every other program binds by hand.
    const tileVao = gl.createVertexArray();
    const labelVao = gl.createVertexArray();
    if (!tileVao || !labelVao) throw new Error('COULD NOT CREATE A VERTEX ARRAY');
    this.tileVao = tileVao;
    this.labelVao = labelVao;
    gl.bindVertexArray(tileVao);
    const at = this.tile.attribs;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners.buffer);
    gl.enableVertexAttribArray(at['aCorner']!);
    gl.vertexAttribPointer(at['aCorner']!, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances.buffer);
    for (const [name, offset] of [['aSlot', 0], ['aMeta', 4]] as const) {
      gl.enableVertexAttribArray(at[name]!);
      gl.vertexAttribPointer(at[name]!, 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, offset * 4);
      gl.vertexAttribDivisor(at[name]!, 1);
    }
    gl.bindVertexArray(labelVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.labels.buffer);
    gl.enableVertexAttribArray(this.label.attribs['aQuad']!);
    gl.vertexAttribPointer(this.label.attribs['aQuad']!, 4, gl.FLOAT, false, LABEL_FLOATS * 4, 0);
    gl.enableVertexAttribArray(this.label.attribs['aInk']!);
    gl.vertexAttribPointer(this.label.attribs['aInk']!, 1, gl.FLOAT, false, LABEL_FLOATS * 4, 16);
    gl.bindVertexArray(null);

    // ONE atlas: every icon, mini, frame and letter from workbench-icons.ts, as written there.
    this.atlas = bakeAtlas();
    const texture = gl.createTexture();
    if (!texture) throw new Error('COULD NOT CREATE A TEXTURE');
    this.atlasTexture = texture;
    const rgba = new Uint8Array(ATLAS_W * ATLAS_H * 4);
    for (let i = 0; i < this.atlas.length; i++) { const v = this.atlas[i]!; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_W, ATLAS_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // AHEAD OF TIME: the lattice's neighbour graph takes about 15 ms to build, once. It used to be
    // built by the first scene to arrive, on whatever frame that was. Now it is built when the
    // window is idle, straight after it opens, long before anyone goes inside; a scene that arrives
    // first waits for it (`pendingScene`), and nothing on the frame's path ever builds one.
    const warm = (): void => { this.warming = null; this.ready(); };
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    this.warming = typeof idle === 'function' ? idle(warm, { timeout: 400 }) : (setTimeout(warm, 0) as unknown as number);
  }

  /** The neighbour graph, built if it has not been: after this, `graph` is there. Called when idle, and by a map that will not wait. */
  private ready(): SlotGraph {
    if (!this.graph) this.graph = slotGraph(this.snapshot?.n ?? WORLD_SLOTS);
    const scene = this.pendingScene;
    if (scene) { this.pendingScene = null; this.setScene(scene); }
    return this.graph;
  }

  /** The atlas as it was uploaded, for the contact sheet: ATLAS_W x ATLAS_H bytes, row 0 at the top. */
  get atlasPixels(): Uint8Array { return this.atlas; }

  /* ── data in ── */

  /**
   * The whole map, from main (`worldSnapshot()` in services/globe-atlas-store.ts, sent as the
   * `workbench:world` event). Until one has arrived the map is what `setScene` has seen this session.
   * The caller has checked it (`readWorldSnapshot`): what is handed in here is drawn.
   */
  setSnapshot(snapshot: WorldSnapshot | null): void {
    const was = this.snapshot;
    if (snapshot && was && this.map && !this.dirtyMap && snapshot.rev === was.rev && snapshot.n === was.n && snapshot.entries.length === was.entries.length && sameOwners(was, snapshot)) {
      // The same map (who is where, what each is): only the times can have moved. They are written
      // into the entries the map is already made of, and nothing is rebuilt.
      for (let i = 0; i < was.entries.length; i++) { const a = was.entries[i]!, b = snapshot.entries[i]!; if (b.lastUsed > a.lastUsed) a.lastUsed = b.lastUsed; a.useCount = b.useCount; }
      was.at = snapshot.at;
      this.dirtyMeta = true;
      return;
    }
    this.snapshot = snapshot;
    this.dirtyMap = true;
    // Main's map is the map from now on: what this session's scenes put on the globe before it came is in it, or was never a slot's.
    if (snapshot) this.session.clear();
  }

  /** What the activity feed has on the globe now: each item takes the slot its coordinate names. */
  setScene(scene: HoloScene): void {
    // The graph is built when the window is idle, never here: a scene that beats it waits for it.
    const g = this.graph;
    if (!g) { this.pendingScene = scene; return; }
    const focus = scene.focus;
    const map = this.map;
    for (let n = focus ? -1 : 0; n < scene.orbit.length; n++) {
      const item = n < 0 ? focus!.item : scene.orbit[n]!;
      // Moon items are not on this sphere.
      if (item.moon) continue;
      const slot = slotAt(g, item.lat, item.lon);
      const path = normalisePath(item.path);
      // Already on the map, in this slot: it has been touched again, and nothing changes hands.
      const index = map && !this.dirtyMap ? map.entryAt[slot]! : -1;
      const there = index >= 0 ? map!.entries[index]! : undefined;
      if (there && there.path === path) {
        if (item.lastSeen > there.lastUsed) { there.lastUsed = item.lastSeen; there.useCount++; this.dirtyMeta = true; }
        continue;
      }
      // Main's map says who is where. A file it has not placed yet arrives with its next map, not from here.
      if (this.snapshot) continue;
      const have = this.session.get(slot);
      if (have && have.path === path) {
        if (item.lastSeen > have.lastUsed) { have.lastUsed = item.lastSeen; have.useCount++; this.dirtyMeta = true; }
        continue;
      }
      const entry: WorldEntry = { slot, path, lastUsed: item.lastSeen, useCount: 1 };
      if (item.kind === 'folder') entry.dir = true;
      this.session.set(slot, entry);
      this.dirtyMap = true;
    }
    // What is at the centre is being read or written; where, is its slot.
    const mode = focus && !focus.item.moon ? activityOf(focus.action) : null;
    this.active = mode && focus ? slotAt(g, focus.item.lat, focus.item.lon) : -1;
    this.activeMode = mode === 'writing' ? 2 : mode === 'reading' ? 1 : 0;
  }

  /** The snapshot with this session's items laid over it: the newer time wins; a slot the snapshot has is the snapshot's. */
  private merge(): void {
    const out: WorldEntry[] = [];
    const taken = new Map<number, WorldEntry>();
    for (const e of this.snapshot?.entries ?? []) {
      const mine = this.session.get(e.slot);
      const entry = mine && mine.path === e.path && mine.lastUsed > e.lastUsed ? { ...e, lastUsed: mine.lastUsed } : e;
      taken.set(e.slot, entry);
      out.push(entry);
    }
    for (const e of this.session.values()) if (!taken.has(e.slot)) out.push(e);
    this.entries = out;
  }

  /** Ownership changed: read the map again and refill the three buffers. Never per frame. */
  private rebuild(): void {
    const started = performance.now();
    const gl = this.gl;
    const n = this.snapshot?.n ?? WORLD_SLOTS;
    if (this.graph && this.graph.n !== n) { this.graph = null; this.session.clear(); this.itemAt = []; }
    const g = this.ready();
    this.merge();
    const known = { roots: this.snapshot?.roots ?? [], containers: this.snapshot?.containers ?? [] };
    const map = this.map = buildWorldMap(g, this.entries, known);
    // Worst-case arrays, made once per slot count and refilled.
    if (!this.groundData || this.groundData.length < g.nbr.length * 12) this.groundData = new Float32Array(g.nbr.length * 12);
    if (!this.borderData || this.borderData.length < (g.nbr.length / 2) * 8) this.borderData = new Float32Array((g.nbr.length / 2) * 8);
    const ground = buildGround(g, map, this.groundData);
    const borders = buildBorders(g, map, this.borderData);
    this.groundVerts = ground.vertices;
    this.borderVerts = borders.vertices;
    this.lastStats = { coast: borders.coast, country: borders.country, province: borders.province };
    updateBuffer(gl, this.ground, ground.data.subarray(0, Math.max(4, ground.vertices * 4)));
    updateBuffer(gl, this.borders, borders.data.subarray(0, Math.max(4, borders.vertices * 4)));
    // What the ray can find: every file on the map, as the Workbench's controller reads an item. A slot
    // that kept its file keeps its item (all but one do, when one changes hands); a new list either way,
    // because the list being another list is how the controller knows the map is another map.
    const pickables: HoloItem[] = [];
    if (this.itemAt.length !== g.n) this.itemAt = new Array<HoloItem | null>(g.n).fill(null);
    if (this.pickOf.length !== g.n) { this.pickOf = new Int32Array(g.n); this.pickSlot = new Uint16Array(g.n); }
    for (let slot = 0; slot < g.n; slot++) {
      const index = map.entryAt[slot]!;
      if (index < 0) { this.itemAt[slot] = null; this.pickOf[slot] = -1; continue; }
      const e = map.entries[index]!;
      const kind = GLYPH_KIND[map.glyph[index] ?? 'other'];
      let item = this.itemAt[slot]!;
      if (!item || item.id !== e.path || item.kind !== kind) {
        item = { id: e.path, path: e.path, name: e.path.slice(e.path.lastIndexOf('/') + 1) || e.path, kind, lat: g.lat[slot]!, lon: g.lon[slot]!, priority: 0, lastSeen: e.lastUsed };
        this.itemAt[slot] = item;
      } else item.lastSeen = e.lastUsed;
      this.pickOf[slot] = pickables.length;
      this.pickSlot[pickables.length] = slot;
      pickables.push(item);
    }
    this.pickables = pickables;
    this.dirtyMap = false;
    this.dirtyMeta = true;
    this.hoverCountry = -2;
    this.markedHover = -2;
    this.hover = this.slotOfId(this.hoverId);
    this.selected = this.slotOfId(this.selectedId);
    this.rebuilds++;
    this.rebuildMs = performance.now() - started;
  }

  /** One instance a file: where, which slot, which icon, which frame and class, whether it resolves, when it was touched. */
  private refill(): void {
    const g = this.graph;
    const map = this.map;
    if (!g || !map) return;
    const need = Math.max(1, g.n) * INSTANCE_FLOATS;
    if (this.instanceData.length < need) this.instanceData = new Float32Array(need);
    const d = this.instanceData;
    this.epoch = this.clock();
    let at = 0;
    for (let slot = 0; slot < g.n; slot++) {
      const index = map.entryAt[slot]!;
      if (index < 0) continue;
      const e = map.entries[index]!;
      const glyph = map.glyph[index] ?? 'other';
      d[at++] = g.xyz[slot * 3]!; d[at++] = g.xyz[slot * 3 + 1]!; d[at++] = g.xyz[slot * 3 + 2]!; d[at++] = slot;
      d[at++] = glyphIndex(glyph);
      d[at++] = map.countries[map.country[slot]!]!.motif + 16 * classIndex(glyph);
      d[at++] = e.missing ? 1 : 0;
      // Seconds before the epoch, negative; anything older than a float can hold to the second is just "old".
      d[at++] = Math.max(-8_000_000, (e.lastUsed - this.epoch) / 1000);
    }
    this.count = at / INSTANCE_FLOATS;
    updateBuffer(this.gl, this.instances, d.subarray(0, Math.max(INSTANCE_FLOATS, at)));
    this.dirtyMeta = false;
    this.hoverLabel = this.labelOf(this.hover);
    this.selectedLabel = this.labelOf(this.selected);
  }

  private slotOfId(id: string | null): number {
    if (!id || !this.map || !this.graph) return -1;
    const key = normalisePath(id);
    for (let i = 0; i < this.entries.length; i++) if (this.entries[i]!.path === key) return this.map.entryAt[this.entries[i]!.slot] === i ? this.entries[i]!.slot : -1;
    return -1;
  }

  private labelOf(slot: number): Plate | null {
    const facts = this.map ? slotFacts(this.map, slot) : null;
    if (!facts) return null;
    const label: TileLabel = tileLabel(facts.name, facts.country, facts.province, facts.glyphName, facts.missing);
    const lines = label.fault ? [label.title, label.fault, label.place] : [label.title, label.place];
    const [iconU, iconV] = iconOrigin(glyphIndex(facts.glyph));
    return { lines, cols: Math.max(...lines.map((l) => l.length)), fault: label.fault !== null, iconU, iconV };
  }

  /* ── the frame ── */

  /** How much of the layer is shown, 0..1: nothing at rest outside, all of it from a fifth of the way in. */
  get alpha(): number { return this.shown; }

  /** What the Workbench's ray can find: every file on the map. The same array until the map changes. */
  items(): readonly HoloItem[] { return this.pickables; }

  /**
   * Once a frame, before anything is drawn, and only while the Workbench has the camera: take in any
   * new map, find the slot under the ray, and say whether there is anything to draw.
   */
  begin(f: WorldFrame): boolean {
    // In sixteenths: the dissolve has sixteen steps and the lines' light steps with it.
    this.shown = Math.round(smoothstep(0.02, 0.2, f.pose.enter) * 16) / 16;
    // A scene that beat the idle build of the graph (a window gone inside in its first moment): taken in now.
    if (this.pendingScene) this.ready();
    if (this.dirtyMap && (this.snapshot || this.session.size)) this.rebuild();
    if (!this.map || !this.graph || !this.entries.length) { this.shown = 0; return false; }
    if (this.dirtyMeta) this.refill();
    return this.shown > 0;
  }

  /**
   * What the controller found, for this frame: `wallIndex` is the file on the wall under the ray, as
   * an index into `items()` (-1: none, or the ray is on a card); `hoverId` and `selectedId` are the
   * FILES under the ray and chosen, by id, wherever they were found. A file under the ray by its
   * card still has its tile lit on the wall: it is one file in two places.
   */
  setTarget(wallIndex: number, hoverId: string | null, selectedId: string | null): void {
    const hover = wallIndex >= 0 && wallIndex < this.pickables.length ? this.pickSlot[wallIndex]! : hoverId !== this.hoverId ? this.slotOfId(hoverId) : hoverId === null ? -1 : this.hover;
    this.hoverId = hoverId;
    if (hover !== this.hover) {
      this.hover = hover;
      this.hoverLabel = this.labelOf(hover);
    }
    if (selectedId !== this.selectedId) {
      this.selectedId = selectedId;
      this.selected = this.slotOfId(selectedId);
      this.selectedLabel = this.labelOf(this.selected);
    }
  }

  /**
   * `PickIndex`: the file nearest the body-frame unit direction `dir`, within the controller's reach
   * (`WB_CONTROL.pickDeg`), as an index into `items()`; -1 for none. Asked of the lattice
   * (workbench-slots.ts `SlotIndex`): a walk from where the ray last was and two rings of neighbours,
   * about forty dot products whatever the globe holds, never a reading of 4,096 files.
   */
  nearest(dir: Float64Array): number {
    const g = this.graph;
    const map = this.map;
    if (!g || !map || this.dirtyMap) return -1;
    if (!this.slotIndex || this.slotIndex.graph !== g) this.slotIndex = new SlotIndex(g, PICK_COS);
    const found = this.slotIndex.nearest(dir, map.entryAt);
    return found >= 0 ? this.pickOf[found]! : -1;
  }

  /** The hovered file's cell and its country's outline: rebuilt when the slot under the ray changes, not before. */
  private mark(): void {
    const g = this.graph!;
    const map = this.map!;
    if (this.hover === this.markedHover && this.selected === this.markedSelected) return;
    this.markedHover = this.hover;
    this.markedSelected = this.selected;
    let at = 0;
    const country = this.hover >= 0 ? map.country[this.hover]! : -1;
    this.hoverCountry = country;
    if (country >= 0) at = countryOutline(g, map, country, this.markData, at, LIGHT.hoverCountry);
    if (this.selected >= 0) at = cellOutline(g, this.selected, this.markData, at, LIGHT.cell);
    if (this.hover >= 0) at = cellOutline(g, this.hover, this.markData, at, LIGHT.cell);
    this.markVerts = at / 4;
    if (at) { this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.marks.buffer); this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, this.markData, 0, at); }
  }

  /**
   * Into the intensity pass, on the surface, through the globe's own program (which `Globe.use` has
   * bound and filled for this frame): the ground, the borders, and the hovered place's outline.
   */
  drawSurface(): void {
    if (this.shown <= 0 || !this.map) return;
    const gl = this.gl;
    this.mark();
    if (this.groundVerts) this.globe.drawSurface(this.ground, gl.TRIANGLES, this.groundVerts, this.shown);
    if (this.borderVerts) this.globe.drawSurface(this.borders, gl.LINES, this.borderVerts, this.shown);
    if (this.markVerts) this.globe.drawSurface(this.marks, gl.LINES, this.markVerts, this.shown);
  }

  /** Into the intensity pass, last: every file's tile, one instanced draw. Opaque, so a tile is never lined through. */
  drawTiles(f: WorldFrame, orb: Readonly<OrbDrive>): void {
    if (this.shown <= 0 || !this.count || !this.graph) return;
    const gl = this.gl;
    const p = this.tile;
    const u = p.uniforms;
    const pose = f.pose;
    gl.useProgram(p.program);
    gl.uniformMatrix3fv(u['uRot']!, false, f.rot);
    gl.uniformMatrix4fv(u['uViewProj']!, false, pose.viewProj);
    for (let b = 0; b < 8; b++) this.bandData[b] = f.bands[b] ?? 0;
    gl.uniform1fv(u['uBands']!, this.bandData);
    gl.uniform1f(u['uRms']!, f.rms);
    gl.uniform3f(u['uEye']!, pose.eye[0]!, pose.eye[1]!, pose.eye[2]!);
    gl.uniform4f(u['uCam']!, pose.mirror, pose.sphere, pose.near, pose.pointK);
    gl.uniform4f(u['uOrbA']!, orb.t, orb.fineT, orb.amp, orb.turb);
    gl.uniform4f(u['uOrbB']!, orb.fine, orb.twist, orb.bias, orb.pull);
    gl.uniform2f(u['uTarget']!, f.width, f.height);
    // The spacing between neighbours, in pixels, one unit in front of the eye.
    gl.uniform1f(u['uPitchPx']!, this.graph.pitch * pose.fy * f.height * 0.5);
    gl.uniform4f(u['uPick']!, this.hover, this.selected, this.active, this.activeMode);
    gl.uniform2f(u['uTime']!, (this.clock() - this.epoch) / 1000, worldTick(f.now) % 4096);
    gl.uniform1f(u['uAlpha']!, this.shown);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
    gl.uniform1i(u['uAtlas']!, 0);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.tileVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
    gl.bindVertexArray(null);
    // As the intensity pass had it: additive.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
  }

  /* ── labels ── */

  /** Where a slot is on the canvas, through the same displacement the shader applies: (x, y) px from the bottom-left, or false. */
  private place(slot: number, f: WorldFrame, orb: Readonly<OrbDrive>, canvasW: number, canvasH: number): boolean {
    const g = this.graph!;
    const pose = f.pose;
    const d = this.dir;
    d[0] = g.xyz[slot * 3]! * pose.mirror; d[1] = g.xyz[slot * 3 + 1]!; d[2] = g.xyz[slot * 3 + 2]!;
    const m = f.rot;
    const v = this.view;
    v[0] = m[0]! * d[0] + m[3]! * d[1] + m[6]! * d[2];
    v[1] = m[1]! * d[0] + m[4]! * d[1] + m[7]! * d[2];
    v[2] = m[2]! * d[0] + m[5]! * d[1] + m[8]! * d[2];
    // globe.ts `distortSurface`, without its arrays: the orb along the normal, then the bands by latitude.
    const k = 1 + orbDisplacement(d, v, orb);
    const lat = Math.asin(Math.max(-1, Math.min(1, d[1])));
    const bandF = (Math.abs(lat) / (Math.PI / 2)) * 8;
    const b0 = Math.min(7, Math.max(0, Math.floor(bandF)));
    const b1 = Math.min(7, b0 + 1);
    const t = bandF - Math.floor(bandF);
    const h = (f.bands[b0] ?? 0) * (1 - t) + (f.bands[b1] ?? 0) * t;
    const px = d[0] * k * (1 + 0.24 * h), py = d[1] * k * (1 + 0.16 * f.rms), pz = d[2] * k * (1 + 0.24 * h);
    const wx = (m[0]! * px + m[3]! * py + m[6]! * pz) * pose.sphere;
    const wy = (m[1]! * px + m[4]! * py + m[7]! * pz) * pose.sphere;
    const wz = (m[2]! * px + m[5]! * py + m[8]! * pz) * pose.sphere;
    if (!projectPoint(pose, wx, wy, wz, this.anchor)) return false;
    if (Math.abs(this.anchor[0]!) > 1 || Math.abs(this.anchor[1]!) > 1) return false;
    this.anchor[0] = (this.anchor[0]! * 0.5 + 0.5) * canvasW;
    this.anchor[1] = (this.anchor[1]! * 0.5 + 0.5) * canvasH;
    return true;
  }

  private quad(x: number, y: number, w: number, h: number, u: number, v: number, uw: number, vh: number, ink: number): void {
    if (this.labelVerts + 6 > LABEL_QUADS * 6) return;
    const d = this.labelData;
    const at = this.labelVerts * LABEL_FLOATS;
    const x1 = x + w, y1 = y + h, u1 = u + uw, v1 = v + vh;
    // v runs down the atlas as y runs up the canvas: the top of the quad takes the top row.
    d[at] = x; d[at + 1] = y; d[at + 2] = u; d[at + 3] = v1; d[at + 4] = ink;
    d[at + 5] = x1; d[at + 6] = y; d[at + 7] = u1; d[at + 8] = v1; d[at + 9] = ink;
    d[at + 10] = x; d[at + 11] = y1; d[at + 12] = u; d[at + 13] = v; d[at + 14] = ink;
    d[at + 15] = x; d[at + 16] = y1; d[at + 17] = u; d[at + 18] = v; d[at + 19] = ink;
    d[at + 20] = x1; d[at + 21] = y; d[at + 22] = u1; d[at + 23] = v1; d[at + 24] = ink;
    d[at + 25] = x1; d[at + 26] = y1; d[at + 27] = u1; d[at + 28] = v; d[at + 29] = ink;
    this.labelVerts += 6;
  }

  private rect(x: number, y: number, w: number, h: number, ink: number): void { this.quad(x, y, w, h, -1, 0, 0, 0, ink); }

  /** A line of text with the bottom of its capitals at `y`. */
  private text(text: string, x: number, y: number, s: number, ink: number): void {
    // The cell's row FONT_CELL_BASE is the last row of a capital: put the bottom of that row on y.
    const quadY = y - (FONT_CELL_H - 1 - FONT_CELL_BASE) * s;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 32) continue;
      const [u, v] = fontOrigin(code);
      this.quad(x + i * FONT_ADVANCE * s, quadY, FONT_CELL_W * s, FONT_CELL_H * s, u, v, FONT_CELL_W, FONT_CELL_H, ink);
    }
  }

  /**
   * How a plate at canvas pixels (px, py), `plateW` x `plateH`, y UP, lies with the cards: 0 clear of
   * every card, 1 on idle cards only (they will yield), 2 on a card that does not yield.
   */
  private against(px: number, py: number, plateW: number, plateH: number, k: number, canvasH: number): number {
    const cards = this.cards;
    if (!cards) return 0;
    const box = this.cardBox;
    let worst = 0;
    // The plate in picture pixels, y from the top, a pixel of margin all round.
    const x0 = Math.floor(px / k) - 1, x1 = Math.ceil((px + plateW) / k) + 1;
    const y0 = Math.floor((canvasH - py - plateH) / k) - 1, y1 = Math.ceil((canvasH - py) / k) + 1;
    for (let b = 0; b < cards.bodies; b++) {
      if (!cards.cardRect(b, box)) continue;
      if (box[0]! >= x1 || box[0]! + box[2]! <= x0 || box[1]! >= y1 || box[1]! + box[3]! <= y0) continue;
      if (cards.cardHolds(b)) return 2;
      worst = 1;
    }
    return worst;
  }

  /** One file's label: a leader from its tile, a plate, its icon large, its name, where and what it is. */
  private plate(slot: number, label: Plate, f: WorldFrame, orb: Readonly<OrbDrive>, w: number, h: number, s: number, chosen: boolean): void {
    if (!this.place(slot, f, orb, w, h)) return;
    const lines = label.lines;
    const pad = 4 * s;
    const iconPx = ICON * 2 * s;
    const lineH = FONT_LINE * s;
    const capH = FONT_CAP * s;
    const plateW = pad + iconPx + pad + label.cols * FONT_ADVANCE * s + pad;
    // Capitals, the leading between lines, and room under the last line for a descender.
    const plateH = Math.max(iconPx, (lines.length - 1) * lineH + capH + 2 * s) + 2 * pad;
    // Whole steps of the label's own pixel, from the canvas's corner.
    const ax = Math.round(this.anchor[0]! / s) * s, ay = Math.round(this.anchor[1]! / s) * s;
    const reach = 14 * s;
    // The hovered file's label goes up and to the right, the chosen one's down and to the left, so
    // two neighbours' labels never lie on each other; either turns back where the canvas ends.
    const away = chosen && this.hover !== slot;
    const wantRight = away ? ax - reach - plateW < 2 * s : ax + reach + plateW <= w - 2 * s;
    const wantUp = away ? ay - reach - plateH < 2 * s : ay + reach + plateH <= h - 2 * s;
    // THE RULE (the head of this file): its own side first, then the other three; the first that is on
    // the canvas and clear of every card; failing that the first clear of every card that does not yield.
    const k = Math.max(1, Math.round(w / Math.max(1, f.width)));
    let right = wantRight, up = wantUp, found = 3;
    for (let n = 0; n < 4 && found > 0; n++) {
      const r = n === 1 || n === 3 ? !wantRight : wantRight;
      const u = n >= 2 ? !wantUp : wantUp;
      const cx = r ? ax + reach : ax - reach - plateW;
      const cy = u ? ay + reach : ay - reach - plateH;
      // Off the canvas is no place at all (the side it wanted is the one that was on it).
      if (n > 0 && (cx < 2 * s || cx + plateW > w - 2 * s || cy < 2 * s || cy + plateH > h - 2 * s)) continue;
      const lies = this.against(cx, cy, plateW, plateH, k, h);
      if (lies < found) { found = lies; right = r; up = u; }
    }
    // Nowhere that is not on a card that does not yield: the plate yields, whole. The HUD has the name.
    if (found >= 2) { this.platesHeld++; return; }
    const px = right ? ax + reach : ax - reach - plateW;
    const py = up ? ay + reach : ay - reach - plateH;
    if (this.plateCount < 2) {
      const o = this.plateCount++ * 4;
      this.plates[o] = Math.floor(px / k); this.plates[o + 1] = Math.floor((h - py - plateH) / k); this.plates[o + 2] = Math.ceil(plateW / k); this.plates[o + 3] = Math.ceil(plateH / k);
    }
    const edge = chosen ? INK.bright : INK.text;
    // The leader: up (or down) from the tile, then across to the plate. Only ever along the axes.
    const elbowY = up ? py + 2 * s : py + plateH - 3 * s;
    const plateX = right ? px : px + plateW - s;
    this.rect(ax, Math.min(ay, elbowY), s, Math.abs(elbowY - ay) + s, edge);
    this.rect(Math.min(ax, plateX), elbowY, Math.abs(plateX - ax) + s, s, edge);
    // The plate: a rule round a dark ground; the chosen one carries a bar along its top.
    this.rect(px, py, plateW, plateH, edge);
    this.rect(px + s, py + s, plateW - 2 * s, plateH - 2 * s, INK.ground);
    if (chosen) this.rect(px + s, py + plateH - 3 * s, plateW - 2 * s, 2 * s, INK.rule);
    this.quad(px + pad, py + plateH - pad - iconPx, iconPx, iconPx, label.iconU, label.iconV, ICON, ICON, label.fault ? INK.dim : INK.bright);
    const tx = px + pad + iconPx + pad;
    for (let i = 0; i < lines.length; i++) {
      this.text(lines[i]!, tx, py + plateH - pad - capH - i * lineH, s, i === 0 ? INK.white : label.fault && i === 1 ? INK.bright : INK.text);
    }
  }

  /**
   * Onto the canvas, after the post pass: the labels, at the canvas's own resolution and a whole
   * multiple of the font's size, in exact palette colours.
   */
  drawOverlay(f: WorldFrame, orb: Readonly<OrbDrive>, canvasW: number, canvasH: number, palette: readonly string[]): void {
    this.plateCount = 0;
    this.platesHeld = 0;
    if (this.shown < 1 || !this.map || !f.pose.inside) return;
    this.labelVerts = 0;
    // A whole multiple of 11 px: never finer than the wall's own pixel (the Workbench's fraction),
    // and 22 px from a canvas about 900 px across its shorter side.
    const s = Math.max(1, Math.round(canvasW / Math.max(1, f.width)), Math.round(Math.min(canvasW, canvasH) / 600));
    // ONE NAME FOR ONE FILE: a file whose card can be read is named by its card, and gets no plate here.
    const cards = this.cards;
    const hoverNamed = cards !== null && this.hoverId !== null && cards.cardNames(this.hoverId);
    const selectedNamed = cards !== null && this.selectedId !== null && cards.cardNames(this.selectedId);
    if (this.selected >= 0 && this.selectedLabel && this.selected !== this.hover && !selectedNamed) this.plate(this.selected, this.selectedLabel, f, orb, canvasW, canvasH, s, true);
    if (this.hover >= 0 && this.hoverLabel && !hoverNamed) this.plate(this.hover, this.hoverLabel, f, orb, canvasW, canvasH, s, this.hover === this.selected);
    if (!this.labelVerts) return;
    const gl = this.gl;
    const p = this.label;
    // The palette is one of a few frozen lists (hologram.ts `paletteFor`): known by which, not by a string made every frame.
    if (palette !== this.paletteOf) {
      this.paletteOf = palette;
      for (let i = 0; i < 7; i++) {
        const hex = palette[i] ?? palette[palette.length - 1] ?? '#000000';
        this.paletteData[i * 3] = parseInt(hex.slice(1, 3), 16) / 255;
        this.paletteData[i * 3 + 1] = parseInt(hex.slice(3, 5), 16) / 255;
        this.paletteData[i * 3 + 2] = parseInt(hex.slice(5, 7), 16) / 255;
      }
    }
    gl.useProgram(p.program);
    gl.disable(gl.BLEND);
    gl.uniform2f(p.uniforms['uCanvas']!, canvasW, canvasH);
    gl.uniform3fv(p.uniforms['uPalette']!, this.paletteData);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
    gl.uniform1i(p.uniforms['uAtlas']!, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.labels.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.labelData, 0, this.labelVerts * LABEL_FLOATS);
    gl.bindVertexArray(this.labelVao);
    gl.drawArrays(gl.TRIANGLES, 0, this.labelVerts);
    gl.bindVertexArray(null);
  }

  stats(): WorldStats {
    return {
      files: this.count, countries: this.map?.countries.length ?? 0, provinces: this.map?.provinces.length ?? 0,
      ...this.lastStats, triangles: this.groundVerts / 3, rebuildMs: this.rebuildMs, rebuilds: this.rebuilds, hover: this.hover, fromMain: this.snapshot !== null,
      plates: this.plateCount, platesHeld: this.platesHeld
    };
  }

  destroy(): void {
    const gl = this.gl;
    if (this.warming !== null) {
      const cancel = (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (typeof cancel === 'function') cancel(this.warming); else clearTimeout(this.warming);
      this.warming = null;
    }
    for (const b of [this.corners, this.instances, this.ground, this.borders, this.marks, this.labels]) gl.deleteBuffer(b.buffer);
    gl.deleteVertexArray(this.tileVao);
    gl.deleteVertexArray(this.labelVao);
    gl.deleteTexture(this.atlasTexture);
    gl.deleteProgram(this.tile.program);
    gl.deleteProgram(this.label.program);
  }
}
