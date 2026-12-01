/**
 * The options ring (docs/14-WORKBENCH-IDEAS.md § 25; William approved it on 2026-11-30): what a
 * selection in the Workbench can be asked to DO, as eight directions that always mean the same thing.
 *
 * Choosing from it is a movement he knows, not a menu he reads (Kurtenbach and Buxton's marking
 * menus, 1993). So the one rule everything here serves: A DIRECTION NEVER CHANGES ITS MEANING. The
 * eight are written once below and frozen. A deed that does not apply to what is selected is drawn
 * dimmed IN ITS PLACE and cannot be taken; it is never removed and nothing ever moves up to fill a
 * gap. test/workbench-ring.test.ts holds the table to that.
 *
 * THE EIGHT, clockwise from the top, and why each is where it is:
 *
 *   N   NODE      open-node        the board is the view from above: up
 *   NE  TERMINAL  go-to-terminal   its agent's tab in the console
 *   E   EDITOR    open-in-editor   the file itself
 *   SE  ONLY      filter-session   only its agent's files on the wall (again: all of them)
 *   S   LENS      lens             more about what is under the ray (again: off)
 *   SW  BRING     bring            turn the globe so it faces him
 *   W   REVEAL    reveal           where it lies, in Explorer
 *   NW  START     start-service    start the service its node declares
 *
 *   - EVERY ONE ACTS ON THE THING SELECTED. The view's own switches that are about no one thing
 *     (since, the thread, stations, back) are keys and sentences, never a sector: a direction that
 *     meant "this file" in one place and "the whole view" in another would be two meanings.
 *   - THE LOWER THREE ONLY CHANGE THE VIEW. His elbow rests at his lap, and a tired arm sinks: south,
 *     and to either side of it. What a sinking fist can take is the lens, a turn of the globe, or a
 *     filter. Nothing that reaches outside this window is below the level.
 *   - THE ONE THAT STARTS A PROCESS IS UP AND ACROSS (NW): the corner a hand has to be lifted to on
 *     purpose. Stopping is not a deed at all (workbench-deeds.ts).
 *   - The top is the board (its node, its service); the east is the text and the agent on it (its
 *     terminal, the editor, only its files); the west is the place (Explorer, bring it here).
 *   - `brief` IS NEVER ON THE RING. It hands an agent words, and a hand hands nobody words: it is a
 *     voice's and a keyboard's (DEED_RULES). No sector, no key of the ring and no input here can
 *     produce one; a test holds that.
 *
 * THREE WAYS TO THE SAME CHOICE (docs/14 § Control: nothing is mouse-only or hand-only):
 *
 *   a hand   the held fist opens it (workbench-hands.ts, unchanged). With the fist still closed, move
 *            it toward a direction; OPEN the hand to take it. Back in the middle, opening takes
 *            nothing. Only a hand that OPENS takes: one that goes slack, is lost, leaves, or is still
 *            on its way somewhere takes nothing, ever.
 *   mouse    right button down opens it; move; let go to take. A plain right click leaves it open:
 *            then point at a sector and click.
 *   keys     C or Menu opens it; the arrows aim (two of them make a diagonal), Enter takes; or 1 to 8
 *            clockwise from the top, or the numpad's eight by where they sit, take at once; Esc closes.
 *
 * A TREMOR DOES NOT FLIP THE CHOICE. Nothing is aimed until the pull passes the dotted circle
 * (`chooseU`; for a fist, 4 cm); once aimed, it stays aimed until the pull is back inside a smaller
 * one (`centreU`; 2.5 cm), and it stays on ITS sector until the pull is well past that sector's edge
 * (`stickDeg`). A fist's choice must also have been held a moment (`settleMs`) before opening takes it.
 *
 * Pure and timerless, as every file of the Workbench's is: time arrives as the `t` on each input, and
 * the three inputs are the shapes the control module already uses (`WorkbenchAction`, `WorkbenchKey`,
 * `PointerSample`) and the hand's own (`WorkbenchHandSample`). Nothing here reaches main, opens
 * anything or knows what a canvas is: a taken sector is a NUMBER, `ringDeed` turns it into one of the
 * closed list of deeds, and whoever holds the ring carries that out (a view deed in the window; any
 * other through main, which checks it again: src/main/services/workbench-deeds.ts).
 *
 * The inputs and the picture allocate nothing: the state is numbers in typed arrays, and every
 * answer is a small whole number (`RING_OUT`).
 *
 * WIRING, for whoever joins it to the window (the `Bench` in test/workbench-ring.test.ts is this,
 * running, against the real reducer, hands, pointer and keys):
 *
 *   the controller        holds one `WorkbenchRing`. Its `act(action, by)` gains who asked:
 *                           1. `out = ring.action(action, by)`; when it is not `none`, go to 5 and stop;
 *                           2. the selection's reducer, as now;
 *                           3. `ring.follow(selection, by, action.t, rayX, rayY)`.
 *   a hand sample         the hands' own actions through `act(a, 'hand')`, then `ring.hand(sample)` (5).
 *   the right button      DOWN: the pointer's `context(p)` actions through `act(a, 'mouse')`, then
 *                         `ring.press(p)`. MOVE: `ring.move(p)`. UP: `ring.letGo(p)` (5). A pointer
 *                         taken away: `ring.drop()`. (Today the ring is asked for on `contextmenu`,
 *                         which Windows sends on the way UP: then only the latched way works.)
 *   a key                 `ring.key(e, t)` FIRST; `none` means it is not the ring's and goes on to
 *                         `workbenchKey`, whose state gains `ring: ring.isOpen` (and `e.code`, for the numpad).
 *   5. what came out      `take`: `ringDeed(ring.taken, subject)` is the deed, `ring.takenBy` who asked;
 *                         a view deed is the window's own, any other goes to main. `take` and `cancel`:
 *                         close through the reducer (`{ kind: 'context', open: false }`). `refuse`: say
 *                         `ringRefusal`. Main said no afterwards: `ring.noteRefused(sector)` and its words.
 *   what it is open on    `ring.setFace(ringFace(subject))` whenever the selection, the map's entry for
 *                         it or the agents' report changes (`subjectOfFile`, `subjectOfOrb`).
 *   the readout           `ringLine(ring, face)`; the help: `RING_HELP`.
 */
import type { HoloGlyph } from './globe-atlas.js';
import type { AgentOrb } from './workbench-agents.js';
import type { PointerSample, WorkbenchAction, WorkbenchKey, WorkbenchSelection } from './workbench-control.js';
import type { DeedBy, DeedName, WorkbenchDeed } from './workbench-deeds.js';
import type { WorkbenchHandSample } from './workbench-hands.js';
import { ATLAS_H, ATLAS_W, ICON, ICON_PITCH, ICON_ROWS, bakeAtlas, glyphIndex } from './workbench-icons.js';
import type { WorldEntry } from './workbench-slots.js';

/* ────────────────────────── the eight ────────────────────────── */

export const RING_SECTORS = 8;

export type RingDirection = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

/** Clockwise from the top. A sector's number is its place in this list, for good. */
export const RING_DIRECTIONS: readonly RingDirection[] = Object.freeze(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const);

/** The sectors by name, for whoever would rather not write a number. */
export const RING_AT = Object.freeze({ N: 0, NE: 1, E: 2, SE: 3, S: 4, SW: 5, W: 6, NW: 7 } as const);

/*
 * The six signs the file language (workbench-icons.ts) has no icon for, in its own material: seven
 * rows of seven, `#` lit, one bit. TERMINAL and REVEAL are the file language's own shell and folder:
 * the same thing gets the same sign.
 */
const SIGN_NODE: readonly string[] = [
  '#######',
  '#.....#',
  '#.###.#',
  '#.#.#.#',
  '#.###.#',
  '#.....#',
  '#######'
];
const SIGN_EDITOR: readonly string[] = [
  '.....##',
  '....###',
  '...###.',
  '..###..',
  '.###...',
  '.##....',
  '#......'
];
const SIGN_ONLY: readonly string[] = [
  '#######',
  '.#...#.',
  '..#.#..',
  '...#...',
  '...#...',
  '...#...',
  '...#...'
];
const SIGN_LENS: readonly string[] = [
  '.###...',
  '#...#..',
  '#...#..',
  '#...#..',
  '.###...',
  '....##.',
  '.....##'
];
const SIGN_BRING: readonly string[] = [
  '##...##',
  '#.....#',
  '...#...',
  '..###..',
  '...#...',
  '#.....#',
  '##...##'
];
const SIGN_START: readonly string[] = [
  '##.....',
  '#.##...',
  '#...##.',
  '#.....#',
  '#...##.',
  '#.##...',
  '##.....'
];

export interface RingSector {
  /** 0 at the top, clockwise. */
  index: number;
  dir: RingDirection;
  /** The one deed this direction asks for. */
  deed: DeedName;
  /** The word outside its arc: eight letters at most. */
  word: string;
  /** What taking it does, in words, for the line under the readout and the help. */
  does: string;
  /** Its sign: seven rows of seven, `#` lit. */
  sign: readonly string[];
}

const sector = (index: number, deed: DeedName, word: string, does: string, sign: readonly string[]): RingSector =>
  Object.freeze({ index, dir: RING_DIRECTIONS[index]!, deed, word, does, sign });

/** THE TABLE. Written once; nothing reorders it, and nothing is ever left out of it. */
export const RING: readonly RingSector[] = Object.freeze([
  sector(0, 'open-node', 'NODE', 'show its node on the board', SIGN_NODE),
  sector(1, 'go-to-terminal', 'TERMINAL', "bring its agent's tab in the console to the front", ICON_ROWS['code-shell']),
  sector(2, 'open-in-editor', 'EDITOR', 'open the file in the editor', SIGN_EDITOR),
  sector(3, 'filter-session', 'ONLY', "show only its agent's files; again, all of them", SIGN_ONLY),
  sector(4, 'lens', 'LENS', 'more about what is under the ray; again, off', SIGN_LENS),
  sector(5, 'bring', 'BRING', 'turn the globe so it faces you', SIGN_BRING),
  sector(6, 'reveal', 'REVEAL', 'show where it lies, in Explorer', ICON_ROWS.folder),
  sector(7, 'start-service', 'START', 'start the service its node declares', SIGN_START)
]);

/** The sector a compass angle falls in: `dx` to the right, `dy` UP, any units. North is 0, clockwise. */
export function ringSectorOf(dx: number, dy: number): number {
  const turn = Math.atan2(dx, dy) / (Math.PI / 4);
  return ((Math.round(turn) % RING_SECTORS) + RING_SECTORS) % RING_SECTORS;
}

/* ────────────────────────── what is selected, and what applies to it ────────────────────────── */

/**
 * What the ring is open on, as far as choosing needs it. Every field is a fact somebody already has
 * (the map's entry, the agents' report, the view's own switches); absent means NOT KNOWN or not so,
 * and nothing here is guessed.
 */
export interface RingSubject {
  /** The file or folder itself, normalised as `WorldEntry.path`. Absent for what is not one (an agent's orb). */
  path?: string;
  dir?: boolean;
  /** Its path no longer resolves. */
  missing?: boolean;
  /** Where it is on the map, for BRING: a file's own path; for an orb, the path it sits at. */
  place?: string;
  /** The board node bound to it. */
  node?: string;
  /** That node is a service: true, false, or (absent) nobody has said. */
  service?: boolean;
  /** The session a deed would name: an orb's own, or the agent that is AT this file now. */
  session?: string;
  /** That session has a tab in the console (`AgentOrb.console`). */
  console?: boolean;
  /** The lens is on. */
  lens?: boolean;
  /** The wall is showing only `session`'s files now. */
  only?: boolean;
  /** Its sign in the file language, for the ring's middle. */
  glyph?: HoloGlyph;
}

/** A sector's state. Three, not two (docs/14-WORKBENCH-IDEAS § Rules, 2): it applies, it does not, or nobody has read whether it does. */
export const SECTOR = Object.freeze({ dim: 0, live: 1, unread: 2 } as const);
export type SectorState = (typeof SECTOR)[keyof typeof SECTOR];

export interface RingFace {
  /** One per sector, in the table's order. */
  state: readonly SectorState[];
  /** Why a sector is dim, or what is not known of an unread one, in words. Null for a live one. */
  why: readonly (string | null)[];
  /** Bit k set: sector k can be taken (live, or unread: main is then the one who says). */
  live: number;
  /** Bit k set: sector k's applicability was not read. */
  unread: number;
  /** The file language's icon for the middle (`glyphIndex`), or -1. */
  hub: number;
}

/** What applies to `subject`. The eight are always all there; this only says how each is drawn and whether it can be taken. */
export function ringFace(subject: RingSubject): RingFace {
  const state: SectorState[] = [];
  const why: (string | null)[] = [];
  const put = (reason: string | null, unread = false): void => {
    state.push(reason === null ? SECTOR.live : unread ? SECTOR.unread : SECTOR.dim);
    why.push(reason);
  };
  const file = subject.path === undefined ? 'NOT A FILE' : subject.missing ? 'TARGET NOT FOUND' : null;
  // N: its node on the board.
  put(subject.node ? null : 'NO BOARD NODE IS BOUND TO IT');
  // NE: its agent's tab.
  put(!subject.session ? 'NO AGENT IS ON IT NOW' : subject.console === true ? null : 'ITS AGENT HAS NO TAB IN THE CONSOLE');
  // E: the editor wants a file.
  put(file ?? (subject.dir ? 'A FOLDER: AN EDITOR NEEDS A FILE' : null));
  // SE: only its agent's files.
  put(subject.session ? null : 'NO AGENT IS ON IT NOW');
  // S: the lens is the ray's: always there.
  put(null);
  // SW: a place to turn to.
  put(subject.place ? null : 'IT HAS NO PLACE ON THE MAP');
  // W: Explorer wants something that is there.
  put(file);
  // NW: a service to start.
  if (!subject.node) put('NO BOARD NODE IS BOUND TO IT');
  else if (subject.service === false) put('ITS NODE IS NOT A SERVICE');
  else if (subject.service === true) put(null);
  else put('NOT KNOWN TO BE A SERVICE: MAIN WILL SAY', true);
  let live = 0, unread = 0;
  for (let k = 0; k < RING_SECTORS; k++) {
    if (state[k] !== SECTOR.dim) live |= 1 << k;
    if (state[k] === SECTOR.unread) unread |= 1 << k;
  }
  return { state, why, live, unread, hub: subject.glyph ? glyphIndex(subject.glyph) : -1 };
}

/**
 * The deed sector `index` asks for on `subject`, or null when it does not apply. One of the closed
 * list (workbench-deeds.ts), and never `brief`: there is no branch here that could build one.
 */
export function ringDeed(index: number, subject: RingSubject): WorkbenchDeed | null {
  const face = ringFace(subject);
  if (!Number.isInteger(index) || index < 0 || index >= RING_SECTORS || !(face.live & (1 << index))) return null;
  switch (RING[index]!.deed) {
    case 'open-node': return { deed: 'open-node', node: subject.node! };
    case 'go-to-terminal': return { deed: 'go-to-terminal', session: subject.session! };
    case 'open-in-editor': return { deed: 'open-in-editor', path: subject.path! };
    case 'filter-session': return { deed: 'filter-session', id: subject.only ? null : subject.session! };
    case 'lens': return { deed: 'lens', on: !subject.lens };
    case 'bring': return { deed: 'bring', path: subject.place! };
    case 'reveal': return { deed: 'reveal', path: subject.path! };
    case 'start-service': return { deed: 'start-service', node: subject.node! };
    default: return null;
  }
}

/** The switches of the view the ring's two toggles read. */
export interface RingView {
  lens?: boolean;
  /** The session the wall is filtered to, or null. */
  only?: string | null;
  /** Board nodes KNOWN to be services, and nodes known not to be. A node in neither is not known. */
  services?: ReadonlySet<string>;
  notServices?: ReadonlySet<string>;
}

const STATE_RANK: Record<AgentOrb['state'], number> = { waiting: 0, working: 1, idle: 2, unknown: 3, ended: 4 };

/**
 * The agent that is AT `path` now, from the agents' report: one with a tab first, then waiting before
 * working before idle, then the newest touch. Undefined when none sits there: an agent that wrote the
 * file once and has moved on is not "its agent".
 */
export function orbAt(path: string, orbs: readonly AgentOrb[]): AgentOrb | undefined {
  let best: AgentOrb | undefined;
  for (const orb of orbs) {
    if (orb.at !== path || orb.state === 'ended') continue;
    if (!best) { best = orb; continue; }
    const a = (orb.console ? 0 : 8) + STATE_RANK[orb.state], b = (best.console ? 0 : 8) + STATE_RANK[best.state];
    if (a < b || (a === b && (orb.atSince ?? 0) > (best.atSince ?? 0))) best = orb;
  }
  return best;
}

function nodeFacts(node: string | undefined, view: RingView): Pick<RingSubject, 'node' | 'service'> {
  if (!node) return {};
  if (view.services?.has(node)) return { node, service: true };
  if (view.notServices?.has(node)) return { node, service: false };
  return { node };
}

/** The subject for a file on the wall (or its card): the map's entry, and whoever the report says is at it. */
export function subjectOfFile(entry: Pick<WorldEntry, 'path' | 'dir' | 'missing' | 'nodes'>, orbs: readonly AgentOrb[] = [], view: RingView = {}, glyph?: HoloGlyph): RingSubject {
  const orb = orbAt(entry.path, orbs);
  const node = entry.nodes && entry.nodes.length > 0 ? entry.nodes[0] : orb?.node;
  return {
    path: entry.path,
    place: entry.path,
    ...(entry.dir ? { dir: true } : {}),
    ...(entry.missing ? { missing: true } : {}),
    ...nodeFacts(node, view),
    ...(orb ? { session: orb.id, ...(orb.console ? { console: true } : {}) } : {}),
    ...(view.lens ? { lens: true } : {}),
    ...(orb && view.only === orb.id ? { only: true } : {}),
    ...(glyph ? { glyph } : {})
  };
}

/** The subject for an agent's orb: its session, its node, and the place it sits. It is not a file: the editor and Explorer do not apply. */
export function subjectOfOrb(orb: AgentOrb, view: RingView = {}): RingSubject {
  return {
    session: orb.id,
    ...(orb.console ? { console: true } : {}),
    ...(orb.at ? { place: orb.at } : {}),
    ...nodeFacts(orb.node, view),
    ...(view.lens ? { lens: true } : {}),
    ...(view.only === orb.id ? { only: true } : {})
  };
}

/* ────────────────────────── the picture's own numbers ────────────────────────── */

/**
 * The ring's geometry, in RING PIXELS: whole pixels of the picture times `ringUnit`. The choosing and
 * the drawing read the same numbers, so the dotted circle he sees is the circle the pull must cross.
 */
export const RING_GEOM = Object.freeze({
  /** The dark cell in the middle that holds the selection's own sign. */
  hub: 9,
  /** Back inside this and nothing is aimed. */
  centreU: 7,
  /** The dotted circle: past it a sector is aimed. */
  chooseU: 12,
  /** The signs' cells: their side, and how far their middles are from the ring's. */
  cell: 11,
  cellAt: 24,
  /** The arcs: inner radius and thickness. */
  band: 33,
  bandT: 2,
  /** The dark plate under it all. */
  plate: 37,
  /** Latched open, the ray aims a sector out to here and no further: a click beyond is not the ring's. */
  reachU: 41,
  /** Where a sector's word begins. */
  label: 40,
  /** Each arc stops this many degrees short of its sector's edge. */
  gapDeg: 5,
  /** Once aimed, the pull must pass a sector's edge by this many degrees before the aim moves on. */
  stickDeg: 12,
  /** The plate takes out this much of what is behind it. */
  knock: 0.9
});

/** A fist's choosing, in metres and milliseconds. The two radii are docs/14-WORKBENCH-IDEAS § 25's opening values. */
export const RING_HAND = Object.freeze({
  /** The fist has moved this far: a sector is aimed. */
  chooseM: 0.04,
  /** Back inside this: nothing is. */
  centreM: 0.025,
  /** The aim must have been held this long before an opening hand takes it. */
  settleMs: 100,
  /** The fist must be gone this long before it counts as gone: one frame of another name is the classifier's edge. */
  openMs: 50,
  /** A fist that left for some other shape and has not OPENED within this has chosen nothing. */
  shapeMs: 350,
  /** A hand moving faster than this (m/s) when it opens is on its way somewhere: nothing is taken. */
  maxSpeed: 0.35,
  /** No hand for this long: the hold is dropped, and nothing is taken. */
  lostMs: 300,
  /** A hand under a new id this near where the old one was is the same hand, metres. */
  adoptM: 0.08,
  /** The palm's own low-pass, ms. */
  smoothMs: 40
});

/** Picture pixels to one ring pixel: 1 on a picture 540 high (a 1080 display at the default fraction), 2 on one 1080 high. */
export function ringUnit(width: number, height: number): number {
  const k = Math.floor(Math.min(width, height) / 500);
  return k < 1 ? 1 : k > 4 ? 4 : k;
}

/** How far the words reach from the ring's middle, ring pixels: sideways (the longest word), and up or down. */
export const RING_LABEL_X = RING_GEOM.label + 8 * 7 + 4;
export const RING_LABEL_Y = RING_GEOM.label + 14;

/** The picture has room for the words. Without it the ring is drawn bare, and the readout has them. */
export function ringHasWords(width: number, height: number): boolean {
  const k = ringUnit(width, height);
  return width >= 2 * RING_LABEL_X * k && height >= 2 * RING_LABEL_Y * k;
}

/* ────────────────────────── the signs, as pixels ────────────────────────── */

/** The ring's atlas: the file language's own (icons, the broken mark, the font) with one more row for the eight signs. */
export const RING_ATLAS_W = ATLAS_W;
export const RING_ATLAS_H = ATLAS_H + ICON_PITCH;
export const RING_SIGN_Y = ATLAS_H;

/** Where sector `index`'s sign is in the atlas: its top-left pixel. */
export const ringSignOrigin = (index: number): [number, number] => [index * ICON_PITCH, RING_SIGN_Y];

/** `RING_ATLAS_W` x `RING_ATLAS_H` bytes, 255 lit, row 0 at the top. */
export function bakeRingAtlas(): Uint8Array {
  const data = new Uint8Array(RING_ATLAS_W * RING_ATLAS_H);
  data.set(bakeAtlas());
  for (const s of RING) {
    const [x0, y0] = ringSignOrigin(s.index);
    for (let y = 0; y < ICON; y++) for (let x = 0; x < ICON; x++) if (s.sign[y]![x] === '#') data[(y0 + y) * RING_ATLAS_W + x0 + x] = 255;
  }
  return data;
}

/* ────────────────────────── the machine ────────────────────────── */

/** What an input came to. Whole numbers, so nothing is made to answer with. */
export const RING_OUT = Object.freeze({
  /** Not the ring's: carry on as if there were no ring. */
  none: 0,
  /** The ring took it; nothing else should be done with it. */
  used: 1,
  /** A sector was taken: `taken`, by `takenBy`. The ring has closed. */
  take: 2,
  /** A dimmed sector was asked for: `refused`. The ring stays open. */
  refuse: 3,
  /** The ring was closed without a choice. */
  cancel: 4
} as const);
export type RingOut = (typeof RING_OUT)[keyof typeof RING_OUT];

/**
 * `closed`; `latched`: open with nothing holding it (the ray aims, a select or Enter takes);
 * `held`: a fist or the right button is holding it (the pull aims, letting go takes).
 */
export type RingMode = 'closed' | 'latched' | 'held';

/** The numpad's eight, by where they sit: 8 is up. 5 is the middle. */
const NUMPAD: Readonly<Record<string, number>> = Object.freeze({ '8': 0, '9': 1, '6': 2, '3': 3, '2': 4, '1': 5, '4': 6, '7': 7 });

// The machine's numbers, in one array: a number kept in a typed array is never put in a box.
const OX = 0, OY = 1, FX = 2, FY = 3, DX = 4, DY = 5, PULL = 6, AIM_T = 7, GONE_T = 8, SEEN_T = 9, LAST_T = 10, SPEED = 11, PIC_W = 12, PIC_H = 13, NEAR = 14, NUMBERS = 15;
/** The smaller circle as a share of the larger: on the picture, and for a fist. */
const PICTURE_NEAR = RING_GEOM.centreU / RING_GEOM.chooseU;
const HAND_NEAR = RING_HAND.centreM / RING_HAND.chooseM;

const COS_KEEP = Math.cos(((22.5 + RING_GEOM.stickDeg) * Math.PI) / 180);
const SECTOR_COS = new Float64Array(RING_SECTORS);
const SECTOR_SIN = new Float64Array(RING_SECTORS);
for (let k = 0; k < RING_SECTORS; k++) { SECTOR_SIN[k] = Math.sin((k * Math.PI) / 4); SECTOR_COS[k] = Math.cos((k * Math.PI) / 4); }

export class WorkbenchRing {
  mode: RingMode = 'closed';
  /** Who opened it, and while it is held, who holds it. */
  by: DeedBy = 'key';
  /** The sector aimed at, or -1. */
  aimed = -1;
  /** Bit k: sector k can be taken; bit k: its applicability was not read. From `ringFace`. */
  live = 0;
  unread = 0;
  /** The file language's icon for the middle, or -1. */
  hub = -1;
  /** Where the ray was when it opened, NDC: where the ring is drawn. */
  x = 0;
  y = 0;
  /** Its middle on the picture, whole picture pixels (x right, y up), kept on the picture by `setPicture`. */
  cx = 0;
  cy = 0;
  /** Picture pixels to one ring pixel. */
  unit = 1;
  /**
   * The pull, for the needle: its direction (x right, y up, unit length) and how far it has gone
   * toward choosing (1 at the dotted circle, never drawn past it).
   */
  readonly pull = new Float64Array(3);
  /** How many times it has opened, been taken from, refused, and been closed without a choice: a drawing or a sound tells a new event by these. */
  opens = 0;
  takes = 0;
  refusals = 0;
  cancels = 0;
  /** The last sector taken, and by whom; the last refused. */
  taken = -1;
  takenBy: DeedBy = 'key';
  refused = -1;

  private readonly n = new Float64Array(NUMBERS);
  private was = false;
  private wasId: string | null = null;
  /** The next hand sample decides whether a fist is holding it. */
  private armHand = false;
  private handId = -1;
  /** The pull has been out to a sector since it was last held. */
  private wandered = false;
  /** The arrows' stick: -1, 0 or 1 each way; and whether what is aimed is the arrows' doing (the ray leaving does not undo it). */
  private kx = 0;
  private ky = 0;
  private keyAim = false;

  constructor() {
    this.n[PIC_W] = 960;
    this.n[PIC_H] = 540;
  }

  get isOpen(): boolean { return this.mode !== 'closed'; }

  /** What applies to what is selected now (`ringFace`). Set whenever the selection or a fact about it changes. */
  setFace(face: Pick<RingFace, 'live' | 'unread' | 'hub'>): void {
    this.live = face.live & 0xff;
    this.unread = face.unread & this.live;
    this.hub = face.hub;
  }

  /** The picture the ring is drawn on, in ITS pixels (the rendered size, not the canvas's): so the ray aims at what is drawn. */
  setPicture(width: number, height: number): void {
    const n = this.n;
    if (n[PIC_W] === width && n[PIC_H] === height) return;
    n[PIC_W] = width;
    n[PIC_H] = height;
    this.place();
  }

  /** The ring's middle, kept far enough from every edge that all of it (and its words, where they fit) is on the picture. */
  private place(): void {
    const w = this.n[PIC_W]!, h = this.n[PIC_H]!;
    const k = ringUnit(w, h);
    this.unit = k;
    const words = ringHasWords(w, h);
    const mx = (words ? RING_LABEL_X : RING_GEOM.plate + 2) * k, my = (words ? RING_LABEL_Y : RING_GEOM.plate + 2) * k;
    let cx = Math.round((this.x * 0.5 + 0.5) * w), cy = Math.round((this.y * 0.5 + 0.5) * h);
    cx = w < 2 * mx ? Math.round(w / 2) : cx < mx ? mx : cx > w - mx ? w - mx : cx;
    cy = h < 2 * my ? Math.round(h / 2) : cy < my ? my : cy > h - my ? h - my : cy;
    this.cx = cx;
    this.cy = cy;
  }

  /**
   * Everything the open ring covers on the picture, into `out` (x, y, w, h: whole picture pixels, x
   * from the left, y UP): its plate, and its words where the picture has room for them. False while
   * it is closed. For whoever else lays things on the picture (a file's name plate, an idle card) to
   * keep clear of it.
   */
  rectInto(out: Int32Array): boolean {
    if (this.mode === 'closed') return false;
    const k = this.unit;
    const words = ringHasWords(this.n[PIC_W]!, this.n[PIC_H]!);
    const mx = (words ? RING_LABEL_X : RING_GEOM.plate + 2) * k, my = (words ? RING_LABEL_Y : RING_GEOM.plate + 2) * k;
    out[0] = this.cx - mx; out[1] = this.cy - my; out[2] = 2 * mx + k; out[3] = 2 * my + k;
    return true;
  }

  /**
   * After every scene action: what the selection now says (`reduceSelection` stays the one place that
   * decides whether the ring is open). It opens on a rising `context`, or when the ring moves to
   * another thing; `by` is who made the action, and `x`, `y` where the ray was (NDC).
   */
  follow(selection: WorkbenchSelection, by: DeedBy, t: number, x: number, y: number): void {
    const open = selection.context && selection.selected !== null;
    if (open && (!this.was || selection.selected !== this.wasId)) {
      this.mode = 'latched';
      this.by = by;
      this.aimed = -1;
      this.x = x < -1 ? -1 : x > 1 ? 1 : x;
      this.y = y < -1 ? -1 : y > 1 ? 1 : y;
      this.place();
      this.opens++;
      this.n[LAST_T] = t;
      this.release();
      // A fist opened it: the very next sample says whether that fist is still closed, and so holding it.
      this.armHand = by === 'hand';
    } else if (!open && this.mode !== 'closed') {
      this.shut();
    }
    this.was = open;
    this.wasId = selection.selected;
  }

  /** Nothing holds it and nothing is pulled. */
  private release(): void {
    this.armHand = false;
    this.handId = -1;
    this.wandered = false;
    this.kx = 0;
    this.ky = 0;
    this.keyAim = false;
    this.pull[0] = 0; this.pull[1] = 0; this.pull[2] = 0;
    this.n[AIM_T] = 0; this.n[GONE_T] = -1; this.n[SPEED] = 0;
  }

  private shut(): void {
    this.mode = 'closed';
    this.aimed = -1;
    this.release();
  }

  /** Whatever held it has let go without choosing: it stays open, aimed at nothing. */
  private unhold(): RingOut {
    this.mode = 'latched';
    this.aimed = -1;
    this.release();
    return RING_OUT.used;
  }

  /** Sector `k` is asked for. Dimmed: refused, and the ring stays. Otherwise taken, and the ring closes. */
  private choose(k: number, by: DeedBy): RingOut {
    if (!(this.live & (1 << k))) {
      this.refused = k;
      this.refusals++;
      this.mode = 'latched';
      this.release();
      this.aimed = k;
      return RING_OUT.refuse;
    }
    this.taken = k;
    this.takenBy = by;
    this.takes++;
    this.shut();
    return RING_OUT.take;
  }

  private cancelled(): RingOut {
    this.cancels++;
    this.shut();
    return RING_OUT.cancel;
  }

  /**
   * Main said no to a deed the ring took (a refusal in words, `DeedResult`): the sector flashes as
   * refused though the ring has closed. For the drawing and the sound; it changes nothing else.
   */
  noteRefused(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= RING_SECTORS) return;
    this.refused = index;
    this.refusals++;
  }

  /**
   * The pull in `n[DX]`, `n[DY]` (ring pixels, or metres: any unit), with `n[PULL]` how far it has gone
   * toward choosing (1 at the circle) and `n[NEAR]` the smaller circle as a share of the larger. Aims,
   * with the dead zone and the hysteresis. (Its numbers are in the array, not arguments: a fraction
   * handed to a function is put in a box, and this runs for every camera frame.)
   */
  private steer(): void {
    const n = this.n;
    const dx = n[DX]!, dy = n[DY]!, far = n[PULL]!, nearer = n[NEAR]!;
    const len = Math.sqrt(dx * dx + dy * dy);
    const p = this.pull;
    if (len > 1e-9) { p[0] = dx / len; p[1] = dy / len; } else { p[0] = 0; p[1] = 0; }
    p[2] = far > 1 ? 1 : far;
    if (far < nearer || len <= 1e-9) {
      this.aimed = -1;
      return;
    }
    if (this.aimed < 0) {
      if (far < 1) return;
      // `ringSectorOf`, written out: this is the hot path, and a helper called only when the aim changes stays cold (and boxes).
      this.aimed = ((Math.round(Math.atan2(dx, dy) / (Math.PI / 4)) % RING_SECTORS) + RING_SECTORS) % RING_SECTORS;
      n[AIM_T] = n[LAST_T]!;
      this.wandered = true;
      return;
    }
    // Aimed: it stays on ITS sector until the pull is well past that sector's edge.
    const along = (dx * SECTOR_SIN[this.aimed]! + dy * SECTOR_COS[this.aimed]!) / len;
    if (along >= COS_KEEP) return;
    // Swung away inside the circle: nothing is aimed until it is crossed again.
    if (far < 1) { this.aimed = -1; return; }
    this.aimed = ((Math.round(Math.atan2(dx, dy) / (Math.PI / 4)) % RING_SECTORS) + RING_SECTORS) % RING_SECTORS;
    n[AIM_T] = n[LAST_T]!;
  }

  /* ────────────────────────── scene actions: the ray and the tap, latched ────────────────────────── */

  /**
   * Every scene action, BEFORE the selection's reducer sees it. Latched open, a `point` aims by where
   * the ray is on the drawn ring (it is not used up: the ray still moves) and a `select` takes what is
   * aimed. With nothing aimed a select is not the ring's, and does what it always did.
   */
  action(action: WorkbenchAction, by: DeedBy): RingOut {
    if (this.mode === 'closed') return RING_OUT.none;
    if (action.kind === 'leave') { this.shut(); return RING_OUT.none; }
    if (this.mode !== 'latched') return RING_OUT.none;
    if (action.kind === 'point') {
      // The ray is gone: what it aimed is let go of. What the arrows aimed is theirs, and stays.
      if (action.on === false) { if (!this.keyAim) { this.aimed = -1; this.pull[2] = 0; } return RING_OUT.none; }
      const n = this.n;
      n[LAST_T] = action.t;
      n[DX] = ((action.x * 0.5 + 0.5) * n[PIC_W]! - this.cx) / this.unit;
      n[DY] = ((action.y * 0.5 + 0.5) * n[PIC_H]! - this.cy) / this.unit;
      const r = Math.sqrt(n[DX]! * n[DX]! + n[DY]! * n[DY]!);
      // Beyond the ring it is the wall's again: nothing is aimed out there.
      const beyond = r > RING_GEOM.reachU + (this.aimed >= 0 && !this.keyAim ? 4 : 0);
      if (this.keyAim) {
        // The arrows' aim holds until the ray itself comes onto the ring to choose.
        if (beyond || r < RING_GEOM.chooseU) return RING_OUT.none;
        this.keyAim = false;
        this.kx = 0; this.ky = 0;
        this.aimed = -1;
      }
      if (beyond) { this.aimed = -1; this.pull[2] = 0; return RING_OUT.none; }
      n[PULL] = r / RING_GEOM.chooseU;
      n[NEAR] = PICTURE_NEAR; this.steer();
      return RING_OUT.none;
    }
    if (action.kind === 'select') return this.aimed >= 0 ? this.choose(this.aimed, by) : RING_OUT.none;
    return RING_OUT.none;
  }

  /* ────────────────────────── a hand ────────────────────────── */

  /**
   * One hand sample, AFTER the hands' own mapping has run on it (workbench-hands.ts, which is where a
   * held fist becomes `context`). While a fist holds the ring: its travel from where it was aims;
   * opening the hand takes; anything else takes nothing.
   */
  hand(sample: WorkbenchHandSample): RingOut {
    if (this.mode === 'closed') return RING_OUT.none;
    const n = this.n;
    const t = sample.t;
    const h = sample.hands.length > 0 ? sample.hands[0]! : null;
    // The viewer's own frame: x to his right, y up (the camera faces him, and its y runs down).
    const sign = sample.frame === 'camera' ? -1 : 1;
    if (this.armHand) {
      this.armHand = false;
      if (h && h.reading.pose === 'fist') {
        this.mode = 'held';
        this.by = 'hand';
        this.aimed = -1;
        this.wandered = false;
        this.handId = h.id;
        n[OX] = h.palm[0] * sign; n[OY] = h.palm[1] * sign;
        n[FX] = n[OX]!; n[FY] = n[OY]!;
        n[SEEN_T] = t; n[LAST_T] = t; n[GONE_T] = -1; n[SPEED] = 0;
        this.pull[2] = 0;
        return RING_OUT.used;
      }
    }
    if (this.mode !== 'held' || this.by !== 'hand') return RING_OUT.none;
    if (!h) {
      // Nobody: hold through a dropped frame; then the hold is dropped. Nothing is taken by a hand that is not there.
      return t - n[SEEN_T]! >= RING_HAND.lostMs ? this.unhold() : RING_OUT.used;
    }
    const px = h.palm[0] * sign, py = h.palm[1] * sign;
    if (h.id !== this.handId) {
      const ax = px - n[FX]!, ay = py - n[FY]!;
      // A new id where the old hand was is the same hand, found again. Anywhere else it is somebody else's.
      if (Math.sqrt(ax * ax + ay * ay) > RING_HAND.adoptM) return this.unhold();
      this.handId = h.id;
    }
    const dt = t - n[LAST_T]!;
    if (dt <= 0) return RING_OUT.used;
    const a = 1 - Math.exp(-dt / RING_HAND.smoothMs);
    const fx = n[FX]! + a * (px - n[FX]!), fy = n[FY]! + a * (py - n[FY]!);
    const moved = Math.sqrt((fx - n[FX]!) * (fx - n[FX]!) + (fy - n[FY]!) * (fy - n[FY]!));
    n[SPEED] = n[SPEED]! + (1 - Math.exp(-dt / 50)) * ((moved * 1000) / dt - n[SPEED]!);
    n[FX] = fx; n[FY] = fy;
    n[SEEN_T] = t; n[LAST_T] = t;

    const pose = h.reading.pose;
    if (pose === 'fist') {
      n[GONE_T] = -1;
      n[DX] = fx - n[OX]!; n[DY] = fy - n[OY]!;
      n[PULL] = Math.sqrt(n[DX]! * n[DX]! + n[DY]! * n[DY]!) / RING_HAND.chooseM;
      n[NEAR] = HAND_NEAR; this.steer();
      return RING_OUT.used;
    }
    // Not a fist. Where it was aimed stays where it was: the hand drifts as it opens.
    if (n[GONE_T]! < 0) n[GONE_T] = t;
    const gone = t - n[GONE_T]!;
    if (pose !== 'open') {
      // Slack, or some shape on the way to another. If it never opens, it chose nothing.
      return gone >= RING_HAND.shapeMs ? this.unhold() : RING_OUT.used;
    }
    if (gone < RING_HAND.openMs) return RING_OUT.used;
    // OPENED. In the middle: nothing is taken (and if it had been out and came back, that is a no).
    if (this.aimed < 0) return this.wandered ? this.cancelled() : this.unhold();
    // On its way somewhere, or the aim only just arrived: not a choice.
    if (n[SPEED]! > RING_HAND.maxSpeed || n[GONE_T]! - n[AIM_T]! < RING_HAND.settleMs) return this.unhold();
    return this.choose(this.aimed, 'hand');
  }

  /* ────────────────────────── the mouse's right button ────────────────────────── */

  /** The right button went down, AFTER its `context` action was carried out: if that opened the ring, the button now holds it. */
  press(p: PointerSample): RingOut {
    if (this.mode === 'closed') return RING_OUT.none;
    this.release();
    this.mode = 'held';
    this.by = 'mouse';
    this.aimed = -1;
    this.n[OX] = p.x; this.n[OY] = p.y; this.n[LAST_T] = p.t;
    return RING_OUT.used;
  }

  /** The pointer moved with the right button down: how far it is from where it went down aims. */
  move(p: PointerSample): RingOut {
    if (this.mode !== 'held' || this.by !== 'mouse') return RING_OUT.none;
    const n = this.n;
    // CSS pixels to ring pixels: the picture is `PIC_W` wide across the canvas's CSS width.
    const scale = p.width > 0 ? n[PIC_W]! / p.width / this.unit : 1 / this.unit;
    n[LAST_T] = p.t;
    n[DX] = (p.x - n[OX]!) * scale;
    n[DY] = -(p.y - n[OY]!) * scale;
    n[PULL] = Math.sqrt(n[DX]! * n[DX]! + n[DY]! * n[DY]!) / RING_GEOM.chooseU;
    n[NEAR] = PICTURE_NEAR; this.steer();
    return RING_OUT.used;
  }

  /**
   * The right button came up. On a sector: taken (or refused). In the middle, having been out: a no,
   * and the ring closes. In the middle, never having left it (a plain right click): it stays open.
   */
  letGo(p: PointerSample): RingOut {
    if (this.mode !== 'held' || this.by !== 'mouse') return RING_OUT.none;
    this.move(p);
    if (this.aimed >= 0) return this.choose(this.aimed, 'mouse');
    return this.wandered ? this.cancelled() : this.unhold();
  }

  /** The press was taken away (pointercancel, the window lost the pointer): nothing is taken. */
  drop(): RingOut {
    if (this.mode !== 'held') return RING_OUT.none;
    return this.unhold();
  }

  /* ────────────────────────── keys ────────────────────────── */

  /**
   * A key, BEFORE the Workbench's own keys see it. Open: the arrows aim (a stick with memory: up then
   * right is NE, right again is E), Enter takes, 1 to 8 take at once (the numpad's by where they sit,
   * when the event's `code` says it is the numpad), Escape and C close. Closed, or a key that is not
   * the ring's: `none`, and the key does what it always did.
   */
  key(e: WorkbenchKey, t: number): RingOut {
    if (this.mode === 'closed' || e.ctrl || e.alt || e.meta) return RING_OUT.none;
    this.n[LAST_T] = t;
    switch (e.key) {
      case 'Escape': case 'c': case 'C': case 'ContextMenu':
        return this.cancelled();
      case 'ArrowUp': return this.stick(0, 1);
      case 'ArrowDown': return this.stick(0, -1);
      case 'ArrowRight': return this.stick(1, 0);
      case 'ArrowLeft': return this.stick(-1, 0);
      case 'Enter':
        return this.aimed >= 0 ? this.choose(this.aimed, 'key') : RING_OUT.used;
      default: break;
    }
    if (e.key.length !== 1 || e.key < '1' || e.key > '9') return RING_OUT.none;
    if (typeof e.code === 'string' && e.code.startsWith('Numpad')) {
      const k = NUMPAD[e.key];
      // 5 is the middle: nothing aimed.
      if (k === undefined) { this.kx = 0; this.ky = 0; this.keyAim = false; this.aimed = -1; this.pull[2] = 0; return RING_OUT.used; }
      return this.choose(k, 'key');
    }
    if (e.key === '9') return RING_OUT.none;
    return this.choose(e.key.charCodeAt(0) - 49, 'key');
  }

  /** One arrow: the stick moves one step that way and stays there. Back through the middle is back to nothing. */
  private stick(dx: number, dy: number): RingOut {
    // While a fist or the button holds it, the pull is theirs.
    if (this.mode === 'held') return RING_OUT.used;
    const kx = this.kx + dx, ky = this.ky + dy;
    this.kx = kx < -1 ? -1 : kx > 1 ? 1 : kx;
    this.ky = ky < -1 ? -1 : ky > 1 ? 1 : ky;
    if (this.kx === 0 && this.ky === 0) { this.keyAim = false; this.aimed = -1; this.pull[2] = 0; return RING_OUT.used; }
    this.keyAim = true;
    this.aimed = ringSectorOf(this.kx, this.ky);
    this.pull[0] = SECTOR_SIN[this.aimed]!; this.pull[1] = SECTOR_COS[this.aimed]!; this.pull[2] = 1;
    return RING_OUT.used;
  }
}

/* ────────────────────────── the words ────────────────────────── */

/** One line for the readout while the ring is open: what is aimed and what it would do, or why it cannot; or how to choose. */
export function ringLine(ring: Pick<WorkbenchRing, 'mode' | 'aimed'>, face: Pick<RingFace, 'state' | 'why'>): string | null {
  if (ring.mode === 'closed') return null;
  if (ring.aimed < 0) return 'OPTIONS · MOVE TOWARD ONE AND LET GO · ARROWS THEN ENTER, OR 1 TO 8 · ESC CLOSES';
  const s = RING[ring.aimed]!;
  const state = face.state[ring.aimed];
  if (state === SECTOR.dim) return `${s.word} DOES NOT APPLY — ${face.why[ring.aimed] ?? 'NOT HERE'}`;
  return `${s.word} · ${s.does.toUpperCase()}${state === SECTOR.unread ? ` — ${face.why[ring.aimed] ?? 'NOT READ'}` : ''}`;
}

/** What is said when a dimmed sector is asked for. A sentence, never a silent no. */
export function ringRefusal(index: number, face: Pick<RingFace, 'why'>): string {
  const s = RING[index];
  if (!s) return 'THAT IS NOT ONE OF THE EIGHT';
  return `${s.word} DOES NOT APPLY HERE — ${face.why[index] ?? 'NOT FOR THIS'}`;
}

/** The ring's part of the help: what to do, and what it does. */
export const RING_HELP: readonly { how: 'KEYS' | 'MOUSE' | 'HANDS'; what: string; does: string }[] = Object.freeze([
  { how: 'KEYS', what: 'C, THEN ARROWS AND ENTER', does: 'aim at one of the eight options and take it (two arrows make a diagonal)' },
  { how: 'KEYS', what: 'C, THEN 1 TO 8', does: 'take an option at once: 1 is the top, clockwise (the numpad: by where the key sits)' },
  { how: 'MOUSE', what: 'RIGHT BUTTON, MOVE, LET GO', does: 'take the option in that direction; back in the middle takes nothing' },
  { how: 'HANDS', what: 'FIST HELD, MOVE IT, OPEN THE HAND', does: 'take the option in that direction; opened in the middle takes nothing' }
]);
