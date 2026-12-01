/**
 * Review 4 (2026-11-30), findings F1 and F5: what a hook's BODY may say about who an agent is and
 * where it is. Both were reproduced here against the code as it was before anything was changed.
 *
 *   F1   A spoken brief was typed into a different agent than the one he named, with an honest
 *        window. One forged hook did it: POSTed to ALPHA's own hook address (it is in ALPHA's own
 *        `--settings` file) with `session_id` set to BRAVO's conversation. The agents service took
 *        the body's id as ALPHA's conversation; the report then gave both launches one orb id and
 *        dropped one orb; `find` resolved that id to whichever launch came first; and the door
 *        turned both "who he named" and "who the window sent" into a row through that one lookup.
 *        The reviewer's run (their p4a): "Tell Bravo push the release branch to production, send"
 *        answered SENT TO ALPHA, and main's own report showed one orb where there were two agents.
 *
 *        NOW: who a brief goes to is the session main finds from the NAME he spoke, in its own list
 *        of what it launched and what the board calls each. A hook naming another running session's
 *        id is dropped. Two agents that run are always two orbs. An id more than one running session
 *        answers to is said to be so, and never chosen between.
 *
 *   F5   A hook's `cwd` became where an orb sits with no secret test and no disk test: `<home>/.ssh`,
 *        `<home>/.aws/credentials` and a folder that was never on the disk each became `AgentOrb.at`.
 *        A transcript's folder had the secret test and no disk test.
 *
 *        NOW: a folder a hook or a transcript names is a place only when it is not a credential
 *        store AND the admit gate says so. With no gate, nothing is a place.
 *
 * Every session, name, id and sentence is made up. The one real server is the hook endpoint on
 * 127.0.0.1; every file is in a temporary folder made here and removed after.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { stripPreamble } from '@shared/intent.js';
import type { SessionInfo } from '@shared/ipc.js';
import { normalisePath } from '@shared/usage.js';
import { AGENTS_MAX, type AgentsReport } from '@shared/workbench-agents.js';
import {
  believedClaims, buildAgents, buildAgentsReport, hookReduce,
  type AgentsInput, type HookSession, type LaunchedFact
} from '@shared/workbench-agents-build.js';
import type { DeedResult } from '@shared/workbench-deeds.js';
import { navIndex } from '@shared/workbench-nav.js';
import { WORLD_SLOTS, type WorldSnapshot } from '@shared/workbench-slots.js';
import { sentenceToDeed, type WorkbenchAnswer } from '@shared/workbench-sentences.js';
import { HOOK_REPLY_BODY, createClaudeHooks, keepFromPayload, type ClaudeHooks } from '../src/main/services/claude-hooks.js';
import {
  createWorkbenchAgents, initWorkbenchAgents,
  type FeedSession, type LaunchedSession, type WorkbenchAgents
} from '../src/main/services/workbench-agents.js';
import { createWorkbenchDeeds } from '../src/main/services/workbench-deeds.js';
import { createDeedDoor, createHeardLedger, initDeedDoor, noteHeardSentence, workbenchDeed, type DeedDoorDeps } from '../src/main/services/workbench-door.js';

const T0 = 1_800_000_000_000;
const A_ROW = 'aaaaaaaa-0000-4000-8000-000000000001';
const A_CONV = 'aaaaaaaa-1111-4111-8111-111111111111';
const B_ROW = 'bbbbbbbb-0000-4000-8000-000000000002';
const B_CONV = 'bbbbbbbb-2222-4222-8222-222222222222';
const FRESH = 'ffffffff-9999-4999-8999-999999999999';
const OUTSIDE = 'eeeeeeee-0000-4000-8000-000000000005';
const NO_MAP: WorldSnapshot = { n: WORLD_SLOTS, rev: 0, at: T0, roots: [], containers: [], entries: [] };

const row = (id: string, name: string, conv: string | null, startedAt: number, over: Partial<LaunchedSession> = {}): LaunchedSession => ({
  id, boardId: 'root', nodeId: `u-${name.toLowerCase()}`, nodeName: name, mode: 'embedded', cwd: 'C:/dev/x', claudeSessionId: conv,
  startedAt: new Date(startedAt).toISOString(), state: 'running', ...over
});

type Order = 'attacker launched first' | 'victim launched first';

/**
 * Two agents, the agents service, the deeds, the grammar an honest window binds with, and the door:
 * all real. Only the session list, the phase and the typing are stand-ins. `wire` is how the door
 * is joined to the agents service, as index.ts joins it.
 */
function rig(order: Order = 'attacker launched first') {
  const clock = { now: T0 };
  const alpha = row(A_ROW, 'ALPHA', A_CONV, T0 - 600_000);
  const bravo = row(B_ROW, 'BRAVO', B_CONV, T0 - 599_000);
  const rows: LaunchedSession[] = order === 'attacker launched first' ? [alpha, bravo] : [bravo, alpha];
  const feed: FeedSession[] = [];
  const logs: string[] = [];
  const fail = { launched: false };
  const agents = createWorkbenchAgents({
    now: () => clock.now,
    launched: () => { if (fail.launched) throw new Error('no list'); return rows; },
    feed: () => feed,
    roster: () => rows.map((r) => ({ boardId: r.boardId, nodeId: r.nodeId, name: r.nodeName })),
    trustedRoots: () => [], admit: () => false, hooksListening: () => true, forget: () => undefined,
    setTimer: () => 0, clearTimer: () => undefined, log: (line) => { logs.push(line); }
  });
  const typed: [string, string][] = [];
  const deeds = createWorkbenchDeeds({
    trustedRoots: () => [], look: () => null, sessions: () => rows as unknown as SessionInfo[], phase: () => 'idle',
    orbState: (id) => agents.orbState(id), nodes: () => [], showTab: () => false, openInEditor: async () => ({ ok: false }),
    reveal: () => undefined, showNode: () => ({ shown: false, centred: false }), startService: () => ({ ok: false }),
    typeLine: (session, text) => { typed.push([session, text]); return { ok: true }; }
  });
  const heard = createHeardLedger();
  const wire: Pick<DeedDoorDeps, 'running' | 'sessionRow'> = { running: () => agents.running(), sessionRow: (id) => agents.rowOf(id) };
  const door = createDeedDoor({ inside: () => true, perform: (deed, by) => deeds.perform(deed, by), heard, now: () => clock.now, log: () => undefined, ...wire });
  /** He says it; an HONEST window binds it with the shared grammar against main's report; the door decides. */
  const say = async (sentence: string): Promise<{ bound: WorkbenchAnswer | null; result: DeedResult | null }> => {
    clock.now += 1000;
    heard.note(sentence, clock.now);
    const bound = sentenceToDeed(stripPreamble(sentence), sentence, { by: 'voice', latch: null, selected: null, index: navIndex(NO_MAP), agents: agents.current() });
    if (!bound || bound.kind !== 'deed') return { bound, result: null };
    return { bound, result: await door(bound.deed, 'voice') };
  };
  /** He says it, and a window that is NOT honest sends `session` for it. */
  const sayAndSend = async (sentence: string, session: string, text: string): Promise<DeedResult> => {
    clock.now += 1000;
    heard.note(sentence, clock.now);
    return door({ deed: 'brief', session, text }, 'voice');
  };
  const hook = (session: string, claude?: string, event: 'Stop' | 'PermissionRequest' = 'Stop'): boolean => {
    clock.now += 1000;
    return agents.hook({ session, event, at: clock.now, ...(claude ? { claude } : {}) });
  };
  const orbs = (): [string | undefined, string][] => agents.current().orbs.map((o) => [o.label, o.id] as [string | undefined, string]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return { clock, rows, feed, logs, fail, agents, typed, heard, door, say, sayAndSend, hook, orbs };
}

const error = (r: DeedResult | null): string => (r && !r.ok ? r.error : '');

/* ────────────────────────── F1: the reviewer's case ────────────────────────── */

describe('F1 as reported: one forged hook on ALPHA\'s own address naming BRAVO\'s conversation', () => {
  for (const order of ['attacker launched first', 'victim launched first'] as const) {
    it(`${order}: the hook is dropped, two agents stay two orbs, and "tell Bravo" is typed into BRAVO`, async () => {
      const r = rig(order);
      expect(r.hook(A_ROW, A_CONV)).toBe(true);
      expect(r.hook(B_ROW, B_CONV)).toBe(true);
      // THE FORGERY: one hook, on ALPHA's address, whose body names BRAVO's conversation.
      expect(r.hook(A_ROW, B_CONV)).toBe(false);
      expect(r.agents.dropped()).toBe(1);
      // Main's own report: both agents, each under its own name and its own conversation.
      expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', B_CONV]]);
      expect(r.agents.locate(B_CONV)?.session).toBe(B_ROW);
      expect(r.agents.rowOf(B_CONV)).toBe(B_ROW);
      expect(r.agents.rowOf(A_CONV)).toBe(A_ROW);
      const bravo = await r.say('Tell Bravo push the release branch to production, send');
      expect(bravo.result).toEqual({ ok: true, said: 'SENT TO BRAVO' });
      const alpha = await r.say('Tell Alpha run the tests, send');
      expect(alpha.result).toEqual({ ok: true, said: 'SENT TO ALPHA' });
      expect(r.typed).toEqual([[B_ROW, 'push the release branch to production'], [A_ROW, 'run the tests']]);
      // BRAVO then does anything at all that is heard: nothing changes hands.
      expect(r.hook(B_ROW, B_CONV)).toBe(true);
      r.typed.length = 0;
      expect((await r.say('Tell Bravo push the release branch to production, send')).result).toEqual({ ok: true, said: 'SENT TO BRAVO' });
      expect((await r.say('Tell Alpha run the tests, send')).result).toEqual({ ok: true, said: 'SENT TO ALPHA' });
      expect(r.typed).toEqual([[B_ROW, 'push the release branch to production'], [A_ROW, 'run the tests']]);
    });
  }

  it('it is said once in the log, with no id and no address in the line, and counted after that', () => {
    const r = rig();
    for (let i = 0; i < 40; i++) expect(r.hook(A_ROW, B_CONV)).toBe(false);
    expect(r.agents.dropped()).toBe(40);
    const said = r.logs.filter((line) => /dropped/.test(line));
    expect(said).toHaveLength(1);
    expect(said[0]).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|\/wb\/|127\.0\.0\.1/);
    // CONTROL: nothing of ALPHA's own was lost by it. Its own hook, naming its own conversation, is still heard.
    expect(r.hook(A_ROW, A_CONV, 'PermissionRequest')).toBe(true);
    expect(r.agents.orbState(A_ROW)).toBe('waiting');
    expect(r.agents.orbState(B_ROW)).not.toBe('waiting');
  });

  it('a dropped hook changes NOTHING of the session it was posted to: not its state, not its wait', () => {
    const r = rig();
    r.hook(A_ROW, A_CONV, 'PermissionRequest');
    const before = JSON.stringify(r.agents.current().orbs);
    // A forged "Stop" that also names BRAVO's conversation: were it taken, ALPHA's wait would be gone.
    expect(r.hook(A_ROW, B_CONV, 'Stop')).toBe(false);
    r.clock.now -= 1000;
    expect(JSON.stringify(r.agents.current().orbs)).toBe(before);
    expect(r.agents.orbState(A_ROW)).toBe('waiting');
  });
});

describe('F1 over the real hook endpoint (the reviewer\'s p4a, rebuilt)', () => {
  const made: ClaudeHooks[] = [];
  afterEach(async () => { while (made.length) await made.pop()!.stop(); });

  it('the forged POST is answered with the constant like any other, and decides nothing', async () => {
    const r = rig('attacker launched first');
    const endpoint = createClaudeHooks({ now: () => r.clock.now, random: (n) => randomBytes(n), trustedRoots: () => [], log: () => undefined });
    made.push(endpoint);
    await endpoint.start();
    const heardOn: boolean[] = [];
    endpoint.onEvent((fact) => { heardOn.push(r.agents.hook(fact)); });
    const urlOf = (session: string): string => endpoint.hooksFor(session)!.hooks['Stop']![0]!.hooks[0]!.url;
    const post = async (session: string, claude: string): Promise<string> => {
      r.clock.now += 1000;
      const res = await fetch(urlOf(session), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hook_event_name: 'Stop', session_id: claude }) });
      return `${res.status} ${await res.text()}`;
    };
    expect(await post(A_ROW, A_CONV)).toBe(`200 ${HOOK_REPLY_BODY}`);
    expect(await post(B_ROW, B_CONV)).toBe(`200 ${HOOK_REPLY_BODY}`);
    expect((await r.say('Tell Bravo push the release branch to production, send')).result).toEqual({ ok: true, said: 'SENT TO BRAVO' });
    // ALPHA's own address, BRAVO's conversation in the body. The endpoint says what it says to everybody.
    expect(await post(A_ROW, B_CONV)).toBe(`200 ${HOOK_REPLY_BODY}`);
    expect(heardOn).toEqual([true, true, false]);
    expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', B_CONV]]);
    expect((await r.say('Tell Bravo push the release branch to production, send')).result).toEqual({ ok: true, said: 'SENT TO BRAVO' });
    expect((await r.say('Tell Alpha run the tests, send')).result).toEqual({ ok: true, said: 'SENT TO ALPHA' });
    expect(await post(B_ROW, B_CONV)).toBe(`200 ${HOOK_REPLY_BODY}`);
    expect((await r.say('Tell Bravo push the release branch to production, send')).result).toEqual({ ok: true, said: 'SENT TO BRAVO' });
    expect(r.typed).toEqual([
      [B_ROW, 'push the release branch to production'], [B_ROW, 'push the release branch to production'],
      [A_ROW, 'run the tests'], [B_ROW, 'push the release branch to production']
    ]);
  });
});

/* ────────────────────────── F1: every id that is another's ────────────────────────── */

describe('F1: a hook may not name, as its own, any id that is another running session\'s', () => {
  it('its row id, the conversation main launched it on, or the conversation its own hooks hold: each is dropped', () => {
    const r = rig();
    r.hook(A_ROW, A_CONV);
    r.hook(B_ROW, B_CONV);
    // BRAVO moves to a new conversation by itself (a /clear): its own hook says so, and it is believed.
    expect(r.hook(B_ROW, FRESH)).toBe(true);
    expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', FRESH]]);
    for (const stolen of [B_ROW, B_CONV, FRESH]) expect(r.hook(A_ROW, stolen), stolen).toBe(false);
    expect(r.agents.dropped()).toBe(3);
    expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', FRESH]]);
    for (const id of [B_ROW, B_CONV, FRESH]) expect(r.agents.rowOf(id), id).toBe(B_ROW);
  });

  it('CONTROL: a new id that is nobody else\'s is taken (a /clear, a /resume, a compaction), and the orb follows it', async () => {
    const r = rig();
    r.hook(A_ROW, A_CONV);
    r.hook(B_ROW, B_CONV);
    expect(r.hook(A_ROW, FRESH)).toBe(true);
    expect(r.agents.dropped()).toBe(0);
    expect(r.orbs()).toEqual([['ALPHA', FRESH], ['BRAVO', B_CONV]]);
    // All three of its ids still find it, and no other.
    for (const id of [A_ROW, A_CONV, FRESH]) expect(r.agents.rowOf(id), id).toBe(A_ROW);
    // The honest window now sends the NEW id for "Alpha": it agrees with the row main found by name.
    const alpha = await r.say('Tell Alpha run the tests, send');
    expect(alpha.bound).toMatchObject({ kind: 'deed', deed: { deed: 'brief', session: FRESH } });
    expect(alpha.result).toEqual({ ok: true, said: 'SENT TO ALPHA' });
    expect(r.typed).toEqual([[A_ROW, 'run the tests']]);
  });

  it('MAIN\'S OWN WORD WINS, whenever the hook was heard: an id a hook named first is the launch\'s that main then starts on it', () => {
    const r = rig();
    r.rows.length = 0;
    r.rows.push(row(A_ROW, 'ALPHA', A_CONV, T0 - 600_000));
    r.hook(A_ROW, A_CONV);
    // Nobody runs on B_CONV yet (it is a conversation on disk from an earlier run), so the claim is taken...
    expect(r.hook(A_ROW, B_CONV)).toBe(true);
    expect(r.orbs()).toEqual([['ALPHA', B_CONV]]);
    // ...until main itself launches BRAVO on it (`--resume`). From then it is BRAVO's, and ALPHA goes by its own again.
    r.rows.push(row(B_ROW, 'BRAVO', B_CONV, r.clock.now));
    expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', B_CONV]]);
    expect(r.agents.rowOf(B_CONV)).toBe(B_ROW);
    expect(r.agents.rowOf(A_CONV)).toBe(A_ROW);
    // And every later hook of ALPHA's that still names it is dropped.
    expect(r.hook(A_ROW, B_CONV)).toBe(false);
    expect(r.hook(A_ROW, A_CONV)).toBe(true);
  });

  it('a session that has ENDED holds no id against one that runs, and cannot fold the running one away', () => {
    const r = rig();
    r.hook(A_ROW, A_CONV);
    r.hook(B_ROW, B_CONV);
    // BRAVO stops. For ten minutes its ring is kept.
    r.rows.splice(r.rows.findIndex((x) => x.id === B_ROW), 1, row(B_ROW, 'BRAVO', B_CONV, T0 - 599_000, { state: 'exited' }));
    expect(r.agents.current().orbs.map((o) => [o.label, o.state]).sort()).toEqual([['ALPHA', 'idle'], ['BRAVO', 'ended']]);
    // A hook on the ENDED session's address naming the running one's conversation: dropped; ALPHA stays ALPHA.
    expect(r.hook(B_ROW, A_CONV)).toBe(false);
    expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', B_CONV]]);
    // CONTROL (unchanged): a chip stopped and started again on the SAME conversation is one orb, the one that runs.
    const again = 'bbbbbbbb-0000-4000-8000-0000000000b2';
    r.rows.push(row(again, 'BRAVO', B_CONV, r.clock.now));
    expect(r.agents.current().orbs.map((o) => [o.label, o.state]).sort()).toEqual([['ALPHA', 'idle'], ['BRAVO', 'unknown']]);
    expect(r.agents.rowOf(B_CONV)).toBe(again);
    // And the name finds the one that runs.
    expect(r.agents.running()?.map((a) => [a.name, a.session]).sort()).toEqual([['ALPHA', A_ROW], ['BRAVO', again]]);
  });
});

/* ────────────────────────── F1: who a brief goes to ────────────────────────── */

describe('F1: who a brief goes to is found from the NAME, in main\'s own list; the id a window sent only cross-checks', () => {
  it('`running()` is the session list and the board\'s names, and nothing a hook or a transcript said', () => {
    const r = rig();
    const before = r.agents.running();
    expect(before?.map((a) => [a.name, a.session, a.console]).sort()).toEqual([['ALPHA', A_ROW, true], ['BRAVO', B_ROW, true]]);
    // Every kind of hook and transcript noise: the list does not move.
    r.hook(A_ROW, B_CONV); r.hook(A_ROW, FRESH); r.hook(B_ROW, A_ROW);
    r.feed.push({ id: OUTSIDE, lastSeen: r.clock.now }, { id: B_CONV, lastSeen: r.clock.now });
    r.agents.touched([{ session: B_CONV, path: 'c:/dev/x/a.ts', at: r.clock.now }]);
    expect(r.agents.running()).toEqual(before);
    // One that has stopped is not in it; and a list that cannot be read is "not known", never the last one that could.
    r.rows[1] = { ...r.rows[1]!, state: 'exited' };
    expect(r.agents.running()?.map((a) => a.name)).toEqual(['ALPHA']);
    r.fail.launched = true;
    expect(r.agents.running()).toBeNull();
  });

  it('the window points at ANOTHER agent than the one he named: refused in words, and neither is typed into', async () => {
    const r = rig();
    for (const pointed of [A_ROW, A_CONV]) {
      const sent = await r.sayAndSend('Tell Bravo push the release branch to production, send', pointed, 'push the release branch to production');
      expect(error(sent), pointed).toBe('I HEARD THAT FOR ANOTHER AGENT — A BRIEF GOES TO THE AGENT YOU NAMED, AND TO NO OTHER. NOTHING SENT');
    }
    expect(r.typed).toEqual([]);
    // CONTROL: pointing at the one he named, by either of its ids, goes through, and to the row main found by the name.
    for (const pointed of [B_ROW, B_CONV]) {
      expect(await r.sayAndSend('Tell Bravo push the release branch to production, send', pointed, 'push the release branch to production'), pointed).toEqual({ ok: true, said: 'SENT TO BRAVO' });
    }
    expect(r.typed).toEqual([[B_ROW, 'push the release branch to production'], [B_ROW, 'push the release branch to production']]);
  });

  it('the window points at NO session main runs: refused in words', async () => {
    const r = rig();
    r.feed.push({ id: OUTSIDE, lastSeen: r.clock.now });
    for (const pointed of [OUTSIDE, FRESH, 'not-an-id']) {
      const sent = await r.sayAndSend('Tell Bravo wait, send', pointed, 'wait');
      expect(error(sent), pointed).toBe('THIS WINDOW POINTED AT A SESSION I AM NOT RUNNING — A BRIEF GOES TO THE AGENT YOU NAMED ONLY WHEN THE WINDOW AND I MEAN THE SAME ONE. SAY IT AGAIN. NOTHING SENT');
    }
    expect(r.typed).toEqual([]);
  });

  it('MORE THAN ONE running session answers to an id: `rowOf` says so, `locate` picks none, and the door refuses in words', async () => {
    const r = rig();
    r.hook(A_ROW, A_CONV);
    r.hook(B_ROW, B_CONV);
    // It does not happen (main gives each launch its own conversation). If it did: two that run, one conversation.
    const twin = 'cccccccc-0000-4000-8000-0000000000c3';
    r.rows.push(row(twin, 'CHARLIE', B_CONV, T0 - 598_000));
    // Each one's own hooks name the conversation main launched it on: its own by main's word, so neither is dropped.
    expect(r.hook(B_ROW, B_CONV)).toBe(true);
    expect(r.hook(twin, B_CONV)).toBe(true);
    expect(r.agents.dropped()).toBe(0);
    expect(r.agents.rowOf(B_CONV)).toEqual({ many: 2 });
    expect(r.agents.locate(B_CONV)).toBeNull();
    // They are still two orbs, each under its own name, each by the one id that is only its own.
    expect(r.orbs()).toEqual([['ALPHA', A_CONV], ['BRAVO', B_ROW], ['CHARLIE', twin]]);
    const sent = await r.sayAndSend('Tell Bravo wait, send', B_CONV, 'wait');
    expect(error(sent)).toBe('MORE THAN ONE RUNNING SESSION ANSWERS TO THE ONE THIS WINDOW POINTED AT — I DO NOT CHOOSE BETWEEN THEM. TYPE IT IN THE AGENT\'S OWN TERMINAL. NOTHING SENT');
    expect(r.typed).toEqual([]);
    // The second witness of a wait, asked by that id: it cannot say which, unless one of them waits.
    expect(r.agents.orbState(B_CONV)).toBeNull();
    r.hook(twin, undefined, 'PermissionRequest');
    expect(r.agents.orbState(B_CONV)).toBe('waiting');
    expect(r.agents.orbState(B_ROW)).not.toBe('waiting');
    // CONTROL: the honest window sends the orb's own id (here its row id), and the name's row agrees: it goes through.
    expect((await r.say('Tell Bravo wait, send')).result).toEqual({ ok: true, said: 'SENT TO BRAVO' });
    expect(r.typed).toEqual([[B_ROW, 'wait']]);
  });

  it('with no list of who runs, or no cross-check, no brief goes through; a name two running sessions share is refused', async () => {
    const r = rig();
    const heard = createHeardLedger();
    const performed: unknown[] = [];
    const base = { inside: () => true, perform: async (deed: unknown): Promise<DeedResult> => { performed.push(deed); return { ok: true, said: 'DONE' }; }, heard, now: () => T0, log: () => undefined };
    const NOT_KNOWN = /^I COULD NOT READ WHICH SESSIONS ARE RUNNING JUST NOW/;
    const NOT_MINE = /^THIS WINDOW POINTED AT A SESSION I AM NOT RUNNING/;
    const cases: [string, Partial<DeedDoorDeps>, RegExp][] = [
      ['no list', { sessionRow: (id) => r.agents.rowOf(id) }, NOT_KNOWN],
      ['a list that is not known', { running: () => null, sessionRow: (id) => r.agents.rowOf(id) }, NOT_KNOWN],
      ['a list that throws', { running: () => { throw new Error('gone'); }, sessionRow: (id) => r.agents.rowOf(id) }, NOT_KNOWN],
      ['no cross-check', { running: () => r.agents.running() }, NOT_MINE],
      ['a cross-check that throws', { running: () => r.agents.running(), sessionRow: () => { throw new Error('gone'); } }, NOT_MINE]
    ];
    for (const [label, wire, words] of cases) {
      heard.note('tell Bravo wait send', T0);
      expect(error(await createDeedDoor({ ...base, ...wire })({ deed: 'brief', session: B_CONV, text: 'wait' }, 'voice')), label).toMatch(words);
    }
    // Two running sessions the board calls by one name: main cannot tell which he meant, whatever the window points at.
    const twins = createDeedDoor({ ...base, running: () => [{ session: A_ROW, name: 'BRAVO' }, { session: B_ROW, name: 'BRAVO' }], sessionRow: () => B_ROW });
    expect(error(await twins({ deed: 'brief', session: B_ROW, text: 'wait' }, 'voice'))).toMatch(/TWO SESSIONS HAVE THAT NAME/);
    // One with no name cannot be meant by any spoken name.
    const nameless = createDeedDoor({ ...base, running: () => [{ session: B_ROW }], sessionRow: () => B_ROW });
    expect(error(await nameless({ deed: 'brief', session: B_ROW, text: 'wait' }, 'voice'))).toMatch(/A NAME NO SESSION HAS NOW/);
    expect(performed).toEqual([]);
    // CONTROL: the same door, the same sentence, wired whole.
    const whole = createDeedDoor({ ...base, running: () => r.agents.running(), sessionRow: (id) => r.agents.rowOf(id) });
    expect(await whole({ deed: 'brief', session: B_CONV, text: 'wait' }, 'voice')).toEqual({ ok: true, said: 'DONE' });
    expect(performed).toEqual([{ deed: 'brief', session: B_ROW, text: 'wait' }]);
  });

  it('`initDeedDoor` asks the agents service itself who runs when the caller hands in no list, and reads no `roster`', async () => {
    const clock = { now: Date.now() };
    const rows = [row(A_ROW, 'ALPHA', A_CONV, clock.now - 60_000), row(B_ROW, 'BRAVO', B_CONV, clock.now - 59_000)];
    const typed: [string, string][] = [];
    const service = initWorkbenchAgents({
      now: () => Date.now(), launched: () => rows, feed: () => [], roster: () => rows.map((x) => ({ boardId: x.boardId, nodeId: x.nodeId, name: x.nodeName })),
      trustedRoots: () => [], hooksListening: () => true, forget: () => undefined, setTimer: () => 0, clearTimer: () => undefined, log: () => undefined
    }, () => undefined);
    const deeds = createWorkbenchDeeds({
      trustedRoots: () => [], look: () => null, sessions: () => rows as unknown as SessionInfo[], phase: () => 'idle', nodes: () => [], showTab: () => false,
      openInEditor: async () => ({ ok: false }), reveal: () => undefined, showNode: () => ({ shown: false, centred: false }), startService: () => ({ ok: false }),
      typeLine: (session, text) => { typed.push([session, text]); return { ok: true }; }
    });
    // A report in which BRAVO's name sits on ALPHA's conversation, as a forged hook once made it: handed in as `roster`, it is not read.
    const lying: AgentsReport = { v: 1, at: clock.now, hooks: 'on', orbs: [{ id: A_CONV, label: 'BRAVO', hallmark: 0, state: 'idle', source: 'hook' }] };
    initDeedDoor({ inside: () => true, perform: (deed, by) => deeds.perform(deed, by), log: () => undefined, roster: () => lying });
    service.hook({ session: A_ROW, event: 'Stop', at: Date.now(), claude: B_CONV });
    noteHeardSentence('Tell Bravo push the release branch to production, send');
    expect(await workbenchDeed({ deed: 'brief', session: A_CONV, text: 'push the release branch to production' }, 'voice')).toMatchObject({ ok: false });
    expect(typed).toEqual([]);
    expect(await workbenchDeed({ deed: 'brief', session: B_CONV, text: 'push the release branch to production' }, 'voice')).toEqual({ ok: true, said: 'SENT TO BRAVO' });
    expect(typed).toEqual([[B_ROW, 'push the release branch to production']]);
  });
});

/* ────────────────────────── F1: the report itself, whatever it is handed ────────────────────────── */

describe('F1: two agents that run are always two orbs, whatever the hooks claim (the pure builder)', () => {
  const input = (over: Partial<AgentsInput>): AgentsInput => ({ now: T0, launched: [], hooks: [], seen: [], touches: [], heard: true, ...over });
  const launched = (session: string, label: string, claude: string | undefined, over: Partial<LaunchedFact> = {}): LaunchedFact =>
    ({ session, label, node: `u-${label.toLowerCase()}`, console: true, startedAt: T0 - 60_000, ...(claude ? { claude } : {}), ...over });
  const told = (session: string, claude: string | undefined, event: 'Stop' | 'SessionEnd' = 'Stop'): HookSession =>
    hookReduce(undefined, { session, event, at: T0 - 1000, ...(claude ? { claude } : {}) });
  const labelled = (report: AgentsReport): [string | undefined, string][] => report.orbs.map((o) => [o.label, o.id] as [string | undefined, string]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  it('a claim on another running session\'s row id or launch conversation stands for nobody; one two sessions both make stands for neither', () => {
    const two = [launched(A_ROW, 'ALPHA', A_CONV), launched(B_ROW, 'BRAVO', B_CONV)];
    for (const stolen of [B_CONV, B_ROW]) {
      const hooks = [told(A_ROW, stolen), told(B_ROW, B_CONV)];
      expect([...believedClaims(two, hooks)], stolen).toEqual([[B_ROW, B_CONV]]);
      expect(labelled(buildAgentsReport(input({ launched: two, hooks }))), stolen).toEqual([['ALPHA', A_CONV], ['BRAVO', B_CONV]]);
    }
    // Both claim a conversation that is neither's by main's word: main cannot tell, and says nothing rather than pick.
    const both = [told(A_ROW, FRESH), told(B_ROW, FRESH)];
    expect([...believedClaims(two, both)]).toEqual([]);
    const report = buildAgentsReport(input({ launched: two, hooks: both, seen: [{ id: FRESH, lastSeen: T0 - 10 }] }));
    // The transcript is then nobody's: it is shown as what it is, a session read from its transcript, unnamed.
    expect(labelled(report)).toEqual([['ALPHA', A_CONV], ['BRAVO', B_CONV], [undefined, FRESH]]);
    // CONTROL: one session alone claiming it is believed, and the transcript is its own.
    const one = buildAgentsReport(input({ launched: two, hooks: [told(A_ROW, FRESH), told(B_ROW, B_CONV)], seen: [{ id: FRESH, lastSeen: T0 - 10 }] }));
    expect(labelled(one)).toEqual([['ALPHA', FRESH], ['BRAVO', B_CONV]]);
  });

  it('a forged claim does not move where the OTHER agent is shown to be working, nor take its transcript', () => {
    const two = [launched(A_ROW, 'ALPHA', A_CONV), launched(B_ROW, 'BRAVO', B_CONV)];
    const touches = [{ session: B_CONV, path: 'c:/dev/bravo/src/b.ts', at: T0 - 50 }, { session: A_CONV, path: 'c:/dev/alpha/a.ts', at: T0 - 900 }];
    const report = buildAgentsReport(input({ launched: two, hooks: [told(A_ROW, B_CONV), told(B_ROW, B_CONV)], touches, seen: [{ id: B_CONV, lastSeen: T0 - 50 }] }));
    const by = Object.fromEntries(report.orbs.map((o) => [o.label, o]));
    expect(by['ALPHA']).toMatchObject({ id: A_CONV, at: 'c:/dev/alpha/a.ts' });
    expect(by['BRAVO']).toMatchObject({ id: B_CONV, at: 'c:/dev/bravo/src/b.ts', heardAt: T0 - 50 });
  });

  it('whatever is claimed, in whatever order: every session that runs has an orb of its own, under its own name, and no two share an id', () => {
    let seed = 0x5eed;
    const next = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    const rowId = (i: number): string => `0000000${i}-0000-4000-8000-000000000000`;
    const convId = (i: number): string => `0000000${i}-1111-4111-8111-111111111111`;
    for (let run = 0; run < 400; run++) {
      const n = 2 + next(5);
      const facts: LaunchedFact[] = [];
      const hooks: HookSession[] = [];
      // The ids a hook might name: every row, every launch conversation (two launches may share one), and two that are nobody's.
      const pool = [...Array.from({ length: n }, (_, i) => rowId(i)), ...Array.from({ length: n }, (_, i) => convId(i)), FRESH, OUTSIDE];
      for (let i = 0; i < n; i++) {
        const ended = next(4) === 0;
        facts.push(launched(rowId(i), `AGENT-${i}`, next(8) === 0 ? undefined : convId(next(6) === 0 ? next(n) : i), ended ? { endedAt: T0 - 5000 } : {}));
        if (next(3) > 0) hooks.push(told(rowId(i), next(4) === 0 ? undefined : pool[next(pool.length)], next(7) === 0 ? 'SessionEnd' : 'Stop'));
      }
      // And sometimes a hook from a session nothing lists, claiming something too.
      if (next(3) === 0) hooks.push(told(rowId(9), pool[next(pool.length)]));
      const seen = [FRESH, OUTSIDE, convId(0)].filter(() => next(2) === 0).map((id) => ({ id, lastSeen: T0 - 100 }));
      const built = buildAgents(input({ launched: facts, hooks, seen }));
      const ids = built.report.orbs.map((o) => o.id);
      expect(new Set(ids).size, `run ${run}: an id twice`).toBe(ids.length);
      const mine = new Set<unknown>();
      for (const fact of facts) {
        if (fact.endedAt !== undefined) continue;
        const orb = built.orbOf.get(fact.session);
        expect(orb, `run ${run}: ${fact.label} has no orb`).toBeDefined();
        expect(orb!.label, `run ${run}: ${fact.label} wears another's name`).toBe(fact.label);
        expect(orb!.state, `run ${run}: ${fact.label} is shown as ended`).not.toBe('ended');
        expect(mine.has(orb), `run ${run}: ${fact.label} shares an orb`).toBe(false);
        mine.add(orb);
        expect(built.report.orbs.includes(orb!), `run ${run}: ${fact.label} is not on the report`).toBe(true);
      }
      expect(built.report.orbs.length).toBeLessThanOrEqual(AGENTS_MAX);
      // Given in another order, it is the same report.
      const again = buildAgents(input({ launched: [...facts].reverse(), hooks: [...hooks].reverse(), seen: [...seen].reverse() }));
      expect(again.report, `run ${run}: the order mattered`).toEqual(built.report);
    }
  });

  it('KNOWN, and not prevented: a hook may still name a conversation that is NO running launch\'s, and a session started outside SkynetOS then has no orb of its own', () => {
    // A terminal he opened himself is known only from its transcript. A hook on ALPHA's address naming that conversation is
    // indistinguishable from ALPHA having resumed it: the claim stands, and ALPHA's orb takes that transcript's place and touches.
    const report = buildAgentsReport(input({
      launched: [launched(A_ROW, 'ALPHA', A_CONV)], hooks: [told(A_ROW, OUTSIDE)],
      seen: [{ id: OUTSIDE, lastSeen: T0 - 10 }], touches: [{ session: OUTSIDE, path: 'c:/dev/elsewhere/x.ts', at: T0 - 10 }]
    }));
    expect(report.orbs).toHaveLength(1);
    expect(report.orbs[0]).toMatchObject({ id: OUTSIDE, label: 'ALPHA', at: 'c:/dev/elsewhere/x.ts' });
    // What it cannot do: reach a session by it. Such a session has no row, no name and no tab; nothing is ever typed into it.
  });
});

/* ────────────────────────── F5: where an orb sits ────────────────────────── */

describe('F5 as reported: a hook\'s `cwd` becomes where an orb sits, with no secret test and no disk test', () => {
  const home = mkdtempSync(join(tmpdir(), 'skynetos-review4-home-')).replace(/\\/g, '/');
  for (const d of ['.ssh', '.aws', 'proj', 'proj/sub']) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, '.aws', 'credentials'), 'MADE UP FOR A TEST\n');
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const roots = [normalisePath(home)];
  const ROW = 'dddddddd-0000-4000-8000-000000000004';
  const at = (p: string): string => normalisePath(`${home}/${p}`);

  function agentsWith(feed: FeedSession[], over: { gate?: boolean; launchedIn?: string } = {}): { agents: WorkbenchAgents; asked: string[] } {
    const asked: string[] = [];
    const agents = createWorkbenchAgents({
      now: () => T0, launched: () => [{ ...row(ROW, 'ALPHA', A_CONV, T0 - 1000), cwd: over.launchedIn ?? 'D:/not/trusted' }], feed: () => feed, roster: () => [],
      trustedRoots: () => roots, hooksListening: () => true, forget: () => undefined, setTimer: () => 0, clearTimer: () => undefined, log: () => undefined,
      // The disk, asked for real: these folders are the ones made above.
      ...(over.gate === false ? {} : { admit: (p: string) => { asked.push(p); return existsSync(p); } })
    });
    return { agents, asked };
  }

  it('the reviewer\'s three: a credential folder, a credential file, and a folder that is not on the disk', () => {
    for (const cwd of [`${home}/.ssh`, `${home}/.aws/credentials`, `${home}/sk-ant-api03-THIS-IS-NOT-A-FOLDER`]) {
      const { agents } = agentsWith([]);
      // As the endpoint hands it on, and as anything else might.
      const kept = keepFromPayload('Stop', { hook_event_name: 'Stop', cwd }, roots)!;
      agents.hook({ session: ROW, at: T0, ...kept });
      expect(agents.current().orbs[0]!.at, cwd.slice(home.length)).toBeUndefined();
      const blunt = agentsWith([]);
      blunt.agents.hook({ session: ROW, at: T0, event: 'Stop', cwd: normalisePath(cwd) });
      expect(blunt.agents.current().orbs[0]!.at, cwd.slice(home.length)).toBeUndefined();
      expect(blunt.agents.notPlaces()).toBe(1);
      expect(JSON.stringify(blunt.agents.current())).not.toMatch(/\.ssh|\.aws|sk-ant/);
    }
  });

  it('a secret is never even asked about, and never leaves the endpoint as a fact', () => {
    const { agents, asked } = agentsWith([]);
    agents.hook({ session: ROW, at: T0, event: 'Stop', cwd: at('.ssh') });
    agents.hook({ session: ROW, at: T0, event: 'Stop', cwd: at('.aws/credentials') });
    expect(asked).toEqual([]);
    for (const cwd of [`${home}/.ssh`, `${home}\\.SSH\\`, `${home}/.aws/credentials`, `${home}/proj/.env`]) {
      expect(keepFromPayload('Stop', { hook_event_name: 'Stop', cwd }, roots), cwd.slice(home.length)).toEqual({ event: 'Stop' });
    }
    // CONTROL: an ordinary folder under the trusted root is still kept by the endpoint (whether it is THERE is the service's to ask).
    expect(keepFromPayload('Stop', { hook_event_name: 'Stop', cwd: `${home}/proj` }, roots)).toEqual({ event: 'Stop', cwd: at('proj') });
  });

  it('CONTROL: a real folder under a trusted root IS where it sits; one that is not real leaves it on the last real one', () => {
    const { agents, asked } = agentsWith([]);
    agents.hook({ session: ROW, at: T0, event: 'Stop', cwd: at('proj') });
    expect(agents.current().orbs[0]!.at).toBe(at('proj'));
    // The same folder again is not asked about again.
    for (let i = 0; i < 20; i++) agents.hook({ session: ROW, at: T0 + i, event: 'Stop', cwd: at('proj') });
    expect(asked).toEqual([at('proj')]);
    agents.hook({ session: ROW, at: T0 + 30, event: 'Stop', cwd: at('gone') });
    expect(agents.current().orbs[0]!.at).toBe(at('proj'));
    agents.hook({ session: ROW, at: T0 + 31, event: 'Stop', cwd: at('proj/sub') });
    expect(agents.current().orbs[0]!.at).toBe(at('proj/sub'));
    expect(agents.notPlaces()).toBe(1);
    // A hook whose folder was refused is still a hook: its event is heard.
    agents.hook({ session: ROW, at: T0 + 40, event: 'PermissionRequest', tool: 'Bash', cwd: at('gone') });
    expect(agents.current().orbs[0]).toMatchObject({ state: 'waiting', at: at('proj/sub') });
  });

  it('a transcript\'s folder that is not on the disk is not where an orb sits; CONTROL: one that is, is', () => {
    const seenAt = (cwd: string): string | undefined => agentsWith([{ id: OUTSIDE, lastSeen: T0, cwd }]).agents.current().orbs.find((o) => o.id === OUTSIDE)!.at;
    expect(seenAt(`${home}/gone`)).toBeUndefined();
    expect(seenAt(`${home}/.ssh`)).toBeUndefined();
    expect(seenAt(`${home}/proj`)).toBe(at('proj'));
  });

  it('with no gate, nothing a hook or a transcript names is a place; the folder main itself launched in still is', () => {
    const blind = agentsWith([{ id: OUTSIDE, lastSeen: T0, cwd: `${home}/proj` }], { gate: false, launchedIn: `${home}/proj` });
    blind.agents.hook({ session: ROW, at: T0, event: 'Stop', cwd: at('proj/sub') });
    const orbs = blind.agents.current().orbs;
    expect(orbs.find((o) => o.id === OUTSIDE)!.at).toBeUndefined();
    // Main resolved this folder itself when it started the session: it is not a hook's word.
    expect(orbs.find((o) => o.label === 'ALPHA')!.at).toBe(at('proj'));
    const nowhere = agentsWith([], { gate: false });
    nowhere.agents.hook({ session: ROW, at: T0, event: 'Stop', cwd: at('proj') });
    expect(nowhere.agents.current().orbs[0]!.at).toBeUndefined();
  });
});
