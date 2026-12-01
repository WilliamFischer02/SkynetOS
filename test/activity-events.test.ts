import { describe, expect, it } from 'vitest';
import {
  MAX_FOCUS_MS,
  MIN_FOCUS_MS,
  QUEUE_CAP,
  bashAccess,
  emptySchedulerState,
  eventsFromMessage,
  isShellTool,
  mcpFileWrites,
  offerAccesses,
  schedulePriority,
  tickScheduler,
  type ActivityAccess
} from '../packages/shared/activity-events.js';

/**
 * The centre of the globe is contested. These tests pin the rules William asked for: importance
 * decides, a focus is held long enough to read, and a fast burst is thinned rather than shown.
 */

const line = (tools: { name: string; input: Record<string, unknown> }[], cwd = 'C:\\dev\\SkynetOS') => ({
  type: 'assistant',
  cwd,
  sessionId: 'abcdef12-0000',
  timestamp: '2026-09-26T20:00:00.000Z',
  message: { content: tools.map((t) => ({ type: 'tool_use', id: 'x', ...t })) }
});

const access = (path: string, action: ActivityAccess['action'], at = 0, kind: ActivityAccess['kind'] = 'code'): ActivityAccess =>
  ({ path, action, at, session: 's', kind });

describe('eventsFromMessage', () => {
  it('maps the file tools to their actions and resolves relative paths against the cwd', () => {
    const events = eventsFromMessage(line([
      { name: 'Read', input: { file_path: 'C:\\dev\\SkynetOS\\handoff.md' } },
      { name: 'Edit', input: { file_path: 'src/main/ipc.ts', old_string: 'a', new_string: 'b' } },
      { name: 'Write', input: { file_path: 'C:/dev/SkynetOS/new.ts', content: '' } },
      { name: 'NotebookEdit', input: { notebook_path: 'C:/dev/n.ipynb' } },
      { name: 'Grep', input: { pattern: 'x', path: 'C:/dev/SkynetOS/src' } },
      { name: 'Glob', input: { pattern: '**/*.ts' } },
      { name: 'ToolSearch', input: { query: 'x' } }
    ]));
    expect(events.map((e) => [e.path, e.action, e.kind])).toEqual([
      ['c:/dev/skynetos/handoff.md', 'read', 'doc'],
      ['c:/dev/skynetos/src/main/ipc.ts', 'edit', 'code'],
      ['c:/dev/skynetos/new.ts', 'write', 'code'],
      ['c:/dev/n.ipynb', 'edit', 'other'],
      ['c:/dev/skynetos/src', 'search', 'folder'],
      ['c:/dev/skynetos', 'search', 'folder']
    ]);
    expect(events[0]!.session).toBe('abcdef12-0000');
    expect(events[0]!.at).toBe(Date.parse('2026-09-26T20:00:00.000Z'));
  });

  it('ignores lines that are not assistant tool calls', () => {
    expect(eventsFromMessage({ type: 'user', message: { content: 'hello' } })).toEqual([]);
    expect(eventsFromMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'C:/dev/x.ts' }] } })).toEqual([]);
  });
});

/*
 * RESTATED 2026-11-30 (review 3, F5). These four asserted that any word after `cd`, `ls` or `sed` IS a
 * path. That was the defect: a quoted `sed` expression holding an API key, and a sentence in quotes
 * after `cat`, were taken for paths and shown on the globe. A word of a command is a path only when
 * whoever holds the disk says so (`admit`); with nobody to ask, no word is one.
 */
describe('bashAccess', () => {
  const yes = (): boolean => true;
  it('follows a cd, when the disk knows the folder', () => {
    // Git Bash spells a drive `/c/dev`: it is offered, and shown, as the path the disk knows.
    expect(bashAccess('cd /c/dev/TheStalker && ./gradlew build', 'C:/dev', yes)).toEqual({ path: 'c:/dev/thestalker', action: 'run', directory: true });
    expect(bashAccess('cd "C:\\dev\\My Mod" ; ls', 'C:/dev', yes)).toEqual({ path: 'c:/dev/my mod', action: 'run', directory: true });
  });
  it('sees a program being run', () => {
    expect(bashAccess('C:/Tools/build.exe --all', 'C:/dev', yes)).toEqual({ path: 'c:/tools/build.exe', action: 'run', directory: false });
  });
  it('sees a listing and a look', () => {
    expect(bashAccess('ls -la src/main', 'C:/dev/SkynetOS', yes)).toEqual({ path: 'c:/dev/skynetos/src/main', action: 'browse', directory: true });
    expect(bashAccess('sed -n 1,40p src/main/ipc.ts', 'C:/dev/SkynetOS', yes)).toEqual({ path: 'c:/dev/skynetos/src/main/ipc.ts', action: 'read', directory: false });
  });
  it('falls back to running in the cwd, and to nothing without one', () => {
    expect(bashAccess('npm run verify', 'C:/dev/SkynetOS')).toEqual({ path: 'c:/dev/skynetos', action: 'run', directory: true });
    expect(bashAccess('npm run verify')).toBeNull();
  });

  it('NOTHING a command line contained becomes a place unless the disk says so: with nobody to ask, every word is dropped', () => {
    const ran = { path: 'c:/dev/skynetos', action: 'run', directory: true };
    for (const command of [
      'cd /c/dev/TheStalker && ./gradlew build', 'C:/Tools/build.exe --all', 'sed -n 1,40p src/main/ipc.ts', 'cat "the launch code is 0000" notes.txt',
      "sed -i 's/API_KEY=.*/API_KEY=sk-live-51Habc123/' .env", 'type D:\\Private\\medical\\results-2026.pdf'
    ]) {
      expect(bashAccess(command, 'C:/dev/SkynetOS'), command).toEqual(ran);
      expect(bashAccess(command, 'C:/dev/SkynetOS', () => false), command).toEqual(ran);
      // And without a working folder there is nothing at all to show.
      expect(bashAccess(command), command).toBeNull();
    }
    // A listing with no word after it is of the working folder: the transcript's own field, not the command's text.
    expect(bashAccess('ls', 'C:/dev/SkynetOS')).toEqual({ path: 'c:/dev/skynetos', action: 'browse', directory: true });
  });

  it('every word it lifts is OFFERED to the disk, and only what the disk confirms is taken', () => {
    const asked: string[] = [];
    const only = (ok: string) => (path: string): boolean => { asked.push(path); return path === ok; };
    // The quoted expression is the first word after `sed`: it is asked about, refused, and the command only "ran".
    expect(bashAccess("sed -i 's/API_KEY=.*/API_KEY=sk-live-51Habc123/' .env", 'C:/dev/A', only('c:/dev/a/.env'))).toEqual({ path: 'c:/dev/a', action: 'run', directory: true });
    expect(asked).toEqual(['c:/dev/a/s/api_key=.*/api_key=sk-live-51habc123']);
    // An admit that throws is a no.
    expect(bashAccess('cat src/a.ts', 'C:/dev/A', () => { throw new Error('disk'); })).toEqual({ path: 'c:/dev/a', action: 'run', directory: true });
  });
});

describe('eventsFromMessage: shell text, a background command, and an outside server\'s file tools', () => {
  it('asks `admit` about a shell command\'s words and about nothing else: a file tool\'s path is the tool\'s own parameter', () => {
    const asked: string[] = [];
    const events = eventsFromMessage(line([
      { name: 'Read', input: { file_path: 'D:\\Private\\medical\\results-2026.pdf' } },
      { name: 'Bash', input: { command: 'cat "the launch code is 0000" notes.txt' } },
      { name: 'PowerShell', input: { command: 'Get-Content C:\\dev\\SkynetOS\\handoff.md' } }
    ]), undefined, undefined, undefined, { admit: (path) => { asked.push(path); return path.endsWith('/handoff.md'); } });
    expect(asked).toEqual(['c:/dev/skynetos/the launch code is 0000', 'c:/dev/skynetos/handoff.md']);
    expect(events.map((e) => [e.path, e.action])).toEqual([
      // Whoever SHOWS this one tests it where it is shown (services/path-admit.ts): it is a real tool parameter, not shell text.
      ['d:/private/medical/results-2026.pdf', 'read'],
      ['c:/dev/skynetos', 'run'],
      ['c:/dev/skynetos/handoff.md', 'read']
    ]);
    expect(JSON.stringify(events)).not.toMatch(/launch code/);
  });

  it('marks a shell command sent to the background, and nothing else', () => {
    const [bg, fg, read] = eventsFromMessage(line([
      { name: 'Bash', input: { command: 'npm install', run_in_background: true } },
      { name: 'Bash', input: { command: 'npm test' } },
      { name: 'Read', input: { file_path: 'C:/dev/SkynetOS/a.ts', run_in_background: true } }
    ]));
    expect(bg).toMatchObject({ action: 'run', background: true });
    expect('background' in fg!).toBe(false);
    expect('background' in read!).toBe(false);
    expect(isShellTool('Bash') && isShellTool('PowerShell')).toBe(true);
    expect(isShellTool('Read') || isShellTool('mcp__x__run')).toBe(false);
  });

  it('reads a file-writing tool of an outside server as an agent\'s write, only where its name and its input make the path plain', () => {
    const write = (name: string, input: Record<string, unknown>) => eventsFromMessage(line([{ name, input }])).map((e) => [e.path, e.action]);
    expect(write('mcp__plugin_desktop-commander_desktop-commander__write_file', { path: 'C:\\dev\\A\\src\\app.ts', content: 'x' })).toEqual([['c:/dev/a/src/app.ts', 'write']]);
    expect(write('mcp__plugin_desktop-commander_desktop-commander__edit_block', { file_path: 'C:/dev/A/src/app.ts', old_string: 'a', new_string: 'b' })).toEqual([['c:/dev/a/src/app.ts', 'edit']]);
    expect(write('mcp__filesystem__move_file', { source: 'C:/dev/A/a.ts', destination: 'C:/dev/A/b.ts' })).toEqual([['c:/dev/a/b.ts', 'write'], ['c:/dev/a/a.ts', 'write']]);
    expect(mcpFileWrites('mcp__fs__create_directory', { path: 'C:/dev/A/new' })).toEqual([{ path: 'c:/dev/a/new', action: 'write' }]);
    // Not plain: a relative path (relative to what is the server's affair), no path at all, a tool that only reads, and a tool that is not an outside server's.
    expect(write('mcp__fs__write_file', { path: 'src/app.ts', content: 'x' })).toEqual([]);
    expect(write('mcp__notes__create_note', { title: 'x', body: 'C:/dev/A/a.ts' })).toEqual([]);
    expect(write('mcp__fs__read_file', { path: 'C:/dev/A/a.ts' })).toEqual([]);
    expect(write('mcp__fs__get_file_info', { path: 'C:/dev/A/a.ts' })).toEqual([]);
    expect(write('mcp__fs__list_directory', { path: 'C:/dev/A' })).toEqual([]);
    expect(write('write_file', { path: 'C:/dev/A/a.ts' })).toEqual([]);
    expect(mcpFileWrites('mcp__fs__write_file', { path: 'C:/dev/A/a\u0000b.ts' })).toEqual([]);
  });
});

describe('the scheduler', () => {
  it('thins a burst of forty reads to at most four focuses and counts the drops', () => {
    const reads = Array.from({ length: 40 }, (_, i) => access(`c:/dev/f${i}.ts`, 'read', i));
    let state = emptySchedulerState();
    const shown = new Set<string>();
    let r = schedulePriority(state, reads, 0);
    state = r.state;
    if (r.focus) shown.add(r.focus.path);
    let now = 0;
    for (let step = 0; step < 40; step++) {
      now += MIN_FOCUS_MS;
      const t = tickScheduler(state, now);
      state = t.state;
      if (state.focus) shown.add(state.focus.access.path);
    }
    expect(shown.size).toBeLessThanOrEqual(1 + QUEUE_CAP);
    expect(state.dropped).toBe(40 - 1 - QUEUE_CAP);
  });

  it('lets a write pre-empt a read at once', () => {
    let { state } = offerAccesses(emptySchedulerState(), [access('c:/dev/a.ts', 'read')], 0);
    const r = offerAccesses(state, [access('c:/dev/b.ts', 'write', 10)], 10);
    state = r.state;
    expect(r.changed).toBe(true);
    expect(state.focus?.access.path).toBe('c:/dev/b.ts');
    expect(state.focus?.since).toBe(10);
  });

  it('does not let a read pre-empt a write; it queues', () => {
    let { state } = offerAccesses(emptySchedulerState(), [access('c:/dev/a.ts', 'write')], 0);
    const r = offerAccesses(state, [access('c:/dev/b.ts', 'read', 10)], 10);
    state = r.state;
    expect(r.changed).toBe(false);
    expect(state.focus?.access.path).toBe('c:/dev/a.ts');
    expect(state.queue.map((q) => q.access.path)).toEqual(['c:/dev/b.ts']);
  });

  it('holds a focus for the minimum time before the queue advances, and empties it after the maximum', () => {
    let { state } = offerAccesses(emptySchedulerState(), [access('c:/dev/a.ts', 'read'), access('c:/dev/b.ts', 'read', 1)], 0);
    expect(tickScheduler(state, MIN_FOCUS_MS - 1).changed).toBe(false);
    const advanced = tickScheduler(state, MIN_FOCUS_MS);
    expect(advanced.changed).toBe(true);
    expect(advanced.state.focus?.access.path).toBe('c:/dev/b.ts');
    state = advanced.state;
    expect(tickScheduler(state, MIN_FOCUS_MS + MAX_FOCUS_MS - 1).changed).toBe(false);
    const emptied = tickScheduler(state, MIN_FOCUS_MS + MAX_FOCUS_MS);
    expect(emptied.changed).toBe(true);
    expect(emptied.state.focus).toBeNull();
  });

  it('refreshes the focus in place when the same path is touched again', () => {
    let { state } = offerAccesses(emptySchedulerState(), [access('c:/dev/a.ts', 'read')], 0);
    const r = offerAccesses(state, [access('c:/dev/a.ts', 'edit', 5)], 5);
    state = r.state;
    expect(state.focus?.access.action).toBe('edit');
    expect(state.focus?.since).toBe(0);
    expect(state.queue).toEqual([]);
  });
});
