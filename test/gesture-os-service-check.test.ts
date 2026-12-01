/**
 * SkynetOS's two lines of the systems check, and the window main's latency is read from
 * (docs/13-GESTURE.md § Systems check; packages/shared/gesture-os-check.ts, gesture-os-measure.ts).
 *
 * Line 9 is the one that matters for safety: the machine works in the injector's pixels, and the
 * confirmation windows it must never press (S6) are converted into those pixels by Electron. If the
 * two disagree about the displays, that conversion is wrong, so nothing is armed until they agree.
 */

import { describe, expect, it } from 'vitest';
import type { CheckLine, DaemonCalibration } from '../packages/shared/hand-frame.js';
import {
  CHECK_IDS,
  armingBlocker,
  calibrationLine,
  displaysAgree,
  firstFailure,
  inputPathLine,
  mergeCheck,
  type InputPathFacts
} from '../packages/shared/gesture-os-check.js';
import { createLatencyWindow, percentile } from '../packages/shared/gesture-os-measure.js';
import type { DisplayRect, VirtualDesktop } from '../packages/shared/os-command.js';

const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const LEFT: DisplayRect = { x: -1920, y: 82, width: 1920, height: 1080, primary: false };
const PORTRAIT: DisplayRect = { x: -2640, y: 153, width: 720, height: 1280, primary: false };
const DESK: VirtualDesktop = { x: -2640, y: 0, width: 4560, height: 1433, displays: [PORTRAIT, LEFT, PRIMARY] };

const INFO = { wire: 1, pid: 4242, dpiAfter: 2, elevated: false, dry: false, hook: true };
const GOOD: InputPathFacts = {
  phase: 'ready',
  info: INFO,
  error: null,
  report: { cursor: { x: 812, y: 440 }, desktop: DESK },
  displays: [PRIMARY, LEFT, PORTRAIT],
  waitedMs: 430,
  expectedWire: 1
};

describe('line 9, the input path', () => {
  it('passes with a figure for each of its three parts: the injector, the cursor, the displays', () => {
    const line = inputPathLine(GOOD);
    expect(line).toEqual({
      n: 9,
      id: 'input-path',
      state: 'pass',
      value: 'injector wire 1, pid 4242; cursor at 812,440; 3 displays, 4560x1433, the layout SkynetOS sees'
    });
  });

  it('says ELEVATED when the injector is, and still passes: elevation is said, not refused', () => {
    const line = inputPathLine({ ...GOOD, info: { ...INFO, elevated: true } });
    expect(line.state).toBe('pass');
    expect(line.value).toContain('ELEVATED');
  });

  it('fails, each with its own sentence', () => {
    const fail = (over: Partial<InputPathFacts>): CheckLine => {
      const line = inputPathLine({ ...GOOD, ...over });
      expect(line.state).toBe('fail');
      expect(line.say).toBeTruthy();
      return line;
    };
    expect(fail({ phase: 'absent', info: null }).say).toBe('The injector is not running.');
    expect(fail({ phase: 'failed', error: 'THE INJECTOR WOULD NOT START, 3 TIMES (code 1)' }).say).toBe('THE INJECTOR WOULD NOT START, 3 TIMES (code 1)');
    expect(fail({ phase: 'starting', info: null, waitedMs: 5000 }).say).toMatch(/did not say hello within 5\.0 seconds/);
    expect(fail({ info: { ...INFO, wire: 2 } }).say).toMatch(/wire version 2 and SkynetOS speaks 1/);
    expect(fail({ info: { ...INFO, dry: true } }).say).toMatch(/dry-run/);
    expect(fail({ info: { ...INFO, dpiAfter: 1 } }).say).toMatch(/not per-monitor DPI aware/);
    expect(fail({ info: { ...INFO, hook: false } }).say).toMatch(/mouse hook/);
    expect(fail({ report: null }).say).toMatch(/has not reported where the cursor is/);
    expect(fail({ report: { cursor: { x: Number.NaN, y: 0 }, desktop: DESK } }).say).toMatch(/cursor/);
    expect(fail({ report: { cursor: { x: 0, y: 0 }, desktop: { ...DESK, displays: [] } } }).say).toMatch(/no displays/);
    expect(fail({ displays: null }).say).toMatch(/could not read the display layout/);
    const differ = fail({ displays: [PRIMARY] });
    expect(differ.say).toMatch(/The injector sees .* and SkynetOS sees 1920x1080 at 0,0\. Gestures stay paused until the two agree\./);
  });

  it('compares displays by rectangle, in any order, within two pixels an edge', () => {
    expect(displaysAgree([PRIMARY, LEFT, PORTRAIT], [PORTRAIT, PRIMARY, LEFT])).toBe(true);
    expect(displaysAgree([PRIMARY], [{ ...PRIMARY, width: 1921, x: 1 }])).toBe(true);
    expect(displaysAgree([PRIMARY], [{ ...PRIMARY, width: 1923 }])).toBe(false);
    expect(displaysAgree([PRIMARY, LEFT], [PRIMARY])).toBe(false);
    expect(displaysAgree([PRIMARY, PRIMARY], [PRIMARY, LEFT])).toBe(false);
    expect(displaysAgree([], [])).toBe(false);
    // A display at 150 % that one side sees in DIPs is not the same display.
    expect(displaysAgree([{ x: 0, y: 0, width: 2880, height: 1620, primary: true }], [{ x: 0, y: 0, width: 1920, height: 1080, primary: true }])).toBe(false);
  });
});

describe('line 10, the calibration', () => {
  const calibration: DaemonCalibration = {
    rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0], box: [0.3, 0.2, 0.25], desk_y: -0.2,
    keyboard: { x0: -0.2, x1: 0.2, z0: 0, z1: 0.15 }, hand_size_m: { left: 0.185, right: 0.19 }
  };
  const device = { name: 'Orbbec Gemini 335', serial: 'CP1234', firmware: '1.4.60', usb: 'usb3' as const };

  it('none yet is a skip that says what is lost, never a failure', () => {
    const line = calibrationLine(null, device);
    expect(line).toMatchObject({ n: 10, id: 'calibration', state: 'skip' });
    expect(line.value).toMatch(/keyboard gate is off/);
  });

  it('passes with the box, the hands and the keyboard said', () => {
    const line = calibrationLine({ calibration, serial: 'CP1234', madeAt: null }, device);
    expect(line).toMatchObject({ state: 'pass', value: 'present, camera CP1234; box 60 x 40 x 50 cm, hands 19 / 19 cm, keyboard found' });
    expect(calibrationLine({ calibration: { ...calibration, keyboard: null }, serial: null, madeAt: null }, device).value).toMatch(/camera not recorded; .*no keyboard rectangle: the keyboard gate is off/);
  });

  it('fails when it was made with another camera', () => {
    const line = calibrationLine({ calibration, serial: 'OLD999', madeAt: null }, device);
    expect(line).toMatchObject({ state: 'fail', value: 'made with camera OLD999; this is CP1234' });
    expect(line.say).toBe('The calibration was made with a different camera. Calibrate again.');
  });
});

describe('all ten lines', () => {
  const nine = inputPathLine(GOOD);
  const ten = calibrationLine(null, null);
  const daemonLines: CheckLine[] = CHECK_IDS.slice(0, 8).map((id, index) => ({ n: index + 1, id, state: 'pass', value: 'measured' }));

  it('are in order, the daemon\'s eight then main\'s two', () => {
    const lines = mergeCheck(daemonLines, nine, ten, 'no answer');
    expect(lines.map((line) => line.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(lines.map((line) => line.id)).toEqual([...CHECK_IDS]);
    expect(firstFailure(lines)).toBeNull();
    expect(armingBlocker(lines)).toBeNull();
  });

  it('a line the daemon did not answer is a failure that says so; a watch line is a skip (S11)', () => {
    const lines = mergeCheck(null, nine, ten, 'The daemon did not answer the systems check in time.');
    expect(lines.slice(0, 6).every((line) => line.state === 'fail' && line.say === 'The daemon did not answer the systems check in time.')).toBe(true);
    expect(lines.slice(6, 8).map((line) => line.state)).toEqual(['skip', 'skip']);
    expect(firstFailure(lines)).toBe('Sidecar: The daemon did not answer the systems check in time.');
    expect(armingBlocker(lines)).toBe('Sidecar: The daemon did not answer the systems check in time.');
  });

  it('a line under the wrong number or name is not taken on trust', () => {
    const forged: CheckLine[] = [{ n: 1, id: 'model', state: 'pass', value: 'x' }, { n: 9, id: 'input-path', state: 'pass', value: 'forged' }];
    const lines = mergeCheck(forged, nine, ten, 'no answer');
    expect(lines[0]).toMatchObject({ n: 1, id: 'sidecar', state: 'fail' });
    expect(lines[8]).toBe(nine);
    expect(lines).toHaveLength(10);
  });

  it('only the sidecar and the input path refuse arming; a camera or watch line is said, not blocking', () => {
    const noCamera = daemonLines.map((line) => (line.n === 2 ? { ...line, state: 'fail' as const, value: 'Camera not found', say: 'Plug the Gemini into a USB 3 port.' } : line));
    const lines = mergeCheck(noCamera, nine, ten, 'no answer');
    expect(firstFailure(lines)).toBe('Camera link: Plug the Gemini into a USB 3 port.');
    expect(armingBlocker(lines)).toBeNull();
    const noInput = mergeCheck(daemonLines, inputPathLine({ ...GOOD, report: null }), ten, 'no answer');
    expect(armingBlocker(noInput)).toMatch(/^Input path: /);
  });
});

describe('the latency window', () => {
  it('nearest-rank percentiles', () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(sorted, 0.5)).toBe(5);
    expect(percentile(sorted, 0.95)).toBe(10);
    expect(percentile(sorted, 0)).toBe(1);
    expect(percentile([7], 0.95)).toBe(7);
    expect(Number.isNaN(percentile([], 0.5))).toBe(true);
  });

  it('reports the last second only, and nothing when there is nothing', () => {
    const window = createLatencyWindow(1000);
    expect(window.summary(0)).toBeNull();
    for (let i = 0; i < 60; i++) window.add(i * 16, 0.2);
    window.add(990, 3);
    expect(window.summary(1000)).toEqual({ p50: 0.2, p95: 0.2 });
    expect(window.count(1000)).toBe(61);
    // A second later only the late sample's neighbours are left, then none.
    expect(window.summary(1989)).toEqual({ p50: 3, p95: 3 });
    expect(window.summary(2100)).toBeNull();
  });

  it('refuses what is not a duration, and is bounded', () => {
    const window = createLatencyWindow(1000, 100);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) window.add(10, bad);
    window.add(Number.NaN, 1);
    expect(window.summary(10)).toBeNull();
    for (let i = 0; i < 5000; i++) window.add(500, 1);
    expect(window.count(500)).toBeLessThanOrEqual(200);
    window.clear();
    expect(window.summary(500)).toBeNull();
  });
});
