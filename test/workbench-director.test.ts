import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paperFrom } from '../packages/shared/holo-content.js';
import type { HoloAction, HoloItem, HoloScene } from '../packages/shared/holo-scene.js';
import { DIRECTOR, Director, advanceOrbits, createSceneFeed, feedScene, fileOf, folderOf, isFresh, noveltyOf, touchWeight, type Touch } from '../packages/shared/workbench-director.js';
import { GONE, ORBIT_COUNT, ORBIT_MS, OrbitRing, SAT, type OrbitFile } from '../packages/shared/workbench-orbits.js';

/**
 * The small director (docs/14-WORKBENCH.md § The orbit; packages/shared/workbench-director.ts): which
 * touches of a file become a flight into orbit, and when.
 *
 *   - a write beats a read, the first touch of a file beats its tenth;
 *   - a burst in one folder is one flight, and does not empty the ring;
 *   - never more than two flights at once, never two launched together;
 *   - it only watches: offering it anything returns at once and nothing waits on it;
 *   - and the one thing it is fed in the running app is the scene the activity feed pushes.
 */

const file = (name: string, folder = 'c:/dev/p', kind: OrbitFile['kind'] = 'code'): OrbitFile => ({ id: `${folder}/${name}`, name, path: `${folder}/${name}`, kind, lat: 10, lon: 20 });
const touch = (f: OrbitFile, verb: HoloAction = 'read', extra: Partial<Touch> = {}): Touch => ({ file: f, verb, fresh: false, open: false, ...extra });
const fly = (ring: OrbitRing, d: Director, from: number, to: number, stepMs = 1000 / 60, each?: (t: number) => void): void => { for (let t = from; t <= to; t += stepMs) { advanceOrbits(ring, d, t); each?.(t); } };

describe('the score: weight and novelty', () => {
  it('a write beats a read, a document beats a folder, and it is the feed\'s own priority', () => {
    expect(touchWeight('doc', 'write')).toBe(1);
    expect(touchWeight('code', 'edit')).toBeGreaterThan(touchWeight('code', 'read'));
    expect(touchWeight('code', 'read')).toBeGreaterThan(touchWeight('folder', 'read'));
    expect(touchWeight('folder', 'search')).toBeLessThan(0.25);
    expect(noveltyOf(0)).toBe(1);
    expect(noveltyOf(1)).toBe(0.5);
    expect(noveltyOf(9)).toBeCloseTo(0.1, 9);
    expect(folderOf('C:\\dev\\SkynetOS\\src\\a.ts')).toBe('c:/dev/skynetos/src');
    expect(folderOf('c:/dev/skynetos/src/')).toBe('c:/dev/skynetos');
  });

  it('the best of what is waiting flies first: a first write before a tenth read, whatever order they came in', () => {
    const ring = new OrbitRing();
    const d = new Director();
    const old = file('old.ts', 'c:/a');
    // One file flew, and has since been pushed out of the ring by eight others: it has been seen.
    d.offer(touch(old), 0, ring);
    fly(ring, d, 0, 3000);
    expect(ring.slotOf(old.id)).toBeGreaterThanOrEqual(0);
    for (let n = 0; n < 8; n++) ring.admit(file(`n${n}.ts`, `c:/n${n}`), 3000 + n, { flight: false, verb: 'read', active: false });
    fly(ring, d, 3000, 6000);
    expect(ring.slotOf(old.id)).toBe(-1);
    // Two flights in the air, so what comes next has to wait and be chosen between.
    ring.admit(file('x.ts', 'c:/x'), 6000, { flight: true, verb: 'read' });
    ring.admit(file('y.ts', 'c:/y'), 6000, { flight: true, verb: 'read' });
    d.offer(touch(old), 6010, ring);
    d.offer(touch(file('read.ts', 'c:/c')), 6020, ring);
    d.offer(touch(file('fresh.md', 'c:/b', 'doc'), 'write'), 6030, ring);
    expect(d.waiting).toBe(3);
    const order: string[] = [];
    const seen = new Set<string>(ring.files.filter(Boolean).map((f) => f!.id));
    fly(ring, d, 6031, 16_000, 1000 / 60, () => { for (const f of ring.files) if (f && !seen.has(f.id)) { seen.add(f.id); order.push(f.name); } });
    // The write of a document first; then the file never seen before; the one touched before last, though it asked first.
    expect(order).toEqual(['fresh.md', 'read.ts', 'old.ts']);
  });
});

describe('a burst in one folder is one flight', () => {
  it('forty reads in a folder fly one file, count the rest onto its card, and leave the rest of the ring alone', () => {
    const ring = new OrbitRing();
    const d = new Director();
    for (let n = 0; n < 7; n++) ring.admit(file(`kept${n}.ts`, `c:/other/${n}`), 0, { flight: false, verb: 'read', active: false });
    ring.advanceTo(1000);
    let t = 1000;
    for (let n = 0; n < 40; n++) { d.offer(touch(file(`f${n}.ts`, 'c:/dev/burst')), t, ring); advanceOrbits(ring, d, t); t += 60; }
    fly(ring, d, t, t + 4000);
    expect(d.stats.flown).toBe(1);
    expect(d.stats.collapsed).toBe(39);
    expect(d.stats.dropped).toBe(0);
    const inBurst = ring.files.filter((f) => f?.path.startsWith('c:/dev/burst'));
    expect(inBurst).toHaveLength(1);
    expect(ring.burst(ring.slotOf(inBurst[0]!.id))).toBe(39);
    // The seven that were there are all still there.
    expect(ring.files.filter((f) => f?.name.startsWith('kept'))).toHaveLength(7);
    for (let s = 0; s < ORBIT_COUNT; s++) expect(ring.leaving(s)).toBe(GONE.none);
  });

  it('while its one flight is still waiting, the better touch takes it; a pause ends the burst', () => {
    const ring = new OrbitRing();
    const d = new Director();
    // Two flights already in the air: nothing more can launch yet.
    ring.admit(file('a.ts', 'c:/x'), 0, { flight: true, verb: 'read' });
    ring.admit(file('b.ts', 'c:/y'), 0, { flight: true, verb: 'read' });
    d.offer(touch(file('read.ts', 'c:/dev/burst')), 10, ring);
    d.offer(touch(file('written.md', 'c:/dev/burst', 'doc'), 'write'), 200, ring);
    d.offer(touch(file('searched', 'c:/dev/burst', 'folder'), 'search'), 400, ring);
    expect(d.waiting).toBe(1);
    fly(ring, d, 401, 5000);
    expect(ring.slotOf('c:/dev/burst/written.md')).toBeGreaterThanOrEqual(0);
    expect(ring.slotOf('c:/dev/burst/read.ts')).toBe(-1);
    expect(ring.burst(ring.slotOf('c:/dev/burst/written.md'))).toBe(2);
    // The same folder again, well after the burst closed: a burst of its own, with its own flight.
    d.offer(touch(file('later.ts', 'c:/dev/burst')), 5000 + DIRECTOR.burstGapMs + 1, ring);
    expect(d.waiting).toBe(1);
  });
});

describe('never more than two flights, never two launched together', () => {
  it('eight files touched at once in eight folders: two fly at a time, four wait, the worst two are skipped', () => {
    const ring = new OrbitRing();
    const d = new Director();
    const verbs: HoloAction[] = ['write', 'edit', 'run', 'open', 'read', 'read', 'browse', 'search'];
    verbs.forEach((verb, n) => d.offer(touch(file(`f${n}.ts`, `c:/dev/d${n}`, verb === 'browse' || verb === 'search' ? 'folder' : 'code'), verb), 0, ring));
    expect(d.waiting).toBe(DIRECTOR.queue);
    expect(d.stats.dropped).toBe(4);
    let most = 0;
    const launches: number[] = [];
    let flown = 0;
    fly(ring, d, 0, 12_000, 1000 / 120, (t) => {
      most = Math.max(most, ring.flights);
      if (d.stats.flown > flown) { flown = d.stats.flown; launches.push(t); }
    });
    expect(most).toBe(DIRECTOR.maxFlights);
    expect(d.stats.flown).toBe(4);
    for (let k = 1; k < launches.length; k++) expect(launches[k]! - launches[k - 1]!).toBeGreaterThanOrEqual(DIRECTOR.launchGapMs - 1e-6);
    // What flew is the best four: the write, the edit, the run and the open.
    expect(ring.files.filter(Boolean).map((f) => f!.name).sort()).toEqual(['f0.ts', 'f1.ts', 'f2.ts', 'f3.ts']);
    // The third waited for one of the first two to dock.
    expect(launches[2]!).toBeGreaterThanOrEqual(ORBIT_MS.reach + ORBIT_MS.latch + ORBIT_MS.lift);
  });

  it('one that has waited four seconds has missed its moment: it joins the ring without a flight', () => {
    const ring = new OrbitRing();
    const d = new Director();
    // Two held open by a feed that never says they are finished: nothing else can launch for six seconds.
    ring.admit(file('a.ts', 'c:/x'), 0, { flight: true, verb: 'write', open: true });
    ring.admit(file('b.ts', 'c:/y'), 0, { flight: true, verb: 'write', open: true });
    d.offer(touch(file('late.ts', 'c:/z')), 100, ring);
    fly(ring, d, 100, 100 + DIRECTOR.staleMs + 100);
    const slot = ring.slotOf('c:/z/late.ts');
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(d.stats.stale).toBe(1);
    expect(d.stats.flown).toBe(0);
    expect(ring.flown(slot)).toBe(false);
    expect(ring.lifted(slot, 5000)).toBe(1);
  });

  it('a file already in orbit needs no flight: it is marked, and reached by a tendril if two are not out already', () => {
    const ring = new OrbitRing();
    const d = new Director();
    for (let n = 0; n < 4; n++) ring.admit(file(`f${n}.ts`, `c:/d${n}`), 0, { flight: false, verb: 'read', active: false });
    ring.advanceTo(1000);
    d.focusId = 'c:/d0/f0.ts';
    for (let n = 0; n < 4; n++) d.offer(touch(file(`f${n}.ts`, `c:/d${n}`), 'edit'), 1000 + n, ring);
    expect(d.waiting).toBe(0);
    expect(d.stats.touched).toBe(4);
    expect(d.stats.linked).toBe(DIRECTOR.maxLinks);
    expect(ring.links(1200)).toBe(DIRECTOR.maxLinks);
    expect(ring.flights).toBe(0);
    // Only what the feed is on now is being worked on; the others were touched and let go.
    expect([0, 1, 2, 3].map((n) => ring.active(ring.slotOf(`c:/d${n}/f${n}.ts`)))).toEqual([true, false, false, false]);
    for (let n = 0; n < 4; n++) expect(ring.verb(ring.slotOf(`c:/d${n}/f${n}.ts`))).toBe('edit');
  });
});

describe('it only watches', () => {
  it('ten thousand touches in one breath: every offer returns, the queue never grows, nothing is awaited', () => {
    const ring = new OrbitRing();
    const d = new Director();
    const started = performance.now();
    for (let n = 0; n < 10_000; n++) {
      const out = d.offer(touch(file(`f${n}.ts`, `c:/dev/d${n % 500}`), n % 3 ? 'read' : 'write'), n * 0.01, ring);
      expect(out).toBeUndefined();
      expect(d.waiting).toBeLessThanOrEqual(DIRECTOR.queue);
    }
    // Arithmetic on a handful of numbers: generous even for a loaded machine.
    expect(performance.now() - started).toBeLessThan(2000);
    expect(d.stats.offered).toBe(10_000);
    fly(ring, d, 100, 20_000);
    expect(ring.count).toBeLessThanOrEqual(ORBIT_COUNT);
    expect(d.waiting).toBe(0);
  });

  it('has no way to answer: no promise, no callback, no channel, no clock of its own', () => {
    const src = readFileSync('packages/shared/workbench-director.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const banned of ['async ', 'await ', 'Promise', 'setTimeout', 'setInterval', 'Date.now', 'performance.', 'window.', 'ipc', 'require(']) expect(src, banned).not.toContain(banned);
    // Nothing in it is given a function to call back.
    expect(src).not.toMatch(/offer\([^)]*=>/);
  });

  it('the same touches at the same times fly the same files at 30, 60 and 144 frames a second', () => {
    const run = (fps: number) => {
      const ring = new OrbitRing();
      const d = new Director();
      const script: [number, Touch][] = [];
      for (let n = 0; n < 14; n++) script.push([n * 730 + 13, touch(file(`f${n}.ts`, `c:/dev/d${n % 5}`), n % 4 === 0 ? 'write' : 'read')]);
      let next = 0;
      for (let frame = 0; frame * (1000 / fps) <= 16_000; frame++) {
        const t = frame * (1000 / fps);
        // A scene arrives between two frames: it is offered at its own time, whenever the next frame is drawn.
        while (next < script.length && script[next]![0] <= t) { advanceOrbits(ring, d, script[next]![0]); d.offer(script[next]![1], script[next]![0], ring); next++; }
        advanceOrbits(ring, d, t);
      }
      advanceOrbits(ring, d, 16_000);
      return { snap: ring.snapshot(), stats: { ...d.stats } };
    };
    const a = run(30), b = run(60), c = run(144);
    for (const other of [b, c]) {
      expect(other.stats).toEqual(a.stats);
      expect(other.snap.files.map((f) => f?.id)).toEqual(a.snap.files.map((f) => f?.id));
      expect([...other.snap.flags]).toEqual([...a.snap.flags]);
      for (let k = 0; k < a.snap.numbers.length; k++) expect(other.snap.numbers[k]).toBeCloseTo(a.snap.numbers[k]!, 6);
    }
  });
});

describe('what it is fed: the scene the activity feed pushes, and nothing else', () => {
  const item = (n: number, extra: Partial<HoloItem> = {}): HoloItem => ({ id: `c:/dev/p/d${n}/f${n}.ts`, path: `c:/dev/p/d${n}/f${n}.ts`, name: `f${n}.ts`, kind: 'code', lat: n, lon: n * 3, priority: 1, lastSeen: 1000 + n, ...extra });
  const scene = (recent: number[], focus: number | null, action: HoloAction = 'read', extra: Partial<HoloScene> = {}): HoloScene => ({
    orbit: recent.map((n) => item(n)),
    focus: focus === null ? null : { item: item(focus), content: paperFrom(`file ${focus}`, `f${focus}.ts`), since: 5000 + focus, action },
    queue: 0, sessions: [], ...extra
  });

  it('the first scene is simply what is there: the eight most recent, in the feed\'s order, with no flights', () => {
    const ring = new OrbitRing();
    const d = new Director();
    const feed = createSceneFeed();
    feedScene(feed, scene([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], 12, 'edit'), 100, ring, d);
    expect(ring.count).toBe(8);
    expect(ring.flights).toBe(0);
    expect(d.stats.offered).toBe(0);
    expect(ring.files.filter(Boolean).map((f) => f!.name).sort()).toEqual([5, 6, 7, 8, 9, 10, 11, 12].map((n) => `f${n}.ts`).sort());
    // What the feed is on is being worked on; the rest are idle.
    const focus = ring.slotOf(item(12).id);
    expect(ring.active(focus)).toBe(true);
    expect(ring.verb(focus)).toBe('edit');
    expect(ring.files.filter((f, s) => f && ring.active(s))).toHaveLength(1);
    advanceOrbits(ring, d, 100 + ORBIT_MS.seed);
    for (let s = 0; s < ORBIT_COUNT; s++) expect(ring.phase(s)).toBe(SAT.orbit);
    // The next arrival sends home the one the feed listed last: the oldest.
    feedScene(feed, scene([13, 12, 11, 10, 9, 8, 7, 6, 5], 13), 3000, ring, d);
    advanceOrbits(ring, d, 3100);
    expect(ring.slotOf(item(5).id)).toBe(-1);
    expect(ring.leavers.find(Boolean)?.id).toBe(item(5).id);
  });

  it('a new focus is a touch; the same focus pushed again is not; the focus moving on is the end of it', () => {
    const ring = new OrbitRing();
    const d = new Director();
    const feed = createSceneFeed();
    feedScene(feed, scene([1], 1), 0, ring, d);
    feedScene(feed, scene([2, 1], 2, 'write'), 3000, ring, d);
    expect(d.stats.offered).toBe(1);
    // Main pushes the scene again when more of the file has been read: the same focus, no new touch.
    const again = scene([2, 1], 2, 'write');
    again.focus!.content = paperFrom('more of it', 'f2.ts');
    feedScene(feed, again, 3400, ring, d);
    expect(d.stats.offered).toBe(1);
    advanceOrbits(ring, d, 3500);
    const two = ring.slotOf(item(2).id);
    expect(ring.phase(two)).toBe(SAT.latch);
    expect(ring.active(two)).toBe(true);
    expect(ring.active(ring.slotOf(item(1).id))).toBe(false);
    // The feed lets go of it: it is no longer being written.
    feedScene(feed, scene([2, 1], null), 9000, ring, d);
    expect(ring.active(two)).toBe(false);
    expect(ring.settledAt(two)).toBe(9000);
    expect(d.focusId).toBeNull();
    // And back to it, later: a touch again.
    const back = scene([2, 1], 2, 'read');
    back.focus!.since = 20_000;
    feedScene(feed, back, 20_000, ring, d);
    expect(d.stats.offered).toBe(2);
    expect(d.stats.touched).toBe(1);
  });

  it('a different session filter is a different state: what it does not list dissolves, what it does is simply there', () => {
    const ring = new OrbitRing();
    const d = new Director();
    const feed = createSceneFeed();
    feedScene(feed, scene([4, 3, 2, 1], 4), 0, ring, d);
    advanceOrbits(ring, d, 2000);
    feedScene(feed, scene([9, 8, 2], null, 'read', { filter: 'session-b' }), 2000, ring, d);
    expect(ring.files.filter(Boolean).map((f) => f!.name).sort()).toEqual(['f2.ts', 'f8.ts', 'f9.ts']);
    expect(ring.flights).toBe(0);
    expect(ring.leavers.filter(Boolean)).toHaveLength(3);
    for (let s = 0; s < ORBIT_COUNT; s++) if (ring.leavers[s]) expect(ring.leaving(s)).toBe(GONE.dismiss);
    expect(d.stats.offered).toBe(0);
  });

  it('NEW comes from the file\'s own birth, as main read it, and from nothing else', () => {
    expect(isFresh(item(1, { born: 9_000 }), 10_000)).toBe(true);
    expect(isFresh(item(1, { born: 10_000 - DIRECTOR.freshMs - 1 }), 10_000)).toBe(false);
    expect(isFresh(item(1), 10_000)).toBe(false);
    expect(isFresh(item(1, { born: Number.NaN }), 10_000)).toBe(false);
    expect(fileOf(item(3, { moon: 'build', icon: 'data:image/png;base64,AA' }))).toEqual({ id: item(3).id, name: 'f3.ts', path: item(3).path, kind: 'code', lat: 3, lon: 9, moon: 'build' });
    const ring = new OrbitRing();
    const d = new Director();
    const feed = createSceneFeed();
    feedScene(feed, scene([1], 1), 0, ring, d);
    const made = scene([2, 1], 2, 'write');
    made.focus!.item.born = made.focus!.since - 300;
    feedScene(feed, made, 3000, ring, d);
    advanceOrbits(ring, d, 3200);
    expect(ring.fresh(ring.slotOf(item(2).id))).toBe(true);
    expect(ring.fresh(ring.slotOf(item(1).id))).toBe(false);
  });
});
