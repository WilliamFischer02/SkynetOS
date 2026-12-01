import { GLYPH_NAME, glyphOf } from './globe-atlas.js';
import { PAPER_COLUMNS, wrapLine } from './holo-content.js';
import type { HoloAction, HoloContent, HoloKind } from './holo-scene.js';
import { clamp01 } from './workbench-camera.js';
import { FONT_BASE, FONT_BITS, FONT_COLS, FONT_FIRST, FONT_LAST, ICON_ROWS } from './workbench-icons.js';

/**
 * The Workbench's file cards (docs/14-WORKBENCH.md § The orbit): what each of the eight satellites
 * shows, as data. No WebGL here; src/renderer/hologram/card-layer.ts draws what `layoutCard` writes.
 *
 * A card is a small holographic plate, not a dot: the file's icon (the file-slots builder's own, by
 * way of `cardIcon`), its name in Departure Mono at one whole pixel a pixel, a strip that says what
 * is happening to it (being read, being written, just created, idle), and, when it is the one in
 * focus, an excerpt of what is in it. The excerpt is whatever the feed sent for it, and the feed
 * sends contents only for files under a trusted root that are not secrets, and none at all in stream
 * mode (activity-feed.ts, holo-scene.ts `redactScene`). So where the feed sent nothing, the card
 * says the file was touched and that its contents are not shown: it never guesses at them.
 *
 * "HOLOGRAPHIC", IN THIS REPO'S TERMS (docs/02: six blues, an ordered dither, whole pixels, no
 * blur). A card is LIGHT in the intensity pass, so the post pass dithers it onto the same palette
 * as the orb and it can never bring a colour of its own. Seven things make it read as projected:
 *
 *   interlace     the plate's rows alternate two intensities, so it is striped before the post pass
 *                 adds its own scanline;
 *   edge light    the top and left edges are bright, the right and bottom dim, as if lit from the
 *                 upper left like the moons; bright brackets stand off the corners;
 *   projection    the card floats above its place on the orbit: a base ring there, brighter on the
 *                 near side, and a cone of light fanning up to the card, thinning as it rises;
 *   falloff       far cards are dimmer, and in a dithered picture dimmer means sparser: a card on
 *                 the far side is a scatter of dots, one behind the globe a ghost;
 *   refresh       a bright row sweeps down the card every 2.6 s, and now and then one row drops
 *                 out for a twelfth of a second. Both are read off the one clock;
 *   parallax      an echo of the frame sits behind the plate and the brackets in front, and each
 *                 is shifted by a whole pixel or a few as the card crosses the view or the camera
 *                 moves, by what perspective gives two planes that far apart (`parallaxPx`);
 *   unfolding     a card opens and closes a whole pixel at a time behind a bright leading edge.
 *
 * Every coordinate `layoutCard` writes is a whole number of card pixels, and a card pixel is a whole
 * number of picture pixels (`cardScale`). Nothing here allocates per frame: the strings a card shows
 * are made when the file arrives or its contents change, and the layout only reads them.
 */

/* ────────────────────────── the font: Departure Mono's own bitmap ────────────────────────── */

/** Departure Mono at 11 px: a cell 7 wide and 11 tall, nine rows above the baseline and two below. */
export const GLYPH_W = 7;
export const GLYPH_H = 11;
export const ATLAS_COLS = 16;

/** What the atlas holds, in order: printable ASCII, then the middle dot and the ellipsis. */
export const CARD_GLYPHS: string = (() => {
  let s = '';
  for (let c = 32; c <= 126; c++) s += String.fromCharCode(c);
  return `${s}\u00b7\u2026`;
})();
export const ATLAS_ROWS = Math.ceil(CARD_GLYPHS.length / ATLAS_COLS);
const UNKNOWN = '?'.charCodeAt(0) - 32;

/** The atlas cell of a character; one the face was not baked for is `?`, which is what the card then says. */
export function glyphIndex(code: number): number {
  if (code >= 32 && code <= 126) return code - 32;
  if (code === 0xb7 || code === 0x2022) return 95;
  if (code === 0x2026) return 96;
  // The typesetter's marks a document is full of, as the nearest thing the face has.
  if (code === 0x2013 || code === 0x2014 || code === 0x2212) return 13;
  if (code === 0x2018 || code === 0x2019) return 7;
  if (code === 0x201c || code === 0x201d) return 2;
  if (code === 0xa0) return 0;
  return UNKNOWN;
}

/** The two marks the cards use that the baked face does not hold, on the same grid: eleven rows of seven. */
const EXTRA_GLYPHS: readonly (readonly string[])[] = [
  ['.......', '.......', '.......', '.......', '.......', '...#...', '.......', '.......', '.......', '.......', '.......'],
  ['.......', '.......', '.......', '.......', '.......', '.......', '.......', '.......', '#..#..#', '.......', '.......']
];

/**
 * The cards' font, as bytes: `ATLAS_COLS` cells across, each `GLYPH_W` x `GLYPH_H`, row 0 at the
 * top, 255 where a pixel is lit. It is Departure Mono's own design, pixel for pixel: the table the
 * file-slots builder baked from assets/fonts/DepartureMono-Regular.otf (workbench-icons.ts
 * `FONT_BITS`, 7 x 14 a glyph; the browser will not rasterise the face cleanly at 11 px, so its
 * pixels were read at twelve times the size). A card's cell is the eleven rows of it that hold ink:
 * nine above the baseline and two below. So the words on a card and the words on the wall are the
 * same letters, nothing waits for a font to load, and there is no stand-in.
 */
export function bakeCardFont(): { data: Uint8Array; width: number; height: number } {
  const width = ATLAS_COLS * GLYPH_W;
  const height = ATLAS_ROWS * GLYPH_H;
  const data = new Uint8Array(width * height);
  const top = FONT_BASE - 8;
  for (let n = 0; n < CARD_GLYPHS.length; n++) {
    const x0 = (n % ATLAS_COLS) * GLYPH_W;
    const y0 = Math.floor(n / ATLAS_COLS) * GLYPH_H;
    const code = CARD_GLYPHS.charCodeAt(n);
    const bits = code >= FONT_FIRST && code <= FONT_LAST ? FONT_BITS[code - FONT_FIRST] : undefined;
    const extra = code === 0xb7 ? EXTRA_GLYPHS[0] : code === 0x2026 ? EXTRA_GLYPHS[1] : undefined;
    for (let row = 0; row < GLYPH_H; row++) {
      const line = bits ? parseInt(bits.slice((top + row) * 2, (top + row) * 2 + 2), 16) || 0 : 0;
      for (let col = 0; col < GLYPH_W; col++) {
        const lit = extra ? extra[row]!.charCodeAt(col) === 35 : (line & (1 << (FONT_COLS - 1 - col))) !== 0;
        if (lit) data[(y0 + row) * width + x0 + col] = 255;
      }
    }
  }
  return { data, width, height };
}

/* ────────────────────────── what a card says ────────────────────────── */

export type CardStrip = 'read' | 'write' | 'new' | 'idle';

/** A file that was created stays NEW for this long after the feed moves on from it. */
export const NEW_MS = 20_000;

/**
 * What is happening to the file: being read or written while the feed is on it (an edit or a write
 * is being written; everything else is being read), just created for a while after, else idle.
 */
export function stripOf(active: boolean, verb: HoloAction, fresh: boolean, sinceSettledMs: number): CardStrip {
  if (active) return verb === 'edit' || verb === 'write' ? 'write' : 'read';
  return fresh && sinceSettledMs < NEW_MS ? 'new' : 'idle';
}

const VERB_LABEL: Record<HoloAction, string> = { read: 'READ', edit: 'EDIT', write: 'WRITE', run: 'RUN', open: 'OPEN', browse: 'LIST', search: 'FIND' };

/** The strip's word. */
export function stripLabel(strip: CardStrip, verb: HoloAction): string {
  if (strip === 'new') return 'NEW';
  if (strip === 'idle') return 'IDLE';
  return VERB_LABEL[verb] ?? 'READ';
}

const FALLBACK_ICON: readonly string[] = ['.......', '...#...', '..#.#..', '.#...#.', '..#.#..', '...#...', '.......'];

export interface CardIcon {
  /** Seven rows of seven, `#` lit. */
  rows: readonly string[];
  /** The kind's name, for the strip. */
  tag: string;
}

/**
 * THE ONE PLACE a card gets its icon. It is the file-slots builder's language (workbench-icons.ts
 * `ICON_ROWS`, by globe-atlas.ts `glyphOf`): the same 7 x 7 a file wears on the wall, so a file is
 * recognisably the same thing in its slot and in orbit. A glyph that module does not have is the
 * plain diamond.
 */
export function cardIcon(path: string, kind: HoloKind): CardIcon {
  const glyph = glyphOf(path, { directory: kind === 'folder' });
  return { rows: ICON_ROWS[glyph] ?? FALLBACK_ICON, tag: GLYPH_NAME[glyph] ?? kind.toUpperCase() };
}

/** `name` in at most `max` characters, the middle taken out so the extension stays: `workbench-or…s.ts`. */
export function clipName(name: string, max: number): string {
  if (name.length <= max) return name;
  if (max <= 3) return name.slice(0, Math.max(0, max));
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.length - dot : 0;
  const tail = Math.min(Math.max(2, ext + 1), Math.floor((max - 1) / 2));
  return `${name.slice(0, max - 1 - tail)}…${name.slice(name.length - tail)}`;
}

/** The end of a path's folder in at most `max` characters, the head taken off: `…/packages/shared`. */
export function clipFolder(path: string, max: number): string {
  const p = path.replace(/\\/g, '/');
  const i = p.lastIndexOf('/');
  const folder = i > 0 ? p.slice(0, i) : p;
  if (folder.length <= max) return folder;
  return `…${folder.slice(folder.length - (max - 1))}`;
}

/* ────────────────────────── the excerpt ────────────────────────── */

export const EXCERPT_COLS = 28;
export const EXCERPT_ROWS = 5;

export interface CardExcerpt {
  /** True when these are the file's own lines. */
  shown: boolean;
  lines: string[];
  /** The line to mark (where the change is), or -1. */
  mark: number;
  /** When nothing of the file is shown: why, in the board's voice. */
  note: string;
}

const fit = (line: string, cols: number): string => {
  const flat = line.replace(/\t/g, '  ').replace(/[\r\n]+$/, '');
  return flat.length <= cols ? flat : `${flat.slice(0, cols - 1)}…`;
};

/** Kinds with no text in them at all: nothing was withheld, there is nothing to print. */
const NO_TEXT: Partial<Record<HoloKind, string>> = { image: 'IMAGE', video: 'VIDEO', exe: 'PROGRAM', other: 'FILE' };

/**
 * A card's excerpt, from what the feed sent for the file (`HoloFocus.content`), cut to the card.
 * Reuses the feed's own renderings (holo-content.ts `paperFrom`, `terminalFrom`, `folderFrom`,
 * `wireFrom`): a document's lines from where it scrolls from, a code file's lines after the change
 * with the first changed line marked, a folder's first entries, a model's size. `none` is the feed
 * saying it shows no contents (outside the trusted roots, a secret, stream mode, unreadable): the
 * card then says it was touched and shows nothing of it.
 */
export function excerptOf(content: HoloContent | null | undefined, kind: HoloKind, cols: number = EXCERPT_COLS, rows: number = EXCERPT_ROWS): CardExcerpt {
  // (Twenty-five characters: a note is one line of the card, `EXCERPT_COLS` wide. It used to end in `YET`, and the card cut the T off.)
  if (!content) return { shown: false, lines: [], mark: -1, note: 'TOUCHED · NOT OPENED HERE' };
  switch (content.type) {
    case 'none':
      return { shown: false, lines: [], mark: -1, note: NO_TEXT[kind] ? `${NO_TEXT[kind]} · NO TEXT TO SHOW` : 'TOUCHED · CONTENTS NOT SHOWN' };
    case 'paper': {
      // From where the paper scrolls from, wrapped again to the card's own column; one blank line at most between two others.
      let from = Math.max(0, Math.min(content.scrollFrom, Math.max(0, content.lines.length - 1)));
      while (from < content.lines.length - 1 && !content.lines[from]!.trim()) from++;
      const lines: string[] = [];
      let para = '';
      let last = '';
      const flush = (): void => { if (para) for (const part of wrapLine(para, cols)) if (lines.length < rows) lines.push(part); para = ''; };
      for (let n = from; n < content.lines.length && lines.length < rows; n++) {
        const line = content.lines[n]!;
        if (!line.trim()) { flush(); if (lines.length && lines.length < rows && lines[lines.length - 1] !== '') lines.push(''); last = ''; continue; }
        // The paper wrapped it at its own column: a line whose first word would not have fitted on the one before is that line going on.
        const first = line.trimStart().split(/\s+/)[0] ?? '';
        if (para && last.length + 1 + first.length > PAPER_COLUMNS) para += ` ${line.trim()}`;
        else { flush(); para = line; }
        last = line;
      }
      flush();
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      return lines.length ? { shown: true, lines, mark: -1, note: '' } : { shown: false, lines: [], mark: -1, note: 'EMPTY' };
    }
    case 'terminal': {
      // The lines as they are once the change has been typed (content.ts `TerminalPlayer` applies the same ops).
      const after = [...content.lines];
      for (const op of content.ops) {
        const at = Math.max(0, Math.min(after.length, op.line));
        if (op.kind === 'delete') { if (at < after.length) after.splice(at, 1); }
        else if (op.kind === 'insert') after.splice(at, 0, op.text);
        else after[at] = op.text;
      }
      const first = content.ops.length ? Math.max(0, Math.min(after.length - 1, content.ops[0]!.line)) : -1;
      let from = first >= 0 ? Math.max(0, first - 1) : 0;
      if (first < 0) while (from < after.length - 1 && !after[from]!.trim()) from++;
      from = Math.max(0, Math.min(from, Math.max(0, after.length - rows)));
      // The indentation the five lines share is taken off, so the card's few columns go on the code.
      const window = after.slice(from, from + rows).map((l) => l.replace(/\t/g, '  ').replace(/\s+$/, ''));
      let indent = Infinity;
      for (const l of window) if (l) indent = Math.min(indent, l.length - l.trimStart().length);
      const lines = window.map((l) => fit(indent > 0 && indent < Infinity ? l.slice(indent) : l, cols));
      return lines.length ? { shown: true, lines, mark: first >= 0 ? first - from : -1, note: '' } : { shown: false, lines: [], mark: -1, note: 'EMPTY' };
    }
    case 'folder': {
      if (!content.entries.length) return { shown: false, lines: [], mark: -1, note: 'EMPTY FOLDER' };
      const more = content.entries.length > rows;
      const lines = content.entries.slice(0, more ? rows - 1 : rows).map((e) => fit(e.kind === 'folder' ? `${e.name}/` : e.name, cols));
      if (more) lines.push(`+${content.entries.length - (rows - 1)} MORE`);
      return { shown: true, lines, mark: -1, note: '' };
    }
    case 'wire':
      if (!content.verts.length) return { shown: false, lines: [], mark: -1, note: 'MODEL · NOT READ' };
      return { shown: true, lines: [`${content.verts.length} VERTICES`, `${content.edges.length} EDGES`], mark: -1, note: '' };
  }
}

/* ────────────────────────── geometry ────────────────────────── */

/** Card pixels. A card pixel is `cardScale` picture pixels. */
export const CARD = Object.freeze({
  /** A card's width, and the narrower one for a display too narrow to pass two side by side. */
  w: 132,
  narrowW: 108,
  /** Three forms: the name alone; name and strip; name, strip and excerpt. */
  chipH: 15,
  fullH: 30,
  openW: 204,
  openH: 106,
  pad: 3,
  icon: 11,
  titleH: 15,
  stripH: 13,
  lineH: 12,
  /** The card's bottom edge stands this far above its place on the orbit. */
  rise: 14,
  /** The base ring: half its width and half its height. */
  ringRx: 10,
  ringRy: 3,
  /** A card changes form in this long. */
  unfoldMs: 180
});

export const CARD_FORM = Object.freeze({ chip: 0, full: 1, open: 2 });

/** One card pixel in picture pixels: 1 for a picture about 540 rows on its shorter side (a 1080p display at the default fraction), 2 for twice that. */
export function cardScale(pictureW: number, pictureH: number): number {
  return Math.max(1, Math.round(Math.min(pictureW, pictureH) / 540));
}

/** The card's width for a picture `pictureW` card pixels across. */
export function cardWidth(pictureW: number): number {
  return pictureW >= 600 ? CARD.w : CARD.narrowW;
}

export function formWidth(form: number, w: number, pictureW: number): number {
  return form === CARD_FORM.open ? Math.min(CARD.openW, Math.max(w, pictureW - 16)) : w;
}
export function formHeight(form: number): number {
  return form === CARD_FORM.open ? CARD.openH : form === CARD_FORM.full ? CARD.fullH : CARD.chipH;
}

/**
 * Which form a card takes. Rising, it is a chip that opens as it climbs; the one in focus opens to
 * its excerpt; one being worked on, just created, near, or anywhere inside (where all eight are at
 * reading distance) shows its strip; a far one is its name alone. `was` gives the near test a little
 * memory, so a card on the boundary does not flap.
 */
export function formOf(o: { lifted: number; focused: boolean; strip: CardStrip; near: number; stage: number; was: number }): number {
  if (o.lifted < 0.4) return CARD_FORM.chip;
  if (o.focused && o.lifted >= 1) return CARD_FORM.open;
  if (o.strip !== 'idle' || o.stage >= 0.5) return CARD_FORM.full;
  return o.near >= (o.was >= CARD_FORM.full ? 0.42 : 0.52) ? CARD_FORM.full : CARD_FORM.chip;
}

/** A size on its way from `from` to `to`, `ms` after it began to change: whole pixels, eased out. */
export function sizeAt(from: number, to: number, ms: number): number {
  const k = 1 - Math.pow(1 - clamp01(ms / CARD.unfoldMs), 3);
  return Math.round(from + (to - from) * k);
}

/**
 * How far a layer `gap` world units behind (positive) or in front of (negative) a card is shifted on
 * the picture: what perspective gives a plane that far from one at view depth `w`, for a card at NDC
 * coordinate `ndc` on a picture `half` pixels to its middle. Whole pixels, never more than four.
 */
export function parallaxPx(ndc: number, half: number, w: number, gap: number): number {
  if (!(w > 1e-6)) return 0;
  return Math.max(-4, Math.min(4, Math.round((-ndc * half * gap) / w))) + 0;
}

/* ────────────────────────── the refresh, read off the clock ────────────────────────── */

export const SWEEP_MS = 2600;
const hash2 = (a: number, b: number): number => {
  let h = (Math.imul(a | 0, 0x8da6b343) ^ Math.imul(b | 0, 0xd8163841)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12;
  return h >>> 0;
};

/** The card row the refresh is on at simulation time `t`, or one outside the card while it is between passes. */
export function sweepRow(slot: number, t: number, h: number, reduced: boolean): number {
  if (reduced) return -99;
  const phase = (((t + slot * 733) % SWEEP_MS) + SWEEP_MS) % SWEEP_MS;
  return Math.floor((phase / SWEEP_MS) * (h + 28)) - 6;
}

/** The row that has dropped out at `t`, or -1: about one twelfth of a second in every eight. */
export function dropoutRow(slot: number, t: number, h: number, reduced: boolean): number {
  if (reduced || h < 4) return -1;
  const tick = Math.floor(t / 83);
  const r = hash2(slot + 1, tick);
  return r % 97 === 0 ? 1 + ((r >>> 8) % (h - 2)) : -1;
}

/* ────────────────────────── ink ────────────────────────── */

/** Which plane of a card a primitive is on: behind the plate, the plate, what is written on it, in front. */
export const LAYER = Object.freeze({ back: 0, plate: 1, face: 2, front: 3 });
/** How a primitive is filled: flat; striped by row (the interlace); or covered to a fraction by the ordered matrix. */
export const STYLE = Object.freeze({ flat: 0, interlace: 1, cover: 2 });

/** Floats per primitive: x, y, w, h, glyph (-1 a rectangle), intensity, knock-out, style, coverage, layer. */
export const INK_FLOATS = 10;

/** A list of rectangles and glyphs in card pixels (origin top left, y down). Reused every frame. */
export class CardInk {
  data: Float32Array;
  n = 0;
  constructor(prims = 1024) { this.data = new Float32Array(prims * INK_FLOATS); }
  reset(): void { this.n = 0; }
  get count(): number { return this.n / INK_FLOATS; }

  private put(x: number, y: number, w: number, h: number, glyph: number, i: number, knock: number, style: number, cover: number, layer: number): void {
    if (w <= 0 || h <= 0) return;
    if (this.n + INK_FLOATS > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    let n = this.n;
    d[n++] = x; d[n++] = y; d[n++] = w; d[n++] = h; d[n++] = glyph; d[n++] = i; d[n++] = knock; d[n++] = style; d[n++] = cover; d[n++] = layer;
    this.n = n;
  }

  rect(layer: number, x: number, y: number, w: number, h: number, i: number, knock = 0, style: number = STYLE.flat, cover = 1): void {
    this.put(x, y, w, h, -1, i, knock, style, cover, layer);
  }

  glyph(layer: number, x: number, y: number, index: number, i: number): void {
    this.put(x, y, GLYPH_W, GLYPH_H, index, i, 0, STYLE.flat, 1, layer);
  }

  /** Up to `max` characters of `s` from (x, y). Returns the pixels it took. */
  text(layer: number, x: number, y: number, s: string, i: number, max: number = s.length): number {
    const n = Math.min(s.length, Math.max(0, max));
    for (let k = 0; k < n; k++) {
      const code = s.charCodeAt(k);
      if (code !== 32) this.glyph(layer, x + k * GLYPH_W, y, glyphIndex(code), i);
    }
    return n * GLYPH_W;
  }

  /** A whole number, 0 to 999, from (x, y), with no string made. Returns the pixels it took. */
  number(layer: number, x: number, y: number, value: number, i: number): number {
    const v = Math.max(0, Math.min(999, Math.floor(value)));
    const digits = v >= 100 ? 3 : v >= 10 ? 2 : 1;
    let div = digits === 3 ? 100 : digits === 2 ? 10 : 1;
    for (let k = 0; k < digits; k++) {
      this.glyph(layer, x + k * GLYPH_W, y, 16 + (Math.floor(v / div) % 10), i);
      div /= 10;
    }
    return digits * GLYPH_W;
  }

  /** A bitmap written as rows of `#`, runs merged into one rectangle each. */
  bitmap(layer: number, x: number, y: number, rows: readonly string[], i: number): void {
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      let c = 0;
      while (c < row.length) {
        if (row.charCodeAt(c) !== 35) { c++; continue; }
        let e = c + 1;
        while (e < row.length && row.charCodeAt(e) === 35) e++;
        this.rect(layer, x + c, y + r, e - c, 1, i);
        c = e;
      }
    }
  }
}

/** How bright each part of a card is before its depth is taken off: the post pass turns these into blues. */
export const CARD_LIGHT = Object.freeze({
  /** The plate: its bright rows; the interlace takes the others down to `plateDim` of it. */
  plate: 0.13,
  plateDim: 0.4,
  /** How much of what is behind the plate it puts out. */
  knock: 0.86,
  titleBand: 0.09,
  edgeLit: 0.95,
  edgeSide: 0.7,
  edgeShade: 0.36,
  text: 1,
  textSoft: 0.8,
  textDim: 0.58,
  bracket: 0.92,
  bracketIdle: 0.6,
  echo: 0.2,
  cone: 0.36,
  ringNear: 0.9,
  ringFar: 0.42,
  /** What the refresh adds to the plate's row, and takes from the row that drops out. */
  sweep: 0.2
});

/** What `layoutCard` draws. Filled by the layer; nothing in it is made per frame but numbers. */
export interface CardFace {
  slot: number;
  /** The name cut for the card's width, and for the open card's. */
  title: string;
  longTitle: string;
  icon: CardIcon;
  strip: CardStrip;
  label: string;
  /** Touches folded into this card by the director: shown as `+N`. */
  burst: number;
  /** How long it has been in this state, and since it was last touched, ms of simulation time. */
  stateMs: number;
  idleMs: number;
  /** Its size now, card pixels, and whether it is on its way to the open form. */
  w: number;
  h: number;
  open: boolean;
  /** Still changing size: the leading edge is lit. */
  unfolding: boolean;
  excerpt: CardExcerpt | null;
  /** The folder it is in, cut for the open card. */
  where: string;
  /** Its place on the orbit, relative to the card's left edge, and how far below the card's bottom edge (`CARD.rise`, less where the picture's edge pushes the card down); with `based`, the ring and the cone are drawn. */
  baseX: number;
  rise: number;
  based: boolean;
  /** Simulation time, ms. */
  t: number;
  reduced: boolean;
}

const BARS = 9;
const BAR_PITCH = 3;
const RING: readonly (readonly [number, number, number, number])[] = [
  // dy, then the lit columns either side of the middle: from a to b, mirrored. dy -3 and 3 are one run across.
  [-3, -4, 4, 0], [-2, 5, 8, 1], [-1, 9, 10, 1], [0, 10, 10, 1], [1, 9, 10, 1], [2, 5, 8, 1], [3, -4, 4, 0]
];

function meter(f: CardFace, out: CardInk, x: number, yBase: number, bars: number): void {
  const L = LAYER.face;
  for (let k = 0; k < bars; k++) {
    let h = 1;
    let i = 0.22;
    if (f.strip === 'read') {
      // A comet of three bars sweeping left to right: what is in the file coming out.
      const head = f.reduced ? bars - 1 : Math.floor(f.stateMs / 90) % (bars + 3);
      const d = head - k;
      h = d === 0 ? 9 : d === 1 ? 6 : d === 2 ? 4 : 3;
      i = d === 0 ? 1 : d === 1 ? 0.72 : d === 2 ? 0.5 : 0.34;
    } else if (f.strip === 'write') {
      // An equaliser: every bar its own height, changed nine times a second.
      h = 2 + (hash2(k + 1 + f.slot * 16, f.reduced ? 7 : Math.floor(f.stateMs / 110)) % 8);
      i = 0.92;
    } else if (f.strip === 'new') {
      // Every bar lit; it blinks for the first three seconds, then holds.
      const blink = !f.reduced && f.stateMs < 3000 && Math.floor(f.stateMs / 250) % 2 === 1;
      h = 9;
      i = blink ? 0.3 : 0.86;
    } else {
      // Idle: a bar goes out every six seconds since it was last touched.
      const lit = bars - Math.min(bars, Math.floor(f.idleMs / 6000));
      h = k < lit ? 3 : 1;
      i = k < lit ? 0.42 : 0.2;
    }
    out.rect(L, x + k * BAR_PITCH, yBase - h, 2, h, i);
  }
}

/**
 * One card, as rectangles and glyphs in its own pixels (origin its top left corner, y down), far
 * layer first. Everything is a whole number. The ring and the cone hang below the card, down to its
 * place on the orbit at (baseX, h + rise).
 */
export function layoutCard(f: CardFace, out: CardInk): void {
  const W = f.w, H = f.h;
  if (W < 8 || H < 6) return;
  const C = CARD, G = CARD_LIGHT;
  const active = f.strip === 'read' || f.strip === 'write';
  const lit = active || f.strip === 'new';

  // Behind: an echo of the frame.
  out.rect(LAYER.back, 0, 0, W, 1, G.echo);
  out.rect(LAYER.back, 0, H - 1, W, 1, G.echo);
  out.rect(LAYER.back, 0, 1, 1, H - 2, G.echo);
  out.rect(LAYER.back, W - 1, 1, 1, H - 2, G.echo);

  // The projection: a base ring on the orbit, and the cone up to the card, thinning as it rises.
  if (f.based) {
    const by = H + f.rise;
    for (let y = H + 1; y <= by - C.ringRy - 1; y++) {
      const k = (y - H) / f.rise;
      const x0 = Math.round(6 + (f.baseX - C.ringRx + 2 - 6) * k);
      const x1 = Math.round(W - 6 + (f.baseX + C.ringRx - 2 - (W - 6)) * k);
      out.rect(LAYER.plate, x0, y, x1 - x0, 1, G.cone * (0.55 + 0.45 * k), 0, STYLE.cover, 0.18 + 0.42 * k);
    }
    for (const [dy, a, b, split] of RING) {
      const i = (dy > 0 ? G.ringNear : dy < 0 ? G.ringFar : (G.ringNear + G.ringFar) / 2) * (lit ? 1 : 0.8);
      if (split) { out.rect(LAYER.face, f.baseX - b, by + dy, b - a + 1, 1, i); out.rect(LAYER.face, f.baseX + a, by + dy, b - a + 1, 1, i); }
      else out.rect(LAYER.face, f.baseX + a, by + dy, b - a + 1, 1, i);
    }
    out.rect(LAYER.face, f.baseX, by, 1, 1, 1);
    // Being worked on: a second, dotted ring outside the first.
    if (active) {
      out.rect(LAYER.face, f.baseX - C.ringRx - 3, by, 2, 1, G.ringNear, 0, STYLE.cover, 0.5);
      out.rect(LAYER.face, f.baseX + C.ringRx + 2, by, 2, 1, G.ringNear, 0, STYLE.cover, 0.5);
      out.rect(LAYER.face, f.baseX - 6, by + C.ringRy + 2, 13, 1, G.ringNear, 0, STYLE.cover, 0.5);
    }
  }

  // The plate: it puts out most of what is behind it, and is striped by row.
  out.rect(LAYER.plate, 0, 0, W, H, G.plate, G.knock, STYLE.interlace, G.plateDim);
  out.rect(LAYER.plate, 1, 1, W - 2, Math.min(H - 2, C.titleH - 2), G.titleBand);

  // Edge light: lit from the upper left.
  out.rect(LAYER.face, 0, 0, W, 1, G.edgeLit);
  out.rect(LAYER.face, 0, 1, 1, H - 2, G.edgeSide);
  out.rect(LAYER.face, W - 1, 1, 1, H - 2, G.edgeShade);
  out.rect(LAYER.face, 0, H - 1, W, 1, G.edgeShade);

  // The title: the icon, the name, and what was folded into it.
  out.bitmap(LAYER.face, C.pad + 2, 4, f.icon.rows, lit ? G.text : G.textSoft);
  let right = W - C.pad;
  if (f.burst > 0 && W >= 60) {
    const digits = f.burst >= 100 ? 3 : f.burst >= 10 ? 2 : 1;
    right -= (digits + 1) * GLYPH_W;
    out.glyph(LAYER.face, right, 2, glyphIndex(43), G.text);
    out.number(LAYER.face, right + GLYPH_W, 2, f.burst, G.text);
    right -= 3;
  }
  const nameX = C.pad + C.icon + 3;
  const title = f.open && W >= C.w + 28 ? f.longTitle : f.title;
  out.text(LAYER.face, nameX, 2, title, G.text, Math.floor((right - nameX) / GLYPH_W));

  // The strip: what is happening to it.
  const y0 = C.titleH;
  if (H >= y0 + C.stripH) {
    out.rect(LAYER.face, 1, y0 - 1, W - 2, 1, 0.42, 0, STYLE.cover, 0.5);
    const tagW = f.icon.tag.length * GLYPH_W;
    const labelW = f.label.length * GLYPH_W;
    const room = W - 2 * C.pad - labelW - tagW - 8;
    const bars = Math.max(0, Math.min(BARS, Math.floor((room + 1) / BAR_PITCH)));
    if (bars >= 3) meter(f, out, C.pad, y0 + 11, bars);
    const labelX = C.pad + (bars >= 3 ? bars * BAR_PITCH + 2 : 0);
    const blink = f.strip === 'new' && !f.reduced && f.stateMs < 3000 && Math.floor(f.stateMs / 250) % 2 === 1;
    out.text(LAYER.face, labelX, y0 + 1, f.label, f.strip === 'idle' ? G.textDim : blink ? G.textDim : G.text);
    if (labelX + labelW + 4 <= W - C.pad - tagW) out.text(LAYER.face, W - C.pad - tagW, y0 + 1, f.icon.tag, f.strip === 'idle' ? G.textDim : G.textSoft);
    // The foot: a shuttle running back and forth while it is being worked on.
    if (active && H >= C.fullH) {
      const span = W - 2 * C.pad - 8;
      const k = f.reduced ? 0.5 : (f.stateMs % 1400) / 1400;
      const pos = Math.round(span * (k < 0.5 ? k * 2 : 2 - k * 2));
      out.rect(LAYER.face, C.pad + (f.strip === 'write' ? span - pos : pos), y0 + C.stripH - 1, 8, 1, G.text);
    }
  }

  // The excerpt: the file's own lines, or that they are not shown.
  if (f.open && f.excerpt && H > C.fullH + C.lineH) {
    const e = f.excerpt;
    const top = C.fullH + 1;
    const cols = Math.floor((W - 2 * C.pad - 2) / GLYPH_W);
    out.rect(LAYER.face, 1, C.fullH - 2, W - 2, 1, 0.42, 0, STYLE.cover, 0.5);
    if (e.shown) {
      for (let r = 0; r < e.lines.length; r++) {
        const y = top + r * C.lineH;
        if (y + GLYPH_H > H - 2) break;
        const marked = r === e.mark;
        if (marked) out.rect(LAYER.face, 1, y, 1, GLYPH_H, G.text);
        out.text(LAYER.face, C.pad + 2, y, e.lines[r]!, marked ? G.text : G.textSoft, cols);
      }
    } else {
      if (top + GLYPH_H <= H - 2) out.text(LAYER.face, C.pad + 2, top, e.note, G.textSoft, cols);
      // Withheld: a field of the ordered dither where the lines would be, a quarter covered.
      const y = top + C.lineH + 2;
      const h = Math.min(H - 2, C.openH - C.lineH - 6) - y;
      if (h > 0) out.rect(LAYER.plate, C.pad, y, W - 2 * C.pad, h, 0.26, 0, STYLE.cover, 0.25);
    }
    const metaY = C.openH - C.lineH - 1;
    if (metaY + GLYPH_H <= H - 1) {
      out.rect(LAYER.face, 1, metaY - 2, W - 2, 1, 0.42, 0, STYLE.cover, 0.5);
      out.text(LAYER.face, C.pad + 2, metaY, f.where, G.textDim, cols);
    }
  }

  // The leading edge of a card that is opening or closing.
  if (f.unfolding && H > 4) out.rect(LAYER.face, 1, H - 2, W - 2, 1, G.edgeLit);

  // The row that has dropped out this twelfth of a second.
  const gone = dropoutRow(f.slot, f.t, H, f.reduced);
  if (gone > 0) out.rect(LAYER.face, 1, gone, W - 2, 1, 0.02, 1);

  // In front: brackets standing off the corners. The open card's breathe in and out by a pixel.
  const o = f.open && !f.reduced && Math.floor(f.t / 600) % 2 === 1 ? 3 : 2;
  const b = lit || f.open ? G.bracket : G.bracketIdle;
  out.rect(LAYER.front, -o, -o, 5, 1, b); out.rect(LAYER.front, -o, -o + 1, 1, 4, b);
  out.rect(LAYER.front, W + o - 5, -o, 5, 1, b); out.rect(LAYER.front, W + o - 1, -o + 1, 1, 4, b);
  out.rect(LAYER.front, -o, H + o - 1, 5, 1, b); out.rect(LAYER.front, -o, H + o - 5, 1, 4, b);
  out.rect(LAYER.front, W + o - 5, H + o - 1, 5, 1, b); out.rect(LAYER.front, W + o - 1, H + o - 5, 1, 4, b);
}

/**
 * A slot's base ring with nothing on it yet: kept for the file on its way up. Dotted, and it blinks
 * four times a second. Its origin is the place on the orbit itself.
 */
export function layoutPad(out: CardInk, t: number, reduced: boolean): void {
  const on = reduced || Math.floor(t / 125) % 2 === 0;
  const G = CARD_LIGHT;
  for (const [dy, a, b, split] of RING) {
    const i = (dy > 0 ? G.ringNear : dy < 0 ? G.ringFar : (G.ringNear + G.ringFar) / 2) * (on ? 1 : 0.45);
    if (split) { out.rect(LAYER.face, -b, dy, b - a + 1, 1, i, 0, STYLE.cover, 0.5); out.rect(LAYER.face, a, dy, b - a + 1, 1, i, 0, STYLE.cover, 0.5); }
    else out.rect(LAYER.face, a, dy, b - a + 1, 1, i, 0, STYLE.cover, 0.5);
  }
  if (on) out.rect(LAYER.face, 0, 0, 1, 1, 1);
}
