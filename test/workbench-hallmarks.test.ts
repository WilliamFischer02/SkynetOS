import { describe, expect, it } from 'vitest';
import { HOLO_GLYPHS } from '../packages/shared/globe-atlas.js';
import { HALLMARKS } from '../packages/shared/workbench-agents.js';
import { readFileSync } from 'node:fs';
import { hallmarkOf } from '../packages/shared/workbench-agents-build.js';
import {
  HALLMARK, HALLMARK_NAMES, HALLMARK_ROWS, HALLMARK_SCALES, hallmarkDistance, hallmarkIndex, hallmarkLit, hallmarkRows, hallmarkSlipDistance
} from '../packages/shared/workbench-hallmarks.js';
import { ICON, ICON_ROWS } from '../packages/shared/workbench-icons.js';

/**
 * Hallmarks (docs/14-WORKBENCH-IDEAS § 9): sixteen signs, one per agent for good, in the file icons'
 * own material and under the file icons' own rules. What is held here is that they can be TOLD APART
 * at the smallest size they are drawn, from each other and from every file icon, by a measure.
 */

/** The icons' own rule (test/workbench-icons.test.ts): every pair differs in at least ten of its 49 pixels. */
const ICON_RULE = 10;
/** What the sixteen as written measure, and are held to: from each other, and from the file icons, as drawn. */
const APART = 12;
const APART_FROM_ICONS = 11;
/** And when one of the two is a pixel off in any direction. */
const APART_SLIPPED = 10;
const APART_FROM_ICONS_SLIPPED = 8;

describe('the sixteen: on the icons\' grid, under the icons\' rules', () => {
  it('there are exactly as many as the contract says, each with a name of its own', () => {
    expect(HALLMARK_ROWS).toHaveLength(HALLMARKS);
    expect(HALLMARK_NAMES).toHaveLength(HALLMARKS);
    expect(new Set(HALLMARK_NAMES).size).toBe(HALLMARKS);
    for (const name of HALLMARK_NAMES) expect(name).toMatch(/^[A-Z]{3,8}$/);
  });

  it('each is seven rows of seven with enough lit to be seen, as an icon is', () => {
    expect(HALLMARK).toBe(ICON);
    HALLMARK_ROWS.forEach((rows, i) => {
      const name = HALLMARK_NAMES[i]!;
      expect(rows.length, name).toBe(ICON);
      for (const row of rows) expect(row, name).toMatch(/^[#.]{7}$/);
      expect(hallmarkLit(rows), name).toBeGreaterThanOrEqual(8);
      expect(hallmarkLit(rows), name).toBeLessThanOrEqual(40);
    });
  });

  it('each is the same left to right as right to left, and keeps its four corners clear', () => {
    HALLMARK_ROWS.forEach((rows, i) => {
      const name = HALLMARK_NAMES[i]!;
      for (const row of rows) expect([...row].reverse().join(''), name).toBe(row);
      for (const [x, y] of [[0, 0], [6, 0], [0, 6], [6, 6]] as const) expect(rows[y]![x], `${name} corner ${x},${y}`).toBe('.');
    });
  });

  it('is drawn at whole multiples only, never smaller than two pixels a pixel', () => {
    expect(Math.min(...HALLMARK_SCALES)).toBe(2);
    for (const s of HALLMARK_SCALES) expect(Number.isInteger(s) && s >= 2).toBe(true);
  });
});

describe('told apart, by a measure', () => {
  it('no two hallmarks are the same, or nearly: every pair differs in at least twelve of its 49 pixels', () => {
    let closest = { a: '', b: '', n: 99 };
    for (let i = 0; i < HALLMARKS; i++) {
      for (let j = i + 1; j < HALLMARKS; j++) {
        const n = hallmarkDistance(HALLMARK_ROWS[i]!, HALLMARK_ROWS[j]!);
        if (n < closest.n) closest = { a: HALLMARK_NAMES[i]!, b: HALLMARK_NAMES[j]!, n };
      }
    }
    console.log(`\nHALLMARKS, closest pair as drawn: ${closest.a} and ${closest.b}, ${closest.n} of 49 pixels\n`);
    expect(APART).toBeGreaterThanOrEqual(ICON_RULE);
    expect(closest.n, `${closest.a} and ${closest.b}`).toBeGreaterThanOrEqual(APART);
  });

  it('no hallmark is a file icon, or nearly: each differs from all 24 by at least eleven pixels', () => {
    let closest = { a: '', b: '', n: 99 };
    for (let i = 0; i < HALLMARKS; i++) {
      for (const glyph of HOLO_GLYPHS) {
        const n = hallmarkDistance(HALLMARK_ROWS[i]!, ICON_ROWS[glyph]);
        if (n < closest.n) closest = { a: HALLMARK_NAMES[i]!, b: glyph, n };
      }
    }
    console.log(`\nHALLMARKS, closest to a file icon: ${closest.a} and ${closest.b}, ${closest.n} of 49 pixels\n`);
    expect(HOLO_GLYPHS).toHaveLength(24);
    expect(APART_FROM_ICONS).toBeGreaterThanOrEqual(ICON_RULE);
    expect(closest.n, `${closest.a} and the ${closest.b} icon`).toBeGreaterThanOrEqual(APART_FROM_ICONS);
  });

  it('and still apart when one of the two has slipped a pixel: from each other and from every file icon', () => {
    let pair = { a: '', b: '', n: 99 };
    let icon = { a: '', b: '', n: 99 };
    for (let i = 0; i < HALLMARKS; i++) {
      for (let j = i + 1; j < HALLMARKS; j++) {
        const n = hallmarkSlipDistance(HALLMARK_ROWS[i]!, HALLMARK_ROWS[j]!);
        if (n < pair.n) pair = { a: HALLMARK_NAMES[i]!, b: HALLMARK_NAMES[j]!, n };
      }
      for (const glyph of HOLO_GLYPHS) {
        const n = hallmarkSlipDistance(HALLMARK_ROWS[i]!, ICON_ROWS[glyph]);
        if (n < icon.n) icon = { a: HALLMARK_NAMES[i]!, b: glyph, n };
      }
    }
    console.log(`\nHALLMARKS, a pixel slipped: closest pair ${pair.a} and ${pair.b}, ${pair.n}; closest to a file icon ${icon.a} and ${icon.b}, ${icon.n}\n`);
    expect(pair.n, `${pair.a} and ${pair.b}`).toBeGreaterThanOrEqual(APART_SLIPPED);
    expect(icon.n, `${icon.a} and the ${icon.b} icon`).toBeGreaterThanOrEqual(APART_FROM_ICONS_SLIPPED);
  });

  it('the measure itself: a sign is nothing from itself, and a slipped copy is found', () => {
    const a = HALLMARK_ROWS[0]!;
    expect(hallmarkDistance(a, a)).toBe(0);
    expect(hallmarkSlipDistance(a, a)).toBe(0);
    // PEAK, one row down: far from itself as drawn, itself (less what fell off) once the slip is allowed for.
    const down = ['.......', ...a.slice(0, 6)];
    expect(hallmarkDistance(a, down)).toBeGreaterThan(10);
    expect(hallmarkSlipDistance(a, down)).toBeLessThanOrEqual(2);
  });
});

describe('which agent carries which', () => {
  // 2026-11-30, when the wave was joined: ONE mapping, and it is main's (`hallmarkOf`, which builds `AgentOrb.hallmark`).
  // The same three properties this file held of its own second mapping are held of that one.
  it('is decided by the node, else the name, else the session: the same key the same sign', () => {
    const byNode = hallmarkOf({ node: 'S1', label: 'BUILDER', id: 'aaaa' });
    expect(hallmarkOf({ node: 'S1', label: 'SOMEONE ELSE', id: 'bbbb' })).toBe(byNode);
    const byLabel = hallmarkOf({ label: 'BUILDER', id: 'aaaa' });
    expect(hallmarkOf({ label: 'BUILDER', id: 'cccc' })).toBe(byLabel);
    expect(hallmarkOf({ id: 'aaaa' })).toBe(hallmarkOf({ id: 'aaaa', label: '', node: undefined }));
    for (const who of [{ node: 'S1', id: 'x' }, { label: 'B', id: 'y' }, { id: 'z' }]) {
      const n = hallmarkOf(who);
      expect(Number.isInteger(n) && n >= 0 && n < HALLMARKS).toBe(true);
    }
  });

  it('spreads a few hundred session ids over all sixteen', () => {
    // Session ids as Claude Code makes them (random hex, a UUID's shape), not `session-1`, `session-2`: main's mapping
    // reads the TOP bits of the hash, so that ids which differ only in their last character do not all share a sign.
    let seed = 0x2f6e2b1;
    const hex = (n: number): string => { let s = ''; for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; s += (seed >>> 28).toString(16); } return s; };
    const seen = new Set<number>();
    for (let i = 0; i < 400; i++) seen.add(hallmarkOf({ id: `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}` }));
    expect(seen.size).toBe(HALLMARKS);
  });

  it('this file draws sign N and maps no name to a number: there is one mapping, not two', () => {
    const source = readFileSync('packages/shared/workbench-hallmarks.ts', 'utf8');
    expect(source).not.toMatch(/export function hallmarkFor/);
    expect(source).not.toMatch(/hash32/);
    // The window never works a hallmark out: it draws the number the report carries.
    for (const file of ['src/renderer/hologram/agents-layer.ts', 'src/renderer/hologram/workbench.ts', 'src/renderer/hologram/useWorkbench.ts', 'packages/shared/workbench-agents-view.ts']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/hallmarkFor|hallmarkOf\b|hallmarkOfKey/);
    }
  });

  it('an index from anywhere is made one of the sixteen', () => {
    expect(hallmarkIndex(3)).toBe(3);
    expect(hallmarkIndex(16)).toBe(0);
    expect(hallmarkIndex(-1)).toBe(15);
    expect(hallmarkIndex(Number.NaN)).toBe(0);
    expect(hallmarkIndex(2.9)).toBe(2);
    expect(hallmarkRows(19)).toBe(HALLMARK_ROWS[3]);
  });
});
