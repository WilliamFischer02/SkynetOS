#!/usr/bin/env node
/**
 * The console's proof run:  npm run smoke:console [outDir]
 *
 * Opens the console window, starts ONE real embedded Claude Code session (a probe on Haiku, bound
 * to this repo's folder, on a board id no board file has), waits for Claude Code's hooks to report
 * the turn finished, and photographs the window at each step. Exit code 0 only if the probe's tab
 * reached DONE. Pictures and `console-smoke.log` land in the out directory (default `.smoke`).
 *
 * The logic is in src/main/services/console-smoke.ts. It costs one short Haiku turn, and needs
 * Claude Code signed in on this machine. It does not take over from a running SkynetOS: a smoke
 * run skips the single-instance lock.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import electron from 'electron';

const outDir = resolve(process.argv[2] ?? join(process.cwd(), '.smoke'));
mkdirSync(outDir, { recursive: true });

if (!existsSync(join(process.cwd(), 'out', 'main', 'index.js'))) {
  console.error('out/main/index.js missing — run `npx electron-vite build` first.');
  process.exit(2);
}

const child = spawn(electron, ['.'], {
  env: { ...process.env, SKYNET_SMOKE_DIR: outDir, SKYNET_SMOKE_CONSOLE: '1' },
  stdio: 'inherit'
});

child.on('exit', (code) => {
  console.log(`\nelectron exited with ${code}. Pictures and console-smoke.log in ${outDir}`);
  process.exit(code ?? 0);
});
