import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import {
  AGE_BAYER, AGE_FILL, AGE_LOOK, AGE_SPANS_MS, AGE_STEPS, AGE_TICK_MS, AGE_WORDS, AgeClock, ageCuts, ageStep, ageStepAt, agoWords, fillLit
} from '../packages/shared/workbench-age.js';
import { HOLOGRAM_PALETTE } from '../packages/shared/hologram.js';
import { LIGHT, RECENCY, TILE, TILE_STATES, tileFill, tileLook } from '../packages/shared/workbench-icons.js';
import { WORLD_PROGRAMS } from '../src/renderer/hologram/world-layer.js';

/**
 * AGE IN THE FILL (docs/14-WORKBENCH-IDEAS.md § 4): one look at the wall says where the work has
 * been. Held here: the scale has five steps on rolling spans and is the same arithmetic everywhere
 * (the pure function, the cuts, and the shader that runs on the GPU); "now" moving makes nothing and
 * re-reads nothing but four numbers, once a minute; the fill is a regular pattern at every step,
 * lit so that it is a palette colour above the glass on every row and under every icon; and a map
 * drawn before any of this still means what it meant.
 */

const HOUR = 3_600_000, DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 10, 30, 14, 0, 0);

/** The median of the sizes of the heap's moves over seven batches (test/workbench-motion.test.ts): nothing for a loop that allocates nothing. */
function heapMoved(frames: number, body: (i: number) => void): number {
  for (let i = 0; i < frames; i++) body(i);
  const moves: number[] = [];
  for (let batch = 0; batch < 7; batch++) {
    const before = getHeapStatistics().used_heap_size;
    for (let i = 0; i < frames; i++) body(i);
    moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
  }
  return moves.sort((a, b) => a - b)[3]!;
}

describe('the scale: five steps on rolling spans', () => {
  it('is hour, day, week, month, older: each span holds the one before, and each is about ten times as long', () => {
    expect([...AGE_STEPS]).toEqual(['hour', 'day', 'week', 'month', 'older']);
    expect([...AGE_SPANS_MS]).toEqual([HOUR, DAY, 7 * DAY, 30 * DAY]);
    for (let k = 1; k < AGE_SPANS_MS.length; k++) {
      const ratio = AGE_SPANS_MS[k]! / AGE_SPANS_MS[k - 1]!;
      expect(ratio).toBeGreaterThan(4);
      expect(ratio).toBeLessThanOrEqual(24);
    }
    expect(AGE_WORDS.length).toBe(5);
    expect(new Set(AGE_WORDS).size).toBe(5);
    // A rolling span is never called a calendar day.
    for (const words of AGE_WORDS) expect(words).not.toMatch(/TODAY|YESTERDAY|THIS WEEK|THIS MONTH/);
  });

  it('puts a file in the step its age is in, and the edges are exact', () => {
    expect(ageStep(NOW, NOW)).toBe(0);
    expect(ageStep(NOW - HOUR + 1, NOW)).toBe(0);
    expect(ageStep(NOW - HOUR, NOW)).toBe(1);
    expect(ageStep(NOW - DAY + 1, NOW)).toBe(1);
    expect(ageStep(NOW - DAY, NOW)).toBe(2);
    expect(ageStep(NOW - 7 * DAY + 1, NOW)).toBe(2);
    expect(ageStep(NOW - 7 * DAY, NOW)).toBe(3);
    expect(ageStep(NOW - 30 * DAY + 1, NOW)).toBe(3);
    expect(ageStep(NOW - 30 * DAY, NOW)).toBe(4);
    expect(ageStep(NOW - 400 * DAY, NOW)).toBe(4);
  });

  it('a time that is not a time is the oldest there is; one ahead of the clock is the newest', () => {
    for (const never of [0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) expect(ageStep(never, NOW)).toBe(4);
    expect(ageStep(NOW + 5 * HOUR, NOW)).toBe(0);
    const cuts = ageCuts(NOW, new Float64Array(4));
    for (const never of [0, -1, Number.NaN]) expect(ageStepAt(never, cuts)).toBe(4);
    expect(ageStepAt(NOW + 5 * HOUR, cuts)).toBe(0);
  });

  it('read off the cuts it is the same answer as read off the clock, for every age', () => {
    const cuts = ageCuts(NOW, new Float64Array(4));
    expect([...cuts]).toEqual(AGE_SPANS_MS.map((span) => NOW - span));
    let s = 99;
    const rand = (): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const seen = [0, 0, 0, 0, 0];
    for (let n = 0; n < 20_000; n++) {
      // Ages spread evenly over the logarithm of time, a minute to a year, and the edges themselves.
      const age = n < 8 ? AGE_SPANS_MS[n >> 1]! - (n & 1) : Math.exp(Math.log(60_000) + rand() * Math.log((365 * DAY) / 60_000));
      const used = NOW - age;
      expect(ageStepAt(used, cuts)).toBe(ageStep(used, NOW));
      seen[ageStep(used, NOW)]!++;
    }
    // Every step is met: a scale with an empty step would be a scale of four.
    for (const count of seen) expect(count).toBeGreaterThan(500);
  });

  it('says how long ago in the fewest true words, rounded down', () => {
    expect(agoWords(NOW - 20_000, NOW)).toBe('JUST NOW');
    expect(agoWords(NOW - 119_000, NOW)).toBe('1 MIN AGO');
    expect(agoWords(NOW - 119 * 60_000, NOW)).toBe('1 H AGO');
    expect(agoWords(NOW - 47 * HOUR, NOW)).toBe('1 D AGO');
    expect(agoWords(NOW - 13 * DAY, NOW)).toBe('13 D AGO');
    expect(agoWords(NOW - 20 * DAY, NOW)).toBe('2 WK AGO');
    expect(agoWords(NOW - 100 * DAY, NOW)).toBe('3 MO AGO');
    expect(agoWords(NOW - 800 * DAY, NOW)).toBe('2 Y AGO');
    expect(agoWords(NOW + HOUR, NOW)).toBe('JUST NOW');
    for (const never of [0, Number.NaN, -5]) expect(agoWords(never, NOW)).toBe('NOT KNOWN');
  });
});

describe('the clock is handed in, and "now" moving re-reads four numbers once a minute', () => {
  it('makes the cuts on the first tick, then only when a minute of its clock has passed', () => {
    const clock = new AgeClock();
    const cuts = clock.cuts;
    clock.at[0] = NOW;
    expect(clock.tick()).toBe(true);
    expect(clock.made).toBe(1);
    expect(clock.now).toBe(NOW);
    expect([...cuts]).toEqual(AGE_SPANS_MS.map((span) => NOW - span));
    // A frame later, a second later, fifty-nine seconds later: nothing is made.
    for (const later of [16, 1000, AGE_TICK_MS - 1]) { clock.at[0] = NOW + later; expect(clock.tick()).toBe(false); }
    expect(clock.made).toBe(1);
    expect(cuts[0]).toBe(NOW - HOUR);
    clock.at[0] = NOW + AGE_TICK_MS;
    expect(clock.tick()).toBe(true);
    expect(cuts[0]).toBe(NOW + AGE_TICK_MS - HOUR);
    // The same array, always: whoever reads the cuts holds them once.
    expect(clock.cuts).toBe(cuts);
  });

  it('a clock put back (a probe\'s, a corrected one) makes them again at once', () => {
    const clock = new AgeClock();
    clock.at[0] = NOW;
    clock.tick();
    clock.at[0] = NOW - 5 * DAY;
    expect(clock.tick()).toBe(true);
    expect(clock.cuts[1]).toBe(NOW - 6 * DAY);
  });

  it('an hour of frames ticks sixty times and a file changes step when its hour is up, to the minute', () => {
    const clock = new AgeClock();
    const used = NOW - 30 * 60_000;
    let turned = -1;
    for (let frame = 0; frame < 60 * 60 * 60; frame++) {
      clock.at[0] = NOW + frame * (1000 / 60);
      clock.tick();
      if (turned < 0 && ageStepAt(used, clock.cuts) === 1) turned = clock.at[0]! - NOW;
    }
    expect(clock.made).toBe(60);
    // Half an hour old at the start: it leaves `hour` half an hour in, on the tick after.
    expect(turned).toBeGreaterThanOrEqual(30 * 60_000);
    expect(turned).toBeLessThan(31 * 60_000 + 20);
  });

  it('allocates nothing: a frame is a number written into an array and one comparison', () => {
    const clock = new AgeClock();
    const used = new Float64Array(4096);
    for (let i = 0; i < used.length; i++) used[i] = NOW - i * 700_000;
    let sum = 0;
    const moved = heapMoved(60_000, (i) => {
      clock.at[0] = NOW + i * 16.67;
      clock.tick();
      sum += ageStepAt(used[i & 4095]!, clock.cuts);
    });
    expect(sum).toBeGreaterThan(0);
    // One boxed number a frame would be a megabyte a batch.
    expect(moved).toBeLessThan(64 * 1024);
  });

  it('names no clock and no timer of its own', () => {
    const src = readFileSync('packages/shared/workbench-age.ts', 'utf8');
    expect(src).not.toMatch(/Date\.now|performance\.|setTimeout|setInterval|requestAnimationFrame|new Date/);
  });
});

describe('the fill: so many quarters of a 4 x 4 mask, each a regular pattern', () => {
  const lit = (quarters: number): boolean[] => Array.from({ length: 16 }, (_, i) => fillLit(i & 3, i >> 2, quarters));

  it('is 0, 4, 8, 12 and 16 cells of 16, and each step holds the one before', () => {
    expect([...AGE_FILL]).toEqual([4, 3, 2, 1, 0]);
    for (let q = 0; q <= 4; q++) {
      expect(lit(q).filter(Boolean).length).toBe(q * 4);
      if (q > 0) lit(q - 1).forEach((on, i) => { if (on) expect(lit(q)[i]).toBe(true); });
    }
    // It repeats every four pixels, both ways.
    for (let q = 0; q <= 4; q++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) expect(fillLit(x + 4, y + 8, q)).toBe(fillLit(x, y, q));
  });

  it('a quarter is a lattice, a half a checkerboard, three quarters a lattice left dark', () => {
    // One cell in every 2 x 2, the same one.
    const quarter = lit(1);
    for (let by = 0; by < 2; by++) for (let bx = 0; bx < 2; bx++) {
      const block = [0, 1, 2, 3].map((k) => quarter[(by * 2 + (k >> 1)) * 4 + bx * 2 + (k & 1)]!);
      expect(block.filter(Boolean).length).toBe(1);
      expect(block.indexOf(true)).toBe([0, 1, 2, 3].map((k) => quarter[(k >> 1) * 4 + (k & 1)]!).indexOf(true));
    }
    // A checkerboard: no two lit cells share an edge.
    const half = lit(2);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      expect(half[y * 4 + x]).not.toBe(half[y * 4 + ((x + 1) & 3)]);
      expect(half[y * 4 + x]).not.toBe(half[((y + 1) & 3) * 4 + x]);
    }
    // Three quarters: what is dark is one cell in every 2 x 2.
    const most = lit(3);
    for (let by = 0; by < 2; by++) for (let bx = 0; bx < 2; bx++) {
      let dark = 0;
      for (let k = 0; k < 4; k++) if (!most[(by * 2 + (k >> 1)) * 4 + bx * 2 + (k & 1)]) dark++;
      expect(dark).toBe(1);
    }
  });

  it('is cut from the post pass\'s own matrix, so the two never beat against each other', () => {
    const post = readFileSync('src/renderer/hologram/post.ts', 'utf8');
    expect(post).toContain(`int m[16] = int[16](${AGE_BAYER.join(', ')});`);
    expect(WORLD_PROGRAMS.tile.fragment).toContain(`int m[16] = int[16](${AGE_BAYER.join(', ')});`);
    expect([...AGE_BAYER].sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });

  /** post.ts's quantiser for one pixel: a light and the glass under it, the ordered dither, the odd rows' scanline. */
  const level = (light: number, glass: number, x: number, y: number): number => {
    const i = Math.min(1, Math.max(0, light + glass));
    let l = Math.floor(i * 6 + 0.5 + (AGE_BAYER[(y & 3) * 4 + (x & 3)]! / 16 - 0.5) * 0.9);
    l = Math.max(0, Math.min(6, l));
    if ((y & 1) === 1 && l > 1) l -= 1;
    return l;
  };

  it('a lit cell is a palette colour above the glass on every row, wherever the glass is darkest or brightest', () => {
    expect(HOLOGRAM_PALETTE.length).toBe(7);
    // The glass under the wall runs from about 0.08 (the dim corner) to 0.26 (the lit one); 0.18 in the middle.
    for (const glass of [0.08, 0.12, 0.18, 0.22, 0.26]) {
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const bare = level(0, glass, x, y), filled = level(AGE_LOOK.fill, glass, x, y);
        expect(filled, `glass ${glass} at ${x},${y}`).toBeGreaterThan(bare);
        // And an icon standing on it is a colour above the fill.
        expect(level(AGE_LOOK.inkFloor[2]!, glass, x, y), `icon on glass ${glass} at ${x},${y}`).toBeGreaterThan(filled);
      }
    }
  });

  it('the floor under an icon: none with no fill, then never dimmer than the fill needs', () => {
    expect(AGE_LOOK.inkFloor.length).toBe(5);
    expect(AGE_LOOK.inkFloor[0]).toBe(0);
    for (let q = 1; q <= 4; q++) {
      expect(AGE_LOOK.inkFloor[q]!).toBeGreaterThan(AGE_LOOK.fill + 0.3);
      expect(AGE_LOOK.inkFloor[q]!).toBeGreaterThanOrEqual(AGE_LOOK.inkFloor[q - 1]!);
      expect(AGE_LOOK.inkFloor[q]!).toBeLessThanOrEqual(1);
    }
  });
});

describe('on a tile', () => {
  it('a tile with no fill looks as it always did: the fill is an argument nobody has to give', () => {
    for (const state of TILE_STATES) for (const age of [0, 300, 2000, 9e9]) for (const tick of [0, 2, 5]) {
      expect(tileLook(state, age, tick, TILE, 0)).toEqual(tileLook(state, age, tick));
    }
    expect(tileLook('untouched', 9e9, 0).on).toBe(LIGHT.untouched);
  });

  it('an icon on a fill is lit to its floor, and one that was brighter stays as bright', () => {
    for (let q = 1; q <= 4; q++) {
      expect(tileLook('untouched', 9e9, 0, TILE, q).on).toBe(AGE_LOOK.inkFloor[q]);
      expect(tileLook('recent', RECENCY[0]!.withinS - 1, 0, TILE, q).on).toBe(1);
      expect(tileLook('broken', 9e9, 0, TILE, q)).toMatchObject({ hatched: true, struck: true, on: AGE_LOOK.inkFloor[q] });
      // Chosen, it is inverted whatever its age: dark on light.
      expect(tileLook('selected', 9e9, 0, TILE, q)).toMatchObject({ on: 0, off: 1 });
    }
  });

  it('the fill lights the clear pixels of the mask and no others, and not on an inverted tile', () => {
    for (let q = 0; q <= 4; q++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      expect(tileFill(x, y, q, 0.8, 0)).toBe(fillLit(x, y, q) ? AGE_LOOK.fill : 0);
      expect(tileFill(x, y, q, 0, 1)).toBe(1);
    }
  });

  it('is the rule the shaders run: the step from four cuts, the floor, the mask, one fixed light', () => {
    const { vertex, fragment } = WORLD_PROGRAMS.tile;
    expect(vertex).toContain('uniform vec4 uAge;');
    expect(vertex).toContain('float fill = aMeta.w > uAge.x ? 4.0 : aMeta.w > uAge.y ? 3.0 : aMeta.w > uAge.z ? 2.0 : aMeta.w > uAge.w ? 1.0 : 0.0;');
    expect(vertex).toContain(`on = max(on, fill >= 2.0 ? ${AGE_LOOK.inkFloor[2]}.0 : fill >= 1.0 ? ${AGE_LOOK.inkFloor[1]} : ${AGE_LOOK.inkFloor[0]}.0);`);
    expect(AGE_LOOK.inkFloor[3]).toBe(AGE_LOOK.inkFloor[2]);
    expect(AGE_LOOK.inkFloor[4]).toBe(AGE_LOOK.inkFloor[2]);
    expect(vertex).toContain(`if (tier < 2 && fill < ${AGE_LOOK.pointFrom}.0) on *= ${AGE_LOOK.pointOld};`);
    // The floor comes before the ray and the choice have their say, the fill's bits after.
    expect(vertex.indexOf('on = max(on, fill')).toBeLessThan(vertex.indexOf('aSlot.w == uPick.x'));
    expect(vertex.indexOf('128.0 * fill')).toBeGreaterThan(vertex.indexOf('aSlot.w == uPick.y'));
    expect(fragment).toContain('int quarters = (bits / 128) & 7;');
    expect(fragment).toContain(`if (inner && on > off && ((cell(ivec2(gl_FragCoord.xy)) + 8) & 15) < quarters * 4) lo = max(off, ${AGE_LOOK.fill});`);
    // The same rule as `fillLit`, cell for cell.
    for (let q = 0; q <= 4; q++) for (let i = 0; i < 16; i++) expect(fillLit(i & 3, i >> 2, q)).toBe(((AGE_BAYER[i]! + 8) & 15) < q * 4);
    // Light for the post pass to colour, and nothing mixed toward a colour.
    expect(fragment).toContain('float i = set ? hi : lo;');
    for (const banned of ['mix(', 'smoothstep(', 'texture(']) expect(fragment).not.toContain(banned);
  });

  it('the layer reads its clock once a frame into an array and hands the shader the cuts on the tiles\' own clock', () => {
    const layer = readFileSync('src/renderer/hologram/world-layer.ts', 'utf8');
    expect(layer).toContain('this.age.at[0] = this.clock();');
    expect(layer).toContain('this.age.tick();');
    expect(layer).toContain("gl.uniform4f(u['uAge']!, (cuts[0]! - epoch) / 1000, (cuts[1]! - epoch) / 1000, (cuts[2]! - epoch) / 1000, (cuts[3]! - epoch) / 1000);");
    // And only when they have been made again, or the tiles have: not once a frame.
    expect(layer).toContain('if (this.ageSent !== this.age.made || this.ageSentRev !== this.metaRev) {');
    expect(layer.match(/uniform4f\(u\['uAge'\]/g)?.length).toBe(1);
    // The time a tile carries is the time its age is read from; a time that is not one is the oldest there is.
    expect(layer).toContain('d[at++] = e.lastUsed > 0 ? Math.max(-8_000_000, (e.lastUsed - this.epoch) / 1000) : -8_000_000;');
    // The oldest cut is well inside what the float holds to the second.
    expect(AGE_SPANS_MS[3]! / 1000).toBeLessThan(8_000_000 / 3);
  });
});
