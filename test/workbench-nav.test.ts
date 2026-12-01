import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { quatAxisAngleInto, quatMulInto, quatNormalizeInto, quatRotateInto } from '../packages/shared/workbench-camera.js';
import type { WorkbenchDeed } from '../packages/shared/workbench-deeds.js';
import {
  NAV, NavTurn, STATIONS_VERSION, bringView, emptyStations, initialNav, matchPlace, missedPlace, navDeed, navIndex, navReduce, placeAt, readStations, spokenWords,
  stationBroken, tellApart, threadPoints, viewOf, viewsApartDeg, whichPlace, type NavIndex, type NavPlace, type NavState, type NavView
} from '../packages/shared/workbench-nav.js';
import { SlotTable, slotGraph, snapshotOf, type WorldSnapshot } from '../packages/shared/workbench-slots.js';

/**
 * Getting around with the hand down (docs/14-WORKBENCH-IDEAS § 1): a name resolved against the map's
 * real places and nothing else, the turn that brings one to face him, the thread back through where
 * he has been, and eight stations.
 *
 * The map here is built by the code main's atlas uses (`SlotTable`, `snapshotOf`), from paths shaped
 * like this machine's. No test waits for real time: a turn is advanced by the milliseconds a test says.
 */

const DEG = Math.PI / 180;
const FRAME = 1000 / 60;

const ROOTS = { roots: ['c:/dev/skynetos', 'c:/dev/phantomos'], containers: ['c:/dev'] };
const DIRS = new Set(['c:/dev/skynetos', 'c:/dev/skynetos/docs', 'c:/dev/phantomos/docs']);
const PATHS = [
  'c:/dev/skynetos', 'c:/dev/skynetos/docs', 'c:/dev/skynetos/docs/14-workbench.md', 'c:/dev/skynetos/docs/07-security.md',
  'c:/dev/skynetos/packages/shared/gesture-os.ts', 'c:/dev/skynetos/packages/shared/index.ts', 'c:/dev/skynetos/packages/shared/workbench-nav.ts',
  'c:/dev/skynetos/src/main/index.ts', 'c:/dev/skynetos/src/renderer/index.ts', 'c:/dev/skynetos/handoff.md',
  'c:/dev/skynetos/test/notes.md', 'c:/dev/skynetos/tools/notes.md', 'c:/dev/skynetos/board/notes.md', 'c:/dev/skynetos/schema/notes.md',
  'c:/dev/skynetos/assets/notes.md', 'c:/dev/skynetos/private/notes.md',
  // PhantomOS has no tile of its own: the country is the middle of its files.
  'c:/dev/phantomos/docs', 'c:/dev/phantomos/docs/readme.md', 'c:/dev/phantomos/src/phantom.ts',
  'c:/dev/truthquestretro/readme.md', 'c:/dev/truthquestretro/src/quest.ts'
];

function mapOf(paths: readonly string[] = PATHS, opts: { missing?: string[]; nodes?: Record<string, string[]> } = {}): WorldSnapshot {
  const table = new SlotTable(slotGraph(512), ROOTS);
  paths.forEach((p, i) => table.claim(p, 1_700_000_000_000 + i * 1000));
  const snapshot = snapshotOf(table, ROOTS, 1_700_000_100_000, (path) => ({ dir: DIRS.has(path), missing: opts.missing?.includes(path) === true }));
  for (const e of snapshot.entries) if (opts.nodes?.[e.path]) e.nodes = opts.nodes[e.path]!;
  return snapshot;
}

const INDEX: NavIndex = navIndex(mapOf());
const one = (spoken: string): NavPlace => {
  const m = matchPlace(INDEX, spoken);
  if (m.kind !== 'one') throw new Error(`"${spoken}" is ${m.kind}, not one place`);
  return m.place;
};

/* ────────────────────────── a spoken name, against real places only ────────────────────────── */

describe('a spoken name is matched against what the map really holds', () => {
  it('every place in the index is an entry of the map, or a country or a province that entries are in', () => {
    const snapshot = mapOf();
    const paths = new Set(snapshot.entries.map((e) => e.path));
    for (const place of INDEX.places) {
      if (place.slot >= 0) { expect(paths.has(place.path), place.path).toBe(true); continue; }
      // No tile of its own: it is a folder real entries lie under, and it sits in the middle of them.
      expect(['country', 'province']).toContain(place.kind);
      expect(snapshot.entries.some((e) => e.path.startsWith(`${place.path}/`)), place.path).toBe(true);
      expect(Math.hypot(place.x, place.y, place.z)).toBeCloseTo(1, 6);
    }
    expect(INDEX.rev).toBe(snapshot.rev);
  });

  it('one exact name is the answer, however whisper spells it', () => {
    for (const said of ['gesture o s', 'gesture os', 'gesture-os.ts', 'gesture os dot ts', 'the gesture os file', 'Gesture OS']) {
      expect(one(said).path, said).toBe('c:/dev/skynetos/packages/shared/gesture-os.ts');
    }
    expect(one('workbench nav').path).toBe('c:/dev/skynetos/packages/shared/workbench-nav.ts');
    expect(one('handoff').path).toBe('c:/dev/skynetos/handoff.md');
    expect(one('fourteen workbench'.replace('fourteen', '14')).path).toBe('c:/dev/skynetos/docs/14-workbench.md');
    expect(spokenWords('Gesture O.S. dot T S')).toEqual(['gesture', 'o', 's', 't', 's']);
  });

  it('a country is a place: its own tile when it has one, else the middle of its files', () => {
    const skynet = one('skynet os');
    expect(skynet).toMatchObject({ kind: 'country', path: 'c:/dev/skynetos', where: 'SKYNETOS' });
    expect(skynet.slot).toBeGreaterThanOrEqual(0);
    const phantom = one('phantom os');
    expect(phantom).toMatchObject({ kind: 'country', path: 'c:/dev/phantomos', slot: -1, where: 'PHANTOMOS' });
    expect(one('truth quest retro')).toMatchObject({ kind: 'country', path: 'c:/dev/truthquestretro' });
  });

  it('two places of one name are an honest question, told apart by their countries', () => {
    const m = matchPlace(INDEX, 'docs');
    expect(m.kind).toBe('many');
    if (m.kind !== 'many') return;
    expect(m.places.map((p) => p.path).sort()).toEqual(['c:/dev/phantomos/docs', 'c:/dev/skynetos/docs']);
    expect(whichPlace('docs', m)).toMatch(/^Two places are called docs: (SKYNETOS or PHANTOMOS|PHANTOMOS or SKYNETOS)\?$/);
    const readme = matchPlace(INDEX, 'readme');
    expect(readme.kind === 'many' && whichPlace('readme', readme)).toMatch(/^Two places are called readme: (PHANTOMOS or TRUTHQUESTRETRO|TRUTHQUESTRETRO or PHANTOMOS)\?$/);
  });

  it('the question is answered by saying what it is in, or more of the path', () => {
    expect(one('docs in phantom os').path).toBe('c:/dev/phantomos/docs');
    expect(one('docs in skynet os').path).toBe('c:/dev/skynetos/docs');
    expect(one('readme in truth quest retro').path).toBe('c:/dev/truthquestretro/readme.md');
    // Three files called index in one country: the folder each is in tells them apart, and names one.
    const index = matchPlace(INDEX, 'index');
    expect(index.kind === 'many' && index.total).toBe(3);
    if (index.kind === 'many') {
      expect(tellApart(index.places).sort()).toEqual(['main', 'renderer', 'shared']);
      expect(whichPlace('index', index)).toMatch(/^Three places are called index: \w+, \w+ or \w+\?$/);
    }
    expect(one('main index').path).toBe('c:/dev/skynetos/src/main/index.ts');
    expect(one('shared index').path).toBe('c:/dev/skynetos/packages/shared/index.ts');
    expect(one('index in renderer').path).toBe('c:/dev/skynetos/src/renderer/index.ts');
  });

  it('more than five is a count and a request to say more, never a list he has to read', () => {
    const notes = matchPlace(INDEX, 'notes');
    expect(notes.kind).toBe('many');
    if (notes.kind !== 'many') return;
    expect(notes.total).toBe(6);
    expect(notes.places.length).toBe(NAV.listMax);
    expect(whichPlace('notes', notes)).toBe('Six places are called notes. Say more of the path.');
    expect(one('tools notes').path).toBe('c:/dev/skynetos/tools/notes.md');
  });

  it('a whole name beats a name without its extension: "docs" is the folders, never a file called docs.md', () => {
    const index = navIndex(mapOf([...PATHS, 'c:/dev/skynetos/docs.md']));
    const m = matchPlace(index, 'docs');
    expect(m.kind === 'many' && m.places.every((p) => p.kind !== 'file')).toBe(true);
    const file = matchPlace(index, 'docs dot md');
    expect(file.kind === 'one' && file.place.path).toBe('c:/dev/skynetos/docs.md');
  });

  it('a miss is a miss: what is merely close is offered as close and is never the answer', () => {
    expect(matchPlace(INDEX, 'banana')).toEqual({ kind: 'none' });
    expect(missedPlace('banana', { kind: 'none' })).toBe('Nothing on the map is called banana.');
    // "gesture" begins gesture-os.ts and is no place's whole name.
    const near = matchPlace(INDEX, 'gesture');
    expect(near.kind).toBe('near');
    if (near.kind !== 'near') return;
    expect(near.places.map((p) => p.name)).toEqual(['gesture-os.ts']);
    expect(missedPlace('gesture', near)).toBe('Nothing on the map is called gesture. Closest: gesture-os.ts in SKYNETOS. Say the whole name.');
    // One close place is still not a match: a guess is not presented as one.
    for (const said of ['workbench', 'security', 'truth quest', 'phantom dot js', 'hand off notes']) expect(matchPlace(INDEX, said).kind, said).not.toBe('one');
    expect(matchPlace(INDEX, '')).toEqual({ kind: 'none' });
    expect(matchPlace(INDEX, 'the')).toEqual({ kind: 'none' });
  });

  it('a path is a place when the map has it, or has files under it; otherwise it is nowhere, and says so', () => {
    expect(placeAt(INDEX, 'C:\\dev\\SkynetOS\\handoff.md')?.path).toBe('c:/dev/skynetos/handoff.md');
    // A province the map draws: in the index already, in the middle of its files.
    expect(placeAt(INDEX, 'c:/dev/skynetos/src')).toMatchObject({ kind: 'province', slot: -1, where: 'SKYNETOS' });
    // A folder deeper than that, which has no tile: the middle of what the map holds under it.
    const shared = placeAt(INDEX, 'c:/dev/skynetos/packages/shared');
    expect(shared).toMatchObject({ kind: 'folder', slot: -1, where: 'SKYNETOS' });
    expect(Math.hypot(shared!.x, shared!.y, shared!.z)).toBeCloseTo(1, 6);
    expect(placeAt(INDEX, 'c:/dev/skynetos/src/nothing-here.ts')).toBeNull();
    expect(placeAt(INDEX, 'd:/elsewhere')).toBeNull();
  });

  it('carries what the map knows of a place: missing, and the board nodes bound to it', () => {
    const index = navIndex(mapOf(PATHS, { missing: ['c:/dev/skynetos/handoff.md'], nodes: { 'c:/dev/skynetos': ['u2_agent_skynet', 'm1_repo_skynet'] } }));
    expect(index.byPath.get('c:/dev/skynetos/handoff.md')?.missing).toBe(true);
    expect(index.byPath.get('c:/dev/skynetos')?.nodes).toEqual(['u2_agent_skynet', 'm1_repo_skynet']);
    expect(index.byPath.get('c:/dev/skynetos/docs')?.nodes).toEqual([]);
  });
});

/* ────────────────────────── bring: the turn ────────────────────────── */

const IDENTITY = [0, 0, 0, 1] as const;
const out3 = new Float64Array(3);
/** Where a place is drawn, world space, under orientation `q` (the inside's flip applied). */
const drawnAt = (q: ArrayLike<number>, place: Pick<NavPlace, 'x' | 'y' | 'z'>, mirror: number): number[] => [...quatRotateInto(q, 0, place.x * mirror, place.y, place.z, out3)];
const angleOf = (a: ArrayLike<number>, b: ArrayLike<number>): number => 2 * Math.acos(Math.min(1, Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!)));
const quat = (x: number, y: number, z: number, angle: number): Float64Array => quatAxisAngleInto(x, y, z, angle, new Float64Array(4));

/** Fly a turn at `fps` until it ends, applying each step as the arcball would. Returns the frames it took and the largest single step, radians. */
function fly(turn: NavTurn, q: Float64Array, fps: number, each?: (frame: number) => void): { frames: number; largest: number } {
  let frames = 0, largest = 0;
  while (turn.active && frames < 100_000) {
    each?.(frames);
    if (turn.step(1000 / fps, q, 0, false)) {
      largest = Math.max(largest, 2 * Math.acos(Math.min(1, Math.abs(turn.dq[3]!))));
      quatMulInto(turn.dq, 0, q, 0, q, 0);
      quatNormalizeInto(q, 0);
    }
    frames++;
  }
  return { frames, largest };
}

describe('bring: a planned turn on the shortest arc', () => {
  const place = one('gesture o s');

  it('ends with the place in the middle of the far wall from inside, the near face from outside', () => {
    for (const start of [new Float64Array(IDENTITY), quat(0.3, 1, -0.2, 2.1), quat(1, 0, 0, -1.2)]) {
      const inside = bringView(viewOf(start, 0, -1, true, 1.3), place, -1, true);
      const at = drawnAt(inside.q, place, -1);
      // (The map's directions are single precision: seven digits is all there is.)
      expect(at[0]).toBeCloseTo(0, 6); expect(at[1]).toBeCloseTo(0, 6); expect(at[2]).toBeCloseTo(-1, 6);
      // It is a view OF that place, at the radius he had.
      expect(inside).toMatchObject({ path: place.path, radius: 1.3, dir: [place.x, place.y, place.z] });
      const outside = bringView(viewOf(start, 0, 1, false, 1), place, 1, false);
      expect(drawnAt(outside.q, place, 1)[2]).toBeCloseTo(1, 6);
    }
  });

  it('goes the shortest way: the turn is exactly the angle the place was from the middle, and never more than half way round', () => {
    for (const start of [new Float64Array(IDENTITY), quat(0.3, 1, -0.2, 2.1), quat(0, 1, 0, 3.0)]) {
      const from = viewOf(start, 0, -1, true, 1);
      const to = bringView(from, place, -1, true);
      const was = drawnAt(start, place, -1);
      const apart = Math.acos(Math.max(-1, Math.min(1, -was[2]!)));
      expect(angleOf(from.q, to.q)).toBeCloseTo(apart, 6);
      expect(angleOf(from.q, to.q)).toBeLessThanOrEqual(Math.PI + 1e-9);
      // No roll: the axis lies in the plane of the screen.
      const conj = [-from.q[0], -from.q[1], -from.q[2], from.q[3]];
      const turn = quatMulInto(to.q, 0, conj, 0, new Float64Array(4));
      expect(turn[2]).toBeCloseTo(0, 9);
    }
  });

  it('straight behind him, it turns about the vertical, as a person turns round', () => {
    // A place drawn at exactly (0, 0, 1): the wall behind the eye.
    const behind = { x: 0, y: 0, z: 1, path: place.path };
    const to = bringView(viewOf(IDENTITY, 0, -1, true, 1), behind, -1, true);
    expect(to.q).toEqual([0, 1, 0, 0]);
    expect(drawnAt(to.q, behind, -1)[2]).toBeCloseTo(-1, 9);
  });

  it('is eased: slow away, fastest in the middle, slow home, and exactly there at the end', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const to = bringView(viewOf(q, 0, -1, true, 1), place, -1, true);
    const turn = new NavTurn();
    turn.begin(to, q, 0);
    expect(turn.active).toBe(true);
    const total = angleOf(q, to.q);
    const speeds: number[] = [];
    const { frames } = fly(turn, q, 120, () => { speeds.push(turn.leftDeg); });
    const perFrame = speeds.slice(1).map((left, i) => speeds[i]! - left);
    const peak = perFrame.indexOf(Math.max(...perFrame));
    expect(peak).toBeGreaterThan(perFrame.length * 0.3);
    expect(peak).toBeLessThan(perFrame.length * 0.7);
    expect(perFrame[1]!).toBeLessThan(Math.max(...perFrame) * 0.2);
    expect(perFrame[perFrame.length - 2]!).toBeLessThan(Math.max(...perFrame) * 0.2);
    for (const step of perFrame) expect(step).toBeGreaterThanOrEqual(-1e-9);
    // Rest is exact: the orientation IS the target.
    expect(turn.ended).toBe('arrived');
    expect(angleOf(q, to.q)).toBeLessThan(1e-7);
    expect(drawnAt(q, place, -1)[2]).toBeCloseTo(-1, 6);
    expect(turn.progress).toBe(1);
    expect(turn.leftDeg).toBe(0);
    // A quarter of the way round or more takes the 600 ms the focus turn takes.
    if (total >= NAV.shortDeg * DEG) expect(Math.abs(frames * (1000 / 120) - NAV.turnMs)).toBeLessThanOrEqual(1000 / 120 + 1e-6);
  });

  it('a short turn takes less, and never less than the minimum', () => {
    const near = { x: Math.sin(8 * DEG), y: 0, z: -Math.cos(8 * DEG), path: place.path };
    const q = new Float64Array(IDENTITY);
    const turn = new NavTurn();
    // Outside's mirror, inside's wall: the place is drawn where it is, eight degrees from the middle.
    turn.begin(bringView(viewOf(q, 0, 1, true, 1), near, 1, true), q, 0);
    const { frames } = fly(turn, q, 120);
    expect(frames * (1000 / 120)).toBeGreaterThanOrEqual(NAV.turnMinMs - 1e-6);
    expect(frames * (1000 / 120)).toBeLessThan(NAV.turnMs / 2);
  });

  it('is the same turn at 30, 60 and 144 frames a second', () => {
    const run = (fps: number): { end: number[]; mid: number[] } => {
      const q = quat(0.3, 1, -0.2, 2.1);
      const to = bringView(viewOf(q, 0, -1, true, 1), place, -1, true);
      const turn = new NavTurn();
      turn.begin(to, q, 0);
      let mid: number[] = [];
      // A third of a second is a whole number of frames at all three rates.
      fly(turn, q, fps, (frame) => { if (frame === fps / 3) mid = [...q]; });
      return { end: [...q], mid };
    };
    const a = run(30), b = run(60), c = run(144);
    for (let i = 0; i < 4; i++) {
      expect(b.end[i]!).toBeCloseTo(a.end[i]!, 6); expect(c.end[i]!).toBeCloseTo(a.end[i]!, 6);
      expect(b.mid[i]!).toBeCloseTo(a.mid[i]!, 6); expect(c.mid[i]!).toBeCloseTo(a.mid[i]!, 6);
    }
  });

  it('NEVER fights a hand: the moment the globe is held the turn is over, and it does not come back when he lets go', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const turn = new NavTurn();
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), place, -1, true), q, 0);
    for (let i = 0; i < 10; i++) { if (turn.step(FRAME, q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); } }
    expect(turn.active).toBe(true);
    const held = [...q];
    // A hand (or a mouse) takes hold.
    expect(turn.step(FRAME, q, 0, true)).toBe(false);
    expect([...turn.dq]).toEqual([0, 0, 0, 1]);
    expect(turn.active).toBe(false);
    expect(turn.ended).toBe('held');
    // While it is held, and after it is let go: nothing more is turned.
    for (let i = 0; i < 200; i++) { expect(turn.step(FRAME, q, 0, i < 60)).toBe(false); expect([...turn.dq]).toEqual([0, 0, 0, 1]); }
    expect([...q]).toEqual(held);
    expect(turn.marked).toBe(false);
  });

  it('asked for while a hand already has the globe, it never starts turning', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const turn = new NavTurn();
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), place, -1, true), q, 0);
    expect(turn.step(FRAME, q, 0, true)).toBe(false);
    expect(turn.ended).toBe('held');
  });

  it('is interruptible: cancelled it stops where it is; asked again mid-flight it goes on from there with no jump', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const turn = new NavTurn();
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), place, -1, true), q, 0);
    for (let i = 0; i < 12; i++) { if (turn.step(FRAME, q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); } }
    const other = one('phantom os');
    // Another place, asked for mid-flight: planned from where the globe is now.
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), other, -1, true), q, 0);
    const { largest } = fly(turn, q, 60);
    expect(turn.ended).toBe('arrived');
    expect(drawnAt(q, other, -1)[2]).toBeCloseTo(-1, 6);
    expect(largest).toBeLessThanOrEqual(NAV.maxRate * (FRAME / 1000) + 1e-9);
    // Cancelled: stopped, and nothing more.
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), place, -1, true), q, 0);
    for (let i = 0; i < 5; i++) turn.step(FRAME, q, 0, false);
    turn.cancel();
    expect(turn.ended).toBe('cancelled');
    expect(turn.step(FRAME, q, 0, false)).toBe(false);
  });

  it('arrives even while the globe is turned under it (JARVIS\'s own focus), because each step measures where the globe really is', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const to = bringView(viewOf(q, 0, -1, true, 1), place, -1, true);
    const turn = new NavTurn();
    turn.begin(to, q, 0);
    const drift = quat(1, 0.4, 0, 0.004);
    let frames = 0;
    while (turn.active && frames < 600) {
      // For the first quarter second something else is turning the globe as well.
      if (frames < 15) { quatMulInto(drift, 0, q, 0, q, 0); quatNormalizeInto(q, 0); }
      if (turn.step(FRAME, q, 0, false)) { quatMulInto(turn.dq, 0, q, 0, q, 0); quatNormalizeInto(q, 0); }
      frames++;
    }
    expect(turn.ended).toBe('arrived');
    expect(angleOf(q, to.q)).toBeLessThan(1e-7);
  });

  it('never turns back: if something carried the globe further than the plan, it waits for the plan to catch up', () => {
    const q = new Float64Array(IDENTITY);
    const far = { x: 1, y: 0, z: 0, path: place.path };
    const to = bringView(viewOf(q, 0, 1, true, 1), far, 1, true);
    const turn = new NavTurn();
    turn.begin(to, q, 0);
    // Put the globe three quarters of the way there before the plan has moved at all.
    const conj = [-q[0]!, -q[1]!, -q[2]!, q[3]!];
    const whole = quatMulInto(to.q, 0, conj, 0, new Float64Array(4));
    const part = quatAxisAngleInto(whole[0]!, whole[1]!, whole[2]!, 0.75 * 2 * Math.acos(whole[3]!), new Float64Array(4));
    quatMulInto(part, 0, q, 0, q, 0);
    expect(turn.step(FRAME, q, 0, false)).toBe(false);
    expect([...turn.dq]).toEqual([0, 0, 0, 1]);
    fly(turn, q, 60);
    expect(turn.ended).toBe('arrived');
  });

  it('under reduced motion it is a cut: one step, and there', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const to = bringView(viewOf(q, 0, -1, true, 1), place, -1, true);
    const turn = new NavTurn();
    turn.begin(to, q, 0, true);
    expect(turn.step(FRAME, q, 0, false)).toBe(true);
    quatMulInto(turn.dq, 0, q, 0, q, 0);
    expect(turn.ended).toBe('arrived');
    expect(angleOf(q, to.q)).toBeLessThan(1e-7);
  });

  it('marks its destination while in flight and for a moment after, brightest for the first two steps', () => {
    const q = quat(0.3, 1, -0.2, 2.1);
    const turn = new NavTurn();
    expect(turn.marked).toBe(false);
    turn.begin(bringView(viewOf(q, 0, -1, true, 1), place, -1, true), q, 0);
    expect(turn.marked).toBe(true);
    expect([...turn.dir]).toEqual([place.x, place.y, place.z]);
    fly(turn, q, 60);
    expect(turn.marked).toBe(true);
    expect(turn.sinceEnd).toBe(0);
    turn.step(NAV.flashMs - 1, q, 0, false);
    expect(turn.sinceEnd).toBeLessThan(NAV.flashMs);
    turn.step(NAV.settleMs + 2, q, 0, false);
    expect(turn.marked).toBe(false);
  });

  it('allocates nothing in the frame loop: 60,000 steps in flight and 60,000 at rest, batch after batch', () => {
    /** The median move of the heap over seven batches of `frames` calls, after warming up (test/workbench-motion.test.ts). */
    const heapMoved = (frames: number, body: () => void): number => {
      for (let i = 0; i < frames; i++) body();
      const moves: number[] = [];
      for (let batch = 0; batch < 7; batch++) {
        const before = getHeapStatistics().used_heap_size;
        for (let i = 0; i < frames; i++) body();
        moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
      }
      return moves.sort((x, y) => x - y)[3]!;
    };
    const q = quat(0.3, 1, -0.2, 2.1);
    const turn = new NavTurn();
    const to = bringView(viewOf(q, 0, -1, true, 1), place, -1, true);
    turn.begin(to, q, 0);
    // Something keeps throwing the globe far from where the turn is going, so it is in flight on all but a handful of these steps.
    const away = quat(0.2, -1, 0.1, 2.5);
    let inFlight = 0, steps = 0;
    const flying = heapMoved(60_000, () => {
      quatMulInto(away, 0, q, 0, q, 0);
      // It lands on its target now and then all the same: asked again at once (an event, and it too leaves nothing behind).
      if (!turn.active) turn.begin(to, q, 0);
      turn.reg[0] = FRAME;
      if (turn.stepR(q, 0, false)) quatMulInto(turn.dq, 0, q, 0, q, 0);
      quatNormalizeInto(q, 0);
      if (turn.active) inFlight++;
      steps++;
    });
    expect(inFlight / steps).toBeGreaterThan(0.95);
    // One 16-byte number a frame would be a megabyte a batch.
    expect(flying).toBeLessThan(64 * 1024);
    turn.cancel();
    const resting = heapMoved(60_000, () => { turn.reg[0] = FRAME; turn.stepR(q, 0, false); });
    expect(resting).toBeLessThan(64 * 1024);
  });
});

/* ────────────────────────── the thread and the stations ────────────────────────── */

const viewAt = (yawDeg: number, path: string | null = null, radius = 1): NavView => viewOf(quat(0, 1, 0, yawDeg * DEG), 0, -1, true, radius, path);

describe('the thread: where he has been this visit, with BACK', () => {
  const bring = (state: NavState, from: NavView, spoken: string) => navReduce(state, { type: 'bring', from, place: one(spoken), mirror: -1, inside: true });

  it('a bring leaves where he was on the thread, and BACK takes him there again, newest first', () => {
    const start = viewAt(10);
    const a = bring(initialNav(), start, 'gesture o s');
    expect(a.say).toBe('Bringing gesture-os.ts.');
    expect(a.turn?.path).toBe('c:/dev/skynetos/packages/shared/gesture-os.ts');
    expect(a.state.thread).toEqual([start]);
    expect(a.state.going).toEqual(a.turn);
    const arrived = navReduce(a.state, { type: 'ended', how: 'arrived' }).state;
    expect(arrived.here).toEqual(a.turn);
    expect(arrived.going).toBeNull();
    // From there, to another place.
    const b = bring(arrived, a.turn!, 'phantom os');
    expect(b.state.thread).toEqual([start, a.turn]);
    const there = navReduce(b.state, { type: 'ended', how: 'arrived' }).state;
    // Back: to the place before, then to where the visit began, then no further.
    const back1 = navReduce(there, { type: 'back' });
    expect(back1.turn).toEqual(a.turn);
    expect(back1.say).toBe('Back to gesture-os.ts.');
    expect(back1.state.thread).toEqual([start]);
    const back2 = navReduce(navReduce(back1.state, { type: 'ended', how: 'arrived' }).state, { type: 'back' });
    expect(back2.turn).toEqual(start);
    expect(back2.say).toBe('Back.');
    const home = navReduce(back2.state, { type: 'ended', how: 'arrived' }).state;
    const end = navReduce(home, { type: 'back' });
    expect(end.turn).toBeUndefined();
    expect(end.refused).toBe('THE THREAD ENDS HERE — THIS IS WHERE THE VISIT BEGAN');
    // Refused: nothing changed.
    expect(end.state).toBe(home);
  });

  it('is bounded: the oldest place falls off the end', () => {
    let state = initialNav();
    for (let i = 0; i < NAV.threadMax + 9; i++) {
      const step = navReduce(state, { type: 'bring', from: viewAt(i * 7), place: one(i % 2 ? 'gesture o s' : 'phantom os'), mirror: -1, inside: true });
      state = navReduce(step.state, { type: 'ended', how: 'arrived' }).state;
    }
    expect(state.thread.length).toBe(NAV.threadMax);
    // The newest are kept: the last view he left is the last on the thread.
    expect(state.thread[state.thread.length - 1]).toEqual(viewAt((NAV.threadMax + 8) * 7));
    expect(state.thread[0]).toEqual(viewAt(9 * 7));
  });

  it('a place already in front of him turns nothing and adds nothing', () => {
    const place = one('gesture o s');
    const facing = bringView(viewAt(40), place, -1, true);
    const step = navReduce(initialNav(), { type: 'bring', from: facing, place, mirror: -1, inside: true });
    expect(step.turn).toBeUndefined();
    expect(step.say).toBe('gesture-os.ts is in front of you.');
    expect(step.state.thread).toEqual([]);
    expect(step.state.here?.path).toBe(place.path);
  });

  it('going inside begins a visit: the thread starts again from nothing, and the stations stay', () => {
    const saved = navReduce(initialNav(), { type: 'station', n: 2, save: true, from: viewAt(30), at: 5 }).state;
    const walked = navReduce(bring(saved, viewAt(0), 'handoff').state, { type: 'ended', how: 'arrived' }).state;
    expect(walked.thread.length).toBe(1);
    const again = navReduce(walked, { type: 'enter' }).state;
    expect(again.thread).toEqual([]);
    expect(again.here).toBeNull();
    expect(again.stations[1]).not.toBeNull();
  });

  it('a hand that takes the globe mid-turn ends it in words, and he is then nowhere in particular', () => {
    const going = bring(initialNav(), viewAt(0), 'handoff').state;
    const held = navReduce(going, { type: 'ended', how: 'held' });
    expect(held.say).toBe('YOUR HAND HAS THE GLOBE — THE TURN STOPPED');
    expect(held.state.going).toBeNull();
    expect(held.state.here).toBeNull();
    // Where he came from is still on the thread: BACK still works.
    expect(navReduce(held.state, { type: 'back' }).turn).toEqual(viewAt(0));
    // Steering by himself after arriving: he is no longer "here".
    const arrived = navReduce(going, { type: 'ended', how: 'arrived' }).state;
    expect(navReduce(arrived, { type: 'steered' }).state.here).toBeNull();
  });

  it('the thread can be put away and brought back, and says so', () => {
    const off = navReduce(initialNav(), { type: 'thread', on: false });
    expect(off.state.threadOn).toBe(false);
    expect(off.say).toBe('Thread off.');
    expect(navReduce(off.state, { type: 'thread', on: false }).say).toBe('The thread is off already.');
    expect(navReduce(off.state, { type: 'thread', on: true }).state.threadOn).toBe(true);
  });

  it('is handed to the layer as points on the map: each place he was, then where he is or is going', () => {
    const start = viewAt(10);
    const going = bring(initialNav(), start, 'gesture o s').state;
    const out = new Float32Array(3 * (NAV.threadMax + 1));
    expect(threadPoints(going, out)).toBe(2);
    expect([...out.slice(0, 3)].map((v) => +v.toFixed(5))).toEqual(start.dir.map((v) => +v.toFixed(5)));
    const place = one('gesture o s');
    expect(out[3]).toBeCloseTo(place.x, 6); expect(out[4]).toBeCloseTo(place.y, 6); expect(out[5]).toBeCloseTo(place.z, 6);
    expect(threadPoints(initialNav(), out)).toBe(0);
    // A buffer too small takes what fits and no more.
    expect(threadPoints(going, new Float32Array(3))).toBe(1);
  });
});

describe('stations: eight remembered views', () => {
  it('saves the view as it stands, goes back to it by number, and hands main the file to keep', () => {
    const here = viewAt(72, null, 1.8);
    const saved = navReduce(initialNav(), { type: 'station', n: 3, save: true, from: here, at: 1_700_000_000_123 });
    expect(saved.say).toBe('Station three saved.');
    expect(saved.save).toEqual({ v: STATIONS_VERSION, stations: saved.state.stations });
    expect(saved.state.stations.length).toBe(NAV.stations);
    expect(saved.state.stations[2]).toEqual({ ...here, savedAt: 1_700_000_000_123 });
    const go = navReduce(saved.state, { type: 'station', n: 3, from: viewAt(-100), at: 0 });
    expect(go.say).toBe('Station three.');
    expect(go.turn).toEqual(here);
    // Going to a station is going somewhere: where he was is on the thread.
    expect(go.state.thread).toEqual([viewAt(-100)]);
    // Already there.
    expect(navReduce(saved.state, { type: 'station', n: 3, from: here, at: 0 }).say).toBe('This is station three.');
  });

  it('remembers what a view was OF when a deed brought him to it, and names nothing he only steered to', () => {
    const place = one('gesture o s');
    const from = viewAt(0);
    const arrived = navReduce(navReduce(initialNav(), { type: 'bring', from, place, mirror: -1, inside: true }).state, { type: 'ended', how: 'arrived' }).state;
    const of = navReduce(arrived, { type: 'station', n: 1, save: true, from: { ...arrived.here!, path: null }, at: 9 });
    expect(of.state.stations[0]?.path).toBe(place.path);
    const steered = navReduce(navReduce(arrived, { type: 'steered' }).state, { type: 'station', n: 1, save: true, from: viewAt(123), at: 9 });
    expect(steered.state.stations[0]?.path).toBeNull();
  });

  it('refuses in words: an empty station, a ninth, a zeroth; and says when one is replaced', () => {
    expect(navReduce(initialNav(), { type: 'station', n: 4, from: viewAt(0), at: 0 }).refused).toBe('STATION 4 IS EMPTY — SAY "SAVE STATION FOUR" TO KEEP THIS VIEW THERE');
    for (const n of [0, 9, 12, -1, Number.NaN]) {
      const step = navReduce(initialNav(), { type: 'station', n, save: true, from: viewAt(0), at: 0 });
      expect(step.refused, String(n)).toBe('THERE ARE 8 STATIONS — ONE TO EIGHT');
      expect(step.save).toBeUndefined();
    }
    const once = navReduce(initialNav(), { type: 'station', n: 8, save: true, from: viewAt(0), at: 1 }).state;
    expect(navReduce(once, { type: 'station', n: 8, save: true, from: viewAt(50), at: 2 }).say).toBe('Station eight replaced.');
  });

  it('a station whose place has left the map is listed broken, never dropped, and its view still stands', () => {
    const place = one('handoff');
    const station = { ...bringView(viewAt(0), place, -1, true), savedAt: 1 };
    expect(stationBroken(station, INDEX)).toBe(false);
    const without = navIndex(mapOf(PATHS.filter((p) => p !== place.path)));
    expect(stationBroken(station, without)).toBe(true);
    expect(stationBroken({ ...station, path: null }, without)).toBe(false);
    expect(stationBroken(null, without)).toBe(false);
    const state = navReduce(initialNav(), { type: 'stations', file: { v: STATIONS_VERSION, stations: [station] } }).state;
    expect(state.stations.length).toBe(NAV.stations);
    expect(navReduce(state, { type: 'station', n: 1, from: viewAt(170), at: 0 }).turn?.q).toEqual(station.q);
  });

  it('reads the file main kept, checked: a wrong shape is refused whole, one bad station is left empty and named', () => {
    expect(readStations(null)).toEqual({ ok: false, reason: 'THE STATIONS FILE IS NOT A STATIONS FILE' });
    expect(readStations({ v: 7, stations: [] })).toEqual({ ok: false, reason: 'THE STATIONS FILE IS VERSION 7 — THIS BUILD READS 1' });
    expect(readStations({ v: STATIONS_VERSION })).toEqual({ ok: false, reason: 'THE STATIONS FILE HAS NO STATIONS' });
    const good = { ...viewAt(33, 'c:/dev/skynetos/handoff.md', 1.5), savedAt: 12 };
    const raw = JSON.parse(JSON.stringify({ v: STATIONS_VERSION, stations: [good, null, { q: [0, 0, 0, 0], radius: 1, dir: [0, 0, 1], path: null }, { q: [0, 0, 0, 1], radius: 'wide', dir: [0, 0, 1], path: null }, 'nonsense'] }));
    const read = readStations(raw);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.file.stations.length).toBe(NAV.stations);
    expect(read.file.stations[0]?.path).toBe('c:/dev/skynetos/handoff.md');
    expect(read.file.stations[0]?.radius).toBe(1.5);
    for (let i = 0; i < 4; i++) expect(read.file.stations[0]!.q[i]!).toBeCloseTo(good.q[i]!, 9);
    expect(read.file.stations.slice(1)).toEqual([null, null, null, null, null, null, null]);
    expect(read.notes).toEqual(['STATION 3 COULD NOT BE READ — IT IS EMPTY NOW', 'STATION 4 COULD NOT BE READ — IT IS EMPTY NOW', 'STATION 5 COULD NOT BE READ — IT IS EMPTY NOW']);
    // What it writes, it reads back.
    const saved = navReduce(initialNav(), { type: 'station', n: 5, save: true, from: viewAt(72, null, 9), at: 3 }).save!;
    const again = readStations(JSON.parse(JSON.stringify(saved)));
    expect(again.ok && again.file.stations[4]?.radius).toBe(2.5);
    expect(again.ok && again.notes).toEqual([]);
    expect(emptyStations().stations).toEqual(new Array(NAV.stations).fill(null));
  });
});

describe('a deed that is navigation\'s, carried out', () => {
  const ctx = { view: viewAt(0), index: INDEX, mirror: -1, inside: true, at: 77 };

  it('bring, back, station and thread are its; every other deed is somebody else\'s', () => {
    const state = initialNav();
    expect(navDeed(state, { deed: 'bring', path: 'C:/dev/SkynetOS/handoff.md' }, ctx)?.turn?.path).toBe('c:/dev/skynetos/handoff.md');
    expect(navDeed(state, { deed: 'station', n: 2, save: true }, ctx)?.state.stations[1]?.savedAt).toBe(77);
    expect(navDeed(state, { deed: 'back' }, ctx)?.refused).toMatch(/THE THREAD ENDS HERE/);
    expect(navDeed(state, { deed: 'thread', on: false }, ctx)?.state.threadOn).toBe(false);
    const others: WorkbenchDeed[] = [
      { deed: 'lens', on: true }, { deed: 'since', on: true }, { deed: 'filter-session', id: null }, { deed: 'go-to-terminal', session: 's' },
      { deed: 'open-in-editor', path: 'c:/dev/skynetos/handoff.md' }, { deed: 'reveal', path: 'c:/dev/skynetos/handoff.md' }, { deed: 'open-node', node: 'n' },
      { deed: 'start-service', node: 'n' }, { deed: 'brief', session: 's', text: 'hello' }
    ];
    for (const deed of others) expect(navDeed(state, deed, ctx), deed.deed).toBeNull();
  });

  it('a path the map does not hold is said, never turned to', () => {
    const step = navDeed(initialNav(), { deed: 'bring', path: 'c:/dev/skynetos/src/gone.ts' }, ctx);
    expect(step?.turn).toBeUndefined();
    expect(step?.refused).toBe('GONE.TS IS NOT ON THE MAP');
  });

  it('outside the globe there is no wall to turn: refused in words, and the thread can still be switched', () => {
    const outside = { ...ctx, inside: false };
    for (const deed of [{ deed: 'bring', path: 'c:/dev/skynetos/handoff.md' }, { deed: 'back' }, { deed: 'station', n: 1 }] as WorkbenchDeed[]) {
      expect(navDeed(initialNav(), deed, outside)?.refused, deed.deed).toBe('GO INSIDE THE GLOBE FIRST — THERE IS NO WALL TO TURN OUT HERE');
    }
    expect(navDeed(initialNav(), { deed: 'thread', on: false }, outside)?.state.threadOn).toBe(false);
  });

  it('views are compared by where they look: apart by the angle between them', () => {
    expect(viewsApartDeg(viewAt(0), viewAt(35))).toBeCloseTo(35, 6);
    expect(viewsApartDeg(viewAt(20), viewAt(20))).toBeCloseTo(0, 5);
  });
});

describe('house rules', () => {
  it('names no clock, starts no timer, and reads nothing but what it is handed', () => {
    for (const file of ['workbench-nav.ts', 'workbench-latch.ts', 'workbench-sentences.ts']) {
      const src = readFileSync(join(__dirname, '../packages/shared', file), 'utf8');
      expect(src, file).not.toMatch(/Date\.now|performance\.\w|setTimeout|setInterval|requestAnimationFrame|new Date|window\.\w|ipcRenderer|require\(|readFile|fetch\(/);
    }
  });
});
