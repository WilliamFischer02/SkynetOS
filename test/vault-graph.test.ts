import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_NOTE_BYTES,
  MAX_NOTES,
  accessKey,
  buildGraph,
  buildLinkIndex,
  countAccess,
  dotRadius,
  isHiddenPath,
  layoutGraph,
  nearestPoint,
  newVaultAccess,
  openedSince,
  parseLinks,
  parseWorkspace,
  projectCloud,
  relativeToVault,
  resolveLink,
  scaleTop,
  stepInScreen,
  stripCode,
  vaultCaption,
  type RawLink,
  type ScannedNote,
  type VaultGraph
} from '../packages/shared/vault-graph.js';
import * as service from '../src/main/services/vault-graph.js';

/**
 * The vault's dot matrix (William, 2026-12-05): every note and the links between them, each dot
 * sized by how often the note is opened. The pure half: parsing, resolving, the graph, the layout,
 * the scale, and the access counter. The service half (disk, OneDrive, workspace.json) is held at
 * the bottom against a temporary folder.
 */

const targets = (text: string): string[] => parseLinks(text).map((l) => l.target);

describe('parseLinks: what a note points at', () => {
  it('reads every form of wikilink: plain, alias, heading, block, embed', () => {
    expect(parseLinks('See [[Note]].')).toEqual<RawLink[]>([{ target: 'Note', embed: false, form: 'wiki' }]);
    expect(targets('[[Note|what I call it]]')).toEqual(['Note']);
    expect(targets('[[Note#Heading]] and [[Note#^block-1]] and [[Other#Part|alias]]')).toEqual(['Note', 'Note', 'Other']);
    expect(parseLinks('![[pic.png]]')).toEqual<RawLink[]>([{ target: 'pic.png', embed: true, form: 'wiki' }]);
    expect(parseLinks('![[Note#Section]]')).toEqual<RawLink[]>([{ target: 'Note', embed: true, form: 'wiki' }]);
    expect(targets('[[Folder/Deep Note]] [[ spaced ]]')).toEqual(['Folder/Deep Note', 'spaced']);
  });

  it('a pipe escaped for a table is still the alias separator', () => {
    expect(targets('| [[Note\\|alias]] | x |')).toEqual(['Note']);
  });

  it('a link to a heading in the same note points at nothing else', () => {
    expect(parseLinks('[[#Heading]] [[#^block]] [[]]')).toEqual([]);
  });

  it('reads markdown links to relative paths, encoded, bracketed or titled, and their embeds', () => {
    expect(parseLinks('[text](Folder/Other.md)')).toEqual<RawLink[]>([{ target: 'Folder/Other.md', embed: false, form: 'md' }]);
    expect(targets('[a](My%20Note.md) [b](<My Other Note.md>) [c](Third.md "A title")')).toEqual(['My Note.md', 'My Other Note.md', 'Third.md']);
    expect(targets('[d](Note.md#Heading) [e](../Up.md)')).toEqual(['Note.md', '../Up.md']);
    expect(parseLinks('![](img/pic.png)')).toEqual<RawLink[]>([{ target: 'img/pic.png', embed: true, form: 'md' }]);
  });

  it('leaves out what is not a file in the vault: web links, other schemes, anchors, absolute drive paths, bare spaces', () => {
    expect(parseLinks('[a](https://example.com/x.md) [b](obsidian://open?vault=V&file=N) [c](mailto:a@b.c) [d](#heading) [e](C:/x/y.md) [f](has space.md)')).toEqual([]);
  });

  it('ignores code: fenced blocks of either kind, inline spans of any length, and an unclosed fence runs to the end', () => {
    const text = [
      'before [[Real]]',
      '```js',
      'const a = "[[NotALink]]";',
      '```',
      '~~~~',
      '[[AlsoNot]]',
      '~~~~',
      'inline `[[Nope]]` and ``code with ` tick [[Nope2]]`` then [[After]]',
      '````',
      '[[Unclosed]]'
    ].join('\n');
    expect(targets(text)).toEqual(['Real', 'After']);
  });

  it('a fence must be closed by its own kind, at least as long', () => {
    expect(targets('```\n~~~\n[[In]]\n```\n[[Out]]')).toEqual(['Out']);
    expect(targets('````\n```\n[[In]]\n````\n[[Out]]')).toEqual(['Out']);
  });

  it('ignores comments, Obsidian\'s and HTML\'s, across lines', () => {
    expect(targets('%%hidden [[A]]\nstill [[B]]%% [[C]] <!-- [[D]]\n--> [[E]]')).toEqual(['C', 'E']);
  });

  it('reads a wikilink written as a property in the frontmatter, as Obsidian does', () => {
    expect(targets('---\nrelated: "[[Note]]"\ntags: [a]\n---\nbody [[Other]]')).toEqual(['Note', 'Other']);
  });

  it('does not read a wikilink twice as a markdown link', () => {
    expect(targets('[[A]](b.md)')).toEqual(['A']);
  });

  it('stripCode keeps the lines, so nothing after a block moves', () => {
    const out = stripCode('a\n```\nx\n```\nb `c` d');
    expect(out.split('\n')).toHaveLength(5);
    expect(out).not.toContain('x');
    expect(out).not.toContain('c');
    expect(out).toContain('b');
  });
});

describe('resolveLink: the way Obsidian finds what a link means', () => {
  const index = buildLinkIndex([
    'Daily/2026-12-05.md',
    'Projects/SkynetOS.md',
    'Projects/Sub/Plan.md',
    'Notes/Ideas.md',
    'Archive/Ideas.md',
    'img/pic.png',
    'Root.md',
    'v1.2 plan.md'
  ]);

  it('the exact path relative to the linking note comes first', () => {
    expect(resolveLink('Sub/Plan', 'Projects/SkynetOS.md', index)).toEqual({ kind: 'resolved', path: 'Projects/Sub/Plan.md' });
    expect(resolveLink('Ideas', 'Notes/Today.md', index)).toEqual({ kind: 'resolved', path: 'Notes/Ideas.md' });
    expect(resolveLink('../SkynetOS.md', 'Projects/Sub/Plan.md', index)).toEqual({ kind: 'resolved', path: 'Projects/SkynetOS.md' });
  });

  it('then the exact path from the vault root, with or without a leading slash or .md', () => {
    expect(resolveLink('Projects/SkynetOS', 'Daily/2026-12-05.md', index)).toEqual({ kind: 'resolved', path: 'Projects/SkynetOS.md' });
    expect(resolveLink('/Root', 'Projects/Sub/Plan.md', index)).toEqual({ kind: 'resolved', path: 'Root.md' });
    expect(resolveLink('Root.md', 'Projects/Sub/Plan.md', index)).toEqual({ kind: 'resolved', path: 'Root.md' });
    expect(resolveLink('Archive/Ideas', 'Daily/2026-12-05.md', index)).toEqual({ kind: 'resolved', path: 'Archive/Ideas.md' });
  });

  it('then a unique name anywhere in the vault, ignoring case', () => {
    expect(resolveLink('SkynetOS', 'Daily/2026-12-05.md', index)).toEqual({ kind: 'resolved', path: 'Projects/SkynetOS.md' });
    expect(resolveLink('skynetos', 'Daily/2026-12-05.md', index)).toEqual({ kind: 'resolved', path: 'Projects/SkynetOS.md' });
    expect(resolveLink('PIC.PNG', 'Root.md', index)).toEqual({ kind: 'resolved', path: 'img/pic.png' });
    expect(resolveLink('Sub/Plan', 'Root.md', index)).toEqual({ kind: 'resolved', path: 'Projects/Sub/Plan.md' });
    expect(resolveLink('v1.2 plan', 'Root.md', index)).toEqual({ kind: 'resolved', path: 'v1.2 plan.md' });
  });

  it('two notes of the same name, and no exact path: ambiguous, with both named; nothing at all: unresolved', () => {
    expect(resolveLink('Ideas', 'Daily/2026-12-05.md', index)).toEqual({ kind: 'ambiguous', candidates: ['Archive/Ideas.md', 'Notes/Ideas.md'] });
    expect(resolveLink('Nowhere', 'Root.md', index)).toEqual({ kind: 'unresolved' });
    expect(resolveLink('../../../outside', 'Root.md', index)).toEqual({ kind: 'unresolved' });
    expect(resolveLink('  ', 'Root.md', index)).toEqual({ kind: 'unresolved' });
  });
});

describe('buildGraph: notes, the attachments they link, and the links between them', () => {
  const link = (target: string, embed = false): RawLink => ({ target, embed, form: 'wiki' });
  const notes: ScannedNote[] = [
    { path: 'B.md', state: 'read', links: [link('A')] },
    { path: 'A.md', state: 'read', links: [link('B'), link('B'), link('B#Part'), link('pic.png', true), link('A'), link('Gone')] },
    { path: 'Notes/Ideas.md', state: 'read', links: [] },
    { path: 'Archive/Ideas.md', state: 'read', links: [] },
    { path: 'C.md', state: 'read', links: [link('Ideas'), link('Cloud')] },
    { path: 'Cloud.md', state: 'cloud', links: [] }
  ];
  const graph = buildGraph(notes, ['img/pic.png', 'unused.pdf']);
  const at = (path: string): number => graph.nodes.findIndex((n) => n.path === path);

  it('every note is a dot, and an attachment only when something links to it, in path order', () => {
    expect(graph.nodes.map((n) => n.path)).toEqual(['A.md', 'Archive/Ideas.md', 'B.md', 'C.md', 'Cloud.md', 'img/pic.png', 'Notes/Ideas.md']);
    expect(graph.nodes.find((n) => n.path === 'img/pic.png')?.kind).toBe('attachment');
    expect(graph.nodes.find((n) => n.path === 'img/pic.png')?.state).toBe('listed');
  });

  it('a link is an edge once, with its direction; a note linking itself is not an edge', () => {
    expect(graph.edges).toEqual([
      [at('A.md'), at('B.md')],
      [at('A.md'), at('img/pic.png')],
      [at('B.md'), at('A.md')],
      [at('C.md'), at('Cloud.md')]
    ]);
    expect(graph.links).toBe(4);
    const a = graph.nodes[at('A.md')]!;
    expect([a.out, a.in]).toEqual([2, 1]);
  });

  it('what went nowhere, or to two notes at once, is counted, not drawn', () => {
    expect(graph.unresolved).toBe(1);
    expect(graph.ambiguous).toBe(1);
    expect(graph.nodes[at('A.md')]!.unresolved).toBe(1);
    expect(graph.nodes[at('C.md')]!.ambiguous).toBe(1);
  });

  it('a note that is not on this device is still a dot: its own links are unknown, the links TO it are not', () => {
    const cloud = graph.nodes[at('Cloud.md')]!;
    expect(cloud.state).toBe('cloud');
    expect([cloud.out, cloud.in]).toEqual([0, 1]);
  });

  it('the caps are the documented ones', () => {
    expect(MAX_NOTES).toBe(5000);
    expect(MAX_NOTE_BYTES).toBe(256 * 1024);
  });
});

/* A made-up vault: clusters that link inside themselves, a few bridges, and loose notes. */
function syntheticVault(count: number, seed = 1): { paths: string[]; edges: [number, number][] } {
  let state = seed >>> 0;
  const rand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const paths = Array.from({ length: count }, (_, i) => `Folder ${i % 7}/Note ${String(i).padStart(5, '0')}.md`).sort();
  const edges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (i % 5 === 4) continue; // a loose note
    const cluster = Math.floor(i / 20);
    for (let k = 0; k < 2; k++) {
      const j = cluster * 20 + Math.floor(rand() * 20);
      if (j < count && j !== i) edges.push([i, j]);
    }
    if (rand() < 0.05) edges.push([i, Math.floor(rand() * count)]);
  }
  return { paths, edges };
}

const pointOf = (positions: readonly number[], i: number): [number, number, number] => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

describe('layoutGraph: a deterministic cloud', () => {
  const { paths, edges } = syntheticVault(300);
  const positions = layoutGraph(paths, edges);

  it('three numbers a note, all finite, inside the unit ball', () => {
    expect(positions).toHaveLength(paths.length * 3);
    for (const v of positions) expect(Number.isFinite(v)).toBe(true);
    for (let i = 0; i < paths.length; i++) expect(Math.hypot(...pointOf(positions, i))).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('the same vault gives the same cloud, to the last digit', () => {
    expect(layoutGraph(paths, edges)).toEqual(positions);
  });

  it('the order the notes arrive in does not matter: a note sits where its path puts it', () => {
    const order = paths.map((_, i) => i).reverse();
    const shuffledPaths = order.map((i) => paths[i]!);
    const back = new Map(order.map((oldIndex, newIndex) => [oldIndex, newIndex]));
    const shuffledEdges = edges.map(([a, b]) => [back.get(a)!, back.get(b)!] as [number, number]);
    const shuffled = layoutGraph(shuffledPaths, shuffledEdges);
    for (let i = 0; i < paths.length; i++) {
      expect(pointOf(shuffled, back.get(i)!)).toEqual(pointOf(positions, i));
    }
  });

  it('linked notes sit closer together than notes in general', () => {
    const linked = edges.reduce((sum, [a, b]) => sum + dist(pointOf(positions, a), pointOf(positions, b)), 0) / edges.length;
    let any = 0;
    let pairs = 0;
    for (let i = 0; i < paths.length; i += 7) for (let j = i + 3; j < paths.length; j += 11) { any += dist(pointOf(positions, i), pointOf(positions, j)); pairs++; }
    expect(linked).toBeLessThan((any / pairs) * 0.6);
  });

  it('a new note with no links moves nothing; a new note with one link moves the rest a little', () => {
    const extra = [...paths, 'Zzz/A new note.md'];
    const loose = layoutGraph(extra, edges);
    for (let i = 0; i < paths.length; i++) expect(pointOf(loose, i)).toEqual(pointOf(positions, i));
    const linked = layoutGraph(extra, [...edges, [paths.length, 0]]);
    let total = 0;
    for (let i = 0; i < paths.length; i++) total += dist(pointOf(positions, i), pointOf(linked, i));
    expect(total / paths.length).toBeLessThan(0.15);
  });

  it('linked notes make the core; notes with no link make a thin shell around it', () => {
    const hasLink = new Set(edges.flat());
    for (let i = 0; i < paths.length; i++) {
      const r = Math.hypot(...pointOf(positions, i));
      if (hasLink.has(i)) expect(r).toBeLessThanOrEqual(0.86 + 1e-4);
      else {
        expect(r).toBeGreaterThanOrEqual(0.92 - 1e-4);
        expect(r).toBeLessThanOrEqual(0.99 + 1e-4);
      }
    }
  });

  it('an empty vault and a single note are fine', () => {
    expect(layoutGraph([], [])).toEqual([]);
    const one = layoutGraph(['Only.md'], []);
    expect(one).toHaveLength(3);
    for (const v of one) expect(Number.isFinite(v)).toBe(true);
  });

  it('a large vault lays out in reasonable time', () => {
    const big = syntheticVault(2500, 7);
    const started = Date.now();
    const out = layoutGraph(big.paths, big.edges);
    expect(out).toHaveLength(2500 * 3);
    expect(Date.now() - started).toBeLessThan(6000);
  });
});

describe('dotRadius: an honest scale', () => {
  it('never opened is the base size; the most opened is the cap; area grows with the count', () => {
    expect(dotRadius(0, 8, 4)).toBe(0);
    expect(dotRadius(-3, 8, 4)).toBe(0);
    expect(dotRadius(Number.NaN, 8, 4)).toBe(0);
    expect(dotRadius(8, 8, 4)).toBe(4);
    expect(dotRadius(800, 8, 4)).toBe(4);
    let last = 0;
    for (let c = 0; c <= 40; c++) {
      const r = dotRadius(c, 40, 4);
      expect(Number.isInteger(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    // Area, not radius, follows the count: a quarter of the top count is about half the cap's width.
    expect(dotRadius(10, 40, 4)).toBe(2);
  });

  it('the top of the scale is the most accessed note, but never less than eight, so one open is not a giant', () => {
    expect(scaleTop([])).toBe(8);
    expect(scaleTop([0, 1, 2])).toBe(8);
    expect(scaleTop([3, 40, 2])).toBe(40);
    expect(dotRadius(1, scaleTop([1]), 4)).toBe(1);
  });
});

describe('the access counter: Obsidian\'s own workspace.json, snapshot by snapshot', () => {
  const workspace = (active: string | null, lastOpenFiles: string[]): unknown => ({
    main: {
      id: 'm', type: 'split', direction: 'vertical',
      children: [{
        id: 't', type: 'tabs', currentTab: 0,
        children: [
          { id: 'leaf-a', type: 'leaf', state: { type: 'markdown', state: { file: active ?? 'x.md', mode: 'source' }, title: 'A' } },
          { id: 'leaf-g', type: 'leaf', state: { type: 'graph', state: {} } }
        ]
      }]
    },
    left: { id: 'l', type: 'split', children: [{ id: 'leaf-f', type: 'leaf', state: { type: 'file-explorer', state: {} } }] },
    active: active ? 'leaf-a' : 'leaf-g',
    lastOpenFiles
  });

  it('parseWorkspace reads the recent files and the active note', () => {
    expect(parseWorkspace(workspace('Notes/A.md', ['Notes/A.md', 'B.md']))).toEqual({ active: 'Notes/A.md', lastOpenFiles: ['Notes/A.md', 'B.md'] });
    expect(parseWorkspace(workspace(null, ['B.md']))).toEqual({ active: null, lastOpenFiles: ['B.md'] });
    expect(parseWorkspace({ floating: { id: 'f', type: 'window', children: [{ id: 'p', type: 'leaf', state: { type: 'markdown', state: { file: 'Pop.md' } } }] }, active: 'p', lastOpenFiles: [] }))
      .toEqual({ active: 'Pop.md', lastOpenFiles: [] });
  });

  it('parseWorkspace refuses what is not a workspace', () => {
    expect(parseWorkspace(null)).toBeNull();
    expect(parseWorkspace('text')).toBeNull();
    expect(parseWorkspace({ something: 'else' })).toBeNull();
    expect(parseWorkspace({ lastOpenFiles: [1, 'A.md', null] })).toEqual({ active: null, lastOpenFiles: ['A.md'] });
  });

  const snap = (lastOpenFiles: string[], active: string | null = lastOpenFiles[0] ?? null): { lastOpenFiles: string[]; active: string | null } => ({ lastOpenFiles, active });

  it('the first snapshot is a baseline: nothing before it is counted', () => {
    expect(openedSince(null, snap(['A.md', 'B.md']))).toEqual([]);
  });

  it('a new note at the front was opened; a note brought forward was opened', () => {
    expect(openedSince(snap(['A.md', 'B.md']), snap(['E.md', 'A.md', 'B.md']))).toEqual(['E.md']);
    expect(openedSince(snap(['A.md', 'B.md', 'C.md', 'D.md']), snap(['C.md', 'A.md', 'B.md', 'D.md']))).toEqual(['C.md']);
    expect(openedSince(snap(['A.md', 'B.md']), snap(['B.md', 'A.md']))).toEqual(['B.md']);
    expect(openedSince(snap(['A.md', 'B.md', 'C.md']), snap(['X.md', 'Y.md', 'A.md', 'B.md']))).toEqual(['X.md', 'Y.md']);
  });

  it('nothing moved, a note removed, or the list cut short: nothing counted', () => {
    expect(openedSince(snap(['A.md', 'B.md']), snap(['A.md', 'B.md']))).toEqual([]);
    expect(openedSince(snap(['A.md', 'B.md', 'C.md']), snap(['A.md', 'C.md']))).toEqual([]);
    expect(openedSince(snap(['A.md', 'B.md', 'C.md']), snap(['A.md', 'B.md']))).toEqual([]);
  });

  it('the active note changing counts it, once, even where the list says nothing', () => {
    expect(openedSince(snap(['A.md', 'B.md'], 'A.md'), snap(['A.md', 'B.md'], 'B.md'))).toEqual(['B.md']);
    expect(openedSince(snap(['A.md'], 'A.md'), snap(['E.md', 'A.md'], 'E.md'))).toEqual(['E.md']);
    expect(openedSince(snap(['A.md'], 'A.md'), snap(['A.md'], null))).toEqual([]);
  });

  it('paths are compared without case, as Windows does', () => {
    expect(openedSince(snap(['A.md', 'C.md'], 'A.md'), snap(['b.md', 'a.MD', 'C.md'], 'a.MD'))).toEqual(['b.md']);
  });

  it('countAccess adds opens and reads to a vault, keyed without case, once per call, and keeps the day counting began', () => {
    const since = new Date('2026-12-05T10:00:00Z');
    let access = newVaultAccess('C:/Vault', since);
    access = countAccess(access, ['Notes/A.md', 'notes/a.md', 'B.md'], 'opens', new Date('2026-12-05T11:00:00Z'));
    access = countAccess(access, ['Notes/A.md'], 'opens', new Date('2026-12-05T11:30:00Z'));
    access = countAccess(access, ['Notes/A.md'], 'reads', new Date('2026-12-05T12:00:00Z'));
    expect(access.since).toBe('2026-12-05T10:00:00.000Z');
    expect(access.files[accessKey('Notes/A.md')]).toEqual({ opens: 2, reads: 1, last: '2026-12-05T12:00:00.000Z' });
    expect(access.files['b.md']).toEqual({ opens: 1, reads: 0, last: '2026-12-05T11:00:00.000Z' });
  });

  it('relativeToVault: inside the vault, any slash and any case of the drive; never outside it or a lookalike', () => {
    expect(relativeToVault('C:/Vault', 'C:/Vault/Notes/A.md')).toBe('Notes/A.md');
    expect(relativeToVault('C:/Vault', 'c:\\vault\\Notes\\A.md')).toBe('Notes/A.md');
    expect(relativeToVault('C:/Vault/', 'C:/Vault/A.md')).toBe('A.md');
    expect(relativeToVault('C:/Vault', 'C:/Vault2/A.md')).toBeNull();
    expect(relativeToVault('C:/Vault', 'C:/Vault')).toBeNull();
    expect(relativeToVault('C:/Vault', 'D:/Other/A.md')).toBeNull();
    expect(relativeToVault('C:/Vault', 'C:/Vault/../A.md')).toBeNull();
  });

  it('isHiddenPath: Obsidian\'s own folders and every dot-folder are not notes', () => {
    expect(isHiddenPath('.obsidian/workspace.json')).toBe(true);
    expect(isHiddenPath('Notes/.trash/x.md')).toBe(true);
    expect(isHiddenPath('Notes/x.md')).toBe(false);
  });
});

describe('the view: projection, picking, and stepping with the keys', () => {
  const positions = [0, 0, 0, 0.5, 0, 0, -0.5, 0, 0, 0, 0.5, 0];
  const view = { width: 200, height: 100 };

  it('projects the centre to the middle; right is right and up is up', () => {
    const out = new Float32Array(12);
    projectCloud(positions, 0, 0, view, out);
    expect([out[0], out[1]]).toEqual([100, 50]);
    expect(out[3]!).toBeGreaterThan(100);
    expect(out[6]!).toBeLessThan(100);
    expect(out[10]!).toBeLessThan(50);
  });

  it('a quarter turn brings the right-hand note to the front: nearer, so deeper is less', () => {
    const out = new Float32Array(12);
    projectCloud(positions, -Math.PI / 2, 0, view, out);
    expect(Math.abs(out[3]! - 100)).toBeLessThan(1e-3);
    expect(out[5]!).toBeLessThan(out[2]!);
  });

  it('nearestPoint finds the dot under the pointer, or nothing beyond reach', () => {
    const out = new Float32Array(12);
    projectCloud(positions, 0, 0, view, out);
    expect(nearestPoint(out, 4, { x: out[3]! + 1, y: out[4]! }, 3)).toBe(1);
    expect(nearestPoint(out, 4, { x: 0, y: 0 }, 3)).toBeNull();
  });

  it('stepInScreen moves to the nearest dot that way, and nowhere when there is none', () => {
    const out = new Float32Array(12);
    projectCloud(positions, 0, 0, view, out);
    expect(stepInScreen(out, 4, 0, 'right')).toBe(1);
    expect(stepInScreen(out, 4, 0, 'left')).toBe(2);
    expect(stepInScreen(out, 4, 0, 'up')).toBe(3);
    expect(stepInScreen(out, 4, 0, 'down')).toBeNull();
  });
});

/* ────────────────────────── the service, against a temporary vault ────────────────────────── */

describe('vaultCaption: the words under the matrix', () => {
  const base: Pick<VaultGraph, 'notes' | 'notesFound' | 'links' | 'attachments' | 'cloudOnly' | 'truncated' | 'access'> = {
    notes: 257, notesFound: 257, links: 1, attachments: 0, cloudOnly: 0, truncated: false,
    access: { since: null, opens: 0, reads: 0, watching: false, problem: null }
  };

  it('counts notes and links, singular when one', () => {
    expect(vaultCaption(base).counts).toBe('257 NOTES · 1 LINK');
    expect(vaultCaption({ ...base, notes: 1, notesFound: 1, links: 0, attachments: 3 }).counts).toBe('1 NOTE · 0 LINKS · 3 FILES');
  });

  it('says what was left out: past the cap, and in the cloud', () => {
    expect(vaultCaption({ ...base, notes: 5000, notesFound: 6200, truncated: true, cloudOnly: 12 }).counts)
      .toBe('5000 NOTES · 1 LINK · THE FIRST 5000 OF 6200 · 12 IN THE CLOUD, NOT READ');
  });

  it('says since when access is counted, or that nothing has been yet', () => {
    expect(vaultCaption(base).access).toBe('NO OPENS COUNTED YET');
    const since = '2026-12-05T12:00:00.000Z';
    expect(vaultCaption({ ...base, access: { ...base.access, since } }).access).toMatch(/^NO OPENS COUNTED YET · COUNTING SINCE \d{1,2} DEC 2026$/);
    expect(vaultCaption({ ...base, access: { ...base.access, since, opens: 3 } }).access).toMatch(/^ACCESS COUNTED SINCE \d{1,2} DEC 2026$/);
    expect(vaultCaption({ ...base, access: { ...base.access, problem: 'NO WORKSPACE' } }).warn).toBe('NO WORKSPACE');
    expect(vaultCaption(base).warn).toBeNull();
  });
});

describe('mayBeCloudOnly: the first, free look at whether a note is on this disk', () => {
  it('only a Windows file with a size and no clusters is in doubt', () => {
    expect(service.mayBeCloudOnly({ size: 5000, blocks: 0 }, 'win32')).toBe(true);
    expect(service.mayBeCloudOnly({ size: 5000, blocks: 16 }, 'win32')).toBe(false);
    expect(service.mayBeCloudOnly({ size: 0, blocks: 0 }, 'win32')).toBe(false);
    expect(service.mayBeCloudOnly({ size: 5000, blocks: 0 }, 'linux')).toBe(false);
  });
});

describe('the service: a vault on disk, read-only', () => {
  const home = mkdtempSync(join(tmpdir(), 'skynet-vault-'));
  const vault = join(home, 'My Vault');
  const userData = join(home, 'userData');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  mkdirSync(join(vault, 'Notes'), { recursive: true });
  mkdirSync(join(vault, '.trash'), { recursive: true });
  mkdirSync(join(vault, 'img'), { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(vault, 'Home.md'), 'Start at [[Ideas]] and [[Missing]].\n![[pic.png]]\n```\n[[NotALink]]\n```\n');
  writeFileSync(join(vault, 'Notes', 'Ideas.md'), 'Back to [[Home]].');
  writeFileSync(join(vault, 'Notes', 'Big.md'), `[[Home]]\n${'x'.repeat(MAX_NOTE_BYTES + 100)}\n[[Ideas]]`);
  writeFileSync(join(vault, '.trash', 'Old.md'), '[[Home]]');
  writeFileSync(join(vault, 'img', 'pic.png'), 'not really a png');
  service.useVaultAccessFile(join(userData, 'vault-access.json'));
  afterAll(() => service.stopVaultAccess());

  it('an agent outside any vault has no matrix: null, not an error', async () => {
    expect(await service.vaultGraphFor(join(home, 'userData'))).toBeNull();
    expect(await service.vaultGraphFor(null)).toBeNull();
  });

  it('scans notes, skips dot-folders, reads only up to the cap, and lays the cloud out', async () => {
    const before = readFileSync(join(vault, 'Home.md'), 'utf8');
    const mtime = statSync(join(vault, 'Home.md')).mtimeMs;
    const result = await service.vaultGraphFor(join(vault, 'Notes'));
    expect(result?.ok).toBe(true);
    if (!result || !result.ok) return;
    const g = result.graph;
    expect(g.vault).toBe(vault.replace(/\\/g, '/'));
    expect(g.name).toBe('My Vault');
    expect(g.nodes.map((n) => n.path)).toEqual(['Home.md', 'img/pic.png', 'Notes/Big.md', 'Notes/Ideas.md']);
    expect(g.notes).toBe(3);
    expect(g.attachments).toBe(1);
    expect(g.links).toBe(4); // Home->Ideas, Home->pic, Ideas->Home, Big->Home (Big's second link is past the cap)
    expect(g.unresolved).toBe(1);
    expect(g.partial).toBe(1);
    expect(g.nodes.find((n) => n.path === 'Notes/Big.md')?.state).toBe('partial');
    for (const n of g.nodes) expect(Math.hypot(n.x, n.y, n.z)).toBeLessThanOrEqual(1 + 1e-9);
    // Read-only: nothing in the vault changed, and nothing was written into it.
    expect(readFileSync(join(vault, 'Home.md'), 'utf8')).toBe(before);
    expect(statSync(join(vault, 'Home.md')).mtimeMs).toBe(mtime);
    expect(existsSync(join(vault, '.obsidian', 'workspace.json'))).toBe(false);
  });

  it('a rescan reads only what changed; within the minute it reads nothing at all', async () => {
    // A forced look straight after the last is the last (a phone cannot make it a loop)...
    const first = await service.vaultGraphFor(vault);
    const forced = await service.vaultGraphFor(vault, { maxAgeMs: service.FORCED_MAX_AGE_MS });
    if (!first?.ok || !forced?.ok) throw new Error('no graph');
    expect(forced.graph.scannedAt).toBe(first.graph.scannedAt);
    // ...and the disk now reads only what changed.
    await service.vaultGraphFor(vault, { maxAgeMs: 0 });
    expect(service.lastScan(vault)).toEqual({ read: 0, reused: 3, cloud: 0, unreadable: 0 });
    writeFileSync(join(vault, 'Notes', 'New.md'), 'Loose note, linking [[Home]].');
    const second = await service.vaultGraphFor(vault, { maxAgeMs: 0 });
    if (!second?.ok) throw new Error('no graph');
    expect(second.graph.notes).toBe(4);
    expect(second.graph.links).toBe(5);
    expect(service.lastScan(vault)).toEqual({ read: 1, reused: 3, cloud: 0, unreadable: 0 });
    // Not forced, and fresh: the answer is the one already made.
    const third = await service.vaultGraphFor(vault);
    if (!third?.ok) throw new Error('no graph');
    expect(third.graph.scannedAt).toBe(second.graph.scannedAt);
  });

  it('counts opens from workspace.json snapshots and reads by agents, and keeps them in userData', async () => {
    const ws = join(vault, '.obsidian', 'workspace.json');
    writeFileSync(ws, JSON.stringify({ lastOpenFiles: ['Home.md'], active: null }));
    await service.pollVaultAccess();
    let result = await service.vaultGraphFor(vault);
    if (!result?.ok) throw new Error('no graph');
    expect(result.graph.access.since).not.toBeNull();
    expect(result.graph.access.opens).toBe(0);
    expect(result.graph.access.watching).toBe(true);

    writeFileSync(ws, JSON.stringify({ lastOpenFiles: ['Notes/Ideas.md', 'Home.md'], active: null }));
    const later = new Date(Date.now() + 5000);
    utimesSync(ws, later, later);
    await service.pollVaultAccess();
    service.noteVaultRead(join(vault, 'Notes', 'Ideas.md'));
    service.noteVaultRead(join(vault, '.obsidian', 'app.json'));
    service.noteVaultRead(join(home, 'elsewhere.md'));
    result = await service.vaultGraphFor(vault);
    if (!result?.ok) throw new Error('no graph');
    const ideas = result.graph.nodes.find((n) => n.path === 'Notes/Ideas.md')!;
    expect([ideas.opens, ideas.reads]).toEqual([1, 1]);
    expect(result.graph.access.opens).toBe(1);
    expect(result.graph.access.reads).toBe(1);

    service.flushVaultAccess();
    const saved = JSON.parse(readFileSync(join(userData, 'vault-access.json'), 'utf8')) as { vaults: Record<string, { files: Record<string, { opens: number }> }> };
    const entry = Object.values(saved.vaults)[0]!;
    expect(entry.files['notes/ideas.md']?.opens).toBe(1);
  });
});
