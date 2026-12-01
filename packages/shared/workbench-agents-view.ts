import { AGENTS_MAX, AGENTS_VERSION, type AgentOrb, type AgentState, type AgentWait, type AgentsReport } from './workbench-agents.js';
import { ATLAS_COLS, ATLAS_ROWS, GLYPH_H, GLYPH_W, bakeCardFont } from './workbench-cards.js';
import type { WorkbenchDeed } from './workbench-deeds.js';
import { HALLMARK, HALLMARK_ROWS, hallmarkIndex } from './workbench-hallmarks.js';
import { WB_STEP_MS } from './workbench-sim.js';
import { WORLD_SLOTS, fibonacciLattice, type WorldEntry } from './workbench-slots.js';
import type { SoundEvent } from './workbench-sound.js';
import { normalisePath } from './usage.js';

/**
 * Agents in the Workbench, the pure half (docs/14-WORKBENCH-IDEAS § 9 Session orbs and hallmarks,
 * § 10 The waiting mark): everything about an `AgentsReport` that can be decided without a GPU.
 * src/renderer/hologram/agents-layer.ts draws what this says and decides nothing.
 *
 *   the reader        `readAgentsReport`: a report as it arrived, checked before any of it is drawn.
 *                     Taken whole or refused whole, in words. A tool's "name" that has anything but
 *                     a name in it is cut at the name: no argument of a command reaches the picture.
 *   where a path is   `PlaceIndex`: a path's slot on the map main sent (workbench-slots.ts), and that
 *                     slot's point on the sphere. A path with no slot HAS NO PLACE: its agent rests
 *                     in the rank by the horizon (`rankPlace`), a row at the foot of the view that is
 *                     plainly not on the map. Nothing here makes a place up.
 *   how an orb looks  `orbLook`: working, idle, waiting, ended, unknown, each unlike the rest by
 *                     shape, brightness and motion (never by colour), and every one of them drawn
 *                     with a dotted outline when it is known only from a transcript, which is
 *                     seconds late (`source`), so "less certain" is seen before it is read.
 *   how it moves      `AgentsView`: an orb sits at the place its agent last touched and, when that
 *                     changes, travels there ALONG THE WALL (the great circle between the two), on a
 *                     critically damped spring with a bounded speed, leaving a trail of dashes that
 *                     is drawn in behind it once it has arrived. Several at one place fan out
 *                     (`fanPlace`: a row, then rows) by a whole number of pixels, so they never lie
 *                     on each other. Fixed steps of 1/120 s on the Workbench's one clock; what is
 *                     drawn is the last two steps blended; nothing here allocates per step.
 *   the waiting mark  the one event most worth knowing. `edgeMarkR` says whether a waiting agent is
 *                     in view and, when it is not, where on the edge of the view its mark goes and
 *                     which way the shortest turn to it is; `waitLine` and `waitedWords` say what it
 *                     is waiting for (permission, a question, his turn; the tool's NAME) and for how
 *                     long. It blinks once a second and no faster (`waitBlink`).
 *
 * THE RULE THAT DOES NOT MOVE (docs/07, docs/13 S6; workbench-agents.ts): the waiting mark SHOWS a
 * wait and NEVER answers it. `waitDeed` is everything it leads to: `go-to-terminal`, or nothing.
 * There is no approve, no deny and nothing that types here, and `orbDeeds` never offers `brief` for
 * an agent that is waiting (test/workbench-agents-view.test.ts holds the closed list).
 *
 * WHAT IS HEARD AND FELT is `AGENT_CUES`, as plain data for whoever wires the sound and the wrist:
 * a new wait is the one message; an orb moving is silent.
 *
 * Pure and timerless: time arrives as arguments (simulation ms for motion, ms since epoch for how
 * long an agent has waited). Nothing here reads a clock.
 */

/* ────────────────────────── the reader ────────────────────────── */

export const AGENT_STATES: readonly AgentState[] = ['working', 'idle', 'waiting', 'ended', 'unknown'];
export const WAIT_KINDS: readonly AgentWait['kind'][] = ['permission', 'question', 'input', 'unknown'];

/** State codes, as the view's arrays hold them: the index into `AGENT_STATES`. */
export const AS = Object.freeze({ working: 0, idle: 1, waiting: 2, ended: 3, unknown: 4 });

export type AgentsRead = { ok: true; report: AgentsReport } | { ok: false; reason: string };

const ID_MAX = 200;
const LABEL_MAX = 80;
const TOOL_MAX = 24;
const PATH_MAX = 32_767;

/**
 * A tool's NAME and nothing else: letters, digits and the few marks a name has (`mcp__server__tool`,
 * `Bash`, `Notebook.Edit`), cut at the first thing that is not one. `Bash(rm -rf /)` is `Bash`.
 */
export function toolName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = /^[A-Za-z0-9_.:-]+/.exec(raw.trim());
  return m ? m[0].slice(0, TOOL_MAX) : undefined;
}

/**
 * An `AgentsReport` as it arrived over IPC, CHECKED. Whole or not at all: a report with an orb that
 * cannot be read is refused in words that say which and why, and the window goes on showing what it
 * had. What comes back is a copy holding only the fields the contract names.
 *
 * Two things are mended rather than refused, because the mended form claims LESS: a state this
 * window does not know is `unknown`, and a source that is not `hook` is `transcript`.
 */
export function readAgentsReport(raw: unknown): AgentsRead {
  const no = (reason: string): AgentsRead => ({ ok: false, reason });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('IT IS NOT A REPORT');
  const o = raw as Record<string, unknown>;
  if (o['v'] !== AGENTS_VERSION) return no(`IT IS VERSION ${typeof o['v'] === 'number' ? o['v'] : 'UNKNOWN'} — THIS WINDOW READS ${AGENTS_VERSION}`);
  if (typeof o['at'] !== 'number' || !Number.isFinite(o['at'])) return no('IT HAS NO TIME');
  if (!Array.isArray(o['orbs'])) return no('IT HAS NO LIST OF AGENTS');
  const list = o['orbs'] as unknown[];
  if (list.length > AGENTS_MAX) return no(`IT HAS ${list.length} AGENTS — AT MOST ${AGENTS_MAX}`);
  const seen = new Set<string>();
  const orbs: AgentOrb[] = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object') return no(`AGENT ${i} IS NOT AN AGENT`);
    const id = e['id'];
    if (typeof id !== 'string' || !id || id.length > ID_MAX) return no(`AGENT ${i} HAS NO SESSION ID`);
    if (seen.has(id)) return no(`TWO AGENTS HAVE THE SESSION ID OF AGENT ${i}`);
    seen.add(id);
    const state = AGENT_STATES.includes(e['state'] as AgentState) ? (e['state'] as AgentState) : 'unknown';
    const orb: AgentOrb = { id, hallmark: hallmarkIndex(typeof e['hallmark'] === 'number' ? e['hallmark'] : 0), state, source: e['source'] === 'hook' ? 'hook' : 'transcript' };
    if (typeof e['label'] === 'string' && e['label'].trim()) orb.label = e['label'].trim().slice(0, LABEL_MAX);
    if (typeof e['node'] === 'string' && e['node']) orb.node = e['node'].slice(0, ID_MAX);
    if (typeof e['at'] === 'string' && e['at'] && e['at'].length <= PATH_MAX) orb.at = normalisePath(e['at']);
    if (typeof e['atSince'] === 'number' && Number.isFinite(e['atSince'])) orb.atSince = e['atSince'];
    // When it was last heard from, by any route: so "quiet for three minutes" can be said truthfully. Absent: nothing has been heard.
    if (typeof e['heardAt'] === 'number' && Number.isFinite(e['heardAt']) && e['heardAt'] > 0) orb.heardAt = e['heardAt'];
    if (e['console'] === true) orb.console = true;
    if (state === 'waiting') {
      // Present exactly when waiting. One that arrived without its wait is still waiting: since when and for what are not known.
      const w = e['wait'] as Record<string, unknown> | null | undefined;
      const since = w && typeof w['since'] === 'number' && Number.isFinite(w['since']) ? w['since'] : (o['at'] as number);
      const kind = w && WAIT_KINDS.includes(w['kind'] as AgentWait['kind']) ? (w['kind'] as AgentWait['kind']) : 'unknown';
      orb.wait = { since, kind };
      const tool = w ? toolName(w['tool']) : undefined;
      if (tool) orb.wait.tool = tool;
    }
    orbs.push(orb);
  }
  const hooks = o['hooks'] === 'on' || o['hooks'] === 'partial' ? o['hooks'] : 'off';
  const report: AgentsReport = { v: AGENTS_VERSION, at: o['at'], orbs, hooks };
  if (typeof o['note'] === 'string' && o['note'].trim()) report.note = o['note'].trim().slice(0, 160);
  return { ok: true, report };
}

/* ────────────────────────── where a path is ────────────────────────── */

/**
 * A path's slot on the map, and each slot's point on the sphere (body frame, unit). Built from the
 * snapshot main sent, when it arrives: never per frame. A path that is not in it has no slot (-1).
 */
export class PlaceIndex {
  private readonly slots = new Map<string, number>();
  /** How many slots the globe has, and their unit vectors, three a slot. */
  n = 0;
  xyz: Float64Array = new Float64Array(0);
  /** Bumped by every `set`: a reader that has seen `rev` has seen this map. */
  rev = 0;

  /** The map as main sent it (`WorldSnapshot`), or null for none. */
  set(snapshot: { n: number; entries: readonly Pick<WorldEntry, 'slot' | 'path'>[] } | null): void {
    this.slots.clear();
    this.rev++;
    if (!snapshot) return;
    const n = Number.isInteger(snapshot.n) && snapshot.n >= 12 ? snapshot.n : WORLD_SLOTS;
    if (n !== this.n) { this.n = n; this.xyz = fibonacciLattice(n); }
    for (const e of snapshot.entries) if (e.slot >= 0 && e.slot < n) this.slots.set(e.path, e.slot);
  }

  get size(): number { return this.slots.size; }

  /** The slot of a path (normalised as `WorldEntry.path`), or -1: it has no place on this map. */
  slotOf(path: string | undefined | null): number {
    if (!path) return -1;
    const slot = this.slots.get(path);
    return slot === undefined ? -1 : slot;
  }
}

/* ────────────────────────── how an orb looks ────────────────────────── */

/**
 * An orb's geometry. The orb itself is a bitmap of `size` x `size` ORB PIXELS, drawn `zoom` picture
 * pixels to the pixel where a tile is drawn at one (so its hallmark is two pixels a pixel, and an
 * agent is the largest thing at its place); the distances it stands at are in the tile's own pixels.
 * All of it is multiplied again, on the GPU, by the whole multiple the tile under it is drawn at.
 */
export const ORB = Object.freeze({
  /** A ring 13 across with a 7 x 7 hallmark in its middle, orb pixels; and picture pixels to the orb pixel. */
  size: 13,
  mark: (13 - HALLMARK) / 2,
  zoom: 2,
  /** Its trunk begins this far above its place (clear of the tile there), and the orb's foot is this far above it. Tile pixels. */
  trunkFrom: 6,
  rise: 14,
  /** An ended agent's orb has sunk onto its place: no trunk under it. */
  sunk: 6,
  /** Fanned out: from one orb's middle to the next, from one row to the next (tile pixels: an orb is 26 across), and how many to a row. */
  fanPitch: 30,
  fanRow: 30,
  fanCols: 4,
  /** The row the fan's stems are joined on, above the trunk. Tile pixels. */
  bus: 8,
  /** The waiting brackets: how far outside the orb they stand once closed, and their serifs. Orb pixels. */
  bracketOut: 2,
  bracketArm: 3
});

/** Which ring an orb wears: indices into the atlas's ring row (`AGENT_ATLAS`). */
export const RING = Object.freeze({ open: 0, openDotted: 1, closed: 2, closedDotted: 3, pieces: 4, disc: 5 });

/** How bright things are before the post pass turns light into blues. */
export const AGENT_LIGHT = Object.freeze({
  bright: 1.05,
  lit: 0.85,
  soft: 0.6,
  dim: 0.4,
  faint: 0.26,
  /** An orb whose session is over: plainly dimmer than one at rest, and still read. */
  ended: 0.5,
  /** The glass inside an orb: lit while its agent works, nearly dark at rest, dark when it is over or not known. */
  glassWorking: 0.14,
  glassIdle: 0.05,
  glassOut: 0.02,
  /** How much of the wall behind it an orb's glass, and a plate of words, put out. */
  knock: 0.9,
  packet: 1.4,
  /** The trunk an orb stands on, and the foot it is planted with. */
  trunk: 0.85,
  /** A trail's dashes: fainter than the orb where it set off, as bright as its packet where it now is. */
  trail: 0.7,
  trailNear: 1.3
});

export interface OrbLook {
  /** Which ring (`RING`). An open ring is something alive; a closed one is over; one in pieces is not known. */
  ring: number;
  ringLight: number;
  markLight: number;
  /** The glass inside the ring: how much light it holds. It always puts out the wall behind it, so the hallmark is read on dark. */
  glass: number;
  /** A packet of light runs round the ring: a turn is running. The only thing about an orb that moves on its own. */
  packet: boolean;
  /** It stands on a trunk above its place; false, it has sunk onto it. */
  raised: boolean;
  /** Half the hallmark's pixels are knocked out: the sign is known, the state is not. */
  hatched: boolean;
  /** The waiting brackets: 0 none, 1 solid (a hook said so, on time), 2 dotted (read from a transcript, late). */
  brackets: 0 | 1 | 2;
  /** The `?` above it, blinking once a second. Only when a hook said so. */
  query: boolean;
}

const L = AGENT_LIGHT;
const look = (ring: number, ringLight: number, markLight: number, glass: number, packet: boolean, raised: boolean, hatched: boolean, brackets: 0 | 1 | 2, query: boolean): OrbLook =>
  Object.freeze({ ring, ringLight, markLight, glass, packet, raised, hatched, brackets, query });

/** By state code (`AS`), then by source (0 a hook, 1 a transcript). Frozen: `orbLook` hands these out and makes nothing. */
const LOOKS: readonly (readonly OrbLook[])[] = [
  [look(RING.open, L.bright, L.bright, L.glassWorking, true, true, false, 0, false), look(RING.openDotted, L.lit, L.bright, L.glassWorking, true, true, false, 0, false)],
  [look(RING.open, L.soft, L.soft, L.glassIdle, false, true, false, 0, false), look(RING.openDotted, L.soft, L.soft, L.glassIdle, false, true, false, 0, false)],
  [look(RING.open, L.bright, L.bright, L.glassIdle, false, true, false, 1, true), look(RING.openDotted, L.lit, L.bright, L.glassIdle, false, true, false, 2, false)],
  [look(RING.closed, L.ended, L.ended, L.glassOut, false, false, false, 0, false), look(RING.closedDotted, L.ended, L.ended, L.glassOut, false, false, false, 0, false)],
  [look(RING.pieces, L.soft, L.soft, L.glassOut, false, true, true, 0, false), look(RING.pieces, L.dim, L.soft, L.glassOut, false, true, true, 0, false)]
];

export const stateCode = (state: AgentState): number => { const i = AGENT_STATES.indexOf(state); return i < 0 ? AS.unknown : i; };
export const sourceCode = (source: AgentOrb['source']): number => (source === 'hook' ? 0 : 1);

/** How an orb is drawn for a state and a source, by their codes. */
export function orbLook(state: number, source: number): OrbLook {
  return (LOOKS[state] ?? LOOKS[AS.unknown]!)[source === 0 ? 0 : 1]!;
}

/* ────────────────────────── the atlas: every bitmap the two layers draw ────────────────────────── */

/**
 * One array of bytes, 255 lit, row 0 at the TOP, each bitmap at a fixed place:
 *   the font      Departure Mono's own pixels (workbench-cards.ts `bakeCardFont`), from the top left;
 *   the hallmarks sixteen in a row;
 *   the rings     an orb's outline in each of its forms, and the disc inside it;
 *   the arrows    eight, for the edge of the view: E, NE, N, NW, W, SW, S, SE;
 *   the marks     a plus (created) and a saltire (missing), for "since you left";
 *   the boxes     the four corners that mark a changed place, in a column beside the font: solid or
 *                 dotted, with or without the upper right corner (where a plus or a saltire goes).
 */
export const AGENT_ATLAS = Object.freeze({
  W: 128,
  H: 128,
  fontX: 0,
  fontY: 0,
  hallX: 0,
  hallY: 80,
  hallPitch: 8,
  ringX: 0,
  ringY: 90,
  ringPitch: 16,
  arrowX: 0,
  arrowY: 106,
  arrowPitch: 8,
  arrow: 7,
  markX: 0,
  markY: 116,
  markPitch: 8,
  mark: 5,
  boxX: 112,
  boxY: 0,
  boxPitch: 16,
  box: 13
});

/** Where a character's cell is in the atlas: its top left corner. One the face has no glyph for is `?`. */
export function fontCell(code: number, out: Int32Array): void {
  let c = code >= 32 && code <= 126 ? code - 32 : code === 0xb7 ? 95 : code === 0x2026 ? 96 : 31;
  if (c >= ATLAS_COLS * ATLAS_ROWS) c = 31;
  out[0] = AGENT_ATLAS.fontX + (c % ATLAS_COLS) * GLYPH_W;
  out[1] = AGENT_ATLAS.fontY + Math.floor(c / ATLAS_COLS) * GLYPH_H;
}

const R = ORB.size;
const MID = (R - 1) / 2;

/** The ring's pixels, clockwise from the top: x, y pairs in the orb's own pixels (y DOWN, as rows are written). */
export const RING_PATH: Int8Array = (() => {
  const pts: { x: number; y: number; a: number }[] = [];
  for (let y = 0; y < R; y++) {
    for (let x = 0; x < R; x++) {
      const d = Math.sqrt((x - MID) * (x - MID) + (y - MID) * (y - MID));
      if (d >= MID - 0.5 && d < MID + 0.5) pts.push({ x, y, a: (Math.atan2(x - MID, MID - y) + Math.PI * 2) % (Math.PI * 2) });
    }
  }
  pts.sort((p, q) => p.a - q.a);
  const out = new Int8Array(pts.length * 2);
  pts.forEach((p, i) => { out[i * 2] = p.x; out[i * 2 + 1] = p.y; });
  return out;
})();
export const RING_STEPS = RING_PATH.length / 2;

/** The three pixels an open ring leaves out, at its upper right: indices into `RING_PATH`. */
const GAP_AT = Math.round(RING_STEPS / 8);
const inGap = (i: number): boolean => Math.abs(i - GAP_AT) <= 1;

/** The six ring bitmaps as rows of `#` and `.`, by `RING`. */
export function ringRows(variant: number): string[] {
  const grid: string[][] = Array.from({ length: R }, () => new Array<string>(R).fill('.'));
  if (variant === RING.disc) {
    for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) if (Math.sqrt((x - MID) * (x - MID) + (y - MID) * (y - MID)) < MID - 0.5) grid[y]![x] = '#';
    return grid.map((row) => row.join(''));
  }
  const open = variant === RING.open || variant === RING.openDotted;
  const dotted = variant === RING.openDotted || variant === RING.closedDotted;
  for (let i = 0; i < RING_STEPS; i++) {
    const x = RING_PATH[i * 2]!, y = RING_PATH[i * 2 + 1]!;
    if (open && inGap(i)) continue;
    if (dotted && i % 2 === 1) continue;
    // In pieces: nothing at the four compass points.
    if (variant === RING.pieces && (Math.abs(x - MID) <= 1 || Math.abs(y - MID) <= 1)) continue;
    grid[y]![x] = '#';
  }
  return grid.map((row) => row.join(''));
}

// A solid head on a tail: it is read at the edge of the eye, and most of its weight is where it points.
const ARROW_E: readonly string[] = ['...#...', '...##..', '...###.', '#######', '...###.', '...##..', '...#...'];
const ARROW_NE: readonly string[] = ['.######', '..#####', '...####', '....###', '...#.##', '..#...#', '.#.....'];
const flipX = (rows: readonly string[]): string[] => rows.map((r) => [...r].reverse().join(''));
const flipY = (rows: readonly string[]): string[] => [...rows].reverse();
const turn = (rows: readonly string[]): string[] => rows.map((_, y) => rows.map((r) => r[rows.length - 1 - y]!).join(''));

/** The eight arrows, anticlockwise from east: E, NE, N, NW, W, SW, S, SE. */
export const ARROW_ROWS: readonly (readonly string[])[] = (() => {
  const n = turn(ARROW_E);
  return [ARROW_E, ARROW_NE, n, flipX(ARROW_NE), flipX(ARROW_E), flipY(flipX(ARROW_NE)), flipY(n), flipY(ARROW_NE)];
})();

/** Created, missing, and (2026-11-30) a prompt's chevron for "changed while an agent was active, hand not known": five rows of five. */
export const MARK_ROWS: readonly (readonly string[])[] = [
  ['..#..', '..#..', '#####', '..#..', '..#..'],
  ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
  ['##...', '.##..', '..##.', '.##..', '##...']
];

/** Which box: bits. Dotted is doubt (no agent's write explains the change); open leaves the upper right corner for a plus or a saltire. */
export const BOX = Object.freeze({ dotted: 1, open: 2, count: 4 });

/**
 * The mark of a changed place: the outline of a square of 13, just outside a tile of 11.
 * `variant`: bits of `BOX`. Dotted, every second pixel of it; open, it stops short of its upper
 * right corner, where a plus or a saltire (five by five, centred on that corner) is drawn instead.
 */
export function boxRows(variant: number): string[] {
  const n = AGENT_ATLAS.box;
  const grid: string[][] = Array.from({ length: n }, () => new Array<string>(n).fill('.'));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (x !== 0 && y !== 0 && x !== n - 1 && y !== n - 1) continue;
      if (variant & BOX.dotted && (x + y) % 2 === 1) continue;
      // Clear of the mark at the corner, with a pixel between.
      if (variant & BOX.open && x >= n - 4 && y <= 3) continue;
      grid[y]![x] = '#';
    }
  }
  return grid.map((row) => row.join(''));
}

export function bakeAgentAtlas(): { data: Uint8Array; width: number; height: number } {
  const A = AGENT_ATLAS;
  const data = new Uint8Array(A.W * A.H);
  const font = bakeCardFont();
  for (let y = 0; y < font.height; y++) for (let x = 0; x < font.width; x++) if (font.data[y * font.width + x]) data[(A.fontY + y) * A.W + A.fontX + x] = 255;
  const stamp = (rows: readonly string[], x0: number, y0: number): void => {
    for (let y = 0; y < rows.length; y++) for (let x = 0; x < rows[y]!.length; x++) if (rows[y]!.charCodeAt(x) === 35) data[(y0 + y) * A.W + x0 + x] = 255;
  };
  HALLMARK_ROWS.forEach((rows, i) => stamp(rows, A.hallX + i * A.hallPitch, A.hallY));
  for (let v = 0; v <= RING.disc; v++) stamp(ringRows(v), A.ringX + v * A.ringPitch, A.ringY);
  ARROW_ROWS.forEach((rows, i) => stamp(rows, A.arrowX + i * A.arrowPitch, A.arrowY));
  MARK_ROWS.forEach((rows, i) => stamp(rows, A.markX + i * A.markPitch, A.markY));
  for (let v = 0; v < BOX.count; v++) stamp(boxRows(v), A.boxX, A.boxY + v * A.boxPitch);
  return { data, width: A.W, height: A.H };
}

/* ────────────────────────── several at one place, and none ────────────────────────── */

/**
 * Where orb `index` of `count` at ONE place stands, in tile pixels from the place: rows of
 * `ORB.fanCols`, each centred, the first row lowest. `out[0]` is x (right), `out[1]` is y (up, added
 * to the rise). Every offset is a whole number and a multiple of the pitch apart, and the pitch is
 * wider than an orb: two of them cannot share a pixel.
 */
export function fanPlace(index: number, count: number, out: Float64Array, o = 0): void {
  const cols = ORB.fanCols;
  const row = Math.floor(index / cols);
  const inRow = Math.min(cols, count - row * cols);
  const col = index - row * cols;
  // Twice the offset is always even: (2 col - (inRow - 1)) * pitch / 2 with an even pitch.
  out[o] = ((2 * col - (inRow - 1)) * ORB.fanPitch) / 2;
  out[o + 1] = row * ORB.fanRow;
}

/**
 * THE RANK BY THE HORIZON: where an agent with no known place rests. A row along the foot of the
 * view, from the left, in picture pixels (x right, y up, the foot of each orb's trunk): a fixed
 * place of the VIEW, which the globe turns behind, so it can never be taken for a place on the map.
 * `k` is one picture unit (`cardScale`); a row that would run off the picture wraps upward.
 */
export function rankPlace(index: number, width: number, k: number, edge: number, out: Int32Array): void {
  const pitch = (ORB.fanPitch + 2) * k;
  const across = ORB.size * ORB.zoom * k;
  const x0 = Math.ceil(edge) + 10 * k;
  const perRow = Math.max(1, Math.floor((width - 2 * x0 - across) / pitch) + 1);
  out[0] = x0 + (index % perRow) * pitch + (across >> 1);
  out[1] = Math.ceil(edge) + 16 * k + Math.floor(index / perRow) * (ORB.size * ORB.zoom + ORB.rise + 6) * k;
}

/* ────────────────────────── the waiting mark: in words ────────────────────────── */

export const WAIT_WORDS: Readonly<Record<AgentWait['kind'], string>> = Object.freeze({
  permission: 'PERMISSION',
  question: 'A QUESTION',
  input: 'YOUR TURN',
  unknown: 'WAITING'
});

/** What it waits for: the kind, and the tool's name when a permission has one. Never an argument, never the question. */
export function waitLine(kind: AgentWait['kind'], tool?: string): string {
  const name = toolName(tool);
  return kind === 'permission' && name ? `PERMISSION: ${name.toUpperCase()}` : WAIT_WORDS[kind] ?? WAIT_WORDS.unknown;
}

export const WAIT_UNITS: readonly string[] = ['S', 'MIN', 'H', 'D'];

/**
 * How long, as two fields for a drawing that makes no string: `out` = value, unit, value, unit
 * (units index `WAIT_UNITS`; the second value is -1 when there is one field). Under a minute it is
 * seconds; under an hour, minutes; then hours and minutes; then days and hours.
 */
export function waitedFields(ms: number, out: Int32Array): void {
  waitedFieldsS(ms > 0 && Number.isFinite(ms) ? Math.floor(ms / 1000) : 0, out);
}

/** `waitedFields` for a whole number of seconds: what the frame loop calls (a whole number is not boxed on the way in). */
export function waitedFieldsS(seconds: number, out: Int32Array): void {
  const s = seconds > 0 ? seconds : 0;
  out[2] = -1; out[3] = 0;
  if (s < 60) { out[0] = s; out[1] = 0; return; }
  const min = Math.floor(s / 60);
  if (min < 60) { out[0] = min; out[1] = 1; return; }
  const h = Math.floor(min / 60);
  if (h < 24) { out[0] = h; out[1] = 2; out[2] = min % 60; out[3] = 1; return; }
  out[0] = Math.floor(h / 24); out[1] = 3; out[2] = h % 24; out[3] = 2;
}

const FIELDS = new Int32Array(4);

/** The same, in words: `45 S`, `2 MIN`, `1 H 12 MIN`, `3 D 4 H`. */
export function waitedWords(ms: number): string {
  waitedFields(ms, FIELDS);
  const first = `${FIELDS[0]} ${WAIT_UNITS[FIELDS[1]!]}`;
  return FIELDS[2]! < 0 ? first : `${first} ${FIELDS[2]} ${WAIT_UNITS[FIELDS[3]!]}`;
}

/** The mark blinks ONCE A SECOND and no faster: lit for the first half of each second since it was first seen. Reduced motion: steady. */
export const WAIT_BLINK_MS = 1000;
export function waitBlink(sinceMs: number, reduced: boolean): boolean {
  if (reduced || !(sinceMs >= 0)) return true;
  return sinceMs % WAIT_BLINK_MS < WAIT_BLINK_MS / 2;
}

/** The brackets close on the orb in two steps of the 12 fps timeline: how far out they still stand, orb pixels. */
export function bracketGap(sinceMs: number, reduced: boolean): number {
  if (reduced || !(sinceMs >= 0)) return 0;
  return sinceMs < 1000 / 12 ? 4 : sinceMs < 2000 / 12 ? 2 : 0;
}

/** A name for the picture: upper case, printable ASCII, no longer than `max`. */
export function clipWords(text: string, max: number): string {
  const clean = text.toUpperCase().replace(/[^\x20-\x7e]/g, '?').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 2))}..`;
}

/** What an agent is called on the picture. Its name as given; with none, UNNAMED and the start of its real session id. Never invented. */
export function orbTitle(orb: Pick<AgentOrb, 'id' | 'label'>, max = 18): string {
  return orb.label ? clipWords(orb.label, max) : clipWords(`UNNAMED ${orb.id.slice(0, 6)}`, max);
}

const STATE_WORDS: Readonly<Record<AgentState, string>> = Object.freeze({ working: 'WORKING', idle: 'AT REST', waiting: 'WAITING', ended: 'ENDED', unknown: 'NOT KNOWN' });

export interface OrbWords {
  title: string;
  /** Its state, and how that is known when it is known late. */
  state: string;
  /** Where its orb is and why. */
  place: string;
  /** What it waits for and for how long; null when it is not waiting. */
  wait: string | null;
  /** What the mark leads to, or why it leads nowhere. */
  leads: string | null;
}

/** An orb in words, for the readout: everything the picture says by shape, said outright. `placed`: its path has a slot on the map. */
export function orbWords(orb: AgentOrb, now: number, placed: boolean): OrbWords {
  const late = orb.source === 'transcript' ? ' — READ FROM ITS TRANSCRIPT, SECONDS LATE' : '';
  const name = orb.at ? orb.at.slice(orb.at.lastIndexOf('/') + 1) || orb.at : '';
  const place = !orb.at ? 'NO PLACE KNOWN — IN THE RANK BY THE HORIZON' : placed ? `AT ${clipWords(name, 40)}` : `LAST AT ${clipWords(name, 28)}, WHICH IS NOT ON THE MAP — IN THE RANK`;
  const waiting = orb.state === 'waiting' && orb.wait;
  return {
    title: orbTitle(orb, 40),
    state: `${STATE_WORDS[orb.state] ?? STATE_WORDS.unknown}${late}`,
    place,
    wait: waiting ? `${waitLine(orb.wait!.kind, orb.wait!.tool)} — ${orb.source === 'transcript' ? 'ABOUT ' : ''}${waitedWords(now - orb.wait!.since)}` : null,
    leads: waiting ? (orb.console ? 'GO TO TERMINAL' : 'NO TAB IN THE CONSOLE — ANSWER IT IN ITS OWN TERMINAL') : null
  };
}

/* ────────────────────────── the waiting mark: what it leads to ────────────────────────── */

/**
 * EVERYTHING a waiting mark leads to: bring that agent's tab forward, when it has one. It types
 * nothing, approves nothing, denies nothing. Null: there is no tab to bring forward, and the mark
 * says so in words.
 */
export function waitDeed(orb: Pick<AgentOrb, 'id' | 'state' | 'console'>): WorkbenchDeed | null {
  return orb.state === 'waiting' && orb.console === true ? { deed: 'go-to-terminal', session: orb.id } : null;
}

/**
 * What an orb can be asked for, a closed list from workbench-deeds.ts. A waiting one: `waitDeed` and
 * nothing else. Any other: show only its files, and its terminal when it has a tab. Never `brief`:
 * words for an agent are his own, asked for elsewhere, and never into a wait.
 */
export function orbDeeds(orb: Pick<AgentOrb, 'id' | 'state' | 'console'>): WorkbenchDeed[] {
  if (orb.state === 'waiting') { const d = waitDeed(orb); return d ? [d] : []; }
  const deeds: WorkbenchDeed[] = [{ deed: 'filter-session', id: orb.id }];
  if (orb.console === true && orb.state !== 'ended') deeds.push({ deed: 'go-to-terminal', session: orb.id });
  return deeds;
}

/* ────────────────────────── the waiting mark: where it is for the eye ────────────────────────── */

/**
 * Registers for `edgeMarkR` (a fraction handed to a function that is not inlined is boxed, and this
 * runs for every waiting agent every frame).
 *   in:  [0..2] the agent's direction from the eye in VIEW space (x right, y up; the camera looks
 *        down -z, so z < 0 is ahead), any length; [3] fx, [4] fy (`CameraPose`); [5] the canvas's
 *        aspect, w / h; [6], [7] how far inside the canvas's edge (NDC) a thing must be to count as
 *        in view, across and up.
 *   out: [8], [9] where it is on the canvas, NDC (in view), or where its mark goes on the inset edge
 *        (out of view); [10] which of the eight arrows points the shortest way to it (`ARROW_ROWS`:
 *        0 east, anticlockwise); [11] how far the turn is, radians.
 */
export const EDGE = new Float64Array(12);

/**
 * Is a waiting agent in view, and if not, where on the edge does its mark go and which way is the
 * SHORTEST TURN to it? Returns 1 in view, 0 not. The shortest turn from looking down -z to looking
 * at (x, y, z) is about the axis across both, which on the screen is the direction (x, y): so the
 * mark sits where the ray from the middle of the view, that way, meets the inset edge. An agent
 * exactly behind him has no shortest way; the mark goes to the right.
 */
export function edgeMarkR(): number {
  const E = EDGE;
  let x = E[0]!, y = E[1]!;
  const z = E[2]!;
  const fx = E[3]!, fy = E[4]!, aspect = E[5]! > 1e-6 ? E[5]! : 1;
  const mx = 1 - E[6]!, my = 1 - E[7]!;
  const len = Math.sqrt(x * x + y * y + z * z) || 1;
  E[11] = Math.acos(Math.max(-1, Math.min(1, -z / len)));
  if (z < 0) {
    const nx = (x * fx) / -z, ny = (y * fy) / -z;
    if (nx >= -mx && nx <= mx && ny >= -my && ny <= my) { E[8] = nx; E[9] = ny; E[10] = 0; return 1; }
  }
  // Out of view. On the screen, in pixels, the way to turn is (x, y); in NDC that is (x / aspect, y).
  const flat = Math.sqrt(x * x + y * y);
  if (flat < 1e-9 * len) { x = 1; y = 0; } else { x /= flat; y /= flat; }
  const dx = x / aspect, dy = y;
  const tx = Math.abs(dx) > 1e-12 ? mx / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(dy) > 1e-12 ? my / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = tx < ty ? tx : ty;
  E[8] = dx * t; E[9] = dy * t;
  // The nearest of eight, anticlockwise from east.
  const a = Math.atan2(y, x);
  E[10] = ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8;
  return 0;
}

/* ────────────────────────── what is heard and felt ────────────────────────── */

export type AgentEventKind =
  /** An agent began waiting on him: the one event most worth knowing. */
  | 'wait-began'
  /** It was answered (in its terminal), or its session went away. */
  | 'wait-ended'
  /** A session this window had not seen. */
  | 'arrived'
  /** A session the report no longer carries. */
  | 'left'
  /** It touched a file somewhere else: its orb sets off along the wall. */
  | 'moved'
  /** Its turn ended and it is at rest. */
  | 'turn-ended'
  /** Its session is over. */
  | 'ended';

export interface AgentEvent { kind: AgentEventKind; id: string; index: number }

/** What his own act on an orb is, for the same table: the mark taken to its terminal, and a mark with no terminal to go to. */
export type AgentActKind = 'go-to-terminal' | 'no-terminal';

export interface AgentCue {
  /**
   * What the sound is told (src/renderer/hologram/sound.ts `event`, workbench-sound.ts `SoundEvent`):
   * `waiting-on` and `waiting-off` are `{ kind: 'waiting', id, on }` (its `needs-you`, once a wait);
   * `tap` and `refuse` are the feels his own act already has. Null: SILENT.
   */
  sound: 'waiting-on' | 'waiting-off' | 'tap' | 'refuse' | null;
  /** The wrist, in the three patterns the watch plays today (hand-frame.ts `haptic`). Null: nothing. */
  wrist: 'tick' | 'double' | 'long' | null;
  /** The message's own rhythm, on and off in ms (docs/14-WORKBENCH-IDEAS § 4, M1), for when the watch can play one by id. */
  rhythm?: readonly number[];
  /** Felt once more this long after, if it still holds, and then never again. */
  againAfterMs?: number;
  why: string;
}

/**
 * Which of this layer's events deserve a sound and which a tick. A new wait: yes, both, and it is
 * the ONLY thing here he did not cause that makes a sound. Every orb move: no. The sound's own rules
 * still hold (it waits while JARVIS speaks or listens; one wait is one sign; nothing outside the globe).
 */
export const AGENT_CUES: Readonly<Record<AgentEventKind | AgentActKind, AgentCue>> = Object.freeze({
  'wait-began': { sound: 'waiting-on', wrist: 'long', rhythm: [180, 120, 40, 80, 40], againAfterMs: 60_000, why: 'an agent cannot go on until he answers: the one message. A transcript-only wait (source transcript) draws its mark and stays silent: it may be a long command.' },
  'wait-ended': { sound: 'waiting-off', wrist: null, why: 'tells the sound the wait is over, so a sign still held back is never played; itself silent' },
  'arrived': { sound: null, wrist: null, why: 'the orb appearing is enough; a session starting is not news he must hear' },
  'left': { sound: null, wrist: null, why: 'the report dropped it; nothing happened to him' },
  'moved': { sound: null, wrist: null, why: 'an ordinary read or write: a tick per tool call is a noise he would switch off within the hour' },
  'turn-ended': { sound: null, wrist: null, why: 'the orb goes still and dims; silent unless he has filtered to that one session (then M3, which no cue plays yet)' },
  'ended': { sound: null, wrist: null, why: 'the orb sinks onto its place; silent' },
  'go-to-terminal': { sound: 'tap', wrist: 'tick', why: 'his own act landed and was taken: the tap, and T2 on the wrist' },
  'no-terminal': { sound: 'refuse', wrist: 'double', why: 'he asked for a terminal this agent has no tab for: the same note twice, T3 on the wrist' }
});

/** The `SoundEvent` for one of this layer's events, or null for the silent ones. `t`: `WorkbenchSim.time`. `transcript`: the wait is known only from a transcript. */
export function agentSound(kind: AgentEventKind | AgentActKind, id: string, t: number, transcript = false): SoundEvent | null {
  const cue = AGENT_CUES[kind].sound;
  if (cue === 'waiting-on') return transcript ? null : { kind: 'waiting', t, id, on: true };
  if (cue === 'waiting-off') return { kind: 'waiting', t, id, on: false };
  if (cue === 'tap') return { kind: 'tap', t, target: 'pin' };
  if (cue === 'refuse') return { kind: 'refuse', t };
  return null;
}

/* ────────────────────────── how it moves ────────────────────────── */

const DEG = Math.PI / 180;

export const AGENT_MOTION = Object.freeze({
  /** Travel along the wall: a critically damped spring on the arc still to go, this stiff (rad/s): a hop to the next slot settles in about a second... */
  omega: 6,
  /** ...and never faster than this (radians of arc a second): half the globe in a little over three seconds. */
  maxSpeed: 1,
  /** The fan's own spring: orbs slide apart when another arrives. */
  fanOmega: 14,
  /** An orb arrives and leaves by an ordered dissolve over this long. */
  showMs: 250,
  /** Once it has arrived its trail is drawn in from the far end over this long. */
  trailMs: 1200,
  /** A dash starts every this much arc from where the orb set off (about nine pixels of the wall ahead of him), and is this many picture units long. */
  dashRad: 3 * DEG,
  dashPx: 6,
  /** A gap in the clock longer than this (a scrub, a pause that jumped) is a cut: everything is put where it belongs. */
  settleMs: 250
});

const N = AGENTS_MAX;
const EVENTS = 64;
/** A spring this close to its end, and this slow, IS at its end: rest is exact. (A thousandth of a radian is a fifth of a pixel of the wall.) */
const SNAP_RAD = 1e-3;
const SNAP_PX = 0.02;

/**
 * The orbs of one report, in motion. Arrays by orb, in the report's own order (waiting first).
 * `setReport` reconciles by session id, so an orb keeps its place and its motion from one report to
 * the next; `advance` runs the fixed steps; the layer reads `at`, `fanAt`, `shown` and the rest.
 */
export class AgentsView {
  count = 0;
  /** The report as given, for `orb(i)`. */
  private report: AgentsReport | null = null;
  readonly ids: string[] = new Array<string>(N).fill('');
  /** For the picture: made when the report arrives, read every frame. */
  readonly titles: string[] = new Array<string>(N).fill('');
  readonly waits: string[] = new Array<string>(N).fill('');
  readonly paths: string[] = new Array<string>(N).fill('');
  readonly hallmark = new Uint8Array(N);
  readonly state = new Uint8Array(N);
  readonly source = new Uint8Array(N);
  readonly console = new Uint8Array(N);
  /** ms since epoch; 0 when not waiting. */
  readonly waitSince = new Float64Array(N);
  /** Simulation ms at which this window first saw the wait: the brackets close and the blink starts from it. */
  readonly waitSeen = new Float64Array(N);
  /** The slot it belongs at, or -1: it has no place and rests in the rank at `rank`. */
  readonly slot = new Int32Array(N).fill(-1);
  readonly rank = new Int16Array(N).fill(-1);
  rankCount = 0;
  /** Its turn among those at the same place, and how many they are. */
  readonly fanIndex = new Uint8Array(N);
  readonly fanCount = new Uint8Array(N);
  /** Where it is drawn, unit vectors in the body's frame: the last two steps blended. Meaningless while `slot` is -1. */
  readonly at = new Float64Array(N * 3);
  /** Its place within its fan, tile pixels (x right, y up), blended. */
  readonly fanAt = new Float64Array(N * 2);
  /** 0..1: how much of it is there (the dissolve). */
  readonly shown = new Float64Array(N);
  /** Where it set off from, where it is going, how far it has come and how far the whole way is (radians), and how much of its trail is left, 0..1. */
  readonly from = new Float64Array(N * 3);
  readonly to = new Float64Array(N * 3);
  readonly gone = new Float64Array(N);
  readonly way = new Float64Array(N);
  readonly trail = new Float64Array(N);
  readonly moving = new Uint8Array(N);
  /** How many are waiting, and which (indices, in the report's order). */
  waiting = 0;
  readonly waitOrder = new Uint8Array(N);
  /** What happened at the last `setReport`: the first `eventCount` of these. Read them, then `clearEvents`. */
  readonly events: AgentEvent[] = Array.from({ length: EVENTS }, () => ({ kind: 'moved' as AgentEventKind, id: '', index: -1 }));
  eventCount = 0;
  /** Simulation time, ms: whole steps. And the register `run` reads the frame's time from. */
  time = 0;
  readonly clock = new Float64Array(1);
  steps = 0;

  private readonly pos = new Float64Array(N * 3);
  private readonly prev = new Float64Array(N * 3);
  private readonly speed = new Float64Array(N);
  private readonly fan = new Float64Array(N * 2);
  private readonly fanPrev = new Float64Array(N * 2);
  private readonly fanV = new Float64Array(N * 2);
  private readonly fanTo = new Float64Array(N * 2);
  private readonly show = new Float64Array(N);
  private readonly showPrev = new Float64Array(N);
  private readonly showTo = new Float64Array(N);
  /** A slot it is to be cut to once it has dissolved out (-2: none): the rank and the wall are not joined by any path. */
  private readonly cutTo = new Int32Array(N).fill(-2);
  private places: PlaceIndex | null = null;
  private reduced = false;
  private started = false;
  // Scratch for `setReport`: who was where.
  private readonly was = new Int16Array(N);
  private readonly f64 = new Float64Array(N * 3);
  private readonly u8 = new Uint8Array(N);
  private readonly i32 = new Int32Array(N);
  private readonly oldIds: string[] = new Array<string>(N).fill('');

  setReducedMotion(on: boolean): void { this.reduced = on; }

  /** The orb at `index` as main reported it, or null. */
  orb(index: number): AgentOrb | null {
    return this.report && index >= 0 && index < this.count ? this.report.orbs[index] ?? null : null;
  }

  /** The index of a session's orb, or -1. Not for the frame loop. */
  indexOf(id: string): number {
    for (let i = 0; i < this.count; i++) if (this.ids[i] === id) return i;
    return -1;
  }

  /** The next waiting orb after `index` (-1 to start), round and round; -1 when none waits. For a key that steps through them. */
  nextWaiting(index: number): number {
    if (!this.waiting) return -1;
    for (let k = 0; k < this.waiting; k++) if (this.waitOrder[k]! > index) return this.waitOrder[k]!;
    return this.waitOrder[0]!;
  }

  clearEvents(): void { this.eventCount = 0; }

  private emit(kind: AgentEventKind, id: string, index: number): void {
    if (this.eventCount >= EVENTS) return;
    const e = this.events[this.eventCount++]!;
    e.kind = kind; e.id = id; e.index = index;
  }

  private permute(arr: Float64Array, stride: number): void {
    const s = this.f64;
    s.set(arr.subarray(0, N * stride));
    for (let i = 0; i < N; i++) {
      const old = i < this.count ? this.was[i]! : -1;
      for (let k = 0; k < stride; k++) arr[i * stride + k] = old >= 0 ? s[old * stride + k]! : 0;
    }
  }

  /**
   * A new report (already read: `readAgentsReport`), the map to place it on, and the simulation's
   * time. An orb the window already had keeps its motion; where its place changed it sets off. Null
   * clears everything. An event, not a frame: this may allocate.
   */
  setReport(report: AgentsReport | null, places: PlaceIndex | null, simTime: number): void {
    const before = this.count;
    for (let i = 0; i < before; i++) this.oldIds[i] = this.ids[i]!;
    const wasState = this.u8;
    wasState.set(this.state);
    const wasSlot = this.i32;
    wasSlot.set(this.slot);
    const orbs = report ? report.orbs.slice(0, N) : [];
    this.report = report;
    this.places = places;
    // Who is who: by session id.
    const taken = new Uint8Array(N);
    for (let i = 0; i < orbs.length; i++) {
      let old = -1;
      for (let j = 0; j < before; j++) if (this.oldIds[j] === orbs[i]!.id) { old = j; break; }
      this.was[i] = old;
      if (old >= 0) taken[old] = 1;
    }
    for (let j = 0; j < before; j++) {
      if (taken[j]) continue;
      if (wasState[j] === AS.waiting) this.emit('wait-ended', this.oldIds[j]!, -1);
      this.emit('left', this.oldIds[j]!, -1);
    }
    this.count = orbs.length;
    // Carry every orb's motion over to its new index.
    for (const arr of [this.pos, this.prev, this.at, this.from, this.to]) this.permute(arr, 3);
    for (const arr of [this.fan, this.fanPrev, this.fanAt, this.fanV, this.fanTo]) this.permute(arr, 2);
    for (const arr of [this.speed, this.show, this.showPrev, this.showTo, this.shown, this.gone, this.way, this.trail, this.waitSeen]) this.permute(arr, 1);
    const movingWas = new Uint8Array(this.moving);
    const cutWas = new Int32Array(this.cutTo);
    for (let i = 0; i < N; i++) { const old = i < this.count ? this.was[i]! : -1; this.moving[i] = old >= 0 ? movingWas[old]! : 0; this.cutTo[i] = old >= 0 ? cutWas[old]! : -2; }

    this.waiting = 0;
    this.rankCount = 0;
    for (let i = 0; i < this.count; i++) {
      const orb = orbs[i]!;
      const old = this.was[i]!;
      const state = stateCode(orb.state);
      this.ids[i] = orb.id;
      this.titles[i] = orbTitle(orb);
      this.paths[i] = orb.at ?? '';
      this.hallmark[i] = hallmarkIndex(orb.hallmark);
      this.state[i] = state;
      this.source[i] = sourceCode(orb.source);
      this.console[i] = orb.console === true ? 1 : 0;
      const waiting = state === AS.waiting;
      this.waits[i] = waiting && orb.wait ? clipWords(waitLine(orb.wait.kind, orb.wait.tool), 30) : '';
      this.waitSince[i] = waiting && orb.wait ? orb.wait.since : 0;
      if (waiting) this.waitOrder[this.waiting++] = i;
      const wasWaiting = old >= 0 && wasState[old] === AS.waiting;
      if (waiting && !wasWaiting) { this.waitSeen[i] = simTime; this.emit('wait-began', orb.id, i); }
      if (!waiting && wasWaiting) this.emit('wait-ended', orb.id, i);
      if (old < 0) this.emit('arrived', orb.id, i);
      else {
        if (state === AS.idle && wasState[old] === AS.working) this.emit('turn-ended', orb.id, i);
        if (state === AS.ended && wasState[old] !== AS.ended) this.emit('ended', orb.id, i);
      }
      this.place(i, places ? places.slotOf(orb.at) : -1, old < 0 ? -2 : wasSlot[old]!, orb.id);
    }
    for (let i = this.count; i < N; i++) { this.ids[i] = ''; this.titles[i] = ''; this.waits[i] = ''; this.paths[i] = ''; this.slot[i] = -1; this.rank[i] = -1; this.state[i] = 0; this.waitSince[i] = 0; }
    this.group();
    if (!this.started) { this.time = simTime; this.started = true; }
    // A window that is not being drawn runs no steps: what arrived is simply there.
    if (this.reduced) this.settle();
  }

  /** The map changed (main sent another): every orb's place is looked up again. A path that lost its slot goes to the rank. */
  setPlaces(places: PlaceIndex | null): void {
    this.places = places;
    for (let i = 0; i < this.count; i++) this.place(i, places ? places.slotOf(this.paths[i]) : -1, this.slot[i]!, this.ids[i]!);
    this.group();
    if (this.reduced) this.settle();
  }

  /** The point of the sphere slot `slot` is at, as orb `i`'s target. */
  private aim(i: number, slot: number): void {
    const p = this.places;
    if (slot < 0 || !p || slot * 3 + 2 >= p.xyz.length) return;
    const o = i * 3;
    this.to[o] = p.xyz[slot * 3]!; this.to[o + 1] = p.xyz[slot * 3 + 1]!; this.to[o + 2] = p.xyz[slot * 3 + 2]!;
  }

  /** Orb `i` belongs at `slot` (-1: the rank); it is DRAWN at `was` now (-2: it is new). */
  private place(i: number, slot: number, was: number, id: string): void {
    const o = i * 3;
    if (was === -2) {
      // New: it is simply there, and dissolves in.
      this.slot[i] = slot;
      this.aim(i, slot);
      for (let k = 0; k < 3; k++) { this.pos[o + k] = this.to[o + k]!; this.prev[o + k] = this.to[o + k]!; this.at[o + k] = this.to[o + k]!; this.from[o + k] = this.to[o + k]!; }
      this.speed[i] = 0; this.moving[i] = 0; this.trail[i] = 0; this.gone[i] = 0; this.way[i] = 0;
      this.show[i] = 0; this.showPrev[i] = 0; this.shown[i] = 0; this.showTo[i] = 1; this.cutTo[i] = -2;
      for (let k = 0; k < 2; k++) { this.fan[i * 2 + k] = 0; this.fanPrev[i * 2 + k] = 0; this.fanAt[i * 2 + k] = 0; this.fanV[i * 2 + k] = 0; }
      return;
    }
    const pending = this.cutTo[i] !== -2;
    // Where it was already headed: nothing new, nothing to do.
    this.slot[i] = was;
    if (slot === (pending ? this.cutTo[i]! : was)) return;
    // A cut that had not happened yet is forgotten: it is decided afresh from where the orb is drawn.
    if (pending) { this.cutTo[i] = -2; this.showTo[i] = 1; }
    if (slot === was) return;
    if (slot >= 0 && was >= 0) {
      // From one place on the wall to another: it sets off from where it IS (which may be mid-way), along the great circle.
      this.slot[i] = slot;
      this.aim(i, slot);
      for (let k = 0; k < 3; k++) this.from[o + k] = this.pos[o + k]!;
      const d = this.from[o]! * this.to[o]! + this.from[o + 1]! * this.to[o + 1]! + this.from[o + 2]! * this.to[o + 2]!;
      this.way[i] = Math.acos(d < -1 ? -1 : d > 1 ? 1 : d);
      this.gone[i] = 0; this.moving[i] = 1; this.trail[i] = 1;
      this.emit('moved', id, i);
      return;
    }
    // Between the wall and the rank there is no way along the wall: it dissolves out here and in there.
    this.cutTo[i] = slot;
    this.showTo[i] = 0;
    this.moving[i] = 0; this.trail[i] = 0; this.speed[i] = 0;
    this.emit('moved', id, i);
  }

  /** Who shares a place with whom, and who is in the rank: decided when a report or a map arrives, and after a cut. */
  private group(): void {
    this.rankCount = 0;
    for (let i = 0; i < this.count; i++) {
      // Where it is DRAWN decides whether it is in the rank; where it is GOING decides its company on the
      // wall, so an orb on its way already has its place in the fan it will join.
      this.rank[i] = this.slot[i]! < 0 ? this.rankCount++ : -1;
      const mine = this.cutTo[i] !== -2 ? this.cutTo[i]! : this.slot[i]!;
      if (mine < 0) { this.fanIndex[i] = 0; this.fanCount[i] = 1; this.fanTo[i * 2] = 0; this.fanTo[i * 2 + 1] = 0; continue; }
      let index = 0, count = 0;
      for (let j = 0; j < this.count; j++) {
        const theirs = this.cutTo[j] !== -2 ? this.cutTo[j]! : this.slot[j]!;
        if (theirs !== mine) continue;
        if (j < i) index++;
        count++;
      }
      this.fanIndex[i] = index; this.fanCount[i] = count;
      fanPlace(index, count, this.fanTo, i * 2);
    }
  }

  /** Everything where it belongs, at rest: a cut. */
  settle(): void {
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      if (this.cutTo[i] !== -2) {
        const slot = this.cutTo[i]!;
        this.cutTo[i] = -2;
        this.slot[i] = slot;
        this.aim(i, slot);
        this.showTo[i] = 1;
      }
      for (let k = 0; k < 3; k++) { this.pos[o + k] = this.to[o + k]!; this.prev[o + k] = this.to[o + k]!; this.at[o + k] = this.to[o + k]!; }
      this.speed[i] = 0; this.moving[i] = 0; this.trail[i] = 0; this.gone[i] = this.way[i]!;
      for (let k = 0; k < 2; k++) { this.fan[i * 2 + k] = this.fanTo[i * 2 + k]!; this.fanPrev[i * 2 + k] = this.fanTo[i * 2 + k]!; this.fanAt[i * 2 + k] = this.fanTo[i * 2 + k]!; this.fanV[i * 2 + k] = 0; }
      this.show[i] = this.showTo[i]!; this.showPrev[i] = this.showTo[i]!; this.shown[i] = this.showTo[i]!;
    }
    // After a cut that changed who is in the rank, the company is counted again.
    this.group();
    for (let i = 0; i < this.count; i++) for (let k = 0; k < 2; k++) { this.fan[i * 2 + k] = this.fanTo[i * 2 + k]!; this.fanPrev[i * 2 + k] = this.fanTo[i * 2 + k]!; this.fanAt[i * 2 + k] = this.fanTo[i * 2 + k]!; }
  }

  /** The simulation's time is now `simTime`: for a test, or a caller outside the frame loop. */
  advance(simTime: number): void {
    this.clock[0] = simTime;
    this.run();
  }

  /**
   * The frame loop's call: the simulation's time is in `clock[0]`. Runs the whole steps up to it and
   * blends the last two by the remainder. A gap too long to be a frame is a cut. Allocates nothing.
   */
  run(): void {
    const now = this.clock[0]!;
    const gap = now - this.time;
    // A clock that went back, or leapt: a cut. (Whole steps are summed in floating point, so the count can stand a
    // hair past a time it has exactly reached: a paused clock is not a clock that went back.)
    if (!(gap >= -1e-6) || gap > AGENT_MOTION.settleMs) {
      this.settle();
      this.time = now;
      return;
    }
    while (this.time + WB_STEP_MS <= now + 1e-9) { this.step(); this.time += WB_STEP_MS; this.steps++; }
    const a = (now - this.time) / WB_STEP_MS;
    const alpha = a < 0 ? 0 : a > 1 ? 1 : a;
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      if (this.prev[o] === this.pos[o] && this.prev[o + 1] === this.pos[o + 1] && this.prev[o + 2] === this.pos[o + 2]) {
        // At rest it is exactly where it is: nothing is blended, so nothing is a rounding away.
        this.at[o] = this.pos[o]!; this.at[o + 1] = this.pos[o + 1]!; this.at[o + 2] = this.pos[o + 2]!;
      } else {
        const x = this.prev[o]! + (this.pos[o]! - this.prev[o]!) * alpha, y = this.prev[o + 1]! + (this.pos[o + 1]! - this.prev[o + 1]!) * alpha, z = this.prev[o + 2]! + (this.pos[o + 2]! - this.prev[o + 2]!) * alpha;
        const l = Math.sqrt(x * x + y * y + z * z) || 1;
        this.at[o] = x / l; this.at[o + 1] = y / l; this.at[o + 2] = z / l;
      }
      this.fanAt[i * 2] = this.fanPrev[i * 2]! + (this.fan[i * 2]! - this.fanPrev[i * 2]!) * alpha;
      this.fanAt[i * 2 + 1] = this.fanPrev[i * 2 + 1]! + (this.fan[i * 2 + 1]! - this.fanPrev[i * 2 + 1]!) * alpha;
      this.shown[i] = this.showPrev[i]! + (this.show[i]! - this.showPrev[i]!) * alpha;
    }
  }

  /** One fixed step of every orb. */
  private step(): void {
    const h = WB_STEP_MS / 1000;
    const M = AGENT_MOTION;
    let regroup = false;
    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      const px = this.pos[o]!, py = this.pos[o + 1]!, pz = this.pos[o + 2]!;
      this.prev[o] = px; this.prev[o + 1] = py; this.prev[o + 2] = pz;
      if (this.moving[i]) {
        const tx = this.to[o]!, ty = this.to[o + 1]!, tz = this.to[o + 2]!;
        const dot = px * tx + py * ty + pz * tz;
        const left = Math.acos(dot < -1 ? -1 : dot > 1 ? 1 : dot);
        let v = this.speed[i]!;
        if (this.reduced || (left < SNAP_RAD && v < 0.05)) {
          // Arrived: exactly there.
          this.pos[o] = tx; this.pos[o + 1] = ty; this.pos[o + 2] = tz;
          this.speed[i] = 0; this.moving[i] = 0; this.gone[i] = this.way[i]!;
          if (this.reduced) this.trail[i] = 0;
        } else {
          // Critically damped toward no arc left, the closing speed bounded.
          v += (M.omega * M.omega * left - 2 * M.omega * v) * h;
          if (v < 0) v = 0; else if (v > M.maxSpeed) v = M.maxSpeed;
          let go = v * h;
          if (go > left) go = left;
          // Toward the target along the great circle: the unit vector across from here, in its plane.
          let ex = tx - px * dot, ey = ty - py * dot, ez = tz - pz * dot;
          const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
          if (el < 1e-9) {
            // Exactly opposite: any way round is the shortest. One is taken, the same every time.
            ex = py * 0 - pz * 1; ey = pz * 0 - px * 0; ez = px * 1 - py * 0;
            const l2 = Math.sqrt(ex * ex + ey * ey + ez * ez);
            if (l2 < 1e-9) { ex = 1; ey = 0; ez = 0; } else { ex /= l2; ey /= l2; ez /= l2; }
          } else { ex /= el; ey /= el; ez /= el; }
          const c = Math.cos(go), s = Math.sin(go);
          let nx = px * c + ex * s, ny = py * c + ey * s, nz = pz * c + ez * s;
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          this.pos[o] = nx; this.pos[o + 1] = ny; this.pos[o + 2] = nz;
          this.speed[i] = v;
          this.gone[i] = this.gone[i]! + go;
        }
      } else if (this.trail[i]! > 0) {
        // At rest with a trail behind it: drawn in from the far end.
        const t = this.trail[i]! - (h * 1000) / M.trailMs;
        this.trail[i] = t > 0 ? t : 0;
      }
      // The fan: each of its two numbers on a critically damped spring.
      for (let k = 0; k < 2; k++) {
        const f = i * 2 + k;
        const x = this.fan[f]!, to = this.fanTo[f]!;
        this.fanPrev[f] = x;
        let v = this.fanV[f]!;
        if (x === to && v === 0) continue;
        if (this.reduced) { this.fan[f] = to; this.fanV[f] = 0; continue; }
        v += (M.fanOmega * M.fanOmega * (to - x) - 2 * M.fanOmega * v) * h;
        const nx = x + v * h;
        if (Math.abs(nx - to) < SNAP_PX && Math.abs(v) < 1) { this.fan[f] = to; this.fanV[f] = 0; } else { this.fan[f] = nx; this.fanV[f] = v; }
      }
      // The dissolve, and the cut it hides.
      const was = this.show[i]!;
      this.showPrev[i] = was;
      const want = this.showTo[i]!;
      if (was !== want) {
        const d = this.reduced ? 1 : (h * 1000) / M.showMs;
        const next = want > was ? (was + d > want ? want : was + d) : was - d < want ? want : was - d;
        this.show[i] = next;
      } else if (was === 0 && this.cutTo[i] !== -2) {
        // Gone from where it was: now it is where it belongs, and comes back.
        const slot = this.cutTo[i]!;
        this.cutTo[i] = -2;
        this.slot[i] = slot;
        if (slot >= 0) {
          this.aim(i, slot);
          this.pos[o] = this.to[o]!; this.pos[o + 1] = this.to[o + 1]!; this.pos[o + 2] = this.to[o + 2]!;
          this.prev[o] = this.pos[o]!; this.prev[o + 1] = this.pos[o + 1]!; this.prev[o + 2] = this.pos[o + 2]!;
        }
        this.fan[i * 2] = this.fanTo[i * 2]!; this.fan[i * 2 + 1] = this.fanTo[i * 2 + 1]!;
        this.fanPrev[i * 2] = this.fan[i * 2]!; this.fanPrev[i * 2 + 1] = this.fan[i * 2 + 1]!;
        this.showTo[i] = 1;
        regroup = true;
      }
    }
    if (regroup) this.group();
  }

  /** Nothing is moving, dissolving or trailing: the picture of the orbs is still (a waiting mark still blinks, off the clock). */
  get atRest(): boolean {
    for (let i = 0; i < this.count; i++) {
      if (this.moving[i] || this.trail[i]! > 0 || this.show[i] !== this.showTo[i] || this.cutTo[i] !== -2) return false;
      if (this.fan[i * 2] !== this.fanTo[i * 2] || this.fan[i * 2 + 1] !== this.fanTo[i * 2 + 1]) return false;
    }
    return true;
  }
}
