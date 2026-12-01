/**
 * Review 4 (2026-11-30): "changed on disk, no agent active" (`you`), held to what can be known. Each case is
 * one the reviewer reproduced against the real modules (their scripts p3a.ts, p3c.ts), written here as a
 * test, and then the rule that replaced it.
 *
 *   F3a  a change was dated by its MODIFIED time alone. One shell command that edits a file and sets that
 *        time three hours back (`touch -d`, `(gi f).LastWriteTime = ...`) was listed as `you`.
 *   F3b  a process an agent left behind WITHOUT telling Claude Code it was a background task writes long
 *        after its session's last line. NOT CLOSED: nothing outside that process can see whose it is. The
 *        test below holds the limit in the open, so nobody reads the rule as covering it.
 *   F3c  transcripts were read only if written since eleven minutes before he left. A command sent to the
 *        background BEFORE that, with no end on record, was never seen, and what it changed was `you`.
 *   and  a "since you left" session row's working folder was kept on a root test alone.
 *   and  a `SessionEnd` HOOK made a session count as gone on the live map: after it, what the session had sent
 *        to the background no longer stood in the way of `youAt`. A hook is not evidence (any process of his
 *        can post one), so it may refuse a claim and never permit one.
 *
 * Everything on disk here is in a temporary folder and is made up: no real session, transcript,
 * credential or setting of this machine is opened, read or named.
 */
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { normalisePath } from '@shared/usage.js';
import { buildSince, sinceWindow, type DiskFact, type SinceBuildInput, type TranscriptFacts } from '@shared/workbench-since-build.js';
import type { SinceReport } from '@shared/workbench-since.js';
import { nodeTranscriptFs, readTranscript, readTranscripts, type TranscriptCache } from '../src/main/services/transcript-reader.js';
import { createWorkbenchSince, nodeSinceFs, type SinceFs, type WorkbenchSinceDeps } from '../src/main/services/workbench-since.js';
import { AGENT_ACTIVE_MS, AGENT_AFTER_MS, SOURCES_LOOK_MS, createWorkbenchSources, type WorkbenchSourcesDeps } from '../src/main/services/workbench-sources.js';

const source = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const iso = (ms: number): string => new Date(ms).toISOString();
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// Where the temporary folder REALLY is: a place is judged by its real path, so the fixtures are spelled as the disk has them.
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'review4-claims-')));
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Line = Record<string, unknown>;

/**
 * A TEST CANNOT SET A FILE'S CHANGE TIME (that is the whole of F3a: `utimes` moves the modified time and not
 * the change time). So wherever a test here gives a fixture a time in the past, the disk it hands the
 * service reports the fixture's change time as that same time, which is what an honest write leaves behind.
 * The tests of the real thing (F3a) use the disk's own answer, on the machine's own clock.
 */
const fixtureFs: SinceFs = {
  ...nodeSinceFs,
  stat: async (path) => {
    const st = await nodeSinceFs.stat(path);
    return { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, ctimeMs: st.mtimeMs, isDirectory: () => st.isDirectory() };
  }
};

let rigs = 0;
function sinceRig(over: Partial<WorkbenchSinceDeps> = {}, fsOver: Partial<SinceFs> = {}) {
  const dir = join(base, `s${++rigs}`);
  const userData = join(dir, 'userdata');
  const projects = join(dir, 'projects');
  const repo = join(dir, 'repo');
  for (const d of [projects, repo]) mkdirSync(d, { recursive: true });
  const clock = { now: T0 };
  const known: { path: string }[] = [];
  const opened: string[] = [];
  const fs: SinceFs = { ...fixtureFs, ...fsOver };
  const open = fs.open;
  fs.open = (path) => { opened.push(path); return open(path); };
  const since = createWorkbenchSince({
    now: () => clock.now, userData, known: () => known, trustedRoots: () => [dir], projectsDir: projects, fs,
    // The program wrote nothing here, and has known what it wrote since long before any window.
    own: { wrote: () => false, touched: () => false, knownFrom: () => 0 },
    ...over
  });
  const put = (file: string, mtime: number, onMap = true): string => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'made up');
    utimesSync(file, new Date(mtime), new Date(mtime));
    if (onMap && !known.some((k) => k.path === file)) known.push({ path: file });
    return normalisePath(file);
  };
  let serial = 0;
  const lines = (session: string, cwd: string = repo) => {
    const head = (time: number, extra: Line = {}): Line => ({ parentUuid: `p${++serial}`, isSidechain: false, userType: 'external', cwd, sessionId: session, version: '2.1.0', uuid: `u${++serial}`, timestamp: iso(time), ...extra });
    return {
      prompt: (time: number): Line => ({ ...head(time), type: 'user', promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content: 'a made-up prompt' } }),
      call: (time: number, id: string, name: string, input: Line): Line => ({ ...head(time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } }),
      answer: (time: number, id: string, result: unknown = { stdout: 'made-up output', stderr: '', interrupted: false }): Line => ({
        ...head(time), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'made-up output' }] }, toolUseResult: result
      }),
      /** Claude Code's own notice that a background task ended: it names the call that started it. */
      notice: (time: number, id: string, task = 'bg1'): Line => ({
        ...head(time), type: 'user', origin: { kind: 'task-notification' }, turnOrigin: 'task_notification',
        message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>made-up</output-file>\n<status>completed</status>\n<summary>made up</summary>\n</task-notification>` }
      }),
      end: (time: number): Line[] => [
        { ...head(time), type: 'assistant', message: { id: `msg_${++serial}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'made-up words' }] } },
        { ...head(time + 1), type: 'system', subtype: 'turn_duration', durationMs: 5 }
      ]
    };
  };
  const transcript = (session: string, body: (Line | string)[], mtime: number, project = 'c--made-up-a'): string => {
    const folder = join(projects, project);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${session}.jsonl`);
    writeFileSync(file, body.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  /** He left four hours ago, with everything now on the map as it then was. */
  const leave = async (at: number = T0 - 4 * HOUR): Promise<void> => { clock.now = at; await since.left(); clock.now = T0; };
  const row = (report: SinceReport, path: string) => report.files.find((f) => f.path === normalisePath(path));
  /** A session that sends a watcher to the background at `at`, ends its turn, and says nothing more. */
  const watcher = (session: string, at: number, ended?: number): string => {
    const l = lines(session);
    return transcript(session, [
      l.prompt(at), l.call(at + 1000, 'toolu_bg1', 'Bash', { command: 'made-up watch command', run_in_background: true }),
      l.answer(at + 2000, 'toolu_bg1', { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg1' }), ...l.end(at + 4000),
      ...(ended !== undefined ? [l.notice(ended, 'toolu_bg1')] : [])
    ], (ended ?? at) + 4000);
  };
  return { dir, repo, projects, userData, clock, known, opened, since, put, lines, transcript, leave, row, watcher };
}

/* ══════════════════════════ F3a: a backdated modified time ══════════════════════════ */

describe('F3a: a change is dated by the LATER of its modified time and its change time', () => {
  it('PROVEN ON THIS DISK: what moves each time (an ordinary write, `utimes`, a rename, an attribute change)', async (ctx) => {
    const dir = join(base, 'times');
    mkdirSync(dir, { recursive: true });
    let file = join(dir, 'a.txt');
    writeFileSync(file, 'one\n');
    const born = statSync(file);
    // A file system that keeps no change time (FAT, some shares) answers nothing useful: the rule then falls back to the modified time, and this proof has nothing to show.
    if (!(born.ctimeMs > 0)) { console.warn('[review4] this disk keeps no change time: the proof of what moves it was skipped'); ctx.skip(); return; }
    await sleep(40);

    appendFileSync(file, 'two\n');
    const written = statSync(file);
    expect(written.mtimeMs, 'a write moves the modified time').toBeGreaterThan(born.mtimeMs);
    expect(written.ctimeMs, 'a write moves the change time').toBeGreaterThan(born.ctimeMs);
    await sleep(40);

    const back = Date.now() - 3 * HOUR;
    utimesSync(file, new Date(back), new Date(back));
    const backdated = statSync(file);
    expect(Math.abs(backdated.mtimeMs - back), '`utimes` sets the modified time to whatever it is given').toBeLessThan(10);
    expect(backdated.ctimeMs, '`utimes` cannot set the change time: the file system moves it to NOW').toBeGreaterThan(written.ctimeMs);
    expect(Math.abs(backdated.ctimeMs - Date.now())).toBeLessThan(5_000);
    await sleep(40);

    const renamed = join(dir, 'b.txt');
    renameSync(file, renamed);
    file = renamed;
    const moved = statSync(file);
    expect(moved.mtimeMs, 'a rename leaves the modified time alone').toBe(backdated.mtimeMs);
    expect(moved.ctimeMs, 'a rename moves the change time').toBeGreaterThan(backdated.ctimeMs);
    await sleep(40);

    chmodSync(file, 0o444);
    const flagged = statSync(file);
    chmodSync(file, 0o666);
    expect(flagged.mtimeMs, 'an attribute change leaves the modified time alone').toBe(moved.mtimeMs);
    expect(flagged.ctimeMs, 'an attribute change moves the change time').toBeGreaterThan(moved.ctimeMs);
    await sleep(40);

    const before = statSync(file);
    readFileSync(file);
    const read = statSync(file);
    expect([read.mtimeMs, read.ctimeMs], 'a read moves neither').toEqual([before.mtimeMs, before.ctimeMs]);
  });

  it('the reviewer\'s case, on this disk and this clock: one shell command edits a file and sets its time three hours back. It is `command`, not `you`', async (ctx) => {
    const dir = join(base, 'backdated');
    const repo = join(dir, 'repo'), projects = join(dir, 'projects', 'c--made-up-a');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(projects, { recursive: true });
    const backdated = join(repo, 'src', 'app.ts'), honest = join(repo, 'src', 'other.ts');
    for (const f of [backdated, honest]) writeFileSync(f, 'export const v = 1;\n');
    const began = Date.now();
    const since = createWorkbenchSince({
      now: () => Date.now(), userData: join(dir, 'userdata'), known: () => [{ path: backdated }, { path: honest }], trustedRoots: () => [dir], projectsDir: join(dir, 'projects'),
      // SkynetOS has been running since long before he left, and wrote neither file.
      own: { wrote: () => false, touched: () => false, knownFrom: () => began - 12 * HOUR }
    });
    // He left four hours ago.
    expect(await since.left(began - 4 * HOUR)).toEqual({ ok: true });

    // ONE agent session, one turn, just now: a shell command. That is all its transcript shows.
    const t = Date.now() - 5_000;
    const head = (time: number): Line => ({ cwd: repo, sessionId: A, timestamp: iso(time) });
    writeFileSync(join(projects, `${A}.jsonl`), [
      { ...head(t), type: 'user', turnOrigin: 'human', message: { role: 'user', content: 'a made-up prompt' } },
      { ...head(t + 1000), type: 'assistant', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_01', name: 'Bash', input: { command: 'made-up command' } }] } },
      { ...head(t + 3000), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'ok' }] }, toolUseResult: { stdout: 'ok' } },
      { ...head(t + 4000), type: 'assistant', message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'made-up words' }] } }
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    // What that command did: it changed one file and left its time alone; it changed the other and set its
    // modified time three hours back, into the quiet middle of his absence.
    appendFileSync(honest, '// agent\n');
    appendFileSync(backdated, '// agent\n');
    utimesSync(backdated, new Date(began - 3 * HOUR), new Date(began - 3 * HOUR));
    const st = statSync(backdated);
    if (!(st.ctimeMs > st.mtimeMs + HOUR)) { console.warn('[review4] this disk keeps no change time apart from the modified time: F3a cannot be told here, and was skipped'); ctx.skip(); return; }

    const report = await since.report();
    const row = (path: string) => report.files.find((f) => f.path === normalisePath(path));
    // The honest edit was `command` before, and still is.
    expect(row(honest)?.who).toEqual(['command']);
    // The backdated one was `you` (dated three hours ago, when nobody was at work). It is dated by when the disk
    // says it last CHANGED, which no `touch` can move back: while that session was at work.
    expect(row(backdated)?.who).toEqual(['command']);
    expect(row(backdated)?.sessions).toEqual([A]);
    expect(report.totals.yours).toBe(0);
    expect(row(backdated)!.lastAt).toBeGreaterThan(began - MIN);
  });

  const facts = (session: string, over: Partial<TranscriptFacts> = {}): TranscriptFacts => ({ session, subagent: false, writes: [], commands: [], turnEnds: [], lastAt: 0, tail: 'closed', tailAt: 0, ...over });
  const fold = (over: Partial<SinceBuildInput>): SinceReport => buildSince({
    window: sinceWindow(T0 - 4 * HOUR, T0), transcripts: [], disk: [], roots: ['c:/dev'], sight: { whole: true, unread: [] }, ownKnownFrom: 0, ...over
  });
  const at = (report: SinceReport, path: string) => report.files.find((f) => f.path === path);

  it('the rule itself: the later of the two times is when it changed; where the disk keeps no change time, the modified time is all there is', () => {
    const session = facts(A, { cwd: 'c:/dev/a', active: [{ from: T0 - 30 * MIN, to: T0 - 29 * MIN }], lastAt: T0 - 29 * MIN, tailAt: T0 - 29 * MIN });
    const disk: DiskFact[] = [
      // Modified "three hours ago", CHANGED while the session was at work: dated by the change.
      { path: 'c:/dev/a/backdated.ts', exists: true, mtime: T0 - 3 * HOUR, ctime: T0 - 29.5 * MIN },
      // Renamed, or its attributes changed, in the quiet: that is a change on disk too, and nobody was at work.
      { path: 'c:/dev/a/renamed.ts', exists: true, mtime: T0 - 5 * DAY, ctime: T0 - 2 * HOUR },
      // CONTROL: written in the quiet and left alone. Both times agree.
      { path: 'c:/dev/a/his.ts', exists: true, mtime: T0 - 2 * HOUR, ctime: T0 - 2 * HOUR },
      // A disk that keeps no change time: the modified time is the date.
      { path: 'c:/dev/a/share.ts', exists: true, mtime: T0 - 2 * HOUR },
      { path: 'c:/dev/a/share-old.ts', exists: true, mtime: T0 - 5 * DAY },
      // Not changed at all since he left, by either time.
      { path: 'c:/dev/a/untouched.ts', exists: true, mtime: T0 - 5 * DAY, ctime: T0 - 5 * DAY },
      // A change time after "now" (a clock that jumped): not in the window, as a modified time after now never was.
      { path: 'c:/dev/a/future.ts', exists: true, mtime: T0 - 2 * HOUR, ctime: T0 + HOUR }
    ];
    const report = fold({ transcripts: [session], disk });
    expect(at(report, 'c:/dev/a/backdated.ts')).toMatchObject({ who: ['command'], sessions: [A], lastAt: T0 - 29.5 * MIN });
    expect(at(report, 'c:/dev/a/renamed.ts')).toMatchObject({ who: ['you'], lastAt: T0 - 2 * HOUR });
    expect(at(report, 'c:/dev/a/his.ts')).toMatchObject({ who: ['you'], lastAt: T0 - 2 * HOUR });
    expect(at(report, 'c:/dev/a/share.ts')).toMatchObject({ who: ['you'], lastAt: T0 - 2 * HOUR });
    for (const absent of ['c:/dev/a/share-old.ts', 'c:/dev/a/untouched.ts', 'c:/dev/a/future.ts']) expect(at(report, absent), absent).toBeUndefined();
    expect(report.totals.yours).toBe(3);
  });

  it('an agent\'s own write, and what changed AFTER it: the change time is asked there too', () => {
    const wrote = (path: string): TranscriptFacts => facts(A, { cwd: 'c:/dev/a', writes: [{ path, at: T0 - 3 * HOUR, doneAt: T0 - 3 * HOUR + 500 }], active: [{ from: T0 - 3 * HOUR, to: T0 - 3 * HOUR + 500 }], lastAt: T0 - 3 * HOUR + 500, tailAt: T0 - 3 * HOUR + 500 });
    // Written by the agent three hours ago; then something changed it an hour ago and put its modified time back where the agent left it.
    const again = fold({ transcripts: [wrote('c:/dev/a/x.ts')], disk: [{ path: 'c:/dev/a/x.ts', exists: true, mtime: T0 - 3 * HOUR + 400, ctime: T0 - HOUR }] });
    expect(at(again, 'c:/dev/a/x.ts')).toMatchObject({ who: ['agent', 'you'], lastAt: T0 - HOUR, edits: 2 });
    // CONTROL: the agent's write and nothing after it. One hand, one edit.
    const once = fold({ transcripts: [wrote('c:/dev/a/x.ts')], disk: [{ path: 'c:/dev/a/x.ts', exists: true, mtime: T0 - 3 * HOUR + 400, ctime: T0 - 3 * HOUR + 450 }] });
    expect(at(once, 'c:/dev/a/x.ts')).toMatchObject({ who: ['agent'], lastAt: T0 - 3 * HOUR + 500, edits: 1 });
  });

  it('held in the source: the service hands the fold both times, and the live map dates a polled change the same way', () => {
    const service = source('src/main/services/workbench-since.ts');
    expect(service).toMatch(/fact\.ctime = onOurClock\(st\.ctimeMs\)/);
    expect(service).toMatch(/deps\.own\.wrote\(path, changedAt\(fact\) \?\? fact\.mtime!\)/);
    const build = source('packages/shared/workbench-since-build.ts').replace(/\/\*[\s\S]*?\*\//g, '');
    // No rule of the fold reads a file's modified time on its own any more: every date is `changedAt`.
    expect(build.match(/\bd\.mtime\b/g) ?? []).toEqual([]);
    const sources = source('src/main/services/workbench-sources.ts');
    expect(sources).toMatch(/const stamp = answer \? changedOf\(answer\) : -1;/);
  });
});

/* ══════════════════════════ F3b: a process an agent left behind ══════════════════════════ */

describe('F3b: NOT CLOSED, and said so', () => {
  it('a process an agent left behind without `run_in_background` writes fifteen minutes after its session\'s last line: nothing outside it can see whose it is, and it reads `you`', () => {
    // This is the limit, pinned so that nobody reads the rule as covering it. The words on screen for `you` are
    // CHANGED ON DISK, NO AGENT ACTIVE: true of this change, and not a claim that it was his hand.
    const session: TranscriptFacts = { session: A, subagent: false, cwd: 'c:/dev/a', writes: [], commands: [{ from: T0 - 30 * MIN, to: T0 - 30 * MIN + 2000 }], turnEnds: [T0 - 30 * MIN + 5000], lastAt: T0 - 30 * MIN + 5000, tail: 'closed', tailAt: T0 - 30 * MIN + 5000, active: [{ from: T0 - 30 * MIN, to: T0 - 30 * MIN + 5000 }] };
    const report = buildSince({
      window: sinceWindow(T0 - 4 * HOUR, T0), transcripts: [session], roots: ['c:/dev'], sight: { whole: true, unread: [] }, ownKnownFrom: 0,
      disk: [{ path: 'c:/dev/a/third.ts', exists: true, mtime: T0 - 15 * MIN, ctime: T0 - 15 * MIN }]
    });
    expect(report.files).toEqual([{ path: 'c:/dev/a/third.ts', who: ['you'], sessions: [], edits: 1, lastAt: T0 - 15 * MIN }]);
    // The contract says so in as many words.
    expect(source('packages/shared/workbench-since.ts')).toMatch(/a process an\s+\*\s+agent started and left running without telling Claude Code it was a background task/);
  });
});

/* ══════════════════════════ F3c: a background command sent before the window ══════════════════════════ */

describe('F3c: every transcript that could hold a command still running is read before `you` is said', () => {
  it('the reviewer\'s case: sent to the background five hours ago, he left four hours ago. What changed two hours ago is not called his', async () => {
    const r = sinceRig();
    const app = r.put(join(r.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await r.leave();
    r.watcher(A, T0 - 5 * HOUR);
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const report = await r.since.report();
    expect(report.files.find((f) => f.path === app)?.who).toBeUndefined();
    expect(report.totals.yours).toBe(0);
    expect(report.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');
    // It was found before, and not listed: now it is read.
    expect(r.since.timings()?.transcripts).toMatchObject({ found: 1, listed: 1, read: 1 });
  });

  it('CONTROL: the same command with its END on record (Claude Code\'s own notice, before he left): nothing was running, and the change is `you`', async () => {
    const r = sinceRig();
    const app = r.put(join(r.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await r.leave();
    r.watcher(A, T0 - 5 * HOUR, T0 - 4.5 * HOUR);
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const report = await r.since.report();
    expect(r.row(report, app)).toMatchObject({ who: ['you'], sessions: [] });
    expect(report.note).toBeUndefined();
    // And a session that only ever ran ordinary commands, days ago, hides nothing either.
    const q = sinceRig();
    const other = q.put(join(q.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await q.leave();
    const l = q.lines(B);
    q.transcript(B, [l.prompt(T0 - 3 * DAY), l.call(T0 - 3 * DAY + 1000, 'toolu_1', 'Bash', { command: 'made-up command' }), l.answer(T0 - 3 * DAY + 2000, 'toolu_1'), ...l.end(T0 - 3 * DAY + 3000)], T0 - 3 * DAY + 3000);
    q.put(join(q.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const quiet = await q.since.report();
    expect(q.row(quiet, other)).toMatchObject({ who: ['you'] });
    expect(q.since.timings()?.transcripts).toMatchObject({ found: 1, listed: 1, read: 1 });
    // That old session is not a row of the report: it did nothing since he left.
    expect(quiet.sessions).toEqual([]);
  });

  it('still PARTIAL when it was sent inside the window (held before this review, and still)', async () => {
    const r = sinceRig();
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await r.leave();
    r.watcher(A, T0 - 3 * HOUR - 50 * MIN);
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const report = await r.since.report();
    expect(report.files).toEqual([]);
    expect(report.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');
  });

  it('an OLDER transcript that was not read in time, or would not open: sight is not whole, and nothing is called his', async () => {
    // Not read in time: two old sessions that hide nothing at all, and opening a transcript takes "five seconds" of a 2.5 s budget.
    const clock = { ticks: 0, slow: true };
    const r = sinceRig({ now: () => T0 + clock.ticks }, { open: (p) => { if (clock.slow) clock.ticks += 5000; return nodeSinceFs.open(p); } });
    const app = r.put(join(r.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    clock.ticks = -4 * HOUR; await r.since.left(); clock.ticks = 0;
    for (const [id, when] of [[A, T0 - 2 * DAY], [B, T0 - 3 * DAY]] as const) {
      const l = r.lines(id);
      r.transcript(id, [l.prompt(when), ...l.end(when + 1000)], when + 1000, `c--made-up-${id.slice(0, 1)}`);
    }
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const late = await r.since.report();
    expect(r.since.timings()?.transcripts).toMatchObject({ found: 2, listed: 2 });
    expect(late.files.find((f) => f.path === app)).toBeUndefined();
    expect(late.totals.yours).toBe(0);
    expect(late.note).toBe('2 OLDER TRANSCRIPTS NOT READ; PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: OLDER TRANSCRIPTS UNREAD');
    // Asked again with time enough: they are read, they hide nothing, and now it can be said.
    clock.slow = false;
    clock.ticks = 10 * MIN;
    const patient = await r.since.report();
    expect(r.row(patient, app)).toMatchObject({ who: ['you'] });
    expect(patient.note).toBeUndefined();

    // Would not open.
    const denied = Object.assign(new Error('EACCES: made up'), { code: 'EACCES' });
    const b = sinceRig({}, { open: (p) => (p.includes('c--made-up-b') ? Promise.reject(denied) : nodeSinceFs.open(p)) });
    const locked = b.put(join(b.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await b.leave();
    const lo = b.lines(B);
    b.transcript(B, [lo.prompt(T0 - 2 * DAY), ...lo.end(T0 - 2 * DAY + 1000)], T0 - 2 * DAY + 1000, 'c--made-up-b');
    b.put(join(b.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const blind = await b.since.report();
    expect(blind.files.find((f) => f.path === locked)).toBeUndefined();
    expect(blind.note).toBe('1 OLDER TRANSCRIPT NOT READ; PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: OLDER TRANSCRIPTS UNREAD');
  });

  it('what was read once is not read again: an older transcript costs its bytes once a run', async () => {
    const r = sinceRig();
    const app = r.put(join(r.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await r.leave();
    const old = r.lines(B);
    const file = r.transcript(B, [old.prompt(T0 - 2 * DAY), ...old.end(T0 - 2 * DAY + 1000)], T0 - 2 * DAY + 1000);
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    expect(r.row(await r.since.report(), app)).toMatchObject({ who: ['you'] });
    expect(r.opened.filter((p) => p === file)).toHaveLength(1);
    r.clock.now = T0 + 5 * MIN;
    expect(r.row(await r.since.report(), app)).toMatchObject({ who: ['you'] });
    expect(r.opened.filter((p) => p === file)).toHaveLength(1);
    expect(r.since.timings()?.transcripts).toMatchObject({ found: 1, listed: 1, read: 0, reused: 1 });
  });

  it('HOW FAR BACK: to the machine\'s last start, when that is known. What was running before it is not running now, and that is a fact, not a guess', async () => {
    // The command was sent five hours ago; the machine was started four and a half hours ago.
    const r = sinceRig({ bootedAt: () => T0 - 4.5 * HOUR });
    const app = r.put(join(r.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await r.leave();
    const file = r.watcher(A, T0 - 5 * HOUR);
    r.put(join(r.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const report = await r.since.report();
    expect(r.row(report, app)).toMatchObject({ who: ['you'] });
    expect(report.note).toBeUndefined();
    // Its transcript was last written before the machine started: it is not even opened.
    expect(r.opened).not.toContain(file);
    expect(r.since.timings()?.transcripts).toMatchObject({ found: 1, listed: 0, read: 0 });

    // CONTROL: the machine has been up for six hours: the command may be running still.
    const up = sinceRig({ bootedAt: () => T0 - 6 * HOUR });
    const still = up.put(join(up.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
    await up.leave();
    up.watcher(A, T0 - 5 * HOUR);
    up.put(join(up.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
    const partial = await up.since.report();
    expect(partial.files.find((f) => f.path === still)).toBeUndefined();
    expect(partial.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');

    // A start time that is not a time, or is after now, is no knowledge at all: everything found is read.
    for (const bad of [Number.NaN, 0, T0 + HOUR]) {
      const x = sinceRig({ bootedAt: () => bad });
      x.put(join(x.repo, 'src', 'app.ts'), T0 - 30 * HOUR);
      await x.leave();
      x.watcher(A, T0 - 5 * HOUR);
      x.put(join(x.repo, 'src', 'app.ts'), T0 - 2 * HOUR);
      expect((await x.since.report()).note, String(bad)).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');
    }
  });

  it('a command sent to the background INSIDE the window, before the machine was restarted: it ended with the machine', () => {
    const session: TranscriptFacts = { session: A, subagent: false, cwd: 'c:/dev/a', writes: [], commands: [], turnEnds: [], lastAt: T0 - 3 * HOUR, tail: 'closed', tailAt: T0 - 3 * HOUR, active: [{ from: T0 - 3 * HOUR }], maybe: [{ from: T0 - 3 * HOUR }] };
    const input: SinceBuildInput = {
      window: sinceWindow(T0 - 4 * HOUR, T0), transcripts: [session], roots: ['c:/dev'], sight: { whole: true, unread: [] }, ownKnownFrom: 0,
      disk: [{ path: 'c:/dev/a/before.ts', exists: true, mtime: T0 - 2.5 * HOUR, ctime: T0 - 2.5 * HOUR }, { path: 'c:/dev/a/after.ts', exists: true, mtime: T0 - HOUR, ctime: T0 - HOUR }]
    };
    // Nothing known of the machine: it may be running still, and neither change is called his.
    expect(buildSince(input).files).toEqual([]);
    // Restarted two hours ago: what changed BEFORE that may be the command's; what changed after it cannot be.
    const restarted = buildSince({ ...input, bootedAt: T0 - 2 * HOUR });
    expect(restarted.files.map((f) => [f.path, f.who])).toEqual([['c:/dev/a/after.ts', ['you']]]);
    expect(restarted.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');
    // Started BEFORE the command was sent: no help.
    expect(buildSince({ ...input, bootedAt: T0 - 3.5 * HOUR }).files).toEqual([]);
  });

  it('the reader: older transcripts are listed apart, read after the window\'s own, and what one may have left running comes out', async () => {
    const root = join(base, 'reader', 'projects');
    const folder = join(root, 'c--made-up');
    mkdirSync(folder, { recursive: true });
    const write = (session: string, body: Line[], mtime: number): string => {
      const file = join(folder, `${session}.jsonl`);
      writeFileSync(file, body.map((l) => JSON.stringify(l)).join('\n') + '\n');
      utimesSync(file, new Date(mtime), new Date(mtime));
      return file;
    };
    const head = (session: string, time: number): Line => ({ cwd: 'C:\\dev\\a', sessionId: session, timestamp: iso(time) });
    const older = write(B, [
      { ...head(B, T0 - 9 * HOUR), type: 'user', turnOrigin: 'human', message: { role: 'user', content: 'made up' } },
      { ...head(B, T0 - 9 * HOUR + 1000), type: 'assistant', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'made-up watch command', run_in_background: true } }] } },
      { ...head(B, T0 - 9 * HOUR + 2000), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_b', content: 'started' }] }, toolUseResult: { backgroundTaskId: 'bg9' } }
    ], T0 - 9 * HOUR + 2000);
    const recent = write(A, [{ ...head(A, T0 - HOUR), type: 'user', turnOrigin: 'human', message: { role: 'user', content: 'made up' } }], T0 - HOUR);
    const opened: string[] = [];
    const fs = { ...nodeTranscriptFs, open: (p: string) => { opened.push(p); return nodeTranscriptFs.open(p); } };
    const cache: TranscriptCache = new Map();
    // As it was: only what was written in the window.
    const narrow = await readTranscripts({ root, from: T0 - 4 * HOUR, to: T0, fs });
    expect(narrow).toMatchObject({ found: 2, listed: 1, read: 1, older: 0, olderUnread: 0 });
    expect(narrow.facts.flatMap((f) => f.maybe ?? [])).toEqual([]);
    // With everything that could still be running asked for: the window's own first, then the older one.
    opened.length = 0;
    const wide = await readTranscripts({ root, from: T0 - 4 * HOUR, to: T0, olderFrom: 0, fs, cache });
    expect(wide).toMatchObject({ found: 2, listed: 2, read: 2, older: 1, olderUnread: 0 });
    expect(opened).toEqual([recent, older]);
    expect(wide.facts.find((f) => f.session === B)?.maybe).toEqual([{ from: T0 - 9 * HOUR + 1000 }]);
    // Nothing the older one DID is taken: it is before the window.
    expect(wide.facts.find((f) => f.session === B)).toMatchObject({ writes: [], commands: [], turnEnds: [] });
    // Bounded from below: nothing last written before `olderFrom` is opened.
    opened.length = 0;
    const bounded = await readTranscripts({ root, from: T0 - 4 * HOUR, to: T0, olderFrom: T0 - 8 * HOUR, fs });
    expect(bounded).toMatchObject({ found: 2, listed: 1, older: 0 });
    expect(opened).toEqual([recent]);
    // Past the deadline the older one is counted as that, apart from the window's own.
    let now = T0;
    const late = await readTranscripts({ root, from: T0 - 4 * HOUR, to: T0, olderFrom: 0, deadline: T0 + 1, clock: () => now, fs: { ...nodeTranscriptFs, open: (p: string) => { if (p === older) now += 5000; return nodeTranscriptFs.open(p); } } });
    expect(late).toMatchObject({ listed: 2, read: 2, late: 0, failed: 0, older: 1, olderUnread: 1, unread: [] });
    // And one that will not open is counted the same way: never as one of the window's own.
    const shut = await readTranscripts({ root, from: T0 - 4 * HOUR, to: T0, olderFrom: 0, fs: { ...nodeTranscriptFs, open: (p: string) => (p === older ? Promise.reject(new Error('made up')) : nodeTranscriptFs.open(p)) } });
    expect(shut).toMatchObject({ listed: 2, read: 1, late: 0, failed: 0, older: 1, olderUnread: 1, unread: [] });
  });

  it('the reader: a call that fell out of its table, and a line that could not be read, may each hide a command sent to the background', async () => {
    const root = join(base, 'reader-holes');
    mkdirSync(root, { recursive: true });
    const head = (time: number): Line => ({ cwd: 'C:\\dev\\a', sessionId: A, timestamp: iso(time) });
    const call = (time: number, id: string): Line => ({ ...head(time), type: 'assistant', message: { id: `m${id}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'made-up command' } }] } });
    const ref = (name: string, body: (Line | string)[]) => {
      const file = join(root, `${name}.jsonl`);
      writeFileSync(file, body.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
      return { file, session: A, subagent: false, size: statSync(file).size, mtime: T0 };
    };
    // 520 shell calls nobody answered: the table holds 512, and the eight oldest are no longer waited for.
    const many = await readTranscript(ref('many', Array.from({ length: 520 }, (_, i) => call(T0 - HOUR + i * 1000, `toolu_${i}`))), { from: T0 - 4 * HOUR, to: T0 });
    expect(many.facts.maybe).toEqual(Array.from({ length: 8 }, (_, i) => ({ from: T0 - HOUR + i * 1000 })));
    // A line of the conversation that will not parse, in the middle of the file: what it was is not known.
    const torn = await readTranscript(ref('torn', [call(T0 - HOUR, 'toolu_a'), '{"type":"assistant","timestamp":"' + iso(T0 - 50 * MIN) + '","message":{"content":[{"type":"tool_use"', call(T0 - 40 * MIN, 'toolu_c')]), { from: T0 - 4 * HOUR, to: T0 });
    expect(torn.stats.malformed).toBe(1);
    expect(torn.facts.maybe).toEqual([{ from: T0 - HOUR }]);
    // CONTROL: a whole file hides nothing; and a half-written LAST line is the line being written, not damage.
    const whole = await readTranscript(ref('whole', [call(T0 - HOUR, 'toolu_a'), { ...head(T0 - HOUR + 1000), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'ok' }] }, toolUseResult: { stdout: 'ok' } }]), { from: T0 - 4 * HOUR, to: T0 });
    expect(whole.facts.maybe).toBeUndefined();
    const file = join(root, 'tail.jsonl');
    writeFileSync(file, JSON.stringify(call(T0 - HOUR, 'toolu_a')) + '\n{"type":"assistant","timestamp":"' + iso(T0 - 50 * MIN) + '","mess');
    const tail = await readTranscript({ file, session: A, subagent: false, size: statSync(file).size, mtime: T0 }, { from: T0 - 4 * HOUR, to: T0 });
    expect(tail.stats).toMatchObject({ partial: 1, malformed: 0 });
    expect(tail.facts.maybe).toBeUndefined();
  });
});

/* ══════════════════════════ and: a session row's working folder is a place ══════════════════════════ */

describe('a session row\'s `cwd` is a place like any other: a trusted root, not a secret, and the disk\'s yes', () => {
  const session = (id: string, cwd: string): TranscriptFacts => ({ session: id, subagent: false, cwd, writes: [], commands: [], turnEnds: [T0 - HOUR], lastAt: T0 - HOUR, tail: 'closed', tailAt: T0 - HOUR, active: [{ from: T0 - HOUR }] });
  const ids = ['s-real', 's-secret', 's-outside', 's-never', 's-gone', 's-unasked', 's-link-out', 's-link-key', 's-alias'];

  it('each refusal, and the one that passes', () => {
    const report = buildSince({
      window: sinceWindow(T0 - 4 * HOUR, T0), roots: ['c:/dev', 'c:/users/someone'], sight: { whole: true, unread: [] }, ownKnownFrom: 0,
      transcripts: [
        session('s-real', 'c:/dev/a'), session('s-secret', 'c:/users/someone/.ssh'), session('s-outside', 'd:/private/clients'), session('s-never', 'c:/dev/sk-ant-api03-this-is-not-a-folder'),
        session('s-gone', 'c:/dev/deleted'), session('s-unasked', 'c:/dev/not-asked'), session('s-link-out', 'c:/dev/way-out'), session('s-link-key', 'c:/dev/keys'), session('s-alias', 'c:/dev/short~1')
      ],
      disk: [
        { path: 'c:/dev/a', exists: true, dir: true, mtime: T0 - DAY },
        { path: 'c:/users/someone/.ssh', exists: true, dir: true, mtime: T0 - DAY },
        { path: 'd:/private/clients', exists: true, dir: true, mtime: T0 - DAY },
        { path: 'c:/dev/sk-ant-api03-this-is-not-a-folder', exists: false },
        { path: 'c:/dev/deleted', exists: false },
        // Where a path REALLY is decides: a junction out of the roots, one into a credential store, and a second name for an ordinary folder.
        { path: 'c:/dev/way-out', exists: true, dir: true, mtime: T0 - DAY, real: 'd:/private/clients' },
        { path: 'c:/dev/keys', exists: true, dir: true, mtime: T0 - DAY, real: 'c:/users/someone/.aws' },
        { path: 'c:/dev/short~1', exists: true, dir: true, mtime: T0 - DAY, real: 'c:/dev/shortened-name' }
      ]
    });
    expect(report.sessions.map((s) => s.id).sort()).toEqual([...ids].sort());
    const cwd = Object.fromEntries(report.sessions.map((s) => [s.id, s.cwd]));
    expect(cwd).toEqual({
      's-real': 'c:/dev/a', 's-secret': undefined, 's-outside': undefined, 's-never': undefined, 's-gone': undefined, 's-unasked': undefined,
      's-link-out': undefined, 's-link-key': undefined, 's-alias': 'c:/dev/shortened-name'
    });
    expect(JSON.stringify(report)).not.toMatch(/\.ssh|\.aws|private|sk-ant|deleted|not-asked|way-out|keys|short~1/);
  });

  it('the service asks the disk about each session\'s folder, and about none outside the trusted roots or in a credential store', async () => {
    const asked: string[] = [];
    const r = sinceRig({}, { stat: (p) => { asked.push(normalisePath(p)); return fixtureFs.stat(p); } });
    await r.leave();
    const real = join(r.repo, 'work'), gone = join(r.repo, 'gone'), secret = join(r.dir, '.ssh'), outside = join(base, 'outside-the-roots');
    for (const d of [real, secret, outside]) mkdirSync(d, { recursive: true });
    for (const [id, cwd] of [['s-real', real], ['s-gone', gone], ['s-secret', secret], ['s-outside', outside]] as const) {
      const l = r.lines(id, cwd);
      r.transcript(id, [l.prompt(T0 - HOUR), ...l.end(T0 - HOUR + 1000)], T0 - HOUR + 1000);
    }
    asked.length = 0;
    const report = await r.since.report();
    const cwd = Object.fromEntries(report.sessions.map((s) => [s.id, s.cwd]));
    expect(cwd).toEqual({ 's-real': normalisePath(real), 's-gone': undefined, 's-secret': undefined, 's-outside': undefined });
    expect(asked).toContain(normalisePath(real));
    expect(asked).toContain(normalisePath(gone));
    expect(asked.filter((p) => p === normalisePath(secret) || p === normalisePath(outside))).toEqual([]);
  });
});

/* ══════════════════════════ and: a hook does not PERMIT `you` ══════════════════════════ */

describe('a `SessionEnd` hook never makes a session count as gone: main must have seen its process end', () => {
  /** The live map with everything on it, a list of what was stamped his, and main's own knowledge of which sessions' processes it saw end. */
  async function live(over: Partial<WorkbenchSourcesDeps> = {}) {
    let t = T0 - AGENT_ACTIVE_MS - 2000;
    const stamped: string[] = [];
    const seenToEnd = new Set<string>();
    let tick: () => void = () => undefined;
    const src = createWorkbenchSources({
      now: () => t, trustedRoots: () => ['c:/dev'], devRoots: () => ['c:/dev'], polled: () => false, agentsSeen: () => true,
      stat: async () => ({ dir: false, mtimeMs: t }), boards: async () => [], boardDir: () => 'c:/dev/skynetos/board', expand: (raw) => raw,
      map: { has: () => true, paths: () => [], roots: () => [], agentWrite: () => undefined, ownChange: (p) => { stamped.push(p); return true; }, disk: () => undefined, setNodes: () => ({ placed: 0, moons: [] }) },
      setTicker: (fn) => { tick = fn; return 1; }, clearTicker: () => undefined, log: () => undefined,
      // What MAIN saw: a session it started, whose process it watched go.
      processEnded: (session) => seenToEnd.has(session),
      ...over
    });
    src.start();
    await src.idle();
    const pass = async (ms: number): Promise<void> => { for (let i = 0; i < Math.round(ms / SOURCES_LOOK_MS); i++) { t += SOURCES_LOOK_MS; tick(); await src.idle(); } };
    // Sessions in sight for the ten minutes a claim rests on.
    await pass(AGENT_ACTIVE_MS + 2000);
    /** A session sends a watcher to the background, and then says nothing more. */
    const watcher = (session: string): void => src.agentAccesses([{ path: 'c:/dev/a', action: 'run', at: t, directory: true, session, background: true }]);
    return { src, stamped, seenToEnd, pass, watcher, now: () => t };
  }
  const S = 'aaaaaaaa-0000-4000-8000-00000000000a';

  it('the forged SessionEnd: a session that sent a command to the background and went quiet is still there, whatever a hook says', async () => {
    const r = await live();
    r.watcher(S);
    // Twenty minutes of silence. Its process is running; so is what it started.
    await r.pass(AGENT_ACTIVE_MS + 10 * MIN);
    // Anything of his that can read the session's hook address posts a SessionEnd for it.
    r.src.sessionEnded(S);
    r.src.diskChange('C:/dev/A/src/app.ts');
    await r.pass(AGENT_AFTER_MS + 2000);
    // Before: stamped his. The hook is not what main saw.
    expect(r.stamped).toEqual([]);
    expect(r.src.stats()).toMatchObject({ yours: 0, unsure: 1, background: 1 });

    // CONTROL: main itself sees that session's process end. What it sent to the background went with it, and nobody had
    // to say so: the next look finds out. A change after that, with nobody else at work, is stamped.
    r.seenToEnd.add(S);
    await r.pass(1000);
    expect(r.src.stats().background).toBe(0);
    r.src.diskChange('C:/dev/A/src/other.ts');
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.stamped).toEqual(['c:/dev/a/src/other.ts']);
    r.src.stop();
  });

  it('a forged SessionEnd, then a change on disk while that session\'s transcript is still being written: NOT his', async () => {
    const r = await live();
    r.watcher(S);
    await r.pass(2000);
    r.src.sessionEnded(S);
    // It goes on working: a line of its transcript every few seconds, as the name watch reports them.
    for (let i = 0; i < 5; i++) { r.src.transcriptWritten('C--dev-A', r.now()); await r.pass(3000); }
    r.src.diskChange('C:/dev/A/src/app.ts');
    for (let i = 0; i < 25; i++) { r.src.transcriptWritten('C--dev-A', r.now()); await r.pass(3000); }
    expect(r.stamped).toEqual([]);
    expect(r.src.stats()).toMatchObject({ yours: 0, unsure: 1, background: 1 });
    r.src.stop();
  });

  it('a session main did not start has no process main can see end: its SessionEnd, forged or true, ends nothing; and with nobody to ask, nothing is ever known ended', async () => {
    const outside = await live();
    outside.watcher('s-started-in-his-own-terminal');
    await outside.pass(AGENT_ACTIVE_MS + 10 * MIN);
    outside.src.sessionEnded('s-started-in-his-own-terminal');
    outside.src.diskChange('C:/dev/A/src/app.ts');
    await outside.pass(AGENT_AFTER_MS + 2000);
    expect(outside.stamped).toEqual([]);
    expect(outside.src.stats().background).toBe(1);
    outside.src.stop();

    // A service nobody gave the question to: it fails closed.
    const blind = await live({ processEnded: undefined });
    blind.watcher(S);
    await blind.pass(AGENT_ACTIVE_MS + 10 * MIN);
    blind.src.sessionEnded(S);
    blind.src.diskChange('C:/dev/A/src/app.ts');
    await blind.pass(AGENT_AFTER_MS + 2000);
    expect(blind.stamped).toEqual([]);
    expect(blind.src.stats().background).toBe(1);
    // And a question that throws is a no.
    const broken = await live({ processEnded: () => { throw new Error('made up'); } });
    broken.watcher(S);
    await broken.pass(AGENT_ACTIVE_MS + 10 * MIN);
    broken.src.sessionEnded(S);
    broken.src.diskChange('C:/dev/A/src/app.ts');
    await broken.pass(AGENT_AFTER_MS + 2000);
    expect(broken.stamped).toEqual([]);
    for (const x of [blind, broken]) x.src.stop();
  });

  it('a hook can still REFUSE: one heard near a change means an agent was at work, and the change is not his', async () => {
    const r = await live();
    r.src.agentHeard(r.now());
    await r.pass(1000);
    r.src.diskChange('C:/dev/A/src/app.ts');
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.stamped).toEqual([]);
    expect(r.src.stats()).toMatchObject({ yours: 0, unsure: 1 });
    r.src.stop();
  });

  it('held in the source: what is known ended is asked of the sessions main itself runs, and of nothing a hook said', () => {
    const sources = source('src/main/services/workbench-sources.ts');
    const code = sources.replace(/\/\*[\s\S]*?\*\//g, '');
    // The one place a session is let go of: only on main's own answer.
    const ended = code.slice(code.indexOf('function sessionEnded('), code.indexOf('function agentAccesses('));
    expect(ended).toMatch(/if \(!seenToEnd\(session\)\) return;\s+background\.delete\(session\);/);
    // Nothing else takes a session out of that table but its own bookkeeping (a session re-entered under its name, and the table's cap).
    expect(code.match(/background\.delete\([a-z]+\)/g)).toEqual(['background.delete(session)', 'background.delete(who)', 'background.delete(oldest)']);
    // And the door a hook's SessionEnd came in by is shut: the call index.ts makes (for a hook, and for a session row that
    // exited) does nothing at all. The service asks main by itself, every look.
    const door = code.slice(code.indexOf('export function noteAgentSessionEnded('), code.indexOf('export function witnessedAgentActivity('));
    expect(door).toMatch(/^export function noteAgentSessionEnded\(session: string\): void \{\s+void session;\s+\}\s*$/);
    expect(code).toMatch(/for \(const session of \[\.\.\.background\.keys\(\)\]\) sessionEnded\(session\);/);
    // As the app wires it: a conversation is ended when main holds a session row for it and none of its rows is still running.
    const real = code.slice(code.indexOf('async function startReal('));
    expect(real).toContain("import('./session-manager.js')");
    expect(real).toMatch(/processEnded: \(session\) => \{\s+const rows = sessions\.listSessions\(\)\.filter\(\(row\) => row\.claudeSessionId === session\);\s+return rows\.length > 0 && rows\.every\(\(row\) => row\.state === 'exited' \|\| row\.state === 'error'\);\s+\}/);
    // The "since you left" report has no such input at all: a background command ends there at Claude Code's own notice, a stop, or the machine's last start.
    const since = source('src/main/services/workbench-since.ts') + source('packages/shared/workbench-since-build.ts') + source('src/main/services/transcript-reader.ts');
    expect(since).not.toMatch(/SessionEnd|sessionEnded|noteAgentSessionEnded/);
  });
});
