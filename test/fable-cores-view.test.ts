import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * docs/06 item 26 (found 2026-11-12, fixed 2026-12-05): FableCores returned null while it had no
 * status, so a FIRST `models:status` that rejected set a note nothing drew. Renderer, no DOM in this
 * suite: the source is held to the shape of the fix.
 */
const source = readFileSync('src/renderer/ui/FableCores.tsx', 'utf8');

describe('FableCores before its first good read', () => {
  it('draws the failure, not nothing, when the first read rejected', () => {
    const at = source.indexOf('if (!status) {');
    expect(at).toBeGreaterThan(0);
    const block = source.slice(at, source.indexOf('const save = async', at));
    expect(block).toContain('if (!note) return null;');
    expect(block).toContain('<span className="cores-state">UNKNOWN</span>');
    expect(block).toContain('<div className="cores-note warn">{note}</div>');
    expect(source).not.toMatch(/if \(!status\) return null;/);
  });

  it('the catch is what sets that note', () => {
    expect(source).toMatch(/\.catch\(\(err: unknown\) => setNote\(failureLine\(/);
  });
});
