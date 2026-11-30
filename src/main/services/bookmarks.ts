import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync as Database } from 'node:sqlite';
import { app } from 'electron';
import { mergeCatalogue, siteCatalogue, type CatalogueEntry, type CatalogueSource } from '@shared/desktop.js';

/**
 * Bookmarks by voice (docs/11 § Desktop control → Bookmarks by voice; docs/07 § JARVIS Voice, the
 * bookmarks row; docs/12 Part C, fact 3).
 *
 * William's bookmarks, read-only, merged with the named SITES into the one catalogue that the
 * grammar, the planner and `runStep` all read (`mergeCatalogue`, packages/shared/desktop.ts):
 *
 *  - Firefox: `places.sqlite` in the profile Firefox itself uses (profiles.ini's [Install…]
 *    Default, else the profile marked Default, else the newest). Firefox holds it open with a
 *    write-ahead log, so the WAL and then the database are COPIED into `userData/bookmarks/`, the
 *    copy is opened with `readOnly: true` through `node:sqlite` (`moz_bookmarks` joined to
 *    `moz_places`, with each bookmark's folder), and the copy is deleted. Firefox's own files are
 *    only ever read. Tags (the `tags________` root) are not bookmarks and are left out.
 *  - Chrome and Edge: the `Bookmarks` JSON in each profile under `User Data`, read as text.
 *
 * Loaded a few seconds after boot, refreshed every 10 minutes (only when a source file changed),
 * and on demand (`refreshBookmarks`, when a sentence asks for a bookmark that is not there). Held in
 * memory; the log carries counts, never a title or an address. Nothing is uploaded anywhere.
 */

export const REFRESH_MS = 10 * 60_000;
const BOOT_DELAY_MS = 4000;

/** Firefox's root folders, by guid, with the names its own UI gives them. */
const FIREFOX_ROOTS: Record<string, string> = {
  'toolbar_____': 'Bookmarks Toolbar',
  'menu________': 'Bookmarks Menu',
  'unfiled_____': 'Other Bookmarks',
  'mobile______': 'Mobile Bookmarks'
};
const FIREFOX_TAGS = 'tags________';
const FIREFOX_ROOT = 'root________';

/* ────────────────────────── where the files are ────────────────────────── */

/** profiles.ini to profile folders, the one Firefox uses first. Paths are absolute. */
export function firefoxProfileDirs(firefoxDir: string): string[] {
  const ini = join(firefoxDir, 'profiles.ini');
  const ordered: string[] = [];
  const add = (path: string | undefined, relative: boolean): void => {
    if (!path) return;
    const full = relative ? join(firefoxDir, path) : path;
    if (!ordered.includes(full)) ordered.push(full);
  };
  try {
    const text = readFileSync(ini, 'utf8');
    const sections: { name: string; values: Record<string, string> }[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      const head = /^\[(.+)\]$/.exec(line);
      if (head) { sections.push({ name: head[1]!, values: {} }); continue; }
      const kv = /^([^=]+)=(.*)$/.exec(line);
      if (kv && sections.length) sections[sections.length - 1]!.values[kv[1]!.trim()] = kv[2]!.trim();
    }
    // The installed Firefox's own profile first: [Install<hash>] Default=Profiles/xxxx (always relative).
    for (const s of sections) if (/^Install/i.test(s.name)) add(s.values['Default'], true);
    const profiles = sections.filter((s) => /^Profile\d+$/i.test(s.name));
    for (const s of profiles) if (s.values['Default'] === '1') add(s.values['Path'], s.values['IsRelative'] !== '0');
    for (const s of profiles) add(s.values['Path'], s.values['IsRelative'] !== '0');
  } catch {
    // no profiles.ini: every folder under Profiles/
  }
  try {
    const dir = join(firefoxDir, 'Profiles');
    for (const name of readdirSync(dir)) add(join(dir, name), false);
  } catch {
    // no Profiles folder
  }
  return ordered;
}

/**
 * The places.sqlite to read: the first profile in `firefoxProfileDirs` order that has one, unless
 * another profile's is newer by more than a day (a profile left behind by a reinstall).
 */
export function firefoxPlacesFile(firefoxDir: string): string | null {
  const found = firefoxProfileDirs(firefoxDir)
    .map((dir) => join(dir, 'places.sqlite'))
    .map((file) => { try { return { file, mtime: statSync(file).mtimeMs }; } catch { return null; } })
    .filter((f): f is { file: string; mtime: number } => !!f);
  if (!found.length) return null;
  const first = found[0]!;
  const newest = [...found].sort((a, b) => b.mtime - a.mtime)[0]!;
  return newest.mtime - first.mtime > 86_400_000 ? newest.file : first.file;
}

/** Each Chromium profile's Bookmarks file under a `User Data` folder: Default, then Profile 1, 2 … */
export function chromiumBookmarkFiles(userDataDir: string): string[] {
  let names: string[] = [];
  try { names = readdirSync(userDataDir); } catch { return []; }
  return names
    .filter((n) => n === 'Default' || /^Profile \d+$/.test(n))
    .sort((a, b) => (a === 'Default' ? -1 : b === 'Default' ? 1 : a.localeCompare(b, undefined, { numeric: true })))
    .map((n) => join(userDataDir, n, 'Bookmarks'))
    .filter((f) => existsSync(f));
}

/* ────────────────────────── reading ────────────────────────── */

/**
 * node:sqlite, as db.ts uses it (Electron bundles Node 24). Reached through getBuiltinModule rather
 * than an import so a vitest run (whose loader does not know the newer builtin) can load this file.
 */
function sqlite(): typeof import('node:sqlite') {
  return process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
}

interface FolderRow { id: number; parent: number; title: string | null; guid: string | null }
interface MarkRow { parent: number; title: string | null; ptitle: string | null; url: string | null }

/**
 * Every bookmark in a places.sqlite, opened READ-ONLY: its title (or the page's own title when the
 * bookmark has none), its address, and the folder it sits in. Tags, separators, folders and
 * anything that is not http(s) are left out. Throws when the file is not a places database.
 */
export function readPlaces(file: string): CatalogueEntry[] {
  const db: Database = new (sqlite().DatabaseSync)(file, { readOnly: true });
  try {
    const folders = new Map<number, FolderRow>();
    for (const row of db.prepare('SELECT id, parent, title, guid FROM moz_bookmarks WHERE type = 2').all() as unknown as FolderRow[]) folders.set(Number(row.id), row);
    const marks = db.prepare(
      'SELECT b.parent AS parent, b.title AS title, p.title AS ptitle, p.url AS url FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.type = 1 ORDER BY b.parent, b.position'
    ).all() as unknown as MarkRow[];
    const underTags = (id: number): boolean => {
      for (let f = folders.get(id), hops = 0; f && hops < 64; f = folders.get(Number(f.parent)), hops++) if (f.guid === FIREFOX_TAGS) return true;
      return false;
    };
    const folderName = (id: number): string | undefined => {
      const f = folders.get(id);
      if (!f || f.guid === FIREFOX_ROOT) return undefined;
      if (f.guid && FIREFOX_ROOTS[f.guid]) return FIREFOX_ROOTS[f.guid];
      return f.title?.trim() || undefined;
    };
    const out: CatalogueEntry[] = [];
    for (const m of marks) {
      const parent = Number(m.parent);
      if (underTags(parent)) continue;
      const url = typeof m.url === 'string' ? m.url : '';
      if (!/^https?:\/\//i.test(url)) continue;
      const name = (m.title ?? '').trim() || (m.ptitle ?? '').trim();
      if (!name) continue;
      const folder = folderName(parent);
      out.push({ name, url, source: 'firefox', ...(folder ? { folder } : {}) });
    }
    return out;
  } finally {
    db.close();
  }
}

interface ChromiumNode { type?: unknown; name?: unknown; url?: unknown; children?: unknown }

/** A Chromium Bookmarks file's text to entries: every `url` node, with the folder it sits in. */
export function parseChromiumBookmarks(text: string, source: Extract<CatalogueSource, 'chrome' | 'edge'>): CatalogueEntry[] {
  let root: { roots?: Record<string, ChromiumNode> };
  try { root = JSON.parse(text) as typeof root; } catch { return []; }
  const out: CatalogueEntry[] = [];
  const walk = (node: ChromiumNode, folder: string | undefined, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 32) return;
    if (node.type === 'url') {
      const url = typeof node.url === 'string' ? node.url : '';
      const name = typeof node.name === 'string' ? node.name.trim() : '';
      if (name && /^https?:\/\//i.test(url)) out.push({ name, url, source, ...(folder ? { folder } : {}) });
      return;
    }
    const here = typeof node.name === 'string' && node.name.trim() ? node.name.trim() : folder;
    if (Array.isArray(node.children)) for (const child of node.children) walk(child as ChromiumNode, here, depth + 1);
  };
  for (const r of Object.values(root?.roots ?? {})) walk(r, undefined, 0);
  return out;
}

/**
 * Copy a database and its WAL beside each other, the database FIRST (review, 2026-11-12): a commit
 * between the two copies then only adds newer frames to the WAL, which is the normal case, and a
 * checkpoint between them leaves a WAL whose salt no longer matches, which SQLite ignores. The
 * other order could replay older frames over a newer database.
 */
async function copyWithWal(file: string, dest: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(dest + suffix, { force: true });
  await copyFile(file, dest);
  if (existsSync(file + '-wal')) await copyFile(file + '-wal', dest + '-wal');
}

function dropCopy(dest: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try { rmSync(dest + suffix, { force: true }); } catch { /* still open: overwritten next time */ }
  }
}

/** Firefox's bookmarks from a copy in `tempDir`, which is removed after. Read once more if the first read fails. */
export async function readFirefoxCopy(placesFile: string, tempDir: string): Promise<CatalogueEntry[]> {
  mkdirSync(tempDir, { recursive: true });
  const dest = join(tempDir, 'places-copy.sqlite');
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await copyWithWal(placesFile, dest);
      return readPlaces(dest);
    } catch (err) {
      lastError = err;
    } finally {
      dropCopy(dest);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('could not read the Firefox bookmarks');
}

/* ────────────────────────── the catalogue in memory ────────────────────────── */

export interface BookmarkSources {
  /** %APPDATA%/Mozilla/Firefox */
  firefoxDir?: string;
  /** %LOCALAPPDATA%/Google/Chrome/User Data */
  chromeDir?: string;
  /** %LOCALAPPDATA%/Microsoft/Edge/User Data */
  edgeDir?: string;
  /** Where the places.sqlite copy is made and removed. */
  tempDir: string;
}

export interface BookmarkLoad {
  entries: CatalogueEntry[];
  counts: Record<'firefox' | 'chrome' | 'edge', number>;
  errors: string[];
  /** The source files' sizes and times: an unchanged stamp means nothing to re-read. */
  stamp: string;
}

function stampOf(files: readonly string[]): string {
  return files.map((f) => { try { const s = statSync(f); return `${f}:${s.size}:${Math.round(s.mtimeMs)}`; } catch { return `${f}:-`; } }).join('|');
}

/** The files a load reads, for the stamp: places.sqlite and its WAL, and each Bookmarks JSON. */
export function sourceFiles(src: BookmarkSources): { places: string | null; chrome: string[]; edge: string[] } {
  return {
    places: src.firefoxDir ? firefoxPlacesFile(src.firefoxDir) : null,
    chrome: src.chromeDir ? chromiumBookmarkFiles(src.chromeDir) : [],
    edge: src.edgeDir ? chromiumBookmarkFiles(src.edgeDir) : []
  };
}

/** Every bookmark from every source that exists; a source that fails is counted as an error and skipped. */
export async function loadBookmarks(src: BookmarkSources): Promise<BookmarkLoad> {
  const files = sourceFiles(src);
  const counts = { firefox: 0, chrome: 0, edge: 0 };
  const errors: string[] = [];
  const entries: CatalogueEntry[] = [];
  if (files.places) {
    try {
      const marks = await readFirefoxCopy(files.places, src.tempDir);
      counts.firefox = marks.length;
      entries.push(...marks);
    } catch (err) {
      errors.push(`firefox: ${(err as Error).message}`);
    }
  }
  for (const [source, list] of [['chrome', files.chrome], ['edge', files.edge]] as const) {
    for (const file of list) {
      try {
        const marks = parseChromiumBookmarks(await readFile(file, 'utf8'), source);
        counts[source] += marks.length;
        entries.push(...marks);
      } catch (err) {
        errors.push(`${source}: ${(err as Error).message}`);
      }
    }
  }
  const stamp = stampOf([...(files.places ? [files.places, `${files.places}-wal`] : []), ...files.chrome, ...files.edge]);
  return { entries, counts, errors, stamp };
}

let loaded: { at: number; stamp: string; merged: CatalogueEntry[]; counts: BookmarkLoad['counts'] } | null = null;
let loading: Promise<void> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

function machineSources(): BookmarkSources {
  const appData = process.env['APPDATA'] ?? '';
  const local = process.env['LOCALAPPDATA'] ?? '';
  return {
    ...(appData ? { firefoxDir: join(appData, 'Mozilla', 'Firefox') } : {}),
    ...(local ? { chromeDir: join(local, 'Google', 'Chrome', 'User Data'), edgeDir: join(local, 'Microsoft', 'Edge', 'User Data') } : {}),
    tempDir: join(app.getPath('userData'), 'bookmarks')
  };
}

/**
 * Read the bookmarks again. Skipped when no source file has changed since the last read, unless
 * `force`. Never throws; a failed read keeps the catalogue it had.
 */
export function refreshBookmarks(opts: { force?: boolean } = {}): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    try {
      const src = machineSources();
      if (loaded && !opts.force) {
        const files = sourceFiles(src);
        const stamp = stampOf([...(files.places ? [files.places, `${files.places}-wal`] : []), ...files.chrome, ...files.edge]);
        if (stamp === loaded.stamp) { loaded.at = Date.now(); return; }
      }
      const result = await loadBookmarks(src);
      // A read that found nothing at all, after one that found something, is a failed read: keep the old.
      if (loaded && !result.entries.length && result.errors.length) {
        console.warn(`[bookmarks] the read failed (${result.errors.join('; ')}); keeping the last catalogue`);
        return;
      }
      loaded = { at: Date.now(), stamp: result.stamp, merged: mergeCatalogue(result.entries), counts: result.counts };
      console.log(`[bookmarks] ${result.counts.firefox} from Firefox, ${result.counts.chrome} from Chrome, ${result.counts.edge} from Edge${result.errors.length ? ` (${result.errors.join('; ')})` : ''}`);
    } catch (err) {
      console.warn('[bookmarks] could not read the bookmarks:', (err as Error).message);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Load now, and every REFRESH_MS after. Idempotent. */
export function startBookmarks(): void {
  if (!timer) {
    timer = setInterval(() => { void refreshBookmarks(); }, REFRESH_MS);
    timer.unref?.();
  }
  void refreshBookmarks();
}

/** Resolves once the bookmarks have been read at least once (the first sentence after boot waits for it). */
export async function ensureBookmarks(): Promise<void> {
  if (loaded) return;
  startBookmarks();
  await (loading ?? Promise.resolve());
}

/** The merged catalogue as it stands: the named sites, then the bookmarks (only the sites before the first read). */
export function catalogue(): CatalogueEntry[] {
  return loaded?.merged ?? siteCatalogue();
}

/** How many bookmarks are held, per browser (for a status line; never their titles). */
export function bookmarkCounts(): BookmarkLoad['counts'] | null {
  return loaded?.counts ?? null;
}

// Loaded at boot without a hook in index.ts: this module is imported by services/desktop.ts at
// startup. Only inside Electron (a test that imports the readers starts nothing).
if (process.versions['electron']) {
  const boot = setTimeout(() => startBookmarks(), BOOT_DELAY_MS);
  boot.unref?.();
}
