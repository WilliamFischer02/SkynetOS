import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TurnPhase } from '../packages/shared/turn.js';
import { GESTURE_TONES, type GestureTone } from '../packages/shared/gesture-os-words.js';

/**
 * The JARVIS window's stylesheets against docs/02's anti-mush rules, as the hologram applies them
 * (the chrome, 2026-11-11). What this reads is the TEXT of hologram.css and hologram-actions.css;
 * it does not render anything, so it says nothing about what script sets at run time (actions.ts
 * writes its own transforms, and content.ts holds those to whole multiples at rest). What it does
 * check, honestly:
 *
 *   1. no `blur(` anywhere, so neither `filter` nor `backdrop-filter` nor a custom property can blur;
 *   2. no `backdrop-filter` at all, and no `filter` holding blur() or drop-shadow();
 *   3. every text-shadow and box-shadow (custom properties they use resolved, keyframes included)
 *      has a blur radius of exactly zero: a glow is a ring of whole-pixel shadows, never a smear;
 *   4. no scale() / scaleX() / scaleY() / scale3d() / `scale:` with a non-integer factor anywhere in
 *      either file (stricter than "on a raster element": nothing here scales at all);
 *   5. the raster elements (the 2D fallback canvas, program and picture icons, the panel's ghost)
 *      are drawn nearest-neighbour (`image-rendering: pixelated`);
 *   6. the token layer: every turn phase has a colour token and a strip rule, every duration token
 *      collapses to zero under prefers-reduced-motion, and the caption's box and the strip are
 *      fixed heights (the no-layout-shift rule, as far as a stylesheet can promise it).
 */

const ROOT = process.cwd();
const FILES = ['src/renderer/ui/hologram.css', 'src/renderer/ui/hologram-actions.css'] as const;
const source = (file: string): string => readFileSync(join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const SHEETS = FILES.map((file) => ({ file, css: source(file) }));
const ALL = SHEETS.map((s) => s.css).join('\n');

interface Decl { file: string; prop: string; value: string }

/** Every `property: value` in a sheet, inside rules, @media and @keyframes alike. */
function declarations(file: string, css: string): Decl[] {
  const out: Decl[] = [];
  for (const block of css.matchAll(/\{([^{}]*)\}/g)) {
    for (const part of splitTop(block[1]!, ';')) {
      const colon = part.indexOf(':');
      if (colon < 0) continue;
      const prop = part.slice(0, colon).trim();
      const value = part.slice(colon + 1).trim();
      if (/^[-a-zA-Z]+$/.test(prop) && value) out.push({ file, prop, value });
    }
  }
  return out;
}

/** Split on a separator outside parentheses. */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth === 0 && ch === sep) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** Whitespace-separated tokens outside parentheses. */
function tokens(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text.trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth === 0 && /\s/.test(ch)) { if (cur) out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const DECLS = SHEETS.flatMap((s) => declarations(s.file, s.css));
const CUSTOM = new Map<string, string[]>();
for (const d of DECLS) if (d.prop.startsWith('--')) CUSTOM.set(d.prop, [...(CUSTOM.get(d.prop) ?? []), d.value]);

const COLOUR = /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|currentcolor$|transparent$)/i;

/** What a token is: a colour, a length, or a keyword. A var() is what its definitions are. */
function kind(token: string, seen = new Set<string>()): 'colour' | 'length' | 'keyword' | 'unknown' {
  if (COLOUR.test(token)) return 'colour';
  if (token === 'inset') return 'keyword';
  if (/^-?(\d*\.)?\d+(px|em|rem|%|ch)?$/.test(token) || /^calc\(/.test(token)) return 'length';
  const v = /^var\((--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(token);
  if (v) {
    const name = v[1]!;
    if (seen.has(name)) return 'unknown';
    seen.add(name);
    const defs = CUSTOM.get(name);
    if (defs?.length) return kind(defs[0]!.trim(), seen);
    return v[2] ? kind(v[2].trim(), seen) : 'unknown';
  }
  return 'keyword';
}

/** Every single shadow in a shadow list, with var() items that hold a whole list expanded. */
function shadows(value: string, seen = new Set<string>()): string[] {
  if (value.trim() === 'none') return [];
  const out: string[] = [];
  for (const raw of splitTop(value, ',')) {
    const item = raw.trim();
    // A lone var() that is neither a colour nor a length holds shadows: check every definition of it.
    const ref = /^var\((--[\w-]+)\)$/.exec(item);
    const defs = ref ? CUSTOM.get(ref[1]!) ?? [] : [];
    if (ref && defs.length && !seen.has(ref[1]!) && kind(item) !== 'colour' && kind(item) !== 'length') {
      // The guard is per path, not shared: two definitions may both use the same weight or ring.
      for (const def of defs) out.push(...shadows(def, new Set([...seen, ref[1]!])));
      continue;
    }
    out.push(item);
  }
  return out;
}

const ZERO = /^(0|0px|calc\(0\s*\*.*\))$/;

describe('the hologram stylesheets keep the anti-mush rules', () => {
  it('blur nothing: no blur(), no backdrop-filter, no filter that blurs or drop-shadows', () => {
    for (const { file, css } of SHEETS) expect(css, file).not.toMatch(/blur\(/i);
    for (const d of DECLS) {
      expect(d.prop, `${d.file}: ${d.prop}`).not.toBe('backdrop-filter');
      expect(d.prop, `${d.file}: ${d.prop}`).not.toBe('-webkit-backdrop-filter');
      if (d.prop === 'filter') expect(d.value, `${d.file}: filter`).not.toMatch(/blur\(|drop-shadow\(/i);
    }
  });

  it('every shadow is a hard ring: blur radius exactly 0', () => {
    const lists = DECLS.filter((d) => d.prop === 'text-shadow' || d.prop === 'box-shadow');
    expect(lists.length).toBeGreaterThan(5);
    let checked = 0;
    for (const d of lists) {
      for (const shadow of shadows(d.value)) {
        const lengths = tokens(shadow).filter((t) => kind(t) === 'length');
        expect(lengths.length, `${d.file}: ${d.prop}: ${shadow}`).toBeGreaterThanOrEqual(2);
        if (lengths.length >= 3) expect(lengths[2], `${d.file}: ${d.prop}: ${shadow} has a blur radius`).toMatch(ZERO);
        checked++;
      }
    }
    // The caption's ring alone is five shadows; the word being said, nine.
    expect(checked).toBeGreaterThan(20);
  });

  it('nothing is scaled by a fraction', () => {
    for (const { file, css } of SHEETS) {
      for (const m of css.matchAll(/\bscale(?:X|Y|Z|3d)?\(([^)]*)\)/g)) {
        for (const arg of m[1]!.split(',')) {
          const n = Number(arg.trim());
          expect(Number.isInteger(n), `${file}: ${m[0]}`).toBe(true);
        }
      }
      for (const m of css.matchAll(/(?:^|[;{\s])scale\s*:\s*([^;}]+)/g)) {
        for (const arg of tokens(m[1]!)) expect(Number.isInteger(Number(arg)), `${file}: scale: ${m[1]}`).toBe(true);
      }
    }
  });

  it('raster elements are drawn nearest-neighbour', () => {
    const RASTER = ['.holo-canvas.legacy', '.holo-fx-icon', '.holo-fx-pic-icon', '.holo-fx-frame-icon', '.holo-fx-ghost'];
    const rules = [...ALL.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((x) => x.trim()), body: m[2]! }));
    for (const raster of RASTER) {
      const own = rules.filter((r) => r.selectors.includes(raster));
      expect(own.length, raster).toBeGreaterThan(0);
      expect(own.some((r) => /image-rendering\s*:\s*pixelated/.test(r.body)), `${raster} has image-rendering: pixelated`).toBe(true);
    }
  });
});

describe('the token layer (the chrome, 2026-11-11)', () => {
  const css = SHEETS[0]!.css;
  // Every phase, by name: a phase added upstream fails the typecheck here until it has a colour.
  const PHASES: Record<TurnPhase, true> = { idle: true, listening: true, heard: true, thinking: true, speaking: true, acting: true, waiting: true, done: true, failed: true };

  it('gives every turn phase its own colour token and a strip rule that uses it', () => {
    for (const phase of Object.keys(PHASES)) {
      expect(CUSTOM.has(`--st-${phase}`), `--st-${phase}`).toBe(true);
      expect(css, `.holo-turn.phase-${phase}`).toMatch(new RegExp(`\\.holo-turn\\.phase-${phase}\\s*\\{[^}]*--st:\\s*var\\(--st-${phase}\\)`));
    }
    expect(CUSTOM.has('--st-standby')).toBe(true);
  });

  it('collapses every duration to zero under prefers-reduced-motion', () => {
    const durations = [...new Set([...css.matchAll(/(--dur-[\w-]+)\s*:/g)].map((m) => m[1]!))];
    expect(durations.length).toBeGreaterThanOrEqual(6);
    const reduced = [...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?\})\s*\}/g)].map((m) => m[1]!).join('\n');
    for (const name of durations) expect(reduced, name).toMatch(new RegExp(`${name}\\s*:\\s*0m?s\\s*;`));
  });

  it('names no colour outside the token layer: every hex and rgb() is a token definition (or a var() fallback)', () => {
    const literal = (value: string): boolean => /#[0-9a-f]{3,8}\b|rgba?\(/i.test(value.replace(/var\(--[\w-]+,\s*(#[0-9a-f]{3,8}|rgba?\([^)]*\))\)/gi, ''));
    const hexOutsideTokens = DECLS.filter((d) => !d.prop.startsWith('--') && literal(d.value));
    // body.hologram-mode paints before the token layer exists: the one literal, written as --c-bg.
    expect(hexOutsideTokens.map((d) => `${d.file}: ${d.prop}: ${d.value}`)).toEqual(['src/renderer/ui/hologram.css: background: #04090f']);
  });

  it('holds the caption box and the strip to fixed heights, so a state change never re-measures the globe', () => {
    expect(css).toMatch(/\.holo-captions\s*\{[^}]*\bheight:\s*calc\(var\(--line-caption\)/);
    expect(css).toMatch(/\.holo-turn\s*\{[^}]*\bheight:\s*var\(--strip-h\)/);
    // The caption rises over the stage instead of growing its box.
    expect(css).toMatch(/\.holo-caption,\s*\.holo-say\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*0;/);
  });
});

describe('the gesture indicator and panel (2026-11-29, docs/13)', () => {
  const css = SHEETS[0]!.css;
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
  // Every tone, by name: a tone added in gesture-os-words.ts fails the typecheck here until it has a colour.
  const TONES: Record<GestureTone, true> = { quiet: true, ink: true, bright: true, hot: true, warn: true, ok: true, fault: true };

  it('gives every tone a token, an indicator rule and a text class, and brings no new colour', () => {
    expect(Object.keys(TONES).sort()).toEqual([...GESTURE_TONES].sort());
    for (const tone of GESTURE_TONES) {
      const defs = CUSTOM.get(`--gt-${tone}`) ?? [];
      expect(defs.length, `--gt-${tone}`).toBe(1);
      // An existing ramp step or an existing LED, by reference: never a hex of its own.
      expect(defs[0], `--gt-${tone}`).toMatch(/^var\(--(?:holo-[0-6]|led-(?:ok|warn|fault))\)$/);
      expect(css, `.holo-gest.tone-${tone}`).toMatch(new RegExp(`\\.holo-gest\\.tone-${tone}\\s*\\{[^}]*--gt:\\s*var\\(--gt-${tone}\\)`));
      expect(css, `.gt-${tone}`).toMatch(new RegExp(`\\.holo-root \\.gt-${tone}\\s*\\{\\s*color:\\s*var\\(--gt-${tone}\\)`));
    }
    // Its tones do not follow the mood: none of them is a role the fault mood swaps.
    for (const [name, defs] of CUSTOM) if (name.startsWith('--gt-')) for (const def of defs) expect(def, name).not.toMatch(/var\(--c-/);
  });

  it('holds the indicator to a fixed height, so a hand coming or going never re-measures the globe', () => {
    expect(css).toMatch(/\.holo-gest\s*\{[^}]*\bheight:\s*var\(--gest-h\)/);
    expect(CUSTOM.get('--gest-h')?.[0]).toMatch(/^calc\(\d+ \* var\(--p\)\)$/);
    // Its two rows are fixed too: the word's, and two lines of reason whether or not both are used.
    expect(css).toMatch(/\.holo-gest-top\s*\{[^}]*\bheight:\s*calc\(22 \* var\(--p\)\)/);
    expect(css).toMatch(/\.holo-gest-detail\s*\{[^}]*\bheight:\s*calc\(2 \* var\(--line-label\)\)/);
  });

  it('frames the row in amber exactly when a hand can take the pointer, and that rule comes last', () => {
    const amber = css.indexOf('.holo-gest.drive-ready,');
    expect(amber).toBeGreaterThan(0);
    expect(css.slice(amber)).toMatch(/^\.holo-gest\.drive-ready,\s*\.holo-gest\.drive-driving\s*\{\s*--gest-frame:\s*var\(--gt-warn\);\s*\}/);
    for (const tone of GESTURE_TONES) expect(css.indexOf(`.holo-gest.tone-${tone}`), tone).toBeLessThan(amber);
    // No other rule may set the frame amber: there is no `drive-none` rule at all.
    expect(css).not.toMatch(/drive-none/);
    expect(rules.filter((r) => /--gest-frame:\s*var\(--gt-warn\)/.test(r.body)).length).toBe(1);
  });

  it('moves nothing by itself: no rule of the indicator or the panel has a transition or an animation', () => {
    const own = rules.filter((r) => /\.holo-gest|\.gt-/.test(r.selector));
    expect(own.length).toBeGreaterThan(40);
    for (const rule of own) expect(rule.body, rule.selector).not.toMatch(/\b(?:transition|animation)\b/);
    expect(css).not.toMatch(/@keyframes\s+holo-gest/);
  });

  it('sizes everything in whole chrome pixels', () => {
    for (const rule of rules.filter((r) => /\.holo-gest/.test(r.selector))) {
      // No bare px, no em, no percentage widths, no fractions: lengths are tokens or whole multiples of --p.
      expect(rule.body, rule.selector).not.toMatch(/\d\.\d|\d+px|\d+r?em\b/);
    }
  });
});
