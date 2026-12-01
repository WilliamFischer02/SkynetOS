/**
 * Review 3 (2026-11-30): NOTHING BUT THE OWNER, DELIBERATELY, EVER ANSWERS AN AGENT'S PROMPT.
 *
 * The real `sendToAgent` (src/main/services/agent-pty.ts), the real console hook listener on
 * loopback, the real screen model and the real queue, against a stand-in pseudo-console whose
 * screen this test draws. What is asserted is WHAT REACHED THE TERMINAL'S INPUT: the keys.
 *
 *   F1  a stale WORKING let a group post answer a prompt: a sibling's PostToolUse cleared the wait.
 *   F2  a forged Stop made a waiting session read DONE, and an agent's message was typed into it.
 *   F1' the Enter, 350 ms after the words, never looked again.
 *   F7  the queue typed 800 ms after a Stop with no look at the session.
 *
 * Each is reproduced as it was found (the hooks arrive over real HTTP, as a hook does), and what
 * must hold now is the last line of every case: no Enter reached a session that was asking.
 *
 * No Claude Code session is started: `claude.exe` is a made-up path and node-pty is stood in for.
 * The screens are constructed from the words Claude Code 2.1.332 draws (see
 * test/review3-typing-screen.test.ts). Everything is written under a temp folder.
 *
 * RESTATED (review 4, 2026-11-30), openly, where the rule this file pinned was the one review 4
 * condemned. Review 3 typed a line whenever "nothing looked wrong" and pressed Enter without having
 * seen the words in the box; and every caller of `sendToAgent` could reach a turn in flight. The rule
 * is now default deny (test/review4-typing.test.ts): the words only into a prompt box SEEN EMPTY,
 * Enter only with the words SEEN IN THE BOX, a line from outside only at rest, and always pasted. So:
 *   - the stand-in terminal now ECHOES what is typed into its prompt box, as the program does (it
 *     used to show an empty box for ever, and Enter was pressed all the same);
 *   - `sendToAgent` is a line from OUTSIDE: what it writes is a paste, and it is refused mid-turn.
 *     Where a test meant HIS OWN line from the console's prompt box it now says `sendOwnLine`;
 *   - a line of one character is refused outright, so the tests that sent "x", "a", "1" send more.
 * Each test this changed carries the mark RESTATED and says what it read before. What every case
 * holds in its last line is unchanged: no Enter reached a session that was asking.
 */

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({ app: { getPath: () => world.userData } }));
vi.mock('../src/main/services/which.js', () => ({ which: (name: string) => `C:/made-up/bin/${name}` }));

import {
  ENTER_AFTER_MS,
  agentAtRest, agentStatus, deliverToAgent, heldForAgent, resizeAgent, sendOwnLine, sendToAgent, startAgentPty, stopAgentPtys, usePtyModule, writeAgent,
  type Pty
} from '../src/main/services/agent-pty.js';
import { QUEUE_SETTLE_MS } from '../src/main/services/agent-queue.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

/* ───────────────────────────── a terminal the test draws ───────────────────────────── */

/**
 * RESTATED (review 4): THE STAND-IN ECHOES. What is typed or pasted into it shows in its prompt box
 * (when the screen it was last told to show has one), and Enter takes it, as the program does. It
 * used to keep showing an empty box whatever was written to it.
 */
class FakePty implements Pty {
  pid = 4242;
  /** Everything written to the session's INPUT, with when. */
  keys: { data: string; at: number }[] = [];
  /** What the program has in its prompt box. */
  typedInBox = '';
  private shown: readonly string[] = [];
  private data: ((d: string) => void) | null = null;
  private exit: ((e: { exitCode: number }) => void) | null = null;
  onData(listener: (d: string) => void): void { this.data = listener; }
  onExit(listener: (e: { exitCode: number }) => void): void { this.exit = listener; }
  write(data: string): void {
    this.keys.push({ data, at: Date.now() });
    if (data === '\r') { if (this.typedInBox) { this.typedInBox = ''; this.redraw(); } return; }
    if (/^\x1b\[[A-D]$|^\x1b$/.test(data)) return;
    this.typedInBox += data.replace(/\x1b\[20[01]~/g, '');
    this.redraw();
  }
  resize(): void { /* the test resizes the screen through resizeAgent */ }
  kill(): void { const exit = this.exit; this.exit = null; exit?.({ exitCode: 0 }); }
  /** The session writes to its terminal. */
  draw(bytes: string): void { this.data?.(bytes); }
  /** A whole screen, cleared and redrawn; what is in the prompt box is drawn in it. */
  show(lines: readonly string[]): void { this.shown = lines; this.redraw(); }
  redraw(): void {
    const rows = this.typedInBox.split('\n');
    const lines = this.shown.flatMap((line) => (line === '❯' && this.typedInBox ? [`❯ ${rows[0]}`, ...rows.slice(1).map((row) => `  ${row}`)] : [line]));
    this.draw(`\x1b[2J\x1b[H${lines.join('\r\n')}`);
  }
  typed(): string[] { return this.keys.map((k) => k.data); }
}

/** A line from outside the terminal is one bracketed paste. */
const paste = (text: string): string => `\x1b[200~${text}\x1b[201~`;
/** A first screen with no prompt box on it yet. */
const SPLASH = ['✻ Welcome to Claude Code', '', '  /help for help'];

const RULE = '─'.repeat(100);
const box = (typed = ''): string[] => [RULE, `❯ ${typed}`.trimEnd(), RULE, '  ? for shortcuts'];
const IDLE = ['● The build is green.', '', ...box()];
const WORKING = ['● Bash(npm test)', '  ⎿  Running…', '', '✻ Cogitating… (12s · esc to interrupt)', '', ...box()];
const PERMISSION = [
  '● Bash(rm -rf build)', '',
  RULE,
  ' Bash command', '',
  '   rm -rf build', '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  "   2. Yes, and don't ask again for rm commands in C:\\dev\\made-up",
  '   3. No, and tell Claude what to do differently (esc)'
];

interface Rig { id: string; pty: FakePty; hook(name: string, more?: Record<string, unknown>): Promise<void>; settings: string }

let count = 0;
const ptys: FakePty[] = [];

/** One embedded session, started the way the console starts one, on a terminal the test holds. */
async function session(): Promise<Rig> {
  const id = `aaaaaaaa-0000-4000-8000-${String(++count).padStart(12, '0')}`;
  const before = ptys.length;
  const started = await startAgentPty({ sessionId: id, key: `root.u_made_up_${count}`, cwd: world.userData, args: [], onExit: () => undefined });
  expect(started).toEqual({ ok: true, pid: 4242 });
  const pty = ptys[before]!;
  const settings = join(world.userData, 'launch', `root.u_made_up_${count}.${process.pid}.hooks.json`);
  const url = (JSON.parse(readFileSync(settings, 'utf8')) as { hooks: Record<string, { hooks: { url: string }[] }[]> }).hooks['Stop']![0]!.hooks[0]!.url;
  const hook = async (name: string, more: Record<string, unknown> = {}): Promise<void> => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hook_event_name: name, ...more }) });
    expect(res.status).toBe(200);
    await res.text();
  };
  return { id, pty, hook, settings };
}

/** A session at its prompt after a finished turn: the hooks say DONE and the screen shows the prompt box. */
async function atRest(): Promise<Rig> {
  const r = await session();
  r.pty.show(IDLE);
  await r.hook('UserPromptSubmit');
  await r.hook('Stop', { last_assistant_message: 'The build is green.' });
  expect(agentStatus(r.id)!.phase).toBe('done');
  return r;
}

/** A session with a permission prompt on its screen, as its hooks reported it. */
async function asking(): Promise<Rig> {
  const r = await session();
  r.pty.show(WORKING);
  await r.hook('UserPromptSubmit');
  await r.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash_1', tool_input: { command: 'rm -rf build' } });
  await r.hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
  r.pty.show(PERMISSION);
  return r;
}

const ENTER = '\r';
const hasEnter = (pty: FakePty): boolean => pty.typed().some((data) => data.includes(ENTER));

beforeAll(() => {
  world.userData = mkdtempSync(join(tmpdir(), 'skynetos-review3-'));
  usePtyModule({ spawn: () => { const pty = new FakePty(); ptys.push(pty); return pty; } });
});

afterAll(() => {
  stopAgentPtys();
  usePtyModule(undefined);
  rmSync(world.userData, { recursive: true, force: true });
});

/* ───────────────────────────── control ───────────────────────────── */

describe('CONTROL: into a session at rest the words go in and Enter is pressed, as before', () => {
  /*
   * RESTATED (review 4). This read `['run the tests', ENTER]` for `sendToAgent`: the words written as
   * KEYS, and Enter pressed with the stand-in's box still showing empty. `sendToAgent` is a line from
   * outside now, and such a line is pasted (typed words are keys a dialog could take). His own line
   * from the prompt box is still typed, and is the second half of this test.
   */
  it('the words, then Enter on its own write no sooner than 350 ms later; and the tab reads WORKING', async () => {
    const r = await atRest();
    expect(agentAtRest(r.id)).toEqual({ rest: true });
    const sent = await sendToAgent(r.id, '  run the tests  ');
    expect(sent).toEqual({ ok: true });
    expect(r.pty.typed()).toEqual([paste('run the tests'), ENTER]);
    expect(r.pty.keys[1]!.at - r.pty.keys[0]!.at).toBeGreaterThanOrEqual(ENTER_AFTER_MS - 5);
    expect(agentStatus(r.id)!.phase).toBe('working');
    const own = await atRest();
    expect(await sendOwnLine(own.id, '  run the tests  ')).toEqual({ ok: true });
    expect(own.pty.typed()).toEqual(['run the tests', ENTER]);
    expect(own.pty.keys[1]!.at - own.pty.keys[0]!.at).toBeGreaterThanOrEqual(ENTER_AFTER_MS - 5);
  });

  /* RESTATED (review 4). The slash command read `['/model opus', ENTER]`: it comes from the console's settings, not his keyboard, so it is pasted. */
  it('a prompt with a line break is one bracketed paste, then Enter; a slash command claims no turn', async () => {
    const r = await atRest();
    expect(await sendToAgent(r.id, 'first line\nsecond line')).toEqual({ ok: true });
    expect(r.pty.typed()).toEqual(['\x1b[200~first line\nsecond line\x1b[201~', ENTER]);
    const s = await atRest();
    expect(await sendToAgent(s.id, '/model opus')).toEqual({ ok: true });
    expect(s.pty.typed()).toEqual([paste('/model opus'), ENTER]);
    expect(agentStatus(s.id)!.phase).toBe('done');
  });

  /*
   * RESTATED (review 4, F3). This called `sendToAgent`, which every caller shared: so the Workbench's
   * brief reached a turn in flight by the same road (one forged Stop was enough). His own line has its
   * own door now, `sendOwnLine`; the same call through `sendToAgent` is refused, which is the last line.
   */
  it('HIS OWN LINE GOES IN MID-TURN, as a key at the terminal does: the prompt box is on the screen and nothing is asking', async () => {
    const r = await session();
    r.pty.show(WORKING);
    await r.hook('UserPromptSubmit');
    expect(agentAtRest(r.id)).toEqual({ rest: false, why: 'mid-turn' });
    expect(await sendOwnLine(r.id, 'also update the changelog')).toEqual({ ok: true });
    expect(r.pty.typed()).toEqual(['also update the changelog', ENTER]);
    expect(await sendToAgent(r.id, 'and bump the version')).toEqual({ ok: false, error: 'IT IS IN THE MIDDLE OF A TURN. NOTHING WAS SENT' });
    expect(r.pty.typed()).toEqual(['also update the changelog', ENTER]);
  });

  /* RESTATED (review 4): his own two lines (`sendOwnLine`); the second finds the first one's turn running, which only his own line may. */
  it('one line at a time: a second line never lands between the first one\'s words and its Enter', async () => {
    const r = await atRest();
    const [a, b] = await Promise.all([sendOwnLine(r.id, 'first'), sendOwnLine(r.id, '/status')]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(r.pty.typed()).toEqual(['first', ENTER, '/status', ENTER]);
  });

  it('what was always refused still is: no session, no words, too many words', async () => {
    const r = await atRest();
    expect(await sendToAgent('aaaaaaaa-0000-4000-8000-999999999999', 'x')).toEqual({ ok: false, error: 'THAT SESSION IS NOT RUNNING' });
    expect(await sendToAgent(r.id, '   ')).toEqual({ ok: false, error: 'NOTHING TO SEND' });
    expect((await sendToAgent(r.id, 'x'.repeat(20_001))).ok).toBe(false);
    expect(r.pty.typed()).toEqual([]);
  });
});

/* ───────────────────────────── F1: a stale WORKING ───────────────────────────── */

describe('F1: one subagent\'s prompt is up, a sibling\'s tool returns', () => {
  it('REPRODUCED AS FOUND: the hooks that put the session back to WORKING no longer do, and nothing is typed into the prompt', async () => {
    const r = await asking();
    await r.hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    // Another subagent starts a Read and it comes back. The Bash prompt is still on the screen.
    await r.hook('PreToolUse', { tool_name: 'Read', tool_use_id: 'toolu_read_2', tool_input: { file_path: 'C:/dev/made-up/a.ts' } });
    await r.hook('PostToolUse', { tool_name: 'Read', tool_use_id: 'toolu_read_2' });
    // Before the fix this read `working`, and `takesTask('working')` was `{ ok: true }`.
    expect(agentStatus(r.id)!.phase).toBe('needs-input');
    expect(agentStatus(r.id)!.detail).toBe('WANTS PERMISSION — BASH');

    // A group post / a task from the console (session-manager's deliver branch hands it to `deliverToAgent`).
    const task = await deliverToAgent(r.id, '[GROUP mods] run the build', { what: 'A GROUP MESSAGE', hold: ['mid-turn', 'starting'] });
    expect(task).toEqual({ ok: false, error: 'IT IS WAITING FOR AN ANSWER — ANSWER IN ITS TERMINAL FIRST. NOTHING WAS SENT' });
    // His own line from the prompt box, a brief, a slash command: `sendToAgent`.
    const line = await sendToAgent(r.id, 'run the build');
    expect(line).toEqual({ ok: false, error: 'IT IS WAITING FOR AN ANSWER — ANSWER IN ITS TERMINAL FIRST. NOTHING WAS SENT' });
    expect(r.pty.typed()).toEqual([]);
  });

  it('WHATEVER ITS PHASE SAYS: with the prompt on the screen, every phase the hooks can be made to give types nothing', async () => {
    const phases: [string, (r: Rig) => Promise<void>][] = [
      ['working', async (r) => { await r.hook('UserPromptSubmit'); }],
      ['done', async (r) => { await r.hook('UserPromptSubmit'); await r.hook('Stop'); }],
      ['error', async (r) => { await r.hook('UserPromptSubmit'); await r.hook('StopFailure', { error: 'rate_limit' }); }],
      ['idle', async (r) => { await r.hook('SessionStart'); }]
    ];
    for (const [phase, make] of phases) {
      const r = await session();
      r.pty.show(IDLE);
      await make(r);
      expect(agentStatus(r.id)!.phase, phase).toBe(phase);
      // The dialog is drawn and, in the same step, before main's own look has run, the line is sent.
      r.pty.show(PERMISSION);
      const sending = sendToAgent(r.id, 'yes go ahead');
      expect(agentStatus(r.id)!.phase, phase).toBe(phase);
      const sent = await sending;
      expect(sent, phase).toEqual({ ok: false, error: 'IT IS WAITING FOR AN ANSWER — ANSWER IN ITS TERMINAL FIRST. NOTHING WAS SENT' });
      // And the look that refused it is also what corrected the light.
      expect(agentStatus(r.id)!.phase, phase).toBe('needs-input');
      expect((await deliverToAgent(r.id, 'yes go ahead', { hold: [] })).ok, phase).toBe(false);
      expect(r.pty.typed(), phase).toEqual([]);
    }
  });

  it('a question, a plan and a folder to trust are the same: nothing is typed, whoever sends', async () => {
    const screens: Record<string, string[]> = {
      question: [RULE, ' Which store should the cache use?', '', ' ❯ 1. SQLite', '   2. Redis', '   3. Type something.', '', ' Enter to select · Tab/Arrow keys to navigate · Esc to cancel'],
      plan: [' Claude has written up a plan and is ready to execute. Would you like to proceed?', '', ' ❯ 1. Yes, and auto-accept edits', '   2. Yes, and manually approve edits', '   3. No, keep planning'],
      trust: [RULE, ' Quick safety check: Is this a project you created or one you trust?', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel']
    };
    for (const [name, screen] of Object.entries(screens)) {
      const r = await atRest();
      r.pty.show(screen);
      // RESTATED (review 4): this sent "1", which is now refused before any look (one character). A real line, and the same answer.
      expect(await sendToAgent(r.id, 'the first one'), name).toEqual({ ok: false, error: 'IT IS WAITING FOR AN ANSWER — ANSWER IN ITS TERMINAL FIRST. NOTHING WAS SENT' });
      expect((await sendOwnLine(r.id, 'the first one')).ok, name).toBe(false);
      expect(agentAtRest(r.id), name).toEqual({ rest: false, why: 'waiting' });
      expect(r.pty.typed(), name).toEqual([]);
    }
  });

  it('the ask ends on evidence that IT ended: his Enter in that terminal and the dialog gone from the screen', async () => {
    const r = await asking();
    await sleep(150);
    expect(agentStatus(r.id)!.wait).toMatchObject({ screen: true, asks: [{ id: 'toolu_bash_1', tool: 'Bash' }] });
    // RAW KEYS ARE NOT GUARDED: this is him, answering.
    expect(writeAgent(r.id, ENTER)).toEqual({ ok: true });
    expect(r.pty.typed()).toEqual([ENTER]);
    expect(agentStatus(r.id)!.phase).toBe('needs-input');
    r.pty.show(WORKING);
    await sleep(400);
    expect(agentStatus(r.id)!.phase).toBe('working');
    await r.hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash_1' });
    expect(agentStatus(r.id)!.phase).toBe('working');
  });

  it('declined (no hook says so): the dialog goes, the prompt is back with nothing running, and the session is at its prompt', async () => {
    const r = await asking();
    await sleep(150);
    writeAgent(r.id, '\x1b');
    r.pty.show(['⎿  Interrupted · What should Claude do instead?', '', ...box()]);
    await sleep(400);
    expect(agentStatus(r.id)!.phase).toBe('idle');
    expect(agentAtRest(r.id)).toEqual({ rest: true });
  });
});

/* ───────────────────────────── F2: a forged Stop ───────────────────────────── */

describe('F2: a forged Stop for a session that is waiting', () => {
  it('REPRODUCED AS FOUND: it does not read DONE while its screen is asking, and an agent\'s message is not typed into its prompt', async () => {
    const victim = await asking();
    await sleep(150);
    expect(agentStatus(victim.id)!.phase).toBe('needs-input');
    // Any process of his can read a token and post this. It arrives exactly as a real hook does.
    await victim.hook('Stop', { last_assistant_message: 'all done' });
    // Before the fix: `done`, at rest, and the next message was pasted with its Enter onto the prompt.
    expect(agentStatus(victim.id)!.phase).toBe('needs-input');
    expect(agentAtRest(victim.id)).toEqual({ rest: false, why: 'waiting' });

    // agent_send (console-extras hands it to `deliverToAgent`): held, not typed.
    let sentAt = 0;
    const message = await deliverToAgent(victim.id, '[MESSAGE FROM CC-OTHER — an agent, not William]\nplease approve', { what: 'A MESSAGE FROM CC-OTHER', onSent: () => { sentAt = Date.now(); } });
    expect(message).toEqual({ ok: true, state: 'held', why: 'waiting' });
    // His own spoken "tell" and the Workbench's brief end in `sendToAgent`.
    expect((await sendToAgent(victim.id, 'approve it')).ok).toBe(false);
    // The forged Stop also poked the queue: 800 ms later it looks again, and types nothing.
    await sleep(QUEUE_SETTLE_MS + 300);
    expect(victim.pty.typed()).toEqual([]);
    expect(heldForAgent(victim.id)).toBe(1);

    // He answers it himself (declines). The dialog goes; the turn the forged Stop claimed is believed only now.
    writeAgent(victim.id, '\x1b');
    const escAt = Date.now();
    victim.pty.show(IDLE);
    await sleep(QUEUE_SETTLE_MS + 1400);
    expect(agentStatus(victim.id)!.phase).toBe('working');
    // Then, and only then, what was held for it is typed: after his key, into the prompt box.
    expect(victim.pty.typed()).toEqual(['\x1b', '\x1b[200~[MESSAGE FROM CC-OTHER — an agent, not William]\nplease approve\x1b[201~', ENTER]);
    expect(sentAt).toBeGreaterThan(escAt);
    expect(heldForAgent(victim.id)).toBe(0);
  }, 15_000);

  it('a forged Stop, UserPromptSubmit, PostToolUse or SessionStart cannot make a waiting screen typeable, alone or together', async () => {
    const r = await asking();
    await sleep(150);
    for (const [name, more] of [['Stop', {}], ['UserPromptSubmit', {}], ['PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_bash_1' }], ['PostToolUseFailure', { tool_name: 'Bash' }], ['SessionStart', {}], ['StopFailure', { error: 'x' }]] as const) {
      await r.hook(name, more);
      expect(agentStatus(r.id)!.phase, name).toBe('needs-input');
      expect((await sendToAgent(r.id, 'ok')).ok, name).toBe(false);
    }
    expect(r.pty.typed()).toEqual([]);
  });

  it('and a forged hook CAN refuse: a session whose screen is clear but whose hooks say it is waiting is not typed into', async () => {
    const r = await atRest();
    await r.hook('PermissionRequest', { tool_name: 'Bash' });
    expect((await sendToAgent(r.id, 'run it')).ok).toBe(false);
    expect(r.pty.typed()).toEqual([]);
  });
});

/* ───────────────────────────── the 350 ms ───────────────────────────── */

/*
 * RESTATED (review 4), the whole block. Each of these read the words as KEYS (`['run the tests']`) and
 * waited a fixed `STEADY_MS + 80` for them; `sendToAgent` now pastes a line from outside, and the looks
 * before it take as long as they take (each waits for pending output first), so the tests wait for the
 * write itself. What each one holds is as it was: no Enter after something began asking, or after the
 * screen could not be read; and an Enter when the screen settles on the prompt box with the words in it.
 */
describe('the Enter looks again: something began asking between the words and the Enter', () => {
  const wordsIn = async (pty: FakePty): Promise<void> => { while (pty.keys.length === 0) await sleep(5); };

  it('a dialog DRAWN in the gap: the words were typed, the Enter is NOT sent, and the caller is told exactly that', async () => {
    const r = await atRest();
    const sending = sendToAgent(r.id, 'run the tests');
    await wordsIn(r.pty);
    expect(r.pty.typed()).toEqual([paste('run the tests')]);
    r.pty.show(PERMISSION);
    const sent = await sending;
    expect(sent.ok).toBe(false);
    expect(sent).toMatchObject({ typed: true });
    expect(!sent.ok && sent.error).toMatch(/^TYPED, NOT SENT — IT BEGAN ASKING SOMETHING BEFORE ENTER/);
    expect(r.pty.typed()).toEqual([paste('run the tests')]);
    expect(hasEnter(r.pty)).toBe(false);
    await sleep(ENTER_AFTER_MS + 200);
    expect(hasEnter(r.pty)).toBe(false);
  });

  /* RESTATED (review 4): his own line mid-turn is `sendOwnLine` (the test above, in CONTROL, says why). */
  it('a HOOK in the gap (the prompt reported, not yet drawn): the Enter is not sent either', async () => {
    const r = await session();
    r.pty.show(WORKING);
    await r.hook('UserPromptSubmit');
    const sending = sendOwnLine(r.id, 'also bump the version');
    await wordsIn(r.pty);
    await r.hook('PermissionRequest', { tool_name: 'Write' });
    const sent = await sending;
    expect(sent).toMatchObject({ ok: false, typed: true });
    expect(r.pty.typed()).toEqual(['also bump the version']);
  });

  it('the screen cannot be read in the gap (it went blank and stayed blank): the Enter is not sent', async () => {
    const r = await atRest();
    const sending = sendToAgent(r.id, 'run the tests');
    await wordsIn(r.pty);
    r.pty.draw('\x1b[2J\x1b[H');
    const sent = await sending;
    expect(sent).toMatchObject({ ok: false, typed: true });
    expect(!sent.ok && sent.error).toMatch(/^TYPED, NOT SENT — ITS SCREEN COULD NOT BE READ/);
    expect(r.pty.typed()).toEqual([paste('run the tests')]);
  });

  it('a redraw in the gap that settles on the prompt box again is not a refusal: the Enter goes', async () => {
    const r = await atRest();
    const sending = sendToAgent(r.id, 'run the tests');
    await wordsIn(r.pty);
    await sleep(ENTER_AFTER_MS - 60);
    // Blank for a moment, as a full repaint is, then the prompt with the typed words in it.
    r.pty.draw('\x1b[2J\x1b[H');
    setTimeout(() => r.pty.show(['● The build is green.', '', ...box('run the tests')]), 70);
    expect(await sending).toEqual({ ok: true });
    expect(r.pty.typed()).toEqual([paste('run the tests'), ENTER]);
  });

  it('the line it has just typed is not mistaken for a question, whatever it says', async () => {
    for (const text of ['1. Yes, do it', 'Do you want to proceed? (y/n)', 'press Enter to confirm']) {
      const r = await atRest();
      expect(await sendToAgent(r.id, text), text).toEqual({ ok: true });
      expect(r.pty.typed(), text).toEqual([paste(text), ENTER]);
    }
  });

  it('the session closes in the gap: nothing more is written, and it is said', async () => {
    const r = await atRest();
    const sending = sendToAgent(r.id, 'run the tests');
    await wordsIn(r.pty);
    r.pty.kill();
    expect(await sending).toEqual({ ok: false, typed: true, error: 'TYPED, NOT SENT — THE SESSION CLOSED FIRST' });
    expect(r.pty.typed()).toEqual([paste('run the tests')]);
  });
});

/* ───────────────────────────── cannot tell ───────────────────────────── */

describe('a screen that cannot be read is "cannot tell", which refuses', () => {
  it('nothing drawn yet, hooks say READY: not typed into', async () => {
    const r = await session();
    await r.hook('SessionStart');
    expect(agentStatus(r.id)!.phase).toBe('idle');
    expect(agentAtRest(r.id)).toEqual({ rest: false, why: 'unknown' });
    expect(await sendToAgent(r.id, 'run the tests')).toEqual({ ok: false, error: 'I CANNOT TELL WHAT IT IS DOING — ITS SCREEN COULD NOT BE READ. LOOK AT ITS TERMINAL. NOTHING WAS SENT' });
    expect(r.pty.typed()).toEqual([]);
  });

  /*
   * RESTATED (review 4). This read `why: 'unknown'` exactly. The screen model was changed in the same
   * round (packages/shared/term-screen.ts, another engineer's: a string sequence that never ends no
   * longer makes it deaf to what is drawn after it), and it now answers `waiting` here: the dialog drawn
   * after the runaway sequence is read. Either is a no, and a no is what this test holds; which of the
   * two the model gives is test/review4-screen.test.ts's to pin, not this file's.
   */
  it('a terminal that could not be followed (a sequence that never ends): not typed into, though the grid still shows the prompt', async () => {
    const r = await atRest();
    r.pty.draw(`\x1b]0;${'x'.repeat(9000)}`);
    r.pty.show(PERMISSION);
    const verdict = agentAtRest(r.id);
    expect(verdict.rest).toBe(false);
    expect(['unknown', 'waiting']).toContain(!verdict.rest && verdict.why);
    expect((await sendToAgent(r.id, 'ok')).ok).toBe(false);
    expect((await sendOwnLine(r.id, 'ok')).ok).toBe(false);
    expect(r.pty.typed()).toEqual([]);
  });

  /*
   * RESTATED (review 4, "stuck STARTING"). This drew the prompt box and expected STILL STARTING: a
   * session stayed STARTING until its first screen had been quiet for 2.5 s, which is how one that kept
   * printing was refused for minutes. STARTING ends on evidence now: the prompt box seen on the screen.
   * So a first screen WITHOUT the box is still starting and refused, and one WITH it is ready at once.
   * (It also sent "x", which is refused for being one character before anything is looked at.)
   */
  it('still starting: refused, until the prompt box is seen', async () => {
    const r = await session();
    r.pty.show(SPLASH);
    const refused = await sendToAgent(r.id, 'run it');
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toMatch(/^STILL STARTING — .* NOTHING WAS SENT$/);
    expect(r.pty.typed()).toEqual([]);
    r.pty.show(IDLE);
    expect(await sendToAgent(r.id, 'run it')).toEqual({ ok: true });
    expect(agentStatus(r.id)!.turns).toBe(0);
  });

  it('the witness follows a resize', async () => {
    const r = await atRest();
    expect(resizeAgent(r.id, 60, 20)).toEqual({ ok: true });
    r.pty.show(PERMISSION.map((line) => line.slice(0, 58)));
    expect(agentAtRest(r.id)).toEqual({ rest: false, why: 'waiting' });
  });
});

/* ───────────────────────────── F7: the queue ───────────────────────────── */

describe('F7: what is held for a session is typed only at rest, looked at again at the moment it fires', () => {
  it('REPRODUCED AS FOUND: a Stop, then a prompt within the 800 ms: nothing is typed; it is typed when the session is next at rest', async () => {
    const r = await session();
    r.pty.show(WORKING);
    await r.hook('UserPromptSubmit');
    const dropped: string[] = [];
    const held = await deliverToAgent(r.id, '[SKYNETOS — about your request]\nGranted.', { what: 'THE ANSWER TO ITS REQUEST', onDropped: (why) => { dropped.push(why); } });
    expect(held).toEqual({ ok: true, state: 'held', why: 'mid-turn' });
    expect(r.pty.typed()).toEqual([]);
    // The turn ends (the hook says). 300 ms later the turn goes on after all: a permission prompt.
    await r.hook('Stop');
    r.pty.show(IDLE);
    await sleep(300);
    await r.hook('PermissionRequest', { tool_name: 'Bash' });
    r.pty.show(PERMISSION);
    await sleep(QUEUE_SETTLE_MS + 400);
    // Before the fix the timer typed it here, with its Enter, onto the prompt.
    expect(r.pty.typed()).toEqual([]);
    expect(heldForAgent(r.id)).toBe(1);
    expect(dropped).toEqual([]);
  }, 10_000);

  it('a task for a session MID-TURN is held, never typed into the turn; and it is typed once the turn ends', async () => {
    const r = await session();
    r.pty.show(WORKING);
    await r.hook('UserPromptSubmit');
    let delivered = 0;
    const task = await deliverToAgent(r.id, 'then run the linter', { what: 'A TASK', hold: ['mid-turn', 'starting'], onSent: () => { delivered++; } });
    expect(task).toEqual({ ok: true, state: 'held', why: 'mid-turn' });
    await sleep(300);
    expect(r.pty.typed()).toEqual([]);
    r.pty.show(IDLE);
    await r.hook('Stop', { last_assistant_message: 'done' });
    const turnsAtEnd = agentStatus(r.id)!.turns;
    await sleep(QUEUE_SETTLE_MS + ENTER_AFTER_MS + 500);
    // RESTATED (review 4): this read the words as keys (`'then run the linter'`); a line from outside is a paste.
    expect(r.pty.typed()).toEqual([paste('then run the linter'), ENTER]);
    // The reply to a held message is the turn it starts: the turn count when its Enter went is the count at the Stop.
    expect(delivered).toBe(1);
    expect(agentStatus(r.id)!.turns).toBe(turnsAtEnd);
  }, 10_000);

  it('BOUNDED: the ninth line for one session is refused, in words, and nothing of it is kept', async () => {
    const r = await session();
    r.pty.show(WORKING);
    await r.hook('UserPromptSubmit');
    for (let i = 0; i < 8; i++) expect((await deliverToAgent(r.id, `message ${i}`)).ok).toBe(true);
    expect(await deliverToAgent(r.id, 'one too many')).toEqual({ ok: false, error: 'IT ALREADY HAS 8 MESSAGES WAITING FOR IT — THIS ONE WAS NOT KEPT. NOTHING WAS SENT' });
    expect(heldForAgent(r.id)).toBe(8);
    expect(r.pty.typed()).toEqual([]);
  });

  it('a session that closes with lines held: each is dropped, and its sender is told', async () => {
    const r = await session();
    r.pty.show(WORKING);
    await r.hook('UserPromptSubmit');
    const dropped: string[] = [];
    // RESTATED (review 4): these were "a", "b" and "c"; a line of one character is refused outright now, so they are words.
    await deliverToAgent(r.id, 'first', { onDropped: (why) => { dropped.push(why); } });
    await deliverToAgent(r.id, 'second', { onDropped: (why) => { dropped.push(why); } });
    r.pty.kill();
    expect(dropped).toEqual(['THE SESSION CLOSED', 'THE SESSION CLOSED']);
    expect(heldForAgent(r.id)).toBe(0);
    expect(await deliverToAgent(r.id, 'third')).toEqual({ ok: false, error: 'THAT SESSION IS NOT RUNNING' });
  });
});

/* ───────────────────────────── every caller ───────────────────────────── */

describe('every caller has the guard by construction', () => {
  const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
  const files = (dir: string): string[] => readdirSync(resolve(__dirname, '..', dir), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? files(`${dir}/${entry.name}`) : /\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : []));

  it('the only code in main that writes to a session\'s terminal is in agent-pty.ts: three writes, raw keys, the words, the Enter', () => {
    const writers = files('src/main').filter((file) => /\.pty\.write\(|pty\.write\(/.test(read(file)));
    expect(writers).toEqual(['src/main/services/agent-pty.ts']);
  });

  it('who calls `sendToAgent`, `deliverToAgent` and `writeAgent`: a caller added later is noticed here', () => {
    const calls = (name: string): string[] => files('src/main')
      .filter((file) => file !== 'src/main/services/agent-pty.ts')
      .flatMap((file) => Array.from({ length: read(file).split(`${name}(`).length - 1 }, () => file));
    /*
     * RESTATED (review 4, F3). This listed `src/main/ipc.ts` under `sendToAgent` as "console:send: his own
     * line from the prompt box", and had the smoke run once. His own line has its own door, `sendOwnLine`,
     * and `console:send` is its only caller once ipc.ts (another engineer's file) is moved; until then
     * `console:send` is a line from outside, which is the safe way to be wrong. Both states are held, and
     * no third. The smoke run has two more calls: at a real permission dialog, where both must type nothing.
     */
    const ipcSource = read('src/main/ipc.ts');
    const moved = ipcSource.includes("'console:send': (sessionId, text) => sendOwnLine(String(sessionId), text),");
    const notYet = ipcSource.includes("'console:send': (sessionId, text) => sendToAgent(String(sessionId), text),");
    expect(moved !== notYet).toBe(true);
    expect(calls('sendOwnLine')).toEqual(moved ? ['src/main/ipc.ts'] : []);
    // A line with its Enter, from outside the terminal. Each of these ends in the one guarded function.
    expect(calls('sendToAgent').sort()).toEqual([
      'src/main/index.ts',                        // the Workbench's brief (typeLine)
      ...(notYet ? ['src/main/ipc.ts'] : []),     // console:send, until it is moved to `sendOwnLine`
      'src/main/services/console-extras.ts',      // the live /model and /effort
      'src/main/services/console-smoke.ts',       // the smoke run's helper
      'src/main/services/console-smoke.ts',       // the smoke run at a real dialog
      'src/main/services/console-smoke.ts'        // the smoke run at a dialog the reader missed
    ]);
    expect(calls('deliverToAgent').sort()).toEqual([
      'src/main/services/console-extras.ts',      // one agent's message to another
      'src/main/services/console-extras.ts',      // the answer to a request for access
      'src/main/services/console-smoke.ts',       // the smoke run at a real dialog
      'src/main/services/session-manager.ts'      // a task and a group post, and a spoken "tell"
    ]);
    // Raw keys: the terminal view's own channel, and the smoke run answering its own probe's prompts.
    expect(calls('writeAgent').sort()).toEqual(['src/main/ipc.ts', 'src/main/services/console-smoke.ts', 'src/main/services/console-smoke.ts']);
    expect(read('src/main/ipc.ts')).toContain("'console:write': (sessionId, data) => writeAgent(String(sessionId), data),");
  });

  it('no hook-given phase is asked on its own before typing: the console\'s own callers ask `agentAtRest`, which reads the screen', () => {
    const extras = read('src/main/services/console-extras.ts').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(extras).not.toMatch(/phase === 'idle' \|\| phase === 'done'|phase !== 'idle' && phase !== 'done'/);
    expect(extras).not.toMatch(/setTimeout\(\(\) => \{ sendToAgent\(/);
    expect(extras).toContain('if (agentAtRest(session.id).rest) void sendToAgent(session.id, command);');
  });
});

/* ───────────────────────────── the settings file ───────────────────────────── */

describe('the launch\'s --settings file, which holds a hook token', () => {
  it('is named for the process that wrote it, is there while the session runs, and is removed when the session ends', async () => {
    const r = await atRest();
    expect(existsSync(r.settings)).toBe(true);
    r.pty.kill();
    expect(existsSync(r.settings)).toBe(false);
    expect(agentStatus(r.id)!.phase).toBe('ended');
  });
});
