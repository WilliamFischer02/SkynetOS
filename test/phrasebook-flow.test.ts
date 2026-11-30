import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopPlan } from '../packages/shared/desktop.js';

/**
 * Ask when unsure, then remember, end to end in main (services/phrasebook.ts `beforePlanner`), with
 * the desktop, speech, the turn engine and the room mocked: the question, the answer in the next
 * turn, the pair written, the second time without asking, "forget that", and a question that lapses.
 */

const h = vi.hoisted(() => ({
  dir: '',
  turn: 1,
  deskOn: true,
  runs: [] as DesktopPlan[],
  typed: [] as string[],
  asked: [] as string[],
  replayed: [] as string[]
}));

vi.mock('electron', () => ({ app: { getPath: () => h.dir } }));
vi.mock('../src/main/services/speech.js', () => ({ say: vi.fn(async () => ({ ok: true })), whenSpeechIdle: vi.fn(async () => true) }));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ desktop: { enabled: h.deskOn } }) }));
vi.mock('../src/main/services/turn-timing.js', () => ({ markTurn: vi.fn() }));
vi.mock('../src/main/services/action-memory.js', () => ({ forgetPlan: vi.fn(), recallPlan: vi.fn(() => null) }));
// Teach by voice (2026-11-12): a saved action the phrasebook may point at, and the replay it runs on "yes".
vi.mock('../src/main/services/action-recorder.js', () => ({
  findSavedAction: vi.fn((id: string) => (id === 'rec-1' ? { id: 'rec-1', name: 'Stream setup' } : null)),
  runSavedAction: vi.fn(async (id: string) => { h.replayed.push(id); return { ok: true }; })
}));
vi.mock('../src/main/services/desktop.js', () => ({
  listApps: () => [
    { name: 'Firefox', path: 'C:/sm/Firefox.lnk', source: 'startmenu' },
    { name: 'Notepad', path: 'C:/sm/Notepad.lnk', source: 'startmenu' }
  ],
  desktopMonitors: () => [{ index: 1 }, { index: 2 }],
  pushDesktopState: vi.fn(),
  runPlan: vi.fn(async (plan: DesktopPlan) => {
    h.runs.push(plan);
    if (!h.deskOn) return { ok: false, message: 'DESKTOP CONTROL IS OFF', steps: [], halted: false };
    return { ok: true, message: 'done', steps: plan.steps.map((step) => ({ step, ok: true, message: 'open', ms: 1 })), halted: false };
  })
}));
vi.mock('../src/main/services/bookmarks.js', async () => {
  const { mergeCatalogue } = await import('../packages/shared/desktop.js');
  const cat = mergeCatalogue([
    { name: 'STREAM MANAGER', url: 'https://dashboard.twitch.tv/u/bingusthewizard/stream-manager', source: 'firefox', folder: '【\ufeff vids & streams 】' },
    { name: 'CALENDAR', url: 'https://calendar.example.com/', source: 'firefox', folder: 'WORK' },
    { name: 'Calendar', url: 'https://calendar.google.com/', source: 'firefox', folder: 'Mozilla Firefox' }
  ]);
  return { catalogue: () => cat, ensureBookmarks: async () => undefined, refreshBookmarks: async () => undefined };
});
vi.mock('../src/main/services/board-context.js', () => ({
  boardContext: () => ({
    boardId: 'root', roomPath: [], roomName: 'SKYNETOS MAINBOARD', selected: null, rooms: [],
    nodes: [{ id: 'n_chat', name: 'STREAM MANAGER CHAT', kind: 'agent.chat' }, { id: 'n_stalker', name: 'THE STALKER', kind: 'agent.code', designator: 'U4' }]
  })
}));
vi.mock('../src/main/services/turn.js', () => ({
  currentTurnId: () => h.turn,
  dispatchFor: vi.fn((_id: number, event: { type: string; question?: string }) => { if (event.type === 'ask' && event.question) h.asked.push(event.question); return true; }),
  failTurn: vi.fn(),
  finishTurn: vi.fn(async () => undefined),
  sentence: vi.fn((text: string) => { h.typed.push(text); return 'started'; })
}));

const { askToReplay, beforePlanner, learnAction, learnPlanned } = await import('../src/main/services/phrasebook.js');

const TWITCH = 'https://dashboard.twitch.tv/u/bingusthewizard/stream-manager';
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const lines = (): unknown[] => {
  try { return readFileSync(join(h.dir, 'phrasebook.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown); } catch { return []; }
};

h.dir = mkdtempSync(join(tmpdir(), 'skynet-phrasebook-'));
afterAll(() => rmSync(h.dir, { recursive: true, force: true }));
beforeEach(() => { h.runs = []; h.typed = []; h.asked = []; h.replayed = []; h.deskOn = true; });

describe('beforePlanner: ask when unsure, then remember', () => {
  it('asks between the bookmark and a node holding the same words, and waits for the next turn', async () => {
    h.turn = 10;
    const out = await beforePlanner('open stream manager');
    expect(out && 'handled' in out && out.handled).toMatchObject({ handled: true, ok: true, ask: 'Which one: the Stream Manager bookmark, or the Stream Manager Chat node?' });
    await tick();
    expect(h.asked).toEqual(['Which one: the Stream Manager bookmark, or the Stream Manager Chat node?']);
    expect(h.runs).toEqual([]);
  });

  it('applies the answer given in the very next turn, and writes the pair, text only', async () => {
    h.turn = 11;
    const out = await beforePlanner('the bookmark');
    expect(out && 'handled' in out && out.handled.ok).toBe(true);
    expect(h.runs.map((p) => p.steps)).toEqual([[{ kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Firefox' }]]);
    expect(lines()).toEqual([{ s: 'open stream manager', k: 'url', id: TWITCH, d: new Date().toISOString().slice(0, 10) }]);
  });

  it('does it without asking the second time, and for a near phrasing', async () => {
    h.turn = 20;
    await beforePlanner('Jarvis, open the stream manager');
    h.turn = 21;
    await beforePlanner('open stream manger');
    expect(h.runs).toHaveLength(2);
    expect(h.asked).toEqual([]);
  });

  it('"forget that" removes the last pair', async () => {
    h.turn = 30;
    const out = await beforePlanner('forget that');
    expect(out && 'handled' in out && out.handled.reply).toBe('Forgotten: "open stream manager".');
    expect(lines().map((l) => (l as { s: string }).s)).not.toContain('open stream manager');
  });

  it('lets a question lapse when the answer comes later than the next turn', async () => {
    h.turn = 40;
    await beforePlanner('open stream manager');
    h.turn = 42;
    const late = await beforePlanner('the bookmark');
    expect(late).toBeNull();
    expect(h.runs).toEqual([]);
  });

  it('opens a chosen node by handing the board "open the <name> node", and remembers it', async () => {
    h.turn = 50;
    await beforePlanner('open stream manager');
    h.turn = 51;
    const out = await beforePlanner('the chat node');
    expect(out && 'handled' in out && out.handled.reply).toBe('Opening the Stream Manager Chat node.');
    expect(h.typed).toEqual(['open the STREAM MANAGER CHAT node']);
    expect(lines()[lines().length - 1]).toMatchObject({ s: 'open stream manager', k: 'node', id: 'root/n_chat' });
    h.turn = 60;
    await beforePlanner('open stream manager');
    expect(h.typed).toHaveLength(2);
    expect(h.asked).toHaveLength(1);
  });

  it('opens a bookmark at once when the browser is named, and asks between two of one name', async () => {
    h.turn = 70;
    await beforePlanner('open my stream manager in firefox');
    expect(h.runs.map((p) => p.steps[0])).toEqual([{ kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Firefox' }]);
    h.turn = 71;
    const two = await beforePlanner('open the calendar bookmark');
    expect(two && 'handled' in two && two.handled.ask).toBe('Which one: the Calendar bookmark in Work, or the Calendar bookmark in Mozilla Firefox?');
    h.turn = 72;
    await beforePlanner('the one in work');
    expect(h.runs[h.runs.length - 1]!.steps[0]).toMatchObject({ url: 'https://calendar.example.com/' });
  });

  it('says desktop control is off rather than opening, and leaves everything else to the planner', async () => {
    h.deskOn = false;
    h.turn = 80;
    const off = await beforePlanner('open the stream manager bookmark');
    expect(off && 'handled' in off && off.handled).toMatchObject({ ok: false, reply: 'Desktop control is off, so I cannot open that.' });
    h.deskOn = true;
    for (const s of ['what time is it', 'open notepad and type hello', 'open my most recent project in after effects', 'move firefox to two']) {
      h.turn += 1;
      expect(await beforePlanner(s), s).toBeNull();
    }
  });

  it('learns a planned sentence under its plan, or as the page when that is all the plan opened', () => {
    learnPlanned('open notepad and type hello', { steps: [{ kind: 'launch', app: 'Notepad' }, { kind: 'keys', text: 'hello' }] });
    learnPlanned('fire up my twitch dashboard', { steps: [{ kind: 'url', url: TWITCH }] });
    const tail = lines().slice(-2);
    expect(tail).toEqual([
      { s: 'open notepad and type hello', k: 'plan', id: 'open notepad and type hello', d: new Date().toISOString().slice(0, 10) },
      { s: 'fire up twitch dashboard', k: 'url', id: TWITCH, d: new Date().toISOString().slice(0, 10) }
    ]);
  });
});

describe('teach by voice: "Shall I do it back?" and the learned name (2026-11-12)', () => {
  it('replays the saved action on "yes" in the very next turn, and only then', async () => {
    h.turn = 40;
    askToReplay(40, 'teach you to set up the stream', { id: 'rec-1', name: 'Stream setup' }, 'Shall I do it back?');
    h.turn = 41;
    const yes = await beforePlanner('yes please');
    expect(yes && 'handled' in yes && yes.handled.ok).toBe(true);
    await tick();
    expect(h.replayed).toEqual(['rec-1']);
    // Asked again, answered two turns later: the question has lapsed.
    h.turn = 50;
    askToReplay(50, 'teach you to set up the stream', { id: 'rec-1', name: 'Stream setup' }, 'Shall I do it back?');
    h.turn = 52;
    expect(await beforePlanner('yes')).toBeNull();
    expect(h.replayed).toEqual(['rec-1']);
  });

  it('keeps it saved and does nothing on "no"', async () => {
    h.turn = 60;
    askToReplay(60, 'teach you to export the mix', { id: 'rec-1', name: 'Stream setup' }, 'Shall I do it back?');
    h.turn = 61;
    const no = await beforePlanner('no');
    expect(no && 'handled' in no && no.handled.reply).toBe('Very well.');
    expect(h.replayed).toEqual([]);
  });

  it('finds the action by the name it was taught under, without "do the … action"', async () => {
    learnAction('set up the stream', 'rec-1');
    expect(lines().some((l) => (l as { k: string; id: string }).k === 'action' && (l as { id: string }).id === 'rec-1')).toBe(true);
    h.turn = 70;
    const found = await beforePlanner('set up the stream');
    expect(found && 'handled' in found && found.handled.ok).toBe(true);
    await tick();
    expect(h.replayed).toEqual(['rec-1']);
    // An action that no longer exists is not offered.
    learnAction('export the mix', 'rec-gone');
    h.turn = 71;
    expect(await beforePlanner('export the mix')).toBeNull();
  });
});
