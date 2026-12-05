import type { HoloContent, HoloItem, HoloScene } from '@shared/holo-scene.js';
import { orbDisplacement } from '@shared/orb.js';
import {
  CARD, CARD_FORM, CardInk, cardIcon, cardScale, cardWidth, clipFolder, clipName, excerptOf, formHeight, formOf, formWidth, layoutCard, layoutPad, parallaxPx,
  sizeAt, stripLabel, stripOf, sweepRow, GLYPH_W, type CardExcerpt, type CardFace, type CardIcon, type CardStrip
} from '@shared/workbench-cards.js';
import { cameraPose, clamp01, createPose, projectPoint, type CameraPose } from '@shared/workbench-camera.js';
import { Director, advanceOrbits, createSceneFeed, feedScene, fileOf, summonFile } from '@shared/workbench-director.js';
import { M } from '@shared/workbench-motion.js';
import {
  DASHES, GHOST, GONE, LineBatch, ORBIT_COUNT, ORBIT_GAIN, ORBIT_LAG, ORBIT_REG, ORBIT_Z, OrbitRing, Polyline, SAT, SPINE_FLOATS, SPINE_SEGMENTS, TRAIL_FADE, TRAIL_GAP,
  TRAIL_LEAD, TRAIL_STEP, apsisLag, createOrbitView, cutDash, cutDashes, cutTick, depthGain, depthGainR, insideFrame, insideTheta, lapAngle, lapDir, orbitPoint, orbitPointR,
  orbitRate, outsideE, prepareView, reverseSpine, sightGain, spineIntoR, spinePoint, stageOf, trailSpan, SPINE_IN, INK_STEP, assignInks, type DashStyle, type OrbitFile
} from '@shared/workbench-orbits.js';
import { WB_STEP_MS } from '@shared/workbench-sim.js';
import { CardLayer, type CardPlace } from './card-layer.js';
import { createProgram, type Program } from './gl.js';
import { GLOBE_PROGRAMS, LightWriter, pushRibbon, type Globe, type Projection, type RibbonStyle } from './globe.js';
import type { SceneLayer } from './scene.js';
import type { CardSource, WorkbenchController } from './workbench.js';
import { MARK } from './workbench-marks.js';
import type { CardRects } from './world-layer.js';

/**
 * The orbit layer (docs/14-WORKBENCH.md § The orbit): the Workbench's eight satellites, drawn.
 *
 * In Workbench mode (the window fills a display, or the camera is anywhere but at rest outside) this
 * layer stands in for the old orbit: scene.ts's icons, their trails, the tendril to the centre and
 * the centre panel are handed over (`orbitHandover`), and so are the moons' trails in globe.ts. Out of Workbench mode
 * it draws nothing and touches no GL state, and the orb is the picture it was (the captured
 * comparison of docs/14 § Proof still holds, byte for byte).
 *
 * WHAT FEEDS IT. One thing: the scene main pushes on `hologram:scene` (`setScene`), which is the
 * activity feed's account of real files really touched. The pure half decides what that means
 * (workbench-director.ts `feedScene`: a new focus is a touch; the first scene is simply what is
 * there). Nothing here reads a file, and a card's excerpt is the contents the feed sent for that
 * file or nothing.
 *
 * THE CLOCK. Every position is read off the Workbench's one simulation clock (workbench-sim.ts):
 * this layer adds the frame's time to its own count only while that clock runs, at that clock's
 * rate, and takes its time whenever the two disagree, so pausing, slowing and scrubbing the
 * simulation pause, slow and scrub the orbits.
 *
 * WHERE THE LAYERS MEET (2026-11-30).
 *   - A CARD CAN BE PICKED. The controller asks `cardAt` what card the ray is on (the nearest of them,
 *     from the rectangles of the last frame drawn) before it asks the wall: a card is in front of the
 *     wall, so it takes the ray, as it covers what is behind it.
 *   - CHOOSING A FILE BRINGS UP ITS CARD, by this layer's own machinery (`summon`): one already in
 *     orbit is reached by a tendril from its place on the wall and opens; one that is not is admitted
 *     to the ring with a flight (the spine reaches, latches, pulls it up), the oldest going home if
 *     all eight are taken, and opens when it arrives. The card says what is true of it: `IDLE`, and
 *     of its contents `TOUCHED - NOT OPENED HERE` unless the feed sent them. Nothing is read.
 *   - HOVER, CHOICE AND THE OPTIONS RING on a card are the wall's own, fitted to a card's shape: one
 *     outline that swells out as the ray arrives, a double outline round the one chosen, eight pieces
 *     that open outward for the options ring. The same weights, the same springs (the hover is the
 *     motion engine's, the ring the simulation's), drawn over the card, as the wall's are over a tile.
 *   - WHICH YIELDS (world-layer.ts has the rule): an idle card under the ray's plate gives way and is
 *     drawn as a ghost; an open or busy one never does, and the plate goes elsewhere.
 *
 * WHAT IT DRAWS, all of it light in the intensity pass (so the post pass dithers every pixel of it
 * onto the same blues, and it is made of the same blocks as the globe at any fraction):
 *
 *   trajectories  each orbit as dashes of whole pixels that start at fixed points of the orbit and
 *                 are an exact number of pixels long (workbench-orbits.ts `cutDashes`), drawn as
 *                 GL_LINES between pixel centres: nothing antialiased, nothing between two pixels,
 *                 nothing that changes length as the camera moves. A solid runner behind each
 *                 satellite, longer the faster it is going; a highlight that runs up the dashes to
 *                 it; dots ahead of it; ticks at the apsides; a dash language per state. The line
 *                 shader hides them behind the sphere per pixel, and beyond the wall from inside.
 *   tendrils      the orb's spine, on the existing machinery: globe.ts `pushRibbon` draws it (with
 *                 the one hook this layer added, `RibbonStyle.shade`), and the spine is the same
 *                 curve as `tendrilSpine`. It reaches from the slot to the file's place, latches
 *                 (four corners closing on the pin), the file rides it up, and it lets go from the
 *                 far end. A file already in orbit is reached where it is, from its own pin.
 *   cards         card-layer.ts, far to near.
 *
 * The frame loop allocates nothing here except inside `pushRibbon` (four small arrays per live
 * tendril, as it always has). That is held in the window, not only in a test of the pure half
 * (tools/workbench-probe.mjs combined): a fraction handed to a method that was not inlined is put in
 * a box on the heap, so the thousand points a frame of the trajectories take their fractions from
 * registers (`ORBIT_REG`, and `reg` here) and are called with whole numbers only.
 */

/** INKS (2026-12-05): a trail's ink rides its depth, this much a step (a depth is a few units, never near half of it). */
const INK_DEPTH = 1024;

const LINE_VERTEX = `#version 300 es
precision highp float;
in vec4 aV;
uniform vec2 uTarget;
out float vI;
out float vW;
flat out int vInk;
void main() {
  vI = aV.z;
  // INKS (2026-12-05, docs/14 § Islands and inks): the depth carries the ink, ${INK_DEPTH} a step (0: none).
  float ink = floor((aV.w + ${(INK_DEPTH / 2).toFixed(1)}) / ${INK_DEPTH.toFixed(1)});
  vW = aV.w - ink * ${INK_DEPTH.toFixed(1)};
  vInk = int(ink);
  // Whole pixels in, pixel centres out: a line between two centres lights exactly the pixels between them.
  gl_Position = vec4((aV.xy + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);
}`;

const LINE_FRAGMENT = `#version 300 es
precision highp float;
in float vI;
in float vW;
flat in int vInk;
uniform vec2 uTarget;
uniform vec4 uLens;
uniform float uClear;
out vec4 o;
void main() {
  // packages/shared/workbench-orbits.ts sightGain, per pixel: the fragment is at eye + d * depth.
  vec2 ndc = gl_FragCoord.xy / uTarget * 2.0 - 1.0;
  vec3 d = vec3(ndc.x * uLens.x, ndc.y * uLens.y, -1.0);
  float a = dot(d, d);
  float b = -uLens.z;
  float c = uLens.z * uLens.z - uLens.w * uLens.w;
  float disc = b * b - a * c;
  float g = 1.0;
  if (disc > 0.0) {
    float r = sqrt(disc);
    float far = (-b + r) / a;
    float near = (-b - r) / a;
    if (c <= 0.0) { if (far < vW) g = ${GHOST.toFixed(2)}; }
    else if (far > 0.0 && far < vW) g = ${GHOST.toFixed(2)};
    else if (near > 0.0 && near < vW) g = ${GHOST.toFixed(2)} + ${(1 - GHOST).toFixed(2)} * uClear;
  }
  float i = vI * g;
  // An inked trail, as globe.ts LIGHT_FRAGMENT writes one: post.ts reads the ink back.
  if (vInk > 0) {
    float a = float(vInk - 1) * ${INK_STEP.toFixed(7)};
    o = vec4(i, i * (1.0 - cos(a)), i * (1.0 - sin(a)), i);
    return;
  }
  o = vec4(i, i, i, i);
}`;

/** The line program's sources, for the test that holds them to the rule. */
export const ORBIT_LINE_PROGRAM = { vertex: LINE_VERTEX, fragment: LINE_FRAGMENT, attribs: ['aV'], uniforms: ['uTarget', 'uLens', 'uClear'] } as const;

/** How bright the lines are before depth: a trail on the near side is about a grid line. */
const LIGHT = Object.freeze({
  /** The lap all the way round, where the trail is not. */
  track: 0.34,
  trail: 0.78,
  trailActive: 1,
  runner: 1,
  lead: 0.7,
  tick: 1.4,
  rail: 0.9,
  back: 0.7,
  moon: 0.5,
  moonTrack: 0.22,
  latch: 1.2,
  ripple: 0.9,
  /** The highlight that runs up a trail: how much it adds at its middle, how wide it is, how many times the satellite's speed it goes. */
  chase: 1.6,
  chaseWidth: 9 * (Math.PI / 180),
  chaseSpeed: 14,
  /** The runner is the stretch of lap the satellite covered in this long. */
  runnerMs: 2400
});
const LEAD_DASH: DashStyle = { every: 1, on: 1, alt: 1 };
const DEG = Math.PI / 180;
const BODIES = ORBIT_COUNT * 2;
const easeOut = (x: number): number => 1 - Math.pow(1 - clamp01(x), 3);

/** One card on the picture, for a probe to find it by: not read by the frame loop. */
export interface OrbitCardInfo {
  slot: number;
  leaving: boolean;
  id: string;
  name: string;
  phase: number;
  strip: CardStrip;
  form: number;
  /** Picture pixels, origin top left: x, y, width, height (the card and its ring). */
  rect: [number, number, number, number];
}

/** The plates the world layer drew last frame: picture pixels, x, y from the top, w, h, four a plate. */
export interface PlateRects { readonly plates: Int32Array; plateCount: number }

/** How much of its light an idle card keeps while a plate lies over it. */
const YIELD_GAIN = 0.3;

export class OrbitLayer implements CardSource, CardRects {
  /** The pure half: the eight files and their lives, and what is let fly. */
  readonly ring = new OrbitRing();
  /** The world layer's plates, which an idle card gives way to; null: there are none. */
  plates: PlateRects | null = null;
  /** A file left the wall for its orbit, or came back to its place: for the sound. `x`: where on the canvas, NDC. */
  onFlight: ((kind: 'lift' | 'return', x: number) => void) | null = null;
  readonly bodies = ORBIT_COUNT * 2;
  readonly director = new Director();
  private feed = createSceneFeed();
  /** False only for measuring: the layer then draws nothing and hands nothing over, so its cost is a difference. */
  enabled = true;
  private readonly cards: CardLayer;
  private readonly lineProgram: Program;
  private readonly lineVao: WebGLVertexArrayObject;
  private readonly lineBuffer: WebGLBuffer;
  private lineCapacity = 0;
  private readonly lightProgram: Program;
  private readonly lightVao: WebGLVertexArrayObject;
  private readonly lightBuffer: WebGLBuffer;
  private lightCapacity = 0;

  /** Simulation time, ms: the Workbench's clock, with this frame's remainder. */
  private clock = 0;
  private frames = 0;
  private engaged = false;
  private wasEngaged = false;
  /** The Workbench has the window, and what is selected in it. */
  private active = false;
  private selectedId: string | null = null;
  private selectedItem: HoloItem | null = null;
  /** Every item this layer has been shown, by id: a card's file as the item the feed (or he) gave. */
  private readonly itemsById = new Map<string, HoloItem>();
  private dtMs = 0;
  private on = false;
  private reduced = false;
  private focusId: string | null = null;
  private lastContent: HoloContent | null = null;
  private readonly excerpts = new Map<string, CardExcerpt>();

  private readonly view = createOrbitView();
  private readonly rest: CameraPose = createPose();
  private pose: CameraPose = this.rest;
  private readonly lines = new LineBatch(4096);
  private readonly front = new LineBatch(128);
  private readonly light = new LightWriter(2048);
  private readonly poly = new Polyline(192);
  private readonly ink = new CardInk(512);
  private readonly proj: Projection = { scale: 1, aspect: 1, width: 1, height: 1, cam: null };
  private readonly style: RibbonStyle;
  private readonly spines = new Float32Array(BODIES * SPINE_FLOATS);
  private readonly spineRev = new Float32Array(SPINE_FLOATS);
  /** One view of `spines` per body, made once: a subarray per frame would be an allocation per frame. */
  private readonly spineViews: Float32Array[] = [];
  private readonly hasSpine = new Uint8Array(BODIES);

  // Per body: residents 0..7, the files that left 8..15.
  private readonly pads = new Float64Array(ORBIT_COUNT * 3);
  private readonly homes = new Float64Array(BODIES * 3);
  private readonly world = new Float64Array(BODIES * 3);
  private readonly pix = new Int32Array(BODIES * 2);
  private readonly ndc = new Float32Array(BODIES * 2);
  private readonly depth = new Float32Array(BODIES);
  private readonly gain = new Float32Array(BODIES);
  private readonly lifted = new Float32Array(BODIES);
  private readonly presence = new Float32Array(BODIES);
  private readonly shown = new Uint8Array(BODIES);
  private readonly order = new Int8Array(BODIES);
  private ordered = 0;
  private readonly rects = new Int32Array(BODIES * 4);
  /** The card's plate alone (not its ring or its rise), picture pixels, x, y from the top, w, h; w is 0 when it is not on the picture. */
  private readonly plate = new Int32Array(BODIES * 4);
  /** Per body: its name can be read (it is the file's label); it does not yield (open, or being worked on); how far it has given way to a plate. */
  private readonly readable = new Uint8Array(BODIES);
  private readonly holds = new Uint8Array(BODIES);
  private readonly yielding = new Float32Array(BODIES);
  private readonly wasPhase = new Uint8Array(ORBIT_COUNT);
  // A card's form and the size it is changing from and to.
  private readonly form = new Uint8Array(BODIES);
  private readonly fromW = new Int16Array(BODIES);
  private readonly fromH = new Int16Array(BODIES);
  private readonly toW = new Int16Array(BODIES);
  private readonly toH = new Int16Array(BODIES);
  private readonly sizedAt = new Float64Array(BODIES);
  // What a card says: made when the file arrives, read every frame.
  private readonly faceFile: (OrbitFile | null)[] = new Array<OrbitFile | null>(BODIES).fill(null);
  private readonly titles: string[] = new Array<string>(BODIES).fill('');
  private readonly longTitles: string[] = new Array<string>(BODIES).fill('');
  private readonly wheres: string[] = new Array<string>(BODIES).fill('');
  private readonly icons: CardIcon[] = new Array<CardIcon>(BODIES).fill({ rows: [], tag: '' });
  private readonly strips: CardStrip[] = new Array<CardStrip>(BODIES).fill('idle');
  private titleChars = 0;
  // A file that has just got home: a ripple on its place.
  private readonly wasLeaving = new Uint8Array(ORBIT_COUNT);
  private readonly rippleFile: (OrbitFile | null)[] = new Array<OrbitFile | null>(ORBIT_COUNT).fill(null);
  private readonly rippleAt = new Float64Array(ORBIT_COUNT);

  private readonly face: CardFace = {
    slot: 0, title: '', longTitle: '', icon: { rows: [], tag: '' }, strip: 'idle', label: 'IDLE', burst: 0, stateMs: 0, idleMs: 0, w: 0, h: 0, open: false,
    unfolding: false, excerpt: null, where: '', baseX: 0, rise: CARD.rise, based: false, t: 0, reduced: false
  };
  private readonly place: CardPlace = { x: 0, baseY: 0, k: 1, h: 0, rise: 0, depth: 1, gain: 1, solid: 1, sweep: -99, backX: 0, backY: 0, frontX: 0, frontY: 0 };
  private readonly p3 = new Float64Array(3);
  private readonly q3 = new Float64Array(3);
  /** Registers for this layer's own hot calls: [0] the light of the next `sample`, [1] this frame's trail span, [2] the picture's edge margin. */
  private readonly reg = new Float64Array(4);
  /** INKS (2026-12-05): each slot's trail ink (workbench-orbits.ts `assignInks`, -1 none), the ids it was given, and the next `sample`'s, as a depth offset. */
  private readonly inks = new Int8Array(ORBIT_COUNT);
  private readonly inkIds: (string | null)[] = new Array<string | null>(ORBIT_COUNT).fill(null);
  private inkW = 0;
  private readonly pn: [number, number, number] = [0, 0, 1];
  private readonly pv: [number, number, number] = [0, 0, 1];
  // This frame's surface, as globe.ts deforms it.
  private bands: readonly number[] = [];
  private rms = 0;
  private width = 1;
  private height = 1;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly globe: Globe, private readonly scene: SceneLayer, private readonly workbench: WorkbenchController) {
    this.cards = new CardLayer(gl);
    for (let b = 0; b < BODIES; b++) this.spineViews.push(this.spines.subarray(b * SPINE_FLOATS, (b + 1) * SPINE_FLOATS));
    const L = ORBIT_LINE_PROGRAM;
    this.lineProgram = createProgram(gl, L.vertex, L.fragment, [...L.attribs], [...L.uniforms]);
    const P = GLOBE_PROGRAMS.light;
    this.lightProgram = createProgram(gl, P.vertex, P.fragment, [...P.attribs], [...P.uniforms]);
    const make = (program: Program): [WebGLVertexArrayObject, WebGLBuffer] => {
      const vao = gl.createVertexArray();
      const buffer = gl.createBuffer();
      if (!vao || !buffer) throw new Error('COULD NOT CREATE THE ORBIT LAYER');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(program.attribs['aV']!);
      gl.vertexAttribPointer(program.attribs['aV']!, 4, gl.FLOAT, false, 0, 0);
      return [vao, buffer];
    };
    [this.lineVao, this.lineBuffer] = make(this.lineProgram);
    [this.lightVao, this.lightBuffer] = make(this.lightProgram);
    // Their own vertex arrays: nothing this layer enables is left on for the globe's draws.
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    // The tendril's light by depth and by what the sphere hides, for the camera this layer draws through.
    this.style = { i0: 0.95, i1: 0.7, w0: 2.4, w1: 1.2, pulse: -1, globeR: 1, shade: (x, y, z) => this.shade(x, y, z) };
  }

  private shade(x: number, y: number, z: number): number {
    const s = this.view.stage;
    const near = 0.35 + 0.65 * clamp01((z / 1.6) * 0.5 + 0.5);
    return (near + (1 - near) * s) * sightGain(this.pose.eye[2]!, x, y, z, this.pose.sphere, this.pose.insideMix);
  }

  /* ────────────────────────── the feed ────────────────────────── */

  /** The scene main pushed: the only thing this layer is fed. */
  setScene(scene: HoloScene): void {
    feedScene(this.feed, scene, this.clock, this.ring, this.director, this.selectedId);
    const focus = scene.focus;
    // The items, by id: what a card's file is when the ray finds it. Kept for what is in the ring or the scene, no more.
    const keep = this.itemsById;
    for (const id of [...keep.keys()]) if (this.ring.slotOf(id) < 0 && id !== this.selectedId) keep.delete(id);
    for (const item of scene.orbit) keep.set(item.id, item);
    if (focus) keep.set(focus.item.id, focus.item);
    this.focusId = focus ? focus.item.id : null;
    if (focus && focus.content !== this.lastContent) {
      this.lastContent = focus.content;
      this.excerpts.delete(focus.item.id);
      this.excerpts.set(focus.item.id, excerptOf(focus.content, focus.item.kind));
      if (this.excerpts.size > 32) this.excerpts.delete(this.excerpts.keys().next().value!);
    }
  }

  /** Forget everything: the next scene is read as the first (the window's feed started again). */
  reset(): void {
    this.ring.clear();
    this.director.reset();
    this.feed = createSceneFeed();
    this.excerpts.clear();
    this.lastContent = null;
    this.focusId = null;
    this.toW.fill(0); this.toH.fill(0); this.form.fill(0);
    this.rippleFile.fill(null);
    this.wasLeaving.fill(0);
    this.wasPhase.fill(0);
    this.itemsById.clear();
    this.plate.fill(0); this.readable.fill(0); this.holds.fill(0); this.yielding.fill(0);
    this.ordered = 0;
  }

  /* ────────────────────────── where the layers meet ────────────────────────── */

  /**
   * He chose a file: its card comes up, by the ring's own machinery. One of the eight already: a
   * tendril reaches to it from its place and it opens. Not one of them: it is admitted with a flight
   * (the oldest idle one goes home if the ring is full). The feed's director is not asked: its caps
   * are for what JARVIS touches, and this is the owner's own hand. Nothing is read: the card shows
   * what the feed sent for the file, or says it has not been opened here.
   */
  summon(item: HoloItem): void {
    this.itemsById.set(item.id, item);
    summonFile(this.ring, fileOf(item), this.clock);
  }

  /** `CardSource`: the body of the card the ray is on, the nearest of them, from the last frame drawn; -1 for none. */
  cardAt(ray: Float64Array): number {
    if (!this.on) return -1;
    const x = (ray[0]! * 0.5 + 0.5) * this.width;
    const y = (1 - (ray[1]! * 0.5 + 0.5)) * this.height;
    const r = this.plate;
    // Far to near in `order`: asked from the near end.
    for (let a = this.ordered - 1; a >= 0; a--) {
      const b = this.order[a]!;
      if (b >= ORBIT_COUNT || !this.readable[b]) continue;
      const o = b * 4;
      if (x >= r[o]! - 2 && x < r[o]! + r[o + 2]! + 2 && y >= r[o + 1]! - 2 && y < r[o + 1]! + r[o + 3]! + 2) return b;
    }
    return -1;
  }

  cardItem(body: number): HoloItem | null {
    const file = body >= 0 && body < ORBIT_COUNT ? this.ring.files[body] : null;
    return file ? this.itemsById.get(file.id) ?? null : null;
  }

  cardCentre(body: number, out: Float64Array): void {
    const o = body * 4, r = this.plate;
    out[0] = ((r[o]! + r[o + 2]! / 2) / Math.max(1, this.width)) * 2 - 1;
    out[1] = 1 - ((r[o + 1]! + r[o + 3]! / 2) / Math.max(1, this.height)) * 2;
  }

  hasCard(id: string): boolean {
    const slot = this.ring.slotOf(id);
    return slot >= 0 && this.on && this.plate[slot * 4 + 2]! > 0;
  }

  /** `CardRects`: body `b`'s plate into `out`; false when it has none on the picture. */
  cardRect(b: number, out: Int32Array): boolean {
    const o = b * 4, r = this.plate;
    if (!this.on || r[o + 2]! <= 0) return false;
    out[0] = r[o]!; out[1] = r[o + 1]!; out[2] = r[o + 2]!; out[3] = r[o + 3]!;
    return true;
  }

  cardHolds(b: number): boolean { return this.holds[b] === 1; }

  cardNames(id: string): boolean {
    const slot = this.ring.slotOf(id);
    return slot >= 0 && this.on && this.readable[slot] === 1;
  }

  /* ────────────────────────── once a frame ────────────────────────── */

  /**
   * Every frame, whatever is drawn: keep the ring on the one clock. Returns whether the layer is on
   * (Workbench mode), and tells the old orbit to stand aside while it is.
   */
  step(dtMs: number, engaged: boolean, reduced: boolean): boolean {
    const sim = this.workbench.sim;
    if (!sim.paused) this.clock += Math.min(100, Math.max(0, dtMs)) * sim.rate;
    // Their clock is the clock: after a scrub, a reset, or the first frame, take its time.
    if (Math.abs(this.clock - sim.time) > 3 * WB_STEP_MS) this.clock = sim.time;
    this.reduced = reduced;
    this.ring.reduced = reduced;
    advanceOrbits(this.ring, this.director, this.clock);
    this.frames++;
    this.dtMs = dtMs;
    this.active = this.workbench.active;
    this.wasEngaged = engaged;
    this.engaged = engaged;
    this.on = this.enabled && (engaged || this.active);
    // What he chose: read off the controller, the item itself. A new choice brings its card up.
    const chosen = this.workbench.selectedItem;
    if (chosen !== this.selectedItem) {
      this.selectedItem = chosen;
      this.selectedId = chosen ? chosen.id : null;
      if (chosen && this.on) this.summon(chosen);
    }
    // [handover] The old icons, trails and tendrils stand aside for this layer, and come back when it goes.
    this.globe.orbitHandover = this.on;
    this.scene.orbitHandover = this.on;
    return this.on;
  }

  /** A point of the picture for body `body`'s world point (`world`): whole pixels (x right, y up), NDC and depth. False behind the eye. */
  private project(body: number): boolean {
    const o = body * 3;
    const ok = projectPoint(this.pose, this.world[o]!, this.world[o + 1]!, this.world[o + 2]!, this.q3);
    const nx = this.q3[0]!, ny = this.q3[1]!;
    this.ndc[body * 2] = nx;
    this.ndc[body * 2 + 1] = ny;
    this.pix[body * 2] = Math.floor((nx * 0.5 + 0.5) * this.width);
    this.pix[body * 2 + 1] = Math.floor((ny * 0.5 + 0.5) * this.height);
    this.depth[body] = this.q3[2]!;
    return ok;
  }

  /** Where a file's place is this frame, world space: its pin on the living surface, as globe.ts draws it. */
  private home(file: OrbitFile, out: Float64Array, o: number): void {
    const pose = this.pose;
    const m = this.view.rot;
    if (file.moon) {
      for (const moon of this.globe.moons) {
        if (moon.spec.id !== file.moon) continue;
        const la = file.lat * DEG, lo = file.lon * DEG;
        const dx = Math.cos(la) * Math.sin(lo), dy = Math.sin(la), dz = Math.cos(la) * Math.cos(lo);
        const mm = moon.mat, c = moon.centre, r = moon.spec.radius;
        const ox = c[0] + (mm[0]! * dx + mm[3]! * dy + mm[6]! * dz) * r;
        const oy = c[1] + (mm[1]! * dx + mm[4]! * dy + mm[7]! * dz) * r;
        const oz = c[2] + (mm[2]! * dx + mm[5]! * dy + mm[8]! * dz) * r;
        // Inside, the moons are beyond the glass: its file comes through the wall where its moon is.
        const l = Math.sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]) || 1;
        const k = (pose.sphere * 0.985) / l;
        const s = this.view.stage;
        out[o] = ox + (c[0] * k - ox) * s; out[o + 1] = oy + (c[1] * k - oy) * s; out[o + 2] = oz + (c[2] * k - oz) * s;
        return;
      }
    }
    const la = file.lat * DEG, lo = file.lon * DEG;
    const n = this.pn, v = this.pv;
    // Inside, the surface is drawn with its longitude flipped (workbench-camera.ts `mirror`): so is the pin.
    n[0] = Math.cos(la) * Math.sin(lo) * pose.mirror; n[1] = Math.sin(la); n[2] = Math.cos(la) * Math.cos(lo);
    v[0] = m[0]! * n[0] + m[3]! * n[1] + m[6]! * n[2];
    v[1] = m[1]! * n[0] + m[4]! * n[1] + m[7]! * n[2];
    v[2] = m[2]! * n[0] + m[5]! * n[1] + m[8]! * n[2];
    // globe.ts `distortSurface`: the orb's displacement along the normal, then the bands by latitude.
    const bandF = (Math.abs(Math.asin(Math.max(-1, Math.min(1, n[1])))) / (Math.PI / 2)) * 8;
    const b0 = Math.min(7, Math.max(0, Math.floor(bandF)));
    const b1 = Math.min(7, b0 + 1);
    const f = bandF - Math.floor(bandF);
    const hb = (this.bands[b0] ?? 0) * (1 - f) + (this.bands[b1] ?? 0) * f;
    const kk = 1 + orbDisplacement(n, v, this.globe.orb.drive);
    const sx = kk * (1 + 0.24 * hb) * pose.sphere;
    const px = n[0] * sx, py = n[1] * kk * (1 + 0.16 * this.rms) * pose.sphere, pz = n[2] * sx;
    out[o] = m[0]! * px + m[3]! * py + m[6]! * pz;
    out[o + 1] = m[1]! * px + m[4]! * py + m[7]! * pz;
    out[o + 2] = m[2]! * px + m[5]! * py + m[8]! * pz;
  }

  /** The spine between a file's place on the sphere and its slot's place on the orbit, for body `b`: kept for this frame. */
  private spineFor(b: number, file: OrbitFile, slot: number): Float32Array {
    const spine = this.spineViews[b]!;
    const h = this.homes, p = this.pads;
    this.home(file, h, b * 3);
    // Outside it swings round the globe, as the tendril always has; inside the way is open, and it bows a little toward the viewer.
    const lift = 1 - 1.25 * this.view.stage;
    const g = SPINE_IN;
    g[0] = h[b * 3]!; g[1] = h[b * 3 + 1]!; g[2] = h[b * 3 + 2]!; g[3] = p[slot * 3]!; g[4] = p[slot * 3 + 1]!; g[5] = p[slot * 3 + 2]!; g[6] = 0; g[7] = 0; g[8] = 0;
    g[9] = this.reduced ? 0 : this.clock; g[10] = slot * 1.7 + (b >= ORBIT_COUNT ? 3.1 : 0); g[11] = this.reduced ? 0 : 1; g[12] = lift;
    spineIntoR(spine);
    this.hasSpine[b] = 1;
    return spine;
  }

  /** What a card says, made once when the file takes the place. */
  private say(b: number, file: OrbitFile, chars: number): void {
    if (this.faceFile[b] === file && this.titleChars === chars) return;
    this.faceFile[b] = file;
    this.titles[b] = clipName(file.name, chars);
    this.longTitles[b] = clipName(file.name, 24);
    this.wheres[b] = clipFolder(file.path, 27);
    this.icons[b] = cardIcon(file.path, file.kind);
  }

  /**
   * Draw the layer into the intensity target, `w` x `h` picture pixels, after the globe's pins.
   * `bands` and `rms` are what the globe's surface was deformed by this frame.
   */
  draw(w: number, h: number, bands: readonly number[], rms: number): void {
    const frame = this.globe.lastFrame;
    if (!this.on || !frame) return;
    const ring = this.ring;
    const t = this.clock;
    const reduced = this.reduced;
    const pose = this.engaged ? this.workbench.pose : cameraPose(0, 1, w / Math.max(1, h), this.rest);
    this.pose = pose;
    this.width = w; this.height = h; this.bands = bands; this.rms = rms;
    const stage = this.engaged ? stageOf(pose.enter) : 0;
    const k = cardScale(w, h);
    const cw = cardWidth(Math.floor(w / k));
    const chars = Math.floor((cw - 2 * CARD.pad - CARD.icon - 3) / GLYPH_W);
    // The post pass fades the last pixels of the picture to black: a card keeps clear of them.
    const edge = 2 + Math.max(8, 0.025 * Math.min(w, h));
    insideFrame(w / Math.max(1, h), this.workbench.sim.radius, w / 2, h / 2, (cw / 2 + 5) * k + edge, (CARD.fullH + CARD.rise + 6) * k + edge, (CARD.ringRy + 5) * k + edge, cw * k, this.view.frame);
    prepareView(this.view, t, stage, frame.rot);
    const view = this.view;
    this.lines.reset(); this.front.reset(); this.light.reset(); this.cards.begin();
    this.proj.aspect = w / Math.max(1, h); this.proj.width = w; this.proj.height = h; this.proj.cam = pose;
    this.hasSpine.fill(0);

    /* ── where everything is ── */
    for (let i = 0; i < ORBIT_COUNT; i++) {
      orbitPoint(view, i, 0, this.pads, i * 3);
      for (let which = 0; which < 2; which++) {
        const b = which * ORBIT_COUNT + i;
        const file = which === 0 ? ring.files[i] : ring.leavers[i];
        const there = file ? (which === 0 ? ring.presence(i, t) : ring.leaverPresence(i, t)) : 0;
        this.presence[b] = there;
        this.shown[b] = 0;
        if (!file || there <= 0.01) continue;
        this.say(b, file, chars);
        const up = which === 0 ? ring.lifted(i, t) : ring.leaverLifted(i, t);
        this.lifted[b] = up;
        const o = b * 3;
        const flying = up < 1 || (which === 0 && ring.spineGrow(i, t) > 0.002);
        if (flying) {
          const spine = this.spineFor(b, file, i);
          spinePoint(spine, up, this.world, o);
        }
        if (up >= 1) { this.world[o] = this.pads[i * 3]!; this.world[o + 1] = this.pads[i * 3 + 1]!; this.world[o + 2] = this.pads[i * 3 + 2]!; }
        if (!this.project(b)) continue;
        ORBIT_REG[ORBIT_Z] = this.world[o + 2]!;
        depthGainR(view, i);
        this.gain[b] = ORBIT_REG[ORBIT_GAIN]! * there;
        this.shown[b] = 1;
      }
      // A tendril to a file already in orbit: from its pin to its card.
      if (ring.phase(i) === SAT.orbit && ring.linkGrow(i, t) > 0.002 && ring.files[i] && !this.hasSpine[i]) this.spineFor(i, ring.files[i]!, i);
      // A file that has just got home leaves a ripple on its place.
      const going = ring.leaving(i);
      if (this.wasLeaving[i] === GONE.back && going === GONE.none && this.faceFile[ORBIT_COUNT + i]) {
        this.rippleFile[i] = this.faceFile[ORBIT_COUNT + i]!; this.rippleAt[i] = t;
        if (this.onFlight) this.onFlight('return', this.ndc[(ORBIT_COUNT + i) * 2]!);
      }
      this.wasLeaving[i] = going;
      // The pull has begun: the file has left the wall.
      const phase = ring.phase(i);
      if (phase === SAT.lift && this.wasPhase[i] !== SAT.lift && this.onFlight) this.onFlight('lift', this.ndc[i * 2]!);
      this.wasPhase[i] = phase;
    }
    this.titleChars = chars;

    /* ── trajectories ── */
    // TRAILS BY HOW MANY, IN INKS (2026-12-05): the span by how many are in orbit, each slot its own ink, the next never the same.
    let sats = 0;
    for (let i = 0; i < ORBIT_COUNT; i++) { const file = ring.files[i]; this.inkIds[i] = file ? file.id : null; if (file) sats++; }
    assignInks(this.inkIds, this.inks, true);
    this.reg[1] = trailSpan(stage, sats);
    this.reg[2] = edge;
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const p = ring.phase(i);
      if (p === SAT.orbit || p === SAT.seed) { const ink = this.inks[i]!; this.inkW = ink >= 0 ? (ink + 1) * INK_DEPTH : 0; this.trail(i, k); this.inkW = 0; }
      if (p === SAT.reach || p === SAT.latch || p === SAT.lift) this.rise(i, k);
      if (ring.leaving(i) === GONE.back && this.shown[ORBIT_COUNT + i]) this.fall(i, k);
      if (this.rippleFile[i]) this.ripple(i, k);
    }
    if (stage < 1 && (frame.fade ?? 1) > 0.004) this.moonLines(frame.fade ?? 1, k);

    /* ── the cards, far to near ── */
    let n = 0;
    this.plate.fill(0); this.readable.fill(0); this.holds.fill(0);
    for (let b = 0; b < BODIES; b++) if (this.shown[b]) this.order[n++] = b;
    for (let a = 1; a < n; a++) {
      const b = this.order[a]!;
      let j = a - 1;
      while (j >= 0 && this.depth[this.order[j]!]! < this.depth[b]!) { this.order[j + 1] = this.order[j]!; j--; }
      this.order[j + 1] = b;
    }
    // The places kept for files on their way up: an empty ring, blinking.
    for (let i = 0; i < ORBIT_COUNT; i++) {
      const p = ring.phase(i);
      if (p !== SAT.reach && p !== SAT.latch && p !== SAT.lift) continue;
      if (!projectPoint(pose, this.pads[i * 3]!, this.pads[i * 3 + 1]!, this.pads[i * 3 + 2]!, this.q3)) continue;
      this.ink.reset();
      layoutPad(this.ink, t, reduced);
      const at = this.place;
      at.x = Math.floor((this.q3[0]! * 0.5 + 0.5) * w); at.baseY = Math.floor((this.q3[1]! * 0.5 + 0.5) * h); at.k = k; at.h = 0; at.rise = 0;
      at.depth = this.q3[2]!; at.gain = depthGain(view, i, this.pads[i * 3 + 2]!); at.solid = 0; at.sweep = -99; at.backX = 0; at.backY = 0; at.frontX = 0; at.frontY = 0;
      this.cards.add(this.ink, at);
    }
    this.ordered = n;
    for (let a = 0; a < n; a++) this.card(this.order[a]!, k, cw);

    /* ── light ── */
    const gl = this.gl;
    const invFx = 1 / pose.fx, invFy = 1 / pose.fy, eyeZ = pose.eye[2]!;
    const verts = this.light.vertices - (this.light.vertices % 3);
    if (verts > 0) {
      gl.useProgram(this.lightProgram.program);
      gl.bindVertexArray(this.lightVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lightBuffer);
      if (this.light.data.length > this.lightCapacity) { gl.bufferData(gl.ARRAY_BUFFER, this.light.data, gl.DYNAMIC_DRAW); this.lightCapacity = this.light.data.length; }
      else gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.light.data, 0, verts * 4);
      gl.drawArrays(gl.TRIANGLES, 0, verts);
    }
    this.strokes(this.lines, w, h, invFx, invFy, eyeZ, pose.sphere);
    this.cards.flush(w, h, invFx, invFy, eyeZ, pose.sphere, pose.insideMix);
    this.strokes(this.front, w, h, invFx, invFy, eyeZ, pose.sphere);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private strokes(batch: LineBatch, w: number, h: number, invFx: number, invFy: number, eyeZ: number, sphere: number): void {
    if (batch.n <= 0) return;
    const gl = this.gl;
    const p = this.lineProgram;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    // One buffer for both batches, sized to the larger: refilled, never reallocated in a steady frame.
    if (batch.data.length > this.lineCapacity) { gl.bufferData(gl.ARRAY_BUFFER, batch.data, gl.DYNAMIC_DRAW); this.lineCapacity = batch.data.length; }
    else gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data, 0, batch.n);
    gl.uniform2f(p.uniforms['uTarget']!, w, h);
    gl.uniform4f(p.uniforms['uLens']!, invFx, invFy, eyeZ, sphere);
    gl.uniform1f(p.uniforms['uClear']!, this.pose.insideMix);
    gl.drawArrays(gl.LINES, 0, batch.n / 4);
  }

  /**
   * Push a point of slot `i`'s orbit onto the scratch line: `ORBIT_REG[ORBIT_LAG]` radians of lap
   * behind its satellite, with the light in `reg[0]`. Called a thousand times a frame, so its
   * fractions come in registers and everything it does is written out here (`projectPoint`,
   * `Polyline.push`): nothing is handed to a call that could box it.
   */
  private sample(i: number, bold: boolean): void {
    const p = this.p3;
    orbitPointR(this.view, i, p, 0);
    const x = p[0]!, y = p[1]!, z = p[2]!;
    const m = this.pose.viewProj;
    const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    const ok = w >= this.pose.near;
    const nx = ok ? (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w : 0;
    const ny = ok ? (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w : 0;
    ORBIT_REG[ORBIT_Z] = z;
    depthGainR(this.view, i);
    const gain = ORBIT_REG[ORBIT_GAIN]!;
    const poly = this.poly;
    if (poly.n >= poly.x.length) return;
    const at = poly.n++;
    poly.x[at] = Math.floor((nx * 0.5 + 0.5) * this.width);
    poly.y[at] = Math.floor((ny * 0.5 + 0.5) * this.height);
    poly.i[at] = this.reg[0]! * gain;
    poly.w[at] = w + this.inkW;
    poly.ok[at] = ok ? 1 : 0;
    poly.bold[at] = bold && (this.view.stage >= 0.5 || gain > 0.74) ? 1 : 0;
  }

  /** One satellite's orbit line: the dashed trail behind it, the runner, the highlight, the dots ahead, the apsis ticks. The span is `reg[1]`. */
  private trail(i: number, k: number): void {
    const ring = this.ring, view = this.view, t = this.clock, poly = this.poly;
    const span = this.reg[1]!;
    const reg = this.reg;
    const there = this.presence[i]!;
    if (there <= 0.01) return;
    const dir = lapDir(view, i);
    const A = lapAngle(view, i);
    const joined = ring.joined(i);
    const swept = Math.abs(A - (view.stage < 0.5 ? outsideE(i, joined) : insideTheta(i, joined)));
    const reach = Math.min(span + (this.reduced ? 0 : TRAIL_FADE), swept);
    const busy = ring.active(i);
    const base = (busy ? LIGHT.trailActive : LIGHT.trail) * there;
    const rate = orbitRate(view, i);
    // A lap is counted in whole samples from a fixed point of the orbit, forward the way the satellite goes.
    const now = (dir * A) / TRAIL_STEP;
    const f0 = Math.ceil(now - reach / TRAIL_STEP);
    const f1 = Math.floor(now - TRAIL_GAP / TRAIL_STEP);
    // The track: the rest of the lap, from just ahead of the satellite round to where its trail gives out, a dot a sample,
    // with a tick at each apsis the trail is not on (the long tick is the far point, the short the near).
    const lap = Math.round((2 * Math.PI) / TRAIL_STEP);
    const t1 = Math.min(f0, f1);
    const t0 = Math.floor(now + (TRAIL_LEAD + TRAIL_GAP) / TRAIL_STEP) - lap + 1;
    if (t1 > t0) {
      poly.reset();
      for (let f = t0; f <= t1; f++) { ORBIT_REG[ORBIT_LAG] = (now - f) * TRAIL_STEP; reg[0] = LIGHT.track * there; this.sample(i, false); }
      cutDashes(poly, t0, DASHES.track, k, this.lines);
      for (let which = 0; which < 2; which++) {
        for (let second = 0; second < (view.stage < 0.5 ? 1 : 2); second++) {
          const at = Math.round(now - apsisLag(view, i, which as 0 | 1, second === 1) / TRAIL_STEP);
          if (at > t0 && at < t1) cutTick(poly, at - t0, (which === 1 ? 4 : 2) * k, LIGHT.tick, this.lines);
        }
      }
    }
    if (f1 > f0) {
      // The highlight: a stretch of the trail lit up, running to the satellite several times as fast as it goes.
      const chaseAt = this.reduced || reach <= 0 ? -1 : reach - ((t * rate * LIGHT.chaseSpeed) % reach);
      poly.reset();
      for (let f = f0; f <= f1; f++) {
        const lag = (now - f) * TRAIL_STEP;
        const chase = chaseAt < 0 ? 0 : Math.max(0, 1 - Math.abs(lag - chaseAt) / LIGHT.chaseWidth);
        // Two pixels thick where it is being worked on, and on the near side of the globe.
        // `trailFade`, written out: full along the span, then a fade over `TRAIL_FADE` (none under reduced motion).
        const over = lag - span;
        const fade = over <= 0 ? 1 : this.reduced ? 0 : over >= TRAIL_FADE ? 0 : 1 - over / TRAIL_FADE;
        ORBIT_REG[ORBIT_LAG] = lag; reg[0] = base * fade * (1 + LIGHT.chase * chase);
        this.sample(i, busy || view.stage < 0.5);
      }
      cutDashes(poly, f0, busy ? DASHES.active : DASHES.idle, k, this.lines);
      // Apsis ticks, where the trail passes one: the long tick is the far point, the short the near.
      for (let which = 0; which < 2; which++) {
        for (let second = 0; second < (view.stage < 0.5 ? 1 : 2); second++) {
          const lag = apsisLag(view, i, which as 0 | 1, second === 1);
          if (lag < TRAIL_GAP || lag > Math.min(reach, span)) continue;
          cutTick(poly, Math.round(now - lag / TRAIL_STEP) - f0, (which === 1 ? 4 : 2) * k, LIGHT.tick, this.lines);
        }
      }
    }
    // The runner: solid, as long as the stretch of lap just covered, brightest at the satellite.
    const run = Math.min(Math.max(rate * LIGHT.runnerMs, 4 * DEG), 28 * DEG, Math.max(0, swept - TRAIL_GAP));
    if (run > 1 * DEG) {
      poly.reset();
      for (let s = 0; s <= 6; s++) { ORBIT_REG[ORBIT_LAG] = TRAIL_GAP + run * (1 - s / 6); reg[0] = LIGHT.runner * there * (0.3 + 0.7 * (s / 6)); this.sample(i, false); }
      cutDash(poly, 0, 6, 1e6, 1, this.lines);
      // Two pixels thick over its leading half, on the near side.
      if (this.gain[i]! > 0.7 * there) {
        const across = Math.abs(poly.x[6]! - poly.x[3]!) >= Math.abs(poly.y[6]! - poly.y[3]!);
        cutDash(poly, 3, 6, 1e6, 1, this.lines, across ? 0 : 1, across ? 1 : 0);
      }
    }
    // Ahead: dots, fading, where it is going.
    const g0 = Math.ceil(now + TRAIL_GAP / TRAIL_STEP);
    const g1 = Math.floor(now + TRAIL_LEAD / TRAIL_STEP);
    if (g1 > g0) {
      poly.reset();
      for (let f = g0; f <= g1 + 1; f++) {
        const ahead = (f - now) * TRAIL_STEP;
        ORBIT_REG[ORBIT_LAG] = -ahead; reg[0] = LIGHT.lead * there * Math.max(0, 1 - ahead / TRAIL_LEAD);
        this.sample(i, false);
      }
      cutDashes(poly, g0, LEAD_DASH, 2 * k, this.lines);
    }
  }

  private spineLine(b: number, slot: number, from: number, to: number, light: number, fadeToRoot: boolean): number {
    const spine = this.spineViews[b]!;
    const poly = this.poly;
    poly.reset();
    const s0 = Math.max(0, Math.ceil(from * SPINE_SEGMENTS)), s1 = Math.min(SPINE_SEGMENTS, Math.floor(to * SPINE_SEGMENTS));
    for (let s = s0; s <= s1; s++) {
      const o = s * 3;
      const ok = projectPoint(this.pose, spine[o]!, spine[o + 1]!, spine[o + 2]!, this.q3);
      const u = s / SPINE_SEGMENTS;
      poly.push(
        Math.floor((this.q3[0]! * 0.5 + 0.5) * this.width), Math.floor((this.q3[1]! * 0.5 + 0.5) * this.height),
        light * (fadeToRoot ? 0.25 + 0.75 * u : 0.4 + 0.6 * u) * depthGain(this.view, slot, spine[o + 2]!), this.q3[2]!, ok
      );
    }
    return s0;
  }

  /** A file on its way up: the spine reaching for it, the latch closing on it, the rail it rides. */
  private rise(i: number, k: number): void {
    const ring = this.ring, t = this.clock;
    const file = ring.files[i];
    if (!file || !this.hasSpine[i]) return;
    const grow = ring.spineGrow(i, t);
    const up = this.lifted[i]!;
    const latch = ring.latched(i, t);
    // The spine, from the slot's place to the file's: globe.ts's ribbon, grown from the far end.
    if (grow > 0.002) {
      reverseSpine(this.spineViews[i]!, this.spineRev);
      // A bright band runs down it as it reaches, sits on the file while it is latched, and comes back up with it.
      this.style.pulse = ring.phase(i) === SAT.reach ? grow : 1 - up;
      this.style.i0 = 0.95; this.style.i1 = 0.75;
      pushRibbon(this.light, this.proj, this.spineRev, grow, this.style);
    }
    // The rail: the way it will go, once the spine has it.
    if (latch > 0) {
      const first = this.spineLine(i, i, up, 1, LIGHT.rail * Math.min(1, latch * 2), false);
      cutDashes(this.poly, first, DASHES.departing, k, this.lines);
    }
    // The latch: four corners closing on the file's place, bright as they meet.
    if (latch > 0 && up < 0.3 && projectPoint(this.pose, this.homes[i * 3]!, this.homes[i * 3 + 1]!, this.homes[i * 3 + 2]!, this.q3)) {
      const x = Math.floor((this.q3[0]! * 0.5 + 0.5) * this.width), y = Math.floor((this.q3[1]! * 0.5 + 0.5) * this.height);
      const o = Math.round(18 - 10 * easeOut(latch)) * k;
      // Over everything, like the brackets of a card: it is the one thing happening.
      this.corners(this.front, x - o, y - o, x + o, y + o, 5 * k, LIGHT.latch * (1 - up / 0.3) * (latch >= 1 ? 1 : 0.7), this.q3[2]!);
      if (latch >= 1) this.corners(this.front, x - o - k, y - o - k, x + o + k, y + o + k, 5 * k, LIGHT.latch * (1 - up / 0.3), this.q3[2]!);
    }
  }

  /** The file that left a slot, on its way back to its place: single dots down the way it has left to go. */
  private fall(i: number, k: number): void {
    const b = ORBIT_COUNT + i;
    if (!this.hasSpine[b]) return;
    const first = this.spineLine(b, i, 0, this.lifted[b]!, LIGHT.back * this.presence[b]!, true);
    cutDashes(this.poly, first, DASHES.returning, k, this.lines);
  }

  /** Home: two rings open on the file's place and fade. */
  private ripple(i: number, k: number): void {
    const file = this.rippleFile[i]!;
    const e = (this.clock - this.rippleAt[i]!) / 520;
    if (e >= 1 || e < 0 || this.reduced) { this.rippleFile[i] = null; return; }
    this.home(file, this.p3, 0);
    if (!projectPoint(this.pose, this.p3[0]!, this.p3[1]!, this.p3[2]!, this.q3)) return;
    const x = Math.floor((this.q3[0]! * 0.5 + 0.5) * this.width), y = Math.floor((this.q3[1]! * 0.5 + 0.5) * this.height);
    for (let ringNo = 0; ringNo < 2; ringNo++) {
      const u = e - ringNo * 0.25;
      if (u <= 0) continue;
      const r = Math.round(2 + 10 * easeOut(u)) * k;
      const light = LIGHT.ripple * (1 - u);
      const d = this.q3[2]!;
      this.lines.seg(x + r, y, light, d, x, y + r, light, d);
      this.lines.seg(x, y + r, light, d, x - r, y, light, d);
      this.lines.seg(x - r, y, light, d, x, y - r, light, d);
      this.lines.seg(x, y - r, light, d, x + r, y, light, d);
    }
  }

  /** The outline of a box: four lines between whole pixels. */
  private box(out: LineBatch, x0: number, y0: number, x1: number, y1: number, light: number, depth: number): void {
    out.seg(x0, y0, light, depth, x1, y0, light, depth);
    out.seg(x1, y0, light, depth, x1, y1, light, depth);
    out.seg(x1, y1, light, depth, x0, y1, light, depth);
    out.seg(x0, y1, light, depth, x0, y0, light, depth);
  }

  /** Four corner brackets of a box, arms `arm` pixels long. */
  private corners(out: LineBatch, x0: number, y0: number, x1: number, y1: number, arm: number, light: number, depth: number): void {
    out.seg(x0, y0, light, depth, x0 + arm, y0, light, depth); out.seg(x0, y0, light, depth, x0, y0 + arm, light, depth);
    out.seg(x1, y0, light, depth, x1 - arm, y0, light, depth); out.seg(x1, y0, light, depth, x1, y0 + arm, light, depth);
    out.seg(x0, y1, light, depth, x0 + arm, y1, light, depth); out.seg(x0, y1, light, depth, x0, y1 - arm, light, depth);
    out.seg(x1, y1, light, depth, x1 - arm, y1, light, depth); out.seg(x1, y1, light, depth, x1, y1 - arm, light, depth);
  }

  /** The moons' laps, in the same hand as the satellites': handed over by globe.ts in Workbench mode. */
  private moonLines(fade: number, k: number): void {
    const m = this.view.rot;
    const poly = this.poly;
    for (const moon of this.globe.moons) {
      const spec = moon.spec;
      const dir = spec.speed < 0 ? -1 : 1;
      const now = (dir * moon.phase) / TRAIL_STEP;
      // A planet's TRACK (2026-12-05, globe.ts `MOON_TRACK`): its lap all the way round, whole, to the gap either side of it.
      const f1 = Math.floor(now - (7 * DEG) / TRAIL_STEP);
      const f0 = Math.ceil(now - (2 * Math.PI - 7 * DEG) / TRAIL_STEP);
      const pl = moon.plane;
      if (f1 <= f0) continue;
      poly.reset();
      for (let f = f0; f <= f1; f++) {
        const a = dir * f * TRAIL_STEP;
        const lx = Math.cos(a) * spec.distance, lz = Math.sin(a) * spec.distance;
        const bx = pl[0]! * lx + pl[6]! * lz, by = pl[1]! * lx + pl[7]! * lz, bz = pl[2]! * lx + pl[8]! * lz;
        const x = m[0]! * bx + m[3]! * by + m[6]! * bz, y = m[1]! * bx + m[4]! * by + m[7]! * bz, z = m[2]! * bx + m[5]! * by + m[8]! * bz;
        const ok = projectPoint(this.pose, x, y, z, this.q3);
        const near = 0.32 + 0.68 * clamp01((z / 1.5) * 0.5 + 0.5);
        poly.push(Math.floor((this.q3[0]! * 0.5 + 0.5) * this.width), Math.floor((this.q3[1]! * 0.5 + 0.5) * this.height), LIGHT.moon * fade * near, this.q3[2]!, ok);
      }
      cutDashes(poly, f0, DASHES.moon, k, this.lines);
    }
  }

  /** One card: what it says now, its form and size, where it sits, and its ink. */
  private card(b: number, k: number, cw: number): void {
    const ring = this.ring, t = this.clock, view = this.view;
    const edge = this.reg[2]!;
    const i = b % ORBIT_COUNT;
    const leaver = b >= ORBIT_COUNT;
    const file = leaver ? ring.leavers[i] : ring.files[i];
    if (!file) return;
    const up = this.lifted[b]!;
    const there = this.presence[b]!;
    const busy = !leaver && ring.active(i);
    const settled = leaver ? 0 : ring.settledAt(i);
    const strip: CardStrip = leaver ? 'idle' : stripOf(busy, ring.verb(i), ring.fresh(i), t - settled);
    this.strips[b] = strip;
    const focused = !leaver && ((file.id === this.focusId && busy) || file.id === this.selectedId);
    const near = clamp01((this.world[b * 3 + 2]! / 1.6) * 0.5 + 0.5);
    const want = leaver ? Math.min(this.form[b]!, CARD_FORM.full) : formOf({ lifted: up, focused, strip, near, stage: view.stage, was: this.form[b]! });
    const pictureW = Math.floor(this.width / k);
    const wantW = formWidth(want, cw, pictureW), wantH = formHeight(want);
    if (this.toW[b] !== wantW || this.toH[b] !== wantH) {
      // From the size it has now, to the size it wants.
      const since = t - this.sizedAt[b]!;
      this.fromW[b] = this.toW[b] ? sizeAt(this.fromW[b]!, this.toW[b]!, since) : wantW;
      this.fromH[b] = this.toH[b] ? sizeAt(this.fromH[b]!, this.toH[b]!, since) : wantH;
      this.toW[b] = wantW; this.toH[b] = wantH; this.sizedAt[b] = t; this.form[b] = want;
    }
    const since = this.reduced ? 1e9 : t - this.sizedAt[b]!;
    let cardW = sizeAt(this.fromW[b]!, this.toW[b]!, since);
    let cardH = sizeAt(this.fromH[b]!, this.toH[b]!, since);
    const unfolding = cardW !== this.toW[b] || cardH !== this.toH[b];
    // Off its orbit it is a card coming out of (or going back into) a point on the sphere: nothing while the
    // spine is still reaching for it, a sliver as the latch closes, its whole width a quarter of the way up.
    if (up < 0.25) {
      cardW = Math.round(cardW * Math.max(up / 0.25, leaver ? 0 : 0.3 * ring.latched(i, t)));
      if (cardW < 8) { this.rects[b * 4 + 2] = 0; return; }
    }
    if (leaver && there < 1) cardH = Math.max(6, Math.round(cardH * there));

    const f = this.face;
    f.slot = i; f.title = this.titles[b]!; f.longTitle = this.longTitles[b]!; f.icon = this.icons[b]!; f.where = this.wheres[b]!;
    f.strip = strip; f.label = stripLabel(strip, leaver ? 'read' : ring.verb(i));
    f.burst = leaver ? 0 : ring.burst(i);
    f.stateMs = leaver ? 0 : busy ? t - ring.activeSince(i) : t - settled;
    f.idleMs = leaver ? 0 : t - ring.touched(i);
    f.w = cardW; f.h = cardH; f.open = want === CARD_FORM.open; f.unfolding = unfolding;
    f.excerpt = f.open ? this.excerpts.get(file.id) ?? null : null;
    if (f.open && !f.excerpt) f.excerpt = NOT_OPENED;
    f.t = t; f.reduced = this.reduced;

    const px = this.pix[b * 2]!, py = this.pix[b * 2 + 1]!;
    const left = Math.max(Math.ceil(edge), Math.min(this.width - cardW * k - Math.ceil(edge), px - Math.round(cardW / 2) * k));
    // It stands `rise` above its place, less where the top of the picture is in the way.
    const rise = Math.min(CARD.rise, Math.floor((this.height - edge - py) / k) - cardH - 2);
    f.baseX = Math.round((px - left) / k); f.rise = rise;
    f.based = !leaver && up >= 1 && rise >= CARD.ringRy + 1;
    this.ink.reset();
    layoutCard(f, this.ink);

    const at = this.place;
    at.x = left; at.baseY = py; at.k = k; at.h = cardH; at.rise = rise;
    // The one being worked on is never dimmed by its depth.
    at.depth = this.depth[b]!; at.gain = busy || f.open ? Math.max(this.gain[b]!, there) : this.gain[b]!; at.solid = there;
    at.sweep = sweepRow(i, t, cardH, this.reduced);
    const gap = 0.035 + (0.0045 - 0.035) * view.stage;
    at.backX = parallaxPx(this.ndc[b * 2]!, this.width / 2, at.depth, gap); at.backY = parallaxPx(this.ndc[b * 2 + 1]!, this.height / 2, at.depth, gap);
    at.frontX = parallaxPx(this.ndc[b * 2]!, this.width / 2, at.depth, -gap); at.frontY = parallaxPx(this.ndc[b * 2 + 1]!, this.height / 2, at.depth, -gap);
    const top = py + (cardH + rise + 1) * k;
    this.rects[b * 4] = left; this.rects[b * 4 + 1] = this.height - top; this.rects[b * 4 + 2] = cardW * k; this.rects[b * 4 + 3] = (cardH + Math.max(0, rise) + CARD.ringRy + 2) * k;
    // The plate alone: what the ray finds, and what a label keeps clear of.
    const po = b * 4;
    this.plate[po] = left; this.plate[po + 1] = this.height - top; this.plate[po + 2] = cardW * k; this.plate[po + 3] = cardH * k;
    const rayOn = !leaver && this.workbench.hoverCard === b;
    const chosen = !leaver && file.id === this.selectedId;
    this.readable[b] = !leaver && up >= 0.25 ? 1 : 0;
    this.holds[b] = !leaver && (busy || chosen || want === CARD_FORM.open) ? 1 : 0;
    // WHICH YIELDS: an idle card a plate lies over gives way to it, eased so it does not blink as it drifts under one.
    let under = 0;
    const plates = this.plates;
    if (plates && !this.holds[b] && !rayOn) {
      for (let q = 0; q < plates.plateCount; q++) {
        const r = plates.plates, qo = q * 4;
        if (r[qo]! < left + cardW * k && r[qo]! + r[qo + 2]! > left && r[qo + 1]! < this.plate[po + 1]! + cardH * k && r[qo + 1]! + r[qo + 3]! > this.plate[po + 1]!) { under = 1; break; }
      }
    }
    const ease = this.reduced ? 1 : 1 - Math.exp(-Math.min(100, Math.max(0, this.dtMs)) / 70);
    const gave = this.yielding[b]! + (under - this.yielding[b]!) * ease;
    this.yielding[b] = Math.abs(gave - under) < 0.01 ? under : gave;
    if (this.yielding[b]! > 0) { at.gain *= 1 - (1 - YIELD_GAIN) * this.yielding[b]!; at.solid *= 1 - this.yielding[b]!; }
    // Under the ray it is as bright as it gets, wherever it floats: the tile's own answer to the ray.
    if (rayOn) at.gain = Math.max(at.gain, there);
    this.cards.add(this.ink, at);

    // HOVER, CHOICE, THE OPTIONS RING: the wall's own marks, fitted to a card (workbench-marks.ts `MARK` has the weights).
    if (!leaver && up >= 1 && (rayOn || chosen)) {
      const show = this.workbench.pose.insideMix;
      const x0 = left, y0 = py + (rise + 1) * k, x1 = left + cardW * k - 1, y1 = top - 1;
      const depth = at.depth;
      if (chosen) {
        this.box(this.front, x0 - 3 * k, y0 - 3 * k, x1 + 3 * k, y1 + 3 * k, MARK.selectWeight * show, depth);
        this.box(this.front, x0 - 5 * k, y0 - 5 * k, x1 + 5 * k, y1 + 5 * k, MARK.selectWeight * 0.7 * show, depth);
        const open = this.workbench.ringAtCard ? this.workbench.sim.context : 0;
        if (open > 0.01) {
          // Eight pieces, opening outward from the outer outline: four corners and the four sides between them.
          const o = (5 + Math.round(8 * Math.min(1, open))) * k;
          const light = MARK.contextWeight * show * Math.min(1, open * 1.5);
          const ax = x0 - o, ay = y0 - o, bx = x1 + o, by = y1 + o;
          const arm = 6 * k;
          this.corners(this.front, ax, ay, bx, by, arm, light, depth);
          const gx = Math.round((bx - ax) / 3), gy = Math.max(2 * k, Math.round((by - ay) / 3));
          this.front.seg(ax + gx, ay, light, depth, bx - gx, ay, light, depth);
          this.front.seg(ax + gx, by, light, depth, bx - gx, by, light, depth);
          this.front.seg(ax, ay + gy, light, depth, ax, by - gy, light, depth);
          this.front.seg(bx, ay + gy, light, depth, bx, by - gy, light, depth);
        }
      } else {
        // The ray has arrived: one outline, swelling out (and a little past) as the hover spring does.
        const hov = this.workbench.motion.shown[M.HOVER]!;
        if (hov > 0.02) {
          const o = Math.round(1 + 2 * hov) * k;
          this.box(this.front, x0 - o, y0 - o, x1 + o, y1 + o, MARK.hoverWeight * show * Math.min(1, hov), depth);
        }
      }
    }

    // The tendril to a file in orbit: from its pin up to its card, a band of light running the way the work goes.
    if (!leaver && ring.phase(i) === SAT.orbit && this.hasSpine[i]) {
      const grow = ring.linkGrow(i, t);
      const flown = ring.spineGrow(i, t);
      if (grow > 0.002 && flown <= 0.002) {
        const beat = this.reduced ? -1 : (t % 900) / 900;
        this.style.pulse = !busy || beat < 0 ? -1 : strip === 'write' ? beat : 1 - beat;
        this.style.i0 = 0.9; this.style.i1 = 0.6;
        pushRibbon(this.light, this.proj, this.spineViews[i]!, grow, this.style);
        const latch = ring.linkLatched(i, t);
        if (latch > 0) {
          const o = Math.round(9 - 5 * easeOut(latch)) * k;
          this.corners(this.front, left - o, py + (rise + 1) * k - o, left + cardW * k + o - 1, top + o - 1, 5 * k, LIGHT.latch * (latch >= 1 ? 0.85 : 1), at.depth);
        }
      } else if (flown > 0.002) {
        // Just docked: the spine that brought it lets go, drawing back from its place on the sphere.
        reverseSpine(this.spineViews[i]!, this.spineRev);
        this.style.pulse = -1; this.style.i0 = 0.95 * flown; this.style.i1 = 0.75 * flown;
        pushRibbon(this.light, this.proj, this.spineRev, flown, this.style);
      }
    }
  }

  /** Every card on the picture now, for a probe: where it is and what it says. */
  describe(): OrbitCardInfo[] {
    const out: OrbitCardInfo[] = [];
    for (let b = 0; b < BODIES; b++) {
      if (!this.shown[b]) continue;
      const i = b % ORBIT_COUNT;
      const leaving = b >= ORBIT_COUNT;
      const file = leaving ? this.ring.leavers[i] : this.ring.files[i];
      if (!file) continue;
      out.push({
        slot: i, leaving, id: file.id, name: file.name, phase: leaving ? -1 : this.ring.phase(i), strip: this.strips[b]!, form: this.form[b]!,
        rect: [this.rects[b * 4]!, this.rects[b * 4 + 1]!, this.rects[b * 4 + 2]!, this.rects[b * 4 + 3]!]
      });
    }
    return out;
  }

  /** How much it drew last frame: line segments under and over the cards, tendril vertices, card primitives. */
  counts(): { lines: number; front: number; light: number; prims: number } {
    return { lines: this.lines.segments, front: this.front.segments, light: this.light.vertices, prims: this.cards.count };
  }

  destroy(): void {
    const gl = this.gl;
    this.globe.orbitHandover = false;
    this.scene.orbitHandover = false;
    this.cards.destroy();
    gl.deleteVertexArray(this.lineVao);
    gl.deleteVertexArray(this.lightVao);
    gl.deleteBuffer(this.lineBuffer);
    gl.deleteBuffer(this.lightBuffer);
    gl.deleteProgram(this.lineProgram.program);
    gl.deleteProgram(this.lightProgram.program);
  }
}

/** A file in focus the feed has sent nothing for (it was in orbit before this window opened). */
const NOT_OPENED: CardExcerpt = excerptOf(null, 'other');
