import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MAX_WIRE_RELATIONS, RELATION_WEIGHT, folderRelations, readGlobeRelations, refsOf, relationsFromGraph, relationsFromRefs
} from '../packages/shared/workbench-islands.js';
import { LAND_DEFAULTS } from '../packages/shared/workbench-land.js';

/**
 * Where the relations between files on the JARVIS globe come from (packages/shared/workbench-islands.ts):
 * a folder (weak), a link or an import (strong), the vault (the seam); and the window's reading of
 * main's payload. The land they bridge is test/workbench-land.test.ts.
 */

const ISLAND_DEFAULTS = LAND_DEFAULTS;

describe('pure', () => {
  it('no clock, no timers, no WebGL, no file system', () => {
    const src = readFileSync('packages/shared/workbench-islands.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const banned of ['Date.now', 'performance.now', 'setTimeout', 'setInterval', 'Math.random', 'WebGL', "from 'node:", 'window.']) expect(src, banned).not.toContain(banned);
  });
});

describe('where relations come from', () => {
  it('a folder is weak: each file to the next of its folder, never across folders', () => {
    const paths = ['C:/a/x.ts', 'C:/a/y.ts', 'C:/a/z.ts', 'C:/b/x.ts'];
    const rel = folderRelations(paths.map((p) => p.toLowerCase()), paths);
    expect(rel).toEqual([
      { a: 'c:/a/x.ts', b: 'c:/a/y.ts', weight: RELATION_WEIGHT.folder, source: 'folder' },
      { a: 'c:/a/y.ts', b: 'c:/a/z.ts', weight: RELATION_WEIGHT.folder, source: 'folder' }
    ]);
    expect(RELATION_WEIGHT.folder).toBeLessThan(ISLAND_DEFAULTS.strong);
    expect(RELATION_WEIGHT.link).toBeGreaterThanOrEqual(ISLAND_DEFAULTS.strong);
    expect(RELATION_WEIGHT.import).toBeGreaterThanOrEqual(ISLAND_DEFAULTS.strong);
  });

  it('code imports, markdown links and wiki links, read from a file’s first bytes', () => {
    const ts = refsOf('C:/r/src/a.ts', "import { x } from './b.js';\nimport y from '../lib/c';\nconst z = require('./d');\nexport * from '@shared/e.js';\nconst q = await import('./f');\n");
    expect(ts.imports).toEqual(['./b.js', '../lib/c', './d', '@shared/e.js', './f']);
    const py = refsOf('C:/r/pkg/m.py', 'from .util import a\nimport os\nfrom ..core.base import B\n');
    expect(py.imports).toEqual(['.util', '..core.base', 'os']);
    const md = refsOf('C:/v/Notes/A.md', 'See [the plan](Plan.md) and [web](https://x.y) and [[Globe]] and [[Projects/JARVIS|J]] and [[Daily#today]].');
    expect(md.links).toEqual(['Plan.md']);
    expect(md.wikis).toEqual(['Globe', 'Projects/JARVIS', 'Daily']);
    expect(refsOf('C:/x/photo.png', 'import x from "./y"').imports).toEqual([]);
  });

  it('references resolve to the dots they name, or to nothing', () => {
    const all = [
      { id: 'a', path: 'C:/r/src/a.ts' }, { id: 'b', path: 'C:/r/src/b.ts' }, { id: 'c', path: 'C:/r/lib/c/index.ts' }, { id: 'e', path: 'C:/r/shared/e.ts' },
      { id: 'u', path: 'C:/r/pkg/util.py' }, { id: 'm', path: 'C:/r/pkg/m.py' },
      { id: 'n', path: 'C:/v/Notes/A.md' }, { id: 'p', path: 'C:/v/Notes/Plan.md' }, { id: 'g', path: 'C:/v/Globe.md' }
    ];
    const files = [
      { id: 'a', path: 'C:/r/src/a.ts', refs: refsOf('C:/r/src/a.ts', "import './b.js'; import '../lib/c'; import '@shared/e.js'; import 'react';") },
      { id: 'm', path: 'C:/r/pkg/m.py', refs: refsOf('C:/r/pkg/m.py', 'from .util import a\n') },
      { id: 'n', path: 'C:/v/Notes/A.md', refs: refsOf('C:/v/Notes/A.md', '[p](Plan.md) [[Globe]] [[Nowhere]]') }
    ];
    const rel = relationsFromRefs(files, all).map((r) => `${r.a}-${r.b}:${r.source}`).sort();
    expect(rel).toEqual(['a-b:import', 'a-c:import', 'a-e:import', 'm-u:import', 'n-g:link', 'n-p:link']);
  });

  it('THE SEAM: the vault graph’s edges, by path, become relations between the dots that are its notes', () => {
    const graph = { vault: 'C:/v', nodes: [{ path: 'Notes/A.md' }, { path: 'Globe.md' }, { path: 'Elsewhere.md' }], edges: [[0, 1], [1, 2], [0, 7]] as [number, number][] };
    const idOf = new Map([['c:/v/notes/a.md', 'n'], ['c:/v/globe.md', 'g']]);
    expect(relationsFromGraph(graph, idOf)).toEqual([{ a: 'n', b: 'g', weight: RELATION_WEIGHT.vault, source: 'vault' }]);
  });

  it('the window takes the wire whole, or not at all', () => {
    const good = { relations: [{ a: 'x', b: 'y', weight: 0.8, source: 'import' }], files: 3, read: 2, refused: 1 };
    expect(readGlobeRelations(good)).toEqual(good);
    expect(readGlobeRelations({ ...good, relations: [...good.relations, { a: 'x', b: 'y', weight: 2, source: 'import' }] })).toBeNull();
    expect(readGlobeRelations({ ...good, relations: [{ a: 'x', b: 'y', weight: 0.5, source: 'telepathy' }] })).toBeNull();
    expect(readGlobeRelations({ ...good, files: -1 })).toBeNull();
    expect(readGlobeRelations({ ...good, relations: new Array(MAX_WIRE_RELATIONS + 1).fill(good.relations[0]) })).toBeNull();
    expect(readGlobeRelations(null)).toBeNull();
  });
});
