import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readGitState, runTestShards, tallyFromReport } from '../src/main/services/link-jobs.js';

/** What a machine does for the link in its own checkout (docs/15-LINK.md): reading its commit, and the report of a test run. */

const scratch = mkdtempSync(join(tmpdir(), 'skynet-link-jobs-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the tally of a test run', () => {
  it('is read from vitest\'s JSON report: files, passed, failed, and skipped with todo', () => {
    const report = { numTotalTestSuites: 40, numTotalTests: 12, numPassedTests: 9, numFailedTests: 1, numPendingTests: 1, numTodoTests: 1, testResults: [{}, {}, {}] };
    expect(tallyFromReport(report, 1234.6)).toEqual({ files: 3, passed: 9, failed: 1, skipped: 2, ms: 1235 });
  });

  it('a report that does not carry the three counts is no tally: a half-written file is never read as a pass', () => {
    for (const raw of [null, undefined, '', 'ok', 7, [], {}, { numTotalTests: 3 }, { numTotalTests: 3, numPassedTests: 3 }, { numTotalTests: '3', numPassedTests: 3, numFailedTests: 0 }, { numTotalTests: 3, numPassedTests: NaN, numFailedTests: 0 }]) {
      expect(tallyFromReport(raw, 10), JSON.stringify(raw)).toBeNull();
    }
  });

  it('with no list of files it counts the suites, and a time is never negative', () => {
    expect(tallyFromReport({ numTotalTestSuites: 5, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0 }, -3)).toEqual({ files: 5, passed: 1, failed: 0, skipped: 0, ms: 0 });
  });
});

describe('this checkout', () => {
  it('a folder that is no checkout has no commit, and is not called dirty', async () => {
    expect(await readGitState(scratch)).toEqual({ commit: '', dirty: false });
  });

  it('this repo reads as a commit, by whatever git is on the PATH', async () => {
    const state = await readGitState(process.cwd());
    // A machine with no git on its PATH answers "no checkout", which is the same as not being able to share a test run.
    if (state.commit !== '') expect(state.commit).toMatch(/^[0-9a-f]{40,64}$/);
    expect(typeof state.dirty).toBe('boolean');
  });

  it('a git that is not there is "no checkout", never a throw', async () => {
    expect(await readGitState(process.cwd(), join(scratch, 'no-such-git.exe'))).toEqual({ commit: '', dirty: false });
  });

  it('a checkout with no test runner installed says so, and starts nothing', async () => {
    const run = await runTestShards({ root: scratch, node: process.execPath, shards: [1], of: 1 });
    expect(run.ok).toBe(false);
    expect(run.message).toContain('NO TEST RUNNER IN THIS CHECKOUT');
    expect(run.tally).toEqual({ files: 0, passed: 0, failed: 0, skipped: 0, ms: 0 });
  });
});
