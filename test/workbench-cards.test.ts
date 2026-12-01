import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { folderFrom, paperFrom, terminalFrom } from '../packages/shared/holo-content.js';
import type { HoloContent } from '../packages/shared/holo-scene.js';
import {
  ATLAS_COLS, ATLAS_ROWS, CARD, CARD_FORM, CARD_GLYPHS, CARD_LIGHT, CardInk, EXCERPT_COLS, EXCERPT_ROWS, GLYPH_H, GLYPH_W, INK_FLOATS, LAYER, NEW_MS, STYLE, SWEEP_MS,
  bakeCardFont, cardIcon, cardScale, cardWidth, clipFolder, clipName, dropoutRow, excerptOf, formHeight, formOf, formWidth, glyphIndex, layoutCard, layoutPad,
  parallaxPx, sizeAt, stripLabel, stripOf, sweepRow, type CardFace
} from '../packages/shared/workbench-cards.js';
import { ICON_ROWS } from '../packages/shared/workbench-icons.js';
import { GHOST } from '../packages/shared/workbench-orbits.js';
import { CARD_PROGRAM } from '../src/renderer/hologram/card-layer.js';
import { ORBIT_LINE_PROGRAM } from '../src/renderer/hologram/orbit-layer.js';

/**
 * The Workbench's file cards (docs/14-WORKBENCH.md § The orbit; packages/shared/workbench-cards.ts):
 * what a card says and where every pixel of it goes, held without a GPU.
 *
 *   - the letters are Departure Mono's own pixels;
 *   - a card says what is happening to the file, and shows what is in it only when the feed sent it;
 *   - every primitive is a whole number of card pixels, inside the card;
 *   - what moves on a card is read off the one clock, and holds still under reduced motion;
 *   - the shaders that draw it sample nothing and filter nothing.
 */

const prims = (ink: CardInk): number[][] => { const out: number[][] = []; for (let k = 0; k < ink.n; k += INK_FLOATS) out.push([...ink.data.subarray(k, k + INK_FLOATS)]); return out; };
const X = 0, Y = 1, W = 2, H = 3, GLYPH = 4, LIGHT = 5, KNOCK = 6, STYLE_AT = 7, COVER = 8, LAYER_AT = 9;

function face(over: Partial<CardFace> = {}): CardFace {
  return {
    slot: 2, title: 'globe.ts', longTitle: 'globe.ts', icon: cardIcon('c:/dev/skynetos/src/renderer/hologram/globe.ts', 'code'), strip: 'idle', label: 'IDLE', burst: 0, stateMs: 0,
    idleMs: 0, w: CARD.w, h: CARD.fullH, open: false, unfolding: false, excerpt: null, where: 'c:/dev/skynetos/src', baseX: CARD.w / 2, rise: CARD.rise, based: true, t: 1234, reduced: false, ...over
  };
}
const drawn = (f: CardFace): number[][] => { const ink = new CardInk(); layoutCard(f, ink); return prims(ink); };
/** The characters a card prints, in the order it prints them. */
const text = (ps: number[][]): string => ps.filter((p) => p[GLYPH]! >= 0).map((p) => CARD_GLYPHS[p[GLYPH]!]).join('');

describe("the letters are Departure Mono's own", () => {
  const font = bakeCardFont();
  const cell = (ch: string): string[] => {
    const n = glyphIndex(ch.charCodeAt(0));
    const x0 = (n % ATLAS_COLS) * GLYPH_W, y0 = Math.floor(n / ATLAS_COLS) * GLYPH_H;
    const rows: string[] = [];
    for (let y = 0; y < GLYPH_H; y++) { let r = ''; for (let x = 0; x < GLYPH_W; x++) r += font.data[(y0 + y) * font.width + x0 + x] ? '#' : '.'; rows.push(r); }
    return rows;
  };

  it('a 7 x 11 cell a glyph, nine rows above the baseline and two below, one bit a pixel', () => {
    expect([font.width, font.height]).toEqual([ATLAS_COLS * GLYPH_W, ATLAS_ROWS * GLYPH_H]);
    expect(new Set(font.data)).toEqual(new Set([0, 255]));
    // The face as it was read at twelve times its size: a capital is eight tall with stems one pixel wide.
    expect(cell('A')).toEqual(['.......', '...#...', '..#.#..', '.#...#.', '.#...#.', '.#####.', '.#...#.', '.#...#.', '.#...#.', '.......', '.......']);
    // A descender uses the two rows under the baseline; the tallest marks use the row above a capital.
    expect(cell('g').slice(9).join('')).toContain('#');
    expect(cell('|')[0]).toContain('#');
    expect(cell('A')[0]).not.toContain('#');
    for (let c = 33; c <= 126; c++) expect(cell(String.fromCharCode(c)).join(''), String.fromCharCode(c)).toContain('#');
    expect(cell(' ').join('')).not.toContain('#');
  });

  it('knows the marks it was baked for, and says ? for the rest', () => {
    expect(CARD_GLYPHS.length).toBe(97);
    for (let c = 32; c <= 126; c++) expect(CARD_GLYPHS[glyphIndex(c)]).toBe(String.fromCharCode(c));
    expect(CARD_GLYPHS[glyphIndex(0xb7)]).toBe('\u00b7');
    expect(CARD_GLYPHS[glyphIndex(0x2026)]).toBe('\u2026');
    expect(cell('\u2026')[8]).toBe('#..#..#');
    // A typesetter's dash and quotes are the nearest thing the face has; anything else is a question mark, not a guess.
    expect(CARD_GLYPHS[glyphIndex(0x2014)]).toBe('-');
    expect(CARD_GLYPHS[glyphIndex(0x201c)]).toBe('"');
    expect(CARD_GLYPHS[glyphIndex(0x2019)]).toBe("'");
    expect(CARD_GLYPHS[glyphIndex(0x4e2d)]).toBe('?');
    expect(CARD_GLYPHS[glyphIndex(0xe9)]).toBe('?');
  });
});

describe('what a card says', () => {
  it('its icon is the one the file wears on the wall, and the strip names its kind', () => {
    expect(cardIcon('c:/dev/skynetos/src/main/index.ts', 'code')).toEqual({ rows: ICON_ROWS['code-web'], tag: 'JS/TS' });
    expect(cardIcon('c:/dev/skynetos/docs/14-workbench.md', 'doc')).toEqual({ rows: ICON_ROWS.doc, tag: 'TEXT' });
    expect(cardIcon('c:/dev/skynetos/src', 'folder')).toEqual({ rows: ICON_ROWS.folder, tag: 'FOLDER' });
    expect(cardIcon('c:/dev/skynetos/build.zip', 'other')).toEqual({ rows: ICON_ROWS.archive, tag: 'ARCHIVE' });
    expect(cardIcon('c:/windows/system32/drivers/etc/hosts', 'other').tag).toBe('OTHER');
    for (const rows of Object.values(ICON_ROWS)) { expect(rows).toHaveLength(7); for (const r of rows) expect(r).toHaveLength(7); }
  });

  it('being read, being written, just created, idle', () => {
    for (const verb of ['read', 'open', 'browse', 'search', 'run'] as const) expect(stripOf(true, verb, false, 0)).toBe('read');
    for (const verb of ['edit', 'write'] as const) expect(stripOf(true, verb, true, 0)).toBe('write');
    // Created, and the feed has moved on: NEW for a while, then idle like any other.
    expect(stripOf(false, 'write', true, 0)).toBe('new');
    expect(stripOf(false, 'write', true, NEW_MS - 1)).toBe('new');
    expect(stripOf(false, 'write', true, NEW_MS)).toBe('idle');
    expect(stripOf(false, 'write', false, 0)).toBe('idle');
    expect(stripOf(false, 'read', false, Infinity)).toBe('idle');
    expect((['read', 'edit', 'write', 'run', 'open', 'browse', 'search'] as const).map((v) => stripLabel(stripOf(true, v, false, 0), v))).toEqual(['READ', 'EDIT', 'WRITE', 'RUN', 'OPEN', 'LIST', 'FIND']);
    expect(stripLabel('new', 'write')).toBe('NEW');
    expect(stripLabel('idle', 'read')).toBe('IDLE');
  });

  it('a long name loses its middle and keeps its extension; a long folder loses its head', () => {
    expect(clipName('gl.ts', 16)).toBe('gl.ts');
    expect(clipName('workbench-orbits.test.ts', 16)).toBe('workbench-o\u2026t.ts');
    expect(clipName('workbench-orbits.test.ts', 16)).toHaveLength(16);
    expect(clipName('02-visual-language.md', 12)).toBe('02-visu\u2026e.md');
    expect(clipName('a-very-long-name-with-no-extension', 12)).toBe('a-very-lo\u2026on');
    expect(clipName('abcdef', 3)).toBe('abc');
    expect(clipFolder('c:/dev/skynetos/packages/shared/workbench-cards.ts', 27)).toBe('\u2026v/skynetos/packages/shared');
    expect(clipFolder('C:\\dev\\x.ts', 27)).toBe('C:/dev');
  });
});

describe('the excerpt: what the feed sent, or that nothing is shown', () => {
  it('a document: its own lines from where it scrolls from, wrapped to the card', () => {
    const paper = paperFrom('# Title\n\n\nThe quick brown fox jumps over the lazy dog and then keeps on running.\n\nLast.', 't.md');
    const e = excerptOf(paper, 'doc');
    expect(e.shown).toBe(true);
    expect(e.lines).toEqual(['# Title', '', 'The quick brown fox jumps', 'over the lazy dog and then', 'keeps on running.']);
    for (const l of e.lines) expect(l.length).toBeLessThanOrEqual(EXCERPT_COLS);
    expect(e.lines.length).toBeLessThanOrEqual(EXCERPT_ROWS);
    // Every word of it is a word of the file.
    for (const word of e.lines.join(' ').split(/\s+/).filter(Boolean)) expect(paper.lines.join(' ')).toContain(word);
    expect(excerptOf({ ...paper, scrollFrom: 3 }, 'doc').lines[0]).toBe('The quick brown fox jumps');
    expect(excerptOf(paperFrom('', 'e.md'), 'doc')).toMatchObject({ shown: false, note: 'EMPTY' });
  });

  it('code being written: the lines after the change, the first changed line marked, the shared indent taken off', () => {
    const before = 'export function f() {\n  if (x) {\n    const a = 1;\n    return a;\n    // one\n    // two\n    // three\n  }\n}\n';
    const after = 'export function f() {\n  if (x) {\n    const a = 1;\n    const b = a + 41;\n    return b;\n    // one\n    // two\n    // three\n  }\n}\n';
    const e = excerptOf(terminalFrom(before, after, 'f.ts', 'ts'), 'code');
    expect(e.shown).toBe(true);
    expect(e.lines).toEqual(['const a = 1;', 'const b = a + 41;', 'return b;', '// one', '// two']);
    expect(e.mark).toBe(1);
    // Read, not written: from the top, nothing marked.
    const read = excerptOf(terminalFrom(after, after, 'f.ts', 'ts'), 'code');
    expect(read.lines[0]).toBe('export function f() {');
    expect(read.mark).toBe(-1);
    // A line longer than the card ends in an ellipsis, inside the column.
    const long = excerptOf(terminalFrom('', `const x = '${'y'.repeat(80)}';`, 'l.ts', 'ts'), 'code');
    expect(long.lines[0]).toHaveLength(EXCERPT_COLS);
    expect(long.lines[0]!.endsWith('\u2026')).toBe(true);
  });

  it('a folder: its first entries, and how many more; a model: its size', () => {
    const entries = ['src', 'docs', 'a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].map((name) => ({ name, kind: name.includes('.') ? 'code' as const : 'folder' as const }));
    expect(excerptOf(folderFrom(entries, 'repo'), 'folder').lines).toEqual(['docs/', 'src/', 'a.ts', 'b.ts', '+3 MORE']);
    expect(excerptOf(folderFrom([], 'empty'), 'folder')).toMatchObject({ shown: false, note: 'EMPTY FOLDER' });
    expect(excerptOf({ type: 'wire', title: 'm.obj', verts: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], edges: [[0, 1], [1, 2]] }, 'model').lines).toEqual(['3 VERTICES', '2 EDGES']);
  });

  it('where the feed sends no contents the card shows none: it says the file was touched', () => {
    // `none` is what main sends outside the trusted roots, for a secret, in stream mode, and for a file it could not read.
    const none: HoloContent = { type: 'none', title: 'hosts' };
    for (const kind of ['doc', 'code', 'folder', 'model'] as const) expect(excerptOf(none, kind)).toEqual({ shown: false, lines: [], mark: -1, note: 'TOUCHED \u00b7 CONTENTS NOT SHOWN' });
    // A kind with no text in it: nothing was withheld.
    expect(excerptOf(none, 'image').note).toBe('IMAGE \u00b7 NO TEXT TO SHOW');
    expect(excerptOf(none, 'exe').note).toBe('PROGRAM \u00b7 NO TEXT TO SHOW');
    // In orbit since before this window opened: the feed has sent nothing for it yet.
    expect(excerptOf(null, 'code')).toMatchObject({ shown: false, lines: [], note: 'TOUCHED \u00b7 NOT OPENED HERE' });
    // 2026-11-30: it ended in YET, one character more than a card's line holds, and the card showed `YE`. Every note there is fits the line.
    for (const kind of ['doc', 'code', 'folder', 'exe', 'image', 'model', 'other', 'video'] as const) {
      expect(excerptOf(null, kind).note.length, kind).toBeLessThanOrEqual(EXCERPT_COLS);
      expect(excerptOf({ type: 'none', title: 'x' }, kind).note.length, kind).toBeLessThanOrEqual(EXCERPT_COLS);
    }
    expect(excerptOf(undefined, 'doc').shown).toBe(false);
    // And an open card with nothing to show prints the note and no line of any file.
    const ps = drawn(face({ open: true, w: CARD.openW, h: CARD.openH, excerpt: excerptOf(none, 'code'), title: 'hosts', longTitle: 'hosts', where: 'c:/windows/system32/drivers/etc' }));
    expect(text(ps)).toContain('TOUCHED\u00b7CONTENTSNOTSHOWN');
    expect(ps.some((p) => p[STYLE_AT] === STYLE.cover && p[COVER] === 0.25 && p[H]! > 20)).toBe(true);
  });
});

describe('the layout: whole pixels, inside the card', () => {
  const forms: [string, Partial<CardFace>][] = [
    ['chip', { h: CARD.chipH }],
    ['full, idle', {}],
    ['full, being read', { strip: 'read', label: 'READ', stateMs: 700 }],
    ['full, being written, with a burst', { strip: 'write', label: 'WRITE', stateMs: 900, burst: 37 }],
    ['full, new', { strip: 'new', label: 'NEW', stateMs: 400 }],
    ['narrow', { w: CARD.narrowW, title: 'globe.ts' }],
    ['open', { open: true, w: CARD.openW, h: CARD.openH, strip: 'read', label: 'READ', excerpt: excerptOf(paperFrom('one\ntwo\nthree\nfour\nfive\nsix', 'x.md'), 'doc') }],
    ['opening', { open: true, w: 170, h: 61, unfolding: true, excerpt: excerptOf(paperFrom('one\ntwo\nthree', 'x.md'), 'doc') }],
    ['pushed down by the top of the picture', { rise: 2, based: false }]
  ];

  it('every primitive is a whole number of card pixels', () => {
    for (const [name, over] of forms) {
      const ps = drawn(face(over));
      expect(ps.length, name).toBeGreaterThan(10);
      for (const p of ps) for (const k of [X, Y, W, H]) expect(Number.isInteger(p[k]!), `${name}: ${p}`).toBe(true);
    }
  });

  it('what is written on a card is inside it, the brackets stand just off its corners, and the ring hangs under it', () => {
    for (const [name, over] of forms) {
      const f = face(over);
      for (const p of drawn(f)) {
        const [x, y, w, h] = p as [number, number, number, number];
        expect(w, name).toBeGreaterThan(0);
        expect(h).toBeGreaterThan(0);
        if (p[LAYER_AT] === LAYER.front) {
          expect(x).toBeGreaterThanOrEqual(-3); expect(x + w).toBeLessThanOrEqual(f.w + 3); expect(y).toBeGreaterThanOrEqual(-3); expect(y + h).toBeLessThanOrEqual(f.h + 3);
        } else if (y >= f.h) {
          // The projection: the cone and the base ring, between the card and its place on the orbit.
          expect(f.based, name).toBe(true);
          expect(y + h).toBeLessThanOrEqual(f.h + f.rise + CARD.ringRy + 3);
          expect(x).toBeGreaterThanOrEqual(-16); expect(x + w).toBeLessThanOrEqual(f.w + 16);
        } else {
          expect(x, `${name}: ${p}`).toBeGreaterThanOrEqual(0); expect(x + w).toBeLessThanOrEqual(f.w); expect(y).toBeGreaterThanOrEqual(0); expect(y + h).toBeLessThanOrEqual(f.h);
        }
      }
    }
  });

  it('prints its name, what is happening to it and what kind of thing it is; folded-in touches as +N', () => {
    expect(text(drawn(face({ h: CARD.chipH })))).toBe('globe.ts');
    expect(text(drawn(face()))).toBe('globe.tsIDLEJS/TS');
    expect(text(drawn(face({ strip: 'write', label: 'WRITE', burst: 37 })))).toBe('+37globe.tsWRITEJS/TS');
    // A name never runs under the count or off the card.
    const long = drawn(face({ title: clipName('workbench-orbits.test.ts', 16), burst: 120 }));
    const letters = long.filter((p) => p[GLYPH]! >= 0 && p[Y] === 2);
    const count = letters.filter((p) => p[X]! >= CARD.w - CARD.pad - 4 * GLYPH_W);
    for (const p of letters) if (!count.includes(p)) expect(p[X]! + GLYPH_W).toBeLessThanOrEqual(CARD.w - CARD.pad - 4 * GLYPH_W);
    // The open card prints the file's own lines and the folder it is in.
    const open = text(drawn(face(forms[6]![1])));
    expect(open).toContain('onetwothreefourfive');
    expect(open).not.toContain('six');
    expect(open).toContain('c:/dev/skynetos/src');
  });

  it('the plate is striped and puts out what is behind it; the edges are lit from the upper left', () => {
    const ps = drawn(face());
    const plate = ps.find((p) => p[LAYER_AT] === LAYER.plate && p[KNOCK]! > 0)!;
    expect(plate.slice(0, 4)).toEqual([0, 0, CARD.w, CARD.fullH]);
    expect(plate[STYLE_AT]).toBe(STYLE.interlace);
    expect(plate[KNOCK]).toBeCloseTo(CARD_LIGHT.knock, 6);
    const edge = (x: number, y: number, w: number, h: number): number => ps.find((p) => p[LAYER_AT] === LAYER.face && p[X] === x && p[Y] === y && p[W] === w && p[H] === h)![LIGHT]!;
    expect(edge(0, 0, CARD.w, 1)).toBeGreaterThan(edge(0, CARD.fullH - 1, CARD.w, 1));
    expect(edge(0, 1, 1, CARD.fullH - 2)).toBeGreaterThan(edge(CARD.w - 1, 1, 1, CARD.fullH - 2));
    // An echo of the frame behind, eight bracket arms in front, a ring of light at its place and a cone up to it.
    expect(ps.filter((p) => p[LAYER_AT] === LAYER.back)).toHaveLength(4);
    expect(ps.filter((p) => p[LAYER_AT] === LAYER.front)).toHaveLength(8);
    const cone = ps.filter((p) => p[STYLE_AT] === STYLE.cover && p[Y]! > CARD.fullH && p[LAYER_AT] === LAYER.plate);
    expect(cone.length).toBeGreaterThan(6);
    // It thins as it rises: less of it is covered nearer the card, and it is wider there.
    expect(cone[0]![COVER]!).toBeLessThan(cone[cone.length - 1]![COVER]!);
    expect(cone[0]![W]!).toBeGreaterThan(cone[cone.length - 1]![W]!);
    // The base ring is brighter on the near side.
    const ring = ps.filter((p) => p[LAYER_AT] === LAYER.face && p[Y]! >= CARD.fullH + CARD.rise - CARD.ringRy);
    expect(Math.max(...ring.filter((p) => p[Y]! > CARD.fullH + CARD.rise).map((p) => p[LIGHT]!))).toBeGreaterThan(Math.max(...ring.filter((p) => p[Y]! < CARD.fullH + CARD.rise).map((p) => p[LIGHT]!)));
    // An empty place kept for a file on its way up: the ring alone, dotted.
    const pad = new CardInk();
    layoutPad(pad, 0, false);
    expect(prims(pad).every((p) => Math.abs(p[Y]!) <= CARD.ringRy && Math.abs(p[X]!) <= CARD.ringRx)).toBe(true);
  });
});

describe('what moves on a card is read off the one clock', () => {
  it('the same moment is the same card; under reduced motion every moment is', () => {
    const at = (t: number, reduced = false): number[][] => drawn(face({ strip: 'read', label: 'READ', stateMs: t, t, reduced }));
    expect(at(4321)).toEqual(at(4321));
    expect(at(4321)).not.toEqual(at(4521));
    expect(at(4321, true)).toEqual(at(98_765, true));
    const writing = (t: number): number[][] => drawn(face({ strip: 'write', label: 'WRITE', stateMs: t, t }));
    expect(writing(100)).not.toEqual(writing(900));
  });

  it('the refresh crosses the card once every 2.6 s; a row drops out about one twelfth of a second in eight', () => {
    let on = 0;
    for (let t = 0; t < SWEEP_MS; t += 10) { const r = sweepRow(3, t, CARD.fullH, false); if (r >= 0 && r < CARD.fullH) on++; }
    expect(on).toBeGreaterThan(100);
    expect(on).toBeLessThan(220);
    expect(sweepRow(3, 500, CARD.fullH, false)).toBe(sweepRow(3, 500 + SWEEP_MS, CARD.fullH, false));
    expect(sweepRow(3, 500, CARD.fullH, true)).toBeLessThan(-CARD.fullH);
    let out = 0;
    for (let t = 0; t < 600_000; t += 83) { const r = dropoutRow(1, t, CARD.fullH, false); if (r >= 0) { out++; expect(r).toBeGreaterThan(0); expect(r).toBeLessThan(CARD.fullH - 1); } }
    expect(out).toBeGreaterThan(30);
    expect(out).toBeLessThan(150);
    expect(dropoutRow(1, 12_345, CARD.fullH, true)).toBe(-1);
  });

  it('an idle card loses a bar every six seconds; a new one blinks for three and then holds', () => {
    const bars = (f: Partial<CardFace>): number[][] => drawn(face(f)).filter((p) => p[GLYPH]! < 0 && p[W] === 2 && p[Y]! + p[H]! === CARD.titleH + 11);
    expect(bars({ idleMs: 0 }).filter((p) => p[H] === 3)).toHaveLength(9);
    expect(bars({ idleMs: 13_000 }).filter((p) => p[H] === 3)).toHaveLength(7);
    expect(bars({ idleMs: 600_000 }).filter((p) => p[H] === 3)).toHaveLength(0);
    const lit = (ms: number): number => bars({ strip: 'new', label: 'NEW', stateMs: ms })[0]![LIGHT]!;
    expect(lit(100)).toBeGreaterThan(lit(300));
    expect(lit(3100)).toBe(lit(9300));
  });
});

describe('sizes, forms and parallax', () => {
  it('a card pixel is a whole number of picture pixels; a narrow picture gets the narrow card', () => {
    expect(cardScale(960, 540)).toBe(1);
    expect(cardScale(1920, 1080)).toBe(2);
    expect(cardScale(360, 640)).toBe(1);
    expect(cardScale(480, 480)).toBe(1);
    expect(cardScale(1920, 1200)).toBe(2);
    expect(cardWidth(960)).toBe(CARD.w);
    expect(cardWidth(360)).toBe(CARD.narrowW);
    expect([formWidth(CARD_FORM.chip, 132, 960), formHeight(CARD_FORM.chip)]).toEqual([132, CARD.chipH]);
    expect([formWidth(CARD_FORM.open, 132, 960), formHeight(CARD_FORM.open)]).toEqual([CARD.openW, CARD.openH]);
    expect(formWidth(CARD_FORM.open, 108, 180)).toBe(164);
  });

  it('rising it is a chip; in focus it opens; inside, or near, or being worked on, it shows its strip', () => {
    const base = { lifted: 1, focused: false, strip: 'idle' as const, near: 0.2, stage: 0, was: CARD_FORM.chip };
    expect(formOf({ ...base, lifted: 0.2, focused: true })).toBe(CARD_FORM.chip);
    expect(formOf({ ...base, focused: true })).toBe(CARD_FORM.open);
    expect(formOf(base)).toBe(CARD_FORM.chip);
    expect(formOf({ ...base, stage: 1 })).toBe(CARD_FORM.full);
    expect(formOf({ ...base, strip: 'read' })).toBe(CARD_FORM.full);
    expect(formOf({ ...base, strip: 'new' })).toBe(CARD_FORM.full);
    expect(formOf({ ...base, near: 0.6 })).toBe(CARD_FORM.full);
    // On the boundary it keeps the form it has.
    expect(formOf({ ...base, near: 0.47 })).toBe(CARD_FORM.chip);
    expect(formOf({ ...base, near: 0.47, was: CARD_FORM.full })).toBe(CARD_FORM.full);
  });

  it('a card changes size a whole pixel at a time, and its layers shift by what perspective gives', () => {
    let last: number = CARD.fullH;
    for (let ms = 0; ms <= CARD.unfoldMs; ms += 4) { const h = sizeAt(CARD.fullH, CARD.openH, ms); expect(Number.isInteger(h)).toBe(true); expect(h).toBeGreaterThanOrEqual(last); last = h; }
    expect(last).toBe(CARD.openH);
    expect(sizeAt(30, 106, 1e9)).toBe(106);
    // Behind (a positive gap) moves toward the middle of the picture, in front away from it; none in the middle; never more than four.
    expect(parallaxPx(0.8, 480, 0.6, 0.0045)).toBe(-3);
    expect(parallaxPx(0.8, 480, 0.6, -0.0045)).toBe(3);
    expect(parallaxPx(0, 480, 0.6, 0.0045)).toBe(0);
    expect(parallaxPx(-0.8, 480, 0.6, 0.0045)).toBe(3);
    expect(parallaxPx(1, 960, 0.1, 0.2)).toBe(-4);
    expect(parallaxPx(0.5, 480, 0, 0.1)).toBe(0);
    // Farther away, less.
    expect(Math.abs(parallaxPx(0.8, 480, 4.5, 0.035))).toBeLessThan(Math.abs(parallaxPx(0.8, 480, 1.5, 0.035)));
  });
});

describe('the shaders that draw it', () => {
  it('fetch the font by integer and filter nothing; the globe hides a card per pixel', () => {
    const { vertex, fragment } = CARD_PROGRAM;
    expect(fragment).toContain('texelFetch(uFont, ivec2(floor(vUv)), 0)');
    for (const banned of ['texture(', 'smoothstep(', 'mix(', 'blur', 'dFdx', 'fwidth']) { expect(fragment, banned).not.toContain(banned); expect(ORBIT_LINE_PROGRAM.fragment, banned).not.toContain(banned); }
    // Whole pixels in, whole pixels out: positions are pixels divided by the target's size and nothing else.
    expect(vertex).toContain('vec2 p = aRect.xy + aCorner * aRect.zw;');
    expect(vertex).toContain('gl_Position = vec4(p / uTarget * 2.0 - 1.0, 0.0, 1.0);');
    expect(ORBIT_LINE_PROGRAM.vertex).toContain('gl_Position = vec4((aV.xy + 0.5) / uTarget * 2.0 - 1.0, 0.0, 1.0);');
    // The sight line, the same arithmetic as workbench-orbits.ts `sightGain`, in both.
    for (const src of [fragment, ORBIT_LINE_PROGRAM.fragment]) {
      expect(src).toContain('float c = uLens.z * uLens.z - uLens.w * uLens.w;');
      expect(src).toContain('float far = (-b + r) / a;');
      expect(src).toContain('float near = (-b - r) / a;');
      expect(src).toContain(`${GHOST.toFixed(2)} + ${(1 - GHOST).toFixed(2)} * uClear`);
    }
    // A card behind the globe puts out nothing of what is in front of it.
    expect(fragment).toContain(`knock *= (g - ${GHOST.toFixed(2)}) / ${(1 - GHOST).toFixed(2)};`);
    // Every name the code looks up is one the shaders declare.
    for (const u of CARD_PROGRAM.uniforms) expect(vertex + fragment, u).toMatch(new RegExp(`uniform \\w+ ${u};`));
    for (const a of CARD_PROGRAM.attribs) expect(vertex, a).toMatch(new RegExp(`in vec\\d ${a};`));
    for (const u of ORBIT_LINE_PROGRAM.uniforms) expect(ORBIT_LINE_PROGRAM.vertex + ORBIT_LINE_PROGRAM.fragment, u).toMatch(new RegExp(`uniform \\w+ ${u};`));
  });

  it('the layers draw into the intensity pass and reach nothing but the scene they are handed', () => {
    for (const name of ['orbit-layer', 'card-layer']) {
      const src = readFileSync(`src/renderer/hologram/${name}.ts`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const banned of ['window.skynet', 'ipcRenderer', 'fetch(', 'localStorage', 'readPixels', 'getContext(', 'Date.now', 'performance.now', 'setTimeout', 'setInterval']) expect(src, `${name}: ${banned}`).not.toContain(banned);
    }
  });
});

describe('engine rules', () => {
  it('laying out a card allocates nothing', () => {
    const ink = new CardInk(1024);
    const f = face({ open: true, w: CARD.openW, h: CARD.openH, strip: 'write', label: 'WRITE', burst: 12, excerpt: excerptOf(paperFrom('one\ntwo\nthree\nfour\nfive', 'x.md'), 'doc') });
    const loop = (n: number): void => { for (let k = 0; k < n; k++) { f.t = k * 16.7; f.stateMs = f.t; f.slot = k & 7; ink.reset(); layoutCard(f, ink); layoutPad(ink, f.t, false); } };
    loop(2000);
    let least = Infinity;
    for (let k = 0; k < 3; k++) { const before = getHeapStatistics().used_heap_size; loop(20_000); least = Math.min(least, getHeapStatistics().used_heap_size - before); }
    expect(least).toBeLessThan(96 * 1024);
  });
});
