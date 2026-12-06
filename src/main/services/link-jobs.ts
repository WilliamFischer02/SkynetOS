import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestTally } from '@shared/link.js';

/**
 * The work a machine does for the link in its OWN checkout (docs/15-LINK.md): reading which commit
 * it is at, and running shards of the test suite. Plain Node, no Electron.
 *
 * Nothing here takes a command from the other machine. A test run is `node <this checkout's own
 * vitest> run --shard=i/n`, with i and n whole numbers that were checked when the frame was read;
 * the program, the arguments and the folder are all this machine's.
 */

export interface GitState {
  /** The checkout's HEAD, or '' when there is no checkout here (an installed copy). */
  commit: string;
  dirty: boolean;
}

function run(file: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve({ code: error ? 1 : 0, stdout: String(stdout) });
    });
  });
}

/** Which commit this checkout is at, and whether anything in it is uncommitted. Never throws. */
export async function readGitState(root: string, git = 'git'): Promise<GitState> {
  if (!existsSync(join(root, '.git'))) return { commit: '', dirty: false };
  const head = await run(git, ['rev-parse', 'HEAD'], root, 5000);
  const commit = head.code === 0 && /^[0-9a-f]{40,64}$/.test(head.stdout.trim()) ? head.stdout.trim() : '';
  if (!commit) return { commit: '', dirty: false };
  // Untracked files count: a new test file on one machine is a different suite.
  const status = await run(git, ['status', '--porcelain'], root, 10_000);
  return { commit, dirty: status.code !== 0 || status.stdout.trim() !== '' };
}

/** vitest's JSON report (the jest shape), down to the counts. */
export function tallyFromReport(raw: unknown, ms: number): TestTally | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (k: string): number | null => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : null);
  const total = n('numTotalTests');
  const passed = n('numPassedTests');
  const failed = n('numFailedTests');
  if (total === null || passed === null || failed === null) return null;
  const files = Array.isArray(r['testResults']) ? r['testResults'].length : (n('numTotalTestSuites') ?? 0);
  const skipped = (n('numPendingTests') ?? 0) + (n('numTodoTests') ?? 0);
  return { files, passed, failed, skipped, ms: Math.max(0, Math.round(ms)) };
}

export type TestLane = 'test' | 'test:timing';

export interface ShardRun {
  ok: boolean;
  message: string;
  tally: TestTally;
}

const SHARD_TIMEOUT_MS = 15 * 60_000;

/**
 * Run shards of this checkout's suite, one after another (each already uses every processor), in
 * the lane `npm test` runs first (`test`), or the timing lane (`test:timing`, never cut: its files
 * hold timing floors and run one at a time, on one machine).
 */
export async function runTestShards(opts: {
  root: string;
  node: string;
  shards: readonly number[];
  of: number;
  lane?: TestLane;
  onStart?: (child: { kill: () => void }) => void;
}): Promise<ShardRun> {
  const cli = join(opts.root, 'node_modules', 'vitest', 'vitest.mjs');
  const zero: TestTally = { files: 0, passed: 0, failed: 0, skipped: 0, ms: 0 };
  if (!existsSync(cli)) return { ok: false, message: 'NO TEST RUNNER IN THIS CHECKOUT — run npm install', tally: zero };
  const lane = opts.lane ?? 'test';
  const started = Date.now();
  const total: TestTally = { ...zero };
  let ok = true;
  const notes: string[] = [];
  const scratch = mkdtempSync(join(tmpdir(), 'skynet-link-tests-'));
  try {
    for (const shard of opts.shards) {
      const out = join(scratch, `shard-${shard}.json`);
      const args = [cli, 'run', '--reporter=json', `--outputFile=${out}`];
      if (lane === 'test' && opts.of > 1) args.push(`--shard=${shard}/${opts.of}`);
      const shardStarted = Date.now();
      const code = await new Promise<number>((resolve) => {
        const child = spawn(opts.node, args, {
          cwd: opts.root, windowsHide: true, stdio: 'ignore',
          // vitest.config.ts chooses the lane by this name, as `npm test` sets it.
          env: { ...process.env, npm_lifecycle_event: lane, CI: '1' }
        });
        const timer = setTimeout(() => { child.kill(); }, SHARD_TIMEOUT_MS);
        opts.onStart?.({ kill: () => child.kill() });
        child.on('error', () => { clearTimeout(timer); resolve(-1); });
        child.on('exit', (exit) => { clearTimeout(timer); resolve(exit ?? -1); });
      });
      let tally: TestTally | null = null;
      try { tally = tallyFromReport(JSON.parse(readFileSync(out, 'utf8')), Date.now() - shardStarted); } catch { tally = null; }
      if (!tally) {
        ok = false;
        notes.push(`shard ${shard} of ${opts.of} did not finish (exit ${code})`);
        continue;
      }
      total.files += tally.files; total.passed += tally.passed; total.failed += tally.failed; total.skipped += tally.skipped;
      if (code !== 0 || tally.failed > 0) ok = false;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  total.ms = Date.now() - started;
  const counts = `${total.passed} passed, ${total.failed} failed, ${total.skipped} skipped in ${total.files} files, ${Math.round(total.ms / 1000)} s`;
  return { ok, message: notes.length ? `${counts}; ${notes.join('; ')}` : counts, tally: total };
}
