/**
 * The wire between main and the injector helper: lines of ASCII, one thing per line.
 *
 * Private to `src/inject/` and `src/main/services/gesture-inject.ts`. What crosses it is
 * `OsCommand` going in and `InjectReport` coming out (packages/shared/os-command.ts, the
 * contract); this file is only how they are spelled, and `helper.ts` is the other end.
 *
 * TO THE HELPER (its stdin). Every line is `<seq> <op> [args]`, fields separated by one space.
 * `seq` is main's count of batches. A batch is its command lines followed by one `.` line:
 *
 *   12 m -1920 82        move to this virtual-desktop pixel (whole numbers, may be negative)
 *   12 b l 1             button: l or r, 1 down or 0 up. An up is sent only for a button this
 *                        injector holds: there is no way to make it send a bare one. A down is
 *                        sent only into what the injector can trust at that instant (see
 *                        `blocked` below); otherwise it is REFUSED: nothing is sent, `failed`
 *                        counts it, and the report that ends the batch shows the button not held.
 *   12 w 120 0           wheel: dy then dx, in units where 120 is one notch
 *   12 c 1               Ctrl: 1 down or 0 up
 *   12 r paused          release what THIS injector holds; the word is the reason, for logs
 *   12 v 100             recover: left, right, ctrl as 0 or 1: what a dead predecessor may have held
 *   12 h                 heartbeat: nothing to inject, proves main is alive
 *   12 .                 end of batch 12: carry nothing out, answer with a report
 *   12 t b 1             DRY RUN ONLY, refused otherwise: set the helper's pretend Windows
 *                        (`pretendLine` below). Tests drive the real class through it.
 *
 * A line that does not parse is counted (`bad`) and is NOT proof of life for the dead-man.
 *
 * FROM THE HELPER (its stdout). The first letter says what the line is:
 *
 *   H 2 4242 0 2 0 0 40 1
 *     hello, once: wire version, pid, DPI awareness before and after it set it (2 is per-monitor),
 *     elevated (its own integrity level is High or above), dry run, sizeof(INPUT), mouse hook
 *     installed
 *   D -2640 0 4560 1433 3 -1920 82 1920 1080 0 -2640 153 720 1280 0 0 0 1920 1080 1
 *     the desktop: x y width height, the number of displays, then x y width height primary for
 *     each. Sent before the first report and again only when it changes.
 *   R 12 100 100 -1920 82 - 1 10 3 0 0 3 0 0 0 0 b
 *     a report: the last batch finished; HELD as three digits (left right ctrl); OWED as three
 *     digits: an up for it could not be known to land (an untrusted window was involved) and the
 *     helper is still trying, so it is also still held; cursor x y as Windows reports it; the
 *     time of the last mouse event of any kind that was not injected (epoch ms, or -); blocked
 *     (an UNTRUSTED window is in front OR under the cursor: one whose process runs at a higher
 *     integrity level than the helper, or whose level Windows would not say); console as two
 *     digits: the window UNDER THE CURSOR is a console or terminal, the window in front is one (a
 *     right click pastes there, and it lands under the cursor whoever is in front); SendInput
 *     calls accepted, refused (and presses the helper itself refused to send into a target it
 *     could not trust); lines that did not parse; then what the hook has seen:
 *     moves with the injected flag, and without it moves, button presses and wheel turns (a
 *     hand's); how many owed ups were sent again because Windows still said the button was down;
 *     and why this report was sent: s start, b a batch ended, i idle, d the dead-man fired, o
 *     something owed changed, e stdin ended.
 *   F <text>
 *     fatal: the helper is about to exit and this is why.
 *
 * Reports come after every batch and at least ten times a second with nothing to do.
 *
 * Why `seq` at all: it is the only way main can know a button is really up and not merely asked
 * to be. An `up` that was written and never carried out (the helper died first) leaves the button
 * down in Windows while every intention says it is released.
 */

import type { DisplayRect, HeldState, OsCommand, ReleaseReason, VirtualDesktop } from '@shared/os-command.js';

/**
 * 2: reports carry `owed`, the count of owed ups sent again (2026-11-29), and console as TWO
 * digits, the window under the cursor and the window in front (2026-11-30).
 */
export const WIRE_VERSION = 2;
/** An owed up that Windows still shows as down is sent again no sooner than this. */
export const OWED_RETRY_MS = 50;

/**
 * Idle reports. The contract says at least ten a second. The helper's timer wakes on Windows'
 * 15.6 ms tick, so 60 ms comes out as one report every 62.5 ms: sixteen a second. (At 80 ms it
 * measured exactly ten, with nothing to spare.)
 */
export const REPORT_EVERY_MS = 60;
/** The same window (in front, under the cursor) is asked for its integrity level again only after this long. */
export const FOREGROUND_RECHECK_MS = 1000;
/** The largest wheel amount one command may carry: forty notches. More is a bug upstream. */
export const WHEEL_LIMIT = 120 * 40;
/** Coordinates are clamped to this before they are written: far outside any desktop Windows allows. */
export const COORD_LIMIT = 100_000;

const RELEASE_REASONS: readonly ReleaseReason[] = [
  'tracking-lost',
  'daemon-silent',
  'paused',
  'emergency-stop',
  'physical-mouse',
  'blocked-window',
  'display-changed',
  'disabled',
  'quit',
  'deadman'
];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const whole = (v: number, limit: number): number => Math.max(-limit, Math.min(limit, Math.round(v))) + 0;
const bit = (v: boolean): '0' | '1' => (v ? '1' : '0');

/**
 * One command as the text after `<seq> `, or null when it is not a command the contract knows.
 * This is the last check on main's side: a number that is not one, a third button, a key, text,
 * all come back null and are never written.
 */
export function encodeCommand(command: OsCommand): string | null {
  if (typeof command !== 'object' || command === null) return null;
  const c = command as unknown as Record<string, unknown>;
  switch (c['op']) {
    case 'move':
      return finite(c['x']) && finite(c['y']) ? `m ${whole(c['x'], COORD_LIMIT)} ${whole(c['y'], COORD_LIMIT)}` : null;
    case 'button':
      return (c['button'] === 'left' || c['button'] === 'right') && typeof c['down'] === 'boolean' ? `b ${c['button'] === 'left' ? 'l' : 'r'} ${bit(c['down'])}` : null;
    case 'wheel':
      return finite(c['dy']) && finite(c['dx']) ? `w ${whole(c['dy'], WHEEL_LIMIT)} ${whole(c['dx'], WHEEL_LIMIT)}` : null;
    case 'ctrl':
      return typeof c['down'] === 'boolean' ? `c ${bit(c['down'])}` : null;
    case 'release':
      // A release always releases; a reason this build has not heard of goes out under the dead-man's name.
      return `r ${RELEASE_REASONS.find((r) => r === c['reason']) ?? 'deadman'}`;
    case 'recover': {
      const held = c['held'] as Partial<HeldState> | null | undefined;
      if (typeof held !== 'object' || held === null) return null;
      return `v ${bit(held.left === true)}${bit(held.right === true)}${bit(held.ctrl === true)}`;
    }
    case 'heartbeat':
      return 'h';
    default:
      return null;
  }
}

/**
 * A whole batch, ready to write: its command lines and the `.` that ends it. Commands that do
 * not encode are left out and counted: a bad `down` must not be invented and a good `up` beside
 * it must not be lost.
 */
export function encodeBatch(seq: number, commands: readonly OsCommand[]): { text: string; dropped: number } {
  let text = '';
  let dropped = 0;
  for (const command of commands) {
    const body = encodeCommand(command);
    if (body === null) dropped++;
    else text += `${seq} ${body}\n`;
  }
  return { text: `${text}${seq} .\n`, dropped };
}

/** DRY RUN ONLY. A pretend integrity level; `unreadable` is Windows refusing to say. */
export type PretendLevel = 'low' | 'medium' | 'high' | 'system' | 'unreadable';

/**
 * DRY RUN ONLY. One line that sets the helper's pretend Windows; a helper that is not in a dry run
 * counts it as a line it could not parse and does nothing. `reset` starts the pretence (and clears
 * what the helper holds; the helper and both windows at medium integrity); the rest say whether a
 * window above the helper is in front, the integrity level of the window under the cursor and of
 * the window in front (or that Windows would not say it, or that there is no window), the
 * helper's own level, whether the window under the cursor and the window in front are terminals
 * (two separate windows: a press lands under the cursor whoever is in front), which buttons
 * Windows reports down, which a hand is physically holding, whether SendInput refuses, an
 * untrusted window that arrives at a chosen instant, and a bug that throws.
 */
export type Pretend =
  | { reset: true }
  /** A window one level above the helper is, or is not, in front. */
  | { blocked: boolean }
  /** Whose windows these are, by integrity level; `none` is no window there at all. */
  | { integrity: { underCursor: PretendLevel | 'none'; inFront: PretendLevel | 'none' } }
  /** The helper's own integrity level; `unreadable` is Windows refusing to say at start. */
  | { ownIntegrity: PretendLevel }
  /**
   * An untrusted window comes to the front at one instant: `when-asked`, as GetAsyncKeyState is
   * next asked; `before-send`, just before the next event goes out (Windows drops it);
   * `after-send`, just after it (it landed).
   */
  | { untrustedArrives: 'when-asked' | 'before-send' | 'after-send' }
  /** The helper throws, as a bug would: the road to its last ditch. */
  | { crash: true }
  /** Every untrusted window leaves by itself after this long: for a helper nobody can talk to any more. */
  | { unblockAfterMs: number }
  /** Which windows are terminals: the one under the cursor, the one in front. */
  | { console: { underCursor: boolean; inFront: boolean } }
  | { windowsSaysDown: HeldState }
  | { handHolds: { left: boolean; right: boolean } }
  | { refuse: boolean };

const LEVEL_LETTER: Record<PretendLevel | 'none', string> = { low: 'l', medium: 'm', high: 'h', system: 's', unreadable: 'x', none: '-' };
const ARRIVAL_LETTER = { 'when-asked': 'k', 'before-send': 'd', 'after-send': 's' } as const;

export function pretendLine(seq: number, pretend: Pretend): string {
  if ('reset' in pretend) return `${seq} t z 0\n`;
  if ('blocked' in pretend) return `${seq} t b ${bit(pretend.blocked)}\n`;
  if ('integrity' in pretend) return `${seq} t i ${LEVEL_LETTER[pretend.integrity.underCursor]}${LEVEL_LETTER[pretend.integrity.inFront]}\n`;
  if ('ownIntegrity' in pretend) return `${seq} t o ${LEVEL_LETTER[pretend.ownIntegrity]}\n`;
  if ('untrustedArrives' in pretend) return `${seq} t a ${ARRIVAL_LETTER[pretend.untrustedArrives]}\n`;
  if ('crash' in pretend) return `${seq} t x 0\n`;
  if ('unblockAfterMs' in pretend) return `${seq} t u ${Math.max(1, Math.round(pretend.unblockAfterMs))}\n`;
  if ('console' in pretend) return `${seq} t c ${bit(pretend.console.underCursor)}${bit(pretend.console.inFront)}\n`;
  if ('refuse' in pretend) return `${seq} t f ${bit(pretend.refuse)}\n`;
  if ('handHolds' in pretend) return `${seq} t n ${bit(pretend.handHolds.left)}${bit(pretend.handHolds.right)}\n`;
  const d = pretend.windowsSaysDown;
  return `${seq} t k ${bit(d.left)}${bit(d.right)}${bit(d.ctrl)}\n`;
}

/** What the helper says about itself once, on start: systems check line 9 reads it. */
export interface InjectorInfo {
  wire: number;
  pid: number;
  /** DPI_AWARENESS when the process started and after it set it: 0 unaware, 1 system, 2 per-monitor. */
  dpiBefore: number;
  dpiAfter: number;
  /**
   * The injector itself runs at High integrity or above (it should not): then only a window above
   * even that blocks it, and S7 is all but blind.
   */
  elevated: boolean;
  /** Dry run: nothing is being sent to Windows. */
  dry: boolean;
  /** sizeof(INPUT) as the helper laid it out: 40 on x64. */
  inputSize: number;
  /** The low-level mouse hook is installed; without it `physicalAt` is never set. */
  hook: boolean;
}

/** Why a report was sent. */
export type ReportWhy = 'start' | 'batch' | 'idle' | 'deadman' | 'owed' | 'eof';
const WHY: Record<string, ReportWhy> = { s: 'start', b: 'batch', i: 'idle', d: 'deadman', o: 'owed', e: 'eof' };

export interface WireReport {
  seq: number;
  /** Pressed and not yet KNOWN to be up. A button that is `owed` is still here. */
  held: HeldState;
  /**
   * An up for it went out while an untrusted window was involved (or no window was in front),
   * where Windows drops injected input without saying so. It may still be down. The helper is
   * still trying.
   */
  owed: HeldState;
  cursor: { x: number; y: number };
  physicalAt: number | null;
  /**
   * An untrusted window is in front OR under the cursor: its process runs at a higher integrity
   * level than the helper, or Windows would not say its level. A press sent now would be refused.
   */
  blocked: boolean;
  /** A right click would land in, or beside, a console or terminal: `consoleUnder` or `consoleFront`. */
  console: boolean;
  /** The root window under the cursor, where a press would land, is a terminal (by window class). */
  consoleUnder: boolean;
  /** The window in front is a terminal. */
  consoleFront: boolean;
  sent: number;
  /** SendInput calls Windows refused, and presses the helper refused to send into an untrusted target. */
  failed: number;
  /** Lines from main the helper could not parse. Anything but 0 is a bug on this side. */
  bad: number;
  /** Mouse moves the hook has seen carrying Windows' injected flag (ours, or another program's). */
  movesInjected: number;
  /** Mouse moves it has seen without the flag: a hand. */
  movesByHand: number;
  /** Button presses (left, right, middle, X) without the flag. */
  clicksByHand: number;
  /** Wheel and horizontal-wheel turns without the flag. `physicalAt` is the time of the last of all three kinds. */
  wheelsByHand: number;
  /** Owed ups sent AGAIN, once a normal window was in front, because Windows still said the button was down. */
  owedSent: number;
  why: ReportWhy;
}

export type HelperLine =
  | { t: 'hello'; info: InjectorInfo }
  | { t: 'desktop'; desktop: VirtualDesktop }
  | { t: 'report'; report: WireReport }
  | { t: 'fatal'; error: string };

const INTEGER = /^-?\d+$/;
const int = (s: string | undefined): number | null => (s !== undefined && INTEGER.test(s) ? Number(s) : null);
const flag = (s: string | undefined): boolean | null => (s === '1' ? true : s === '0' ? false : null);

/** One line from the helper, or null when it is not one of the four (a stray warning, say). */
export function parseHelperLine(line: string): HelperLine | null {
  const text = line.replace(/\r$/, '');
  if (text.startsWith('F ')) return { t: 'fatal', error: text.slice(2).trim() };
  const p = text.split(' ');
  switch (p[0]) {
    case 'H': {
      const [wire, pid, dpiBefore, dpiAfter, inputSize] = [int(p[1]), int(p[2]), int(p[3]), int(p[4]), int(p[7])];
      const [elevated, dry, hook] = [flag(p[5]), flag(p[6]), flag(p[8])];
      if (p.length !== 9 || wire === null || pid === null || dpiBefore === null || dpiAfter === null || inputSize === null || elevated === null || dry === null || hook === null) return null;
      return { t: 'hello', info: { wire, pid, dpiBefore, dpiAfter, elevated, dry, inputSize, hook } };
    }
    case 'D': {
      const [x, y, width, height, count] = [int(p[1]), int(p[2]), int(p[3]), int(p[4]), int(p[5])];
      if (x === null || y === null || width === null || height === null || count === null || count < 0 || p.length !== 6 + count * 5) return null;
      const displays: DisplayRect[] = [];
      for (let i = 0; i < count; i++) {
        const at = 6 + i * 5;
        const [dx, dy, dw, dh, primary] = [int(p[at]), int(p[at + 1]), int(p[at + 2]), int(p[at + 3]), flag(p[at + 4])];
        if (dx === null || dy === null || dw === null || dh === null || primary === null) return null;
        displays.push({ x: dx, y: dy, width: dw, height: dh, primary });
      }
      return { t: 'desktop', desktop: { x, y, width, height, displays } };
    }
    case 'R': {
      const [seq, cx, cy, sent, failed, bad] = [int(p[1]), int(p[4]), int(p[5]), int(p[9]), int(p[10]), int(p[11])];
      const [movesInjected, movesByHand, clicksByHand, wheelsByHand, owedSent] = [int(p[12]), int(p[13]), int(p[14]), int(p[15]), int(p[16])];
      const held = p[2] ?? '';
      const owed = p[3] ?? '';
      const physicalAt = p[6] === '-' ? null : int(p[6]);
      const blocked = flag(p[7]);
      const terminal = p[8] ?? '';
      const why = WHY[p[17] ?? ''];
      if (p.length !== 18 || seq === null || cx === null || cy === null || sent === null || failed === null || bad === null || blocked === null || !/^[01]{2}$/.test(terminal) || !why) return null;
      const [consoleUnder, consoleFront] = [terminal[0] === '1', terminal[1] === '1'];
      if (movesInjected === null || movesByHand === null || clicksByHand === null || wheelsByHand === null || owedSent === null) return null;
      if (!/^[01]{3}$/.test(held) || !/^[01]{3}$/.test(owed) || (p[6] !== '-' && physicalAt === null)) return null;
      const set = (bits: string): HeldState => ({ left: bits[0] === '1', right: bits[1] === '1', ctrl: bits[2] === '1' });
      return {
        t: 'report',
        report: {
          seq, held: set(held), owed: set(owed), cursor: { x: cx, y: cy }, physicalAt, blocked,
          console: consoleUnder || consoleFront, consoleUnder, consoleFront,
          sent, failed, bad, movesInjected, movesByHand, clicksByHand, wheelsByHand, owedSent, why
        }
      };
    }
    default:
      return null;
  }
}
