import { describe, expect, it } from 'vitest';
import { cameraPose, createPose, projectPoint } from '../packages/shared/workbench-camera.js';
import {
  NO_SELECTION, WB_CONTROL, WORKBENCH_ACTION_KINDS, WORKBENCH_KEYS, WorkbenchPointer, canEnter, createPick, pickAt, reduceSelection, workbenchKey,
  type Pickable, type WorkbenchAction, type WorkbenchSelection
} from '../packages/shared/workbench-control.js';
import {
  DEFAULT_WORKBENCH, WORKBENCH_DEFAULT_FRACTION, clampFraction, displayOfWindow, nextWorkbenchDisplay, pickWorkbenchDisplay, readWorkbenchRequest,
  readWorkbenchSettings, renderSize, restoreBounds, type WorkbenchDisplay
} from '../packages/shared/workbench-layout.js';
import { latLonToXyz, quatAxisAngle, quatRotate } from '../src/renderer/hologram/gl.js';

/**
 * The Workbench's control (docs/14-WORKBENCH.md § Control; packages/shared/workbench-control.ts) and
 * its layout (workbench-layout.ts).
 *
 * The seven scene actions, and the keyboard and the mouse as two ways of making them; what the ray
 * is on; what is selected; and which display the window fills, which is never assumed to be the
 * primary. The hand's way of making the same actions is test/workbench-hands.test.ts.
 */

const kinds = (actions: readonly WorkbenchAction[]): string[] => actions.map((a) => (a.kind === 'rotate' ? `rotate:${a.phase}` : a.kind === 'point' && a.on === false ? 'point:off' : a.kind));

describe('seven scene actions, and no eighth', () => {
  it('names them once', () => {
    expect([...WORKBENCH_ACTION_KINDS]).toEqual(['enter', 'leave', 'rotate', 'expand', 'point', 'select', 'context']);
  });

  it('refuses to go inside a canvas too small to show it, in words that say how small', () => {
    expect(canEnter(1920, 1080)).toEqual({ ok: true });
    expect(canEnter(720, 1280)).toEqual({ ok: true });
    expect(canEnter(WB_CONTROL.minSide, 900)).toEqual({ ok: true });
    // The 320 window's globe, and the default 480 window's.
    for (const side of [157, 330]) {
      const r = canEnter(side, side);
      expect(r.ok).toBe(false);
      expect(r.reason).toContain(`${side} PX`);
      expect(r.reason).toContain(`NEEDS ${WB_CONTROL.minSide}`);
      expect(r.reason).toBe(r.reason!.toUpperCase());
    }
    expect(canEnter(0, 0).ok).toBe(false);
    expect(canEnter(Number.NaN, 500).ok).toBe(false);
  });
});

describe('the keyboard is a complete path', () => {
  const on = { active: true, typing: false };
  const off = { active: false, typing: false };
  const key = (k: string, state = on, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}) => workbenchKey({ key: k, ...mods }, state, 7);

  it('F11 goes in from outside and comes out from inside, whoever has the caret', () => {
    expect(key('F11', off)).toEqual({ kind: 'enter', t: 7 });
    expect(key('F11', on)).toEqual({ kind: 'leave', t: 7 });
    expect(key('F11', { active: false, typing: true })).toEqual({ kind: 'enter', t: 7 });
    expect(key('F11', { active: true, typing: true })).toEqual({ kind: 'leave', t: 7 });
  });

  it('inside: arrows look round, plus and minus resize, Enter selects, C and Menu are the ring, Escape leaves', () => {
    const step = WB_CONTROL.nudgeRad;
    expect(key('ArrowRight')).toEqual({ kind: 'rotate', phase: 'nudge', yaw: step, pitch: 0, t: 7 });
    expect(key('ArrowLeft')).toEqual({ kind: 'rotate', phase: 'nudge', yaw: -step, pitch: 0, t: 7 });
    expect(key('ArrowUp')).toEqual({ kind: 'rotate', phase: 'nudge', yaw: 0, pitch: step, t: 7 });
    expect(key('ArrowDown')).toEqual({ kind: 'rotate', phase: 'nudge', yaw: 0, pitch: -step, t: 7 });
    expect(key('ArrowRight', on, { shift: true })).toEqual({ kind: 'rotate', phase: 'nudge', yaw: step * WB_CONTROL.nudgeShift, pitch: 0, t: 7 });
    for (const k of ['+', '=']) expect(key(k)).toEqual({ kind: 'expand', factor: WB_CONTROL.keyExpand, t: 7 });
    for (const k of ['-', '_']) expect(key(k)).toEqual({ kind: 'expand', factor: 1 / WB_CONTROL.keyExpand, t: 7 });
    expect(key('Enter')).toEqual({ kind: 'select', t: 7 });
    for (const k of ['c', 'C', 'ContextMenu']) expect(key(k)).toEqual({ kind: 'context', t: 7 });
    expect(key('Escape')).toEqual({ kind: 'leave', t: 7 });
  });

  it('every scene action a key can make is made by one: nothing in the Workbench is mouse-only', () => {
    const made = new Set<string>();
    for (const k of ['F11', 'ArrowLeft', '+', 'Enter', 'c', 'Escape']) {
      for (const state of [on, off]) { const a = key(k, state); if (a) made.add(a.kind); }
    }
    // Point is the ray: with no pointer over the globe it is the middle of the view, which the arrows aim.
    expect([...made].sort()).toEqual(['context', 'enter', 'expand', 'leave', 'rotate', 'select']);
    // 2026-11-30: S (the sound) and H (the help) joined the list; both are the page's own keys, as D is.
    expect(WORKBENCH_KEYS.map((k) => k.keys)).toEqual(['F11', 'Arrows', '+  -', 'Enter', 'C  Menu', 'D', 'S', 'H', 'Esc']);
  });

  it('outside it takes nothing but F11, while typing nothing but F11 and Escape, and never a chord', () => {
    for (const k of ['ArrowLeft', '+', '-', 'Enter', 'c', 'Escape', 'a']) expect(key(k, off), k).toBeNull();
    const typing = { active: true, typing: true };
    for (const k of ['ArrowLeft', '+', '-', 'Enter', 'c']) expect(key(k, typing), k).toBeNull();
    expect(key('Escape', typing)).toEqual({ kind: 'leave', t: 7 });
    // Ctrl+= and Ctrl+- are the window's size step; Ctrl+C is copy.
    for (const k of ['=', '-', 'c', 'F11', 'ArrowLeft']) {
      expect(key(k, on, { ctrl: true }), k).toBeNull();
      expect(key(k, on, { alt: true }), k).toBeNull();
      expect(key(k, on, { meta: true }), k).toBeNull();
    }
    for (const k of ['a', 'Tab', ' ', 'F5', 'd']) expect(key(k), k).toBeNull();
  });
});

describe('the mouse', () => {
  const at = (x: number, y: number, t: number) => ({ x, y, width: 1000, height: 500, t });

  it('moving points the ray, in normalised canvas coordinates with y up', () => {
    const p = new WorkbenchPointer();
    expect(p.move(at(500, 250, 1))).toEqual([{ kind: 'point', x: 0, y: 0, t: 1 }]);
    expect(p.move(at(0, 0, 2))).toEqual([{ kind: 'point', x: -1, y: 1, t: 2 }]);
    expect(p.move(at(1000, 500, 3))).toEqual([{ kind: 'point', x: 1, y: -1, t: 3 }]);
    expect(kinds(p.leave(4))).toEqual(['point:off']);
  });

  it('a press that stays inside the slop is a click: it selects, and turns nothing', () => {
    const p = new WorkbenchPointer();
    expect(kinds(p.press(at(400, 200, 10)))).toEqual(['point', 'rotate:grab']);
    expect(kinds(p.move(at(402, 201, 20)))).toEqual(['point']);
    expect(kinds(p.release(at(402, 201, 30)))).toEqual(['rotate:cancel', 'point', 'select']);
    // Nothing is held afterwards.
    expect(p.release(at(402, 201, 40))).toEqual([]);
  });

  it('a press that travels is a turn: drag after drag, and a release that may throw it', () => {
    const p = new WorkbenchPointer();
    p.press(at(400, 200, 10));
    expect(kinds(p.move(at(400 + WB_CONTROL.dragSlopPx + 1, 200, 20)))).toEqual(['point', 'rotate:drag']);
    // Once dragging it stays a drag, even back at the start.
    expect(kinds(p.move(at(400, 200, 30)))).toEqual(['point', 'rotate:drag']);
    const end = p.release(at(390, 200, 40));
    expect(kinds(end)).toEqual(['rotate:release']);
    expect(end[0]).toMatchObject({ t: 40 });
    // The pointer leaving mid-drag does not take the ray away: the drag owns it.
    p.press(at(400, 200, 50));
    expect(p.leave(60)).toEqual([]);
    expect(kinds(p.cancel(70))).toEqual(['rotate:cancel']);
    expect(p.cancel(80)).toEqual([]);
  });

  it('the wheel resizes the sphere, away to grow; the right button is the ring where it points', () => {
    const p = new WorkbenchPointer();
    const up = p.wheel(-100, 1)[0]!;
    expect(up.kind === 'expand' && up.factor > 1.1 && up.factor < 1.2).toBe(true);
    const down = p.wheel(100, 2)[0]!;
    expect(down.kind === 'expand' && Math.abs(down.factor * (up as { factor: number }).factor - 1) < 1e-12).toBe(true);
    expect(p.wheel(0, 3)).toEqual([]);
    expect(p.wheel(Number.NaN, 3)).toEqual([]);
    expect(p.context(at(500, 250, 4))).toEqual([{ kind: 'point', x: 0, y: 0, t: 4 }, { kind: 'context', open: true, t: 4 }]);
  });
});

describe('what the ray is on', () => {
  const items: Pickable[] = [
    { id: 'a', lat: 10, lon: 20 },
    { id: 'b', lat: 12, lon: 23 },
    { id: 'on-a-moon', lat: 10, lon: 20.5, moon: 'media' },
    { id: 'c', lat: -40, lon: 130 }
  ];

  /** An orientation and a camera with pin `a` in view, and the canvas point each pin projects to. */
  function setup(enter: number) {
    const pose = cameraPose(enter, 1, 16 / 9, createPose());
    const q = quatAxisAngle([0, 1, 0], pose.inside ? Math.PI + 0.3 : -0.3);
    const ndc = (lat: number, lon: number): [number, number] => {
      const b = latLonToXyz(lat, lon);
      const w = quatRotate(q, [b[0] * pose.mirror, b[1], b[2]]);
      const out = new Float64Array(3);
      projectPoint(pose, w[0], w[1], w[2], out);
      return [out[0]!, out[1]!];
    };
    return { pose, q, ndc };
  }

  it('finds the pin under the ray, inside, through the flip, and reads the map coordinate there', () => {
    const { pose, q, ndc } = setup(1);
    expect(pose.mirror).toBe(-1);
    const pick = createPick();
    const [ax, ay] = ndc(10, 20);
    pickAt(pose, q, 0, items, ax, ay, pick);
    expect(pick.hit).toBe(true);
    expect(pick.lat).toBeCloseTo(10, 4);
    expect(pick.lon).toBeCloseTo(20, 4);
    expect(items[pick.index]!.id).toBe('a');
    expect([pick.cellLat, pick.cellLon]).toEqual([0, 15]);
    // Nearer `b`, it is `b`.
    const [bx, by] = ndc(12, 22.6);
    pickAt(pose, q, 0, items, bx, by, pick);
    expect(items[pick.index]!.id).toBe('b');
  });

  it('never picks an item that lives on a moon, and picks nothing on empty map', () => {
    const { pose, q, ndc } = setup(1);
    const pick = createPick();
    const onlyMoon: Pickable[] = [{ id: 'on-a-moon', lat: 10, lon: 20, moon: 'media' }];
    const [x, y] = ndc(10, 20);
    pickAt(pose, q, 0, onlyMoon, x, y, pick);
    expect(pick.hit).toBe(true);
    expect(pick.index).toBe(-1);
    // More than the reach from any pin.
    const [ex, ey] = ndc(10 + WB_CONTROL.pickDeg * 2, 20);
    pickAt(pose, q, 0, items, ex, ey, pick);
    expect(pick.index).toBe(-1);
    expect(pick.cellLat).toBe(15);
  });

  it('from outside it is the near face, and off the globe it is nothing', () => {
    const { pose, q, ndc } = setup(0);
    const pick = createPick();
    const [x, y] = ndc(10, 20);
    pickAt(pose, q, 0, items, x, y, pick);
    expect(items[pick.index]!.id).toBe('a');
    pickAt(pose, q, 0, items, 0.98, 0.98, pick);
    expect(pick.hit).toBe(false);
    expect(pick.index).toBe(-1);
  });

  it('keeps the grid cell inside the map at the poles', () => {
    const pose = cameraPose(1, 1, 1, createPose());
    const pick = createPick();
    // Straight ahead with the pole turned to face the eye.
    const q = quatAxisAngle([1, 0, 0], Math.PI / 2);
    pickAt(pose, q, 0, [], 0, 0, pick);
    expect(Math.abs(pick.lat)).toBeCloseTo(90, 3);
    expect(pick.cellLat === 75 || pick.cellLat === -90).toBe(true);
  });
});

describe('what is selected', () => {
  const run = (state: WorkbenchSelection, steps: [WorkbenchAction, string | null][]): WorkbenchSelection => steps.reduce((s, [a, under]) => reduceSelection(s, a, under), state);
  const select: WorkbenchAction = { kind: 'select', t: 0 };
  const context: WorkbenchAction = { kind: 'context', t: 0 };
  const point: WorkbenchAction = { kind: 'point', x: 0, y: 0, t: 0 };

  it('the ray hovers, a select chooses what it is on, and on empty map it clears', () => {
    let s = reduceSelection(NO_SELECTION, point, 'a');
    expect(s).toEqual({ hover: 'a', selected: null, context: false });
    s = reduceSelection(s, select, 'a');
    expect(s.selected).toBe('a');
    s = reduceSelection(s, { kind: 'point', on: false, t: 0 }, 'a');
    expect(s).toEqual({ hover: null, selected: 'a', context: false });
    s = reduceSelection(s, select, 'b');
    expect(s.selected).toBe('b');
    s = reduceSelection(s, select, null);
    expect(s.selected).toBeNull();
  });

  it('the ring is for what the ray is on, else for what is selected; with neither it does nothing', () => {
    expect(reduceSelection(NO_SELECTION, context, null)).toBe(NO_SELECTION);
    // On a pin with nothing selected: it is selected and the ring opens.
    let s = reduceSelection(NO_SELECTION, context, 'a');
    expect(s).toEqual({ hover: null, selected: 'a', context: true });
    // Asked again of the same item: it closes. Asked of another: it moves there, open.
    expect(reduceSelection(s, context, 'a').context).toBe(false);
    expect(reduceSelection(s, context, 'b')).toEqual({ hover: null, selected: 'b', context: true });
    // On empty map: the selected item's.
    s = run(NO_SELECTION, [[select, 'a'], [context, null]]);
    expect(s).toEqual({ hover: null, selected: 'a', context: true });
    // Set by value, it is idempotent: the mouse's right button and the hand's sign both say "open".
    expect(reduceSelection(s, { kind: 'context', open: true, t: 0 }, null)).toBe(s);
    expect(reduceSelection(s, { kind: 'context', open: false, t: 0 }, null).context).toBe(false);
  });

  it('choosing something else closes the ring; clearing closes it; leaving closes it and keeps the choice', () => {
    const open = run(NO_SELECTION, [[context, 'a']]);
    expect(reduceSelection(open, select, 'b')).toEqual({ hover: null, selected: 'b', context: false });
    expect(reduceSelection(open, select, null)).toEqual({ hover: null, selected: null, context: false });
    expect(reduceSelection(open, select, 'a')).toBe(open);
    expect(reduceSelection(open, { kind: 'leave', t: 0 }, null)).toEqual({ hover: null, selected: 'a', context: false });
  });

  it('turning, resizing and entering select nothing, and return the same object', () => {
    const s = run(NO_SELECTION, [[select, 'a']]);
    for (const a of [{ kind: 'enter', t: 0 }, { kind: 'expand', factor: 2, t: 0 }, { kind: 'rotate', phase: 'nudge', yaw: 1, pitch: 0, t: 0 }, { kind: 'rotate', phase: 'cancel', t: 0 }] as WorkbenchAction[]) {
      expect(reduceSelection(s, a, 'b')).toBe(s);
    }
  });
});

describe('which display, and at what fraction', () => {
  // This desk: two 1920 x 1080 displays and a 720 x 1280 portrait one. Number one is the primary.
  const DESK: WorkbenchDisplay[] = [
    { index: 1, x: 0, y: 0, width: 1920, height: 1080, primary: true },
    { index: 2, x: 1920, y: 0, width: 1920, height: 1080 },
    { index: 3, x: -720, y: -100, width: 720, height: 1280 }
  ];
  const win = (x: number, y: number, w = 480, h = 480) => ({ x, y, width: w, height: h });

  it('by default fills the display the window is on, whichever that is: never the primary by assumption', () => {
    expect(DEFAULT_WORKBENCH.display).toBe('window');
    expect(pickWorkbenchDisplay('window', DESK, win(2500, 300))).toEqual({ display: DESK[1] });
    expect(pickWorkbenchDisplay('window', DESK, win(-600, 400))).toEqual({ display: DESK[2] });
    expect(pickWorkbenchDisplay('window', DESK, win(100, 100))).toEqual({ display: DESK[0] });
    // Straddling two: the one that holds its centre.
    expect(displayOfWindow(win(1700, 300), DESK)).toBe(DESK[1]);
    expect(displayOfWindow(win(1600, 300), DESK)).toBe(DESK[0]);
  });

  it('fills the chosen display when it is connected, and says so when it is not', () => {
    expect(pickWorkbenchDisplay(3, DESK, win(100, 100))).toEqual({ display: DESK[2] });
    const gone = pickWorkbenchDisplay(4, DESK, win(2500, 300));
    expect(gone.display).toBe(DESK[1]);
    expect(gone.note).toBe('DISPLAY 4 IS NOT CONNECTED — THE WORKBENCH IS ON DISPLAY 2');
    const none = pickWorkbenchDisplay('window', [], win(0, 0));
    expect(none.display).toBeNull();
    expect(none.note).toMatch(/NO DISPLAY/);
    // A window that is on no display at all (one was just unplugged): the first there is, not a crash.
    expect(pickWorkbenchDisplay('window', DESK, win(9000, 9000)).display).toBe(DESK[0]);
  });

  it('steps through the displays in number order and round again', () => {
    expect(nextWorkbenchDisplay(1, DESK)).toBe(2);
    expect(nextWorkbenchDisplay(2, DESK)).toBe(3);
    expect(nextWorkbenchDisplay(3, DESK)).toBe(1);
    expect(nextWorkbenchDisplay(null, DESK)).toBe(1);
    expect(nextWorkbenchDisplay(7, DESK)).toBe(1);
    expect(nextWorkbenchDisplay(1, [])).toBeNull();
  });

  it('reads the settings and a request safely: a hand-typed mistake is the default, never a broken window', () => {
    expect(readWorkbenchSettings(undefined)).toEqual({ display: 'window', fraction: WORKBENCH_DEFAULT_FRACTION });
    expect(readWorkbenchSettings({ display: 2, fraction: 3 })).toEqual({ display: 2, fraction: 3 });
    expect(readWorkbenchSettings({ display: 'primary', fraction: 'big' })).toEqual({ display: 'window', fraction: WORKBENCH_DEFAULT_FRACTION });
    expect(readWorkbenchSettings({ display: 0, fraction: 2.4 })).toEqual({ display: 'window', fraction: 2 });
    expect(readWorkbenchSettings({ display: 1.5, fraction: 99 })).toEqual({ display: 'window', fraction: 4 });
    expect([0, 1, 2.6, 9, Number.NaN].map(clampFraction)).toEqual([1, 1, 3, 4, WORKBENCH_DEFAULT_FRACTION]);
    expect(readWorkbenchRequest({ on: true })).toEqual({ on: true });
    expect(readWorkbenchRequest({ on: true, display: 'next' })).toEqual({ on: true, display: 'next' });
    expect(readWorkbenchRequest({ display: 3 })).toEqual({ display: 3 });
    for (const bad of [null, undefined, true, 'on', {}, { on: 'yes' }, { on: true, display: 'primary' }, { display: 0 }, { display: 2.5 }]) expect(readWorkbenchRequest(bad), JSON.stringify(bad)).toBeNull();
  });

  it('renders at a whole fraction, rounded up so the blocks cover the canvas', () => {
    expect(renderSize(1920, 1080, 1)).toEqual({ w: 1920, h: 1080 });
    expect(renderSize(1920, 1080, 2)).toEqual({ w: 960, h: 540 });
    expect(renderSize(1920, 1080, 3)).toEqual({ w: 640, h: 360 });
    expect(renderSize(720, 1280, 2)).toEqual({ w: 360, h: 640 });
    // Not a multiple: one more block, cropped, never a black row.
    expect(renderSize(720, 1280, 3)).toEqual({ w: 240, h: 427 });
    expect(renderSize(0, 0, 2)).toEqual({ w: 1, h: 1 });
    expect(renderSize(100, 100, 0)).toEqual({ w: 100, h: 100 });
  });

  it('puts the window back where it was, or, if that display has gone, into a corner of one that has not', () => {
    const before = win(2600, 400);
    expect(restoreBounds(before, DESK, { x: 0, y: 0, width: 1920, height: 1040 })).toBe(before);
    // Display two unplugged.
    const left = [DESK[0]!, DESK[2]!];
    expect(restoreBounds(before, left, { x: 0, y: 0, width: 1920, height: 1040 })).toEqual({ x: 1920 - 480 - 16, y: 1040 - 480 - 16, width: 480, height: 480 });
    // Nothing remembered, and a work area smaller than the window.
    expect(restoreBounds(null, left, { x: 0, y: 0, width: 400, height: 300 })).toEqual({ x: 16, y: 16, width: 368, height: 268 });
  });
});
