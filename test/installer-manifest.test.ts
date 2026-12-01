import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The installer's manifest, held against the program it packs (docs/09 § What is inside the
 * installer).
 *
 * WHY THIS FILE EXISTS. Until 2026-12-01 nothing compared `electron-builder.yml` with what main
 * reads from beside the executable. Two things were missing and no test said so: the speech
 * server's script (an installed copy with the `server` backend had nothing to start) and the
 * gesture daemon's code (an installed copy said NOT IN THIS BUILD). From source both are simply
 * there, so every run William made hid it.
 *
 * WHAT IT DOES NOT PROVE. No packaged build is made here. That electron-builder reads these
 * entries the way this file does, and that the packed program starts its child processes, is
 * proven only by `npm run pack` and a run of what it builds.
 */

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const yml = read('electron-builder.yml');

interface Shipped { from: string; to: string; filter: string[] }

/** The `extraResources` block, read line by line: no YAML parser is a dependency of this repo. */
function extraResources(text: string): Shipped[] {
  const lines = text.split('\n');
  const start = lines.indexOf('extraResources:');
  if (start < 0) throw new Error('electron-builder.yml has no extraResources block');
  const out: Shipped[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^[^\s#]/.test(line)) break; // the next top-level key ends the block
    const from = /^ {2}- from: (.+)$/.exec(line);
    if (from) { out.push({ from: from[1]!.trim(), to: '', filter: [] }); continue; }
    const last = out[out.length - 1];
    if (!last) continue;
    const to = /^ {4}to: (.+)$/.exec(line);
    if (to) { last.to = to[1]!.trim(); continue; }
    const pattern = /^ {6}- "(.+)"$/.exec(line);
    if (pattern) last.filter.push(pattern[1]!);
  }
  return out;
}

/** The `files` block: what goes INTO app.asar. */
function asarFiles(text: string): string[] {
  const lines = text.split('\n');
  const start = lines.indexOf('files:');
  if (start < 0) throw new Error('electron-builder.yml has no files block');
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^[^\s#]/.test(line)) break;
    const entry = /^ {2}- (.+)$/.exec(line);
    if (entry) out.push(entry[1]!.trim());
  }
  return out;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const shipped = extraResources(yml);

/** A path under the program's folder is covered when the manifest ships it, or ships into it. */
function covered(path: string, list: Shipped[] = shipped): boolean {
  return list.some((entry) => entry.to === path || path.startsWith(`${entry.to}/`) || entry.to.startsWith(`${path}/`));
}

/**
 * Every literal path main joins onto the program's folder: `join(programRoot(), 'a', 'b')`,
 * `join(process.resourcesPath, 'a')`, and the speech server's `process.resourcesPath ?? process.cwd()`.
 */
function programReads(): Array<{ file: string; path: string }> {
  const call = /join\(\s*(?:programRoot\(\)|process\.resourcesPath(?:\s*\?\?\s*process\.cwd\(\))?)\s*,\s*((?:'[^']+'\s*,?\s*)+)\)/g;
  const out: Array<{ file: string; path: string }> = [];
  for (const file of walk(join(ROOT, 'src', 'main')).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(call)) {
      const path = [...match[1]!.matchAll(/'([^']+)'/g)].map((part) => part[1]!).join('/');
      out.push({ file: relative(ROOT, file).replace(/\\/g, '/'), path });
    }
  }
  return out;
}

describe('the installer carries every file main reads from beside the executable', () => {
  const reads = programReads();

  it('the reader of main finds the reads it is known to make (so an empty list is not a pass)', () => {
    const paths = reads.map((entry) => entry.path);
    for (const known of [
      'tools/skynet-mcp.mjs', 'tools/skynet-comms-mcp.mjs', 'tools/speech-server.py',
      'schema/board.schema.json', 'loadout', 'gesture-daemon', 'mediapipe', 'build-info.json'
    ]) expect(paths, known).toContain(known);
  });

  it('each of them is in electron-builder.yml', () => {
    const missing = reads.filter((entry) => !covered(entry.path)).map((entry) => `${entry.path} (read in ${entry.file})`);
    expect(missing).toEqual([]);
  });

  it('CONTROL: the manifest as it stood before 2026-12-01 fails this, on exactly the two files that were missing', () => {
    const before = yml
      .replace(/ {2}- from: tools\/speech-server\.py\n {4}to: tools\/speech-server\.py\n/, '')
      .replace(/ {2}- from: gesture-daemon\/gesture_daemon\n {4}to: gesture-daemon\/gesture_daemon\n {4}filter:\n(?: {6}- ".*"\n)+/, '');
    const then = extraResources(before);
    expect(then.length).toBe(shipped.length - 2);
    const missing = [...new Set(reads.filter((entry) => !covered(entry.path, then)).map((entry) => entry.path))].sort();
    expect(missing).toEqual(['gesture-daemon', 'tools/speech-server.py']);
  });

  it('the programs main starts as child processes are whole files, under the names main asks for', () => {
    for (const script of ['tools/skynet-mcp.mjs', 'tools/skynet-comms-mcp.mjs', 'tools/speech-server.py']) {
      expect(existsSync(join(ROOT, script)), `${script} is in the repo`).toBe(true);
      expect(shipped.filter((entry) => entry.from === script && entry.to === script), script).toHaveLength(1);
    }
  });

  it('the tray icons, which main reaches through a variable, are listed too', () => {
    expect(read('src/main/services/tray.ts')).toMatch(/programRoot\(\)/);
    expect(covered('assets/tray')).toBe(true);
  });
});

describe('the gesture daemon ships as its code and nothing else', () => {
  const daemon = shipped.filter((entry) => entry.from.startsWith('gesture-daemon'));

  it('one entry: the package, to the folder main runs it from, .py files only', () => {
    expect(daemon).toEqual([{
      from: 'gesture-daemon/gesture_daemon',
      to: 'gesture-daemon/gesture_daemon',
      filter: ['**/*.py', '!**/__pycache__/**']
    }]);
  });

  it('main looks for exactly what that entry puts there', () => {
    // services/gesture-daemon.ts: the precheck, and `python -m gesture_daemon` with daemonDir as cwd.
    expect(read('src/main/services/gesture-daemon.ts')).toContain("join(options.daemonDir, 'gesture_daemon', '__main__.py')");
    expect(read('src/main/services/gesture-os.ts')).toContain("daemonDir: join(programRoot(), 'gesture-daemon')");
    expect(existsSync(join(ROOT, 'gesture-daemon', 'gesture_daemon', '__main__.py'))).toBe(true);
  });

  it('the .py filter drops nothing the daemon needs: the package holds only .py files', () => {
    const others = walk(join(ROOT, 'gesture-daemon', 'gesture_daemon'))
      .map((file) => relative(ROOT, file).replace(/\\/g, '/'))
      .filter((file) => !file.includes('/__pycache__/') && !file.endsWith('.py'));
    expect(others).toEqual([]);
  });
});

describe('nothing of his hands, and nothing private, can ride in an installer', () => {
  // The places that hold real recordings or private files on the machine that builds. All three are
  // git-ignored, which is exactly why a manifest entry would pick them up without a diff showing it.
  const NEVER = ['private', 'test/fixtures/gesture', 'gesture-daemon/tests/fixtures/real'];

  it('no entry is one of those places, holds one, or is inside one', () => {
    for (const entry of shipped) {
      for (const never of NEVER) {
        const touches = entry.from === never || never.startsWith(`${entry.from}/`) || entry.from.startsWith(`${never}/`);
        expect(touches, `${entry.from} would carry ${never}`).toBe(false);
      }
    }
  });

  it('no entry ships the tests, the daemon folder whole, or the repo whole', () => {
    for (const entry of shipped) {
      expect(['.', './', 'gesture-daemon', 'gesture-daemon/tests', 'test'], entry.from).not.toContain(entry.from);
      expect(entry.from.startsWith('test/'), entry.from).toBe(false);
      expect(entry.from.startsWith('gesture-daemon/tests'), entry.from).toBe(false);
    }
  });

  it('app.asar is the build output and package.json, and nothing wider', () => {
    expect(asarFiles(yml)).toEqual(['out/**/*', 'package.json']);
  });

  it('every entry has somewhere to go', () => {
    for (const entry of shipped) expect(entry.to, entry.from).not.toBe('');
  });
});

describe('docs/09 says what is inside', () => {
  const doc = read('docs/09-RELEASE.md');

  it('names every place the manifest fills', () => {
    for (const entry of shipped) {
      const name = /^(tools|assets)\//.test(entry.to) ? entry.to : entry.to.split('/')[0]!;
      expect(doc.includes(name), `docs/09 does not mention ${name}`).toBe(true);
    }
  });

  it('no longer says node-pty is left out', () => {
    expect(doc).not.toMatch(/`node-pty` is excluded/);
    expect(yml).toMatch(/\nasarUnpack:\n {2}- node_modules\/node-pty\/\*\*/);
  });
});
