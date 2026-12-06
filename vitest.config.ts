import { resolve } from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * TWO LANES (2026-12-05, docs/06 Known issues item 30). These files hold timing, throughput or
 * memory floors written by security reviews (a timer waking late, a hook flood, a heap that must
 * not grow) or scan a real folder on a 5 s timeout. They pass alone and fail when they share the
 * machine with every other test file. Their floors are not loosened: they run after the rest, one
 * file at a time.
 *
 *   `npm test`             (npm_lifecycle_event 'test'): every other file, in parallel; then
 *   `npm run test:timing`  ('test:timing'): these, one file at a time.
 *   `npx vitest run <file>` (no lane): whatever is asked for, as before.
 *
 * test/test-lanes.test.ts holds the list to files that exist and the scripts to both lanes.
 */
export const TIMING_FILES = [
  'test/review3-hooks.test.ts',
  'test/review3-typing.test.ts',
  'test/review4-hooks.test.ts',
  'test/review4-typing.test.ts',
  'test/workbench-cards.test.ts',
  'test/workbench-orbits.test.ts',
  'test/vault-matrix.test.ts'
];

const lane = process.env.npm_lifecycle_event;

export default defineConfig({
  resolve: { alias: { '@shared': resolve(__dirname, 'packages/shared') } },
  test: {
    include: lane === 'test:timing' ? TIMING_FILES : ['test/**/*.test.ts'],
    exclude: lane === 'test' ? [...configDefaults.exclude, ...TIMING_FILES] : configDefaults.exclude,
    fileParallelism: lane !== 'test:timing',
    environment: 'node'
  }
});
