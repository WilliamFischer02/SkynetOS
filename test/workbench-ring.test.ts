import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import type { HandPoseV2, HandReading } from '../packages/shared/hand-vocab.js';
import type { AgentOrb } from '../packages/shared/workbench-agents.js';
import { NO_SELECTION, WorkbenchPointer, reduceSelection, workbenchKey, type PointerSample, type WorkbenchAction, type WorkbenchKey, type WorkbenchSelection } from '../packages/shared/workbench-control.js';
import { DEED_RULES, type DeedBy, type DeedName } from '../packages/shared/workbench-deeds.js';
import { WorkbenchHands, type WorkbenchHandSample } from '../packages/shared/workbench-hands.js';
import { ATLAS_H, ATLAS_W, ICON, ICON_ROWS, bakeAtlas } from '../packages/shared/workbench-icons.js';
import {
  RING, RING_ATLAS_H, RING_ATLAS_W, RING_AT, RING_DIRECTIONS, RING_GEOM, RING_HAND, RING_HELP, RING_LABEL_X, RING_LABEL_Y, RING_OUT, RING_SECTORS, SECTOR,
  WorkbenchRing, bakeRingAtlas, orbAt, ringDeed, ringFace, ringHasWords, ringLine, ringRefusal, ringSectorOf, ringSignOrigin, ringUnit, subjectOfFile, subjectOfOrb,
  type RingOut, type RingSubject
} from '../packages/shared/workbench-ring.js';
import { RING_FLASH, RING_LIGHT, RING_MAX_INSTANCES, RING_PROGRAM } from '../src/renderer/hologram/ring-layer.js';
import { MarkWriter } from '../src/renderer/hologram/workbench-marks.js';

/*
 * The options ring (packages/shared/workbench-ring.ts): the eight directions never move; a tremor
 * does not flip the choice; a hand, the mouse and the keys each open it, choose from it and cancel
 * it; and nothing it can be made to say is a brief.
 *
 * The file names and agents below are stand-ins that exist only here.
 */

const N = RING_AT.N, NE = RING_AT.NE, E = RING_AT.E, SE = RING_AT.SE, S = RING_AT.S, SW = RING_AT.SW, W = RING_AT.W, NW = RING_AT.NW;
const FILE = 'c:/dev/stand-in/src/main.ts';
const SESSION = '11111111-1111-4111-8111-111111111111';

/** A file with everything known about it, so every sector applies. */
const FULL: RingSubject = { path: FILE, place: FILE, node: 'u1_agent', service: true, session: SESSION, console: true, glyph: 'code-web' };
/** A bare file nobody is working on and no node is bound to. */
const BARE: RingSubject = { path: FILE, place: FILE };

/* ────────────────────────── the eight never move ────────────────────────── */

describe('the eight directions always mean the same thing', () => {
  it('THE TABLE: written once, in this order, for good', () => {
    expect(RING.map((s) => [s.index, s.dir, s.deed, s.word])).toEqual([
      [0, 'N', 'open-node', 'NODE'],
      [1, 'NE', 'go-to-terminal', 'TERMINAL'],
      [2, 'E', 'open-in-editor', 'EDITOR'],
      [3, 'SE', 'filter-session', 'ONLY'],
      [4, 'S', 'lens', 'LENS'],
      [5, 'SW', 'bring', 'BRING'],
      [6, 'W', 'reveal', 'REVEAL'],
      [7, 'NW', 'start-service', 'START']
    ]);
    expect(RING.length).toBe(RING_SECTORS);
    expect([...RING_DIRECTIONS]).toEqual(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
    expect({ ...RING_AT }).toEqual({ N: 0, NE: 1, E: 2, SE: 3, S: 4, SW: 5, W: 6, NW: 7 });
  });

  it('nothing can reorder it, replace a sector or change what one means', () => {
    expect(Object.isFrozen(RING)).toBe(true);
    expect(Object.isFrozen(RING_DIRECTIONS)).toBe(true);
    for (const s of RING) expect(Object.isFrozen(s)).toBe(true);
    const table = RING as unknown as { deed: string }[];
    expect(() => { table.reverse(); }).toThrow();
    expect(() => { table[0] = table[1]!; }).toThrow();
    expect(() => { table[2]!.deed = 'brief'; }).toThrow();
    expect(() => { table.push(table[0]!); }).toThrow();
    expect(RING[2]!.deed).toBe('open-in-editor');
  });

  /** Every subject there could be: each fact present or absent, each three-state fact in each state. */
  function everySubject(): RingSubject[] {
    const out: RingSubject[] = [];
    for (const path of [undefined, FILE]) for (const dir of [false, true]) for (const missing of [false, true]) for (const place of [undefined, FILE])
      for (const node of [undefined, 'u1_agent']) for (const service of [undefined, true, false]) for (const session of [undefined, SESSION])
        for (const console of [undefined, true, false]) for (const lens of [false, true]) for (const only of [false, true]) {
          out.push({
            ...(path ? { path } : {}), ...(dir ? { dir } : {}), ...(missing ? { missing } : {}), ...(place ? { place } : {}), ...(node ? { node } : {}),
            ...(service !== undefined ? { service } : {}), ...(session ? { session } : {}), ...(console !== undefined ? { console } : {}), ...(lens ? { lens } : {}), ...(only ? { only } : {})
          });
        }
    return out;
  }

  it('whatever is selected, all eight are there, each in its place: a deed that does not apply is dimmed, never removed, never moved', () => {
    const subjects = everySubject();
    expect(subjects.length).toBeGreaterThan(2000);
    for (const subject of subjects) {
      const face = ringFace(subject);
      expect(face.state.length).toBe(RING_SECTORS);
      expect(face.why.length).toBe(RING_SECTORS);
      for (let k = 0; k < RING_SECTORS; k++) {
        const deed = ringDeed(k, subject);
        const state = face.state[k];
        // A sector yields ITS deed or nothing: never the deed of another sector.
        if (deed) expect(deed.deed).toBe(RING[k]!.deed);
        // Dimmed: nothing, and a reason in words. Otherwise its deed.
        expect(deed === null).toBe(state === SECTOR.dim);
        expect((face.live & (1 << k)) !== 0).toBe(state !== SECTOR.dim);
        expect((face.unread & (1 << k)) !== 0).toBe(state === SECTOR.unread);
        if (state === SECTOR.live) expect(face.why[k]).toBeNull(); else expect(face.why[k]).toMatch(/[A-Z]{2}/);
      }
      // The lens is the ray's own: it is never dimmed, so the ring is never eight dead sectors.
      expect(face.state[S]).toBe(SECTOR.live);
    }
  });

  it('`brief` is never on the ring: no sector, no subject and no input can produce one', () => {
    expect(RING.map((s) => s.deed)).not.toContain('brief');
    for (const subject of everySubject()) for (let k = -2; k < RING_SECTORS + 3; k++) expect(ringDeed(k, subject)?.deed).not.toBe('brief');
    // The module has no way to build one: the word appears only where it is said to be absent.
    const code = readFileSync('packages/shared/workbench-ring.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/brief/i);
    expect(code).not.toMatch(/text\s*:/);
    // Out of range, or not a whole number: nothing.
    for (const k of [-1, 8, 99, 1.5, Number.NaN]) expect(ringDeed(k, FULL)).toBeNull();
  });

  it('every sector acts on the thing selected, a hand may take any of them, and the five that reach are all there', () => {
    const deeds = RING.map((s) => s.deed);
    expect(new Set(deeds).size).toBe(RING_SECTORS);
    for (const s of RING) expect(DEED_RULES[s.deed].by, s.deed).toContain('hand');
    const reach = (Object.keys(DEED_RULES) as DeedName[]).filter((n) => DEED_RULES[n].class === 'reach');
    for (const r of reach) expect(deeds).toContain(r);
    expect(deeds.filter((d) => DEED_RULES[d].class === 'speak')).toEqual([]);
    // The view's switches that are about no one thing are not sectors.
    for (const global of ['since', 'thread', 'station', 'back']) expect(deeds).not.toContain(global);
    // With everything known, every sector names the selection (or flips its own switch).
    expect(RING.map((s) => ringDeed(s.index, FULL))).toEqual([
      { deed: 'open-node', node: 'u1_agent' }, { deed: 'go-to-terminal', session: SESSION }, { deed: 'open-in-editor', path: FILE }, { deed: 'filter-session', id: SESSION },
      { deed: 'lens', on: true }, { deed: 'bring', path: FILE }, { deed: 'reveal', path: FILE }, { deed: 'start-service', node: 'u1_agent' }
    ]);
    // The two switches flip: taking the same direction again undoes it.
    expect(ringDeed(S, { ...FULL, lens: true })).toEqual({ deed: 'lens', on: false });
    expect(ringDeed(SE, { ...FULL, only: true })).toEqual({ deed: 'filter-session', id: null });
  });

  it('the lower three, where a tired arm sinks, only change the view; what starts a process is up and across', () => {
    for (const k of [SW, S, SE]) expect(DEED_RULES[RING[k]!.deed].class).toBe('view');
    for (const k of [W, NW, N, NE, E]) expect(DEED_RULES[RING[k]!.deed].class).toBe('reach');
    expect(RING[NW]!.deed).toBe('start-service');
  });

  it('what applies: a bare file, a folder, a missing file, an agent\'s orb', () => {
    const states = (s: RingSubject): number[] => [...ringFace(s).state];
    const D = SECTOR.dim, L = SECTOR.live, U = SECTOR.unread;
    //                                      N  NE E  SE S  SW W  NW
    expect(states(FULL)).toEqual(/*    */ [L, L, L, L, L, L, L, L]);
    expect(states(BARE)).toEqual(/*    */ [D, D, L, D, L, L, L, D]);
    expect(states({ ...BARE, dir: true })).toEqual([D, D, D, D, L, L, L, D]);
    expect(states({ ...BARE, missing: true })).toEqual([D, D, D, D, L, L, D, D]);
    // An agent's orb: not a file; its terminal, its files, its place, its node.
    expect(states({ session: SESSION, console: true, place: FILE, node: 'u1_agent' })).toEqual([L, L, D, L, L, L, D, U]);
    // A node nobody has said is a service: NOT READ, drawn as not read, and takeable (main says).
    expect(states({ ...BARE, node: 's1_dev' })[NW]).toBe(U);
    expect(states({ ...BARE, node: 's1_dev', service: false })[NW]).toBe(D);
    // An agent with no tab: its files can still be shown alone; its terminal cannot be gone to.
    expect(states({ ...BARE, session: SESSION })).toEqual([D, D, L, L, L, L, L, D]);
    expect(ringFace({ ...BARE, dir: true }).why[E]).toBe('A FOLDER: AN EDITOR NEEDS A FILE');
    expect(ringFace({ ...BARE, missing: true }).why[W]).toBe('TARGET NOT FOUND');
    expect(ringFace(BARE).why[NW]).toBe('NO BOARD NODE IS BOUND TO IT');
    expect(ringFace(FULL).hub).toBeGreaterThanOrEqual(0);
    expect(ringFace(BARE).hub).toBe(-1);
  });

  it('the subject is made from the map\'s entry and the agents\' report, and from nothing else', () => {
    const orb = (over: Partial<AgentOrb>): AgentOrb => ({ id: SESSION, hallmark: 3, state: 'working', source: 'hook', at: FILE, atSince: 100, ...over });
    // The agent that is AT the file now: one with a tab before one without, waiting before working, then the newest.
    const orbs = [orb({ id: 'a', state: 'idle', console: true }), orb({ id: 'b', state: 'waiting', console: true }), orb({ id: 'c', state: 'waiting' }), orb({ id: 'd', at: 'c:/dev/stand-in/other.ts', console: true }), orb({ id: 'e', state: 'ended', console: true })];
    expect(orbAt(FILE, orbs)?.id).toBe('b');
    expect(orbAt(FILE, [orb({ id: 'a', atSince: 5, console: true }), orb({ id: 'b', atSince: 9, console: true })])?.id).toBe('b');
    expect(orbAt('c:/dev/stand-in/nobody.ts', orbs)).toBeUndefined();
    expect(orbAt(FILE, [orb({ state: 'ended' })])).toBeUndefined();

    expect(subjectOfFile({ path: FILE }, [])).toEqual({ path: FILE, place: FILE });
    expect(subjectOfFile({ path: FILE, dir: true, missing: true, nodes: ['n1', 'n2'] }, orbs, { lens: true, only: 'b', services: new Set(['n1']) }, 'folder')).toEqual({
      path: FILE, place: FILE, dir: true, missing: true, node: 'n1', service: true, session: 'b', console: true, lens: true, only: true, glyph: 'folder'
    });
    expect(subjectOfFile({ path: FILE, nodes: ['n1'] }, [], { notServices: new Set(['n1']) })).toEqual({ path: FILE, place: FILE, node: 'n1', service: false });
    // A filter on somebody else's session is not "only this one".
    expect(subjectOfFile({ path: FILE }, orbs, { only: 'zzz' }).only).toBeUndefined();
    // An orb: its session, where it sits, its node. Never a path: an agent is not a file.
    expect(subjectOfOrb(orb({ console: true, node: 'u1_agent' }), { only: SESSION })).toEqual({ session: SESSION, console: true, place: FILE, node: 'u1_agent', only: true });
    expect(subjectOfOrb(orb({ at: undefined }))).toEqual({ session: SESSION });
  });
});

/* ────────────────────────── the signs ────────────────────────── */

describe('the signs are the file language\'s own material', () => {
  it('seven rows of seven, one bit, no two alike, and none of the six new ones is an icon the file language already has', () => {
    const key = (rows: readonly string[]): string => rows.join('\n');
    const mine = new Set<string>();
    const theirs = new Map(Object.entries(ICON_ROWS).map(([name, rows]) => [key(rows), name]));
    for (const s of RING) {
      expect(s.sign.length, s.word).toBe(ICON);
      for (const row of s.sign) expect(row, s.word).toMatch(/^[#.]{7}$/);
      expect(key(s.sign).split('#').length - 1, s.word).toBeGreaterThanOrEqual(5);
      expect(mine.has(key(s.sign)), s.word).toBe(false);
      mine.add(key(s.sign));
    }
    // The same thing gets the same sign: a terminal is the shell, Explorer is the folder. The rest are new.
    expect(theirs.get(key(RING[NE]!.sign))).toBe('code-shell');
    expect(theirs.get(key(RING[W]!.sign))).toBe('folder');
    for (const k of [N, E, SE, S, SW, NW]) expect(theirs.get(key(RING[k]!.sign)), RING[k]!.word).toBeUndefined();
  });

  it('the words fit, are upper case and are all different', () => {
    for (const s of RING) { expect(s.word).toMatch(/^[A-Z]{3,8}$/); expect(s.does.length).toBeGreaterThan(10); }
    expect(new Set(RING.map((s) => s.word)).size).toBe(RING_SECTORS);
  });

  it('the atlas is the file language\'s atlas, untouched, with one more row that holds the eight', () => {
    const base = bakeAtlas();
    const atlas = bakeRingAtlas();
    expect([RING_ATLAS_W, RING_ATLAS_H]).toEqual([ATLAS_W, ATLAS_H + 8]);
    expect(atlas.length).toBe(RING_ATLAS_W * RING_ATLAS_H);
    expect([...atlas.subarray(0, base.length)]).toEqual([...base]);
    for (const s of RING) {
      const [x0, y0] = ringSignOrigin(s.index);
      expect(y0).toBe(ATLAS_H);
      for (let y = 0; y < ICON; y++) for (let x = 0; x < ICON; x++) expect(atlas[(y0 + y) * RING_ATLAS_W + x0 + x], `${s.word} ${x},${y}`).toBe(s.sign[y]![x] === '#' ? 255 : 0);
      // A clear pixel between it and the next.
      for (let y = 0; y < 8; y++) expect(atlas[(y0 + y) * RING_ATLAS_W + x0 + 7]).toBe(0);
    }
    for (const v of atlas) expect(v === 0 || v === 255).toBe(true);
  });
});

/* ────────────────────────── the compass ────────────────────────── */

describe('a direction is a sector', () => {
  it('north is up and 0, and they run clockwise; the edges are halfway between', () => {
    const at = (deg: number): number => ringSectorOf(Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180));
    expect([0, 45, 90, 135, 180, 225, 270, 315].map(at)).toEqual([N, NE, E, SE, S, SW, W, NW]);
    expect(ringSectorOf(0, 1)).toBe(N);
    expect(ringSectorOf(1, 0)).toBe(E);
    expect(ringSectorOf(0, -1)).toBe(S);
    expect(ringSectorOf(-1, 0)).toBe(W);
    expect(at(22)).toBe(N); expect(at(23)).toBe(NE);
    expect(at(-22)).toBe(N); expect(at(-23)).toBe(NW);
    expect(at(179)).toBe(S); expect(at(181)).toBe(S); expect(at(-179)).toBe(S);
    // Any length.
    expect(ringSectorOf(0.0004, 0.0004)).toBe(NE);
    expect(ringSectorOf(-5000, -5000)).toBe(SW);
  });
});

/* ────────────────────────── a bench: the ring wired as the window wires it ────────────────────────── */

const READINGS: Record<HandPoseV2, Omit<HandReading, 'pose'>> = {
  open: { confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: 0.05, middle: 0.05, ring: 0.06, little: 0.07 }, pointing: null },
  other: { confidence: 0.5, aperture2: 0.25, apertureSource: '3d', together: 0.14, curl: { index: 0.6, middle: 0.6, ring: 0.6, little: 0.6 }, pointing: null },
  relaxed: { confidence: 0.6, aperture2: 0.4, apertureSource: '3d', together: 0.15, curl: { index: 0.45, middle: 0.45, ring: 0.45, little: 0.45 }, pointing: null },
  point2: { confidence: 0.8, aperture2: 0.6, apertureSource: '3d', together: 0.12, curl: { index: 0.03, middle: 0.03, ring: 0.95, little: 0.95 }, pointing: [0, 0, -1] },
  pinch2: { confidence: 0.8, aperture2: 0.07, apertureSource: '3d', together: 0.1, curl: { index: 0.2, middle: 0.22, ring: 0.08, little: 0.08 }, pointing: null },
  fist: { confidence: 0.8, aperture2: 0.34, apertureSource: '3d', together: 0.09, curl: { index: 1, middle: 1, ring: 1, little: 1 }, pointing: null }
};

const FRAME = 1000 / 60;
/** The canvas in CSS pixels, and the picture rendered at half of it each way: a 1080 display at the default fraction. */
const CANVAS = { width: 1920, height: 1080 };
const PICTURE = { width: 960, height: 540 };

/**
 * The ring with everything round it that the window has: the real selection reducer, the real hands'
 * mapping, the real pointer and the real keys. This IS the wiring asked of the integrators:
 *
 *   every action:  ring.action(action, by) first; if it is not the ring's, the reducer, then ring.follow
 *   a hand sample: the hands' own actions (as above), then ring.hand(sample)
 *   the mouse:     the right button's context action (as above), then ring.press; ring.move; ring.letGo
 *   a key:         ring.key first; if it is not the ring's, workbenchKey (as above)
 *   a take or a cancel: the ring is closed through the reducer, like any other close
 */
class Bench {
  readonly ring = new WorkbenchRing();
  readonly hands = new WorkbenchHands();
  readonly pointer = new WorkbenchPointer();
  selection: WorkbenchSelection = NO_SELECTION;
  /** What the ray is on, as the window would have found it. */
  under: string | null = 'a';
  /** Every take, refusal and cancel, in order. */
  readonly outs: RingOut[] = [];
  /** What `select` did when it was NOT the ring's. */
  selects = 0;
  private rayX = 0;
  private rayY = 0;
  private seq = 0;
  t = 1000;
  frame: 'desk' | 'camera' = 'desk';

  constructor(subject: RingSubject = FULL, picture = PICTURE) {
    this.ring.setFace(ringFace(subject));
    this.ring.setPicture(picture.width, picture.height);
  }

  private settle(out: RingOut, t: number): RingOut {
    if (out === RING_OUT.take || out === RING_OUT.refuse || out === RING_OUT.cancel) this.outs.push(out);
    if (out === RING_OUT.take || out === RING_OUT.cancel) {
      this.selection = reduceSelection(this.selection, { kind: 'context', open: false, t }, this.under);
      this.ring.follow(this.selection, 'key', t, this.rayX, this.rayY);
    }
    return out;
  }

  act(action: WorkbenchAction, by: DeedBy): RingOut {
    if (action.kind === 'point' && action.on !== false) { this.rayX = action.x; this.rayY = action.y; }
    const out = this.ring.action(action, by);
    if (out !== RING_OUT.none) return this.settle(out, action.t);
    if (action.kind === 'select') this.selects++;
    this.selection = reduceSelection(this.selection, action, this.under);
    this.ring.follow(this.selection, by, action.t, this.rayX, this.rayY);
    return out;
  }

  /* a hand */

  sample(pose: HandPoseV2 | null, x = 0, y = 0, id = 1): WorkbenchHandSample {
    const r = pose ? READINGS[pose] : null;
    // The camera faces him: his right is its -x, and its y runs down; its box is 0.6 m out.
    const palm: [number, number, number] = this.frame === 'camera' ? [-x, -y, 0.6] : [x, y, 0];
    return {
      t: this.t, seq: this.seq++, frame: this.frame, presence: pose !== null, pipelineMs: 2,
      hands: pose && r ? [{ id, side: 'right', palm, normal: [0, 0, -1], conf: 0.95, reading: { pose, ...r, curl: { ...r.curl } } }] : []
    };
  }

  hand(pose: HandPoseV2 | null, x = 0, y = 0, id = 1): RingOut {
    const sample = this.sample(pose, x, y, id);
    for (const a of this.hands.step(sample)) this.act(a, 'hand');
    const out = this.settle(this.ring.hand(sample), sample.t);
    this.t += FRAME;
    return out;
  }

  /** `ms` of one pose at one place. Returns the last answer that was a take, a refusal or a cancel, else the last. */
  hold(pose: HandPoseV2 | null, ms: number, x = 0, y = 0): RingOut {
    let last: RingOut = RING_OUT.none;
    for (let at = 0; at < ms; at += FRAME) { const out = this.hand(pose, x, y); if (out > RING_OUT.used || last <= RING_OUT.used) last = out; }
    return last;
  }

  /** A fist carried from one place to another in `ms`. */
  carry(x0: number, y0: number, x1: number, y1: number, ms: number): void {
    const steps = Math.max(1, Math.round(ms / FRAME));
    for (let i = 1; i <= steps; i++) this.hand('fist', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
  }

  /** An open hand offered, then a fist held still: the ring opens, held by the fist. */
  fistOpens(x = 0, y = 0): void {
    this.hold('open', 400, x, y);
    this.hold('fist', 600, x, y);
  }

  /* the mouse */

  at(x: number, y: number): PointerSample { this.t += 1; return { x, y, width: CANVAS.width, height: CANVAS.height, t: this.t }; }

  rightDown(x: number, y: number): RingOut {
    const p = this.at(x, y);
    for (const a of this.pointer.context(p)) this.act(a, 'mouse');
    return this.settle(this.ring.press(p), p.t);
  }
  rightMove(x: number, y: number): RingOut {
    const p = this.at(x, y);
    const out = this.ring.move(p);
    // The ray moves with the pointer whoever holds the ring.
    for (const a of this.pointer.move(p)) this.act(a, 'mouse');
    return out;
  }
  rightUp(x: number, y: number): RingOut { const p = this.at(x, y); return this.settle(this.ring.letGo(p), p.t); }
  hover(x: number, y: number): void { for (const a of this.pointer.move(this.at(x, y))) this.act(a, 'mouse'); }
  click(x: number, y: number): RingOut {
    let out: RingOut = RING_OUT.none;
    for (const a of this.pointer.press(this.at(x, y))) this.act(a, 'mouse');
    for (const a of this.pointer.release(this.at(x, y))) { const o = this.act(a, 'mouse'); if (o > out) out = o; }
    return out;
  }

  /* keys */

  key(key: string, code?: string): RingOut {
    this.t += 1;
    const e: WorkbenchKey = code ? { key, code } : { key };
    const out = this.ring.key(e, this.t);
    if (out !== RING_OUT.none) return this.settle(out, this.t);
    const action = workbenchKey(e, { active: true, typing: false, ring: this.ring.isOpen }, this.t);
    if (action) this.act(action, 'key');
    return out;
  }
}

/* ────────────────────────── a hand ────────────────────────── */

describe('a hand: the held fist opens it, moving toward a direction and opening the hand chooses', () => {
  it('opens through the hands\' own mapping (a fist, held), and the fist that opened it is holding it', () => {
    const b = new Bench();
    b.hold('open', 400);
    expect(b.ring.isOpen).toBe(false);
    b.hold('fist', 300);
    // Not yet: the dwell has not run.
    expect(b.ring.isOpen).toBe(false);
    b.hold('fist', 300);
    expect(b.selection).toEqual({ hover: 'a', selected: 'a', context: true });
    expect(b.ring.mode).toBe('held');
    expect(b.ring.by).toBe('hand');
    expect(b.ring.aimed).toBe(-1);
    expect(b.ring.opens).toBe(1);
    expect(b.outs).toEqual([]);
  });

  it('with nothing under the ray and nothing selected, a fist opens nothing', () => {
    const b = new Bench();
    b.under = null;
    b.fistOpens();
    expect(b.ring.isOpen).toBe(false);
    expect(b.selection.context).toBe(false);
  });

  it('each of the eight directions, taken: the fist moves 5 cm that way, waits, and the hand opens', () => {
    for (const s of RING) {
      const b = new Bench();
      b.fistOpens();
      const dx = Math.sin((s.index * Math.PI) / 4) * 0.05, dy = Math.cos((s.index * Math.PI) / 4) * 0.05;
      b.carry(0, 0, dx, dy, 250);
      b.hold('fist', 200, dx, dy);
      expect(b.ring.aimed, s.dir).toBe(s.index);
      expect(b.outs).toEqual([]);
      // The hand opens: a frame or two of nothing in particular, then open.
      b.hand('other', dx, dy);
      const out = b.hold('open', 150, dx, dy);
      expect(out, s.dir).toBe(RING_OUT.take);
      expect(b.ring.taken).toBe(s.index);
      expect(b.ring.takenBy).toBe('hand');
      expect(b.outs).toEqual([RING_OUT.take]);
      // Taken once, and the ring has closed, through the reducer like any other close.
      expect(b.ring.isOpen).toBe(false);
      expect(b.selection.context).toBe(false);
      expect(b.selection.selected).toBe('a');
      expect(ringDeed(b.ring.taken, FULL)?.deed).toBe(s.deed);
      b.hold('open', 500, dx, dy);
      expect(b.ring.takes).toBe(1);
    }
  });

  it('back to the centre cancels: out to a sector, back to the middle, and the opening hand takes nothing', () => {
    const b = new Bench();
    b.fistOpens();
    b.carry(0, 0, 0.055, 0, 250);
    b.hold('fist', 150, 0.055, 0);
    expect(b.ring.aimed).toBe(E);
    b.carry(0.055, 0, 0.005, 0.004, 250);
    b.hold('fist', 150, 0.005, 0.004);
    expect(b.ring.aimed).toBe(-1);
    expect(b.hold('open', 200, 0.005, 0.004)).toBe(RING_OUT.cancel);
    expect(b.outs).toEqual([RING_OUT.cancel]);
    expect(b.ring.isOpen).toBe(false);
    expect(b.selection.context).toBe(false);
    expect(b.ring.takes).toBe(0);
    expect(b.ring.cancels).toBe(1);
  });

  it('opened in the middle without ever leaving it: nothing is taken, and the ring stays open as a held fist always left it', () => {
    const b = new Bench();
    b.fistOpens();
    b.hold('open', 300);
    expect(b.outs).toEqual([]);
    expect(b.ring.mode).toBe('latched');
    expect(b.selection.context).toBe(true);
    // A second held fist is the same question asked again: it closes (the reducer's rule, unchanged).
    b.hold('fist', 600);
    expect(b.ring.isOpen).toBe(false);
    expect(b.ring.takes).toBe(0);
  });

  it('ONLY A HAND THAT OPENS TAKES: slack, some other shape, lost, another hand, or still moving, and nothing is taken', () => {
    const aimedEast = (): Bench => {
      const b = new Bench();
      b.fistOpens();
      b.carry(0, 0, 0.05, 0, 250);
      b.hold('fist', 200, 0.05, 0);
      expect(b.ring.aimed).toBe(E);
      return b;
    };
    // It goes slack and stays slack.
    let b = aimedEast();
    b.hold('relaxed', 800, 0.05, 0);
    expect(b.outs).toEqual([]);
    expect(b.ring.aimed).toBe(-1);
    expect(b.ring.mode).not.toBe('held');
    // The fist becomes two fingers pointing, or two fingers on the thumb: not an opening.
    for (const pose of ['point2', 'pinch2', 'other'] as const) {
      b = aimedEast();
      b.hold(pose, 800, 0.05, 0);
      expect(b.outs, pose).toEqual([]);
      expect(b.ring.takes).toBe(0);
    }
    // The hand is lost: nobody for long enough, and the hold is dropped.
    b = aimedEast();
    b.hold(null, 100);
    expect(b.ring.mode).toBe('held');
    b.hold(null, 400);
    expect(b.outs).toEqual([]);
    expect(b.ring.takes).toBe(0);
    // And a hand that comes back open afterwards is a hand pointing, not a choice.
    b.hold('open', 500, 0.05, 0);
    expect(b.ring.takes).toBe(0);
    // Another hand, somewhere else, opens: it is not the hand that was holding.
    b = aimedEast();
    for (let i = 0; i < 20; i++) b.hand('open', -0.2, 0.1, 7);
    expect(b.ring.takes).toBe(0);
    // Still on its way: the fist flies out and opens while it is moving fast.
    b = new Bench();
    b.fistOpens();
    for (let i = 1; i <= 6; i++) b.hand('fist', i * 0.02, 0);
    for (let i = 7; i <= 14; i++) b.hand('open', i * 0.02, 0);
    expect(b.outs).toEqual([]);
    expect(b.ring.takes).toBe(0);
    // Arrived this instant: the aim has not been held, so opening at once takes nothing.
    b = new Bench();
    b.fistOpens();
    b.carry(0, 0, 0.05, 0, 60);
    b.hold('open', 200, 0.05, 0);
    expect(b.ring.takes).toBe(0);
    expect(b.outs).toEqual([]);
  });

  it('one frame of another name is the classifier\'s edge, not an opening: the hold goes on', () => {
    const b = new Bench();
    b.fistOpens();
    b.carry(0, 0, 0, 0.05, 250);
    b.hold('fist', 150, 0, 0.05);
    for (const blip of ['other', 'open', 'relaxed'] as const) {
      b.hand(blip, 0, 0.05);
      b.hold('fist', 200, 0, 0.05);
      expect(b.ring.mode, blip).toBe('held');
      expect(b.ring.aimed, blip).toBe(N);
      expect(b.outs).toEqual([]);
    }
    expect(b.hold('open', 200, 0, 0.05)).toBe(RING_OUT.take);
    expect(b.ring.taken).toBe(N);
  });

  it('a dimmed sector is refused in its place: the ring stays, and says why', () => {
    const b = new Bench(BARE);
    b.fistOpens();
    // North is NODE, and no node is bound to a bare file.
    b.carry(0, 0, 0, 0.05, 250);
    b.hold('fist', 200, 0, 0.05);
    expect(b.ring.aimed).toBe(N);
    expect(b.hold('open', 200, 0, 0.05)).toBe(RING_OUT.refuse);
    expect(b.outs).toEqual([RING_OUT.refuse]);
    expect(b.ring.refused).toBe(N);
    expect(b.ring.refusals).toBe(1);
    expect(b.ring.takes).toBe(0);
    expect(b.ring.isOpen).toBe(true);
    expect(b.selection.context).toBe(true);
    expect(ringRefusal(N, ringFace(BARE))).toBe('NODE DOES NOT APPLY HERE — NO BOARD NODE IS BOUND TO IT');
    expect(ringDeed(N, BARE)).toBeNull();
  });

  it('before any calibration the camera\'s frame is read too: his right is its -x, and its y runs down', () => {
    const b = new Bench();
    b.frame = 'camera';
    b.fistOpens();
    expect(b.ring.mode).toBe('held');
    // `carry` is given the VIEWER's directions; the bench hands the camera its own.
    b.carry(0, 0, 0.036, 0.036, 250);
    b.hold('fist', 200, 0.036, 0.036);
    expect(b.ring.aimed).toBe(NE);
    expect(b.hold('open', 200, 0.036, 0.036)).toBe(RING_OUT.take);
    expect(b.ring.taken).toBe(NE);
  });
});

/* ────────────────────────── a tremor does not flip the choice ────────────────────────── */

describe('a dead zone and hysteresis: a tremor does not flip the choice', () => {
  /** A repeatable shake: a few frequencies a hand has, inside `amp` each way. */
  const shake = (i: number, amp: number, phase = 0): number => amp * (0.6 * Math.sin(i * 1.3 + phase) + 0.3 * Math.sin(i * 2.9 + phase * 2) + 0.1 * Math.sin(i * 7.1 + phase));

  it('a fist that trembles where it is aims at nothing, however long it is held', () => {
    const b = new Bench();
    b.fistOpens();
    for (let i = 0; i < 600; i++) {
      b.hand('fist', shake(i, 0.012), shake(i, 0.012, 1.7));
      expect(b.ring.aimed).toBe(-1);
    }
    // And up to just short of the circle: still nothing.
    for (let i = 0; i < 300; i++) { b.hand('fist', 0.034 + shake(i, 0.003), shake(i, 0.003, 2)); expect(b.ring.aimed).toBe(-1); }
    expect(b.ring.pull[2]).toBeGreaterThan(0.6);
    expect(b.ring.pull[2]).toBeLessThan(1);
  });

  it('a fist trembling ON the circle aims once and stays aimed: in and out of 4 cm is not on and off', () => {
    const b = new Bench();
    b.fistOpens();
    b.carry(0, 0, 0.04, 0, 300);
    let changes = 0, was = b.ring.aimed;
    for (let i = 0; i < 900; i++) {
      // 4 cm, give or take 8 mm: crossing the circle both ways, never near the smaller one.
      b.hand('fist', 0.04 + shake(i, 0.008), shake(i, 0.004, 1));
      if (b.ring.aimed !== was) { changes++; was = b.ring.aimed; }
    }
    expect(b.ring.aimed).toBe(E);
    expect(changes).toBeLessThanOrEqual(1);
  });

  it('a fist trembling on the EDGE between two sectors stays on the one it took', () => {
    for (const edge of [22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5]) {
      const b = new Bench();
      b.fistOpens();
      const place = (deg: number, r: number): [number, number] => [Math.sin((deg * Math.PI) / 180) * r, Math.cos((deg * Math.PI) / 180) * r];
      const [x0, y0] = place(edge, 0.055);
      b.carry(0, 0, x0, y0, 300);
      b.hold('fist', 100, x0, y0);
      const took = b.ring.aimed;
      expect(took, String(edge)).toBeGreaterThanOrEqual(0);
      let changes = 0;
      for (let i = 0; i < 900; i++) {
        // Nine degrees either side of the edge: well into both sectors, in turn.
        const [x, y] = place(edge + shake(i, 9), 0.055 + shake(i, 0.004, 3));
        b.hand('fist', x, y);
        if (b.ring.aimed !== took) changes++;
      }
      expect(changes, String(edge)).toBe(0);
      // Carried on, well past the edge and the margin, it does move.
      const other = (ringSectorOf(...place(edge - 1, 1)) === took) ? edge + 22.5 : edge - 22.5;
      const [x1, y1] = place(other, 0.055);
      b.carry(x0, y0, x1, y1, 200);
      b.hold('fist', 100, x1, y1);
      expect(b.ring.aimed).not.toBe(took);
      expect(b.ring.aimed).toBe(ringSectorOf(x1, y1));
    }
  });

  it('the numbers: 4 cm to aim, back inside 2.5 cm to let go of it, twelve degrees past an edge to move on', () => {
    expect(RING_HAND.chooseM).toBe(0.04);
    expect(RING_HAND.centreM).toBe(0.025);
    expect(RING_HAND.centreM).toBeLessThan(RING_HAND.chooseM);
    expect(RING_GEOM.centreU).toBeLessThan(RING_GEOM.chooseU);
    expect(RING_GEOM.stickDeg).toBeGreaterThanOrEqual(8);
    expect(22.5 + RING_GEOM.stickDeg).toBeLessThan(45);
    const b = new Bench();
    b.fistOpens();
    b.carry(0, 0, 0.039, 0, 400);
    b.hold('fist', 200, 0.039, 0);
    expect(b.ring.aimed).toBe(-1);
    b.carry(0.039, 0, 0.042, 0, 100);
    b.hold('fist', 200, 0.042, 0);
    expect(b.ring.aimed).toBe(E);
    // Back to 2.7 cm: still aimed. Inside 2.5: not.
    b.carry(0.042, 0, 0.027, 0, 200);
    b.hold('fist', 200, 0.027, 0);
    expect(b.ring.aimed).toBe(E);
    b.carry(0.027, 0, 0.022, 0, 100);
    b.hold('fist', 200, 0.022, 0);
    expect(b.ring.aimed).toBe(-1);
    // And from inside the circle, swinging to another direction aims nothing until the circle is crossed again.
    b.carry(0.022, 0, 0.05, 0, 200);
    b.carry(0.05, 0, 0.03, 0, 100);
    b.carry(0.03, 0, 0, 0.03, 200);
    b.hold('fist', 100, 0, 0.03);
    expect(b.ring.aimed).toBe(-1);
    b.carry(0, 0.03, 0, 0.05, 100);
    b.hold('fist', 100, 0, 0.05);
    expect(b.ring.aimed).toBe(N);
  });

  it('the mouse: the same dead zone and the same hold, in the picture\'s own pixels', () => {
    const b = new Bench();
    b.rightDown(960, 540);
    expect(b.ring.mode).toBe('held');
    // One ring pixel is two CSS pixels here: 12 ring pixels to aim is 24, 7 to let go is 14.
    for (let i = 0; i < 300; i++) { b.rightMove(960 + shake(i, 9), 540 + shake(i, 9, 1)); expect(b.ring.aimed).toBe(-1); }
    b.rightMove(960 + 23, 540);
    expect(b.ring.aimed).toBe(-1);
    b.rightMove(960 + 25, 540);
    expect(b.ring.aimed).toBe(E);
    let flips = 0;
    for (let i = 0; i < 300; i++) { b.rightMove(960 + 24 + shake(i, 6), 540 + shake(i, 6, 2)); if (b.ring.aimed !== E) flips++; }
    expect(flips).toBe(0);
    b.rightMove(960 + 16, 540);
    expect(b.ring.aimed).toBe(E);
    b.rightMove(960 + 12, 540);
    expect(b.ring.aimed).toBe(-1);
    // On an edge (NE | E is 67.5 degrees from north): no flip.
    b.rightMove(960 + 40, 540);
    for (let i = 0; i < 300; i++) {
      const a = ((67.5 + shake(i, 9)) * Math.PI) / 180;
      b.rightMove(960 + Math.sin(a) * 40, 540 - Math.cos(a) * 40);
      if (b.ring.aimed !== E) flips++;
    }
    expect(flips).toBe(0);
  });
});

/* ────────────────────────── the mouse ────────────────────────── */

describe('the mouse: right button, move, let go', () => {
  it('opens on what the ray is on, takes the direction it was moved in, and closes', () => {
    for (const s of RING) {
      const b = new Bench();
      expect(b.rightDown(700, 400)).toBe(RING_OUT.used);
      expect(b.selection).toEqual({ hover: 'a', selected: 'a', context: true });
      expect(b.ring.mode).toBe('held');
      expect(b.ring.by).toBe('mouse');
      const dx = Math.sin((s.index * Math.PI) / 4) * 40, dy = -Math.cos((s.index * Math.PI) / 4) * 40;
      b.rightMove(700 + dx * 0.5, 400 + dy * 0.5);
      b.rightMove(700 + dx, 400 + dy);
      expect(b.ring.aimed, s.dir).toBe(s.index);
      expect(b.rightUp(700 + dx, 400 + dy)).toBe(RING_OUT.take);
      expect(b.ring.taken).toBe(s.index);
      expect(b.ring.takenBy).toBe('mouse');
      expect(b.ring.isOpen).toBe(false);
      expect(b.selection.context).toBe(false);
    }
  });

  it('back to the centre cancels; a press that never left the middle is a plain right click, and leaves it open', () => {
    const b = new Bench();
    b.rightDown(700, 400);
    b.rightMove(760, 400);
    expect(b.ring.aimed).toBe(E);
    b.rightMove(704, 402);
    expect(b.rightUp(704, 402)).toBe(RING_OUT.cancel);
    expect(b.outs).toEqual([RING_OUT.cancel]);
    expect(b.ring.isOpen).toBe(false);
    expect(b.selection.context).toBe(false);

    const c = new Bench();
    c.rightDown(700, 400);
    expect(c.rightUp(701, 400)).toBe(RING_OUT.used);
    expect(c.outs).toEqual([]);
    expect(c.ring.mode).toBe('latched');
    expect(c.selection.context).toBe(true);
  });

  it('left open, it is pointed at and clicked: the ray aims by where it is on the drawn ring, and a click takes', () => {
    const b = new Bench();
    b.rightDown(700, 400);
    b.rightUp(700, 400);
    // The ring is drawn round where the ray was: (700, 400) of 1920 x 1080 is (350, 340) of the 960 x 540 picture, y up.
    expect([b.ring.cx, b.ring.cy]).toEqual([350, 340]);
    // Its signs are 24 ring pixels out: 48 CSS pixels here.
    b.hover(700, 400 - 48);
    expect(b.ring.aimed).toBe(N);
    b.hover(700 - 34, 400 + 34);
    expect(b.ring.aimed).toBe(SW);
    b.hover(700 + 48, 400);
    expect(b.ring.aimed).toBe(E);
    expect(b.click(700 + 48, 400)).toBe(RING_OUT.take);
    expect(b.ring.taken).toBe(E);
    expect(b.ring.takenBy).toBe('mouse');
    // The click was the ring's: it selected nothing.
    expect(b.selects).toBe(0);
    expect(b.selection.selected).toBe('a');
    expect(b.ring.isOpen).toBe(false);
  });

  it('a click beyond the ring is not the ring\'s: it does what a click always did, and takes nothing', () => {
    const b = new Bench();
    b.rightDown(700, 400);
    b.rightUp(700, 400);
    // 41 ring pixels is as far as the ring reaches: 82 CSS pixels. Past it, nothing is aimed.
    b.hover(700 + 120, 400);
    expect(b.ring.aimed).toBe(-1);
    b.under = 'b';
    expect(b.click(700 + 300, 400 + 200)).toBe(RING_OUT.none);
    expect(b.selects).toBe(1);
    expect(b.ring.takes).toBe(0);
    // The reducer's own rule: selecting something else closes the ring.
    expect(b.selection).toEqual({ hover: 'b', selected: 'b', context: false });
    expect(b.ring.isOpen).toBe(false);
    // And in the middle, inside the dotted circle: nothing aimed, a click is a click.
    const c = new Bench();
    c.rightDown(700, 400);
    c.rightUp(700, 400);
    c.hover(700 + 10, 400 + 6);
    expect(c.ring.aimed).toBe(-1);
    expect(c.click(700 + 10, 400 + 6)).toBe(RING_OUT.none);
    expect(c.ring.takes).toBe(0);
  });

  it('a press taken away (the window lost the pointer) takes nothing', () => {
    const b = new Bench();
    b.rightDown(700, 400);
    b.rightMove(760, 400);
    expect(b.ring.aimed).toBe(E);
    expect(b.ring.drop()).toBe(RING_OUT.used);
    expect(b.ring.aimed).toBe(-1);
    expect(b.ring.mode).toBe('latched');
    expect(b.ring.takes).toBe(0);
  });

  it('a dimmed sector, let go on: refused, and the ring stays', () => {
    const b = new Bench(BARE);
    b.rightDown(700, 400);
    b.rightMove(700 - 30, 400 - 30);
    expect(b.ring.aimed).toBe(NW);
    expect(b.rightUp(700 - 30, 400 - 30)).toBe(RING_OUT.refuse);
    expect(b.ring.refused).toBe(NW);
    expect(b.ring.isOpen).toBe(true);
    expect(b.ring.takes).toBe(0);
  });
});

/* ────────────────────────── keys ────────────────────────── */

describe('keys: C or Menu, then arrows and Enter, or 1 to 8; Esc', () => {
  it('C opens it on what is selected, and until it is open the ring takes no key', () => {
    const b = new Bench();
    for (const k of ['ArrowUp', 'Enter', '3', 'Escape']) expect(b.ring.key({ key: k }, 1)).toBe(RING_OUT.none);
    b.key('c');
    expect(b.ring.mode).toBe('latched');
    expect(b.ring.by).toBe('key');
    expect(b.selection.context).toBe(true);
    const m = new Bench();
    m.key('ContextMenu');
    expect(m.ring.isOpen).toBe(true);
  });

  it('the arrows are a stick with memory: one is a side, two make a diagonal, back through the middle is nothing', () => {
    const b = new Bench();
    b.key('C');
    expect(b.key('ArrowUp')).toBe(RING_OUT.used);
    expect(b.ring.aimed).toBe(N);
    b.key('ArrowRight');
    expect(b.ring.aimed).toBe(NE);
    b.key('ArrowDown');
    expect(b.ring.aimed).toBe(E);
    b.key('ArrowDown');
    expect(b.ring.aimed).toBe(SE);
    b.key('ArrowLeft');
    expect(b.ring.aimed).toBe(S);
    b.key('ArrowLeft');
    expect(b.ring.aimed).toBe(SW);
    b.key('ArrowUp');
    expect(b.ring.aimed).toBe(W);
    b.key('ArrowUp');
    expect(b.ring.aimed).toBe(NW);
    // It does not run past its end.
    b.key('ArrowUp');
    expect(b.ring.aimed).toBe(NW);
    b.key('ArrowRight'); b.key('ArrowDown');
    expect(b.ring.aimed).toBe(-1);
    // The globe did not turn, and nothing was selected, for any of that.
    expect(b.selects).toBe(0);
    expect(b.ring.isOpen).toBe(true);
  });

  it('Enter takes what is aimed, and with nothing aimed does nothing at all', () => {
    const b = new Bench();
    b.key('c');
    expect(b.key('Enter')).toBe(RING_OUT.used);
    expect(b.outs).toEqual([]);
    expect(b.selects).toBe(0);
    b.key('ArrowDown'); b.key('ArrowRight');
    expect(b.key('Enter')).toBe(RING_OUT.take);
    expect(b.ring.taken).toBe(SE);
    expect(b.ring.takenBy).toBe('key');
    expect(b.ring.isOpen).toBe(false);
    expect(b.selection.context).toBe(false);
  });

  it('1 to 8 take at once, clockwise from the top; the numpad\'s eight by where they sit', () => {
    for (let d = 1; d <= 8; d++) {
      const b = new Bench();
      b.key('c');
      expect(b.key(String(d))).toBe(RING_OUT.take);
      expect(b.ring.taken).toBe(d - 1);
      expect(b.ring.takenBy).toBe('key');
    }
    for (const [digit, at] of [['8', N], ['9', NE], ['6', E], ['3', SE], ['2', S], ['1', SW], ['4', W], ['7', NW]] as const) {
      const b = new Bench();
      b.key('c');
      expect(b.key(digit, `Numpad${digit}`), digit).toBe(RING_OUT.take);
      expect(b.ring.taken).toBe(at);
    }
    // The numpad's 5 is the middle; the row's 9 and 0 are nobody's.
    const b = new Bench();
    b.key('c'); b.key('ArrowUp');
    expect(b.key('5', 'Numpad5')).toBe(RING_OUT.used);
    expect(b.ring.aimed).toBe(-1);
    expect(b.ring.key({ key: '9' }, 5)).toBe(RING_OUT.none);
    expect(b.ring.key({ key: '0' }, 5)).toBe(RING_OUT.none);
    expect(b.ring.key({ key: '3', ctrl: true }, 5)).toBe(RING_OUT.none);
    expect(b.ring.takes).toBe(0);
  });

  it('Esc closes it without a choice, and so does C again', () => {
    for (const k of ['Escape', 'c', 'C', 'ContextMenu']) {
      const b = new Bench();
      b.key('c'); b.key('ArrowUp');
      expect(b.key(k), k).toBe(RING_OUT.cancel);
      expect(b.outs).toEqual([RING_OUT.cancel]);
      expect(b.ring.isOpen).toBe(false);
      // (No pointer has moved: the ray is the middle of the view, and nothing was ever hovered.)
      expect(b.selection).toEqual({ hover: null, selected: 'a', context: false });
      expect(b.ring.takes).toBe(0);
    }
  });

  it('a dimmed sector by its number, or by Enter: refused, and the ring stays', () => {
    const b = new Bench(BARE);
    b.key('c');
    expect(b.key('1')).toBe(RING_OUT.refuse);
    expect(b.ring.refused).toBe(N);
    expect(b.ring.isOpen).toBe(true);
    b.key('ArrowUp'); b.key('ArrowLeft');
    expect(b.ring.aimed).toBe(NW);
    expect(b.key('Enter')).toBe(RING_OUT.refuse);
    expect(b.ring.refused).toBe(NW);
    expect(b.outs).toEqual([RING_OUT.refuse, RING_OUT.refuse]);
    expect(b.ring.takes).toBe(0);
    // A live one is still there to take.
    expect(b.key('5')).toBe(RING_OUT.take);
    expect(b.ring.taken).toBe(S);
  });

  it('what the arrows aimed is theirs: the ray leaving does not undo it; the ray coming onto the ring takes over', () => {
    const b = new Bench();
    b.key('c');
    b.key('ArrowUp');
    b.act({ kind: 'point', on: false, t: b.t }, 'mouse');
    expect(b.ring.aimed).toBe(N);
    // The ray far from the ring, and in its middle: still the arrows'.
    b.act({ kind: 'point', x: 0.9, y: -0.9, t: b.t }, 'mouse');
    expect(b.ring.aimed).toBe(N);
    b.act({ kind: 'point', x: 0.005, y: 0.004, t: b.t }, 'mouse');
    expect(b.ring.aimed).toBe(N);
    // The ray onto a sector: its.
    b.act({ kind: 'point', x: 24 / 480, y: 0, t: b.t }, 'mouse');
    expect(b.ring.aimed).toBe(E);
    b.act({ kind: 'point', on: false, t: b.t }, 'mouse');
    expect(b.ring.aimed).toBe(-1);
  });

  it('the Workbench\'s own keys know the ring is open: Escape closes IT, and its keys turn and select nothing', () => {
    const open = { active: true, typing: false, ring: true };
    expect(workbenchKey({ key: 'Escape' }, open, 9)).toEqual({ kind: 'context', open: false, t: 9 });
    for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', '1', '4', '8']) expect(workbenchKey({ key: k }, open, 9), k).toBeNull();
    // What is not the ring's is as it was.
    expect(workbenchKey({ key: 'F11' }, open, 9)).toEqual({ kind: 'leave', t: 9 });
    expect(workbenchKey({ key: '+' }, open, 9)).toMatchObject({ kind: 'expand' });
    expect(workbenchKey({ key: 'c' }, open, 9)).toEqual({ kind: 'context', t: 9 });
    // And with no ring, every key is exactly as it was.
    const shut = { active: true, typing: false };
    expect(workbenchKey({ key: 'Escape' }, shut, 9)).toEqual({ kind: 'leave', t: 9 });
    expect(workbenchKey({ key: 'Enter' }, shut, 9)).toEqual({ kind: 'select', t: 9 });
    expect(workbenchKey({ key: 'ArrowUp' }, { ...shut, ring: false }, 9)).toMatchObject({ kind: 'rotate', phase: 'nudge' });
    // A caret in a text box still owns its keys.
    expect(workbenchKey({ key: 'Escape' }, { active: true, typing: true, ring: true }, 9)).toEqual({ kind: 'leave', t: 9 });
  });
});

/* ────────────────────────── opening and closing follow the selection ────────────────────────── */

describe('the selection decides whether it is open; the ring follows', () => {
  it('opens where the ray was, moves when it is asked for on another thing, closes when the selection says so', () => {
    const b = new Bench();
    b.act({ kind: 'point', x: 0.25, y: -0.5, t: 1 }, 'mouse');
    b.act({ kind: 'context', open: true, t: 2 }, 'mouse');
    expect(b.ring.isOpen).toBe(true);
    expect([b.ring.x, b.ring.y]).toEqual([0.25, -0.5]);
    expect([b.ring.cx, b.ring.cy]).toEqual([600, 135]);
    expect(b.ring.opens).toBe(1);
    // Asked for on another thing: it is another ring, at the new place.
    b.under = 'b';
    b.act({ kind: 'point', x: -0.5, y: 0.5, t: 3 }, 'mouse');
    b.act({ kind: 'context', open: true, t: 4 }, 'mouse');
    expect(b.ring.opens).toBe(2);
    expect(b.selection.selected).toBe('b');
    expect([b.ring.cx, b.ring.cy]).toEqual([240, 405]);
    // Leaving the globe closes it.
    b.act({ kind: 'leave', t: 5 }, 'key');
    expect(b.ring.isOpen).toBe(false);
    expect(b.outs).toEqual([]);
    // Nothing selected and nothing under the ray: there is nothing to open it on.
    const c = new Bench();
    c.under = null;
    c.key('c');
    expect(c.ring.isOpen).toBe(false);
  });

  it('near an edge the whole ring is still on the picture: its middle is moved in, and the directions are unchanged', () => {
    for (const [x, y] of [[-1, -1], [1, 1], [-1, 1], [1, -1], [0.99, 0], [0, -0.99]] as const) {
      const b = new Bench();
      b.act({ kind: 'point', x, y, t: 1 }, 'mouse');
      b.act({ kind: 'context', open: true, t: 2 }, 'mouse');
      const k = b.ring.unit;
      expect(k).toBe(1);
      expect(b.ring.cx).toBeGreaterThanOrEqual(RING_LABEL_X * k);
      expect(b.ring.cx).toBeLessThanOrEqual(PICTURE.width - RING_LABEL_X * k);
      expect(b.ring.cy).toBeGreaterThanOrEqual(RING_LABEL_Y * k);
      expect(b.ring.cy).toBeLessThanOrEqual(PICTURE.height - RING_LABEL_Y * k);
      // East of the drawn middle is still east.
      b.act({ kind: 'point', x: ((b.ring.cx + 24) / PICTURE.width) * 2 - 1, y: (b.ring.cy / PICTURE.height) * 2 - 1, t: 3 }, 'mouse');
      expect(b.ring.aimed).toBe(E);
    }
  });

  it('what the open ring covers is a rectangle anyone else can keep clear of; closed, it covers nothing', () => {
    const b = new Bench();
    const rect = new Int32Array(4);
    expect(b.ring.rectInto(rect)).toBe(false);
    b.act({ kind: 'point', x: 0, y: 0, t: 1 }, 'mouse');
    b.act({ kind: 'context', open: true, t: 2 }, 'mouse');
    expect(b.ring.rectInto(rect)).toBe(true);
    // Round its middle, by the words' reach each way; whole pixels; on the picture.
    expect([...rect]).toEqual([480 - RING_LABEL_X, 270 - RING_LABEL_Y, 2 * RING_LABEL_X + 1, 2 * RING_LABEL_Y + 1]);
    expect(rect[0]! >= 0 && rect[1]! >= 0 && rect[0]! + rect[2]! <= PICTURE.width + 1 && rect[1]! + rect[3]! <= PICTURE.height + 1).toBe(true);
    // Too small for the words: the plate alone.
    const small = new Bench(FULL, { width: 180, height: 180 });
    small.key('c');
    expect(small.ring.rectInto(rect)).toBe(true);
    expect(rect[2]).toBe(2 * (RING_GEOM.plate + 2) + 1);
    small.key('Escape');
    expect(small.ring.rectInto(rect)).toBe(false);
  });

  it('the ring\'s pixel is whole, and the words are left off a picture too small for them', () => {
    expect(ringUnit(960, 540)).toBe(1);
    expect(ringUnit(1920, 1080)).toBe(2);
    expect(ringUnit(360, 640)).toBe(1);
    expect(ringUnit(180, 180)).toBe(1);
    expect(ringUnit(3840, 2160)).toBe(4);
    expect(ringUnit(9000, 9000)).toBe(4);
    expect(ringHasWords(960, 540)).toBe(true);
    expect(ringHasWords(360, 640)).toBe(true);
    expect(ringHasWords(180, 180)).toBe(false);
    // On the smallest canvas the Workbench allows (360 a side, 180 rendered) the bare ring still fits.
    const b = new Bench(FULL, { width: 180, height: 180 });
    b.act({ kind: 'point', x: 1, y: 1, t: 1 }, 'mouse');
    b.act({ kind: 'context', open: true, t: 2 }, 'mouse');
    expect(b.ring.cx + RING_GEOM.plate).toBeLessThan(180);
    expect(b.ring.cy + RING_GEOM.plate).toBeLessThan(180);
    // A picture that changes size under an open ring keeps it on the picture.
    b.ring.setPicture(960, 540);
    expect(b.ring.cx).toBe(960 - RING_LABEL_X);
  });

  it('main\'s own refusal of a deed the ring took is noted for the drawing, and changes nothing else', () => {
    const b = new Bench();
    b.key('c');
    b.key('3');
    expect(b.ring.isOpen).toBe(false);
    b.ring.noteRefused(E);
    expect(b.ring.refused).toBe(E);
    expect(b.ring.refusals).toBe(1);
    expect(b.ring.isOpen).toBe(false);
    for (const bad of [-1, 8, 2.5, Number.NaN]) b.ring.noteRefused(bad);
    expect(b.ring.refusals).toBe(1);
  });
});

/* ────────────────────────── the words ────────────────────────── */

describe('what is said', () => {
  it('one line while it is open: how to choose; what is aimed and what it does; or why it cannot', () => {
    const ring = new WorkbenchRing();
    expect(ringLine(ring, ringFace(BARE))).toBeNull();
    expect(ringLine({ mode: 'latched', aimed: -1 }, ringFace(BARE))).toContain('MOVE TOWARD ONE AND LET GO');
    expect(ringLine({ mode: 'held', aimed: E }, ringFace(BARE))).toBe('EDITOR · OPEN THE FILE IN THE EDITOR');
    expect(ringLine({ mode: 'held', aimed: N }, ringFace(BARE))).toBe('NODE DOES NOT APPLY — NO BOARD NODE IS BOUND TO IT');
    expect(ringLine({ mode: 'latched', aimed: NW }, ringFace({ ...BARE, node: 's1_dev' }))).toBe('START · START THE SERVICE ITS NODE DECLARES — NOT KNOWN TO BE A SERVICE: MAIN WILL SAY');
    expect(ringRefusal(99, ringFace(BARE))).toBe('THAT IS NOT ONE OF THE EIGHT');
  });

  it('the help names all three ways', () => {
    expect(new Set(RING_HELP.map((h) => h.how))).toEqual(new Set(['KEYS', 'MOUSE', 'HANDS']));
    for (const h of RING_HELP) { expect(h.what).toBe(h.what.toUpperCase()); expect(h.does.length).toBeGreaterThan(20); }
    const all = RING_HELP.map((h) => `${h.what} ${h.does}`).join(' ');
    expect(all).not.toMatch(/pinch|peace/i);
  });
});

/* ────────────────────────── house rules ────────────────────────── */

describe('house rules', () => {
  it('reads no clock and starts no timer: every decision is made from the timestamps it is given', () => {
    const src = readFileSync('packages/shared/workbench-ring.ts', 'utf8');
    expect(src).not.toMatch(/Date\.now|performance\.now|setTimeout|setInterval|requestAnimationFrame/);
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const banned of ['window.', 'document.', 'ipc', 'require(', 'async ', 'await ', 'Promise', 'fetch(']) expect(code, banned).not.toContain(banned);
  });

  it('the same inputs give the same ring, whatever clock they were stamped on', () => {
    const run = (offset: number): string => {
      const b = new Bench();
      b.t = offset;
      b.fistOpens();
      b.carry(0, 0, 0.03, 0.04, 250);
      b.hold('fist', 200, 0.03, 0.04);
      const aimed = b.ring.aimed;
      const out = b.hold('open', 200, 0.03, 0.04);
      return `${aimed} ${out} ${b.ring.taken} ${b.ring.takes}`;
    };
    expect(run(0)).toBe(run(987_654_321));
    expect(run(0)).toBe(`${NE} ${RING_OUT.take} ${NE} 1`);
  });

  /** A batch of this many inputs may move the heap by no more than this: three bytes an input. One boxed fraction an input would be four times it. */
  const BATCH = 20_000;
  const QUIET = 64 * 1024;

  /**
   * The heap's move over a batch of the same work, once the work has SETTLED: the middle one of three
   * batches that each stayed under `QUIET`, or, if it never does, the smallest move seen.
   *
   * Why not simply the median of a few batches, as test/workbench-motion.test.ts has it: until the
   * optimising compiler has the hot path, every step of the arithmetic puts a fraction in a box, and
   * that compiler works on another thread, in its own time (on a busy machine: seen here, three to
   * five batches late). That is the compiler's cost, not the ring's. So each batch that is not yet
   * quiet is followed by a moment for it. Code that allocates on every input never has a quiet batch
   * at all, however long it is given: one boxed fraction an input is 240,000 bytes a batch.
   */
  async function settled(body: (i: number) => void): Promise<number> {
    const quiet: number[] = [];
    let least = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < 60 && quiet.length < 3; attempt++) {
      const before = getHeapStatistics().used_heap_size;
      for (let i = 0; i < BATCH; i++) body(i);
      const moved = Math.abs(getHeapStatistics().used_heap_size - before);
      if (moved < least) least = moved;
      if (moved < QUIET) quiet.push(moved);
      else await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return quiet.length >= 3 ? quiet.sort((a, b) => a - b)[1]! : Math.max(least, QUIET);
  }

  it('its inputs allocate nothing: a fist held and carried, the ray over an open ring, the mouse with the button down', async () => {
    // A fist holding the ring, carried round and round: the same sample objects, so only the ring's own work is counted.
    const held = new Bench();
    held.fistOpens();
    expect(held.ring.mode).toBe('held');
    const samples = Array.from({ length: 240 }, (_, i) => held.sample('fist', Math.sin(i / 38) * 0.06, Math.cos(i / 38) * 0.06));
    // The samples' clock in whole milliseconds, kept in an array: a fraction kept in a closure, or stored into an object, is itself put in a box.
    const clock = new Int32Array([Math.ceil(held.t)]);
    const fist = await settled((i) => { const s = samples[i % samples.length]!; s.t = clock[0]!; clock[0] = clock[0]! + 17; held.ring.hand(s); });
    expect(held.ring.mode).toBe('held');
    expect(fist).toBeLessThan(QUIET);

    // The ray over a latched ring.
    const latched = new Bench();
    latched.key('c');
    const points: WorkbenchAction[] = Array.from({ length: 240 }, (_, i) => ({ kind: 'point', x: Math.sin(i / 38) * 0.06, y: Math.cos(i / 38) * 0.1, t: i }));
    const ray = await settled((i) => { latched.ring.action(points[i % points.length]!, 'mouse'); });
    expect(latched.ring.isOpen).toBe(true);
    expect(ray).toBeLessThan(QUIET);

    // The mouse with the right button down.
    const mouse = new Bench();
    mouse.rightDown(700, 400);
    const moves: PointerSample[] = Array.from({ length: 240 }, (_, i) => ({ x: 700 + Math.sin(i / 38) * 60, y: 400 + Math.cos(i / 38) * 60, width: 1920, height: 1080, t: i }));
    const drag = await settled((i) => { mouse.ring.move(moves[i % moves.length]!); });
    expect(mouse.ring.mode).toBe('held');
    expect(drag).toBeLessThan(QUIET);

    // A closed ring handed everything: it returns at once.
    const closed = new WorkbenchRing();
    const none = await settled((i) => { closed.hand(samples[i % samples.length]!); closed.action(points[i % points.length]!, 'hand'); closed.setPicture(960, 540); });
    expect(none).toBeLessThan(QUIET);
  });

  it('and the measure can tell: the same fist, with one fraction put in a box for each sample, never settles', async () => {
    const held = new Bench();
    held.fistOpens();
    const samples = Array.from({ length: 240 }, (_, i) => held.sample('fist', Math.sin(i / 38) * 0.06, Math.cos(i / 38) * 0.06));
    const clock = new Int32Array([Math.ceil(held.t)]);
    // One small object kept a sample: what a single boxed number costs, and a little more.
    const kept: { v: number }[] = new Array<{ v: number }>(64);
    const boxed = await settled((i) => { const s = samples[i % samples.length]!; s.t = clock[0]!; clock[0] = clock[0]! + 17; kept[i & 63] = { v: i + 0.5 }; held.ring.hand(s); });
    expect(boxed).toBeGreaterThanOrEqual(QUIET);
  }, 20_000);
});

/* ────────────────────────── the drawing's source, held to the rule ────────────────────────── */

describe('the ring is drawn as light, in whole pixels, and reaches nothing', () => {
  const src = readFileSync('src/renderer/hologram/ring-layer.ts', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it('it draws into the intensity pass and reaches nothing but the ring it is handed', () => {
    for (const banned of ['window.skynet', 'ipcRenderer', 'fetch(', 'localStorage', 'readPixels', 'getContext(', 'Date.now', 'performance.now', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'addEventListener']) expect(code, banned).not.toContain(banned);
    const imports = src.split('\n').filter((line) => /^import /.test(line));
    for (const line of imports) expect(line, line).toMatch(/from '(@shared\/workbench-(icons|ring)\.js|\.\/gl\.js)'/);
  });

  it('no filter, no smoothing, no colour: texels are fetched whole, and what comes out is an amount of light', () => {
    expect(code).toContain('texelFetch(uAtlas');
    for (const banned of ['texture(', 'smoothstep', 'mix(', 'fwidth', 'dFdx', 'LINEAR', 'generateMipmap', 'gl.LINES', 'lineWidth']) expect(code, banned).not.toContain(banned);
    expect(code.match(/gl\.NEAREST/g)?.length).toBe(2);
    // Every output is (light, light, light, how much of what is behind is put out): never a colour.
    const outs = [...code.matchAll(/\bo = vec4\(([^;]+)\);/g)].map((m) => m[1]!.replace(/\s/g, ''));
    expect(outs.length).toBe(3);
    for (const o of outs) expect(o).toMatch(/^(i,i,i|light,light,light),/);
    // The ring's own pixels are decided from whole coordinates.
    expect(code).toContain('vec2 d = floor((gl_FragCoord.xy - uCentre) / uUnit);');
    // The blend is put back as the intensity pass has it.
    expect(code.indexOf('gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);')).toBeLessThan(code.indexOf('gl.blendFunc(gl.ONE, gl.ONE);'));
  });

  it('the frame makes nothing: one array of instances from construction, whole numbers into every call', () => {
    const body = code.slice(code.indexOf('update(ring: WorkbenchRing'), code.indexOf('destroy(): void'));
    expect(body.length).toBeGreaterThan(2000);
    for (const banned of ['new ', '=>', '`', '[...', '.map(', '.filter(', '.push(', '.slice(', 'Object.', 'JSON.', '.toString', '.toFixed']) expect(body, banned).not.toContain(banned);
    // No array is made by a destructuring either.
    expect(body).not.toMatch(/const \[|let \[/);
    expect(code).toContain('private readonly data = new Float32Array(RING_MAX_INSTANCES * INSTANCE_FLOATS);');
    expect(code).toContain('gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.n);');
    // No fraction is handed to a GL call one at a time (each is put in a box on the way: measured, 12 bytes): arrays only.
    expect(code).not.toMatch(/gl\.uniform[1-4]f\(/);
    expect(code.match(/gl\.uniform[1-4]fv\(/g)?.length).toBe(7);
    // Nor to the layer: it is handed the ring and the simulation, and reads their numbers where they are kept.
    expect(code).toContain('update(ring: WorkbenchRing, clock: RingClock, reduced: boolean): void');
    expect(code).toContain('draw(width: number, height: number): boolean');
  });

  it('it blinks on the simulation\'s clock, in steps of a twelfth of a second, and a blink is a steady mark with reduced motion', () => {
    expect(code).toContain('const STEP_MS = 1000 / 12;');
    expect(code).toContain('this.tick = Math.floor(clock.time / STEP_MS);');
    expect(code).toContain('const blinkOn = this.reduced || ((this.tick - this.flashFrom) & 1) === 0;');
    expect({ ...RING_FLASH }).toEqual({ taken: 5, refused: 6 });
    // Every rectangle the ring could ever draw at once fits the one array.
    const most = 1 + 2 + RING_SECTORS * (1 + 1 + 4 + 1 + 1) + RING.reduce((n, s) => n + s.word.length, 0);
    expect(most).toBeLessThanOrEqual(RING_MAX_INSTANCES);
    for (const name of RING_PROGRAM.uniforms) expect(RING_PROGRAM.fragment + RING_PROGRAM.vertex).toContain(name);
    for (const name of RING_PROGRAM.attribs) expect(RING_PROGRAM.vertex).toContain(name);
    for (const light of Object.values(RING_LIGHT)) { expect(light).toBeGreaterThan(0); expect(light).toBeLessThanOrEqual(1.3); }
    // Dimmed is dimmer than live, in every mark that has both.
    expect(RING_LIGHT.signDim).toBeLessThan(RING_LIGHT.sign);
    expect(RING_LIGHT.arcDim).toBeLessThan(RING_LIGHT.arc);
    expect(RING_LIGHT.wordDim).toBeLessThan(RING_LIGHT.word);
  });

  it('with the ring\'s own layer wired, the old eight arcs round the pin are not drawn under it; without, they are as they were', () => {
    const m = new MarkWriter();
    m.context(10, 20, 1, 1);
    expect(m.n).toBeGreaterThan(0);
    m.reset();
    m.ringLayer = true;
    m.context(10, 20, 1, 1);
    expect(m.n).toBe(0);
    // Nothing else of the marks is touched by it.
    m.ring(10, 20, 3, 1);
    expect(m.vertices).toBe(48);
  });
});
