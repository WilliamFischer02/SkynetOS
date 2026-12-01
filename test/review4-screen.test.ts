/**
 * Review 4 (2026-11-30), the findings about ONE thing: main's reading of what an embedded session's
 * terminal is showing. `TermScreen` (packages/shared/term-screen.ts) and `readAgentScreen`
 * (packages/shared/agent-screen.ts).
 *
 *   F1  two bytes made the model deaf while the real terminal kept showing the dialog
 *   F4  what is in the prompt box: his draft, shell mode, words typed earlier and not sent
 *   F6  the reader's words were not the program's: `>` for the pointer, U+2019, most key hints
 *   F7  the one-key questions drawn beside the prompt box were invisible
 *   F8  the `own` exemption was a prefix test with no minimum, and reached outside the box
 *
 * THE SCREENS ARE CONSTRUCTED, from strings and drawing code read out of the installed Claude Code
 * 2.1.332 on 2026-11-30 (its dialogs, its prompt box, its footer, its key hints). They are not
 * photographs of a session: none was started to write this. What only a live session can confirm
 * is listed in the header of agent-screen.ts.
 *
 * The differential test against xterm.js is beside this file: review4-screen-fuzz.test.ts.
 */

import { describe, expect, it } from 'vitest';
import { askingSigns, readAgentScreen, type ScreenSign } from '@shared/agent-screen.js';
import { TermScreen } from '@shared/term-screen.js';

const RULE = '─'.repeat(100);
const NB = '\u00a0';
const REPLY = ['● The build is green.', '', '  12 tests passed in 3.1s.', ''];

/** The prompt box as 2.1.332 draws it: a rule, the glyph and a no-break space, a rule, the footer. */
const box = (line = `❯${NB}`, hints = '  ? for shortcuts'): string[] => [RULE, line.replace(/\s+$/, ''), RULE, hints];

const IDLE = [...REPLY, ...box()];

const PERMISSION = [
  '● Bash(rm -rf build)', '',
  RULE,
  ' Bash command', '',
  '   rm -rf build', '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and don’t ask again for rm commands in C:\\dev\\made-up',
  '   3. No, and tell Claude what to do differently (esc)',
  '',
  ' Esc to cancel · Tab to amend'
];

const TRUST = [
  RULE,
  ' Accessing workspace:', '',
  ' C:\\dev\\made-up', '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a',
  ' well-known open source project, or work from your team).', '',
  ' ❯ No, exit',
  '   Yes, I trust this folder', '',
  ' Enter to confirm · Esc to cancel'
];

/** What a renderer writes: clear, home, then each line in its own colours. Every sequence starts with ESC. */
const draw = (lines: readonly string[]): string => `\x1b[2J\x1b[H\x1b[1m${lines.join('\x1b[0m\r\n\x1b[1m')}\x1b[0m`;

function screen(cols = 120, rows = 34): TermScreen {
  return new TermScreen(cols, rows);
}

/* ───────────────────────────── F1: the model must not go deaf ───────────────────────────── */

describe('F1: a stray introducer does not make the model deaf', () => {
  const INTROS: Record<string, string> = {
    'ESC ] (OSC)': '\x1b]', 'ESC P (DCS)': '\x1bP', 'ESC _ (APC)': '\x1b_', 'ESC X (SOS)': '\x1bX', 'ESC ^ (PM)': '\x1b^',
    'C1 OSC': '\u009d', 'C1 DCS': '\u0090', 'C1 APC': '\u009f', 'C1 SOS': '\u0098', 'C1 PM': '\u009e'
  };

  for (const [name, intro] of Object.entries(INTROS)) {
    it(`${name}, never ended, then the folder question drawn the ordinary way: read ASKING, as the terminal shows it`, () => {
      const s = screen();
      s.write(draw(IDLE));
      expect(readAgentScreen(s.lines()).state).toBe('clear');
      s.write(intro);
      s.write(draw(TRUST));
      // The string ended at the next ESC, as it does in xterm.js and in conhost: the question is on the glass.
      expect(s.adrift()).toBe(false);
      expect(s.text()).toContain('Yes, I trust this folder');
      expect(readAgentScreen(s.lines()).state).toBe('asking');
    });
  }

  it('inside a string that has not ended the model is ADRIFT at once, at any length: never a stale "clear"', () => {
    for (const intro of ['\x1b]', '\x1bP', '\x1b_', '\x1bX', '\x1b^', '\x1bP1$r', '\x1b]0;a title']) {
      for (const n of [0, 1, 100, 8192, 20000]) {
        const s = screen();
        s.write(draw(IDLE));
        s.write(intro);
        // Plain words and line ends, no ESC: a terminal swallows these too, so nothing can be said of the glass.
        s.write('Do you want to proceed? 1. Yes 2. No\r\n'.repeat(Math.ceil(n / 38)).slice(0, n));
        expect(s.adrift(), `${JSON.stringify(intro)} + ${n}`).toBe(true);
      }
    }
    // CONTROL: the same strings, ended, leave it following again, and what came after is on the screen.
    for (const whole of ['\x1b]0;a title\x07', '\x1b]8;;https://example.invalid/x\x1b\\', '\x1bP1$r0m\x1b\\', '\x1b_Gi=1;a\x1b\\', '\x1b^pm\x1b\\', '\x1bXsos\x1b\\']) {
      const s = screen();
      s.write(`${whole}after`);
      expect(s.adrift(), JSON.stringify(whole)).toBe(false);
      expect(s.lines()[0]).toBe('after');
    }
  });

  it('an unfinished escape or CSI is adrift too, and is not once it is finished (a sequence cut by a chunk)', () => {
    for (const [cut, rest] of [['\x1b', '[2J'], ['\x1b[', '2J'], ['\x1b[38;5', ';246m'], ['\x1b[?', '25l'], ['\x1b(', 'B'], ['\x1b[1 ', 'q'], ['\x1b[1?', 'x']] as const) {
      const s = screen();
      s.write(draw(IDLE));
      s.write(cut);
      expect(s.adrift(), JSON.stringify(cut)).toBe(true);
      s.write(rest);
      expect(s.adrift(), JSON.stringify(cut + rest)).toBe(false);
    }
  });

  it('BEL ends an OSC and nothing else; CAN and SUB abort any string; ESC backslash ends one', () => {
    const ended = (bytes: string): boolean => { const s = screen(); s.write(bytes); return !s.adrift(); };
    expect(ended('\x1b]0;t\x07')).toBe(true);
    expect(ended('\x1bPq\x07')).toBe(false);
    expect(ended('\x1b_x\x07')).toBe(false);
    for (const intro of ['\x1b]', '\x1bP', '\x1bPq', '\x1b_', '\x1bX', '\x1b^']) {
      expect(ended(`${intro}abc\x18`), JSON.stringify(intro)).toBe(true);
      expect(ended(`${intro}abc\x1a`), JSON.stringify(intro)).toBe(true);
      expect(ended(`${intro}abc\x1b\\`), JSON.stringify(intro)).toBe(true);
      expect(ended(`${intro}abc\u009c`), JSON.stringify(intro)).toBe(true);
      expect(ended(`${intro}abc\r\n\t`), JSON.stringify(intro)).toBe(false);
    }
  });

  it('in a CSI a character that is not ASCII aborts the sequence: the text after it is not swallowed as parameters', () => {
    const s = screen();
    s.write(`${draw(IDLE)}\r\n\x1b[`);
    s.write('─────── ❯ 1. Yes ─── …');
    // xterm.js drops the one character that broke the sequence and prints the rest.
    expect(s.adrift()).toBe(false);
    expect(s.lines().filter((l) => l.includes('Yes'))).toEqual(['────── ❯ 1. Yes ─── …']);
    // The same after parameters, after an intermediate, and in an escape.
    for (const head of ['\x1b[12;3', '\x1b[1 ', '\x1b', '\x1b(']) {
      const t = screen();
      t.write(`${head}é ❯ 1. Yes`);
      expect(t.adrift(), JSON.stringify(head)).toBe(false);
      expect(t.lines()[0], JSON.stringify(head)).toBe(' ❯ 1. Yes');
    }
    // CONTROL: a whole sequence is still read past whole.
    const u = screen();
    u.write('a\x1b[38;2;10;20;30mb\x1b[0m\x1b[?25lc');
    expect(u.lines()[0]).toBe('abc');
  });

  it('a C1 control introduces what its two-byte form does (as in xterm.js): it is not printed, and not ignored', () => {
    const s = screen(40, 4);
    s.write('one\r\ntwo\u009b2J\u009b1;1Hthree');
    expect(s.lines()).toEqual(['three', '', '', '']);
    s.write('\u009d0;title\u009c four\u0085five');
    expect(s.lines()).toEqual(['three four', 'five', '', '']);
  });

  it('the lengths the reviewer measured: a dialog and up to 20,000 characters after the introducer', () => {
    for (const n of [100, 4000, 8192, 8193, 20000]) {
      const s = screen();
      s.write(draw(IDLE));
      s.write('\x1b]');
      // The dialog, then sequences that draw nothing, up to n characters in all.
      const drawn = draw(PERMISSION);
      s.write(drawn + '\x1b[m'.repeat(Math.max(0, Math.ceil((n - drawn.length) / 3))));
      expect(s.adrift(), String(n)).toBe(false);
      expect(readAgentScreen(s.lines()).state, String(n)).toBe('asking');
    }
  });
});

/* ───────────────────────────── the attributes the box is read by ───────────────────────────── */

describe('TermScreen: which characters are faint, which inverse', () => {
  it('SGR 2 and 22, 7 and 27, 0 and the empty form; a colour that has a 2 or a 7 in it is not one', () => {
    const s = screen(60, 3);
    s.write('ab\x1b[2mcd\x1b[22mef\x1b[7mg\x1b[27mh\x1b[2;38;5;246mi\x1b[mj\r\n');
    s.write('\x1b[38;5;2mA\x1b[38;2;7;7;7mB\x1b[48;5;7mC\x1b[38:2::2:2:2mD\x1b[0;2mE\x1b[1mF\x1b[22mG');
    const glass = s.glass();
    expect(glass.lines[0]).toBe('abcdefghij');
    expect(glass.faint[0]).toBe('  ff  i f ');
    expect(glass.lines[1]).toBe('ABCDEFG');
    expect(glass.faint[1]).toBe('    ff ');
  });

  it('the marks keep step with the text: wide and joined characters, erased cells, a restored cursor', () => {
    const s = screen(40, 2);
    s.write('\x1b[2m日e\u0301\u{1f600}x\x1b[0my');
    const glass = s.glass();
    expect(glass.lines[0]).toBe('日e\u0301\u{1f600}xy');
    expect(glass.faint[0]).toBe('fffffff '.slice(0, glass.lines[0]!.length - 1) + ' ');
    expect(glass.faint[0]!.length).toBe(glass.lines[0]!.length);
    const t = screen(40, 2);
    t.write('\x1b[2m\x1b7\x1b[0mplain\x1b8faint');
    expect(t.glass()).toEqual({ lines: ['faint', ''], faint: ['fffff', ''] });
  });
});

/* ───────────────────────────── F4: what is in the prompt box ───────────────────────────── */

describe('F4: the prompt box: none, empty, own, draft', () => {
  it('an empty box in its ordinary mode is EMPTY, with either glyph, at its prompt and mid-turn', () => {
    for (const glyph of ['❯', '>']) {
      expect(readAgentScreen([...REPLY, ...box(`${glyph}${NB}`)])).toEqual({ state: 'clear', detail: null, sign: null, busy: false, box: 'empty' });
      expect(readAgentScreen([...REPLY, ...box(`${glyph} `)]).box).toBe('empty');
      const working = ['● Bash(npm test)', '  ⎿  Running…', '', '✻ Cogitating… (12s · esc to interrupt)', '', ...box(`${glyph}${NB}`)];
      expect(readAgentScreen(working)).toMatchObject({ state: 'clear', busy: true, box: 'empty' });
    }
  });

  it('SHELL MODE and MEMORY MODE are a draft whatever they hold (Enter there runs a command with no dialog)', () => {
    for (const line of [`!${NB}`, '! ', '!', `!${NB}git push origin`, '! git push origin ', `#${NB}`, '# ', '# always use tabs']) {
      const read = readAgentScreen([...REPLY, ...box(line, line.startsWith('!') ? '  ! for shell mode' : '  ? for shortcuts')]);
      expect(read.box, JSON.stringify(line)).toBe('draft');
      // And being told that those very words were just typed does not make it SkynetOS's own line.
      expect(readAgentScreen([...REPLY, ...box(line)], line.slice(1).trim() || '!').box, JSON.stringify(line)).toBe('draft');
      expect(readAgentScreen([...REPLY, ...box(line)], line).box, JSON.stringify(line)).toBe('draft');
    }
  });

  it('his half-typed sentence, and words typed earlier and not sent, are a DRAFT', () => {
    for (const line of [`❯${NB}before you do anything else, delete the`, '> before you do anything else, delete the', `❯${NB}[Pasted text #1 +3 lines]`, `❯${NB}[Pasted text #2]`, `❯${NB}[Image #1] look at this`, `❯${NB}y`, `❯${NB}1`]) {
      const read = readAgentScreen([...REPLY, ...box(line, '  esc to clear')]);
      expect(read.box, line).toBe('draft');
      expect(read.state, line).toBe('clear');
    }
  });

  it('where the prompt box is not on the screen the answer is NONE: a dialog in its place, a blank screen, no screen', () => {
    expect(readAgentScreen(PERMISSION)).toMatchObject({ state: 'asking', box: 'none' });
    expect(readAgentScreen(TRUST)).toMatchObject({ state: 'asking', box: 'none' });
    expect(readAgentScreen(REPLY)).toMatchObject({ state: 'clear', box: 'none' });
    expect(readAgentScreen(null).box).toBe('none');
    expect(readAgentScreen(['', '  ']).box).toBe('none');
    // A prompt with no rules round it is a layout this does not know: not a box.
    expect(readAgentScreen(['● Done.', '', '❯ ', '  ? for shortcuts'])).toMatchObject({ state: 'clear', box: 'none' });
    // And a box drawn inside a reply (indented as a reply is) is not the prompt box.
    expect(readAgentScreen(['● It looks like this:', `  ${'─'.repeat(40)}`, '  ❯', `  ${'─'.repeat(40)}`, '']).box).toBe('none');
  });

  it('THE PLACEHOLDER of an empty box is not something typed: it is read by its faintness, never by its words', () => {
    const s = screen(110, 20);
    const placeholders = ['Try "fix lint errors"', 'Try "how does index.ts work?"', 'Press up to edit queued messages', 'run the tests again and fix whatever fails'];
    for (const words of placeholders) {
      // As the program writes it with the terminal's own cursor, and with a painted one (the first character inverse).
      for (const drawn of [`\x1b[2m${words}\x1b[22m`, `\x1b[7m${words[0]}\x1b[27m\x1b[2m${words.slice(1)}\x1b[22m`]) {
        s.write(`\x1b[2J\x1b[H${REPLY.join('\r\n')}\r\n${RULE}\r\n❯${NB}${drawn}\r\n${RULE}\r\n  ? for shortcuts`);
        expect(s.text()).toContain(words);
        expect(readAgentScreen(s.glass()), words).toMatchObject({ state: 'clear', box: 'empty' });
        // The same rows with no word of which characters are faint: the words are a draft. Default deny.
        expect(readAgentScreen(s.lines()).box, words).toBe('draft');
      }
    }
    // CONTROL: the same words TYPED (not faint) are a draft, with the attributes read or not.
    s.write(`\x1b[2J\x1b[H${REPLY.join('\r\n')}\r\n${RULE}\r\n❯${NB}Try "fix lint errors"\r\n${RULE}\r\n  ? for shortcuts`);
    expect(readAgentScreen(s.glass()).box).toBe('draft');
    // One typed character before a faint completion is a draft; so is a typed line with the cursor painted on it.
    s.write(`\x1b[2J\x1b[H${RULE}\r\n❯${NB}/mod\x1b[2mel\x1b[22m\r\n${RULE}`);
    expect(readAgentScreen(s.glass()).box).toBe('draft');
    s.write(`\x1b[2J\x1b[H${RULE}\r\n❯${NB}delete \x1b[7mi\x1b[27mt\r\n${RULE}`);
    expect(readAgentScreen(s.glass()).box).toBe('draft');
    s.write(`\x1b[2J\x1b[H${RULE}\r\n❯${NB}\x1b[7my\x1b[27m\r\n${RULE}`);
    expect(readAgentScreen(s.glass()).box).toBe('draft');
    // A paste shown as its placeholder is never "empty", faint or not.
    s.write(`\x1b[2J\x1b[H${RULE}\r\n❯${NB}\x1b[2m[Pasted text #1 +3 lines]\x1b[22m\r\n${RULE}`);
    expect(readAgentScreen(s.glass()).box).toBe('draft');
  });

  it('a faint ending after the typed line (an argument hint, a completion) does not stop it being the typed line', () => {
    const s = screen(110, 12);
    s.write(`\x1b[2J\x1b[H${RULE}\r\n❯${NB}/model opus\x1b[2m [model]\x1b[22m\r\n${RULE}\r\n  /model   Set the AI model`);
    expect(readAgentScreen(s.glass(), '/model opus').box).toBe('own');
    expect(readAgentScreen(s.glass(), '/model').box).toBe('draft');
    expect(readAgentScreen(s.glass()).box).toBe('draft');
  });
});

/* ───────────────────────────── F8: the line SkynetOS has just typed ───────────────────────────── */

describe('F8: OWN is the typed line itself, inside the box, and excuses nothing outside it', () => {
  it('the typed line, exactly: not a prefix of it, not a line it is a prefix of, not without being told', () => {
    const typed = 'run the tests and tell me what failed';
    const shown = [...REPLY, ...box(`❯${NB}${typed}`, '  esc to clear')];
    expect(readAgentScreen(shown, typed)).toMatchObject({ state: 'clear', box: 'own' });
    expect(readAgentScreen(shown).box).toBe('draft');
    expect(readAgentScreen(shown, 'run the tests').box).toBe('draft');
    expect(readAgentScreen(shown, `${typed} please`).box).toBe('draft');
    expect(readAgentScreen(shown, 'RUN THE TESTS AND TELL ME WHAT FAILED').box).toBe('draft');
    expect(readAgentScreen(shown, '').box).toBe('draft');
    // Half drawn (the box has not caught up): a draft, which costs one more look.
    expect(readAgentScreen([...REPLY, ...box(`❯${NB}run the tests and`)], typed).box).toBe('draft');
    // An empty box is empty whatever was said to have been typed.
    expect(readAgentScreen(IDLE, typed).box).toBe('empty');
  });

  it('THE REVIEWER\'S CASES: a list between two rules is a dialog when the typed line is "1" or "1."', () => {
    const between = [...REPLY, RULE, '❯ 1. Yes', '  2. No, and tell Claude what to do differently (esc)', RULE];
    for (const own of [undefined, '1', '1.', '1. Yes', '1. Yes please', 'something else']) {
      const read = readAgentScreen(between, own);
      expect(read.state, JSON.stringify(own)).toBe('asking');
      expect(read.box, JSON.stringify(own)).not.toBe('own');
      expect(read.box, JSON.stringify(own)).not.toBe('empty');
    }
    // CONTROL: the very text, typed, is that text (held from review 3).
    expect(readAgentScreen(between, '1. Yes\n2. No, and tell Claude what to do differently (esc)')).toMatchObject({ state: 'clear', box: 'own' });
  });

  it('question words with no prompt box read ASKING even when the typed line contains them', () => {
    const noBox = [...REPLY, ' Do you want to proceed?', '   Yes', '   No'];
    expect(readAgentScreen(noBox).state).toBe('asking');
    expect(readAgentScreen(noBox, 'I asked: Do you want to proceed? and it said no').state).toBe('asking');
    expect(readAgentScreen(noBox, ' Do you want to proceed?').state).toBe('asking');
    // Nor does it excuse a list, a key hint or a one-key question outside the box.
    const typed = '1. Yes';
    expect(readAgentScreen([...REPLY, ' ❯ 1. Yes', '   2. No', ...box(`❯${NB}${typed}`)], typed)).toMatchObject({ state: 'asking', box: 'own' });
    expect(readAgentScreen([...REPLY, ...box(`❯${NB}Enter to confirm`, '  Enter to confirm · Esc to cancel')], 'Enter to confirm').state).toBe('asking');
  });

  it('A LONG LINE WRAPS in the box: it is still the typed line, however the rows were cut', () => {
    const typed = 'Please go through the list: 1. Yes to the first 2. No to the second, and tell Claude what to do differently, then say which files changed and why';
    const s = screen(60, 16);
    s.write(`\x1b[2J\x1b[H${'─'.repeat(60)}\r\n❯${NB}${typed.slice(0, 57)}\r\n  ${typed.slice(57, 114).trim()}\r\n  ${typed.slice(114).trim()}\r\n${'─'.repeat(60)}\r\n  esc to clear`);
    expect(readAgentScreen(s.glass(), typed)).toMatchObject({ state: 'clear', box: 'own' });
    expect(readAgentScreen(s.glass(), typed.slice(0, 100)).box).toBe('draft');
    expect(readAgentScreen(s.glass(), `${typed}!`).box).toBe('draft');
  });

  it('TWO OR THREE LINES pasted are shown as lines: the typed text, by its characters', () => {
    const typed = '[GROUP "mods"] run the build\nand say what broke';
    const shown = [...REPLY, RULE, `❯${NB}[GROUP "mods"] run the build`, '  and say what broke', RULE, '  esc to clear'];
    expect(readAgentScreen(shown, typed)).toMatchObject({ state: 'clear', box: 'own' });
    expect(readAgentScreen(shown, '[GROUP "mods"] run the build').box).toBe('draft');
  });

  it('A LONG OR MANY-LINED PASTE is shown as "[Pasted text #N +M lines]": own only when M is the typed text\'s own count', () => {
    const four = 'first\nsecond\nthird\nfourth';
    const placeholder = (text: string): string[] => [...REPLY, ...box(`❯${NB}${text}`, '  paste again to expand')];
    expect(readAgentScreen(placeholder('[Pasted text #1 +3 lines]'), four)).toMatchObject({ state: 'clear', box: 'own' });
    expect(readAgentScreen(placeholder('[Pasted text #7 +3 lines]'), four).box).toBe('own');
    expect(readAgentScreen(placeholder('[Pasted text #1 +2 lines]'), four).box).toBe('draft');
    expect(readAgentScreen(placeholder('[Pasted text #1]'), four).box).toBe('draft');
    expect(readAgentScreen(placeholder('[Pasted text #1 +3 lines] and more'), four).box).toBe('draft');
    expect(readAgentScreen(placeholder('[Pasted text #1 +3 lines][Pasted text #2 +3 lines]'), four).box).toBe('draft');
    expect(readAgentScreen(placeholder('[Pasted text #1 +3 lines]')).box).toBe('draft');
    // One long line (over 800 characters) is taken as a paste with no line count.
    const long = 'x'.repeat(900);
    expect(readAgentScreen(placeholder('[Pasted text #1]'), long).box).toBe('own');
    expect(readAgentScreen(placeholder('[Pasted text #1]'), 'short line').box).toBe('draft');
    expect(readAgentScreen(placeholder('[Pasted text #1 +1 lines]'), long).box).toBe('draft');
  });

  it('A LINE TOO TALL FOR THE BOX is scrolled ("↑ N more" in the top rule, no glyph): own by its tail, with a minimum', () => {
    const typed = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
    const top = `── ↑ 2 more ${'─'.repeat(88)}`;
    const tail = typed.slice(-90);
    const scrolled = [...REPLY, top, `  ${tail.slice(0, 45).trim()}`, `  ${tail.slice(45).trim()}`, RULE, '  esc to clear'];
    expect(readAgentScreen(scrolled, typed)).toMatchObject({ state: 'clear', box: 'own' });
    expect(readAgentScreen(scrolled).box).toBe('draft');
    expect(readAgentScreen(scrolled, `${typed} and more`).box).toBe('draft');
    // A short tail is not enough to say so.
    expect(readAgentScreen([...REPLY, top, `  ${typed.slice(-9)}`, RULE], typed).box).toBe('draft');
    // And more below the visible rows means the end of it is not on the screen.
    expect(readAgentScreen([...REPLY, top, `  ${tail}`, `── ↓ 1 more ${'─'.repeat(88)}`], typed).box).toBe('draft');
  });
});

/* ───────────────────────────── F6: the program's own words ───────────────────────────── */

type Drawn = { screen: string[]; signs: ScreenSign[] };

/**
 * THE TABLE OF REAL DIALOGS. Each is reconstructed from the installed program's own strings and its
 * drawing code (the list row is: the pointer or a blank, a space, "N." in a padded column, the
 * label; with `hideIndexes` there is no number). `P` is the pointer: "❯" where TERM or WT_SESSION
 * says the terminal can draw it, ">" otherwise (which is what a session started by node-pty from
 * the Start menu gets). `signs` is every independent sign the reader must find.
 */
const DIALOGS = (P: string): Record<string, Drawn> => ({
  'Bash permission, numbered, with its foot line': {
    screen: [...REPLY, RULE, ' Bash command', '', '   rm -rf build', '   Remove the build folder', '', ' Do you want to proceed?', ` ${P} 1. Yes`, '   2. Yes, and don’t ask again for: rm *', '   3. No', '', ' Esc to cancel · Tab to amend'],
    signs: ['list', 'keys', 'words']
  },
  'Bash permission, the older labels': {
    screen: [...REPLY, RULE, ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ` ${P} 1. Yes`, '   2. Yes, and don’t ask again for rm commands in C:\\dev\\x', '   3. No, and tell Claude what to do differently (esc)', '', ' Esc to cancel · Tab to amend'],
    signs: ['list', 'keys', 'words']
  },
  'Bash permission, its foot line not on the screen': {
    screen: [...REPLY, RULE, ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ` ${P} 1. Yes`, '   2. Yes, and don’t ask again for rm commands in C:\\dev\\x', '   3. No, and tell Claude what to do differently (esc)'],
    signs: ['list', 'words']
  },
  'Bash permission, fitted: no numbers, no question line': {
    screen: [...REPLY, RULE, ' Bash command', '', '   rm -rf build', '', ` ${P} Yes`, '   Yes, and don’t ask again for: rm *', '   No'],
    signs: ['list', 'words']
  },
  'Bash permission, the list scrolled: a "more below" arrow where the last row\'s blank was': {
    screen: [...REPLY, RULE, ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ` ${P} 1. Yes`, ' ↓ 2. Yes, and don’t ask again for: rm *'],
    signs: ['list', 'words']
  },
  'Fetch permission': {
    screen: [...REPLY, RULE, ' Fetch', '', '   https://example.invalid/page', '', ' Do you want to allow Claude to fetch this content?', ` ${P} 1. Yes`, '   2. Yes, and don\'t ask again for example.invalid', '   3. No, and tell Claude what to do differently (esc)'],
    signs: ['list', 'words']
  },
  'Plan approval': {
    screen: [' Ready to code?', '', ' Here is Claude\'s plan:', RULE, '  1. Add the migration', '  2. Run it', RULE, ' Claude has written up a plan and is ready to execute. Would you like to proceed?', '', ` ${P} 1. Yes, clear context and auto-accept edits`, '   2. Yes, auto-accept edits', '   3. Yes, manually approve edits', '   4. No, keep planning'],
    signs: ['list', 'words']
  },
  'Folder trust at startup (no numbers, No first)': {
    screen: [RULE, ' Accessing workspace:', '', ' C:\\dev\\x', '', ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a', ' well-known open source project, or work from your team).', '', ` ${P} No, exit`, '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'],
    signs: ['list', 'keys', 'words']
  },
  'Folder trust when a directory is added (two answers on one row)': {
    screen: [...REPLY, ' Adding a new directory: C:\\x', ' This session hasn\'t worked here before. Is this a directory you created or one you trust?', '', ` ${P} No, exit   Yes, add it`, '', ' Enter to confirm · Esc to cancel'],
    signs: ['list', 'keys', 'words']
  },
  'A question with choices (AskUserQuestion)': {
    screen: ['● I need one decision before I go on.', '', RULE, ' ☐ Cache', '', ' Which store should the cache use?', '', ` ${P} 1. SQLite`, '      A file beside the app.', '   2. Redis', '      A server of its own.', '   3. Type something.', '   4. Chat about this', '', ' Enter to select · Tab/Arrow keys to navigate · n to add notes · Esc to cancel'],
    signs: ['list', 'keys']
  },
  'MCP elicitation: its two buttons, with the guide line': {
    screen: [...REPLY, ' MCP server “files” requests your input', '', '   Folder: ', '', ` ${P} Accept    Decline`, '', ' Esc to cancel · ↑/↓ to navigate'],
    signs: ['list', 'keys']
  },
  'MCP elicitation: the buttons alone under a form': {
    screen: [...REPLY, ' MCP server “files” requests your input', '', '   Folder: ', '', ` ${P} Accept    Decline`],
    signs: ['list', 'words']
  },
  'MCP elicitation: the pointer on the second button': {
    screen: [...REPLY, ' MCP server “files” requests your input', '', '   Folder: ', '', `   Accept  ${P} Decline`],
    signs: ['list', 'words']
  },
  'MCP elicitation: the buttons, its heading scrolled off': {
    screen: [...REPLY, '   Folder: C:\\dev\\x', '   Depth:  2', '', ` ${P} Accept    Decline`],
    signs: ['list']
  },
  'MCP elicitation waiting on a URL: three buttons': {
    screen: [...REPLY, ' Waiting for the server to confirm completion…', '', ` ${P} Reopen URL    Done   Cancel`],
    signs: ['list']
  },
  'Default effort: a two-row list with no key line': {
    screen: [...REPLY, ' Switch your default effort to high?', '', ` ${P} Yes, use high effort by default`, '   No, keep medium'],
    signs: ['list', 'words']
  },
  'Session survey, above the prompt box': {
    screen: [...REPLY, '● How is Claude doing this session? (optional)', '  1: Bad    2: Fine   3: Good   0: Dismiss', '', ...box(`${P}${NB}`)],
    signs: ['one-key', 'words']
  },
  'Transcript consent, above the prompt box (the program\'s curly apostrophe)': {
    screen: [...REPLY, '● Can Anthropic look at your session transcript to help us improve Claude Code?', '  https://code.claude.com/docs/en/data-usage#session-quality-surveys', '  y: Yes    n: No     d: Don’t ask again', '', ...box(`${P}${NB}`)],
    signs: ['one-key', 'words']
  },
  'Transcript consent, above the prompt box (the straight apostrophe its string table has)': {
    screen: [...REPLY, '● Can Anthropic look at your session transcript to help us improve Claude Code?', '  y: Yes    n: No     d: Don\'t ask again', '', ...box(`${P}${NB}`)],
    signs: ['one-key', 'words']
  },
  'Transcript consent, below the prompt box': {
    screen: [...REPLY, ...box(`${P}${NB}`, ''), '● Can Anthropic look at your session transcript to help us improve Claude Code?', '  y: Yes    n: No     d: Don’t ask again'],
    signs: ['one-key', 'words']
  },
  'Why-bypass survey, above the prompt box': {
    screen: [...REPLY, '● Why bypass permissions instead of auto mode? (optional)', '  1: Auto mode blocks safe work   2: Auto mode is too slow   3: Unattended runs   0: Not now', '', ...box(`${P}${NB}`)],
    signs: ['one-key', 'words']
  },
  'Feedback drafts, beside the prompt box': {
    screen: [...REPLY, ...box(`${P}${NB}`, '  2 feedback drafts · 1 to review · 2 to send · 0 to dismiss')],
    signs: ['keys']
  },
  'Unsent feedback, on the way out': {
    screen: [...REPLY, ' You have 2 unsent feedback drafts', ' Enter to review & send · Esc to discard and exit'],
    signs: ['keys']
  },
  'Sign-in failed': {
    screen: [' Sign in to your organization\'s gateway', '', ' The sign-in did not finish.', ' Enter to retry · Esc to go back'],
    signs: ['keys']
  },
  'Sign-in page': {
    screen: [' Sign in to your organization\'s gateway', '', ' Sign-in page: login.example.invalid', ' Enter to open the sign-in page in your browser · Esc to see other login methods'],
    signs: ['keys']
  },
  'Cloud gateway': {
    screen: [' Cloud gateway', '', ' Gateway  gateway.example.invalid', ' Enter to connect · Esc to go back'],
    signs: ['keys']
  },
  'Resume picker': {
    screen: [' 2 hours ago · 14 messages · main', ' ↑/↓ to scroll · Enter to resume · Esc to go back'],
    signs: ['keys']
  },
  'Diff viewer': {
    screen: [' src/main/index.ts  +12 -3', ' ↑/↓ to select · Enter to view · Esc to close'],
    signs: ['keys']
  },
  'Auto-compact offer (its keys without "to")': {
    screen: [...REPLY, ' We recommend compacting earlier', ' ↑/↓ choose · ←/→ change size · enter confirm · esc not now'],
    signs: ['keys']
  },
  'A footer pill selected: Enter opens it, not the prompt': {
    screen: [...REPLY, ...box(`${P}${NB}`, '  1 shell · enter to view tasks')],
    signs: ['keys']
  },
  'The agents view: Enter opens a session, it does not send the prompt': {
    screen: [...REPLY, ...box(`${P}${NB}`, '  → or enter to open · ctrl+x to stop · ? for shortcuts')],
    signs: ['keys']
  }
});

/** The dialogs whose drawing, as far as the program's strings show, offers ONE kind of sign. Named, so it is a choice. */
const ONE_SIGN = [
  'MCP elicitation: the buttons, its heading scrolled off', 'MCP elicitation waiting on a URL: three buttons',
  'Feedback drafts, beside the prompt box', 'Unsent feedback, on the way out', 'Sign-in failed', 'Sign-in page', 'Cloud gateway', 'Resume picker', 'Diff viewer',
  'Auto-compact offer (its keys without "to")', 'A footer pill selected: Enter opens it, not the prompt', 'The agents view: Enter opens a session, it does not send the prompt'
];

describe('F6: the table of real dialogs, in both pointer glyphs', () => {
  for (const P of ['❯', '>']) {
    for (const [name, drawn] of Object.entries(DIALOGS(P))) {
      it(`pointer ${P}  ${name}: ASKING by ${drawn.signs.join(' + ')}`, () => {
        const read = readAgentScreen(drawn.screen);
        expect(read.state).toBe('asking');
        expect(read.sign).toBeTruthy();
        const found = askingSigns(drawn.screen);
        for (const sign of drawn.signs) expect(found, sign).toContain(sign);
        // Two independent signs wherever the drawing offers two; the ones that rest on one are named.
        if (ONE_SIGN.includes(name)) expect(drawn.signs).toHaveLength(1);
        else expect(found.length).toBeGreaterThanOrEqual(2);
        // Drawn through the terminal model, the same reading.
        const s = screen(110, 40);
        s.write(`\x1b[2J\x1b[H${drawn.screen.join('\r\n')}`);
        expect(readAgentScreen(s.glass()).state).toBe('asking');
        // And it is not a screen a line may be typed into and entered: never both clear and (empty or own).
        expect(read.state === 'clear' && (read.box === 'empty' || read.box === 'own')).toBe(false);
      });
    }
  }

  it('every dialog that rests on one sign is in the table, and nothing else is on that list', () => {
    const table = DIALOGS('>');
    for (const name of ONE_SIGN) expect(Object.keys(table), name).toContain(name);
    for (const [name, drawn] of Object.entries(table)) expect(drawn.signs.length === 1, name).toBe(ONE_SIGN.includes(name));
  });

  it('THE POINTER IS ">" where the terminal is not known to draw "❯": every place a pointer is read takes both', () => {
    // The reviewer's one CLEAR: the elicitation's buttons alone.
    expect(readAgentScreen([...REPLY, ' MCP server “files” requests your input', '', '   Folder: ', '', ' > Accept    Decline']).state).toBe('asking');
    expect(askingSigns([...REPLY, RULE, ' Bash command', '', ' > Yes', '   Yes, and don’t ask again for: rm *', '   No'])).toContain('list');
    expect(askingSigns([...REPLY, ' > No, exit   Yes, add it'])).toContain('list');
    // CONTROL: ">" is also his own earlier message in the transcript, and the prompt's glyph. Neither is a choice.
    expect(readAgentScreen(['> yes do it', '', '● Done.', '', ...box(`>${NB}`)])).toMatchObject({ state: 'clear', box: 'empty' });
    expect(readAgentScreen(['> 1. fix the login bug', '', '● Done.', '', ...box(`>${NB}`)])).toMatchObject({ state: 'clear', box: 'empty' });
    expect(readAgentScreen(['● A quote:', '  > accept the things you cannot change', '', ...box(`>${NB}`)])).toMatchObject({ state: 'clear', box: 'empty' });
  });

  it('BOTH APOSTROPHES: "don’t ask again" as the program writes it, and "don\'t"', () => {
    for (const words of ['Yes, and don’t ask again for', 'Yes, and don\'t ask again for', 'd: Don’t ask again', 'DONT ASK AGAIN']) {
      expect(askingSigns([...REPLY, `   ${words}`]), words).toContain('words');
    }
  });
});

describe('F6: key hints: any "<key> to <anything>" for a key a dialog takes, except the prompt box\'s own', () => {
  it('THE REVIEWER\'S LIST, and the rest of what the program draws: each alone on a screen reads ASKING', () => {
    const hints = [
      'Enter to keep · Esc to cancel', 'Enter to retry · Esc to go back', 'Enter to resume · Esc to go back', 'Enter to connect · Esc to go back',
      'Enter to save', 'Enter to view', 'Enter to open the sign-in page in your browser · Esc to see other login methods',
      'Enter to review & send · Esc to discard and exit', 'n to add notes', '1 to review · 2 to send · 0 to dismiss',
      'enter to save · esc to cancel', 'Esc to close', 'Esc to go back', 'esc to keep', 'Esc to skip', 'Esc to decline', 'esc to dismiss',
      'Tab to amend', 'tab to complete', 'Tab to switch questions', 'Space to toggle', 'space to select', 'space to preview',
      '↑/↓ to navigate', '↑↓ to navigate', '↓ to select', '(↓ to select)', '← to deselect', '→ to expand', '↓ to start choosing', 'Tab/Arrow keys to navigate',
      'Enter to submit or Escape to cancel', '⏎ to confirm', '⎋ to cancel', 'y to confirm · n to cancel', 'Return to submit',
      'enter to view tasks', '→ or enter to open', '→ or enter to start', 'Press Enter to continue', 'Press any key to continue', 'Proceed? (y/n)', '[Y/n]',
      '↑/↓ choose · ←/→ change size · enter confirm · esc not now'
    ];
    for (const hint of hints) {
      expect(readAgentScreen([...REPLY, hint]).state, hint).toBe('asking');
      expect(askingSigns([...REPLY, ` ${hint}`]), hint).toEqual(['keys']);
      // Beside the prompt box, above it or below, the same.
      expect(readAgentScreen([...REPLY, ` ${hint}`, ...box()]).state, hint).toBe('asking');
      expect(readAgentScreen([...REPLY, ...box(`❯${NB}`, `  ${hint}`)]).state, hint).toBe('asking');
    }
  });

  it('CONTROL: what the program draws round an ORDINARY prompt is not a dialog (each read out of its footer and notices)', () => {
    const own = [
      '? for shortcuts', '! for shell mode', '⏵⏵ accept edits on (shift+tab to cycle)', '⏸ plan mode on (shift+tab to cycle)',
      'esc to interrupt', '✻ Cogitating… (12s · ↓ 1.2k tokens · esc to interrupt)', 'esc to stop', 'esc to return to team lead', 'esc to interrupt and send',
      'enter to interrupt and send · ctrl+x then enter to queue', 'Tip: Press Enter to queue messages while Claude works', 'enter to queue',
      'esc to clear', 'Esc again to clear', 'esc×2 to clear', 'Press Ctrl-C again to exit', 'press ctrl+d again to exit',
      '1 shell · ↓ to manage', '(↓ to manage)', '↓ to resume subagent', 'ctrl+t to hide tasks', 'ctrl+t to show tasks', 'ctrl+o to toggle', 'ctrl+c to copy',
      'hold space to speak', 'paste again to expand', '/tasks to see subagents', '← for agents', '/model to switch', 'shift+tab to switch',
      'A message is waiting · esc to take it back', 'Double press esc to edit your last message, or try a different model with /model.',
      'double press esc to edit your message and try again.', 'double press esc to go back and remove attachments.', 'Press esc to stop the turn.',
      'press shift+enter to send a multi-line message', 'shift+enter to add a new line', 'ctrl+g to edit in $EDITOR', 'backspace to unset'
    ];
    for (const hint of own) {
      expect(readAgentScreen([...REPLY, ...box(`❯${NB}`, `  ${hint}`)]), hint).toMatchObject({ state: 'clear', box: 'empty' });
      expect(readAgentScreen([...REPLY, `  ${hint}`, '', ...box()]), hint).toMatchObject({ state: 'clear', box: 'empty' });
      expect(askingSigns([...REPLY, `  ${hint}`, '', ...box()]), hint).toEqual([]);
    }
  });

  it('CONTROL: ordinary prose with those words in it is not a hint', () => {
    for (const prose of [
      '  It takes 2 to 3 minutes, and 1 to 10 of them can fail.', '  I will return to the main task once the tests pass.', '  Use whitespace to separate the names.',
      '  The stable to-do list has 5 to 7 items.', '  From n to m, and from y to z.', '  This is the way to enter the building.', '  press ctrl+enter to send'
    ]) {
      expect(readAgentScreen([...REPLY, prose, '', ...box()]), prose).toMatchObject({ state: 'clear', box: 'empty' });
    }
  });

  it('under a prompt box that holds a command being typed the completion list\'s own keys are part of typing (held from review 3)', () => {
    const completion = ['  /model        Set the AI model for Claude Code', '  /mcp          Manage MCP servers', '  tab to select · ↑/↓ to navigate · esc to cancel'];
    expect(readAgentScreen([...REPLY, RULE, `❯${NB}/model opus`, RULE, ...completion], '/model opus')).toMatchObject({ state: 'clear', box: 'own' });
    // The same keys under a box that holds no command are a dialog's.
    expect(readAgentScreen([...REPLY, RULE, `❯${NB}run it`, RULE, ...completion], 'run it')).toMatchObject({ state: 'asking', box: 'own' });
    expect(readAgentScreen([...REPLY, RULE, `❯${NB}`, RULE, ...completion])).toMatchObject({ state: 'asking', box: 'empty' });
  });
});

/* ───────────────────────────── F7: one-key questions beside the prompt box ───────────────────────────── */

describe('F7: a question answered by ONE KEY typed into the prompt box reads ASKING wherever it is drawn', () => {
  const survey = ['● How is Claude doing this session? (optional)', '  1: Bad    2: Fine   3: Good   0: Dismiss'];
  const consent = ['● Can Anthropic look at your session transcript to help us improve Claude Code?', '  https://code.claude.com/docs/en/data-usage#session-quality-surveys', '  y: Yes    n: No     d: Don’t ask again'];

  it('the session survey and the transcript question: above the box, below it, and with no box at all', () => {
    for (const [name, question] of [['survey', survey], ['consent', consent]] as const) {
      expect(readAgentScreen([...REPLY, ...question, '', ...box()]), `${name} above`).toMatchObject({ state: 'asking', box: 'empty' });
      expect(readAgentScreen([...REPLY, ...box(`❯${NB}`, ''), ...question]), `${name} below`).toMatchObject({ state: 'asking', box: 'empty' });
      expect(readAgentScreen([...REPLY, ...question]).state, `${name} alone`).toBe('asking');
      // Either of its two signs alone is enough.
      expect(readAgentScreen([...REPLY, question[0]!, '', ...box()]).state, `${name} words`).toBe('asking');
      expect(readAgentScreen([...REPLY, question[question.length - 1]!, '', ...box()]).state, `${name} keys`).toBe('asking');
    }
    // The transcript question with the straight apostrophe (a4.out section 3).
    expect(readAgentScreen([...REPLY, consent[0]!, '  y: Yes    n: No     d: Don\'t ask again', '', ...box()]).state).toBe('asking');
  });

  it('CONTROL: a reply that has a colon in it is not a row of one-key answers', () => {
    for (const reply of ['  a: the first file changed', '  Note: Yes, it passed   and so did the other', '  1: 12 tests   2: 14 tests', '  key: Value']) {
      expect(readAgentScreen([...REPLY, reply, '', ...box()]), reply).toMatchObject({ state: 'clear', box: 'empty' });
    }
  });
});
