/**
 * WHOSE MAP, the map's side of it: what the store remembers and writes
 * (src/main/services/globe-atlas-store.ts), what the window will accept of it
 * (packages/shared/workbench-slots.ts `snapshotOf`, `readWorldSnapshot`), and when the window is sent
 * it (src/main/services/workbench-world.ts: a globe inside in the ordinary window gets the map too).
 *
 * The decisions about whose touch a change is are held in test/workbench-sources.test.ts. Electron
 * and the settings are stand-ins; the disk is a real temporary folder.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => disk.userData } }));
// RESTATED (review 4, 2026-11-30): the map places a board node's path only when it lies under a TRUSTED ROOT (a node bound
// to a key, or to a folder outside every root, used to go on the map untested). So the settings stand-in now has trusted
// roots: the made-up drives these tests bind nodes on, and the temporary folder. test/review4-paths.test.ts holds the refusals.
vi.mock('../src/main/services/settings.js', async () => {
  const os = await import('node:os');
  return { getSettings: () => ({ devRoots: ['C:/dev'] }), trustedRoots: () => ['c:/dev', 'q:', os.tmpdir().replace(/\\/g, '/').toLowerCase()] };
});

import {
  SlotTable, WORLD_NODES_MAX, WORLD_NODE_ID_MAX, WORLD_SLOTS, WORLD_STAMP_MAX, WORLD_STAMP_MIN, isWorldNodeId, isWorldStamp, readWorldSnapshot, slotGraph, snapshotOf,
  type WorldSnapshot
} from '../packages/shared/workbench-slots.js';
import { insideAfter, workbenchHasHands, type WorkbenchRequest } from '../packages/shared/workbench-layout.js';
import { createWorkbenchWorld, initWorkbenchWorld, workbenchWorldFollow, type WorkbenchWorldDeps } from '../src/main/services/workbench-world.js';

type Store = typeof import('../src/main/services/globe-atlas-store.js');

const T0 = 1_795_000_000_000;
const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const wire = (snapshot: WorldSnapshot): Record<string, unknown> => JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;

/* ────────────────────────── the store ────────────────────────── */

describe('the store remembers whose touch each file carries', () => {
  const stores: Store[] = [];
  // 2026-11-30: the map takes no agent's path until it has a gate (services/path-admit.ts). Here every path is a place;
  // test/review3-claims.test.ts holds the gate itself.
  const fresh = async (): Promise<Store> => { vi.resetModules(); const store: Store = await import('../src/main/services/globe-atlas-store.js'); store.setAtlasGate(() => true); stores.push(store); return store; };
  const atlasFile = (): string => join(disk.userData, 'globe-atlas.json');
  const of = (store: Store, path: string, now = T0) => store.worldSnapshot(now).entries.find((e) => e.path === norm(path));

  beforeEach(() => { disk.userData = mkdtempSync(join(tmpdir(), 'skynetos-whose-')); });
  afterEach(() => { for (const store of stores.splice(0)) store.flushAtlas(); rmSync(disk.userData, { recursive: true, force: true }); rmSync(`${disk.userData}-work`, { recursive: true, force: true }); });

  it('an agent\'s WRITE is stamped and its read is not; a write to a path with no slot waits for the path to be placed', async () => {
    const store = await fresh();
    // A read that reached the centre: on the map, used, and no stamp.
    store.pinFor('C:/dev/Thing/src/read.ts', T0);
    expect(of(store, 'C:/dev/Thing/src/read.ts')).toEqual({ slot: of(store, 'C:/dev/Thing/src/read.ts')!.slot, path: 'c:/dev/thing/src/read.ts', lastUsed: T0, useCount: 1 });
    // The same file is then written: stamped, and it counts as a use.
    expect(store.markAgentWrite('C:\\dev\\Thing\\src\\read.ts', T0 + 4000)).toBe(true);
    expect(of(store, 'C:/dev/Thing/src/read.ts')).toMatchObject({ agentAt: T0 + 4000, lastUsed: T0 + 4000, useCount: 2 });
    // An older write reported late never moves the stamp back.
    expect(store.markAgentWrite('C:/dev/Thing/src/read.ts', T0 + 1000)).toBe(false);
    expect(of(store, 'C:/dev/Thing/src/read.ts')!.agentAt).toBe(T0 + 4000);

    // A write the scheduler has not shown yet: no slot is taken here, and nothing is lost.
    const size = store.mapPaths().length;
    expect(store.markAgentWrite('C:/dev/Thing/src/new.ts', T0 + 5000)).toBe(false);
    expect(store.mapPaths()).toHaveLength(size);
    expect(store.onMap('C:/dev/Thing/src/new.ts')).toBe(false);
    store.pinFor('C:/dev/Thing/src/new.ts', T0 + 5000);
    expect(of(store, 'C:/dev/Thing/src/new.ts')).toMatchObject({ agentAt: T0 + 5000, lastUsed: T0 + 5000, useCount: 1 });

    // Refused: a moon's file (no slot to carry it), and a time that is not one.
    expect(store.markAgentWrite('C:/dev/Thing/node_modules/x/index.js', T0)).toBe(false);
    expect(store.markAgentWrite('C:/dev/Thing/src/read.ts', Number.NaN)).toBe(false);
    expect(store.markAgentWrite('C:/dev/Thing/src/read.ts', 12)).toBe(false);
    expect(store.markOwnChange('C:/dev/Thing/src/read.ts', WORLD_STAMP_MAX + 1)).toBe(false);
    expect(of(store, 'C:/dev/Thing/src/read.ts')).not.toHaveProperty('youAt');
  });

  it('his own change is stamped on a file the map has; a file it has never seen takes a slot only when told to', async () => {
    const store = await fresh();
    store.pinFor('C:/dev/Thing/src/a.ts', T0);
    expect(store.markOwnChange('C:/dev/Thing/src/a.ts', T0 + 9000.4)).toBe(true);
    expect(of(store, 'C:/dev/Thing/src/a.ts')).toMatchObject({ youAt: T0 + 9000, lastUsed: T0 + 9000, useCount: 2 });
    expect(of(store, 'C:/dev/Thing/src/a.ts')).not.toHaveProperty('agentAt');
    // Never seen: left alone without `claim` (the flood limit said no), placed with it.
    expect(store.markOwnChange('C:/dev/Thing/src/b.ts', T0 + 9000)).toBe(false);
    expect(store.onMap('C:/dev/Thing/src/b.ts')).toBe(false);
    expect(store.markOwnChange('C:/dev/Thing/src/b.ts', T0 + 9000, true)).toBe(true);
    expect(of(store, 'C:/dev/Thing/src/b.ts')).toMatchObject({ youAt: T0 + 9000, lastUsed: T0 + 9000, useCount: 1 });
    // Build output is on a moon: it is never placed on the terrain, whoever asks.
    expect(store.markOwnChange('C:/dev/Thing/dist/app.js', T0 + 9000, true)).toBe(false);
    expect(store.onMap('C:/dev/Thing/dist/app.js')).toBe(false);
    // Both on one file.
    store.markAgentWrite('C:/dev/Thing/src/a.ts', T0 + 20_000);
    expect(of(store, 'C:/dev/Thing/src/a.ts')).toMatchObject({ youAt: T0 + 9000, agentAt: T0 + 20_000, lastUsed: T0 + 20_000 });
  });

  it('the stamps survive a restart, in the same file, written by the same write', async () => {
    const store = await fresh();
    store.pinFor('C:/dev/Thing/src/a.ts', T0);
    store.pinFor('C:/dev/Thing/src/b.ts', T0);
    store.pinFor('C:/dev/Thing/src/plain.ts', T0);
    store.markAgentWrite('C:/dev/Thing/src/a.ts', T0 + 1000);
    store.markOwnChange('C:/dev/Thing/src/a.ts', T0 + 2000);
    store.markOwnChange('C:/dev/Thing/src/b.ts', T0 + 3000);
    store.flushAtlas();
    const stored = JSON.parse(readFileSync(atlasFile(), 'utf8'));
    expect(Object.keys(stored).sort()).toEqual(['moons', 'n', 'roots', 'slots', 'v', 'who']);
    expect(stored.v).toBe(2);
    // Per path: the agent's stamp, then his; 0 is "not known". A file nobody stamped is not in it.
    expect(stored.who).toEqual({ 'c:/dev/thing/src/a.ts': [T0 + 1000, T0 + 2000], 'c:/dev/thing/src/b.ts': [0, T0 + 3000] });
    const before = store.worldSnapshot(T0 + 5000).entries;

    const again = await fresh();
    expect(again.worldSnapshot(T0 + 5000).entries).toEqual(before);
    expect(of(again, 'C:/dev/Thing/src/a.ts')).toMatchObject({ agentAt: T0 + 1000, youAt: T0 + 2000 });
    expect(of(again, 'C:/dev/Thing/src/b.ts')).toMatchObject({ youAt: T0 + 3000 });
    expect(of(again, 'C:/dev/Thing/src/b.ts')).not.toHaveProperty('agentAt');
    expect(of(again, 'C:/dev/Thing/src/plain.ts')).not.toHaveProperty('youAt');
  });

  it('an OLDER file, written before the stamps existed, loads unchanged: the same slots, no stamp, and it is not rewritten for it', async () => {
    // Exactly what the store wrote on 2026-11-30: v 2, the slots, the moons, the roots. No `who`.
    const older = { v: 2, n: 4096, slots: [['c:/dev/thing/src/a.ts', 100, T0 - 9000, T0 - 5000, 3], ['c:/dev/thing/src/b.ts', 101, T0 - 8000, T0 - 8000, 1], ['c:/dev/thing/docs', 2000, T0 - 7000, T0 - 7000, 1]], moons: { 'c:/dev/thing/node_modules/x/index.js': { lat: 12.345, lon: -67.891, firstSeen: 5 } }, roots: ['c:/dev/thing'] };
    const text = `${JSON.stringify(older)}\n`;
    writeFileSync(atlasFile(), text, 'utf8');
    const store = await fresh();
    const snap = store.worldSnapshot(T0);
    expect(snap.entries).toEqual([
      { slot: 100, path: 'c:/dev/thing/src/a.ts', lastUsed: T0 - 5000, useCount: 3 },
      { slot: 101, path: 'c:/dev/thing/src/b.ts', lastUsed: T0 - 8000, useCount: 1 },
      { slot: 2000, path: 'c:/dev/thing/docs', lastUsed: T0 - 7000, useCount: 1 }
    ]);
    expect(snap.roots).toEqual(['c:/dev/thing']);
    expect(store.pinFor('C:/dev/Thing/node_modules/x/index.js', T0)).toEqual({ lat: 12.345, lon: -67.891 });
    // Reading it changed nothing, so nothing is written: the file is byte for byte what it was.
    store.flushAtlas();
    expect(readFileSync(atlasFile(), 'utf8')).toBe(text);
    // Used again with no stamp, it is still a file with no `who`: a map nobody stamped is the file it always was.
    store.pinFor('C:/dev/Thing/src/a.ts', T0);
    store.flushAtlas();
    const rewritten = JSON.parse(readFileSync(atlasFile(), 'utf8'));
    expect(Object.keys(rewritten).sort()).toEqual(['moons', 'n', 'roots', 'slots', 'v']);
    expect(rewritten.slots).toContainEqual(['c:/dev/thing/src/a.ts', 100, T0 - 9000, T0, 4]);
    // The first stamp adds the one field and moves nothing.
    store.markOwnChange('C:/dev/Thing/src/b.ts', T0 + 1000);
    store.flushAtlas();
    const stamped = JSON.parse(readFileSync(atlasFile(), 'utf8'));
    expect(stamped.who).toEqual({ 'c:/dev/thing/src/b.ts': [0, T0 + 1000] });
    expect(stamped.slots.map((row: unknown[]) => [row[0], row[1]])).toEqual([['c:/dev/thing/src/a.ts', 100], ['c:/dev/thing/src/b.ts', 101], ['c:/dev/thing/docs', 2000]]);
    expect(stamped.moons).toEqual(older.moons);
  });

  it('a `who` that has been damaged is passed over stamp by stamp: the map still loads, and nothing bad reaches the window', async () => {
    writeFileSync(atlasFile(), `${JSON.stringify({
      v: 2, n: 4096, slots: [['c:/dev/thing/a.ts', 10, 1, 1, 1], ['c:/dev/thing/b.ts', 11, 1, 1, 1], ['c:/dev/thing/c.ts', 12, 1, 1, 1]],
      who: { 'c:/dev/thing/a.ts': [T0, 'yesterday'], 'c:/dev/thing/b.ts': [-5, 9e99], 'c:/dev/thing/c.ts': 'nobody', 'c:/dev/thing/not-on-the-map.ts': [T0, T0] }
    })}\n`, 'utf8');
    const store = await fresh();
    const entries = store.worldSnapshot(T0).entries;
    expect(entries).toEqual([
      { slot: 10, path: 'c:/dev/thing/a.ts', lastUsed: 1, useCount: 1, agentAt: T0 },
      { slot: 11, path: 'c:/dev/thing/b.ts', lastUsed: 1, useCount: 1 },
      { slot: 12, path: 'c:/dev/thing/c.ts', lastUsed: 1, useCount: 1 }
    ]);
    expect(readWorldSnapshot(wire(store.worldSnapshot(T0))).ok).toBe(true);
    // And a `who` that is not a table at all is no `who`.
    writeFileSync(atlasFile(), `${JSON.stringify({ v: 2, n: 4096, slots: [['c:/dev/thing/a.ts', 10, 1, 1, 1]], who: [1, 2, 3] })}\n`, 'utf8');
    expect((await fresh()).worldSnapshot(T0).entries).toEqual([{ slot: 10, path: 'c:/dev/thing/a.ts', lastUsed: 1, useCount: 1 }]);
  });

  it('the board\'s nodes: each bound path takes a slot and carries the ids; one that does not resolve is there, missing; the list replaces the last', async () => {
    // RESTATED (review 4, 2026-12-01): the repo stood INSIDE the stand-in data folder. The program's own data folder is a
    // credential store, whole, so nothing in it is a place any more: the repo stands beside it.
    const repo = join(`${disk.userData}-work`, 'Repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const store = await fresh();
    const rev = store.worldRev(T0);
    const result = store.setBoardNodes([
      { path: repo, nodes: ['s1_repo'], dir: true, disk: { dir: true } },
      { path: `${repo}\\`, nodes: ['u1_agent', 's1_repo'], dir: true },
      { path: join(repo, 'README.md'), nodes: ['f1_doc'], dir: false, disk: { dir: false } },
      { path: join(repo, 'Vanished'), nodes: ['s2_gone'], dir: true, disk: null },
      { path: join(repo, 'unasked.md'), nodes: ['f2_unasked'], dir: false },
      { path: join(repo, 'build', 'bin', 'player.exe'), nodes: ['f3_built'], dir: false, disk: null },
      { path: join(repo, 'junk.md'), nodes: ['Not An Id', '', 'x'.repeat(WORLD_NODE_ID_MAX + 1)], dir: false },
      { path: '', nodes: ['nowhere'], dir: false }
    ], T0);
    // RESTATED (review 4): and it says what it did NOT place (outside the trusted roots, or a secret). Here, nothing.
    expect(result).toEqual({ placed: 4, moons: [norm(join(repo, 'build', 'bin', 'player.exe'))], skipped: { outside: 0, secret: 0, nodes: { outside: [], secret: [] } } });
    expect(store.worldRev(T0)).not.toBe(rev);
    expect(store.mapPaths().sort()).toEqual([repo, join(repo, 'README.md'), join(repo, 'Vanished'), join(repo, 'unasked.md')].map(norm).sort());
    // Two bindings of one path, spelled two ways: one entry, both ids, in a fixed order. A repo node's folder is its own country's root.
    expect(of(store, repo)).toMatchObject({ dir: true, nodes: ['s1_repo', 'u1_agent'], lastUsed: T0, useCount: 1 });
    expect(store.repoRoots()).toEqual([norm(repo)]);
    expect(of(store, join(repo, 'README.md'))).toMatchObject({ nodes: ['f1_doc'] });
    expect(of(store, join(repo, 'README.md'))).not.toHaveProperty('dir');
    // Missing and never hidden; a folder node that is gone is still a place.
    expect(of(store, join(repo, 'Vanished'))).toMatchObject({ missing: true, dir: true, nodes: ['s2_gone'] });
    // Not asked yet: nothing is claimed about the disk. The next look at the disk finds it gone.
    expect(of(store, join(repo, 'unasked.md'))).not.toHaveProperty('missing');
    expect(await store.refreshWorldFlags(256, T0 + 120_000)).toBeGreaterThan(0);
    expect(of(store, join(repo, 'unasked.md'))).toMatchObject({ missing: true, nodes: ['f2_unasked'] });
    expect(of(store, join(repo, 'Vanished'))).toMatchObject({ missing: true, dir: true });
    // Everything it sends, the window takes.
    const answer = readWorldSnapshot(wire(store.worldSnapshot(T0)));
    expect(answer.ok).toBe(true);

    // The board is edited: one node is gone, one moves to another path.
    const before = store.worldRev(T0);
    store.setBoardNodes([{ path: join(repo, 'docs', 'GUIDE.md'), nodes: ['f1_doc'], dir: false }, { path: repo, nodes: ['s1_repo'], dir: true }], T0 + 1000);
    expect(store.worldRev(T0)).not.toBe(before);
    expect(of(store, join(repo, 'docs', 'GUIDE.md'))).toMatchObject({ nodes: ['f1_doc'] });
    expect(of(store, repo)).toMatchObject({ nodes: ['s1_repo'] });
    // The old paths keep their slots, as any file the map has seen does, and name no node.
    expect(of(store, join(repo, 'README.md'))).not.toHaveProperty('nodes');
    expect(of(store, join(repo, 'Vanished'))).toMatchObject({ missing: true });
    expect(of(store, join(repo, 'Vanished'))).not.toHaveProperty('nodes');
    // The same list again is no news.
    const same = store.worldRev(T0);
    store.setBoardNodes([{ path: join(repo, 'docs', 'GUIDE.md'), nodes: ['f1_doc'], dir: false }, { path: repo, nodes: ['s1_repo'], dir: true }], T0 + 2000);
    expect(store.worldRev(T0)).toBe(same);
    // Nodes are the board's, read each run: they are not in the file.
    store.flushAtlas();
    expect(readFileSync(atlasFile(), 'utf8')).not.toMatch(/s1_repo|f1_doc/);
  });

  it('a path a node is bound to is never pushed off a full globe: it takes a slot again at once, and the next least used goes instead', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const store = await fresh();
    const node = 'Q:/library/Atlas.pdf';
    store.setBoardNodes([{ path: node, nodes: ['f1_atlas'], dir: false }], T0);
    // Every other slot fills, each used after the node's path was: it is now the least recently used of 4,096.
    for (let i = 0; i < WORLD_SLOTS - 1; i++) store.pinFor(`Q:/work/part-${i % 64}/f${i}.ts`, T0 + 1 + i);
    expect(store.mapPaths()).toHaveLength(WORLD_SLOTS);
    store.pinFor('Q:/work/late/arrival.ts', T0 + 10_000);
    expect(store.mapPaths()).toHaveLength(WORLD_SLOTS);
    expect(store.onMap(node)).toBe(true);
    expect(store.onMap('Q:/work/late/arrival.ts')).toBe(true);
    expect(of(store, node)).toMatchObject({ nodes: ['f1_atlas'] });
    // Two gave way for the one arrival: the node's path (which came straight back), and the least used after it.
    const gave = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('the globe is full'));
    expect(gave).toHaveLength(2);
    expect(gave[0]).toContain(`${norm(node)} (`);
    expect(gave[1]).toContain(`gave its slot to ${norm(node)}`);
    expect(store.onMap('Q:/work/part-0/f0.ts')).toBe(false);
    log.mockRestore();
  });

  it('a stamp is news for the window at most every five seconds, and only when it is new or has moved a minute; a slot or a node is news at once', async () => {
    const store = await fresh();
    store.pinFor('C:/dev/Thing/log.txt', T0);
    store.pinFor('C:/dev/Thing/src/a.ts', T0);
    const r0 = store.worldRev(T0);
    expect(store.worldRev(T0 + 500)).toBe(r0);
    // The first stamp of a file: news.
    store.markOwnChange('C:/dev/Thing/log.txt', T0 + 1000);
    const r1 = store.worldRev(T0 + 1000);
    expect(r1).not.toBe(r0);
    // A second file stamped a second later waits for the five seconds to be up.
    store.markAgentWrite('C:/dev/Thing/src/a.ts', T0 + 2000);
    expect(store.worldRev(T0 + 2000)).toBe(r1);
    expect(store.worldRev(T0 + 5900)).toBe(r1);
    const r2 = store.worldRev(T0 + 6000);
    expect(r2).not.toBe(r1);
    // The snapshot never waits: whatever is taken carries every stamp there is.
    store.markOwnChange('C:/dev/Thing/src/a.ts', T0 + 6500);
    expect(of(store, 'C:/dev/Thing/src/a.ts', T0 + 6500)).toMatchObject({ agentAt: T0 + 2000, youAt: T0 + 6500 });
    const r3 = store.worldRev(T0 + 20_000);
    expect(r3).not.toBe(r2);
    // A file saved every second (a log being written): its stamp moves, and is not news again until it has moved a minute.
    for (let s = 2; s <= 59; s++) store.markOwnChange('C:/dev/Thing/log.txt', T0 + s * 1000);
    expect(store.worldRev(T0 + 100_000)).toBe(r3);
    expect(of(store, 'C:/dev/Thing/log.txt')).toMatchObject({ youAt: T0 + 59_000 });
    store.markOwnChange('C:/dev/Thing/log.txt', T0 + 119_000);
    expect(store.worldRev(T0 + 200_000)).not.toBe(r3);
    // A slot changing hands is news at the very next look.
    const r4 = store.worldRev(T0 + 200_000);
    store.pinFor('C:/dev/Thing/src/new.ts', T0 + 200_100);
    expect(store.worldRev(T0 + 200_100)).not.toBe(r4);
  });

  it('whatever it is told, every map it makes is one the window reads whole', async () => {
    const store = await fresh();
    for (let i = 0; i < 300; i++) store.pinFor(`C:/dev/Thing/src/part-${i % 12}/f${i}.ts`, T0 + i);
    for (let i = 0; i < 300; i += 3) store.markAgentWrite(`C:/dev/Thing/src/part-${i % 12}/f${i}.ts`, T0 + 1000 + i);
    for (let i = 0; i < 300; i += 5) store.markOwnChange(`C:/dev/Thing/src/part-${i % 12}/f${i}.ts`, T0 + 2000 + i);
    store.setBoardNodes([
      { path: 'C:/dev/Thing', nodes: Array.from({ length: 40 }, (_, i) => `n${i}_node`), dir: true },
      { path: 'C:/dev/Thing/src/part-0/f0.ts', nodes: ['f1_doc', 'f1_doc', 'bad id', 'UPPER'], dir: false, disk: { dir: false } }
    ], T0 + 3000);
    const snapshot = store.worldSnapshot(T0 + 4000);
    const answer = readWorldSnapshot(wire(snapshot));
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.snapshot).toEqual(snapshot);
    const root = answer.snapshot.entries.find((e) => e.path === 'c:/dev/thing')!;
    // Forty nodes on one path: the first sixteen ids, and the list says no more than it holds.
    expect(root.nodes).toHaveLength(WORLD_NODES_MAX);
    expect(answer.snapshot.entries.find((e) => e.path === 'c:/dev/thing/src/part-0/f0.ts')).toMatchObject({ nodes: ['f1_doc'], agentAt: T0 + 1000, youAt: T0 + 2000 });
    expect(answer.snapshot.entries.filter((e) => e.agentAt !== undefined)).toHaveLength(100);
    expect(answer.snapshot.entries.filter((e) => e.youAt !== undefined)).toHaveLength(60);
  });
});

/* ────────────────────────── what the window accepts ────────────────────────── */

describe('the three facts on the wire: bounded where they are made, and refused whole where they are read', () => {
  const table = new SlotTable(slotGraph(WORLD_SLOTS), { roots: ['c:/dev/skynetos'], containers: ['c:/dev'] });
  table.claim('c:/dev/skynetos/package.json', T0);
  table.claim('c:/dev/skynetos/src/main/index.ts', T0 + 1);
  table.claim('c:/dev/skynetos', T0 + 2);
  const known = { roots: ['c:/dev/skynetos'], containers: ['c:/dev'] };
  const good = snapshotOf(table, known, T0 + 10, (path) => (path.endsWith('package.json')
    ? { agentAt: T0 + 3, youAt: T0 + 4 }
    : path.endsWith('index.ts') ? { missing: true, youAt: T0 + 5 } : { dir: true, nodes: ['s1_repo', 'u3_jarvis_hands'] }));
  const entryOf = (m: Record<string, unknown>, path: string): Record<string, unknown> => (m['entries'] as Record<string, unknown>[]).find((e) => e['path'] === path)!;
  const spoil = (path: string, change: Record<string, unknown>): Record<string, unknown> => { const m = wire(good); Object.assign(entryOf(m, path), change); return m; };

  it('a map that carries all three is read, and is the same map: each fact on the entry it belongs to, and absent where it is not known', () => {
    const answer = readWorldSnapshot(wire(good));
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.snapshot).toEqual(good);
    const by = (path: string) => answer.snapshot.entries.find((e) => e.path === path)!;
    expect(by('c:/dev/skynetos/package.json')).toEqual({ slot: by('c:/dev/skynetos/package.json').slot, path: 'c:/dev/skynetos/package.json', lastUsed: T0, useCount: 1, agentAt: T0 + 3, youAt: T0 + 4 });
    expect(by('c:/dev/skynetos/src/main/index.ts')).toEqual({ slot: by('c:/dev/skynetos/src/main/index.ts').slot, path: 'c:/dev/skynetos/src/main/index.ts', lastUsed: T0 + 1, useCount: 1, missing: true, youAt: T0 + 5 });
    expect(by('c:/dev/skynetos')).toEqual({ slot: by('c:/dev/skynetos').slot, path: 'c:/dev/skynetos', lastUsed: T0 + 2, useCount: 1, dir: true, nodes: ['s1_repo', 'u3_jarvis_hands'] });
    // A copy: nothing the reader hands on is the wire's own object.
    const raw = wire(good);
    const copied = readWorldSnapshot(raw);
    if (copied.ok) expect(copied.snapshot.entries.find((e) => e.nodes)!.nodes).not.toBe(entryOf(raw, 'c:/dev/skynetos')['nodes']);
  });

  it('the reader refuses a bad stamp, and with it the whole map: nothing of it is drawn', () => {
    const stamps: [string, unknown][] = [
      ['a word', 'yesterday'], ['null', null], ['true', true], ['a list', [T0]], ['an object', { at: T0 }],
      ['zero', 0], ['a negative time', -T0], ['the year 1970', 86_400_000], ['just before the year 2000', WORLD_STAMP_MIN - 1],
      ['just after the year 2100', WORLD_STAMP_MAX + 1], ['seconds, not milliseconds', Math.round(T0 / 1000)], ['microseconds', T0 * 1000],
      ['a number too large to be a time', Number.MAX_VALUE]
    ];
    for (const key of ['agentAt', 'youAt']) {
      for (const [name, value] of stamps) {
        const answer = readWorldSnapshot(spoil('c:/dev/skynetos/package.json', { [key]: value }));
        expect(answer.ok, `${key}: ${name}`).toBe(false);
        if (!answer.ok) expect(answer.reason, `${key}: ${name}`).toMatch(new RegExp(`^ENTRY \\d+ \\(SLOT \\d+\\) HAS A STAMP THAT IS NOT A TIME \\(${key}\\)$`));
      }
    }
    // Not a number at all once it has crossed the wire (JSON has no NaN and no Infinity: they arrive as null), or when it has not.
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const m = wire(good);
      entryOf(m, 'c:/dev/skynetos/package.json')['youAt'] = value;
      expect(readWorldSnapshot(m)).toEqual({ ok: false, reason: expect.stringMatching(/HAS A STAMP THAT IS NOT A TIME \(youAt\)$/) });
    }
    // The ends of the range are times.
    for (const value of [WORLD_STAMP_MIN, WORLD_STAMP_MAX, T0 + 0.5]) expect(readWorldSnapshot(spoil('c:/dev/skynetos/package.json', { agentAt: value })).ok).toBe(true);
    expect(isWorldStamp(T0)).toBe(true);
    expect(isWorldStamp(String(T0))).toBe(false);
  });

  it('`nodes` is a short list of short ids, or the map is refused', () => {
    const cases: [string, unknown, RegExp][] = [
      ['a word', 's1_repo', /HAS NODES THAT ARE NOT A SHORT LIST$/],
      ['null', null, /HAS NODES THAT ARE NOT A SHORT LIST$/],
      ['a table', { 0: 's1_repo' }, /HAS NODES THAT ARE NOT A SHORT LIST$/],
      ['too many', Array.from({ length: WORLD_NODES_MAX + 1 }, (_, i) => `n${i}`), /HAS NODES THAT ARE NOT A SHORT LIST$/],
      ['a number among them', ['s1_repo', 7], /NAMES A NODE THAT IS NOT A BOARD NODE'S ID$/],
      ['an empty id', [''], /NAMES A NODE THAT IS NOT A BOARD NODE'S ID$/],
      ['an id that is too long', ['x'.repeat(WORLD_NODE_ID_MAX + 1)], /NAMES A NODE THAT IS NOT A BOARD NODE'S ID$/],
      ['markup for an id', ['<img src=x onerror=alert(1)>'], /NAMES A NODE THAT IS NOT A BOARD NODE'S ID$/],
      ['a path for an id', ['c:/dev/skynetos'], /NAMES A NODE THAT IS NOT A BOARD NODE'S ID$/]
    ];
    for (const [name, value, why] of cases) {
      const answer = readWorldSnapshot(spoil('c:/dev/skynetos', { nodes: value }));
      expect(answer.ok, name).toBe(false);
      if (!answer.ok) expect(answer.reason, name).toMatch(why);
    }
    // Sixteen of the longest are fine; none at all is "no node", and is left off the entry.
    const full = readWorldSnapshot(spoil('c:/dev/skynetos', { nodes: Array.from({ length: WORLD_NODES_MAX }, (_, i) => `${'x'.repeat(WORLD_NODE_ID_MAX - 2)}${String(i).padStart(2, '0')}`) }));
    expect(full.ok).toBe(true);
    const none = readWorldSnapshot(spoil('c:/dev/skynetos', { nodes: [] }));
    expect(none.ok).toBe(true);
    if (none.ok) expect(none.snapshot.entries.find((e) => e.path === 'c:/dev/skynetos')).not.toHaveProperty('nodes');
    expect(isWorldNodeId('u3_jarvis_hands')).toBe(true);
    expect(isWorldNodeId('U3')).toBe(false);
  });

  it('one bad stamp among four thousand entries refuses them all, and still only the fields that are known ride in', () => {
    const full = new SlotTable(slotGraph(WORLD_SLOTS), known);
    for (let i = 0; i < WORLD_SLOTS; i++) full.claim(`c:/dev/skynetos/src/part-${i % 64}/f${i}.ts`, T0 + i);
    const snapshot = snapshotOf(full, known, T0 + 9000, (path) => ({ youAt: T0 + 5000, nodes: path.endsWith('f7.ts') ? ['f1_doc'] : undefined }));
    const m = wire(snapshot);
    expect(readWorldSnapshot(m).ok).toBe(true);
    const entries = m['entries'] as Record<string, unknown>[];
    entries[4000]!['contents'] = 'SECRET';
    entries[4000]!['who'] = 'someone';
    const clean = readWorldSnapshot(m);
    expect(clean.ok).toBe(true);
    if (clean.ok) {
      expect(JSON.stringify(clean.snapshot)).not.toMatch(/SECRET|someone/);
      expect(Object.keys(clean.snapshot.entries[4000]!).sort()).toEqual(['lastUsed', 'path', 'slot', 'useCount', 'youAt']);
    }
    entries[4095]!['youAt'] = 'now';
    expect(readWorldSnapshot(m)).toEqual({ ok: false, reason: `ENTRY 4095 (SLOT ${entries[4095]!['slot'] as number}) HAS A STAMP THAT IS NOT A TIME (youAt)` });
  });

  it('`snapshotOf` leaves out what the reader would refuse, so main never sends a map to be refused', () => {
    const made = snapshotOf(table, known, T0 + 10, (path) => (path.endsWith('package.json')
      ? { agentAt: 12, youAt: Number.NaN, nodes: ['Bad Id', '', 'ok_id', 'x'.repeat(WORLD_NODE_ID_MAX + 1)] }
      : path.endsWith('index.ts') ? { agentAt: WORLD_STAMP_MAX + 1, youAt: T0, nodes: [] } : { nodes: Array.from({ length: 40 }, (_, i) => `n${i}`) }));
    const by = (path: string) => made.entries.find((e) => e.path === path)!;
    expect(by('c:/dev/skynetos/package.json')).toEqual({ slot: by('c:/dev/skynetos/package.json').slot, path: 'c:/dev/skynetos/package.json', lastUsed: T0, useCount: 1, nodes: ['ok_id'] });
    expect(by('c:/dev/skynetos/src/main/index.ts')).toEqual({ slot: by('c:/dev/skynetos/src/main/index.ts').slot, path: 'c:/dev/skynetos/src/main/index.ts', lastUsed: T0 + 1, useCount: 1, youAt: T0 });
    expect(by('c:/dev/skynetos').nodes).toEqual(Array.from({ length: WORLD_NODES_MAX }, (_, i) => `n${i}`));
    expect(readWorldSnapshot(wire(made)).ok).toBe(true);
    // With no facts at all it is the snapshot it always was.
    expect(snapshotOf(table, known, T0 + 10).entries.every((e) => Object.keys(e).sort().join() === 'lastUsed,path,slot,useCount')).toBe(true);
  });
});

/* ────────────────────────── when the window is sent it ────────────────────────── */

describe('the map follows the GLOBE: inside in the ordinary window it is sent too', () => {
  /** Main's two facts and its one answer, as services/hologram-window.ts keeps them (`hologramWorkbenchHasHands`). */
  function windowRig(wired: 'the globe' | 'the layout alone' = 'the globe') {
    const main = { layoutOn: false, inside: false };
    const table = new SlotTable(slotGraph(WORLD_SLOTS), { containers: ['c:/dev'] });
    table.claim('c:/dev/skynetos/handoff.md', T0);
    const sent: WorldSnapshot[] = [];
    const tickers: (() => void)[] = [];
    let asked = 0;
    const deps: WorkbenchWorldDeps = {
      snapshot: () => snapshotOf(table, { containers: ['c:/dev'] }, T0),
      rev: () => table.rev,
      refreshFlags: () => { asked++; return Promise.resolve(0); },
      send: (snapshot) => { sent.push(snapshot); return true; },
      // The one-line change in index.ts: the same fact the hands follow, in place of the layout alone.
      windowHasWorkbench: () => (wired === 'the globe' ? workbenchHasHands(main.layoutOn, main.inside) : main.layoutOn),
      setTicker: (fn) => { tickers.push(fn); return fn; },
      clearTicker: (handle) => { const i = tickers.indexOf(handle as () => void); if (i >= 0) tickers.splice(i, 1); },
      log: () => undefined
    };
    const world = createWorkbenchWorld(deps);
    /** A request from the page, as ipc.ts answers it: the layout's `on` is what the map's follower is handed. */
    const page = (req: WorkbenchRequest): void => {
      if (req.on !== undefined) main.layoutOn = req.on;
      main.inside = insideAfter(main.inside, req);
      world.layout(main.layoutOn);
    };
    const looks = (n = 1): void => { for (let i = 0; i < n; i++) for (const t of [...tickers]) t(); };
    return { main, table, sent, tickers, world, page, looks, deps, asked: () => asked };
  }

  it('WINDOWED: no display is filled, the page says its globe is inside, and the whole map is sent at once and kept up to date', () => {
    const r = windowRig();
    r.page({ inside: true });
    expect(r.main.layoutOn).toBe(false);
    expect(r.world.following()).toBe(true);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.entries.map((e) => e.path)).toEqual(['c:/dev/skynetos/handoff.md']);
    // The disk is asked at once, as on entering fullscreen.
    expect(r.asked()).toBe(1);
    // Looked at for as long as the page's word stands: asked of the layout alone, the first look would have stopped it.
    r.looks(10);
    expect(r.world.following()).toBe(true);
    expect(r.sent).toHaveLength(1);
    r.table.claim('c:/dev/skynetos/readme.md', T0 + 1);
    r.looks(1);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]!.entries).toHaveLength(2);
    // A request that is not a word about the globe (the sound) changes nothing about it: the map again, still followed.
    r.page({ sound: 'full' });
    expect(r.world.following()).toBe(true);
    expect(r.sent).toHaveLength(3);
    expect(r.tickers).toHaveLength(1);
  });

  it('WINDOWED: coming out stops it, by `inside: false` and by `on: false` alike; and a page that goes without a word is noticed at the next look', () => {
    for (const out of [{ inside: false }, { on: false }] as WorkbenchRequest[]) {
      const r = windowRig();
      r.page({ inside: true });
      r.page(out);
      expect(r.world.following()).toBe(false);
      expect(r.tickers).toEqual([]);
      r.table.claim('c:/dev/skynetos/later.md', T0 + 5);
      r.looks(3);
      expect(r.sent).toHaveLength(1);
    }
    const quiet = windowRig();
    quiet.page({ inside: true });
    // The page reloaded: main cleared its word (hologram-window.ts `pageGone`), and nobody told the map.
    quiet.main.inside = false;
    quiet.table.claim('c:/dev/skynetos/later.md', T0 + 5);
    quiet.looks(1);
    expect(quiet.world.following()).toBe(false);
    expect(quiet.sent).toHaveLength(1);
  });

  it('FULLSCREEN is as it was, and going from fullscreen to inside-in-the-window keeps the map', () => {
    const r = windowRig();
    r.page({ on: true });
    expect(r.sent).toHaveLength(1);
    r.looks(3);
    expect(r.world.following()).toBe(true);
    r.page({ on: false });
    expect(r.world.following()).toBe(false);
    // Neither laid out nor inside: a request about the sound alone sends nothing.
    r.page({ sound: 'off' });
    expect(r.world.following()).toBe(false);
    expect(r.sent).toHaveLength(1);
    // `follow` itself still means what it says, whatever the globe is doing: the window closing stops the map.
    r.page({ inside: true });
    expect(r.world.following()).toBe(true);
    r.world.follow(false);
    expect(r.world.following()).toBe(false);
  });

  it('until index.ts hands it the globe\'s fact it behaves exactly as before: the layout alone', () => {
    const r = windowRig('the layout alone');
    r.page({ inside: true });
    expect(r.world.following()).toBe(false);
    expect(r.sent).toEqual([]);
    r.page({ on: true });
    expect(r.world.following()).toBe(true);
    expect(r.sent).toHaveLength(1);
  });

  it('`workbenchWorldFollow` is that same question: what ipc.ts already calls needs no change', () => {
    const r = windowRig();
    const sent: WorldSnapshot[] = [];
    const world = initWorkbenchWorld({ ...r.deps, send: (snapshot) => { sent.push(snapshot); return true; } });
    // ipc.ts: `workbenchWorldFollow(status.workbench?.on === true)`, with the layout off and the globe inside in the window.
    r.main.inside = true;
    workbenchWorldFollow(false);
    expect(world.following()).toBe(true);
    expect(sent).toHaveLength(1);
    r.main.inside = false;
    workbenchWorldFollow(false);
    expect(world.following()).toBe(false);
    // Not knowing is "no".
    const blind = initWorkbenchWorld({ ...r.deps, windowHasWorkbench: () => { throw new Error('the window is gone'); } });
    workbenchWorldFollow(false);
    expect(blind.following()).toBe(false);
    workbenchWorldFollow(true);
    expect(blind.following()).toBe(true);
    blind.follow(false);

    const ipc = read('src/main/ipc.ts');
    expect(ipc).toContain('workbenchWorldFollow(status.workbench?.on === true);');
    const source = read('src/main/services/workbench-world.ts');
    expect(source).toMatch(/export function workbenchWorldFollow\(on: boolean\): void \{\s+world\?\.layout\(on === true\);\s+\}/);
    expect(source).toContain('layout: (on) => follow(on === true || inside()),');
    // The fact exists, by the name the wiring will use.
    expect(read('src/main/services/hologram-window.ts')).toMatch(/export function hologramWorkbenchHasHands\(\): boolean \{/);
  });
});
