/*
 * tools/workbench-probe-orbits.mjs — the node-side half of `workbench-probe.mjs orbits`.
 *
 * docs/14-WORKBENCH.md § The orbit. The eight satellites, their cards and their trajectories, in the
 * probe's window that is never shown: the stills, a census of the colours on each, and the frame
 * budget with eight cards and every trail live, beside the same frames with the layer off.
 *
 *   npx electron tools/workbench-probe.mjs orbits [--no-budget] [--no-stills]
 *
 * WHAT IT IS FED. A read-only sample of this repo's own files (and one real file outside it, to show
 * what a card does outside the trusted roots: its contents are never read here, as main never reads
 * them). For each, what git says happened to it: untracked is a file that was created, modified is
 * one that was edited (its text at HEAD is the "before"), anything else was read. They are replayed
 * in the order they were last modified. `git` is asked with --no-optional-locks: nothing in the
 * repo, the index included, is written.
 *
 * The stills go to private/workbench-stills/orbits/ with orbits.json beside them. Nothing of
 * SkynetOS is started and no window is shown.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 60 frames a second with 8 ms to spare (packages/shared/workbench-budget.ts `WB_BUDGET.totalMs`). */
const TOTAL_MS = 1000 / 60 - 8;
const TEXT_CAP = 96 * 1024;

/** Real paths, of every kind a card can show. Missing ones are left out and said to be. */
const CANDIDATES = [
  'docs/02-VISUAL-LANGUAGE.md', 'docs/14-WORKBENCH.md', 'CLAUDE.md', 'handoff.md',
  'src/renderer/hologram/gl.ts', 'src/renderer/hologram/globe.ts', 'src/renderer/hologram/scene.ts', 'src/renderer/hologram/renderer.ts', 'src/renderer/hologram/post.ts',
  'packages/shared/holo-scene.ts', 'packages/shared/workbench-camera.ts', 'packages/shared/workbench-sim.ts', 'packages/shared/workbench-orbits.ts',
  'packages/shared/workbench-cards.ts', 'test/workbench-orbits.test.ts', 'src/main/services/activity-feed.ts',
  'src/renderer/hologram', 'packages/shared', 'assets/fonts/DepartureMono-Regular.otf', 'assets/palettes/skynet.gpl', 'package.json'
];
/** One real file that is not under this repo: touched, never read. */
const OUTSIDE = ['C:/Windows/System32/drivers/etc/hosts', 'C:/Windows/win.ini'];

function head(path) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(TEXT_CAP);
    return buf.subarray(0, readSync(fd, buf, 0, TEXT_CAP, 0)).toString('utf8');
  } finally { closeSync(fd); }
}

export function sample(repo, say) {
  const git = (args) => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }).toString();
  const status = new Map();
  for (const line of git(['status', '--porcelain', '--untracked-files=all']).split('\n')) {
    if (line.length > 3) status.set(line.slice(3).replace(/^"|"$/g, ''), line.slice(0, 2));
  }
  const files = [];
  for (const rel of CANDIDATES) {
    const path = join(repo, rel);
    if (!existsSync(path)) { say(`[orbits] not in this tree, left out: ${rel}`); continue; }
    const st = statSync(path);
    const directory = st.isDirectory();
    const code = status.get(rel) ?? '';
    const created = code === '??';
    const verb = directory ? 'browse' : created ? 'write' : code.includes('M') ? 'edit' : 'read';
    const file = { path, directory, verb, created, trusted: true, mtime: st.mtimeMs, born: st.birthtimeMs };
    if (directory) file.entries = readdirSync(path, { withFileTypes: true }).slice(0, 120).map((e) => ({ name: e.name, directory: e.isDirectory() }));
    else if (/\.(md|ts|tsx|mjs|json|gpl|txt|css)$/i.test(rel)) {
      file.text = head(path);
      if (verb === 'edit') { try { file.before = git(['show', `HEAD:${rel}`]).slice(0, TEXT_CAP); } catch { /* not at HEAD: typed whole */ } }
    }
    files.push(file);
  }
  const outside = OUTSIDE.find((p) => existsSync(p));
  if (outside) { const st = statSync(outside); files.push({ path: outside, directory: false, verb: 'read', created: false, trusted: false, mtime: st.mtimeMs, born: st.birthtimeMs }); }
  // Replayed in the order they were really last modified; the one outside the repo among the last, so it is one of the eight.
  files.sort((a, b) => a.mtime - b.mtime);
  if (outside) { const i = files.findIndex((f) => !f.trusted); const [f] = files.splice(i, 1); files.splice(Math.max(0, files.length - 4), 0, f); }
  return files;
}

/** Runs the mode. `js` evaluates in the probe's page; returns how many things failed. */
export async function orbits(js, { say, repo }) {
  let failed = 0;
  const STILLS = join(repo, 'private', 'workbench-stills', 'orbits');
  mkdirSync(STILLS, { recursive: true });
  const files = sample(repo, say);
  const loaded = await js(`ProbeWork.orbitsLoad(${JSON.stringify(files)})`);
  say(`[orbits] the replay: ${loaded.length} real files, oldest change first`);
  for (const f of loaded) say(`[orbits]   ${f.action.padEnd(6)} ${f.kind.padEnd(6)} ${f.name.padEnd(28)} pin ${String(f.lat).padStart(4)}, ${String(f.lon).padStart(5)}  contents: ${f.content}`);

  const index = [];
  const save = (result, what) => {
    if (!result || result.error) { say(`[orbits] ${what} REFUSED: ${result?.error ?? 'no result'}`); failed++; return; }
    for (const s of result.shots) {
      if (s.error) { say(`[orbits] ${s.name}: ${s.error}`); failed++; continue; }
      writeFileSync(join(STILLS, `${s.name}.png`), Buffer.from(s.url.split(',')[1], 'base64'));
      if (s.cropUrl) writeFileSync(join(STILLS, `${s.name}-closeup.png`), Buffer.from(s.cropUrl.split(',')[1], 'base64'));
      // Inside, nothing but this layer, the wall and the dither are on the canvas: exactly the palette, or it is a bug.
      const inside = s.enter >= 0.99;
      if (inside && s.off.length) failed++;
      index.push({ file: `${s.name}.png`, closeup: s.cropUrl ? `${s.name}-closeup.png` : null, says: s.says, enter: s.enter, colours: s.colours, offPalette: s.off, counts: s.counts, cards: s.cards, frameMs: s.passes.total });
      say(`[orbits] ${s.name}.png ${s.size[0]}x${s.size[1]} enter ${s.enter.toFixed(2)} | ${s.cards.length} cards (${s.cards.map((c) => `${c.leaving ? '<' : ''}${c.strip}`).join(' ')}) | ${s.counts.lines + s.counts.front} line segments, ${s.counts.prims} card primitives, ${s.counts.light} tendril vertices | colours ${s.colours}${s.off.length ? ` OFF PALETTE${inside ? ' (INSIDE: A BUG)' : ''}: ${s.off.slice(0, 6).map((c) => `${c.hex} x${c.count}`).join(' ')}` : ' (all palette)'}${s.cropMissed ? ` | NO CLOSE-UP: ${s.cropMissed} is not on the picture` : ''}`);
      say(`[orbits]     ${s.says}`);
    }
  };

  if (!process.argv.includes('--no-stills')) {
    const hd = { tag: '1080-f2', width: 1920, height: 1080, fraction: 2 };
    save(await js(`ProbeWork.orbitShotsEight(${JSON.stringify(hd)})`), 'eight satellites, 1920 x 1080');
    save(await js(`ProbeWork.orbitShotsEight(${JSON.stringify({ tag: 'portrait-f2', width: 720, height: 1280, fraction: 2 })})`), 'eight satellites, 720 x 1280');
    save(await js(`ProbeWork.orbitShotsEight(${JSON.stringify({ tag: '1080-f1', width: 1920, height: 1080, fraction: 1 })})`), 'eight satellites, 1920 x 1080 at 1/1');
    save(await js(`ProbeWork.orbitShotsStates(${JSON.stringify(hd)})`), 'a card in each state');
    save(await js(`ProbeWork.orbitShotsFlight(${JSON.stringify({ ...hd, inside: true })})`), 'a flight, inside');
    save(await js(`ProbeWork.orbitShotsFlight(${JSON.stringify({ ...hd, inside: false })})`), 'a flight, outside');
    writeFileSync(join(STILLS, 'orbits.json'), JSON.stringify({ made: new Date().toISOString(), replay: loaded, stills: index }, null, 2));
    say(`[orbits] ${index.length} stills in ${STILLS}`);
  }

  if (!process.argv.includes('--no-budget')) {
    const f = (q) => `${q.p50.toFixed(1)}/${q.p95.toFixed(1)}`;
    const table = [];
    for (const [width, height] of [[1920, 1080], [720, 1280]]) {
      for (const fraction of [2, 1]) {
        for (const state of ['outside', 'mid', 'inside']) {
          const row = {};
          for (const on of [true, false]) {
            const spec = { width, height, fraction, state, frames: 300, orbits: on };
            const g = await js(`ProbeWork.orbitGpuTime(${JSON.stringify({ ...spec, frames: 200 })})`);
            const synced = await js(`ProbeWork.orbitBudget(${JSON.stringify({ ...spec, measure: true })})`);
            const cpu = await js(`ProbeWork.orbitBudget(${JSON.stringify({ ...spec, measure: false })})`);
            table.push({ spec, gpu: g, synced, cpu });
            const tag = on ? 'orbits' : 'bare  ';
            if (synced.error || cpu.error) { say(`[orbit-budget] ${width}x${height} 1/${fraction} ${state} ${tag}: ${synced.error ?? cpu.error}`); failed++; continue; }
            const over = on && synced.total.p95 > TOTAL_MS;
            if (over) failed++;
            row[on ? 'on' : 'off'] = { synced, cpu };
            say(`[orbit-budget] ${width}x${height} 1/${fraction} ${state.padEnd(7)} ${tag} ${on ? `${synced.cards} cards, up to ${synced.most.lines + synced.most.front} segments, ${synced.most.prims} prims, ${synced.most.light} tendril verts` : 'the layer off'} | GPU waited for: sim ${f(synced.sim)} light ${f(synced.intensity)} dither ${f(synced.post)} blocks ${f(synced.upscale)} overlay ${f(synced.overlay)} TOTAL ${f(synced.total)} | CPU submit: sim ${f(cpu.sim)} light ${f(cpu.intensity)} TOTAL ${f(cpu.total)} | GPU alone ${g.error ? 'n/a' : `${g.gpu.p50.toFixed(3)}/${g.gpu.p95.toFixed(3)}`} (p50/p95 ms)${over ? '  OVER BUDGET' : ''}`);
          }
          if (row.on && row.off) say(`[orbit-budget]   the layer's own cost there: light +${(row.on.synced.intensity.p50 - row.off.synced.intensity.p50).toFixed(2)} ms with the GPU waited for, +${(row.on.cpu.intensity.p50 - row.off.cpu.intensity.p50).toFixed(2)} ms of CPU; whole frame ${f(row.on.synced.total)} against ${f(row.off.synced.total)}`);
        }
      }
    }
    writeFileSync(join(STILLS, 'orbit-budget.json'), JSON.stringify(table, null, 2));
    say(failed ? `[orbit-budget] FAILED: ${failed}` : `[orbit-budget] PASS: every row with eight cards and every trail live is under ${TOTAL_MS.toFixed(2)} ms at p95 with the GPU waited for`);
  }
  return failed;
}
