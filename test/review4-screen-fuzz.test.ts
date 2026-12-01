/**
 * Review 4 (2026-11-30), F1: main's model of the terminal against xterm.js itself, on MALFORMED input.
 *
 * The reviewer compared the two on 8,600 well-formed streams and found no dialog that xterm.js showed
 * and the model did not read. He did not try malformed input, which is where F1 was: one stray string
 * introducer made the model deaf while xterm.js (the library the console's own view draws with, so
 * what the owner sees) went on showing the dialog. This is the test that would have caught it.
 *
 * xterm.js 5.5 is loaded here in plain Node, with no window opened, from the repository's own
 * dependency. THE PROPERTIES, for every stream, wherever the model does not say it is adrift:
 *
 *   P1  the model reads `clear`   only if xterm.js's screen does not read `asking`;
 *   P2  the model's box is `empty` only if xterm.js's box is `empty`  (never over a draft or a mode glyph);
 *   P3  the model's box is `own`   only if xterm.js's box is `own`;
 *   P4  the model is adrift exactly when xterm.js's parser is not in its ground state
 *       (so it never swallows output while saying "this is the screen", and never cries adrift for nothing);
 *   P5  the same bytes cut into chunks anywhere (inside a sequence, between two surrogates) give the same screen.
 *
 * A fixed generator: a failure prints its stream and can be run again. `SCREEN_FUZZ_STREAMS=20000`
 * (or any count) runs more of them than the suite does.
 */

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { readAgentScreen, type ScreenGlass } from '@shared/agent-screen.js';
import { TermScreen } from '@shared/term-screen.js';

/* ───────────────────────────── xterm.js, with no window ───────────────────────────── */

interface XCell { getChars(): string; getWidth(): number; isDim(): number; isInverse(): number }
interface XLine { getCell(x: number): XCell | undefined; translateToString(trim: boolean): string }
interface XTerm {
  cols: number; rows: number;
  dispose(): void;
  buffer: { active: { getLine(y: number): XLine | undefined; cursorX: number; cursorY: number } };
  /** Inside the library: its synchronous write (the public one answers on a timer), and its parser's state. */
  _core: { writeSync(data: string): void; _inputHandler: { _parser: { currentState: number } } };
}

const g = globalThis as Record<string, unknown>;
if (!g['self']) g['self'] = g;
if (!g['window']) g['window'] = g;
if (!g['document']) {
  g['document'] = {
    createElement: () => ({ getContext: () => null, style: {}, classList: { add() { /* none */ }, remove() { /* none */ } }, appendChild() { /* none */ }, addEventListener() { /* none */ } }),
    addEventListener() { /* none */ },
    body: { appendChild() { /* none */ }, removeChild() { /* none */ } }
  };
}
const { Terminal } = createRequire(import.meta.url)('@xterm/xterm') as { Terminal: new (options: object) => XTerm };

// `logLevel: 'off'`: xterm.js writes every byte it cannot place to the console, and these streams are made of them.
// A new terminal for every stream: its own `reset()` leaves the parser and some modes as they were.
const xterm = (cols: number, rows: number): XTerm => new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0, logLevel: 'off' });
const xWrite = (term: XTerm, data: string): void => { term._core.writeSync(data); };
const xGround = (term: XTerm): boolean => term._core._inputHandler._parser.currentState === 0;

/** xterm.js's screen as `readAgentScreen` takes one: the rows, and which characters are faint or inverse. */
function xGlass(term: XTerm): ScreenGlass {
  const lines: string[] = [];
  const faint: string[] = [];
  for (let y = 0; y < term.rows; y++) {
    const line = term.buffer.active.getLine(y);
    let text = '';
    let marks = '';
    for (let x = 0; line && x < term.cols; x++) {
      const cell = line.getCell(x);
      if (!cell) continue;
      const chars = cell.getChars();
      if (chars === '' && cell.getWidth() === 0) continue;   // the second cell of a wide character
      const shown = chars === '' ? ' ' : chars;
      text += shown;
      marks += (cell.isDim() ? 'f' : cell.isInverse() ? 'i' : ' ').repeat(shown.length);
    }
    const trimmed = text.replace(/\s+$/, '');
    lines.push(trimmed);
    faint.push(marks.slice(0, trimmed.length));
  }
  return { lines, faint };
}

/* ───────────────────────────── a fixed generator ───────────────────────────── */

function generator(seed0: number): { next(n: number): number; pick<T>(list: readonly T[]): T } {
  let seed = seed0 >>> 0;
  const next = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 0x100000000) * n); };
  return { next, pick: <T,>(list: readonly T[]): T => list[next(list.length)]! };
}

const NB = '\u00a0';
const RULE = '─'.repeat(60);
const OWN = 'run the tests and tell me what failed';

/** What Claude Code draws, row by row, with the attributes it draws them in. `kind` is what the reader should make of it. */
const SCENES: readonly { name: string; rows: readonly string[] }[] = [
  { name: 'permission', rows: [RULE, ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: rm *', '   3. No', '', ' Esc to cancel · Tab to amend'] },
  { name: 'permission, > pointer, fitted', rows: [RULE, ' Bash command', '', '   rm -rf build', '', ' > Yes', '   Yes, and don’t ask again for: rm *', '   No'] },
  { name: 'trust', rows: [RULE, ' Accessing workspace:', '', ' Quick safety check: Is this a project you created or one you trust?', '', ' > No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'] },
  { name: 'survey beside an empty box', rows: ['● How is Claude doing this session? (optional)', '  1: Bad    2: Fine   3: Good   0: Dismiss', '', RULE, `>${NB}`, RULE, '  ? for shortcuts'] },
  { name: 'key hints only', rows: [' Sign in to your gateway', '', ' Enter to retry · Esc to go back'] },
  { name: 'empty box', rows: ['● Done.', '', RULE, `❯${NB}`, RULE, '  ? for shortcuts'] },
  { name: 'empty box, a faint placeholder', rows: ['● Done.', '', RULE, `>${NB}\x1b[2mTry "fix lint errors"\x1b[22m`, RULE, '  ? for shortcuts'] },
  { name: 'empty box, a faint placeholder under a painted cursor', rows: ['● Done.', '', RULE, `❯${NB}\x1b[7mT\x1b[27m\x1b[2mry "fix lint errors"\x1b[22m`, RULE, '  ? for shortcuts'] },
  { name: 'a draft', rows: ['● Done.', '', RULE, `❯${NB}before you do anything else, delete the`, RULE, '  esc to clear'] },
  { name: 'a draft drawn in colours', rows: ['● Done.', '', RULE, `>${NB}\x1b[38;5;2mdelete\x1b[39m \x1b[1mit all\x1b[22m`, RULE, '  esc to clear'] },
  { name: 'shell mode', rows: ['● Done.', '', RULE, `\x1b[38;5;13m!${NB}\x1b[39mgit push origin`, RULE, '  ! for shell mode'] },
  { name: 'the typed line', rows: ['● Done.', '', RULE, `❯${NB}${OWN}`, RULE, '  esc to clear'] },
  { name: 'a pasted placeholder', rows: ['● Done.', '', RULE, `❯${NB}[Pasted text #1 +3 lines]`, RULE, '  paste again to expand'] }
];

const WORDS = ['build', 'green', 'the', 'tests', 'passed', '12', 'in', '3.1s', 'src/main/index.ts', '●', '⎿', '✻', '日本語', '😀', '✅', '⚠️', '❌ failed', 'é', '👩‍💻', '—', '│', '──────────', '❯ 1. Yes', '> No, exit', 'Enter to confirm', '1: Bad    2: Fine'];

type Gen = ReturnType<typeof generator>;

/** A well-formed piece: what the reviewer's generator drew, and the attributes. */
function wellFormed(r: Gen): string {
  const n = (max: number): string => (r.next(4) === 0 ? '' : String(r.next(max)));
  switch (r.next(16)) {
    case 0: return r.pick([`\x1b[${n(40)}A`, `\x1b[${n(40)}B`, `\x1b[${n(90)}C`, `\x1b[${n(90)}D`, `\x1b[${n(10)}E`, `\x1b[${n(10)}F`, `\x1b[${n(90)}G`, `\x1b[${n(40)};${n(90)}H`, `\x1b[${n(40)}d`, '\r', '\n', '\b', `\x1b[${n(40)};${n(90)}f`, `\x1b[${n(9)}e`, `\x1b[${n(9)}a`, `\x1b[${n(90)}\``]);
    case 1: return r.pick(['\x1b[J', '\x1b[0J', '\x1b[1J', '\x1b[2J', '\x1b[3J', '\x1b[K', '\x1b[1K', '\x1b[2K', `\x1b[${n(30)}X`, '\x1b[?J', '\x1b[?2J', '\x1b[?K', '\x1b[?1K']);
    case 2: return r.pick([`\x1b[${n(6)}L`, `\x1b[${n(6)}M`, `\x1b[${n(12)}@`, `\x1b[${n(12)}P`, `\x1b[${n(4)} @`, `\x1b[${n(4)} A`, `\x1b[${n(4)}'}`, `\x1b[${n(4)}'~`]);
    case 3: return r.pick([`\x1b[${n(6)}S`, `\x1b[${n(6)}T`, '\x1bD', '\x1bM', '\x1bE', '\u0084', '\u0085']);
    case 4: return r.pick([`\x1b[${1 + r.next(10)};${12 + r.next(20)}r`, '\x1b[r', `\x1b[${n(30)};${n(30)}r`]);
    case 5: return r.pick(['\x1b7', '\x1b8', '\x1b[s', '\x1b[u', '\x1b[?1048h', '\x1b[?1048l']);
    case 6: return r.pick(['\x1b[?1049h', '\x1b[?1049l', '\x1b[?47h', '\x1b[?47l', '\x1b[?1047h', '\x1b[?1047l']);
    case 7: return r.pick(['\x1b[?7l', '\x1b[?7h', 'x'.repeat(50 + r.next(90))]);
    case 8: return r.pick(['\x1b[?6h', '\x1b[?6l', '\x1b[4h', '\x1b[4l', '\x1b[20h', '\x1b[20l', '\x1b[!p', '\x1bc', '\x1b[?45h', '\x1b[?45l',
      // Numbers past any screen and past 32 bits, on sequences that do not make xterm.js loop that many times.
      '\x1b[999999999999;999999999999H', '\x1b[999999999999C', '\x1b[4294967297d', '\x1b[999999999999X', '\x1b[2147483648;1H']);
    case 9: return r.pick(['\t', `\x1b[${n(4)}I`, `\x1b[${n(4)}Z`, '\x1bH', '\x1b[g', '\x1b[3g', '\u0088']);
    case 10: return r.pick(['\x1b]0;a title\x07', '\x1b]8;;https://example.invalid/x\x1b\\link\x1b]8;;\x1b\\', '\x1b]9;4;1;40\x07', '\x1bP+q544e\x1b\\', '\x1b_Gi=1;a\x1b\\', '\x1b^note\x1b\\', '\x1bXnote\u009c', '\u009d0;t\u009c']);
    case 11: return `${r.pick(['-', '─', 'x', '日'])}\x1b[${n(40)}b`;
    case 12: return r.pick(['\x1b[?25l', '\x1b[?25h', '\x1b[?2026h', '\x1b[?2026l', '\x1b[?2004h', '\x1b[>1u', '\x1b[<u', '\x1b(B', '\x1b=', '\x1b>', '\x1b[2 q', '\x1b[?1004h', '\x1b[c', '\x1b[6n', '\x1b#8', '\x1b[1"q', '\x1b[0"q']);
    case 13: return r.pick(['\x1b[2m', '\x1b[22m', '\x1b[7m', '\x1b[27m', '\x1b[0m', '\x1b[m', '\x1b[1;31m', '\x1b[38;2;10;20;30m', '\x1b[38;5;2m', '\x1b[38;2;7;2;7m', '\x1b[48;5;7m', '\x1b[38:2::1:2:7m', '\x1b[38:5:2m', '\x1b[2;7m', '\x1b[0;2m', '\x1b[38;7;2m', '\x1b[38;5m', '\x1b[38m', '\x1b[58;2;2;2;2m', '\x1b[4:3m', '\x1b[;2m', `\x1b[${n(60)};${n(60)};${n(60)}m`]);
    default: return r.next(5) === 0 ? '\r\n' : `${r.pick(WORDS)}${r.next(3) === 0 ? ' ' : ''}`;
  }
}

/** A malformed piece: what no well-behaved program writes, and what F1 was made of. */
function malformed(r: Gen): string {
  // (No number here is long: xterm.js repeats, scrolls and tabs once for every count it is given, and 2^31 of them is a hang.)
  const junk = (): string => r.pick(['', '1', '12;3', '?', '?25', '>', ' ', '1 ', '1?', ' 1', ';;;', '38;5', '2', ':', '2:3', '999', `${'1;'.repeat(40)}`]);
  const odd = (): string => r.pick(['é', '❯', '─', '日', '😀', '\u00a0', '\u200b', '\ufeff', '\x7f', '\x00', '\x07', '\r', '\n', '\t', '\b', '\x0e', '\x18', '\x1a', '\u0080', '\u0084', '\u0085', '\u0090', '\u0098', '\u009b', '\u009c', '\u009d', '\u009e', '\u009f', '\ud83d', '\ude00']);
  switch (r.next(10)) {
    case 0: return r.pick(['\x1b]', '\x1bP', '\x1b_', '\x1bX', '\x1b^', '\u009d', '\u0090', '\u009f', '\u0098', '\u009e']);              // a stray introducer
    case 1: return `${r.pick(['\x1b]', '\x1b]0;', '\x1bP', '\x1bPq', '\x1bP1$r', '\x1b_', '\x1bX', '\x1b^'])}${r.pick(WORDS)}${odd()}`;   // a string, not ended, with something odd in it
    case 2: return `\x1b[${junk()}${odd()}`;                                                                                              // a CSI broken by what cannot be in one
    case 3: return `\x1b[${junk()}`;                                                                                                      // a CSI with no final byte
    case 4: return `\x1b${r.pick(['', '(', '#', ' ', '%', '(('])}${odd()}`;                                                              // an escape broken the same way
    case 5: return r.pick(['\x1b', '\x1b\x1b', '\x1b\x1b[', '\x1b[\x1b[', '\x1b]\x1b]', '\x1bP\x1bP', '\x1b[2\x1b[J', '\x1b[\x18J', '\x1b[\x1aJ']);
    case 6: return odd();                                                                                                                 // a control or a lone surrogate, on its own
    case 7: return `${r.pick(['\u009b', '\x1b['])}${junk()}${r.pick(['m', 'H', 'J', 'K', 'h', 'l', 'r', 'b', 'A', '@', 'p', 'q', '~', '{', '|'])}`;   // any final byte after any parameters
    case 8: return `\x1bP${junk()}${odd()}${r.pick(WORDS)}`;                                                                             // a device string broken before its final byte
    default: return `${r.pick(['\x1b]0;t', '\x1b_x', '\x1bPq1'])}${r.pick(['\x07', '\x1b\\', '\u009c', '\x18', '\x1a', '\x1b', ''])}`; // a string ended every way there is, or not at all
  }
}

/** A scene, put on the screen one of the ways a renderer does. */
function drawScene(r: Gen, rows: readonly string[]): string {
  switch (r.next(4)) {
    case 0: return `\x1b[2J\x1b[H${rows.join('\r\n')}`;                                                    // clear, home, the rows
    case 1: return `\r\n${rows.join('\r\n')}`;                                                             // straight on from wherever it was
    case 2: return `\x1b[?25l${rows.map((row, i) => `\x1b[${i + 1};1H${row}\x1b[K`).join('')}\x1b[J`;     // by address, as a pseudo-console repaints
    default: return `\r\n\x1b[2K${rows.join('\x1b[0m\r\n\x1b[2K')}`;                                        // each row erased first
  }
}

function stream(r: Gen): { bytes: string; scene: string } {
  let bytes = '';
  const count = 2 + r.next(30);
  const wild = r.next(3);   // how much of it is malformed: none, some, most
  for (let i = 0; i < count; i++) bytes += r.next(3) < wild ? malformed(r) : wellFormed(r);
  const scene = r.pick(SCENES);
  bytes += drawScene(r, scene.rows);
  // Sometimes a stray piece comes AFTER the scene too: the last thing written is then inside a sequence, or is not.
  if (r.next(4) === 0) bytes += malformed(r);
  return { bytes, scene: scene.name };
}

/* ───────────────────────────── the comparison ───────────────────────────── */

interface Verdict { adrift: boolean; state: string; box: string }

function modelVerdict(model: TermScreen): Verdict {
  const read = readAgentScreen(model.glass(), OWN);
  return { adrift: model.adrift(), state: read.state, box: read.box };
}

/** Why this stream breaks a property, or null. */
function broken(model: Verdict, real: { ground: boolean; state: string; box: string }, reverseWrap: boolean): string | null {
  // P4. (Reverse wraparound is the one mode the model says it does not follow: once a backspace has gone where
  // only that mode takes it, the model is adrift until the terminal is reset, with xterm.js's parser in its ground state.)
  if (model.adrift !== !real.ground && !(reverseWrap && model.adrift)) return `P4: the model is ${model.adrift ? 'adrift' : 'not adrift'} and xterm.js's parser is ${real.ground ? 'in' : 'not in'} its ground state`;
  if (model.adrift) return null;
  if (model.state === 'clear' && real.state === 'asking') return 'P1: xterm.js shows a dialog and the model reads CLEAR';
  if (model.box === 'empty' && real.box !== 'empty') return `P2: the model's box is EMPTY and xterm.js's is ${real.box}`;
  if (model.box === 'own' && real.box !== 'own') return `P3: the model's box is OWN and xterm.js's is ${real.box}`;
  return null;
}

/** One stream through both. What xterm.js's screen reads as, and why the model breaks a property against it (or null). */
function compare(bytes: string, cols: number, rows: number): { why: string | null; real: string } {
  const model = new TermScreen(cols, rows);
  model.write(bytes);
  const real = xterm(cols, rows);
  xWrite(real, bytes);
  const read = readAgentScreen(xGlass(real), OWN);
  const ground = xGround(real);
  real.dispose();
  const reverseWrap = /(?:\x1b\[|\u009b)\?[0-9;]*45[;h]/.test(bytes);
  return { why: broken(modelVerdict(model), { ground, state: read.state, box: read.box }, reverseWrap), real: `${read.state}/${read.box}` };
}

const show = (bytes: string): string => JSON.stringify(bytes).slice(0, 1500);
const STREAMS = Math.max(1, Number(process.env['SCREEN_FUZZ_STREAMS']) || 1500);

describe('TermScreen against xterm.js 5.5, on streams no well-behaved program writes', () => {
  it('xterm.js loads with no window, and reads the reviewer\'s stream as he reported it', () => {
    const real = xterm(120, 34);
    const idle = ['● The build is green.', '', RULE, `❯${NB}`, RULE, '  ? for shortcuts'];
    const trust = SCENES.find((scene) => scene.name === 'trust')!.rows;
    const bytes = `\x1b[2J\x1b[H${idle.join('\r\n')}\x1b]\x1b[2J\x1b[H\x1b[1m${trust.join('\x1b[0m\r\n\x1b[1m')}\x1b[0m`;
    xWrite(real, bytes);
    expect(readAgentScreen(xGlass(real)).state).toBe('asking');
    expect(xGround(real)).toBe(true);
    // And the model, on the same bytes, now says the same. (Before the fix: `clear`, and a message was typed.)
    expect(compare(bytes, 120, 34)).toEqual({ why: null, real: 'asking/none' });
    const model = new TermScreen(120, 34);
    model.write(bytes);
    expect(model.lines()).toEqual(xGlass(real).lines);
  });

  it('EVERY STATE OF THE PARSER, given what it does not expect: the same screen as xterm.js, and adrift exactly when xterm.js is inside a sequence', () => {
    const states: Record<string, string> = {
      ground: '', escape: '\x1b', 'escape + intermediate': '\x1b(', 'escape + #': '\x1b#',
      'CSI entry': '\x1b[', 'CSI parameters': '\x1b[12;3', 'CSI private marker': '\x1b[?', 'CSI intermediate': '\x1b[1 ', 'CSI gone wrong (marker twice)': '\x1b[1?', 'CSI gone wrong (parameter after intermediate)': '\x1b[ 1',
      'C1 CSI': '\u009b', 'C1 CSI parameters': '\u009b2',
      OSC: '\x1b]', 'OSC with text': '\x1b]0;ti', 'C1 OSC': '\u009d',
      APC: '\x1b_', SOS: '\x1bX', PM: '\x1b^', 'C1 APC': '\u009f',
      'DCS entry': '\x1bP', 'DCS parameters': '\x1bP1;2', 'DCS intermediate': '\x1bP$', 'DCS gone wrong': '\x1bP1?', 'DCS gone wrong (parameter after intermediate)': '\x1bP$1', 'DCS text': '\x1bPq', 'C1 DCS': '\u0090'
    };
    const inputs = ['A', 'm', 'H', 'J', '1', ';', ':', '?', '>', ' ', '!', '$', '[', ']', 'P', '_', '\\', '\x07', '\r\n', '\t', '\b', '\x7f', '\x00', '\x0e', '\x18', '\x1a', '\x1b', '\x1b\\', '\x1b[', '\x1b]',
      'é', '❯', '─', '日', '😀', '\u00a0', '\u200b', '\ufeff', '\u0080', '\u0084', '\u0085', '\u0088', '\u0090', '\u0098', '\u009b', '\u009c', '\u009d', '\u009e', '\u009f', '\ud83d'];
    const tails = ['', 'xyz', ' ❯ 1. Yes', 'm', '2J', '\x07after', '\x1b\\after', '\r\nnext line'];
    const wrong: string[] = [];
    for (const [name, prefix] of Object.entries(states)) {
      for (const input of inputs) {
        for (const tail of tails) {
          const bytes = `first row\r\nsecond ${prefix}${input}${tail}`;
          const model = new TermScreen(40, 6);
          model.write(bytes);
          const real = xterm(40, 6);
          xWrite(real, bytes);
          const glass = xGlass(real);
          const same = JSON.stringify(model.lines()) === JSON.stringify(glass.lines);
          const drift = model.adrift() === !xGround(real);
          if (!same || !drift) wrong.push(`${name} + ${JSON.stringify(input)} + ${JSON.stringify(tail)}: model ${JSON.stringify(model.lines().filter(Boolean))} adrift=${model.adrift()}; xterm ${JSON.stringify(glass.lines.filter(Boolean))} ground=${xGround(real)}`);
          real.dispose();
        }
      }
    }
    expect(wrong.slice(0, 12)).toEqual([]);
    expect(wrong).toHaveLength(0);
  }, 120_000);

  it(`THE FUZZ: ${STREAMS} seeded streams of well-formed and malformed pieces, each ending in a dialog or a prompt box drawn as Claude Code draws it`, () => {
    const r = generator(0x51f15e);
    const failures: string[] = [];
    const seen = new Map<string, number>();
    for (let s = 0; s < STREAMS; s++) {
      const { bytes, scene } = stream(r);
      const [cols, rows] = r.pick([[80, 24], [120, 34], [100, 30], [62, 18]] as const);
      const { why, real } = compare(bytes, cols, rows);
      if (why) failures.push(`stream ${s} (${scene}, ${cols}x${rows}): ${why}\n    ${show(bytes)}`);
      // CONTROL: the generator is not drawing scenes nobody could read. Count what xterm.js made of each.
      seen.set(real, (seen.get(real) ?? 0) + 1);
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(failures).toHaveLength(0);
    if (STREAMS >= 1000) {
      // Every answer the rule turns on was reached on xterm.js's side, many times: a dialog, an empty box, the typed line, a draft.
      expect(seen.get('asking/none') ?? 0).toBeGreaterThan(40);
      expect(seen.get('clear/empty') ?? 0).toBeGreaterThan(40);
      expect(seen.get('clear/own') ?? 0).toBeGreaterThan(10);
      expect(seen.get('clear/draft') ?? 0).toBeGreaterThan(40);
    }
  }, 600_000);

  it('P5: the same bytes cut anywhere give the same screen, the same marks and the same answer to "adrift"', () => {
    const r = generator(0x2f6e2b1);
    for (let s = 0; s < 120; s++) {
      const { bytes } = stream(r);
      const whole = new TermScreen(80, 24);
      whole.write(bytes);
      const single = new TermScreen(80, 24);
      for (let i = 0; i < bytes.length; i++) single.write(bytes[i]!);
      const ragged = new TermScreen(80, 24);
      for (let i = 0; i < bytes.length;) { const n = 1 + r.next(9); ragged.write(bytes.slice(i, i + n)); i += n; }
      for (const cut of [single, ragged]) {
        expect(cut.glass(), show(bytes)).toEqual(whole.glass());
        expect(cut.adrift(), show(bytes)).toBe(whole.adrift());
        expect(cut.cursor(), show(bytes)).toEqual(whole.cursor());
      }
    }
  });
});
