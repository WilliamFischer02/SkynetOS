import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BLOCK_START } from '../packages/shared/vault-links.js';
import { applyRun, planVault, undoRun, useVaultLinksDir, type LinkerDeps } from '../src/main/services/vault-links.js';

/**
 * The linker on disk: plan writes nothing in the vault; apply writes only notes still exactly as
 * previewed, keeps each original first, and keeps the note's creation time; undo puts back only what
 * is still exactly what the run wrote. ALWAYS against a vault made here, in the system's temporary
 * folder, with invented notes: never a real vault.
 */

const home = mkdtempSync(join(tmpdir(), 'skynet-links-'));
afterAll(() => {
  useVaultLinksDir(null);
  rmSync(home, { recursive: true, force: true });
});

const HOUR = 60 * 60_000;
let vault = '';
let runs = '';
let n = 0;

/** A copy-shaped vault: notes an hour old, one just edited, one kept "in the cloud". */
function makeVault(): void {
  n++;
  vault = join(home, `Vault ${n}`);
  runs = join(home, `runs ${n}`);
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  mkdirSync(join(vault, 'Garden'), { recursive: true });
  const notes: Record<string, string> = {
    'Garden/Garden Shed.md': 'Tools, and the Potting Bench beside them.\n',
    'Garden/Potting Bench.md': 'Next to the Garden Shed.\r\nSeeds in trays.\r\n',
    'Compost Heap.md': '﻿---\ntags: [garden]\n---\nTurn it weekly, near the Garden Shed.\n',
    'Seed Catalogue.md': '---\ntags: [garden]\n---\nOrders for spring.\n',
    'Fresh Note.md': 'Just written about the Garden Shed.\n',
    'Cloudy Note.md': 'Mentions the Garden Shed too.\n'
  };
  for (const [rel, text] of Object.entries(notes)) writeFileSync(join(vault, ...rel.split('/')), text, 'utf8');
  const old = new Date(Date.now() - HOUR);
  for (const rel of Object.keys(notes)) if (rel !== 'Fresh Note.md') utimesSync(join(vault, ...rel.split('/')), old, old);
  useVaultLinksDir(runs);
}

const deps = (over: Partial<LinkerDeps> = {}): Partial<LinkerDeps> => ({
  now: () => Date.now(),
  // Every note is "unsure", so the cloud question is asked for each; only one answers "in the cloud".
  unsure: () => true,
  cloud: async (paths) => paths.map((p) => p.endsWith('Cloudy Note.md')),
  obsidianRunning: async () => false,
  machines: ['made-up-pc'],
  access: () => ({}),
  ...over
});

const DAY = 24 * HOUR;
const HUB = 'Hub Station.md';
const NATO = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];

/**
 * A vault where one note's cap shows: a hub, three years untouched, that names eight gardens (two
 * years old); thirty notes a year old that relate to nothing. The hub is opened often (`hubVisits`).
 */
function makeHubVault(): void {
  n++;
  vault = join(home, `Hub Vault ${n}`);
  runs = join(home, `runs ${n}`);
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  mkdirSync(join(vault, 'Gardens'), { recursive: true });
  mkdirSync(join(vault, 'Lonely'), { recursive: true });
  const at = (rel: string, text: string, age: number): void => {
    const full = join(vault, ...rel.split('/'));
    writeFileSync(full, text, 'utf8');
    const when = new Date(Date.now() - age);
    utimesSync(full, when, when);
  };
  at(HUB, `${NATO.map((name) => `${name} Garden`).join(', ')}.\n`, 3 * 365 * DAY);
  for (const name of NATO) at(`Gardens/${name} Garden.md`, 'x\n', 2 * 365 * DAY);
  for (let k = 0; k < 30; k++) at(`Lonely/Lonely Note ${String(k).padStart(2, '0')}.md`, 'x\n', 365 * DAY);
  useVaultLinksDir(runs);
}

/** He opened the hub 14 times and agents read it twice, last of all two and a half years ago. */
const hubVisits: LinkerDeps['access'] = () => ({ 'hub station.md': { opens: 14, reads: 2, last: new Date(Date.now() - 900 * DAY).toISOString() } });

/** Every file under the vault with its bytes and modified time. */
function snapshot(): Map<string, { bytes: string; mtimeMs: number }> {
  const out = new Map<string, { bytes: string; mtimeMs: number }>();
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), r);
      else out.set(r, { bytes: readFileSync(join(dir, entry.name)).toString('base64'), mtimeMs: statSync(join(dir, entry.name)).mtimeMs });
    }
  };
  walk(vault, '');
  return out;
}

const read = (rel: string): string => readFileSync(join(vault, ...rel.split('/')), 'utf8');

beforeEach(() => makeVault());

describe('plan: a dry run', () => {
  it('writes nothing in the vault, and keeps the plan outside it', async () => {
    const before = snapshot();
    const result = await planVault(vault, deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(snapshot()).toEqual(before);
    expect(readdirSync(join(runs, result.plan.runId))).toEqual(['plan.json']);
    const { totals } = result.plan;
    expect(totals.notes).toBe(6);
    expect(totals.skipped).toEqual({ 'in the cloud': 1, 'edited in the last 10 minutes': 1 });
    expect(totals.toWrite).toBe(4);
    expect(totals.inlineLinks).toBeGreaterThanOrEqual(3);
    const paths = result.plan.notes.map((p) => p.path).sort();
    expect(paths).toEqual(['Compost Heap.md', 'Garden/Garden Shed.md', 'Garden/Potting Bench.md', 'Seed Catalogue.md']);
    expect(result.plan.lastRun).toBeNull();
  });

  it('a note it cannot be sure is on this disk is never read', async () => {
    const result = await planVault(vault, deps({ cloud: async () => null }));
    expect(result.ok && result.plan.totals.skipped).toEqual({ 'in the cloud': 6 });
    expect(result.ok && result.plan.totals.toWrite).toBe(0);
  });

  it('is refused for a folder that is not listed', async () => {
    const result = await planVault(join(home, 'no such vault'), deps());
    expect(result.ok).toBe(false);
  });
});

describe('apply', () => {
  it('writes the previewed links, keeps every original first, keeps creation times, and leaves no temporary file', async () => {
    const before = snapshot();
    const born = statSync(join(vault, 'Garden', 'Potting Bench.md')).birthtimeMs;
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    const result = await applyRun(vault, planned.plan.runId, deps());
    expect(result).toMatchObject({ ok: true, written: 4, skipped: [], conflicts: [], cancelled: false });

    expect(read('Garden/Potting Bench.md').startsWith('Next to the [[Garden Shed]].\r\nSeeds in trays.\r\n\r\n%% skynet:related start')).toBe(true);
    expect(read('Garden/Potting Bench.md').replace(/\r\n/g, '')).not.toContain('\n');
    expect(read('Compost Heap.md').startsWith('﻿---\ntags: [garden]\n---\nTurn it weekly, near the [[Garden Shed]].\n\n')).toBe(true);
    expect(read('Seed Catalogue.md')).toContain('[[Compost Heap]] · shared tag `#garden`');
    // Not written: the note just edited, and the one in the cloud.
    expect(read('Fresh Note.md')).toBe(Buffer.from(before.get('Fresh Note.md')!.bytes, 'base64').toString('utf8'));
    expect(read('Cloudy Note.md')).toBe(Buffer.from(before.get('Cloudy Note.md')!.bytes, 'base64').toString('utf8'));
    // The originals, byte for byte, outside the vault.
    const kept = join(runs, planned.plan.runId, 'before');
    expect(readFileSync(join(kept, 'Garden', 'Potting Bench.md')).toString('base64')).toBe(before.get('Garden/Potting Bench.md')!.bytes);
    expect(readFileSync(join(kept, 'Compost Heap.md')).toString('base64')).toBe(before.get('Compost Heap.md')!.bytes);
    expect(existsSync(join(kept, 'Fresh Note.md'))).toBe(false);
    // Nothing left beside the notes.
    expect([...snapshot().keys()].filter((k) => k.includes('.skynet-'))).toEqual([]);
    if (process.platform === 'win32') expect(statSync(join(vault, 'Garden', 'Potting Bench.md')).birthtimeMs).toBe(born);
  }, 60_000);

  it('a second run over what it wrote changes nothing', async () => {
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    await applyRun(vault, planned.plan.runId, deps());
    const later = await planVault(vault, deps({ now: () => Date.now() + HOUR }));
    if (!later.ok) throw new Error(later.error);
    const again = later.plan.notes.map((p) => p.path);
    for (const path of ['Compost Heap.md', 'Garden/Garden Shed.md', 'Garden/Potting Bench.md', 'Seed Catalogue.md']) expect(again).not.toContain(path);
    expect(later.plan.lastRun).toMatchObject({ runId: planned.plan.runId, written: 4, restored: 0, undone: false });
  }, 60_000);

  it('skips a note changed since the preview, and writes the rest', async () => {
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    const edited = 'He changed it after the preview. Garden Shed.\n';
    writeFileSync(join(vault, 'Seed Catalogue.md'), edited, 'utf8');
    const old = new Date(Date.now() - HOUR);
    utimesSync(join(vault, 'Seed Catalogue.md'), old, old);
    const result = await applyRun(vault, planned.plan.runId, deps());
    expect(result.ok && result.skipped).toEqual([{ path: 'Seed Catalogue.md', reason: 'changed since the preview' }]);
    expect(result.ok && result.written).toBe(3);
    expect(read('Seed Catalogue.md')).toBe(edited);
  }, 60_000);

  it('refuses while Obsidian is open here, when unsure of that, twice, a stale preview, another vault\'s preview, and a made-up id', async () => {
    const before = snapshot();
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    const id = planned.plan.runId;
    expect(await applyRun(vault, id, deps({ obsidianRunning: async () => true }))).toMatchObject({ ok: false, error: expect.stringMatching(/OBSIDIAN IS OPEN/) });
    expect(await applyRun(vault, id, deps({ obsidianRunning: async () => null }))).toMatchObject({ ok: false });
    expect(await applyRun(vault, id, deps({ now: () => Date.now() + 3 * HOUR }))).toMatchObject({ ok: false, error: expect.stringMatching(/OVER TWO HOURS/) });
    expect(await applyRun(join(home, 'elsewhere'), id, deps())).toMatchObject({ ok: false, error: expect.stringMatching(/ANOTHER VAULT/) });
    expect(await applyRun(vault, '../../etc', deps())).toMatchObject({ ok: false, error: 'NOT A RUN' });
    expect(snapshot()).toEqual(before);
    expect((await applyRun(vault, id, deps())).ok).toBe(true);
    expect(await applyRun(vault, id, deps())).toMatchObject({ ok: false, error: expect.stringMatching(/ALREADY APPLIED/) });
  }, 60_000);

  it('a replace that fails halfway never leaves a note missing: the move is finished, or the original put back', async () => {
    const before = snapshot();
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    // ERROR_UNABLE_TO_MOVE_REPLACEMENT: the note is gone and the new text is still under the temporary name.
    const halfway: LinkerDeps['replace'] = async (pairs) => pairs.map((p) => {
      rmSync(p.dest);
      return 'Unable to move the replacement file to the file to be replaced.';
    });
    const result = await applyRun(vault, planned.plan.runId, deps({ replace: halfway }));
    expect(result).toMatchObject({ ok: true, written: 4, skipped: [] });
    expect(read('Garden/Potting Bench.md')).toContain('[[Garden Shed]]');
    expect([...snapshot().keys()].filter((k) => k.includes('.skynet-'))).toEqual([]);

    // Worse: both gone. The original comes back from the copy kept before the write.
    makeVault();
    const again = await planVault(vault, deps());
    if (!again.ok) throw new Error(again.error);
    const lost: LinkerDeps['replace'] = async (pairs) => pairs.map((p) => {
      rmSync(p.dest);
      rmSync(p.tmp);
      return 'both gone';
    });
    const worse = await applyRun(vault, again.plan.runId, deps({ replace: lost }));
    expect(worse.ok && worse.written).toBe(0);
    expect(worse.ok && worse.skipped.map((s) => s.reason)).toEqual(Array(4).fill('could not write: both gone'));
    for (const rel of ['Compost Heap.md', 'Garden/Garden Shed.md', 'Garden/Potting Bench.md', 'Seed Catalogue.md']) {
      expect(readFileSync(join(vault, ...rel.split('/'))).toString('base64'), rel).toBe(before.get(rel)!.bytes);
    }
  }, 60_000);

  it('reports a conflict copy of a note it wrote, and never touches it', async () => {
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    await applyRun(vault, planned.plan.runId, deps());
    writeFileSync(join(vault, 'Garden', 'Garden Shed-made-up-pc.md'), 'the other side\n', 'utf8');
    const later = await planVault(vault, deps({ now: () => Date.now() + HOUR }));
    expect(later.ok && later.plan.lastRun?.conflicts).toEqual(['Garden/Garden Shed-made-up-pc.md']);
    expect(read('Garden/Garden Shed-made-up-pc.md')).toBe('the other side\n');
  }, 60_000);

  it('a link he took out after a run is not put back', async () => {
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    await applyRun(vault, planned.plan.runId, deps());
    const text = read('Compost Heap.md').replace('[[Garden Shed]]', 'Garden Shed');
    writeFileSync(join(vault, 'Compost Heap.md'), text, 'utf8');
    const later = await planVault(vault, deps({ now: () => Date.now() + HOUR }));
    if (!later.ok) throw new Error(later.error);
    expect(later.plan.notes.find((p) => p.path === 'Compost Heap.md')?.inline ?? []).toEqual([]);
    expect(later.plan.totals.declined).toBeGreaterThanOrEqual(1);
  }, 60_000);
});

describe('how many topics: his visits and his last touch, never SkynetOS\'s own writes', () => {
  it('the hub opened 14 times gets 7 topics; right after the apply, and an hour on, nothing is proposed', async () => {
    makeHubVault();
    const first = await planVault(vault, deps({ access: hubVisits }));
    if (!first.ok) throw new Error(first.error);
    expect(first.plan.totals).toMatchObject({ toWrite: 9, skipped: {} });
    const hub = first.plan.notes.find((p) => p.path === HUB)!;
    // Visits: the only note visited (0.4). Last touched by a visit, still the oldest of all (0). Named by nobody (0).
    expect(hub).toMatchObject({ cap: 7, blockAction: 'add', importance: { importance: 0.4, opens: 14, reads: 2, touchedBy: 'visit', backlinks: 0, held: false } });
    expect(hub.block).toHaveLength(7);
    expect(first.plan.totals.caps).toMatchObject({ '7': 1 });
    const applied = await applyRun(vault, first.plan.runId, deps({ access: hubVisits }));
    expect(applied).toMatchObject({ ok: true, written: 9, skipped: [] });

    // The nine notes now carry the apply's modified time. That is not his edit: not recent, not newer.
    for (const when of [0, HOUR]) {
      const again = await planVault(vault, deps({ access: hubVisits, now: () => Date.now() + when }));
      if (!again.ok) throw new Error(again.error);
      expect(again.plan.totals, `${when} ms on`).toMatchObject({ toWrite: 0, skipped: {}, unchanged: 39 });
    }
  }, 60_000);

  it('his own edit is recent: the hub, now the latest touched, gets more topics', async () => {
    makeHubVault();
    const first = await planVault(vault, deps({ access: hubVisits }));
    if (!first.ok) throw new Error(first.error);
    await applyRun(vault, first.plan.runId, deps({ access: hubVisits }));
    writeFileSync(join(vault, HUB), `${read(HUB)}A line he wrote.\n`, 'utf8');

    const later = await planVault(vault, deps({ access: hubVisits, now: () => Date.now() + HOUR }));
    if (!later.ok) throw new Error(later.error);
    const hub = later.plan.notes.find((p) => p.path === HUB)!;
    // Visits 0.4 + the latest of all 0.4: cap 9, two from the 7 it was written with. Eight qualify: eight.
    expect(hub).toMatchObject({ cap: 9, blockAction: 'replace', importance: { importance: 0.8, touchedBy: 'edit', held: false } });
    expect(hub.block).toHaveLength(8);
    expect(later.plan.totals.toWrite).toBe(1);
  }, 60_000);

  it('an undo is not his edit either: the plan after it is the plan before the run', async () => {
    makeHubVault();
    const first = await planVault(vault, deps({ access: hubVisits }));
    if (!first.ok) throw new Error(first.error);
    await applyRun(vault, first.plan.runId, deps({ access: hubVisits }));
    expect(await undoRun(vault, null, deps())).toMatchObject({ ok: true, restored: 9 });
    const after = await planVault(vault, deps({ access: hubVisits }));
    if (!after.ok) throw new Error(after.error);
    expect(after.plan.totals).toMatchObject({ toWrite: 9, skipped: {} });
    expect(after.plan.notes.find((p) => p.path === HUB)).toMatchObject({ cap: 7, importance: { importance: 0.4 } });
  }, 60_000);

  it('no visits counted at all is fine: visits rank 0, and the counts not being there is no failure', async () => {
    makeHubVault();
    const result = await planVault(vault, deps({ access: () => { throw new Error('no counts file'); } }));
    if (!result.ok) throw new Error(result.error);
    expect(result.plan.notes.find((p) => p.path === HUB)).toMatchObject({ cap: 5, importance: { importance: 0, opens: 0, reads: 0, touchedBy: 'edit' } });
  }, 60_000);
});

describe('undo', () => {
  it('puts back byte for byte what is still as the run wrote it, leaves what he edited since, and can be asked again', async () => {
    const before = snapshot();
    const born = statSync(join(vault, 'Compost Heap.md')).birthtimeMs;
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    await applyRun(vault, planned.plan.runId, deps());
    const his = `${read('Seed Catalogue.md')}A line he added after the run.\n`;
    writeFileSync(join(vault, 'Seed Catalogue.md'), his, 'utf8');

    const result = await undoRun(vault, null, deps());
    expect(result).toMatchObject({ ok: true, runId: planned.plan.runId, restored: 3, already: 0, left: [{ path: 'Seed Catalogue.md', reason: 'edited since the run: left as it is' }] });
    for (const rel of ['Compost Heap.md', 'Garden/Garden Shed.md', 'Garden/Potting Bench.md', 'Fresh Note.md', 'Cloudy Note.md']) {
      expect(readFileSync(join(vault, ...rel.split('/'))).toString('base64'), rel).toBe(before.get(rel)!.bytes);
    }
    expect(read('Seed Catalogue.md')).toBe(his);
    expect(read('Seed Catalogue.md')).toContain(BLOCK_START);
    if (process.platform === 'win32') expect(statSync(join(vault, 'Compost Heap.md')).birthtimeMs).toBe(born);
    expect([...snapshot().keys()].filter((k) => k.includes('.skynet-'))).toEqual([]);

    // Again: the three are already back; his note is still left alone.
    const again = await undoRun(vault, null, deps());
    expect(again).toMatchObject({ ok: true, restored: 0, already: 3, left: [{ path: 'Seed Catalogue.md' }] });
  }, 60_000);

  it('refuses while Obsidian is open here, and when there is nothing to undo', async () => {
    expect(await undoRun(vault, null, deps())).toMatchObject({ ok: false, error: 'NO RUN OF THIS VAULT TO UNDO' });
    const planned = await planVault(vault, deps());
    if (!planned.ok) throw new Error(planned.error);
    await applyRun(vault, planned.plan.runId, deps());
    const after = snapshot();
    expect(await undoRun(vault, null, deps({ obsidianRunning: async () => true }))).toMatchObject({ ok: false });
    expect(snapshot()).toEqual(after);
  }, 60_000);
});
