/**
 * The reader of past transcripts (src/main/services/transcript-reader.ts): what a session did between
 * two times, and NOTHING of what it said.
 *
 * The transcripts here are written by hand in Claude Code's own format (one compact JSON object a
 * line, the keys this machine's real files have), into a temporary folder. Every place a real
 * transcript holds words (a prompt, the text of a write, a tool's output, a command line, the
 * model's thinking) holds a marked string instead, so the tests can prove none of it comes out.
 * The names are placeholders; that is allowed here and nowhere else.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { eventsFromMessage } from '@shared/activity-events.js';
import {
  listTranscripts, nodeTranscriptFs, readTranscript, readTranscripts,
  type TranscriptCache, type TranscriptFs, type TranscriptRef
} from '../src/main/services/transcript-reader.js';

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const MIN = 60_000;
const SESSION = 'aaaaaaaa-0000-4000-8000-000000000001';
const CWD = 'C:\\work\\app';

/** What must never come out. */
const POISON = {
  prompt: 'POISON-PROMPT fix the login page please',
  written: 'POISON-WRITTEN export const secret = 42;',
  replaced: 'POISON-REPLACED const old = 1;',
  output: 'POISON-OUTPUT 14 passed, 0 failed',
  command: 'POISON-COMMAND npm run build -- --flag',
  thinking: 'POISON-THINKING the user wants',
  said: 'POISON-SAID I have fixed it.'
};
const poisons = Object.values(POISON).map((p) => p.split(' ')[0]!);

const root = mkdtempSync(join(tmpdir(), 'since-reader-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const iso = (ms: number): string => new Date(ms).toISOString();
let serial = 0;
const uid = (): string => `u${++serial}`;

type Line = Record<string, unknown>;
const base = (at: number, extra: Line = {}): Line => ({ parentUuid: uid(), isSidechain: false, userType: 'external', cwd: CWD, sessionId: SESSION, version: '2.1.0', gitBranch: 'main', uuid: uid(), timestamp: iso(at), ...extra });

const prompt = (at: number, extra: Line = {}): Line => ({ ...base(at), type: 'user', promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content: POISON.prompt }, ...extra });
const use = (id: string, name: string, input: Line): Line => ({ type: 'tool_use', id, name, input });
const assistant = (at: number, blocks: Line[], stop: string | null = 'tool_use', extra: Line = {}): Line => ({
  ...base(at), type: 'assistant', requestId: uid(),
  message: { id: (extra['messageId'] as string | undefined) ?? `msg_${uid()}`, role: 'assistant', model: 'claude-test', stop_reason: stop, content: blocks, usage: { input_tokens: 1, output_tokens: 1 } },
  ...extra
});
const text = (): Line => ({ type: 'text', text: POISON.said });
const thinking = (): Line => ({ type: 'thinking', thinking: POISON.thinking });
const answer = (at: number, id: string, opts: { error?: boolean; result?: unknown; extra?: Line } = {}): Line => ({
  ...base(at), type: 'user',
  message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: POISON.output, ...(opts.error ? { is_error: true } : {}) }] },
  toolUseResult: opts.result ?? (opts.error ? `Error: ${POISON.output}` : { stdout: POISON.output }),
  ...(opts.extra ?? {})
});
const written = (kind: 'create' | 'update'): Line => ({ type: kind, filePath: 'C:\\work\\app\\src\\a.ts', content: POISON.written, originalFile: kind === 'update' ? POISON.replaced : null, structuredPatch: [] });
const edited = (): Line => ({ filePath: 'C:\\work\\app\\src\\a.ts', oldString: POISON.replaced, newString: POISON.written, originalFile: POISON.replaced, structuredPatch: [], replaceAll: false });
const turnEnd = (at: number): Line => ({ ...base(at), type: 'system', subtype: 'turn_duration', durationMs: 1000, messageCount: 4, isMeta: false });
const write = (id: string, path: string): Line => use(id, 'Write', { file_path: path, content: POISON.written });
const edit = (id: string, path: string): Line => use(id, 'Edit', { file_path: path, old_string: POISON.replaced, new_string: POISON.written });
const bash = (id: string): Line => use(id, 'Bash', { command: POISON.command, description: POISON.said });

let fileSerial = 0;
/** Write a transcript and say where it is. `raw` lines go in as they are (a broken line, a half line). */
function transcript(lines: (Line | string)[], opts: { session?: string; subagent?: boolean; project?: string; tail?: string; mtime?: number } = {}): TranscriptRef {
  const session = opts.session ?? SESSION;
  const project = join(root, opts.project ?? `p${++fileSerial}`);
  const dir = opts.subagent ? join(project, session, 'subagents') : project;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, opts.subagent ? `agent-a${++fileSerial}.jsonl` : `${session}.jsonl`);
  const body = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n' + (opts.tail ?? '');
  writeFileSync(file, body, 'utf8');
  const mtime = opts.mtime ?? T0;
  utimesSync(file, new Date(mtime), new Date(mtime));
  return { file, session, subagent: opts.subagent === true, size: Buffer.byteLength(body), mtime };
}

const WINDOW = { from: T0 - 60 * MIN, to: T0 };
const read = (ref: TranscriptRef, opts: Partial<Parameters<typeof readTranscript>[1]> = {}) => readTranscript(ref, { ...WINDOW, ...opts });

/** Every string anywhere in a value, with the path to it. */
function strings(value: unknown, at = '$', out: { at: string; value: string }[] = []): { at: string; value: string }[] {
  if (typeof value === 'string') out.push({ at, value });
  else if (Array.isArray(value)) value.forEach((v) => strings(v, `${at}[]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, `${at}.${k}`, out);
  return out;
}

/* ────────────────────────── what is taken ────────────────────────── */

describe('a write is a path and two times', () => {
  it('takes Write, Edit, MultiEdit and NotebookEdit, by the globe\'s own rules for a path', async () => {
    const ref = transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [write('w1', 'C:\\work\\app\\src\\New.ts')]),
      answer(T0 - 29 * MIN + 500, 'w1', { result: written('create') }),
      assistant(T0 - 28 * MIN, [edit('e1', 'src/a.ts')]),
      answer(T0 - 28 * MIN + 500, 'e1', { result: edited() }),
      assistant(T0 - 27 * MIN, [use('m1', 'MultiEdit', { file_path: 'C:/work/app/src/b.ts', edits: [{ old_string: POISON.replaced, new_string: POISON.written }] })]),
      answer(T0 - 27 * MIN + 500, 'm1'),
      assistant(T0 - 26 * MIN, [use('n1', 'NotebookEdit', { notebook_path: 'C:/work/app/notes.ipynb', new_source: POISON.written })]),
      answer(T0 - 26 * MIN + 500, 'n1')
    ]);
    const { facts } = await read(ref);
    expect(facts.writes).toEqual([
      { path: 'c:/work/app/src/new.ts', at: T0 - 29 * MIN, doneAt: T0 - 29 * MIN + 500, created: true },
      // A relative path is resolved against the line's own working folder, as the feed does.
      { path: 'c:/work/app/src/a.ts', at: T0 - 28 * MIN, doneAt: T0 - 28 * MIN + 500 },
      { path: 'c:/work/app/src/b.ts', at: T0 - 27 * MIN, doneAt: T0 - 27 * MIN + 500 },
      { path: 'c:/work/app/notes.ipynb', at: T0 - 26 * MIN, doneAt: T0 - 26 * MIN + 500 }
    ]);
    expect(facts.session).toBe(SESSION);
    expect(facts.subagent).toBe(false);
    expect(facts.cwd).toBe('c:/work/app');
  });

  it('agrees with the feed about what a write is, tool by tool', async () => {
    // The same calls, asked of the globe's own reader: this file keeps no list of its own.
    const calls = [
      write('a', 'C:/work/app/x.ts'), edit('b', 'C:/work/app/x.ts'),
      use('c', 'Read', { file_path: 'C:/work/app/x.ts' }), use('d', 'Grep', { pattern: POISON.prompt, path: 'C:/work/app' }),
      use('e', 'Glob', { pattern: '**/*.ts' }), bash('f'), use('g', 'WebFetch', { url: 'https://example.invalid', prompt: POISON.prompt }),
      use('h', 'SomeFutureTool', { file_path: 'C:/work/app/x.ts', command: POISON.command })
    ];
    const lines: Line[] = [prompt(T0 - 30 * MIN)];
    calls.forEach((call, i) => { lines.push(assistant(T0 - 20 * MIN + i * 1000, [call])); lines.push(answer(T0 - 20 * MIN + i * 1000 + 100, call['id'] as string)); });
    const { facts } = await read(transcript(lines));
    const feed = calls.flatMap((call) => eventsFromMessage({ type: 'assistant', cwd: CWD, message: { content: [call] } }, undefined, '', 0)).filter((a) => a.action === 'edit' || a.action === 'write');
    expect(facts.writes.map((w) => w.path)).toEqual(feed.map((a) => a.path));
    expect(facts.writes).toHaveLength(2);
    // Only the shell is a command.
    expect(facts.commands).toEqual([{ from: T0 - 20 * MIN + 5000, to: T0 - 20 * MIN + 5100 }]);
  });

  it('a write the tool refused or failed is not a write', async () => {
    const ref = transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [edit('e1', 'C:/work/app/src/a.ts')]),
      answer(T0 - 29 * MIN + 500, 'e1', { error: true }),
      assistant(T0 - 28 * MIN, [edit('e2', 'C:/work/app/src/a.ts')]),
      answer(T0 - 28 * MIN + 500, 'e2', { result: edited() })
    ]);
    const { facts, stats } = await read(ref);
    expect(facts.writes).toEqual([{ path: 'c:/work/app/src/a.ts', at: T0 - 28 * MIN, doneAt: T0 - 28 * MIN + 500 }]);
    expect(stats.refused).toBe(1);
  });

  it('a write nobody has answered is kept as that: called, not done', async () => {
    const ref = transcript([prompt(T0 - 5 * MIN), assistant(T0 - 4 * MIN, [write('w1', 'C:/work/app/src/a.ts')])]);
    const { facts } = await read(ref);
    expect(facts.writes).toEqual([{ path: 'c:/work/app/src/a.ts', at: T0 - 4 * MIN }]);
    expect(facts.tail).toBe('tool');
  });

  it('says a write created the file only when Claude Code said so, and only for a line with one answer', async () => {
    const ref = transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [write('w1', 'C:/work/app/a.ts')]),
      answer(T0 - 29 * MIN + 1, 'w1', { result: written('update') }),
      assistant(T0 - 28 * MIN, [write('w2', 'C:/work/app/b.ts'), write('w3', 'C:/work/app/c.ts')]),
      // Two answers on one line (older Claude Code): its one `toolUseResult` cannot be laid at either.
      { ...base(T0 - 28 * MIN + 1), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w2', content: POISON.output }, { type: 'tool_result', tool_use_id: 'w3', content: POISON.output }] }, toolUseResult: written('create') }
    ]);
    const { facts } = await read(ref);
    expect(facts.writes.map((w) => [w.path, w.created])).toEqual([['c:/work/app/a.ts', undefined], ['c:/work/app/b.ts', undefined], ['c:/work/app/c.ts', undefined]]);
  });

  it('a shell command is two times and nothing else; unanswered, one', async () => {
    const ref = transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [bash('b1')]),
      answer(T0 - 27 * MIN, 'b1'),
      assistant(T0 - 26 * MIN, [use('p1', 'PowerShell', { command: POISON.command })]),
      answer(T0 - 25 * MIN, 'p1'),
      assistant(T0 - 2 * MIN, [bash('b2')])
    ]);
    const { facts } = await read(ref);
    expect(facts.commands).toEqual([{ from: T0 - 29 * MIN, to: T0 - 27 * MIN }, { from: T0 - 26 * MIN, to: T0 - 25 * MIN }, { from: T0 - 2 * MIN }]);
    expect(facts.writes).toEqual([]);
  });
});

/* ────────────────────────── nothing that was said ────────────────────────── */

describe('no content comes out', () => {
  it('every string in what it returns is the session, the folder or a path', async () => {
    const big = `${POISON.output} `.repeat(20_000);
    const ref = transcript([
      prompt(T0 - 30 * MIN),
      { ...base(T0 - 30 * MIN), type: 'attachment', attachment: { type: 'file', content: POISON.written } },
      { type: 'last-prompt', lastPrompt: POISON.prompt, sessionId: SESSION },
      { type: 'queue-operation', operation: 'enqueue', content: POISON.prompt, sessionId: SESSION, timestamp: iso(T0 - 30 * MIN) },
      { type: 'ai-title', aiTitle: POISON.prompt, sessionId: SESSION },
      assistant(T0 - 29 * MIN, [thinking()]),
      assistant(T0 - 29 * MIN, [text()]),
      assistant(T0 - 29 * MIN, [use('r1', 'Read', { file_path: 'C:/work/app/src/a.ts' })]),
      answer(T0 - 29 * MIN + 10, 'r1', { result: { file: { content: big } }, extra: { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', content: big }] } } }),
      assistant(T0 - 28 * MIN, [write('w1', 'C:/work/app/src/a.ts')]),
      answer(T0 - 28 * MIN + 10, 'w1', { result: written('create') }),
      assistant(T0 - 27 * MIN, [bash('b1')]),
      answer(T0 - 27 * MIN + 10, 'b1'),
      assistant(T0 - 26 * MIN, [text()], 'end_turn'),
      turnEnd(T0 - 26 * MIN + 5)
    ]);
    const result = await read(ref);
    const found = strings(result);
    expect(found.map((s) => s.at).sort()).toEqual(['$.facts.cwd', '$.facts.session', '$.facts.tail', '$.facts.writes[].path']);
    for (const s of found) for (const p of poisons) expect(s.value).not.toContain(p);
    expect(JSON.stringify(result)).not.toMatch(/POISON/);
    expect(result.facts.writes).toHaveLength(1);
    expect(result.facts.turnEnds).toEqual([T0 - 26 * MIN]);
  });

  it('a tool\'s output is not even decoded unless it answers a call being waited for', async () => {
    const lines: Line[] = [prompt(T0 - 30 * MIN)];
    for (let i = 0; i < 40; i++) {
      lines.push(assistant(T0 - 29 * MIN + i * 100, [use(`r${i}`, 'Read', { file_path: 'C:/work/app/src/a.ts' })]));
      lines.push(answer(T0 - 29 * MIN + i * 100 + 10, `r${i}`));
    }
    lines.push(assistant(T0 - 20 * MIN, [text()], 'end_turn'));
    const { stats } = await read(transcript(lines));
    expect(stats.lines).toBe(82);
    // The prompt, forty calls and the last line: not one of the forty answers.
    expect(stats.parsed).toBe(42);
  });
});

/* ────────────────────────── turns, and where it stands ────────────────────────── */

describe('turns and the tail', () => {
  it('a turn ends once, however many lines its last message is', async () => {
    const ref = transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [thinking()], 'end_turn', { messageId: 'msg_one' }),
      assistant(T0 - 29 * MIN + 1, [text()], 'end_turn', { messageId: 'msg_one' }),
      turnEnd(T0 - 29 * MIN + 2),
      prompt(T0 - 20 * MIN),
      assistant(T0 - 19 * MIN, [text()], 'end_turn', { messageId: 'msg_two' })
    ]);
    const { facts } = await read(ref);
    expect(facts.turnEnds).toEqual([T0 - 29 * MIN, T0 - 19 * MIN]);
    expect(facts.tail).toBe('closed');
    expect(facts.tailAt).toBe(T0 - 19 * MIN);
    expect(facts.lastAt).toBe(T0 - 19 * MIN);
  });

  it('knows nothing of a file with no conversation in it', async () => {
    const { facts } = await read(transcript([{ type: 'session-owner', sessionId: SESSION }, { type: 'mode', mode: 'normal', sessionId: SESSION }]));
    expect(facts).toMatchObject({ tail: 'none', tailAt: 0, lastAt: 0, writes: [], commands: [], turnEnds: [] });
  });

  it('a prompt is in: the model owes the next line', async () => {
    const { facts } = await read(transcript([prompt(T0 - 3 * MIN)]));
    expect(facts.tail).toBe('model');
    expect(facts.tailAt).toBe(T0 - 3 * MIN);
    // A prompt is his doing, not the session's.
    expect(facts.lastAt).toBe(0);
  });

  it('a tool was called and has not answered: at a tool, which is not the same as working', async () => {
    const { facts } = await read(transcript([prompt(T0 - 3 * MIN), assistant(T0 - 2 * MIN, [bash('b1')])]));
    expect(facts.tail).toBe('tool');
  });

  it('the last line is an answer that was never decoded: it is read after all, for its time', async () => {
    const { facts, stats } = await read(transcript([
      prompt(T0 - 10 * MIN),
      assistant(T0 - 9 * MIN, [use('r1', 'Read', { file_path: 'C:/work/app/a.ts' })]),
      answer(T0 - 2 * MIN, 'r1')
    ]));
    expect(facts.tail).toBe('model');
    expect(facts.tailAt).toBe(T0 - 2 * MIN);
    expect(facts.lastAt).toBe(T0 - 2 * MIN);
    expect(stats.parsed).toBe(3);
  });

  it('one of two calls has answered: it still stands at a tool', async () => {
    const { facts } = await read(transcript([
      prompt(T0 - 10 * MIN),
      assistant(T0 - 9 * MIN, [bash('b1')]),
      assistant(T0 - 9 * MIN, [edit('e1', 'C:/work/app/a.ts')]),
      answer(T0 - 8 * MIN, 'b1')
    ]));
    expect(facts.tail).toBe('tool');
    expect(facts.tailAt).toBe(T0 - 8 * MIN);
  });

  it('a call left unanswered by a turn that was cut short does not hold the next turn at a tool', async () => {
    const { facts } = await read(transcript([
      prompt(T0 - 50 * MIN),
      assistant(T0 - 49 * MIN, [bash('dead')]),
      prompt(T0 - 10 * MIN),
      assistant(T0 - 9 * MIN, [use('r1', 'Read', { file_path: 'C:/work/app/a.ts' })]),
      answer(T0 - 8 * MIN, 'r1')
    ]));
    expect(facts.tail).toBe('model');
  });

  it('ends in an error from the service: failed', async () => {
    const a = await read(transcript([prompt(T0 - 3 * MIN), assistant(T0 - 2 * MIN, [text()], 'stop_sequence', { isApiErrorMessage: true })]));
    expect(a.facts.tail).toBe('failed');
    const b = await read(transcript([prompt(T0 - 3 * MIN), { ...base(T0 - 2 * MIN), type: 'system', subtype: 'api_error', level: 'error' }]));
    expect(b.facts.tail).toBe('failed');
  });

  it('a local command\'s echo after a turn asks nothing of the model', async () => {
    const { facts } = await read(transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [text()], 'end_turn'),
      turnEnd(T0 - 29 * MIN + 1),
      { ...base(T0 - 5 * MIN), type: 'user', isMeta: true, message: { role: 'user', content: POISON.prompt } },
      { ...base(T0 - 5 * MIN), type: 'user', message: { role: 'user', content: POISON.output } }
    ]));
    expect(facts.tail).toBe('closed');
    expect(facts.tailAt).toBe(T0 - 29 * MIN + 1);
  });

  it('in a file with no turn marks at all (older Claude Code) a plain prompt begins a turn', async () => {
    const old = (at: number): Line => { const p = prompt(at); delete p['turnOrigin']; delete p['promptSource']; return p; };
    const { facts } = await read(transcript([old(T0 - 30 * MIN), assistant(T0 - 29 * MIN, [text()], 'end_turn'), old(T0 - 3 * MIN)]));
    expect(facts.tail).toBe('model');
    expect(facts.turnEnds).toEqual([T0 - 29 * MIN]);
  });

  it('a subagent written inline (older Claude Code): its writes are the session\'s, its lines are not where the session stands', async () => {
    const { facts } = await read(transcript([
      prompt(T0 - 30 * MIN),
      assistant(T0 - 29 * MIN, [text()], 'end_turn'),
      assistant(T0 - 20 * MIN, [write('s1', 'C:/work/app/sub.ts')], 'tool_use', { isSidechain: true, cwd: 'C:\\elsewhere' }),
      answer(T0 - 20 * MIN + 5, 's1', { extra: { isSidechain: true } })
    ]));
    expect(facts.writes).toEqual([{ path: 'c:/work/app/sub.ts', at: T0 - 20 * MIN, doneAt: T0 - 20 * MIN + 5 }]);
    expect(facts.tail).toBe('closed');
    expect(facts.lastAt).toBe(T0 - 29 * MIN);
    expect(facts.cwd).toBe('c:/work/app');
  });

  it('a subagent\'s own file: every line is its conversation, and the session is its parent\'s', async () => {
    const side = (l: Line): Line => ({ ...l, isSidechain: true, agentId: 'a1' });
    const task = prompt(T0 - 10 * MIN); delete task['turnOrigin']; delete task['promptSource'];
    const ref = transcript([side(task), side(assistant(T0 - 9 * MIN, [write('w1', 'C:/work/app/a.ts')])), side(answer(T0 - 9 * MIN + 5, 'w1', { result: written('create') }))], { subagent: true });
    const { facts } = await read(ref);
    expect(facts).toMatchObject({ session: SESSION, subagent: true, tail: 'model', tailAt: T0 - 9 * MIN + 5 });
    expect(facts.writes).toEqual([{ path: 'c:/work/app/a.ts', at: T0 - 9 * MIN, doneAt: T0 - 9 * MIN + 5, created: true }]);
  });
});

/* ────────────────────────── the window ────────────────────────── */

describe('the window', () => {
  const lines = [
    prompt(T0 - 120 * MIN),
    assistant(T0 - 119 * MIN, [write('old', 'C:/work/app/old.ts')]),
    answer(T0 - 118 * MIN, 'old'),
    assistant(T0 - 117 * MIN, [bash('oldcmd')]),
    answer(T0 - 116 * MIN, 'oldcmd'),
    assistant(T0 - 115 * MIN, [text()], 'end_turn'),
    prompt(T0 - 62 * MIN),
    assistant(T0 - 61 * MIN, [write('across', 'C:/work/app/across.ts')]),
    answer(T0 - 59 * MIN, 'across'),
    assistant(T0 - 30 * MIN, [write('in', 'C:/work/app/in.ts')]),
    answer(T0 - 30 * MIN + 1, 'in'),
    assistant(T0 - 20 * MIN, [text()], 'end_turn'),
    prompt(T0 + 2 * MIN),
    assistant(T0 + 3 * MIN, [write('after', 'C:/work/app/after.ts')]),
    answer(T0 + 3 * MIN + 1, 'after'),
    assistant(T0 + 4 * MIN, [text()], 'end_turn')
  ];

  it('keeps what was DONE inside it: not what was done before, and nothing dated after', async () => {
    const result = await read(transcript(lines));
    // Called before the window and answered inside it: it landed inside.
    expect(result.facts.writes.map((w) => w.path)).toEqual(['c:/work/app/across.ts', 'c:/work/app/in.ts']);
    expect(result.facts.commands).toEqual([]);
    expect(result.facts.turnEnds).toEqual([T0 - 20 * MIN]);
    // Where it stood at `to`, not where it stands now.
    expect(result.facts.tail).toBe('closed');
    expect(result.facts.lastAt).toBe(T0 - 20 * MIN);
    expect(result.later).toBe(true);
  });

  it('read with a later end, the same file says more', async () => {
    const result = await read(transcript(lines), { to: T0 + 10 * MIN });
    expect(result.facts.writes.map((w) => w.path)).toEqual(['c:/work/app/across.ts', 'c:/work/app/in.ts', 'c:/work/app/after.ts']);
    expect(result.later).toBe(false);
  });

  it('stops reading well past the end of the window, without going to the end of the file', async () => {
    const tail: Line[] = [];
    for (let i = 0; i < 400; i++) tail.push(assistant(T0 + 60 * MIN + i * 1000, [text()], 'end_turn'));
    const ref = transcript([...lines, ...tail]);
    const result = await read(ref, { chunkBytes: 4096 });
    expect(result.stats.bytes).toBeLessThan(ref.size / 2);
    expect(result.facts.writes.map((w) => w.path)).toEqual(['c:/work/app/across.ts', 'c:/work/app/in.ts']);
    expect(result.later).toBe(true);
  });

  it('a line with no time cannot be placed, and is counted', async () => {
    const untimed = assistant(T0 - 10 * MIN, [write('w1', 'C:/work/app/a.ts')]);
    delete untimed['timestamp'];
    const { facts, stats } = await read(transcript([prompt(T0 - 11 * MIN), untimed]));
    expect(stats.untimed).toBe(1);
    expect(facts.writes).toEqual([]);
  });
});

/* ────────────────────────── files that are not whole ────────────────────────── */

describe('a file that is being written, or is damaged', () => {
  const good = [
    prompt(T0 - 30 * MIN),
    assistant(T0 - 29 * MIN, [write('w1', 'C:/work/app/a.ts')]),
    answer(T0 - 29 * MIN + 5, 'w1')
  ];

  it('a half-written last line is counted and left; everything before it stands', async () => {
    const half = JSON.stringify(assistant(T0 - 28 * MIN, [write('w2', 'C:/work/app/b.ts')])).slice(0, 180);
    const ref = transcript(good, { tail: half });
    const { facts, stats } = await read(ref);
    expect(stats.partial).toBe(1);
    expect(stats.malformed).toBe(0);
    expect(facts.writes).toEqual([{ path: 'c:/work/app/a.ts', at: T0 - 29 * MIN, doneAt: T0 - 29 * MIN + 5 }]);
    expect(facts.partial).toBeUndefined();
  });

  it('a last line that is whole but has no line end yet is read', async () => {
    const whole = JSON.stringify(assistant(T0 - 28 * MIN, [text()], 'end_turn'));
    const { facts, stats } = await read(transcript(good, { tail: whole }));
    expect(stats.partial).toBe(0);
    expect(facts.tail).toBe('closed');
  });

  it('a file cut off inside a tool\'s huge answer: counted, and nothing of it is kept', async () => {
    const cutOff = JSON.stringify(answer(T0 - 28 * MIN, 'r9', { result: { file: { content: `${POISON.output} `.repeat(5000) } } })).slice(0, 40_000);
    const result = await read(transcript(good, { tail: cutOff }));
    expect(result.stats.partial).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(/POISON/);
    expect(result.facts.tail).toBe('model');
    expect(result.facts.tailAt).toBe(T0 - 29 * MIN + 5);
  });

  it('a line that will not parse is counted and skipped; the lines after it are read', async () => {
    const broken = JSON.stringify(assistant(T0 - 28 * MIN, [write('lost', 'C:/work/app/lost.ts')])).replace('"message":{', '"message":{{');
    const ref = transcript([
      ...good, broken, '{"type":"assistant"', 'not json at all', '',
      assistant(T0 - 27 * MIN, [write('w3', 'C:/work/app/c.ts')]),
      answer(T0 - 27 * MIN + 5, 'w3')
    ]);
    const { facts, stats } = await read(ref);
    // Two were lines of the conversation by their bytes and would not parse. The third was never a candidate.
    expect(stats.malformed).toBe(2);
    expect(facts.writes.map((w) => w.path)).toEqual(['c:/work/app/a.ts', 'c:/work/app/c.ts']);
  });

  it('a line that parses to something that is not an object is nothing', async () => {
    const { facts, stats } = await read(transcript([...good, '["\\"type\\":\\"assistant\\"", "type", "assistant"]', '"\\"type\\":\\"user\\""', '[{"type":"assistant"}]']));
    expect(stats.malformed).toBe(0);
    expect(facts.writes).toHaveLength(1);
  });

  it('an empty file, and a file of blank lines', async () => {
    expect((await read(transcript([]))).facts.tail).toBe('none');
    const blank = await read(transcript(['', '', '']));
    expect(blank.stats.lines).toBe(0);
  });
});

/* ────────────────────────── never whole into memory ────────────────────────── */

describe('it streams', () => {
  /** The real disk, with every read recorded. */
  function watched(): { fs: TranscriptFs; reads: number[]; opened: string[] } {
    const reads: number[] = [];
    const opened: string[] = [];
    const fs: TranscriptFs = {
      readdir: nodeTranscriptFs.readdir,
      stat: nodeTranscriptFs.stat,
      open: async (path) => {
        opened.push(path);
        const handle = await nodeTranscriptFs.open(path);
        return { read: (buffer, offset, length, position) => { reads.push(length); return handle.read(buffer, offset, length, position); }, close: () => handle.close() };
      }
    };
    return { fs, reads, opened };
  }

  it('reads a file far larger than its buffer a piece at a time, and gets every line that crosses a piece', async () => {
    const lines: Line[] = [prompt(T0 - 50 * MIN)];
    const pad = 'x'.repeat(3000);
    for (let i = 0; i < 300; i++) {
      // A long line of the conversation: its path is at the very end, past more than one piece.
      lines.push(assistant(T0 - 49 * MIN + i * 1000, [use(`w${i}`, 'Write', { content: `${POISON.written}${pad}`, file_path: `C:/work/app/gen/f${i}.ts` })]));
      lines.push(answer(T0 - 49 * MIN + i * 1000 + 10, `w${i}`));
    }
    const ref = transcript(lines);
    const w = watched();
    const { facts, stats } = await read(ref, { chunkBytes: 1024, fs: w.fs });
    expect(ref.size).toBeGreaterThan(900_000);
    expect(Math.max(...w.reads)).toBeLessThanOrEqual(1024);
    expect(w.reads.length).toBeGreaterThan(800);
    expect(stats.bytes).toBe(ref.size);
    expect(facts.writes).toHaveLength(300);
    expect(facts.writes[299]).toEqual({ path: 'c:/work/app/gen/f299.ts', at: T0 - 49 * MIN + 299_000, doneAt: T0 - 49 * MIN + 299_010 });
    expect(stats.malformed).toBe(0);
  });

  it('a line too long to hold is let go and counted, and the next line is read', async () => {
    const huge = assistant(T0 - 20 * MIN, [use('big', 'Write', { file_path: 'C:/work/app/big.ts', content: 'y'.repeat(50_000) })]);
    const ref = transcript([
      prompt(T0 - 30 * MIN), huge,
      assistant(T0 - 19 * MIN, [write('w1', 'C:/work/app/a.ts')]),
      answer(T0 - 19 * MIN + 5, 'w1')
    ]);
    const { facts, stats } = await read(ref, { chunkBytes: 1024, maxLineBytes: 8192 });
    expect(stats.oversized).toBe(1);
    expect(facts.writes.map((w) => w.path)).toEqual(['c:/work/app/a.ts']);
  });

  it('stops at a deadline, says so, and marks what it has as partial', async () => {
    const lines: Line[] = [prompt(T0 - 50 * MIN)];
    for (let i = 0; i < 200; i++) { lines.push(assistant(T0 - 49 * MIN + i * 1000, [write(`w${i}`, `C:/work/app/f${i}.ts`)])); lines.push(answer(T0 - 49 * MIN + i * 1000 + 10, `w${i}`)); }
    const ref = transcript(lines);
    let now = 1000;
    const result = await read(ref, { chunkBytes: 2048, deadline: 1005, clock: () => now++ });
    expect(result.cut).toBe(true);
    expect(result.facts.partial).toBe(true);
    expect(result.stats.bytes).toBeLessThan(ref.size);
    expect(result.facts.writes.length).toBeGreaterThan(0);
    expect(result.facts.writes.length).toBeLessThan(200);
  });

  it('rejects when the file cannot be opened: the caller counts it', async () => {
    await expect(read({ file: join(root, 'no-such', `${SESSION}.jsonl`), session: SESSION, subagent: false, size: 10, mtime: T0 })).rejects.toThrow();
  });
});

/* ────────────────────────── finding them, and reading them all ────────────────────────── */

describe('listing', () => {
  const home = mkdtempSync(join(tmpdir(), 'since-list-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const A = 'aaaaaaaa-1111-4000-8000-000000000001';
  const B = 'bbbbbbbb-1111-4000-8000-000000000002';
  const put = (rel: string, mtime: number, body = '{}\n'): string => {
    const file = join(home, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, body);
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  put(`C--work-app/${A}.jsonl`, T0 - 10 * MIN);
  put(`C--work-app/${A}/subagents/agent-a1.jsonl`, T0 - 5 * MIN);
  put(`C--work-app/${A}/subagents/agent-a1.meta.json`, T0 - 5 * MIN);
  put(`C--work-app/${A}/tool-results/out.txt`, T0 - 5 * MIN);
  put(`C--work-app/memory/MEMORY.md`, T0 - 5 * MIN);
  put(`C--work-app/notes.txt`, T0 - 5 * MIN);
  put(`C--work-app/not a session!.jsonl`, T0 - 5 * MIN);
  put(`C--other/${B}.jsonl`, T0 - 3 * 24 * 60 * MIN);
  put(`stray.jsonl`, T0 - 5 * MIN);

  it('finds each session\'s own file and its subagents\', and nothing else', async () => {
    const all = await listTranscripts(home);
    expect(all.root).toBe('ok');
    expect(all.found).toBe(3);
    expect(all.files.map((f) => [f.session, f.subagent])).toEqual([[A, true], [A, false], [B, false]]);
    expect(all.files[0]!.mtime).toBe(T0 - 5 * MIN);
    expect(all.files[0]!.size).toBe(3);
  });

  it('leaves out what was last written before the window, by one stat and no read', async () => {
    const recent = await listTranscripts(home, { since: T0 - 60 * MIN });
    expect(recent.found).toBe(3);
    expect(recent.files.map((f) => f.session)).toEqual([A, A]);
  });

  it('says when there is no projects folder at all', async () => {
    expect((await listTranscripts(join(home, 'nowhere'))).root).toBe('absent');
  });

  it('says when the folder cannot be listed, and counts a project that cannot', async () => {
    const denied = Object.assign(new Error('no'), { code: 'EPERM' });
    const none = await listTranscripts(home, { fs: { ...nodeTranscriptFs, readdir: () => Promise.reject(denied) } });
    expect(none.root).toBe('unreadable');
    const some = await listTranscripts(home, { fs: { ...nodeTranscriptFs, readdir: (dir) => (dir.endsWith('C--other') ? Promise.reject(denied) : nodeTranscriptFs.readdir(dir)) } });
    expect(some.unreadable).toBe(1);
    expect(some.files.map((f) => f.session)).toEqual([A, A]);
  });
});

describe('reading all of them', () => {
  const home = mkdtempSync(join(tmpdir(), 'since-sweep-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const A = 'aaaaaaaa-2222-4000-8000-000000000001';
  const B = 'bbbbbbbb-2222-4000-8000-000000000002';
  const put = (rel: string, lines: Line[], mtime: number): string => {
    const file = join(home, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  const session = (id: string, at: number, path: string): Line[] => [
    { ...prompt(at), sessionId: id }, { ...assistant(at + 1000, [write(`w-${id}`, path)]), sessionId: id }, { ...answer(at + 2000, `w-${id}`), sessionId: id }
  ];
  const fileA = put(`C--work-app/${A}.jsonl`, session(A, T0 - 30 * MIN, 'C:/work/app/a.ts'), T0 - 30 * MIN);
  put(`C--work-app/${A}/subagents/agent-s1.jsonl`, session(A, T0 - 20 * MIN, 'C:/work/app/sub.ts'), T0 - 20 * MIN);
  put(`C--work-app/${B}.jsonl`, session(B, T0 - 10 * MIN, 'C:/work/app/b.ts'), T0 - 10 * MIN);
  put(`C--work-app/cccccccc-2222-4000-8000-000000000003.jsonl`, session('c', T0 - 300 * MIN, 'C:/work/app/old.ts'), T0 - 300 * MIN);

  it('reads every transcript written in the window, newest first, and no other', async () => {
    const sweep = await readTranscripts({ root: home, ...WINDOW });
    expect(sweep).toMatchObject({ root: 'ok', found: 4, listed: 3, read: 3, reused: 0, failed: 0, late: 0 });
    expect(sweep.facts.map((f) => [f.session, f.subagent, f.writes[0]!.path])).toEqual([[B, false, 'c:/work/app/b.ts'], [A, true, 'c:/work/app/sub.ts'], [A, false, 'c:/work/app/a.ts']]);
    expect(sweep.stats.lines).toBe(9);
  });

  it('does not read again what has not changed, and reads again what has', async () => {
    const cache: TranscriptCache = new Map();
    const first = await readTranscripts({ root: home, ...WINDOW, cache });
    expect(first.read).toBe(3);
    const second = await readTranscripts({ root: home, ...WINDOW, to: T0 + MIN, cache });
    expect(second).toMatchObject({ read: 0, reused: 3 });
    expect(second.stats.bytes).toBe(0);
    expect(second.facts.map((f) => f.writes[0]!.path).sort()).toEqual(first.facts.map((f) => f.writes[0]!.path).sort());
    // It grew.
    writeFileSync(fileA, [...session(A, T0 - 30 * MIN, 'C:/work/app/a.ts'), { ...assistant(T0 - MIN, [text()], 'end_turn'), sessionId: A }].map((l) => JSON.stringify(l)).join('\n') + '\n');
    utimesSync(fileA, new Date(T0), new Date(T0));
    const third = await readTranscripts({ root: home, ...WINDOW, to: T0 + MIN, cache });
    expect(third).toMatchObject({ read: 1, reused: 2 });
    expect(third.facts.find((f) => f.session === A && !f.subagent)!.tail).toBe('closed');
    // An earlier window than the one it was read for: what was kept does not cover it.
    const earlier = await readTranscripts({ root: home, from: T0 - 400 * MIN, to: T0 + MIN, cache });
    expect(earlier.read).toBe(4);
  });

  it('counts a transcript that could not be opened, and goes on', async () => {
    const fs: TranscriptFs = { ...nodeTranscriptFs, open: (path) => (path.includes(B) ? Promise.reject(new Error('locked')) : nodeTranscriptFs.open(path)) };
    const sweep = await readTranscripts({ root: home, ...WINDOW, fs });
    expect(sweep).toMatchObject({ read: 2, failed: 1 });
    expect(sweep.facts.map((f) => f.session)).toEqual([A, A]);
  });

  it('past the deadline, what was not reached is counted as late, newest read first', async () => {
    let now = 0;
    // The clock is asked once before each file and once before each piece of it.
    const sweep = await readTranscripts({ root: home, ...WINDOW, deadline: 2, clock: () => now++ });
    const newest = (await listTranscripts(home, { since: WINDOW.from })).files[0]!;
    expect(sweep.read).toBeGreaterThanOrEqual(1);
    expect(sweep.late).toBeGreaterThanOrEqual(1);
    expect(sweep.read + sweep.late).toBeGreaterThanOrEqual(3);
    // The newest was read whole; what was cut short is marked so, and is never taken for whole.
    expect(sweep.facts[0]).toMatchObject({ session: newest.session, subagent: newest.subagent });
    expect(sweep.facts[0]!.partial).toBeUndefined();
    expect(sweep.facts.slice(1).every((f) => f.partial === true)).toBe(true);
  });
});
