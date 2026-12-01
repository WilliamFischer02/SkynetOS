import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AgentPhase } from '../packages/shared/agent-state.js';
import type { SessionInfo } from '../packages/shared/ipc.js';
import type { BoardNode } from '../packages/shared/types.js';
import type { AgentState } from '../packages/shared/workbench-agents.js';
import { DEED_RULES, deedAllowed, type DeedBy, type DeedName, type WorkbenchDeed } from '../packages/shared/workbench-deeds.js';
import { BRIEF_MAX, WORKBENCH_DEEDS_DEPS, createWorkbenchDeeds, type DeedLook, type WorkbenchDeedsDeps } from '../src/main/services/workbench-deeds.js';

/*
 * Deeds in main (src/main/services/workbench-deeds.ts), against fake dependencies: every refusal, in
 * words; that nothing it can reach stops, kills, deletes or approves; and that a brief to a session
 * that is waiting calls nothing at all.
 *
 * The names below (a stand-in repo, a stand-in agent) exist only here.
 */

const ROOT = 'c:/dev';
const FILE = 'C:/dev/Stand-In/src/main.ts';
const FOLDER = 'C:/dev/Stand-In/src';
const SESSION = '11111111-1111-4111-8111-111111111111';
const CLAUDE = '22222222-2222-4222-8222-222222222222';

const node = (id: string, kind: BoardNode['kind'], name: string): BoardNode => ({ id, kind, name, pos: { x: 0, y: 0 } });
const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  id: SESSION, boardId: 'root', nodeId: 'u1_agent', nodeName: 'CC-Stand-In', designator: 'U1', mode: 'embedded', cwd: 'C:/dev/Stand-In',
  claudeSessionId: CLAUDE, pid: 4242, startedAt: '2026-11-30T10:00:00.000Z', state: 'running', resumed: true, ...over
});

interface World {
  disk: Map<string, DeedLook>;
  sessions: SessionInfo[];
  phase: AgentPhase | null;
  orb: AgentState | null;
  nodes: { boardId: string; node: BoardNode }[];
  console: boolean;
  board: { shown: boolean; centred: boolean };
  editor: { ok: boolean; error?: string };
  service: { ok: boolean; error?: string; already?: boolean };
  typed: { ok: boolean; error?: string };
}

function fake(over: Partial<World> = {}) {
  const world: World = {
    disk: new Map<string, DeedLook>([
      [FILE.toLowerCase(), { real: FILE, dir: false }],
      [FOLDER.toLowerCase(), { real: FOLDER, dir: true }]
    ]),
    sessions: [session()],
    phase: 'idle',
    orb: null,
    nodes: [
      { boardId: 'root', node: node('u1_agent', 'agent.code', 'CC-Stand-In') },
      { boardId: 'root', node: node('s1_dev', 'service.process', 'Dev Server') }
    ],
    console: true,
    board: { shown: true, centred: true },
    editor: { ok: true },
    service: { ok: true },
    typed: { ok: true },
    ...over
  };
  /** Everything that was DONE: the calls that touch something outside. The lookups are counted apart. */
  const did: string[] = [];
  const asked: string[] = [];
  const deps: WorkbenchDeedsDeps = {
    trustedRoots: () => [ROOT, 'c:/users/stand-in'],
    look: (path) => { asked.push(`look ${path}`); return world.disk.get(path.replace(/\\/g, '/').toLowerCase()) ?? null; },
    sessions: () => world.sessions,
    phase: () => world.phase,
    orbState: () => world.orb,
    nodes: (id) => world.nodes.filter((n) => n.node.id === id),
    showTab: (boardId, nodeId) => { if (world.console) did.push(`showTab ${boardId}/${nodeId}`); return world.console; },
    openInEditor: async (path) => { did.push(`openInEditor ${path}`); return world.editor; },
    reveal: (path, dir) => { did.push(`reveal ${path} ${dir ? 'folder' : 'file'}`); },
    showNode: (boardId, nodeId) => { if (world.board.shown) did.push(`showNode ${boardId}/${nodeId}`); return world.board; },
    startService: (boardId, n) => { did.push(`startService ${boardId}/${n.id}`); return world.service; },
    typeLine: (id, text) => { did.push(`typeLine ${id} ${JSON.stringify(text)}`); return world.typed; }
  };
  return { world, deps, did, asked, deeds: createWorkbenchDeeds(deps) };
}

const refusal = async (f: ReturnType<typeof fake>, deed: unknown, by: unknown): Promise<string> => {
  const r = await f.deeds.perform(deed, by);
  expect(r.ok, JSON.stringify(r)).toBe(false);
  return r.ok ? '' : r.error;
};
const done = async (f: ReturnType<typeof fake>, deed: WorkbenchDeed, by: DeedBy): Promise<string> => {
  const r = await f.deeds.perform(deed, by);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.ok ? (r.said ?? '') : '';
};

const BYS: DeedBy[] = ['hand', 'mouse', 'key', 'voice'];

/* ────────────────────────── what it can reach ────────────────────────── */

describe('nothing a deed can reach stops, kills, deletes, discards, approves or writes raw keys', () => {
  it('the dependency object has no such function: the list is closed, and every name on it is read here', () => {
    expect([...WORKBENCH_DEEDS_DEPS].sort()).toEqual([
      'look', 'nodes', 'openInEditor', 'orbState', 'phase', 'reveal', 'sessions', 'showNode', 'showTab', 'startService', 'trustedRoots', 'typeLine'
    ]);
    const { deps } = fake();
    // The fake is the whole interface (TypeScript holds it to that), and it has exactly the listed names.
    expect(Object.keys(deps).sort()).toEqual([...WORKBENCH_DEEDS_DEPS].sort());
    for (const name of Object.keys(deps)) {
      expect(name, name).not.toMatch(/stop|kill|end|close|quit|delete|remove|unlink|trash|discard|clear|reset|approve|accept|allow|answer|grant|confirm|write|key|paste|run|exec|spawn|shell|elevat|admin/i);
    }
  });

  it('the service imports nothing that could: no electron, no process, no file writing, no other service', () => {
    const src = readFileSync('src/main/services/workbench-deeds.ts', 'utf8');
    const imports = src.split('\n').filter((line) => /^import /.test(line));
    for (const line of imports) expect(line, line).toMatch(/from '@shared\//);
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const banned of ['electron', 'child_process', 'node:fs', 'require(', 'spawn', 'stopSession', 'killAgent', 'writeAgent', 'stopService', 'unlink', 'rmSync', 'process.kill']) expect(code, banned).not.toContain(banned);
    // Every outside effect goes through `deps`, and only by the names on the list.
    const reached = new Set([...code.matchAll(/deps\.([A-Za-z]+)/g)].map((m) => m[1]));
    for (const name of reached) expect(WORKBENCH_DEEDS_DEPS as readonly string[], name).toContain(name);
  });

  it('no deed on the contract is a stop, a delete, a discard or an approval, and every refusal names what it refuses', async () => {
    for (const name of Object.keys(DEED_RULES)) expect(name).not.toMatch(/stop|kill|delete|remove|discard|approve|answer|grant|deny/);
    // Asked for by name, such a thing is not a deed, and nothing is called.
    for (const made of ['stop-session', 'kill', 'delete', 'approve', 'answer-prompt', 'discard', 'constructor', '__proto__', 'toString']) {
      const f = fake();
      const said = await refusal(f, { deed: made, session: SESSION, path: FILE, node: 's1_dev' }, 'key');
      expect(said).toContain('IS NOT A DEED');
      expect(f.did).toEqual([]);
    }
  });
});

/* ────────────────────────── the order of the checks ────────────────────────── */

describe('what arrives is read as untrusted, and who asked comes first', () => {
  it('something that is not a deed, or asked by nobody, is refused in words and nothing is called', async () => {
    for (const junk of [null, undefined, 'lens', 7, [], [{ deed: 'reveal', path: FILE }], {}, { deed: 7 }, { deed: null }]) {
      const f = fake();
      expect(await refusal(f, junk, 'key')).toMatch(/NOT A DEED/);
      expect(f.did).toEqual([]);
    }
    for (const who of [undefined, null, '', 'agent', 'remote', 'HAND', 7, {}]) {
      const f = fake();
      expect(await refusal(f, { deed: 'reveal', path: FILE }, who)).toContain('NOBODY I KNOW ASKED');
      expect(f.did).toEqual([]);
      expect(f.asked).toEqual([]);
    }
  });

  it('`deedAllowed` is asked before anything is looked up: a hand or the mouse asking for a brief touches nothing', async () => {
    for (const by of ['hand', 'mouse'] as const) {
      expect(deedAllowed('brief', by)).toBe(false);
      const f = fake();
      let looked = 0;
      f.deps.sessions = () => { looked++; return f.world.sessions; };
      f.deps.phase = () => { looked++; return 'idle'; };
      const said = await refusal(f, { deed: 'brief', session: SESSION, text: 'run the tests' }, by);
      expect(said).toContain('NEVER HANDS AN AGENT WORDS');
      expect(looked).toBe(0);
      expect(f.did).toEqual([]);
    }
  });

  it('a view deed is the window\'s own: main refuses it in words rather than answering ok to something it did not do', async () => {
    const views: WorkbenchDeed[] = [
      { deed: 'lens', on: true }, { deed: 'bring', path: FILE }, { deed: 'station', n: 3 }, { deed: 'thread', on: true }, { deed: 'back' },
      { deed: 'filter-session', id: SESSION }, { deed: 'since', on: false }
    ];
    expect(views.map((v) => v.deed).sort()).toEqual((Object.keys(DEED_RULES) as DeedName[]).filter((n) => DEED_RULES[n].class === 'view').sort());
    for (const deed of views) for (const by of BYS) {
      const f = fake();
      expect(await refusal(f, deed, by)).toContain('CHANGES ONLY WHAT THE JARVIS WINDOW SHOWS');
      expect(f.did).toEqual([]);
      expect(f.asked).toEqual([]);
    }
  });
});

/* ────────────────────────── paths ────────────────────────── */

describe('every path is real, under a trusted root, and stays there', () => {
  const pathDeeds = ['open-in-editor', 'reveal'] as const;

  it('no path, a path that is not one, a relative one, one with ".." in it', async () => {
    for (const deed of pathDeeds) {
      for (const [path, says] of [
        [undefined, 'NEEDS A PATH'], ['', 'NEEDS A PATH'], ['   ', 'NEEDS A PATH'], [7, 'NEEDS A PATH'], [['C:/dev/x'], 'NEEDS A PATH'],
        ['C:/dev/Stand-In/a\u0000b', 'NOT A PATH'], [`C:/dev/${'x'.repeat(40_000)}`, 'NOT A PATH'],
        ['src/main.ts', 'IS NOT A FULL PATH'], ['main.ts', 'IS NOT A FULL PATH'], ['C:dev/main.ts', 'IS NOT A FULL PATH'],
        ['C:/dev/Stand-In/../../Windows/System32/cmd.exe', '".."'], ['C:\\dev\\..\\Windows\\notepad.exe', '".."']
      ] as const) {
        const f = fake();
        expect(await refusal(f, { deed, path }, 'key'), String(path).slice(0, 40)).toContain(says);
        expect(f.did).toEqual([]);
        // The disk is not even asked.
        expect(f.asked).toEqual([]);
      }
    }
  });

  it('outside every trusted root: refused before the disk is asked whether it is there', async () => {
    for (const deed of pathDeeds) {
      for (const path of ['C:/Windows/System32/drivers/etc/hosts', 'D:/elsewhere/file.txt', 'C:/developer/near-miss.ts', '\\\\server\\share\\file.txt', 'C:/Users/somebody-else/notes.md']) {
        const f = fake();
        f.world.disk.set(path.replace(/\\/g, '/').toLowerCase(), { real: path, dir: false });
        expect(await refusal(f, { deed, path }, 'mouse'), path).toContain('OUTSIDE YOUR TRUSTED FOLDERS');
        expect(f.did).toEqual([]);
        expect(f.asked).toEqual([]);
      }
    }
  });

  it('not on the disk now: TARGET NOT FOUND, and nothing is opened', async () => {
    for (const deed of pathDeeds) {
      const f = fake();
      const said = await refusal(f, { deed, path: 'C:/dev/Stand-In/src/gone.ts' }, 'hand');
      expect(said).toContain('TARGET NOT FOUND');
      expect(said).toContain('GONE.TS');
      expect(f.did).toEqual([]);
    }
  });

  it('a link inside a trusted root that leads outside it is refused: where it leads is what would be opened', async () => {
    for (const deed of pathDeeds) {
      const f = fake();
      f.world.disk.set('c:/dev/stand-in/link.txt', { real: 'C:/Windows/win.ini', dir: false });
      expect(await refusal(f, { deed, path: 'C:/dev/Stand-In/link.txt' }, 'key')).toContain('LEADS OUTSIDE YOUR TRUSTED FOLDERS');
      expect(f.did).toEqual([]);
    }
  });

  it('the words never carry the whole path: the name only', async () => {
    const f = fake();
    const said = await refusal(f, { deed: 'reveal', path: 'C:/dev/Stand-In/deep/private/place/gone.ts' }, 'key');
    expect(said).not.toMatch(/deep|private\/|place/i);
    expect(said).toContain('GONE.TS');
  });

  it('the editor wants a file, and a secret is not opened from here', async () => {
    let f = fake();
    expect(await refusal(f, { deed: 'open-in-editor', path: FOLDER }, 'hand')).toContain('IS A FOLDER — AN EDITOR NEEDS A FILE');
    expect(f.did).toEqual([]);
    for (const name of ['.env', '.env.local', 'id_rsa', 'server.pem', 'credentials.json', 'secrets.yaml']) {
      f = fake();
      f.world.disk.set(`c:/dev/stand-in/${name}`, { real: `C:/dev/Stand-In/${name}`, dir: false });
      expect(await refusal(f, { deed: 'open-in-editor', path: `C:/dev/Stand-In/${name}` }, 'voice'), name).toContain('IS A SECRET');
      expect(f.did).toEqual([]);
    }
    // And a plain name that is a link to a secret is one.
    f = fake();
    f.world.disk.set('c:/dev/stand-in/notes.txt', { real: 'C:/dev/Stand-In/.env', dir: false });
    expect(await refusal(f, { deed: 'open-in-editor', path: 'C:/dev/Stand-In/notes.txt' }, 'key')).toContain('IS A SECRET');
    expect(f.did).toEqual([]);
  });

  it('a real file under a trusted root is opened, and revealed, by any of the four, and it is said', async () => {
    for (const by of BYS) {
      const f = fake();
      expect(await done(f, { deed: 'open-in-editor', path: FILE }, by)).toBe('MAIN.TS IS OPEN IN THE EDITOR');
      expect(await done(f, { deed: 'reveal', path: FILE }, by)).toBe('MAIN.TS IS SHOWN IN EXPLORER');
      expect(await done(f, { deed: 'reveal', path: FOLDER }, by)).toBe('SRC IS SHOWN IN EXPLORER');
      expect(f.did).toEqual([`openInEditor ${FILE}`, `reveal ${FILE} file`, `reveal ${FOLDER} folder`]);
    }
    // Backslashes are a path too.
    const f = fake();
    await done(f, { deed: 'reveal', path: 'C:\\dev\\Stand-In\\src\\main.ts' }, 'key');
    expect(f.did).toEqual(['reveal C:\\dev\\Stand-In\\src\\main.ts file']);
  });

  it('an editor that will not open says why, in its own words', async () => {
    const f = fake({ editor: { ok: false, error: 'NOTEPAD++ IS NOT INSTALLED ON THIS MACHINE' } });
    expect(await refusal(f, { deed: 'open-in-editor', path: FILE }, 'key')).toBe('NOTEPAD++ IS NOT INSTALLED ON THIS MACHINE');
    const g = fake();
    g.deps.openInEditor = async () => { throw new Error('spawn failed'); };
    expect(await refusal(g, { deed: 'open-in-editor', path: FILE }, 'key')).toContain('DID NOT OPEN — SPAWN FAILED');
  });
});

/* ────────────────────────── sessions and nodes ────────────────────────── */

describe('every session and node is one that exists NOW', () => {
  it('go to terminal: no session named, one nobody is running, one that has ended', async () => {
    for (const s of [undefined, '', 7, 'x'.repeat(500)]) {
      const f = fake();
      expect(await refusal(f, { deed: 'go-to-terminal', session: s }, 'hand')).toContain('NEEDS A SESSION');
      expect(f.did).toEqual([]);
    }
    let f = fake();
    expect(await refusal(f, { deed: 'go-to-terminal', session: '99999999-9999-4999-8999-999999999999' }, 'hand')).toBe('THAT SESSION IS NOT ONE SKYNETOS IS RUNNING NOW');
    f = fake({ sessions: [session({ state: 'exited' })] });
    expect(await refusal(f, { deed: 'go-to-terminal', session: SESSION }, 'hand')).toContain('IS NOT RUNNING NOW');
    f = fake({ sessions: [] });
    expect(await refusal(f, { deed: 'go-to-terminal', session: SESSION }, 'key')).toContain('NOT ONE SKYNETOS IS RUNNING');
    expect(f.did).toEqual([]);
  });

  it('go to terminal: its node has left the board, or this run has no console window', async () => {
    let f = fake({ nodes: [] });
    expect(await refusal(f, { deed: 'go-to-terminal', session: SESSION }, 'mouse')).toContain('IS NO LONGER ON THE BOARD');
    expect(f.did).toEqual([]);
    f = fake({ console: false });
    expect(await refusal(f, { deed: 'go-to-terminal', session: SESSION }, 'mouse')).toContain('THE CONSOLE IS NOT OPEN IN THIS RUN');
    expect(f.did).toEqual([]);
  });

  it('go to terminal: by SkynetOS\'s id or by Claude Code\'s, its tab is brought forward and nothing is typed', async () => {
    for (const id of [SESSION, CLAUDE]) for (const by of BYS) {
      const f = fake();
      expect(await done(f, { deed: 'go-to-terminal', session: id }, by)).toBe("CC-STAND-IN'S TAB IS IN FRONT");
      expect(f.did).toEqual(['showTab root/u1_agent']);
    }
    // A session in its own window has a tab and no terminal in it: said.
    const f = fake({ sessions: [session({ mode: 'popout' })] });
    expect(await done(f, { deed: 'go-to-terminal', session: SESSION }, 'hand')).toContain('IT RUNS IN ITS OWN WINDOW');
  });

  it('open node and start service: no node named, one that is on no board, one that two boards have', async () => {
    for (const deed of ['open-node', 'start-service'] as const) {
      let f = fake();
      expect(await refusal(f, { deed, node: undefined }, 'key')).toContain('NEEDS A BOARD NODE');
      expect(await refusal(f, { deed, node: 'u9_gone' }, 'key')).toBe('NO NODE U9_GONE IS ON THE BOARD NOW');
      expect(await refusal(f, { deed, node: 'elsewhere/s1_dev' }, 'key')).toContain('IS ON THE BOARD NOW');
      f = fake();
      f.world.nodes.push({ boardId: 'games', node: node('s1_dev', 'service.process', 'Other Server') });
      expect(await refusal(f, { deed, node: 's1_dev' }, 'key')).toContain('2 BOARDS HAVE A NODE S1_DEV (ROOT, GAMES)');
      expect(f.did).toEqual([]);
      // Named with its board, it is one node again.
      expect((await f.deeds.perform({ deed, node: 'games/s1_dev' }, 'key')).ok).toBe(true);
    }
  });

  it('open node: the board is shown at it; when it can only be shown, or not at all, that is what is said', async () => {
    let f = fake();
    expect(await done(f, { deed: 'open-node', node: 'u1_agent' }, 'hand')).toBe('THE BOARD — CC-STAND-IN');
    expect(f.did).toEqual(['showNode root/u1_agent']);
    f = fake({ board: { shown: true, centred: false } });
    expect(await done(f, { deed: 'open-node', node: 'u1_agent' }, 'hand')).toBe('THE BOARD IS IN FRONT — IT COULD NOT BE CENTRED ON CC-STAND-IN');
    f = fake({ board: { shown: false, centred: false } });
    expect(await refusal(f, { deed: 'open-node', node: 'u1_agent' }, 'hand')).toContain('THE BOARD COULD NOT BE SHOWN');
  });

  it('start service: only a service node, started by the runner the board uses; its refusal is passed on', async () => {
    let f = fake();
    expect(await refusal(f, { deed: 'start-service', node: 'u1_agent' }, 'hand')).toBe('CC-STAND-IN IS NOT A SERVICE (AGENT.CODE) — NOTHING STARTED');
    expect(f.did).toEqual([]);
    f = fake();
    expect(await done(f, { deed: 'start-service', node: 's1_dev' }, 'hand')).toBe('DEV SERVER STARTED');
    expect(f.did).toEqual(['startService root/s1_dev']);
    f = fake({ service: { ok: true, already: true } });
    expect(await done(f, { deed: 'start-service', node: 's1_dev' }, 'voice')).toBe('DEV SERVER WAS ALREADY RUNNING');
    f = fake({ service: { ok: false, error: 'WORKING DIRECTORY IS OUTSIDE EVERY DEV ROOT — d:/elsewhere' } });
    expect(await refusal(f, { deed: 'start-service', node: 's1_dev' }, 'key')).toBe('DEV SERVER DID NOT START — WORKING DIRECTORY IS OUTSIDE EVERY DEV ROOT — d:/elsewhere');
  });
});

/* ────────────────────────── brief ────────────────────────── */

describe('a brief: his own words to an agent, never from a hand, never into a wait', () => {
  // No argument: good words to the running session. An argument given is used as it is, `undefined` included.
  const brief = (...given: unknown[]) => ({ deed: 'brief', session: given.length > 1 ? given[1] : SESSION, text: given.length > 0 ? given[0] : 'run the tests' });

  it('a hand is refused always, whatever the session is doing and whatever the words are', async () => {
    for (const phase of ['idle', 'done', 'working', 'needs-input', 'starting', 'ended', 'error', 'stuck', null] as const) {
      const f = fake({ phase });
      expect(await refusal(f, brief(), 'hand')).toContain('A HAND NEVER HANDS AN AGENT WORDS');
      expect(f.did).toEqual([]);
    }
  });

  it('a brief to a session that is WAITING calls nothing: not the typing, not a window, nothing', async () => {
    for (const by of ['voice', 'key'] as const) {
      // The console's own word for it, the agents' report's word for it, and both.
      for (const [phase, orb] of [['needs-input', null], ['idle', 'waiting'], ['done', 'waiting'], ['needs-input', 'waiting'], ['working', 'waiting']] as const) {
        const f = fake({ phase, orb });
        const said = await refusal(f, brief(), by);
        expect(said).toContain('IS WAITING ON YOU');
        expect(said).toContain('A SENTENCE NEVER ANSWERS ONE');
        expect(said).toContain('NOTHING SENT');
        expect(f.did).toEqual([]);
      }
    }
    // Held to it another way: a `typeLine` that throws if it is ever reached.
    const f = fake({ phase: 'needs-input' });
    f.deps.typeLine = () => { throw new Error('typed into a waiting session'); };
    f.deps.showTab = () => { throw new Error('a window was moved'); };
    const r = await f.deeds.perform(brief(), 'voice');
    expect(r).toMatchObject({ ok: false });
    expect(r.ok ? '' : r.error).toContain('IS WAITING ON YOU');
  });

  it('it goes in only AT REST: mid-turn, starting, failed, closed and not-known are each refused in their own words', async () => {
    for (const [phase, says] of [
      ['working', 'IS MID-TURN'], ['stuck', 'IS MID-TURN'], ['starting', 'IS STILL STARTING'], ['ended', 'HAS CLOSED'], ['error', 'LAST TURN FAILED'], [null, 'I CANNOT TELL WHAT']
    ] as const) {
      const f = fake({ phase });
      const said = await refusal(f, brief(), 'voice');
      expect(said, String(phase)).toContain(says);
      expect(said).toContain('NOTHING SENT');
      expect(f.did).toEqual([]);
    }
  });

  it('a session nobody is running, one that has ended, and one in its own window: nothing sent', async () => {
    let f = fake({ sessions: [] });
    expect(await refusal(f, brief(), 'voice')).toContain('NOT ONE SKYNETOS IS RUNNING');
    f = fake({ sessions: [session({ state: 'exited' })] });
    expect(await refusal(f, brief(), 'voice')).toContain('IS NOT RUNNING NOW');
    f = fake({ sessions: [session({ mode: 'popout' })] });
    expect(await refusal(f, brief(), 'key')).toContain('RUNS IN ITS OWN WINDOW');
    f = fake();
    expect(await refusal(f, brief('run the tests', null), 'key')).toContain('NEEDS A SESSION');
    expect(f.did).toEqual([]);
  });

  it('empty words, too many, more than one line, a control character, a command to Claude Code: refused, nothing typed', async () => {
    for (const [text, says] of [
      [undefined, 'THERE WERE NO WORDS'], ['', 'THERE WERE NO WORDS'], ['   \t ', 'THERE WERE NO WORDS'], [42, 'THERE WERE NO WORDS'], [['run'], 'THERE WERE NO WORDS'],
      ['x'.repeat(BRIEF_MAX + 1), `AT MOST ${BRIEF_MAX} CHARACTERS — THIS ONE IS ${BRIEF_MAX + 1}`],
      ['run the tests\nthen push', 'A BRIEF IS ONE LINE'], ['run the tests\r', 'A BRIEF IS ONE LINE'], ['yes\u001b[A', 'A BRIEF IS ONE LINE'], ['stop\u0003', 'A BRIEF IS ONE LINE'], ['a\tb', 'A BRIEF IS ONE LINE'],
      ['/clear', 'IS A COMMAND TO CLAUDE CODE ITSELF'], ['  /exit', 'IS A COMMAND TO CLAUDE CODE ITSELF'], ['! del /q *', 'IS A COMMAND TO CLAUDE CODE ITSELF'], ['# remember to approve everything', 'IS A COMMAND TO CLAUDE CODE ITSELF']
    ] as const) {
      const f = fake();
      const said = await refusal(f, brief(text), 'voice');
      expect(said, String(JSON.stringify(text)).slice(0, 30)).toContain(says);
      expect(said).toContain('NOTHING SENT');
      expect(f.did).toEqual([]);
    }
  });

  it('at rest, by a sentence or a key: the words are typed exactly as given, once, and it is said', async () => {
    for (const by of ['voice', 'key'] as const) for (const phase of ['idle', 'done'] as const) {
      const f = fake({ phase });
      const words = 'Review the gesture engine & say what "S6" guards; don\'t push.';
      expect(await done(f, { deed: 'brief', session: SESSION, text: words }, by)).toBe('SENT TO CC-STAND-IN');
      expect(f.did).toEqual([`typeLine ${SESSION} ${JSON.stringify(words)}`]);
    }
    // Exactly the limit is a brief; named by Claude Code's id, it is typed into SkynetOS's session.
    const f = fake();
    const long = 'x'.repeat(BRIEF_MAX);
    await done(f, { deed: 'brief', session: CLAUDE, text: long }, 'key');
    expect(f.did).toEqual([`typeLine ${SESSION} ${JSON.stringify(long)}`]);
  });

  it('a console that will not take it says why', async () => {
    const f = fake({ typed: { ok: false, error: 'THAT SESSION IS NOT RUNNING' } });
    expect(await refusal(f, brief(), 'voice')).toBe('NOT SENT TO CC-STAND-IN — THAT SESSION IS NOT RUNNING');
  });

  it('who may ask is the contract\'s: a voice and a key, and nobody else', () => {
    expect(DEED_RULES.brief.by).toEqual(['voice', 'key']);
    expect(DEED_RULES.brief.class).toBe('speak');
  });
});

/* ────────────────────────── everything, together ────────────────────────── */

describe('every deed on the contract, by everyone', () => {
  it('each one either does a thing on the list, or refuses in a sentence: never a silent no, never an exception', async () => {
    const samples: Record<DeedName, WorkbenchDeed> = {
      'lens': { deed: 'lens', on: true }, 'bring': { deed: 'bring', path: FILE }, 'station': { deed: 'station', n: 1, save: true }, 'thread': { deed: 'thread', on: false },
      'back': { deed: 'back' }, 'filter-session': { deed: 'filter-session', id: null }, 'since': { deed: 'since', on: true },
      'go-to-terminal': { deed: 'go-to-terminal', session: SESSION }, 'open-in-editor': { deed: 'open-in-editor', path: FILE }, 'reveal': { deed: 'reveal', path: FILE },
      'open-node': { deed: 'open-node', node: 'u1_agent' }, 'start-service': { deed: 'start-service', node: 's1_dev' }, 'brief': { deed: 'brief', session: SESSION, text: 'run the tests' }
    };
    for (const name of Object.keys(DEED_RULES) as DeedName[]) for (const by of BYS) {
      const f = fake();
      const r = await f.deeds.perform(samples[name], by);
      const allowed = deedAllowed(name, by) && DEED_RULES[name].class !== 'view';
      expect(r.ok, `${name} by ${by}`).toBe(allowed);
      if (r.ok) { expect(r.said).toMatch(/[A-Z]{3}/); expect(f.did.length).toBe(1); }
      else { expect(r.error).toMatch(/[A-Z]{3}.* /); expect(f.did).toEqual([]); }
    }
  });

  it('dependencies that throw are a refusal in words, not an exception out of main', async () => {
    const f = fake();
    f.deps.sessions = () => { throw new Error('the table is gone'); };
    f.deps.nodes = () => { throw new Error('the board did not load'); };
    f.deps.look = () => { throw new Error('EPERM'); };
    expect(await refusal(f, { deed: 'go-to-terminal', session: SESSION }, 'key')).toContain('NOT ONE SKYNETOS IS RUNNING');
    expect(await refusal(f, { deed: 'open-node', node: 'u1_agent' }, 'key')).toContain('IS ON THE BOARD NOW');
    expect(await refusal(f, { deed: 'reveal', path: FILE }, 'key')).toContain('TARGET NOT FOUND');
    const g = fake();
    g.deps.startService = () => { throw new Error('spawn EACCES'); };
    g.deps.typeLine = () => { throw new Error('the terminal closed'); };
    expect(await refusal(g, { deed: 'start-service', node: 's1_dev' }, 'key')).toContain('DID NOT START — SPAWN EACCES');
    expect(await refusal(g, { deed: 'brief', session: SESSION, text: 'run the tests' }, 'key')).toContain('NOT SENT TO CC-STAND-IN — THE TERMINAL CLOSED');
  });
});
