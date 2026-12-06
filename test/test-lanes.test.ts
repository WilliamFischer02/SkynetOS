import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TIMING_FILES } from '../vitest.config.js';

/*
 * docs/06 item 30 (2026-12-05): the files whose floors fail under load run in a second lane, one
 * file at a time, after every other file. This holds the list and the scripts to that.
 */
const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;

describe('the two test lanes', () => {
  it('names only files that exist, and none twice', () => {
    expect(TIMING_FILES.length).toBeGreaterThan(0);
    expect(new Set(TIMING_FILES).size).toBe(TIMING_FILES.length);
    for (const file of TIMING_FILES) expect(existsSync(file), file).toBe(true);
  });

  it('npm test runs the parallel lane and then the timing lane; verify runs npm test', () => {
    expect(scripts.test).toBe('vitest run && npm run test:timing');
    expect(scripts['test:timing']).toBe('vitest run');
    expect(scripts.verify).toMatch(/&& npm run test$/);
  });

  it('the lanes are chosen by the npm script name, and the timing lane is one file at a time', () => {
    const config = readFileSync('vitest.config.ts', 'utf8');
    expect(config).toContain("include: lane === 'test:timing' ? TIMING_FILES : ['test/**/*.test.ts'],");
    expect(config).toContain("exclude: lane === 'test' ? [...configDefaults.exclude, ...TIMING_FILES] : configDefaults.exclude,");
    expect(config).toContain("fileParallelism: lane !== 'test:timing',");
  });
});
