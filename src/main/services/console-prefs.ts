import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { app } from 'electron';
import {
  DEFAULT_AGENT_PREFS,
  EMPTY_PREFS,
  agentKey,
  loadoutOn,
  normaliseAgentPrefs,
  normaliseKit,
  normalisePrefs,
  type AgentPrefs,
  type ConsolePrefs,
  type LoadoutItem,
  type LoadoutView
} from '@shared/console.js';
import { programRoot } from './home.js';
import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BoardNode } from '@shared/types.js';
import { MAX_EXTRA_FOLDERS, type FolderChange, type FolderListing } from '@shared/console.js';
import { normaliseRoot, trustedRoots } from './settings.js';

/**
 * What William has chosen in the console, and the kit attached to every launch (docs/12).
 *
 * Two things, in one module because a launch needs both and neither may import the session
 * manager: the console's preferences (`userData/console-prefs.json`: the main agent, each agent's
 * model, effort and loadout switches, the group chats), and the loadout (`loadout/` in the
 * program's own folder: the kit list, the knowledge packs, the plugin, the survey of his repos).
 *
 * The preferences are per machine and never in the repo. The loadout is in the repo, reviewed like
 * code, because it is instructions every agent will follow.
 */

/* ───────────────────────────── preferences ───────────────────────────── */

let cached: ConsolePrefs | null = null;
const listeners = new Set<(prefs: ConsolePrefs) => void>();

function prefsFile(): string {
  return join(app.getPath('userData'), 'console-prefs.json');
}

export function consolePrefs(): ConsolePrefs {
  if (cached) return cached;
  try {
    cached = normalisePrefs(JSON.parse(readFileSync(prefsFile(), 'utf8')));
  } catch {
    // No file yet, or one that does not parse: start clean. The old file is left where it is.
    cached = { ...EMPTY_PREFS, agents: {}, groups: [] };
  }
  return cached;
}

export function onConsolePrefs(listener: (prefs: ConsolePrefs) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function writeConsolePrefs(next: ConsolePrefs): { ok: boolean; error?: string } {
  const clean = normalisePrefs(next);
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    // Written beside and renamed over: a crash mid-write must not leave half a file.
    const tmp = `${prefsFile()}.tmp`;
    writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', 'utf8');
    renameSync(tmp, prefsFile());
  } catch (err) {
    return { ok: false, error: `COULD NOT SAVE console-prefs.json — ${(err as Error).message}` };
  }
  cached = clean;
  for (const listener of listeners) listener(clean);
  return { ok: true };
}

export function agentPrefs(boardId: string, nodeId: string): AgentPrefs {
  return consolePrefs().agents[agentKey(boardId, nodeId)] ?? DEFAULT_AGENT_PREFS;
}

export function setAgentPrefs(boardId: string, nodeId: string, patch: unknown): { ok: boolean; error?: string; prefs: AgentPrefs } {
  const prefs = consolePrefs();
  const key = agentKey(boardId, nodeId);
  const before = prefs.agents[key] ?? DEFAULT_AGENT_PREFS;
  const p = (patch ?? {}) as Partial<AgentPrefs>;
  // The folders are set through `setAgentFolders`, which checks them against the disk; a choice
  // of model or kit must carry them over untouched.
  const merged = normaliseAgentPrefs({
    model: p.model ?? before.model,
    effort: p.effort ?? before.effort,
    loadout: { ...before.loadout, ...(p.loadout ?? {}) },
    cwd: before.cwd,
    addDirs: before.addDirs
  });
  const result = writeConsolePrefs({ ...prefs, agents: { ...prefs.agents, [key]: merged } });
  return { ...result, prefs: result.ok ? merged : before };
}

/* ───────────────────────────── this machine's folders ───────────────────────────── */

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

const slashes = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '');

/**
 * The node as THIS machine runs it: its working folder and extra folders as William set them here.
 *
 * The board is in git and shared by two machines. A repo that lives somewhere else on the laptop,
 * or is not cloned there at all, made the agent BROKEN with no way out but editing a board file
 * the desktop also reads (William, 2026-11-28: "hard blocking me from doing anything with said
 * agents"). So the folder is a per-machine fact, kept beside the model and effort, and laid over
 * the node for console launches and for the roster. The board is not touched.
 */
export function withMachineFolders(boardId: string, node: BoardNode): BoardNode {
  const prefs = agentPrefs(boardId, node.id);
  if (!prefs.cwd && !prefs.addDirs?.length) return node;
  return {
    ...node,
    ...(prefs.cwd ? { cwd: prefs.cwd } : {}),
    ...(prefs.addDirs?.length ? { addDirs: [...new Set([...(node.addDirs ?? []), ...prefs.addDirs])] } : {})
  };
}

/**
 * Set where an agent works on this machine. Every folder is checked against the disk first: a path
 * that is not a real directory here is refused in words, never saved (prime directive 1).
 */
export function setAgentFolders(boardId: string, nodeId: string, change: FolderChange): { ok: boolean; error?: string; prefs: AgentPrefs; added: string[] } {
  const all = consolePrefs();
  const key = agentKey(boardId, nodeId);
  const before = all.agents[key] ?? DEFAULT_AGENT_PREFS;
  const fail = (error: string) => ({ ok: false, error, prefs: before, added: [] as string[] });
  let cwd = before.cwd;
  if (change.cwd === null) cwd = undefined;
  else if (typeof change.cwd === 'string') {
    const wanted = slashes(change.cwd.trim());
    if (!isDir(wanted)) return fail(`NOT A FOLDER ON THIS MACHINE — ${wanted}`);
    cwd = wanted;
  }
  let addDirs = before.addDirs ?? [];
  if (Array.isArray(change.addDirs)) {
    const wanted = [...new Set(change.addDirs.map((d) => slashes(String(d).trim())).filter(Boolean))];
    if (wanted.length > MAX_EXTRA_FOLDERS) return fail(`AT MOST ${MAX_EXTRA_FOLDERS} EXTRA FOLDERS`);
    const missing = wanted.find((d) => !isDir(d));
    if (missing) return fail(`NOT A FOLDER ON THIS MACHINE — ${missing}`);
    addDirs = wanted;
  }
  const merged = normaliseAgentPrefs({ ...before, cwd, addDirs });
  const result = writeConsolePrefs({ ...all, agents: { ...all.agents, [key]: merged } });
  if (!result.ok) return fail(result.error ?? 'NOT SAVED');
  const had = new Set((before.addDirs ?? []).map((d) => d.toLowerCase()));
  return { ok: true, prefs: merged, added: (merged.addDirs ?? []).filter((d) => !had.has(d.toLowerCase())) };
}

/** True when a folder is under a dev root, the user profile or the data home: a start there asks nothing. */
export function underTrusted(path: string): boolean {
  const n = normaliseRoot(path);
  return trustedRoots().some((root) => n === root || n.startsWith(`${root}/`));
}

/**
 * One level of the folder picker. It lists folder NAMES under the trusted roots and nowhere else;
 * a path outside them can still be typed, and is checked when it is saved.
 */
export function browseFolders(path: unknown): FolderListing {
  const roots = [...new Set(trustedRoots())].filter(isDir);
  if (typeof path !== 'string' || !path.trim()) {
    return { path: null, parent: null, error: null, dirs: roots.map((r) => ({ name: r, path: r, git: existsSync(join(r, '.git')) })) };
  }
  const here = slashes(path.trim());
  if (!underTrusted(here)) return { path: here, parent: null, dirs: [], error: 'OUTSIDE YOUR DEV ROOTS — TYPE THE PATH INSTEAD' };
  if (!isDir(here)) return { path: here, parent: null, dirs: [], error: 'NOT A FOLDER ON THIS MACHINE' };
  let names: string[] = [];
  try { names = readdirSync(here); } catch (err) { return { path: here, parent: null, dirs: [], error: (err as Error).message.toUpperCase() }; }
  const dirs = names
    .filter((n) => !n.startsWith('.') && !n.startsWith('$') && n !== 'node_modules')
    .map((n) => ({ name: n, path: `${here}/${n}` }))
    .filter((d) => isDir(d.path))
    .map((d) => ({ ...d, git: existsSync(join(d.path, '.git')) }))
    .sort((x, y) => Number(y.git) - Number(x.git) || x.name.localeCompare(y.name))
    .slice(0, 300);
  const up = slashes(dirname(here));
  const atRoot = roots.some((r) => normaliseRoot(r) === normaliseRoot(here));
  return { path: here, parent: atRoot ? null : (underTrusted(up) ? up : null), dirs, error: null };
}

/* ───────────────────────────── the loadout ───────────────────────────── */

function loadoutRoot(): string {
  return join(programRoot(), 'loadout');
}

interface Survey { repos?: Record<string, { stacks?: unknown }> }

let kitCache: { at: number; items: LoadoutItem[]; survey: Survey; error: string | null } | null = null;

function readKit(): NonNullable<typeof kitCache> {
  // Re-read at most every 5 s: a kit edited on disk applies to the next launch without a restart.
  if (kitCache && Date.now() - kitCache.at < 5000) return kitCache;
  const root = loadoutRoot();
  let items: LoadoutItem[] = [];
  let survey: Survey = {};
  let error: string | null = null;
  try {
    items = normaliseKit(JSON.parse(readFileSync(join(root, 'kit.json'), 'utf8')));
  } catch (err) {
    error = existsSync(join(root, 'kit.json'))
      ? `loadout/kit.json DOES NOT PARSE — ${(err as Error).message}`
      : `NO KIT — ${join(root, 'kit.json').replace(/\\/g, '/')} IS MISSING`;
  }
  try { survey = JSON.parse(readFileSync(join(root, 'repos.json'), 'utf8')) as Survey; } catch { survey = {}; }
  kitCache = { at: Date.now(), items, survey, error };
  return kitCache;
}

/** The stacks the survey recorded for the repo this folder is. Empty when it was not surveyed. */
export function stacksFor(cwd: string | null): string[] {
  if (!cwd) return [];
  const folder = basename(cwd.replace(/\\/g, '/').replace(/\/+$/, ''));
  const entry = readKit().survey.repos?.[folder];
  return Array.isArray(entry?.stacks) ? entry.stacks.filter((s): s is string => typeof s === 'string') : [];
}

function present(item: LoadoutItem): boolean {
  try {
    const stat = statSync(join(loadoutRoot(), item.path));
    return item.kind === 'plugin' ? stat.isDirectory() : stat.isFile();
  } catch { return false; }
}

/** The kit as one agent sees it: every item, whether its files are on disk, and its repo's stacks. */
export function loadoutView(cwd: string | null): LoadoutView {
  const kit = readKit();
  return { items: kit.items.map((item) => ({ ...item, present: present(item) })), stacks: stacksFor(cwd), error: kit.error };
}

/**
 * The flags that attach this agent's kit to a launch.
 *
 * Knowledge packs are concatenated into ONE staged file and passed with
 * `--append-system-prompt-file`; a plugin folder goes in with `--plugin-dir`; an MCP config with
 * `--mcp-config`. An item whose files are missing is skipped and named in `skipped`, so the
 * briefing can say so: an agent is never pointed at a file that is not there (prime directive 1).
 */
export function loadoutArgs(key: string, prefs: AgentPrefs, cwd: string): { args: string[]; attached: string[]; skipped: string[] } {
  const kit = readKit();
  const stacks = stacksFor(cwd);
  const args: string[] = [];
  const attached: string[] = [];
  const skipped: string[] = [];
  const prompts: string[] = [];
  for (const item of kit.items) {
    if (!loadoutOn(item, prefs, stacks)) continue;
    if (!present(item)) { skipped.push(item.id); continue; }
    const full = join(loadoutRoot(), item.path);
    if (item.kind === 'prompt') {
      try { prompts.push(readFileSync(full, 'utf8').trim()); attached.push(item.id); } catch { skipped.push(item.id); }
    } else if (item.kind === 'plugin') {
      args.push('--plugin-dir', full);
      attached.push(item.id);
    } else {
      args.push('--mcp-config', full);
      attached.push(item.id);
    }
  }
  if (prompts.length) {
    try {
      const dir = join(app.getPath('userData'), 'launch');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${key}.loadout.md`);
      writeFileSync(file, prompts.join('\n\n') + '\n', 'utf8');
      args.push('--append-system-prompt-file', file);
    } catch (err) {
      console.warn(`[loadout] could not stage the knowledge packs: ${(err as Error).message}`);
    }
  }
  return { args, attached, skipped };
}

/* ───────────────────────────── the comms server ───────────────────────────── */

/**
 * The `--mcp-config` for skynet-comms: three tools (roster, send, read a group), a thin proxy to
 * this process over the control pipe, as tools/skynet-mcp.mjs is. Every embedded session gets it,
 * because a group chat is only a chat if its members can reach each other. It is NOT the board's
 * tool set: an agent that was not given `skynet` on its node still cannot edit the board.
 */
export function commsConfig(): string | null {
  const script = join(programRoot(), 'tools', 'skynet-comms-mcp.mjs');
  if (!existsSync(script)) return null;
  const file = join(app.getPath('userData'), 'mcp', 'skynet-comms.json');
  try {
    mkdirSync(join(app.getPath('userData'), 'mcp'), { recursive: true });
    writeFileSync(file, JSON.stringify({
      mcpServers: { 'skynet-comms': { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } } }
    }, null, 2), 'utf8');
    return file;
  } catch (err) {
    console.warn(`[comms] could not write the config: ${(err as Error).message}`);
    return null;
  }
}
