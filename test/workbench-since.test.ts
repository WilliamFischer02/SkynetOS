/**
 * "Since you left": main's service (src/main/services/workbench-since.ts), end to end on a real
 * disk in a temporary folder: transcripts written by hand in Claude Code's format, files with the
 * modified times the test gives them, a clock the test holds.
 *
 * Held here: when he left is written beside itself and renamed over, and survives being damaged by
 * saying so; a report is built from what really happened; it never rejects and never waits on a
 * disk that will not answer; it asks the disk about nothing outside the trusted roots and opens no
 * file but a transcript; and nothing a transcript or a file SAYS reaches the report.
 * The names are placeholders; that is allowed here and nowhere else.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { normalisePath } from '@shared/usage.js';
import type { SinceHint } from '@shared/workbench-since-build.js';
import { SINCE_FIRST_WINDOW_MS, SINCE_MAX_WINDOW_MS, type SinceReport } from '@shared/workbench-since.js';
import {
  SINCE_FILE, createWorkbenchSince, initWorkbenchSince, nodeSinceFs, workbenchSince, workbenchSinceFollow,
  type SinceFs, type WorkbenchSinceDeps
} from '../src/main/services/workbench-since.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

const POISON = {
  prompt: 'POISON-PROMPT rename the thing',
  written: 'POISON-WRITTEN const key = "abc";',
  output: 'POISON-OUTPUT all green',
  command: 'POISON-COMMAND git merge main',
  said: 'POISON-SAID done.',
  onDisk: 'POISON-ONDISK the text of a file on disk'
};

// Lower-case, so a normalised path is the path on a disk that minds the case.
const base = join(tmpdir(), `since-svc-${process.pid}-${T0.toString(36)}`);
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Line = Record<string, unknown>;
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * RESTATED (review 4, 2026-11-30): a change is dated by the LATER of a file's modified time and its change
 * time, and a test cannot set a change time (`utimes` moves it to the real now: that is the finding the rule
 * answers). So the disk this rig hands the service reports each fixture's change time as the modified time
 * the test gave it, which is what an honest write leaves. test/review4-claims.test.ts holds the real thing.
 */
const fixtureStat: SinceFs['stat'] = async (path) => {
  const st = await nodeSinceFs.stat(path);
  return { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, ctimeMs: st.mtimeMs, isDirectory: () => st.isDirectory() };
};

interface Calls { stat: string[]; open: string[]; readFile: string[]; writeFile: string[]; rename: [string, string][]; readdir: string[] }

let rigs = 0;
function rig(over: Partial<WorkbenchSinceDeps> = {}, fsOver: Partial<SinceFs> = {}) {
  const dir = join(base, `r${++rigs}`);
  const userData = join(dir, 'userdata');
  const projects = join(dir, 'projects');
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  mkdirSync(projects, { recursive: true });
  const clock = { now: T0 };
  const calls: Calls = { stat: [], open: [], readFile: [], writeFile: [], rename: [], readdir: [] };
  const known: { path: string }[] = [];
  const logged: string[] = [];
  const fs: SinceFs = {
    readdir: (d) => { calls.readdir.push(d); return (fsOver.readdir ?? nodeSinceFs.readdir)(d); },
    stat: (p) => { calls.stat.push(p); return (fsOver.stat ?? fixtureStat)(p); },
    open: (p) => { calls.open.push(p); return (fsOver.open ?? nodeSinceFs.open)(p); },
    readFile: (p) => { calls.readFile.push(p); return (fsOver.readFile ?? nodeSinceFs.readFile)(p); },
    writeFile: (p, text) => { calls.writeFile.push(p); return (fsOver.writeFile ?? nodeSinceFs.writeFile)(p, text); },
    rename: (from, to) => { calls.rename.push([from, to]); return (fsOver.rename ?? nodeSinceFs.rename)(from, to); },
    mkdir: (d) => (fsOver.mkdir ?? nodeSinceFs.mkdir)(d)
  };
  const since = createWorkbenchSince({
    now: () => clock.now, userData, known: () => known, trustedRoots: () => [repo], projectsDir: projects, fs, log: (line) => { logged.push(line); },
    // 2026-11-30: without word of what the program itself wrote, no change is called his (it fails closed). Here it wrote
    // nothing, and has known so since before any test's window. test/review3-claims.test.ts holds the cases where it did.
    own: { wrote: () => false, touched: () => false, knownFrom: () => 0 },
    ...over
  });
  /** A file under the repo, with the text a real one would have and the time the test gives it. */
  const put = (rel: string, mtime: number): string => {
    const file = join(repo, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, POISON.onDisk);
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  const at = (rel: string): string => normalisePath(join(repo, rel));
  const know = (...rels: string[]): void => { for (const rel of rels) known.push({ path: join(repo, rel) }); };

  let serial = 0;
  const head = (session: string, time: number, extra: Line = {}): Line => ({ parentUuid: `p${++serial}`, isSidechain: false, userType: 'external', cwd: repo, sessionId: session, version: '2.1.0', uuid: `u${++serial}`, timestamp: iso(time), ...extra });
  const lines = (session: string) => ({
    prompt: (time: number): Line => ({ ...head(session, time), type: 'user', promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content: POISON.prompt } }),
    call: (time: number, id: string, name: string, input: Line): Line => ({ ...head(session, time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } }),
    write: (time: number, id: string, file: string): Line => ({ ...head(session, time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content: POISON.written } }] } }),
    edit: (time: number, id: string, file: string): Line => ({ ...head(session, time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file, old_string: POISON.written, new_string: POISON.written } }] } }),
    bash: (time: number, id: string): Line => ({ ...head(session, time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: POISON.command } }] } }),
    answer: (time: number, id: string, opts: { error?: boolean; created?: boolean } = {}): Line => ({
      ...head(session, time), type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: POISON.output, ...(opts.error ? { is_error: true } : {}) }] },
      toolUseResult: opts.error ? POISON.output : { type: opts.created ? 'create' : 'update', content: POISON.written, originalFile: POISON.written, stdout: POISON.output }
    }),
    end: (time: number): Line[] => [
      { ...head(session, time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: POISON.said }] } },
      { ...head(session, time + 1), type: 'system', subtype: 'turn_duration', durationMs: 5 }
    ]
  });
  /** A transcript where Claude Code keeps them. */
  const transcript = (session: string, body: Line[], mtime: number, subagent?: string): string => {
    const folder = subagent ? join(projects, 'c--work-app', session, 'subagents') : join(projects, 'c--work-app');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, subagent ? `agent-${subagent}.jsonl` : `${session}.jsonl`);
    writeFileSync(file, body.map((l) => JSON.stringify(l)).join('\n') + '\n');
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  const record = join(userData, SINCE_FILE);
  return { since, clock, calls, known, logged, userData, projects, repo, record, put, at, know, lines, transcript };
}

function strings(value: unknown, at = '$', out: { at: string; value: string }[] = []): { at: string; value: string }[] {
  if (typeof value === 'string') out.push({ at, value });
  else if (Array.isArray(value)) value.forEach((v) => strings(v, `${at}[]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, `${at}.${k}`, out);
  return out;
}

const under = (path: string, root: string): boolean => normalisePath(path) === normalisePath(root) || normalisePath(path).startsWith(`${normalisePath(root)}/`);

/* ────────────────────────── when he left ────────────────────────── */

describe('left(): when he left, kept', () => {
  it('writes the time to userData, beside itself and renamed over', async () => {
    const r = rig();
    r.clock.now = T0 - 2 * HOUR;
    expect(await r.since.lastLeft()).toBeNull();
    expect(await r.since.left()).toEqual({ ok: true });
    expect(await r.since.lastLeft()).toBe(T0 - 2 * HOUR);
    const stored = JSON.parse(readFileSync(r.record, 'utf8')) as { v: number; at: number; seen?: unknown };
    expect(stored).toMatchObject({ v: 1, at: T0 - 2 * HOUR });
    // Never written in place: a crash mid-write leaves the old record whole.
    expect(r.calls.writeFile.length).toBeGreaterThanOrEqual(1);
    expect(r.calls.writeFile.every((p) => p === `${r.record}.tmp`)).toBe(true);
    expect(r.calls.rename.every(([from, to]) => from === `${r.record}.tmp` && to === r.record)).toBe(true);
    expect(r.calls.rename).toHaveLength(r.calls.writeFile.length);
    expect(readdirSync(r.userData)).toEqual([SINCE_FILE]);
  });

  it('the time is on disk before the disk is asked anything: an app that dies a moment later still knows', async () => {
    const order: string[] = [];
    const r = rig({}, {
      rename: (from, to) => { order.push('record'); return nodeSinceFs.rename(from, to); },
      stat: (p) => { order.push('stat'); return fixtureStat(p); }
    });
    r.put('a.ts', T0 - DAY);
    r.know('a.ts');
    await r.since.left(T0 - HOUR);
    expect(order).toEqual(['record', 'stat', 'record']);
  });

  it('takes a time it is given; one that is not a time, or is after now, is now', async () => {
    const r = rig();
    await r.since.left(T0 - 90 * MIN);
    expect(await r.since.lastLeft()).toBe(T0 - 90 * MIN);
    await r.since.left(T0 + HOUR);
    expect(await r.since.lastLeft()).toBe(T0);
    r.clock.now = T0 + 5;
    await r.since.left(NaN);
    expect(await r.since.lastLeft()).toBe(T0 + 5);
    await r.since.left(-3);
    expect(await r.since.lastLeft()).toBe(T0 + 5);
  });

  it('the record holds what was here as fingerprints: no path, and small however full the map is', async () => {
    const r = rig();
    r.put('src/a.ts', T0 - DAY);
    r.know('src/a.ts', 'src/never-there.ts');
    for (let i = 0; i < 4094; i++) r.known.push({ path: join(r.repo, 'gen', `f${i}.ts`) });
    await r.since.left();
    const text = readFileSync(r.record, 'utf8');
    // No separator, no drive, no extension, and not the one name long enough not to turn up by chance.
    expect(text).not.toMatch(/[\\/]|\.ts|never-there/i);
    expect(text.length).toBeLessThan(4096 * 11 + 200);
    const stored = JSON.parse(text) as { v: number; at: number; seen: { here: string; gone: string; at: number } };
    expect(Object.keys(stored).sort()).toEqual(['at', 'seen', 'v']);
    expect(Object.keys(stored.seen).sort()).toEqual(['at', 'gone', 'here']);
    expect(stored.seen.here).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(stored.seen.gone).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(stored.seen.gone).toHaveLength(4095 * 11);
  });

  it('a record that cannot be written says so and leaves the old one whole', async () => {
    let fail = false;
    const r = rig({}, { rename: (from, to) => (fail ? Promise.reject(new Error('disk full')) : nodeSinceFs.rename(from, to)) });
    await r.since.left(T0 - 3 * HOUR);
    fail = true;
    const result = await r.since.left(T0 - HOUR);
    expect(result).toEqual({ ok: false, error: 'disk full' });
    expect(await r.since.lastLeft()).toBe(T0 - 3 * HOUR);
    expect(r.logged.join('\n')).toMatch(/could not be written/);
    // And the next one, when the disk is well again, goes through.
    fail = false;
    expect(await r.since.left(T0 - 30 * MIN)).toEqual({ ok: true });
    expect(await r.since.lastLeft()).toBe(T0 - 30 * MIN);
  });

  it('left twice in a row: the later leaving is the record', async () => {
    const r = rig();
    r.put('a.ts', T0 - DAY);
    r.know('a.ts');
    const first = r.since.left(T0 - 2 * HOUR);
    const second = r.since.left(T0 - HOUR);
    await Promise.all([first, second]);
    const stored = JSON.parse(readFileSync(r.record, 'utf8')) as { at: number; seen?: { here: string } };
    expect(stored.at).toBe(T0 - HOUR);
    expect(stored.seen?.here).toHaveLength(11);
  });
});

/* ────────────────────────── the window a report covers ────────────────────────── */

describe('report(): the window', () => {
  it('no earlier visit: the last 24 hours, said by `first`, and no note', async () => {
    const r = rig();
    const report = await r.since.report();
    expect(report).toMatchObject({ v: 1, from: T0 - SINCE_FIRST_WINDOW_MS, to: T0, first: true, truncated: false, files: [], sessions: [] });
    expect(report.note).toBeUndefined();
  });

  it('from when he left', async () => {
    const r = rig();
    await r.since.left(T0 - 3 * HOUR);
    expect(await r.since.report()).toMatchObject({ from: T0 - 3 * HOUR, to: T0, first: false, truncated: false });
    r.clock.now = T0 + HOUR;
    expect(await r.since.report()).toMatchObject({ from: T0 - 3 * HOUR, to: T0 + HOUR });
  });

  it('a damaged record means "no earlier visit", and the note says so', async () => {
    for (const damage of ['', 'not json', '[]', 'null', '{"v":2,"at":1}', '{"v":1}', '{"v":1,"at":"yesterday"}', '{"v":1,"at":-5}', '{"v":1,"at":17']) {
      const r = rig();
      mkdirSync(r.userData, { recursive: true });
      writeFileSync(r.record, damage);
      const report = await r.since.report();
      expect(report, damage).toMatchObject({ first: true, from: T0 - SINCE_FIRST_WINDOW_MS });
      expect(report.note, damage).toBe('RECORD OF THE LAST VISIT UNREADABLE: SHOWING 24 HOURS');
      expect(await r.since.lastLeft()).toBeNull();
    }
  });

  it('a record that cannot be opened at all is the same', async () => {
    const r = rig({}, { readFile: () => Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })) });
    expect((await r.since.report()).note).toBe('RECORD OF THE LAST VISIT UNREADABLE: SHOWING 24 HOURS');
  });

  it('a record dated after now (the clock was set back) is not believed', async () => {
    const r = rig();
    mkdirSync(r.userData, { recursive: true });
    writeFileSync(r.record, JSON.stringify({ v: 1, at: T0 + HOUR }));
    const report = await r.since.report();
    expect(report).toMatchObject({ first: true, from: T0 - SINCE_FIRST_WINDOW_MS });
    expect(report.note).toBe('LAST VISIT DATED AFTER NOW: SHOWING 24 HOURS');
  });

  it('away longer than fourteen days: cut there, and `truncated` says so', async () => {
    const r = rig();
    mkdirSync(r.userData, { recursive: true });
    writeFileSync(r.record, JSON.stringify({ v: 1, at: T0 - 20 * DAY, seen: { at: T0 - 20 * DAY, here: '', gone: '' } }));
    expect(await r.since.report()).toMatchObject({ from: T0 - SINCE_MAX_WINDOW_MS, to: T0, first: false, truncated: true });
  });

  it('when he left is on record but what was here is not: the note says missing files are not marked', async () => {
    const r = rig();
    r.put('a.md', T0 - DAY);
    r.know('a.md', 'went.md');
    mkdirSync(r.userData, { recursive: true });
    // The app went down between the two writes; and a record whose fingerprints are not whole.
    for (const text of [JSON.stringify({ v: 1, at: T0 - HOUR }), JSON.stringify({ v: 1, at: T0 - HOUR, seen: { at: T0 - HOUR, here: 'abc', gone: '' } }), JSON.stringify({ v: 1, at: T0 - HOUR, seen: { at: T0 - HOUR, here: 'not base64!', gone: '' } })]) {
      writeFileSync(r.record, text);
      const report = await r.since.report();
      expect(report).toMatchObject({ first: false, from: T0 - HOUR, files: [] });
      expect(report.note).toBe('NO RECORD OF WHAT WAS HERE: MISSING FILES NOT MARKED');
    }
  });
});

/* ────────────────────────── what really happened ────────────────────────── */

describe('report(): from what happened', () => {
  async function story() {
    const hints: Record<string, SinceHint> = { [A]: { label: 'JARVIS Code', node: 'agent-code-1' } };
    const r = rig({ session: (id) => hints[id] });
    // Before he left.
    r.put('src/a.ts', T0 - 5 * DAY);
    r.put('src/kept.ts', T0 - 5 * DAY);
    r.put('notes/mine.md', T0 - 5 * DAY);
    r.put('notes/went.md', T0 - 5 * DAY);
    r.put('src/formatted.ts', T0 - 5 * DAY);
    r.put('dist/bundle.js', T0 - 5 * DAY);
    r.know('src/a.ts', 'src/kept.ts', 'notes/mine.md', 'notes/went.md', 'notes/back.md', 'src/formatted.ts', 'dist/bundle.js');
    r.known.push({ path: 'C:/Windows/System32/drivers/etc/hosts' });
    r.clock.now = T0 - 2 * HOUR;
    await r.since.left();

    // While he was away.
    const main = r.lines(A);
    const sub = r.lines(A);
    r.transcript(A, [
      main.prompt(T0 - 100 * MIN),
      main.edit(T0 - 99 * MIN, 'e1', join(r.repo, 'src', 'a.ts')), main.answer(T0 - 99 * MIN + 500, 'e1'),
      main.edit(T0 - 98 * MIN, 'e2', join(r.repo, 'src', 'refused.ts')), main.answer(T0 - 98 * MIN + 500, 'e2', { error: true }),
      main.write(T0 - 97 * MIN, 'w1', 'C:\\Windows\\Temp\\outside.txt'), main.answer(T0 - 97 * MIN + 500, 'w1', { created: true }),
      main.bash(T0 - 90 * MIN, 'b1'), main.answer(T0 - 85 * MIN, 'b1'),
      main.call(T0 - 84 * MIN, 'r1', 'Read', { file_path: join(r.repo, 'src', 'kept.ts') }), main.answer(T0 - 84 * MIN + 500, 'r1'),
      ...main.end(T0 - 80 * MIN)
    ], T0 - 80 * MIN);
    r.transcript(A, [
      sub.prompt(T0 - 95 * MIN),
      sub.write(T0 - 94 * MIN, 's1', join(r.repo, 'src', 'new.ts')), sub.answer(T0 - 94 * MIN + 500, 's1', { created: true }),
      sub.edit(T0 - 93 * MIN, 's2', join(r.repo, 'src', 'a.ts')), sub.answer(T0 - 93 * MIN + 500, 's2')
    ].map((l) => ({ ...l, isSidechain: true, agentId: 'x1' })), T0 - 93 * MIN, 'x1');
    r.put('src/a.ts', T0 - 93 * MIN + 400);
    r.put('src/new.ts', T0 - 94 * MIN + 400);
    r.put('notes/mine.md', T0 - 30 * MIN);
    r.put('notes/back.md', T0 - 20 * MIN);
    r.put('src/formatted.ts', T0 - 87 * MIN);
    r.put('dist/bundle.js', T0 - 87 * MIN);
    unlinkSync(join(r.repo, 'notes', 'went.md'));

    r.clock.now = T0;
    r.calls.stat.length = 0; r.calls.open.length = 0; r.calls.readFile.length = 0; r.calls.writeFile.length = 0; r.calls.readdir.length = 0;
    const report = await r.since.report();
    return { r, report };
  }

  it('who changed what, what is new and what went, in the contract\'s shape', async () => {
    const { r, report } = await story();
    expect(report).toMatchObject({ v: 1, from: T0 - 2 * HOUR, to: T0, first: false, truncated: false });
    expect(report.files).toEqual([
      // RESTATED 2026-11-30 (review 3, F4): it was `you`. WHEN it went is not known, and an agent was at work while he was away:
      // changed on disk while an agent was active, whose hand is not known.
      { path: r.at('notes/went.md'), who: ['command'], sessions: [A], edits: 1, lastAt: T0, missing: true },
      { path: r.at('notes/back.md'), who: ['you'], sessions: [], edits: 1, lastAt: T0 - 20 * MIN, created: true },
      { path: r.at('notes/mine.md'), who: ['you'], sessions: [], edits: 1, lastAt: T0 - 30 * MIN },
      // Changed while A's command ran in the repo: listed under the contract's third word (2026-11-30), and under nobody's name.
      { path: r.at('src/formatted.ts'), who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 87 * MIN },
      { path: r.at('src/a.ts'), who: ['agent'], sessions: [A], edits: 2, lastAt: T0 - 93 * MIN + 500 },
      { path: r.at('src/new.ts'), who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 94 * MIN + 500, created: true }
    ]);
    expect(report.sessions).toEqual([{ id: A, label: 'JARVIS Code', node: 'agent-code-1', cwd: normalisePath(r.repo), state: 'finished', turns: 1, files: 2, lastAt: T0 - 80 * MIN }]);
    expect(report.totals).toEqual({ files: 6, edits: 7, sessions: 1, waiting: 0, yours: 2, created: 2, missing: 1 });
    // The refused edit is nowhere; the write outside the roots is counted, in words; the file a command touched is on the list.
    expect(report.note).toBe("1 AGENT FILE OUTSIDE TRUSTED ROOTS LEFT OUT");
  });

  it('nothing a transcript or a file SAYS is in it: every string is a path, an id, a label, a word of the contract, or the note', async () => {
    const { r, report } = await story();
    expect(JSON.stringify(report)).not.toMatch(/POISON/);
    const allowed = new Set<string>([
      ...['notes/went.md', 'notes/back.md', 'notes/mine.md', 'src/a.ts', 'src/new.ts', 'src/formatted.ts'].map(r.at), normalisePath(r.repo),
      A, 'JARVIS Code', 'agent-code-1', 'agent', 'you', 'command', 'finished'
    ]);
    for (const s of strings(report)) {
      if (s.at === '$.note') { expect(s.value).toMatch(/^[A-Z0-9 ,;:'.]+$/); continue; }
      expect(allowed.has(s.value), `${s.at} = ${s.value}`).toBe(true);
    }
    // `formatted.ts` is on the list now, by its NAME alone (a change during a command); what the command was is nowhere.
    expect(JSON.stringify(report)).not.toMatch(/outside\.txt|refused|bundle|hosts|windows/i);
  });

  it('asks the disk about nothing outside the trusted roots, and opens no file but a transcript', async () => {
    const { r } = await story();
    expect(r.calls.stat.length).toBeGreaterThan(0);
    for (const p of r.calls.stat) expect(under(p, r.repo) || under(p, r.projects), p).toBe(true);
    expect(r.calls.stat.some((p) => /system32|windows/i.test(p))).toBe(false);
    expect(r.calls.open.length).toBe(2);
    for (const p of r.calls.open) expect(under(p, r.projects) && p.endsWith('.jsonl'), p).toBe(true);
    expect(r.calls.readFile).toEqual([r.record]);
    expect(r.calls.writeFile).toEqual([]);
    for (const p of r.calls.readdir) expect(under(p, r.projects), p).toBe(true);
  });

  it('what it cost is measured', async () => {
    const { r } = await story();
    const t = r.since.timings()!;
    expect(t.transcripts).toMatchObject({ found: 2, listed: 2, read: 2, reused: 0, failed: 0, late: 0, malformed: 0, refused: 1 });
    expect(t.transcripts.bytes).toBeGreaterThan(1000);
    // The seven of the map's paths under the root, and the one file an agent wrote that the map does not hold.
    // RESTATED (review 4): and the sessions' working folder, which a row carries only as a place the disk confirms. Nine, where it was eight.
    expect(t.disk.asked).toBe(t.disk.answered);
    expect(t.disk.asked).toBe(9);
    for (const n of [t.ms, t.listMs, t.readMs, t.diskMs, t.heldMs]) { expect(Number.isFinite(n)).toBe(true); expect(n).toBeGreaterThanOrEqual(0); }
  });

  it('a transcript that has not changed is not read again', async () => {
    const { r, report } = await story();
    r.calls.open.length = 0;
    const again = await r.since.report();
    expect(again).toEqual(report);
    expect(r.calls.open).toEqual([]);
    expect(r.since.timings()!.transcripts).toMatchObject({ read: 0, reused: 2 });
  });

  it('after he leaves again, the next report starts there', async () => {
    const { r } = await story();
    await r.since.left(T0);
    r.clock.now = T0 + 10 * MIN;
    const next = await r.since.report();
    expect(next).toMatchObject({ from: T0, to: T0 + 10 * MIN, files: [], sessions: [] });
    expect(next.note).toBeUndefined();
  });

  it('what main knows of a session wins over its transcript: a waiting session leads, and is counted', async () => {
    const hints: Record<string, SinceHint> = { [B]: { state: 'waiting', label: 'Audit' } };
    const r = rig({ session: (id) => hints[id] });
    await r.since.left(T0 - HOUR);
    const a = r.lines(A), b = r.lines(B);
    r.transcript(A, [a.prompt(T0 - 20 * MIN), ...a.end(T0 - 5 * MIN)], T0 - 5 * MIN);
    r.transcript(B, [b.prompt(T0 - 50 * MIN), b.bash(T0 - 49 * MIN, 'b1')], T0 - 49 * MIN);
    const report = await r.since.report();
    expect(report.sessions.map((s) => [s.id, s.state, s.label])).toEqual([[B, 'waiting', 'Audit'], [A, 'finished', undefined]]);
    expect(report.totals).toMatchObject({ sessions: 2, waiting: 1 });
    // Without that word from main, a tool that has not answered is not known to be anything.
    const blind = rig();
    await blind.since.left(T0 - HOUR);
    blind.transcript(B, [b.prompt(T0 - 50 * MIN), b.bash(T0 - 49 * MIN, 'b1')], T0 - 49 * MIN);
    expect((await blind.since.report()).sessions.map((s) => s.state)).toEqual(['unknown']);
  });

  it('scratch folders, when main names any, are left out and counted, and the disk is not asked about them', async () => {
    const dirs: { scratch?: string } = {};
    const r = rig({ scratchRoots: () => (dirs.scratch ? [dirs.scratch] : []) });
    dirs.scratch = join(r.repo, 'tmp');
    await r.since.left(T0 - HOUR);
    const a = r.lines(A);
    r.put('tmp/s1/probe.mjs', T0 - 30 * MIN);
    r.put('src/a.ts', T0 - 29 * MIN);
    r.know('tmp/s1/probe.mjs');
    r.transcript(A, [a.prompt(T0 - 40 * MIN), a.write(T0 - 30 * MIN, 'w1', join(r.repo, 'tmp', 's1', 'probe.mjs')), a.answer(T0 - 30 * MIN, 'w1'), a.write(T0 - 29 * MIN, 'w2', join(r.repo, 'src', 'a.ts')), a.answer(T0 - 29 * MIN, 'w2')], T0 - 29 * MIN);
    r.calls.stat.length = 0;
    const report = await r.since.report();
    expect(report.files.map((f) => f.path)).toEqual([r.at('src/a.ts')]);
    expect(report.note).toBe('1 SCRATCH FILE LEFT OUT');
    expect(r.calls.stat.some((p) => under(p, dirs.scratch!))).toBe(false);
  });
});

/* ────────────────────────── when things go wrong ────────────────────────── */

describe('report(): it never rejects, and never waits on what will not answer', () => {
  it('no Claude Code on this machine: said, and the disk is still read', async () => {
    const r = rig({ projectsDir: join(base, 'no-such-projects') });
    await r.since.left(T0 - HOUR);
    r.put('mine.md', T0 - 10 * MIN);
    r.know('mine.md');
    const report = await r.since.report();
    expect(report.note).toBe('NO CLAUDE CODE TRANSCRIPTS HERE');
    expect(report.files.map((f) => f.who)).toEqual([['you']]);
  });

  it('transcripts that cannot be listed or opened are counted in the note', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'EPERM' });
    const blind = rig({}, { readdir: () => Promise.reject(denied) });
    expect((await blind.since.report()).note).toBe("TRANSCRIPTS UNREADABLE");

    const r = rig({}, { open: () => Promise.reject(denied) });
    const a = r.lines(A);
    r.transcript(A, [a.prompt(T0 - 20 * MIN), ...a.end(T0 - 5 * MIN)], T0 - 5 * MIN);
    r.transcript(B, [a.prompt(T0 - 20 * MIN)], T0 - 6 * MIN);
    const report = await r.since.report();
    expect(report.note).toBe('2 TRANSCRIPTS UNREADABLE');
    expect(report.sessions).toEqual([]);
  });

  it('a damaged line in a transcript is counted in the note, and the rest is read', async () => {
    const r = rig();
    await r.since.left(T0 - HOUR);
    const a = r.lines(A);
    const file = r.transcript(A, [a.prompt(T0 - 20 * MIN), a.write(T0 - 19 * MIN, 'w1', join(r.repo, 'a.ts')), a.answer(T0 - 19 * MIN, 'w1', { created: true })], T0 - 19 * MIN);
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"type":"assistant","message":{{\n${JSON.stringify(a.end(T0 - 10 * MIN)[0])}\n{"type":"assistant","timestamp":"${iso(T0 - 9 * MIN)}","mess`);
    utimesSync(file, new Date(T0 - 9 * MIN), new Date(T0 - 9 * MIN));
    r.put('a.ts', T0 - 19 * MIN);
    const report = await r.since.report();
    expect(report.note).toBe('1 TRANSCRIPT LINE UNREADABLE');
    expect(report.files).toEqual([{ path: r.at('a.ts'), who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 19 * MIN, created: true }]);
    // The half-written last line is not damage: the session is simply mid-line.
    expect(report.sessions[0]).toMatchObject({ state: 'finished', turns: 1 });
  });

  it('out of time: what was not read is counted, never guessed', async () => {
    // A clock that jumps a second every time it is asked: the budget is gone before the first transcript.
    const r = rig({ budgetMs: 100 });
    const a = r.lines(A);
    r.transcript(A, [a.prompt(T0 - 20 * MIN), a.write(T0 - 19 * MIN, 'w1', join(r.repo, 'a.ts')), a.answer(T0 - 19 * MIN, 'w1')], T0 - 19 * MIN);
    r.transcript(B, [a.prompt(T0 - 20 * MIN), ...a.end(T0 - 18 * MIN)], T0 - 18 * MIN);
    r.put('mine.md', T0 - 10 * MIN);
    r.know('mine.md');
    let ticks = 0;
    const jumpy = createWorkbenchSince({ now: () => T0 + 1000 * ticks++, userData: r.userData, known: () => r.known, trustedRoots: () => [r.repo], projectsDir: r.projects, budgetMs: 100 });
    const report = await jumpy.report();
    expect(report.note).toMatch(/^2 TRANSCRIPTS NOT READ IN TIME/);
    expect(report.note).toMatch(/1 FILE NOT LOOKED AT IN TIME$/);
    expect(report.files).toEqual([]);
    expect(report.sessions).toEqual([]);
    expect(jumpy.timings()!.transcripts.late).toBe(2);
  });

  it('a disk that never answers does not hold the report', async () => {
    const hang = new Promise<never>(() => undefined);
    const start = Date.now();
    const skew = T0 - start;
    const r = rig({ now: () => Date.now() + skew, budgetMs: 60 }, { stat: (p) => (p.endsWith('stuck.md') ? hang : fixtureStat(p)) });
    r.put('ok.md', T0 - 10 * MIN);
    r.know('ok.md', 'stuck.md');
    const report = await r.since.report();
    expect(Date.now() - start).toBeLessThan(2000);
    expect(report.files.map((f) => f.path)).toEqual([r.at('ok.md')]);
    expect(report.note).toBe('1 FILE NOT LOOKED AT IN TIME');
  });

  it('a path the disk refuses to speak of is not known: neither there nor gone', async () => {
    const refuse = Object.assign(new Error('busy'), { code: 'EBUSY' });
    const r = rig({}, { stat: (p) => (p.endsWith('locked.md') ? Promise.reject(refuse) : fixtureStat(p)) });
    r.put('locked.md', T0 - DAY);
    r.know('locked.md', 'never.md');
    await r.since.left(T0 - HOUR);
    const stored = JSON.parse(readFileSync(r.record, 'utf8')) as { seen: { here: string; gone: string } };
    expect(stored.seen.here).toBe('');
    expect(stored.seen.gone).toHaveLength(11);
    const report = await r.since.report();
    expect(report.files).toEqual([]);
    expect(report.note).toBe('1 FILE NOT LOOKED AT IN TIME');
  });

  it('dependencies that throw cost a part of the report, not the report', async () => {
    const r = rig({ known: () => { throw new Error('no map'); }, session: () => { throw new Error('no names'); } });
    await r.since.left(T0 - HOUR);
    const a = r.lines(A);
    r.transcript(A, [a.prompt(T0 - 20 * MIN), a.write(T0 - 19 * MIN, 'w1', join(r.repo, 'a.ts')), a.answer(T0 - 19 * MIN, 'w1'), ...a.end(T0 - 18 * MIN)], T0 - 18 * MIN);
    r.put('a.ts', T0 - 19 * MIN);
    const report = await r.since.report();
    expect(report.files.map((f) => f.path)).toEqual([r.at('a.ts')]);
    expect(report.sessions).toEqual([{ id: A, cwd: normalisePath(r.repo), state: 'finished', turns: 1, files: 1, lastAt: T0 - 18 * MIN }]);
    expect(r.logged.join('\n')).toMatch(/map's paths could not be read/);

    const rootless = rig({ trustedRoots: () => { throw new Error('no settings'); } });
    rootless.transcript(A, [a.prompt(T0 - 20 * MIN), a.write(T0 - 19 * MIN, 'w1', join(rootless.repo, 'a.ts')), a.answer(T0 - 19 * MIN, 'w1')], T0 - 19 * MIN);
    const bare = await rootless.since.report();
    // With no trusted root, nothing may be said about any path, and nothing is asked of the disk.
    expect(bare.files).toEqual([]);
    expect(bare.note).toBe('1 AGENT FILE OUTSIDE TRUSTED ROOTS LEFT OUT');
    expect(rootless.calls.stat.every((p) => under(p, rootless.projects))).toBe(true);
  });

  it('even when building it throws, it answers: empty, and saying why', async () => {
    const r = rig({ now: (() => { let n = 0; return () => { if (++n === 1) throw new Error('clock fell off'); return T0; }; })() });
    const report: SinceReport = await r.since.report();
    expect(report).toEqual({
      v: 1, from: T0 - SINCE_FIRST_WINDOW_MS, to: T0, first: true, files: [], sessions: [],
      totals: { files: 0, edits: 0, sessions: 0, waiting: 0, yours: 0, created: 0, missing: 0 }, truncated: false, note: 'WHAT CHANGED COULD NOT BE READ'
    });
    expect(r.logged.join('\n')).toMatch(/could not be built: clock fell off/);
    // A clock that is simply gone: still an answer.
    const dead = rig({ now: () => { throw new Error('no clock'); } });
    expect(await dead.since.report()).toMatchObject({ files: [], note: 'WHAT CHANGED COULD NOT BE READ' });
  });

  it('asked twice at once, it is built once', async () => {
    const r = rig();
    const a = r.lines(A);
    r.transcript(A, [a.prompt(T0 - 20 * MIN), ...a.end(T0 - 5 * MIN)], T0 - 5 * MIN);
    const [one, two] = await Promise.all([r.since.report(), r.since.report()]);
    expect(one).toBe(two);
    expect(r.calls.open).toHaveLength(1);
    // And again afterwards it is built anew.
    expect(await r.since.report()).not.toBe(one);
  });
});

/* ────────────────────────── following the layout ────────────────────────── */

describe('follow(): in, a report is sent; out, his leaving is recorded', () => {
  it('on the way in the report goes to the window; on the way out the time is written, once', async () => {
    const sent: SinceReport[] = [];
    const r = rig({ send: (report) => { sent.push(report); return true; } });
    expect(r.since.inside()).toBe(false);
    r.clock.now = T0 - HOUR;
    const first = await r.since.follow(true);
    expect(r.since.inside()).toBe(true);
    expect(sent).toEqual([first]);
    expect(first).toMatchObject({ first: true, to: T0 - HOUR });
    // Asked again while inside (the page reloaded): sent again, and nothing is recorded.
    await r.since.follow(true);
    expect(sent).toHaveLength(2);
    expect(existsSync(r.record)).toBe(false);

    r.clock.now = T0 - 30 * MIN;
    expect(await r.since.follow(false)).toBeNull();
    expect(r.since.inside()).toBe(false);
    expect(await r.since.lastLeft()).toBe(T0 - 30 * MIN);
    // "Off" again, from a window that is not the Workbench: when he left does not move.
    r.clock.now = T0 - 10 * MIN;
    await r.since.follow(false);
    await r.since.follow(false);
    expect(await r.since.lastLeft()).toBe(T0 - 30 * MIN);

    r.clock.now = T0;
    const next = await r.since.follow(true);
    expect(next).toMatchObject({ first: false, from: T0 - 30 * MIN, to: T0 });
    expect(sent).toHaveLength(3);
  });

  it('an "off" before any "on" records nothing: a window that was never the Workbench is not a visit', async () => {
    const r = rig();
    await r.since.follow(false);
    expect(existsSync(r.record)).toBe(false);
  });

  it('a window that is not ready, or a send that throws, is said and is not an error', async () => {
    const r = rig({ send: () => false });
    expect(await r.since.follow(true)).toMatchObject({ v: 1 });
    expect(r.logged.join('\n')).toMatch(/could not be sent: the window was not ready/);
    const broken = rig({ send: () => { throw new Error('window destroyed'); } });
    expect(await broken.since.follow(true)).toMatchObject({ v: 1 });
    expect(broken.logged.join('\n')).toMatch(/could not be sent: window destroyed/);
    // With nothing to send to, it still answers whoever asked.
    expect(await rig().since.follow(true)).toMatchObject({ v: 1 });
  });

  it('gone again before the report was built: it is not sent to a window he has left', async () => {
    const sent: SinceReport[] = [];
    const r = rig({ send: (report) => { sent.push(report); return true; } });
    const entering = r.since.follow(true);
    const leaving = r.since.follow(false);
    await Promise.all([entering, leaving]);
    expect(sent).toEqual([]);
    expect(await r.since.lastLeft()).toBe(T0);
  });
});

describe('the one for the app', () => {
  it('is made once by index.ts and found by whoever sends the report', async () => {
    const r = rig();
    const sent: SinceReport[] = [];
    const made = initWorkbenchSince({ now: () => T0, userData: r.userData, known: () => [], trustedRoots: () => [], projectsDir: r.projects, send: (report) => { sent.push(report); return true; } });
    expect(workbenchSince()).toBe(made);
    expect(existsSync(r.record)).toBe(false);
    // What ipc.ts calls beside `workbenchWorldFollow`.
    workbenchSinceFollow(true);
    await made.report();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(1);
    workbenchSinceFollow(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await made.lastLeft()).toBe(T0);
  });
});
