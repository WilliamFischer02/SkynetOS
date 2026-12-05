/**
 * A local test run, as the console's test bar sees it (William, 2026-12-05: "a vertical progress bar
 * that dynamically changes as tests complete and failed tests become red parts of the bar").
 *
 * An embedded agent's hooks show every command it runs (`PreToolUse`) and that command's output when
 * it ends (`PostToolUse`). Two questions are asked of them, here, purely:
 *
 *   - `testRunnerOf`: is this command a test run, and by which runner? Only the RUNNER'S NAME leaves
 *     this file. The command line itself is never kept or shown: it can carry a path, a token, a
 *     filter he typed, and none of that is the bar's business.
 *   - `readTestSummary`: what did the run's own summary line say? Read from the runner's own words,
 *     never estimated. A run that printed no summary has no counts, and the bar says so.
 *
 * There is no live per-test progress: a command's output reaches SkynetOS once, when it ends. While a
 * run is going the bar says RUNNING, with no numbers it does not have.
 */

/** Past this a "command" is not one a person or an agent typed: it is not read. */
const MAX_COMMAND = 4000;
/** Only the end of a run's output is read: that is where every runner prints its summary. */
const MAX_OUTPUT = 20_000;

/** The words a runner can be named by, and nothing else. */
export const TEST_RUNNERS = [
  'vitest', 'jest', 'playwright', 'pytest', 'unittest', 'cargo test', 'go test', 'ctest', 'gradle',
  'dotnet test', 'node --test', 'make test', 'npm test', 'npm run test', 'npm run verify',
  'pnpm test', 'pnpm run test', 'pnpm run verify', 'yarn test', 'yarn run test', 'yarn run verify',
  'bun test', 'bun run test', 'bun run verify'
] as const;

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PACKAGE_SCRIPTS = new Set(['test', 'verify']);
const PYTHONS = new Set(['python', 'python3', 'py', 'uv', 'poetry', 'pipenv']);
const RUNNER_SET: ReadonlySet<string> = new Set(TEST_RUNNERS);

/** `C:\x\python.exe` → `python`; `./gradlew` → `gradlew`; `gradlew.bat` → `gradlew`. */
function commandName(token: string): string {
  const base = token.split(/[\\/]/).pop() ?? token;
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
}

function runnerOfSegment(segment: string): string | null {
  // Leading `NAME=value` assignments are the shell's, not the command's.
  const bare = segment.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');
  let tokens = bare.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  let first = commandName(tokens[0]!);
  if (first === 'npx' || first === 'bunx' || first === 'pnpx') {
    tokens = tokens.slice(1).filter((t, i) => i > 0 || !t.startsWith('-'));
    if (!tokens.length) return null;
    first = commandName(tokens[0]!);
  }
  const second = tokens[1]?.toLowerCase();

  if (first === 'vitest') return 'vitest';
  if (first === 'jest') return 'jest';
  if (first === 'playwright') return second === 'test' ? 'playwright' : null;
  if (first === 'pytest' || first === 'py.test') return 'pytest';
  if (PYTHONS.has(first)) {
    if (/(?:^|\s)-m\s+pytest\b/.test(bare) || tokens.slice(1).some((t) => commandName(t) === 'pytest')) return 'pytest';
    if (/(?:^|\s)-m\s+unittest\b/.test(bare)) return 'unittest';
    return null;
  }
  if (first === 'cargo') return tokens.slice(1, 3).some((t) => t === 'test') ? 'cargo test' : null;
  if (first === 'go') return second === 'test' ? 'go test' : null;
  if (first === 'ctest') return 'ctest';
  if (first === 'gradlew' || first === 'gradle') {
    return tokens.slice(1).some((t) => /^(?::?[\w-]+:)*(?:test|check)$/.test(t)) ? 'gradle' : null;
  }
  if (first === 'dotnet') return second === 'test' ? 'dotnet test' : null;
  if (first === 'node') return tokens.includes('--test') ? 'node --test' : null;
  if (first === 'make') return second === 'test' || second === 'check' ? 'make test' : null;
  if (PACKAGE_MANAGERS.has(first)) {
    const run = second === 'run' || second === 'run-script';
    const script = (run ? tokens[2] : tokens[1])?.toLowerCase().split(':')[0];
    if (!script || !PACKAGE_SCRIPTS.has(script)) return null;
    const name = run ? `${first} run ${script}` : `${first} ${script}`;
    return RUNNER_SET.has(name) ? name : null;
  }
  return null;
}

/** The runner a command runs, from `TEST_RUNNERS`, or null when it is not a test run. */
export function testRunnerOf(command: unknown): string | null {
  if (typeof command !== 'string' || !command.trim() || command.length > MAX_COMMAND) return null;
  // A runner's name inside a quoted string is a message, a search or a commit, never the command.
  const unquoted = command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
  for (const segment of unquoted.split(/&&|\|\||[;|\n]/)) {
    const runner = runnerOfSegment(segment);
    if (runner) return runner;
  }
  return null;
}

export interface TestSummary {
  passed: number;
  failed: number;
  skipped: number;
}

/* eslint-disable no-control-regex */
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/* eslint-enable no-control-regex */

function num(text: string | undefined): number {
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 10_000_000) : 0;
}

/** `2 failed | 5901 passed | 3 skipped` and the like, read word by word. */
function countWords(line: string): TestSummary | null {
  const out: TestSummary = { passed: 0, failed: 0, skipped: 0 };
  let any = false;
  for (const m of line.matchAll(/(\d+)\s+(passed|failed|skipped|todo|errors?|xfailed|xpassed|flaky)\b/g)) {
    const n = num(m[1]);
    const word = m[2]!;
    any = true;
    if (word === 'passed' || word === 'xpassed' || word === 'flaky') out.passed += n;
    else if (word === 'failed' || word === 'error' || word === 'errors') out.failed += n;
    else out.skipped += n;
  }
  return any ? out : null;
}

function lastLine(text: string, pattern: RegExp): string | null {
  let found: string | null = null;
  for (const line of text.split(/\r?\n/)) if (pattern.test(line)) found = line;
  return found;
}

const READERS: ReadonlyArray<(text: string) => TestSummary | null> = [
  // vitest: `      Tests  2 failed | 5901 passed | 3 skipped (5906)` (not `Test Files`).
  (text) => { const line = lastLine(text, /^\s*Tests\s+\d/); return line ? countWords(line) : null; },
  // jest: `Tests:       1 failed, 5 passed, 6 total`.
  (text) => { const line = lastLine(text, /^\s*Tests:\s+\d/); return line ? countWords(line) : null; },
  // pytest: `==== 1 failed, 553 passed, 2 skipped in 41.22s ====` or `31 passed in 2.10s`.
  (text) => { const line = lastLine(text, /\b\d+\s+(?:passed|failed|errors?)\b.*\bin\s+[\d.]+s\b/); return line ? countWords(line) : null; },
  // cargo: one `test result:` per crate, summed.
  (text) => sumOf(text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g), (m) => ({ passed: num(m[1]), failed: num(m[2]), skipped: num(m[3]) })),
  // ctest: `95% tests passed, 2 tests failed out of 40`.
  (text) => {
    const m = /tests passed, (\d+) tests? failed out of (\d+)/.exec(text);
    return m ? { passed: Math.max(0, num(m[2]) - num(m[1])), failed: num(m[1]), skipped: 0 } : null;
  },
  // dotnet: `Failed!  - Failed:     1, Passed:    11, Skipped:     2, Total:    14`, per project.
  (text) => sumOf(text.matchAll(/Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+)/g), (m) => ({ passed: num(m[2]), failed: num(m[1]), skipped: num(m[3]) })),
  // node --test (TAP): `# pass 8` / `# fail 1` / `# skipped 0`.
  (text) => {
    const pass = /^# pass (\d+)/m.exec(text);
    const fail = /^# fail (\d+)/m.exec(text);
    if (!pass && !fail) return null;
    const skipped = /^# skipped (\d+)/m.exec(text);
    return { passed: num(pass?.[1]), failed: num(fail?.[1]), skipped: num(skipped?.[1]) };
  },
  // unittest: `Ran 12 tests in 0.102s` then `OK` or `FAILED (failures=1, errors=1, skipped=2)`.
  (text) => {
    const ran = /^Ran (\d+) tests? in /m.exec(text);
    if (!ran) return null;
    const verdict = /^(OK|FAILED)\b(?: \(([^)]*)\))?/m.exec(text);
    if (!verdict) return null;
    const field = (key: string): number => num(new RegExp(`${key}=(\\d+)`).exec(verdict[2] ?? '')?.[1]);
    const failed = field('failures') + field('errors');
    const skipped = field('skipped');
    return { passed: Math.max(0, num(ran[1]) - failed - skipped), failed, skipped };
  },
  // playwright: `  3 passed (5.2s)` lines, alone on their line.
  (text) => sumOf(text.matchAll(/^\s*(\d+)\s+(passed|failed|flaky|skipped)(?:\s+\([\d.]+m?s\))?\s*$/gm), (m) => countWords(`${m[1]} ${m[2]}`))
];

/** Several summaries of one run (one per crate, project or file), added up; null when there were none. */
function sumOf(matches: Iterable<RegExpMatchArray>, read: (m: RegExpMatchArray) => TestSummary | null): TestSummary | null {
  const total: TestSummary = { passed: 0, failed: 0, skipped: 0 };
  let any = false;
  for (const m of matches) {
    const one = read(m);
    if (!one) continue;
    any = true;
    total.passed += one.passed;
    total.failed += one.failed;
    total.skipped += one.skipped;
  }
  return any ? total : null;
}

/** The counts a run's own summary gives, or null when its output has none this can read. */
export function readTestSummary(output: unknown): TestSummary | null {
  if (typeof output !== 'string' || !output) return null;
  const text = output.slice(-MAX_OUTPUT).replace(ANSI, '');
  for (const read of READERS) {
    const summary = read(text);
    if (summary && summary.passed + summary.failed + summary.skipped > 0) return summary;
  }
  return null;
}

/**
 * The text a hook's `tool_response` (or a failure's `error`) carries, whatever its shape: Claude
 * Code's Bash gives `{ stdout, stderr, … }`; another tool may give a string or `{ output }`.
 */
export function outputOf(response: unknown): string {
  if (typeof response === 'string') return response.slice(-MAX_OUTPUT);
  if (!response || typeof response !== 'object' || Array.isArray(response)) return '';
  const r = response as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ['stdout', 'stderr', 'output', 'content']) {
    const value = r[key];
    if (typeof value === 'string') parts.push(value.slice(-MAX_OUTPUT));
  }
  return parts.join('\n').slice(-MAX_OUTPUT * 2);
}
