/**
 * Review 4, F8 (2026-11-30): the console's writers answered any window.
 *
 * `console:write` (raw keys into an agent's terminal, Enter included) and `console:send` (a line and
 * its Enter) had no sender rule in `registerIpc`: every SkynetOS window carries the same bridge, so a
 * page in the BOARD window, or in a face window, could type into any embedded session and answer its
 * permission prompt. The Workbench's channels were held to the JARVIS window by sender; the console's
 * were held to nobody.
 *
 * Held here, against the REAL `registerIpc`, `callAsRemote` and `callAsAgent` (src/main/ipc.ts), with
 * every service behind them replaced by a fake that only records that it was reached:
 *
 *   - THE TABLE: every `console:*` channel against every kind of caller, each cell allowed or refused.
 *     It is TOTAL: a console channel with no row fails, here and at the typecheck.
 *   - the windows are known by what main itself holds (its own `webContents`), never by what a page says.
 *
 * Nothing is started: no Electron, no session, no window. The senders are plain objects.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_METHODS, CHANNELS, HOLOGRAM_ALLOWED, REMOTE_METHODS } from '@shared/ipc.js';
import * as contract from '@shared/ipc.js';
import { ARMED_EXEMPT } from '../src/renderer/ui/armedConfirm.js';

/** What the fakes share with the tests: the handlers `registerIpc` registered, the windows, and what was reached. */
const h = await vi.hoisted(async () => {
  const { readFileSync: readNow } = await import('node:fs');
  const { join: joinNow } = await import('node:path');
  /** `./services/<file>.js` -> the names src/main/ipc.ts imports from it, read from the file itself. */
  const imported = new Map<string, string[]>();
  const source = readNow(joinNow(process.cwd(), 'src/main/ipc.ts'), 'utf8');
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+'\.\/services\/([a-z0-9-]+)\.js';/g)) {
    const names = match[1]!.split(',').map((part) => part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim()).filter(Boolean);
    imported.set(match[2]!, [...new Set([...(imported.get(match[2]!) ?? []), ...names])]);
  }
  const reached: string[] = [];
  return {
    imported,
    handlers: new Map<string, (event: { sender: unknown }, ...args: unknown[]) => Promise<unknown>>(),
    reached,
    // The windows, as main holds them: each is its own `webContents`.
    BOARD: { is: 'the board window' },
    CONSOLE: { is: 'the console window' },
    JARVIS: { is: 'the JARVIS window' },
    FACE: { is: 'a face window: the bridge, and no name main knows it by' },
    VISION: { is: 'the vision window' },
    VOICE: { is: 'the voice capture window' },
    CONFIRM: { is: 'a confirmation window' },
    LINK: { is: 'the LINK window of this machine' },
    /** A module of fakes: every name ipc.ts imports from it records that it was reached and answers `{ ok: true }`. */
    fake(file: string, over: Record<string, unknown> = {}): Record<string, unknown> {
      const mod: Record<string, unknown> = {};
      for (const name of imported.get(file) ?? []) mod[name] = (): unknown => { reached.push(`${file}.${name}`); return { ok: true }; };
      return { ...mod, ...over };
    }
  };
});

/*
 * Every module src/main/ipc.ts imports from ./services is replaced, one line each. The first test
 * holds these lines to the file, so a service added there cannot be loaded for real here.
 */
vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0-test' },
  ipcMain: { handle: (channel: string, fn: (event: { sender: unknown }, ...args: unknown[]) => Promise<unknown>) => { h.handlers.set(channel, fn); } },
  screen: {},
  shell: { openExternal: () => { h.reached.push('electron.shell.openExternal'); return Promise.resolve(); } }
}));
vi.mock('../src/main/services/board-store.js', () => {
  const board = { id: 'root', name: 'ROOT', nodes: [{ id: 'u1', kind: 'agent.code', name: 'CC-MADE-UP', cwd: 'c:/dev/made-up' }], edges: [], phantoms: [] };
  return { listBoards: () => ['root'], loadBoard: () => ({ ok: true, board }), loadBoardByFile: () => ({ ok: true, board }), findNode: () => board.nodes[0] };
});
vi.mock('../src/main/services/command-bus.js', () => h.fake('command-bus'));
vi.mock('../src/main/services/pickers.js', () => h.fake('pickers'));
vi.mock('../src/main/services/main-window.js', () => ({ boardWindow: () => ({ webContents: h.BOARD, getBounds: () => ({}) }) }));
vi.mock('../src/main/services/console-window.js', () => h.fake('console-window', { consoleRoster: () => { h.reached.push('console-window.consoleRoster'); return []; }, isConsoleSender: (sender: unknown) => sender === h.CONSOLE }));
vi.mock('../src/main/services/agent-pty.js', () => h.fake('agent-pty'));
vi.mock('../src/main/services/tray.js', () => h.fake('tray'));
vi.mock('../src/main/services/console-prefs.js', () => h.fake('console-prefs'));
vi.mock('../src/main/services/console-extras.js', () => h.fake('console-extras'));
vi.mock('../src/main/services/settings.js', () => h.fake('settings', { getSettings: () => ({ devRoots: [], uiScale: 'auto' }) }));
vi.mock('../src/main/services/db.js', () => h.fake('db'));
vi.mock('../src/main/services/launch-args.js', () => h.fake('launch-args'));
vi.mock('../src/main/services/mosaic.js', () => h.fake('mosaic'));
vi.mock('../src/main/services/usage.js', () => h.fake('usage'));
vi.mock('../src/main/services/hardware.js', () => h.fake('hardware'));
vi.mock('../src/main/services/model-availability.js', () => h.fake('model-availability'));
vi.mock('../src/main/services/prompt-send.js', () => h.fake('prompt-send'));
vi.mock('../src/main/services/mailbox.js', () => h.fake('mailbox'));
vi.mock('../src/main/services/finance.js', () => h.fake('finance'));
vi.mock('../src/main/services/schedule-feed.js', () => h.fake('schedule-feed'));
vi.mock('../src/main/services/session-manager.js', () => h.fake('session-manager'));
vi.mock('../src/main/services/service-runner.js', () => h.fake('service-runner'));
vi.mock('../src/main/services/shell-opener.js', () => h.fake('shell-opener'));
vi.mock('../src/main/services/artifacts.js', () => h.fake('artifacts'));
vi.mock('../src/main/services/drag-out.js', () => h.fake('drag-out'));
vi.mock('../src/main/services/explorer.js', () => h.fake('explorer'));
vi.mock('../src/main/services/ingest.js', () => h.fake('ingest'));
vi.mock('../src/main/services/watchers.js', () => h.fake('watchers'));
vi.mock('../src/main/services/placement.js', () => h.fake('placement'));
vi.mock('../src/main/services/node-factory.js', () => h.fake('node-factory'));
vi.mock('../src/main/services/paste.js', () => h.fake('paste'));
vi.mock('../src/main/services/summon.js', () => h.fake('summon'));
vi.mock('../src/main/services/remote.js', () => h.fake('remote'));
vi.mock('../src/main/services/vision.js', () => h.fake('vision', { isVisionSender: (sender: unknown) => sender === h.VISION }));
vi.mock('../src/main/services/gesture-store.js', () => h.fake('gesture-store'));
vi.mock('../src/main/services/voice.js', () => h.fake('voice', { isVoiceSender: (sender: unknown) => sender === h.VOICE }));
vi.mock('../src/main/services/turn.js', () => h.fake('turn'));
vi.mock('../src/main/services/board-context.js', () => h.fake('board-context'));
vi.mock('../src/main/services/hologram-window.js', () => h.fake('hologram-window', { isHologramSender: (sender: unknown) => sender === h.JARVIS }));
vi.mock('../src/main/services/confirm-window.js', () => h.fake('confirm-window', { isConfirmSender: (sender: unknown) => sender === h.CONFIRM }));
vi.mock('../src/main/services/hologram-control.js', () => h.fake('hologram-control'));
vi.mock('../src/main/services/dictate.js', () => h.fake('dictate'));
vi.mock('../src/main/services/dictate-target.js', () => h.fake('dictate-target'));
vi.mock('../src/main/services/window-split.js', () => h.fake('window-split'));
vi.mock('../src/main/services/speech.js', () => h.fake('speech'));
vi.mock('../src/main/services/activity-feed.js', () => h.fake('activity-feed'));
vi.mock('../src/main/services/desktop.js', () => h.fake('desktop'));
vi.mock('../src/main/services/action-recorder.js', () => h.fake('action-recorder'));
vi.mock('../src/main/services/converse.js', () => h.fake('converse'));
vi.mock('../src/main/services/planner.js', () => h.fake('planner'));
vi.mock('../src/main/services/visits.js', () => h.fake('visits'));
vi.mock('../src/main/services/remote-context.js', () => ({ refuseDialogWhenRemote: () => undefined, runAsRemote: (_device: string, run: () => unknown) => run() }));
vi.mock('../src/main/services/avatar-frames.js', () => h.fake('avatar-frames'));
vi.mock('../src/main/services/avatar-window.js', () => h.fake('avatar-window'));
vi.mock('../src/main/services/avatar-mood.js', () => h.fake('avatar-mood'));
vi.mock('../src/main/services/scheduler.js', () => h.fake('scheduler'));
// `link:set` reads what was applied (is this still a paired satellite?), so its fake answers in the real shape.
vi.mock('../src/main/services/link.js', () => h.fake('link', { applyLinkSettings: () => { h.reached.push('link.applyLinkSettings'); return { ok: true, paired: true, settings: { role: 'solo', primaryUrl: '', wslRunner: false } }; } }));
vi.mock('../src/main/services/satellite-window.js', () => h.fake('satellite-window', { isLinkSender: (sender: unknown) => sender === h.LINK }));
vi.mock('../src/main/services/autostart.js', () => h.fake('autostart'));
vi.mock('../src/main/services/updater.js', () => h.fake('updater'));
vi.mock('../src/main/services/journal.js', () => h.fake('journal'));
vi.mock('../src/main/services/node-builder.js', () => h.fake('node-builder'));
vi.mock('../src/main/services/target-resolver.js', () => h.fake('target-resolver'));
vi.mock('../src/main/services/activity.js', () => ({ claimAwaySubsession: () => null, markActivity: () => undefined }));
vi.mock('../src/main/services/presence.js', () => h.fake('presence'));
vi.mock('../src/main/services/window-controls.js', () => h.fake('window-controls'));
vi.mock('../src/main/services/gesture-os.js', () => h.fake('gesture-os'));
vi.mock('../src/main/services/workbench-hands.js', () => h.fake('workbench-hands'));
vi.mock('../src/main/services/workbench-world.js', () => h.fake('workbench-world'));
vi.mock('../src/main/services/workbench-since.js', () => h.fake('workbench-since'));
vi.mock('../src/main/services/workbench-agents.js', () => h.fake('workbench-agents'));
vi.mock('../src/main/services/workbench-stations.js', () => h.fake('workbench-stations'));
vi.mock('../src/main/services/workbench-door.js', () => h.fake('workbench-door', { vouchWorkbenchControl: (control: unknown) => ({ ok: true, control }) }));
vi.mock('../src/main/services/workbench-ticks.js', () => h.fake('workbench-ticks'));
vi.mock('../src/main/services/vault-graph.js', () => h.fake('vault-graph'));
vi.mock('../src/main/services/vault-links.js', () => h.fake('vault-links'));

const read = (file: string): string => readFileSync(resolve(__dirname, '..', file), 'utf8');
const IPC = read('src/main/ipc.ts');

let ipc: typeof import('../src/main/ipc.js');

beforeAll(async () => {
  // `registerIpc` logs every refusal with its stack, and says how many channels it registered: not this test's output.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  ipc = await import('../src/main/ipc.js');
  ipc.registerIpc();
});
beforeEach(() => { h.reached.length = 0; });

const CONSOLE_CHANNELS = CHANNELS.filter((channel) => channel.startsWith('console:'));

/** Arguments each handler can run on with the fakes behind it. A channel not named takes these three. */
const ARGS: Record<string, unknown[]> = {
  'console:openUrl': ['https://github.com/made-up/made-up/pull/1'],
  'console:write': ['00000000-0000-4000-8000-000000000000', '\r'],
  'console:send': ['00000000-0000-4000-8000-000000000000', 'yes'],
  'console:voice': [{ type: 'tell', boardId: 'root', nodeId: 'u1', text: 'run the tests' }]
};
const argsFor = (channel: string): unknown[] => ARGS[channel] ?? ['root', 'u1', {}];

type Verdict = { allowed: true } | { allowed: false; words: string };
async function settle(call: () => Promise<unknown>): Promise<Verdict> {
  try { await call(); return { allowed: true }; } catch (err) { return { allowed: false, words: (err as Error).message }; }
}
const fromWindow = (channel: string, sender: unknown): Promise<Verdict> => settle(() => h.handlers.get(channel)!({ sender }, ...argsFor(channel)));
const fromDevice = (channel: string): Promise<Verdict> => settle(() => ipc.callAsRemote(channel, argsFor(channel), 'made-up-device'));
const fromAgent = (channel: string): Promise<Verdict> => settle(() => ipc.callAsAgent(channel, argsFor(channel)));

/* ────────────────────────── the rig is the real thing ────────────────────────── */

describe('the rig: the real registerIpc, with every service behind it a fake', () => {
  it('every service src/main/ipc.ts imports is faked here, with every name it imports: none is loaded for real', () => {
    const imported = h.imported;
    const source = read('test/review4-senders.test.ts');
    const faked = [...source.matchAll(/^vi\.mock\('\.\.\/src\/main\/services\/([a-z0-9-]+)\.js'/gm)].map((m) => m[1]!);
    // A service newly imported by ipc.ts needs its own `vi.mock` line above: that is what this says when it fails.
    expect(faked.sort()).toEqual([...imported.keys()].sort());
    expect(imported.size).toBeGreaterThan(60);
    // Every import of a service in that file is of the one shape read here: named, in braces.
    expect(IPC.split("from './services/").length - 1).toBe([...IPC.matchAll(/import\s+(?:type\s+)?\{[^}]+\}\s+from\s+'\.\/services\/[a-z0-9-]+\.js';/g)].length);
    // And ipc.ts imports nothing else that would run code of the app: electron (faked), the shared contract, node:path.
    const others = [...IPC.matchAll(/^import [^;]*? from '([^']+)';/gms)].map((m) => m[1]!).filter((from) => !from.startsWith('./services/'));
    expect([...new Set(others)].filter((from) => !from.startsWith('@shared/')).sort()).toEqual(['electron', 'node:path']);
  });

  it('it registered a handler for every channel, and they are the handlers of the file', () => {
    expect([...h.handlers.keys()].sort()).toEqual([...CHANNELS].sort());
    expect(CONSOLE_CHANNELS.length).toBe(35);
  });
});

/* ────────────────────────── the link's channels (docs/15, 2026-12-05) ────────────────────────── */

describe('the link: who may make this machine a satellite, pair it, or start work on the other machine', () => {
  const LINK_CHANNELS = CHANNELS.filter((channel) => channel.startsWith('link:'));

  it('there are six, and the board window and the LINK window call every one', async () => {
    expect([...LINK_CHANNELS].sort()).toEqual(['link:pair', 'link:runTests', 'link:set', 'link:show', 'link:status', 'link:unpair']);
    for (const channel of LINK_CHANNELS) {
      expect(await fromWindow(channel, h.BOARD), `${channel} from the board`).toEqual({ allowed: true });
      expect(await fromWindow(channel, h.LINK), `${channel} from the LINK window`).toEqual({ allowed: true });
    }
  });

  it('the console reads it and brings a window forward, and changes nothing; JARVIS and a face window get none', async () => {
    for (const channel of LINK_CHANNELS) {
      const reads = channel === 'link:status' || channel === 'link:show';
      expect((await fromWindow(channel, h.CONSOLE)).allowed, `${channel} from the console`).toBe(reads);
      for (const sender of [h.JARVIS, h.FACE, h.VISION, h.VOICE, h.CONFIRM]) {
        h.reached.length = 0;
        expect((await fromWindow(channel, sender)).allowed, `${channel} from ${(sender as { is: string }).is}`).toBe(false);
        expect(h.reached.filter((name) => name.startsWith('link.') || name.startsWith('satellite-window.show'))).toEqual([]);
      }
    }
  });

  it('a paired device and an agent get none: no `link:*` is in either list', async () => {
    for (const channel of LINK_CHANNELS) {
      expect((await fromDevice(channel)).allowed, `${channel} from a device`).toBe(false);
      expect((await fromAgent(channel)).allowed, `${channel} from an agent`).toBe(false);
    }
  });
});

/* ────────────────────────── F8 as found ────────────────────────── */

describe('F8, REPRODUCED AS FOUND: the console\'s writers answered any window', () => {
  it('from the BOARD window: raw keys with Enter (`console:write`), and a line with its Enter (`console:send`), reach no session', async () => {
    for (const [channel, reach] of [['console:write', 'agent-pty.writeAgent'], ['console:send', 'agent-pty.sendOwnLine']] as const) {
      h.reached.length = 0;
      const verdict = await fromWindow(channel, h.BOARD);
      expect(h.reached, `${channel} from the board window reached ${reach}`).toEqual([]);
      expect(verdict, channel).toEqual({ allowed: false, words: expect.stringMatching(new RegExp(`^"${channel}" MAY ONLY BE CALLED BY THE CONSOLE WINDOW — `)) as unknown });
    }
  });

  it('from a FACE window (the same bridge, no name main knows it by): the same', async () => {
    for (const channel of ['console:write', 'console:send']) {
      const verdict = await fromWindow(channel, h.FACE);
      expect(h.reached, channel).toEqual([]);
      expect(verdict.allowed, channel).toBe(false);
    }
  });

  it('CONTROL: from the console window, both still go in', async () => {
    expect(await fromWindow('console:write', h.CONSOLE)).toEqual({ allowed: true });
    expect(await fromWindow('console:send', h.CONSOLE)).toEqual({ allowed: true });
    // RESTATED (review 4, the typing rule, same day): `console:send` is HIS OWN LINE and is the one caller of
    // `sendOwnLine`; `sendToAgent` became "from outside", which refuses a turn in flight. It was `sendToAgent` here.
    expect(h.reached).toEqual(['agent-pty.writeAgent', 'agent-pty.sendOwnLine']);
  });
});

/* ────────────────────────── the table ────────────────────────── */

/**
 * WHO MAY CALL EACH CONSOLE CHANNEL. One row a channel; the letters are the callers that may:
 *
 *   C  the console window            (its own pages: ui/ConsoleApp.tsx, ui/console/*)
 *   B  the board window              (ui/actOnIntent.ts: the roster for the grammar, and `console:voice`)
 *   F  a face window, or any other window with the bridge that main has no narrower rule for
 *   D  a paired device, through the remote door (`REMOTE_METHODS`)
 *
 * NEVER, in any row, and each is asserted for every row below: the JARVIS window (its grant list has
 * no console channel), the vision window, the voice capture window, a confirmation window, and an
 * agent's door (`AGENT_METHODS`). There is NO popout window: a popout session is a Windows Terminal,
 * another program with no bridge; SkynetOS opens no window of its own for one session (held below).
 */
const TABLE: Record<string, string> = {
  // Reads: they answer a question and change nothing.
  'console:roster': 'C B F D',
  'console:status': 'C B F D',
  'console:buffer': 'C B F D',
  'console:env': 'C B F D',
  'console:prefs': 'C B F D',
  'console:feed': 'C B F D',
  'console:ci': 'C B F D',
  'console:vault': 'C B F D',
  'console:groupFeed': 'C B F D',
  'console:candidates': 'C B F D',
  'console:loadout': 'C B F D',
  'console:browse': 'C B F D',
  'console:requests': 'C B F D',
  // Types into, answers, starts, stops, restarts or reconfigures a session: the console window, and a paired device.
  'console:start': 'C D',
  'console:write': 'C D',
  'console:send': 'C D',
  'console:choose': 'C D',
  'console:restart': 'C D',
  'console:setFolders': 'C D',
  'console:answerRequest': 'C D',
  'console:groupPost': 'C D',
  // The console's own housekeeping: what it shows, and what it keeps.
  'console:resize': 'C D',
  'console:seen': 'C D',
  'console:setMain': 'C D',
  'console:upload': 'C D',
  'console:groupSave': 'C D',
  'console:groupRemove': 'C D',
  'console:addAgent': 'C D',
  // The desk's alone: a window on this desk, a page in this PC's browser.
  'console:showBoard': 'C',
  'console:openUrl': 'C',
  // JARVIS Voice's conversation: a read, but JARVIS Voice's, so no device's (docs/07 § JARVIS Voice).
  'console:jarvis': 'C',
  // Linking his vault's notes: writes into his notes after a question on this desk, so no device's and no agent's.
  'console:vaultLinksPlan': 'C',
  'console:vaultLinksApply': 'C',
  'console:vaultLinksUndo': 'C',
  // A sentence, from the one window that reads sentences.
  'console:voice': 'B'
};

describe('F8: the table, every console channel against every kind of caller', () => {
  it('is TOTAL: every console channel has a row, and every row is a console channel', () => {
    expect(Object.keys(TABLE).sort()).toEqual([...CONSOLE_CHANNELS].sort());
    for (const [channel, row] of Object.entries(TABLE)) expect(row, channel).toMatch(/^[CBFD](?: [BFD])*$/);
  });

  it('each cell is what the real door does: allowed reaches a handler, refused reaches nothing and says why', async () => {
    const WINDOWS = [['C', 'the console window', h.CONSOLE], ['B', 'the board window', h.BOARD], ['F', 'a face window', h.FACE]] as const;
    const got: Record<string, string> = {};
    for (const channel of CONSOLE_CHANNELS) {
      const may: string[] = [];
      for (const [letter, name, sender] of WINDOWS) {
        h.reached.length = 0;
        const verdict = await fromWindow(channel, sender);
        if (verdict.allowed) { may.push(letter); continue; }
        expect(h.reached, `${channel} refused to ${name}, and still reached something`).toEqual([]);
        expect(verdict.words, `${channel} from ${name}`).toMatch(new RegExp(`^"${channel}" MAY ONLY BE CALLED BY THE (?:CONSOLE|BOARD) WINDOW(?: OR THE BOARD WINDOW)? — .+\\. NOT DONE$`));
      }
      h.reached.length = 0;
      const device = await fromDevice(channel);
      if (device.allowed) may.push('D');
      else {
        expect(h.reached, `${channel} refused to a device, and still reached something`).toEqual([]);
        expect(device.words, channel).toBe(`"${channel}" IS NOT AVAILABLE FROM A REMOTE DEVICE — do this at the PC`);
      }
      got[channel] = may.join(' ');
    }
    expect(got).toEqual(TABLE);
  });

  it('NEVER, for any console channel: the JARVIS window, the vision window, the voice window, a confirmation window, an agent\'s door', async () => {
    for (const channel of CONSOLE_CHANNELS) {
      for (const [name, sender, words] of [
        ['the JARVIS window', h.JARVIS, /IS NOT AVAILABLE TO THE HOLOGRAM WINDOW/],
        ['the vision window', h.VISION, /IS NOT AVAILABLE TO THE VISION PAGE/],
        ['the voice window', h.VOICE, /IS NOT AVAILABLE TO THE VOICE WINDOW/],
        ['a confirmation window', h.CONFIRM, /MAY ONLY BE CALLED BY|IS NOT AVAILABLE TO THE CONFIRMATION WINDOW/]
      ] as const) {
        h.reached.length = 0;
        const verdict = await fromWindow(channel, sender);
        expect(verdict.allowed, `${channel} from ${name}`).toBe(false);
        if (!verdict.allowed) expect(verdict.words, `${channel} from ${name}`).toMatch(words);
        expect(h.reached, `${channel} from ${name}`).toEqual([]);
      }
      h.reached.length = 0;
      const agent = await fromAgent(channel);
      expect(agent, channel).toEqual({ allowed: false, words: `"${channel}" IS NOT AVAILABLE TO AGENTS — see AGENT_METHODS in src/main/ipc.ts` });
      expect(h.reached, channel).toEqual([]);
    }
    // Why, by the lists themselves.
    for (const channel of CONSOLE_CHANNELS) {
      expect((HOLOGRAM_ALLOWED as readonly string[]).includes(channel), channel).toBe(false);
      expect((AGENT_METHODS as readonly string[]).includes(channel), channel).toBe(false);
    }
  });

  it('the D column is `REMOTE_METHODS`, exactly: a paired device has every console channel but the desk\'s own seven', () => {
    const remote = new Set<string>(REMOTE_METHODS);
    for (const [channel, row] of Object.entries(TABLE)) expect(remote.has(channel), channel).toBe(row.split(' ').includes('D'));
    // console:jarvis: nothing of JARVIS Voice is a phone's (docs/07 § JARVIS Voice).
    // console:vaultLinks*: writing into his notes is asked on this desk; no device has it (docs/07).
    expect(CONSOLE_CHANNELS.filter((channel) => !remote.has(channel)).sort()).toEqual([
      'console:jarvis', 'console:openUrl', 'console:showBoard', 'console:vaultLinksApply', 'console:vaultLinksPlan', 'console:vaultLinksUndo', 'console:voice'
    ]);
  });

  it('what the board and a face window keep is what only READS, and the board\'s one sentence channel; a read is a read by the armed policy\'s own word', () => {
    for (const [channel, row] of Object.entries(TABLE)) {
      const cells = row.split(' ');
      const read = /^read: /.test((ARMED_EXEMPT as Record<string, string>)[channel] ?? '');
      expect(cells.includes('F'), `${channel}: a face window`).toBe(read);
      expect(cells.includes('B'), `${channel}: the board window`).toBe(read || channel === 'console:voice');
      // Every channel is the console window's but the sentence channel, which is the board's.
      expect(cells.includes('C'), `${channel}: the console window`).toBe(channel !== 'console:voice');
    }
  });

  it('the rule is one total table in the contract, and the typecheck holds it to the channels', () => {
    const rules = (contract as unknown as { CONSOLE_CALLERS: Record<string, { windows: readonly string[]; does: string }> }).CONSOLE_CALLERS;
    expect(Object.keys(rules).sort()).toEqual([...CONSOLE_CHANNELS].sort());
    for (const [channel, row] of Object.entries(TABLE)) {
      const windows = row.split(' ').filter((cell) => cell !== 'D').map((cell) => ({ C: 'console', B: 'board', F: 'other' })[cell]);
      expect([...rules[channel]!.windows].sort(), channel).toEqual(windows.sort());
      expect(rules[channel]!.does.length, channel).toBeGreaterThan(15);
    }
    const source = read('packages/shared/ipc.ts');
    expect(source).toContain('} as const satisfies Record<ConsoleChannel, ConsoleRule>;');
    expect(source).toContain('export type ConsoleChannel = Extract<Channel, `console:${string}`>;');
    // A console channel nobody decided is refused to every window, not let through.
    const refusal = (contract as unknown as { consoleCallRefusal: (channel: string, from: string) => string | null }).consoleCallRefusal;
    for (const from of ['console', 'board', 'other']) expect(refusal('console:madeUp', from), from).toMatch(/^"console:madeUp" IS A CONSOLE CHANNEL NOBODY HAS DECIDED/);
    expect(refusal('session:stop', 'other')).toBeNull();
  });
});

/* ────────────────────────── who the windows are ────────────────────────── */

describe('F8: main knows a window by the webContents it holds, and the board\'s and JARVIS\'s pages call what the table says', () => {
  it('in `registerIpc` the caller is the console window, the board window, or other: by identity, before any handler', () => {
    const body = IPC.slice(IPC.indexOf('export function registerIpc(): void {'));
    const gate = body.indexOf('consoleCallRefusal(channel, isConsoleSender(event.sender) ? \'console\' : event.sender === boardWindow()?.webContents ? \'board\' : \'other\')');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(body.indexOf('return await handler(...args);'));
    // The three older console rules are that one rule now: no second place decides a console channel's caller.
    expect(body).not.toMatch(/channel === 'console:(?:openUrl|voice|showBoard)'/);
  });

  it('THERE IS NO POPOUT WINDOW: the windows SkynetOS makes are these, and none is one session\'s terminal', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.ts$/.test(name) && readFileSync(full, 'utf8').includes('new BrowserWindow(')) files.push(full.replace(/\\/g, '/').replace(/^.*\/src\/main\//, ''));
      }
    };
    walk(resolve(__dirname, '../src/main'));
    expect(files.sort()).toEqual([
      'index.ts',                       // the board window; and a smoke run's "phone" (no preload: it speaks over the remote door)
      'services/avatar-window.ts',      // the face windows
      'services/chat-window.ts',        // claude.ai in a tab: no preload, no bridge
      'services/confirm-window.ts',     // the yes/no
      'services/console-smoke.ts',      // a smoke run's "phone" (no preload)
      'services/console-window.ts',     // the console
      'services/hologram-window.ts',    // JARVIS
      'services/satellite-window.ts',   // the link (docs/15): the PC's console on the laptop (no preload), and this machine's LINK panel
      'services/vision.ts',             // the cameras' page
      'services/voice.ts'               // the microphone's page
    ]);
    // The smoke "phones" and the chat window carry no bridge at all: no preload is handed to them.
    for (const file of ['src/main/services/console-smoke.ts', 'src/main/services/chat-window.ts']) expect(read(file), file).not.toMatch(/^\s*preload:/m);
    // And the one window that IS the console's is known by its own webContents, which no page can claim.
    expect(read('src/main/services/console-window.ts')).toMatch(/export function isConsoleSender\(sender: Electron\.WebContents\): boolean \{\s+return consoleWindow\(\)\?\.webContents === sender;\s+\}/);
  });

  it('what each page really calls: the console\'s pages call every channel but the sentence one; the board\'s call the roster and the sentence one; JARVIS\'s and the face\'s call none', () => {
    const pages: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(name)) pages.push(full.replace(/\\/g, '/').replace(/^.*\/src\/renderer\//, ''));
      }
    };
    walk(resolve(__dirname, '../src/renderer'));
    const consolePage = (file: string): boolean => file === 'ui/ConsoleApp.tsx' || file.startsWith('ui/console/');
    const called = (file: string, channel: string): boolean => read(`src/renderer/${file}`).includes(`['${channel}'](`);
    const callers = (channel: string): string[] => pages.filter((file) => called(file, channel)).sort();
    for (const channel of CONSOLE_CHANNELS) {
      const who = callers(channel);
      const fromConsole = who.filter(consolePage);
      const fromElsewhere = who.filter((file) => !consolePage(file));
      if (channel === 'console:voice') { expect(who, channel).toEqual(['ui/actOnIntent.ts']); continue; }
      expect(fromConsole.length, `${channel} is called by a page of the console`).toBeGreaterThan(0);
      // Outside the console's own pages, one call: the board's grammar reads the roster.
      expect(fromElsewhere, channel).toEqual(channel === 'console:roster' ? ['ui/actOnIntent.ts'] : []);
    }
    for (const file of pages.filter((f) => f === 'ui/HologramApp.tsx' || f.startsWith('hologram/') || f === 'ui/AvatarApp.tsx')) {
      expect(read(`src/renderer/${file}`), file).not.toMatch(/\['console:[a-zA-Z]+'\]/);
    }
  });

  it('NOT CHANGED: a typed line still takes the spoken path from the board and the JARVIS window, and from them alone', async () => {
    for (const [name, sender] of [['the board window', h.BOARD], ['the JARVIS window', h.JARVIS]] as const) {
      h.reached.length = 0;
      expect(await settle(() => h.handlers.get('voice:typed')!({ sender }, 'tell the stalker agent to run the tests')), name).toEqual({ allowed: true });
      expect(h.reached, name).toEqual(['turn.sentence']);
    }
    for (const [name, sender] of [['the console window', h.CONSOLE], ['a face window', h.FACE]] as const) {
      h.reached.length = 0;
      expect((await settle(() => h.handlers.get('voice:typed')!({ sender }, 'tell the stalker agent to run the tests'))).allowed, name).toBe(false);
      expect(h.reached, name).toEqual([]);
    }
    // And the sentence it becomes is carried out for the board window alone.
    expect(await fromWindow('console:voice', h.BOARD)).toEqual({ allowed: true });
    expect(h.reached).toEqual(['console-window.runConsoleVoice']);
  });
});
