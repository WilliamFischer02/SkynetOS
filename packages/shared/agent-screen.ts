/**
 * What is the session's terminal showing: is Claude Code ASKING something, and what is in its
 * prompt box?
 *
 * ONE function, `readAgentScreen`, and it is the witness `sendToAgent` (src/main/services/agent-pty.ts)
 * asks before it types a character and again before it presses Enter. A hook can say a session is
 * waiting, and a hook can be forged; the screen is drawn by the session itself into a pseudo-console
 * SkynetOS holds (term-screen.ts), and nothing but that session's own console can draw on it.
 *
 * TWO ANSWERS IN ONE READING, and the rule they are for. SkynetOS types a line only when the screen
 * is `clear` AND the box is `empty`; it presses Enter only when the screen is `clear` AND the box is
 * `own`. Default deny: a screen it does not understand gets nothing typed and nothing entered.
 *
 * `state`
 *   asking       something on the screen takes an answer: a permission dialog, a question with
 *                choices, a plan to approve, a folder to trust, a picker, a survey beside the
 *                prompt. Generous on purpose: a false "asking" costs a refusal he can read; a false
 *                "clear" presses Enter on a prompt.
 *   clear        the screen was read and nothing on it looks like a question.
 *   unreadable   there is no screen, it is blank, or it could not be followed. NOT "clear".
 *
 * `box`
 *   none         the prompt box is not on the screen (a dialog stands in its place, or the layout
 *                is one this does not know).
 *   empty        it is there, in its ordinary mode, with nothing typed in it.
 *   own          it holds the line SkynetOS has just typed (`own`), and nothing else.
 *   draft        anything else is in it, OR it is in shell mode (`!`) or memory mode (`#`),
 *                whatever it holds: Enter there runs a command, with no dialog. (2.1.332 has the
 *                shell mode only; `#` was a mode of earlier versions and is refused the same.)
 * A false `empty` or a false `own` is the dangerous error; a false `none` or `draft` is a refusal.
 *
 * THE PROMPT BOX, as Claude Code 2.1.332 draws it (read out of the installed program, 2026-11-30):
 * a rule; then the glyph ("❯", or ">" where the terminal is not known to draw it, or "!" in shell
 * mode) with a no-break space and what is typed, continuation rows under it indented by two; then
 * a rule; then a row or more of footer. The rules and the glyph start at the left edge (a reply is
 * indented by two, so a box drawn inside a reply is not one). The top rule can carry words (the
 * effort, an agent's name, "↑ 3 more" when a tall draft has scrolled; the glyph is then not drawn),
 * the bottom rule "↓ 2 more".
 *   An EMPTY box is not blank. It shows a placeholder: `Try "fix lint errors"` before the first
 *   message, "Press up to edit queued messages", a suggested next prompt after a turn. The program
 *   draws all of these FAINT (and the first character inverse when it paints its own cursor), and
 *   what is typed plain. So empty is read by the attributes `TermScreen.glass()` carries, never by
 *   the words: every character after the glyph is faint, bar a leading inverse one. Given rows with
 *   no attributes (a plain array of lines), any text in the box is a draft.
 *   OWN is the typed line itself: the characters shown that are not faint are, spacing apart, exactly
 *   the characters of `own`. Not a prefix of it either way (a box still drawing reads `draft`, and
 *   costs one more look). A long line wraps over several rows: still exactly its characters. A paste
 *   of more than two line breaks, or of more than 800 characters, is shown as
 *   "[Pasted text #N +M lines]" (no "+M lines" when it has none): own when that is ALL the box
 *   holds and M is the typed text's own count. A draft too tall for the box is scrolled, with "↑ N
 *   more" in the top rule: own when what is visible is the END of the typed line, at least
 *   `OWN_TAIL_MIN` characters of it, and nothing is below. `own` excuses nothing outside the box.
 *
 * WHAT COUNTS AS ASKING (the words Claude Code 2.1.332 draws):
 *   a list with a pointer   the row Enter would take has the pointer ("❯" or ">") and another
 *                           choice stands beside it: `> 1. Yes` with another numbered row,
 *                           `> No, exit` over `Yes, I trust this folder`, or two answers on one row
 *                           with the pointer before either (`Accept  > Decline`);
 *   a key hint              ANY "<key> to <anything>" whose key is one a dialog takes: Enter,
 *                           Return, Esc, Tab, Space, an arrow, and (where a hint begins) a digit,
 *                           y or n. Also its bare form ("enter confirm · esc not now"), "(y/n)",
 *                           "Press Enter", "dialog waiting". EXCEPT what the program draws round an
 *                           ordinary prompt, listed at `OWN_HINTS` below, each read out of its
 *                           footer and its notices;
 *   one-key answers         `1: Bad   2: Fine   0: Dismiss`, `y: Yes   n: No`: the surveys drawn
 *                           beside the prompt box, answered by that one character typed into it;
 *   the words of a survey   "How is Claude doing this session?", "Can Anthropic look at your
 *                           session transcript": wherever they are, above the box or below;
 *   the words of a question "Do you want to proceed?", "Would you like to proceed?", "Is this a
 *                           directory you created or one you trust?", "don’t ask again" (either
 *                           apostrophe), a row that begins "Yes, " or "No, ". These are also what
 *                           an agent writes in an ordinary reply, so they count only where a reply
 *                           cannot be: when the prompt box is not on the screen, or below it.
 *
 * WHAT IT DOES NOT READ AS ASKING. What is typed in the prompt box, whatever it says ("1. Yes, do
 * it" in the box is a sentence, not a choice), UNLESS the rows between the two rules are themselves
 * a list with a pointer and are not the very line SkynetOS typed: that is a dialog drawn between
 * two rules. And, while a command or a mention is being typed (`/model`, `@file`), the key hints
 * and question words UNDER the box: that is where the completion list is.
 *
 * WHAT IT CANNOT RECOGNISE, said plainly.
 *   - A dialog drawn while the prompt box is also showing and empty, with no list pointer, no key
 *     hint, no one-key row and none of the survey wordings. The box then reads `empty` and the
 *     screen `clear`.
 *   - A dialog that shows only key hints or question words, under a prompt box that holds the
 *     command SkynetOS has just typed.
 *   - A picker whose rows are neither numbered nor begin with an answer word (the resume list, the
 *     model list in some forms) is not read as a LIST; it is read by its key hints if it has any,
 *     and it stands in place of the prompt box, so the box is `none`.
 *   - Words dictated by voice and not yet settled are drawn faint, like a placeholder: a box holding
 *     only those reads `empty`. So would any draft the program chose to draw faint.
 *   - One typed character with the painted cursor ON it and a faint completion after it reads
 *     `empty` (it cannot be told from a placeholder's first character).
 *   - Modes of the box other than shell are not told apart: Vim's NORMAL mode, a history search.
 *     What is typed there is taken as commands or as a search; the box then does not hold the typed
 *     line, so it reads `draft` and Enter is not pressed. The words were still typed.
 *   - A prompt box left on the screen ABOVE a dialog (a frame that was not erased) is read as the
 *     box if the dialog under it is short. The dialog still reads asking by its own signs, if it
 *     has any this knows.
 *   - A reply that quotes a dialog's list, a hint or a survey reads as asking until it scrolls away,
 *     and so does his own earlier message when it begins with an answer word and its next row does
 *     too (the pointer ">" is also the transcript's mark for what he typed). A refusal, never a key.
 *   - Screen-reader mode (no rules, "$" for the glyph) is a layout it does not know: `none`.
 *   - It reads what the terminal was sent, so a program running INSIDE that session's own console
 *     can draw over a dialog, or draw a prompt box at the left edge; such a program can also press
 *     keys there itself, which is outside what SkynetOS types.
 *
 * NOT YET SEEN ON A LIVE SESSION. Every drawing here is the 2.1.332 program's, taken from its
 * strings and its drawing code; no session was started to check them. A stand-in program drawing
 * the same rows through this machine's ConPTY reads as it should (the no-break space, faint and
 * inverse all arrive; 2026-11-30). What only a real session can confirm: that the rules and the
 * glyph of the prompt box start in the first two columns; that the placeholder and the suggested
 * prompt are drawn FAINT and a typed draft never is; that a paste is shown as the placeholder text
 * above; and where the surveys are drawn. Until then a wrong guess here is a refusal: the box reads
 * `none` or `draft`, and a session whose box is never seen never reads as ready.
 *
 * Pure: text in, verdict out.
 */

import type { ScreenGlass } from './term-screen.js';

export type { ScreenGlass };

export type ScreenState = 'asking' | 'clear' | 'unreadable';

/**
 * What the prompt box holds. SkynetOS types a line only into `empty` and presses Enter only on `own`
 * (and only when the screen is also `clear`): so `none` and `draft` are the answers that cost a
 * refusal, and a false `empty` or a false `own` is the dangerous one.
 */
export type ScreenBox = 'none' | 'empty' | 'own' | 'draft';

/** The kinds of sign that say a screen is asking. A dialog usually shows more than one. */
export type ScreenSign = 'list' | 'keys' | 'one-key' | 'words';

export interface ScreenReading {
  state: ScreenState;
  /** What the tab says while it asks. Null unless asking. */
  detail: string | null;
  /** The line (or the reason) that decided it: for the log, and for the tests. */
  sign: string | null;
  /** The screen offers to interrupt: a turn is running. False when it cannot be read. */
  busy: boolean;
  /** The prompt box: not there, there and empty, holding the line SkynetOS just typed, or anything else. */
  box: ScreenBox;
}

/** How many lines up from the last line with anything on it are read. A dialog is at the bottom. */
export const SCREEN_REGION_LINES = 40;
/** Of a typed line too tall for the box, at least this much of its end must be showing to call it own. */
export const OWN_TAIL_MIN = 24;
/** A paste longer than this is shown as a placeholder (the program's own threshold). */
const PASTE_CHARS = 800;

const UNREADABLE = (sign: string): ScreenReading => ({ state: 'unreadable', detail: null, sign, busy: false, box: 'none' });

/** The glyph a list draws beside the row Enter would take: "❯", or ">" where the terminal is not known to draw it. */
const POINTER = '❯›▶➤➜→►>';
const LEADING = /^[\s│|]*/;

/** The prompt box's first row: its glyph within the first two columns, then a space or nothing. */
const BOX_GLYPH = /^[\s│|]?([❯>!#])(?:\s|$)/;
/** A row of the transcript that is something typed: it begins with the prompt's glyph. */
const TYPED_ROW = /^[\s│|]*[❯>!#](?:\s|$)/;
const MORE_ABOVE = /↑\s*\d+\s*more\b/;
const MORE_BELOW = /↓\s*\d+\s*more\b/;

/** A numbered row: the pointer, or the "more above / below" arrow, or a blank; then "N." and a label. */
const NUMBERED = new RegExp(`^[\\s│|]*(?:[${POINTER}↑↓]\\s*)?(\\d{1,2})[.)]\\s+\\S`);
const POINTED_NUMBER = new RegExp(`^[\\s│|]*[${POINTER}]\\s*(\\d{1,2})[.)]\\s+\\S`);
/** How an answer that is not numbered begins. */
const OPTION_WORD = "(?:yes|no|allow|deny|accept|reject|approve|decline|cancel|continue|proceed|trust|always|never|skip|ok|okay|confirm|keep|exit|don['’]?t|do not|not now|maybe|reopen|retry|stop|done|go back|open|close|dismiss)\\b";
const POINTED_WORD = new RegExp(`^[\\s│|]*[${POINTER}]\\s*${OPTION_WORD}`, 'i');
const BARE_WORD = new RegExp(`^[\\s│|]*(?:[↑↓]\\s+)?${OPTION_WORD}`, 'i');
/** Two answers on one row, the pointer before the first (`> No, exit   Yes, add it`) or before a later one (`Accept  > Decline`). */
const POINTED_PAIR = new RegExp(`^[\\s│|]*[${POINTER}]\\s*${OPTION_WORD}.*\\s{2,}${OPTION_WORD}`, 'i');
const PAIR_POINTED = new RegExp(`^[\\s│|]*${OPTION_WORD}.*\\s{2,}[${POINTER}]\\s*${OPTION_WORD}`, 'i');

/**
 * KEY HINTS. Claude Code writes what a dialog's keys do as "<key> to <action>" ("Enter to confirm",
 * "esc to cancel", "Tab/Arrow keys to navigate", "↑/↓ to select"), and review 4 showed that a list of
 * actions cannot be complete (it had "confirm" and not "retry", "resume", "connect", "save", "view").
 * So ANY action counts when the key is one a dialog takes.
 */
const KEY = '(?:enter|esc(?:ape)?|tab|space|arrow\\s*keys?|[↑↓←→⏎⎋⇥␣])';
/**
 * A key, more keys beside it ("Tab/Arrow keys", "→ or enter", "↑↓"), " to ", and the action up to the next hint.
 * Not a key with a modifier before it ("shift+tab to cycle", "ctrl+x then enter" is still Enter): those are chords
 * of the prompt, and no dialog is answered by one.
 */
const KEY_TO = new RegExp(`(?<![\\w+^×-])(?<!\\+\\s)(${KEY})((?:\\s*(?:\\/|,|or\\s)?\\s*${KEY})*)\\s+to\\s+([^\\s·][^·]*)`, 'gi');
/** A digit, y or n is a key only where a hint begins: at the start of a row, after "·", or after a gap. */
const SHORT_KEY_TO = /(?:^|[·•([]|\s{2,})\s*(?:\d|[yn])\s+to\s+[a-z&]/i;
const RETURN_TO = /(?:^|[·•([]|\s{2,})\s*(?:press\s+)?return\s+to\s+(?:submit|confirm|continue|select|send|accept|approve|cancel)\b/i;
/** The bare form, with no "to": "↑/↓ choose · ←/→ change size · enter confirm · esc not now". Two of them on a row. */
const BARE_KEY = /(?:^|·)\s*(?:enter|esc|tab|space|[↑↓←→](?:\/?[↑↓←→])*)\s+(?!to\b)[a-z]/gi;
const OTHER_HINTS: readonly RegExp[] = [
  /[([](?:y\/n|yes\/no)[)\]]/i,
  /\bpress\s+(?:enter|return|any\s*key)\b(?!\s*to\s*queue)/i,
  /\bdialog\s*waiting\b/i,
  /\bwaiting\s*for\s*permission\b/i
];

/**
 * THE PROMPT BOX'S OWN HINTS: what 2.1.332 draws round an ORDINARY prompt with a key a dialog also
 * takes. Each was read out of the program (its footer, its spinner row, its notices in the
 * transcript); anything else with these keys is a dialog's. By key, then how the action begins.
 *   esc     interrupt (and "interrupt and send"), stop ("esc to stop", "Press esc to stop the turn"),
 *           return to team lead, clear, take it back ("A message is waiting · esc to take it back"),
 *           edit your … message, rewind …, go back and … / go back past … (notices after a refusal
 *           or an attachment that was too large).
 *   enter   queue ("Press Enter to queue messages while Claude works"), interrupt and send.
 *   space   speak ("hold space to speak").
 *   ↓       manage, resume subagent (the background-task count in the footer).
 * NOT here, on purpose: "enter to view tasks" (a footer pill is selected: Enter opens it) and
 * "→ or enter to open" (the agents view: Enter opens a session). Neither is an ordinary prompt.
 * A key with another beside it ("→ or enter") is never one of these.
 */
const OWN_HINTS: Readonly<Record<string, RegExp>> = {
  esc: /^(?:interrupt\b|stop\b|return\s+to\s+team\s+lead\b|clear\b|take\s+it\s+back\b|edit\s+your\b|rewind\b|go\s+back\s+(?:and|past)\b)/i,
  enter: /^(?:queue\b|interrupt\s+and\s+send\b)/i,
  space: /^speak\b/i,
  '↓': /^(?:manage\b|resume\s+subagent\b)/i
};

/** Rows of one-key answers: `1: Bad    2: Fine`, `y: Yes    n: No     d: Don’t ask again`. Two on a row. */
const ONE_KEY = /(?:^|\s{2,})[0-9a-z]:\s[A-Z][A-Za-z’']*(?:\s[A-Za-z’']+){0,4}(?=\s{2,}|$)/g;

/** The surveys' own questions. They are drawn beside the prompt box, so they count wherever they are. */
const SURVEY_WORDS: readonly RegExp[] = [
  /\bhow\s+is\s+claude\s+doing\s+this\s+session\b/i,
  /\bcan\s+anthropic\s+look\s+at\s+your\s+session\s+transcript\b/i,
  /\bwhy\s+bypass\s+permissions\s+instead\s+of\b/i,
  /\bhow\s+was\s+claude['’]s\s+recollection\b/i,
  /\bhow\s+well\s+is\s+claude\s+following\s+the\s+instructions\b/i,
  /\bhow['’]s\s+working\s+with\s+claude\s+going\b/i
];

/** Words a dialog asks with. An agent's reply can hold them too: see the header for where they count. */
const QUESTION_WORDS: readonly RegExp[] = [
  /\bdo\s*you\s*want\s*to\b/i,
  /\bwould\s*you\s*like\s*to\b/i,
  /\bdo\s*you\s*trust\b/i,
  /\bone\s*you\s*trust\s*\?/i,
  /\bis\s*this\s*a\s*(?:project|directory|folder)\s*you\b/i,
  /\bready\s*to\s*code\s*\?/i,
  /\bclaude\s*wants\s*to\b/i,
  /\btell\s*claude\s*what\s*to\s*(?:do|change)\b/i,
  /\bdon['’]?t\s*ask\s*again\b/i,
  // A row that is an answer: "Yes, …" or "No, …", numbered or not, with or without the pointer.
  new RegExp(`^[\\s│|]*(?:[${POINTER}↑↓]\\s*)?(?:\\d{1,2}[.)]\\s+)?(?:yes|no),\\s+\\S`, 'i'),
  /\byes,\s*(?:and|allow|i\s*trust|add|proceed|continue|use)\b/i,
  /\bno,\s*(?:and|exit|keep|cancel|continue\s*without|leave|refine|go\s*back)\b/i,
  /\badding\s*a\s*new\s*directory\b/i,
  /\ballow\s*(?:this|the|claude|network|access)\b.*\?/i,
  /\brequests\s+your\s+input\b/i
];

/**
 * The folder question, by its own words AND its own way of answering. Its highlighted answer is NO,
 * and the tab then says "press down, then accept, for yes": said of any other dialog, that would
 * pick a permission prompt's second answer. So both have to be there, or it is only "asking".
 */
const TRUST = /created\s*or\s*one\s*you\s*trust|trust\s*this\s*folder|adding\s*a\s*new\s*directory/i;
const TRUST_KEYS = /\benter\s*to\s*confirm\b/i;
const BUSY = /\besc\s*to\s*interrupt\b/i;

export const SCREEN_ASKS_TRUST = 'CLAUDE CODE ASKS WHETHER TO TRUST A FOLDER — THE HIGHLIGHTED ANSWER IS NO: PRESS ↓ THEN ACCEPT FOR YES';
export const SCREEN_ASKS = 'CLAUDE CODE IS ASKING SOMETHING — SEE IT, THEN CHOOSE WITH ↑ ↓ AND ACCEPT';

/** A line that is a border: mostly horizontal box-drawing. */
function isRule(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 8) return false;
  const dashes = (trimmed.match(/[─━═╌┄╍]/g) ?? []).length;
  return dashes >= 8 && dashes >= trimmed.length * 0.6;
}

/** A rule of the prompt box: one that starts at the left edge. A reply is indented; its rules are not these. */
function isBoxRule(line: string): boolean {
  return /^[\s│|╭╰]?[─━═╌┄╍]/.test(line) && isRule(line);
}

/** Text for comparing what is typed with what is shown: spacing and invisible characters apart. */
function squash(text: string): string {
  return text.normalize('NFC').replace(/[\s\p{Cc}\p{Cf}]/gu, '');
}

interface Rows {
  lines: string[];
  /** Under each line, which characters are faint (`f`) or inverse (`i`). Null when the caller gave none. */
  marks: readonly (string | undefined)[] | null;
}

interface Box {
  top: number;
  bottom: number;
  /** "❯" and ">" are the ordinary mode; "!" shell, "#" memory. Empty when the box has scrolled and draws none. */
  glyph: string;
  scrolled: boolean;
  /** What is typed: the characters after the glyph that are not faint, row by row. */
  typed: string;
  /** What the program put there itself: the faint characters. */
  ghost: string;
}

/**
 * The prompt box at the foot of the region: a rule at the left edge, the glyph on the row after it,
 * and a rule after what is typed. Null when it is not there (a dialog stands in its place, or the
 * screen is one this does not know).
 */
function findPromptBox(rows: Rows): Box | null {
  const { lines, marks } = rows;
  for (let bottom = lines.length - 1; bottom >= 2; bottom--) {
    if (!isBoxRule(lines[bottom]!)) continue;
    // Below the box there is a line or two of hints, not half a screen.
    if (lines.slice(bottom + 1).filter((l) => l.trim()).length > 8) return null;
    for (let top = bottom - 2; top >= Math.max(0, bottom - 16); top--) {
      if (!isRule(lines[top]!)) continue;
      if (!isBoxRule(lines[top]!)) break;
      const first = lines[top + 1]!;
      const glyph = BOX_GLYPH.exec(first);
      // A draft too tall for the box: the top rule says how much is above, and the glyph is not drawn.
      const scrolled = !glyph && MORE_ABOVE.test(lines[top]!) && /^\s{2}/.test(first);
      if (!glyph && !scrolled) break;
      let typed = '';
      let ghost = '';
      const content: { ch: string; mark: string }[] = [];
      for (let i = top + 1; i < bottom; i++) {
        const line = lines[i]!;
        const from = i === top + 1 && glyph ? glyph[0].length : 0;
        for (let k = from; k < line.length; k++) content.push({ ch: line[k]!, mark: marks?.[i]?.[k] ?? ' ' });
        content.push({ ch: '\n', mark: ' ' });
      }
      // The painted cursor: one inverse character, first, with everything after it faint, is the placeholder's own.
      const inked = content.filter((cell) => cell.ch.trim() !== '');
      const painted = inked.length > 1 && inked[0]!.mark === 'i' && inked.slice(1).every((cell) => cell.mark === 'f');
      if (painted) inked[0]!.mark = 'f';
      for (const cell of content) {
        if (cell.mark === 'f') ghost += cell.ch;
        else typed += cell.ch;
      }
      return { top, bottom, glyph: glyph ? glyph[1]! : '', scrolled, typed, ghost };
    }
  }
  return null;
}

/** A paste shown as its placeholder, and nothing else: the line breaks it says it has. Null when it is not that. */
function pastePlaceholder(typed: string): number | null {
  const m = /^\[Pasted text #\d+(?: \+(\d+) lines)?\]$/.exec(typed.trim().replace(/\s+/g, ' '));
  if (!m) return null;
  return m[1] === undefined ? 0 : Number(m[1]);
}

/** Is what stands in the prompt box the very line SkynetOS has just typed there, and nothing else? */
function isOwn(box: Box, own: string | undefined, moreBelow: boolean): boolean {
  if (typeof own !== 'string') return false;
  const wanted = squash(own);
  const shown = squash(box.typed);
  if (!wanted || !shown) return false;
  if (box.scrolled) {
    // Only its end is on the screen: enough of it, and nothing after.
    return !moreBelow && shown.length >= Math.min(wanted.length, OWN_TAIL_MIN) && wanted.endsWith(shown);
  }
  if (shown === wanted) return true;
  const breaks = pastePlaceholder(box.typed);
  if (breaks === null) return false;
  const text = own.replace(/\r\n|\r/g, '\n');
  const ownBreaks = (text.match(/\n/g) ?? []).length;
  return breaks === ownBreaks && (ownBreaks > 0 || text.length > PASTE_CHARS);
}

/** What the box holds. */
function boxHolds(box: Box, own: string | undefined, moreBelow: boolean): ScreenBox {
  if (box.glyph === '!' || box.glyph === '#') return 'draft';
  if (!squash(box.typed)) {
    // Nothing typed. A reference to a paste or an image is never the program's own placeholder, faint or not.
    if (box.scrolled || /\[(?:Pasted text|Image|\.\.\.Truncated text)\s*#/.test(box.ghost)) return 'draft';
    return 'empty';
  }
  return isOwn(box, own, moreBelow) ? 'own' : 'draft';
}

/** A row with the pointer on it, with another choice beside it: a list that Enter answers. */
function pointedList(lines: readonly string[], skip: (i: number) => boolean): number {
  for (let i = 0; i < lines.length; i++) {
    if (skip(i)) continue;
    const line = lines[i]!;
    if (POINTED_PAIR.test(line) || PAIR_POINTED.test(line)) return i;
    const numbered = POINTED_NUMBER.exec(line);
    if (numbered) {
      for (let j = Math.max(0, i - 6); j <= Math.min(lines.length - 1, i + 6); j++) {
        if (j === i || skip(j)) continue;
        const other = NUMBERED.exec(lines[j]!);
        if (other && other[1] !== numbered[1]) return i;
      }
      continue;
    }
    if (POINTED_WORD.test(line)) {
      const indent = LEADING.exec(line)![0].length;
      for (const j of [i - 2, i - 1, i + 1, i + 2]) {
        if (j < 0 || j >= lines.length || skip(j)) continue;
        const other = lines[j]!;
        // The pointer takes the place of two spaces: a sibling starts where this one's words do.
        if (BARE_WORD.test(other) && Math.abs(LEADING.exec(other)![0].length - (indent + 2)) <= 2) return i;
      }
    }
  }
  return -1;
}

/** Does this row hold a dialog's key hint? */
function keyHint(line: string): boolean {
  for (const m of line.matchAll(KEY_TO)) {
    const key = m[1]!.toLowerCase().replace(/^escape$/, 'esc');
    const beside = m[2]!.trim() !== '';
    const mine = beside ? undefined : OWN_HINTS[key];
    if (!mine || !mine.test(m[3]!)) return true;
  }
  if (SHORT_KEY_TO.test(line) || RETURN_TO.test(line)) return true;
  if (line.includes('·') && (line.match(BARE_KEY) ?? []).length >= 2) return true;
  return OTHER_HINTS.some((pattern) => pattern.test(line));
}

function firstRow(lines: readonly string[], test: (line: string) => boolean, skip: (i: number) => boolean): number {
  for (let i = 0; i < lines.length; i++) {
    if (skip(i)) continue;
    if (test(lines[i]!)) return i;
  }
  return -1;
}

function rowsOf(screen: readonly string[] | string | ScreenGlass): Rows {
  const trim = (line: unknown): string => (typeof line === 'string' ? line.replace(/\s+$/, '') : '');
  if (typeof screen === 'string') return { lines: screen.split('\n').map(trim), marks: null };
  if (Array.isArray(screen)) return { lines: screen.map(trim), marks: null };
  const glass = screen as ScreenGlass;
  if (!Array.isArray(glass.lines)) throw new Error('not a screen');
  const marks = Array.isArray(glass.faint) ? glass.faint.map((m: unknown) => (typeof m === 'string' ? m : undefined)) : null;
  return { lines: glass.lines.map(trim), marks };
}

interface Look {
  lines: string[];
  box: Box | null;
  holds: ScreenBox;
  busy: boolean;
  /** Every sign found, the strongest kind first: its kind and the row it is on. */
  signs: { kind: ScreenSign; at: number }[];
}

/** Read the foot of the screen: the box, and every sign that it is asking. Null when there is nothing to read. */
function look(rows: Rows, own: string | undefined): Look | null {
  let last = rows.lines.length - 1;
  while (last >= 0 && !rows.lines[last]!.trim()) last--;
  if (last < 0) return null;
  const start = Math.max(0, last + 1 - SCREEN_REGION_LINES);
  const lines = rows.lines.slice(start, last + 1);
  const marks = rows.marks ? rows.marks.slice(start, last + 1) : null;

  const box = findPromptBox({ lines, marks });
  const inBox = (i: number): boolean => box !== null && i > box.top && i < box.bottom;
  let holds: ScreenBox = box ? boxHolds(box, own, MORE_BELOW.test(lines[box.bottom]!)) : 'none';
  const busy = firstRow(lines, (line) => BUSY.test(line), inBox) >= 0;
  const signs: { kind: ScreenSign; at: number }[] = [];

  // What is in the prompt box is something typed, unless it is itself a list of choices: a dialog
  // drawn between two rules. The line SkynetOS has just typed there, and only that, is never one.
  if (box && holds !== 'own') {
    const inside = pointedList(lines.slice(box.top + 1, box.bottom), () => false);
    if (inside >= 0) { signs.push({ kind: 'list', at: box.top + 1 + inside }); holds = 'none'; }
  }

  const list = pointedList(lines, inBox);
  if (list >= 0) signs.push({ kind: 'list', at: list });

  const oneKey = firstRow(lines, (line) => (line.match(ONE_KEY) ?? []).length >= 2, inBox);
  if (oneKey >= 0) signs.push({ kind: 'one-key', at: oneKey });

  /*
   * A command or a mention being typed (`/model`, `@file`) has Claude Code's own completion list
   * under the prompt box. That list is part of typing, not a dialog: its key hints and its words are
   * not read. A list with a pointer and a second choice still is (above).
   */
  const completing = box !== null && /^[/@]/.test(box.typed.trimStart());
  const underCompletion = (i: number): boolean => completing && box !== null && i > box.bottom;
  const hint = firstRow(lines, keyHint, (i) => inBox(i) || underCompletion(i));
  if (hint >= 0) signs.push({ kind: 'keys', at: hint });

  const survey = firstRow(lines, (line) => SURVEY_WORDS.some((words) => words.test(line)), (i) => inBox(i) || underCompletion(i));
  /*
   * The words of a question count where an agent's own reply cannot be: with no prompt box on the
   * screen (a dialog stands where it was), or below the box. A row that begins with the prompt's
   * glyph is something typed. What SkynetOS has just typed excuses nothing out here.
   */
  const reply = (i: number): boolean => (box !== null ? completing || i < box.bottom : TYPED_ROW.test(lines[i]!));
  const words = firstRow(lines, (line) => QUESTION_WORDS.some((pattern) => pattern.test(line)), reply);
  const worded = survey >= 0 ? survey : words;
  if (worded >= 0) signs.push({ kind: 'words', at: worded });

  return { lines, box, holds, busy, signs };
}

/**
 * THE read. `screen` is what the session's terminal shows: `TermScreen.glass()` (its rows, and which
 * characters are faint), or the rows alone, or their text; null or undefined when there is none.
 * `own`, when given, is the line SkynetOS itself has just typed into the prompt box and has not yet
 * sent: it decides between `own` and `draft` for the box, and nothing else.
 */
export function readAgentScreen(screen: readonly string[] | string | ScreenGlass | null | undefined, own?: string): ScreenReading {
  if (screen === null || screen === undefined) return UNREADABLE('NO SCREEN');
  let rows: Rows;
  try {
    rows = rowsOf(screen);
  } catch {
    return UNREADABLE('NOT A SCREEN');
  }
  const seen = look(rows, own);
  if (!seen) return UNREADABLE('THE SCREEN IS BLANK');
  const { lines, box, holds, busy, signs } = seen;
  const first = signs[0];
  if (!first) return { state: 'clear', detail: null, sign: null, busy, box: holds };

  const inBox = (i: number): boolean => box !== null && i > box.top && i < box.bottom;
  const at = first.at;
  return {
    state: 'asking',
    // The folder question's own words stand just above its choices; a reply further up is not it.
    detail: [TRUST, TRUST_KEYS].every((words) => lines.some((line, i) => i >= at - 12 && !inBox(i) && words.test(line))) ? SCREEN_ASKS_TRUST : SCREEN_ASKS,
    sign: lines[at]!.trim().slice(0, 160),
    busy,
    box: holds
  };
}

/**
 * Every kind of sign that says this screen is asking, the strongest first; none when it is not.
 * For the tests (a real dialog should be read by two independent signs) and for the log.
 */
export function askingSigns(screen: readonly string[] | string | ScreenGlass | null | undefined, own?: string): ScreenSign[] {
  if (screen === null || screen === undefined) return [];
  let rows: Rows;
  try {
    rows = rowsOf(screen);
  } catch {
    return [];
  }
  const seen = look(rows, own);
  return seen ? [...new Set(seen.signs.map((sign) => sign.kind))] : [];
}
