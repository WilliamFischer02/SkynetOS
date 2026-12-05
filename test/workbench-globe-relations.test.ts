import { describe, expect, it } from 'vitest';
import type { HoloItem, HoloScene } from '../packages/shared/holo-scene.js';
import { EMPTY_SCENE } from '../packages/shared/holo-scene.js';
import type { GlobeRelations } from '../packages/shared/workbench-islands.js';
import { SCAN_BYTES, SCAN_DEBOUNCE_MS, SCAN_FILES, createGlobeRelations, type GlobeRelationsDeps } from '../src/main/services/globe-relations.js';

/*
 * Main's reader of what the globe's files say about each other (2026-12-05, docs/14 § Islands and
 * inks): bounded, refusing what may not be read, reading a file again only when it has changed,
 * sending only what is new.
 */

const item = (path: string, extra: Partial<HoloItem> = {}): HoloItem => ({
  id: path.toLowerCase(), path, name: path.split('/').pop()!, kind: 'code', lat: 0, lon: 0, priority: 1, lastSeen: 0, ...extra
});
const sceneOf = (items: HoloItem[]): HoloScene => ({ ...EMPTY_SCENE, orbit: items });

function harness(files: Record<string, string>, refuse: (path: string) => boolean = () => false) {
  const reads: { path: string; max: number }[] = [];
  const sent: GlobeRelations[] = [];
  const mtimes = new Map<string, number>();
  let pending: (() => void) | null = null;
  let delay = -1;
  const deps: GlobeRelationsDeps = {
    place: (path) => (refuse(path) ? null : path),
    stat: async (real) => (real in files ? { size: files[real]!.length, mtimeMs: mtimes.get(real) ?? 1 } : null),
    read: async (real, max) => { reads.push({ path: real, max }); return real in files ? files[real]!.slice(0, max) : null; },
    send: (p) => { sent.push(p); },
    setTimer: (fn, ms) => { pending = fn; delay = ms; return 1; },
    clearTimer: () => { pending = null; }
  };
  const scanner = createGlobeRelations(deps);
  const fire = async (): Promise<void> => { const f = pending; pending = null; f?.(); await scanner.idle(); };
  return { scanner, reads, sent, mtimes, fire, files, get delay() { return delay; }, get pending() { return pending; } };
}

describe("main's reader of the globe's relations", () => {
  const files = {
    'C:/dev/a/src/one.ts': "import { two } from './two.js';\nimport x from '../lib/three';\n",
    'C:/dev/a/src/two.ts': 'export const two = 2;\n',
    'C:/dev/a/lib/three.ts': 'export default 3;\n',
    'C:/notes/Plan.md': 'See [[Globe]] and [the other](Other.md).\n',
    'C:/notes/Globe.md': '# Globe\n',
    'C:/notes/Other.md': '# Other\n'
  };
  const scene = sceneOf(Object.keys(files).map((p) => item(p)));

  it('waits for the scene to settle, then sends the imports and links between pinned files', async () => {
    const h = harness(files);
    h.scanner.onScene(scene);
    h.scanner.onScene(scene);
    expect(h.delay).toBe(SCAN_DEBOUNCE_MS);
    expect(h.sent.length).toBe(0);
    await h.fire();
    expect(h.sent.length).toBe(1);
    const got = h.sent[0]!.relations.map((r) => `${r.a.split('/').pop()}-${r.b.split('/').pop()}:${r.source}`).sort();
    expect(got).toEqual(['one.ts-three.ts:import', 'one.ts-two.ts:import', 'plan.md-globe.md:link', 'plan.md-other.md:link']);
    expect(h.sent[0]).toMatchObject({ files: 6, read: 6, refused: 0 });
    expect(h.scanner.last()).toBe(h.sent[0]);
  });

  it('reads a file again only when it has changed, and sends only what is new', async () => {
    const h = harness({ ...files });
    h.scanner.onScene(scene);
    await h.fire();
    const first = h.reads.length;
    h.scanner.onScene(scene);
    await h.fire();
    expect(h.reads.length).toBe(first);
    expect(h.sent.length).toBe(1);
    // one.ts no longer imports three.
    h.files['C:/dev/a/src/one.ts'] = "import { two } from './two.js';\n";
    h.mtimes.set('C:/dev/a/src/one.ts', 2);
    h.scanner.onScene(scene);
    await h.fire();
    expect(h.reads.length).toBe(first + 1);
    expect(h.sent.length).toBe(2);
    expect(h.sent[1]!.relations.some((r) => r.b.endsWith('three.ts') || r.a.endsWith('three.ts'))).toBe(false);
  });

  it('never reads a refused place, a folder, a moon, or a file that is not code or a note', async () => {
    const h = harness({ ...files, 'C:/media/clip.mp4': 'xx', 'C:/dev/a/.env': 'SECRET=1' }, (p) => p.endsWith('.env'));
    h.scanner.onScene(sceneOf([
      ...scene.orbit, item('C:/media/clip.mp4'), item('C:/dev/a/.env.ts'), item('C:/dev/a/src', { kind: 'folder' }), item('D:/build/out.js', { moon: 'build' })
    ]));
    // `.env.ts` is code by its name, but the place refuses it: counted, never read.
    await h.fire();
    expect(h.reads.map((r) => r.path)).not.toContain('C:/media/clip.mp4');
    expect(h.reads.map((r) => r.path)).not.toContain('D:/build/out.js');
    expect(h.reads.map((r) => r.path)).not.toContain('C:/dev/a/src');
    expect(h.sent[0]!.refused).toBe(1);
  });

  it('reads at most SCAN_FILES files, each at most SCAN_BYTES', async () => {
    const many: Record<string, string> = {};
    for (let k = 0; k < SCAN_FILES * 3; k++) many[`C:/dev/big/f${k}.ts`] = `import './f${k + 1}';\n${'x'.repeat(SCAN_BYTES * 2)}`;
    const h = harness(many);
    h.scanner.onScene(sceneOf(Object.keys(many).map((p) => item(p))));
    await h.fire();
    expect(h.reads.length).toBe(SCAN_FILES);
    for (const r of h.reads) expect(r.max).toBe(SCAN_BYTES);
    expect(h.sent[0]!.files).toBe(SCAN_FILES);
  });

  it('after dispose, nothing more is scanned or sent', async () => {
    const h = harness(files);
    h.scanner.onScene(scene);
    h.scanner.dispose();
    await h.fire();
    h.scanner.onScene(scene);
    expect(h.pending).toBeNull();
    expect(h.sent.length).toBe(0);
  });
});
