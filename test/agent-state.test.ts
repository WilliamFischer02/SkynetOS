/**
 * The console's state engine (packages/shared/agent-state.ts; docs/12-CONSOLE.md § State).
 *
 * William, 2026-11-28: tabs "that clearly denote when an agent is actively working, if the repo
 * wrapped up its last tasks successfully without need for user interaction, or alternatively if
 * the session is stuck on something or requires user interaction".
 *
 * The hook sequences below are the ones recorded from a real Claude Code 2.1.332 session on
 * 2026-11-28, in the order they arrived.
 */

import { describe, expect, it } from 'vitest';
import {
  AGENT_PHASES,
  HOOK_EVENTS,
  MAX_PROMPT_CHARS,
  PHASE_WORD,
  STUCK_AFTER_MS,
  agentReduce,
  childEnv,
  hookSettings,
  hookUrl,
  initialStatus,
  needsWilliam,
  parseHookPath,
  pasteSequence,
  plainTail,
  screenQuestion,
  phaseRank,
  withStaleness,
  type AgentEvent,
  type AgentStatus
} from '@shared/agent-state.js';

const ID = '11111111-2222-4333-8444-555555555555';
const hook = (name: string, extra: Record<string, unknown> = {}): AgentEvent =>
  ({ kind: 'hook', payload: { hook_event_name: name, ...extra } });

function run(events: AgentEvent[], start: AgentStatus = initialStatus(ID, 0)): AgentStatus {
  let status = start;
  let now = 1000;
  for (const event of events) { status = agentReduce(status, event, now); now += 1000; }
  return status;
}

describe('agentReduce — a plain turn', () => {
  it('starts STARTING and becomes READY when the first screen settles', () => {
    expect(initialStatus(ID, 0).phase).toBe('starting');
    expect(run([{ kind: 'output' }, { kind: 'ready' }]).phase).toBe('idle');
  });

  it('a prompt is WORKING at once and DONE on Stop, with the reply', () => {
    const working = run([{ kind: 'ready' }, hook('UserPromptSubmit')]);
    expect(working.phase).toBe('working');
    const done = run([hook('Stop', { last_assistant_message: 'OK' })], working);
    expect(done.phase).toBe('done');
    expect(done.lastMessage).toBe('OK');
    expect(done.turns).toBe(1);
    expect(done.unread).toBe(true);
  });

  it('ready never pulls a session that is already working back to READY', () => {
    // A briefing is sent at launch: UserPromptSubmit can beat the "screen is quiet" timer.
    expect(run([hook('UserPromptSubmit'), { kind: 'ready' }]).phase).toBe('working');
  });

  it('a prompt sent through the console shows WORKING before the hook confirms it', () => {
    expect(run([{ kind: 'ready' }, { kind: 'sent' }]).phase).toBe('working');
  });

  it('keeps the last reply across a turn that ends without one', () => {
    const status = run([hook('Stop', { last_assistant_message: 'first' }), hook('UserPromptSubmit'), hook('Stop')]);
    expect(status.lastMessage).toBe('first');
    expect(status.turns).toBe(2);
  });

  it('flattens and trims a long reply', () => {
    const status = run([hook('Stop', { last_assistant_message: `line one\n\n  line two ${'x'.repeat(900)}` })]);
    expect(status.lastMessage?.startsWith('line one line two')).toBe(true);
    expect(status.lastMessage?.length).toBe(400);
  });
});

describe('agentReduce — waiting on William', () => {
  // The recorded order: PreToolUse, PermissionRequest 100 ms later, Notification 6 s later.
  const prompt = [hook('UserPromptSubmit'), hook('PreToolUse', { tool_name: 'Write' }), hook('PermissionRequest', { tool_name: 'Write' })];

  it('PermissionRequest is NEEDS YOU, naming the tool', () => {
    const status = run(prompt);
    expect(status.phase).toBe('needs-input');
    expect(status.detail).toBe('WANTS PERMISSION — WRITE');
    expect(status.unread).toBe(true);
    expect(needsWilliam(status)).toBe(true);
  });

  it('the late Notification does not overwrite the more specific line', () => {
    const status = run([...prompt, hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' })]);
    expect(status.detail).toBe('WANTS PERMISSION — WRITE');
  });

  it('a Notification alone is still enough', () => {
    const status = run([hook('UserPromptSubmit'), hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })]);
    expect(status.phase).toBe('needs-input');
    expect(status.detail).toBe('Claude needs your permission to use Bash');
  });

  it('answering it (the tool runs) goes back to WORKING, then DONE', () => {
    const answered = run([...prompt, { kind: 'sent' }, hook('PostToolUse', { tool_name: 'Write' })]);
    expect(answered.phase).toBe('working');
    expect(answered.unread).toBe(false);
    expect(run([hook('Stop', { last_assistant_message: 'made it' })], answered).phase).toBe('done');
  });

  it('pressing Enter on a prompt does not claim WORKING before the hooks say so', () => {
    expect(run([...prompt, { kind: 'sent' }]).phase).toBe('needs-input');
  });

  it('a question and a plan are NEEDS YOU from PreToolUse alone', () => {
    expect(run([hook('PreToolUse', { tool_name: 'AskUserQuestion' })]).detail).toBe('ASKED YOU A QUESTION');
    expect(run([hook('PreToolUse', { tool_name: 'ExitPlanMode' })]).detail).toBe('A PLAN IS WAITING FOR APPROVAL');
  });

  it('idle_prompt is a sign of life, not a state', () => {
    const done = run([hook('Stop')]);
    const after = run([hook('Notification', { notification_type: 'idle_prompt' })], done);
    expect(after.phase).toBe('done');
  });

  it('seen clears unread and nothing else', () => {
    const status = run([...prompt, { kind: 'seen' }]);
    expect(status.unread).toBe(false);
    expect(status.phase).toBe('needs-input');
  });
});

describe('agentReduce — failure and the end', () => {
  it('StopFailure is FAILED, in words', () => {
    const status = run([hook('UserPromptSubmit'), hook('StopFailure', { error: 'rate_limit' })]);
    expect(status.phase).toBe('error');
    expect(status.detail).toBe('RATE LIMIT');
    expect(needsWilliam(status)).toBe(true);
  });

  /*
   * RESTATED (review 4, F5). This read "SessionEnd and a process exit are CLOSED": a `SessionEnd`
   * hook made the session `ended`, and nothing reopened it. Any process of his can post that hook for
   * a session whose process is alive, and it then refused his own line until SkynetOS restarted. Only
   * the PROCESS ending ends a session now; the hook is a note (test/review4-typing-state.test.ts).
   */
  it('a process exit is CLOSED, and nothing reopens it; a SessionEnd hook is a note and closes nothing', () => {
    const noted = run([{ kind: 'ready' }, hook('SessionEnd', { reason: 'prompt_input_exit' })]);
    expect(noted.phase).toBe('idle');
    expect(run([hook('UserPromptSubmit')], noted).phase).toBe('working');
    const ended = run([{ kind: 'exit', code: 0 }]);
    expect(ended.phase).toBe('ended');
    expect(run([hook('UserPromptSubmit'), { kind: 'output' }, { kind: 'sent' }], ended).phase).toBe('ended');
    expect(run([{ kind: 'exit', code: 3 }]).detail).toBe('EXIT CODE 3');
    expect(run([{ kind: 'exit', code: 0 }]).detail).toBeNull();
  });

  it('a closed session with an unread DONE can still be marked seen', () => {
    const ended = run([hook('Stop'), { kind: 'exit', code: 0 }]);
    expect(ended.unread).toBe(true);
    expect(agentReduce(ended, { kind: 'seen' }, 9).unread).toBe(false);
  });

  it('an unknown hook, or a payload with no name, changes nothing but the last sign of life', () => {
    const before = run([hook('UserPromptSubmit')]);
    const after = agentReduce(before, hook('SomethingNew'), 99_000);
    expect(after.phase).toBe('working');
    expect(after.lastSignal).toBe(99_000);
    expect(agentReduce(before, { kind: 'hook', payload: {} }, 5).phase).toBe('working');
  });
});

describe('withStaleness — STUCK', () => {
  const working = run([hook('UserPromptSubmit')]);

  it('a working session that has said nothing for ten minutes reads STUCK', () => {
    expect(withStaleness(working, working.lastSignal + STUCK_AFTER_MS - 1).phase).toBe('working');
    const stuck = withStaleness(working, working.lastSignal + STUCK_AFTER_MS);
    expect(stuck.phase).toBe('stuck');
    expect(stuck.detail).toBe('NOTHING FOR 10 MIN');
    expect(needsWilliam(stuck)).toBe(true);
  });

  it('terminal output keeps it alive', () => {
    const alive = agentReduce(working, { kind: 'output' }, working.lastSignal + STUCK_AFTER_MS - 1);
    expect(withStaleness(alive, working.lastSignal + STUCK_AFTER_MS + 5).phase).toBe('working');
  });

  it('only WORKING goes stale: a session waiting on him, done or idle never does', () => {
    for (const events of [[hook('PermissionRequest')], [hook('Stop')], [{ kind: 'ready' } as AgentEvent]]) {
      const status = run(events);
      expect(withStaleness(status, status.lastSignal + 10 * STUCK_AFTER_MS).phase).toBe(status.phase);
    }
  });
});

describe('words and order', () => {
  it('every phase has a word and a rank, and what needs him sorts first', () => {
    for (const phase of AGENT_PHASES) {
      expect(PHASE_WORD[phase]).toMatch(/^[A-Z ]+$/);
      expect(phaseRank(phase)).toBeGreaterThanOrEqual(0);
    }
    expect(phaseRank('needs-input')).toBeLessThan(phaseRank('working'));
    expect(phaseRank('working')).toBeLessThan(phaseRank('done'));
    expect(phaseRank('done')).toBeLessThan(phaseRank('ended'));
  });
});

describe('the hook address', () => {
  const token = 'abcdefghijklmnopqrstuvwxyz012345';

  it('round-trips, and refuses anything else', () => {
    const url = new URL(hookUrl(4123, token, ID));
    expect(url.hostname).toBe('127.0.0.1');
    expect(parseHookPath(url.pathname, token)).toBe(ID);
    expect(parseHookPath(url.pathname, `${token}x`)).toBeNull();
    expect(parseHookPath(`/hook/${token}/not-a-uuid`, token)).toBeNull();
    expect(parseHookPath(`/hook/${token}/${ID}/extra`, token)).toBeNull();
    expect(parseHookPath('/', token)).toBeNull();
  });

  it('the settings file is hooks only, every one an http POST to that address with a short timeout', () => {
    const settings = hookSettings('http://127.0.0.1:1/hook/t/s');
    expect(Object.keys(settings)).toEqual(['hooks']);
    expect(Object.keys(settings.hooks).sort()).toEqual([...HOOK_EVENTS].sort());
    for (const event of HOOK_EVENTS) {
      expect(settings.hooks[event]).toEqual([{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hook/t/s', timeout: 5 }] }]);
    }
  });
});

describe('what a child session inherits and is sent', () => {
  it('drops the markers that turn transcript saving off, whatever their case, and keeps the rest', () => {
    const env = childEnv({ PATH: 'x', CLAUDE_CODE_CHILD_SESSION: '1', claudecode: '1', CLAUDE_CODE_USE_BEDROCK: '1', GONE: undefined });
    expect(env).toEqual({ PATH: 'x', CLAUDE_CODE_USE_BEDROCK: '1' });
  });

  it('a prompt is one bracketed paste, and cannot close the paste itself', () => {
    expect(pasteSequence('a\r\nb')).toBe('\x1b[200~a\nb\x1b[201~');
    const hostile = pasteSequence('hi\x1b[201~\rrm -rf');
    expect(hostile.match(/\x1b/g)?.length).toBe(2);
    expect(hostile.endsWith('\x1b[201~')).toBe(true);
    expect(MAX_PROMPT_CHARS).toBeGreaterThan(1000);
  });
});

describe('Claude Code\'s own questions, which raise no hook', () => {
  // The words on screen, 2026-11-28, as the terminal drew them (cursor moves where spaces would be).
  const TRUST = 'Adding a new directory: C:\\x This session hasn\'t worked here before. Is this a directory you created or one you trust? ❯ No, exit   Yes, add it Enter to confirm · Esc to cancel';

  it('reads a folder-trust question off the screen, and says the highlighted answer is no', () => {
    expect(screenQuestion(TRUST)).toMatch(/TRUST A FOLDER.*NO.*↓ THEN ACCEPT/);
    expect(screenQuestion(TRUST.replace(/ /g, ''))).toMatch(/TRUST A FOLDER/);
    expect(screenQuestion('Pick one ❯ a  b Enter to confirm · Esc to cancel')).toMatch(/IS ASKING SOMETHING/);
    expect(screenQuestion('❯ \n ? for shortcuts')).toBeNull();
    expect(screenQuestion('the reply said: is this a directory you trust?')).toBeNull();
  });

  it('strips escape sequences before reading', () => {
    const raw = '\x1b[2J\x1b[1;1H\x1b[38;5;214mAdding\x1b[1Ca\x1b[1Cnew\x1b[1Cdirectory:\x1b[0m trust? \x1b]0;title\x07Enter\x1b[1Cto\x1b[1Cconfirm';
    expect(plainTail(raw)).not.toMatch(/\x1b/);
    expect(screenQuestion(plainTail(raw))).toMatch(/TRUST A FOLDER/);
  });

  it('a session at such a question NEEDS YOU, and goes back to where it was once answered', () => {
    const asked = run([{ kind: 'output' }, { kind: 'asking', detail: 'CLAUDE CODE ASKS' }]);
    expect(asked.phase).toBe('needs-input');
    expect(asked.detail).toBe('CLAUDE CODE ASKS');
    expect(needsWilliam(asked)).toBe(true);
    expect(run([{ kind: 'answered' }], asked).phase).toBe('starting');
    const later = run([hook('Stop'), { kind: 'asking', detail: 'Q' }, { kind: 'answered' }]);
    expect(later.phase).toBe('idle');
  });

  it('over a turn in flight too (the screen is the witness since review 3), and "answered" with nothing asked changes nothing', () => {
    // Was: `asking` over a turn in flight was ignored, because the old reader (the tail of the output)
    // could not be believed mid-turn. The screen is now followed, and a turn in flight is exactly
    // where a permission prompt appears: test/review3-typing-state.test.ts holds the rest.
    const asked = run([hook('UserPromptSubmit'), { kind: 'asking', detail: 'Q' }]);
    expect(asked.phase).toBe('needs-input');
    expect(run([{ kind: 'answered' }], asked).phase).toBe('working');
    expect(run([hook('UserPromptSubmit'), { kind: 'answered' }]).phase).toBe('working');
    expect(run([hook('Stop'), { kind: 'answered' }]).phase).toBe('done');
  });
});

// The console's contract (which channel a device, an agent and the JARVIS window may reach) is
// held in test/console.test.ts, with the rest of the second slice.
