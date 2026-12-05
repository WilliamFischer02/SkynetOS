import { describe, expect, it } from 'vitest';
import { readTestSummary, testRunnerOf } from '../packages/shared/test-runs.js';

/**
 * A local test run, as the console's test bar sees it (2026-12-05): which commands ARE a test run, by
 * the runner's name only, and what their own summary lines say. Nothing is guessed: a run whose
 * output carries no summary reads as no counts.
 */
describe('which commands are a test run', () => {
  it('names the runner of the commands his repos use', () => {
    expect(testRunnerOf('npx vitest run test/launch-route.test.ts')).toBe('vitest');
    expect(testRunnerOf('npm test')).toBe('npm test');
    expect(testRunnerOf('npm run verify 2>&1 | Select-String -Pattern "Tests"')).toBe('npm run verify');
    expect(testRunnerOf('pnpm run test:unit')).toBe('pnpm run test');
    expect(testRunnerOf('Set-Location C:\\dev\\SkynetOS; npm run verify')).toBe('npm run verify');
    expect(testRunnerOf('cd gesture-daemon && Z:/SkynetOS/gesture/venv/Scripts/python.exe -m pytest -q')).toBe('pytest');
    expect(testRunnerOf('python -I -m pytest tests/test_cli.py')).toBe('pytest');
    expect(testRunnerOf('cargo test --workspace')).toBe('cargo test');
    expect(testRunnerOf('go test ./...')).toBe('go test');
    expect(testRunnerOf('ctest --preset debug')).toBe('ctest');
    expect(testRunnerOf('./gradlew test')).toBe('gradle');
    expect(testRunnerOf('gradlew.bat check --no-daemon')).toBe('gradle');
    expect(testRunnerOf('dotnet test')).toBe('dotnet test');
    expect(testRunnerOf('npx playwright test')).toBe('playwright');
    expect(testRunnerOf('node --test')).toBe('node --test');
    expect(testRunnerOf('python -m unittest discover')).toBe('unittest');
    expect(testRunnerOf('FOO=1 npx jest --ci')).toBe('jest');
  });

  it('is not fooled by a test runner named inside a message, a search or a path', () => {
    expect(testRunnerOf('git commit -m "run vitest; npm test before merging"')).toBeNull();
    expect(testRunnerOf('grep -rn "pytest" docs')).toBeNull();
    expect(testRunnerOf('cat test/vitest.config.ts')).toBeNull();
    expect(testRunnerOf('npm install')).toBeNull();
    expect(testRunnerOf('npm run typecheck')).toBeNull();
    expect(testRunnerOf('git status')).toBeNull();
    expect(testRunnerOf('')).toBeNull();
  });

  it('does not read past a bounded length', () => {
    expect(testRunnerOf(`${'x '.repeat(5000)}&& npm test`)).toBeNull();
  });
});

describe('what a run said', () => {
  it('vitest: the Tests line, not the Test Files line', () => {
    const out = ' Test Files  1 failed | 262 passed | 1 skipped (264)\n      Tests  2 failed | 5901 passed | 3 skipped (5906)\n   Duration  80s';
    expect(readTestSummary(out)).toEqual({ passed: 5901, failed: 2, skipped: 3 });
    expect(readTestSummary('\u001b[32m      Tests  \u001b[39m\u001b[1m12 passed\u001b[22m (12)')).toEqual({ passed: 12, failed: 0, skipped: 0 });
  });

  it('jest', () => {
    expect(readTestSummary('Tests:       1 failed, 5 passed, 6 total')).toEqual({ passed: 5, failed: 1, skipped: 0 });
  });

  it('pytest, with errors counted as failures', () => {
    expect(readTestSummary('==== 1 failed, 553 passed, 2 skipped, 3 warnings in 41.22s ====')).toEqual({ passed: 553, failed: 1, skipped: 2 });
    expect(readTestSummary('31 passed in 2.10s')).toEqual({ passed: 31, failed: 0, skipped: 0 });
    expect(readTestSummary('=== 2 errors, 10 passed in 1.0s ===')).toEqual({ passed: 10, failed: 2, skipped: 0 });
  });

  it('cargo, summed over its crates', () => {
    const out = 'test result: ok. 12 passed; 0 failed; 1 ignored; 0 measured\n...\ntest result: FAILED. 3 passed; 2 failed; 0 ignored';
    expect(readTestSummary(out)).toEqual({ passed: 15, failed: 2, skipped: 1 });
  });

  it('ctest, dotnet, node --test and unittest', () => {
    expect(readTestSummary('95% tests passed, 2 tests failed out of 40')).toEqual({ passed: 38, failed: 2, skipped: 0 });
    expect(readTestSummary('Failed!  - Failed:     1, Passed:    11, Skipped:     2, Total:    14')).toEqual({ passed: 11, failed: 1, skipped: 2 });
    expect(readTestSummary('# tests 9\n# pass 8\n# fail 1\n# skipped 0')).toEqual({ passed: 8, failed: 1, skipped: 0 });
    expect(readTestSummary('Ran 12 tests in 0.102s\n\nFAILED (failures=1, errors=1, skipped=2)')).toEqual({ passed: 8, failed: 2, skipped: 2 });
    expect(readTestSummary('Ran 4 tests in 0.010s\n\nOK')).toEqual({ passed: 4, failed: 0, skipped: 0 });
  });

  it('says nothing when there is no summary to read', () => {
    expect(readTestSummary('')).toBeNull();
    expect(readTestSummary('BUILD SUCCESSFUL in 12s')).toBeNull();
    expect(readTestSummary('ok  \tgithub.com/x/y\t0.012s')).toBeNull();
  });
});
