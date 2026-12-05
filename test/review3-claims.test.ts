/**
 * Review 3 (2026-11-30): what the Workbench CLAIMS, held to what it can know. Each case below is one the
 * reviewer found (their scripts r78.ts, r78b.ts, r9.ts, r4.ts), reproduced as a test, and then the rule
 * that replaced it.
 *
 *   F4   `you` ("changed on disk, no agent active") was given to a change by a background shell command,
 *        by a file tool of an outside server, by a session whose transcript was not read in time, by this
 *        program itself, and (live) by `echo >> C:/dev/B/x` or `git -C` from a session working in A.
 *   F5   a path outside every trusted root, and words lifted from a `sed` or `cat` command, became where
 *        an agent's orb sits and a pin on the map.
 *   F9a  `open-in-editor` by a hand opened `~/.claude/.credentials.json`, GitHub CLI's `hosts.yml`, `.npmrc`.
 *   F9b  200 in/out toggles of the Workbench started 3,216 stats at once.
 *
 * Everything on disk here is in a temporary folder and is made up: no real session, transcript,
 * credential or setting of this machine is opened, read or named. Electron and the settings are stand-ins.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ userData: '', root: '' }));
vi.mock('electron', () => ({ app: { getPath: () => disk.userData } }));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ devRoots: [`${disk.root}/dev`] }), trustedRoots: () => [disk.root.toLowerCase()] }));

import { eventsFromMessage } from '@shared/activity-events.js';
import { isCredentialPath, isSecretName, isSecretPath } from '@shared/globe-atlas.js';
import { normalisePath } from '@shared/usage.js';
import { SINCE_QUIET_AFTER_MS, SINCE_QUIET_BEFORE_MS } from '@shared/workbench-since-build.js';
import type { SinceReport } from '@shared/workbench-since.js';
import { readWorldSnapshot } from '@shared/workbench-slots.js';
import { OWN_WRITE_AFTER_MS, isOwnWrite, noteOwnWrite, ownWriteWithin, ownWritesKnownFrom, resetOwnWrites, setOwnStores } from '../src/main/services/own-writes.js';
import { ADMIT_NO_MS, ADMIT_STATS_PER_SECOND, ADMIT_YES_MS, admitPath, admitStats, createPathAdmit, initPathAdmit, resetPathAdmit } from '../src/main/services/path-admit.js';
import { readTranscript } from '../src/main/services/transcript-reader.js';
import { createWorkbenchAgents } from '../src/main/services/workbench-agents.js';
import { createWorkbenchDeeds } from '../src/main/services/workbench-deeds.js';
import { NETWORK_WIDTH, STAT_WIDTH, createWorkbenchSince, nodeSinceFs, type SinceFs, type WorkbenchSinceDeps } from '../src/main/services/workbench-since.js';
import { AGENT_ACTIVE_MS, AGENT_AFTER_MS, SOURCES_LOOK_MS, createWorkbenchSources } from '../src/main/services/workbench-sources.js';

type Store = typeof import('../src/main/services/globe-atlas-store.js');

const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const iso = (ms: number): string => new Date(ms).toISOString();
const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// The folder's REAL name (2026-12-05): a temp folder reached by a short 8.3 name (GitHub's runner is
// C:\Users\RUNNER~1\...) is the long name to the service, so a fixture's expected path must be that too.
// review4-claims.test.ts and review4-paths.test.ts already do this.
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'review3-claims-')));
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Line = Record<string, unknown>;

/** A fixture file as the disk has it, with its change time said to be its modified time (see `sinceRig`). */
const fixtureStat: SinceFs['stat'] = async (path) => {
  const st = await nodeSinceFs.stat(path);
  return { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, ctimeMs: st.mtimeMs, isDirectory: () => st.isDirectory() };
};

/* ────────────────────────── a "since you left" service on a real temporary folder ────────────────────────── */

let rigs = 0;
function sinceRig(over: Partial<WorkbenchSinceDeps> = {}, fsOver: Partial<SinceFs> = {}) {
  const dir = join(base, `s${++rigs}`);
  const userData = join(dir, 'userdata');
  const projects = join(dir, 'projects');
  const repo = join(dir, 'repo-a');
  const other = join(dir, 'repo-b');
  for (const d of [projects, repo, other]) mkdirSync(d, { recursive: true });
  const clock = { now: T0 };
  const known: { path: string }[] = [];
  /** What the program itself wrote, as the test says it; and from when that is known. */
  const own = { wrote: new Set<string>(), knownFrom: 0 };
  // RESTATED (review 4): a change is dated by the LATER of a file's modified time and its change time, and a test
  // cannot set a change time (`utimes` moves it to the real now: that is the finding). So the fixtures' disk reports
  // each file's change time as the modified time the test gave it, which is what an honest write leaves.
  // test/review4-claims.test.ts holds the real thing, on the real disk's own answer.
  const fs: SinceFs = { ...nodeSinceFs, stat: fixtureStat, ...fsOver };
  const since = createWorkbenchSince({
    now: () => clock.now, userData, known: () => known, trustedRoots: () => [dir], projectsDir: projects, fs,
    own: { wrote: (path) => own.wrote.has(normalisePath(path)), touched: (path) => own.wrote.has(normalisePath(path)), knownFrom: () => own.knownFrom },
    ...over
  });
  /** A file under the folder, at the time the test gives it; known to the map. */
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
      answer: (time: number, id: string, result: unknown = { stdout: 'made-up output', stderr: '', interrupted: false }, error = false): Line => ({
        ...head(time), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'made-up output', ...(error ? { is_error: true } : {}) }] }, toolUseResult: result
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
  const transcript = (session: string, body: Line[], mtime: number, project = 'c--made-up-a'): string => {
    const folder = join(projects, project);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${session}.jsonl`);
    writeFileSync(file, body.map((l) => JSON.stringify(l)).join('\n') + '\n');
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  /** He left two hours ago, with everything now on the map as it then was. */
  const leave = async (at: number = T0 - 2 * HOUR): Promise<void> => { clock.now = at; await since.left(); clock.now = T0; };
  const row = (report: SinceReport, path: string) => report.files.find((f) => f.path === normalisePath(path));
  return { dir, repo, other, projects, userData, clock, known, own, since, put, lines, transcript, leave, row };
}

/* ══════════════════════════ F4: "since you left" ══════════════════════════ */

describe('F4, since you left: a change on disk is his only when NO agent was active, and that could be seen', () => {
  it('(i) a shell command sent to the BACKGROUND: what changes long after the tool answered is not called his', async () => {
    const r = sinceRig();
    const lock = join(r.repo, 'package-lock.json'), later = join(r.repo, 'src', 'later.ts'), during = join(r.repo, 'src', 'during.ts');
    for (const f of [lock, later, during]) r.put(f, T0 - 5 * DAY);
    await r.leave();
    const a = r.lines(A);
    // `npm install`, run_in_background: the tool answers in a second with a task of its own, and the turn ends.
    const body = [
      a.prompt(T0 - 101 * MIN),
      a.call(T0 - 100 * MIN, 'b1', 'Bash', { command: 'npm install', run_in_background: true }),
      a.answer(T0 - 100 * MIN + 1000, 'b1', { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg1' }),
      ...a.end(T0 - 100 * MIN + 3000)
    ];
    r.transcript(A, body, T0 - 100 * MIN + 3000);
    r.put(lock, T0 - 97 * MIN);
    r.put(during, T0 - 81 * MIN);
    r.put(later, T0 - 60 * MIN);
    const report = await r.since.report();
    // Three minutes after the session's last line: an agent was plainly at work. Whose hand, nobody knows.
    expect(r.row(report, lock)).toEqual({ path: normalisePath(lock), who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 97 * MIN });
    // Nineteen and forty minutes on: nobody was SEEN at work, and the command may still have been running. Neither word is true.
    expect(r.row(report, during)).toBeUndefined();
    expect(r.row(report, later)).toBeUndefined();
    expect(report.totals.yours).toBe(0);
    expect(report.note).toBe('PARTIAL: 2 CHANGES ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');

    // Its end is on record (Claude Code's own notice names the call): it ran for ten minutes, and after that the quiet is known.
    r.transcript(A, [...body, a.notice(T0 - 90 * MIN, 'b1'), ...a.end(T0 - 90 * MIN + 2000)], T0 - 90 * MIN + 2000);
    const ended = await r.since.report();
    expect(r.row(ended, during)).toMatchObject({ who: ['command'], sessions: [A] });
    expect(r.row(ended, later)).toEqual({ path: normalisePath(later), who: ['you'], sessions: [], edits: 1, lastAt: T0 - 60 * MIN });
    expect(ended.note).toBeUndefined();
  });

  it('(ii) a file-writing tool of an OUTSIDE SERVER is read as the agent\'s write; and what it changed beside that is not his', async () => {
    const r = sinceRig();
    const app = join(r.repo, 'src', 'app.ts'), side = join(r.repo, 'src', 'side.ts');
    r.put(app, T0 - 5 * DAY);
    r.put(side, T0 - 5 * DAY);
    await r.leave();
    const a = r.lines(A);
    r.transcript(A, [
      a.prompt(T0 - 61 * MIN),
      a.call(T0 - 60 * MIN, 'm1', 'mcp__plugin_desktop-commander_desktop-commander__write_file', { path: app, content: 'made up' }),
      a.answer(T0 - 60 * MIN + 500, 'm1', { content: [{ type: 'text', text: 'made-up answer' }] }),
      // One whose input names no path the reader can take: nothing is read out of it, and its line is still a sign of work.
      a.call(T0 - 59 * MIN, 'm2', 'mcp__made_up__apply_patch', { patch: 'made up' }),
      a.answer(T0 - 59 * MIN + 500, 'm2'),
      ...a.end(T0 - 58 * MIN)
    ], T0 - 58 * MIN);
    r.put(app, T0 - 60 * MIN + 400);
    r.put(side, T0 - 59 * MIN + 400);
    const report = await r.since.report();
    expect(r.row(report, app)).toEqual({ path: normalisePath(app), who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 60 * MIN + 500 });
    expect(r.row(report, side)).toEqual({ path: normalisePath(side), who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 59 * MIN + 400 });
    expect(report.totals.yours).toBe(0);
  });

  it('(iii) a transcript that was not read in time, or would not open: nothing it might explain is called his, and the note says PARTIAL', async () => {
    /** Two sessions that each ended a turn at `lastAt`, and a file on the map that changed at T0 - 10 min. */
    const story = (over: Partial<WorkbenchSinceDeps>, fsOver: Partial<SinceFs>, lastAt: number) => {
      const r = sinceRig(over, fsOver);
      const mine = join(r.repo, 'notes', 'mine.md');
      r.put(mine, T0 - 5 * DAY);
      const a = r.lines(A), b = r.lines(B);
      r.transcript(A, [a.prompt(lastAt - MIN), ...a.end(lastAt)], lastAt);
      r.transcript(B, [b.prompt(lastAt - MIN), ...b.end(lastAt + MIN)], lastAt + MIN);
      r.put(mine, T0 - 10 * MIN);
      return { r, mine };
    };
    const denied = Object.assign(new Error('denied'), { code: 'EPERM' });

    // CONTROL: both read to their end, both quiet for more than ten minutes before the change. Changed on disk, no agent active.
    const fine = story({}, {}, T0 - 40 * MIN);
    const read1 = await fine.r.since.report();
    expect(fine.r.row(read1, fine.mine)).toEqual({ path: normalisePath(fine.mine), who: ['you'], sessions: [], edits: 1, lastAt: T0 - 10 * MIN });
    expect(read1.note).toBeUndefined();
    // And read, with their last lines inside the ten minutes before it: an agent was active.
    const busy = story({}, {}, T0 - 19 * MIN);
    expect(busy.r.row(await busy.r.since.report(), busy.mine)).toMatchObject({ who: ['command'], sessions: [A, B] });

    // They will not open. Last written inside those ten minutes: what they hold is not known, so nothing is claimed.
    const shut = story({}, { open: () => Promise.reject(denied) }, T0 - 19 * MIN);
    const closed = await shut.r.since.report();
    expect(shut.r.row(closed, shut.mine)).toBeUndefined();
    expect(closed.totals.yours).toBe(0);
    expect(closed.note).toBe('2 TRANSCRIPTS UNREADABLE; PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: TRANSCRIPTS UNREAD');
    // The same two, unreadable, but last written long before the change: they cannot hold a sign of work in its ten minutes.
    const old = story({}, { open: () => Promise.reject(denied) }, T0 - 40 * MIN);
    const stillHis = await old.r.since.report();
    expect(old.r.row(stillHis, old.mine)).toMatchObject({ who: ['you'] });
    expect(stillHis.note).toBe('2 TRANSCRIPTS UNREADABLE');

    // The time ran out before they were read (each open costs five seconds of a 2.5-second budget).
    let ticks = 0;
    const late = story({ now: () => T0 + ticks }, { open: (p) => { ticks += 5000; return nodeSinceFs.open(p); } }, T0 - 19 * MIN);
    const cut = await late.r.since.report();
    expect(late.r.row(cut, late.mine)).toBeUndefined();
    expect(cut.totals.yours).toBe(0);
    expect(cut.note).toBe('2 TRANSCRIPTS NOT READ IN TIME; PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: TRANSCRIPTS UNREAD');

    // A folder of transcripts that cannot be listed: sessions may exist that nobody saw, at any time.
    const blind = story({}, { readdir: (d) => (d.endsWith('c--made-up-a') ? Promise.reject(denied) : nodeSinceFs.readdir(d)) }, T0 - 5 * HOUR);
    const unseen = await blind.r.since.report();
    expect(blind.r.row(unseen, blind.mine)).toBeUndefined();
    expect(unseen.note).toBe('1 TRANSCRIPT FOLDER UNREADABLE; PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: TRANSCRIPTS UNREAD');
  });

  it('(iv) this program\'s OWN write is nobody else\'s; and with nothing known of what it wrote, nothing is called his', async () => {
    const r = sinceRig();
    const board = join(r.dir, 'home', 'board', 'root.board.json'), calendar = join(r.dir, 'home', 'schedule', 'calendar.json'), mine = join(r.repo, 'notes.md');
    for (const f of [board, calendar, mine]) r.put(f, T0 - 5 * DAY);
    await r.leave();
    for (const f of [board, calendar]) { r.put(f, T0 - 30 * MIN); r.own.wrote.add(normalisePath(f)); }
    r.put(mine, T0 - 29 * MIN);
    const report = await r.since.report();
    expect(report.files).toEqual([{ path: normalisePath(mine), who: ['you'], sessions: [], edits: 1, lastAt: T0 - 29 * MIN }]);
    expect(report.note).toBe("2 WRITES OF SKYNETOS'S OWN LEFT OUT");

    // What it wrote is known only from after the change: it may have been the program's own.
    r.own.knownFrom = T0 - 29 * MIN + 1;
    const unsure = await r.since.report();
    expect(unsure.files).toEqual([]);
    expect(unsure.note).toBe("PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: BEFORE THIS RUN; 2 WRITES OF SKYNETOS'S OWN LEFT OUT");

    // A service that was never told what the program wrote: it fails closed.
    const bare = sinceRig({ own: undefined });
    const theirs = join(bare.repo, 'notes.md');
    bare.put(theirs, T0 - 5 * DAY);
    await bare.leave();
    bare.put(theirs, T0 - 29 * MIN);
    const none = await bare.since.report();
    expect(none.files).toEqual([]);
    expect(none.totals.yours).toBe(0);
    expect(none.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: BEFORE THIS RUN');
  });

  it('the registry itself: what main wrote, when, and from when that is known (this run\'s table, and the newest it has let go)', () => {
    resetOwnWrites(T0);
    setOwnStores(['C:\\Users\\Someone\\AppData\\Roaming\\MadeUp']);
    expect(ownWritesKnownFrom()).toBe(T0 + OWN_WRITE_AFTER_MS);
    noteOwnWrite('c:/work/home/board/root.board.json', 'program', T0 + 10 * MIN);
    expect(isOwnWrite('c:/work/home/board/root.board.json', T0 + 10 * MIN + 500)).toBe(true);
    expect(isOwnWrite('c:/work/home/board/root.board.json', T0 + 30 * MIN)).toBe(false);
    // Gone now, and when it went is not known: was it touched at ANY time in the window?
    expect(ownWriteWithin('c:/work/home/board/root.board.json', T0, T0 + HOUR)).toBe(true);
    expect(ownWriteWithin('c:/work/home/board/root.board.json', T0 + 20 * MIN, T0 + HOUR)).toBe(false);
    expect(ownWriteWithin('c:/work/home/board/other.board.json', T0, T0 + HOUR)).toBe(false);
    expect(ownWriteWithin('c:/users/someone/appdata/roaming/madeup/anything.json', 0, 1)).toBe(true);
    // The table holds the newest 2,048 paths: once it has let one go, what was written up to then is no longer all known.
    for (let i = 0; i < 2_100; i++) noteOwnWrite(`c:/work/home/mail/m${i}.md`, 'program', T0 + HOUR + i);
    expect(ownWritesKnownFrom()).toBeGreaterThan(T0 + HOUR + OWN_WRITE_AFTER_MS);
    expect(ownWritesKnownFrom()).toBeLessThan(T0 + HOUR + 2_100 + OWN_WRITE_AFTER_MS);
    resetOwnWrites();
    // And it is asked by BOTH: the live map and the report.
    expect(read('src/main/services/workbench-sources.ts')).toContain('ownKnownFrom: () => own.ownWritesKnownFrom(),');
    expect(read('src/main/index.ts')).toContain('own: { wrote: (path, at) => isOwnWrite(path, at), touched: (path, from, to) => ownWriteWithin(path, from, to), knownFrom: () => ownWritesKnownFrom() },');
  });

  it('a session working in ANOTHER repo, writing here by a shell command: not his, and nothing of the command is in the report', async () => {
    const r = sinceRig();
    const target = join(r.other, 'src', 'index.ts'), readme = join(r.other, 'README.md');
    r.put(target, T0 - 5 * DAY);
    r.put(readme, T0 - 5 * DAY);
    await r.leave();
    const a = r.lines(A, r.repo);
    r.transcript(A, [
      a.prompt(T0 - 51 * MIN),
      a.call(T0 - 50 * MIN, 'b1', 'Bash', { command: `echo "// POISON-patched" >> ${target.replace(/\\/g, '/')}` }), a.answer(T0 - 50 * MIN + 200, 'b1'),
      a.call(T0 - 49 * MIN, 'b2', 'Bash', { command: `git -C ${r.other.replace(/\\/g, '/')} checkout -- README.md` }), a.answer(T0 - 49 * MIN + 200, 'b2'),
      ...a.end(T0 - 48 * MIN)
    ], T0 - 48 * MIN);
    r.put(target, T0 - 50 * MIN + 100);
    r.put(readme, T0 - 49 * MIN + 100);
    const report = await r.since.report();
    expect(r.row(report, target)).toEqual({ path: normalisePath(target), who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 50 * MIN + 100 });
    expect(r.row(report, readme)).toMatchObject({ who: ['command'], sessions: [A] });
    expect(report.totals.yours).toBe(0);
    expect(JSON.stringify(report)).not.toMatch(/POISON|echo|checkout|made-up output/);
  });

  it('a session whose last line was a few minutes BEFORE he left was still at work for what changed just after', async () => {
    const r = sinceRig();
    const f = join(r.repo, 'src', 'x.ts');
    r.put(f, T0 - 5 * DAY);
    const left = T0 - 2 * HOUR;
    await r.leave(left);
    const a = r.lines(A);
    // Its transcript was last written five minutes before he left: older than the window.
    r.transcript(A, [a.prompt(left - 6 * MIN), a.call(left - 5 * MIN, 'b1', 'Bash', { command: 'npm run format' })], left - 5 * MIN);
    r.put(f, left + 2 * MIN);
    const report = await r.since.report();
    expect(r.row(report, f)).toMatchObject({ who: ['command'], sessions: [A] });
    // Eleven minutes and more before the window, it is not read at all, and not needed.
    expect(SINCE_QUIET_BEFORE_MS + SINCE_QUIET_AFTER_MS).toBe(11 * MIN);
  });
});

describe('F4, the reader: when a session was at work, and where its transcript cannot say', () => {
  async function facts(body: Line[]) {
    const dir = join(base, `t${++rigs}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${A}.jsonl`);
    writeFileSync(file, body.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const st = statSync(file);
    return (await readTranscript({ file, session: A, subagent: false, size: st.size, mtime: st.mtimeMs }, { from: T0 - DAY, to: T0 })).facts;
  }
  const r = sinceRig();
  const a = r.lines(A, 'C:\\made\\up');

  it('every line it reads is a sign of work; stretches no more than eleven minutes apart are one', async () => {
    const f = await facts([
      a.prompt(T0 - 300 * MIN), a.call(T0 - 299 * MIN, 'r1', 'Read', { file_path: 'C:/made/up/a.ts' }), a.answer(T0 - 299 * MIN + 500, 'r1'), ...a.end(T0 - 290 * MIN),
      // Eleven minutes exactly after the last line: the same stretch. A millisecond more: another.
      a.prompt(T0 - 290 * MIN + 1 + 11 * MIN), ...a.end(T0 - 270 * MIN),
      a.prompt(T0 - 270 * MIN + 1 + 11 * MIN + 1), ...a.end(T0 - 250 * MIN)
    ]);
    expect(f.active).toEqual([{ from: T0 - 300 * MIN, to: T0 - 270 * MIN + 1 }, { from: T0 - 270 * MIN + 2 + 11 * MIN, to: T0 - 250 * MIN + 1 }]);
    expect(f.maybe).toBeUndefined();
  });

  it('a command sent to the background runs on: to its notice or its stop when one is on record, and otherwise nobody knows how long', async () => {
    const bg = (id: string, at: number, task: string): Line[] => [a.call(at, id, 'Bash', { command: 'made up', run_in_background: true }), a.answer(at + 1000, id, { stdout: '', backgroundTaskId: task })];
    const f = await facts([
      a.prompt(T0 - 200 * MIN),
      ...bg('b1', T0 - 199 * MIN, 'bg1'), ...bg('b2', T0 - 198 * MIN, 'bg2'), ...bg('b3', T0 - 197 * MIN, 'bg3'),
      // Claude Code moved this one to the background itself: its answer has a task of its own, though the call did not ask.
      a.call(T0 - 196 * MIN, 'b4', 'Bash', { command: 'made up' }), a.answer(T0 - 196 * MIN + 1000, 'b4', { stdout: '', backgroundTaskId: 'bg4' }),
      // One that failed to start is no command at all.
      a.call(T0 - 195 * MIN, 'b5', 'Bash', { command: 'made up', run_in_background: true }), a.answer(T0 - 195 * MIN + 1000, 'b5', 'made-up error', true),
      ...a.end(T0 - 194 * MIN),
      // An hour on: the first is noticed as ended; the second is stopped by its id.
      a.notice(T0 - 140 * MIN, 'b1', 'bg1'),
      a.call(T0 - 139 * MIN, 'k1', 'KillShell', { shell_id: 'bg2' }), a.answer(T0 - 139 * MIN + 100, 'k1'),
      ...a.end(T0 - 138 * MIN)
    ]);
    // b1 ran from its call to its notice, b2 to its stop: one stretch of work, by the record.
    expect(f.active).toEqual([{ from: T0 - 200 * MIN, to: T0 - 138 * MIN + 1 }]);
    // b3 and b4 have no end on record.
    expect(f.maybe).toEqual([{ from: T0 - 197 * MIN }, { from: T0 - 196 * MIN }]);
    // The commands themselves are spans from call to answer, as before.
    expect(f.commands).toHaveLength(5);
  });

  it('a file tool of an outside server is a write, with its path; no word of a shell command ever is', async () => {
    const f = await facts([
      a.prompt(T0 - 30 * MIN),
      a.call(T0 - 29 * MIN, 'm1', 'mcp__made_up__write_file', { path: 'C:\\made\\up\\src\\app.ts', content: 'POISON' }), a.answer(T0 - 29 * MIN + 5, 'm1'),
      a.call(T0 - 28 * MIN, 'm2', 'mcp__made_up__move_file', { source: 'C:/made/up/a.ts', destination: 'C:/made/up/b.ts' }), a.answer(T0 - 28 * MIN + 5, 'm2'),
      a.call(T0 - 27 * MIN, 'm3', 'mcp__made_up__write_file', { path: 'C:/made/up/refused.ts' }), a.answer(T0 - 27 * MIN + 5, 'm3', 'made-up refusal', true),
      a.call(T0 - 26 * MIN, 'b1', 'Bash', { command: `sed -i 's/API_KEY=.*/API_KEY=sk-live-POISON/' .env && cat "the launch code is 0000" > C:/made/up/out.txt` }), a.answer(T0 - 26 * MIN + 5, 'b1')
    ]);
    expect(f.writes).toEqual([
      { path: 'c:/made/up/src/app.ts', at: T0 - 29 * MIN, doneAt: T0 - 29 * MIN + 5 },
      { path: 'c:/made/up/b.ts', at: T0 - 28 * MIN, doneAt: T0 - 28 * MIN + 5 },
      { path: 'c:/made/up/a.ts', at: T0 - 28 * MIN, doneAt: T0 - 28 * MIN + 5 }
    ]);
    expect(f.commands).toEqual([{ from: T0 - 26 * MIN, to: T0 - 26 * MIN + 5 }]);
    expect(JSON.stringify(f)).not.toMatch(/POISON|launch code|api_key|out\.txt|\.env/i);
  });
});

/* ══════════════════════════ F4: the live map ══════════════════════════ */

describe('F4, live: `echo >> C:/dev/B/x` and `git -C` from a session in A no longer stamp his name on B\'s file', () => {
  const line = (name: string, input: Record<string, unknown>, cwd = 'C:/dev/A') =>
    ({ type: 'assistant', cwd, sessionId: 's-1', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name, input }] } });

  /** The reviewer's own rig (r78b.ts): a map that has everything, and a list of what was stamped his. */
  async function live() {
    let t = T0 - AGENT_ACTIVE_MS - 2000;
    const stamped: string[] = [];
    let tick: () => void = () => undefined;
    const src = createWorkbenchSources({
      now: () => t, trustedRoots: () => ['c:/dev'], devRoots: () => ['c:/dev'], polled: () => false, agentsSeen: () => true,
      stat: async () => ({ dir: false, mtimeMs: t }), boards: async () => [], boardDir: () => 'c:/dev/skynetos/board', expand: (raw) => raw,
      map: { has: () => true, paths: () => [], roots: () => [], agentWrite: () => undefined, ownChange: (p) => { stamped.push(p); return true; }, disk: () => undefined, setNodes: () => ({ placed: 0, moons: [] }) },
      setTicker: (fn) => { tick = fn; return 1; }, clearTicker: () => undefined, log: () => undefined
    });
    src.start();
    await src.idle();
    const pass = async (ms: number): Promise<void> => { for (let i = 0; i < Math.round(ms / SOURCES_LOOK_MS); i++) { t += SOURCES_LOOK_MS; tick(); await src.idle(); } };
    // Sessions in sight for the ten minutes a claim rests on.
    await pass(AGENT_ACTIVE_MS + 2000);
    return { src, stamped, pass, now: () => t };
  }

  it('the reviewer\'s three commands, as the feed hands them over: none stamps `youAt`', async () => {
    for (const [label, command, changed] of [
      ['shell write into another repo', 'echo "// patched" >> C:/dev/B/src/index.ts', 'C:/dev/B/src/index.ts'],
      ['git -C on another repo', 'git -C C:/dev/B checkout -- README.md', 'C:/dev/B/README.md'],
      ['a shell write inside its own repo', 'echo x >> src/own.ts', 'C:/dev/A/src/own.ts']
    ] as const) {
      const r = await live();
      // Exactly what activity-feed.ts `consume` hands over, and what the name watch on the transcripts reports.
      const accesses = eventsFromMessage({ ...line('Bash', { command }), timestamp: iso(r.now()) } as never, undefined, undefined, undefined, { admit: () => true });
      r.src.agentAccesses(accesses);
      r.src.transcriptWritten('C--dev-A', r.now());
      await r.pass(1000);
      r.src.diskChange(changed);
      await r.pass(AGENT_AFTER_MS + 2000);
      expect(r.stamped, label).toEqual([]);
      expect(r.src.stats(), label).toMatchObject({ yours: 0, unsure: 1, pending: 0 });
      r.src.stop();
    }
  });

  it('CONTROL: the same change with no agent anywhere IS stamped, so the three above prove something', async () => {
    const r = await live();
    r.src.diskChange('C:/dev/B/src/index.ts');
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.stamped).toEqual(['c:/dev/b/src/index.ts']);
    r.src.stop();
  });

  it('held in the source: the live map hears hooks and session ends, and tells the report what it witnessed', () => {
    const index = read('src/main/index.ts');
    // RESTATED (review 4, 2026-11-30): this held that a `SessionEnd` HOOK was handed to the sources as "that session has
    // ended". A hook is not evidence, so it no longer ends anything: the sources ask main whether it saw the process end
    // (test/review4-claims.test.ts), and whether index.ts still passes the hook on is no longer anything to hold. What IS
    // held: every hook is heard as a sign of an agent at work, which can only REFUSE a claim.
    const hooked = index.slice(index.indexOf('workbenchHooks.onEvent((fact) => {'));
    expect(hooked.slice(0, 700)).toContain('noteAgentHeard(fact.at);');
    expect(index).toContain('witnessed: () => witnessedAgentActivity(),');
    const sources = read('src/main/services/workbench-sources.ts').replace(/\/\*[\s\S]*?\*\//g, '');
    // An agent is looked for ANYWHERE: no folder is asked about in the test of whether one was at work.
    const explained = sources.slice(sources.indexOf('function explained('), sources.indexOf('function prune('));
    expect(explained).toContain("if (activeAround(t)) return 'unsure';");
    expect(explained).toContain("if (background.size) return 'unsure';");
    expect(explained).not.toMatch(/under\(key, r\.dir\)|projectSlug/);
  });
});

/* ══════════════════════════ F5: a place is a path the disk confirms ══════════════════════════ */

describe('F5: IS THIS A PLACE? Under a trusted root, not a secret, and on the disk or already on the map', () => {
  function admitter(over: { onMap?: (path: string) => boolean } = {}) {
    const clock = { now: T0 };
    const there = new Set<string>(['c:/dev/a', 'c:/dev/a/src/app.ts', 'c:/dev/a/notes.txt', 'c:/dev/a/.env', 'c:/users/someone/.ssh/id_ed25519', 'd:/private/medical/results-2026.pdf']);
    const asked: string[] = [];
    // RESTATED (review 4, 2026-11-30): a place is judged by where a path REALLY is, and an admitter that is not told that
    // asks the real disk. This disk is made up and has no second names, and says so: `real` is the path as it is spelled.
    const a = createPathAdmit({ now: () => clock.now, trustedRoots: () => ['c:/dev', 'C:\\Users\\Someone'], exists: (path) => { asked.push(path); return there.has(path); }, real: (path) => path, ...over });
    return { a, clock, there, asked };
  }

  it('each refusal, and why; and only what passes every one is admitted', () => {
    const { a, asked } = admitter();
    expect(a.admit('C:\\dev\\A\\src\\app.ts')).toBe(true);
    // Outside every trusted root, though it is really there.
    expect(a.admit('D:/Private/medical/results-2026.pdf')).toBe(false);
    // A secret by what it is, though it is really there and under a trusted root.
    expect(a.admit('c:/dev/a/.env')).toBe(false);
    expect(a.admit('c:/users/someone/.ssh/id_ed25519')).toBe(false);
    // Words of a command, read as a path: the disk does not know them.
    expect(a.admit('c:/dev/a/s/api_key=.*/api_key=sk-live-51habc123')).toBe(false);
    expect(a.admit('c:/dev/a/the launch code is 0000')).toBe(false);
    // Not a full local path, one that climbs, one with a control character, nothing at all.
    for (const bad of ['src/app.ts', '/c/dev/a/src/app.ts', 'c:/dev/a/../../windows/win.ini', 'c:/dev/a/src\u0000/app.ts', '', null, 7, 'c:/dev/' + 'a'.repeat(40_000)]) expect(a.admit(bad), String(bad).slice(0, 30)).toBe(false);
    expect(a.stats()).toMatchObject({ asked: 14, admitted: 1, outside: 1, secret: 2, absent: 2, malformed: 8 });
    // The disk was asked only about what had passed everything else: never about a private path, never about a secret.
    expect(asked).toEqual(['c:/dev/a/src/app.ts', 'c:/dev/a/s/api_key=.*/api_key=sk-live-51habc123', 'c:/dev/a/the launch code is 0000']);
  });

  it('already on the map is a place, gone missing or not; and it costs no stat', () => {
    const map = new Set<string>(['c:/dev/a/deleted-last-week.ts']);
    const { a, asked } = admitter({ onMap: (path) => map.has(path) });
    expect(a.admit('c:/dev/a/deleted-last-week.ts')).toBe(true);
    expect(asked).toEqual([]);
    // But the map vouches for nothing outside the roots, and for no secret.
    map.add('d:/private/x.pdf'); map.add('c:/dev/a/.env');
    expect(a.admit('d:/private/x.pdf')).toBe(false);
    expect(a.admit('c:/dev/a/.env')).toBe(false);
  });

  it('COST: an answer is remembered, a share is never asked, and no second has more than sixty-four stats in it', () => {
    const { a, clock, there, asked } = admitter();
    for (let i = 0; i < 5; i++) expect(a.admit('c:/dev/a/src/app.ts')).toBe(true);
    expect(asked).toHaveLength(1);
    clock.now += ADMIT_YES_MS + 1;
    a.admit('c:/dev/a/src/app.ts');
    expect(asked).toHaveLength(2);
    // A no is believed for five seconds: a file being created turns up soon.
    expect(a.admit('c:/dev/a/new.ts')).toBe(false);
    there.add('c:/dev/a/new.ts');
    expect(a.admit('c:/dev/a/new.ts')).toBe(false);
    clock.now += ADMIT_NO_MS + 1;
    expect(a.admit('c:/dev/a/new.ts')).toBe(true);
    // A share can hold the thread for seconds: it is a place only if it is on the map already.
    const share = createPathAdmit({ now: () => T0, trustedRoots: () => ['//nas/work'], exists: () => { throw new Error('asked a share'); } });
    expect(share.admit('//nas/work/a.ts')).toBe(false);
    expect(share.stats()).toMatchObject({ unasked: 1, stats: 0 });

    // A burst of a thousand paths nobody has an answer for, in one second: sixty-four stats, and the rest REFUSED, not waved through.
    const burst = admitter();
    burst.clock.now = T0 + 10_000;
    for (let i = 0; i < 1000; i++) burst.there.add(`c:/dev/a/gen/f${i}.ts`);
    let yes = 0;
    for (let i = 0; i < 1000; i++) if (burst.a.admit(`c:/dev/a/gen/f${i}.ts`)) yes++;
    expect(burst.asked).toHaveLength(ADMIT_STATS_PER_SECOND);
    expect(yes).toBe(ADMIT_STATS_PER_SECOND);
    expect(burst.a.stats()).toMatchObject({ stats: ADMIT_STATS_PER_SECOND, unasked: 1000 - ADMIT_STATS_PER_SECOND });
    // The next second, the next sixty-four.
    burst.clock.now += 1000;
    for (let i = 0; i < 1000; i++) burst.a.admit(`c:/dev/a/gen/f${i}.ts`);
    expect(burst.asked).toHaveLength(2 * ADMIT_STATS_PER_SECOND);
  });

  it('the app\'s own: refuses everything until it is made, and index.ts makes it before anything can read a transcript', () => {
    resetPathAdmit();
    expect(admitPath('c:/dev/a/src/app.ts')).toBe(false);
    expect(admitStats()).toBeNull();
    // RESTATED (review 4): a made-up disk says where its paths really are (see `admitter` above).
    initPathAdmit({ trustedRoots: () => ['c:/dev'], exists: () => true, real: (path) => path, now: () => T0 });
    expect(admitPath('c:/dev/a/src/app.ts')).toBe(true);
    expect(admitPath('d:/private/x.pdf')).toBe(false);
    resetPathAdmit();
    const index = read('src/main/index.ts');
    const made = index.indexOf('initPathAdmit({ trustedRoots: () => trustedRoots(), onMap: (path) => onMap(path) });');
    expect(made).toBeGreaterThan(0);
    expect(index.slice(made, made + 200)).toContain('setAtlasGate(admitPath);');
    expect(index.indexOf('registerIpc();')).toBeGreaterThan(made);
    expect(index).toContain('admit: (path) => admitPath(path),');
    // And the feed asks it twice: where a command's words are read, and before anything is offered to the centre.
    const feed = read('src/main/services/activity-feed.ts');
    expect(feed).toContain('eventsFromMessage(line, undefined, undefined, undefined, { admit: admitPath })');
    expect(feed).toContain('offer(accesses.filter((a) => admitPath(a.path)));');
    expect(feed).toMatch(/const pin = pinFor\(access\.path, access\.at\);\s+if \(!pin\) return null;/);
  });
});

describe('F5: where an agent\'s orb sits (the reviewer\'s R7)', () => {
  const line = (name: string, input: Record<string, unknown>, cwd = 'C:/dev/A') =>
    ({ type: 'assistant', cwd, sessionId: 's-1', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name, input }] } });
  /** A disk that has these, and nothing else. */
  const there = new Set<string>(['c:/dev/a', 'c:/dev/a/notes.txt', 'c:/dev/a/src/app.ts', 'c:/dev/a/.env', 'd:/private/medical/results-2026.pdf', 'c:/windows/system32/config/sam', 'c:/users/someone/.ssh/id_ed25519']);
  // RESTATED (review 4): a made-up disk says where its paths really are (see `admitter` above).
  const admit = createPathAdmit({ now: () => T0, trustedRoots: () => ['c:/dev', 'c:/users/someone'], exists: (path) => there.has(path), real: (path) => path }).admit;

  function agents(withAdmit: boolean) {
    let now = T0;
    const a = createWorkbenchAgents({
      now: () => now, launched: () => [], feed: () => [{ id: 's-1', lastSeen: now, cwd: 'c:/dev/a' }], roster: () => [],
      trustedRoots: () => ['c:/dev', 'c:/users/someone'], hooksListening: () => true, forget: () => undefined,
      setTimer: () => 0, clearTimer: () => undefined, log: () => undefined, ...(withAdmit ? { admit } : {})
    });
    const touch = (call: ReturnType<typeof line>): string | undefined => {
      // As activity-feed.ts `consume` reads it, and hands it on.
      const accesses = eventsFromMessage(call as never, undefined, undefined, undefined, { admit });
      a.touched(accesses.map((x) => ({ session: x.session, path: x.path, at: ++now })));
      return a.current().orbs[0]!.at;
    };
    return { a, touch };
  }

  it('none of the four becomes `AgentOrb.at`: the orb stays on its folder, or on the last real place', () => {
    const { a, touch } = agents(true);
    // The reviewer's four tool calls, as they were found.
    expect(touch(line('Read', { file_path: 'D:\\Private\\medical\\results-2026.pdf' }))).toBe('c:/dev/a');
    expect(touch(line('Read', { file_path: 'C:/Windows/System32/config/SAM' }))).toBe('c:/dev/a');
    expect(touch(line('Bash', { command: "sed -i 's/API_KEY=.*/API_KEY=sk-live-51Habc123/' .env" }))).toBe('c:/dev/a');
    expect(touch(line('Bash', { command: 'cat "the launch code is 0000" notes.txt' }))).toBe('c:/dev/a');
    expect(touch(line('Read', { file_path: 'C:\\Users\\Someone\\.ssh\\id_ed25519' }))).toBe('c:/dev/a');
    expect(touch(line('Edit', { file_path: 'C:/dev/A/.env', old_string: 'a', new_string: 'b' }))).toBe('c:/dev/a');
    // A real file under a trusted root: there it sits.
    expect(touch(line('Read', { file_path: 'src/app.ts' }))).toBe('c:/dev/a/src/app.ts');
    // And a touch that is not a place leaves it where it last really was.
    expect(touch(line('Read', { file_path: 'D:/Private/medical/results-2026.pdf' }))).toBe('c:/dev/a/src/app.ts');
    expect(touch(line('Write', { file_path: 'C:/dev/A/never-landed.ts', content: 'x' }))).toBe('c:/dev/a/src/app.ts');
    expect(JSON.stringify(a.current())).not.toMatch(/private|medical|sk-live|api_key|launch code|system32|id_ed25519|\.env|never-landed/i);
    // The two shell commands were only "ran in its folder" (a place); the other six were counted, and nothing of them kept.
    expect(a.notPlaces()).toBe(6);
  });

  it('a service nobody gave the test to shows no touch at all; and a session whose own folder is a secret store shows none', () => {
    const { a, touch } = agents(false);
    // RESTATED (review 4, F5): with no admit gate, a transcript's folder is no longer shown as an orb's place either
    // (services/workbench-agents.ts: with no gate, nothing is a place). It read 'c:/dev/a' before.
    expect(touch(line('Read', { file_path: 'src/app.ts' }))).toBeUndefined();
    expect(a.notPlaces()).toBe(1);
    const secret = createWorkbenchAgents({
      now: () => T0, launched: () => [], feed: () => [{ id: 's-9', lastSeen: T0, cwd: 'c:/users/someone/.ssh' }], roster: () => [],
      trustedRoots: () => ['c:/users/someone'], hooksListening: () => true, forget: () => undefined, setTimer: () => 0, clearTimer: () => undefined, log: () => undefined
    });
    expect(secret.current().orbs[0]).not.toHaveProperty('at');
  });
});

describe('F5: the map (`pinFor`), with the real store on a temporary folder', () => {
  const stores: Store[] = [];
  beforeEach(() => {
    disk.root = realpathSync.native(mkdtempSync(join(tmpdir(), 'review3-map-'))).replace(/\\/g, '/');
    disk.userData = join(disk.root, 'userData');
    mkdirSync(disk.userData, { recursive: true });
  });
  afterEach(() => {
    for (const store of stores.splice(0)) store.flushAtlas();
    rmSync(disk.root, { recursive: true, force: true });
  });
  const fresh = async (): Promise<Store> => { vi.resetModules(); const store: Store = await import('../src/main/services/globe-atlas-store.js'); stores.push(store); return store; };
  const file = (rel: string): string => { const path = join(disk.root, rel).replace(/\\/g, '/'); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'made up'); return path; };
  /** The app's own gate, over this folder. */
  const gateOf = (store: Store) => createPathAdmit({ now: () => T0, trustedRoots: () => [disk.root], exists: (path) => existsSync(path), onMap: (path) => store.onMap(path) }).admit;
  const onWire = (store: Store): string => {
    const answer = readWorldSnapshot(JSON.parse(JSON.stringify(store.worldSnapshot(T0))));
    expect(answer.ok).toBe(true);
    return JSON.stringify(answer.ok ? answer.snapshot.entries : []);
  };

  it('a map nobody is guarding takes no agent\'s word for a path; a guarded one takes a real file, and only that', async () => {
    const store = await fresh();
    const real = file('dev/a/src/app.ts');
    expect(store.pinFor(real, T0)).toBeNull();
    expect(store.atlasSize()).toBe(0);
    store.setAtlasGate(gateOf(store));
    expect(store.pinFor(real, T0)).toMatchObject({ lat: expect.any(Number), lon: expect.any(Number) });
    // The reviewer's two, and their kin: outside the roots, words of a command, a secret, a file in build output that is not there.
    file('dev/a/.env');
    for (const junk of [
      'D:/Private/medical/results-2026.pdf', `${disk.root}/dev/a/s/api_key=.*/api_key=sk-live-51habc123`, `${disk.root}/dev/a/the launch code is 0000`,
      `${disk.root}/dev/a/.env`, `${disk.root}/dev/a/node_modules/made-up/index.js`, `${disk.root}/dev/a/../../x`, ''
    ]) expect(store.pinFor(junk, T0), junk).toBeNull();
    expect(store.atlasSize()).toBe(1);
    expect(store.atlasRefused()).toBe(8);
    expect(onWire(store)).not.toMatch(/private|sk-live|api_key|launch code|\.env|made-up/i);
    // A secret is refused by the map itself, even by a gate that says yes to everything.
    store.setAtlasGate(() => true);
    expect(store.pinFor(`${disk.root}/dev/a/.env`, T0)).toBeNull();
    expect(store.markOwnChange(`${disk.root}/dev/a/.env`, T0, true)).toBe(false);
    expect(store.onMap(`${disk.root}/dev/a/.env`)).toBe(false);
    // A real file in build output still has its pin, on its moon: that folder is not a secret.
    const built = file('dev/a/node_modules/made-up/index.js');
    store.setAtlasGate(gateOf(store));
    expect(store.pinFor(built, T0)).not.toBeNull();
  });

  it('ONCE: what an older run put on the map without asking is asked about, and what was never a place is let go; the map as it was is kept', async () => {
    const seeded = await fresh();
    seeded.setAtlasGate(() => true);
    const real = file('dev/a/src/app.ts');
    const gone = file('dev/a/src/deleted.ts');
    const placeholder = file('dev/a/placeholder.txt');
    const moonReal = file('dev/a/dist/bundle.js');
    for (const path of [real, gone, placeholder, moonReal, `${disk.root}/dev/a/the launch code is 0000`, `${disk.root}/dev/a/s/api_key=.*/api_key=sk-live-x`, 'd:/private/medical/results-2026.pdf', `${disk.root}/dev/a/dist/never-built.js`]) {
      expect(seeded.pinFor(path, T0), path).not.toBeNull();
    }
    seeded.flushAtlas();
    unlinkSync(gone);
    // A secret that an older run pinned: the same file, with the placeholder's name swapped for a key's.
    const atlas = join(disk.userData, 'globe-atlas.json');
    const key = `${disk.root}/dev/a/id_ed25519`.toLowerCase();
    writeFileSync(atlas, readFileSync(atlas, 'utf8').split(placeholder.toLowerCase()).join(key));
    writeFileSync(key, 'made up');
    stores.length = 0;

    const store = await fresh();
    // RESTATED (review 4, 2026-11-30): the secret an older run pinned is let go AT LOAD now, at every load, and no longer
    // waits for this once-only pass (the name test grew, and a map already marked as asked about would have kept what
    // the newer test refuses). So seven entries reach the pass where there were eight, and it lets go of five, not six.
    expect(store.onMap(key)).toBe(false);
    const before = store.atlasSize();
    const asked: string[] = [];
    const result = await store.confirmAtlasOnce({
      trusted: (path) => path === disk.root.toLowerCase() || path.startsWith(`${disk.root.toLowerCase()}/`),
      exists: async (path) => { asked.push(path); return existsSync(path); }
    });
    // Kept: the real file and the real build output. Let go: the deleted file, the two strings, the private path, the build file that never was. (The secret went at load.)
    // RESTATED (review 4, the second pass): the pass also says how many second names of a file it rewrote to their real place. Here, none.
    expect(result).toEqual({ kept: 2, dropped: before - 2, moved: 0 });
    expect(before).toBe(7);
    expect(store.onMap(real)).toBe(true);
    for (const path of [gone, key, `${disk.root}/dev/a/the launch code is 0000`, `${disk.root}/dev/a/s/api_key=.*/api_key=sk-live-x`, 'd:/private/medical/results-2026.pdf']) expect(store.onMap(path), path).toBe(false);
    expect(onWire(store)).not.toMatch(/private|sk-live|launch code|id_ed25519|deleted/i);
    // The disk was never asked about a private path, a secret, or a string that cannot be a file's name.
    expect(asked.join('\n')).not.toMatch(/private|id_ed25519|sk-live/i);
    // Nothing is deleted: the map as it was is beside it. And it is done once.
    expect(readFileSync(join(disk.userData, 'globe-atlas.before-gate.json'), 'utf8')).toMatch(/launch code/);
    store.flushAtlas();
    // RESTATED (review 4, the second pass): a map never asked about goes through both judgments in the one pass (how each
    // path is spelled, and where it really is), so it is marked 2. A map marked 1 by the first pass is asked once more
    // (test/review4-paths.test.ts).
    expect(JSON.parse(readFileSync(atlas, 'utf8'))).toMatchObject({ gated: 2 });
    expect(readFileSync(atlas, 'utf8')).not.toMatch(/private|sk-live|launch code|id_ed25519/i);
    expect(await store.confirmAtlasOnce({ trusted: () => false, exists: async () => false })).toBeNull();
    const again = await fresh();
    expect(await again.confirmAtlasOnce({ trusted: () => false, exists: async () => false })).toBeNull();
    expect(again.onMap(real)).toBe(true);
  });
});

/* ══════════════════════════ F9a: secrets ══════════════════════════ */

describe('F9a: a secret by what it IS, by name or by where it lies (every path here is made up)', () => {
  const HOME = 'C:\\Users\\Someone';
  const SECRETS = [
    // The reviewer's three, which a hand opened in an editor.
    `${HOME}\\.claude\\.credentials.json`, `${HOME}\\AppData\\Roaming\\GitHub CLI\\hosts.yml`, `${HOME}\\.npmrc`,
    // Anything named like credentials under a `.claude` folder; gh elsewhere.
    `${HOME}\\.claude\\credentials.json`, `${HOME}\\.claude\\deep\\old-credentials.bak`, `${HOME}/.config/gh/hosts.yml`, `${HOME}/.config/gh/hosts.yaml`,
    // Dotfiles that hold tokens.
    `${HOME}\\.netrc`, `${HOME}\\_netrc`, `${HOME}\\.pypirc`, `${HOME}\\.git-credentials`, `${HOME}\\.yarnrc.yml`, `${HOME}\\.pgpass`, `${HOME}\\.dockercfg`, 'C:/dev/Made/.htpasswd',
    // SSH: private keys, and known_hosts and its neighbours.
    `${HOME}\\.ssh\\id_ed25519`, `${HOME}\\.ssh\\id_rsa`, `${HOME}\\.ssh\\id_ed25519.pub`, `${HOME}\\.ssh\\known_hosts`, `${HOME}\\.ssh\\config`, `${HOME}\\.ssh\\authorized_keys`, `${HOME}\\.ssh\\work\\deploy`, 'C:/dev/Made/keys/id_ecdsa_sk',
    // Keys and key stores by extension.
    'C:/dev/Made/certs/server.pem', 'C:/dev/Made/certs/server.key', 'C:/dev/Made/certs/site.pfx', 'C:/dev/Made/certs/site.p12', 'C:/dev/Made/putty/box.ppk', 'C:/dev/Made/android/release.jks', 'C:/dev/Made/android/release.keystore', 'C:/dev/Made/vault.kdbx',
    // Cloud credential files.
    `${HOME}\\.aws\\credentials`, `${HOME}\\.aws\\config`, `${HOME}\\.aws\\sso\\cache\\abc.json`, `${HOME}\\.azure\\msal_token_cache.json`, `${HOME}\\.azure\\accessTokens.json`,
    `${HOME}\\AppData\\Roaming\\gcloud\\application_default_credentials.json`, `${HOME}\\AppData\\Roaming\\gcloud\\credentials.db`, `${HOME}/.config/gcloud/access_tokens.db`, 'C:/dev/Made/application_default_credentials.json', `${HOME}\\.kube\\config`, `${HOME}\\.docker\\config.json`, `${HOME}\\.gnupg\\private-keys-v1.d\\x.key`,
    // Browser profile stores.
    `${HOME}\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data`, `${HOME}\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cookies`, `${HOME}\\AppData\\Local\\Google\\Chrome\\User Data\\Local State`,
    `${HOME}\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Web Data`, `${HOME}\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data\\Default\\History`, `${HOME}\\AppData\\Local\\Vivaldi\\User Data\\Default\\Login Data`,
    `${HOME}\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abc.default\\logins.json`, `${HOME}\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abc.default\\key4.db`, `${HOME}\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abc.default\\cookies.sqlite`, 'D:/Backup/made/logins.json', 'D:/Backup/made/Login Data',
    // Windows' own, and this program's own token files.
    `${HOME}\\AppData\\Local\\Microsoft\\Credentials\\ABCDEF`, `${HOME}\\AppData\\Roaming\\Microsoft\\Protect\\S-1-5-21\\abc`, `${HOME}\\AppData\\Roaming\\SkynetOS\\skynet.json`, `${HOME}\\AppData\\Roaming\\SkynetOS\\gesture-watch.json`,
    // Env files, every spelling.
    'C:/dev/Made/.env', 'C:/dev/Made/.env.local', 'C:/dev/Made/.env.production', 'C:/dev/Made/.envrc', 'C:/dev/Made/.env-staging', 'C:/dev/Made/prod.env', 'C:/dev/Made/.ENV', 'C:/dev/Made/sub/../.env',
    // As Windows opens it: another case, a stream of it, dots and spaces after it.
    'C:/dev/Made/.env::$DATA', 'C:/dev/Made/.env.', 'C:/dev/Made/.env ', 'C:/dev/Made/certs/server.key::$DATA', 'C:/dev/Made/certs/SERVER.KEY ', `${HOME}\\.SSH\\ID_ED25519`, `${HOME}\\.npmrc:made-up-stream`,
    // A repository's own configuration, which can carry a token in a remote's address; and what was secret before.
    'C:/dev/Made/.git/config', 'C:/dev/Made/secrets.yml', 'C:/dev/Made/client_secret.json', 'C:/dev/Made/db.secret', 'C:/dev/Made/credentials'
  ];
  const NOT_SECRETS = [
    'C:/dev/Made/package.json', 'C:/dev/Made/src/app.ts', 'C:/dev/Made/README.md', 'C:/dev/Made/.gitignore', 'C:/dev/Made/.github/workflows/ci.yml', 'C:/dev/Made/.editorconfig',
    'C:/dev/Made/src/environment.ts', 'C:/dev/Made/src/vite-env.d.ts', 'C:/dev/Made/src/keyboard.ts', 'C:/dev/Made/docs/ssh-notes.md', 'C:/dev/Made/src/CredentialsForm.tsx', 'C:/dev/Made/src/secretary.ts',
    'C:/dev/Made/hosts.yml', `${HOME}\\Documents\\gh\\notes.md`, `${HOME}\\.claude\\settings.json`, `${HOME}\\.claude\\projects\\made-up\\a.jsonl`, `${HOME}\\.gitconfig`,
    `${HOME}\\AppData\\Roaming\\Code\\User\\settings.json`, 'C:/dev/Made/data/user data.csv', 'C:/dev/Made/.git/HEAD', 'C:/dev/Made/node_modules/made-up/index.js', 'C:', 'C:/dev'
  ];

  it('each is a secret; and what is not one, is not', () => {
    for (const path of SECRETS) expect(isCredentialPath(path), path).toBe(true);
    for (const path of NOT_SECRETS) expect(isCredentialPath(path), path).toBe(false);
    // RESTATED (review 4, 2026-12-01): this program's own map file stood in the list of what is NOT a secret. Its whole data
    // folder is a credential store now (settings with private calendar addresses, paired devices, recordings of his hands),
    // whatever a file in it is called: test/review4-paths.test.ts holds both directions.
    expect(isCredentialPath(`${HOME}\\AppData\\Roaming\\SkynetOS\\globe-atlas.json`)).toBe(true);
    // The three the reviewer opened were not secrets by NAME before: now they are, by name or by place.
    expect(isSecretName(`${HOME}\\.npmrc`)).toBe(true);
    expect(isSecretName(`${HOME}\\.claude\\.credentials.json`)).toBe(true);
    expect(isSecretName(`${HOME}\\AppData\\Roaming\\GitHub CLI\\hosts.yml`)).toBe(false);
    // Whose contents the globe never draws: every secret, and (as before) anything in `.git` or `node_modules`, which are not secrets.
    for (const path of SECRETS) expect(isSecretPath(path), path).toBe(true);
    expect(isSecretPath('C:/dev/Made/.git/HEAD')).toBe(true);
    expect(isSecretPath('C:/dev/Made/node_modules/made-up/index.js')).toBe(true);
    expect(isSecretPath('C:/dev/Made/src/app.ts')).toBe(false);
  });

  it('`open-in-editor` and `reveal` refuse a secret FOR EVERY ASKER: a hand, the mouse, a key, a sentence', async () => {
    const opened: string[] = [];
    const revealed: string[] = [];
    /** Where a made-up link really leads, and which made-up paths are folders. Everything else is a file, where it says it is. */
    const leads = new Map<string, string>([['c:/dev/made/link-to-key', 'C:\\Users\\Someone\\.ssh\\id_ed25519'], ['c:/dev/made/packag~1.jso', 'C:\\dev\\Made\\package.json'], ['c:/dev/made/short~1', 'C:\\dev\\Made\\.env']]);
    const folders = new Set<string>(['c:/users/someone/.ssh', 'c:/users/someone/.aws', 'c:/dev/made', 'c:/users/someone']);
    const deeds = createWorkbenchDeeds({
      trustedRoots: () => ['c:/dev', 'c:/users/someone'],
      look: (path) => ({ real: leads.get(normalisePath(path)) ?? path, dir: folders.has(normalisePath(path)) }),
      sessions: () => [], phase: () => null, nodes: () => [], showTab: () => true,
      openInEditor: async (path) => { opened.push(path); return { ok: true }; },
      reveal: (path) => { revealed.push(path); },
      showNode: () => ({ shown: true, centred: false }), startService: () => ({ ok: true }), typeLine: () => ({ ok: true })
    });
    const secrets = SECRETS.filter((p) => !p.includes('..') && !/^d:/i.test(p));
    for (const by of ['hand', 'mouse', 'key', 'voice'] as const) {
      for (const path of [...secrets, 'C:/dev/Made/link-to-key', `${HOME}\\.ssh`, `${HOME}\\.aws`]) {
        for (const deed of ['open-in-editor', 'reveal'] as const) {
          const answer = await deeds.perform({ deed, path }, by);
          expect(answer.ok, `${deed} ${path} by ${by}`).toBe(false);
          expect(!answer.ok && answer.error, `${deed} ${path} by ${by}`).toMatch(/IS A SECRET — IT IS NOT OPENED OR SHOWN FROM HERE, WHOEVER ASKS\. OPEN IT YOURSELF$/);
        }
      }
      // RESTATED (review 4): a secret reached by a SHORT NAME is refused as before, but no longer in the words IS A
      // SECRET. Only the disk knows what a short name stands for, so "it is a secret" and "it is not there" must be one
      // answer, or the refusal says whether a secret exists (test/review4-paths.test.ts, F12).
      for (const deed of ['open-in-editor', 'reveal'] as const) {
        const answer = await deeds.perform({ deed, path: 'C:/dev/Made/SHORT~1' }, by);
        expect(answer.ok, `${deed} SHORT~1 by ${by}`).toBe(false);
        expect(!answer.ok && answer.error, `${deed} SHORT~1 by ${by}`).toBe('SHORT~1 IS NOT ON THE DISK UNDER THAT SHORT NAME, OR IT IS A SECRET — EITHER WAY IT IS NOT OPENED OR SHOWN FROM HERE. USE ITS FULL NAME');
      }
    }
    expect(opened).toEqual([]);
    expect(revealed).toEqual([]);
    // CONTROL: what is not a secret still opens and is still shown, by a hand; a short name that leads to an ordinary file too.
    for (const path of ['C:/dev/Made/package.json', 'C:/dev/Made/PACKAG~1.JSO', 'C:/dev/Made/node_modules/made-up/index.js', `${HOME}\\.claude\\settings.json`]) {
      expect((await deeds.perform({ deed: 'open-in-editor', path }, 'hand')).ok, path).toBe(true);
      expect((await deeds.perform({ deed: 'reveal', path }, 'hand')).ok, path).toBe(true);
    }
    expect((await deeds.perform({ deed: 'reveal', path: 'C:/dev/Made' }, 'hand')).ok).toBe(true);
    expect((await deeds.perform({ deed: 'reveal', path: HOME }, 'hand')).ok).toBe(true);
    expect(opened).toHaveLength(4);
    expect(revealed).toHaveLength(6);
    // And the deeds no longer keep a narrower test of their own.
    const source = read('src/main/services/workbench-deeds.ts');
    expect(source).not.toContain('isSecretName');
    // RESTATED (review 4): the two halves of that one line are two lines now, with the disk asked BETWEEN them: the name
    // is judged first, so a secret by its name is refused in the same words whether or not it exists.
    expect(source).toContain('if (isCredentialPath(raw)) return secret;');
    expect(source).toContain('if (isCredentialPath(look.real)) return short ? shortRefusal : secret;');
  });
});

/* ══════════════════════════ F9b: one build at a time ══════════════════════════ */

describe('F9b: 200 in/out toggles of the Workbench cost one build, and never more than sixteen stats at once', () => {
  function burstRig(paths: number, statMs: number) {
    const count = { stats: 0, live: 0, peak: 0, writes: 0, sent: 0 };
    const fs: SinceFs = {
      readdir: async () => [], open: async () => { throw new Error('none'); },
      stat: async () => { count.stats++; count.live++; if (count.live > count.peak) count.peak = count.live; await new Promise((done) => setTimeout(done, statMs)); count.live--; return { size: 1, mtimeMs: 1, birthtimeMs: 1, isDirectory: () => false }; },
      readFile: async () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); },
      writeFile: async () => { count.writes++; }, rename: async () => undefined, mkdir: async () => undefined
    };
    const known = Array.from({ length: paths }, (_, i) => ({ path: `c:/dev/a/f${i}.ts` }));
    const since = createWorkbenchSince({ now: () => Date.now(), userData: 'c:/made-up-userdata', known: () => known, trustedRoots: () => ['c:/dev'], fs, budgetMs: 400, send: () => { count.sent++; return true; } });
    return { since, count };
  }

  it('the reviewer\'s burst (r9.ts): one report is built, one leaving is recorded, and the disk is never asked more than sixteen things at once', async () => {
    const { since, count } = burstRig(512, 4);
    const asked: Promise<unknown>[] = [];
    // A page toggling `inside`, 200 times, as fast as IPC delivers them.
    for (let i = 0; i < 200; i++) { asked.push(since.follow(true)); asked.push(since.follow(false)); }
    await Promise.all(asked);
    expect(since.builds()).toBe(1);
    expect(since.inside()).toBe(false);
    expect(count.peak).toBeLessThanOrEqual(STAT_WIDTH + NETWORK_WIDTH);
    expect(count.peak).toBeGreaterThan(1);
    // One build's look at the map and one leaving's: not two hundred of each.
    expect(count.stats).toBeLessThanOrEqual(2 * 512);
    // The time he left, the time of the latest leaving, and what was here then: three writes, not two hundred.
    expect(count.writes).toBeLessThanOrEqual(3);
    // He was not inside when it was ready: nothing was sent.
    expect(count.sent).toBe(0);
  }, 20_000);

  it('a burst that ends INSIDE costs the build in flight and one more, and the window is sent one report', async () => {
    const { since, count } = burstRig(64, 2);
    const asked: Promise<SinceReport | null>[] = [];
    for (let i = 0; i < 200; i++) { asked.push(since.follow(true)); asked.push(since.follow(false)); }
    asked.push(since.follow(true));
    const answers = await Promise.all(asked);
    expect(since.builds()).toBe(2);
    expect(since.inside()).toBe(true);
    expect(count.sent).toBe(1);
    expect(count.peak).toBeLessThanOrEqual(STAT_WIDTH + NETWORK_WIDTH);
    // Whoever came in last was handed the report built after the last leaving.
    expect(answers[answers.length - 1]).not.toBeNull();
    // And asking again later builds a new one: a page that reloaded has lost the one it had.
    const again = await since.follow(true);
    expect(since.builds()).toBe(3);
    expect(again).not.toBe(answers[answers.length - 1]);
    expect(count.sent).toBe(2);
  }, 20_000);

  it('a report and a leaving at the same moment share the one gate: sixteen stats at once between them, not sixteen each', async () => {
    const { since, count } = burstRig(400, 3);
    await Promise.all([since.report(), since.left(), since.report()]);
    expect(count.peak).toBeLessThanOrEqual(STAT_WIDTH);
    expect(count.peak).toBe(STAT_WIDTH);
    expect(since.builds()).toBe(1);
  }, 20_000);
});
