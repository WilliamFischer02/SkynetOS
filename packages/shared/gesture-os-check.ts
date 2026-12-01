/**
 * The systems check, SkynetOS's side of it (docs/13-GESTURE.md § Systems check).
 *
 * The daemon answers lines 1 to 8. Main answers two: line 9, the input path (the injector is
 * loaded, the cursor can be read, and the injector's picture of the displays is the one Electron
 * has), and line 10, the calibration. This file builds those two lines from facts it is handed and
 * puts all ten in order. It measures nothing itself and reads no clock: every figure in a line was
 * read by the caller in that run, and a tick is never shown without one.
 *
 * Why line 9 compares two readings of the displays. The machine works in the injector's pixels
 * (virtual-desktop, per-monitor DPI aware). The confirmation windows it must never press on (S6)
 * are Electron windows, whose bounds main converts into those same pixels. If the two processes
 * disagreed about where the displays are, that conversion would be wrong and a press could land on
 * a confirmation. So the two layouts are compared, and gestures are not armed until they agree.
 *
 * Pure.
 */

import type { CheckLine, DaemonCalibration, DeviceInfo } from './hand-frame.js';
import type { DisplayRect, VirtualDesktop } from './os-command.js';

/** The ten lines, in order: the brief's numbering. */
export const CHECK_IDS: readonly CheckLine['id'][] = [
  'sidecar', 'camera-link', 'camera-streams', 'depth-quality', 'camera-moved', 'model',
  'watch-link', 'watch-clock', 'input-path', 'calibration'
];

export const CHECK_TITLES: Record<CheckLine['id'], string> = {
  sidecar: 'Sidecar',
  'camera-link': 'Camera link',
  'camera-streams': 'Camera streams',
  'depth-quality': 'Depth quality',
  'camera-moved': 'Camera moved?',
  model: 'Model',
  'watch-link': 'Watch link',
  'watch-clock': 'Watch clock',
  'input-path': 'Input path',
  calibration: 'Calibration'
};

/** Two readings of one display may differ by this many pixels an edge: fractional scales round. */
export const DISPLAY_TOLERANCE_PX = 2;

const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;

/** Do two lists describe the same displays? Order does not matter; every edge within the tolerance. */
export function displaysAgree(a: readonly DisplayRect[], b: readonly DisplayRect[], tolerance = DISPLAY_TOLERANCE_PX): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const left = [...b];
  for (const one of a) {
    const at = left.findIndex((other) =>
      near(one.x, other.x, tolerance) && near(one.y, other.y, tolerance) &&
      near(one.width, other.width, tolerance) && near(one.height, other.height, tolerance)
    );
    if (at === -1) return false;
    left.splice(at, 1);
  }
  return true;
}

const layout = (displays: readonly DisplayRect[]): string =>
  displays.map((d) => `${d.width}x${d.height} at ${d.x},${d.y}`).join('; ') || 'none';

/** What line 9 is decided from. Everything here was read by the caller, now. */
export interface InputPathFacts {
  /** The injector as its owner describes it; 'absent' when there is no owner at all. */
  phase: 'starting' | 'ready' | 'failed' | 'disposed' | 'absent';
  info: { wire: number; pid: number; dpiAfter: number; elevated: boolean; dry: boolean; hook: boolean } | null;
  /** The owner's own sentence when it failed. */
  error: string | null;
  /** The newest report that is not stale: the cursor as Windows gave it, and the desktop. */
  report: { cursor: { x: number; y: number }; desktop: VirtualDesktop } | null;
  /** The displays as Electron reads them, converted to physical pixels; null when unreadable. */
  displays: readonly DisplayRect[] | null;
  /** How long the caller waited for the hello, for the timeout sentence. */
  waitedMs: number;
  /** The wire version this build of main speaks. */
  expectedWire: number;
}

const line9 = (state: CheckLine['state'], value: string, say?: string): CheckLine =>
  say === undefined ? { n: 9, id: 'input-path', state, value } : { n: 9, id: 'input-path', state, value, say };

/** Line 9, the input path: injector loaded, cursor read, display layout. */
export function inputPathLine(facts: InputPathFacts): CheckLine {
  const seconds = (facts.waitedMs / 1000).toFixed(1);
  if (facts.phase === 'absent' || facts.phase === 'disposed') {
    return line9('fail', 'no injector', 'The injector is not running.');
  }
  if (facts.phase === 'failed') {
    return line9('fail', 'the injector failed', facts.error ?? 'The injector could not be started.');
  }
  if (facts.phase === 'starting' || !facts.info) {
    return line9('fail', `no hello after ${seconds} s`, `The injector did not say hello within ${seconds} seconds. Switch gesture control off and on to start it again.`);
  }
  const info = facts.info;
  const who = `injector wire ${info.wire}, pid ${info.pid}${info.elevated ? ', ELEVATED' : ''}`;
  if (info.wire !== facts.expectedWire) {
    return line9('fail', who, `The injector speaks wire version ${info.wire} and SkynetOS speaks ${facts.expectedWire}.`);
  }
  if (info.dry) {
    return line9('fail', `${who}, dry run`, 'The injector is in dry-run mode: nothing would reach Windows.');
  }
  if (info.dpiAfter !== 2) {
    return line9('fail', `${who}, DPI awareness ${info.dpiAfter}`, 'The injector is not per-monitor DPI aware, so its pixels are not the screen\'s pixels.');
  }
  if (!info.hook) {
    return line9('fail', `${who}, no mouse hook`, 'The injector could not install its mouse hook, so a hand on the real mouse could not be told from a gesture.');
  }
  if (!facts.report) {
    return line9('fail', `${who}; no report`, 'The injector has not reported where the cursor is.');
  }
  const { cursor, desktop } = facts.report;
  if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) {
    return line9('fail', `${who}; cursor unreadable`, 'Windows did not say where the cursor is.');
  }
  if (!desktop.displays.length || desktop.width <= 0 || desktop.height <= 0) {
    return line9('fail', `${who}; cursor at ${cursor.x},${cursor.y}; no displays`, 'The injector reported no displays.');
  }
  const seen = `${who}; cursor at ${cursor.x},${cursor.y}; ${desktop.displays.length} display${desktop.displays.length === 1 ? '' : 's'}, ${desktop.width}x${desktop.height}`;
  if (!facts.displays) {
    return line9('fail', `${seen}; not compared`, 'SkynetOS could not read the display layout to compare it with the injector\'s.');
  }
  if (!displaysAgree(desktop.displays, facts.displays)) {
    return line9(
      'fail',
      `${seen}; layouts differ`,
      `The injector sees ${layout(desktop.displays)} and SkynetOS sees ${layout(facts.displays)}. Gestures stay paused until the two agree.`
    );
  }
  return line9('pass', `${seen}, the layout SkynetOS sees`);
}

/** A calibration as it is kept: what the daemon needs, and what line 10 compares. */
export interface StoredDeskCalibration {
  calibration: DaemonCalibration;
  /** The serial of the camera it was made with, when that was recorded. */
  serial: string | null;
  /** When it was made, ISO, when that was recorded. */
  madeAt: string | null;
}

const cm = (metres: number): string => (metres * 100).toFixed(0);

/** Line 10, the calibration: present, and made with the camera that is on the bus now. */
export function calibrationLine(stored: StoredDeskCalibration | null, device: DeviceInfo | null): CheckLine {
  if (!stored) {
    // Not a failure: the machine needs no calibration to run (gesture-os.ts, decision 5). What is
    // lost without one is said, because S10 is one of the things lost.
    return {
      n: 10,
      id: 'calibration',
      state: 'skip',
      value: 'none yet: the default box and thresholds are in use, and the keyboard gate is off'
    };
  }
  const { calibration, serial } = stored;
  const box = calibration.box;
  const hands = calibration.hand_size_m;
  const hand = (value: number | null): string => (value === null ? '?' : cm(value));
  const what =
    `box ${cm(box[0] * 2)} x ${cm(box[1] * 2)} x ${cm(box[2] * 2)} cm, hands ${hand(hands.left)} / ${hand(hands.right)} cm, ` +
    `${calibration.keyboard ? 'keyboard found' : 'no keyboard rectangle: the keyboard gate is off'}`;
  if (serial && device && device.serial && serial !== device.serial) {
    return {
      n: 10,
      id: 'calibration',
      state: 'fail',
      value: `made with camera ${serial}; this is ${device.serial}`,
      say: 'The calibration was made with a different camera. Calibrate again.'
    };
  }
  const camera = serial ? (device ? `camera ${serial}` : `camera ${serial}, which is not on the bus`) : 'camera not recorded';
  return { n: 10, id: 'calibration', state: 'pass', value: `present, ${camera}; ${what}` };
}

/**
 * All ten lines, in order. The daemon's are taken by number; one it did not answer is a failure
 * that says so, never a gap and never a tick.
 */
export function mergeCheck(daemonLines: readonly CheckLine[] | null, inputPath: CheckLine, calibration: CheckLine, unanswered: string): CheckLine[] {
  const out: CheckLine[] = [];
  for (let n = 1; n <= 8; n++) {
    const id = CHECK_IDS[n - 1]!;
    const line = daemonLines?.find((candidate) => candidate.n === n && candidate.id === id);
    if (line) out.push(line);
    // The watch never blocks anything (S11): an unanswered watch line is a skip.
    else if (n === 7 || n === 8) out.push({ n, id, state: 'skip', value: 'not answered' });
    else out.push({ n, id, state: 'fail', value: 'not answered', say: unanswered });
  }
  out.push(inputPath, calibration);
  return out;
}

/** The first failing line as one sentence, or null when none failed. */
export function firstFailure(lines: readonly CheckLine[]): string | null {
  const failed = lines.find((line) => line.state === 'fail');
  if (!failed) return null;
  return `${CHECK_TITLES[failed.id]}: ${failed.say ?? failed.value}`;
}

/**
 * The lines without which nothing may be armed: the sidecar (1) and the input path (9). The camera,
 * model and quality lines are shown and said, and do not refuse arming: with no frames the machine
 * pauses itself within 200 ms, and with no injector report it drives nothing.
 */
export function armingBlocker(lines: readonly CheckLine[]): string | null {
  const failed = lines.find((line) => line.state === 'fail' && (line.n === 1 || line.n === 9));
  return failed ? `${CHECK_TITLES[failed.id]}: ${failed.say ?? failed.value}` : null;
}
