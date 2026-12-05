/**
 * THE VAULT'S DOT MATRIX: every note in an Obsidian vault as a dot, every link between two notes as
 * a line, each dot sized by how often that note is opened.
 *
 * William, 2026-12-05: "a dot matrix in the similar style to what we're generally developing to pop
 * up in the window with the chat for that agent, where the dot matrix represents all the files and
 * their interconnections / references to eachother, and their dots are scaled based on frequency of
 * accessing that file."
 *
 * This file is the pure half: what a note links to, what each link means, the graph, where each dot
 * sits in a 3D cloud, how big a dot is, and which notes Obsidian opened between two snapshots of its
 * workspace. No disk. src/main/services/vault-graph.ts reads the vault (read-only, bounded, and never
 * a file OneDrive keeps only in the cloud); src/renderer/ui/console/vault-matrix.tsx draws it.
 *
 * Paths are vault-relative with forward slashes, as Obsidian writes them.
 */

/** At most this many notes are read; past it the matrix says it is showing the first ones. */
export const MAX_NOTES = 5000;
/** At most this much of one note is read for its links. A note past it is marked `partial`. */
export const MAX_NOTE_BYTES = 256 * 1024;
/**
 * Iterations of the layout, the same for every vault: a fixed count is what makes it reproducible.
 * 60 rather than 90: as tight (links to general distance within 2%), a third faster, and a note
 * added with a link moves the rest about a third less (measured on made-up vaults of 120 to 800).
 */
export const LAYOUT_ITERATIONS = 60;

/* ────────────────────────── links ────────────────────────── */

export interface RawLink {
  /** The link's path, as written: no alias, no heading, no block id. */
  target: string;
  /** `![[…]]` or `![](…)`: shown inside the note rather than linked from it. */
  embed: boolean;
  form: 'wiki' | 'md';
}

/** Blank out the backtick spans of one line, keeping its length. A run is closed only by a run of the same length. */
function blankInlineCode(line: string): string {
  if (!line.includes('`')) return line;
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      out += line[i];
      i++;
      continue;
    }
    let j = i;
    while (j < line.length && line[j] === '`') j++;
    const run = j - i;
    let close = -1;
    let k = j;
    while (k < line.length) {
      if (line[k] !== '`') {
        k++;
        continue;
      }
      let m = k;
      while (m < line.length && line[m] === '`') m++;
      if (m - k === run) {
        close = k;
        break;
      }
      k = m;
    }
    if (close < 0) {
      // No closing run: the backticks are just backticks.
      out += line.slice(i, j);
      i = j;
      continue;
    }
    out += ' '.repeat(close + run - i);
    i = close + run;
  }
  return out;
}

/**
 * The note with its code and comments blanked: fenced blocks (``` or ~~~, closed only by the same
 * character at least as long; an unclosed fence runs to the end, as in CommonMark), inline code of
 * any backtick length, `%%Obsidian comments%%` and `<!-- HTML comments -->`. Line breaks are kept.
 *
 * Indented code (four spaces) is NOT blanked: in a note, four spaces is far more often a nested list
 * item than code, and a link in a nested list is a link.
 */
export function stripCode(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let fence: { char: string; length: number } | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (closer && closer[1]![0] === fence.char && closer[1]!.length >= fence.length) fence = null;
      out.push('');
      continue;
    }
    if (opener) {
      // A backtick fence's info string may not contain a backtick; then it is not a fence.
      const rest = line.slice(line.indexOf(opener[1]!) + opener[1]!.length);
      if (opener[1]![0] === '~' || !rest.includes('`')) {
        fence = { char: opener[1]![0]!, length: opener[1]!.length };
        out.push('');
        continue;
      }
    }
    out.push(blankInlineCode(line));
  }
  const blank = (text: string): string => text.replace(/[^\n]/g, ' ');
  return out.join('\n').replace(/%%[\s\S]*?(?:%%|$)/g, blank).replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
}

/** The path of a wikilink's inside: before the alias, before the heading or block. */
function wikiTarget(inside: string): string {
  const bar = inside.indexOf('|');
  let target = bar >= 0 ? inside.slice(0, bar) : inside;
  // In a table the alias pipe is written `\|`.
  target = target.replace(/\\$/, '');
  const hash = target.indexOf('#');
  if (hash >= 0) target = target.slice(0, hash);
  return target.trim();
}

/** The path of a markdown link's destination, or null when it is not a file in the vault. */
function mdTarget(destination: string): string | null {
  let url = destination.trim();
  if (url.startsWith('<')) {
    const end = url.indexOf('>');
    url = end > 0 ? url.slice(1, end) : url.slice(1);
  } else if (/\s/.test(url)) {
    // A destination with a space is a link only when what follows the space is a title.
    const titled = /^(\S+)\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/.exec(url);
    if (!titled) return null;
    url = titled[1]!;
  }
  // A scheme (https:, obsidian:, mailto:) or a drive (C:) is not a path inside the vault; nor is an anchor.
  if (!url || url.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(url)) return null;
  try {
    url = decodeURIComponent(url);
  } catch {
    // A stray % is a character, not an escape.
  }
  const hash = url.indexOf('#');
  if (hash >= 0) url = url.slice(0, hash);
  url = url.trim();
  return url || null;
}

/**
 * Every link in a note, in order: `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `![[embed]]`,
 * and `[text](relative/path.md)` / `![](image.png)`. Code and comments are skipped (`stripCode`).
 * A wikilink in the frontmatter (`related: "[[Note]]"`) counts, as it does in Obsidian's own graph.
 * A link to a heading of the same note (`[[#Heading]]`) points at nothing else and is left out.
 */
export function parseLinks(markdown: string): RawLink[] {
  const text = stripCode(markdown);
  const found: { at: number; link: RawLink }[] = [];
  const wiki = /(!?)\[\[([^[\]\n]+?)\]\]/g;
  for (const m of text.matchAll(wiki)) {
    const target = wikiTarget(m[2] ?? '');
    if (target) found.push({ at: m.index ?? 0, link: { target, embed: m[1] === '!', form: 'wiki' } });
  }
  // Wikilinks blanked first, so `[[A]](b.md)` is not also read as a markdown link.
  const rest = text.replace(wiki, (whole) => ' '.repeat(whole.length));
  const md = /(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g;
  for (const m of rest.matchAll(md)) {
    const target = mdTarget(m[3] ?? '');
    if (target) found.push({ at: m.index ?? 0, link: { target, embed: m[1] === '!', form: 'md' } });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.link);
}

/* ────────────────────────── resolving a link ────────────────────────── */

export interface LinkIndex {
  /** Lowercased path → the path as it is. */
  byPath: Map<string, string>;
  /** Lowercased file name (with its extension) → every path with that name. */
  byName: Map<string, string[]>;
}

export function buildLinkIndex(paths: readonly string[]): LinkIndex {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const path of paths) {
    const lower = path.toLowerCase();
    if (byPath.has(lower)) continue;
    byPath.set(lower, path);
    const name = lower.slice(lower.lastIndexOf('/') + 1);
    const list = byName.get(name);
    if (list) list.push(path);
    else byName.set(name, [path]);
  }
  for (const list of byName.values()) list.sort(comparePaths);
  return { byPath, byName };
}

export type Resolution =
  | { kind: 'resolved'; path: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'unresolved' };

/** `a/./b/../c` → `a/c`; null when `..` climbs out of the vault. */
function normalisePath(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/**
 * What a link means, the way Obsidian finds it: the exact path relative to the linking note first,
 * then the exact path from the vault root, then a file of that name (or ending in that partial path)
 * anywhere in the vault. All without case, as Windows and Obsidian compare. Each step tries the path
 * as written and then with `.md` added, so `[[v1.2 plan]]` finds `v1.2 plan.md`.
 *
 * Where Obsidian would pick one of two same-named notes by its own preference, this says AMBIGUOUS
 * and names both: the matrix draws no line it cannot stand behind.
 */
export function resolveLink(target: string, sourcePath: string, index: LinkIndex): Resolution {
  let t = target.replace(/\\/g, '/').trim();
  const hash = t.indexOf('#');
  if (hash >= 0) t = t.slice(0, hash).trim();
  if (!t) return { kind: 'unresolved' };
  const rooted = t.startsWith('/');
  t = t.replace(/^\/+/, '');
  const forms = (p: string): string[] => (p.toLowerCase().endsWith('.md') ? [p] : [p, `${p}.md`]);
  const exact = (p: string | null): string | null => (p === null ? null : index.byPath.get(p.toLowerCase()) ?? null);

  if (!rooted) {
    const dir = folderOf(sourcePath);
    for (const form of forms(t)) {
      const hit = exact(normalisePath(dir ? `${dir}/${form}` : form));
      if (hit) return { kind: 'resolved', path: hit };
    }
  }
  const fromRoot = normalisePath(t);
  if (fromRoot === null || !fromRoot) return { kind: 'unresolved' };
  for (const form of forms(fromRoot)) {
    const hit = exact(form);
    if (hit) return { kind: 'resolved', path: hit };
  }
  for (const form of forms(fromRoot)) {
    const lower = form.toLowerCase();
    const name = lower.slice(lower.lastIndexOf('/') + 1);
    const hits = (index.byName.get(name) ?? []).filter((p) => {
      const pl = p.toLowerCase();
      return pl === lower || pl.endsWith(`/${lower}`);
    });
    if (hits.length === 1) return { kind: 'resolved', path: hits[0]! };
    if (hits.length > 1) return { kind: 'ambiguous', candidates: hits };
  }
  return { kind: 'unresolved' };
}

/* ────────────────────────── the graph ────────────────────────── */

/**
 * What became of a note when the vault was read:
 *   read        its links are known
 *   partial     only its first MAX_NOTE_BYTES were read: links further down are not known
 *   cloud       OneDrive keeps it in the cloud only; reading it would download it, so it was not read
 *   unreadable  it could not be opened
 * An attachment is `listed`: it is known by name only, and nothing in it is read.
 */
export type NoteState = 'read' | 'partial' | 'cloud' | 'unreadable';
export type NodeState = NoteState | 'listed';

export interface ScannedNote {
  path: string;
  state: NoteState;
  links: readonly RawLink[];
}

export interface GraphNode {
  path: string;
  kind: 'note' | 'attachment';
  state: NodeState;
  /** Distinct files it links to, and distinct notes linking to it. */
  out: number;
  in: number;
  /** Its links that found nothing, and that found more than one file. */
  unresolved: number;
  ambiguous: number;
}

export interface GraphCore {
  nodes: GraphNode[];
  /** `[from, to]`, indices into `nodes`, once each, in order. */
  edges: [number, number][];
  links: number;
  unresolved: number;
  ambiguous: number;
}

/** Path order: without case, then as written, by code unit. The same everywhere, whatever the locale. */
export function comparePaths(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The graph: every note is a node; an attachment (an image, a PDF, a canvas) is a node only when a
 * note links to it. Each link is an edge once, with its direction. A note linking to itself makes no
 * edge. A link that found nothing, or two files at once, is counted against its note and drawn nowhere.
 */
export function buildGraph(notes: readonly ScannedNote[], attachments: readonly string[]): GraphCore {
  const index = buildLinkIndex([...notes.map((n) => n.path), ...attachments]);
  const resolved: { from: string; to: string }[] = [];
  const perNote = new Map<string, { unresolved: number; ambiguous: number }>();
  const linkedAttachments = new Set<string>();
  const noteSet = new Set(notes.map((n) => n.path.toLowerCase()));
  let unresolved = 0;
  let ambiguous = 0;

  for (const note of notes) {
    const tally = { unresolved: 0, ambiguous: 0 };
    perNote.set(note.path, tally);
    for (const link of note.links) {
      const r = resolveLink(link.target, note.path, index);
      if (r.kind === 'unresolved') {
        tally.unresolved++;
        unresolved++;
      } else if (r.kind === 'ambiguous') {
        tally.ambiguous++;
        ambiguous++;
      } else if (r.path.toLowerCase() !== note.path.toLowerCase()) {
        resolved.push({ from: note.path, to: r.path });
        if (!noteSet.has(r.path.toLowerCase())) linkedAttachments.add(r.path);
      }
    }
  }

  const paths = [...notes.map((n) => n.path), ...linkedAttachments].sort(comparePaths);
  const at = new Map(paths.map((p, i) => [p, i]));
  const noteByPath = new Map(notes.map((n) => [n.path, n]));
  const nodes: GraphNode[] = paths.map((path) => {
    const note = noteByPath.get(path);
    const tally = perNote.get(path);
    return {
      path,
      kind: note ? 'note' : 'attachment',
      state: note ? note.state : 'listed',
      out: 0,
      in: 0,
      unresolved: tally?.unresolved ?? 0,
      ambiguous: tally?.ambiguous ?? 0
    };
  });

  const seen = new Set<number>();
  const edges: [number, number][] = [];
  for (const { from, to } of resolved) {
    const a = at.get(from);
    const b = at.get(to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a * 1_048_576 + b;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push([a, b]);
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  for (const [a, b] of edges) {
    nodes[a]!.out++;
    nodes[b]!.in++;
  }
  return { nodes, edges, links: edges.length, unresolved, ambiguous };
}

/* ────────────────────────── the layout ────────────────────────── */

/** FNV-1a: a stable number from a path, so a note starts from the same place every time. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface LayoutJob {
  /** Run up to `count` more iterations. True when the layout is finished. */
  step(count: number): boolean;
  /** x, y, z for each path, in the order given, inside the unit ball. Finishes the layout first. */
  positions(): number[];
}

const IDEAL = 1;
const CUTOFF = 2.4;
const GRAVITY = 0.035;

/** A point in the unit ball's direction, from three hashes of a path: the same path, the same point. */
function hashedPoint(path: string): { x: number; y: number; z: number; w: number } {
  const u = hashOf(path) / 4294967296;
  const v = hashOf(`${path}\u0001`) / 4294967296;
  const w = hashOf(`${path}\u0002`) / 4294967296;
  const theta = 2 * Math.PI * u;
  const phi = Math.acos(2 * v - 1);
  return { x: Math.sin(phi) * Math.cos(theta), y: Math.cos(phi), z: Math.sin(phi) * Math.sin(theta), w };
}

/** Add (x, y, z) to point `i` of a packed array of points. */
function push(points: Float64Array, i: number, x: number, y: number, z: number): void {
  points[i * 3] = points[i * 3]! + x;
  points[i * 3 + 1] = points[i * 3 + 1]! + y;
  points[i * 3 + 2] = points[i * 3 + 2]! + z;
}

/** Linked notes fill the ball out to here; unlinked notes make a thin shell from SHELL_INNER to SHELL_OUTER. */
const CORE_RADIUS = 0.8;
const CORE_LIMIT = 0.86;
const SHELL_INNER = 0.92;
const SHELL_OUTER = 0.99;

/**
 * Where each note sits: a cloud in 3D, in two parts.
 *
 * THE CORE: every note with a link, laid out by force. Linked notes pull together, every note pushes
 * its near neighbours away (within a cutoff, found through a grid, so a 5000-note vault costs about
 * as many sums a step as notes times a few dozen), and a weak pull towards the centre keeps separate
 * clusters in one cloud. Centred and scaled so nine linked notes in ten lie within CORE_RADIUS.
 *
 * THE SHELL: every note with no link sits on a thin sphere around the core, where a hash of its path
 * puts it: the vault's loose notes, seen as a halo, as the MATRIX's globe is a shell of tiles. They
 * take no part in the forces, so a new note (which arrives unlinked) moves nothing else at all.
 *
 * Deterministic: a note starts where a hash of its PATH puts it, notes are visited in path order
 * whatever order they arrive in, and the number of iterations is fixed. So the same vault gives the
 * same cloud to the last digit. Stepwise (`step`) so main can yield between iterations.
 */
export function startLayout(paths: readonly string[], edges: readonly (readonly [number, number])[], iterations = LAYOUT_ITERATIONS): LayoutJob {
  const n = paths.length;
  // Path order, so the order of arrival changes nothing, sums included.
  const order = paths.map((_, i) => i).sort((a, b) => comparePaths(paths[a]!, paths[b]!));
  const rank = new Int32Array(n);
  order.forEach((original, r) => { rank[original] = r; });

  // Each link once, undirected, by rank.
  const pairKeys = new Set<number>();
  const rankPairs: [number, number][] = [];
  for (const [a, b] of edges) {
    if (a < 0 || b < 0 || a >= n || b >= n || a === b) continue;
    const lo = Math.min(rank[a]!, rank[b]!);
    const hi = Math.max(rank[a]!, rank[b]!);
    const key = lo * 1_048_576 + hi;
    if (pairKeys.has(key)) continue;
    pairKeys.add(key);
    rankPairs.push([lo, hi]);
  }
  rankPairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);

  // The core: notes with a link, in rank order.
  const coreOf = new Int32Array(n).fill(-1);
  for (const [lo, hi] of rankPairs) {
    coreOf[lo] = 0;
    coreOf[hi] = 0;
  }
  const coreRanks: number[] = [];
  for (let r = 0; r < n; r++) if (coreOf[r] === 0) { coreOf[r] = coreRanks.length; coreRanks.push(r); }
  const m = coreRanks.length;
  const sortedPairs: number[] = [];
  for (const [lo, hi] of rankPairs) sortedPairs.push(coreOf[lo]!, coreOf[hi]!);

  const pos = new Float64Array(m * 3);
  const disp = new Float64Array(m * 3);
  // The starting ball's size is fixed in steps of a fifth, so a link added rarely changes it at all.
  const bucket = Math.pow(1.2, Math.ceil(Math.log(Math.max(1, m)) / Math.log(1.2)));
  const r0 = Math.max(1.5, Math.cbrt(bucket) * 0.9);
  for (let c = 0; c < m; c++) {
    const p = hashedPoint(paths[order[coreRanks[c]!]!]!);
    const radius = r0 * Math.cbrt(0.05 + 0.95 * p.w);
    pos[c * 3] = radius * p.x;
    pos[c * 3 + 1] = radius * p.y;
    pos[c * 3 + 2] = radius * p.z;
  }

  const t0 = r0 * 0.12;
  const tEnd = r0 * 0.004;
  let done = 0;
  const cutoff2 = CUTOFF * CUTOFF;
  /** A grid cell, CUTOFF wide, by its whole-number coordinates. */
  const cellOf = (v: number): number => Math.max(-1000, Math.min(1000, Math.floor(v / CUTOFF)));
  const keyOf = (ix: number, iy: number, iz: number): number => ((ix + 1024) * 2048 + (iy + 1024)) * 2048 + (iz + 1024);

  const iterate = (): void => {
    disp.fill(0);
    const grid = new Map<number, number[]>();
    for (let r = 0; r < m; r++) {
      const key = keyOf(cellOf(pos[r * 3]!), cellOf(pos[r * 3 + 1]!), cellOf(pos[r * 3 + 2]!));
      const cell = grid.get(key);
      if (cell) cell.push(r);
      else grid.set(key, [r]);
    }
    // Pushing apart, near neighbours only: k²/d, as Fruchterman and Reingold.
    for (let r = 0; r < m; r++) {
      const x = pos[r * 3]!;
      const y = pos[r * 3 + 1]!;
      const z = pos[r * 3 + 2]!;
      const cx = cellOf(x);
      const cy = cellOf(y);
      const cz = cellOf(z);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const cell = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
            if (!cell) continue;
            for (const s of cell) {
              if (s <= r) continue;
              let ex = x - pos[s * 3]!;
              let ey = y - pos[s * 3 + 1]!;
              let ez = z - pos[s * 3 + 2]!;
              let d2 = ex * ex + ey * ey + ez * ez;
              if (d2 >= cutoff2) continue;
              if (d2 < 1e-12) {
                // Two notes on one point: part them along a direction both their ranks agree on.
                ex = ((r * 7 + s * 13) % 11) / 11 - 0.45;
                ey = ((r * 5 + s * 3) % 7) / 7 - 0.4;
                ez = 0.01;
                d2 = ex * ex + ey * ey + ez * ez;
              }
              const f = (IDEAL * IDEAL) / d2;
              push(disp, r, ex * f, ey * f, ez * f);
              push(disp, s, -ex * f, -ey * f, -ez * f);
            }
          }
        }
      }
    }
    // Pulling together along each link: d²/k.
    for (let i = 0; i < sortedPairs.length; i += 2) {
      const a = sortedPairs[i]!;
      const b = sortedPairs[i + 1]!;
      const ex = pos[a * 3]! - pos[b * 3]!;
      const ey = pos[a * 3 + 1]! - pos[b * 3 + 1]!;
      const ez = pos[a * 3 + 2]! - pos[b * 3 + 2]!;
      const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      const f = d / IDEAL;
      push(disp, a, -ex * f, -ey * f, -ez * f);
      push(disp, b, ex * f, ey * f, ez * f);
    }
    // Towards the centre, and a step no longer than the temperature.
    const t = t0 + (tEnd - t0) * (done / Math.max(1, iterations - 1));
    for (let r = 0; r < m; r++) {
      const i = r * 3;
      const gx = disp[i]! - GRAVITY * pos[i]!;
      const gy = disp[i + 1]! - GRAVITY * pos[i + 1]!;
      const gz = disp[i + 2]! - GRAVITY * pos[i + 2]!;
      const len = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (len < 1e-12) continue;
      const k = Math.min(len, t) / len;
      push(pos, r, gx * k, gy * k, gz * k);
    }
    done++;
  };

  let result: number[] | null = null;
  const finish = (): number[] => {
    if (result) return result;
    while (done < iterations && m > 0) iterate();
    const core = normaliseCore(pos, m);
    const round = (v: number): number => Math.round(v * 10_000) / 10_000;
    const out = new Array<number>(n * 3);
    for (let original = 0; original < n; original++) {
      const r = rank[original]!;
      const c = coreOf[r]!;
      let x: number;
      let y: number;
      let z: number;
      if (c >= 0) {
        x = core[c * 3]!;
        y = core[c * 3 + 1]!;
        z = core[c * 3 + 2]!;
      } else {
        const p = hashedPoint(paths[original]!);
        const radius = SHELL_INNER + (SHELL_OUTER - SHELL_INNER) * p.w;
        x = p.x * radius;
        y = p.y * radius;
        z = p.z * radius;
      }
      out[original * 3] = round(x);
      out[original * 3 + 1] = round(y);
      out[original * 3 + 2] = round(z);
    }
    result = out;
    return result;
  };

  return {
    step(count: number): boolean {
      for (let k = 0; k < count && done < iterations && m > 0; k++) iterate();
      return done >= iterations || m === 0;
    },
    positions: finish
  };
}

/** The core centred, scaled so nine in ten lie within CORE_RADIUS, and the rest pulled in to CORE_LIMIT. */
function normaliseCore(pos: Float64Array, m: number): Float64Array {
  const out = new Float64Array(m * 3);
  if (m === 0) return out;
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let c = 0; c < m; c++) {
    mx += pos[c * 3]!;
    my += pos[c * 3 + 1]!;
    mz += pos[c * 3 + 2]!;
  }
  mx /= m;
  my /= m;
  mz /= m;
  const radii = new Float64Array(m);
  for (let c = 0; c < m; c++) radii[c] = Math.hypot(pos[c * 3]! - mx, pos[c * 3 + 1]! - my, pos[c * 3 + 2]! - mz);
  const sorted = Float64Array.from(radii).sort();
  const p90 = sorted[Math.min(m - 1, Math.floor(m * 0.9))]!;
  const scale = p90 > 1e-9 ? CORE_RADIUS / p90 : 1;
  for (let c = 0; c < m; c++) {
    let x = (pos[c * 3]! - mx) * scale;
    let y = (pos[c * 3 + 1]! - my) * scale;
    let z = (pos[c * 3 + 2]! - mz) * scale;
    const len = Math.hypot(x, y, z);
    if (len > CORE_LIMIT) {
      const k = CORE_LIMIT / len;
      x *= k;
      y *= k;
      z *= k;
    }
    out[c * 3] = x;
    out[c * 3 + 1] = y;
    out[c * 3 + 2] = z;
  }
  return out;
}

/** The whole layout at once: x, y, z for each path, in the order given. */
export function layoutGraph(paths: readonly string[], edges: readonly (readonly [number, number])[], iterations = LAYOUT_ITERATIONS): number[] {
  return startLayout(paths, edges, iterations).positions();
}

/* ────────────────────────── how big a dot is ────────────────────────── */

/** The top of the size scale is never below this many accesses, so the first open of a note is not a giant. */
export const MIN_SCALE_TOP = 8;

/** The top of the scale: the most accessed note's count, or MIN_SCALE_TOP if that is more. */
export function scaleTop(counts: Iterable<number>): number {
  let top = MIN_SCALE_TOP;
  for (const c of counts) if (Number.isFinite(c) && c > top) top = c;
  return top;
}

/**
 * A dot's radius in matrix pixels, 0 (one pixel) to `maxRadius`. Never accessed: 0, the base.
 * Otherwise the dot's AREA grows in proportion to its count (a dot of radius r covers about
 * (2r+1)² pixels), up to the top of the scale, where it is `maxRadius`; beyond the top it stays
 * there. Area rather than radius, because area is what the eye compares: a note opened four times
 * as often looks four times as big, not sixteen.
 */
export function dotRadius(count: number, top: number, maxRadius: number): number {
  if (!(count > 0) || !(top > 0) || !(maxRadius > 0)) return 0;
  const big = 2 * maxRadius + 1;
  const side = Math.sqrt(1 + (big * big - 1) * Math.min(1, count / top));
  return Math.max(0, Math.min(maxRadius, Math.round((side - 1) / 2)));
}

/* ────────────────────────── counting opens ────────────────────────── */

/** What one save of Obsidian's `.obsidian/workspace.json` says about opening notes. */
export interface WorkspaceSnapshot {
  /** Most recent first, as Obsidian keeps it (about ten). */
  lastOpenFiles: string[];
  /** The file in the active pane, or null when the active pane shows no file (a graph, a search). */
  active: string | null;
}

/** The leaf with this id anywhere in a workspace tree. Bounded: a tree is never deeper than a few levels. */
function findLeaf(node: unknown, id: string, depth: number, budget: { left: number }): Record<string, unknown> | null {
  if (depth > 24 || budget.left-- <= 0 || !node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findLeaf(child, id, depth + 1, budget);
      if (hit) return hit;
    }
    return null;
  }
  const record = node as Record<string, unknown>;
  if (record['id'] === id && record['type'] === 'leaf') return record;
  for (const key of ['children', 'main', 'left', 'right', 'floating']) {
    if (key in record) {
      const hit = findLeaf(record[key], id, depth + 1, budget);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Read a parsed workspace.json: its `lastOpenFiles`, and the file in the leaf named by `active`
 * (`state.state.file`). Null for anything that is not a workspace.
 */
export function parseWorkspace(raw: unknown): WorkspaceSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ws = raw as Record<string, unknown>;
  const hasList = Array.isArray(ws['lastOpenFiles']);
  const activeId = typeof ws['active'] === 'string' ? (ws['active'] as string) : null;
  if (!hasList && !activeId) return null;
  const lastOpenFiles = hasList
    ? (ws['lastOpenFiles'] as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim() !== '').slice(0, 64)
    : [];
  let active: string | null = null;
  if (activeId) {
    const leaf = findLeaf(ws, activeId, 0, { left: 4000 });
    const state = leaf?.['state'] as Record<string, unknown> | undefined;
    const inner = state?.['state'] as Record<string, unknown> | undefined;
    const file = inner?.['file'];
    if (typeof file === 'string' && file.trim()) active = file;
  }
  return { lastOpenFiles, active };
}

/**
 * Which files Obsidian opened between two snapshots of its workspace.
 *
 * Obsidian moves a file to the front of `lastOpenFiles` each time it is opened (a tab switched to
 * included). So what stayed in its old order is untouched, and what is new or out of order was
 * opened: the files of the new list outside the longest run it shares, in order, with the old one,
 * taking the run as far back in the new list as it can go. And a file that became active counts,
 * once, even where the list says nothing.
 *
 * A lower bound, honestly: a note opened and then left behind by ten others between two looks is
 * missed, and so is one opened again while it was already first. The first snapshot is a baseline
 * and counts nothing: what happened before counting began is not known.
 */
export function openedSince(previous: WorkspaceSnapshot | null, next: WorkspaceSnapshot): string[] {
  if (!previous) return [];
  const a = next.lastOpenFiles.map((p) => p.toLowerCase());
  const b = previous.lastOpenFiles.map((p) => p.toLowerCase());
  // Longest common subsequence, from the back; on a tie the new list's entry is the one let go.
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Int32Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1]! + 1 : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!);
    }
  }
  const opened: string[] = [];
  const seen = new Set<string>();
  const add = (path: string): void => {
    const key = path.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    opened.push(path);
  };
  let i = 0;
  let j = 0;
  while (i < a.length) {
    if (j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j >= b.length || table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!) {
      add(next.lastOpenFiles[i]!);
      i++;
    } else {
      j++;
    }
  }
  if (next.active && next.active.toLowerCase() !== (previous.active ?? '').toLowerCase()) add(next.active);
  return opened;
}

/** How a file was reached: opened in Obsidian, or read by an agent. */
export interface FileAccess {
  opens: number;
  reads: number;
  /** When it was last counted. */
  last: string;
}

/** One vault's counts, as kept in userData/vault-access.json. */
export interface VaultAccess {
  /** The vault, forward slashes. */
  path: string;
  /** When counting began. Nothing before it is known. */
  since: string;
  /** Keyed by `accessKey`: the vault-relative path without case. */
  files: Record<string, FileAccess>;
  /** The last workspace.json seen, and its modified time: what the next one is compared with. */
  snapshot: WorkspaceSnapshot | null;
  workspaceMtime: number | null;
}

export const accessKey = (path: string): string => path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

export function newVaultAccess(path: string, since: Date): VaultAccess {
  return { path, since: since.toISOString(), files: {}, snapshot: null, workspaceMtime: null };
}

/** The counts with these files counted once more each (a path given twice in one call counts once). */
export function countAccess(access: VaultAccess, paths: readonly string[], kind: 'opens' | 'reads', at: Date): VaultAccess {
  const files = { ...access.files };
  const seen = new Set<string>();
  for (const path of paths) {
    const key = accessKey(path);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const was = files[key] ?? { opens: 0, reads: 0, last: at.toISOString() };
    files[key] = { ...was, [kind]: was[kind] + 1, last: at.toISOString() };
  }
  return { ...access, files };
}

/* ────────────────────────── paths ────────────────────────── */

/**
 * A path inside the vault, vault-relative with forward slashes; null when it is not inside (a
 * sibling that merely starts with the same letters is not inside), or is the vault itself.
 * Compared without case, as Windows does.
 */
export function relativeToVault(vault: string, path: string): string | null {
  const root = vault.replace(/\\/g, '/').replace(/\/+$/, '');
  const full = path.replace(/\\/g, '/');
  if (full.split('/').includes('..')) return null;
  if (full.length <= root.length + 1) return null;
  if (full.slice(0, root.length).toLowerCase() !== root.toLowerCase() || full[root.length] !== '/') return null;
  const rel = full.slice(root.length + 1).replace(/^\/+/, '');
  return rel || null;
}

/** Inside a dot-folder (`.obsidian`, `.trash`, `.git`, `.smart-env`): Obsidian's own, never a note. */
export function isHiddenPath(rel: string): boolean {
  return rel.replace(/\\/g, '/').split('/').some((part) => part.startsWith('.'));
}

/* ────────────────────────── on the wire ────────────────────────── */

export interface VaultNode {
  path: string;
  kind: 'note' | 'attachment';
  state: NodeState;
  out: number;
  in: number;
  unresolved: number;
  ambiguous: number;
  /** Opened in Obsidian, and read by an agent, since counting began. */
  opens: number;
  reads: number;
  /** In the unit ball. */
  x: number;
  y: number;
  z: number;
}

export interface VaultAccessInfo {
  /** When counting began for this vault (ISO); null when it has not. */
  since: string | null;
  /** Totals over the vault. */
  opens: number;
  reads: number;
  /** Whether Obsidian's workspace.json is being watched for opens right now. */
  watching: boolean;
  /** Why opens are not being counted, in words; null when nothing is wrong (or nothing has looked yet). */
  problem: string | null;
}

export interface VaultGraph {
  /** The vault folder, forward slashes, and its name. */
  vault: string;
  name: string;
  scannedAt: number;
  /** Notes shown, and notes found (more than shown when the cap was reached). */
  notes: number;
  notesFound: number;
  attachments: number;
  links: number;
  unresolved: number;
  ambiguous: number;
  /** Notes not read because OneDrive keeps them in the cloud only. */
  cloudOnly: number;
  partial: number;
  unreadable: number;
  truncated: boolean;
  nodes: VaultNode[];
  edges: [number, number][];
  access: VaultAccessInfo;
}

/** Null: the agent's folder is not in a vault. Not ok: it is, and the vault could not be read, in words. */
export type VaultGraphResult = { ok: true; graph: VaultGraph } | { ok: false; vault: string; error: string } | null;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** A day as the console writes one: `5 DEC 2026`, local time. */
export function dayWords(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso.toUpperCase();
  return `${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}`;
}

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * The words under the matrix. `counts`: what is drawn, and what was left out of it (past the cap,
 * or kept in the cloud and not read). `access`: since when opens and reads have been counted, or
 * that none has been yet, so a cloud of equal dots is never mistaken for a vault read equally.
 * `warn`: why opens are not being counted, when something stops it.
 */
export function vaultCaption(graph: Pick<VaultGraph, 'notes' | 'notesFound' | 'links' | 'attachments' | 'cloudOnly' | 'truncated' | 'access'>): { counts: string; access: string; warn: string | null } {
  const counts = [counted(graph.notes, 'NOTE', 'NOTES'), counted(graph.links, 'LINK', 'LINKS')];
  if (graph.attachments > 0) counts.push(counted(graph.attachments, 'FILE', 'FILES'));
  if (graph.truncated) counts.push(`THE FIRST ${graph.notes} OF ${graph.notesFound}`);
  if (graph.cloudOnly > 0) counts.push(`${graph.cloudOnly} IN THE CLOUD, NOT READ`);
  const { since, opens, reads, problem } = graph.access;
  const access = !since
    ? 'NO OPENS COUNTED YET'
    : opens + reads > 0
      ? `ACCESS COUNTED SINCE ${dayWords(since)}`
      : `NO OPENS COUNTED YET · COUNTING SINCE ${dayWords(since)}`;
  return { counts: counts.join(' · '), access, warn: problem };
}

/* ────────────────────────── looking at it ────────────────────────── */

/** The camera's distance from the centre, in cloud radii. */
export const VIEW_DISTANCE = 3.2;

/**
 * Every dot on screen: turned about the vertical by `yaw`, tilted by `pitch`, seen in perspective
 * from VIEW_DISTANCE on +z. Writes x, y and depth (distance along the view, larger is further) for
 * each point into `out`. The cloud's radius fills a little under half the shorter side.
 */
export function projectCloud(positions: ArrayLike<number>, yaw: number, pitch: number, view: { width: number; height: number }, out: Float32Array): void {
  const count = Math.floor(positions.length / 3);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const focal = Math.min(view.width, view.height) * 0.45 * (VIEW_DISTANCE - 1);
  const mx = view.width / 2;
  const my = view.height / 2;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    const depth = VIEW_DISTANCE - z2;
    const s = focal / depth;
    out[i * 3] = mx + x1 * s;
    out[i * 3 + 1] = my - y2 * s;
    out[i * 3 + 2] = depth;
  }
}

/** The projected dot nearest a point, within `reach`; null when none is that close. Nearer the camera wins a tie. */
export function nearestPoint(projected: Float32Array, count: number, at: { x: number; y: number }, reach: number): number | null {
  let best: number | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < count; i++) {
    const d = Math.hypot(projected[i * 3]! - at.x, projected[i * 3 + 1]! - at.y);
    if (d > reach) continue;
    const score = d + projected[i * 3 + 2]! * 1e-3;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export type ScreenDirection = 'left' | 'right' | 'up' | 'down';

/**
 * The next dot that way on screen, for the arrow keys: the nearest one lying within about sixty
 * degrees of the direction, distance across counting double. Null when there is none, so a key at
 * the edge of the cloud does nothing rather than jumping somewhere unexpected.
 */
export function stepInScreen(projected: Float32Array, count: number, from: number, direction: ScreenDirection, allowed?: (i: number) => boolean): number | null {
  const fx = projected[from * 3];
  const fy = projected[from * 3 + 1];
  if (fx === undefined || fy === undefined) return null;
  let best: number | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < count; i++) {
    if (i === from || (allowed && !allowed(i))) continue;
    const dx = projected[i * 3]! - fx;
    const dy = projected[i * 3 + 1]! - fy;
    const along = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
    const across = direction === 'right' || direction === 'left' ? dy : dx;
    if (along <= 1e-6 || Math.abs(across) > along * 1.8) continue;
    const score = Math.hypot(along, across * 2);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}
