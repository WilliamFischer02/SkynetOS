/**
 * The agents report, built (packages/shared/workbench-agents-build.ts; the contract:
 * packages/shared/workbench-agents.ts; docs/14-WORKBENCH-IDEAS § 9, § 10).
 *
 * Held here: the fold from hooks to a session's state; the join with what is known of sessions;
 * where each agent last touched; the wait (present exactly when it waits, and never invented from a
 * transcript); the order and the cap; whether hooks are on; the hallmark, and that it spreads over
 * the REAL roster (read from board/ in this repository).
 *
 * Session ids and names below are made up for the tests. The roster in the spread test is not: it is
 * every `agent.code` node on the boards as they are.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hash32 } from '@shared/globe-atlas.js';
import { AGENTS_MAX, AGENTS_VERSION, HALLMARKS, type AgentOrb, type AgentsReport } from '@shared/workbench-agents.js';
import {
  ENDED_KEEP_MS, TRANSCRIPT_WORKING_MS, WB_HOOK_EVENTS, WB_NOTICE_TYPES,
  agentsReportKey, buildAgentsReport, hallmarkOfKey, hallmarkOf, hookReduce,
  type AgentsInput, type HookEventName, type HookFact, type HookSession, type LaunchedFact
} from '@shared/workbench-agents-build.js';

const T0 = 1_800_000_000_000;
const ROW = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONV = 'cccccccc-0000-4000-8000-000000000001';

function fold(events: readonly (HookEventName | [HookEventName, Partial<HookFact>])[], step = 1000): HookSession {
  let s: HookSession | undefined;
  events.forEach((e, i) => {
    const [event, more] = typeof e === 'string' ? [e, {}] : e;
    s = hookReduce(s, { session: ROW, event, at: T0 + i * step, ...more });
  });
  return s!;
}

const input = (over: Partial<AgentsInput> = {}): AgentsInput => ({ now: T0, launched: [], hooks: [], seen: [], touches: [], heard: false, ...over });
const launched = (over: Partial<LaunchedFact> = {}): LaunchedFact => ({ session: ROW, claude: CONV, node: 'u_made_up', label: 'CC-MADE-UP', console: true, startedAt: T0 - 60_000, ...over });

describe('one session, as its hooks tell it', () => {
  it('a turn: working, waiting on a permission with the tool\'s name, working again, at rest, ended', () => {
    expect(fold(['UserPromptSubmit'])).toMatchObject({ state: 'working', since: T0 });
    const waiting = fold(['UserPromptSubmit', ['PermissionRequest', { tool: 'Bash' }]]);
    expect(waiting).toMatchObject({ state: 'waiting', since: T0 + 1000, wait: { since: T0 + 1000, kind: 'permission', tool: 'Bash' } });
    const ran = fold(['UserPromptSubmit', ['PermissionRequest', { tool: 'Bash' }], ['PostToolUse', { tool: 'Bash' }]]);
    expect(ran.state).toBe('working');
    expect(ran.wait).toBeUndefined();
    expect(fold(['UserPromptSubmit', 'Stop'])).toMatchObject({ state: 'idle', since: T0 + 1000 });
    expect(fold(['UserPromptSubmit', 'StopFailure']).state).toBe('idle');
    expect(fold(['UserPromptSubmit', 'Stop', 'SessionEnd'])).toMatchObject({ state: 'ended', since: T0 + 2000, heard: T0 + 2000 });
  });

  it('a wait clears the moment a result arrives, whether the tool ran or failed', () => {
    for (const after of ['PostToolUse', 'PostToolUseFailure', 'Stop', 'UserPromptSubmit'] as const) {
      const s = fold([['PermissionRequest', { tool: 'Edit' }], after]);
      expect(s.state, after).not.toBe('waiting');
      expect(s.wait, after).toBeUndefined();
    }
  });

  it('a question is a question, and a plan to approve is a permission', () => {
    expect(fold([['PreToolUse', { tool: 'AskUserQuestion' }]]).wait).toEqual({ since: T0, kind: 'question', tool: 'AskUserQuestion' });
    expect(fold([['PreToolUse', { tool: 'ExitPlanMode' }]]).wait).toEqual({ since: T0, kind: 'permission', tool: 'ExitPlanMode' });
    // The same question told a second way keeps the time of its first telling.
    expect(fold([['PreToolUse', { tool: 'AskUserQuestion' }], ['PermissionRequest', { tool: 'AskUserQuestion' }]]).wait).toEqual({ since: T0, kind: 'question', tool: 'AskUserQuestion' });
  });

  it('a tool about to run is work, and never the end of a wait', () => {
    expect(fold([['PreToolUse', { tool: 'Read' }]]).state).toBe('working');
    expect(fold(['PreToolUse']).state).toBe('working');
    const still = fold([['PermissionRequest', { tool: 'Bash' }], ['PreToolUse', { tool: 'Read' }]]);
    expect(still).toMatchObject({ state: 'waiting', heard: T0 + 1000, wait: { since: T0, kind: 'permission', tool: 'Bash' } });
  });

  it('the permission notification is the net: it raises a wait that was missed, and changes nothing that was not', () => {
    expect(fold(['UserPromptSubmit', 'Notification:permission_prompt']).wait).toEqual({ since: T0 + 1000, kind: 'permission' });
    const kept = fold([['PermissionRequest', { tool: 'Bash' }], 'Notification:permission_prompt']);
    expect(kept.wait).toEqual({ since: T0, kind: 'permission', tool: 'Bash' });
    // Parallel tools: another tool's result cleared a wait that is still on screen; the net puts it back.
    const back = fold([['PermissionRequest', { tool: 'Bash' }], ['PostToolUse', { tool: 'Read' }], 'Notification:permission_prompt']);
    expect(back).toMatchObject({ state: 'waiting', wait: { since: T0 + 2000, kind: 'permission' } });
  });

  it('a wait told again keeps its time and gains the tool\'s name; another tool is another wait', () => {
    expect(fold(['Notification:permission_prompt', ['PermissionRequest', { tool: 'Bash' }]]).wait).toEqual({ since: T0, kind: 'permission', tool: 'Bash' });
    expect(fold([['PermissionRequest', { tool: 'Bash' }], 'PermissionRequest']).wait).toEqual({ since: T0, kind: 'permission', tool: 'Bash' });
    expect(fold([['PermissionRequest', { tool: 'Bash' }], ['PermissionRequest', { tool: 'Edit' }]]).wait).toEqual({ since: T0 + 1000, kind: 'permission', tool: 'Edit' });
    // The state has been `waiting` throughout, since the first.
    expect(fold([['PermissionRequest', { tool: 'Bash' }], ['PermissionRequest', { tool: 'Edit' }]]).since).toBe(T0);
  });

  it('an elicitation is a wait for input, and closing it ends that wait and no other', () => {
    for (const open of ['Notification:elicitation_dialog', 'Notification:elicitation_url_dialog', 'Notification:agent_needs_input'] as const) {
      expect(fold(['UserPromptSubmit', open]).wait, open).toEqual({ since: T0 + 1000, kind: 'input' });
    }
    expect(fold(['Notification:elicitation_dialog', 'Notification:elicitation_complete']).state).toBe('working');
    expect(fold(['Notification:elicitation_dialog', 'Notification:elicitation_response']).state).toBe('working');
    expect(fold([['PermissionRequest', { tool: 'Bash' }], 'Notification:elicitation_complete']).wait).toEqual({ since: T0, kind: 'permission', tool: 'Bash' });
    // A permission asked while it waited for input is a new wait, not the old one renamed.
    expect(fold(['Notification:elicitation_dialog', ['PermissionRequest', { tool: 'Bash' }]]).wait).toEqual({ since: T0 + 1000, kind: 'permission', tool: 'Bash' });
  });

  it('a notification whose type could not be read is a sign of life and nothing more', () => {
    const s = fold(['UserPromptSubmit', 'Stop', 'Notification']);
    expect(s).toMatchObject({ state: 'idle', since: T0 + 1000, heard: T0 + 2000 });
    expect(fold(['Notification']).state).toBe('unknown');
  });

  it('remembers the newest conversation id and folder a hook named, and an event after the end is believed', () => {
    const s = fold([['UserPromptSubmit', { claude: CONV, cwd: 'c:/dev/a' }], 'Stop', ['UserPromptSubmit', { claude: 'cccccccc-0000-4000-8000-000000000002' }]]);
    expect(s).toMatchObject({ claude: 'cccccccc-0000-4000-8000-000000000002', cwd: 'c:/dev/a', state: 'working' });
    expect(fold(['SessionEnd', 'UserPromptSubmit']).state).toBe('working');
  });

  it('whatever the order of events: a wait is there exactly when it waits, and nothing but the listed keys is held', () => {
    const names: HookEventName[] = [...WB_HOOK_EVENTS, ...WB_NOTICE_TYPES.map((t) => `Notification:${t}` as HookEventName)];
    const tools = [undefined, 'Bash', 'Edit', 'AskUserQuestion', 'ExitPlanMode'];
    let seed = 0x5eed;
    const next = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    const allowed = ['session', 'claude', 'cwd', 'state', 'since', 'heard', 'wait'];
    for (let run = 0; run < 120; run++) {
      let s: HookSession | undefined;
      for (let i = 0; i < 40; i++) {
        const tool = tools[next(tools.length)];
        s = hookReduce(s, { session: ROW, event: names[next(names.length)]!, at: T0 + i * 100, ...(tool ? { tool } : {}) });
        expect((s.wait !== undefined)).toBe(s.state === 'waiting');
        expect(s.since).toBeLessThanOrEqual(s.heard);
        if (s.wait) expect(s.wait.since).toBeLessThanOrEqual(s.heard);
        for (const key of Object.keys(s)) expect(allowed).toContain(key);
      }
    }
  });
});

describe('the report: sessions SkynetOS started', () => {
  it('one orb, by its conversation id, with the node\'s name, its hallmark, its tab, and the wait its hooks told', () => {
    const hooks = [fold([['UserPromptSubmit', { claude: CONV, cwd: 'c:/dev/made-up' }], ['PermissionRequest', { tool: 'Bash' }]])];
    const report = buildAgentsReport(input({ now: T0 + 5000, launched: [launched()], hooks, heard: true }));
    expect(report).toEqual({
      v: AGENTS_VERSION,
      at: T0 + 5000,
      hooks: 'on',
      orbs: [{
        id: CONV, label: 'CC-MADE-UP', node: 'u_made_up', hallmark: hallmarkOfKey('u_made_up'), state: 'waiting',
        wait: { since: T0 + 1000, kind: 'permission', tool: 'Bash' }, source: 'hook', console: true, at: 'c:/dev/made-up',
        // The newest thing heard from it by any route: here its second hook.
        heardAt: T0 + 1000
      }]
    });
  });

  it('with no hook heard from it, it is read from its transcript: working while it writes, unknown after, never at rest and never waiting', () => {
    const at = (quiet: number): AgentOrb => buildAgentsReport(input({ launched: [launched({ console: false })], seen: [{ id: CONV, lastSeen: T0 - quiet }] })).orbs[0]!;
    expect(at(5_000)).toMatchObject({ id: CONV, state: 'working', source: 'transcript', label: 'CC-MADE-UP' });
    expect(at(TRANSCRIPT_WORKING_MS).state).toBe('working');
    expect(at(TRANSCRIPT_WORKING_MS + 1).state).toBe('unknown');
    expect(at(5 * 60_000).wait).toBeUndefined();
    expect(at(5_000).console).toBeUndefined();
    // Never seen by the feed at all: it is there, and nothing is claimed about it.
    expect(buildAgentsReport(input({ launched: [launched()] })).orbs[0]).toMatchObject({ state: 'unknown', source: 'transcript' });
  });

  it('a hook that has said nothing about state yet leaves the transcript to say it', () => {
    const hooks = [fold([['Notification', { claude: CONV }]])];
    const orb = buildAgentsReport(input({ launched: [launched()], hooks, seen: [{ id: CONV, lastSeen: T0 - 1000 }], heard: true })).orbs[0]!;
    expect(orb).toMatchObject({ state: 'working', source: 'hook' });
  });

  it('when its process has gone it has ended, whatever its hooks last said, and keeps its place ten minutes', () => {
    const hooks = [fold([['PermissionRequest', { tool: 'Bash' }]])];
    const touches = [{ session: CONV, path: 'c:/dev/made-up/src/a.ts', at: T0 - 5000 }];
    const at = (after: number): AgentsReport => buildAgentsReport(input({ now: T0 + after, launched: [launched({ endedAt: T0 })], hooks, touches, heard: true }));
    expect(at(1000).orbs).toEqual([{
      id: CONV, label: 'CC-MADE-UP', node: 'u_made_up', hallmark: hallmarkOfKey('u_made_up'), state: 'ended', source: 'hook', console: true,
      at: 'c:/dev/made-up/src/a.ts', atSince: T0 - 5000, heardAt: T0
    }]);
    expect(at(ENDED_KEEP_MS).orbs).toHaveLength(1);
    expect(at(ENDED_KEEP_MS + 1).orbs).toEqual([]);
  });

  it('its PROCESS says when it has ended: a conversation that closed in a terminal still listed is at rest, and stays', () => {
    const hooks = [fold(['UserPromptSubmit', 'Stop', 'SessionEnd'])];
    const at = (now: number): AgentOrb[] => buildAgentsReport(input({ now, launched: [launched()], hooks, heard: true })).orbs;
    expect(at(T0 + 3000)[0]).toMatchObject({ state: 'idle', source: 'hook' });
    expect(at(T0 + 2000 + ENDED_KEEP_MS + 1)).toHaveLength(1);
  });

  it('a session nothing lists, whose hooks said it ended, has ended, and goes after the same ten minutes', () => {
    const hooks = [fold(['UserPromptSubmit', 'Stop', 'SessionEnd'])];
    const at = (now: number): AgentOrb[] => buildAgentsReport(input({ now, hooks, heard: true })).orbs;
    expect(at(T0 + 3000)[0]!.state).toBe('ended');
    expect(at(T0 + 2000 + ENDED_KEEP_MS)).toHaveLength(1);
    expect(at(T0 + 2000 + ENDED_KEEP_MS + 1)).toEqual([]);
  });

  it('a chip stopped and started again on the same conversation is one orb: the one that runs', () => {
    const old = launched({ session: 'aaaaaaaa-0000-4000-8000-00000000000a', endedAt: T0 - 30_000 });
    const now = launched({ session: 'aaaaaaaa-0000-4000-8000-00000000000b', startedAt: T0 - 10_000 });
    for (const list of [[old, now], [now, old]]) {
      const report = buildAgentsReport(input({ launched: list, seen: [{ id: CONV, lastSeen: T0 - 1000 }] }));
      expect(report.orbs).toHaveLength(1);
      expect(report.orbs[0]).toMatchObject({ id: CONV, state: 'working' });
    }
  });

  it('after a /clear the orb follows the conversation its hooks now name, and the old one is not a second agent', () => {
    const fresh = 'cccccccc-0000-4000-8000-000000000009';
    const hooks = [fold([['UserPromptSubmit', { claude: CONV }], 'Stop', ['UserPromptSubmit', { claude: fresh }]])];
    const report = buildAgentsReport(input({ launched: [launched()], hooks, heard: true, seen: [{ id: CONV, lastSeen: T0 - 500 }, { id: fresh, lastSeen: T0 }] }));
    expect(report.orbs.map((o) => o.id)).toEqual([fresh]);
    expect(report.orbs[0]!.hallmark).toBe(hallmarkOfKey('u_made_up'));
  });

  it('a hook from a session nothing lists yet is still an agent, by the id it has', () => {
    const hooks = [fold(['UserPromptSubmit'])];
    expect(buildAgentsReport(input({ hooks, heard: true })).orbs).toEqual([{ id: ROW, hallmark: hallmarkOfKey(ROW), state: 'working', source: 'hook', heardAt: T0 }]);
  });
});

describe('the report: sessions started outside SkynetOS', () => {
  it('are read from what the feed knows and marked so: no name is made up, and the hallmark is the id\'s', () => {
    const outside = 'dddddddd-0000-4000-8000-000000000001';
    const report = buildAgentsReport(input({ seen: [{ id: outside, lastSeen: T0 - 2000, cwd: 'c:/dev/elsewhere' }] }));
    expect(report.orbs).toEqual([{ id: outside, hallmark: hallmarkOfKey(outside), state: 'working', source: 'transcript', at: 'c:/dev/elsewhere', heardAt: T0 - 2000 }]);
    expect(report.hooks).toBe('off');
  });

  it('gone quiet, they are unknown: an ended session and a thinking one look the same from a transcript', () => {
    const orb = buildAgentsReport(input({ seen: [{ id: 'dddddddd-0000-4000-8000-000000000001', lastSeen: T0 - 9 * 60_000 }] })).orbs[0]!;
    expect(orb.state).toBe('unknown');
    expect(orb.at).toBeUndefined();
    expect(orb.wait).toBeUndefined();
  });
});

describe('where each agent last touched', () => {
  it('is the newest path its transcript named, under either of its conversation ids', () => {
    const fresh = 'cccccccc-0000-4000-8000-000000000009';
    const hooks = [fold([['UserPromptSubmit', { claude: fresh, cwd: 'c:/dev/made-up' }]])];
    const touches = [
      { session: CONV, path: 'c:/dev/made-up/old.ts', at: T0 - 9000 },
      { session: fresh, path: 'C:\\Dev\\Made-Up\\src\\new.ts', at: T0 - 100 },
      { session: fresh, path: 'c:/dev/made-up/src/older.ts', at: T0 - 500 },
      { session: 'dddddddd-0000-4000-8000-000000000001', path: 'c:/dev/elsewhere/x.ts', at: T0 }
    ];
    const orb = buildAgentsReport(input({ launched: [launched()], hooks, touches, heard: true })).orbs[0]!;
    // Normalised as a `WorldEntry.path` is, so the window finds its slot.
    expect(orb.at).toBe('c:/dev/made-up/src/new.ts');
    expect(orb.atSince).toBe(T0 - 100);
  });

  it('with no touch on record it is its folder, and no time is claimed for a touch that was not seen', () => {
    const orb = buildAgentsReport(input({ launched: [launched({ cwd: 'c:/dev/made-up' })] })).orbs[0]!;
    expect(orb.at).toBe('c:/dev/made-up');
    expect(orb.atSince).toBeUndefined();
    const nowhere = buildAgentsReport(input({ launched: [launched()] })).orbs[0]!;
    expect('at' in nowhere).toBe(false);
  });
});

describe('the order, and the cap', () => {
  const id = (n: number): string => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('waiting first, then working, then by newest touch; the id breaks a tie', () => {
    const rows = ['w1', 'w2', 'k1', 'k2', 'i1', 'i2', 'e1'].map((name, i) => launched({ session: id(i), claude: id(100 + i), node: name, label: name, ...(name === 'e1' ? { endedAt: T0 - 1000 } : {}) }));
    const hook = (i: number, events: (HookEventName | [HookEventName, Partial<HookFact>])[]): HookSession => ({ ...fold(events), session: id(i) });
    const hooks = [
      hook(0, [['PermissionRequest', { tool: 'Bash' }]]),
      hook(1, [['PreToolUse', { tool: 'AskUserQuestion' }]]),
      hook(2, ['UserPromptSubmit']),
      hook(3, ['UserPromptSubmit']),
      hook(4, ['UserPromptSubmit', 'Stop']),
      hook(5, ['UserPromptSubmit', 'Stop'])
    ];
    const touch = (i: number, at: number) => ({ session: id(100 + i), path: `c:/dev/made-up/${i}.ts`, at });
    // Among those that wait and those that work: the newer touch first. The rest, ended or at rest, the same.
    const touches = [touch(0, T0 - 500), touch(1, T0 - 100), touch(2, T0 - 900), touch(3, T0 - 50), touch(4, T0 - 800), touch(5, T0 - 800), touch(6, T0 - 10)];
    const report = buildAgentsReport(input({ launched: rows, hooks, touches, heard: true }));
    expect(report.orbs.map((o) => o.label)).toEqual(['w2', 'w1', 'k2', 'k1', 'e1', 'i1', 'i2']);
    expect(report.orbs.map((o) => o.state)).toEqual(['waiting', 'waiting', 'working', 'working', 'ended', 'idle', 'idle']);
    // Given in another order, the report is the same.
    const again = buildAgentsReport(input({ launched: [...rows].reverse(), hooks: [...hooks].reverse(), touches: [...touches].reverse(), heard: true }));
    expect(again).toEqual(report);
  });

  it('holds at most AGENTS_MAX, and a waiting agent is never the one left out', () => {
    const seen = Array.from({ length: 50 }, (_, i) => ({ id: id(i), lastSeen: T0 - i * 10 }));
    const waiter = launched({ session: id(900), claude: id(901), startedAt: T0 - 3_600_000 });
    const hooks = [{ ...hookReduce(undefined, { session: id(900), event: 'PermissionRequest', at: T0 - 3_000_000, tool: 'Bash' }) }];
    const report = buildAgentsReport(input({ launched: [waiter], hooks, seen, heard: true }));
    expect(report.orbs).toHaveLength(AGENTS_MAX);
    expect(report.orbs[0]).toMatchObject({ id: id(901), state: 'waiting' });
    expect(report.orbs.slice(1).map((o) => o.id)).toEqual(seen.slice(0, AGENTS_MAX - 1).map((s) => s.id));
    expect(new Set(report.orbs.map((o) => o.id)).size).toBe(AGENTS_MAX);
  });
});

describe('whether hooks are on', () => {
  const working = [fold(['UserPromptSubmit'])];
  const outside = [{ id: 'dddddddd-0000-4000-8000-000000000001', lastSeen: T0 }];

  it('off until a hook has been heard', () => {
    expect(buildAgentsReport(input()).hooks).toBe('off');
    expect(buildAgentsReport(input({ launched: [launched()], seen: outside })).hooks).toBe('off');
  });

  it('on when every session that has not ended reports by hook', () => {
    expect(buildAgentsReport(input({ launched: [launched()], hooks: working, heard: true })).hooks).toBe('on');
    expect(buildAgentsReport(input({ heard: true })).hooks).toBe('on');
  });

  it('partial when a session is read from its transcript; an ended one does not count', () => {
    expect(buildAgentsReport(input({ launched: [launched()], hooks: working, seen: outside, heard: true })).hooks).toBe('partial');
    const popout = launched({ session: 'aaaaaaaa-0000-4000-8000-0000000000ff', claude: 'cccccccc-0000-4000-8000-0000000000ff', console: false });
    expect(buildAgentsReport(input({ launched: [launched(), popout], hooks: working, heard: true })).hooks).toBe('partial');
    expect(buildAgentsReport(input({ launched: [launched(), { ...popout, endedAt: T0 - 1000 }], hooks: working, heard: true })).hooks).toBe('on');
  });

  it('is counted before the cap: a transcript session past the thirty-second is still a transcript session', () => {
    const rows = Array.from({ length: AGENTS_MAX + 1 }, (_, i) => launched({ session: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, claude: `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}` }));
    const hooks = rows.slice(0, AGENTS_MAX).map((r, i) => ({ ...hookReduce(undefined, { session: r.session, event: 'UserPromptSubmit', at: T0 - i }) }));
    const report = buildAgentsReport(input({ launched: rows, hooks, heard: true }));
    expect(report.orbs.every((o) => o.source === 'hook')).toBe(true);
    expect(report.hooks).toBe('partial');
  });

  it('carries the one line that says what could not be read', () => {
    expect(buildAgentsReport(input({ note: 'THE TRANSCRIPT FEED COULD NOT BE READ' })).note).toBe('THE TRANSCRIPT FEED COULD NOT BE READ');
    expect('note' in buildAgentsReport(input())).toBe(false);
  });

  it('two reports that say the same have the same key, whenever they were built', () => {
    const a = buildAgentsReport(input({ launched: [launched()], hooks: working, heard: true }));
    const b = buildAgentsReport(input({ now: T0 + 900, launched: [launched()], hooks: working, heard: true }));
    expect(agentsReportKey(a)).toBe(agentsReportKey(b));
    expect(agentsReportKey(a)).not.toBe(agentsReportKey(buildAgentsReport(input({ launched: [launched()], heard: true }))));
  });
});

describe('the hallmark', () => {
  it('is one of sixteen, the same for the same key every time', () => {
    for (const key of ['u3_jarvis_hands', 'CC-SKYNET', CONV, '', 'x']) {
      const h = hallmarkOfKey(key);
      expect(Number.isInteger(h) && h >= 0 && h < HALLMARKS).toBe(true);
      expect(hallmarkOfKey(key)).toBe(h);
    }
    // Pinned: a change to the rule moves every agent's sign, and must be seen to.
    expect(['u3_jarvis_hands', 'u2_agent_skynet', 'u1_agent_stalker'].map(hallmarkOfKey)).toEqual([hash32('u3_jarvis_hands') >>> 28, hash32('u2_agent_skynet') >>> 28, hash32('u1_agent_stalker') >>> 28]);
  });

  it('is from the node id when there is one, else the label, else the session id', () => {
    expect(hallmarkOf({ node: 'u_a', label: 'CC-A', id: CONV })).toBe(hallmarkOfKey('u_a'));
    expect(hallmarkOf({ label: 'CC-A', id: CONV })).toBe(hallmarkOfKey('CC-A'));
    expect(hallmarkOf({ id: CONV })).toBe(hallmarkOfKey(CONV));
    // So the same agent keeps its sign across launches and conversations.
    const first = buildAgentsReport(input({ launched: [launched({ session: 'aaaaaaaa-0000-4000-8000-000000000011', claude: 'cccccccc-0000-4000-8000-000000000011' })] })).orbs[0]!;
    const second = buildAgentsReport(input({ launched: [launched({ session: 'aaaaaaaa-0000-4000-8000-000000000022', claude: 'cccccccc-0000-4000-8000-000000000022' })] })).orbs[0]!;
    expect(first.id).not.toBe(second.id);
    expect(first.hallmark).toBe(second.hallmark);
  });

  /** Every `agent.code` node on the boards as they are in this repository: the real roster. */
  function realRoster(): { id: string; name: string }[] {
    const root = resolve(__dirname, '..', 'board');
    const files = [join(root, 'root.board.json')];
    for (const entry of readdirSync(root)) {
      const room = join(root, entry, 'room.board.json');
      if (entry !== '.snapshots' && statSync(join(root, entry)).isDirectory() && existsSync(room)) files.push(room);
    }
    const out: { id: string; name: string }[] = [];
    for (const file of files) {
      if (!existsSync(file)) continue;
      const board = JSON.parse(readFileSync(file, 'utf8')) as { nodes?: { id: string; name: string; kind: string }[] };
      for (const node of board.nodes ?? []) if (node.kind === 'agent.code') out.push({ id: node.id, name: node.name });
    }
    return out;
  }

  it('spreads over the REAL roster: most signs are used and no sign is crowded', () => {
    const roster = realRoster();
    expect(roster.length).toBeGreaterThanOrEqual(5);
    const counts = new Array<number>(HALLMARKS).fill(0);
    for (const agent of roster) counts[hallmarkOf({ node: agent.id, label: agent.name, id: 'unused' })]!++;
    const used = counts.filter((c) => c > 0).length;
    const most = Math.max(...counts);
    // Sixteen signs dealt to n agents by chance use about 16 * (1 - (15/16)^n) of them.
    const byChance = HALLMARKS * (1 - (1 - 1 / HALLMARKS) ** roster.length);
    // 2026-11-30, 19 agents: 12 signs used (chance: 11.3), no sign to more than 3 agents.
    expect(used, `signs used by ${roster.length} agents: ${counts.join(' ')}`).toBeGreaterThanOrEqual(Math.floor(byChance * 0.8));
    expect(most, `agents on the most crowded sign: ${counts.join(' ')}`).toBeLessThanOrEqual(Math.max(2, Math.ceil(roster.length / 4)));
  });

  it('is even over many keys shaped like node ids, names and session ids', () => {
    const counts = new Array<number>(HALLMARKS).fill(0);
    const words = ['agent', 'jarvis', 'cc', 'forge', 'engine', 'stalker', 'pace', 'time'];
    let n = 0;
    for (let i = 0; i < 2000; i++) {
      for (const key of [`u${i}_${words[i % words.length]}_${words[(i * 7) % words.length]}`, `CC-${words[i % words.length]!.toUpperCase()}${i}`, `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${(i * 2654435761 % 0xffffffffffff).toString(16).padStart(12, '0')}`]) {
        counts[hallmarkOfKey(key)]!++;
        n++;
      }
    }
    const even = n / HALLMARKS;
    for (const c of counts) expect(Math.abs(c - even) / even).toBeLessThan(0.2);
  });

  it('tells apart keys that the hash\'s remainder cannot: why it is the top of the hash and not `% 16`', () => {
    // 'a' and 'q', '1' and 'A': the same low four bits. FNV-1a's low four bits see nothing else of a character.
    const pairs: [string, string][] = [['u1_agent', 'uA_agent'], ['u1_agent', 'uq_agent'], ['cc_a', 'cc_q'], ['u2_forge', 'uB_forge'], ['node_e', 'node_u'], ['x1', 'xa'], ['agent_0', 'agent_p'], ['u9_b', 'uy_b']];
    let apart = 0;
    for (const [a, b] of pairs) {
      expect(hash32(a) % HALLMARKS).toBe(hash32(b) % HALLMARKS);
      if (hallmarkOfKey(a) !== hallmarkOfKey(b)) apart++;
    }
    expect(apart).toBeGreaterThanOrEqual(pairs.length - 2);
  });
});
