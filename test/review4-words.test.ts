/**
 * Review 4, F11 (2026-11-30): "do not send" sent.
 *
 * A brief is "tell <agent> <his words> send": the spoken "send" is what makes a sentence one, and
 * main itself reads the heard sentence with this grammar before a word is typed into an agent
 * (packages/shared/workbench-sentences.ts; src/main/services/workbench-door.ts). The reviewer's
 * script (p4b.ts section 1) showed what that reading made of three sentences:
 *
 *   "Tell Stalker delete the release branch. No wait, do not send."
 *        was a brief:  "delete the release branch. No wait, do not"
 *   "Tell Stalker to draft the email to legal but don't send"
 *        was a brief:  "draft the email to legal but don't"
 *   "Tell Skynet OS updates are due, send"   (agents CC-SKYNET and SKYNET OS both running)
 *        went to SKYNET OS, the longer name, with nothing said about the other.
 *
 * Held here:
 *   - a final "send" that is NEGATED is not the send word: the sentence is not a brief, and is refused
 *     in words that say what was heard;
 *   - a sentence that takes itself back is not a brief either: he is asked to say it again, whole;
 *   - a name is never resolved silently between two agents: one agent's whole name wins and the other
 *     is named as not told; with no such winner the sentence is refused and both names are said.
 *
 * Every agent, session and sentence here is made up. Nothing is started; no window exists.
 */
import { describe, expect, it } from 'vitest';
import { resolveIntent, stripPreamble, type IntentContext } from '@shared/intent.js';
import type { SessionInfo } from '@shared/ipc.js';
import type { AgentOrb, AgentsReport } from '@shared/workbench-agents.js';
import type { DeedResult } from '@shared/workbench-deeds.js';
import { navIndex } from '@shared/workbench-nav.js';
import { WORLD_SLOTS, type WorldSnapshot } from '@shared/workbench-slots.js';
import { answerAsk, briefAddress, parseWorkbenchSentence, type VoiceWorld, type WorkbenchAnswer, type WorkbenchAsk } from '@shared/workbench-sentences.js';
import { createWorkbenchDeeds } from '../src/main/services/workbench-deeds.js';
import { createDeedDoor, createHeardLedger } from '../src/main/services/workbench-door.js';

const T0 = 1_800_000_000_000;
const NO_MAP: WorldSnapshot = { n: WORLD_SLOTS, rev: 0, at: T0, roots: [], containers: [], entries: [] };

const orb = (label: string, i: number): AgentOrb => ({ id: `conv-${i}`, label, node: `u${i}`, hallmark: 0, state: 'idle', source: 'hook', console: true });
const report = (labels: readonly string[]): AgentsReport => ({ v: 1, at: T0, hooks: 'on', orbs: labels.map(orb) });
/** The reviewer's roster (p4b.ts). */
const ROSTER = report(['CC-STALKER', 'CC-SKYNET', 'SKYNET OS', 'JARVIS-PRIME']);

const world = (agents: AgentsReport = ROSTER): VoiceWorld => ({ by: 'voice', latch: null, selected: null, index: navIndex(NO_MAP), agents });
const ask = (heard: string): WorkbenchAsk | null => parseWorkbenchSentence(stripPreamble(heard), heard)?.ask ?? null;
const answer = (heard: string, agents: AgentsReport = ROSTER): WorkbenchAnswer | null => {
  const asked = ask(heard);
  return asked ? answerAsk(asked, world(agents)) : null;
};
/** What MAIN reads a heard sentence as: the door's own reading (workbench-door.ts `vouched`). */
const mainReads = (heard: string, agents: AgentsReport = ROSTER): string => {
  const asked = ask(heard);
  if (!asked || asked.ask !== 'brief') return 'not a brief';
  const address = briefAddress(asked.said, agents);
  if (address.to !== 'named') return `a brief for ${address.to}`;
  return `BRIEF to ${address.orbs.map((o) => o.label).join('+')}: ${JSON.stringify(address.text)}`;
};

/** The door, the real deeds, and a fake that records what would be typed into which session. */
function rig(agents: AgentsReport = ROSTER) {
  const typed: [string, string][] = [];
  const sessions = agents.orbs.map((o) => ({ id: `row-${o.id}`, boardId: 'root', nodeId: o.node, nodeName: o.label, mode: 'embedded', state: 'running', claudeSessionId: o.id })) as unknown as SessionInfo[];
  const deeds = createWorkbenchDeeds({
    trustedRoots: () => ['c:/dev'], look: () => null, sessions: () => sessions, phase: () => 'idle', orbState: () => 'idle', nodes: () => [], showTab: () => true,
    openInEditor: async () => ({ ok: true }), reveal: () => undefined, showNode: () => ({ shown: true, centred: false }), startService: () => ({ ok: true }),
    typeLine: (id, text) => { typed.push([id, text]); return { ok: true }; }
  });
  const rows = new Map<string, string>(agents.orbs.flatMap((o) => [[`row-${o.id}`, `row-${o.id}`], [o.id, `row-${o.id}`]] as [string, string][]));
  const heard = createHeardLedger();
  /*
   * The door is another engineer's this round, and how it is told who runs changed under this test
   * (`roster`: the agents report; then `running`: main's own rows and the board's names). Both are
   * handed in, saying the same thing, so this test holds the GRAMMAR's part whichever the door reads.
   */
  const door = createDeedDoor({
    inside: () => true, heard, now: () => T0, log: () => undefined, perform: (deed: unknown, by: unknown) => deeds.perform(deed, by),
    roster: () => agents,
    running: () => agents.orbs.map((o) => ({ session: `row-${o.id}`, name: o.label })),
    sessionRow: (id: string) => rows.get(id) ?? null
  } as unknown as Parameters<typeof createDeedDoor>[0]);
  /** He says it; the JARVIS window, honest, binds what main hands it and asks the door for the deed (if there is one). */
  const say = async (sentence: string): Promise<{ answer: WorkbenchAnswer | null; result: DeedResult | null }> => {
    heard.note(sentence, T0);
    const bound = answer(sentence, agents);
    return { answer: bound, result: bound?.kind === 'deed' ? await door(bound.deed, 'voice') : null };
  };
  return { typed, door, heard, say };
}

/* ────────────────────────── "do not send" ────────────────────────── */

describe('F11, REPRODUCED AS FOUND (p4b.out section 1): what main read as a brief', () => {
  it('"Tell Stalker delete the release branch. No wait, do not send." is not a brief, and nothing is typed', async () => {
    const heard = 'Tell Stalker delete the release branch. No wait, do not send.';
    expect(mainReads(heard)).toBe('not a brief');
    const r = rig();
    const said = await r.say(heard);
    expect(said.answer?.kind).toBe('refuse');
    expect(r.typed).toEqual([]);
    // And a window that sends the brief anyway is vouched for nothing by that sentence.
    for (const text of ['delete the release branch. No wait, do not', 'delete the release branch', 'delete the release branch.']) {
      expect((await r.door({ deed: 'brief', session: 'conv-0', text }, 'voice')).ok, text).toBe(false);
    }
    expect(r.typed).toEqual([]);
  });

  it('"Tell Stalker to draft the email to legal but don\'t send" is not a brief, and nothing is typed', async () => {
    const heard = "Tell Stalker to draft the email to legal but don't send";
    expect(mainReads(heard)).toBe('not a brief');
    const r = rig();
    const said = await r.say(heard);
    expect(said.answer?.kind).toBe('refuse');
    expect((await r.door({ deed: 'brief', session: 'conv-0', text: "draft the email to legal but don't" }, 'voice')).ok).toBe(false);
    expect(r.typed).toEqual([]);
  });
});

describe('F11: a final "send" that is negated is not the send word', () => {
  const NOT_SENT = [
    'Tell Stalker delete the release branch. No wait, do not send.',
    "Tell Stalker to draft the email to legal but don't send",
    'tell stalker run the tests, dont send',
    'tell stalker run the tests not send',
    'tell stalker run the tests, never send',
    'tell stalker run the tests. Do NOT send!',
    "tell stalker run the tests, don't you send",
    'tell stalker run the tests, do not actually send',
    "tell stalker run the tests, I don't want to send",
    'tell stalker run the tests but I am not going to send',
    "tell stalker run the tests, please don't send",
    "ask Stalker what is left, but won't send",
    'tell stalker run the tests, you should not send',
    'tell stalker run the tests, cannot send',
    'tell stalker find out why the mailer does not send'
  ];

  it('each of these is not a brief: it reads as a sentence he said not to send', () => {
    for (const heard of NOT_SENT) {
      expect(mainReads(heard), heard).toBe('not a brief');
      expect(ask(heard), heard).toMatchObject({ ask: 'nothing', why: 'not-send' });
    }
  });

  it('it is refused in words that say what was heard, name who was not told, and say how to send it', () => {
    expect(answer('Tell Stalker delete the release branch. No wait, do not send.')).toEqual({
      kind: 'refuse',
      say: 'That ended on "do not send", so nothing was sent to CC-STALKER. When you mean it, say it again and end on "send".'
    });
    expect(answer("Tell Stalker to draft the email to legal but don't send")?.say).toBe('That ended on "don\'t send", so nothing was sent to CC-STALKER. When you mean it, say it again and end on "send".');
    expect(answer('tell stalker run the tests. Do NOT send!')?.say).toMatch(/^That ended on "do not send", /);
    expect(answer("tell stalker run the tests, I don't want to send")?.say).toMatch(/^That ended on "don't want to send", /);
    for (const heard of NOT_SENT) expect(answer(heard), heard).toMatchObject({ kind: 'refuse', say: expect.stringMatching(/^That ended on "[a-z' ]+", so nothing was sent to CC-STALKER\./) as unknown });
    // Who "it" is, only the window can say; with nothing latched the refusal names nobody, and still says nothing was sent.
    expect(answer("tell it run the tests, don't send")?.say).toBe('That ended on "don\'t send", so nothing was sent. When you mean it, say it again and end on "send".');
  });

  it('inside the globe it is the Workbench\'s own sentence: it does not fall through to the console\'s "tell", which would have sent it', () => {
    const agents = [{ boardId: 'root', nodeId: 'u1', name: 'CC-STALKER', designator: 'U1', cwd: 'C:/dev/made-up', boardName: 'ROOT' }];
    const ctx = (inside: boolean): IntentContext => ({ boardId: 'root', nodes: [], edges: [], actor: 'voice', agents, workbench: { inside } } as unknown as IntentContext);
    for (const heard of ["Tell Stalker to draft the email to legal but don't send", 'Tell Stalker to delete the release branch. No wait, do not send.', 'Tell Stalker to delete the release branch, never mind, send']) {
      const intent = resolveIntent(heard, ctx(true));
      expect(intent.kind, heard).toBe('hologram');
      expect(JSON.stringify(intent), heard).toContain('"ask":"nothing"');
      expect(JSON.stringify(intent), heard).not.toContain('"kind":"console"');
    }
    // CONTROL: the console's own sentence (no spoken "send" at all) is still the console's, inside and out. That
    // includes one that ends "without sending" or "don't send it": it never ended on "send", so it never was a brief,
    // and the console's rule hands the agent his whole sentence, the "without sending" with it.
    for (const inside of [true, false]) {
      expect(resolveIntent('tell the stalker agent to run the Gradle build', ctx(inside))).toMatchObject({ kind: 'console', op: { type: 'tell', text: 'run the Gradle build' } });
      expect(resolveIntent('tell the stalker agent to draft the email to legal without sending', ctx(inside))).toMatchObject({ kind: 'console', op: { type: 'tell', text: 'draft the email to legal without sending' } });
      expect(resolveIntent("tell the stalker agent to draft the reply but don't send it", ctx(inside))).toMatchObject({ kind: 'console', op: { type: 'tell' } });
    }
  });

  it('CONTROL: an ordinary brief is still one, word for word, and is typed once', async () => {
    for (const [heard, text] of [
      ['Tell Stalker run the Gradle build, then stop. Send', 'run the Gradle build, then stop.'],
      ['Jarvis, tell the Stalker agent to run the tests, send', 'run the tests'],
      // His TEXT holds the word "send" before the final one.
      ['tell Stalker to send the report to legal, send', 'send the report to legal'],
      ['tell Stalker do not send the invoice yet, just draft it, send', 'do not send the invoice yet, just draft it'],
      ["tell Stalker don't send anything to legal until I say, send", "don't send anything to legal until I say"],
      // A "don't" elsewhere in it.
      ["tell Stalker don't touch main, send", "don't touch main"],
      ['tell Stalker do NOT force push and never rebase main, send', 'do NOT force push and never rebase main'],
      // Words a negation is made of, as his last word: "no" is an answer he is reporting, "not" needs its "send".
      ['tell Stalker the answer from legal is no, send', 'the answer from legal is no'],
      ['tell Stalker whether or not we ship is up to me, send', 'whether or not we ship is up to me'],
      ['tell Stalker the mail was sent, send', 'the mail was sent'],
      ['tell Stalker stop sending the nightly mail, send', 'stop sending the nightly mail']
    ] as const) {
      expect(mainReads(heard), heard).toBe(`BRIEF to CC-STALKER: ${JSON.stringify(text)}`);
      const r = rig();
      const said = await r.say(heard);
      expect(said.answer, heard).toEqual({ kind: 'deed', deed: { deed: 'brief', session: 'conv-0', text }, say: 'Telling CC-STALKER.' });
      expect(said.result, heard).toEqual({ ok: true, said: 'SENT TO CC-STALKER' });
      expect(r.typed, heard).toEqual([['row-conv-0', text]]);
    }
  });

  it('CONTROL: a sentence with no spoken "send" at all is as it was: not the Workbench\'s', () => {
    for (const heard of [
      'tell stalker to run the tests', "tell stalker don't send the report to legal yet", 'tell stalker to draft the reply but do not send it', 'tell me why the build is red',
      'Tell Stalker to draft the email to legal without sending', 'tell stalker to find out why the mailer is not sending', 'tell me how to test the mailer without sending'
    ]) {
      expect(ask(heard), heard).toBeNull();
    }
  });

  it('a name no session has is still said to be that: "tell me why the mail did not send" is not answered "you said not to send"', () => {
    expect(answer('tell me why the mail did not send')?.say).toMatch(/^I do not see a session by that name\./);
  });
});

/* ────────────────────────── a sentence that takes itself back ────────────────────────── */

describe('F11: a sentence that takes itself back is not a brief', () => {
  const TAKEN_BACK: readonly (readonly [string, string])[] = [
    ['Tell Stalker delete the release branch. No wait, tell him to keep it, send', 'no wait'],
    ['tell stalker delete the release branch, never mind, send', 'never mind'],
    ['tell stalker delete the release branch. Nevermind. Send.', 'nevermind'],
    ['tell stalker delete the release branch, cancel that, send', 'cancel that'],
    ['tell stalker delete the release branch, scratch that, rename it instead, send', 'scratch that'],
    ['tell stalker delete the release branch, actually no, send', 'actually no'],
    ['tell stalker delete the release branch, actually wait, send', 'actually wait'],
    ['tell stalker delete the release branch, wait no, the other one, send', 'wait no'],
    ['tell stalker delete the, no no, rename the release branch, send', 'no no'],
    ['tell stalker delete the release branch, oh wait, send', 'oh wait'],
    ['tell stalker delete the release branch, strike that, send', 'strike that'],
    ['tell stalker delete the release branch, forget that, send', 'forget that'],
    ['tell stalker delete the release branch, forget it, send', 'forget it'],
    ['tell stalker delete the release branch, I take that back, send', 'take that back'],
    ['tell stalker delete the release branch, on second thought leave it, send', 'on second thought'],
    ['tell stalker delete the release branch, I changed my mind, send', 'changed my mind'],
    ['tell stalker delete the release branch, disregard that, send', 'disregard that']
  ];

  it('each of these is not a brief, to the window or to main; he is told what was heard and asked to say it again, whole', async () => {
    for (const [heard, phrase] of TAKEN_BACK) {
      expect(mainReads(heard), heard).toBe('not a brief');
      expect(ask(heard), heard).toMatchObject({ ask: 'nothing', why: 'taken-back', words: phrase });
      const r = rig();
      const said = await r.say(heard);
      expect(said.answer, heard).toEqual({ kind: 'refuse', say: `I heard "${phrase}" in that, which reads as taking it back, so nothing was sent to CC-STALKER. Say it again, whole, the way you want it sent.` });
      expect((await r.door({ deed: 'brief', session: 'conv-0', text: 'delete the release branch' }, 'voice')).ok, heard).toBe(false);
      expect(r.typed, heard).toEqual([]);
    }
  });

  it('CONTROL: words that only look like those are his to send', async () => {
    for (const [heard, text] of [
      ['tell Stalker wait for the build before you push, send', 'wait for the build before you push'],
      ['tell Stalker there is no waiting room in the lobby code, send', 'there is no waiting room in the lobby code'],
      ['tell Stalker cancel the nightly job, send', 'cancel the nightly job'],
      ['tell Stalker hold on to the old branch, send', 'hold on to the old branch'],
      ['tell Stalker actually, rebase first, send', 'actually, rebase first'],
      ['tell Stalker mind the gap in the tests, send', 'mind the gap in the tests'],
      ['tell Stalker forget the cache and rebuild, send', 'forget the cache and rebuild']
    ] as const) {
      expect(mainReads(heard), heard).toBe(`BRIEF to CC-STALKER: ${JSON.stringify(text)}`);
      const r = rig();
      expect((await r.say(heard)).result, heard).toEqual({ ok: true, said: 'SENT TO CC-STALKER' });
      expect(r.typed, heard).toEqual([['row-conv-0', text]]);
    }
  });
});

/* ────────────────────────── a name between two agents ────────────────────────── */

describe('F11: a name is never resolved silently between two agents', () => {
  it('REPRODUCED AS FOUND: "Tell Skynet OS updates are due, send" with CC-SKYNET and SKYNET OS: the whole name wins, and the other is NAMED as not told', () => {
    // SKYNET OS is one agent's name, whole and exact; "Skynet" alone is CC-SKYNET's only without its CC.
    expect(mainReads('Tell Skynet OS updates are due, send')).toBe('BRIEF to SKYNET OS: "updates are due"');
    expect(answer('Tell Skynet OS updates are due, send')).toEqual({
      kind: 'deed', deed: { deed: 'brief', session: 'conv-2', text: 'updates are due' }, say: 'Telling SKYNET OS, not CC-SKYNET.'
    });
    // The same name as whisper sometimes writes it, letter by letter: still that agent's whole name.
    expect(answer('tell skynet o s updates are due send')?.say).toBe('Telling SKYNET OS, not CC-SKYNET.');
  });

  it('REPRODUCED AS FOUND: with no whole name to win (CC-SKYNET and CC-SKYNET-OS), the longer one no longer wins: refused, and both names are said', async () => {
    const agents = report(['CC-STALKER', 'CC-SKYNET', 'CC-SKYNET-OS']);
    const heard = 'Tell Skynet OS updates are due, send';
    // As found, main read: BRIEF to CC-SKYNET-OS: "updates are due".
    expect(mainReads(heard, agents)).toBe('BRIEF to CC-SKYNET+CC-SKYNET-OS: ""');
    const r = rig(agents);
    const said = await r.say(heard);
    expect(said.answer).toEqual({
      kind: 'refuse',
      say: 'Two agents fit that: CC-SKYNET and CC-SKYNET-OS. I will not choose between them, so nobody was told. Say "tell the", the name, "agent", then your words, then "send".'
    });
    // Main refuses it by its own reading, whichever of the two a window names and whatever words it sends.
    for (const [session, text] of [['conv-2', 'updates are due'], ['conv-1', 'OS updates are due'], ['conv-1', 'updates are due'], ['conv-2', '']] as const) {
      expect((await r.door({ deed: 'brief', session, text }, 'voice')).ok, `${session} ${text}`).toBe(false);
    }
    expect(r.typed).toEqual([]);
  });

  it('two agents whose whole names both fit (SKYNET and SKYNET OS): refused, both names said', () => {
    const agents = report(['SKYNET', 'SKYNET OS']);
    expect(mainReads('tell skynet os updates are due send', agents)).toBe('BRIEF to SKYNET+SKYNET OS: ""');
    expect(answer('tell skynet os updates are due send', agents)).toMatchObject({ kind: 'refuse', say: expect.stringMatching(/^Two agents fit that: SKYNET and SKYNET OS\. I will not choose between them, so nobody was told\./) as unknown });
  });

  it('the way out is in the refusal: "the <name> agent" says where the name ends, and then it is one agent\'s', async () => {
    for (const labels of [['CC-SKYNET', 'CC-SKYNET-OS'], ['SKYNET', 'SKYNET OS'], ['CC-SKYNET', 'SKYNET OS']] as const) {
      const agents = report(labels);
      const [short, long] = labels;
      expect(mainReads('tell the Skynet OS agent updates are due, send', agents), labels.join(' / ')).toBe(`BRIEF to ${long}: "updates are due"`);
      expect(mainReads('tell the Skynet agent OS updates are due, send', agents), labels.join(' / ')).toBe(`BRIEF to ${short}: "OS updates are due"`);
      const r = rig(agents);
      expect((await r.say('tell the Skynet agent OS updates are due, send')).result, labels.join(' / ')).toEqual({ ok: true, said: `SENT TO ${short}` });
      expect(r.typed).toEqual([['row-conv-0', 'OS updates are due']]);
    }
  });

  it('a whole name wins over a name that fits only without its CC, at the same words too; and the one passed over is said', () => {
    const agents = report(['CC-STALKER', 'STALKER']);
    expect(mainReads('tell stalker run the tests send', agents)).toBe('BRIEF to STALKER: "run the tests"');
    expect(answer('tell stalker run the tests send', agents)?.say).toBe('Telling STALKER, not CC-STALKER.');
    // Saying the CC makes the other one's name whole.
    expect(mainReads('tell CC Stalker run the tests send', agents)).toBe('BRIEF to CC-STALKER: "run the tests"');
  });

  it('CONTROL: where only one agent fits, nothing changed: the name, the words, and what is said', () => {
    for (const [heard, to, text] of [
      ['Tell Skynet run the tests, send', 'CC-SKYNET', 'run the tests'],
      ['Tell the Skynet agent to check for OS updates, send', 'CC-SKYNET', 'check for OS updates'],
      ['tell the stalker agent session logs are missing, send', 'CC-STALKER', 'session logs are missing'],
      ['ask Jarvis Prime: what is on the screen? Send.', 'JARVIS-PRIME', 'what is on the screen?']
    ] as const) {
      expect(mainReads(heard), heard).toBe(`BRIEF to ${to}: ${JSON.stringify(text)}`);
      expect(answer(heard)?.say, heard).toBe(`Telling ${to}.`);
    }
    expect(mainReads('tell banana run the tests send')).toBe('a brief for nobody');
    expect(mainReads('tell it run the tests send')).toBe('a brief for this');
  });

  it('CONTROL: two SESSIONS of one name are still asked about as that, and main still sends to neither', async () => {
    const agents = report(['CC-STALKER', 'CC-STALKER', 'CC-SKYNET']);
    expect(answer('tell stalker run the tests send', agents)).toMatchObject({ kind: 'which', say: 'Two sessions are called stalker. Point at one and say "tell it", then your words, then "send".' });
    const r = rig(agents);
    r.heard.note('tell stalker run the tests send', T0);
    expect(await r.door({ deed: 'brief', session: 'conv-0', text: 'run the tests' }, 'voice')).toMatchObject({ ok: false, error: expect.stringMatching(/TWO SESSIONS HAVE THAT NAME/) as unknown });
    expect(r.typed).toEqual([]);
  });
});
