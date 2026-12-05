import { describe, expect, it } from 'vitest';
import {
  HOOK_EVENTS, WORKER_DONE_KEEP_MS, agentReduce, hookSettings, initialStatus, runningWorkers,
  type AgentEvent, type AgentStatus
} from '../packages/shared/agent-state.js';

/**
 * A session's subagents and its test runs, from its hooks (2026-12-05). William: "a little claude
 * worker bot types on a computer for each deployed agent … When the agent completes their work they
 * should get a simple little checkmark animation and disappear", and a test bar fed by real runs.
 *
 * Claude Code 2.1.337 runs subagents in the background by default: the Agent call's PostToolUse comes
 * back at once, so only SubagentStart and SubagentStop say when a subagent really starts and ends.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const hook = (payload: Record<string, unknown>): AgentEvent => ({ kind: 'hook', payload });
function run(events: Array<[number, AgentEvent]>, start: AgentStatus = initialStatus(ID, 0)): AgentStatus {
  return events.reduce((s, [at, e]) => agentReduce(s, e, at), start);
}

const agentCall = (id: string, description: string, type?: string): AgentEvent =>
  hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { description, prompt: 'p', ...(type ? { subagent_type: type } : {}) } });
const started = (id: string, type: string): AgentEvent => hook({ hook_event_name: 'SubagentStart', agent_id: id, agent_type: type });
const stopped = (id: string): AgentEvent => hook({ hook_event_name: 'SubagentStop', agent_id: id, agent_type: 'x' });

describe('the console asks for the subagent hooks', () => {
  it('SubagentStart and SubagentStop are on the list every embedded launch is given', () => {
    expect(HOOK_EVENTS).toContain('SubagentStart');
    expect(HOOK_EVENTS).toContain('SubagentStop');
    expect(Object.keys(hookSettings('http://127.0.0.1:1/hook/t/s').hooks)).toEqual(expect.arrayContaining(['SubagentStart', 'SubagentStop']));
  });
});

describe('workers', () => {
  it('one per subagent at work, named by the call that sent it, and ticked off when it stops', () => {
    const s = run([
      [10, hook({ hook_event_name: 'UserPromptSubmit' })],
      [20, agentCall('toolu_1', 'Build CI test bar', 'general-purpose')],
      [21, agentCall('toolu_2', 'Survey the vault', 'Explore')],
      // The calls come back at once: they run in the background.
      [22, hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1' })],
      [30, started('a-explore', 'Explore')],
      [31, started('a-general', 'general-purpose')]
    ]);
    expect(runningWorkers(s).map((w) => [w.id, w.type, w.label])).toEqual([
      ['a-explore', 'Explore', 'Survey the vault'],
      ['a-general', 'general-purpose', 'Build CI test bar']
    ]);
    expect(s.spawns).toBeUndefined();
    // Workers ride alongside the phase: it is still WORKING because of the prompt, not because of them.
    expect(s.phase).toBe('working');

    const done = agentReduce(s, stopped('a-explore'), 500);
    expect(runningWorkers(done).map((w) => w.id)).toEqual(['a-general']);
    expect(done.workers!.find((w) => w.id === 'a-explore')!.doneAt).toBe(500);
    // A finished worker stays a moment for its tick, then the next event forgets it.
    const later = agentReduce(done, hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'toolu_9' }), 500 + WORKER_DONE_KEEP_MS + 1);
    expect(later.workers!.map((w) => w.id)).toEqual(['a-general']);
  });

  it('a subagent whose call was not seen still gets a worker, by its type', () => {
    const s = run([[5, started('a-1', 'fork')]]);
    expect(runningWorkers(s)).toEqual([{ id: 'a-1', type: 'fork', label: null, since: 5, doneAt: null }]);
  });

  it('a status with no subagents looks exactly as it did before', () => {
    const s = run([[1, hook({ hook_event_name: 'UserPromptSubmit' })], [2, hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't1' })]]);
    expect('workers' in s).toBe(false);
    expect('spawns' in s).toBe(false);
    expect('tests' in s).toBe(false);
  });

  it('ignores an id that is not the shape of one, a repeated start, and a stop for nobody', () => {
    const s = run([[1, started('bad id with spaces', 'x')], [2, started('a-1', 'x')], [3, started('a-1', 'x')], [4, stopped('a-2')]]);
    expect(runningWorkers(s).map((w) => w.id)).toEqual(['a-1']);
  });

  it('keeps a bounded number, and forgets an announced call that never started', () => {
    let s = initialStatus(ID, 0);
    for (let i = 0; i < 40; i++) s = agentReduce(s, started(`a-${i}`, 'x'), i);
    expect(s.workers).toHaveLength(24);
    s = agentReduce(s, agentCall('toolu_x', 'never started'), 100);
    expect(s.spawns).toHaveLength(1);
    s = agentReduce(s, hook({ hook_event_name: 'Notification', notification_type: 'idle_prompt' }), 100 + 121_000);
    expect(s.spawns).toBeUndefined();
  });

  it('the session closing takes its workers with it', () => {
    const s = run([[1, started('a-1', 'x')], [2, { kind: 'exit', code: 0 }]]);
    expect(s.phase).toBe('ended');
    expect(s.workers).toBeUndefined();
  });
});

describe('test runs', () => {
  const bash = (id: string, command: string, extra: Record<string, unknown> = {}): AgentEvent =>
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: { command, ...extra } });

  it('RUNNING from the command, then the counts its own summary gives', () => {
    const s = run([[10, bash('t1', 'npx vitest run')]]);
    expect(s.tests).toEqual({ runner: 'vitest', state: 'running', passed: null, failed: null, skipped: null, since: 10, at: null, call: 't1' });
    const out = 'x\n      Tests  2 failed | 5901 passed | 3 skipped (5906)\n';
    const done = agentReduce(s, hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_response: { stdout: out, stderr: '' } }), 90);
    expect(done.tests).toEqual({ runner: 'vitest', state: 'failed', passed: 5901, failed: 2, skipped: 3, since: 10, at: 90 });
  });

  it('only the call that ran it ends it', () => {
    const s = run([
      [10, bash('t1', 'npm test')],
      [20, hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't2', tool_response: { stdout: '31 passed in 2.10s' } })]
    ]);
    expect(s.tests?.state).toBe('running');
  });

  it('a failing command with no summary is FAILED; an interrupted one is not known', () => {
    const failed = run([[10, bash('t1', 'pytest')], [20, hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', error: 'Exit code 4' })]]);
    expect(failed.tests?.state).toBe('failed');
    const stopped2 = run([[10, bash('t1', 'pytest')], [20, hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', error: 'x', is_interrupt: true })]]);
    expect(stopped2.tests?.state).toBe('unknown');
  });

  it('a run sent to the background is never shown as running for ever', () => {
    const s = run([[10, bash('t1', 'npm run verify', { run_in_background: true })]]);
    expect(s.tests?.state).toBe('unknown');
    expect(s.tests?.at).toBe(10);
  });

  it('keeps the runner\'s name, never the command line', () => {
    const s = run([[10, bash('t1', 'SECRET_TOKEN=abc123 npx vitest run test/private-thing.test.ts')]]);
    expect(JSON.stringify(s)).not.toContain('abc123');
    expect(JSON.stringify(s)).not.toContain('private-thing');
    expect(s.tests?.runner).toBe('vitest');
  });

  it('a command that is not a test run leaves the last run as it was', () => {
    const s = run([[10, bash('t1', 'git status')]]);
    expect(s.tests).toBeUndefined();
  });
});
