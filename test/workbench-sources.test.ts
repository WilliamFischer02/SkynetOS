/**
 * WHOSE MAP (William, 2026-11-30: all of it): agents' touches, his own edits, the board's nodes.
 * src/main/services/workbench-sources.ts decides; src/main/services/globe-atlas-store.ts remembers.
 *
 * Held here with the REAL store on a real temporary folder and the real reader the window uses
 * (`readWorldSnapshot`): every assertion about whose touch a file carries is made on the entry the
 * window would be handed. The clock, the watches and the boards are the test's; the files are real
 * ones in the temporary folder, and their names are test names (never drawn anywhere).
 *
 * Electron and the settings are stand-ins. Nothing is started, watched outside the temporary folder,
 * or read from the owner's machine.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ userData: '', root: '' }));
vi.mock('electron', () => ({ app: { getPath: () => disk.userData } }));
// RESTATED (review 4, 2026-11-30): the map places a board node's path only when it lies under a TRUSTED ROOT, so the
// settings stand-in the store reads now has one: the temporary folder, as the rig below gives the sources.
// test/review4-paths.test.ts holds the refusals.
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ devRoots: [`${disk.root}/dev`] }), trustedRoots: () => [disk.root.toLowerCase()] }));

import { moonOf } from '../packages/shared/globe-atlas.js';
import { readWorldSnapshot, type WorldEntry } from '../packages/shared/workbench-slots.js';
import {
  AGENT_ACTIVE_MS, AGENT_AFTER_MS, AGENT_PENDING_MS, BULK_QUIET_MS, CLAIM_BURST, MAX_WATCH_ROOTS, PLAN_EVERY, POLL_EVERY, SOURCES_LOOK_MS,
  bindingsOf, createWorkbenchSources, diskStat, leftOut, nativeWatch, projectSlug,
  type SourceBoard, type WorkbenchSourcesDeps
} from '../src/main/services/workbench-sources.js';

type Store = typeof import('../src/main/services/globe-atlas-store.js');

/** 2026-11-18, about: a time the map takes for a stamp. */
const T0 = 1_795_000_000_000;
const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
/** A change is decided a minute after it (2026-11-30): this long, and it has been. */
const SETTLE = AGENT_AFTER_MS + 1000;
const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');

/** Every store a test made: its pending write is done (or dropped) before the folder under it goes. */
const stores: Store[] = [];

beforeEach(() => {
  disk.root = mkdtempSync(join(tmpdir(), 'skynetos-sources-')).replace(/\\/g, '/');
  disk.userData = join(disk.root, 'userData');
  mkdirSync(disk.userData, { recursive: true });
});
afterEach(() => {
  for (const store of stores.splice(0)) store.flushAtlas();
  rmSync(disk.root, { recursive: true, force: true });
});

/** A real file in the temporary folder. */
function file(rel: string, text = 'x'): string {
  const path = join(disk.root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}
function folder(rel: string): string {
  const path = join(disk.root, rel);
  mkdirSync(path, { recursive: true });
  return path;
}

async function rig(over: Partial<WorkbenchSourcesDeps> = {}) {
  vi.resetModules();
  const store: Store = await import('../src/main/services/globe-atlas-store.js');
  // 2026-11-30: the map takes no agent's path until it has a gate (services/path-admit.ts). Here every path is a place;
  // test/review3-claims.test.ts holds the gate itself.
  store.setAtlasGate(() => true);
  stores.push(store);
  const clock = { now: T0 };
  const log: string[] = [];
  const tickers: { fn: () => void; ms: number }[] = [];
  const watches = new Map<string, { changed(path: string): void; failed(why: string): void }>();
  const closed: string[] = [];
  /** The sessions whose process main has seen end (see `processEnded` below). */
  const seenToEnd = new Set<string>();
  const boards: SourceBoard[] = [];
  const boardDir = folder('dev/SkynetOS/board');
  const sources = createWorkbenchSources({
    now: () => clock.now,
    // The temporary folder stands for the profile: trusted, and not itself a dev root.
    trustedRoots: () => [norm(disk.root), norm(join(disk.root, 'dev'))],
    devRoots: () => [join(disk.root, 'dev')],
    polled: (path) => norm(path).includes('/onedrive/') || norm(path).endsWith('/onedrive'),
    ours: (path) => path.includes('/board/.snapshots/'),
    // RESTATED (review 4, 2026-11-30): a session is let go only when MAIN ITSELF saw its process end, never on anyone's say-so
    // (a SessionEnd hook used to do it, and a hook can be forged). This is main's own knowledge, as the test gives it.
    processEnded: (session) => seenToEnd.has(session),
    watch: (root, changed, failed) => {
      watches.set(root, { changed, failed });
      return { close: () => { closed.push(root); watches.delete(root); } };
    },
    // RESTATED (review 4, 2026-11-30): a change is dated by the LATER of a file's modified time and its change time, and a
    // test cannot set a change time (`utimes` moves it to the real now: that is the finding the rule answers). So the disk
    // this rig hands the sources reports each file's change time as its modified time, which is what an honest save leaves.
    stat: async (path) => { const answer = await diskStat(path); return answer ? { ...answer, ctimeMs: answer.mtimeMs } : answer; },
    boards: async () => boards,
    boardDir: () => boardDir,
    expand: (raw) => raw.replace(/%ROOT%/g, disk.root),
    map: {
      has: (path) => store.onMap(path),
      paths: () => store.mapPaths(),
      roots: () => store.repoRoots(),
      agentWrite: (path, at) => { store.markAgentWrite(path, at); },
      ownChange: (path, at, claim) => store.markOwnChange(path, at, claim),
      disk: (path, answer) => store.noteDisk(path, answer, clock.now),
      setNodes: (list) => store.setBoardNodes(list, clock.now)
    },
    setTicker: (fn, ms) => { const t = { fn, ms }; tickers.push(t); return t; },
    clearTicker: (handle) => { const i = tickers.indexOf(handle as { fn: () => void; ms: number }); if (i >= 0) tickers.splice(i, 1); },
    log: (line) => { log.push(line); },
    ...over
  });
  /** Time passes: a look every second, each finished before the next. */
  const pass = async (ms: number): Promise<void> => {
    for (let i = 0; i < Math.round(ms / SOURCES_LOOK_MS); i++) {
      clock.now += SOURCES_LOOK_MS;
      for (const t of [...tickers]) t.fn();
      await sources.idle();
    }
  };
  /** The map as the WINDOW reads it: main's snapshot, over the wire, through the reader. */
  const entries = (): WorldEntry[] => {
    const answer = readWorldSnapshot(JSON.parse(JSON.stringify(store.worldSnapshot(clock.now))));
    expect(answer.ok, answer.ok ? '' : answer.reason).toBe(true);
    return answer.ok ? answer.snapshot.entries : [];
  };
  const entry = (path: string): WorldEntry | undefined => entries().find((e) => e.path === norm(path));
  const begin = async (): Promise<void> => { sources.start(); await sources.idle(); };
  /**
   * Started ten minutes ago, and it is T0 now: agents' sessions have been in sight for the ten minutes a claim
   * rests on (2026-11-30). `begin` alone starts it now, with nothing seen before.
   */
  const seeing = async (): Promise<void> => { clock.now = T0 - AGENT_ACTIVE_MS - SOURCES_LOOK_MS; await begin(); await pass(AGENT_ACTIVE_MS + SOURCES_LOOK_MS); };
  return { store, sources, clock, log, tickers, watches, closed, boards, boardDir, seenToEnd, pass, entries, entry, begin, seeing };
}

/* ────────────────────────── his own edits ────────────────────────── */

/*
 * RESTATED 2026-11-30 (review 3, F4). Every test in this block stamped `youAt` five seconds after a change
 * "no agent explains", and looked for an agent only in the folder it worked in. That was the defect:
 * `echo >> C:/dev/B/x` and `git -C` from a session working in A stamped his name on B's file. The rule is
 * now: a change is his only when NO agent session ANYWHERE showed any sign of work from ten minutes before
 * it to one minute after, with sessions in sight for all of that. So each test waits its minute (`SETTLE`),
 * starts with ten minutes of sight behind it (`seeing`), and where it used to expect his stamp beside an
 * agent's recent work, it now expects none, and says so.
 */
describe('whose touch a file carries: an agent\'s, his, both, neither', () => {
  it('agent, you, both, neither: each said on the entry the window is handed, and nothing else moved', async () => {
    const r = await rig();
    const [a, y, b, n] = ['agent.ts', 'you.ts', 'both.ts', 'neither.ts'].map((name) => file(`dev/Repo/src/${name}`));
    // All four are on the map already: each was read once, long ago. A read is a use, and is never a stamp.
    for (const f of [a, y, b, n]) r.store.pinFor(f!, T0 - 60_000);
    for (const f of [a, y, b, n]) expect(r.entry(f!)).toEqual({ slot: r.entry(f!)!.slot, path: norm(f!), lastUsed: T0 - 60_000, useCount: 1 });
    await r.seeing();

    // YOU: the disk changes, and no agent has shown a sign of work anywhere for ten minutes.
    r.sources.diskChange(y!);
    // Nothing is decided at once: a minute is given for a sign of an agent to arrive.
    await r.pass(AGENT_AFTER_MS - 1000);
    expect(r.entry(y!)).not.toHaveProperty('youAt');
    expect(r.sources.stats().pending).toBe(1);
    await r.pass(2000);
    expect(r.sources.stats().pending).toBe(0);
    expect(r.entry(y!)).toMatchObject({ youAt: T0, lastUsed: T0, useCount: 2 });
    expect(r.entry(y!)).not.toHaveProperty('agentAt');

    // AGENT: its session writes the file (the transcript says so), and the disk changes a moment later.
    const wrote = r.clock.now;
    r.sources.agentAccesses([{ path: a!, action: 'edit', at: wrote }]);
    r.sources.diskChange(a!);
    // BOTH, first half: an agent writes it now.
    r.sources.agentAccesses([{ path: b!, action: 'write', at: wrote }]);
    r.sources.diskChange(b!);
    await r.pass(SETTLE);
    expect(r.entry(a!)).toMatchObject({ agentAt: wrote });
    expect(r.entry(a!)).not.toHaveProperty('youAt');
    expect(r.entry(b!)).toMatchObject({ agentAt: wrote });
    expect(r.entry(b!)).not.toHaveProperty('youAt');

    // RESTATED: "a minute later he changes the file the agent wrote" was stamped his. An agent was at work a minute before: whose
    // hand it was is not known, and the map has no stamp for that. It gets none.
    r.sources.diskChange(b!);
    await r.pass(SETTLE);
    expect(r.entry(b!)).not.toHaveProperty('youAt');
    // BOTH, second half: more than ten minutes after the last sign of any agent, he changes the file the agent wrote.
    await r.pass(AGENT_ACTIVE_MS);
    const later = r.clock.now;
    r.sources.diskChange(b!);
    await r.pass(SETTLE);
    expect(r.entry(b!)).toMatchObject({ agentAt: wrote, youAt: later, lastUsed: later });

    // NEITHER: on the map, untouched since the read, and it says so by saying nothing.
    expect(r.entry(n!)).toEqual({ slot: r.entry(n!)!.slot, path: norm(n!), lastUsed: T0 - 60_000, useCount: 1 });
    expect(r.sources.stats()).toMatchObject({ agent: 2, yours: 2, unsure: 1, placed: 0, dropped: 0 });
  });

  it('an agent\'s word that arrives AFTER the disk\'s is still heard: the change is the agent\'s', async () => {
    const r = await rig();
    const f = file('dev/Repo/src/late.ts');
    r.store.pinFor(f, T0 - 60_000);
    await r.seeing();
    r.sources.diskChange(f);
    await r.pass(3000);
    // The transcript line was written three seconds after the file was: it is dated when the agent spoke.
    r.sources.agentAccesses([{ path: f, action: 'edit', at: T0 - 300 }]);
    await r.pass(AGENT_AFTER_MS);
    expect(r.entry(f)).toMatchObject({ agentAt: T0 - 300 });
    expect(r.entry(f)).not.toHaveProperty('youAt');
    expect(r.sources.stats()).toMatchObject({ agent: 1, yours: 0 });
  });

  it('a write that waited for his yes is the agent\'s when it lands, minutes later; once landed it is spent; and one that never landed explains nothing after half an hour', async () => {
    const r = await rig();
    const f = file('dev/Repo/src/waited.ts');
    const g = file('dev/Repo/src/refused.ts');
    for (const p of [f, g]) r.store.pinFor(p, T0 - 60_000);
    await r.seeing();
    // 14:02, the agent asks to edit both. Nothing lands: the question is on his screen.
    r.sources.agentAccesses([{ path: f, action: 'edit', at: T0 }, { path: g, action: 'write', at: T0 }]);
    await r.pass(18 * 60_000);
    // 14:20, he says yes to the first, and the file changes.
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ agentAt: T0 });
    expect(r.entry(f)).not.toHaveProperty('youAt');
    // Twenty seconds on he changes it himself: the agent's write has landed and explains no more (and its last sign of work is eighteen minutes old).
    await r.pass(20_000);
    const mine = r.clock.now;
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ agentAt: T0, youAt: mine });
    // The second he refused. More than half an hour after it was asked, he edits that file himself.
    expect(r.clock.now - T0).toBeLessThan(AGENT_PENDING_MS);
    await r.pass(AGENT_PENDING_MS - (r.clock.now - T0) + 60_000);
    const his = r.clock.now;
    r.sources.diskChange(g);
    await r.pass(SETTLE);
    expect(r.entry(g)).toMatchObject({ agentAt: T0, youAt: his });
  });

  // RESTATED, and this is the heart of the finding. The old test: "a command an agent ran in the folder, or a session at work over
  // it, leaves a change without a name", and beside it "the other repo had no agent in it: that change is his" (asserted `youAt`),
  // and "a session of another project does not" cover it. A command in one repo writes in another; ANY session, ANYWHERE, counts.
  it('an agent at work ANYWHERE leaves a change WITHOUT A NAME: a command in another repo, a session of another project, a hook, a sign that comes after', async () => {
    const r = await rig();
    const repo = folder('dev/Repo');
    const f = file('dev/Repo/src/formatted.ts');
    const elsewhere = file('dev/Other/src/alone.ts');
    for (const p of [f, elsewhere]) r.store.pinFor(p, T0 - 60_000);
    await r.seeing();

    // An agent runs a command in ONE repo (`echo >> ../Other/src/alone.ts`, `git -C ../Other checkout -- .`). What it rewrites is in no transcript.
    r.sources.agentAccesses([{ path: repo, action: 'run', at: T0, directory: true }]);
    await r.pass(40_000);
    r.sources.diskChange(f);
    r.sources.diskChange(elsewhere);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    expect(r.entry(f)).not.toHaveProperty('agentAt');
    // The OTHER repo had no agent "in" it, and its file changed all the same: not his either.
    expect(r.entry(elsewhere)).not.toHaveProperty('youAt');
    expect(r.entry(elsewhere)).not.toHaveProperty('agentAt');
    expect(r.sources.stats()).toMatchObject({ unsure: 2, yours: 0 });

    // Ten minutes after the last sign of any agent, a change is on disk with no agent active.
    await r.pass(AGENT_ACTIVE_MS);
    const quiet = r.clock.now;
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ youAt: quiet });

    // A SESSION writes its transcript (a subagent's file counts: it is under its project's name, as Claude Code spells it):
    // of this project, of a folder above it, or of another project altogether. Each is an agent at work.
    const project = repo.replace(/[^a-zA-Z0-9]/g, '-');
    expect(projectSlug(repo)).toBe(project.toLowerCase());
    for (const name of [project, join(disk.root, 'dev').replace(/[^a-zA-Z0-9]/g, '-'), 'C--dev-SomethingElse']) {
      await r.pass(AGENT_ACTIVE_MS);
      r.sources.transcriptWritten(name);
      await r.pass(30_000);
      const during = r.clock.now;
      r.sources.diskChange(f);
      await r.pass(SETTLE);
      expect(r.entry(f)!.youAt, name).toBe(quiet);
      expect(r.entry(f)!.youAt).toBeLessThan(during);
    }
    expect(r.sources.stats().unsure).toBe(5);

    // A hook from a session SkynetOS launched, heard thirty seconds AFTER the change, inside its minute: still not his.
    await r.pass(AGENT_ACTIVE_MS);
    r.sources.diskChange(f);
    await r.pass(30_000);
    r.sources.agentHeard();
    await r.pass(SETTLE);
    expect(r.entry(f)!.youAt).toBe(quiet);
    // A tool call of ANY kind, on any path, is a sign of work: a read in a folder outside every trusted root.
    await r.pass(AGENT_ACTIVE_MS);
    r.sources.agentAccesses([{ path: 'D:/Elsewhere/notes.md', action: 'read', at: r.clock.now }]);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)!.youAt).toBe(quiet);
    expect(r.sources.stats()).toMatchObject({ unsure: 7, yours: 1 });
    // And every stretch of it is kept for the "since you left" report.
    expect(r.sources.activity().length).toBeGreaterThanOrEqual(6);
    for (const s of r.sources.activity()) expect(s.to).toBeGreaterThanOrEqual(s.from);
  });

  it('a command sent to the BACKGROUND runs on unseen: nothing is called his until that session is known to have ended', async () => {
    const r = await rig();
    const f = file('dev/Repo/src/lock.json');
    r.store.pinFor(f, T0 - 60_000);
    await r.seeing();
    // `npm install`, run_in_background: the tool answers at once, and the transcript goes quiet.
    r.sources.agentAccesses([{ path: folder('dev/Repo'), action: 'run', at: T0, directory: true, session: 'made-up-session', background: true }]);
    expect(r.sources.stats().background).toBe(1);
    // An hour later, with no line written anywhere since, the lockfile changes.
    await r.pass(60 * 60_000);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    expect(r.sources.stats()).toMatchObject({ yours: 0, unsure: 1 });
    expect(r.log.filter((l) => l.includes('background'))).toEqual(['an agent sent a command to the background: no change is called his until that session is known to have ended']);
    // Another session ending is not that one ending.
    r.sources.sessionEnded('another-made-up-session');
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    // RESTATED (review 4): being TOLD it ended is not enough any more (that is what a forged SessionEnd hook is).
    r.sources.sessionEnded('made-up-session');
    expect(r.sources.stats().background).toBe(1);
    // Its process is gone, and main saw it go: what it started went with it.
    r.seenToEnd.add('made-up-session');
    r.sources.sessionEnded('made-up-session');
    expect(r.sources.stats().background).toBe(0);
    const after = r.clock.now;
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ youAt: after });
  });

  it('is never called his: outside the trusted roots, .git, build output, a moon, this program\'s own snapshots, a folder\'s own time, a file that is already gone', async () => {
    const r = await rig();
    const kept = file('dev/Repo/src/kept.ts');
    r.store.pinFor(kept, T0 - 60_000);
    await r.seeing();
    const before = r.store.mapPaths();
    const generated = [
      file('dev/Repo/.git/index'), file('dev/Repo/node_modules/x/index.js'), file('dev/Repo/dist/app.js'), file('dev/Repo/out/main/index.js'),
      file('dev/Repo/build/libs/a.jar'), file('dev/Repo/__pycache__/m.pyc'), file('dev/Repo/coverage/lcov.info')
    ];
    // The rule is the atlas's own: what it puts on the build moon, and `.git`.
    for (const g of generated) { expect(leftOut(g), g).toBe(true); expect(/\.git\//.test(norm(g)) || moonOf(g) === 'build', g).toBe(true); }
    const moon = file('dev/Stream/overlay.html');
    expect(moonOf(moon)).toBe('stream');
    for (const p of [
      ...generated, moon,
      'C:/Windows/System32/drivers/etc/hosts',
      file('dev/SkynetOS/board/.snapshots/2026-11-30-user-node-move/root.board.json'),
      folder('dev/Repo/src/newfolder'),
      join(disk.root, 'dev/Repo/src/.kept.ts.swp')
    ]) r.sources.diskChange(p);
    // Only the folder and the file that is gone were even worth asking the disk about.
    expect(r.sources.stats().pending).toBe(2);
    await r.pass(SETTLE + 1000);
    expect(r.sources.stats()).toMatchObject({ pending: 0, yours: 0, agent: 0, unsure: 0, placed: 0, dropped: 0 });
    expect(r.store.mapPaths()).toEqual(before);
    expect(r.entry(kept)).not.toHaveProperty('youAt');
  });

  it('nor is a change older than what is known of this program\'s own writes, nor a secret he saved that the map has never seen', async () => {
    const known = { from: T0 + 5 * 60_000 };
    const r = await rig({ ownKnownFrom: () => known.from });
    const f = file('dev/Repo/src/a.ts');
    r.store.pinFor(f, T0 - 60_000);
    await r.seeing();
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    // What this program wrote is known only from five minutes on: this change may have been its own.
    expect(r.entry(f)).not.toHaveProperty('youAt');
    expect(r.sources.stats()).toMatchObject({ yours: 0, unsure: 1 });
    await r.pass(5 * 60_000);
    const later = r.clock.now;
    r.sources.diskChange(f);
    // A secret, saved by hand, with nobody about: it is not given a slot for having been saved.
    const env = file('dev/Repo/.env');
    const key = file('dev/Repo/keys/id_ed25519');
    r.sources.diskChange(env);
    r.sources.diskChange(key);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ youAt: later });
    expect(r.store.onMap(env)).toBe(false);
    expect(r.store.onMap(key)).toBe(false);
    expect(JSON.stringify(r.entries())).not.toMatch(/\.env|id_ed25519/);
  });

  it('with no sight of agents\' sessions NOTHING is called his: it fails closed, says so once, and tells them apart again only after ten minutes of sight', async () => {
    const sight = { ok: false };
    const r = await rig({ agentsSeen: () => sight.ok });
    const f = file('dev/Repo/src/a.ts');
    const fresh = file('dev/Repo/src/fresh.ts');
    r.store.pinFor(f, T0 - 60_000);
    await r.seeing();
    r.sources.diskChange(f);
    r.sources.diskChange(fresh);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    expect(r.store.onMap(fresh)).toBe(false);
    expect(r.sources.stats()).toMatchObject({ yours: 0, unsure: 2, placed: 0, dropped: 0 });
    // What an agent says it wrote is still known for what it is.
    const wrote = r.clock.now;
    r.sources.agentAccesses([{ path: f, action: 'edit', at: wrote }]);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ agentAt: wrote });
    expect(r.entry(f)).not.toHaveProperty('youAt');
    expect(r.log.filter((l) => l.includes('cannot be seen'))).toEqual(['agents\' sessions cannot be seen (their transcripts are not watched): no change is called his until they can']);
    // The transcripts can be watched again. RESTATED: twenty seconds later a change "nobody explains" was his. Sessions have
    // been in sight for twenty seconds, not for the ten minutes before it: who was at work in them is not known.
    sight.ok = true;
    await r.pass(20_000);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    // Ten minutes of sight, and nobody seen in them: changed on disk, no agent active.
    await r.pass(AGENT_ACTIVE_MS);
    const mine = r.clock.now;
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ agentAt: wrote, youAt: mine });
    // Sight lost for a moment starts the ten minutes again.
    sight.ok = false;
    await r.pass(2000);
    sight.ok = true;
    await r.pass(60_000);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)!.youAt).toBe(mine);
    // Not being able to ask is "no" too.
    const blind = await rig({ agentsSeen: () => { throw new Error('gone'); } });
    const g = file('dev/Repo/src/b.ts');
    blind.store.pinFor(g, T0 - 60_000);
    await blind.seeing();
    blind.sources.diskChange(g);
    await blind.pass(SETTLE);
    expect(blind.entry(g)).not.toHaveProperty('youAt');
    expect(blind.sources.stats()).toMatchObject({ yours: 0, unsure: 1 });
  });

  it('nothing in the first ten minutes of a run is called his: who was at work before it started was not seen', async () => {
    const r = await rig();
    const f = file('dev/Repo/src/early.ts');
    r.store.pinFor(f, T0 - 60_000);
    await r.begin();
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    await r.pass(AGENT_ACTIVE_MS - SETTLE - 2000);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).not.toHaveProperty('youAt');
    await r.pass(2000);
    const mine = r.clock.now;
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ youAt: mine });
    expect(r.sources.stats()).toMatchObject({ yours: 1, unsure: 2 });
  });

  it('a file on the map that he DELETES is a change of his, and is on the map as missing: never removed', async () => {
    const r = await rig();
    const f = file('dev/Repo/src/doomed.ts');
    r.store.pinFor(f, T0 - 60_000);
    await r.seeing();
    rmSync(f);
    r.sources.diskChange(f);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ missing: true, youAt: T0 });
  });
});

/* ────────────────────────── a file the map has never seen, and the flood limit ────────────────────────── */

describe('a file he edits that the map has never seen claims a slot, at a hand\'s pace', () => {
  it('one never-seen file takes a slot of its own, with his stamp, beside its folder', async () => {
    const r = await rig();
    const have = file('dev/Repo/src/have.ts');
    r.store.pinFor(have, T0 - 60_000);
    await r.seeing();
    const fresh = file('dev/Repo/src/fresh.ts');
    expect(r.store.onMap(fresh)).toBe(false);
    r.sources.diskChange(fresh);
    await r.pass(SETTLE);
    const e = r.entry(fresh)!;
    expect(e).toMatchObject({ path: norm(fresh), youAt: T0, lastUsed: T0, useCount: 1 });
    expect(e.slot).not.toBe(r.entry(have)!.slot);
    expect(r.sources.stats()).toMatchObject({ placed: 1, yours: 1, dropped: 0 });
  });

  it('a checkout does not flood the map: five hundred never-seen files at once place NONE, the files already on the map are all stamped, and it is said in words', async () => {
    const r = await rig();
    const known: string[] = [];
    for (let i = 0; i < 40; i++) known.push(file(`dev/Repo/src/known/k${i}.ts`));
    for (const k of known) r.store.pinFor(k, T0 - 60_000);
    const flood: string[] = [];
    for (let i = 0; i < 500; i++) flood.push(file(`dev/Repo/src/part-${i % 25}/f${i}.ts`));
    await r.seeing();
    const before = r.store.mapPaths().length;
    for (const p of [...known, ...flood]) r.sources.diskChange(p);
    // The tail of a flood is a flood too: one more new file four seconds after it is left out with it.
    await r.pass(4000);
    const straggler = file('dev/Repo/src/straggler.ts');
    r.sources.diskChange(straggler);
    await r.pass(SETTLE + 4000);
    expect(r.sources.stats()).toMatchObject({ pending: 0, placed: 0, dropped: 501, yours: 40 });
    expect(r.store.mapPaths()).toHaveLength(before);
    for (const p of [...flood, straggler]) expect(r.store.onMap(p)).toBe(false);
    // A stamp costs no slot: every file that was already on the map says it changed on disk.
    for (const k of known) expect(r.entry(k)).toMatchObject({ youAt: T0 });
    const said = r.log.filter((l) => l.includes('never seen'));
    expect(said.length).toBeGreaterThan(0);
    for (const line of said) expect(line).toMatch(new RegExp(`^\\d+ file\\(s\\) the map has never seen changed at once and were left out: more than ${CLAIM_BURST} at a time is a checkout or a formatter, not a hand$`));
    expect(said.map((l) => Number.parseInt(l, 10)).reduce((a, b) => a + b, 0)).toBe(501);

    // Once it has been quiet, a file he saves is placed again; and so is one of the flood's, if he then edits it.
    await r.pass(BULK_QUIET_MS);
    r.sources.diskChange(straggler);
    r.sources.diskChange(flood[7]!);
    await r.pass(SETTLE);
    expect(r.store.onMap(straggler)).toBe(true);
    expect(r.store.onMap(flood[7]!)).toBe(true);
    expect(r.sources.stats()).toMatchObject({ placed: 2, dropped: 501 });
  });

  // RESTATED 2026-11-30: a change now waits a minute to be decided, so "at once" is "waiting at the same look", and the
  // allowance (six, then one every five seconds) has always come back between two groups a minute apart. The old test's
  // "three more, a second later: one placed, two left out" is no longer how it falls: those three are placed.
  it('a hand is not a flood: six at once are placed; the seventh in a look refuses all seven; what was left out is not queued', async () => {
    const r = await rig();
    await r.seeing();
    const six = Array.from({ length: CLAIM_BURST }, (_, i) => file(`dev/Repo/src/hand-${i}.ts`));
    for (const p of six) r.sources.diskChange(p);
    await r.pass(SETTLE);
    for (const p of six) expect(r.entry(p)).toMatchObject({ youAt: T0 });
    expect(r.sources.stats()).toMatchObject({ placed: 6, dropped: 0 });

    // Three more, after those were decided: the allowance has come back.
    const three = Array.from({ length: 3 }, (_, i) => file(`dev/Repo/src/more-${i}.ts`));
    for (const p of three) r.sources.diskChange(p);
    await r.pass(SETTLE);
    expect(three.map((p) => r.store.onMap(p))).toEqual([true, true, true]);
    expect(r.sources.stats()).toMatchObject({ placed: 9, dropped: 0 });

    // Seven at once is one too many for a hand: none of the seven.
    const seven = Array.from({ length: CLAIM_BURST + 1 }, (_, i) => file(`dev/Repo/src/seven-${i}.ts`));
    for (const p of seven) r.sources.diskChange(p);
    await r.pass(SETTLE);
    expect(seven.some((p) => r.store.onMap(p))).toBe(false);
    expect(r.sources.stats()).toMatchObject({ placed: 9, dropped: 7 });
    expect(r.log[r.log.length - 1]).toBe(`7 file(s) the map has never seen changed at once and were left out: more than ${CLAIM_BURST} at a time is a checkout or a formatter, not a hand`);
    // What was left out is not queued: nothing arrives by itself however long it waits.
    await r.pass(5 * 60_000);
    expect(seven.some((p) => r.store.onMap(p))).toBe(false);
    // It is considered again when it changes again.
    r.sources.diskChange(seven[1]!);
    await r.pass(SETTLE);
    expect(r.store.onMap(seven[1]!)).toBe(true);
    expect(r.sources.stats()).toMatchObject({ placed: 10, dropped: 7 });
  });
});

/* ────────────────────────── the board's nodes ────────────────────────── */

describe('every board node bound to a path is on the map, with its id', () => {
  const board = (r: { boardDir: string }, nodes: Record<string, unknown>[]): SourceBoard => ({ id: 'root', file: join(r.boardDir, 'root.board.json'), nodes });

  it('a repo or folder node is a PLACE, a file node a FILE; a path that does not resolve is on the map as missing; what is not a path is not invented', async () => {
    const r = await rig();
    const repo = folder('dev/Repo');
    const doc = file('Documents/Novel.docx');
    r.boards.push(board(r, [
      { id: 's1_repo', kind: 'store.repo', name: 'REPO', path: '%ROOT%/dev/Repo' },
      { id: 'u1_agent', kind: 'agent.code', name: 'AGENT', cwd: repo, launch: 'popout' },
      { id: 'f1_doc', kind: 'file.document', name: 'NOVEL', path: doc },
      { id: 's2_gone', kind: 'store.folder', name: 'GONE', path: join(disk.root, 'dev/Vanished') },
      { id: 'f2_gone', kind: 'file.exe', name: 'TOOL', path: join(disk.root, 'dev/Repo/tool.exe') },
      // Bound, but not to a path: a document behind a URL, a glob, a room, a link, a note.
      { id: 'f3_online', kind: 'file.document', name: 'ONLINE', url: 'https://example.com/a.docx' },
      { id: 'a1_jar', kind: 'file.artifact', name: 'JAR', glob: join(disk.root, 'dev/Repo/build/libs/*.jar') },
      { id: 'd1_room', kind: 'drive.room', name: 'ROOM', boardFile: 'gameos/room.board.json', engraving: 'GAMEOS' },
      { id: 'l1_link', kind: 'link.url', name: 'LINK', url: 'https://example.com' },
      { id: 'n1_note', kind: 'note.silk', name: 'NOTE', text: 'HELLO' },
      // A wallpaper is a face, not what the node points at.
      { id: 'n2_note', kind: 'note.silk', name: 'NOTE', text: 'HI', image: join(disk.root, 'dev/Repo/art.png') },
      // A variable nobody set, and a relative path: not paths the map can hold.
      { id: 's3_var', kind: 'store.folder', name: 'VAR', path: '%NOT_SET_ANYWHERE_AT_ALL%/x' },
      { id: 's4_rel', kind: 'store.folder', name: 'REL', path: 'relative/folder' },
      // Built output is on a moon: the terrain has no slot for it.
      { id: 'f4_built', kind: 'file.exe', name: 'BUILT', path: join(disk.root, 'dev/Repo/build/bin/player.exe') }
    ]));
    expect(r.entries()).toEqual([]);
    await r.begin();

    const all = r.entries();
    expect(all.map((e) => e.path).sort()).toEqual([repo, doc, join(disk.root, 'dev/Vanished'), join(disk.root, 'dev/Repo/tool.exe')].map(norm).sort());
    // Two nodes on one path: both ids. The repo is a place.
    expect(r.entry(repo)).toMatchObject({ dir: true, nodes: ['s1_repo', 'u1_agent'] });
    expect(r.entry(repo)).not.toHaveProperty('missing');
    // A file node is a file.
    expect(r.entry(doc)).toMatchObject({ nodes: ['f1_doc'] });
    expect(r.entry(doc)).not.toHaveProperty('dir');
    expect(r.entry(doc)).not.toHaveProperty('missing');
    // Missing, and there: a folder node that is gone is still a place; a file node that is gone still a file.
    expect(r.entry(join(disk.root, 'dev/Vanished'))).toMatchObject({ missing: true, dir: true, nodes: ['s2_gone'] });
    expect(r.entry(join(disk.root, 'dev/Repo/tool.exe'))).toMatchObject({ missing: true, nodes: ['f2_gone'] });
    expect(r.entry(join(disk.root, 'dev/Repo/tool.exe'))).not.toHaveProperty('dir');
    // No stamp was made up for any of them: nobody has touched them.
    for (const e of all) { expect(e).not.toHaveProperty('agentAt'); expect(e).not.toHaveProperty('youAt'); }
    // And what could not be put there is said, in words.
    expect(r.sources.stats()).toMatchObject({ nodes: 5, unbound: 2 });
    expect(r.log).toContain(`1 board node path(s) are on a moon (build output, downloads, media) and have no slot on the map: ${norm(join(disk.root, 'dev/Repo/build/bin/player.exe'))}`);
    expect(r.log).toContain('2 board node(s) point at something that is not a path the map can hold (not absolute, or a variable that is not set)');
  });

  it('the map follows board edits: seen by a watch on the board file, a node rebound or removed moves its id, and a path once on the map stays', async () => {
    const r = await rig();
    const one = file('Documents/One.md');
    const two = file('Documents/Two.md');
    const gone = join(disk.root, 'dev/Vanished');
    r.boards.push(board(r, [
      { id: 'f1_doc', kind: 'file.document', name: 'DOC', path: one },
      { id: 's2_gone', kind: 'store.folder', name: 'GONE', path: gone }
    ]));
    await r.begin();
    expect(r.entry(one)).toMatchObject({ nodes: ['f1_doc'] });
    const slot = r.entry(one)!.slot;

    // The board is edited (the command bus, an agent, a hand: all end as the file on disk changing).
    r.boards[0] = board(r, [{ id: 'f1_doc', kind: 'file.document', name: 'DOC', path: two }]);
    const boardFile = file('dev/SkynetOS/board/root.board.json', '{}');
    r.watches.get(norm(r.boardDir))!.changed(boardFile);
    await r.pass(1000);
    expect(r.entry(two)).toMatchObject({ nodes: ['f1_doc'] });
    // The old path keeps its slot and loses the id; the folder whose node was deleted is still there, still missing, bound to nothing.
    expect(r.entry(one)).toEqual({ slot, path: norm(one), lastUsed: T0, useCount: 1 });
    expect(r.entry(gone)).toMatchObject({ missing: true });
    expect(r.entry(gone)).not.toHaveProperty('nodes');
    expect(r.sources.stats().nodes).toBe(1);
  });

  it('a board that cannot be read keeps the nodes it had, says so, and is tried again by itself; a room that is gone takes its nodes with it', async () => {
    const r = await rig();
    const one = file('Documents/One.md');
    const two = file('Documents/Two.md');
    const room = file('Documents/Room.md');
    r.boards.push(board(r, [{ id: 'f1_doc', kind: 'file.document', name: 'DOC', path: one }]));
    r.boards.push({ id: 'storyos', nodes: [{ id: 'f9_room', kind: 'file.document', name: 'ROOM', path: room }] });
    await r.begin();
    expect(r.entry(room)).toMatchObject({ nodes: ['f9_room'] });

    // Caught half-written.
    const good = r.boards[0]!;
    r.boards[0] = { id: 'root', error: 'Unexpected end of JSON input' };
    r.sources.boardsChanged();
    await r.pass(1000);
    expect(r.entry(one)).toMatchObject({ nodes: ['f1_doc'] });
    expect(r.entry(room)).toMatchObject({ nodes: ['f9_room'] });
    expect(r.log).toContain('could not read root (Unexpected end of JSON input): the map keeps the nodes it had for it');
    // Readable again, and edited meanwhile: nobody tells it, and five seconds later it has read it.
    r.boards[0] = board(r, [{ id: 'f1_doc', kind: 'file.document', name: 'DOC', path: two }]);
    void good;
    await r.pass(6000);
    expect(r.entry(two)).toMatchObject({ nodes: ['f1_doc'] });
    expect(r.entry(one)).not.toHaveProperty('nodes');

    // The room is deleted.
    r.boards.pop();
    r.sources.boardsChanged();
    await r.pass(1000);
    expect(r.entry(room)).not.toHaveProperty('nodes');

    // Even the list of boards could not be read: nothing changes, and it is said.
    const blind = await rig({ boards: () => Promise.reject(new Error('EIO')) });
    await blind.begin();
    expect(blind.log).toContain('the boards could not be read (EIO): the map keeps the nodes it had');
    expect(blind.entries()).toEqual([]);
  });

  it('reads a node only by the one definition of what it points at, and never takes an id that is not a board node\'s', () => {
    const { list, unbound } = bindingsOf([
      { id: 's1', kind: 'store.repo', path: 'C:\\dev\\Thing\\' },
      { id: 's2', kind: 'store.explorer', path: 'C:/dev/Thing', restPath: 'C:/dev/Thing/maps' },
      { id: 'p1', kind: 'service.process', startCommand: 'npm run dev', cwd: 'C:/dev/Thing' },
      { id: 't1', kind: 'task.scheduled', schedule: '0 22 * * *', action: {}, journalVault: '//nas/share/Vault' },
      { id: 't2', kind: 'task.scheduled', schedule: '0 22 * * *', action: {} },
      { id: 'x1', kind: 'file.exe', path: 'C:/dev/Thing/../Other/run.exe' },
      { id: 'Not An Id', kind: 'store.repo', path: 'C:/dev/Elsewhere' },
      { id: 'k1', kind: 'a.kind.from.the.future', path: 'C:/dev/Elsewhere' },
      { kind: 'store.repo', path: 'C:/dev/Elsewhere' },
      null as never, 'junk' as never
    ], (raw) => raw);
    expect(list).toEqual([
      { path: 'c:/dev/thing', nodes: ['s1', 's2', 'p1'], dir: true },
      { path: '//nas/share/vault', nodes: ['t1'], dir: true }
    ]);
    // `..` is refused, as the board itself refuses it.
    expect(unbound).toBe(1);
  });
});

/* ────────────────────────── what is watched, and what is polled ────────────────────────── */

describe('where changes are looked for', () => {
  it('one native watch per place the map has, on local fixed disks only: never the profile itself, nothing nested, twelve at most', async () => {
    const r = await rig();
    const repo = folder('dev/Repo');
    mkdirSync(join(repo, '.git'));
    const other = folder('dev/Other');
    mkdirSync(join(other, '.git'));
    const notes = folder('OneDrive/Notes');
    // A repo the store found by itself: an agent touched a file in it.
    r.store.pinFor(file('dev/Other/src/a.ts'), T0 - 1000);
    expect(r.store.repoRoots()).toContain(norm(other));
    r.boards.push({ id: 'root', nodes: [
      { id: 's1_repo', kind: 'store.repo', name: 'R', path: repo },
      { id: 's2_inner', kind: 'store.folder', name: 'I', path: folder('dev/Repo/docs') },
      { id: 's3_cloud', kind: 'store.folder', name: 'C', path: notes },
      { id: 'u1_home', kind: 'agent.code', name: 'H', cwd: disk.root, launch: 'popout' },
      { id: 'u2_drive', kind: 'agent.audit', name: 'D', cwd: 'C:/' },
      { id: 's4_gone', kind: 'store.folder', name: 'G', path: join(disk.root, 'dev/Vanished') }
    ] });
    await r.seeing();
    // The repo node's folder, the repo the store found, and the boards' own folder. The inner folder is inside one already watched.
    expect(r.sources.stats().watching.sort()).toEqual([norm(other), norm(repo), norm(r.boardDir)].sort());
    const refused = r.sources.stats().unwatched;
    expect(refused).toContainEqual({ root: norm(disk.root), why: 'only a dev root, or a folder inside a trusted root, is watched' });
    // RESTATED (review 4, 2026-11-30): the node bound to a DRIVE used to be on the map and refused only as a place to
    // watch. A drive is outside every trusted root, so its node is not a place at all now: it is left off the map, the disk
    // is not asked about it, and it is counted and said by the node's id (test/review4-paths.test.ts holds the rule).
    expect(refused.map((u) => u.root)).not.toContain('c:');
    expect(r.store.onMap('C:/')).toBe(false);
    expect(r.sources.stats().skipped).toBe(1);
    expect(r.log).toContain('1 board node path(s) are not places and are left off the map: 1 outside the trusted folders (nodes u2_drive)');
    expect(refused).toContainEqual({ root: norm(notes), why: 'it is not on a local fixed disk: its files on the map are polled every five seconds' });
    // A drive is never a place to watch; a folder that is not there is not one either (it is on the map, missing).
    expect([...r.watches.keys()].some((k) => k === 'c:' || k.endsWith('vanished'))).toBe(false);

    // What a watch reports is a change seen on disk like any other.
    const f = file('dev/Repo/src/typed.ts');
    r.watches.get(norm(repo))!.changed(`${norm(repo)}/src\\typed.ts`);
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ youAt: T0 });

    // A node bound to the dev root itself: one watch stands for everything under it, and the others are closed.
    (r.boards[0] as unknown as { nodes: Record<string, unknown>[] }).nodes.push({ id: 'u3_dev', kind: 'agent.code', name: 'P', cwd: join(disk.root, 'dev'), launch: 'popout' });
    r.sources.boardsChanged();
    await r.pass(1000);
    expect(r.sources.stats().watching).toEqual([norm(join(disk.root, 'dev'))]);
    expect(r.closed.sort()).toEqual([norm(other), norm(repo), norm(r.boardDir)].sort());

    // Windows takes a watch away (the folder was renamed): said, and opened again at the next plan.
    r.watches.get(norm(join(disk.root, 'dev')))!.failed('EPERM: operation not permitted');
    expect(r.sources.stats().watching).toEqual([]);
    expect(r.log).toContain(`${norm(join(disk.root, 'dev'))} is no longer watched: EPERM: operation not permitted`);
    await r.pass(PLAN_EVERY * SOURCES_LOOK_MS);
    expect(r.sources.stats().watching).toEqual([norm(join(disk.root, 'dev'))]);

    // Stopped: every watch is closed and no look is left.
    r.sources.stop();
    expect(r.watches.size).toBe(0);
    expect(r.tickers).toEqual([]);
  });

  it('watches at most twelve places, and says which it does not', async () => {
    const r = await rig();
    const nodes = Array.from({ length: MAX_WATCH_ROOTS + 3 }, (_, i) => ({ id: `s${i}_folder`, kind: 'store.folder', name: `F${i}`, path: folder(`Places/place-${String(i).padStart(2, '0')}`) }));
    r.boards.push({ id: 'root', nodes });
    await r.begin();
    const stats = r.sources.stats();
    expect(stats.watching).toHaveLength(MAX_WATCH_ROOTS);
    expect(stats.unwatched.filter((u) => u.why === `at most ${MAX_WATCH_ROOTS} places are watched`)).toHaveLength(4);
    // All fifteen are on the map all the same.
    expect(r.entries().filter((e) => e.nodes?.length === 1)).toHaveLength(MAX_WATCH_ROOTS + 3);
  });

  it('with no watch to open, nothing is watched and nothing breaks: the board\'s own watcher and the poll still feed it', async () => {
    const r = await rig({ watch: undefined });
    r.boards.push({ id: 'root', nodes: [{ id: 's1_repo', kind: 'store.repo', name: 'R', path: folder('dev/Repo') }] });
    await r.seeing();
    expect(r.sources.stats().watching).toEqual([]);
    const f = file('dev/Repo/src/a.ts');
    r.store.pinFor(f, T0 - 1000);
    // `files:changed` from services/watchers.ts arrives as a path.
    r.sources.diskChange(f.replace(/\//g, '\\'));
    await r.pass(SETTLE);
    expect(r.entry(f)).toMatchObject({ youAt: T0 });
  });

  it('a network or OneDrive path is POLLED every five seconds, by modified time: files already on the map, and files a node is bound to wherever they lie', async () => {
    const r = await rig();
    const note = file('OneDrive/Notes/idea.md');
    const novel = file('Documents/Novel.docx');
    const unseen = file('OneDrive/Notes/unseen.md');
    r.store.pinFor(note, T0 - 60_000);
    const boardFile = file('dev/SkynetOS/board/root.board.json', '{}');
    r.boards.push({ id: 'root', file: boardFile, nodes: [{ id: 'f1_doc', kind: 'file.document', name: 'N', path: novel }] });
    await r.seeing();
    // The first look only learns what is there.
    await r.pass(POLL_EVERY * SOURCES_LOOK_MS);
    expect(r.sources.stats()).toMatchObject({ polled: 3, pending: 0 });
    await r.pass(POLL_EVERY * SOURCES_LOOK_MS);
    expect(r.sources.stats().pending).toBe(0);

    // He saves both. Nothing reports it: the next poll finds the times moved, and the change is dated by them.
    const saved = r.clock.now + 2000;
    for (const p of [note, novel, unseen]) utimesSync(p, saved / 1000, saved / 1000);
    await r.pass(2 * POLL_EVERY * SOURCES_LOOK_MS + SETTLE);
    expect(r.entry(note)).toMatchObject({ youAt: saved });
    expect(r.entry(novel)).toMatchObject({ youAt: saved, nodes: ['f1_doc'] });
    // The limit, as the module says it: on such a disk a file the map has never seen is not discovered.
    expect(r.store.onMap(unseen)).toBe(false);

    // The board file is looked at the same way: edited with nothing watching, the nodes follow within a poll.
    const second = file('Documents/Second.docx');
    r.boards[0] = { id: 'root', file: boardFile, nodes: [{ id: 'f1_doc', kind: 'file.document', name: 'N', path: second }] };
    const edited = r.clock.now + 1000;
    utimesSync(boardFile, edited / 1000, edited / 1000);
    await r.pass(2 * POLL_EVERY * SOURCES_LOOK_MS);
    expect(r.entry(second)).toMatchObject({ nodes: ['f1_doc'] });
    expect(r.entry(novel)).not.toHaveProperty('nodes');
  });

  it('the real watch reports NAMES from a real folder, and the real stat says what is there, what is not, and nothing more', async () => {
    const root = folder('Real');
    mkdirSync(join(root, 'src'));
    const seen: string[] = [];
    const watch = nativeWatch(root, (path) => { seen.push(norm(path)); }, () => undefined);
    expect(watch).not.toBeNull();
    const target = join(root, 'src', 'written.ts');
    writeFileSync(target, 'one');
    const until = Date.now() + 15_000;
    while (!seen.includes(norm(target)) && Date.now() < until) await new Promise((done) => setTimeout(done, 25));
    watch!.close();
    expect(seen).toContain(norm(target));
    expect(await diskStat(target)).toMatchObject({ dir: false });
    expect(await diskStat(join(root, 'src'))).toMatchObject({ dir: true });
    expect(await diskStat(join(root, 'src', 'never.ts'))).toBeNull();
    // A folder that is not there cannot be watched, and says so by returning nothing.
    expect(nativeWatch(join(root, 'nowhere'), () => undefined, () => undefined)).toBeNull();
  }, 20_000);
});

/* ────────────────────────── held in the source ────────────────────────── */

describe('the module, as written', () => {
  const source = read('src/main/services/workbench-sources.ts');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('imports no Electron: the store is a type to it, and the real services are fetched only by `startWorkbenchSources`', () => {
    const imports = [...source.matchAll(/^import (type )?.* from '([^']+)';$/gm)].map((m) => `${m[1] ?? ''}${m[2]}`);
    expect(imports.sort()).toEqual([
      '@shared/globe-atlas.js', '@shared/node-fields.js', '@shared/usage.js', '@shared/workbench-slots.js',
      'node:fs', 'node:os', 'node:path', 'type @shared/types.js', 'type ./globe-atlas-store.js'
    ].sort());
    expect(code).not.toMatch(/from 'electron'|webContents|ipcMain|BrowserWindow|\.send\(/);
    const start = code.slice(code.indexOf('export async function startWorkbenchSources'));
    for (const real of ['./globe-atlas-store.js', './settings.js', './watchers.js', './board-store.js', './target-resolver.js']) expect(start).toContain(`import('${real}')`);
    // The polling rule is the board watcher's own, and its events are taken as they are.
    expect(start).toContain('polled: (path) => watchers.usePolling(path),');
    expect(start).toContain('watchers.onFileChanged((event) => sources.diskChange(event.path))');
  });

  it('has no list of generated folders of its own: `.git`, and the atlas\'s classifier', () => {
    expect(code).not.toMatch(/node_modules|__pycache__|\bcoverage\b|\bdist\b|\.parcel-cache|\.pytest_cache|\.vite\b|\.turbo\b/);
    expect(code).toContain('return /(^|\\/)\\.git(\\/|$)/.test(p) || moonOf(p) !== undefined;');
  });

  it('opens nothing but a board file: a transcript is known by its name, and no file\'s contents are read to decide whose it is', () => {
    expect(code.match(/readFile/g)).toHaveLength(1);
    expect(code).toMatch(/JSON\.parse\(await fsp\.readFile\(file, 'utf8'\)\)/);
    expect(code).not.toMatch(/readFileSync|createReadStream|openSync|\.read\(/);
    const transcripts = code.slice(code.indexOf("join(homedir(), '.claude', 'projects')"));
    expect(transcripts).toContain("if (!key.endsWith('.jsonl') || !key.startsWith(`${projects}/`)) return;");
    expect(transcripts).toContain('sources.transcriptWritten(project)');
  });

  it('approves nothing and removes nothing: no delete, no kill, no release of a slot, no answer to anyone', () => {
    expect(code).not.toMatch(/unlink|rmSync|\brm\(|\.release\(|kill\(|writeFile|approve|answer\(/i);
  });

  it('is not started without the agent feed: a map that called an agent\'s write his would be a lie', () => {
    const index = read('src/main/index.ts');
    const feed = read('src/main/services/activity-feed.ts');
    const started = /startWorkbenchSources\(/.test(index);
    const fed = /noteAgentAccesses\(accesses\)/.test(feed);
    // Either neither is wired yet, or both are: `consume` hands over EVERY access before the scheduler drops any.
    expect(started ? fed : true, 'index.ts starts the sources but activity-feed.ts `consume` does not call noteAgentAccesses(accesses)').toBe(true);
  });
});
