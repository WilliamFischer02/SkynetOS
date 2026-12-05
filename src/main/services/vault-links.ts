import { app } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promises as fsp, type Stats } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve as resolvePath, sep } from 'node:path';
import { MAX_NOTES, MAX_NOTE_BYTES, accessKey, type FileAccess } from '@shared/vault-graph.js';
import {
  RUN_ID,
  VaultLinker,
  applyEdits,
  previewOf,
  summarisePlans,
  type BlockAction,
  type LinkEdit,
  type LinkHistory,
  type LinkNoteInput,
  type LinkRunInfo,
  type LinkSkip,
  type VaultLinksApplyResult,
  type VaultLinksPlan,
  type VaultLinksPlanResult,
  type VaultLinksUndoResult
} from '@shared/vault-links.js';
import { confirmThemed } from './confirm-window.js';
import { findVaultRoot } from './obsidian.js';
import { refuseDialogWhenRemote } from './remote-context.js';
import { invalidateVaultGraph, listVaultFiles, mayBeCloudOnly, probeCloud, vaultAccessCounts } from './vault-graph.js';

/**
 * LINKING A VAULT'S NOTES TO EACH OTHER, on disk (packages/shared/vault-links.ts decides what).
 *
 * The one place in SkynetOS that writes into his notes, and only when he presses APPLY in the
 * console and says yes to the question. Three steps, each its own console-only channel:
 *
 * PLAN (`console:vaultLinksPlan`). A dry run: writes nothing in the vault. Every note is listed as
 * the matrix lists it; a note that is or may be cloud-only is never read (vault-graph.ts's two-step
 * test, unsure = cloud). Notes edited in the last 10 minutes, read-only, too large or not UTF-8 are
 * read for relatedness (when they can be) and never written. The plan is kept, outside the vault,
 * in `userData/vault-links/<run-id>/plan.json`: each note to write with its modified time, size,
 * a SHA-256 of its bytes now and of its bytes after, and the edits.
 *
 * HOW MANY TOPICS a note's block holds (5 to 10) follows how much he uses it: its opens and reads
 * (vault-access.json, read only) and when he last touched it. A note still holding exactly what a
 * run of ours wrote (or an undo put back) has OUR modified time: then his last edit is the one from
 * before, carried in the run records (`ownWrites`). Without that, every apply would make its notes
 * the newest in the vault, and the next plan rewrite their blocks. The same time decides "edited in
 * the last 10 minutes", so a plan right after an apply proposes nothing rather than skipping all.
 *
 * APPLY (`console:vaultLinksApply`). Refused while Obsidian runs on this PC. Then, per note, it is
 * written only if ALL hold: still inside the vault and a plain file; modified time and size as
 * planned; not edited in the last 10 minutes; not (maybe) cloud-only; its bytes hash as planned;
 * the planned edits give the planned hash. Its original bytes are copied to
 * `userData/vault-links/<run-id>/before/<path>` and read back BEFORE anything is written. The new
 * text goes to a temporary dot-file beside the note, then replaces it in one step (Win32
 * ReplaceFile, through `[IO.File]::Replace`), which keeps the note's creation time and attributes;
 * the result is read back and hashed. A replace that fails halfway is finished, or the original
 * written back, before the temporary file goes (`settle`): a note is never left missing. Afterwards
 * it looks for OneDrive conflict copies of the notes it wrote and reports them (never deletes one).
 *
 * UNDO (`console:vaultLinksUndo`). The last run of that vault: each note it wrote is put back,
 * byte for byte, only if it is still exactly what the run wrote (by hash). A note edited since is
 * left alone and said. Retryable: a second undo tries what the first left.
 *
 * Bounded: MAX_NOTES notes, MAX_NOTE_BYTES each, MAX_TOTAL_BYTES in all; the planning yields.
 */

const RECENT_MS = 10 * 60_000;
const PLAN_MAX_AGE_MS = 2 * 60 * 60_000;
const MAX_TOTAL_BYTES = 96 * 1024 * 1024;
const BATCH = 32;
const KEEP_UNAPPLIED_PLANS = 10;
const PREVIEW_NOTES = 2000;
const REPLACE_TIMEOUT_MS = 60_000;

const yieldNow = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const slashed = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '');
const vaultKey = (root: string): string => slashed(root).toLowerCase();
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const nameOf = (root: string): string => root.slice(root.lastIndexOf('/') + 1) || root;

/* ────────────────────────── what can be swapped in a test ────────────────────────── */

export interface LinkerDeps {
  now: () => number;
  /** Whether `stat` leaves it unsure that a note's data is on this disk (vault-graph.ts's step 1): then `cloud` is asked. */
  unsure: (st: Stats) => boolean;
  /** For each path: true when its data is in the cloud, false when here, null when unknown; null when it could not be asked. */
  cloud: (paths: readonly string[]) => Promise<(boolean | null)[] | null>;
  /** Whether Obsidian runs on this PC; null when that could not be found out. */
  obsidianRunning: () => Promise<boolean | null>;
  /** Replace each `dest` with its `tmp`, keeping `dest`'s creation time and attributes: per pair, null or why not. */
  replace: (pairs: readonly { tmp: string; dest: string }[]) => Promise<(string | null)[]>;
  /** This PC's name: a note named `Note-<it>` is a conflict copy. */
  machines: readonly string[];
  /** How often each note was opened and read, keyed by `accessKey` (vault-access.json). Read-only; may throw. */
  access: (root: string) => Record<string, FileAccess>;
}

let linksDir: string | null = null;

/** Keep the runs somewhere else (the tests' temporary folder). */
export function useVaultLinksDir(dir: string | null): void {
  linksDir = dir;
}

function runsDir(): string {
  return linksDir ?? join(app.getPath('userData'), 'vault-links');
}

/** Is Obsidian.exe running here? `tasklist`, which every Windows has. */
function obsidianRunningHere(): Promise<boolean | null> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq Obsidian.exe', '/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      if (err) resolve(null);
      else resolve(/"obsidian\.exe"/i.test(String(stdout)));
    });
  });
}

const REPLACE_SCRIPT = [
  '$ms = New-Object IO.MemoryStream',
  '[Console]::OpenStandardInput().CopyTo($ms)',
  '$pairs = [Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json',
  '$out = New-Object System.Collections.ArrayList',
  'foreach ($p in $pairs) { try { [IO.File]::Replace([string]$p.tmp, [string]$p.dest, [NullString]::Value, $true); [void]$out.Add("") } catch { [void]$out.Add([string]$_.Exception.Message) } }',
  '$json = ConvertTo-Json -Compress -InputObject @($out)',
  '$bytes = [Text.Encoding]::UTF8.GetBytes($json)',
  '$o = [Console]::OpenStandardOutput(); $o.Write($bytes, 0, $bytes.Length); $o.Flush()'
].join('\n');

/**
 * Win32 ReplaceFile for each pair, in ONE PowerShell: the script is a constant, the paths go in as
 * UTF-8 JSON on stdin. Elsewhere, a rename (atomic; the creation time is the temp file's).
 */
function replaceFiles(pairs: readonly { tmp: string; dest: string }[]): Promise<(string | null)[]> {
  if (!pairs.length) return Promise.resolve([]);
  if (process.platform !== 'win32') {
    return Promise.all(pairs.map((p) => fsp.rename(p.tmp, p.dest).then(() => null, (err: Error) => err.message)));
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: (string | null)[]): void => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const failed = (why: string): (string | null)[] => pairs.map(() => why);
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(REPLACE_SCRIPT, 'utf16le').toString('base64')],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
      );
      const timer = setTimeout(() => {
        child.kill();
        done(failed('the replace timed out'));
      }, REPLACE_TIMEOUT_MS);
      let out = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (out.length < 4 * 1024 * 1024) out += chunk;
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        done(failed(err.message));
      });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out.trim()) as unknown;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          if (list.length !== pairs.length) done(failed('PowerShell answered for the wrong number of notes'));
          else done(list.map((v) => (v === '' ? null : typeof v === 'string' ? v : 'no answer')));
        } catch {
          done(failed('PowerShell gave no answer'));
        }
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(Buffer.from(JSON.stringify(pairs), 'utf8'));
    } catch (err) {
      done(failed((err as Error).message));
    }
  });
}

const defaultDeps = (): LinkerDeps => ({
  now: Date.now,
  unsure: (st) => mayBeCloudOnly(st),
  cloud: probeCloud,
  obsidianRunning: obsidianRunningHere,
  replace: replaceFiles,
  machines: [hostname()],
  access: vaultAccessCounts
});

/* ────────────────────────── on disk ────────────────────────── */

interface PlannedNote {
  path: string;
  mtimeMs: number;
  size: number;
  hashBefore: string;
  hashAfter: string;
  edits: LinkEdit[];
  inlineTargets: string[];
  blockAction: BlockAction;
  /** His last edit of these bytes: `mtimeMs`, unless they are what a run of ours left (`ownWrites`). */
  editedMs?: number;
  /** The cap of topics the block was made with. */
  cap?: number;
}

interface PlanFile {
  version: 1;
  runId: string;
  vault: string;
  createdAt: string;
  createdMs: number;
  notes: PlannedNote[];
}

interface WrittenNote {
  path: string;
  hashBefore: string;
  hashAfter: string;
  inlineTargets: string[];
  blockAction: BlockAction;
  /** The modified time and size our write left, his last edit before it, and the cap the block was made with. */
  mtimeAfter?: number;
  sizeAfter?: number;
  editedMs?: number;
  cap?: number;
}

interface AppliedFile {
  version: 1;
  runId: string;
  vault: string;
  startedMs: number;
  appliedAt: string;
  written: WrittenNote[];
  skipped: LinkSkip[];
  conflicts: string[];
}

interface UndoneFile {
  version: 1;
  /** Paths put back, over every undo of this run. */
  restored: string[];
  lastAt: string;
  /** The modified time each note this undo wrote back got (a note found already back is not one). */
  stamps?: Record<string, number>;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Written whole or not at all: a temporary file, then a rename. Only ever under runsDir(). */
async function writeJson(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value), 'utf8');
  await fsp.rename(tmp, path);
}

const exists = (path: string): Promise<boolean> => fsp.stat(path).then(() => true, () => false);

/**
 * After a replace, whatever it answered: the note's bytes now. ReplaceFile can fail halfway
 * (ERROR_UNABLE_TO_MOVE_REPLACEMENT: the note gone, the new text still under the temporary name);
 * then the move is finished, and if even that fails the original is written back. Only then is the
 * temporary file removed, so a note is never left missing.
 */
async function settle(full: string, tmp: string, original: Buffer): Promise<Buffer | null> {
  if (!(await exists(full))) {
    if (await exists(tmp)) await fsp.rename(tmp, full).catch(() => undefined);
    if (!(await exists(full))) await fsp.writeFile(full, original, { flag: 'wx' }).catch(() => undefined);
  }
  await fsp.rm(tmp, { force: true }).catch(() => undefined);
  return fsp.readFile(full).catch(() => null);
}

function isPlanFile(v: unknown): v is PlanFile {
  const p = v as PlanFile | null;
  return !!p && p.version === 1 && typeof p.runId === 'string' && typeof p.vault === 'string' && typeof p.createdMs === 'number' && Array.isArray(p.notes)
    && p.notes.every((n) => typeof n?.path === 'string' && typeof n.mtimeMs === 'number' && typeof n.size === 'number' && typeof n.hashBefore === 'string' && typeof n.hashAfter === 'string' && Array.isArray(n.edits));
}

/** A run's folder, by an id that has been checked: nothing else ever names a folder here. */
function runDir(runId: string): string | null {
  return RUN_ID.test(runId) ? join(runsDir(), runId) : null;
}

/**
 * A vault-relative path from a plan, as a full path that is surely inside the vault: no `..`, no
 * dot-segment, no drive or leading slash, a `.md` file. Null otherwise.
 */
function inside(root: string, rel: string): string | null {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || !/\.md$/i.test(rel)) return null;
  const parts = rel.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) return null;
  const full = resolvePath(root, ...parts);
  const base = resolvePath(root);
  return full.toLowerCase().startsWith(`${base.toLowerCase()}${sep}`) ? full : null;
}

/** Where a note's original is kept for the undo. */
function snapshotPath(dir: string, rel: string): string {
  return join(dir, 'before', ...rel.split('/'));
}

/** Decode a note exactly: UTF-8 that re-encodes to the same bytes, a BOM kept as U+FEFF. Null when it is not. */
function decodeExact(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
  } catch {
    return null;
  }
}

/** For each note, whether it is or may be in the cloud only (never read, never written). Unsure is cloud. */
async function cloudOnly(fulls: readonly string[], stats: readonly Stats[], deps: LinkerDeps): Promise<boolean[]> {
  const out = stats.map(() => false);
  const unsure: number[] = [];
  stats.forEach((st, k) => {
    if (deps.unsure(st)) unsure.push(k);
  });
  if (!unsure.length) return out;
  const flags = await deps.cloud(unsure.map((k) => fulls[k]!));
  unsure.forEach((k, j) => {
    out[k] = !flags || flags[j] !== false;
  });
  return out;
}

function runIdFor(now: number): string {
  const d = new Date(now);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}-${randomBytes(3).toString('hex')}`;
}

/** Every run folder, newest first. */
async function runIds(): Promise<string[]> {
  try {
    const names = await fsp.readdir(runsDir());
    return names.filter((n) => RUN_ID.test(n)).sort().reverse();
  } catch {
    return [];
  }
}

interface RunRecord {
  runId: string;
  plan: PlanFile;
  started: boolean;
  applied: AppliedFile | null;
  undone: UndoneFile | null;
}

/** The runs of one vault that were applied (or began to be), newest first. */
async function appliedRuns(root: string): Promise<RunRecord[]> {
  const out: RunRecord[] = [];
  for (const runId of await runIds()) {
    const dir = join(runsDir(), runId);
    if (!(await exists(join(dir, 'started.json')))) continue;
    const plan = await readJson<PlanFile>(join(dir, 'plan.json'));
    if (!isPlanFile(plan) || vaultKey(plan.vault) !== vaultKey(root)) continue;
    out.push({ runId, plan, started: true, applied: await readJson<AppliedFile>(join(dir, 'applied.json')), undone: await readJson<UndoneFile>(join(dir, 'undone.json')) });
  }
  return out;
}

/** What earlier runs wrote that was not undone: links he later took out, and blocks he deleted, are not put back. */
function historyOf(runs: readonly RunRecord[]): LinkHistory {
  const history: LinkHistory = { links: new Map(), blocks: new Set(), caps: new Map() };
  const caps = history.caps!;
  for (const run of [...runs].reverse()) {
    const restored = new Set((run.undone?.restored ?? []).map((p) => p.toLowerCase()));
    for (const note of run.applied?.written ?? []) {
      const key = note.path.toLowerCase();
      if (restored.has(key)) continue;
      if (note.inlineTargets.length) {
        const set = history.links.get(key) ?? new Set<string>();
        for (const t of note.inlineTargets) set.add(t.toLowerCase());
        history.links.set(key, set);
      }
      if (note.blockAction === 'add' || note.blockAction === 'replace') history.blocks.add(key);
      else if (note.blockAction === 'remove') history.blocks.delete(key);
      // The cap the block now in the note was made with: a cap within one of it keeps it (no churn).
      if (note.blockAction === 'remove') caps.delete(key);
      else if (note.blockAction !== 'none' && typeof note.cap === 'number' && Number.isFinite(note.cap)) caps.set(key, note.cap);
    }
  }
  return history;
}

/** What a run of ours last left in a note: its bytes' hash, the time and size they got, and his last edit before. */
interface OwnWrite {
  hash: string;
  mtimeMs: number | null;
  size: number | null;
  editedMs: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Per note (lowercased path), the last bytes SkynetOS wrote into it: an apply's new text, or an
 * undo's original. A note still holding them was not edited by him since, so its modified time is
 * ours, and his last edit is the one from before (carried from run to run). Never his recency.
 */
function ownWrites(runs: readonly RunRecord[]): Map<string, OwnWrite> {
  const out = new Map<string, OwnWrite>();
  for (const run of [...runs].reverse()) {
    const planned = new Map(run.plan.notes.map((p) => [p.path.toLowerCase(), p]));
    const before = (key: string): number | null => {
      const p = planned.get(key);
      return p ? (num(p.editedMs) ?? p.mtimeMs) : null;
    };
    for (const w of run.applied?.written ?? []) {
      const key = w.path.toLowerCase();
      const editedMs = num(w.editedMs) ?? before(key);
      if (editedMs === null || typeof w.hashAfter !== 'string') continue;
      out.set(key, { hash: w.hashAfter, mtimeMs: num(w.mtimeAfter), size: num(w.sizeAfter), editedMs });
    }
    const undone = run.undone;
    for (const path of undone?.restored ?? []) {
      const key = path.toLowerCase();
      const p = planned.get(key);
      const editedMs = before(key);
      if (!p || editedMs === null) continue;
      // Found already back, not written back by us: whoever put it back, the time is not ours.
      if (undone?.stamps && !(path in undone.stamps)) {
        out.delete(key);
        continue;
      }
      out.set(key, { hash: p.hashBefore, mtimeMs: num(undone?.stamps?.[path]), size: p.size, editedMs });
    }
  }
  return out;
}

/**
 * His last edit of a note: its modified time, unless the note still holds what a run of ours left
 * (by hash; by time and size when it was not read, as a note gone cloud-only is not).
 */
function editedAt(own: OwnWrite | undefined, st: Stats, bytes: Buffer | null): number {
  if (!own) return st.mtimeMs;
  if (bytes) return sha256(bytes) === own.hash ? own.editedMs : st.mtimeMs;
  return own.mtimeMs !== null && st.mtimeMs === own.mtimeMs && (own.size === null || st.size === own.size) ? own.editedMs : st.mtimeMs;
}

/**
 * OneDrive conflict copies of the notes a run wrote, made since it began: `Note-<PC name>.md`,
 * `Note (2).md`, `Note - Copy.md` beside the note. Reported, never touched.
 */
async function conflictCopies(root: string, written: readonly string[], since: number): Promise<string[]> {
  const byFolder = new Map<string, string[]>();
  for (const rel of written) {
    const at = rel.lastIndexOf('/');
    const folder = at < 0 ? '' : rel.slice(0, at);
    const list = byFolder.get(folder) ?? [];
    list.push(rel.slice(at + 1).replace(/\.md$/i, ''));
    byFolder.set(folder, list);
  }
  const found: string[] = [];
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [folder, bases] of byFolder) {
    let names: string[];
    try {
      names = await fsp.readdir(folder ? join(root, ...folder.split('/')) : root);
    } catch {
      continue;
    }
    const patterns = bases.map((b) => new RegExp(`^${escape(b)}(?:-[^/\\\\]+| \\(\\d+\\)| - Copy(?: \\(\\d+\\))?)\\.md$`, 'i'));
    for (const name of names) {
      if (!patterns.some((re) => re.test(name))) continue;
      const rel = folder ? `${folder}/${name}` : name;
      if (written.some((w) => w.toLowerCase() === rel.toLowerCase())) continue;
      const st = await fsp.stat(join(root, ...rel.split('/'))).catch(() => null);
      if (st && Math.max(st.birthtimeMs || 0, st.mtimeMs) >= since - 2_000) found.push(rel);
    }
  }
  return found.sort();
}

async function lastRunInfo(root: string, runs: readonly RunRecord[]): Promise<LinkRunInfo | null> {
  const run = runs[0];
  if (!run) return null;
  const written = run.applied?.written.map((w) => w.path) ?? [];
  const restored = run.undone?.restored.length ?? 0;
  return {
    runId: run.runId,
    appliedAt: run.applied?.appliedAt ?? new Date(run.plan.createdMs).toISOString(),
    written: written.length,
    restored,
    undone: written.length > 0 && restored >= written.length,
    conflicts: await conflictCopies(root, written, run.applied?.startedMs ?? run.plan.createdMs)
  };
}

/** Old previews never applied: only the newest few are kept. Only folders holding nothing but plan.json are removed. */
async function prunePlans(): Promise<void> {
  let kept = 0;
  for (const runId of await runIds()) {
    const dir = join(runsDir(), runId);
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    if (names.length !== 1 || names[0] !== 'plan.json') continue;
    if (++kept <= KEEP_UNAPPLIED_PLANS) continue;
    await fsp.unlink(join(dir, 'plan.json')).catch(() => undefined);
    await fsp.rmdir(dir).catch(() => undefined);
  }
}

/* ────────────────────────── plan ────────────────────────── */

const busy = new Set<string>();

async function exclusive<T extends { ok: boolean }>(root: string, work: () => Promise<T>, refused: () => T): Promise<T> {
  const key = vaultKey(root);
  if (busy.has(key)) return refused();
  busy.add(key);
  try {
    return await work();
  } finally {
    busy.delete(key);
  }
}

/** The dry run: what would be written, and why each note would not. Writes nothing in the vault. */
export async function planVault(rootIn: string, deps: Partial<LinkerDeps> = {}): Promise<VaultLinksPlanResult> {
  const root = slashed(rootIn);
  return exclusive(root, () => planNow(root, { ...defaultDeps(), ...deps }), () => ({ ok: false, error: 'THE LINKER IS ALREADY WORKING ON THIS VAULT' }));
}

async function planNow(root: string, deps: LinkerDeps): Promise<VaultLinksPlanResult> {
  const started = deps.now();
  let listing: Awaited<ReturnType<typeof listVaultFiles>>;
  try {
    listing = await listVaultFiles(root);
  } catch (err) {
    return { ok: false, error: `COULD NOT READ THE VAULT — ${(err as Error).message}` };
  }
  if (listing.truncated) return { ok: false, error: `THE VAULT HAS MORE THAN ${MAX_NOTES} NOTES: THE LINKER STOPS THERE` };

  const runs = await appliedRuns(root);
  const own = ownWrites(runs);
  // How much he uses each note. Counting may not have begun, or the file be unreadable: then nothing is counted.
  let counts: Record<string, FileAccess> = {};
  try {
    counts = deps.access(root) ?? {};
  } catch {
    counts = {};
  }
  const nonNegative = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  /** A note's visits, and when he last touched it: his last edit (never ours), or his last visit when later. */
  const usage = (rel: string, edited: number | null): Pick<LinkNoteInput, 'opens' | 'reads' | 'touchedMs' | 'touchedBy'> => {
    const seen = Object.prototype.hasOwnProperty.call(counts, accessKey(rel)) ? counts[accessKey(rel)] : undefined;
    const lastRaw = seen && typeof seen.last === 'string' ? Date.parse(seen.last) : Number.NaN;
    const last = Number.isFinite(lastRaw) ? Math.min(lastRaw, deps.now()) : null;
    const editedMs = edited ?? 0;
    const byVisit = last !== null && last > editedMs;
    return { opens: nonNegative(seen?.opens), reads: nonNegative(seen?.reads), touchedMs: byVisit ? last : editedMs, touchedBy: byVisit ? 'visit' : 'edit' };
  };

  const inputs: LinkNoteInput[] = [];
  const known = new Map<string, { st: Stats; bytes: Buffer; text: string; editedMs: number }>();
  let total = 0;
  for (let i = 0; i < listing.notes.length; i += BATCH) {
    const rels = listing.notes.slice(i, i + BATCH);
    const fulls = rels.map((rel) => join(root, ...rel.split('/')));
    const stats = await Promise.all(fulls.map((f) => fsp.lstat(f).catch(() => null)));
    const present = stats.map((st) => st !== null && st.isFile());
    const cloud = await cloudOnly(fulls.filter((_, k) => present[k]), stats.filter((st, k): st is Stats => present[k]! && st !== null), deps);
    let c = 0;
    for (let k = 0; k < rels.length; k++) {
      const rel = rels[k]!;
      const st = stats[k];
      if (!present[k] || !st) {
        inputs.push({ path: rel, text: null, writable: false, why: 'could not be read', ...usage(rel, null) });
        continue;
      }
      const unread = (why: string): void => {
        inputs.push({ path: rel, text: null, writable: false, why, ...usage(rel, editedAt(own.get(rel.toLowerCase()), st, null)) });
      };
      if (cloud[c++]) { unread('in the cloud'); continue; }
      if (st.size > MAX_NOTE_BYTES) { unread('too large'); continue; }
      if (total + st.size > MAX_TOTAL_BYTES) { unread('not read: the vault is too large'); continue; }
      let bytes: Buffer;
      try {
        bytes = await fsp.readFile(fulls[k]!);
      } catch {
        unread('could not be read');
        continue;
      }
      total += bytes.length;
      const editedMs = editedAt(own.get(rel.toLowerCase()), st, bytes);
      const text = decodeExact(bytes);
      if (text === null) {
        inputs.push({ path: rel, text: null, writable: false, why: 'not UTF-8', ...usage(rel, editedMs) });
        continue;
      }
      known.set(rel, { st, bytes, text, editedMs });
      const use = usage(rel, editedMs);
      // Recent is HIS edit: a note still exactly as a run of ours left it is not being worked on.
      if (deps.now() - editedMs < RECENT_MS) inputs.push({ path: rel, text, writable: false, why: 'edited in the last 10 minutes', ...use });
      else if ((st.mode & 0o200) === 0) inputs.push({ path: rel, text, writable: false, why: 'read-only', ...use });
      else inputs.push({ path: rel, text, writable: true, ...use });
    }
    await yieldNow();
  }

  const linker = new VaultLinker(inputs, listing.others, {}, historyOf(runs), deps.machines);
  while (!linker.step(40)) await yieldNow();
  const plans = linker.plans();

  const planned: PlannedNote[] = [];
  for (const plan of plans) {
    if (plan.skipped || !plan.edits.length) continue;
    const got = known.get(plan.path)!;
    const after = Buffer.from(applyEdits(got.text, plan.edits), 'utf8');
    planned.push({
      path: plan.path,
      mtimeMs: got.st.mtimeMs,
      size: got.st.size,
      hashBefore: sha256(got.bytes),
      hashAfter: sha256(after),
      edits: plan.edits,
      inlineTargets: plan.inline.map((l) => l.target),
      blockAction: plan.blockAction,
      editedMs: got.editedMs,
      cap: plan.cap
    });
  }

  const createdMs = deps.now();
  const runId = runIdFor(createdMs);
  const file: PlanFile = { version: 1, runId, vault: root, createdAt: new Date(createdMs).toISOString(), createdMs, notes: planned };
  try {
    await fsp.mkdir(join(runsDir(), runId), { recursive: true });
    await writeJson(join(runsDir(), runId, 'plan.json'), file);
    await prunePlans();
  } catch (err) {
    return { ok: false, error: `COULD NOT KEEP THE PLAN — ${(err as Error).message}` };
  }

  const totals = summarisePlans(plans);
  const result: VaultLinksPlan = {
    runId,
    vault: root,
    name: nameOf(root),
    createdAt: file.createdAt,
    totals: { ...totals, ms: Math.round(deps.now() - started) },
    notes: plans.filter((p) => !p.skipped && p.edits.length > 0).slice(0, PREVIEW_NOTES).map(previewOf),
    lastRun: await lastRunInfo(root, runs)
  };
  return { ok: true, plan: result };
}

/* ────────────────────────── apply ────────────────────────── */

/** A plan of this vault, by its id, with how many notes it would write. */
async function planOf(root: string, runId: unknown): Promise<{ dir: string; plan: PlanFile } | string> {
  if (typeof runId !== 'string') return 'NOT A RUN';
  const dir = runDir(runId);
  if (!dir) return 'NOT A RUN';
  const plan = await readJson<unknown>(join(dir, 'plan.json'));
  if (!isPlanFile(plan)) return 'THAT PREVIEW IS GONE: LINK NOTES AGAIN';
  if (vaultKey(plan.vault) !== vaultKey(root)) return 'THAT PREVIEW IS OF ANOTHER VAULT';
  return { dir, plan };
}

/** Write the run's links into the notes that are still exactly as previewed. No question asked here: the channel asks. */
export async function applyRun(rootIn: string, runId: string, deps: Partial<LinkerDeps> = {}): Promise<VaultLinksApplyResult> {
  const root = slashed(rootIn);
  return exclusive(root, () => applyNow(root, runId, { ...defaultDeps(), ...deps }), () => ({ ok: false, error: 'THE LINKER IS ALREADY WORKING ON THIS VAULT' }));
}

async function applyNow(root: string, runId: string, deps: LinkerDeps): Promise<VaultLinksApplyResult> {
  const found = await planOf(root, runId);
  if (typeof found === 'string') return { ok: false, error: found };
  const { dir, plan } = found;
  if (deps.now() - plan.createdMs > PLAN_MAX_AGE_MS) return { ok: false, error: 'THAT PREVIEW IS OVER TWO HOURS OLD: LINK NOTES AGAIN' };
  if (!plan.notes.length) return { ok: false, error: 'NOTHING TO WRITE' };
  const running = await deps.obsidianRunning();
  if (running === null) return { ok: false, error: 'COULD NOT TELL WHETHER OBSIDIAN IS OPEN ON THIS PC: NOTHING WRITTEN' };
  if (running) return { ok: false, error: 'OBSIDIAN IS OPEN ON THIS PC: CLOSE IT, THEN APPLY' };

  const startedMs = deps.now();
  try {
    // Exclusive: a run is applied once, even if APPLY is pressed twice.
    await fsp.writeFile(join(dir, 'started.json'), JSON.stringify({ startedMs }), { flag: 'wx' });
  } catch {
    return { ok: false, error: 'THAT PREVIEW WAS ALREADY APPLIED: LINK NOTES AGAIN' };
  }

  const written: WrittenNote[] = [];
  const skipped: LinkSkip[] = [];
  const skip = (path: string, reason: string): void => {
    skipped.push({ path, reason });
  };
  const record = async (conflicts: string[]): Promise<void> => {
    const applied: AppliedFile = { version: 1, runId, vault: root, startedMs, appliedAt: new Date(deps.now()).toISOString(), written, skipped, conflicts };
    await writeJson(join(dir, 'applied.json'), applied);
  };

  try {
    for (let i = 0; i < plan.notes.length; i += BATCH) {
      const batch = plan.notes.slice(i, i + BATCH);
      const ready: { note: PlannedNote; full: string; tmp: string; before: Buffer }[] = [];
      const fulls = batch.map((n) => inside(root, n.path));
      const stats = await Promise.all(fulls.map((f) => (f ? fsp.lstat(f).catch(() => null) : Promise.resolve(null))));
      const here = batch.map((_, k) => !!fulls[k] && !!stats[k] && stats[k]!.isFile());
      const cloud = await cloudOnly(fulls.filter((_, k) => here[k]) as string[], stats.filter((_, k) => here[k]) as Stats[], deps);
      let c = 0;
      for (let k = 0; k < batch.length; k++) {
        const note = batch[k]!;
        const full = fulls[k];
        const st = stats[k];
        if (!full) { skip(note.path, 'not inside the vault'); continue; }
        if (!here[k] || !st) { skip(note.path, 'no longer there'); continue; }
        if (cloud[c++]) { skip(note.path, 'in the cloud'); continue; }
        if (st.mtimeMs !== note.mtimeMs || st.size !== note.size) { skip(note.path, 'changed since the preview'); continue; }
        // His last edit of exactly these bytes (the hash is checked below): a time a run of ours left is not one.
        const editedMs = num(note.editedMs) ?? st.mtimeMs;
        if (deps.now() - editedMs < RECENT_MS) { skip(note.path, 'edited in the last 10 minutes'); continue; }
        let bytes: Buffer;
        try {
          bytes = await fsp.readFile(full);
        } catch {
          skip(note.path, 'could not be read');
          continue;
        }
        if (sha256(bytes) !== note.hashBefore) { skip(note.path, 'changed since the preview'); continue; }
        const text = decodeExact(bytes);
        let after: Buffer;
        try {
          if (text === null) throw new Error('not UTF-8');
          after = Buffer.from(applyEdits(text, note.edits), 'utf8');
        } catch {
          skip(note.path, 'changed since the preview');
          continue;
        }
        if (sha256(after) !== note.hashAfter) { skip(note.path, 'changed since the preview'); continue; }

        // The original, kept and read back, before anything is written.
        const keep = snapshotPath(dir, note.path);
        try {
          await fsp.mkdir(join(keep, '..'), { recursive: true });
          await fsp.writeFile(keep, bytes, { flag: 'wx' });
          if (sha256(await fsp.readFile(keep)) !== note.hashBefore) throw new Error('the copy differs');
        } catch {
          skip(note.path, 'could not keep the original: not written');
          continue;
        }

        const at = full.lastIndexOf(sep);
        const tmp = `${full.slice(0, at + 1)}.${full.slice(at + 1)}.skynet-${runId}.tmp`;
        try {
          await fsp.writeFile(tmp, after, { flag: 'wx' });
        } catch {
          await fsp.rm(tmp, { force: true }).catch(() => undefined);
          skip(note.path, 'could not write beside it');
          continue;
        }
        ready.push({ note, full, tmp, before: bytes });
      }

      // A last look just before: still the planned size and time.
      const still: typeof ready = [];
      for (const r of ready) {
        const st = await fsp.lstat(r.full).catch(() => null);
        if (st && st.isFile() && st.mtimeMs === r.note.mtimeMs && st.size === r.note.size) still.push(r);
        else {
          await fsp.rm(r.tmp, { force: true }).catch(() => undefined);
          skip(r.note.path, 'changed since the preview');
        }
      }
      const answers = await deps.replace(still.map((r) => ({ tmp: r.tmp, dest: r.full })));
      for (let k = 0; k < still.length; k++) {
        const r = still[k]!;
        const now = await settle(r.full, r.tmp, r.before);
        const hash = now ? sha256(now) : null;
        if (hash === r.note.hashAfter) {
          // The time and size our write left: so a later run knows the note's modified time is ours, not his.
          const after = await fsp.lstat(r.full).catch(() => null);
          written.push({
            path: r.note.path,
            hashBefore: r.note.hashBefore,
            hashAfter: r.note.hashAfter,
            inlineTargets: r.note.inlineTargets ?? [],
            blockAction: r.note.blockAction ?? 'none',
            ...(after ? { mtimeAfter: after.mtimeMs, sizeAfter: after.size } : {}),
            editedMs: num(r.note.editedMs) ?? r.note.mtimeMs,
            ...(num(r.note.cap) !== null ? { cap: r.note.cap } : {})
          });
        } else if (hash === r.note.hashBefore) skip(r.note.path, `could not write: ${answers[k] ?? 'unknown'}`);
        else skip(r.note.path, 'changed while it was written: see the kept original');
      }
      await yieldNow();
    }
  } finally {
    await record([]).catch((err: Error) => console.warn('[vault-links] could not record the run:', err.message));
  }

  const conflicts = written.length ? await conflictCopies(root, written.map((w) => w.path), startedMs) : [];
  if (conflicts.length) await record(conflicts).catch(() => undefined);
  invalidateVaultGraph(root);
  return { ok: true, runId, written: written.length, skipped, conflicts, cancelled: false };
}

/* ────────────────────────── undo ────────────────────────── */

/** Put back each note the run wrote that is still exactly what it wrote. No question asked here: the channel asks. */
export async function undoRun(rootIn: string, runId: string | null = null, deps: Partial<LinkerDeps> = {}): Promise<VaultLinksUndoResult> {
  const root = slashed(rootIn);
  return exclusive(root, () => undoNow(root, runId, { ...defaultDeps(), ...deps }), () => ({ ok: false, error: 'THE LINKER IS ALREADY WORKING ON THIS VAULT' }));
}

async function undoNow(root: string, runIdIn: string | null, deps: LinkerDeps): Promise<VaultLinksUndoResult> {
  const runs = await appliedRuns(root);
  const run = runIdIn === null ? runs[0] : runs.find((r) => r.runId === runIdIn);
  if (!run) return { ok: false, error: runIdIn === null ? 'NO RUN OF THIS VAULT TO UNDO' : 'THAT RUN WAS NEVER APPLIED TO THIS VAULT' };
  const running = await deps.obsidianRunning();
  if (running === null) return { ok: false, error: 'COULD NOT TELL WHETHER OBSIDIAN IS OPEN ON THIS PC: NOTHING RESTORED' };
  if (running) return { ok: false, error: 'OBSIDIAN IS OPEN ON THIS PC: CLOSE IT, THEN UNDO' };

  const dir = join(runsDir(), run.runId);
  const restored = new Set(run.undone?.restored ?? []);
  // The times our undo's writes got, over every undo of this run: they are not his edits.
  const stamps: Record<string, number> = { ...(run.undone?.stamps ?? {}) };
  let restoredNow = 0;
  let already = 0;
  const left: LinkSkip[] = [];

  // Every note of the plan whose original was kept: written by the run (or about to be, when it stopped).
  const candidates: { note: PlannedNote; full: string; keep: string }[] = [];
  for (const note of run.plan.notes) {
    const full = inside(root, note.path);
    const keep = snapshotPath(dir, note.path);
    if (!full || !(await exists(keep))) continue;
    candidates.push({ note, full, keep });
  }

  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH);
    const stats = await Promise.all(batch.map((b) => fsp.lstat(b.full).catch(() => null)));
    const here = batch.map((_, k) => !!stats[k] && stats[k]!.isFile());
    const cloud = await cloudOnly(batch.filter((_, k) => here[k]).map((b) => b.full), stats.filter((_, k) => here[k]) as Stats[], deps);
    const ready: { b: (typeof batch)[number]; tmp: string; original: Buffer }[] = [];
    let c = 0;
    for (let k = 0; k < batch.length; k++) {
      const b = batch[k]!;
      if (!here[k]) { left.push({ path: b.note.path, reason: 'no longer there' }); continue; }
      if (cloud[c++]) { left.push({ path: b.note.path, reason: 'in the cloud: make it available on this PC, then undo again' }); continue; }
      const original = await fsp.readFile(b.keep).catch(() => null);
      if (!original || sha256(original) !== b.note.hashBefore) { left.push({ path: b.note.path, reason: 'the kept original is damaged: left as it is' }); continue; }
      const now = await fsp.readFile(b.full).catch(() => null);
      const hash = now ? sha256(now) : null;
      if (hash === b.note.hashBefore) {
        already++;
        restored.add(b.note.path);
        continue;
      }
      if (hash !== b.note.hashAfter) { left.push({ path: b.note.path, reason: 'edited since the run: left as it is' }); continue; }
      const at = b.full.lastIndexOf(sep);
      const tmp = `${b.full.slice(0, at + 1)}.${b.full.slice(at + 1)}.skynet-undo-${run.runId}.tmp`;
      try {
        await fsp.writeFile(tmp, original, { flag: 'wx' });
      } catch {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        left.push({ path: b.note.path, reason: 'could not write beside it' });
        continue;
      }
      ready.push({ b, tmp, original });
    }
    const answers = await deps.replace(ready.map((r) => ({ tmp: r.tmp, dest: r.b.full })));
    for (let k = 0; k < ready.length; k++) {
      const r = ready[k]!;
      const now = await settle(r.b.full, r.tmp, r.original);
      if (now && sha256(now) === r.b.note.hashBefore) {
        restoredNow++;
        restored.add(r.b.note.path);
        const st = await fsp.lstat(r.b.full).catch(() => null);
        if (st) stamps[r.b.note.path] = st.mtimeMs;
      } else left.push({ path: r.b.note.path, reason: `could not restore: ${answers[k] ?? 'it changed meanwhile'}` });
    }
    await yieldNow();
  }

  const undone: UndoneFile = { version: 1, restored: [...restored].sort(), lastAt: new Date(deps.now()).toISOString(), stamps };
  await writeJson(join(dir, 'undone.json'), undone).catch((err: Error) => console.warn('[vault-links] could not record the undo:', err.message));
  const written = run.applied?.written.map((w) => w.path) ?? candidates.map((c) => c.note.path);
  const conflicts = await conflictCopies(root, written, run.applied?.startedMs ?? run.plan.createdMs);
  invalidateVaultGraph(root);
  return { ok: true, runId: run.runId, restored: restoredNow, already, left, conflicts, cancelled: false };
}

/* ────────────────────────── the channels ────────────────────────── */

const NOT_A_VAULT = "THIS AGENT'S FOLDER IS NOT IN AN OBSIDIAN VAULT";

function rootOf(cwd: string | null | undefined): string | null {
  if (typeof cwd !== 'string' || !cwd.trim()) return null;
  try {
    const root = findVaultRoot(cwd);
    return root ? slashed(root) : null;
  } catch {
    return null;
  }
}

/** `console:vaultLinksPlan`: the preview for the vault an agent's folder is in. */
export async function vaultLinksPlanFor(cwd: string | null | undefined): Promise<VaultLinksPlanResult> {
  const root = rootOf(cwd);
  if (!root) return { ok: false, error: NOT_A_VAULT };
  return planVault(root);
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** `console:vaultLinksApply`: asks him in the themed window, then writes the previewed run. */
export async function vaultLinksApplyFor(cwd: string | null | undefined, runId: unknown): Promise<VaultLinksApplyResult> {
  const root = rootOf(cwd);
  if (!root) return { ok: false, error: NOT_A_VAULT };
  const found = await planOf(root, runId);
  if (typeof found === 'string') return { ok: false, error: found };
  const { plan } = found;
  if (!plan.notes.length) return { ok: false, error: 'NOTHING TO WRITE' };
  refuseDialogWhenRemote('Writing links into an Obsidian vault');
  let inline = 0;
  for (const n of plan.notes) inline += n.inlineTargets?.length ?? 0;
  const blocks = plan.notes.filter((n) => n.blockAction === 'add' || n.blockAction === 'replace').length;
  const { response } = await confirmThemed(null, {
    title: 'Link notes',
    message: `Write links into ${plural(plan.notes.length, 'note')} in ${nameOf(root)}? An undo is kept.`,
    detail: [
      `${plural(inline, 'link')} in the text, and a related-topics block at the end of ${plural(blocks, 'note')}.`,
      'Each note is written only if it is still exactly as previewed, and not edited in the last 10 minutes.',
      'Notes kept only in the cloud are not touched. The originals are kept in SkynetOS\'s own folder for UNDO LAST RUN.'
    ].join('\n'),
    buttons: ['Write links', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    kind: 'info'
  });
  if (response !== 0) return { ok: true, runId: plan.runId, written: 0, skipped: [], conflicts: [], cancelled: true };
  return applyRun(root, plan.runId);
}

/** `console:vaultLinksUndo`: asks, then puts back the last run of the vault an agent's folder is in. */
export async function vaultLinksUndoFor(cwd: string | null | undefined): Promise<VaultLinksUndoResult> {
  const root = rootOf(cwd);
  if (!root) return { ok: false, error: NOT_A_VAULT };
  const run = (await appliedRuns(root))[0];
  if (!run) return { ok: false, error: 'NO RUN OF THIS VAULT TO UNDO' };
  const restored = new Set(run.undone?.restored ?? []);
  const toRestore = (run.applied?.written ?? []).filter((w) => !restored.has(w.path)).length;
  if (run.applied && toRestore === 0) return { ok: false, error: 'THE LAST RUN IS ALREADY UNDONE' };
  refuseDialogWhenRemote('Restoring notes in an Obsidian vault');
  const when = run.applied?.appliedAt ? new Date(run.applied.appliedAt).toLocaleString() : 'the last run';
  const { response } = await confirmThemed(null, {
    title: 'Undo linking',
    message: `Put back ${plural(toRestore || run.plan.notes.length, 'note')} in ${nameOf(root)} as they were before the run of ${when}?`,
    detail: 'Only a note that is still exactly what the run wrote is put back. A note edited since is left as it is, and named.',
    buttons: ['Put back', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    kind: 'info'
  });
  if (response !== 0) return { ok: true, runId: run.runId, restored: 0, already: 0, left: [], conflicts: [], cancelled: true };
  return undoRun(root, run.runId);
}
