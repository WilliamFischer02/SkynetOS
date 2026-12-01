/**
 * The injector's wire, and its coordinates (docs/13-GESTURE.md § Contract C).
 *
 * Two things are held here.
 *
 * THE WIRE (src/inject/wire.ts). Main speaks to the helper in lines, and the helper is C# that
 * this test cannot run. So every line main can write is checked against the exact grammar the C#
 * `Handle` accepts, and every line the helper is known to write (several are copied from real
 * runs on 2026-11-29) is parsed back. Anything outside the vocabulary must fail to encode: no
 * key but Ctrl, no third button, no text, no number that is not one.
 *
 * COORDINATE PARITY. `toAbsolute` (packages/shared/os-command.ts) is the contract's mapping from
 * a virtual-desktop pixel to SendInput's 0..65535. The helper does it in whole numbers (`Norm`).
 * The vectors below are for the desk as measured (three displays, one portrait at negative x); they
 * pin `toAbsolute` itself, a TypeScript copy of `Norm` is proved identical to it across the whole
 * desk, and the C# is pinned to that same formula by its source. The real C# is then compared with
 * `toAbsolute` on the real desk by `npm run gesture:inject:report` (several hundred pixels, in a
 * dry run: the helper logs what it would send and sends nothing).
 */

import { describe, expect, it } from 'vitest';
import { toAbsolute, type OsCommand } from '../packages/shared/os-command.js';
import { INJECT_HELPER_CS } from '../src/inject/helper.js';
import { COORD_LIMIT, WHEEL_LIMIT, WIRE_VERSION, encodeBatch, encodeCommand, parseHelperLine, pretendLine } from '../src/inject/wire.js';

/** What the C# `Handle` accepts, line by line: `<seq> <op> [args]`, at most 96 characters. */
const HELPER_GRAMMAR = /^\d+ (m -?\d+ -?\d+|b [lr] [01]|w -?\d+ -?\d+|c [01]|r \S+|v [01]{3}|h|\.)$/;

const down = (button: 'left' | 'right'): OsCommand => ({ op: 'button', button, down: true });
const up = (button: 'left' | 'right'): OsCommand => ({ op: 'button', button, down: false });

describe('what main writes to the helper', () => {
  it('spells each command of the contract as one short line', () => {
    expect(encodeCommand({ op: 'move', x: -1920, y: 82 })).toBe('m -1920 82');
    expect(encodeCommand(down('left'))).toBe('b l 1');
    expect(encodeCommand(up('left'))).toBe('b l 0');
    expect(encodeCommand(down('right'))).toBe('b r 1');
    expect(encodeCommand(up('right'))).toBe('b r 0');
    expect(encodeCommand({ op: 'wheel', dy: 120, dx: 0 })).toBe('w 120 0');
    expect(encodeCommand({ op: 'wheel', dy: -240, dx: 120 })).toBe('w -240 120');
    expect(encodeCommand({ op: 'ctrl', down: true })).toBe('c 1');
    expect(encodeCommand({ op: 'ctrl', down: false })).toBe('c 0');
    expect(encodeCommand({ op: 'release', reason: 'paused' })).toBe('r paused');
    expect(encodeCommand({ op: 'release', reason: 'display-changed' })).toBe('r display-changed');
    expect(encodeCommand({ op: 'recover', held: { left: true, right: false, ctrl: true } })).toBe('v 101');
    expect(encodeCommand({ op: 'recover', held: { left: false, right: true, ctrl: false } })).toBe('v 010');
    expect(encodeCommand({ op: 'heartbeat' })).toBe('h');
  });

  it('writes whole pixels: the helper takes no fractions', () => {
    expect(encodeCommand({ op: 'move', x: 10.4, y: 10.6 })).toBe('m 10 11');
    expect(encodeCommand({ op: 'move', x: -0.4, y: -0.6 })).toBe('m 0 -1');
    expect(encodeCommand({ op: 'wheel', dy: 119.6, dx: -0.2 })).toBe('w 120 0');
  });

  it('clamps what no desktop and no wheel could mean', () => {
    expect(encodeCommand({ op: 'move', x: 1e12, y: -1e12 })).toBe(`m ${COORD_LIMIT} -${COORD_LIMIT}`);
    expect(encodeCommand({ op: 'wheel', dy: 1e9, dx: -1e9 })).toBe(`w ${WHEEL_LIMIT} -${WHEEL_LIMIT}`);
    expect(WHEEL_LIMIT).toBe(4800);
  });

  it('refuses everything outside the vocabulary: a key, text, a third button, a number that is not one', () => {
    const outside: unknown[] = [
      null, 'move', 7, {},
      { op: 'key', vk: 0x5b }, { op: 'type', text: 'rm -rf' }, { op: 'shell', line: 'calc' },
      { op: 'button', button: 'middle', down: true }, { op: 'button', button: 'left', down: 1 }, { op: 'button', button: 'left' },
      { op: 'move', x: Number.NaN, y: 0 }, { op: 'move', x: '5', y: 0 }, { op: 'move', x: Number.POSITIVE_INFINITY, y: 0 }, { op: 'move', x: 5 },
      { op: 'wheel', dy: 120 }, { op: 'wheel', dy: '120', dx: 0 }, { op: 'ctrl' }, { op: 'ctrl', down: 'yes' },
      { op: 'recover' }, { op: 'recover', held: null }
    ];
    for (const command of outside) expect(encodeCommand(command as OsCommand), JSON.stringify(command)).toBeNull();
  });

  it('a release with a reason this build has not heard of still releases', () => {
    expect(encodeCommand({ op: 'release', reason: 'something new' as never })).toBe('r deadman');
    expect(encodeCommand({ op: 'release' } as never)).toBe('r deadman');
  });

  it('a recover names only what is literally true: nothing else can become a 1', () => {
    expect(encodeCommand({ op: 'recover', held: { left: 1, right: 'yes', ctrl: {} } as never })).toBe('v 000');
    expect(encodeCommand({ op: 'recover', held: {} as never })).toBe('v 000');
  });

  it('a batch is its commands, each with the batch number, then one line that ends it', () => {
    expect(encodeBatch(12, [{ op: 'move', x: -1920, y: 82 }, down('left'), { op: 'heartbeat' }])).toEqual({ text: '12 m -1920 82\n12 b l 1\n12 h\n12 .\n', dropped: 0 });
    expect(encodeBatch(5, [])).toEqual({ text: '5 .\n', dropped: 0 });
  });

  it('drops the bad commands of a batch and keeps the good ones', () => {
    const batch = encodeBatch(4, [down('left'), { op: 'key', vk: 13 } as never, up('left')]);
    expect(batch).toEqual({ text: '4 b l 1\n4 b l 0\n4 .\n', dropped: 1 });
  });

  it('every line it can write is one the helper accepts, and nothing can smuggle a second line in', () => {
    const every: OsCommand[] = [
      { op: 'move', x: -2640, y: 153 }, { op: 'move', x: 1919.9, y: 1432.2 }, { op: 'move', x: -1e9, y: 1e9 },
      down('left'), up('left'), down('right'), up('right'),
      { op: 'wheel', dy: 120, dx: -120 }, { op: 'wheel', dy: -1e9, dx: 1e9 },
      { op: 'ctrl', down: true }, { op: 'ctrl', down: false },
      { op: 'release', reason: 'emergency-stop' }, { op: 'release', reason: 'x\n9 b l 1' as never },
      { op: 'recover', held: { left: true, right: true, ctrl: true } },
      { op: 'heartbeat' }
    ];
    const { text, dropped } = encodeBatch(987654321, every);
    expect(dropped).toBe(0);
    const lines = text.split('\n');
    expect(lines.pop()).toBe('');
    expect(lines).toHaveLength(every.length + 1);
    for (const line of lines) {
      expect(line, line).toMatch(HELPER_GRAMMAR);
      expect(line.length).toBeLessThanOrEqual(96);
    }
  });

  it('the grammar here is the one the C# switches on, plus the one letter only a dry run obeys', () => {
    for (const op of ['m', 'b', 'w', 'c', 'r', 'v', 'h', '.']) expect(INJECT_HELPER_CS).toContain(`case '${op}':`);
    expect([...INJECT_HELPER_CS.matchAll(/case '(.)':/g)].map((m) => m[1]).sort()).toEqual(['.', 'b', 'c', 'h', 'm', 'r', 't', 'v', 'w']);
    expect(INJECT_HELPER_CS).toContain("case 't': ok = dry != null && p.Length == 4 && Pretend(p[2], p[3]); break;");
    expect(INJECT_HELPER_CS).toContain('line.Length <= 96');
  });

  it('the pretend lines, which only tests write and only a dry run obeys', () => {
    expect(pretendLine(3, { reset: true })).toBe('3 t z 0\n');
    expect(pretendLine(3, { blocked: true })).toBe('3 t b 1\n');
    expect(pretendLine(3, { blocked: false })).toBe('3 t b 0\n');
    expect(pretendLine(3, { unblockAfterMs: 900 })).toBe('3 t u 900\n');
    // Two windows, said separately: the one under the cursor, then the one in front.
    expect(pretendLine(3, { console: { underCursor: true, inFront: false } })).toBe('3 t c 10\n');
    expect(pretendLine(3, { console: { underCursor: false, inFront: true } })).toBe('3 t c 01\n');
    expect(pretendLine(3, { console: { underCursor: true, inFront: true } })).toBe('3 t c 11\n');
    expect(pretendLine(3, { console: { underCursor: false, inFront: false } })).toBe('3 t c 00\n');
    expect(INJECT_HELPER_CS).toContain('if (what == "c" && BitString(value, 2)) { simConsoleUnder = value[0] == \'1\'; simConsoleFront = value[1] == \'1\'; return true; }');
    expect(pretendLine(3, { windowsSaysDown: { left: true, right: false, ctrl: true } })).toBe('3 t k 101\n');
    expect(pretendLine(3, { handHolds: { left: false, right: true } })).toBe('3 t n 01\n');
    expect(pretendLine(3, { refuse: true })).toBe('3 t f 1\n');
    // Integrity levels, one letter per window, in the order of the console line: under the cursor, then in front.
    expect(pretendLine(3, { integrity: { underCursor: 'high', inFront: 'medium' } })).toBe('3 t i hm\n');
    expect(pretendLine(3, { integrity: { underCursor: 'low', inFront: 'system' } })).toBe('3 t i ls\n');
    // "Windows would not say" and "no window there" are said, not left to a default.
    expect(pretendLine(3, { integrity: { underCursor: 'unreadable', inFront: 'none' } })).toBe('3 t i x-\n');
    expect(pretendLine(3, { ownIntegrity: 'high' })).toBe('3 t o h\n');
    expect(pretendLine(3, { ownIntegrity: 'unreadable' })).toBe('3 t o x\n');
    // An untrusted window arriving at one instant, and a bug that throws.
    expect(pretendLine(3, { untrustedArrives: 'when-asked' })).toBe('3 t a k\n');
    expect(pretendLine(3, { untrustedArrives: 'before-send' })).toBe('3 t a d\n');
    expect(pretendLine(3, { untrustedArrives: 'after-send' })).toBe('3 t a s\n');
    expect(pretendLine(3, { crash: true })).toBe('3 t x 0\n');
    // The helper reads each of them where it reads the others, and a window can be "none" where the helper itself cannot.
    for (const letter of ['i', 'o', 'a', 'x']) expect(INJECT_HELPER_CS).toContain(`if (what == "${letter}" && `);
    expect(INJECT_HELPER_CS).toContain("return level != NO_WINDOW || (window && c == '-');");
    // No command of the contract can be made to spell one: `t` is not in the encoder at all.
    for (const op of ['t', 'pretend', 'sim']) expect(encodeCommand({ op } as never)).toBeNull();
  });
});

describe('what the helper writes back', () => {
  it('hello: who it is and what it managed', () => {
    // The shape of a real start on this desk (an elevated shell, a dry run).
    expect(parseHelperLine('H 2 16256 0 2 1 1 40 1')).toEqual({
      t: 'hello',
      info: { wire: 2, pid: 16256, dpiBefore: 0, dpiAfter: 2, elevated: true, dry: true, inputSize: 40, hook: true }
    });
    expect(parseHelperLine('H 2 4242 2 2 0 0 40 0')).toMatchObject({ info: { elevated: false, dry: false, hook: false } });
    expect(WIRE_VERSION).toBe(2);
    expect(INJECT_HELPER_CS).toContain('const int WIRE = 2;');
  });

  it('the desktop: the bounds SendInput normalises across, and every display', () => {
    expect(parseHelperLine('D -2640 0 4560 1433 3 -1920 82 1920 1080 0 -2640 153 720 1280 0 0 0 1920 1080 1')).toEqual({
      t: 'desktop',
      desktop: {
        x: -2640, y: 0, width: 4560, height: 1433,
        displays: [
          { x: -1920, y: 82, width: 1920, height: 1080, primary: false },
          { x: -2640, y: 153, width: 720, height: 1280, primary: false },
          { x: 0, y: 0, width: 1920, height: 1080, primary: true }
        ]
      }
    });
    expect(parseHelperLine('D 0 0 0 0 0')).toEqual({ t: 'desktop', desktop: { x: 0, y: 0, width: 0, height: 0, displays: [] } });
  });

  it('a report: what is held, what is owed, where the cursor is, when a hand last touched the mouse, and why it was sent', () => {
    expect(parseHelperLine('R 1 101 001 419 325 1796002016310 0 10 5 0 0 12 340 6 9 2 b')).toEqual({
      t: 'report',
      report: {
        seq: 1,
        held: { left: true, right: false, ctrl: true },
        owed: { left: false, right: false, ctrl: true },
        cursor: { x: 419, y: 325 },
        physicalAt: 1796002016310,
        blocked: false,
        console: true,
        consoleUnder: true,
        consoleFront: false,
        sent: 5, failed: 0, bad: 0, movesInjected: 12, movesByHand: 340, clicksByHand: 6, wheelsByHand: 9, owedSent: 2,
        why: 'batch'
      }
    });
    // The first report of a start from a terminal: the terminal in front, the cursor over something else.
    expect(parseHelperLine('R 0 000 000 363 894 - 0 01 0 0 0 0 0 0 0 0 s')).toMatchObject({ report: { cursor: { x: 363, y: 894 }, physicalAt: null, blocked: false, console: true, why: 'start' } });
    expect(parseHelperLine('R 0 000 000 -1920 82 - 1 00 0 0 0 0 0 0 0 0 s')).toMatchObject({ report: { cursor: { x: -1920, y: 82 }, blocked: true, console: false } });
    expect(parseHelperLine('R 7 010 000 0 0 - 0 00 9 2 4 0 0 0 0 0 d')).toMatchObject({ report: { held: { left: false, right: true, ctrl: false }, failed: 2, bad: 4, why: 'deadman' } });
    expect(parseHelperLine('R 8 000 000 0 0 - 0 00 11 0 0 0 0 0 0 0 e')).toMatchObject({ report: { why: 'eof' } });
    expect(parseHelperLine('R 8 000 000 0 0 - 0 00 11 0 0 0 0 0 0 0 i')).toMatchObject({ report: { why: 'idle' } });
  });

  it('console is two digits, the window under the cursor and the window in front: EITHER one makes `console` true', () => {
    const says = (digits: string): unknown => {
      const line = parseHelperLine(`R 0 000 000 5 5 - 0 ${digits} 0 0 0 0 0 0 0 0 i`);
      return line?.t === 'report' ? { console: line.report.console, under: line.report.consoleUnder, front: line.report.consoleFront } : null;
    };
    // A terminal under the cursor with a normal window in front (JARVIS in front, the pointer over an agent's terminal).
    expect(says('10')).toEqual({ console: true, under: true, front: false });
    // A terminal in front with a normal window under the cursor.
    expect(says('01')).toEqual({ console: true, under: false, front: true });
    expect(says('11')).toEqual({ console: true, under: true, front: true });
    // Only neither is false.
    expect(says('00')).toEqual({ console: false, under: false, front: false });
  });

  it('an up that went out behind an elevated window: still held, and owed, until Windows says otherwise', () => {
    // The shape the real helper wrote in a dry run: the up was "sent", and is not believed.
    expect(parseHelperLine('R 2 100 100 363 894 - 1 00 2 0 0 0 0 0 0 0 b')).toMatchObject({
      report: { held: { left: true, right: false, ctrl: false }, owed: { left: true, right: false, ctrl: false }, blocked: true, sent: 2, owedSent: 0 }
    });
    // ...and after the elevated window left: sent again, counted, and reported as it happened.
    expect(parseHelperLine('R 4 100 100 363 894 - 0 00 3 0 0 0 0 0 0 1 o')).toMatchObject({ report: { held: { left: true }, owed: { left: true }, owedSent: 1, why: 'owed' } });
    expect(parseHelperLine('R 4 000 000 363 894 - 0 00 3 0 0 0 0 0 0 1 o')).toMatchObject({ report: { held: { left: false }, owed: { left: false }, why: 'owed' } });
  });

  it('a hand that only clicked, or only turned the wheel, is still a hand: the counts say which', () => {
    // No move without the flag at all, yet physicalAt is set: a click and two wheel turns did it.
    expect(parseHelperLine('R 3 000 000 100 100 1796002016310 0 00 0 0 0 4 0 1 2 0 i')).toMatchObject({
      report: { physicalAt: 1796002016310, movesInjected: 4, movesByHand: 0, clicksByHand: 1, wheelsByHand: 2 }
    });
  });

  it('fatal: its last words', () => {
    expect(parseHelperLine('F IOException: the pipe is being closed')).toEqual({ t: 'fatal', error: 'IOException: the pipe is being closed' });
  });

  it('tolerates the carriage return a Windows console may add', () => {
    expect(parseHelperLine('R 8 000 000 0 0 - 0 00 11 0 0 0 0 0 0 0 i\r')).toMatchObject({ t: 'report' });
  });

  it('anything else is not a message: a compiler warning, a half line, a wrong count, an older helper', () => {
    // The line every one below is one field away from. If this did not parse, the list would prove nothing.
    expect(parseHelperLine('R 1 000 000 0 0 - 0 00 0 0 0 0 0 0 0 0 b')).toMatchObject({ t: 'report' });
    const junk = [
      '', 'WARNING: something', 'R', 'R 1 101 419 325',
      'R x 000 000 0 0 - 0 00 0 0 0 0 0 0 0 0 b', // the batch number
      'R 1 1x1 000 0 0 - 0 00 0 0 0 0 0 0 0 0 b', // held
      'R 1 000 0x0 0 0 - 0 00 0 0 0 0 0 0 0 0 b', // owed
      'R 1 000 00 0 0 - 0 00 0 0 0 0 0 0 0 0 b', // owed, two digits
      'R 1 000 000 0 0 soon 0 00 0 0 0 0 0 0 0 0 b', // physicalAt
      'R 1 000 000 0 0 - 2 00 0 0 0 0 0 0 0 0 b', // blocked
      'R 1 000 000 0 0 - 0 maybe 0 0 0 0 0 0 0 0 b', // console
      'R 1 000 000 0 0 - 0 0 0 0 0 0 0 0 0 0 b', // console, one digit: the helper that judged only the window in front
      'R 1 000 000 0 0 - 0 1 0 0 0 0 0 0 0 0 b', // ...and its "yes" must not be read as anything either
      'R 1 000 000 0 0 - 0 02 0 0 0 0 0 0 0 0 b', // console, a digit that is not 0 or 1
      'R 1 000 000 0 0 - 0 000 0 0 0 0 0 0 0 0 b', // console, three digits
      'R 1 000 000 0 0 - 0 00 0 0 0 0 0 0 0 0 z', // why
      'R 1 000 000 0 0 - 0 00 0 0 0 0 0 0 0 x b', // owedSent
      'R 1 000 0 0 - 0 0 0 0 0 0 0 0 b', // wire 1: no owed, no console, no owedSent
      'H 1 2 3', 'D 0 0 10 10 2 0 0 10 10 1', 'D 0 0 10 10 1 0 0 10 10 yes'
    ];
    for (const line of junk) expect(parseHelperLine(line), line).toBeNull();
  });
});

/* ────────────────────────── coordinates ────────────────────────── */

/** The desk, read off this machine on 2026-11-29 (GetSystemMetrics 76..79, EnumDisplayMonitors). */
const DESK = { x: -2640, y: 0, width: 4560, height: 1433 };
const DISPLAYS = [
  { x: 0, y: 0, width: 1920, height: 1080 },
  { x: -1920, y: 82, width: 1920, height: 1080 },
  { x: -2640, y: 153, width: 720, height: 1280 }
];

/** pixel x, pixel y, normalised x, normalised y. The last of the first group was read out of the real helper. */
const VECTORS: [number, number, number, number][] = [
  // the primary's four corners
  [0, 0, 37950, 0],
  [1919, 0, 65535, 0],
  [0, 1079, 37950, 49380],
  [1919, 1079, 65535, 49380],
  // the second landscape panel, left of the primary and 82 px lower
  [-1920, 82, 10350, 3753],
  [-1, 82, 37935, 3753],
  [-1920, 1161, 10350, 53133],
  [-1, 1161, 37935, 53133],
  // the portrait panel, the leftmost edge of the desktop
  [-2640, 153, 0, 7002],
  [-1921, 153, 10336, 7002],
  [-2640, 1432, 0, 65535],
  [-1921, 1432, 10336, 65535],
  // "move 100 200 as 39387 9153": the helper's own dry-run log
  [100, 200, 39387, 9153],
  // the desktop's own corners, the centre of each display, and two pixels far outside
  [-2640, 0, 0, 0],
  [1919, 1432, 65535, 65535],
  [960, 540, 51750, 24713],
  [-960, 622, 24150, 28466],
  [-2280, 793, 5175, 36291],
  [-5000, -50, 0, 0],
  [5000, 5000, 65535, 65535]
];

/** `SkyInject.Norm`, line for line, in TypeScript. The source test below ties the C# to it. */
function norm(v: number, origin: number, size: number): number {
  const span = Math.max(1, size - 1);
  const a = v - origin;
  if (a <= 0) return 0;
  if (a >= span) return 65535;
  return Math.floor((2 * a * 65535 + span) / (2 * span));
}

describe('coordinate parity on three displays, one of them a portrait panel at negative x', () => {
  it('toAbsolute gives exactly these numbers on this desk', () => {
    for (const [x, y, nx, ny] of VECTORS) expect(toAbsolute(x, y, DESK), `${x}, ${y}`).toEqual({ nx, ny });
  });

  it('the helper\'s whole-number formula gives exactly the same numbers', () => {
    for (const [x, y, nx, ny] of VECTORS) expect([norm(x, DESK.x, DESK.width), norm(y, DESK.y, DESK.height)], `${x}, ${y}`).toEqual([nx, ny]);
  });

  it('and the same as toAbsolute for every column and every row of the desk, and beyond its edges', () => {
    for (let x = DESK.x - 10; x <= DESK.x + DESK.width + 10; x++) expect(norm(x, DESK.x, DESK.width)).toBe(toAbsolute(x, 0, DESK).nx);
    for (let y = DESK.y - 10; y <= DESK.y + DESK.height + 10; y++) expect(norm(y, DESK.y, DESK.height)).toBe(toAbsolute(0, y, DESK).ny);
  });

  it('and on desks of other sizes, including the degenerate ones', () => {
    for (const size of [0, 1, 2, 3, 720, 1080, 1920, 2560, 3840, 7680, 32767, 65536, 65537]) {
      for (const origin of [0, -size, -32768, 17]) {
        const desk = { x: origin, y: 0, width: size, height: 1 };
        const step = Math.max(1, Math.floor(size / 997));
        for (let x = origin - 2; x <= origin + size + 2; x += step) expect(norm(x, origin, size), `${x} on ${size} at ${origin}`).toBe(toAbsolute(x, 0, desk).nx);
      }
    }
  });

  it('every display corner survives the trip to 16 bits and back within one pixel', () => {
    for (const d of DISPLAYS) {
      for (const x of [d.x, d.x + d.width - 1]) {
        for (const y of [d.y, d.y + d.height - 1]) {
          const backX = Math.round((norm(x, DESK.x, DESK.width) * (DESK.width - 1)) / 65535) + DESK.x;
          const backY = Math.round((norm(y, DESK.y, DESK.height) * (DESK.height - 1)) / 65535) + DESK.y;
          expect(Math.abs(backX - x)).toBeLessThanOrEqual(1);
          expect(Math.abs(backY - y)).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('the C# is that formula, fed live bounds, sent as MOVE | ABSOLUTE | VIRTUALDESK', () => {
    expect(INJECT_HELPER_CS).toContain('long span = Math.Max(1, size - 1); long a = (long)v - origin;');
    expect(INJECT_HELPER_CS).toContain('if (a <= 0) return 0; if (a >= span) return 65535;');
    expect(INJECT_HELPER_CS).toContain('return (int)((2 * a * 65535 + span) / (2 * span));');
    expect(INJECT_HELPER_CS).toContain('int nx = Norm(x, vx, vw), ny = Norm(y, vy, vh);');
    expect(INJECT_HELPER_CS).toContain('Mouse(MOVE | ABSOLUTE | VIRTUALDESK, nx, ny, 0,');
    // The bounds are GetSystemMetrics 76..79, read again before every move.
    expect(INJECT_HELPER_CS).toContain('int x = GetSystemMetrics(76), y = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79);');
    expect(INJECT_HELPER_CS).toMatch(/static void Move\(int x, int y\) \{\s*RefreshDesktop\(false\);/);
    // Math.Round would round halves to even, which Math.round does not: it must not be used here.
    expect(INJECT_HELPER_CS).not.toContain('Math.Round');
  });
});
