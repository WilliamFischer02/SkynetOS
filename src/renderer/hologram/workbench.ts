import { glyphOf } from '@shared/globe-atlas.js';
import type { HoloItem } from '@shared/holo-scene.js';
import { normalisePath } from '@shared/usage.js';
import type { AgentOrb, AgentsReport } from '@shared/workbench-agents.js';
import type { SinceReport } from '@shared/workbench-since.js';
import { agentSound, waitDeed } from '@shared/workbench-agents-view.js';
import { createPose, latLonInto, type CameraPose } from '@shared/workbench-camera.js';
import { NO_SELECTION, WorkbenchPointer, canEnter, createPick, pickRay, reduceSelection, type Pick, type PickIndex, type Pickable, type PointerSample, type WorkbenchAction, type WorkbenchKey, type WorkbenchSelection } from '@shared/workbench-control.js';
import { DEED_RULES, deedAllowed, type DeedBy, type DeedResult, type WorkbenchDeed } from '@shared/workbench-deeds.js';
import { WorkbenchHands, type HandsPhase, type WorkbenchHandSample, type WorkbenchHandsConfig } from '@shared/workbench-hands.js';
import { createLatch, latchCaption, latchStep, latchSubject, type LatchState, type LatchSubject } from '@shared/workbench-latch.js';
import { clampFraction } from '@shared/workbench-layout.js';
import { STOP, deedAsked, deedIsHere, isOrbKey, orbIdOf, orbKey, orbSubject, streamLine, type BenchCommand } from '@shared/workbench-meet.js';
import { WorkbenchMotion, presenceOf, senseHand, type HandsSource, type PresenceState } from '@shared/workbench-motion.js';
import {
  NAV, NavTurn, initialNav, navDeed, navIndex, navReduce, placeAt, stationBroken, threadPoints, viewOf, viewRadius, type NavIndex, type NavState, type NavStation, type NavStep,
  type StationFile
} from '@shared/workbench-nav.js';
import { RING, RING_GEOM, RING_OUT, WorkbenchRing, ringDeed, ringFace, ringLine, ringRefusal, subjectOfFile, subjectOfOrb, type RingFace, type RingOut, type RingSubject, type RingView } from '@shared/workbench-ring.js';
import { answerAsk, type VoiceWorld, type WorkbenchSaid } from '@shared/workbench-sentences.js';
import { WB_MAX_FRAME_MS, WorkbenchSim, type WorkbenchRest } from '@shared/workbench-sim.js';
import type { WorldEntry, WorldSnapshot } from '@shared/workbench-slots.js';
import { tickFor, type WindowTickKind } from '@shared/workbench-ticks.js';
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
 * WHAT THE RAY IS ON (2026-11-30, when the layers met; wave 3 added the first two). ONE answer, found
 * here, for every layer (packages/shared/workbench-meet.ts `RAY_ORDER`: whatever is drawn in front):
 *
 *   - THE OPTIONS RING, while it is open and the ray is on it: it is drawn over everything but the
 *     pointer, and its plate puts out what is behind it. What the ray is "on" there is the thing the
 *     ring is about (so a tap in its middle changes nothing, and nothing behind its plate answers);
 *   - an agent's ORB, or its waiting mark at the edge of the view (`orbs`, which is the agents' layer);
 *   - a CARD in orbit, when the ray crosses one (`cards`, which is the orbit layer): it is in front
 *     of the wall, so it takes the ray, exactly as it covers what is behind it;
 *   - otherwise the FILE on the wall nearest the ray, within reach: asked of the world layer's
 *     lattice (`index`) when the world is on the sphere, never by reading 4,096 items; or, with no
 *     world, of the scene's own two dozen pins.
 *
 * Hover, selection and the options ring are of the FILE, by its id, whichever of the two it was
 * found as; `hoverItem` and `selectedItem` are the items themselves, kept, so nothing is searched
 * for by id in the frame loop. An agent's orb is chosen by its session (`orbKey`), and is never an
 * item: nothing on the wall is lit for it. The world layer and the orbit layer both READ these:
 * neither finds its own hover any more, so they cannot disagree.
 *
 * THE LENS DOES NOT CHANGE WHAT IS CHOSEN. With the lens on, what the ray is on is still this one
 * answer (the pin within reach), which is the file the lens's plate of facts is about; the other
 * rows the lens names are neighbours, and none of them is "this" until the ray is on it. So the ring,
 * the latch and a tap all mean the same file with the lens on as with it off.
 *
 * WAVE 3, JOINED HERE (2026-11-30):
 *
 *   the ring       `ring` (workbench-ring.ts). Every action is offered to it first; the selection's
 *                  reducer stays the one place that decides whether it is open (`ring.follow`).
 *   deeds          `perform(deed, by)`. A VIEW deed is carried out here (the lens, bring, back, a
 *                  station, the thread, one session's files, since you left). Every other is MAIN's
 *                  (`ports.deed`, the `hologram:deed` channel): it performs it or refuses it in words,
 *                  and the words are shown. Nothing here approves, answers, stops or deletes: there
 *                  is no deed that does (workbench-deeds.ts).
 *   getting around `turn` (a planned turn of the globe, flown on the simulation's own steps and never
 *                  against a hand), the thread and the stations (`navState`), and THE LATCH (`latch`):
 *                  what the ray is on when the wake word is heard is "this" until the sentence is dealt with.
 *   agents         `orbs` is asked what the ray is on; a waiting agent's mark leads to exactly one
 *                  thing, `go-to-terminal`, and only when he asks for it: it is chosen first, and
 *                  chosen AGAIN (or Enter) to go. A wait is shown and never answered.
 *   since you left LEADS EVERY ENTRY: it plays when the eye comes inside (or when its report arrives,
 *                  if he has done nothing yet), and anything he DOES skips it at once. Looking round
 *                  with the ray is not doing: a hand that is merely offered must not cost him the answer.
 *   a hand         the reach fitted to an elbow at the lap (the app's: `renderer.ts` hands it in), the
 *                  frame's measurements (`senseHand`), and the wrist (`ports.tick`).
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
  /** WAVE 3. An agent's orb under the ray, and the one chosen: as main reported them. */
  orb: AgentOrb | null;
  selectedOrb: AgentOrb | null;
  /** The options ring's one line while it is open (workbench-ring.ts `ringLine`), else null. */
  ring: string | null;
  lens: boolean;
  /** The session the wall is asked to show alone, or null. */
  only: string | null;
  /** The thread: how many places back, and whether it is drawn. */
  thread: number;
  threadOn: boolean;
  /** The stations that hold a view, as their numbers; a broken one (its place has left the map) with `!`. */
  stations: string;
  /** A planned turn is in flight. */
  turning: boolean;
  /** `[name]` while a subject is latched for a sentence, else ''. */
  latch: string;
  /** Agents waiting on him now. */
  waiting: number;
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

/** The agents' orbs the ray can find, and their report: the agents' layer (./agents-layer.ts), as far as the controller needs it. */
export interface OrbSource {
  /** The orb (or its mark at the edge) under a point of the canvas, NDC: its index in the report, or -1. From the last frame drawn. */
  pick(ndcX: number, ndcY: number): number;
  /** Where orb `index` is on the canvas, NDC, into `out`; false when it is not in view. */
  where(index: number, out: Float64Array): boolean;
  /** The next waiting orb after `index` (-1 to begin), round and round; -1 when nobody waits. */
  waitingAfter(index: number): number;
  setReport(report: AgentsReport | null, sim: { readonly time: number }): void;
  readonly view: {
    readonly count: number;
    readonly waiting: number;
    orb(index: number): AgentOrb | null;
    indexOf(id: string): number;
    readonly source: Uint8Array;
    readonly events: readonly { kind: Parameters<typeof agentSound>[0]; id: string; index: number }[];
    readonly eventCount: number;
    clearEvents(): void;
  };
}

/** "Since you left", as far as the controller drives it: the since layer (./since-layer.ts). */
export interface SincePort {
  setReport(report: SinceReport | null): void;
  play(sim: { readonly time: number }): void;
  skip(): void;
  seen(path: string): boolean;
  seenAll(): void;
  readonly playing: boolean;
  readonly view: { readonly report: unknown };
}

/** The lens's switch: the world layer (./world-layer.ts). */
export interface LensPort {
  setLens(on: boolean): void;
  readonly lensOn: boolean;
}

/** What getting around draws: the navigation layer (./nav-layer.ts), told on events and never per frame. */
export interface NavPort {
  setThread(points: ArrayLike<number>, count: number, on: boolean): void;
  setStations(stations: readonly (NavStation | null)[], broken?: readonly boolean[]): void;
  setLatch(state: LatchState | null, at: ArrayLike<number> | null): void;
  setTurn(turn: NavTurn | null): void;
}

/**
 * Everything the controller reaches OUTSIDE the window through, handed in by ./useWorkbench.ts. All
 * of it is optional: a controller with none of it (a test, a probe, an older main) still draws and
 * steers, and says in words what it could not do.
 */
export interface BenchPorts {
  /** A reach or a speak deed, to main (`hologram:deed`): performed, or refused in words. Null: this bridge has no such channel. */
  deed: ((deed: WorkbenchDeed, by: DeedBy) => Promise<DeedResult>) | null;
  /** One of the hand's own feels, for the wrist (`hologram:tick`). */
  tick: ((kind: WindowTickKind) => void) | null;
  /** A line for the caption, in the board's voice. */
  say: (line: string, ms?: number) => void;
  /** A line JARVIS speaks: the answer to a sentence. */
  speak: ((line: string) => void) | null;
  /** The stations changed: main keeps the file. Null: nothing keeps them, and that is said. */
  stations: ((file: StationFile) => void) | null;
  /** One session's files only, asked of the feed (the session picker's own channel). Null: the feed is not asked. */
  filter: ((id: string | null) => void) | null;
}

const NO_PORTS: BenchPorts = { deed: null, tick: null, say: () => undefined, speak: null, stations: null, filter: null };

/**
 * SNAP (packages/shared/workbench-detent.ts `SnapIndex`), as far as the controller needs it: an index
 * that stands in front of the one `resolve` is handed. For a HAND's ray it keeps the pin the ray has
 * taken; for the mouse and the keys it answers exactly as the index behind it, call for call.
 */
export interface SnapPort {
  over(items: readonly Pickable[], inner: PickIndex | null): PickIndex;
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
/** The lens held on one file this long: he has looked at it, and its "since you left" mark goes. */
const LOOKED_MS = 600;
const NO_INDEX: NavIndex = { rev: -1, places: [], byPath: new Map() };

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
  /** THE OPTIONS RING (workbench-ring.ts): eight directions that never change their meaning. The ring layer reads it. */
  readonly ring = new WorkbenchRing();
  /** A planned turn of the globe in flight: bring, back, a station (workbench-nav.ts). The navigation layer reads it. */
  readonly turn = new NavTurn();
  /** THE LATCH (workbench-latch.ts): what "this" is while he speaks. */
  readonly latch: LatchState = createLatch();
  /** The cards the ray can find. renderer.ts sets it to the orbit layer; a test may leave it null. */
  cards: CardSource | null = null;
  /** The agents' orbs the ray can find. renderer.ts sets it to the agents' layer. */
  orbs: OrbSource | null = null;
  /** "Since you left". renderer.ts sets it to the since layer. */
  since: SincePort | null = null;
  /** The lens's switch. renderer.ts sets it to the world layer. */
  lens: LensPort | null = null;
  /** The snap. renderer.ts makes it; a test may leave it null, and the ray is then the bare pick's. */
  snap: SnapPort | null = null;
  /** What getting around draws. renderer.ts sets it to the navigation layer. */
  private navPort: NavPort | null = null;
  /** Main, the wrist, the caption, the voice: ./useWorkbench.ts hands them in. */
  ports: BenchPorts = NO_PORTS;
  /** Stream mode (docs/07 § Streaming safety): no full path is said. */
  stream = false;
  /**
   * The Workbench's sound, or null until he has gone inside once: ./useWorkbench.ts makes it on that
   * first act of his (a click, a key, a sentence, a hand) and hands it in, so nothing that only draws
   * (a probe, a test, a window nobody has touched) ever holds a sound that could play.
   */
  sound: SoundPort | null = null;
  private readonly hands: WorkbenchHands;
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
  /** The orb the ray is on (its index in the report), or -1; and the session chosen, or null. */
  private hoverOrbAt = -1;
  private selectedOrbId: string | null = null;
  /** What stopped the ray (`STOP`): the wall, a card, an orb, the ring. And what the ray is on, as the selection's key. */
  private stop: number = STOP.wall;
  private underKey: string | null = null;
  /** The options ring was asked for on a card: it opens round the card while the card is there. */
  private ringOnCard = false;
  private engaged = false;
  private canvasW = 0;
  private canvasH = 0;
  /** The picture the light is drawn into (the canvas, or 1/N of it): the ring aims on it. */
  private picW = 960;
  private picH = 540;
  /** The window's Workbench layout: on, and the fraction the picture is rendered at. 1 when off. */
  private layout = false;
  private wantFraction = 1;
  private reduced = false;
  /** The simulation's steps as of the last frame, how many ran in it, and the remainder of a step, kept beside its own. */
  private simSteps = 0;
  private ran = 0;
  private acc = 0;
  /** Hands: what main says of the camera, when the last sample arrived (this window's clock) and its own time, and whether a hand has the ray. */
  private source: HandsSource = 'unknown';
  private sampleAt = Number.NEGATIVE_INFINITY;
  private sampleT = 0;
  private handHasRay = false;
  private state: PresenceState = 'switch-off';
  /** How sharp the tap being carried out is: a hand's own, or a click's. */
  private tapStrength = 0.7;
  /** WAVE 3. The map as main sent it: every entry by its path, and every place a name can mean. */
  private readonly entries = new Map<string, WorldEntry>();
  private places: NavIndex | null = null;
  private agents: AgentsReport | null = null;
  /** The ring's subject and what applies to it: made again when the choice, the map or the report changes. */
  private subject: RingSubject = {};
  private face: RingFace = ringFace({});
  private only: string | null = null;
  private navState: NavState = initialNav();
  private readonly threadAt = new Float32Array(3 * (NAV.threadMax + 2));
  /** The latch's tick, made once: a frame makes no object. */
  private readonly latchTick = { type: 'tick' as const, t: 0 };
  private latchWas: LatchState['phase'] = 'idle';
  /** This window's clock as of the last frame, ms: what the latch's events are stamped with. */
  now = 0;
  /** SINCE YOU LEFT leads the entry: it is still owed (he has come in, or is coming, and has done nothing yet). */
  private entryDue = false;
  private wasInside = false;
  /** A report has come since he last left: it is this visit's, and the entry may play it. */
  private sinceFresh = false;
  /** The selection's key for the orb under the ray, kept: a frame makes no string. */
  private orbKeyId: string | null = null;
  private orbKeyIs: string | null = null;
  /** He put the changes away (the deed `since`, off): the layer is not drawn until he asks again. */
  private sinceHidden = false;
  /** The first report of a visit: the waits in it were there when he came in, and are not news. */
  private agentsFresh = true;
  /** The lens held on one file: which, and since when (simulation ms). */
  private lookId: string | null = null;
  private lookSince = 0;
  /** The right button holds the ring. */
  private rightDown = false;
  /** Set when the camera's shader did not compile: the orb goes on as it was, and this says why there is no inside. */
  unavailable: string | null = null;

  /**
   * `hands`: the mapping from a hand to the view (workbench-hands.ts). Left out, it is the mapping
   * phase 1 measured, which every earlier test pins; the APP hands in the reach fitted to an elbow at
   * the lap (`reachHands(DEFAULT_REACH)`, workbench-reach.ts; renderer.ts).
   */
  constructor(options: { hands?: Partial<WorkbenchHandsConfig> } = {}) {
    this.hands = options.hands ? new WorkbenchHands(options.hands) : new WorkbenchHands();
  }

  /** 1/N: the intensity and post passes are N times smaller each way. 1 outside the Workbench layout. */
  get fraction(): number { return this.layout ? this.wantFraction : 1; }

  setLayout(on: boolean, fraction: number): void {
    this.layout = on;
    this.wantFraction = clampFraction(fraction);
  }

  setReducedMotion(on: boolean): void { this.reduced = on; this.sim.setReducedMotion(on); this.motion.setReducedMotion(on); }

  /** The canvas's size in device pixels: what `canEnter` judges. */
  setCanvas(width: number, height: number): void { this.canvasW = width; this.canvasH = height; }

  /** The picture the light is drawn into, in ITS pixels (the rendered size): where the ring is drawn, and so where the ray aims it. */
  setPicture(width: number, height: number): void {
    if (width === this.picW && height === this.picH) return;
    this.picW = width; this.picH = height;
    this.ring.setPicture(width, height);
  }

  /** What main's gesture status says of the camera (./useWorkbench.ts reads the store): for the honest states. */
  setHandsSource(source: HandsSource): void { this.source = source; }

  /** The navigation layer: given the turn it reads, and what there already is to draw. */
  set nav(port: NavPort | null) {
    this.navPort = port;
    if (port) { port.setTurn(this.turn); this.showNav(); }
  }
  get nav(): NavPort | null { return this.navPort; }

  /* ────────────────────────── what the layers read ────────────────────────── */

  /** What the ray is on now: the file, as an item; null on empty map and off the globe. */
  get hoverItem(): HoloItem | null { return this.hoverIs; }
  /** The body of the card the ray is on (orbit-layer.ts), or -1. */
  get hoverCard(): number { return this.hoverBody; }
  /** What is chosen, as an item. */
  get selectedItem(): HoloItem | null { return this.selectedIs; }
  /** The index, into the items `resolve` was last given, of the file on the WALL under the ray; -1 for none, and while the ray is on a card, an orb or the ring. */
  get wallIndex(): number { return this.stop !== STOP.wall ? -1 : this.pick.index; }
  /** Something in front of the wall has the ray (a card, an orb, the ring): the wall behind does not answer, and the lens has no region there. */
  get rayStopped(): boolean { return this.stop !== STOP.wall; }
  /** The old eight arcs round a card (phase 1). Never, once the ring has a layer of its own: that draws the ring wherever it was asked for. */
  get ringAtCard(): boolean { return !this.marks.ringLayer && this.selection.context && this.ringOnCard; }
  /** The Workbench has the window (its layout is on), or the camera is anywhere but at rest outside. */
  get active(): boolean { return this.layout || this.engaged || this.sim.target === 1; }
  /** "Since you left" is to be drawn: he has not put it away. */
  get sinceShown(): boolean { return !this.sinceHidden; }
  /** How many steps the simulation ran in the last frame: the clock the stepped marks march on. */
  get ranSteps(): number { return this.ran; }
  /** The options ring is open: its keys are its own (./useWorkbench.ts asks it first). */
  get ringOpen(): boolean { return this.ring.isOpen; }

  /* ────────────────────────── what main sends ────────────────────────── */

  /**
   * The map, as main sent it and ./useWorkbench.ts checked it (the same snapshot the world layer is
   * given): every entry by its path, and every place a name can mean. An event: this may allocate.
   */
  setMap(snapshot: WorldSnapshot | null): void {
    this.entries.clear();
    if (!snapshot) { this.places = null; }
    else {
      for (const e of snapshot.entries) this.entries.set(normalisePath(e.path), e);
      if (!this.places || this.places.rev !== snapshot.rev || this.places.places.length === 0) this.places = navIndex(snapshot);
    }
    this.face = this.refreshFace();
    this.showNav();
  }

  /**
   * The agents' report, as main sent it and ./useWorkbench.ts read it. The orbs go to the layer; the
   * report is kept for sentences and for the ring. A wait that BEGAN since the last report is heard
   * once; the waits a visit's first report carries were there when he came in, and are not news.
   */
  setAgents(report: AgentsReport | null): void {
    this.agents = report;
    const orbs = this.orbs;
    if (orbs) {
      orbs.setReport(report, this.sim);
      const view = orbs.view;
      const sound = this.sound;
      if (sound && !this.agentsFresh && this.engaged) {
        for (let i = 0; i < view.eventCount; i++) {
          const e = view.events[i]!;
          const heard = agentSound(e.kind, e.id, this.sim.time, e.index >= 0 && view.source[e.index] === 1);
          if (heard) sound.event(heard);
        }
      }
      view.clearEvents();
    }
    if (report) this.agentsFresh = false;
    // A chosen session the report no longer carries is not chosen any more: nothing is acted on that is not there.
    if (this.selectedOrbId !== null && !this.orbOf(this.selectedOrbId)) this.choose(null, null);
    this.face = this.refreshFace();
  }

  /**
   * "Since you left", as main sent it and ./useWorkbench.ts read it: to the layer, and, when the entry
   * is still OWED and he is inside, played from the top. A report is this visit's when it came after
   * he last left: main builds one as he goes in, and it may reach the window before the camera has
   * set off or after it has arrived.
   *
   * MAIN SENDS IT AGAIN on every request that says he is inside (going in, `inside`, the D key). A
   * re-send never replays the entry over him: the entry is owed once a visit, and is not owed once
   * it has played or he has done anything; and the same absence sent again leaves a playing entry
   * playing where it was (packages/shared/workbench-since-view.ts `setReport`).
   */
  setSince(report: SinceReport | null): void {
    const since = this.since;
    if (!since) return;
    since.setReport(report);
    if (!report) return;
    this.sinceFresh = true;
    if (this.entryDue && this.engaged && this.pose.inside) { this.sinceHidden = false; since.play(this.sim); this.entryDue = false; }
  }

  /** He did something the controller does not carry out itself (the page's own keys: the display, the sound, the help): "since you left" gives way to it as to any act. */
  touched(): void { this.did(); }

  /** The stations as main read them off the disk. */
  setStations(file: StationFile): void {
    this.navState = navReduce(this.navState, { type: 'stations', file }).state;
    this.showNav();
  }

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

  /** Anything he DOES: "since you left" gives way at once, and is not owed any more. */
  private did(): void {
    this.entryDue = false;
    if (this.since && this.since.playing) this.since.skip();
  }

  /** One scene action, from anywhere. `by`: who made it (a deed taken from the ring is asked for in that name). */
  act(action: WorkbenchAction, by: DeedBy = 'key'): void {
    if (action.kind === 'enter' && (this.unavailable || !canEnter(this.canvasW, this.canvasH).ok)) return;
    if (action.kind === 'enter') {
      // A visit begins: the thread starts again from nothing, and the first thing shown is what changed.
      if (this.sim.target === 0) {
        this.navState = navReduce(this.navState, { type: 'enter' }).state;
        this.showNav();
        this.entryDue = true;
        this.sinceHidden = false;
        this.agentsFresh = true;
      }
    } else if (action.kind !== 'point') {
      this.did();
      // He is going: whatever main last said of what changed was for the visit that is ending.
      if (action.kind === 'leave') this.sinceFresh = false;
    }
    // The ray moved: find what it is on NOW, so a select in the same breath takes the right thing.
    if (action.kind === 'point') { this.sim.apply(action); this.look(); }
    // A key turns the globe: the ray goes back to the middle of the view, where a key can aim it.
    if (action.kind === 'rotate' && action.phase === 'nudge' && this.sim.pointing) { this.sim.apply({ kind: 'point', on: false, t: action.t }); this.look(); }
    // THE RING, first: latched open, the ray aims it and a tap takes what is aimed.
    const out = this.ring.action(action, by);
    if (out !== RING_OUT.none) { this.ringOut(out, action.t); return; }
    if (action.kind === 'rotate') this.steered(action.phase === 'nudge');

    const under = this.underKey;
    const was = this.selection;
    // A waiting agent that is already chosen, chosen again: the ONE thing its mark leads to. Never an answer.
    if (action.kind === 'select' && this.hoverOrbAt >= 0 && under !== null && under === was.selected && !was.context) {
      const orb = this.orbs ? this.orbs.view.orb(this.hoverOrbAt) : null;
      if (orb && orb.state === 'waiting') { this.goToWait(orb, by); return; }
    }
    const next = reduceSelection(was, action, under);
    this.selection = next;
    if (next.selected !== was.selected) this.choose(next.selected, this.hoverIs && this.hoverIs.id === next.selected ? this.hoverIs : null);
    if (action.kind === 'context') {
      // Where the ring opens is where it was asked for: on the card, when the ray was on one.
      if (next.context && (!was.context || next.selected !== was.selected)) this.ringOnCard = this.hoverBody >= 0;
      this.sim.apply({ kind: 'context', open: next.context, t: action.t });
      // Asked for with nothing to open it on: said, not ignored.
      if (!next.context && !was.context && under === null && was.selected === null) this.sound?.event({ kind: 'refuse', t: this.sim.time });
    } else if (action.kind !== 'point') {
      const did = this.sim.apply(action);
      // The sphere is already as large, or as small, as it goes.
      if (action.kind === 'expand' && !did && this.pose.inside) {
        this.sound?.event({ kind: 'refuse', t: this.sim.time });
        if (by === 'hand') this.feel(tickFor({ what: 'limit', by }));
      }
    }
    if (action.kind === 'select') {
      // A tap that landed on the sphere answers where it landed: the ripple starts at the ray, in the body's frame.
      if (this.pick.hit && this.stop === STOP.wall) {
        const d = latLonInto(this.pick.lat, this.pick.lon, this.scratch);
        this.motion.tap(d[0]!, d[1]!, d[2]!, this.tapStrength);
      }
      this.sound?.event({ kind: 'tap', t: this.sim.time, target: under !== null ? 'pin' : 'empty', strength: this.tapStrength, x: this.motion.input.x });
    }
    // The selection's reducer has decided whether the ring is open: the ring follows it, and opens where the ray was.
    const open = this.ring.isOpen;
    this.ring.follow(this.selection, by, action.t, this.ray[0]!, this.ray[1]!);
    if (this.ring.isOpen && !open) this.face = this.refreshFace();
  }

  /** A choice was made, or cleared: the item itself, or the session; and what the ring can do with it. */
  private choose(key: string | null, item: HoloItem | null): void {
    if (key === null) { this.selectedIs = null; this.selectedOrbId = null; }
    else if (isOrbKey(key)) { this.selectedIs = null; this.selectedOrbId = orbIdOf(key); }
    else {
      this.selectedOrbId = null;
      this.selectedIs = item ?? this.find(key);
      // He has looked at it: its "since you left" mark goes.
      if (this.selectedIs && this.since) this.since.seen(this.selectedIs.path);
    }
    this.face = this.refreshFace();
  }

  /** He turned the globe himself: he is no longer where the last deed put him, and a key stops a turn in flight. */
  private steered(byKey: boolean): void {
    if (byKey && this.turn.active) { this.turn.cancel(); this.turnOver(); }
    if (this.navState.here) { this.navState = navReduce(this.navState, { type: 'steered' }).state; this.showNav(); }
  }

  /* ────────────────────────── the ring ────────────────────────── */

  /** What the ring is open on, and what applies to it (`ringFace`). Events only: this allocates. */
  private refreshFace(): RingFace {
    const view: RingView = { lens: this.lens ? this.lens.lensOn : false, only: this.only };
    const orbs = this.agents ? this.agents.orbs : [];
    let subject: RingSubject = {};
    if (this.selectedOrbId !== null) {
      const orb = this.orbOf(this.selectedOrbId);
      if (orb) subject = subjectOfOrb(orb, view);
    } else if (this.selectedIs && !this.selectedIs.moon) {
      const item = this.selectedIs;
      const path = normalisePath(item.path);
      const entry = this.entries.get(path) ?? { path, ...(item.kind === 'folder' ? { dir: true } : {}) };
      subject = subjectOfFile(entry, orbs, view, glyphOf(path, { directory: entry.dir === true }));
    }
    this.subject = subject;
    const face = ringFace(subject);
    this.ring.setFace(face);
    return face;
  }

  /** What an input came to, when it was the ring's: a sector taken, one refused, or the ring closed. */
  private ringOut(out: RingOut, t: number): void {
    if (out === RING_OUT.take) {
      const sector = this.ring.taken, by = this.ring.takenBy;
      const deed = ringDeed(sector, this.subject);
      this.did();
      this.closeRing(t);
      this.sound?.event({ kind: 'tap', t: this.sim.time, target: 'pin', strength: this.tapStrength, x: this.motion.input.x });
      const mine = deed !== null && deedAllowed(deed.deed, by);
      if (by === 'hand') this.feel(tickFor({ what: 'choice', by, locked: !mine }));
      if (deed) this.perform(deed, by, sector);
    } else if (out === RING_OUT.refuse) {
      this.ports.say(ringRefusal(this.ring.refused, this.face), 5000);
      this.sound?.event({ kind: 'refuse', t: this.sim.time });
      if (this.ring.by === 'hand') this.feel('refuse');
    } else if (out === RING_OUT.cancel) {
      this.closeRing(t);
    }
  }

  /** The ring closes through the reducer, as it opened: the choice it was open on is kept. */
  private closeRing(t: number): void {
    const was = this.selection;
    if (was.context) {
      this.selection = reduceSelection(was, { kind: 'context', open: false, t }, was.selected);
      this.sim.apply({ kind: 'context', open: false, t });
    }
    this.ring.follow(this.selection, 'key', t, this.ray[0]!, this.ray[1]!);
  }

  /**
   * A key, offered to the open ring BEFORE the Workbench's own keys see it. True: it was the ring's
   * (the arrows aimed it, Enter or a digit took a sector, C closed it), and nothing else is done with
   * it. Escape is NOT read here: it is the window's STOP first (`escape`).
   */
  ringKey(e: WorkbenchKey, t: number): boolean {
    if (!this.ring.isOpen || e.key === 'Escape') return false;
    const out = this.ring.key(e, t);
    if (out === RING_OUT.none) return false;
    this.ringOut(out, t);
    return true;
  }

  /** Escape, after the window's STOP: an open ring closes (true), a listening latch is let go, and only then is it the way out (false). */
  escape(t: number): boolean {
    latchStep(this.latch, { type: 'cancel', t: this.now });
    if (this.ring.isOpen) { this.closeRing(t); return true; }
    this.did();
    return false;
  }

  /* ────────────────────────── deeds ────────────────────────── */

  private feel(kind: WindowTickKind | null): void {
    if (kind && this.ports.tick) this.ports.tick(kind);
  }

  private refused(line: string, sector = -1): void {
    this.ports.say(line, 6000);
    this.sound?.event({ kind: 'refuse', t: this.sim.time });
    if (sector >= 0) this.ring.noteRefused(sector);
  }

  /**
   * One deed of the closed list (workbench-deeds.ts), asked for by `by`. A view deed is carried out
   * HERE. Every other goes to main, which performs it or refuses it in words: the words are shown.
   * `sector`: the ring's sector it was taken from, so a refusal flashes there. `quiet`: a sentence has
   * already said what is being done; only a refusal is said again.
   */
  perform(deed: WorkbenchDeed, by: DeedBy, sector = -1, quiet = false): void {
    if (!deedAllowed(deed.deed, by)) { this.refused(`A ${by.toUpperCase()} MAY NOT ASK FOR ${deed.deed.toUpperCase()} — SAY IT, OR TYPE IT`, sector); return; }
    if (deed.deed !== 'since' || !deed.on) this.did();
    if (deedIsHere(deed.deed)) { this.view(deed, sector, quiet); return; }
    const send = this.ports.deed;
    if (!send) { this.refused(`${RING.find((s) => s.deed === deed.deed)?.word ?? deed.deed.toUpperCase()} NEEDS MAIN — RESTART SKYNETOS FOR IT`, sector); return; }
    if (!quiet) this.ports.say(deedAsked(deed), 2500);
    const class_ = DEED_RULES[deed.deed].class;
    send(deed, by).then((result) => {
      // Main said no: in its words, never a silent no.
      if (!result.ok) { this.refused(result.error || `${class_.toUpperCase()} REFUSED, AND MAIN DID NOT SAY WHY`, sector); return; }
      if (result.said) this.ports.say(result.said, 4000);
    }, (err: unknown) => {
      this.refused(`MAIN DID NOT ANSWER — ${((err as Error)?.message ?? String(err)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')}`, sector);
    });
  }

  /** A view deed: it changes what this window shows, and nothing else. */
  private view(deed: WorkbenchDeed, sector: number, quiet: boolean): void {
    const say = (line: string): void => { if (!quiet) this.ports.say(line, 3000); };
    switch (deed.deed) {
      case 'lens': {
        if (!this.lens) { this.refused('THE LENS NEEDS THE MAP ON THE WALL', sector); return; }
        this.lens.setLens(deed.on);
        this.lookId = null;
        say(deed.on ? 'LENS ON' : 'LENS OFF');
        this.face = this.refreshFace();
        return;
      }
      case 'since': {
        if (!this.since) { this.refused('SINCE YOU LEFT IS NOT DRAWN IN THIS WINDOW', sector); return; }
        if (deed.on) {
          if (!this.since.view.report) { this.refused('NOTHING HAS COME FROM MAIN ABOUT WHAT CHANGED — THERE IS NOTHING TO PLAY', sector); return; }
          this.sinceHidden = false;
          this.since.play(this.sim);
          say('SINCE YOU LEFT');
        } else {
          this.since.skip();
          this.sinceHidden = true;
          say('CHANGES PUT AWAY — R SHOWS THEM AGAIN');
        }
        return;
      }
      case 'filter-session': {
        this.only = deed.id;
        this.ports.filter?.(deed.id);
        const orb = deed.id !== null ? this.orbOf(deed.id) : null;
        // Said as exactly what it does: the map does not say whose each file is, so the wall is not thinned.
        say(deed.id === null ? 'EVERYONE' : `ONLY ${orb?.label ?? 'THAT SESSION'} — ITS TOUCHES IN THE ORBIT; THE WALL STILL SHOWS EVERY FILE`);
        this.face = this.refreshFace();
        return;
      }
      default: break;
    }
    // Getting around: bring, back, a station, the thread.
    const step = navDeed(this.navState, deed, {
      view: viewOf(this.quat, 0, this.pose.mirror, this.engaged && this.pose.inside, this.sim.radiusTarget),
      index: this.places ?? NO_INDEX, mirror: this.pose.mirror, inside: this.engaged && this.pose.inside, at: Date.now()
    });
    if (!step) return;
    this.took(step, sector, quiet);
  }

  /** A step of getting around, carried out: the state, the turn it begins, what it says. */
  private took(step: NavStep, sector: number, quiet: boolean): void {
    this.navState = step.state;
    if (step.turn) {
      // A planned turn starts from a globe that is not also being thrown.
      this.sim.stopSpin();
      this.turn.begin(step.turn, this.quat, 0, this.reduced);
      const factor = viewRadius(step.turn) / this.sim.radiusTarget;
      if (Math.abs(factor - 1) > 1e-6) this.sim.apply({ kind: 'expand', factor, t: this.sim.time });
    }
    if (step.save) {
      if (this.ports.stations) this.ports.stations(step.save);
      else if (step.say) step.say = `${step.say} FOR THIS RUN OF THE WINDOW ONLY: THIS BUILD HAS NO WAY TO MAIN FOR STATIONS.`;
    }
    this.showNav();
    if (step.refused) this.refused(step.refused, sector);
    else if (step.say && (!quiet || step.save)) this.ports.say(step.say, 3500);
  }

  /** A turn in flight is over: arrived, taken by a hand, or stopped. */
  private turnOver(): void {
    const step = navReduce(this.navState, { type: 'ended', how: this.turn.ended });
    this.navState = step.state;
    this.showNav();
    if (step.say) this.ports.say(step.say, 3500);
  }

  /** The thread and the stations, to the layer that draws them. On events, never per frame. */
  private showNav(): void {
    const port = this.navPort;
    if (!port) return;
    const state = this.navState;
    port.setThread(this.threadAt, threadPoints(state, this.threadAt), state.threadOn);
    const index = this.places;
    port.setStations(state.stations, state.stations.map((s) => (index ? stationBroken(s, index) : false)));
  }

  /** A key of this wave (packages/shared/workbench-meet.ts `benchKey`): each is a view deed, asked for by a key. */
  command(command: BenchCommand): void {
    switch (command.cmd) {
      case 'lens': this.perform({ deed: 'lens', on: !(this.lens ? this.lens.lensOn : false) }, 'key'); return;
      case 'thread': this.perform({ deed: 'thread', on: !this.navState.threadOn }, 'key'); return;
      case 'back': this.perform({ deed: 'back' }, 'key'); return;
      case 'station': this.perform({ deed: 'station', n: command.n, ...(command.save ? { save: true } : {}) }, 'key'); return;
      case 'since': this.perform({ deed: 'since', on: command.on }, 'key'); return;
      case 'waiting': this.nextWaiting(); return;
    }
  }

  /* ────────────────────────── agents ────────────────────────── */

  private orbOf(id: string): AgentOrb | null {
    const report = this.agents;
    if (!report) return null;
    for (let i = 0; i < report.orbs.length; i++) if (report.orbs[i]!.id === id) return report.orbs[i]!;
    return null;
  }

  /**
   * The next agent that is waiting on him: chosen, and its place brought to face him when it has one.
   * It is SHOWN. Going to its terminal is a second act of his (Enter, a tap on it, the ring's
   * TERMINAL), and answering it is done there and nowhere else.
   */
  nextWaiting(): void {
    this.did();
    const orbs = this.orbs;
    const from = this.selectedOrbId !== null && orbs ? orbs.view.indexOf(this.selectedOrbId) : -1;
    const at = orbs ? orbs.waitingAfter(from) : -1;
    const orb = at >= 0 && orbs ? orbs.view.orb(at) : null;
    if (!orb) { this.ports.say(this.agents ? 'NOBODY IS WAITING ON YOU' : 'THE SESSIONS HAVE NOT BEEN READ — NOBODY IS KNOWN TO BE WAITING', 3000); return; }
    const was = this.selection;
    if (was.context) this.closeRing(this.sim.time);
    this.selection = { hover: this.selection.hover, selected: orbKey(orb.id), context: false };
    this.choose(this.selection.selected, null);
    const name = orb.label ?? 'AN UNNAMED SESSION';
    const leads = waitDeed(orb) ? 'ENTER GOES TO ITS TERMINAL' : 'IT HAS NO TAB IN THE CONSOLE';
    this.ports.say(`${name} IS WAITING — ${leads}`, 5000);
    // Its place, brought to face him: where it last worked. With none it rests in the rank, which is always in view.
    if (orb.at && this.places && placeAt(this.places, orb.at) && this.engaged && this.pose.inside) this.view({ deed: 'bring', path: orb.at }, -1, true);
  }

  /** What a waiting mark leads to, and all it leads to: its terminal, when it has a tab. */
  private goToWait(orb: AgentOrb, by: DeedBy): void {
    const deed = waitDeed(orb);
    if (!deed) { this.refused(`${orb.label ?? 'THAT SESSION'} HAS NO TAB IN THE CONSOLE — ANSWER IT WHERE IT WAS STARTED`); return; }
    this.perform(deed, by);
  }

  /** Enter, with a waiting agent chosen and the ray on nothing: go to its terminal. True when that is what Enter was. */
  enterOnWait(): boolean {
    if (this.selectedOrbId === null || this.underKey !== null || this.ring.isOpen) return false;
    const orb = this.orbOf(this.selectedOrbId);
    if (!orb || orb.state !== 'waiting') return false;
    this.goToWait(orb, 'key');
    return true;
  }

  /* ────────────────────────── the latch, and a sentence ────────────────────────── */

  /** What "this" would be: the thing under the ray, or the thing chosen. Names and ids only. */
  private subjectOf(item: HoloItem | null, orbId: string | null): LatchSubject | null {
    if (orbId !== null) { const orb = this.orbOf(orbId); return orb ? orbSubject(orb) : null; }
    if (!item) return null;
    const path = normalisePath(item.path);
    const nodes = this.entries.get(path)?.nodes;
    return { kind: 'place', path, name: item.name, ...(nodes && nodes.length ? { nodes } : {}) };
  }

  /** The wake word, or the microphone opened by any other door: whatever the ray is on NOW is latched as "this". */
  wake(): void {
    const orb = this.hoverOrbAt >= 0 && this.orbs ? this.orbs.view.orb(this.hoverOrbAt) : null;
    const under = this.stop === STOP.ring ? null : orb ? orbSubject(orb) : this.subjectOf(this.hoverIs, null);
    const selected = this.subjectOf(this.selectedIs, this.selectedOrbId);
    if (!latchStep(this.latch, { type: 'wake', t: this.now, under, selected })) return;
    const subject = this.latch.subject;
    const place = subject && subject.path && this.places ? placeAt(this.places, subject.path) : null;
    this.scratch[0] = place ? place.x : 0; this.scratch[1] = place ? place.y : 0; this.scratch[2] = place ? place.z : 0;
    this.navPort?.setLatch(this.latch, place ? this.scratch : null);
  }
  /** He is speaking: a long sentence is not cut off by the latch's own timeout. */
  speech(): void { latchStep(this.latch, { type: 'speech', t: this.now }); }
  /** His sentence, transcribed; '' when nobody spoke. */
  heard(text: string): void { latchStep(this.latch, { type: 'heard', t: this.now, text }); }
  /** The sentence has been dealt with. */
  turnDone(): void { latchStep(this.latch, { type: 'done', t: this.now }); }

  /**
   * A sentence for the Workbench, heard while he was inside (`hologram:control`, op `workbench`,
   * `said`; packages/shared/workbench-sentences.ts). Bound HERE, where "this", the map and the
   * sessions are, to one deed of the closed list, to an answer in words, or to a refusal in words.
   */
  said(said: WorkbenchSaid): void {
    const world: VoiceWorld = {
      by: said.by, latch: latchSubject(this.latch), selected: this.subjectOf(this.selectedIs, this.selectedOrbId), index: this.places ?? NO_INDEX, agents: this.agents
    };
    const answer = answerAsk(said.ask, world);
    // Stream mode: no full path is said or shown.
    const line = this.stream ? streamLine(answer.say, [world.latch?.path, world.selected?.path]) : answer.say;
    if (line) { this.ports.say(line, answer.kind === 'deed' ? 3500 : 8000); this.ports.speak?.(line); }
    if (answer.kind === 'deed') this.perform(answer.deed, said.by, -1, true);
    else { this.did(); if (answer.kind === 'refuse') this.sound?.event({ kind: 'refuse', t: this.sim.time }); }
    latchStep(this.latch, { type: 'done', t: this.now });
  }

  /* ────────────────────────── hands ────────────────────────── */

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
      if (a.kind === 'select') {
        this.tapStrength = feel.tap > 0 ? feel.tap : 0.7;
        // The wrist: his tap landed on something, or on nothing. Asked before the tap changes what is under it.
        if (!this.ring.isOpen) this.feel(tickFor({ what: 'select', by: 'hand', on: this.underKey !== null }));
      } else if (a.kind === 'rotate' && a.phase === 'grab') this.feel(tickFor({ what: 'grab', by: 'hand' }));
      this.act(a, 'hand');
      if (a.kind === 'select') this.tapStrength = 0.7;
      // Let go while moving: the kick. The fist's dwell ran out: the flash.
      else if (a.kind === 'rotate' && a.phase === 'release') this.motion.released(feel.vx, feel.vy);
      else if (a.kind === 'context') { this.motion.fired(); this.feel(tickFor({ what: 'ring', by: 'hand', opened: this.selection.context })); }
    }
    // THE RING: while a fist holds it, the fist's travel aims and an opening hand takes.
    const out = this.ring.hand(sample);
    if (out > RING_OUT.used) this.ringOut(out, sample.t);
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
    // THE FRAME's share, and the wander the snap is scaled by (workbench-motion.ts).
    senseHand(inp, feel);
  }

  /** The hand is gone, or the globe is not being stood in: whatever it held is put down. */
  private dropHand(t: number): void {
    const actions = this.hands.reset(t);
    for (let i = 0; i < actions.length; i++) this.act(actions[i]!, 'hand');
    this.feed();
  }

  /* ────────────────────────── the frame loop ────────────────────────── */

  /**
   * Once a frame, first: advance the simulation by the real time passed and fill `pose`. True when
   * the Workbench has the camera; false when it is at rest outside and the renderer draws the orb
   * with the shader, and the numbers, it always has.
   */
  step(dtMs: number, aspect: number, now: number = performance.now()): boolean {
    this.now = now;
    this.sim.setAspect(aspect);
    // A feed that stopped mid-gesture lets go: nothing is left held by a hand nobody is tracking.
    if (this.hands.phase !== 'idle' && now - this.sampleAt > FEED_LOST_MS) this.dropHand(this.sampleT + FEED_LOST_MS);

    // A PLANNED TURN's share for this frame, BEFORE the steps that will carry it: measured against where the globe
    // really was drawn, for the time the simulation ran last frame. A hand that has the globe ends it at once.
    const turn = this.turn;
    if (turn.active || turn.ended !== 'none') {
      const was = turn.active;
      turn.reg[0] = this.ran * this.sim.stepMs;
      if (turn.stepR(this.quat, 0, this.sim.grabbed)) this.sim.turnBy(turn.dq);
      if (was && !turn.active) this.turnOver();
    }

    this.sim.advance(dtMs);
    const ran = this.sim.steps - this.simSteps;
    this.simSteps = this.sim.steps;
    this.ran = ran;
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
      // The wrist: a grid line passed the middle of the view in his hand.
      if (this.motion.takeDetents() > 0 && this.ports.tick) this.ports.tick('detent');
      // SINCE YOU LEFT leads the entry: the moment the eye is inside, if its report is here.
      if (inside && !this.wasInside && this.entryDue && this.sinceFresh && this.since) { this.since.play(this.sim); this.entryDue = false; }
      this.wasInside = inside;
    } else {
      this.wasInside = false;
      if (this.motion.steps !== 0) {
        // Outside and at rest: nothing of the inside is carried over to the next time in.
        this.motion.reset();
      }
    }
    // THE LATCH's own clock: the timeouts, and the fade of its mark.
    const latch = this.latch;
    if (latch.phase !== 'idle') { this.latchTick.t = now; latchStep(latch, this.latchTick); }
    if (latch.phase !== this.latchWas) { this.latchWas = latch.phase; if (latch.phase === 'idle') this.navPort?.setLatch(null, null); }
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
      if (this.selection.selected !== null && !isOrbKey(this.selection.selected)) { const again = this.find(this.selection.selected); if (again) this.selectedIs = again; }
    }
    // THE SNAP stands in front of whatever finds the nearest pin: a hand's ray keeps the pin it has taken.
    this.index = this.snap ? this.snap.over(items, index) : index;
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
    const stop = this.stop;
    // A card, an orb or the ring stops the ray: the grid behind it does not answer.
    inp.cellOn = p.hit && stop === STOP.wall;
    inp.cellLat = p.cellLat;
    inp.cellLon = p.cellLon;
    inp.pinOn = stop === STOP.orb || (hover !== null && stop !== STOP.ring);

    // The lens held on one file: he has looked at it, and its "since you left" mark goes.
    if (stop === STOP.wall && hover !== null && this.lens !== null && this.lens.lensOn) {
      if (hover.id !== this.lookId) { this.lookId = hover.id; this.lookSince = this.sim.time; }
      else if (this.lookSince >= 0 && this.sim.time - this.lookSince >= LOOKED_MS) { this.lookSince = -1; if (this.since) this.since.seen(hover.path); }
    } else if (this.lookId !== null) this.lookId = null;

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
    if (stop === STOP.orb && this.orbs && this.orbs.where(this.hoverOrbAt, this.centre)) {
      // An agent's orb: the reticle is drawn toward its middle, as toward a card's.
      f.hover = true;
      f.hoverCard = true;
      f.n[PF.HOVER_X] = this.centre[0]!; f.n[PF.HOVER_Y] = this.centre[1]!;
      f.hoverSelected = this.underKey === this.selection.selected;
    } else if (stop === STOP.card && hover && this.cards) {
      // A card: the reticle is drawn toward its middle; its outline is the orbit layer's.
      this.cards.cardCentre(card, this.centre);
      f.hover = true;
      f.hoverCard = true;
      f.n[PF.HOVER_X] = this.centre[0]!; f.n[PF.HOVER_Y] = this.centre[1]!;
      f.hoverSelected = hover.id === this.selection.selected;
    } else if (stop === STOP.wall && hover) {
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
    let orbAt = -1;
    let stop: number = STOP.wall;
    let under: string | null = null;
    if (!this.engaged || !this.pose.inside) { this.pick.hit = false; this.pick.index = -1; }
    else {
      pickRay(this.pose, this.quat, 0, this.items, this.ray, this.pick, 15, this.index);
      if (this.onRing()) {
        // THE RING is in front of everything but the pointer: what the ray is on there is what the ring is about.
        stop = STOP.ring;
        item = this.selectedIs;
        under = this.selection.selected;
      } else {
        // An agent's orb, or its mark at the edge: in front of the cards and the wall.
        const orbs = this.orbs;
        orbAt = orbs ? orbs.pick(this.ray[0]!, this.ray[1]!) : -1;
        const orb = orbAt >= 0 && orbs ? orbs.view.orb(orbAt) : null;
        if (orb) {
          stop = STOP.orb;
          if (orb.id !== this.orbKeyId) { this.orbKeyId = orb.id; this.orbKeyIs = orbKey(orb.id); }
          under = this.orbKeyIs;
        }
        else {
          orbAt = -1;
          // A card is in front of the wall: it takes the ray.
          body = this.cards ? this.cards.cardAt(this.ray) : -1;
          if (body >= 0) item = this.cards!.cardItem(body);
          if (item) stop = STOP.card;
          else { body = -1; item = this.pick.index >= 0 ? this.items[this.pick.index] ?? null : null; }
          under = item ? item.id : null;
        }
      }
    }
    this.stop = stop;
    this.hoverBody = body;
    this.hoverOrbAt = orbAt;
    this.hoverIs = item;
    this.underKey = under;
    if (under !== this.selection.hover) this.selection = { ...this.selection, hover: under };
  }

  /** The ray is on the open ring: within its reach of its middle, on the picture it is drawn on. Written out: this is the frame loop. */
  private onRing(): boolean {
    const ring = this.ring;
    if (!ring.isOpen) return false;
    const dx = (this.ray[0]! * 0.5 + 0.5) * this.picW - ring.cx, dy = (this.ray[1]! * 0.5 + 0.5) * this.picH - ring.cy;
    const reach = RING_GEOM.reachU * ring.unit;
    return dx * dx + dy * dy <= reach * reach;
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
    const nav = this.navState;
    const index = this.places;
    let stations = '';
    for (let i = 0; i < nav.stations.length; i++) if (nav.stations[i]) stations += `${stations ? ' ' : ''}${i + 1}${index && stationBroken(nav.stations[i]!, index) ? '!' : ''}`;
    return {
      rest: this.sim.rest,
      active: this.active,
      enter: this.sim.enter,
      radius: this.sim.radiusTarget,
      hit: p.hit,
      lat: p.lat,
      lon: p.lon,
      hover: this.stop === STOP.ring ? null : this.hoverIs,
      card: this.hoverBody >= 0,
      selected: this.selectedIs,
      context: this.selection.context,
      unavailable: this.unavailable,
      hands: { state: this.state, phase: feel.phase, dwell: feel.dwell, second: feel.other },
      orb: this.hoverOrbAt >= 0 && this.orbs ? this.orbs.view.orb(this.hoverOrbAt) : null,
      selectedOrb: this.selectedOrbId !== null ? this.orbOf(this.selectedOrbId) : null,
      ring: ringLine(this.ring, this.face),
      lens: this.lens ? this.lens.lensOn : false,
      only: this.only,
      thread: nav.thread.length,
      threadOn: nav.threadOn,
      stations,
      turning: this.turn.active,
      latch: latchCaption(this.latch),
      waiting: this.orbs ? this.orbs.view.waiting : 0
    };
  }

  /* ────────────────────────── the mouse ────────────────────────── */

  /**
   * The mouse on the canvas, as scene actions (`WorkbenchPointer`). Listens only: while the
   * Workbench is off every handler returns at once, so the stage still drags the window.
   *
   * THE RIGHT BUTTON holds the options ring (workbench-ring.ts): down opens it, moving aims, letting
   * go takes; a plain right click leaves it open. (Windows sends `contextmenu` on the way UP, so the
   * ring is asked for on `pointerdown`; `contextmenu` only keeps the browser's own menu away.)
   */
  attach(canvas: HTMLCanvasElement): () => void {
    const live = (): boolean => this.layout || this.sim.target === 1 || this.engaged;
    const at = (e: MouseEvent): PointerSample => {
      const r = canvas.getBoundingClientRect();
      const s = this.sample;
      s.x = e.clientX - r.left; s.y = e.clientY - r.top; s.width = r.width; s.height = r.height; s.t = e.timeStamp;
      return s;
    };
    const run = (actions: readonly WorkbenchAction[]): void => { for (let i = 0; i < actions.length; i++) this.act(actions[i]!, 'mouse'); };
    const settle = (out: RingOut, t: number): void => { if (out > RING_OUT.used) this.ringOut(out, t); };
    const down = (e: PointerEvent): void => {
      if (!live()) return;
      if (e.button === 2) {
        try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
        const p = at(e);
        run(this.pointer.context(p));
        this.rightDown = true;
        settle(this.ring.press(p), p.t);
        return;
      }
      if (e.button !== 0) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
      run(this.pointer.press(at(e)));
    };
    const move = (e: PointerEvent): void => {
      if (!live()) return;
      const p = at(e);
      if (this.rightDown) this.ring.move(p);
      run(this.pointer.move(p));
    };
    const up = (e: PointerEvent): void => {
      if (e.button === 2) {
        if (!this.rightDown) return;
        this.rightDown = false;
        try { canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
        const p = at(e);
        settle(live() ? this.ring.letGo(p) : this.ring.drop(), p.t);
        return;
      }
      if (e.button !== 0) return;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
      if (live()) run(this.pointer.release(at(e)));
      else run(this.pointer.cancel(e.timeStamp));
    };
    const cancel = (e: PointerEvent): void => { this.rightDown = false; this.ring.drop(); run(this.pointer.cancel(e.timeStamp)); };
    const leave = (e: PointerEvent): void => { if (live()) run(this.pointer.leave(e.timeStamp)); };
    const wheel = (e: WheelEvent): void => {
      if (!live()) return;
      e.preventDefault();
      run(this.pointer.wheel(e.deltaY, e.timeStamp));
    };
    const menu = (e: MouseEvent): void => {
      if (!live()) return;
      // The ring was asked for on the way down. The Menu key and a touch's long press still arrive here alone.
      e.preventDefault();
      if (e.button !== 2) run(this.pointer.context(at(e)));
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
