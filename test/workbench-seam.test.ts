/**
 * The Workbench's seam in MAIN, as wave 3 joined it (2026-11-30): what the JARVIS window may ask, what
 * it is sent, and the gates between a window's word and anything that happens.
 *
 *   THE CONTRACT    the Workbench's invokable channels are exactly `hologram:setWorkbench`,
 *                   `hologram:deed`, `hologram:tick`; its events exactly `workbench:hands`,
 *                   `workbench:world`, `workbench:since`, `workbench:agents`. Each channel is accepted
 *                   from the JARVIS window ALONE (sender-checked in main), and is in no agent's,
 *                   phone's or other window's list; each event is sent to that window's webContents
 *                   and nowhere else.
 *   THE DOOR        `hologram:deed` is refused with the globe outside; a brief is let through only
 *                   for words the voice pipeline itself heard in the last 15 seconds, once.
 *   AT REST         a brief and the spoken "tell <agent> ..." both ask ONE function, and a session
 *                   that is waiting (or not known to be at rest) receives no keystroke from either.
 *   OWN WRITES      what main writes is never stamped as William's edit on the map; an agent's
 *                   board edit through the MCP door is stamped as an agent's.
 *   STATIONS        ride the layout's own request and its answer; a save is checked.
 *
 * Sessions, names and folders are made up for the test. Nothing is started and no window exists.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({
  phase: 'idle' as string | null,
  sessions: [] as { state: string; mode: string }[],
  started: [] as unknown[],
  keys: [] as string[]
}));

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {}, shell: {}, app: undefined }));
vi.mock('../src/main/services/board-store.js', () => {
  const board = { id: 'root', name: 'ROOT', nodes: [{ id: 'u_made_up', kind: 'agent.code', name: 'CC-MADE-UP', designator: 'U1', cwd: 'c:/dev/made-up' }], edges: [] };
  return { listBoards: () => ['root'], loadBoard: () => ({ ok: true, board }), findNode: (b: typeof board, id: string) => b.nodes.find((n) => n.id === id) };
});
vi.mock('../src/main/services/target-resolver.js', () => ({ resolveNodeTarget: () => ({ state: 'ok', resolved: 'c:/dev/made-up' }) }));
vi.mock('../src/main/services/agent-pty.js', () => ({
  onAgentData: () => () => undefined, onAgentFeed: () => () => undefined, onAgentStatus: () => () => undefined, startStaleWatch: () => undefined,
  agentStatus: () => (world.phase === null ? null : { phase: world.phase, detail: null, lastMessage: null })
}));
vi.mock('../src/main/services/console-prefs.js', () => ({
  onConsolePrefs: () => () => undefined, agentPrefs: () => ({}), consolePrefs: () => ({ main: null, groups: [] }), stacksFor: () => [], withMachineFolders: (_b: string, node: unknown) => node
}));
vi.mock('../src/main/services/remote.js', () => ({ remoteBroadcast: () => undefined }));
vi.mock('../src/main/services/console-smoke.js', () => ({ smokeNode: () => undefined, smokeRosterEntries: () => [] }));
vi.mock('../src/main/services/session-manager.js', () => ({
  listSessions: () => world.sessions,
  stopSession: () => ({ ok: true }),
  // The real one, for a session already running embedded, types the prompt and presses Enter (agent-pty.ts `sendToAgent`).
  startSession: async (_boardId: string, _node: unknown, options: { prompt?: string }) => {
    world.started.push(options);
    const live = world.sessions.find((s) => s.state === 'running' && s.mode === 'embedded');
    if (live && options.prompt) { world.keys.push(`${options.prompt}\r`); return { ok: true, session: live, focused: true, note: 'SENT TO THE RUNNING SESSION' }; }
    if (live) return { ok: true, session: live, focused: true, note: 'A SESSION IS ALREADY RUNNING FOR THIS CHIP' };
    return { ok: true, session: { id: 'new' }, focused: false };
  }
}));

import * as rest from '@shared/agent-rest.js';
import { TASK_HOLD, atRest, refusesEveryLine, restRefusal, tellRefusal, type NotAtRest } from '@shared/agent-rest.js';
import type { AgentPhase } from '@shared/agent-state.js';
import * as ipc from '@shared/ipc.js';
import { AGENT_METHODS, CHANNELS, CONFIRM_ALLOWED, EVENTS, GESTURE_OS_METHODS, HOLOGRAM_ALLOWED, REMOTE_METHODS, VISION_METHODS, VISION_SHARED, VOICE_METHODS, WINDOW_METHODS, WORKBENCH_EVENTS, WORKBENCH_METHODS, isWorkbenchMethod, type SessionInfo } from '@shared/ipc.js';
import type { AgentState } from '@shared/workbench-agents.js';
import { HEARD_COARSE_MS, agentsReportKey, buildAgentsReport } from '@shared/workbench-agents-build.js';
import { emptyStations, type StationFile } from '@shared/workbench-nav.js';
import type { HologramStatus } from '@shared/hologram.js';
import { ARMED_ASKS, ARMED_DOES_NOT_ASK, ARMED_EXEMPT } from '../src/renderer/ui/armedConfirm.js';
import { runConsoleVoice } from '../src/main/services/console-window.js';
import { OWN_WRITE_AFTER_MS, isOwnWrite, noteOwnWrite, onAgentWrite, ownWriteOf, resetOwnWrites, setOwnStores } from '../src/main/services/own-writes.js';
import { sentence as turnSentence } from '../src/main/services/turn.js';
import { createWorkbenchDeeds, type WorkbenchDeedsDeps } from '../src/main/services/workbench-deeds.js';
import { BRIEF_HEARD_MS, createDeedDoor, createHeardLedger, initDeedDoor, workbenchDeed, type RunningName } from '../src/main/services/workbench-door.js';
import { AGENT_ACTIVE_MS, AGENT_AFTER_MS, SOURCES_LOOK_MS, createWorkbenchSources } from '../src/main/services/workbench-sources.js';
import { STATIONS_FILE, createStationsStore, initWorkbenchStations, keepStations, withStations } from '../src/main/services/workbench-stations.js';

const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const T0 = 1_800_000_000_000;
const ROW = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONV = 'cccccccc-0000-4000-8000-000000000001';

const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: ROW, boardId: 'root', nodeId: 'u_made_up', nodeName: 'CC-MADE-UP', designator: 'U1', mode: 'embedded', cwd: 'c:/dev/made-up',
  claudeSessionId: CONV, pid: 1, startedAt: new Date(T0 - 60_000).toISOString(), state: 'running', resumed: false, ...over
});

/* ────────────────────────── the contract ────────────────────────── */

describe('the Workbench\'s channels and events, exactly, and whose they are', () => {
  it('three channels it may ask on, four events it is sent: no more, by any name', () => {
    expect([...WORKBENCH_METHODS]).toEqual(['hologram:setWorkbench', 'hologram:deed', 'hologram:tick']);
    expect([...WORKBENCH_EVENTS]).toEqual(['workbench:hands', 'workbench:world', 'workbench:since', 'workbench:agents']);
    for (const channel of WORKBENCH_METHODS) expect(CHANNELS).toContain(channel);
    for (const event of WORKBENCH_EVENTS) expect(EVENTS).toContain(event);
    // No `workbench:*` name can be invoked, and no event is named for the Workbench besides the four.
    expect((CHANNELS as readonly string[]).filter((c) => /^workbench:/.test(c))).toEqual([]);
    expect((EVENTS as readonly string[]).filter((e) => /workbench/i.test(e))).toEqual([...WORKBENCH_EVENTS]);
    // The engineers' provisional names were not taken: a deed is not a `workbench:` channel, and stations have no channel.
    for (const name of ['workbench:deed', 'workbench:tick', 'hologram:stations', 'workbench:stations']) expect(CHANNELS as readonly string[]).not.toContain(name);
    expect(isWorkbenchMethod('hologram:deed') && isWorkbenchMethod('hologram:tick') && isWorkbenchMethod('hologram:setWorkbench')).toBe(true);
    expect(isWorkbenchMethod('hologram:control')).toBe(false);
  });

  it('each channel is the JARVIS window\'s: granted to it, and absent from the agent door, the remote list and every other window\'s allowlist', () => {
    for (const channel of WORKBENCH_METHODS) {
      expect(HOLOGRAM_ALLOWED as readonly string[], channel).toContain(channel);
      for (const [name, list] of Object.entries({ AGENT_METHODS, REMOTE_METHODS, VOICE_METHODS, VISION_METHODS, VISION_SHARED, CONFIRM_ALLOWED, WINDOW_METHODS, GESTURE_OS_METHODS })) {
        expect(list as readonly string[], `${channel} in ${name}`).not.toContain(channel);
      }
    }
    // Every list of invokable names the module exports was looked at: a list added later is looked at too.
    const lists = Object.entries(ipc).filter(([name, value]) => !/EVENTS$/.test(name) && Array.isArray(value) && (value as unknown[]).every((v) => typeof v === 'string')) as [string, readonly string[]][];
    for (const [name, list] of lists) {
      if (name === 'CHANNELS' || name === 'HOLOGRAM_ALLOWED' || name === 'WORKBENCH_METHODS') continue;
      for (const channel of WORKBENCH_METHODS) expect(list, `${channel} in ${name}`).not.toContain(channel);
    }
  });

  it('main checks the SENDER of each: the JARVIS window alone, not the board, the console or any other window with the bridge', () => {
    const main = read('src/main/ipc.ts');
    expect(main).toMatch(/if \(isWorkbenchMethod\(channel\) && !isHologramSender\(event\.sender\)\) \{\s+throw new Error\(`"\$\{channel\}" MAY ONLY BE CALLED BY THE JARVIS WINDOW`\);\s+\}/);
    // The check stands before the handler is reached, with the other sender rules.
    expect(main.indexOf('isWorkbenchMethod(channel) && !isHologramSender')).toBeLessThan(main.indexOf('return await handler(...args);'));
    expect(main.indexOf('isWorkbenchMethod(channel) && !isHologramSender')).toBeGreaterThan(main.indexOf('export function registerIpc'));
    // The agent door and the remote door refuse by their lists, before any handler.
    expect(main).toMatch(/export async function callAsAgent\(method: string, params: unknown\[\]\): Promise<unknown> \{\s+if \(!isAgentMethod\(method\)\) \{/);
    // The handlers are the door and the governor, and nothing else: a deed never reaches `perform` but through the door.
    expect(main).toContain("'hologram:deed': (deed, by) => workbenchDeed(deed, by),");
    expect(main).toContain("'hologram:tick': (kind) => workbenchTick(kind),");
    expect(main).not.toMatch(/createWorkbenchDeeds|\.perform\(/);
    // `hologram:setWorkbench` had no caller but the JARVIS window: a sentence goes inside through `hologram:control`.
    const pages = ['src/renderer/ui/actOnIntent.ts', 'src/renderer/ui/CommandPalette.tsx', 'src/renderer/store/useBoardStore.ts', 'src/renderer/ui/useVoice.ts'];
    for (const page of pages) expect(read(page), page).not.toContain("'hologram:setWorkbench'");
  });

  it('main sends the two new events to the JARVIS window\'s own webContents and nowhere else', () => {
    const index = read('src/main/index.ts');
    for (const [event, payload] of [['workbench:since', 'report'], ['workbench:agents', 'report']] as const) {
      expect(index.split(`'${event}'`).length - 1, event).toBe(1);
      const at = index.indexOf(`'${event}'`);
      const before = index.slice(Math.max(0, at - 220), at);
      expect(before, event).toMatch(/const holo = hologramWindow\(\);\s+if \(!holo \|\| holo\.webContents\.isLoading\(\)\) return(?: false)?;\s+holo\.webContents\.send\($/);
      expect(index.slice(at, at + 60), event).toContain(`'${event}' satisfies EventName, ${payload});`);
      expect(index, event).not.toMatch(new RegExp(`(?:toBoard|toBoardAndHologram|toConsole|remoteBroadcast)\\(\\s*'${event}'`));
    }
    // Nowhere else in main is either sent: not from a service, not from ipc.ts, not to a phone.
    for (const file of ['src/main/ipc.ts', 'src/main/services/workbench-since.ts', 'src/main/services/workbench-agents.ts', 'src/main/services/claude-hooks.ts', 'src/main/services/remote.ts', 'src/main/services/console-window.ts', 'src/main/services/hologram-window.ts']) {
      expect(read(file), file).not.toMatch(/workbench:(?:since|agents)'/);
    }
    // ONE LAND (2026-12-05): the map is the globe's land outside too, so it follows the JARVIS WINDOW, inside or
    // not; coming out no longer stops it, a closed window does, and a page that has loaded asks for it.
    const world = index.slice(index.indexOf('initWorkbenchWorld({'), index.indexOf('onHologramClosed(() => workbenchMap.follow(false));'));
    expect(world).toContain('windowHasWorkbench: () => hologramWindow() !== undefined,');
    expect(index).not.toContain('onHologramWorkbenchHands((has) => { if (!has) workbenchMap.follow(false); });');
    expect(read('src/main/services/hologram-window.ts')).toContain('workbenchWorldLoaded();');
  });

  it('the hook endpoint is listening before anything can launch a session, and the sources start only with the agent feed wired', () => {
    const index = read('src/main/index.ts');
    const started = index.indexOf('await workbenchHooks.start();');
    expect(started).toBeGreaterThan(0);
    for (const later of ['registerIpc();', 'startControlServer(callAsAgent)', 'createConsoleWindow()', "deferred.push({ name: 'scheduler'"]) {
      expect(index.indexOf(later), later).toBeGreaterThan(started);
    }
    const feed = read('src/main/services/activity-feed.ts');
    // 2026-11-30: what is offered to the CENTRE is only what is a place (services/path-admit.ts); whose map and which agent is where still hear every access.
    expect(feed).toMatch(/if \(accesses\.length\) \{\s+noteAgentAccesses\(accesses\);\s+noteAgentTouches\(accesses\);\s+\}\s+(?:\/\/[^\n]*\n\s*)*offer\(accesses\.filter\(\(a\) => admitPath\(a\.path\)\)\);/);
    expect(index).toMatch(/deferred\.push\(\{ name: 'workbench-sources', run: \(\) => \{ void startWorkbenchSources\(\); \} \}\);/);
    // Never in a smoke capture: it is pushed inside the same guard the gesture service is.
    const guard = index.slice(index.lastIndexOf("if (!process.env['SKYNET_SMOKE_DIR']) {", index.indexOf("name: 'workbench-sources'")), index.indexOf("name: 'workbench-sources'"));
    expect(guard).toContain("name: 'gesture-os'");
    expect(index).toContain('stopWorkbenchSources();');
  });

  it('each new channel is decided in the armed-hands policy, with a reason: a deed does not ask, a tick is the page\'s own', () => {
    expect((ARMED_DOES_NOT_ASK as Record<string, string>)['hologram:deed']).toMatch(/opens, shows or starts/);
    expect((ARMED_DOES_NOT_ASK as Record<string, string>)['hologram:deed']).toMatch(/none stops, deletes, discards or grants/);
    expect((ARMED_EXEMPT as Record<string, string>)['hologram:tick']).toMatch(/^page: /);
    for (const channel of ['hologram:deed', 'hologram:tick']) expect(ARMED_ASKS as Record<string, string>).not.toHaveProperty(channel);
  });

  it('the gesture service gained one door and nothing else: a haptic to the daemon it holds', () => {
    const os = read('src/main/services/gesture-os.ts');
    expect(os).toContain("export function gestureOsHaptic(pattern: 'tick' | 'double' | 'long', strength: number | null): boolean { return service ? service.haptic(pattern, strength) : false; }");
    expect(os).toContain('haptic: (pattern, strength) => daemon?.haptic(pattern, strength) ?? false');
    // It is reachable from no channel: index.ts hands it to the wrist, which decides.
    expect(read('src/main/ipc.ts')).not.toContain('gestureOsHaptic');
    expect(read('src/main/index.ts')).toContain('haptic: (pattern, strength) => gestureOsHaptic(pattern, strength),');
  });
});

/* ────────────────────────── at rest: one function ────────────────────────── */

describe('at rest: the one check a brief and a spoken "tell" both ask', () => {
  it('only idle and done are at rest; waiting by either witness is not; unknown is not', () => {
    const phases: (AgentPhase | null)[] = ['starting', 'idle', 'working', 'needs-input', 'done', 'stuck', 'error', 'ended', null];
    const verdicts = Object.fromEntries(phases.map((p) => [String(p), atRest(p, null)]));
    expect(verdicts).toEqual({
      starting: { rest: false, why: 'starting' }, idle: { rest: true }, working: { rest: false, why: 'mid-turn' }, 'needs-input': { rest: false, why: 'waiting' },
      done: { rest: true }, stuck: { rest: false, why: 'mid-turn' }, error: { rest: false, why: 'failed' }, ended: { rest: false, why: 'ended' }, null: { rest: false, why: 'unknown' }
    });
    // The second witness: the Workbench's report says WAITING, whatever the console's phase says.
    for (const phase of phases) expect(atRest(phase, 'waiting'), String(phase)).toEqual({ rest: false, why: 'waiting' });
    // And no word of the second witness makes a session at rest that the first did not.
    for (const orb of ['working', 'idle', 'ended', 'unknown'] as AgentState[]) expect(atRest(null, orb)).toEqual({ rest: false, why: 'unknown' });
  });

  it('both callers call it, and neither keeps a rule of its own', () => {
    const deeds = read('src/main/services/workbench-deeds.ts');
    const consoleWindow = read('src/main/services/console-window.ts');
    expect(deeds).toContain("import { atRest, type NotAtRest } from '@shared/agent-rest.js';");
    expect(deeds).toContain('const verdict = atRest(phase, orb);');
    expect(deeds.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/phase === 'needs-input'|phase !== 'idle'/);
    expect(consoleWindow).toContain("import { atRest, tellRefusal } from '@shared/agent-rest.js';");
    expect(consoleWindow).toMatch(/const verdict = atRest\(agentStatus\(running\.id\)\?\.phase \?\? null, orbStateOf\(running\.id, running\.claudeSessionId\)\);\s+if \(!verdict\.rest\) return \{ ok: false, say: tellRefusal\(name, verdict\.why\) \};/);
    // The check stands before the one call that can type.
    expect(consoleWindow.indexOf('const verdict = atRest(')).toBeLessThan(consoleWindow.indexOf('await startSession(agent.boardId, node,'));
  });

  it('every refusal of a "tell" is a sentence he can read, and says nothing was sent', () => {
    const whys: NotAtRest[] = ['waiting', 'unknown', 'starting', 'ended', 'failed', 'mid-turn'];
    for (const why of whys) {
      const line = tellRefusal('Stalker', why);
      expect(line, why).toMatch(/^[A-Z].*\.$/);
      expect(line, why).toContain('Stalker');
    }
    expect(tellRefusal('Stalker', 'waiting')).toBe('Stalker is waiting for an answer: go to its terminal. I have not sent it.');
  });
});

/* ────────────────────────── the spoken "tell" ────────────────────────── */

describe('a task handed to a running session (a group post, a task from the console): typed only AT REST, by the one rule', () => {
  /*
   * Review 3, 2026-11-30. This block used to hold `takesTask`: a second, looser rule that refused a
   * task only when the hooks said NEEDS YOU and passed every other phase, an unknown one included
   * (`takesTask(null)` was `{ ok: true }`). That is how a group post answered a permission prompt:
   * one subagent's Read coming back had put the session to WORKING with another's prompt still up.
   * There is now ONE rule, `atRest`, asked with the session's SCREEN where the typing is done; what
   * it does at the keys is held in test/review3-typing.test.ts against the real `sendToAgent`.
   */
  it('the loose rule is gone: a waiting session is refused in the same words, and no phase is typed into just because it is not `needs-input`', () => {
    expect(rest).not.toHaveProperty('takesTask');
    expect(restRefusal('waiting')).toMatch(/WAITING FOR AN ANSWER .* NOTHING WAS SENT/);
    const whys: NotAtRest[] = ['waiting', 'unknown', 'starting', 'ended', 'failed', 'mid-turn'];
    for (const why of whys) expect(restRefusal(why), why).toMatch(/NOTHING WAS SENT$/);
    // A task is HELD only for a session mid-turn or still starting; for every other reason it is refused.
    // RESTATED (review 4, F4 and F2d). This read `['mid-turn', 'starting']`. Two more reasons are held for
    // now, and both are held BECAUSE the line must not go in yet: something already in its prompt box
    // (`draft`), and a subagent or a background task its hooks say is still running (`background`).
    expect([...TASK_HOLD]).toEqual(['mid-turn', 'starting', 'background', 'draft']);
    // The four reasons that stop EVERY typed line, his own from the prompt box included.
    expect(whys.filter(refusesEveryLine)).toEqual(['waiting', 'unknown', 'starting', 'ended']);
    // Every phase that was "as it was" (typed into) is now not at rest, the unknown one first.
    for (const phase of ['working', 'stuck', 'starting', 'error', 'ended', 'needs-input', null] as (AgentPhase | null)[]) {
      expect(atRest(phase, null, { state: 'clear', busy: false, box: 'empty' }).rest, String(phase)).toBe(false);
    }
  });

  /*
   * RESTATED (review 4, F4). Every screen witness here read `{ state, busy }`. The rule is now told what
   * the PROMPT BOX holds too, and only "seen, and empty" is at rest; with that said, each line stands as
   * it was written. The last two lines of the loop are new: the box holding something, and the box not there.
   */
  it('WITH THE SCREEN: a phase the hooks gave does not make a session at rest; the screen has to have been read, to show no question, and to show its prompt box empty', () => {
    for (const phase of ['idle', 'done'] as AgentPhase[]) {
      expect(atRest(phase, null, { state: 'clear', busy: false, box: 'empty' })).toEqual({ rest: true });
      expect(atRest(phase, null, { state: 'asking', busy: false, box: 'none' })).toEqual({ rest: false, why: 'waiting' });
      expect(atRest(phase, 'idle', { state: 'asking', busy: false, box: 'none' })).toEqual({ rest: false, why: 'waiting' });
      // Cannot tell is no: a screen that could not be read, and being told there is none.
      expect(atRest(phase, null, { state: 'unreadable', busy: false, box: 'none' })).toEqual({ rest: false, why: 'unknown' });
      expect(atRest(phase, null, null)).toEqual({ rest: false, why: 'unknown' });
      // The screen offers to interrupt: a turn is running, whatever a `Stop` said.
      expect(atRest(phase, null, { state: 'clear', busy: true, box: 'empty' })).toEqual({ rest: false, why: 'mid-turn' });
      // DEFAULT DENY: "nothing looks wrong" is not enough. The box holds something, or is not on the screen.
      expect(atRest(phase, null, { state: 'clear', busy: false, box: 'draft' })).toEqual({ rest: false, why: 'draft' });
      expect(atRest(phase, null, { state: 'clear', busy: false, box: 'none' })).toEqual({ rest: false, why: 'no-box' });
    }
    // The screen never makes a session at rest that a hook witness refused: it can only add a no.
    expect(atRest('needs-input', null, { state: 'clear', busy: false, box: 'empty' })).toEqual({ rest: false, why: 'waiting' });
    expect(atRest('idle', 'waiting', { state: 'clear', busy: false, box: 'empty' })).toEqual({ rest: false, why: 'waiting' });
  });

  it('the one branch every such path goes through types NOTHING itself: it hands the task to `deliverToAgent`', () => {
    const src = readFileSync(resolve(__dirname, '../src/main/services/session-manager.ts'), 'utf8');
    const at = src.indexOf('options.deliver && options.prompt?.trim() && isEmbeddedLive(existing.id)');
    expect(at).toBeGreaterThan(0);
    // RESTATED (review 4): the branch ended at `SENT_NOTE : HELD_NOTE`; the held note now says what it is held for.
    const end = src.indexOf('SENT_NOTE : heldNote(handed.why)', at);
    expect(end).toBeGreaterThan(at);
    const branch = src.slice(at, end);
    const hands = branch.indexOf('await deliverToAgent(existing.id, options.prompt, {');
    const refuses = branch.indexOf('if (!handed.ok) return { ok: false, error: handed.error };');
    expect(hands).toBeGreaterThan(0);
    expect(refuses).toBeGreaterThan(hands);
    // A sentence is refused rather than held; a task is held only for the two reasons above.
    expect(branch).toContain("hold: options.whenBusy === 'refuse' ? [] : TASK_HOLD,");
    // That file no longer types into a session at all, by any name.
    expect(src).not.toMatch(/sendToAgent|writeAgent|\.pty\.write|takesTask/);
    expect(src.split('deliverToAgent(').length - 1).toBe(1);
  });

  /*
   * RESTATED (review 4, F2, F3, F4). The lines this pinned have changed; what it holds has not: the
   * rule is asked before the words and again in the step of the Enter, with nothing between the last
   * look and the write. New in the lines: each look says who the line is from and which write it is
   * for; the words are pasted unless they are his own digit-free line; and the rule is asked with the
   * prompt box and with what the hooks say is still running behind the turn.
   */
  it('the one function that types asks the rule twice, with the screen: before the words, and in the step of the Enter', () => {
    const pty = readFileSync(resolve(__dirname, '../src/main/services/agent-pty.ts'), 'utf8');
    const typeLine = pty.slice(pty.indexOf('async function typeLine('), pty.indexOf('function typed('));
    const first = typeLine.indexOf("const before = await steady(sessionId, entry, from, 'words');");
    const words = typeLine.indexOf("entry.pty.write(from === 'own' && typedAsKeys(text) ? text : pasteSequence(text));");
    const look = "const now = await steady(sessionId, entry, from, 'enter', text);";
    const second = typeLine.indexOf(look);
    const enter = typeLine.indexOf("entry.pty.write('\\r');");
    expect(first).toBeGreaterThan(0);
    expect(words).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(words);
    expect(enter).toBeGreaterThan(second);
    // Between the second look and the Enter there is a refusal and nothing else: no wait, no other write.
    expect(typeLine.slice(second + look.length, enter)).not.toMatch(/await |setTimeout|sleep\(|\.write\(/);
    // The file writes to a terminal in three places: raw keys (his own hands), the words, the Enter.
    expect(pty.split('.pty.write(').length - 1).toBe(3);
    // And the rule it asks is the shared one, with the screen it read: its question, its busy sign, its prompt box.
    expect(pty).toContain('const verdict = atRest(entry.status.phase, null, { state: reading.state, busy: reading.busy, box }, entry.status.background ?? 0);');
    // The look that says yes returns with no await after it: the step it is in is the step of the write.
    const steady = pty.slice(pty.indexOf('async function steady('), pty.indexOf('async function typeLine('));
    const drained = steady.indexOf('await drained(entry);');
    const judged = steady.indexOf('const judged = judge(sessionId, entry, from, stage, own);');
    const yes = steady.indexOf('return { why: null, reading: judged.reading }');
    expect(judged).toBeGreaterThan(0);
    expect(yes).toBeGreaterThan(judged);
    expect(steady.slice(judged, yes)).not.toMatch(/await |setTimeout|sleep\(/);
    // And before every look, what the session has already written is read first.
    expect(drained).toBeGreaterThan(0);
    expect(drained).toBeLessThan(judged);
  });
});

describe('"tell <agent> ...": typed only into a session at rest', () => {
  const tell = { type: 'tell' as const, boardId: 'root', nodeId: 'u_made_up', text: 'run the tests' };
  beforeEach(() => { world.phase = 'idle'; world.sessions = [session()]; world.started = []; world.keys = []; });

  it('CONTROL: at rest, the words go in and Enter is pressed, as before', async () => {
    for (const phase of ['idle', 'done']) {
      world.phase = phase; world.keys = [];
      expect(await runConsoleVoice(tell)).toEqual({ ok: true, say: 'Sent to Made UP.' });
      expect(world.keys).toEqual(['run the tests\r']);
    }
  });

  it('a session marked WAITING receives no keystroke: nothing is typed, nothing is started, and he is told to go to its terminal', async () => {
    world.phase = 'needs-input';
    expect(await runConsoleVoice(tell)).toEqual({ ok: false, say: 'Made UP is waiting for an answer: go to its terminal. I have not sent it.' });
    expect(world.keys).toEqual([]);
    expect(world.started).toEqual([]);
  });

  it('mid-turn, starting, failed, closed or not known: nothing is typed either, and each says why', async () => {
    for (const [phase, words] of [['working', /middle of a turn/], ['stuck', /middle of a turn/], ['starting', /still starting/], ['error', /last turn failed/], ['ended', /just closed/], [null, /cannot tell what Made UP is doing/]] as const) {
      world.phase = phase; world.keys = []; world.started = [];
      const answer = await runConsoleVoice(tell);
      expect(answer.ok, String(phase)).toBe(false);
      expect(answer.say, String(phase)).toMatch(words);
      expect(world.keys, String(phase)).toEqual([]);
      expect(world.started, String(phase)).toEqual([]);
    }
  });

  it('with no session running there is no prompt to answer: the task is its opening briefing, as before', async () => {
    world.sessions = [];
    world.phase = null;
    expect(await runConsoleVoice(tell)).toEqual({ ok: true, say: 'Made UP is starting on it.' });
    // `whenBusy: 'refuse'` since review 3: were it running and not at rest, a sentence is refused, never held for later.
    expect(world.started).toEqual([{ embedded: true, deliver: true, prompt: 'run the tests', whenBusy: 'refuse' }]);
    expect(world.keys).toEqual([]);
  });

  it('show, status and start are not held up by it', async () => {
    world.phase = 'needs-input';
    expect((await runConsoleVoice({ type: 'status', boardId: 'root', nodeId: 'u_made_up' })).ok).toBe(true);
    expect((await runConsoleVoice({ type: 'start', boardId: 'root', nodeId: 'u_made_up' })).say).toBe('Made UP is already running.');
    expect(world.keys).toEqual([]);
  });
});

/* ────────────────────────── the door ────────────────────────── */

/*
 * RESTATED 2026-11-30 (review 3, F6). This block held `heardContains`: a brief went through when its words stood
 * somewhere in a heard sentence, whatever the sentence was and whoever it was for. A review showed what that let a
 * faulty window do (heard "tell Stalker don't delete the release branch ... send"; sent `delete the release branch`
 * to another agent; and a sentence that was no brief at all vouched for `yes`). Words are not intent, and they are not
 * a target. The ledger now only KEEPS what was heard; the door READS it with the shared grammar and lets through only
 * the brief main itself reads out of it (the tests of the door below, and test/review3-brief.test.ts).
 */
describe('what was heard: a brief is bound to a sentence of the voice pipeline\'s own', () => {
  it('within fifteen seconds, newest first, and once: a sentence that has vouched is spent', () => {
    const ledger = createHeardLedger();
    ledger.note('tell stalker run the tests send', T0);
    expect(ledger.recent(T0 + BRIEF_HEARD_MS + 1)).toEqual([]);
    ledger.note('tell stalker run the tests send', T0);
    ledger.note('tell stalker stop there send', T0 + 5);
    const recent = ledger.recent(T0 + BRIEF_HEARD_MS);
    expect(recent.map((s) => s.text)).toEqual(['tell stalker stop there send', 'tell stalker run the tests send']);
    ledger.spend(recent[1]!);
    expect(ledger.recent(T0 + BRIEF_HEARD_MS).map((s) => s.text)).toEqual(['tell stalker stop there send']);
    expect(ledger.fresh(T0 + BRIEF_HEARD_MS)).toBe(1);
    // A sentence dated after now vouches for nothing; and what is not a sentence is not kept.
    ledger.note('tell stalker run the tests send', T0 + 60_000);
    ledger.note('   ', T0 + 6);
    ledger.note('tell stalker go send', NaN);
    expect(ledger.recent(T0 + 10).map((s) => s.text)).toEqual(['tell stalker stop there send']);
  });

  it('the old test is gone from the code: nothing lets a brief through for words that merely stand in a sentence', () => {
    const door = read('src/main/services/workbench-door.ts').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(door).not.toMatch(/heardContains|standsIn|\.take\(/);
    expect(door).toContain("parseWorkbenchSentence(stripPreamble(sentence.text), sentence.text)");
    expect(door).toContain("if (!parsed || parsed.ask.ask !== 'brief') continue;");
    expect(door).toContain('if (address.text !== text)');
    expect(door).toContain('deed = { deed: \'brief\', session: mine.session, text: mine.text };');
  });
});

/**
 * RESTATED (review 4, 2026-11-30). This was main's agents REPORT (an orb whose id was the conversation
 * a hook had named), handed to the door as `roster`. A spoken name is no longer looked up in the
 * report: it is looked up in main's own list of the sessions it started that run now, by the name the
 * board gives each (`running`), and the id a window sends is only a cross-check (`sessionRow`).
 */
const RUNNING: readonly RunningName[] = [{ session: ROW, name: 'CC-MADE-UP' }];

function deedRig(over: Partial<WorkbenchDeedsDeps> = {}) {
  const state = { inside: true, now: T0, phase: 'idle' as AgentPhase | null, orb: null as AgentState | null };
  const typed: [string, string][] = [];
  const shown: string[] = [];
  const log: string[] = [];
  const heard = createHeardLedger();
  const deeds = createWorkbenchDeeds({
    trustedRoots: () => ['c:/dev'],
    look: () => null,
    sessions: () => [session()],
    phase: () => state.phase,
    orbState: () => state.orb,
    nodes: (nodeId) => (nodeId === 'u_made_up' ? [{ boardId: 'root', node: { id: 'u_made_up', kind: 'agent.code', name: 'CC-MADE-UP' } as never }] : []),
    showTab: (boardId, nodeId) => { shown.push(`${boardId}/${nodeId}`); return true; },
    openInEditor: async () => ({ ok: true }),
    reveal: () => undefined,
    showNode: () => ({ shown: true, centred: false }),
    startService: () => ({ ok: true }),
    typeLine: (sessionId, text) => { typed.push([sessionId, text]); return { ok: true }; },
    ...over
  });
  // 2026-11-30: a brief is what MAIN reads out of what it heard, against its OWN list of the sessions it runs and its own rows.
  const door = createDeedDoor({
    inside: () => state.inside, perform: (deed, by) => deeds.perform(deed, by), heard, now: () => state.now, log: (line) => { log.push(line); },
    running: () => RUNNING, sessionRow: (id) => (id === CONV || id === ROW ? ROW : null)
  });
  const say = (sentence: string): void => { heard.note(sentence, state.now); };
  const brief = (text: string, by: unknown = 'voice'): ReturnType<typeof door> => door({ deed: 'brief', session: CONV, text }, by);
  return { state, typed, shown, log, heard, door, say, brief };
}

describe('`hologram:deed` in main: the door', () => {
  it('with the globe OUTSIDE every deed is refused in words, and nothing is looked up', async () => {
    const r = deedRig();
    r.state.inside = false;
    r.say('tell made up run the tests send');
    for (const deed of [{ deed: 'go-to-terminal', session: CONV }, { deed: 'brief', session: CONV, text: 'run the tests' }, { deed: 'start-service', node: 'x' }]) {
      const answer = await r.door(deed, 'voice');
      expect(answer).toEqual({ ok: false, error: 'THE GLOBE IS NOT INSIDE — A DEED IS ASKED FROM INSIDE THE WORKBENCH. NOTHING DONE' });
    }
    expect(r.typed).toEqual([]);
    expect(r.shown).toEqual([]);
    // Not knowing whether it is inside is "no"; and the sentence was not spent on a refusal at the door.
    const blind = createDeedDoor({ inside: () => { throw new Error('no window'); }, perform: async () => ({ ok: true }), heard: createHeardLedger(), now: () => T0, log: () => undefined });
    expect((await blind({ deed: 'reveal', path: 'c:/dev/x' }, 'key')).ok).toBe(false);
    r.state.inside = true;
    expect((await r.brief('run the tests')).ok).toBe(true);
  });

  it('inside, a reach deed goes through to `perform` unchanged, by whoever asked', async () => {
    const r = deedRig();
    for (const by of ['hand', 'mouse', 'key', 'voice']) expect(await r.door({ deed: 'go-to-terminal', session: CONV }, by), by).toEqual({ ok: true, said: "CC-MADE-UP'S TAB IS IN FRONT" });
    expect(r.shown).toHaveLength(4);
    // A view deed is the window's own: main does not answer "ok" to something it did not do.
    expect((await r.door({ deed: 'lens', on: true }, 'hand')).ok).toBe(false);
  });

  it('a renderer SAYING `by: voice` is not evidence: with no such sentence heard, nothing is typed', async () => {
    const r = deedRig();
    const answer = await r.brief('delete the build folder');
    // RESTATED 2026-11-30: the words were "I DID NOT HEAR THOSE WORDS". It is not words that are looked for any more, but a brief.
    expect(answer).toEqual({ ok: false, error: 'I DID NOT HEAR A BRIEF IN THE LAST 15 SECONDS — "TELL <NAME>", YOUR WORDS, THEN "SEND", ONCE. NOTHING SENT' });
    expect(r.typed).toEqual([]);
    // Heard, but not these words; heard, but too long ago.
    r.say('tell made up run the tests send');
    expect((await r.brief('run the tests and delete the build folder')).ok).toBe(false);
    r.state.now += BRIEF_HEARD_MS + 1;
    expect((await r.brief('run the tests')).ok).toBe(false);
    expect(r.typed).toEqual([]);
  });

  it('heard within fifteen seconds, at rest: typed once, exactly as given, and the sentence cannot be replayed', async () => {
    const r = deedRig();
    r.say('Tell made up run the Gradle build. Send');
    r.state.now += 4000;
    expect(await r.brief('run the Gradle build.')).toEqual({ ok: true, said: 'SENT TO CC-MADE-UP' });
    expect(r.typed).toEqual([[ROW, 'run the Gradle build.']]);
    expect((await r.brief('run the Gradle build.')).ok).toBe(false);
    expect(r.typed).toHaveLength(1);
  });

  it('a typed brief has no way in yet, and a hand or a click never sends one: none spends a sentence', async () => {
    const r = deedRig();
    r.say('tell made up run the tests send');
    expect(await r.brief('run the tests', 'key')).toEqual({ ok: false, error: "A TYPED BRIEF HAS NO WAY IN FROM HERE YET — SAY IT, OR TYPE IT IN THE AGENT'S OWN TERMINAL. NOTHING SENT" });
    expect(await r.brief('run the tests', 'hand')).toEqual({ ok: false, error: 'A HAND NEVER HANDS AN AGENT WORDS — SAY IT, OR TYPE IT' });
    expect(await r.brief('run the tests', 'mouse')).toEqual({ ok: false, error: 'THE MOUSE NEVER HANDS AN AGENT WORDS — SAY IT, OR TYPE IT' });
    expect((await r.brief('run the tests', 'agent')).ok).toBe(false);
    expect((await r.brief('', 'voice')).ok).toBe(false);
    expect(r.typed).toEqual([]);
    // The sentence is still his to use.
    expect(r.heard.fresh(r.state.now)).toBe(1);
    expect((await r.brief('run the tests')).ok).toBe(true);
  });

  it('a session marked WAITING receives no keystroke from a brief, by either witness; and one not known to be at rest receives none', async () => {
    for (const [phase, orb, words] of [
      ['needs-input', null, /IS WAITING ON YOU/], ['idle', 'waiting', /IS WAITING ON YOU/], ['done', 'waiting', /IS WAITING ON YOU/],
      [null, null, /I CANNOT TELL WHAT/], [null, 'idle', /I CANNOT TELL WHAT/], ['working', 'working', /MID-TURN/], ['starting', null, /STILL STARTING/], ['error', null, /LAST TURN FAILED/]
    ] as const) {
      const r = deedRig();
      r.state.phase = phase; r.state.orb = orb;
      r.say('tell made up run the tests send');
      const answer = await r.brief('run the tests');
      expect(answer.ok, `${phase}/${orb}`).toBe(false);
      expect(!answer.ok && answer.error, `${phase}/${orb}`).toMatch(words);
      expect(r.typed, `${phase}/${orb}`).toEqual([]);
      // And the sentence is spent: when the session comes to rest he says it again, it is not replayed for him.
      r.state.phase = 'idle'; r.state.orb = null;
      expect((await r.brief('run the tests')).ok, `${phase}/${orb}`).toBe(false);
      expect(r.typed, `${phase}/${orb}`).toEqual([]);
    }
  });

  it('a `perform` that throws is a refusal in words, never a rejected promise in the window', async () => {
    const door = createDeedDoor({ inside: () => true, perform: async () => { throw new Error('boom'); }, heard: createHeardLedger(), now: () => T0, log: () => undefined });
    expect(await door({ deed: 'reveal', path: 'c:/dev/x' }, 'key')).toEqual({ ok: false, error: 'THAT COULD NOT BE DONE — NOTHING WAS CHANGED' });
  });
});

describe('where a heard sentence comes from: the turn engine, for a VOICE sentence and nothing else', () => {
  it('a sentence of origin `voice` vouches for a brief; the same words TYPED do not', async () => {
    const typed: string[] = [];
    const deeds = createWorkbenchDeeds({
      trustedRoots: () => ['c:/dev'], look: () => null, sessions: () => [session()], phase: () => 'idle', nodes: () => [], showTab: () => true,
      openInEditor: async () => ({ ok: true }), reveal: () => undefined, showNode: () => ({ shown: true, centred: false }), startService: () => ({ ok: true }),
      typeLine: (_id, text) => { typed.push(text); return { ok: true }; }
    });
    initDeedDoor({ inside: () => true, perform: (deed, by) => deeds.perform(deed, by), log: () => undefined, running: () => RUNNING, sessionRow: (id) => (id === CONV || id === ROW ? ROW : null) });
    // Typed into the JARVIS window's box (`voice:typed`): the turn engine takes it, and it is NOT what the microphone heard.
    turnSentence('tell made up wipe the scratch folder send', { confidence: 1, ms: 0, origin: 'typed' });
    expect((await workbenchDeed({ deed: 'brief', session: CONV, text: 'wipe the scratch folder' }, 'voice')).ok).toBe(false);
    expect(typed).toEqual([]);
    // Heard by the voice pipeline (services/voice.ts hands it to the turn engine as `voice`).
    turnSentence('Tell made up   run the tests, send', { confidence: 0.9, ms: 900, origin: 'voice' });
    expect(await workbenchDeed({ deed: 'brief', session: CONV, text: 'run the tests' }, 'voice')).toEqual({ ok: true, said: 'SENT TO CC-MADE-UP' });
    expect(typed).toEqual(['run the tests']);
    // The one place it is noted, and only for `voice`.
    const turn = read('src/main/services/turn.ts');
    expect(turn).toContain("if (meta.origin === 'voice') noteHeardSentence(line);");
    for (const file of ['src/main/ipc.ts', 'src/main/index.ts', 'src/main/services/voice-only.ts', 'src/main/services/hologram-control.ts', 'src/main/services/console-window.ts', 'src/main/services/phrasebook.ts']) {
      expect(read(file), file).not.toContain('noteHeardSentence');
    }
  });

  it('main stamps each sentence with where the globe is, and both grammars read it from the sentence', () => {
    const index = read('src/main/index.ts');
    // 2026-11-30: and main keeps its OWN record of the sentence it hands out, with where it got it (never sent to a window).
    expect(index).toMatch(/const inside = hologramWorkbenchHasHands\(\);\s+const sentence = \{ \.\.\.heard, workbench: \{ inside \} \};[\s\S]{0,400}?noteSentenceOut\(\{ text: heard\.text, origin, inside, [^\n]+\n\s+toBoardAndHologram\('voice:heard', sentence\);\s+if \(!boardWindow\(\)\) void actWithoutBoard\(sentence\);/);
    const voice = read('packages/shared/voice.ts');
    const heard = voice.slice(voice.indexOf('export interface VoiceHeard {'), voice.indexOf('\n}', voice.indexOf('export interface VoiceHeard {')));
    expect(heard).toContain('workbench?: { inside: boolean };');
    expect(heard).not.toMatch(/\borigin\b/);
    expect(read('src/renderer/ui/actOnIntent.ts')).toContain('workbench: { inside: heard?.workbench?.inside === true },');
    expect(read('src/renderer/ui/useVoice.ts')).toContain("const context = intentContext('voice', sentence);");
    expect(read('src/main/services/voice-only.ts')).toContain('workbench: { inside: heard.workbench?.inside === true }');
  });
});

/* ────────────────────────── the agents report: heardAt ────────────────────────── */

describe('`AgentOrb.heardAt` is filled, and is not a report by itself', () => {
  it('the newest thing heard by any route: a hook, or a line of its transcript; absent when nothing was', () => {
    const launched = [{ session: ROW, claude: CONV, console: true, startedAt: T0 - 60_000 }];
    const report = buildAgentsReport({
      now: T0, launched, heard: true, touches: [],
      hooks: [{ session: ROW, claude: CONV, state: 'idle', since: T0 - 30_000, heard: T0 - 30_000 }],
      seen: [{ id: CONV, lastSeen: T0 - 9000 }, { id: 'dddddddd-0000-4000-8000-000000000001', lastSeen: T0 - 400_000 }]
    });
    expect(report.orbs.map((o) => [o.id, o.heardAt])).toEqual([[CONV, T0 - 9000], ['dddddddd-0000-4000-8000-000000000001', T0 - 400_000]]);
    const silent = buildAgentsReport({ now: T0, launched, heard: false, touches: [], hooks: [], seen: [] });
    expect(silent.orbs[0]).not.toHaveProperty('heardAt');
  });

  it('a hook that changes nothing anyone can see is not a new report; fifteen seconds of quiet later, it is', () => {
    const at = (heard: number): string => agentsReportKey(buildAgentsReport({
      now: T0 + 60_000, launched: [{ session: ROW, claude: CONV, console: true, startedAt: T0 - 60_000 }], heard: true, touches: [], seen: [],
      hooks: [{ session: ROW, claude: CONV, state: 'working', since: T0, heard }]
    }));
    expect(HEARD_COARSE_MS).toBe(15_000);
    expect(at(T0 + 1000)).toBe(at(T0 + 14_000));
    expect(at(T0 + 1000)).not.toBe(at(T0 + 15_000));
  });
});

/* ────────────────────────── own writes ────────────────────────── */

describe('what main writes is never called his edit', () => {
  beforeEach(() => resetOwnWrites());

  function sourcesRig() {
    const clock = { now: T0 };
    const known = new Set<string>(['c:/dev/skynetos/board/root.board.json', 'c:/dev/skynetos/src/a.ts', 'c:/users/him/appdata/roaming/skynetos/settings.json']);
    const yours: string[] = [];
    const agents: string[] = [];
    let boardsRead = 0;
    const tickers: (() => void)[] = [];
    const sources = createWorkbenchSources({
      now: () => clock.now,
      trustedRoots: () => ['c:/dev', 'c:/users/him'],
      devRoots: () => ['c:/dev'],
      polled: () => false,
      // What startReal hands it (services/workbench-sources.ts): the registry, asked with the change's own time.
      ours: (path, at) => isOwnWrite(path, at),
      stat: async () => ({ dir: false, mtimeMs: clock.now }),
      boards: async () => { boardsRead++; return []; },
      boardDir: () => 'c:/dev/skynetos/board',
      expand: (raw) => raw,
      map: {
        has: (path) => known.has(path), paths: () => [...known], roots: () => [],
        agentWrite: (path) => { agents.push(path); },
        ownChange: (path) => { yours.push(path); return true; },
        disk: () => undefined,
        setNodes: () => ({ placed: 0, moons: [] })
      },
      setTicker: (fn) => { tickers.push(fn); return fn; },
      clearTicker: () => undefined,
      log: () => undefined
    });
    const pass = async (ms: number): Promise<void> => {
      for (let i = 0; i < Math.round(ms / SOURCES_LOOK_MS); i++) { clock.now += SOURCES_LOOK_MS; for (const t of [...tickers]) t(); await sources.idle(); }
    };
    /** Started, and agents' sessions in sight for the ten minutes a claim rests on (2026-11-30). */
    const warm = async (): Promise<void> => { sources.start(); await sources.idle(); await pass(AGENT_ACTIVE_MS + SOURCES_LOOK_MS); };
    return { sources, clock, yours, agents, pass, warm, boards: () => boardsRead };
  }

  // RESTATED 2026-11-30: it was called his seven seconds after a cold start. It takes ten minutes of sight and a minute's quiet now.
  it('CONTROL: a change with no agent active IS called his, so the cases below prove something', async () => {
    const r = sourcesRig();
    await r.warm();
    r.sources.diskChange('C:/dev/SkynetOS/src/a.ts');
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.yours).toEqual(['c:/dev/skynetos/src/a.ts']);
  });

  it('a board file main wrote (his own edit through the board, or the program\'s) is not his hand on the file; the board is still read again', async () => {
    const r = sourcesRig();
    await r.warm();
    const before = r.boards();
    noteOwnWrite('C:\\dev\\SkynetOS\\board\\root.board.json', 'program', r.clock.now);
    r.sources.diskChange('C:/dev/SkynetOS/board/root.board.json');
    expect(r.sources.stats().pending).toBe(0);
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.yours).toEqual([]);
    expect(r.agents).toEqual([]);
    expect(r.boards()).toBeGreaterThan(before);
  });

  it('an agent\'s board edit through the MCP door is stamped as an AGENT\'s, never as his', async () => {
    const r = sourcesRig();
    await r.warm();
    // The one line startReal adds: a write main made for an agent reaches the agent feed's entry.
    const off = onAgentWrite((path, at) => r.sources.agentAccesses([{ path, action: 'write', at }]));
    noteOwnWrite('c:/dev/skynetos/board/root.board.json', 'agent', r.clock.now);
    r.sources.diskChange('c:/dev/skynetos/board/root.board.json');
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.agents).toEqual(['c:/dev/skynetos/board/root.board.json']);
    expect(r.yours).toEqual([]);
    off();
    // And the command bus says so only for the actor `agent`: his own undo of it is his key, not an agent's write.
    const bus = read('src/main/services/command-bus.ts');
    expect(bus).toContain("if (actor === 'agent') noteOwnWrite(written.file, 'agent');");
    expect(bus.split("noteOwnWrite(written.file, 'agent')").length - 1).toBe(1);
    expect(bus.slice(bus.indexOf('function runInternal'))).not.toContain('noteOwnWrite');
  });

  it('the program\'s own stores are its own, whole; and a folder main wrote whole (a snapshot) covers what is in it', async () => {
    setOwnStores(['C:\\Users\\Him\\AppData\\Roaming\\SkynetOS', 'c:/dev/skynetos/board/.snapshots']);
    const r = sourcesRig();
    await r.warm();
    r.sources.diskChange('c:/users/him/appdata/roaming/skynetos/settings.json');
    r.sources.diskChange('c:/dev/skynetos/board/.snapshots/2026-11-30-user-edit/root.board.json');
    await r.pass(AGENT_AFTER_MS + 2000);
    expect(r.yours).toEqual([]);
    expect(isOwnWrite('c:/users/him/appdata/roaming/skynetos-other/x.json')).toBe(false);
    resetOwnWrites();
    noteOwnWrite('c:/dev/skynetos/codex/mailbox/archive', 'program', T0);
    expect(ownWriteOf('c:/dev/skynetos/codex/mailbox/archive/2026-11-30-note.md', T0 + 10)).toBe('program');
    expect(ownWriteOf('c:/dev/skynetos/codex/mailbox/archived.md', T0 + 10)).toBeNull();
  });

  it('it is a claim about a moment: long after main\'s write, a change to the same file is asked about again', () => {
    noteOwnWrite('c:/dev/skynetos/schedule/calendar.json', 'program', T0);
    expect(isOwnWrite('c:/dev/skynetos/schedule/calendar.json', T0 + 200)).toBe(true);
    // A poll that names the file's own modified time, a little before main's clock.
    expect(isOwnWrite('c:/dev/skynetos/schedule/calendar.json', T0 - 3000)).toBe(true);
    expect(isOwnWrite('c:/dev/skynetos/schedule/calendar.json', T0 + OWN_WRITE_AFTER_MS)).toBe(true);
    expect(isOwnWrite('c:/dev/skynetos/schedule/calendar.json', T0 + OWN_WRITE_AFTER_MS + 1)).toBe(false);
    expect(isOwnWrite('c:/dev/skynetos/schedule/calendar.json', T0 - 60_000)).toBe(false);
    expect(isOwnWrite('c:/dev/skynetos/schedule/other.json', T0)).toBe(false);
  });

  it('every place main writes into the data home says so, at the write', () => {
    const marks: [string, RegExp][] = [
      ['src/main/services/board-store.ts', /noteOwnWrite\(file\);\s+writeFileSync\(file, canonicalBoardJson\(board\), 'utf8'\);/],
      ['src/main/services/board-store.ts', /noteOwnWrite\(dir\);\s+mkdirSync\(dir, \{ recursive: true \}\);/],
      ['src/main/services/mailbox.ts', /noteOwnWrite\(file\);\s+writeFileSync\(/],
      ['src/main/services/mailbox.ts', /noteOwnWrite\(from\);\s+noteOwnWrite\(join\(archiveDir\(\), safe\)\);\s+renameSync\(from, join\(archiveDir\(\), safe\)\);/],
      ['src/main/services/journal.ts', /noteOwnWrite\(file\);\s+writeFileSync\(file, note\.content,/],
      ['src/main/services/face-brief.ts', /noteOwnWrite\(faceBriefPath\(\)\);\s+writeFileSync\(faceBriefPath\(\),/],
      ['src/main/services/presence.ts', /noteOwnWrite\(file\);\s+writeFileSync\(file, text, \{ encoding: 'utf8', flag: 'wx' \}\);/],
      ['src/main/services/schedule-feed.ts', /noteOwnWrite\(tmp\);\s+noteOwnWrite\(file\);\s+writeFileSync\(tmp,/]
    ];
    for (const [file, mark] of marks) expect(read(file), file).toMatch(mark);
    // The real wiring asks the registry, with the change's time; and main names its stores at startup.
    const sources = read('src/main/services/workbench-sources.ts');
    expect(sources).toContain('ours: (path, at) => path === snapshots || path.startsWith(`${snapshots}/`) || own.isOwnWrite(path, at),');
    expect(sources).toContain("const offAgent = own.onAgentWrite((path, at) => sources.agentAccesses([{ path, action: 'write', at }]));");
    expect(read('src/main/index.ts')).toMatch(/setOwnStores\(\[\s+app\.getPath\('userData'\),/);
  });
});

/* ────────────────────────── stations ────────────────────────── */

describe('stations: kept in userData, riding the layout\'s request and its answer', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'skynetos-stations-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const some = (): StationFile => {
    const file = emptyStations();
    file.stations[2] = { q: [0, 0, 0, 1], radius: 1, dir: [0, 0, 1], path: 'c:/dev/made-up/src', savedAt: T0 };
    return file;
  };
  const status: HologramStatus = { enabled: true, open: true, minimized: false, alwaysOnTop: true };

  it('none saved yet: the answer carries no stations and no note; saved, they are read back whole, by a store that starts cold', () => {
    const log: string[] = [];
    const store = createStationsStore({ dir: () => dir, log: (line) => { log.push(line); } });
    expect(store.load()).toEqual({});
    const saved = store.save(some());
    expect(saved.ok).toBe(true);
    const cold = createStationsStore({ dir: () => dir, log: () => undefined });
    const back = cold.load();
    expect(back.note).toBeUndefined();
    expect(back.file!.stations[2]).toMatchObject({ path: 'c:/dev/made-up/src', savedAt: T0 });
    expect(back.file!.stations.filter(Boolean)).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, STATIONS_FILE), 'utf8'))).toMatchObject({ v: 1 });
    expect(log).toEqual([]);
  });

  it('a save is CHECKED: the wrong shape, or a station that cannot be read, is refused whole and the file is left as it was', () => {
    const store = createStationsStore({ dir: () => dir, log: () => undefined });
    expect(store.save(some()).ok).toBe(true);
    const before = readFileSync(join(dir, STATIONS_FILE), 'utf8');
    const broken = some();
    (broken.stations as unknown[])[4] = { q: [0, 0, 0, 0], radius: 'far', dir: [0, 0, 1], path: 'x' };
    for (const bad of [null, 'stations', [], { v: 2, stations: [] }, { v: 1 }, broken]) {
      const answer = store.save(bad);
      expect(answer.ok, JSON.stringify(bad)).toBe(false);
      expect(!answer.ok && answer.error, JSON.stringify(bad)).toMatch(/^STATIONS NOT SAVED — /);
    }
    expect(readFileSync(join(dir, STATIONS_FILE), 'utf8')).toBe(before);
  });

  it('a file on disk that cannot be read is said, loads nothing, and is kept beside the next save', () => {
    writeFileSync(join(dir, STATIONS_FILE), '{ not json', 'utf8');
    const store = createStationsStore({ dir: () => dir, log: () => undefined });
    expect(store.load()).toEqual({ note: 'THE STATIONS FILE COULD NOT BE READ — NO STATION IS LOADED' });
    expect(store.save(some()).ok).toBe(true);
    expect(readFileSync(join(dir, 'workbench-stations.bad.json'), 'utf8')).toBe('{ not json');
    expect(store.load().file!.stations[2]).not.toBeNull();
  });

  it('`hologram:setWorkbench`: `{ stations }` alone lays nothing out; with a layout word it is saved first; the answer carries them', () => {
    initWorkbenchStations({ dir: () => dir, log: () => undefined });
    expect(keepStations({ on: true })).toEqual({ alone: false });
    expect(withStations(status)).toBe(status);
    expect(keepStations({ stations: some() })).toEqual({ alone: true });
    expect(keepStations({ on: true, stations: some() })).toEqual({ alone: false });
    const answer = withStations(status, { alone: true });
    expect(answer.workbench!.stations!.stations[2]).toMatchObject({ path: 'c:/dev/made-up/src' });
    expect(answer.workbench!.on).toBe(false);
    // A refused save is said in the answer, with the stations as they are still kept.
    const refused = keepStations({ stations: { v: 9 } });
    expect(refused.alone).toBe(true);
    expect(withStations(status, refused).workbench).toMatchObject({ stationsNote: expect.stringMatching(/^STATIONS NOT SAVED — /) });
    expect(withStations(status, refused).workbench!.stations!.stations[2]).not.toBeNull();
    // Anything that is not a request carries none.
    for (const not of [null, 'x', [], 7]) expect(keepStations(not)).toEqual({ alone: false });
  });
});
