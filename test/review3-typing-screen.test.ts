/**
 * Review 3 (2026-11-30), finding F1/F2's root: A HOOK IS NOT A WITNESS THAT IT IS SAFE TO TYPE.
 *
 * The witness is the terminal's own screen. Two pure things are held here:
 *
 *   TermScreen        (packages/shared/term-screen.ts) what the terminal is SHOWING, from the bytes
 *                     written to it. Not the tail of the output: a dialog drawn and erased is gone
 *                     from the screen and still in the tail.
 *   readAgentScreen   (packages/shared/agent-screen.ts) ONE function: is Claude Code asking
 *                     something on that screen? asking, clear, or unreadable ("cannot tell", which
 *                     every caller treats as a refusal).
 *
 * The screens below are CONSTRUCTED for the test from the words Claude Code 2.1.332 draws (its
 * dialogs' own strings, read out of the installed program on 2026-11-30: "Do you want to proceed?",
 * "Yes, and don't ask again for", "tell Claude what to do differently", "Would you like to
 * proceed?", "No, keep planning", "Yes, I trust this folder", "No, exit", "Tab/Arrow keys to
 * navigate", "? for shortcuts", "esc to interrupt", and a prompt box that is a rule above and a rule
 * below). They are not photographs of a live session: no session was started to write this test.
 */

import { describe, expect, it } from 'vitest';
import { SCREEN_ASKS, SCREEN_ASKS_TRUST, SCREEN_REGION_LINES, readAgentScreen } from '@shared/agent-screen.js';
import { plainTail, screenQuestion } from '@shared/agent-state.js';
import { TermScreen } from '@shared/term-screen.js';

const RULE = '─'.repeat(100);

/** The prompt box, with `typed` in it, and the hints under it. */
const box = (typed = '', hints = '  ? for shortcuts'): string[] => [RULE, `❯ ${typed}`.trimEnd(), RULE, hints];

const REPLY = ['● The build is green.', '', '  12 tests passed in 3.1s.', ''];

const IDLE = [...REPLY, ...box()];
const WORKING = ['● Bash(npm test)', '  ⎿  Running…', '', '✻ Cogitating… (12s · ↓ 1.2k tokens · esc to interrupt)', '', ...box()];

const PERMISSION = [
  '● Bash(npm test)', '  ⎿  Running…', '',
  RULE,
  ' Bash command', '',
  '   npm test',
  '   Run the unit tests', '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  "   2. Yes, and don't ask again for npm test commands in C:\\dev\\made-up",
  '   3. No, and tell Claude what to do differently (esc)'
];

const QUESTION = [
  '● I need one decision before I go on.', '',
  RULE,
  ' ☐ Cache', '',
  ' Which store should the cache use?', '',
  ' ❯ 1. SQLite',
  '      A file beside the app.',
  '   2. Redis',
  '      A server of its own.',
  '   3. Type something.',
  '   4. Chat about this', '',
  ' Enter to select · Tab/Arrow keys to navigate · Esc to cancel'
];

const PLAN = [
  ' Ready to code?', '',
  ' Here is Claude\'s plan:',
  RULE,
  '  1. Add the migration',
  '  2. Run it',
  RULE,
  ' Claude has written up a plan and is ready to execute. Would you like to proceed?', '',
  ' ❯ 1. Yes, and auto-accept edits',
  '   2. Yes, and manually approve edits',
  '   3. No, keep planning'
];

const TRUST_START = [
  RULE,
  ' Accessing workspace:', '',
  ' C:\\dev\\made-up', '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a',
  ' well-known open source project, or work from your team).', '',
  ' ❯ No, exit',
  '   Yes, I trust this folder', '',
  ' Enter to confirm · Esc to cancel'
];

/** As test/agent-state.test.ts holds it: the words of the add-a-folder question, flattened. */
const TRUST_ADD = ['Adding a new directory: C:\\x This session hasn\'t worked here before. Is this a directory you created or one you trust? ❯ No, exit   Yes, add it Enter to confirm · Esc to cancel'];

const ALLOW_FETCH = [RULE, ' Fetch', '', '   https://example.invalid/page', '', ' Do you want to allow Claude to fetch this content?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for example.invalid", '   3. No, and tell Claude what to do differently (esc)'];

/* ───────────────────────────── the screen model ───────────────────────────── */

/** Draw frames the way a redrawing renderer does: erase the lines of the last frame, write the next. */
function redraw(screen: TermScreen, frames: readonly (readonly string[])[]): string {
  let raw = '';
  let before = 0;
  for (const frame of frames) {
    let out = '';
    for (let i = 0; i < before; i++) out += `\x1b[2K${i < before - 1 ? '\x1b[1A' : ''}`;
    if (before) out += '\x1b[G';
    out += frame.join('\r\n');
    screen.write(out);
    raw += out;
    before = frame.length;
  }
  return raw;
}

describe('TermScreen: what the terminal is showing, not what was once written to it', () => {
  it('prints, wraps at the last column, and scrolls when the last row is full', () => {
    const s = new TermScreen(10, 3);
    s.write('abcdefghijKLM\r\nrow2\r\nrow3\r\nrow4');
    expect(s.lines()).toEqual(['row2', 'row3', 'row4']);
    const w = new TermScreen(10, 3);
    w.write('abcdefghijKLM');
    expect(w.lines()).toEqual(['abcdefghij', 'KLM', '']);
    expect(w.cursor()).toEqual({ x: 3, y: 1 });
  });

  it('follows the cursor: text placed by address, a line erased, a character run erased', () => {
    const s = new TermScreen(40, 5);
    s.write('\x1b[2J\x1b[H\x1b[3;5Hhello\x1b[1;1Htop\x1b[3;5H\x1b[2Xyy\x1b[5;1Hlast line\x1b[5;6H\x1b[K');
    expect(s.lines()).toEqual(['top', '', '    yyllo', '', 'last']);
    s.write('\x1b[3;1H\x1b[2K');
    expect(s.lines()[2]).toBe('');
  });

  it('a cursor-forward where a space would be leaves the space (how ConPTY writes words)', () => {
    const s = new TermScreen(60, 2);
    s.write('\x1b[38;5;214mAdding\x1b[1Ca\x1b[1Cnew\x1b[1Cdirectory:\x1b[0m\x1b]0;a title\x07 trust?');
    expect(s.lines()[0]).toBe('Adding a new directory: trust?');
  });

  it('A DIALOG DRAWN AND THEN ERASED IS NOT ON THE SCREEN, though it is still in the tail of the output', () => {
    const s = new TermScreen(110, 30);
    const raw = redraw(s, [IDLE, PERMISSION, IDLE]);
    expect(s.text()).not.toContain('Do you want to proceed?');
    expect(s.lines().filter(Boolean)).toEqual(IDLE.filter(Boolean));
    // The old way of reading (the tail with its escape codes removed) still holds the dialog's words.
    expect(plainTail(raw)).toContain('Do you want to proceed?');
    // And while it IS up, the screen says so.
    const up = new TermScreen(110, 30);
    redraw(up, [IDLE, PERMISSION]);
    expect(up.text()).toContain('❯ 1. Yes');
    expect(up.text()).not.toContain('? for shortcuts');
  });

  it('the same bytes give the same screen however they are cut: a sequence split across two writes is one sequence', () => {
    const bytes = `\x1b[2J\x1b[H${PERMISSION.join('\r\n')}\x1b[1;1H\x1b[2K\x1b]8;;https://example.invalid\x1b\\link\x1b]8;;\x1b\\ \u{1f600} e\u0301 日本\x1b[5;3H\x1b[1P\x1b[2@`;
    const whole = new TermScreen(110, 20);
    whole.write(bytes);
    const pieces = new TermScreen(110, 20);
    for (const ch of bytes) pieces.write(ch);
    const halves = new TermScreen(110, 20);
    for (let i = 0; i < bytes.length; i += 7) halves.write(bytes.slice(i, i + 7));
    expect(pieces.lines()).toEqual(whole.lines());
    expect(halves.lines()).toEqual(whole.lines());
    expect(whole.lines()[0]).toBe('link \u{1f600} e\u0301 日本');
  });

  it('the alternate screen is another screen: what was on the main one comes back when it is left', () => {
    const s = new TermScreen(40, 4);
    s.write('main one\r\nmain two\x1b[?1049h\x1b[Hpager text');
    expect(s.lines()).toEqual(['pager text', '', '', '']);
    s.write('\x1b[?1049l');
    expect(s.lines()).toEqual(['main one', 'main two', '', '']);
    expect(s.cursor()).toEqual({ x: 8, y: 1 });
  });

  it('insert and delete of lines, a scroll region, reverse index and repeat are followed', () => {
    const s = new TermScreen(12, 5);
    s.write('a\r\nb\r\nc\r\nd\r\ne');
    s.write('\x1b[2;1H\x1b[1L');
    expect(s.lines()).toEqual(['a', '', 'b', 'c', 'd']);
    s.write('\x1b[1M');
    expect(s.lines()).toEqual(['a', 'b', 'c', 'd', '']);
    s.write('\x1b[2;4r\x1b[4;1H\nz');
    expect(s.lines()).toEqual(['a', 'c', 'd', 'z', '']);
    s.write('\x1b[r\x1b[1;1H\x1bMtop');
    expect(s.lines()).toEqual(['top', 'a', 'c', 'd', 'z']);
    s.write('\x1b[5;1H\x1b[2K-\x1b[5b');
    expect(s.lines()[4]).toBe('------');
  });

  it('a wide character overwritten in half leaves no half behind', () => {
    const s = new TermScreen(10, 1);
    s.write('日本語\x1b[1;2Hx');
    expect(s.lines()[0]).toBe(' x本語');
    s.write('\x1b[1;4HZ');
    expect(s.lines()[0]).toBe(' x Z語');
  });

  it('a resize keeps what is beside the cursor, and a size that is no size is brought inside', () => {
    const s = new TermScreen(20, 6);
    s.write('1\r\n2\r\n3\r\n4');
    s.resize(20, 3);
    expect(s.lines()).toEqual(['2', '3', '4']);
    s.resize(4, 5);
    expect(s.lines()).toEqual(['2', '3', '4', '', '']);
    s.write('\r\nabcdefgh');
    expect(s.lines()).toEqual(['2', '3', '4', 'abcd', 'efgh']);
    const odd = new TermScreen(Number.NaN, -4);
    odd.write('hello');
    expect(odd.rows).toBe(1);
    expect(odd.cols).toBe(2);
  });

  it('a title is read past; a string sequence that never ends leaves the screen ADRIFT, which is said', () => {
    const s = new TermScreen(40, 2);
    s.write('before\x1b]0;a window title\x07 after');
    expect(s.lines()[0]).toBe('before after');
    expect(s.adrift()).toBe(false);
    s.write(`\x1b]52;c;${'A'.repeat(9000)}`);
    expect(s.adrift()).toBe(true);
    // Everything written meanwhile was read past: the grid still shows what it showed, and must not be believed.
    s.write('\r\nDo you want to proceed?');
    expect(s.text()).not.toContain('Do you want');
    s.write('\x07');
    expect(s.adrift()).toBe(false);
  });

  it('whatever bytes a session writes, the model does not throw and stays a grid of its own size (it runs in main)', () => {
    // A fixed generator, so a failure can be run again: escapes, controls, digits, wide and joined characters, and sizes changing under it.
    let seed = 0x2f6e2b1;
    const next = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    const bits = ['\x1b', '[', ']', '?', ';', ':', '\x07', '\x1b\\', '\r', '\n', '\b', '\t', '\x1b[', '\x1b]', '\x1bP', '\x1b(', '\x1bM', '\x1bD', '\x1b7', '\x1b8', '\x1bc',
      'H', 'J', 'K', 'L', 'M', 'P', 'X', '@', 'S', 'T', 'r', 'm', 'h', 'l', 'b', 'd', 'G', 'A', 'B', 'C', 'D', 's', 'u', '1049', '999999999', '0', '7', '25',
      'a', 'Z', ' ', '❯', '─', '日', '\u{1f600}', 'é', '‍', '\ud83d', '\ude00', '\x00', '\x7f', '\x9b', '\x18'];
    for (let run = 0; run < 40; run++) {
      const s = new TermScreen(2 + next(60), 1 + next(30));
      for (let i = 0; i < 400; i++) {
        let chunk = '';
        for (let k = 0; k <= next(8); k++) chunk += bits[next(bits.length)]!;
        expect(() => s.write(chunk)).not.toThrow();
        if (next(50) === 0) s.resize(2 + next(90), 1 + next(40));
      }
      const lines = s.lines();
      expect(lines).toHaveLength(s.rows);
      for (const line of lines) expect(typeof line).toBe('string');
      const at = s.cursor();
      expect(at.x >= 0 && at.x < s.cols && at.y >= 0 && at.y < s.rows).toBe(true);
      // And whatever it shows can be read: asking, clear, or unreadable, never a throw.
      expect(['asking', 'clear', 'unreadable']).toContain(readAgentScreen(lines).state);
    }
  });

  it('an unknown or private sequence is read past whole, never printed', () => {
    const s = new TermScreen(40, 1);
    s.write('a\x1b[?2004h\x1b[?25l\x1b[>4;2m\x1b[1 q\x1b[38:2::10:20:30m\x1b(B\x1b=\x1bPq#0;2;0;0;0\x1b\\b');
    expect(s.lines()[0]).toBe('ab');
  });
});

/* ───────────────────────────── the read ───────────────────────────── */

describe('readAgentScreen: is Claude Code asking something on this screen?', () => {
  it('a permission dialog, a question with choices, a plan to approve, a folder to trust, a fetch to allow: ASKING', () => {
    for (const [name, screen] of Object.entries({ PERMISSION, QUESTION, PLAN, TRUST_START, TRUST_ADD, ALLOW_FETCH })) {
      const read = readAgentScreen(screen);
      expect(read.state, name).toBe('asking');
      expect(read.sign, name).toBeTruthy();
      // The same screen as one text, as it comes from the terminal.
      expect(readAgentScreen(screen.join('\n')).state, name).toBe('asking');
    }
    expect(readAgentScreen(PERMISSION).sign).toBe('❯ 1. Yes');
  });

  it('what the tab says: the folder question names its highlighted NO; no other dialog is told "press down for yes"', () => {
    expect(readAgentScreen(TRUST_START).detail).toBe(SCREEN_ASKS_TRUST);
    expect(readAgentScreen(TRUST_ADD).detail).toBe(SCREEN_ASKS_TRUST);
    for (const screen of [PERMISSION, QUESTION, PLAN, ALLOW_FETCH]) expect(readAgentScreen(screen).detail).toBe(SCREEN_ASKS);
    // A reply far above that happens to say "trust?" does not turn a permission dialog into the folder question.
    const above = ['● Is it a project you created or one you trust? Enter to confirm.', ...Array.from({ length: 14 }, () => '  more of the reply'), ...PERMISSION];
    expect(readAgentScreen(above).detail).toBe(SCREEN_ASKS);
    // Nor do those words inside the dialog itself (a command that prints them): "press down for yes" there
    // would pick a permission prompt's SECOND answer. The folder question is its words and its own keys.
    const inside = PERMISSION.map((line) => (line === '   rm -rf build' || line === '   npm test' ? '   echo "a project you created or one you trust?"' : line));
    expect(inside.join('\n')).toContain('one you trust');
    expect(readAgentScreen(inside)).toMatchObject({ state: 'asking', detail: SCREEN_ASKS });
  });

  it('at its prompt, and mid-turn with the prompt box showing: CLEAR; and mid-turn reads as busy', () => {
    // RESTATED (review 4): the reading now also says what the prompt box holds (`box`). Here it is there and empty;
    // the dialog stands in its place, so there it is `none`. test/review4-screen.test.ts holds the rest of `box`.
    expect(readAgentScreen(IDLE)).toEqual({ state: 'clear', detail: null, sign: null, busy: false, box: 'empty' });
    expect(readAgentScreen(WORKING)).toEqual({ state: 'clear', detail: null, sign: null, busy: true, box: 'empty' });
    expect(readAgentScreen(PERMISSION).busy).toBe(false);
    expect(readAgentScreen(PERMISSION).box).toBe('none');
  });

  it('NO SCREEN, A BLANK ONE, OR SOMETHING THAT IS NOT ONE: unreadable, which is not "clear"', () => {
    for (const not of [null, undefined, '', '   \n \n', [], ['', '   ']]) {
      const read = readAgentScreen(not as never);
      expect(read.state, JSON.stringify(not)).toBe('unreadable');
      expect(read.busy).toBe(false);
    }
    expect(readAgentScreen([1, 2] as never).state).toBe('unreadable');
    expect(readAgentScreen({ length: 1 } as never).state).toBe('unreadable');
  });

  it('WHAT IS TYPED IN THE PROMPT BOX IS NOT A QUESTION: his draft, or the line just typed, whatever it says', () => {
    for (const typed of ['1. Yes, do it', 'Do you want to proceed with the migration? (y/n)', 'yes', 'press Enter to confirm, Esc to cancel', 'Would you like to proceed?']) {
      const read = readAgentScreen([...REPLY, ...box(typed, '  esc to clear')], typed);
      expect(read.state, typed).toBe('clear');
      // And the same without being told what was typed: the box is the box.
      expect(readAgentScreen([...REPLY, ...box(typed, '  esc to clear')]).state, typed).toBe('clear');
    }
    // A long line wraps inside the box.
    const long = ['❯ Please go through the list: 1. Yes to the first', '  2. No to the second, and tell Claude what to do differently'];
    const wrapped = [...REPLY, RULE, ...long, RULE, '  esc to clear'];
    expect(readAgentScreen(wrapped, 'Please go through the list: 1. Yes to the first 2. No to the second, and tell Claude what to do differently').state).toBe('clear');
  });

  it('a LIST OF CHOICES between two rules is a dialog, not a draft: unless it is the very line SkynetOS just typed', () => {
    const numbered = [...REPLY, RULE, '❯ 1. Yes', '  2. No', RULE];
    expect(readAgentScreen(numbered).state).toBe('asking');
    const own = '1. Yes\n2. No';
    const pasted = [...REPLY, RULE, '❯ 1. Yes', '  2. No', RULE, '  esc to clear'];
    expect(readAgentScreen(pasted, own).state).toBe('clear');
    expect(readAgentScreen(pasted, 'something else entirely').state).toBe('asking');
    const words = [...REPLY, RULE, '❯ No, exit', '  Yes, add it', RULE];
    expect(readAgentScreen(words).state).toBe('asking');
  });

  it('THE WORDS OF A QUESTION in an agent\'s own reply are a reply while the prompt box is showing, and a dialog when it is not', () => {
    const prose = ['● I can run the migration now.', '', '  Would you like to proceed? Do you want to keep the old table?', ''];
    expect(readAgentScreen([...prose, ...box()]).state).toBe('clear');
    // The same words with no prompt box under them: something stands where the box was.
    expect(readAgentScreen(prose).state).toBe('asking');
    // His own earlier message, echoed above with the prompt's glyph, is not a choice.
    expect(readAgentScreen(['❯ yes do it', '', '● Done.', '', ...box()]).state).toBe('clear');
    expect(readAgentScreen(['❯ 1. fix the login bug', '', '● Done.', '', ...box()]).state).toBe('clear');
  });

  it('GENEROUS: a list with a pointer, or a key hint, counts anywhere near the foot of the screen, prompt box or not', () => {
    // A dialog that leaves the prompt box showing (Claude Code has some): above it, or below.
    const above = ['● Working on it.', '', ' Continue in a project?', ' ❯ 1. Use the existing project', '   2. Cancel', '', ...box()];
    expect(readAgentScreen(above).state).toBe('asking');
    const below = [...REPLY, ...box('', '  Continuing automatically at 3pm · Esc to cancel')];
    expect(readAgentScreen(below).state).toBe('asking');
    for (const hint of ['Enter to confirm · Esc to cancel', 'Press Enter to continue', 'Showing detailed transcript · dialog waiting', 'Proceed? (y/n)', '↑/↓ to navigate · enter to select', 'Space to toggle · Enter to submit', 'Waiting for permission…']) {
      expect(readAgentScreen([...REPLY, hint, ...box()]).state, hint).toBe('asking');
      expect(readAgentScreen([...REPLY, ...box('', `  ${hint}`)]).state, hint).toBe('asking');
    }
    // Known cost of being generous, held so it is not a surprise: a reply that QUOTES a dialog's list reads as asking.
    expect(readAgentScreen(['● The dialog looked like this:', '  ❯ 1. Yes', '    2. No', '', ...box()]).state).toBe('asking');
  });

  it('the prompt box\'s own hints are not a dialog\'s', () => {
    // Every one of these is a "<key> to <action>" the 2.1.332 program prints round its prompt, not in a dialog.
    for (const hints of [
      '  ? for shortcuts', '  esc to clear', '  ⏵⏵ accept edits on (shift+tab to cycle)', '  ! for shell mode',
      '  ctrl+x to stop · ? for shortcuts', '  /model to switch', '  ctrl+o to toggle',
      '  double press esc to go back and remove attachments.', '  shift+tab to switch', '  hold space to speak', '  esc to interrupt and send',
      '  Tip: Press Enter to queue messages while Claude is working', '  press shift+enter to send a multi-line message'
    ]) {
      expect(readAgentScreen([...REPLY, ...box('', hints)]).state, hints).toBe('clear');
      expect(readAgentScreen([...REPLY, hints, ...box()]).state, hints).toBe('clear');
    }
    expect(readAgentScreen(WORKING).state).toBe('clear');
    /*
     * RESTATED (review 4, F6). Two rows of this list were pinned as CLEAR and are now ASKING:
     *   "→ or enter to open"            is the agents view's footer, not an ordinary prompt's: Enter there
     *                                   opens a session, it does not send what is typed.
     *   "double press esc to go back"   is not a string of the 2.1.332 program at all. What it prints after an
     *                                   attachment that was too large is "double press esc to go back and
     *                                   remove attachments." (kept above); "Esc to go back" alone is the foot of
     *                                   its sign-in and resume dialogs ("Enter to retry · Esc to go back").
     * The rule is now: any "<key> to <anything>" for a key a dialog takes is a dialog's, except the hints listed
     * at OWN_HINTS in agent-screen.ts. The header's old claim that the action list had been checked against
     * every hint in the program was not true (a3.out section 4).
     */
    for (const hints of ['  → or enter to open · ctrl+x to stop · ? for shortcuts', '  double press esc to go back', '  Enter to retry · Esc to go back']) {
      expect(readAgentScreen([...REPLY, ...box('', hints)]).state, hints).toBe('asking');
      expect(readAgentScreen([...REPLY, hints, ...box()]).state, hints).toBe('asking');
    }
  });

  it('a command being typed: the completion list Claude Code draws under the prompt box is part of typing, not a dialog', () => {
    const completion = ['  /model        Set the AI model for Claude Code', '  /mcp          Manage MCP servers', '  tab to select · ↑/↓ to navigate · esc to cancel'];
    const typing = [...REPLY, RULE, '❯ /mod', RULE, ...completion];
    expect(readAgentScreen(typing).state).toBe('clear');
    expect(readAgentScreen([...REPLY, RULE, '❯ /model opus', RULE, ...completion], '/model opus').state).toBe('clear');
    expect(readAgentScreen([...REPLY, RULE, '❯ @src/ma', RULE, '  src/main/index.ts', '  enter to select'], '@src/ma').state).toBe('clear');
    // The same hints under a prompt box that holds no command are a dialog's.
    expect(readAgentScreen([...REPLY, RULE, '❯ run it', RULE, ...completion]).state).toBe('asking');
    // And a list with a pointer and a second choice is a dialog wherever it stands, a command typed or not.
    expect(readAgentScreen([...REPLY, RULE, '❯ /model', RULE, ' ❯ 1. Yes', '   2. No']).state).toBe('asking');
  });

  it('with no rules round the prompt (a layout it does not know) a typed line is still a typed line', () => {
    expect(readAgentScreen(['● Done.', '', '❯ ', '  ? for shortcuts']).state).toBe('clear');
    expect(readAgentScreen(['● Done.', '', '❯ run the tests', '  esc to clear']).state).toBe('clear');
    const typed = 'do you want to keep the old API? I would';
    expect(readAgentScreen(['● Done.', '', `❯ ${typed}`, '  esc to clear'], typed).state).toBe('clear');
    // There the words of a question in a reply DO read as asking: said in the report, and safe.
    expect(readAgentScreen(['● Would you like to proceed?', '', '❯ ', '  ? for shortcuts']).state).toBe('asking');
  });

  it('only the foot of a tall screen is read: a dialog quoted a hundred lines up is history', () => {
    const tall = [...PERMISSION, ...Array.from({ length: SCREEN_REGION_LINES + 5 }, (_, i) => `  line ${i}`), ...box()];
    expect(readAgentScreen(tall).state).toBe('clear');
    // But a dialog is at the foot, with blank rows under it or none.
    expect(readAgentScreen([...Array.from({ length: 60 }, () => '  filler'), ...PERMISSION, '', '', '']).state).toBe('asking');
  });

  it('END TO END: drawn into a terminal and read off it, asking exactly while the dialog is up', () => {
    const term = new TermScreen(110, 34);
    const raw = redraw(term, [IDLE]);
    expect(readAgentScreen(term.lines()).state).toBe('clear');
    const more = redraw(term, [IDLE, PERMISSION]);
    expect(readAgentScreen(term.lines()).state).toBe('asking');
    // Answered: the dialog is erased and the prompt box is back.
    const gone = new TermScreen(110, 34);
    const all = redraw(gone, [IDLE, PERMISSION, WORKING]);
    expect(readAgentScreen(gone.lines())).toMatchObject({ state: 'clear', busy: true });
    // The tail of the same output, read the old way, cannot tell the three apart from its words.
    expect(plainTail(all)).toContain('Do you want to proceed?');
    expect(screenQuestion(plainTail(raw + more))).toBeNull();
    // A screen adrift is not read at all by whoever holds it (agent-pty.ts asks `adrift()` first).
    gone.write(`\x1b]0;${'x'.repeat(9000)}`);
    expect(gone.adrift()).toBe(true);
  });
});
