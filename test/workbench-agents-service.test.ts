/**
 * Which agent is where: main's service (src/main/services/workbench-agents.ts), run with fakes for
 * everything outside it and, at the end, with the REAL hook endpoint over loopback.
 *
 * Held here: the join of hooks with the session list, the roster and the feed; that a session
 * started outside SkynetOS is read from the feed and marked `transcript`; that a report is sent on
 * change and at most four times a second; that time alone moves it; and that nothing of a hook's
 * payload reaches a report.
 *
 * Sessions, names and folders below are made up for the tests. Time is a fake clock.
 */

import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentsReport } from '@shared/workbench-agents.js';
import { ENDED_KEEP_MS, TRANSCRIPT_WORKING_MS, hallmarkOfKey, type HookFact } from '@shared/workbench-agents-build.js';
import { createClaudeHooks, type ClaudeHooks } from '../src/main/services/claude-hooks.js';
import {
  AGENTS_EMIT_MS, AGENTS_LOOK_MS, createWorkbenchAgents,
  type FeedSession, type LaunchedSession, type RosterName, type WorkbenchAgents
} from '../src/main/services/workbench-agents.js';

const T0 = 1_800_000_000_000;
const ROW = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONV = 'cccccccc-0000-4000-8000-000000000001';
const OUTSIDE = 'dddddddd-0000-4000-8000-000000000001';

interface World {
  agents: WorkbenchAgents;
  reports: AgentsReport[];
  clock: { now: number };
  sessions: LaunchedSession[];
  feed: FeedSession[];
  roster: RosterName[];
  calls: { launched: number; feed: number; roster: number };
  forgotten: string[];
  logs: string[];
  timers(): number;
  advance(ms: number): void;
  listen(): () => void;
  fail: { launched: boolean; feed: boolean; roster: boolean; listening: boolean };
}

function session(over: Partial<LaunchedSession> = {}): LaunchedSession {
  return {
    id: ROW, boardId: 'root', nodeId: 'u_made_up', nodeName: 'CC-MADE-UP', mode: 'embedded', cwd: 'C:\\dev\\made-up',
    claudeSessionId: CONV, startedAt: new Date(T0 - 60_000).toISOString(), state: 'running', ...over
  };
}

function world(): World {
  const clock = { now: T0 };
  const pending: { id: number; at: number; fn: () => void }[] = [];
  let seq = 0;
  const w = {
    reports: [] as AgentsReport[],
    clock,
    sessions: [] as LaunchedSession[],
    feed: [] as FeedSession[],
    roster: [{ boardId: 'root', nodeId: 'u_made_up', name: 'CC-MADE-UP' }] as RosterName[],
    calls: { launched: 0, feed: 0, roster: 0 },
    forgotten: [] as string[],
    logs: [] as string[],
    fail: { launched: false, feed: false, roster: false, listening: true },
    timers: () => pending.length,
    advance(ms: number): void {
      const end = clock.now + ms;
      for (;;) {
        pending.sort((a, b) => a.at - b.at || a.id - b.id);
        const next = pending[0];
        if (!next || next.at > end) break;
        pending.shift();
        clock.now = next.at;
        next.fn();
      }
      clock.now = end;
    }
  };
  const agents = createWorkbenchAgents({
    now: () => clock.now,
    launched: () => { w.calls.launched++; if (w.fail.launched) throw new Error('no list'); return w.sessions; },
    feed: () => { w.calls.feed++; if (w.fail.feed) throw new Error('no feed'); return w.feed; },
    roster: () => { w.calls.roster++; if (w.fail.roster) throw new Error('no boards'); return w.roster; },
    trustedRoots: () => ['c:/dev', 'c:/users/tester'],
    // 2026-11-30: where an orb sits is a place the disk confirms (services/path-admit.ts), or nothing. Here the disk says yes
    // to every path under the roots; test/review3-claims.test.ts holds the cases where it says no.
    admit: () => true,
    hooksListening: () => w.fail.listening,
    forget: (id) => { w.forgotten.push(id); },
    setTimer: (fn, ms) => { const id = ++seq; pending.push({ id, at: clock.now + ms, fn }); return id; },
    clearTimer: (handle) => { const i = pending.findIndex((t) => t.id === handle); if (i >= 0) pending.splice(i, 1); },
    log: (line) => { w.logs.push(line); }
  });
  return { ...w, agents, listen: () => agents.onReport((report) => { w.reports.push(report); }) };
}

const hook = (event: HookFact['event'], at: number, more: Partial<HookFact> = {}): HookFact => ({ session: ROW, event, at, ...more });
const last = (w: World): AgentsReport => w.reports[w.reports.length - 1]!;

describe('when a report is sent', () => {
  it('nothing is built while nobody listens; the first to listen is told how things stand at once', () => {
    const w = world();
    w.sessions.push(session());
    w.agents.hook(hook('UserPromptSubmit', T0));
    w.agents.poke();
    w.advance(10_000);
    expect(w.calls.launched).toBe(0);
    expect(w.timers()).toBe(0);
    w.listen();
    expect(w.reports).toHaveLength(1);
    expect(last(w).orbs.map((o) => [o.label, o.state])).toEqual([['CC-MADE-UP', 'working']]);
  });

  it('a hook is folded in at once: the wait is on the report, with the tool\'s name', () => {
    const w = world();
    w.sessions.push(session());
    w.listen();
    w.advance(400);
    w.agents.hook(hook('UserPromptSubmit', w.clock.now, { claude: CONV, cwd: 'c:/dev/made-up' }));
    w.advance(400);
    w.agents.hook(hook('PermissionRequest', w.clock.now, { tool: 'Bash' }));
    expect(last(w)).toEqual({
      v: 1, at: T0 + 800, hooks: 'on',
      orbs: [{
        id: CONV, label: 'CC-MADE-UP', node: 'u_made_up', hallmark: hallmarkOfKey('u_made_up'), state: 'waiting',
        wait: { since: T0 + 800, kind: 'permission', tool: 'Bash' }, source: 'hook', console: true, at: 'c:/dev/made-up', heardAt: T0 + 800
      }]
    });
    w.advance(400);
    w.agents.hook(hook('PostToolUse', w.clock.now, { tool: 'Bash' }));
    expect(last(w).orbs[0]).toMatchObject({ state: 'working' });
    expect(last(w).orbs[0]!.wait).toBeUndefined();
  });

  it('at most four a second however fast hooks arrive, and the last word is always delivered', () => {
    const w = world();
    w.sessions.push(session());
    w.listen();
    const before = w.reports.length;
    for (let i = 0; i < 100; i++) {
      w.advance(10);
      w.agents.hook(hook(i % 2 === 0 ? 'UserPromptSubmit' : 'Stop', w.clock.now));
    }
    const inTheSecond = w.reports.length - before;
    expect(inTheSecond).toBeGreaterThanOrEqual(2);
    expect(inTheSecond).toBeLessThanOrEqual(Math.ceil(1000 / AGENTS_EMIT_MS) + 1);
    for (let i = 1; i < w.reports.length; i++) expect(w.reports[i]!.at - w.reports[i - 1]!.at).toBeGreaterThanOrEqual(AGENTS_EMIT_MS);
    w.agents.hook(hook('PermissionRequest', w.clock.now, { tool: 'Edit' }));
    w.advance(AGENTS_EMIT_MS);
    expect(last(w).orbs[0]).toMatchObject({ state: 'waiting', wait: { kind: 'permission', tool: 'Edit' } });
  });

  it('on change only: looking again, and being poked, sends nothing when nothing differs', () => {
    const w = world();
    w.sessions.push(session());
    w.agents.hook(hook('UserPromptSubmit', T0));
    w.listen();
    for (let i = 0; i < 50; i++) { w.agents.poke(); w.advance(200); }
    w.agents.hook(hook('PostToolUse', w.clock.now));
    w.advance(1000);
    expect(w.reports).toHaveLength(1);
    expect(w.calls.launched).toBeGreaterThan(5);
  });

  it('time alone moves it: a transcript gone quiet becomes unknown with nothing arriving', () => {
    const w = world();
    w.feed.push({ id: OUTSIDE, lastSeen: T0 });
    w.listen();
    expect(last(w).orbs).toEqual([{ id: OUTSIDE, hallmark: hallmarkOfKey(OUTSIDE), state: 'working', source: 'transcript', heardAt: T0 }]);
    w.advance(TRANSCRIPT_WORKING_MS + AGENTS_LOOK_MS);
    expect(w.reports).toHaveLength(2);
    expect(last(w).orbs[0]).toMatchObject({ id: OUTSIDE, state: 'unknown', source: 'transcript' });
  });

  it('a listener that leaves takes the timers with it, and the next one is told everything again', () => {
    const w = world();
    w.sessions.push(session());
    const leave = w.listen();
    expect(w.timers()).toBe(1);
    leave();
    expect(w.timers()).toBe(0);
    w.advance(5000);
    expect(w.reports).toHaveLength(1);
    w.listen();
    expect(w.reports).toHaveLength(2);
    w.agents.stop();
    expect(w.timers()).toBe(0);
    w.agents.hook(hook('PermissionRequest', w.clock.now, { tool: 'Bash' }));
    w.advance(5000);
    expect(w.reports).toHaveLength(2);
  });

  it('one listener that throws does not cost the others their report', () => {
    const w = world();
    w.sessions.push(session());
    w.agents.onReport(() => { throw new Error('a window went away'); });
    w.listen();
    w.agents.hook(hook('UserPromptSubmit', w.clock.now));
    w.advance(AGENTS_EMIT_MS);
    expect(last(w).orbs[0]!.state).toBe('working');
    expect(w.logs.join('\n')).toContain('a window went away');
  });
});

describe('sessions SkynetOS started', () => {
  it('a session in its own window reports by transcript, has no tab, and makes hooks partial', () => {
    const w = world();
    const popRow = 'aaaaaaaa-0000-4000-8000-0000000000ff';
    const popConv = 'cccccccc-0000-4000-8000-0000000000ff';
    w.sessions.push(session(), session({ id: popRow, nodeId: 'u_popout', nodeName: 'CC-POPOUT', mode: 'popout', claudeSessionId: popConv, cwd: 'C:\\dev\\popout' }));
    w.roster.push({ boardId: 'root', nodeId: 'u_popout', name: 'CC-POPOUT' });
    w.feed.push({ id: popConv, lastSeen: T0 - 1000 });
    w.agents.hook(hook('UserPromptSubmit', T0));
    w.listen();
    expect(last(w).hooks).toBe('partial');
    const popout = last(w).orbs.find((o) => o.id === popConv)!;
    expect(popout).toEqual({ id: popConv, label: 'CC-POPOUT', node: 'u_popout', hallmark: hallmarkOfKey('u_popout'), state: 'working', source: 'transcript', at: 'c:/dev/popout', heardAt: T0 - 1000 });
    // The feed's session and the launched one are the same agent, not two.
    expect(last(w).orbs).toHaveLength(2);
  });

  it('is named as the roster names its node; the roster is read when a session is first seen, never per report', () => {
    const w = world();
    w.roster.push({ boardId: 'gameos', nodeId: 'u_restored', name: 'CC-RESTORED' });
    // Re-adopted after a restart: the session list has the node's id where its name should be.
    w.sessions.push(session({ id: 'aaaaaaaa-0000-4000-8000-000000000002', boardId: 'gameos', nodeId: 'u_restored', nodeName: 'u_restored', claudeSessionId: 'cccccccc-0000-4000-8000-000000000002' }));
    w.sessions.push(session({ id: 'aaaaaaaa-0000-4000-8000-000000000003', boardId: 'gameos', nodeId: 'u_left_the_board', nodeName: 'u_left_the_board', claudeSessionId: 'cccccccc-0000-4000-8000-000000000003' }));
    w.listen();
    const byNode = Object.fromEntries(last(w).orbs.map((o) => [o.node, o.label]));
    expect(byNode).toEqual({ u_restored: 'CC-RESTORED', u_left_the_board: undefined });
    for (let i = 0; i < 20; i++) { w.agents.hook(hook(i % 2 ? 'Stop' : 'UserPromptSubmit', w.clock.now, { session: 'aaaaaaaa-0000-4000-8000-000000000002' })); w.advance(300); }
    expect(w.calls.roster).toBe(1);
    w.sessions.push(session());
    w.advance(AGENTS_LOOK_MS);
    expect(w.calls.roster).toBe(2);
    expect(last(w).orbs.map((o) => o.label)).toContain('CC-MADE-UP');
  });

  it('a roster that cannot be read costs the name, not the agent', () => {
    const w = world();
    w.fail.roster = true;
    w.sessions.push(session());
    w.listen();
    expect(last(w).orbs[0]).toMatchObject({ id: CONV, label: 'CC-MADE-UP', node: 'u_made_up' });
  });

  it('when it stops it has ended, keeps its place ten minutes, then goes, and the endpoint is told to forget it', () => {
    const w = world();
    w.sessions.push(session());
    w.agents.hook(hook('PermissionRequest', T0, { tool: 'Bash' }));
    w.agents.touched([{ session: CONV, path: 'C:\\dev\\made-up\\src\\a.ts', at: T0 - 5 }]);
    w.listen();
    expect(last(w).orbs[0]).toMatchObject({ state: 'waiting', at: 'c:/dev/made-up/src/a.ts', atSince: T0 - 5 });
    w.advance(2000);
    w.sessions[0] = session({ state: 'exited' });
    w.agents.poke();
    w.advance(AGENTS_EMIT_MS);
    expect(last(w).orbs[0]).toMatchObject({ state: 'ended', at: 'c:/dev/made-up/src/a.ts' });
    expect(last(w).orbs[0]!.wait).toBeUndefined();
    // The session manager forgets it long before the ring is due to go.
    w.sessions.length = 0;
    w.advance(ENDED_KEEP_MS - 5000);
    expect(last(w).orbs).toHaveLength(1);
    expect(w.forgotten).toEqual([]);
    w.advance(10_000);
    expect(last(w).orbs).toEqual([]);
    expect(w.forgotten).toEqual([ROW]);
  });

  it('one that drops off the list without a word has ended, from the moment it was missed', () => {
    const w = world();
    w.sessions.push(session());
    w.agents.hook(hook('UserPromptSubmit', T0));
    w.listen();
    w.advance(3000);
    w.sessions.length = 0;
    w.advance(AGENTS_LOOK_MS);
    expect(last(w).orbs[0]).toMatchObject({ id: CONV, state: 'ended' });
  });

  it('a launch that failed was never anywhere, and is not shown', () => {
    const w = world();
    w.sessions.push(session({ state: 'error' }));
    w.listen();
    expect(last(w).orbs).toEqual([]);
  });

  it('a session the list still holds after its ten minutes here is not met again as new', () => {
    const w = world();
    w.sessions.push(session());
    w.listen();
    w.advance(2000);
    w.sessions[0] = session({ state: 'exited' });
    w.advance(AGENTS_LOOK_MS);
    expect(last(w).orbs[0]).toMatchObject({ state: 'ended' });
    // The list never lets go of it.
    w.advance(ENDED_KEEP_MS + 5000);
    expect(last(w).orbs).toEqual([]);
    w.advance(ENDED_KEEP_MS);
    expect(last(w).orbs).toEqual([]);
    expect(w.forgotten).toEqual([ROW]);
  });

  it('a folder outside the trusted roots is never where an orb sits', () => {
    const w = world();
    w.sessions.push(session({ cwd: 'D:\\elsewhere\\private' }));
    w.feed.push({ id: OUTSIDE, lastSeen: T0, cwd: 'C:\\Windows\\System32' });
    w.listen();
    for (const orb of last(w).orbs) expect('at' in orb).toBe(false);
  });
});

describe('what could not be read is said, in one line', () => {
  it('the endpoint is not listening', () => {
    const w = world();
    w.fail.listening = false;
    w.feed.push({ id: OUTSIDE, lastSeen: T0 });
    w.listen();
    expect(last(w).note).toMatch(/HOOK ENDPOINT IS NOT LISTENING/);
    expect(last(w).hooks).toBe('off');
    expect(last(w).orbs).toHaveLength(1);
  });

  it('the session list, or the feed', () => {
    const w = world();
    w.fail.launched = true;
    w.feed.push({ id: OUTSIDE, lastSeen: T0 });
    w.listen();
    expect(last(w).note).toMatch(/SESSION LIST COULD NOT BE READ/);
    expect(last(w).orbs).toHaveLength(1);
    w.fail.launched = false;
    w.fail.feed = true;
    w.sessions.push(session());
    w.advance(AGENTS_LOOK_MS);
    expect(last(w).note).toMatch(/TRANSCRIPT FEED COULD NOT BE READ/);
    expect(last(w).orbs.map((o) => o.id)).toEqual([CONV]);
    w.fail.feed = false;
    w.advance(AGENTS_LOOK_MS);
    expect('note' in last(w)).toBe(false);
  });
});

describe('which session an orb is', () => {
  it('finds a session SkynetOS started by the orb\'s id, and no other', () => {
    const w = world();
    w.sessions.push(session());
    w.feed.push({ id: OUTSIDE, lastSeen: T0 });
    w.listen();
    expect(w.agents.locate(CONV)).toEqual({ session: ROW, boardId: 'root', nodeId: 'u_made_up', console: true });
    expect(w.agents.locate(OUTSIDE)).toBeNull();
    expect(w.agents.locate('nobody')).toBeNull();
    // After a /clear the orb is the new conversation, and is still that session.
    const fresh = 'cccccccc-0000-4000-8000-000000000009';
    w.agents.hook(hook('UserPromptSubmit', w.clock.now, { claude: fresh }));
    expect(w.agents.locate(fresh)).toMatchObject({ session: ROW });
  });

  it('says whether a session waits by any id it goes by: the second witness for a deed that must not speak into a wait', () => {
    const w = world();
    w.sessions.push(session());
    w.feed.push({ id: OUTSIDE, lastSeen: T0 });
    w.listen();
    expect(w.agents.orbState(ROW)).toBe('unknown');
    w.agents.hook(hook('PermissionRequest', T0, { tool: 'Bash', claude: CONV }));
    for (const id of [ROW, CONV]) expect(w.agents.orbState(id)).toBe('waiting');
    // After a /clear the orb goes by a conversation the session list has never heard of: all three still find it.
    const fresh = 'cccccccc-0000-4000-8000-000000000009';
    w.agents.hook(hook('PermissionRequest', T0, { tool: 'Bash', claude: fresh }));
    for (const id of [ROW, CONV, fresh]) expect(w.agents.orbState(id)).toBe('waiting');
    w.agents.hook(hook('PostToolUse', T0 + 1, { tool: 'Bash' }));
    expect(w.agents.orbState(ROW)).toBe('working');
    expect(w.agents.orbState(OUTSIDE)).toBe('working');
    expect(w.agents.orbState('nobody')).toBeNull();
    expect(w.agents.orbState('')).toBeNull();
  });

  it('current() is the report as it stands, and sends nothing', () => {
    const w = world();
    w.sessions.push(session());
    w.agents.hook(hook('PermissionRequest', T0, { tool: 'Bash' }));
    const now = w.agents.current();
    expect(now.orbs[0]).toMatchObject({ id: CONV, state: 'waiting' });
    expect(w.reports).toEqual([]);
    expect(w.timers()).toBe(0);
  });
});

describe('from a real hook to a report', () => {
  const made: ClaudeHooks[] = [];
  afterEach(async () => { while (made.length) await made.pop()!.stop(); });

  it('a permission prompt posted over loopback is a waiting orb, and nothing of its payload is in the report', async () => {
    const w = world();
    w.sessions.push(session());
    const endpoint = createClaudeHooks({ now: () => w.clock.now, random: (n) => randomBytes(n), trustedRoots: () => ['c:/dev'], log: () => {} });
    made.push(endpoint);
    const port = await endpoint.start();
    endpoint.onEvent((fact) => { w.agents.hook(fact); });
    w.listen();
    const url = endpoint.hooksFor(ROW)!.hooks['PermissionRequest']![0]!.hooks[0]!.url;
    const body = JSON.stringify({
      session_id: CONV, cwd: 'C:\\dev\\made-up', hook_event_name: 'PermissionRequest', tool_name: 'Bash',
      tool_input: { command: 'curl https://example.invalid/?key=CANARY-do-not-keep', description: 'CANARY-do-not-keep' },
      permission_suggestions: [{ rules: [{ ruleContent: 'CANARY-do-not-keep' }] }]
    });
    // A quarter of a second after the first report, so this one is not held back by it.
    w.advance(AGENTS_EMIT_MS);
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(await res.text()).toBe('{}');
    expect(port).toBeGreaterThan(0);
    expect(w.reports).toHaveLength(2);
    expect(last(w).orbs).toEqual([{
      id: CONV, label: 'CC-MADE-UP', node: 'u_made_up', hallmark: hallmarkOfKey('u_made_up'), state: 'waiting',
      wait: { since: T0 + AGENTS_EMIT_MS, kind: 'permission', tool: 'Bash' }, source: 'hook', console: true, at: 'c:/dev/made-up', heardAt: T0 + AGENTS_EMIT_MS
    }]);
    expect(JSON.stringify(w.reports)).not.toContain('CANARY');
    expect(JSON.stringify(last(w))).not.toContain('curl');
  });
});
