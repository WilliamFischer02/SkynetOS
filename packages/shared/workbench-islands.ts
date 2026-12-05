/**
 * The relations between files on the JARVIS globe (docs/14-WORKBENCH.md § Islands and inks,
 * 2026-12-05): what joins two files, for the land's traces and bridges.
 *
 * The islands themselves are the world map's land (packages/shared/workbench-land.ts): every file a
 * cell, every cell its file's country, the land cut into islands under caps, the same outside and
 * inside. This file says only which files have something to do with each other: pairs with a weight
 * 0..1 and where the relation came from (`RelationSource`). Several relations of one pair combine as
 * independent evidence (1 - (1 - w1)(1 - w2)...). Where they come from today: markdown links and
 * wiki links between notes and imports between code (strong; read from the files' first bytes by
 * main, src/main/services/globe-relations.ts, with `refsOf` and `relationsFromRefs` below), a shared
 * folder (weak, `folderRelations`, from the paths alone), and, when it lands, the Obsidian vault
 * graph (`relationsFromGraph`: THE SEAM for packages/shared/vault-graph.ts, which this file does not
 * import). The window takes main's payload whole or not at all (`readGlobeRelations`).
 *
 * (The first cut of 2026-12-05 drew its own circuit-board islands round the pinned dots from these
 * relations, here. It was replaced the same day by the one land: two land models were one too many.)
 *
 * Pure. No WebGL, no clock, no file system.
 */

/* ────────────────────────── relations ────────────────────────── */

/** Where a relation came from. */
export type RelationSource = 'link' | 'import' | 'folder' | 'vault';
export const RELATION_SOURCES: readonly RelationSource[] = ['link', 'import', 'folder', 'vault'];

/** Two dots that have something to do with each other: ids as the dots carry them, a weight 0..1. */
export interface Relation {
  a: string;
  b: string;
  weight: number;
  source: RelationSource;
}

/** What each source is worth, unless the producer says otherwise. A shared folder is weak: it makes bridges, never an island by itself. */
export const RELATION_WEIGHT: Readonly<Record<RelationSource, number>> = Object.freeze({ link: 0.85, import: 0.8, vault: 0.85, folder: 0.3 });

/** A path as the globe keys it: forward slashes, no trailing slash, lower case. */
export function keyPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function parentKey(path: string): string {
  const p = keyPath(path);
  const i = p.lastIndexOf('/');
  return i <= 0 ? '' : p.slice(0, i);
}

function stemOf(path: string): string {
  const p = keyPath(path);
  const name = p.slice(p.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function extOf(path: string): string {
  const p = keyPath(path);
  const name = p.slice(p.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

/**
 * Files that share a folder, as WEAK relations: each to the next of its folder in path order (a
 * chain, so k siblings give k - 1 relations, not k squared). At most `maxPerFolder` of a folder.
 */
export function folderRelations(ids: readonly string[], paths: readonly string[], weight: number = RELATION_WEIGHT.folder, maxPerFolder = 64): Relation[] {
  const groups = new Map<string, { id: string; key: string }[]>();
  const n = Math.min(ids.length, paths.length);
  for (let i = 0; i < n; i++) {
    const path = paths[i]!;
    if (!path) continue;
    const parent = parentKey(path);
    if (!parent) continue;
    let g = groups.get(parent);
    if (!g) { g = []; groups.set(parent, g); }
    g.push({ id: ids[i]!, key: keyPath(path) });
  }
  const out: Relation[] = [];
  const parents = [...groups.keys()].sort();
  for (const parent of parents) {
    const g = groups.get(parent)!.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0)).slice(0, maxPerFolder);
    for (let k = 1; k < g.length; k++) {
      if (g[k]!.id === g[k - 1]!.id) continue;
      out.push({ a: g[k - 1]!.id, b: g[k]!.id, weight, source: 'folder' });
    }
  }
  return out;
}

/** What a file's text points at, before anything is resolved. */
export interface TextRefs {
  /** Import, require and `from` specifiers, as written. */
  imports: string[];
  /** Markdown link targets, as written (no URLs, no bare anchors). */
  links: string[];
  /** Wiki link names (`[[Name]]`, `[[Name|alias]]`, `[[Name#heading]]`): the name. */
  wikis: string[];
}

const CODE_EXTS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'py', 'vue', 'svelte']);
const NOTE_EXTS = new Set(['md', 'markdown', 'mdx', 'txt']);

/** Whether `refsOf` reads anything in a file of this name: code or a note. Main reads no other file's text for the islands. */
export function hasRefs(path: string): boolean {
  const ext = extOf(path);
  return CODE_EXTS.has(ext) || NOTE_EXTS.has(ext);
}
/** Specifiers of code: `from 'x'`, `import 'x'`, `require('x')`, `import('x')`. */
const JS_SPEC = /\b(?:from|import|require)\s*\(?\s*['"]([^'"\n]{1,200})['"]/g;
const PY_FROM = /^[ \t]*from[ \t]+([.\w]{1,200})[ \t]+import\b/gm;
const PY_IMPORT = /^[ \t]*import[ \t]+([\w.]{1,200})/gm;
const MD_LINK = /\[[^\]\n]{0,200}\]\(\s*<?([^)\s>]{1,300})>?(?:\s+"[^"\n]*")?\s*\)/g;
const WIKI = /\[\[([^\]|#\n]{1,200})(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;

/**
 * The references a file's text makes, by its kind: imports for code, links and wiki links for
 * notes. Reads only what it is given (the caller caps the bytes) and keeps at most `maxRefs` of
 * each kind. Pure.
 */
export function refsOf(path: string, text: string, maxRefs = 256): TextRefs {
  const ext = extOf(path);
  const out: TextRefs = { imports: [], links: [], wikis: [] };
  const take = (re: RegExp, into: string[], src: string): void => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while (into.length < maxRefs && (m = re.exec(src)) !== null) into.push(m[1]!.trim());
  };
  if (CODE_EXTS.has(ext)) {
    if (ext === 'py') { take(PY_FROM, out.imports, text); take(PY_IMPORT, out.imports, text); }
    else take(JS_SPEC, out.imports, text);
  }
  if (NOTE_EXTS.has(ext)) {
    take(MD_LINK, out.links, text);
    take(WIKI, out.wikis, text);
    out.links = out.links.filter((l) => !/^[a-z][a-z0-9+.-]*:/i.test(l) && !l.startsWith('#'));
  }
  return out;
}

function joinPath(dir: string, rel: string): string {
  const parts = dir ? dir.split('/') : [];
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (parts.length > 1) parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join('/');
}

const IMPORT_TRY = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.py', '.json', '/index.ts', '/index.tsx', '/index.js', '/__init__.py'];

/**
 * Relations between the dots that their texts' references resolve to. `all` is every dot (id and
 * path); `files` the ones whose text was read, with what it refers to. A relative reference is
 * resolved against its file's folder (a TypeScript `.js` that is really a `.ts` included); anything
 * else by its last name, and only when exactly one dot has that name. Unresolved references are
 * nothing. Pure.
 */
export function relationsFromRefs(
  files: readonly { id: string; path: string; refs: TextRefs }[],
  all: readonly { id: string; path: string }[],
  weights: Readonly<Record<RelationSource, number>> = RELATION_WEIGHT
): Relation[] {
  const byPath = new Map<string, string>();
  const byStem = new Map<string, string[]>();
  for (const d of all) {
    const k = keyPath(d.path);
    byPath.set(k, d.id);
    const s = stemOf(k);
    const list = byStem.get(s);
    if (list) { if (!list.includes(d.id)) list.push(d.id); } else byStem.set(s, [d.id]);
  }
  const out: Relation[] = [];
  const seen = new Set<string>();
  const add = (a: string, b: string, weight: number, source: RelationSource): void => {
    if (a === b) return;
    const key = a < b ? `${a}\n${b}\n${source}` : `${b}\n${a}\n${source}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ a, b, weight, source });
  };
  const unique = (stem: string): string | null => {
    const list = byStem.get(stem.toLowerCase());
    return list && list.length === 1 ? list[0]! : null;
  };
  for (const f of files) {
    const dir = parentKey(f.path);
    for (const spec of f.refs.imports) {
      const s = spec.replace(/\\/g, '/');
      let hit: string | null = null;
      if (s.startsWith('./') || s.startsWith('../') || /^\.+\w/.test(s)) {
        // Python's relative `.mod` / `..pkg.mod` reads as a path; JS's `./x.js` may be `./x.ts`.
        const rel = s.startsWith('.') && !s.startsWith('./') && !s.startsWith('../')
          ? s.replace(/^(\.+)/, (dots) => (dots.length === 1 ? './' : '../'.repeat(dots.length - 1))).replace(/(?<=\w)\.(?=\w)/g, '/')
          : s;
        const base = joinPath(dir, rel.toLowerCase());
        const bare = base.replace(/\.(m|c)?jsx?$/, '');
        for (const t of IMPORT_TRY) {
          hit = byPath.get(base + t) ?? byPath.get(bare + t) ?? null;
          if (hit) break;
        }
      } else {
        // A package, an alias (`@shared/x.js`), a dotted module: by its last name, only when that is unambiguous.
        const last = s.split(/[/.]/).filter(Boolean);
        const tail = s.includes('/') ? stemOf(s) : last[last.length - 1] ?? '';
        if (tail && tail !== 'index') hit = unique(tail);
      }
      if (hit) add(f.id, hit, weights.import, 'import');
    }
    for (const link of f.refs.links) {
      let target = link.split('#')[0]!.split('?')[0]!;
      try { target = decodeURIComponent(target); } catch { /* as written */ }
      if (!target) continue;
      const base = joinPath(dir, keyPath(target));
      const hit = byPath.get(base) ?? byPath.get(`${base}.md`) ?? (target.includes('/') ? null : unique(stemOf(target)));
      if (hit) add(f.id, hit, weights.link, 'link');
    }
    for (const name of f.refs.wikis) {
      const n = name.trim();
      if (!n) continue;
      const hit = n.includes('/') ? (byPath.get(joinPath(dir, `${keyPath(n)}.md`)) ?? byPath.get(keyPath(n)) ?? unique(stemOf(n))) : unique(stemOf(n));
      if (hit) add(f.id, hit, weights.link, 'link');
    }
  }
  return out;
}

/**
 * THE SEAM for the vault graph (packages/shared/vault-graph.ts, built elsewhere and not imported):
 * its edges, as relations between the dots that are its notes. Takes the graph's shape and nothing
 * more (`vault`, `nodes[].path`, `edges` as index pairs), and `idOf`, which says which dot a path
 * is (by `keyPath`; a note that is not on the globe is skipped). Paths relative to the vault are
 * joined to it.
 */
export function relationsFromGraph(
  graph: { vault?: string; nodes: readonly { path: string }[]; edges: readonly (readonly [number, number])[] },
  idOf: ReadonlyMap<string, string>,
  weight: number = RELATION_WEIGHT.vault
): Relation[] {
  const root = graph.vault ? keyPath(graph.vault) : '';
  const full = (p: string): string => {
    const k = keyPath(p);
    return root && !/^[a-z]:\//.test(k) && !k.startsWith('/') ? `${root}/${k}` : k;
  };
  const out: Relation[] = [];
  for (const [from, to] of graph.edges) {
    const a = graph.nodes[from], b = graph.nodes[to];
    if (!a || !b) continue;
    const ia = idOf.get(full(a.path)), ib = idOf.get(full(b.path));
    if (ia && ib && ia !== ib) out.push({ a: ia, b: ib, weight, source: 'vault' });
  }
  return out;
}

/** What main sends the JARVIS window (`hologram:relations`): the relations it read, and how much it read. */
export interface GlobeRelations {
  relations: Relation[];
  /** Files asked about, files whose text was read, files refused (not a place, a secret, unreadable). */
  files: number;
  read: number;
  refused: number;
}

export const MAX_WIRE_RELATIONS = 16384;

/** The window's reader: the payload whole, or null (refused whole) when any part of it is not what it says. */
export function readGlobeRelations(raw: unknown): GlobeRelations | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rels = r['relations'];
  if (!Array.isArray(rels) || rels.length > MAX_WIRE_RELATIONS) return null;
  const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1e7 ? v : null);
  const files = count(r['files']), read = count(r['read']), refused = count(r['refused']);
  if (files === null || read === null || refused === null) return null;
  const out: Relation[] = [];
  for (const x of rels) {
    if (!x || typeof x !== 'object') return null;
    const o = x as Record<string, unknown>;
    const a = o['a'], b = o['b'], w = o['weight'], s = o['source'];
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a.length > 4096 || b.length > 4096) return null;
    if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 1) return null;
    if (typeof s !== 'string' || !(RELATION_SOURCES as readonly string[]).includes(s)) return null;
    out.push({ a, b, weight: w, source: s as RelationSource });
  }
  return { relations: out, files, read, refused };
}

/** Why two islands have a bridge between them (workbench-land.ts). */
export type BridgeReason = 'loose' | 'far' | 'split';
