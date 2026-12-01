/**
 * "Since you left": the fold (packages/shared/workbench-since-build.ts). Every rule that turns facts
 * into the report the window draws, held one at a time, with facts written by hand. Pure: no disk,
 * no clock. The names are placeholders; that is allowed here and nowhere else.
 */
import { describe, expect, it } from 'vitest';
import { normalisePath } from '@shared/usage.js';
import {
  SINCE_ACTIVE_SESSIONS_MAX, SINCE_COMMAND_OPEN_MS, SINCE_LABEL_MAX, SINCE_NOTE_MAX, SINCE_QUIET_AFTER_MS, SINCE_QUIET_BEFORE_MS, SINCE_RUNNING_MS, SINCE_SLACK_MS,
  buildSince, emptySince, isGenerated, sinceNote, sinceWindow, underRoots,
  type DiskFact, type SinceBuildInput, type SinceHint, type SinceWindow, type TranscriptFacts
} from '@shared/workbench-since-build.js';
import {
  SINCE_FIRST_WINDOW_MS, SINCE_MAX_FILES, SINCE_MAX_SESSIONS, SINCE_MAX_WINDOW_MS, SINCE_VERSION,
  type SinceReport
} from '@shared/workbench-since.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const WINDOW: SinceWindow = { from: T0 - 2 * HOUR, to: T0, first: false, cut: false };
const ROOT = 'c:/work';
const REPO = 'c:/work/app';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

const facts = (over: Partial<TranscriptFacts> = {}): TranscriptFacts => ({
  session: A, subagent: false, cwd: REPO, writes: [], commands: [], turnEnds: [], lastAt: T0 - 30 * MIN, tail: 'closed', tailAt: T0 - 30 * MIN, ...over
});
const done = (path: string, at: number, created?: boolean) => ({ path, at: at - 1000, doneAt: at, ...(created ? { created: true } : {}) });
const there = (path: string, mtime: number, over: Partial<DiskFact> = {}): DiskFact => ({ path, exists: true, mtime, born: T0 - 30 * 24 * HOUR, ...over });
const absent = (path: string, over: Partial<DiskFact> = {}): DiskFact => ({ path, exists: false, ...over });

const SIGHT = { whole: true, unread: [] as number[] };

/** The fold, told exactly what the test says and nothing more: nothing seen, nothing known, nothing confirmed. */
const bare = (over: Partial<SinceBuildInput> = {}): SinceReport => buildSince({ window: WINDOW, transcripts: [], disk: [], roots: [ROOT], ...over });

/**
 * The fold with what main hands it when all is well (2026-11-30): every transcript read (`sight`), the
 * program's own writes known for the whole window (`ownKnownFrom`), and the disk asked about every file an
 * agent's ANSWERED write names and finding it there, last changed by that write. A test that says
 * otherwise of a path (a disk fact of its own) is taken at its word.
 *
 * RESTATED (review 4, 2026-11-30): main now asks the disk about each session's WORKING FOLDER too, and a
 * row carries its `cwd` only as a place the disk confirms (under a trusted root, not a credential, there).
 * So "all is well" includes that answer: each session's folder, there, a folder. test/review4-claims.test.ts
 * holds the refusals (a credential store, a folder that never was, one the disk was not asked about).
 */
const build = (over: Partial<SinceBuildInput> = {}): SinceReport => {
  const disk = [...(over.disk ?? [])];
  const have = new Set(disk.map((d) => normalisePath(d.path)));
  const landed = new Map<string, number>();
  for (const t of over.transcripts ?? []) {
    if (!t.session) continue;
    for (const w of t.writes) {
      if (!w || typeof w.path !== 'string' || !w.path || !Number.isFinite(w.at) || !Number.isFinite(w.doneAt)) continue;
      const path = normalisePath(w.path);
      landed.set(path, Math.max(landed.get(path) ?? 0, w.doneAt!));
    }
  }
  for (const [path, mtime] of landed) if (!have.has(path)) disk.push({ path, exists: true, mtime });
  for (const t of over.transcripts ?? []) {
    const cwd = t && typeof t.cwd === 'string' && t.cwd ? normalisePath(t.cwd) : '';
    if (cwd && !have.has(cwd) && !landed.has(cwd)) { have.add(cwd); disk.push({ path: cwd, exists: true, dir: true, mtime: T0 - 30 * 24 * HOUR }); }
  }
  return buildSince({ window: WINDOW, transcripts: [], roots: [ROOT], sight: SIGHT, ownKnownFrom: 0, ...over, disk });
};

/* ────────────────────────── the window ────────────────────────── */

describe('the window', () => {
  it('no earlier visit on record: the last 24 hours, and it says so', () => {
    expect(sinceWindow(null, T0)).toEqual({ from: T0 - SINCE_FIRST_WINDOW_MS, to: T0, first: true, cut: false });
  });

  it('from when he left to now', () => {
    expect(sinceWindow(T0 - 3 * HOUR, T0)).toEqual({ from: T0 - 3 * HOUR, to: T0, first: false, cut: false });
    expect(sinceWindow(T0, T0)).toEqual({ from: T0, to: T0, first: false, cut: false });
  });

  it('away longer than the most it covers: cut there, and it says so', () => {
    expect(sinceWindow(T0 - SINCE_MAX_WINDOW_MS - 1, T0)).toEqual({ from: T0 - SINCE_MAX_WINDOW_MS, to: T0, first: false, cut: true });
    expect(sinceWindow(T0 - SINCE_MAX_WINDOW_MS, T0).cut).toBe(false);
  });

  it('a time that is not one, or is after now, is no record', () => {
    for (const bad of [NaN, Infinity, -1, 0, T0 + 1]) expect(sinceWindow(bad, T0).first).toBe(true);
  });

  it('carries the window into the report as it was given', () => {
    const r = build({ window: { from: T0 - 5, to: T0, first: true, cut: false } });
    expect(r).toEqual({ v: SINCE_VERSION, from: T0 - 5, to: T0, first: true, files: [], sessions: [], totals: { files: 0, edits: 0, sessions: 0, waiting: 0, yours: 0, created: 0, missing: 0 }, truncated: false });
    expect('note' in r).toBe(false);
  });
});

/* ────────────────────────── what agents wrote ────────────────────────── */

describe('agent: a write found in a transcript', () => {
  it('one file, one session, one write', () => {
    const r = build({ transcripts: [facts({ writes: [done(`${REPO}/src/a.ts`, T0 - 40 * MIN)] })] });
    expect(r.files).toEqual([{ path: `${REPO}/src/a.ts`, who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 40 * MIN }]);
    expect(r.totals).toMatchObject({ files: 1, edits: 1, sessions: 1, yours: 0 });
  });

  it('counts every write, names every session that wrote it (newest writer first), and takes the newest time', () => {
    const r = build({
      transcripts: [
        facts({ writes: [done(`${REPO}/a.ts`, T0 - 90 * MIN), done(`${REPO}/a.ts`, T0 - 50 * MIN), done(`${REPO}/b.ts`, T0 - 80 * MIN)] }),
        facts({ session: B, writes: [done(`${REPO}/a.ts`, T0 - 20 * MIN)] })
      ]
    });
    expect(r.files).toEqual([
      { path: `${REPO}/a.ts`, who: ['agent'], sessions: [B, A], edits: 3, lastAt: T0 - 20 * MIN },
      { path: `${REPO}/b.ts`, who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 80 * MIN }
    ]);
    expect(r.totals.edits).toBe(4);
  });

  it('a subagent\'s write is its parent session\'s', () => {
    const r = build({ transcripts: [facts(), facts({ subagent: true, writes: [done(`${REPO}/sub.ts`, T0 - 10 * MIN)], lastAt: T0 - 10 * MIN })] });
    expect(r.files[0]).toMatchObject({ path: `${REPO}/sub.ts`, sessions: [A] });
    expect(r.sessions).toHaveLength(1);
    expect(r.sessions[0]).toMatchObject({ id: A, files: 1, lastAt: T0 - 10 * MIN });
  });

  it('the same file spelled two ways is one file', () => {
    const r = build({ transcripts: [facts({ writes: [done('C:\\Work\\App\\src\\A.ts', T0 - 40 * MIN), done('c:/work/app/src/a.ts', T0 - 30 * MIN)] })] });
    expect(r.files).toHaveLength(1);
    expect(r.files[0]).toMatchObject({ path: 'c:/work/app/src/a.ts', edits: 2 });
  });

  it('the window is cut on when the write LANDED: before it and after it are not counted', () => {
    const r = build({
      transcripts: [facts({
        writes: [
          done(`${REPO}/before.ts`, WINDOW.from - 1),
          done(`${REPO}/first.ts`, WINDOW.from),
          done(`${REPO}/last.ts`, WINDOW.to),
          done(`${REPO}/after.ts`, WINDOW.to + 1)
        ]
      })]
    });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/last.ts`, `${REPO}/first.ts`]);
  });

  it('a write nobody answered counts only when the disk shows the file changed after the call', () => {
    const called = T0 - 20 * MIN;
    const transcripts = [facts({ writes: [{ path: `${REPO}/a.ts`, at: called }] })];
    // Not looked at: the call alone changed nothing.
    expect(build({ transcripts }).files).toEqual([]);
    // Unchanged since before he left: it never landed (refused, or still waiting for a yes).
    expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, WINDOW.from - HOUR)] }).files).toEqual([]);
    expect(build({ transcripts, disk: [absent(`${REPO}/a.ts`)] }).files).toEqual([]);
    // Changed in the window but BEFORE the call: that change is not the call's. RESTATED 2026-11-30: it was `you`; the session
    // was at work at that very moment (its last line), so it is changed on disk while an agent was active, and nobody's.
    expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, called - 10 * MIN)] }).files).toEqual([{ path: `${REPO}/a.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: called - 10 * MIN }]);
    // Changed after the call: the agent's, at the time the disk gives. Not also his.
    const landed = build({ transcripts, disk: [there(`${REPO}/a.ts`, called + 3 * MIN)] });
    expect(landed.files).toEqual([{ path: `${REPO}/a.ts`, who: ['agent'], sessions: [A], edits: 1, lastAt: called + 3 * MIN }]);
    expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, called - SINCE_SLACK_MS)] }).files).toHaveLength(1);
  });

  it('a write is a thing the session did, even when nothing else of its transcript falls in the window', () => {
    const r = build({ transcripts: [facts({ lastAt: WINDOW.from - HOUR, tailAt: WINDOW.from - HOUR, writes: [done(`${REPO}/a.ts`, T0 - 40 * MIN)] })] });
    expect(r.sessions).toEqual([{ id: A, cwd: REPO, state: 'finished', turns: 0, files: 1, lastAt: T0 - 40 * MIN }]);
    expect(r.files[0]!.sessions).toEqual([A]);
  });

  it('facts that are not facts are passed over', () => {
    const r = build({
      transcripts: [
        facts({ writes: [{ path: '', at: T0 - MIN, doneAt: T0 - MIN }, { path: `${REPO}/a.ts`, at: NaN, doneAt: T0 - MIN }, done(`${REPO}/ok.ts`, T0 - MIN)] }),
        facts({ session: '' , writes: [done(`${REPO}/nobody.ts`, T0 - MIN)] })
      ]
    });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/ok.ts`]);
  });
});

/* ────────────────────────── what the disk shows ────────────────────────── */

/*
 * RESTATED 2026-11-30 (review 3, F4). This block, and the one after it, asserted the old rule: a change
 * on disk "no agent write explains" was `you`, and an agent was looked for only in the folder it worked
 * in and only while a shell command of its own was running. A review showed `you` given to a change by a
 * background command, by a tool no rule reads, by a session whose transcript was not read, and by this
 * program itself. Who made a change on disk cannot be known from outside: `you` is now said only when NO
 * session ANYWHERE was active from ten minutes before it to one minute after, everything could be seen,
 * and it is known the program did not write it. Each test below that used to say otherwise says so.
 */
describe('you: changed on disk, and no agent was active', () => {
  it('a file on the map that changed in the window, with no session at work, everything read, and the program\'s own writes known', () => {
    const r = build({ disk: [there(`${REPO}/notes.md`, T0 - 15 * MIN), there(`${REPO}/untouched.md`, WINDOW.from - HOUR)] });
    expect(r.files).toEqual([{ path: `${REPO}/notes.md`, who: ['you'], sessions: [], edits: 1, lastAt: T0 - 15 * MIN }]);
    expect(r.totals).toMatchObject({ files: 1, edits: 1, yours: 1, sessions: 0 });
    expect(r.note).toBeUndefined();
  });

  it('NOT KNOWN is not "nobody": with nothing said of what could be seen, or of what the program wrote, nothing is called his', () => {
    const disk = [there(`${REPO}/notes.md`, T0 - 15 * MIN)];
    // The fold alone, told nothing: it fails closed. (It was `you` before: the reviewer's cases iii and iv.)
    expect(bare({ disk }).files).toEqual([]);
    expect(bare({ disk }).note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: TRANSCRIPTS UNREAD');
    expect(bare({ disk }).totals).toMatchObject({ files: 0, yours: 0 });
    // Everything read, but nothing known of the program's own writes.
    expect(bare({ disk, sight: SIGHT }).note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: BEFORE THIS RUN');
    // Known only from after the change: it may have been the program's own.
    expect(bare({ disk, sight: SIGHT, ownKnownFrom: T0 - 15 * MIN + 1 }).files).toEqual([]);
    expect(bare({ disk, sight: SIGHT, ownKnownFrom: T0 - 15 * MIN }).files[0]!.who).toEqual(['you']);
  });

  it('only inside the window, and only once its minute has passed: a change too new to say is left out and counted', () => {
    const r = build({ disk: [there(`${REPO}/at-from.md`, WINDOW.from), there(`${REPO}/just-after.md`, WINDOW.from + 1), there(`${REPO}/settled.md`, WINDOW.to - SINCE_QUIET_AFTER_MS), there(`${REPO}/fresh.md`, WINDOW.to - SINCE_QUIET_AFTER_MS + 1), there(`${REPO}/at-to.md`, WINDOW.to), there(`${REPO}/future.md`, WINDOW.to + 1), there(`${REPO}/no-time.md`, NaN)] });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/settled.md`, `${REPO}/just-after.md`]);
    // A line that explains them may not be written yet.
    expect(r.note).toBe('PARTIAL: 2 CHANGES ON DISK LEFT OUT, WHOSE NOT KNOWN: TOO NEW');
  });

  it('a folder\'s own time says only that something inside it came or went: not a change of his', () => {
    expect(build({ disk: [there(`${REPO}/src`, T0 - MIN, { dir: true })] }).files).toEqual([]);
  });

  it('generated folders are left out: what the atlas calls build output, and .git', () => {
    const generated = [
      `${REPO}/node_modules/x/index.js`, `${REPO}/dist/main.js`, `${REPO}/out/main/index.js`, `${REPO}/build/a.o`, `${REPO}/release/win-unpacked/app.exe`,
      `${REPO}/.vite/deps/a.js`, `${REPO}/coverage/lcov.info`, `${REPO}/tools/__pycache__/a.pyc`, `${REPO}/.git/index`, `${REPO}/.git/refs/heads/main`, `${REPO}/sub/.git/HEAD`
    ];
    const kept = [`${REPO}/docs/build-notes.md`, `${REPO}/src/dist.ts`, `${REPO}/.gitignore`, `${REPO}/.github/workflows/ci.yml`, `${REPO}/outline.md`];
    for (const p of generated) expect(isGenerated(p), p).toBe(true);
    for (const p of kept) expect(isGenerated(p), p).toBe(false);
    const r = build({ disk: [...generated, ...kept].map((p) => there(p, T0 - MIN)) });
    expect(r.files.map((f) => f.path).sort()).toEqual([...kept].sort());
    expect(r.note).toBeUndefined();
  });

  it('but what an AGENT wrote in a generated folder is still what the agent wrote', () => {
    const r = build({ transcripts: [facts({ writes: [done(`${REPO}/dist/patched.js`, T0 - 40 * MIN)] })], disk: [there(`${REPO}/dist/patched.js`, T0 - 5 * MIN)] });
    // And a later change there is never laid at his door.
    expect(r.files).toEqual([{ path: `${REPO}/dist/patched.js`, who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 5 * MIN }]);
  });

  it('agent and you: it changed again long after the agent\'s last write, with everyone quiet', () => {
    const wrote = T0 - 60 * MIN;
    const transcripts = [facts({ writes: [done(`${REPO}/a.ts`, wrote)] })];
    const both = build({ transcripts, disk: [there(`${REPO}/a.ts`, wrote + 20 * MIN)] });
    expect(both.files).toEqual([{ path: `${REPO}/a.ts`, who: ['agent', 'you'], sessions: [A], edits: 2, lastAt: wrote + 20 * MIN }]);
    expect(both.totals).toMatchObject({ files: 1, edits: 2, yours: 1 });
    // The write itself is why the file's time moved: within the slack of two clocks it is the same moment.
    for (const mtime of [wrote - 500, wrote, wrote + SINCE_SLACK_MS]) {
      expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, mtime)] }).files[0]).toMatchObject({ who: ['agent'], edits: 1, lastAt: wrote });
    }
    // RESTATED: a moment after the write the session that wrote it was plainly still at work. It was `['agent', 'you']`.
    expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, wrote + SINCE_SLACK_MS + 1)] }).files[0]!.who).toEqual(['agent', 'command']);
    // Ten minutes after its last sign of life is the last moment that is not his; a millisecond more, and with nobody else about, it is.
    expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, wrote + SINCE_QUIET_BEFORE_MS)] }).files[0]!.who).toEqual(['agent', 'command']);
    expect(build({ transcripts, disk: [there(`${REPO}/a.ts`, wrote + SINCE_QUIET_BEFORE_MS + 1)] }).files[0]!.who).toEqual(['agent', 'you']);
    // And when it cannot be said (nothing known of what could be seen), nothing more is claimed than that an agent wrote it.
    expect(bare({ transcripts, disk: [there(`${REPO}/a.ts`, wrote + 20 * MIN)] }).files).toEqual([{ path: `${REPO}/a.ts`, who: ['agent'], sessions: [A], edits: 1, lastAt: wrote + 20 * MIN }]);
  });

  it('the program\'s OWN write is nobody else\'s: left out and counted, never his (the reviewer\'s case iv)', () => {
    const r = build({
      disk: [
        there('c:/work/skynetos/board/root.board.json', T0 - 55 * MIN, { ours: true }), there('c:/work/skynetos/schedule/calendar.json', T0 - 51 * MIN, { ours: true }),
        absent('c:/work/skynetos/codex/mailbox/to-hands/note.md', { was: 'here', ours: true }), there(`${REPO}/by-hand.ts`, T0 - 50 * MIN)
      ]
    });
    expect(r.files).toEqual([{ path: `${REPO}/by-hand.ts`, who: ['you'], sessions: [], edits: 1, lastAt: T0 - 50 * MIN }]);
    expect(r.note).toBe("3 WRITES OF SKYNETOS'S OWN LEFT OUT");
    // An agent's file the program wrote after it: the agent's, and nothing more.
    const again = build({ transcripts: [facts({ lastAt: T0 - 100 * MIN, tailAt: T0 - 100 * MIN, writes: [done(`${REPO}/a.ts`, T0 - 100 * MIN)] })], disk: [there(`${REPO}/a.ts`, T0 - 40 * MIN, { ours: true })] });
    expect(again.files).toEqual([{ path: `${REPO}/a.ts`, who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 40 * MIN }]);
  });
});

describe('command: changed on disk while an agent was active; whose hand is not known', () => {
  const ran = { from: T0 - 50 * MIN, to: T0 - 45 * MIN };
  /** A session that did nothing but run that command: quiet from long before it to long after. */
  const quiet = (over: Partial<TranscriptFacts> = {}): TranscriptFacts => facts({ lastAt: ran.to, tailAt: ran.to, commands: [ran], ...over });

  it('a file no write names, changed while a session ran a command: LISTED as `command`, with the sessions that were active, and under nobody\'s name', () => {
    const r = build({ transcripts: [quiet()], disk: [there(`${REPO}/formatted.ts`, T0 - 47 * MIN), there(`${REPO}/by-hand.ts`, T0 - 20 * MIN)] });
    expect(r.files).toEqual([
      { path: `${REPO}/by-hand.ts`, who: ['you'], sessions: [], edits: 1, lastAt: T0 - 20 * MIN },
      { path: `${REPO}/formatted.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 47 * MIN }
    ]);
    expect(r.note).toBeUndefined();
    expect(r.totals).toMatchObject({ files: 2, edits: 2, yours: 1 });
    // The session that ran the command wrote no file: its row does not claim one.
    expect(r.sessions.find((x) => x.id === A)!.files).toBe(0);
  });

  it('a file that was not there when he left and appeared while an agent was active is `command` and created', () => {
    const r = build({ transcripts: [quiet()], disk: [there(`${REPO}/generated.ts`, T0 - 47 * MIN, { was: 'gone', born: T0 - 47 * MIN })] });
    expect(r.files).toEqual([{ path: `${REPO}/generated.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 47 * MIN, created: true }]);
    expect(r.totals).toMatchObject({ yours: 0, created: 1 });
  });

  // RESTATED: the stretch was the command's own span and two seconds either side. It is ten minutes after and one before.
  it('quiet means from ten minutes before the change to one minute after it, to the millisecond', () => {
    const at = (mtime: number): string[] => build({ transcripts: [quiet()], disk: [there(`${REPO}/x.ts`, mtime)] }).files.flatMap((f) => f.who);
    expect(at(ran.from - SINCE_QUIET_AFTER_MS)).toEqual(['command']);
    expect(at(ran.from - SINCE_QUIET_AFTER_MS - 1)).toEqual(['you']);
    expect(at(ran.to + SINCE_QUIET_BEFORE_MS)).toEqual(['command']);
    expect(at(ran.to + SINCE_QUIET_BEFORE_MS + 1)).toEqual(['you']);
  });

  // RESTATED, and this is the heart of it: the old test read "a session working somewhere else does not take his
  // change away" and expected `you`. `echo >> C:/dev/B/x` and `git -C` write in another repo: ANY session counts.
  it('a session working SOMEWHERE ELSE was still an agent at work: the change is not called his', () => {
    const r = build({ transcripts: [quiet({ cwd: 'c:/work/other' })], disk: [there(`${REPO}/mine.ts`, T0 - 47 * MIN)] });
    expect(r.files).toEqual([{ path: `${REPO}/mine.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 47 * MIN }]);
    expect(r.totals.yours).toBe(0);
    // A session outside every trusted root, too: its folder is never shown, and it was still at work.
    expect(build({ transcripts: [quiet({ cwd: 'd:/elsewhere' })], disk: [there(`${REPO}/mine.ts`, T0 - 47 * MIN)] }).files[0]!.who).toEqual(['command']);
  });

  it('ANY sign of a session at work counts, not only a shell command: a line, a write, a turn\'s end', () => {
    const who = (over: Partial<TranscriptFacts>): string[] => build({ transcripts: [facts({ lastAt: 0, tailAt: 0, tail: 'none', ...over })], disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN)] }).files.find((f) => f.path === `${REPO}/x.ts`)!.who;
    // Nothing dated at all: nobody was seen.
    expect(who({})).toEqual(['you']);
    expect(who({ active: [{ from: T0 - 49 * MIN }] })).toEqual(['command']);
    expect(who({ active: [{ from: T0 - 90 * MIN, to: T0 - 52 * MIN }] })).toEqual(['command']);
    expect(who({ active: [{ from: T0 - 90 * MIN, to: T0 - 58 * MIN }] })).toEqual(['you']);
    expect(who({ lastAt: T0 - 50 * MIN })).toEqual(['command']);
    expect(who({ tailAt: T0 - 46.5 * MIN })).toEqual(['command']);
    expect(who({ turnEnds: [T0 - 55 * MIN] })).toEqual(['command']);
    expect(who({ writes: [done('c:/work/other/b.ts', T0 - 48 * MIN)] })).toEqual(['command']);
    // A tool of an outside server that the reader could not read as a write (the reviewer's case ii): the line that called it is a sign of work.
    expect(who({ active: [{ from: T0 - 47 * MIN - 500 }], tail: 'model' })).toEqual(['command']);
  });

  it('what main itself witnessed (a hook, the live feed) counts too, with no session to name', () => {
    const r = build({ disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN)], witnessed: [{ from: T0 - 52 * MIN, to: T0 - 51 * MIN }] });
    expect(r.files).toEqual([{ path: `${REPO}/x.ts`, who: ['command'], sessions: [], edits: 1, lastAt: T0 - 47 * MIN }]);
    expect(build({ disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN)], witnessed: [{ from: T0 - 80 * MIN }] }).files[0]!.who).toEqual(['you']);
  });

  it('names the sessions that were active: those working above the file first, a few and no more', () => {
    const transcripts = [
      ...Array.from({ length: SINCE_ACTIVE_SESSIONS_MAX + 4 }, (_, i) => quiet({ session: `far-${String(i).padStart(2, '0')}`, cwd: 'c:/work/other' })),
      quiet({ session: 'near-b', cwd: REPO }), quiet({ session: 'near-a', cwd: 'c:/work' })
    ];
    const r = build({ transcripts, disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN)] });
    expect(r.files[0]!.sessions).toHaveLength(SINCE_ACTIVE_SESSIONS_MAX);
    expect(r.files[0]!.sessions.slice(0, 3)).toEqual(['near-a', 'near-b', 'far-00']);
  });

  it('a file the agent wrote, changed again while a session was at work: the agent\'s and `command`, never his, wherever it lies', () => {
    const scratch = 'c:/work/tmp/scratch.py';
    const transcripts = [quiet({ writes: [done(scratch, T0 - 55 * MIN)] })];
    const r = build({ transcripts, disk: [there(scratch, T0 - 46 * MIN)] });
    // The newest change is the disk's, whoever made it; it is said as a change while an agent was active, and is not put under his name.
    expect(r.files).toEqual([{ path: scratch, who: ['agent', 'command'], sessions: [A], edits: 2, lastAt: T0 - 46 * MIN }]);
    expect(r.totals.yours).toBe(0);
    expect(r.note).toBeUndefined();
    // Long after everyone went quiet, it is changed on disk with no agent active.
    expect(build({ transcripts, disk: [there(scratch, T0 - 30 * MIN)] }).files[0]!.who).toEqual(['agent', 'you']);
    // RESTATED: ANOTHER session's command, working elsewhere, used to "explain nothing" (`['agent', 'you']`). It is an agent at work.
    const other = build({ transcripts: [facts({ lastAt: T0 - 55 * MIN, tailAt: T0 - 55 * MIN, writes: [done(scratch, T0 - 55 * MIN)] }), quiet({ session: B, cwd: 'c:/work/other', commands: [{ from: T0 - 40 * MIN, to: T0 - 39 * MIN }], lastAt: T0 - 39 * MIN, tailAt: T0 - 39 * MIN })], disk: [there(scratch, T0 - 38 * MIN)] });
    expect(other.files[0]).toMatchObject({ who: ['agent', 'command'], sessions: [A, B] });
  });

  it('a subagent\'s activity counts for its session', () => {
    const r = build({ transcripts: [facts({ lastAt: T0 - 100 * MIN, tailAt: T0 - 100 * MIN }), facts({ subagent: true, lastAt: ran.to, tailAt: ran.to, commands: [ran] })], disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN)] });
    expect(r.files).toEqual([{ path: `${REPO}/x.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 47 * MIN }]);
  });

  it('a command nobody answered is taken to run ten minutes at most, and never past now', () => {
    const open = (from: number, mtime: number): string[] => build({ transcripts: [facts({ lastAt: from, tailAt: from, tail: 'tool', commands: [{ from }] })], disk: [there(`${REPO}/x.ts`, mtime)] }).files.flatMap((f) => f.who);
    // Ten minutes it may have run, and ten more that a change is not his after the last sign of it.
    expect(open(T0 - 60 * MIN, T0 - 60 * MIN + SINCE_COMMAND_OPEN_MS + SINCE_QUIET_BEFORE_MS)).toEqual(['command']);
    expect(open(T0 - 60 * MIN, T0 - 60 * MIN + SINCE_COMMAND_OPEN_MS + SINCE_QUIET_BEFORE_MS + 1)).toEqual(['you']);
    expect(open(T0 - 3 * MIN, T0 - MIN)).toEqual(['command']);
  });

  it('overlapping and unordered spans are one stretch', () => {
    const commands = [{ from: T0 - 70 * MIN, to: T0 - 60 * MIN }, { from: T0 - 90 * MIN, to: T0 - 80 * MIN }, { from: T0 - 85 * MIN, to: T0 - 68 * MIN }, { from: NaN, to: T0 }, { from: T0 - 10 * MIN, to: T0 - 11 * MIN }];
    const who = (mtime: number): string => build({ transcripts: [facts({ lastAt: 0, tailAt: 0, commands })], disk: [there(`${REPO}/x.ts`, mtime)] }).files[0]!.who[0]!;
    expect([T0 - 89 * MIN, T0 - 75 * MIN, T0 - 61 * MIN, T0 - 50 * MIN + 1].map(who)).toEqual(['command', 'command', 'command', 'you']);
    expect([T0 - 92 * MIN, T0 - 45 * MIN, T0 - 15 * MIN].map(who)).toEqual(['you', 'you', 'you']);
  });
});

describe('no claim: where it cannot be said, nothing is', () => {
  const change = there(`${REPO}/x.ts`, T0 - 47 * MIN);

  it('a command sent to the BACKGROUND with no end on record may have changed it (the reviewer\'s case i): left out, counted, and the note says PARTIAL', () => {
    // `npm install` in the background: the tool answered at once, the lockfile changed three minutes later... and then, forty minutes later, again.
    const bg = facts({ lastAt: T0 - 100 * MIN, tailAt: T0 - 100 * MIN, commands: [{ from: T0 - 100 * MIN, to: T0 - 100 * MIN + 1000 }], maybe: [{ from: T0 - 100 * MIN }] });
    const r = build({ transcripts: [bg], disk: [there(`${REPO}/package-lock.json`, T0 - 97 * MIN), there(`${REPO}/later.ts`, T0 - 60 * MIN), there(`${REPO}/before.ts`, T0 - 115 * MIN)] });
    expect(r.files).toEqual([
      // Three minutes after the session's last line: an agent was plainly at work.
      { path: `${REPO}/package-lock.json`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 97 * MIN },
      // Before the command was ever started: no agent active.
      { path: `${REPO}/before.ts`, who: ['you'], sessions: [], edits: 1, lastAt: T0 - 115 * MIN }
    ]);
    // Forty minutes on, nobody was SEEN at work, and the command may still have been running: neither word is true.
    expect(r.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: A BACKGROUND COMMAND');
    expect(r.totals).toMatchObject({ files: 2, yours: 1 });
    // Its end on record: it is a stretch of work like any other, and after it the quiet is known.
    const ended = facts({ lastAt: T0 - 100 * MIN, tailAt: T0 - 100 * MIN, active: [{ from: T0 - 100 * MIN, to: T0 - 90 * MIN }] });
    expect(build({ transcripts: [ended], disk: [there(`${REPO}/later.ts`, T0 - 60 * MIN), there(`${REPO}/during.ts`, T0 - 81 * MIN)] }).files.map((f) => f.who)).toEqual([['you'], ['command']]);
  });

  it('a transcript that was not read to its end (the reviewer\'s case iii): what its session did is not known, up to ten minutes after it was last written', () => {
    const sight = (unread: number[], whole = true) => ({ whole, unread });
    // Last written before the change's ten minutes began: it cannot hold a sign of work in them.
    expect(build({ disk: [change], sight: sight([T0 - 57 * MIN - 1]) }).files[0]!.who).toEqual(['you']);
    for (const unread of [[T0 - 57 * MIN], [T0 - 47 * MIN], [T0 - 5 * MIN], [T0 - 3 * HOUR, T0]]) {
      const r = build({ disk: [change], sight: sight(unread), notes: ['1 TRANSCRIPT NOT READ IN TIME'] });
      expect(r.files, String(unread)).toEqual([]);
      expect(r.note).toBe('1 TRANSCRIPT NOT READ IN TIME; PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: TRANSCRIPTS UNREAD');
      expect(r.totals.yours).toBe(0);
    }
    // A folder of transcripts that could not be listed: sessions may exist that nobody saw, at any time.
    expect(build({ disk: [change], sight: sight([], false) }).files).toEqual([]);
    // What WAS seen is still said: a session at work is a session at work, however much else was missed.
    const seen = build({ transcripts: [facts({ lastAt: T0 - 50 * MIN, tailAt: T0 - 50 * MIN })], disk: [change], sight: sight([T0], false) });
    expect(seen.files).toEqual([{ path: `${REPO}/x.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 47 * MIN }]);
    expect(seen.note).toBeUndefined();
  });

  it('several reasons are one clause, in a fixed order, and the count is of files', () => {
    const r = build({
      transcripts: [facts({ lastAt: T0 - 115 * MIN, tailAt: T0 - 115 * MIN, maybe: [{ from: T0 - 30 * MIN, to: T0 - 25 * MIN }] })],
      disk: [there(`${REPO}/a.ts`, T0 - 28 * MIN), there(`${REPO}/b.ts`, T0 - 10 * 1000), absent(`${REPO}/c.ts`, { was: 'here' }), there(`${REPO}/d.ts`, T0 - 80 * MIN)],
      sight: { whole: true, unread: [T0 - 85 * MIN] }
    });
    expect(r.files).toEqual([{ path: `${REPO}/c.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0, missing: true }]);
    expect(r.note).toBe('PARTIAL: 3 CHANGES ON DISK LEFT OUT, WHOSE NOT KNOWN: TRANSCRIPTS UNREAD, A BACKGROUND COMMAND, TOO NEW');
  });
});

/* ────────────────────────── created and missing ────────────────────────── */

describe('created: it did not exist when he left', () => {
  const path = `${REPO}/new.ts`;
  const wrote = T0 - 40 * MIN;
  const created = [facts({ writes: [done(path, wrote, true), done(path, wrote + MIN)] })];

  it('Claude Code said the first write in the window created it', () => {
    expect(build({ transcripts: created }).files[0]).toMatchObject({ path, created: true });
    expect(build({ transcripts: created, disk: [there(path, wrote + MIN, { born: wrote })] }).files[0]!.created).toBe(true);
    expect(build({ transcripts: created }).totals.created).toBe(1);
  });

  it('not when the first write in the window was to a file that was there', () => {
    const r = build({ transcripts: [facts({ writes: [done(path, wrote), done(path, wrote + MIN, true)] })] });
    expect(r.files[0]!.created).toBeUndefined();
    expect(r.totals.created).toBe(0);
  });

  it('not when the record taken as he left has it as present: it was deleted and written again', () => {
    expect(build({ transcripts: created, disk: [there(path, wrote + MIN, { born: wrote, was: 'here' })] }).files[0]!.created).toBeUndefined();
  });

  it('not when the file on disk was born before he left', () => {
    expect(build({ transcripts: created, disk: [there(path, wrote + MIN, { born: WINDOW.from - HOUR })] }).files[0]!.created).toBeUndefined();
  });

  it('a file of his: only when the record has it as absent and it is there now', () => {
    expect(build({ disk: [there(`${REPO}/a.md`, T0 - MIN, { was: 'gone', born: T0 - MIN })] }).files[0]).toMatchObject({ who: ['you'], created: true });
    // A new birth time alone proves nothing: an editor that saves beside and renames makes one every time.
    expect(build({ disk: [there(`${REPO}/a.md`, T0 - MIN, { born: T0 - MIN })] }).files[0]!.created).toBeUndefined();
    expect(build({ disk: [there(`${REPO}/a.md`, T0 - MIN, { was: 'here', born: T0 - MIN })] }).files[0]!.created).toBeUndefined();
  });
});

describe('missing: it was here when he left and does not resolve now', () => {
  // RESTATED: a file that went was `you`. WHEN it went is not known, so the minute after it cannot be shown to have
  // passed and it is never called his; with an agent active at any time since he left, it is `command`.
  it('a file on the map that went while an agent was active at some time since: listed as `command`, never hidden, seen gone now', () => {
    const r = build({ transcripts: [facts()], disk: [absent(`${REPO}/gone.ts`, { was: 'here' })] });
    expect(r.files).toEqual([{ path: `${REPO}/gone.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0, missing: true }]);
    expect(r.totals).toMatchObject({ files: 1, missing: 1, yours: 0 });
  });

  it('and with nobody seen at work it is left out and counted: it is never called his', () => {
    const r = build({ disk: [absent(`${REPO}/gone.ts`, { was: 'here' })] });
    expect(r.files).toEqual([]);
    expect(r.note).toBe('PARTIAL: 1 CHANGE ON DISK LEFT OUT, WHOSE NOT KNOWN: GONE');
    expect(r.totals).toMatchObject({ files: 0, missing: 0, yours: 0 });
  });

  it('without the record nothing is claimed: it may never have been there', () => {
    expect(build({ disk: [absent(`${REPO}/gone.ts`)] }).files).toEqual([]);
    expect(build({ disk: [absent(`${REPO}/gone.ts`, { was: 'gone' })] }).files).toEqual([]);
    expect(build({ disk: [absent(`${REPO}/gone.ts`)] }).note).toBeUndefined();
  });

  it('a file an agent wrote and that is gone now', () => {
    const transcripts = [facts({ writes: [done(`${REPO}/a.ts`, T0 - 40 * MIN)] })];
    expect(build({ transcripts, disk: [absent(`${REPO}/a.ts`, { was: 'here' })] }).files[0]).toEqual({ path: `${REPO}/a.ts`, who: ['agent'], sessions: [A], edits: 1, lastAt: T0 - 40 * MIN, missing: true });
  });

  it('a generated file that went is not his either', () => {
    expect(build({ disk: [absent(`${REPO}/dist/main.js`, { was: 'here' })] }).files).toEqual([]);
  });
});

/* ────────────────────────── a place is a path the disk confirms ────────────────────────── */

describe('a place is a path the disk confirms (review 3, F5)', () => {
  it('a path an agent\'s tool call named is listed only when the disk was asked and it is there, or it is gone and was on record', () => {
    const transcripts = [facts({ writes: [done(`${REPO}/real.ts`, T0 - 40 * MIN), done(`${REPO}/never-asked.ts`, T0 - 39 * MIN), done(`${REPO}/made-and-removed.ts`, T0 - 38 * MIN, true), done(`${REPO}/was-here.ts`, T0 - 37 * MIN)] })];
    const r = bare({ transcripts, sight: SIGHT, ownKnownFrom: 0, disk: [there(`${REPO}/real.ts`, T0 - 40 * MIN), absent(`${REPO}/made-and-removed.ts`), absent(`${REPO}/was-here.ts`, { was: 'here' })] });
    expect(r.files.map((f) => [f.path, f.missing === true])).toEqual([[`${REPO}/was-here.ts`, true], [`${REPO}/real.ts`, false]]);
    expect(r.note).toBe('2 AGENT FILES NOT ON DISK NOW LEFT OUT');
    // The session did the work all the same: its row counts what is listed.
    expect(r.sessions[0]!.files).toBe(2);
    expect(JSON.stringify(r)).not.toMatch(/never-asked|made-and-removed/);
  });

  // RESTATED: this read "a secret is counted and named like any other file". A credential is counted and never named.
  it('a secret by what it is, is counted and never named: an agent\'s write, his own change, one that went', () => {
    const r = build({
      transcripts: [facts({ writes: [done(`${REPO}/.env`, T0 - 40 * MIN, true), done('c:/work/home/.claude/.credentials.json', T0 - 39 * MIN), done(`${REPO}/src/ok.ts`, T0 - 38 * MIN)] })],
      disk: [there(`${REPO}/keys/id_rsa`, T0 - 90 * MIN), absent('c:/work/home/.ssh/known_hosts', { was: 'here' }), there('c:/work/home/.npmrc', T0 - 91 * MIN)]
    });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/src/ok.ts`]);
    expect(r.note).toBe('5 SECRETS LEFT OUT');
    expect(JSON.stringify(r)).not.toMatch(/\.env|credentials|id_rsa|known_hosts|npmrc/);
  });
});

/* ────────────────────────── the trusted roots ────────────────────────── */

describe('nothing about a path outside the trusted roots', () => {
  it('under a root, or the root itself; a neighbour whose name begins the same is not', () => {
    expect(underRoots('c:/work/app/a.ts', ['c:/work'])).toBe(true);
    expect(underRoots('c:/work', ['c:/work'])).toBe(true);
    expect(underRoots('c:/workshop/a.ts', ['c:/work'])).toBe(false);
    expect(underRoots('c:/work/a.ts', [])).toBe(false);
    expect(underRoots('c:/work/a.ts', [''])).toBe(false);
  });

  it('a write outside is dropped, and the note says how many FILES', () => {
    const r = build({
      transcripts: [facts({ writes: [done('c:/windows/system32/drivers/etc/hosts', T0 - 40 * MIN), done('c:/windows/system32/drivers/etc/hosts', T0 - 39 * MIN), done('d:/elsewhere/x.ts', T0 - 38 * MIN), done(`${REPO}/in.ts`, T0 - 37 * MIN)] })]
    });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/in.ts`]);
    expect(r.note).toBe('2 AGENT FILES OUTSIDE TRUSTED ROOTS LEFT OUT');
    expect(r.sessions[0]!.files).toBe(1);
    expect(JSON.stringify(r)).not.toMatch(/system32|elsewhere/);
  });

  it('a write outside the window is not counted as left out: it was never going to be in', () => {
    expect(build({ transcripts: [facts({ writes: [done('d:/elsewhere/x.ts', WINDOW.from - MIN)] })] }).note).toBeUndefined();
  });

  it('a disk fact outside is not looked at', () => {
    expect(build({ disk: [there('d:/elsewhere/x.md', T0 - MIN), absent('d:/elsewhere/y.md', { was: 'here' })] }).files).toEqual([]);
  });

  it('a session working outside keeps its place and loses its folder', () => {
    const r = build({ transcripts: [facts({ cwd: 'd:/elsewhere/proj', writes: [done(`${REPO}/a.ts`, T0 - 40 * MIN)] })] });
    expect(r.sessions[0]).toEqual({ id: A, state: 'finished', turns: 0, files: 1, lastAt: T0 - 30 * MIN });
    expect(build({ transcripts: [facts()] }).sessions[0]!.cwd).toBe(REPO);
  });

  it('with no roots at all, nothing is said about any path', () => {
    const r = build({ roots: [], transcripts: [facts({ writes: [done(`${REPO}/a.ts`, T0 - 40 * MIN)] })], disk: [there(`${REPO}/b.md`, T0 - MIN)] });
    expect(r.files).toEqual([]);
    expect(r.sessions[0]!.cwd).toBeUndefined();
    expect(r.note).toBe('1 AGENT FILE OUTSIDE TRUSTED ROOTS LEFT OUT');
  });
});

describe('scratch folders, when main names any', () => {
  it('what agents write there is left out and counted; nothing there is his', () => {
    const input = {
      transcripts: [facts({ writes: [done('c:/work/tmp/s1/probe.mjs', T0 - 40 * MIN), done('c:/work/tmp/s1/probe.mjs', T0 - 39 * MIN), done('c:/work/tmp/s2/x.py', T0 - 38 * MIN), done(`${REPO}/a.ts`, T0 - 37 * MIN)] })],
      disk: [there('c:/work/tmp/s3/left.txt', T0 - MIN)]
    };
    const r = build({ ...input, scratch: ['C:\\Work\\Tmp'] });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/a.ts`]);
    expect(r.note).toBe('2 SCRATCH FILES LEFT OUT');
    expect(r.sessions[0]!.files).toBe(1);
    // By default nothing is left out unasked.
    expect(build(input).files).toHaveLength(4);
  });
});

/* ────────────────────────── order, caps and totals ────────────────────────── */

describe('order, caps, totals', () => {
  it('files newest first; the same moment, by path', () => {
    const r = build({ disk: [there(`${REPO}/b.md`, T0 - 5 * MIN), there(`${REPO}/c.md`, T0 - MIN), there(`${REPO}/a.md`, T0 - 5 * MIN)] });
    expect(r.files.map((f) => f.path)).toEqual([`${REPO}/c.md`, `${REPO}/a.md`, `${REPO}/b.md`]);
  });

  it('lists at most 256 files, counts all of them, and says it was cut', () => {
    const n = SINCE_MAX_FILES + 44;
    const writes = Array.from({ length: n }, (_, i) => done(`${REPO}/gen/f${i}.ts`, T0 - 100 * MIN + i * 1000, i % 3 === 0));
    const disk = [there(`${REPO}/mine.md`, T0 - 110 * MIN), absent(`${REPO}/went.md`, { was: 'here' })];
    const r = build({ transcripts: [facts({ writes: [...writes, ...writes] })], disk });
    expect(r.files).toHaveLength(SINCE_MAX_FILES);
    expect(r.truncated).toBe(true);
    // RESTATED 2026-11-30: `yours` was 2. The file that went did so at a time nobody knows, while an agent was at work: it is `command`.
    expect(r.totals).toEqual({ files: n + 2, edits: 2 * n + 2, sessions: 1, waiting: 0, yours: 1, created: Math.ceil(n / 3), missing: 1 });
    // The newest are the ones kept: the file that went is seen gone now, then the newest writes.
    expect(r.files[0]!.path).toBe(`${REPO}/went.md`);
    expect(r.files[1]!.path).toBe(`${REPO}/gen/f${n - 1}.ts`);
    expect(r.files.some((f) => f.path === `${REPO}/mine.md`)).toBe(false);
    // The session's own count is not capped either.
    expect(r.sessions[0]!.files).toBe(n);
  });

  it('exactly at a cap nothing was cut', () => {
    const writes = Array.from({ length: SINCE_MAX_FILES }, (_, i) => done(`${REPO}/f${i}.ts`, T0 - 100 * MIN + i));
    const r = build({ transcripts: [facts({ writes })] });
    expect(r.files).toHaveLength(SINCE_MAX_FILES);
    expect(r.truncated).toBe(false);
  });

  it('lists at most 32 sessions, waiting first, then newest first; counts all', () => {
    const n = SINCE_MAX_SESSIONS + 8;
    const id = (i: number): string => `s${String(i).padStart(3, '0')}`;
    const transcripts = Array.from({ length: n }, (_, i) => facts({ session: id(i), lastAt: T0 - 100 * MIN + i * 1000, tailAt: T0 - 100 * MIN + i * 1000 }));
    const hint = (session: string): SinceHint | undefined => (session === id(0) || session === id(3) ? { state: 'waiting' } : undefined);
    const r = build({ transcripts, hint });
    expect(r.sessions).toHaveLength(SINCE_MAX_SESSIONS);
    expect(r.totals).toMatchObject({ sessions: n, waiting: 2 });
    expect(r.truncated).toBe(true);
    // The two oldest are waiting, and lead; then the newest.
    expect(r.sessions.slice(0, 4).map((s) => s.id)).toEqual([id(3), id(0), id(n - 1), id(n - 2)]);
    expect(r.sessions.slice(0, 3).map((s) => s.state)).toEqual(['waiting', 'waiting', 'finished']);
  });

  it('the longest window was cut: truncated, with nothing else over a cap', () => {
    expect(build({ window: { ...WINDOW, cut: true } }).truncated).toBe(true);
  });
});

/* ────────────────────────── sessions ────────────────────────── */

describe('sessions', () => {
  it('only those that did something in the window', () => {
    const r = build({ transcripts: [facts({ lastAt: WINDOW.from - 1, tailAt: WINDOW.from - 1 }), facts({ session: B, lastAt: WINDOW.from, tailAt: WINDOW.from })] });
    expect(r.sessions.map((s) => s.id)).toEqual([B]);
  });

  it('turns it completed in the window, its own and not its subagents\'; distinct files it wrote', () => {
    const r = build({
      transcripts: [
        facts({ turnEnds: [WINDOW.from - 1, WINDOW.from, T0 - 50 * MIN, T0, T0 + 1, NaN], writes: [done(`${REPO}/a.ts`, T0 - 50 * MIN), done(`${REPO}/a.ts`, T0 - 49 * MIN), done(`${REPO}/b.ts`, T0 - 48 * MIN)] }),
        facts({ subagent: true, turnEnds: [T0 - 40 * MIN], writes: [done(`${REPO}/b.ts`, T0 - 40 * MIN), done(`${REPO}/c.ts`, T0 - 39 * MIN)], lastAt: T0 - 5 * MIN })
      ]
    });
    expect(r.sessions).toEqual([{ id: A, cwd: REPO, state: 'finished', turns: 3, files: 3, lastAt: T0 - 5 * MIN }]);
  });

  it('a name and a node come from main, never from a transcript; no name is no name', () => {
    const hint = (id: string): SinceHint | undefined => (id === A ? { label: '  JARVIS-2\r\nCode  ', node: 'agent-code-1' } : undefined);
    const r = build({ transcripts: [facts(), facts({ session: B })], hint });
    expect(r.sessions.find((s) => s.id === A)).toMatchObject({ label: 'JARVIS-2 Code', node: 'agent-code-1' });
    const other = r.sessions.find((s) => s.id === B)!;
    expect('label' in other).toBe(false);
    expect('node' in other).toBe(false);
  });

  it('a name is one line, and short', () => {
    const r = build({ transcripts: [facts()], hint: () => ({ label: `${'x'.repeat(200)}\n\ttail`, node: '   ' }) });
    expect(r.sessions[0]!.label).toHaveLength(SINCE_LABEL_MAX);
    expect(r.sessions[0]!.label).toMatch(/^x+$/);
    expect('node' in r.sessions[0]!).toBe(false);
    const odd = build({ transcripts: [facts()], hint: () => ({ label: 42 as unknown as string, node: {} as unknown as string }) });
    expect(odd.sessions[0]).toEqual({ id: A, cwd: REPO, state: 'finished', turns: 0, files: 0, lastAt: T0 - 30 * MIN });
  });

  it('a lookup that throws leaves the session unnamed and its state read from its transcript', () => {
    const r = build({ transcripts: [facts()], hint: () => { throw new Error('no'); } });
    expect(r.sessions[0]).toEqual({ id: A, cwd: REPO, state: 'finished', turns: 0, files: 0, lastAt: T0 - 30 * MIN });
  });
});

describe('a session\'s state: only what can be known', () => {
  const state = (main: Partial<TranscriptFacts> | null, subs: Partial<TranscriptFacts>[] = [], hint?: SinceHint): string => {
    const transcripts = [...(main ? [facts(main)] : []), ...subs.map((s) => facts({ subagent: true, ...s }))];
    return build({ transcripts, hint: () => hint }).sessions[0]!.state;
  };

  it('what main knows better wins, and only a state that is one', () => {
    expect(state({ tail: 'closed' }, [], { state: 'waiting' })).toBe('waiting');
    expect(state({ tail: 'tool' }, [], { state: 'failed' })).toBe('failed');
    expect(state({ tail: 'closed' }, [], { state: 'thinking hard' as never })).toBe('finished');
  });

  it('its last turn ended: finished', () => {
    expect(state({ tail: 'closed', tailAt: T0 - 90 * MIN })).toBe('finished');
  });

  it('it ended in an error: failed', () => {
    expect(state({ tail: 'failed' })).toBe('failed');
  });

  it('the model owes the next line and was heard from just now: running', () => {
    expect(state({ tail: 'model', tailAt: T0 - 5000, lastAt: T0 - 5000 })).toBe('running');
    expect(state({ tail: 'model', tailAt: T0 - SINCE_RUNNING_MS, lastAt: T0 - SINCE_RUNNING_MS })).toBe('running');
  });

  it('silent too long with its turn open: not known', () => {
    expect(state({ tail: 'model', tailAt: T0 - SINCE_RUNNING_MS - 1 })).toBe('unknown');
  });

  it('a tool was called and has not answered: it may be working, it may be waiting for a yes. Never guessed', () => {
    expect(state({ tail: 'tool', tailAt: T0 - 1000, lastAt: T0 - 1000 })).toBe('unknown');
    expect(state({ tail: 'none', tailAt: 0 })).toBe('unknown');
  });

  it('waiting is never read from a transcript', () => {
    for (const tail of ['none', 'model', 'tool', 'closed', 'failed'] as const) {
      for (const tailAt of [T0, T0 - 5000, T0 - HOUR]) expect(state({ tail, tailAt })).not.toBe('waiting');
    }
  });

  it('a transcript that was not read to its end says nothing of where it stands', () => {
    expect(state({ tail: 'closed', partial: true })).toBe('unknown');
    expect(state({ tail: 'failed', partial: true })).toBe('unknown');
    expect(state({ tail: 'model', tailAt: T0 - 1000, partial: true })).toBe('unknown');
  });

  it('a subagent at work after its parent last spoke: running', () => {
    expect(state({ tail: 'tool', tailAt: T0 - 20 * MIN }, [{ tail: 'model', tailAt: T0 - 3000, lastAt: T0 - 3000 }])).toBe('running');
    // Its parent has ended a turn since: that subagent is done.
    expect(state({ tail: 'closed', tailAt: T0 - 1000 }, [{ tail: 'model', tailAt: T0 - 3000, lastAt: T0 - 3000 }])).toBe('finished');
    // A subagent itself at a tool, or long silent, or cut short, proves nothing.
    expect(state({ tail: 'tool', tailAt: T0 - 20 * MIN }, [{ tail: 'tool', tailAt: T0 - 3000 }])).toBe('unknown');
    expect(state({ tail: 'tool', tailAt: T0 - 20 * MIN }, [{ tail: 'model', tailAt: T0 - 10 * MIN }])).toBe('unknown');
    expect(state({ tail: 'tool', tailAt: T0 - 20 * MIN }, [{ tail: 'model', tailAt: T0 - 3000, partial: true }])).toBe('unknown');
  });

  it('only a subagent\'s file was read: where its session stands is not known, unless it is plainly at work', () => {
    expect(state(null, [{ tail: 'closed', tailAt: T0 - 10 * MIN, lastAt: T0 - 10 * MIN }])).toBe('unknown');
    expect(state(null, [{ tail: 'model', tailAt: T0 - 3000, lastAt: T0 - 3000 }])).toBe('running');
  });
});

/* ────────────────────────── the note, and the shape ────────────────────────── */

describe('the note', () => {
  it('what main could not read leads; then what was left out; one line', () => {
    const r = build({
      notes: ['3 TRANSCRIPTS NOT READ IN TIME', '  ', 'RECORD OF THE LAST VISIT UNREADABLE: SHOWING 24 HOURS', '7 FILES NOT LOOKED AT IN TIME'],
      transcripts: [facts({ commands: [{ from: T0 - 50 * MIN, to: T0 - 45 * MIN }], writes: [done('d:/x/a.ts', T0 - MIN), done('c:/work/tmp/s.py', T0 - MIN)] })],
      disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN), there(`${REPO}/y.ts`, T0 - 46 * MIN)],
      scratch: ['c:/work/tmp']
    });
    // Five clauses do not fit the one line the window shows: the later ones go WHOLE, and it says there was more.
    // (The files that changed during the command are LISTED since 2026-11-30, as `command`: they are no clause of the note.)
    expect(r.note).toBe('3 TRANSCRIPTS NOT READ IN TIME; RECORD OF THE LAST VISIT UNREADABLE: SHOWING 24 HOURS; 7 FILES NOT LOOKED AT IN TIME; AND MORE');
    expect(r.files.map((f) => f.who)).toEqual([['command'], ['command']]);
    expect(r.note!.length).toBeLessThanOrEqual(SINCE_NOTE_MAX);
    expect(r.note).not.toMatch(/\n/);
    // What the fold itself adds, in its order, when there is room.
    const own = build({
      transcripts: [facts({ commands: [{ from: T0 - 50 * MIN, to: T0 - 45 * MIN }], writes: [done('d:/x/a.ts', T0 - MIN), done('c:/work/tmp/s.py', T0 - MIN)] })],
      disk: [there(`${REPO}/x.ts`, T0 - 47 * MIN), there(`${REPO}/y.ts`, T0 - 46 * MIN)],
      scratch: ['c:/work/tmp']
    });
    expect(own.note).toBe('1 AGENT FILE OUTSIDE TRUSTED ROOTS LEFT OUT; 1 SCRATCH FILE LEFT OUT');
  });

  it('the line never ends in half a sentence, whatever it is given', () => {
    expect(sinceNote([])).toBe('');
    expect(sinceNote(['ONE'])).toBe('ONE');
    expect(sinceNote(['ONE', '', '  TWO\n THREE  '])).toBe('ONE; TWO THREE');
    const sixty = 'X'.repeat(60);
    expect(sinceNote([sixty, sixty])).toBe(`${sixty}; ${sixty}`);
    expect(sinceNote([sixty, sixty, sixty])).toBe(`${sixty}; ${sixty}; AND MORE`);
    // Exactly full is whole.
    const full = sinceNote(['A'.repeat(100), 'B'.repeat(SINCE_NOTE_MAX - 102)]);
    expect(full).toHaveLength(SINCE_NOTE_MAX);
    expect(full.endsWith('B')).toBe(true);
    // One clause alone too long: what fits, and that there was more.
    const long = sinceNote(['Z'.repeat(400)]);
    expect(long).toHaveLength(SINCE_NOTE_MAX);
    expect(long.endsWith('; AND MORE')).toBe(true);
    for (let n = 1; n < 12; n++) expect(sinceNote(Array.from({ length: n }, (_, i) => `${i} TRANSCRIPTS NOT READ IN TIME`)).length).toBeLessThanOrEqual(SINCE_NOTE_MAX);
  });

  it('a report that could not be built is empty and says why', () => {
    expect(emptySince({ from: 1, to: 2, first: true, cut: false }, 'WHAT CHANGED COULD NOT BE READ')).toEqual({
      v: SINCE_VERSION, from: 1, to: 2, first: true, files: [], sessions: [],
      totals: { files: 0, edits: 0, sessions: 0, waiting: 0, yours: 0, created: 0, missing: 0 }, truncated: false, note: 'WHAT CHANGED COULD NOT BE READ'
    });
  });
});

describe('no field of a report can hold content', () => {
  /** Every string in a value, with where it sits. */
  function strings(value: unknown, at = '$', out: { at: string; value: string }[] = []): { at: string; value: string }[] {
    if (typeof value === 'string') out.push({ at, value });
    else if (Array.isArray(value)) value.forEach((v) => strings(v, `${at}[]`, out));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, `${at}.${k}`, out);
    return out;
  }

  // Facts as rich as they come: every kind of row, every optional field.
  const paths = [`${REPO}/a.ts`, `${REPO}/b.ts`, `${REPO}/mine.md`, `${REPO}/went.md`, `${REPO}/back.md`];
  const transcripts = [
    facts({ writes: [done(paths[0]!, T0 - 50 * MIN, true), done(paths[1]!, T0 - 40 * MIN), done('d:/x/outside.ts', T0 - MIN)], commands: [{ from: T0 - 70 * MIN, to: T0 - 69 * MIN }], turnEnds: [T0 - 30 * MIN] }),
    facts({ session: B, subagent: true, writes: [done(paths[1]!, T0 - 20 * MIN)], lastAt: T0 - 20 * MIN })
  ];
  const disk = [there(paths[1]!, T0 - 5 * MIN), there(paths[2]!, T0 - 10 * MIN), absent(paths[3]!, { was: 'here' }), there(paths[4]!, T0 - 3 * MIN, { was: 'gone' }), there(`${REPO}/z.ts`, T0 - 69.5 * MIN)];
  const hint = (id: string): SinceHint => ({ label: `label of ${id.slice(0, 4)}`, node: `node-${id.slice(0, 4)}`, ...(id === B ? { state: 'waiting' as const } : {}) });
  const report = build({ transcripts, disk, hint, notes: ['2 TRANSCRIPTS NOT READ IN TIME'] });

  it('a string sits only where the contract puts one: a path, an id, a label, a node, a state, a who, the note', () => {
    const places = new Set(strings(report).map((s) => s.at));
    expect([...places].sort()).toEqual([
      '$.files[].path', '$.files[].sessions[]', '$.files[].who[]', '$.note',
      '$.sessions[].cwd', '$.sessions[].id', '$.sessions[].label', '$.sessions[].node', '$.sessions[].state'
    ]);
  });

  it('and each is one this test handed in, or one of the contract\'s own words', () => {
    // `z.ts` changed while A's command ran: listed since 2026-11-30, under the contract's third word.
    const handed = new Set([...paths, `${REPO}/z.ts`, REPO, A, B, 'label of aaaa', 'label of bbbb', 'node-aaaa', 'node-bbbb']);
    const words = new Set(['agent', 'you', 'command', 'running', 'waiting', 'finished', 'failed', 'unknown']);
    for (const s of strings(report)) {
      if (s.at === '$.note') continue;
      expect(handed.has(s.value) || words.has(s.value), `${s.at} = ${s.value}`).toBe(true);
    }
    // RESTATED 2026-11-30: `yours` was 4. Two of those four changed within ten minutes of a session's last sign of work, or went at a time nobody knows.
    expect(report.totals).toMatchObject({ files: 6, yours: 2, created: 2, missing: 1, sessions: 2, waiting: 1 });
    expect(report.files.find((f) => f.path === `${REPO}/mine.md`)).toMatchObject({ who: ['command'], sessions: [B] });
    expect(report.files.find((f) => f.path === `${REPO}/went.md`)).toMatchObject({ who: ['command'], sessions: [A, B], missing: true });
    expect(report.files.find((f) => f.path === `${REPO}/z.ts`)).toEqual({ path: `${REPO}/z.ts`, who: ['command'], sessions: [A], edits: 1, lastAt: T0 - 69.5 * MIN });
  });

  it('the note is counts and fixed words: no path, no name, nothing lower-case', () => {
    expect(report.note).toBe("2 TRANSCRIPTS NOT READ IN TIME; 1 AGENT FILE OUTSIDE TRUSTED ROOTS LEFT OUT");
    expect(report.note).toMatch(/^[A-Z0-9 ,;:'.]+$/);
    expect(report.note).not.toMatch(/outside\.ts|z\.ts|d:\//i);
  });

  it('every other field is a number or a flag, and it survives being sent', () => {
    const kinds = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
      else kinds.add(typeof v);
    };
    walk(report);
    expect([...kinds].sort()).toEqual(['boolean', 'number', 'string']);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it('the keys of a row are the contract\'s and no others', () => {
    const fileKeys = new Set(report.files.flatMap((f) => Object.keys(f)));
    const sessionKeys = new Set(report.sessions.flatMap((s) => Object.keys(s)));
    expect([...fileKeys].sort()).toEqual(['created', 'edits', 'lastAt', 'missing', 'path', 'sessions', 'who']);
    expect([...sessionKeys].sort()).toEqual(['cwd', 'files', 'id', 'label', 'lastAt', 'node', 'state', 'turns']);
    expect(Object.keys(report).sort()).toEqual(['files', 'first', 'from', 'note', 'sessions', 'to', 'totals', 'truncated', 'v']);
  });
});
