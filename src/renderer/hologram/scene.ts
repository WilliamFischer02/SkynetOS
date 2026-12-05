import type { HoloFocus, HoloItem, HoloScene } from '@shared/holo-scene.js';
import { EMPTY_SCENE } from '@shared/holo-scene.js';
import { projectPoint, type CameraPose } from '@shared/workbench-camera.js';
import { assignInks, satelliteTrail } from '@shared/workbench-orbits.js';
import { QUAD, apply3, bindAttrib, createBuffer, createProgram, easeInOutCubic, easeOutCubic, latLonToXyz, mul3, project, rotationX, rotationY, textureFrom, type Buffer, type Mat3, type Program, type Vec3 } from './gl.js';
import {
  ITEM_TRAIL_I, LightWriter, globeOcclusion, moonSpec, nearness, prefersReducedMotion, pushRibbon, pushTrail, swingPoint, tendrilSpine,
  type Globe, type GlobeClient, type GlobeFrame, type MoonPin, type Projection
} from './globe.js';
import { orbitAt, orbitFor, type Orbit } from './wisps.js';
import { CONTENT_W, PANEL_H, PAPER_H, PAPER_LINES_PER_S, TerminalPlayer, contentKey, paintFolder, paintGlyph, paintNone, paintPaper, paintPlate, type PaperView } from './content.js';

/**
 * The scene layer: the icons that orbit, the dots pinned to the globe, and the item at the
 * centre with its contents "maximised" inside the globe. Drawn AFTER the post pass, crisp and in
 * colour, because an icon should look like the icon and text should be legible.
 *
 * Every item rides an orbit chosen from its id, so the same document always takes the same path;
 * its pin is its permanent coordinate on the globe (`lat`/`lon`, from the producer), or on its
 * moon (`moon`, globe-atlas.ts `moonOf`), whose items ride small orbits round that moon.
 *
 * Taking the centre (William, 2026-11-11): the globe turns until the pin faces the viewer
 * (globe.ts `Facing`, 600 ms); as the turn settles a tendril of the orb's light reaches from the
 * pin (or the moon's surface) out to the item on its orbit (`REACH_MS`), then pulls it in to the
 * centre along a path that swings round the globe (`TRAVEL_IN_MS`); the panel opens 250 ms after
 * it arrives. Sent back, it is pushed out to its orbit (`TRAVEL_OUT_MS`) and the tendril draws back
 * into the surface (`RECEDE_MS`). Several can be leaving at once.
 *
 * Trails: every orbiting item leaves a dashed trail along the path it has travelled, the last 270°
 * of it, fading from the tail (globe.ts `pushTrail`); a fresh item, or one just back from the
 * centre, starts a short arc that grows. Depth: icons are drawn far to near; the far side is
 * smaller, dimmer and greyer, the near side larger and brighter with a blue rim, and the globe
 * hides what passes behind it (`globeOcclusion`). The trails, tendrils and pins are light in the
 * intensity pass (written from `frame`, which the globe calls each frame); the icons and the panel
 * are drawn here, from the same positions.
 *
 * The Workbench (2026-11-30, docs/14): with a camera in the view the icons are placed through it, and
 * the whole orbit (icons, trails, tendrils, the panel, the plate) fades out as the eye goes inside
 * the globe (`fade`). Bringing the orbit inside is a later phase; until then this layer steps aside.
 */

const SPRITE_VERTEX = `#version 300 es
precision highp float;
in vec2 aPos;
uniform vec2 uCentre;
uniform vec2 uSize;
uniform float uPad;
out vec2 vUv;
void main() {
  vec2 q = aPos * (1.0 + 2.0 * uPad);
  vUv = vec2(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  gl_Position = vec4(uCentre + q * uSize * 0.5, 0.0, 1.0);
}`;

const SPRITE_FRAGMENT = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uAlpha;
uniform float uDesat;
uniform float uBoost;
uniform float uRim;
uniform vec2 uRimUv;
out vec4 o;
float inside(vec2 uv) { return step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0); }
float alphaAt(vec2 uv) { return inside(uv) * texture(uTex, clamp(uv, 0.0, 1.0)).a; }
void main() {
  vec4 c = texture(uTex, clamp(vUv, 0.0, 1.0)) * inside(vUv);
  float l = dot(c.rgb, vec3(0.299, 0.587, 0.114));
  c.rgb = mix(c.rgb, l * vec3(0.72, 0.86, 1.0), uDesat) * uBoost;
  if (uRim > 0.0 && c.a < 0.5) {
    float n = max(max(alphaAt(vUv + vec2(uRimUv.x, 0.0)), alphaAt(vUv - vec2(uRimUv.x, 0.0))),
                  max(alphaAt(vUv + vec2(0.0, uRimUv.y)), alphaAt(vUv - vec2(0.0, uRimUv.y))));
    float r = step(0.5, n) * uRim;
    c = vec4(c.rgb + vec3(0.45, 0.85, 1.0) * r * (1.0 - c.a), max(c.a, r));
  }
  // Grey: post.ts reads the light from red, and green and blue only for a trail's ink (2026-12-05), so an icon's own colour is never read as one.
  o = vec4(c.r, c.r, c.r, c.a) * uAlpha;
}`;

/** The pull from the orbit to the centre, along the tendril. */
export const TRAVEL_IN_MS = 520;
/** Sent back: from the centre out to its orbit. */
export const TRAVEL_OUT_MS = 380;
export const PANEL_OPEN_MS = 250;
/** The tendril reaching from the surface to the item; it starts as the turn settles. */
export const REACH_MS = 300;
/** The tendril drawing back into the surface once the item is home. */
export const RECEDE_MS = 300;
const ICON_PX = 18;
const ORBIT_R = 1.32;
/** The centre in view space: in front of the globe on the axis, so it projects to the middle. */
const CENTRE: Readonly<Vec3> = [0, 0, 1.3];

interface SpriteFx { desat: number; boost: number; rim: number; padPx: number }
const PLAIN: SpriteFx = { desat: 0, boost: 1, rim: 0, padPx: 0 };

interface Traveller {
  item: HoloItem;
  focus: HoloFocus | null;
  /** 'in': turning, reaching and pulling; 'held' at the centre; 'out': pushed back, then the tendril recedes. */
  phase: 'in' | 'held' | 'out';
  /** 'in': when it was chosen; 'held': when it arrived; 'out': when it was sent back. */
  since: number;
  /** When the tendril starts to reach and the pull starts; known from the first frame after it was chosen. */
  reachAt?: number;
  pullAt?: number;
  /** The orbit point the pull began from, view space. */
  launch?: Vec3;
  /** 'out': where it left from, or null when it never left its orbit; how far its tendril reached. */
  from?: Vec3 | null;
  fromGrow?: number;
  /** Back on its orbit (its trail starts again). */
  returned?: boolean;
  /** This frame: the icon's view-space position, how far the tendril reaches, and how much it looks like the centre (0 orbit .. 1 centre). */
  pos: Vec3 | null;
  grow: number;
  centred: number;
  seed: number;
}

function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

export interface View {
  rot: Mat3;
  scale: number;
  aspect: number;
  width: number;
  height: number;
  now: number;
  /** The Workbench's camera this frame (docs/14); absent or null is the fixed projection. */
  cam?: CameraPose | null;
  /** 1, or less as the camera goes inside: everything this layer draws is multiplied by it. Absent is 1. */
  fade?: number;
}

/** Scratch for an icon through the camera: ndc x, ndc y, w. */
const camIcon = new Float64Array(3);

/** One frame's placement, shared by the intensity pass (`frame`) and the overlay (`draw`). */
interface Layout {
  now: number;
  /** The globe's turned orientation this frame. */
  rot: Mat3;
  /** The globe's scale against the icons' resting scale (the bass may breathe the globe). */
  ratio: number;
}

export class SceneLayer implements GlobeClient {
  private scene: HoloScene = EMPTY_SCENE;
  private readonly program: Program;
  private readonly quad: Buffer;
  private readonly textures = new Map<string, WebGLTexture>();
  private readonly loading = new Set<string>();
  private readonly orbits = new Map<string, Orbit>();
  private readonly moonOrbits = new Map<string, Orbit>();
  /** Each satellite's trail ink, by its place in `scene.orbit` (workbench-orbits.ts `assignInks`); -1 none. */
  private inks = new Int8Array(0);
  private readonly paperCache = new Map<string, PaperView>();
  private current: Traveller | null = null;
  private leaving: Traveller[] = [];
  private contentTexture: WebGLTexture | null = null;
  private contentKeyShown = '';
  private paperKeyShown = '';
  private terminal: TerminalPlayer | null = null;
  private wireBuffer: Buffer | null = null;
  private wireCount = 0;
  private plate: { text: string; texture: WebGLTexture; w: number; h: number } | null = null;
  private pinsDirty = true;
  /** When each orbit item's trail began: its arrival, or its return from the centre. */
  private readonly born = new Map<string, number>();
  private layout: Layout | null = null;
  private readonly layoutRot: Mat3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  /** The icons' resting scale and the orbit spread, from the last `draw` (one frame behind is invisible). */
  private restScale = 0;
  private spread = 1;
  private readonly spine = new Float32Array(37 * 3);
  private readonly scratchLight = new LightWriter(64);
  /**
   * [orbit layer, 2026-11-30] True while the Workbench's orbit layer (./orbit-layer.ts) is drawing:
   * its eight cards, their trajectories and its tendrils stand in for this layer's icons, trails and
   * tendril and centre panel, which are then not drawn (the queue's plate still is). False (always,
   * out of Workbench mode) is this layer as it was.
   */
  orbitHandover = false;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly globe: Globe) {
    this.program = createProgram(gl, SPRITE_VERTEX, SPRITE_FRAGMENT, ['aPos'], ['uCentre', 'uSize', 'uPad', 'uTex', 'uAlpha', 'uDesat', 'uBoost', 'uRim', 'uRimUv']);
    this.quad = createBuffer(gl, QUAD);
    globe.attach(this);
  }

  /** How much the centre is occupied, 0..1: the renderer fades the grid by it. The grid stays bright while the globe turns. */
  focusStrength(now: number): number {
    let s = 0;
    const t = this.current;
    if (t) {
      if (t.phase === 'held') s = 1;
      else if (t.pullAt !== undefined && now >= t.pullAt) s = easeOutCubic((now - t.pullAt) / TRAVEL_IN_MS);
    }
    for (const l of this.leaving) {
      if (l.from) s = Math.max(s, 1 - clamp01((now - l.since) / TRAVEL_OUT_MS));
    }
    return s;
  }

  /** What is pinned to the globe now, most recent first: what the Workbench's ray can find. */
  items(): readonly HoloItem[] { return this.scene.orbit; }

  setScene(scene: HoloScene, now: number): void {
    this.scene = scene;
    this.pinsDirty = true;
    // INKS (2026-12-05): each satellite's trail its own dark purple, blue or pink, the next one in the list never the same.
    if (this.inks.length < scene.orbit.length) this.inks = new Int8Array(scene.orbit.length);
    assignInks(scene.orbit.map((i) => i.id), this.inks, true);
    const live = new Set(scene.orbit.map((i) => i.id));
    for (const id of [...this.born.keys()]) if (!live.has(id)) this.born.delete(id);
    const next = scene.focus;
    const cur = this.current;
    if (next && cur && cur.item.id === next.item.id) {
      // Same item, maybe new content (more of the file, more ops).
      if (cur.focus && contentKey(cur.focus.content) !== contentKey(next.content)) cur.focus = next;
      else if (!cur.focus) cur.focus = next;
      return;
    }
    if (cur) {
      this.leaving.push({ ...cur, phase: 'out', since: now, from: cur.centred > 0 && cur.pos ? cur.pos : null, fromGrow: cur.grow, returned: false });
      if (this.leaving.length > 3) this.leaving.shift();
    }
    if (next) this.leaving = this.leaving.filter((l) => l.item.id !== next.item.id);
    this.current = next ? { item: next.item, focus: next, phase: 'in', since: now, pos: null, grow: 0, centred: 0, seed: (hashId(next.item.id) % 1000) / 100 } : null;
    this.globe.focus(next ? next.item : null, now);
    if (!next) { this.terminal = null; this.contentKeyShown = ''; }
  }

  /** Unit-sphere positions of every globe item's pin, for the globe's point pass; moon items' pins go to their moons. */
  pins(): Float32Array | null {
    if (!this.pinsDirty) return null;
    this.pinsDirty = false;
    const onGlobe: HoloItem[] = [];
    const onMoons: MoonPin[] = [];
    for (const item of this.scene.orbit) {
      const weight = this.current?.item.id === item.id ? 1 : 0.6;
      const spec = moonSpec(item.moon);
      if (spec) onMoons.push({ moon: spec.id, lat: item.lat, lon: item.lon, weight });
      else onGlobe.push(item);
    }
    this.globe.setMoonPins(onMoons);
    const data = new Float32Array(onGlobe.length * 4);
    onGlobe.forEach((item, i) => {
      const p = latLonToXyz(item.lat, item.lon);
      data[i * 4] = p[0]; data[i * 4 + 1] = p[1]; data[i * 4 + 2] = p[2];
      data[i * 4 + 3] = this.current?.item.id === item.id ? 1 : 0.6;
    });
    return data;
  }

  private orbitOf(item: HoloItem): Orbit {
    let o = this.orbits.get(item.id);
    if (!o) {
      o = orbitFor(hashId(item.id));
      o.radius = ORBIT_R + (hashId(item.id + 'r') % 100) / 500;
      o.speed *= 0.6;
      this.orbits.set(item.id, o);
    }
    return o;
  }

  /** A moon item's small orbit round its moon, a little under twice the moon's radius out. */
  private moonOrbitOf(item: HoloItem, moonRadius: number): Orbit {
    let o = this.moonOrbits.get(item.id);
    if (!o) {
      o = orbitFor(hashId(item.id) ^ 0x5bd1e995);
      o.radius = moonRadius * (1.9 + (hashId(item.id + 'm') % 40) / 100);
      o.squash = Math.max(o.squash, 0.85);
      o.speed *= 0.7;
      this.moonOrbits.set(item.id, o);
    }
    return o;
  }

  /** Where an item is on its orbit at `now`, view space at the icons' scale. */
  private orbitPos(item: HoloItem, now: number, rot: Mat3, ratio: number): Vec3 {
    const moon = this.globe.moonBody(moonSpec(item.moon)?.id);
    if (moon) {
      const p = apply3(rot, orbitAt(this.moonOrbitOf(item, moon.spec.radius), now, 1));
      return [(moon.centre[0] + p[0]) * ratio, (moon.centre[1] + p[1]) * ratio, (moon.centre[2] + p[2]) * ratio];
    }
    return apply3(rot, orbitAt(this.orbitOf(item), now, this.spread));
  }

  /** Move a traveller on for this frame; false when a leaving one is home and its tendril gone. */
  private place(t: Traveller, now: number, rot: Mat3, ratio: number): boolean {
    const orbit = this.orbitPos(t.item, now, rot, ratio);
    if (t.phase === 'in') {
      if (t.pullAt === undefined || t.reachAt === undefined) {
        const done = Math.max(t.since, this.globe.turnDoneAt());
        t.reachAt = Math.max(t.since, done - REACH_MS * 0.5);
        t.pullAt = t.reachAt + REACH_MS;
      }
      if (now < t.pullAt) {
        t.pos = orbit;
        t.centred = 0;
        t.grow = now < t.reachAt ? 0 : easeOutCubic((now - t.reachAt) / REACH_MS);
        return true;
      }
      if (!t.launch) t.launch = orbit;
      const s = (now - t.pullAt) / TRAVEL_IN_MS;
      t.grow = 1;
      if (s >= 1) {
        t.phase = 'held';
        t.since = t.pullAt + TRAVEL_IN_MS;
        t.pos = [CENTRE[0], CENTRE[1], CENTRE[2]];
        t.centred = 1;
      } else {
        t.pos = swingPoint(t.launch, CENTRE, easeInOutCubic(s));
        t.centred = easeOutCubic(s);
      }
      return true;
    }
    if (t.phase === 'held') {
      t.pos = [CENTRE[0], CENTRE[1], CENTRE[2]];
      t.grow = 1;
      t.centred = 1;
      return true;
    }
    const elapsed = now - t.since;
    const travel = t.from ? TRAVEL_OUT_MS : 0;
    if (t.from && elapsed < travel) {
      const e = easeInOutCubic(elapsed / travel);
      t.pos = swingPoint(t.from, orbit, e);
      t.grow = 1;
      t.centred = 1 - e;
      return true;
    }
    if (!t.returned) { t.returned = true; this.born.set(t.item.id, now); }
    const r = (elapsed - travel) / RECEDE_MS;
    if (r >= 1) return false;
    t.pos = orbit;
    t.centred = 0;
    t.grow = (t.from ? 1 : t.fromGrow ?? 0) * (1 - easeInOutCubic(r));
    return true;
  }

  /**
   * The globe's per-frame call (from `Globe.use`, after it has turned and the moons have moved):
   * place the travellers, then write every trail and tendril into the intensity pass.
   */
  frame(f: GlobeFrame): void {
    const now = f.now;
    const rest = this.restScale || f.scale;
    const ratio = f.scale / rest;
    this.layoutRot.set(f.rot);
    this.layout = { now, rot: this.layoutRot, ratio };
    const rot = this.layoutRot;
    if (this.current) this.place(this.current, now, rot, ratio);
    this.leaving = this.leaving.filter((l) => this.place(l, now, rot, ratio));

    // The Workbench's camera on its way in: the orbit's light fades, and at nothing none is written.
    const orbit = f.fade ?? 1;
    if (orbit <= 0.004) return;
    // [orbit layer] Handed over: the trails and the tendril are the orbit layer's to draw.
    if (this.orbitHandover) return;
    const proj: Projection = { scale: rest, aspect: f.aspect, width: f.width, height: f.height, cam: f.cam };
    // TRAILS BY HOW MANY (2026-12-05): few satellites, up to 270 degrees each; many, shorter (workbench-orbits.ts `satelliteTrail`).
    const sats = this.scene.orbit;
    const whole = satelliteTrail(sats.length);
    for (let n = 0; n < sats.length; n++) this.trail(sats[n]!, f, proj, rot, ratio, whole, 1 + (this.inks[n] ?? -1));
    for (const t of [this.current, ...this.leaving]) {
      if (t && t.pos && t.grow > 0.002) this.tendril(t, f, proj, ratio);
    }
  }

  private trail(item: HoloItem, f: GlobeFrame, proj: Projection, rot: Mat3, ratio: number, whole: number, ink: number): void {
    const now = f.now;
    let fade = f.fade ?? 1;
    const cur = this.current;
    if (cur && cur.item.id === item.id && cur.reachAt !== undefined) fade *= 1 - clamp01((now - cur.reachAt) / (REACH_MS + TRAVEL_IN_MS * 0.5));
    for (const l of this.leaving) if (l.item.id === item.id && !l.returned) fade = 0;
    if (fade <= 0.01) return;
    let born = this.born.get(item.id);
    if (born === undefined) { born = now; this.born.set(item.id, now); }
    const moon = this.globe.moonBody(moonSpec(item.moon)?.id);
    if (moon) {
      const o = this.moonOrbitOf(item, moon.spec.radius);
      const c: Vec3 = [moon.centre[0] * ratio, moon.centre[1] * ratio, moon.centre[2] * ratio];
      pushTrail(f.light, proj, mul3(rot, o.tilt), c, o.radius * ratio, o.squash, o.phase + o.speed * now, o.phase + o.speed * born, f.reduced, ITEM_TRAIL_I * 0.85, ratio, fade, whole, ink);
      return;
    }
    const o = this.orbitOf(item);
    pushTrail(f.light, proj, mul3(rot, o.tilt), [0, 0, 0], o.radius * this.spread, o.squash, o.phase + o.speed * now, o.phase + o.speed * born, f.reduced, ITEM_TRAIL_I, ratio, fade, whole, ink);
  }

  /** The tendril from the item's pin (on the globe or its moon) to wherever the item is now. */
  private tendril(t: Traveller, f: GlobeFrame, proj: Projection, ratio: number): void {
    const s = this.globe.surfaceOf(t.item);
    const root: Vec3 = [s.point[0] * ratio, s.point[1] * ratio, s.point[2] * ratio];
    const centre: Vec3 = [s.centre[0] * ratio, s.centre[1] * ratio, s.centre[2] * ratio];
    tendrilSpine(root, t.pos!, centre, f.reduced ? 0 : f.now, t.seed, f.reduced ? 0 : 1, this.spine);
    let pulse = -1;
    const now = f.now;
    if (t.phase === 'in' && t.reachAt !== undefined && t.pullAt !== undefined) {
      // A bright band runs out along it as it reaches, and back in along it as it pulls.
      if (now < t.pullAt) pulse = clamp01((now - t.reachAt) / REACH_MS);
      else pulse = 1 - clamp01((now - t.pullAt) / TRAVEL_IN_MS);
    }
    const orbit = f.fade ?? 1;
    pushRibbon(f.light, proj, this.spine, t.grow, { i0: 0.95 * orbit, i1: 0.7 * orbit, w0: 2.6, w1: 1.3, pulse, globeR: ratio });
  }

  /** When no globe frame has come lately (a renderer that never called `Globe.use`): place things from the view. */
  private ensureLayout(view: View): Layout {
    const now = performance.now();
    if (this.layout && now - this.layout.now < 250) return this.layout;
    this.scratchLight.reset();
    this.frame({ now, quat: [0, 0, 0, 1], rot: view.rot, scale: view.scale, aspect: view.aspect, width: view.width, height: view.height, reduced: prefersReducedMotion(), light: this.scratchLight });
    return this.layout!;
  }

  private textureFor(item: HoloItem): WebGLTexture | null {
    const key = item.icon ? `icon:${item.id}` : `glyph:${item.kind}`;
    const have = this.textures.get(key);
    if (have) return have;
    if (!item.icon) {
      const tex = textureFrom(this.gl, paintGlyph(item.kind));
      this.textures.set(key, tex);
      return tex;
    }
    if (!this.loading.has(key)) {
      this.loading.add(key);
      const img = new Image();
      img.onload = () => {
        try { this.textures.set(key, textureFrom(this.gl, img)); } catch { /* keep the glyph */ }
        this.loading.delete(key);
      };
      img.onerror = () => { this.loading.delete(key); };
      img.src = item.icon;
    }
    // The glyph stands in until the icon has decoded.
    const glyphKey = `glyph:${item.kind}`;
    let glyph = this.textures.get(glyphKey);
    if (!glyph) { glyph = textureFrom(this.gl, paintGlyph(item.kind)); this.textures.set(glyphKey, glyph); }
    return glyph;
  }

  private drawSprite(texture: WebGLTexture, cx: number, cy: number, wPx: number, hPx: number, alpha: number, view: View, fx: SpriteFx = PLAIN): void {
    const gl = this.gl;
    const p = this.program;
    gl.uniform2f(p.uniforms['uCentre']!, cx, cy);
    gl.uniform2f(p.uniforms['uSize']!, (2 * wPx) / view.width, (2 * hPx) / view.height);
    gl.uniform1f(p.uniforms['uAlpha']!, alpha);
    gl.uniform1f(p.uniforms['uDesat']!, fx.desat);
    gl.uniform1f(p.uniforms['uBoost']!, fx.boost);
    gl.uniform1f(p.uniforms['uRim']!, fx.rim);
    gl.uniform1f(p.uniforms['uPad']!, fx.padPx > 0 ? fx.padPx / Math.max(1, wPx) : 0);
    gl.uniform2f(p.uniforms['uRimUv']!, fx.padPx / Math.max(1, wPx), fx.padPx / Math.max(1, hPx));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(p.uniforms['uTex']!, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /**
   * An icon at a view-space position, with its depth: far is small, dim and grey, near is large and
   * bright with a rim, behind the globe it is all but hidden. `centred` (0..1) blends to the centre
   * look. Whole pixels: the size is rounded and the quad's edges land on pixel boundaries.
   */
  private drawIcon(item: HoloItem, pos: Vec3, centred: number, touched: boolean, view: View, ratio: number): void {
    const tex = this.textureFor(item);
    if (!tex) return;
    const near = nearness(pos[2]);
    const occ = globeOcclusion(pos[0], pos[1], pos[2], ratio);
    const orbitSize = ICON_PX * (0.55 + 0.8 * near) * (touched ? 1.12 : 1);
    const orbitAlpha = (0.28 + 0.72 * near) * occ;
    const rimNear = clamp01((near - 0.55) / 0.45) * 0.9;
    const size = Math.max(4, Math.round(orbitSize + (ICON_PX * 1.6 - orbitSize) * centred));
    const alpha = (touched ? Math.max(orbitAlpha, 0.9 * occ) : orbitAlpha) * (1 - centred) + centred;
    const pxScale = Math.max(1, Math.round(view.height / 480));
    const fx: SpriteFx = {
      desat: (1 - near) * 0.65 * (1 - centred),
      boost: 0.85 + 0.3 * near * (1 - centred) + 0.15 * centred,
      rim: (touched ? Math.max(rimNear, 0.75) : rimNear) * occ * (1 - centred) + 0.35 * centred,
      padPx: pxScale
    };
    let ndc: readonly [number, number, number];
    if (view.cam) {
      // Through the Workbench's camera; nearer than its near plane is not drawn.
      if (!projectPoint(view.cam, pos[0], pos[1], pos[2], camIcon)) return;
      ndc = [camIcon[0]!, camIcon[1]!, pos[2]];
    } else {
      ndc = project(pos, view.scale, view.aspect);
    }
    // Snap so the quad's edges sit on device pixels.
    const left = Math.round(((ndc[0] + 1) * view.width) / 2 - size / 2);
    const top = Math.round(((ndc[1] + 1) * view.height) / 2 - size / 2);
    const cx = ((left + size / 2) * 2) / view.width - 1;
    const cy = ((top + size / 2) * 2) / view.height - 1;
    this.drawSprite(tex, cx, cy, size, size, alpha * (view.fade ?? 1), view, fx);
  }

  /** Prepare the centre panel's texture for this frame; skipped when the frame budget is spent. */
  private updateContent(now: number, allowPaint: boolean): { texture: WebGLTexture; w: number; h: number } | null {
    const t = this.current;
    if (!t || !t.focus) return null;
    const content = t.focus.content;
    const key = contentKey(content);
    if (content.type === 'wire') { this.contentKeyShown = key; return null; }
    let canvas: HTMLCanvasElement | null = null;
    let changed = false;
    if (content.type === 'paper') {
      const elapsedS = Math.max(0, (now - t.focus.since) / 1000);
      const scroll = content.scrollFrom + elapsedS * PAPER_LINES_PER_S;
      const pv = paintPaper(content, scroll, this.paperCache);
      if (pv.key !== this.paperKeyShown || key !== this.contentKeyShown) { canvas = pv.canvas; changed = true; this.paperKeyShown = pv.key; }
    } else if (content.type === 'terminal') {
      if (!this.terminal || this.terminal.key !== key.slice(5) || key !== this.contentKeyShown) this.terminal = new TerminalPlayer(content);
      if (this.terminal.update(Math.max(0, now - t.focus.since), now) || key !== this.contentKeyShown) { canvas = this.terminal.canvas; changed = true; }
    } else if (key !== this.contentKeyShown) {
      canvas = content.type === 'folder' ? paintFolder(content) : paintNone(content.title, t.item.kind);
      changed = true;
    }
    if (changed && canvas && (allowPaint || !this.contentTexture)) {
      this.contentTexture = textureFrom(this.gl, canvas, this.contentTexture);
      this.contentKeyShown = key;
    }
    if (!this.contentTexture) return null;
    const h = content.type === 'paper' ? PAPER_H : PANEL_H;
    return { texture: this.contentTexture, w: CONTENT_W, h };
  }

  private wireGeometry(): void {
    const t = this.current;
    if (!t?.focus || t.focus.content.type !== 'wire') return;
    const key = contentKey(t.focus.content);
    if (this.contentKeyShown === key && this.wireBuffer) return;
    const c = t.focus.content;
    const data = new Float32Array(c.edges.length * 8);
    let o = 0;
    for (const [a, b] of c.edges) {
      const va = c.verts[a]; const vb = c.verts[b];
      if (!va || !vb) continue;
      data[o++] = va[0]; data[o++] = va[1]; data[o++] = va[2]; data[o++] = 0.9;
      data[o++] = vb[0]; data[o++] = vb[1]; data[o++] = vb[2]; data[o++] = 0.9;
    }
    if (this.wireBuffer) this.gl.deleteBuffer(this.wireBuffer.buffer);
    this.wireBuffer = createBuffer(this.gl, data.subarray(0, o));
    this.wireCount = o / 4;
    this.contentKeyShown = key;
  }

  /**
   * Draw the layer onto the canvas (after post): every icon far to near (the travellers among them,
   * at the positions this frame's light was drawn from), the centre panel, and the queue plate.
   * `allowPaint` gates 2D repaints.
   */
  draw(view: View, allowPaint: boolean, spread: number): void {
    const gl = this.gl;
    this.restScale = view.scale;
    this.spread = spread;
    const L = this.ensureLayout(view);
    const now = L.now;
    const orbit = view.fade ?? 1;
    // Inside the globe (docs/14) the orbit is not drawn: this layer steps aside until it comes back out.
    if (orbit <= 0.004) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program.program);
    bindAttrib(gl, this.program.attribs['aPos']!, this.quad, 2);

    const travellers = [...this.leaving, ...(this.current ? [this.current] : [])];
    const moving = new Set(travellers.map((t) => t.item.id));
    const placed: { item: HoloItem; pos: Vec3; centred: number; touched: boolean }[] = [];
    for (const item of this.scene.orbit) {
      if (!moving.has(item.id)) placed.push({ item, pos: this.orbitPos(item, now, L.rot, L.ratio), centred: 0, touched: false });
    }
    for (const t of travellers) {
      if (!t.pos) continue;
      // A leaving item that has dropped out of the orbit fades as it gets home.
      if (t.phase === 'out' && t.returned && !this.scene.orbit.some((i) => i.id === t.item.id)) continue;
      placed.push({ item: t.item, pos: t.pos, centred: t.centred, touched: t === this.current || t.grow > 0.05 });
    }
    placed.sort((a, b) => a.pos[2] - b.pos[2]);
    // [orbit layer] Handed over: the icons are the orbit layer's cards.
    if (!this.orbitHandover) for (const p of placed) this.drawIcon(p.item, p.pos, p.centred, p.touched, view, L.ratio);

    const t = this.current;
    // [orbit layer] Handed over: what a file holds is on its card (its excerpt), not on a panel at the centre.
    if (!t || this.orbitHandover) { this.drawPlate(view); return; }

    // The panel, once the icon has arrived.
    const openFor = t.phase === 'held' ? now - t.since : 0;
    const open = t.phase === 'held' ? easeOutCubic(openFor / PANEL_OPEN_MS) : 0;
    if (open > 0) {
      const radiusPx = view.scale * view.height * 0.5;
      const maxW = radiusPx * 1.3;
      if (t.focus?.content.type === 'wire') {
        this.wireGeometry();
        if (this.wireBuffer && this.wireCount) {
          const spin = mul3(L.rot, mul3(rotationY(now * 0.0009), rotationX(0.4)));
          this.globe.useModel({ rot: spin, scale: view.scale * 0.45 * open, aspect: view.aspect, bands: [], rms: 0, gridAlpha: 1, pointSize: 2 });
          this.globe.drawLines(this.wireBuffer, this.wireCount, 0.9 * open * orbit, 1, [0.72, 0.96, 1]);
          gl.useProgram(this.program.program);
          bindAttrib(gl, this.program.attribs['aPos']!, this.quad, 2);
        }
      } else {
        const panel = this.updateContent(now, allowPaint);
        if (panel) {
          const integer = Math.max(1, Math.floor(maxW / panel.w));
          const w = panel.w * integer * open;
          const h = panel.h * integer * open;
          // Sit just above the centre so the icon's landing point is not covered by the title bar.
          this.drawSprite(panel.texture, 0, 0.02, w, h, (0.85 + 0.15 * open) * orbit, view);
        }
      }
    }
    this.drawPlate(view);
  }

  private drawPlate(view: View): void {
    const n = this.scene.queue;
    if (n <= 0) { return; }
    const text = `+${n}`;
    if (!this.plate || this.plate.text !== text) {
      const canvas = paintPlate(text);
      const texture = textureFrom(this.gl, canvas, this.plate?.texture ?? null);
      this.plate = { text, texture, w: canvas.width, h: canvas.height };
    }
    this.drawSprite(this.plate.texture, 0, -view.scale * 0.92 - 0.06, this.plate.w, this.plate.h, 0.55 * (view.fade ?? 1), view);
  }

  destroy(): void {
    const gl = this.gl;
    this.globe.attach(null);
    for (const t of this.textures.values()) gl.deleteTexture(t);
    this.textures.clear();
    if (this.contentTexture) gl.deleteTexture(this.contentTexture);
    if (this.plate) gl.deleteTexture(this.plate.texture);
    if (this.wireBuffer) gl.deleteBuffer(this.wireBuffer.buffer);
    gl.deleteBuffer(this.quad.buffer);
    gl.deleteProgram(this.program.program);
  }
}
