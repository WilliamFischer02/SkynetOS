import { GLYPH_KIND } from '@shared/globe-atlas.js';
import type { HoloItem, HoloScene } from '@shared/holo-scene.js';
import { orbDisplacement, type OrbDrive } from '@shared/orb.js';
import { AGE_BAYER, AGE_LOOK, AgeClock } from '@shared/workbench-age.js';
import { buildWorldMap, cellOutline, countryOutline, slotFacts, type WorldMap } from '@shared/workbench-borders.js';
import { readGlobeRelations, type Relation } from '@shared/workbench-islands.js';
import { projectPoint, smoothstep, type CameraPose } from '@shared/workbench-camera.js';
import { WB_CONTROL, type PickIndex } from '@shared/workbench-control.js';
import {
  ATLAS_H, ATLAS_W, BARE, BROKEN_X, BROKEN_Y, FONT_ADVANCE, FONT_CAP, FONT_CELL_BASE, FONT_CELL_H, FONT_CELL_W, FONT_LINE, FRAME_PER_ROW, FRAME_PITCH, FRAME_Y,
  ICON, ICON_PER_ROW, ICON_PITCH, ICON_Y, LIGHT, MINI, MINI_Y, RECENCY, TIER, TILE, TOUCH, TOUCH_NOTCH, TOUCH_SIGNS, activityOf, bakeAtlas, classIndex, fontOrigin, glyphIndex,
  iconOrigin, tileLabel, touchBits, worldTick, type TileLabel
} from '@shared/workbench-icons.js';
import { SlotIndex, WORLD_SLOTS, slotAt, slotGraph, type SlotGraph, type WorldEntry, type WorldSnapshot } from '@shared/workbench-slots.js';
import { normalisePath } from '@shared/usage.js';
import { GLSL_SIMPLEX3, createBuffer, createProgram, updateBuffer, type Buffer, type Mat3, type Program } from './gl.js';
import { ORB_GLSL_CAM, type Globe } from './globe.js';
import { WS, wallShift } from '@shared/workbench-lens.js';
import { LensLayer, type LensHost, type LensStats } from './lens-layer.js';
import { LandLayer } from './land-layer.js';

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
 * READING THE WALL (2026-11-30; docs/14-WORKBENCH-IDEAS.md §§ 4 and 6, and "whose map: all of it"):
 *   age       a tile's FILL says how recently its file was used, in the five steps of
 *             packages/shared/workbench-age.ts: how many cells of a 4 x 4 mask are lit behind the icon.
 *             Each tile's step is found on the GPU, from the time it already carries, against four
 *             moments (`uAge`) that are made again once a minute of the clock this layer is given:
 *             "now" moving re-reads nothing and allocates nothing;
 *   touch     three small signs in the corners of the 9 x 9 the icon stands in (workbench-icons.ts
 *             `TOUCH_SIGNS`): an agent wrote it, it changed on disk with no agent, a board node is
 *             bound to it. From `WorldEntry.agentAt`, `youAt`, `nodes`: a map that carries none of
 *             them draws none, and is the picture it was;
 *   the lens  ./lens-layer.ts, asked for with `setLens`: a ring on the wall round the ray, the files
 *             inside it named beside it, and a plate of facts for the one under the ray. Off, it is
 *             one boolean a frame.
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
 * Where a tile's bits are once they reach the fragment shader, in one whole number: 1 broken, 2 under
 * the ray, then the instance's `TOUCH` bits (every one but `missing`) two places up, then the quarters
 * of its fill from `FILL_BIT`.
 */
const TOUCH_UP = 2;
const FILL_BIT = 128;

/** The signs, as the fragment shader tests for them: written from `TOUCH_SIGNS`, so the table is the rule. `q` is a pixel of the tile's 11 x 11. */
const TOUCH_GLSL = `bool touched(ivec2 q, int bits) {
${TOUCH_SIGNS.map((sign) => {
    const arms = sign.arms.map((arm) => `q == ivec2(${arm[0]}, ${arm[1]})`).join(' || ');
    const whole = sign.older ? `((bits & ${sign.older * TOUCH_UP}) == 0 && (${arms}))` : `(${arms})`;
    return `  if ((bits & ${sign.bit * TOUCH_UP}) != 0 && (q == ivec2(${sign.corner[0]}, ${sign.corner[1]}) || ${whole})) return true;`;
  }).join('\n')}
  return false;
}
// The notch a sign stands in: its corner of the tile, cleared of the frame and of the fill.
bool notched(ivec2 q, int bits) {
${TOUCH_SIGNS.map((sign) => {
    const x = sign.corner[0] > TILE / 2 ? `q.x >= ${TILE - TOUCH_NOTCH}` : `q.x < ${TOUCH_NOTCH}`;
    const y = sign.corner[1] > TILE / 2 ? `q.y >= ${TILE - TOUCH_NOTCH}` : `q.y < ${TOUCH_NOTCH}`;
    return `  if ((bits & ${sign.bit * TOUCH_UP}) != 0 && ${x} && ${y}) return true;`;
  }).join('\n')}
  return false;
}`;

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
uniform vec4 uAge;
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
  // AGE IN THE FILL: which of the five steps, as the quarters of the fill that are lit. uAge holds the
  // four moments that part them, on the clock aMeta.w is on; they move once a minute, not once a frame.
  float fill = aMeta.w > uAge.x ? 4.0 : aMeta.w > uAge.y ? 3.0 : aMeta.w > uAge.z ? 2.0 : aMeta.w > uAge.w ? 1.0 : 0.0;
  // An icon on a fill must read on it: never dimmer than its fill's floor. A point has no room for a fill, and is dimmer when old.
  on = max(on, fill >= 2.0 ? ${f1(AGE_LOOK.inkFloor[2]!)} : fill >= 1.0 ? ${f1(AGE_LOOK.inkFloor[1]!)} : ${f1(AGE_LOOK.inkFloor[0]!)});
  if (tier < 2 && fill < ${f1(AGE_LOOK.pointFrom)}) on *= ${f1(AGE_LOOK.pointOld)};
  float sweep = -1.0;
  if (aSlot.w == uPick.z && uPick.w > 0.5) {
    on = 1.0;
    if (uPick.w < 1.5) { sweep = mod(uTime.y, ${f1(TILE + 3)}); }
    else if (mod(floor(uTime.y / 2.0), 2.0) >= 1.0) { on = 0.0; off = 1.0; }
  }
  if (aSlot.w == uPick.x) { on = 1.0; off = ${f1(LIGHT.ground)}; bits += 2.0; }
  if (aSlot.w == uPick.y) { on = 0.0; off = 1.0; bits = mod(bits, 2.0); }
  if (behind) on *= 0.45;
  // WHOSE TOUCH and the fill ride with the bits: the instance's own (all but the first) two places up, then the quarters.
  bits += 4.0 * floor(aMeta.z / 2.0) + ${f1(FILL_BIT)} * fill;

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
// The fill's mask (workbench-age.ts): the picture's own 4 x 4 cell, the one the post pass dithers on.
int cell(ivec2 p) {
  int m[16] = int[16](${AGE_BAYER.join(', ')});
  return m[(p.y & 3) * 4 + (p.x & 3)];
}
${TOUCH_GLSL}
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
  // Inside the 9 x 9 the icon stands in: where the fill is. A sign's pixel: as bright as anything on the wall.
  bool inner = true;
  bool mark = false;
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
    // A sign's corner is a notch: no frame there and no fill, so the sign has dark round it. (A tile with no sign and no fill has no bit from 4 up, and asks nothing.)
    bool notch = bits >= 4 && notched(q, bits);
    if (notch) inner = false;
    if (ring) {
      int m = vTile.w % 16;
      set = !notch && lit(ivec2((m % ${FRAME_PER_ROW}) * ${FRAME_PITCH}, ${FRAME_Y} + (m / ${FRAME_PER_ROW}) * ${FRAME_PITCH}) + q);
      inner = false;
    } else if (gap) {
      set = (bits & 2) != 0;
      // WHOSE TOUCH: a sign is cut INTO whatever the ring is (lit under the ray, dark otherwise).
      if (touched(q, bits)) { set = !set; mark = true; }
    } else {
      ivec2 ic = q - 2;
      set = lit(ivec2((vTile.z % ${ICON_PER_ROW}) * ${ICON_PITCH}, ${ICON_Y} + (vTile.z / ${ICON_PER_ROW}) * ${ICON_PITCH}) + ic);
      // Broken: half of it knocked out, and struck through.
      if ((bits & 1) != 0) set = (set && ((ic.x + ic.y) & 1) == 0) || lit(ivec2(${BROKEN_X}, ${BROKEN_Y}) + ic);
    }
  }
  if (vLook.w >= 0.0 && row == int(vLook.w)) set = !set;
  // AGE IN THE FILL: so many quarters of the mask are lit, at one fixed light, behind the icon. Not on a
  // tile that is inverted (chosen, or the dark half of a write's blink): its ground is already the light.
  float lo = off;
  int quarters = (bits / ${FILL_BIT}) & 7;
  if (inner && on > off && ((cell(ivec2(gl_FragCoord.xy)) + 8) & 15) < quarters * 4) lo = max(off, ${f1(AGE_LOOK.fill)});
  float hi = mark && on > off ? 1.0 : on;
  float i = set ? hi : lo;
  o = vec4(i, i, i, 1.0);
}`;

const TILE_UNIFORMS = ['uRot', 'uViewProj', 'uBands', 'uRms', 'uTarget', 'uPitchPx', 'uPick', 'uTime', 'uAge', 'uEye', 'uCam', 'uOrbA', 'uOrbB', 'uAtlas', 'uAlpha'] as const;

/**
 * Labels: quads in canvas pixels, a palette index a vertex, the atlas for the letters. An ink of 8
 * and over is the same ink drawn as HALF of itself: every second pixel of the bitmap, which is how a
 * name arrives in the lens (docs/14-IDEAS § 3: a 50 % dither of itself, then whole; never a fade).
 */
const LABEL_VERTEX = `#version 300 es
precision highp float;
precision highp int;
in vec4 aQuad;
in float aInk;
uniform vec2 uCanvas;
out vec2 vUv;
flat out int vInk;
flat out int vHalf;
void main() {
  vUv = aQuad.zw;
  int ink = int(aInk);
  vInk = ink & 7;
  vHalf = ink / 8;
  gl_Position = vec4(aQuad.xy / uCanvas * 2.0 - 1.0, 0.0, 1.0);
}`;

const LABEL_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
flat in int vInk;
flat in int vHalf;
uniform sampler2D uAtlas;
uniform vec3 uPalette[7];
out vec4 o;
void main() {
  // A negative u is a solid quad; otherwise one texel of the atlas, exactly.
  if (vUv.x >= 0.0 && texelFetch(uAtlas, ivec2(floor(vUv)), 0).r < 0.5) discard;
  // Half of itself: the bitmap's own pixels, every second one, whatever multiple it is drawn at.
  if (vHalf != 0 && vUv.x >= 0.0 && ((int(floor(vUv.x)) + int(floor(vUv.y))) & 1) != 0) discard;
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
  /** The ray: on, and where in NDC. Off, it is the middle of the view. A mouse's, a key's and a hand's all arrive here. */
  pointing: boolean;
  pointX: number;
  pointY: number;
  /**
   * The Workbench's ONE clock, ms: the simulation's time with this frame's remainder
   * (`workbench.sim.time + workbench.motion.remainder[0] * workbench.sim.stepMs`). The lens follows the
   * ray on it, so pausing, slowing and scrubbing the simulation hold the lens too. Left out, the lens
   * runs on `now`, the frame's own time. (Give it a number in the object the frame is made as, and
   * write to it each frame: a field added later, or deleted, makes a second shape of frame, and every
   * read of a time or a ray from it then puts the number in a box.)
   */
  sim?: number;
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
  /** Board nodes main left OFF the map it sent (`WorldSnapshot.nodesLeftOut`): outside the trusted folders, or secrets. 0 when none, or when the map is not main's. */
  nodesLeftOut: number;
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
  /** How many times the age scale's four moments have been made again (once a minute of the clock), and the lens. */
  ageTicks: number;
  lens: LensStats;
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
/** The two plates are a hundred quads or so; the lens's twelve rows, their leaders and its plate are several hundred more. */
const LABEL_QUADS = 1024;
/**
 * Rectangles the overlay holds at once: the chosen file's plate or the ray's, the lens's region, two
 * columns and plate, and what the other layers have RESERVED (the options ring, the agents' waiting
 * plates and marks at the edge, the words of "since you left").
 */
const PLATES = 24;
/** The most the other layers may reserve in a frame: the ring, eleven of the agents' plates, the since words. */
const RESERVED = 14;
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

export class WorldLayer implements PickIndex, LensHost {
  /** THE LENS (./lens-layer.ts). `setLens` turns it on and off; it is drawn inside this layer's own calls. */
  readonly lens = new LensLayer();
  /** The age scale's slow clock: the four moments that part the five steps, made again once a minute of `clock`. */
  private readonly age = new AgeClock();
  private readonly lensRing: Buffer;
  /** By slot: the glyph's index in the atlas, and the `TOUCH` bits: what the lens reads without going through the map's strings. */
  private glyphAt = new Uint8Array(0);
  private flagAt = new Uint8Array(0);
  /** Goes up whenever the map's times and flags are read again: what was made from them is made again. */
  private metaRev = 0;
  /** The cuts the tile program last had: which making of them, for which reading of the tiles. */
  private ageSent = -1;
  private ageSentRev = -1;
  /** The frame the overlay is being drawn for, for the lens's questions (`locate`, `against`). */
  private ctxF: WorldFrame | null = null;
  private ctxOrb: Readonly<OrbDrive> | null = null;
  private ctxH = 0;
  private ctxK = 1;
  /** What the lens has taken of the canvas this frame (x, y, w, h; y up), four a rectangle: the chosen file's plate keeps off them. */
  private readonly claims = new Int32Array(4 * PLATES);
  private claimCount = 0;
  /**
   * WHERE THE LAYERS MEET (2026-11-30, wave 3). What the layers drawn in the light have taken of the
   * picture this frame, and may not be covered by a name: the open options ring, a waiting agent's
   * plate, the words of "since you left". Picture pixels, x from the left, y UP, four a rectangle;
   * `reserve` fills it before `drawOverlay`, which turns each into a claim (the lens and both name
   * plates keep off it, exactly as off a card that does not yield) and into a plate the orbit layer
   * reads (an idle card under it gives way). The plates here are drawn AFTER the post pass, over
   * everything, which is why it is these that must keep clear.
   */
  private readonly reserved = new Int32Array(4 * RESERVED);
  private reservedCount = 0;
  /** How many of this frame's claims are reservations: the first so many. The lens is held off those, not off its own. */
  private heldClaims = 0;
  /** The ray is on a card in orbit, not on the wall. */
  private rayOnCard = false;
  /**
   * WAVE 3: something in front of the wall other than a card has the ray this frame (an agent's orb, the
   * open options ring). Set by the renderer BEFORE `setTarget`, from the controller's one answer: the
   * wall behind it does not answer, and the lens has no region there.
   */
  rayStopped = false;
  /**
   * WHERE THE LAYERS MEET (wave 3). The map has ONE way into the window, `setSnapshot`, and whoever else
   * places things on it is told from here, so no layer can hold a map another does not: the agents'
   * orbs, the changed places of "since you left", the names a sentence can mean. `same`: the map is
   * the one it was (who is where), and only its times and its facts moved.
   */
  onMap: ((snapshot: WorldSnapshot | null, same: boolean) => void) | null = null;
  private readonly tile: Program;
  private readonly label: Program;
  private readonly tileVao: WebGLVertexArrayObject;
  private readonly labelVao: WebGLVertexArrayObject;
  private readonly corners: Buffer;
  private readonly instances: Buffer;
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
  /** The plates drawn last frame (and what the lens covers), picture pixels (x, y from the top, w, h) four a plate, and how many: the orbit layer reads them. */
  readonly plates = new Int32Array(4 * PLATES);
  plateCount = 0;
  private platesHeld = 0;
  private readonly cardBox = new Int32Array(4);
  private instanceData = new Float32Array(0);
  /**
   * ONE LAND (2026-12-05, docs/14 § Islands and inks): the map's land as islands, with bridges, the
   * ground and borders of this layer's map, drawn outside in the JARVIS view (`drawLand`) and inside
   * alike. Rebuilt with the map, or when the relations change; never per frame.
   */
  private readonly landLayer: LandLayer;
  /** What main read in the files (`hologram:relations`): imports and links, for bridges and traces. */
  private relations: Relation[] = [];
  private dirtyLand = false;
  private readonly markData = new Float32Array(8 * 2048);
  private readonly labelData = new Float32Array(LABEL_QUADS * 6 * LABEL_FLOATS);
  private labelVerts = 0;
  private count = 0;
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
  /** `wallShift`'s numbers: where the orb moves a point of the wall this frame. */
  private readonly shift = new Float64Array(WS.SIZE);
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
    this.landLayer = new LandLayer(gl, globe);
    this.marks = createBuffer(gl, this.markData, gl.DYNAMIC_DRAW);
    this.labels = createBuffer(gl, this.labelData, gl.DYNAMIC_DRAW);
    this.lensRing = createBuffer(gl, this.lens.ring, gl.DYNAMIC_DRAW);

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

  /* ── the lens ── */

  /**
   * THE LENS, on or off (docs/14-WORKBENCH-IDEAS.md § 6; workbench-deeds.ts `{ deed: 'lens', on }`).
   * It changes this window's picture and nothing else. On, it opens where the ray is and follows it;
   * off, it is gone in one step and costs one boolean a frame.
   */
  setLens(on: boolean): void {
    if (on === this.lens.on) return;
    this.lens.setOn(on);
    // The file under the ray is named by the lens while it is on, and by its own plate when it is not: only one of the two is ever made.
    this.hoverLabel = on ? null : this.labelOf(this.hover);
  }
  get lensOn(): boolean { return this.lens.on; }
  /** `prefers-reduced-motion`: the lens is where the ray is (a cut, not a travel), and a name arrives whole. */
  setReducedMotion(on: boolean): void { this.lens.reduced = on; }

  /* ── what the other layers have taken ── */

  /** This frame's reservations start again. Once a frame, before the layers that reserve are drawn. */
  clearReserved(): void { this.reservedCount = 0; }

  /** A rectangle of the PICTURE (the intensity target's pixels, x from the left, y UP) that a name plate and the lens must keep off. Whole numbers. */
  reserve(x: number, y: number, w: number, h: number): void {
    if (this.reservedCount >= RESERVED || w <= 0 || h <= 0) return;
    const o = this.reservedCount++ * 4;
    const r = this.reserved;
    r[o] = x; r[o + 1] = y; r[o + 2] = w; r[o + 3] = h;
  }

  /* ── data in ── */

  /**
   * The whole map, from main (`worldSnapshot()` in services/globe-atlas-store.ts, sent as the
   * `workbench:world` event). Until one has arrived the map is what `setScene` has seen this session.
   * The caller has checked it (`readWorldSnapshot`): what is handed in here is drawn.
   */
  setSnapshot(snapshot: WorldSnapshot | null): void {
    const was = this.snapshot;
    if (snapshot && was && this.map && !this.dirtyMap && snapshot.rev === was.rev && snapshot.n === was.n && snapshot.entries.length === was.entries.length && sameOwners(was, snapshot)) {
      // The same map (who is where, what each is): only the times can have moved, and whose touch
      // each file last had. They are written into the entries the map is already made of, and
      // nothing is rebuilt.
      for (let i = 0; i < was.entries.length; i++) {
        const a = was.entries[i]!, b = snapshot.entries[i]!;
        if (b.lastUsed > a.lastUsed) a.lastUsed = b.lastUsed;
        a.useCount = b.useCount;
        // A time main has stopped sending is still the newest it ever sent; which nodes are bound is main's to say each time.
        if (b.agentAt !== undefined) a.agentAt = b.agentAt;
        if (b.youAt !== undefined) a.youAt = b.youAt;
        if (b.nodes !== undefined) a.nodes = b.nodes; else if (a.nodes !== undefined) delete a.nodes;
      }
      was.at = snapshot.at;
      this.dirtyMeta = true;
      if (this.onMap) this.onMap(was, true);
      return;
    }
    this.snapshot = snapshot;
    this.dirtyMap = true;
    // Main's map is the map from now on: what this session's scenes put on the globe before it came is in it, or was never a slot's.
    if (snapshot) this.session.clear();
    if (this.onMap) this.onMap(snapshot, false);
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

  /** Ownership changed: read the map again and build its land again (`landLayer`). Never per frame. */
  private rebuild(): void {
    const started = performance.now();
    const n =this.snapshot?.n ?? WORLD_SLOTS;
    if (this.graph && this.graph.n !== n) { this.graph = null; this.session.clear(); this.itemAt = []; }
    const g = this.ready();
    this.merge();
    const known = { roots: this.snapshot?.roots ?? [], containers: this.snapshot?.containers ?? [] };
    const map = this.map = buildWorldMap(g, this.entries, known);
    // ONE LAND: the ground and the borders are the land's islands, coasts and bridges (land-layer.ts);
    // two countries that touch are two islands with a strait between, so there is no country stroke.
    this.landLayer.build(g, map, this.relations);
    this.dirtyLand = false;
    const counts = this.landLayer.land!.counts;
    this.lastStats = { coast: counts.coast, country: 0, province: counts.province };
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
    // Another map: the names the lens kept for its slots are not this one's.
    this.lens.forget();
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
    if (this.glyphAt.length !== g.n) { this.glyphAt = new Uint8Array(g.n); this.flagAt = new Uint8Array(g.n); }
    this.epoch = this.clock();
    let at = 0;
    for (let slot = 0; slot < g.n; slot++) {
      const index = map.entryAt[slot]!;
      if (index < 0) { this.flagAt[slot] = 0; continue; }
      const e = map.entries[index]!;
      const glyph = map.glyph[index] ?? 'other';
      // Whether it resolves, and WHOSE TOUCH: an agent's write, a change on disk with none, a board node. Absent, no bit and no sign.
      const flags = (e.missing ? TOUCH.missing : 0) | touchBits(e.agentAt, e.youAt, e.nodes);
      d[at++] = g.xyz[slot * 3]!; d[at++] = g.xyz[slot * 3 + 1]!; d[at++] = g.xyz[slot * 3 + 2]!; d[at++] = slot;
      d[at++] = glyphIndex(glyph);
      d[at++] = map.countries[map.country[slot]!]!.motif + 16 * classIndex(glyph);
      d[at++] = flags;
      // Seconds before the epoch, negative; anything older than a float can hold to the second is just "old".
      // The same number is what the age in the fill is read from: a time that is not one is the oldest there is.
      d[at++] = e.lastUsed > 0 ? Math.max(-8_000_000, (e.lastUsed - this.epoch) / 1000) : -8_000_000;
      this.glyphAt[slot] = glyphIndex(glyph);
      this.flagAt[slot] = flags;
    }
    this.count = at / INSTANCE_FLOATS;
    updateBuffer(this.gl, this.instances, d.subarray(0, Math.max(INSTANCE_FLOATS, at)));
    this.dirtyMeta = false;
    this.metaRev++;
    this.hoverLabel = this.lens.on ? null : this.labelOf(this.hover);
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
    if (!this.map || !this.graph || !this.entries.length) { this.shown = 0; if (this.lens.on) this.lens.rest(); return false; }
    if (this.dirtyMeta) this.refill();
    // AGE IN THE FILL: the clock is read once a frame into an array; the scale's four moments are made again once a minute of it.
    this.age.at[0] = this.clock();
    this.age.tick();
    // THE LENS: off, this one test is all it costs. On, it follows the ray and finds what is inside, before anything is drawn.
    if (this.lens.on) {
      if (this.shown >= 1 && f.pose.inside) this.lens.begin(f, this.graph, this.map.entryAt, this.rayOnCard);
      else this.lens.rest();
    }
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
    // A file under the ray that was not found on the wall was found as a card: the card stops the ray.
    // `rayStopped` (wave 3): something else in front of the wall has it (an agent's orb, the options ring), and the wall behind does not answer.
    this.rayOnCard = this.rayStopped || (wallIndex < 0 && hoverId !== null);
    this.hoverId = hoverId;
    if (hover !== this.hover) {
      this.hover = hover;
      this.hoverLabel = this.lens.on ? null : this.labelOf(hover);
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

  /** What main read in the files (`hologram:relations`). A payload that does not read is refused whole, and what was there stays. */
  setRelations(raw: unknown): void {
    const read = readGlobeRelations(raw);
    if (!read) return;
    this.relations = read.relations;
    this.dirtyLand = true;
  }

  /**
   * ONE LAND, once a frame, outside and inside alike: a map that changed (main's, or this session's
   * files while main has sent none) is read again, and the land with it; relations that changed
   * rebuild the land alone. Nothing at all when nothing changed, and nothing before the idle build
   * of the graph (the frame never builds one).
   */
  prepareLand(): void {
    if (!this.graph) return;
    if (this.dirtyMap && (this.snapshot || this.session.size)) this.rebuild();
    else if (this.dirtyLand && this.map) {
      this.landLayer.build(this.graph, this.map, this.relations);
      this.dirtyLand = false;
      const counts = this.landLayer.land!.counts;
      this.lastStats = { coast: counts.coast, country: 0, province: counts.province };
    }
  }

  /** The land, on the surface (between `Globe.use` and the pins): the same buffers outside and inside. */
  drawLand(alpha: number): void {
    this.landLayer.draw(alpha);
  }

  /**
   * Into the intensity pass, on the surface, through the globe's own program (which `Globe.use` has
   * bound and filled for this frame): the hovered place's outline and the lens's ring.
   */
  drawSurface(): void {
    if (this.shown <= 0 || !this.map) return;
    const gl = this.gl;
    this.mark();
    // The ground and the borders are the land's, drawn before this on both sides of the sphere (`drawLand`).
    if (this.markVerts) this.globe.drawSurface(this.marks, gl.LINES, this.markVerts, this.shown);
    // THE LENS's ring: on the surface with the borders, so UNDER the tiles. It never covers a pin.
    const ring = this.lens.ringVerts;
    if (ring) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lensRing.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lens.ring, 0, ring * 4);
      this.globe.drawSurface(this.lensRing, gl.LINES, ring, this.shown);
    }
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
    // The age scale's four moments, on the instances' own clock (seconds from `epoch`): each tile finds its step from them.
    // Sent when they are made again (once a minute) or the tiles are (their clock starts again), not every frame.
    if (this.ageSent !== this.age.made || this.ageSentRev !== this.metaRev) {
      const cuts = this.age.cuts, epoch = this.epoch;
      gl.uniform4f(u['uAge']!, (cuts[0]! - epoch) / 1000, (cuts[1]! - epoch) / 1000, (cuts[2]! - epoch) / 1000, (cuts[3]! - epoch) / 1000);
      this.ageSent = this.age.made;
      this.ageSentRev = this.metaRev;
    }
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

  /** One quad of the label batch: canvas pixels, y up; (u, v, uw, vh) a cell of the atlas, or u < 0 for a solid one; `ink` a palette index (8 and over: half of itself). Also the lens's pen. */
  quad(x: number, y: number, w: number, h: number, u: number, v: number, uw: number, vh: number, ink: number): void {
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

  rect(x: number, y: number, w: number, h: number, ink: number): void { this.quad(x, y, w, h, -1, 0, 0, 0, ink); }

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
  private lies(px: number, py: number, plateW: number, plateH: number, k: number, canvasH: number): number {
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

  /* ── what the lens borrows (`LensHost`): asked only inside `drawOverlay`, of the frame being drawn ── */

  /**
   * Slot's TILE on the canvas, as the tile's vertex shader places and sizes it: its left, its bottom
   * and its side, device pixels, y up, into `out`. False when it is not on the picture. The lens ties
   * a name to a pin with this, and cuts its leaders round it.
   */
  locate(slot: number, out: Int32Array): boolean {
    const f = this.ctxF, orb = this.ctxOrb, g = this.graph;
    if (!f || !orb || !g) return false;
    const pose = f.pose;
    const io = this.shift;
    const d0 = g.xyz[slot * 3]! * pose.mirror, d1 = g.xyz[slot * 3 + 1]!, d2 = g.xyz[slot * 3 + 2]!;
    const m = f.rot;
    io[WS.N] = d0; io[WS.N + 1] = d1; io[WS.N + 2] = d2;
    io[WS.V] = m[0]! * d0 + m[3]! * d1 + m[6]! * d2;
    io[WS.V + 1] = m[1]! * d0 + m[4]! * d1 + m[7]! * d2;
    io[WS.V + 2] = m[2]! * d0 + m[5]! * d1 + m[8]! * d2;
    // As `place`: the orb along the normal, then the bands by latitude. (The orb's share is `orbDisplacement`'s
    // arithmetic on an array: that one boxes fourteen fractions a point, and this is asked forty times a frame.)
    wallShift(io, orb);
    const k = 1 + io[WS.OUT]!;
    const lat = Math.asin(Math.max(-1, Math.min(1, d1)));
    const bandF = (Math.abs(lat) / (Math.PI / 2)) * 8;
    const b0 = Math.min(7, Math.max(0, Math.floor(bandF)));
    const b1 = Math.min(7, b0 + 1);
    const t = bandF - Math.floor(bandF);
    const h = (f.bands[b0] ?? 0) * (1 - t) + (f.bands[b1] ?? 0) * t;
    const px = d0 * k * (1 + 0.24 * h), py = d1 * k * (1 + 0.16 * f.rms), pz = d2 * k * (1 + 0.24 * h);
    const wx = (m[0]! * px + m[3]! * py + m[6]! * pz) * pose.sphere;
    const wy = (m[1]! * px + m[4]! * py + m[7]! * pz) * pose.sphere;
    const wz = (m[2]! * px + m[5]! * py + m[8]! * pz) * pose.sphere;
    const vp = pose.viewProj;
    const cw = vp[3]! * wx + vp[7]! * wy + vp[11]! * wz + vp[15]!;
    // Nearer than the near plane: the shader does not draw it.
    if (cw < pose.near * 1.5) return false;
    const nx = (vp[0]! * wx + vp[4]! * wy + vp[8]! * wz + vp[12]!) / cw, ny = (vp[1]! * wx + vp[5]! * wy + vp[9]! * wz + vp[13]!) / cw;
    if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return false;
    // The pixels it has to itself, and so what it is drawn as: the vertex shader's own rule.
    const rx = wx - pose.eye[0]!, ry = wy - pose.eye[1]!, rz = wz - pose.eye[2]!;
    const dist = Math.sqrt(rx * rx + ry * ry + rz * rz), far = Math.sqrt(wx * wx + wy * wy + wz * wz);
    const facing = Math.abs((wx * rx + wy * ry + wz * rz) / (Math.max(far, 1e-6) * Math.max(dist, 1e-6)));
    const pitch = ((g.pitch * pose.fy * f.height * 0.5 * pose.sphere) / cw) * Math.min((facing * dist) / cw, 1);
    const size = !(pitch >= TIER.dot) ? 1 : pitch < TIER.mini ? 2 : pitch < TIER.bare ? MINI : pitch < TIER.tile ? BARE : TILE * Math.max(1, Math.min(TIER.maxScale, Math.floor(pitch / TIER.step)));
    const scale = this.ctxK;
    out[0] = Math.floor((nx * 0.5 + 0.5) * f.width - size * 0.5 + 0.5) * scale;
    out[1] = Math.floor((ny * 0.5 + 0.5) * f.height - size * 0.5 + 0.5) * scale;
    out[2] = size * scale;
    return true;
  }

  glyphOf(slot: number): number { return this.glyphAt[slot] ?? 0; }
  bitsOf(slot: number): number { return this.flagAt[slot] ?? 0; }

  /** How a rectangle of the canvas lies with the cards: 0 clear, 1 on idle cards only, 2 on one that does not yield. What another layer has reserved is held like a card that does not yield. */
  against(x: number, y: number, w: number, h: number): number {
    const c = this.claims;
    for (let i = 0; i < this.heldClaims; i++) {
      const o = i * 4;
      if (x < c[o]! + c[o + 2]! && x + w > c[o]! && y < c[o + 1]! + c[o + 3]! && y + h > c[o + 1]!) return 2;
    }
    return this.lies(x, y, w, h, this.ctxK, this.ctxH);
  }

  /** The lens takes a rectangle of the canvas: idle cards under it give way (the orbit layer reads `plates`), and the chosen file's plate keeps off it. */
  claim(x: number, y: number, w: number, h: number): void {
    if (this.claimCount < PLATES) {
      const c = this.claimCount++ * 4;
      this.claims[c] = x; this.claims[c + 1] = y; this.claims[c + 2] = w; this.claims[c + 3] = h;
    }
    if (this.plateCount < PLATES) {
      const k = this.ctxK, o = this.plateCount++ * 4;
      this.plates[o] = Math.floor(x / k); this.plates[o + 1] = Math.floor((this.ctxH - y - h) / k); this.plates[o + 2] = Math.ceil(w / k); this.plates[o + 3] = Math.ceil(h / k);
    }
  }

  /** Whether a rectangle of the canvas touches anything the lens has taken this frame. */
  private claimed(x: number, y: number, w: number, h: number): boolean {
    const c = this.claims;
    for (let i = 0; i < this.claimCount; i++) {
      const o = i * 4;
      if (x < c[o]! + c[o + 2]! && x + w > c[o]! && y < c[o + 1]! + c[o + 3]! && y + h > c[o + 1]!) return true;
    }
    return false;
  }

  /** The card at a point of the canvas (device pixels, y up), as a rectangle of the canvas into `out`; false with none there. */
  cardUnder(x: number, y: number, out: Int32Array): boolean {
    const cards = this.cards;
    if (!cards) return false;
    const k = this.ctxK, box = this.cardBox;
    const px = Math.floor(x / k), py = Math.floor((this.ctxH - y) / k);
    for (let b = 0; b < cards.bodies; b++) {
      if (!cards.cardRect(b, box)) continue;
      if (px < box[0]! || px >= box[0]! + box[2]! || py < box[1]! || py >= box[1]! + box[3]!) continue;
      out[0] = box[0]! * k; out[1] = this.ctxH - (box[1]! + box[3]!) * k; out[2] = box[2]! * k; out[3] = box[3]! * k;
      return true;
    }
    return false;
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
      // What the lens has taken is held like a card that does not yield: the chosen file's plate keeps off it.
      const lies = this.claimed(cx, cy, plateW, plateH) ? 2 : this.lies(cx, cy, plateW, plateH, k, h);
      if (lies < found) { found = lies; right = r; up = u; }
    }
    // Nowhere that is not on a card that does not yield: the plate yields, whole. The HUD has the name.
    if (found >= 2) { this.platesHeld++; return; }
    const px = right ? ax + reach : ax - reach - plateW;
    const py = up ? ay + reach : ay - reach - plateH;
    if (this.plateCount < PLATES) {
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
    this.claimCount = 0;
    this.heldClaims = 0;
    // What the other layers took of the picture, first: as claims (canvas pixels, y up) the plates and the lens keep
    // off, and as plates (picture pixels, y from the top) an idle card gives way to. With no map there are still cards.
    if (this.reservedCount > 0 && f.pose.inside) {
      const kk = Math.max(1, Math.round(canvasW / Math.max(1, f.width)));
      const r = this.reserved;
      for (let i = 0; i < this.reservedCount; i++) {
        const o = i * 4;
        const c = this.claimCount++ * 4;
        this.claims[c] = r[o]! * kk; this.claims[c + 1] = r[o + 1]! * kk; this.claims[c + 2] = r[o + 2]! * kk; this.claims[c + 3] = r[o + 3]! * kk;
        const q = this.plateCount++ * 4;
        this.plates[q] = r[o]!; this.plates[q + 1] = f.height - r[o + 1]! - r[o + 3]!; this.plates[q + 2] = r[o + 2]!; this.plates[q + 3] = r[o + 3]!;
      }
      this.heldClaims = this.claimCount;
    }
    if (this.shown < 1 || !this.map || !f.pose.inside) return;
    this.labelVerts = 0;
    // A whole multiple of 11 px: never finer than the wall's own pixel (the Workbench's fraction),
    // and 22 px from a canvas about 900 px across its shorter side.
    const s = Math.max(1, Math.round(canvasW / Math.max(1, f.width)), Math.round(Math.min(canvasW, canvasH) / 600));
    // ONE NAME FOR ONE FILE: a file whose card can be read is named by its card, and gets no plate here.
    const cards = this.cards;
    const hoverNamed = cards !== null && this.hoverId !== null && cards.cardNames(this.hoverId);
    const selectedNamed = cards !== null && this.selectedId !== null && cards.cardNames(this.selectedId);
    // THE LENS, first: it takes its places on the canvas, and the chosen file's plate then keeps off them.
    // With the lens on, the file under the ray is named by the lens (a row, and the plate of facts), not by a plate of its own.
    const lens = this.lens.on;
    if (lens) {
      this.ctxF = f; this.ctxOrb = orb; this.ctxH = canvasH;
      this.ctxK = Math.max(1, Math.round(canvasW / Math.max(1, f.width)));
      this.lens.overlay(this, this.map, f, this.hover, this.selected, this.rayOnCard, canvasW, canvasH, s, this.age, this.metaRev);
      this.ctxF = null; this.ctxOrb = null;
    }
    if (this.selected >= 0 && this.selectedLabel && this.selected !== this.hover && !selectedNamed) this.plate(this.selected, this.selectedLabel, f, orb, canvasW, canvasH, s, true);
    if (!lens && this.hover >= 0 && this.hoverLabel && !hoverNamed) this.plate(this.hover, this.hoverLabel, f, orb, canvasW, canvasH, s, this.hover === this.selected);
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
      nodesLeftOut: this.snapshot?.nodesLeftOut ?? 0,
      ...this.lastStats, triangles: (this.landLayer.land?.groundVerts ?? 0) / 3, rebuildMs: this.rebuildMs, rebuilds: this.rebuilds, hover: this.hover, fromMain: this.snapshot !== null,
      plates: this.plateCount - this.heldClaims, platesHeld: this.platesHeld, ageTicks: this.age.made, lens: this.lens.stats()
    };
  }

  destroy(): void {
    const gl = this.gl;
    if (this.warming !== null) {
      const cancel = (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (typeof cancel === 'function') cancel(this.warming); else clearTimeout(this.warming);
      this.warming = null;
    }
    for (const b of [this.corners, this.instances, this.marks, this.labels, this.lensRing]) gl.deleteBuffer(b.buffer);
    this.landLayer.destroy();
    gl.deleteVertexArray(this.tileVao);
    gl.deleteVertexArray(this.labelVao);
    gl.deleteTexture(this.atlasTexture);
    gl.deleteProgram(this.tile.program);
    gl.deleteProgram(this.label.program);
  }
}
