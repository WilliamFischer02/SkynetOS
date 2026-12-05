import { open, stat } from 'node:fs/promises';
import type { HoloScene } from '@shared/holo-scene.js';
import { hasRefs, keyPath, refsOf, relationsFromRefs, type GlobeRelations, type TextRefs } from '@shared/workbench-islands.js';
import { readPlace } from './path-admit.js';
import { trustedRoots } from './settings.js';

/**
 * ISLANDS' RELATIONS (2026-12-05, docs/14-WORKBENCH.md § Islands and inks): what the files pinned on
 * the JARVIS globe say about each other, read in main, off the window's thread, and sent to it as
 * `hologram:relations` (packages/shared/workbench-islands.ts `GlobeRelations`).
 *
 * Bounded every way:
 *   - a scan runs `SCAN_DEBOUNCE_MS` after the scene last changed, never more than one at a time;
 *   - it reads at most `SCAN_FILES` files (the most recent first), and of each at most the first
 *     `SCAN_BYTES`; only code and notes (`hasRefs`), nothing else's text;
 *   - a file is read only where it really is and only if it may be (path-admit.ts `readPlace`: under
 *     a trusted root, not a secret, not in `.git` or `node_modules`), the same rule as the globe's
 *     content panel;
 *   - a file whose size and modified time have not changed is not read again (`cache`, at most
 *     `CACHE_MAX` entries, the oldest first out);
 *   - what goes to the window is sent only when it differs from what was sent.
 *
 * What they draw (the window's packages/shared/workbench-land.ts): a strong relation between files on
 * two islands is a bridge, within one island a trace. Folders need no relation: on the map a folder
 * is already a country or a province, its own land.
 * THE SEAM for the vault's links (packages/shared/vault-graph.ts) is `relationsFromGraph` in
 * workbench-islands.ts: when the vault's graph is wanted on the globe, its relations are appended to
 * `relations` below, and nothing else changes.
 */

export const SCAN_DEBOUNCE_MS = 400;
export const SCAN_FILES = 48;
export const SCAN_BYTES = 32 * 1024;
export const CACHE_MAX = 512;

export interface GlobeRelationsDeps {
  /** Where a path really is, if its text may be read; null refuses it. */
  place(path: string): string | null;
  /** A real path's size and modified time, or null when it is not a file. */
  stat(real: string): Promise<{ size: number; mtimeMs: number } | null>;
  /** The first `max` bytes of a real file, as text, or null. */
  read(real: string, max: number): Promise<string | null>;
  send(payload: GlobeRelations): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface GlobeRelationsScanner {
  onScene(scene: HoloScene): void;
  /** What was last sent, for a window that has just loaded. */
  last(): GlobeRelations | null;
  /** Resolves when no scan is waiting or running (for a test). */
  idle(): Promise<void>;
  dispose(): void;
}

export function createGlobeRelations(deps: GlobeRelationsDeps): GlobeRelationsScanner {
  let scene: HoloScene | null = null;
  let timer: unknown = null;
  let running: Promise<void> | null = null;
  let again = false;
  let disposed = false;
  let sent: GlobeRelations | null = null;
  let sentKey = '';
  const cache = new Map<string, { stamp: string; refs: TextRefs }>();

  const scan = async (): Promise<void> => {
    const now = scene;
    if (!now) return;
    const all = now.orbit.filter((i) => !i.moon).map((i) => ({ id: i.id, path: i.path }));
    const files: { id: string; path: string; refs: TextRefs }[] = [];
    let asked = 0, read = 0, refused = 0;
    for (const item of now.orbit) {
      if (asked >= SCAN_FILES) break;
      if (item.moon || item.kind === 'folder' || !hasRefs(item.path)) continue;
      asked++;
      const real = deps.place(item.path);
      if (!real) { refused++; continue; }
      const st = await deps.stat(real).catch(() => null);
      if (!st) { refused++; continue; }
      const stamp = `${st.size}:${st.mtimeMs}`;
      const key = keyPath(real);
      let hit = cache.get(key);
      if (!hit || hit.stamp !== stamp) {
        const text = await deps.read(real, SCAN_BYTES).catch(() => null);
        if (text === null) { refused++; continue; }
        hit = { stamp, refs: refsOf(item.path, text) };
        cache.delete(key);
        cache.set(key, hit);
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      }
      read++;
      files.push({ id: item.id, path: item.path, refs: hit.refs });
    }
    if (disposed) return;
    const relations = relationsFromRefs(files, all);
    const payload: GlobeRelations = { relations, files: asked, read, refused };
    const key = JSON.stringify(relations);
    if (key === sentKey && sent) return;
    sentKey = key;
    sent = payload;
    deps.send(payload);
  };

  const run = (): void => {
    timer = null;
    if (disposed) return;
    if (running) { again = true; return; }
    running = scan()
      .catch((err: unknown) => { console.warn('[globe-relations] a scan failed:', err instanceof Error ? err.message : String(err)); })
      .finally(() => {
        running = null;
        if (again && !disposed) { again = false; run(); }
      });
  };

  return {
    onScene(next) {
      if (disposed) return;
      scene = next;
      if (timer !== null) deps.clearTimer(timer);
      timer = deps.setTimer(run, SCAN_DEBOUNCE_MS);
    },
    last: () => sent,
    async idle() {
      while (running || again) await (running ?? Promise.resolve());
    },
    dispose() {
      disposed = true;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    }
  };
}

/* ── the app's one scanner ── */

let scanner: GlobeRelationsScanner | null = null;
let unsubscribe: (() => void) | null = null;

async function readHead(real: string, max: number): Promise<string | null> {
  const handle = await open(real, 'r');
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await handle.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * At app.whenReady, beside `attachHologramScene(onScene)`: scan as the scene changes and hand each
 * new payload to `send` (the JARVIS window's `hologram:relations`).
 */
export function startGlobeRelations(subscribe: (cb: (scene: HoloScene) => void) => () => void, send: (payload: GlobeRelations) => void): void {
  stopGlobeRelations();
  scanner = createGlobeRelations({
    place: (path) => readPlace(path, { trustedRoots }),
    stat: async (real) => { const s = await stat(real); return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null; },
    read: readHead,
    send,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  });
  const s = scanner;
  unsubscribe = subscribe((scene) => s.onScene(scene));
}

export function stopGlobeRelations(): void {
  unsubscribe?.();
  unsubscribe = null;
  scanner?.dispose();
  scanner = null;
}

/** What the window was last sent, to send again when it has (re)loaded. */
export function lastGlobeRelations(): GlobeRelations | null {
  return scanner?.last() ?? null;
}
