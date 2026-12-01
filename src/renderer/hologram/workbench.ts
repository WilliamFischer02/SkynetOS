import type { HoloItem } from '@shared/holo-scene.js';
import { createPose, latLonInto, type CameraPose } from '@shared/workbench-camera.js';
import { NO_SELECTION, WorkbenchPointer, canEnter, createPick, pickRay, reduceSelection, type Pick, type PickIndex, type PointerSample, type WorkbenchAction, type WorkbenchSelection } from '@shared/workbench-control.js';
import { WorkbenchHands, type HandsPhase, type WorkbenchHandSample } from '@shared/workbench-hands.js';
import { clampFraction } from '@shared/workbench-layout.js';
import { WorkbenchMotion, presenceOf, type HandsSource, type PresenceState } from '@shared/workbench-motion.js';
import { WB_MAX_FRAME_MS, WorkbenchSim, type WorkbenchRest } from '@shared/workbench-sim.js';
import { PF, PresenceLayer, createPresenceFrame, type PresenceFrame } from './presence-layer.js';
import type { WorkbenchSound } from './sound.js';
import { MARK, MarkWriter } from './workbench-marks.js';

/**
 * The Workbench in the JARVIS window (docs/14-WORKBENCH.md): the one object that takes scene actions
 * from the mouse, the keyboard, a sentence and hands, and carries them out.
 *
 * It owns the simulation (packages/shared/workbench-sim.ts), what is selected, the mapping from
 * hand samples to actions (workbench-hands.ts) and the behavioural animation engine
 * (workbench-motion.ts) with its drawing (./presence-layer.ts). renderer.ts asks it once a frame for
 * the camera (`step`), and once more, after the globe has turned, for what the ray is on
 * (`resolve`), which writes the marks the globe then draws. HologramApp.tsx gives it the keys and
 * reads `readout()` for the words. Every input ends in `act`: there is no second path.
 *
 * LIVE HANDS arrive at `hand(sample)`: one `WorkbenchHandSample` per camera frame, pushed by main as
 * the `workbench:hands` event while the Workbench has the window (src/main/services/workbench-hands.ts;
 * ./useWorkbench.ts subscribes). Each is mapped to actions, which go through `act` like a click, and
 * its measured quantities (where, how fast, how closed, how sure) are handed to the animation engine.
 *
 * ONE CLOCK. The animation engine has no clock of its own here: every frame it is run for exactly
 * the steps the simulation ran, and blended by the simulation's remainder. Pause the simulation and
 * the reticle, the ripple and the breath stop with the camera.
 *
 * WHAT THE RAY IS ON (2026-11-30, when the layers met). ONE answer, found here, for every layer:
 *
 *   - a CARD in orbit, when the ray crosses one (`cards`, which is the orbit layer): it is in front
 *     of the wall, so it takes the ray, exactly as it covers what is behind it;
 *   - otherwise the FILE on the wall nearest the ray, within reach: asked of the world layer's
 *     lattice (`index`) when the world is on the sphere, never by reading 4,096 items; or, with no
 *     world, of the scene's own two dozen pins.
 *
 * Hover, selection and the options ring are of the FILE, by its id, whichever of the two it was
 * found as; `hoverItem` and `selectedItem` are the items themselves, kept, so nothing is searched
 * for by id in the frame loop. The world layer and the orbit layer both READ these: neither finds
 * its own hover any more, so they cannot disagree.
 *
 * The frame loop's two calls, `step` and `resolve`, allocate nothing: the pose, the pick, the marks,
 * the orientation and the engine's state are made once here. (Input handlers do make an action
 * object per event; they are not the frame loop.)
 */

export interface HandsReadout {
  /** What the hands are, for the one line of words. */
  state: PresenceState;
  /** What the engaged hand is doing. */
  phase: HandsPhase;
  /** The fist's dwell, 0..1. */
  dwell: number;
  /** A second hand is in view. */
  second: boolean;
}

export interface WorkbenchReadout {
  rest: WorkbenchRest;
  /** The window's Workbench layout is on, or the camera is anywhere but at rest outside. */
  active: boolean;
  enter: number;
  radius: number;
  /** The ray meets the sphere, and where. */
  hit: boolean;
  lat: number;
  lon: number;
  hover: HoloItem | null;
  /** What the ray is on is a card in orbit, not a place on the wall. */
  card: boolean;
  selected: HoloItem | null;
  context: boolean;
  /** Why it cannot go inside, when it cannot. */
  unavailable: string | null;
  hands: HandsReadout;
}

export interface EnterResult { ok: boolean; reason?: string }

/**
 * The cards the ray can find: the orbit layer, as far as the controller needs it. From the last
 * frame drawn (a card moves a pixel or two a second: one frame late is where it is).
 */
export interface CardSource {
  /** The body of the card the ray (NDC x, y in `ray`) is on, the nearest of them; -1 for none. */
  cardAt(ray: Float64Array): number;
  /** The file that card is, as an item; null if it has gone. */
  cardItem(body: number): HoloItem | null;
  /** That card's middle on the canvas, NDC, into `out` (x, y). */
  cardCentre(body: number, out: Float64Array): void;
  /** The file has a card on the picture: its options ring can open there. */
  hasCard(id: string): boolean;
}

/** The sound, as far as the controller drives it (./sound.ts `WorkbenchSound`). A test hands in a fake that records the calls. */
export interface SoundPort {
  readonly input: WorkbenchSound['input'];
  quantities: WorkbenchSound['quantities'];
  event: WorkbenchSound['event'];
}

const DEG = Math.PI / 180;

/** A hand's samples stop for this long and it is let go of: main stopped sending, or the window was starved. */
const FEED_LOST_MS = 300;

export class WorkbenchController {
  readonly sim = new WorkbenchSim();
  /** The behavioural animation engine: stepped by the simulation's own steps. */
  readonly motion = new WorkbenchMotion();
  /** This frame's camera. The globe, the scene and the post pass read it; `step` refills it. */
  readonly pose: CameraPose = createPose();
  readonly marks = new MarkWriter();
  readonly presence = new PresenceLayer();
  /** The ray this frame, NDC: the hand's, the pointer's, or the middle of the view. */
  readonly ray = new Float64Array(2);
  /** The cards the ray can find. renderer.ts sets it to the orbit layer; a test may leave it null. */
  cards: CardSource | null = null;
  /**
   * The Workbench's sound, or null until he has gone inside once: ./useWorkbench.ts makes it on that
   * first act of his (a click, a key, a sentence, a hand) and hands it in, so nothing that only draws
   * (a probe, a test, a window nobody has touched) ever holds a sound that could play.
   */
  sound: SoundPort | null = null;
  private readonly hands = new WorkbenchHands();
  private readonly pointer = new WorkbenchPointer();
  private readonly pick: Pick = createPick();
  private readonly sample: PointerSample = { x: 0, y: 0, width: 1, height: 1, t: 0 };
  /** The globe's whole orientation as of the last frame, body to world. */
  private readonly quat = new Float64Array([0, 0, 0, 1]);
  private readonly frame: PresenceFrame = createPresenceFrame(this.pose);
  private readonly scratch = new Float64Array(3);
  private readonly centre = new Float64Array(2);
  private items: readonly HoloItem[] = [];
  private index: PickIndex | null = null;
  private selection: WorkbenchSelection = NO_SELECTION;
  /** What the ray is on, and what is chosen: the items themselves, so the frame loop never looks one up by id. */
  private hoverIs: HoloItem | null = null;
  private selectedIs: HoloItem | null = null;
  /** The body of the card the ray is on, or -1: the ray is on the wall, or on nothing. */
  private hoverBody = -1;
  /** The options ring was asked for on a card: it opens round the card while the card is there. */
  private ringOnCard = false;
  private engaged = false;
  private canvasW = 0;
  private canvasH = 0;
  /** The window's Workbench layout: on, and the fraction the picture is rendered at. 1 when off. */
  private layout = false;
  private wantFraction = 1;
  private reduced = false;
  /** The simulation's steps as of the last frame, and the remainder of a step, kept beside its own. */
  private simSteps = 0;
  private acc = 0;
  /** Hands: what main says of the camera, when the last sample arrived (this window's clock) and its own time, and whether a hand has the ray. */
  private source: HandsSource = 'unknown';
  private sampleAt = Number.NEGATIVE_INFINITY;
  private sampleT = 0;
  private handHasRay = false;
  private state: PresenceState = 'switch-off';
  /** How sharp the tap being carried out is: a hand's own, or a click's. */
  private tapStrength = 0.7;
  /** Set when the camera's shader did not compile: the orb goes on as it was, and this says why there is no inside. */
  unavailable: string | null = null;

  /** 1/N: the intensity and post passes are N times smaller each way. 1 outside the Workbench layout. */
  get fraction(): number { return this.layout ? this.wantFraction : 1; }

  setLayout(on: boolean, fraction: number): void {
    this.layout = on;
    this.wantFraction = clampFraction(fraction);
  }

  setReducedMotion(on: boolean): void { this.reduced = on; this.sim.setReducedMotion(on); this.motion.setReducedMotion(on); }

  /** The canvas's size in device pixels: what `canEnter` judges. */
  setCanvas(width: number, height: number): void { this.canvasW = width; this.canvasH = height; }

  /** What main's gesture status says of the camera (./useWorkbench.ts reads the store): for the honest states. */
  setHandsSource(source: HandsSource): void { this.source = source; }

  /* ────────────────────────── what the layers read ────────────────────────── */

  /** What the ray is on now: the file, as an item; null on empty map and off the globe. */
  get hoverItem(): HoloItem | null { return this.hoverIs; }
  /** The body of the card the ray is on (orbit-layer.ts), or -1. */
  get hoverCard(): number { return this.hoverBody; }
  /** What is chosen, as an item. */
  get selectedItem(): HoloItem | null { return this.selectedIs; }
  /** The index, into the items `resolve` was last given, of the file on the WALL under the ray; -1 for none, and while the ray is on a card. */
  get wallIndex(): number { return this.hoverBody >= 0 ? -1 : this.pick.index; }
  /** The options ring is open, and it was asked for on a card (it opens round the card while the card is there). */
  get ringAtCard(): boolean { return this.selection.context && this.ringOnCard; }
  /** The Workbench has the window (its layout is on), or the camera is anywhere but at rest outside. */
  get active(): boolean { return this.layout || this.engaged || this.sim.target === 1; }

  /* ────────────────────────── actions ────────────────────────── */

  /** Go inside. Refused, in words, when the camera's shader failed or the canvas is too small. */
  enter(t: number): EnterResult {
    if (this.unavailable) return { ok: false, reason: this.unavailable };
    const fit = canEnter(this.canvasW, this.canvasH);
    if (!fit.ok) return fit;
    this.act({ kind: 'enter', t });
    return { ok: true };
  }

  leave(t: number): void { this.act({ kind: 'leave', t }); }

  /** One scene action, from anywhere. */
  act(action: WorkbenchAction): void {
    if (action.kind === 'enter' && (this.unavailable || !canEnter(this.canvasW, this.canvasH).ok)) return;
    // The ray moved: find what it is on NOW, so a select in the same breath takes the right thing.
    if (action.kind === 'point') { this.sim.apply(action); this.look(); }
    // A key turns the globe: the ray goes back to the middle of the view, where a key can aim it.
    if (action.kind === 'rotate' && action.phase === 'nudge' && this.sim.pointing) { this.sim.apply({ kind: 'point', on: false, t: action.t }); this.look(); }
    const under = this.hoverIs;
    const was = this.selection;
    const next = reduceSelection(was, action, under ? under.id : null);
    this.selection = next;
    if (next.selected !== was.selected) this.selectedIs = next.selected === null ? null : under && under.id === next.selected ? under : this.find(next.selected);
    if (action.kind === 'context') {
      // Where the ring opens is where it was asked for: on the card, when the ray was on one.
      if (next.context && (!was.context || next.selected !== was.selected)) this.ringOnCard = this.hoverBody >= 0;
      this.sim.apply({ kind: 'context', open: next.context, t: action.t });
      // Asked for with nothing to open it on: said, not ignored.
      if (!next.context && !was.context && under === null && was.selected === null) this.sound?.event({ kind: 'refuse', t: this.sim.time });
    } else if (action.kind !== 'point') {
      const did = this.sim.apply(action);
      // The sphere is already as large, or as small, as it goes.
      if (action.kind === 'expand' && !did && this.pose.inside) this.sound?.event({ kind: 'refuse', t: this.sim.time });
    }
    if (action.kind === 'select') {
      // A tap that landed on the sphere answers where it landed: the ripple starts at the ray, in the body's frame.
      if (this.pick.hit && this.hoverBody < 0) {
        const d = latLonInto(this.pick.lat, this.pick.lon, this.scratch);
        this.motion.tap(d[0]!, d[1]!, d[2]!, this.tapStrength);
      }
      this.sound?.event({ kind: 'tap', t: this.sim.time, target: under !== null ? 'pin' : 'empty', strength: this.tapStrength, x: this.motion.input.x });
    }
  }

  /**
   * Live hands: one sample per camera frame, from main. The mapping to actions is
   * packages/shared/workbench-hands.ts; each action goes through `act`, and what the hand measured
   * this sample goes to the animation engine.
   */
  hand(sample: WorkbenchHandSample, receivedAt: number = performance.now()): void {
    this.sampleAt = receivedAt;
    this.sampleT = sample.t;
    // Hands mean nothing to a globe nobody is inside: the desktop has them then.
    if (this.sim.target === 0) { this.dropHand(sample.t); return; }
    const actions = this.hands.step(sample);
    const feel = this.hands.feel;
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i]!;
      if (a.kind === 'select') this.tapStrength = feel.tap > 0 ? feel.tap : 0.7;
      this.act(a);
      if (a.kind === 'select') this.tapStrength = 0.7;
      // Let go while moving: the kick. The fist's dwell ran out: the flash.
      else if (a.kind === 'rotate' && a.phase === 'release') this.motion.released(feel.vx, feel.vy);
      else if (a.kind === 'context') this.motion.fired();
    }
    this.feed();
  }

  /** What the hand measured, into the animation engine's input. */
  private feed(): void {
    const feel = this.hands.feel;
    const inp = this.motion.input;
    this.handHasRay = feel.state === 'engaged' && feel.phase !== 'zooming';
    if (this.handHasRay) {
      inp.x = feel.x; inp.y = feel.y; inp.vx = feel.vx; inp.vy = feel.vy;
      this.motion.measured(0);
    }
    inp.closing = feel.closing;
    inp.trust = feel.trust;
    for (let i = 0; i < 5; i++) inp.fingers[i] = feel.fingers[i]!;
    inp.hold = feel.hold;
    inp.dragging = feel.dragging;
    inp.dwell = feel.dwell;
    inp.seen = feel.state === 'seen' || feel.phase === 'zooming';
    inp.seenX = feel.x; inp.seenY = feel.y;
    // The second hand: drawn where it is, and nothing else.
    inp.other = feel.other && feel.state !== 'none';
    inp.otherX = feel.otherX; inp.otherY = feel.otherY; inp.otherTrust = feel.otherTrust;
    for (let i = 0; i < 5; i++) inp.otherFingers[i] = feel.otherFingers[i]!;
  }

  /** The hand is gone, or the globe is not being stood in: whatever it held is put down. */
  private dropHand(t: number): void {
    const actions = this.hands.reset(t);
    for (let i = 0; i < actions.length; i++) this.act(actions[i]!);
    this.feed();
  }

  /* ────────────────────────── the frame loop ────────────────────────── */

  /**
   * Once a frame, first: advance the simulation by the real time passed and fill `pose`. True when
   * the Workbench has the camera; false when it is at rest outside and the renderer draws the orb
   * with the shader, and the numbers, it always has.
   */
  step(dtMs: number, aspect: number, now: number = performance.now()): boolean {
    this.sim.setAspect(aspect);
    // A feed that stopped mid-gesture lets go: nothing is left held by a hand nobody is tracking.
    if (this.hands.phase !== 'idle' && now - this.sampleAt > FEED_LOST_MS) this.dropHand(this.sampleT + FEED_LOST_MS);

    this.sim.advance(dtMs);
    const ran = this.sim.steps - this.simSteps;
    this.simSteps = this.sim.steps;
    // The simulation's remainder, kept beside its own: the same additions and subtractions it makes.
    if (!this.sim.paused && dtMs > 0) this.acc += Math.min(WB_MAX_FRAME_MS, dtMs) * this.sim.rate;
    this.acc -= ran * this.sim.stepMs;
    if (!(this.acc >= 0 && this.acc < this.sim.stepMs)) this.acc = 0;

    this.engaged = !this.sim.atRest;
    if (this.engaged) {
      this.sim.pose(this.pose);
      const feel = this.hands.feel;
      // How long ago the last sample arrived; below zero, none ever has. (A number, never a number-or-null: that would be boxed.)
      const age = this.sampleAt > Number.NEGATIVE_INFINITY ? now - this.sampleAt : -1;
      this.state = presenceOf(this.source, age, age >= 0 && age <= FEED_LOST_MS ? feel.state : 'none', feel.unsure);
      const inp = this.motion.input;
      const inside = this.pose.inside;
      // The ray: a hand's when one has it; otherwise the pointer's, or with none the middle of the view.
      inp.hand = this.handHasRay;
      inp.active = inside;
      if (!this.handHasRay) {
        inp.x = this.sim.pointing ? this.sim.pointX : 0;
        inp.y = this.sim.pointing ? this.sim.pointY : 0;
        inp.vx = 0; inp.vy = 0; inp.closing = 0; inp.hold = 0; inp.dragging = false; inp.dwell = 0;
      }
      inp.waiting = inside && this.state === 'no-hand';
      this.motion.remainder[0] = this.acc / this.sim.stepMs;
      this.motion.runFrame(ran);
    } else if (this.motion.steps !== 0) {
      // Outside and at rest: nothing of the inside is carried over to the next time in.
      this.motion.reset();
    }
    this.hear();
    return this.engaged;
  }

  /**
   * The sound's one call a frame (./sound.ts, WHERE IT GOES 2): what the Workbench measured, engaged
   * or not (outside and at rest is how it lets the device go). The pick is the last frame's, which is
   * the one on the screen. Nothing here decides a sound: the map does, from these.
   */
  private hear(): void {
    const sound = this.sound;
    if (!sound) return;
    const q = sound.input, sim = this.sim, s = sim.state, o = sim.quatOffset, p = this.pick, feel = this.hands.feel;
    q.t = sim.time; q.paused = sim.paused; q.enter = sim.enter; q.radius = sim.radius;
    q.inside = this.engaged && this.pose.inside;
    // The ARCBALL's turn, never the globe's own.
    q.qx = s[o]!; q.qy = s[o + 1]!; q.qz = s[o + 2]!; q.qw = s[o + 3]!;
    q.grabbed = sim.grabbed;
    q.ray = p.hit; q.x = this.motion.input.x; q.y = this.motion.input.y; q.cellLat = p.cellLat; q.cellLon = p.cellLon;
    q.hover = this.hoverIs ? this.hoverIs.id : null;
    q.context = this.selection.context;
    q.hand = this.handHasRay; q.pose = feel.pose; q.closing = feel.closing; q.dwell = feel.dwell; q.trust = feel.trust;
    sound.quantities(q);
  }

  /**
   * Once a frame, after the globe has turned: `quat` is its whole orientation this frame, `items`
   * what is pinned to it, and `index` (when the world is on the sphere) the way to find one of them
   * without reading them all. Finds what the ray is on and writes the marks, in their three layers.
   */
  resolve(quat: ArrayLike<number>, items: readonly HoloItem[], index: PickIndex | null = null): void {
    this.quat[0] = quat[0]!; this.quat[1] = quat[1]!; this.quat[2] = quat[2]!; this.quat[3] = quat[3]!;
    if (items !== this.items) {
      // Another map: what is chosen is found in it again, once, here; never per frame.
      this.items = items;
      this.index = index;
      if (this.selection.selected !== null) { const again = this.find(this.selection.selected); if (again) this.selectedIs = again; }
    }
    this.index = index;
    this.look();
    const m = this.marks;
    m.reset();
    if (!this.engaged) return;
    const p = this.pick;
    // The marks belong to the inside: they arrive with it.
    const show = this.pose.insideMix;
    if (show <= 0.01) return;

    // What the engine is pulled toward next step: the cell and the thing under the ray, as of now.
    const inp = this.motion.input;
    const hover = this.hoverIs;
    const card = this.hoverBody;
    // A card stops the ray: the grid behind it does not answer.
    inp.cellOn = p.hit && card < 0;
    inp.cellLat = p.cellLat;
    inp.cellLon = p.cellLon;
    inp.pinOn = hover !== null;

    const f = this.frame;
    f.quat[0] = this.quat[0]!; f.quat[1] = this.quat[1]!; f.quat[2] = this.quat[2]!; f.quat[3] = this.quat[3]!;
    f.n[PF.SHOW] = show;
    f.state = this.state;
    f.side = this.hands.feel.side;
    f.otherSide = this.hands.feel.otherSide;
    f.hit = p.hit;
    f.n[PF.LAT] = p.lat;
    f.n[PF.LON] = p.lon;
    f.reducedMotion = this.reduced;
    f.hover = false;
    f.hoverCard = false;
    if (hover && card >= 0 && this.cards) {
      // A card: the reticle is drawn toward its middle; its outline is the orbit layer's.
      this.cards.cardCentre(card, this.centre);
      f.hover = true;
      f.hoverCard = true;
      f.n[PF.HOVER_X] = this.centre[0]!; f.n[PF.HOVER_Y] = this.centre[1]!;
      f.hoverSelected = hover.id === this.selection.selected;
    } else if (hover) {
      // Where the pin is on the canvas, for the pull: its place on the sphere, flipped, turned and seen through the camera
      // as the globe draws it. Written out (it is `latLonInto`, a turn by the orientation and `projectPoint`): this is
      // the frame loop, and a number passed through a call that was not inlined is boxed.
      const la = hover.lat * DEG, lo = hover.lon * DEG;
      const s = this.pose.sphere;
      const vx = Math.cos(la) * Math.sin(lo) * this.pose.mirror * s, vy = Math.sin(la) * s, vz = Math.cos(la) * Math.cos(lo) * s;
      const qx = this.quat[0]!, qy = this.quat[1]!, qz = this.quat[2]!, qw = this.quat[3]!;
      const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
      const wx = vx + qw * tx + (qy * tz - qz * ty), wy = vy + qw * ty + (qz * tx - qx * tz), wz = vz + qw * tz + (qx * ty - qy * tx);
      const m4 = this.pose.viewProj;
      const w = m4[3]! * wx + m4[7]! * wy + m4[11]! * wz + m4[15]!;
      if (w >= this.pose.near) {
        f.hover = true;
        f.n[PF.HOVER_X] = (m4[0]! * wx + m4[4]! * wy + m4[8]! * wz + m4[12]!) / w;
        f.n[PF.HOVER_Y] = (m4[1]! * wx + m4[5]! * wy + m4[9]! * wz + m4[13]!) / w;
        f.n[PF.HOVER_LAT] = hover.lat; f.n[PF.HOVER_LON] = hover.lon;
        f.hoverSelected = hover.id === this.selection.selected;
      }
    }
    // The wall's share: the grid's cells (under the tiles), then what marks a place on it (over them).
    this.presence.writeSurface(m, this.motion, f);

    // What is chosen wears its rings where it lives on the wall; the options ring opens there too,
    // unless it was asked for on the file's card and the card is still up (the orbit layer draws that one).
    const selected = this.selectedIs;
    if (selected && !selected.moon) {
      m.ring(selected.lat, selected.lon, MARK.selectDeg, MARK.selectWeight * show);
      m.ring(selected.lat, selected.lon, MARK.selectOuterDeg, MARK.selectWeight * 0.7 * show);
      if (!(this.ringOnCard && this.cards !== null && this.cards.hasCard(selected.id))) m.context(selected.lat, selected.lon, this.sim.context, MARK.contextWeight * show);
    }
    // From here on: over everything.
    m.cutB = m.n;
    this.presence.writeTop(m, this.motion, f);
  }

  /** What the ray is on, from the last frame's camera and orientation. The ray is the pointer, or with none the middle of the view. */
  private look(): void {
    const sim = this.sim;
    this.ray[0] = sim.pointing ? sim.pointX : 0;
    this.ray[1] = sim.pointing ? sim.pointY : 0;
    let item: HoloItem | null = null;
    let body = -1;
    if (!this.engaged || !this.pose.inside) { this.pick.hit = false; this.pick.index = -1; }
    else {
      pickRay(this.pose, this.quat, 0, this.items, this.ray, this.pick, 15, this.index);
      // A card is in front of the wall: it takes the ray.
      body = this.cards ? this.cards.cardAt(this.ray) : -1;
      if (body >= 0) item = this.cards!.cardItem(body);
      if (!item) { body = -1; item = this.pick.index >= 0 ? this.items[this.pick.index] ?? null : null; }
    }
    this.hoverBody = body;
    this.hoverIs = item;
    const under = item ? item.id : null;
    if (under !== this.selection.hover) this.selection = { ...this.selection, hover: under };
  }

  /** An item by its id: asked when the choice changes or the map does, never in the frame loop. */
  private find(id: string): HoloItem | null {
    for (let i = 0; i < this.items.length; i++) if (this.items[i]!.id === id) return this.items[i]!;
    return null;
  }

  /** For the page's words: read a few times a second, never in the frame loop. */
  readout(): WorkbenchReadout {
    const p = this.pick;
    const feel = this.hands.feel;
    return {
      rest: this.sim.rest,
      active: this.active,
      enter: this.sim.enter,
      radius: this.sim.radiusTarget,
      hit: p.hit,
      lat: p.lat,
      lon: p.lon,
      hover: this.hoverIs,
      card: this.hoverBody >= 0,
      selected: this.selectedIs,
      context: this.selection.context,
      unavailable: this.unavailable,
      hands: { state: this.state, phase: feel.phase, dwell: feel.dwell, second: feel.other }
    };
  }

  /* ────────────────────────── the mouse ────────────────────────── */

  /**
   * The mouse on the canvas, as scene actions (`WorkbenchPointer`). Listens only: while the
   * Workbench is off every handler returns at once, so the stage still drags the window.
   */
  attach(canvas: HTMLCanvasElement): () => void {
    const live = (): boolean => this.layout || this.sim.target === 1 || this.engaged;
    const at = (e: MouseEvent): PointerSample => {
      const r = canvas.getBoundingClientRect();
      const s = this.sample;
      s.x = e.clientX - r.left; s.y = e.clientY - r.top; s.width = r.width; s.height = r.height; s.t = e.timeStamp;
      return s;
    };
    const run = (actions: readonly WorkbenchAction[]): void => { for (let i = 0; i < actions.length; i++) this.act(actions[i]!); };
    const down = (e: PointerEvent): void => {
      if (!live() || e.button !== 0) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
      run(this.pointer.press(at(e)));
    };
    const move = (e: PointerEvent): void => { if (live()) run(this.pointer.move(at(e))); };
    const up = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
      if (live()) run(this.pointer.release(at(e)));
      else run(this.pointer.cancel(e.timeStamp));
    };
    const cancel = (e: PointerEvent): void => run(this.pointer.cancel(e.timeStamp));
    const leave = (e: PointerEvent): void => { if (live()) run(this.pointer.leave(e.timeStamp)); };
    const wheel = (e: WheelEvent): void => {
      if (!live()) return;
      e.preventDefault();
      run(this.pointer.wheel(e.deltaY, e.timeStamp));
    };
    const menu = (e: MouseEvent): void => {
      if (!live()) return;
      e.preventDefault();
      run(this.pointer.context(at(e)));
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('contextmenu', menu);
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('contextmenu', menu);
    };
  }
}
