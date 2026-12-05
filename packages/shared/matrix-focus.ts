import { dayWords, relativeToVault, vaultCaption, type VaultGraph, type VaultNode } from './vault-graph.js';

/**
 * WHAT THE JARVIS WINDOW'S MATRIX SHOWS (William, 2026-12-05): "Jarvis to also be able to visually
 * show / represent Obsidian and the files in a 3D dot matrix ... a second hologram outside / to the
 * side / front of the globe", and inside the Workbench "the obsidian dot matrix for the current
 * focused agent / file / repo".
 *
 * This file is the pure half of that: what is in FOCUS, which folder is read for it (a vault, a git
 * repo, or the node's own folder), the window's question and main's answer, and the words under the
 * matrix. No disk: src/main/services/vault-graph.ts `matrixFor` asks the disk and the boards, and
 * src/renderer/hologram/matrix-front.ts draws it. The graph itself is packages/shared/vault-graph.ts
 * (the console's, unchanged), read for a repo with build output left out.
 *
 * THE FOCUS RULE, in order (`MATRIX_FOCUS_ORDER`; the window may send another order, so it can be
 * switched later without touching main):
 *
 *   1. workbench  inside the globe, what is CHOSEN there: an agent's orb (its session, as main runs
 *                 it) or a file on the wall. A file is shown only when it lies under a node on a
 *                 board (`placeContaining`): the window names a path, main finds the node, and
 *                 nothing outside what the board holds is ever read for it.
 *   2. board      what is selected on the board (the board window's last `board:context`).
 *   3. console    the console's main agent.
 *
 * The first that gives a node is the focus. A node is turned into a folder to read by
 * `matrixRootFor`: the Obsidian vault it is in, else the git repo it is in, else its own folder. A
 * drive or the home folder itself is never read as a repo or a folder: it is refused in words.
 */

export const MATRIX_FOCUS_SOURCES = ['workbench', 'board', 'console'] as const;
export type MatrixFocusSource = (typeof MATRIX_FOCUS_SOURCES)[number];
/** The rule, as data: change this (or send `order`) and the focus follows something else first. */
export const MATRIX_FOCUS_ORDER: readonly MatrixFocusSource[] = ['workbench', 'board', 'console'];

/** What is read: an Obsidian vault, a git repo, or a plain folder (a node with neither). */
export type MatrixKind = 'vault' | 'repo' | 'folder';

/**
 * Folders a repo or a folder is read WITHOUT, beyond every dot-folder: dependencies and build output,
 * which are not his notes and would drown them. A vault is read as the console reads it (dot-folders
 * and node_modules only): a vault may well hold a folder called `build` that is his.
 */
export const REPO_SKIP_DIRS: readonly string[] = ['node_modules', 'dist', 'build', 'release', 'out', 'vendor', 'coverage'];
const REPO_SKIP = new Set(REPO_SKIP_DIRS);

/** A folder name the read of a repo or folder does not go into. Without case, as Windows compares. */
export function isRepoSkipped(name: string): boolean {
  return name.startsWith('.') || REPO_SKIP.has(name.toLowerCase());
}

/** A root-relative path inside a dot-folder or a skipped folder of a repo: a read there is not counted. */
export function isRepoSkippedPath(rel: string): boolean {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean);
  const file = parts.pop() ?? '';
  return file.startsWith('.') || parts.some(isRepoSkipped);
}

/* ────────────────────────── the question ────────────────────────── */

/** What the window asks main. Every field is optional: an empty ask is "whatever the rule says now". */
export interface MatrixAsk {
  /** The Workbench's chosen agent: its session id, as main's report names it. */
  session?: string;
  /** The Workbench's chosen file: a path on the map. Shown only when it lies under a node on a board. */
  path?: string;
  /** Which sources may give the focus, in this order; `MATRIX_FOCUS_ORDER` when left out. */
  order?: MatrixFocusSource[];
  /** The signature of the answer the window already holds: when the answer is the same, no graph is sent. */
  have?: string;
  /** Read the disk again now. Main answers from a look made in the last few seconds all the same. */
  force?: boolean;
}

const PATH_MAX = 32_767;
const ID_MAX = 200;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The ask as main takes it: typed, capped, and anything else dropped. It came over IPC: untrusted. */
export function readMatrixAsk(raw: unknown): MatrixAsk {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const out: MatrixAsk = {};
  const session = o['session'];
  if (typeof session === 'string' && session.trim() && session.length <= ID_MAX && !CONTROL.test(session)) out.session = session.trim();
  const path = o['path'];
  // A full path (a drive or a share), with no `..` in it: anything else is dropped, never resolved against anything.
  if (typeof path === 'string' && path.length <= PATH_MAX && !CONTROL.test(path)) {
    const p = path.trim();
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/.test(p) && !p.split(/[\\/]/).includes('..')) out.path = p;
  }
  const order = o['order'];
  if (Array.isArray(order)) {
    const seen = new Set<MatrixFocusSource>();
    for (const s of order) if ((MATRIX_FOCUS_SOURCES as readonly unknown[]).includes(s)) seen.add(s as MatrixFocusSource);
    out.order = [...seen];
  }
  const have = o['have'];
  if (typeof have === 'string' && have.length <= 2 * PATH_MAX) out.have = have;
  if (o['force'] === true) out.force = true;
  return out;
}

/* ────────────────────────── the focus ────────────────────────── */

/** A node on a board, with where it points on this machine (resolved: tokens expanded, forward slashes). */
export interface MatrixPlace {
  boardId: string;
  nodeId: string;
  /** Its name on the board. */
  label: string;
  /** Where it points: a folder (an agent's, a repo, a folder node) or a file (a document node). */
  at: string;
}

/** A place one source offers, and the path within it that is in focus (the place itself, or a file under it). */
export interface FocusCandidate {
  source: MatrixFocusSource;
  place: MatrixPlace;
  /** The path in focus: `place.at`, or a file under it (the Workbench's chosen file). */
  at: string;
}

/** Node kinds whose target is a folder or a file on this machine: the only nodes a focus can be. */
export function isPlaceKind(kind: string): boolean {
  return kind.startsWith('agent.') || kind === 'store.repo' || kind === 'store.folder' || kind === 'store.explorer' || kind === 'file.document' || kind === 'file.artifact';
}

/**
 * THE SWITCH. AUTO is the rule above; BOARD and CONSOLE pin the matrix to one source, so what he
 * chooses in the Workbench does not move it. The window keeps the mode and sends its order.
 */
export const MATRIX_FOCUS_MODES = ['auto', 'board', 'console'] as const;
export type MatrixFocusMode = (typeof MATRIX_FOCUS_MODES)[number];
export function focusOrderFor(mode: MatrixFocusMode): MatrixFocusSource[] {
  return mode === 'board' ? ['board'] : mode === 'console' ? ['console'] : [...MATRIX_FOCUS_ORDER];
}
export function nextFocusMode(mode: MatrixFocusMode): MatrixFocusMode {
  return MATRIX_FOCUS_MODES[(MATRIX_FOCUS_MODES.indexOf(mode) + 1) % MATRIX_FOCUS_MODES.length]!;
}
export function readFocusMode(raw: unknown): MatrixFocusMode {
  return (MATRIX_FOCUS_MODES as readonly unknown[]).includes(raw) ? (raw as MatrixFocusMode) : 'auto';
}
export const FOCUS_MODE_WORD: Record<MatrixFocusMode, string> = {
  auto: 'FOLLOWS THE WORKBENCH, THEN THE BOARD, THEN THE CONSOLE',
  board: 'FOLLOWS THE BOARD ONLY',
  console: "FOLLOWS THE CONSOLE'S MAIN AGENT ONLY"
};

/** The first source in `order` that offers a place. Null when none does: nothing is in focus. */
export function chooseFocus(order: readonly MatrixFocusSource[], offers: Partial<Record<MatrixFocusSource, FocusCandidate | null>>): FocusCandidate | null {
  for (const source of order) {
    const offer = offers[source];
    if (offer) return offer;
  }
  return null;
}

/**
 * The node a path from the window lies under: the place whose folder holds it (or which IS it), the
 * deepest when several do, so a file in a vault inside a repo belongs to the vault's node when there
 * is one. Null when no node on any board holds it: the matrix is not read for a path the board does
 * not know.
 */
export function placeContaining(path: string, places: readonly MatrixPlace[]): MatrixPlace | null {
  const full = slash(path);
  let best: MatrixPlace | null = null;
  let bestLength = -1;
  for (const place of places) {
    const at = slash(place.at);
    if (!at) continue;
    const inside = at.toLowerCase() === full.toLowerCase() || relativeToVault(at, full) !== null;
    if (inside && at.length > bestLength) {
      best = place;
      bestLength = at.length;
    }
  }
  return best;
}

/** What main says is in focus. */
export interface MatrixFocus {
  source: MatrixFocusSource;
  boardId: string;
  nodeId: string;
  /** The node's name on the board. */
  label: string;
  kind: MatrixKind;
  /** The folder read, forward slashes. */
  root: string;
  /** The file in focus, relative to `root`, forward slashes; null when the focus is a folder or an agent. */
  file: string | null;
}

/**
 * Main's answer:
 *   none   nothing is in focus, and why in words (nothing selected anywhere the rule looks);
 *   error  something is in focus and could not be read, in words;
 *   graph  the focus and its graph; `graph` is null when it is the same as the one the window holds
 *          (`have` matched `signature`), so a poll every few seconds costs one short answer. `note`:
 *          a source before this one named something that could not be shown, and why.
 */
export type MatrixResult =
  | { state: 'none'; why: string }
  | { state: 'error'; focus: MatrixFocus | null; error: string }
  | { state: 'graph'; focus: MatrixFocus; signature: string; graph: VaultGraph | null; note?: string };

/** The answer's fingerprint: what was read and when, and the counts. The same while nothing has changed. */
export function matrixSignature(focus: Pick<MatrixFocus, 'kind' | 'root'>, graph: Pick<VaultGraph, 'scannedAt' | 'access' | 'notes' | 'links'>): string {
  const a = graph.access;
  return [focus.kind, focus.root.toLowerCase(), graph.scannedAt, graph.notes, graph.links, a.since ?? '', a.opens, a.reads, a.watching ? 1 : 0, a.problem ?? ''].join('|');
}

/* ────────────────────────── which folder is read ────────────────────────── */

/** How far up from the focus a `.git` is looked for. A repo is never deeper than this. */
export const GIT_DEPTH = 16;

export interface RootLook {
  /** The Obsidian vault the folder is in (a folder with `.obsidian` at or above it), or null. */
  vaultRoot(folder: string): string | null;
  /** The folder has a `.git` in it (a folder, or a file for a worktree). */
  hasGit(folder: string): boolean;
  /** The user's home folder, forward slashes: never read whole as a repo or a folder. */
  home?: string | null;
}

/** `C:/a/b` -> `C:/a`; `C:/a` -> `C:/`; `C:/` and `/` -> null. */
export function parentFolder(folder: string): string | null {
  const s = slash(folder);
  if (/^[A-Za-z]:\/?$/.test(s) || s === '/' || s === '') return null;
  const cut = s.lastIndexOf('/');
  if (cut < 0) return null;
  if (cut === 2 && /^[A-Za-z]:/.test(s)) return `${s.slice(0, 2)}/`;
  if (cut === 0) return '/';
  return s.slice(0, cut);
}

/** The nearest folder at or above `folder` with a `.git`, at most GIT_DEPTH up; null when there is none. */
export function gitRootOf(folder: string, hasGit: (dir: string) => boolean): string | null {
  let dir: string | null = slash(folder);
  for (let depth = 0; dir && depth <= GIT_DEPTH; depth++) {
    if (hasGit(dir)) return dir;
    dir = parentFolder(dir);
  }
  return null;
}

const isDrive = (path: string): boolean => /^[A-Za-z]:\/?$/.test(path) || path === '/';

/**
 * The folder the matrix reads for a focus whose folder is `folder` (the agent's, the repo's, or the
 * folder a focused file is in): its vault, else its git repo, else itself. Refused in words when that
 * would be a whole drive, or the home folder itself as a repo or a plain folder.
 */
export function matrixRootFor(folder: string, look: RootLook): { kind: MatrixKind; root: string } | { error: string } {
  const start = slash(folder);
  if (!start) return { error: 'IT POINTS NOWHERE' };
  const vault = look.vaultRoot(start);
  if (vault) return isDrive(slash(vault)) ? { error: `TOO WIDE TO READ — ${slash(vault)} IS A WHOLE DRIVE` } : { kind: 'vault', root: slash(vault) };
  const repo = gitRootOf(start, look.hasGit);
  const root = repo ?? start;
  const kind: MatrixKind = repo ? 'repo' : 'folder';
  if (isDrive(root)) return { error: `TOO WIDE TO READ — ${root} IS A WHOLE DRIVE` };
  const home = look.home ? slash(look.home) : null;
  if (home && home.toLowerCase() === root.toLowerCase()) return { error: `TOO WIDE TO READ — ${root} IS THE WHOLE HOME FOLDER` };
  return { kind, root };
}

/* ────────────────────────── in the graph ────────────────────────── */

/** The node of the focused file, by its path relative to the root (without case); null when it is not a dot. */
export function focusIndex(nodes: readonly Pick<VaultNode, 'path'>[], rel: string | null): number | null {
  if (!rel) return null;
  const want = rel.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  for (let i = 0; i < nodes.length; i++) if (nodes[i]!.path.toLowerCase() === want) return i;
  return null;
}

/** A note's name as it is shown: without `.md`, and the folder it is in. */
export function noteName(node: Pick<VaultNode, 'path' | 'kind'>): { name: string; folder: string } {
  const cut = node.path.lastIndexOf('/');
  const file = node.path.slice(cut + 1);
  return { name: node.kind === 'note' ? file.replace(/\.md$/i, '') : file, folder: cut > 0 ? node.path.slice(0, cut) : '' };
}

const KIND_WORD: Record<MatrixKind, string> = { vault: 'VAULT', repo: 'REPO', folder: 'FOLDER' };

/**
 * The words with the matrix. `title`: whose it is and what kind; `counts`: what is drawn (the
 * console's words); `access`: since when it has been counted. A vault counts opens in Obsidian and
 * reads by agents; a repo or a folder has no Obsidian, so only agents' reads size its dots, and it
 * says so, so a cloud of equal dots is never mistaken for files used equally.
 */
export function matrixWords(focus: Pick<MatrixFocus, 'label' | 'kind' | 'root'>, graph: Pick<VaultGraph, 'name' | 'notes' | 'notesFound' | 'links' | 'attachments' | 'cloudOnly' | 'truncated' | 'access'>): { title: string; counts: string; access: string; warn: string | null } {
  const caption = vaultCaption(graph);
  const name = (focus.label || graph.name || focus.root).toUpperCase();
  const title = `${name} · ${KIND_WORD[focus.kind]}${graph.name && graph.name.toUpperCase() !== name ? ` ${graph.name.toUpperCase()}` : ''}`;
  if (focus.kind === 'vault') return { title, counts: caption.counts, access: caption.access, warn: caption.warn };
  const { since, reads } = graph.access;
  const access = !since
    ? 'NO READS COUNTED YET · AGENTS\' READS SIZE THE DOTS'
    : reads > 0
      ? `AGENTS' READS COUNTED SINCE ${dayWords(since)}`
      : `NO READS COUNTED YET · COUNTING SINCE ${dayWords(since)}`;
  return { title, counts: caption.counts, access, warn: null };
}

/* ────────────────────────── paths ────────────────────────── */

function slash(path: string): string {
  const s = path.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:\/?$/.test(s)) return `${s.slice(0, 2)}/`;
  return s.length > 1 ? s.replace(/\/+$/, '') : s;
}

/** Forward slashes, no trailing slash (a drive keeps its own: `C:/`). */
export const slashPath = slash;
