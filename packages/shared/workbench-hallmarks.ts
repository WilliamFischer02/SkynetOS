import { HALLMARKS } from './workbench-agents.js';
import { ICON } from './workbench-icons.js';

/**
 * Hallmarks (docs/14-WORKBENCH-IDEAS § 9): the small sign an agent carries, the same on every run.
 *
 * Sixteen of them (`HALLMARKS`, workbench-agents.ts), one per agent for good. WHICH ONE AN AGENT
 * CARRIES IS MAIN'S TO SAY, AND ONLY MAIN'S: the number arrives in the report (`AgentOrb.hallmark`,
 * made by packages/shared/workbench-agents-build.ts `hallmarkOf` from the board node's id when there
 * is one, else the agent's name, else the session's id), so the builder that had the anchor
 * yesterday has the anchor today. This file DRAWS sign N and maps nothing to a number: there was a
 * second mapping here (`hallmarkFor`, another hash) until the wave was joined on 2026-11-30, and two
 * mappings are two answers to "whose sign is this".
 *
 * They are written in the file icons' own material (workbench-icons.ts): one-bit bitmaps on the
 * 7 x 7 grid, rows of `#` and `.`, no colour of their own, drawn at whole multiples only. And they
 * keep the icons' rules, with two of their own:
 *
 *   - seven rows of seven; between 8 and 40 pixels lit (the icons' rule);
 *   - every pair differs in at least ten of its 49 pixels (the icons' rule; as written, twelve), AND
 *     every hallmark differs by as much from every one of the 24 file icons (as written, eleven):
 *     a sign that says WHO is never taken for a sign that says WHAT;
 *   - every one is the same left to right as right to left. A file icon rarely is, so an emblem is
 *     known as an emblem before it is known as which one;
 *   - the four corner pixels are clear, so a hallmark sits inside an orb's ring without touching it.
 *
 * These 49 pixels are ALL a hallmark is, at every size: it is never drawn smaller than two picture
 * pixels a pixel (`HALLMARK_SCALES`), and every size is a whole multiple of the same bitmap. So "can
 * they be told apart at the smallest size they are drawn" is a question about these 49 pixels, and
 * it is answered by a measure, not by eye: `hallmarkDistance` (how many pixels differ as drawn) and
 * `hallmarkSlipDistance` (the fewest that differ when one of the two is a pixel off in any
 * direction, which is how an eye that does not know the grid compares them: as written, ten between
 * any two hallmarks and eight from any file icon). test/workbench-hallmarks.test.ts holds both.
 *
 * Pure: data and arithmetic. agents-layer.ts draws them.
 */

/** A hallmark's side, pixels: the icons' own. */
export const HALLMARK = ICON;

/**
 * The whole multiples a hallmark is drawn at, in units of the picture's own (1 on a 1080p display at
 * the default fraction): two on an orb where the tile under it is drawn at one, in the rank, and in
 * the mark at the edge of the view; four and six on an orb where its tile is drawn at two and three.
 */
export const HALLMARK_SCALES: readonly number[] = [2, 4, 6];

/** What each is called, for the readout and the tests. Names, not meanings: no agent is "the anchor" by trade. */
export const HALLMARK_NAMES: readonly string[] = [
  'PEAK', 'VALE', 'CROSS', 'SALTIRE', 'HOUSE', 'GLASS', 'CROWN', 'ANCHOR',
  'BELL', 'TEE', 'GEM', 'WINGS', 'STEPS', 'SUN', 'CASTLE', 'TOWER'
];

/** Seven rows of seven, `#` lit: the sixteen, in the order of `HALLMARK_NAMES`. */
export const HALLMARK_ROWS: readonly (readonly string[])[] = [
  // PEAK: two chevrons, pointing up.
  [
    '...#...',
    '..#.#..',
    '.#...#.',
    '...#...',
    '..#.#..',
    '.#...#.',
    '.......'
  ],
  // VALE: two chevrons, pointing down.
  [
    '.......',
    '.#...#.',
    '..#.#..',
    '...#...',
    '.#...#.',
    '..#.#..',
    '...#...'
  ],
  // CROSS: upright, the bar the full width.
  [
    '...#...',
    '...#...',
    '...#...',
    '#######',
    '...#...',
    '...#...',
    '...#...'
  ],
  // SALTIRE: the cross on its side, thick at the middle.
  [
    '.#...#.',
    '.##.##.',
    '..###..',
    '...#...',
    '..###..',
    '.##.##.',
    '.#...#.'
  ],
  // HOUSE: a roof on two walls and a floor.
  [
    '...#...',
    '..#.#..',
    '.#...#.',
    '#######',
    '.#...#.',
    '.#...#.',
    '.#####.'
  ],
  // GLASS: an hourglass.
  [
    '.#####.',
    '.#...#.',
    '..#.#..',
    '...#...',
    '..#.#..',
    '.#...#.',
    '.#####.'
  ],
  // CROWN: three points on a band.
  [
    '.......',
    '#..#..#',
    '#..#..#',
    '#.###.#',
    '#######',
    '.......',
    '.#####.'
  ],
  // ANCHOR: a shank, a stock and two flukes.
  [
    '...#...',
    '..###..',
    '...#...',
    '...#...',
    '#..#..#',
    '#..#..#',
    '.#####.'
  ],
  // BELL: a dome on a wide lip, the clapper under it.
  [
    '..###..',
    '.#...#.',
    '.#...#.',
    '.#...#.',
    '#######',
    '.......',
    '...#...'
  ],
  // TEE: a heavy bar on a post with a foot.
  [
    '.#####.',
    '.#####.',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '..###..'
  ],
  // GEM: a solid lozenge.
  [
    '...#...',
    '..###..',
    '.#####.',
    '#######',
    '.#####.',
    '..###..',
    '...#...'
  ],
  // WINGS: two solid wedges, tip to tip.
  [
    '.......',
    '#.....#',
    '##...##',
    '###.###',
    '##...##',
    '#.....#',
    '.......'
  ],
  // STEPS: a stair to a point.
  [
    '.......',
    '...#...',
    '...#...',
    '..###..',
    '..###..',
    '.#####.',
    '.#####.'
  ],
  // SUN: a disc with a ray to each side.
  [
    '...#...',
    '.#...#.',
    '..###..',
    '#.###.#',
    '..###..',
    '.#...#.',
    '...#...'
  ],
  // CASTLE: battlements over a gateway.
  [
    '.#.#.#.',
    '.#####.',
    '.#####.',
    '.#...#.',
    '.#...#.',
    '.#...#.',
    '.......'
  ],
  // TOWER: three storeys on a plinth.
  [
    '..###..',
    '..#.#..',
    '..###..',
    '..#.#..',
    '..###..',
    '..#.#..',
    '.#####.'
  ]
];

/** A hallmark index made safe: whatever arrives, one of the sixteen. */
export function hallmarkIndex(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const n = Math.floor(value) % HALLMARKS;
  return n < 0 ? n + HALLMARKS : n;
}

/** The rows of hallmark `index` (made safe first). */
export function hallmarkRows(index: number): readonly string[] {
  return HALLMARK_ROWS[hallmarkIndex(index)]!;
}

/** How many of two bitmaps' pixels differ, as drawn. Rows may be of any equal size. */
export function hallmarkDistance(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  for (let y = 0; y < a.length; y++) {
    const ra = a[y]!, rb = b[y] ?? '';
    for (let x = 0; x < ra.length; x++) if ((ra.charCodeAt(x) === 35) !== (rb.charCodeAt(x) === 35)) n++;
  }
  return n;
}

/**
 * The fewest pixels that differ when `b` is laid over `a` up to `slip` pixels off in any direction
 * (what falls off the grid is lost, what is uncovered is dark). An eye does not know where the grid
 * is: two signs that are a pixel's slide from each other are one sign.
 */
export function hallmarkSlipDistance(a: readonly string[], b: readonly string[], slip = 1): number {
  const h = a.length, w = a[0]?.length ?? 0;
  let best = Number.POSITIVE_INFINITY;
  for (let dy = -slip; dy <= slip; dy++) {
    for (let dx = -slip; dx <= slip; dx++) {
      let n = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const sy = y - dy, sx = x - dx;
          const lb = sy >= 0 && sy < h && sx >= 0 && sx < w && b[sy]!.charCodeAt(sx) === 35;
          if ((a[y]!.charCodeAt(x) === 35) !== lb) n++;
        }
      }
      if (n < best) best = n;
    }
  }
  return best;
}

/** How many pixels of a bitmap are lit. */
export function hallmarkLit(rows: readonly string[]): number {
  let n = 0;
  for (const row of rows) for (let x = 0; x < row.length; x++) if (row.charCodeAt(x) === 35) n++;
  return n;
}
