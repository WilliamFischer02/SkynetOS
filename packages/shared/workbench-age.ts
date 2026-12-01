/**
 * AGE IN THE FILL (docs/14-WORKBENCH-IDEAS.md § 4, approved 2026-11-30): one look at the wall says
 * where the work has been. How recently a file was used is drawn in its pin's FILL, on one scale that
 * is the same everywhere on the globe. This file is that scale, as data and as arithmetic; the world
 * layer (src/renderer/hologram/world-layer.ts) draws it.
 *
 * THE STEPS, and why these five:
 *
 *   hour     used in the last hour          the fill solid          the sitting that is going on now
 *   day      in the last 24 hours           three cells in four     today's work
 *   week     in the last 7 days             two in four             this week's project
 *   month    in the last 30 days            one in four             this month's
 *   older    before that                    empty                   the archive
 *
 *   - Each is the question a visit asks ("what is being worked on", "what did today touch", "what is
 *     this week about"), and each is about an order of magnitude longer than the one before, so the
 *     five hold comparable shares of a working machine and a file does not flicker between two.
 *   - They are ROLLING spans, not calendar days: an hour is the last sixty minutes and a day the last
 *     twenty-four hours, so nothing on the wall changes at midnight, two o'clock at night is still
 *     "today's work", and the scale needs no time zone. Each span holds the one before it.
 *   - Five, because a 4 x 4 ordered mask gives exactly five densities that are each a REGULAR pattern
 *     (empty, a dot lattice, a checkerboard, the lattice's inverse, solid). Between any two of them a
 *     sixth would be an irregular scatter that cannot be told from its neighbours on a 9 pixel pin.
 *
 * HOW IT IS LIT. The fill is light in the intensity pass, every lit cell at ONE fixed light, and the
 * post pass puts it on the palette like everything else (post.ts): nothing is blended toward a
 * colour, and a still holds only the palette. What says the age is how MANY cells are lit, which does
 * not change with the glass's shading across the view or with the orb's brightness. A pin too small
 * to hold a pattern (a point, a dot) has two states only: its own light, and dimmer when older than a
 * week.
 *
 * THE CLOCK IS HANDED IN. Nothing here reads one. The wall is not re-read as "now" moves: the four
 * moments that part the five steps (`cuts`) are worked out again on a slow tick (`AgeClock`, once a
 * minute of the clock it is given), into an array made once, and each pin's step is then one
 * comparison of its own time against them. Nothing is allocated and no map is rebuilt.
 */

export const AGE_STEPS = ['hour', 'day', 'week', 'month', 'older'] as const;
export type AgeStep = (typeof AGE_STEPS)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The four spans, ms: used within `AGE_SPANS_MS[k]` of now is step `k`; older than the last is step 4. */
export const AGE_SPANS_MS: readonly number[] = [HOUR, DAY, 7 * DAY, 30 * DAY];

/** By step: how many QUARTERS of the fill's mask are lit, 4 (solid) to 0 (empty). */
export const AGE_FILL: readonly number[] = [4, 3, 2, 1, 0];

/** By step: the words for it, as a plate says them. True of a rolling span, never of a calendar day. */
export const AGE_WORDS: readonly string[] = ['WITHIN THE HOUR', 'WITHIN A DAY', 'WITHIN A WEEK', 'WITHIN A MONTH', 'OLDER THAN A MONTH'];

/** The cuts are worked out again when the clock has moved this far: the shortest span is sixty of these. */
export const AGE_TICK_MS = MINUTE;

export const AGE_LOOK = Object.freeze({
  /**
   * The light of a lit cell of the fill, 0..1. Enough that it is a colour above the glass on every
   * row, the scanline's dimmed ones included, wherever on the view the glass is at its darkest
   * (measured in stills: at 0.3 a fill in the dim corner of the wall was the glass's own colour on
   * every second row); and two colours under an icon standing on it.
   */
  fill: 0.45,
  /**
   * By the quarters of its fill (0..4): an icon is never dimmer than this. An icon standing on a fill
   * has to read on it: on half a fill or more it is as bright as an icon gets (two colours above the
   * fill's cells), on a quarter a step under that, and with no fill it keeps its own light. So the
   * icon's light says the age a second time, in three steps: this week, this month, older.
   */
  inkFloor: [0, 0.8, 1, 1, 1] as readonly number[],
  /** A point or a dot (no room for a pattern) whose fill is under `pointFrom` quarters is this share of its own light. */
  pointFrom: 2,
  pointOld: 0.62
});

/* ────────────────────────── the scale ────────────────────────── */

/**
 * The step of a file last used at `lastUsed`, with the clock at `now` (both ms since epoch). A time
 * that is not a time (0, a NaN: "never, as far as is known") is `older`; one ahead of the clock (two
 * machines' clocks disagreeing) is `hour`, since it is the newest thing there is.
 */
export function ageStep(lastUsed: number, now: number): number {
  if (!(lastUsed > 0)) return 4;
  const age = now - lastUsed;
  for (let k = 0; k < 4; k++) if (age < AGE_SPANS_MS[k]!) return k;
  return 4;
}

/** The four moments that part the steps, into `out`: a file used after `out[k]` is step `k` or newer. */
export function ageCuts(now: number, out: Float64Array): Float64Array {
  for (let k = 0; k < 4; k++) out[k] = now - AGE_SPANS_MS[k]!;
  return out;
}

/** `ageStep`, read off cuts already made: what runs for a pin, with no clock in sight. */
export function ageStepAt(lastUsed: number, cuts: ArrayLike<number>): number {
  if (!(lastUsed > 0)) return 4;
  return lastUsed > cuts[0]! ? 0 : lastUsed > cuts[1]! ? 1 : lastUsed > cuts[2]! ? 2 : lastUsed > cuts[3]! ? 3 : 4;
}

/**
 * The slow tick. `tick` is called as often as anyone likes (every frame) with the clock's reading in
 * `at[0]`; it makes the cuts again only when the clock has moved `AGE_TICK_MS` since it last did, or
 * has gone backwards (a probe's clock, a corrected one). Returns whether it did. One array, made once.
 */
export class AgeClock {
  /** The four cuts, ms since epoch. */
  readonly cuts = new Float64Array(4);
  /** Write the clock's reading here before `tick`: a number handed in an array is never put in a box. */
  readonly at = new Float64Array(1);
  /** The reading the cuts were made for; how many times they have been made. */
  private madeAt = Number.NEGATIVE_INFINITY;
  made = 0;

  tick(): boolean {
    const now = this.at[0]!;
    const since = now - this.madeAt;
    if (since >= 0 && since < AGE_TICK_MS) return false;
    ageCuts(now, this.cuts);
    this.madeAt = now;
    this.made++;
    return true;
  }

  /** The clock's reading at the last tick that made the cuts. */
  get now(): number { return this.madeAt; }
}

/* ────────────────────────── the fill's mask ────────────────────────── */

/** The 4 x 4 ordered matrix post.ts dithers with, row 0 first: the fill is cut from the same cells. */
export const AGE_BAYER: readonly number[] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * Whether the cell at pixel (x, y) of the picture is lit in a fill of `quarters` quarters (0..4).
 *
 * The mask is in the PICTURE's pixels, on the same 4 x 4 cell as the post pass's own dither, so the
 * two never beat against each other. The cells are lit in an order chosen for that pass: first the
 * four it neither lifts nor lowers (a lattice, one in every 2 x 2), then the four it lifts (with them
 * a checkerboard), then the odd rows' other four (everything but a lattice), then the rest. So every
 * step is a regular pattern and each holds the one before it.
 */
export function fillLit(x: number, y: number, quarters: number): boolean {
  return ((AGE_BAYER[(y & 3) * 4 + (x & 3)]! + 8) & 15) < quarters * 4;
}

/* ────────────────────────── in words ────────────────────────── */

/**
 * How long ago, in the fewest words that are still true: `JUST NOW` under a minute, then whole
 * minutes, hours, days, weeks, months and years, each rounded DOWN (a file used 119 minutes ago was
 * used `1 H AGO`, not two). Not a time at all: `NOT KNOWN`. Ahead of the clock: `JUST NOW`.
 */
export function agoWords(then: number, now: number): string {
  if (!(then > 0) || !Number.isFinite(now)) return 'NOT KNOWN';
  const age = Math.max(0, now - then);
  if (age < MINUTE) return 'JUST NOW';
  if (age < HOUR) return `${Math.floor(age / MINUTE)} MIN AGO`;
  if (age < DAY) return `${Math.floor(age / HOUR)} H AGO`;
  if (age < 14 * DAY) return `${Math.floor(age / DAY)} D AGO`;
  if (age < 60 * DAY) return `${Math.floor(age / (7 * DAY))} WK AGO`;
  if (age < 730 * DAY) return `${Math.floor(age / (30 * DAY))} MO AGO`;
  return `${Math.floor(age / (365 * DAY))} Y AGO`;
}
