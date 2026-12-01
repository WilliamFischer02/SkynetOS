import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GLYPH_BY_EXT, GLYPH_KIND, GLYPH_NAME, HOLO_GLYPHS, glyphOf, isSecretName, kindOf, type HoloGlyph } from '../packages/shared/globe-atlas.js';
import { VIDEO_EXTENSIONS } from '../packages/shared/holo-content.js';
import { HOLOGRAM_PALETTE } from '../packages/shared/hologram.js';
import {
  ATLAS_H, ATLAS_W, BARE, BROKEN_ROWS, BROKEN_X, BROKEN_Y, FONT_ADVANCE, FONT_BASE, FONT_BITS, FONT_CAP, FONT_CELL_BASE, FONT_CELL_H, FONT_CELL_W, FONT_COLS,
  FONT_FIRST, FONT_LAST, FONT_ROWS, FONT_Y, FRAME_MOTIFS, GLYPH_CLASS, GLYPH_CLASSES, ICON, ICON_ROWS, LABEL_MAX, LIGHT, MINI, MINI_ROWS, RECENCY, TIER, TILE,
  TILE_STATES, activityOf, bakeAtlas, classIndex, fitLabel, fontOrigin, fontRows, frameOrigin, frameRows, glyphIndex, iconOrigin, miniOrigin, recencyLight,
  tileLabel, tileLod, tileLook, worldTick
} from '../packages/shared/workbench-icons.js';
import { GLOBE_PROGRAMS } from '../src/renderer/hologram/globe.js';
import { WORLD_PROGRAMS } from '../src/renderer/hologram/world-layer.js';

/**
 * The Workbench's visual language (docs/14-WORKBENCH.md § The world): a file's TYPE is its icon, its
 * LOCATION its frame, its STATE its light. All of it is data, so all of it is held here: every glyph
 * is there, the right size and unlike every other; the taxonomy is HoloKind divided, never a second
 * opinion; the atlas holds exactly what was written; the letters are the font's own pixels; and the
 * shaders implement the same tables and sample nothing but whole texels.
 */

const read = (file: string): string => readFileSync(file, 'utf8');
const lit = (rows: readonly string[]): number => rows.join('').split('#').length - 1;
const differ = (a: readonly string[], b: readonly string[]): number => {
  let n = 0;
  for (let y = 0; y < a.length; y++) for (let x = 0; x < a[y]!.length; x++) if (a[y]![x] !== b[y]![x]) n++;
  return n;
};
const cell = (atlas: Uint8Array, x0: number, y0: number, w: number, h: number): string[] => {
  const rows: string[] = [];
  for (let y = 0; y < h; y++) { let row = ''; for (let x = 0; x < w; x++) row += atlas[(y0 + y) * ATLAS_W + x0 + x] ? '#' : '.'; rows.push(row); }
  return rows;
};

describe('the taxonomy: HoloKind, one level finer', () => {
  it('has a glyph for every kind of thing the brief names, each dividing one HoloKind', () => {
    const want: HoloGlyph[] = [
      'code-web', 'code-script', 'code-systems', 'code-managed', 'code-shell', 'markup', 'doc', 'paper', 'data', 'config', 'image', 'audio', 'video', 'model', 'archive',
      'exe', 'font', 'notebook', 'log', 'folder', 'repo', 'drive', 'secret', 'other'
    ];
    expect([...HOLO_GLYPHS].sort()).toEqual([...want].sort());
    expect(new Set(HOLO_GLYPHS).size).toBe(HOLO_GLYPHS.length);
    for (const glyph of HOLO_GLYPHS) {
      expect(['doc', 'code', 'model', 'folder', 'exe', 'image', 'other', 'video'], glyph).toContain(GLYPH_KIND[glyph]);
      expect(GLYPH_NAME[glyph], glyph).toMatch(/^[A-Z/]+$/);
    }
    // Every HoloKind is divided into at least one glyph: nothing the centre can show is missing from the wall.
    expect(new Set(Object.values(GLYPH_KIND))).toEqual(new Set(['doc', 'code', 'model', 'folder', 'exe', 'image', 'other', 'video']));
    expect(new Set(Object.values(GLYPH_NAME)).size).toBe(HOLO_GLYPHS.length);
  });

  it('never disagrees with kindOf: where kindOf has an opinion, the glyph is a division of exactly that kind', () => {
    const exts = Object.keys(GLYPH_BY_EXT);
    expect(exts.length).toBeGreaterThan(180);
    let opinions = 0;
    for (const ext of exts) {
      const kind = kindOf(`C:/x/file.${ext}`);
      if (kind === 'other') continue;
      opinions++;
      expect(GLYPH_KIND[GLYPH_BY_EXT[ext]!], ext).toBe(kind);
    }
    // Every extension kindOf knows is one the glyph table knows too.
    for (const ext of ['md', 'txt', 'docx', 'doc', 'pdf', 'rtf', 'ts', 'tsx', 'js', 'mjs', 'cjs', 'py', 'ps1', 'cpp', 'h', 'hpp', 'c', 'cs', 'java', 'json', 'yaml', 'yml', 'toml',
      'css', 'html', 'obj', 'stl', 'gltf', 'glb', 'fbx', 'blend', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'exe', 'bat', 'cmd', 'lnk', 'msi']) {
      expect(kindOf(`a.${ext}`), ext).not.toBe('other');
      expect(GLYPH_KIND[glyphOf(`a.${ext}`)], ext).toBe(kindOf(`a.${ext}`));
    }
    expect(opinions).toBe(42);
    // And the video list the hologram already keeps is the video glyph's.
    for (const ext of VIDEO_EXTENSIONS) expect(glyphOf(`clip.${ext}`), ext).toBe('video');
  });

  it.each([
    // Source code by language family.
    ['C:/dev/SkynetOS/src/main/ipc.ts', 'code-web'], ['a.TSX', 'code-web'], ['a.mjs', 'code-web'], ['x.d.ts', 'code-web'],
    ['tools/gesture-live.py', 'code-script'], ['a.rb', 'code-script'], ['a.lua', 'code-script'],
    ['a.cpp', 'code-systems'], ['a.h', 'code-systems'], ['a.rs', 'code-systems'], ['a.go', 'code-systems'], ['shader.glsl', 'code-systems'],
    ['Mod.java', 'code-managed'], ['a.kt', 'code-managed'], ['a.cs', 'code-managed'], ['build.gradle', 'code-managed'],
    ['run.ps1', 'code-shell'], ['a.sh', 'code-shell'], ['Makefile', 'code-shell'],
    // Words.
    ['index.html', 'markup'], ['a.css', 'markup'], ['a.xml', 'markup'],
    ['handoff.md', 'doc'], ['notes.txt', 'doc'], ['LICENSE', 'doc'], ['README', 'doc'],
    ['paper.pdf', 'paper'], ['a.docx', 'paper'], ['a.rtf', 'paper'],
    // Data and settings.
    ['board.json', 'data'], ['t.jsonl', 'data'], ['a.csv', 'data'], ['sessions.db', 'data'], ['a.sql', 'data'],
    ['a.yaml', 'config'], ['a.toml', 'config'], ['a.ini', 'config'], ['package-lock.lock', 'config'], ['.gitignore', 'config'], ['.editorconfig', 'config'], ['Dockerfile', 'config'],
    // Media.
    ['a.png', 'image'], ['a.svg', 'image'], ['a.psd', 'image'], ['a.wav', 'audio'], ['a.mp3', 'audio'], ['a.mp4', 'video'], ['a.mkv', 'video'],
    ['m.glb', 'model'], ['m.blend', 'model'], ['m.step', 'model'],
    // The rest.
    ['a.zip', 'archive'], ['mod.jar', 'archive'], ['a.tar.gz', 'archive'], ['a.7z', 'archive'],
    ['run.exe', 'exe'], ['run.bat', 'exe'], ['a.lnk', 'exe'], ['a.dll', 'exe'],
    ['a.ttf', 'font'], ['DepartureMono-Regular.otf', 'font'], ['a.woff2', 'font'],
    ['a.ipynb', 'notebook'], ['a.log', 'log'],
    ['thing.xyz', 'other'], ['noext', 'other'],
    // A secret by name is a secret whatever its extension says.
    ['.env', 'secret'], ['.env.local', 'secret'], ['server.pem', 'secret'], ['id_rsa', 'secret'], ['credentials.json', 'secret'], ['secrets.yaml', 'secret']
  ])('%s is drawn as %s', (path, glyph) => {
    expect(glyphOf(path)).toBe(glyph);
  });

  it('knows a place: a drive, a repo the caller names, a folder; and is blind to spelling', () => {
    expect(glyphOf('C:/')).toBe('drive');
    expect(glyphOf('z:')).toBe('drive');
    expect(glyphOf('//nas/share')).toBe('drive');
    expect(glyphOf('C:/dev/SkynetOS', { directory: true, repo: true })).toBe('repo');
    expect(glyphOf('C:/dev/SkynetOS', { directory: true })).toBe('folder');
    expect(glyphOf('C:/dev/SkynetOS/src/')).toBe('folder');
    // Like kindOf, a bare name is not assumed to be a folder.
    expect(glyphOf('C:/dev/SkynetOS')).toBe('other');
    expect(glyphOf('C:\\DEV\\A.PNG')).toBe(glyphOf('c:/dev/a.png'));
    expect(isSecretName('C:/x/.env')).toBe(true);
    // Inside .git is secret to the centre panel, but a file there is not a secret by NAME.
    expect(isSecretName('C:/x/.git/config')).toBe(false);
  });
});

describe('the icons: one per glyph, 7 x 7, unlike every other', () => {
  it('every glyph has an icon of seven rows of seven, with enough lit to be seen', () => {
    for (const glyph of HOLO_GLYPHS) {
      const rows = ICON_ROWS[glyph];
      expect(rows.length, glyph).toBe(ICON);
      for (const row of rows) expect(row, glyph).toMatch(/^[#.]{7}$/);
      expect(lit(rows), glyph).toBeGreaterThanOrEqual(8);
      expect(lit(rows), glyph).toBeLessThanOrEqual(40);
    }
    expect(Object.keys(ICON_ROWS).sort()).toEqual([...HOLO_GLYPHS].sort());
  });

  it('no two icons are the same, or nearly: every pair differs in at least ten of its 49 pixels', () => {
    let closest = { a: '', b: '', n: 99 };
    for (let i = 0; i < HOLO_GLYPHS.length; i++) {
      for (let j = i + 1; j < HOLO_GLYPHS.length; j++) {
        const n = differ(ICON_ROWS[HOLO_GLYPHS[i]!], ICON_ROWS[HOLO_GLYPHS[j]!]);
        if (n < closest.n) closest = { a: HOLO_GLYPHS[i]!, b: HOLO_GLYPHS[j]!, n };
      }
    }
    expect(closest.n, `${closest.a} and ${closest.b}`).toBeGreaterThanOrEqual(10);
  });

  it('every glyph has a class, every class a 5 x 5 mini unlike the others', () => {
    for (const glyph of HOLO_GLYPHS) expect(GLYPH_CLASSES, glyph).toContain(GLYPH_CLASS[glyph]);
    expect(new Set(Object.values(GLYPH_CLASS))).toEqual(new Set(GLYPH_CLASSES));
    for (const cls of GLYPH_CLASSES) {
      expect(MINI_ROWS[cls].length).toBe(MINI);
      for (const row of MINI_ROWS[cls]) expect(row, cls).toMatch(/^[#.]{5}$/);
      expect(lit(MINI_ROWS[cls]), cls).toBeGreaterThanOrEqual(5);
    }
    for (let i = 0; i < GLYPH_CLASSES.length; i++) for (let j = i + 1; j < GLYPH_CLASSES.length; j++) {
      expect(differ(MINI_ROWS[GLYPH_CLASSES[i]!], MINI_ROWS[GLYPH_CLASSES[j]!]), `${GLYPH_CLASSES[i]} ${GLYPH_CLASSES[j]}`).toBeGreaterThanOrEqual(5);
    }
  });
});

describe('the frames: where a file is', () => {
  it('twelve motifs, each only on the ring of the 11 x 11 tile, each unlike the others', () => {
    expect(FRAME_MOTIFS.length).toBe(12);
    expect(new Set(FRAME_MOTIFS.map((m) => m.name)).size).toBe(12);
    const all = FRAME_MOTIFS.map(frameRows);
    for (const [i, rows] of all.entries()) {
      const name = FRAME_MOTIFS[i]!.name;
      expect(rows.length, name).toBe(TILE);
      for (const [y, row] of rows.entries()) {
        expect(row, name).toMatch(/^[#.]{11}$/);
        // The inside is clear: the ring is the frame, the rest is the icon's.
        if (y > 0 && y < TILE - 1) expect(row.slice(1, TILE - 1), name).toBe('.'.repeat(TILE - 2));
      }
      expect(lit(rows), name).toBeGreaterThanOrEqual(4);
      for (const side of [FRAME_MOTIFS[i]!.top, FRAME_MOTIFS[i]!.bottom, FRAME_MOTIFS[i]!.left, FRAME_MOTIFS[i]!.right]) expect(side.length, name).toBe(TILE);
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      expect(differ(all[i]!, all[j]!), `${FRAME_MOTIFS[i]!.name} ${FRAME_MOTIFS[j]!.name}`).toBeGreaterThanOrEqual(6);
    }
  });
});

describe('the atlas: one array, every bitmap where it is said to be', () => {
  const atlas = bakeAtlas();

  it('holds every icon, mini, frame and the broken mark, exactly as written, and nothing between them', () => {
    expect(atlas.length).toBe(ATLAS_W * ATLAS_H);
    let expected = 0;
    HOLO_GLYPHS.forEach((glyph) => {
      expect(cell(atlas, ...iconOrigin(glyphIndex(glyph)), ICON, ICON), glyph).toEqual([...ICON_ROWS[glyph]]);
      expected += lit(ICON_ROWS[glyph]);
    });
    GLYPH_CLASSES.forEach((cls, i) => {
      expect(cell(atlas, ...miniOrigin(i), MINI, MINI), cls).toEqual([...MINI_ROWS[cls]]);
      expected += lit(MINI_ROWS[cls]);
    });
    FRAME_MOTIFS.forEach((m, i) => {
      expect(cell(atlas, ...frameOrigin(i), TILE, TILE), m.name).toEqual(frameRows(m));
      expected += lit(frameRows(m));
    });
    expect(cell(atlas, BROKEN_X, BROKEN_Y, ICON, ICON)).toEqual([...BROKEN_ROWS]);
    expected += lit(BROKEN_ROWS);
    // Above the font nothing else is lit: no bitmap overlaps another.
    let above = 0;
    for (let i = 0; i < FONT_Y * ATLAS_W; i++) if (atlas[i]) above++;
    expect(above).toBe(expected);
    for (const v of atlas) expect(v === 0 || v === 255).toBe(true);
    for (const glyph of HOLO_GLYPHS) expect(classIndex(glyph)).toBeGreaterThanOrEqual(0);
  });

  it('every cell is inside the atlas and none touches its neighbour', () => {
    const [ix, iy] = iconOrigin(HOLO_GLYPHS.length - 1);
    expect(ix + ICON).toBeLessThanOrEqual(ATLAS_W);
    expect(iy + ICON).toBeLessThanOrEqual(miniOrigin(0)[1]);
    expect(miniOrigin(GLYPH_CLASSES.length - 1)[0] + MINI).toBeLessThanOrEqual(BROKEN_X);
    expect(BROKEN_X + ICON).toBeLessThanOrEqual(ATLAS_W);
    expect(BROKEN_Y + ICON).toBeLessThanOrEqual(frameOrigin(0)[1]);
    const [fx, fy] = frameOrigin(FRAME_MOTIFS.length - 1);
    expect(fx + TILE).toBeLessThanOrEqual(ATLAS_W);
    expect(fy + TILE).toBeLessThanOrEqual(FONT_Y);
    const [lx, ly] = fontOrigin(FONT_LAST);
    expect(lx + FONT_CELL_W).toBeLessThanOrEqual(ATLAS_W);
    expect(ly + FONT_CELL_H).toBeLessThanOrEqual(ATLAS_H);
  });
});

describe('the label font: Departure Mono\'s own pixels, as data', () => {
  it('is 95 glyphs on the 7 x 14 grid the font is drawn on', () => {
    expect(FONT_BITS.length).toBe(FONT_LAST - FONT_FIRST + 1);
    expect([FONT_COLS, FONT_ROWS, FONT_BASE, FONT_ADVANCE, FONT_CAP]).toEqual([7, 14, 10, 7, 8]);
    for (const [i, bits] of FONT_BITS.entries()) {
      expect(bits, String.fromCharCode(FONT_FIRST + i)).toMatch(/^[0-9a-f]{28}$/);
      for (let row = 0; row < FONT_ROWS; row++) expect(parseInt(bits.slice(row * 2, row * 2 + 2), 16)).toBeLessThan(1 << FONT_COLS);
    }
    // A space is clear; everything else has ink; no two letters are the same.
    expect(lit(fontRows(' '))).toBe(0);
    const seen = new Set<string>();
    for (let code = FONT_FIRST + 1; code <= FONT_LAST; code++) {
      const rows = fontRows(String.fromCharCode(code));
      expect(lit(rows), String.fromCharCode(code)).toBeGreaterThan(0);
      seen.add(rows.join(''));
    }
    expect(seen.size).toBe(FONT_LAST - FONT_FIRST);
  });

  it('has the letters the font\'s author drew: one-pixel stems, and an M and a W with their middles', () => {
    expect(fontRows('H')).toEqual([
      '.......', '.......', '.......',
      '.#...#.', '.#...#.', '.#...#.', '.#####.', '.#...#.', '.#...#.', '.#...#.', '.#...#.',
      '.......', '.......', '.......'
    ]);
    expect(fontRows('M').slice(3, 8)).toEqual(['.#...#.', '.#...#.', '.##.##.', '.#.#.#.', '.#.#.#.']);
    expect(fontRows('W').slice(6, 11)).toEqual(['.#.#.#.', '.#.#.#.', '..#.#..', '..#.#..', '..#.#..']);
    // Capitals stand on the baseline row and are eight tall; a descender goes below it.
    for (const ch of 'ABCDEFGHIJKLMNOPRSTUVWXYZ0123456789') {
      const rows = fontRows(ch);
      expect(rows.findIndex((r) => r.includes('#')), ch).toBe(FONT_BASE - FONT_CAP + 1);
      expect(rows.map((r) => r.includes('#')).lastIndexOf(true), ch).toBe(FONT_BASE);
    }
    expect(fontRows('g').map((r) => r.includes('#')).lastIndexOf(true)).toBeGreaterThan(FONT_BASE);
    // Anything outside printable ASCII is drawn as a question mark.
    expect(fontRows('\u00e9')).toEqual(fontRows('?'));
    expect(fontOrigin(0x2014)).toEqual(fontOrigin(63));
  });

  it('is in the atlas one row down in its cell, where the label shader looks for it', () => {
    const atlas = bakeAtlas();
    for (const ch of ['A', 'g', '@', '~', '!']) {
      const [x, y] = fontOrigin(ch.charCodeAt(0));
      expect(cell(atlas, x, y + 1, FONT_COLS, FONT_ROWS), ch).toEqual(fontRows(ch));
      // The cell's first row and its eighth column are clear: neighbours never touch.
      expect(cell(atlas, x, y, FONT_CELL_W, 1)).toEqual(['.'.repeat(FONT_CELL_W)]);
      for (let r = 0; r < FONT_CELL_H; r++) expect(atlas[(y + r) * ATLAS_W + x + FONT_CELL_W - 1]).toBe(0);
    }
    expect(FONT_CELL_BASE).toBe(FONT_BASE + 1);
  });
});

describe('level of detail: what a slot can be by the pixels it has', () => {
  it('goes point, dot, mini, icon, framed tile, then the tile at 2 and 3 times', () => {
    expect(tileLod(0)).toEqual({ tier: 'point', size: 1, scale: 1 });
    expect(tileLod(Number.NaN).tier).toBe('point');
    expect(tileLod(3.5)).toEqual({ tier: 'dot', size: 2, scale: 1 });
    expect(tileLod(6.5)).toEqual({ tier: 'mini', size: MINI, scale: 1 });
    expect(tileLod(10)).toEqual({ tier: 'bare', size: BARE, scale: 1 });
    expect(tileLod(13.5)).toEqual({ tier: 'tile', size: TILE, scale: 1 });
    expect(tileLod(24.9).scale).toBe(1);
    expect(tileLod(25)).toEqual({ tier: 'tile', size: 22, scale: 2 });
    expect(tileLod(37.5)).toEqual({ tier: 'tile', size: 33, scale: 3 });
    expect(tileLod(400).scale).toBe(TIER.maxScale);
  });

  it('never draws a tile larger than the room it has, and never at a fraction', () => {
    let last = 0;
    for (let pitch = 0; pitch <= 80; pitch += 0.25) {
      const lod = tileLod(pitch);
      expect(Number.isInteger(lod.size)).toBe(true);
      expect(Number.isInteger(lod.scale)).toBe(true);
      expect(lod.size).toBeGreaterThanOrEqual(last);
      last = lod.size;
      // At least half a pixel of ground between a tile and the next (the dark margin is inside the tile).
      if (lod.tier !== 'point') expect(lod.size, `pitch ${pitch}`).toBeLessThanOrEqual(pitch - 0.5);
    }
  });

  it('is the rule the vertex shader runs: the same thresholds, written from the same table', () => {
    const { vertex } = WORLD_PROGRAMS.tile;
    expect(vertex).toContain(`pitch < ${TIER.dot}`);
    expect(vertex).toContain(`pitch < ${TIER.mini}`);
    expect(vertex).toContain(`pitch < ${TIER.bare}.0`);
    expect(vertex).toContain(`pitch < ${TIER.tile}`);
    expect(vertex).toContain(`scale = clamp(floor(pitch / ${TIER.step}), 1.0, ${TIER.maxScale}.0); size = ${TILE}.0 * scale;`);
    // A whole number of pixels on the pixel grid: the corner is floored, the quad is `size` across.
    expect(vertex).toContain('vec2 corner = floor(centre - size * 0.5 + 0.5);');
    expect(vertex).toContain('vec2 px = corner + aCorner * size;');
  });
});

describe('state: how a file is', () => {
  it('is brighter the more lately it was touched, in steps', () => {
    expect(recencyLight(0)).toBe(1);
    expect(recencyLight(RECENCY[0]!.withinS - 1)).toBe(1);
    expect(recencyLight(RECENCY[0]!.withinS)).toBe(RECENCY[1]!.light);
    expect(recencyLight(RECENCY[2]!.withinS - 1)).toBe(RECENCY[2]!.light);
    expect(recencyLight(RECENCY[2]!.withinS)).toBe(LIGHT.untouched);
    expect(recencyLight(1e9)).toBe(LIGHT.untouched);
    const lights = [...RECENCY.map((r) => r.light), LIGHT.untouched];
    for (let i = 1; i < lights.length; i++) expect(lights[i]).toBeLessThan(lights[i - 1]!);
    // Each step lands on a different blue under an idle orb (the glass adds 0.18): never two steps one colour.
    const level = (light: number): number => Math.round((light + 0.18) * 6 * 2) / 2;
    expect(new Set(lights.map(level)).size).toBe(lights.length);
  });

  it('has seven states, and each looks unlike the rest', () => {
    expect(TILE_STATES).toEqual(['untouched', 'recent', 'reading', 'writing', 'hovered', 'selected', 'broken']);
    const key = (state: (typeof TILE_STATES)[number]): string => [0, 1, 2, 3, 5].map((tick) => JSON.stringify(tileLook(state, 10, tick))).join('|');
    expect(new Set(TILE_STATES.map(key)).size).toBe(TILE_STATES.length);
    expect(tileLook('untouched', 0, 0)).toMatchObject({ on: LIGHT.untouched, off: 0, hatched: false, struck: false, inner: false, sweepRow: -1 });
    expect(tileLook('recent', 10, 0).on).toBe(1);
    // Selected is the tile inverted; hovered an inner frame; broken half knocked out and struck through.
    expect(tileLook('selected', 0, 0)).toMatchObject({ on: 0, off: 1 });
    expect(tileLook('hovered', 9e9, 0)).toMatchObject({ on: 1, inner: true });
    expect(tileLook('broken', 9e9, 0)).toMatchObject({ hatched: true, struck: true, on: LIGHT.untouched });
    // Never hidden: a broken file that was just touched is as bright as any other.
    expect(tileLook('broken', 0, 0).on).toBe(1);
  });

  it('reading sweeps a line down the tile at 12 frames a second; writing blinks at 6', () => {
    const rows = Array.from({ length: 28 }, (_, tick) => tileLook('reading', 0, tick).sweepRow);
    expect(rows.slice(0, 14)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, -1, -1, -1]);
    expect(rows.slice(14)).toEqual(rows.slice(0, 14));
    const blink = Array.from({ length: 8 }, (_, tick) => tileLook('writing', 0, tick).off);
    expect(blink).toEqual([0, 0, 1, 1, 0, 0, 1, 1]);
    expect(worldTick(0)).toBe(0);
    expect(worldTick(1000)).toBe(12);
    expect(worldTick(83)).toBe(0);
    expect(worldTick(84)).toBe(1);
    expect(activityOf('edit')).toBe('writing');
    expect(activityOf('write')).toBe('writing');
    for (const action of ['read', 'open', 'browse', 'search', 'run']) expect(activityOf(action)).toBe('reading');
    expect(activityOf(null)).toBeNull();
  });

  it('is the rule the shaders run', () => {
    const { vertex, fragment } = WORLD_PROGRAMS.tile;
    expect(vertex).toContain(`float on = age < ${RECENCY[0]!.withinS}.0 ? ${RECENCY[0]!.light}.0 : age < ${RECENCY[1]!.withinS}.0 ? ${RECENCY[1]!.light} : age < ${RECENCY[2]!.withinS}.0 ? ${RECENCY[2]!.light} : ${LIGHT.untouched};`);
    expect(vertex).toContain(`sweep = mod(uTime.y, ${TILE + 3}.0);`);
    expect(vertex).toContain('else if (mod(floor(uTime.y / 2.0), 2.0) >= 1.0) { on = 0.0; off = 1.0; }');
    // Selected inverts and wins over hovered; broken is the low bit; hovered the next.
    expect(vertex.indexOf('aSlot.w == uPick.y')).toBeGreaterThan(vertex.indexOf('aSlot.w == uPick.x'));
    expect(fragment).toContain('if ((bits & 1) != 0) set = (set && ((ic.x + ic.y) & 1) == 0) || lit(');
    expect(fragment).toContain('set = (bits & 2) != 0;');
    expect(fragment).toContain('if (vLook.w >= 0.0 && row == int(vLook.w)) set = !set;');
  });
});

describe('labels', () => {
  it('fits a name by taking out its middle, in upper case, keeping the extension', () => {
    expect(fitLabel('handoff.md')).toBe('HANDOFF.MD');
    const long = fitLabel('a-very-long-file-name-that-will-not-fit-on-the-plate.test.ts');
    expect(long.length).toBe(LABEL_MAX);
    expect(long).toMatch(/^A-VERY-LONG.*\.\.TEST\.TS$/);
    expect(fitLabel('abcdefghij', 6)).toBe('AB..IJ');
    expect(fitLabel('abc', 2)).toBe('AB');
    expect(fitLabel('caf\u00e9 \u2014 notes.md')).toBe('CAF? ? NOTES.MD');
  });

  it('says what the file is called, where it is and what it is; a missing one in the board\'s words', () => {
    expect(tileLabel('renderer.ts', 'SKYNETOS', 'SRC', 'JS/TS', false)).toEqual({ title: 'RENDERER.TS', place: 'SKYNETOS / SRC - JS/TS', fault: null });
    expect(tileLabel('handoff.md', 'SKYNETOS', null, 'TEXT', false).place).toBe('SKYNETOS - TEXT');
    expect(tileLabel('gone.ts', 'SKYNETOS', 'SRC', 'JS/TS', true).fault).toBe('TARGET NOT FOUND');
  });
});

describe('the shaders: whole texels, whole pixels, the palette', () => {
  it('sample the atlas with texelFetch and nothing else: no filter, no blend of two texels', () => {
    for (const [name, program] of Object.entries(WORLD_PROGRAMS)) {
      expect(program.fragment, name).toContain('texelFetch(uAtlas');
      for (const banned of ['texture(', 'mix(', 'smoothstep(', 'fwidth', 'dFdx', 'blur']) expect(program.fragment, `${name}: ${banned}`).not.toContain(banned);
    }
    const source = read('src/renderer/hologram/world-layer.ts');
    expect(source).not.toMatch(/gl\.LINEAR/);
    expect(source.match(/gl\.NEAREST/g)?.length).toBe(2);
    // No 2D canvas draws a letter: the font is data.
    expect(source).not.toMatch(/fillText|getContext\('2d'/);
  });

  it('a tile is light for the post pass to colour; a label is one of the seven palette colours, by index', () => {
    const { fragment } = WORLD_PROGRAMS.tile;
    expect(fragment).toContain('o = vec4(i, i, i, 1.0);');
    // The way in and out is an ordered dissolve, not a fade.
    expect(fragment).toContain('if (uAlpha < 1.0 && bayer(ivec2(gl_FragCoord.xy)) >= uAlpha) discard;');
    expect(WORLD_PROGRAMS.label.fragment).toContain('o = vec4(uPalette[clamp(vInk, 0, 6)], 1.0);');
    expect(HOLOGRAM_PALETTE.length).toBe(7);
  });

  it('puts a tile exactly where the globe\'s camera program puts the surface: the same lines', () => {
    const cam = GLOBE_PROGRAMS.globeCam.vertex;
    const tile = WORLD_PROGRAMS.tile.vertex;
    for (const line of [
      'float lat = asin(clamp(q.y, -1.0, 1.0));',
      'float bandF = (abs(lat) / 1.5707963) * 8.0;',
      'int b0 = int(clamp(floor(bandF), 0.0, 7.0));',
      'int b1 = int(clamp(floor(bandF) + 1.0, 0.0, 7.0));',
      'float h = mix(uBands[b0], uBands[b1], fract(bandF));',
      'vec3 nv = uRot * q;',
      'p.xz *= 1.0 + 0.24 * h;',
      'p.y *= 1.0 + 0.16 * uRms;',
      'vec4 clip = uViewProj * vec4(v, 1.0);'
    ]) {
      expect(cam, line).toContain(line);
      expect(tile, line).toContain(line);
    }
    // The flip first, then the displacement sampled at the flipped position, as the camera program does.
    expect(cam).toContain('p.x *= uCam.x;');
    expect(tile).toContain('q.x *= uCam.x;');
    expect(cam).toContain('p = q * (1.0 + orbDisplace(q, nv));');
    expect(tile).toContain('vec3 p = q * (1.0 + orbDisplace(q, nv));');
    expect(cam).toContain('vec3 v = (r + uOffset) * uCam.y;');
    expect(tile).toContain('vec3 v = (uRot * p) * uCam.y;');
    // Every uniform the layer sets is one the program declares or inherits from the orb's GLSL.
    for (const name of WORLD_PROGRAMS.tile.uniforms) expect(`${tile}\n${WORLD_PROGRAMS.tile.fragment}`, name).toMatch(new RegExp(`uniform [\\w ]+ ${name}[;\\[]`));
  });

  it('is mounted so that at rest outside nothing of it runs', () => {
    const renderer = read('src/renderer/hologram/renderer.ts');
    const globe = read('src/renderer/hologram/globe.ts');
    expect(renderer).toContain('if (engaged && globe.lastFrame) {');
    expect(renderer).toContain('globe.pinGain = worldOn ? 1 - world.alpha : 1;');
    for (const call of ['world.drawSurface()', 'world.drawTiles(worldFrame, globe.orb.drive)', 'world.drawOverlay(worldFrame, globe.orb.drive, cw, ch, paletteFor(mood))', 'world.setTarget(workbench.wallIndex, under ? under.id : null, chosen ? chosen.id : null)']) {
      expect(renderer, call).toMatch(new RegExp(`if \\(worldOn\\) \\{? ?${call.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
    // Since 2026-11-30 the ray is resolved once for every layer: the world's files and its lattice only while the world is on the sphere.
    expect(renderer).toContain('workbench.resolve(globe.orientation, worldOn ? world.items() : scene.items(), worldOn ? world : null);');
    expect(renderer).toContain('worldOn = world.begin(worldFrame);');
    // The old pins: untouched unless the world has taken their place.
    expect(globe).toContain('pinGain = 1;');
    expect(globe.match(/if \(this\.pinGain !== 1\) gl\.uniform1f\(p\.uniforms\['uGlobal'\]!, alpha( \* this\.pinGain)?\);/g)?.length).toBe(2);
    // The layer's own vertex arrays: an instanced attribute never leaks onto the shared slots.
    const layer = read('src/renderer/hologram/world-layer.ts');
    expect(layer.match(/gl\.bindVertexArray\(null\);/g)?.length).toBeGreaterThanOrEqual(3);
    expect(layer).toContain('gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);');
    expect(layer.match(/drawArraysInstanced/g)?.length).toBe(1);
  });
});
