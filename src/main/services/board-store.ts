import { isPrinted } from '@shared/types.js';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { noteOwnWrite } from './own-writes.js';
import { join, resolve, relative, isAbsolute, dirname } from 'node:path';
import { app } from 'electron';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { footprintOf, type Board, type BoardNode } from '@shared/types.js';
import type { BoardLoad } from '@shared/ipc.js';
import { homeRoot, programRoot } from './home.js';
import { bootMark, scheduleBootReport } from './boot-timing.js';

/**
 * Reads, validates and writes board/*.board.json.
 *
 * The same JSON Schema that `npm run validate:board` uses runs here, in-process, on every load
 * AND on every write. That matters more on write: a command that would produce an invalid board
 * is rejected before anything touches the disk, so the board file on disk is never in a state
 * the app cannot load. "Data before pixels" only holds if the data is guaranteed good.
 */

let validator: ValidateFunction<Board> | null = null;

function schemaPath(): string {
  // The schema belongs to the PROGRAM: the validator must match the code that was built with it.
  return join(programRoot(), 'schema', 'board.schema.json');
}

/**
 * The compiled validator, recompiled whenever schema/board.schema.json changes on disk.
 *
 * It used to be compiled once and cached for the life of the process, which produced a genuinely
 * baffling failure: add a field to the schema while the app is open, add it to a board, and every
 * load reports "nodes 0 and 6 must not have additional properties" — against a schema that
 * declares the property perfectly well, as `npm run validate:board` would confirm from the same
 * file a second later. The only fix was to restart, and nothing said so.
 *
 * The schema is a file, it is editable, and this project's whole premise is that an agent may
 * edit files while the app is running. So the cache is keyed on its mtime and size.
 */
let validatorStamp = '';

function getValidator(): ValidateFunction<Board> {
  const file = schemaPath();
  let stamp = '';
  try {
    const stat = statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    // Unreadable: keep whatever is compiled rather than failing every board load over it.
    if (validator) return validator;
  }

  if (validator && stamp === validatorStamp) return validator;

  const schema = JSON.parse(readFileSync(file, 'utf8')) as object;
  const ajv = addFormats(new Ajv2020({ allErrors: true, strict: false }));
  validator = ajv.compile<Board>(schema);
  validatorStamp = stamp;
  if (stamp) console.log(`[board] compiled ${file}`);
  return validator;
}

export function boardRoot(): string {
  // The boards are DATA, and live in the home folder: the repo in dev, and in an install too on a
  // machine that has the repo. Never inside the install, where an update would overwrite them.
  // See packages/shared/home.ts.
  return join(homeRoot(), 'board');
}

function snapshotRoot(): string {
  return join(boardRoot(), '.snapshots');
}

/** boardId -> file path, rejecting anything that would escape board/. */
export function resolveBoardFile(boardId: string): string | null {
  if (!/^[a-z0-9_-]+$/.test(boardId)) return null;
  const root = boardRoot();
  const candidate = boardId === 'root'
    ? join(root, 'root.board.json')
    : join(root, boardId, 'room.board.json');

  const rel = relative(root, resolve(candidate));
  if (rel.startsWith('..') || isAbsolute(rel)) {
    console.warn(`[board] rejected traversing board id "${boardId}"`);
    return null;
  }
  return candidate;
}

/** Schema errors as a list of readable lines, in the board's voice. */
export function schemaProblems(board: unknown): string[] {
  const validate = getValidator();
  if (validate(board)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'is invalid'}`);
}

/**
 * Graph-level checks the schema cannot express: duplicate ids, footprint overlap, off-board
 * nodes, dangling edges. Mirrors tools/validate-board.mjs so the CLI and the app agree.
 */
export function graphProblems(board: Board): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const occupied = new Map<string, string>();

  for (const node of board.nodes) {
    if (ids.has(node.id)) problems.push(`duplicate node id "${node.id}"`);
    ids.add(node.id);

    /*
     * Printed kinds occupy no grid. A note is text, a zone is a bracket drawn AROUND components,
     * and a decor.image is scenery the board stands on — counting any of them as an obstacle
     * would make every board that uses one fail its own overlap check. Kept in step with the same
     * list in tools/validate-board.mjs and src/renderer/board/layout.ts.
     */
    if (isPrinted(node.kind)) continue;
    const { w, h } = footprintOf(node);
    if (node.pos.x + w > board.grid.width || node.pos.y + h > board.grid.height) {
      problems.push(`node "${node.id}" extends past the board edge`);
    }
    for (let y = node.pos.y; y < node.pos.y + h; y++) {
      for (let x = node.pos.x; x < node.pos.x + w; x++) {
        const key = `${x},${y}`;
        const other = occupied.get(key);
        if (other) problems.push(`node "${node.id}" overlaps "${other}" at ${key}`);
        else occupied.set(key, node.id);
      }
    }
  }

  for (const edge of board.edges) {
    if (!ids.has(edge.from)) problems.push(`trace "${edge.id}" starts at unknown node "${edge.from}"`);
    if (!ids.has(edge.to)) problems.push(`trace "${edge.id}" ends at unknown node "${edge.to}"`);
  }

  for (const node of board.nodes) {
    for (const field of ['path', 'cwd', 'localPath', 'boardFile'] as const) {
      const value = node[field];
      if (typeof value === 'string' && value.includes('..')) {
        problems.push(`node "${node.id}" ${field} contains ".." — path traversal is not allowed`);
      }
    }
  }

  return [...new Set(problems)];
}

export function validateBoard(board: unknown): string[] {
  const schema = schemaProblems(board);
  if (schema.length) return schema;
  return graphProblems(board as Board);
}

let firstLoadMarked = false;

export function loadBoard(boardId: string): BoardLoad {
  if (!firstLoadMarked) {
    // The renderer is alive and asking for its first board: the boot's last milestone before paint.
    firstLoadMarked = true;
    bootMark('board-load-first');
    scheduleBootReport();
  }
  const file = resolveBoardFile(boardId);
  if (!file) return { ok: false, file: boardId, error: `ILLEGAL BOARD ID — "${boardId}"` };
  if (!existsSync(file)) return { ok: false, file, error: `BOARD FILE NOT FOUND — ${file}` };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { ok: false, file, error: `MALFORMED BOARD JSON — ${(err as Error).message}` };
  }

  const problems = validateBoard(parsed);
  if (problems.length) {
    return {
      ok: false,
      file,
      error: `BOARD FAILS SCHEMA (${problems.length} problem${problems.length === 1 ? '' : 's'})`,
      problems
    };
  }
  return { ok: true, board: parsed as Board, file };
}

/**
 * Load a board by its FILE path, as a `drive.room` node names it.
 *
 * The board's own `id` field is the authority for what room you have arrived in — deriving it
 * from the path would break the moment a room file is named anything but `<id>/room.board.json`,
 * and the schema does not require that.
 */
export function loadBoardByFile(boardFile: string): BoardLoad {
  const root = boardRoot();
  const candidate = resolve(root, boardFile);
  const rel = relative(root, candidate);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, file: boardFile, error: `BOARD FILE ESCAPES board/ — ${boardFile}` };
  }
  if (!existsSync(candidate)) {
    return { ok: false, file: candidate, error: `BOARD FILE NOT FOUND — ${candidate}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(candidate, 'utf8'));
  } catch (err) {
    return { ok: false, file: candidate, error: `MALFORMED BOARD JSON — ${(err as Error).message}` };
  }
  const problems = validateBoard(parsed);
  if (problems.length) {
    return {
      ok: false,
      file: candidate,
      error: `BOARD FAILS SCHEMA (${problems.length} problem${problems.length === 1 ? '' : 's'})`,
      problems
    };
  }
  return { ok: true, board: parsed as Board, file: candidate };
}

export function listBoards(): string[] {
  const root = boardRoot();
  if (!existsSync(root)) return [];
  const ids: string[] = [];
  if (existsSync(join(root, 'root.board.json'))) ids.push('root');
  for (const entry of readdirSync(root)) {
    if (entry === '.snapshots') continue;
    const dir = join(root, entry);
    if (statSync(dir).isDirectory() && existsSync(join(dir, 'room.board.json'))) ids.push(entry);
  }
  return ids;
}

/**
 * Copy every board file into board/.snapshots/<timestamp>-<label>/ before a mutation.
 *
 * docs/07 §Recovery: auto-snapshot before every agent mutation, retained 30 days. Doing it for
 * user mutations too costs a few kilobytes and means Ctrl+Z is not the only way back.
 */
export function snapshot(label: string): string | null {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeLabel = label.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'edit';
    const dir = join(snapshotRoot(), `${stamp}-${safeLabel}`);
    // This program's own write, whole folder (services/own-writes.ts): never his edit, never an agent's.
    noteOwnWrite(dir);
    mkdirSync(dir, { recursive: true });
    for (const id of listBoards()) {
      const src = resolveBoardFile(id);
      if (!src || !existsSync(src)) continue;
      const dest = join(dir, id === 'root' ? 'root.board.json' : join(id, 'room.board.json'));
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(src, dest);
    }
    return dir;
  } catch (err) {
    console.error(`[board] snapshot failed: ${(err as Error).message}`);
    return null;
  }
}

/**
 * The same prune, a few directories per turn of the event loop (2026-09-26 audit).
 *
 * `board/.snapshots/` held 661 directories on this machine, and the synchronous walk cost 608 ms
 * on the main thread during the renderer's own load. Statting 32 entries, then yielding, keeps
 * every IPC reply and window event flowing; the result and the log line are the same.
 */
export function pruneSnapshotsAsync(retentionDays: number, batch = 32): Promise<number> {
  const root = snapshotRoot();
  if (!existsSync(root)) return Promise.resolve(0);
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let entries: string[];
  try { entries = readdirSync(root); } catch { return Promise.resolve(0); }
  let removed = 0;
  let index = 0;
  return new Promise((resolveDone) => {
    const step = (): void => {
      const end = Math.min(entries.length, index + batch);
      for (; index < end; index++) {
        const dir = join(root, entries[index]!);
        try {
          if (statSync(dir).mtimeMs < cutoff) { noteOwnWrite(dir); rmSync(dir, { recursive: true, force: true }); removed++; }
        } catch { /* a snapshot we cannot stat is left alone rather than guessed about */ }
      }
      if (index < entries.length) { setImmediate(step); return; }
      if (removed) console.log(`[board] pruned ${removed} snapshot(s) older than ${retentionDays} days`);
      resolveDone(removed);
    };
    setImmediate(step);
  });
}

export function pruneSnapshots(retentionDays: number): number {
  const root = snapshotRoot();
  if (!existsSync(root)) return 0;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const entry of readdirSync(root)) {
    const dir = join(root, entry);
    try {
      if (statSync(dir).mtimeMs < cutoff) { noteOwnWrite(dir); rmSync(dir, { recursive: true, force: true }); removed++; }
    } catch { /* a snapshot we cannot stat is left alone rather than guessed about */ }
  }
  if (removed) console.log(`[board] pruned ${removed} snapshot(s) older than ${retentionDays} days`);
  return removed;
}

/**
 * THE canonical serialisation of a board file. One definition, used by the writer and enforced
 * by `npm run validate:board`, which fails if a file on disk is not already in this form.
 *
 * Why it is *enforced* rather than merely produced: board files are git-tracked and every change,
 * mine or an agent's, is meant to be reviewed as a diff. If the form on disk differs from what
 * the writer emits, the FIRST edit to a file reformats all 150 lines of it and buries the one
 * line that actually changed. Making the repo's form and the writer's form identical means a
 * one-field edit stays a one-line diff, forever. This was caught by the smoke harness reporting
 * that an edit followed by an undo did not restore the file byte-for-byte.
 *
 * 2-space indent, LF, trailing newline. LF explicitly: .gitattributes normalises to LF, and
 * emitting CRLF here would leave every board file dirty after the next checkout.
 */
export function canonicalBoardJson(board: Board): string {
  return JSON.stringify(board, null, 2).replace(/\r\n/g, '\n') + '\n';
}

/**
 * Write a board, but only if it validates. Returns the problems instead of writing when it does
 * not, so a bad command cannot leave an unloadable file behind.
 */
export function writeBoard(board: Board): { ok: true; file: string } | { ok: false; problems: string[] } {
  const problems = validateBoard(board);
  if (problems.length) return { ok: false, problems };
  const file = resolveBoardFile(board.id);
  if (!file) return { ok: false, problems: [`ILLEGAL BOARD ID — "${board.id}"`] };
  // Main writes the board file, whoever asked for the edit: on the Workbench's map it is not "changed
  // on disk, no agent" (services/own-writes.ts). The command bus says when it was written for an agent.
  noteOwnWrite(file);
  writeFileSync(file, canonicalBoardJson(board), 'utf8');
  return { ok: true, file };
}

/** Deep clone via JSON — board data is plain JSON by definition, so this is exact. */
export function cloneBoard(board: Board): Board {
  return JSON.parse(JSON.stringify(board)) as Board;
}

export function findNode(board: Board, nodeId: string): BoardNode | undefined {
  return board.nodes.find((n) => n.id === nodeId);
}
