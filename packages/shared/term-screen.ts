/**
 * What a terminal is SHOWING, from the bytes that were written to it.
 *
 * WHY THIS EXISTS (docs/07 § The console, 2026-11-30). SkynetOS types into sessions it holds, and a
 * line typed with Enter into a session that is asking something answers it. The hooks say when a
 * session asks, and a hook can be forged by any process of William's. The one witness SkynetOS alone
 * holds is the pseudo-console itself: every byte the session has drawn passes through main. This is
 * that witness: the visible grid, kept up to date as the bytes arrive, so `readAgentScreen`
 * (agent-screen.ts) can be asked "is it asking NOW" at the instant before a key is sent.
 *
 * The tail of the output with its escape codes stripped is NOT the screen: a dialog that was drawn
 * and then erased is still in the tail, and a question redrawn in place is there twice. Only
 * following the cursor says what is on the glass.
 *
 * THE PARSER IS xterm.js's, state for state (review 4, 2026-11-30). The owner's view of the same
 * bytes is xterm.js, so the question "what is on his glass" is "what does xterm.js make of them",
 * for bytes no well-behaved program writes as much as for the ones it does. The first version read
 * past a string sequence (a title, a device string) until its terminator and swallowed everything
 * meanwhile; xterm.js and conhost end such a string at the next ESC. So two stray bytes made this
 * model deaf while his terminal went on showing a dialog, and a line was typed into it. Now, as in
 * xterm.js 5.5 (its transition table, src/common/parser/EscapeSequenceParser.ts):
 *
 *   in every state   ESC begins a new escape, ending whatever was open; CAN and SUB abort it; a C1
 *                    control (U+0080 to U+009F) does what its two-byte form does (U+009B is CSI,
 *                    U+009D OSC, U+0090 DCS, U+0098/9E/9F a string, U+009C ends one) or is executed.
 *   an escape, a CSI a C0 control is executed and the sequence goes on; DEL is ignored; a character
 *                    at or above U+00A0 is not part of any sequence: the sequence is dropped WITH
 *                    that one character, and what follows is printed. (A CSI that has already gone
 *                    wrong, by a second private marker or a parameter after an intermediate, is
 *                    read past to its final byte, such characters included: xterm.js does.)
 *   an OSC           ends at BEL, ESC, CAN, SUB or ST. Everything else is its text.
 *   SOS, PM, APC     end at ESC, CAN, SUB or ST; BEL does not end them; a character at or above
 *                    U+00A0 ends the string and is dropped.
 *   a DCS            ends at ESC, CAN, SUB or ST; before its final byte a character at or above
 *                    U+00A0 ends it and is dropped, after it everything is its text (and one whose
 *                    header has gone wrong is read past whole, like such a CSI).
 *
 * ADRIFT. `adrift()` is true WHENEVER the model is inside an escape, a CSI or a string at the moment
 * it is asked, at any length: what has arrived since is being read as part of a sequence, so the
 * grid is not a witness to what the session is showing. A sequence cut in two by a chunk is adrift
 * for the moment between the chunks; whoever asks looks again. There is no state in which output
 * is swallowed and the answer is still "this is the screen".
 *
 * It is a small VT model, enough for what ConPTY and Claude Code's renderer emit, and it follows
 * xterm.js's handlers for what it models: printing with wrap, wide and joined characters, the
 * cursor moves, erase in line and display (the selective forms and protected cells too), insert and
 * delete of lines, characters and columns, scrolling and a scroll region, origin mode, insert mode,
 * tab stops, save and restore, both resets, and the alternate screen. Of the attributes it keeps
 * three, per cell: FAINT and INVERSE (how Claude Code draws the placeholder of an empty prompt box,
 * which is how `readAgentScreen` tells an empty box from a draft) and protected. Colours and every
 * other attribute are read past.
 *
 * WHAT IT DOES NOT FOLLOW, said plainly:
 *   - Character sets. `ESC ( 0` makes xterm.js draw ASCII letters as line-drawing; this shows the
 *     letters as written. That can only show MORE of a dialog's words than his glass does.
 *   - Reverse wraparound (`CSI ? 45 h`): with it on, a backspace at the left edge can go up a row,
 *     depending on how that row was reached. The model does not keep that; from such a backspace it
 *     says it is adrift, until the terminal is reset (`ESC c`). ConPTY does not send the mode.
 *   - Character widths are its own table, not xterm.js's (an emoji is two cells here and one in
 *     xterm.js 5.5 without the Unicode 11 addon). A row reads the same; where it wraps can differ.
 *   - Left and right margins, sixel, the title: nothing xterm.js draws on the grid either.
 * `test/review4-screen-fuzz.test.ts` holds it against xterm.js itself on malformed streams.
 *
 * Pure: no timers, no I/O; the same bytes always give the same screen.
 */

const enum Mode { Ground, Esc, EscInter, Csi, CsiIgnore, Osc, Str, Dcs, DcsIgnore, DcsPass }
/** Where in a CSI or a DCS header the parser is: nothing yet, parameters, intermediates. */
const enum Phase { Entry, Param, Inter }

/** The attributes kept per cell. */
const FAINT = 1;
const INVERSE = 2;
const PROTECTED = 4;

/** What is on the glass, with which characters are faint or inverse: what `readAgentScreen` reads. */
export interface ScreenGlass {
  /** Each row as it reads, trailing blanks removed. */
  lines: string[];
  /**
   * One string per row, as long as the row: `f` under a faint character, `i` under an inverse one
   * that is not faint, a space under any other. Claude Code draws what it puts in an EMPTY prompt
   * box faint (its placeholder, a suggestion) and what is typed there plain.
   */
  faint: string[];
}

/** Zero-width: combining marks, joiners, variation selectors. Appended to the cell before them. */
function isZeroWidth(cp: number): boolean {
  return (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff)
    || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x2064)
    || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xfe20 && cp <= 0xfe2f)
    || (cp >= 0xe0100 && cp <= 0xe01ef) || (cp >= 0x1f3fb && cp <= 0x1f3ff);
}

/** Emoji below U+3000 that terminals draw two cells wide. */
const WIDE_SMALL = new Set<number>([
  0x231a, 0x231b, 0x23e9, 0x23ea, 0x23eb, 0x23ec, 0x23f0, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615, 0x267f, 0x2693, 0x26a1,
  0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26d4, 0x26ea, 0x26f2, 0x26f3, 0x26f5, 0x26fa, 0x26fd, 0x2705,
  0x270a, 0x270b, 0x2728, 0x274c, 0x274e, 0x2753, 0x2754, 0x2755, 0x2757, 0x2795, 0x2796, 0x2797, 0x27b0, 0x27bf, 0x2b1b,
  0x2b1c, 0x2b50, 0x2b55
]);

function isWide(cp: number): boolean {
  if (cp < 0x1100) return false;
  return (cp <= 0x115f) || (cp >= 0x2648 && cp <= 0x2653) || WIDE_SMALL.has(cp)
    || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0x33ff) || (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xa000 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f680 && cp <= 0x1f6ff)
    || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x1fa70 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd);
}

/** The smallest and largest screen it will model. A size outside them is brought inside. */
export const SCREEN_MIN = { cols: 2, rows: 1 } as const;
export const SCREEN_MAX = { cols: 1000, rows: 500 } as const;

/** As many parameters as xterm.js keeps in one sequence; the rest are dropped there too. */
const PARAMS_MAX = 32;
const PARAM_VALUE_MAX = 0x7fffffff;
const TAB_WIDTH = 8;

/** One row: the cells left to right (a wide character's second cell is ''), and each cell's attributes. */
interface Row { cells: string[]; tones: number[] }
/** A saved cursor: where it was, and the attributes it was writing with. */
interface Pen { x: number; y: number; tone: number }

export class TermScreen {
  cols: number;
  rows: number;
  private grid: Row[];
  /** The main screen, kept while the alternate one is shown; with its margins, saved cursor and tab stops. */
  private kept: { grid: Row[]; top: number; bottom: number; saved: Pen; tabs: Set<number> } | null = null;
  private x = 0;
  private y = 0;
  /** A character was printed in the last column: the next one starts the next line. */
  private wrapNext = false;
  private autowrap = true;
  /** Insert mode: a printed character pushes the rest of its row to the right. */
  private insert = false;
  /** Origin mode: rows are counted from the top margin, and the cursor stays inside the margins. */
  private origin = false;
  /** Line feed also returns the carriage (`CSI 20 h`). */
  private newline = false;
  /** Reverse wraparound is on: a backspace at the left edge may then go up a row, which this does not follow. */
  private reverseWrap = false;
  /** Such a backspace has happened: where the cursor is, is no longer known. Until the terminal is reset. */
  private lost = false;
  private top = 0;
  private bottom: number;
  /** The attributes the next printed character gets. */
  private tone = 0;
  private saved: Pen = { x: 0, y: 0, tone: 0 };
  private tabs: Set<number>;
  private mode: Mode = Mode.Ground;
  private phase: Phase = Phase.Entry;
  /** The sequence being read: its private marker, its parameters, which of them had sub-parameters, its intermediates. */
  private marker = '';
  private params: number[] = [0];
  private subs: boolean[] = [false];
  private inSub = false;
  private full = false;
  private inter = '';
  /** What a repeat (`CSI b`) would repeat: the character just printed, and nothing once anything else has happened. */
  private last = '';
  /** A high surrogate that ended a chunk: its other half begins the next one. */
  private carry = '';

  constructor(cols: number, rows: number) {
    this.cols = clampSize(cols, SCREEN_MIN.cols, SCREEN_MAX.cols);
    this.rows = clampSize(rows, SCREEN_MIN.rows, SCREEN_MAX.rows);
    this.bottom = this.rows - 1;
    this.grid = this.blankGrid();
    this.tabs = this.defaultTabs(0);
  }

  /* ───────────────────────────── reading it ───────────────────────────── */

  /** Each row as it reads, left to right, with the trailing blanks removed. Always `rows` of them. */
  lines(): string[] {
    return this.grid.map((row) => row.cells.join('').replace(/\s+$/, ''));
  }

  /** The rows joined by newlines: what a person looking at the terminal could read. */
  text(): string {
    return this.lines().join('\n');
  }

  /** The rows, and under each character whether it is faint or inverse. `readAgentScreen` takes this. */
  glass(): ScreenGlass {
    const lines: string[] = [];
    const faint: string[] = [];
    for (const row of this.grid) {
      const line = row.cells.join('').replace(/\s+$/, '');
      let marks = '';
      for (let c = 0; c < row.cells.length && marks.length < line.length; c++) {
        const tone = row.tones[c]!;
        marks += (tone & FAINT ? 'f' : tone & INVERSE ? 'i' : ' ').repeat(row.cells[c]!.length);
      }
      lines.push(line);
      faint.push(marks.slice(0, line.length));
    }
    return { lines, faint };
  }

  /** Where the cursor is, from the top left, counted from zero. */
  cursor(): { x: number; y: number } {
    return { x: this.x, y: this.y };
  }

  /**
   * True while the grid is NOT a witness to what the session is showing: the model is inside an
   * escape, a CSI or a string sequence (what arrives is being read as part of it, at any length),
   * or a mode it does not follow is on. Whoever asks must treat the screen as one that cannot be
   * read, and look again: a sequence cut in two by a chunk is whole a moment later.
   */
  adrift(): boolean {
    return this.mode !== Mode.Ground || this.lost;
  }

  /* ───────────────────────────── size ───────────────────────────── */

  /**
   * The terminal changed size. Rows are cut or added at the bottom where they are empty, and at the
   * top otherwise, so what is beside the cursor stays; the program then redraws for the new size.
   */
  resize(cols: number, rows: number): void {
    const c = clampSize(cols, SCREEN_MIN.cols, SCREEN_MAX.cols);
    const r = clampSize(rows, SCREEN_MIN.rows, SCREEN_MAX.rows);
    if (c === this.cols && r === this.rows) return;
    const fit = (grid: Row[], cursorY: number): number => {
      let y = cursorY;
      while (grid.length > r) {
        const lastRow = grid[grid.length - 1]!;
        if (y < grid.length - 1 && lastRow.cells.every((cell) => cell === ' ')) grid.pop();
        else { grid.shift(); y = Math.max(0, y - 1); }
      }
      while (grid.length < r) grid.push({ cells: new Array<string>(c).fill(' '), tones: new Array<number>(c).fill(0) });
      for (const row of grid) {
        if (row.cells.length > c) {
          row.cells.length = c;
          row.tones.length = c;
          if (row.cells[c - 1] !== '' && isWideCell(row.cells[c - 1]!)) row.cells[c - 1] = ' ';
        }
        while (row.cells.length < c) { row.cells.push(' '); row.tones.push(0); }
      }
      return y;
    };
    const widen = (tabs: Set<number>): void => {
      for (const stop of [...tabs]) if (stop >= c) tabs.delete(stop);
      for (let stop = Math.ceil(this.cols / TAB_WIDTH) * TAB_WIDTH; stop < c; stop += TAB_WIDTH) tabs.add(stop);
    };
    this.y = fit(this.grid, this.y);
    widen(this.tabs);
    if (this.kept) {
      this.kept.saved.y = Math.min(r - 1, fit(this.kept.grid, this.kept.saved.y));
      this.kept.saved.x = Math.min(this.kept.saved.x, c - 1);
      this.kept.top = 0;
      this.kept.bottom = r - 1;
      widen(this.kept.tabs);
    }
    this.cols = c;
    this.rows = r;
    this.top = 0;
    this.bottom = r - 1;
    this.x = Math.min(this.x, c - 1);
    this.y = Math.min(this.y, r - 1);
    this.saved = { x: Math.min(this.saved.x, c - 1), y: Math.min(this.saved.y, r - 1), tone: this.saved.tone };
    this.wrapNext = false;
  }

  /* ───────────────────────────── writing to it ───────────────────────────── */

  /** Bytes the program wrote, as text. May end anywhere, in the middle of a sequence included. */
  write(data: string): void {
    if (typeof data !== 'string' || data.length === 0) return;
    let input = this.carry + data;
    this.carry = '';
    const tail = input.charCodeAt(input.length - 1);
    if (tail >= 0xd800 && tail <= 0xdbff) { this.carry = input.slice(-1); input = input.slice(0, -1); }

    for (let i = 0; i < input.length; i++) {
      let code = input.charCodeAt(i);
      let ch = input[i]!;
      // A byte order mark is dropped before anything is parsed, as xterm.js drops it.
      if (code === 0xfeff) continue;
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
        const cp = input.codePointAt(i)!;
        if (cp > 0xffff) { ch = input.slice(i, i + 2); code = cp; i++; }
      }
      this.feed(ch, code);
    }
  }

  /** One character through the parser. The cases are xterm.js's transition table, state by state. */
  private feed(ch: string, code: number): void {
    // WHAT HOLDS IN EVERY STATE.
    if (code === 0x1b) { this.mode = Mode.Esc; this.inter = ''; return; }
    if (code === 0x18 || code === 0x1a) { this.mode = Mode.Ground; this.last = ''; return; }
    if (code >= 0x80 && code <= 0x9f) { this.c1(code); return; }

    switch (this.mode) {
      case Mode.Ground:
        if (code < 0x20) { this.control(code); this.last = ''; }
        else if (code !== 0x7f) this.print(ch, code);
        return;

      case Mode.Esc:
        if (code < 0x20) { this.control(code); this.last = ''; }
        else if (code === 0x7f) { /* ignored: still in the escape */ }
        else if (code >= 0xa0) this.mode = Mode.Ground;
        else if (code <= 0x2f) { this.mode = Mode.EscInter; this.inter = ch; }
        else if (ch === '[') this.beginSequence(Mode.Csi);
        else if (ch === ']') this.mode = Mode.Osc;
        else if (ch === 'P') this.beginSequence(Mode.Dcs);
        else if (ch === 'X' || ch === '^' || ch === '_') this.mode = Mode.Str;
        else { this.mode = Mode.Ground; this.last = ''; this.escape(ch); }
        return;

      case Mode.EscInter:
        if (code < 0x20) { this.control(code); this.last = ''; }
        else if (code === 0x7f) { /* ignored */ }
        else if (code >= 0xa0) this.mode = Mode.Ground;
        else if (code <= 0x2f) { if (this.inter.length < 8) this.inter += ch; }
        else { this.mode = Mode.Ground; this.last = ''; this.escapeWith(this.inter, ch); }
        return;

      case Mode.Csi:
        if (code < 0x20) { this.control(code); this.last = ''; }
        else if (code === 0x7f) { /* ignored */ }
        else if (code >= 0xa0) this.mode = Mode.Ground;
        else if (code >= 0x40) { this.mode = Mode.Ground; this.csi(ch); this.last = ''; }
        else if (code >= 0x30 && code <= 0x3b) { if (this.phase === Phase.Inter) this.mode = Mode.CsiIgnore; else { this.phase = Phase.Param; this.param(code); } }
        else if (code >= 0x3c) { if (this.phase === Phase.Entry) { this.marker = ch; this.phase = Phase.Param; } else this.mode = Mode.CsiIgnore; }
        else { this.phase = Phase.Inter; if (this.inter.length < 8) this.inter += ch; }
        return;

      case Mode.CsiIgnore:
        // A sequence that has gone wrong is read past to its final byte, whatever is in it.
        if (code < 0x20) { this.control(code); this.last = ''; }
        else if (code >= 0x40 && code <= 0x7e) this.mode = Mode.Ground;
        return;

      case Mode.Osc:
        if (code === 0x07) { this.mode = Mode.Ground; this.last = ''; }
        return;

      case Mode.Str:
        if (code >= 0xa0) this.mode = Mode.Ground;
        return;

      case Mode.Dcs:
        if (code < 0x20 || code === 0x7f) return;
        if (code >= 0xa0) this.mode = Mode.Ground;
        else if (code >= 0x40) this.mode = Mode.DcsPass;
        else if (code >= 0x30 && code <= 0x3b) { if (this.phase === Phase.Inter) this.mode = Mode.DcsIgnore; else this.phase = Phase.Param; }
        else if (code >= 0x3c) { if (this.phase === Phase.Entry) this.phase = Phase.Param; else this.mode = Mode.DcsIgnore; }
        else this.phase = Phase.Inter;
        return;

      case Mode.DcsIgnore:
      case Mode.DcsPass:
        // The string's own text, to its end (ESC, CAN, SUB or ST, taken above).
        return;
    }
  }

  private beginSequence(mode: Mode): void {
    this.mode = mode;
    this.phase = Phase.Entry;
    this.marker = '';
    this.inter = '';
    this.params = [0];
    this.subs = [false];
    this.inSub = false;
    this.full = false;
  }

  /** A parameter byte: a digit, `;` (the next parameter) or `:` (a sub-parameter of this one, which is not kept). */
  private param(code: number): void {
    if (code === 0x3b) {
      this.inSub = false;
      if (this.params.length < PARAMS_MAX) { this.params.push(0); this.subs.push(false); } else this.full = true;
    } else if (code === 0x3a) {
      this.inSub = true;
      if (!this.full) this.subs[this.subs.length - 1] = true;
    } else if (!this.full && !this.inSub) {
      const at = this.params.length - 1;
      this.params[at] = Math.min(this.params[at]! * 10 + (code - 0x30), PARAM_VALUE_MAX);
    }
  }

  /** A C1 control, in any state: what its two-byte form does. */
  private c1(code: number): void {
    switch (code) {
      case 0x9b: this.beginSequence(Mode.Csi); return;
      case 0x9d: this.mode = Mode.Osc; return;
      case 0x90: this.beginSequence(Mode.Dcs); return;
      case 0x98: case 0x9e: case 0x9f: this.mode = Mode.Str; return;
      case 0x9c: this.mode = Mode.Ground; return;
      default:
        this.mode = Mode.Ground;
        this.last = '';
        if (code === 0x84) this.index();
        else if (code === 0x85) { this.x = 0; this.index(); }
        else if (code === 0x88) this.tabs.add(this.x);
    }
  }

  private control(code: number): void {
    switch (code) {
      case 0x08:
        if (!this.reverseWrap) { this.wrapNext = false; this.x = Math.max(0, this.x - 1); }
        // With reverse wraparound: from past the last column it comes back onto it; at the left edge it may go up a
        // row, which depends on how that row was reached. That is not followed: the model says so from here on.
        else if (this.wrapNext) this.wrapNext = false;
        else if (this.x > 0) this.x--;
        else this.lost = true;
        break;
      // A tab from the pending wrap goes nowhere: the next character still starts the next line.
      case 0x09: if (!this.wrapNext) this.x = this.nextStop(this.x); break;
      case 0x0a: case 0x0b: case 0x0c: this.wrapNext = false; if (this.newline) this.x = 0; this.lineFeed(); break;
      case 0x0d: this.wrapNext = false; this.x = 0; break;
      default: break;
    }
  }

  /** A two-byte escape: ESC and one final byte. */
  private escape(ch: string): void {
    switch (ch) {
      case '7': this.saved = { x: this.x, y: this.y, tone: this.tone }; break;
      case '8': this.restore(); break;
      case 'D': this.index(); break;
      case 'E': this.x = 0; this.index(); break;
      case 'H': this.tabs.add(this.x); break;
      case 'M': this.wrapNext = false; this.clampCursor(); this.reverseIndex(); break;
      case 'c': this.reset(); break;
      default: break;   // ESC backslash (the end of a string), keypad modes, and the rest: nothing on the grid.
    }
  }

  /** An escape with intermediates. Only the alignment pattern draws; character sets are not followed. */
  private escapeWith(inter: string, ch: string): void {
    if (inter === '#' && ch === '8') {
      this.wrapNext = false;
      this.setCursor(0, 0);
      for (let r = this.y; r < this.rows; r++) this.grid[r] = { cells: new Array<string>(this.cols).fill('E'), tones: new Array<number>(this.cols).fill(this.tone) };
      this.setCursor(0, 0);
    }
  }

  private restore(): void {
    this.x = Math.min(this.cols - 1, Math.max(0, this.saved.x));
    this.y = this.saved.y;
    this.tone = this.saved.tone;
    this.wrapNext = false;
    this.clampCursor();
  }

  /** `ESC c`: everything as it was when the terminal was made. */
  private reset(): void {
    this.grid = this.blankGrid();
    this.kept = null;
    this.x = 0; this.y = 0;
    this.wrapNext = false;
    this.autowrap = true;
    this.insert = false;
    this.origin = false;
    this.reverseWrap = false;
    this.lost = false;
    this.top = 0; this.bottom = this.rows - 1;
    this.tone = 0;
    this.saved = { x: 0, y: 0, tone: 0 };
    this.tabs = this.defaultTabs(0);
    // `newline` (CSI 20 h) is not reset: in xterm.js it is an option of the terminal, and a reset leaves it.
  }

  /** `CSI ! p`: the modes and margins as they began, the screen and the cursor left where they are. */
  private softReset(): void {
    this.top = 0; this.bottom = this.rows - 1;
    this.tone = 0;
    this.autowrap = true;
    this.insert = false;
    this.origin = false;
    this.reverseWrap = false;
    this.saved = { x: 0, y: 0, tone: 0 };
  }

  /* ───────────────────────────── the cursor ───────────────────────────── */

  /** The cursor brought inside the screen, or inside the margins in origin mode. Ends a pending wrap. */
  private clampCursor(): void {
    this.wrapNext = false;
    this.x = Math.min(this.cols - 1, Math.max(0, this.x));
    this.y = this.origin ? Math.min(this.bottom, Math.max(this.top, this.y)) : Math.min(this.rows - 1, Math.max(0, this.y));
  }

  /** Put the cursor at a column and a row; in origin mode the row is counted from the top margin. */
  private setCursor(x: number, y: number): void {
    this.x = x;
    this.y = this.origin ? this.top + y : y;
    this.clampCursor();
  }

  private moveCursor(dx: number, dy: number): void {
    this.clampCursor();
    this.setCursor(this.x + dx, this.y + dy);
  }

  private nextStop(from: number): number {
    let x = from;
    do { x++; } while (x < this.cols && !this.tabs.has(x));
    return x >= this.cols ? this.cols - 1 : x;
  }

  private prevStop(from: number): number {
    let x = from;
    do { x--; } while (x > 0 && !this.tabs.has(x));
    return x < 0 ? 0 : x;
  }

  private defaultTabs(from: number): Set<number> {
    const tabs = new Set<number>();
    for (let stop = from; stop < this.cols; stop += TAB_WIDTH) tabs.add(stop);
    return tabs;
  }

  /* ───────────────────────────── CSI ───────────────────────────── */

  /** A whole CSI: its marker, parameters and intermediates are in hand, and this is its final byte. */
  private csi(final: string): void {
    const params = this.params;
    const first = params[0] ?? 0;
    const n = first || 1;

    if (this.marker === '?' && this.inter === '') {
      if (final === 'h' || final === 'l') this.privateModes(params, final === 'h');
      else if (final === 'J') this.eraseDisplay(first, true);
      else if (final === 'K') this.eraseLine(first, true);
      return;
    }
    // Any other marker, or a marker with intermediates, is a function this does not model: nothing on the grid.
    if (this.marker) return;

    if (this.inter) {
      if (this.inter === '!' && final === 'p') this.softReset();
      else if (this.inter === '"' && final === 'q') { if (first === 1) this.tone |= PROTECTED; else if (first === 0 || first === 2) this.tone &= ~PROTECTED; }
      else if (this.inter === ' ' && final === '@') this.shiftColumns(0, n, false);
      else if (this.inter === ' ' && final === 'A') this.shiftColumns(0, n, true);
      else if (this.inter === "'" && final === '}') { this.clampCursor(); this.shiftColumns(this.x, n, true); }
      else if (this.inter === "'" && final === '~') { this.clampCursor(); this.shiftColumns(this.x, n, false); }
      return;
    }

    switch (final) {
      case 'A': { const room = this.y - this.top; this.moveCursor(0, -(room >= 0 ? Math.min(room, n) : n)); break; }
      case 'B': { const room = this.bottom - this.y; this.moveCursor(0, room >= 0 ? Math.min(room, n) : n); break; }
      case 'C': case 'a': this.moveCursor(n, 0); break;
      case 'D': this.moveCursor(-n, 0); break;
      case 'E': { const room = this.bottom - this.y; this.moveCursor(0, room >= 0 ? Math.min(room, n) : n); this.x = 0; break; }
      case 'F': { const room = this.y - this.top; this.moveCursor(0, -(room >= 0 ? Math.min(room, n) : n)); this.x = 0; break; }
      case 'G': case '`': this.setCursor(n - 1, this.y); break;
      case 'd': this.setCursor(this.x, n - 1); break;
      case 'e': this.moveCursor(0, n); break;
      case 'H': case 'f': this.setCursor(params.length >= 2 ? (params[1] || 1) - 1 : 0, n - 1); break;
      case 'I': if (!this.wrapNext) for (let k = Math.min(n, this.cols); k > 0; k--) this.x = this.nextStop(this.x); break;
      case 'Z': if (!this.wrapNext) for (let k = Math.min(n, this.cols); k > 0; k--) this.x = this.prevStop(this.x); break;
      case 'g': if (first === 0) this.tabs.delete(this.x); else if (first === 3) this.tabs.clear(); break;
      case 'J': this.eraseDisplay(first, false); break;
      case 'K': this.eraseLine(first, false); break;
      case 'X': this.clampCursor(); this.eraseInRow(this.grid[this.y]!, this.x, Math.min(this.cols, this.x + n), false); break;
      case '@': {
        this.clampCursor();
        const row = this.grid[this.y]!;
        const count = Math.min(n, this.cols - this.x);
        row.cells.splice(this.x, 0, ...new Array<string>(count).fill(' '));
        row.tones.splice(this.x, 0, ...new Array<number>(count).fill(0));
        row.cells.length = this.cols;
        row.tones.length = this.cols;
        this.mendRow(row);
        break;
      }
      case 'P': {
        this.clampCursor();
        const row = this.grid[this.y]!;
        const count = Math.min(n, this.cols - this.x);
        row.cells.splice(this.x, count);
        row.tones.splice(this.x, count);
        while (row.cells.length < this.cols) { row.cells.push(' '); row.tones.push(0); }
        this.mendRow(row);
        break;
      }
      case 'L':
        this.clampCursor();
        if (this.y >= this.top && this.y <= this.bottom) { this.scrollDown(Math.min(n, this.bottom - this.y + 1), this.y); this.x = 0; }
        break;
      case 'M':
        this.clampCursor();
        if (this.y >= this.top && this.y <= this.bottom) { this.scrollUp(Math.min(n, this.bottom - this.y + 1), this.y); this.x = 0; }
        break;
      case 'S': this.scrollUp(Math.min(n, this.bottom - this.top + 1), this.top); break;
      case 'T': this.scrollDown(Math.min(n, this.bottom - this.top + 1), this.top); break;
      case 'r': {
        const t = n;
        const second = params.length >= 2 ? params[1]! : 0;
        const b = second === 0 || second > this.rows ? this.rows : second;
        // A region that is not one changes nothing, the cursor included.
        if (b > t) { this.top = t - 1; this.bottom = b - 1; this.setCursor(0, 0); }
        break;
      }
      case 's': this.saved = { x: this.x, y: this.y, tone: this.tone }; break;
      case 'u': this.restore(); break;
      case 'h': case 'l':
        for (const p of params) { if (p === 4) this.insert = final === 'h'; else if (p === 20) this.newline = final === 'h'; }
        break;
      case 'm': this.sgr(); break;
      case 'b': {
        // Only straight after a printed character, as xterm.js has it.
        const what = this.last;
        if (!what) break;
        for (let k = Math.min(n, this.cols * this.rows * 2); k > 0; k--) {
          for (const piece of what) this.print(piece, piece.codePointAt(0)!);
        }
        break;
      }
      default: break;
    }
  }

  private privateModes(params: readonly number[], on: boolean): void {
    for (const p of params) {
      if (p === 6) { this.origin = on; this.setCursor(0, 0); }
      else if (p === 7) this.autowrap = on;
      else if (p === 45) this.reverseWrap = on;
      else if (p === 1048) { if (on) this.saved = { x: this.x, y: this.y, tone: this.tone }; else this.restore(); }
      else if (p === 1049 || p === 1047 || p === 47) {
        if (on) { if (p === 1049) this.saved = { x: this.x, y: this.y, tone: this.tone }; this.toAlternate(); }
        else { this.toMain(); if (p === 1049) this.restore(); }
      }
    }
  }

  /** SGR: of everything it sets, faint and inverse are kept. The colours' own numbers are stepped over as xterm.js steps. */
  private sgr(): void {
    const params = this.params;
    for (let i = 0; i < params.length; i++) {
      const p = params[i]!;
      if (p === 0) this.tone = 0;
      else if (p === 2) this.tone |= FAINT;
      else if (p === 22) this.tone &= ~FAINT;
      else if (p === 7) this.tone |= INVERSE;
      else if (p === 27) this.tone &= ~INVERSE;
      else if (p === 38 || p === 48 || p === 58) i += this.colourLength(i);
    }
  }

  /**
   * How many parameters after a 38, 48 or 58 belong to it: `5;n` is two, `2;r;g;b` four, and with
   * colons it is all one parameter. The count is xterm.js's own (`_extractColor`), odd cases and all,
   * so that a 2 or a 7 inside a colour is never read as faint or inverse, nor one outside it missed.
   */
  private colourLength(at: number): number {
    const params = this.params;
    let mode = 0;
    let space = 0;
    let advance = 0;
    do {
      if (advance + space === 1) mode = params[at + advance]!;
      if (this.subs[at + advance]) break;
      if ((mode === 5 && advance + space >= 2) || (mode === 2 && advance + space >= 5)) break;
      if (mode) space = 1;
    } while (++advance + at < params.length && advance + space < 6);
    return advance;
  }

  /* ───────────────────────────── the grid ───────────────────────────── */

  private blankRow(): Row {
    return { cells: new Array<string>(this.cols).fill(' '), tones: new Array<number>(this.cols).fill(0) };
  }

  private blankGrid(): Row[] {
    return Array.from({ length: this.rows }, () => this.blankRow());
  }

  /** Cells made blank, from one column up to another. A selective erase leaves protected cells. */
  private eraseInRow(row: Row, from: number, to: number, selective: boolean): void {
    for (let c = Math.max(0, from); c < Math.min(this.cols, to); c++) {
      if (selective && row.tones[c]! & PROTECTED) continue;
      row.cells[c] = ' ';
      row.tones[c] = 0;
    }
    this.mendRow(row);
  }

  private eraseDisplay(what: number, selective: boolean): void {
    // From a pending wrap the cursor is past the last column: there is nothing after it on its row.
    const x = this.wrapNext ? this.cols : this.x;
    const whole = (r: number): void => { if (selective) this.eraseInRow(this.grid[r]!, 0, this.cols, true); else this.grid[r] = this.blankRow(); };
    if (what === 0) { this.eraseInRow(this.grid[this.y]!, x, this.cols, selective); for (let r = this.y + 1; r < this.rows; r++) whole(r); }
    else if (what === 1) { for (let r = 0; r < this.y; r++) whole(r); this.eraseInRow(this.grid[this.y]!, 0, x + 1, selective); }
    else if (what === 2) { for (let r = 0; r < this.rows; r++) whole(r); }
    // 3 clears the scrollback, which is not kept here.
  }

  private eraseLine(what: number, selective: boolean): void {
    const x = this.wrapNext ? this.cols : this.x;
    const row = this.grid[this.y]!;
    if (what === 0) this.eraseInRow(row, x, this.cols, selective);
    else if (what === 1) this.eraseInRow(row, 0, x + 1, selective);
    else if (what === 2) this.eraseInRow(row, 0, this.cols, selective);
  }

  /** Columns put in or taken out at `at`, on every row inside the margins, when the cursor is inside them. */
  private shiftColumns(at: number, count: number, insert: boolean): void {
    if (this.y > this.bottom || this.y < this.top) return;
    const n = Math.min(count, this.cols - at);
    for (let r = this.top; r <= this.bottom; r++) {
      const row = this.grid[r]!;
      if (insert) {
        row.cells.splice(at, 0, ...new Array<string>(n).fill(' '));
        row.tones.splice(at, 0, ...new Array<number>(n).fill(0));
        row.cells.length = this.cols;
        row.tones.length = this.cols;
      } else {
        row.cells.splice(at, n);
        row.tones.splice(at, n);
        while (row.cells.length < this.cols) { row.cells.push(' '); row.tones.push(0); }
      }
      this.mendRow(row);
    }
  }

  /** A wide character cut in half leaves no half behind: its other cell becomes a blank. */
  private mendRow(row: Row): void {
    const cells = row.cells;
    for (let c = 0; c < this.cols; c++) {
      if (cells[c] === '' && (c === 0 || !isWideCell(cells[c - 1]!))) cells[c] = ' ';
      else if (cells[c] !== '' && isWideCell(cells[c]!) && cells[c + 1] !== '') cells[c] = ' ';
    }
  }

  private scrollUp(count: number, from: number): void {
    for (let k = 0; k < count; k++) {
      this.grid.splice(from, 1);
      this.grid.splice(this.bottom, 0, this.blankRow());
    }
  }

  private scrollDown(count: number, from: number): void {
    for (let k = 0; k < count; k++) {
      this.grid.splice(this.bottom, 1);
      this.grid.splice(from, 0, this.blankRow());
    }
  }

  private lineFeed(): void {
    if (this.y === this.bottom) this.scrollUp(1, this.top);
    else if (this.y < this.rows - 1) this.y++;
  }

  /** Down one row, scrolling at the bottom margin: IND, and the line feed of NEL. */
  private index(): void {
    this.clampCursor();
    this.lineFeed();
  }

  private reverseIndex(): void {
    if (this.y === this.top) this.scrollDown(1, this.top);
    else if (this.y > 0) this.y--;
  }

  /** To the alternate screen: blank, the cursor where it was. Already there, nothing happens. */
  private toAlternate(): void {
    if (this.kept) return;
    this.kept = { grid: this.grid, top: this.top, bottom: this.bottom, saved: this.saved, tabs: this.tabs };
    this.grid = this.blankGrid();
    this.top = 0; this.bottom = this.rows - 1;
    this.saved = { x: 0, y: 0, tone: 0 };
    this.tabs = this.defaultTabs(0);
  }

  /** Back to the main screen as it was left, the cursor where it is now. */
  private toMain(): void {
    if (!this.kept) return;
    this.grid = this.kept.grid;
    this.top = this.kept.top; this.bottom = this.kept.bottom;
    this.saved = this.kept.saved;
    this.tabs = this.kept.tabs;
    this.kept = null;
  }

  private print(ch: string, cp: number): void {
    if (isZeroWidth(cp)) {
      // Joined to the character before it, wherever that is.
      let c = this.wrapNext ? this.x : this.x - 1;
      const cells = this.grid[this.y]!.cells;
      if (c >= 0 && cells[c] === '') c--;
      if (c >= 0 && cells[c]!.length < 16) { cells[c] += ch; if (this.last) this.last += ch; }
      return;
    }
    const width = isWide(cp) ? 2 : 1;
    if (this.wrapNext || (width === 2 && this.x === this.cols - 1)) {
      if (this.autowrap) {
        // A wide character that does not fit leaves the last cell blank behind it.
        if (!this.wrapNext) { const old = this.grid[this.y]!; old.cells[this.cols - 1] = ' '; old.tones[this.cols - 1] = 0; this.mendRow(old); }
        this.x = 0;
        this.lineFeed();
      } else if (width === 2) { this.wrapNext = false; return; }
      this.wrapNext = false;
    }
    const row = this.grid[this.y]!;
    const cells = row.cells;
    if (this.insert) {
      cells.splice(this.x, 0, ...new Array<string>(width).fill(' '));
      row.tones.splice(this.x, 0, ...new Array<number>(width).fill(0));
      cells.length = this.cols;
      row.tones.length = this.cols;
      this.mendRow(row);
    }
    if (cells[this.x] === '' && this.x > 0) cells[this.x - 1] = ' ';
    cells[this.x] = ch;
    row.tones[this.x] = this.tone;
    if (width === 2 && this.x + 1 < this.cols) {
      if (this.x + 2 < this.cols && cells[this.x + 2] === '') cells[this.x + 2] = ' ';
      cells[this.x + 1] = '';
      row.tones[this.x + 1] = this.tone;
    } else if (this.x + 1 < this.cols && cells[this.x + 1] === '') cells[this.x + 1] = ' ';
    this.last = ch;
    this.x += width;
    if (this.x >= this.cols) { this.x = this.cols - 1; this.wrapNext = true; }
  }
}

function isWideCell(cell: string): boolean {
  const cp = cell.codePointAt(0);
  return cp !== undefined && isWide(cp);
}

function clampSize(value: number, min: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}
