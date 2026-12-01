/**
 * The Workbench's visual language for files and places (docs/14-WORKBENCH.md § The world): what a
 * file's slot on the wall looks like, as data. No WebGL here; src/renderer/hologram/world-layer.ts
 * draws it.
 *
 * It is written in the hologram's own material (docs/02): one-bit bitmaps on the pixel grid, drawn
 * at whole multiples, lit in the palette's blues by the same dither as everything else. Nothing
 * here has a colour. Three things are read from a tile at a glance:
 *
 *   WHAT IT IS    the ICON, 7 x 7, one per `HoloGlyph` (globe-atlas.ts): source code by language
 *                 family, markup, prose, a typeset page, data, settings, picture, sound, film, model,
 *                 archive, program, font, notebook, log, secret, and the places: folder, repo, drive.
 *                 Too far away for 7 x 7 it falls back to a 5 x 5 MINI of its class, then to a point.
 *   WHERE IT IS   the FRAME round the icon, 11 x 11: every country has its own motif (corner
 *                 brackets, bars, ticks), chosen so that no two countries that touch share one. Two
 *                 files of the same type in different repos are the same icon in different frames.
 *                 Under the tiles the country's ground carries one of four TINTS (dither densities),
 *                 coloured like a political map so neighbours differ.
 *   HOW IT IS     its STATE: how long since it was touched (four steps of brightness), being read
 *                 (a line sweeps down it), being written (it blinks), hovered (an inner frame),
 *                 selected (inverted), and BROKEN: a path that no longer resolves is struck through
 *                 and half its pixels are knocked out. It is shown broken, never hidden.
 *
 * Pure. The atlas is one small array of bytes, baked once (`bakeAtlas`), every bitmap at a fixed
 * place in it: the icons, minis and frames written out below, and the label font, which is
 * Departure Mono's own 7 x 14 pixels read out of the font file by tools/workbench-font-bake.mjs
 * (a canvas on Windows will not give them back: it smears every stem across three columns).
 *
 * Since 2026-11-30 a tile says two more things (docs/14-WORKBENCH-IDEAS.md § 4, and "whose map: all of
 * it"):
 *
 *   HOW LONG AGO  its FILL: the 9 x 9 behind the icon carries how recently the file was used, in the
 *                 five steps of workbench-age.ts, as how many cells of a 4 x 4 mask are lit.
 *   WHOSE TOUCH   three small SIGNS in the corners of that 9 x 9 (`TOUCH_SIGNS`): an agent wrote it,
 *                 it changed on disk with no agent's write to explain it, a board node is bound to it.
 *                 Each is there only when the map says so: a map that carries none draws none.
 */
import { HOLO_GLYPHS, type HoloGlyph } from './globe-atlas.js';
import { AGE_LOOK, fillLit } from './workbench-age.js';

/* ────────────────────────── sizes ────────────────────────── */

/** An icon's side, pixels. */
export const ICON = 7;
/** A mini's side: the class of thing, for a slot too small to hold an icon. */
export const MINI = 5;
/** A framed tile's side: the frame's ring, a clear ring, the icon. */
export const TILE = 11;
/** An icon with a dark margin and no frame: the smallest thing that can be read as a kind. */
export const BARE = ICON + 2;

/* ────────────────────────── icons ────────────────────────── */

/** Seven rows of seven, `#` lit. */
export const ICON_ROWS: Record<HoloGlyph, readonly string[]> = {
  // Places.
  drive: [
    '.#####.',
    '#.....#',
    '.#####.',
    '#.....#',
    '#.....#',
    '#...#.#',
    '.#####.'
  ],
  repo: [
    '##...##',
    '##...##',
    '.#...#.',
    '.#..#..',
    '.###...',
    '##.....',
    '##.....'
  ],
  folder: [
    '###....',
    '#######',
    '#.....#',
    '#.....#',
    '#.....#',
    '#.....#',
    '#######'
  ],
  // Source code, by language family.
  'code-web': [
    '.##.##.',
    '.#...#.',
    '.#...#.',
    '#.....#',
    '.#...#.',
    '.#...#.',
    '.##.##.'
  ],
  'code-script': [
    '.##....',
    '...#...',
    '...#...',
    '..#.#..',
    '..#.#..',
    '.#...#.',
    '.#...##'
  ],
  'code-systems': [
    '.#.#.#.',
    '.#####.',
    '##...##',
    '.#...#.',
    '##...##',
    '.#####.',
    '.#.#.#.'
  ],
  'code-managed': [
    '.#.#...',
    '..#.#..',
    '.......',
    '#####..',
    '#...###',
    '#...#.#',
    '.#####.'
  ],
  'code-shell': [
    '.......',
    '#......',
    '.#.....',
    '..#....',
    '.#.....',
    '#..####',
    '.......'
  ],
  // Words.
  markup: [
    '....#..',
    '....#..',
    '.#.#.#.',
    '#..#..#',
    '.#.#.#.',
    '..#....',
    '..#....'
  ],
  doc: [
    '#######',
    '.......',
    '#####..',
    '.......',
    '#######',
    '.......',
    '###....'
  ],
  paper: [
    '#####..',
    '#...##.',
    '#....##',
    '#.##..#',
    '#.....#',
    '#.###.#',
    '#######'
  ],
  // Data and settings.
  data: [
    '#######',
    '#.#.#.#',
    '#######',
    '#.#.#.#',
    '#######',
    '#.#.#.#',
    '#######'
  ],
  config: [
    '..#....',
    '#######',
    '..#....',
    '.......',
    '....#..',
    '#######',
    '....#..'
  ],
  // Media.
  image: [
    '#######',
    '#.#...#',
    '#.....#',
    '#...#.#',
    '#..####',
    '#.#####',
    '#######'
  ],
  audio: [
    '....#..',
    '....#..',
    '..#.#..',
    '..#.#.#',
    '#.#.#.#',
    '#.#.#.#',
    '#.#.#.#'
  ],
  video: [
    '#......',
    '###....',
    '#####..',
    '#######',
    '#####..',
    '###....',
    '#......'
  ],
  model: [
    '..#####',
    '.#...##',
    '#####.#',
    '#...#.#',
    '#...###',
    '#...#..',
    '#####..'
  ],
  // The rest.
  archive: [
    '#######',
    '#######',
    '.......',
    '#######',
    '#.#.#.#',
    '#..#..#',
    '#######'
  ],
  exe: [
    '....##.',
    '...##..',
    '..##...',
    '.#####.',
    '...##..',
    '..##...',
    '.##....'
  ],
  font: [
    '..###..',
    '.#...#.',
    '.#...#.',
    '.#####.',
    '.#...#.',
    '.#...#.',
    '###.###'
  ],
  notebook: [
    '#.#####',
    '..#...#',
    '#.#.#.#',
    '..#...#',
    '#.#.#.#',
    '..#...#',
    '#.#####'
  ],
  log: [
    '.#####.',
    '#..#..#',
    '#..#..#',
    '#..##.#',
    '#.....#',
    '#.....#',
    '.#####.'
  ],
  secret: [
    '..###..',
    '.#...#.',
    '.#...#.',
    '#######',
    '###.###',
    '###.###',
    '#######'
  ],
  other: [
    '.......',
    '...#...',
    '..#.#..',
    '.#...#.',
    '..#.#..',
    '...#...',
    '.......'
  ]
};

/* ────────────────────────── minis: the class of thing ────────────────────────── */

export type GlyphClass = 'place' | 'code' | 'words' | 'data' | 'media' | 'binary' | 'other';
export const GLYPH_CLASSES: readonly GlyphClass[] = ['place', 'code', 'words', 'data', 'media', 'binary', 'other'];

export const GLYPH_CLASS: Record<HoloGlyph, GlyphClass> = {
  drive: 'place', repo: 'place', folder: 'place',
  'code-web': 'code', 'code-script': 'code', 'code-systems': 'code', 'code-managed': 'code', 'code-shell': 'code',
  markup: 'words', doc: 'words', paper: 'words',
  data: 'data', config: 'data', notebook: 'data', log: 'data',
  image: 'media', audio: 'media', video: 'media', model: 'media',
  archive: 'binary', exe: 'binary', font: 'binary', secret: 'binary',
  other: 'other'
};

/** Five rows of five. */
export const MINI_ROWS: Record<GlyphClass, readonly string[]> = {
  place: ['##...', '#####', '#...#', '#...#', '#####'],
  code: ['.....', '.#.#.', '#...#', '.#.#.', '.....'],
  words: ['#####', '.....', '###..', '.....', '#####'],
  data: ['#####', '#.#.#', '#####', '#.#.#', '#####'],
  media: ['#....', '###..', '#####', '###..', '#....'],
  binary: ['#####', '#####', '##.##', '#####', '#####'],
  other: ['.....', '..#..', '.###.', '..#..', '.....']
};

/* ────────────────────────── frames: where it is ────────────────────────── */

/**
 * A frame motif is which pixels of the tile's outer ring are lit. Written as the ring's four sides:
 * each a string of eleven, `#` lit, read left to right (top, bottom) and top to bottom (left, right).
 * Corners belong to top and bottom.
 */
export interface FrameMotif { name: string; top: string; bottom: string; left: string; right: string }

export const FRAME_MOTIFS: readonly FrameMotif[] = [
  { name: 'BRACKETS', top: '###.....###', bottom: '###.....###', left: '.##.....##.', right: '.##.....##.' },
  { name: 'RAILS', top: '###########', bottom: '###########', left: '...........', right: '...........' },
  { name: 'POSTS', top: '#.........#', bottom: '#.........#', left: '.#########.', right: '.#########.' },
  { name: 'BOX', top: '###########', bottom: '###########', left: '.#########.', right: '.#########.' },
  { name: 'DASHES', top: '#.#.#.#.#.#', bottom: '#.#.#.#.#.#', left: '.#.#.#.#.#.', right: '.#.#.#.#.#.' },
  { name: 'NORTH-WEST', top: '######.....', bottom: '.....######', left: '.#####.....', right: '.....#####.' },
  { name: 'NORTH-EAST', top: '.....######', bottom: '######.....', left: '.....#####.', right: '.#####.....' },
  { name: 'TICKS', top: '.....#.....', bottom: '.....#.....', left: '.....#.....', right: '.....#.....' },
  { name: 'SHELF', top: '...........', bottom: '###########', left: '.......###.', right: '.......###.' },
  { name: 'LINTEL', top: '###########', bottom: '...........', left: '.###.......', right: '.###.......' },
  { name: 'GATE', top: '####...####', bottom: '####...####', left: '...........', right: '...........' },
  { name: 'CROSSHAIR', top: '....###....', bottom: '....###....', left: '....###....', right: '....###....' }
];

/** The ring of a frame motif as eleven rows of eleven (the inside is clear). */
export function frameRows(m: FrameMotif): string[] {
  const rows: string[] = [];
  for (let y = 0; y < TILE; y++) {
    if (y === 0) { rows.push(m.top); continue; }
    if (y === TILE - 1) { rows.push(m.bottom); continue; }
    rows.push(`${m.left[y] === '#' ? '#' : '.'}${'.'.repeat(TILE - 2)}${m.right[y] === '#' ? '#' : '.'}`);
  }
  return rows;
}

/** The broken mark: struck through, over whatever the icon was. */
export const BROKEN_ROWS: readonly string[] = [
  '......#',
  '.....#.',
  '....#..',
  '...#...',
  '..#....',
  '.#.....',
  '#......'
];

/* ────────────────────────── whose touch ────────────────────────── */

/**
 * What a map can say of who touched a file (workbench-slots.ts `WorldEntry`), as the bits a tile's
 * instance carries. Bit 1 is `missing`, which was there before these.
 */
export const TOUCH = Object.freeze({
  missing: 1,
  /** An agent's session wrote or edited it. */
  agent: 2,
  /** It changed on disk and no agent's write explains it. */
  you: 4,
  /** A board node is bound to it. */
  node: 8,
  /** Both an agent and the disk: the agent's write is the OLDER of the two. */
  agentOlder: 16,
  /** Both: the change on disk is the older. */
  youOlder: 32
});

export type TouchWho = 'agent' | 'you' | 'node';

export interface TouchSign {
  who: TouchWho;
  /** The bits of `TOUCH`: it is there, and it is the older of two touches. */
  bit: number;
  older: number;
  /** In the tile's own 11 x 11 (row 0 at the top): the corner pixel, and the pixels of its arms. All on the clear ring round the icon. */
  corner: readonly [number, number];
  arms: readonly (readonly [number, number])[];
  /** For the legend beside a line of words: where the sign sits on a pin, seven rows of seven. */
  rows: readonly string[];
}

/**
 * The three signs. Each is a tick in a corner of the 9 x 9 the icon stands in, on the ring that is
 * otherwise clear, so no icon and no frame is ever drawn over: WHICH CORNER says who, and the shape
 * says it again (two short ticks, and one long one for the board's).
 *
 *   agent   upper right, five pixels       an agent's session wrote it
 *   you     lower left, five pixels        it changed on disk, and no agent's write explains it
 *   node    lower right, nine pixels       a board node is bound to this path
 *
 * The upper left is left free: docs/14-IDEAS keeps it for "changed since he looked".
 * When a file has both an agent's write and a change on disk, the OLDER of the two is drawn as its
 * corner pixel alone, so the whole tick is whoever touched it last.
 *
 * A sign stands in a NOTCH (`TOUCH_NOTCH`, `touchNotchAt`): the corner of the tile it is in, four
 * pixels square, is cleared of the frame and of the fill, so the tick has dark round it and reads on
 * the brightest tile on the wall (a file an agent has just written is one). Measured in stills: with
 * no notch a white tick against a white rail and a lit fill was one more bright pixel among many.
 */
export const TOUCH_SIGNS: readonly TouchSign[] = [
  { who: 'agent', bit: TOUCH.agent, older: TOUCH.agentOlder, corner: [9, 1], arms: [[8, 1], [7, 1], [9, 2], [9, 3]], rows: ['....###', '......#', '......#', '.......', '.......', '.......', '.......'] },
  { who: 'you', bit: TOUCH.you, older: TOUCH.youOlder, corner: [1, 9], arms: [[2, 9], [3, 9], [1, 8], [1, 7]], rows: ['.......', '.......', '.......', '.......', '#......', '#......', '###....'] },
  { who: 'node', bit: TOUCH.node, older: 0, corner: [9, 9], arms: [[8, 9], [7, 9], [6, 9], [5, 9], [9, 8], [9, 7], [9, 6], [9, 5]], rows: ['.......', '.......', '......#', '......#', '......#', '......#', '..#####'] }
];

/**
 * The instance's bits for what a map says of a file. Times are ms since epoch; a time that is not a
 * positive number is "not known", and so is a list with no node in it.
 */
export function touchBits(agentAt: number | undefined, youAt: number | undefined, nodes: readonly string[] | undefined): number {
  const agent = typeof agentAt === 'number' && agentAt > 0, you = typeof youAt === 'number' && youAt > 0;
  let bits = 0;
  if (agent) bits |= TOUCH.agent;
  if (you) bits |= TOUCH.you;
  if (nodes !== undefined && nodes.length > 0) bits |= TOUCH.node;
  if (agent && you && agentAt! !== youAt!) bits |= agentAt! < youAt! ? TOUCH.agentOlder : TOUCH.youOlder;
  return bits;
}

/** The side of the notch a sign stands in: this many pixels of the tile's corner, each way. */
export const TOUCH_NOTCH = 4;

/**
 * Whether pixel (x, y) of the tile's 11 x 11 is in the notch of a sign that is there: the frame is
 * not drawn there and neither is the fill. (The icon is: no sign ever takes a pixel of it.)
 */
export function touchNotchAt(x: number, y: number, bits: number): boolean {
  for (const sign of TOUCH_SIGNS) {
    if ((bits & sign.bit) === 0) continue;
    const right = sign.corner[0] > TILE / 2, low = sign.corner[1] > TILE / 2;
    if ((right ? x >= TILE - TOUCH_NOTCH : x < TOUCH_NOTCH) && (low ? y >= TILE - TOUCH_NOTCH : y < TOUCH_NOTCH)) return true;
  }
  return false;
}

/** Whether pixel (x, y) of the tile's 11 x 11 is part of a sign, for a file with these `TOUCH` bits: the rule the fragment shader runs. */
export function touchSignAt(x: number, y: number, bits: number): boolean {
  for (const sign of TOUCH_SIGNS) {
    if ((bits & sign.bit) === 0) continue;
    if (x === sign.corner[0] && y === sign.corner[1]) return true;
    if ((bits & sign.older) !== 0) continue;
    for (const arm of sign.arms) if (x === arm[0] && y === arm[1]) return true;
  }
  return false;
}

/* ────────────────────────── the atlas ────────────────────────── */

export const ATLAS_W = 128;
export const ATLAS_H = 176;
/** Icons: sixteen to a row, an 8 pixel pitch, from the top. */
export const ICON_PITCH = 8;
export const ICON_PER_ROW = 16;
export const ICON_Y = 0;
/** Minis: one row. */
export const MINI_Y = 24;
/** The broken mark sits in the minis' row, at the far end. */
export const BROKEN_X = 120;
export const BROKEN_Y = 24;
/** Frames: ten to a row, a 12 pixel pitch. */
export const FRAME_PITCH = 12;
export const FRAME_PER_ROW = 10;
export const FRAME_Y = 36;
/** The font: sixteen cells to a row, 8 x 16 each, ASCII 32 to 126; a glyph's 7 x 14 sits one row down in its cell. */
export const FONT_Y = 64;
export const FONT_CELL_W = 8;
export const FONT_CELL_H = 16;
export const FONT_PER_ROW = 16;
export const FONT_FIRST = 32;
export const FONT_LAST = 126;
/**
 * Under the font (2026-11-30), one row of 7 x 7 cells on the icons' pitch: the fill's five swatches
 * (0 to 4 quarters), then the three signs' legends, in `TOUCH_SIGNS`' order. For the lens's words.
 */
export const EXTRA_Y = 160;
export const SWATCHES = 5;

export const swatchOrigin = (quarters: number): [number, number] => [Math.max(0, Math.min(SWATCHES - 1, quarters)) * ICON_PITCH, EXTRA_Y];
export const signOrigin = (index: number): [number, number] => [(SWATCHES + index) * ICON_PITCH, EXTRA_Y];

/** A fill of `quarters` quarters as a legend: a box, and inside it the fill's own mask (workbench-age.ts `fillLit`). Seven rows of seven. */
export function swatchRows(quarters: number): string[] {
  const rows: string[] = [];
  for (let y = 0; y < ICON; y++) {
    let row = '';
    for (let x = 0; x < ICON; x++) row += x === 0 || y === 0 || x === ICON - 1 || y === ICON - 1 || fillLit(x - 1, y - 1, quarters) ? '#' : '.';
    rows.push(row);
  }
  return rows;
}

export const iconOrigin = (index: number): [number, number] => [(index % ICON_PER_ROW) * ICON_PITCH, ICON_Y + Math.floor(index / ICON_PER_ROW) * ICON_PITCH];
export const miniOrigin = (index: number): [number, number] => [index * ICON_PITCH, MINI_Y];
export const frameOrigin = (index: number): [number, number] => [(index % FRAME_PER_ROW) * FRAME_PITCH, FRAME_Y + Math.floor(index / FRAME_PER_ROW) * FRAME_PITCH];
/** The cell of a character; anything outside printable ASCII is `?`. */
export function fontOrigin(code: number): [number, number] {
  const c = code >= FONT_FIRST && code <= FONT_LAST ? code - FONT_FIRST : 63 - FONT_FIRST;
  return [(c % FONT_PER_ROW) * FONT_CELL_W, FONT_Y + Math.floor(c / FONT_PER_ROW) * FONT_CELL_H];
}

// font:begin (written by tools/workbench-font-bake.mjs from assets/fonts/DepartureMono-Regular.otf; do not edit by hand)
/** Departure Mono at 11 px: columns and rows of a glyph's cell, and the last row above the baseline. */
export const FONT_COLS = 7;
export const FONT_ROWS = 14;
export const FONT_BASE = 10;
/** ASCII 32 to 126, one string a glyph: two hex digits a row, top row first, the leftmost pixel the highest of seven bits. */
export const FONT_BITS: readonly string[] = [
  '0000000000000000000000000000', '0000000808080808080008000000', '0000001414140000000000000000', '0000000a0a3f14147e2828000000',
  '0000081c2a281c0a0a2a1c080000', '0000001129120408122522000000', '0000001824201126242418000000', '0000000808080000000000000000',
  '0000040810101010101008040000', '0000100804040404040408100000', '000000082a1c2a08000000000000', '000000000008083e080800000000',
  '0000000000000000000808100000', '000000000000001c000000000000', '0000000000000000000808000000', '0000020204040808101020200000',
  '0000001c22262a3222221c000000', '000000083808080808083e000000', '0000001c2202040810203e000000', '0000001c22020c0202221c000000',
  '000000060a1222223e0202000000', '0000003e20203c0202221c000000', '0000001c22203c2222221c000000', '0000003e02020408101010000000',
  '0000001c22221c2222221c000000', '0000001c2222221e02221c000000', '0000000000080800000808000000', '0000000000080800000808100000',
  '0000000004081020100804000000', '0000000000003e003e0000000000', '0000000010080402040810000000', '0000001c22020408080008000000',
  '0000001c22021a2a2a2a14000000', '000000081422223e222222000000', '0000003c22223c2222223c000000', '0000001c2220202020221c000000',
  '0000003c2222222222223c000000', '0000003e20203c2020203e000000', '0000003e20203c20202020000000', '0000001c2220202622221c000000',
  '0000002222223e22222222000000', '0000003e0808080808083e000000', '0000000e0202020202221c000000', '0000002224283824242222000000',
  '000000202020202020203e000000', '0000002222362a2a222222000000', '0000002222322a26222222000000', '0000001c2222222222221c000000',
  '0000003c2222223c202020000000', '0000001c2222222222221c060000', '0000003c2222223c242222000000', '0000001c22201c0202221c000000',
  '0000003e08080808080808000000', '000000222222222222221c000000', '0000002222222222141408000000', '0000002222222a2a141414000000',
  '0000002222140814222222000000', '0000002222221408080808000000', '0000003e0204081020203e000000', '00001c10101010101010101c0000',
  '0000202010100808040402020000', '00001c04040404040404041c0000', '0000000814000000000000000000', '000000000000000000003e000000',
  '0000100800000000000000000000', '00000000001c021e22261a000000', '00000020202c322222322c000000', '00000000001c222020221c000000',
  '00000002021a262222261a000000', '00000000001c223e20221c000000', '0000000e103e101010103c000000', '00000000001a262222261a021c00',
  '00000020202c3222222222000000', '000000080038080808083e000000', '00000004001c0404040404241800', '0000002020222428382422000000',
  '000000380808080808083e000000', '0000000000342a2a2a2a2a000000', '00000000002c3222222222000000', '00000000001c222222221c000000',
  '00000000002c322222322c202000', '00000000001a262222261a020200', '000000000036181010103c000000', '00000000001c221c02221c000000',
  '00000010103e101010120c000000', '000000000022222222261a000000', '0000000000222222141408000000', '00000000002a2a2a2a2a16000000',
  '0000000000221408142222000000', '0000000000222222141408083000', '00000000003e040810203e000000', '00000c10101060101010100c0000',
  '0000080808080808080808080000', '0000180404040304040404180000', '000000000000102a040000000000'
];
// font:end

/** Pixels from one letter to the next, a capital's height, and from one line of a label to the next, at 1x. */
export const FONT_ADVANCE = FONT_COLS;
export const FONT_CAP = 8;
export const FONT_LINE = 12;
/** The row of a font CELL that holds the last row of a capital (the glyph sits one row down in its cell). */
export const FONT_CELL_BASE = FONT_BASE + 1;

export const glyphIndex = (glyph: HoloGlyph): number => Math.max(0, HOLO_GLYPHS.indexOf(glyph));
export const classIndex = (glyph: HoloGlyph): number => GLYPH_CLASSES.indexOf(GLYPH_CLASS[glyph]);

function stamp(data: Uint8Array, rows: readonly string[], x0: number, y0: number): void {
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y]!;
    for (let x = 0; x < row.length; x++) if (row[x] === '#') data[(y0 + y) * ATLAS_W + x0 + x] = 255;
  }
}

/**
 * Every bitmap of the language in one array: ATLAS_W x ATLAS_H bytes, 255 lit, 0 clear, row 0 at the
 * TOP: the icons, the minis, the broken mark, the frames, the font, and under it the legends.
 */
export function bakeAtlas(): Uint8Array {
  const data = new Uint8Array(ATLAS_W * ATLAS_H);
  HOLO_GLYPHS.forEach((glyph, i) => stamp(data, ICON_ROWS[glyph], ...iconOrigin(i)));
  GLYPH_CLASSES.forEach((cls, i) => stamp(data, MINI_ROWS[cls], ...miniOrigin(i)));
  FRAME_MOTIFS.forEach((m, i) => stamp(data, frameRows(m), ...frameOrigin(i)));
  stamp(data, BROKEN_ROWS, BROKEN_X, BROKEN_Y);
  for (let q = 0; q < SWATCHES; q++) stamp(data, swatchRows(q), ...swatchOrigin(q));
  TOUCH_SIGNS.forEach((sign, i) => stamp(data, sign.rows, ...signOrigin(i)));
  FONT_BITS.forEach((bits, i) => {
    const [x0, y0] = fontOrigin(FONT_FIRST + i);
    for (let row = 0; row < FONT_ROWS; row++) {
      const line = parseInt(bits.slice(row * 2, row * 2 + 2), 16);
      for (let col = 0; col < FONT_COLS; col++) if (line & (1 << (FONT_COLS - 1 - col))) data[(y0 + 1 + row) * ATLAS_W + x0 + col] = 255;
    }
  });
  return data;
}

/** The pixels of one character as rows of `#` and `.`, for the tests and the eye. */
export function fontRows(char: string): string[] {
  const code = char.charCodeAt(0);
  const bits = FONT_BITS[(code >= FONT_FIRST && code <= FONT_LAST ? code : 63) - FONT_FIRST] ?? '';
  const out: string[] = [];
  for (let row = 0; row < FONT_ROWS; row++) out.push((parseInt(bits.slice(row * 2, row * 2 + 2), 16) || 0).toString(2).padStart(FONT_COLS, '0').replace(/0/g, '.').replace(/1/g, '#'));
  return out;
}

/* ────────────────────────── level of detail ────────────────────────── */

/**
 * What a slot is drawn as, by how many pixels there are between it and its neighbours on the
 * canvas. The same thresholds are written into the vertex shader (world-layer.ts), which makes the
 * choice per slot on the GPU; this is the same rule for the CPU and for the tests.
 */
export type TileTier = 'point' | 'dot' | 'mini' | 'bare' | 'tile';

export const TIER = Object.freeze({
  /** Below this the slot is one pixel. */
  dot: 3.5,
  /** From here a 5 x 5 mini of its class. */
  mini: 6.5,
  /** From here its 7 x 7 icon on a dark 9 x 9. */
  bare: 10,
  /** From here the framed 11 x 11 tile. */
  tile: 13.5,
  /** Every this many more pixels, the framed tile is drawn one whole multiple larger. */
  step: 12.5,
  /** Never larger than this multiple. */
  maxScale: 3
});

export interface TileLod { tier: TileTier; size: number; scale: number }

/** The tier, the tile's side in pixels and its whole-number scale for a slot `pitchPx` from its neighbours. */
export function tileLod(pitchPx: number): TileLod {
  if (!(pitchPx >= TIER.dot)) return { tier: 'point', size: 1, scale: 1 };
  if (pitchPx < TIER.mini) return { tier: 'dot', size: 2, scale: 1 };
  if (pitchPx < TIER.bare) return { tier: 'mini', size: MINI, scale: 1 };
  if (pitchPx < TIER.tile) return { tier: 'bare', size: BARE, scale: 1 };
  const scale = Math.max(1, Math.min(TIER.maxScale, Math.floor(pitchPx / TIER.step)));
  return { tier: 'tile', size: TILE * scale, scale };
}

/** `tileLod(pitchPx).size` and nothing else: the tile's side in pixels, for the frame loop (it makes no object). */
export function tileSize(pitchPx: number): number {
  if (!(pitchPx >= TIER.dot)) return 1;
  if (pitchPx < TIER.mini) return 2;
  if (pitchPx < TIER.bare) return MINI;
  if (pitchPx < TIER.tile) return BARE;
  return TILE * Math.max(1, Math.min(TIER.maxScale, Math.floor(pitchPx / TIER.step)));
}

/* ────────────────────────── state ────────────────────────── */

export type TileState = 'untouched' | 'recent' | 'reading' | 'writing' | 'hovered' | 'selected' | 'broken';
export const TILE_STATES: readonly TileState[] = ['untouched', 'recent', 'reading', 'writing', 'hovered', 'selected', 'broken'];

/**
 * How bright a file is by how long ago it was last touched: steps, not a fade (docs/02: nothing
 * tweens). Seconds and the light each step gives; older than the last is `LIGHT.untouched`.
 */
export const RECENCY: readonly { withinS: number; light: number }[] = [
  { withinS: 120, light: 1 },
  { withinS: 900, light: 0.8 },
  { withinS: 3600, light: 0.6 }
];

export const LIGHT = Object.freeze({
  untouched: 0.42,
  /** The dark of a tile: nothing; the post pass's glass shows through. */
  ground: 0,
  /** A point too far to be anything else. */
  point: 0.7,
  /** The four tints of a country's ground, added under its tiles. */
  tints: [0.04, 0.08, 0.12, 0.16] as readonly number[],
  /** Borders: a country's outline, the line between two countries, the line between two provinces. */
  coast: 0.7,
  country: 1.0,
  province: 0.34,
  /** The hovered slot's own cell, and its country's outline while it is hovered. */
  cell: 1.1,
  hoverCountry: 0.55
});

/** Animation runs on the 12 fps timeline (docs/02): the frame counter for a time in ms. */
export const WORLD_FPS = 12;
export const worldTick = (ms: number): number => Math.floor((Math.max(0, ms) * WORLD_FPS) / 1000);

/** The light of a file last touched `ageS` seconds ago. */
export function recencyLight(ageS: number): number {
  if (!(ageS >= 0)) return RECENCY[0]!.light;
  for (const step of RECENCY) if (ageS < step.withinS) return step.light;
  return LIGHT.untouched;
}

/** Reading or writing, from what the activity feed says is happening to the file at the centre. */
export function activityOf(action: string | undefined | null): 'reading' | 'writing' | null {
  if (!action) return null;
  return action === 'edit' || action === 'write' ? 'writing' : 'reading';
}

export interface TileLook {
  /** Light of a lit pixel and of a clear one, 0..1. */
  on: number;
  off: number;
  /** Half the lit pixels are knocked out, in a checkerboard. */
  hatched: boolean;
  /** The broken mark is laid over the icon. */
  struck: boolean;
  /** The clear ring between the icon and the frame is lit: an inner frame. */
  inner: boolean;
  /** This row of the tile (0 at the top, in tile pixels) is inverted, or -1. */
  sweepRow: number;
}

/**
 * How a tile looks in a state at animation frame `tick`: the rule the fragment shader implements,
 * written once here so the contact sheet and the tests draw from the same table.
 *
 * `fill` is the quarters of its fill that are lit (workbench-age.ts `AGE_FILL`; 0, the default, is a
 * tile with none). An icon standing on a fill is never dimmer than `AGE_LOOK.inkFloor` for it: it
 * has to read on its ground. The fill itself is `tileFill`.
 */
export function tileLook(state: TileState, ageS: number, tick: number, rows: number = TILE, fill: number = 0): TileLook {
  const floor = AGE_LOOK.inkFloor[Math.max(0, Math.min(4, Math.floor(fill)))] ?? 0;
  const look: TileLook = { on: Math.max(recencyLight(ageS), floor), off: LIGHT.ground, hatched: false, struck: false, inner: false, sweepRow: -1 };
  switch (state) {
    case 'untouched': look.on = Math.max(LIGHT.untouched, floor); break;
    case 'recent': break;
    case 'reading': look.on = 1; look.sweepRow = ((tick % (rows + 3)) + (rows + 3)) % (rows + 3); if (look.sweepRow >= rows) look.sweepRow = -1; break;
    // Six frames a second: on for one, inverted for one.
    case 'writing': look.on = 1; if ((tick >> 1) & 1) { look.on = 0; look.off = 1; } break;
    case 'hovered': look.on = 1; look.inner = true; break;
    case 'selected': look.on = 0; look.off = 1; look.inner = true; break;
    case 'broken': look.hatched = true; look.struck = true; break;
  }
  return look;
}

/**
 * The light of a pixel of the tile that the icon, the frame and the signs leave CLEAR, at picture
 * pixel (x, y): the fill. `quarters` of the mask are lit at `AGE_LOOK.fill`; the rest, and every
 * clear pixel of a tile that is inverted (selected, or the dark half of the write's blink: `off` is
 * then the bright one), is `off`. Only the 9 x 9 the icon stands in is filled: the frame's ring keeps
 * its own ground, so a country's motif reads as it did.
 */
export function tileFill(x: number, y: number, quarters: number, on: number, off: number): number {
  return on > off && fillLit(x, y, quarters) ? Math.max(off, AGE_LOOK.fill) : off;
}

/* ────────────────────────── labels ────────────────────────── */

/** A label's text never runs longer than this many characters; the middle goes first. */
export const LABEL_MAX = 34;

/** `text` cut to `max` characters by taking out its middle: `workbench-sl..test.ts`. Upper case, printable ASCII. */
export function fitLabel(text: string, max: number = LABEL_MAX): string {
  const clean = text.toUpperCase().replace(/[^\x20-\x7e]/g, '?');
  if (clean.length <= max) return clean;
  if (max <= 4) return clean.slice(0, Math.max(0, max));
  const keep = max - 2;
  const tail = Math.min(Math.floor(keep / 2), Math.max(0, clean.length - clean.lastIndexOf('.')) + 4);
  return `${clean.slice(0, keep - tail)}..${clean.slice(clean.length - tail)}`;
}

export interface TileLabel {
  /** The file's name. */
  title: string;
  /** Where it is and what it is: `SKYNETOS / SRC · JS/TS`. */
  place: string;
  /** Set when the path no longer resolves: the board's words for it. */
  fault: string | null;
}

/** The two lines of a label, from names already worked out (workbench-borders.ts has the places). */
export function tileLabel(name: string, country: string, province: string | null, glyphName: string, missing: boolean): TileLabel {
  const where = province && province !== country ? `${country} / ${province}` : country;
  return {
    title: fitLabel(name),
    place: fitLabel(`${where} - ${glyphName}`),
    fault: missing ? 'TARGET NOT FOUND' : null
  };
}
