import { app } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, promises as fsp, readFileSync, renameSync, statSync, writeFileSync, type Dirent, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  MATRIX_FOCUS_ORDER,
  chooseFocus,
  focusIndex,
  isRepoSkipped,
  isRepoSkippedPath,
  matrixRootFor,
  matrixSignature,
  parentFolder,
  placeContaining,
  readMatrixAsk,
  slashPath,
  type FocusCandidate,
  type MatrixFocus,
  type MatrixFocusSource,
  type MatrixPlace,
  type MatrixResult,
  type RootLook
} from '@shared/matrix-focus.js';
import {
  MAX_NOTES,
  MAX_NOTE_BYTES,
  accessKey,
  buildGraph,
  comparePaths,
  countAccess,
  isHiddenPath,
  newVaultAccess,
  openedSince,
  parseLinks,
  parseWorkspace,
  relativeToVault,
  startLayout,
  type GraphCore,
  type NoteState,
  type RawLink,
  type ScannedNote,
  type VaultAccess,
  type VaultGraph,
  type VaultGraphResult,
  type WorkspaceSnapshot
} from '@shared/vault-graph.js';
import { findVaultRoot } from './obsidian.js';

/**
 * The vault's dot matrix, on disk (packages/shared/vault-graph.ts is the pure half).
 *
 * READ-ONLY, ALWAYS. Nothing in this file writes, renames or touches a file inside a vault,
 * `.obsidian/` included: notes are opened with 'r', Obsidian's workspace.json is read, and the one
 * file written is `userData/vault-access.json`, outside every vault.
 *
 * THE SCAN. Every `.md` file under the vault, skipping every dot-folder (`.obsidian`, `.trash`,
 * `.git`, `.smart-env`) and `node_modules`, at most MAX_NOTES of them and the first MAX_NOTE_BYTES of
 * each, with every other file listed by name only (an attachment is a dot when a note links to it).
 * Cached per note by modified time and size, so a rescan reads only what changed; the answer is kept
 * for a minute; the work is async and yields between batches, so main is never held for long.
 *
 * ONEDRIVE. William's vault is OneDrive-synced, and on his second desktop about half its files are
 * cloud-only placeholders (2026-12-05: 295 of 552, one of them a note). Reading one makes OneDrive
 * download it. Windows marks such a file FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS (0x400000; OneDrive
 * also sets OFFLINE, 0x1000). Node cannot read attributes, so it is done in two steps:
 *
 *   1. `fs.stat`, which downloads nothing. On Windows `blocks` comes from the file's allocation size,
 *      and a placeholder whose data is not on this disk occupies none: `size > 0 && blocks === 0`.
 *      Every other note (`blocks > 0`, or empty) is on this disk and is read. Checked against the
 *      real vault: every placeholder had `blocks === 0`, every hydrated note `blocks > 0`.
 *   2. But `blocks === 0` is not proof: on a plain NTFS disk a note of a few hundred bytes lives
 *      inside the MFT and has no clusters either (a 5-byte note in %TEMP% reports 0). So the notes
 *      step 1 is unsure of, and only those, are asked about in ONE PowerShell
 *      (`[IO.File]::GetAttributes`, metadata only; paths in as UTF-8 JSON on stdin, booleans out),
 *      remembered by modified time and size so it is asked once per note. A note it says is in the
 *      cloud, or that it could not answer for (no PowerShell, a timeout), is NOT read: never
 *      download when unsure.
 *
 * A note not read is a dot marked `cloud`: its own links are unknown, and the links TO it from notes
 * that are here are still drawn. Listing a folder downloads nothing. `stat` and GetAttributes were
 * checked to leave every placeholder undownloaded.
 *
 * COUNTING OPENS. While SkynetOS runs, each watched vault's `.obsidian/workspace.json` has its
 * modified time checked every 30 s (a stat: nothing is downloaded). When it changed, it is read and
 * compared with the last one seen (`openedSince`). That ONE file is read even when OneDrive keeps it
 * in the cloud: it is about 10 KB, it is how opens are known at all, and on a desktop where Obsidian
 * is not running it changes only when OneDrive brings another machine's save. Agents' reads of vault
 * files are counted by `noteVaultRead`, called from the hook handler. Counts are kept per vault in
 * `userData/vault-access.json` with the day counting began; they are a lower bound, never an estimate.
 *
 * A REPO OR A FOLDER (2026-12-05, the JARVIS window's matrix: packages/shared/matrix-focus.ts). The
 * same scan of a folder that is not a vault: its git repo's root, or the node's own folder. Its `.md`
 * files are the dots, its links the lines, every dot-folder and dependency or build folder
 * (`REPO_SKIP_DIRS`) left out. There is no Obsidian in it, so nothing counts opens: a dot is sized by
 * agents' reads alone, counted by `noteVaultRead` from the first time the repo is shown (or an agent
 * of the console works in it) and kept in the same file, under `repos`, apart from the vaults.
 */

const GRAPH_TTL_MS = 60_000;
/**
 * The oldest answer a forced look (`console:vault` with force) accepts: one made within this is
 * the answer, so a held-down key or a phone cannot turn rescanning into a loop.
 */
export const FORCED_MAX_AGE_MS = 5_000;
const POLL_MS = 30_000;
/** Every this many polls, the roster is asked again which vaults the agents are in. */
const ROSTER_EVERY = 10;
const PERSIST_DELAY_MS = 5_000;
const MAX_LISTED_FILES = 20_000;
const MAX_FOLDERS = 20_000;
const READ_BATCH = 24;
const LAYOUT_STEPS_PER_YIELD = 3;
const MAX_WORKSPACE_BYTES = 4 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules']);

const yieldNow = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const vaultKey = (root: string): string => root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const slashed = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '');

/* ────────────────────────── the scan ────────────────────────── */

interface CachedNote {
  mtimeMs: number;
  size: number;
  /** Whether `stat` said no clusters: a change in it (downloaded, or freed up again) means looking again. */
  zeroBlocks: boolean;
  state: NoteState;
  links: RawLink[];
}

export interface ScanStats {
  /** Notes read from disk this scan, notes whose cached links were still good, notes left in the cloud, and notes that could not be opened. */
  read: number;
  reused: number;
  cloud: number;
  unreadable: number;
}

interface Built {
  at: number;
  core: GraphCore;
  positions: number[];
  notesFound: number;
  truncated: boolean;
  attachments: number;
  cloudOnly: number;
  partial: number;
  unreadable: number;
}

/** An Obsidian vault, or a folder that is not one (a git repo, or a node's own folder): read alike, skipped and counted apart. */
type ScanMode = 'vault' | 'repo';

interface VaultState {
  root: string;
  mode: ScanMode;
  notes: Map<string, CachedNote>;
  built: Built | null;
  building: Promise<Built> | null;
  layoutSignature: string | null;
  positions: number[] | null;
  scan: ScanStats;
}

const vaults = new Map<string, VaultState>();
/** The repos and folders the matrix has read, by key: apart from the vaults, so one folder can be both. */
const repoStates = new Map<string, VaultState>();

function stateFor(root: string, mode: ScanMode = 'vault'): VaultState {
  const key = vaultKey(root);
  const map = mode === 'vault' ? vaults : repoStates;
  let state = map.get(key);
  if (!state) {
    state = { root: slashed(root), mode, notes: new Map(), built: null, building: null, layoutSignature: null, positions: null, scan: { read: 0, reused: 0, cloud: 0, unreadable: 0 } };
    map.set(key, state);
  }
  return state;
}

/**
 * Step 1 of the head of this file: a note with a size and no clusters on Windows MAY be a cloud-only
 * placeholder (or a tiny note kept inside the MFT). Anything else is on this disk.
 */
export function mayBeCloudOnly(stats: Pick<Stats, 'size' | 'blocks'>, platform: string = process.platform): boolean {
  return platform === 'win32' && stats.size > 0 && stats.blocks === 0;
}

/** Recall on data access (0x400000), recall on open (0x40000), offline (0x1000): the data is not here. */
const CLOUD_ATTRIBUTES = 0x441000;
const PROBE_TIMEOUT_MS = 20_000;
const PROBE_SCRIPT = [
  '$ms = New-Object IO.MemoryStream',
  '[Console]::OpenStandardInput().CopyTo($ms)',
  '$paths = [Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json',
  '$out = New-Object System.Collections.ArrayList',
  `foreach ($p in $paths) { try { $a = [int][IO.File]::GetAttributes($p); [void]$out.Add((($a -band ${CLOUD_ATTRIBUTES}) -ne 0)) } catch { [void]$out.Add($null) } }`,
  '$json = ConvertTo-Json -Compress -InputObject @($out)',
  '$bytes = [Text.Encoding]::UTF8.GetBytes($json)',
  '$o = [Console]::OpenStandardOutput(); $o.Write($bytes, 0, $bytes.Length); $o.Flush()'
].join('\n');

/**
 * Step 2: for each path, true when Windows says its data is in the cloud, false when it is here,
 * null when it could not say. Null altogether when PowerShell could not be asked. One process for
 * every path; the script is a constant, the paths go in on stdin, nothing is downloaded. Exported
 * for the linker (vault-links.ts), which asks the same question before it reads or writes a note.
 */
export function probeCloud(paths: readonly string[]): Promise<(boolean | null)[] | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: (boolean | null)[] | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PROBE_SCRIPT, 'utf16le').toString('base64')],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
      );
      const timer = setTimeout(() => {
        child.kill();
        done(null);
      }, PROBE_TIMEOUT_MS);
      let out = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (out.length < 4 * 1024 * 1024) out += chunk;
      });
      child.on('error', () => {
        clearTimeout(timer);
        done(null);
      });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out.trim()) as unknown;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          done(list.length === paths.length ? list.map((v) => (typeof v === 'boolean' ? v : null)) : null);
        } catch {
          done(null);
        }
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(Buffer.from(JSON.stringify(paths), 'utf8'));
    } catch {
      done(null);
    }
  });
}

interface Listing {
  notes: string[];
  others: string[];
  notesFound: number;
  truncated: boolean;
}

/** What a vault's scan leaves out: every dot-name, and node_modules. As it always was. */
const vaultSkips = (name: string): boolean => name.startsWith('.') || SKIP_DIRS.has(name);
/** What a repo's or a folder's scan leaves out: every dot-name, and dependency and build folders (`REPO_SKIP_DIRS`). */
const repoSkips = (name: string, isDir: boolean): boolean => (isDir ? isRepoSkipped(name) : name.startsWith('.'));

/** Every note and every other file under the vault, by name, in a fixed order. Downloads nothing. */
async function listVault(root: string, skip: (name: string, isDir: boolean) => boolean = vaultSkips): Promise<Listing> {
  const notes: string[] = [];
  const others: string[] = [];
  let notesFound = 0;
  let folders = 0;
  let cut = false;
  const stack: string[] = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    if (++folders > MAX_FOLDERS) {
      cut = true;
      break;
    }
    let entries: Dirent[];
    try {
      entries = await fsp.readdir(rel ? join(root, rel) : root, { withFileTypes: true });
    } catch (err) {
      // The vault itself unreadable is an answer in words; one folder in it is only that folder.
      if (!rel) throw new Error((err as Error).message.split('\n')[0]);
      continue;
    }
    entries.sort((a, b) => comparePaths(a.name, b.name));
    const sub: string[] = [];
    for (const entry of entries) {
      if (skip(entry.name, entry.isDirectory())) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) sub.push(child);
      else if (entry.isFile()) {
        if (/\.md$/i.test(entry.name)) {
          notesFound++;
          if (notes.length < MAX_NOTES) notes.push(child);
        } else if (others.length < MAX_LISTED_FILES) others.push(child);
      }
    }
    for (let i = sub.length - 1; i >= 0; i--) stack.push(sub[i]!);
    if (folders % 32 === 0) await yieldNow();
  }
  return { notes, others, notesFound, truncated: cut || notesFound > notes.length };
}

/** A vault's notes and other files, listed as its matrix lists them (dot-folders and node_modules left out). For the linker. */
export function listVaultFiles(root: string): Promise<{ notes: string[]; others: string[]; notesFound: number; truncated: boolean }> {
  return listVault(root);
}

/**
 * Forget a vault's last answer, so the next look (a forced one included) reads the disk again: the
 * linker calls it after writing or restoring notes, and the cloud then shows the new links as lines.
 */
export function invalidateVaultGraph(root: string): void {
  const state = vaults.get(vaultKey(root));
  if (state) state.built = null;
}

/** The first `length` bytes of a file, opened read-only. */
async function readHead(path: string, length: number): Promise<string> {
  const handle = await fsp.open(path, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** Read one note that is on this disk: its first MAX_NOTE_BYTES, for its links. */
async function readNote(path: string, st: Stats, zeroBlocks: boolean, stats: ScanStats): Promise<CachedNote> {
  try {
    const length = Math.min(st.size, MAX_NOTE_BYTES);
    const text = length > 0 ? await readHead(path, length) : '';
    stats.read++;
    return { mtimeMs: st.mtimeMs, size: st.size, zeroBlocks, state: st.size > MAX_NOTE_BYTES ? 'partial' : 'read', links: parseLinks(text) };
  } catch {
    stats.unreadable++;
    return { mtimeMs: st.mtimeMs, size: st.size, zeroBlocks, state: 'unreadable', links: [] };
  }
}

/**
 * Every note's links: from the cache when its modified time, size and clusters are unchanged;
 * otherwise read, unless it is (or might be) in the cloud only. See the head of this file.
 */
async function scanNotes(state: VaultState, rels: readonly string[], stats: ScanStats): Promise<Map<string, CachedNote>> {
  const decided = new Map<string, CachedNote>();
  const toRead: { rel: string; st: Stats; zero: boolean }[] = [];
  const unsure: { rel: string; st: Stats }[] = [];

  for (let i = 0; i < rels.length; i += READ_BATCH * 2) {
    const batch = rels.slice(i, i + READ_BATCH * 2);
    const stated = await Promise.all(batch.map((rel) => fsp.stat(join(state.root, rel)).catch(() => null)));
    stated.forEach((st, k) => {
      const rel = batch[k]!;
      if (!st) {
        stats.unreadable++;
        decided.set(rel, { mtimeMs: 0, size: 0, zeroBlocks: false, state: 'unreadable', links: [] });
        return;
      }
      const zero = mayBeCloudOnly(st);
      const cached = state.notes.get(rel);
      if (cached && cached.state !== 'unreadable' && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.zeroBlocks === zero) {
        if (cached.state === 'cloud') stats.cloud++;
        else stats.reused++;
        decided.set(rel, cached);
      } else if (zero) unsure.push({ rel, st });
      else toRead.push({ rel, st, zero });
    });
    await yieldNow();
  }

  if (unsure.length) {
    const flags = await probeCloud(unsure.map((u) => join(state.root, u.rel)));
    if (!flags) console.warn(`[vault-graph] could not ask Windows where ${unsure.length} note(s) of ${state.root} are kept; they are not read`);
    unsure.forEach((u, k) => {
      // In the cloud, or not known: not read. Never download when unsure.
      if (!flags || flags[k] !== false) {
        stats.cloud++;
        decided.set(u.rel, { mtimeMs: u.st.mtimeMs, size: u.st.size, zeroBlocks: true, state: 'cloud', links: [] });
      } else toRead.push({ rel: u.rel, st: u.st, zero: true });
    });
  }

  for (let i = 0; i < toRead.length; i += READ_BATCH) {
    const batch = toRead.slice(i, i + READ_BATCH);
    const notes = await Promise.all(batch.map((t) => readNote(join(state.root, t.rel), t.st, t.zero, stats)));
    notes.forEach((note, k) => decided.set(batch[k]!.rel, note));
    await yieldNow();
  }
  return decided;
}

/** A short fingerprint of the graph's shape: the layout is redone only when it changes. */
function signatureOf(core: GraphCore): string {
  let hash = 0x811c9dc5;
  const mix = (text: string): void => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  };
  for (const node of core.nodes) mix(`${node.path}\n`);
  for (const [a, b] of core.edges) mix(`${a}>${b};`);
  return `${core.nodes.length}:${core.edges.length}:${(hash >>> 0).toString(36)}`;
}

async function build(state: VaultState): Promise<Built> {
  const listing = await listVault(state.root, state.mode === 'vault' ? vaultSkips : repoSkips);
  const stats: ScanStats = { read: 0, reused: 0, cloud: 0, unreadable: 0 };
  const kept = await scanNotes(state, listing.notes, stats);
  const scanned: ScannedNote[] = listing.notes.map((rel) => {
    const note = kept.get(rel);
    return { path: rel, state: note?.state ?? 'unreadable', links: note?.links ?? [] };
  });
  state.notes = kept;
  state.scan = stats;

  const core = buildGraph(scanned, listing.others);
  await yieldNow();
  const signature = signatureOf(core);
  let positions = state.layoutSignature === signature ? state.positions : null;
  if (!positions) {
    const job = startLayout(core.nodes.map((node) => node.path), core.edges);
    while (!job.step(LAYOUT_STEPS_PER_YIELD)) await yieldNow();
    positions = job.positions();
    state.positions = positions;
    state.layoutSignature = signature;
  }
  let partial = 0;
  for (const note of scanned) if (note.state === 'partial') partial++;
  return {
    at: Date.now(),
    core,
    positions,
    notesFound: listing.notesFound,
    truncated: listing.truncated,
    attachments: core.nodes.filter((node) => node.kind === 'attachment').length,
    cloudOnly: stats.cloud,
    partial,
    unreadable: stats.unreadable
  };
}

async function builtFor(state: VaultState, maxAgeMs: number): Promise<Built> {
  if (state.built && Date.now() - state.built.at < maxAgeMs) return state.built;
  if (state.building) return state.building;
  const job = build(state)
    .then((built) => {
      state.built = built;
      return built;
    })
    .finally(() => {
      state.building = null;
    });
  state.building = job;
  return job;
}

function present(state: VaultState, built: Built): VaultGraph {
  const access = state.mode === 'vault' ? loadStore().vaults[vaultKey(state.root)] : loadStore().repos?.[vaultKey(state.root)];
  const files = access?.files ?? {};
  let opens = 0;
  let reads = 0;
  for (const entry of Object.values(files)) {
    opens += entry.opens;
    reads += entry.reads;
  }
  const polled = lastPolled.get(vaultKey(state.root));
  const nodes = built.core.nodes.map((node, i) => {
    const counted = files[accessKey(node.path)];
    return {
      ...node,
      opens: counted?.opens ?? 0,
      reads: counted?.reads ?? 0,
      x: built.positions[i * 3] ?? 0,
      y: built.positions[i * 3 + 1] ?? 0,
      z: built.positions[i * 3 + 2] ?? 0
    };
  });
  return {
    vault: state.root,
    name: state.root.slice(state.root.lastIndexOf('/') + 1) || state.root,
    scannedAt: built.at,
    notes: built.core.nodes.length - built.attachments,
    notesFound: built.notesFound,
    attachments: built.attachments,
    links: built.core.links,
    unresolved: built.core.unresolved,
    ambiguous: built.core.ambiguous,
    cloudOnly: built.cloudOnly,
    partial: built.partial,
    unreadable: built.unreadable,
    truncated: built.truncated,
    nodes,
    edges: built.core.edges,
    access: state.mode === 'vault'
      ? {
          since: access?.since ?? null,
          opens,
          reads,
          watching: watchedRoots.has(vaultKey(state.root)) && polled !== undefined && Date.now() - polled.at < POLL_MS * 3 && polled.problem === null,
          problem: polled?.problem ?? null
        }
      // No Obsidian in a repo: nothing counts opens, nothing is watched; agents' reads are counted all the same.
      : { since: access?.since ?? null, opens: 0, reads, watching: false, problem: null }
  };
}

/**
 * The matrix for an agent whose folder is `cwd` (as the board spells it, tokens and all). Null when
 * that folder is not inside a vault. `maxAgeMs`: the oldest answer acceptable (a minute unless
 * said; FORCED_MAX_AGE_MS for a forced look; 0 for the disk now).
 */
export async function vaultGraphFor(cwd: string | null | undefined, options: { maxAgeMs?: number } = {}): Promise<VaultGraphResult> {
  if (typeof cwd !== 'string' || !cwd.trim()) return null;
  let root: string | null = null;
  try {
    root = findVaultRoot(cwd);
  } catch {
    root = null;
  }
  if (!root) return null;
  const state = stateFor(root);
  watchVault(state.root);
  try {
    const maxAge = typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) ? Math.max(0, options.maxAgeMs) : GRAPH_TTL_MS;
    return { ok: true, graph: present(state, await builtFor(state, maxAge)) };
  } catch (err) {
    return { ok: false, vault: state.root, error: `COULD NOT READ THE VAULT — ${(err as Error).message}` };
  }
}

/**
 * The matrix of a folder that is not a vault (2026-12-05): a git repo's root, or a node's own folder,
 * as `matrixRootFor` chose it. Its markdown and the links between, with dot-folders, dependencies
 * and build output left out (`REPO_SKIP_DIRS`). Counting agents' reads in it begins now, if it had
 * not already. Read-only, as a vault is; `maxAgeMs` as `vaultGraphFor`.
 */
export async function markdownGraphFor(root: string | null | undefined, options: { maxAgeMs?: number } = {}): Promise<VaultGraphResult> {
  if (typeof root !== 'string' || !root.trim()) return null;
  const at = slashed(root.trim());
  if (!/^(?:[A-Za-z]:\/|\/)/.test(`${at}/`)) return { ok: false, vault: at, error: `${at} IS NOT A FULL PATH` };
  const state = stateFor(at, 'repo');
  watchRepo(state.root);
  try {
    const maxAge = typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) ? Math.max(0, options.maxAgeMs) : GRAPH_TTL_MS;
    return { ok: true, graph: present(state, await builtFor(state, maxAge)) };
  } catch (err) {
    return { ok: false, vault: state.root, error: `COULD NOT READ THE FOLDER — ${(err as Error).message}` };
  }
}

/** What the last scan of a vault (or, with `'repo'`, of a repo or folder) did: for the tests, and for anyone asking why it was slow. */
export function lastScan(vault: string, mode: ScanMode = 'vault'): ScanStats | null {
  return (mode === 'vault' ? vaults : repoStates).get(vaultKey(vault))?.scan ?? null;
}

/* ────────────────────────── the counts ────────────────────────── */

interface AccessStore {
  version: 1;
  vaults: Record<string, VaultAccess>;
  /** 2026-12-05: repos and folders the matrix has shown, agents' reads only. Apart, so a vault's counts are never mixed in. */
  repos?: Record<string, VaultAccess>;
}

let store: AccessStore | null = null;
let storeFile: string | null = null;
let dirty = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** Keep the counts somewhere else (the tests' temporary folder). */
export function useVaultAccessFile(path: string): void {
  storeFile = path;
  store = null;
}

function accessFile(): string {
  return storeFile ?? join(app.getPath('userData'), 'vault-access.json');
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A stored vault, if it is one; whatever else is in the file is dropped rather than trusted. */
function sanitiseVault(raw: unknown): VaultAccess | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (typeof v['path'] !== 'string' || typeof v['since'] !== 'string' || Number.isNaN(Date.parse(v['since']))) return null;
  const files: VaultAccess['files'] = {};
  if (v['files'] && typeof v['files'] === 'object') {
    for (const [key, entry] of Object.entries(v['files'] as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (!isCount(e['opens']) || !isCount(e['reads'])) continue;
      files[accessKey(key)] = { opens: Math.floor(e['opens']), reads: Math.floor(e['reads']), last: typeof e['last'] === 'string' ? e['last'] : v['since'] };
    }
  }
  const snapshot = parseWorkspace(v['snapshot']);
  const mtime = v['workspaceMtime'];
  return { path: v['path'], since: v['since'], files, snapshot, workspaceMtime: typeof mtime === 'number' && Number.isFinite(mtime) ? mtime : null };
}

function loadStore(): AccessStore {
  if (store) return store;
  const fresh: AccessStore = { version: 1, vaults: {} };
  try {
    const raw = JSON.parse(readFileSync(accessFile(), 'utf8')) as { vaults?: Record<string, unknown>; repos?: Record<string, unknown> };
    for (const [key, value] of Object.entries(raw.vaults ?? {})) {
      const vault = sanitiseVault(value);
      if (vault) fresh.vaults[vaultKey(key)] = vault;
    }
    if (raw.repos && typeof raw.repos === 'object') {
      const repos: Record<string, VaultAccess> = {};
      for (const [key, value] of Object.entries(raw.repos)) {
        const repo = sanitiseVault(value);
        if (repo) repos[vaultKey(key)] = { ...repo, snapshot: null, workspaceMtime: null };
      }
      fresh.repos = repos;
    }
  } catch {
    // No file yet, or one that is not ours: counting starts again from nothing, which is true.
  }
  store = fresh;
  return store;
}

function accessOf(root: string): VaultAccess {
  const s = loadStore();
  const key = vaultKey(root);
  let access = s.vaults[key];
  if (!access) {
    access = newVaultAccess(slashed(root), new Date());
    s.vaults[key] = access;
    dirty = true;
    schedulePersist();
  }
  return access;
}

function setAccess(root: string, access: VaultAccess): void {
  loadStore().vaults[vaultKey(root)] = access;
  dirty = true;
  schedulePersist();
}

/**
 * A vault's counts per note (opens, reads, when last counted), keyed by `accessKey`; empty when
 * counting has not begun. Read-only: it begins nothing and writes nothing. For the linker, which
 * gives a note more topics the more it is used (vault-links.ts).
 */
export function vaultAccessCounts(root: string): VaultAccess['files'] {
  return loadStore().vaults[vaultKey(root)]?.files ?? {};
}

/** A repo's or a folder's counts, begun now when they had not been. */
function repoAccessOf(root: string): VaultAccess {
  const s = loadStore();
  const repos = (s.repos ??= {});
  const key = vaultKey(root);
  let access = repos[key];
  if (!access) {
    access = newVaultAccess(slashed(root), new Date());
    repos[key] = access;
    dirty = true;
    schedulePersist();
  }
  return access;
}

function setRepoAccess(root: string, access: VaultAccess): void {
  (loadStore().repos ??= {})[vaultKey(root)] = access;
  dirty = true;
  schedulePersist();
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushVaultAccess();
  }, PERSIST_DELAY_MS);
  persistTimer.unref?.();
}

/** Write the counts now, if anything changed. Atomically: a crash mid-write leaves the last good file. */
export function flushVaultAccess(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!dirty || !store) return;
  const file = accessFile();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(store, null, 1)}\n`, 'utf8');
    renameSync(temporary, file);
    dirty = false;
  } catch (err) {
    console.warn(`[vault-graph] could not save the access counts: ${(err as Error).message}`);
  }
}

/* ────────────────────────── watching Obsidian ────────────────────────── */

/** The vaults being watched for opens, by key. */
const watchedRoots = new Map<string, string>();
/** When each was last looked at, and what stopped it being read, in words. */
const lastPolled = new Map<string, { at: number; problem: string | null }>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let rosterCwds: (() => readonly (string | null | undefined)[]) | null = null;
let polls = 0;
let polling = false;

function watchVault(root: string): void {
  const key = vaultKey(root);
  if (watchedRoots.has(key)) return;
  watchedRoots.set(key, slashed(root));
  // Counting begins the first time a vault is watched; the day is kept with its counts.
  accessOf(root);
}

/** The repos and folders whose agents' reads are counted this run, by key. Nothing is polled for them: there is no Obsidian. */
const repoRoots = new Map<string, string>();

function watchRepo(root: string): void {
  const key = vaultKey(root);
  if (repoRoots.has(key)) return;
  repoRoots.set(key, slashed(root));
  repoAccessOf(root);
}

/** How the disk is asked which folder a focus reads: a vault, a git repo, the home folder. A few `stat`s. */
export const diskRootLook: RootLook = {
  vaultRoot: (folder) => {
    try { return findVaultRoot(folder); } catch { return null; }
  },
  hasGit: (folder) => {
    try { return existsSync(join(folder, '.git')); } catch { return false; }
  },
  home: (() => {
    try { return homedir(); } catch { return null; }
  })()
};

function refreshFromRoster(): void {
  if (!rosterCwds) return;
  let cwds: readonly (string | null | undefined)[] = [];
  try {
    cwds = rosterCwds();
  } catch {
    return;
  }
  for (const cwd of cwds) {
    if (typeof cwd !== 'string' || !cwd.trim()) continue;
    try {
      const root = findVaultRoot(cwd);
      if (root) watchVault(root);
      else {
        // 2026-12-05: an agent's repo (or its folder) is counted from the start too, so its matrix is not empty the first time.
        const chosen = matrixRootFor(cwd, diskRootLook);
        if ('root' in chosen && chosen.kind !== 'vault') watchRepo(chosen.root);
      }
    } catch {
      // A folder that cannot be looked at is not a vault we can watch.
    }
  }
}

async function pollOne(root: string): Promise<void> {
  const key = vaultKey(root);
  const file = join(root, '.obsidian', 'workspace.json');
  let st: Stats;
  try {
    st = await fsp.stat(file);
  } catch {
    lastPolled.set(key, { at: Date.now(), problem: 'OBSIDIAN HAS SAVED NO WORKSPACE IN THIS VAULT (.obsidian/workspace.json) — OPENS CANNOT BE COUNTED' });
    return;
  }
  lastPolled.set(key, { at: Date.now(), problem: null });
  const access = accessOf(root);
  if (access.workspaceMtime === st.mtimeMs) return;
  if (st.size > MAX_WORKSPACE_BYTES) {
    lastPolled.set(key, { at: Date.now(), problem: 'OBSIDIAN\'S WORKSPACE FILE IS TOO LARGE TO READ — OPENS ARE NOT BEING COUNTED' });
    return;
  }
  let snapshot: WorkspaceSnapshot | null;
  try {
    snapshot = parseWorkspace(JSON.parse(await fsp.readFile(file, 'utf8')));
  } catch {
    // Most likely caught mid-save by Obsidian or OneDrive: the next look tries again.
    return;
  }
  if (!snapshot) {
    setAccess(root, { ...access, workspaceMtime: st.mtimeMs });
    return;
  }
  const opened = openedSince(access.snapshot, snapshot).filter((path) => !isHiddenPath(path));
  let next: VaultAccess = { ...access, snapshot, workspaceMtime: st.mtimeMs };
  if (opened.length) next = countAccess(next, opened, 'opens', new Date());
  setAccess(root, next);
}

/** Look at every watched vault's workspace.json now. The timer calls this every 30 s. */
export async function pollVaultAccess(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    if (rosterCwds && polls % ROSTER_EVERY === 0) refreshFromRoster();
    polls++;
    for (const root of [...watchedRoots.values()]) {
      try {
        await pollOne(root);
      } catch (err) {
        lastPolled.set(vaultKey(root), { at: Date.now(), problem: `COULD NOT READ OBSIDIAN'S WORKSPACE — ${(err as Error).message}` });
      }
    }
  } finally {
    polling = false;
  }
}

/**
 * Start counting: watch the vaults the console's agents are in (`cwds`, asked again every five
 * minutes), and any vault the matrix is asked for. Returns the stop.
 */
export function startVaultAccess(cwds: () => readonly (string | null | undefined)[]): () => void {
  rosterCwds = cwds;
  if (!pollTimer) {
    pollTimer = setInterval(() => { void pollVaultAccess(); }, POLL_MS);
    pollTimer.unref?.();
  }
  void pollVaultAccess();
  return stopVaultAccess;
}

/** Stop watching, and write what was counted. */
export function stopVaultAccess(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  flushVaultAccess();
}

/* ────────────────────────── an agent read a vault file ────────────────────────── */

/** Folder → the vault it is in, or null. Bounded; a folder's answer does not change while it exists. */
const folderVault = new Map<string, string | null>();

function vaultContaining(full: string): string | null {
  for (const root of watchedRoots.values()) if (relativeToVault(root, full)) return root;
  for (const vault of Object.values(loadStore().vaults)) if (relativeToVault(vault.path, full)) return vault.path;
  const folder = full.slice(0, full.lastIndexOf('/'));
  if (!folder) return null;
  const key = folder.toLowerCase();
  const known = folderVault.get(key);
  if (known !== undefined) return known;
  if (folderVault.size >= 4096) folderVault.clear();
  let root: string | null = null;
  try {
    root = findVaultRoot(folder);
  } catch {
    root = null;
  }
  folderVault.set(key, root);
  return root;
}

/**
 * An agent read this file (the hook handler calls this for a Read). When it is inside a vault, and
 * not inside one of the vault's dot-folders, it is counted as a read of that file. Cheap: a known
 * vault is matched by its path; an unknown folder is looked up once (a few `stat`s) and remembered.
 * Never throws, and never touches the file.
 */
export function noteVaultRead(absPath: string): void {
  try {
    if (typeof absPath !== 'string') return;
    const full = absPath.trim().replace(/\\/g, '/');
    if (!/^(?:[A-Za-z]:\/|\/)/.test(full)) return;
    noteRepoRead(full);
    const root = vaultContaining(full);
    if (!root) return;
    const rel = relativeToVault(root, full);
    if (!rel || isHiddenPath(rel)) return;
    setAccess(root, countAccess(accessOf(root), [rel], 'reads', new Date()));
  } catch {
    // Counting never gets in the way of what the agent was doing.
  }
}

/**
 * The same read, counted in every repo or folder being counted that holds it (2026-12-05): a repo
 * with a vault inside it counts a read of a note in both, as each matrix shows that note. Not in a
 * dot-folder, a dependency or a build folder (`isRepoSkippedPath`), which its matrix does not draw.
 * Only roots already known (shown, or an agent's): the disk is not asked.
 */
function noteRepoRead(full: string): void {
  try {
    const roots = new Map<string, string>(repoRoots);
    for (const [key, repo] of Object.entries(loadStore().repos ?? {})) if (!roots.has(key)) roots.set(key, repo.path);
    for (const root of roots.values()) {
      const rel = relativeToVault(root, full);
      if (!rel || isRepoSkippedPath(rel)) continue;
      setRepoAccess(root, countAccess(repoAccessOf(root), [rel], 'reads', new Date()));
    }
  } catch {
    // As above: never in the agent's way.
  }
}

/* ────────────────────────── the JARVIS window's matrix ────────────────────────── */

/** A node on a board, by its two ids. */
export interface NodeRef { boardId: string; nodeId: string }

/**
 * What `matrixFor` asks of the rest of main: the boards, the sessions, the console. Injected, so the
 * rule is tested without Electron (src/main/ipc.ts hands in the live ones).
 */
export interface MatrixDeps {
  /** A session SkynetOS runs, by its own id or Claude Code's, and the node it belongs to. */
  session(id: string): NodeRef | null;
  /** What is selected on the board window now (main's last `board:context`). */
  boardSelected(): NodeRef | null;
  /** The console's main agent. */
  consoleMain(): NodeRef | null;
  /** A node, resolved to where it points on this machine; null when it is not on a board, or points at nothing local. */
  place(ref: NodeRef): MatrixPlace | null;
  /** Every node on every board that points at a local folder or file. Asked only for a file chosen on the wall. */
  places(): MatrixPlace[];
  /** How the disk is asked for vaults, repos and home. `diskRootLook` unless a test says otherwise. */
  look?: RootLook;
  /** Whether a path is a folder (true), a file (false), or not on the disk (null). */
  isFolder?(path: string): boolean | null;
}

const diskIsFolder = (path: string): boolean | null => {
  try { return statSync(path).isDirectory(); } catch { return null; }
};

const SOURCE_WORD: Record<MatrixFocusSource, string> = { workbench: 'CHOSEN IN THE WORKBENCH', board: 'SELECTED ON THE BOARD', console: "THE CONSOLE'S MAIN AGENT" };

/**
 * THE JARVIS WINDOW'S MATRIX (`vault:matrix`, 2026-12-05). What is in focus by the rule
 * (packages/shared/matrix-focus.ts, `MATRIX_FOCUS_ORDER` unless the window sends another order),
 * the folder it reads (vault, repo or folder), and that folder's graph. A path the window names is
 * shown only when a node on a board holds it; a session only when SkynetOS runs it. Nothing is
 * written, and nothing outside what the boards point at is read.
 */
export async function matrixFor(raw: unknown, deps: MatrixDeps): Promise<MatrixResult> {
  const ask = readMatrixAsk(raw);
  const order = ask.order && ask.order.length ? ask.order : [...MATRIX_FOCUS_ORDER];
  const look = deps.look ?? diskRootLook;
  const isFolder = deps.isFolder ?? diskIsFolder;
  const safe = <T>(f: () => T): T | null => {
    try { return f(); } catch { return null; }
  };

  // Each source asked only when the ones before it gave nothing, and in words when it gave a thing that could not be used.
  let passed: string | null = null;
  const offer = (source: MatrixFocusSource): FocusCandidate | null => {
    if (source === 'workbench') {
      if (ask.session) {
        const ref = safe(() => deps.session(ask.session!));
        const place = ref ? safe(() => deps.place(ref)) : null;
        if (place) return { source, place, at: place.at };
        passed ??= ref ? 'THE CHOSEN AGENT\'S FOLDER IS NOT ON THIS MACHINE' : 'THE CHOSEN AGENT IS NOT ONE SKYNETOS RUNS';
      }
      if (ask.path) {
        const place = placeContaining(ask.path, safe(() => deps.places()) ?? []);
        if (place) return { source, place, at: slashPath(ask.path) };
        passed ??= 'THE CHOSEN FILE IS UNDER NO NODE ON A BOARD';
      }
      return null;
    }
    const ref = safe(() => (source === 'board' ? deps.boardSelected() : deps.consoleMain()));
    if (!ref) return null;
    const place = safe(() => deps.place(ref));
    if (!place) passed ??= `WHAT IS ${SOURCE_WORD[source]} POINTS AT NOTHING ON THIS MACHINE`;
    return place ? { source, place, at: place.at } : null;
  };
  const offers: Partial<Record<MatrixFocusSource, FocusCandidate | null>> = {};
  for (const source of order) {
    offers[source] = offer(source);
    if (offers[source]) break;
  }
  const chosen = chooseFocus(order, offers);
  if (!chosen) {
    const where = order.map((s) => SOURCE_WORD[s]).join(', ');
    return { state: 'none', why: passed ? `NOTHING IN FOCUS — ${passed}` : `NOTHING IN FOCUS — NOTHING IS ${where}` };
  }

  // A folder is read for itself; a file, for the folder it is in, with the file marked.
  const at = slashPath(chosen.at);
  const folderNow = isFolder(at);
  const base = { source: chosen.source, boardId: chosen.place.boardId, nodeId: chosen.place.nodeId, label: chosen.place.label };
  if (folderNow === null) return { state: 'error', focus: null, error: `${chosen.place.label.toUpperCase()} — ${at.slice(at.lastIndexOf('/') + 1)} IS NOT ON THE DISK NOW` };
  const folder = folderNow ? at : parentFolder(at);
  if (!folder) return { state: 'error', focus: null, error: `${chosen.place.label.toUpperCase()} POINTS AT A WHOLE DRIVE` };
  const rooted = matrixRootFor(folder, look);
  if ('error' in rooted) return { state: 'error', focus: null, error: `${chosen.place.label.toUpperCase()} — ${rooted.error}` };
  const file = folderNow ? null : relativeToVault(rooted.root, at);
  const focus: MatrixFocus = { ...base, kind: rooted.kind, root: rooted.root, file };

  const options = ask.force ? { maxAgeMs: FORCED_MAX_AGE_MS } : {};
  const result = rooted.kind === 'vault' ? await vaultGraphFor(rooted.root, options) : await markdownGraphFor(rooted.root, options);
  if (!result) return { state: 'error', focus, error: `${rooted.root} IS NOT A VAULT ANY MORE` };
  if (!result.ok) return { state: 'error', focus, error: result.error };
  const signature = `${matrixSignature(focus, result.graph)}|${focus.boardId}/${focus.nodeId}|${focus.file ?? ''}|${focusIndex(result.graph.nodes, focus.file) ?? ''}`;
  return { state: 'graph', focus, signature, graph: ask.have === signature ? null : result.graph, ...(passed ? { note: passed } : {}) };
}
