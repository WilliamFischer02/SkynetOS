import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAT_BANDS, LON_CELLS, MAX_LAT, MOON_IDS, cellOf, coordFor, extensionOf, hash32, isMoonId, kindOf, moonOf, parentOf } from '../packages/shared/globe-atlas.js';
import { slotAt, slotGraph } from '../packages/shared/workbench-slots.js';

// For the store's tests at the foot of this file: Electron and the settings are stand-ins, the disk a temporary folder.
const disk = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => disk.userData } }));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ devRoots: ['C:/dev'] }) }));

/**
 * Pins are permanent. The whole point of the globe is that William learns where things live, so
 * the coordinate must be a pure function of the path, siblings must cluster, and nothing may sit
 * on a pole, where a gridded sphere pinches.
 */

describe('coordFor', () => {
  it('gives the same pin for the same path, however it is spelled', () => {
    const a = coordFor('C:\\dev\\SkynetOS\\handoff.md');
    const b = coordFor('c:/dev/skynetos/handoff.md');
    const c = coordFor('C:/dev/SkynetOS/handoff.md/');
    expect(a).toEqual(b);
    expect(a).toEqual(c);
  });

  it('puts siblings in one cell and a cousin elsewhere', () => {
    const cell = cellOf('C:/dev/SkynetOS/src/main/ipc.ts');
    expect(cellOf('C:/dev/SkynetOS/src/main/index.ts')).toBe(cell);
    expect(cellOf('C:/dev/SkynetOS/src/main/services/speech.ts')).not.toBe(cell);
    const a = coordFor('C:/dev/SkynetOS/src/main/ipc.ts');
    const b = coordFor('C:/dev/SkynetOS/src/main/index.ts');
    expect(Math.abs(a.lat - b.lat)).toBeLessThan((2 * MAX_LAT) / LAT_BANDS);
    expect(Math.abs(a.lon - b.lon)).toBeLessThan(360 / LON_CELLS);
    expect(a).not.toEqual(b);
  });

  it('never uses the poles and stays inside the longitude range', () => {
    for (let i = 0; i < 2000; i++) {
      const { lat, lon } = coordFor(`C:/dev/p${i % 37}/f${i}.ts`);
      expect(Math.abs(lat)).toBeLessThanOrEqual(MAX_LAT);
      expect(lon).toBeGreaterThanOrEqual(-180);
      expect(lon).toBeLessThan(180);
    }
  });

  it('spreads many folders across the grid rather than piling up', () => {
    const cells = new Set<number>();
    for (let i = 0; i < 500; i++) cells.add(cellOf(`C:/dev/project-${i}/README.md`));
    expect(cells.size).toBeGreaterThan(400);
  });
});

describe('hash32 and parentOf', () => {
  it('hashes deterministically and differently', () => {
    expect(hash32('a')).toBe(hash32('a'));
    expect(hash32('a')).not.toBe(hash32('b'));
  });
  it('finds the parent of a normalised path', () => {
    expect(parentOf('C:/dev/SkynetOS/handoff.md')).toBe('c:/dev/skynetos');
    expect(parentOf('C:/')).toBe('');
  });
});

describe('kindOf', () => {
  it.each([
    ['notes.md', 'doc'], ['a.TXT', 'doc'], ['x.docx', 'doc'], ['x.pdf', 'doc'], ['x.rtf', 'doc'],
    ['a.ts', 'code'], ['a.tsx', 'code'], ['a.py', 'code'], ['a.ps1', 'code'], ['a.cpp', 'code'], ['a.json', 'code'], ['a.html', 'code'],
    ['m.obj', 'model'], ['m.stl', 'model'], ['m.glb', 'model'], ['m.blend', 'model'],
    ['i.png', 'image'], ['i.jpeg', 'image'], ['i.webp', 'image'],
    ['run.exe', 'exe'], ['run.bat', 'exe'], ['run.lnk', 'exe'], ['setup.msi', 'exe'],
    ['C:/dev/SkynetOS/', 'folder'], ['Makefile', 'other'], ['archive.7z', 'other']
  ])('%s is %s', (path, kind) => {
    expect(kindOf(path)).toBe(kind);
  });

  it('calls a known directory a folder even without a slash', () => {
    expect(kindOf('C:/dev/SkynetOS', { directory: true })).toBe('folder');
    expect(kindOf('C:/dev/SkynetOS')).toBe('other');
  });

  it('reads the extension without the dot, lower-case', () => {
    expect(extensionOf('C:/x/Y.PNG')).toBe('png');
    expect(extensionOf('C:/x/.gitignore')).toBe('');
    expect(extensionOf('C:/x/noext')).toBe('');
  });
});

describe('moonOf: the files that live on a moon, not the terrain', () => {
  it.each([
    ['C:/dev/SkynetOS/node_modules/react/index.js', 'build'],
    ['C:/dev/SkynetOS/out/main/index.js', 'build'],
    ['C:/dev/SkynetOS/release/win-unpacked/SkynetOS.exe', 'build'],
    ['Z:/dev/MagicTrainer/dist/app.js', 'build'],
    ['C:/dev/x/__pycache__/m.cpython-312.pyc', 'build'],
    ['C:/dev/Stream/node_modules/obs-websocket-js/index.js', 'build'],
    ['C:\\Users\\wills\\Downloads\\setup.exe', 'downloads'],
    ['C:/Users/wills/Downloads', 'downloads'],
    ['Z:/DOWNLOADS/film.mkv', 'downloads'],
    ['Z:/TORRENTS/x/y.iso', 'downloads'],
    ['C:/Users/wills/Downloads/obs-studio-30/bin/obs64.exe', 'downloads'],
    ['C:/dev/Stream/overlay.html', 'stream'],
    ['C:/dev/StreamerBot/actions.json', 'stream'],
    ['C:/dev/StreamFX', 'stream'],
    ['C:/Users/wills/AppData/Roaming/obs-studio/basic/scenes/Main.json', 'stream'],
    ['Z:/01_PROJECTS/OBS Overlays/frame.png', 'stream'],
    ['C:/Users/wills/Twitch/emotes/a.png', 'stream'],
    ['C:/Users/wills/Videos/clip.mp4', 'media'],
    ['C:/Users/wills/Music/track.wav', 'media'],
    ['C:/Users/wills/Pictures/shot.png', 'media'],
    ['C:/Users/wills/OneDrive/Pictures/a.jpg', 'media'],
    ['Z:/01_PROJECTS/Resolve Projects/edit.drp', 'media'],
    ['Z:/RAW FOOTAGE/A001/clip.mov', 'media'],
    ['Z:/PROJECT EXPORTS/final.mp4', 'media']
  ])('%s is on the %s moon', (path, moon) => {
    expect(moonOf(path)).toBe(moon);
  });

  it.each([
    'C:/dev/SkynetOS/src/renderer/hologram/globe.ts',
    'C:/dev/SkynetOS/docs/09-RELEASE.md',
    'C:/dev/SkynetOS/docs/obs-notes.md',
    'C:/dev/SkynetOS/assets/atlas/atlas.png',
    'C:/dev/SkynetOS/src/main/services/stream-mode.ts',
    'C:/Users/wills/.claude/projects/c--dev/abc.jsonl',
    'C:/dev/WochIt/README.md',
    'C:/'
  ])('%s stays on the globe', (path) => {
    expect(moonOf(path)).toBeUndefined();
  });

  it('is pure and spelling-blind, like the pin', () => {
    expect(moonOf('c:\\users\\WILLS\\videos\\A.MP4')).toBe(moonOf('C:/Users/wills/Videos/a.mp4'));
  });

  it('names only moons it knows', () => {
    expect(MOON_IDS.length).toBeGreaterThanOrEqual(2);
    expect(MOON_IDS.length).toBeLessThanOrEqual(4);
    for (const id of MOON_IDS) expect(isMoonId(id)).toBe(true);
    expect(isMoonId('globe')).toBe(false);
    expect(isMoonId(undefined)).toBe(false);
  });
});

/*
 * ── The store on disk (src/main/services/globe-atlas-store.ts), 2026-11-30 ──────────────────────────
 *
 * The slot table's rules are held in test/workbench-slots.test.ts. Here it is the file under it: the
 * old atlas brought over once and kept, a moon's pins left exactly as they were, the map written and
 * read back the same, an unreadable file never written over, and what the disk says of each path.
 * Electron and the settings are stand-ins; the disk is a real temporary folder.
 */
describe('the atlas store: one slot a file, on disk', () => {
  type Store = typeof import('../src/main/services/globe-atlas-store.js');
  // 2026-11-30: the map takes no agent's path until it has a gate (services/path-admit.ts). Here every path is a place;
  // test/review3-claims.test.ts holds the gate itself.
  const fresh = async (): Promise<Store> => { vi.resetModules(); const store: Store = await import('../src/main/services/globe-atlas-store.js'); store.setAtlasGate(() => true); return store; };
  const atlasFile = (): string => join(disk.userData, 'globe-atlas.json');
  const arc = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number => {
    const r = Math.PI / 180;
    const c = Math.sin(a.lat * r) * Math.sin(b.lat * r) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.cos((a.lon - b.lon) * r);
    return Math.acos(Math.max(-1, Math.min(1, c))) / r;
  };
  const norm = (p: string): string => p.replace(/\\/g, '/').toLowerCase();

  beforeEach(() => { disk.userData = mkdtempSync(join(tmpdir(), 'skynetos-atlas-')); });
  afterEach(() => { rmSync(disk.userData, { recursive: true, force: true }); rmSync(`${disk.userData}-work`, { recursive: true, force: true }); });

  it('gives a path the coordinate of a slot of its own, the same every time, and writes the table', async () => {
    const store = await fresh();
    const g = slotGraph();
    const a = store.pinFor('C:\\dev\\SkynetOS\\handoff.md', 1000)!;
    expect(store.pinFor('c:/dev/skynetos/handoff.md/', 2000)).toEqual(a);
    const slot = slotAt(g, a.lat, a.lon);
    expect(a.lat).toBeCloseTo(g.lat[slot]!, 3);
    expect(a.lon).toBeCloseTo(g.lon[slot]!, 3);
    // Siblings no longer share a cell: each has its own slot, side by side.
    const b = store.pinFor('C:/dev/SkynetOS/README.md', 3000)!;
    expect(slotAt(g, b.lat, b.lon)).not.toBe(slot);
    expect(arc(a, b)).toBeLessThan(5);
    expect(store.atlasSize()).toBe(2);
    store.flushAtlas();
    const file = JSON.parse(readFileSync(atlasFile(), 'utf8'));
    expect(file).toMatchObject({ v: 2, n: 4096 });
    expect(file.slots).toContainEqual(['c:/dev/skynetos/handoff.md', slot, 1000, 2000, 2]);
    // A new run reads the same map.
    const again = await fresh();
    expect(again.pinFor('C:/dev/SkynetOS/handoff.md', 4000)).toEqual(a);
    expect(again.pinFor('C:/dev/SkynetOS/README.md', 4000)).toEqual(b);
    expect(again.atlasSize()).toBe(2);
  });

  it('brings the old atlas over once: each pin to a slot near where it was, the old file kept, moons untouched', async () => {
    const old: Record<string, { lat: number; lon: number; firstSeen: number }> = {};
    for (let i = 0; i < 60; i++) { const p = `c:/dev/project-${i % 6}/src/file-${i}.ts`; old[p] = { ...coordFor(p), firstSeen: 1_700_000_000_000 + i }; }
    // A moon's pin is kept exactly, even one that `coordFor` would not give today.
    old['c:/dev/skynetos/node_modules/react/index.js'] = { lat: 12.345, lon: -67.891, firstSeen: 5 };
    const text = `${JSON.stringify(old)}\n`;
    writeFileSync(atlasFile(), text, 'utf8');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const store = await fresh();
    const seen = new Set<number>();
    for (const [path, pin] of Object.entries(old)) {
      const now = store.pinFor(path, 1_800_000_000_000)!;
      if (moonOf(path)) { expect(now).toEqual({ lat: 12.345, lon: -67.891 }); continue; }
      // Ten siblings shared each old cell: each is now within a few slots of it.
      expect(arc(now, pin), path).toBeLessThan(12);
      seen.add(slotAt(slotGraph(), now.lat, now.lon));
    }
    expect(seen.size).toBe(60);
    expect(log.mock.calls.some((c) => /the old atlas was brought over: 60 pins/.test(String(c[0])))).toBe(true);
    expect(readFileSync(join(disk.userData, 'globe-atlas.v1.json'), 'utf8')).toBe(text);
    store.flushAtlas();
    const file = JSON.parse(readFileSync(atlasFile(), 'utf8'));
    expect(file.v).toBe(2);
    expect(file.slots.length).toBe(60);
    expect(file.moons['c:/dev/skynetos/node_modules/react/index.js']).toMatchObject({ lat: 12.345, lon: -67.891 });
    // Once: the next run reads the new file and moves nothing.
    const again = await fresh();
    for (const path of Object.keys(old)) expect(again.pinFor(path, 1_800_000_000_001)).toEqual(store.pinFor(path, 1_800_000_000_001));
    expect(readFileSync(join(disk.userData, 'globe-atlas.v1.json'), 'utf8')).toBe(text);
    log.mockRestore();
  });

  it('never writes over a file it could not read', async () => {
    writeFileSync(atlasFile(), '{ this is not json', 'utf8');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = await fresh();
    const pin = store.pinFor('C:/dev/a/b.ts', 1);
    expect(store.pinFor('C:/dev/a/b.ts', 2)).toEqual(pin);
    store.flushAtlas();
    expect(readFileSync(atlasFile(), 'utf8')).toBe('{ this is not json');
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });

  it('keeps a file of a moon off the terrain, finds a repo by its .git, and asks the disk what is still there', async () => {
    // RESTATED (review 4, 2026-12-01): the repo stood INSIDE the stand-in data folder. The program's own data folder is a
    // credential store, whole (test/review4-paths.test.ts), so nothing in it is a place any more: the repo stands beside it.
    const repo = join(`${disk.userData}-work`, 'Repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'main.ts'), 'x');
    const store = await fresh();
    store.pinFor(join(repo, 'src', 'main.ts'), 10);
    store.pinFor(join(repo, 'src', 'gone.ts'), 11);
    store.pinFor(join(repo, 'src'), 12);
    // A dependency goes to its moon with the old grid's coordinate, and takes no slot.
    const dep = join(repo, 'node_modules', 'x', 'index.js');
    expect(store.pinFor(dep, 13)).toEqual(coordFor(dep));
    const snap = store.worldSnapshot(20);
    expect(snap.entries.map((e) => e.path).sort()).toEqual([join(repo, 'src'), join(repo, 'src', 'gone.ts'), join(repo, 'src', 'main.ts')].map(norm).sort());
    expect(snap.roots).toEqual([norm(repo)]);
    expect(snap.containers).toEqual(['c:/dev']);
    expect(snap.n).toBe(4096);
    // What the disk says: a folder, a file that is there, a file that is not. Never removed.
    const rev = store.worldRev();
    expect(await store.refreshWorldFlags(256, 1_000_000)).toBe(3);
    expect(store.worldRev()).not.toBe(rev);
    const after = store.worldSnapshot(21);
    const of = (name: string) => after.entries.find((e) => e.path.endsWith(name))!;
    expect(of('/src')).toMatchObject({ dir: true });
    expect(of('main.ts')).not.toHaveProperty('missing');
    expect(of('gone.ts')).toMatchObject({ missing: true });
    expect(after.entries.length).toBe(3);
    // Asked again within the minute: nothing is asked, nothing changes.
    expect(await store.refreshWorldFlags(256, 1_000_500)).toBe(0);
  });
});
