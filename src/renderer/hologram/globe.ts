import { type MoonId } from '@shared/globe-atlas.js';
import { lastReactionFrame } from '@shared/holo-reaction.js';
import type { LinkView } from '@shared/link.js';
import {
  centreGrid, dashCount, dashSpan, linkRibbon, linkSpan, newLinkRibbon, peerGain, peerSpec, ribbonLight, type LinkBodySpec, type LinkRibbon
} from '@shared/link-globe.js';
import { ORB_EYE_Z, ORB_FIELD, Orb, orbDisplacement, type OrbDrive, type OrbInput } from '@shared/orb.js';
import { projectPoint, type CameraPose } from '@shared/workbench-camera.js';
import { INK_STEP } from '@shared/workbench-orbits.js';
import {
  AXIS_X, AXIS_Y, DEPTH, GLSL_SIMPLEX3, QUAD, apply3, bindAttrib, createBuffer, createProgram, cross3, dot3, easeInOutCubic, latLonToXyz, len3,
  mat3FromQuat, mul3, norm3, quatAngle, quatAxisAngle, quatBetween, quatConj, quatFromMat3, quatMul, quatNormalize, quatRotate,
  quatSlerp, rotationX, rotationY, twistAngle, updateBuffer, type Buffer, type Mat3, type Program, type Quat, type Vec3
} from './gl.js';

/**
 * The globe: a latitude/longitude grid as GL_LINES, points at the intersections, and any extra
 * points the scene pins to the surface. Drawn into the intensity target; post.ts colours it.
 *
 * Distortion (William, 2026-09-26): eight band levels drive HORIZONTAL displacement per latitude
 * band, equator to poles, mirrored; the loudness drives a VERTICAL stretch. Both arrive already
 * smoothed. A slight perspective (`DEPTH`) gives the short 3D depth he asked for.
 *
 * The mapped drive (William, 2026-11-11): the globe is a map, and it turns to show where a file
 * lives. `focus(item)` eases the orientation the short way round until that item's pin faces the
 * viewer (`Facing`: 600 ms ease-in-out, held while the item is focused, pin to pin as the focus
 * moves, and back to the idle spin, eased in, when nothing is). The renderer still supplies the
 * idle spin in `use({ rot })`; this file turns it. Everything that orbits the globe (the wisps,
 * the scene's icons, the moons, their trails) rides the turned orientation, like a camera flying
 * round a world, so nothing slides against the map.
 *
 * The moons: four small spheres of the same material (grid, points and the glass disc, so the post
 * pass dithers them into the same blue) on slow inclined orbits, holding the files `moonOf` sends
 * there (globe-atlas.ts). Focusing a moon item stops that moon on its orbit, turns it so the pin
 * faces the viewer, and turns the globe to bring the moon to the front, clear of the centre panel.
 *
 * Light: trails (each orbit's dashed path, the last 270° it actually travelled, fading from the
 * tail) and tendrils (a ribbon of the orb's light that reaches from the surface to a touched item
 * and pulls it in) are projected on the CPU and drawn into the same intensity target by one small
 * program, additive, as TRIANGLES: only the vertices written this frame are drawn, nothing is kept
 * between frames. The scene layer writes them through `GlobeClient.frame`, which `use` calls once
 * a frame after the globe has turned and the moons have moved.
 *
 * Near and far (William, 2026-11-11, having seen it): what passes behind the globe is hidden by it
 * (`globeOcclusion`, the same sight-line test on the CPU and in the shaders, leaving a faint ghost
 * through the glass), and depth reads at a glance: the far side is dimmer, thinner and smaller, the
 * near side brighter, with a rim on the moons. The moons are lit by the key light the glass disc
 * uses (upper left, toward the viewer). The globe's own grid is untouched.
 *
 * The orb (2026-11-11; docs/12 Part C, packages/shared/orb.ts): the globe's own surface lives. The
 * grid is GL_LINES and GL_POINTS, not a triangle mesh, so the displacement moves exactly those
 * vertices (the grid's line ends and intersections, and the pins on it): 3D simplex noise sampled
 * on the sphere in the globe's frame, its amplitude the state's base times the reaction's intensity
 * plus the bass, a finer octave from the mids, a shimmer from the highs; JARVIS's voice twists the
 * field about the pole and turns every bump out, the microphone turns them in and draws the
 * silhouette in. The fragment shader adds a Fresnel rim to the grid's own lines and points,
 * brightest where the sphere is seen edge on (stronger LISTENING, pulsing THINKING, with the
 * volume SPEAKING, dimmed by the microphone). The same displacement runs on the CPU in
 * `distortSurface`, so a tendril roots on the pin as drawn. The moons, wisps and the centre's
 * wireframe are not displaced and get no rim. The orb reads the reaction frame from
 * `GlobeUniforms.reaction`, or, left out, from `lastReactionFrame()` (renderer.ts steps the
 * reaction just before `use`). Same draws, three more uniforms, no allocation per frame.
 *
 * The camera (2026-11-30; docs/14-WORKBENCH.md, packages/shared/workbench-camera.ts): until now the
 * eye was a constant in these shaders. `setCamera(pose)` gives the globe a real one: a SECOND
 * program (`GLOBE_PROGRAMS.globeCam`) that projects through the pose's view and projection matrix,
 * clips at its near plane, flips longitude once the eye is inside the sphere, scales the sphere by
 * the chosen radius, and lights what the eye looks at instead of what faces the old viewpoint. The
 * first program is not edited and is the one in use whenever no camera is set, which is whenever
 * the Workbench is at rest outside: that picture is the same shader binary as before, by
 * construction. With a camera the CPU's projections (trails, tendrils, moons' discs, and scene.ts's
 * icons) go through the same pose, the arcball's turn is applied on top of the globe's own, a focus
 * turns its pin to the front of whichever side the eye is on, and the Workbench's marks (the ray's
 * reticle, the cell, the rings) are drawn on the surface with the pins.
 *
 * The link (2026-12-05; docs/15-LINK.md, packages/shared/link-globe.ts, which holds every decision):
 * `setLink(view)` tells the globe about the other machine. A solo machine (`view.peer` null, the
 * default) has no peer body and every path below is the one it always was: one null check a frame,
 * nothing else. On the PC the laptop is one more body, the largest moon, through the moons' own disc,
 * grid and points, on its own orbit with its own track. On the laptop the centre wears the moons'
 * sparse grid (this machine is the moon; the surface, and everything placed on it, is unchanged, and
 * the dense grid comes back as the Workbench's camera goes in, because the wall inside is read on
 * it), and the other body is the PC, drawn with the globe's dense grid. A ribbon of light joins the
 * two surfaces (`pushLink`, into the same light as the trails and tendrils): whole and pulsing the
 * way work moves when linked, dashes marching out while dialling, a stub or nothing beside a ghost
 * when the link is broken. No buffer and no program is made for any of it: both grids were already
 * here, so a role that changes while the window is open has nothing to free.
 */

export const GRID_STEP_DEG = 15;
/** The moons' grid: a 15° grid on a sphere a sixth the size would be mush. */
export const MOON_GRID_STEP_DEG = 30;
const SEGMENTS = 72;

/**
 * The sight-line test, in GLSL: 1 when `v` (view space) is in front of or beside the globe, down to
 * BEHIND_GHOST when the line from the eye passes through the globe first, soft at the limb. The eye
 * is where the projection's perspective puts it, 1 / DEPTH along +z. `globeOcclusion` is the same
 * test on the CPU.
 */
const SEEN = `
const vec3 KEY = vec3(-0.5179, 0.5754, 0.6330);
float seen(vec3 v, float R) {
  vec3 e = vec3(0.0, 0.0, 4.5454545);
  vec3 d = v - e;
  float dd = max(dot(d, d), 1e-6);
  float t0 = -dot(e, d) / dd;
  if (t0 >= 1.0) return 1.0;
  float dist = length(e + d * t0);
  float h = sqrt(max(R * R - dist * dist, 0.0) / dd);
  if (t0 - h >= 1.0) return 1.0;
  return mix(0.14, 1.0, smoothstep(R * 0.9, R * 1.03, dist));
}`;

/**
 * The orb's displacement in GLSL: exactly `orbDisplacement` (packages/shared/orb.ts), its constants
 * written in from `ORB_FIELD` so the two can never drift apart. Needs `GLSL_SIMPLEX3` before it.
 * `uOrbA` = (flow, shimmer flow, lobes, turbulence); `uOrbB` = (shimmer, twist, bias, pull).
 */
export const ORB_GLSL = `
uniform vec4 uOrbA;
uniform vec4 uOrbB;
float orbLimb(vec3 v) {
  vec3 e = vec3(0.0, 0.0, ${ORB_EYE_Z.toFixed(7)}) - v;
  float c = dot(normalize(v), normalize(e));
  return clamp(1.0 - abs(c), 0.0, 1.0);
}
float orbDisplace(vec3 n, vec3 v) {
  float a = uOrbB.y * n.y;
  float c = cos(a);
  float s = sin(a);
  vec3 q = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  float field = uOrbA.z * simplex3(q * ${ORB_FIELD.lowFreq.toFixed(4)} + vec3(0.0, 0.0, uOrbA.x))
    + uOrbA.w * simplex3(q * ${ORB_FIELD.midFreq.toFixed(4)} + vec3(17.1, 0.0, -1.3 * uOrbA.x));
  float b = clamp(uOrbB.z, -1.0, 1.0);
  field = mix(field, abs(field) * sign(b), abs(b));
  field += uOrbB.x * simplex3(n * ${ORB_FIELD.fineFreq.toFixed(4)} + vec3(0.0, uOrbA.y, 0.0));
  float l = orbLimb(v);
  return field - uOrbB.w * l * l;
}`;

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
in vec3 aPos;
in float aWeight;
uniform mat3 uRot;
uniform float uScale;
uniform float uAspect;
uniform float uBands[8];
uniform float uRms;
uniform float uDistort;
uniform float uPointSize;
uniform float uSpread;
uniform vec3 uOffset;
uniform float uZScale;
uniform float uOcclude;
uniform float uLit;
uniform float uGlobeR;
out float vI;
out float vZ;
out float vVis;
out vec3 vN;
out float vRim;
${SEEN}
${GLSL_SIMPLEX3}
${ORB_GLSL}
void main() {
  vec3 p = aPos;
  vN = vec3(0.0, 0.0, 1.0);
  vRim = 0.0;
  if (uDistort > 0.5) {
    float lat = asin(clamp(p.y, -1.0, 1.0));
    float bandF = (abs(lat) / 1.5707963) * 8.0;
    int b0 = int(clamp(floor(bandF), 0.0, 7.0));
    int b1 = int(clamp(floor(bandF) + 1.0, 0.0, 7.0));
    float h = mix(uBands[b0], uBands[b1], fract(bandF));
    // The orb: the surface moves along its own normal, then the bands push each latitude.
    vec3 nv = uRot * aPos;
    p *= 1.0 + orbDisplace(aPos, nv);
    p.xz *= 1.0 + 0.24 * h;
    p.y *= 1.0 + 0.16 * uRms;
    vN = nv;
    vRim = 1.0;
  } else {
    p *= uSpread;
  }
  vec3 r = uRot * p;
  vec3 v = r + uOffset;
  float k = 1.0 / (1.0 - v.z * 0.22);
  vec2 xy = v.xy * k * uScale;
  xy.x /= uAspect;
  gl_Position = vec4(xy, 0.0, 1.0);
  gl_PointSize = uPointSize * k;
  vI = aWeight;
  vZ = r.z * uZScale;
  float vis = uOcclude > 0.5 ? seen(v, uGlobeR) : 1.0;
  if (uLit > 0.5) vis *= 0.4 + 0.9 * max(dot(normalize(uRot * aPos), KEY), 0.0);
  vVis = vis;
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in float vI;
in float vZ;
in float vVis;
in vec3 vN;
in float vRim;
uniform float uGlobal;
uniform float uIsPoint;
uniform vec3 uTint;
uniform vec2 uOrbRim;
out vec4 o;
void main() {
  if (uIsPoint > 0.5) {
    vec2 d = gl_PointCoord - 0.5;
    if (dot(d, d) > 0.25) discard;
  }
  float depth = 0.35 + 0.65 * (vZ * 0.5 + 0.5);
  float i = vI * depth * uGlobal * vVis;
  // The orb's Fresnel rim (orb.ts orbRimGain): the globe's own lines and points brighten where the
  // sphere is seen edge on; post.ts dithers the extra light onto the higher blues.
  if (vRim > 0.5 && uOrbRim.x > 0.0) {
    vec3 n = normalize(vN);
    vec3 e = normalize(vec3(0.0, 0.0, ${ORB_EYE_Z.toFixed(7)}) - n);
    float limb = clamp(1.0 - abs(dot(n, e)), 0.0, 1.0);
    i *= 1.0 + uOrbRim.x * pow(limb, uOrbRim.y);
  }
  o = vec4(uTint * i, i);
}`;

/*
 * ── The camera's program (2026-11-30, docs/14) ─────────────────────────────────────────────────
 *
 * The same vertex and fragment shaders with a real eye. What differs from VERTEX / FRAGMENT above:
 *   - `uViewProj` replaces the fixed perspective, `uScale` and `uAspect`; clip.w is real, so the GPU
 *     clips at the near plane and what is behind the eye is not drawn (the inside's "other faces");
 *   - `uCam` = (mirror, sphere, near, pointK): the body's longitude flipped (x, in its own frame,
 *     BEFORE the displacement, so the surface's shape does not change at the flip, only what is
 *     pinned to it), every world position scaled by the sphere's radius, and points sized by depth;
 *   - `uEye`: the orb's limb and Fresnel rim are measured from where the eye really is;
 *   - `uInside` blends the depth cue from "the far side is dim" to `vHead`, a headlamp down the view
 *     axis, so inside the wall being looked at is the bright one;
 *   - light fades over the last stretch before the near plane, so nothing pops as the eye passes
 *     through the surface.
 * The sight-line test (`seen`) keeps the old eye: it is used only by the moons, and they have faded
 * out before the eye has moved far (workbench-camera.ts `orbitFade`).
 */
const ORB_EYE_LITERAL = `vec3(0.0, 0.0, ${ORB_EYE_Z.toFixed(7)})`;
/** `ORB_GLSL` with the eye as a uniform, in the unit sphere's own scale. */
export const ORB_GLSL_CAM = `
uniform vec3 uEye;
uniform vec4 uCam;
${ORB_GLSL.split(ORB_EYE_LITERAL).join('(uEye / uCam.y)')}`;

const VERTEX_CAM = `#version 300 es
precision highp float;
precision highp int;
in vec3 aPos;
in float aWeight;
uniform mat3 uRot;
uniform mat4 uViewProj;
uniform float uBands[8];
uniform float uRms;
uniform float uDistort;
uniform float uPointSize;
uniform float uSpread;
uniform vec3 uOffset;
uniform float uZScale;
uniform float uOcclude;
uniform float uLit;
uniform float uGlobeR;
out float vI;
out float vZ;
out float vVis;
out vec3 vN;
out float vRim;
out float vHead;
${SEEN}
${GLSL_SIMPLEX3}
${ORB_GLSL_CAM}
void main() {
  vec3 p = aPos;
  vN = vec3(0.0, 0.0, 1.0);
  vRim = 0.0;
  if (uDistort > 0.5) {
    // The inside's longitude flip, in the body's own frame, before anything else reads the position.
    p.x *= uCam.x;
    vec3 q = p;
    float lat = asin(clamp(q.y, -1.0, 1.0));
    float bandF = (abs(lat) / 1.5707963) * 8.0;
    int b0 = int(clamp(floor(bandF), 0.0, 7.0));
    int b1 = int(clamp(floor(bandF) + 1.0, 0.0, 7.0));
    float h = mix(uBands[b0], uBands[b1], fract(bandF));
    vec3 nv = uRot * q;
    p = q * (1.0 + orbDisplace(q, nv));
    p.xz *= 1.0 + 0.24 * h;
    p.y *= 1.0 + 0.16 * uRms;
    vN = nv;
    vRim = 1.0;
  } else {
    p *= uSpread;
  }
  vec3 r = uRot * p;
  vec3 v = (r + uOffset) * uCam.y;
  vec4 clip = uViewProj * vec4(v, 1.0);
  gl_Position = clip;
  gl_PointSize = min(uPointSize * uCam.w / max(clip.w, uCam.z), uPointSize * 3.0);
  vI = aWeight * smoothstep(uCam.z, uCam.z * 6.0, clip.w);
  vZ = r.z * uZScale;
  vec3 toP = normalize(v - uEye);
  vHead = 0.45 + 0.55 * smoothstep(0.2, 0.95, -toP.z);
  float vis = uOcclude > 0.5 ? seen(r + uOffset, uGlobeR) : 1.0;
  if (uLit > 0.5) vis *= 0.4 + 0.9 * max(dot(normalize(uRot * aPos), KEY), 0.0);
  vVis = vis;
}`;

// highp throughout: `uEye` and `uCam` are read by both stages, and a uniform's precision must agree across them.
const FRAGMENT_CAM = `#version 300 es
precision highp float;
in float vI;
in float vZ;
in float vVis;
in vec3 vN;
in float vRim;
in float vHead;
uniform float uGlobal;
uniform float uIsPoint;
uniform vec3 uTint;
uniform vec2 uOrbRim;
uniform float uInside;
uniform vec3 uEye;
uniform vec4 uCam;
out vec4 o;
void main() {
  if (uIsPoint > 0.5) {
    vec2 d = gl_PointCoord - 0.5;
    if (dot(d, d) > 0.25) discard;
  }
  float depth = mix(0.35 + 0.65 * (vZ * 0.5 + 0.5), vHead, uInside);
  float i = vI * depth * uGlobal * vVis;
  if (vRim > 0.5 && uOrbRim.x > 0.0) {
    vec3 n = normalize(vN);
    vec3 e = normalize(uEye / uCam.y - n);
    float limb = clamp(1.0 - abs(dot(n, e)), 0.0, 1.0);
    i *= 1.0 + uOrbRim.x * pow(limb, uOrbRim.y) * (1.0 - uInside);
  }
  o = vec4(uTint * i, i);
}`;

/** Trails and tendrils: already in clip space, with an intensity and a position across the ribbon (0 on its spine). */
const LIGHT_VERTEX = `#version 300 es
precision highp float;
in vec4 aV;
out float vI;
out float vE;
flat out int vInk;
void main() {
  vI = aV.z;
  // INKS (2026-12-05, docs/14 § Islands and inks): the position across carries the ink, 4 a step (0: none).
  float ink = floor((aV.w + 2.0) / 4.0);
  vE = aV.w - ink * 4.0;
  vInk = int(ink);
  gl_Position = vec4(aV.xy, 0.0, 1.0);
}`;

const LIGHT_FRAGMENT = `#version 300 es
precision mediump float;
in float vI;
in float vE;
flat in int vInk;
out vec4 o;
void main() {
  float f = 1.0 - abs(vE);
  float i = vI * f * f;
  // An inked trail: the light is in red as ever, and green and blue fall short of it by the ink's
  // angle (workbench-orbits.ts INK_STEP a step): post.ts reads the ink back from how far, and which way.
  if (vInk > 0) {
    float a = float(vInk - 1) * ${INK_STEP.toFixed(7)};
    o = vec4(i, i * (1.0 - cos(a)), i * (1.0 - sin(a)), i);
    return;
  }
  o = vec4(i, i, i, i);
}`;

/** A moon's glass: the shaded disc post.ts gives the globe, the same formula, into the intensity. */
const DISC_VERTEX = `#version 300 es
precision highp float;
in vec2 aPos;
uniform vec2 uCentre;
uniform vec2 uHalf;
out vec2 vD;
void main() {
  vD = aPos;
  gl_Position = vec4(uCentre + aPos * uHalf, 0.0, 1.0);
}`;

const DISC_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vD;
uniform float uDisc;
uniform vec3 uMoon;
uniform float uR;
uniform float uNear;
uniform float uGlobeR;
out vec4 o;
${SEEN}
void main() {
  float d2 = dot(vD, vD);
  if (d2 > 1.0) discard;
  float nz = sqrt(1.0 - d2);
  float lit = clamp(0.3 + 0.7 * (-0.45 * vD.x + 0.5 * vD.y + 0.55 * nz), 0.0, 1.0);
  // The rim brightens as the moon comes round to the near side.
  float rim = d2 > 0.8 ? 0.2 + 0.55 * uNear : 0.0;
  float i = (lit + rim) * uDisc * seen(uMoon + vec3(vD, nz) * uR, uGlobeR);
  o = vec4(i, i, i, i);
}`;

const GLOBE_UNIFORMS = [
  'uRot', 'uScale', 'uAspect', 'uBands', 'uRms', 'uDistort', 'uPointSize', 'uSpread', 'uGlobal', 'uIsPoint', 'uTint', 'uOffset', 'uZScale',
  'uOcclude', 'uLit', 'uGlobeR', 'uOrbA', 'uOrbB', 'uOrbRim'
] as const;
const DISC_UNIFORMS = ['uCentre', 'uHalf', 'uDisc', 'uMoon', 'uR', 'uNear', 'uGlobeR'] as const;
/** The camera's program: the globe's uniforms without the fixed projection's two, and the camera's five. */
const GLOBE_CAM_UNIFORMS = [
  'uRot', 'uBands', 'uRms', 'uDistort', 'uPointSize', 'uSpread', 'uGlobal', 'uIsPoint', 'uTint', 'uOffset', 'uZScale',
  'uOcclude', 'uLit', 'uGlobeR', 'uOrbA', 'uOrbB', 'uOrbRim', 'uViewProj', 'uEye', 'uCam', 'uInside'
] as const;

/**
 * Every program this file compiles, with the attributes and uniforms `Globe` looks up: exported so
 * test/hologram-globe.test.ts can hold the sources to what the code sets (a test has no WebGL).
 */
export const GLOBE_PROGRAMS = {
  globe: { vertex: VERTEX, fragment: FRAGMENT, attribs: ['aPos', 'aWeight'], uniforms: GLOBE_UNIFORMS },
  globeCam: { vertex: VERTEX_CAM, fragment: FRAGMENT_CAM, attribs: ['aPos', 'aWeight'], uniforms: GLOBE_CAM_UNIFORMS },
  light: { vertex: LIGHT_VERTEX, fragment: LIGHT_FRAGMENT, attribs: ['aV'], uniforms: [] as readonly string[] },
  disc: { vertex: DISC_VERTEX, fragment: DISC_FRAGMENT, attribs: ['aPos'], uniforms: DISC_UNIFORMS }
} as const;

/** Grid geometry: lines (pairs of xyz+weight) and intersection points. */
export function gridGeometry(stepDeg = GRID_STEP_DEG): { lines: Float32Array; points: Float32Array } {
  const lines: number[] = [];
  const points: number[] = [];
  const push = (arr: number[], x: number, y: number, z: number, w: number): void => { arr.push(x, y, z, w); };
  const toRad = Math.PI / 180;
  // Latitude circles, poles excluded.
  for (let lat = -90 + stepDeg; lat < 90; lat += stepDeg) {
    const la = lat * toRad;
    const y = Math.sin(la);
    const r = Math.cos(la);
    const weight = lat === 0 ? 0.62 : 0.42;
    for (let s = 0; s < SEGMENTS; s++) {
      const a0 = (s / SEGMENTS) * Math.PI * 2;
      const a1 = ((s + 1) / SEGMENTS) * Math.PI * 2;
      push(lines, r * Math.sin(a0), y, r * Math.cos(a0), weight);
      push(lines, r * Math.sin(a1), y, r * Math.cos(a1), weight);
    }
  }
  // Meridians: full circles through both poles, every `stepDeg` of longitude over a half turn.
  for (let lon = 0; lon < 180; lon += stepDeg) {
    const lo = lon * toRad;
    const weight = lon === 0 || lon === 90 ? 0.55 : 0.4;
    for (let s = 0; s < SEGMENTS; s++) {
      const a0 = (s / SEGMENTS) * Math.PI * 2;
      const a1 = ((s + 1) / SEGMENTS) * Math.PI * 2;
      const p0: [number, number, number] = [Math.cos(a0) * Math.sin(lo), Math.sin(a0), Math.cos(a0) * Math.cos(lo)];
      const p1: [number, number, number] = [Math.cos(a1) * Math.sin(lo), Math.sin(a1), Math.cos(a1) * Math.cos(lo)];
      push(lines, p0[0], p0[1], p0[2], weight);
      push(lines, p1[0], p1[1], p1[2], weight);
    }
  }
  for (let lat = -90 + stepDeg; lat < 90; lat += stepDeg) {
    for (let lon = 0; lon < 360; lon += stepDeg) {
      const la = lat * toRad;
      const lo = lon * toRad;
      push(points, Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo), 0.75);
    }
  }
  return { lines: new Float32Array(lines), points: new Float32Array(points) };
}

/** The orb's state for `distortSurface`: this frame's drive and the turned orientation (body → view). */
export interface OrbSurface {
  drive: Readonly<OrbDrive>;
  rot: Mat3;
}

/** Scratch for the point in view space (no allocation per call). */
const orbView: Vec3 = [0, 0, 0];

/**
 * The same deformation the vertex shader applies, on the CPU: where a pin really is. `p` is a point
 * of the unit sphere; with `orb`, the orb's displacement moves it along its normal first, then the
 * bands push its latitude, exactly as in the shader.
 */
export function distortSurface(p: Readonly<Vec3>, bands: readonly number[], rms: number, orb?: OrbSurface | null): Vec3 {
  const lat = Math.asin(Math.max(-1, Math.min(1, p[1])));
  const bandF = (Math.abs(lat) / (Math.PI / 2)) * 8;
  const b0 = Math.min(7, Math.max(0, Math.floor(bandF)));
  const b1 = Math.min(7, Math.max(0, Math.floor(bandF) + 1));
  const f = bandF - Math.floor(bandF);
  const h = (bands[b0] ?? 0) * (1 - f) + (bands[b1] ?? 0) * f;
  const sx = 1 + 0.24 * h;
  let k = 1;
  if (orb) {
    const m = orb.rot;
    orbView[0] = m[0]! * p[0] + m[3]! * p[1] + m[6]! * p[2];
    orbView[1] = m[1]! * p[0] + m[4]! * p[1] + m[7]! * p[2];
    orbView[2] = m[2]! * p[0] + m[5]! * p[1] + m[8]! * p[2];
    k = 1 + orbDisplacement(p, orbView, orb.drive);
  }
  return [p[0] * k * sx, p[1] * k * (1 + 0.16 * rms), p[2] * k * sx];
}

/* ────────────────────────── facing: the globe turns to a pin ────────────────────────── */

export const TURN_MS = 600;
/** Back to the idle spin: the pole rights itself and the spin eases in. */
export const RELEASE_MS = 1100;
/** A turn smaller than this is no turn. */
const MIN_TURN_RAD = 0.01;

/** Where a focused pin is brought: straight at the viewer. */
export const FACE_FRONT: Readonly<Vec3> = [0, 0, 1];
/** The same from inside the globe (docs/14): the middle of the wall the eye is looking at. */
export const FACE_INSIDE: Readonly<Vec3> = [0, 0, -1];
/** Where a focused item's moon is brought: in front of the globe's lower left, clear of the centre panel. */
export const MOON_FRONT: Readonly<Vec3> = norm3([-0.55, -0.36, 0.75]);

export interface FaceTarget {
  /** The direction to bring round, in the body's own frame (a pin's unit vector, a moon's centre). */
  dir: Readonly<Vec3>;
  /** Where it should end up, in view space (unit). */
  front: Readonly<Vec3>;
}

function reject(v: Readonly<Vec3>, n: Readonly<Vec3>): Vec3 {
  const d = dot3(v, n);
  return [v[0] - n[0] * d, v[1] - n[1] * d, v[2] - n[2] * d];
}

/**
 * The orientation that brings `target.dir` onto `target.front` from `cur` by the shortest arc,
 * then rolled about the front so the pole leans the way it does at rest (`idle`): a map is read
 * north up, and a pin-to-pin journey never leaves the globe on its side.
 */
export function faceOrientation(cur: Readonly<Quat>, target: FaceTarget, idle: Readonly<Quat>): Quat {
  const f = target.front;
  const p = norm3(quatRotate(cur, target.dir));
  let q = quatMul(quatBetween(p, f), cur);
  const want = reject(quatRotate(idle, AXIS_Y), f);
  const have = reject(quatRotate(q, AXIS_Y), f);
  if (len3(want) > 1e-3 && len3(have) > 1e-3) {
    const roll = Math.atan2(dot3(f, cross3(have, want)), dot3(have, want));
    q = quatMul(quatAxisAngle(f, roll), q);
  }
  return quatNormalize(q);
}

/**
 * One body's orientation: the idle spin it is given each frame, or a turn to face a target, held,
 * then released back into the spin. Time-based, so calling `update` twice in a frame is harmless.
 */
export class Facing {
  private mode: 'idle' | 'turn' | 'held' | 'release' = 'idle';
  private from: Quat = [0, 0, 0, 1];
  private to: Quat = [0, 0, 0, 1];
  private start = 0;
  private dur = 0;
  /** The spin about the body's own pole added to the idle orientation after a release. */
  private offset = 0;
  private pending: { target: FaceTarget | null } | null = null;
  private current: Quat | null = null;
  /** When the current turn (or release) ends, ms; known from the first `update` after a request. */
  doneAt = 0;

  /** Turn to face `target`, or (null) go back to the idle spin. Takes effect at the next `update`. */
  request(target: FaceTarget | null, now: number): void {
    this.pending = { target };
    // Until the next update says otherwise, assume a whole turn.
    this.doneAt = now + (target ? TURN_MS : 0);
  }

  get state(): 'idle' | 'turn' | 'held' | 'release' { return this.mode; }

  update(idle: Readonly<Quat>, now: number, reduced: boolean): Quat {
    const rest = (): Quat => quatMul(idle, quatAxisAngle(AXIS_Y, this.offset));
    if (this.pending) {
      const { target } = this.pending;
      this.pending = null;
      const cur = this.current ?? rest();
      if (target) {
        this.from = cur;
        this.to = faceOrientation(cur, target, idle);
        this.dur = reduced || quatAngle(cur, this.to) < MIN_TURN_RAD ? 0 : TURN_MS;
        this.start = now;
        this.mode = 'turn';
      } else if (this.mode !== 'idle') {
        this.from = cur;
        // Rejoin the spin at the longitude it already shows: only the pole swings back.
        this.offset = twistAngle(quatMul(quatConj(idle), cur), AXIS_Y);
        this.dur = reduced ? 0 : RELEASE_MS;
        this.start = now;
        this.mode = 'release';
      }
      this.doneAt = this.start + this.dur;
    }
    let out: Quat;
    if (this.mode === 'turn') {
      const s = this.dur > 0 ? (now - this.start) / this.dur : 1;
      if (s >= 1) { this.mode = 'held'; out = this.to; } else out = quatSlerp(this.from, this.to, easeInOutCubic(s));
    } else if (this.mode === 'held') {
      out = this.to;
    } else if (this.mode === 'release') {
      const s = this.dur > 0 ? (now - this.start) / this.dur : 1;
      if (s >= 1) { this.mode = 'idle'; out = rest(); } else out = quatSlerp(this.from, rest(), easeInOutCubic(s));
    } else {
      out = rest();
    }
    this.current = out;
    return out;
  }
}

/* ────────────────────────── the moons ────────────────────────── */

export interface MoonSpec {
  id: MoonId;
  /** Orbit radius, in globe radii. */
  distance: number;
  /** The moon's own radius, in globe radii. */
  radius: number;
  /** Orbit inclination (about x) and the turn of its ascending node (about y), radians. */
  incl: number;
  node: number;
  /** Orbit speed, radians per ms, and where it starts. */
  speed: number;
  phase: number;
  /** Its own spin, radians per ms, about a pole tilted by `tilt`. */
  spin: number;
  tilt: number;
}

/**
 * Slow (a lap takes about a minute or more), each on its own inclination, a tenth or so of the globe.
 * Out past the icons' belt (William, 2026-11-11: "farther out"), as far as the square window allows:
 * the globe is 0.58 of the half-side, so a moon near 1.5 radii with its perspective swell still fits
 * (`moonExtent`, tested). The steepest orbit is the closest, because it reaches lowest.
 */
export const MOON_SPECS: readonly MoonSpec[] = [
  { id: 'media', distance: 1.48, radius: 0.12, incl: 0.32, node: 0.4, speed: 0.000105, phase: 0.6, spin: 0.0003, tilt: 0.3 },
  { id: 'stream', distance: 1.46, radius: 0.11, incl: -0.62, node: 2.1, speed: -0.00012, phase: 2.4, spin: -0.00024, tilt: -0.25 },
  { id: 'downloads', distance: 1.42, radius: 0.1, incl: 0.95, node: 3.9, speed: 0.000085, phase: 4.1, spin: 0.00028, tilt: 0.4 },
  { id: 'build', distance: 1.47, radius: 0.11, incl: -0.18, node: 5.2, speed: 0.0001, phase: 5.4, spin: 0.00022, tilt: -0.15 }
];

/**
 * The furthest a moon's disc reaches from the centre on screen, in globe radii, over any point of
 * any orbit plane: a sphere of `distance` seen with the projection's perspective, plus the moon.
 */
export function moonExtent(spec: Pick<MoonSpec, 'distance' | 'radius'>): number {
  let best = 0;
  for (let a = 0; a <= Math.PI / 2; a += Math.PI / 360) {
    const z = spec.distance * Math.sin(a);
    const k = 1 / (1 - z * DEPTH);
    best = Math.max(best, (spec.distance * Math.cos(a) + spec.radius) * k);
  }
  return best;
}

/** The moon an item names, when the renderer knows it; anything else is the globe. */
export function moonSpec(id: string | undefined | null): MoonSpec | undefined {
  return id ? MOON_SPECS.find((m) => m.id === id) : undefined;
}

const MOON_RESUME_MS = 800;

/** What a body on an orbit needs: a moon's numbers without the id (the link's body holds no files; link-globe.ts). */
export type BodySpec = Omit<MoonSpec, 'id'>;

export class MoonBody<S extends BodySpec = MoonSpec> {
  /** The orbit's plane in the globe's body frame. */
  readonly plane: Mat3;
  /** Where it is on its orbit, radians: integrated, because it stops while its item is focused. */
  phase: number;
  readonly bornPhase: number;
  private gain = 1;
  readonly facing = new Facing();
  /** View-space centre and orientation, this frame. */
  centre: Vec3 = [0, 0, 0];
  orient: Quat = [0, 0, 0, 1];
  readonly mat: Mat3 = new Float32Array(9);
  /** 0..1, eased: how much this moon holds the focus (it brightens). */
  lit = 0;

  constructor(readonly spec: S) {
    this.plane = mul3(rotationY(spec.node), rotationX(spec.incl));
    this.phase = spec.phase;
    this.bornPhase = spec.phase;
  }

  /** The centre in the globe's body frame at `phase`. */
  bodyCentre(phase = this.phase): Vec3 {
    const d = this.spec.distance;
    return apply3(this.plane, [Math.cos(phase) * d, 0, Math.sin(phase) * d]);
  }

  update(globe: Readonly<Quat>, now: number, dt: number, reduced: boolean, focused: boolean): void {
    // It stops at once when its item is focused (it is barely moving), and eases back in after.
    this.gain = focused ? 0 : Math.min(1, this.gain + dt / MOON_RESUME_MS);
    this.phase += this.spec.speed * dt * this.gain;
    this.centre = quatRotate(globe, this.bodyCentre());
    const spin = quatMul(quatAxisAngle(AXIS_X, this.spec.tilt), quatAxisAngle(AXIS_Y, this.spec.spin * now));
    this.orient = this.facing.update(quatMul(globe, spin), now, reduced);
    mat3FromQuat(this.orient, this.mat);
    this.lit += ((focused ? 1 : 0) - this.lit) * Math.min(1, dt / 250);
  }
}

/* ────────────────────────── light: trails and tendrils ────────────────────────── */

/** A growable list of light vertices: clip x, y, intensity, position across a ribbon (-1..1). */
export class LightWriter {
  data: Float32Array;
  n = 0;
  constructor(vertices = 4096) { this.data = new Float32Array(vertices * 4); }
  reset(): void { this.n = 0; }
  push(x: number, y: number, i: number, e: number): void {
    if (this.n + 4 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    d[this.n++] = x; d[this.n++] = y; d[this.n++] = i; d[this.n++] = e;
  }
  get vertices(): number { return this.n / 4; }
  view(): Float32Array { return this.data.subarray(0, this.n); }
}

/** What the light writers need to project a view-space point onto the canvas. */
export interface Projection {
  scale: number;
  aspect: number;
  /** Device pixels. */
  width: number;
  height: number;
  /**
   * The Workbench's camera for this frame (docs/14), or absent for the fixed projection the
   * hologram has always had. With one, `scale` and DEPTH are not used: the point goes through its
   * view and projection matrix.
   */
  cam?: CameraPose | null;
}

/** Scratch for a point through the camera: ndc x, ndc y, w. */
const camPoint = new Float64Array(3);

/** How much of something behind the globe still shows through the glass. */
export const BEHIND_GHOST = 0.14;
const EYE_Z = 1 / DEPTH;

/**
 * The globe hides what passes behind it: 1 for a view-space point in front of or beside a globe of
 * radius `R`, down to BEHIND_GHOST when the sight line from the eye (1 / DEPTH along +z, where the
 * projection's perspective puts it) meets the globe first, soft across the limb. The shaders run
 * the same test (`SEEN`).
 */
export function globeOcclusion(x: number, y: number, z: number, R = 1): number {
  const dz = z - EYE_Z;
  const dd = Math.max(x * x + y * y + dz * dz, 1e-6);
  const t0 = -(EYE_Z * dz) / dd;
  if (t0 >= 1) return 1;
  const cz = EYE_Z + dz * t0;
  const dist = Math.sqrt(x * t0 * x * t0 + y * t0 * y * t0 + cz * cz);
  const h = Math.sqrt(Math.max(R * R - dist * dist, 0) / dd);
  if (t0 - h >= 1) return 1;
  const lo = R * 0.9;
  const hi = R * 1.03;
  const u = Math.min(1, Math.max(0, (dist - lo) / (hi - lo)));
  return BEHIND_GHOST + (1 - BEHIND_GHOST) * u * u * (3 - 2 * u);
}

/** 0 on the far side of the system, 1 on the near side, by view z. */
export function nearness(z: number, reach = 1.5): number {
  return Math.min(1, Math.max(0, (z / reach) * 0.5 + 0.5));
}

/** A trail is whole for the last 270° travelled, then fades from the tail over 50°. */
export const TRAIL_DEG = 270;
export const TRAIL_FADE_DEG = 50;
const DEG = Math.PI / 180;
/** The trail starts this far behind its item, so it never touches the icon. */
const TRAIL_GAP = 7 * DEG;
/**
 * Trail intensity on the near side (William, 2026-11-11: "barely visible", so more than twice the
 * first cut): about a grid line's, under an icon's full colour. The far side drops to a third.
 */
export const ITEM_TRAIL_I = 0.46;
export const MOON_TRAIL_I = 0.42;
/** Trail half-width in device pixels at a 480 px canvas: far side, near side. */
export const TRAIL_W_FAR = 0.6;
export const TRAIL_W_NEAR = 1.6;

/**
 * How much of a dash is left that its item passed `age` radians ago: whole to 270°, then fading to
 * nothing over 50°. Reduced motion keeps the trail and drops the fade: a clean cut at 270°.
 */
export function trailAlpha(age: number, reduced: boolean, whole = TRAIL_DEG * DEG): number {
  if (age < 0) return 0;
  if (age <= whole) return 1;
  if (reduced) return 0;
  return Math.max(0, 1 - (age - whole) / fadeFor(whole));
}

/** A trail fades over 50° when it is whole for 270°, and over as much less as it is shorter. */
export function fadeFor(whole: number): number {
  return TRAIL_FADE_DEG * DEG * Math.min(1, whole / (TRAIL_DEG * DEG));
}

/**
 * A moon's TRACK (2026-12-05, docs/14 § Islands and inks): a planet's trail is its whole lap, all
 * the way round to the gap either side of it, whole from the start, never fading. As `whole` it
 * makes `trailDashes` draw the track.
 */
export const MOON_TRACK = 2 * Math.PI;

/** Dash spacing for an orbit of `radius`: about the same length on screen whatever the orbit's size. */
export function dashStep(radius: number): number {
  return Math.min(22 * DEG, Math.max(6 * DEG, 0.16 / Math.max(radius, 1e-3)));
}

/**
 * The dashes of a trail: the orbit's angle now and when the trail began (`aBorn`, its birth or its
 * return to orbit), so a fresh item shows a short arc that grows. Dashes sit at fixed angles of the
 * orbit itself, so they never crawl; each is half a step long. Calls `emit(a0, a1, alpha)`.
 */
export function trailDashes(
  aNow: number, aBorn: number, step: number, reduced: boolean, emit: (a0: number, a1: number, alpha: number) => void, whole = TRAIL_DEG * DEG
): number {
  const dir = aNow >= aBorn ? 1 : -1;
  const travelled = Math.abs(aNow - aBorn);
  // A track (`MOON_TRACK`): the whole lap less the gap at each end, however far it has come.
  const track = whole >= MOON_TRACK;
  const span = track ? MOON_TRACK - TRAIL_GAP : Math.min(travelled, whole + (reduced ? 0 : fadeFor(whole)));
  if (span <= TRAIL_GAP) return 0;
  const lo = dir > 0 ? aNow - span : aNow + TRAIL_GAP;
  const hi = dir > 0 ? aNow - TRAIL_GAP : aNow + span;
  let n = 0;
  for (let k = Math.floor(lo / step); k * step <= hi; k++) {
    const a0 = Math.max(lo, k * step);
    const a1 = Math.min(hi, k * step + step * 0.5);
    if (a1 <= a0) continue;
    const alpha = track ? 1 : trailAlpha(Math.abs(aNow - (a0 + a1) / 2), reduced, whole);
    if (alpha <= 0.01) continue;
    emit(a0, a1, alpha);
    n++;
  }
  return n;
}

/** How much brighter the near side of a tendril is than the far side (as the grid). */
function depthOf(z: number): number {
  return 0.35 + 0.65 * nearness(z, 1.6);
}

/** Scratch for one dash's two ends: clip x, y, intensity, half-width in pixels (5 floats an end). */
const dashEnds = new Float64Array(10);

/**
 * A trail around an orbit into `out` as TRIANGLES, one quad a dash: the orbit is `m * (cos a ·
 * radius, 0, sin a · radius · squash) + offset`, the same ellipse wisps.ts's `orbitAt` rides (`m` =
 * the view rotation times the orbit's tilt; `radius` already spread). Near dashes are brighter and
 * wider, far ones dimmer and thinner, and a dash behind the globe is hidden by it (`globeR`, the
 * globe's radius in these units). `fade` scales the whole trail. Returns the dashes written.
 * `whole`: how much of the lap it is whole for (270°; a satellite's by how many there are,
 * workbench-orbits.ts `satelliteTrail`; a moon's `MOON_TRACK`). `ink`: 0 the blues, or 1 + a trail ink.
 */
export function pushTrail(
  out: LightWriter, proj: Projection, m: Mat3, offset: Readonly<Vec3>, radius: number, squash: number,
  aNow: number, aBorn: number, reduced: boolean, intensity: number, globeR = 1, fade = 1, whole = TRAIL_DEG * DEG, ink = 0
): number {
  const inked = ink > 0 ? 4 * Math.round(ink) : 0;
  if (fade <= 0.01) return 0;
  const step = dashStep(radius);
  const aspect = Math.max(proj.aspect, 1e-6);
  const pxScale = Math.max(1, proj.height / 480);
  const toClipX = 2 / Math.max(1, proj.width);
  const toClipY = 2 / Math.max(1, proj.height);
  const end = (a: number, i: number, o: number): void => {
    const lx = Math.cos(a) * radius;
    const lz = Math.sin(a) * radius * squash;
    const x = m[0]! * lx + m[6]! * lz + offset[0];
    const y = m[1]! * lx + m[7]! * lz + offset[1];
    const z = m[2]! * lx + m[8]! * lz + offset[2];
    const near = nearness(z);
    let seenBy = 1;
    if (proj.cam) {
      // Nearer than the camera's near plane: not drawn (its light is 0).
      seenBy = projectPoint(proj.cam, x, y, z, camPoint) ? 1 : 0;
      dashEnds[o] = camPoint[0]!;
      dashEnds[o + 1] = camPoint[1]!;
    } else {
      const k = 1 / (1 - z * DEPTH);
      dashEnds[o] = (x * k * proj.scale) / aspect;
      dashEnds[o + 1] = y * k * proj.scale;
    }
    dashEnds[o + 2] = i * (0.32 + 0.68 * near) * globeOcclusion(x, y, z, globeR) * seenBy;
    dashEnds[o + 3] = (TRAIL_W_FAR + (TRAIL_W_NEAR - TRAIL_W_FAR) * near) * pxScale;
  };
  return trailDashes(aNow, aBorn, step, reduced, (a0, a1, alpha) => {
    const i = intensity * alpha * fade;
    end(a0, i, 0);
    end(a1, i, 5);
    // The dash's normal, in pixels, then back to clip units.
    const tx = (dashEnds[5]! - dashEnds[0]!) / toClipX;
    const ty = (dashEnds[6]! - dashEnds[1]!) / toClipY;
    const l = Math.hypot(tx, ty) || 1;
    const nx = -ty / l;
    const ny = tx / l;
    const v = (o: number, side: number): void => {
      const w = dashEnds[o + 3]!;
      out.push(dashEnds[o]! + nx * w * side * toClipX, dashEnds[o + 1]! + ny * w * side * toClipY, dashEnds[o + 2]!, side * 0.6 + inked);
    };
    v(0, -1); v(0, 1); v(5, -1);
    v(0, 1); v(5, 1); v(5, -1);
  }, whole);
}

/**
 * A point `e` (0..1) of the way from `a` to `b`, swung round the origin rather than through it: the
 * direction turns the short way, the distance goes from |a| to |b| with a lift in the middle, so an
 * icon pulled in from the far side comes round the limb instead of through the globe.
 */
export function swingPoint(a: Readonly<Vec3>, b: Readonly<Vec3>, e: number, lift = 0.18): Vec3 {
  const ra = len3(a);
  const rb = len3(b);
  if (ra < 1e-6 || rb < 1e-6) return [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
  const da: Vec3 = [a[0] / ra, a[1] / ra, a[2] / ra];
  const db: Vec3 = [b[0] / rb, b[1] / rb, b[2] / rb];
  const angle = Math.acos(Math.max(-1, Math.min(1, dot3(da, db))));
  let axis = cross3(da, db);
  if (len3(axis) < 1e-6) axis = cross3(da, Math.abs(da[0]) < 0.9 ? AXIS_X : AXIS_Y);
  const dir = quatRotate(quatAxisAngle(norm3(axis), angle * e), da);
  const r = ra + (rb - ra) * e + lift * Math.sin(Math.PI * e) * Math.min(1, angle / 1.5);
  return [dir[0] * r, dir[1] * r, dir[2] * r];
}

export const TENDRIL_SEGMENTS = 36;

/**
 * A tendril's spine, `TENDRIL_SEGMENTS + 1` view-space points from `root` (on the surface of a
 * sphere about `centre`) to `tip`. It leaves the surface along the normal and swings round the
 * sphere rather than through it; `wobble` (0..1) bends it with slow noise at time `t` (pass a fixed
 * `t` for a still one). Written into `out` (3 floats a point), which is returned.
 */
export function tendrilSpine(root: Readonly<Vec3>, tip: Readonly<Vec3>, centre: Readonly<Vec3>, t: number, seed: number, wobble: number, out = new Float32Array((TENDRIL_SEGMENTS + 1) * 3)): Float32Array {
  const rv: Vec3 = [root[0] - centre[0], root[1] - centre[1], root[2] - centre[2]];
  const tv: Vec3 = [tip[0] - centre[0], tip[1] - centre[1], tip[2] - centre[2]];
  const r0 = len3(rv);
  const r1 = len3(tv);
  const a = norm3(rv);
  const b = r1 > 1e-6 ? norm3(tv) : a;
  const angle = Math.acos(Math.max(-1, Math.min(1, dot3(a, b))));
  let axis = cross3(a, b);
  if (len3(axis) < 1e-5) axis = cross3(a, Math.abs(a[0]) < 0.9 ? AXIS_X : AXIS_Y);
  axis = norm3(axis);
  const lift = r0 * 0.32 * Math.min(1, angle / 1.2);
  const span = Math.max(0.08, len3([tip[0] - root[0], tip[1] - root[1], tip[2] - root[2]]));
  const amp = wobble * Math.min(0.06, span * 0.08);
  // `a` turned about `axis` (perpendicular to it): a·cos + (axis × a)·sin.
  const ax = cross3(axis, a);
  for (let s = 0; s <= TENDRIL_SEGMENTS; s++) {
    const u = s / TENDRIL_SEGMENTS;
    // The angle lags the radius at first, so the tendril rises off the surface before it bends.
    const turn = angle * Math.pow(u, 1.6);
    const c = Math.cos(turn);
    const sn = Math.sin(turn);
    const dir: Vec3 = [a[0] * c + ax[0] * sn, a[1] * c + ax[1] * sn, a[2] * c + ax[2] * sn];
    const rad = r0 + (r1 - r0) * u + lift * Math.sin(Math.PI * u);
    let x = centre[0] + dir[0] * rad;
    let y = centre[1] + dir[1] * rad;
    let z = centre[2] + dir[2] * rad;
    if (amp > 0) {
      const env = Math.sin(Math.PI * u);
      const w1 = Math.sin(u * 7.3 + t * 0.0041 + seed) * amp * env;
      const w2 = Math.sin(u * 11.1 - t * 0.0057 + seed * 1.7) * amp * 0.6 * env;
      const n2 = cross3(dir, axis);
      x += axis[0] * w1 + n2[0] * w2;
      y += axis[1] * w1 + n2[1] * w2;
      z += axis[2] * w1 + n2[2] * w2;
    }
    out[s * 3] = x; out[s * 3 + 1] = y; out[s * 3 + 2] = z;
  }
  return out;
}

export interface RibbonStyle {
  /** Intensity at the root and at the tip. */
  i0: number;
  i1: number;
  /** Half-width in device pixels at the root and the tip (at a 480 px canvas; scaled with it). */
  w0: number;
  w1: number;
  /** A brighter band at this position along the tendril (0 root .. 1 tip), or < 0 for none. */
  pulse: number;
  /** The globe's radius in these units, for hiding what passes behind it (default 1). */
  globeR?: number;
  /**
   * [orbit layer, 2026-11-30] The light of a point of the spine by where it is, in place of the far
   * side's dimming and the sight-line test from the fixed eye: the Workbench's orbit layer draws its
   * tendrils through a camera that may be inside the sphere. Left out, the ribbon is as it was.
   */
  shade?: (x: number, y: number, z: number) => number;
}

/**
 * The spine as a ribbon of TRIANGLES into `out`, drawn from the root to `grow` (0..1) of the way to
 * the tip. Widths are in screen space so the tendril reads the same at any depth.
 */
export function pushRibbon(out: LightWriter, proj: Projection, spine: Float32Array, grow: number, style: RibbonStyle): void {
  const g = Math.min(1, Math.max(0, grow));
  if (g <= 0.002) return;
  const last = g * TENDRIL_SEGMENTS;
  const whole = Math.floor(last);
  const count = whole + (last > whole ? 2 : 1);
  const px = new Float32Array(count * 2);
  const nd = new Float32Array(count * 2);
  const inten = new Float32Array(count);
  const hw = new Float32Array(count);
  const halfW = proj.width / 2;
  const halfH = proj.height / 2;
  const pxScale = Math.max(1, proj.height / 480);
  for (let j = 0; j < count; j++) {
    let x: number, y: number, z: number, u: number;
    if (j <= whole) {
      x = spine[j * 3]!; y = spine[j * 3 + 1]!; z = spine[j * 3 + 2]!; u = j / TENDRIL_SEGMENTS;
    } else {
      const f = last - whole;
      const a = whole * 3;
      const b = Math.min(TENDRIL_SEGMENTS, whole + 1) * 3;
      x = spine[a]! + (spine[b]! - spine[a]!) * f;
      y = spine[a + 1]! + (spine[b + 1]! - spine[a + 1]!) * f;
      z = spine[a + 2]! + (spine[b + 2]! - spine[a + 2]!) * f;
      u = last / TENDRIL_SEGMENTS;
    }
    let cx: number, cy: number, seenBy = 1;
    if (proj.cam) {
      seenBy = projectPoint(proj.cam, x, y, z, camPoint) ? 1 : 0;
      cx = camPoint[0]!; cy = camPoint[1]!;
    } else {
      const k = 1 / (1 - z * DEPTH);
      cx = (x * k * proj.scale) / Math.max(proj.aspect, 1e-6);
      cy = y * k * proj.scale;
    }
    px[j * 2] = cx * halfW; px[j * 2 + 1] = cy * halfH;
    const along = u / Math.max(g, 1e-3);
    const bump = style.pulse >= 0 ? 0.45 * Math.exp(-Math.pow((u - style.pulse) / 0.09, 2)) : 0;
    // [orbit layer] `shade`, when given, stands in for the two depth terms; without it this is the line it always was.
    inten[j] = ((style.i0 + (style.i1 - style.i0) * along) + bump) * (style.shade ? style.shade(x, y, z) : depthOf(z) * globeOcclusion(x, y, z, style.globeR ?? 1)) * seenBy;
    // Taper to a point at whatever the tendril has reached.
    const taper = Math.min(1, (1 - along) * 6 + 0.25);
    hw[j] = (style.w0 + (style.w1 - style.w0) * u) * pxScale * taper;
  }
  // Normals from the neighbours, in pixels.
  for (let j = 0; j < count; j++) {
    const a = Math.max(0, j - 1);
    const b = Math.min(count - 1, j + 1);
    const tx = px[b * 2]! - px[a * 2]!;
    const ty = px[b * 2 + 1]! - px[a * 2 + 1]!;
    const l = Math.hypot(tx, ty) || 1;
    nd[j * 2] = -ty / l; nd[j * 2 + 1] = tx / l;
  }
  const vert = (j: number, side: number): void => {
    const x = px[j * 2]! + nd[j * 2]! * hw[j]! * side;
    const y = px[j * 2 + 1]! + nd[j * 2 + 1]! * hw[j]! * side;
    out.push(x / halfW, y / halfH, inten[j]!, side);
  };
  for (let j = 0; j + 1 < count; j++) {
    vert(j, -1); vert(j, 1); vert(j + 1, -1);
    vert(j, 1); vert(j + 1, 1); vert(j + 1, -1);
  }
}

/* ────────────────────────── light: the link ────────────────────────── */

/** The link's ribbon when it is unbroken: this many quads along it (a pulse is a bump a few of them wide). */
export const LINK_SEGMENTS = 24;
/** Its half-width in device pixels at a 480 px canvas (scaled with it): about a tendril's root. */
export const LINK_W = 2.4;

/** Scratch: the ribbon's two ends in view space, a quad's two ends on screen (clip x, y, light by depth), one dash. */
const linkEnds = new Float64Array(6);
const linkA = new Float64Array(3);
const linkB = new Float64Array(3);
const linkDash = new Float64Array(2);

/** The point `u` of the way along the link, through the projection: clip x, y and its light by depth into `o` (0: not to be drawn). */
function linkPoint(proj: Projection, u: number, globeR: number, o: Float64Array): void {
  const x = linkEnds[0]! + (linkEnds[3]! - linkEnds[0]!) * u;
  const y = linkEnds[1]! + (linkEnds[4]! - linkEnds[1]!) * u;
  const z = linkEnds[2]! + (linkEnds[5]! - linkEnds[2]!) * u;
  let seenBy = 1;
  if (proj.cam) {
    seenBy = projectPoint(proj.cam, x, y, z, camPoint) ? 1 : 0;
    o[0] = camPoint[0]!; o[1] = camPoint[1]!;
  } else {
    const k = 1 / (1 - z * DEPTH);
    o[0] = (x * k * proj.scale) / Math.max(proj.aspect, 1e-6);
    o[1] = y * k * proj.scale;
  }
  // The far side dimmer and what passes behind the globe hidden by it, as a tendril.
  o[2] = depthOf(z) * globeOcclusion(x, y, z, globeR) * seenBy;
}

/** One quad of the link from `u0` to `u1`, its light from `ribbonLight`. Returns the quads written (0 or 1). */
function linkQuad(out: LightWriter, proj: Projection, u0: number, u1: number, r: Readonly<LinkRibbon>, fade: number, globeR: number, nx: number, ny: number): number {
  linkPoint(proj, u0, globeR, linkA);
  linkPoint(proj, u1, globeR, linkB);
  // An end nearer than the camera's near plane has no place on screen: the quad is not drawn.
  if (linkA[2]! <= 0 || linkB[2]! <= 0) return 0;
  const i0 = ribbonLight(r, u0) * linkA[2]! * fade;
  const i1 = ribbonLight(r, u1) * linkB[2]! * fade;
  if (i0 <= 0.002 && i1 <= 0.002) return 0;
  const ax = linkA[0]!, ay = linkA[1]!, bx = linkB[0]!, by = linkB[1]!;
  out.push(ax - nx, ay - ny, i0, -1); out.push(ax + nx, ay + ny, i0, 1); out.push(bx - nx, by - ny, i1, -1);
  out.push(ax + nx, ay + ny, i0, 1); out.push(bx + nx, by + ny, i1, 1); out.push(bx - nx, by - ny, i1, -1);
  return 1;
}

/**
 * THE LINK's ribbon (2026-12-05, docs/15-LINK.md) into `out` as TRIANGLES: from the point of the
 * centre's surface that faces the other body, straight to that body's near surface (`linkSpan`), as
 * far as `r.reach` says and lit as `r` says (link-globe.ts `linkRibbon`: whole, pulsing, dashed, a
 * stub). `centre` is the other body's centre in view space, `peerRadius` its radius, `globeR` the
 * centre body's. The position across is -1..1 with no ink, so the light program writes grey and the
 * post pass dithers it into the blues like every trail. Nothing is allocated. Returns the quads written.
 */
export function pushLink(out: LightWriter, proj: Projection, centre: Readonly<Vec3>, peerRadius: number, r: Readonly<LinkRibbon>, fade = 1, globeR = 1): number {
  if (fade <= 0.01 || r.reach <= 0.002) return 0;
  if (!linkSpan(centre[0], centre[1], centre[2], peerRadius, globeR, linkEnds)) return 0;
  // A straight line in the world is one on screen: one normal for the whole ribbon, from its two ends, in pixels.
  linkPoint(proj, 0, globeR, linkA);
  linkPoint(proj, 1, globeR, linkB);
  if (linkA[2]! <= 0 || linkB[2]! <= 0) return 0;
  const halfW = Math.max(1, proj.width) / 2;
  const halfH = Math.max(1, proj.height) / 2;
  const tx = (linkB[0]! - linkA[0]!) * halfW;
  const ty = (linkB[1]! - linkA[1]!) * halfH;
  const l = Math.hypot(tx, ty);
  // Seen end on (the other body dead ahead or dead behind): there is no length to draw.
  if (l < 1e-3) return 0;
  const w = LINK_W * Math.max(1, proj.height / 480);
  const nx = ((-ty / l) * w) / halfW;
  const ny = ((tx / l) * w) / halfH;
  let quads = 0;
  if (r.dash > 0) {
    for (let k = dashCount(r) - 1; k >= 0; k--) {
      if (dashSpan(r, k, linkDash)) quads += linkQuad(out, proj, linkDash[0]!, linkDash[1]!, r, fade, globeR, nx, ny);
    }
    return quads;
  }
  const n = Math.max(1, Math.ceil(LINK_SEGMENTS * Math.min(1, r.reach)));
  // The last quad ends exactly at the reach (a rounded-up end would read as past it, and dark).
  for (let j = 0; j < n; j++) quads += linkQuad(out, proj, (r.reach * j) / n, j + 1 === n ? r.reach : (r.reach * (j + 1)) / n, r, fade, globeR, nx, ny);
  return quads;
}

/* ────────────────────────── the globe ────────────────────────── */

export interface GlobeUniforms {
  rot: Mat3;
  scale: number;
  aspect: number;
  bands: readonly number[];
  rms: number;
  /** Grid intensity multiplier: fades to 0.4 while something is at the centre. */
  gridAlpha: number;
  pointSize: number;
  /**
   * The reaction frame that drives the orb this frame (renderer.ts's `rf`). Left out, `use` reads
   * `lastReactionFrame()`, which is the same frame (the renderer steps it just before `use`); null
   * is the idle orb at rest. `useModel` ignores it.
   */
  reaction?: Readonly<OrbInput> | null;
  /**
   * The size of the target being drawn into, device pixels, when it is not the canvas (the
   * Workbench renders at an integer fraction, docs/14). Left out: the drawing buffer's.
   */
  width?: number;
  height?: number;
}

/** One frame of the world, handed to the scene layer so its trails, tendrils and icons agree with the globe. */
export interface GlobeFrame extends Projection {
  now: number;
  /** The turned orientation, body → view, and its matrix (valid for this frame). */
  quat: Quat;
  rot: Mat3;
  reduced: boolean;
  /** TRIANGLES for the intensity pass: trails and tendrils. Reset every frame; only what is written is drawn. */
  light: LightWriter;
  /** How much of the orbit is drawn: 1, and less as the Workbench's camera goes inside (docs/14). Absent is 1. */
  fade?: number;
}

export interface GlobeClient {
  frame(f: GlobeFrame): void;
}

export interface MoonPin { moon: MoonId; lat: number; lon: number; weight: number }

/** A point on a surface, with the sphere it sits on: where a tendril takes root. */
export interface SurfacePoint { point: Vec3; centre: Vec3; radius: number }

let reducedQuery: MediaQueryList | null | undefined;
/** prefers-reduced-motion, as HologramApp reads it for the renderer. */
export function prefersReducedMotion(): boolean {
  try {
    if (reducedQuery === undefined) reducedQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    return reducedQuery?.matches ?? false;
  } catch {
    return false;
  }
}

const ZERO: Readonly<Vec3> = [0, 0, 0];

/** THE LINK: the other body's light and the ribbon's reach ease to a new state over this long. */
const LINK_EASE_MS = 400;
/** The words beside the other body are shown while more than this much of the orbit is drawn (a label is whole or gone, never faint). */
const LINK_LABEL_FADE = 0.5;

export class Globe {
  /**
   * The program every globe draw uses THIS frame: `fixed` (the eye the hologram has always had) or,
   * while the Workbench's camera is set, `camera`. `use` chooses; nothing else writes it.
   */
  private program: Program;
  private readonly fixed: Program;
  /** Null when it did not compile: `cameraError` says why, and there is no inside. */
  private readonly camera: Program | null;
  readonly cameraError: string | null;
  private cam: CameraPose | null = null;
  /** The arcball's turn (docs/14), applied on top of the globe's own. `userOn` false is none at all. */
  private readonly userQuat: Quat = [0, 0, 0, 1];
  private userOn = false;
  /** The two multiplied, written in place each frame. */
  private readonly turned: Quat = [0, 0, 0, 1];
  /** The eye is inside the sphere: longitude is flipped and a focus faces the far wall. */
  private inside = false;
  private lastFocus: { lat: number; lon: number; moon?: string } | null = null;
  /** The Workbench's marks: GL_LINES on the surface, in the body's frame, drawn with the pins. */
  private readonly marks: Buffer;
  private markCount = 0;
  private readonly light: Program;
  private readonly disc: Program;
  private readonly quad: Buffer;
  private readonly lines: Buffer;
  private readonly points: Buffer;
  private readonly pins: Buffer;
  private readonly moonLines: Buffer;
  private readonly moonPoints: Buffer;
  private readonly moonLineCount: number;
  private readonly moonPointCount: number;
  private readonly moonPins: Buffer;
  private moonPinRanges = new Map<MoonId, [number, number]>();
  private readonly lightBuffer: Buffer;
  private pinCount = 0;
  /**
   * WORLD LAYER (docs/14 § The world, ./world-layer.ts): how much of the old pin dots is drawn. 1, always,
   * unless the Workbench's world is on the sphere in their place; then it falls to 0 as the world arrives.
   */
  pinGain = 1;
  private readonly lineCount: number;
  private readonly pointCount: number;

  readonly facing = new Facing();
  readonly moons: MoonBody[] = MOON_SPECS.map((s) => new MoonBody(s));
  private client: GlobeClient | null = null;
  private focusMoon: MoonId | null = null;
  private quat: Quat = [0, 0, 0, 1];
  private readonly rot: Mat3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  private readonly bands: number[] = new Array<number>(8).fill(0);
  /** The uBands upload, reused every frame. */
  private readonly bandData = new Float32Array(8);
  /** The living surface: stepped once a frame in `use`, read by the shaders and `surfaceOf`. */
  readonly orb = new Orb();
  /** The orb as `distortSurface` reads it: the same drive and rotation objects, updated in place every frame. */
  private readonly orbSurface: OrbSurface = { drive: this.orb.drive, rot: this.rot };
  private rms = 0;
  private gridAlpha = 1;
  private pointSize = 2;
  private lastNow = 0;
  private frameInfo: GlobeFrame | null = null;
  private readonly lightWriter = new LightWriter(8192);
  /**
   * [orbit layer, 2026-11-30] True while the Workbench's orbit layer (./orbit-layer.ts) is drawing:
   * it draws the moons' laps in its own hand, so `use` leaves their trails out. False (always, out of
   * Workbench mode) is the globe as it was.
   */
  orbitHandover = false;

  /*
   * THE LINK (2026-12-05, docs/15-LINK.md; every decision is packages/shared/link-globe.ts). `peer` is the
   * other machine's body, or null on a solo machine, which is the default and what every machine was
   * before: then `link` is null too, `centreMoon` is false, and nothing below is read past one null check.
   */
  private peer: MoonBody<LinkBodySpec> | null = null;
  private link: LinkView | null = null;
  /** On the satellite this machine is the moon: the centre is drawn with the moons' grid. */
  private centreMoon = false;
  /** The other body's brightness and the ribbon's reach, eased toward what the view says (at once under reduced motion). */
  private peerLight = 0;
  private peerLightTo = 0;
  private linkReach = 0;
  private readonly ribbon: LinkRibbon = newLinkRibbon();

  constructor(private readonly gl: WebGL2RenderingContext) {
    const P = GLOBE_PROGRAMS;
    this.fixed = createProgram(gl, P.globe.vertex, P.globe.fragment, [...P.globe.attribs], [...P.globe.uniforms]);
    this.program = this.fixed;
    // The camera's program is the Workbench's alone: if it will not compile the orb is untouched,
    // and whoever asks to go inside is told why not.
    let camera: Program | null = null;
    let cameraError: string | null = null;
    try {
      camera = createProgram(gl, P.globeCam.vertex, P.globeCam.fragment, [...P.globeCam.attribs], [...P.globeCam.uniforms]);
    } catch (err) {
      cameraError = (err as Error).message;
    }
    this.camera = camera;
    this.cameraError = cameraError;
    this.marks = createBuffer(gl, new Float32Array(4 * 64), gl.DYNAMIC_DRAW);
    this.light = createProgram(gl, P.light.vertex, P.light.fragment, [...P.light.attribs], [...P.light.uniforms]);
    this.disc = createProgram(gl, P.disc.vertex, P.disc.fragment, [...P.disc.attribs], [...P.disc.uniforms]);
    this.quad = createBuffer(gl, QUAD);
    const geometry = gridGeometry();
    this.lines = createBuffer(gl, geometry.lines);
    this.points = createBuffer(gl, geometry.points);
    this.lineCount = geometry.lines.length / 4;
    this.pointCount = geometry.points.length / 4;
    const moonGeometry = gridGeometry(MOON_GRID_STEP_DEG);
    this.moonLines = createBuffer(gl, moonGeometry.lines);
    this.moonPoints = createBuffer(gl, moonGeometry.points);
    this.moonLineCount = moonGeometry.lines.length / 4;
    this.moonPointCount = moonGeometry.points.length / 4;
    this.pins = createBuffer(gl, new Float32Array(4 * 64), gl.DYNAMIC_DRAW);
    this.moonPins = createBuffer(gl, new Float32Array(4 * 32), gl.DYNAMIC_DRAW);
    this.lightBuffer = createBuffer(gl, new Float32Array(4 * 8192), gl.DYNAMIC_DRAW);
  }

  /** The scene layer: called once a frame from `use` to write its trails and tendrils. */
  attach(client: GlobeClient | null): void { this.client = client; }

  /** The last frame `use` prepared (null before the first). */
  get lastFrame(): GlobeFrame | null { return this.frameInfo; }

  moonBody(id: string | undefined | null): MoonBody | undefined {
    return id ? this.moons.find((m) => m.spec.id === id) : undefined;
  }

  /**
   * THE LINK: the other machine, as main last reported it (`hologram:link`, already through
   * `parseLinkView`). A view with no peer (a solo machine) takes the body away and the globe is as it
   * always was. A new role is a new body starting from nothing; the same role keeps the body where it
   * is on its orbit, so a report every few seconds never makes it jump. Only JS objects change hands
   * here: the grids both bodies are drawn with were made in the constructor, so nothing is leaked.
   */
  setLink(view: LinkView): void {
    const spec = peerSpec(view);
    if (!spec) {
      this.peer = null; this.link = null; this.centreMoon = false; this.peerLight = 0; this.linkReach = 0;
      return;
    }
    if (!this.peer || this.peer.spec !== spec) { this.peer = new MoonBody(spec); this.peerLight = 0; this.linkReach = 0; }
    this.link = view;
    this.centreMoon = centreGrid(view) === 'moon';
    this.peerLightTo = peerGain(view);
  }

  /**
   * THE LINK: where the other body is on the canvas this frame, for the words beside it: NDC x, y and
   * its radius as a share of half the canvas's height, into `out[0..2]`. False when there is no such body,
   * when it has gone with the orbit (the Workbench's camera on its way in), or when it is behind the eye.
   */
  peerAnchor(out: Float32Array | Float64Array): boolean {
    const peer = this.peer;
    const f = this.frameInfo;
    if (!peer || !f || (f.fade ?? 1) <= LINK_LABEL_FADE) return false;
    const c = peer.centre;
    if (f.cam) {
      if (!projectPoint(f.cam, c[0], c[1], c[2], camPoint)) return false;
      out[0] = camPoint[0]!; out[1] = camPoint[1]!; out[2] = (peer.spec.radius * f.cam.fy) / camPoint[2]!;
      return true;
    }
    const k = 1 / (1 - c[2] * DEPTH);
    out[0] = (c[0] * k * f.scale) / Math.max(f.aspect, 1e-6);
    out[1] = c[1] * k * f.scale;
    out[2] = peer.spec.radius * k * f.scale;
    return true;
  }

  /**
   * Turn to face an item (its pin; a moon item's moon to the front and its pin on the moon to the
   * viewer), or (null) go back to the idle spin. The moon that held the last focus resumes its orbit.
   */
  focus(target: { lat: number; lon: number; moon?: string } | null, now: number): void {
    this.lastFocus = target;
    const spec = target ? moonSpec(target.moon) : undefined;
    const moonId = spec?.id ?? null;
    if (this.focusMoon && this.focusMoon !== moonId) this.moonBody(this.focusMoon)?.facing.request(null, now);
    this.focusMoon = moonId;
    if (!target) { this.facing.request(null, now); return; }
    const pin = latLonToXyz(target.lat, target.lon);
    const moon = this.moonBody(moonId);
    if (moon) {
      moon.facing.request({ dir: pin, front: FACE_FRONT }, now);
      this.facing.request({ dir: norm3(moon.bodyCentre()), front: MOON_FRONT }, now);
    } else if (this.cam) {
      // The Workbench's camera: the pin as drawn (longitude flipped inside) to the front of whichever
      // side the eye is on, as it will be once the arcball's turn is applied on top.
      if (this.inside) pin[0] = -pin[0];
      const front = this.inside ? FACE_INSIDE : FACE_FRONT;
      this.facing.request({ dir: pin, front: this.userOn ? quatRotate(quatConj(this.userQuat), front) : front }, now);
    } else {
      this.facing.request({ dir: pin, front: FACE_FRONT }, now);
    }
  }

  /**
   * The Workbench's camera for the frames that follow (docs/14), with the arcball's turn (x, y, z, w
   * at `offset` of `user`), or null for the fixed eye the hologram has always had. Call before `use`.
   */
  setCamera(pose: CameraPose | null, user?: ArrayLike<number>, offset = 0): void {
    this.cam = pose && this.camera ? pose : null;
    const on = this.cam !== null && user !== undefined && !(user[offset] === 0 && user[offset + 1] === 0 && user[offset + 2] === 0 && user[offset + 3] === 1);
    this.userOn = on;
    if (on) { this.userQuat[0] = user![offset]!; this.userQuat[1] = user![offset + 1]!; this.userQuat[2] = user![offset + 2]!; this.userQuat[3] = user![offset + 3]!; }
  }

  /** The globe's whole orientation this frame, body to world: its own turn and the arcball's. */
  get orientation(): Readonly<Quat> { return this.quat; }

  /**
   * The Workbench's marks for this frame: GL_LINES, four floats a vertex, in the body's frame. Uploaded
   * here; drawn by `drawMarks`, a range at a time, because where a mark is drawn decides what may cover
   * it (workbench-marks.ts: under the tiles, over them, over everything).
   */
  setMarks(data: Float32Array, floats: number): void {
    this.markCount = Math.floor(floats / 8) * 2;
    if (this.markCount <= 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.marks.buffer);
    // Sized once to the whole array, then refilled in place: no view is made per frame.
    if (data.length > this.marks.count) { gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW); this.marks.count = data.length; }
    else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, this.markCount * 4);
  }

  /** When the globe (and the focused moon) will have finished turning, ms. */
  turnDoneAt(): number {
    const moon = this.moonBody(this.focusMoon);
    return Math.max(this.facing.doneAt, moon?.facing.doneAt ?? 0);
  }

  /** Where an item's pin is this frame, in view space, with the sphere it is on. */
  surfaceOf(item: { lat: number; lon: number; moon?: string }): SurfacePoint {
    const dir = latLonToXyz(item.lat, item.lon);
    const moon = this.moonBody(moonSpec(item.moon)?.id);
    if (moon) {
      const r = moon.spec.radius;
      const p = quatRotate(moon.orient, dir);
      return { point: [moon.centre[0] + p[0] * r, moon.centre[1] + p[1] * r, moon.centre[2] + p[2] * r], centre: moon.centre, radius: r };
    }
    // Inside the Workbench the surface is drawn with its longitude flipped: so is the pin's root.
    if (this.inside) dir[0] = -dir[0];
    return { point: apply3(this.rot, distortSurface(dir, this.bands, this.rms, this.orbSurface)), centre: [0, 0, 0], radius: 1 };
  }

  /** Pinned items: unit-sphere positions with a weight, replaced whole when the scene changes. */
  setPins(data: Float32Array): void {
    updateBuffer(this.gl, this.pins, data);
    this.pinCount = data.length / 4;
  }

  /** The moon items' pins, on their moons. */
  setMoonPins(pins: readonly MoonPin[]): void {
    const data = new Float32Array(pins.length * 4);
    this.moonPinRanges = new Map();
    let o = 0;
    for (const spec of MOON_SPECS) {
      const first = o / 4;
      for (const pin of pins) {
        if (pin.moon !== spec.id) continue;
        const p = latLonToXyz(pin.lat, pin.lon);
        data[o++] = p[0]; data[o++] = p[1]; data[o++] = p[2]; data[o++] = pin.weight;
      }
      if (o / 4 > first) this.moonPinRanges.set(spec.id, [first, o / 4 - first]);
    }
    if (o) updateBuffer(this.gl, this.moonPins, data.subarray(0, o));
  }

  /**
   * The renderer's per-frame call: turn the globe (its idle spin is `u.rot`), move the moons, let
   * the scene write its light for this frame, and bind the program and the uniforms every globe
   * draw shares. Lines drawn after this (the wisps) ride the turned orientation too.
   */
  use(u: GlobeUniforms): void {
    const gl = this.gl;
    const now = performance.now();
    const dt = this.lastNow ? Math.min(100, Math.max(0, now - this.lastNow)) : 0;
    this.lastNow = now;
    const reduced = prefersReducedMotion();
    const cam = this.cam;
    this.program = cam && this.camera ? this.camera : this.fixed;
    const nowInside = cam !== null && cam.inside;
    if (nowInside !== this.inside) {
      // The eye crossed the surface: a focused pin is brought to the front of the side it is now on.
      this.inside = nowInside;
      if (this.lastFocus && !moonSpec(this.lastFocus.moon)) this.focus(this.lastFocus, now);
    }
    this.quat = this.facing.update(quatFromMat3(u.rot), now, reduced);
    // The arcball's turn, in world space, on top of the globe's own (so a hand can steer during a focus).
    if (this.userOn) {
      const a = this.userQuat, b = this.quat, o = this.turned;
      const x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1];
      const y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
      const z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3];
      const w = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
      const l = Math.hypot(x, y, z, w) || 1;
      o[0] = x / l; o[1] = y / l; o[2] = z / l; o[3] = w / l;
      this.quat = o;
    }
    mat3FromQuat(this.quat, this.rot);
    for (let b = 0; b < 8; b++) this.bands[b] = u.bands[b] ?? 0;
    this.rms = u.rms;
    // The orb, from this frame's reaction (handed in, or the one the renderer just stepped).
    this.orb.step(u.reaction === undefined ? lastReactionFrame() : u.reaction, dt, reduced);
    this.gridAlpha = u.gridAlpha;
    this.pointSize = u.pointSize;
    for (const m of this.moons) m.update(this.quat, now, dt, reduced, m.spec.id === this.focusMoon);
    // THE LINK: the other machine's body rides the turned orientation like a moon. Null on a solo machine.
    const peer = this.peer;
    if (peer) peer.update(this.quat, now, dt, reduced, false);

    this.lightWriter.reset();
    const fade = cam ? cam.orbitFade : 1;
    const frame: GlobeFrame = {
      now, quat: this.quat, rot: this.rot, scale: u.scale, aspect: u.aspect,
      width: u.width ?? gl.drawingBufferWidth, height: u.height ?? gl.drawingBufferHeight, reduced,
      light: this.lightWriter, cam, fade
    };
    this.frameInfo = frame;
    // [orbit layer] In Workbench mode the moons' laps are the orbit layer's to draw; otherwise, as ever.
    if (!this.orbitHandover) for (const m of this.moons) {
      // A planet's trail is its track, all the way round (2026-12-05).
      pushTrail(this.lightWriter, frame, mul3(this.rot, m.plane), ZERO, m.spec.distance, 1, m.phase, m.bornPhase, reduced, MOON_TRAIL_I, 1, fade, MOON_TRACK);
    }
    if (peer) this.writeLink(frame, peer, dt);
    this.client?.frame(frame);

    this.upload(u, this.rot);
  }

  /**
   * THE LINK's light for this frame: the other body's track and the ribbon between the two surfaces.
   * The track is this file's to draw even in Workbench mode (the orbit layer draws the four moons' laps
   * and knows nothing of this body), so it fades out with `fade` as the body does.
   */
  private writeLink(f: GlobeFrame, peer: MoonBody<LinkBodySpec>, dt: number): void {
    const view = this.link;
    if (!view) return;
    const ease = f.reduced ? 1 : Math.min(1, dt / LINK_EASE_MS);
    this.peerLight += (this.peerLightTo - this.peerLight) * ease;
    const r = linkRibbon(view, f.now, f.reduced, this.ribbon);
    this.linkReach += (r.reach - this.linkReach) * ease;
    r.reach = this.linkReach;
    const fade = f.fade ?? 1;
    if (fade <= 0.01) return;
    // Its lap, whole, like a moon's; a ghost's track is a ghost's.
    pushTrail(f.light, f, mul3(this.rot, peer.plane), ZERO, peer.spec.distance, 1, peer.phase, peer.bornPhase, f.reduced, MOON_TRAIL_I * Math.min(1, this.peerLight), 1, fade, MOON_TRACK);
    pushLink(f.light, f, peer.centre, peer.spec.radius, r, fade);
  }

  /** Bind the program for something drawn at its own rotation (the centre's wireframe): no turning, no moons. */
  useModel(u: GlobeUniforms): void {
    // A model at the centre is placed on the canvas, not in the world: always the fixed projection,
    // whatever the Workbench's camera is doing (`use` chooses again next frame).
    this.program = this.fixed;
    this.upload(u, u.rot);
  }

  private upload(u: GlobeUniforms, rot: Mat3): void {
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.uniformMatrix3fv(p.uniforms['uRot']!, false, rot);
    gl.uniform1f(p.uniforms['uScale']!, u.scale);
    gl.uniform1f(p.uniforms['uAspect']!, u.aspect);
    const bands = this.bandData;
    for (let b = 0; b < 8; b++) bands[b] = u.bands[b] ?? 0;
    gl.uniform1fv(p.uniforms['uBands']!, bands);
    const d = this.orb.drive;
    gl.uniform4f(p.uniforms['uOrbA']!, d.t, d.fineT, d.amp, d.turb);
    gl.uniform4f(p.uniforms['uOrbB']!, d.fine, d.twist, d.bias, d.pull);
    gl.uniform2f(p.uniforms['uOrbRim']!, d.rim, d.rimPower);
    gl.uniform1f(p.uniforms['uRms']!, u.rms);
    gl.uniform1f(p.uniforms['uPointSize']!, u.pointSize);
    gl.uniform1f(p.uniforms['uSpread']!, 1);
    gl.uniform3f(p.uniforms['uTint']!, 1, 1, 1);
    gl.uniform1f(p.uniforms['uGlobal']!, u.gridAlpha);
    gl.uniform3f(p.uniforms['uOffset']!, 0, 0, 0);
    gl.uniform1f(p.uniforms['uZScale']!, 1);
    gl.uniform1f(p.uniforms['uOcclude']!, 0);
    gl.uniform1f(p.uniforms['uLit']!, 0);
    gl.uniform1f(p.uniforms['uGlobeR']!, 1);
    this.uploadCamera();
  }

  /** The camera's own uniforms, on its own program. Nothing when the fixed eye is in use. */
  private uploadCamera(): void {
    const cam = this.cam;
    const c = this.camera;
    if (!cam || !c || this.program !== c) return;
    const gl = this.gl;
    gl.uniformMatrix4fv(c.uniforms['uViewProj']!, false, cam.viewProj);
    gl.uniform3f(c.uniforms['uEye']!, cam.eye[0]!, cam.eye[1]!, cam.eye[2]!);
    gl.uniform4f(c.uniforms['uCam']!, cam.mirror, cam.sphere, cam.near, cam.pointK);
    gl.uniform1f(c.uniforms['uInside']!, cam.insideMix);
  }

  drawGrid(): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniform1f(p.uniforms['uDistort']!, 1);
    if (this.centreMoon) {
      // THE LINK, on the satellite: this machine is the moon, so the centre wears the moons' sparse grid.
      // Its lines are every other line of the globe's own (30 degrees of 15, the same weights), on the same
      // surface, so nothing placed on it moves. The Workbench reads the wall on the dense grid: as the
      // camera goes in the dense grid comes back by as much as the orbit has gone, and inside it is whole.
      const sparse = this.cam ? this.cam.orbitFade : 1;
      if (sparse > 0.004) this.drawCentreGrid(this.moonLines, this.moonLineCount, this.moonPoints, this.moonPointCount, this.gridAlpha * sparse);
      if (sparse < 0.996) this.drawCentreGrid(this.lines, this.lineCount, this.points, this.pointCount, this.gridAlpha * (1 - sparse));
      gl.uniform1f(p.uniforms['uGlobal']!, this.gridAlpha);
    } else {
      gl.uniform1f(p.uniforms['uIsPoint']!, 0);
      bindAttrib(gl, p.attribs['aPos']!, this.lines, 3, 4, 0);
      bindAttrib(gl, p.attribs['aWeight']!, this.lines, 1, 4, 3);
      gl.drawArrays(gl.LINES, 0, this.lineCount);
      gl.uniform1f(p.uniforms['uIsPoint']!, 1);
      bindAttrib(gl, p.attribs['aPos']!, this.points, 3, 4, 0);
      bindAttrib(gl, p.attribs['aWeight']!, this.points, 1, 4, 3);
      gl.drawArrays(gl.POINTS, 0, this.pointCount);
    }
    this.drawMoons();
  }

  /** One of the two grids on the centre's own surface, at `alpha` (the satellite's centre; `drawGrid`). */
  private drawCentreGrid(lines: Buffer, lineCount: number, points: Buffer, pointCount: number, alpha: number): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniform1f(p.uniforms['uGlobal']!, alpha);
    gl.uniform1f(p.uniforms['uIsPoint']!, 0);
    bindAttrib(gl, p.attribs['aPos']!, lines, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, lines, 1, 4, 3);
    gl.drawArrays(gl.LINES, 0, lineCount);
    gl.uniform1f(p.uniforms['uIsPoint']!, 1);
    bindAttrib(gl, p.attribs['aPos']!, points, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, points, 1, 4, 3);
    gl.drawArrays(gl.POINTS, 0, pointCount);
  }

  /** How bright a moon is: a third as bright on the far side of the system as on the near. */
  private moonDim(m: MoonBody<BodySpec>): number {
    return 0.34 + 0.66 * nearness(m.centre[2], m.spec.distance);
  }

  /** Point the globe program at one moon: its rotation, its centre, its size, lit and hidden behind the globe. */
  private bindMoon(m: MoonBody<BodySpec>, alpha: number, lit: boolean): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniformMatrix3fv(p.uniforms['uRot']!, false, m.mat);
    gl.uniform3f(p.uniforms['uOffset']!, m.centre[0], m.centre[1], m.centre[2]);
    gl.uniform1f(p.uniforms['uZScale']!, 1 / m.spec.radius);
    gl.uniform1f(p.uniforms['uSpread']!, m.spec.radius);
    gl.uniform1f(p.uniforms['uDistort']!, 0);
    gl.uniform1f(p.uniforms['uGlobal']!, alpha);
    gl.uniform1f(p.uniforms['uOcclude']!, 1);
    gl.uniform1f(p.uniforms['uLit']!, lit ? 1 : 0);
  }

  private unbindMoon(): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniformMatrix3fv(p.uniforms['uRot']!, false, this.rot);
    gl.uniform3f(p.uniforms['uOffset']!, 0, 0, 0);
    gl.uniform1f(p.uniforms['uZScale']!, 1);
    gl.uniform1f(p.uniforms['uSpread']!, 1);
    gl.uniform1f(p.uniforms['uGlobal']!, this.gridAlpha);
    gl.uniform1f(p.uniforms['uPointSize']!, this.pointSize);
    gl.uniform1f(p.uniforms['uOcclude']!, 0);
    gl.uniform1f(p.uniforms['uLit']!, 0);
  }

  /** The moons: each a glass disc, then its grid and points, through the globe's own program. */
  private drawMoons(): void {
    const f = this.frameInfo;
    if (!f) return;
    const gl = this.gl;
    const p = this.program;
    const orbit = f.fade ?? 1;
    // Gone with the rest of the orbit once the Workbench's camera is well on its way in.
    if (orbit <= 0.004) return;
    const fade = Math.max(this.gridAlpha, 0.6) * orbit;
    for (const m of this.moons) {
      const dim = this.moonDim(m);
      const c = m.centre;
      gl.useProgram(this.disc.program);
      if (f.cam) {
        // Through the camera: the disc at the moon's projected centre, its radius by the same depth.
        if (!projectPoint(f.cam, c[0], c[1], c[2], camPoint)) { gl.useProgram(p.program); continue; }
        gl.uniform2f(this.disc.uniforms['uCentre']!, camPoint[0]!, camPoint[1]!);
        gl.uniform2f(this.disc.uniforms['uHalf']!, (m.spec.radius * f.cam.fx) / camPoint[2]!, (m.spec.radius * f.cam.fy) / camPoint[2]!);
      } else {
        const k = 1 / (1 - c[2] * DEPTH);
        const ry = m.spec.radius * k * f.scale;
        gl.uniform2f(this.disc.uniforms['uCentre']!, (c[0] * k * f.scale) / Math.max(f.aspect, 1e-6), c[1] * k * f.scale);
        gl.uniform2f(this.disc.uniforms['uHalf']!, ry / Math.max(f.aspect, 1e-6), ry);
      }
      gl.uniform1f(this.disc.uniforms['uDisc']!, 0.22 * dim * (0.85 + 0.35 * m.lit) * orbit);
      gl.uniform3f(this.disc.uniforms['uMoon']!, c[0], c[1], c[2]);
      gl.uniform1f(this.disc.uniforms['uR']!, m.spec.radius);
      gl.uniform1f(this.disc.uniforms['uNear']!, nearness(c[2], m.spec.distance));
      gl.uniform1f(this.disc.uniforms['uGlobeR']!, 1);
      bindAttrib(gl, this.disc.attribs['aPos']!, this.quad, 2);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.useProgram(p.program);
      this.bindMoon(m, dim * fade * (0.9 + 0.3 * m.lit), true);
      gl.uniform1f(p.uniforms['uIsPoint']!, 0);
      bindAttrib(gl, p.attribs['aPos']!, this.moonLines, 3, 4, 0);
      bindAttrib(gl, p.attribs['aWeight']!, this.moonLines, 1, 4, 3);
      gl.drawArrays(gl.LINES, 0, this.moonLineCount);
      gl.uniform1f(p.uniforms['uIsPoint']!, 1);
      gl.uniform1f(p.uniforms['uPointSize']!, this.pointSize * 0.7);
      bindAttrib(gl, p.attribs['aPos']!, this.moonPoints, 3, 4, 0);
      bindAttrib(gl, p.attribs['aWeight']!, this.moonPoints, 1, 4, 3);
      gl.drawArrays(gl.POINTS, 0, this.moonPointCount);
    }
    // THE LINK: the other machine's body, last. Null on a solo machine: the four moons above are all there is.
    if (this.peer) this.drawPeer(this.peer, f, orbit, fade);
    this.unbindMoon();
  }

  /**
   * THE LINK: the other machine's body, through the moons' own path (the glass disc, then the grid and
   * its points through the globe's program, lit by the key light, hidden behind the centre). On the PC
   * it is the laptop and wears the moons' grid; on the laptop it is the PC and wears the globe's dense
   * one, with smaller points, so it reads as the main globe seen from its moon. `peerLight` is its
   * brightness against a moon's: a ghost when the link is broken (link-globe.ts `peerGain`).
   */
  private drawPeer(m: MoonBody<LinkBodySpec>, f: GlobeFrame, orbit: number, fade: number): void {
    const light = this.peerLight;
    if (light <= 0.004) return;
    const gl = this.gl;
    const p = this.program;
    const dim = this.moonDim(m);
    const c = m.centre;
    gl.useProgram(this.disc.program);
    if (f.cam) {
      if (!projectPoint(f.cam, c[0], c[1], c[2], camPoint)) { gl.useProgram(p.program); return; }
      gl.uniform2f(this.disc.uniforms['uCentre']!, camPoint[0]!, camPoint[1]!);
      gl.uniform2f(this.disc.uniforms['uHalf']!, (m.spec.radius * f.cam.fx) / camPoint[2]!, (m.spec.radius * f.cam.fy) / camPoint[2]!);
    } else {
      const k = 1 / (1 - c[2] * DEPTH);
      const ry = m.spec.radius * k * f.scale;
      gl.uniform2f(this.disc.uniforms['uCentre']!, (c[0] * k * f.scale) / Math.max(f.aspect, 1e-6), c[1] * k * f.scale);
      gl.uniform2f(this.disc.uniforms['uHalf']!, ry / Math.max(f.aspect, 1e-6), ry);
    }
    gl.uniform1f(this.disc.uniforms['uDisc']!, 0.22 * dim * 0.85 * orbit * light);
    gl.uniform3f(this.disc.uniforms['uMoon']!, c[0], c[1], c[2]);
    gl.uniform1f(this.disc.uniforms['uR']!, m.spec.radius);
    gl.uniform1f(this.disc.uniforms['uNear']!, nearness(c[2], m.spec.distance));
    gl.uniform1f(this.disc.uniforms['uGlobeR']!, 1);
    bindAttrib(gl, this.disc.attribs['aPos']!, this.quad, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.useProgram(p.program);
    const dense = m.spec.grid === 'globe';
    const lines = dense ? this.lines : this.moonLines;
    const points = dense ? this.points : this.moonPoints;
    this.bindMoon(m, dim * fade * 0.9 * light, true);
    gl.uniform1f(p.uniforms['uIsPoint']!, 0);
    bindAttrib(gl, p.attribs['aPos']!, lines, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, lines, 1, 4, 3);
    gl.drawArrays(gl.LINES, 0, dense ? this.lineCount : this.moonLineCount);
    gl.uniform1f(p.uniforms['uIsPoint']!, 1);
    gl.uniform1f(p.uniforms['uPointSize']!, this.pointSize * (dense ? 0.5 : 0.7));
    bindAttrib(gl, p.attribs['aPos']!, points, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, points, 1, 4, 3);
    gl.drawArrays(gl.POINTS, 0, dense ? this.pointCount : this.moonPointCount);
  }

  /** The pinned dots, brighter than the grid's own points and drawn on the distorted surface; then the moons' pins, the trails and the tendrils. */
  drawPins(alpha: number, size: number): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniform1f(p.uniforms['uDistort']!, 1);
    gl.uniform1f(p.uniforms['uIsPoint']!, 1);
    gl.uniform1f(p.uniforms['uGlobal']!, alpha);
    gl.uniform1f(p.uniforms['uPointSize']!, size);
    if (this.pinCount) {
      // WORLD LAYER: the world's tiles stand where these dots were. At 1 (always, outside the Workbench) nothing here runs.
      if (this.pinGain !== 1) gl.uniform1f(p.uniforms['uGlobal']!, alpha * this.pinGain);
      bindAttrib(gl, p.attribs['aPos']!, this.pins, 3, 4, 0);
      bindAttrib(gl, p.attribs['aWeight']!, this.pins, 1, 4, 3);
      gl.drawArrays(gl.POINTS, 0, this.pinCount);
      if (this.pinGain !== 1) gl.uniform1f(p.uniforms['uGlobal']!, alpha);
    }
    const orbit = this.frameInfo?.fade ?? 1;
    if (this.moonPinRanges.size && orbit > 0.004) {
      for (const m of this.moons) {
        const range = this.moonPinRanges.get(m.spec.id);
        if (!range) continue;
        this.bindMoon(m, alpha * this.moonDim(m) * orbit, false);
        gl.uniform1f(p.uniforms['uIsPoint']!, 1);
        gl.uniform1f(p.uniforms['uPointSize']!, size * 0.8);
        bindAttrib(gl, p.attribs['aPos']!, this.moonPins, 3, 4, 0);
        bindAttrib(gl, p.attribs['aWeight']!, this.moonPins, 1, 4, 3);
        gl.drawArrays(gl.POINTS, range[0], range[1]);
      }
      this.unbindMoon();
      gl.uniform1f(p.uniforms['uGlobal']!, alpha);
      gl.uniform1f(p.uniforms['uPointSize']!, size);
    }
    this.drawLight();
  }

  /**
   * Trails and tendrils, additive into the intensity target: exactly the vertices written this frame
   * (a whole number of triangles), never a slot left over from an earlier one.
   */
  private drawLight(): void {
    const gl = this.gl;
    const count = this.lightWriter.vertices - (this.lightWriter.vertices % 3);
    if (count <= 0) return;
    gl.useProgram(this.light.program);
    updateBuffer(gl, this.lightBuffer, this.lightWriter.view());
    bindAttrib(gl, this.light.attribs['aV']!, this.lightBuffer, 4, 4, 0);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    gl.useProgram(this.program.program);
  }

  /**
   * Arbitrary lines through the same projection, undistorted: the wisps' trails (into the
   * intensity target) and a wireframe model (onto the canvas, tinted). `spread` scales positions.
   */
  drawLines(buffer: Buffer, count: number, alpha: number, spread: number, tint: [number, number, number] = [1, 1, 1]): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniform1f(p.uniforms['uDistort']!, 0);
    gl.uniform1f(p.uniforms['uIsPoint']!, 0);
    gl.uniform1f(p.uniforms['uGlobal']!, alpha);
    gl.uniform1f(p.uniforms['uSpread']!, spread);
    gl.uniform3f(p.uniforms['uTint']!, tint[0], tint[1], tint[2]);
    bindAttrib(gl, p.attribs['aPos']!, buffer, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, buffer, 1, 4, 3);
    gl.drawArrays(gl.LINES, 0, count);
  }

  /**
   * The Workbench's marks from float `from` up to float `to` of what `setMarks` uploaded: on the surface,
   * with the same displacement, flip and turn as the grid. Binds the globe's program itself, so it can be
   * called after another layer has drawn (the tiles, the cards). Additive, as the intensity pass is.
   */
  drawMarks(from: number, to: number): void {
    if (!this.cam) return;
    const first = Math.floor(from / 8) * 2;
    const count = Math.min(this.markCount, Math.floor(to / 8) * 2) - first;
    if (count <= 0) return;
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.uniform1f(p.uniforms['uDistort']!, 1);
    gl.uniform1f(p.uniforms['uIsPoint']!, 0);
    gl.uniform1f(p.uniforms['uGlobal']!, 1);
    bindAttrib(gl, p.attribs['aPos']!, this.marks, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, this.marks, 1, 4, 3);
    gl.drawArrays(gl.LINES, first, count);
  }

  /**
   * WORLD LAYER (docs/14 § The world, ./world-layer.ts): lines or triangles ON the surface, in the body's
   * own frame (unit x, y, z and a weight a vertex), through whichever program this frame uses, so
   * they turn, flip, displace and dither exactly as the grid does. Call between `use` and `drawPins`.
   */
  drawSurface(buffer: Buffer, mode: number, count: number, alpha: number): void {
    const gl = this.gl;
    const p = this.program;
    gl.useProgram(p.program);
    gl.uniform1f(p.uniforms['uDistort']!, 1);
    gl.uniform1f(p.uniforms['uIsPoint']!, 0);
    gl.uniform1f(p.uniforms['uGlobal']!, alpha);
    bindAttrib(gl, p.attribs['aPos']!, buffer, 3, 4, 0);
    bindAttrib(gl, p.attribs['aWeight']!, buffer, 1, 4, 3);
    gl.drawArrays(mode, 0, count);
  }

  destroy(): void {
    const gl = this.gl;
    for (const b of [this.lines, this.points, this.pins, this.moonLines, this.moonPoints, this.moonPins, this.lightBuffer, this.quad, this.marks]) gl.deleteBuffer(b.buffer);
    gl.deleteProgram(this.fixed.program);
    if (this.camera) gl.deleteProgram(this.camera.program);
    gl.deleteProgram(this.light.program);
    gl.deleteProgram(this.disc.program);
  }
}
