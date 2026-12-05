import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  FOCUS_MODE_WORD,
  MATRIX_FOCUS_MODES,
  MATRIX_FOCUS_ORDER,
  REPO_SKIP_DIRS,
  chooseFocus,
  focusIndex,
  focusOrderFor,
  gitRootOf,
  isPlaceKind,
  isRepoSkipped,
  isRepoSkippedPath,
  matrixRootFor,
  matrixSignature,
  matrixWords,
  nextFocusMode,
  noteName,
  parentFolder,
  placeContaining,
  readFocusMode,
  readMatrixAsk,
  type MatrixPlace,
  type RootLook
} from '../packages/shared/matrix-focus.js';
import type { VaultGraph } from '../packages/shared/vault-graph.js';
import * as service from '../src/main/services/vault-graph.js';

/**
 * THE JARVIS WINDOW'S MATRIX (William, 2026-12-05): "Obsidian and the files in a 3D dot matrix" beside
 * the globe, and in the Workbench "the obsidian dot matrix for the current focused agent / file / repo".
 * The pure half (what is in focus, which folder is read, the words) and the service half (a repo read
 * like a vault without its build output; agents' reads counted in it), against a temporary folder.
 */

const slash = (p: string): string => p.replace(/\\/g, '/');

describe('the question main is asked is typed and capped; a path is a full one or nothing', () => {
  it('keeps what it can use and drops the rest', () => {
    expect(readMatrixAsk(null)).toEqual({});
    expect(readMatrixAsk('C:/dev')).toEqual({});
    expect(readMatrixAsk([1])).toEqual({});
    expect(readMatrixAsk({ session: ' s1 ', path: 'C:/dev/SkynetOS/docs/a.md', order: ['board', 'nope', 'board', 'console'], have: 'x', force: true, extra: 1 }))
      .toEqual({ session: 's1', path: 'C:/dev/SkynetOS/docs/a.md', order: ['board', 'console'], have: 'x', force: true });
    // Not a full path, a path that climbs, a control character: dropped, never resolved against anything.
    expect(readMatrixAsk({ path: 'docs/a.md' })).toEqual({});
    expect(readMatrixAsk({ path: 'C:/dev/SkynetOS/../../Users/x/.ssh/id_rsa' })).toEqual({});
    expect(readMatrixAsk({ path: 'C:/dev/a\u0007.md' })).toEqual({});
    expect(readMatrixAsk({ session: 'x'.repeat(201) })).toEqual({});
    expect(readMatrixAsk({ force: 'yes' })).toEqual({});
    expect(readMatrixAsk({ path: '\\\\server\\share\\a.md' }).path).toBe('\\\\server\\share\\a.md');
  });
});

describe('the focus rule', () => {
  const place = (nodeId: string, at: string): MatrixPlace => ({ boardId: 'root', nodeId, label: nodeId.toUpperCase(), at });

  it('is the Workbench first, then the board, then the console; the first that offers a place wins', () => {
    expect(MATRIX_FOCUS_ORDER).toEqual(['workbench', 'board', 'console']);
    const board = { source: 'board' as const, place: place('b', 'C:/dev/b'), at: 'C:/dev/b' };
    const console_ = { source: 'console' as const, place: place('c', 'C:/dev/c'), at: 'C:/dev/c' };
    expect(chooseFocus(MATRIX_FOCUS_ORDER, { workbench: null, board, console: console_ })).toBe(board);
    expect(chooseFocus(MATRIX_FOCUS_ORDER, { console: console_ })).toBe(console_);
    expect(chooseFocus(['console', 'board'], { board, console: console_ })).toBe(console_);
    expect(chooseFocus(MATRIX_FOCUS_ORDER, {})).toBeNull();
  });

  it('is switchable: AUTO, the board only, the console only, round and round', () => {
    expect(focusOrderFor('auto')).toEqual(['workbench', 'board', 'console']);
    expect(focusOrderFor('board')).toEqual(['board']);
    expect(focusOrderFor('console')).toEqual(['console']);
    expect(MATRIX_FOCUS_MODES.map(nextFocusMode)).toEqual(['board', 'console', 'auto']);
    expect(readFocusMode('console')).toBe('console');
    expect(readFocusMode('anything')).toBe('auto');
    for (const mode of MATRIX_FOCUS_MODES) expect(FOCUS_MODE_WORD[mode]).toMatch(/^FOLLOWS /);
  });

  it('a path from the window counts only under a node on a board: the deepest node that holds it', () => {
    const places = [place('repo', 'C:/dev/SkynetOS'), place('codex', 'C:/dev/SkynetOS/codex'), place('doc', 'C:/dev/SkynetOS/README.md')];
    expect(placeContaining('C:/dev/SkynetOS/codex/index.md', places)?.nodeId).toBe('codex');
    expect(placeContaining('c:\\dev\\skynetos\\docs\\01.md', places)?.nodeId).toBe('repo');
    expect(placeContaining('C:/dev/SkynetOS/README.md', places)?.nodeId).toBe('doc');
    expect(placeContaining('C:/dev/SkynetOSX/a.md', places)).toBeNull();
    expect(placeContaining('C:/Users/wills/.ssh/id_rsa', places)).toBeNull();
    expect(placeContaining('C:/dev/SkynetOS/../secret.md', places)).toBeNull();
  });

  it('only nodes that point at a folder or a file on this machine can be a focus', () => {
    for (const k of ['agent.code', 'agent.jarvis', 'store.repo', 'store.folder', 'store.explorer', 'file.document', 'file.artifact']) expect(isPlaceKind(k), k).toBe(true);
    for (const k of ['link.url', 'store.cloud', 'service.process', 'note.silk', 'drive.room', 'decor.part', 'file.exe']) expect(isPlaceKind(k), k).toBe(false);
  });
});

describe('which folder is read: its vault, else its git repo, else itself; never a whole drive or the home folder', () => {
  const look = (vaults: string[], gits: string[], home = 'C:/Users/wills'): RootLook => ({
    vaultRoot: (folder) => vaults.find((v) => folder.toLowerCase() === v.toLowerCase() || folder.toLowerCase().startsWith(`${v.toLowerCase()}/`)) ?? null,
    hasGit: (folder) => gits.some((g) => g.toLowerCase() === folder.toLowerCase()),
    home
  });

  it('walks up to the nearest .git, bounded', () => {
    expect(parentFolder('C:/dev/a/b')).toBe('C:/dev/a');
    expect(parentFolder('C:/dev')).toBe('C:/');
    expect(parentFolder('C:/')).toBeNull();
    expect(parentFolder('C:')).toBeNull();
    expect(parentFolder('/home/x')).toBe('/home');
    expect(parentFolder('/home')).toBe('/');
    expect(parentFolder('/')).toBeNull();
    expect(gitRootOf('C:/dev/SkynetOS/src/main', (d) => d === 'C:/dev/SkynetOS')).toBe('C:/dev/SkynetOS');
    expect(gitRootOf('C:\\dev\\SkynetOS\\', (d) => d === 'C:/dev/SkynetOS')).toBe('C:/dev/SkynetOS');
    expect(gitRootOf('C:/a/b', () => false)).toBeNull();
    let asked = 0;
    gitRootOf(`C:/${Array.from({ length: 40 }, (_, i) => `d${i}`).join('/')}`, () => { asked++; return false; });
    expect(asked).toBe(17);
  });

  it('a vault first, then a repo, then the folder itself', () => {
    const l = look(['C:/Users/wills/OneDrive/Vault'], ['C:/dev/SkynetOS', 'C:/Users/wills/OneDrive/Vault']);
    expect(matrixRootFor('C:/Users/wills/OneDrive/Vault/Projects', l)).toEqual({ kind: 'vault', root: 'C:/Users/wills/OneDrive/Vault' });
    expect(matrixRootFor('C:/dev/SkynetOS/packages/shared', l)).toEqual({ kind: 'repo', root: 'C:/dev/SkynetOS' });
    expect(matrixRootFor('C:/dev/loose/notes', l)).toEqual({ kind: 'folder', root: 'C:/dev/loose/notes' });
  });

  it('refuses a whole drive or the home folder, in words', () => {
    expect(matrixRootFor('C:/', look([], []))).toEqual({ error: 'TOO WIDE TO READ — C:/ IS A WHOLE DRIVE' });
    expect(matrixRootFor('D:/some', look([], ['D:/']))).toEqual({ error: 'TOO WIDE TO READ — D:/ IS A WHOLE DRIVE' });
    expect(matrixRootFor('C:/Users/wills', look([], []))).toEqual({ error: 'TOO WIDE TO READ — C:/Users/wills IS THE WHOLE HOME FOLDER' });
    expect(matrixRootFor('C:/Users/wills/Desktop', look([], ['C:/Users/wills']))).toEqual({ error: 'TOO WIDE TO READ — C:/Users/wills IS THE WHOLE HOME FOLDER' });
    expect(matrixRootFor('', look([], []))).toEqual({ error: 'IT POINTS NOWHERE' });
  });

  it('a repo is read without dot-folders, dependencies or build output; a read there is not counted', () => {
    expect(REPO_SKIP_DIRS).toEqual(['node_modules', 'dist', 'build', 'release', 'out', 'vendor', 'coverage']);
    for (const d of ['.git', '.claude', 'node_modules', 'Dist', 'BUILD', 'release', 'out', 'vendor', 'coverage']) expect(isRepoSkipped(d), d).toBe(true);
    for (const d of ['docs', 'src', 'output', 'builds', 'codex']) expect(isRepoSkipped(d), d).toBe(false);
    expect(isRepoSkippedPath('docs/01-ARCHITECTURE.md')).toBe(false);
    expect(isRepoSkippedPath('README.md')).toBe(false);
    expect(isRepoSkippedPath('node_modules/x/README.md')).toBe(true);
    expect(isRepoSkippedPath('release/win-unpacked/LICENSE.md')).toBe(true);
    expect(isRepoSkippedPath('.claude/notes.md')).toBe(true);
    expect(isRepoSkippedPath('docs/.hidden.md')).toBe(true);
  });
});

describe('the focused file in the graph, and the words', () => {
  it('is found by its path relative to the root, without case', () => {
    const nodes = [{ path: 'README.md' }, { path: 'docs/01-ARCHITECTURE.md' }];
    expect(focusIndex(nodes, 'docs/01-architecture.md')).toBe(1);
    expect(focusIndex(nodes, 'docs\\01-ARCHITECTURE.md')).toBe(1);
    expect(focusIndex(nodes, 'src/main.ts')).toBeNull();
    expect(focusIndex(nodes, null)).toBeNull();
    expect(noteName({ path: 'docs/01-ARCHITECTURE.md', kind: 'note' })).toEqual({ name: '01-ARCHITECTURE', folder: 'docs' });
    expect(noteName({ path: 'pic.png', kind: 'attachment' })).toEqual({ name: 'pic.png', folder: '' });
  });

  const graph = (over: Partial<VaultGraph> = {}): VaultGraph => ({
    vault: 'C:/dev/SkynetOS', name: 'SkynetOS', scannedAt: 1, notes: 40, notesFound: 40, attachments: 2, links: 120, unresolved: 0, ambiguous: 0,
    cloudOnly: 0, partial: 0, unreadable: 0, truncated: false, nodes: [], edges: [],
    access: { since: null, opens: 0, reads: 0, watching: false, problem: null }, ...over
  });

  it('a repo says its dots are sized by agents\' reads, never as if files were used equally', () => {
    const w = matrixWords({ label: 'SkynetOS', kind: 'repo', root: 'C:/dev/SkynetOS' }, graph());
    expect(w.title).toBe('SKYNETOS · REPO');
    expect(w.counts).toMatch(/^40 NOTES/);
    expect(w.access).toBe("NO READS COUNTED YET · AGENTS' READS SIZE THE DOTS");
    const since = '2026-12-01T10:00:00.000Z';
    expect(matrixWords({ label: 'Builder', kind: 'repo', root: 'C:/dev/SkynetOS' }, graph({ access: { since, opens: 0, reads: 3, watching: false, problem: null } })).title).toBe('BUILDER · REPO SKYNETOS');
    expect(matrixWords({ label: 'x', kind: 'folder', root: 'C:/dev/x' }, graph({ access: { since, opens: 0, reads: 3, watching: false, problem: null } })).access).toMatch(/^AGENTS' READS COUNTED SINCE /);
    expect(matrixWords({ label: 'x', kind: 'folder', root: 'C:/dev/x' }, graph({ access: { since, opens: 0, reads: 0, watching: false, problem: null } })).access).toMatch(/^NO READS COUNTED YET · COUNTING SINCE /);
  });

  it('the signature changes when the graph or the counts do, and not otherwise', () => {
    const focus = { kind: 'repo' as const, root: 'C:/dev/SkynetOS' };
    const a = matrixSignature(focus, graph());
    expect(matrixSignature(focus, graph())).toBe(a);
    expect(matrixSignature(focus, graph({ scannedAt: 2 }))).not.toBe(a);
    expect(matrixSignature(focus, graph({ access: { since: null, opens: 0, reads: 1, watching: false, problem: null } }))).not.toBe(a);
    expect(matrixSignature({ ...focus, kind: 'vault' }, graph())).not.toBe(a);
  });
});

describe('the service: a repo on disk, read-only, its markdown only', () => {
  const home = mkdtempSync(join(tmpdir(), 'skynet-matrix-'));
  const repo = join(home, 'proj');
  const vault = join(repo, 'notes');
  const userData = join(home, 'userData');
  for (const d of ['.git', 'docs', 'node_modules/dep', 'dist', 'build', 'release', 'src', join('notes', '.obsidian'), 'empty']) mkdirSync(join(repo, d), { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(repo, 'README.md'), 'See [the architecture](docs/arch.md) and [[plan]].');
  writeFileSync(join(repo, 'docs', 'arch.md'), 'Back to [readme](../README.md). Code: [main](../src/main.ts).');
  writeFileSync(join(repo, 'docs', 'plan.md'), 'Plan.');
  writeFileSync(join(repo, 'src', 'main.ts'), 'export {};');
  writeFileSync(join(repo, 'node_modules', 'dep', 'README.md'), '[[plan]]');
  writeFileSync(join(repo, 'dist', 'out.md'), 'built');
  writeFileSync(join(repo, 'build', 'b.md'), 'built');
  writeFileSync(join(repo, 'release', 'LICENSE.md'), 'built');
  writeFileSync(join(vault, 'Inbox.md'), 'A vault inside the repo, linking [[Idea]].');
  writeFileSync(join(vault, 'Idea.md'), 'An idea.');
  writeFileSync(join(home, 'loose.md'), 'outside');
  service.useVaultAccessFile(join(userData, 'vault-access.json'));
  afterAll(() => service.stopVaultAccess());

  it('markdownGraphFor reads the repo\'s markdown and the files it links, leaving out dependencies and build output', async () => {
    const before = readFileSync(join(repo, 'README.md'), 'utf8');
    const result = await service.markdownGraphFor(repo);
    expect(result?.ok).toBe(true);
    if (!result?.ok) return;
    const g = result.graph;
    expect(g.vault).toBe(slash(repo));
    expect(g.nodes.map((n) => n.path)).toEqual(['docs/arch.md', 'docs/plan.md', 'notes/Idea.md', 'notes/Inbox.md', 'README.md', 'src/main.ts']);
    expect(g.notes).toBe(5);
    expect(g.attachments).toBe(1);
    expect(g.links).toBe(5); // README->arch, README->plan, arch->README, arch->main.ts, Inbox->Idea
    expect(g.access.opens).toBe(0);
    expect(g.access.watching).toBe(false);
    expect(g.access.since).not.toBeNull();
    expect(service.lastScan(repo, 'repo')).toEqual({ read: 5, reused: 0, cloud: 0, unreadable: 0 });
    // The vault-mode scan of the same folders is a different thing, kept apart.
    expect(service.lastScan(repo)).toBeNull();
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe(before);
    expect(await service.markdownGraphFor(null)).toBeNull();
    expect((await service.markdownGraphFor('relative/path'))?.ok).toBe(false);
  });

  it('an agent\'s read counts in the repo, and in the vault inside it too; never in node_modules, a build folder or a dot-folder', async () => {
    service.noteVaultRead(join(repo, 'docs', 'arch.md'));
    service.noteVaultRead(join(repo, 'docs', 'arch.md'));
    service.noteVaultRead(join(repo, 'node_modules', 'dep', 'README.md'));
    service.noteVaultRead(join(repo, 'dist', 'out.md'));
    service.noteVaultRead(join(repo, '.git', 'HEAD'));
    service.noteVaultRead(join(home, 'loose.md'));
    // The vault inside: counted for the repo here; for the vault when it is one the service knows.
    await service.vaultGraphFor(vault);
    service.noteVaultRead(join(vault, 'Idea.md'));
    const result = await service.markdownGraphFor(repo, { maxAgeMs: 0 });
    if (!result?.ok) throw new Error('no graph');
    const reads = Object.fromEntries(result.graph.nodes.map((n) => [n.path, n.reads]));
    expect(reads['docs/arch.md']).toBe(2);
    expect(reads['notes/Idea.md']).toBe(1);
    expect(result.graph.access.reads).toBe(3);
    const inVault = await service.vaultGraphFor(vault);
    if (!inVault?.ok) throw new Error('no vault graph');
    expect(inVault.graph.nodes.find((n) => n.path === 'Idea.md')?.reads).toBe(1);
    expect(inVault.graph.access.reads).toBe(1);
    service.flushVaultAccess();
    const saved = JSON.parse(readFileSync(join(userData, 'vault-access.json'), 'utf8')) as { vaults: Record<string, unknown>; repos: Record<string, { files: Record<string, { reads: number }> }> };
    expect(Object.keys(saved.repos)).toEqual([slash(repo).toLowerCase()]);
    expect(saved.repos[slash(repo).toLowerCase()]!.files['docs/arch.md']?.reads).toBe(2);
    expect(Object.keys(saved.vaults)).toEqual([slash(vault).toLowerCase()]);
  });

  describe('matrixFor: the focus by the rule, and its graph', () => {
    const at = (p: string): string => slash(p);
    const places: MatrixPlace[] = [
      { boardId: 'root', nodeId: 'builder', label: 'Builder', at: at(join(repo, 'src')) },
      { boardId: 'root', nodeId: 'notes', label: 'Notes', at: at(vault) },
      { boardId: 'root', nodeId: 'readme', label: 'Readme', at: at(join(repo, 'README.md')) },
      { boardId: 'root', nodeId: 'home', label: 'Home', at: at(home) }
    ];
    const byId = (nodeId: string): MatrixPlace | null => places.find((p) => p.nodeId === nodeId) ?? null;
    const deps = (over: Partial<service.MatrixDeps> = {}): service.MatrixDeps => ({
      session: (id) => (id === 's-builder' ? { boardId: 'root', nodeId: 'builder' } : null),
      boardSelected: () => null,
      consoleMain: () => ({ boardId: 'root', nodeId: 'builder' }),
      place: (ref) => byId(ref.nodeId),
      places: () => places,
      look: { ...service.diskRootLook, home: slash(join(home, 'nobody')) },
      ...over
    });

    it('nothing chosen and nothing selected: the console\'s main agent, its repo', async () => {
      const r = await service.matrixFor({}, deps());
      expect(r.state).toBe('graph');
      if (r.state !== 'graph') return;
      expect(r.focus).toEqual({ source: 'console', boardId: 'root', nodeId: 'builder', label: 'Builder', kind: 'repo', root: at(repo), file: null });
      expect(r.graph?.notes).toBe(5);
      // Asked again with what it holds: the same answer, without the graph.
      const again = await service.matrixFor({ have: r.signature }, deps());
      expect(again.state === 'graph' && again.graph).toBeNull();
    });

    it('the board\'s selection comes before the console; a file node marks its file', async () => {
      const r = await service.matrixFor({}, deps({ boardSelected: () => ({ boardId: 'root', nodeId: 'readme' }) }));
      if (r.state !== 'graph') throw new Error(JSON.stringify(r));
      expect([r.focus.source, r.focus.kind, r.focus.file]).toEqual(['board', 'repo', 'README.md']);
    });

    it('the Workbench\'s choice comes first: an agent by its session, a file by its path under a node', async () => {
      const bySession = await service.matrixFor({ session: 's-builder' }, deps({ boardSelected: () => ({ boardId: 'root', nodeId: 'readme' }) }));
      if (bySession.state !== 'graph') throw new Error('no graph');
      expect([bySession.focus.source, bySession.focus.nodeId, bySession.focus.file]).toEqual(['workbench', 'builder', null]);
      const byPath = await service.matrixFor({ path: join(vault, 'Idea.md') }, deps());
      if (byPath.state !== 'graph') throw new Error('no graph');
      expect([byPath.focus.source, byPath.focus.nodeId, byPath.focus.kind, byPath.focus.root, byPath.focus.file]).toEqual(['workbench', 'notes', 'vault', at(vault), 'Idea.md']);
    });

    it('a path no node holds is not read: the next source is, and the answer says why', async () => {
      const r = await service.matrixFor({ path: join(tmpdir(), 'elsewhere', 'x.md') }, deps());
      if (r.state !== 'graph') throw new Error('no graph');
      expect(r.focus.source).toBe('console');
      expect(r.note).toBe('THE CHOSEN FILE IS UNDER NO NODE ON A BOARD');
      const unknown = await service.matrixFor({ session: 'nobody' }, deps({ consoleMain: () => null }));
      expect(unknown).toEqual({ state: 'none', why: 'NOTHING IN FOCUS — THE CHOSEN AGENT IS NOT ONE SKYNETOS RUNS' });
    });

    it('the switch: an order that names only the board ignores the Workbench and the console', async () => {
      expect(await service.matrixFor({ session: 's-builder', order: ['board'] }, deps()))
        .toEqual({ state: 'none', why: 'NOTHING IN FOCUS — NOTHING IS SELECTED ON THE BOARD' });
    });

    it('refuses what is too wide or gone, in words, and never throws', async () => {
      const wide = await service.matrixFor({}, deps({ consoleMain: () => ({ boardId: 'root', nodeId: 'home' }), look: { ...service.diskRootLook, home: slash(home) } }));
      expect(wide).toEqual({ state: 'error', focus: null, error: `HOME — TOO WIDE TO READ — ${slash(home)} IS THE WHOLE HOME FOLDER` });
      const gone = await service.matrixFor({}, deps({ consoleMain: () => ({ boardId: 'root', nodeId: 'gone' }), place: () => ({ boardId: 'root', nodeId: 'gone', label: 'Gone', at: at(join(home, 'gone')) }) }));
      expect(gone).toEqual({ state: 'error', focus: null, error: 'GONE — gone IS NOT ON THE DISK NOW' });
      const throws = await service.matrixFor({}, deps({ boardSelected: () => { throw new Error('boom'); }, consoleMain: () => { throw new Error('boom'); } }));
      expect(throws.state).toBe('none');
    });
  });
});
