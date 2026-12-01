/**
 * Review 3 (2026-11-30), findings F6 and F9c: what a faulty or hostile WINDOW could make of a sentence.
 *
 *   F6   `hologram:deed` let a `brief` through when its words stood somewhere in a sentence the voice
 *        pipeline heard. The reviewer's cases, reproduced below as they were found (their script r4.ts):
 *        heard "Jarvis, tell Stalker don't delete the release branch, and do not force push, send";
 *        the window sent `{ brief, session: JARVIS Hands, text: 'delete the release branch' }` and it was
 *        typed into ANOTHER agent's terminal. A sentence that was no brief at all vouched for `yes`.
 *        NOW main reads the heard sentence itself with the shared grammar, and a brief goes through only
 *        when it IS that sentence's brief: same agent (named, and resolved by main), same text, exactly.
 *
 *   F9c  `hologram:control` had no sender rule for `said`: a board, console or face window's
 *        `{ op: 'workbench', said }` reached the JARVIS window and was bound to a deed. NOW no window's
 *        `said` is passed on: it is refused, or (from the one window that reads sentences) replaced by
 *        main's own reading of the sentence main itself handed out, once.
 *
 * Every session, name and sentence here is made up. Nothing is started; no window exists.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HologramControl } from '@shared/hologram-control.js';
import { stripPreamble } from '@shared/intent.js';
import { AGENT_METHODS, REMOTE_METHODS, type SessionInfo } from '@shared/ipc.js';
import type { AgentsReport } from '@shared/workbench-agents.js';
import type { DeedResult } from '@shared/workbench-deeds.js';
import { navIndex } from '@shared/workbench-nav.js';
import { WORLD_SLOTS, type WorldSnapshot } from '@shared/workbench-slots.js';
import { answerAsk, briefAddress, isAnswerOnly, parseWorkbenchSentence, type VoiceWorld, type WorkbenchSaid } from '@shared/workbench-sentences.js';
import { createWorkbenchDeeds } from '../src/main/services/workbench-deeds.js';
import { BRIEF_HEARD_MS, SAID_FRESH_MS, createDeedDoor, createHeardLedger, createSaidLedger, type ControlFrom, type RunningName } from '../src/main/services/workbench-door.js';

const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const T0 = 1_800_000_000_000;

const STALKER = { row: 'row-stalker', conv: 'c-1', node: 'u1', name: 'Stalker' };
const HANDS = { row: 'row-hands', conv: 'c-2', node: 'u3', name: 'JARVIS Hands' };
const AGENTS = [STALKER, HANDS];

const rosterOf = (agents: readonly typeof STALKER[]): AgentsReport => ({
  v: 1, at: T0, hooks: 'on',
  orbs: agents.map((a) => ({ id: a.conv, label: a.name, node: a.node, hallmark: 0, state: 'idle' as const, source: 'hook' as const, console: true }))
});

/**
 * RESTATED (review 4, 2026-11-30). The door was handed main's agents REPORT as `roster`, and looked
 * the spoken name up in it; the report's ids are what a hook's body can move (review 4, F1). The name
 * is now looked up in main's own list of the sessions it started that run, each under the name the
 * board gives it (`running`), and its row comes from there. `rosterOf` is still what the WINDOW
 * binds against, with conversation ids, as the real window does; what it sends is only cross-checked.
 */
const runningOf = (agents: readonly typeof STALKER[]): RunningName[] => agents.map((a) => ({ session: a.row, name: a.name }));

function rig() {
  const state = { now: T0, inside: true, running: runningOf(AGENTS) as RunningName[] | null };
  const typed: [string, string][] = [];
  const performed: unknown[] = [];
  const sessions = AGENTS.map((a) => ({ id: a.row, boardId: 'root', nodeId: a.node, nodeName: a.name, mode: 'embedded', state: 'running', claudeSessionId: a.conv })) as unknown as SessionInfo[];
  const deeds = createWorkbenchDeeds({
    trustedRoots: () => ['c:/dev'], look: () => null, sessions: () => sessions, phase: () => 'idle', orbState: () => 'idle', nodes: () => [], showTab: () => true,
    openInEditor: async () => ({ ok: true }), reveal: () => undefined, showNode: () => ({ shown: true, centred: false }), startService: () => ({ ok: true }),
    typeLine: (id, text) => { typed.push([id, text]); return { ok: true }; }
  });
  const rows = new Map<string, string>(AGENTS.flatMap((a) => [[a.row, a.row], [a.conv, a.row]] as [string, string][]));
  const heard = createHeardLedger();
  const door = createDeedDoor({
    inside: () => state.inside, heard, now: () => state.now, log: () => undefined,
    perform: (deed, by) => { performed.push(deed); return deeds.perform(deed, by); },
    running: () => state.running, sessionRow: (id) => rows.get(id) ?? null
  });
  const say = (sentence: string): void => { heard.note(sentence, state.now); };
  const brief = (session: string, text: string, by: unknown = 'voice'): Promise<DeedResult> => door({ deed: 'brief', session, text }, by);
  return { state, typed, performed, heard, door, say, brief };
}

const error = (r: DeedResult): string => (r.ok ? '' : r.error);
/** An empty map: nothing here is about places. */
const NO_MAP: WorldSnapshot = { n: WORLD_SLOTS, rev: 0, at: T0, roots: [], containers: [], entries: [] };

/* ────────────────────────── F6: the reviewer's cases ────────────────────────── */

describe('F6: a brief is what MAIN reads out of the sentence it heard, not what a window says was meant', () => {
  const HEARD = "Jarvis, tell Stalker don't delete the release branch, and do not force push, send";
  const MEANT = "don't delete the release branch, and do not force push";

  it('R5a: a sub-phrase of a negated order, sent to ANOTHER agent, is refused; nothing is typed', async () => {
    const r = rig();
    r.say(HEARD);
    // Exactly what the faulty window sent, and went through before.
    const forged = await r.brief(HANDS.row, 'delete the release branch');
    expect(forged.ok).toBe(false);
    expect(error(forged)).toMatch(/THOSE ARE NOT THE WORDS I HEARD AFTER ITS NAME/);
    expect(r.typed).toEqual([]);
    // The same sub-phrase to the agent he DID name: still not his sentence.
    expect((await r.brief(STALKER.row, 'delete the release branch')).ok).toBe(false);
    // His whole sentence, to an agent he did NOT name.
    const other = await r.brief(HANDS.conv, MEANT);
    expect(error(other)).toMatch(/I HEARD THAT FOR ANOTHER AGENT/);
    // Every other way of cutting it: a word less, a word more, another case, the plain form, a prefix, the name left on.
    for (const text of ["don't delete the release branch", `${MEANT} now`, MEANT.toUpperCase(), 'dont delete the release branch and do not force push', 'force push', `Stalker ${MEANT}`, ` ${MEANT}`, `${MEANT},`]) {
      expect((await r.brief(STALKER.row, text)).ok, JSON.stringify(text)).toBe(false);
    }
    expect(r.typed).toEqual([]);
    expect(r.performed).toEqual([]);
    // None of those spent it. What he said, to whom he said it: typed once, as heard.
    expect(await r.brief(STALKER.conv, MEANT)).toEqual({ ok: true, said: 'SENT TO STALKER' });
    expect(r.typed).toEqual([[STALKER.row, MEANT]]);
  });

  it('R5b: one sentence, one brief: a second from the same sentence is refused', async () => {
    const r = rig();
    r.say(HEARD);
    expect((await r.brief(STALKER.row, MEANT)).ok).toBe(true);
    for (const text of [MEANT, 'force push', 'delete the release branch']) expect((await r.brief(STALKER.row, text)).ok, text).toBe(false);
    expect(r.typed).toHaveLength(1);
    // Said twice, it is sent twice: each hearing is its own sentence.
    r.say(HEARD); r.say(HEARD);
    expect((await r.brief(STALKER.row, MEANT)).ok).toBe(true);
    expect((await r.brief(STALKER.row, MEANT)).ok).toBe(true);
    expect((await r.brief(STALKER.row, MEANT)).ok).toBe(false);
    expect(r.typed).toHaveLength(3);
  });

  it('R5c: a sentence that was no brief at all vouches for nothing; and words that are only an answer are never a brief', async () => {
    const r = rig();
    r.say('what happens if I say yes to all of them');
    const yes = await r.brief(STALKER.row, 'yes');
    expect(yes).toEqual({ ok: false, error: 'I DID NOT HEAR A BRIEF IN THE LAST 15 SECONDS — "TELL <NAME>", YOUR WORDS, THEN "SEND", ONCE. NOTHING SENT' });
    for (const text of ['what happens if I say yes to all of them', 'say yes to all of them', 'all of them']) expect((await r.brief(STALKER.row, text)).ok, text).toBe(false);
    // Sentences that hold a session's name and are still not a brief: no spoken "send"; a question; the Face's.
    for (const sentence of ['tell stalker run the tests', 'did stalker run the tests', 'ask the face to tell stalker run the tests send', 'stalker run the tests send']) {
      r.say(sentence);
      expect((await r.brief(STALKER.row, 'run the tests')).ok, sentence).toBe(false);
    }
    // A brief sentence whose words are nothing but an answer to a prompt: a sentence never answers one.
    for (const answer of ['yes', 'allow', 'Yes.', '2', 'go ahead']) {
      r.say(`tell Stalker ${answer} send`);
      const sent = await r.brief(STALKER.row, answer);
      expect(error(sent), answer).toMatch(/READS AS AN ANSWER TO A PROMPT/);
      expect(isAnswerOnly(answer)).toBe(true);
    }
    expect(r.typed).toEqual([]);
  });

  it('R5d: fifteen seconds, and not a millisecond more', async () => {
    const r = rig();
    r.say('tell Stalker one two three send');
    r.state.now += BRIEF_HEARD_MS + 1;
    expect((await r.brief(STALKER.row, 'one two three')).ok).toBe(false);
    r.say('tell Stalker one two three send');
    r.state.now += BRIEF_HEARD_MS;
    expect((await r.brief(STALKER.row, 'one two three')).ok).toBe(true);
    expect(r.typed).toEqual([[STALKER.row, 'one two three']]);
  });

  it('R5e: who asked is not the window\'s to dress up: an object for `by`, an extra field, a key', async () => {
    const r = rig();
    r.say('tell Stalker Run the tests send');
    expect((await r.door({ deed: 'brief', session: STALKER.row, text: 'Run the tests', by: 'voice' }, { toString: () => 'voice' })).ok).toBe(false);
    expect(error(await r.brief(STALKER.row, 'Run the tests', 'key'))).toMatch(/A TYPED BRIEF HAS NO WAY IN/);
    expect(error(await r.brief(STALKER.row, 'Run the tests', 'hand'))).toMatch(/A HAND NEVER HANDS AN AGENT WORDS/);
    expect(r.typed).toEqual([]);
    // None of that spent the sentence; and what is carried out is MAIN'S reading: its own row, its own text, no field of the window's.
    expect((await r.door({ deed: 'brief', session: STALKER.conv, text: 'Run the tests', also: 'rm -rf', by: 'hand' }, 'voice')).ok).toBe(true);
    expect(r.performed[r.performed.length - 1]).toEqual({ deed: 'brief', session: STALKER.row, text: 'Run the tests' });
    expect(r.typed).toEqual([[STALKER.row, 'Run the tests']]);
  });
});

describe('F6: the target is the agent NAMED in the sentence, resolved by main', () => {
  it('"tell it ... send" names nobody: who "it" is would be the window\'s say-so, so it is refused in words', async () => {
    const r = rig();
    for (const sentence of ['tell it run the tests send', 'tell this one run the tests send', 'tell that agent run the tests send', 'ask them run the tests send']) {
      r.say(sentence);
      for (const agent of AGENTS) {
        const sent = await r.brief(agent.row, 'run the tests');
        expect(sent.ok, sentence).toBe(false);
        expect(error(sent), sentence).toMatch(/^SAY ITS NAME — "TELL <NAME>", YOUR WORDS, THEN "SEND"\./);
      }
    }
    expect(r.typed).toEqual([]);
  });

  // RESTATED (review 4): "MAIN'S report of the sessions" was the agents report. It is main's list of the sessions it runs.
  it('the name is looked up in MAIN\'S own list of the sessions it runs: unknown there, two of that name, or nothing read, and no brief goes', async () => {
    const r = rig();
    r.say('tell Mallory run the tests send');
    expect(error(await r.brief(STALKER.row, 'run the tests'))).toMatch(/A NAME NO SESSION HAS NOW/);
    // Two sessions of one name: main cannot tell which he meant, whatever the window says.
    r.state.running = runningOf([STALKER, { ...HANDS, name: 'Stalker' }]);
    r.say('tell Stalker run the tests send');
    expect(error(await r.brief(STALKER.row, 'run the tests'))).toMatch(/TWO SESSIONS HAVE THAT NAME/);
    // The sessions have not been read: nothing can be resolved, so nothing is sent.
    r.state.running = null;
    expect((await r.brief(STALKER.row, 'run the tests')).ok).toBe(false);
    expect(r.typed).toEqual([]);
    // A door that was given no list of who runs and no rows at all lets no brief through.
    const heard = createHeardLedger();
    heard.note('tell Stalker run the tests send', T0);
    const bare = createDeedDoor({ inside: () => true, perform: async () => ({ ok: true }), heard, now: () => T0, log: () => undefined });
    expect((await bare({ deed: 'brief', session: STALKER.row, text: 'run the tests' }, 'voice')).ok).toBe(false);
    expect(heard.fresh(T0)).toBe(1);
  });

  it('the session the window names must be THAT agent\'s, by the row SkynetOS holds: an id main does not know is nobody', async () => {
    const r = rig();
    r.say('tell JARVIS Hands open the log send');
    for (const session of [STALKER.row, STALKER.conv, 'made-up-session', '']) expect((await r.brief(session, 'open the log')).ok, session).toBe(false);
    expect(await r.brief(HANDS.conv, 'open the log')).toEqual({ ok: true, said: 'SENT TO JARVIS HANDS' });
    expect(r.typed).toEqual([[HANDS.row, 'open the log']]);
  });
});

describe('F6: the honest window still gets through, word for word', () => {
  const world = (): VoiceWorld => ({ by: 'voice', latch: null, selected: null, index: navIndex(NO_MAP), agents: rosterOf(AGENTS) });

  it('what the JARVIS window binds a heard brief to is exactly what main reads out of the same sentence', async () => {
    for (const [sentence, to, text] of [
      ['Tell Stalker run the Gradle build, then stop. Send', STALKER, 'run the Gradle build, then stop.'],
      ['Jarvis, tell the Stalker agent to run the tests, send', STALKER, 'run the tests'],
      ['ask JARVIS Hands: what is on the screen? Send.', HANDS, 'what is on the screen?'],
      ['please tell stalker   do NOT touch main   send', STALKER, 'do NOT touch main']
    ] as const) {
      const r = rig();
      // As the turn engine notes it: one line, runs of whitespace one space.
      const heard = sentence.replace(/\s+/g, ' ').trim();
      r.say(heard);
      const parsed = parseWorkbenchSentence(stripPreamble(heard), heard);
      expect(parsed?.ask.ask, sentence).toBe('brief');
      const answer = answerAsk(parsed!.ask, world());
      expect(answer, sentence).toMatchObject({ kind: 'deed', deed: { deed: 'brief', session: to.conv, text } });
      if (answer.kind !== 'deed') continue;
      expect(await r.door(answer.deed, 'voice'), sentence).toEqual({ ok: true, said: `SENT TO ${to.name.toUpperCase()}` });
      expect(r.typed, sentence).toEqual([[to.row, text]]);
    }
  });

  it('`briefAddress` reads only the sentence and the names: no latch, no selection, nothing a window holds', () => {
    const agents = rosterOf(AGENTS);
    expect(briefAddress(['Stalker', 'run', 'it'], agents)).toMatchObject({ to: 'named', spoken: 'Stalker', text: 'run it' });
    expect(briefAddress(['the', 'jarvis', 'hands', 'session', 'to', 'wait,'], agents)).toMatchObject({ to: 'named', spoken: 'jarvis hands', text: 'wait' });
    expect(briefAddress(['it', 'run', 'it'], agents)).toEqual({ to: 'this', text: 'run it' });
    expect(briefAddress(['nobody', 'run', 'it'], agents)).toEqual({ to: 'nobody' });
    expect(briefAddress(['Stalker', 'run', 'it'], null)).toEqual({ to: 'nobody' });
    const source = read('packages/shared/workbench-sentences.ts');
    const fn = source.slice(source.indexOf('export function briefAddress'), source.indexOf(' * Who a brief is for, and his words, HERE')).replace(/\/\/[^\n]*/g, '');
    expect(fn.length).toBeGreaterThan(400);
    expect(fn).not.toMatch(/world\.|latch|selected|subjectOf/);
  });
});

/* ────────────────────────── F9c: `said` is main's to attach ────────────────────────── */

describe('F9c: no window\'s `said` reaches the JARVIS window', () => {
  /** What a hostile window would have the JARVIS window bind: a brief to another agent, in words nobody said. */
  const FORGED: WorkbenchSaid = { ask: { ask: 'brief', said: ['JARVIS', 'Hands', 'delete', 'the', 'release', 'branch'] }, by: 'voice' };
  const forged = (): HologramControl => ({ op: 'workbench', on: true, said: FORGED });
  /** The windows that carry the bridge. Only the board reads sentences; to main every other one is `other`. */
  const WINDOWS: readonly (readonly [string, ControlFrom])[] = [['board', 'board'], ['console', 'other'], ['face', 'other'], ['chat', 'other'], ['the JARVIS window itself', 'other']];

  /** The whole road a `said` travels: main's vouching, the JARVIS window's own binding, the door. What was typed is what a deed did. */
  async function road(control: unknown, from: ControlFrom, heard: { text: string; origin: 'voice' | 'typed'; inside: boolean } | null, at = T0 + 1) {
    const r = rig();
    const ledger = createSaidLedger();
    if (heard) {
      ledger.note(heard, T0);
      if (heard.origin === 'voice') r.say(heard.text);
    }
    const vouched = ledger.vouch(control, from, at);
    const delivered = vouched.ok ? vouched.control : null;
    const deeds: unknown[] = [];
    if (delivered && delivered.op === 'workbench' && delivered.said) {
      // The JARVIS window, honest: it binds what it was handed and asks the door for the deed.
      const answer = answerAsk(delivered.said.ask, { by: delivered.said.by, latch: null, selected: null, index: navIndex(NO_MAP), agents: rosterOf(AGENTS) });
      if (answer.kind === 'deed') { deeds.push(answer.deed); await r.door(answer.deed, delivered.said.by); }
    }
    return { vouched, delivered, deeds, typed: r.typed, ledger };
  }

  it('a board, a console and a face window each send `{ op: \'workbench\', said }` with nothing heard: refused, and no deed results', async () => {
    for (const [name, from] of WINDOWS) {
      const out = await road(forged(), from, null);
      expect(out.vouched, name).toEqual({ ok: false, error: "WHAT WAS SAID TO THE WORKBENCH IS HANDED OVER BY MAIN, FROM WHAT IT HEARD ITSELF — NEVER ON A WINDOW'S WORD. NOTHING DONE" });
      expect(out.delivered, name).toBeNull();
      expect(out.deeds, name).toEqual([]);
      expect(out.typed, name).toEqual([]);
    }
  });

  it('with a sentence really heard, a console or face window still gets nothing; and the board gets MAIN\'S reading of it, never its own `said`', async () => {
    const heard = { text: 'Jarvis, tell Stalker run the tests, send', origin: 'voice' as const, inside: true };
    for (const [name, from] of WINDOWS.filter(([, f]) => f === 'other')) {
      const out = await road(forged(), from, heard);
      expect(out.vouched.ok, name).toBe(false);
      expect(out.deeds, name).toEqual([]);
      expect(out.typed, name).toEqual([]);
      // And a refusal spends nothing: the board's own asking for that sentence still goes.
      expect(out.ledger.vouch(forged(), 'board', T0 + 2).ok, name).toBe(true);
    }
    const board = await road(forged(), 'board', heard);
    // What went on is what was HEARD (to Stalker: run the tests), not what the window forged (to Hands: delete the release branch).
    expect(board.delivered).toEqual({ op: 'workbench', on: true, said: { ask: { ask: 'brief', said: ['Stalker', 'run', 'the', 'tests'] }, by: 'voice' } });
    expect(board.deeds).toEqual([{ deed: 'brief', session: STALKER.conv, text: 'run the tests' }]);
    expect(board.typed).toEqual([[STALKER.row, 'run the tests']]);
    expect(JSON.stringify(board.delivered)).not.toMatch(/Hands|delete|release/);
    // Once: the same sentence does not vouch for a second asking.
    expect(board.ledger.vouch(forged(), 'board', T0 + 3).ok).toBe(false);
  });

  it('the board is given nothing for a sentence heard OUTSIDE the globe, one that is not the Workbench\'s, one gone stale, or one dated after now', async () => {
    const inside = { text: 'bring the docs folder', origin: 'voice' as const, inside: true };
    expect((await road(forged(), 'board', { ...inside, inside: false })).vouched.ok).toBe(false);
    expect((await road(forged(), 'board', { ...inside, text: 'what time is it' })).vouched.ok).toBe(false);
    expect((await road(forged(), 'board', inside, T0 + SAID_FRESH_MS + 1)).vouched.ok).toBe(false);
    expect((await road(forged(), 'board', inside, T0 - 1)).vouched.ok).toBe(false);
    const ok = await road(forged(), 'board', inside, T0 + SAID_FRESH_MS);
    expect(ok.delivered).toEqual({ op: 'workbench', on: true, said: { ask: { ask: 'bring', target: { the: 'name', words: 'the docs folder' } }, by: 'voice' } });
    expect(ok.typed).toEqual([]);
  });

  it('who asked is where MAIN got the sentence: a typed line is a key, whatever the window claims, and a typed brief types nothing', async () => {
    const out = await road(forged(), 'board', { text: 'tell Stalker run the tests send', origin: 'typed', inside: true });
    expect(out.delivered).toMatchObject({ said: { by: 'key' } });
    expect(out.deeds).toEqual([{ deed: 'brief', session: STALKER.conv, text: 'run the tests' }]);
    expect(out.typed).toEqual([]);
  });

  it('a control with no `said` passes as it was, and a Workbench one is rebuilt from the op alone', () => {
    const ledger = createSaidLedger();
    const panel = { op: 'panel', panel: 'train' };
    expect(ledger.vouch(panel, 'other', T0)).toEqual({ ok: true, control: panel });
    expect(ledger.vouch({ op: 'workbench', on: true, junk: { ask: 'brief' }, by: 'voice' }, 'other', T0)).toEqual({ ok: true, control: { op: 'workbench', on: true } });
    expect(ledger.vouch({ op: 'workbench', on: 'yes' }, 'board', T0)).toEqual({ ok: true, control: { op: 'workbench', on: false } });
    expect(ledger.vouch({ op: 'workbench', on: true, said: undefined }, 'other', T0)).toEqual({ ok: true, control: { op: 'workbench', on: true } });
    // Anything in `said` at all is a `said`: null, a string, an empty object.
    for (const said of [null, '', 'bring it', {}, []]) expect(ledger.vouch({ op: 'workbench', on: true, said }, 'other', T0).ok, JSON.stringify(said)).toBe(false);
    for (const junk of [null, undefined, 5, 'workbench', []]) expect(ledger.vouch(junk, 'board', T0).ok).toBe(false);
  });

  it('main\'s own voice path (no board open) is vouched the same way, and says who asked from where it got the sentence', () => {
    const ledger = createSaidLedger();
    ledger.note({ text: 'go back', origin: 'voice', inside: true }, T0);
    expect(ledger.vouch({ op: 'workbench', on: true, said: { ask: { ask: 'back' }, by: 'voice' } }, 'main', T0 + 5)).toEqual({ ok: true, control: { op: 'workbench', on: true, said: { ask: { ask: 'back' }, by: 'voice' } } });
    expect(read('src/main/services/voice-only.ts')).toMatch(/const vouched = vouchWorkbenchControl\(intent\.control, 'main'\);\s+if \(!vouched\.ok\) return vouched\.error;\s+const result = await sendHologramControl\(vouched\.control\);/);
  });

  it('held in the source: every window\'s `hologram:control` goes through the vouching before its handler, and main records what it hands out', () => {
    const ipc = read('src/main/ipc.ts');
    const gate = ipc.indexOf("if (channel === 'hologram:control') {");
    expect(gate).toBeGreaterThan(0);
    const block = ipc.slice(gate, ipc.indexOf('return await handler(...args);', gate));
    expect(block).toMatch(/const vouched = vouchWorkbenchControl\(args\[0\], event\.sender === boardWindow\(\)\?\.webContents \? 'board' : 'other'\);\s+if \(!vouched\.ok\) return \{ ok: false, said: '', error: vouched\.error \};\s+args\[0\] = vouched\.control;/);
    // It is inside `registerIpc`'s one handler, after every sender rule, and nothing else in main sends a window's control on.
    expect(gate).toBeGreaterThan(ipc.indexOf('export function registerIpc(): void {'));
    expect(gate).toBeGreaterThan(ipc.indexOf('isConfirmMethod(channel) && !isConfirmSender(event.sender, String(args[0]))'));
    expect(ipc.split('sendHologramControl(').length - 1).toBe(1);
    // No agent and no phone can call it at all.
    expect((AGENT_METHODS as readonly string[]).includes('hologram:control')).toBe(false);
    expect((REMOTE_METHODS as readonly string[]).includes('hologram:control')).toBe(false);
    // The one place a sentence handed out is recorded: as the turn engine hands it to the windows, with where main got it.
    const index = read('src/main/index.ts');
    expect(index).toMatch(/onSentence: \(heard, origin\) => \{[\s\S]{0,700}?noteSentenceOut\(\{ text: heard\.text, origin, inside, /);
    const turn = read('src/main/services/turn.ts');
    expect(turn).toContain('handlers?.onSentence({ text: line, confidence: meta.confidence, ms: meta.ms, turnId: next.turnId }, meta.origin);');
    // A held sentence whose origin was not kept is NOT taken to have been heard.
    expect(turn).toContain("const origin = pendingOrigin && pendingOrigin.text === next.transcript ? pendingOrigin.origin : 'typed';");
    for (const file of ['src/main/ipc.ts', 'src/main/services/hologram-control.ts', 'src/main/services/console-window.ts', 'src/main/services/voice-only.ts']) {
      expect(read(file), file).not.toContain('noteSentenceOut');
    }
  });
});
