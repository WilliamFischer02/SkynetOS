import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandPoseV2, HandReading } from '../packages/shared/hand-vocab.js';
import type { HoloItem, HoloScene } from '../packages/shared/holo-scene.js';
import { cameraPose, createPose, sphereHit, worldToLatLon } from '../packages/shared/workbench-camera.js';
import { WB_CONTROL, WORKBENCH_HANDS, WORKBENCH_KEYS, createPick, pickAt, pickRay, type PickIndex } from '../packages/shared/workbench-control.js';
import { Director, createSceneFeed, feedScene, summonFile } from '../packages/shared/workbench-director.js';
import type { WorkbenchHand, WorkbenchHandSample } from '../packages/shared/workbench-hands.js';
import {
  WORKBENCH_DEFAULT_SOUND, WORKBENCH_DEFAULT_SOUND_LEVEL, WORKBENCH_SOUND_MODES, checkWorkbenchSound, insideAfter, nextSoundMode, readWorkbenchRequest, readWorkbenchSettings,
  savedWorkbenchSound, workbenchHasHands, workbenchRequestLaysOut
} from '../packages/shared/workbench-layout.js';
import { M } from '../packages/shared/workbench-motion.js';
import { GONE, ORBIT_COUNT, ORBIT_MS, OrbitRing, SAT, type OrbitFile } from '../packages/shared/workbench-orbits.js';
import { SlotIndex, SlotTable, WORLD_SLOTS, readWorldSnapshot, slotGraph, snapshotOf } from '../packages/shared/workbench-slots.js';
import { SOUND_MODES, WB_SOUND, createSoundQuantities, readSoundSettings, type SoundEvent, type SoundQuantities } from '../packages/shared/workbench-sound.js';
import { WorkbenchController, type CardSource, type SoundPort } from '../src/renderer/hologram/workbench.js';
import { HANDS_LINE, KEYS_LINE, helpRows, mapLine, soundLine } from '../src/renderer/hologram/workbench-words.js';

/**
 * WHERE THE LAYERS MEET (docs/14-WORKBENCH.md; 2026-11-30). The world, the orbit and presence were
 * built apart and each has its own tests. These hold what is only true of them TOGETHER:
 *
 *   - what the ray is on is found once, without reading 4,096 files, and is the answer reading them
 *     all would give; a card takes the ray before the wall does;
 *   - choosing a file brings its card up through the ring's own machinery;
 *   - the marks are written in three layers, and which layer a mark is in is who may cover it;
 *   - the map main sends is taken whole or refused whole, in words;
 *   - the sound hears what the controller measured, once a frame, and is told of a tap once;
 *   - hands follow the globe, not the window's size; the second hand is measured;
 *   - the words a person reads name the vocabulary there is, not the one there was;
 *   - and no name on the globe is one somebody made up.
 */

const DEG = Math.PI / 180;
const FRAME = 1000 / 60;

/** A stream of numbers that is the same every run. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

function unit(rand: () => number): Float64Array {
  const y = rand() * 2 - 1, a = rand() * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - y * y));
  return new Float64Array([r * Math.sin(a), y, r * Math.cos(a)]);
}

/** The answer reading every slot gives: the taken slot nearest `dir` within reach, the later of two equally near. */
function byReadingAll(g: ReturnType<typeof slotGraph>, taken: Int32Array, dir: Float64Array, cos: number): number {
  let best = cos, found = -1;
  for (let s = 0; s < g.n; s++) {
    if (taken[s]! < 0) continue;
    const d = g.xyz[s * 3]! * dir[0]! + g.xyz[s * 3 + 1]! * dir[1]! + g.xyz[s * 3 + 2]! * dir[2]!;
    if (d >= best) { best = d; found = s; }
  }
  return found;
}

describe('what the ray is on is found without reading the globe', () => {
  const g = slotGraph(WORLD_SLOTS);
  const cos = Math.cos(WB_CONTROL.pickDeg * DEG);

  it('the lattice answers as reading all 4,096 would: a full globe, a sparse one, an empty one', () => {
    const rand = lcg(7);
    for (const [name, share] of [['full', 1], ['half', 0.5], ['sparse', 0.04], ['empty', 0]] as const) {
      const taken = new Int32Array(g.n).fill(-1);
      for (let s = 0; s < g.n; s++) if (rand() < share) taken[s] = s;
      const index = new SlotIndex(g, cos);
      let asked = 0, found = 0;
      for (let n = 0; n < 4000; n++) {
        // Half of the rays wander from the last one (as a hand does), half jump anywhere (as a click does).
        const dir = unit(rand);
        const want = byReadingAll(g, taken, dir, cos);
        expect(index.nearest(dir, taken), `${name}, ray ${n}`).toBe(want);
        asked++;
        if (want >= 0) found++;
      }
      expect(asked).toBe(4000);
      if (share === 1) expect(found).toBe(4000);
      if (share === 0) expect(found).toBe(0);
    }
  });

  it('it looks at a few dozen slots, not at thousands: the cost does not grow with the globe', () => {
    const taken = new Int32Array(g.n).fill(0);
    const index = new SlotIndex(g, cos);
    const rand = lcg(11);
    const dirs = Array.from({ length: 2000 }, () => unit(rand));
    for (const d of dirs) index.nearest(d, taken);
    const a = performance.now();
    for (let k = 0; k < 20; k++) for (const d of dirs) index.nearest(d, taken);
    const each = (performance.now() - a) / (20 * dirs.length);
    const b = performance.now();
    for (let k = 0; k < 2; k++) for (const d of dirs) byReadingAll(g, taken, d, cos);
    const all = (performance.now() - b) / (2 * dirs.length);
    // Random jumps are its WORST case (a walk across the globe each time); it is still several times cheaper than reading all.
    expect(each).toBeLessThan(all / 3);
  });

  it('pickRay is sphereHit and worldToLatLon, ray for ray, inside and outside', () => {
    const rand = lcg(3);
    const world = new Float64Array(3), ll = new Float64Array(2);
    for (const [enter, radius] of [[1, 1], [1, 2.2], [0, 1], [0.7, 1]] as const) {
      const pose = cameraPose(enter, radius, 16 / 9, createPose());
      for (let n = 0; n < 400; n++) {
        const q = [rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() - 0.5];
        const l = Math.hypot(...q);
        for (let i = 0; i < 4; i++) q[i] = q[i]! / l;
        const x = rand() * 2 - 1, y = rand() * 2 - 1;
        const out = pickRay(pose, q, 0, [], [x, y], createPick(), 15, null);
        const hit = sphereHit(pose, x, y, world);
        expect(out.hit).toBe(hit);
        if (!hit) continue;
        worldToLatLon(q, 0, pose.mirror, world[0]!, world[1]!, world[2]!, ll);
        expect(out.lat).toBeCloseTo(ll[0]!, 8);
        // A longitude at a pole means nothing; elsewhere it is the same.
        if (Math.abs(ll[0]!) < 89) expect(Math.abs(((out.lon - ll[1]! + 540) % 360) - 180)).toBeLessThan(1e-7);
      }
    }
  });

  it('through the controller\'s pick: the indexed answer is the listed one for every ray of a view', () => {
    const items: HoloItem[] = [];
    const taken = new Int32Array(g.n).fill(-1);
    const slotOf: number[] = [];
    const rand = lcg(19);
    for (let s = 0; s < g.n; s++) {
      if (rand() < 0.7) { taken[s] = items.length; slotOf.push(s); items.push({ id: `slot-${s}`, path: `slot-${s}`, name: `slot-${s}`, kind: 'code', lat: g.lat[s]!, lon: g.lon[s]!, priority: 0, lastSeen: 0 }); }
    }
    const lattice = new SlotIndex(g, cos);
    const index: PickIndex = { nearest: (dir) => { const s = lattice.nearest(dir, taken); return s >= 0 ? taken[s]! : -1; } };
    const pose = cameraPose(1, 1, 16 / 9, createPose());
    const a = createPick(), b = createPick();
    let on = 0;
    for (let n = 0; n < 1500; n++) {
      const x = rand() * 2 - 1, y = rand() * 2 - 1;
      pickAt(pose, [0, 0.3, 0, 0.954], 0, items, x, y, a);
      pickAt(pose, [0, 0.3, 0, 0.954], 0, items, x, y, b, 15, index);
      // The lattice stores single precision and the list was read back from it in degrees: the two may differ only where two files are equally near to within that.
      if (a.index !== b.index) {
        const da = a.index >= 0 ? items[a.index]! : null, db = b.index >= 0 ? items[b.index]! : null;
        const ang = (i: HoloItem | null): number => (i ? Math.acos(Math.min(1, Math.sin(a.lat * DEG) * Math.sin(i.lat * DEG) + Math.cos(a.lat * DEG) * Math.cos(i.lat * DEG) * Math.cos((i.lon - a.lon) * DEG))) / DEG : WB_CONTROL.pickDeg);
        expect(Math.abs(ang(da) - ang(db)), `ray ${n}`).toBeLessThan(1e-3);
      }
      if (a.index >= 0) on++;
    }
    expect(on).toBeGreaterThan(1000);
  });
});

/* ────────────────────────── the controller, with the layers it is told about ────────────────────────── */

const item = (n: number, lat: number, lon: number, extra: Partial<HoloItem> = {}): HoloItem => ({ id: `c:/dev/p/wall-${n}.ts`, path: `c:/dev/p/wall-${n}.ts`, name: `wall-${n}.ts`, kind: 'code', lat, lon, priority: 1, lastSeen: 1_700_000_000_000, ...extra });

/** A controller inside the globe, the wall's middle (under the middle of the view) at lat 0, lon 180. */
function inside(items: HoloItem[], cards: CardSource | null = null, sound: SoundPort | null = null): { wb: WorkbenchController; frame: () => void; t: () => number } {
  const wb = new WorkbenchController();
  wb.cards = cards;
  wb.sound = sound;
  wb.setCanvas(1920, 1080);
  wb.setLayout(true, 2);
  wb.setHandsSource('live');
  let now = 1000;
  const frame = (): void => { now += FRAME; wb.step(FRAME, 16 / 9, now); wb.resolve([0, 0, 0, 1], items); };
  expect(wb.enter(now)).toEqual({ ok: true });
  for (let i = 0; i < 240; i++) frame();
  expect(wb.readout().rest).toBe('inside');
  return { wb, frame, t: () => now };
}

/** A fake of the orbit layer, as the controller sees it: one card, where the test says the ray finds it. */
function fakeCards(card: HoloItem, on: { body: number }): CardSource {
  return {
    cardAt: () => on.body,
    cardItem: (b) => (b === on.body && b >= 0 ? card : null),
    cardCentre: (_b, out) => { out[0] = 0.25; out[1] = 0.1; },
    hasCard: (id) => id === card.id
  };
}

/** A fake of the sound: it records every call and plays nothing. */
function fakeSound(): SoundPort & { frames: SoundQuantities[]; events: SoundEvent[] } {
  const frames: SoundQuantities[] = [];
  const events: SoundEvent[] = [];
  return {
    input: createSoundQuantities(), frames, events,
    quantities(q) { frames.push({ ...q }); },
    event(e) { events.push(e as SoundEvent); }
  };
}

describe('a card takes the ray before the wall, and is chosen like anything else', () => {
  // Inside, the middle of the view is the wall's far side: the body's -z, which is latitude 0, longitude 180.
  const wall = [item(0, 0, 180), item(1, 30, 150)];
  const card = item(99, -40, 20, { id: 'c:/dev/p/in-orbit.ts', name: 'in-orbit.ts', path: 'c:/dev/p/in-orbit.ts' });

  it('with no card under it the ray is on the wall', () => {
    const on = { body: -1 };
    const { wb, frame } = inside(wall, fakeCards(card, on));
    wb.act({ kind: 'point', on: false, t: 0 });
    frame();
    const ro = wb.readout();
    expect(ro.hover?.id).toBe(wall[0]!.id);
    expect(ro.card).toBe(false);
    expect(wb.wallIndex).toBe(0);
    expect(wb.hoverCard).toBe(-1);
  });

  it('with a card under it the ray is on the card: the wall behind it is not hovered, and select chooses the card\'s file', () => {
    const on = { body: 3 };
    const { wb, frame } = inside(wall, fakeCards(card, on));
    frame();
    const ro = wb.readout();
    expect(ro.hover?.id).toBe(card.id);
    expect(ro.card).toBe(true);
    expect(wb.hoverCard).toBe(3);
    expect(wb.wallIndex).toBe(-1);
    wb.act({ kind: 'select', t: 0 });
    expect(wb.selectedItem).toBe(card);
    expect(wb.readout().selected?.id).toBe(card.id);
    // The options ring, asked for on the card, opens round the card; asked again it closes.
    wb.act({ kind: 'context', t: 0 });
    expect(wb.readout().context).toBe(true);
    expect(wb.ringAtCard).toBe(true);
    wb.act({ kind: 'context', t: 0 });
    expect(wb.readout().context).toBe(false);
    // The ray moves off the card: the wall has it again, and the choice stands.
    on.body = -1;
    frame();
    expect(wb.readout().hover?.id).toBe(wall[0]!.id);
    expect(wb.readout().selected?.id).toBe(card.id);
    // The ring asked for on the WALL opens on the wall.
    wb.act({ kind: 'select', t: 0 });
    wb.act({ kind: 'context', t: 0 });
    expect(wb.readout().selected?.id).toBe(wall[0]!.id);
    expect(wb.ringAtCard).toBe(false);
  });

  it('selecting empty map clears, on a card or off one: the same reducer either way', () => {
    const on = { body: -1 };
    const { wb, frame } = inside(wall, fakeCards(card, on));
    frame();
    wb.act({ kind: 'select', t: 0 });
    expect(wb.selectedItem?.id).toBe(wall[0]!.id);
    wb.act({ kind: 'point', x: 0.9, y: 0.9, t: 0 });
    frame();
    expect(wb.readout().hover).toBe(null);
    wb.act({ kind: 'select', t: 0 });
    expect(wb.selectedItem).toBe(null);
  });
});

describe('the marks are written in three layers', () => {
  it('under the tiles, over them, over everything: the cuts are in order and each layer holds what is its', () => {
    const wall = [item(0, 0, 180)];
    const { wb, frame } = inside(wall);
    for (let i = 0; i < 30; i++) frame();
    const bare = wb.marks;
    expect(bare.cutA).toBeGreaterThanOrEqual(0);
    expect(bare.cutA).toBeLessThanOrEqual(bare.cutB);
    expect(bare.cutB).toBeLessThanOrEqual(bare.n);
    // The grid's cell under the ray: layer 0. The reticle: layer 2. Both are there with the ray on the wall.
    expect(bare.cutA).toBeGreaterThan(0);
    expect(bare.n - bare.cutB).toBeGreaterThan(0);
    const middleBefore = bare.cutB - bare.cutA;
    // Chosen: its two rings are in the middle layer (over the tiles, under the cards), 24 segments each, 8 floats a segment.
    wb.act({ kind: 'select', t: 0 });
    for (let i = 0; i < 30; i++) frame();
    expect(wb.marks.cutB - wb.marks.cutA - middleBefore).toBeGreaterThanOrEqual(2 * 24 * 8 - 24 * 8);
    // The tap's ripple runs out across the wall and is gone; the two rings stay: exactly them, in the middle layer.
    for (let i = 0; i < 120; i++) frame();
    expect(wb.marks.cutB - wb.marks.cutA).toBe(2 * 24 * 8);
    // The options ring: eight arcs of four segments more, in the same layer.
    const withRings = wb.marks.cutB - wb.marks.cutA;
    wb.act({ kind: 'context', t: 0 });
    for (let i = 0; i < 40; i++) frame();
    expect(wb.marks.cutB - wb.marks.cutA).toBe(withRings + 8 * 4 * 8);
  });

  it('the options ring asked for on a card is not also drawn on the wall', () => {
    const card = item(5, 0, 180, { id: 'c:/dev/p/both.ts' });
    const on = { body: 2 };
    const { wb, frame } = inside([card], fakeCards(card, on));
    frame();
    wb.act({ kind: 'select', t: 0 });
    for (let i = 0; i < 150; i++) frame();
    const rings = wb.marks.cutB - wb.marks.cutA;
    wb.act({ kind: 'context', t: 0 });
    for (let i = 0; i < 40; i++) frame();
    expect(wb.ringAtCard).toBe(true);
    // The ring is the orbit layer's to draw round the card; the wall keeps its two rings and gains nothing.
    expect(wb.marks.cutB - wb.marks.cutA).toBe(rings);
  });
});

describe('the sound hears what was measured, once a frame, and plays nothing here', () => {
  it('quantities once a step, engaged or not, and never from resolve', () => {
    const sound = fakeSound();
    const wb = new WorkbenchController();
    wb.sound = sound;
    wb.setCanvas(1920, 1080);
    // Outside and at rest: it is still told (that is how the device is let go).
    for (let i = 0; i < 5; i++) wb.step(FRAME, 16 / 9, i * FRAME);
    expect(sound.frames.length).toBe(5);
    expect(sound.frames[4]!.inside).toBe(false);
    wb.setLayout(true, 2);
    wb.enter(0);
    for (let i = 0; i < 300; i++) { wb.step(FRAME, 16 / 9, 1000 + i * FRAME); wb.resolve([0, 0, 0, 1], []); wb.resolve([0, 0, 0, 1], []); }
    expect(sound.frames.length).toBe(305);
    const last = sound.frames[304]!;
    expect(last.inside).toBe(true);
    expect(last.enter).toBe(1);
    expect(last.ray).toBe(true);
    expect([last.qx, last.qy, last.qz, last.qw]).toEqual([0, 0, 0, 1]);
    // ONE object is refilled: the frame loop makes nothing.
    expect(sound.input.t).toBe(last.t);
  });

  it('a tap is said once, with what it landed on; a refusal is said; no sound, nothing is called', () => {
    const sound = fakeSound();
    const wall = [item(0, 0, 180)];
    const { wb, frame } = inside(wall, null, sound);
    frame();
    wb.act({ kind: 'select', t: 0 });
    expect(sound.events).toEqual([{ kind: 'tap', t: wb.sim.time, target: 'pin', strength: 0.7, x: 0 }]);
    wb.act({ kind: 'point', x: 0.9, y: 0.9, t: 0 });
    frame();
    wb.act({ kind: 'select', t: 0 });
    expect(sound.events[1]).toMatchObject({ kind: 'tap', target: 'empty' });
    // The sphere as large as it goes: the next ask is refused, and said to be.
    for (let i = 0; i < 40; i++) wb.act({ kind: 'expand', factor: 1.5, t: 0 });
    expect(sound.events.filter((e) => e.kind === 'refuse').length).toBeGreaterThan(0);
    // The options ring with nothing to open it on.
    const before = sound.events.length;
    wb.act({ kind: 'context', t: 0 });
    expect(sound.events.length).toBe(before + 1);
    expect(sound.events[before]!.kind).toBe('refuse');
    // And with no sound at all (a probe, a test, a window nobody has gone inside): the same acts, no error.
    const silent = inside(wall);
    silent.wb.act({ kind: 'select', t: 0 });
    silent.wb.act({ kind: 'context', t: 0 });
    expect(silent.wb.sound).toBe(null);
  });
});

/* ────────────────────────── hands ────────────────────────── */

const TO_SCREEN: [number, number, number] = [0, 0, -1];
function reading(pose: HandPoseV2): HandReading {
  const curl = pose === 'fist' ? 1 : 0.05;
  return { pose, confidence: 1, aperture2: 0.55, apertureSource: '3d', together: 0.15, curl: { index: curl, middle: curl, ring: curl, little: curl }, pointing: null };
}
const hand = (id: number, x: number, over: Partial<WorkbenchHand> = {}): WorkbenchHand => ({ id, side: id === 1 ? 'right' : 'left', palm: [x, 0, 0], normal: TO_SCREEN, conf: 0.95, reading: reading('open'), ...over });
let seq = 0;
const sample = (t: number, hands: WorkbenchHand[]): WorkbenchHandSample => ({ t, seq: seq++, frame: 'desk', presence: hands.length > 0, hands, pipelineMs: 2 });

describe('the second hand is measured and drawn, dimmer; the first is unchanged', () => {
  it('one hand: no second. Two: the second is seen where it is, with its fingers, and the pointer layer gains its strokes', () => {
    const { wb, frame, t } = inside([]);
    const feed = (hands: () => WorkbenchHand[], frames: number): void => { for (let i = 0; i < frames; i++) { wb.hand(sample(t(), hands()), t()); frame(); } };
    feed(() => [hand(1, 0.02)], 90);
    expect(wb.readout().hands.state).toBe('engaged');
    expect(wb.readout().hands.second).toBe(false);
    expect(wb.motion.shown[M.OTHER]).toBe(0);
    const one = wb.marks.n - wb.marks.cutB;
    // A second hand, held up beside it and not offered as a pair (a fist): it commands nothing.
    feed(() => [hand(1, 0.02), hand(2, -0.12, { reading: reading('fist') })], 90);
    expect(wb.readout().hands.second).toBe(true);
    expect(wb.readout().hands.state).toBe('engaged');
    expect(wb.motion.shown[M.OTHER]).toBeGreaterThan(0.9);
    // Where it is: to the left of the first, as it is in the room.
    expect(wb.motion.shown[M.OX]!).toBeLessThan(0);
    // A fist: its four fingers are short.
    for (let i = 0; i < 4; i++) expect(wb.motion.shown[M.OF + i]!).toBeLessThan(0.2);
    // Its strokes are in the pointer's layer: four fingers and a thumb, two pieces each.
    expect(wb.marks.n - wb.marks.cutB).toBeGreaterThanOrEqual(one + 5 * 2 * 8);
    // It goes: so do its strokes.
    feed(() => [hand(1, 0.02)], 120);
    expect(wb.readout().hands.second).toBe(false);
    expect(wb.motion.shown[M.OTHER]).toBe(0);
    expect(wb.marks.n - wb.marks.cutB).toBe(one);
  });
});

describe('hands follow the globe, not the size of the window', () => {
  it('the page can say the globe is inside without a display being filled, and main has one rule to read it by', () => {
    expect(readWorkbenchRequest({ inside: true })).toEqual({ inside: true });
    expect(readWorkbenchRequest({ on: false })).toEqual({ on: false });
    expect(readWorkbenchRequest({ inside: 'yes' })).toBe(null);
    // Fullscreen, or inside in the window as it is: the Workbench has the hands. Neither: the desktop does.
    expect(workbenchHasHands(true, false)).toBe(true);
    expect(workbenchHasHands(false, true)).toBe(true);
    expect(workbenchHasHands(false, false)).toBe(false);
  });

  it('main keeps the page\'s last word: `inside` sets it, `on: false` means out, and anything else leaves it as it was', () => {
    expect(insideAfter(false, { inside: true })).toBe(true);
    expect(insideAfter(true, { inside: false })).toBe(false);
    // Out is out, whatever else the request says.
    expect(insideAfter(true, { on: false })).toBe(false);
    expect(insideAfter(true, { on: false, inside: true })).toBe(false);
    // A sound, the D key, a fullscreen that was entered: none of them is a word about the globe.
    expect(insideAfter(true, { sound: 'full' })).toBe(true);
    expect(insideAfter(true, { display: 'next' })).toBe(true);
    expect(insideAfter(true, { on: true })).toBe(true);
    expect(insideAfter(false, { on: true })).toBe(false);
    expect(insideAfter(false, { sound: 'off', soundLevel: 0.2 })).toBe(false);
  });

  it('only a request for the layout lays the window out: a sound or an `inside` alone moves nothing', () => {
    expect(workbenchRequestLaysOut({ on: true })).toBe(true);
    expect(workbenchRequestLaysOut({ on: false })).toBe(true);
    expect(workbenchRequestLaysOut({ display: 'next' })).toBe(true);
    expect(workbenchRequestLaysOut({ display: 2, sound: 'off' })).toBe(true);
    expect(workbenchRequestLaysOut({ sound: 'full' })).toBe(false);
    expect(workbenchRequestLaysOut({ soundLevel: 0.4 })).toBe(false);
    expect(workbenchRequestLaysOut({ sound: 'off', soundLevel: 0 })).toBe(false);
    expect(workbenchRequestLaysOut({ inside: true })).toBe(false);
    expect(workbenchRequestLaysOut({ inside: false, sound: 'subtle' })).toBe(false);
  });

  it('the controller takes a hand wherever it is inside: it never asks how large the window is', () => {
    const wb = new WorkbenchController();
    wb.setCanvas(640, 640);
    // No Workbench layout: the globe goes inside in the ordinary window.
    wb.setLayout(false, 1);
    wb.setHandsSource('live');
    let now = 0;
    expect(wb.enter(0)).toEqual({ ok: true });
    const frame = (): void => { now += FRAME; wb.step(FRAME, 1, now); wb.resolve([0, 0, 0, 1], []); };
    for (let i = 0; i < 240; i++) frame();
    for (let i = 0; i < 90; i++) { wb.hand(sample(now, [hand(1, 0)]), now); frame(); }
    expect(wb.readout().hands.state).toBe('engaged');
    expect(wb.readout().hands.phase).toBe('pointing');
  });
});

/* ────────────────────────── choosing a file brings up its card ────────────────────────── */

const orbitFile = (n: number): OrbitFile => ({ id: `c:/dev/p/o${n}.ts`, name: `o${n}.ts`, path: `c:/dev/p/o${n}.ts`, kind: 'code', lat: n * 9, lon: n * 31 });

describe('a file he chooses comes up as a card, by the ring\'s own machinery', () => {
  it('not one of the eight: a flight, and it arrives idle. Nothing is said to be happening to it', () => {
    const ring = new OrbitRing();
    const slot = summonFile(ring, orbitFile(1), 1000);
    expect(ring.files[slot]?.id).toBe(orbitFile(1).id);
    expect(ring.phase(slot)).toBe(SAT.reach);
    expect(ring.active(slot)).toBe(false);
    ring.advanceTo(1000 + ORBIT_MS.reach + ORBIT_MS.latch + ORBIT_MS.lift + 1);
    expect(ring.phase(slot)).toBe(SAT.orbit);
    expect(ring.lifted(slot, ring.time)).toBe(1);
    expect(ring.active(slot)).toBe(false);
  });

  it('already one of the eight: a tendril reaches to it where it is, and what it was doing is left alone', () => {
    const ring = new OrbitRing();
    const slot = ring.admit(orbitFile(2), 0, { flight: false, verb: 'edit', active: true });
    ring.advanceTo(2000);
    expect(ring.linkGrow(slot, 2000)).toBe(0);
    expect(summonFile(ring, orbitFile(2), 2000)).toBe(slot);
    expect(ring.linkGrow(slot, 2000 + ORBIT_MS.reach / 2)).toBeGreaterThan(0);
    expect(ring.active(slot)).toBe(true);
    expect(ring.verb(slot)).toBe('edit');
  });

  it('the ring full: the oldest idle one goes home, and the chosen one takes its place', () => {
    const ring = new OrbitRing();
    for (let n = 0; n < ORBIT_COUNT; n++) { ring.admit(orbitFile(n), n * 10, { flight: false, verb: 'read', active: false }); }
    ring.advanceTo(5000);
    const slot = summonFile(ring, orbitFile(50), 5000);
    expect(ring.files[slot]?.id).toBe(orbitFile(50).id);
    expect(ring.leavers[slot]?.id).toBe(orbitFile(0).id);
    expect(ring.leaving(slot)).toBe(GONE.back);
  });

  it('what he chose stays while it is chosen, when the feed starts again without it', () => {
    const ring = new OrbitRing();
    const director = new Director();
    const feed = createSceneFeed();
    const sceneItem = (n: number): HoloItem => ({ ...orbitFile(n), priority: 1, lastSeen: 0 });
    const scene = (ids: number[], filter: string | null): HoloScene => ({ orbit: ids.map(sceneItem), focus: null, queue: 0, sessions: [], filter });
    feedScene(feed, scene([1, 2], null), 0, ring, director);
    summonFile(ring, orbitFile(40), 100);
    // Another session is picked: the feed's list is new, and it does not have the file he chose.
    feedScene(feed, scene([3], 'other'), 200, ring, director, orbitFile(40).id);
    expect(ring.slotOf(orbitFile(40).id)).toBeGreaterThanOrEqual(0);
    expect(ring.slotOf(orbitFile(1).id)).toBe(-1);
    // Not chosen any more: the next such change lets it go like any other.
    feedScene(feed, scene([3], null), 300, ring, director, null);
    expect(ring.slotOf(orbitFile(40).id)).toBe(-1);
  });
});

/* ────────────────────────── the map from main ────────────────────────── */

describe('the map main sends is taken whole or refused whole, in words', () => {
  const table = new SlotTable(slotGraph(WORLD_SLOTS), { roots: ['c:/dev/skynetos'], containers: ['c:/dev'] });
  table.claim('c:/dev/skynetos/package.json', 1000);
  table.claim('c:/dev/skynetos/src/main/index.ts', 2000);
  table.claim('c:/dev/skynetos/docs', 3000);
  const good = snapshotOf(table, { roots: ['c:/dev/skynetos'], containers: ['c:/dev'] }, 5000, (p) => (p.endsWith('/docs') ? { dir: true } : p.endsWith('index.ts') ? { missing: true } : undefined));
  const wire = (): Record<string, unknown> => JSON.parse(JSON.stringify(good)) as Record<string, unknown>;

  it('a map as main makes it is read, and is the same map', () => {
    const read = readWorldSnapshot(wire());
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.snapshot).toEqual(good);
  });

  it('only the fields that are known ride in', () => {
    const raw = wire();
    (raw as { extra: unknown }).extra = 'x';
    ((raw['entries'] as Record<string, unknown>[])[0]!)['contents'] = 'SECRET';
    const read = readWorldSnapshot(raw);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(Object.keys(read.snapshot).sort()).toEqual(['at', 'containers', 'entries', 'n', 'rev', 'roots']);
      expect(JSON.stringify(read.snapshot)).not.toContain('SECRET');
    }
  });

  it('every way it can be wrong is refused, with the reason said', () => {
    const cases: [string, (m: Record<string, unknown>) => unknown, RegExp][] = [
      ['nothing', () => null, /NOT A MAP/],
      ['a list', () => [], /NOT A MAP/],
      ['another globe', (m) => ({ ...m, n: 2048 }), /CUT FOR 2048 SLOTS — THIS GLOBE HAS 4096/],
      ['no revision', (m) => ({ ...m, rev: 'one' }), /NO REVISION/],
      ['no time', (m) => ({ ...m, at: null }), /NO TIME/],
      ['roots that are not paths', (m) => ({ ...m, roots: [1, 2] }), /ROOTS/],
      ['no entries', (m) => ({ ...m, entries: 'none' }), /NO ENTRIES/],
      ['an entry that is not one', (m) => ({ ...m, entries: [null] }), /ENTRY 0 IS NOT AN ENTRY/],
      ['a slot off the globe', (m) => ({ ...m, entries: [{ slot: 4096, path: 'a', lastUsed: 1, useCount: 1 }] }), /ENTRY 0 NAMES NO SLOT/],
      ['half a slot', (m) => ({ ...m, entries: [{ slot: 1.5, path: 'a', lastUsed: 1, useCount: 1 }] }), /ENTRY 0 NAMES NO SLOT/],
      ['two files in one slot', (m) => ({ ...m, entries: [{ slot: 7, path: 'a', lastUsed: 1, useCount: 1 }, { slot: 7, path: 'b', lastUsed: 1, useCount: 1 }] }), /SLOT 7 HAS TWO FILES/],
      ['no path', (m) => ({ ...m, entries: [{ slot: 7, path: '', lastUsed: 1, useCount: 1 }] }), /ENTRY 0 \(SLOT 7\) HAS NO PATH/],
      ['no time on an entry', (m) => ({ ...m, entries: [{ slot: 7, path: 'a', useCount: 1 }] }), /ENTRY 0 \(SLOT 7\) HAS NO TIME/],
      ['more files than slots', (m) => ({ ...m, entries: Array.from({ length: 4097 }, (_, i) => ({ slot: i % 4096, path: `p${i}`, lastUsed: 1, useCount: 1 })) }), /4097 ENTRIES FOR 4096 SLOTS/]
    ];
    for (const [name, spoil, why] of cases) {
      const read = readWorldSnapshot(spoil(wire()));
      expect(read.ok, name).toBe(false);
      if (!read.ok) expect(read.reason, name).toMatch(why);
    }
  });

  it('one bad entry among thousands refuses the whole map: nothing of it is drawn', () => {
    const raw = wire();
    const entries = raw['entries'] as Record<string, unknown>[];
    entries.push({ slot: 4000, path: 42, lastUsed: 1, useCount: 1 });
    const read = readWorldSnapshot(raw);
    expect(read).toEqual({ ok: false, reason: `ENTRY ${entries.length - 1} (SLOT 4000) HAS NO PATH` });
  });

  it('the readout says whose map is on the wall, in each of the five cases', () => {
    expect(mapLine({ fromMain: true, files: 4096, countries: 33, refused: null, supported: true })).toEqual({ text: 'MAP · 4,096 FILES · 33 COUNTRIES', warn: false });
    expect(mapLine({ fromMain: true, files: 1, countries: 1, refused: null, supported: true }).text).toBe('MAP · 1 FILE · 1 COUNTRY');
    expect(mapLine({ fromMain: false, files: 12, countries: 2, refused: null, supported: true })).toEqual({ text: "NO MAP FROM MAIN YET — SHOWING THIS SESSION'S 12 FILES", warn: false });
    expect(mapLine({ fromMain: false, files: 0, countries: 0, refused: null, supported: true }).text).toBe('NO MAP YET — NOTHING HAS BEEN TOUCHED. THE WALL IS EMPTY');
    expect(mapLine({ fromMain: false, files: 3, countries: 1, refused: null, supported: false })).toEqual({ text: "RESTART SKYNETOS FOR THE MAP — SHOWING THIS SESSION'S 3 FILES", warn: true });
    expect(mapLine({ fromMain: true, files: 900, countries: 4, refused: 'SLOT 7 HAS TWO FILES', supported: true })).toEqual({ text: 'MAP REFUSED — SLOT 7 HAS TWO FILES — SHOWING THE LAST GOOD MAP, 900 FILES', warn: true });
    expect(mapLine({ fromMain: false, files: 0, countries: 0, refused: 'IT IS NOT A MAP', supported: true }).text).toBe('MAP REFUSED — IT IS NOT A MAP — SHOWING AN EMPTY WALL');
  });

  it('the window refuses in words and hands the layer only what was read: held in the page\'s source', () => {
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    expect(page).toContain("'workbench:world'");
    const handler = page.slice(page.indexOf("('workbench:world'"), page.indexOf('// The sound is let go of with the page.'));
    // Read first; refused, it says why and RETURNS before the layer is reached.
    const refuse = handler.indexOf('if (!read.ok) {'), back = handler.indexOf('return;', refuse), give = handler.indexOf('r.world.setSnapshot(read.snapshot)');
    expect(handler.indexOf('const read = readWorldSnapshot(raw);')).toBeGreaterThan(0);
    expect(refuse).toBeGreaterThan(handler.indexOf('const read = readWorldSnapshot(raw);'));
    expect(handler.slice(refuse, back)).toContain('note(`THE MAP FROM MAIN WAS REFUSED — ${read.reason}`, 8000);');
    expect(back).toBeGreaterThan(refuse);
    expect(give).toBeGreaterThan(back);
    // The one place a map reaches the layer from the wire is after that check.
    expect(page.match(/world\.setSnapshot\(/g)?.length).toBe(2);
    expect(page).toContain('if (r) r.world.setSnapshot(read.snapshot);');
    expect(page).toContain('if (mapWaiting.current) { r.world.setSnapshot(mapWaiting.current); mapWaiting.current = null; }');
  });
});

/* ────────────────────────── the sound's setting ────────────────────────── */

describe('hologram.workbench.sound: off, subtle, full', () => {
  it('the three words are the sound designer\'s three, and the default is subtle', () => {
    expect([...WORKBENCH_SOUND_MODES]).toEqual([...SOUND_MODES]);
    expect(WORKBENCH_DEFAULT_SOUND).toBe('subtle');
    expect(readSoundSettings(undefined).mode).toBe('subtle');
  });

  it('S and the button step through all three and come round', () => {
    expect(nextSoundMode('subtle')).toBe('full');
    expect(nextSoundMode('full')).toBe('off');
    expect(nextSoundMode('off')).toBe('subtle');
  });

  it('the request to remember it is read; a word that is not one of the three is refused, never guessed', () => {
    expect(readWorkbenchRequest({ sound: 'full' })).toEqual({ sound: 'full' });
    expect(readWorkbenchRequest({ sound: 'off', soundLevel: 0.5 })).toEqual({ sound: 'off', soundLevel: 0.5 });
    expect(readWorkbenchRequest({ sound: 'LOUD' })).toBe(null);
    expect(readWorkbenchRequest({ soundLevel: 11 })).toBe(null);
    // What is in the file: a good word is carried, a bad one is left out (and so is `subtle` to the sound).
    expect(readWorkbenchSettings({ sound: 'full', soundLevel: 2 })).toMatchObject({ sound: 'full', soundLevel: 1 });
    expect(readWorkbenchSettings({ sound: 'LOUD' }).sound).toBeUndefined();
    expect(readSoundSettings(readWorkbenchSettings({ sound: 'LOUD' })).mode).toBe('subtle');
    expect(readSoundSettings(readWorkbenchSettings({ sound: 'off' })).mode).toBe('off');
  });

  it('what main reports is what is saved, and a file that says nothing is subtle at the sound\'s own default level', () => {
    expect(WORKBENCH_DEFAULT_SOUND_LEVEL).toBe(WB_SOUND.defaultLevel);
    expect(savedWorkbenchSound(readWorkbenchSettings(undefined))).toEqual({ sound: 'subtle', soundLevel: WB_SOUND.defaultLevel });
    expect(savedWorkbenchSound(readWorkbenchSettings({ display: 2 }))).toEqual({ sound: WORKBENCH_DEFAULT_SOUND, soundLevel: WORKBENCH_DEFAULT_SOUND_LEVEL });
    expect(savedWorkbenchSound(readWorkbenchSettings({ sound: 'off', soundLevel: 0 }))).toEqual({ sound: 'off', soundLevel: 0 });
    expect(savedWorkbenchSound(readWorkbenchSettings({ sound: 'full' }))).toEqual({ sound: 'full', soundLevel: WORKBENCH_DEFAULT_SOUND_LEVEL });
    // The sound reads the status main sends exactly as it reads the file: the two cannot mean different things.
    for (const file of [undefined, { sound: 'full', soundLevel: 0.25 }, { sound: 'LOUD', soundLevel: 'high' }, { soundLevel: 0 }]) {
      const settings = readWorkbenchSettings(file);
      expect(readSoundSettings(savedWorkbenchSound(settings))).toEqual(readSoundSettings(settings));
    }
  });

  it('the writer\'s check refuses in words and changes nothing it was not asked to: never clamped, never guessed', () => {
    expect(checkWorkbenchSound({ sound: 'full' })).toEqual({ ok: true, change: { sound: 'full' } });
    expect(checkWorkbenchSound({ soundLevel: 0 })).toEqual({ ok: true, change: { soundLevel: 0 } });
    expect(checkWorkbenchSound({ sound: 'off', soundLevel: 1, display: 3, fraction: 9 })).toEqual({ ok: true, change: { sound: 'off', soundLevel: 1 } });
    expect(checkWorkbenchSound({ sound: 'LOUD' })).toEqual({ ok: false, error: 'THE WORKBENCH SOUND IS off, subtle, full — NOT "LOUD"' });
    expect(checkWorkbenchSound({ sound: true })).toMatchObject({ ok: false, error: expect.stringContaining('NOT true') });
    expect(checkWorkbenchSound({ soundLevel: 11 })).toEqual({ ok: false, error: 'THE WORKBENCH SOUND LEVEL IS A NUMBER FROM 0 TO 1 — NOT 11' });
    expect(checkWorkbenchSound({ soundLevel: -0.1 })).toMatchObject({ ok: false });
    expect(checkWorkbenchSound({ soundLevel: Number.NaN })).toMatchObject({ ok: false, error: expect.stringContaining('NOT NaN') });
    expect(checkWorkbenchSound({ soundLevel: '0.5' })).toMatchObject({ ok: false, error: expect.stringContaining('NOT "0.5"') });
    // A good word beside a bad level is refused whole: half a change is not written.
    expect(checkWorkbenchSound({ sound: 'full', soundLevel: 2 })).toMatchObject({ ok: false });
    for (const nothing of [{}, null, undefined, 'full', { display: 2 }]) expect(checkWorkbenchSound(nothing)).toMatchObject({ ok: false, error: expect.stringContaining('NO WORKBENCH SOUND TO SAVE') });
  });

  it('the readout says what it is, whether main remembers it, and when the device wants a key first', () => {
    expect(soundLine('subtle', null)).toEqual({ text: 'SOUND SUBTLE', warn: false });
    expect(soundLine('full', true).text).toBe('SOUND FULL');
    expect(soundLine('off', false).text).toBe('SOUND OFF — FOR THIS RUN ONLY (MAIN DOES NOT SAVE IT YET)');
    expect(soundLine('subtle', true, 'locked')).toEqual({ text: 'SOUND SUBTLE — CLICK OR PRESS A KEY TO START IT', warn: true });
    expect(soundLine('off', true, 'locked').warn).toBe(false);
  });

  it('it is made on his act and nowhere else, woken inside it, and let go when he is put back', () => {
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    // One place makes it: inside goInside, before its first await.
    expect(page.match(/createWorkbenchSound\(/g)?.length).toBe(1);
    const going = page.slice(page.indexOf('const goInside = useCallback'), page.indexOf('const cycleSound = useCallback'));
    expect(going.indexOf('createWorkbenchSound(')).toBeGreaterThan(0);
    expect(going.indexOf('sound.current.resume()')).toBeGreaterThan(going.indexOf('createWorkbenchSound('));
    expect(going.indexOf('sound.current.resume()')).toBeLessThan(going.indexOf('await '));
    const back = page.slice(page.indexOf('const putBack = useCallback'), page.indexOf('const takeSound = useCallback'));
    expect(back).toContain('sound.current?.suspend();');
    expect(page).toContain('sound.current?.dispose();');
    // Nothing that only draws holds one: the controller starts with none, and the renderer makes none.
    expect(readFileSync('src/renderer/hologram/workbench.ts', 'utf8')).toContain('sound: SoundPort | null = null;');
    expect(readFileSync('src/renderer/hologram/renderer.ts', 'utf8')).not.toContain('createWorkbenchSound');
    for (const probe of readdirSync('tools').filter((f) => f.startsWith('workbench-probe'))) expect(readFileSync(join('tools', probe), 'utf8'), probe).not.toMatch(/createWorkbenchSound|AudioContext/);
  });
});

/* ────────────────────────── the words ────────────────────────── */

describe('the help names the vocabulary there is', () => {
  it('open hand, two fingers, two fingers to the thumb, a held fist, two hands: and none of the old shapes', () => {
    expect(WORKBENCH_HANDS.map((h) => h.hand)).toEqual([
      'Open hand, palm to the screen', 'Index and middle together, pointing', 'Those two fingers tapped to the thumb', 'A fist, held', 'Two hands, apart or together'
    ]);
    const every = [KEYS_LINE, HANDS_LINE, ...helpRows().flatMap((g) => g.rows.flatMap((r) => [r.what, r.does])), ...WORKBENCH_HANDS.flatMap((h) => [h.hand, h.does])].join(' | ');
    expect(every).not.toMatch(/pinch|peace/i);
    expect(HANDS_LINE).toBe('OPEN HAND RAY · TWO FINGERS GRAB AND DRAG · TWO FINGERS TO THUMB SELECT · HELD FIST OPTIONS · TWO HANDS SIZE');
    // The readout's own source says nothing of them either.
    const hud = readFileSync('src/renderer/hologram/WorkbenchHud.tsx', 'utf8').replace(/pinched:/g, '');
    expect(hud).not.toMatch(/PINCH|PEACE/);
  });

  it('every key and every hand shape is in the help, and every key in the one line is a key that does something', () => {
    const rows = helpRows();
    expect(rows.map((g) => g.title)).toEqual(['KEYS', 'MOUSE', 'HANDS']);
    expect(rows[0]!.rows.length).toBe(WORKBENCH_KEYS.length);
    expect(rows[2]!.rows.length).toBe(WORKBENCH_HANDS.length);
    for (const word of ['ARROWS', 'ENTER', 'C OPTIONS', 'S SOUND', 'D DISPLAY', 'H HELP', 'ESC OUT']) expect(KEYS_LINE).toContain(word);
    const page = readFileSync('src/renderer/hologram/useWorkbench.ts', 'utf8');
    for (const key of ["'s'", "'h'", "'d'"]) expect(page, key).toContain(`event.key === ${key}`);
  });
});

/* ────────────────────────── honesty: no name on the globe is made up ────────────────────────── */

describe('nothing in the running app invents a file', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx|css|html)$/.test(name) ? [full] : [];
  });
  const shipped = [...walk('src'), ...walk('packages')];

  it('the placeholder names the probes and tests use are in no file the app is built from', () => {
    expect(shipped.length).toBeGreaterThan(300);
    // `file-0.ts`, the probe's stand-in project, and its like: in tools/ and test/ only.
    const made = /file-\$\{|file-\d+\.(ts|md|js)|C:\/dev\/Project\b|c:\/dev\/project\b|lorem ipsum|example\.(ts|md|txt)\b|foo\.(ts|js|txt)\b/i;
    const found = shipped.filter((f) => made.test(readFileSync(f, 'utf8')));
    expect(found).toEqual([]);
  });

  it('the layers are fed by the feed and the map and by nothing else: no file list is built in the window', () => {
    const world = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
    const orbit = readFileSync('src/renderer/hologram/orbit-layer.ts', 'utf8');
    // Nothing in either reads a disk, asks main for a listing, or fetches.
    for (const src of [world, orbit]) expect(src).not.toMatch(/window\.skynet|readdir|readFile|fetch\(|require\(/);
    // The world's entries come from two calls only; the orbit's files from the scene and from what he chose (an item already on the wall).
    expect(world.match(/this\.session\.set\(/g)?.length).toBe(1);
    expect(orbit).toMatch(/setScene\(scene: HoloScene\): void \{\s*feedScene\(/);
    expect(orbit).toContain('summonFile(this.ring, fileOf(item), this.clock);');
  });

  it('a card shows a file\'s lines only when the feed sent them: an excerpt is made from the focus\'s own content and nowhere else', () => {
    const orbit = readFileSync('src/renderer/hologram/orbit-layer.ts', 'utf8');
    // One place puts an excerpt in: the scene's focus, from the content main sent with it.
    expect(orbit.match(/this\.excerpts\.set\(/g)?.length).toBe(1);
    expect(orbit).toContain('this.excerpts.set(focus.item.id, excerptOf(focus.content, focus.item.kind));');
    // A file with none (chosen from the wall, or in orbit before this window opened) says so; nothing is read to fill it.
    expect(orbit).toContain('if (f.open && !f.excerpt) f.excerpt = NOT_OPENED;');
    expect(orbit).toContain("const NOT_OPENED: CardExcerpt = excerptOf(null, 'other');");
  });
});
