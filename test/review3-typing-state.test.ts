/**
 * Review 3 (2026-11-30): the phase machine, the one rule, and the queue, as pure things.
 *
 *   THE PHASE MACHINE  (packages/shared/agent-state.ts `agentReduce`): NEEDS YOU is left only on
 *                      evidence that THAT ask was answered or abandoned, never on a sibling's
 *                      unrelated event. The reviewer's sequences (review3/r1.ts) are run as they
 *                      were written; each case says what the result was before.
 *   THE QUEUE          (src/main/services/agent-queue.ts): looked at again when it fires, in order,
 *                      bounded, not for ever, and whatever is dropped is said. A fake clock.
 *
 * What these do at the KEYS is test/review3-typing.test.ts.
 */

import { describe, expect, it } from 'vitest';
import { atRest, restRefusal, type NotAtRest, type RestVerdict } from '@shared/agent-rest.js';
import { agentReduce, initialStatus, withStaleness, type AgentEvent, type AgentStatus } from '@shared/agent-state.js';
import {
  QUEUE_MAX, QUEUE_MAX_AGE_MS, QUEUE_RETRY_MS, QUEUE_SETTLE_MS, QUEUE_TRIES,
  createAgentQueue, type SendResult
} from '../src/main/services/agent-queue.js';

const ID = '11111111-2222-4333-8444-555555555555';
const hook = (name: string, extra: Record<string, unknown> = {}): AgentEvent => ({ kind: 'hook', payload: { hook_event_name: name, ...extra } });

function run(events: AgentEvent[], start: AgentStatus = initialStatus(ID, 0)): AgentStatus {
  let status = start;
  let now = 1000;
  for (const event of events) { status = agentReduce(status, event, now); now += 1000; }
  return status;
}

const BASH = { tool_name: 'Bash', tool_use_id: 'toolu_bash', tool_input: { command: 'rm -rf build' } };
const READ = { tool_name: 'Read', tool_use_id: 'toolu_read', tool_input: { file_path: 'a.ts' } };
/** A turn in which one subagent has raised a Bash prompt: PreToolUse, then PermissionRequest (which has no id of its own). */
const ASKED = [{ kind: 'ready' } as AgentEvent, hook('UserPromptSubmit'), hook('PreToolUse', BASH), hook('PermissionRequest', { tool_name: 'Bash', tool_input: BASH.tool_input })];

/* ───────────────────────────── the phase machine ───────────────────────────── */

describe('F1 in the phase machine: a sibling\'s tool does not answer another\'s prompt', () => {
  it('THE REVIEWER\'S SEQUENCE (r1.ts A): PermissionRequest, the late Notification, a sibling\'s Pre and Post. Was `working`; is `needs-input`', () => {
    const bare = [
      { kind: 'ready' } as AgentEvent, hook('UserPromptSubmit'), hook('PreToolUse', { tool_name: 'Bash' }), hook('PermissionRequest', { tool_name: 'Bash' }),
      hook('Notification', { notification_type: 'permission_prompt' }), hook('PreToolUse', { tool_name: 'Read' }), hook('PostToolUse', { tool_name: 'Read' })
    ];
    const after = run(bare);
    expect(after.phase).toBe('needs-input');
    expect(after.detail).toBe('WANTS PERMISSION — BASH');
    expect(atRest(after.phase, null)).toEqual({ rest: false, why: 'waiting' });
    // The same with the ids Claude Code really sends.
    const real = run([...ASKED, hook('PreToolUse', READ), hook('PostToolUse', READ), hook('PostToolUseFailure', { ...READ, tool_use_id: 'toolu_other' })]);
    expect(real.phase).toBe('needs-input');
    expect(real.wait!.asks).toEqual([{ id: 'toolu_bash', tool: 'Bash' }]);
  });

  it('a permission request is tied to the ONE announced call of its tool with its input; that call\'s own result ends it', () => {
    const asked = run(ASKED);
    expect(asked.wait).toEqual({ asks: [{ id: 'toolu_bash', tool: 'Bash' }], screen: false, keyed: false, during: true, held: null });
    const answered = run([hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash' })], asked);
    expect(answered.phase).toBe('working');
    expect(answered.wait).toBeNull();
    // Another Bash call, by another subagent, finishing: same tool name, another id. Not this ask.
    expect(run([hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash_sibling' })], asked).phase).toBe('needs-input');
    // Even after he pressed Enter: both ids are known, and they differ.
    expect(run([{ kind: 'sent' }, hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash_sibling' })], asked).phase).toBe('needs-input');
  });

  it('two calls of one tool with one input cannot be told apart: the ask has no id, and no tool result alone ends it', () => {
    const twin = { ...BASH, tool_use_id: 'toolu_twin' };
    const asked = run([{ kind: 'ready' }, hook('UserPromptSubmit'), hook('PreToolUse', BASH), hook('PreToolUse', twin), hook('PermissionRequest', { tool_name: 'Bash', tool_input: BASH.tool_input })]);
    expect(asked.wait!.asks).toEqual([{ id: null, tool: 'Bash' }]);
    expect(run([hook('PostToolUse', twin)], asked).phase).toBe('needs-input');
    expect(run([hook('PostToolUse', BASH)], asked).phase).toBe('needs-input');
    // After his Enter in that terminal, a Bash result is the answer; a Read result still is not.
    expect(run([{ kind: 'sent' }, hook('PostToolUse', READ)], asked).phase).toBe('needs-input');
    expect(run([{ kind: 'sent' }, hook('PostToolUse', twin)], asked).phase).toBe('working');
  });

  it('a question and a plan are their own tool call: only the result with THAT id ends them', () => {
    for (const tool of ['AskUserQuestion', 'ExitPlanMode']) {
      const asked = run([{ kind: 'ready' }, hook('UserPromptSubmit'), hook('PreToolUse', { tool_name: tool, tool_use_id: 'toolu_q' })]);
      expect(asked.wait!.asks).toEqual([{ id: 'toolu_q', tool }]);
      expect(run([hook('PreToolUse', READ), hook('PostToolUse', READ)], asked).phase, tool).toBe('needs-input');
      expect(run([hook('PostToolUse', { tool_name: tool, tool_use_id: 'toolu_q' })], asked).phase, tool).toBe('working');
    }
  });

  it('two asks open at once: answering one leaves the other, and its line', () => {
    const two = run([...ASKED, hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q' })]);
    expect(two.wait!.asks).toHaveLength(2);
    const one = run([hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash' })], two);
    expect(one.phase).toBe('needs-input');
    expect(one.wait!.asks).toEqual([{ id: 'toolu_q', tool: 'AskUserQuestion' }]);
    expect(run([hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q' })], one).phase).toBe('working');
  });

  it('an id that is not the shape of one, or an input that cannot be read, is no id: never a match by accident', () => {
    const odd = run([{ kind: 'ready' }, hook('UserPromptSubmit'), hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'not an id!', tool_input: { a: 1 } }), hook('PermissionRequest', { tool_name: 'Bash', tool_input: { a: 1 } })]);
    expect(odd.wait!.asks).toEqual([{ id: null, tool: 'Bash' }]);
    expect(odd.calls).toEqual([]);
    expect(run([hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'not an id!' })], odd).phase).toBe('needs-input');
    // The call list is bounded, and a turn's end empties it.
    let many = run([{ kind: 'ready' }, hook('UserPromptSubmit')]);
    for (let i = 0; i < 40; i++) many = agentReduce(many, hook('PreToolUse', { tool_name: 'Read', tool_use_id: `toolu_${i}` }), 5000 + i);
    expect(many.calls).toHaveLength(12);
    expect(run([hook('Stop')], many).calls).toEqual([]);
    // Nothing of a tool's input is kept: a digest, and the names.
    expect(JSON.stringify(run(ASKED))).not.toContain('rm -rf');
  });
});

describe('F2 in the phase machine: the screen outranks every hook', () => {
  const seen = run([...ASKED, { kind: 'asking', detail: 'CLAUDE CODE IS ASKING SOMETHING' }]);

  it('THE REVIEWER\'S SEQUENCE (r1.ts B): a Stop posted for a waiting session. Was `done`; with the screen asking it is `needs-input`', () => {
    expect(seen.wait!.screen).toBe(true);
    // The hook's own line is kept: it says what is asked.
    expect(seen.detail).toBe('WANTS PERMISSION — BASH');
    const forged = run([hook('Stop', { last_assistant_message: 'all done' })], seen);
    expect(forged.phase).toBe('needs-input');
    expect(atRest(forged.phase, null)).toEqual({ rest: false, why: 'waiting' });
    // The turn is counted (a real Stop is a real turn), and is believed once the screen stops asking.
    expect(forged.turns).toBe(seen.turns + 1);
    expect(forged.wait!.held).toBe('done');
    expect(run([{ kind: 'answered', busy: false }], forged).phase).toBe('done');
  });

  it('while the screen is seen asking NO hook leaves NEEDS YOU: not Stop, StopFailure, UserPromptSubmit, the ask\'s own PostToolUse, nor all of them', () => {
    const all = [hook('Stop'), hook('StopFailure', { error: 'rate_limit' }), hook('UserPromptSubmit'), hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash' }), hook('PostToolUseFailure', READ), hook('SessionStart'), hook('Notification', { notification_type: 'idle_prompt' }), hook('PreToolUse', READ)];
    for (const one of all) expect(run([one], seen).phase, JSON.stringify(one)).toBe('needs-input');
    expect(run(all, seen).phase).toBe('needs-input');
    expect(run([{ kind: 'sent' }, ...all], seen).phase).toBe('needs-input');
    // Only the session ending does, because then there is nothing to type into.
    // RESTATED (review 4, F5): this also held `SessionEnd` → 'ended'. A hook does not end a session:
    // one forged for a live process closed it for good. Only the process going does.
    expect(run([hook('SessionEnd')], seen).phase).toBe('needs-input');
    expect(run([{ kind: 'exit', code: 0 }], seen).phase).toBe('ended');
  });

  it('the screen is believed in any phase: asking over a turn in flight, over DONE, over a failure', () => {
    for (const before of [[hook('UserPromptSubmit')], [hook('Stop')], [hook('StopFailure', { error: 'x' })], [{ kind: 'ready' } as AgentEvent], []]) {
      const asked = run([...before, { kind: 'asking', detail: 'Q' }]);
      expect(asked.phase).toBe('needs-input');
      expect(asked.detail).toBe('Q');
      expect(asked.wait!.screen).toBe(true);
    }
    // And it never goes stale: STUCK is for a turn that has gone quiet, not for a question nobody has answered.
    expect(withStaleness(seen, seen.lastSignal + 100 * 60_000).phase).toBe('needs-input');
  });

  it('when the screen stops asking: back to the turn it interrupted; to the prompt if that turn is no longer running; to where it was if there was none', () => {
    expect(run([{ kind: 'answered', busy: true }], seen).phase).toBe('working');
    expect(run([{ kind: 'answered' }], seen).phase).toBe('working');
    // He declined: no hook says so (the hooks reference), and the screen shows the prompt with nothing running.
    const declined = run([{ kind: 'answered', busy: false }], seen);
    expect(declined.phase).toBe('idle');
    expect(declined.wait).toBeNull();
    expect(run([{ kind: 'asking', detail: 'trust?' }, { kind: 'answered', busy: false }], run([hook('Stop')])).phase).toBe('idle');
    expect(run([{ kind: 'asking', detail: 'trust?' }, { kind: 'answered' }]).phase).toBe('starting');
    const failed = run([hook('StopFailure', { error: 'x' })], seen);
    expect(run([{ kind: 'answered' }], failed).phase).toBe('error');
  });

  it('WITH NO SCREEN TO GO BY (the reader did not see the question) a wait raised by hooks is ended by a turn-level hook: said, not hidden', () => {
    // This is the hook-only world the screen exists to get out of: nothing here is a witness, and
    // nothing types on it either (the screen is read again at the keys).
    const blind = run(ASKED);
    expect(blind.wait!.screen).toBe(false);
    expect(run([hook('Stop')], blind).phase).toBe('done');
    expect(run([hook('UserPromptSubmit')], blind).phase).toBe('working');
    expect(run([hook('PostToolUse', READ)], blind).phase).toBe('needs-input');
  });
});

/*
 * RESTATED (review 4, F4). Each screen witness below read `{ state, busy }`. The rule now needs to be
 * told what the PROMPT BOX holds, and anything but "seen, and empty" is a no (default deny). With the
 * box seen empty every expectation here stands as it was written; what a box that holds something,
 * or is not there, does is test/review4-typing-state.test.ts.
 */
describe('the one rule, with what main reads off the screen', () => {
  const phases = ['starting', 'idle', 'working', 'needs-input', 'done', 'stuck', 'error', 'ended', null] as const;
  const CLEAR = { state: 'clear', busy: false, box: 'empty' } as const;
  const ASKING = { state: 'asking', busy: false, box: 'none' } as const;
  const UNREAD = { state: 'unreadable', busy: false, box: 'none' } as const;

  it('r1.ts D: an unknown phase, a failed turn and a stuck one were all typed into by the loose rule; none is at rest now', () => {
    for (const phase of [null, 'error', 'stuck'] as const) {
      expect(atRest(phase, null, CLEAR).rest, String(phase)).toBe(false);
      expect(atRest(phase, null).rest, String(phase)).toBe(false);
    }
  });

  it('a screen asking is `waiting` whatever the phase; a screen unread is `unknown` for every phase that is not already a clearer no', () => {
    for (const phase of phases) {
      expect(atRest(phase, null, ASKING), String(phase)).toEqual({ rest: false, why: 'waiting' });
      const unread = atRest(phase, null, UNREAD);
      expect(unread.rest, String(phase)).toBe(false);
      expect(atRest(phase, null, null).rest, String(phase)).toBe(false);
    }
    expect(atRest('idle', null, UNREAD)).toEqual({ rest: false, why: 'unknown' });
    expect(atRest('done', null, null)).toEqual({ rest: false, why: 'unknown' });
    expect(atRest('starting', null, UNREAD)).toEqual({ rest: false, why: 'starting' });
    expect(atRest('ended', null, null)).toEqual({ rest: false, why: 'ended' });
  });

  it('the screen can only add a no: there is no phase it turns into "at rest"', () => {
    for (const phase of phases) {
      const without = atRest(phase, null);
      const withClear = atRest(phase, null, CLEAR);
      expect(withClear, String(phase)).toEqual(without);
    }
    const whys: NotAtRest[] = ['waiting', 'unknown', 'starting', 'ended', 'failed', 'mid-turn'];
    for (const why of whys) expect(restRefusal(why)).toMatch(/NOTHING WAS SENT$/);
  });
});

/* ───────────────────────────── the queue ───────────────────────────── */

function queueRig() {
  const state = { now: 1_800_000_000_000, verdict: { rest: true } as RestVerdict, result: { ok: true } as SendResult };
  const typed: string[] = [];
  const notes: string[] = [];
  const logs: string[] = [];
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const queue = createAgentQueue({
    now: () => state.now,
    rest: () => state.verdict,
    send: async (_id, text) => { if (state.result.ok) typed.push(text); return state.result; },
    setTimer: (fn, ms) => { const timer = { at: state.now + ms, fn, live: true }; timers.push(timer); return timer; },
    clearTimer: (handle) => { (handle as { live: boolean }).live = false; },
    note: (_id, line) => { notes.push(line); },
    log: (line) => { logs.push(line); }
  });
  /** Let the clock run, firing what comes due, in order. */
  const pass = async (ms: number): Promise<void> => {
    const until = state.now + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false;
      state.now = Math.max(state.now, due.at);
      due.fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    state.now = until;
  };
  const busy = (why: NotAtRest = 'mid-turn'): void => { state.verdict = { rest: false, why }; };
  const rested = (): void => { state.verdict = { rest: true }; };
  return { queue, state, typed, notes, logs, pass, busy, rested };
}

describe('the queue: what is held for a session until it is next at rest', () => {
  it('at rest with nothing ahead: typed now. Not at rest: held, and nothing is typed', async () => {
    const r = queueRig();
    expect(await r.queue.deliver(ID, 'now')).toEqual({ ok: true, state: 'sent' });
    r.busy();
    expect(await r.queue.deliver(ID, 'later')).toEqual({ ok: true, state: 'held', why: 'mid-turn' });
    expect(r.typed).toEqual(['now']);
    expect(r.queue.held(ID)).toBe(1);
  });

  it('F7: IT LOOKS AGAIN AT THE MOMENT IT FIRES. Poked at a turn\'s end and not at rest 800 ms later: nothing typed, still held', async () => {
    const r = queueRig();
    r.busy();
    let sent = 0;
    await r.queue.deliver(ID, 'held', { onSent: () => { sent++; } });
    // The turn ends (a Stop): the queue is poked, and is to look in 800 ms.
    r.rested();
    r.queue.poke(ID);
    await r.pass(QUEUE_SETTLE_MS - 1);
    expect(r.typed).toEqual([]);
    // Within the 800 ms a permission prompt opens.
    r.busy('waiting');
    await r.pass(10);
    expect(r.typed).toEqual([]);
    expect(r.queue.held(ID)).toBe(1);
    // It stays held however long that lasts, and is typed when the session is next at rest.
    await r.pass(60_000);
    expect(r.typed).toEqual([]);
    r.rested();
    await r.pass(QUEUE_RETRY_MS);
    expect(r.typed).toEqual(['held']);
    expect(sent).toBe(1);
    expect(r.queue.held(ID)).toBe(0);
  });

  it('IN ORDER, one a turn: a later line never overtakes, and the second waits for the turn the first starts', async () => {
    const r = queueRig();
    r.busy();
    await r.queue.deliver(ID, 'first');
    await r.queue.deliver(ID, 'second');
    r.rested();
    // Something new arrives while two are held and the session is at rest: it goes to the back.
    expect(await r.queue.deliver(ID, 'third')).toEqual({ ok: true, state: 'held', why: 'mid-turn' });
    r.queue.poke(ID);
    await r.pass(QUEUE_SETTLE_MS);
    expect(r.typed).toEqual(['first']);
    // The first one's turn is running.
    r.busy();
    await r.pass(3 * QUEUE_RETRY_MS);
    expect(r.typed).toEqual(['first']);
    r.rested();
    r.queue.poke(ID);
    await r.pass(QUEUE_SETTLE_MS);
    expect(r.typed).toEqual(['first', 'second']);
    r.queue.poke(ID);
    await r.pass(QUEUE_RETRY_MS);
    expect(r.typed).toEqual(['first', 'second', 'third']);
  });

  it('BOUNDED: one more than it holds is refused, and the sender is told nothing of it was kept', async () => {
    const r = queueRig();
    r.busy();
    for (let i = 0; i < QUEUE_MAX; i++) expect((await r.queue.deliver(ID, `m${i}`)).ok).toBe(true);
    const over = await r.queue.deliver(ID, 'one too many');
    expect(over).toEqual({ ok: false, error: `IT ALREADY HAS ${QUEUE_MAX} MESSAGES WAITING FOR IT — THIS ONE WAS NOT KEPT. NOTHING WAS SENT` });
    expect(r.queue.held(ID)).toBe(QUEUE_MAX);
    // Another session's queue is its own.
    expect((await r.queue.deliver('another', 'x')).ok).toBe(true);
  });

  it('NOT FOR EVER: a line held past the age limit is dropped, and that is said to the sender, in the session\'s conversation and in the log', async () => {
    const r = queueRig();
    r.busy();
    const dropped: string[] = [];
    await r.queue.deliver(ID, 'old', { what: 'A GROUP MESSAGE', onDropped: (why) => { dropped.push(why); } });
    await r.pass(QUEUE_MAX_AGE_MS - QUEUE_RETRY_MS);
    expect(dropped).toEqual([]);
    await r.queue.deliver(ID, 'young', { onDropped: (why) => { dropped.push(`young: ${why}`); } });
    await r.pass(2 * QUEUE_RETRY_MS);
    expect(dropped).toEqual(['HELD 30 MINUTES AND IT NEVER CAME TO REST']);
    expect(r.notes).toEqual(['NOT DELIVERED — A GROUP MESSAGE: HELD 30 MINUTES AND IT NEVER CAME TO REST']);
    expect(r.logs.join('\n')).toMatch(/A GROUP MESSAGE held for it was dropped/);
    // The younger one is still held, and is typed when the session comes to rest. The old one never is.
    r.rested();
    await r.pass(QUEUE_RETRY_MS);
    expect(r.typed).toEqual(['young']);
  });

  it('TYPED IS TYPED: when the words went in and the Enter did not, the line is dropped and said, never typed again', async () => {
    const r = queueRig();
    r.busy();
    const dropped: string[] = [];
    await r.queue.deliver(ID, 'half', { onDropped: (why) => { dropped.push(why); } });
    r.rested();
    r.state.result = { ok: false, typed: true, error: 'TYPED, NOT SENT — IT BEGAN ASKING SOMETHING BEFORE ENTER' };
    r.queue.poke(ID);
    await r.pass(QUEUE_SETTLE_MS);
    expect(dropped).toEqual(['TYPED, NOT SENT — IT BEGAN ASKING SOMETHING BEFORE ENTER']);
    expect(r.queue.held(ID)).toBe(0);
    r.state.result = { ok: true };
    await r.pass(10 * QUEUE_RETRY_MS);
    expect(r.typed).toEqual([]);
    // Sent straight away (not held) it is the caller who is told, in the same words.
    r.state.result = { ok: false, typed: true, error: 'TYPED, NOT SENT' };
    expect(await r.queue.deliver(ID, 'direct')).toEqual({ ok: false, typed: true, error: 'TYPED, NOT SENT' });
    expect(r.queue.held(ID)).toBe(0);
  });

  it('refused with nothing typed: it keeps its place and is tried again, a few times, then given up and said', async () => {
    const r = queueRig();
    r.busy();
    const dropped: string[] = [];
    await r.queue.deliver(ID, 'stubborn', { onDropped: (why) => { dropped.push(why); } });
    r.rested();
    r.state.result = { ok: false, error: 'SOMETHING REFUSED IT' };
    await r.pass(QUEUE_RETRY_MS * (QUEUE_TRIES - 1));
    expect(r.queue.held(ID)).toBe(1);
    expect(dropped).toEqual([]);
    await r.pass(QUEUE_RETRY_MS);
    expect(dropped).toEqual(['SOMETHING REFUSED IT']);
    expect(r.queue.held(ID)).toBe(0);
  });

  it('WHAT IT IS HELD FOR is the caller\'s to say: a task waits for a turn to end, and is refused, in words, for anything else', async () => {
    const r = queueRig();
    const task = { hold: ['mid-turn', 'starting'] as NotAtRest[] };
    r.busy('waiting');
    expect(await r.queue.deliver(ID, 'x', task)).toEqual({ ok: false, error: restRefusal('waiting') });
    r.busy('failed');
    expect(await r.queue.deliver(ID, 'x', task)).toEqual({ ok: false, error: restRefusal('failed') });
    r.busy('unknown');
    expect(await r.queue.deliver(ID, 'x', task)).toEqual({ ok: false, error: restRefusal('unknown') });
    r.busy('mid-turn');
    expect(await r.queue.deliver(ID, 'x', task)).toEqual({ ok: true, state: 'held', why: 'mid-turn' });
    // A sentence is held for nothing at all.
    expect(await r.queue.deliver('other', 'x', { hold: [] })).toEqual({ ok: false, error: restRefusal('mid-turn') });
    // An agent's message is held for every reason but a session that has gone.
    r.busy('waiting');
    expect(await r.queue.deliver('third', 'x')).toEqual({ ok: true, state: 'held', why: 'waiting' });
    r.busy('ended');
    expect(await r.queue.deliver('fourth', 'x')).toEqual({ ok: false, error: restRefusal('ended') });
    expect(r.typed).toEqual([]);
  });

  it('a session that has gone: everything held for it is dropped at once, and each sender is told', async () => {
    const r = queueRig();
    r.busy();
    const dropped: string[] = [];
    await r.queue.deliver(ID, 'a', { onDropped: (why) => { dropped.push(why); } });
    await r.queue.deliver(ID, 'b', { onDropped: (why) => { dropped.push(why); } });
    r.queue.forget(ID);
    expect(dropped).toEqual(['THE SESSION CLOSED', 'THE SESSION CLOSED']);
    expect(r.queue.held(ID)).toBe(0);
    // And found gone when it fires: the same.
    await r.queue.deliver(ID, 'c', { onDropped: (why) => { dropped.push(why); } });
    r.busy('ended');
    await r.pass(QUEUE_RETRY_MS);
    expect(dropped).toHaveLength(3);
    r.rested();
    await r.pass(10 * QUEUE_RETRY_MS);
    expect(r.typed).toEqual([]);
  });

  it('a listener that throws does not lose the line or stop the queue', async () => {
    const r = queueRig();
    r.busy();
    await r.queue.deliver(ID, 'one', { onSent: () => { throw new Error('boom'); } });
    await r.queue.deliver(ID, 'two');
    r.rested();
    r.queue.poke(ID);
    await r.pass(QUEUE_SETTLE_MS);
    await r.pass(QUEUE_RETRY_MS);
    expect(r.typed).toEqual(['one', 'two']);
    expect(r.logs.join('\n')).toMatch(/a queue listener failed: boom/);
  });
});
